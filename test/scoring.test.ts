import { afterEach, describe, expect, it, vi } from "vitest";
import { SqliteD1 } from "../src/db";
import { scoreConversation, scoringApi } from "../src/scoring";

const mk = () => {
  const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
  DB.db.exec(`INSERT INTO admin_users (email, password_hash, role) VALUES ('ann@x', 'x', 'admin');
    INSERT INTO contacts (phone_number_id, wa_user_id, phone, closed) VALUES ('P1', '1', '1', 1);
    INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, status, created_at) VALUES (1, 'P1', 'a', 'in', 'text', 'my order is late, refund please', 'received', datetime('now', '-1 hour'));
    INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, status, sent_by, created_at) VALUES (1, 'P1', 'b', 'out', 'text', 'Sorry! Refund done', 'sent', 1, datetime('now', '-58 minutes'));
    INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, status, created_at) VALUES (1, 'P1', 'c', 'in', 'text', 'great thanks', 'received', datetime('now', '-57 minutes'));`);
  return { DB } as any;
};
afterEach(() => { vi.unstubAllGlobals(); delete process.env.AI_ENABLED; delete process.env.AI_API_KEY; });
describe("conversation scoring", () => {
  it("scores with rules when AI is off and reports per agent", async () => {
    const env = mk();
    const r = await scoreConversation(env, 1);
    expect(r).toMatchObject({ method: "rules", agent: "ann@x", score: 95, resolved: true, sentiment: "neutral" });
    expect(await scoreConversation(env, 1)).toBeNull(); // nothing new since the last score
    const d: any = await (await scoringApi(new Request("http://x/api/scoring"), env, { role: "admin" } as any, ["scoring"]))!.json();
    expect(d.agents[0]).toMatchObject({ agent: "ann@x", conversations: 1, avg_score: 95 });
  });
  it("uses AI with the configured criteria", async () => {
    process.env.AI_ENABLED = "1"; process.env.AI_API_KEY = "k";
    const env = mk();
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ score: 88, sentiment: "positive", resolved: true, summary: "Refund handled", coaching: "Confirm the timeline", criteria: [{ name: "Speed", score: 5 }] }) } }] })));
    expect(await scoreConversation(env, 1)).toMatchObject({ method: "ai", score: 88, sentiment: "positive", coaching: "Confirm the timeline" });
  });
});
