"use strict";
// Round 10 (SleekFlow gaps): tickets, coupons + birthday/restock messages, web lead forms + live chat, CX insights + campaign ROI.
PAGES.splice(PAGES.findIndex((p) => p[0] === "tools"), 0, ["tickets", "🎫", "Tickets"], ["retention", "🎁", "Coupons & retention", true], ["leads", "📝", "Lead capture", true], ["insights", "🔎", "CX insights"]);
const stbl = (cols, rows) => el("table", {}, el("tr", {}, cols.map((h) => el("th", {}, h))), rows);
const sform = (path, fields, after, btn = "Add") => el("form", { class: "card row", onsubmit: async (e) => { e.preventDefault(); const r = await send(path, Object.fromEntries(new FormData(e.target))); r.ok ? after() : alertErr(r); } }, ...fields, el("button", { class: "primary" }, btn));
const tplSel = (tl) => el("select", { name: "template_id" }, opt("", "Template…"), tl.map((t) => opt(t.id, t.name)));
const tplList = async () => { const t = (await api("templates")).body; return Array.isArray(t) ? t : t?.items ?? []; };

async function tickets() {
  const status = sessionStorage.tst || "open", rows = (await api("tickets" + (status ? `?status=${status}` : ""))).body || [];
  const up = async (id, d) => { const r = await send(`tickets/${id}`, d, "PATCH"); r.ok ? tickets() : alertErr(r); };
  app.replaceChildren(el("h1", {}, "Tickets"),
    el("p", { class: "muted" }, "Track issues and pre-sales requests per contact. Create one here with a contact ID, or from the API (ticket.created / ticket.updated events go to connectors)."),
    el("div", { class: "row" }, ["open", "pending", "solved", "closed", ""].map((s) => el("button", { class: s === status ? "primary" : "", onclick: () => { sessionStorage.tst = s; tickets(); } }, s || "all"))),
    sform("tickets", [el("input", { name: "contact_id", placeholder: "Contact ID", required: true, style: "width:110px" }), el("input", { name: "subject", placeholder: "Subject", required: true, style: "flex:1" }),
      el("select", { name: "priority" }, ["normal", "low", "high", "urgent"].map((p) => opt(p, p)))], tickets, "Create ticket"),
    stbl(["#", "Contact", "Subject", "Priority", "Status", "Assignee", "Updated"], rows.map((t) => el("tr", {}, el("td", {}, t.id), el("td", {}, `${t.name ?? ""} ${t.phone ?? ""}`), el("td", {}, t.subject),
      el("td", {}, el("select", { onchange: (e) => up(t.id, { priority: e.target.value }) }, ["low", "normal", "high", "urgent"].map((p) => opt(p, p, t.priority)))),
      el("td", {}, el("select", { onchange: (e) => up(t.id, { status: e.target.value }) }, ["open", "pending", "solved", "closed"].map((p) => opt(p, p, t.status)))),
      el("td", {}, t.assignee ?? "—"), el("td", {}, (t.updated_at || "").slice(0, 16))))));
}

async function retention() {
  const [camps, rules, stock, tl] = await Promise.all([api("coupon-campaigns"), api("lifecycle-rules"), api("restock"), tplList()]).then((r) => r.slice(0, 3).map((x) => x.body).concat([r[3]]));
  app.replaceChildren(el("h1", {}, "Coupons & retention"),
    el("h2", {}, "Coupon campaigns"), sform("coupon-campaigns", [el("input", { name: "name", placeholder: "Name", required: true }), el("input", { name: "discount", placeholder: "Discount, e.g. 10% off", required: true }),
      el("input", { name: "prefix", placeholder: "Prefix", value: "SAVE", style: "width:90px" }), el("input", { name: "expires_at", type: "date" })], retention),
    stbl(["Campaign", "Discount", "Expires", "Issued", "Redeemed", "Give code"], camps.map((k) => el("tr", {}, el("td", {}, k.name), el("td", {}, k.discount), el("td", {}, k.expires_at ?? "—"), el("td", {}, k.issued), el("td", {}, k.redeemed ?? 0),
      el("td", {}, el("button", { onclick: async () => { const cid = prompt("Contact ID"); if (!cid) return; const r = await send(`coupon-campaigns/${k.id}/issue`, { contact_id: cid, send: confirm("Also send it as a WhatsApp text?") });
        r.ok ? toast(`Code ${r.body.code}${r.body.sent ? " · " + (r.body.sent.error || r.body.sent.status) : ""}`) : alertErr(r); retention(); } }, "Issue"))))),
    el("form", { class: "card row", onsubmit: async (e) => { e.preventDefault(); const r = await send("coupons/redeem", Object.fromEntries(new FormData(e.target))); r.ok ? toast("Redeemed") : alertErr(r); retention(); } },
      el("input", { name: "code", placeholder: "Redeem a code", required: true }), el("button", {}, "Redeem")),
    el("h2", {}, "Birthday / date and back-in-stock messages"),
    el("p", { class: "muted" }, "Date rules message opted-in contacts once a year when a custom date field (YYYY-MM-DD or MM-DD, e.g. Birthday) is today. The restock rule messages a product's waitlist when its stock goes from 0 to above 0. Params can use contact fields, custom fields, product and price."),
    sform("lifecycle-rules", [el("select", { name: "kind" }, opt("date", "Date (birthday…)"), opt("restock", "Back in stock")), el("input", { name: "field", placeholder: "Custom field, e.g. Birthday" }), tplSel(tl),
      el("input", { name: "params", placeholder: "Params: name,product" })], retention),
    stbl(["Kind", "Field", "Template", "Params", ""], rules.map((r) => el("tr", {}, el("td", {}, r.kind), el("td", {}, r.field ?? "—"), el("td", {}, r.template ?? r.template_id), el("td", {}, JSON.parse(r.params).join(", ")),
      el("td", {}, el("button", { class: "danger", onclick: async () => { await api(`lifecycle-rules/${r.id}`, { method: "DELETE" }); retention(); } }, "Delete"))))),
    stbl(["Product", "Price", "Stock", "Waiting", ""], stock.map((p) => el("tr", {}, el("td", {}, p.name), el("td", {}, p.price), el("td", {}, p.stock ?? "—"), el("td", {}, p.waiting),
      el("td", {}, el("button", { onclick: async () => { const cid = prompt("Contact ID to add to the waitlist"); if (cid) { const r = await send(`restock/${p.id}/subscribe`, { contact_id: cid }); r.ok || alertErr(r); retention(); } } }, "+ Waitlist"),
        el("button", { onclick: async () => { const n = prompt("New stock", p.stock ?? 0); if (n != null) { const r = await send(`restock/${p.id}`, { stock: n }, "PATCH"); r.ok ? toast(`Saved · ${r.body.notified} notified`) : alertErr(r); retention(); } } }, "Set stock"))))));
}

async function leads() {
  const [forms, tags, tl, f] = await Promise.all([api("lead-forms"), me.tags, tplList(), api("sleek-features")]).then((r) => [r[0].body, r[1], r[2], r[3].body]);
  const o = window.CRM_PUBLIC_URL || location.origin;
  app.replaceChildren(el("h1", {}, "Lead capture"),
    el("h2", {}, "Web forms"), el("p", { class: "muted" }, "Hosted forms create (or update) a contact by phone, add a tag and can send a welcome template. Share the link or embed it in an iframe."),
    sform("lead-forms", [el("input", { name: "title", placeholder: "Title", required: true }), el("input", { name: "intro", placeholder: "Intro text", style: "flex:1" }),
      el("select", { name: "tag_id" }, opt("", "Tag…"), (tags || []).map((t) => opt(t.id, t.name))), tplSel(tl), el("input", { name: "thank_you", placeholder: "Thank-you text" })], leads),
    stbl(["Form", "Link / embed", "Leads", ""], forms.map((x) => el("tr", {}, el("td", {}, x.title), el("td", {}, el("a", { href: `${o}/f/${x.slug}`, target: "_blank" }, `${o}/f/${x.slug}`), el("br"),
      el("code", {}, `<iframe src="${o}/f/${x.slug}" width="100%" height="460" style="border:0"></iframe>`)), el("td", {}, x.submissions),
      el("td", {}, el("button", { class: "danger", onclick: async () => { await api(`lead-forms/${x.id}`, { method: "DELETE" }); leads(); } }, "Delete"))))),
    el("h2", {}, "Website live chat"),
    el("p", { class: f.webchat ? "muted" : "err" }, f.webchat ? "✅ Live chat is on. Visitors' messages arrive in the Inbox (channel webchat); replies appear in their chat window." : "⏸ Live chat is off: set WEBCHAT_ENABLED=1 in .env."),
    el("code", {}, `<script src="${o}/livechat.js" data-title="Chat with us" async></script>`));
}

async function insights() {
  const days = sessionStorage.cxd || 30, [cx, roi] = await Promise.all([api(`cx-insights?days=${days}`), api("campaign-roi?days=7")]).then((r) => r.map((x) => x.body));
  const pct = (n) => (cx.messages ? Math.round((100 * n) / cx.messages) : 0) + "%";
  app.replaceChildren(el("h1", {}, "CX insights"),
    el("div", { class: "row" }, [7, 30, 90].map((d) => el("button", { class: String(d) === String(days) ? "primary" : "", onclick: () => { sessionStorage.cxd = d; insights(); } }, `${d} days`))),
    el("p", { class: "muted" }, `Rule-based mining of ${cx.messages} inbound messages (no AI). Topics come from CX_TOPICS keyword groups.`),
    el("div", { class: "row" }, [["😊 Positive", cx.positive], ["😐 Neutral", cx.neutral], ["😠 Negative", cx.negative]].map(([l, n]) => el("div", { class: "card" }, el("b", {}, l), el("div", {}, `${n} · ${pct(n)}`)))),
    el("h2", {}, "Topics"), stbl(["Topic", "Messages"], Object.entries(cx.topics).sort((a, b) => b[1] - a[1]).map(([t, n]) => el("tr", {}, el("td", {}, t), el("td", {}, n)))),
    el("h2", {}, "Top words"), el("p", {}, cx.top_words.map((w) => `${w.word} (${w.count})`).join(" · ") || "—"),
    el("h2", {}, "Contacts with most negative messages"), stbl(["Contact", "Negative msgs"], cx.negative_contacts.map((c) => el("tr", {}, el("td", {}, `${c.name ?? ""} ${c.phone ?? ""} #${c.id}`), el("td", {}, c.count)))),
    el("h2", {}, "Campaign ROI (orders within 7 days of a broadcast)"),
    stbl(["Broadcast", "Recipients", "Delivered", "Read", "Buyers", "Conversion", "Revenue"], roi.map((b) => el("tr", {}, el("td", {}, b.name), el("td", {}, b.recipients), el("td", {}, b.delivered ?? 0), el("td", {}, b.read ?? 0),
      el("td", {}, b.buyers), el("td", {}, b.conversion + "%"), el("td", {}, Number(b.revenue).toFixed(2))))));
}
