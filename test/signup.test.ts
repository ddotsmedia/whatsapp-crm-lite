import { describe, expect, it, vi } from "vitest";
import { SqliteD1 } from "../src/db";
import { login } from "../src/auth";
import { enabledProviders, finish, oauth, signup } from "../src/signup";
import { adminApi } from "../src/admin";

function mkEnv(extra: Record<string, string> = {}) {
  const DB = new SqliteD1(":memory:");
  DB.migrate("migrations");
  DB.db.exec("INSERT INTO admin_users (email, password_hash, role) VALUES ('boss@x.com', 'x', 'admin')");
  return { DB, GRAPH_API_VERSION: "v21.0", STAGES: "new", ...extra } as any;
}
const post = (path: string, body: unknown) => new Request("https://crm.test/api/" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const user = (env: any, email: string) => env.DB.prepare("SELECT * FROM admin_users WHERE email = ?").bind(email).first();

describe("sign-up and social sign-in", () => {
  it("email sign-up creates a pending agent that can't sign in until approved", async () => {
    const env = mkEnv();
    expect((await signup(post("signup", { email: "a@b.com", password: "short" }), env)).status).toBe(400);
    expect((await signup(post("signup", { email: "New@B.com", password: "long-enough-pass" }), env)).status).toBe(200);
    expect(await user(env, "new@b.com")).toMatchObject({ role: "reviewer", disabled: 1, pending: 1 });
    // Same answer for an existing email, and the existing account is untouched.
    expect((await signup(post("signup", { email: "boss@x.com", password: "long-enough-pass" }), env)).status).toBe(200);
    expect(await user(env, "boss@x.com")).toMatchObject({ role: "admin", password_hash: "x" });
    const r = await login(post("login", { email: "new@b.com", password: "long-enough-pass" }), env);
    expect(r.status).toBe(403); expect(await r.json()).toEqual({ error: "pending_approval" });
    expect((await login(post("login", { email: "new@b.com", password: "wrong-password!" }), env)).status).toBe(401);
    const id = (await user(env, "new@b.com")).id;
    await adminApi(new Request("https://crm.test/api/users/" + id, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ disabled: false }) }), env, { id: 1, email: "boss@x.com", role: "admin" }, ["users", String(id)], { waitUntil() {} } as any);
    expect(await user(env, "new@b.com")).toMatchObject({ disabled: 0, pending: 0, role: "reviewer" });
    expect((await login(post("login", { email: "new@b.com", password: "long-enough-pass" }), env)).status).toBe(200);
  });

  it("SIGNUP_ENABLED=0 blocks sign-up", async () => {
    expect((await signup(post("signup", { email: "a@b.com", password: "long-enough-pass" }), mkEnv({ SIGNUP_ENABLED: "0" }))).status).toBe(403);
  });

  it("providers are off until client ID and secret are set", async () => {
    expect(enabledProviders(mkEnv())).toEqual([]);
    expect(enabledProviders(mkEnv({ GOOGLE_CLIENT_ID: "id" }))).toEqual([]);
    const env = mkEnv({ GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gs", MICROSOFT_CLIENT_ID: "m", MICROSOFT_CLIENT_SECRET: "s" });
    expect(enabledProviders(env).map((p) => p.id)).toEqual(["google", "microsoft"]);
    expect((await oauth(new Request("https://crm.test/auth/facebook"), env, "facebook", false)).status).toBe(404);
    const r = await oauth(new Request("https://crm.test/auth/google"), env, "google", false);
    const loc = new URL(r.headers.get("location")!);
    expect(loc.origin + loc.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(loc.searchParams.get("redirect_uri")).toBe("https://crm.test/auth/google/callback");
    expect(r.headers.get("set-cookie")).toContain(`wcl_oauth=${loc.searchParams.get("state")}`);
  });

  it("callback rejects a missing or wrong state and exchanges the code on a match", async () => {
    const env = mkEnv({ GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gs" });
    const st = "a".repeat(64);
    const cb = (q: string, cookie = `wcl_oauth=${st}`) => oauth(new Request("https://crm.test/auth/google/callback?" + q, { headers: { cookie } }), env, "google", true);
    expect((await cb(`code=c&state=${"b".repeat(64)}`)).headers.get("location")).toBe("/admin/?signin=error&reason=state");
    const idt = "x." + Buffer.from(JSON.stringify({ sub: "g1", email: "Pat@Gmail.com", email_verified: true })).toString("base64url") + ".y";
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ id_token: idt, access_token: "t" })));
    const r = await cb(`code=c&state=${st}`);
    expect(String(f.mock.calls[0][1]!.body)).toContain("client_secret=gs");
    f.mockRestore();
    expect(r.headers.get("location")).toBe("/admin/?signup=pending");
    expect(await user(env, "pat@gmail.com")).toMatchObject({ pending: 1, disabled: 1, role: "reviewer" });
  });

  it("links verified emails to existing users, refuses unverified ones", async () => {
    const env = mkEnv();
    const ok = await finish(env, "google", { subject: "g", email: "boss@x.com", verified: true });
    expect(ok.headers.get("location")).toBe("/admin/");
    expect(ok.headers.getSetCookie().some((c) => c.startsWith("wcl_session="))).toBe(true);
    const bad = await finish(env, "microsoft", { subject: "m", email: "boss@x.com", verified: false });
    expect(bad.headers.get("location")).toBe("/admin/?signin=error&reason=email_in_use");
    expect(bad.headers.getSetCookie().some((c) => c.startsWith("wcl_session="))).toBe(false);
    // Returning via the linked identity works even if the provider email changed.
    expect((await finish(env, "google", { subject: "g", email: "other@x.com", verified: false })).headers.get("location")).toBe("/admin/");
  });
});
