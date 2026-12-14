"use strict";
// Conversation scores: quality score per conversation (AI or rules), averages per agent, coaching tips.
PAGES.splice(PAGES.findIndex((p) => p[0] === "analytics") + 1, 0, ["convScores", "⭐", "Conversation scores"]);
async function convScores() {
  const d = (await api("scoring")).body || {}, s = d.settings || {}, o = d.overall || {};
  const col = (n) => (n >= 80 ? "var(--good)" : n >= 60 ? "var(--warn)" : "var(--bad)");
  app.replaceChildren(el("h1", {}, "Conversation scores"),
    el("p", { class: "muted" }, `Last 30 days: ${o.n || 0} scored, average ${o.avg_score ?? "—"}, ${o.resolved_pct ?? "—"}% resolved. Scoring uses ${s.ai ? "AI" : "rules (set AI_ENABLED + AI_API_KEY for AI scoring)"}.`),
    el("div", { class: "card" }, el("h3", {}, "By agent"), el("table", {}, el("tr", {}, ["Agent", "Conversations", "Avg score", "Resolved %", "Negative"].map((h) => el("th", {}, h))),
      (d.agents || []).map((a) => el("tr", {}, el("td", {}, a.agent), el("td", {}, String(a.conversations)), el("td", {}, el("b", { style: `color:${col(a.avg_score)}` }, String(a.avg_score))), el("td", {}, String(a.resolved_pct ?? "")), el("td", {}, String(a.negative)))))),
    el("div", { class: "card" }, el("h3", {}, "Recent conversations"), el("table", {}, el("tr", {}, ["When", "Contact", "Agent", "Score", "Mood", "Summary / tip", ""].map((h) => el("th", {}, h))),
      (d.items || []).map((x) => el("tr", {}, el("td", {}, (x.created_at || "").slice(0, 16)), el("td", {}, x.name || x.phone), el("td", {}, x.agent || ""), el("td", {}, el("b", { style: `color:${col(x.score)}` }, String(x.score))),
        el("td", {}, x.sentiment === "negative" ? "😟" : x.sentiment === "positive" ? "🙂" : "😐"), el("td", {}, x.summary || "", x.coaching ? el("div", { class: "muted" }, "💡 " + x.coaching) : null),
        el("td", {}, el("button", { onclick: () => openContact(x.contact_id) }, "Chat")))))),
    me.role === "admin" ? el("div", { class: "card" }, el("h3", {}, "Settings"),
      el("p", {}, el("label", {}, el("input", { type: "checkbox", checked: s.auto, onchange: async (e) => { await send("scoring/settings", { auto: e.target.checked }, "PUT"); toast("Saved"); } }), " Score each conversation when it's closed")),
      el("label", {}, "Criteria for AI scoring (one per line)", el("textarea", { style: "width:100%;min-height:110px", onchange: async (e) => { await send("scoring/settings", { criteria: e.target.value }, "PUT"); toast("Saved"); } }, s.criteria))) : null);
}
