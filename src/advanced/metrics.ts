import { stats } from "./queue.js";

/** Prometheus text-format metrics (no client library). Enabled with METRICS_ENABLED=1. */
export const counters = { mediaStored: 0, transcribed: 0, ocr: 0, ai: 0 };
const http = new Map<string, number>();
const started = Date.now();

export function recordHttp(method: string, path: string, status: number) {
  const route = path.startsWith("/api/v1") ? "api_v1" : path.startsWith("/api") ? "api" : path.startsWith("/webhook") ? "webhook" : path.startsWith("/realtime") ? "realtime" : "static";
  const k = `method="${method}",route="${route}",status="${Math.floor(status / 100)}xx"`;
  http.set(k, (http.get(k) ?? 0) + 1);
}

export async function render(env: any): Promise<string> {
  const q = async (sql: string) => ((await env.DB.prepare(sql).all()).results as any[]);
  const out: string[] = [];
  const metric = (name: string, type: string, help: string, rows: [string, number][]) => {
    out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...rows.map(([l, v]) => `${name}${l ? `{${l}}` : ""} ${v}`));
  };
  metric("crm_http_requests_total", "counter", "HTTP requests by route group and status class.", [...http]);
  metric("crm_contacts", "gauge", "Contacts in the CRM.", [["", (await q("SELECT COUNT(*) AS n FROM contacts"))[0].n]]);
  metric("crm_messages", "gauge", "Messages stored, by direction.", (await q("SELECT direction, COUNT(*) AS n FROM messages GROUP BY direction")).map((r) => [`direction="${r.direction}"`, r.n]));
  metric("crm_messages_last_hour", "gauge", "Messages in the last hour, by direction.", (await q("SELECT direction, COUNT(*) AS n FROM messages WHERE created_at >= datetime('now','-1 hour') GROUP BY direction")).map((r) => [`direction="${r.direction}"`, r.n]));
  metric("crm_queue_jobs_total", "counter", "Background jobs by outcome.", [["outcome=\"added\"", stats.added], ["outcome=\"done\"", stats.done], ["outcome=\"failed\"", stats.failed], ["outcome=\"retried\"", stats.retried]]);
  metric("crm_queue_waiting", "gauge", `Jobs waiting in the in-process queue (backend: ${stats.backend}).`, [["", stats.waiting]]);
  metric("crm_media_processed_total", "counter", "Inbound media processed.", [["kind=\"stored\"", counters.mediaStored], ["kind=\"transcribed\"", counters.transcribed], ["kind=\"ocr\"", counters.ocr]]);
  metric("crm_ai_requests_total", "counter", "AI summary/extraction requests.", [["", counters.ai]]);
  const mem = process.memoryUsage();
  metric("process_resident_memory_bytes", "gauge", "Resident memory.", [["", mem.rss]]);
  metric("nodejs_heap_used_bytes", "gauge", "V8 heap used.", [["", mem.heapUsed]]);
  metric("process_uptime_seconds", "gauge", "Process uptime.", [["", Math.round((Date.now() - started) / 1000)]]);
  return out.join("\n") + "\n";
}
