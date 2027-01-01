import { join } from "node:path";
import { SqliteD1 } from "../db.js";
import type { Env } from "../env.js";

export const ENV = Symbol("ENV");
export const ROOT = process.cwd();

/** Builds the runtime config (same keys as before) from environment variables / .env, plus the database. */
export function createEnv(): Env & { db: SqliteD1 } {
  const e = process.env;
  // Example values from the repository are public, so they never count as secrets on a real server.
  const real = (v?: string) => (e.NODE_ENV === "production" && /^(local-verify-token|local-test-secret|change-me-long-random|choose-a-long-random-string|from-meta-app-settings)$/.test(v ?? "") ? "" : v ?? "");
  const db = new SqliteD1(e.DATABASE_PATH || join(ROOT, "data", "crm.sqlite"));
  db.migrate(join(ROOT, "migrations"));
  return {
    db, DB: db,
    WEBHOOK_VERIFY_TOKEN: real(e.WEBHOOK_VERIFY_TOKEN), META_APP_SECRET: real(e.META_APP_SECRET), WHATSAPP_ACCESS_TOKEN: e.WHATSAPP_ACCESS_TOKEN,
    ALLOWED_PHONE_NUMBER_IDS: e.ALLOWED_PHONE_NUMBER_IDS ?? "", ALLOWED_WABA_IDS: e.ALLOWED_WABA_IDS ?? "", NUMBER_LABELS: e.NUMBER_LABELS ?? "",
    GRAPH_API_VERSION: e.GRAPH_API_VERSION || "v23.0", STAGES: e.STAGES || "new,qualified,customer,lost", JOB_INTAKE_NUMBERS: e.JOB_INTAKE_NUMBERS || "",
    SEND_MODE: e.SEND_MODE || "simulate", MONTHLY_SEND_LIMIT: e.MONTHLY_SEND_LIMIT || "1000", MONTHLY_MARKETING_LIMIT: e.MONTHLY_MARKETING_LIMIT || "100",
    ...Object.fromEntries(Object.entries(e).filter(([k]) => /_TOKEN$|_SECRET$|^(GOOGLE|FACEBOOK|APPLE|MICROSOFT)_|^(SIGNUP_ENABLED|OAUTH_REDIRECT_BASE|CALLING_ENABLED|VOICE_AGENT_ENABLED|VOICE_AGENT_MODEL)$/.test(k) && !["WEBHOOK_VERIFY_TOKEN", "META_APP_SECRET"].includes(k))),
  } as any;
}

/** Background-promise holder that logs failures (Nest equivalent of a Worker's waitUntil). */
export const ctx: ExecutionContext = { waitUntil: (p) => void p.catch((err) => console.error("[background]", err?.message ?? err)) };
