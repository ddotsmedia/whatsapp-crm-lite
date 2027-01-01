import { Env, json, list } from "./env.js";
import { User } from "./auth.js";
import { numberTaken } from "./workspaces.js";

/**
 * Multiple WhatsApp numbers. Numbers come from config (ALLOWED_PHONE_NUMBER_IDS + NUMBER_LABELS) and from the
 * wa_numbers table that admins manage on the Numbers page. A number can carry its own access token and WABA id.
 */
type Num = { id: string; label: string; display_phone?: string | null; waba_id?: string | null; source: "config" | "app"; active: boolean };

const rows = async (env: Env) => (await env.DB.prepare("SELECT * FROM wa_numbers ORDER BY created_at").all<any>()).results;

export async function numbers(env: Env, all = false): Promise<Num[]> {
  const labels = Object.fromEntries(list(env.NUMBER_LABELS).map((x) => x.split(":")).map(([k, ...v]) => [k, v.join(":")]));
  const out = new Map<string, Num>(list(env.ALLOWED_PHONE_NUMBER_IDS).map((id) => [id, { id, label: labels[id] || id, source: "config", active: true }]));
  for (const r of await rows(env)) {
    if (!r.active && !all) { if (out.get(r.phone_number_id)?.source !== "config") out.delete(r.phone_number_id); continue; }
    out.set(r.phone_number_id, { id: r.phone_number_id, label: r.label || labels[r.phone_number_id] || r.display_phone || r.phone_number_id, display_phone: r.display_phone, waba_id: r.waba_id,
      source: out.has(r.phone_number_id) ? "config" : "app", active: !!r.active || out.has(r.phone_number_id) });
  }
  return [...out.values()];
}

export const allowedIds = async (env: Env) => (await numbers(env)).map((n) => n.id);
export const allowedWabas = async (env: Env) => {
  const w = list(env.ALLOWED_WABA_IDS);
  if (!w.length) return w; // empty = any WABA
  return [...new Set([...w, ...(await rows(env)).filter((r) => r.active && r.waba_id).map((r) => String(r.waba_id))])];
};
export const tokenFor = async (env: Env, pnid: string) =>
  (await env.DB.prepare("SELECT access_token FROM wa_numbers WHERE phone_number_id = ? AND active = 1").bind(pnid).first<{ access_token: string | null }>())?.access_token || env.WHATSAPP_ACCESS_TOKEN;

const TAKEN = "This number already belongs to another workspace";
const s = (x: unknown, n = 200) => (x == null || String(x).trim() === "" ? null : String(x).trim().slice(0, n));

export async function numbersApi(req: Request, env: Env, user: User, path: string[]): Promise<Response | null> {
  if (path[0] !== "numbers") return null;
  const db = env.DB, M = req.method, id = path[1] ? decodeURIComponent(path[1]) : "";
  if (M === "GET" && !id) {
    const stats = (await db.prepare(`SELECT phone_number_id AS id, COUNT(*) AS contacts, SUM(closed = 0) AS open, MAX(last_message_at) AS last_message_at FROM contacts GROUP BY phone_number_id`).all<any>()).results;
    const tok = new Set((await rows(env)).filter((r) => r.access_token).map((r) => r.phone_number_id));
    return json((await numbers(env, true)).map((n) => ({ ...n, has_token: tok.has(n.id), ...(stats.find((x) => x.id === n.id) ?? { contacts: 0, open: 0, last_message_at: null }), id: n.id })));
  }
  if (user.role !== "admin") return json({ error: "admin only" }, 403);
  const b = (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
  if (M === "POST" && !id) {
    const pnid = String(b.phone_number_id ?? "").replace(/\D/g, "");
    if (pnid.length < 5 || pnid.length > 30) return json({ error: "phone_number_id must be the numeric ID from Meta (WhatsApp Manager › Phone numbers)" }, 400);
    if (await numberTaken(env, pnid)) return json({ error: TAKEN }, 409);
    await db.prepare(`INSERT INTO wa_numbers (phone_number_id, label, display_phone, waba_id, access_token) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(phone_number_id) DO UPDATE SET label = excluded.label, display_phone = excluded.display_phone, waba_id = excluded.waba_id,
      access_token = COALESCE(excluded.access_token, wa_numbers.access_token), active = 1`)
      .bind(pnid, s(b.label, 80), s(b.display_phone, 30), s(b.waba_id, 30), s(b.access_token, 1000)).run();
    return json({ ok: true, id: pnid }, 201);
  }
  if (M === "PATCH" && id) {
    if (await numberTaken(env, id)) return json({ error: TAKEN }, 409);
    const cur = await db.prepare("SELECT * FROM wa_numbers WHERE phone_number_id = ?").bind(id).first<any>();
    if (!cur) await db.prepare("INSERT INTO wa_numbers (phone_number_id) VALUES (?)").bind(id).run(); // a config number being labelled
    await db.prepare(`UPDATE wa_numbers SET label = COALESCE(?2, label), display_phone = COALESCE(?3, display_phone), waba_id = COALESCE(?4, waba_id),
      access_token = CASE WHEN ?5 = '' THEN NULL ELSE COALESCE(?5, access_token) END, active = COALESCE(?6, active) WHERE phone_number_id = ?1`)
      .bind(id, s(b.label, 80), s(b.display_phone, 30), s(b.waba_id, 30), b.access_token === "" ? "" : s(b.access_token, 1000), b.active == null ? null : b.active ? 1 : 0).run();
    return json({ ok: true });
  }
  if (M === "DELETE" && id) {
    const used = await db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE phone_number_id = ?").bind(id).first<{ n: number }>();
    if (used?.n) await db.prepare("UPDATE wa_numbers SET active = 0 WHERE phone_number_id = ?").bind(id).run(); // keep history, stop receiving
    else await db.prepare("DELETE FROM wa_numbers WHERE phone_number_id = ?").bind(id).run();
    return json({ ok: true, deactivated: !!used?.n });
  }
  return json({ error: "not_found" }, 404);
}
