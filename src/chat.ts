import { Env, json } from "./env.js";
import type { User } from "./auth.js";
import { emit } from "./connectors.js";
import { autoAssign, leastBusy, sendCsat } from "./engage.js";
import { getSettings } from "./extra.js";
import { tokenFor } from "./numbers.js";
import { address, inWindow, sendToContact } from "./send.js";
import { toOggOpus } from "./voice.js";

/** Everyday chat features: reactions, blue ticks + typing, voice notes, locations, staff availability, closing quiet chats. */

const live = (env: Env) => env.SEND_MODE === "live";
const isWa = (c: any) => (c.channel || "whatsapp") === "whatsapp";
async function graphMessage(env: Env, pnid: string, payload: Record<string, unknown>): Promise<string | null> {
  const token = await tokenFor(env, pnid);
  if (!token) return "WHATSAPP_ACCESS_TOKEN not configured";
  try {
    const r = await fetch(`https://graph.facebook.com/${env.GRAPH_API_VERSION}/${pnid}/messages`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...payload }), signal: AbortSignal.timeout(10000) });
    if (r.ok) return null;
    return String(((await r.json().catch(() => ({}))) as any)?.error?.message ?? `HTTP ${r.status}`).slice(0, 300);
  } catch (e) { return (e as Error).message.slice(0, 300); }
}

// ---------- Reactions ----------
/** Stores a customer's reaction on the message it belongs to (an empty emoji removes it). */
export async function saveReaction(env: Env, pnid: string, m: any, side: "in" | "out" = "in") {
  if (typeof m?.reaction?.message_id !== "string") return;
  await env.DB.prepare(`UPDATE messages SET reaction_${side} = ? WHERE phone_number_id = ? AND wa_message_id = ?`).bind(emoji(m.reaction.emoji), pnid, m.reaction.message_id).run();
}
const emoji = (x: unknown) => (typeof x === "string" && x.trim() && !/[\w<>&]/.test(x.replace(/[#*0-9]\uFE0F?\u20E3/g, "")) ? x.trim().slice(0, 30) : null);

// ---------- Blue ticks and "typing…" ----------
/** Marks the customer's newest message as read; with typing, also shows "typing…" until we reply (Meta hides it after 25 s). */
export async function markRead(env: Env, contactId: number, typing = false) {
  if (!live(env) || (await getSettings(env)).read_receipts !== "1") return;
  const m = await env.DB.prepare(`SELECT m.wa_message_id AS id, m.phone_number_id AS pnid, c.channel, c.last_inbound_at FROM messages m JOIN contacts c ON c.id = m.contact_id
    WHERE m.contact_id = ? AND m.direction = 'in' ORDER BY m.id DESC LIMIT 1`).bind(contactId).first<any>();
  if (!m?.id || !isWa(m) || !inWindow(m)) return;
  const err = await graphMessage(env, m.pnid, { status: "read", message_id: m.id, ...(typing ? { typing_indicator: { type: "text" } } : {}) });
  if (err) console.error("read receipt", err);
}

// ---------- Staff availability ----------
/** Chats that arrived while everyone was off duty or full: hand them out as soon as someone is free. */
export async function assignWaiting(env: Env) {
  const db = env.DB;
  await db.prepare("UPDATE contacts SET waiting_assign = 0 WHERE waiting_assign = 1 AND (assigned_to IS NOT NULL OR closed = 1)").run();
  for (const c of (await db.prepare("SELECT id, team_id FROM contacts WHERE waiting_assign = 1 ORDER BY last_message_at LIMIT 50").all<any>()).results) {
    if (!c.team_id) { await autoAssign(env, c.id); continue; }
    const u = await leastBusy(env, c.team_id);
    if (u) await db.prepare("UPDATE contacts SET assigned_to = ?, waiting_assign = 0 WHERE id = ? AND assigned_to IS NULL").bind(u, c.id).run();
  }
}

// ---------- Close quiet chats ----------
/**
 * Closes chats where a person on the team replied last and the customer stayed quiet for the chosen hours. Chats that only got
 * a bot or away message stay open, as do pinned and snoozed ones and those with a follow-up date or a scheduled message.
 */
export async function closeQuiet(env: Env, ctx: ExecutionContext) {
  const s = await getSettings(env), hours = Number(s.autoclose_hours) || 0, db = env.DB;
  if (hours < 1) return;
  const rows = (await db.prepare(`SELECT c.id, c.last_inbound_at FROM contacts c WHERE c.closed = 0 AND c.pinned = 0 AND datetime(c.last_message_at) < datetime('now', ?)
      AND (c.snoozed_until IS NULL OR datetime(c.snoozed_until) < datetime('now')) AND (c.follow_up_at IS NULL OR c.follow_up_at < date('now'))
      AND NOT EXISTS (SELECT 1 FROM scheduled_messages x WHERE x.contact_id = c.id AND x.status = 'pending')
      AND EXISTS (SELECT 1 FROM messages m WHERE m.contact_id = c.id AND m.direction = 'out' AND m.broadcast_id IS NULL AND COALESCE(m.status, '') != 'failed'
        AND (m.sent_by IS NOT NULL OR m.origin = 'phone') AND NOT EXISTS (SELECT 1 FROM messages i WHERE i.contact_id = c.id AND i.direction = 'in' AND i.id > m.id))
    LIMIT 20`).bind(`-${Math.min(hours, 8760)} hours`).all<any>()).results;
  for (const c of rows) {
    if (!(await db.prepare("UPDATE contacts SET closed = 1, close_category = 'Closed automatically' WHERE id = ? AND closed = 0 RETURNING id").bind(c.id).first())) continue;
    const text = s.autoclose_message?.trim();
    if (text && inWindow(c)) {
      await sendToContact(env, c.id, { text }, { label: "auto-close" }, undefined, ctx);
      await db.prepare("UPDATE contacts SET closed = 1 WHERE id = ? AND last_inbound_at IS ?").bind(c.id, c.last_inbound_at).run(); // sending reopens a chat
    }
    await db.prepare("INSERT INTO activity (contact_id, user_email, action, detail) VALUES (?, 'automatic', 'closed', ?)").bind(c.id, JSON.stringify({ quiet_hours: hours })).run();
    await sendCsat(env, c.id, ctx);
    await emit(env, ctx, "conversation.closed", { contact_id: c.id, category: "Closed automatically" });
  }
}

// ---------- API ----------
export async function chatApi(req: Request, env: Env, user: User, path: string[], ctx: ExecutionContext): Promise<Response | null> {
  const db = env.DB, M = req.method, [res, idStr, sub] = path, id = Number(idStr);
  const b = async () => ((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>;

  if (res === "messages" && id && sub === "react" && M === "POST") {
    const raw = (await b()).emoji, e = emoji(raw);
    if (raw && !e) return json({ error: "Choose an emoji" }, 400);
    const m = await db.prepare(`SELECT m.wa_message_id, m.phone_number_id, m.reaction_out, c.* FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.id = ?`).bind(id).first<any>();
    if (!m) return json({ error: "not_found" }, 404);
    if (!isWa(m)) return json({ error: "Reactions work on WhatsApp chats only" }, 422);
    if (m.blocked || m.opted_out) return json({ error: "Messaging is off for this contact" }, 422);
    if (!inWindow(m)) return json({ error: "The 24-hour reply window is closed" }, 422);
    if (live(env)) {
      const dest = address(m);
      if (!dest || !m.wa_message_id || m.wa_message_id.startsWith("sim.")) return json({ error: "This message can't get a reaction" }, 422);
      const err = await graphMessage(env, m.phone_number_id, { recipient_type: "individual", ...dest, type: "reaction", reaction: { message_id: m.wa_message_id, emoji: e ?? "" } });
      if (err) return json({ error: err }, 422);
    }
    await db.prepare("UPDATE messages SET reaction_out = ? WHERE id = ?").bind(e, id).run();
    return json({ ok: true });
  }

  if (res === "contacts" && id && sub === "typing" && M === "POST") { ctx.waitUntil(markRead(env, id, true)); return json({ ok: true }); }

  if (res === "contacts" && id && sub === "voice" && M === "POST") {
    const file = (await req.formData().catch(() => null))?.get("file");
    if (!(file instanceof File)) return json({ error: "file required" }, 400);
    if (file.size > 16e6) return json({ error: "The recording is too long" }, 413);
    const ogg = toOggOpus(new Uint8Array(await file.arrayBuffer()));
    if (!ogg) return json({ error: "This browser's recording format isn't supported. Use a recent Chrome, Edge, Firefox or Safari." }, 415);
    const r = await sendToContact(env, id, { media: new File([ogg as BlobPart], "voice.ogg", { type: "audio/ogg" }), voice: true }, { userId: user.id, label: user.email }, undefined, ctx);
    return json(r, r.ok ? 200 : 422);
  }

  if (res === "contacts" && id && sub === "location" && M === "POST") {
    const d = await b(); let out;
    if (d.ask) out = { ask_location: String(d.text ?? "") };
    else {
      const s = await getSettings(env), at = parseLatLng(s.biz_location);
      if (!at) return json({ error: "Add your business location first (Chat & staff page)" }, 422);
      out = { location: { ...at, name: s.biz_name?.trim() || undefined, address: s.biz_address?.trim() || undefined } };
    }
    const r = await sendToContact(env, id, out, { userId: user.id, label: user.email }, undefined, ctx);
    return json(r, r.ok ? 200 : 422);
  }

  // Anyone can switch themselves on or off duty; admins can do it for everyone and set chat limits.
  if (res === "staff" && id && M === "PATCH") {
    const d = await b(), admin = user.role === "admin";
    if (!admin && (id !== user.id || "max_open" in d)) return json({ error: "forbidden" }, 403);
    const max = "max_open" in d ? Math.min(1000, Math.max(0, Math.floor(Number(d.max_open) || 0))) : null;
    await db.prepare("UPDATE admin_users SET available = COALESCE(?, available), max_open = COALESCE(?, max_open) WHERE id = ?").bind("available" in d ? (d.available ? 1 : 0) : null, max, id).run();
    await assignWaiting(env);
    return json({ ok: true });
  }
  if (res === "staff" && M === "GET") return json((await db.prepare(`SELECT id, email, available, max_open, (SELECT COUNT(*) FROM contacts c WHERE c.assigned_to = u.id AND c.closed = 0) AS open
    FROM admin_users u WHERE disabled = 0 AND (expires_at IS NULL OR expires_at > datetime('now')) ORDER BY email`).all()).results);
  return null;
}

/** "24.4539, 54.3773" -> coordinates, or null. */
export function parseLatLng(x: unknown) {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(String(x ?? ""));
  return m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180 ? { latitude: +m[1], longitude: +m[2] } : null;
}
