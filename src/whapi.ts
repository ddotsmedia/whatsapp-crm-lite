import { Env, json } from "./env.js";
import { User } from "./auth.js";
import { emit } from "./connectors.js";
import { notify } from "./wati.js";

/**
 * Whapi-style store flows (round 11), on the official Cloud API only: COD order confirmation with Confirm/Cancel template
 * buttons (reply recorded, optionally tagged/cancelled in Shopify), review requests a set time after fulfilment, and a
 * per-flow report. Needs STORE_ENABLED=1; confirmation also needs ORDER_CONFIRM_ENABLED=1 and reviews REVIEW_REQUEST_ENABLED=1.
 * Store write-back only runs with SHOPIFY_WRITE_ENABLED=1 + SHOPIFY_SHOP + SHOPIFY_ADMIN_TOKEN; otherwise it is logged as skipped.
 */
const on = (v: unknown) => /^(1|true|yes|on)$/i.test(String(v ?? ""));
type Order = { id: string; order: string | null; total: string | null; [k: string]: any };

/** Called from handleStoreEvent after the normal notification. */
export async function storeFlows(env: Env, platform: string, event: string, contactId: number, d: Order, ctx?: ExecutionContext) {
  const db = env.DB;
  if (event === "order_created" && on(env.ORDER_CONFIRM_ENABLED)) {
    const r = await db.prepare("INSERT INTO order_confirmations (platform, external_id, contact_id, order_name, total) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING")
      .bind(platform, d.id, contactId, d.order, d.total).run();
    if (r.meta.changes) await notify(env, "order_confirm", contactId, d, ctx);
  }
  if (event === "order_fulfilled" && on(env.REVIEW_REQUEST_ENABLED)) {
    const days = Math.max(0, Number(env.REVIEW_REQUEST_DAYS ?? 3) || 0);
    await db.prepare("INSERT INTO review_requests (platform, external_id, contact_id, order_name, send_at) VALUES (?, ?, ?, ?, datetime('now', ?)) ON CONFLICT DO NOTHING")
      .bind(platform, d.id, contactId, d.order, `+${days} days`).run();
  }
  if (event === "order_cancelled") {
    await db.prepare("UPDATE review_requests SET status = 'cancelled' WHERE platform = ? AND external_id = ? AND status = 'scheduled'").bind(platform, d.id).run();
    await db.prepare("UPDATE order_confirmations SET status = 'cancelled', answered_at = COALESCE(answered_at, CURRENT_TIMESTAMP) WHERE platform = ? AND external_id = ? AND status = 'pending'").bind(platform, d.id).run();
  }
}

const YES = /^\s*(confirm(ed)?|yes|ok(ay)?|✅)\b/i, NO = /^\s*(cancel(led)?|no|❌)\b/i;
/** Inbound hook: a Confirm/Cancel reply (button or typed) to the latest pending confirmation from the last 7 days. True = handled. */
export async function handleOrderReply(env: Env, contactId: number, m: any, body: string | null, ctx?: ExecutionContext): Promise<boolean> {
  if (!on(env.ORDER_CONFIRM_ENABLED) || !body || body.length > 40) return false;
  const answer = YES.test(body) || /confirm/i.test(m.button?.payload ?? "") ? "confirmed" : NO.test(body) || /cancel/i.test(m.button?.payload ?? "") ? "cancelled" : null;
  if (!answer) return false;
  const oc = await env.DB.prepare("SELECT * FROM order_confirmations WHERE contact_id = ? AND status = 'pending' AND created_at >= datetime('now', '-7 days') ORDER BY id DESC LIMIT 1").bind(contactId).first<any>();
  if (!oc) return false;
  const sync = await storeWriteBack(env, oc, answer);
  await env.DB.prepare("UPDATE order_confirmations SET status = ?, store_sync = ?, answered_at = CURRENT_TIMESTAMP WHERE id = ?").bind(answer, sync, oc.id).run();
  await emit(env, ctx, `order.${answer}`, { contact_id: contactId, platform: oc.platform, order_id: oc.external_id, order: oc.order_name });
  return true;
}

/** Tags the Shopify order (whatsapp-confirmed / whatsapp-cancelled) and, with ORDER_CONFIRM_AUTO_CANCEL=1, cancels it. Off by default. */
async function storeWriteBack(env: Env, oc: any, answer: string): Promise<string> {
  if (oc.platform !== "shopify" || !on(env.SHOPIFY_WRITE_ENABLED) || !env.SHOPIFY_SHOP || !env.SHOPIFY_ADMIN_TOKEN) return "skipped";
  const base = `https://${String(env.SHOPIFY_SHOP).replace(/^https?:\/\//, "")}/admin/api/2024-10`;
  const h = { "x-shopify-access-token": String(env.SHOPIFY_ADMIN_TOKEN), "content-type": "application/json" };
  try {
    const tag = await fetch(`${base}/graphql.json`, { method: "POST", headers: h, body: JSON.stringify({
      query: "mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }",
      variables: { id: `gid://shopify/Order/${oc.external_id}`, tags: [`whatsapp-${answer}`] } }) });
    let out = `tag:${tag.status}`;
    if (answer === "cancelled" && on(env.ORDER_CONFIRM_AUTO_CANCEL))
      out += ` cancel:${(await fetch(`${base}/orders/${oc.external_id}/cancel.json`, { method: "POST", headers: h, body: "{}" })).status}`;
    return out;
  } catch (e: any) { return `error:${String(e.message).slice(0, 100)}`; }
}

/** Cron: sends due review requests and expires confirmations unanswered after 7 days. */
export async function runStoreFlows(env: Env, ctx?: ExecutionContext) {
  if (!on(env.STORE_ENABLED)) return;
  const db = env.DB;
  await db.prepare("UPDATE order_confirmations SET status = 'expired' WHERE status = 'pending' AND created_at < datetime('now', '-7 days')").run();
  if (!on(env.REVIEW_REQUEST_ENABLED)) return;
  const due = (await db.prepare("SELECT r.*, c.name FROM review_requests r LEFT JOIN contacts c ON c.id = r.contact_id WHERE r.status = 'scheduled' AND r.send_at <= datetime('now') LIMIT 50").all<any>()).results;
  for (const r of due) {
    await db.prepare("UPDATE review_requests SET status = 'sent' WHERE id = ?").bind(r.id).run();
    const res = await notify(env, "review_request", r.contact_id, { name: r.name, order: r.order_name }, ctx);
    if (!res.ok) await db.prepare("UPDATE review_requests SET status = 'failed' WHERE id = ?").bind(r.id).run();
  }
}

/** Per-flow report over N days: sends, delivery/read rates, stop replies, plus confirmation, review and cart-recovery outcomes. */
export async function flowReport(env: Env, days = 30) {
  const db = env.DB, since = `-${Math.min(365, Math.max(1, days))} days`;
  const flows = (await db.prepare(`SELECT m.flow, COUNT(*) AS sent, SUM(m.status IN ('delivered', 'read')) AS delivered, SUM(m.status = 'read') AS read_n, SUM(m.status = 'failed') AS failed,
      (SELECT COUNT(DISTINCT l.contact_id) FROM consent_log l WHERE l.action = 'opt_out' AND l.created_at >= datetime('now', ?1)
        AND l.contact_id IN (SELECT x.contact_id FROM messages x WHERE x.flow = m.flow AND x.created_at >= datetime('now', ?1))) AS stop_replies
    FROM messages m WHERE m.direction = 'out' AND m.flow IS NOT NULL AND m.created_at >= datetime('now', ?1) GROUP BY m.flow ORDER BY sent DESC`).bind(since).all<any>()).results
    .map((f) => ({ ...f, delivery_pct: f.sent ? Math.round((f.delivered / f.sent) * 100) : 0, read_pct: f.sent ? Math.round((f.read_n / f.sent) * 100) : 0 }));
  const confirmations = await db.prepare(`SELECT COUNT(*) AS total, SUM(status = 'confirmed') AS confirmed, SUM(status = 'cancelled') AS cancelled, SUM(status = 'pending') AS pending, SUM(status = 'expired') AS expired
    FROM order_confirmations WHERE created_at >= datetime('now', ?)`).bind(since).first();
  const reviews = await db.prepare(`SELECT COUNT(*) AS total, SUM(status = 'scheduled') AS scheduled, SUM(status = 'sent') AS sent, SUM(status = 'failed') AS failed FROM review_requests WHERE created_at >= datetime('now', ?)`).bind(since).first();
  const carts = await db.prepare(`SELECT COUNT(*) AS total, SUM(status = 'recovered') AS recovered, ROUND(SUM(CASE WHEN status = 'recovered' THEN CAST(total AS REAL) ELSE 0 END), 2) AS recovered_value
    FROM carts WHERE created_at >= datetime('now', ?)`).bind(since).first();
  return { days, flows, confirmations, reviews, carts };
}

export async function whapiApi(req: Request, env: Env, user: User, path: string[]): Promise<Response | null> {
  const [res] = path, db = env.DB;
  if (req.method !== "GET") return null;
  if (res === "store-flows") return json({
    enabled: { store: on(env.STORE_ENABLED), confirm: on(env.ORDER_CONFIRM_ENABLED), reviews: on(env.REVIEW_REQUEST_ENABLED), shopify_write: on(env.SHOPIFY_WRITE_ENABLED) && !!env.SHOPIFY_ADMIN_TOKEN },
    review_days: Math.max(0, Number(env.REVIEW_REQUEST_DAYS ?? 3) || 0),
    report: await flowReport(env, Number(new URL(req.url).searchParams.get("days")) || 30),
    confirmations: (await db.prepare("SELECT o.*, c.name, c.phone FROM order_confirmations o LEFT JOIN contacts c ON c.id = o.contact_id ORDER BY o.id DESC LIMIT 50").all()).results,
    reviews: (await db.prepare("SELECT r.*, c.name, c.phone FROM review_requests r LEFT JOIN contacts c ON c.id = r.contact_id ORDER BY r.id DESC LIMIT 50").all()).results,
  });
  return null;
}
