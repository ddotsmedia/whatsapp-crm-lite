import { Env, json } from "./env.js";
import { challengeUser, checkCode, codeError, has2fa } from "./totp.js";
import { randomToken, sha256, verifyPassword } from "./crypto.js";
import { failed, guessKey, passed, tooMany } from "./limiter.js";

export interface User { id: number; email: string; role: "reviewer" | "admin"; /** 1 for a temporary login */ temp?: number }
const COOKIE = "wcl_session";
const TTL_HOURS = 12;

export async function login(req: Request, env: Env): Promise<Response> {
  const { email, password, code, challenge } = (await req.json().catch(() => ({}))) as any;
  if (typeof challenge === "string") { // second step after social sign-in
    const id = await challengeUser(env, challenge);
    if (!id) return json({ error: "challenge_expired" }, 401);
    const r = await checkCode(env, id, code);
    if (r !== "ok") return codeError(r);
    await env.DB.prepare("DELETE FROM login_challenges WHERE user_id = ?").bind(id).run();
    return json({ ok: true }, 200, { "set-cookie": await startSession(env, id) });
  }
  if (typeof email !== "string" || typeof password !== "string") return json({ error: "bad_request" }, 400);
  const key = guessKey(req, `${(env as any).WORKSPACE ?? ""}:${email.trim().toLowerCase()}`);
  if (tooMany(key)) return json({ error: "too_many_attempts" }, 429);
  const u = await env.DB.prepare("SELECT id, password_hash, disabled, pending FROM admin_users WHERE email = ? AND (disabled = 0 OR pending = 1)")
    .bind(email.trim().toLowerCase()).first<{ id: number; password_hash: string; disabled: number; pending: number }>();
  // Always run a hash so response time doesn't reveal whether the email exists.
  const ok = await verifyPassword(password, u?.password_hash ?? "pbkdf2$100000$00$00");
  if (!u || !ok) { failed(key); return json({ error: "invalid_login" }, 401); }
  passed(key);
  if (u.pending) return json({ error: "pending_approval" }, 403);
  if (await has2fa(env, u.id)) {
    if (!code) return json({ error: "code_required" }, 401);
    const r = await checkCode(env, u.id, code);
    if (r !== "ok") return codeError(r);
  }
  return json({ ok: true }, 200, { "set-cookie": await startSession(env, u.id) });
}

/** Creates a session row and returns the Set-Cookie header value. */
export async function startSession(env: Env, userId: number): Promise<string> {
  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at < datetime('now')"),
    env.DB.prepare(`INSERT INTO admin_sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+${TTL_HOURS} hours'))`)
      .bind(await sha256(token), userId),
  ]);
  return `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${TTL_HOURS * 3600}`;
}

export async function logout(req: Request, env: Env): Promise<Response> {
  const t = token(req);
  if (t) await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").bind(await sha256(t)).run();
  return json({ ok: true }, 200, { "set-cookie": `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0` });
}

export async function currentUser(req: Request, env: Env): Promise<User | null> {
  const t = token(req);
  if (!t) return null;
  return env.DB.prepare(`SELECT u.id, u.email, u.role, u.expires_at IS NOT NULL AS temp FROM admin_sessions s JOIN admin_users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.disabled = 0 AND (u.expires_at IS NULL OR u.expires_at > datetime('now'))`).bind(await sha256(t)).first<User>();
}

const token = (req: Request) => /(?:^|;\s*)wcl_session=([a-f0-9]{64})/.exec(req.headers.get("cookie") ?? "")?.[1];
