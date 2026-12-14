import { describe, expect, it } from "vitest";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";

const ch = (field: string, value: any) => ({ entry: [{ id: "W", changes: [{ field, value: { metadata: { phone_number_id: "P1", display_phone_number: "971 4 000 0000" }, ...value } }] }] });
describe("WhatsApp Business App coexistence", () => {
  it("stores phone-app echoes, synced history and phone contacts without running bots", async () => {
    const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
    const env = { DB, ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "" } as any;
    await persist(env, ch("smb_app_state_sync", { state_sync: [{ type: "contact", action: "add", contact: { full_name: "Omar", phone_number: "+971500000002" } }] }));
    await persist(env, ch("history", { history: [{ threads: [{ id: "971500000002", messages: [
      { id: "h1", from: "971500000002", timestamp: "1765000000", type: "text", text: { body: "Hello" } },
      { id: "h2", from: "97140000000", timestamp: "1765000100", type: "text", text: { body: "Hi Omar" }, history_context: { status: "READ" } }] }] }] }));
    const n = await persist(env, ch("smb_message_echoes", { message_echoes: [{ id: "e1", from: "97140000000", to: "971500000002", timestamp: "1765000200", type: "text", text: { body: "Sent from my phone" } }] }));
    expect(n).toBe(1);
    await persist(env, ch("smb_message_echoes", { message_echoes: [{ id: "e1", from: "97140000000", to: "971500000002", timestamp: "1765000200", type: "text", text: { body: "dup" } }] }));
    expect(DB.db.prepare("SELECT COUNT(*) AS n FROM contacts").get().n).toBe(1);
    expect(DB.db.prepare("SELECT name FROM contacts").get().name).toBe("Omar");
    const rows = DB.db.prepare("SELECT direction, body, origin, status FROM messages ORDER BY created_at").all();
    expect(rows).toEqual([
      { direction: "in", body: "Hello", origin: "history", status: "received" },
      { direction: "out", body: "Hi Omar", origin: "history", status: "read" },
      { direction: "out", body: "Sent from my phone", origin: "phone", status: "sent" }]);
  });
});
