"use strict";
const $ = (s, r = document) => r.querySelector(s);
const app = $("#app");
let me = null, sel = null, filters = { assigned: "", stage: "", tag: "", unread: "", q: "" };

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
  $("#nav").replaceChildren(`${me.email} (${me.role === "admin" ? "admin" : "agent"})`,
    el("button", { onclick: inbox }, "Inbox"), me.role === "admin" && el("button", { onclick: settings }, "Settings"),
    el("button", { onclick: async () => { await send("logout"); showLogin(); } }, "Sign out"));
  inbox();
}

// ---------- Inbox ----------
async function inbox() {
  const f = el("form", { class: "filters", oninput: (e) => { filters[e.target.name] = e.target.type === "checkbox" ? (e.target.checked ? "1" : "") : e.target.value; e.target.name === "q" ? debounce(loadList) : loadList(); }, onsubmit: (e) => e.preventDefault() },
    el("input", { name: "q", placeholder: "Search name, phone, company, email", value: filters.q }),
    el("select", { name: "assigned" }, opt("", "Anyone", filters.assigned), opt("me", "Assigned to me", filters.assigned), opt("none", "Unassigned", filters.assigned), me.users.map((u) => opt(u.id, u.email, filters.assigned))),
    el("select", { name: "stage" }, opt("", "All stages", filters.stage), me.stages.map((s) => opt(s, s, filters.stage))),
    el("select", { name: "tag" }, opt("", "All tags", filters.tag), me.tags.map((t) => opt(t.id, t.name, filters.tag))),
    el("label", {}, el("input", { type: "checkbox", name: "unread", checked: filters.unread === "1" }), "Unread only"),
    el("input", { type: "date", name: "from", title: "Last message from" }), el("input", { type: "date", name: "to", title: "Last message to" }));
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
    el("div", { class: "preview" }, c.preview || ""),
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
  const msgs = el("div", { class: "msgs" }, d.messages.map((m) => el("div", { class: "bubble " + m.direction },
    m.has_media ? (/^image\//.test(m.media_mime) ? el("img", { class: "att", src: `/api/messages/${m.id}/media`, alt: "image" }) : el("a", { href: `/api/messages/${m.id}/media`, target: "_blank", rel: "noopener" }, "📎 " + (m.media_filename || m.media_mime))) : null,
    m.body ? el("div", {}, m.body) : !m.has_media ? el("em", { class: "muted" }, `[${m.type}]`) : null,
    el("small", {}, when(m.sent_at), m.status ? " · " + m.status : ""))));
  $("#thread").replaceChildren(el("div", { class: "pad", style: "background:#fff;border-bottom:1px solid #ddd" }, el("b", {}, c.name || c.phone || "@" + c.username), el("span", { class: "muted" }, " ", c.phone || "phone hidden", c.username ? " · @" + c.username : "")),
    msgs, el("div", { class: "pad muted", style: "background:#fff" }, "Replying from the inbox arrives in phase 2."));
  msgs.scrollTop = msgs.scrollHeight;

  const save = async (data) => { const r = await send(`contacts/${id}`, data, "PATCH"); if (!r.ok) alertErr(r); else openContact(id); };
  const field = (k, label, tag = "input") => el("label", {}, label, el(tag, { name: k, value: c[k] ?? "", onchange: (e) => save({ [k]: e.target.value }) }, tag === "textarea" ? c[k] ?? "" : null));
  const tagInput = el("input", { placeholder: "Add tag + Enter", list: "taglist", onkeydown: async (e) => { if (e.key === "Enter" && e.target.value.trim()) { await send(`contacts/${id}/tags`, { name: e.target.value }); await loadMe(); openContact(id); loadList(); } } });
  $("#side").replaceChildren(
    el("label", {}, "Stage", el("select", { onchange: (e) => save({ stage: e.target.value }) }, me.stages.map((s) => opt(s, s, c.stage)))),
    el("label", {}, "Assigned to", el("select", { onchange: (e) => save({ assigned_to: e.target.value }) }, opt("", "Unassigned", c.assigned_to), me.users.filter((u) => !u.disabled).map((u) => opt(u.id, u.email, c.assigned_to)))),
    el("label", {}, "Tags"), el("div", {}, d.tag_ids.map((tid) => me.tags.find((t) => t.id === tid)).filter(Boolean).map((t) => tagEl(t, async () => { await api(`contacts/${id}/tags/${t.id}`, { method: "DELETE" }); openContact(id); loadList(); }))),
    tagInput, el("datalist", { id: "taglist" }, me.tags.map((t) => el("option", { value: t.name }))),
    field("name", "Name"), field("company", "Company"), field("email", "Email"), field("notes", "Private notes", "textarea"),
    me.role === "admin" && el("p", {}, el("button", { class: c.blocked ? "" : "danger", onclick: () => save({ blocked: !c.blocked }) }, c.blocked ? "Unblock contact" : "Block contact")),
    el("p", { class: "muted" }, "First contact ", when(c.created_at)),
    el("details", {}, el("summary", {}, "Activity"), d.activity.map((a) => el("p", { class: "muted" }, `${when(a.created_at)} · ${a.user_email} · ${a.action} ${a.detail ?? ""}`))));
  loadList();
}
const alertErr = (r) => alert(r.body.error || "Failed");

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
  app.replaceChildren(el("div", { class: "card" }, el("h3", {}, "Users"), users, el("p", {}), f),
    el("div", { class: "card" }, el("h3", {}, "Tags"), tags.length ? tags : el("p", { class: "muted" }, "Tags are created from a conversation."), el("p", { class: "muted" }, "Pipeline stages: " + me.stages.join(" → ") + " (set STAGES in wrangler.toml)")));
}

api("me").then((r) => (r.ok ? start() : showLogin())).catch(() => {});
