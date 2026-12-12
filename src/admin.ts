import { Env, json } from "./env";
import { User } from "./auth";
import { publish, targets } from "./publish";
import { hashPassword } from "./crypto";

const EDITABLE = ["title", "company_name", "description", "location", "category", "job_type", "salary_min", "salary_max",
  "salary_currency", "experience", "public_contact_phone", "public_contact_email", "application_url", "closing_date", "admin_notes", "target"] as const;
const STATUSES = ["pending", "needs_details", "approved", "publishing", "published", "rejected", "duplicate", "publish_failed"];
const REVIEWABLE = "('pending', 'needs_details')";

export async function adminApi(req: Request, env: Env, user: User, path: string[]): Promise<Response> {
  const db = env.DB;
  const [res, idStr, sub] = path; // e.g. ["submissions", "12", "action"]
  const id = Number(idStr);
  const M = req.method;

  if (res === "me" && M === "GET") return json({ ...user, targets: targets(env).map((t) => t.id), default_target: env.DEFAULT_TARGET });

  if (res === "submissions" && !idStr && M === "GET") {
    const u = new URL(req.url);
    const status = u.searchParams.get("status") || "pending";
    if (!STATUSES.includes(status)) return json({ error: "bad_status" }, 400);
    const before = Number(u.searchParams.get("before_id")) || 2 ** 53;
    const { results } = await db.prepare(`SELECT s.id, s.status, s.title, s.company_name, s.location, s.created_at, s.missing_fields, s.flags,
        m.message_type, m.media_id IS NOT NULL AS has_attachment, e.display_name AS sender_name, e.status AS sender_status
      FROM job_submissions s JOIN inbound_messages m ON m.id = s.inbound_message_id LEFT JOIN employers e ON e.id = m.employer_id
      WHERE s.status = ? AND s.id < ? ORDER BY s.id DESC LIMIT 50`).bind(status, before).all();
    const counts = await db.prepare("SELECT status, COUNT(*) AS n FROM job_submissions GROUP BY status").all();
    return json({ items: results, counts: counts.results });
  }

  if (res === "submissions" && id) {
    const s = await db.prepare("SELECT * FROM job_submissions WHERE id = ?").bind(id).first<any>();
    if (!s) return json({ error: "not_found" }, 404);

    if (!sub && M === "GET") {
      const msg = await db.prepare(`SELECT id, message_type, body, media_id, media_mime, media_filename, sent_at, received_at FROM inbound_messages WHERE id = ?`)
        .bind(s.inbound_message_id).first<any>();
      const emp = await db.prepare(`SELECT e.* FROM employers e JOIN inbound_messages m ON m.employer_id = e.id WHERE m.id = ?`).bind(s.inbound_message_id).first();
      const events = await db.prepare("SELECT admin_id, action, after_json, created_at FROM moderation_events WHERE submission_id = ? ORDER BY id DESC LIMIT 100").bind(id).all();
      const siblings = await db.prepare("SELECT id, draft_index, status, title FROM job_submissions WHERE inbound_message_id = ? AND id != ?").bind(s.inbound_message_id, id).all();
      return json({ submission: s, message: msg, employer: emp, events: events.results, siblings: siblings.results });
    }

    if (!sub && M === "PATCH") {
      const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body) return json({ error: "bad_request" }, 400);
      const keys = EDITABLE.filter((k) => k in body);
      if (!keys.length) return json({ error: "nothing_to_update" }, 400);
      const vals = keys.map((k) => {
        const v = body[k];
        if (v === "" || v === null || v === undefined) return null;
        if (k === "salary_min" || k === "salary_max") return Number.isFinite(Number(v)) ? Number(v) : null;
        return String(v).slice(0, k === "description" ? 8000 : 500);
      });
      const r = await db.prepare(`UPDATE job_submissions SET ${keys.map((k, i) => `${k} = ?${i + 2}`).join(", ")}, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?1 AND status IN ${REVIEWABLE} RETURNING id`).bind(id, ...vals).first();
      if (!r) return json({ error: "not_editable", status: s.status }, 409);
      await audit(db, id, user, "edit", pick(s, keys), Object.fromEntries(keys.map((k, i) => [k, vals[i]])));
      return json({ ok: true });
    }

    if (sub === "action" && M === "POST") {
      const { action, reason } = (await req.json().catch(() => ({}))) as any;
      const note = typeof reason === "string" ? reason.slice(0, 1000) : null;
      if (action === "approve") {
        const missing = ["title", "description"].filter((k) => !s[k]);
        if (!s.public_contact_email && !s.public_contact_phone && !s.application_url) missing.push("application contact");
        if (missing.length) return json({ error: "missing_fields", missing }, 422);
        const r = await db.prepare(`UPDATE job_submissions SET status = 'approved', approved_by = ?2, approved_at = CURRENT_TIMESTAMP,
          target = COALESCE(target, ?3), updated_at = CURRENT_TIMESTAMP WHERE id = ?1 AND status IN ${REVIEWABLE} RETURNING *`)
          .bind(id, user.email, env.DEFAULT_TARGET).first();
        if (!r) return json({ error: "already_handled" }, 409);
        await audit(db, id, user, "approve", null, r);
        return json(await publish(env, id, user.email));
      }
      const to = ({ reject: "rejected", duplicate: "duplicate", needs_details: "needs_details" } as Record<string, string>)[action];
      if (to) {
        if (to !== "needs_details" && !note) return json({ error: "reason_required" }, 422);
        const r = await db.prepare(`UPDATE job_submissions SET status = ?2, admin_notes = COALESCE(?3, admin_notes), updated_at = CURRENT_TIMESTAMP
          WHERE id = ?1 AND status IN ${REVIEWABLE} RETURNING id`).bind(id, to, note).first();
        if (!r) return json({ error: "already_handled" }, 409);
        await audit(db, id, user, action, { status: s.status }, { status: to, reason: note });
        return json({ ok: true, status: to });
      }
      if (action === "reopen") {
        const r = await db.prepare(`UPDATE job_submissions SET status = 'pending', updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND status IN ('rejected', 'duplicate') RETURNING id`).bind(id).first();
        if (!r) return json({ error: "cannot_reopen" }, 409);
        await audit(db, id, user, "reopen", { status: s.status }, { status: "pending" });
        return json({ ok: true, status: "pending" });
      }
      if (action === "publish") return json(await publish(env, id, user.email)); // retry; same idempotency key
      if (action === "split") {
        const r = await db.prepare(`INSERT INTO job_submissions (inbound_message_id, draft_index, description, flags, missing_fields)
          SELECT inbound_message_id, (SELECT MAX(draft_index) + 1 FROM job_submissions WHERE inbound_message_id = ?2), description, flags, '[]'
          FROM job_submissions WHERE id = ?1 RETURNING id`).bind(id, s.inbound_message_id).first<{ id: number }>();
        await audit(db, r!.id, user, "split_from", null, { from: id });
        return json({ ok: true, id: r!.id });
      }
      return json({ error: "unknown_action" }, 400);
    }

    if (sub === "media" && M === "GET") return media(env, s.inbound_message_id);
  }

  if (res === "employers" && id && M === "POST") {
    if (user.role !== "admin") return json({ error: "forbidden" }, 403);
    const { status, company_name } = (await req.json().catch(() => ({}))) as any;
    if (status && !["new", "verified", "blocked"].includes(status)) return json({ error: "bad_status" }, 400);
    await db.prepare("UPDATE employers SET status = COALESCE(?2, status), company_name = COALESCE(?3, company_name) WHERE id = ?1")
      .bind(id, status ?? null, typeof company_name === "string" ? company_name.slice(0, 200) : null).run();
    return json({ ok: true });
  }

  if (res === "users" && M === "POST") {
    if (user.role !== "admin") return json({ error: "forbidden" }, 403);
    const { email, password, role } = (await req.json().catch(() => ({}))) as any;
    if (typeof email !== "string" || typeof password !== "string" || password.length < 12) return json({ error: "email and 12+ char password required" }, 400);
    await db.prepare("INSERT INTO admin_users (email, password_hash, role) VALUES (?, ?, ?)")
      .bind(email.trim().toLowerCase(), await hashPassword(password), role === "admin" ? "admin" : "reviewer").run();
    return json({ ok: true });
  }

  return json({ error: "not_found" }, 404);
}

/** Streams an attachment from Meta's media API to an authenticated admin. Nothing is stored or made public. */
async function media(env: Env, messageId: number): Promise<Response> {
  const m = await env.DB.prepare("SELECT media_id FROM inbound_messages WHERE id = ?").bind(messageId).first<{ media_id: string }>();
  if (!m?.media_id) return json({ error: "no_media" }, 404);
  if (!env.WHATSAPP_ACCESS_TOKEN) return json({ error: "WHATSAPP_ACCESS_TOKEN not configured" }, 501);
  const auth = { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}` };
  const meta = (await (await fetch(`https://graph.facebook.com/${env.GRAPH_API_VERSION}/${encodeURIComponent(m.media_id)}`, { headers: auth })).json()) as any;
  if (!meta?.url) return json({ error: "media_unavailable" }, 502);
  const size = Number(meta.file_size ?? 0);
  if (size > 20_000_000) return json({ error: "too_large" }, 413);
  const f = await fetch(meta.url, { headers: auth });
  if (!f.ok) return json({ error: "media_download_failed" }, 502);
  const safe = /^(image\/(jpeg|png|webp)|application\/pdf)$/.test(meta.mime_type);
  return new Response(f.body, {
    headers: {
      "content-type": safe ? meta.mime_type : "application/octet-stream",
      "content-disposition": safe ? "inline" : "attachment",
      "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      "x-content-type-options": "nosniff", "cache-control": "private, no-store",
    },
  });
}

const pick = (o: any, keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, o[k]]));
const audit = (db: D1Database, id: number, user: User, action: string, before: unknown, after: unknown) =>
  db.prepare("INSERT INTO moderation_events (submission_id, admin_id, action, before_json, after_json) VALUES (?, ?, ?, ?, ?)")
    .bind(id, user.email, action, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after)).run();
