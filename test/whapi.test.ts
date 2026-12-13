import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";
import { storeWebhook } from "../src/wati";
import { runStoreFlows, whapiApi } from "../src/whapi";

function mkEnv(extra: Record<string, string> = {}) {
  const DB = new SqliteD1(":memory:");
  DB.migrate("migrations");
  DB.db.exec("INSERT INTO templates (name, body, category) VALUES ('cod', 'Hi {{1}}, confirm order {{2}}?', 'utility'), ('review', 'How was order {{1}}?', 'marketing')");
  DB.db.exec(`INSERT INTO notification_rules (event, template_id, params) VALUES ('order_confirm', 1, '["name","order"]'), ('review_request', 2, '["order"]')`);
  return { DB, WEBHOOK_VERIFY_TOKEN: "v", META_APP_SECRET: "s", ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "", GRAPH_API_VERSION: "v21.0",
    STORE_ENABLED: "1", SHOPIFY_WEBHOOK_SECRET: "sh", ...extra } as any;
}
const ctx = { waitUntil() {} } as any;
const shop = (env: any, topic: string, o: unknown) => {
  const raw = JSON.stringify(o);
  return storeWebhook(new Request("http://x", { method: "POST", headers: { "x-shopify-topic": topic, "x-shopify-hmac-sha256": createHmac("sha256", "sh").update(raw).digest("base64") }, body: raw }), env, "shopify", ctx);
};
const order = { id: 77, name: "#1001", phone: "+971500000001", total_price: "50.00", currency: "AED", billing_address: { first_name: "Sam" } };
const reply = (env: any, id: string, text: string) => persist(env, { entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "P1" }, contacts: [{ wa_id: "971500000001" }],
  messages: [{ id, from: "971500000001", timestamp: "1700000000", type: "button", button: { text, payload: text } }] } }] }] }, ctx);
const report = async (env: any) => (await (await whapiApi(new Request("http://x/api/store-flows"), env, { id: 1, email: "a", role: "admin" } as any, ["store-flows"]))!.json()) as any;

describe("Whapi-style store flows", () => {
  it("does nothing extra when flags are off", async () => {
    const env = mkEnv();
    await shop(env, "orders/create", order);
    expect((await report(env)).confirmations).toHaveLength(0);
  });

  it("sends a COD confirmation and records the button reply (store write-back skipped)", async () => {
    const env = mkEnv({ ORDER_CONFIRM_ENABLED: "1" });
    await shop(env, "orders/create", order);
    const msg = env.DB.db.prepare("SELECT flow, body FROM messages WHERE direction = 'out'").get() as any;
    expect(msg.flow).toBe("order_confirm");
    expect(msg.body).toContain("#1001");
    await reply(env, "w1", "Confirm");
    const r = await report(env);
    expect(r.confirmations[0]).toMatchObject({ status: "confirmed", store_sync: "skipped" });
    expect(r.report.flows[0]).toMatchObject({ flow: "order_confirm", sent: 1 });
  });

  it("schedules a review request on fulfilment and cancels it if the order is cancelled", async () => {
    const env = mkEnv({ REVIEW_REQUEST_ENABLED: "1", REVIEW_REQUEST_DAYS: "0" });
    await shop(env, "orders/fulfilled", order);
    await runStoreFlows(env, ctx);
    expect((await report(env)).reviews[0].status).toBe("sent");
    await shop(env, "orders/fulfilled", { ...order, id: 78 });
    await shop(env, "orders/cancelled", { ...order, id: 78 });
    expect((await report(env)).reviews.find((x: any) => x.external_id === "78").status).toBe("cancelled");
  });
});
