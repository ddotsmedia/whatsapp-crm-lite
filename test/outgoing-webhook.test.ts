import { describe, expect, it } from "vitest";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";

describe("outgoing webhook payload", () => {
  it("message.received carries the sender's phone, name and a media URL", async () => {
    const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
    DB.db.exec("INSERT INTO connectors (name, url, secret, events) VALUES ('bot', 'https://bot.example/hook', 's', 'message.received')");
    const env = { DB, ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "" } as any;
    await persist(env, { entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "P1" }, contacts: [{ wa_id: "971500000001", profile: { name: "Sara" } }],
      messages: [{ id: "wamid.IMG", from: "971500000001", timestamp: String(Math.floor(Date.now() / 1000)), type: "image", image: { id: "MEDIA1", mime_type: "image/jpeg", caption: "Job poster" } }] } }] }] });
    const p = JSON.parse(DB.db.prepare("SELECT payload FROM deliveries").get().payload);
    expect(p).toMatchObject({ event: "message.received", data: { from: "971500000001", name: "Sara", type: "image", body: "Job poster", phone_number_id: "P1", media: { mime: "image/jpeg" } } });
    expect(p.data.media.url).toBe(`/api/v1/messages/${p.data.message_id}/media`);
  });
});
