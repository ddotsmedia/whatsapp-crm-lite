import QRCode from "qrcode";
import { Env, json } from "./env.js";
import { User } from "./auth.js";
import { sendToContact } from "./send.js";

const ORDER_STATUSES = ["new", "confirmed", "paid", "shipped", "delivered", "cancelled"];
const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

/** Round 6: tasks, catalog + orders, snooze/pin, starred messages, global search, audit log, QR codes. */
export async function workApi(req: Request, env: Env, user: User, path: string[], ctx?: ExecutionContext): Promise<Response | null> {
  const db = env.DB, M = req.method, [res, idStr, sub] = path, id = Number(idStr), isAdmin = user.role === "admin";
  if (!["tasks", "products", "orders", "search", "starred", "audit", "qr", "messages", "snooze", "pin"].includes(res)) return null;
  if (res === "messages" && sub !== "star") return null; // media proxy lives in admin.ts
  const b = M === "GET" || M === "DELETE" ? {} : (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
  const q = new URL(req.url).searchParams;
  const log = (contactId: number | null, action: string, detail: unknown) =>
    db.prepare("INSERT INTO activity (contact_id, user_email, action, detail) VALUES (?, ?, ?, ?)").bind(contactId, user.email, action, JSON.stringify(detail)).run();

  // ---- Tasks (to-dos for the team, optionally linked to a contact) ----
  if (res === "tasks") {
    if (M === "GET") {
      const w: string[] = [], a: unknown[] = [];
      if (q.get("contact_id")) { w.push("t.contact_id = ?"); a.push(Number(q.get("contact_id"))); }
      if (q.get("mine") === "1") { w.push("t.assigned_to = ?"); a.push(user.id); }
      if (q.get("done") !== "all") { w.push("t.done = ?"); a.push(q.get("done") === "1" ? 1 : 0); }
      return json((await db.prepare(`SELECT t.*, c.name AS contact_name, c.phone AS contact_phone FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id
        ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY t.done, t.due_at IS NULL, t.due_at, t.id DESC LIMIT 300`).bind(...a).all()).results);
    }
    if (M === "POST") {
      const title = String(b.title ?? "").trim().slice(0, 300);
      if (!title) return json({ error: "Title required" }, 400);
      const r = await db.prepare("INSERT INTO tasks (contact_id, title, due_at, assigned_to, created_by) VALUES (?, ?, ?, ?, ?) RETURNING id")
        .bind(Number(b.contact_id) || null, title, b.due_at || null, Number(b.assigned_to) || user.id, user.email).first<{ id: number }>();
      if (b.contact_id) await log(Number(b.contact_id), "task_added", { title });
      return json(r, 201);
    }
    if (id && M === "PATCH") {
      const sets: string[] = [], a: unknown[] = [];
      for (const k of ["title", "due_at", "assigned_to", "done"]) if (k in b) { sets.push(`${k} = ?`); a.push(k === "done" ? (b.done ? 1 : 0) : b[k] === "" ? null : b[k]); }
      if (sets.length) await db.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`).bind(...a, id).run();
      return json({ ok: true });
    }
    if (id && M === "DELETE") { await db.prepare("DELETE FROM tasks WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }

  // ---- Product catalog (admins edit, everyone reads) ----
  if (res === "products") {
    if (M === "GET") return json((await db.prepare(`SELECT * FROM products ${q.get("all") === "1" ? "" : "WHERE active = 1"} ORDER BY name`).all()).results);
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    if (M === "POST" || (id && M === "PUT")) {
      const name = String(b.name ?? "").trim(), price = Number(b.price);
      if (!name || !(price >= 0)) return json({ error: "Name and a price of 0 or more are required" }, 400);
      const v = [name, b.sku || null, price, b.description || null, b.active === false || b.active === 0 ? 0 : 1];
      if (M === "POST") return json(await db.prepare("INSERT INTO products (name, sku, price, description, active) VALUES (?, ?, ?, ?, ?) RETURNING id").bind(...v).first(), 201);
      await db.prepare("UPDATE products SET name = ?, sku = ?, price = ?, description = ?, active = ? WHERE id = ?").bind(...v, id).run();
      return json({ ok: true });
    }
    if (id && M === "DELETE") { await db.prepare("UPDATE products SET active = 0 WHERE id = ?").bind(id).run(); return json({ ok: true }); }
  }

  // ---- Orders taken in chat ----
  if (res === "orders") {
    if (M === "GET") {
      const w: string[] = [], a: unknown[] = [];
      if (q.get("contact_id")) { w.push("o.contact_id = ?"); a.push(Number(q.get("contact_id"))); }
      if (q.get("status")) { w.push("o.status = ?"); a.push(q.get("status")); }
      return json((await db.prepare(`SELECT o.*, c.name AS contact_name, c.phone AS contact_phone FROM orders o JOIN contacts c ON c.id = o.contact_id
        ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY o.id DESC LIMIT 300`).bind(...a).all()).results);
    }
    if (M === "POST") {
      const contactId = Number(b.contact_id);
      if (!contactId || !(await db.prepare("SELECT 1 FROM contacts WHERE id = ?").bind(contactId).first())) return json({ error: "Contact not found" }, 400);
      const want = Array.isArray(b.items) ? b.items.filter((i: any) => Number(i?.product_id) && Number(i?.qty) > 0).slice(0, 50) : [];
      if (!want.length) return json({ error: "Add at least one product" }, 400);
      const items: { product_id: number; name: string; qty: number; price: number }[] = [];
      for (const i of want) {
        const p = await db.prepare("SELECT id, name, price FROM products WHERE id = ? AND active = 1").bind(Number(i.product_id)).first<any>();
        if (!p) return json({ error: `Product ${i.product_id} not available` }, 400);
        items.push({ product_id: p.id, name: p.name, qty: Math.min(9999, Math.floor(Number(i.qty))), price: p.price });
      }
      const total = items.reduce((s, i) => s + i.qty * i.price, 0);
      const o = await db.prepare("INSERT INTO orders (contact_id, items_json, total, note, created_by) VALUES (?, ?, ?, ?, ?) RETURNING id")
        .bind(contactId, JSON.stringify(items), total, String(b.note ?? "").slice(0, 500) || null, user.email).first<{ id: number }>();
      await db.prepare("UPDATE contacts SET deal_value = COALESCE(deal_value, 0) + ? WHERE id = ?").bind(total, contactId).run();
      await log(contactId, "order_created", { order: o!.id, total });
      let sent: unknown = null;
      if (b.send_summary) {
        const lines = items.map((i) => `${i.qty} x ${i.name} @ ${money(i.price)}`).join("\n");
        sent = await sendToContact(env, contactId, { text: `Order #${o!.id}\n${lines}\nTotal: ${money(total)}` }, { userId: user.id, label: user.email }, undefined, ctx);
      }
      return json({ id: o!.id, total, sent }, 201);
    }
    if (id && M === "PATCH") {
      if (!ORDER_STATUSES.includes(b.status)) return json({ error: "Unknown status" }, 400);
      const o = await db.prepare("UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ? RETURNING contact_id").bind(b.status, id).first<any>();
      if (!o) return json({ error: "not_found" }, 404);
      await log(o.contact_id, "order_status", { order: id, status: b.status });
      return json({ ok: true });
    }
  }

  // ---- Snooze / pin a conversation ----
  if ((res === "snooze" || res === "pin") && id && M === "POST") {
    if (res === "pin") await db.prepare("UPDATE contacts SET pinned = ? WHERE id = ?").bind(b.pinned ? 1 : 0, id).run();
    else {
      const until = b.until ? new Date(b.until) : null;
      if (until && isNaN(+until)) return json({ error: "Bad date" }, 400);
      await db.prepare("UPDATE contacts SET snoozed_until = ? WHERE id = ?").bind(until ? until.toISOString() : null, id).run();
      await log(id, until ? "snoozed" : "unsnoozed", until ? { until: until.toISOString() } : {});
    }
    return json({ ok: true });
  }

  // ---- Starred messages ----
  if (res === "messages" && sub === "star" && id && M === "POST") {
    await db.prepare("UPDATE messages SET starred = ? WHERE id = ?").bind(b.starred ? 1 : 0, id).run();
    return json({ ok: true });
  }
  if (res === "starred" && M === "GET") return json((await db.prepare(`SELECT m.id, m.contact_id, m.direction, m.body, m.type, m.sent_at, c.name, c.phone
    FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.starred = 1 ORDER BY m.id DESC LIMIT 200`).all()).results);

  // ---- Search inside all messages ----
  if (res === "search" && M === "GET") {
    const term = (q.get("q") ?? "").trim();
    if (term.length < 2) return json([]);
    return json((await db.prepare(`SELECT m.id, m.contact_id, m.direction, m.body, m.sent_at, c.name, c.phone FROM messages m JOIN contacts c ON c.id = m.contact_id
      WHERE m.body LIKE ? ESCAPE '\\' ORDER BY m.id DESC LIMIT 100`).bind(`%${term.replace(/[\\%_]/g, "\\$&")}%`).all()).results);
  }

  // ---- Audit log (admins) ----
  if (res === "audit" && M === "GET") {
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    const w: string[] = [], a: unknown[] = [];
    if (q.get("user")) { w.push("a.user_email = ?"); a.push(q.get("user")); }
    if (q.get("action")) { w.push("a.action = ?"); a.push(q.get("action")); }
    const rows = (await db.prepare(`SELECT a.id, a.contact_id, c.name AS contact_name, a.user_email, a.action, a.detail, a.created_at FROM activity a LEFT JOIN contacts c ON c.id = a.contact_id
      ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY a.id DESC LIMIT 500`).bind(...a).all<any>()).results;
    if (q.get("format") === "csv") {
      const esc = (v: unknown) => { let s = String(v ?? ""); if (/^[=+\-@]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
      const csv = ["time,user,action,contact,detail", ...rows.map((r) => [r.created_at, r.user_email, r.action, r.contact_name ?? r.contact_id, r.detail].map(esc).join(","))].join("\n");
      return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="audit-log.csv"' } });
    }
    return json(rows);
  }

  // ---- QR code (SVG, generated locally) ----
  if (res === "qr" && M === "GET") {
    const text = q.get("text") ?? "";
    if (!text || text.length > 1000) return json({ error: "text required (max 1000 chars)" }, 400);
    return new Response(await QRCode.toString(text, { type: "svg", margin: 1 }), { headers: { "content-type": "image/svg+xml" } });
  }
  return null;
}
