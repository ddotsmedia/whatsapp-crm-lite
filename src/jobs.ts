import { Env, json, list } from "./env.js";
import { User } from "./auth.js";
import { emit } from "./connectors.js";
import { getSettings } from "./extra.js";
import { sendToContact } from "./send.js";

/**
 * Job post intake: every message sent to a configured WhatsApp number becomes a job post in a
 * waiting list. Admins review it (edit, approve, reject, ask for details). Approved posts are sent to
 * connectors subscribed to "job.approved" (for example a job website's import endpoint).
 */
const FIELDS = ["title", "company", "location", "salary", "email", "apply_phone"] as const;
const CITIES = ["Dubai", "Abu Dhabi", "Sharjah", "Ajman", "Al Ain", "Ras Al Khaimah", "Fujairah", "Umm Al Quwain", "Riyadh", "Jeddah", "Dammam", "Doha", "Muscat", "Kuwait", "Bahrain", "Manama", "Remote"];

export async function intakeNumbers(env: Env) {
  const s = await getSettings(env);
  return list(s.job_intake_numbers || env.JOB_INTAKE_NUMBERS || "");
}

/** Rule-based extraction (no paid AI). Labelled lines win; otherwise common patterns. */
export function extractJob(text: string) {
  const t = text.replace(/\r/g, "");
  const label = (re: RegExp) => t.match(new RegExp(`^\\s*(?:${re.source})\\s*[:\\-–]\\s*(.+)$`, "im"))?.[1].trim().slice(0, 200);
  const first = t.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const title = label(/job title|position|post|role|vacancy|designation|hiring/)
    ?? first.match(/^(?:urgent(?:ly)?\s+)?(?:hiring|we are hiring|wanted|required|vacancy)[:\s-]+(.+)$/i)?.[1]
    ?? first.match(/^(?:urgent(?:ly)?\s+)?(.{3,80}?)\s+(?:required|needed|wanted)\b/i)?.[1];
  const email = t.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/)?.[0];
  const phone = t.match(/(?:\+|00)?\d[\d\s-]{7,}\d/)?.[0].replace(/[\s-]/g, "");
  const salary = label(/salary|pay|package|ctc/) ?? t.match(/(?:AED|USD|SAR|QAR|OMR|KWD|BHD|INR|Dhs?|\$|₹)\s?[\d,.]+(?:\s?[kK])?(?:\s?(?:-|–|to)\s?(?:AED|USD|SAR|QAR|Dhs?|\$)?\s?[\d,.]+(?:\s?[kK])?)?/i)?.[0];
  const location = label(/location|city|place|job location/) ?? CITIES.find((c) => new RegExp(`\\b${c}\\b`, "i").test(t));
  const company = label(/company|employer|organisation|organization|client/);
  return { title: title?.trim().replace(/[.,;:!]+$/, "").slice(0, 200) || null, company: company || null, location: location || null, salary: salary?.trim() || null, email: email || null, apply_phone: phone || null };
}

/** Called from the webhook for every new inbound message. Returns true when the message was taken as a job post. */
export async function captureJob(env: Env, ctx: ExecutionContext | undefined, pnid: string, contactId: number, messageId: number | null, text: string | null, type: string): Promise<boolean> {
  if (!(await intakeNumbers(env)).includes(pnid)) return false;
  const db = env.DB, piece = text?.trim() || `[${type}]`;
  // Job posts are reviewed on the waiting list, so they don't count as unread inbox chats.
  if (messageId) await db.prepare("UPDATE contacts SET last_read_message_id = MAX(last_read_message_id, ?) WHERE id = ?").bind(messageId, contactId).run();
  // Messages that follow within 15 minutes (or answer a "needs details" request) join the same post.
  const open = await db.prepare(`SELECT * FROM job_posts WHERE contact_id = ? AND phone_number_id = ? AND
      ((status = 'pending' AND updated_at > ?) OR (status = 'needs_details' AND updated_at > ?)) ORDER BY id DESC LIMIT 1`)
    .bind(contactId, pnid, new Date(Date.now() - 15 * 60000).toISOString(), new Date(Date.now() - 14 * 86400000).toISOString()).first<any>();
  if (open) {
    const raw = (open.raw_text + "\n" + piece).slice(0, 20000), x = extractJob(raw);
    const sets = FIELDS.map((k) => `${k} = COALESCE(${k}, ?)`).join(", "); // keep admin edits, fill gaps
    await db.prepare(`UPDATE job_posts SET raw_text = ?, message_ids = message_ids || ?, status = 'pending', ${sets}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
      .bind(raw, messageId ? `,${messageId}` : "", ...FIELDS.map((k) => x[k]), open.id).run();
    return true;
  }
  const x = extractJob(piece);
  const row = await db.prepare(`INSERT INTO job_posts (contact_id, phone_number_id, message_ids, raw_text, ${FIELDS.join(", ")}) VALUES (?, ?, ?, ?, ${FIELDS.map(() => "?").join(", ")}) RETURNING id`)
    .bind(contactId, pnid, messageId ? String(messageId) : "", piece.slice(0, 20000), ...FIELDS.map((k) => x[k])).first<{ id: number }>();
  await emit(env, ctx, "job.received", { job_id: row!.id, contact_id: contactId, ...x });
  const ack = (await getSettings(env)).job_ack_message?.trim();
  if (ack) await sendToContact(env, contactId, { text: ack }, { label: "job intake" }, undefined, ctx);
  return true;
}

export async function jobsApi(req: Request, env: Env, user: User, path: string[], ctx?: ExecutionContext): Promise<Response | null> {
  const [res, idStr, action] = path;
  if (res !== "jobs") return null;
  const db = env.DB, M = req.method, id = Number(idStr), q = new URL(req.url).searchParams;
  if (user.role !== "admin") return json({ error: "forbidden" }, 403);
  const b = M === "GET" ? {} : (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);

  if (idStr === "summary" && M === "GET") return json({ pending: (await db.prepare("SELECT COUNT(*) AS n FROM job_posts WHERE status = 'pending'").first<any>())?.n ?? 0 });
  if (!idStr && M === "GET") {
    const st = q.get("status") || "pending";
    const rows = (await db.prepare(`SELECT j.*, c.name AS contact_name, c.phone AS contact_phone, c.company AS contact_company FROM job_posts j JOIN contacts c ON c.id = j.contact_id
      ${st === "all" ? "" : "WHERE j.status = ?"} ORDER BY j.id ${st === "pending" ? "ASC" : "DESC"} LIMIT 300`).bind(...(st === "all" ? [] : [st])).all<any>()).results;
    const counts = Object.fromEntries((await db.prepare("SELECT status, COUNT(*) AS n FROM job_posts GROUP BY status").all<any>()).results.map((r) => [r.status, r.n]));
    const ids = rows.flatMap((r) => r.message_ids.split(",").filter(Boolean).map(Number));
    const media = ids.length ? (await db.prepare(`SELECT id, type, media_mime, media_filename, media_id IS NOT NULL AS has_media FROM messages WHERE id IN (${ids.map(() => "?").join(",")}) AND media_id IS NOT NULL`).bind(...ids).all<any>()).results : [];
    return json({ items: rows.map((r) => ({ ...r, attachments: media.filter((m) => r.message_ids.split(",").includes(String(m.id))) })), counts, intake_numbers: await intakeNumbers(env) });
  }
  const job = id ? await db.prepare("SELECT * FROM job_posts WHERE id = ?").bind(id).first<any>() : null;
  if (!job) return json({ error: "not_found" }, 404);

  if (!action && M === "PATCH") {
    const keys = FIELDS.filter((k) => k in b);
    if (keys.length) await db.prepare(`UPDATE job_posts SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
      .bind(...keys.map((k) => (String(b[k] ?? "").trim().slice(0, 500) || null)), id).run();
    return json({ ok: true });
  }
  if (M === "POST" && ["approve", "reject", "request-details"].includes(action)) {
    const status = action === "approve" ? "approved" : action === "reject" ? "rejected" : "needs_details";
    if (status === "approved" && !(b.title ?? job.title)) return json({ error: "Add a job title before approving" }, 400);
    const note = String(b.note ?? "").trim().slice(0, 1000) || null;
    let sent: unknown = null;
    if (status === "needs_details") {
      if (!note) return json({ error: "Write what details are missing" }, 400);
      sent = await sendToContact(env, job.contact_id, { text: note }, { userId: user.id, label: user.email }, undefined, ctx);
    }
    await db.prepare("UPDATE job_posts SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
      .bind(status, note, user.email, id).run();
    await db.prepare("INSERT INTO activity (contact_id, user_email, action, detail) VALUES (?, ?, ?, ?)").bind(job.contact_id, user.email, "job_" + status, JSON.stringify({ job: id })).run();
    const fresh = await db.prepare("SELECT * FROM job_posts WHERE id = ?").bind(id).first<any>();
    if (status !== "needs_details") await emit(env, ctx, "job." + status, { job_id: id, ...Object.fromEntries(FIELDS.map((k) => [k, fresh[k]])), description: fresh.raw_text, contact_id: fresh.contact_id, phone_number_id: fresh.phone_number_id, reviewed_by: user.email });
    return json({ ok: true, status, sent });
  }
  return json({ error: "not_found" }, 404);
}
