import { resumeAsk } from "./respond.js";
import { handleCartOrder } from "./catalog.js";
import { translateInbound } from "./translate.js";
import { COEXIST_FIELDS, handleCoexist } from "./coexist.js";
import { callPermissionReply } from "./calling.js";
import { qualifyReply } from "./qualify.js";
import { bus } from "./nest/events.js";
import { als, otherEnvs } from "./workspaces.js";
import { allowedIds, allowedWabas } from "./numbers.js";
import { handleOrderReply } from "./whapi.js";
import { maybeUnsorted } from "./kommo.js";
import { agentReply, recordReferral, teamRoute } from "./respond.js";
import { handleFormReply, handleOtherChange, notifyPush } from "./round7.js";
import { captureJob } from "./jobs.js";
import { Env, list } from "./env.js";
import { verifyMetaSignature } from "./crypto.js";
import { emit } from "./connectors.js";
import { maybeAutoReply } from "./extra.js";
import { keywordReply } from "./auto.js";
import { autoAssign, recordCsat } from "./engage.js";
import { handleFlow } from "./growth.js";
import { saveReaction } from "./chat.js";
import { noteHealth } from "./setup.js";
import { locationText } from "./send.js";

const MAX_BODY = 1_000_000;

export async function handleWebhook(req: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" && !!env.WEBHOOK_VERIFY_TOKEN &&
      url.searchParams.get("hub.verify_token") === env.WEBHOOK_VERIFY_TOKEN;
    const challenge = url.searchParams.get("hub.challenge");
    if (ok && challenge) await noteHealth(env, "verified");
    return ok && challenge ? new Response(challenge) : new Response("Forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return new Response("Too large", { status: 413 });

  const raw = await req.arrayBuffer();
  if (raw.byteLength > MAX_BODY) return new Response("Too large", { status: 413 });
  if (!(await verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), env.META_APP_SECRET))) {
    await noteHealth(env, "bad_signature");
    return new Response("Invalid signature", { status: 401 });
  }

  let payload: any;
  try { payload = JSON.parse(new TextDecoder().decode(raw)); } catch { return new Response("Invalid JSON", { status: 400 }); }
  if (payload?.object !== "whatsapp_business_account" || !Array.isArray(payload.entry))
    return new Response("OK"); // not ours; acknowledge so Meta doesn't retry

  try {
    await noteHealth(env, "webhook");
    const ids = new Set<string>(payload.entry.flatMap((e: any) => (e?.changes ?? []).map((c: any) => String(c?.value?.metadata?.phone_number_id ?? ""))).filter(Boolean));
    for (const id of await allowedIds(env)) ids.delete(id);
    await persist(env, payload, ctx);
    if (!(env as any).WORKSPACE) for (const w of await otherEnvs()) await als.run(w, async () => { const own = (await allowedIds(w)).filter((id) => ids.delete(id)); if (own.length) await noteHealth(w, "webhook"); if (await persist(w, payload, ctx, own)) bus.emit("inbox", { type: "message" }); });
    if (ids.size) await noteHealth(env, "unknown_number", [...ids].join(", ")); // Meta sends for a number that isn't added here
  } catch (e) {
    console.error("intake persistence failed", (e as Error).message);
    return new Response("Intake unavailable", { status: 503 }); // Meta retries
  }
  return new Response("OK");
}

/** Saves every accepted message exactly once (DB unique key) and bumps its conversation, in one transaction per message. */
export async function persist(env: Env, payload: any, ctx?: ExecutionContext, only?: string[]): Promise<number> {
  const phones = new Set(only ?? (await allowedIds(env))); // only: numbers no earlier workspace has claimed
  const wabas = new Set(await allowedWabas(env));
  let saved = 0;
  for (const entry of payload.entry.slice(0, 50)) {
    if (wabas.size && !wabas.has(String(entry?.id))) continue;
    for (const change of entry?.changes ?? []) {
      const v = change?.value;
      const pnid = String(v?.metadata?.phone_number_id ?? "");
      if (change?.field === "message_template_status_update" || (change?.field === "calls" && phones.has(pnid))) { await handleOtherChange(env, change); continue; }
      if (COEXIST_FIELDS.includes(change?.field) && phones.has(pnid)) { saved += await handleCoexist(env, change.field, v); continue; }
      if (change?.field !== "messages" || !phones.has(pnid)) continue;
      for (const st of Array.isArray(v?.statuses) ? v.statuses.slice(0, 100) : []) await saveStatus(env.DB, pnid, st);
      if (!Array.isArray(v?.messages)) continue;
      const contacts: any[] = Array.isArray(v.contacts) ? v.contacts : [];
      for (const m of v.messages.slice(0, 100)) {
        if (typeof m?.id !== "string" || m.group_id) continue;
        if (await identityChange(env.DB, pnid, m)) { saved++; continue; }
        if (m.type === "reaction") { await saveReaction(env, pnid, m); saved++; continue; }
        const senderKey = str(m.from_user_id) ?? str(m.from);
        if (!senderKey) continue;
        const c = contacts.find((x) => x?.user_id === m.from_user_id || (m.from && x?.wa_id === m.from)) ?? {};
        await saveMessage(env, pnid, senderKey, m, c, ctx);
        saved++;
      }
    }
  }
  return saved;
}

const str = (x: unknown) => (typeof x === "string" && x ? x.slice(0, 200) : undefined);

/** The customer got a new number or user ID: move their contact to the new identity so the chat history stays together. */
async function identityChange(db: D1Database, pnid: string, m: any): Promise<boolean> {
  const s = m?.system, now = str(s?.user_id), old = str(s?.previous_user_id);
  if (m?.type !== "system" || !["user_changed_number", "user_changed_user_id"].includes(s?.type) || !now) return false;
  const phone = s.type === "user_changed_number" ? str(s.wa_id) ?? null : null;
  await db.prepare(`UPDATE contacts SET wa_user_id = ?2, phone = COALESCE(?4, phone) WHERE id = (SELECT id FROM contacts WHERE phone_number_id = ?1 AND wa_user_id IN (?3, ?5) ORDER BY wa_user_id = ?3 DESC LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM contacts x WHERE x.phone_number_id = ?1 AND x.wa_user_id = ?2)`).bind(pnid, now, old ?? "", phone, str(m.from) ?? "").run();
  await db.prepare("UPDATE settings SET key = ? WHERE key = ? AND NOT EXISTS (SELECT 1 FROM settings WHERE key = ?)").bind(`alias:${pnid}:${now}`, `alias:${pnid}:${old ?? ""}`, `alias:${pnid}:${now}`).run();
  return true;
}
/** The number a customer shared with the "Share phone number" button (not a contact card about someone else). */
const sharedPhone = (m: any) => {
  const c = m?.type === "contacts" && Array.isArray(m.contacts) ? m.contacts.find((x: any) => x?.origin === "contact_request") : null;
  return String(c?.phones?.[0]?.wa_id ?? c?.phones?.[0]?.phone ?? "").replace(/\D/g, "").slice(0, 20) || null;
};

const RANK: Record<string, number> = { simulated: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
/** Applies delivery receipts to our outbound messages; never downgrades (read stays read). */
async function saveStatus(db: D1Database, pnid: string, st: any) {
  const status = String(st?.status ?? "");
  if (typeof st?.id !== "string" || !(status in RANK)) return;
  const err = status === "failed" ? String(st.errors?.[0]?.title ?? st.errors?.[0]?.message ?? "failed").slice(0, 300) : null;
  await db.prepare(`UPDATE messages SET status = ?3, error = COALESCE(?4, error) WHERE phone_number_id = ?1 AND wa_message_id = ?2 AND direction = 'out'
    AND (CASE status WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 WHEN 'failed' THEN 4 ELSE 0 END) < ?5`).bind(pnid, st.id, status, err, RANK[status]).run();
  // Meta reports the billed category on status updates; keep it for the cost report.
  if (typeof st.pricing?.category === "string") await db.prepare("UPDATE messages SET category = ? WHERE phone_number_id = ? AND wa_message_id = ? AND direction = 'out'").bind(st.pricing.category.slice(0, 20), pnid, st.id).run();
  if (st.pricing?.billable === false) await db.prepare("UPDATE messages SET cost = 0 WHERE phone_number_id = ? AND wa_message_id = ? AND direction = 'out'").bind(pnid, st.id).run(); // e.g. started from an ad
}

async function saveMessage(env: Env, pnid: string, waUser: string, m: any, c: any, ctx?: ExecutionContext) {
  const db = env.DB;
  const media = m[m.type] && typeof m[m.type] === "object" ? m[m.type] : {};
  const loc = m.type === "location" && Number.isFinite(Number(m.location?.latitude)) && Number.isFinite(Number(m.location?.longitude)) ? m.location : null;
  const text = m.type === "text" ? m.text?.body : m.type === "button" ? m.button?.text : m.type === "interactive"
    ? (m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title) : sharedPhone(m) ? `Shared their phone number: +${sharedPhone(m)}` : loc ? locationText(loc) : media.caption;
  const body: string | null = typeof text === "string" && text ? text.slice(0, 8000) : null;
  const sentAt = /^\d+$/.test(m.timestamp ?? "") ? new Date(Number(m.timestamp) * 1000).toISOString() : new Date().toISOString();
  const phone = str(m.from) ?? str(c.wa_id) ?? null;
  const optOut = body && /^\s*(stop|unsubscribe)\s*$/i.test(body) ? 1 : body && /^\s*start\s*$/i.test(body) ? 0 : null;

  // A merged identity routes to the contact it was merged into.
  const alias = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(`alias:${pnid}:${waUser}`).first<{ value: string }>();
  const contactSql = alias ? "SELECT id FROM contacts WHERE id = ?10" : "SELECT id FROM contacts WHERE phone_number_id = ?1 AND wa_user_id = ?10";
  const key = alias ? Number(alias.value) : waUser;
  const stmts = alias ? [] : [
    // A contact imported by phone is re-keyed to the business-scoped user ID on first message.
    db.prepare(`UPDATE contacts SET wa_user_id = ?2 WHERE phone_number_id = ?1 AND wa_user_id = ?3 AND ?3 != ?2
      AND NOT EXISTS (SELECT 1 FROM contacts x WHERE x.phone_number_id = ?1 AND x.wa_user_id = ?2)`).bind(pnid, waUser, phone ?? ""),
    db.prepare(`INSERT INTO contacts (phone_number_id, wa_user_id, phone, name, username) VALUES (?1, ?2, ?3, ?4, ?5)
      ON CONFLICT(phone_number_id, wa_user_id) DO UPDATE SET
        phone = COALESCE(excluded.phone, phone), name = COALESCE(name, excluded.name), username = COALESCE(excluded.username, username)`)
      .bind(pnid, waUser, phone, str(c.profile?.name) ?? null, str(c.profile?.username) ?? null),
  ];
  stmts.push(
    db.prepare(`INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, media_id, media_mime, media_filename, sent_at, raw_json, reply_to_wa_id, latitude, longitude)
      SELECT id, ?1, ?2, 'in', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?11, ?12, ?13 FROM (${contactSql}) WHERE true
      ON CONFLICT(phone_number_id, wa_message_id) DO NOTHING`)
      .bind(pnid, m.id, String(m.type ?? "unknown").slice(0, 30), body, str(media.id) ?? null, str(media.mime_type) ?? null,
        str(media.filename) ?? null, sentAt, JSON.stringify(m).slice(0, 20000), key, str(m.context?.id) ?? null, loc ? Number(loc.latitude) : null, loc ? Number(loc.longitude) : null),
    db.prepare(`UPDATE contacts SET last_message_at = MAX(COALESCE(last_message_at, ''), ?3), last_inbound_at = MAX(COALESCE(last_inbound_at, ''), ?3), closed = 0, snoozed_until = NULL,
        opted_out = COALESCE(?4, opted_out), opted_in = CASE WHEN ?4 = 1 THEN 0 ELSE opted_in END
      WHERE id = (${contactSql.replace("?10", "?2")}) RETURNING id`).bind(pnid, key, sentAt, optOut),
  );
  const res = await db.batch(stmts); // D1 batch = single transaction
  const inserted = res[stmts.length - 2].meta.changes > 0;
  const contactId = (res[stmts.length - 1].results[0] as any)?.id;
  if (!inserted || !contactId) return; // duplicate delivery
  if (sharedPhone(m)) await db.prepare("UPDATE contacts SET phone = ? WHERE id = ? AND phone IS NULL").bind(sharedPhone(m), contactId).run();
  if (m.referral) await recordReferral(env, contactId, m);
  if (!alias && res[1].meta.changes && !(await db.prepare("SELECT 1 FROM messages WHERE contact_id = ? AND direction = 'in' LIMIT 1 OFFSET 1").bind(contactId).first()))
    { await emit(env, ctx, "contact.created", { contact_id: contactId }); await maybeUnsorted(env, contactId, ctx); }
  if (await recordCsat(env, contactId, m)) return;
  if (await handleOrderReply(env, contactId, m, body, ctx)) return;
  ctx?.waitUntil(translateInbound(env, contactId, String(m.id), body).catch((e) => console.error("translate", e.message)));
  ctx?.waitUntil(notifyPush(env, contactId, body).catch((e) => console.error("push", e.message)));
  if (await handleCartOrder(env, contactId, m, ctx)) bus.emit("inbox", { type: "order" });
  if ((await handleFormReply(env, contactId, m)) || (await callPermissionReply(env, contactId, m))) return;
  if (optOut === null && (await resumeAsk(env, contactId, m, body, ctx))) return;
  if (!(await teamRoute(env, contactId, body))) await autoAssign(env, contactId);
  const msgRow = await db.prepare("SELECT id, media_id, media_mime, media_filename FROM messages WHERE phone_number_id = ? AND wa_message_id = ?").bind(pnid, m.id).first<any>();
  const who = await db.prepare("SELECT phone, name FROM contacts WHERE id = ?").bind(contactId).first<any>();
  await emit(env, ctx, "message.received", { contact_id: contactId, message_id: msgRow?.id ?? null, wa_message_id: m.id, phone_number_id: pnid, from: who?.phone ?? waUser, name: who?.name ?? null, type: m.type, body,
    media: msgRow?.media_id ? { mime: msgRow.media_mime, filename: msgRow.media_filename, url: `/api/v1/messages/${msgRow.id}/media` } : null });
  if (await captureJob(env, ctx, pnid, contactId, msgRow?.id ?? null, body, String(m.type ?? "unknown"))) return;
  if (optOut === null && (await qualifyReply(env, contactId, body, ctx))) return;
  if (optOut !== null || (await handleFlow(env, contactId, m, body, ctx))) return;
  if (!(await keywordReply(env, contactId, body, ctx)) && !(await agentReply(env, contactId, body, ctx))) await maybeAutoReply(env, contactId, ctx);
}
