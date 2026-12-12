import { Env, list } from "./env";
import { verifyMetaSignature } from "./crypto";

const MAX_BODY = 1_000_000;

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

/** Saves every accepted message exactly once (DB unique key) and bumps its conversation, in one transaction per message. */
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

async function saveMessage(db: D1Database, pnid: string, waUser: string, m: any, c: any) {
  const media = m[m.type] && typeof m[m.type] === "object" ? m[m.type] : {};
  const text = m.type === "text" ? m.text?.body : m.type === "button" ? m.button?.text : m.type === "interactive"
    ? (m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title) : media.caption;
  const body: string | null = typeof text === "string" && text ? text.slice(0, 8000) : null;
  const sentAt = /^\d+$/.test(m.timestamp ?? "") ? new Date(Number(m.timestamp) * 1000).toISOString() : new Date().toISOString();
  const phone = str(m.from) ?? str(c.wa_id) ?? null;
  await db.batch([
    db.prepare(`INSERT INTO contacts (phone_number_id, wa_user_id, phone, name, username) VALUES (?1, ?2, ?3, ?4, ?5)
      ON CONFLICT(phone_number_id, wa_user_id) DO UPDATE SET
        phone = COALESCE(excluded.phone, phone), name = COALESCE(name, excluded.name), username = COALESCE(excluded.username, username)`)
      .bind(pnid, waUser, phone, str(c.profile?.name) ?? null, str(c.profile?.username) ?? null),
    db.prepare(`INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, media_id, media_mime, media_filename, sent_at, raw_json)
      SELECT id, ?1, ?2, 'in', ?3, ?4, ?5, ?6, ?7, ?8, ?9 FROM contacts WHERE phone_number_id = ?1 AND wa_user_id = ?10
      ON CONFLICT(phone_number_id, wa_message_id) DO NOTHING`)
      .bind(pnid, m.id, String(m.type ?? "unknown").slice(0, 30), body, str(media.id) ?? null, str(media.mime_type) ?? null,
        str(media.filename) ?? null, sentAt, JSON.stringify(m).slice(0, 20000), waUser),
    db.prepare(`UPDATE contacts SET last_message_at = MAX(COALESCE(last_message_at, ''), ?3) WHERE phone_number_id = ?1 AND wa_user_id = ?2`)
      .bind(pnid, waUser, sentAt),
  ]); // D1 batch = single transaction
}
