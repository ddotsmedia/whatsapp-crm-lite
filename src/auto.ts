import { runStoreFlows } from "./whapi.js";
import { purgeOld, resumeWorkflows } from "./respond.js";
import { recoverCarts } from "./wati.js";
import { runDateRules } from "./sleek.js";
import { remindAppointments } from "./round7.js";
import { Env, json, list } from "./env.js";
import { User } from "./auth.js";
import { sendToContact } from "./send.js";
import { deliverDue, processBroadcasts } from "./connectors.js";

/** Replies with the first active keyword rule that matches. Returns true if a rule fired. */
export async function keywordReply(env: Env, contactId: number, body: string | null, ctx?: ExecutionContext): Promise<boolean> {
  if (!body) return false;
  const text = body.trim().toLowerCase();
  const { results } = await env.DB.prepare("SELECT * FROM auto_rules WHERE active = 1 ORDER BY id").all<any>();
  const rule = results.find((r) => (r.match === "exact" ? text === r.keyword.toLowerCase() : text.includes(r.keyword.toLowerCase())));
  if (!rule) return false;
  await env.DB.prepare("UPDATE auto_rules SET hits = hits + 1 WHERE id = ?").bind(rule.id).run();
  await sendToContact(env, contactId, { text: rule.reply }, { label: `rule:${rule.keyword}` }, undefined, ctx);
  return true;
}

/** Sends scheduled messages that are due. Claims each row first so it is sent once. */
export async function sendScheduled(env: Env, ctx?: ExecutionContext) {
  const { results } = await env.DB.prepare("SELECT * FROM scheduled_messages WHERE status = 'pending' AND send_at <= ? ORDER BY send_at LIMIT 25").bind(new Date().toISOString()).all<any>();
  for (const m of results) {
    if (!(await env.DB.prepare("UPDATE scheduled_messages SET status = 'sending' WHERE id = ? AND status = 'pending' RETURNING 1").bind(m.id).first())) continue;
    const r = await sendToContact(env, m.contact_id, m.template_id ? { template_id: m.template_id, params: JSON.parse(m.params || "[]") } : { text: m.body },
      { userId: m.created_by ?? undefined, label: "scheduled" }, undefined, ctx);
    await env.DB.prepare("UPDATE scheduled_messages SET status = ?, error = ? WHERE id = ?").bind(r.ok ? "sent" : "failed", r.ok ? null : r.error ?? r.status, m.id).run();
  }
}

/** Background work (cron in production; piggybacks on API traffic so it also runs under plain `wrangler dev`). */
let lastRun = 0;
export function runDue(env: Env, ctx: ExecutionContext, force = false) {
  if (!force && Date.now() - lastRun < 20000) return;
  lastRun = Date.now();
  ctx.waitUntil(Promise.all([sendScheduled(env, ctx), deliverDue(env), processBroadcasts(env, ctx), remindAppointments(env, ctx), resumeWorkflows(env, ctx), recoverCarts(env, ctx), runStoreFlows(env, ctx), runDateRules(env, ctx), purgeOld(env)]).catch((e) => console.error("background", e.message)));
}

export const numbers = (env: Env) => {
  const labels = Object.fromEntries(list(env.NUMBER_LABELS).map((x) => x.split(":")).map(([k, ...v]) => [k, v.join(":")]));
  return list(env.ALLOWED_PHONE_NUMBER_IDS).map((id) => ({ id, label: labels[id] || id }));
};

export async function autoApi(req: Request, env: Env, user: User, path: string[], ctx: ExecutionContext): Promise<Response | null> {
  const db = env.DB, M = req.method, [res, idStr, sub] = path, id = Number(idStr), isAdmin = user.role === "admin";
  const body = async () => (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);

  if (res === "auto-rules") {
    if (M === "GET") return json((await db.prepare("SELECT * FROM auto_rules ORDER BY id").all()).results);
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    if (M === "POST") {
      const b = await body();
      if (!String(b.keyword ?? "").trim() || !String(b.reply ?? "").trim()) return json({ error: "Keyword and reply required" }, 400);
      await db.prepare("INSERT INTO auto_rules (keyword, match, reply) VALUES (?, ?, ?)").bind(String(b.keyword).trim().slice(0, 100), b.match === "exact" ? "exact" : "contains", String(b.reply).slice(0, 4096)).run();
      return json({ ok: true });
    }
    if (M === "PATCH" && id) { const b = await body(); await db.prepare("UPDATE auto_rules SET active = ? WHERE id = ?").bind(b.active ? 1 : 0, id).run(); return json({ ok: true }); }
    if (M === "DELETE" && id) { await db.prepare("DELETE FROM auto_rules WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }

  if (res === "contacts" && id && sub === "schedule" && M === "POST") {
    const b = await body();
    const at = Date.parse(b.send_at);
    if (!Number.isFinite(at) || at < Date.now() - 60000) return json({ error: "send_at must be a future date and time" }, 400);
    if (!b.template_id && !String(b.text ?? "").trim()) return json({ error: "Message text or template required" }, 400);
    await db.prepare("INSERT INTO scheduled_messages (contact_id, body, template_id, params, send_at, created_by) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, b.template_id ? null : String(b.text).slice(0, 4096), b.template_id ? Number(b.template_id) : null, JSON.stringify((b.params ?? []).map(String)), new Date(at).toISOString(), user.id).run();
    return json({ ok: true });
  }
  if (res === "scheduled") {
    if (M === "GET") {
      const cid = Number(new URL(req.url).searchParams.get("contact_id")) || null;
      return json((await db.prepare(`SELECT s.*, c.name, c.phone FROM scheduled_messages s JOIN contacts c ON c.id = s.contact_id
        WHERE (?1 IS NULL OR s.contact_id = ?1) AND (?1 IS NOT NULL OR s.status = 'pending') ORDER BY s.send_at LIMIT 100`).bind(cid).all()).results);
    }
    if (M === "POST" && id && sub === "cancel") {
      const r = await db.prepare("UPDATE scheduled_messages SET status = 'cancelled' WHERE id = ? AND status = 'pending' RETURNING 1").bind(id).first();
      return r ? json({ ok: true }) : json({ error: "Already sent or cancelled" }, 409);
    }
    if (M === "POST" && sub === undefined && idStr === "run") { await sendScheduled(env, ctx); await remindAppointments(env, ctx); return json({ ok: true }); }
  }

  if (res === "views") {
    if (M === "GET") return json((await db.prepare("SELECT id, name, query FROM saved_views WHERE user_id = ? ORDER BY name").bind(user.id).all()).results);
    if (M === "POST") {
      const b = await body();
      if (!String(b.name ?? "").trim()) return json({ error: "Name required" }, 400);
      await db.prepare("INSERT INTO saved_views (user_id, name, query) VALUES (?, ?, ?)").bind(user.id, String(b.name).slice(0, 60), String(b.query ?? "").slice(0, 1000)).run();
      return json({ ok: true });
    }
    if (M === "DELETE" && id) { await db.prepare("DELETE FROM saved_views WHERE id = ? AND user_id = ?").bind(id, user.id).run(); return json({ ok: true }); }
  }

  if (res === "contacts" && id && sub === "media" && M === "POST") {
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return json({ error: "file required" }, 400);
    const r = await sendToContact(env, id, { media: file, caption: String(form!.get("caption") ?? "") }, { userId: user.id, label: user.email }, undefined, ctx);
    return json(r, r.ok ? 200 : 422);
  }
  return null;
}
