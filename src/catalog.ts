import { Env, json } from "./env.js";
import { User } from "./auth.js";
import { sendToContact } from "./send.js";
import { tokenFor } from "./numbers.js";
import { emit } from "./connectors.js";

/**
 * Product catalogues: products linked to a Meta catalog (by retailer/content ID), sync from Meta, send single or
 * multi-product messages (customers browse and add to cart inside WhatsApp), and cart orders become orders here.
 */
const get = async (env: Env, k: string) => (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(k).first<{ value: string }>())?.value;
const put = (env: Env, k: string, v: string) => env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, v).run();
const priceOf = (p: unknown) => Number(String(p ?? "").replace(/[^\d.]/g, "")) || 0;

/** Inbound "order" message (cart sent from the catalog). Creates an order; returns its id or null. */
export async function handleCartOrder(env: Env, contactId: number, m: any, ctx?: ExecutionContext): Promise<number | null> {
  if (m?.type !== "order" || !Array.isArray(m.order?.product_items)) return null;
  const db = env.DB, items = [];
  for (const it of m.order.product_items.slice(0, 100)) {
    const p = await db.prepare("SELECT id, name FROM products WHERE retailer_id = ?").bind(String(it.product_retailer_id ?? "")).first<any>();
    items.push({ product_id: p?.id ?? null, name: p?.name ?? String(it.product_retailer_id), retailer_id: String(it.product_retailer_id ?? ""), qty: Number(it.quantity) || 1, price: Number(it.item_price) || 0, currency: it.currency ?? null });
  }
  const total = items.reduce((s, i) => s + i.qty * i.price, 0);
  const o = await db.prepare("INSERT INTO orders (contact_id, items_json, total, status, note, created_by, source) VALUES (?, ?, ?, 'new', ?, 'customer', 'whatsapp') RETURNING id")
    .bind(contactId, JSON.stringify(items), total, m.order.text ? String(m.order.text).slice(0, 1000) : null).first<{ id: number }>();
  await emit(env, ctx, "order.created", { order_id: o!.id, contact_id: contactId, total, source: "whatsapp" });
  return o!.id;
}

export async function catalogApi(req: Request, env: Env, user: User, path: string[], ctx?: ExecutionContext): Promise<Response | null> {
  if (path[0] !== "catalog") return null;
  const db = env.DB, M = req.method, sub = path[1];
  const catalogId = (await get(env, "catalog_id")) || "";
  if (M === "GET" && !sub) return json({ catalog_id: catalogId, products: (await db.prepare("SELECT * FROM products WHERE active = 1 ORDER BY name").all()).results });
  const b = (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
  if (M === "POST" && sub === "send") {
    const ids = (Array.isArray(b.product_ids) ? b.product_ids : []).map(Number).filter(Boolean).slice(0, 30);
    const prods = ids.length ? (await db.prepare(`SELECT id, name, retailer_id FROM products WHERE id IN (${ids.map(() => "?").join(",")}) AND retailer_id IS NOT NULL`).bind(...ids).all<any>()).results : [];
    if (!catalogId) return json({ error: "Set your Meta catalog ID first" }, 400);
    if (!prods.length) return json({ error: "Pick products that have a catalog content ID" }, 400);
    return json(await sendToContact(env, Number(b.contact_id), { products: prods.map((p) => p.retailer_id), names: prods.map((p) => p.name), catalog_id: catalogId, text: String(b.text || "Have a look 👇").slice(0, 1024), header: b.header ? String(b.header).slice(0, 60) : undefined },
      { userId: user.id, label: user.email }, undefined, ctx));
  }
  if (user.role !== "admin") return json({ error: "admin only" }, 403);
  if (M === "PUT" && sub === "settings") { await put(env, "catalog_id", String(b.catalog_id ?? "").replace(/\D/g, "")); return json({ ok: true }); }
  if (M === "PATCH" && sub === "products" && Number(path[2])) {
    await db.prepare("UPDATE products SET retailer_id = ?, image_url = COALESCE(?, image_url) WHERE id = ?").bind(b.retailer_id ? String(b.retailer_id).slice(0, 100) : null, b.image_url ? String(b.image_url).slice(0, 500) : null, Number(path[2])).run();
    return json({ ok: true });
  }
  if (M === "POST" && sub === "sync") { // pull products from the Meta catalog
    if (!catalogId) return json({ error: "Set your Meta catalog ID first" }, 400);
    const token = env.CATALOG_ACCESS_TOKEN as string || await tokenFor(env, "");
    if (!token) return json({ error: "Set WHATSAPP_ACCESS_TOKEN (or CATALOG_ACCESS_TOKEN) with catalog_management permission" }, 400);
    let url: string | null = `https://graph.facebook.com/${env.GRAPH_API_VERSION}/${catalogId}/products?fields=id,retailer_id,name,description,price,currency,image_url,availability&limit=100`, n = 0;
    for (let page = 0; url && page < 20; page++) {
      const r = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
      const j = (await r.json().catch(() => ({}))) as any;
      if (!r.ok) return json({ error: String(j.error?.message ?? `HTTP ${r.status}`), synced: n }, 502);
      for (const p of j.data ?? []) {
        if (!p.retailer_id) continue;
        await db.prepare(`INSERT INTO products (name, sku, price, description, retailer_id, image_url, currency, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(retailer_id) WHERE retailer_id IS NOT NULL DO UPDATE SET name = excluded.name, price = excluded.price, description = excluded.description, image_url = excluded.image_url, currency = excluded.currency, active = excluded.active`)
          .bind(String(p.name ?? p.retailer_id).slice(0, 200), String(p.retailer_id).slice(0, 100), priceOf(p.price), p.description ? String(p.description).slice(0, 1000) : null, String(p.retailer_id).slice(0, 100),
            p.image_url ? String(p.image_url).slice(0, 500) : null, p.currency ? String(p.currency).slice(0, 5) : null, p.availability === "out of stock" ? 0 : 1).run();
        n++;
      }
      url = j.paging?.next ?? null;
    }
    return json({ ok: true, synced: n });
  }
  return json({ error: "not_found" }, 404);
}
