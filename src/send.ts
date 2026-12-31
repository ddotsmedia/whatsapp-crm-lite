import { translateOutbound } from "./translate.js";
import { tokenFor } from "./numbers.js";
import { Env } from "./env.js";
import { emit } from "./connectors.js";
import { applyCost } from "./round7.js";
import { sendTelegram } from "./respond.js";
import { sendSocial } from "./wati.js";
import { sendWebchat } from "./sleek.js";

export type Outbound = { text: string; reply_to?: number } | { template_id: number; params?: string[] } | { media: File; caption?: string; voice?: boolean; reply_to?: number } | { interactive: string; options: string[]; ids?: string[]; reply_to?: number } | { form_id: number } | { ask_phone: string } | { ask_location: string } | { location: { latitude: number; longitude: number; name?: string; address?: string } } | { products: string[]; names?: string[]; catalog_id: string; text: string; header?: string };
export interface SendResult { ok: boolean; status: string; error?: string; id?: number }

// WhatsApp Cloud API limits per media type.
const MEDIA_TYPES: Record<string, [string, number]> = {
  "image/jpeg": ["image", 5e6], "image/png": ["image", 5e6], "application/pdf": ["document", 1e8],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ["document", 1e8],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ["document", 1e8], "text/plain": ["document", 1e8],
  "audio/mpeg": ["audio", 16e6], "audio/ogg": ["audio", 16e6], "video/mp4": ["video", 16e6],
};
/**
 * Where Meta should deliver: the phone number, or the business-scoped user ID ("AE.1a2b...") of a customer
 * who uses a WhatsApp username and hides their number. Null = nothing we can send to.
 */
export function address(c: { phone?: string | null; wa_user_id?: string | null }): { to: string } | { recipient: string } | null {
  if (c.phone) return { to: c.phone };
  return /^[A-Z]{2}\.[A-Za-z0-9.]{1,140}$/.test(c.wa_user_id ?? "") ? { recipient: c.wa_user_id! } : null;
}
export const locationText = (l: any) => `📍 ${[l.name, l.address].filter((x) => typeof x === "string" && x.trim()).join(", ") || `${l.latitude}, ${l.longitude}`}`.slice(0, 1000);
const safeName = (n: string) => (n || "file").replace(/[^\w.\- ]/g, "_").slice(0, 120);
const WINDOW_MS = 24 * 3600 * 1000;
export const inWindow = (c: { last_inbound_at?: string | null }) => !!c.last_inbound_at && Date.now() - Date.parse(c.last_inbound_at) < WINDOW_MS;

/** Monthly usage of outbound messages (simulated ones count too, so limits can be tested locally). */
export async function usage(env: Env) {
  const r = await env.DB.prepare(`SELECT
      SUM(CASE WHEN broadcast_id IS NULL THEN 1 ELSE 0 END) AS service,
      SUM(CASE WHEN broadcast_id IS NOT NULL THEN 1 ELSE 0 END) AS marketing
    FROM messages WHERE direction = 'out' AND COALESCE(status, '') != 'failed' AND created_at >= strftime('%Y-%m-01', 'now')`).first<any>();
  return { service: r?.service ?? 0, marketing: r?.marketing ?? 0,
    service_limit: Number(env.MONTHLY_SEND_LIMIT ?? 1000), marketing_limit: Number(env.MONTHLY_MARKETING_LIMIT ?? 100), live: env.SEND_MODE === "live" };
}

/**
 * Sends one WhatsApp message with all guards: blocked/opt-out, 24h window for free text, monthly caps.
 * SEND_MODE != "live" (default) records a simulated message and never calls Meta, so nothing is sent or billed.
 */
export async function sendToContact(env: Env, contactId: number, out: Outbound, by: { userId?: number; label: string }, broadcastId?: number, ctx?: ExecutionContext): Promise<SendResult> {
  const db = env.DB;
  const c = await db.prepare("SELECT * FROM contacts WHERE id = ?").bind(contactId).first<any>();
  if (!c) return { ok: false, status: "error", error: "Contact not found" };
  if (c.blocked) return { ok: false, status: "error", error: "Contact is blocked" };
  if (c.opted_out) return { ok: false, status: "error", error: "Contact opted out (replied STOP)" };
  let original: string | null = null;
  if ("text" in out && by.userId) { const t = await translateOutbound(env, c, out.text); if (t) { original = out.text; out = { ...out, text: t }; } }
  if (c.channel === "telegram") return sendTelegram(env, c, out, by, ctx);
  if (c.channel === "instagram" || c.channel === "messenger") return sendSocial(env, c, out, by, ctx);
  if (c.channel === "webchat") return sendWebchat(env, c, out, by, ctx);

  let body: string, payload: any, file: File | null = null, category = "service";
  if ("form_id" in out) { // WhatsApp Flow form
    const f = await db.prepare("SELECT * FROM wa_forms WHERE id = ?").bind(out.form_id).first<any>();
    if (!f) return { ok: false, status: "error", error: "Form not found" };
    if (!inWindow(c)) return { ok: false, status: "error", error: "Outside the 24-hour window: use a template" };
    if (env.SEND_MODE === "live" && !f.meta_flow_id) return { ok: false, status: "error", error: "Publish the form in Meta and save its Flow ID first" };
    body = `${f.body}\n[${f.cta}]`;
    payload = { type: "interactive", interactive: { type: "flow", body: { text: f.body }, action: { name: "flow", parameters: { flow_message_version: "3", flow_token: `form:${f.id}`, flow_id: f.meta_flow_id, flow_cta: f.cta, flow_action: "navigate", flow_action_payload: { screen: "FORM" } } } } };
  } else if ("ask_phone" in out) { // button that shares the customer's number with one tap
    if (!inWindow(c)) return { ok: false, status: "error", error: "Outside the 24-hour window: use a template" };
    const text = out.ask_phone.trim().slice(0, 1024) || "Could you share your phone number so we can help you better?";
    body = `${text}\n[Share phone number]`;
    payload = { type: "interactive", interactive: { type: "request_contact_info", body: { text }, action: { name: "request_contact_info" } } };
  } else if ("ask_location" in out) { // a button that sends us the customer's location
    if (!inWindow(c)) return { ok: false, status: "error", error: "Outside the 24-hour window: use a template" };
    const text = String(out.ask_location || "").trim().slice(0, 1024) || "Please share your location with us.";
    body = `${text}\n[Send location]`;
    payload = { type: "interactive", interactive: { type: "location_request_message", body: { text }, action: { name: "send_location" } } };
  } else if ("location" in out) {
    if (!inWindow(c)) return { ok: false, status: "error", error: "Outside the 24-hour window: use a template" };
    body = locationText(out.location);
    payload = { type: "location", location: out.location };
  } else if ("media" in out) {
    file = out.media;
    if (!inWindow(c)) return { ok: false, status: "error", error: "Outside the 24-hour window: use a template" };
    if (!MEDIA_TYPES[file.type]) return { ok: false, status: "error", error: "Unsupported file type" };
    if (file.size > MEDIA_TYPES[file.type][1]) return { ok: false, status: "error", error: "File too large" };
    const kind = MEDIA_TYPES[file.type][0], caption = String(out.caption ?? "").slice(0, 1024);
    body = caption;
    payload = { type: kind, [kind]: { ...(out.voice ? { voice: true } : {}), ...(kind !== "audio" && caption ? { caption } : {}), ...(kind === "document" ? { filename: safeName(file.name) } : {}) } };
  } else if ("products" in out) { // Meta catalog: one product, or a list (customers add to cart in WhatsApp)
    if (!inWindow(c)) return { ok: false, status: "error", error: "Outside the 24-hour window: use a template" };
    body = `${out.text}\n🛍️ ${(out.names ?? out.products).join(", ")}`.slice(0, 1024);
    payload = out.products.length === 1
      ? { type: "interactive", interactive: { type: "product", body: { text: out.text }, action: { catalog_id: out.catalog_id, product_retailer_id: out.products[0] } } }
      : { type: "interactive", interactive: { type: "product_list", header: { type: "text", text: out.header || "Our products" }, body: { text: out.text },
          action: { catalog_id: out.catalog_id, sections: [{ title: "Products", product_items: out.products.slice(0, 30).map((id) => ({ product_retailer_id: id })) }] } } };
  } else if ("interactive" in out) {
    body = String(out.interactive ?? "").trim().slice(0, 1024);
    const opts = (out.options ?? []).map((o) => String(o).trim()).filter(Boolean).slice(0, 10);
    if (!body || !opts.length) return { ok: false, status: "error", error: "Text and at least one option are required" };
    if (!inWindow(c)) return { ok: false, status: "error", error: "Outside the 24-hour window: use a template" };
    const ids = opts.map((_, i) => out.ids?.[i] ?? `opt_${i + 1}`);
    // Up to 3 options -> reply buttons (20 chars); more -> list (24 chars per row).
    payload = opts.length <= 3
      ? { type: "interactive", interactive: { type: "button", body: { text: body }, action: { buttons: opts.map((t, i) => ({ type: "reply", reply: { id: ids[i], title: t.slice(0, 20) } })) } } }
      : { type: "interactive", interactive: { type: "list", body: { text: body }, action: { button: "Choose", sections: [{ title: "Options", rows: opts.map((t, i) => ({ id: ids[i], title: t.slice(0, 24) })) }] } } };
    body += "\n" + opts.map((o) => `[${o}]`).join(" ");
  } else if ("text" in out) {
    body = String(out.text ?? "").trim().slice(0, 4096);
    if (!body) return { ok: false, status: "error", error: "Message is empty" };
    if (!inWindow(c)) return { ok: false, status: "error", error: "Outside the 24-hour window: use a template" };
    payload = { type: "text", text: { body, preview_url: false } };
  } else {
    const t = await db.prepare("SELECT * FROM templates WHERE id = ?").bind(out.template_id).first<any>();
    if (!t) return { ok: false, status: "error", error: "Template not found" };
    if (["REJECTED", "PAUSED", "DISABLED"].includes(t.status)) return { ok: false, status: "error", error: `Template is ${t.status.toLowerCase()} in Meta` };
    category = t.category;
    const params = (out.params ?? []).map((p) => String(p).slice(0, 500));
    body = t.body.replace(/\{\{(\d+)\}\}/g, (_: string, n: string) => params[Number(n) - 1] ?? `{{${n}}}`);
    payload = { type: "template", template: { name: t.name, language: { code: t.language },
      components: params.length ? [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }] : [] } };
  }

  let quoted: string | null = null;
  if ("reply_to" in out && out.reply_to) quoted = (await db.prepare("SELECT wa_message_id AS id FROM messages WHERE id = ? AND contact_id = ?").bind(Number(out.reply_to), c.id).first<any>())?.id ?? null;
  if (quoted && !quoted.startsWith("sim.")) payload.context = { message_id: quoted };

  const u = await usage(env);
  if (broadcastId ? u.marketing >= u.marketing_limit : u.service >= u.service_limit)
    return { ok: false, status: "error", error: "Monthly sending limit reached" };

  let waId = `sim.${crypto.randomUUID()}`, status = "simulated", error: string | null = null;
  if (env.SEND_MODE === "live") {
    const dest = address(c);
    if (!dest) return { ok: false, status: "error", error: "Contact has no phone number or WhatsApp user ID" };
    if (!c.phone && category === "authentication") return { ok: false, status: "error", error: "Login-code templates need a phone number. Ask the customer to share it first." };
    const token = await tokenFor(env, c.phone_number_id);
    if (!token) return { ok: false, status: "error", error: "WHATSAPP_ACCESS_TOKEN not configured" };
    try {
      if (file) { // upload to Meta first, then send by media id
        const fd = new FormData();
        fd.append("messaging_product", "whatsapp"); fd.append("type", "voice" in out && out.voice ? "audio/ogg; codecs=opus" : file.type); fd.append("file", file, safeName(file.name));
        const up = (await (await fetch(`https://graph.facebook.com/${env.GRAPH_API_VERSION}/${c.phone_number_id}/media`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: fd })).json()) as any;
        if (!up?.id) throw new Error(up?.error?.message ?? "media upload failed");
        payload[payload.type].id = up.id;
      }
      const r = await fetch(`https://graph.facebook.com/${env.GRAPH_API_VERSION}/${c.phone_number_id}/messages`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", ...dest, ...payload }),
        signal: AbortSignal.timeout(15000),
      });
      const j = (await r.json().catch(() => ({}))) as any;
      if (r.ok && j.messages?.[0]?.id) { waId = j.messages[0].id; status = "sent"; }
      else { status = "failed"; error = String(j.error?.message ?? `HTTP ${r.status}`).slice(0, 300); }
    } catch (e) { status = "failed"; error = (e as Error).message.slice(0, 300); }
  }
  const row = await db.prepare(`INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, status, error, sent_by, broadcast_id, sent_at, media_id, media_mime, media_filename, reply_to_wa_id, latitude, longitude)
    VALUES (?, ?, ?, 'out', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .bind(c.id, c.phone_number_id, waId, payload.type, body || null, status, error, by.userId ?? null, broadcastId ?? null, new Date().toISOString(),
      file ? payload[payload.type].id ?? null : null, file?.type ?? null, file ? safeName(file.name) : null, quoted, payload.location?.latitude ?? null, payload.location?.longitude ?? null).first<{ id: number }>();
  if (original) await db.prepare("UPDATE messages SET translation = ? WHERE id = ?").bind(original, row!.id).run();
  if (status !== "failed") await applyCost(env, row!.id, category, c.phone, c.phone_number_id);
  await db.prepare("UPDATE contacts SET last_message_at = ?, closed = 0 WHERE id = ?").bind(new Date().toISOString(), c.id).run();
  if (status !== "failed") await emit(env, ctx, "message.sent", { contact_id: c.id, message_id: row!.id, type: payload.type, body, by: by.label });
  return status === "failed" ? { ok: false, status, error: error!, id: row!.id } : { ok: true, status, id: row!.id };
}
