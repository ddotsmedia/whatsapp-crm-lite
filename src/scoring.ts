import { Env, json } from "./env.js";
import { User } from "./auth.js";
import { cfg } from "./advanced/config.js";
import { chat } from "./advanced/ai.js";
import { NEG, POS } from "./sleek.js";

/**
 * Conversation scoring: rates how well a conversation was handled (0-100) with sentiment, resolved yes/no, a
 * summary, per-criterion scores and a coaching tip. Uses AI when AI_ENABLED + AI_API_KEY are set, otherwise a
 * rule-based score (response speed, unanswered messages, customer sentiment). Runs when a chat is closed, or on demand.
 */
const DEFAULT_CRITERIA = "Greeting and tone\nUnderstood the request\nCorrect, complete answer\nSpeed of replies\nClear next step or resolution";
const get = async (env: Env, k: string) => (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(k).first<{ value: string }>())?.value;
const put = (env: Env, k: string, v: string) => env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, v).run();
const settings = async (env: Env) => ({ auto: (await get(env, "scoring_auto")) !== "0", criteria: (await get(env, "scoring_criteria")) || DEFAULT_CRITERIA, ai: cfg.aiEnabled });

export async function scoreConversation(env: Env, contactId: number) {
  const db = env.DB;
  const last = await db.prepare("SELECT created_at FROM conversation_scores WHERE contact_id = ? ORDER BY id DESC LIMIT 1").bind(contactId).first<{ created_at: string }>();
  const msgs = (await db.prepare(`SELECT m.direction, m.body, m.created_at, m.sent_by, u.email FROM messages m LEFT JOIN admin_users u ON u.id = m.sent_by
    WHERE m.contact_id = ? AND m.created_at > COALESCE(?, datetime('now', '-14 days')) ORDER BY m.id DESC LIMIT 80`).bind(contactId, last?.created_at ?? null).all<any>()).results.reverse();
  if (!msgs.some((m) => m.direction === "in")) return null;
  const counts = new Map<string, number>(); msgs.forEach((m) => m.email && counts.set(m.email, (counts.get(m.email) ?? 0) + 1));
  const agent = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const c = await db.prepare("SELECT closed FROM contacts WHERE id = ?").bind(contactId).first<any>();
  const s = await settings(env);
  let r: { score: number; sentiment: string; resolved: boolean; summary: string; coaching: string; criteria: unknown[] }, method = "rules";
  if (s.ai) {
    try {
      const text = msgs.map((m) => `[${m.created_at.slice(11, 16)}] ${m.direction === "in" ? "Customer" : m.sent_by ? "Agent" : "Bot"}: ${m.body ?? "(attachment)"}`).join("\n").slice(-10000);
      const out = JSON.parse(await chat([{ role: "system", content: `You review customer service conversations on WhatsApp. Score how well the business handled it, 0-100, using these criteria (each 1-5):\n${s.criteria}\nReply as JSON: {"score": n, "sentiment": "positive|neutral|negative" (customer's mood at the end), "resolved": true|false, "summary": "one sentence", "coaching": "one short tip for the agent", "criteria": [{"name": "...", "score": 1-5, "note": "..."}]}` },
        { role: "user", content: text }], undefined, true));
      r = { score: Math.max(0, Math.min(100, Math.round(Number(out.score) || 0))), sentiment: String(out.sentiment || "neutral").slice(0, 10), resolved: !!out.resolved,
        summary: String(out.summary || "").slice(0, 500), coaching: String(out.coaching || "").slice(0, 500), criteria: Array.isArray(out.criteria) ? out.criteria.slice(0, 10) : [] };
      method = "ai";
    } catch (e) { console.error("scoring", (e as Error).message); r = rules(msgs, !!c?.closed); }
  } else r = rules(msgs, !!c?.closed);
  await db.prepare("INSERT INTO conversation_scores (contact_id, agent, score, sentiment, resolved, summary, coaching, criteria_json, method, messages) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(contactId, agent, r.score, r.sentiment, r.resolved ? 1 : 0, r.summary, r.coaching, JSON.stringify(r.criteria), method, msgs.length).run();
  return { ...r, method, agent };
}

function rules(msgs: any[], closed: boolean) {
  const waits: number[] = []; let pendingIn: string | null = null, p = 0, n = 0;
  for (const m of msgs) {
    if (m.direction === "in") { pendingIn ??= m.created_at; for (const w of String(m.body ?? "").toLowerCase().match(/[\p{L}']+/gu) ?? []) { if (POS.has(w)) p++; if (NEG.has(w)) n++; } }
    else if (pendingIn) { waits.push((Date.parse(m.created_at + "Z") - Date.parse(pendingIn + "Z")) / 60000); pendingIn = null; }
  }
  if (closed) pendingIn = null; // a closed chat isn't waiting (e.g. a final "thanks")
  const avg = waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : null;
  let score = 70;
  if (avg != null) score += avg <= 5 ? 15 : avg <= 30 ? 5 : avg > 120 ? -15 : 0;
  if (pendingIn) score -= 20;
  score += n > p ? -10 : p > n ? 5 : 0;
  if (closed && !pendingIn) score += 10;
  const sentiment = n > p ? "negative" : p > n ? "positive" : "neutral";
  return { score: Math.max(0, Math.min(100, score)), sentiment, resolved: closed && !pendingIn,
    summary: `${msgs.length} messages, ${avg == null ? "no replies" : `avg reply ${Math.round(avg)} min`}${pendingIn ? ", customer left waiting" : ""}.`,
    coaching: pendingIn ? "Reply to the last customer message." : avg != null && avg > 30 ? "Try to reply within 30 minutes." : "", criteria: [] };
}

export async function scoringApi(req: Request, env: Env, user: User, path: string[]): Promise<Response | null> {
  if (path[0] !== "scoring") return null;
  const db = env.DB, M = req.method, id = Number(path[1]);
  if (M === "GET" && !path[1]) {
    const q = new URL(req.url).searchParams, days = Math.min(365, Number(q.get("days")) || 30);
    const [list, agents, overall] = await Promise.all([
      db.prepare(`SELECT s.*, c.name, c.phone FROM conversation_scores s JOIN contacts c ON c.id = s.contact_id WHERE s.created_at >= datetime('now', ?) ORDER BY s.id DESC LIMIT 200`).bind(`-${days} days`).all(),
      db.prepare(`SELECT COALESCE(agent, '(bot/none)') AS agent, COUNT(*) AS conversations, ROUND(AVG(score), 1) AS avg_score, SUM(sentiment = 'negative') AS negative, ROUND(AVG(resolved) * 100) AS resolved_pct
        FROM conversation_scores WHERE created_at >= datetime('now', ?) GROUP BY agent ORDER BY avg_score DESC`).bind(`-${days} days`).all(),
      db.prepare(`SELECT COUNT(*) AS n, ROUND(AVG(score), 1) AS avg_score, ROUND(AVG(resolved) * 100) AS resolved_pct FROM conversation_scores WHERE created_at >= datetime('now', ?)`).bind(`-${days} days`).first(),
    ]);
    return json({ settings: await settings(env), overall, agents: agents.results, items: list.results });
  }
  if (M === "GET" && id) return json((await db.prepare("SELECT * FROM conversation_scores WHERE contact_id = ? ORDER BY id DESC LIMIT 20").bind(id).all()).results);
  if (M === "POST" && id) { const r = await scoreConversation(env, id); return r ? json(r) : json({ error: "No new customer messages to score" }, 400); }
  if (M === "PUT" && path[1] === "settings" && user.role === "admin") {
    const b = (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
    if (b.auto != null) await put(env, "scoring_auto", b.auto ? "1" : "0");
    if (b.criteria != null) await put(env, "scoring_criteria", String(b.criteria).slice(0, 2000) || DEFAULT_CRITERIA);
    return json({ ok: true });
  }
  return json({ error: "not_found" }, 404);
}

/** Close hook. */
export async function scoreOnClose(env: Env, contactId: number) { if ((await settings(env)).auto) await scoreConversation(env, contactId); }
