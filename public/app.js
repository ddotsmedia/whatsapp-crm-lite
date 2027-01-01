"use strict";
const $ = (s, r = document) => r.querySelector(s);
const app = $("#app");
const defaults = { assigned: "", stage: "", tag: "", unread: "", q: "", status: "open", followup: "", number: "", waiting: "" };
let sock = null, presence = {}, pendingJobs = -1;
const showPresence = () => { const b = $("#viewing"); if (!b) return; const o = (presence[sel] || []).filter((e) => e !== me.email); b.textContent = o.length ? "👀 Also viewing: " + o.map((e) => e.split("@")[0]).join(", ") : ""; };
let me = null, sel = null, lastUnread = -1, filters = { ...defaults };

async function api(path, opts = {}) {
  const r = await fetch("/api/" + path, { ...opts, headers: { "content-type": "application/json" }, credentials: "same-origin" });
  const body = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "login" && !opts.keep401) { showLogin(); throw new Error("signed out"); }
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
const COLORS = ["#257de0", "#f47230", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#6a4ce2", "#ec4647"];
function avatar(c, size = "") { const n = (c.name || c.phone || c.username || "?").trim(); const ini = n.replace(/[^\p{L}\p{N} ]/gu, "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "#";
  let h = 0; for (const ch of n) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return el("span", { class: "avatar " + size, style: `background:${COLORS[h % COLORS.length]}` }, ini); }
function toast(msg, isErr) { const t = el("div", { class: "toast" + (isErr ? " err" : "") }, msg); $("#toasts").append(t); setTimeout(() => t.remove(), 4000); }
const tick = (st) => st === "read" ? el("span", { class: "tick read", title: "Read" }, " ✓✓") : st === "delivered" ? el("span", { class: "tick", title: "Delivered" }, " ✓✓")
  : st === "failed" ? el("span", { class: "tick failed", title: "Failed" }, " ⚠") : st ? el("span", { class: "tick", title: st }, " ✓") : null;
const when = (s) => s ? new Date(s.endsWith("Z") ? s : s + "Z").toLocaleString() : "";

function showLogin() {
  me = null; $("#sidebar").hidden = true;
  app.replaceChildren($("#login-tpl").content.cloneNode(true));
  const form = $("#login"), err = $(".err"), sub = $("#login p.muted");
  let mode = location.hash === "#signup" ? "signup" : "signin";
  const setMode = (m) => {
    mode = m; err.textContent = "";
    form.querySelectorAll(".su-only").forEach((x) => (x.hidden = m !== "signup"));
    form.querySelectorAll(".si-only").forEach((x) => (x.hidden = m === "signup"));
    form.password2.required = m === "signup";
    form.password.autocomplete = m === "signup" ? "new-password" : "current-password";
    form.password.minLength = m === "signup" ? 12 : 0;
    $("#to-signin").classList.toggle("on", m !== "signup"); $("#to-signup").classList.toggle("on", m === "signup");
    $("#to-signin").setAttribute("aria-selected", m !== "signup"); $("#to-signup").setAttribute("aria-selected", m === "signup");
    $("#login-btn").textContent = m === "signup" ? "Create account" : "Sign in";
    sub.textContent = m === "signup" ? "Create your account. An admin approves new accounts before you can sign in." : "Sign in to your WhatsApp inbox";
    $("#social").querySelectorAll(".social-btn").forEach((a) => (a.lastChild.textContent = (m === "signup" ? "Sign up with " : "Continue with ") + a.dataset.label));
  };
  $("#to-signup").onclick = () => setMode("signup");
  $("#to-signin").onclick = () => setMode("signin");
  if (mode === "signup") setMode("signup");
  const q = new URLSearchParams(location.search);
  const msgs = { pending: "Thanks! Your account is waiting for an admin to approve it.", state: "Sign-in expired. Please try again.", cancelled: "Sign-in was cancelled.",
    provider: "That sign-in provider returned an error. Please try again.", no_email: "The provider didn't share an email address.", email_in_use: "That email already has an account. Sign in with your password.",
    disabled: "This account is disabled.", signup_disabled: "New sign-ups are closed." };
  const flash = q.get("signup") === "pending" ? msgs.pending : q.get("signin") === "error" ? msgs[q.get("reason")] || "Sign-in failed" : "";
  if (flash) { err.textContent = flash; err.classList.toggle("ok", q.get("signup") === "pending"); history.replaceState(null, "", location.pathname); }
  fetch("/api/auth-options").then((r) => r.json()).then((o) => {
    $("#su-switch").hidden = !o.signup;
    const ico = { google: "G", facebook: "f", apple: "", microsoft: "⊞" };
    $("#social").append(...(o.providers || []).map((p) => {
      const kids = [el("span", { class: "sico" }, ico[p.id] || "•"), (mode === "signup" ? " Sign up with " : " Continue with ") + p.label];
      return p.enabled ? el("a", { class: "btn social-btn " + p.id, href: "/auth/" + p.id, "data-label": p.label }, ...kids)
        : el("button", { type: "button", class: "btn social-btn off " + p.id, disabled: true, title: p.label + " sign-in is not set up yet", "aria-label": p.label + " sign-in (not set up)", "data-label": p.label }, ...kids);
    }));
  }).catch(() => {});
  const askCode = () => { // two-factor: show only the code box
    form.querySelectorAll("label").forEach((x) => (x.hidden = x.id !== "code-row")); $("#su-switch").style.display = "none"; $("#social").hidden = true;
    form.email.required = form.password.required = false; $("#login-btn").textContent = "Verify"; err.textContent = "";
    sub.textContent = "Enter the 6-digit code from your authenticator app, or a recovery code."; $("#code-row input").focus();
  };
  const challenge = /^#2fa=([a-f0-9]{64})$/.exec(location.hash)?.[1];
  if (challenge) { history.replaceState(null, "", location.pathname); askCode(); }
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form); err.classList.remove("ok");
    if (mode === "signup") {
      if (f.get("password") !== f.get("password2")) return (err.textContent = "Passwords don't match");
      const r = await send("signup", { email: f.get("email"), password: f.get("password") });
      if (!r.ok) return (err.textContent = r.body.error || "Sign-up failed");
      setMode("signin"); form.reset(); err.textContent = msgs.pending; err.classList.add("ok");
      return;
    }
    const code = $("#code-row input").value.trim(), step2 = !$("#code-row").hidden;
    const r = await send("login", challenge ? { challenge, code } : { email: f.get("email"), password: f.get("password"), ...(step2 ? { code } : {}) });
    if (r.ok) return start();
    if (r.body.error === "code_required") return askCode();
    if (r.body.error === "challenge_expired") { showLogin(); return ($(".err").textContent = "Sign-in expired. Please sign in again."); }
    err.textContent = { pending_approval: "Your account is waiting for an admin to approve it.", code_invalid: "That code is wrong or already used.", too_many_codes: "Too many wrong codes. Try again in 15 minutes.", too_many_attempts: "Too many wrong passwords. Try again in 15 minutes." }[r.body.error] || "Sign-in failed";
  };
}
async function loadMe() { const keep = me && { quick: me.quick, templates: me.templates, sequences: me.sequences }; me = { ...keep, ...(await api("me")).body }; }
let page = "home";
const PAGES = [["home", "🏠", "Home"], ["inbox", "💬", "Inbox"], ["contacts", "👥", "Contacts"], ["pipeline", "🧭", "Pipeline"], ["dashboard", "📊", "Dashboard"], ["reports", "📈", "Reports"],
  ["jobs", "📥", "Job waiting list", true], ["broadcasts", "📣", "Broadcasts", true], ["automation", "🤖", "Automation", true], ["tasks", "✅", "Tasks"], ["orders", "🛒", "Orders"], ["search", "🔎", "Search"], ["tools", "🧰", "Tools"], ["audit", "📜", "Audit log", true], ["settings", "⚙️", "Settings", true]];
function go(name) { page = name; renderNav(); (({ jobs, home, inbox, contacts, pipeline, dashboard, reports, broadcasts, automation, tasks, orders, search, tools, audit, settings })[name] || window[name])(); }
function renderNav() {
  $("#nav").replaceChildren(...PAGES.filter((p) => !p[3] || me.role === "admin").map(([id, ico, label]) =>
    el("button", { class: page === id ? "on" : "", onclick: () => go(id) }, el("span", { class: "ico" }, ico), el("span", { class: "lbl" }, label), id === "inbox" && lastUnread > 0 ? el("span", { class: "count" }, lastUnread) : id === "mywork" && window.mentionCount > 0 ? el("span", { class: "count" }, window.mentionCount) : id === "jobs" && pendingJobs > 0 ? el("span", { class: "count" }, pendingJobs) : null)));
}
async function start() {
  await loadMe();
  [me.quick, me.templates, me.sequences] = await Promise.all(["quick-replies", "templates", "sequences"].map((p) => api(p).then((r) => (Array.isArray(r.body) ? r.body : []))));
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
  setInterval(poll, 60000); // fallback; live updates arrive over the socket
  if (window.io) { let t; sock = io({ path: "/realtime" }); sock.on("inbox", () => { clearTimeout(t); t = setTimeout(poll, 200); }); sock.on("presence", (p) => { presence = p; showPresence(); }); }
  $("#sidebar").hidden = false;
  $("#who").replaceChildren(el("div", { class: "row" }, avatar({ name: me.email }, "sm"), el("span", {}, me.email.split("@")[0], el("div", { style: "opacity:.7" }, me.role === "admin" ? "Admin" : "Agent"))),
    el("div", { class: "row" }, el("button", { title: "Dark mode", onclick: () => { document.body.classList.toggle("dark"); localStorage.dark = document.body.classList.contains("dark") ? "1" : ""; } }, "◐ Theme"),
      el("button", { onclick: async () => { await send("logout"); location.reload(); } }, "Sign out")));
  go(location.hash.slice(1) && PAGES.some((p) => p[0] === location.hash.slice(1)) ? location.hash.slice(1) : "home");
  poll();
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
    el("select", { name: "status" }, opt("open", "Open", filters.status), opt("closed", "Done", filters.status), opt("all", "Open + done", filters.status), opt("snoozed", "Snoozed", filters.status)),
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
  const rows = body.items.map((c) => el("div", { class: "conv" + (c.id === sel ? " sel" : ""), onclick: () => openContact(c.id) }, avatar(c), el("div", { class: "body" },
    el("b", {}, el("span", {}, c.pinned ? "📌 " : "", c.snoozed_until && Date.parse(c.snoozed_until) > Date.now() ? "💤 " : "", c.name || c.phone || "@" + (c.username || "unknown")), c.unread ? el("span", { class: "badge" }, c.unread) : el("span", { class: "muted" }, when(c.last_message_at).split(",")[0])),
    el("div", { class: "preview" }, c.last_dir === "in" && !c.closed && Date.now() - Date.parse(c.last_inbound_at) > (me.sla_minutes || 30) * 60000 ? el("span", { class: "late" }, "waiting " + Math.round((Date.now() - Date.parse(c.last_inbound_at)) / 60000) + "m") : null, " ", c.preview || ""),
    el("div", { class: "muted" }, c.stage, c.assigned_to ? " · " + userName(c.assigned_to) : "", " ", (c.tag_ids || "").split(",").filter(Boolean).map((id) => me.tags.find((t) => t.id == id)).filter(Boolean).map((t) => tagEl(t))))));
  offset ? box.append(...rows) : box.replaceChildren(...rows);
  if (!body.items.length && !offset) box.append(el("div", { class: "empty" }, el("div", { class: "big" }, "💬"), "No conversations match these filters."));
  if (body.items.length === 50) box.append(el("button", { onclick: (e) => { e.target.remove(); loadList(offset + 50); } }, "More"));
}

async function openContact(id) {
  sel = id;
  const { body: d } = await api(`contacts/${id}`);
  const c = d.contact;
  document.querySelectorAll(".conv").forEach((x) => x.classList.remove("sel"));
  const items = [...d.messages, ...d.notes.map((n) => ({ ...n, note: true, sent_at: n.created_at + "Z" }))].sort((a, b) => Date.parse(a.sent_at) - Date.parse(b.sent_at));
  const msgs = el("div", { class: "msgs" }, items.map((m) => m.note ? el("div", { class: "bubble note" }, el("b", {}, "Internal note · " + m.user_email.split("@")[0]), el("div", {}, m.body), el("small", {}, when(m.sent_at))) : el("div", { class: "bubble " + m.direction, id: "m" + m.id },
    window.bubbleTop?.(m, d),
    m.has_media ? (/^image\//.test(m.media_mime) ? el("img", { class: "att", src: `/api/messages/${m.id}/media`, alt: "image" }) : /^audio\//.test(m.media_mime) && window.audioPlayer ? window.audioPlayer(m) : el("a", { href: `/api/messages/${m.id}/media`, target: "_blank", rel: "noopener" }, "📎 " + (m.media_filename || m.media_mime))) : null,
    !m.has_media && m.media_filename ? el("div", {}, "📎 " + m.media_filename) : null,
    m.translation ? el("div", { class: "muted", style: "font-size:12px;border-top:1px dashed var(--line);margin-top:4px;padding-top:2px" }, (m.direction === "in" ? "🌐 " : "🌐 You wrote: ") + m.translation) : null,
    m.origin ? el("div", { class: "muted", style: "font-size:11px" }, m.origin === "phone" ? "📱 Sent from the WhatsApp Business app" : "🕘 Imported history") : null,
    m.transcript ? el("div", { class: "muted" }, "🎙 " + m.transcript) : null,
    m.ocr_text ? el("div", { class: "muted" }, "🔎 " + m.ocr_text) : null,
    m.body ? el("div", {}, m.body) : !m.has_media && !m.media_filename ? el("em", { class: "muted" }, `[${m.type}]`) : null,
    el("button", { class: "star" + (m.starred ? " on" : ""), title: m.starred ? "Unstar" : "Star", onclick: async () => { await send(`messages/${m.id}/star`, { starred: !m.starred }); openContact(id); } }, m.starred ? "★" : "☆"),
    window.bubbleEnd?.(m, d),
    el("small", {}, new Date(m.sent_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), m.sent_by ? " · " + m.sent_by.split("@")[0] : "", m.status === "simulated" ? " · simulated" : "", m.error ? " · " + m.error : "", m.direction === "out" ? tick(m.status) : null))));
  let lastDay = ""; [...msgs.children].forEach((b, i) => { const day = new Date(items[i].sent_at).toDateString(); if (day !== lastDay) { msgs.insertBefore(el("div", { class: "daysep" }, el("span", {}, day)), b); lastDay = day; } });
  $("#thread").replaceChildren(el("div", { class: "thead" }, avatar(c), el("div", {}, el("b", {}, c.name || c.phone || "@" + c.username), el("div", { class: "muted" }, c.phone ? "+" + c.phone : "phone hidden", !c.phone && (c.channel || "whatsapp") === "whatsapp" && d.window_open ? [" ", el("button", { title: "Sends a message with a button that shares their number", onclick: async () => { const r = await send(`contacts/${id}/messages`, { ask_phone: true }); r.ok ? openContact(id) : alertErr(r); } }, "📱 Ask for number")] : "", c.username ? " · @" + c.username : "", " · ", d.window_open ? "🟢 reply window open" : "⚪ window closed (templates only)"), el("div", { id: "viewing", class: "late" })),
      el("div", { class: "row", style: "margin-left:auto" }, el("button", { title: c.pinned ? "Unpin" : "Pin to top", onclick: async () => { await send(`pin/${id}`, { pinned: !c.pinned }); openContact(id); } }, c.pinned ? "📌 Unpin" : "📌 Pin"),
        el("select", { title: "Snooze: hide until a new message or the time passes", onchange: async (e) => { const v = e.target.value; if (v === "") return; const t = new Date(); if (v === "tomorrow") { t.setDate(t.getDate() + 1); t.setHours(9, 0, 0, 0); } else if (v === "week") { t.setDate(t.getDate() + 7); t.setHours(9, 0, 0, 0); } else t.setHours(t.getHours() + Number(v));
          await send(`snooze/${id}`, { until: v === "off" ? null : t.toISOString() }); toast(v === "off" ? "Unsnoozed" : "Snoozed until " + t.toLocaleString()); openContact(id); } },
          opt("", c.snoozed_until && Date.parse(c.snoozed_until) > Date.now() ? "💤 until " + new Date(c.snoozed_until).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "💤 Snooze"), opt("1", "1 hour"), opt("3", "3 hours"), opt("tomorrow", "Tomorrow 9:00"), opt("week", "Next week"), opt("off", "Unsnooze")))),
    msgs, composer(id, d));
  msgs.scrollTop = msgs.scrollHeight;
  sock?.emit("viewing", id); showPresence();

  const save = async (data) => { const r = await send(`contacts/${id}`, data, "PATCH"); if (!r.ok) alertErr(r); else openContact(id); };
  const field = (k, label, tag = "input") => el("label", {}, label, el(tag, { name: k, value: c[k] ?? "", onchange: (e) => save({ [k]: e.target.value }) }, tag === "textarea" ? c[k] ?? "" : null));
  const tagInput = el("input", { placeholder: "Add tag + Enter", list: "taglist", onkeydown: async (e) => { if (e.key === "Enter" && e.target.value.trim()) { await send(`contacts/${id}/tags`, { name: e.target.value }); await loadMe(); openContact(id); loadList(); } } });
  $("#side").replaceChildren(el("div", {},
    el("label", {}, "Stage", el("select", { onchange: (e) => save({ stage: e.target.value }) }, me.stages.map((s) => opt(s, s, c.stage)))),
    el("label", {}, "Assigned to", el("select", { onchange: (e) => save({ assigned_to: e.target.value }) }, opt("", "Unassigned", c.assigned_to), me.users.filter((u) => !u.disabled).map((u) => opt(u.id, u.email, c.assigned_to)))),
    el("label", {}, "Tags"), el("div", {}, d.tag_ids.map((tid) => me.tags.find((t) => t.id === tid)).filter(Boolean).map((t) => tagEl(t, async () => { await api(`contacts/${id}/tags/${t.id}`, { method: "DELETE" }); openContact(id); loadList(); }))),
    tagInput, el("datalist", { id: "taglist" }, me.tags.map((t) => el("option", { value: t.name }))),
    field("name", "Name"), field("company", "Company"), field("email", "Email"), field("deal_value", "Deal value"),
    me.sequences?.length ? el("label", {}, "Start follow-up sequence", el("select", { onchange: async (e) => { if (!e.target.value) return; const r = await send(`sequences/${e.target.value}/enroll`, { contact_ids: [id] }); toast(r.ok ? (r.body.enrolled ? "Enrolled" : "Already enrolled") : r.body.error); openContact(id); } },
      opt("", "Choose…"), me.sequences.filter((q) => q.active).map((q) => opt(q.id, q.name)))) : null,
    me.custom_fields.map((k) => { const cur = JSON.parse(c.custom_json || "{}")[k] ?? ""; return el("label", {}, k, el("input", { value: cur, onchange: (e) => save({ custom: { [k]: e.target.value } }) })); }),
    field("notes", "Private notes", "textarea"),
    d.csat.length ? el("p", { class: "muted" }, "Survey: " + d.csat.map((x) => ["", "😞 Bad", "😐 Okay", "😊 Good"][x.rating]).join(", ")) : null,
    el("p", { class: "row" }, el("button", { class: c.closed ? "" : "primary", onclick: () => save({ closed: !c.closed }) }, c.closed ? "Reopen" : "Mark done"),
      me.role === "admin" && el("button", { class: c.blocked ? "" : "danger", onclick: () => save({ blocked: !c.blocked }) }, c.blocked ? "Unblock" : "Block")),
    el("details", {}, el("summary", {}, "AI assistant"), el("p", { class: "muted" }, "Optional: needs AI_ENABLED=1 and AI_API_KEY on the server."),
      el("div", { class: "row" }, ...["summary", "extract"].map((k) => el("button", { onclick: async () => { const o = $("#aiout"); o.textContent = "…"; const r = await send(`advanced/contacts/${id}/${k}`); o.textContent = r.ok ? (r.body.summary ?? JSON.stringify(r.body.lead, null, 2)) : (r.body.hint || r.body.detail || r.body.error); } }, k === "summary" ? "Summarize" : "Extract lead details"))),
      el("pre", { id: "aiout", style: "white-space:pre-wrap" })),
    el("label", {}, "Follow-up date", el("input", { type: "date", value: c.follow_up_at ?? "", onchange: (e) => save({ follow_up_at: e.target.value }) })),
    el("label", { class: "row" }, el("input", { type: "checkbox", checked: !!c.opted_in, style: "width:auto", onchange: (e) => save({ opted_in: e.target.checked }) }), "Agreed to receive broadcasts"),
    c.opted_out ? el("p", { class: "err" }, "Replied STOP: no messages can be sent.") : null,
    me.role === "admin" && el("details", {}, el("summary", {}, "Merge duplicate"), el("p", { class: "muted" }, "Enter the ID of another contact to merge into this one (its messages and tags move here)."),
      el("div", { class: "row" }, el("input", { id: "mergeid", type: "number", placeholder: "contact ID" }), el("button", { onclick: async () => { const r = await send("merge", { keep: id, remove: Number($("#mergeid").value) }); r.ok ? openContact(id) : alertErr(r); } }, "Merge"))),
    el("div", { id: "sched" }), el("div", { id: "ctasks" }), el("div", { id: "corders" }),
    el("p", { class: "muted" }, "Contact ID " + c.id, me.numbers.length > 1 ? " · via " + (me.numbers.find((n) => n.id === c.phone_number_id)?.label || c.phone_number_id) : ""),
    el("p", { class: "muted" }, "First contact ", when(c.created_at)),
    el("details", {}, el("summary", {}, "Activity"), d.activity.map((a) => el("p", { class: "muted" }, `${when(a.created_at)} · ${a.user_email} · ${a.action} ${a.detail ?? ""}`)))));
  loadList();
  sideTasks(id); sideOrders(id); window.sideExtras?.(id);
  const sch = (await api(`scheduled?contact_id=${id}`)).body.filter((x) => x.status !== "sent");
  if (sch.length && $("#sched")) $("#sched").replaceChildren(el("label", {}, "Scheduled"), sch.map((x) => el("p", { class: "muted" }, `${when(x.send_at)} · ${x.status}${x.error ? " (" + x.error + ")" : ""} · ${(x.body || "template").slice(0, 40)} `,
    x.status === "pending" && el("button", { onclick: async () => { await send(`scheduled/${x.id}/cancel`); openContact(id); } }, "Cancel"))));
}
const alertErr = (r) => toast(r.body.error || "Failed", true);

function composer(id, d) {
  const box = el("div", { class: "composer" });
  const status = el("span", { class: "err" });
  const later = el("input", { type: "datetime-local", title: "Send later (optional)", style: "width:auto" });
  const go = async (payload) => {
    const r = later.value ? await send(`contacts/${id}/schedule`, { ...payload, send_at: new Date(later.value).toISOString() }) : await send(`contacts/${id}/messages`, payload);
    r.ok ? (window.replyDone?.(), openContact(id)) : (status.textContent = r.body.error || "Failed");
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
    const payload = () => { const o = optsIn.value.split(",").map((x) => x.trim()).filter(Boolean), q = window.replyTarget?.(id); return { text: ta.value, ...(o.length ? { options: o } : {}), ...(q ? { reply_to: q } : {}) }; };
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
    document.title = `(${n}) Ddotscrm`;
    if ("Notification" in window && Notification.permission === "granted" && document.hidden) new Notification("New WhatsApp message", { body: body.items[0]?.preview || "" });
  } else if (!n) document.title = "Ddotscrm";
  lastUnread = n;
  const seen = window.mentionCount; window.mentionCount = (await api("my-work/count")).body.mentions || 0;
  if (seen >= 0 && window.mentionCount > seen) toast("💬 A colleague mentioned you. See My work.");
  if (me.role === "admin") { // alert admins about new job posts waiting for review
    const j = (await api("jobs/summary")).body.pending ?? 0;
    if (pendingJobs >= 0 && j > pendingJobs) { toast(`📥 New job post waiting for review (${j} waiting)`); if ("Notification" in window && Notification.permission === "granted") new Notification("New job post to review", { body: `${j} waiting on the Job waiting list` }); if (page === "jobs") jobs(); }
    pendingJobs = j;
  }
  if (me) renderNav();
  if ($("#list")) { loadList(); if (sel && !document.hidden) refreshThread(); }
}
async function refreshThread() { const t = $("#thread textarea"); if (window.chatBusy?.()) return; if (!t || !t.value) openContact(sel); }

// ---------- Dashboard ----------
const SERIES = { received: ["Received", "var(--accent)"], sent: ["Sent", "#f47230"] };
/** Line chart: 2px lines, recessive grid, legend, crosshair + tooltip on hover. */
function lineChart(rows, keys, h = 200) {
  const W = 1000, P = { l: 34, r: 10, t: 10, b: 24 }, n = rows.length, max = Math.max(1, ...rows.flatMap((r) => keys.map((k) => r[k] || 0)));
  const x = (i) => P.l + (n < 2 ? 0 : (i * (W - P.l - P.r)) / (n - 1)), y = (v) => P.t + (h - P.t - P.b) * (1 - v / max);
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg"); svg.setAttribute("viewBox", `0 0 ${W} ${h}`);
  const ticks = [0, Math.round(max / 2), max];
  svg.innerHTML = ticks.map((t) => `<line class="grid" x1="${P.l}" x2="${W - P.r}" y1="${y(t)}" y2="${y(t)}"/><text x="${P.l - 6}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join("")
    + rows.map((r, i) => (i % Math.ceil(n / 7) === 0 ? `<text x="${x(i)}" y="${h - 6}" text-anchor="middle">${r.day.slice(5)}</text>` : "")).join("")
    + keys.map((k) => `<path d="${rows.map((r, i) => (i ? "L" : "M") + x(i) + "," + y(r[k] || 0)).join("")}" fill="none" stroke="${SERIES[k][1]}" stroke-width="2" stroke-linejoin="round"/>`).join("")
    + (n <= 14 ? keys.map((k) => rows.map((r, i) => `<circle cx="${x(i)}" cy="${y(r[k] || 0)}" r="4" fill="${SERIES[k][1]}" stroke="var(--surface)" stroke-width="2"/>`).join("")).join("") : "")
    + `<line id="xh" y1="${P.t}" y2="${h - P.b}" stroke="var(--ink2)" stroke-dasharray="3 3" style="display:none"/>`;
  const tip = el("div", { class: "tip" }), wrap = el("div", { class: "chart" }, el("div", { class: "legend" }, keys.map((k) => el("span", {}, el("i", { style: `background:${SERIES[k][1]}` }), SERIES[k][0]))), svg, tip);
  svg.addEventListener("mousemove", (e) => { if (!n) return; const b = svg.getBoundingClientRect(), vx = ((e.clientX - b.left) / b.width) * W;
    const i = Math.max(0, Math.min(n - 1, Math.round(((vx - P.l) / (W - P.l - P.r)) * (n - 1)))), xh = svg.querySelector("#xh");
    xh.setAttribute("x1", x(i)); xh.setAttribute("x2", x(i)); xh.style.display = ""; tip.style.display = "block";
    tip.replaceChildren(el("b", {}, rows[i].day), ...keys.map((k) => el("div", {}, el("span", { class: "legend" }, el("i", { style: `background:${SERIES[k][1]}` })), `${SERIES[k][0]}: ${rows[i][k] || 0}`)));
    tip.style.left = Math.min(b.width - 140, (x(i) / W) * b.width + 12) + "px"; tip.style.top = "30px"; });
  svg.addEventListener("mouseleave", () => { tip.style.display = "none"; svg.querySelector("#xh").style.display = "none"; });
  if (!n) wrap.append(el("p", { class: "muted" }, "No messages in this period."));
  return wrap;
}
/** Horizontal bars: one series, value labels in text ink, tooltip via title. */
function bars(items, label, value, color = "var(--accent)", fmt = (v) => v) {
  const max = Math.max(1, ...items.map((i) => i[value] || 0));
  return el("div", {}, items.length ? items.map((i) => el("div", { class: "row", style: "margin:6px 0", title: `${i[label]}: ${fmt(i[value] || 0)}` },
    el("span", { style: "width:110px;flex:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" }, i[label]),
    el("div", { style: "flex:1;background:color-mix(in srgb,var(--ink) 6%,transparent);border-radius:4px;height:14px" }, el("div", { style: `width:${((i[value] || 0) / max) * 100}%;height:100%;background:${i.color || color};border-radius:0 4px 4px 0;min-width:2px` })),
    el("span", { style: "width:70px;text-align:right" }, fmt(i[value] || 0)))) : el("p", { class: "muted" }, "No data yet."));
}
const tileEl = (ico, label, v, sub) => el("div", { class: "tile" }, el("span", { class: "ico" }, ico), el("div", { class: "muted" }, label), el("div", { class: "v" }, v ?? 0), sub ? el("div", { class: "muted" }, sub) : null);
async function dashboard() {
  const { body: s } = await api("stats");
  const pct = (a, b) => (b ? Math.min(100, Math.round((a / b) * 100)) : 0);
  const meter = (used, lim, label) => el("div", { style: "margin:8px 0" }, el("div", { class: "row" }, el("span", { style: "flex:1" }, label), el("b", {}, `${used} / ${lim}`)),
    el("div", { style: "background:color-mix(in srgb,var(--ink) 8%,transparent);border-radius:6px;height:10px;margin-top:4px" }, el("div", { style: `width:${pct(used, lim)}%;height:100%;border-radius:6px;background:${pct(used, lim) > 90 ? "var(--bad)" : pct(used, lim) > 70 ? "var(--warn)" : "var(--good)"}` })));
  app.replaceChildren(el("h1", {}, "Dashboard"),
    el("div", { class: "tiles" }, tileEl("🆕", "New contacts today", s.contacts.today, `${s.contacts.week ?? 0} this week`), tileEl("💬", "Open conversations", s.contacts.open),
      tileEl("⏳", "Waiting for reply", s.contacts.waiting), tileEl("📅", "Follow-ups due", s.contacts.follow_ups_due),
      tileEl("⚡", "Avg first response", s.avg_first_response_min == null ? "–" : s.avg_first_response_min + " min"), tileEl("💰", "Open pipeline", Number(s.contacts.open_pipeline_value || 0).toLocaleString()),
      tileEl("😊", "Satisfaction (30d)", s.csat.responses ? s.csat.good_pct + "%" : "–", s.csat.responses ? `${s.csat.responses} ratings` : "no ratings yet"), tileEl("✉️", "Messages (7d)", (s.messages.received || 0) + (s.messages.sent || 0), `${s.messages.received || 0} in · ${s.messages.sent || 0} out`)),
    el("div", { class: "grid2" }, el("div", { class: "card", style: "grid-column:1/-1" }, el("h3", {}, "Messages, last 14 days"), lineChart(s.daily, ["received", "sent"])),
      el("div", { class: "card" }, el("h3", {}, "Pipeline by stage"), bars(me.stages.map((st) => ({ stage: st, n: s.stages.find((x) => x.stage === st)?.n || 0 })), "stage", "n")),
      el("div", { class: "card" }, el("h3", {}, `Monthly usage${s.usage.live ? "" : " (simulated)"}`), meter(s.usage.service, s.usage.service_limit, "Service messages"), meter(s.usage.marketing, s.usage.marketing_limit, "Broadcast messages")),
      el("div", { class: "card", style: "grid-column:1/-1" }, el("h3", {}, "Team"), el("table", {}, el("tr", {}, ["", "Agent", "Assigned", "Open", "Replies (7d)", "Good ratings"].map((h) => el("th", {}, h))),
        s.agents.map((a) => el("tr", { class: "hover" }, el("td", { style: "width:40px" }, avatar({ name: a.email }, "sm")), el("td", {}, a.email), el("td", {}, a.assigned), el("td", {}, a.open ?? 0), el("td", {}, a.replies_week), el("td", {}, a.csat_good_pct == null ? "–" : a.csat_good_pct + "%")))))));
}

// ---------- Reports ----------
async function reports(days = 30) {
  const { body: r } = await api("reports?days=" + days);
  const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], max = Math.max(1, ...r.heat.map((h) => h.n));
  const SEQ = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#0f4a96"]; // one hue, light -> dark
  const cell = (d, hr) => { const n = r.heat.find((x) => x.dow === d && x.hour === hr)?.n || 0;
    return el("div", { title: `${DOW[d]} ${String(hr).padStart(2, "0")}:00 · ${n} messages`, style: `height:18px;border-radius:3px;background:${n ? SEQ[Math.min(5, Math.floor((n / max) * 5.99))] : "color-mix(in srgb,var(--ink) 5%,transparent)"}` }); };
  const heat = el("div", { style: "display:grid;grid-template-columns:40px repeat(24,1fr);gap:2px;font-size:11px" }, el("span"), ...Array.from({ length: 24 }, (_, h) => el("span", { class: "muted", style: "text-align:center" }, h % 3 ? "" : h)),
    ...DOW.flatMap((dn, d) => [el("span", { class: "muted" }, dn), ...Array.from({ length: 24 }, (_, h) => cell(d, h))]));
  const sum = (k) => r.daily.reduce((a, d) => a + (d[k] || 0), 0);
  app.replaceChildren(el("div", { class: "row" }, el("h1", { style: "flex:1" }, "Reports"), ...[7, 30, 90].map((d) => el("button", { class: d === r.days ? "on" : "", onclick: () => reports(d) }, `${d} days`))),
    el("div", { class: "tiles" }, tileEl("📥", "Received", sum("received")), tileEl("📤", "Sent", sum("sent")), tileEl("🏷️", "Tags in use", r.tags.filter((t) => t.n).length), tileEl("👥", "Active agents", r.agents.filter((a) => a.replies).length)),
    el("div", { class: "grid2" }, el("div", { class: "card", style: "grid-column:1/-1" }, el("h3", {}, "Message volume"), lineChart(r.daily, ["received", "sent"])),
      el("div", { class: "card", style: "grid-column:1/-1" }, el("h3", {}, "When customers message you (Gulf time)"), heat, el("div", { class: "legend", style: "margin-top:8px" }, "Fewer", ...SEQ.map((c) => el("i", { style: `background:${c}` })), "More")),
      el("div", { class: "card" }, el("h3", {}, "Contacts by tag"), bars(r.tags, "name", "n")),
      el("div", { class: "card" }, el("h3", {}, "Deal value by stage"), bars(me.stages.map((st) => ({ stage: st, value: r.stages.find((x) => x.stage === st)?.value || 0 })), "stage", "value", "var(--accent)", (v) => Number(v).toLocaleString())),
      el("div", { class: "card" }, el("h3", {}, "Replies by agent"), bars(r.agents.map((a) => ({ ...a, email: a.email.split("@")[0] })), "email", "replies")),
      el("div", { class: "card" }, el("h3", {}, "Incoming message types"), bars(r.types, "type", "n"))));
}

// ---------- Contacts (table + bulk actions) ----------
let csel = new Set();
async function contacts(q = "") {
  const { body } = await api(`contacts?status=all&blocked=1${q ? "&q=" + encodeURIComponent(q) : ""}`);
  csel = new Set();
  const bar = el("div", { class: "bulkbar", hidden: true });
  const refreshBar = () => { bar.hidden = !csel.size; bar.replaceChildren(el("b", {}, `${csel.size} selected`),
    el("select", { onchange: (e) => bulk("stage", e.target.value) }, opt("", "Set stage…"), me.stages.map((s) => opt(s, s))),
    el("select", { onchange: (e) => bulk("assign", e.target.value) }, opt("", "Assign to…"), me.users.filter((u) => !u.disabled).map((u) => opt(u.id, u.email))),
    el("input", { placeholder: "Add tag + Enter", onkeydown: (e) => e.key === "Enter" && bulk("tag", e.target.value) }),
    el("button", { onclick: () => bulk("close") }, "Mark done"), window.macroPicker?.(() => [...csel], () => contacts(q)), el("button", { onclick: () => bulk("opt_in", 1) }, "Mark opted-in")); };
  const bulk = async (action, value) => { if (value === "") return; const r = await send("contacts/bulk", { ids: [...csel], action, value }); r.ok ? (toast(`Updated ${r.body.count} contacts`), await loadMe(), contacts(q)) : alertErr(r); };
  const all = el("input", { type: "checkbox", style: "width:auto", onchange: (e) => { document.querySelectorAll(".csel").forEach((c) => { c.checked = e.target.checked; c.checked ? csel.add(+c.value) : csel.delete(+c.value); }); refreshBar(); } });
  app.replaceChildren(el("div", { class: "row" }, el("h1", { style: "flex:1" }, "Contacts"), el("input", { placeholder: "Search…", value: q, style: "width:260px", onkeydown: (e) => e.key === "Enter" && contacts(e.target.value) }),
      me.role === "admin" && el("a", { href: "/api/export/contacts.csv" }, el("button", {}, "⬇ Export CSV"))), bar,
    el("div", { class: "card", style: "padding:0" }, el("table", {}, el("tr", {}, el("th", { style: "width:30px" }, all), ...["", "Name", "Phone", "Company", "Stage", "Tags", "Owner", "Deal", "Last message"].map((h) => el("th", {}, h))),
      body.items.map((c) => el("tr", { class: "hover" }, el("td", {}, el("input", { type: "checkbox", class: "csel", value: c.id, style: "width:auto", onchange: (e) => { e.target.checked ? csel.add(c.id) : csel.delete(c.id); refreshBar(); } })),
        el("td", {}, avatar(c, "sm")), el("td", {}, el("a", { href: "#", onclick: (e) => { e.preventDefault(); sel = c.id; go("inbox"); } }, c.name || "@" + (c.username || c.id))), el("td", {}, c.phone ? "+" + c.phone : "–"), el("td", {}, c.company || ""),
        el("td", {}, el("span", { class: "pill" }, c.stage)), el("td", {}, (c.tag_ids || "").split(",").filter(Boolean).map((id) => me.tags.find((t) => t.id == id)).filter(Boolean).map((t) => tagEl(t))),
        el("td", {}, userName(c.assigned_to)), el("td", {}, c.deal_value ? Number(c.deal_value).toLocaleString() : ""), el("td", { class: "muted" }, when(c.last_message_at))))),
      body.items.length ? null : el("div", { class: "empty" }, el("div", { class: "big" }, "👥"), "No contacts yet. Import a CSV in Settings or wait for the first WhatsApp message.")));
}

// ---------- Home: setup checklist ----------
async function home() {
  const [st, s, con, fl] = await Promise.all(["settings", "stats", "connectors", "flows"].map((p) => api(p).then((r) => r.body).catch(() => ({}))));
  const isAdmin = me.role === "admin";
  const steps = [
    ["Connect a WhatsApp number", me.numbers.length > 0, "Set ALLOWED_PHONE_NUMBER_IDS (and Meta secrets) in your config.", null],
    ["Receive your first message", (s.contacts?.total || 0) > 0, "Send a test message to your number, or use scripts/send-test-message.mjs locally.", "inbox"],
    ["Invite your team", me.users.length > 1, "Add agents in Settings → Users.", isAdmin && "settings"],
    ["Create quick replies", me.quick.length > 0, "Save answers you type often.", isAdmin && "settings"],
    ["Add your approved templates", me.templates.length > 0, "Needed to message customers after 24 hours and for broadcasts.", isAdmin && "settings"],
    ["Set business hours and away message", st.away_enabled === "1", "Customers get an instant reply when you're closed.", isAdmin && "settings"],
    ["Build a chatbot menu", Array.isArray(fl) && fl.length > 0, "Answer common questions automatically.", isAdmin && "automation"],
    ["Connect another system", Array.isArray(con) && con.length > 0, "Send events to your website or CRM with a webhook.", isAdmin && "settings"]];
  const done = steps.filter((x) => x[1]).length, R = 42, C = 2 * Math.PI * R;
  const ring = el("div", { style: "position:relative;width:110px;height:110px" });
  ring.innerHTML = `<svg viewBox="0 0 100 100" width="110" height="110"><circle cx="50" cy="50" r="${R}" fill="none" stroke="var(--line)" stroke-width="8"/><circle cx="50" cy="50" r="${R}" fill="none" stroke="var(--good)" stroke-width="8" stroke-linecap="round" stroke-dasharray="${(C * done) / steps.length} ${C}" transform="rotate(-90 50 50)"/></svg>`;
  ring.append(el("div", { style: "position:absolute;inset:0;display:grid;place-items:center;font-weight:700;font-size:20px" }, `${done}/${steps.length}`));
  app.replaceChildren(el("h1", {}, `Welcome back, ${me.email.split("@")[0]} 👋`),
    el("div", { class: "tiles" }, tileEl("💬", "Open conversations", s.contacts?.open), tileEl("⏳", "Waiting for reply", s.contacts?.waiting), tileEl("📅", "Follow-ups due", s.contacts?.follow_ups_due), tileEl("👥", "Contacts", s.contacts?.total)),
    el("div", { class: "grid2" }, el("div", { class: "card" }, el("div", { class: "row", style: "gap:18px" }, ring, el("div", {}, el("h3", {}, "Getting started"), el("p", { class: "muted" }, done === steps.length ? "All set! 🎉" : "Finish these steps to get the most out of your CRM."))),
      el("div", { class: "steps" }, steps.map(([t, ok, hint, target]) => el("div", { class: "step" + (ok ? " done" : "") }, el("span", { class: "dot" }, ok ? "✓" : ""), el("div", { style: "flex:1" }, el("b", {}, t), el("div", { class: "muted" }, hint)), !ok && target ? el("button", { onclick: () => go(target) }, "Open") : null)))),
      el("div", { class: "card" }, el("h3", {}, "Shortcuts"), el("div", { class: "steps" },
        [["💬", "Answer waiting chats", () => { filters = { ...defaults, waiting: "1" }; go("inbox"); }], ["📅", "Today's follow-ups", () => { filters = { ...defaults, status: "all", followup: "1" }; go("inbox"); }],
         ["🙋", "My conversations", () => { filters = { ...defaults, assigned: "me" }; go("inbox"); }], ["🧭", "Deals board", () => go("pipeline")], ["📈", "Reports", () => go("reports")]]
          .map(([i, t, fn]) => el("div", { class: "step", style: "cursor:pointer", onclick: fn }, el("span", { class: "dot" }, i), el("b", {}, t)))))));
}

/** WhatsApp-style phone preview for templates/broadcasts. */
function phonePreview(text, buttons = []) {
  return el("div", { class: "phone" }, el("div", { class: "bar" }, "Your business ✓"), el("div", { class: "bubble", style: "max-width:100%" }, text || el("span", { class: "muted" }, "Message preview"),
    el("small", {}, new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))), el("div", { class: "btns" }, buttons.map((b) => el("div", {}, b))));
}

// ---------- Pipeline (deals board) ----------
async function pipeline() {
  const items = (await api("pipeline")).body;
  const money = (v) => v == null ? "" : Number(v).toLocaleString();
  app.replaceChildren(el("h1", {}, "Pipeline"), el("div", { class: "board" }, me.stages.map((st) => {
    const lane = items.filter((c) => c.stage === st);
    const box = el("div", { class: "lane", ondragover: (e) => e.preventDefault(), ondrop: async (e) => { await send(`contacts/${e.dataTransfer.getData("id")}`, { stage: st }, "PATCH"); pipeline(); } },
      el("b", {}, `${st} (${lane.length}) · ${money(lane.reduce((a, c) => a + (c.deal_value || 0), 0))}`),
      lane.map((c) => el("div", { class: "card", draggable: "true", ondragstart: (e) => e.dataTransfer.setData("id", c.id), ondblclick: () => { sel = c.id; go("inbox"); } },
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
  const flowForm = (f) => el("form", { onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); let steps; try { steps = JSON.parse(d.steps); } catch { return toast("Steps must be valid JSON"); }
      const r = await send(f ? `flows/${f.id}` : "flows", { name: d.name, trigger_keyword: d.trigger_keyword, steps }, f ? "PUT" : "POST"); r.ok ? automation() : alertErr(r); } },
    el("div", { class: "row" }, el("input", { name: "name", placeholder: "Flow name", required: true, value: f?.name ?? "" }), el("input", { name: "trigger_keyword", placeholder: "Trigger keyword, e.g. menu", value: f?.trigger_keyword ?? "" })),
    el("textarea", { name: "steps", style: "min-height:180px;font-family:monospace;font-size:12px" }, f ? JSON.stringify(JSON.parse(f.steps), null, 2) : FLOW_EXAMPLE), el("button", { class: "primary" }, f ? "Save flow" : "Create flow"));
  const seqForm = el("form", { onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
      const steps = d.steps.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const [h, ...rest] = l.split("|"); const t = rest.join("|").trim(); const tm = /^template:(\d+)$/.exec(t); return tm ? { delay_hours: Number(h), template_id: Number(tm[1]) } : { delay_hours: Number(h), text: t }; });
      const r = await send("sequences", { name: d.name, steps }); r.ok ? automation() : alertErr(r); } },
    el("input", { name: "name", placeholder: "Sequence name", required: true }),
    el("textarea", { name: "steps", placeholder: "One step per line: hours after previous step | message (or template:ID)\n0 | Thanks for your interest!\n24 | Did you have any questions?\n72 | template:1" }),
    el("button", { class: "primary" }, "Create sequence"));
  app.replaceChildren(el("h1", {}, "Automation"),
    el("div", { class: "card" }, el("h3", {}, "Chatbot flows"), el("p", { class: "muted" }, "A flow starts when a customer sends its trigger keyword. Each step sends text with up to 10 buttons; a button goes to the step named in next. Optional per step: tag, stage, assign (user id), handoff (stop the bot). Unrecognised answers hand over to your team."),
      flows.map((f) => el("details", {}, el("summary", {}, `${f.name} · keyword "${f.trigger_keyword || "-"}" · ${f.runs} runs · ${f.active ? "active" : "paused"} `,
        el("button", { onclick: async () => { await send(`flows/${f.id}`, { active: !f.active }, "PATCH"); automation(); } }, f.active ? "Pause" : "Resume"), " ",
        el("button", { class: "danger", onclick: async () => { if (confirm("Delete flow?")) { await api(`flows/${f.id}`, { method: "DELETE" }); automation(); } } }, "Delete")), flowForm(f))),
      el("details", {}, el("summary", {}, "New flow"), flowForm(null))),
    el("div", { class: "card" }, el("h3", {}, "Follow-up sequences"), el("p", { class: "muted" }, "Timed series of messages. Enroll contacts from the contact panel or by tag. Text steps only send inside the 24-hour window; use templates for later steps."),
      el("table", {}, seqs.map((q) => el("tr", {}, el("td", {}, q.name), el("td", {}, JSON.parse(q.steps).length + " steps"), el("td", {}, `${q.enrolled} enrolled, ${q.sent} sent`), el("td", {}, q.active ? "active" : "stopped"),
        el("td", {}, q.active && el("select", { onchange: async (e) => { if (!e.target.value) return; const r = await send(`sequences/${q.id}/enroll`, { tag_id: e.target.value }); toast(r.ok ? `Enrolled ${r.body.enrolled}` : r.body.error); automation(); } }, opt("", "Enroll tag…"), me.tags.map((t) => opt(t.id, t.name)))),
        el("td", {}, q.active && el("button", { class: "danger", onclick: async () => { await send(`sequences/${q.id}/stop`); automation(); } }, "Stop"))))), seqForm));
}

// ---------- Tools: click-to-chat link + website button ----------
function tools() {
  const out = el("div");
  const f = el("form", { oninput: () => render() }, el("label", {}, "Your WhatsApp number (international, digits only)", el("input", { name: "phone", placeholder: "9715XXXXXXXX" })),
    el("label", {}, "Pre-filled message", el("input", { name: "text", placeholder: "Hello, I'd like to know more" })), el("label", {}, "Button label", el("input", { name: "label", value: "Chat with us" })));
  const render = () => { const d = Object.fromEntries(new FormData(f)); const ph = d.phone.replace(/\D/g, ""); if (!ph) return out.replaceChildren();
    const link = `https://wa.me/${ph}${d.text ? "?text=" + encodeURIComponent(d.text) : ""}`;
    const snippet = `<script src="${window.CRM_PUBLIC_URL || location.origin}/widget.js" data-phone="${ph}" data-text="${d.text.replace(/"/g, "&quot;")}" data-label="${d.label.replace(/"/g, "&quot;")}" async><\/script>`.replace("<\\/", "</");
    out.replaceChildren(el("label", {}, "Click-to-chat link (use in ads, emails, social bios, or turn into a QR code)"), el("input", { readonly: true, value: link, onclick: (e) => e.target.select() }),
      el("label", {}, "QR code (print it on flyers, packaging or your shop counter)"), el("div", { class: "row" }, el("img", { src: "/api/qr?text=" + encodeURIComponent(link), alt: "QR code", width: 160, height: 160, style: "background:#fff;padding:6px;border-radius:8px" }),
        el("a", { href: "/api/qr?text=" + encodeURIComponent(link), download: "whatsapp-qr.svg" }, "Download SVG")),
      el("label", {}, "Website chat button (paste before </body>)"), el("textarea", { readonly: true, onclick: (e) => e.target.select() }, snippet)); };
  app.replaceChildren(el("h1", {}, "Tools"), el("div", { class: "grid2" }, el("div", { class: "card" }, el("h3", {}, "WhatsApp link and website button"), f, out),
    el("div", { class: "card" }, el("h3", {}, "Preview"), phonePreview("Hello, I'd like to know more", ["Chat on WhatsApp"]))));
}

// ---------- Broadcasts (admin) ----------
async function broadcasts() {
  await loadMe(); me.templates = (await api("templates")).body;
  const list = (await api("broadcasts")).body;
  const f = el("form", { class: "row", style: "flex-wrap:wrap", onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
      d.params = (d.params || "").split("|").map((x) => x.trim()).filter(Boolean); d.params_b = (d.params_b || "").split("|").map((x) => x.trim()).filter(Boolean); const r = await send("broadcasts", d); r.ok ? (toast(`Draft saved. ${r.body.audience} opted-in contacts match.`), broadcasts()) : alertErr(r); } },
    el("input", { name: "name", placeholder: "Broadcast name", required: true, style: "width:200px" }),
    el("select", { name: "template_id", required: true, style: "width:220px", onchange: (e) => { const t = me.templates.find((x) => x.id == e.target.value); $("#bprev").replaceChildren(phonePreview(t?.body)); } }, opt("", "Template…"), me.templates.map((t) => opt(t.id, `${t.name} (${t.category}${t.status && t.status !== "LOCAL" ? ", " + t.status.toLowerCase() : ""})`))),
    el("input", { name: "params", placeholder: "Params separated by |", style: "width:200px" }),
    el("select", { name: "template_b_id", style: "width:220px", title: "Optional A/B test" }, opt("", "A/B test: no variant B"), me.templates.map((t) => opt(t.id, `B: ${t.name}`))),
    el("input", { name: "params_b", placeholder: "Variant B params |", style: "width:160px" }), el("input", { name: "split_b", type: "number", min: 10, max: 90, value: 50, title: "% that get variant B", style: "width:70px" }),
    el("select", { name: "stage", style: "width:140px" }, opt("", "Any stage"), me.stages.map((s) => opt(s, s))),
    el("select", { name: "tag_id", style: "width:140px" }, opt("", "Any tag"), me.tags.map((t) => opt(t.id, t.name))), el("button", { class: "primary" }, "Save draft"));
  app.replaceChildren(el("h1", {}, "Broadcasts"), el("div", { class: "card" }, el("div", { id: "bprev", style: "float:right;margin-left:16px" }, phonePreview("")), el("h3", {}, "New broadcast"), el("p", { class: "muted" }, "Goes only to contacts who agreed to receive broadcasts, haven't replied STOP and aren't blocked. Templates are billed by WhatsApp; the monthly broadcast cap applies."), f),
    el("div", { style: "clear:both" }), el("div", { class: "card" }, el("table", {}, el("tr", {}, ["Name", "Template", "Status", "Sent", "Delivered", "Read", "Replied", "Failed", "Total", ""].map((h) => el("th", {}, h))),
      list.map((b) => el("tr", {}, el("td", {}, b.name), el("td", {}, b.template), el("td", {}, b.status), el("td", {}, b.sent), el("td", {}, b.delivered), el("td", {}, b.read_count), el("td", {}, b.replied, b.sent ? el("span", { class: "muted" }, ` (${Math.round(100 * b.replied / b.sent)}%)`) : ""), el("td", {}, b.failed), el("td", {}, b.total),
        el("td", {}, b.status === "draft" && el("button", { class: "primary", onclick: async () => { const a = (await api(`broadcasts/${b.id}/audience`)).body.count; if (confirm(`Send "${b.name}" to ${a} contacts?`)) { await send(`broadcasts/${b.id}/start`); setTimeout(broadcasts, 1500); } } }, "Send"),
          b.template_b_id && el("button", { onclick: () => abResults(b) }, "A/B"),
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
    el("td", {}, u.pending ? el("b", { class: "err" }, "pending approval") : u.disabled ? "disabled" : "active"),
    el("td", {}, el("button", { class: u.pending ? "primary" : "", onclick: async () => { const r = await send(`users/${u.id}`, { disabled: !u.disabled }, "PATCH"); r.ok ? settings() : alertErr(r); } }, u.pending ? "Approve" : u.disabled ? "Enable" : "Disable"), " ",
      el("button", { onclick: async () => { const p = prompt("New password (12+ characters)"); if (p) { const r = await send(`users/${u.id}`, { password: p }, "PATCH"); r.ok ? toast("Password changed") : alertErr(r); } } }, "Reset password"),
      u.totp_enabled ? el("button", { title: "Use when someone lost their phone and recovery codes", onclick: async () => { if (!confirm(`Turn off two-factor login for ${u.email}?`)) return; const r = await send(`users/${u.id}`, { reset_2fa: true }, "PATCH"); r.ok ? (toast("Two-factor login turned off"), settings()) : alertErr(r); } }, "Reset 2FA") : null))));
  const tags = me.tags.map((t) => el("div", { class: "row" }, tagEl(t), el("input", { type: "color", value: t.color, style: "width:50px", onchange: async (e) => { await send(`tags/${t.id}`, { color: e.target.value }, "PATCH"); settings(); } }),
    el("button", { class: "danger", onclick: async () => { if (confirm(`Delete tag "${t.name}" from all contacts?`)) { await api(`tags/${t.id}`, { method: "DELETE" }); settings(); } } }, "Delete")));
  const [tpl, qr, con, del, keys, st, rules] = await Promise.all(["templates", "quick-replies", "connectors", "deliveries", "api-keys", "settings", "auto-rules"].map((p) => api(p).then((r) => r.body)));
  const mini = (fields, path, label, after) => el("form", { class: "row", style: "flex-wrap:wrap", onsubmit: async (e) => { e.preventDefault(); const r = await send(path, Object.fromEntries(new FormData(e.target))); r.ok ? (after?.(r.body), settings()) : alertErr(r); } }, fields, el("button", { class: "primary" }, label));
  const del_ = (path) => el("button", { class: "danger", onclick: async () => { if (confirm("Delete?")) { await api(path, { method: "DELETE" }); settings(); } } }, "Delete");
  const extra = [
    el("div", { class: "card" }, el("h3", {}, "Quick replies"), qr.map((q) => el("p", { class: "row" }, el("b", {}, q.title), el("span", { class: "muted", style: "flex:1" }, q.body), del_(`quick-replies/${q.id}`))),
      mini([el("input", { name: "title", placeholder: "Title", required: true, style: "width:180px" }), el("input", { name: "body", placeholder: "Text ({{name}} = contact name)", required: true, style: "flex:1" })], "quick-replies", "Add")),
    el("div", { class: "card" }, el("h3", {}, "Assignment, survey and custom fields"), el("form", { onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
        d.auto_assign = d.auto_assign ? "1" : "0"; d.csat_enabled = d.csat_enabled ? "1" : "0"; const r = await send("settings", d, "PUT"); r.ok ? (toast("Saved"), loadMe()) : alertErr(r); } },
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
      tpl.map((t) => el("p", { class: "row" }, el("button", { title: "Preview", onclick: () => { const d = el("div", { class: "card", style: "position:fixed;inset:auto 20px 80px auto;z-index:50" }, phonePreview(t.body), el("button", { class: "wide", onclick: () => d.remove() }, "Close")); document.body.append(d); } }, "👁"), el("b", {}, `${t.name} (${t.language}, ${t.category})`), el("span", { class: "muted", style: "flex:1" }, t.body), del_(`templates/${t.id}`))),
      mini([el("input", { name: "name", placeholder: "name_in_meta", required: true, style: "width:160px" }), el("input", { name: "language", placeholder: "en", value: "en", style: "width:60px" }),
        el("select", { name: "category", style: "width:120px" }, ["utility", "marketing", "authentication"].map((c) => opt(c, c))), el("input", { name: "body", placeholder: "Hello {{1}}, …", required: true, style: "flex:1" })], "templates", "Add")),
    el("div", { class: "card" }, el("h3", {}, "Business hours and away message"), el("form", { onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); d.away_enabled = d.away_enabled ? "1" : "0"; const r = await send("settings", d, "PUT"); r.ok ? toast("Saved") : alertErr(r); } },
      el("label", { class: "row" }, el("input", { type: "checkbox", name: "away_enabled", checked: st.away_enabled === "1", style: "width:auto" }), "Send away message outside business hours (once per 12h per contact)"),
      el("div", { class: "row" }, el("label", {}, "Opens", el("input", { name: "hours_start", type: "time", value: st.hours_start })), el("label", {}, "Closes", el("input", { name: "hours_end", type: "time", value: st.hours_end })),
        el("label", {}, "Days (0=Sun)", el("input", { name: "work_days", value: st.work_days })), el("label", {}, "UTC offset (min)", el("input", { name: "tz_offset_minutes", value: st.tz_offset_minutes }))),
      el("label", {}, "Away message", el("textarea", { name: "away_message" }, st.away_message)), el("button", { class: "primary" }, "Save"))),
    el("div", { class: "card" }, el("h3", {}, "Contacts import / export"), el("p", {}, el("a", { href: "/api/export/contacts.csv" }, "Download all contacts (CSV)")),
      el("p", { class: "muted" }, "Import CSV columns: phone (international, required), name, email, company, stage, tags (separated by ;), opted_in (yes/no), notes."),
      el("input", { type: "file", accept: ".csv,text/csv", onchange: async (e) => { const csv = await e.target.files[0].text(); const r = await send("import/contacts", { csv });
        toast(r.ok ? `Created ${r.body.created}, updated ${r.body.updated}, failed ${r.body.failed}\n${r.body.errors.join("\n")}` : r.body.error); } })),
    el("div", { class: "card" }, el("h3", {}, "Connectors (outgoing webhooks)"), el("p", { class: "muted" }, "Sends events to other systems, signed with X-CRM-Signature (HMAC-SHA256 of the body). Events: message.received, message.sent, contact.created, contact.updated, job.received, job.approved, job.rejected. To publish approved jobs on your job website, add a connector with the event job.approved."),
      el("table", {}, con.map((c) => el("tr", {}, el("td", {}, c.name), el("td", {}, c.url), el("td", {}, c.events), el("td", {}, `${c.pending} pending, ${c.failed} failed`),
        el("td", {}, el("button", { onclick: async () => { await send(`connectors/${c.id}`, { active: !c.active }, "PATCH"); settings(); } }, c.active ? "Pause" : "Resume"), " ",
          el("button", { onclick: async () => { await send(`connectors/${c.id}/test`); settings(); } }, "Send test"), " ", del_(`connectors/${c.id}`))))),
      mini([el("input", { name: "name", placeholder: "Name", style: "width:150px" }), el("input", { name: "url", placeholder: "https://example.com/hook", required: true, style: "flex:1" }), el("input", { name: "events", placeholder: "Events (blank = all)", style: "width:200px" })], "connectors", "Add", (b) => prompt("Signing secret (shown once):", b.secret)),
      el("details", {}, el("summary", {}, "Recent deliveries"), el("table", {}, del.map((d) => el("tr", {}, el("td", {}, d.created_at), el("td", {}, d.connector), el("td", {}, d.event), el("td", {}, d.status), el("td", {}, d.attempts), el("td", { class: "muted" }, d.last_error || ""),
        el("td", {}, d.status !== "done" && el("button", { onclick: async () => { await send(`deliveries/${d.id}/retry`); settings(); } }, "Retry"))))))),
    el("div", { class: "card" }, el("h3", {}, "API keys"), el("p", { class: "muted" }, "REST API for other systems: GET/POST /api/v1/contacts, GET/POST /api/v1/contacts/{id}/messages with header Authorization: Bearer <key>."),
      keys.map((k) => el("p", { class: "row" }, el("b", {}, k.name), el("span", { class: "muted", style: "flex:1" }, `${k.prefix}… · last used ${k.last_used_at || "never"}`), k.revoked ? "revoked" : el("button", { class: "danger", onclick: async () => { await api(`api-keys/${k.id}`, { method: "DELETE" }); settings(); } }, "Revoke"))),
      mini([el("input", { name: "name", placeholder: "Key name", required: true, style: "width:200px" })], "api-keys", "Create key", (b) => prompt("API key (shown once, copy it now):", b.key)))];
  app.replaceChildren(el("h1", {}, "Settings"), el("div", { class: "card" }, el("h3", {}, "Users"), users, el("p", {}), f), ...extra,
    el("div", { class: "card" }, el("h3", {}, "Tags"), tags.length ? tags : el("p", { class: "muted" }, "Tags are created from a conversation."), el("p", { class: "muted" }, "Pipeline stages: " + me.stages.join(" → ") + " (set STAGES in wrangler.toml)")));
}

if (localStorage.dark) document.body.classList.add("dark");
api("me").then((r) => (r.ok ? start() : showLogin())).catch(() => {});

// ---------- Round 6: tasks, orders + catalog, search, audit ----------
const ORDER_ST = ["new", "confirmed", "paid", "shipped", "delivered", "cancelled"];
const money = (n) => Number(n || 0).toFixed(2);
const due = (t) => t.due_at ? (!t.done && t.due_at < new Date().toISOString().slice(0, 10) ? el("span", { class: "late" }, "overdue " + t.due_at) : el("span", { class: "muted" }, t.due_at)) : null;
function taskRow(t, after) {
  return el("div", { class: "task" + (t.done ? " done" : "") }, el("input", { type: "checkbox", checked: !!t.done, style: "width:auto", onchange: async (e) => { await send(`tasks/${t.id}`, { done: e.target.checked }, "PATCH"); after(); } }),
    el("span", {}, t.title), " ", due(t), t.assigned_to ? el("span", { class: "muted" }, " · " + userName(t.assigned_to)) : null,
    t.contact_id && page !== "inbox" ? el("a", { href: "#", onclick: (e) => { e.preventDefault(); sel = t.contact_id; go("inbox"); } }, " · " + (t.contact_name || "+" + t.contact_phone)) : null);
}
function taskForm(extra, after) {
  return el("form", { class: "row", style: "flex-wrap:wrap", onsubmit: async (e) => { e.preventDefault(); const r = await send("tasks", { ...Object.fromEntries(new FormData(e.target)), ...extra }); r.ok ? (e.target.reset(), after()) : alertErr(r); } },
    el("input", { name: "title", placeholder: "New task…", required: true, style: "flex:1;min-width:140px" }), el("input", { type: "date", name: "due_at", style: "width:150px" }),
    el("select", { name: "assigned_to", style: "width:140px" }, me.users.filter((u) => !u.disabled).map((u) => opt(u.id, u.email.split("@")[0], me.id))), el("button", {}, "Add"));
}
async function sideTasks(id) {
  const list = (await api(`tasks?contact_id=${id}&done=all`)).body; const box = $("#ctasks"); if (!box || sel !== id) return;
  box.replaceChildren(el("label", {}, "Tasks"), ...list.map((t) => taskRow(t, () => sideTasks(id))), taskForm({ contact_id: id }, () => sideTasks(id)));
}
async function tasks(mine = "1", done = "0") {
  const list = (await api(`tasks?mine=${mine}&done=${done}`)).body;
  app.replaceChildren(el("h1", {}, "Tasks"), el("div", { class: "card" }, el("div", { class: "row" },
      el("select", { onchange: (e) => tasks(e.target.value, done) }, opt("1", "My tasks", mine), opt("0", "Everyone's tasks", mine)),
      el("select", { onchange: (e) => tasks(mine, e.target.value) }, opt("0", "To do", done), opt("1", "Done", done), opt("all", "All", done))),
    taskForm({}, () => tasks(mine, done)), list.length ? list.map((t) => taskRow(t, () => tasks(mine, done))) : el("div", { class: "empty" }, el("div", { class: "big" }, "✅"), "Nothing here. Add tasks from a conversation or above.")));
}
function orderCard(o, after) {
  const items = JSON.parse(o.items_json);
  return el("div", { class: "order" }, el("div", { class: "row" }, el("b", {}, "#" + o.id), el("span", { class: "pill st-" + o.status }, o.status), el("span", { class: "muted" }, when(o.created_at)), el("b", { style: "margin-left:auto" }, money(o.total))),
    page !== "inbox" ? el("a", { href: "#", onclick: (e) => { e.preventDefault(); sel = o.contact_id; go("inbox"); } }, o.contact_name || "+" + o.contact_phone) : null,
    el("div", { class: "muted" }, items.map((i) => `${i.qty} × ${i.name}`).join(", ")), o.note ? el("div", { class: "muted" }, o.note) : null,
    el("select", { onchange: async (e) => { const r = await send(`orders/${o.id}`, { status: e.target.value }, "PATCH"); r.ok ? after() : alertErr(r); } }, ORDER_ST.map((x) => opt(x, "Status: " + x, o.status))));
}
async function sideOrders(id) {
  const [list, prods] = await Promise.all([api(`orders?contact_id=${id}`), api("products")]).then((r) => r.map((x) => x.body)); const box = $("#corders"); if (!box || sel !== id) return;
  const lines = el("div"); const addLine = () => lines.append(el("div", { class: "row" }, el("select", { name: "product_id" }, prods.map((p) => opt(p.id, `${p.name} · ${money(p.price)}`))), el("input", { name: "qty", type: "number", min: 1, value: 1, style: "width:70px" })));
  const form = el("form", { hidden: true, onsubmit: async (e) => { e.preventDefault(); const ids = [...lines.querySelectorAll("select")].map((s) => s.value), q = [...lines.querySelectorAll("input")].map((s) => s.value);
      const r = await send("orders", { contact_id: id, items: ids.map((p, i) => ({ product_id: Number(p), qty: Number(q[i]) })), note: e.target.note.value, send_summary: e.target.send_summary.checked });
      r.ok ? (toast(`Order #${r.body.id} saved · ${money(r.body.total)}`), openContact(id)) : alertErr(r); } },
    lines, el("button", { type: "button", onclick: addLine }, "+ Item"), el("input", { name: "note", placeholder: "Note (address, delivery time…)" }),
    el("label", { class: "row" }, el("input", { type: "checkbox", name: "send_summary", style: "width:auto" }), "Send order summary to customer"), el("button", { class: "primary" }, "Save order"));
  box.replaceChildren(el("label", {}, "Orders"), ...list.map((o) => orderCard(o, () => sideOrders(id))),
    ...(prods.length ? [el("button", { onclick: () => { if (!lines.children.length) addLine(); form.hidden = !form.hidden; } }, "🛒 New order"), form] : [el("p", { class: "muted" }, "Add products on the Orders page to take orders here.")]));
}
async function orders(status = "") {
  const [list, prods] = await Promise.all([api("orders" + (status ? "?status=" + status : "")), api("products?all=1")]).then((r) => r.map((x) => x.body));
  const sum = (st) => list.filter((o) => !st || o.status === st).reduce((a, o) => a + o.total, 0);
  const admin = me.role === "admin";
  const pf = admin && el("form", { class: "row", style: "flex-wrap:wrap", onsubmit: async (e) => { e.preventDefault(); const r = await send("products", Object.fromEntries(new FormData(e.target))); r.ok ? orders(status) : alertErr(r); } },
    el("input", { name: "name", placeholder: "Product name", required: true, style: "width:180px" }), el("input", { name: "sku", placeholder: "SKU", style: "width:100px" }),
    el("input", { name: "price", type: "number", step: "0.01", min: 0, placeholder: "Price", required: true, style: "width:100px" }), el("input", { name: "description", placeholder: "Description", style: "flex:1;min-width:140px" }), el("button", { class: "primary" }, "Add product"));
  app.replaceChildren(el("h1", {}, "Orders"),
    el("div", { class: "tiles" }, tileEl("🛒", "Orders", list.length), tileEl("💰", "Order value", money(sum())), tileEl("⏳", "Awaiting payment", list.filter((o) => ["new", "confirmed"].includes(o.status)).length), tileEl("📦", "Delivered value", money(sum("delivered")))),
    el("div", { class: "grid2" }, el("div", { class: "card" }, el("div", { class: "row" }, el("h3", {}, "Orders"), el("select", { style: "margin-left:auto;width:160px", onchange: (e) => orders(e.target.value) }, opt("", "All statuses", status), ORDER_ST.map((x) => opt(x, x, status)))),
        list.length ? list.map((o) => orderCard(o, () => orders(status))) : el("div", { class: "empty" }, el("div", { class: "big" }, "🛒"), "No orders yet. Open a conversation and use “New order”.")),
      el("div", { class: "card" }, el("h3", {}, "Catalog"), pf, el("table", {}, el("tr", {}, ["Product", "SKU", "Price", admin ? "" : null].filter((x) => x !== null).map((h) => el("th", {}, h))),
        prods.map((p) => el("tr", { class: p.active ? "" : "muted" }, el("td", {}, p.name, p.description ? el("div", { class: "muted" }, p.description) : null), el("td", {}, p.sku || ""), el("td", {}, money(p.price)),
          admin && el("td", {}, el("button", { onclick: async () => { await send(`products/${p.id}`, { ...p, active: !p.active }, "PUT"); orders(status); } }, p.active ? "Hide" : "Show"))))))));
}
async function search(q = "") {
  const inp = el("input", { placeholder: "Search inside all messages…", value: q, onkeydown: (e) => e.key === "Enter" && search(e.target.value) });
  const [hits, stars] = await Promise.all([q.trim().length > 1 ? api("search?q=" + encodeURIComponent(q)).then((r) => r.body) : [], api("starred").then((r) => r.body)]);
  const mark = (txt) => { if (!q) return txt; const i = (txt || "").toLowerCase().indexOf(q.toLowerCase()); return i < 0 ? txt : [txt.slice(0, i), el("mark", {}, txt.slice(i, i + q.length)), txt.slice(i + q.length)]; };
  const row = (m) => el("div", { class: "conv", onclick: () => { sel = m.contact_id; go("inbox"); } }, avatar(m), el("div", { class: "body" }, el("b", {}, el("span", {}, m.name || "+" + m.phone), el("span", { class: "muted" }, when(m.sent_at))), el("div", { class: "preview" }, m.direction === "out" ? "You: " : "", mark(m.body || `[${m.type}]`))));
  app.replaceChildren(el("h1", {}, "Search"), el("div", { class: "grid2" }, el("div", { class: "card" }, inp, q && el("p", { class: "muted" }, `${hits.length} message${hits.length === 1 ? "" : "s"} found`), hits.map(row)),
    el("div", { class: "card" }, el("h3", {}, "★ Starred messages"), stars.length ? stars.map(row) : el("p", { class: "muted" }, "Star important messages in a conversation to keep them here."))));
  inp.focus();
}
async function audit(user = "", action = "") {
  const qs = new URLSearchParams(Object.entries({ user, action }).filter(([, v]) => v)).toString();
  const rows = (await api("audit?" + qs)).body;
  const actions = [...new Set(rows.map((r) => r.action))].sort();
  app.replaceChildren(el("h1", {}, "Audit log"), el("div", { class: "card" }, el("div", { class: "row" },
      el("select", { onchange: (e) => audit(e.target.value, action) }, opt("", "All users", user), me.users.map((u) => opt(u.email, u.email, user))),
      el("select", { onchange: (e) => audit(user, e.target.value) }, opt("", "All actions", action), [...new Set([...actions, action].filter(Boolean))].map((a) => opt(a, a, action))),
      el("a", { class: "btn", href: "/api/audit?format=csv&" + qs, style: "margin-left:auto" }, "⬇ Export CSV")),
    el("table", {}, el("tr", {}, ["Time", "User", "Action", "Contact", "Detail"].map((h) => el("th", {}, h))),
      rows.map((r) => el("tr", {}, el("td", {}, when(r.created_at)), el("td", {}, r.user_email), el("td", {}, el("span", { class: "pill" }, r.action)),
        el("td", {}, r.contact_id ? el("a", { href: "#", onclick: (e) => { e.preventDefault(); sel = r.contact_id; go("inbox"); } }, r.contact_name || "#" + r.contact_id) : ""), el("td", { class: "muted" }, (r.detail || "").slice(0, 120)))))));
}

// ---------- Job post waiting list (admin) ----------
const JOB_TABS = [["pending", "Waiting"], ["needs_details", "Asked for details"], ["approved", "Approved"], ["rejected", "Rejected"]];
const JOB_FIELDS = [["title", "Job title"], ["company", "Company"], ["location", "Location"], ["salary", "Salary"], ["email", "Apply by email"], ["apply_phone", "Apply by phone"]];
async function jobs(status = "pending") {
  const [{ body: d }, { body: st }] = await Promise.all([api("jobs?status=" + status), api("settings")]);
  const sel_ = new Set(d.intake_numbers);
  const setup = el("details", { class: "card", open: !d.intake_numbers.length }, el("summary", {}, el("b", {}, "⚙️ Intake number setup"), " ", d.intake_numbers.length ? el("span", { class: "muted" }, "Active on: " + d.intake_numbers.map((n) => me.numbers.find((x) => x.id === n)?.label || n).join(", ")) : el("span", { class: "late" }, "Not set up yet")),
    el("form", { onsubmit: async (e) => { e.preventDefault(); const f = new FormData(e.target); const ids = [...f.getAll("num"), ...String(f.get("other") || "").split(",").map((x) => x.trim()).filter(Boolean)];
        const r = await send("settings", { job_intake_numbers: [...new Set(ids)].join(","), job_ack_message: f.get("ack") }, "PUT"); r.ok ? (toast("Saved"), jobs(status)) : alertErr(r); } },
      el("p", { class: "muted" }, "Every message sent to these WhatsApp numbers is saved here as a job post waiting for review, not as a normal chat. Use a separate number just for job posts. The number must also be listed in ALLOWED_PHONE_NUMBER_IDS."),
      me.numbers.map((n) => el("label", { class: "row" }, el("input", { type: "checkbox", name: "num", value: n.id, checked: sel_.has(n.id), style: "width:auto" }), `${n.label} (${n.id})`)),
      el("label", {}, "Other phone number IDs (comma separated)", el("input", { name: "other", value: d.intake_numbers.filter((n) => !me.numbers.some((x) => x.id === n)).join(","), placeholder: "Meta phone number ID of your job intake number" })),
      el("label", {}, "Automatic thank-you reply (optional, leave blank for none)", el("textarea", { name: "ack", placeholder: "Thanks! Your job post was received and will be reviewed shortly." }, st.job_ack_message || "")),
      el("button", { class: "primary" }, "Save")));
  const card = (j) => {
    const save = (k) => async (e) => { const r = await send(`jobs/${j.id}`, { [k]: e.target.value }, "PATCH"); r.ok ? toast("Saved") : alertErr(r); };
    const act = async (a, note) => { const r = await send(`jobs/${j.id}/${a}`, { note }); r.ok ? (toast(a === "approve" ? "Approved" : a === "reject" ? "Rejected" : "Request sent" + (r.body.sent?.status === "simulated" ? " (simulated)" : "")), jobs(status)) : alertErr(r); };
    return el("div", { class: "card job" }, el("div", { class: "row" }, avatar({ name: j.contact_name, phone: j.contact_phone }), el("div", {}, el("b", {}, j.contact_name || "+" + j.contact_phone),
        el("div", { class: "muted" }, j.contact_phone ? "+" + j.contact_phone : "", " · received ", when(j.created_at), j.reviewed_by ? ` · ${j.status} by ${j.reviewed_by.split("@")[0]}` : "")),
        el("span", { class: "pill st-" + ({ pending: "new", needs_details: "shipped", approved: "delivered", rejected: "cancelled" })[j.status], style: "margin-left:auto" }, JOB_TABS.find((t) => t[0] === j.status)[1]),
        el("a", { href: "#", onclick: (e) => { e.preventDefault(); sel = j.contact_id; go("inbox"); } }, "Open chat")),
      el("div", { class: "grid2" }, el("div", {}, el("label", {}, "Message"), el("div", { class: "rawjob" }, j.raw_text),
          j.attachments.map((m) => /^image\//.test(m.media_mime) ? el("a", { href: `/api/messages/${m.id}/media`, target: "_blank" }, el("img", { class: "att", src: `/api/messages/${m.id}/media`, alt: "attachment" })) : el("a", { href: `/api/messages/${m.id}/media`, target: "_blank" }, "📎 " + (m.media_filename || m.media_mime))),
          j.review_note ? el("p", { class: "muted" }, "Note: " + j.review_note) : null),
        el("div", {}, JOB_FIELDS.map(([k, label]) => el("label", {}, label, el("input", { value: j[k] ?? "", placeholder: k === "title" ? "Required to approve" : "", onchange: save(k) }))))),
      el("div", { class: "row" }, j.status !== "approved" && el("button", { class: "primary", onclick: () => act("approve") }, "✓ Approve"),
        j.status !== "rejected" && el("button", { class: "danger", onclick: () => act("reject", prompt("Reason (optional, internal)") ?? "") }, "✕ Reject"),
        j.status !== "approved" && el("button", { onclick: () => { const n = prompt("Message to the sender (sent on WhatsApp):", "Thanks for your job post. Please also send: company name, location, salary and how to apply."); if (n) act("request-details", n); } }, "❓ Ask for details")));
  };
  app.replaceChildren(el("h1", {}, "Job waiting list"), setup,
    el("div", { class: "tabs row" }, JOB_TABS.map(([k, label]) => el("button", { class: k === status ? "primary" : "", onclick: () => jobs(k) }, `${label} (${d.counts[k] || 0})`))),
    ...(d.items.length ? d.items.map(card) : [el("div", { class: "card empty" }, el("div", { class: "big" }, "📥"), status === "pending" ? "No job posts waiting. Posts sent to your intake number appear here." : "Nothing here.")]));
}
