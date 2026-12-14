import { Env, json } from "./env.js";
import { User } from "./auth.js";
import { cfg } from "./advanced/config.js";
import { chat } from "./advanced/ai.js";

/**
 * Live translation (needs AI_ENABLED + AI_API_KEY). Inbound customer messages in another language get a
 * translation into the team language shown under the message, and the customer's language is remembered.
 * Optionally, agents' typed replies are translated into the customer's language before sending (the original
 * is kept on the message).
 */
const get = async (env: Env, k: string) => (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(k).first<{ value: string }>())?.value;
const put = (env: Env, k: string, v: string) => env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, v).run();
export async function trCfg(env: Env) {
  return { inbound: (await get(env, "translate_inbound")) === "1", outbound: (await get(env, "translate_outbound")) === "1", team_language: (await get(env, "team_language")) || "English", ai: cfg.aiEnabled };
}
const same = (a?: string | null, b?: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Detects the language and translates into `target`. Returns null when it's already in the target language. */
export async function translate(text: string, target: string): Promise<{ language: string; text: string | null }> {
  const out = await chat([{ role: "system", content: `Detect the language of the user's WhatsApp message and translate it into ${target}. Keep names, numbers, emojis and links. Reply as JSON: {"language": "<English name of the source language>", "translation": "<text in ${target}, or empty if it is already ${target}>"}` },
    { role: "user", content: text.slice(0, 4000) }], undefined, true);
  const j = JSON.parse(out || "{}");
  return { language: String(j.language || "").slice(0, 40), text: j.translation && !same(j.language, target) ? String(j.translation).slice(0, 4096) : null };
}

/** Inbound hook (runs in the background). */
export async function translateInbound(env: Env, contactId: number, waMessageId: string, body: string | null) {
  if (!body || body.trim().length < 2 || /^\d+$/.test(body.trim())) return;
  const s = await trCfg(env); if (!s.inbound || !s.ai) return;
  const r = await translate(body, s.team_language);
  if (r.language) await env.DB.prepare("UPDATE contacts SET language = ? WHERE id = ?").bind(r.language, contactId).run();
  if (r.text) await env.DB.prepare("UPDATE messages SET translation = ? WHERE contact_id = ? AND wa_message_id = ?").bind(r.text, contactId, waMessageId).run();
}

/** Outbound: returns the text in the customer's language, or null to send as typed. */
export async function translateOutbound(env: Env, c: any, text: string): Promise<string | null> {
  const s = await trCfg(env);
  if (!s.outbound || !s.ai || !c.language || same(c.language, s.team_language) || !text.trim()) return null;
  try {
    return (await chat([{ role: "system", content: `Translate the business agent's WhatsApp reply into ${c.language}. Keep names, numbers, emojis, links and {{placeholders}}. Reply with the translation only.` },
      { role: "user", content: text.slice(0, 4000) }])) || null;
  } catch (e) { console.error("translate", (e as Error).message); return null; }
}

export async function translateApi(req: Request, env: Env, user: User, path: string[]): Promise<Response | null> {
  if (path[0] !== "translation") return null;
  const M = req.method, b = M === "GET" ? {} : (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
  if (M === "GET") return json(await trCfg(env));
  if (M === "POST" && path[1] === "message") { // translate one message on demand
    if (!cfg.aiEnabled) return json({ error: "Translation needs AI_ENABLED=1 and AI_API_KEY" }, 501);
    const m = await env.DB.prepare("SELECT id, contact_id, body FROM messages WHERE id = ?").bind(Number(b.id)).first<any>();
    if (!m?.body) return json({ error: "Message has no text" }, 404);
    const r = await translate(m.body, (await trCfg(env)).team_language);
    await env.DB.prepare("UPDATE messages SET translation = ? WHERE id = ?").bind(r.text ?? m.body, m.id).run();
    return json({ ok: true, language: r.language, text: r.text ?? m.body });
  }
  if (M === "PUT" && user.role === "admin") {
    if (b.inbound != null) await put(env, "translate_inbound", b.inbound ? "1" : "0");
    if (b.outbound != null) await put(env, "translate_outbound", b.outbound ? "1" : "0");
    if (b.team_language) await put(env, "team_language", String(b.team_language).slice(0, 40));
    return json({ ok: true });
  }
  return json({ error: "not_found" }, 404);
}
