import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";
import { watiApi, socialWebhook, storeWebhook, recoverCarts, mcp, broadcastRisk } from "../src/wati";
import { publicApi } from "../src/connectors";
import { sendToContact } from "../src/send";
import { signMeta, sha256 } from "../src/crypto";

function mkEnv(extra: Record<string, string> = {}) {
  const DB = new SqliteD1(":memory:");
  DB.migrate("migrations");
  DB.db.exec("INSERT INTO admin_users (email, password_hash, role) VALUES ('a@x', 'x', 'admin')");
  DB.db.exec("INSERT INTO templates (name, body, category) VALUES ('order_conf', 'Hi {{1}}, order {{2}} confirmed', 'utility'), ('cart', 'Hi {{1}}, finish here {{2}}', 'marketing')");
  return { DB, WEBHOOK_VERIFY_TOKEN: "v", META_APP_SECRET: "s", ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "", GRAPH_API_VERSION: "v21.0", STAGES: "new,qualified,customer,lost", ...extra } as any;
}
const admin = { id: 1, email: "a@x", role: "admin" as const };
const ctx = { waitUntil() {} } as any;
const call = async (env: any, method: string, path: string, body?: unknown) => {
  const r = await watiApi(new Request("http://x/api/" + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env, admin, path.split("?")[0].split("/"), ctx);
  return { status: r!.status, body: (await r!.json()) as any };
};
const metaPost = async (env: any, payload: unknown) => {
  const raw = JSON.stringify(payload);
  return socialWebhook(new Request("http://x/meta/webhook", { method: "POST", headers: { "x-hub-signature-256": await signMeta(raw, "s") }, body: raw }), env, ctx);
};
const shop = (env: any, topic: string, o: unknown) => {
  const raw = JSON.stringify(o);
  return storeWebhook(new Request("http://x", { method: "POST", headers: { "x-shopify-topic": topic, "x-shopify-hmac-sha256": createHmac("sha256", "sh").update(raw).digest("base64") }, body: raw }), env, "shopify", ctx);
};

describe("WATI features", () => {
  it("social webhook is off by default and checks the signature", async () => {
    expect((await metaPost(mkEnv(), { object: "instagram" })).res.status).toBe(404);
    const env = mkEnv({ META_SOCIAL_ENABLED: "1" });
    const bad = await socialWebhook(new Request("http://x/meta/webhook", { method: "POST", headers: { "x-hub-signature-256": "sha256=00" }, body: "{}" }), env, ctx);
    expect(bad.res.status).toBe(403);
  });

  it("receives Instagram DMs and replies (simulated), and comment rules send one private reply", async () => {
    const env = mkEnv({ META_SOCIAL_ENABLED: "1" });
    const r = await metaPost(env, { object: "instagram", entry: [{ id: "PAGE", messaging: [{ sender: { id: "IGU1" }, timestamp: Date.now(), message: { mid: "m1", text: "Hi there" } }] }] });
    expect(r.contacts).toHaveLength(1);
    const s = await sendToContact(env, r.contacts[0].id, { text: "Hello!" }, { label: "t" });
    expect(s).toMatchObject({ ok: true, status: "simulated" });
    await call(env, "POST", "comment-rules", { keyword: "price, cost", reply: "Sent you the price list in DM" });
    await metaPost(env, { object: "instagram", entry: [{ id: "PAGE", changes: [{ field: "comments", value: { id: "C1", text: "What's the PRICE?", from: { id: "IGU2", username: "sam" } } }] }] });
    const out = await env.DB.prepare("SELECT m.body, c.channel FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.direction = 'out' AND c.wa_user_id = 'IGU2'").all();
    expect(out.results).toEqual([{ body: "Sent you the price list in DM", channel: "instagram" }]);
    expect((await call(env, "GET", "comment-rules")).body[0].hits).toBe(1);
  });

  it("sends Shopify order notifications and recovers abandoned carts", async () => {
    const env = mkEnv({ STORE_ENABLED: "1", SHOPIFY_WEBHOOK_SECRET: "sh" });
    await call(env, "POST", "notification-rules", { event: "order_created", template_id: 1, params: "name,order" });
    await call(env, "POST", "notification-rules", { event: "cart_abandoned", template_id: 2, params: "name,url" });
    expect((await storeWebhook(new Request("http://x", { method: "POST", headers: { "x-shopify-hmac-sha256": "bad" }, body: "{}" }), env, "shopify")).status).toBe(403);
    await shop(env, "checkouts/create", { token: "K1", phone: "+971 50 000 0009", billing_address: { first_name: "Ali" }, abandoned_checkout_url: "https://shop/x" });
    await env.DB.prepare("UPDATE carts SET remind_at = datetime('now', '-1 minute')").run();
    await recoverCarts(env);
    await shop(env, "orders/create", { id: 77, name: "#1001", phone: "971500000009", billing_address: { first_name: "Ali" } });
    await shop(env, "orders/create", { id: 77, name: "#1001", phone: "971500000009" }); // duplicate delivery ignored
    const msgs = (await env.DB.prepare("SELECT body FROM messages WHERE direction = 'out' ORDER BY id").all()).results.map((m: any) => m.body);
    expect(msgs).toEqual(["Hi Ali, finish here https://shop/x", "Hi Ali, order #1001 confirmed"]);
    expect((await call(env, "GET", "store")).body.stats).toMatchObject({ carts: 1, recovered: 1 });
  });

  it("notify API and MCP server use API keys and stay simulated", async () => {
    const env = mkEnv({ MCP_ENABLED: "1" });
    const key = "wcl_" + "a".repeat(64);
    await env.DB.prepare("INSERT INTO api_keys (name, key_hash, prefix) VALUES ('k', ?, 'wcl_aaaaaa')").bind(await sha256(key)).run();
    const auth = { authorization: `Bearer ${key}`, "content-type": "application/json" };
    const n = await publicApi(new Request("http://x/api/v1/notify", { method: "POST", headers: auth, body: JSON.stringify({ phone: "971500000010", template: "order_conf", params: ["Mo", "#2"] }) }), env, ["notify"], ctx);
    expect(await n.json()).toMatchObject({ ok: true, status: "simulated" });
    const rpc = async (method: string, params?: unknown) => (await (await mcp(new Request("http://x/mcp", { method: "POST", headers: auth, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), env)).json()) as any;
    expect((await rpc("tools/list")).result.tools.map((t: any) => t.name)).toContain("search_contacts");
    const found = JSON.parse((await rpc("tools/call", { name: "search_contacts", arguments: { q: "9715" } })).result.content[0].text);
    expect(found[0].phone).toBe("971500000010");
    expect((await mcp(new Request("http://x/mcp", { method: "POST", body: "{}" }), env)).status).toBe(401);
    expect((await mcp(new Request("http://x/mcp", { method: "POST" }), mkEnv())).status).toBe(404);
  });

  it("scores broadcast ban risk", async () => {
    const env = mkEnv();
    await persist(env, { entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "P1" }, contacts: [{ wa_id: "971500000011" }],
      messages: [{ id: "m1", from: "971500000011", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "hi" } }] } }] }] });
    const r = await broadcastRisk(env);
    expect(r).toMatchObject({ score: 100, risk: "low" });
  });
});
