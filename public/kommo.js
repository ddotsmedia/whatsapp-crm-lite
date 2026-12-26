"use strict";
// Round 12 (Kommo gaps): deals across multiple pipelines, Incoming (unsorted) leads, stage automations, won/lost + loss reasons,
// sales report with forecast + goals, copilot next actions, public booking pages.
PAGES.splice(PAGES.findIndex((p) => p[0] === "dashboard"), 0, ["deals", "💼", "Deals"], ["sales", "🎯", "Sales report"]);
PAGES.splice(PAGES.findIndex((p) => p[0] === "tools"), 0, ["pipesetup", "🛠️", "Pipelines & booking", true]);
const ktbl = (cols, rows) => el("table", {}, el("tr", {}, cols.map((h) => el("th", {}, h))), rows);
const kform = (path, fields, after, btn = "Add") => el("form", { class: "card row", onsubmit: async (e) => { e.preventDefault(); const r = await send(path, Object.fromEntries(new FormData(e.target))); r.ok ? after() : alertErr(r); } }, ...fields, el("button", { class: "primary" }, btn));
const kmoney = (v) => Number(v || 0).toLocaleString();

async function deals() {
  const pipes = (await api("pipelines")).body || [], view = sessionStorage.dview || "board";
  const pid = Number(sessionStorage.dpipe) || pipes[0]?.id, p = pipes.find((x) => x.id === pid) || pipes[0];
  if (!p) return app.replaceChildren(el("h1", {}, "Deals"), el("p", {}, "No pipelines yet. Add one on Pipelines & booking."));
  const [rows, reasons] = await Promise.all([api(view === "incoming" ? "deals?status=unsorted" : `deals?pipeline_id=${p.id}`).then((r) => r.body || []), api("loss-reasons").then((r) => r.body || [])]);
  const move = async (d, stage) => {
    let loss_reason;
    if (stage.kind === "lost") { loss_reason = prompt(`Loss reason:\n${reasons.map((r) => r.name).join("\n")}`, reasons[0]?.name || ""); if (loss_reason === null) return deals(); }
    const r = await send(`deals/${d.id}`, { stage_id: stage.id, loss_reason }, "PATCH"); if (!r.ok) alertErr(r); deals();
  };
  const card = (d) => el("div", { class: "card", style: `margin:.4rem 0;${d.rotting ? "border-left:4px solid #e67e22" : ""}` },
    el("b", {}, d.title), el("div", { class: "muted" }, `${d.name || d.phone} · ${kmoney(d.value)}${d.assignee ? " · " + d.assignee.split("@")[0] : ""}`),
    d.rotting ? el("div", { class: "err" }, `Idle ${d.idle_days} days`) : null,
    el("div", { class: "row" }, el("select", { onchange: (e) => move(d, p.stages.find((s) => s.id === Number(e.target.value))) }, p.stages.map((s) => opt(s.id, s.name, d.stage_id))),
      el("button", { onclick: () => openContact(d.contact_id) }, "Chat")));
  const tabs = el("div", { class: "row" }, pipes.map((x) => el("button", { class: view === "board" && x.id === p.id ? "primary" : "", onclick: () => { sessionStorage.dpipe = x.id; sessionStorage.dview = "board"; deals(); } }, x.name)),
    el("button", { class: view === "incoming" ? "primary" : "", onclick: () => { sessionStorage.dview = "incoming"; deals(); } }, "📥 Incoming"));
  if (view === "incoming") return app.replaceChildren(el("h1", {}, "Incoming leads"), tabs,
    el("p", { class: "muted" }, "New WhatsApp contacts land here when Incoming leads is on (Pipelines & booking). Accept to put them in the pipeline, or decline."),
    ktbl(["Lead", "Phone", "Since", ""], rows.map((d) => el("tr", {}, el("td", {}, d.title), el("td", {}, d.phone || ""), el("td", {}, (d.created_at || "").slice(0, 16)),
      el("td", {}, el("button", { class: "primary", onclick: async () => { const r = await send(`deals/${d.id}/accept`); r.ok ? deals() : alertErr(r); } }, "Accept"), " ",
        el("button", { onclick: () => openContact(d.contact_id) }, "Chat"), " ",
        el("button", { class: "danger", onclick: async () => { await send(`deals/${d.id}/decline`); deals(); } }, "Decline"))))));
  const open = p.stages.filter((s) => s.kind === "open"), closed = rows.filter((d) => d.status !== "open");
  app.replaceChildren(el("h1", {}, "Deals"), tabs,
    kform("deals", [el("input", { name: "contact_id", placeholder: "Contact ID", required: true, style: "width:110px" }), el("input", { name: "title", placeholder: "Deal title", style: "flex:1" }),
      el("input", { name: "value", type: "number", step: "any", placeholder: "Value", style: "width:110px" }), el("input", { type: "hidden", name: "pipeline_id", value: p.id })], deals, "New deal"),
    el("div", { style: "display:flex;gap:.6rem;overflow-x:auto;align-items:flex-start" }, open.map((s) => {
      const list = rows.filter((d) => d.stage_id === s.id && d.status === "open");
      return el("div", { style: "min-width:230px;flex:1" }, el("h3", {}, `${s.name} (${list.length})`), el("div", { class: "muted" }, `${kmoney(list.reduce((a, d) => a + d.value, 0))} · ${s.probability}%`), list.map(card));
    })),
    el("h2", {}, "Closed"),
    ktbl(["Deal", "Contact", "Value", "Result", "Loss reason", "Closed"], closed.map((d) => el("tr", {}, el("td", {}, d.title), el("td", {}, d.name || d.phone), el("td", {}, kmoney(d.value)),
      el("td", {}, d.status === "won" ? "✅ won" : "❌ lost"), el("td", {}, d.loss_reason || ""), el("td", {}, (d.closed_at || "").slice(0, 10))))));
}

async function sales() {
  const pipes = (await api("pipelines")).body || [], pid = Number(sessionStorage.dpipe) || pipes[0]?.id;
  const [r, tips] = await Promise.all([api(`sales-report?pipeline_id=${pid}&days=30`).then((x) => x.body || {}), api("copilot").then((x) => x.body || [])]);
  const ico = { rotting: "🐢", hot: "🔥", unsorted: "📥", overdue: "⏰", no_task: "📝" };
  app.replaceChildren(el("h1", {}, "Sales report"),
    el("h2", {}, "Next best actions"),
    tips.length ? el("div", {}, tips.map((t) => el("div", { class: "card row" }, el("span", {}, `${ico[t.kind] || "•"} ${t.text}`), t.contact_id ? el("button", { onclick: () => openContact(t.contact_id) }, "Open") : t.kind === "unsorted" ? el("button", { onclick: () => { sessionStorage.dview = "incoming"; go("deals"); } }, "Review") : null)))
      : el("p", { class: "muted" }, "Nothing urgent. Nice."),
    el("div", { class: "card" }, `Last ${r.days} days · Won ${r.won} · Lost ${r.lost} · Win rate ${r.win_rate}% · Won value ${kmoney(r.won_value)} · Avg days to win ${r.avg_days_to_win ?? "—"} · Weighted forecast ${kmoney(r.forecast)}`),
    el("h2", {}, "Open pipeline by stage"),
    ktbl(["Stage", "Deals", "Value", "Probability", "Weighted"], (r.stages || []).map((s) => el("tr", {}, [s.name, s.deals, kmoney(s.value), s.probability + "%", kmoney((s.value * s.probability) / 100)].map((v) => el("td", {}, String(v)))))),
    el("h2", {}, "Why deals are lost"),
    ktbl(["Reason", "Deals"], (r.reasons || []).map((x) => el("tr", {}, el("td", {}, x.reason), el("td", {}, x.n)))),
    el("h2", {}, `Goals · ${r.month}`),
    ktbl(["Agent", "Won", "Target", "Progress"], (r.goals || []).map((g) => el("tr", {}, el("td", {}, g.email), el("td", {}, kmoney(g.won)), el("td", {}, g.target ? kmoney(g.target) : "—"),
      el("td", {}, g.pct == null ? "—" : el("progress", { max: 100, value: Math.min(100, g.pct), title: g.pct + "%" }))))),
    me.role === "admin" ? kform("sales-goals", [el("select", { name: "user_id" }, me.users.filter((u) => !u.disabled).map((u) => opt(u.id, u.email))),
      el("input", { name: "target", type: "number", placeholder: "Monthly target", required: true }), el("input", { name: "month", type: "month", value: r.month })], sales, "Set goal") : null);
}

async function pipesetup() {
  const [pipes, reasons, pages, uns, tl] = await Promise.all(["pipelines", "loss-reasons", "booking-pages", "unsorted-setting", "templates"].map((p) => api(p).then((r) => r.body)));
  const tpls = Array.isArray(tl) ? tl : tl?.items ?? [], base = window.CRM_PUBLIC_URL || location.origin;
  const del = (path) => el("button", { class: "danger", onclick: async () => { const r = await api(path, { method: "DELETE" }); r.ok ? pipesetup() : alertErr(r); } }, "✕");
  const ACT = { send_text: "Send text", send_template: "Send template (id)", task: "Create task", tag: "Add tag", assign: "Assign to user (id)", webhook: "Connector event" };
  app.replaceChildren(el("h1", {}, "Pipelines & booking"),
    el("label", { class: "card row" }, el("input", { type: "checkbox", checked: uns.enabled, style: "width:auto", onchange: async (e) => { await send("unsorted-setting", { enabled: e.target.checked }); toast("Saved"); } }),
      " Incoming leads: new WhatsApp contacts wait in Deals › Incoming until someone accepts them"),
    kform("pipelines", [el("input", { name: "name", placeholder: "New pipeline name", required: true })], pipesetup, "Add pipeline"),
    ...pipes.map((p) => el("div", { class: "card" }, el("div", { class: "row" }, el("h2", { style: "flex:1" }, p.name), del(`pipelines/${p.id}`)),
      ktbl(["Stage", "Type", "Win %", "Rot after (days)", "When a deal enters", ""], p.stages.map((s) => el("tr", {},
        el("td", {}, s.name), el("td", {}, s.kind),
        el("td", {}, el("input", { type: "number", value: s.probability, style: "width:70px", onchange: (e) => send(`stages/${s.id}`, { probability: e.target.value }, "PATCH") })),
        el("td", {}, el("input", { type: "number", value: s.rot_days ?? "", style: "width:70px", onchange: (e) => send(`stages/${s.id}`, { rot_days: e.target.value }, "PATCH") })),
        el("td", {}, s.actions.map((a) => el("div", {}, `${ACT[a.action]}${a.value ? ": " + a.value : ""} `, del(`stage-actions/${a.id}`))),
          el("form", { class: "row", onsubmit: async (e) => { e.preventDefault(); const r = await send("stage-actions", { stage_id: s.id, ...Object.fromEntries(new FormData(e.target)) }); r.ok ? pipesetup() : alertErr(r); } },
            el("select", { name: "action" }, Object.entries(ACT).map(([k, v]) => opt(k, v))), el("input", { name: "value", placeholder: "Text / id / title / tag", list: "kt" }), el("button", {}, "+"))),
        el("td", {}, del(`stages/${s.id}`))))),
      kform("stages", [el("input", { type: "hidden", name: "pipeline_id", value: p.id }), el("input", { name: "name", placeholder: "Stage name", required: true }),
        el("select", { name: "kind" }, opt("open", "Open"), opt("won", "Won"), opt("lost", "Lost")), el("input", { name: "probability", type: "number", placeholder: "Win %", style: "width:80px" }),
        el("input", { name: "sort", type: "number", placeholder: "Position", style: "width:80px" })], pipesetup, "Add stage"))),
    el("datalist", { id: "kt" }, tpls.map((t) => opt(t.id, `Template ${t.id}: ${t.name}`))),
    el("h2", {}, "Loss reasons"),
    el("div", { class: "row" }, reasons.map((r) => el("span", { class: "chip" }, r.name, " ", del(`loss-reasons/${r.id}`)))),
    kform("loss-reasons", [el("input", { name: "name", placeholder: "Reason", required: true })], pipesetup),
    el("h2", {}, "Booking pages"),
    el("p", { class: "muted" }, "Customers pick a free time on a public page. Each booking creates the contact, an appointment (reminders apply), an optional deal, and a WhatsApp confirmation (simulated unless live sending is on)."),
    kform("booking-pages", [el("input", { name: "slug", placeholder: "slug, e.g. demo", required: true, style: "width:120px" }), el("input", { name: "title", placeholder: "Title", required: true }),
      el("input", { name: "minutes", type: "number", placeholder: "Minutes", value: 30, style: "width:80px" }), el("input", { name: "days", placeholder: "Days 0-6", value: "1,2,3,4,5", style: "width:100px" }),
      el("input", { name: "start_hour", type: "number", value: 9, style: "width:60px" }), el("input", { name: "end_hour", type: "number", value: 17, style: "width:60px" }),
      el("input", { name: "tz_offset", type: "number", value: 240, title: "Minutes east of UTC", style: "width:70px" }),
      el("select", { name: "assigned_to" }, opt("", "Any agent"), me.users.filter((u) => !u.disabled).map((u) => opt(u.id, u.email))),
      el("select", { name: "pipeline_id" }, opt("", "No deal"), pipes.map((p) => opt(p.id, "Deal in " + p.name)))], pipesetup, "Save page"),
    ktbl(["Page", "Link", "Length", "Hours", "Bookings", "Active", ""], pages.map((g) => el("tr", {}, el("td", {}, g.title), el("td", {}, el("a", { href: `${base}/book/${g.slug}`, target: "_blank" }, `/book/${g.slug}`)),
      el("td", {}, g.minutes + " min"), el("td", {}, `${g.start_hour}:00–${g.end_hour}:00 (days ${g.days})`), el("td", {}, g.bookings),
      el("td", {}, el("input", { type: "checkbox", checked: !!g.active, style: "width:auto", onchange: (e) => send(`booking-pages/${g.id}`, { active: e.target.checked }, "PATCH") })), el("td", {}, del(`booking-pages/${g.id}`))))));
}
