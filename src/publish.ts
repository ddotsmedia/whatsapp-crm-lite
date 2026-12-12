import { Env } from "./env";

interface Target { id: string; type?: "internal" | "http"; url?: string; tokenSecret?: string }

export function targets(env: Env): Target[] {
  try { return JSON.parse(env.PUBLISH_TARGETS || "[]"); } catch { return []; }
}

/**
 * Claims the submission (approved / publish_failed / stale publishing -> publishing) so concurrent
 * clicks can't double-publish, then calls the target's import endpoint with a stable Idempotency-Key.
 */
export async function publish(env: Env, id: number, adminEmail: string): Promise<{ ok: boolean; status: string; error?: string }> {
  const s = await env.DB.prepare(`UPDATE job_submissions SET status = 'publishing', publish_attempts = publish_attempts + 1, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND (status IN ('approved', 'publish_failed') OR (status = 'publishing' AND updated_at < datetime('now', '-5 minutes')))
    RETURNING *`).bind(id).first<any>();
  if (!s) return { ok: false, status: "conflict", error: "Not in a publishable state" };

  const target = targets(env).find((t) => t.id === (s.target || env.DEFAULT_TARGET));
  const tokenValue = target?.tokenSecret ? env[target.tokenSecret] : undefined;
  let result: { job_id?: string; url?: string } | null = null;
  let error = "";
  if (target?.type === "internal") {
    result = { job_id: `internal-${s.id}`, url: `/jobs.html#${s.id}` }; // built-in public job board
  } else if (!target || !target.url || typeof tokenValue !== "string" || !tokenValue) {
    error = `Publishing target "${s.target || env.DEFAULT_TARGET}" is not configured`;
  } else {
    try {
      const res = await fetch(target.url!, {
        method: "POST",
        headers: { authorization: `Bearer ${tokenValue}`, "idempotency-key": `whatsapp-crm-lite-${s.id}`, "content-type": "application/json" },
        body: JSON.stringify(importPayload(s, adminEmail)),
        signal: AbortSignal.timeout(15000),
      });
      const body = (await res.json().catch(() => ({}))) as any;
      if (res.ok && body?.job_id) result = { job_id: String(body.job_id), url: body.url ? String(body.url) : undefined };
      else error = `HTTP ${res.status}: ${String(body?.error ?? "unexpected response").slice(0, 300)}`;
    } catch (e) {
      error = `Network error: ${(e as Error).message}`.slice(0, 300);
    }
  }

  const status = result ? "published" : "publish_failed";
  await env.DB.batch([
    env.DB.prepare(`UPDATE job_submissions SET status = ?2, published_job_id = ?3, published_url = ?4, publish_error = ?5, updated_at = CURRENT_TIMESTAMP WHERE id = ?1`)
      .bind(id, status, result?.job_id ?? null, result?.url ?? null, result ? null : error),
    env.DB.prepare(`INSERT INTO moderation_events (submission_id, admin_id, action, after_json) VALUES (?, ?, ?, ?)`)
      .bind(id, adminEmail, status, JSON.stringify(result ?? { error })),
  ]);
  return { ok: !!result, status, error: result ? undefined : error };
}

/** Contract documented in docs/INTEGRATION.md. Private sender details are never sent. */
export function importPayload(s: any, adminEmail: string) {
  return {
    source: "whatsapp",
    source_submission_id: String(s.id),
    title: s.title, company: s.company_name, description: s.description, location: s.location,
    category: s.category, job_type: s.job_type, experience: s.experience,
    salary_min: s.salary_min, salary_max: s.salary_max, currency: s.salary_currency,
    application_email: s.public_contact_email, application_phone: s.public_contact_phone,
    application_url: s.application_url, closing_date: s.closing_date,
    approved_by: adminEmail, approved_at: s.approved_at,
  };
}
