import { Env, json } from "./env.js";
import { User, startSession } from "./auth.js";
import { twoFactorApi } from "./totp.js";
import { hashPassword, randomToken, sha256, verifyPassword } from "./crypto.js";
import { currentSlug, wsCookie } from "./workspaces.js";

/**
 * My account: change your own password. Temporary logins (admins): a throwaway user with a role and an expiry,
 * signed in once through a one-time link; it stops working at expiry or when revoked. Creation, use and revocation
 * are written to the audit log.
 */
const audit = (env: Env, email: string, action: string, detail: unknown) =>
  env.DB.prepare("INSERT INTO activity (contact_id, user_email, action, detail) VALUES (NULL, ?, ?, ?)").bind(email, action, JSON.stringify(detail)).run();
const sessionToken = (req: Request) => /(?:^|;\s*)wcl_session=([a-f0-9]{64})/.exec(req.headers.get("cookie") ?? "")?.[1] ?? "";

export async function accountApi(req: Request, env: Env, user: User, path: string[]): Promise<Response | null> {
  const db = env.DB, M = req.method, [res, idStr] = path, id = Number(idStr);
  if (res === "account" && idStr === "password" && M === "POST") {
    const b = (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
    const row = await db.prepare("SELECT password_hash FROM admin_users WHERE id = ?").bind(user.id).first<{ password_hash: string }>();
    if (!row || !(await verifyPassword(String(b.current ?? ""), row.password_hash))) return json({ error: "Current password is wrong" }, 400);
    if (typeof b.password !== "string" || b.password.length < 12) return json({ error: "New password must be 12+ characters" }, 400);
    await db.batch([db.prepare("UPDATE admin_users SET password_hash = ? WHERE id = ?").bind(await hashPassword(b.password), user.id),
      db.prepare("DELETE FROM admin_sessions WHERE user_id = ? AND token_hash <> ?").bind(user.id, await sha256(sessionToken(req)))]); // sign out other devices
    await audit(env, user.email, "password.changed", {});
    return json({ ok: true });
  }
  if (res === "account" && idStr === "2fa") return twoFactorApi(req, env, user, path[2], await sha256(sessionToken(req)));
  if (res !== "temp-logins") return null;
  if (user.role !== "admin") return json({ error: "admin only" }, 403);
  if (M === "GET") return json((await db.prepare(`SELECT t.id, t.label, u.email, u.role, t.expires_at, t.created_by, t.created_at, t.used_at, t.used_ip, t.revoked_at,
    CASE WHEN t.revoked_at IS NOT NULL THEN 'revoked' WHEN t.expires_at <= datetime('now') THEN 'expired' WHEN t.used_at IS NOT NULL THEN 'in use' ELSE 'unused' END AS status
    FROM temp_logins t JOIN admin_users u ON u.id = t.user_id ORDER BY t.id DESC LIMIT 100`).all()).results);
  if (M === "POST") {
    const b = (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
    const hours = Math.min(168, Math.max(1, Math.round(Number(b.hours) || 24))), role = b.role === "admin" ? "admin" : "reviewer";
    const label = b.label ? String(b.label).slice(0, 80) : null, tag = randomToken().slice(0, 8), token = randomToken();
    const exp = (await db.prepare("SELECT datetime('now', ?) AS t").bind(`+${hours} hours`).first<{ t: string }>())!.t;
    const u = await db.prepare("INSERT INTO admin_users (email, password_hash, role, expires_at, created_by) VALUES (?, ?, ?, ?, ?) RETURNING id")
      .bind(`temp-${tag}@temp.login`, await hashPassword(randomToken()), role, exp, user.email).first<{ id: number }>();
    const t = await db.prepare("INSERT INTO temp_logins (user_id, label, token_hash, expires_at, created_by) VALUES (?, ?, ?, ?, ?) RETURNING id")
      .bind(u!.id, label, await sha256(token), exp, user.email).first<{ id: number }>();
    await audit(env, user.email, "temp_login.created", { id: t!.id, role, hours, label });
    const ws = currentSlug(), origin = new URL(req.url).origin;
    return json({ ok: true, id: t!.id, expires_at: exp, url: `${origin}${ws ? `/w/${ws}` : ""}/auth/temp/${token}` }, 201);
  }
  if (M === "DELETE" && id) {
    const t = await db.prepare("SELECT user_id FROM temp_logins WHERE id = ?").bind(id).first<{ user_id: number }>();
    if (!t) return json({ error: "not_found" }, 404);
    await db.batch([db.prepare("UPDATE temp_logins SET revoked_at = COALESCE(revoked_at, datetime('now')) WHERE id = ?").bind(id),
      db.prepare("UPDATE admin_users SET disabled = 1 WHERE id = ?").bind(t.user_id), db.prepare("DELETE FROM admin_sessions WHERE user_id = ?").bind(t.user_id)]);
    await audit(env, user.email, "temp_login.revoked", { id });
    return json({ ok: true });
  }
  return json({ error: "not_found" }, 404);
}

/** GET /auth/temp/:token — one-time sign-in for a temporary login. */
export async function tempLogin(req: Request, env: Env, token: string): Promise<Response> {
  const db = env.DB, bad = () => new Response("This temporary login link is invalid, already used, expired or revoked.", { status: 410, headers: { "content-type": "text/plain; charset=utf-8" } });
  if (!/^[a-f0-9]{64}$/.test(token)) return bad();
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim().slice(0, 60) || null;
  const t = await db.prepare(`UPDATE temp_logins SET used_at = datetime('now'), used_ip = ? WHERE token_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > datetime('now') RETURNING id, user_id`)
    .bind(ip, await sha256(token)).first<{ id: number; user_id: number }>();
  if (!t) return bad();
  const u = await db.prepare("SELECT email FROM admin_users WHERE id = ? AND disabled = 0").bind(t.user_id).first<{ email: string }>();
  if (!u) return bad();
  await audit(env, u.email, "temp_login.used", { id: t.id, ip });
  const headers = new Headers({ location: "/admin/" });
  headers.append("set-cookie", await startSession(env, t.user_id));
  if (currentSlug()) headers.append("set-cookie", wsCookie(currentSlug()));
  return new Response(null, { status: 302, headers });
}
