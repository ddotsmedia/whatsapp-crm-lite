"use strict";
// Multiple workspaces: each has its own chats, contacts, team, numbers and settings. Switch here; admins of the main workspace create them.
PAGES.splice(PAGES.findIndex((p) => p[0] === "settings"), 0, ["workspaces", "🏢", "Workspaces"]);
async function workspaces() {
  const d = (await api("workspaces")).body || { items: [] };
  const sw = async (slug) => { const r = await send(`workspaces/${slug || "main"}/switch`); r.ok ? location.assign("/admin/") : alertErr(r); };
  app.replaceChildren(el("h1", {}, "Workspaces"),
    el("p", { class: "muted" }, "Each workspace is a separate CRM with its own chats, contacts, team, WhatsApp numbers and settings. Add people to a workspace from its own team settings, using the same email. Public links for a workspace start with /w/<short name>/."),
    d.can_create ? el("form", { class: "card row", onsubmit: async (e) => { e.preventDefault(); const r = await send("workspaces", Object.fromEntries(new FormData(e.target))); r.ok ? (toast("Workspace created"), workspaces()) : alertErr(r); } },
      el("input", { name: "name", placeholder: "Workspace name, e.g. Dubai branch", required: true }), el("input", { name: "slug", placeholder: "Short name (optional)" }), el("button", { class: "primary" }, "Create workspace")) : null,
    el("table", {}, el("tr", {}, ["Workspace", "Short name", "Your role", ""].map((h) => el("th", {}, h))),
      d.items.map((w) => el("tr", {}, el("td", {}, w.name, !w.active ? el("span", { class: "muted" }, " (archived)") : ""), el("td", {}, w.slug || "main"), el("td", {}, w.role || el("span", { class: "muted" }, "not a member")),
        el("td", {}, w.slug === d.current ? el("b", {}, "Current") : w.role && w.active ? el("button", { class: "primary", onclick: () => sw(w.slug) }, "Switch") : null, " ",
          d.can_create && w.slug ? el("button", { onclick: async () => { const r = await send(`workspaces/${w.slug}`, { active: !w.active }, "PATCH"); r.ok ? workspaces() : alertErr(r); } }, w.active ? "Archive" : "Restore") : null)))));
}
if (window.CRM_WORKSPACE) document.title = `${window.CRM_WORKSPACE} · ${document.title}`;
