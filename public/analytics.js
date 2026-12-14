"use strict";
// Advanced reporting: date range vs previous period, filters, KPI changes, daily chart, breakdowns, CSV and print/PDF.
PAGES.splice(PAGES.findIndex((p) => p[0] === "reports") + 1, 0, ["analytics", "📐", "Analytics"]);
let anQ = null;
async function analytics() {
  const today = new Date().toISOString().slice(0, 10), ago = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  anQ = anQ || { from: ago(29), to: today, number: "", channel: "", agent: "" };
  const qs = new URLSearchParams(Object.entries(anQ).filter(([, v]) => v)).toString();
  const d = (await api("analytics?" + qs)).body;
  if (!d?.current) return app.replaceChildren(el("h1", {}, "Analytics"), el("p", {}, "Could not load the report."));
  const set = (k, v) => { anQ[k] = v; analytics(); };
  const preset = (n) => el("button", { onclick: () => { anQ.from = ago(n - 1); anQ.to = today; analytics(); } }, `${n} days`);
  const LABELS = { new_contacts: "New contacts", conversations: "Conversations", received: "Messages received", sent: "Messages sent", first_response_mins: "Avg first response (min)",
    unanswered: "Unanswered", hot_leads: "Hot leads", deals_won: "Deals won", won_value: "Won value", deals_lost: "Deals lost", failed: "Failed sends" };
  const lowerIsBetter = new Set(["first_response_mins", "unanswered", "deals_lost", "failed"]);
  const tile = (k) => { const c = d.change[k], good = c == null ? null : lowerIsBetter.has(k) ? c < 0 : c > 0;
    return el("div", { class: "card an-tile" }, el("div", { class: "muted" }, LABELS[k]), el("div", { class: "an-num" }, d.current[k] == null ? "—" : Number(d.current[k]).toLocaleString()),
      el("div", { class: good == null ? "muted" : good ? "an-up" : "an-down" }, c == null ? `prev ${d.previous[k] ?? "—"}` : `${c > 0 ? "▲" : c < 0 ? "▼" : "•"} ${Math.abs(c)}% vs ${d.previous[k] ?? 0}`)); };
  const tbl = (title, rows) => rows.length ? el("div", { class: "card" }, el("h3", {}, title), el("table", {}, el("tr", {}, Object.keys(rows[0]).map((h) => el("th", {}, h === "key" ? title.replace("By ", "") : h.replace(/_/g, " ")))),
    rows.map((r) => el("tr", {}, Object.entries(r).map(([k, v]) => el("td", {}, k === "key" && title === "By number" ? (me.numbers.find((n) => n.id === v)?.label || v) : String(v ?? ""))))))) : null;
  app.replaceChildren(el("h1", {}, "Analytics"),
    el("div", { class: "row an-controls" }, el("input", { type: "date", value: anQ.from, onchange: (e) => set("from", e.target.value) }), "to", el("input", { type: "date", value: anQ.to, onchange: (e) => set("to", e.target.value) }),
      preset(7), preset(30), preset(90),
      me.numbers.length > 1 ? el("select", { onchange: (e) => set("number", e.target.value) }, opt("", "All numbers", anQ.number), me.numbers.map((n) => opt(n.id, n.label, anQ.number))) : null,
      el("select", { onchange: (e) => set("channel", e.target.value) }, opt("", "All channels", anQ.channel), ["whatsapp", "telegram", "instagram", "messenger", "webchat"].map((c) => opt(c, c, anQ.channel))),
      el("select", { onchange: (e) => set("agent", e.target.value) }, opt("", "All agents", anQ.agent), (me.users || []).map((u) => opt(String(u.id), u.email, anQ.agent))),
      el("a", { class: "btn", href: "/api/analytics/csv?" + qs }, "⬇ CSV"), el("button", { onclick: () => print() }, "🖨 Print / PDF")),
    el("p", { class: "muted" }, `${d.range.from} to ${d.range.to} (${d.range.days} days), compared with the ${d.range.days} days before.`),
    el("div", { class: "an-tiles" }, Object.keys(LABELS).map(tile)),
    el("div", { class: "card" }, el("h3", {}, "Daily activity"), anChart(d.series)),
    el("div", { class: "an-grid" }, tbl("By number", d.breakdowns.number), tbl("By channel", d.breakdowns.channel), tbl("By source", d.breakdowns.source), tbl("By agent", d.breakdowns.agent), tbl("By stage", d.breakdowns.stage), tbl("By lead grade", d.breakdowns.grade)));
}
function anChart(s) {
  const W = 900, H = 220, P = 30, keys = [["received", "var(--brand)", "Received"], ["sent", "var(--accent)", "Sent"], ["new_contacts", "var(--warn)", "New contacts"]];
  const max = Math.max(1, ...s.flatMap((x) => keys.map(([k]) => x[k]))), X = (i) => P + (i * (W - 2 * P)) / Math.max(1, s.length - 1), Y = (v) => H - P - (v * (H - 2 * P)) / max;
  const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("class", "an-chart");
  let inner = `<line x1="${P}" y1="${H - P}" x2="${W - P}" y2="${H - P}" stroke="var(--line)"/><text x="4" y="${P}" font-size="11" fill="var(--ink2)">${max}</text>`;
  inner += `<text x="${P}" y="${H - 8}" font-size="11" fill="var(--ink2)">${s[0]?.day ?? ""}</text><text x="${W - P}" y="${H - 8}" font-size="11" fill="var(--ink2)" text-anchor="end">${s.at(-1)?.day ?? ""}</text>`;
  for (const [k, c] of keys) inner += `<polyline fill="none" stroke="${c}" stroke-width="2" points="${s.map((x, i) => `${X(i).toFixed(1)},${Y(x[k]).toFixed(1)}`).join(" ")}"/>`;
  svg.innerHTML = inner;
  return el("div", {}, svg, el("div", { class: "row" }, keys.map(([, c, l]) => el("span", {}, el("span", { style: `display:inline-block;width:12px;height:3px;background:${c};vertical-align:middle;margin-right:4px` }), l))));
}
