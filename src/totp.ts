import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import QRCode from "qrcode";
import { Env, json } from "./env.js";
import { randomToken, sha256 } from "./crypto.js";
import type { User } from "./auth.js";

/** Two-factor login: RFC 6238 codes from an authenticator app (SHA-1, 6 digits, 30 s), plus one-time recovery codes. */
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP = 30, MAX_FAILS = 10, LOCK_MINUTES = 15;
const newSecret = () => [...randomBytes(32)].map((b) => B32[b & 31]).join("");
function unbase32(s: string) {
  let bits = 0, val = 0; const out: number[] = [];
  for (const ch of s) { val = ((val << 5) | B32.indexOf(ch)) & 0xffff; bits += 5; if (bits >= 8) { bits -= 8; out.push((val >> bits) & 255); } }
  return Buffer.from(out);
}
export function totp(secret: string, step = Math.floor(Date.now() / 1000 / STEP)) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", unbase32(secret)).update(msg).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}
/** The matching time step (one step of clock drift either way), or 0. */
function matchStep(secret: string, code: string) {
  const now = Math.floor(Date.now() / 1000 / STEP);
  for (const s of [now, now - 1, now + 1]) if (timingSafeEqual(Buffer.from(totp(secret, s)), Buffer.from(code))) return s;
  return 0;
}

/** Checks an authenticator or recovery code. Each works once; too many wrong codes lock the check for a while. */
export async function checkCode(env: Env, userId: number, raw: unknown): Promise<"ok" | "wrong" | "locked"> {
  const db = env.DB, code = String(raw ?? "").toLowerCase().replace(/[\s-]/g, "");
  const u = await db.prepare("SELECT totp_secret, totp_recovery, totp_locked_until > datetime('now') AS locked FROM admin_users WHERE id = ?").bind(userId).first<any>();
  if (!u?.totp_secret) return "wrong";
  if (u.locked) return "locked";
  let ok = false;
  if (/^\d{6}$/.test(code)) {
    const step = matchStep(u.totp_secret, code);
    ok = !!step && !!(await db.prepare("UPDATE admin_users SET totp_last_step = ?1 WHERE id = ?2 AND totp_last_step < ?1 RETURNING id").bind(step, userId).first());
  } else if (/^[a-f0-9]{10}$/.test(code)) {
    const left: string[] = JSON.parse(u.totp_recovery), h = await sha256(code);
    ok = left.includes(h) && !!(await db.prepare("UPDATE admin_users SET totp_recovery = ? WHERE id = ? AND totp_recovery = ? RETURNING id").bind(JSON.stringify(left.filter((x) => x !== h)), userId, u.totp_recovery).first());
  }
  await db.prepare(ok ? "UPDATE admin_users SET totp_fails = 0, totp_locked_until = NULL WHERE id = ?1"
    : `UPDATE admin_users SET totp_locked_until = CASE WHEN totp_fails + 1 >= ${MAX_FAILS} THEN datetime('now', '+${LOCK_MINUTES} minutes') END, totp_fails = CASE WHEN totp_fails + 1 >= ${MAX_FAILS} THEN 0 ELSE totp_fails + 1 END WHERE id = ?1`).bind(userId).run();
  return ok ? "ok" : "wrong";
}

export const codeError = (r: "wrong" | "locked") => r === "locked" ? json({ error: "too_many_codes" }, 429) : json({ error: "code_invalid" }, 401);

export const has2fa = async (env: Env, userId: number) => !!(await env.DB.prepare("SELECT 1 FROM admin_users WHERE id = ? AND totp_enabled = 1").bind(userId).first());

/** After social sign-in: a short-lived token that proves the first step, exchanged for a session with a code. */
export async function newChallenge(env: Env, userId: number) {
  const t = randomToken();
  await env.DB.batch([env.DB.prepare("DELETE FROM login_challenges WHERE expires_at < datetime('now')"),
    env.DB.prepare("INSERT INTO login_challenges (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+10 minutes'))").bind(await sha256(t), userId)]);
  return t;
}
export async function challengeUser(env: Env, token: string) {
  return (await env.DB.prepare(`SELECT u.id FROM login_challenges c JOIN admin_users u ON u.id = c.user_id
    WHERE c.token_hash = ? AND c.expires_at > datetime('now') AND u.disabled = 0`).bind(await sha256(token)).first<{ id: number }>())?.id ?? null;
}
export const clearResetSql = "UPDATE admin_users SET totp_enabled = 0, totp_secret = NULL, totp_recovery = '[]', totp_last_step = 0, totp_fails = 0, totp_locked_until = NULL WHERE id = ?";

/** /api/account/2fa: GET status, POST setup, POST enable {code}, POST disable {code}. */
export async function twoFactorApi(req: Request, env: Env, user: User, action: string | undefined, sessionHash: string): Promise<Response> {
  const db = env.DB, M = req.method;
  const u = await db.prepare("SELECT totp_enabled, totp_secret, totp_recovery, expires_at FROM admin_users WHERE id = ?").bind(user.id).first<any>();
  if (M === "GET") return json({ enabled: !!u.totp_enabled, recovery_left: JSON.parse(u.totp_recovery).length });
  if (M !== "POST") return json({ error: "not_found" }, 404);
  const b = (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
  const audit = (a: string) => db.prepare("INSERT INTO activity (contact_id, user_email, action, detail) VALUES (NULL, ?, ?, '{}')").bind(user.email, a);
  if (action === "setup") {
    if (u.totp_enabled) return json({ error: "Two-factor login is already on" }, 400);
    if (u.expires_at) return json({ error: "Temporary logins can't use two-factor login" }, 400);
    const secret = newSecret();
    await db.prepare("UPDATE admin_users SET totp_secret = ?, totp_last_step = 0 WHERE id = ? AND totp_enabled = 0").bind(secret, user.id).run();
    const uri = `otpauth://totp/${encodeURIComponent(`Ddotscrm:${user.email}`)}?secret=${secret}&issuer=Ddotscrm`;
    return json({ secret, qr: await QRCode.toDataURL(uri, { margin: 1, width: 200 }) });
  }
  if (action === "enable") {
    if (u.totp_enabled || !u.totp_secret) return json({ error: "Start the setup first" }, 400);
    const r = await checkCode(env, user.id, b.code);
    if (r !== "ok") return json({ error: r === "locked" ? "Too many wrong codes. Try again in 15 minutes." : "That code is wrong. Check your phone's clock and try the newest code." }, 400);
    const codes = Array.from({ length: 8 }, () => randomBytes(5).toString("hex"));
    await db.batch([db.prepare("UPDATE admin_users SET totp_enabled = 1, totp_recovery = ? WHERE id = ?").bind(JSON.stringify(await Promise.all(codes.map(sha256))), user.id),
      db.prepare("DELETE FROM admin_sessions WHERE user_id = ? AND token_hash <> ?").bind(user.id, sessionHash), audit("2fa.enabled")]);
    return json({ ok: true, recovery_codes: codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`) });
  }
  if (action === "disable") {
    if (!u.totp_enabled) return json({ error: "Two-factor login is off" }, 400);
    const r = await checkCode(env, user.id, b.code);
    if (r !== "ok") return json({ error: r === "locked" ? "Too many wrong codes. Try again in 15 minutes." : "Enter a current code from your app, or a recovery code" }, 400);
    await db.batch([db.prepare(clearResetSql).bind(user.id), audit("2fa.disabled")]);
    return json({ ok: true });
  }
  return json({ error: "not_found" }, 404);
}
