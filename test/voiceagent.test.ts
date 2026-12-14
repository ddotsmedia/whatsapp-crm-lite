import { afterEach, describe, expect, it, vi } from "vitest";
import { SqliteD1 } from "../src/db";
import { persist } from "../src/webhook";
import { voiceAgentApi } from "../src/voiceagent";
import { bus } from "../src/nest/events";

const SDP = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n";
class FakeWS { static last: FakeWS; sent: any[] = []; onmessage: any; onclose: any; onerror: any; constructor(public url: string) { FakeWS.last = this; } send(d: string) { this.sent.push(JSON.parse(d)); } }
afterEach(() => { vi.unstubAllGlobals(); delete process.env.AI_API_KEY; bus.removeAllListeners("call"); });
describe("AI voice agent", () => {
  it("answers an incoming WhatsApp call through the realtime API and keeps the transcript", async () => {
    process.env.AI_API_KEY = "k";
    const DB = new SqliteD1(":memory:"); DB.migrate("migrations");
    DB.db.exec("INSERT INTO contacts (phone_number_id, wa_user_id, phone, name) VALUES ('P1', '9715', '9715', 'Ana'); INSERT INTO kb_articles (title, body) VALUES ('Hours', 'Open 9-6')");
    const env = { DB, ALLOWED_PHONE_NUMBER_IDS: "P1", ALLOWED_WABA_IDS: "", GRAPH_API_VERSION: "v23.0", WHATSAPP_ACCESS_TOKEN: "t", SEND_MODE: "live", CALLING_ENABLED: "1", VOICE_AGENT_ENABLED: "1" } as any;
    await voiceAgentApi(new Request("http://x/api/voice-agent", { method: "PUT", body: JSON.stringify({ mode: "always" }) }), env, { role: "admin" } as any, ["voice-agent"]);
    const meta: any[] = []; let rt: any = null;
    vi.stubGlobal("WebSocket", FakeWS);
    vi.stubGlobal("fetch", async (u: string, o: any) => {
      if (String(u).endsWith("/realtime/calls")) { rt = { session: JSON.parse(o.body.get("session")), sdp: o.body.get("sdp") }; return new Response(SDP + "a=answer\r\n", { headers: { location: "/v1/realtime/calls/rtc_123" } }); }
      meta.push(JSON.parse(o.body)); return new Response("{}");
    });
    await persist(env, { entry: [{ id: "W", changes: [{ field: "calls", value: { metadata: { phone_number_id: "P1" }, calls: [{ id: "wacid.9", from: "9715", event: "connect", direction: "USER_INITIATED", session: { sdp_type: "offer", sdp: SDP } }] } }] }] });
    expect(rt.sdp).toBe(SDP);
    expect(rt.session.instructions).toContain("Open 9-6");
    expect(meta.map((m) => m.action)).toEqual(["pre_accept", "accept"]);
    expect(meta[1].session.sdp).toContain("a=answer");
    expect(DB.db.prepare("SELECT status, by_user, ai_call_id FROM calls").get()).toEqual({ status: "in_progress", by_user: "ai-agent", ai_call_id: "rtc_123" });
    expect(FakeWS.last.url).toContain("call_id=rtc_123");
    await FakeWS.last.onmessage({ data: JSON.stringify({ type: "conversation.item.input_audio_transcription.completed", transcript: "Are you open today?" }) });
    await FakeWS.last.onmessage({ data: JSON.stringify({ type: "response.output_audio_transcript.done", transcript: "Yes, 9 to 6." }) });
    await FakeWS.last.onmessage({ data: JSON.stringify({ type: "response.function_call_arguments.done", name: "create_callback", call_id: "fc1", arguments: JSON.stringify({ reason: "wants a quote" }) }) });
    expect(DB.db.prepare("SELECT title FROM tasks").get().title).toBe("Call back: wants a quote");
    await FakeWS.last.onclose();
    expect(DB.db.prepare("SELECT body FROM internal_notes").get().body).toContain("Customer: Are you open today?\nAI: Yes, 9 to 6.");
  });
});
