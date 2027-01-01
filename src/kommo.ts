import { dealBlocked } from "./productivity.js";
import { Env, json } from "./env.js";
import { User } from "./auth.js";
import { sendToContact, SendResult } from "./send.js";
import { emit, upsertContact } from "./connectors.js";

/**
 * Kommo-style sales features (round 12): multiple pipelines with custom stages, deal records (won/lost + loss reasons,
 * rotting), stage automations ("digital pipeline"), unsorted incoming leads, sales goals + win/loss/forecast report,
 * rule-based "copilot" next actions, and public booking pages (/book/:slug). No AI or paid services; sends stay
 * simulated unless SEND_MODE=live.
 */
const s = (x: unknown, n = 500) => (x == null || String(x).trim() === "" ? null : String(x).trim().slice(0, n));
const esc = (x: unknown) => String(x ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const setting = async (env: Env, key: string) => (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>())?.value;

const firstStage = (env: Env, pipelineId: number) =>
  env.DB.prepare("SELECT id FROM pipeline_stages WHERE pipeline_id = ? AND kind = 'open' ORDER BY sort, id LIMIT 1").bind(pipelineId).first<{ id: number }>();

/** Creates a deal (status open, or unsorted for the incoming queue) and runs the first stage's automations. */
export async function createDeal(env: Env, d: { contact_id: number; pipeline_id?: number; title?: string; value?: number; assigned_to?: number | null; source?: string; status?: "open" | "unsorted" }, ctx?: ExecutionContext) {
  const db = env.DB;
  const pid = d.pipeline_id || (await db.prepare("SELECT id FROM pipelines ORDER BY sort, id LIMIT 1").first<{ id: number }>())?.id;
  if (!pid) return null;
  const st = await firstStage(env, pid);
  const c = await db.prepare("SELECT name, phone, assigned_to FROM contacts WHERE id = ?").bind(d.contact_id).first<any>();
  if (!c) return null;
  const deal = await db.prepare("INSERT INTO deals (contact_id, pipeline_id, stage_id, title, value, status, assigned_to, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *")
    .bind(d.contact_id, pid, st?.id ?? null, s(d.title, 200) ?? `${c.name || c.phone || "Contact"} deal`, Number(d.value) || 0, d.status ?? "open", d.assigned_to ?? c.assigned_to ?? null, s(d.source, 100)).first<any>();
  await emit(env, ctx, "deal.created", deal);
  if (deal.status === "open" && deal.stage_id) await runStageActions(env, deal, ctx);
  return deal;
}

/** Moves a deal to a stage; won/lost stages close it. Runs that stage's automations. */
export async function moveDeal(env: Env, id: number, stageId: number, opts: { loss_reason?: string | null } = {}, ctx?: ExecutionContext) {
  const db = env.DB, st = await db.prepare("SELECT * FROM pipeline_stages WHERE id = ?").bind(stageId).first<any>();
  const cur = await db.prepare("SELECT * FROM deals WHERE id = ?").bind(id).first<any>();
  if (!st || !cur || st.pipeline_id !== cur.pipeline_id) return null;
  if (cur.stage_id === stageId && cur.status !== "unsorted") return cur;
  const status = st.kind === "open" ? "open" : st.kind;
  const deal = await db.prepare(`UPDATE deals SET stage_id = ?1, status = ?2, stage_entered_at = datetime('now'),
      loss_reason = CASE WHEN ?2 = 'lost' THEN ?3 ELSE NULL END, closed_at = CASE WHEN ?2 IN ('won','lost') THEN datetime('now') ELSE NULL END
    WHERE id = ?4 RETURNING *`).bind(stageId, status, s(opts.loss_reason, 100), id).first<any>();
  await emit(env, ctx, status === "open" ? "deal.stage" : `deal.${status}`, { ...deal, stage: st.name });
  await runStageActions(env, deal, ctx);
  return deal;
}

/** Digital pipeline: what happens automatically when a deal enters a stage. */
async function runStageActions(env: Env, deal: any, ctx?: ExecutionContext) {
  const db = env.DB;
  const acts = (await db.prepare("SELECT * FROM stage_actions WHERE stage_id = ? AND active = 1 ORDER BY id").bind(deal.stage_id).all<any>()).results;
  for (const a of acts) {
    try {
      if (a.action === "send_text" && a.value) await sendToContact(env, deal.contact_id, { text: String(a.value).replace(/\{\{title\}\}/g, deal.title) }, { label: `stage:${deal.stage_id}` }, undefined, ctx);
      else if (a.action === "send_template" && Number(a.value)) await sendToContact(env, deal.contact_id, { template_id: Number(a.value), params: [] }, { label: `stage:${deal.stage_id}` }, undefined, ctx);
      else if (a.action === "task" && a.value) await db.prepare("INSERT INTO tasks (contact_id, title, due_at, assigned_to, created_by) VALUES (?, ?, datetime('now', '+1 day'), ?, 'pipeline')").bind(deal.contact_id, String(a.value).slice(0, 200), deal.assigned_to).run();
      else if (a.action === "tag" && a.value) {
        await db.prepare("INSERT OR IGNORE INTO tags (name) VALUES (?)").bind(String(a.value).slice(0, 50)).run();
        await db.prepare("INSERT OR IGNORE INTO contact_tags (contact_id, tag_id) SELECT ?, id FROM tags WHERE name = ?").bind(deal.contact_id, String(a.value).slice(0, 50)).run();
      } else if (a.action === "assign" && Number(a.value)) {
        await db.prepare("UPDATE deals SET assigned_to = ? WHERE id = ?").bind(Number(a.value), deal.id).run();
        await db.prepare("UPDATE contacts SET assigned_to = ? WHERE id = ?").bind(Number(a.value), deal.contact_id).run();
      } else if (a.action === "webhook") await emit(env, ctx, "deal.automation", { deal, note: a.value });
    } catch (e: any) { console.error("stage action", a.id, e.message); }
  }
}

/** Inbound hook: with the "unsorted_leads" setting on, a first-time contact lands in the Incoming queue as an unsorted deal. */
export async function maybeUnsorted(env: Env, contactId: number, ctx?: ExecutionContext) {
  if ((await setting(env, "unsorted_leads")) !== "1") return;
  if (await env.DB.prepare("SELECT 1 FROM deals WHERE contact_id = ? AND status IN ('open','unsorted') LIMIT 1").bind(contactId).first()) return;
  await createDeal(env, { contact_id: contactId, status: "unsorted", source: "whatsapp" }, ctx);
}

/** Win/loss, loss reasons, weighted forecast, stage funnel and goal progress for one pipeline. */
export async function salesReport(env: Env, pipelineId: number, days = 30) {
  const db = env.DB, since = `-${Math.min(365, Math.max(1, days))} days`, month = new Date().toISOString().slice(0, 7);
  const closed = await db.prepare(`SELECT SUM(status = 'won') AS won, SUM(status = 'lost') AS lost, ROUND(SUM(CASE WHEN status = 'won' THEN value ELSE 0 END), 2) AS won_value,
      ROUND(AVG(CASE WHEN status = 'won' THEN julianday(closed_at) - julianday(created_at) END), 1) AS avg_days_to_win
    FROM deals WHERE pipeline_id = ? AND closed_at >= datetime('now', ?)`).bind(pipelineId, since).first<any>();
  const total = (closed?.won ?? 0) + (closed?.lost ?? 0);
  const stages = (await db.prepare(`SELECT s.id, s.name, s.kind, s.probability, COUNT(d.id) AS deals, ROUND(COALESCE(SUM(d.value), 0), 2) AS value
    FROM pipeline_stages s LEFT JOIN deals d ON d.stage_id = s.id AND d.status = 'open' WHERE s.pipeline_id = ? AND s.kind = 'open' GROUP BY s.id ORDER BY s.sort, s.id`).bind(pipelineId).all<any>()).results;
  const forecast = Math.round(stages.reduce((a, x) => a + (x.value * x.probability) / 100, 0) * 100) / 100;
  const reasons = (await db.prepare(`SELECT COALESCE(loss_reason, 'No reason') AS reason, COUNT(*) AS n FROM deals WHERE pipeline_id = ? AND status = 'lost' AND closed_at >= datetime('now', ?) GROUP BY 1 ORDER BY n DESC`).bind(pipelineId, since).all()).results;
  const goals = (await db.prepare(`SELECT u.id AS user_id, u.email, g.target, ROUND(COALESCE((SELECT SUM(value) FROM deals d WHERE d.assigned_to = u.id AND d.status = 'won' AND strftime('%Y-%m', d.closed_at) = ?1), 0), 2) AS won
    FROM admin_users u LEFT JOIN sales_goals g ON g.user_id = u.id AND g.month = ?1 WHERE u.disabled = 0 OR g.target IS NOT NULL ORDER BY won DESC`).bind(month).all<any>()).results
    .map((g) => ({ ...g, pct: g.target ? Math.round((g.won / g.target) * 100) : null }));
  return { days, month, won: closed?.won ?? 0, lost: closed?.lost ?? 0, win_rate: total ? Math.round(((closed?.won ?? 0) / total) * 100) : 0, won_value: closed?.won_value ?? 0, avg_days_to_win: closed?.avg_days_to_win ?? null, forecast, stages, reasons, goals };
}

/** Rule-based copilot: the most useful next actions right now (no AI). */
export async function copilot(env: Env, user: User) {
  const db = env.DB, mine = user.role === "admin" ? null : user.id, out: { kind: string; text: string; contact_id?: number; deal_id?: number }[] = [];
  const rot = (await db.prepare(`SELECT d.id, d.title, d.contact_id, s.name AS stage, CAST(julianday('now') - julianday(d.stage_entered_at) AS INT) AS idle FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
    WHERE d.status = 'open' AND s.rot_days IS NOT NULL AND d.stage_entered_at < datetime('now', '-' || s.rot_days || ' days') AND (?1 IS NULL OR d.assigned_to = ?1) ORDER BY d.value DESC LIMIT 10`).bind(mine).all<any>()).results;
  rot.forEach((d) => out.push({ kind: "rotting", text: `"${d.title}" has sat in ${d.stage} for ${d.idle} days. Follow up or move it.`, contact_id: d.contact_id, deal_id: d.id }));
  const hot = (await db.prepare(`SELECT d.id, d.title, d.contact_id FROM deals d JOIN contacts c ON c.id = d.contact_id WHERE d.status = 'open' AND c.last_inbound_at >= datetime('now', '-1 day')
    AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.contact_id = c.id AND m.direction = 'out' AND m.created_at >= c.last_inbound_at) AND (?1 IS NULL OR d.assigned_to = ?1) ORDER BY d.value DESC LIMIT 10`).bind(mine).all<any>()).results;
  hot.forEach((d) => out.push({ kind: "hot", text: `"${d.title}" is waiting for your reply.`, contact_id: d.contact_id, deal_id: d.id }));
  const uns = await db.prepare("SELECT COUNT(*) AS n FROM deals WHERE status = 'unsorted'").first<{ n: number }>();
  if (uns?.n) out.push({ kind: "unsorted", text: `${uns.n} incoming lead(s) to accept or decline.` });
  const over = await db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE done = 0 AND due_at < datetime('now') AND (?1 IS NULL OR assigned_to = ?1)").bind(mine).first<{ n: number }>();
  if (over?.n) out.push({ kind: "overdue", text: `${over.n} overdue task(s).` });
  const noTask = (await db.prepare(`SELECT d.id, d.title, d.contact_id FROM deals d WHERE d.status = 'open' AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.contact_id = d.contact_id AND t.done = 0)
    AND (?1 IS NULL OR d.assigned_to = ?1) ORDER BY d.value DESC LIMIT 5`).bind(mine).all<any>()).results;
  noTask.forEach((d) => out.push({ kind: "no_task", text: `"${d.title}" has no next step planned. Add a task.`, contact_id: d.contact_id, deal_id: d.id }));
  return out;
}

// ---------- Public booking pages ----------
const page = (title: string, body: string) => new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:520px;margin:2rem auto;padding:0 1rem}input,select,button{display:block;width:100%;margin:.4rem 0;padding:.6rem;font-size:1rem;box-sizing:border-box}button{background:#128c7e;color:#fff;border:0;border-radius:6px}.hp{display:none}</style></head><body>${body}</body></html>`,
  { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

/** Free slots over the next `days` days, as UTC ISO strings, skipping booked appointments of the page's agent (or all). */
export async function freeSlots(env: Env, p: any, days = 7, now = Date.now()) {
  const step = p.minutes * 60_000, off = p.tz_offset * 60_000, allowed = String(p.days).split(",").map(Number);
  const busy = new Set((await env.DB.prepare(`SELECT starts_at FROM appointments WHERE status IN ('booked','confirmed') AND starts_at >= ? AND (?2 IS NULL OR assigned_to = ?2)`)
    .bind(new Date(now).toISOString(), p.assigned_to ?? null).all<any>()).results.map((a) => Date.parse(a.starts_at)));
  const out: string[] = [];
  const local0 = new Date(now + off); local0.setUTCHours(0, 0, 0, 0);
  for (let d = 0; d < days; d++) {
    const day = local0.getTime() + d * 86_400_000;
    if (!allowed.includes(new Date(day).getUTCDay())) continue;
    for (let t = day + p.start_hour * 3_600_000; t + step <= day + p.end_hour * 3_600_000; t += step) {
      const utc = t - off;
      if (utc > now + 3_600_000 && !busy.has(utc)) out.push(new Date(utc).toISOString());
    }
  }
  return out.slice(0, 120);
}

/** GET /book/:slug lists free slots; POST books one: contact + appointment (+ deal) + confirmation text (simulated by default). */
export async function bookingPage(req: Request, env: Env, slug: string, ctx?: ExecutionContext): Promise<Response> {
  const p = await env.DB.prepare("SELECT * FROM booking_pages WHERE slug = ? AND active = 1").bind(slug).first<any>();
  if (!p) return new Response("Not found", { status: 404 });
  const fmt = (iso: string) => new Date(Date.parse(iso) + p.tz_offset * 60_000).toISOString().slice(0, 16).replace("T", " ");
  if (req.method === "GET") {
    const slots = await freeSlots(env, p);
    return page(p.title, `<h2>${esc(p.title)}</h2>${p.intro ? `<p>${esc(p.intro)}</p>` : ""}<p>${p.minutes} minutes</p>${slots.length ? `<form method="post">
<select name="slot" required>${slots.map((x) => `<option value="${x}">${fmt(x)}</option>`).join("")}</select>
<input name="name" placeholder="Name" required maxlength="100"><input name="phone" placeholder="WhatsApp number with country code" required maxlength="20">
<input name="website" class="hp" tabindex="-1" autocomplete="off"><button>Book</button></form>` : "<p>No free times right now. Please check back later.</p>"}`);
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const d = Object.fromEntries(new URLSearchParams(await req.text())) as Record<string, string>;
  if (d.website) return page(p.title, "<p>Thanks!</p>");
  if (!(await freeSlots(env, p)).includes(d.slot)) return page(p.title, `<p>That time is no longer free.</p><p><a href="">Pick another</a></p>`);
  const r = await upsertContact(env, { phone: d.phone, name: s(d.name, 100) }, `booking:${p.slug}`, ctx, true);
  if ("error" in r) return page(p.title, `<p>${esc(r.error)}</p><p><a href="">Back</a></p>`);
  const db = env.DB;
  await db.prepare("INSERT INTO appointments (contact_id, title, starts_at, minutes, assigned_to, created_by) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(r.id, p.title, d.slot, p.minutes, p.assigned_to, `booking:${p.slug}`).run();
  await db.prepare("UPDATE booking_pages SET bookings = bookings + 1 WHERE id = ?").bind(p.id).run();
  if (p.pipeline_id) await createDeal(env, { contact_id: r.id, pipeline_id: p.pipeline_id, title: `${p.title} · ${d.name || d.phone}`, assigned_to: p.assigned_to, source: `booking:${p.slug}` }, ctx);
  const sent: SendResult = await sendToContact(env, r.id, { text: `Booked: ${p.title} on ${fmt(d.slot)}. Reply here if you need to change it.` }, { label: `booking:${p.slug}` }, undefined, ctx);
  await emit(env, ctx, "booking.created", { contact_id: r.id, page: p.slug, starts_at: d.slot, confirmation: sent.status });
  return page(p.title, `<p>You're booked for ${esc(fmt(d.slot))}. We'll confirm on WhatsApp.</p>`);
}

// ---------- Admin API ----------
export async function kommoApi(req: Request, env: Env, user: User, path: string[], ctx: ExecutionContext): Promise<Response | null> {
  const db = env.DB, M = req.method, [res, idStr, sub] = path, id = Number(idStr), isAdmin = user.role === "admin", q = new URL(req.url).searchParams;
  const b = async () => ((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>;
  const adminOnly = () => json({ error: "admin_only" }, 403);
  const KNOWN = ["pipelines", "stages", "deals", "stage-actions", "loss-reasons", "sales-goals", "sales-report", "copilot", "booking-pages", "unsorted-setting"];
  if (!KNOWN.includes(res)) return null;

  if (res === "pipelines") {
    if (M === "GET") {
      const pipes = (await db.prepare("SELECT * FROM pipelines ORDER BY sort, id").all<any>()).results;
      const stages = (await db.prepare("SELECT * FROM pipeline_stages ORDER BY sort, id").all<any>()).results;
      const acts = (await db.prepare("SELECT * FROM stage_actions ORDER BY id").all<any>()).results;
      return json(pipes.map((p) => ({ ...p, stages: stages.filter((x) => x.pipeline_id === p.id).map((x) => ({ ...x, actions: acts.filter((a) => a.stage_id === x.id) })) })));
    }
    if (!isAdmin) return adminOnly();
    if (M === "POST" && !idStr) {
      const d = await b(); if (!s(d.name)) return json({ error: "name required" }, 400);
      const p = await db.prepare("INSERT INTO pipelines (name, sort) VALUES (?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM pipelines)) RETURNING *").bind(s(d.name, 100)).first<any>();
      await db.batch([["New", "open", 10], ["In progress", "open", 50], ["Won", "won", 100], ["Lost", "lost", 0]].map(([n, k, pr], i) =>
        db.prepare("INSERT INTO pipeline_stages (pipeline_id, name, sort, kind, probability) VALUES (?, ?, ?, ?, ?)").bind(p.id, n, i + 1, k, pr)));
      return json(p);
    }
    if (M === "DELETE" && id) {
      if (await db.prepare("SELECT 1 FROM deals WHERE pipeline_id = ? LIMIT 1").bind(id).first()) return json({ error: "Pipeline has deals; move or delete them first" }, 409);
      await db.prepare("DELETE FROM pipelines WHERE id = ?").bind(id).run(); return json({ ok: true });
    }
  }

  if (res === "stages") {
    if (!isAdmin) return adminOnly();
    const d = await b(), kind = ["open", "won", "lost"].includes(d.kind) ? d.kind : null;
    if (M === "POST" && !idStr) {
      if (!Number(d.pipeline_id) || !s(d.name)) return json({ error: "pipeline_id and name required" }, 400);
      return json(await db.prepare(`INSERT INTO pipeline_stages (pipeline_id, name, sort, kind, probability, rot_days) VALUES (?1, ?2,
        COALESCE(?6, (SELECT COALESCE(MAX(sort), 0) + 1 FROM pipeline_stages WHERE pipeline_id = ?1)), ?3, ?4, ?5) RETURNING *`)
        .bind(Number(d.pipeline_id), s(d.name, 60), kind ?? "open", Math.min(100, Math.max(0, Number(d.probability) || 0)), Number(d.rot_days) || null, Number(d.sort) || null).first());
    }
    if (M === "PATCH" && id) return json(await db.prepare(`UPDATE pipeline_stages SET name = COALESCE(?1, name), kind = COALESCE(?2, kind), sort = COALESCE(?3, sort),
        probability = COALESCE(?4, probability), rot_days = CASE WHEN ?5 = 1 THEN ?6 ELSE rot_days END WHERE id = ?7 RETURNING *`)
      .bind(s(d.name, 60), kind, Number(d.sort) || null, d.probability == null || d.probability === "" ? null : Math.min(100, Math.max(0, Number(d.probability) || 0)), "rot_days" in d ? 1 : 0, Number(d.rot_days) || null, id).first());
    if (M === "DELETE" && id) {
      if (await db.prepare("SELECT 1 FROM deals WHERE stage_id = ? LIMIT 1").bind(id).first()) return json({ error: "Stage has deals; move them first" }, 409);
      await db.prepare("DELETE FROM pipeline_stages WHERE id = ?").bind(id).run(); return json({ ok: true });
    }
  }

  if (res === "stage-actions") {
    if (!isAdmin) return adminOnly();
    if (M === "POST") {
      const d = await b();
      if (!Number(d.stage_id) || !["send_text", "send_template", "task", "tag", "assign", "webhook"].includes(d.action)) return json({ error: "stage_id and a valid action required" }, 400);
      return json(await db.prepare("INSERT INTO stage_actions (stage_id, action, value) VALUES (?, ?, ?) RETURNING *").bind(Number(d.stage_id), d.action, s(d.value, 1000)).first());
    }
    if (M === "DELETE" && id) { await db.prepare("DELETE FROM stage_actions WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }

  if (res === "deals") {
    if (M === "GET" && !idStr) {
      const pid = Number(q.get("pipeline_id")) || null, status = q.get("status");
      return json((await db.prepare(`SELECT d.*, c.name, c.phone, u.email AS assignee, s.rot_days,
          CAST(julianday('now') - julianday(d.stage_entered_at) AS INT) AS idle_days,
          (s.rot_days IS NOT NULL AND d.status = 'open' AND d.stage_entered_at < datetime('now', '-' || s.rot_days || ' days')) AS rotting
        FROM deals d JOIN contacts c ON c.id = d.contact_id LEFT JOIN admin_users u ON u.id = d.assigned_to LEFT JOIN pipeline_stages s ON s.id = d.stage_id
        WHERE (?1 IS NULL OR d.pipeline_id = ?1) AND (?2 IS NULL OR d.status = ?2) AND (?2 IS NOT NULL OR d.status != 'unsorted') AND (?3 IS NULL OR d.contact_id = ?3)
          AND (?4 IS NULL OR d.title LIKE ?4 OR c.name LIKE ?4 OR c.phone LIKE ?4)
        ORDER BY d.value DESC, d.id DESC LIMIT 500`).bind(pid, status, Number(q.get("contact_id")) || null, q.get("q") ? `%${q.get("q")}%` : null).all()).results);
    }
    const d = await b();
    if (M === "POST" && !idStr) {
      if (!Number(d.contact_id)) return json({ error: "contact_id required" }, 400);
      const deal = await createDeal(env, { contact_id: Number(d.contact_id), pipeline_id: Number(d.pipeline_id) || undefined, title: d.title, value: Number(d.value) || 0, assigned_to: Number(d.assigned_to) || user.id, source: d.source ?? "manual" }, ctx);
      return deal ? json(deal) : json({ error: "Contact or pipeline not found" }, 400);
    }
    if (M === "POST" && id && sub === "accept") { // unsorted -> first stage
      const cur = await db.prepare("SELECT * FROM deals WHERE id = ? AND status = 'unsorted'").bind(id).first<any>();
      if (!cur) return json({ error: "not_found" }, 404);
      const st = await firstStage(env, cur.pipeline_id);
      await db.prepare("UPDATE deals SET assigned_to = COALESCE(assigned_to, ?) WHERE id = ?").bind(user.id, id).run();
      return json(await moveDeal(env, id, st!.id, {}, ctx));
    }
    if (M === "POST" && id && sub === "decline") { await db.prepare("DELETE FROM deals WHERE id = ? AND status = 'unsorted'").bind(id).run(); return json({ ok: true }); }
    if (M === "PATCH" && id) {
      if (Number(d.stage_id)) {
        const why = await dealBlocked(env, id, Number(d.stage_id), { ...(d.value != null && d.value !== "" ? { value: d.value } : {}), ...("assigned_to" in d ? { assigned_to: d.assigned_to } : {}) });
        if (why) return json({ error: why }, 422);
      }
      if (Number(d.stage_id)) { const r = await moveDeal(env, id, Number(d.stage_id), { loss_reason: d.loss_reason }, ctx); if (!r) return json({ error: "Invalid stage" }, 400); }
      const r = await db.prepare(`UPDATE deals SET title = COALESCE(?1, title), value = COALESCE(?2, value), assigned_to = CASE WHEN ?3 = 1 THEN ?4 ELSE assigned_to END WHERE id = ?5 RETURNING *`)
        .bind(s(d.title, 200), d.value == null || d.value === "" ? null : Number(d.value) || 0, "assigned_to" in d ? 1 : 0, Number(d.assigned_to) || null, id).first();
      return r ? json(r) : json({ error: "not_found" }, 404);
    }
    if (M === "DELETE" && id) { if (!isAdmin) return adminOnly(); await db.prepare("DELETE FROM deals WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }

  if (res === "loss-reasons") {
    if (M === "GET") return json((await db.prepare("SELECT * FROM loss_reasons ORDER BY name").all()).results);
    if (!isAdmin) return adminOnly();
    if (M === "POST") { const d = await b(); if (!s(d.name)) return json({ error: "name required" }, 400); await db.prepare("INSERT OR IGNORE INTO loss_reasons (name) VALUES (?)").bind(s(d.name, 100)).run(); return json({ ok: true }); }
    if (M === "DELETE" && id) { await db.prepare("DELETE FROM loss_reasons WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }

  if (res === "sales-goals" && M === "POST") {
    if (!isAdmin) return adminOnly();
    const d = await b(), month = /^\d{4}-\d{2}$/.test(d.month) ? d.month : new Date().toISOString().slice(0, 7);
    if (!Number(d.user_id)) return json({ error: "user_id required" }, 400);
    await db.prepare("INSERT INTO sales_goals (user_id, month, target) VALUES (?, ?, ?) ON CONFLICT(user_id, month) DO UPDATE SET target = excluded.target").bind(Number(d.user_id), month, Number(d.target) || 0).run();
    return json({ ok: true });
  }
  if (res === "sales-report" && M === "GET") {
    const pid = Number(q.get("pipeline_id")) || (await db.prepare("SELECT id FROM pipelines ORDER BY sort, id LIMIT 1").first<{ id: number }>())?.id || 0;
    return json(await salesReport(env, pid, Number(q.get("days")) || 30));
  }
  if (res === "copilot" && M === "GET") return json(await copilot(env, user));
  if (res === "unsorted-setting") {
    if (M === "GET") return json({ enabled: (await setting(env, "unsorted_leads")) === "1" });
    if (!isAdmin) return adminOnly();
    const d = await b();
    await db.prepare("INSERT INTO settings (key, value) VALUES ('unsorted_leads', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(d.enabled ? "1" : "0").run();
    return json({ enabled: !!d.enabled });
  }

  if (res === "booking-pages") {
    if (M === "GET") return json((await db.prepare("SELECT * FROM booking_pages ORDER BY id DESC").all()).results);
    if (!isAdmin) return adminOnly();
    if (M === "POST") {
      const d = await b(), slug = String(d.slug ?? "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40);
      if (!slug || !s(d.title)) return json({ error: "slug and title required" }, 400);
      const days = String(d.days ?? "1,2,3,4,5").split(",").map(Number).filter((x) => x >= 0 && x <= 6).join(",") || "1,2,3,4,5";
      const hr = (x: unknown, def: number) => Math.min(24, Math.max(0, Number.isFinite(Number(x)) && x !== "" && x != null ? Number(x) : def));
      return json(await db.prepare(`INSERT INTO booking_pages (slug, title, intro, minutes, days, start_hour, end_hour, tz_offset, assigned_to, pipeline_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(slug) DO UPDATE SET title = excluded.title, intro = excluded.intro, minutes = excluded.minutes, days = excluded.days, start_hour = excluded.start_hour,
          end_hour = excluded.end_hour, tz_offset = excluded.tz_offset, assigned_to = excluded.assigned_to, pipeline_id = excluded.pipeline_id RETURNING *`)
        .bind(slug, s(d.title, 100), s(d.intro, 500), Math.min(240, Math.max(10, Number(d.minutes) || 30)), days, hr(d.start_hour, 9), hr(d.end_hour, 17),
          Number.isFinite(Number(d.tz_offset)) && d.tz_offset !== "" && d.tz_offset != null ? Number(d.tz_offset) : 240, Number(d.assigned_to) || null, Number(d.pipeline_id) || null).first());
    }
    if (M === "PATCH" && id) { const d = await b(); return json(await db.prepare("UPDATE booking_pages SET active = ? WHERE id = ? RETURNING *").bind(d.active ? 1 : 0, id).first()); }
    if (M === "DELETE" && id) { await db.prepare("DELETE FROM booking_pages WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }
  return null;
}
