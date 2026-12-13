import { Env, json, list } from "./env.js";
import { storeFlows } from "./whapi.js";
import { User } from "./auth.js";
import { sendToContact, inWindow, Outbound, SendResult } from "./send.js";
import { emit, upsertContact } from "./connectors.js";
import { sha256, verifyMetaSignature } from "./crypto.js";

/**
 * WATI-style features (round 9): Instagram + Messenger channels with comment-to-DM auto-replies, Shopify/WooCommerce
 * order notifications and abandoned-cart recovery, a transactional notify API, an MCP server for AI tools, and a broadcast
 * ban-risk check. Everything external is off unless its flag is set; sends stay simulated unless SEND_MODE=live.
 */
const on = (v: unknown) => /^(1|true|yes|on)$/i.test(String(v ?? ""));
const s = (x: unknown, n = 500) => (x == null || x === "" ? null : String(x).slice(0, n));
const enc = new TextEncoder();
const CHANNEL: Record<string, string> = { instagram: "instagram", page: "messenger" };

// ---------- 1. Instagram + Messenger ----------
/** Meta webhook for Instagram and Facebook Page messaging (GET verify, POST events) at /meta/webhook. Off (404) unless META_SOCIAL_ENABLED=1. */
export async function socialWebhook(req: Request, env: Env, ctx?: ExecutionContext): Promise<{ res: Response; contacts: { id: number; body: string | null }[] }> {
  const none = { contacts: [] as { id: number; body: string | null }[] };
  if (!on(env.META_SOCIAL_ENABLED)) return { res: new Response("Not found", { status: 404 }), ...none };
  const url = new URL(req.url);
  if (req.method === "GET") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === env.WEBHOOK_VERIFY_TOKEN;
    return { res: new Response(ok ? url.searchParams.get("hub.challenge") ?? "" : "Forbidden", { status: ok ? 200 : 403 }), ...none };
  }
  const raw = await req.arrayBuffer();
  if (!(await verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), env.META_APP_SECRET))) return { res: new Response("Forbidden", { status: 403 }), ...none };
  const p = JSON.parse(new TextDecoder().decode(raw) || "{}"), channel = CHANNEL[p.object];
  if (!channel) return { res: new Response("OK"), ...none };
  const out: { id: number; body: string | null }[] = [];
  for (const e of p.entry ?? []) {
    for (const m of e.messaging ?? []) {
      if (!m.message || m.message.is_echo || !m.sender?.id) continue;
      const id = await saveInbound(env, channel, String(m.sender.id), null, String(m.message.mid ?? `${m.sender.id}.${m.timestamp}`), m.message.text ? "text" : "other",
        s(m.message.text, 8000), m.timestamp, m, ctx);
      if (id) out.push({ id, body: s(m.message.text, 8000) });
    }
    for (const ch of e.changes ?? []) { // Instagram "comments" / Page "feed" comment events
      const v = ch.value ?? {}, isIg = ch.field === "comments", isFb = ch.field === "feed" && v.item === "comment" && v.verb === "add";
      if (!isIg && !isFb) continue;
      const commentId = String(v.id ?? v.comment_id ?? ""), from = v.from ?? {}, text = s(v.text ?? v.message, 2000);
      if (!commentId || !from.id || from.id === e.id) continue;
      const cid = await saveInbound(env, channel, String(from.id), s(from.username ?? from.name, 200), `c.${commentId}`, "comment", text, v.created_time ?? Date.now() / 1000, v, ctx);
      if (cid) await commentReply(env, channel, cid, commentId, text ?? "");
    }
  }
  return { res: new Response("OK"), contacts: out };
}

async function saveInbound(env: Env, channel: string, userId: string, name: string | null, mid: string, type: string, body: string | null, ts: unknown, raw: unknown, ctx?: ExecutionContext) {
  const db = env.DB, n = Number(ts) || Date.now() / 1000, at = new Date((n > 1e12 ? n : n * 1000)).toISOString();
  const c = await db.prepare(`INSERT INTO contacts (phone_number_id, wa_user_id, name, username, channel, source) VALUES (?1, ?2, ?3, ?3, ?1, ?1)
    ON CONFLICT(phone_number_id, wa_user_id) DO UPDATE SET name = COALESCE(name, excluded.name) RETURNING id`).bind(channel, userId, name).first<{ id: number }>();
  const ins = await db.prepare(`INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, sent_at, raw_json) VALUES (?, ?, ?, 'in', ?, ?, ?, ?)
    ON CONFLICT(phone_number_id, wa_message_id) DO NOTHING`).bind(c!.id, channel, mid, type, body, at, JSON.stringify(raw).slice(0, 20000)).run();
  if (!ins.meta.changes) return 0;
  // A public comment does not open the 24h DM window; a DM does.
  await db.prepare(`UPDATE contacts SET last_message_at = ?1, ${type === "comment" ? "" : "last_inbound_at = ?1,"} closed = 0 WHERE id = ?2`).bind(at, c!.id).run();
  await emit(env, ctx, "message.received", { contact_id: c!.id, channel, type, body });
  return c!.id;
}

/** Comment-to-DM: the first matching keyword rule sends one private reply to the commenter (Meta allows one per comment). */
async function commentReply(env: Env, channel: string, contactId: number, commentId: string, text: string) {
  const rules = (await env.DB.prepare("SELECT * FROM comment_rules WHERE active = 1 AND platform IN ('any', ?) ORDER BY id").bind(channel).all<any>()).results;
  const t = text.toLowerCase(), r = rules.find((x) => x.keyword === "*" || list(x.keyword.toLowerCase()).some((k) => t.includes(k)));
  if (!r) return;
  await env.DB.prepare("UPDATE comment_rules SET hits = hits + 1 WHERE id = ?").bind(r.id).run();
  await metaSend(env, { id: contactId, channel }, { comment_id: commentId }, r.reply, "comment-rule");
}

const socialLive = (env: Env) => on(env.META_SOCIAL_ENABLED) && env.SEND_MODE === "live" && !!env.META_PAGE_TOKEN;
async function metaSend(env: Env, c: { id: number; channel: string }, recipient: object, text: string, label: string, userId?: number) {
  let mid = `sim.${crypto.randomUUID()}`, status = "simulated", error: string | null = null;
  if (socialLive(env)) {
    try {
      const r = await fetch(`https://graph.facebook.com/${env.GRAPH_API_VERSION}/me/messages`, { method: "POST", signal: AbortSignal.timeout(15_000),
        headers: { authorization: `Bearer ${env.META_PAGE_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ recipient, message: { text }, messaging_type: "RESPONSE" }) });
      const j = (await r.json().catch(() => ({}))) as any;
      if (r.ok && j.message_id) { mid = j.message_id; status = "sent"; } else { status = "failed"; error = String(j.error?.message ?? `HTTP ${r.status}`).slice(0, 300); }
    } catch (e) { status = "failed"; error = (e as Error).message.slice(0, 300); }
  }
  const row = await env.DB.prepare(`INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, status, error, sent_by, sent_at) VALUES (?, ?, ?, 'out', 'text', ?, ?, ?, ?, ?) RETURNING id`)
    .bind(c.id, c.channel, mid, text, status, error, userId ?? null, new Date().toISOString()).first<{ id: number }>();
  await env.DB.prepare("UPDATE contacts SET last_message_at = ? WHERE id = ?").bind(new Date().toISOString(), c.id).run();
  return { ok: status !== "failed", status, error: error ?? undefined, id: row!.id, label };
}

/** Outbound for Instagram/Messenger contacts: text only, inside Meta's 24h window. Simulated unless META_SOCIAL_ENABLED=1, SEND_MODE=live and META_PAGE_TOKEN. */
export async function sendSocial(env: Env, c: any, out: Outbound, by: { userId?: number; label: string }, ctx?: ExecutionContext): Promise<SendResult> {
  const text = "text" in out ? String(out.text ?? "").trim().slice(0, 1000) : "";
  if (!text) return { ok: false, status: "error", error: "Instagram/Messenger contacts can only receive text messages here" };
  if (!inWindow(c)) return { ok: false, status: "error", error: "Outside the 24-hour window for this channel" };
  const r = await metaSend(env, c, { id: c.wa_user_id }, text, by.label, by.userId);
  if (r.ok) await emit(env, ctx, "message.sent", { contact_id: c.id, message_id: r.id, type: "text", body: text, by: by.label, channel: c.channel });
  return { ok: r.ok, status: r.status, error: r.error, id: r.id };
}

// ---------- 2. Shopify / WooCommerce ----------
async function hmacB64(secret: string, raw: ArrayBuffer) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, raw))));
}
const EVENTS: Record<string, string> = {
  "orders/create": "order_created", "orders/fulfilled": "order_fulfilled", "orders/cancelled": "order_cancelled", "checkouts/create": "cart_abandoned", "checkouts/update": "cart_abandoned",
  "order.created": "order_created", "order.completed": "order_fulfilled", "order.cancelled": "order_cancelled", "cart.abandoned": "cart_abandoned",
};
/** Normalises a Shopify or WooCommerce payload into the fields templates can use. */
export function normalise(platform: string, o: any) {
  const b = o.billing ?? o.billing_address ?? {}, sh = o.shipping_address ?? o.shipping ?? {}, cu = o.customer ?? {};
  return {
    id: String(o.id ?? o.token ?? ""), phone: String(o.phone ?? cu.phone ?? b.phone ?? sh.phone ?? "").replace(/[^\d]/g, ""),
    name: s([b.first_name ?? cu.first_name, b.last_name ?? cu.last_name].filter(Boolean).join(" "), 200), email: s(o.email ?? b.email ?? cu.email, 200),
    order: s(o.name ?? o.order_number ?? o.number, 50), total: s([o.total_price ?? o.total, o.currency].filter(Boolean).join(" "), 50),
    url: s(o.abandoned_checkout_url ?? o.order_status_url ?? o.checkout_url, 500),
    tracking: s(o.fulfillments?.[0]?.tracking_url ?? o.tracking_url, 500), status: s(o.status ?? o.fulfillment_status, 30), platform,
  };
}
/** POST /store/webhook/shopify|woocommerce. Off (404) unless STORE_ENABLED=1; HMAC-checked with SHOPIFY_WEBHOOK_SECRET / WOO_WEBHOOK_SECRET. */
export async function storeWebhook(req: Request, env: Env, platform: string, ctx?: ExecutionContext): Promise<Response> {
  if (!on(env.STORE_ENABLED) || req.method !== "POST" || !["shopify", "woocommerce"].includes(platform)) return new Response("Not found", { status: 404 });
  const secret = String((platform === "shopify" ? env.SHOPIFY_WEBHOOK_SECRET : env.WOO_WEBHOOK_SECRET) ?? "");
  const raw = await req.arrayBuffer();
  const sig = req.headers.get(platform === "shopify" ? "x-shopify-hmac-sha256" : "x-wc-webhook-signature");
  if (!secret || !sig || sig !== (await hmacB64(secret, raw))) return new Response("Forbidden", { status: 403 });
  let topic = req.headers.get(platform === "shopify" ? "x-shopify-topic" : "x-wc-webhook-topic") ?? "";
  const o = JSON.parse(new TextDecoder().decode(raw) || "{}");
  if (topic === "order.updated") topic = o.status === "completed" ? "order.completed" : o.status === "cancelled" ? "order.cancelled" : "";
  const event = EVENTS[topic];
  if (!event) return new Response("OK"); // ignored topic
  await handleStoreEvent(env, platform, event, normalise(platform, o), ctx);
  return new Response("OK");
}

export async function handleStoreEvent(env: Env, platform: string, event: string, d: ReturnType<typeof normalise>, ctx?: ExecutionContext) {
  const db = env.DB, log = (status: string, cid: number | null, detail: unknown) =>
    db.prepare("INSERT INTO store_events (platform, event, external_id, contact_id, status, detail) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING").bind(platform, event, d.id, cid, status, JSON.stringify(detail).slice(0, 2000)).run();
  if (!d.id) return;
  if (await db.prepare("SELECT 1 FROM store_events WHERE platform = ? AND event = ? AND external_id = ?").bind(platform, event, d.id).first()) return; // idempotent
  const u = await upsertContact(env, { phone: d.phone, name: d.name, email: d.email, tags: platform }, `store:${platform}`, ctx);
  if ("error" in u) return void (await log("skipped", null, { error: u.error }));
  if (event === "cart_abandoned") {
    const mins = Math.max(5, Number(env.CART_RECOVERY_MINUTES) || 60);
    await db.prepare(`INSERT INTO carts (platform, external_id, contact_id, url, total, remind_at) VALUES (?, ?, ?, ?, ?, datetime('now', ?))
      ON CONFLICT(platform, external_id) DO UPDATE SET url = excluded.url, total = excluded.total`).bind(platform, d.id, u.id, d.url, d.total, `+${mins} minutes`).run();
    return void (await log("queued", u.id, d));
  }
  if (event === "order_created") // an order after a reminder counts as recovered
    await db.prepare("UPDATE carts SET status = CASE status WHEN 'reminded' THEN 'recovered' ELSE 'converted' END WHERE contact_id = ? AND status IN ('open', 'reminded')").bind(u.id).run();
  await log((await notify(env, event, u.id, d, ctx)).status, u.id, d);
  await storeFlows(env, platform, event, u.id, d, ctx);
}

/** Sends the template mapped to a store event; params are field names from the normalised order (name, order, total, url, tracking). */
export async function notify(env: Env, event: string, contactId: number, d: Record<string, any>, ctx?: ExecutionContext): Promise<SendResult> {
  const r = await env.DB.prepare("SELECT * FROM notification_rules WHERE event = ? AND active = 1").bind(event).first<any>();
  if (!r) return { ok: false, status: "no_rule" };
  const params = (JSON.parse(r.params || "[]") as string[]).map((k) => String(d[k] ?? ""));
  const res = await sendToContact(env, contactId, { template_id: r.template_id, params }, { label: `store:${event}` }, undefined, ctx);
  if (res.id) await env.DB.prepare("UPDATE messages SET flow = ? WHERE id = ?").bind(event, res.id).run(); // per-flow report
  return res;
}

/** Cron: sends the cart-recovery template once for carts left open past CART_RECOVERY_MINUTES. */
export async function recoverCarts(env: Env, ctx?: ExecutionContext) {
  if (!on(env.STORE_ENABLED)) return;
  const due = (await env.DB.prepare("SELECT * FROM carts WHERE status = 'open' AND remind_at <= datetime('now') LIMIT 50").all<any>()).results;
  for (const c of due) {
    await env.DB.prepare("UPDATE carts SET status = 'reminded' WHERE id = ?").bind(c.id).run();
    const name = (await env.DB.prepare("SELECT name FROM contacts WHERE id = ?").bind(c.contact_id).first<any>())?.name;
    await notify(env, "cart_abandoned", c.contact_id, { name, url: c.url, total: c.total }, ctx);
  }
}

// ---------- 3. Transactional notify API (public, API key) ----------
/** POST /api/v1/notify {phone, template_id | template, params[], name?}: upserts the contact and sends one template message. */
export async function notifyApi(env: Env, b: Record<string, any>, keyName: string, ctx?: ExecutionContext) {
  const t = await env.DB.prepare("SELECT id FROM templates WHERE id = ? OR name = ? ORDER BY id LIMIT 1").bind(Number(b.template_id) || 0, String(b.template ?? "")).first<any>();
  if (!t) return json({ error: "template not found" }, 404);
  const u = await upsertContact(env, { phone: b.phone, name: b.name }, `api:${keyName}`, ctx);
  if ("error" in u) return json(u, 400);
  const r = await sendToContact(env, u.id, { template_id: t.id, params: Array.isArray(b.params) ? b.params : [] }, { label: `api:${keyName}` }, undefined, ctx);
  return json({ contact_id: u.id, ...r }, r.ok ? 200 : 422);
}

// ---------- 4. MCP server ----------
const TOOLS = [
  { name: "search_contacts", description: "Find contacts by name, phone or email", inputSchema: { type: "object", properties: { q: { type: "string" } } } },
  { name: "get_conversation", description: "Last 30 messages with a contact", inputSchema: { type: "object", properties: { contact_id: { type: "number" } }, required: ["contact_id"] } },
  { name: "send_message", description: "Send a text reply to a contact (24h window, simulated unless SEND_MODE=live)", inputSchema: { type: "object", properties: { contact_id: { type: "number" }, text: { type: "string" } }, required: ["contact_id", "text"] } },
  { name: "set_stage", description: "Move a contact to a lifecycle stage", inputSchema: { type: "object", properties: { contact_id: { type: "number" }, stage: { type: "string" } }, required: ["contact_id", "stage"] } },
];
/** Model Context Protocol endpoint (POST /mcp, JSON-RPC, Bearer API key). Off (404) unless MCP_ENABLED=1. */
export async function mcp(req: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (!on(env.MCP_ENABLED) || req.method !== "POST") return new Response("Not found", { status: 404 });
  const token = /^Bearer (wcl_[a-f0-9]{64})$/.exec(req.headers.get("authorization") ?? "")?.[1];
  const key = token && await env.DB.prepare("UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE key_hash = ? AND revoked = 0 RETURNING name").bind(await sha256(token)).first<any>();
  if (!key) return json({ error: "unauthorized" }, 401);
  const m = (await req.json().catch(() => ({}))) as any;
  if (m.id == null) return new Response(null, { status: 202 }); // notification
  const ok = (result: unknown) => json({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "initialize") return ok({ protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "whatsapp-crm-lite", version: "1.0" } });
  if (m.method === "ping") return ok({});
  if (m.method === "tools/list") return ok({ tools: TOOLS });
  if (m.method !== "tools/call") return json({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } });
  const a = m.params?.arguments ?? {}, db = env.DB, text = (x: unknown, isError = false) => ok({ content: [{ type: "text", text: JSON.stringify(x) }], isError });
  switch (m.params?.name) {
    case "search_contacts": return text((await db.prepare("SELECT id, name, phone, email, stage, channel, last_message_at FROM contacts WHERE name LIKE ?1 OR phone LIKE ?1 OR email LIKE ?1 ORDER BY last_message_at DESC LIMIT 20").bind(`%${a.q ?? ""}%`).all()).results);
    case "get_conversation": return text((await db.prepare("SELECT direction, type, body, status, sent_at FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT 30").bind(Number(a.contact_id)).all()).results.reverse());
    case "send_message": { const r = await sendToContact(env, Number(a.contact_id), { text: String(a.text ?? "") }, { label: `mcp:${key.name}` }, undefined, ctx); return text(r, !r.ok); }
    case "set_stage": {
      if (!list(env.STAGES || "new,qualified,customer,lost").includes(a.stage)) return text({ error: "unknown stage" }, true);
      await db.prepare("UPDATE contacts SET stage = ? WHERE id = ?").bind(a.stage, Number(a.contact_id)).run(); return text({ ok: true });
    }
  }
  return text({ error: "unknown tool" }, true);
}

// ---------- 5. Broadcast ban-risk check ----------
/** Account health over 30 days plus an optional pre-send check for one broadcast. Score 100 = safe. */
export async function broadcastRisk(env: Env, broadcastId?: number) {
  const db = env.DB;
  const m = await db.prepare(`SELECT COUNT(*) AS sent, SUM(status = 'failed') AS failed, SUM(status = 'read') AS read_n, SUM(status IN ('delivered', 'read')) AS delivered
    FROM messages WHERE direction = 'out' AND broadcast_id IS NOT NULL AND created_at >= datetime('now', '-30 days')`).first<any>();
  const opt = await db.prepare("SELECT COUNT(*) AS n FROM consent_log WHERE action = 'opt_out' AND created_at >= datetime('now', '-30 days')").first<any>();
  const sent = m?.sent || 0, pct = (x: number) => (sent ? Math.round((x / sent) * 1000) / 10 : 0);
  const health = { sent_30d: sent, failed_pct: pct(m?.failed || 0), read_pct: pct(m?.read_n || 0), opt_outs_30d: opt?.n || 0, opt_out_pct: pct(opt?.n || 0) };
  let score = 100; const reasons: string[] = [];
  if (health.opt_out_pct > 2) { score -= 30; reasons.push(`Opt-out rate ${health.opt_out_pct}% (keep under 2%)`); }
  if (health.failed_pct > 10) { score -= 20; reasons.push(`Failed rate ${health.failed_pct}% (check numbers and templates)`); }
  if (sent >= 50 && health.read_pct < 30) { score -= 15; reasons.push(`Read rate ${health.read_pct}% is low: messages may feel irrelevant`); }
  let broadcast: any = null;
  if (broadcastId) {
    const b = await db.prepare("SELECT b.*, t.category, t.status AS tstatus FROM broadcasts b LEFT JOIN templates t ON t.id = b.template_id WHERE b.id = ?").bind(broadcastId).first<any>();
    if (b) {
      const aud = `FROM contacts c WHERE c.opted_in = 1 AND c.opted_out = 0 AND c.blocked = 0 AND c.phone IS NOT NULL AND (?1 IS NULL OR c.stage = ?1) AND (?2 IS NULL OR EXISTS (SELECT 1 FROM contact_tags t WHERE t.contact_id = c.id AND t.tag_id = ?2))`;
      const a = await db.prepare(`SELECT COUNT(*) AS n, SUM(EXISTS (SELECT 1 FROM messages x WHERE x.contact_id = c.id AND x.broadcast_id IS NOT NULL AND x.created_at >= datetime('now', '-7 days'))) AS recent,
        SUM(c.last_inbound_at IS NULL) AS never ${aud}`).bind(b.stage ?? null, b.tag_id ?? null).first<any>();
      const n = a?.n || 0, recentPct = n ? Math.round(((a.recent || 0) / n) * 100) : 0, neverPct = n ? Math.round(((a.never || 0) / n) * 100) : 0;
      broadcast = { id: b.id, audience: n, got_broadcast_last_7d_pct: recentPct, never_replied_pct: neverPct, template_category: b.category, template_status: b.tstatus };
      if (recentPct > 30) { score -= 15; reasons.push(`${recentPct}% of this audience already got a broadcast this week`); }
      if (neverPct > 50) { score -= 15; reasons.push(`${neverPct}% of this audience never wrote to you: more likely to block or report`); }
      if (["PAUSED", "REJECTED", "DISABLED"].includes(b.tstatus)) { score -= 40; reasons.push(`Template is ${String(b.tstatus).toLowerCase()} in Meta`); }
      if (n > 1000 && sent < 200) { score -= 10; reasons.push("Large send from a number with little recent volume: ramp up gradually"); }
    }
  }
  score = Math.max(0, score);
  return { score, risk: score >= 80 ? "low" : score >= 55 ? "medium" : "high", reasons, health, broadcast };
}

// ---------- 6. Team app API ----------
export async function watiApi(req: Request, env: Env, user: User, path: string[], _ctx: ExecutionContext): Promise<Response | null> {
  const db = env.DB, M = req.method, [res, idStr] = path, id = Number(idStr), isAdmin = user.role === "admin";
  const b = async () => ((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>;
  if (res === "wati-features" && M === "GET") return json({ social: on(env.META_SOCIAL_ENABLED), social_live: socialLive(env), store: on(env.STORE_ENABLED), mcp: on(env.MCP_ENABLED),
    cart_minutes: Math.max(5, Number(env.CART_RECOVERY_MINUTES) || 60) });
  if (res === "broadcast-risk" && M === "GET") return json(await broadcastRisk(env, Number(new URL(req.url).searchParams.get("broadcast_id")) || undefined));
  if (res === "comment-rules") {
    if (M === "GET") return json((await db.prepare("SELECT * FROM comment_rules ORDER BY id").all()).results);
    if (!isAdmin) return json({ error: "admin_only" }, 403);
    if (M === "POST") { const d = await b(); if (!s(d.keyword) || !s(d.reply)) return json({ error: "keyword and reply required" }, 400);
      return json(await db.prepare("INSERT INTO comment_rules (keyword, reply, platform) VALUES (?, ?, ?) RETURNING *").bind(s(d.keyword, 200), s(d.reply, 1000), ["instagram", "messenger"].includes(d.platform) ? d.platform : "any").first()); }
    if (M === "DELETE" && id) { await db.prepare("DELETE FROM comment_rules WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }
  if (res === "notification-rules") {
    if (M === "GET") return json((await db.prepare("SELECT n.*, t.name AS template FROM notification_rules n LEFT JOIN templates t ON t.id = n.template_id ORDER BY event").all()).results);
    if (!isAdmin) return json({ error: "admin_only" }, 403);
    if (M === "POST") { const d = await b();
      if (!["order_created", "order_fulfilled", "order_cancelled", "cart_abandoned", "order_confirm", "review_request"].includes(d.event) || !Number(d.template_id)) return json({ error: "event and template_id required" }, 400);
      const params = JSON.stringify(list(String(d.params ?? "name")).slice(0, 10));
      return json(await db.prepare(`INSERT INTO notification_rules (event, template_id, params, active) VALUES (?, ?, ?, ?) ON CONFLICT(event) DO UPDATE SET template_id = excluded.template_id, params = excluded.params, active = excluded.active RETURNING *`)
        .bind(d.event, Number(d.template_id), params, d.active === false ? 0 : 1).first()); }
    if (M === "DELETE" && idStr) { await db.prepare("DELETE FROM notification_rules WHERE event = ?").bind(idStr).run(); return json({ ok: true }); }
  }
  if (res === "store" && M === "GET") return json({
    carts: (await db.prepare("SELECT k.*, c.name, c.phone FROM carts k LEFT JOIN contacts c ON c.id = k.contact_id ORDER BY k.id DESC LIMIT 100").all()).results,
    events: (await db.prepare("SELECT * FROM store_events ORDER BY id DESC LIMIT 100").all()).results,
    stats: await db.prepare("SELECT COUNT(*) AS carts, SUM(status = 'reminded') AS reminded, SUM(status = 'converted') AS converted, SUM(status = 'recovered') AS recovered FROM carts").first() });
  return null;
}
