import { closeBlocked } from "./productivity.js";
import { scoreOnClose } from "./scoring.js";
import { Env, json, list } from "./env.js";
import { User } from "./auth.js";
import { sendToContact, Outbound, SendResult } from "./send.js";
import { emit } from "./connectors.js";
import { cfg } from "./advanced/config.js";
import { chat } from "./advanced/ai.js";

/**
 * respond.io-style features (round 8): Click-to-WhatsApp ad attribution, AI composer, teams + routing + closing categories,
 * GDPR export/erase/retention, event-triggered workflows, AI agent with knowledge base + handoff, Google Sheets / HubSpot sync,
 * and Telegram as a second channel. Every external or AI call is off unless its flag is set; sends stay simulated unless SEND_MODE=live.
 */
const on = (v: unknown) => /^(1|true|yes|on)$/i.test(String(v ?? ""));
const setting = async (env: Env, key: string) => (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>())?.value;
const putSetting = (env: Env, key: string, value: string) => env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value).run();
const activity = (env: Env, contactId: number | null, who: string, action: string, detail: unknown) =>
  env.DB.prepare("INSERT INTO activity (contact_id, user_email, action, detail) VALUES (?, ?, ?, ?)").bind(contactId, who, action, JSON.stringify(detail)).run();
const s = (x: unknown, n = 500) => (typeof x === "string" && x ? x.slice(0, n) : null);

// ---------- 1. Click-to-WhatsApp ad attribution ----------
/** Stores the ad referral Meta attaches to the first message from a CTWA ad, and stamps the contact's first source. */
export async function recordReferral(env: Env, contactId: number, m: any) {
  const r = m?.referral;
  if (!r || typeof r !== "object") return;
  await env.DB.prepare("INSERT INTO ad_referrals (contact_id, source_type, source_id, source_url, headline, body, ctwa_clid) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(contactId, s(r.source_type, 30), s(r.source_id, 100), s(r.source_url), s(r.headline, 300), s(r.body, 1000), s(r.ctwa_clid, 300)).run();
  await env.DB.prepare("UPDATE contacts SET source = COALESCE(source, ?), ad_id = COALESCE(ad_id, ?), ad_headline = COALESCE(ad_headline, ?) WHERE id = ?")
    .bind(r.source_type === "ad" ? "ctwa_ad" : s(r.source_type, 30) ?? "referral", s(r.source_id, 100), s(r.headline, 300), contactId).run();
}

// ---------- 2. AI helpers (composer + agent) ----------
const AI_OFF = "AI is off. Set AI_ENABLED=1 and AI_API_KEY (any OpenAI-compatible API) in .env to use it.";
const words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
/** Simple keyword retrieval over the knowledge base: top articles by word overlap. */
export async function retrieve(env: Env, query: string, k = 3) {
  const q = words(query);
  const all = (await env.DB.prepare("SELECT id, title, body FROM kb_articles").all<any>()).results;
  return all.map((a) => ({ a, score: [...words(a.title + " " + a.body)].filter((w) => q.has(w)).length }))
    .filter((x) => x.score > 0).sort((x, y) => y.score - x.score).slice(0, k).map((x) => x.a);
}
const history = async (env: Env, contactId: number, n = 12) =>
  ((await env.DB.prepare("SELECT direction, body FROM messages WHERE contact_id = ? AND body IS NOT NULL ORDER BY id DESC LIMIT ?").bind(contactId, n).all<any>()).results)
    .reverse().map((m) => `${m.direction === "in" ? "Customer" : "Agent"}: ${m.body}`).join("\n");

const COMPOSE: Record<string, (b: any) => string> = {
  tone: (b) => `Rewrite the message in a ${String(b.tone || "friendly").slice(0, 30)} tone. Keep the meaning and language.`,
  translate: (b) => `Translate the message into ${String(b.lang || "English").slice(0, 30)}. Keep names, numbers and links.`,
  grammar: () => "Fix spelling and grammar only. Keep the wording and language.",
  shorter: () => "Make the message shorter and clearer.",
};
async function compose(env: Env, b: any) {
  if (!cfg.aiEnabled) return json({ error: AI_OFF }, 501);
  const text = String(b.text ?? "").slice(0, 4000);
  if (b.action === "draft") {
    const cid = Number(b.contact_id);
    const conv = await history(env, cid);
    const kb = await retrieve(env, conv.split("\n").slice(-3).join(" "));
    const out = await chat([{ role: "system", content: "You draft WhatsApp replies for a business agent. Use only the knowledge base facts when stating facts; if unsure, ask a clarifying question. Reply with the message text only, short and polite, in the customer's language." },
      { role: "user", content: `Knowledge base:\n${kb.map((a) => `# ${a.title}\n${a.body}`).join("\n\n").slice(0, 6000) || "(empty)"}\n\nConversation:\n${conv}\n\nAgent notes for the draft: ${text || "(none)"}` }]);
    return json({ text: out, sources: kb.map((a) => a.title) });
  }
  const instr = COMPOSE[b.action];
  if (!instr || !text) return json({ error: "action (tone|translate|grammar|shorter|draft) and text are required" }, 400);
  return json({ text: await chat([{ role: "system", content: instr(b) + " Reply with the rewritten message only." }, { role: "user", content: text }]) });
}

const HUMAN = /\b(human|agent|person|staff|representative|real person|talk to (someone|somebody))\b/i;
/** AI agent: answers inbound messages from the knowledge base and hands off to staff. Off unless AI_AGENT_ENABLED=1 and AI is configured. */
export async function agentReply(env: Env, contactId: number, body: string | null, ctx?: ExecutionContext): Promise<boolean> {
  if (!on(env.AI_AGENT_ENABLED) || !cfg.aiEnabled || !body) return false;
  const c = await env.DB.prepare("SELECT assigned_to FROM contacts WHERE id = ?").bind(contactId).first<any>();
  if (!c || c.assigned_to || (await setting(env, `agent_off:${contactId}`))) return false; // a person owns this chat
  let reply = "", handoff = HUMAN.test(body), reason = handoff ? "customer asked for a person" : "";
  if (!handoff) {
    const kb = await retrieve(env, body);
    try {
      const out = JSON.parse(await chat([{ role: "system", content: `You are a customer support AI for a business on WhatsApp. Answer ONLY using the knowledge base below. Never invent prices, policies or promises. If the answer is not in the knowledge base, the customer is upset, or they want to buy/book/complain, set handoff to true. Reply in the customer's language, under 80 words. Respond as JSON: {"reply": string, "handoff": boolean, "reason": string}.\n\nKnowledge base:\n${kb.map((a) => `# ${a.title}\n${a.body}`).join("\n\n").slice(0, 8000) || "(empty)"}` },
        { role: "user", content: await history(env, contactId) }], undefined, true));
      reply = String(out.reply ?? "").slice(0, 1000); handoff = !!out.handoff || !reply; reason = String(out.reason ?? "").slice(0, 200);
    } catch (e) { handoff = true; reason = "AI error: " + (e as Error).message.slice(0, 150); }
  }
  if (handoff) {
    await putSetting(env, `agent_off:${contactId}`, new Date().toISOString());
    const team = s(env.AGENT_HANDOFF_TEAM, 60);
    if (!(team && (await assignTeam(env, contactId, team)))) await teamRoute(env, contactId, body);
    await activity(env, contactId, "AI agent", "agent_handoff", { reason });
    reply = String((await setting(env, "agent_handoff_message")) ?? "Thanks! I'm connecting you with our team, someone will reply shortly.");
  }
  const r = await sendToContact(env, contactId, { text: reply }, { label: "AI agent" }, undefined, ctx);
  await activity(env, contactId, "AI agent", "agent_reply", { status: r.status, handoff });
  return true;
}

// ---------- 3. Teams, routing, closing categories ----------
async function leastBusy(env: Env, teamId: number) {
  return (await env.DB.prepare(`SELECT u.id FROM team_members tm JOIN admin_users u ON u.id = tm.user_id AND u.disabled = 0 WHERE tm.team_id = ?
    ORDER BY (SELECT COUNT(*) FROM contacts c WHERE c.assigned_to = u.id AND c.closed = 0), u.id LIMIT 1`).bind(teamId).first<{ id: number }>())?.id ?? null;
}
/** Puts a contact in a team (by id or name) and assigns its least-busy member. */
export async function assignTeam(env: Env, contactId: number, team: number | string) {
  const t = await env.DB.prepare("SELECT id FROM teams WHERE id = ? OR name = ? COLLATE NOCASE").bind(Number(team) || 0, String(team)).first<{ id: number }>();
  if (!t) return false;
  await env.DB.prepare("UPDATE contacts SET team_id = ?, assigned_to = ? WHERE id = ?").bind(t.id, await leastBusy(env, t.id), contactId).run();
  return true;
}
/** Team routing for a new inbound message: keep the current team, else match team keywords, else the default team. False when no teams exist. */
export async function teamRoute(env: Env, contactId: number, body: string | null) {
  const teams = (await env.DB.prepare("SELECT id, keywords, is_default FROM teams ORDER BY id").all<any>()).results;
  if (!teams.length) return false;
  const c = await env.DB.prepare("SELECT team_id, assigned_to FROM contacts WHERE id = ?").bind(contactId).first<any>();
  if (!c) return false;
  const text = (body ?? "").toLowerCase();
  const team = c.team_id ?? teams.find((t) => list(t.keywords).some((k) => text.includes(k.toLowerCase())))?.id ?? teams.find((t) => t.is_default)?.id;
  if (!team) return false;
  const assignee = c.assigned_to ?? (await leastBusy(env, team));
  await env.DB.prepare("UPDATE contacts SET team_id = ?, assigned_to = ? WHERE id = ?").bind(team, assignee, contactId).run();
  return true;
}

// ---------- 4. GDPR ----------
const contactTables = async (env: Env) => (await env.DB.prepare(`SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) p
  WHERE m.type = 'table' AND p.name = 'contact_id' ORDER BY m.name`).all<{ name: string }>()).results.map((r) => r.name);
/** Everything stored about one contact, as JSON. */
export async function exportContact(env: Env, id: number) {
  const contact = await env.DB.prepare("SELECT * FROM contacts WHERE id = ?").bind(id).first();
  if (!contact) return null;
  const out: Record<string, unknown> = { exported_at: new Date().toISOString(), contact };
  for (const t of await contactTables(env)) out[t] = (await env.DB.prepare(`SELECT * FROM "${t}" WHERE contact_id = ?`).bind(id).all()).results;
  return out;
}
/** Right to erasure: deletes the contact's records and anonymises the contact row (kept so IDs in reports stay valid). */
export async function eraseContact(env: Env, id: number, by: string) {
  if (!(await env.DB.prepare("SELECT 1 FROM contacts WHERE id = ?").bind(id).first())) return false;
  let pending = await contactTables(env);
  for (let pass = 0; pending.length && pass < 6; pass++) { // retry order until child rows referencing other rows are gone
    const failed: string[] = [];
    for (const t of pending) await env.DB.prepare(`DELETE FROM "${t}" WHERE contact_id = ?`).bind(id).run().catch(() => failed.push(t));
    pending = failed;
  }
  if (pending.length) throw new Error("Could not erase: " + pending.join(", "));
  await env.DB.prepare(`UPDATE contacts SET name = NULL, phone = NULL, username = NULL, email = NULL, company = NULL, notes = NULL, ad_headline = NULL,
    close_note = NULL, wa_user_id = 'erased-' || id, blocked = 1, opted_out = 1, closed = 1 WHERE id = ?`).bind(id).run();
  await env.DB.prepare("DELETE FROM settings WHERE value = ? AND key LIKE 'alias:%' OR key IN (?, ?)").bind(String(id), `agent_off:${id}`, `hs:${id}`).run();
  await activity(env, id, by, "gdpr_erase", {});
  return true;
}
let lastPurge = 0;
/** Data retention: clears message text and media older than setting retention_days (0/empty = keep forever). Runs at most hourly. */
export async function purgeOld(env: Env) {
  if (Date.now() - lastPurge < 3600_000) return 0;
  lastPurge = Date.now();
  const days = Number(await setting(env, "retention_days")) || 0;
  if (days <= 0) return 0;
  return (await env.DB.prepare("UPDATE messages SET body = NULL, raw_json = NULL, media_id = NULL WHERE created_at < datetime('now', ?) AND (body IS NOT NULL OR raw_json IS NOT NULL OR media_id IS NOT NULL)")
    .bind(`-${Math.floor(days)} days`).run()).meta.changes;
}

// ---------- 5. Workflows ----------
type Step = { type: string; [k: string]: any };
export const TRIGGERS = ["contact.created", "message.received", "stage.changed", "tag.added", "field.updated", "conversation.closed"];
const SET_FIELDS = ["name", "email", "company", "notes", "stage", "deal_value", "close_category", "follow_up_at"];
let depth = 0;
/** Maps app events to workflow triggers and starts matching active workflows. Called from emit(). */
export async function onEvent(env: Env, ctx: ExecutionContext | undefined, event: string, data: any) {
  const cid = Number(data?.contact_id);
  if (!cid || depth > 2) return; // guard against workflows triggering each other forever
  const triggers = [event];
  if (event === "contact.updated" && Array.isArray(data.changed)) triggers.push(data.changed.includes("stage") ? "stage.changed" : "field.updated");
  const wfs = (await env.DB.prepare(`SELECT id FROM workflows WHERE active = 1 AND trigger IN (${triggers.map(() => "?").join(",")})`).bind(...triggers).all<{ id: number }>()).results;
  for (const w of wfs) await startRun(env, w.id, cid, data, ctx);
  if (["contact.created", "contact.updated"].includes(event)) await autoSync(env, cid);
}
export async function startRun(env: Env, workflowId: number, contactId: number, data: unknown, ctx?: ExecutionContext) {
  const r = await env.DB.prepare("INSERT INTO workflow_runs (workflow_id, contact_id, data_json) VALUES (?, ?, ?) RETURNING id").bind(workflowId, contactId, JSON.stringify(data ?? {}).slice(0, 5000)).first<{ id: number }>();
  await runSteps(env, r!.id, ctx);
  return r!.id;
}
function test(cond: any, c: any, data: any, tags: string[]) {
  const f = String(cond?.field ?? ""), v = String(cond?.value ?? "").toLowerCase();
  const actual = f === "body" ? String(data?.body ?? "") : f === "answer" ? String(data?.answer ?? "") : f === "tag" ? tags.join(",") : String(c[f] ?? "");
  const a = actual.toLowerCase();
  switch (cond?.op) {
    case "eq": return a === v;
    case "neq": return a !== v;
    case "contains": return f === "tag" ? tags.map((t) => t.toLowerCase()).includes(v) : a.includes(v);
    case "empty": return !a;
    case "gt": return Number(actual) > Number(cond.value);
    case "lt": return Number(actual) < Number(cond.value);
    default: return false;
  }
}
/** Executes steps until the end, a wait, or a stop. Branch jumps to step index `goto` when its condition is true. */
export async function runSteps(env: Env, runId: number, ctx?: ExecutionContext) {
  const db = env.DB;
  const run = await db.prepare("SELECT r.*, w.steps_json FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id WHERE r.id = ?").bind(runId).first<any>();
  if (!run) return;
  const steps: Step[] = JSON.parse(run.steps_json), log: unknown[] = JSON.parse(run.log_json), data = JSON.parse(run.data_json ?? "{}");
  let i = run.step, status = "done", resume: string | null = null;
  depth++;
  try {
    for (let guard = 0; i < steps.length && guard < 100; guard++) {
      const st = steps[i], c = await db.prepare("SELECT * FROM contacts WHERE id = ?").bind(run.contact_id).first<any>();
      if (!c) { status = "failed"; log.push({ i, error: "contact gone" }); break; }
      const tags = (await db.prepare("SELECT t.name FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = ?").bind(c.id).all<any>()).results.map((t) => t.name);
      let note: unknown = "ok", next = i + 1;
      switch (st.type) {
        case "send": { const r: SendResult = await sendToContact(env, c.id, st.template_id ? { template_id: Number(st.template_id), params: st.params } : { text: String(st.text ?? "").replace(/\{\{name\}\}/g, c.name ?? "") }, { label: "Workflow" }, undefined, ctx); note = r.ok ? r.status : r.error; break; }
        case "assign": note = st.team ? ((await assignTeam(env, c.id, st.team)) ? "team " + st.team : "no such team")
          : (await db.prepare("UPDATE contacts SET assigned_to = ? WHERE id = ?").bind(st.user_id ? Number(st.user_id) : null, c.id).run(), "user " + (st.user_id ?? "none")); break;
        case "set_field": if (!SET_FIELDS.includes(st.field)) { note = "field not allowed"; break; }
          await db.prepare(`UPDATE contacts SET ${st.field} = ? WHERE id = ?`).bind(st.value ?? null, c.id).run();
          await emit(env, ctx, "contact.updated", { contact_id: c.id, changed: [st.field], by: "workflow" }); break;
        case "tag": await db.batch([db.prepare("INSERT INTO tags (name) VALUES (?) ON CONFLICT(name) DO NOTHING").bind(String(st.name).slice(0, 40)),
          db.prepare("INSERT OR IGNORE INTO contact_tags (contact_id, tag_id) SELECT ?, id FROM tags WHERE name = ?").bind(c.id, String(st.name).slice(0, 40))]); break;
        case "wait": resume = new Date(Date.now() + Math.max(1, Number(st.minutes) || 1) * 60_000).toISOString(); status = "waiting"; next = i + 1; break;
        case "branch": { const ok = test(st.if, c, data, tags); note = ok ? "true" : "false"; if (ok && Number.isInteger(st.goto)) next = st.goto; break; }
        case "http": note = await httpStep(env, st, c, data); break;
        case "close": await db.prepare("UPDATE contacts SET closed = 1, close_category = COALESCE(?, close_category) WHERE id = ?").bind(s(st.category, 60), c.id).run(); break;
        case "ask": { // chatbot question: text or buttons/list; waits for the reply (see resumeAsk)
          const opts = askOptions(st);
          const r: SendResult = await sendToContact(env, c.id, opts.length ? { interactive: String(st.text ?? "").replace(/\{\{name\}\}/g, c.name ?? ""), options: opts, ids: opts.map((_, k) => `ask_${i}_${k}`) }
            : { text: String(st.text ?? "").replace(/\{\{name\}\}/g, c.name ?? "") }, { label: "Chatbot" }, undefined, ctx);
          note = r.ok ? "asked" : r.error;
          if (r.ok) { status = "asking"; next = i; resume = new Date(Date.now() + Math.max(1, Number(st.timeout_minutes) || 1440) * 60_000).toISOString(); }
          break;
        }
        case "stop": next = steps.length; break;
        default: note = "unknown step";
      }
      log.push({ i, type: st.type, note, at: new Date().toISOString() });
      i = next;
      if (status === "waiting" || status === "asking") break;
    }
  } catch (e) { status = "failed"; log.push({ i, error: (e as Error).message.slice(0, 200) }); }
  finally { depth--; }
  await db.prepare("UPDATE workflow_runs SET step = ?, status = ?, resume_at = ?, log_json = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(i, status === "waiting" && i >= steps.length ? "done" : status, resume, JSON.stringify(log.slice(-100)), runId).run();
}
async function httpStep(env: Env, st: Step, c: any, data: unknown) {
  if (!/^https?:\/\//.test(String(st.url ?? ""))) return "bad url";
  if (!on(env.WORKFLOW_HTTP_ENABLED)) return "skipped (WORKFLOW_HTTP_ENABLED is off)";
  try {
    const r = await fetch(st.url, { method: st.method === "GET" ? "GET" : "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10_000),
      body: st.method === "GET" ? undefined : JSON.stringify({ contact: { id: c.id, name: c.name, phone: c.phone, email: c.email, stage: c.stage }, data }) });
    return `HTTP ${r.status}`;
  } catch (e) { return "error: " + (e as Error).message.slice(0, 100); }
}
const askOptions = (st: Step) => (Array.isArray(st.options) ? st.options : String(st.options ?? "").split("|")).map((o: unknown) => String(o).trim()).filter(Boolean).slice(0, 10);
/** Inbound hook: a reply to a chatbot "ask" step. Saves the answer, follows the option's path and continues the run. True = handled. */
export async function resumeAsk(env: Env, contactId: number, m: any, body: string | null, ctx?: ExecutionContext): Promise<boolean> {
  const db = env.DB;
  const run = await db.prepare("SELECT r.*, w.steps_json FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id WHERE r.contact_id = ? AND r.status = 'asking' ORDER BY r.id DESC LIMIT 1").bind(contactId).first<any>();
  if (!run) return false;
  // Skip the message that started this run: the question was sent after it arrived.
  const ids = await db.prepare("SELECT (SELECT id FROM messages WHERE contact_id = ?1 AND wa_message_id = ?2) AS inb, (SELECT MAX(id) FROM messages WHERE contact_id = ?1 AND direction = 'out') AS out").bind(contactId, String(m?.id ?? "")).first<any>();
  if (ids?.inb && ids?.out && ids.out > ids.inb) return false;
  const steps: Step[] = JSON.parse(run.steps_json), st = steps[run.step], opts = st ? askOptions(st) : [];
  const replyId = String(m?.interactive?.button_reply?.id ?? m?.interactive?.list_reply?.id ?? "");
  const text = String(body ?? "").trim();
  let idx = replyId.startsWith(`ask_${run.step}_`) ? Number(replyId.split("_")[2]) : opts.findIndex((o) => o.toLowerCase() === text.toLowerCase());
  if (idx < 0 && /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= opts.length) idx = Number(text) - 1;
  if (opts.length && idx < 0 && st?.retry) { await sendToContact(env, contactId, { interactive: String(st.retry), options: opts, ids: opts.map((_, k) => `ask_${run.step}_${k}`) }, { label: "Chatbot" }, undefined, ctx); return true; }
  const answer = idx >= 0 ? opts[idx] : text.slice(0, 500);
  const data = { ...JSON.parse(run.data_json ?? "{}"), answer, [`answer_${run.step}`]: answer };
  if (st?.save_to) {
    if (SET_FIELDS.includes(st.save_to)) await db.prepare(`UPDATE contacts SET ${st.save_to} = ? WHERE id = ?`).bind(answer, contactId).run();
    else if (/^[\w.-]{1,40}$/.test(st.save_to)) await db.prepare("UPDATE contacts SET custom_json = json_set(COALESCE(custom_json, '{}'), ?, ?) WHERE id = ?").bind(`$."${st.save_to}"`, answer, contactId).run();
  }
  const go = idx >= 0 && Array.isArray(st?.gotos) && Number.isInteger(st.gotos[idx]) ? st.gotos[idx] : run.step + 1;
  await db.prepare("UPDATE workflow_runs SET step = ?, status = 'running', data_json = ?, log_json = json_insert(log_json, '$[#]', json(?)) WHERE id = ?")
    .bind(go, JSON.stringify(data).slice(0, 5000), JSON.stringify({ i: run.step, type: "reply", note: answer }), run.id).run();
  await runSteps(env, run.id, ctx);
  return true;
}
/** Resumes runs whose wait has passed. Called from the background tick. */
export async function resumeWorkflows(env: Env, ctx?: ExecutionContext) {
  const due = (await env.DB.prepare("UPDATE workflow_runs SET status = 'running' WHERE id IN (SELECT id FROM workflow_runs WHERE status = 'waiting' AND resume_at <= ? LIMIT 50) RETURNING id")
    .bind(new Date().toISOString()).all<{ id: number }>()).results;
  const timedOut = (await env.DB.prepare("UPDATE workflow_runs SET status = 'running', step = step + 1 WHERE id IN (SELECT id FROM workflow_runs WHERE status = 'asking' AND resume_at <= ? LIMIT 50) RETURNING id")
    .bind(new Date().toISOString()).all<{ id: number }>()).results;
  for (const r of [...due, ...timedOut]) await runSteps(env, r.id, ctx);
  return due.length + timedOut.length;
}

// ---------- 6. Google Sheets + HubSpot sync ----------
const row = (c: any) => ({ id: c.id, name: c.name, phone: c.phone, email: c.email, company: c.company, stage: c.stage, source: c.source, deal_value: c.deal_value, channel: c.channel, created_at: c.created_at });
const syncOn = (env: Env, t: string) => t === "sheets" ? on(env.SHEETS_SYNC_ENABLED) && !!env.SHEETS_WEBHOOK_URL : t === "hubspot" ? on(env.HUBSPOT_SYNC_ENABLED) && !!env.HUBSPOT_TOKEN : false;
/** Pushes one contact. When the target's flag is off it only records a dry-run entry with the payload. */
export async function syncContact(env: Env, target: string, contactId: number) {
  const c = await env.DB.prepare("SELECT * FROM contacts WHERE id = ?").bind(contactId).first<any>();
  if (!c || String(c.wa_user_id).startsWith("erased-")) return "skipped";
  const log = (status: string, detail: unknown) => env.DB.prepare("INSERT INTO sync_log (target, contact_id, status, detail) VALUES (?, ?, ?, ?)").bind(target, contactId, status, JSON.stringify(detail).slice(0, 2000)).run();
  if (!syncOn(env, target)) { await log("dry_run", row(c)); return "dry_run"; }
  try {
    if (target === "sheets") { // Google Apps Script web app that appends/updates a row (see docs/RESPOND_FEATURES.md)
      const r = await fetch(String(env.SHEETS_WEBHOOK_URL), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(row(c)), signal: AbortSignal.timeout(10_000) });
      await log(r.ok ? "ok" : "failed", { http: r.status }); return r.ok ? "ok" : "failed";
    }
    const hsId = await setting(env, `hs:${c.id}`), [first, ...rest] = String(c.name ?? "").split(" ");
    const properties = { firstname: first || undefined, lastname: rest.join(" ") || undefined, phone: c.phone ? "+" + c.phone : undefined, email: c.email || undefined, company: c.company || undefined };
    const r = await fetch(`https://api.hubapi.com/crm/v3/objects/contacts${hsId ? "/" + hsId : ""}`, { method: hsId ? "PATCH" : "POST", signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${env.HUBSPOT_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ properties }) });
    const j = (await r.json().catch(() => ({}))) as any;
    if (r.ok && j.id && !hsId) await putSetting(env, `hs:${c.id}`, String(j.id));
    await log(r.ok ? "ok" : "failed", { http: r.status, id: j.id, error: j.message }); return r.ok ? "ok" : "failed";
  } catch (e) { await log("failed", { error: (e as Error).message }); return "failed"; }
}
async function autoSync(env: Env, contactId: number) {
  for (const t of ["sheets", "hubspot"]) if (syncOn(env, t)) await syncContact(env, t, contactId); // no dry-run noise on every event
}

// ---------- 7. Telegram channel ----------
const tgLive = (env: Env) => on(env.TELEGRAM_ENABLED) && env.SEND_MODE === "live" && !!env.TELEGRAM_BOT_TOKEN;
/** Inbound Telegram bot webhook (POST /telegram/webhook). Off (404) unless TELEGRAM_ENABLED=1; checks the secret header. Returns the contact id when a message was saved. */
export async function telegramWebhook(req: Request, env: Env, ctx?: ExecutionContext): Promise<{ res: Response; contactId?: number; body?: string | null }> {
  if (!on(env.TELEGRAM_ENABLED) || req.method !== "POST") return { res: new Response("Not found", { status: 404 }) };
  if (!env.TELEGRAM_WEBHOOK_SECRET || req.headers.get("x-telegram-bot-api-secret-token") !== env.TELEGRAM_WEBHOOK_SECRET) return { res: new Response("Forbidden", { status: 403 }) };
  const u = (await req.json().catch(() => ({}))) as any, m = u.message ?? u.edited_message;
  if (!m?.chat?.id || m.chat.type !== "private") return { res: new Response("OK") };
  const db = env.DB, chatId = String(m.chat.id), body = s(m.text ?? m.caption, 8000);
  const name = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ").slice(0, 200) || null, at = new Date((Number(m.date) || Date.now() / 1000) * 1000).toISOString();
  const c = await db.prepare(`INSERT INTO contacts (phone_number_id, wa_user_id, name, username, channel, source) VALUES ('telegram', ?, ?, ?, 'telegram', 'telegram')
    ON CONFLICT(phone_number_id, wa_user_id) DO UPDATE SET name = COALESCE(name, excluded.name) RETURNING id`).bind(chatId, name, s(m.from?.username, 200)).first<{ id: number }>();
  const ins = await db.prepare(`INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, sent_at, raw_json) VALUES (?, 'telegram', ?, 'in', ?, ?, ?, ?)
    ON CONFLICT(phone_number_id, wa_message_id) DO NOTHING`).bind(c!.id, `tg.${chatId}.${m.message_id}`, m.text ? "text" : "other", body, at, JSON.stringify(m).slice(0, 20000)).run();
  if (!ins.meta.changes) return { res: new Response("OK") };
  await db.prepare("UPDATE contacts SET last_message_at = ?1, last_inbound_at = ?1, closed = 0 WHERE id = ?2").bind(at, c!.id).run();
  await emit(env, ctx, "message.received", { contact_id: c!.id, channel: "telegram", body });
  return { res: new Response("OK"), contactId: c!.id, body };
}
/** Outbound for Telegram contacts (text only; no 24h window). Simulated unless TELEGRAM_ENABLED=1 and SEND_MODE=live. */
export async function sendTelegram(env: Env, c: any, out: Outbound, by: { userId?: number; label: string }, ctx?: ExecutionContext): Promise<SendResult> {
  const text = "text" in out ? String(out.text ?? "").trim().slice(0, 4096) : "";
  if (!text) return { ok: false, status: "error", error: "Telegram contacts can only receive text messages here" };
  let id = `sim.${crypto.randomUUID()}`, status = "simulated", error: string | null = null;
  if (tgLive(env)) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: c.wa_user_id, text }), signal: AbortSignal.timeout(15_000) });
      const j = (await r.json().catch(() => ({}))) as any;
      if (j.ok) { id = `tg.${c.wa_user_id}.out.${j.result.message_id}`; status = "sent"; } else { status = "failed"; error = String(j.description ?? `HTTP ${r.status}`).slice(0, 300); }
    } catch (e) { status = "failed"; error = (e as Error).message.slice(0, 300); }
  }
  const row = await env.DB.prepare(`INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, status, error, sent_by, sent_at) VALUES (?, 'telegram', ?, 'out', 'text', ?, ?, ?, ?, ?) RETURNING id`)
    .bind(c.id, id, text, status, error, by.userId ?? null, new Date().toISOString()).first<{ id: number }>();
  await env.DB.prepare("UPDATE contacts SET last_message_at = ? WHERE id = ?").bind(new Date().toISOString(), c.id).run();
  if (status !== "failed") await emit(env, ctx, "message.sent", { contact_id: c.id, message_id: row!.id, type: "text", body: text, by: by.label, channel: "telegram" });
  return status === "failed" ? { ok: false, status, error: error!, id: row!.id } : { ok: true, status, id: row!.id };
}

// ---------- API (session auth) ----------
export async function respondApi(req: Request, env: Env, user: User, path: string[], ctx: ExecutionContext): Promise<Response | null> {
  const db = env.DB, M = req.method, isAdmin = user.role === "admin", q = new URL(req.url).searchParams;
  const [res, idStr, sub] = path, id = Number(idStr);
  const b = async () => ((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>;
  const adminOnly = () => json({ error: "admin_only" }, 403);

  if (res === "features" && M === "GET") return json({ ai: cfg.aiEnabled, ai_agent: on(env.AI_AGENT_ENABLED) && cfg.aiEnabled, workflow_http: on(env.WORKFLOW_HTTP_ENABLED),
    sheets: syncOn(env, "sheets"), hubspot: syncOn(env, "hubspot"), telegram: on(env.TELEGRAM_ENABLED), telegram_live: tgLive(env), triggers: TRIGGERS });

  if (res === "ads" && M === "GET") {
    const since = `-${Math.min(Number(q.get("days")) || 90, 3650)} days`;
    const ads = (await db.prepare(`SELECT COALESCE(r.source_id, '(no id)') AS ad_id, MAX(r.headline) AS headline, MAX(r.source_type) AS source_type, MAX(r.source_url) AS source_url,
        COUNT(*) AS leads,
        SUM(CASE WHEN EXISTS (SELECT 1 FROM messages m WHERE m.contact_id = r.contact_id AND m.direction = 'out') THEN 1 ELSE 0 END) AS replied,
        SUM(CASE WHEN c.stage = 'customer' THEN 1 ELSE 0 END) AS customers,
        ROUND(SUM(CASE WHEN c.stage = 'customer' THEN COALESCE(c.deal_value, 0) ELSE 0 END), 2) AS revenue, MIN(r.created_at) AS first_at, MAX(r.created_at) AS last_at
      FROM (SELECT source_id, contact_id, MAX(headline) AS headline, MAX(source_type) AS source_type, MAX(source_url) AS source_url, MIN(created_at) AS created_at
        FROM ad_referrals GROUP BY source_id, contact_id) r JOIN contacts c ON c.id = r.contact_id WHERE r.created_at >= datetime('now', ?) GROUP BY 1 ORDER BY leads DESC`).bind(since).all()).results;
    const sources = (await db.prepare("SELECT COALESCE(source, 'organic') AS source, COUNT(*) AS contacts FROM contacts WHERE created_at >= datetime('now', ?) GROUP BY 1 ORDER BY 2 DESC").bind(since).all()).results;
    return json({ ads, sources });
  }

  if (res === "ai" && idStr === "compose" && M === "POST") return compose(env, await b());

  if (res === "kb") {
    if (M === "GET") return json((await db.prepare("SELECT * FROM kb_articles ORDER BY id DESC").all()).results);
    if (!isAdmin) return adminOnly();
    if (M === "POST" && idStr === "import") { // fetch a public page's text into the KB
      if (!on(env.KB_URL_IMPORT)) return json({ error: "URL import is off. Set KB_URL_IMPORT=1, or paste the text instead." }, 501);
      const url = String((await b()).url ?? "");
      if (!/^https?:\/\//.test(url)) return json({ error: "bad url" }, 400);
      const html = await (await fetch(url, { signal: AbortSignal.timeout(15_000) })).text();
      const title = s(html.match(/<title[^>]*>([^<]*)/i)?.[1]?.trim(), 200) ?? url;
      const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim().slice(0, 20000);
      return json(await db.prepare("INSERT INTO kb_articles (title, body, source_url) VALUES (?, ?, ?) RETURNING *").bind(title, text, url).first());
    }
    if (M === "POST") { const d = await b(); if (!s(d.title) || !s(d.body)) return json({ error: "title and body required" }, 400);
      return json(await db.prepare("INSERT INTO kb_articles (title, body, source_url) VALUES (?, ?, ?) RETURNING *").bind(s(d.title, 200), s(d.body, 20000), s(d.source_url)).first()); }
    if (M === "DELETE" && id) { await db.prepare("DELETE FROM kb_articles WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }

  if (res === "agent" && sub === "resume" && M === "POST") { // let the AI agent answer this contact again
    await db.prepare("DELETE FROM settings WHERE key = ?").bind(`agent_off:${id}`).run(); return json({ ok: true });
  }

  if (res === "teams") {
    if (M === "GET") return json((await db.prepare(`SELECT t.*, (SELECT group_concat(user_id) FROM team_members m WHERE m.team_id = t.id) AS member_ids,
      (SELECT COUNT(*) FROM contacts c WHERE c.team_id = t.id AND c.closed = 0) AS open_chats FROM teams t ORDER BY t.name`).all()).results);
    if (!isAdmin) return adminOnly();
    if (M === "DELETE" && id) { await db.batch([db.prepare("UPDATE contacts SET team_id = NULL WHERE team_id = ?").bind(id), db.prepare("DELETE FROM teams WHERE id = ?").bind(id)]); return json({ ok: true }); }
    const d = await b(), name = s(String(d.name ?? "").trim(), 60);
    if (!name) return json({ error: "name required" }, 400);
    const kind = ["sales", "support", "other"].includes(d.kind) ? d.kind : "support";
    if (d.is_default) await db.prepare("UPDATE teams SET is_default = 0").run();
    const t = M === "PATCH" && id
      ? await db.prepare("UPDATE teams SET name = ?, kind = ?, keywords = ?, is_default = ? WHERE id = ? RETURNING id").bind(name, kind, String(d.keywords ?? "").slice(0, 500), d.is_default ? 1 : 0, id).first<{ id: number }>()
      : await db.prepare("INSERT INTO teams (name, kind, keywords, is_default) VALUES (?, ?, ?, ?) RETURNING id").bind(name, kind, String(d.keywords ?? "").slice(0, 500), d.is_default ? 1 : 0).first<{ id: number }>();
    if (!t) return json({ error: "not found" }, 404);
    const members = (Array.isArray(d.members) ? d.members : []).map(Number).filter(Boolean);
    await db.batch([db.prepare("DELETE FROM team_members WHERE team_id = ?").bind(t.id), ...members.map((u: number) => db.prepare("INSERT OR IGNORE INTO team_members (team_id, user_id) VALUES (?, ?)").bind(t.id, u))]);
    return json({ ok: true, id: t.id });
  }

  if (res === "close-categories") {
    if (M === "GET") return json(list((await setting(env, "close_categories")) ?? "Resolved,Sale won,Sale lost,Spam,No response"));
    if (!isAdmin) return adminOnly();
    const d = await b(); await putSetting(env, "close_categories", (Array.isArray(d.categories) ? d.categories : []).map((x: any) => String(x).replace(/,/g, " ").trim()).filter(Boolean).join(",")); return json({ ok: true });
  }

  if (res === "contacts" && id) {
    if (sub === "close" && M === "POST") {
      const d = await b();
      const why = await closeBlocked(env, id, { close_category: d.category }); if (why) return json({ error: why }, 422);
      await db.prepare("UPDATE contacts SET closed = 1, close_category = ?, close_note = ? WHERE id = ?").bind(s(d.category, 60), s(d.note, 1000), id).run();
      await activity(env, id, user.email, "closed", { category: d.category ?? null });
      await emit(env, ctx, "conversation.closed", { contact_id: id, category: d.category ?? null });
      ctx.waitUntil(scoreOnClose(env, id).catch((e) => console.error("scoring", e.message)));
      return json({ ok: true });
    }
    if (sub === "team" && M === "POST") { const d = await b(); return json({ ok: d.team ? await assignTeam(env, id, d.team) : !!(await db.prepare("UPDATE contacts SET team_id = NULL WHERE id = ?").bind(id).run()) }); }
    if (sub === "export" && M === "GET") {
      const data = await exportContact(env, id);
      if (!data) return json({ error: "not found" }, 404);
      await activity(env, id, user.email, "gdpr_export", {});
      return json(data, 200, { "content-disposition": `attachment; filename="contact-${id}.json"` });
    }
    if (sub === "erase" && M === "POST") { if (!isAdmin) return adminOnly(); return (await eraseContact(env, id, user.email)) ? json({ ok: true }) : json({ error: "not found" }, 404); }
  }

  if (res === "retention") {
    if (M === "GET") return json({ days: Number(await setting(env, "retention_days")) || 0 });
    if (!isAdmin) return adminOnly();
    await putSetting(env, "retention_days", String(Math.max(0, Math.floor(Number((await b()).days) || 0)))); lastPurge = 0; return json({ ok: true, cleared: await purgeOld(env) });
  }

  if (res === "workflows") {
    if (M === "GET" && sub === "runs") return json((await db.prepare("SELECT r.*, c.name AS contact_name, c.phone AS contact_phone FROM workflow_runs r LEFT JOIN contacts c ON c.id = r.contact_id WHERE r.workflow_id = ? ORDER BY r.id DESC LIMIT 100").bind(id).all()).results);
    if (M === "GET") return json((await db.prepare("SELECT w.*, (SELECT COUNT(*) FROM workflow_runs r WHERE r.workflow_id = w.id) AS runs FROM workflows w ORDER BY w.id DESC").all()).results);
    if (!isAdmin) return adminOnly();
    if (M === "DELETE" && id) { await db.batch([db.prepare("DELETE FROM workflow_runs WHERE workflow_id = ?").bind(id), db.prepare("DELETE FROM workflows WHERE id = ?").bind(id)]); return json({ ok: true }); }
    const d = await b();
    if (sub === "test" && M === "POST") return json({ ok: true, run_id: await startRun(env, id, Number(d.contact_id), { test: true, body: d.body ?? "" }, ctx) });
    if (M === "PATCH" && id && Object.keys(d).length === 1 && "active" in d) { await db.prepare("UPDATE workflows SET active = ? WHERE id = ?").bind(d.active ? 1 : 0, id).run(); return json({ ok: true }); }
    const steps = typeof d.steps === "string" ? (() => { try { return JSON.parse(d.steps); } catch { return null; } })() : d.steps;
    if (!s(d.name) || !TRIGGERS.includes(d.trigger) || !Array.isArray(steps) || !steps.every((x: any) => typeof x?.type === "string")) return json({ error: `name, trigger (${TRIGGERS.join(", ")}) and a JSON array of steps are required` }, 400);
    const r = M === "PATCH" && id
      ? await db.prepare("UPDATE workflows SET name = ?, trigger = ?, steps_json = ?, active = ? WHERE id = ? RETURNING id").bind(s(d.name, 100), d.trigger, JSON.stringify(steps), d.active === false ? 0 : 1, id).first()
      : await db.prepare("INSERT INTO workflows (name, trigger, steps_json, active) VALUES (?, ?, ?, ?) RETURNING id").bind(s(d.name, 100), d.trigger, JSON.stringify(steps), d.active === false ? 0 : 1).first();
    return json({ ok: true, ...r });
  }

  if (res === "sync") {
    if (M === "GET") return json((await db.prepare("SELECT * FROM sync_log ORDER BY id DESC LIMIT 200").all()).results);
    if (!isAdmin) return adminOnly();
    if (M === "POST" && ["sheets", "hubspot"].includes(idStr)) {
      const ids = (await db.prepare("SELECT id FROM contacts WHERE wa_user_id NOT LIKE 'erased-%' ORDER BY id DESC LIMIT ?").bind(Math.min(Number((await b()).limit) || 200, 1000)).all<{ id: number }>()).results;
      const out: Record<string, number> = {};
      for (const c of ids) { const r = await syncContact(env, idStr, c.id); out[r] = (out[r] ?? 0) + 1; }
      return json({ ok: true, live: syncOn(env, idStr), results: out });
    }
  }
  return null;
}
