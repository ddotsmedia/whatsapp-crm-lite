import { afterEach, describe, expect, it, vi } from "vitest";
import { SqliteD1 } from "../src/db";
import { adminApi } from "../src/admin";
import { assignWaiting, closeQuiet, parseLatLng } from "../src/chat";
import { autoAssign } from "../src/engage";
import { assignTeam } from "../src/respond";
import { sendToContact } from "../src/send";
import { opusSamples, toOggOpus } from "../src/voice";
import { handleWebhook, persist } from "../src/webhook";

let pending: Promise<any>[] = [];
const ctx = { waitUntil: (p: any) => pending.push(p) } as any;
function setup(extra = {}) {
  const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
  const env = { DB, ALLOWED_PHONE_NUMBER_IDS: "PN1", ALLOWED_WABA_IDS: "W", STAGES: "new", GRAPH_API_VERSION: "v24.0", WHATSAPP_ACCESS_TOKEN: "t", WEBHOOK_VERIFY_TOKEN: "vt", META_APP_SECRET: "s", ...extra } as any;
  DB.db.exec(`INSERT INTO admin_users (email, password_hash, role) VALUES ('ann@x.co', 'x', 'admin'), ('bob@x.co', 'x', 'reviewer');
    INSERT INTO contacts (phone_number_id, wa_user_id, phone, name) VALUES ('PN1', '971500000001', '971500000001', 'Sara'), ('PN1', '971500000002', '971500000002', 'Omar')`);
  const ann = { id: 1, email: "ann@x.co", role: "admin" } as any, bob = { id: 2, email: "bob@x.co", role: "reviewer" } as any;
  const call = async (u: any, method: string, path: string, body?: any) => {
    const r = await adminApi(new Request(`https://crm.test/api/${path}`, { method, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined }), env, u, path.split("/"), ctx);
    await Promise.all(pending.splice(0)); return { status: r.status, body: (await r.json()) as any };
  };
  return { DB, env, ann, bob, call, one: (sql: string) => DB.db.prepare(sql).get() as any, exec: (sql: string) => DB.db.exec(sql) };
}
const msg = (id: string, x: any) => ({ id, from: "971500000001", timestamp: String(Math.floor(Date.now() / 1000)), ...x });
const event = (messages: any[], pn = "PN1") => ({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: pn }, messages } }] }] });
const mockMeta = (reply: (u: string) => any = () => ({ messages: [{ id: `wamid.${Math.random()}` }] })) => {
  const calls: { url: string; body: any }[] = [];
  vi.stubGlobal("fetch", async (url: string, i: any = {}) => { calls.push({ url: String(url), body: typeof i.body === "string" ? JSON.parse(i.body) : i.body }); return Response.json(String(url).endsWith("/media") ? { id: "MEDIA1" } : reply(String(url))); });
  return calls;
};
afterEach(() => { vi.unstubAllGlobals(); pending = []; });

describe("reactions, quotes, ticks and locations", () => {
  it("keeps reactions on their message and never as a new message", async () => {
    const { env, one, ann, call } = setup({ SEND_MODE: "live" });
    await persist(env, event([msg("wamid.a", { type: "text", text: { body: "hi" } })]), ctx);
    const calls = mockMeta();
    const id = one("SELECT id FROM messages WHERE wa_message_id = 'wamid.a'").id;
    expect((await call(ann, "POST", `messages/${id}/react`, { emoji: "👍" })).status).toBe(200);
    expect(calls[0].body).toMatchObject({ to: "971500000001", type: "reaction", reaction: { message_id: "wamid.a", emoji: "👍" } });
    expect((await call(ann, "POST", `messages/${id}/react`, { emoji: "nope" })).status).toBe(400);
    const sent = await sendToContact(env, 1, { text: "yo", reply_to: id }, { label: "t" });
    expect(calls.at(-1)!.body.context).toEqual({ message_id: "wamid.a" });
    const wa = one(`SELECT wa_message_id AS w FROM messages WHERE id = ${sent.id}`).w, n = one("SELECT COUNT(*) AS n FROM messages").n;
    await persist(env, event([msg("wamid.r", { type: "reaction", reaction: { message_id: wa, emoji: "❤️" } })]), ctx);
    expect(one(`SELECT reaction_in AS r FROM messages WHERE id = ${sent.id}`).r).toBe("❤️");
    await persist(env, event([msg("wamid.r2", { type: "reaction", reaction: { message_id: wa } })]), ctx);
    expect(one(`SELECT reaction_in AS r FROM messages WHERE id = ${sent.id}`).r).toBeNull();
    expect(one("SELECT COUNT(*) AS n FROM messages").n).toBe(n);
  });
  it("sends blue ticks once per new message, typing on demand, and nothing when switched off or in test mode", async () => {
    const { env, ann, call, exec } = setup({ SEND_MODE: "live" });
    await persist(env, event([msg("wamid.a", { type: "text", text: { body: "hi" } })]), ctx);
    const calls = mockMeta(() => ({ success: true }));
    await call(ann, "GET", "contacts/1"); await call(ann, "GET", "contacts/1");
    expect(calls.map((c) => c.body)).toEqual([{ messaging_product: "whatsapp", status: "read", message_id: "wamid.a" }]);
    await call(ann, "POST", "contacts/1/typing"); expect(calls[1].body.typing_indicator).toEqual({ type: "text" });
    exec("INSERT INTO settings (key, value) VALUES ('read_receipts', '0')"); await call(ann, "POST", "contacts/1/typing");
    exec("DELETE FROM settings WHERE key = 'read_receipts'"); env.SEND_MODE = "simulate"; await call(ann, "POST", "contacts/1/typing");
    expect(calls.length).toBe(2);
  });
  it("saves received locations and quotes, asks for a location and sends ours", async () => {
    const { env, ann, call, one } = setup({ SEND_MODE: "live" });
    await persist(env, event([msg("wamid.l", { type: "location", context: { id: "wamid.q" }, location: { latitude: 24.45, longitude: 54.37, name: "Mall" } })]), ctx);
    expect(one("SELECT body, latitude, longitude, reply_to_wa_id AS q FROM messages WHERE wa_message_id = 'wamid.l'")).toMatchObject({ body: "📍 Mall", latitude: 24.45, longitude: 54.37, q: "wamid.q" });
    const calls = mockMeta();
    expect((await call(ann, "POST", "contacts/1/location", { ask: true })).status).toBe(200);
    expect(calls[0].body.interactive).toMatchObject({ type: "location_request_message", action: { name: "send_location" } });
    expect((await call(ann, "POST", "contacts/1/location", {})).status).toBe(422);
    await call(ann, "PUT", "settings", { biz_location: "24.4539, 54.3773", biz_name: "Shop" });
    await call(ann, "POST", "contacts/1/location", {});
    expect(calls.at(-1)!.body.location).toEqual({ latitude: 24.4539, longitude: 54.3773, name: "Shop" });
    expect(parseLatLng("95, 10")).toBeNull();
  });
});

describe("voice notes", () => {
  // Minimal WebM: EBML header, unknown-size segment and cluster, one Opus track, three 20 ms packets.
  const b = (...x: number[]) => x, str = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const packets = [[0x78, 1, 2], [0x78, ...Array(300).fill(7)], [0x78, 9]];
  const block = (p: number[]) => { const n = p.length + 4; return [0xa3, 0x40 | (n >> 8), n & 255, 0x81, 0, 0, 0x80, ...p]; };
  const track = [...b(0x86, 0x86), ...str("A_OPUS")];
  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67, 1, ...Array(7).fill(255), 0x16, 0x54, 0xae, 0x6b, 0x80 | (track.length + 2), 0xae, 0x80 | track.length, ...track, 0x1f, 0x43, 0xb6, 0x75, 1, ...Array(7).fill(255), ...packets.flatMap(block)]);
  it("turns a browser recording into Ogg/Opus and sends it as a voice message", async () => {
    const ogg = toOggOpus(webm)!, text = new TextDecoder("latin1").decode(ogg);
    expect(text.startsWith("OggS")).toBe(true); expect(text).toContain("OpusHead"); expect(ogg[28 + 9]).toBe(1);
    const last = text.lastIndexOf("OggS"); expect(new DataView(ogg.buffer).getUint32(last + 6, true)).toBe(3 * 960);
    expect(opusSamples(new Uint8Array([0x78]))).toBe(960); expect(toOggOpus(new Uint8Array(100))).toBeNull();
    const { env, ann, call, one } = setup({ SEND_MODE: "live" });
    await persist(env, event([msg("wamid.a", { type: "text", text: { body: "hi" } })]), ctx);
    const calls = mockMeta(), fd = new FormData(); fd.append("file", new File([webm], "voice", { type: "audio/webm" }));
    expect((await call(ann, "POST", "contacts/1/voice", fd)).status).toBe(200);
    expect(calls[0].body.get("type")).toBe("audio/ogg; codecs=opus");
    expect(calls[1].body).toMatchObject({ type: "audio", audio: { id: "MEDIA1", voice: true } });
    expect(one("SELECT type, media_id FROM messages ORDER BY id DESC")).toEqual({ type: "audio", media_id: "MEDIA1" });
  });
});

describe("staff availability", () => {
  it("skips off-duty and full staff, then hands out waiting chats", async () => {
    const { env, one, exec, call, ann, bob } = setup();
    exec("INSERT INTO settings (key, value) VALUES ('auto_assign', '1'); UPDATE admin_users SET available = 0 WHERE id = 1; UPDATE admin_users SET max_open = 1 WHERE id = 2");
    await autoAssign(env, 1); expect(one("SELECT assigned_to AS a FROM contacts WHERE id = 1").a).toBe(2);
    await autoAssign(env, 2); expect(one("SELECT assigned_to AS a, waiting_assign AS w FROM contacts WHERE id = 2")).toEqual({ a: null, w: 1 });
    expect((await call(bob, "PATCH", "staff/1", { available: true })).status).toBe(403);
    expect((await call(bob, "PATCH", "staff/2", { max_open: 9 })).status).toBe(403);
    expect((await call(ann, "PATCH", "staff/1", { available: true })).status).toBe(200);
    expect(one("SELECT assigned_to AS a, waiting_assign AS w FROM contacts WHERE id = 2")).toEqual({ a: 1, w: 0 });
    exec("INSERT INTO teams (id, name) VALUES (5, 'Sales'); INSERT INTO team_members (team_id, user_id) VALUES (5, 2)");
    await assignTeam(env, 2, 5); expect(one("SELECT assigned_to AS a, waiting_assign AS w FROM contacts WHERE id = 2")).toEqual({ a: null, w: 1 });
    exec("UPDATE admin_users SET max_open = 0"); await assignWaiting(env); expect(one("SELECT assigned_to AS a FROM contacts WHERE id = 2").a).toBe(2);
  });
});

describe("closing quiet chats", () => {
  it("closes only chats our team answered last, sends the last message once and keeps the chat closed", async () => {
    const { env, one, exec, DB } = setup();
    const old = new Date(Date.now() - 5 * 3600e3).toISOString();
    exec("INSERT INTO settings (key, value) VALUES ('autoclose_hours', '4'), ('autoclose_message', 'Bye for now'), ('csat_enabled', '1')");
    DB.db.prepare("UPDATE contacts SET last_inbound_at = ?1, last_message_at = ?1").run(old);
    const add = DB.db.prepare("INSERT INTO messages (contact_id, phone_number_id, wa_message_id, direction, type, body, sent_by, sent_at) VALUES (?, 'PN1', ?, ?, 'text', 'x', ?, ?)");
    add.run(1, "a", "in", null, old); add.run(1, "b", "out", 2, old); add.run(2, "c", "in", null, old); add.run(2, "d", "out", null, old); // contact 2 only got a bot reply
    await closeQuiet(env, ctx); await closeQuiet(env, ctx);
    expect(one("SELECT closed FROM contacts WHERE id = 1").closed).toBe(1); expect(one("SELECT closed FROM contacts WHERE id = 2").closed).toBe(0);
    expect(one("SELECT COUNT(*) AS n FROM messages WHERE body = 'Bye for now'").n).toBe(1);
  });
  it("stays closed after the survey is sent", async () => {
    const { one, exec, call, ann } = setup();
    exec("INSERT INTO settings (key, value) VALUES ('csat_enabled', '1'); UPDATE contacts SET last_inbound_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
    await call(ann, "PATCH", "contacts/1", { closed: true });
    expect(one("SELECT closed FROM contacts WHERE id = 1").closed).toBe(1); expect(one("SELECT COUNT(*) AS n FROM messages").n).toBe(1);
  });
});

describe("setup and health", () => {
  it("records webhook health, reports Meta problems and syncs templates with the number's own token", async () => {
    const { env, ann, bob, call } = setup({ WHATSAPP_ACCESS_TOKEN: "", ALLOWED_WABA_IDS: "" });
    await handleWebhook(new Request("https://crm.test/webhook?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=1"), env, ctx);
    await handleWebhook(new Request("https://crm.test/webhook", { method: "POST", body: "{}" }), env, ctx);
    expect((await call(bob, "GET", "setup")).status).toBe(403);
    await call(ann, "PATCH", "numbers/PN1", { waba_id: "777", access_token: "own" });
    const s = (await call(ann, "GET", "setup")).body;
    expect(Object.keys(s.health).sort()).toEqual(["bad_signature", "verified"]); expect(s).toMatchObject({ live: false, wabas: ["777"], numbers: [{ id: "PN1", has_token: true }] });
    expect(JSON.stringify(s)).not.toContain('"own"');
    const calls = mockMeta((u) => u.includes("subscribed_apps") ? { data: [] } : u.includes("debug_token") ? { data: { expires_at: 1900000000 } } : u.includes("message_templates") ? { data: [{ id: "1", name: "hello", language: "en", status: "APPROVED", category: "UTILITY", components: [] }] }
      : { verified_name: "Shop", status: "PENDING", quality_rating: "GREEN", health_status: { can_send_message: "BLOCKED", entities: [{ errors: [{ error_description: "No payment method." }] }] } });
    const c = (await call(ann, "POST", "setup/check")).body;
    expect(c.numbers[0].ok).toBe(false); expect(c.numbers[0].problems.join(" ")).toMatch(/pending.*No payment method/); expect(c.numbers[0].warnings[0]).toMatch(/2030-03-17/); expect(c.wabas).toEqual([{ waba: "777", subscribed: false }]);
    expect((await call(ann, "POST", "templates/sync")).body.synced).toBe(1); expect(calls.at(-1)!.url).toContain("/777/message_templates");
    expect((await call(ann, "POST", "setup/register", { id: "PN1", pin: "12" })).status).toBe(400);
  });
});
