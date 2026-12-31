import { Env, list } from "./env.js";
import { getSettings } from "./extra.js";
import { sendToContact, inWindow } from "./send.js";

/** Assigns an unassigned contact to the active user with the fewest open conversations (ties: lowest id). */
export async function autoAssign(env: Env, contactId: number) {
  const s = await getSettings(env);
  if (s.auto_assign !== "1") return;
  const roles = s.assign_roles === "agents" ? "AND u.role = 'reviewer'" : "";
  await env.DB.prepare(`UPDATE contacts SET assigned_to = (SELECT u.id FROM admin_users u WHERE ${FREE} ${roles} ORDER BY ${LOAD}, u.id LIMIT 1) WHERE id = ? AND assigned_to IS NULL`).bind(contactId).run();
  await env.DB.prepare("UPDATE contacts SET waiting_assign = (assigned_to IS NULL) WHERE id = ?").bind(contactId).run();
}
const LOAD = "(SELECT COUNT(*) FROM contacts c WHERE c.assigned_to = u.id AND c.closed = 0)";
/** On duty and below their own limit of open chats. */
const FREE = `u.disabled = 0 AND u.available = 1 AND (u.max_open = 0 OR ${LOAD} < u.max_open)`;
/** The free team member with the fewest open chats; null when nobody is free. */
export const leastBusy = async (env: Env, teamId: number) => (await env.DB.prepare(`SELECT u.id FROM team_members tm JOIN admin_users u ON u.id = tm.user_id WHERE tm.team_id = ? AND ${FREE} ORDER BY ${LOAD}, u.id LIMIT 1`)
  .bind(teamId).first<{ id: number }>())?.id ?? null;

/** Sends a 3-button satisfaction survey when a conversation is marked done (only inside the 24h window). */
export async function sendCsat(env: Env, contactId: number, ctx?: ExecutionContext) {
  const s = await getSettings(env);
  if (s.csat_enabled !== "1") return;
  const c = await env.DB.prepare("SELECT last_inbound_at FROM contacts WHERE id = ?").bind(contactId).first<any>();
  if (!c || !inWindow(c)) return;
  await sendToContact(env, contactId, { interactive: s.csat_question, options: ["Good", "Okay", "Bad"], ids: ["csat_3", "csat_2", "csat_1"] }, { label: "survey" }, undefined, ctx);
  await env.DB.prepare("UPDATE contacts SET closed = 1 WHERE id = ? AND last_inbound_at IS ?").bind(contactId, c.last_inbound_at).run(); // sending reopens a chat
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
