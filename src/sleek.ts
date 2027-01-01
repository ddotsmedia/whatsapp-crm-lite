import { Env, json, list } from "./env.js";
import { User } from "./auth.js";
import { sendToContact, Outbound, SendResult } from "./send.js";
import { emit, upsertContact } from "./connectors.js";
import { sha256 } from "./crypto.js";

/**
 * SleekFlow-style features (round 10): ticketing, coupon codes, web lead forms, a website live-chat widget, birthday/date and
 * back-in-stock messages, campaign ROI and rule-based CX insights (conversation mining). No AI, no paid services; live chat is
 * off unless WEBCHAT_ENABLED=1, and WhatsApp sends stay simulated unless SEND_MODE=live.
 */
const on = (v: unknown) => /^(1|true|yes|on)$/i.test(String(v ?? ""));
const s = (x: unknown, n = 500) => (x == null || String(x).trim() === "" ? null : String(x).trim().slice(0, n));
const esc = (x: unknown) => String(x ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const today = () => new Date().toISOString().slice(0, 10);

/** Fills template params from contact columns, custom fields, then extras (e.g. product, code). */
async function sendRule(env: Env, contactId: number, rule: { template_id: number; params: string }, extra: Record<string, unknown>, label: string, ctx?: ExecutionContext) {
  const c = await env.DB.prepare("SELECT * FROM contacts WHERE id = ?").bind(contactId).first<any>();
  if (!c) return { ok: false, status: "error", error: "Contact not found" } as SendResult;
  const custom = JSON.parse(c.custom_json || "{}");
  const params = (JSON.parse(rule.params || "[]") as string[]).map((k) => String(extra[k] ?? c[k] ?? custom[k] ?? ""));
  return sendToContact(env, contactId, { template_id: rule.template_id, params }, { label }, undefined, ctx);
}

// ---------- 1. Website live chat ----------
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type" };
const cj = (d: unknown, status = 200) => json(d, status, CORS);

/** Public live-chat endpoints for public/livechat.js: POST /chat/start, POST /chat/send, GET /chat/poll. Off (404) unless WEBCHAT_ENABLED=1. */
export async function webchat(req: Request, env: Env, action: string, ctx?: ExecutionContext): Promise<{ res: Response; contactId?: number; body?: string }> {
  if (!on(env.WEBCHAT_ENABLED)) return { res: new Response("Not found", { status: 404 }) };
  if (req.method === "OPTIONS") return { res: new Response(null, { status: 204, headers: CORS }) };
  const db = env.DB, url = new URL(req.url);
  const b = req.method === "POST" ? (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>) : {};
  if (action === "start" && req.method === "POST") {
    const token = [...crypto.getRandomValues(new Uint8Array(24))].map((x) => x.toString(16).padStart(2, "0")).join(""), hash = await sha256(token);
    const c = await db.prepare(`INSERT INTO contacts (phone_number_id, wa_user_id, name, email, channel, source) VALUES ('webchat', ?, ?, ?, 'webchat', 'webchat') RETURNING id`)
      .bind(hash.slice(0, 24), s(b.name, 100) ?? "Website visitor", s(b.email, 200)).first<{ id: number }>();
    await db.prepare("INSERT INTO webchat_sessions (token_hash, contact_id) VALUES (?, ?)").bind(hash, c!.id).run();
    return { res: cj({ token }) };
  }
  const token = String(b.token ?? url.searchParams.get("token") ?? "");
  const sess = /^[a-f0-9]{48}$/.test(token) && await db.prepare("UPDATE webchat_sessions SET last_seen = CURRENT_TIMESTAMP WHERE token_hash = ? RETURNING contact_id").bind(await sha256(token)).first<{ contact_id: number }>();
  if (!sess) return { res: cj({ error: "unknown session" }, 401) };
  const cid = sess.contact_id;
  if (action === "send" && req.method === "POST") {
    const text = s(b.text, 4000);
    if (!text) return { res: cj({ error: "text required" }, 400) };
    const at = new Date().toISOString();
    const row = await db.prepare(`INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, sent_at) VALUES (?, 'webchat', ?, 'in', 'text', ?, ?) RETURNING id`)
      .bind(cid, `wc.${crypto.randomUUID()}`, text, at).first<{ id: number }>();
    await db.prepare("UPDATE contacts SET last_message_at = ?1, last_inbound_at = ?1, closed = 0 WHERE id = ?2").bind(at, cid).run();
    await emit(env, ctx, "message.received", { contact_id: cid, channel: "webchat", type: "text", body: text });
    return { res: cj({ id: row!.id }), contactId: cid, body: text };
  }
  if (action === "poll" && req.method === "GET") {
    const { results } = await db.prepare("SELECT id, direction, body, sent_at FROM messages WHERE contact_id = ? AND id > ? AND type != 'note' ORDER BY id LIMIT 100")
      .bind(cid, Math.max(0, Number(url.searchParams.get("after")) || 0)).all();
    return { res: cj({ items: results }) };
  }
  return { res: cj({ error: "not_found" }, 404) };
}

/** Agent reply to a live-chat visitor: stored and picked up by the widget's poll. Text only. */
export async function sendWebchat(env: Env, c: any, out: Outbound, by: { userId?: number; label: string }, ctx?: ExecutionContext): Promise<SendResult> {
  const text = "text" in out ? String(out.text ?? "").trim().slice(0, 4096) : "";
  if (!text) return { ok: false, status: "error", error: "Live chat visitors can only receive text messages" };
  const at = new Date().toISOString();
  const row = await env.DB.prepare(`INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, status, sent_by, sent_at) VALUES (?, 'webchat', ?, 'out', 'text', ?, 'delivered', ?, ?) RETURNING id`)
    .bind(c.id, `wc.${crypto.randomUUID()}`, text, by.userId ?? null, at).first<{ id: number }>();
  await env.DB.prepare("UPDATE contacts SET last_message_at = ? WHERE id = ?").bind(at, c.id).run();
  await emit(env, ctx, "message.sent", { contact_id: c.id, message_id: row!.id, type: "text", body: text, by: by.label, channel: "webchat" });
  return { ok: true, status: "delivered", id: row!.id };
}

// ---------- 2. Web lead forms ----------
const page = (title: string, body: string) => new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:16px system-ui;max-width:420px;margin:40px auto;padding:0 16px;color:#222}input,button{display:block;width:100%;box-sizing:border-box;margin:8px 0;padding:10px;font:inherit;border:1px solid #ccc;border-radius:8px}button{background:#128c7e;color:#fff;border:0}.hp{display:none}</style></head><body>${body}</body></html>`,
  { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

/** GET /f/:slug shows the form; POST saves a lead (contact + tag), optionally sends a welcome template (simulated by default). */
export async function leadForm(req: Request, env: Env, slug: string, ctx?: ExecutionContext): Promise<Response> {
  const f = await env.DB.prepare("SELECT * FROM lead_forms WHERE slug = ? AND active = 1").bind(slug).first<any>();
  if (!f) return new Response("Not found", { status: 404 });
  if (req.method === "GET") return page(f.title, `<h2>${esc(f.title)}</h2>${f.intro ? `<p>${esc(f.intro)}</p>` : ""}<form method="post">
<input name="name" placeholder="Name" required maxlength="100"><input name="phone" placeholder="WhatsApp number with country code" required maxlength="20">
<input name="email" type="email" placeholder="Email (optional)" maxlength="200"><input name="website" class="hp" tabindex="-1" autocomplete="off">
<label><input type="checkbox" name="opt_in" value="1" style="display:inline;width:auto"> Send me offers on WhatsApp</label><button>Send</button></form>`);
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const d = Object.fromEntries(new URLSearchParams(await req.text())) as Record<string, string>;
  if (d.website) return page(f.title, `<p>${esc(f.thank_you || "Thanks!")}</p>`); // honeypot
  const r = await upsertContact(env, { phone: d.phone, name: s(d.name, 100), email: s(d.email, 200) }, `form:${f.slug}`, ctx, true);
  if ("error" in r) return page(f.title, `<p>${esc(r.error)}</p><p><a href="">Back</a></p>`);
  const db = env.DB;
  await db.batch([
    db.prepare("UPDATE lead_forms SET submissions = submissions + 1 WHERE id = ?").bind(f.id),
    db.prepare("UPDATE contacts SET source = COALESCE(source, ?), opted_in = MAX(opted_in, ?) WHERE id = ?").bind(`form:${f.slug}`, d.opt_in === "1" ? 1 : 0, r.id),
    ...(f.tag_id ? [db.prepare("INSERT OR IGNORE INTO contact_tags (contact_id, tag_id) VALUES (?, ?)").bind(r.id, f.tag_id)] : []),
  ]);
  if (f.template_id) await sendRule(env, r.id, { template_id: f.template_id, params: '["name"]' }, {}, `form:${f.slug}`, ctx);
  await emit(env, ctx, "lead.created", { contact_id: r.id, form: f.slug });
  return page(f.title, `<p>${esc(f.thank_you || "Thanks! We'll message you on WhatsApp soon.")}</p>`);
}

// ---------- 3. Birthday/date + restock messages ----------
/** Daily: for each active date rule, message opted-in contacts whose custom date field (YYYY-MM-DD or MM-DD) is today, once a year. */
export async function runDateRules(env: Env, ctx?: ExecutionContext) {
  const db = env.DB, d = today(), md = d.slice(5);
  const rules = (await db.prepare("SELECT * FROM lifecycle_rules WHERE kind = 'date' AND active = 1 AND (last_run IS NULL OR last_run < ?)").bind(d).all<any>()).results;
  for (const r of rules) {
    await db.prepare("UPDATE lifecycle_rules SET last_run = ? WHERE id = ?").bind(d, r.id).run();
    const { results } = await db.prepare(`SELECT id FROM contacts WHERE opted_in = 1 AND opted_out = 0 AND blocked = 0
      AND substr(json_extract(custom_json, '$."' || ?1 || '"'), -5) = ?2`).bind(String(r.field).replace(/"/g, ""), md).all<{ id: number }>();
    for (const c of results) {
      const fresh = await db.prepare("INSERT OR IGNORE INTO lifecycle_sends (rule_id, contact_id, period) VALUES (?, ?, ?)").bind(r.id, c.id, d.slice(0, 4)).run();
      if (fresh.meta.changes) await sendRule(env, c.id, r, {}, `date:${r.field}`, ctx);
    }
  }
}

/** Sets stock; going from 0/unknown to >0 messages everyone on the product's waitlist with the restock rule's template. */
export async function setStock(env: Env, productId: number, stock: number, ctx?: ExecutionContext) {
  const db = env.DB;
  const p = await db.prepare("SELECT * FROM products WHERE id = ?").bind(productId).first<any>();
  if (!p) return { error: "product not found" };
  await db.prepare("UPDATE products SET stock = ? WHERE id = ?").bind(stock, productId).run();
  let notified = 0;
  const rule = (p.stock ?? 0) <= 0 && stock > 0 && await db.prepare("SELECT * FROM lifecycle_rules WHERE kind = 'restock' AND active = 1 ORDER BY id DESC LIMIT 1").first<any>();
  if (rule) for (const w of (await db.prepare("SELECT contact_id FROM restock_waitlist WHERE product_id = ? AND notified_at IS NULL").bind(productId).all<any>()).results) {
    const r = await sendRule(env, w.contact_id, rule, { product: p.name, price: p.price }, "restock", ctx);
    if (r.ok) { notified++; await db.prepare("UPDATE restock_waitlist SET notified_at = CURRENT_TIMESTAMP WHERE product_id = ? AND contact_id = ?").bind(productId, w.contact_id).run(); }
  }
  return { ok: true, stock, notified };
}

// ---------- 4. Analytics ----------
/** Revenue per broadcast: orders placed by its recipients within `days` after it was created. */
export async function campaignRoi(env: Env, days = 7) {
  const { results } = await env.DB.prepare(`SELECT b.id, b.name, b.created_at, COUNT(r.contact_id) AS recipients,
      SUM(r.status IN ('delivered','read','replied')) AS delivered, SUM(r.status IN ('read','replied')) AS read,
      (SELECT COUNT(DISTINCT o.contact_id) FROM orders o JOIN broadcast_recipients r2 ON r2.contact_id = o.contact_id AND r2.broadcast_id = b.id
        WHERE o.status != 'cancelled' AND o.created_at >= b.created_at AND o.created_at <= datetime(b.created_at, '+' || ?1 || ' days')) AS buyers,
      (SELECT COALESCE(SUM(o.total), 0) FROM orders o JOIN broadcast_recipients r2 ON r2.contact_id = o.contact_id AND r2.broadcast_id = b.id
        WHERE o.status != 'cancelled' AND o.created_at >= b.created_at AND o.created_at <= datetime(b.created_at, '+' || ?1 || ' days')) AS revenue
    FROM broadcasts b LEFT JOIN broadcast_recipients r ON r.broadcast_id = b.id GROUP BY b.id ORDER BY b.id DESC LIMIT 50`).bind(days).all<any>();
  return results.map((x) => ({ ...x, conversion: x.recipients ? Math.round((1000 * x.buyers) / x.recipients) / 10 : 0 }));
}

const STOP = new Set("the a an and or to of in on for is it i you we my me be are was this that with at by from have has not no yes do can will your our please hi hello thanks thank ok okay".split(" "));
export const POS = new Set("thanks thank great good love excellent amazing perfect happy awesome nice helpful fast best".split(" "));
export const NEG = new Set("bad worst late delay delayed refund broken angry terrible poor slow cancel complaint wrong missing disappointed scam useless".split(" "));
const DEFAULT_TOPICS = "pricing:price|cost|discount|offer;delivery:delivery|shipping|ship|track|courier;refund:refund|return|exchange;payment:pay|payment|card|invoice;booking:book|booking|appointment|slot;complaint:complaint|bad|worst|broken|angry";

/** Rule-based conversation mining over inbound text: topic counts, sentiment, top words and most negative contacts. No AI. */
export async function cxInsights(env: Env, days = 30) {
  const topics = String(env.CX_TOPICS ?? DEFAULT_TOPICS).split(";").map((t) => t.split(":")).filter((t) => t[1]).map(([name, kw]) => ({ name: name.trim(), kw: kw.split("|").map((k) => k.trim().toLowerCase()) }));
  const { results } = await env.DB.prepare(`SELECT contact_id, body FROM messages WHERE direction = 'in' AND body IS NOT NULL AND type IN ('text','comment','button','interactive')
    AND sent_at >= datetime('now', '-' || ? || ' days') ORDER BY id DESC LIMIT 20000`).bind(days).all<{ contact_id: number; body: string }>();
  const words = new Map<string, number>(), topicCount: Record<string, number> = Object.fromEntries(topics.map((t) => [t.name, 0])), negBy = new Map<number, number>();
  let positive = 0, negative = 0;
  for (const m of results) {
    const toks: string[] = m.body.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
    let p = 0, n = 0;
    for (const w of toks) { if (POS.has(w)) p++; if (NEG.has(w)) n++; if (w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)) words.set(w, (words.get(w) ?? 0) + 1); }
    for (const t of topics) if (t.kw.some((k) => toks.includes(k))) topicCount[t.name]++;
    if (p > n) positive++; else if (n > p) { negative++; negBy.set(m.contact_id, (negBy.get(m.contact_id) ?? 0) + 1); }
  }
  const worst = [...negBy].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const names = worst.length ? (await env.DB.prepare(`SELECT id, name, phone FROM contacts WHERE id IN (${worst.map(() => "?").join(",")})`).bind(...worst.map((w) => w[0])).all<any>()).results : [];
  return { messages: results.length, positive, negative, neutral: results.length - positive - negative, topics: topicCount,
    top_words: [...words].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([word, count]) => ({ word, count })),
    negative_contacts: worst.map(([id, count]) => ({ ...names.find((x: any) => x.id === id), id, count })) };
}

// ---------- API (session auth) ----------
export async function sleekApi(req: Request, env: Env, user: User, path: string[], ctx: ExecutionContext): Promise<Response | null> {
  const db = env.DB, M = req.method, [res, idStr, sub] = path, id = Number(idStr), isAdmin = user.role === "admin", q = new URL(req.url).searchParams;
  const b = async () => ((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>;
  const adminOnly = () => json({ error: "admin_only" }, 403);
  if (res === "sleek-features" && M === "GET") return json({ webchat: on(env.WEBCHAT_ENABLED) });

  if (res === "tickets") {
    if (M === "GET") return json((await db.prepare(`SELECT t.*, c.name, c.phone, u.email AS assignee FROM tickets t JOIN contacts c ON c.id = t.contact_id LEFT JOIN admin_users u ON u.id = t.assigned_to
      WHERE (?1 IS NULL OR t.status = ?1) AND (?2 IS NULL OR t.contact_id = ?2) ORDER BY CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.id DESC LIMIT 200`)
      .bind(q.get("status"), Number(q.get("contact_id")) || null).all()).results);
    const d = await b(), pr = ["low", "normal", "high", "urgent"].includes(d.priority) ? d.priority : undefined;
    if (M === "POST" && !idStr) {
      if (!Number(d.contact_id) || !s(d.subject)) return json({ error: "contact_id and subject required" }, 400);
      const t = await db.prepare("INSERT INTO tickets (contact_id, subject, priority, assigned_to, created_by) VALUES (?, ?, ?, ?, ?) RETURNING *")
        .bind(Number(d.contact_id), s(d.subject, 300), pr ?? "normal", Number(d.assigned_to) || null, user.email).first();
      await emit(env, ctx, "ticket.created", t); return json(t);
    }
    if (M === "PATCH" && id) {
      const st = ["open", "pending", "solved", "closed"].includes(d.status) ? d.status : null;
      const t = await db.prepare(`UPDATE tickets SET status = COALESCE(?1, status), priority = COALESCE(?2, priority), subject = COALESCE(?3, subject),
        assigned_to = CASE WHEN ?4 = 1 THEN ?5 ELSE assigned_to END, solved_at = CASE WHEN ?1 IN ('solved','closed') THEN COALESCE(solved_at, CURRENT_TIMESTAMP) WHEN ?1 IS NOT NULL THEN NULL ELSE solved_at END,
        updated_at = CURRENT_TIMESTAMP WHERE id = ?6 RETURNING *`).bind(st, pr ?? null, s(d.subject, 300), "assigned_to" in d ? 1 : 0, Number(d.assigned_to) || null, id).first();
      if (!t) return json({ error: "not_found" }, 404);
      await emit(env, ctx, "ticket.updated", t); return json(t);
    }
  }

  if (res === "coupon-campaigns") {
    if (M === "GET" && !idStr) return json((await db.prepare(`SELECT k.*, COUNT(c.id) AS issued, SUM(c.redeemed_at IS NOT NULL) AS redeemed FROM coupon_campaigns k LEFT JOIN coupon_codes c ON c.campaign_id = k.id GROUP BY k.id ORDER BY k.id DESC`).all()).results);
    if (M === "GET" && id) return json((await db.prepare("SELECT c.*, t.name, t.phone FROM coupon_codes c JOIN contacts t ON t.id = c.contact_id WHERE campaign_id = ? ORDER BY c.id DESC LIMIT 500").bind(id).all()).results);
    if (M === "POST" && !idStr) { if (!isAdmin) return adminOnly(); const d = await b();
      if (!s(d.name) || !s(d.discount)) return json({ error: "name and discount required" }, 400);
      return json(await db.prepare("INSERT INTO coupon_campaigns (name, discount, prefix, expires_at) VALUES (?, ?, ?, ?) RETURNING *")
        .bind(s(d.name, 100), s(d.discount, 100), (String(d.prefix ?? "SAVE").toUpperCase().replace(/[^A-Z0-9]/g, "") || "SAVE").slice(0, 10), s(d.expires_at, 10)).first()); }
    if (M === "POST" && id && sub === "issue") { // one code per contact per campaign; optionally sent as a text (24h window applies)
      const d = await b(), k = await db.prepare("SELECT * FROM coupon_campaigns WHERE id = ?").bind(id).first<any>();
      if (!k || !Number(d.contact_id)) return json({ error: "campaign and contact_id required" }, 400);
      const code = `${k.prefix}-${[...crypto.getRandomValues(new Uint8Array(4))].map((x) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[x % 32]).join("")}${Date.now().toString(36).slice(-2).toUpperCase()}`;
      await db.prepare("INSERT OR IGNORE INTO coupon_codes (campaign_id, code, contact_id) VALUES (?, ?, ?)").bind(id, code, Number(d.contact_id)).run();
      const row = await db.prepare("SELECT * FROM coupon_codes WHERE campaign_id = ? AND contact_id = ?").bind(id, Number(d.contact_id)).first<any>();
      const sent = d.send ? await sendToContact(env, Number(d.contact_id), { text: `Your code ${row.code}: ${k.discount}${k.expires_at ? ` (valid until ${k.expires_at})` : ""}` }, { userId: user.id, label: user.email }, undefined, ctx) : null;
      return json({ ...row, sent });
    }
  }
  if (res === "coupons" && idStr === "redeem" && M === "POST") {
    const d = await b(), code = String(d.code ?? "").trim().toUpperCase();
    const c = await db.prepare(`SELECT c.*, k.expires_at FROM coupon_codes c JOIN coupon_campaigns k ON k.id = c.campaign_id WHERE c.code = ?`).bind(code).first<any>();
    if (!c) return json({ error: "Unknown code" }, 404);
    if (c.redeemed_at) return json({ error: `Already redeemed ${c.redeemed_at}` }, 409);
    if (c.expires_at && c.expires_at < today()) return json({ error: "Code expired" }, 410);
    await db.prepare("UPDATE coupon_codes SET redeemed_at = CURRENT_TIMESTAMP WHERE id = ?").bind(c.id).run();
    await emit(env, ctx, "coupon.redeemed", { code, contact_id: c.contact_id }); return json({ ok: true, contact_id: c.contact_id });
  }

  if (res === "lead-forms") {
    if (M === "GET") return json((await db.prepare("SELECT * FROM lead_forms ORDER BY id DESC").all()).results);
    if (!isAdmin) return adminOnly();
    if (M === "POST") { const d = await b(), slug = String(d.slug ?? d.title ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
      if (!slug || !s(d.title)) return json({ error: "title required" }, 400);
      return json(await db.prepare("INSERT INTO lead_forms (slug, title, intro, tag_id, template_id, thank_you) VALUES (?, ?, ?, ?, ?, ?) RETURNING *")
        .bind(slug, s(d.title, 100), s(d.intro, 500), Number(d.tag_id) || null, Number(d.template_id) || null, s(d.thank_you, 300)).first().catch(() => null) ?? { error: "slug already used" }); }
    if (M === "DELETE" && id) { await db.prepare("DELETE FROM lead_forms WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }

  if (res === "lifecycle-rules") {
    if (M === "GET") return json((await db.prepare("SELECT r.*, t.name AS template FROM lifecycle_rules r LEFT JOIN templates t ON t.id = r.template_id ORDER BY r.id").all()).results);
    if (!isAdmin) return adminOnly();
    if (M === "POST") { const d = await b(), kind = d.kind === "restock" ? "restock" : "date";
      if (!Number(d.template_id) || (kind === "date" && !s(d.field))) return json({ error: "template_id (and field for date rules) required" }, 400);
      return json(await db.prepare("INSERT INTO lifecycle_rules (kind, field, template_id, params) VALUES (?, ?, ?, ?) RETURNING *")
        .bind(kind, kind === "date" ? s(d.field, 60) : null, Number(d.template_id), JSON.stringify(list(String(d.params ?? (kind === "restock" ? "name,product" : "name"))).slice(0, 10))).first()); }
    if (M === "DELETE" && id) { await db.prepare("DELETE FROM lifecycle_rules WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }

  if (res === "restock") {
    if (M === "GET") return json((await db.prepare(`SELECT p.id, p.name, p.price, p.stock, (SELECT COUNT(*) FROM restock_waitlist w WHERE w.product_id = p.id AND w.notified_at IS NULL) AS waiting
      FROM products p WHERE p.active = 1 ORDER BY p.name`).all()).results);
    const d = await b();
    if (M === "POST" && id && sub === "subscribe") { if (!Number(d.contact_id)) return json({ error: "contact_id required" }, 400);
      await db.prepare("INSERT INTO restock_waitlist (product_id, contact_id) VALUES (?, ?) ON CONFLICT DO UPDATE SET notified_at = NULL").bind(id, Number(d.contact_id)).run(); return json({ ok: true }); }
    if (M === "PATCH" && id) { if (!isAdmin) return adminOnly(); const r = await setStock(env, id, Math.max(0, Math.floor(Number(d.stock) || 0)), ctx); return json(r, "error" in r ? 404 : 200); }
  }

  if (res === "campaign-roi" && M === "GET") return json(await campaignRoi(env, Math.min(90, Math.max(1, Number(q.get("days")) || 7))));
  if (res === "cx-insights" && M === "GET") return json(await cxInsights(env, Math.min(365, Math.max(1, Number(q.get("days")) || 30))));
  return null;
}
