import { connect as tcp, type Socket } from "node:net";
import { connect as tls } from "node:tls";
import { cfg } from "./config.js";

/** Background job queue: in-process by default; set REDIS_URL to share jobs across processes (no Redis client dependency). */
type Job = { name: string; data: unknown; attempts: number };
type Handler = (data: any) => Promise<void>;
const handlers = new Map<string, Handler>();
export const stats = { added: 0, done: 0, failed: 0, retried: 0, waiting: 0, backend: "memory" };
const MAX = 3, KEY = "crm:jobs";

export const register = (name: string, fn: Handler) => void handlers.set(name, fn);

async function run(job: Job, requeue: (j: Job) => void) {
  const fn = handlers.get(job.name);
  if (!fn) { stats.failed++; return; }
  try { await fn(job.data); stats.done++; }
  catch (e: any) {
    if (++job.attempts < MAX) { stats.retried++; setTimeout(() => requeue(job), 2000 * 2 ** job.attempts).unref(); }
    else { stats.failed++; console.error(`[queue] ${job.name} failed:`, e?.message ?? e); }
  }
}

// ---- in-process backend
const mem: Job[] = [];
let busy = 0;
const pump = () => {
  while (busy < 2 && mem.length) { const j = mem.shift()!; busy++; stats.waiting = mem.length; run(j, (x) => { mem.push(x); pump(); }).finally(() => { busy--; pump(); }); }
};

// ---- tiny RESP client (RPUSH / BLPOP only)
class Redis {
  private s: Socket; private buf = Buffer.alloc(0); private q: ((v: any) => void)[] = [];
  constructor(url: URL) {
    const port = Number(url.port || 6379);
    this.s = url.protocol === "rediss:" ? tls({ host: url.hostname, port, servername: url.hostname }) : tcp(port, url.hostname);
    this.s.on("data", (d: Buffer) => { this.buf = Buffer.concat([this.buf, d]); let r; while ((r = this.parse(0)) && this.q.length) { this.buf = this.buf.subarray(r[1]); this.q.shift()!(r[0]); } });
    this.s.on("error", (e) => console.error("[queue] redis:", e.message));
    if (url.password) this.cmd(...(url.username ? ["AUTH", decodeURIComponent(url.username)] : ["AUTH"]), decodeURIComponent(url.password));
  }
  private parse(i: number): [any, number] | null {
    const nl = this.buf.indexOf("\r\n", i); if (nl < 0) return null;
    const t = String.fromCharCode(this.buf[i]), line = this.buf.toString("utf8", i + 1, nl), n = Number(line);
    if (t === "+" || t === ":") return [t === ":" ? n : line, nl + 2];
    if (t === "-") return [new Error(line), nl + 2];
    if (t === "$") { if (n < 0) return [null, nl + 2]; return this.buf.length >= nl + 4 + n ? [this.buf.toString("utf8", nl + 2, nl + 2 + n), nl + 4 + n] : null; }
    if (t === "*") { if (n < 0) return [null, nl + 2]; const out = []; let p = nl + 2; for (let k = 0; k < n; k++) { const r = this.parse(p); if (!r) return null; out.push(r[0]); p = r[1]; } return [out, p]; }
    return null;
  }
  cmd(...a: string[]): Promise<any> {
    this.s.write(`*${a.length}\r\n` + a.map((x) => `$${Buffer.byteLength(x)}\r\n${x}\r\n`).join(""));
    return new Promise((ok, no) => this.q.push((v) => (v instanceof Error ? no(v) : ok(v))));
  }
}
let pub: Redis | null = null;

export function start() {
  if (!cfg.redisUrl || pub) return;
  const url = new URL(cfg.redisUrl);
  pub = new Redis(url); stats.backend = "redis";
  const sub = new Redis(url);
  const push = (j: Job) => pub!.cmd("RPUSH", KEY, JSON.stringify(j)).catch(() => {});
  (async () => {
    for (;;) {
      try { const r = await sub.cmd("BLPOP", KEY, "5"); if (r) await run(JSON.parse(r[1]), push); }
      catch { await new Promise((ok) => setTimeout(ok, 2000)); }
    }
  })();
}

export function add(name: string, data: unknown = {}) {
  stats.added++;
  const job: Job = { name, data, attempts: 0 };
  if (pub) pub.cmd("RPUSH", KEY, JSON.stringify(job)).catch((e) => console.error("[queue] redis add:", e.message));
  else { mem.push(job); stats.waiting = mem.length; pump(); }
}
