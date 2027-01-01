import { allowedIds } from "./numbers.js";
import { onEvent } from "./respond.js";
import { notifyApi } from "./wati.js";
import { Env, json, list } from "./env.js";
import { User } from "./auth.js";
import { randomToken, sha256 } from "./crypto.js";
import { sendToContact } from "./send.js";
import { customFields } from "./engage.js";
import { assertPublicUrl, safeFetch } from "./net.js";

export const EVENTS = ["message.received", "message.sent", "contact.created", "contact.updated", "job.received", "job.approved", "job.rejected", "deal.created", "deal.stage", "deal.won", "deal.lost", "deal.automation", "booking.created"];
const enc = new TextEncoder();

/** Queues an event for every active connector subscribed to it, then tries delivery in the background. */
export async function emit(env: Env, ctx: ExecutionContext | undefined, event: string, data: unknown) {
  const payload = JSON.stringify({ event, data, at: new Date().toISOString() });
  const r = await env.DB.prepare(`INSERT INTO deliveries (connector_id, event, payload)
    SELECT id, ?1, ?2 FROM connectors WHERE active = 1 AND (',' || events || ',') LIKE '%,' || ?1 || ',%'`).bind(event, payload).run();
  if (r.meta.changes && ctx) ctx.waitUntil(deliverDue(env));
  await onEvent(env, ctx, event, data as any).catch((e) => console.error("workflow", e.message));
}

/** Delivers due webhooks with HMAC-SHA256 signature; exponential backoff, gives up after 8 attempts. */
export async function deliverDue(env: Env) {
  const { results } = await env.DB.prepare(`SELECT d.id, d.event, d.payload, d.attempts, c.url, c.secret FROM deliveries d JOIN connectors c ON c.id = d.connector_id
    WHERE d.status = 'pending' AND d.next_at <= datetime('now') ORDER BY d.id LIMIT 25`).all<any>();
  for (const d of results) {
    // Claim so a concurrent run doesn't double-send.
    const claimed = await env.DB.prepare("UPDATE deliveries SET next_at = datetime('now', '+5 minutes') WHERE id = ? AND status = 'pending' AND next_at <= datetime('now') RETURNING id").bind(d.id).first();
    if (!claimed) continue;
    let err = "";
    try {
      const key = await crypto.subtle.importKey("raw", enc.encode(d.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(d.payload)))].map((b) => b.toString(16).padStart(2, "0")).join("");
      const r = await safeFetch(d.url, { method: "POST", body: d.payload, signal: AbortSignal.timeout(10000),
        headers: { "content-type": "application/json", "x-crm-event": d.event, "x-crm-delivery": String(d.id), "x-crm-signature": "sha256=" + sig } }, true);
      if (!r.ok) err = `HTTP ${r.status}`;
    } catch (e) { err = (e as Error).message.slice(0, 200); }
    const attempts = d.attempts + 1;
    await env.DB.prepare(`UPDATE deliveries SET attempts = ?2, last_error = ?3,
        status = CASE WHEN ?3 IS NULL THEN 'done' WHEN ?2 >= 8 THEN 'failed' ELSE 'pending' END,
        next_at = datetime('now', '+' || (1 << ?2) || ' minutes') WHERE id = ?1`).bind(d.id, attempts, err || null).run();
  }
}

/** Sends the next batch of a running broadcast (called after start and by the cron trigger). */
export async function processBroadcasts(env: Env, ctx?: ExecutionContext) {
  const { results } = await env.DB.prepare("SELECT * FROM broadcasts WHERE status = 'sending' ORDER BY id LIMIT 3").all<any>();
  for (const b of results) {
    const batch = await env.DB.prepare("SELECT contact_id, variant FROM broadcast_recipients WHERE broadcast_id = ? AND status = 'pending' LIMIT 40").bind(b.id).all<any>();
    for (const r of batch.results) {
      const cur = await env.DB.prepare("SELECT status FROM broadcasts WHERE id = ?").bind(b.id).first<any>();
      if (cur?.status !== "sending") break;
      const ok = await env.DB.prepare("UPDATE broadcast_recipients SET status = 'sending' WHERE broadcast_id = ? AND contact_id = ? AND status = 'pending' RETURNING 1").bind(b.id, r.contact_id).first();
      if (!ok) continue;
      const res = await sendToContact(env, r.contact_id, r.variant === "B" && b.template_b_id ? { template_id: b.template_b_id, params: JSON.parse(b.params_b) } : { template_id: b.template_id, params: JSON.parse(b.params) }, { label: `broadcast:${b.id}` }, b.id, ctx);
      await env.DB.prepare("UPDATE broadcast_recipients SET status = ? WHERE broadcast_id = ? AND contact_id = ?").bind(res.ok ? res.status : "failed: " + res.error, b.id, r.contact_id).run();
      if (res.error === "Monthly sending limit reached") { await env.DB.prepare("UPDATE broadcasts SET status = 'stopped' WHERE id = ?").bind(b.id).run(); break; }
    }
    await env.DB.prepare(`UPDATE broadcasts SET status = 'done' WHERE id = ? AND status = 'sending'
      AND NOT EXISTS (SELECT 1 FROM broadcast_recipients WHERE broadcast_id = ? AND status IN ('pending','sending'))`).bind(b.id, b.id).run();
  }
}

/** Admin endpoints: connectors, deliveries, API keys, templates, quick replies, broadcasts. Returns null if path not handled. */
export async function integrationsApi(req: Request, env: Env, user: User, path: string[], ctx: ExecutionContext): Promise<Response | null> {
  const db = env.DB, M = req.method, [res, idStr, sub] = path, id = Number(idStr), isAdmin = user.role === "admin";
  const crud = ["connectors", "api-keys", "templates", "quick-replies", "broadcasts", "deliveries"];
  if (!crud.includes(res)) return null;
  const b = M === "GET" || M === "DELETE" ? {} : (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
  // Agents may read templates and quick replies (to use them); everything else is admin-only.
  if (!isAdmin && !(M === "GET" && (res === "templates" || res === "quick-replies"))) return json({ error: "forbidden" }, 403);

  if (res === "quick-replies") {
    if (M === "GET") return json((await db.prepare("SELECT * FROM quick_replies ORDER BY title").all()).results);
    if (M === "POST") { if (!b.title || !b.body) return json({ error: "Title and text required" }, 400);
      await db.prepare("INSERT INTO quick_replies (title, body) VALUES (?, ?)").bind(String(b.title).slice(0, 80), String(b.body).slice(0, 4096)).run(); return json({ ok: true }); }
    if (M === "DELETE" && id) { await db.prepare("DELETE FROM quick_replies WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }
  if (res === "templates") {
    if (M === "GET") return json((await db.prepare("SELECT * FROM templates ORDER BY name").all()).results);
    if (M === "POST") {
      if (!/^[a-z0-9_]{1,512}$/.test(b.name ?? "") || !b.body) return json({ error: "Template name (lowercase, digits, _) and body required" }, 400);
      const cat = ["utility", "marketing", "authentication"].includes(b.category) ? b.category : "utility";
      const r = await db.prepare("INSERT INTO templates (name, language, category, body) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id")
        .bind(b.name, String(b.language || "en").slice(0, 10), cat, String(b.body).slice(0, 1024)).first();
      return r ? json({ ok: true }) : json({ error: "Template already exists" }, 409);
    }
    if (M === "DELETE" && id) {
      if (await db.prepare("SELECT 1 FROM broadcasts WHERE template_id = ?").bind(id).first()) return json({ error: "Used by a broadcast" }, 409);
      await db.prepare("DELETE FROM templates WHERE id = ?").bind(id).run(); return json({ ok: true });
    }
  }
  if (res === "connectors") {
    if (M === "GET") return json((await db.prepare(`SELECT c.id, c.name, c.url, c.events, c.active,
      (SELECT COUNT(*) FROM deliveries d WHERE d.connector_id = c.id AND d.status = 'failed') AS failed,
      (SELECT COUNT(*) FROM deliveries d WHERE d.connector_id = c.id AND d.status = 'pending') AS pending FROM connectors c ORDER BY c.id`).all()).results);
    if (M === "POST" && !id) {
      let u: URL; try { u = new URL(b.url); } catch { return json({ error: "Invalid URL" }, 400); }
      if (u.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(u.hostname)) return json({ error: "URL must be https (http allowed only for localhost)" }, 400);
      try { await assertPublicUrl(u, true); } catch (e) { return json({ error: (e as Error).message }, 400); }
      const events = list(b.events || EVENTS.join(",")).filter((e) => EVENTS.includes(e));
      const secret = randomToken();
      await db.prepare("INSERT INTO connectors (name, url, secret, events) VALUES (?, ?, ?, ?)").bind(String(b.name || u.hostname).slice(0, 80), u.toString(), secret, events.join(",")).run();
      return json({ ok: true, secret }); // shown once; receiver verifies X-CRM-Signature with it
    }
    if (M === "PATCH" && id) { await db.prepare("UPDATE connectors SET active = ? WHERE id = ?").bind(b.active ? 1 : 0, id).run(); return json({ ok: true }); }
    if (M === "DELETE" && id) { await db.prepare("DELETE FROM deliveries WHERE connector_id = ?").bind(id).run(); await db.prepare("DELETE FROM connectors WHERE id = ?").bind(id).run(); return json({ ok: true }); }
    if (M === "POST" && id && sub === "test") {
      await db.prepare("INSERT INTO deliveries (connector_id, event, payload) VALUES (?, 'test', ?)").bind(id, JSON.stringify({ event: "test", at: new Date().toISOString() })).run();
      await deliverDue(env); return json({ ok: true });
    }
  }
  if (res === "deliveries") {
    if (M === "GET") return json((await db.prepare("SELECT d.id, c.name AS connector, d.event, d.status, d.attempts, d.last_error, d.created_at FROM deliveries d JOIN connectors c ON c.id = d.connector_id ORDER BY d.id DESC LIMIT 50").all()).results);
    if (M === "POST" && id && sub === "retry") { await db.prepare("UPDATE deliveries SET status = 'pending', next_at = datetime('now') WHERE id = ?").bind(id).run(); await deliverDue(env); return json({ ok: true }); }
  }
  if (res === "api-keys") {
    if (M === "GET") return json((await db.prepare("SELECT id, name, prefix, revoked, last_used_at, created_at FROM api_keys ORDER BY id").all()).results);
    if (M === "POST") {
      const key = "wcl_" + randomToken();
      await db.prepare("INSERT INTO api_keys (name, key_hash, prefix) VALUES (?, ?, ?)").bind(String(b.name || "API key").slice(0, 80), await sha256(key), key.slice(0, 10)).run();
      return json({ ok: true, key }); // shown once
    }
    if (M === "DELETE" && id) { await db.prepare("UPDATE api_keys SET revoked = 1 WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }
  if (res === "broadcasts") {
    if (M === "GET") return json((await db.prepare(`SELECT b.*, t.name AS template,
      (SELECT COUNT(*) FROM broadcast_recipients r WHERE r.broadcast_id = b.id) AS total,
      (SELECT COUNT(*) FROM broadcast_recipients r WHERE r.broadcast_id = b.id AND r.status IN ('sent','simulated','delivered','read')) AS sent,
      (SELECT COUNT(*) FROM messages m WHERE m.broadcast_id = b.id AND m.status IN ('delivered','read')) AS delivered,
      (SELECT COUNT(*) FROM messages m WHERE m.broadcast_id = b.id AND m.status = 'read') AS read_count,
      (SELECT COUNT(DISTINCT r.contact_id) FROM broadcast_recipients r JOIN messages m ON m.contact_id = r.contact_id AND m.direction = 'in' AND m.sent_at > (SELECT MIN(x.sent_at) FROM messages x WHERE x.broadcast_id = b.id) WHERE r.broadcast_id = b.id) AS replied,
      (SELECT COUNT(*) FROM broadcast_recipients r WHERE r.broadcast_id = b.id AND r.status LIKE 'failed%') AS failed
      FROM broadcasts b JOIN templates t ON t.id = b.template_id ORDER BY b.id DESC LIMIT 50`).all()).results);
    if (M === "POST" && !id) {
      if (!b.name || !(await db.prepare("SELECT 1 FROM templates WHERE id = ?").bind(Number(b.template_id)).first())) return json({ error: "Name and template required" }, 400);
      // Optional A/B test: variant B template gets split_b % of recipients.
      const tb = Number(b.template_b_id) && (await db.prepare("SELECT id FROM templates WHERE id = ?").bind(Number(b.template_b_id)).first()) ? Number(b.template_b_id) : null;
      const r = await db.prepare("INSERT INTO broadcasts (name, template_id, params, tag_id, stage, created_by, template_b_id, params_b, split_b) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
        .bind(String(b.name).slice(0, 80), Number(b.template_id), JSON.stringify((b.params ?? []).map(String)), b.tag_id ? Number(b.tag_id) : null, b.stage || null, user.email,
          tb, JSON.stringify((b.params_b ?? []).map(String)), Math.min(90, Math.max(10, Number(b.split_b) || 50))).first<any>();
      return json({ ok: true, id: r.id, audience: await audience(db, id || r.id) });
    }
    if (M === "POST" && id && sub === "start") {
      const bc = await db.prepare("UPDATE broadcasts SET status = 'sending' WHERE id = ? AND status = 'draft' RETURNING *").bind(id).first<any>();
      if (!bc) return json({ error: "Broadcast already started" }, 409);
      // Only opted-in, not opted-out, not blocked contacts with a phone number.
      await db.prepare(`INSERT OR IGNORE INTO broadcast_recipients (broadcast_id, contact_id) SELECT ?1, c.id FROM contacts c
        WHERE c.opted_in = 1 AND c.opted_out = 0 AND c.blocked = 0 AND c.phone IS NOT NULL
        AND (?2 IS NULL OR c.stage = ?2) AND (?3 IS NULL OR EXISTS (SELECT 1 FROM contact_tags t WHERE t.contact_id = c.id AND t.tag_id = ?3))`)
        .bind(id, bc.stage, bc.tag_id).run();
      if (bc.template_b_id) await db.prepare("UPDATE broadcast_recipients SET variant = CASE WHEN abs(random()) % 100 < ? THEN 'B' ELSE 'A' END WHERE broadcast_id = ?").bind(bc.split_b, id).run();
      ctx.waitUntil(processBroadcasts(env, ctx));
      return json({ ok: true });
    }
    if (M === "POST" && id && sub === "stop") { await db.prepare("UPDATE broadcasts SET status = 'stopped' WHERE id = ? AND status IN ('draft','sending')").bind(id).run(); return json({ ok: true }); }
    if (M === "GET" && id && sub === "audience") return json({ count: await audience(db, id) });
  }
  return json({ error: "not_found" }, 404);
}

async function audience(db: D1Database, id: number) {
  const b = await db.prepare("SELECT stage, tag_id FROM broadcasts WHERE id = ?").bind(id).first<any>();
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM contacts c WHERE c.opted_in = 1 AND c.opted_out = 0 AND c.blocked = 0 AND c.phone IS NOT NULL
    AND (?1 IS NULL OR c.stage = ?1) AND (?2 IS NULL OR EXISTS (SELECT 1 FROM contact_tags t WHERE t.contact_id = c.id AND t.tag_id = ?2))`).bind(b?.stage ?? null, b?.tag_id ?? null).first<any>();
  return r?.n ?? 0;
}

/** Public REST API for other systems, authenticated with an API key (Authorization: Bearer wcl_...). */
export async function publicApi(req: Request, env: Env, path: string[], ctx: ExecutionContext): Promise<Response> {
  const token = /^Bearer (wcl_[a-f0-9]{64})$/.exec(req.headers.get("authorization") ?? "")?.[1];
  const key = token && await env.DB.prepare("UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE key_hash = ? AND revoked = 0 RETURNING id, name").bind(await sha256(token)).first<any>();
  if (!key) return json({ error: "unauthorized" }, 401);
  const db = env.DB, M = req.method, [res, idStr, sub] = path, id = Number(idStr);
  const b = M === "POST" ? (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>) : {};
  if (res === "notify" && M === "POST") return notifyApi(env, b, key.name, ctx);
  if (res === "messages" && id && sub === "media" && M === "GET") return (await import("./admin.js")).media(env, id); // attachment bytes, API key auth
  if (res !== "contacts") return json({ error: "not_found" }, 404);
  if (!idStr && M === "GET") {
    const q = new URL(req.url).searchParams;
    const like = `%${q.get("q") ?? ""}%`;
    const { results } = await db.prepare(`SELECT c.id, c.name, c.phone, c.email, c.company, c.stage, c.opted_in, c.custom_json, c.last_message_at,
        (SELECT group_concat(t.name) FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = c.id) AS tags
      FROM contacts c WHERE (c.name LIKE ?1 OR c.phone LIKE ?1 OR c.email LIKE ?1) AND (?2 IS NULL OR c.stage = ?2)
      ORDER BY c.id DESC LIMIT 100 OFFSET ?3`).bind(like, q.get("stage"), Math.max(0, Number(q.get("offset")) || 0)).all();
    return json({ items: results });
  }
  if (!idStr && M === "POST") {
    const r = await upsertContact(env, b, `api:${key.name}`, ctx);
    return "error" in r ? json(r, 400) : json(r);
  }
  if (id && sub === "messages" && M === "GET")
    return json({ items: (await db.prepare("SELECT id, direction, type, body, status, sent_at FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT 100").bind(id).all()).results });
  if (id && sub === "messages" && M === "POST") {
    const r = await sendToContact(env, id, b.text != null ? { text: b.text } : { template_id: Number(b.template_id), params: b.params }, { label: `api:${key.name}` }, undefined, ctx);
    return json(r, r.ok ? 200 : 422);
  }
  return json({ error: "not_found" }, 404);
}

/** Creates or updates a contact by phone. fillOnly (public forms) fills empty fields but never replaces what the team already has. */
export async function upsertContact(env: Env, b: Record<string, any>, by: string, ctx?: ExecutionContext, fillOnly = false): Promise<{ id: number; created: boolean } | { error: string }> {
  const phone = String(b.phone ?? "").replace(/[^\d]/g, "");
  if (phone.length < 8 || phone.length > 15) return { error: "phone must be 8-15 digits in international format" };
  const nums = await allowedIds(env);
  const pnid = b.phone_number_id && nums.includes(String(b.phone_number_id)) ? String(b.phone_number_id) : nums[0];
  if (!pnid) return { error: "ALLOWED_PHONE_NUMBER_IDS is not configured" };
  const stages = list(env.STAGES || "new,qualified,customer,lost");
  const s = (k: string, n = 200) => (b[k] == null || b[k] === "" ? null : String(b[k]).slice(0, n));
  const existing = await env.DB.prepare("SELECT id FROM contacts WHERE phone_number_id = ? AND (phone = ? OR wa_user_id = ?)").bind(pnid, phone, phone).first<any>();
  const stage = stages.includes(b.stage) ? b.stage : null;
  const optIn = b.opted_in == null || b.opted_in === "" ? null : /^(1|true|yes)$/i.test(String(b.opted_in)) ? 1 : 0;
  let cid: number;
  if (existing) {
    cid = existing.id;
    const set = (k: string, n: number) => `${k} = ${fillOnly ? `COALESCE(${k}, ?${n})` : `COALESCE(?${n}, ${k})`}`;
    await env.DB.prepare(`UPDATE contacts SET ${set("name", 2)}, ${set("email", 3)}, ${set("company", 4)},
      stage = COALESCE(?5, stage), opted_in = COALESCE(?6, opted_in), notes = COALESCE(?7, notes) WHERE id = ?1`)
      .bind(cid, s("name"), s("email"), s("company"), stage, optIn, s("notes", 5000)).run();
  } else {
    cid = (await env.DB.prepare(`INSERT INTO contacts (phone_number_id, wa_user_id, phone, name, email, company, stage, opted_in, notes)
      VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, 'new'), COALESCE(?, 0), ?) RETURNING id`)
      .bind(pnid, phone, phone, s("name"), s("email"), s("company"), stage, optIn, s("notes", 5000)).first<any>()).id;
  }
  const fields = await customFields(env);
  const custom = Object.fromEntries(fields.filter((f) => b[f] != null && b[f] !== "" || b[f.toLowerCase()] != null && b[f.toLowerCase()] !== "")
    .map((f) => [f, String(b[f] ?? b[f.toLowerCase()]).slice(0, 500)]));
  if (Object.keys(custom).length) await env.DB.prepare("UPDATE contacts SET custom_json = json_patch(custom_json, ?) WHERE id = ?").bind(JSON.stringify(custom), cid).run();
  const tags = (Array.isArray(b.tags) ? b.tags : list(String(b.tags ?? "").replace(/;/g, ","))).map((t: string) => String(t).trim().slice(0, 40)).filter(Boolean);
  for (const t of tags) await env.DB.batch([
    env.DB.prepare("INSERT INTO tags (name) VALUES (?) ON CONFLICT(name) DO NOTHING").bind(t),
    env.DB.prepare("INSERT OR IGNORE INTO contact_tags (contact_id, tag_id) SELECT ?, id FROM tags WHERE name = ?").bind(cid, t),
  ]);
  await env.DB.prepare("INSERT INTO activity (contact_id, user_email, action, detail) VALUES (?, ?, ?, ?)").bind(cid, by, existing ? "update" : "create", JSON.stringify({ source: by })).run();
  await emit(env, ctx, existing ? "contact.updated" : "contact.created", { contact_id: cid });
  return { id: cid, created: !existing };
}
