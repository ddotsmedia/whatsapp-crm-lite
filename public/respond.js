"use strict";
// Round 8 (respond.io gaps): ad report, teams, workflows, knowledge base, integrations/sync, AI composer buttons, close with category, GDPR export/erase.
PAGES.splice(PAGES.findIndex((p) => p[0] === "tools"), 0, ["ads", "🎯", "Ad leads"], ["teams", "🧑‍🤝‍🧑", "Teams", true], ["workflows", "⚙️", "Workflows", true],
  ["kb", "📚", "Knowledge base", true], ["integrations", "🔗", "Sync & channels", true]);
let FEAT = {};
const tbl = (cols, rows) => el("table", {}, el("tr", {}, cols.map((h) => el("th", {}, h))), rows);
const flagNote = (on, text) => el("p", { class: on ? "muted" : "err" }, on ? "✅ " + text + " is on." : "⏸ " + text + " is off (see .env.example).");
const loadFeat = async () => (FEAT = (await api("features")).body || {});

// ---------- Composer: AI writing help ----------
new MutationObserver(() => {
  const ta = $(".composer textarea");
  if (!ta || $("#aibar")) return;
  const run = async (action, extra = {}) => {
    const r = await send("ai/compose", { action, text: ta.value, contact_id: sel, ...extra });
    if (!r.ok) return alertErr(r);
    ta.value = r.body.text; ta.focus();
    if (r.body.sources?.length) toast("Used: " + r.body.sources.join(", "));
  };
  const tone = el("select", { title: "Tone" }, ["friendly", "formal", "short", "apologetic", "persuasive"].map((t) => opt(t, t)));
  const lang = el("input", { placeholder: "Language", value: "English", style: "width:90px" });
  ta.parentElement.insertBefore(el("div", { id: "aibar", class: "row", style: "flex-wrap:wrap;gap:4px" },
    el("button", { title: "Draft a reply from the conversation and knowledge base", onclick: () => run("draft") }, "✨ Draft"),
    el("button", { onclick: () => run("grammar") }, "Fix grammar"), el("button", { onclick: () => run("shorter") }, "Shorter"),
    tone, el("button", { onclick: () => run("tone", { tone: tone.value }) }, "Change tone"),
    lang, el("button", { onclick: () => run("translate", { lang: lang.value }) }, "Translate")), ta);
}).observe(document.body, { childList: true, subtree: true });

// ---------- Contact panel: team, close with category, GDPR ----------
const prevSide = window.sideExtras;
window.sideExtras = async (id) => {
  prevSide?.(id);
  const [teams, cats] = await Promise.all([api("teams"), api("close-categories")]).then((r) => r.map((x) => (Array.isArray(x.body) ? x.body : [])));
  const cat = el("select", {}, cats.map((c) => opt(c, c))), note = el("input", { placeholder: "Closing note", style: "flex:1" });
  const box = el("div", { class: "card" }, el("h3", {}, "Team · Close · Privacy"),
    teams.length ? el("label", {}, "Team ", el("select", { onchange: async (e) => { const r = await send(`contacts/${id}/team`, { team: e.target.value }); r.ok ? (toast("Team set"), openContact(id)) : alertErr(r); } },
      opt("", "—"), teams.map((t) => opt(t.id, `${t.name} (${t.kind})`)))) : el("p", { class: "muted" }, "No teams yet (Teams page)."),
    el("div", { class: "row" }, cat, note, el("button", { onclick: async () => { const r = await send(`contacts/${id}/close`, { category: cat.value, note: note.value }); r.ok ? (toast("Closed: " + cat.value), openContact(id)) : alertErr(r); } }, "Close")),
    el("div", { class: "row" }, el("a", { href: `/api/contacts/${id}/export`, download: `contact-${id}.json` }, el("button", {}, "⬇ Export data (GDPR)")),
      me.role === "admin" && el("button", { class: "danger", onclick: async () => { if (prompt('Type ERASE to permanently delete this contact\'s data') !== "ERASE") return; const r = await send(`contacts/${id}/erase`); r.ok ? (toast("Erased"), go("inbox")) : alertErr(r); } }, "🗑 Erase"),
      el("button", { title: "Let the AI agent answer this contact again", onclick: async () => { await send(`agent/${id}/resume`); toast("AI agent resumed for this chat"); } }, "🤖 Resume AI agent")));
  $("#side")?.append(box);
};

// ---------- Pages ----------
async function ads() {
  const d = (await api("ads?days=90")).body;
  app.replaceChildren(el("h1", {}, "Ad leads (Click-to-WhatsApp)"), el("p", { class: "muted" }, "Contacts who started a chat from a Meta ad, last 90 days. Customers = stage 'customer'; revenue = their deal value."),
    el("div", { class: "tiles" }, d.sources.map((s) => tileEl(s.source === "ctwa_ad" ? "🎯" : "🌱", s.source, s.contacts))),
    el("div", { class: "card" }, d.ads.length ? tbl(["Ad", "Headline", "Leads", "Replied", "Customers", "Revenue", "Last lead"], d.ads.map((a) => el("tr", {},
      el("td", {}, a.source_url ? el("a", { href: a.source_url, target: "_blank", rel: "noopener" }, a.ad_id) : a.ad_id), el("td", {}, a.headline ?? ""), el("td", {}, a.leads), el("td", {}, a.replied), el("td", {}, a.customers), el("td", {}, a.revenue), el("td", {}, when(a.last_at)))))
      : el("p", { class: "muted" }, "No ad leads yet. They appear automatically when someone messages you from a Click-to-WhatsApp ad.")));
}
async function teams() {
  const list = (await api("teams")).body;
  const f = (t = {}) => el("form", { class: "row", style: "flex-wrap:wrap", onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
      d.members = [...e.target.querySelectorAll("[name=m]:checked")].map((x) => Number(x.value)); d.is_default = !!d.is_default;
      const r = await send(t.id ? `teams/${t.id}` : "teams", d, t.id ? "PATCH" : "POST"); r.ok ? (toast("Saved"), teams()) : alertErr(r); } },
    el("input", { name: "name", placeholder: "Team name", value: t.name ?? "", required: true }), el("select", { name: "kind" }, ["sales", "support", "other"].map((k) => opt(k, k, t.kind))),
    el("input", { name: "keywords", placeholder: "Routing keywords, comma separated", value: t.keywords ?? "", style: "width:260px" }),
    el("label", {}, el("input", { type: "checkbox", name: "is_default", checked: !!t.is_default }), " default"),
    me.users.map((u) => el("label", {}, el("input", { type: "checkbox", name: "m", value: u.id, checked: String(t.member_ids ?? "").split(",").includes(String(u.id)) }), " " + u.email.split("@")[0])),
    el("button", { class: "primary" }, t.id ? "Save" : "Add team"));
  const cats = (await api("close-categories")).body;
  app.replaceChildren(el("h1", {}, "Teams"), el("p", { class: "muted" }, "New chats go to the team whose keyword matches the first message, else the default team, then to the least-busy member. The AI agent hands off here too."),
    el("div", { class: "card" }, f()), list.map((t) => el("div", { class: "card" }, el("h3", {}, `${t.name} · ${t.kind} · ${t.open_chats} open`), f(t), el("button", { class: "danger", onclick: async () => { await api(`teams/${t.id}`, { method: "DELETE" }); teams(); } }, "Delete"))),
    el("div", { class: "card" }, el("h3", {}, "Closing categories"), el("form", { class: "row", onsubmit: async (e) => { e.preventDefault(); await send("close-categories", { categories: e.target.c.value.split(",") }, "PUT"); toast("Saved"); } },
      el("input", { name: "c", value: cats.join(","), style: "flex:1" }), el("button", { class: "primary" }, "Save"))));
}
const WF_EXAMPLE = JSON.stringify([{ type: "branch", if: { field: "body", op: "contains", value: "price" }, goto: 3 }, { type: "assign", team: "Support" }, { type: "stop" },
  { type: "tag", name: "pricing" }, { type: "assign", team: "Sales" }, { type: "send", text: "Hi {{name}}, a sales rep will reply shortly." }, { type: "wait", minutes: 60 },
  { type: "branch", if: { field: "stage", op: "eq", value: "new" }, goto: 9 }, { type: "stop" }, { type: "http", url: "https://example.com/hook" }], null, 2);
async function workflows() {
  await loadFeat();
  const list = (await api("workflows")).body;
  const f = (w) => el("form", { onsubmit: async (e) => { e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)); d.active = !!d.active;
      const r = await send(w ? `workflows/${w.id}` : "workflows", d, w ? "PATCH" : "POST"); r.ok ? (toast("Saved"), workflows()) : alertErr(r); } },
    el("div", { class: "row" }, el("input", { name: "name", placeholder: "Workflow name", value: w?.name ?? "", required: true }), el("select", { name: "trigger" }, FEAT.triggers.map((t) => opt(t, t, w?.trigger))),
      el("label", {}, el("input", { type: "checkbox", name: "active", checked: w ? !!w.active : true }), " active")),
    el("textarea", { name: "steps", style: "min-height:200px;width:100%;font-family:monospace;font-size:12px" }, w ? JSON.stringify(JSON.parse(w.steps_json), null, 2) : WF_EXAMPLE),
    el("button", { class: "primary" }, w ? "Save" : "Create"));
  const runs = async (w, box) => { const r = (await api(`workflows/${w.id}/runs`)).body; box.replaceChildren(tbl(["Run", "Contact", "Status", "Steps"], r.map((x) => el("tr", {}, el("td", {}, `#${x.id} ${when(x.created_at)}`), el("td", {}, x.contact_name || x.contact_phone || x.contact_id), el("td", {}, x.status), el("td", {}, el("code", {}, JSON.parse(x.log_json).map((l) => `${l.i}:${l.type ?? ""}=${l.note ?? l.error}`).join(" · "))))))); };
  app.replaceChildren(el("h1", {}, "Workflows"), el("p", { class: "muted" }, "Steps run in order. Types: send {text | template_id}, assign {team | user_id}, set_field {field, value}, tag {name}, wait {minutes}, branch {if:{field, op: eq|neq|contains|empty|gt|lt, value}, goto: step index}, http {url, method}, close {category}, stop. Fields: any contact field, body (the message), tag."),
    flagNote(FEAT.workflow_http, "HTTP request step (WORKFLOW_HTTP_ENABLED)"), el("div", { class: "card" }, el("h3", {}, "New workflow"), f()),
    list.map((w) => { const box = el("div"); return el("details", { class: "card" }, el("summary", {}, `${w.active ? "🟢" : "⚪"} ${w.name} · ${w.trigger} · ${w.runs} runs`), f(w),
      el("div", { class: "row" }, el("input", { placeholder: "Contact ID to test", id: `t${w.id}`, style: "width:150px" }), el("button", { onclick: async () => { const r = await send(`workflows/${w.id}/test`, { contact_id: Number($(`#t${w.id}`).value) }); r.ok ? (toast("Run #" + r.body.run_id), runs(w, box)) : alertErr(r); } }, "▶ Test run"),
        el("button", { onclick: () => runs(w, box) }, "Show runs"), el("button", { class: "danger", onclick: async () => { await api(`workflows/${w.id}`, { method: "DELETE" }); workflows(); } }, "Delete")), box); }));
}
async function kb() {
  await loadFeat();
  const list = (await api("kb")).body;
  app.replaceChildren(el("h1", {}, "Knowledge base"), el("p", { class: "muted" }, "Used by ✨ Draft in the composer and by the AI agent, which answers only from these articles and hands off to your team otherwise."),
    flagNote(FEAT.ai, "AI (AI_ENABLED + AI_API_KEY)"), flagNote(FEAT.ai_agent, "AI agent auto-replies (AI_AGENT_ENABLED)"),
    el("form", { class: "card", onsubmit: async (e) => { e.preventDefault(); const r = await send("kb", Object.fromEntries(new FormData(e.target))); r.ok ? kb() : alertErr(r); } },
      el("input", { name: "title", placeholder: "Title (e.g. Opening hours)", required: true }), el("textarea", { name: "body", placeholder: "Facts the AI may use", required: true, style: "min-height:100px;width:100%" }), el("button", { class: "primary" }, "Add article")),
    el("form", { class: "card row", onsubmit: async (e) => { e.preventDefault(); const r = await send("kb/import", { url: e.target.url.value }); r.ok ? kb() : alertErr(r); } },
      el("input", { name: "url", placeholder: "https://your-site/faq (KB_URL_IMPORT=1)", style: "flex:1" }), el("button", {}, "Import page")),
    list.map((a) => el("details", { class: "card" }, el("summary", {}, a.title, a.source_url ? " 🔗" : ""), el("p", { style: "white-space:pre-wrap" }, a.body.slice(0, 3000)),
      el("button", { class: "danger", onclick: async () => { await api(`kb/${a.id}`, { method: "DELETE" }); kb(); } }, "Delete"))));
}
async function integrations() {
  await loadFeat();
  const [log, ret] = await Promise.all([api("sync"), api("retention")]).then((r) => r.map((x) => x.body));
  const push = (t) => el("button", { onclick: async () => { const r = await send(`sync/${t}`, { limit: 200 }); r.ok ? (toast(`${t}: ${JSON.stringify(r.body.results)}${r.body.live ? "" : " (dry run)"}`), integrations()) : alertErr(r); } }, `Push contacts to ${t}`);
  app.replaceChildren(el("h1", {}, "Sync & channels"),
    el("div", { class: "card" }, el("h3", {}, "Google Sheets & HubSpot"), flagNote(FEAT.sheets, "Google Sheets sync (SHEETS_SYNC_ENABLED + SHEETS_WEBHOOK_URL)"), flagNote(FEAT.hubspot, "HubSpot sync (HUBSPOT_SYNC_ENABLED + HUBSPOT_TOKEN)"),
      el("p", { class: "muted" }, "When on, contacts sync automatically on create/update. When off, the buttons only log a dry run so you can check the data."), el("div", { class: "row" }, push("sheets"), push("hubspot")),
      tbl(["When", "Target", "Contact", "Status", "Detail"], log.slice(0, 50).map((l) => el("tr", {}, el("td", {}, when(l.created_at)), el("td", {}, l.target), el("td", {}, l.contact_id), el("td", {}, l.status), el("td", {}, el("code", {}, (l.detail || "").slice(0, 120))))))),
    el("div", { class: "card" }, el("h3", {}, "Telegram"), flagNote(FEAT.telegram, "Telegram inbound (TELEGRAM_ENABLED + TELEGRAM_WEBHOOK_SECRET)"), flagNote(FEAT.telegram_live, "Real Telegram sends (also needs SEND_MODE=live + TELEGRAM_BOT_TOKEN)"),
      el("p", { class: "muted" }, "Webhook URL: ", el("code", {}, (window.CRM_PUBLIC_URL || location.origin) + "/telegram/webhook"), ". Telegram chats appear in the inbox like WhatsApp ones (text only).")),
    el("div", { class: "card" }, el("h3", {}, "Data retention (GDPR)"), el("form", { class: "row", onsubmit: async (e) => { e.preventDefault(); const r = await send("retention", { days: e.target.days.value }, "PUT"); r.ok ? toast(`Saved. Cleared ${r.body.cleared} old messages.`) : alertErr(r); } },
      el("span", {}, "Clear message text and media older than"), el("input", { name: "days", type: "number", min: 0, value: ret.days, style: "width:80px" }), el("span", {}, "days (0 = keep)"), el("button", { class: "primary" }, "Save"))));
}
