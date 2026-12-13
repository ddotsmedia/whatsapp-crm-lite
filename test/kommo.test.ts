import { describe, expect, it } from "vitest";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";
import { kommoApi, bookingPage, freeSlots } from "../src/kommo";

function mkEnv() {
  const DB = new SqliteD1(":memory:");
  DB.migrate("migrations");
  DB.db.exec("INSERT INTO admin_users (email, password_hash, role) VALUES ('a@x', 'x', 'admin')");
  DB.db.exec("INSERT INTO contacts (phone_number_id, wa_user_id, phone, name, last_inbound_at) VALUES ('P1', '971500000009', '971500000009', 'Sam', datetime('now'))");
  return { DB, WEBHOOK_VERIFY_TOKEN: "v", META_APP_SECRET: "s", ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "", GRAPH_API_VERSION: "v21.0" } as any;
}
const ctx = { waitUntil() {} } as any;
const admin = { id: 1, email: "a@x", role: "admin" } as any;
const call = async (env: any, method: string, path: string, body?: unknown) => {
  const res = await kommoApi(new Request(`http://x/api/${path}`, { method, body: body ? JSON.stringify(body) : undefined }), env, admin, path.split("?")[0].split("/"), ctx);
  return (await res!.json()) as any;
};

describe("Kommo-style sales", () => {
  it("moves a deal through stages, runs stage automations and closes it as lost with a reason", async () => {
    const env = mkEnv();
    const [p] = await call(env, "GET", "pipelines");
    const qualified = p.stages.find((s: any) => s.name === "Qualified"), lost = p.stages.find((s: any) => s.kind === "lost");
    await call(env, "POST", "stage-actions", { stage_id: qualified.id, action: "task", value: "Send proposal" });
    await call(env, "POST", "stage-actions", { stage_id: qualified.id, action: "send_text", value: "Thanks! Proposal for {{title}} coming." });
    await call(env, "POST", "stage-actions", { stage_id: qualified.id, action: "tag", value: "qualified" });
    const deal = await call(env, "POST", "deals", { contact_id: 1, title: "Website", value: 1000 });
    expect(deal.status).toBe("open");
    await call(env, "PATCH", `deals/${deal.id}`, { stage_id: qualified.id });
    expect(env.DB.db.prepare("SELECT title FROM tasks").get().title).toBe("Send proposal");
    expect(env.DB.db.prepare("SELECT body FROM messages WHERE direction = 'out'").get().body).toContain("Website");
    expect(env.DB.db.prepare("SELECT COUNT(*) AS n FROM contact_tags").get().n).toBe(1);
    let r = await call(env, "GET", "sales-report");
    expect(r.forecast).toBe(300);
    await call(env, "PATCH", `deals/${deal.id}`, { stage_id: lost.id, loss_reason: "Price too high" });
    r = await call(env, "GET", "sales-report");
    expect(r).toMatchObject({ lost: 1, win_rate: 0, forecast: 0 });
    expect(r.reasons[0]).toMatchObject({ reason: "Price too high", n: 1 });
  });

  it("puts a first-time WhatsApp contact in Incoming when enabled, and accept moves it to the first stage", async () => {
    const env = mkEnv();
    await call(env, "POST", "unsorted-setting", { enabled: true });
    await persist(env, { entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "P1" }, contacts: [{ wa_id: "971500000001", profile: { name: "New" } }],
      messages: [{ id: "w1", from: "971500000001", timestamp: "1700000000", type: "text", text: { body: "hi" } }] } }] }] }, ctx);
    const [u] = await call(env, "GET", "deals?status=unsorted");
    expect(u.title).toContain("New");
    expect(await call(env, "GET", "deals")).toHaveLength(0);
    const tips = await call(env, "GET", "copilot");
    expect(tips.some((t: any) => t.kind === "unsorted")).toBe(true);
    const acc = await call(env, "POST", `deals/${u.id}/accept`);
    expect(acc).toMatchObject({ status: "open", assigned_to: 1 });
  });

  it("booking page lists free slots and books one (contact + appointment + deal + confirmation)", async () => {
    const env = mkEnv();
    const pg = await call(env, "POST", "booking-pages", { slug: "demo", title: "Demo call", days: "0,1,2,3,4,5,6", start_hour: 0, end_hour: 24, pipeline_id: 1 });
    const slots = await freeSlots(env, pg);
    expect(slots.length).toBeGreaterThan(0);
    const html = await (await bookingPage(new Request("http://x/book/demo"), env, "demo")).text();
    expect(html).toContain("Demo call");
    const res = await bookingPage(new Request("http://x/book/demo", { method: "POST", body: new URLSearchParams({ slot: slots[0], name: "Ali", phone: "+971500000002" }) }), env, "demo", ctx);
    expect(await res.text()).toContain("booked");
    expect(env.DB.db.prepare("SELECT starts_at FROM appointments").get().starts_at).toBe(slots[0]);
    expect((await freeSlots(env, pg)).includes(slots[0])).toBe(false);
    expect(env.DB.db.prepare("SELECT COUNT(*) AS n FROM deals").get().n).toBe(1);
  });
});
