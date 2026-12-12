import { Env, list } from "./env";
import { verifyMetaSignature } from "./crypto";
import { extractJob } from "./extract";

const MAX_BODY = 1_000_000;
const JOB_TYPES = new Set(["text", "image", "document"]);

export async function handleWebhook(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" && !!env.WEBHOOK_VERIFY_TOKEN &&
      url.searchParams.get("hub.verify_token") === env.WEBHOOK_VERIFY_TOKEN;
    const challenge = url.searchParams.get("hub.challenge");
    return ok && challenge ? new Response(challenge) : new Response("Forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return new Response("Too large", { status: 413 });

  const raw = await req.arrayBuffer();
  if (raw.byteLength > MAX_BODY) return new Response("Too large", { status: 413 });
  if (!(await verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), env.META_APP_SECRET)))
    return new Response("Invalid signature", { status: 401 });

  let payload: any;
  try { payload = JSON.parse(new TextDecoder().decode(raw)); } catch { return new Response("Invalid JSON", { status: 400 }); }
  if (payload?.object !== "whatsapp_business_account" || !Array.isArray(payload.entry))
    return new Response("OK"); // not ours; acknowledge so Meta doesn't retry

  try {
    await persist(env, payload);
  } catch (e) {
    console.error("intake persistence failed", (e as Error).message);
    return new Response("Intake unavailable", { status: 503 }); // Meta retries
  }
  return new Response("OK");
}

/** Saves every accepted message exactly once (DB unique key) plus its pending submission, in one transaction per message. */
export async function persist(env: Env, payload: any): Promise<number> {
  const phones = new Set(list(env.ALLOWED_PHONE_NUMBER_IDS));
  const wabas = new Set(list(env.ALLOWED_WABA_IDS));
  let saved = 0;
  for (const entry of payload.entry.slice(0, 50)) {
    if (wabas.size && !wabas.has(String(entry?.id))) continue;
    for (const change of entry?.changes ?? []) {
      const v = change?.value;
      const pnid = String(v?.metadata?.phone_number_id ?? "");
      if (change?.field !== "messages" || !phones.has(pnid) || !Array.isArray(v?.messages)) continue; // statuses-only events land here
      const contacts: any[] = Array.isArray(v.contacts) ? v.contacts : [];
      for (const m of v.messages.slice(0, 100)) {
        if (typeof m?.id !== "string" || m.group_id) continue;
        const senderKey = str(m.from_user_id) ?? str(m.from);
        if (!senderKey) continue;
        const c = contacts.find((x) => x?.user_id === m.from_user_id || (m.from && x?.wa_id === m.from)) ?? {};
        await saveMessage(env.DB, pnid, senderKey, m, c);
        saved++;
      }
    }
  }
  return saved;
}

const str = (x: unknown) => (typeof x === "string" && x ? x.slice(0, 200) : undefined);

async function saveMessage(db: D1Database, pnid: string, senderKey: string, m: any, c: any) {
  const media = m[m.type] && typeof m[m.type] === "object" ? m[m.type] : {};
  const text = m.type === "text" ? m.text?.body : media.caption;
  const body: string | null = typeof text === "string" && text ? text.slice(0, 8000) : null;
  const sentAt = /^\d+$/.test(m.timestamp ?? "") ? new Date(Number(m.timestamp) * 1000).toISOString() : null;
  const phone = str(m.from) ?? str(c.wa_id) ?? null;

  const stmts = [
    db.prepare(`INSERT INTO employers (phone_number_id, sender_key, sender_phone, display_name, username)
      VALUES (?1, ?2, ?3, ?4, ?5)
      ON CONFLICT(phone_number_id, sender_key) DO UPDATE SET
        sender_phone = COALESCE(excluded.sender_phone, sender_phone),
        display_name = COALESCE(excluded.display_name, display_name),
        username = COALESCE(excluded.username, username)`)
      .bind(pnid, senderKey, phone, str(c.profile?.name) ?? null, str(c.profile?.username) ?? null),
    db.prepare(`INSERT INTO inbound_messages (phone_number_id, wa_message_id, employer_id, message_type, body, media_id, media_mime, media_filename, sent_at, raw_json)
      SELECT ?1, ?2, id, ?3, ?4, ?5, ?6, ?7, ?8, ?9 FROM employers WHERE phone_number_id = ?1 AND sender_key = ?10
      ON CONFLICT(phone_number_id, wa_message_id) DO NOTHING`)
      .bind(pnid, m.id, String(m.type ?? "unknown").slice(0, 30), body, str(media.id) ?? null, str(media.mime_type) ?? null,
        str(media.filename) ?? null, sentAt, JSON.stringify(m).slice(0, 20000), senderKey),
  ];
  if (JOB_TYPES.has(m.type)) {
    const d = extractJob(body);
    const { missing_fields, flags, ...f } = d;
    if (m.type !== "text") flags.push("has_attachment");
    stmts.push(db.prepare(`INSERT INTO job_submissions (inbound_message_id, status, admin_notes, title, company_name, location, description,
        salary_min, salary_max, salary_currency, experience, public_contact_email, public_contact_phone, application_url, closing_date, missing_fields, flags)
      SELECT im.id, CASE WHEN e.status = 'blocked' THEN 'rejected' ELSE 'pending' END,
        CASE WHEN e.status = 'blocked' THEN 'auto: blocked sender' END,
        ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16
      FROM inbound_messages im JOIN employers e ON e.id = im.employer_id
      WHERE im.phone_number_id = ?1 AND im.wa_message_id = ?2
      ON CONFLICT(inbound_message_id, draft_index) DO NOTHING`)
      .bind(pnid, m.id, f.title ?? null, f.company_name ?? null, f.location ?? null, f.description ?? null,
        f.salary_min ?? null, f.salary_max ?? null, f.salary_currency ?? null, f.experience ?? null,
        f.public_contact_email ?? null, f.public_contact_phone ?? null, f.application_url ?? null, f.closing_date ?? null,
        JSON.stringify(missing_fields), JSON.stringify(flags)));
  }
  await db.batch(stmts); // D1 batch = single transaction
}
