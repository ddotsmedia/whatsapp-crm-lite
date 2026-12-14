"use strict";
// Visual workflow builder: drag steps from the palette onto the canvas, drag to reorder, click a step to edit it,
// and point a condition's "yes" path at any later or earlier step (drawn as an arrow). Saves the same steps the
// Workflows page uses, so runs, logs and test runs work unchanged.
PAGES.splice(PAGES.findIndex((p) => p[0] === "workflows") + 1, 0, ["flowBuilder", "🧩", "Flow builder", true]);
const FB_TYPES = {
  ask: ["❓", "Ask (buttons / menu)", [["text", "Question", "textarea"], ["options", "Options, separated by | (up to 3 = buttons, more = menu)"], ["save_to", "Save answer to field (optional)"], ["retry", "If the reply isn't an option, ask again with (optional)"], ["timeout_minutes", "Give up after minutes (default 1440)", "number"]]],
  send: ["💬", "Send message", [["text", "Message ({{name}} = contact name)", "textarea"], ["template_id", "…or template ID", "number"]]],
  assign: ["🙋", "Assign", [["team", "Team name"], ["user_id", "…or user ID", "number"]]],
  tag: ["🏷️", "Add tag", [["name", "Tag"]]],
  set_field: ["✏️", "Set field", [["field", "Field", ["name", "email", "company", "notes", "stage", "deal_value", "close_category", "follow_up_at"]], ["value", "Value"]]],
  wait: ["⏱️", "Wait", [["minutes", "Minutes", "number"]]],
  branch: ["🔀", "Condition", [["field", "If field (body, tag, stage, lead_grade, …)"], ["op", "is", ["eq", "neq", "contains", "empty", "gt", "lt"]], ["value", "Value"]]],
  http: ["🌐", "HTTP request", [["method", "Method", ["POST", "GET", "PUT", "PATCH", "DELETE"]], ["url", "URL"]]],
  close: ["✅", "Close chat", [["category", "Closing category"]]],
  stop: ["⛔", "Stop", []],
};
let fb = null, fbSel = null;
const fbId = () => "n" + Math.random().toString(36).slice(2, 8);
function fbLoad(w) {
  const steps = w ? JSON.parse(w.steps_json) : [], nodes = steps.map((s) => ({ ...s, id: fbId() }));
  nodes.forEach((n) => { if (n.type === "ask") { n.gotos = (n.gotos || []).map((g) => (Number.isInteger(g) ? nodes[g]?.id ?? "end" : "")); n.options = Array.isArray(n.options) ? n.options.join("|") : n.options || ""; } });
  nodes.forEach((n) => { if (n.type === "branch") { Object.assign(n, { field: n.if?.field ?? "", op: n.if?.op ?? "eq", value: n.if?.value ?? "" }); delete n.if; n.goto = Number.isInteger(n.goto) ? nodes[n.goto]?.id ?? "end" : ""; } });
  fb = { id: w?.id, name: w?.name ?? "", trigger: w?.trigger ?? FEAT.triggers[0], active: w ? !!w.active : true, nodes };
}
function fbSteps() {
  const idx = Object.fromEntries(fb.nodes.map((n, i) => [n.id, i]));
  return fb.nodes.map(({ id, ...n }) => {
    for (const k of Object.keys(n)) if (n[k] === "" || n[k] == null) delete n[k];
    for (const k of ["template_id", "user_id", "minutes", "timeout_minutes"]) if (n[k] != null) n[k] = Number(n[k]);
    if (n.type === "ask") { n.options = String(n.options || "").split("|").map((x) => x.trim()).filter(Boolean); n.gotos = n.options.map((_, k) => { const g = (n.gotos || [])[k]; return g === "end" ? fb.nodes.length : g && idx[g] != null ? idx[g] : null; }); if (!n.gotos.some((g) => g != null)) delete n.gotos; return n; }
    if (n.type !== "branch") return n;
    const { field, op, value, goto, ...rest } = n;
    return { ...rest, if: { field: field ?? "", op: op ?? "eq", value: value ?? "" }, goto: goto === "end" ? fb.nodes.length : goto != null && idx[goto] != null ? idx[goto] : undefined };
  });
}
const fbSummary = (n) => String(fbSum(n) ?? "");
const fbOpts = (n) => String(n.options || "").split("|").map((x) => x.trim()).filter(Boolean);
const fbSum = (n) => n.type === "ask" ? `${(n.text || "").slice(0, 40)}${fbOpts(n).length ? ` [${fbOpts(n).join(" / ")}]` : ""}` : n.type === "send" ? (n.template_id ? `Template #${n.template_id}` : (n.text || "").slice(0, 60)) : n.type === "assign" ? (n.team ? `Team ${n.team}` : n.user_id ? `User #${n.user_id}` : "Unassign")
  : n.type === "tag" ? n.name : n.type === "set_field" ? `${n.field ?? "?"} = ${n.value ?? ""}` : n.type === "wait" ? `${n.minutes || 1} min` : n.type === "branch" ? `If ${n.field || "?"} ${n.op || "eq"} ${n.value ?? ""}`
  : n.type === "http" ? `${n.method || "POST"} ${n.url || ""}` : n.type === "close" ? n.category || "" : "";
async function flowBuilder() {
  await loadFeat();
  const list = (await api("workflows")).body || [];
  app.replaceChildren(el("h1", {}, "Flow builder"), el("p", { class: "muted" }, "Build workflows visually. Pick one to edit, or start a new one."),
    el("div", { class: "row" }, el("button", { class: "primary", onclick: () => { fbLoad(null); fbSel = null; fbRender(); } }, "+ New workflow"),
      list.map((w) => el("button", { onclick: () => { fbLoad(w); fbSel = null; fbRender(); } }, `${w.active ? "🟢" : "⚪"} ${w.name}`))));
}
function fbDrop(at) {
  return { ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add("fb-over"); }, ondragleave: (e) => e.currentTarget.classList.remove("fb-over"),
    ondrop: (e) => { e.preventDefault(); const d = e.dataTransfer.getData("text/plain");
      if (d.startsWith("new:")) { const n = { id: fbId(), type: d.slice(4) }; if (n.type === "branch") n.op = "eq"; fb.nodes.splice(at, 0, n); fbSel = n.id; }
      else if (d.startsWith("move:")) { const from = fb.nodes.findIndex((n) => n.id === d.slice(5)); if (from >= 0) { const [n] = fb.nodes.splice(from, 1); fb.nodes.splice(from < at ? at - 1 : at, 0, n); } }
      fbRender(); } };
}
function fbRender() {
  const zone = (at) => el("div", { class: "fb-zone", ...fbDrop(at) }, "+");
  const palette = el("div", { class: "fb-palette card" }, el("b", {}, "Steps"), el("p", { class: "muted" }, "Drag onto the canvas"),
    Object.entries(FB_TYPES).map(([t, [ic, label]]) => el("div", { class: "fb-chip", draggable: "true", ondragstart: (e) => e.dataTransfer.setData("text/plain", "new:" + t),
      ondblclick: () => { fb.nodes.push({ id: fbId(), type: t }); fbRender(); } }, `${ic} ${label}`)));
  const canvas = el("div", { class: "fb-canvas", id: "fbCanvas" },
    el("div", { class: "fb-node fb-start" }, "⚡ When ", el("select", { onchange: (e) => (fb.trigger = e.target.value) }, FEAT.triggers.map((t) => opt(t, t, fb.trigger)))),
    zone(0),
    fb.nodes.flatMap((n, i) => [el("div", { class: "fb-node" + (fbSel === n.id ? " fb-sel" : "") + (n.type === "branch" ? " fb-branch" : ""), id: "fb-" + n.id, draggable: "true",
      ondragstart: (e) => e.dataTransfer.setData("text/plain", "move:" + n.id), onclick: () => { fbSel = n.id; fbRender(); } },
      el("span", { class: "fb-idx" }, String(i + 1)), el("b", {}, `${FB_TYPES[n.type]?.[0] ?? "❔"} ${FB_TYPES[n.type]?.[1] ?? n.type}`), el("div", { class: "muted" }, fbSummary(n)),
      n.type === "ask" && fbOpts(n).length ? el("div", { class: "fb-yes" }, fbOpts(n).map((o, k) => { const g = (n.gotos || [])[k]; return `${o} → ${g === "end" ? "end" : g ? "step " + (fb.nodes.findIndex((x) => x.id === g) + 1) : "next"}`; }).join(" · ")) : null,
      n.type === "branch" ? el("div", { class: "fb-yes" }, "yes → ", n.goto === "end" ? "end" : n.goto ? `step ${fb.nodes.findIndex((x) => x.id === n.goto) + 1}` : "next", " · no → next") : null), zone(i + 1)]),
    el("div", { class: "fb-node fb-end", id: "fb-end" }, "🏁 End"));
  const sel = fb.nodes.find((n) => n.id === fbSel);
  const inspector = el("div", { class: "fb-inspector card" }, sel ? [el("b", {}, FB_TYPES[sel.type]?.[1] ?? sel.type),
    ...(FB_TYPES[sel.type]?.[2] ?? []).map(([k, label, kind]) => el("label", {}, label,
      Array.isArray(kind) ? el("select", { onchange: (e) => { sel[k] = e.target.value; fbRender(); } }, opt("", "—", sel[k] ?? ""), kind.map((x) => opt(x, x, sel[k] ?? "")))
      : kind === "textarea" ? el("textarea", { onchange: (e) => { sel[k] = e.target.value; fbRender(); } }, sel[k] ?? "")
      : el("input", { type: kind || "text", value: sel[k] ?? "", onchange: (e) => { sel[k] = e.target.value; fbRender(); } }))),
    ...(sel.type === "ask" ? fbOpts(sel).map((o, k) => el("label", {}, `If "${o}", go to`, el("select", { onchange: (e) => { sel.gotos = sel.gotos || []; sel.gotos[k] = e.target.value; fbRender(); } }, opt("", "next step", (sel.gotos || [])[k] ?? ""),
      fb.nodes.filter((x) => x.id !== sel.id).map((x) => opt(x.id, `${fb.nodes.indexOf(x) + 1}. ${FB_TYPES[x.type]?.[1]} ${fbSummary(x).slice(0, 30)}`, (sel.gotos || [])[k] ?? "")), opt("end", "End", (sel.gotos || [])[k] ?? "")))) : []),
    sel.type === "branch" ? el("label", {}, "If yes, go to", el("select", { onchange: (e) => { sel.goto = e.target.value; fbRender(); } }, opt("", "next step (no jump)", sel.goto ?? ""),
      fb.nodes.filter((x) => x.id !== sel.id).map((x) => opt(x.id, `${fb.nodes.indexOf(x) + 1}. ${FB_TYPES[x.type]?.[1]} ${fbSummary(x).slice(0, 30)}`, sel.goto ?? "")), opt("end", "End", sel.goto ?? ""))) : null,
    el("div", { class: "row" }, el("button", { onclick: () => { const i = fb.nodes.indexOf(sel); fb.nodes.splice(i + 1, 0, { ...sel, id: fbId() }); fbRender(); } }, "Duplicate"),
      el("button", { class: "danger", onclick: () => { fb.nodes = fb.nodes.filter((x) => x !== sel); fb.nodes.forEach((x) => { x.goto === sel.id && (x.goto = ""); x.gotos && (x.gotos = x.gotos.map((g) => (g === sel.id ? "" : g))); }); fbSel = null; fbRender(); } }, "Delete"))]
    : el("p", { class: "muted" }, "Click a step to edit it. Double-click a palette item to add it at the end."));
  const save = async () => {
    if (!fb.name.trim()) return alert("Give the workflow a name");
    const r = await send(fb.id ? `workflows/${fb.id}` : "workflows", { name: fb.name, trigger: fb.trigger, active: fb.active, steps: fbSteps() }, fb.id ? "PATCH" : "POST");
    if (!r.ok) return alertErr(r); fb.id = fb.id || r.body.id; toast("Saved");
  };
  app.replaceChildren(el("h1", {}, "Flow builder"),
    el("div", { class: "row" }, el("input", { placeholder: "Workflow name", value: fb.name, oninput: (e) => (fb.name = e.target.value) }),
      el("label", {}, el("input", { type: "checkbox", checked: fb.active, onchange: (e) => (fb.active = e.target.checked) }), " active"),
      el("button", { class: "primary", onclick: save }, "Save"), el("button", { onclick: () => flowBuilder() }, "Back"),
      fb.id ? el("button", { onclick: async () => { const id = prompt("Contact ID to test on:"); if (!id) return; await save(); const r = await send(`workflows/${fb.id}/test`, { contact_id: Number(id) }); r.ok ? toast("Test run #" + r.body.run_id + " (see Workflows › Show runs)") : alertErr(r); } }, "▶ Test run") : null),
    el("div", { class: "fb-wrap" }, palette, canvas, inspector));
  requestAnimationFrame(fbArrows);
}
function fbArrows() {
  const c = $("#fbCanvas"); if (!c) return;
  c.querySelector("svg")?.remove();
  const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg"), box = c.getBoundingClientRect();
  svg.setAttribute("class", "fb-svg"); svg.setAttribute("width", c.scrollWidth); svg.setAttribute("height", c.scrollHeight);
  svg.innerHTML = '<defs><marker id="fbA" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0L10,5L0,10z" fill="var(--accent)"/></marker></defs>';
  let k = 0;
  const links = fb.nodes.flatMap((n) => (n.type === "branch" && n.goto ? [[n.id, n.goto]] : n.type === "ask" ? (n.gotos || []).filter(Boolean).map((g) => [n.id, g]) : []));
  for (const [from, to] of links) {
    const a = $("#fb-" + from)?.getBoundingClientRect(), b = (to === "end" ? $("#fb-end") : $("#fb-" + to))?.getBoundingClientRect(); if (!a || !b) continue;
    const x1 = a.right - box.left, y1 = a.top + a.height / 2 - box.top, x2 = b.right - box.left, y2 = b.top + b.height / 2 - box.top, bend = Math.max(x1, x2) + 40 + 18 * k++;
    const p = document.createElementNS(NS, "path");
    p.setAttribute("d", `M${x1},${y1} C${bend},${y1} ${bend},${y2} ${x2 + 4},${y2}`); p.setAttribute("fill", "none"); p.setAttribute("stroke", "var(--accent)"); p.setAttribute("stroke-width", "2"); p.setAttribute("marker-end", "url(#fbA)");
    svg.append(p);
  }
  c.prepend(svg);
}
