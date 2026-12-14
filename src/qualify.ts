import { Env, json } from "./env.js";
import { User } from "./auth.js";
import { sendToContact } from "./send.js";
import { emit } from "./connectors.js";

/**
 * Lead qualification: points from rules (keywords said, tags, filled fields, stage, number of messages, answers),
 * a hot/warm/cold grade, auto-move of hot leads to a stage, and a question bot that asks new contacts a few
 * questions in the chat and saves the answers to contact fields. No AI needed.
 */
const KINDS = ["keyword", "tag", "field", "stage", "messages", "answer"];
const COLS = ["name", "email", "company"];
const get = async (env: Env, k: string) => (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(k).first<{ value: string }>())?.value;
const put = (env: Env, k: string, v: string) => env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, v).run();
async function cfg(env: Env) {
  return { enabled: (await get(env, "qualify_enabled")) === "1", hot: Number((await get(env, "qualify_hot")) ?? 60), warm: Number((await get(env, "qualify_warm")) ?? 30),
    stage: (await get(env, "qualify_stage")) ?? "qualified", intro: (await get(env, "qualify_intro")) ?? "", outro: (await get(env, "qualify_outro")) ?? "Thanks! A team member will be with you shortly." };
}
const fieldValue = (c: any, f: string) => (COLS.includes(f) ? c[f] : (() => { try { return JSON.parse(c.custom_json || "{}")[f]; } catch { return null; } })());

/** Recomputes a contact's score and grade; moves a newly hot lead to the qualify stage. */
export async function rescore(env: Env, contactId: number, ctx?: ExecutionContext) {
  const db = env.DB, c = await db.prepare("SELECT * FROM contacts WHERE id = ?").bind(contactId).first<any>();
  if (!c) return null;
  const rules = (await db.prepare("SELECT * FROM score_rules WHERE active = 1").all<any>()).results;
  let score = 0;
  for (const r of rules) {
    let hit = false;
    if (r.kind === "keyword") hit = !!(await db.prepare("SELECT 1 FROM messages WHERE contact_id = ? AND direction = 'in' AND lower(body) LIKE ? LIMIT 1").bind(contactId, `%${String(r.match).toLowerCase()}%`).first());
    else if (r.kind === "tag") hit = !!(await db.prepare("SELECT 1 FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = ? AND lower(t.name) = lower(?)").bind(contactId, r.match).first());
    else if (r.kind === "field") hit = fieldValue(c, r.match) != null && String(fieldValue(c, r.match)).trim() !== "";
    else if (r.kind === "stage") hit = c.stage === r.match;
    else if (r.kind === "messages") hit = ((await db.prepare("SELECT COUNT(*) AS n FROM messages WHERE contact_id = ? AND direction = 'in'").bind(contactId).first<{ n: number }>())?.n ?? 0) >= Number(r.match);
    else if (r.kind === "answer") { const [f, v] = String(r.match).split("="); hit = String(fieldValue(c, f.trim()) ?? "").toLowerCase().includes((v ?? "").trim().toLowerCase()); }
    if (hit) score += r.points;
  }
  const s = await cfg(env), grade = score >= s.hot ? "hot" : score >= s.warm ? "warm" : "cold";
  const promote = grade === "hot" && c.lead_grade !== "hot" && s.stage && (!c.stage || c.stage === "new") && s.stage !== c.stage;
  await db.prepare(`UPDATE contacts SET lead_score = ?, lead_grade = ?${promote ? ", stage = ?" : ""} WHERE id = ?`).bind(...(promote ? [score, grade, s.stage, contactId] : [score, grade, contactId])).run();
  if (promote) await emit(env, ctx, "contact.updated", { contact_id: contactId, changed: ["stage"], stage: s.stage });
  return { score, grade, promoted: !!promote };
}

const ask = (env: Env, contactId: number, q: any, ctx?: ExecutionContext) => {
  const ch = q.choices ? String(q.choices).split("|").map((x: string) => x.trim()).filter(Boolean) : [];
  return sendToContact(env, contactId, { text: ch.length ? `${q.question}\n${ch.map((x: string, i: number) => `${i + 1}. ${x}`).join("\n")}` : q.question }, { label: "qualify" }, undefined, ctx);
};

/** Inbound hook. Starts the question bot for a brand-new contact, or saves an answer and asks the next question. True = message consumed. */
export async function qualifyReply(env: Env, contactId: number, body: string | null, ctx?: ExecutionContext): Promise<boolean> {
  const db = env.DB, s = await cfg(env);
  const qs = (await db.prepare("SELECT * FROM qualify_questions ORDER BY sort, id").all<any>()).results;
  let st = await db.prepare("SELECT * FROM qualify_state WHERE contact_id = ?").bind(contactId).first<any>();
  if (!st) {
    const first = ((await db.prepare("SELECT COUNT(*) AS n FROM messages WHERE contact_id = ? AND direction = 'in'").bind(contactId).first<{ n: number }>())?.n ?? 0) <= 1;
    if (!s.enabled || !qs.length || !first) { await rescore(env, contactId, ctx); return false; }
    await db.prepare("INSERT INTO qualify_state (contact_id) VALUES (?)").bind(contactId).run();
    if (s.intro) await sendToContact(env, contactId, { text: s.intro }, { label: "qualify" }, undefined, ctx);
    await ask(env, contactId, qs[0], ctx);
    return true;
  }
  if (st.done) { await rescore(env, contactId, ctx); return false; }
  const q = qs[st.step];
  if (q && body) {
    const ch = q.choices ? String(q.choices).split("|").map((x: string) => x.trim()).filter(Boolean) : [];
    const ans = (ch[Number(body.trim()) - 1] ?? body.trim()).slice(0, 500);
    if (COLS.includes(q.field)) await db.prepare(`UPDATE contacts SET ${q.field} = ? WHERE id = ?`).bind(ans.slice(0, 200), contactId).run();
    else await db.prepare("UPDATE contacts SET custom_json = json_set(COALESCE(custom_json, '{}'), ?, ?) WHERE id = ?").bind(`$."${String(q.field).replace(/["\\]/g, "")}"`, ans, contactId).run();
  }
  const next = st.step + 1, done = next >= qs.length;
  await db.prepare("UPDATE qualify_state SET step = ?, done = ?, updated_at = datetime('now') WHERE contact_id = ?").bind(next, done ? 1 : 0, contactId).run();
  if (done) { if (s.outro) await sendToContact(env, contactId, { text: s.outro }, { label: "qualify" }, undefined, ctx); await rescore(env, contactId, ctx); }
  else await ask(env, contactId, qs[next], ctx);
  return true;
}

export async function qualifyApi(req: Request, env: Env, user: User, path: string[], ctx?: ExecutionContext): Promise<Response | null> {
  if (path[0] !== "qualify") return null;
  const db = env.DB, M = req.method, [, res, idStr] = path, id = Number(idStr);
  if (M === "GET" && !res) return json({ settings: await cfg(env), kinds: KINDS,
    rules: (await db.prepare("SELECT * FROM score_rules ORDER BY id").all()).results, questions: (await db.prepare("SELECT * FROM qualify_questions ORDER BY sort, id").all()).results });
  if (M === "GET" && res === "leads") return json((await db.prepare(`SELECT id, name, phone, stage, lead_score, lead_grade, assigned_to, last_message_at, (SELECT step FROM qualify_state q WHERE q.contact_id = contacts.id) AS q_step,
    (SELECT done FROM qualify_state q WHERE q.contact_id = contacts.id) AS q_done FROM contacts ORDER BY lead_score DESC, last_message_at DESC LIMIT 200`).all()).results);
  if (user.role !== "admin") return json({ error: "admin only" }, 403);
  const b = (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
  if (M === "PUT" && res === "settings") {
    for (const k of ["enabled", "hot", "warm", "stage", "intro", "outro"]) if (b[k] != null) await put(env, `qualify_${k}`, k === "enabled" ? (b[k] && b[k] !== "0" ? "1" : "0") : String(b[k]).slice(0, 1000));
    return json({ ok: true });
  }
  if (M === "POST" && res === "rules") {
    if (!KINDS.includes(b.kind) || !String(b.match ?? "").trim() || !Number.isFinite(Number(b.points))) return json({ error: `kind (${KINDS.join(", ")}), match and points are required` }, 400);
    return json(await db.prepare("INSERT INTO score_rules (kind, match, points) VALUES (?, ?, ?) RETURNING *").bind(b.kind, String(b.match).trim().slice(0, 200), Math.round(Number(b.points))).first(), 201);
  }
  if (M === "POST" && res === "questions") {
    if (!String(b.question ?? "").trim() || !/^[\w.-]{1,40}$/.test(String(b.field ?? ""))) return json({ error: "question and field (letters, digits, _) are required" }, 400);
    return json(await db.prepare("INSERT INTO qualify_questions (sort, question, field, choices) VALUES (?, ?, ?, ?) RETURNING *").bind(Number(b.sort) || 0, String(b.question).slice(0, 1000), b.field, b.choices ? String(b.choices).slice(0, 500) : null).first(), 201);
  }
  if (M === "DELETE" && (res === "rules" || res === "questions") && id) { await db.prepare(`DELETE FROM ${res === "rules" ? "score_rules" : "qualify_questions"} WHERE id = ?`).bind(id).run(); return json({ ok: true }); }
  if (M === "POST" && res === "rescore") {
    const ids = (await db.prepare("SELECT id FROM contacts ORDER BY id DESC LIMIT 5000").all<{ id: number }>()).results;
    for (const r of ids) await rescore(env, r.id, ctx);
    return json({ ok: true, contacts: ids.length });
  }
  return json({ error: "not_found" }, 404);
}
