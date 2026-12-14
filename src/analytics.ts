import { Env, json } from "./env.js";
import { User } from "./auth.js";

/**
 * Advanced reporting: any date range, compared with the previous period of the same length, filtered by
 * WhatsApp number, channel or agent. KPIs with change %, a daily series, breakdowns (number, channel, source,
 * agent, stage, lead grade) and CSV export.
 */
const DAY = 86400000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

function range(q: URLSearchParams) {
  const to = /^\d{4}-\d{2}-\d{2}$/.test(q.get("to") ?? "") ? new Date(q.get("to") + "T00:00:00Z") : new Date(iso(new Date()) + "T00:00:00Z");
  let from = /^\d{4}-\d{2}-\d{2}$/.test(q.get("from") ?? "") ? new Date(q.get("from") + "T00:00:00Z") : new Date(to.getTime() - 29 * DAY);
  if (from > to) from = to;
  if (to.getTime() - from.getTime() > 366 * DAY) from = new Date(to.getTime() - 366 * DAY);
  const len = Math.round((to.getTime() - from.getTime()) / DAY) + 1;
  return { from: iso(from), to: iso(to), end: iso(new Date(to.getTime() + DAY)), pFrom: iso(new Date(from.getTime() - len * DAY)), days: len };
}

async function period(env: Env, a: string, b: string, cf: string, cb: unknown[]) {
  const db = env.DB, one = async (sql: string, ...p: unknown[]) => (await db.prepare(sql).bind(...p, ...cb).first<any>()) ?? {};
  const contacts = await one(`SELECT COUNT(*) AS n FROM contacts c WHERE c.created_at >= ? AND c.created_at < ?${cf}`, a, b);
  const msgs = await one(`SELECT SUM(m.direction = 'in') AS received, SUM(m.direction = 'out') AS sent, COUNT(DISTINCT CASE WHEN m.direction = 'in' THEN m.contact_id END) AS conversations,
    SUM(m.direction = 'out' AND m.status = 'failed') AS failed FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.created_at >= ? AND m.created_at < ?${cf}`, a, b);
  // First response: inbound messages that open a conversation (no message from either side in the 6h before) and the first reply after them.
  const resp = await one(`SELECT AVG(mins) AS avg_mins, COUNT(*) AS n, SUM(mins IS NULL) AS unanswered FROM (
      SELECT (julianday((SELECT MIN(o.created_at) FROM messages o WHERE o.contact_id = m.contact_id AND o.direction = 'out' AND o.sent_by IS NOT NULL AND o.created_at >= m.created_at)) - julianday(m.created_at)) * 1440 AS mins
      FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.direction = 'in' AND m.created_at >= ? AND m.created_at < ?${cf}
      AND NOT EXISTS (SELECT 1 FROM messages p WHERE p.contact_id = m.contact_id AND p.id <> m.id AND p.created_at < m.created_at AND p.created_at >= datetime(m.created_at, '-6 hours')))`, a, b);
  const deals = await one(`SELECT SUM(d.status = 'won') AS won, COALESCE(SUM(CASE WHEN d.status = 'won' THEN d.value END), 0) AS won_value, SUM(d.status = 'lost') AS lost
    FROM deals d JOIN contacts c ON c.id = d.contact_id WHERE d.closed_at >= ? AND d.closed_at < ?${cf}`, a, b);
  const hot = await one(`SELECT COUNT(*) AS n FROM contacts c WHERE c.lead_grade = 'hot' AND c.created_at >= ? AND c.created_at < ?${cf}`, a, b);
  return { new_contacts: contacts.n ?? 0, received: msgs.received ?? 0, sent: msgs.sent ?? 0, conversations: msgs.conversations ?? 0, failed: msgs.failed ?? 0,
    first_response_mins: resp.avg_mins == null ? null : Math.round(resp.avg_mins * 10) / 10, unanswered: resp.unanswered ?? 0,
    deals_won: deals.won ?? 0, won_value: deals.won_value ?? 0, deals_lost: deals.lost ?? 0, hot_leads: hot.n ?? 0 };
}

export async function analytics(env: Env, q: URLSearchParams) {
  const db = env.DB, r = range(q), cfParts: string[] = [], cb: unknown[] = [];
  if (q.get("number")) { cfParts.push("c.phone_number_id = ?"); cb.push(q.get("number")); }
  if (q.get("channel")) { cfParts.push("COALESCE(c.channel, 'whatsapp') = ?"); cb.push(q.get("channel")); }
  if (q.get("agent")) { cfParts.push("c.assigned_to = ?"); cb.push(Number(q.get("agent"))); }
  const cf = cfParts.length ? " AND " + cfParts.join(" AND ") : "";
  const [cur, prev] = await Promise.all([period(env, r.from, r.end, cf, cb), period(env, r.pFrom, r.from, cf, cb)]);
  const all = async (sql: string, ...p: unknown[]) => (await db.prepare(sql).bind(...p, ...cb).all<any>()).results;
  const msgDaily = await all(`SELECT date(m.created_at) AS day, SUM(m.direction = 'in') AS received, SUM(m.direction = 'out') AS sent FROM messages m JOIN contacts c ON c.id = m.contact_id
    WHERE m.created_at >= ? AND m.created_at < ?${cf} GROUP BY day`, r.from, r.end);
  const newDaily = await all(`SELECT date(c.created_at) AS day, COUNT(*) AS new_contacts FROM contacts c WHERE c.created_at >= ? AND c.created_at < ?${cf} GROUP BY day`, r.from, r.end);
  const series = Array.from({ length: r.days }, (_, i) => {
    const day = iso(new Date(Date.parse(r.from) + i * DAY)), m = msgDaily.find((x) => x.day === day), n = newDaily.find((x) => x.day === day);
    return { day, received: m?.received ?? 0, sent: m?.sent ?? 0, new_contacts: n?.new_contacts ?? 0 };
  });
  const by = (col: string) => all(`SELECT ${col} AS key, COUNT(DISTINCT c.id) AS contacts, SUM(m.direction = 'in') AS received, SUM(m.direction = 'out') AS sent
    FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.created_at >= ? AND m.created_at < ?${cf} GROUP BY key ORDER BY received DESC LIMIT 50`, r.from, r.end);
  const [byNumber, byChannel, bySource] = await Promise.all([by("c.phone_number_id"), by("COALESCE(c.channel, 'whatsapp')"), by("COALESCE(c.source, 'organic')")]);
  const byAgent = await all(`SELECT u.email AS key, COUNT(m.id) AS replies, COUNT(DISTINCT m.contact_id) AS chats FROM messages m JOIN admin_users u ON u.id = m.sent_by JOIN contacts c ON c.id = m.contact_id
    WHERE m.direction = 'out' AND m.created_at >= ? AND m.created_at < ?${cf} GROUP BY u.id ORDER BY replies DESC`, r.from, r.end);
  const byStage = await all(`SELECT COALESCE(c.stage, 'none') AS key, COUNT(*) AS contacts, COALESCE(SUM(c.deal_value), 0) AS value FROM contacts c WHERE c.created_at >= ? AND c.created_at < ?${cf} GROUP BY key ORDER BY contacts DESC`, r.from, r.end);
  const byGrade = await all(`SELECT COALESCE(c.lead_grade, 'unscored') AS key, COUNT(*) AS contacts, ROUND(AVG(c.lead_score), 1) AS avg_score FROM contacts c WHERE c.created_at >= ? AND c.created_at < ?${cf} GROUP BY key ORDER BY contacts DESC`, r.from, r.end);
  const change = Object.fromEntries(Object.entries(cur).map(([k, v]) => { const p = (prev as any)[k]; return [k, v == null || p == null || !p ? null : Math.round(((Number(v) - p) / p) * 1000) / 10]; }));
  return { range: { from: r.from, to: r.to, days: r.days, previous_from: r.pFrom }, current: cur, previous: prev, change, series,
    breakdowns: { number: byNumber, channel: byChannel, source: bySource, agent: byAgent, stage: byStage, grade: byGrade } };
}

const csvCell = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]|^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s; };

export async function analyticsApi(req: Request, env: Env, _user: User, path: string[]): Promise<Response | null> {
  if (path[0] !== "analytics" || req.method !== "GET") return null;
  const q = new URL(req.url).searchParams, d = await analytics(env, q);
  if (path[1] !== "csv") return json(d);
  const lines = [["Report", `${d.range.from} to ${d.range.to}`], [], ["Metric", "This period", "Previous period", "Change %"],
    ...Object.keys(d.current).map((k) => [k, (d.current as any)[k], (d.previous as any)[k], d.change[k]]), [], ["Day", "Received", "Sent", "New contacts"],
    ...d.series.map((s) => [s.day, s.received, s.sent, s.new_contacts])];
  for (const [name, rows] of Object.entries(d.breakdowns)) { if (!rows.length) continue; const cols = Object.keys(rows[0]); lines.push([], [`By ${name}`], cols, ...rows.map((r: any) => cols.map((c) => r[c]))); }
  return new Response(lines.map((l) => l.map(csvCell).join(",")).join("\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="report-${d.range.from}-to-${d.range.to}.csv"` } });
}
