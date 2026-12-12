import { Env, json } from "./env.js";
import { User } from "./auth.js";
import { sendToContact } from "./send.js";
import { getSettings } from "./extra.js";

interface Step { id: string; text: string; options?: { label: string; next?: string }[]; tag?: string; stage?: string; assign?: number; handoff?: boolean }

function validSteps(raw: unknown): Step[] | string {
  if (!Array.isArray(raw) || !raw.length || raw.length > 50) return "A flow needs 1-50 steps";
  const ids = new Set(raw.map((s: any) => String(s?.id ?? "")));
  for (const s of raw as any[]) {
    if (!s?.id || !String(s.text ?? "").trim()) return "Every step needs an id and text";
    if ((s.options ?? []).length > 10) return `Step ${s.id}: max 10 options`;
    for (const o of s.options ?? []) if (o.next && !ids.has(String(o.next))) return `Step ${s.id}: option "${o.label}" goes to unknown step "${o.next}"`;
  }
  return raw as Step[];
}

async function runStep(env: Env, contactId: number, flow: any, step: Step, ctx?: ExecutionContext) {
  const db = env.DB;
  const opts = (step.options ?? []).map((o) => o.label).filter(Boolean);
  await sendToContact(env, contactId, opts.length ? { interactive: step.text, options: opts, ids: opts.map((_, i) => `flow_${flow.id}_${step.id}_${i}`) } : { text: step.text }, { label: `flow:${flow.name}` }, undefined, ctx);
  const stmts = [db.prepare("UPDATE contacts SET flow_id = ?, flow_step = ? WHERE id = ?").bind(opts.length && !step.handoff ? flow.id : null, opts.length && !step.handoff ? step.id : null, contactId)];
  if (step.stage) stmts.push(db.prepare("UPDATE contacts SET stage = ? WHERE id = ?").bind(step.stage, contactId));
  if (step.assign) stmts.push(db.prepare("UPDATE contacts SET assigned_to = ? WHERE id = ?").bind(step.assign, contactId));
  if (step.tag) stmts.push(db.prepare("INSERT INTO tags (name) VALUES (?) ON CONFLICT(name) DO NOTHING").bind(step.tag),
    db.prepare("INSERT OR IGNORE INTO contact_tags (contact_id, tag_id) SELECT ?, id FROM tags WHERE name = ?").bind(contactId, step.tag));
  await db.batch(stmts);
}

/**
 * Chatbot: continues the contact's active flow (button/list reply or typed option text/number),
 * or starts a flow whose trigger keyword matches. Returns true if the bot handled the message.
 */
export async function handleFlow(env: Env, contactId: number, m: any, body: string | null, ctx?: ExecutionContext): Promise<boolean> {
  const db = env.DB;
  const c = await db.prepare("SELECT flow_id, flow_step FROM contacts WHERE id = ?").bind(contactId).first<any>();
  const text = (body ?? "").trim().toLowerCase();
  if (c?.flow_id) {
    const flow = await db.prepare("SELECT * FROM flows WHERE id = ? AND active = 1").bind(c.flow_id).first<any>();
    const steps: Step[] = flow ? JSON.parse(flow.steps) : [];
    const cur = steps.find((s) => s.id === c.flow_step);
    if (cur) {
      const replyId: string = m?.interactive?.button_reply?.id ?? m?.interactive?.list_reply?.id ?? "";
      const idx = replyId.startsWith(`flow_${flow.id}_${cur.id}_`) ? Number(replyId.split("_").pop())
        : (cur.options ?? []).findIndex((o, i) => o.label.toLowerCase() === text || String(i + 1) === text);
      const opt = cur.options?.[idx];
      if (opt) {
        const next = steps.find((s) => s.id === opt.next);
        if (next) await runStep(env, contactId, flow, next, ctx);
        else await db.prepare("UPDATE contacts SET flow_id = NULL, flow_step = NULL WHERE id = ?").bind(contactId).run();
        return true;
      }
    }
    // Unrecognised answer: leave the flow and let a person handle it.
    await db.prepare("UPDATE contacts SET flow_id = NULL, flow_step = NULL WHERE id = ?").bind(contactId).run();
    return false;
  }
  if (!text) return false;
  const flow = await db.prepare("SELECT * FROM flows WHERE active = 1 AND lower(trigger_keyword) = ? ORDER BY id LIMIT 1").bind(text).first<any>();
  if (!flow) return false;
  await db.prepare("UPDATE flows SET runs = runs + 1 WHERE id = ?").bind(flow.id).run();
  await runStep(env, contactId, flow, JSON.parse(flow.steps)[0], ctx);
  return true;
}

/** Enrolls contacts in a sequence by turning its steps into scheduled messages (sent by the scheduler). */
async function enroll(env: Env, seq: any, contactIds: number[], userId: number) {
  const steps = JSON.parse(seq.steps) as any[];
  let n = 0;
  for (const cid of contactIds.slice(0, 1000)) {
    const ok = await env.DB.prepare("INSERT OR IGNORE INTO sequence_enrollments (sequence_id, contact_id) VALUES (?, ?) RETURNING 1").bind(seq.id, cid).first();
    if (!ok) continue;
    n++;
    let at = Date.now();
    await env.DB.batch(steps.map((s) => (at += Number(s.delay_hours || 0) * 3600000,
      env.DB.prepare("INSERT INTO scheduled_messages (contact_id, body, template_id, params, send_at, created_by, sequence_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(cid, s.template_id ? null : String(s.text ?? ""), s.template_id ? Number(s.template_id) : null, JSON.stringify(s.params ?? []), new Date(at).toISOString(), userId, seq.id))));
  }
  return n;
}

export async function growthApi(req: Request, env: Env, user: User, path: string[]): Promise<Response | null> {
  const db = env.DB, M = req.method, [res, idStr, sub] = path, id = Number(idStr), isAdmin = user.role === "admin";
  if (!["flows", "sequences", "pipeline"].includes(res)) return null;
  const b = M === "GET" || M === "DELETE" ? {} : (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);

  if (res === "pipeline" && M === "GET") {
    const { results } = await db.prepare(`SELECT id, name, phone, company, stage, deal_value, assigned_to, last_message_at FROM contacts
      WHERE blocked = 0 ORDER BY deal_value DESC NULLS LAST, last_message_at DESC LIMIT 500`).all();
    return json(results);
  }
  if (!isAdmin && !(res === "sequences" && sub === "enroll") && M !== "GET") return json({ error: "forbidden" }, 403);

  if (res === "flows") {
    if (M === "GET") return json((await db.prepare("SELECT * FROM flows ORDER BY id").all()).results);
    if (M === "POST" || M === "PUT") {
      const steps = validSteps(b.steps);
      if (typeof steps === "string") return json({ error: steps }, 400);
      if (!String(b.name ?? "").trim()) return json({ error: "Name required" }, 400);
      const kw = String(b.trigger_keyword ?? "").trim().toLowerCase() || null;
      if (M === "POST") await db.prepare("INSERT INTO flows (name, trigger_keyword, steps) VALUES (?, ?, ?)").bind(String(b.name).slice(0, 80), kw, JSON.stringify(steps)).run();
      else await db.prepare("UPDATE flows SET name = ?, trigger_keyword = ?, steps = ?, active = COALESCE(?, active) WHERE id = ?").bind(String(b.name).slice(0, 80), kw, JSON.stringify(steps), b.active == null ? null : b.active ? 1 : 0, id).run();
      return json({ ok: true });
    }
    if (M === "PATCH" && id) { await db.prepare("UPDATE flows SET active = ? WHERE id = ?").bind(b.active ? 1 : 0, id).run(); return json({ ok: true }); }
    if (M === "DELETE" && id) { await db.prepare("UPDATE contacts SET flow_id = NULL, flow_step = NULL WHERE flow_id = ?").bind(id).run(); await db.prepare("DELETE FROM flows WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }

  if (res === "sequences") {
    if (M === "GET") return json((await db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM sequence_enrollments e WHERE e.sequence_id = s.id) AS enrolled,
      (SELECT COUNT(*) FROM scheduled_messages m WHERE m.sequence_id = s.id AND m.status = 'sent') AS sent FROM sequences s ORDER BY id`).all()).results);
    if (M === "POST" && !id) {
      const steps = Array.isArray(b.steps) ? b.steps.slice(0, 20) : [];
      if (!String(b.name ?? "").trim() || !steps.length || steps.some((s: any) => !s.template_id && !String(s.text ?? "").trim()))
        return json({ error: "Name and at least one step (text or template) required" }, 400);
      await db.prepare("INSERT INTO sequences (name, steps) VALUES (?, ?)").bind(String(b.name).slice(0, 80), JSON.stringify(steps)).run();
      return json({ ok: true });
    }
    if (M === "POST" && id && sub === "enroll") {
      const seq = await db.prepare("SELECT * FROM sequences WHERE id = ? AND active = 1").bind(id).first<any>();
      if (!seq) return json({ error: "not_found" }, 404);
      let ids: number[] = Array.isArray(b.contact_ids) ? b.contact_ids.map(Number) : [];
      if (b.tag_id) ids = (await db.prepare("SELECT contact_id FROM contact_tags WHERE tag_id = ?").bind(Number(b.tag_id)).all<any>()).results.map((r) => r.contact_id);
      return json({ ok: true, enrolled: await enroll(env, seq, ids, user.id) });
    }
    if (M === "POST" && id && sub === "stop") {
      await db.batch([db.prepare("UPDATE sequences SET active = 0 WHERE id = ?").bind(id),
        db.prepare("UPDATE scheduled_messages SET status = 'cancelled' WHERE sequence_id = ? AND status = 'pending'").bind(id)]);
      return json({ ok: true });
    }
  }
  return json({ error: "not_found" }, 404);
}

/** Contacts waiting for a reply longer than the SLA (last message inbound, conversation open). */
export async function slaMinutes(env: Env) { return Number((await getSettings(env)).sla_minutes || 0); }
