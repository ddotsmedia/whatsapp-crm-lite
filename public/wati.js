"use strict";
// Round 9 (WATI gaps): store notifications + cart recovery, Instagram/Messenger comment rules, broadcast ban-risk check, MCP + notify API info.
PAGES.splice(PAGES.findIndex((p) => p[0] === "tools"), 0, ["commerce", "🛒", "Store alerts", true], ["social", "📸", "Instagram & Messenger", true], ["risk", "🛡️", "Broadcast health", true]);
let WF = {};
const wfeat = async () => (WF = (await api("wati-features")).body || {});
const wnote = (ok, text) => el("p", { class: ok ? "muted" : "err" }, ok ? "✅ " + text + " is on." : "⏸ " + text + " is off (see .env.example).");
const wtbl = (cols, rows) => el("table", {}, el("tr", {}, cols.map((h) => el("th", {}, h))), rows);
const EV = { order_created: "Order confirmed", order_fulfilled: "Order shipped", order_cancelled: "Order cancelled", cart_abandoned: "Abandoned cart" };

async function commerce() {
  await wfeat();
  const [rules, tpls, st] = await Promise.all([api("notification-rules"), api("templates"), api("store")]).then((r) => r.map((x) => x.body));
  const tlist = Array.isArray(tpls) ? tpls : tpls?.items ?? [];
  app.replaceChildren(el("h1", {}, "Store alerts"),
    el("p", { class: "muted" }, `Shopify / WooCommerce webhooks → POST /store/webhook/shopify or /store/webhook/woocommerce. Abandoned carts get the recovery template after ${WF.cart_minutes} minutes unless they order.`),
    wnote(WF.store, "Store webhooks (STORE_ENABLED)"),
    el("form", { class: "card row", onsubmit: async (e) => { e.preventDefault(); const r = await send("notification-rules", Object.fromEntries(new FormData(e.target))); r.ok ? commerce() : alertErr(r); } },
      el("select", { name: "event" }, Object.entries(EV).map(([k, v]) => opt(k, v))), el("select", { name: "template_id" }, tlist.map((t) => opt(t.id, t.name))),
      el("input", { name: "params", placeholder: "Template params: name,order,total,url,tracking", value: "name,order", style: "flex:1" }), el("button", { class: "primary" }, "Save rule")),
    wtbl(["Event", "Template", "Params", ""], rules.map((r) => el("tr", {}, el("td", {}, EV[r.event] ?? r.event), el("td", {}, r.template ?? r.template_id), el("td", {}, JSON.parse(r.params).join(", ")),
      el("td", {}, el("button", { class: "danger", onclick: async () => { await api(`notification-rules/${r.event}`, { method: "DELETE" }); commerce(); } }, "Delete"))))),
    el("h2", {}, `Carts (${st.stats?.carts ?? 0} · reminded ${st.stats?.reminded ?? 0} · recovered ${st.stats?.recovered ?? 0})`),
    wtbl(["Contact", "Total", "Status", "Created"], st.carts.map((c) => el("tr", {}, el("td", {}, c.name || c.phone), el("td", {}, c.total ?? ""), el("td", {}, c.status), el("td", {}, c.created_at)))),
    el("h2", {}, "Recent store events"),
    wtbl(["Platform", "Event", "ID", "Result", "When"], st.events.map((e) => el("tr", {}, el("td", {}, e.platform), el("td", {}, EV[e.event] ?? e.event), el("td", {}, e.external_id), el("td", {}, e.status), el("td", {}, e.created_at)))));
}

async function social() {
  await wfeat();
  const rules = (await api("comment-rules")).body;
  app.replaceChildren(el("h1", {}, "Instagram & Messenger"),
    el("p", { class: "muted" }, "Point your Meta app's Instagram and Page webhooks at /meta/webhook. DMs land in the inbox; a comment matching a rule gets one private reply. Use * to reply to every comment."),
    wnote(WF.social, "Instagram/Messenger (META_SOCIAL_ENABLED)"), wnote(WF.social_live, "Real replies (SEND_MODE=live + META_PAGE_TOKEN)"),
    el("form", { class: "card row", onsubmit: async (e) => { e.preventDefault(); const r = await send("comment-rules", Object.fromEntries(new FormData(e.target))); r.ok ? social() : alertErr(r); } },
      el("input", { name: "keyword", placeholder: "Keywords: price, link", required: true }), el("input", { name: "reply", placeholder: "Private reply", required: true, style: "flex:1" }),
      el("select", { name: "platform" }, opt("any", "Both"), opt("instagram", "Instagram"), opt("messenger", "Messenger")), el("button", { class: "primary" }, "Add rule")),
    wtbl(["Keywords", "Reply", "Platform", "Hits", ""], rules.map((r) => el("tr", {}, el("td", {}, r.keyword), el("td", {}, r.reply), el("td", {}, r.platform), el("td", {}, r.hits),
      el("td", {}, el("button", { class: "danger", onclick: async () => { await api(`comment-rules/${r.id}`, { method: "DELETE" }); social(); } }, "Delete"))))),
    el("h2", {}, "For developers"),
    el("p", { class: "muted" }, "Transactional alerts: POST /api/v1/notify {phone, template, params[]} with an API key. AI tools: MCP server at POST /mcp (Bearer API key)."), wnote(WF.mcp, "MCP server (MCP_ENABLED)"));
}

async function risk() {
  const bs = (await api("broadcasts")).body;
  const list = Array.isArray(bs) ? bs : bs?.items ?? [];
  const out = el("div");
  const show = async (id) => {
    const r = (await api("broadcast-risk" + (id ? `?broadcast_id=${id}` : ""))).body;
    out.replaceChildren(el("div", { class: "card" }, el("h2", {}, `Score ${r.score}/100 · ${r.risk} risk`),
      r.reasons.length ? el("ul", {}, r.reasons.map((x) => el("li", {}, x))) : el("p", { class: "muted" }, "No warning signs."),
      el("p", { class: "muted" }, `Last 30 days: ${r.health.sent_30d} broadcast messages, ${r.health.read_pct}% read, ${r.health.failed_pct}% failed, ${r.health.opt_outs_30d} opt-outs.`),
      r.broadcast && el("p", { class: "muted" }, `This broadcast: ${r.broadcast.audience} recipients, ${r.broadcast.got_broadcast_last_7d_pct}% got one this week, ${r.broadcast.never_replied_pct}% never wrote to you.`)));
  };
  app.replaceChildren(el("h1", {}, "Broadcast health"), el("p", { class: "muted" }, "Checks opt-outs, failures, read rate and audience fatigue before you send, to lower the chance of Meta limiting your number."),
    el("select", { onchange: (e) => show(e.target.value) }, opt("", "Account overall"), list.map((b) => opt(b.id, b.name))), out);
  show();
}
