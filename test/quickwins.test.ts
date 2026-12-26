import { afterEach, describe, expect, it, vi } from "vitest";
import { SqliteD1 } from "../src/db";
import { accountApi } from "../src/account";
import { adminApi } from "../src/admin";
import { login, startSession } from "../src/auth";
import { hashPassword } from "../src/crypto";
import { sendToContact } from "../src/send";
import { newChallenge, totp } from "../src/totp";
import { FREE_SERVICE, applyCost, serviceAllowance } from "../src/round7";
import { persist } from "../src/webhook";

const ctx = { waitUntil: (p: any) => p } as any;
async function setup(extra = {}) {
  const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
  const env = { DB, ALLOWED_PHONE_NUMBER_IDS: "PN1", ALLOWED_WABA_IDS: "", STAGES: "new,customer", GRAPH_API_VERSION: "v24.0", WHATSAPP_ACCESS_TOKEN: "t", ...extra } as any;
  const pw = await hashPassword("a-long-password-1");
  DB.db.prepare("INSERT INTO admin_users (email, password_hash, role) VALUES ('ann@x.co', ?1, 'admin'), ('bob.k@x.co', ?1, 'reviewer')").run(pw);
  const now = new Date().toISOString();
  DB.db.prepare("INSERT INTO contacts (phone_number_id, wa_user_id, phone, name, last_inbound_at) VALUES ('PN1', '971500000001', '971500000001', 'Sara', ?), ('PN1', 'AE.abc123', NULL, 'Omar', ?)").run(now, now);
  const ann = { id: 1, email: "ann@x.co", role: "admin" } as any, bob = { id: 2, email: "bob.k@x.co", role: "reviewer" } as any;
  const call = async (u: any, method: string, path: string, body?: unknown) => {
    const r = await adminApi(new Request(`https://crm.test/api/${path}`, { method, body: body ? JSON.stringify(body) : undefined }), env, u, path.split("/"), ctx);
    return { status: r.status, body: (await r.json()) as any };
  };
  return { DB, env, ann, bob, call, one: (sql: string) => DB.db.prepare(sql).get() as any };
}
const event = (messages: any[], contacts: any[] = []) => ({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "PN1" }, messages, contacts } }] }] });
afterEach(() => vi.unstubAllGlobals());

describe("username-only customers", () => {
  it("sends to the user ID when the phone is hidden, asks for the number and saves it when shared", async () => {
    const { env, one, call, ann } = await setup({ SEND_MODE: "live" });
    const sent: any[] = [];
    vi.stubGlobal("fetch", async (_u: string, i: any) => { sent.push(JSON.parse(i.body)); return Response.json({ messages: [{ id: `wamid.${sent.length}` }] }); });
    expect((await sendToContact(env, 1, { text: "hi" }, { label: "t" })).ok).toBe(true);
    expect((await sendToContact(env, 2, { text: "hi" }, { label: "t" })).ok).toBe(true);
    expect((await call(ann, "POST", "contacts/2/messages", { ask_phone: true })).status).toBe(200);
    expect(sent[0]).toMatchObject({ to: "971500000001" }); expect(sent[0].recipient).toBeUndefined();
    expect(sent[1]).toMatchObject({ recipient: "AE.abc123" }); expect(sent[1].to).toBeUndefined();
    expect(sent[2].interactive).toMatchObject({ type: "request_contact_info", action: { name: "request_contact_info" } });
    const share = (id: string, origin: string, wa_id: string) => ({ id, timestamp: "1790000000", type: "contacts", from_user_id: "AE.abc123", contacts: [{ origin, phones: [{ wa_id }] }] });
    await persist(env, event([share("c0", "other", "971599999999")], [{ user_id: "AE.abc123" }]), ctx);
    expect(one("SELECT phone FROM contacts WHERE id = 2").phone).toBeNull(); // someone else's contact card
    await persist(env, event([share("c1", "contact_request", "971500000002")], [{ user_id: "AE.abc123" }]), ctx);
    expect(one("SELECT phone FROM contacts WHERE id = 2").phone).toBe("971500000002");
  });
  it("keeps one contact when the customer's user ID changes", async () => {
    const { env, one } = await setup();
    await persist(env, event([{ id: "s1", type: "system", system: { type: "user_changed_user_id", user_id: "AE.new9", previous_user_id: "AE.abc123" } }]), ctx);
    expect(one("SELECT id FROM contacts WHERE wa_user_id = 'AE.new9'").id).toBe(2);
    await persist(env, event([{ id: "s2", type: "system", from: "971500000001", system: { type: "user_changed_number", user_id: "AE.zz", previous_user_id: "AE.yy", wa_id: "971500000009" } }]), ctx);
    expect(one("SELECT wa_user_id, phone FROM contacts WHERE id = 1")).toMatchObject({ wa_user_id: "AE.zz", phone: "971500000009" });
    expect(one("SELECT COUNT(*) AS n FROM contacts").n).toBe(2);
  });
});

describe("costs", () => {
  it("charges replies only after the free allowance of that number", async () => {
    const { DB, env, one } = await setup();
    const add = DB.db.prepare("INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, status, category, sent_at) VALUES (1, ?, ?, 'out', 'text', 'sent', 'service', datetime('now'))");
    for (let i = 0; i < FREE_SERVICE - 1; i++) add.run("PN1", `m${i}`);
    add.run("PN2", "other");
    const last = async (id: string) => { const r = Number(add.run("PN1", id).lastInsertRowid); await applyCost(env, r, "service", "971500000001", "PN1"); return one(`SELECT cost FROM messages WHERE id = ${r}`).cost; };
    expect(await last("a")).toBe(0);       // number 1,000
    expect(await last("b")).toBe(0.004);   // number 1,001: utility rate
    expect(await serviceAllowance(env)).toMatchObject([{ id: "PN1", used: FREE_SERVICE + 1, free: FREE_SERVICE }]);
    await persist(env, { object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "PN1" }, statuses: [{ id: "b", status: "delivered", pricing: { billable: false, category: "service" } }] } }] }] }, ctx);
    expect(one("SELECT cost FROM messages WHERE wa_message_id = 'b'").cost).toBe(0);
  });
});

describe("two-factor login", () => {
  it("matches the RFC 6238 test vector", () => expect(totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 1)).toBe("287082"));
  it("asks for a code, refuses reuse, accepts recovery codes once, locks, and can be reset by an admin", async () => {
    const { DB, env, ann, bob, call } = await setup();
    const acct = async (p: string, b?: unknown) => { const r = (await accountApi(new Request(`https://crm.test/api/${p}`, { method: "POST", body: JSON.stringify(b ?? {}) }), env, bob, p.split("/")))!; return { status: r.status, body: (await r.json()) as any }; };
    const signin = async (b: object) => { const r = await login(new Request("https://crm.test/api/login", { method: "POST", body: JSON.stringify({ email: "bob.k@x.co", password: "a-long-password-1", ...b }) }), env); return { status: r.status, cookie: r.headers.get("set-cookie"), error: ((await r.json()) as any).error }; };
    await startSession(env, 2);
    const { secret, qr } = (await acct("account/2fa/setup")).body;
    expect(qr).toMatch(/^data:image\/png/);
    expect((await signin({})).status).toBe(200); // not on until confirmed
    expect((await acct("account/2fa/enable", { code: "000000x" })).status).toBe(400);
    const on = await acct("account/2fa/enable", { code: totp(secret) });
    expect(on.body.recovery_codes).toHaveLength(8);
    expect(DB.db.prepare("SELECT COUNT(*) AS n FROM admin_sessions WHERE user_id = 2").get()).toMatchObject({ n: 0 });
    expect(await signin({})).toMatchObject({ status: 401, error: "code_required", cookie: null });
    expect(await signin({ password: "wrong", code: on.body.recovery_codes[0] })).toMatchObject({ error: "invalid_login" });
    expect(await signin({ code: totp(secret) })).toMatchObject({ error: "code_invalid" }); // already used to enable
    DB.db.exec("UPDATE admin_users SET totp_last_step = 0");
    expect((await signin({ code: totp(secret) })).cookie).toContain("wcl_session=");
    expect((await signin({ code: on.body.recovery_codes[0] })).status).toBe(200);
    expect((await signin({ code: on.body.recovery_codes[0] })).status).toBe(401);
    const challenge = await newChallenge(env, 2); // after social sign-in
    expect((await signin({ challenge, password: undefined })).status).toBe(401);
    expect((await signin({ challenge, code: on.body.recovery_codes[1] })).status).toBe(200);
    expect((await signin({ challenge, code: on.body.recovery_codes[2] })).error).toBe("challenge_expired");
    for (let i = 0; i < 10; i++) await signin({ code: "zzz" });
    expect(await signin({ code: on.body.recovery_codes[3] })).toMatchObject({ status: 429 });
    expect((await call(bob, "PATCH", "users/2", { reset_2fa: true })).status).toBe(403);
    await call(ann, "PATCH", "users/2", { reset_2fa: true });
    expect((await signin({})).status).toBe(200);
  });
});

describe("macros, mentions, required details, my work", () => {
  it("runs a macro in order, blocks closing until details are filled in, and lists my work", async () => {
    const { env, ann, bob, call, one, DB } = await setup();
    expect((await call(bob, "POST", "macros", { name: "x", actions: [{ type: "close" }] })).status).toBe(403);
    expect((await call(ann, "POST", "macros", { name: "x", actions: [{ type: "tag", value: "" }] })).status).toBe(400);
    const { id } = (await call(ann, "POST", "macros", { name: "Wrap up", actions: [{ type: "send_text", value: "Thanks {{name}}" }, { type: "tag", value: "done" }, { type: "assign", value: "me" }, { type: "note", value: "ask @ann please, not x@bob.k" }, { type: "close", value: "Resolved" }] })).body;
    await call(ann, "PUT", "required-fields", { chat: ["email", "assigned_to", "close_category", "bogus"], deal: ["value"] });
    expect((await call(ann, "GET", "required-fields")).body.chat).toEqual(["email", "assigned_to", "close_category"]);

    const blocked = await call(bob, "POST", `macros/${id}/run`, { contact_ids: [1] });
    expect(blocked).toMatchObject({ status: 422, body: { error: "Fill in before closing: Email" } });
    expect(one("SELECT COUNT(*) AS n FROM messages").n).toBe(0); // nothing was sent
    expect((await call(bob, "PATCH", "contacts/1", { closed: true })).body.error).toContain("Closing category");
    expect((await call(bob, "POST", "contacts/bulk", { ids: [1], action: "close" })).status).toBe(422);
    await call(bob, "PATCH", "contacts/1", { email: "sara@x.co" });
    expect((await call(bob, "POST", `macros/${id}/run`, { contact_ids: [1] })).body).toMatchObject({ ok: true, done: 1 });
    expect(one("SELECT body FROM messages").body).toBe("Thanks Sara");
    expect(one("SELECT closed, close_category, assigned_to FROM contacts WHERE id = 1")).toMatchObject({ closed: 1, close_category: "Resolved", assigned_to: 2 });

    const w = (await call(ann, "GET", "my-work")).body;
    expect(w.mentions).toHaveLength(1); expect(w.mentions[0]).toMatchObject({ by_email: "bob.k@x.co", name: "Sara" });
    await call(bob, "POST", "mentions/read", {}); expect((await call(ann, "GET", "my-work/count")).body.mentions).toBe(1); // only my own
    await call(ann, "POST", "mentions/read", { id: w.mentions[0].id }); expect((await call(ann, "GET", "my-work/count")).body.mentions).toBe(0);
    await call(ann, "POST", "contacts/2/notes", { body: "@bob.k, @bob.k see this." });
    DB.db.exec("UPDATE contacts SET assigned_to = 2 WHERE id = 2; INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, sent_at) VALUES (2, 'PN1', 'in1', 'in', 'text', datetime('now'))");
    await call(ann, "POST", "tasks", { title: "Late", assigned_to: 2, due_at: new Date(Date.now() - 36e5).toISOString() });
    await call(ann, "POST", "tasks", { title: "Next month", assigned_to: 2, due_at: new Date(Date.now() + 30 * 864e5).toISOString() });
    const bw = (await call(bob, "GET", "my-work")).body;
    expect(bw.mentions).toHaveLength(1); expect(bw.chats.map((c: any) => c.contact_id)).toEqual([2]);
    expect(bw.tasks).toMatchObject([{ title: "Late", overdue: 1 }]);

    const p = (await call(ann, "GET", "pipelines")).body[0], won = p.stages.find((s: any) => s.kind === "won");
    const deal = (await call(ann, "POST", "deals", { contact_id: 1, pipeline_id: p.id, title: "D" })).body;
    expect((await call(ann, "PATCH", `deals/${deal.id}`, { stage_id: won.id })).body.error).toContain("Deal value");
    expect((await call(ann, "PATCH", `deals/${deal.id}`, { stage_id: won.id, value: 50 })).body.status).toBe("won");
  });
});
