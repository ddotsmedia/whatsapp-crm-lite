"use strict";
// Live translation settings (needs AI_ENABLED + AI_API_KEY).
PAGES.splice(PAGES.findIndex((p) => p[0] === "settings"), 0, ["liveTranslation", "🌐", "Live translation", true]);
async function liveTranslation() {
  const s = (await api("translation")).body || {};
  const save = async (b) => { const r = await send("translation", b, "PUT"); r.ok ? (toast("Saved"), liveTranslation()) : alertErr(r); };
  app.replaceChildren(el("h1", {}, "Live translation"),
    s.ai ? null : el("p", { class: "err" }, "AI is off. Set AI_ENABLED=1 and AI_API_KEY to use translation."),
    el("div", { class: "card" },
      el("label", {}, "Team language ", el("input", { value: s.team_language, onchange: (e) => save({ team_language: e.target.value }) })),
      el("p", {}, el("label", {}, el("input", { type: "checkbox", checked: s.inbound, onchange: (e) => save({ inbound: e.target.checked }) }), " Translate customer messages into the team language (shown under each message; the customer's language is remembered)")),
      el("p", {}, el("label", {}, el("input", { type: "checkbox", checked: s.outbound, onchange: (e) => save({ outbound: e.target.checked }) }), " Translate agents' replies into the customer's language before sending (what you typed is kept under the message)"))));
}
