"use strict";
const $ = (s, r = document) => r.querySelector(s);
const app = $("#app");
const defaults = { assigned: "", stage: "", tag: "", unread: "", q: "", status: "open", followup: "", number: "", waiting: "" };
let me = null, sel = null, lastUnread = -1, filters = { ...defaults };

async function api(path, opts = {}) {
  const r = await fetch("/api/" + path, { ...opts, headers: { "content-type": "application/json" }, credentials: "same-origin" });
  const body = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "login") { showLogin(); throw new Error("signed out"); }
  return { ok: r.ok, status: r.status, body };
}
const send = (p, data, method = "POST") => api(p, { method, body: JSON.stringify(data ?? {}) });
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) k.startsWith("on") ? e.addEventListener(k.slice(2), v) : v != null && v !== false && e.setAttribute(k, v === true ? "" : v);
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
  return e;
}
const opt = (v, label, cur) => el("option", { value: v, selected: String(cur ?? "") === String(v) }, label);
const userName = (id) => me.users.find((u) => u.id === id)?.email.split("@")[0] ?? "";
const tagEl = (t, onRemove) => el("span", { class: "tag", style: `background:${t.color}` }, t.name, onRemove && el("button", { title: "Remove", onclick: onRemove }, "×"));
const when = (s) => s ? new Date(s.endsWith("Z") ? s : s + "Z").toLocaleString() : "";

function showLogin() {
  me = null; $("#nav").textContent = "";
  app.replaceChildren($("#login-tpl").content.cloneNode(true));
  $("#login").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    (await send("login", { email: f.get("email"), password: f.get("password") })).ok ? start() : ($(".err").textContent = "Sign-in failed");
  };
}
async function loadMe() { me = (await api("me")).body; }
async function start() {
  await loadMe();
  [me.quick, me.templates, me.sequences] = await Promise.all(["quick-replies", "templates", "sequences"].map((p) => api(p).then((r) => (Array.isArray(r.body) ? r.body : []))));
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
  setInterval(poll, 15000);
  $("#nav").replaceChildren(`${me.email} (${me.role === "admin" ? "admin" : "agent"})`,
    el("button", { onclick: inbox }, "Inbox"), el("button", { onclick: pipeline }, "Pipeline"), el("button", { onclick: dashboard }, "Dashboard"),
    me.role === "admin" && el("button", { onclick: automation }, "Automation"), el("button", { onclick: tools }, "Tools"),
    el("button", { title: "Dark mode", onclick: () => { document.body.classList.toggle("dark"); localStorage.dark = document.body.classList.contains("dark") ? "1" : ""; } }, "◐"),
    me.role === "admin" && el("button", { onclick: broadcasts }, "Broadcasts"), me.role === "admin" && el("button", { onclick: settings }, "Settings"),
    el("button", { onclick: async () => { await send("logout"); showLogin(); } }, "Sign out"));
  inbox();
}

// ---------- Inbox ----------
async function inbox() {
  const views = (await api("views")).body;
  const f = el("form", { class: "filters", oninput: (e) => { if (e.target.name === "_view") return; filters[e.target.name] = e.target.type === "checkbox" ? (e.target.checked ? "1" : "") : e.target.value; e.target.name === "q" ? debounce(loadList) : loadList(); }, onsubmit: (e) => e.preventDefault() },
    el("input", { name: "q", placeholder: "Search name, phone, company, email", value: filters.q }),
    el("select", { name: "assigned" }, opt("", "Anyone", filters.assigned), opt("me", "Assigned to me", filters.assigned), opt("none", "Unassigned", filters.assigned), me.users.map((u) => opt(u.id, u.email, filters.assigned))),
    me.numbers.length > 1 && el("select", { name: "number" }, opt("", "All numbers", filters.number), me.numbers.map((n) => opt(n.id, n.label, filters.number))),
    el("select", { name: "stage" }, opt("", "All stages", filters.stage), me.stages.map((s) => opt(s, s, filters.stage))),
    el("select", { name: "tag" }, opt("", "All tags", filters.tag), me.tags.map((t) => opt(t.id, t.name, filters.tag))),
    el("select", { name: "status" }, opt("open", "Open", filters.status), opt("closed", "Done", filters.status), opt("all", "Open + done", filters.status)),
    el("label", {}, el("input", { type: "checkbox", name: "waiting", checked: filters.waiting === "1" }), `Waiting > ${me.sla_minutes || 30} min`),
    el("label", {}, el("input", { type: "checkbox", name: "followup", checked: filters.followup === "1" }), "Follow-up due"),
    el("label", {}, el("input", { type: "checkbox", name: "unread", checked: filters.unread === "1" }), "Unread only"),
    el("input", { type: "date", name: "from", title: "Last message from" }), el("input", { type: "date", name: "to", title: "Last message to" }),
    el("select", { name: "_view", onchange: (e) => { const v = views.find((x) => x.id == e.target.value); if (v) { filters = { ...defaults, ...Object.fromEntries(new URLSearchParams(v.query)) }; inbox(); } } },
      opt("", "Saved views…"), views.map((v) => opt(v.id, v.name))),
    el("div", { class: "row" }, el("button", { type: "button", onclick: async () => { const n = prompt("Name for this view"); if (n) { await send("views", { name: n, query: new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString() }); inbox(); } } }, "Save view"),
      views.length > 0 && el("button", { type: "button", onclick: async () => { const v = prompt("Delete which view? " + views.map((x) => x.name).join(", ")); const x = views.find((y) => y.name === v); if (x) { await api(`views/${x.id}`, { method: "DELETE" }); inbox(); } } }, "Delete view")));
  app.replaceChildren(el("div", { class: "inbox" }, el("div", { class: "col" }, f, el("div", { id: "list" })), el("div", { class: "col thread", id: "thread" }, el("p", { class: "pad muted" }, "Select a conversation")), el("div", { class: "col pad", id: "side" })));
  loadList(); if (sel) openContact(sel);
}
let timer; const debounce = (fn) => { clearTimeout(timer); timer = setTimeout(fn, 300); };
async function loadList(offset = 0) {
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)); if (offset) qs.set("offset", offset);
  const { body } = await api("contacts?" + qs);
  const box = $("#list"); if (!box) return;
  const rows = body.items.map((c) => el("div", { class: "conv" + (c.id === sel ? " sel" : ""), onclick: () => openContact(c.id) },
    el("b", {}, el("span", {}, c.name || c.phone || "@" + (c.username || "unknown")), c.unread ? el("span", { class: "badge" }, c.unread) : el("span", { class: "muted" }, when(c.last_message_at).split(",")[0])),
    el("div", { class: "preview" }, c.last_dir === "in" && !c.closed && Date.now() - Date.parse(c.last_inbound_at) > (me.sla_minutes || 30) * 60000 ? el("span", { class: "late" }, "waiting " + Math.round((Date.now() - Date.parse(c.last_inbound_at)) / 60000) + "m") : null, " ", c.preview || ""),
    el("div", { class: "muted" }, c.stage, c.assigned_to ? " · " + userName(c.assigned_to) : "", " ", (c.tag_ids || "").split(",").filter(Boolean).map((id) => me.tags.find((t) => t.id == id)).filter(Boolean).map((t) => tagEl(t)))));
  offset ? box.append(...rows) : box.replaceChildren(...rows);
  if (!body.items.length && !offset) box.append(el("p", { class: "pad muted" }, "No conversations."));
  if (body.items.length === 50) box.append(el("button", { onclick: (e) => { e.target.remove(); loadList(offset + 50); } }, "More"));
}

async function openContact(id) {
  sel = id;
  const { body: d } = await api(`contacts/${id}`);
  const c = d.contact;
  document.querySelectorAll(".conv").forEach((x) => x.classList.remove("sel"));
  const items = [...d.messages, ...d.notes.map((n) => ({ ...n, note: true, sent_at: n.created_at + "Z" }))].sort((a, b) => Date.parse(a.sent_at) - Date.parse(b.sent_at));
  const msgs = el("div", { class: "msgs" }, items.map((m) => m.note ? el("div", { class: "bubble note" }, el("b", {}, "Internal note · " + m.user_email.split("@")[0]), el("div", {}, m.body), el("small", {}, when(m.sent_at))) : el("div", { class: "bubble " + m.direction },
    m.has_media ? (/^image\//.test(m.media_mime) ? el("img", { class: "att", src: `/api/messages/${m.id}/media`, alt: "image" }) : el("a", { href: `/api/messages/${m.id}/media`, target: "_blank", rel: "noopener" }, "📎 " + (m.media_filename || m.media_mime))) : null,
    !m.has_media && m.media_filename ? el("div", {}, "📎 " + m.media_filename) : null,
    m.body ? el("div", {}, m.body) : !m.has_media && !m.media_filename ? el("em", { class: "muted" }, `[${m.type}]`) : null,
    el("small", {}, when(m.sent_at), m.sent_by ? " · " + m.sent_by.split("@")[0] : "", m.status ? " · " + m.status : "", m.error ? " · " + m.error : ""))));
  $("#thread").replaceChildren(el("div", { class: "pad", style: "background:#fff;border-bottom:1px solid #ddd" }, el("b", {}, c.name || c.phone || "@" + c.username), el("span", { class: "muted" }, " ", c.phone || "phone hidden", c.username ? " · @" + c.username : "")),
    msgs, composer(id, d));
  msgs.scrollTop = msgs.scrollHeight;

  const save = async (data) => { const r = await send(`contacts/${id}`, data, "PATCH"); if (!r.ok) alertErr(r); else openContact(id); };
  const field = (k, label, tag = "input") => el("label", {}, label, el(tag, { name: k, value: c[k] ?? "", onchange: (e) => save({ [k]: e.target.value }) }, tag === "textarea" ? c[k] ?? "" : null));
  const tagInput = el("input", { placeholder: "Add tag + Enter", list: "taglist", onkeydown: async (e) => { if (e.key === "Enter" && e.target.value.trim()) { await send(`contacts/${id}/tags`, { name: e.target.value }); await loadMe(); openContact(id); loadList(); } } });
  $("#side").replaceChildren(
    el("label", {}, "Stage", el("select", { onchange: (e) => save({ stage: e.target.value }) }, me.stages.map((s) => opt(s, s, c.stage)))),
    el("label", {}, "Assigned to", el("select", { onchange: (e) => save({ assigned_to: e.target.value }) }, opt("", "Unassigned", c.assigned_to), me.users.filter((u) => !u.disabled).map((u) => opt(u.id, u.email, c.assigned_to)))),
    el("label", {}, "Tags"), el("div", {}, d.tag_ids.map((tid) => me.tags.find((t) => t.id === tid)).filter(Boolean).map((t) => tagEl(t, async () => { await api(`contacts/${id}/tags/${t.id}`, { method: "DELETE" }); openContact(id); loadList(); }))),
    tagInput, el("datalist", { id: "taglist" }, me.tags.map((t) => el("option", { value: t.name }))),
    field("name", "Name"), field("company", "Company"), field("email", "Email"), field("deal_value", "Deal value"),
    me.sequences?.length ? el("label", {}, "Start follow-up sequence", el("select", { onchange: async (e) => { if (!e.target.value) return; const r = await send(`sequences/${e.target.value}/enroll`, { contact_ids: [id] }); alert(r.ok ? (r.body.enrolled ? "Enrolled" : "Already enrolled") : r.body.error); openContact(id); } },
      opt("", "Choose…"), me.sequences.filter((q) => q.active).map((q) => opt(q.id, q.name)))) : null,
    me.custom_fields.map((k) => { const cur = JSON.parse(c.custom_json || "{}")[k] ?? ""; return el("label", {}, k, el("input", { value: cur, onchange: (e) => save({ custom: { [k]: e.target.value } }) })); }),
    field("notes", "Private notes", "textarea"),
    d.csat.length ? el("p", { class: "muted" }, "Survey: " + d.csat.map((x) => ["", "😞 Bad", "😐 Okay", "😊 Good"][x.rating]).join(", ")) : null,
    el("p", { class: "row" }, el("button", { class: c.closed ? "" : "primary", onclick: () => save({ closed: !c.closed }) }, c.closed ? "Reopen" : "Mark done"),
      me.role === "admin" && el("button", { class: c.blocked ? "" : "danger", onclick: () => save({ blocked: !c.blocked }) }, c.blocked ? "Unblock" : "Block")),
    el("label", {}, "Follow-up date", el("input", { type: "date", value: c.follow_up_at ?? "", onchange: (e) => save({ follow_up_at: e.target.value }) })),
    el("label", { class: "row" }, el("input", { type: "checkbox", checked: !!c.opted_in, style: "width:auto", onchange: (e) => save({ opted_in: e.target.checked }) }), "Agreed to receive broadcasts"),
    c.opted_out ? el("p", { class: "err" }, "Replied STOP: no messages can be sent.") : null,
    me.role === "admin" && el("details", {}, el("summary", {}, "Merge duplicate"), el("p", { class: "muted" }, "Enter the ID of another contact to merge into this one (its messages and tags move here)."),
      el("div", { class: "row" }, el("input", { id: "mergeid", type: "number", placeholder: "contact ID" }), el("button", { onclick: async () => { const r = await send("merge", { keep: id, remove: Number($("#mergeid").value) }); r.ok ? openContact(id) : alertErr(r); } }, "Merge"))),
    el("div", { id: "sched" }),
    el("p", { class: "muted" }, "Contact ID " + c.id, me.numbers.length > 1 ? " · via " + (me.numbers.find((n) => n.id === c.phone_number_id)?.label || c.phone_number_id) : ""),
    el("p", { class: "muted" }, "First contact ", when(c.created_at)),
    el("details", {}, el("summary", {}, "Activity"), d.activity.map((a) => el("p", { class: "muted" }, `${when(a.created_at)} · ${a.user_email} · ${a.action} ${a.detail ?? ""}`))));
  loadList();
  const sch = (await api(`scheduled?contact_id=${id}`)).body.filter((x) => x.status !== "sent");
  if (sch.length && $("#sched")) $("#sched").replaceChildren(el("label", {}, "Scheduled"), sch.map((x) => el("p", { class: "muted" }, `${when(x.send_at)} · ${x.status}${x.error ? " (" + x.error + ")" : ""} · ${(x.body || "template").slice(0, 40)} `,
    x.status === "pending" && el("button", { onclick: async () => { await send(`scheduled/${x.id}/cancel`); openContact(id); } }, "Cancel"))));
}
const alertErr = (r) => alert(r.body.error || "Failed");

function composer(id, d) {
  const box = el("div", { class: "pad", style: "background:#fff;border-top:1px solid #ddd" });
  const status = el("span", { class: "err" });
  const later = el("input", { type: "datetime-local", title: "Send later (optional)", style: "width:auto" });
  const go = async (payload) => {
    const r = later.value ? await send(`contacts/${id}/schedule`, { ...payload, send_at: new Date(later.value).toISOString() }) : await send(`contacts/${id}/messages`, payload);
    r.ok ? openContact(id) : (status.textContent = r.body.error || "Failed");
  };
  const upload = async (file) => {
    const fd = new FormData(); fd.append("file", file); fd.append("caption", box.querySelector("textarea")?.value || "");
    const r = await fetch(`/api/contacts/${id}/media`, { method: "POST", body: fd, headers: { "x-requested-with": "crm" } });
    const b = await r.json().catch(() => ({})); r.ok ? openContact(id) : (status.textContent = b.error || "Failed");
  };
  if (!d.window_open) box.append(el("div", { class: "row" }, el("input", { id: "noteonly", placeholder: "Internal note for your team", style: "flex:1" }),
    el("button", { onclick: async () => { const r = await send(`contacts/${id}/notes`, { body: $("#noteonly").value }); r.ok ? openContact(id) : (status.textContent = r.body.error); } }, "Add note")));
  if (d.contact.opted_out || d.contact.blocked) return box.append(el("span", { class: "muted" }, "Messaging disabled for this contact.")), box;
  if (d.window_open) {
    const ta = el("textarea", { placeholder: "Type a reply (Ctrl+Enter to send, /shortcut + Tab for quick replies)", style: "min-height:60px", onkeydown: (e) => {
      if (e.key === "Enter" && e.ctrlKey) go(payload());
      const m = e.key === "Tab" && /(^|\s)\/([\w-]+)$/.exec(ta.value);
      const q = m && me.quick.find((x) => x.title.toLowerCase().replace(/\s+/g, "-").startsWith(m[2].toLowerCase()));
      if (q) { e.preventDefault(); ta.value = ta.value.slice(0, ta.value.length - m[2].length - 1) + q.body.replaceAll("{{name}}", d.contact.name || ""); }
    } });
    const optsIn = el("input", { placeholder: "Buttons: Yes, No, Maybe (optional, up to 10)", style: "flex:1" });
    const payload = () => { const o = optsIn.value.split(",").map((x) => x.trim()).filter(Boolean); return o.length ? { text: ta.value, options: o } : { text: ta.value }; };
    box.append(el("div", { class: "row" }, optsIn));
    box.append(ta, el("div", { class: "row" }, el("select", { style: "width:auto", onchange: (e) => { const q = me.quick.find((x) => x.id == e.target.value); if (q) ta.value += (ta.value ? "\n" : "") + q.body.replaceAll("{{name}}", d.contact.name || ""); e.target.value = ""; ta.focus(); } },
      opt("", "Quick reply…"), me.quick.map((q) => opt(q.id, q.title))),
      el("label", { class: "row", style: "margin:0;cursor:pointer", title: "Send image or file (text above becomes the caption)" }, "📎", el("input", { type: "file", style: "display:none", accept: "image/jpeg,image/png,application/pdf,.docx,.xlsx,.txt,audio/mpeg,audio/ogg,video/mp4", onchange: (e) => e.target.files[0] && upload(e.target.files[0]) })),
      later, el("button", { class: "primary", onclick: () => go(payload()) }, "Send"),
      el("button", { title: "Visible to your team only", onclick: async () => { const r = await send(`contacts/${id}/notes`, { body: ta.value }); r.ok ? openContact(id) : (status.textContent = r.body.error); } }, "Add note"), status));
  } else {
    const sel = el("select", { onchange: () => renderParams() }, opt("", "Choose an approved template…"), me.templates.map((t) => opt(t.id, `${t.name} (${t.language}, ${t.category})`)));
    const params = el("div");
    const renderParams = () => { const t = me.templates.find((x) => x.id == sel.value); const n = t ? new Set(t.body.match(/\{\{\d+\}\}/g) || []).size : 0;
      params.replaceChildren(t ? el("p", { class: "muted" }, t.body) : "", ...Array.from({ length: n }, (_, i) => el("input", { placeholder: `{{${i + 1}}}`, class: "tp" }))); };
    box.append(el("p", { class: "muted" }, "The 24-hour reply window is closed. Only an approved template can be sent (billed by WhatsApp)."), sel, params,
      el("div", { class: "row" }, later, el("button", { class: "primary", onclick: () => go({ template_id: Number(sel.value), params: [...params.querySelectorAll(".tp")].map((x) => x.value) }) }, "Send template"), status));
  }
  return box;
}

async function poll() {
  if (!me || document.hidden && lastUnread >= 0 && !("Notification" in window)) return;
  const { body } = await api("contacts?unread=1&status=all");
  const n = body.items.reduce((a, c) => a + c.unread, 0);
  if (lastUnread >= 0 && n > lastUnread) {
    document.title = `(${n}) WhatsApp CRM`;
    if ("Notification" in window && Notification.permission === "granted" && document.hidden) new Notification("New WhatsApp message", { body: body.items[0]?.preview || "" });
  } else if (!n) document.title = "WhatsApp CRM";
  lastUnread = n;
  if ($("#list")) { loadList(); if (sel && !document.hidden) refreshThread(); }
}
async function refreshThread() { const t = $("#thread textarea"); if (!t || !t.value) openContact(sel); }

// ---------- Dashboard ----------
async function dashboard() {
  const { body: s } = await api("stats");
  const tile = (label, v) => el("div", { class: "card", style: "min-width:150px" }, el("div", { class: "muted" }, label), el("h2", { style: "margin:4px 0" }, v ?? 0));
  const max = Math.max(1, ...s.daily.map((d) => d.received + d.sent));
  app.replaceChildren(
    el("div", { class: "row", style: "flex-wrap:wrap" }, tile("New contacts today", s.contacts.today), tile("New contacts 7 days", s.contacts.week), tile("Open conversations", s.contacts.open),
      tile("Follow-ups due", s.contacts.follow_ups_due), tile("Waiting for reply", s.contacts.waiting), tile("Open pipeline value", Number(s.contacts.open_pipeline_value || 0).toLocaleString()), tile("Messages in (7d)", s.messages.received), tile("Messages out (7d)", s.messages.sent),
      tile("Avg first response", s.avg_first_response_min == null ? "–" : s.avg_first_response_min + " min"),
      tile(`Sent this month${s.usage.live ? "" : " (simulated)"}`, `${s.usage.service}/${s.usage.service_limit}`), tile("Broadcast this month", `${s.usage.marketing}/${s.usage.marketing_limit}`),
      tile("Satisfaction (30d)", s.csat.responses ? `${s.csat.good_pct}% good (${s.csat.responses})` : "–")),
    el("div", { class: "card" }, el("h3", {}, "Last 14 days"), el("div", { style: "display:flex;align-items:flex-end;gap:4px;height:120px" }, s.daily.map((d) =>
      el("div", { title: `${d.day}: ${d.received} in, ${d.sent} out`, style: "flex:1;display:flex;flex-direction:column;justify-content:flex-end" },
        el("div", { style: `height:${(d.sent / max) * 110}px;background:#25d366` }), el("div", { style: `height:${(d.received / max) * 110}px;background:#075e54` })))),
      el("p", { class: "muted" }, "Dark: received · Light: sent")),
    el("div", { class: "row", style: "align-items:flex-start" },
      el("div", { class: "card", style: "flex:1" }, el("h3", {}, "Pipeline"), el("table", {}, s.stages.map((x) => el("tr", {}, el("td", {}, x.stage), el("td", {}, x.n))))),
      el("div", { class: "card", style: "flex:2" }, el("h3", {}, "Team"), el("table", {}, el("tr", {}, ["Agent", "Assigned", "Open", "Replies (7d)", "Good ratings"].map((h) => el("th", {}, h))),
        s.agents.map((a) => el("tr", {}, el("td", {}, a.email), el("td", {}, a.assigned), el("td", {}, a.open ?? 0), el("td", {}, a.replies_week), el("td", {}, a.csat_good_pct == null ? "–" : a.csat_good_pct + "%")))))));
}

// ---------- Pipeline (deals board) ----------
async function pipeline() {
  const items = (await api("pipeline")).body;
  const money = (v) => v == null ? "" : Number(v).toLocaleString();
  app.replaceChildren(el("div", { class: "board" }, me.stages.map((st) => {
    const lane = items.filter((c) => c.stage === st);
    const box = el("div", { class: "lane", ondragover: (e) => e.preventDefault(), ondrop: async (e) => { await send(`contacts/${e.dataTransfer.getData("id")}`, { stage: st }, "PATCH"); pipeline(); } },
      el("b", {}, `${st} (${lane.length}) · ${money(lane.reduce((a, c) => a + (c.deal_value || 0), 0))}`),
      lane.map((c) => el("div", { class: "card", draggable: "true", ondragstart: (e) => e.dataTransfer.setData("id", c.id), ondblclick: () => { sel = c.id; inbox(); } },
        el("b", {}, c.name || c.phone || "#" + c.id), el("div", { class: "muted" }, [c.company, money(c.deal_value), userName(c.assigned_to)].filter(Boolean).join(" · ")))));
    return box;
  })), el("p", { class: "muted" }, "Drag cards between stages. Double-click to open the conversation. Set deal values in the contact panel."));
}

// ---------- Automation: chatbot flows + sequences (admin) ----------
const FLOW_EXAMPLE = JSON.stringify([
  { id: "start", text: "Hi! How can we help?", options: [{ label: "Pricing", next: "pricing" }, { label: "Support", next: "support" }, { label: "Talk to a person", next: "human" }] },
  { id: "pricing", text: "Our plans start at AED 99/month. Want a call?", options: [{ label: "Yes please", next: "human" }, { label: "No thanks", next: "bye" }], tag: "pricing" },
  { id: "support", text: "Please describe the issue and an agent will reply soon.", stage: "qualified" },
  { id: "human", text: "Connecting you with our team now.", handoff: true },
  { id: "bye", text: "Thanks! Message us anytime." }], null, 2);
async function automation() {
  const [flows, seqs] = await Promise.all([api("flows"), api("sequences")]).then((r) => r.map((x) => x.body));
  const flowForm = (f) => el("form", { onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); let steps; try { steps = JSON.parse(d.steps); } catch { return alert("Steps must be valid JSON"); }
      const r = await send(f ? `flows/${f.id}` : "flows", { name: d.name, trigger_keyword: d.trigger_keyword, steps }, f ? "PUT" : "POST"); r.ok ? automation() : alertErr(r); } },
    el("div", { class: "row" }, el("input", { name: "name", placeholder: "Flow name", required: true, value: f?.name ?? "" }), el("input", { name: "trigger_keyword", placeholder: "Trigger keyword, e.g. menu", value: f?.trigger_keyword ?? "" })),
    el("textarea", { name: "steps", style: "min-height:180px;font-family:monospace;font-size:12px" }, f ? JSON.stringify(JSON.parse(f.steps), null, 2) : FLOW_EXAMPLE), el("button", { class: "primary" }, f ? "Save flow" : "Create flow"));
  const seqForm = el("form", { onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
      const steps = d.steps.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const [h, ...rest] = l.split("|"); const t = rest.join("|").trim(); const tm = /^template:(\d+)$/.exec(t); return tm ? { delay_hours: Number(h), template_id: Number(tm[1]) } : { delay_hours: Number(h), text: t }; });
      const r = await send("sequences", { name: d.name, steps }); r.ok ? automation() : alertErr(r); } },
    el("input", { name: "name", placeholder: "Sequence name", required: true }),
    el("textarea", { name: "steps", placeholder: "One step per line: hours after previous step | message (or template:ID)\n0 | Thanks for your interest!\n24 | Did you have any questions?\n72 | template:1" }),
    el("button", { class: "primary" }, "Create sequence"));
  app.replaceChildren(
    el("div", { class: "card" }, el("h3", {}, "Chatbot flows"), el("p", { class: "muted" }, "A flow starts when a customer sends its trigger keyword. Each step sends text with up to 10 buttons; a button goes to the step named in next. Optional per step: tag, stage, assign (user id), handoff (stop the bot). Unrecognised answers hand over to your team."),
      flows.map((f) => el("details", {}, el("summary", {}, `${f.name} · keyword "${f.trigger_keyword || "-"}" · ${f.runs} runs · ${f.active ? "active" : "paused"} `,
        el("button", { onclick: async () => { await send(`flows/${f.id}`, { active: !f.active }, "PATCH"); automation(); } }, f.active ? "Pause" : "Resume"), " ",
        el("button", { class: "danger", onclick: async () => { if (confirm("Delete flow?")) { await api(`flows/${f.id}`, { method: "DELETE" }); automation(); } } }, "Delete")), flowForm(f))),
      el("details", {}, el("summary", {}, "New flow"), flowForm(null))),
    el("div", { class: "card" }, el("h3", {}, "Follow-up sequences"), el("p", { class: "muted" }, "Timed series of messages. Enroll contacts from the contact panel or by tag. Text steps only send inside the 24-hour window; use templates for later steps."),
      el("table", {}, seqs.map((q) => el("tr", {}, el("td", {}, q.name), el("td", {}, JSON.parse(q.steps).length + " steps"), el("td", {}, `${q.enrolled} enrolled, ${q.sent} sent`), el("td", {}, q.active ? "active" : "stopped"),
        el("td", {}, q.active && el("select", { onchange: async (e) => { if (!e.target.value) return; const r = await send(`sequences/${q.id}/enroll`, { tag_id: e.target.value }); alert(r.ok ? `Enrolled ${r.body.enrolled}` : r.body.error); automation(); } }, opt("", "Enroll tag…"), me.tags.map((t) => opt(t.id, t.name)))),
        el("td", {}, q.active && el("button", { class: "danger", onclick: async () => { await send(`sequences/${q.id}/stop`); automation(); } }, "Stop"))))), seqForm));
}

// ---------- Tools: click-to-chat link + website button ----------
function tools() {
  const out = el("div");
  const f = el("form", { oninput: () => render() }, el("label", {}, "Your WhatsApp number (international, digits only)", el("input", { name: "phone", placeholder: "9715XXXXXXXX" })),
    el("label", {}, "Pre-filled message", el("input", { name: "text", placeholder: "Hello, I'd like to know more" })), el("label", {}, "Button label", el("input", { name: "label", value: "Chat with us" })));
  const render = () => { const d = Object.fromEntries(new FormData(f)); const ph = d.phone.replace(/\D/g, ""); if (!ph) return out.replaceChildren();
    const link = `https://wa.me/${ph}${d.text ? "?text=" + encodeURIComponent(d.text) : ""}`;
    const snippet = `<script src="${location.origin}/widget.js" data-phone="${ph}" data-text="${d.text.replace(/"/g, "&quot;")}" data-label="${d.label.replace(/"/g, "&quot;")}" async><\/script>`.replace("<\\/", "</");
    out.replaceChildren(el("label", {}, "Click-to-chat link (use in ads, emails, social bios, or turn into a QR code)"), el("input", { readonly: true, value: link, onclick: (e) => e.target.select() }),
      el("label", {}, "Website chat button (paste before </body>)"), el("textarea", { readonly: true, onclick: (e) => e.target.select() }, snippet)); };
  app.replaceChildren(el("div", { class: "card" }, el("h3", {}, "WhatsApp link and website button"), f, out));
}

// ---------- Broadcasts (admin) ----------
async function broadcasts() {
  await loadMe(); me.templates = (await api("templates")).body;
  const list = (await api("broadcasts")).body;
  const f = el("form", { class: "row", style: "flex-wrap:wrap", onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
      d.params = (d.params || "").split("|").map((x) => x.trim()).filter(Boolean); const r = await send("broadcasts", d); r.ok ? (alert(`Draft saved. ${r.body.audience} opted-in contacts match.`), broadcasts()) : alertErr(r); } },
    el("input", { name: "name", placeholder: "Broadcast name", required: true, style: "width:200px" }),
    el("select", { name: "template_id", required: true, style: "width:220px" }, opt("", "Template…"), me.templates.map((t) => opt(t.id, `${t.name} (${t.category})`))),
    el("input", { name: "params", placeholder: "Params separated by |", style: "width:200px" }),
    el("select", { name: "stage", style: "width:140px" }, opt("", "Any stage"), me.stages.map((s) => opt(s, s))),
    el("select", { name: "tag_id", style: "width:140px" }, opt("", "Any tag"), me.tags.map((t) => opt(t.id, t.name))), el("button", { class: "primary" }, "Save draft"));
  app.replaceChildren(el("div", { class: "card" }, el("h3", {}, "New broadcast"), el("p", { class: "muted" }, "Goes only to contacts who agreed to receive broadcasts, haven't replied STOP and aren't blocked. Templates are billed by WhatsApp; the monthly broadcast cap applies."), f),
    el("div", { class: "card" }, el("table", {}, el("tr", {}, ["Name", "Template", "Status", "Sent", "Failed", "Total", ""].map((h) => el("th", {}, h))),
      list.map((b) => el("tr", {}, el("td", {}, b.name), el("td", {}, b.template), el("td", {}, b.status), el("td", {}, b.sent), el("td", {}, b.failed), el("td", {}, b.total),
        el("td", {}, b.status === "draft" && el("button", { class: "primary", onclick: async () => { const a = (await api(`broadcasts/${b.id}/audience`)).body.count; if (confirm(`Send "${b.name}" to ${a} contacts?`)) { await send(`broadcasts/${b.id}/start`); setTimeout(broadcasts, 1500); } } }, "Send"),
          ["draft", "sending"].includes(b.status) && el("button", { onclick: async () => { await send(`broadcasts/${b.id}/stop`); broadcasts(); } }, "Stop")))))));
}

// ---------- Settings (admin) ----------
async function settings() {
  await loadMe();
  const f = el("form", { class: "row", onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); const r = await send("users", d); r.ok ? settings() : alertErr(r); } },
    el("input", { name: "email", type: "email", placeholder: "email", required: true }), el("input", { name: "password", type: "text", placeholder: "password (12+ chars)", required: true, minlength: 12 }),
    el("select", { name: "role" }, opt("reviewer", "agent"), opt("admin", "admin")), el("button", { class: "primary" }, "Add user"));
  const users = el("table", {}, el("tr", {}, ["Email", "Role", "Status", ""].map((h) => el("th", {}, h))), me.users.map((u) => el("tr", {},
    el("td", {}, u.email), el("td", {}, el("select", { onchange: async (e) => { const r = await send(`users/${u.id}`, { role: e.target.value }, "PATCH"); r.ok ? settings() : alertErr(r); } }, opt("reviewer", "agent", u.role), opt("admin", "admin", u.role))),
    el("td", {}, u.disabled ? "disabled" : "active"),
    el("td", {}, el("button", { onclick: async () => { const r = await send(`users/${u.id}`, { disabled: !u.disabled }, "PATCH"); r.ok ? settings() : alertErr(r); } }, u.disabled ? "Enable" : "Disable"), " ",
      el("button", { onclick: async () => { const p = prompt("New password (12+ characters)"); if (p) { const r = await send(`users/${u.id}`, { password: p }, "PATCH"); r.ok ? alert("Password changed") : alertErr(r); } } }, "Reset password")))));
  const tags = me.tags.map((t) => el("div", { class: "row" }, tagEl(t), el("input", { type: "color", value: t.color, style: "width:50px", onchange: async (e) => { await send(`tags/${t.id}`, { color: e.target.value }, "PATCH"); settings(); } }),
    el("button", { class: "danger", onclick: async () => { if (confirm(`Delete tag "${t.name}" from all contacts?`)) { await api(`tags/${t.id}`, { method: "DELETE" }); settings(); } } }, "Delete")));
  const [tpl, qr, con, del, keys, st, rules] = await Promise.all(["templates", "quick-replies", "connectors", "deliveries", "api-keys", "settings", "auto-rules"].map((p) => api(p).then((r) => r.body)));
  const mini = (fields, path, label, after) => el("form", { class: "row", style: "flex-wrap:wrap", onsubmit: async (e) => { e.preventDefault(); const r = await send(path, Object.fromEntries(new FormData(e.target))); r.ok ? (after?.(r.body), settings()) : alertErr(r); } }, fields, el("button", { class: "primary" }, label));
  const del_ = (path) => el("button", { class: "danger", onclick: async () => { if (confirm("Delete?")) { await api(path, { method: "DELETE" }); settings(); } } }, "Delete");
  const extra = [
    el("div", { class: "card" }, el("h3", {}, "Quick replies"), qr.map((q) => el("p", { class: "row" }, el("b", {}, q.title), el("span", { class: "muted", style: "flex:1" }, q.body), del_(`quick-replies/${q.id}`))),
      mini([el("input", { name: "title", placeholder: "Title", required: true, style: "width:180px" }), el("input", { name: "body", placeholder: "Text ({{name}} = contact name)", required: true, style: "flex:1" })], "quick-replies", "Add")),
    el("div", { class: "card" }, el("h3", {}, "Assignment, survey and custom fields"), el("form", { onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
        d.auto_assign = d.auto_assign ? "1" : "0"; d.csat_enabled = d.csat_enabled ? "1" : "0"; const r = await send("settings", d, "PUT"); r.ok ? (alert("Saved"), loadMe()) : alertErr(r); } },
      el("label", { class: "row" }, el("input", { type: "checkbox", name: "auto_assign", checked: st.auto_assign === "1", style: "width:auto" }), "Automatically assign new conversations to the least busy person"),
      el("label", {}, "Assign to", el("select", { name: "assign_roles" }, opt("all", "Everyone", st.assign_roles), opt("agents", "Agents only", st.assign_roles))),
      el("label", { class: "row" }, el("input", { type: "checkbox", name: "csat_enabled", checked: st.csat_enabled === "1", style: "width:auto" }), "Send a Good / Okay / Bad survey when a conversation is marked done"),
      el("label", {}, "Survey question", el("input", { name: "csat_question", value: st.csat_question })),
      el("label", {}, "Custom contact fields (comma separated, e.g. City, Budget, Source)", el("input", { name: "custom_fields", value: st.custom_fields })),
      el("label", {}, "Flag chats waiting for a reply longer than (minutes)", el("input", { name: "sla_minutes", type: "number", min: 1, value: st.sla_minutes })),
      el("button", { class: "primary" }, "Save"))),
    el("div", { class: "card" }, el("h3", {}, "Keyword auto-replies"), el("p", { class: "muted" }, "When an incoming message matches, the reply is sent automatically (first matching rule wins; replaces the away message)."),
      el("table", {}, rules.map((r) => el("tr", {}, el("td", {}, `${r.match}: "${r.keyword}"`), el("td", { class: "muted" }, r.reply), el("td", {}, `${r.hits} hits`),
        el("td", {}, el("button", { onclick: async () => { await send(`auto-rules/${r.id}`, { active: !r.active }, "PATCH"); settings(); } }, r.active ? "Pause" : "Resume"), " ", del_(`auto-rules/${r.id}`))))),
      mini([el("select", { name: "match", style: "width:110px" }, opt("contains", "contains"), opt("exact", "exact")), el("input", { name: "keyword", placeholder: "keyword e.g. price", required: true, style: "width:160px" }),
        el("input", { name: "reply", placeholder: "Automatic reply", required: true, style: "flex:1" })], "auto-rules", "Add rule")),
    el("div", { class: "card" }, el("h3", {}, "Message templates"), el("p", { class: "muted" }, "Add templates exactly as approved in Meta WhatsApp Manager. Use {{1}}, {{2}} for parameters."),
      tpl.map((t) => el("p", { class: "row" }, el("b", {}, `${t.name} (${t.language}, ${t.category})`), el("span", { class: "muted", style: "flex:1" }, t.body), del_(`templates/${t.id}`))),
      mini([el("input", { name: "name", placeholder: "name_in_meta", required: true, style: "width:160px" }), el("input", { name: "language", placeholder: "en", value: "en", style: "width:60px" }),
        el("select", { name: "category", style: "width:120px" }, ["utility", "marketing", "authentication"].map((c) => opt(c, c))), el("input", { name: "body", placeholder: "Hello {{1}}, …", required: true, style: "flex:1" })], "templates", "Add")),
    el("div", { class: "card" }, el("h3", {}, "Business hours and away message"), el("form", { onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); d.away_enabled = d.away_enabled ? "1" : "0"; const r = await send("settings", d, "PUT"); r.ok ? alert("Saved") : alertErr(r); } },
      el("label", { class: "row" }, el("input", { type: "checkbox", name: "away_enabled", checked: st.away_enabled === "1", style: "width:auto" }), "Send away message outside business hours (once per 12h per contact)"),
      el("div", { class: "row" }, el("label", {}, "Opens", el("input", { name: "hours_start", type: "time", value: st.hours_start })), el("label", {}, "Closes", el("input", { name: "hours_end", type: "time", value: st.hours_end })),
        el("label", {}, "Days (0=Sun)", el("input", { name: "work_days", value: st.work_days })), el("label", {}, "UTC offset (min)", el("input", { name: "tz_offset_minutes", value: st.tz_offset_minutes }))),
      el("label", {}, "Away message", el("textarea", { name: "away_message" }, st.away_message)), el("button", { class: "primary" }, "Save"))),
    el("div", { class: "card" }, el("h3", {}, "Contacts import / export"), el("p", {}, el("a", { href: "/api/export/contacts.csv" }, "Download all contacts (CSV)")),
      el("p", { class: "muted" }, "Import CSV columns: phone (international, required), name, email, company, stage, tags (separated by ;), opted_in (yes/no), notes."),
      el("input", { type: "file", accept: ".csv,text/csv", onchange: async (e) => { const csv = await e.target.files[0].text(); const r = await send("import/contacts", { csv });
        alert(r.ok ? `Created ${r.body.created}, updated ${r.body.updated}, failed ${r.body.failed}\n${r.body.errors.join("\n")}` : r.body.error); } })),
    el("div", { class: "card" }, el("h3", {}, "Connectors (outgoing webhooks)"), el("p", { class: "muted" }, "Sends events to other systems, signed with X-CRM-Signature (HMAC-SHA256 of the body). Events: message.received, message.sent, contact.created, contact.updated."),
      el("table", {}, con.map((c) => el("tr", {}, el("td", {}, c.name), el("td", {}, c.url), el("td", {}, c.events), el("td", {}, `${c.pending} pending, ${c.failed} failed`),
        el("td", {}, el("button", { onclick: async () => { await send(`connectors/${c.id}`, { active: !c.active }, "PATCH"); settings(); } }, c.active ? "Pause" : "Resume"), " ",
          el("button", { onclick: async () => { await send(`connectors/${c.id}/test`); settings(); } }, "Send test"), " ", del_(`connectors/${c.id}`))))),
      mini([el("input", { name: "name", placeholder: "Name", style: "width:150px" }), el("input", { name: "url", placeholder: "https://example.com/hook", required: true, style: "flex:1" })], "connectors", "Add", (b) => prompt("Signing secret (shown once):", b.secret)),
      el("details", {}, el("summary", {}, "Recent deliveries"), el("table", {}, del.map((d) => el("tr", {}, el("td", {}, d.created_at), el("td", {}, d.connector), el("td", {}, d.event), el("td", {}, d.status), el("td", {}, d.attempts), el("td", { class: "muted" }, d.last_error || ""),
        el("td", {}, d.status !== "done" && el("button", { onclick: async () => { await send(`deliveries/${d.id}/retry`); settings(); } }, "Retry"))))))),
    el("div", { class: "card" }, el("h3", {}, "API keys"), el("p", { class: "muted" }, "REST API for other systems: GET/POST /api/v1/contacts, GET/POST /api/v1/contacts/{id}/messages with header Authorization: Bearer <key>."),
      keys.map((k) => el("p", { class: "row" }, el("b", {}, k.name), el("span", { class: "muted", style: "flex:1" }, `${k.prefix}… · last used ${k.last_used_at || "never"}`), k.revoked ? "revoked" : el("button", { class: "danger", onclick: async () => { await api(`api-keys/${k.id}`, { method: "DELETE" }); settings(); } }, "Revoke"))),
      mini([el("input", { name: "name", placeholder: "Key name", required: true, style: "width:200px" })], "api-keys", "Create key", (b) => prompt("API key (shown once, copy it now):", b.key)))];
  app.replaceChildren(el("div", { class: "card" }, el("h3", {}, "Users"), users, el("p", {}), f), ...extra,
    el("div", { class: "card" }, el("h3", {}, "Tags"), tags.length ? tags : el("p", { class: "muted" }, "Tags are created from a conversation."), el("p", { class: "muted" }, "Pipeline stages: " + me.stages.join(" → ") + " (set STAGES in wrangler.toml)")));
}

if (localStorage.dark) document.body.classList.add("dark");
api("me").then((r) => (r.ok ? start() : showLogin())).catch(() => {});
