import { Env, json } from "./env.js";
import { User } from "./auth.js";
import { tokenFor } from "./numbers.js";
import { bus } from "./nest/events.js";
import { maybeVoiceAgent } from "./voiceagent.js";

/**
 * WhatsApp Calling API with a browser softphone. Meta sends call events on the "calls" webhook field; the
 * agent's browser does WebRTC and this server only relays SDP: user-initiated calls arrive with an SDP offer
 * (answer = pre_accept + accept with the browser's SDP answer); business-initiated calls send the browser's
 * offer with action "connect" and get Meta's answer on the webhook. Business-initiated calls need the customer's
 * permission first (interactive call_permission_request). Needs CALLING_ENABLED=1; with SEND_MODE other than
 * "live" nothing is sent to Meta and calls are simulated.
 */
const live = (env: Env) => env.SEND_MODE === "live";
const sdpOk = (s: unknown) => typeof s === "string" && s.startsWith("v=0") && s.length < 20000;
const push = (e: Record<string, unknown>) => bus.emit("call", e);

export async function graph(env: Env, pnid: string, body: Record<string, unknown>) {
  const token = await tokenFor(env, pnid);
  if (!token) return { ok: false, error: "WHATSAPP_ACCESS_TOKEN not configured" } as const;
  const r = await fetch(`https://graph.facebook.com/${env.GRAPH_API_VERSION}/${pnid}/calls`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...body }), signal: AbortSignal.timeout(15000) });
  const j = (await r.json().catch(() => ({}))) as any;
  return r.ok ? ({ ok: true, data: j } as const) : ({ ok: false, error: String(j.error?.message ?? `HTTP ${r.status}`).slice(0, 300) } as const);
}

/** One call object from the "calls" webhook field. */
export async function handleCallEvent(env: Env, pnid: string, call: any) {
  const db = env.DB, waId = String(call.id ?? ""), ev = String(call.event ?? call.status ?? "").toLowerCase();
  let row = waId ? await db.prepare("SELECT * FROM calls WHERE wa_call_id = ?").bind(waId).first<any>() : null;
  const peer = String(call.direction === "BUSINESS_INITIATED" ? call.to ?? "" : call.from ?? "");
  if (!row) {
    const c = await db.prepare("SELECT id FROM contacts WHERE phone_number_id = ? AND (phone = ? OR wa_user_id = ?)").bind(pnid, peer, peer).first<any>();
    row = await db.prepare("INSERT INTO calls (contact_id, wa_call_id, direction, status, phone_number_id) VALUES (?, ?, ?, ?, ?) RETURNING *")
      .bind(c?.id ?? null, waId, call.direction === "BUSINESS_INITIATED" ? "out" : "in", "event", pnid).first<any>();
  }
  if (ev === "connect" && call.session?.sdp_type === "offer" && sdpOk(call.session.sdp)) { // customer is calling us
    await db.prepare("UPDATE calls SET status = 'ringing', sdp_offer = ? WHERE id = ?").bind(call.session.sdp, row.id).run();
    push({ type: "incoming", id: row.id, contact_id: row.contact_id, from: peer });
    await maybeVoiceAgent(env, row.id);
  } else if (ev === "connect" && call.session?.sdp_type === "answer" && sdpOk(call.session.sdp)) { // customer picked up our call
    await db.prepare("UPDATE calls SET status = 'in_progress', sdp_answer = ?, answered_at = datetime('now') WHERE id = ?").bind(call.session.sdp, row.id).run();
    push({ type: "answered", id: row.id, sdp: call.session.sdp });
  } else if (ev === "terminate" || ["completed", "failed", "rejected", "no_answer"].includes(ev)) {
    const secs = Number(call.duration) || null;
    await db.prepare("UPDATE calls SET status = ?, seconds = COALESCE(?, seconds, CAST((julianday('now') - julianday(answered_at)) * 86400 AS INT)), ended_at = datetime('now') WHERE id = ?")
      .bind(String(call.status ?? (row.answered_at ? "completed" : "missed")).toLowerCase().slice(0, 30), secs, row.id).run();
    push({ type: "ended", id: row.id });
  } else if (ev) await db.prepare("UPDATE calls SET status = ? WHERE id = ? AND status NOT IN ('ringing','in_progress')").bind(ev.slice(0, 30), row.id).run();
}

/** Customer's answer to a call permission request (an interactive message). True = handled. */
export async function callPermissionReply(env: Env, contactId: number, m: any): Promise<boolean> {
  const r = m?.interactive?.call_permission_reply;
  if (m?.type !== "interactive" || !r) return false;
  const until = r.response === "accept" ? (r.is_permanent ? "9999-12-31" : r.expiration_timestamp ? new Date(Number(r.expiration_timestamp) * 1000).toISOString() : new Date(Date.now() + 7 * 864e5).toISOString()) : null;
  await env.DB.prepare("UPDATE contacts SET call_permission_until = ? WHERE id = ?").bind(until, contactId).run();
  return true;
}

export async function callingApi(req: Request, env: Env, user: User, path: string[]): Promise<Response | null> {
  if (path[0] !== "wacall") return null;
  const db = env.DB, M = req.method, sub = path[1], id = Number(sub), act = path[2];
  if (M === "GET" && sub === "active") return json((await db.prepare(`SELECT k.id, k.contact_id, k.direction, k.status, k.created_at, c.name, c.phone FROM calls k LEFT JOIN contacts c ON c.id = k.contact_id
    WHERE k.status IN ('ringing','calling','in_progress') AND k.created_at >= datetime('now', '-2 hours') ORDER BY k.id DESC`).all()).results);
  if (M === "GET" && id) return json(await db.prepare("SELECT id, contact_id, direction, status, sdp_offer, sdp_answer FROM calls WHERE id = ?").bind(id).first());
  if (M !== "POST") return json({ error: "not_found" }, 404);
  if (env.CALLING_ENABLED !== "1") return json({ error: "Calling is off. Set CALLING_ENABLED=1 once your number has the WhatsApp Calling API enabled in Meta." }, 501);
  const b = (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);

  if (sub === "permission") { // ask the customer for permission to call them
    const c = await db.prepare("SELECT * FROM contacts WHERE id = ?").bind(Number(b.contact_id)).first<any>();
    if (!c) return json({ error: "Contact not found" }, 404);
    if (!c.phone) return json({ error: "This customer hides their number. Ask for their phone number first." }, 422);
    if (live(env)) {
      const token = await tokenFor(env, c.phone_number_id);
      const r = await fetch(`https://graph.facebook.com/${env.GRAPH_API_VERSION}/${c.phone_number_id}/messages`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: c.phone, type: "interactive",
          interactive: { type: "call_permission_request", action: { name: "call_permission_request" }, body: { text: String(b.text || "We'd like to call you about your enquiry. Is that OK?").slice(0, 1000) } } }), signal: AbortSignal.timeout(15000) });
      if (!r.ok) return json({ error: String(((await r.json().catch(() => ({}))) as any).error?.message ?? `HTTP ${r.status}`) }, 502);
    }
    return json({ ok: true, status: live(env) ? "sent" : "simulated" });
  }
  if (sub === "start") { // business-initiated: browser sends its SDP offer
    const c = await db.prepare("SELECT * FROM contacts WHERE id = ?").bind(Number(b.contact_id)).first<any>();
    if (!c?.phone) return json({ error: "Contact not found or has no phone number" }, 404);
    if (!sdpOk(b.sdp)) return json({ error: "sdp offer required" }, 400);
    if (live(env) && !(c.call_permission_until && c.call_permission_until > new Date().toISOString())) return json({ error: "This customer hasn't allowed calls yet. Use 'Ask permission to call' first.", need_permission: true }, 409);
    const row = await db.prepare("INSERT INTO calls (contact_id, direction, status, by_user, phone_number_id, sdp_offer) VALUES (?, 'out', ?, ?, ?, ?) RETURNING id")
      .bind(c.id, live(env) ? "calling" : "simulated", user.email, c.phone_number_id, b.sdp).first<{ id: number }>();
    if (!live(env)) return json({ ok: true, id: row!.id, status: "simulated" });
    const r = await graph(env, c.phone_number_id, { to: c.phone, action: "connect", session: { sdp_type: "offer", sdp: b.sdp } });
    if (!r.ok) { await db.prepare("UPDATE calls SET status = 'failed', ended_at = datetime('now') WHERE id = ?").bind(row!.id).run(); return json({ error: r.error }, 502); }
    await db.prepare("UPDATE calls SET wa_call_id = ? WHERE id = ?").bind(String(r.data?.calls?.[0]?.id ?? ""), row!.id).run();
    return json({ ok: true, id: row!.id, status: "calling" });
  }
  const call = id ? await db.prepare("SELECT * FROM calls WHERE id = ?").bind(id).first<any>() : null;
  if (!call) return json({ error: "Call not found" }, 404);
  const meta = (action: string, extra: Record<string, unknown> = {}) => live(env) && call.wa_call_id ? graph(env, call.phone_number_id, { call_id: call.wa_call_id, action, ...extra }) : Promise.resolve({ ok: true } as const);
  if (act === "answer") {
    if (call.status !== "ringing") return json({ error: "This call is no longer ringing" }, 409);
    if (!sdpOk(b.sdp)) return json({ error: "sdp answer required" }, 400);
    const session = { sdp_type: "answer", sdp: b.sdp };
    for (const a of ["pre_accept", "accept"]) { const r = await meta(a, { session }); if (!r.ok) return json({ error: r.error }, 502); }
    await db.prepare("UPDATE calls SET status = 'in_progress', sdp_answer = ?, by_user = ?, answered_at = datetime('now') WHERE id = ?").bind(b.sdp, user.email, id).run();
    push({ type: "taken", id, by: user.email });
    return json({ ok: true });
  }
  if (act === "reject" || act === "end") {
    const r = await meta(act === "reject" ? "reject" : "terminate");
    await db.prepare("UPDATE calls SET status = ?, ended_at = datetime('now'), seconds = CASE WHEN answered_at IS NULL THEN 0 ELSE CAST((julianday('now') - julianday(answered_at)) * 86400 AS INT) END WHERE id = ?")
      .bind(act === "reject" ? "rejected" : "completed", id).run();
    push({ type: "ended", id });
    return r.ok ? json({ ok: true }) : json({ ok: true, warning: r.error });
  }
  return json({ error: "not_found" }, 404);
}
