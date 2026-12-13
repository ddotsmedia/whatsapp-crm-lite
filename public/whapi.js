"use strict";
// Round 11 (Whapi gaps): COD order confirmation, review requests, per-flow store report. Rules are set on the Store alerts page.
Object.assign(EV, { order_confirm: "COD confirm (Confirm/Cancel buttons)", review_request: "Review request after delivery" });
PAGES.splice(PAGES.findIndex((p) => p[0] === "tools"), 0, ["storeflows", "📦", "Store flows", true]);
async function storeflows() {
  const r = (await api("store-flows")).body || {}, e = r.enabled || {}, rp = r.report || {}, n = (x) => x ?? 0;
  const flag = (ok, t) => el("p", { class: ok ? "muted" : "err" }, (ok ? "✅ " : "⏸ ") + t + (ok ? " is on." : " is off (see .env.example)."));
  app.replaceChildren(el("h1", {}, "Store flows"),
    el("p", { class: "muted" }, `Pick templates for "COD confirm" and "Review request" on the Store alerts page. Reviews go out ${r.review_days} day(s) after an order ships.`),
    flag(e.store, "Store webhooks (STORE_ENABLED)"), flag(e.confirm, "COD confirmation (ORDER_CONFIRM_ENABLED)"), flag(e.reviews, "Review requests (REVIEW_REQUEST_ENABLED)"), flag(e.shopify_write, "Shopify tag/cancel write-back (SHOPIFY_WRITE_ENABLED)"),
    el("div", { class: "card" }, `Last ${rp.days} days · Confirmations: ${n(rp.confirmations?.confirmed)} confirmed, ${n(rp.confirmations?.cancelled)} cancelled, ${n(rp.confirmations?.pending)} pending · Reviews sent: ${n(rp.reviews?.sent)} · Carts recovered: ${n(rp.carts?.recovered)} (${n(rp.carts?.recovered_value)})`),
    wtbl(["Flow", "Sent", "Delivered %", "Read %", "Failed", "Stop replies"], (rp.flows || []).map((f) => el("tr", {}, [EV[f.flow] ?? f.flow, f.sent, f.delivery_pct, f.read_pct, f.failed, f.stop_replies].map((v) => el("td", {}, String(v ?? 0)))))),
    el("h2", {}, "Order confirmations"),
    wtbl(["Order", "Customer", "Status", "Store sync", "When"], (r.confirmations || []).map((o) => el("tr", {}, [o.order_name, o.name || o.phone, o.status, o.store_sync || "", o.created_at].map((v) => el("td", {}, String(v ?? "")))))),
    el("h2", {}, "Review requests"),
    wtbl(["Order", "Customer", "Status", "Send at"], (r.reviews || []).map((o) => el("tr", {}, [o.order_name, o.name || o.phone, o.status, o.send_at].map((v) => el("td", {}, String(v ?? "")))))));
}
