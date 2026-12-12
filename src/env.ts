export interface Env {
  DB: D1Database;
  WEBHOOK_VERIFY_TOKEN: string;
  META_APP_SECRET: string;
  WHATSAPP_ACCESS_TOKEN?: string;
  ALLOWED_PHONE_NUMBER_IDS: string;
  ALLOWED_WABA_IDS: string;
  GRAPH_API_VERSION: string;
  STAGES: string;
  NUMBER_LABELS?: string;           // "phone_number_id:Label,..."
  SEND_MODE?: string;               // "live" sends through Meta; anything else simulates
  MONTHLY_SEND_LIMIT?: string;
  MONTHLY_MARKETING_LIMIT?: string;
  JOB_INTAKE_NUMBERS?: string;      // phone_number_ids whose messages go to the job waiting list
  [secret: string]: unknown;
}

export const list = (s: string | undefined) =>
  (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

export const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
