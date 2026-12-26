"use strict";
// My work page, macros, @mentions in notes, and required details before closing.
PAGES.splice(1, 0, ["mywork", "📋", "My work"]);
PAGES.splice(PAGES.findIndex((p) => p[0] === "settings"), 0, ["macros", "⚡", "Macros"], ["required", "☑️", "Required details", true]);
const whoIs = (c) => c.name || (c.phone ? "+" + c.phone : c.username ? "@" + c.username : "Contact");
const openChat = (id) => { sel = id; go("inbox"); };

async function mywork() {
  const w = (await api("my-work")).body;
  window.mentionCount = w.mentions.length; renderNav();
  const row = (c, text, extra) => el("div", { class: "row", style: "padding:6px 0;border-bottom:1px solid var(--line)" }, el("span", { style: "flex:1;min-width:0" }, c.contact_id ? el("b", {}, whoIs(c), " ") : null, text), extra, c.contact_id ? el("button", { onclick: () => openChat(c.contact_id) }, "Open") : null);
  const card = (title, rows) => rows.length ? el("div", { class: "card" }, el("h3", {}, `${title} (${rows.length})`), rows) : null;
  const cards = [
    card("💬 Mentions", w.mentions.map((m) => row(m, `${m.by_email.split("@")[0]}: ${m.body.slice(0, 200)}`, el("button", { onclick: async () => { await send("mentions/read", { id: m.id }); mywork(); } }, "Done")))),
    card("⏳ Customers waiting for your reply", w.chats.map((c) => row(c, el("span", { class: "muted" }, "since " + when(c.last_inbound_at))))),
    card("✅ Tasks due", w.tasks.map((t) => row(t, el("span", {}, t.title, t.due_at ? el("span", { class: t.overdue ? "err" : "muted" }, ` · ${t.overdue ? "overdue, " : ""}${when(t.due_at)}`) : ""), el("button", { onclick: async () => { await send(`tasks/${t.id}`, { done: true }, "PATCH"); mywork(); } }, "Done")))),
    card("📅 Appointments in the next 24 hours", w.appointments.map((a) => row(a, `${a.title} · ${when(a.starts_at)}`))),
    card("📞 Missed calls", w.calls.map((c) => row(c, el("span", { class: "muted" }, when(c.created_at))))),
    card("🔔 Follow-ups due", w.follow_ups.map((c) => row(c, el("span", { class: "muted" }, c.follow_up_at))))].filter(Boolean);
  app.replaceChildren(el("h1", {}, "My work"),
    ...w.allowance_warnings.map((n) => el("div", { class: "card err" }, `${n.label || n.id} has used ${n.used} of ${n.free} free WhatsApp replies this month.${n.used >= n.free ? " Replies are now charged." : ""}`)),
    w.unassigned_waiting ? el("div", { class: "card row" }, el("span", { style: "flex:1" }, `${w.unassigned_waiting} waiting chat${w.unassigned_waiting > 1 ? "s have" : " has"} no owner.`), el("button", { onclick: () => { filters = { ...defaults, assigned: "none" }; go("inbox"); } }, "Show")) : "",
    ...(cards.length ? cards : [el("div", { class: "empty" }, el("div", { class: "big" }, "🎉"), "Nothing needs you right now.")]));
}

// ---------- Macros ----------
const MACRO_ACTIONS = { send_text: "Send message", send_template: "Send template", tag: "Add tag", stage: "Set stage", assign: "Assign to", note: "Add note", task: "Create task (due tomorrow)", snooze: "Snooze (hours)", close: "Close chat" };
let macroList = [];
const loadMacros = async () => (macroList = (await api("macros")).body || []);
/** Dropdown that runs a macro on the contacts returned by ids(). */
window.macroPicker = (ids, after) => macroList.length ? el("select", { style: "width:auto", title: "Run a macro", onchange: async (e) => {
  const id = e.target.value, list = ids(); e.target.value = ""; if (!id) return;
  if (list.length > 1 && !confirm(`Run "${macroList.find((m) => m.id == id).name}" on ${list.length} contacts?`)) return;
  const r = await send(`macros/${id}/run`, { contact_ids: list });
  if (!r.ok) alertErr(r); else r.body.errors.length ? toast(`Done for ${r.body.done}. ${r.body.errors.length} failed: ${r.body.errors[0].error}`, true) : toast("Macro done");
  await loadMe(); after(); } }, opt("", "⚡ Macro…"), macroList.map((m) => opt(m.id, m.name))) : null;
async function macros(edit) {
  const isAdmin = me.role === "admin"; await loadMacros();
  const rows = el("div"), name = el("input", { placeholder: "Macro name, e.g. Close as resolved", value: edit?.name || "" });
  const value = (type, v = "") => {
    const pick = (o) => el("select", { class: "mv" }, o.map(([a, b]) => opt(a, b, v)));
    if (type === "stage") return pick(me.stages.map((s) => [s, s]));
    if (type === "assign") return pick([["me", "Whoever runs it"], ...me.users.filter((u) => !u.disabled).map((u) => [u.id, u.email])]);
    if (type === "send_template") return pick(me.templates.map((t) => [t.id, `${t.name} ({{1}} = customer name)`]));
    if (type === "snooze") return el("input", { class: "mv", type: "number", min: 1, max: 720, value: v || 3 });
    return el(type === "send_text" ? "textarea" : "input", { class: "mv", value: v, placeholder: { send_text: "Hi {{name}}, …", tag: "Tag", note: "Note, can include @name", task: "What to do", close: "Closing category (optional)" }[type] || "" }, type === "send_text" ? v : null);
  };
  const add = (a = { type: "send_text" }) => {
    const box = el("span", { style: "flex:1" }, value(a.type, a.value));
    const r = el("div", { class: "row mrow", style: "margin:6px 0" }, el("select", { class: "mt", style: "width:auto", onchange: (e) => box.replaceChildren(value(e.target.value)) }, Object.entries(MACRO_ACTIONS).map(([k, l]) => opt(k, l, a.type))), box, el("button", { type: "button", onclick: () => r.remove() }, "×"));
    rows.append(r);
  };
  (edit?.actions || [undefined]).forEach((a) => add(a));
  const save = async () => { const actions = [...rows.querySelectorAll(".mrow")].map((r) => ({ type: r.querySelector(".mt").value, value: r.querySelector(".mv").value }));
    const r = await send(edit ? `macros/${edit.id}` : "macros", { name: name.value, actions }, edit ? "PUT" : "POST"); r.ok ? (toast("Saved"), macros()) : alertErr(r); };
  app.replaceChildren(el("h1", {}, "Macros"), el("p", { class: "muted" }, "One click runs all the actions in order. Use them from a chat, or from Contacts for several people at once."),
    el("div", { class: "card" }, macroList.length ? el("table", {}, macroList.map((m) => el("tr", {}, el("td", {}, el("b", {}, m.name)), el("td", { class: "muted" }, m.actions.map((a) => MACRO_ACTIONS[a.type]).join(" → ")), el("td", {}, `${m.runs} runs`),
      isAdmin ? el("td", {}, el("button", { onclick: () => macros(m) }, "Edit"), " ", el("button", { class: "danger", onclick: async () => { if (confirm(`Delete "${m.name}"?`)) { await api(`macros/${m.id}`, { method: "DELETE" }); macros(); } } }, "Delete")) : null))) : el("p", { class: "muted" }, "No macros yet.")),
    isAdmin ? el("div", { class: "card" }, el("h3", {}, edit ? "Edit macro" : "New macro"), name, rows, el("div", { class: "row" }, el("button", { onclick: () => add() }, "+ Action"), el("button", { class: "primary", onclick: save }, "Save"), edit ? el("button", { onclick: () => macros() }, "Cancel") : null)) : "");
}

// ---------- Required details ----------
async function required() {
  const d = (await api("required-fields")).body;
  const group = (kind, title, help) => el("div", { class: "card" }, el("h3", {}, title), el("p", { class: "muted" }, help),
    d[kind + "_options"].map((o) => el("label", { class: "row" }, el("input", { type: "checkbox", style: "width:auto", "data-kind": kind, value: o.key, checked: d[kind].includes(o.key) }), o.label)));
  const get = (kind) => [...document.querySelectorAll(`[data-kind=${kind}]`)].filter((x) => x.checked).map((x) => x.value);
  app.replaceChildren(el("h1", {}, "Required details"), el("p", { class: "muted" }, "Your team must fill these in before closing. Chats closed by automations are not blocked."),
    group("chat", "Before closing a chat", "If you tick Closing category, chats are closed with the Close button in the contact panel instead of Mark done."),
    group("deal", "Before marking a deal won or lost", "Name, email and company come from the deal's contact."),
    el("button", { class: "primary", onclick: async () => { const r = await send("required-fields", { chat: get("chat"), deal: get("deal") }, "PUT"); r.ok ? toast("Saved") : alertErr(r); } }, "Save"));
}

// ---------- Chat: macro and mention pickers next to the note button ----------
const baseComposer = composer;
composer = function (id, d) {
  const box = baseComposer(id, d), note = box.querySelector("textarea") || box.querySelector("#noteonly");
  const mates = me.users.filter((u) => !u.disabled && u.id !== me.id);
  const at = note && mates.length ? el("select", { style: "width:auto", title: "Mention a colleague, then press Add note", onchange: (e) => { if (e.target.value) note.value += `${note.value && !/\s$/.test(note.value) ? " " : ""}@${e.target.value} `; e.target.value = ""; note.focus(); } },
    opt("", "@ Mention in note…"), mates.map((u) => { const n = u.email.split("@")[0]; return opt(mates.filter((x) => x.email.split("@")[0] === n).length > 1 ? u.email : n, u.email); })) : null;
  box.append(el("div", { class: "row" }, macroPicker(() => [id], () => { openContact(id); loadList(); }), at));
  return box;
};
const baseStart = start;
start = async function () { await baseStart(); if (me) await loadMacros(); };
if (me) loadMacros(); // sign-in finished before this file loaded
