import { afterEach, describe, expect, it, vi } from "vitest";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";
import { sendToContact } from "../src/send";
import { translateApi } from "../src/translate";

afterEach(() => { vi.unstubAllGlobals(); delete process.env.AI_ENABLED; delete process.env.AI_API_KEY; });
describe("live translation", () => {
  it("translates inbound into the team language and replies into the customer's language", async () => {
    process.env.AI_ENABLED = "1"; process.env.AI_API_KEY = "k";
    const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
    const env = { DB, ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "", SEND_MODE: "simulate" } as any;
    const admin = { id: 1, email: "a@x", role: "admin" } as any;
    DB.db.exec("INSERT INTO admin_users (email, password_hash, role) VALUES ('a@x', 'x', 'admin')");
    await translateApi(new Request("http://x/api/translation", { method: "PUT", body: JSON.stringify({ inbound: true, outbound: true }) }), env, admin, ["translation"]);
    vi.stubGlobal("fetch", async (_u: string, o: any) => {
      const b = JSON.parse(o.body), sys = b.messages[0].content;
      const content = sys.startsWith("Detect") ? JSON.stringify({ language: "Arabic", translation: "Hello, how much?" }) : "مرحبا، السعر 100";
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }));
    });
    const jobs: Promise<unknown>[] = [];
    await persist(env, { entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "P1" }, contacts: [{ wa_id: "9715" }],
      messages: [{ id: "m1", from: "9715", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "مرحبا، بكم؟" } }] } }] }] }, { waitUntil: (p: any) => jobs.push(p) } as any);
    await Promise.all(jobs);
    expect(DB.db.prepare("SELECT language FROM contacts").get().language).toBe("Arabic");
    expect(DB.db.prepare("SELECT translation FROM messages WHERE wa_message_id = 'm1'").get().translation).toBe("Hello, how much?");
    const r = await sendToContact(env, 1, { text: "Hello, the price is 100" }, { userId: 1, label: "a@x" });
    expect(r.ok).toBe(true);
    expect(DB.db.prepare("SELECT body, translation FROM messages WHERE direction = 'out'").get()).toEqual({ body: "مرحبا، السعر 100", translation: "Hello, the price is 100" });
  });
});
