"use strict";
// Round 7 pages: appointments, payments, forms, leaderboard, consent log, costs, template status, calls, push alerts (PWA).
PAGES.splice(PAGES.findIndex((p) => p[0] === "tools"), 0, ["appointments", "📅", "Appointments"], ["payments", "💳", "Payments"], ["forms", "📝", "Forms"],
  ["leaderboard", "🏆", "Leaderboard"], ["calls", "📞", "Calls"], ["templates", "🧾", "Templates", true], ["costs", "💰", "Costs", true], ["consent", "🛡️", "Consent log", true]);
const table = (cols, rows) => el("table", {}, el("tr", {}, cols.map((h) => el("th", {}, h))), rows);
const who = (r) => r.contact_name || (r.contact_phone ? "+" + r.contact_phone : "#" + r.contact_id);
const sentNote = (r) => r.body.sent ? (r.body.sent.ok ? ` Sent (${r.body.sent.status}).` : ` Not sent: ${r.body.sent.error}`) : "";

// ---------- PWA + push alerts ----------
const b64 = (s) => Uint8Array.from(atob((s + "=".repeat((4 - (s.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
async function enablePush() {
  if (!("PushManager" in window)) return toast("This browser doesn't support push alerts", true);
  if ((await Notification.requestPermission()) !== "granted") return toast("Notifications are blocked for this site", true);
  const reg = await navigator.serviceWorker.ready, key = (await api("push")).body.key;
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) }));
  const r = await send("push/subscribe", sub.toJSON());
  if (!r.ok) return alertErr(r);
  const t = await send("push/test"); toast(`Push alerts on for this device (${t.body.sent}/${t.body.devices} test sent)`);
}
new MutationObserver(() => { const w = $("#who"); if (w && w.childElementCount && !$("#pushbtn")) w.append(el("button", { id: "pushbtn", onclick: enablePush, title: "Get alerts on this phone/PC even when the app is closed" }, "🔔 Push alerts")); })
  .observe($("#who"), { childList: true });

// ---------- Contact side panel: book, pay, form, call ----------
async function sideExtras(id) {
  const box = el("div", { class: "card" }); $("#side")?.append(box);
  const [ap, pay, forms, calls] = await Promise.all([`appointments?contact_id=${id}&all=1`, `payments?contact_id=${id}`, "forms", `calls?contact_id=${id}`].map((p) => api(p).then((r) => (Array.isArray(r.body) ? r.body : []))));
  const panel = el("div");
  const show = (f) => panel.replaceChildren(f);
  const form = (fields, submit, label) => el("form", { class: "row", style: "flex-wrap:wrap;margin-top:8px", onsubmit: async (e) => { e.preventDefault(); await submit(Object.fromEntries(new FormData(e.target))); } }, fields, el("button", { class: "primary" }, label));
  box.replaceChildren(el("h3", {}, "Book · Pay · Form · Call"),
    el("div", { class: "row", style: "flex-wrap:wrap" },
      el("button", { onclick: () => show(form([el("input", { name: "title", placeholder: "What for", required: true }), el("input", { name: "starts_at", type: "datetime-local", required: true }), el("input", { name: "minutes", type: "number", value: 30, style: "width:70px" }), el("label", {}, el("input", { name: "notify", type: "checkbox", checked: true }), " message them")],
        async (d) => { const r = await send("appointments", { ...d, contact_id: id, notify: !!d.notify, starts_at: new Date(d.starts_at).toISOString() }); r.ok ? (toast("Booked." + sentNote(r)), openContact(id)) : alertErr(r); }, "Book")) }, "📅 Book"),
      el("button", { onclick: () => show(form([el("input", { name: "amount", type: "number", step: "0.01", placeholder: "Amount", required: true, style: "width:90px" }), el("input", { name: "currency", placeholder: "AED", style: "width:60px" }), el("input", { name: "description", placeholder: "For…" }), el("label", {}, el("input", { name: "send", type: "checkbox", checked: true }), " send link")],
        async (d) => { const r = await send("payments", { ...d, contact_id: id, send: !!d.send }); r.ok ? (toast(`Link created (${r.body.provider}).` + sentNote(r)), openContact(id)) : alertErr(r); }, "Create link")) }, "💳 Payment link"),
      forms.length && el("button", { onclick: () => show(form([el("select", { name: "form" }, forms.map((f) => opt(f.id, f.name)))],
        async (d) => { const r = await send(`forms/${d.form}/send`, { contact_id: id }); r.body.ok ? (toast("Form sent (" + r.body.status + ")"), openContact(id)) : alertErr({ body: r.body }); }, "Send form")) }, "📝 Send form"),
      el("button", { onclick: async () => { if (window.waCall) return waCall(id); const r = await send("calls", { contact_id: id }); r.ok ? (toast("Call logged (" + r.body.status + ")"), openContact(id)) : alertErr(r); } }, "📞 Call")),
    panel,
    ap.slice(0, 5).map((a) => el("p", { class: "muted" }, `📅 ${when(a.starts_at)} · ${a.title} · ${a.status}`)),
    pay.slice(0, 5).map((p) => el("p", { class: "muted" }, `💳 ${p.currency} ${money(p.amount)} · ${p.status} `, el("a", { href: p.url, target: "_blank", rel: "noopener" }, "link"))),
    calls.slice(0, 3).map((c) => el("p", { class: "muted" }, `📞 ${c.direction} · ${c.status} · ${when(c.created_at)}`)));
}

// ---------- Pages ----------
async function appointments(all = "") {
  const list = (await api("appointments" + (all ? "?all=1" : ""))).body, set = (a, status) => send(`appointments/${a.id}`, { status }, "PATCH").then(() => appointments(all));
  let day = "";
  app.replaceChildren(el("h1", {}, "Appointments"), el("p", { class: "muted" }, "Book from a contact's panel in the inbox. A reminder message goes out a few hours before (setting appt_reminder_hours, default 3)."),
    el("label", { class: "row" }, el("input", { type: "checkbox", checked: !!all, onchange: (e) => appointments(e.target.checked ? "1" : "") }), "Show past"),
    el("div", { class: "card" }, list.length ? list.map((a) => { const d = new Date(a.starts_at).toDateString(), head = d !== day ? el("h3", {}, (day = d)) : null;
      return [head, el("p", { class: "row" }, el("b", {}, new Date(a.starts_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })), `${a.title} · ${who(a)} · ${a.minutes} min`, el("span", { class: "pill" }, a.status),
        ["booked", "confirmed"].includes(a.status) && [el("button", { onclick: () => set(a, "confirmed") }, "Confirm"), el("button", { onclick: () => set(a, "done") }, "Done"), el("button", { onclick: () => set(a, "no_show") }, "No-show"), el("button", { onclick: () => set(a, "cancelled") }, "Cancel")])]; })
      : el("p", { class: "muted" }, "No upcoming appointments.")));
}
async function payments() {
  const list = (await api("payments")).body, paid = list.filter((p) => p.status === "paid");
  app.replaceChildren(el("h1", {}, "Payments"), el("p", { class: "muted" }, "Create links from a contact's panel. Without STRIPE_SECRET_KEY or PAYMENT_LINK_URL, links open a demo checkout where you can simulate payment. Paying a link linked to an order marks the order paid."),
    el("div", { class: "tiles" }, tileEl("💳", "Links", list.length), tileEl("✅", "Paid", paid.length), tileEl("💰", "Collected", money(paid.reduce((s, p) => s + p.amount, 0)))),
    el("div", { class: "card" }, table(["Created", "Contact", "Amount", "For", "Provider", "Status", ""], list.map((p) => el("tr", {}, el("td", {}, when(p.created_at)), el("td", {}, who(p)), el("td", {}, `${p.currency} ${money(p.amount)}`), el("td", {}, p.description || ""), el("td", {}, p.provider), el("td", {}, el("span", { class: "pill" }, p.status)),
      el("td", {}, el("a", { href: p.url, target: "_blank", rel: "noopener" }, "Open"), p.status === "pending" && [" ", el("button", { onclick: async () => { await send(`payments/${p.id}`, { status: "paid" }, "PATCH"); payments(); } }, "Mark paid"), el("button", { onclick: async () => { await send(`payments/${p.id}`, { status: "cancelled" }, "PATCH"); payments(); } }, "Cancel")]))))));
}
async function forms() {
  const list = (await api("forms")).body, isAdmin = me.role === "admin", out = el("div");
  const f = el("form", { class: "row", style: "flex-wrap:wrap", onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
      d.fields = d.fields.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const [name, label, type, req] = l.split("|").map((x) => x.trim()); return { name, label: label || name, type: type || "text", required: req === "required" }; });
      const r = await send("forms", d); r.ok ? (toast("Form saved"), forms()) : alertErr(r); } },
    el("input", { name: "name", placeholder: "Form name", required: true }), el("input", { name: "body", placeholder: "Message text, e.g. Please fill in your details", required: true, style: "width:300px" }), el("input", { name: "cta", placeholder: "Button (max 20)", maxlength: 20, style: "width:140px" }),
    el("input", { name: "meta_flow_id", placeholder: "Meta Flow ID (after publishing)", style: "width:220px" }),
    el("textarea", { name: "fields", rows: 4, style: "width:100%", placeholder: "One field per line: name|Label|type|required\nname|Full name|text|required\nemail|Email|email\ndate|Preferred date|date" }), el("button", { class: "primary" }, "Save form"));
  const responses = async (fm) => { const r = (await api(`forms/${fm.id}/responses`)).body, keys = [...new Set(r.flatMap((x) => Object.keys(JSON.parse(x.data_json))))];
    out.replaceChildren(el("div", { class: "card" }, el("h3", {}, `Responses: ${fm.name}`), table(["When", "Contact", ...keys], r.map((x) => { const d = JSON.parse(x.data_json); return el("tr", {}, el("td", {}, when(x.created_at)), el("td", {}, who(x)), keys.map((k) => el("td", {}, String(d[k] ?? "")))); })))); };
  app.replaceChildren(el("h1", {}, "Forms (WhatsApp Flows)"), el("p", { class: "muted" }, "Customers fill these in inside WhatsApp. Send from a contact's panel. For live use, copy the Flow JSON into Meta's Flow builder, publish, and paste the Flow ID here. Answers named name/email/company update the contact; others go to custom fields."),
    isAdmin && el("div", { class: "card" }, el("h3", {}, "New form"), f),
    el("div", { class: "card" }, table(["Form", "Fields", "Flow ID", "Responses", ""], list.map((fm) => el("tr", {}, el("td", {}, fm.name), el("td", {}, JSON.parse(fm.fields_json).map((x) => x.label).join(", ")), el("td", {}, fm.meta_flow_id || el("span", { class: "muted" }, "not published")), el("td", {}, fm.responses),
      el("td", {}, el("button", { onclick: () => responses(fm) }, "Responses"), isAdmin && el("button", { onclick: async () => { const j = (await api(`forms/${fm.id}/flow-json`)).body; out.replaceChildren(el("div", { class: "card" }, el("h3", {}, "Flow JSON (paste into Meta)"), el("textarea", { rows: 14, style: "width:100%", readonly: true }, JSON.stringify(j, null, 2)))); } }, "Flow JSON"),
        isAdmin && el("button", { onclick: async () => { if (confirm("Delete form and its responses?")) { await api(`forms/${fm.id}`, { method: "DELETE" }); forms(); } } }, "Delete")))))), out);
}
async function leaderboard(days = 30) {
  const rows = (await api(`leaderboard?days=${days}`)).body, medal = ["🥇", "🥈", "🥉"];
  app.replaceChildren(el("h1", {}, "Agent leaderboard"), el("div", { class: "row" }, [7, 30, 90].map((d) => el("button", { class: d === days ? "primary" : "", onclick: () => leaderboard(d) }, `${d} days`))),
    el("div", { class: "card" }, table(["", "Agent", "Replies", "Chats", "Avg reply (min)", "CSAT (1-3)", "Tasks done", "Appointments", "Collected"], rows.map((r, i) => el("tr", {}, el("td", {}, medal[i] || i + 1), el("td", {}, r.email.split("@")[0]), el("td", {}, r.replies), el("td", {}, r.chats), el("td", {}, r.avg_reply_min ?? "–"), el("td", {}, r.csat ?? "–"), el("td", {}, r.tasks_done), el("td", {}, r.appointments), el("td", {}, money(r.collected)))))));
}
async function calls() {
  const list = (await api("calls")).body;
  app.replaceChildren(el("h1", {}, "Calls"), el("p", { class: "muted" }, "Call log from the WhatsApp Calling API webhook. Answer incoming calls from the ringing bar and call customers with 📞 Call on a contact. Needs CALLING_ENABLED=1 and the Calling API turned on for your number in Meta. Outgoing calls need the customer's permission first; while SEND_MODE is not live, calls are simulated."),
    el("div", { class: "card" }, list.length ? table(["When", "Contact", "Direction", "Status", "Seconds", "By"], list.map((c) => el("tr", {}, el("td", {}, when(c.created_at)), el("td", {}, c.contact_id ? who(c) : "unknown"), el("td", {}, c.direction), el("td", {}, c.status), el("td", {}, c.seconds ?? ""), el("td", {}, c.by_user || "")))) : el("p", { class: "muted" }, "No calls yet.")));
}
async function templates() {
  const list = (await api("templates")).body;
  app.replaceChildren(el("h1", {}, "Templates"), el("p", { class: "muted" }, "Sync pulls your templates and their approval status from Meta (needs WHATSAPP_ACCESS_TOKEN and ALLOWED_WABA_IDS; reading is free). Status changes also arrive by webhook. Rejected or paused templates can't be sent. Add templates by hand in Settings."),
    el("button", { class: "primary", onclick: async () => { const r = await send("templates/sync"); r.ok ? (toast(`Synced ${r.body.synced} templates`), templates()) : alertErr(r); } }, "⟳ Sync from Meta"),
    el("div", { class: "card" }, table(["Name", "Language", "Category", "Status", "Reason", "Synced", "Text"], list.map((t) => el("tr", {}, el("td", {}, t.name), el("td", {}, t.language), el("td", {}, t.category), el("td", {}, el("span", { class: "pill" }, t.status)), el("td", {}, t.reason || ""), el("td", {}, when(t.synced_at)), el("td", { class: "muted" }, t.body.slice(0, 80)))))));
}
async function costs(days = 30) {
  const [c, rates] = await Promise.all([api(`costs?days=${days}`), api("costs/rates")]).then((x) => x.map((r) => r.body));
  const rateBox = el("textarea", { rows: 6, style: "width:100%" }, JSON.stringify(rates, null, 2));
  const tbl = (title, rows, key) => el("div", { class: "card" }, el("h3", {}, title), table([key, "Messages", "Est. cost"], rows.map((r) => el("tr", {}, el("td", {}, r[key] ?? r.name), el("td", {}, r.messages), el("td", {}, "$" + r.cost)))));
  app.replaceChildren(el("h1", {}, "Messaging costs"), el("p", { class: "muted" }, `Estimated from your rate table. Replies inside the 24-hour window are free for the first 1,000 per number each month, then charged at your service rate (the utility rate when service is 0). Templates are charged by category and country.${c.simulated ? " Sending is simulated, so nothing was actually billed." : ""}`),
    el("div", { class: "row" }, [7, 30, 90].map((d) => el("button", { class: d === days ? "primary" : "", onclick: () => costs(d) }, `${d} days`))),
    el("div", { class: "tiles" }, tileEl("💰", `Est. cost, ${days} days`, "$" + c.total), ...c.by_category.map((r) => tileEl("✉️", r.category, r.messages, "$" + r.cost))),
    el("div", { class: "card" }, el("h3", {}, "Free replies this month"), (c.allowance || []).map((n) => el("p", { class: n.used >= n.free * 0.8 ? "err" : "" }, `${n.label || n.id}: ${n.used} of ${n.free} used${n.used >= n.free ? " · replies are now charged" : n.used >= n.free * 0.8 ? " · nearly used up" : ""}`)),
      el("p", { class: "muted" }, "Counts messages sent through Ddotscrm. Months follow UTC.")),
    el("div", { class: "grid2" }, tbl("By month", c.by_month, "month"), tbl("By broadcast", c.by_broadcast, "name"), tbl("By agent (non-broadcast)", c.by_agent, "agent")),
    el("div", { class: "card" }, el("h3", {}, "Rates (USD per message)"), el("p", { class: "muted" }, 'Edit to match Meta\'s current rate card. Add country rows by dialling-code prefix, e.g. "971": {"marketing": 0.03, ...}. New rates apply to new messages.'), rateBox,
      el("button", { class: "primary", onclick: async () => { let v; try { v = JSON.parse(rateBox.value); } catch { return toast("Not valid JSON", true); } const r = await send("costs/rates", v, "PUT"); r.ok ? toast("Rates saved") : alertErr(r); } }, "Save rates")));
}
async function consent() {
  const list = (await api("consent")).body;
  app.replaceChildren(el("h1", {}, "Consent log"), el("p", { class: "muted" }, "Every opt-in and opt-out, with who made it: the customer by keyword (STOP / START) or the team (app, API, import). Keep this as proof of consent for broadcasts."),
    el("a", { class: "btn", href: "/api/consent?format=csv", download: "consent-log.csv" }, el("button", {}, "⬇ Export CSV")),
    el("div", { class: "card" }, list.length ? table(["When", "Contact", "Change", "By"], list.map((r) => el("tr", {}, el("td", {}, when(r.created_at)), el("td", {}, r.name || "+" + r.phone), el("td", {}, r.action.replace(/_/g, " ")), el("td", {}, r.source)))) : el("p", { class: "muted" }, "No consent changes yet.")));
}
async function abResults(b) {
  const rows = (await api(`broadcasts/${b.id}/ab`)).body, pct = (n, d) => (d ? Math.round((100 * n) / d) + "%" : "–");
  const box = el("div", { class: "card", style: "position:fixed;inset:auto 20px 20px auto;z-index:50;max-width:640px" }, el("button", { style: "float:right", onclick: () => box.remove() }, "×"), el("h3", {}, `A/B results: ${b.name}`),
    table(["Variant", "Template", "Recipients", "Sent", "Delivered", "Read", "Replied"], rows.map((r) => el("tr", {}, el("td", {}, el("b", {}, r.variant)), el("td", {}, r.template), el("td", {}, r.total), el("td", {}, r.sent), el("td", {}, r.delivered, " ", pct(r.delivered, r.sent)), el("td", {}, r.read_count, " ", pct(r.read_count, r.sent)), el("td", {}, r.replied, " ", pct(r.replied, r.sent))))));
  document.body.append(box);
}
