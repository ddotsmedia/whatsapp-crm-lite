// Self sign-up (email + password) and social sign-in (Google, Facebook, Apple, Microsoft) via standard OAuth 2.0 / OpenID Connect.
// Every new account is created disabled + pending, with the lowest role ("reviewer"/agent). An admin approves it in Settings.
// A provider is only offered when its client ID and secret are set in .env.
import { Env, json } from "./env.js";
import { hashPassword, randomToken } from "./crypto.js";
import { startSession } from "./auth.js";
import { has2fa, newChallenge } from "./totp.js";

type Identity = { subject: string; email: string; verified: boolean };
interface Provider { label: string; ready: (e: Env) => boolean; auth: string; token: string; scope: string; extra?: Record<string, string>; profile: (tok: any, e: Env) => Promise<Identity> }

const s = (e: Env, k: string) => (typeof e[k] === "string" ? (e[k] as string).trim() : "");
const claims = (jwt: string) => JSON.parse(Buffer.from(String(jwt).split(".")[1] ?? "", "base64url").toString() || "{}");
const b64u = (b: ArrayBuffer | string) => Buffer.from(typeof b === "string" ? b : new Uint8Array(b)).toString("base64url");
const fbVer = (e: Env) => s(e, "GRAPH_API_VERSION") || "v21.0";
const oidc = (verified: (c: any) => boolean) => async (tok: any): Promise<Identity> => {
  // The id_token comes straight from the provider's token endpoint over TLS (code flow), so its claims are trusted as-is.
  const c = claims(tok.id_token);
  return { subject: String(c.sub ?? ""), email: String(c.email ?? "").toLowerCase(), verified: verified(c) };
};

export const PROVIDERS: Record<string, Provider> = {
  google: {
    label: "Google", ready: (e) => !!(s(e, "GOOGLE_CLIENT_ID") && s(e, "GOOGLE_CLIENT_SECRET")),
    auth: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token", scope: "openid email profile",
    profile: oidc((c) => c.email_verified === true),
  },
  facebook: {
    label: "Facebook", ready: (e) => !!(s(e, "FACEBOOK_CLIENT_ID") && s(e, "FACEBOOK_CLIENT_SECRET")),
    auth: "https://www.facebook.com/{v}/dialog/oauth", token: "https://graph.facebook.com/{v}/oauth/access_token", scope: "email",
    async profile(tok, e) {
      const r = await fetch(`https://graph.facebook.com/${fbVer(e)}/me?fields=id,email&access_token=${encodeURIComponent(tok.access_token)}`);
      const p = (await r.json()) as any; // Facebook only returns confirmed email addresses.
      return { subject: String(p.id ?? ""), email: String(p.email ?? "").toLowerCase(), verified: !!p.email };
    },
  },
  apple: {
    label: "Apple", ready: (e) => !!(s(e, "APPLE_CLIENT_ID") && (s(e, "APPLE_CLIENT_SECRET") || (s(e, "APPLE_TEAM_ID") && s(e, "APPLE_KEY_ID") && s(e, "APPLE_PRIVATE_KEY")))),
    auth: "https://appleid.apple.com/auth/authorize", token: "https://appleid.apple.com/auth/token", scope: "name email", extra: { response_mode: "form_post" },
    profile: oidc((c) => c.email_verified === true || c.email_verified === "true"),
  },
  microsoft: {
    label: "Microsoft", ready: (e) => !!(s(e, "MICROSOFT_CLIENT_ID") && s(e, "MICROSOFT_CLIENT_SECRET")),
    auth: "https://login.microsoftonline.com/{t}/oauth2/v2.0/authorize", token: "https://login.microsoftonline.com/{t}/oauth2/v2.0/token", scope: "openid email profile",
    profile: oidc(() => false), // Microsoft doesn't guarantee the email is verified: never links to an existing account by email.
  },
};

const url = (p: string, e: Env) => p.replace("{v}", fbVer(e)).replace("{t}", s(e, "MICROSOFT_TENANT") || "common");
const clientId = (n: string, e: Env) => s(e, `${n.toUpperCase()}_CLIENT_ID`);

/** Apple's client secret is a short-lived ES256 JWT signed with the .p8 key (or a pre-made one in APPLE_CLIENT_SECRET). */
async function clientSecret(n: string, e: Env): Promise<string> {
  if (n !== "apple" || s(e, "APPLE_CLIENT_SECRET")) return s(e, `${n.toUpperCase()}_CLIENT_SECRET`);
  const pem = s(e, "APPLE_PRIVATE_KEY").replace(/\\n/g, "\n").replace(/-----[^-]+-----|\s/g, "");
  const key = await crypto.subtle.importKey("pkcs8", Buffer.from(pem, "base64"), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64u(JSON.stringify({ alg: "ES256", kid: s(e, "APPLE_KEY_ID") }))}.${b64u(JSON.stringify({ iss: s(e, "APPLE_TEAM_ID"), iat: now, exp: now + 300, aud: "https://appleid.apple.com", sub: clientId(n, e) }))}`;
  return `${body}.${b64u(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(body)))}`;
}

export const signupEnabled = (e: Env) => s(e, "SIGNUP_ENABLED") !== "0";
export const allProviders = (e: Env) => Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, enabled: p.ready(e) }));
export const enabledProviders = (e: Env) => Object.entries(PROVIDERS).filter(([, p]) => p.ready(e)).map(([id, p]) => ({ id, label: p.label }));

/** POST /api/signup — always answers the same way for new and existing emails (no account enumeration). */
export async function signup(req: Request, env: Env): Promise<Response> {
  if (!signupEnabled(env)) return json({ error: "signup_disabled" }, 403);
  const { email, password } = (await req.json().catch(() => ({}))) as any;
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || email.length > 200) return json({ error: "Enter a valid email address" }, 400);
  if (typeof password !== "string" || password.length < 12 || password.length > 200) return json({ error: "Password must be at least 12 characters" }, 400);
  if ((await env.DB.prepare("SELECT COUNT(*) AS n FROM admin_users WHERE pending = 1").first<{ n: number }>())!.n >= 500) return json({ error: "Sign-up is busy. Please try again later." }, 429);
  await env.DB.prepare("INSERT INTO admin_users (email, password_hash, role, disabled, pending) VALUES (?, ?, 'reviewer', 1, 1) ON CONFLICT(email) DO NOTHING")
    .bind(email.trim().toLowerCase(), await hashPassword(password)).run();
  return json({ ok: true, pending: true });
}

const STATE = "wcl_oauth";
const base = (req: Request, env: Env) => (s(env, "OAUTH_REDIRECT_BASE") || new URL(req.url).origin).replace(/\/$/, "");
const back = (q: string, cookie?: string) => new Response(null, { status: 302, headers: [["location", `/admin/${q}`], ["cache-control", "no-store"],
  ["set-cookie", `${STATE}=; HttpOnly; Secure; SameSite=None; Path=/auth; Max-Age=0`], ...(cookie ? [["set-cookie", cookie]] as [string, string][] : [])] });

/** GET /auth/:provider — redirects to the provider. GET|POST /auth/:provider/callback — finishes sign-in. */
export async function oauth(req: Request, env: Env, name: string, isCallback: boolean): Promise<Response> {
  const p = PROVIDERS[name];
  if (!p || !p.ready(env)) return json({ error: "not_found" }, 404);
  const redirect = `${base(req, env)}/auth/${name}/callback`;
  if (!isCallback) {
    const state = randomToken();
    const q = new URLSearchParams({ client_id: clientId(name, env), redirect_uri: redirect, response_type: "code", scope: p.scope, state, ...p.extra });
    // SameSite=None so the cookie also comes back on Apple's cross-site form POST.
    return new Response(null, { status: 302, headers: { location: `${url(p.auth, env)}?${q}`, "cache-control": "no-store",
      "set-cookie": `${STATE}=${state}; HttpOnly; Secure; SameSite=None; Path=/auth; Max-Age=600` } });
  }
  const params = req.method === "POST" ? new URLSearchParams(await req.text()) : new URL(req.url).searchParams;
  const want = new RegExp(`(?:^|;\\s*)${STATE}=([a-f0-9]{64})`).exec(req.headers.get("cookie") ?? "")?.[1];
  if (!want || params.get("state") !== want) return back("?signin=error&reason=state");
  const code = params.get("code");
  if (!code) return back("?signin=error&reason=cancelled");
  let id: Identity;
  try {
    const r = await fetch(url(p.token, env), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id: clientId(name, env), client_secret: await clientSecret(name, env) }) });
    const tok = await r.json();
    if (!r.ok) throw new Error(JSON.stringify(tok).slice(0, 200));
    id = await p.profile(tok, env);
  } catch (e: any) {
    console.error(`oauth ${name}:`, e.message);
    return back("?signin=error&reason=provider");
  }
  if (!id.subject) return back("?signin=error&reason=provider");
  return finish(env, name, id);
}

/** Maps a provider identity to a user: linked identity → that user; verified email of an existing user → link; else a new pending account. */
export async function finish(env: Env, provider: string, id: Identity): Promise<Response> {
  const db = env.DB;
  type U = { id: number; disabled: number; pending: number };
  let u = await db.prepare("SELECT u.id, u.disabled, u.pending FROM oauth_identities o JOIN admin_users u ON u.id = o.user_id WHERE o.provider = ? AND o.subject = ?").bind(provider, id.subject).first<U>();
  if (!u) {
    if (!id.email) return back("?signin=error&reason=no_email");
    const existing = await db.prepare("SELECT id, disabled, pending FROM admin_users WHERE email = ?").bind(id.email).first<U>();
    if (existing && !id.verified) return back("?signin=error&reason=email_in_use");
    if (!existing && !signupEnabled(env)) return back("?signin=error&reason=signup_disabled");
    // Whoever typed this email at sign-up never proved they own it, so their password must not survive the owner signing in.
    if (existing?.pending) await db.prepare("UPDATE admin_users SET password_hash = ? WHERE id = ? AND pending = 1").bind(`oauth$${randomToken()}`, existing.id).run();
    u = existing ?? await db.prepare("INSERT INTO admin_users (email, password_hash, role, disabled, pending) VALUES (?, ?, 'reviewer', 1, 1) RETURNING id, disabled, pending")
      .bind(id.email, `oauth$${randomToken()}`).first<U>();
    await db.prepare("INSERT OR IGNORE INTO oauth_identities (provider, subject, user_id) VALUES (?, ?, ?)").bind(provider, id.subject, u!.id).run();
  }
  if (u!.pending) return back("?signup=pending");
  if (u!.disabled) return back("?signin=error&reason=disabled");
  if (await has2fa(env, u!.id)) return back(`#2fa=${await newChallenge(env, u!.id)}`);
  return back("", await startSession(env, u!.id));
}
