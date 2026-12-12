export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  WEBHOOK_VERIFY_TOKEN: string;
  META_APP_SECRET: string;
  WHATSAPP_ACCESS_TOKEN?: string;
  ALLOWED_PHONE_NUMBER_IDS: string;
  ALLOWED_WABA_IDS: string;
  GRAPH_API_VERSION: string;
  PUBLISH_TARGETS: string;
  DEFAULT_TARGET: string;
  [secret: string]: unknown;
}

export const list = (s: string | undefined) =>
  (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

export const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
