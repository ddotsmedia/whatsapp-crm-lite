"use strict";
// Multiple WhatsApp numbers: add, label, give a number its own token, turn numbers off. The inbox shows a number filter once there are two or more.
PAGES.splice(PAGES.findIndex((p) => p[0] === "settings"), 0, ["waNumbers", "📱", "WhatsApp numbers", true]);
async function waNumbers() {
  const rows = (await api("numbers")).body || [];
  const save = async (id, b) => { const r = await send(`numbers/${encodeURIComponent(id)}`, b, "PATCH"); r.ok ? (toast("Saved"), refreshMe()) : alertErr(r); };
  const refreshMe = async () => { me = (await api("me")).body || me; waNumbers(); };
  const add = el("form", { class: "card row", onsubmit: async (e) => { e.preventDefault(); const r = await send("numbers", Object.fromEntries(new FormData(e.target))); r.ok ? (toast("Number added"), refreshMe()) : alertErr(r); } },
    el("input", { name: "phone_number_id", placeholder: "Phone number ID (from Meta)", required: true }), el("input", { name: "label", placeholder: "Label, e.g. Sales" }),
    el("input", { name: "display_phone", placeholder: "Phone, e.g. 9715XXXXXXXX" }), el("input", { name: "waba_id", placeholder: "WABA ID (optional)" }),
    el("input", { name: "access_token", type: "password", placeholder: "Access token (optional)", autocomplete: "off" }), el("button", { class: "primary" }, "Add number"));
  app.replaceChildren(el("h1", {}, "WhatsApp numbers"),
    el("p", { class: "muted" }, "Every active number receives chats into the same inbox. Point each number's webhook in Meta to this app. A number without its own token uses WHATSAPP_ACCESS_TOKEN. Numbers from config can be labelled but not removed here."),
    add,
    el("table", {}, el("tr", {}, ["Label", "Phone number ID", "Chats", "Open", "Last message", "Token", "Status", ""].map((h) => el("th", {}, h))),
      rows.map((n) => el("tr", {},
        el("td", {}, el("input", { value: n.label, style: "width:140px", onchange: (e) => save(n.id, { label: e.target.value }) })),
        el("td", {}, n.id, n.source === "config" ? el("span", { class: "muted" }, " (config)") : ""),
        el("td", {}, String(n.contacts || 0)), el("td", {}, String(n.open || 0)), el("td", {}, (n.last_message_at || "").slice(0, 16)),
        el("td", {}, n.has_token ? "Own token " : "Default ", el("button", { onclick: () => { const t = prompt("New access token for this number (leave empty to use the default):", ""); t !== null && save(n.id, { access_token: t }); } }, "Change")),
        el("td", {}, n.active ? "Active" : el("span", { class: "muted" }, "Off")),
        el("td", {}, el("button", { onclick: () => { filters = { ...defaults, number: n.id }; go("inbox"); } }, "Open chats"), " ",
          n.source === "app" ? el("button", { onclick: () => save(n.id, { active: !n.active }) }, n.active ? "Turn off" : "Turn on") : null)))));
}
