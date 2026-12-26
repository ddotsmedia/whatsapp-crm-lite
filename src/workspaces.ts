import { AsyncLocalStorage } from "node:async_hooks";
import { dirname, join } from "node:path";
import { SqliteD1 } from "./db.js";
import { Env, json } from "./env.js";
import { User, startSession } from "./auth.js";
import { has2fa } from "./totp.js";

/**
 * Multiple workspaces: every workspace gets its own SQLite database, so contacts, chats, users, settings and
 * numbers are fully separate. The main database is the "main" workspace and holds the registry.
 * A request picks its workspace from the wcl_ws cookie (admin panel) or a /w/<slug>/ URL prefix (public links,
 * API v1, forms). WhatsApp webhooks are offered to every workspace; each keeps only messages for its own numbers.
 * Config numbers (ALLOWED_PHONE_NUMBER_IDS) belong to the main workspace; other workspaces add theirs on the Numbers page.
 */
export const als = new AsyncLocalStorage<Env>();
let base: Env | null = null;
const open = new Map<string, Env>();
const SLUG = /^[a-z0-9][a-z0-9-]{1,30}$/;
export const WS_COOKIE = "wcl_ws";

export function initWorkspaces(b: Env) { base = b; open.clear(); }
const dbPath = (slug: string) => {
  const p = (base as any)?.DB?.path ?? process.env.DATABASE_PATH ?? "";
  return !p || p === ":memory:" ? ":memory:" : join(dirname(p), `ws-${slug}.sqlite`);
};

/** The Env of a workspace (opened and migrated on first use). Null for unknown/archived slugs. */
export async function workspaceEnv(slug: string): Promise<Env | null> {
  if (!base || !SLUG.test(slug)) return null;
  if (open.has(slug)) return open.get(slug)!;
  const row = await base.DB.prepare("SELECT slug FROM workspaces WHERE slug = ? AND active = 1").bind(slug).first();
  if (!row) return null;
  const db = new SqliteD1(dbPath(slug));
  db.migrate(join(process.cwd(), "migrations"));
  const e = { ...base, DB: db, db, ALLOWED_PHONE_NUMBER_IDS: "", NUMBER_LABELS: "", JOB_INTAKE_NUMBERS: "", WORKSPACE: slug } as any;
  if ((base as any).ALLOWED_WABA_IDS) e.ALLOWED_WABA_IDS = ""; // app-managed numbers carry their own WABA ids
  open.set(slug, e);
  return e;
}

/** Every active workspace except main. */
export async function otherEnvs(): Promise<Env[]> {
  if (!base) return [];
  const rows = (await base.DB.prepare("SELECT slug FROM workspaces WHERE active = 1").all<any>()).results;
  return (await Promise.all(rows.map((r: any) => workspaceEnv(r.slug)))).filter(Boolean) as Env[];
}

/** Runs fn once per workspace (main first), each inside its own workspace context. */
export async function forEachWorkspace<T>(fn: (e: Env) => Promise<T> | T) {
  if (!base) return;
  for (const e of [base, ...(await otherEnvs())]) await als.run(e, () => fn(e));
}

/** An Env that resolves to the current request's workspace. Injected into the Nest controllers. */
export function envProxy(b: Env): Env {
  const cur = () => (als.getStore() ?? b) as any;
  return new Proxy(b as any, {
    get: (_t, k) => cur()[k], set: (_t, k, v) => ((cur()[k] = v), true), has: (_t, k) => k in cur(),
    ownKeys: () => Reflect.ownKeys(cur()), getOwnPropertyDescriptor: (_t, k) => Object.getOwnPropertyDescriptor(cur(), k),
  });
}

export const currentSlug = () => ((als.getStore() as any)?.WORKSPACE as string | undefined) ?? "";
export const wsCookie = (slug: string) => `${WS_COOKIE}=${slug}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${slug ? 31536000 : 0}`;
export const cookieSlug = (cookie: string | undefined) => new RegExp(`(?:^|;\\s*)${WS_COOKIE}=([a-z0-9-]+)`).exec(cookie ?? "")?.[1] ?? "";

const memberRole = async (e: Env, email: string) => (await e.DB.prepare("SELECT id, role FROM admin_users WHERE email = ?").bind(email).first<any>()) ?? null;

/** /api/workspaces: list mine, create (main-workspace admins), rename, archive, switch. */
export async function workspacesApi(req: Request, env: Env, user: User, path: string[]): Promise<Response | null> {
  if (path[0] !== "workspaces") return null;
  if (!base) return json({ error: "Workspaces are not available in this mode" }, 501);
  const M = req.method, slug = path[1] ?? "", here = currentSlug();
  const b = (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
  const owner = !!(await base.DB.prepare("SELECT 1 FROM admin_users WHERE email = ? AND role = 'admin'").bind(user.email).first());
  if (M === "GET" && !slug) {
    const rows = (await base.DB.prepare("SELECT slug, name, active, created_at FROM workspaces ORDER BY name").all<any>()).results;
    const out = [{ slug: "", name: "Main", active: 1, role: (await memberRole(base, user.email))?.role ?? null }];
    for (const r of rows) {
      const e = r.active ? await workspaceEnv(r.slug) : null, m = e ? await memberRole(e, user.email) : null;
      if (m || owner) out.push({ ...r, role: m?.role ?? null });
    }
    return json({ current: here, can_create: owner, items: out.filter((w) => w.role || owner) });
  }
  if (M === "POST" && path[2] === "switch") {
    const target = slug === "main" ? base : await workspaceEnv(slug);
    if (!target) return json({ error: "Workspace not found" }, 404);
    const m = await memberRole(target, user.email);
    if (!m) return json({ error: "You are not a member of that workspace. Ask its admin to add your email on its Settings › Team page." }, 403);
    if ((await has2fa(target, m.id)) && !(await has2fa(env, user.id))) return json({ error: "Your account in that workspace uses two-factor login. Turn it on here too (Account & access) before switching." }, 403);
    const headers = new Headers({ "content-type": "application/json" });
    headers.append("set-cookie", await als.run(target, () => startSession(target, m.id)));
    headers.append("set-cookie", wsCookie(slug === "main" ? "" : slug));
    return new Response(JSON.stringify({ ok: true }), { headers });
  }
  if (!owner) return json({ error: "Only admins of the main workspace can manage workspaces" }, 403);
  if (M === "POST" && !slug) {
    const name = String(b.name ?? "").trim().slice(0, 80);
    const s = String(b.slug ?? name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 31);
    if (!name || !SLUG.test(s) || s === "main") return json({ error: "Give a name; the short name must be 2-31 letters, digits or dashes" }, 400);
    if (await base.DB.prepare("SELECT 1 FROM workspaces WHERE slug = ?").bind(s).first()) return json({ error: "That short name is taken" }, 409);
    await base.DB.prepare("INSERT INTO workspaces (slug, name, created_by) VALUES (?, ?, ?)").bind(s, name, user.email).run();
    const e = (await workspaceEnv(s))!;
    const me = await base.DB.prepare("SELECT email, password_hash FROM admin_users WHERE email = ?").bind(user.email).first<any>();
    await e.DB.prepare("INSERT INTO admin_users (email, password_hash, role) VALUES (?, ?, 'admin')").bind(me.email, me.password_hash).run();
    return json({ ok: true, slug: s }, 201);
  }
  if (M === "PATCH" && slug) {
    await base.DB.prepare("UPDATE workspaces SET name = COALESCE(?, name), active = COALESCE(?, active) WHERE slug = ?")
      .bind(b.name ? String(b.name).slice(0, 80) : null, b.active == null ? null : b.active ? 1 : 0, slug).run();
    open.delete(slug);
    return json({ ok: true });
  }
  if (M === "DELETE" && slug) { // archive: data is kept on disk, the workspace stops loading
    await base.DB.prepare("UPDATE workspaces SET active = 0 WHERE slug = ?").bind(slug).run(); open.delete(slug);
    return json({ ok: true, archived: true });
  }
  return json({ error: "not_found" }, 404);
}
