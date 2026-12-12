import { Env, list } from "./env.js";
import { getSettings } from "./extra.js";
import { sendToContact, inWindow } from "./send.js";

/** Assigns an unassigned contact to the active user with the fewest open conversations (ties: lowest id). */
export async function autoAssign(env: Env, contactId: number) {
  const s = await getSettings(env);
  if (s.auto_assign !== "1") return;
  const roles = s.assign_roles === "agents" ? "AND u.role = 'reviewer'" : "";
  await env.DB.prepare(`UPDATE contacts SET assigned_to = (SELECT u.id FROM admin_users u WHERE u.disabled = 0 ${roles}
      ORDER BY (SELECT COUNT(*) FROM contacts c WHERE c.assigned_to = u.id AND c.closed = 0), u.id LIMIT 1)
    WHERE id = ? AND assigned_to IS NULL`).bind(contactId).run();
}

/** Sends a 3-button satisfaction survey when a conversation is marked done (only inside the 24h window). */
export async function sendCsat(env: Env, contactId: number, ctx?: ExecutionContext) {
  const s = await getSettings(env);
  if (s.csat_enabled !== "1") return;
  const c = await env.DB.prepare("SELECT last_inbound_at FROM contacts WHERE id = ?").bind(contactId).first<any>();
  if (!c || !inWindow(c)) return;
  await sendToContact(env, contactId, { interactive: s.csat_question, options: ["Good", "Okay", "Bad"], ids: ["csat_3", "csat_2", "csat_1"] }, { label: "survey" }, undefined, ctx);
}

/** Records a survey answer from an inbound button reply. Returns true if it was one. */
export async function recordCsat(env: Env, contactId: number, m: any): Promise<boolean> {
  const rating = /^csat_([123])$/.exec(m?.interactive?.button_reply?.id ?? "")?.[1];
  if (!rating) return false;
  await env.DB.prepare("INSERT INTO csat (contact_id, rating, agent_id) SELECT id, ?, assigned_to FROM contacts WHERE id = ?").bind(Number(rating), contactId).run();
  await env.DB.prepare("UPDATE contacts SET closed = 1 WHERE id = ?").bind(contactId).run(); // a survey answer doesn't reopen the chat
  return true;
}

export const customFields = async (env: Env) => list((await getSettings(env)).custom_fields).slice(0, 20);
