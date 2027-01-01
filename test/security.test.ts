import { afterEach, describe, expect, it, vi } from "vitest";
import { SqliteD1 } from "../src/db";
import { adminApi } from "../src/admin";
import { currentUser, login, startSession } from "../src/auth";
import { hashPassword } from "../src/crypto";
import { upsertContact } from "../src/connectors";
import { isInternalIp, safeFetch } from "../src/net";
import { finish } from "../src/signup";
import { totp } from "../src/totp";
import { handleWebhook } from "../src/webhook";
import { signMeta } from "../src/crypto";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { als, backupAll, initWorkspaces, workspaceEnv } from "../src/workspaces";

const ctx = { waitUntil: (p: Promise<unknown>) => void p.catch(() => {}) } as any;
const mk = async () => {
  const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
  const env = { DB, ALLOWED_PHONE_NUMBER_IDS: "111111", ALLOWED_WABA_IDS: "", GRAPH_API_VERSION: "v23.0", STAGES: "new,lost", META_APP_SECRET: "k", SEND_MODE: "simulate" } as any;
  DB.db.prepare("INSERT INTO admin_users (email, password_hash, role) VALUES ('boss@x.co', ?, 'admin')").run(await hashPassword("boss-password-1"));
  initWorkspaces(env);
  return env;
};
const api = async (env: any, user: any, method: string, path: string, body?: unknown) => {
  const r = await als.run(env, () => adminApi(new Request(`http://x/api/${path}`, { method, body: body ? JSON.stringify(body) : undefined }), env, user, path.split("/"), ctx));
  return { status: r.status, body: (await r.json()) as any, cookies: r.headers.getSetCookie() };
};
const boss = { id: 1, email: "boss@x.co", role: "admin" };
afterEach(() => vi.restoreAllMocks());

describe("workspace isolation", () => {
  it("does not trust a matching email from another workspace", async () => {
    const main = await mk();
    await api(main, boss, "POST", "workspaces", { name: "Branch" });
    const ws = (await workspaceEnv("branch")) as any;
    // The creator shares the password record, so switching back just works.
    expect((await api(ws, { id: 1, email: "boss@x.co", role: "admin" }, "POST", "workspaces/main/switch")).status).toBe(200);
    // A workspace admin re-creates that email with a password of their own.
    ws.DB.db.prepare("UPDATE admin_users SET password_hash = ? WHERE id = 1").run(await hashPassword("other-password-1"));
    const fake = { id: 1, email: "boss@x.co", role: "admin" };
    const sw = await api(ws, fake, "POST", "workspaces/main/switch");
    expect([sw.status, sw.body.error, sw.cookies.length]).toEqual([401, "password_required", 0]);
    expect((await api(ws, fake, "POST", "workspaces/main/switch", { password: "other-password-1" })).status).toBe(403);
    expect((await api(ws, fake, "POST", "workspaces", { name: "Evil" })).status).toBe(403);
    expect((await api(ws, fake, "POST", "workspaces/main/switch", { password: "boss-password-1" })).status).toBe(200);
  });
  it("asks for the target's two-factor code", async () => {
    const main = await mk(), secret = "JBSWY3DPEHPK3PXP";
    await api(main, boss, "POST", "workspaces", { name: "Branch" });
    main.DB.db.prepare("UPDATE admin_users SET totp_enabled = 1, totp_secret = ?").run(secret);
    const ws = await workspaceEnv("branch");
    expect((await api(ws, boss, "POST", "workspaces/main/switch")).body.error).toBe("code_required");
    expect((await api(ws, boss, "POST", "workspaces/main/switch", { code: totp(secret) })).status).toBe(200);
  });
  it("keeps one workspace from claiming or receiving another's number", async () => {
    const main = await mk();
    await api(main, boss, "POST", "workspaces", { name: "Branch" });
    const ws = (await workspaceEnv("branch")) as any;
    expect((await api(ws, boss, "POST", "numbers", { phone_number_id: "111111" })).status).toBe(409);
    expect((await api(ws, boss, "PATCH", "numbers/111111", { active: true })).status).toBe(409);
    ws.DB.db.exec("INSERT INTO wa_numbers (phone_number_id) VALUES ('111111')"); // claimed before this check existed
    const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "111111" }, messages: [{ id: "m1", from: "971500000001", timestamp: "1700000000", type: "text", text: { body: "hi" } }] } }] }] });
    const r = await handleWebhook(new Request("http://x/webhook", { method: "POST", body: raw, headers: { "x-hub-signature-256": await signMeta(raw, "k") } }), main, ctx);
    expect(r.status).toBe(200);
    const n = (e: any) => e.DB.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE direction = 'in'").get().n;
    expect([n(main), n(ws)]).toEqual([1, 0]);
  });
});

it("keeps the newest daily database copies", async () => {
  await mk();
  const dir = mkdtempSync(join(tmpdir(), "bk-"));
  for (let i = 1; i <= 8; i++) writeFileSync(join(dir, `crm.2020-01-0${i}.sqlite`), "");
  await backupAll(dir);
  const files = readdirSync(dir).sort();
  expect([files.length, files[0], files[6].startsWith("crm.20")]).toEqual([7, "crm.2020-01-03.sqlite", true]);
});

describe("accounts", () => {
  it("slows down password guessing per account and address", async () => {
    const env = await mk();
    const t = (password: string, ip: string) => login(new Request("http://x", { method: "POST", headers: { "x-client-ip": ip }, body: JSON.stringify({ email: "boss@x.co", password }) }), env).then((r) => r.status);
    for (let i = 0; i < 10; i++) expect(await t("nope", "1.1.1.1")).toBe(401);
    expect(await t("boss-password-1", "1.1.1.1")).toBe(429);
    expect(await t("boss-password-1", "2.2.2.2")).toBe(200);
  });
  it("stops temporary logins from creating lasting access", async () => {
    const env = await mk();
    env.DB.db.exec("INSERT INTO admin_users (email, password_hash, role, expires_at) VALUES ('temp-1@temp.login', 'x', 'admin', datetime('now', '+1 hour'))");
    const cookie = (await startSession(env, 2)).split(";")[0], temp = (await currentUser(new Request("http://x", { headers: { cookie } }), env))!;
    expect(temp.temp).toBe(1);
    for (const p of ["users", "api-keys", "temp-logins", "workspaces", "connectors"]) expect((await api(env, temp, "POST", p, {})).status).toBe(403);
    expect((await api(env, temp, "GET", "users")).status).not.toBe(403);
  });
  it("drops an unproven sign-up password when the email's owner signs in", async () => {
    const env = await mk(), old = await hashPassword("squatter-pass-1");
    env.DB.db.prepare("INSERT INTO admin_users (email, password_hash, role, disabled, pending) VALUES ('v@x.co', ?, 'reviewer', 1, 1)").run(old);
    await finish(env, "google", { subject: "s", email: "v@x.co", verified: true });
    expect(env.DB.db.prepare("SELECT password_hash AS h FROM admin_users WHERE email = 'v@x.co'").get().h).not.toBe(old);
  });
  it("keeps the push signing key out of the settings API", async () => {
    const env = await mk();
    env.DB.db.exec("INSERT INTO settings (key, value) VALUES ('vapid', 'secret'), ('biz_name', 'Shop')");
    const { body } = await api(env, { id: 9, email: "a@x", role: "reviewer" }, "GET", "settings");
    expect([body.vapid, body.biz_name]).toEqual([undefined, "Shop"]);
  });
});

describe("outside input", () => {
  it("public forms fill blanks but never overwrite a contact", async () => {
    const env = await mk();
    await upsertContact(env, { phone: "971500000001", name: "Real" }, "t");
    await upsertContact(env, { phone: "971500000001", name: "Fake", email: "f@x.co" }, "form:x", undefined, true);
    expect({ ...env.DB.db.prepare("SELECT name, email FROM contacts").get() }).toEqual({ name: "Real", email: "f@x.co" });
  });
  it("outgoing requests can't reach the private network, also through a redirect", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.17.0.1", "192.168.1.1", "169.254.169.254", "::1", "::ffff:10.0.0.1", "::ffff:a00:1", "fd00::1"]) expect(isInternalIp(ip), ip).toBe(true);
    for (const ip of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) expect(isInternalIp(ip), ip).toBe(false);
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 302, headers: { location: "http://172.17.0.1/" } }));
    await expect(safeFetch("http://[::1]/")).rejects.toThrow("private");
    expect(spy).not.toHaveBeenCalled();
    await expect(safeFetch("https://8.8.8.8/")).rejects.toThrow("private");
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
