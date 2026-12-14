import { describe, expect, it } from "vitest";
import { SqliteD1 } from "../src/db";
import { accountApi, tempLogin } from "../src/account";
import { currentUser, startSession } from "../src/auth";
import { hashPassword } from "../src/crypto";

describe("account & temporary logins", () => {
  it("changes my password with the current one, and runs a one-time, expiring, revocable temp login", async () => {
    const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
    const env = { DB } as any;
    DB.db.prepare("INSERT INTO admin_users (email, password_hash, role) VALUES ('a@x', ?, 'admin')").run(await hashPassword("old-password-123"));
    const admin = { id: 1, email: "a@x", role: "admin" } as any;
    const call = async (m: string, p: string, b?: unknown) => { const r = await accountApi(new Request(`https://crm.test/api/${p}`, { method: m, body: b ? JSON.stringify(b) : undefined }), env, admin, p.split("/")); return { status: r!.status, body: (await r!.json()) as any }; };
    expect((await call("POST", "account/password", { current: "wrong", password: "new-password-456" })).status).toBe(400);
    expect((await call("POST", "account/password", { current: "old-password-123", password: "new-password-456" })).body.ok).toBe(true);

    const t = (await call("POST", "temp-logins", { role: "reviewer", hours: 4, label: "Contractor" })).body;
    expect(t.url).toMatch(/^https:\/\/crm\.test\/auth\/temp\/[a-f0-9]{64}$/);
    const token = t.url.split("/").pop();
    const r = await tempLogin(new Request(t.url), env, token);
    expect(r.status).toBe(302);
    const cookie = r.headers.getSetCookie()[0].split(";")[0];
    const me = await currentUser(new Request("https://crm.test/", { headers: { cookie } }), env);
    expect(me).toMatchObject({ role: "reviewer" });
    expect((await tempLogin(new Request(t.url), env, token)).status).toBe(410); // one-time
    expect((await call("GET", "temp-logins")).body[0]).toMatchObject({ label: "Contractor", created_by: "a@x", status: "in use" });
    await call("DELETE", `temp-logins/${t.id}`);
    expect(await currentUser(new Request("https://crm.test/", { headers: { cookie } }), env)).toBeNull();
    // expiry also ends access
    const t2 = (await call("POST", "temp-logins", { hours: 1 })).body;
    const c2 = (await tempLogin(new Request(t2.url), env, t2.url.split("/").pop())).headers.getSetCookie()[0].split(";")[0];
    DB.db.exec("UPDATE admin_users SET expires_at = datetime('now', '-1 minute') WHERE email LIKE 'temp-%'");
    expect(await currentUser(new Request("https://crm.test/", { headers: { cookie: c2 } }), env)).toBeNull();
    expect(DB.db.prepare("SELECT action FROM activity ORDER BY id").all().map((x: any) => x.action)).toEqual(["password.changed", "temp_login.created", "temp_login.used", "temp_login.revoked", "temp_login.created", "temp_login.used"]);
  });
});
