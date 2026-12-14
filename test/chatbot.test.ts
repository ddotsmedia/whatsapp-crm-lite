import { describe, expect, it } from "vitest";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";
import { resumeWorkflows } from "../src/respond";

let n = 0;
const msg = (env: any, m: any) => persist(env, { entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "P1" }, contacts: [{ wa_id: "9715" }],
  messages: [{ id: `m${++n}`, from: "9715", timestamp: String(Math.floor(Date.now() / 1000)), ...m }] } }] }] });
describe("chatbot builder (ask step)", () => {
  it("asks with buttons, follows the chosen option's path and saves the answer", async () => {
    const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
    const env = { DB, ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "" } as any;
    const steps = [
      { type: "ask", text: "Hi {{name}}! What do you need?", options: ["Sales", "Support"], save_to: "need", gotos: [1, 3] },
      { type: "tag", name: "sales" }, { type: "stop" },
      { type: "ask", text: "Order number?", save_to: "order_no" }, { type: "tag", name: "support" }];
    DB.db.prepare("INSERT INTO workflows (name, trigger, steps_json) VALUES ('Bot', 'contact.created', ?)").run(JSON.stringify(steps));
    await msg(env, { type: "text", text: { body: "hello" } });
    const out = () => DB.db.prepare("SELECT body FROM messages WHERE direction = 'out' ORDER BY id").all().map((r: any) => r.body);
    expect(out()).toHaveLength(1);
    expect(DB.db.prepare("SELECT status FROM workflow_runs").get().status).toBe("asking");
    await msg(env, { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "ask_0_1", title: "Support" } } });
    expect(out()).toHaveLength(2);
    expect(out()[1]).toBe("Order number?");
    await msg(env, { type: "text", text: { body: "A-123" } });
    const c = DB.db.prepare("SELECT custom_json FROM contacts").get();
    expect(JSON.parse(c.custom_json)).toMatchObject({ need: "Support", order_no: "A-123" });
    expect(DB.db.prepare("SELECT t.name FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id").all().map((r: any) => r.name)).toEqual(["support"]);
    expect(DB.db.prepare("SELECT status FROM workflow_runs").get().status).toBe("done");
  });
  it("moves on when nobody answers before the timeout", async () => {
    const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
    const env = { DB, ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "" } as any;
    DB.db.prepare("INSERT INTO workflows (name, trigger, steps_json) VALUES ('Bot', 'contact.created', ?)").run(JSON.stringify([{ type: "ask", text: "Still there?", options: ["Yes"] }, { type: "tag", name: "no-reply" }]));
    await msg(env, { type: "text", text: { body: "hi" } });
    DB.db.exec("UPDATE workflow_runs SET resume_at = '2000-01-01'");
    await resumeWorkflows(env);
    expect(DB.db.prepare("SELECT status FROM workflow_runs").get().status).toBe("done");
    expect(DB.db.prepare("SELECT COUNT(*) AS n FROM contact_tags").get().n).toBe(1);
  });
});
