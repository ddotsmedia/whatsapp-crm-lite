"use strict";
const $ = (s, r = document) => r.querySelector(s);
const app = $("#app");
let me = null, status = "pending";

async function api(path, opts = {}) {
  const r = await fetch("/api/" + path, { ...opts, headers: { "content-type": "application/json" }, credentials: "same-origin" });
  const body = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "login") { showLogin(); throw new Error("Signed out"); }
  return { ok: r.ok, status: r.status, body };
}
const post = (p, data, method = "POST") => api(p, { method, body: JSON.stringify(data) });

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k.startsWith("on") ? e.addEventListener(k.slice(2), v) : v != null && e.setAttribute(k, v);
  for (const k of kids.flat()) if (k != null) e.append(k instanceof Node ? k : String(k));
  return e;
}
const pills = (json, cls) => { try { return JSON.parse(json || "[]").map((x) => el("span", { class: "pill " + cls }, x.replace(/_/g, " "))); } catch { return []; } };

function showLogin() {
  me = null; $("#who").textContent = "";
  app.replaceChildren($("#login-tpl").content.cloneNode(true));
  $("#login").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const r = await post("login", { email: f.get("email"), password: f.get("password") });
    r.ok ? start() : ($(".err").textContent = "Sign-in failed");
  };
}

async function start() {
  me = (await api("me")).body;
  $("#who").replaceChildren(`${me.email} (${me.role})`, el("button", { onclick: async () => { await post("logout", {}); showLogin(); } }, "Sign out"));
  list();
}

async function list(before) {
  const { body } = await api(`submissions?status=${status}` + (before ? `&before_id=${before}` : ""));
  const counts = Object.fromEntries((body.counts || []).map((c) => [c.status, c.n]));
  const tabs = ["pending", "needs_details", "publish_failed", "published", "rejected", "duplicate", "approved", "publishing"]
    .map((s) => el("button", { class: s === status ? "on" : "", onclick: () => { status = s; list(); } }, `${s.replace(/_/g, " ")} (${counts[s] || 0})`));
  const rows = body.items.map((i) => el("tr", { class: "row", onclick: () => detail(i.id) },
    el("td", {}, "#" + i.id), el("td", {}, new Date(i.created_at + "Z").toLocaleString()),
    el("td", {}, i.sender_name || "Unknown", " ", el("span", { class: "pill" + (i.sender_status === "blocked" ? " warn" : "") }, i.sender_status)),
    el("td", {}, i.title || el("em", { class: "muted" }, "no title")), el("td", {}, i.location || ""),
    el("td", {}, i.has_attachment ? "📎 " : "", pills(i.flags, "warn"), pills(i.missing_fields, ""))));
  const last = body.items.at(-1);
  app.replaceChildren(el("div", { class: "tabs" }, tabs),
    el("table", {}, el("tr", {}, ["ID", "Received", "Sender", "Possible title", "Location", "Flags / missing"].map((h) => el("th", {}, h))), rows),
    body.items.length === 50 ? el("button", { onclick: () => list(last.id) }, "Older") : null,
    body.items.length ? null : el("p", { class: "muted" }, "Nothing here."));
}

const FIELDS = [["title", "Job title"], ["company_name", "Company"], ["location", "Location"], ["category", "Category"], ["job_type", "Job type"],
  ["experience", "Experience"], ["salary_min", "Salary min"], ["salary_max", "Salary max"], ["salary_currency", "Currency"], ["closing_date", "Closing date"],
  ["public_contact_email", "Public application email"], ["public_contact_phone", "Public application phone"], ["application_url", "Application link"]];

async function detail(id) {
  const { body: d } = await api(`submissions/${id}`);
  const s = d.submission, m = d.message || {}, emp = d.employer || {};
  const editable = ["pending", "needs_details"].includes(s.status);
  const msg = el("p", { class: "err" });
  const form = el("form", {},
    el("div", { class: "row2" }, FIELDS.map(([k, label]) => el("label", {}, label, el("input", { name: k, value: s[k] ?? "", ...(editable ? {} : { disabled: "" }) })))),
    el("label", {}, "Description (public)", el("textarea", { name: "description", ...(editable ? {} : { disabled: "" }) }, s.description ?? "")),
    el("label", {}, "Publish to", el("select", { name: "target", ...(editable ? {} : { disabled: "" }) },
      me.targets.map((t) => el("option", { value: t, ...((s.target || me.default_target) === t ? { selected: "" } : {}) }, t)))),
    el("label", {}, "Admin notes / reason (private)", el("input", { name: "admin_notes", value: s.admin_notes ?? "" })));
  const data = () => Object.fromEntries(new FormData(form));
  const act = async (action, needReason) => {
    const reason = data().admin_notes;
    if (needReason && !reason) return (msg.textContent = "Enter a reason in Admin notes first.");
    if (editable) { const r = await post(`submissions/${id}`, data(), "PATCH"); if (!r.ok) return (msg.textContent = r.body.error); }
    const r = await post(`submissions/${id}/action`, { action, reason });
    if (!r.ok || r.body.ok === false) msg.textContent = r.body.missing ? "Missing: " + r.body.missing.join(", ") : r.body.error || "Failed";
    else detail(r.body.id || id);
  };
  const btn = (label, fn, cls) => el("button", { type: "button", class: cls, onclick: fn }, label);
  const actions = editable ? [
    btn("Save draft", async () => { const r = await post(`submissions/${id}`, data(), "PATCH"); msg.textContent = r.ok ? "Saved." : r.body.error; }),
    btn("Approve & publish", () => act("approve"), "primary"), btn("Needs details", () => act("needs_details")),
    btn("Duplicate", () => act("duplicate", true)), btn("Reject", () => act("reject", true), "danger"),
    btn("Split another vacancy from this message", () => act("split"))]
    : s.status === "publish_failed" || s.status === "approved" ? [btn("Retry publish", () => act("publish"), "primary")]
    : ["rejected", "duplicate"].includes(s.status) ? [btn("Reopen", () => act("reopen"))] : [];
  const empBtns = me.role === "admin" && emp.id ? ["verified", "blocked", "new"].filter((x) => x !== emp.status)
    .map((x) => btn(`Mark sender ${x}`, async () => { await post(`employers/${emp.id}`, { status: x }); detail(id); }, x === "blocked" ? "danger" : "")) : [];
  const att = m.media_id ? (/^image\//.test(m.media_mime) ? el("img", { class: "att", src: `/api/submissions/${id}/media`, alt: "attachment" })
    : el("a", { href: `/api/submissions/${id}/media`, target: "_blank", rel: "noopener" }, `Open attachment (${m.media_filename || m.media_mime})`)) : null;

  app.replaceChildren(
    el("p", {}, el("button", { onclick: () => list() }, "← Back to list"), ` Submission #${s.id} · `, el("span", { class: "pill" }, s.status),
      s.published_url ? el("a", { href: s.published_url, target: "_blank", rel: "noopener" }, " View published job") : null),
    s.publish_error ? el("p", { class: "err" }, "Publish error: " + s.publish_error) : null,
    el("div", { class: "grid" },
      el("div", {},
        el("div", { class: "card" }, el("h3", {}, "Original WhatsApp message"), el("p", { class: "muted" }, `${m.message_type} · sent ${m.sent_at || "?"}`),
          el("div", { class: "orig" }, m.body || "(no text)"), att, el("p", {}, pills(s.flags, "warn"), pills(s.missing_fields, ""))),
        el("div", { class: "card" }, el("h3", {}, "Sender (private)"),
          el("p", {}, `${emp.display_name || "Unknown"}${emp.username ? " @" + emp.username : ""} · ${emp.sender_phone || "phone hidden"} · `, el("span", { class: "pill" }, emp.status)),
          el("p", { class: "muted" }, "A WhatsApp identity alone does not verify the vacancy."), empBtns),
        d.siblings.length ? el("div", { class: "card" }, el("h3", {}, "Other vacancies from this message"),
          d.siblings.map((x) => el("p", {}, el("a", { href: "#", onclick: (e) => { e.preventDefault(); detail(x.id); } }, `#${x.id} ${x.title || "untitled"} (${x.status})`)))) : null,
        el("div", { class: "card" }, el("h3", {}, "History"), d.events.map((e) => el("p", { class: "muted" }, `${e.created_at} · ${e.admin_id} · ${e.action}`)))),
      el("div", { class: "card" }, el("h3", {}, "Job details to publish"), form, el("div", { class: "actions" }, actions), msg)));
}

api("me").then((r) => (r.ok ? start() : showLogin())).catch(() => {});
