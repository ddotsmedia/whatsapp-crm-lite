import { Env, json, list } from "./env.js";
import { User } from "./auth.js";
import { closeBlocked } from "./productivity.js";

export async function reportsApi(req: Request, env: Env, user: User, path: string[]): Promise<Response | null> {
  const db = env.DB, [res, sub] = path;
  if (res === "reports" && req.method === "GET") {
    const days = Math.min(90, Math.max(7, Number(new URL(req.url).searchParams.get("days")) || 30));
    const since = `-${days - 1} days`;
    const [heat, daily, tags, stages, agents, types] = await Promise.all([
      // Inbound messages by weekday (0=Sun) x hour, in UTC+offset (Gulf time by default).
      db.prepare(`SELECT CAST(strftime('%w', created_at, '+4 hours') AS INT) AS dow, CAST(strftime('%H', created_at, '+4 hours') AS INT) AS hour, COUNT(*) AS n
        FROM messages WHERE direction = 'in' AND created_at >= date('now', ?) GROUP BY dow, hour`).bind(since).all(),
      db.prepare(`SELECT date(created_at) AS day, SUM(direction = 'in') AS received, SUM(direction = 'out') AS sent FROM messages
        WHERE created_at >= date('now', ?) GROUP BY day ORDER BY day`).bind(since).all(),
      db.prepare(`SELECT t.name, t.color, COUNT(ct.contact_id) AS n FROM tags t LEFT JOIN contact_tags ct ON ct.tag_id = t.id GROUP BY t.id ORDER BY n DESC LIMIT 12`).all(),
      db.prepare(`SELECT stage, COUNT(*) AS n, COALESCE(SUM(deal_value), 0) AS value FROM contacts WHERE blocked = 0 GROUP BY stage`).all(),
      db.prepare(`SELECT u.email, COUNT(m.id) AS replies, COUNT(DISTINCT m.contact_id) AS chats FROM admin_users u
        LEFT JOIN messages m ON m.sent_by = u.id AND m.created_at >= date('now', ?) WHERE u.disabled = 0 GROUP BY u.id ORDER BY replies DESC`).bind(since).all(),
      db.prepare(`SELECT type, COUNT(*) AS n FROM messages WHERE direction = 'in' AND created_at >= date('now', ?) GROUP BY type ORDER BY n DESC`).bind(since).all(),
    ]);
    return json({ days, heat: heat.results, daily: daily.results, tags: tags.results, stages: stages.results, agents: agents.results, types: types.results });
  }

  // Bulk actions from the Contacts page.
  if (res === "contacts" && sub === "bulk" && req.method === "POST") {
    const b = ((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>;
    const ids: number[] = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Boolean).slice(0, 500);
    if (!ids.length) return json({ error: "No contacts selected" }, 400);
    if (b.action === "close") for (const id of ids) { const why = await closeBlocked(env, id); if (why) return json({ error: `Contact ${id}: ${why}. Nothing was closed.` }, 422); }
    const ph = ids.map(() => "?").join(",");
    const stmts: D1PreparedStatement[] = [];
    if (b.action === "tag" && String(b.value ?? "").trim()) {
      const name = String(b.value).trim().slice(0, 40);
      stmts.push(db.prepare("INSERT INTO tags (name) VALUES (?) ON CONFLICT(name) DO NOTHING").bind(name),
        ...ids.map((id) => db.prepare("INSERT OR IGNORE INTO contact_tags (contact_id, tag_id) SELECT ?, id FROM tags WHERE name = ?").bind(id, name)));
    } else if (b.action === "stage") stmts.push(db.prepare(`UPDATE contacts SET stage = ? WHERE id IN (${ph})`).bind(String(b.value), ...ids));
    else if (b.action === "assign") stmts.push(db.prepare(`UPDATE contacts SET assigned_to = ? WHERE id IN (${ph})`).bind(b.value ? Number(b.value) : null, ...ids));
    else if (b.action === "close") stmts.push(db.prepare(`UPDATE contacts SET closed = 1 WHERE id IN (${ph})`).bind(...ids));
    else if (b.action === "opt_in") stmts.push(db.prepare(`UPDATE contacts SET opted_in = ? WHERE id IN (${ph})`).bind(b.value ? 1 : 0, ...ids));
    else return json({ error: "Unknown action" }, 400);
    stmts.push(...ids.map((id) => db.prepare("INSERT INTO activity (contact_id, user_email, action, detail) VALUES (?, ?, 'bulk', ?)").bind(id, user.email, JSON.stringify({ action: b.action, value: b.value }))));
    await db.batch(stmts);
    return json({ ok: true, count: ids.length });
  }
  return null;
}
