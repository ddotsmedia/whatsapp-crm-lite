import { describe, expect, it, vi } from "vitest";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";
import { respondApi, exportContact, eraseContact, resumeWorkflows, telegramWebhook, syncContact, agentReply } from "../src/respond";
import { sendToContact } from "../src/send";

function mkEnv(extra: Record<string, string> = {}) {
  const DB = new SqliteD1(":memory:");
  DB.migrate("migrations");
  DB.db.exec("INSERT INTO admin_users (email, password_hash, role) VALUES ('a@x', 'x', 'admin'), ('b@x', 'x', 'reviewer')");
  return { DB, WEBHOOK_VERIFY_TOKEN: "v", META_APP_SECRET: "s", ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "", GRAPH_API_VERSION: "v21.0", STAGES: "new,qualified,customer,lost", ...extra } as any;
}
const admin = { id: 1, email: "a@x", role: "admin" as const };
const call = async (env: any, method: string, path: string, body?: unknown) => {
  const r = await respondApi(new Request("http://x/api/" + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env, admin, path.split("?")[0].split("/"), { waitUntil() {} });
  return { status: r!.status, body: (await r!.json()) as any };
};
const inbound = (env: any, from: string, text: string, extra: object = {}) => persist(env, { entry: [{ id: "W", changes: [{ field: "messages", value: {
  metadata: { phone_number_id: "P1" }, contacts: [{ wa_id: from, profile: { name: "Sam" } }],
  messages: [{ id: "m" + Math.random(), from, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text }, ...extra }] } }] }] });
const cid = async (env: any, phone: string) => (await env.DB.prepare("SELECT id FROM contacts WHERE phone = ?").bind(phone).first()).id;

describe("respond.io features", () => {
  it("records Click-to-WhatsApp ad referrals and reports them", async () => {
    const env = mkEnv();
    await inbound(env, "971500000001", "Hi from ad", { referral: { source_type: "ad", source_id: "AD1", headline: "Winter sale", ctwa_clid: "clid" } });
    await inbound(env, "971500000002", "Hello");
    const r = await call(env, "GET", "ads");
    expect(r.body.ads[0]).toMatchObject({ ad_id: "AD1", headline: "Winter sale", leads: 1 });
    expect(r.body.sources.map((s: any) => s.source).sort()).toEqual(["ctwa_ad", "organic"]);
  });

  it("routes to teams by keyword and closes with a category", async () => {
    const env = mkEnv();
    await call(env, "POST", "teams", { name: "Sales", kind: "sales", keywords: "price,buy", members: [2] });
    await call(env, "POST", "teams", { name: "Support", is_default: true, members: [1] });
    await inbound(env, "971500000003", "What is the price?");
    await inbound(env, "971500000004", "My order is broken");
    const a = await env.DB.prepare("SELECT c.assigned_to, t.name FROM contacts c JOIN teams t ON t.id = c.team_id WHERE phone = '971500000003'").first();
    const b = await env.DB.prepare("SELECT c.assigned_to, t.name FROM contacts c JOIN teams t ON t.id = c.team_id WHERE phone = '971500000004'").first();
    expect(a).toMatchObject({ name: "Sales", assigned_to: 2 });
    expect(b).toMatchObject({ name: "Support", assigned_to: 1 });
    const id = await cid(env, "971500000003");
    await call(env, "POST", `contacts/${id}/close`, { category: "Sale won", note: "paid" });
    expect(await env.DB.prepare("SELECT closed, close_category FROM contacts WHERE id = ?").bind(id).first()).toEqual({ closed: 1, close_category: "Sale won" });
  });

  it("exports and erases a contact (GDPR)", async () => {
    const env = mkEnv();
    await inbound(env, "971500000005", "personal data");
    const id = await cid(env, "971500000005");
    const ex = await exportContact(env, id);
    expect((ex!.messages as any[]).length).toBe(1);
    expect(await eraseContact(env, id, "a@x")).toBe(true);
    const c = await env.DB.prepare("SELECT name, phone, wa_user_id FROM contacts WHERE id = ?").bind(id).first();
    expect(c).toEqual({ name: null, phone: null, wa_user_id: `erased-${id}` });
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE contact_id = ?").bind(id).first()).n).toBe(0);
  });

  it("runs event workflows with branch, tag, wait and skipped http", async () => {
    const env = mkEnv();
    const steps = [{ type: "branch", if: { field: "body", op: "contains", value: "vip" }, goto: 3 }, { type: "tag", name: "normal" }, { type: "stop" },
      { type: "tag", name: "vip" }, { type: "send", text: "Hi {{name}}" }, { type: "wait", minutes: 1 }, { type: "http", url: "https://example.com/hook" }, { type: "set_field", field: "stage", value: "qualified" }];
    const w = await call(env, "POST", "workflows", { name: "VIP", trigger: "message.received", steps });
    expect(w.status).toBe(200);
    await inbound(env, "971500000006", "I am a VIP");
    const id = await cid(env, "971500000006");
    let run = await env.DB.prepare("SELECT * FROM workflow_runs WHERE contact_id = ?").bind(id).first();
    expect(run.status).toBe("waiting");
    const tags = await env.DB.prepare("SELECT t.name FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE contact_id = ?").bind(id).all();
    expect(tags.results.map((t: any) => t.name)).toEqual(["vip"]);
    expect((await env.DB.prepare("SELECT body, status FROM messages WHERE contact_id = ? AND direction = 'out'").bind(id).first())).toEqual({ body: "Hi Sam", status: "simulated" });
    await env.DB.prepare("UPDATE workflow_runs SET resume_at = '2000-01-01' WHERE id = ?").bind(run.id).run();
    expect(await resumeWorkflows(env)).toBe(1);
    run = await env.DB.prepare("SELECT * FROM workflow_runs WHERE id = ?").bind(run.id).first();
    expect(run.status).toBe("done");
    expect(run.log_json).toContain("WORKFLOW_HTTP_ENABLED is off");
    expect((await env.DB.prepare("SELECT stage FROM contacts WHERE id = ?").bind(id).first()).stage).toBe("qualified");
  });

  it("keeps AI composer and agent off by default", async () => {
    const env = mkEnv();
    expect((await call(env, "POST", "ai/compose", { action: "grammar", text: "helo" })).status).toBe(501);
    await inbound(env, "971500000007", "hi");
    expect(await agentReply(env, await cid(env, "971500000007"), "hi")).toBe(false);
    const f = await call(env, "GET", "features");
    expect(f.body).toMatchObject({ ai: false, ai_agent: false, telegram: false, sheets: false, hubspot: false });
  });

  it("logs dry-run sync when Sheets/HubSpot are off and never calls out", async () => {
    const env = mkEnv();
    const spy = vi.spyOn(globalThis, "fetch");
    await inbound(env, "971500000008", "hi");
    expect(await syncContact(env, "hubspot", await cid(env, "971500000008"))).toBe("dry_run");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("accepts Telegram messages only when enabled, and simulates replies", async () => {
    const off = await telegramWebhook(new Request("http://x/telegram/webhook", { method: "POST", body: "{}" }), mkEnv());
    expect(off.res.status).toBe(404);
    const env = mkEnv({ TELEGRAM_ENABLED: "1", TELEGRAM_WEBHOOK_SECRET: "sec" });
    const upd = { message: { message_id: 5, date: 1765600000, chat: { id: 42, type: "private" }, from: { first_name: "Tia" }, text: "hello" } };
    const bad = await telegramWebhook(new Request("http://x", { method: "POST", body: JSON.stringify(upd) }), env);
    expect(bad.res.status).toBe(403);
    const ok = await telegramWebhook(new Request("http://x", { method: "POST", headers: { "x-telegram-bot-api-secret-token": "sec" }, body: JSON.stringify(upd) }), env);
    expect(ok.contactId).toBeTruthy();
    const r = await sendToContact(env, ok.contactId!, { text: "hi Tia" }, { label: "t" });
    expect(r).toMatchObject({ ok: true, status: "simulated" });
  });
});
