"use strict";
// My account (change your password) and, for admins, temporary logins.
PAGES.splice(PAGES.findIndex((p) => p[0] === "settings"), 0, ["myAccount", "🔐", "Account & access"]);
async function myAccount() {
  const isAdmin = me.role === "admin", temps = isAdmin ? (await api("temp-logins")).body || [] : [];
  const pw = el("form", { class: "card", onsubmit: async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
      if (f.password !== f.confirm) return alert("The new passwords don't match");
      const r = await send("account/password", { current: f.current, password: f.password }); r.ok ? (toast("Password changed. Other devices were signed out."), e.target.reset()) : alertErr(r); } },
    el("h3", {}, "Change my password"), el("p", { class: "muted" }, `Signed in as ${me.email}`),
    el("div", { class: "row" }, el("input", { name: "current", type: "password", placeholder: "Current password", required: true, autocomplete: "current-password" }),
      el("input", { name: "password", type: "password", placeholder: "New password (12+ characters)", minlength: 12, required: true, autocomplete: "new-password" }),
      el("input", { name: "confirm", type: "password", placeholder: "Repeat new password", minlength: 12, required: true, autocomplete: "new-password" }), el("button", { class: "primary" }, "Change password")));
  const linkBox = el("div");
  const temp = isAdmin ? el("div", { class: "card" }, el("h3", {}, "Temporary logins"),
    el("p", { class: "muted" }, "Give someone short-term access without sharing your password. The link works once, on one device, and access ends at the expiry time or when you revoke it. Admins can reset other users' passwords under Settings › Users."),
    el("form", { class: "row", onsubmit: async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); const r = await send("temp-logins", f);
        if (!r.ok) return alertErr(r);
        linkBox.replaceChildren(el("div", { class: "card", style: "border:2px solid var(--brand)" }, el("b", {}, "Copy this link now (shown only once):"), el("input", { value: r.body.url, readonly: true, style: "width:100%", onclick: (ev) => ev.target.select() }),
          el("button", { onclick: () => navigator.clipboard?.writeText(r.body.url).then(() => toast("Copied")) }, "Copy"), el("span", { class: "muted" }, ` Expires ${r.body.expires_at} UTC`)));
        myAccountList(); } },
      el("input", { name: "label", placeholder: "Who is it for? (e.g. Support contractor)" }),
      el("select", { name: "role" }, opt("reviewer", "Agent"), opt("admin", "Admin")),
      el("select", { name: "hours" }, [[1, "1 hour"], [4, "4 hours"], [24, "1 day"], [72, "3 days"], [168, "7 days"]].map(([v, l]) => opt(String(v), l, "24"))),
      el("button", { class: "primary" }, "Create temporary login")),
    linkBox, el("div", { id: "tempList" })) : null;
  app.replaceChildren(el("h1", {}, "Account & access"), pw, temp);
  if (isAdmin) myAccountList(temps);
}
async function myAccountList(rows) {
  rows = rows || (await api("temp-logins")).body || [];
  const box = $("#tempList"); if (!box) return;
  box.replaceChildren(rows.length ? el("table", {}, el("tr", {}, ["For", "Role", "Created by", "Created", "Expires (UTC)", "Status", "Used", ""].map((h) => el("th", {}, h))),
    rows.map((t) => el("tr", {}, el("td", {}, t.label || t.email), el("td", {}, t.role === "admin" ? "Admin" : "Agent"), el("td", {}, t.created_by), el("td", {}, (t.created_at || "").slice(0, 16)),
      el("td", {}, (t.expires_at || "").slice(0, 16)), el("td", {}, t.status), el("td", {}, t.used_at ? `${t.used_at.slice(0, 16)}${t.used_ip ? " · " + t.used_ip : ""}` : "—"),
      el("td", {}, ["unused", "in use"].includes(t.status) ? el("button", { class: "danger", onclick: async () => { const r = await send(`temp-logins/${t.id}`, null, "DELETE"); r.ok ? (toast("Revoked"), myAccountList()) : alertErr(r); } }, "Revoke") : null))))
    : el("p", { class: "muted" }, "No temporary logins yet."));
}
