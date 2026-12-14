import { afterEach, describe, expect, it, vi } from "vitest";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";
import { catalogApi } from "../src/catalog";

afterEach(() => vi.unstubAllGlobals());
describe("product catalogues", () => {
  it("syncs from Meta, sends a product list and turns a WhatsApp cart into an order", async () => {
    const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
    const env = { DB, ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "", GRAPH_API_VERSION: "v23.0", WHATSAPP_ACCESS_TOKEN: "t", SEND_MODE: "live" } as any;
    DB.db.exec("INSERT INTO admin_users (email, password_hash, role) VALUES ('a@x', 'x', 'admin'); INSERT INTO contacts (phone_number_id, wa_user_id, phone, last_inbound_at) VALUES ('P1', '9715', '9715', datetime('now'))");
    const admin = { id: 1, email: "a@x", role: "admin" } as any, sent: any[] = [];
    const call = async (m: string, p: string, b?: unknown) => (await (await catalogApi(new Request(`http://x/api/${p}`, { method: m, body: b ? JSON.stringify(b) : undefined }), env, admin, p.split("/")))!.json()) as any;
    vi.stubGlobal("fetch", async (u: string, o: any) => {
      if (String(u).includes("/products")) return new Response(JSON.stringify({ data: [{ id: "1", retailer_id: "SKU1", name: "Mug", price: "AED 25.00", currency: "AED" }, { id: "2", retailer_id: "SKU2", name: "Tee", price: "AED 60.00", currency: "AED" }] }));
      sent.push(JSON.parse(o.body)); return new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }));
    });
    await call("PUT", "catalog/settings", { catalog_id: "777" });
    expect((await call("POST", "catalog/sync")).synced).toBe(2);
    const prods = (await call("GET", "catalog")).products;
    expect(prods.map((p: any) => [p.name, p.price])).toEqual([["Mug", 25], ["Tee", 60]]);
    expect((await call("POST", "catalog/send", { contact_id: 1, text: "Bestsellers", product_ids: prods.map((p: any) => p.id) })).ok).toBe(true);
    expect(sent[0].interactive).toMatchObject({ type: "product_list", action: { catalog_id: "777", sections: [{ product_items: [{ product_retailer_id: "SKU1" }, { product_retailer_id: "SKU2" }] }] } });
    await persist(env, { entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "P1" }, contacts: [{ wa_id: "9715" }],
      messages: [{ id: "o1", from: "9715", timestamp: String(Math.floor(Date.now() / 1000)), type: "order", order: { catalog_id: "777", product_items: [{ product_retailer_id: "SKU2", quantity: 2, item_price: 60, currency: "AED" }] } }] } }] }] });
    const o = DB.db.prepare("SELECT total, source, items_json FROM orders").get();
    expect(o).toMatchObject({ total: 120, source: "whatsapp" });
    expect(JSON.parse(o.items_json)[0]).toMatchObject({ name: "Tee", qty: 2 });
  });
});
