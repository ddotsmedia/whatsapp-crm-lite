import { Env, json, list } from "./env.js";
import type { User } from "./auth.js";
import { numbers, tokenFor } from "./numbers.js";

/** WhatsApp setup guide and health page: shows what is configured, what Meta reports about each number, and what to do next. */

export const noteHealth = (env: Env, key: string, detail: string | null = null) =>
  env.DB.prepare("INSERT INTO wa_health (key, at, detail) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET at = excluded.at, detail = excluded.detail").bind(key, new Date().toISOString(), detail?.slice(0, 300) ?? null).run();

/** Each WhatsApp Business Account with a token that can read it. */
export async function wabaTokens(env: Env): Promise<{ waba: string; token: string }[]> {
  const out = new Map<string, string>();
  for (const n of await numbers(env)) { const t = await tokenFor(env, n.id); if (n.waba_id && t) out.set(String(n.waba_id), t); }
  if (env.WHATSAPP_ACCESS_TOKEN) for (const w of list(env.ALLOWED_WABA_IDS)) if (!out.has(w)) out.set(w, env.WHATSAPP_ACCESS_TOKEN);
  return [...out].map(([waba, token]) => ({ waba, token }));
}

async function graph(env: Env, token: string, path: string, body?: unknown) {
  try {
    const r = await fetch(`https://graph.facebook.com/${env.GRAPH_API_VERSION}/${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
    const j = (await r.json().catch(() => ({}))) as any;
    return r.ok ? { ok: true as const, data: j } : { ok: false as const, error: String(j?.error?.message ?? `HTTP ${r.status}`).slice(0, 300) };
  } catch (e) { return { ok: false as const, error: (e as Error).message.slice(0, 300) }; }
}

export async function setupApi(req: Request, env: Env, user: User, path: string[]): Promise<Response | null> {
  if (path[0] !== "setup") return null;
  if (user.role !== "admin") return json({ error: "admin only" }, 403);
  const db = env.DB, M = req.method, sub = path[1], main = !(env as any).WORKSPACE;

  if (!sub && M === "GET") {
    const nums = await Promise.all((await numbers(env)).map(async (n) => ({ id: n.id, label: n.label, waba_id: n.waba_id ?? null, has_token: !!(await tokenFor(env, n.id)) })));
    const one = (sql: string) => db.prepare(sql).first<any>();
    return json({
      live: env.SEND_MODE === "live", main, secret_set: !!env.META_APP_SECRET, verify_token: main ? env.WEBHOOK_VERIFY_TOKEN || null : null, numbers: nums, wabas: (await wabaTokens(env)).map((w) => w.waba),
      health: Object.fromEntries((await db.prepare("SELECT key, at, detail FROM wa_health").all<any>()).results.map((r) => [r.key, r])),
      templates: (await one("SELECT COUNT(*) AS n FROM templates WHERE status IS NULL OR status NOT IN ('REJECTED','PAUSED','DISABLED')")).n,
      last_in: (await one("SELECT MAX(created_at) AS at FROM messages WHERE direction = 'in'")).at, last_out: (await one("SELECT MAX(created_at) AS at FROM messages WHERE direction = 'out' AND status IN ('sent','delivered','read') AND wa_message_id NOT LIKE 'sim.%'")).at,
      failed: (await db.prepare(`SELECT error, COUNT(*) AS n, MAX(created_at) AS at FROM messages WHERE direction = 'out' AND status = 'failed' AND created_at >= datetime('now','-7 days') GROUP BY error ORDER BY n DESC LIMIT 5`).all()).results,
    });
  }

  // Asks Meta about every number. Only reads, so it is free and works in test mode too.
  if (sub === "check" && M === "POST") {
    const out = await Promise.all((await numbers(env)).map(async (n) => {
      const token = await tokenFor(env, n.id);
      if (!token) return { id: n.id, label: n.label, ok: false, problems: ["No access token for this number"] };
      const [info, dbg] = await Promise.all([graph(env, token, `${encodeURIComponent(n.id)}?fields=display_phone_number,verified_name,quality_rating,status,name_status,health_status`),
        graph(env, token, `debug_token?input_token=${encodeURIComponent(token)}`)]);
      if (!info.ok) return { id: n.id, label: n.label, ok: false, problems: [`Meta: ${info.error}`] };
      const d = info.data, problems: string[] = [], warnings: string[] = [];
      if (d.status && d.status !== "CONNECTED") problems.push(`Number status is ${String(d.status).toLowerCase()}. Register it below with its two-step PIN.`);
      if (["RED", "YELLOW"].includes(d.quality_rating)) warnings.push(`Quality rating is ${d.quality_rating === "RED" ? "low" : "medium"}: customers are blocking or reporting messages.`);
      if (["DECLINED", "EXPIRED"].includes(d.name_status)) warnings.push(`Display name was ${d.name_status.toLowerCase()} by Meta.`);
      for (const e of d.health_status?.entities ?? []) {
        for (const x of e.errors ?? []) problems.push(`${x.error_description ?? "Problem"}${x.possible_solution ? ` ${x.possible_solution}` : ""}`.slice(0, 400));
        for (const x of e.additional_info ?? []) warnings.push(String(x).slice(0, 400));
      }
      const exp = dbg.ok ? Number(dbg.data?.data?.expires_at || 0) * 1000 : 0;
      if (exp) warnings.push(`The access token stops working on ${new Date(exp).toISOString().slice(0, 10)}. Create a permanent System User token in Meta.`);
      return { id: n.id, label: n.label, ok: !problems.length && d.health_status?.can_send_message !== "BLOCKED", phone: d.display_phone_number ?? null, name: d.verified_name ?? null, status: d.status ?? null, quality: d.quality_rating ?? null,
        can_send: d.health_status?.can_send_message ?? null, problems, warnings };
    }));
    const wabas = await Promise.all((await wabaTokens(env)).map(async ({ waba, token }) => {
      const r = await graph(env, token, `${encodeURIComponent(waba)}/subscribed_apps`);
      return r.ok ? { waba, subscribed: Array.isArray(r.data?.data) && r.data.data.length > 0 } : { waba, subscribed: null, error: r.error };
    }));
    return json({ numbers: out, wabas });
  }

  const b = M === "POST" ? (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>) : {};
  if (sub === "subscribe" && M === "POST") {
    const w = (await wabaTokens(env)).find((x) => x.waba === String(b.waba));
    if (!w) return json({ error: "Unknown business account" }, 404);
    const r = await graph(env, w.token, `${encodeURIComponent(w.waba)}/subscribed_apps`, {});
    return r.ok ? json({ ok: true }) : json({ error: r.error }, 502);
  }
  if (sub === "register" && M === "POST") {
    const n = (await numbers(env)).find((x) => x.id === String(b.id)), pin = String(b.pin ?? ""), token = n && (await tokenFor(env, n.id));
    if (!n || !token) return json({ error: "Unknown number or no access token" }, 404);
    if (!/^\d{6}$/.test(pin)) return json({ error: "The PIN has 6 digits" }, 400);
    const r = await graph(env, token, `${encodeURIComponent(n.id)}/register`, { messaging_product: "whatsapp", pin });
    return r.ok ? json({ ok: true }) : json({ error: r.error }, 502);
  }
  return json({ error: "not_found" }, 404);
}
