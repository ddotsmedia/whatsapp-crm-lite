import { saveReaction } from "./chat.js";
import { Env } from "./env.js";

/**
 * WhatsApp Business App coexistence (same number on the phone app and the Cloud API). Handles the webhook fields
 * smb_message_echoes (messages the team sent from the phone app), history (past chats synced at onboarding) and
 * smb_app_state_sync (phone contacts). Echoes and history are stored without triggering bots or automations.
 */
export const COEXIST_FIELDS = ["smb_message_echoes", "history", "smb_app_state_sync"];
const digits = (x: unknown) => String(x ?? "").replace(/\D/g, "");
const textOf = (m: any) => m?.text?.body ?? m?.[m?.type]?.caption ?? (m?.type && m.type !== "text" ? `[${m.type}]` : null);

async function contactFor(env: Env, pnid: string, wa: string, name?: string | null) {
  const db = env.DB;
  const c = await db.prepare("SELECT id FROM contacts WHERE phone_number_id = ? AND (wa_user_id = ? OR phone = ?)").bind(pnid, wa, wa).first<{ id: number }>();
  if (c) { if (name) await db.prepare("UPDATE contacts SET name = COALESCE(name, ?) WHERE id = ?").bind(name, c.id).run(); return c.id; }
  return (await db.prepare("INSERT INTO contacts (phone_number_id, wa_user_id, phone, name) VALUES (?, ?, ?, ?) RETURNING id").bind(pnid, wa, wa, name ?? null).first<{ id: number }>())!.id;
}

async function save(env: Env, pnid: string, contactId: number, m: any, dir: "in" | "out", origin: string) {
  if (m?.type === "reaction") { await saveReaction(env, pnid, m, dir); return 1; }
  const at = m.timestamp ? new Date(Number(m.timestamp) * 1000).toISOString().replace("T", " ").slice(0, 19) : null;
  const r = await env.DB.prepare(`INSERT OR IGNORE INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, status, origin, sent_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`)
    .bind(contactId, pnid, String(m.id ?? crypto.randomUUID()), dir, String(m.type ?? "text").slice(0, 30), textOf(m) ? String(textOf(m)).slice(0, 4096) : null,
      dir === "out" ? String(m.history_context?.status ?? "sent").toLowerCase().slice(0, 20) : "received", origin, dir === "out" ? at : null, at).run();
  if (r.meta.changes && at) await env.DB.prepare(`UPDATE contacts SET last_message_at = MAX(COALESCE(last_message_at, ''), ?)${dir === "in" ? ", last_inbound_at = MAX(COALESCE(last_inbound_at, ''), ?2)" : ""} WHERE id = ?3`)
    .bind(at, at, contactId).run();
  return r.meta.changes;
}

/** Returns the number of messages/contacts saved. */
export async function handleCoexist(env: Env, field: string, v: any): Promise<number> {
  const pnid = String(v?.metadata?.phone_number_id ?? ""), biz = digits(v?.metadata?.display_phone_number);
  let n = 0;
  if (field === "smb_message_echoes") {
    for (const m of (Array.isArray(v.message_echoes) ? v.message_echoes : []).slice(0, 100)) {
      const to = digits(m.to); if (!to) continue;
      n += await save(env, pnid, await contactFor(env, pnid, to), m, "out", "phone");
    }
  } else if (field === "history") {
    for (const h of (Array.isArray(v.history) ? v.history : []).slice(0, 20))
      for (const t of (Array.isArray(h.threads) ? h.threads : []).slice(0, 500)) {
        const wa = digits(t.id); if (!wa) continue;
        const cid = await contactFor(env, pnid, wa);
        for (const m of (Array.isArray(t.messages) ? t.messages : []).slice(0, 1000))
          n += await save(env, pnid, cid, m, digits(m.from) === wa || (biz && digits(m.from) !== biz) ? "in" : "out", "history");
      }
  } else if (field === "smb_app_state_sync") {
    for (const s of (Array.isArray(v.state_sync) ? v.state_sync : []).slice(0, 500)) {
      const wa = digits(s.contact?.phone_number); if (s.type !== "contact" || !wa || s.action === "remove") continue;
      await contactFor(env, pnid, wa, s.contact?.full_name || s.contact?.first_name || null); n++;
    }
  }
  return n;
}
