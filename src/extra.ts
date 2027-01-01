import { Env, json, list } from "./env.js";
import { User } from "./auth.js";
import { upsertContact } from "./connectors.js";
import { usage, sendToContact } from "./send.js";

const CSV_COLS = ["id", "phone", "name", "email", "company", "stage", "tags", "assigned_to", "opted_in", "opted_out", "notes", "custom_json", "last_message_at", "created_at"];
const cell = (v: unknown) => { const s = v == null ? "" : String(v); return /^[=+\-@\t\r]/.test(s) ? `"'${s.replace(/"/g, '""')}"` : /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (ch === '"') q = false; else f += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { row.push(f); f = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [head, ...data] = rows.filter((r) => r.some((c) => c.trim()));
  const keys = (head ?? []).map((h) => h.trim().toLowerCase());
  return data.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}

/** Settings stored in D1: business hours + away message. */
export async function getSettings(env: Env): Promise<Record<string, string>> {
  const { results } = await env.DB.prepare("SELECT key, value FROM settings").all<any>();
  return { away_enabled: "0", away_message: "Thanks for your message! We're currently closed and will reply during business hours.",
    hours_start: "09:00", hours_end: "18:00", work_days: "1,2,3,4,5,6", tz_offset_minutes: "240",
    auto_assign: "0", assign_roles: "all", csat_enabled: "0", csat_question: "Thanks for contacting us! How did we do?", custom_fields: "", sla_minutes: "30", read_receipts: "1", autoclose_hours: "0", autoclose_message: "", biz_location: "", biz_name: "", biz_address: "", ...Object.fromEntries(results.map((r) => [r.key, r.value])) };
}
export function isOpen(s: Record<string, string>, now = new Date()) {
  const local = new Date(now.getTime() + Number(s.tz_offset_minutes || 0) * 60000);
  const hm = local.toISOString().slice(11, 16);
  return list(s.work_days).includes(String(local.getUTCDay())) && hm >= s.hours_start && hm < s.hours_end;
}
/** Sends the away message once per 12h per contact when outside business hours. */
export async function maybeAutoReply(env: Env, contactId: number, ctx?: ExecutionContext) {
  const s = await getSettings(env);
  if (s.away_enabled !== "1" || isOpen(s)) return;
  const ok = await env.DB.prepare(`UPDATE contacts SET last_auto_reply_at = datetime('now') WHERE id = ? AND blocked = 0 AND opted_out = 0
    AND (last_auto_reply_at IS NULL OR last_auto_reply_at < datetime('now', '-12 hours')) RETURNING id`).bind(contactId).first();
  if (ok) await sendToContact(env, contactId, { text: s.away_message }, { label: "auto-reply" }, undefined, ctx);
}

export async function extraApi(req: Request, env: Env, user: User, path: string[], ctx: ExecutionContext): Promise<Response | null> {
  const db = env.DB, M = req.method, [res, a, b2] = path, isAdmin = user.role === "admin";

  if (res === "stats" && M === "GET") {
    const one = (sql: string, ...args: unknown[]) => db.prepare(sql).bind(...args).first<any>();
    const [contacts, msgs, resp] = await Promise.all([
      one(`SELECT COUNT(*) AS total, SUM(created_at >= date('now')) AS today, SUM(created_at >= date('now','-6 days')) AS week, SUM(created_at >= date('now','-29 days')) AS month,
        SUM(closed = 0 AND blocked = 0) AS open, SUM(follow_up_at IS NOT NULL AND follow_up_at <= date('now') AND closed = 0) AS follow_ups_due,
        SUM(closed = 0 AND blocked = 0 AND last_inbound_at < ?1 AND (SELECT direction FROM messages m WHERE m.contact_id = contacts.id ORDER BY m.id DESC LIMIT 1) = 'in') AS waiting,
        SUM(CASE WHEN closed = 0 THEN deal_value END) AS open_pipeline_value FROM contacts`, new Date(Date.now() - Number((await getSettings(env)).sla_minutes || 30) * 60000).toISOString()),
      one(`SELECT SUM(direction = 'in') AS received, SUM(direction = 'out') AS sent FROM messages WHERE created_at >= date('now','-6 days')`),
      // Average minutes from an inbound message to the next outbound reply, last 30 days.
      one(`SELECT ROUND(AVG((julianday(o.created_at) - julianday(i.created_at)) * 1440)) AS avg_first_response_min FROM messages i
        JOIN messages o ON o.id = (SELECT MIN(id) FROM messages x WHERE x.contact_id = i.contact_id AND x.direction = 'out' AND x.id > i.id AND x.broadcast_id IS NULL)
        WHERE i.direction = 'in' AND i.created_at >= date('now','-29 days')
        AND NOT EXISTS (SELECT 1 FROM messages p WHERE p.contact_id = i.contact_id AND p.direction = 'in' AND p.id < i.id AND p.id > COALESCE((SELECT MAX(id) FROM messages y WHERE y.contact_id = i.contact_id AND y.direction = 'out' AND y.id < i.id), 0))`),
    ]);
    const stages = await db.prepare("SELECT stage, COUNT(*) AS n FROM contacts GROUP BY stage").all();
    const agents = await db.prepare(`SELECT u.email, COUNT(c.id) AS assigned, SUM(c.closed = 0) AS open,
        (SELECT COUNT(*) FROM messages m WHERE m.sent_by = u.id AND m.created_at >= date('now','-6 days')) AS replies_week,
        (SELECT ROUND(100.0 * SUM(rating = 3) / COUNT(*)) FROM csat WHERE agent_id = u.id AND created_at >= date('now','-29 days')) AS csat_good_pct
      FROM admin_users u LEFT JOIN contacts c ON c.assigned_to = u.id WHERE u.disabled = 0 GROUP BY u.id ORDER BY u.email`).all();
    const daily = await db.prepare(`SELECT date(created_at) AS day, SUM(direction = 'in') AS received, SUM(direction = 'out') AS sent FROM messages
      WHERE created_at >= date('now','-13 days') GROUP BY day ORDER BY day`).all();
    const csat = await one(`SELECT COUNT(*) AS responses, ROUND(100.0 * SUM(rating = 3) / MAX(COUNT(*), 1)) AS good_pct, SUM(rating = 1) AS bad FROM csat WHERE created_at >= date('now','-29 days')`);
    return json({ contacts, messages: msgs, ...resp, csat, stages: stages.results, agents: agents.results, daily: daily.results, usage: await usage(env) });
  }

  if (res === "export" && a === "contacts.csv" && M === "GET") {
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    const { results } = await db.prepare(`SELECT c.*, (SELECT group_concat(t.name, ';') FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = c.id) AS tags,
      (SELECT email FROM admin_users u WHERE u.id = c.assigned_to) AS assigned_to FROM contacts c ORDER BY c.id`).all<any>();
    const csv = [CSV_COLS.join(","), ...results.map((r) => CSV_COLS.map((k) => cell(r[k])).join(","))].join("\r\n");
    return new Response("﻿" + csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="contacts-${new Date().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store" } });
  }
  if (res === "import" && a === "contacts" && M === "POST") {
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    const { csv } = ((await req.json().catch(() => ({}))) ?? {}) as any;
    if (typeof csv !== "string" || csv.length > 2_000_000) return json({ error: "CSV text required (max 2 MB)" }, 400);
    const rows = parseCsv(csv).slice(0, 5000);
    let created = 0, updated = 0; const errors: string[] = [];
    for (const [i, r] of rows.entries()) {
      const out = await upsertContact(env, r, `import:${user.email}`, ctx);
      if ("error" in out) errors.length < 20 && errors.push(`Row ${i + 2}: ${out.error}`); else out.created ? created++ : updated++;
    }
    return json({ ok: true, created, updated, failed: rows.length - created - updated, errors });
  }

  if (res === "settings") {
    // Internal rows (push signing key, contact links) stay on the server.
    if (M === "GET") return json(Object.fromEntries(Object.entries(await getSettings(env)).filter(([k]) => !/^(vapid$|alias:|agent_off:|hs:)/.test(k))));
    if (M === "PUT") {
      if (!isAdmin) return json({ error: "forbidden" }, 403);
      const b = ((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>;
      const allowed = ["away_enabled", "away_message", "hours_start", "hours_end", "work_days", "tz_offset_minutes", "auto_assign", "assign_roles", "csat_enabled", "csat_question", "custom_fields", "sla_minutes", "job_intake_numbers", "job_ack_message", "read_receipts", "autoclose_hours", "autoclose_message", "biz_location", "biz_name", "biz_address"];
      const stmts = allowed.filter((k) => k in b).map((k) => db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, String(b[k]).slice(0, 1000)));
      if (stmts.length) await db.batch(stmts);
      return json({ ok: true });
    }
  }

  // Merge contact b2 into a (e.g. same person known by phone and by username/BSUID).
  if (res === "merge" && M === "POST") {
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    const { keep, remove } = ((await req.json().catch(() => ({}))) ?? {}) as any;
    const k = Number(keep), r = Number(remove);
    if (!k || !r || k === r) return json({ error: "keep and remove contact ids required" }, 400);
    const both = await db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE id IN (?, ?)").bind(k, r).first<any>();
    if (both.n !== 2) return json({ error: "not_found" }, 404);
    await db.batch([
      db.prepare("UPDATE messages SET contact_id = ?1 WHERE contact_id = ?2").bind(k, r),
      db.prepare("INSERT OR IGNORE INTO contact_tags (contact_id, tag_id) SELECT ?1, tag_id FROM contact_tags WHERE contact_id = ?2").bind(k, r),
      db.prepare("DELETE FROM contact_tags WHERE contact_id = ?").bind(r),
      db.prepare("UPDATE activity SET contact_id = ?1 WHERE contact_id = ?2").bind(k, r),
      db.prepare("UPDATE broadcast_recipients SET contact_id = ?1 WHERE contact_id = ?2 AND NOT EXISTS (SELECT 1 FROM broadcast_recipients x WHERE x.broadcast_id = broadcast_recipients.broadcast_id AND x.contact_id = ?1)").bind(k, r),
      db.prepare("DELETE FROM broadcast_recipients WHERE contact_id = ?").bind(r),
      db.prepare(`UPDATE contacts SET phone = COALESCE(phone, (SELECT phone FROM contacts WHERE id = ?2)), name = COALESCE(name, (SELECT name FROM contacts WHERE id = ?2)),
        email = COALESCE(email, (SELECT email FROM contacts WHERE id = ?2)), company = COALESCE(company, (SELECT company FROM contacts WHERE id = ?2)),
        username = COALESCE(username, (SELECT username FROM contacts WHERE id = ?2)),
        last_inbound_at = MAX(COALESCE(last_inbound_at, ''), COALESCE((SELECT last_inbound_at FROM contacts WHERE id = ?2), '')),
        last_message_at = MAX(COALESCE(last_message_at, ''), COALESCE((SELECT last_message_at FROM contacts WHERE id = ?2), '')) WHERE id = ?1`).bind(k, r),
      // Keep the removed identity so future messages from it land on the kept contact.
      db.prepare("INSERT INTO settings (key, value) VALUES ('alias:' || (SELECT phone_number_id || ':' || wa_user_id FROM contacts WHERE id = ?1), ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(r, String(k)),
      db.prepare("DELETE FROM contacts WHERE id = ?").bind(r),
      db.prepare("INSERT INTO activity (contact_id, user_email, action, detail) VALUES (?, ?, 'merge', ?)").bind(k, user.email, JSON.stringify({ merged: r })),
    ]);
    return json({ ok: true });
  }
  void b2;
  return null;
}
