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
  app.replaceChildren(el("h1", {}, "Account & access"), pw, el("div", { class: "card", id: "twofa" }), temp);
  twoFactor();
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
/** Two-factor login: scan a QR code, confirm with a code, save the recovery codes. */
async function twoFactor() {
  const st = (await api("account/2fa")).body, box = $("#twofa"); if (!box) return;
  const code = (label, fn) => el("form", { class: "row", onsubmit: async (e) => { e.preventDefault(); const r = await send(`account/2fa/${fn}`, { code: new FormData(e.target).get("code") }); r.ok ? done(fn, r.body) : alertErr(r); } },
    el("input", { name: "code", placeholder: "6-digit code", required: true, autocomplete: "one-time-code", maxlength: 12, style: "width:160px" }), el("button", { class: "primary" }, label));
  const done = (fn, b) => {
    if (fn === "disable") { toast("Two-factor login is off"); return twoFactor(); }
    box.replaceChildren(el("h3", {}, "✅ Two-factor login is on"), el("p", {}, "Save these recovery codes now. They are shown only once, and each works once if you lose your phone."),
      el("pre", {}, b.recovery_codes.join("\n")), el("button", { onclick: () => navigator.clipboard?.writeText(b.recovery_codes.join("\n")).then(() => toast("Copied")) }, "Copy codes"), " ", el("button", { class: "primary", onclick: twoFactor }, "I saved them"));
  };
  if (st.enabled) return box.replaceChildren(el("h3", {}, "Two-factor login: on"), el("p", { class: "muted" }, `${st.recovery_left} recovery codes left. To turn it off, enter a current code from your app or a recovery code.`), code("Turn off", "disable"));
  box.replaceChildren(el("h3", {}, "Two-factor login: off"), el("p", { class: "muted" }, "Adds a code from your phone to every sign-in, so a stolen password isn't enough. Works with Google Authenticator, Microsoft Authenticator and similar apps."),
    el("button", { class: "primary", onclick: async () => { const r = await send("account/2fa/setup"); if (!r.ok) return alertErr(r);
      box.replaceChildren(el("h3", {}, "Set up two-factor login"), el("p", {}, "1. Scan this with your authenticator app."), el("img", { src: r.body.qr, alt: "QR code for your authenticator app", width: 200, height: 200 }),
        el("p", { class: "muted" }, "Can't scan? Type this key: ", el("code", {}, r.body.secret.match(/.{4}/g).join(" "))), el("p", {}, "2. Enter the code it shows."), code("Turn on", "enable")); } }, "Set up"));
}
