import { Env, json, list } from "./env.js";
import type { User } from "./auth.js";
import { adminApi } from "./admin.js";
import { customFields } from "./engage.js";
import { pushToUser, serviceAllowance } from "./round7.js";

/** Macros (one click, several actions), @mentions in notes, required details before closing, and the My work page. */

// ---------- Required details ----------
const LABELS: Record<string, string> = { name: "Name", email: "Email", company: "Company", assigned_to: "Assigned to", deal_value: "Deal value", close_category: "Closing category", value: "Deal value" };
const KINDS = { chat: ["name", "email", "company", "assigned_to", "deal_value", "close_category"], deal: ["name", "email", "company", "value", "assigned_to"] } as const;
type Kind = keyof typeof KINDS;
const requiredFields = async (env: Env, kind: Kind) =>
  list((await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(`required_${kind}`).first<{ value: string }>())?.value);
const options = async (env: Env, kind: Kind) => [...KINDS[kind].map((k) => ({ key: k as string, label: LABELS[k] })), ...(await customFields(env)).map((k) => ({ key: `custom:${k}`, label: k }))];

/** Labels of the required details still empty. `over` holds values set in the same step (e.g. the closing category). */
async function missing(env: Env, kind: Kind, contact: any, over: Record<string, unknown>) {
  const req = await requiredFields(env, kind);
  if (!req.length) return [];
  const known = await options(env, kind), custom = JSON.parse(contact.custom_json || "{}");
  const row: Record<string, unknown> = { ...contact, close_category: null, ...over };
  return known.filter(({ key }) => req.includes(key)).filter(({ key }) => {
    const v = key.startsWith("custom:") ? custom[key.slice(7)] : row[key];
    return v == null || String(v).trim() === "" || (key === "value" && !(Number(v) > 0));
  }).map((o) => o.label);
}
/** Null when the chat may be closed, else the error to show. Chats that are already closed pass. */
export async function closeBlocked(env: Env, contactId: number, over: Record<string, unknown> = {}): Promise<string | null> {
  const c = await env.DB.prepare("SELECT * FROM contacts WHERE id = ?").bind(contactId).first<any>();
  if (!c || c.closed) return null;
  const m = await missing(env, "chat", c, over);
  return m.length ? `Fill in before closing: ${m.join(", ")}` : null;
}
/** The same check for a deal moving to a won or lost stage. */
export async function dealBlocked(env: Env, dealId: number, stageId: number, over: Record<string, unknown> = {}): Promise<string | null> {
  const st = await env.DB.prepare("SELECT kind FROM pipeline_stages WHERE id = ?").bind(stageId).first<{ kind: string }>();
  const d = await env.DB.prepare("SELECT * FROM deals WHERE id = ?").bind(dealId).first<any>();
  if (!st || !d || st.kind === "open" || d.status === st.kind) return null;
  const c = await env.DB.prepare("SELECT * FROM contacts WHERE id = ?").bind(d.contact_id).first<any>();
  const m = await missing(env, "deal", c, { value: d.value, assigned_to: d.assigned_to, ...over });
  return m.length ? `Fill in before closing this deal: ${m.join(", ")}` : null;
}

// ---------- @mentions ----------
/** Records who a note mentions (@name = the part of the email before the @, or the whole email) and alerts them. */
export async function saveMentions(env: Env, contactId: number, noteId: number, text: string, by: User, ctx?: ExecutionContext) {
  const names = new Set([...text.matchAll(/(?:^|[^\w.@])@([\w+-]+(?:\.[\w+-]+)*(?:@[\w-]+(?:\.[\w-]+)+)?)/g)].map((m) => m[1].toLowerCase()));
  if (!names.size) return;
  const users = (await env.DB.prepare("SELECT id, email FROM admin_users WHERE disabled = 0 AND id <> ? AND (expires_at IS NULL OR expires_at > datetime('now'))").bind(by.id).all<{ id: number; email: string }>()).results;
  for (const u of users.filter((x) => names.has(x.email.toLowerCase()) || names.has(x.email.split("@")[0].toLowerCase()))) {
    await env.DB.prepare("INSERT INTO mentions (note_id, contact_id, user_id, by_email) VALUES (?, ?, ?, ?)").bind(noteId, contactId, u.id, by.email).run();
    const p = pushToUser(env, u.id, { title: `${by.email.split("@")[0]} mentioned you`, body: text.slice(0, 140), url: "/admin/#mywork" }).catch((e) => console.error("push", e.message));
    ctx?.waitUntil(p);
  }
}

// ---------- Macros ----------
const ACTIONS = ["send_text", "send_template", "tag", "stage", "assign", "note", "task", "snooze", "close"];
type Action = { type: string; value?: string };
function cleanActions(raw: unknown): Action[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > 10) return null;
  const out = raw.map((a: any) => ({ type: String(a?.type ?? ""), value: String(a?.value ?? "").trim().slice(0, 4000) }));
  return out.every((a) => ACTIONS.includes(a.type) && (a.value || a.type === "close")) ? out : null;
}
/** Runs the actions in order through the normal API, so every rule and event applies. Stops at the first failure. */
async function runMacro(env: Env, user: User, macro: { name: string; actions: Action[] }, contactId: number, ctx: ExecutionContext): Promise<string | null> {
  const c = await env.DB.prepare("SELECT id, name FROM contacts WHERE id = ?").bind(contactId).first<any>();
  if (!c) return "Contact not found";
  const who = (v?: string) => (v === "me" ? user.id : Number(v));
  const closing = macro.actions.find((a) => a.type === "close"), assign = macro.actions.find((a) => a.type === "assign");
  if (closing) { // check first, so a macro doesn't message the customer and then fail to close
    const why = await closeBlocked(env, contactId, { close_category: closing.value, ...(assign ? { assigned_to: who(assign.value) } : {}) });
    if (why) return why;
  }
  const call = async (path: string, method: string, body: unknown) => {
    const r = await adminApi(new Request(`http://macro/api/${path}`, { method, body: JSON.stringify(body) }), env, user, path.split("/"), ctx);
    if (r.ok) return null;
    const e = ((await r.json().catch(() => ({}))) as any).error;
    return String(e ?? `HTTP ${r.status}`);
  };
  for (const a of macro.actions) {
    const v = (a.value ?? "").replaceAll("{{name}}", c.name || ""), base = `contacts/${contactId}`;
    const err = a.type === "send_text" ? await call(`${base}/messages`, "POST", { text: v })
      : a.type === "send_template" ? await call(`${base}/messages`, "POST", { template_id: Number(v), params: [c.name || ""] })
      : a.type === "tag" ? await call(`${base}/tags`, "POST", { name: v })
      : a.type === "stage" ? await call(base, "PATCH", { stage: v })
      : a.type === "assign" ? await call(base, "PATCH", { assigned_to: who(v) })
      : a.type === "note" ? await call(`${base}/notes`, "POST", { body: v })
      : a.type === "task" ? await call("tasks", "POST", { contact_id: contactId, title: v, due_at: new Date(Date.now() + 864e5).toISOString() })
      : a.type === "snooze" ? await call(`snooze/${contactId}`, "POST", { until: new Date(Date.now() + Math.min(720, Math.max(1, Number(v) || 1)) * 36e5).toISOString() })
      : await call(`${base}/close`, "POST", { category: v || null });
    if (err) return `${a.type.replace("_", " ")}: ${err}`;
  }
  await env.DB.prepare("INSERT INTO activity (contact_id, user_email, action, detail) VALUES (?, ?, 'macro', ?)").bind(contactId, user.email, JSON.stringify({ name: macro.name })).run();
  return null;
}

// ---------- API ----------
export async function productivityApi(req: Request, env: Env, user: User, path: string[], ctx: ExecutionContext): Promise<Response | null> {
  const db = env.DB, M = req.method, [res, idStr, sub] = path, id = Number(idStr), isAdmin = user.role === "admin";
  if (!["macros", "mentions", "required-fields", "my-work"].includes(res)) return null;
  const body = async () => ((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>;
  const forbidden = () => json({ error: "forbidden" }, 403);

  if (res === "required-fields") {
    if (M === "GET") return json({ chat: await requiredFields(env, "chat"), deal: await requiredFields(env, "deal"), chat_options: await options(env, "chat"), deal_options: await options(env, "deal") });
    if (!isAdmin) return forbidden();
    if (M === "PUT") {
      const b = await body();
      for (const kind of ["chat", "deal"] as const) {
        if (!Array.isArray(b[kind])) continue;
        const ok = (await options(env, kind)).map((o) => o.key).filter((k) => b[kind].includes(k));
        await db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(`required_${kind}`, ok.join(",")).run();
      }
      return json({ ok: true });
    }
  }

  if (res === "mentions" && M === "POST" && idStr === "read") { // {id} marks one, no id marks all
    const one = Number((await body()).id) || null;
    await db.prepare("UPDATE mentions SET read_at = datetime('now') WHERE user_id = ?1 AND read_at IS NULL AND (?2 IS NULL OR id = ?2)").bind(user.id, one).run();
    return json({ ok: true });
  }

  if (res === "macros") {
    if (M === "GET") return json((await db.prepare("SELECT * FROM macros ORDER BY name").all<any>()).results.map(({ actions_json, ...m }) => ({ ...m, actions: JSON.parse(actions_json) })));
    if (M === "POST" && id && sub === "run") {
      const m = await db.prepare("SELECT * FROM macros WHERE id = ?").bind(id).first<any>();
      if (!m) return json({ error: "not_found" }, 404);
      const b = await body(), ids = [...new Set<number>((Array.isArray(b.contact_ids) ? b.contact_ids : []).map(Number).filter(Boolean))].slice(0, 100);
      if (!ids.length) return json({ error: "No contacts selected" }, 400);
      const errors: { contact_id: number; error: string }[] = [];
      for (const cid of ids) { const e = await runMacro(env, user, { name: m.name, actions: JSON.parse(m.actions_json) }, cid, ctx); if (e) errors.push({ contact_id: cid, error: e }); }
      await db.prepare("UPDATE macros SET runs = runs + 1 WHERE id = ?").bind(id).run();
      if (errors.length === ids.length) return json({ error: errors[0].error, errors }, 422);
      return json({ ok: true, done: ids.length - errors.length, errors });
    }
    if (!isAdmin) return forbidden();
    if (M === "POST" || (M === "PUT" && id)) {
      const b = await body(), name = String(b.name ?? "").trim().slice(0, 80), actions = cleanActions(b.actions);
      if (!name || !actions) return json({ error: "A name and 1 to 10 actions, each with a value, are required" }, 400);
      const r = M === "PUT" ? await db.prepare("UPDATE macros SET name = ?, actions_json = ? WHERE id = ? RETURNING id").bind(name, JSON.stringify(actions), id).first()
        : await db.prepare("INSERT INTO macros (name, actions_json, created_by) VALUES (?, ?, ?) RETURNING id").bind(name, JSON.stringify(actions), user.email).first();
      return r ? json(r, M === "PUT" ? 200 : 201) : json({ error: "not_found" }, 404);
    }
    if (M === "DELETE" && id) { await db.prepare("DELETE FROM macros WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }

  if (res === "my-work" && M === "GET") {
    const all = async (sql: string, ...a: unknown[]) => (await db.prepare(sql).bind(...a).all<any>()).results;
    const mentions = await all(`SELECT x.id, x.contact_id, x.by_email, x.created_at, n.body, c.name, c.phone, c.username FROM mentions x JOIN internal_notes n ON n.id = x.note_id JOIN contacts c ON c.id = x.contact_id
      WHERE x.user_id = ? AND x.read_at IS NULL ORDER BY x.id DESC LIMIT 50`, user.id);
    if (idStr === "count") return json({ mentions: mentions.length });
    const LAST_IN = "(SELECT direction FROM messages m WHERE m.contact_id = c.id ORDER BY m.id DESC LIMIT 1) = 'in'";
    const OPEN = "c.closed = 0 AND c.blocked = 0 AND (c.snoozed_until IS NULL OR julianday(c.snoozed_until) <= julianday('now'))";
    const [chats, tasks, appointments, calls, follow_ups, un] = await Promise.all([
      all(`SELECT c.id AS contact_id, c.name, c.phone, c.username, c.last_inbound_at FROM contacts c WHERE c.assigned_to = ? AND ${OPEN} AND ${LAST_IN} ORDER BY c.last_inbound_at LIMIT 50`, user.id),
      all(`SELECT t.id, t.title, t.due_at, t.contact_id, c.name, c.phone, c.username, julianday(t.due_at) < julianday('now') AS overdue FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id
        WHERE t.assigned_to = ? AND t.done = 0 AND (t.due_at IS NULL OR julianday(t.due_at) <= julianday('now', '+1 day')) ORDER BY t.due_at IS NULL, julianday(t.due_at) LIMIT 50`, user.id),
      all(`SELECT a.id, a.title, a.starts_at, a.contact_id, c.name, c.phone, c.username FROM appointments a JOIN contacts c ON c.id = a.contact_id
        WHERE COALESCE(a.assigned_to, c.assigned_to) = ? AND a.status IN ('booked','confirmed') AND julianday(a.starts_at) BETWEEN julianday('now', '-1 hour') AND julianday('now', '+1 day') ORDER BY julianday(a.starts_at) LIMIT 50`, user.id),
      all(`SELECT k.id, k.created_at, k.contact_id, c.name, c.phone, c.username FROM calls k JOIN contacts c ON c.id = k.contact_id
        WHERE c.assigned_to = ? AND k.direction = 'in' AND k.status IN ('missed','no_answer') AND k.created_at >= datetime('now', '-3 days')
          AND NOT EXISTS (SELECT 1 FROM calls z WHERE z.contact_id = k.contact_id AND z.id > k.id) ORDER BY k.id DESC LIMIT 50`, user.id),
      all(`SELECT c.id AS contact_id, c.name, c.phone, c.username, c.follow_up_at FROM contacts c WHERE c.assigned_to = ? AND c.closed = 0 AND c.follow_up_at <= date('now') ORDER BY c.follow_up_at LIMIT 50`, user.id),
      db.prepare(`SELECT COUNT(*) AS n FROM contacts c WHERE c.assigned_to IS NULL AND ${OPEN} AND ${LAST_IN}`).first<{ n: number }>(),
    ]);
    const warnings = isAdmin ? (await serviceAllowance(env)).filter((n) => n.used >= n.free * 0.8) : [];
    return json({ mentions, chats, tasks, appointments, calls, follow_ups, unassigned_waiting: un?.n ?? 0, allowance_warnings: warnings });
  }
  return json({ error: "not_found" }, 404);
}
