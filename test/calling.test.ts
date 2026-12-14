import { afterEach, describe, expect, it, vi } from "vitest";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";
import { callingApi } from "../src/calling";
import { bus } from "../src/nest/events";

const SDP = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n";
const mkEnv = (mode = "live") => {
  const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
  DB.db.exec("INSERT INTO contacts (phone_number_id, wa_user_id, phone, name) VALUES ('P1', '971500000001', '971500000001', 'Ana')");
  return { DB, ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "", GRAPH_API_VERSION: "v23.0", WHATSAPP_ACCESS_TOKEN: "t", SEND_MODE: mode, CALLING_ENABLED: "1" } as any;
};
const user = { id: 1, email: "a@x", role: "admin" } as any;
const call = async (env: any, method: string, path: string, body?: unknown) => {
  const r = await callingApi(new Request(`http://x/api/${path}`, { method, body: body ? JSON.stringify(body) : undefined }), env, user, path.split("/"));
  return { status: r!.status, body: (await r!.json()) as any };
};
const hook = (calls: any[]) => ({ entry: [{ id: "W", changes: [{ field: "calls", value: { metadata: { phone_number_id: "P1" }, calls } }] }] });
afterEach(() => { vi.unstubAllGlobals(); bus.removeAllListeners("call"); });

describe("WhatsApp calling", () => {
  it("rings on an incoming call, answers with pre_accept + accept, and ends", async () => {
    const env = mkEnv(), sent: any[] = [], events: any[] = [];
    vi.stubGlobal("fetch", async (_u: string, o: any) => { sent.push(JSON.parse(o.body)); return new Response("{}"); });
    bus.on("call", (e) => events.push(e));
    await persist(env, hook([{ id: "wacid.1", from: "971500000001", to: "P", event: "connect", direction: "USER_INITIATED", session: { sdp_type: "offer", sdp: SDP } }]));
    expect(events[0]).toMatchObject({ type: "incoming", contact_id: 1 });
    const id = events[0].id;
    expect((await call(env, "GET", "wacall/active")).body[0]).toMatchObject({ id, status: "ringing", name: "Ana" });
    expect((await call(env, "POST", `wacall/${id}/answer`, { sdp: SDP })).body.ok).toBe(true);
    expect(sent.map((s) => s.action)).toEqual(["pre_accept", "accept"]);
    expect(sent[1]).toMatchObject({ call_id: "wacid.1", session: { sdp_type: "answer" } });
    await persist(env, hook([{ id: "wacid.1", event: "terminate", status: "COMPLETED", duration: 42, direction: "USER_INITIATED", from: "971500000001" }]));
    expect(env.DB.db.prepare("SELECT status, seconds FROM calls").get()).toMatchObject({ status: "completed", seconds: 42 });
  });
  it("needs permission for outgoing calls, then connects and gets Meta's answer on the webhook", async () => {
    const env = mkEnv(), sent: any[] = [], events: any[] = [];
    vi.stubGlobal("fetch", async (_u: string, o: any) => { sent.push(JSON.parse(o.body)); return new Response(JSON.stringify({ calls: [{ id: "wacid.2" }] })); });
    bus.on("call", (e) => events.push(e));
    expect((await call(env, "POST", "wacall/start", { contact_id: 1, sdp: SDP })).body.need_permission).toBe(true);
    await call(env, "POST", "wacall/permission", { contact_id: 1 });
    expect(sent[0].interactive.type).toBe("call_permission_request");
    await persist(env, { entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "P1" }, contacts: [{ wa_id: "971500000001" }],
      messages: [{ id: "m1", from: "971500000001", timestamp: String(Math.floor(Date.now() / 1000)), type: "interactive", interactive: { type: "call_permission_reply", call_permission_reply: { response: "accept", is_permanent: true } } }] } }] }] });
    const r = await call(env, "POST", "wacall/start", { contact_id: 1, sdp: SDP });
    expect(r.body).toMatchObject({ ok: true, status: "calling" });
    expect(sent[1]).toMatchObject({ to: "971500000001", action: "connect", session: { sdp_type: "offer" } });
    await persist(env, hook([{ id: "wacid.2", to: "971500000001", event: "connect", direction: "BUSINESS_INITIATED", session: { sdp_type: "answer", sdp: SDP } }]));
    expect(events.at(-1)).toMatchObject({ type: "answered", id: r.body.id });
    expect((await call(env, "POST", `wacall/${r.body.id}/end`)).body.ok).toBe(true);
    expect(sent.at(-1)).toMatchObject({ call_id: "wacid.2", action: "terminate" });
  });
});
