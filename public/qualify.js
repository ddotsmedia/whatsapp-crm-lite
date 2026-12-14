"use strict";
// Lead qualification: scoring rules, hot/warm/cold grades, and a question bot for new contacts.
PAGES.splice(PAGES.findIndex((p) => p[0] === "dashboard"), 0, ["leadScoring", "🔥", "Lead scoring"]);
async function leadScoring() {
  const [d, leads] = await Promise.all([api("qualify").then((r) => r.body || {}), api("qualify/leads").then((r) => r.body || [])]);
  const s = d.settings || {}, isAdmin = me.role === "admin", badge = (g) => el("b", { style: `color:${g === "hot" ? "#c0392b" : g === "warm" ? "#e67e22" : "#7f8c8d"}` }, g || "-");
  const del = (p) => async () => { const r = await send(p, null, "DELETE"); r.ok ? leadScoring() : alertErr(r); };
  const form = (p, fields, btn) => el("form", { class: "card row", onsubmit: async (e) => { e.preventDefault(); const r = await send(p, Object.fromEntries(new FormData(e.target))); r.ok ? leadScoring() : alertErr(r); } }, ...fields, el("button", { class: "primary" }, btn));
  const help = { keyword: "word the customer said", tag: "tag name", field: "field is filled, e.g. email", stage: "stage name", messages: "at least N messages", answer: "field=value, e.g. budget=10000" };
  app.replaceChildren(el("h1", {}, "Lead scoring"),
    el("table", {}, el("tr", {}, ["Contact", "Score", "Grade", "Stage", "Questions", ""].map((h) => el("th", {}, h))),
      leads.slice(0, 50).map((c) => el("tr", {}, el("td", {}, c.name || c.phone), el("td", {}, String(c.lead_score)), el("td", {}, badge(c.lead_grade)), el("td", {}, c.stage || ""),
        el("td", {}, c.q_done ? "Done" : c.q_step != null ? `Q${c.q_step + 1}` : ""), el("td", {}, el("button", { onclick: () => openContact(c.id) }, "Chat"))))),
    isAdmin ? el("div", {},
      el("h2", {}, "Settings"),
      form("qualify/settings", [el("input", { type: "hidden", name: "enabled", value: "0" }), el("label", {}, el("input", { type: "checkbox", name: "enabled", value: "1", checked: s.enabled }), " Ask new contacts the questions below"),
        el("label", {}, "Hot at ", el("input", { name: "hot", type: "number", value: s.hot, style: "width:70px" })), el("label", {}, "Warm at ", el("input", { name: "warm", type: "number", value: s.warm, style: "width:70px" })),
        el("label", {}, "Move hot leads to stage ", el("select", { name: "stage" }, opt("", "(don't move)", s.stage), me.stages.map((x) => opt(x, x, s.stage)))),
        el("input", { name: "intro", value: s.intro, placeholder: "First message before the questions (optional)", style: "flex:1;min-width:220px" }),
        el("input", { name: "outro", value: s.outro, placeholder: "Message after the last answer", style: "flex:1;min-width:220px" })], "Save"),
      el("h2", {}, "Scoring rules"),
      el("table", {}, el("tr", {}, ["When", "Match", "Points", ""].map((h) => el("th", {}, h))), (d.rules || []).map((r) => el("tr", {}, el("td", {}, r.kind), el("td", {}, r.match), el("td", {}, String(r.points)), el("td", {}, el("button", { onclick: del(`qualify/rules/${r.id}`) }, "Delete"))))),
      form("qualify/rules", [el("select", { name: "kind", onchange: (e) => (e.target.form.match.placeholder = help[e.target.value]) }, (d.kinds || []).map((k) => opt(k, k))), el("input", { name: "match", placeholder: help.keyword, required: true }),
        el("input", { name: "points", type: "number", placeholder: "Points", required: true, style: "width:90px" })], "Add rule"),
      el("button", { onclick: async () => { const r = await send("qualify/rescore"); r.ok ? (toast(`Rescored ${r.body.contacts} contacts`), leadScoring()) : alertErr(r); } }, "Rescore all contacts"),
      el("h2", {}, "Qualifying questions"),
      el("table", {}, el("tr", {}, ["#", "Question", "Saves to", "Choices", ""].map((h) => el("th", {}, h))), (d.questions || []).map((q, i) => el("tr", {}, el("td", {}, String(i + 1)), el("td", {}, q.question), el("td", {}, q.field), el("td", {}, q.choices || ""), el("td", {}, el("button", { onclick: del(`qualify/questions/${q.id}`) }, "Delete"))))),
      form("qualify/questions", [el("input", { name: "question", placeholder: "Question, e.g. What's your budget?", required: true, style: "flex:1;min-width:220px" }), el("input", { name: "field", placeholder: "Save to field, e.g. budget", required: true }),
        el("input", { name: "choices", placeholder: "Choices a|b|c (optional)" }), el("input", { name: "sort", type: "number", placeholder: "Order", style: "width:70px" })], "Add question")) : null);
}
