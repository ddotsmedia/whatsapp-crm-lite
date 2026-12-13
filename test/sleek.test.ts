import { describe, expect, it } from "vitest";
import { SqliteD1 } from "../src/db";
import { sleekApi, webchat, leadForm, runDateRules, cxInsights } from "../src/sleek";
import { sendToContact } from "../src/send";

function mkEnv(extra: Record<string, string> = {}) {
  const DB = new SqliteD1(":memory:");
  DB.migrate("migrations");
  DB.db.exec("INSERT INTO admin_users (email, password_hash, role) VALUES ('a@x', 'x', 'admin')");
  DB.db.exec("INSERT INTO templates (name, body, category) VALUES ('bday', 'Happy birthday {{1}}', 'marketing'), ('back', 'Hi {{1}}, {{2}} is back', 'utility')");
  return { DB, WEBHOOK_VERIFY_TOKEN: "v", META_APP_SECRET: "s", ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "", GRAPH_API_VERSION: "v21.0", STAGES: "new,customer", ...extra } as any;
}
const admin = { id: 1, email: "a@x", role: "admin" as const };
const ctx = { waitUntil() {} } as any;
const call = async (env: any, method: string, path: string, body?: unknown) => {
  const r = await sleekApi(new Request("http://x/api/" + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env, admin, path.split("?")[0].split("/"), ctx);
  return { status: r!.status, body: (await r!.json()) as any };
};
const contact = (env: any, phone: string, extra = "") => env.DB.db.prepare(`INSERT INTO contacts (phone_number_id, wa_user_id, phone, name${extra ? ", custom_json, opted_in" : ""}) VALUES ('P1', ?, ?, 'Ann'${extra ? ", ?, 1" : ""}) RETURNING id`).get(...[phone, phone, ...(extra ? [extra] : [])]).id as number;
const chat = (env: any, action: string, body?: unknown, qs = "") => webchat(new Request(`http://x/chat/${action}${qs}`, body ? { method: "POST", body: JSON.stringify(body) } : {}), env, action, ctx);

describe("SleekFlow features", () => {
  it("tickets: create, prioritise, solve", async () => {
    const env = mkEnv(), cid = contact(env, "971500000001");
    expect((await call(env, "POST", "tickets", { subject: "x" })).status).toBe(400);
    const t = (await call(env, "POST", "tickets", { contact_id: cid, subject: "Late order", priority: "high" })).body;
    const u = (await call(env, "PATCH", `tickets/${t.id}`, { status: "solved" })).body;
    expect(u.status).toBe("solved"); expect(u.solved_at).toBeTruthy();
    expect((await call(env, "GET", "tickets?status=open")).body).toHaveLength(0);
  });

  it("coupons: one code per contact, redeem once", async () => {
    const env = mkEnv(), cid = contact(env, "971500000002");
    const k = (await call(env, "POST", "coupon-campaigns", { name: "Eid", discount: "10% off", prefix: "eid" })).body;
    const a = (await call(env, "POST", `coupon-campaigns/${k.id}/issue`, { contact_id: cid })).body, b = (await call(env, "POST", `coupon-campaigns/${k.id}/issue`, { contact_id: cid })).body;
    expect(a.code).toMatch(/^EID-/); expect(b.code).toBe(a.code);
    expect((await call(env, "POST", "coupons/redeem", { code: a.code.toLowerCase() })).status).toBe(200);
    expect((await call(env, "POST", "coupons/redeem", { code: a.code })).status).toBe(409);
  });

  it("live chat is off by default; visitor and agent messages round-trip", async () => {
    expect((await chat(mkEnv(), "start", {})).res.status).toBe(404);
    const env = mkEnv({ WEBCHAT_ENABLED: "1" });
    const { token } = (await (await chat(env, "start", { name: "Vis" })).res.json()) as any;
    expect((await chat(env, "send", { token: "f".repeat(48), text: "hi" })).res.status).toBe(401);
    const sent = await chat(env, "send", { token, text: "Do you ship?" });
    expect(sent.contactId).toBeTruthy();
    expect((await sendToContact(env, sent.contactId!, { text: "Yes!" }, { label: "t" })).status).toBe("delivered");
    const items = ((await (await chat(env, "poll", undefined, `?token=${token}`)).res.json()) as any).items;
    expect(items.map((m: any) => m.body)).toEqual(["Do you ship?", "Yes!"]);
  });

  it("lead form saves a tagged contact and ignores bots", async () => {
    const env = mkEnv();
    env.DB.db.exec("INSERT INTO tags (name) VALUES ('web')");
    const f = (await call(env, "POST", "lead-forms", { title: "Get a quote", tag_id: 1 })).body;
    expect((await leadForm(new Request(`http://x/f/${f.slug}`), env, f.slug, ctx)).status).toBe(200);
    const post = (body: string) => leadForm(new Request(`http://x/f/${f.slug}`, { method: "POST", body }), env, f.slug, ctx);
    await post("name=Bot&phone=971500000009&website=spam");
    await post("name=Bo&phone=%2B971500000003&opt_in=1");
    const c = env.DB.db.prepare("SELECT c.*, (SELECT COUNT(*) FROM contact_tags WHERE contact_id = c.id) AS tags FROM contacts c").all();
    expect(c).toHaveLength(1); expect(c[0].phone).toBe("971500000003"); expect(c[0].opted_in).toBe(1); expect(c[0].tags).toBe(1);
  });

  it("birthday rule sends once a year; restock notifies the waitlist", async () => {
    const env = mkEnv(), md = new Date().toISOString().slice(5, 10);
    const cid = contact(env, "971500000004", JSON.stringify({ Birthday: `1990-${md}` }));
    env.DB.db.prepare("UPDATE contacts SET last_inbound_at = ? WHERE id = ?").run(new Date().toISOString(), cid);
    await call(env, "POST", "lifecycle-rules", { kind: "date", field: "Birthday", template_id: 1 });
    await runDateRules(env, ctx); env.DB.db.exec("UPDATE lifecycle_rules SET last_run = NULL"); await runDateRules(env, ctx);
    expect(env.DB.db.prepare("SELECT body FROM messages WHERE direction = 'out'").all().map((m: any) => m.body)).toEqual(["Happy birthday Ann"]);
    env.DB.db.exec("INSERT INTO products (name, price, stock) VALUES ('Mug', 5, 0)");
    await call(env, "POST", "lifecycle-rules", { kind: "restock", template_id: 2 });
    await call(env, "POST", "restock/1/subscribe", { contact_id: cid });
    expect((await call(env, "PATCH", "restock/1", { stock: 3 })).body.notified).toBe(1);
    expect((await call(env, "PATCH", "restock/1", { stock: 5 })).body.notified).toBe(0);
  });

  it("CX insights and campaign ROI", async () => {
    const env = mkEnv(), cid = contact(env, "971500000005");
    for (const [i, b] of ["Delivery is late, worst service", "Thanks, great price"].entries())
      env.DB.db.prepare("INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, sent_at) VALUES (?, 'P1', ?, 'in', 'text', ?, datetime('now'))").run(cid, `m${i}`, b);
    const cx = await cxInsights(env, 30);
    expect(cx).toMatchObject({ messages: 2, positive: 1, negative: 1 }); expect(cx.topics.delivery).toBe(1); expect(cx.negative_contacts[0].id).toBe(cid);
    env.DB.db.exec("INSERT INTO broadcasts (name, template_id, created_by, created_at) VALUES ('Sale', 1, 'a', datetime('now', '-1 day'))");
    env.DB.db.prepare("INSERT INTO broadcast_recipients (broadcast_id, contact_id, status) VALUES (1, ?, 'read')").run(cid);
    env.DB.db.prepare("INSERT INTO orders (contact_id, items_json, total) VALUES (?, '[]', 40)").run(cid);
    expect((await call(env, "GET", "campaign-roi")).body[0]).toMatchObject({ recipients: 1, buyers: 1, revenue: 40, conversion: 100 });
  });
});
