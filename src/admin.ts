import { storage } from "./advanced/storage.js";
import { Env, json, list } from "./env.js";
import { User } from "./auth.js";
import { hashPassword } from "./crypto.js";
import { sendToContact, inWindow } from "./send.js";
import { emit, integrationsApi } from "./connectors.js";
import { extraApi } from "./extra.js";
import { autoApi } from "./auto.js";
import { numbers, numbersApi, tokenFor } from "./numbers.js";
import { workspacesApi } from "./workspaces.js";
import { qualifyApi } from "./qualify.js";
import { analyticsApi } from "./analytics.js";
import { callingApi } from "./calling.js";
import { translateApi } from "./translate.js";
import { scoringApi } from "./scoring.js";
import { catalogApi } from "./catalog.js";
import { voiceAgentApi } from "./voiceagent.js";
import { closeBlocked, productivityApi, saveMentions } from "./productivity.js";
import { clearResetSql } from "./totp.js";
import { chatApi, markRead } from "./chat.js";
import { setupApi } from "./setup.js";
import { accountApi } from "./account.js";
import { customFields, sendCsat } from "./engage.js";
import { growthApi, slaMinutes } from "./growth.js";
import { reportsApi } from "./reports.js";
import { workApi } from "./work.js";
import { jobsApi } from "./jobs.js";
import { round7Api } from "./round7.js";
import { respondApi } from "./respond.js";
import { watiApi } from "./wati.js";
import { sleekApi } from "./sleek.js";
import { whapiApi } from "./whapi.js";
import { kommoApi } from "./kommo.js";

const CONTACT_FIELDS = ["name", "email", "company", "notes", "stage", "assigned_to", "blocked", "closed", "follow_up_at", "opted_in", "deal_value"] as const;

export async function adminApi(req: Request, env: Env, user: User, path: string[], ctx: ExecutionContext): Promise<Response> {
  // A temporary login must not be able to outlive its expiry by creating accounts, keys or data feeds.
  if (user.temp && req.method !== "GET" && ["users", "api-keys", "temp-logins", "workspaces", "connectors"].includes(path[0])) return json({ error: "Temporary logins can't change users, API keys, connectors or workspaces" }, 403);
  const handled = (await accountApi(req, env, user, path)) ?? (await chatApi(req, env, user, path, ctx)) ?? (await setupApi(req, env, user, path)) ?? (await productivityApi(req, env, user, path, ctx)) ?? (await voiceAgentApi(req, env, user, path)) ?? (await catalogApi(req, env, user, path, ctx)) ?? (await scoringApi(req, env, user, path)) ?? (await translateApi(req, env, user, path)) ?? (await callingApi(req, env, user, path)) ?? (await analyticsApi(req, env, user, path)) ?? (await qualifyApi(req, env, user, path, ctx)) ?? (await workspacesApi(req, env, user, path)) ?? (await numbersApi(req, env, user, path)) ?? (await kommoApi(req, env, user, path, ctx)) ?? (await sleekApi(req, env, user, path, ctx)) ?? (await whapiApi(req, env, user, path)) ?? (await watiApi(req, env, user, path, ctx)) ?? (await respondApi(req, env, user, path, ctx)) ?? (await round7Api(req, env, user, path, ctx)) ?? (await jobsApi(req, env, user, path, ctx)) ?? (await workApi(req, env, user, path, ctx)) ?? (await reportsApi(req, env, user, path)) ?? (await growthApi(req, env, user, path)) ?? (await autoApi(req, env, user, path, ctx)) ?? (await integrationsApi(req, env, user, path, ctx)) ?? (await extraApi(req, env, user, path, ctx));
  if (handled) return handled;
  const db = env.DB, M = req.method, isAdmin = user.role === "admin";
  const [res, idStr, sub, subId] = path;
  const id = Number(idStr);
  const body = async () => ((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>;
  const stages = list(env.STAGES || "new,qualified,customer,lost");

  if (res === "me" && M === "GET") {
    const users = await db.prepare("SELECT id, email, role, disabled, pending, totp_enabled, available, max_open FROM admin_users WHERE expires_at IS NULL OR expires_at > datetime('now') ORDER BY pending DESC, email").all();
    const tags = await db.prepare("SELECT id, name, color FROM tags ORDER BY name").all();
    const people = isAdmin ? users.results : (users.results as any[]).filter((u) => !u.pending).map(({ totp_enabled: _t, ...u }) => u);
    return json({ ...user, stages, users: people, tags: tags.results, numbers: (await numbers(env)).map(({ id, label }) => ({ id, label })), custom_fields: await customFields(env), sla_minutes: await slaMinutes(env) });
  }

  // ---- Inbox: conversations (one per contact) with search and filters ----
  if (res === "contacts" && !idStr && M === "GET") {
    const q = new URL(req.url).searchParams;
    const where: string[] = [], args: unknown[] = [];
    const add = (sql: string, ...v: unknown[]) => { where.push(sql); args.push(...v); };
    const term = q.get("q")?.trim();
    if (term) { const like = `%${term}%`; add("(c.name LIKE ? OR c.phone LIKE ? OR c.company LIKE ? OR c.email LIKE ? OR c.username LIKE ?)", like, like, like, like, like); }
    if (q.get("stage")) add("c.stage = ?", q.get("stage"));
    if (q.get("number")) add("c.phone_number_id = ?", q.get("number"));
    if (q.get("tag")) add("EXISTS (SELECT 1 FROM contact_tags ct WHERE ct.contact_id = c.id AND ct.tag_id = ?)", Number(q.get("tag")));
    const a = q.get("assigned");
    if (a === "me") add("c.assigned_to = ?", user.id); else if (a === "none") add("c.assigned_to IS NULL"); else if (a) add("c.assigned_to = ?", Number(a));
    if (q.get("from")) add("c.last_message_at >= ?", q.get("from"));
    if (q.get("to")) add("c.last_message_at < date(?, '+1 day')", q.get("to"));
    if (q.get("blocked") !== "1") add("c.blocked = 0");
    const st = q.get("status") || "open";
    const snoozed = "(c.snoozed_until IS NOT NULL AND c.snoozed_until > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))";
    if (q.get("snoozed") === "1" || st === "snoozed") add(snoozed); else if (st === "open") add(`c.closed = 0 AND NOT ${snoozed}`);
    if (st === "open" && q.get("snoozed") === "1") add("c.closed = 0"); else if (st === "closed") add("c.closed = 1");
    const lastDir = "(SELECT direction FROM messages m WHERE m.contact_id = c.id ORDER BY m.id DESC LIMIT 1)";
    if (q.get("waiting") === "1") add(`${lastDir} = 'in' AND c.last_inbound_at < ?`, new Date(Date.now() - (await slaMinutes(env) || 30) * 60000).toISOString());
    if (q.get("followup") === "1") add("c.follow_up_at IS NOT NULL AND c.follow_up_at <= date('now')");
    const unreadSql = "(SELECT COUNT(*) FROM messages m WHERE m.contact_id = c.id AND m.direction = 'in' AND m.id > c.last_read_message_id)";
    if (q.get("unread") === "1") add(`${unreadSql} > 0`);
    const offset = Math.max(0, Number(q.get("offset")) || 0);
    const { results } = await db.prepare(`SELECT c.id, c.phone_number_id, c.email, c.opted_in, c.deal_value, c.last_inbound_at, (SELECT direction FROM messages m WHERE m.contact_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_dir, c.name, c.phone, c.username, c.company, c.stage, c.assigned_to, c.last_message_at, c.follow_up_at, c.closed, c.pinned, c.snoozed_until, ${unreadSql} AS unread,
        (SELECT COALESCE(body, '[' || type || ']') FROM messages m WHERE m.contact_id = c.id ORDER BY m.id DESC LIMIT 1) AS preview,
        (SELECT group_concat(tag_id) FROM contact_tags ct WHERE ct.contact_id = c.id) AS tag_ids
      FROM contacts c ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY c.pinned DESC, c.last_message_at DESC LIMIT 50 OFFSET ${offset}`).bind(...args).all();
    return json({ items: results, offset });
  }

  if (res === "contacts" && id) {
    const c = await db.prepare("SELECT * FROM contacts WHERE id = ?").bind(id).first<any>();
    if (!c) return json({ error: "not_found" }, 404);

    if (!sub && M === "GET") {
      const msgs = await db.prepare(`SELECT id, direction, type, body, origin, translation, media_id IS NOT NULL AS has_media, transcript, ocr_text, media_mime, media_filename, status, error, sent_at, wa_message_id, reply_to_wa_id, reaction_in, reaction_out, latitude, longitude,
          (SELECT email FROM admin_users u WHERE u.id = sent_by) AS sent_by
        FROM (SELECT * FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT 200) ORDER BY id`).bind(id).all<any>();
      const tags = await db.prepare("SELECT tag_id FROM contact_tags WHERE contact_id = ?").bind(id).all<any>();
      const act = await db.prepare("SELECT user_email, action, detail, created_at FROM activity WHERE contact_id = ? ORDER BY id DESC LIMIT 50").bind(id).all();
      const last = msgs.results.at(-1)?.id ?? 0;
      if (last > c.last_read_message_id) {
        await db.prepare("UPDATE contacts SET last_read_message_id = MAX(last_read_message_id, ?) WHERE id = ?").bind(last, id).run();
        if (msgs.results.some((m) => m.direction === "in" && m.id > c.last_read_message_id)) ctx.waitUntil(markRead(env, id)); // blue ticks
      }
      const notes = await db.prepare("SELECT id, user_email, body, created_at FROM internal_notes WHERE contact_id = ? ORDER BY id DESC LIMIT 100").bind(id).all();
      const csat = await db.prepare("SELECT rating, created_at FROM csat WHERE contact_id = ? ORDER BY id DESC LIMIT 5").bind(id).all();
      return json({ contact: c, notes: notes.results, csat: csat.results, window_open: inWindow(c), messages: msgs.results, tag_ids: tags.results.map((t) => t.tag_id), activity: act.results });
    }

    if (!sub && M === "PATCH") {
      const b = await body();
      if (b.closed) { const why = await closeBlocked(env, id, "assigned_to" in b ? { assigned_to: b.assigned_to } : {}); if (why) return json({ error: why }, 422); }
      if (b.custom && typeof b.custom === "object") {
        const allowed = await customFields(env);
        const patch = Object.fromEntries(Object.entries(b.custom).filter(([k]) => allowed.includes(k)).map(([k, v]) => [k, v === "" || v == null ? null : String(v).slice(0, 500)]));
        await db.batch([db.prepare("UPDATE contacts SET custom_json = json_patch(custom_json, ?) WHERE id = ?").bind(JSON.stringify(patch), id), log(db, id, user, "update", { custom: patch })]);
        if (!CONTACT_FIELDS.some((k) => k in b)) return json({ ok: true });
      }
      const keys = CONTACT_FIELDS.filter((k) => k in b && (k !== "blocked" || isAdmin));
      if (!keys.length) return json({ error: "nothing_to_update" }, 400);
      if ("stage" in b && !stages.includes(b.stage)) return json({ error: "bad_stage" }, 400);
      const vals = keys.map((k) => {
        const v = b[k];
        if (k === "assigned_to") return v ? Number(v) : null;
        if (k === "deal_value") return v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v);
        if (k === "blocked" || k === "closed" || k === "opted_in") return v ? 1 : 0;
        if (k === "follow_up_at") return /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) ? String(v) : null;
        return v === "" || v == null ? null : String(v).slice(0, k === "notes" ? 5000 : 200);
      });
      await db.batch([
        db.prepare(`UPDATE contacts SET ${keys.map((k, i) => `${k} = ?${i + 2}`).join(", ")} WHERE id = ?1`).bind(id, ...vals),
        log(db, id, user, "update", Object.fromEntries(keys.map((k, i) => [k, k === "notes" ? "(edited)" : vals[i]]))),
      ]);
      if (keys.includes("closed") && b.closed && !c.closed) await sendCsat(env, id, ctx);
      await emit(env, ctx, "contact.updated", { contact_id: id, changed: keys });
      return json({ ok: true });
    }

    if (sub === "messages" && M === "POST") {
      const b = await body();
      const out = b.template_id ? { template_id: Number(b.template_id), params: b.params } : b.ask_phone ? { ask_phone: String(b.text ?? "") } : Array.isArray(b.options) && b.options.length ? { interactive: b.text, options: b.options, reply_to: Number(b.reply_to) || undefined } : { text: b.text, reply_to: Number(b.reply_to) || undefined };
      const r = await sendToContact(env, id, out, { userId: user.id, label: user.email }, undefined, ctx);
      return json(r, r.ok ? 200 : 422);
    }

    if (sub === "notes" && M === "POST") {
      const b = await body();
      const text = String(b.body ?? "").trim().slice(0, 5000);
      if (!text) return json({ error: "Note is empty" }, 400);
      const n = await db.prepare("INSERT INTO internal_notes (contact_id, user_email, body) VALUES (?, ?, ?) RETURNING id").bind(id, user.email, text).first<{ id: number }>();
      await saveMentions(env, id, n!.id, text, user, ctx);
      return json({ ok: true });
    }

    if (sub === "tags" && M === "POST") {
      const b = await body();
      const name = String(b.name ?? "").trim().slice(0, 40);
      if (!name) return json({ error: "tag_required" }, 400);
      await db.batch([
        db.prepare("INSERT INTO tags (name) VALUES (?) ON CONFLICT(name) DO NOTHING").bind(name),
        db.prepare("INSERT OR IGNORE INTO contact_tags (contact_id, tag_id) SELECT ?, id FROM tags WHERE name = ?").bind(id, name),
        log(db, id, user, "tag", { add: name }),
      ]);
      await emit(env, ctx, "tag.added", { contact_id: id, tag: name });
      return json({ ok: true });
    }
    if (sub === "tags" && subId && M === "DELETE") {
      await db.batch([db.prepare("DELETE FROM contact_tags WHERE contact_id = ? AND tag_id = ?").bind(id, Number(subId)), log(db, id, user, "tag", { remove: Number(subId) })]);
      return json({ ok: true });
    }
  }

  if (res === "messages" && id && sub === "media" && M === "GET") return media(env, id);

  // ---- Admin-only settings: tags and users ----
  if (res === "tags" && id && M === "DELETE") {
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    await db.batch([db.prepare("DELETE FROM contact_tags WHERE tag_id = ?").bind(id), db.prepare("DELETE FROM tags WHERE id = ?").bind(id)]);
    return json({ ok: true });
  }
  if (res === "tags" && id && M === "PATCH") {
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    const b = await body();
    if (!/^#[0-9a-f]{6}$/i.test(b.color ?? "")) return json({ error: "bad_color" }, 400);
    await db.prepare("UPDATE tags SET color = ? WHERE id = ?").bind(b.color, id).run();
    return json({ ok: true });
  }

  if (res === "users") {
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    const b = M === "GET" ? {} : await body();
    const role = b.role === "admin" ? "admin" : "reviewer";
    if (!id && M === "POST") {
      if (typeof b.email !== "string" || !/^\S+@\S+$/.test(b.email) || typeof b.password !== "string" || b.password.length < 12)
        return json({ error: "Valid email and a 12+ character password are required" }, 400);
      const r = await db.prepare("INSERT INTO admin_users (email, password_hash, role) VALUES (?, ?, ?) ON CONFLICT(email) DO NOTHING RETURNING id")
        .bind(b.email.trim().toLowerCase(), await hashPassword(b.password), role).first();
      return r ? json({ ok: true }) : json({ error: "User already exists" }, 409);
    }
    if (id && M === "PATCH") {
      if (id === user.id && (b.disabled || b.role === "reviewer")) return json({ error: "You can't disable or demote yourself" }, 400);
      if (typeof b.password === "string" && b.password.length < 12) return json({ error: "Password must be 12+ characters" }, 400);
      const stmts = [db.prepare("UPDATE admin_users SET role = COALESCE(?2, role), disabled = COALESCE(?3, disabled), pending = CASE WHEN ?3 = 0 THEN 0 ELSE pending END WHERE id = ?1")
        .bind(id, "role" in b ? role : null, "disabled" in b ? (b.disabled ? 1 : 0) : null)];
      if (b.password) stmts.push(db.prepare("UPDATE admin_users SET password_hash = ? WHERE id = ?").bind(await hashPassword(b.password), id));
      if (b.reset_2fa) stmts.push(db.prepare(clearResetSql).bind(id), db.prepare("INSERT INTO activity (contact_id, user_email, action, detail) VALUES (NULL, ?, '2fa.reset', ?)").bind(user.email, JSON.stringify({ user_id: id })));
      if (b.disabled || b.password) stmts.push(db.prepare("DELETE FROM admin_sessions WHERE user_id = ?").bind(id));
      await db.batch(stmts);
      return json({ ok: true });
    }
  }

  return json({ error: "not_found" }, 404);
}

const log = (db: D1Database, contactId: number, user: User, action: string, detail: unknown) =>
  db.prepare("INSERT INTO activity (contact_id, user_email, action, detail) VALUES (?, ?, ?, ?)").bind(contactId, user.email, action, JSON.stringify(detail));

/** Streams an attachment from Meta's media API to a signed-in user. Nothing is stored or made public. */
export async function media(env: Env, messageId: number): Promise<Response> {
  const m = await env.DB.prepare("SELECT media_id, media_key, media_mime, phone_number_id FROM messages WHERE id = ?").bind(messageId).first<{ media_id: string; phone_number_id: string; media_key: string | null; media_mime: string | null }>();
  if (!m?.media_id) return json({ error: "no_media" }, 404);
  const stored = m.media_key ? await storage().get(m.media_key) : null; // archived copy (MEDIA_ARCHIVE=1)
  if (stored) return mediaResponse(new Uint8Array(stored), m.media_mime ?? "");
  const token = await tokenFor(env, m.phone_number_id);
  if (!token) return json({ error: "WHATSAPP_ACCESS_TOKEN not configured" }, 501);
  const auth = { authorization: `Bearer ${token}` };
  const meta = (await (await fetch(`https://graph.facebook.com/${env.GRAPH_API_VERSION}/${encodeURIComponent(m.media_id)}`, { headers: auth })).json()) as any;
  if (!meta?.url) return json({ error: "media_unavailable" }, 502);
  if (Number(meta.file_size ?? 0) > 20_000_000) return json({ error: "too_large" }, 413);
  const f = await fetch(meta.url, { headers: auth });
  if (!f.ok) return json({ error: "media_download_failed" }, 502);
  return mediaResponse(f.body, meta.mime_type);
}

function mediaResponse(body: BodyInit | null, mime: string): Response {
  const safe = /^(image\/(jpeg|png|webp)|application\/pdf)$/.test(mime);
  return new Response(body, {
    headers: {
      "content-type": safe ? mime : "application/octet-stream", "content-disposition": safe ? "inline" : "attachment",
      "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      "x-content-type-options": "nosniff", "cache-control": "private, no-store",
    },
  });
}
