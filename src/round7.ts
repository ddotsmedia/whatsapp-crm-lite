import { wabaTokens } from "./setup.js";
import { numbers } from "./numbers.js";
import { handleCallEvent } from "./calling.js";
import webpush from "web-push";
import { assertPublicUrl } from "./net.js";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Env, json, list } from "./env.js";
import { User } from "./auth.js";
import { sendToContact } from "./send.js";

/**
 * Round 7: consent log, push alerts (PWA), appointments, payment links, Meta template sync, cost tracking,
 * WhatsApp Flows forms, agent leaderboard, broadcast A/B results, call log (calling is a stub behind CALLING_ENABLED).
 * Nothing here sends a real WhatsApp message unless SEND_MODE=live (all sends go through sendToContact).
 */
const live = (env: Env) => env.SEND_MODE === "live";
const token = () => crypto.randomUUID().replace(/-/g, "");
const setting = async (env: Env, key: string) => (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>())?.value;
const putSetting = (env: Env, key: string, value: string) => env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value).run();
const csv = (rows: any[], cols: string[]) => [cols.join(","), ...rows.map((r) => cols.map((c) => `"${String(r[c] ?? "").replace(/^(?=[=+\-@\t\r])/, "'").replace(/"/g, '""')}"`).join(","))].join("\n");

// ---------- Cost tracking ----------
/** Estimated price per delivered template message (USD). Edit on the Costs page to match Meta's current rate card for your markets. */
export const DEFAULT_RATES: Record<string, Record<string, number>> = { default: { marketing: 0.025, utility: 0.004, authentication: 0.004, service: 0 } };
async function rates(env: Env) { try { return { ...DEFAULT_RATES, ...JSON.parse((await setting(env, "rates")) ?? "{}") }; } catch { return DEFAULT_RATES; } }
/** Since 1 Oct 2026 Meta charges for service (in-window) messages after this many per number each month. */
export const FREE_SERVICE = 1000;
const SERVICE_THIS_MONTH = "direction = 'out' AND category = 'service' AND COALESCE(status, '') != 'failed' AND created_at >= strftime('%Y-%m-01', 'now')";
/** Free service messages used this month, per WhatsApp number. */
export async function serviceAllowance(env: Env) {
  const used = (await env.DB.prepare(`SELECT phone_number_id AS id, COUNT(*) AS n FROM messages WHERE ${SERVICE_THIS_MONTH} GROUP BY 1`).all<{ id: string; n: number }>()).results;
  return (await numbers(env)).map((x) => ({ id: x.id, label: x.label, used: used.find((u) => u.id === x.id)?.n ?? 0, free: FREE_SERVICE }));
}
/** Records category + estimated cost on an outbound message. Service messages cost the utility rate (or your own service rate) once the free allowance is used. */
export async function applyCost(env: Env, messageId: number, category: string, phone: string | null, pnid?: string) {
  const r = await rates(env);
  const prefix = Object.keys(r).filter((k) => k !== "default" && (phone ?? "").startsWith(k)).sort((a, b) => b.length - a.length)[0];
  const rate = (k: string) => r[prefix ?? "default"]?.[k] ?? r.default[k] ?? 0;
  let cost = rate(category);
  if (category === "service") {
    const n = pnid ? (await env.DB.prepare(`SELECT COUNT(*) AS n FROM messages WHERE phone_number_id = ? AND id != ? AND ${SERVICE_THIS_MONTH}`).bind(pnid, messageId).first<{ n: number }>())!.n : 0;
    cost = n < FREE_SERVICE ? 0 : rate("service") || rate("utility");
  }
  await env.DB.prepare("UPDATE messages SET category = ?, cost = ? WHERE id = ?").bind(category, cost, messageId).run();
}

// ---------- Push alerts ----------
async function vapid(env: Env) {
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) return { publicKey: String(env.VAPID_PUBLIC_KEY), privateKey: String(env.VAPID_PRIVATE_KEY) };
  const s = await setting(env, "vapid");
  if (s) return JSON.parse(s) as { publicKey: string; privateKey: string };
  const k = webpush.generateVAPIDKeys(); // generated once and kept in the database
  await putSetting(env, "vapid", JSON.stringify(k));
  return k;
}
/** Alerts carry customer names and text, so they stop as soon as an account is disabled or expires. */
const ACTIVE = "user_id IN (SELECT id FROM admin_users WHERE disabled = 0 AND (expires_at IS NULL OR expires_at > datetime('now')))";
/** Push alert to one person's devices. */
export const pushToUser = async (env: Env, userId: number, msg: { title: string; body: string; url: string }) =>
  pushAll(env, (await env.DB.prepare(`SELECT endpoint, sub_json FROM push_subs WHERE user_id = ? AND ${ACTIVE}`).bind(userId).all<any>()).results, msg);
/** Sends to each subscription. Dead subscriptions are removed. */
async function pushAll(env: Env, subs: any[], msg: { title: string; body: string; url: string }) {
  if (!subs.length) return;
  const k = await vapid(env), payload = JSON.stringify(msg);
  await Promise.all(subs.map((s) => webpush.sendNotification(JSON.parse(s.sub_json), payload, { vapidDetails: { subject: String(env.VAPID_SUBJECT ?? "mailto:admin@localhost"), ...k }, TTL: 3600 })
    .catch(async (e: any): Promise<unknown> => (e?.statusCode === 404 || e?.statusCode === 410) && env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ?").bind(s.endpoint).run())));
}
/** Sends a push alert to the contact's assigned agent (or everyone if unassigned). */
export async function notifyPush(env: Env, contactId: number, text: string | null) {
  const c = await env.DB.prepare("SELECT name, phone, assigned_to FROM contacts WHERE id = ?").bind(contactId).first<any>();
  if (!c) return;
  const subs = (await env.DB.prepare(`SELECT endpoint, sub_json FROM push_subs WHERE (?1 IS NULL OR user_id = ?1) AND ${ACTIVE}`).bind(c.assigned_to ?? null).all<any>()).results;
  await pushAll(env, subs, { title: c.name || (c.phone ? "+" + c.phone : "New message"), body: (text ?? "📎 Attachment").slice(0, 140), url: `/admin/#inbox` });
}

// ---------- Payments ----------
export async function markPaid(env: Env, linkId: number, ref?: string) {
  const p = await env.DB.prepare("UPDATE payment_links SET status = 'paid', paid_at = datetime('now'), provider_ref = COALESCE(?, provider_ref) WHERE id = ? AND status = 'pending' RETURNING *").bind(ref ?? null, linkId).first<any>();
  if (!p) return false;
  if (p.order_id) await env.DB.prepare("UPDATE orders SET status = 'paid', updated_at = datetime('now') WHERE id = ?").bind(p.order_id).run();
  await env.DB.prepare("INSERT INTO activity (contact_id, user_email, action, detail) VALUES (?, 'system', 'payment_paid', ?)").bind(p.contact_id, JSON.stringify({ amount: p.amount, currency: p.currency })).run();
  return true;
}
/** Public pages: /pay/:token (demo checkout page) and Stripe webhook. Returns null when not a payment route. */
export async function payPublic(req: Request, env: Env, path: string[]): Promise<Response> {
  const [tok, action] = path;
  if (tok === "stripe-webhook" && req.method === "POST") {
    const raw = await req.text(), sig = req.headers.get("stripe-signature") ?? "", secret = String(env.STRIPE_WEBHOOK_SECRET ?? "");
    const t = /t=(\d+)/.exec(sig)?.[1], v1 = /v1=([0-9a-f]+)/.exec(sig)?.[1];
    const want = secret && t ? createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex") : "";
    if (!want || !v1 || want.length !== v1.length || !timingSafeEqual(Buffer.from(want), Buffer.from(v1)) || Math.abs(Date.now() / 1000 - Number(t)) > 300) return json({ error: "bad signature" }, 400);
    const ev = JSON.parse(raw);
    if (ev.type === "checkout.session.completed") {
      const p = await env.DB.prepare("SELECT id FROM payment_links WHERE token = ?").bind(String(ev.data?.object?.client_reference_id ?? "")).first<any>();
      if (p) await markPaid(env, p.id, ev.data.object.id);
    }
    return json({ ok: true });
  }
  const p = await env.DB.prepare("SELECT * FROM payment_links WHERE token = ?").bind(tok ?? "").first<any>();
  if (!p) return new Response("Payment link not found", { status: 404 });
  const demo = p.provider === "demo" && !live(env);
  if (action === "simulate" && req.method === "POST" && demo) { await markPaid(env, p.id, "demo"); return Response.redirect(new URL(`/pay/${tok}`, req.url).toString(), 303); }
  const esc = (s: string) => String(s ?? "").replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment</title><link rel="stylesheet" href="/style.css"></head>
<body><div class="login-bg"><div class="card narrow"><h2>${esc(p.description || "Payment")}</h2><p style="font-size:2em">${esc(p.currency)} ${Number(p.amount).toFixed(2)}</p>
<p>Status: <b>${esc(p.status)}</b></p>${p.status === "pending" && demo ? `<form method="post" action="/pay/${esc(tok)}/simulate"><button class="primary wide">Simulate payment (test mode)</button></form><p class="muted">Demo checkout. No money moves. Set STRIPE_SECRET_KEY or PAYMENT_LINK_URL for real payments.</p>` : ""}</div></div></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } });
}
async function createLink(env: Env, origin: string, p: { amount: number; currency: string; description: string; tok: string }) {
  if (env.STRIPE_SECRET_KEY) {
    const f = new URLSearchParams({ mode: "payment", client_reference_id: p.tok, success_url: `${origin}/pay/${p.tok}`, "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": p.currency.toLowerCase(), "line_items[0][price_data][unit_amount]": String(Math.round(p.amount * 100)), "line_items[0][price_data][product_data][name]": p.description || "Payment" });
    const r = (await (await fetch("https://api.stripe.com/v1/checkout/sessions", { method: "POST", headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}` }, body: f, signal: AbortSignal.timeout(15000) })).json()) as any;
    if (!r?.url) throw new Error(r?.error?.message ?? "Stripe error");
    return { provider: "stripe", url: r.url as string, ref: r.id as string };
  }
  if (env.PAYMENT_LINK_URL) // e.g. https://pay.example.com/?amount={amount}&currency={currency}&ref={ref}
    return { provider: "custom", url: String(env.PAYMENT_LINK_URL).replace(/\{(amount|currency|ref|description)\}/g, (_, k) => encodeURIComponent(k === "ref" ? p.tok : String((p as any)[k]))), ref: null };
  return { provider: "demo", url: `${origin}/pay/${p.tok}`, ref: null };
}

// ---------- Inbound hooks (called from the webhook) ----------
/** Saves a WhatsApp Flow form submission (interactive nfm_reply). Returns true when handled. */
export async function handleFormReply(env: Env, contactId: number, m: any): Promise<boolean> {
  const nfm = m?.interactive?.nfm_reply;
  if (m?.type !== "interactive" || !nfm) return false;
  let data: Record<string, any> = {};
  try { data = JSON.parse(nfm.response_json ?? "{}"); } catch {}
  const formId = Number(/^form:(\d+)/.exec(String(data.flow_token ?? ""))?.[1]);
  delete data.flow_token;
  await saveResponse(env, formId, contactId, data);
  return true;
}
async function saveResponse(env: Env, formId: number, contactId: number, data: Record<string, any>) {
  const f = await env.DB.prepare("SELECT * FROM wa_forms WHERE id = ?").bind(formId).first<any>();
  if (!f) return;
  await env.DB.prepare("INSERT INTO form_responses (form_id, contact_id, data_json) VALUES (?, ?, ?)").bind(formId, contactId, JSON.stringify(data).slice(0, 20000)).run();
  if (!f.save_to_contact) return;
  const cols = ["name", "email", "company"].filter((k) => typeof data[k] === "string" && data[k]);
  const extra = Object.fromEntries(Object.entries(data).filter(([k]) => !cols.includes(k)).map(([k, v]) => [k, String(v).slice(0, 500)]));
  await env.DB.prepare(`UPDATE contacts SET ${cols.map((k) => `${k} = ?, `).join("")}custom_json = json_patch(COALESCE(custom_json, '{}'), ?) WHERE id = ?`)
    .bind(...cols.map((k) => String(data[k]).slice(0, 200)), JSON.stringify(extra), contactId).run();
}
/** Webhook changes outside "messages": template status updates and call events. */
export async function handleOtherChange(env: Env, change: any) {
  const v = change?.value ?? {};
  if (change?.field === "message_template_status_update") {
    await env.DB.prepare("UPDATE templates SET status = ?, reason = ?, synced_at = datetime('now') WHERE meta_id = ? OR (meta_id IS NULL AND name = ? AND language = ?)")
      .bind(String(v.event ?? "").toUpperCase().slice(0, 20), v.reason && v.reason !== "NONE" ? String(v.reason).slice(0, 300) : null, String(v.message_template_id ?? ""), String(v.message_template_name ?? ""), String(v.message_template_language ?? "")).run();
  } else if (change?.field === "calls") {
    const pnid = String(v.metadata?.phone_number_id ?? "");
    for (const call of (Array.isArray(v.calls) ? v.calls : []).slice(0, 20)) await handleCallEvent(env, pnid, call);
  }
}

// ---------- Appointment reminders (cron) ----------
export async function remindAppointments(env: Env, ctx?: ExecutionContext) {
  const hours = Number((await setting(env, "appt_reminder_hours")) ?? 3);
  const due = (await env.DB.prepare(`SELECT * FROM appointments WHERE reminded = 0 AND status IN ('booked','confirmed')
    AND julianday(starts_at) BETWEEN julianday('now') AND julianday('now', '+' || ? || ' hours') LIMIT 20`).bind(hours).all<any>()).results;
  const tpl = Number(await setting(env, "appt_reminder_template")) || 0;
  for (const a of due) {
    await env.DB.prepare("UPDATE appointments SET reminded = 1 WHERE id = ?").bind(a.id).run();
    const at = new Date(a.starts_at).toUTCString().slice(0, 22) + " UTC";
    let r = await sendToContact(env, a.contact_id, { text: `Reminder: ${a.title} on ${at}.` }, { label: "appointment-reminder" }, undefined, ctx);
    if (!r.ok && tpl) r = await sendToContact(env, a.contact_id, { template_id: tpl, params: [a.title, at] }, { label: "appointment-reminder" }, undefined, ctx);
  }
}

// ---------- Team API ----------
const ROUTES = ["consent", "push", "appointments", "payments", "templates", "costs", "forms", "leaderboard", "broadcasts", "calls"];
export async function round7Api(req: Request, env: Env, user: User, path: string[], ctx: ExecutionContext): Promise<Response | null> {
  const db = env.DB, M = req.method, [res, idStr, sub] = path, id = Number(idStr), isAdmin = user.role === "admin";
  if (!ROUTES.includes(res)) return null;
  if (res === "templates" && idStr !== "sync") return null;          // rest lives in connectors.ts
  if (res === "broadcasts" && sub !== "ab") return null;
  const q = new URL(req.url).searchParams, origin = new URL(req.url).origin;
  const b = M === "GET" || M === "DELETE" ? {} : (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
  const admin = () => (isAdmin ? null : json({ error: "forbidden" }, 403));
  const days = Math.min(365, Math.max(1, Number(q.get("days")) || 30));

  if (res === "consent") {
    const rows = (await db.prepare(`SELECT l.*, c.name, c.phone FROM consent_log l JOIN contacts c ON c.id = l.contact_id
      WHERE (?1 IS NULL OR l.contact_id = ?1) ORDER BY l.id DESC LIMIT 2000`).bind(Number(q.get("contact_id")) || null).all<any>()).results;
    if (q.get("format") === "csv") return new Response(csv(rows, ["created_at", "contact_id", "name", "phone", "action", "source"]), { headers: { "content-type": "text/csv", "content-disposition": "attachment; filename=consent-log.csv" } });
    return json(rows);
  }

  if (res === "push") {
    if (M === "GET") return json({ key: (await vapid(env)).publicKey });
    if (M === "POST" && idStr === "subscribe") {
      if (typeof b.endpoint !== "string" || !/^https:\/\//.test(b.endpoint) || !b.keys?.p256dh) return json({ error: "Invalid subscription" }, 400);
      try { await assertPublicUrl(b.endpoint); } catch { return json({ error: "Invalid subscription" }, 400); }
      await db.prepare("INSERT INTO push_subs (endpoint, user_id, sub_json) VALUES (?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, sub_json = excluded.sub_json")
        .bind(b.endpoint, user.id, JSON.stringify({ endpoint: b.endpoint, keys: b.keys })).run();
      return json({ ok: true });
    }
    if (M === "POST" && idStr === "test") {
      const subs = (await db.prepare("SELECT sub_json FROM push_subs WHERE user_id = ?").bind(user.id).all<any>()).results, k = await vapid(env);
      const out = await Promise.allSettled(subs.map((s) => webpush.sendNotification(JSON.parse(s.sub_json), JSON.stringify({ title: "Ddotscrm", body: "Push alerts work 🎉", url: "/admin/#home" }), { vapidDetails: { subject: String(env.VAPID_SUBJECT ?? "mailto:admin@localhost"), ...k } })));
      return json({ sent: out.filter((o) => o.status === "fulfilled").length, devices: subs.length });
    }
  }

  if (res === "appointments") {
    if (M === "GET") return json((await db.prepare(`SELECT a.*, c.name AS contact_name, c.phone AS contact_phone FROM appointments a JOIN contacts c ON c.id = a.contact_id
      WHERE (?1 IS NULL OR a.contact_id = ?1) AND (?2 IS NOT NULL OR julianday(a.starts_at) >= julianday('now', '-1 day')) ORDER BY a.starts_at LIMIT 500`).bind(Number(q.get("contact_id")) || null, q.get("all")).all()).results);
    if (M === "POST") {
      const start = new Date(b.starts_at), minutes = Math.min(600, Math.max(5, Number(b.minutes) || 30));
      if (!Number(b.contact_id) || isNaN(+start) || !String(b.title ?? "").trim()) return json({ error: "Contact, title and time required" }, 400);
      const s = start.toISOString(), e = new Date(+start + minutes * 60000).toISOString();
      const clash = await db.prepare(`SELECT id FROM appointments WHERE status IN ('booked','confirmed') AND (?3 IS NULL OR assigned_to = ?3)
        AND julianday(starts_at) < julianday(?2) AND julianday(starts_at, '+' || minutes || ' minutes') > julianday(?1)`).bind(s, e, Number(b.assigned_to) || null).first();
      if (clash && !b.force) return json({ error: "That time overlaps another appointment", clash: true }, 409);
      const r = await db.prepare("INSERT INTO appointments (contact_id, title, starts_at, minutes, note, assigned_to, created_by) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id")
        .bind(Number(b.contact_id), String(b.title).trim().slice(0, 200), s, minutes, b.note || null, Number(b.assigned_to) || user.id, user.email).first<{ id: number }>();
      const sent = b.notify ? await sendToContact(env, Number(b.contact_id), { text: `Your appointment "${String(b.title).trim()}" is booked for ${new Date(s).toUTCString().slice(0, 22)} UTC. Reply to change it.` }, { userId: user.id, label: user.email }, undefined, ctx) : null;
      return json({ ...r, sent }, 201);
    }
    if (id && M === "PATCH") {
      const sets: string[] = [], a: unknown[] = [];
      if (b.status) { sets.push("status = ?"); a.push(b.status); }
      if (b.starts_at) { sets.push("starts_at = ?, reminded = 0"); a.push(new Date(b.starts_at).toISOString()); }
      for (const k of ["title", "note", "minutes", "assigned_to"]) if (k in b) { sets.push(`${k} = ?`); a.push(b[k]); }
      if (sets.length) await db.prepare(`UPDATE appointments SET ${sets.join(", ")} WHERE id = ?`).bind(...a, id).run().catch(() => null);
      return json({ ok: true });
    }
    if (id && M === "DELETE") { await db.prepare("DELETE FROM appointments WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }

  if (res === "payments") {
    if (M === "GET") return json((await db.prepare(`SELECT p.*, c.name AS contact_name, c.phone AS contact_phone FROM payment_links p JOIN contacts c ON c.id = p.contact_id
      WHERE (?1 IS NULL OR p.contact_id = ?1) ORDER BY p.id DESC LIMIT 300`).bind(Number(q.get("contact_id")) || null).all()).results);
    if (M === "POST") {
      const amount = Math.round(Number(b.amount) * 100) / 100, currency = String(b.currency || env.CURRENCY || "AED").toUpperCase().slice(0, 3);
      if (!Number(b.contact_id) || !(amount > 0)) return json({ error: "Contact and an amount above 0 required" }, 400);
      const tok = token(), description = String(b.description ?? "").slice(0, 200);
      let link; try { link = await createLink(env, origin, { amount, currency, description, tok }); } catch (e) { return json({ error: (e as Error).message }, 502); }
      const r = await db.prepare(`INSERT INTO payment_links (token, contact_id, order_id, amount, currency, description, provider, url, provider_ref, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, url`)
        .bind(tok, Number(b.contact_id), Number(b.order_id) || null, amount, currency, description, link.provider, link.url, link.ref, user.email).first<any>();
      const sent = b.send ? await sendToContact(env, Number(b.contact_id), { text: `${description || "Payment"}: ${currency} ${amount.toFixed(2)}\nPay here: ${link.url}` }, { userId: user.id, label: user.email }, undefined, ctx) : null;
      return json({ ...r, provider: link.provider, sent }, 201);
    }
    if (id && M === "PATCH") {
      if (b.status === "paid") return json({ ok: await markPaid(env, id, "manual") });
      if (b.status === "cancelled") await db.prepare("UPDATE payment_links SET status = 'cancelled' WHERE id = ? AND status = 'pending'").bind(id).run();
      return json({ ok: true });
    }
  }

  if (res === "templates" && M === "POST") { // POST templates/sync
    const deny = admin(); if (deny) return deny;
    const accounts = await wabaTokens(env); let n = 0;
    if (!accounts.length) return json({ error: "Add an access token and WABA ID (WhatsApp numbers page, or WHATSAPP_ACCESS_TOKEN and ALLOWED_WABA_IDS) to sync templates from Meta" }, 400);
    for (const { waba, token } of accounts) {
    let url = `https://graph.facebook.com/${env.GRAPH_API_VERSION}/${waba}/message_templates?fields=id,name,language,status,category,components,rejected_reason&limit=100`;
    for (let page = 0; url && page < 10; page++) { // read-only: listing templates costs nothing
      const r = (await (await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) })).json()) as any;
      if (!Array.isArray(r?.data)) return json({ error: r?.error?.message ?? "Meta request failed" }, 502);
      for (const t of r.data) {
        const cat = String(t.category ?? "").toLowerCase(), body = t.components?.find((c: any) => c.type === "BODY")?.text ?? "";
        await db.prepare(`INSERT INTO templates (name, language, category, body, status, meta_id, reason, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
          ON CONFLICT(name, language) DO UPDATE SET category = excluded.category, body = excluded.body, status = excluded.status, meta_id = excluded.meta_id, reason = excluded.reason, synced_at = excluded.synced_at`)
          .bind(t.name, t.language, ["utility", "marketing", "authentication"].includes(cat) ? cat : "utility", body.slice(0, 1024), String(t.status ?? "").slice(0, 20), String(t.id), t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : null).run();
        n++;
      }
      url = r.paging?.next ?? "";
    }
    }
    return json({ ok: true, synced: n });
  }

  if (res === "costs") {
    if (idStr === "rates") {
      if (M === "GET") return json(await rates(env));
      const deny = admin(); if (deny) return deny;
      if (M === "PUT") { if (!b.default || typeof b.default !== "object") return json({ error: "A default rate row is required" }, 400); await putSetting(env, "rates", JSON.stringify(b)); return json({ ok: true }); }
    }
    const since = `-${days} days`;
    const [byCat, byMonth, byBroadcast, byAgent] = await Promise.all([
      db.prepare("SELECT COALESCE(category, 'service') AS category, COUNT(*) AS messages, ROUND(SUM(COALESCE(cost, 0)), 4) AS cost FROM messages WHERE direction = 'out' AND COALESCE(status, '') != 'failed' AND created_at >= datetime('now', ?) GROUP BY 1 ORDER BY 3 DESC").bind(since).all(),
      db.prepare("SELECT substr(created_at, 1, 7) AS month, COUNT(*) AS messages, ROUND(SUM(COALESCE(cost, 0)), 4) AS cost FROM messages WHERE direction = 'out' AND COALESCE(status, '') != 'failed' GROUP BY 1 ORDER BY 1 DESC LIMIT 12").all(),
      db.prepare("SELECT b.id, b.name, COUNT(m.id) AS messages, ROUND(SUM(COALESCE(m.cost, 0)), 4) AS cost FROM broadcasts b JOIN messages m ON m.broadcast_id = b.id WHERE COALESCE(m.status, '') != 'failed' AND m.created_at >= datetime('now', ?) GROUP BY b.id ORDER BY cost DESC LIMIT 20").bind(since).all(),
      db.prepare("SELECT COALESCE(u.email, 'automation') AS agent, COUNT(*) AS messages, ROUND(SUM(COALESCE(m.cost, 0)), 4) AS cost FROM messages m LEFT JOIN admin_users u ON u.id = m.sent_by WHERE m.direction = 'out' AND m.broadcast_id IS NULL AND COALESCE(m.status, '') != 'failed' AND m.created_at >= datetime('now', ?) GROUP BY 1 ORDER BY cost DESC").bind(since).all(),
    ]);
    const total = (byCat.results as any[]).reduce((s, r) => s + r.cost, 0);
    return json({ days, total: Math.round(total * 10000) / 10000, simulated: !live(env), allowance: await serviceAllowance(env), by_category: byCat.results, by_month: byMonth.results, by_broadcast: byBroadcast.results, by_agent: byAgent.results });
  }

  if (res === "forms") {
    if (M === "GET" && !id) return json((await db.prepare("SELECT f.*, (SELECT COUNT(*) FROM form_responses r WHERE r.form_id = f.id) AS responses FROM wa_forms f ORDER BY f.id DESC").all()).results);
    const f = id ? await db.prepare("SELECT * FROM wa_forms WHERE id = ?").bind(id).first<any>() : null;
    if (id && !f) return json({ error: "Form not found" }, 404);
    if (M === "GET" && sub === "responses") return json((await db.prepare("SELECT r.*, c.name AS contact_name, c.phone AS contact_phone FROM form_responses r JOIN contacts c ON c.id = r.contact_id WHERE r.form_id = ? ORDER BY r.id DESC LIMIT 500").bind(id).all()).results);
    if (M === "GET" && sub === "flow-json") return json(flowJson(f));
    if (M === "POST" && sub === "send") return json(await sendToContact(env, Number(b.contact_id), { form_id: id }, { userId: user.id, label: user.email }, undefined, ctx));
    if (M === "POST" && sub === "simulate") { // test a submission locally without Meta
      if (live(env)) return json({ error: "Only in simulate mode" }, 400);
      await saveResponse(env, id, Number(b.contact_id), b.data && typeof b.data === "object" ? b.data : {}); return json({ ok: true });
    }
    const deny = admin(); if (deny) return deny;
    if (M === "POST" || (id && M === "PUT")) {
      const fields = (Array.isArray(b.fields) ? b.fields : []).map((x: any) => ({ name: String(x.name ?? "").replace(/[^a-z0-9_]/gi, "_").slice(0, 40), label: String(x.label ?? x.name ?? "").slice(0, 60), type: ["text", "email", "phone", "number", "date", "textarea"].includes(x.type) ? x.type : "text", required: !!x.required })).filter((x: any) => x.name).slice(0, 20);
      if (!String(b.name ?? "").trim() || !String(b.body ?? "").trim() || !fields.length) return json({ error: "Name, message text and at least one field required" }, 400);
      const v = [String(b.name).trim().slice(0, 80), String(b.body).slice(0, 1024), String(b.cta || "Open form").slice(0, 20), JSON.stringify(fields), b.meta_flow_id || null, b.save_to_contact === false ? 0 : 1];
      if (M === "POST") return json(await db.prepare("INSERT INTO wa_forms (name, body, cta, fields_json, meta_flow_id, save_to_contact) VALUES (?, ?, ?, ?, ?, ?) RETURNING id").bind(...v).first(), 201);
      await db.prepare("UPDATE wa_forms SET name = ?, body = ?, cta = ?, fields_json = ?, meta_flow_id = ?, save_to_contact = ? WHERE id = ?").bind(...v, id).run();
      return json({ ok: true });
    }
    if (id && M === "DELETE") { await db.batch([db.prepare("DELETE FROM form_responses WHERE form_id = ?").bind(id), db.prepare("DELETE FROM wa_forms WHERE id = ?").bind(id)]); return json({ ok: true }); }
  }

  if (res === "leaderboard") {
    const since = `-${days} days`;
    return json((await db.prepare(`SELECT u.id, u.email,
        (SELECT COUNT(*) FROM messages m WHERE m.sent_by = u.id AND m.direction = 'out' AND m.created_at >= datetime('now', ?1)) AS replies,
        (SELECT COUNT(DISTINCT m.contact_id) FROM messages m WHERE m.sent_by = u.id AND m.direction = 'out' AND m.created_at >= datetime('now', ?1)) AS chats,
        (SELECT ROUND(AVG((julianday(o.created_at) - julianday(i.created_at)) * 1440), 1) FROM messages o JOIN messages i ON i.id = (SELECT MAX(x.id) FROM messages x WHERE x.contact_id = o.contact_id AND x.direction = 'in' AND x.id < o.id)
          WHERE o.sent_by = u.id AND o.direction = 'out' AND o.broadcast_id IS NULL AND o.created_at >= datetime('now', ?1)
          AND NOT EXISTS (SELECT 1 FROM messages y WHERE y.contact_id = o.contact_id AND y.direction = 'out' AND y.id > i.id AND y.id < o.id)) AS avg_reply_min,
        (SELECT ROUND(AVG(rating), 2) FROM csat s WHERE s.agent_id = u.id AND s.created_at >= datetime('now', ?1)) AS csat,
        (SELECT COUNT(*) FROM tasks t WHERE t.assigned_to = u.id AND t.done = 1) AS tasks_done,
        (SELECT COUNT(*) FROM appointments a WHERE a.assigned_to = u.id AND a.created_at >= datetime('now', ?1)) AS appointments,
        (SELECT ROUND(COALESCE(SUM(p.amount), 0), 2) FROM payment_links p WHERE p.created_by = u.email AND p.status = 'paid' AND p.created_at >= datetime('now', ?1)) AS collected
      FROM admin_users u WHERE u.disabled = 0 ORDER BY replies DESC`).bind(since).all()).results);
  }

  if (res === "broadcasts") { // GET broadcasts/:id/ab — results per variant
    return json((await db.prepare(`SELECT r.variant, t.name AS template, COUNT(*) AS total,
        SUM(CASE WHEN r.status IN ('sent','simulated','delivered','read') THEN 1 ELSE 0 END) AS sent,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM messages m WHERE m.broadcast_id = r.broadcast_id AND m.contact_id = r.contact_id AND m.status IN ('delivered','read')) THEN 1 ELSE 0 END) AS delivered,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM messages m WHERE m.broadcast_id = r.broadcast_id AND m.contact_id = r.contact_id AND m.status = 'read') THEN 1 ELSE 0 END) AS read_count,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM messages m WHERE m.contact_id = r.contact_id AND m.direction = 'in' AND m.id > (SELECT MIN(x.id) FROM messages x WHERE x.broadcast_id = r.broadcast_id AND x.contact_id = r.contact_id)) THEN 1 ELSE 0 END) AS replied
      FROM broadcast_recipients r JOIN broadcasts b ON b.id = r.broadcast_id JOIN templates t ON t.id = CASE WHEN r.variant = 'B' THEN b.template_b_id ELSE b.template_id END
      WHERE r.broadcast_id = ? GROUP BY r.variant ORDER BY r.variant`).bind(id).all()).results);
  }

  if (res === "calls") {
    if (M === "GET") return json((await db.prepare("SELECT k.id, k.contact_id, k.wa_call_id, k.direction, k.status, k.seconds, k.by_user, k.created_at, k.ended_at, c.name AS contact_name, c.phone AS contact_phone FROM calls k LEFT JOIN contacts c ON c.id = k.contact_id WHERE (?1 IS NULL OR k.contact_id = ?1) ORDER BY k.id DESC LIMIT 300").bind(Number(q.get("contact_id")) || null).all()).results);
    if (M === "POST") {
      if (env.CALLING_ENABLED !== "1") return json({ error: "Calling is off. Set CALLING_ENABLED=1 once your number has the WhatsApp Calling API enabled." }, 501);
      if (live(env)) return json({ error: "Live calling needs a browser softphone (WebRTC), which isn't built yet. Calls are logged from the webhook." }, 501);
      await db.prepare("INSERT INTO calls (contact_id, direction, status, seconds, by_user) VALUES (?, 'out', 'simulated', 0, ?)").bind(Number(b.contact_id), user.email).run();
      return json({ ok: true, status: "simulated" });
    }
  }
  return null;
}

/** Builds a starter WhatsApp Flow JSON (one screen) from the form's fields, to paste into Meta's Flow builder. */
function flowJson(f: any) {
  const fields = JSON.parse(f.fields_json) as { name: string; label: string; type: string; required: boolean }[];
  const input = (x: (typeof fields)[0]) => x.type === "date" ? { type: "DatePicker", name: x.name, label: x.label, required: x.required }
    : x.type === "textarea" ? { type: "TextArea", name: x.name, label: x.label, required: x.required }
    : { type: "TextInput", name: x.name, label: x.label, required: x.required, "input-type": x.type === "phone" ? "phone" : x.type === "email" ? "email" : x.type === "number" ? "number" : "text" };
  return { version: "6.0", screens: [{ id: "FORM", title: f.name.slice(0, 30), terminal: true, success: true, data: {},
    layout: { type: "SingleColumnLayout", children: [{ type: "Form", name: "form", children: [...fields.map(input),
      { type: "Footer", label: "Submit", "on-click-action": { name: "complete", payload: Object.fromEntries(fields.map((x) => [x.name, `\${form.${x.name}}`])) } }] }] } }] };
}
