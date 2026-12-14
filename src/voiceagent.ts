import { Env, json } from "./env.js";
import { User } from "./auth.js";
import { cfg } from "./advanced/config.js";
import { graph } from "./calling.js";
import { bus } from "./nest/events.js";

/**
 * AI voice agent for WhatsApp calls. The customer's WebRTC offer from Meta is handed to the OpenAI Realtime API
 * (POST /realtime/calls), whose SDP answer goes back to Meta, so audio flows directly between WhatsApp and the
 * model: no media passes through this server. A server-side "sideband" WebSocket on the same call collects the
 * transcript and lets the agent book a callback (creates a task) when a person is needed.
 * Needs VOICE_AGENT_ENABLED=1, AI_API_KEY (OpenAI), CALLING_ENABLED=1 and SEND_MODE=live for real calls.
 */
const get = async (env: Env, k: string) => (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(k).first<{ value: string }>())?.value;
const put = (env: Env, k: string, v: string) => env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, v).run();
const DEFAULT_PROMPT = "You are the friendly phone assistant of this business. Keep answers short and natural. Answer from the business facts below. If you can't help, or the caller asks for a person, call create_callback and tell them a team member will call back.";
export async function vaSettings(env: Env) {
  return { mode: (await get(env, "voice_agent_mode")) || "off", delay: Number((await get(env, "voice_agent_delay")) ?? 20), voice: (await get(env, "voice_agent_voice")) || "marin",
    prompt: (await get(env, "voice_agent_prompt")) || DEFAULT_PROMPT, available: env.VOICE_AGENT_ENABLED === "1" && !!cfg.aiKey };
}
const realtimeModel = (env: Env) => String(env.VOICE_AGENT_MODEL || "gpt-realtime");

/** Called when a customer's call starts ringing. */
export async function maybeVoiceAgent(env: Env, callId: number) {
  const s = await vaSettings(env);
  if (!s.available || s.mode === "off") return;
  if (s.mode === "always") return void (await answerWithAgent(env, callId).catch((e) => console.error("voice agent", e.message)));
  setTimeout(() => answerWithAgent(env, callId, true).catch((e) => console.error("voice agent", e.message)), Math.max(5, s.delay) * 1000).unref?.();
}

export async function answerWithAgent(env: Env, callId: number, onlyIfRinging = false) {
  const db = env.DB, call = await db.prepare("SELECT k.*, c.name FROM calls k LEFT JOIN contacts c ON c.id = k.contact_id WHERE k.id = ?").bind(callId).first<any>();
  if (!call?.sdp_offer || call.status !== "ringing") return null;
  const s = await vaSettings(env);
  const kb = (await db.prepare("SELECT title, body FROM kb_articles ORDER BY id DESC LIMIT 30").all<any>().catch(() => ({ results: [] as any[] }))).results;
  const instructions = `${s.prompt}\n\nCaller: ${call.name || "unknown"}\n\nBusiness facts:\n${kb.map((a: any) => `# ${a.title}\n${a.body}`).join("\n\n").slice(0, 12000) || "(none)"}`;
  const session = { type: "realtime", model: realtimeModel(env), instructions, audio: { input: { transcription: { model: "gpt-4o-mini-transcribe" } }, output: { voice: s.voice } },
    tools: [{ type: "function", name: "create_callback", description: "Ask a team member to call the customer back.", parameters: { type: "object", properties: { reason: { type: "string" } }, required: ["reason"] } }] };
  const fd = new FormData(); fd.set("sdp", call.sdp_offer); fd.set("session", JSON.stringify(session));
  const r = await fetch(`${cfg.aiBase}/realtime/calls`, { method: "POST", headers: { authorization: `Bearer ${cfg.aiKey}` }, body: fd, signal: AbortSignal.timeout(15000) });
  const answer = await r.text();
  if (!r.ok || !answer.startsWith("v=0")) throw new Error(`realtime ${r.status}: ${answer.slice(0, 200)}`);
  const aiCall = (r.headers.get("location") ?? "").split("/").pop() || null;
  // Claim the call atomically so a human answering at the same moment wins cleanly.
  const claimed = await db.prepare("UPDATE calls SET status = 'in_progress', by_user = 'ai-agent', sdp_answer = ?, ai_call_id = ?, answered_at = datetime('now') WHERE id = ? AND status = 'ringing' RETURNING id").bind(answer, aiCall, callId).first();
  if (!claimed) return null;
  if (env.SEND_MODE === "live" && call.wa_call_id) for (const a of ["pre_accept", "accept"]) {
    const m = await graph(env, call.phone_number_id, { call_id: call.wa_call_id, action: a, session: { sdp_type: "answer", sdp: answer } });
    if (!m.ok) throw new Error(m.error);
  }
  bus.emit("call", { type: "taken", id: callId, by: "ai-agent" });
  if (aiCall) sideband(env, callId, call.contact_id, aiCall);
  return { ai_call_id: aiCall };
}

/** Server-side control channel for the AI call: transcript + callback tool. */
function sideband(env: Env, callId: number, contactId: number | null, aiCall: string) {
  const WS: any = (globalThis as any).WebSocket; if (!WS) return;
  const ws = new WS(`${cfg.aiBase.replace(/^http/, "ws")}/realtime?call_id=${encodeURIComponent(aiCall)}`, { headers: { authorization: `Bearer ${cfg.aiKey}` } });
  const lines: string[] = [], db = env.DB;
  const flush = () => db.prepare("UPDATE calls SET transcript = ? WHERE id = ?").bind(lines.join("\n").slice(-20000), callId).run();
  ws.onmessage = async (ev: any) => {
    let e: any; try { e = JSON.parse(String(ev.data)); } catch { return; }
    if (e.type === "conversation.item.input_audio_transcription.completed" && e.transcript) { lines.push(`Customer: ${e.transcript.trim()}`); await flush(); }
    else if (e.type === "response.output_audio_transcript.done" && e.transcript) { lines.push(`AI: ${e.transcript.trim()}`); await flush(); }
    else if (e.type === "response.function_call_arguments.done" && e.name === "create_callback") {
      let reason = ""; try { reason = String(JSON.parse(e.arguments || "{}").reason ?? ""); } catch {}
      await db.prepare("INSERT INTO tasks (contact_id, title, due_at, created_by) VALUES (?, ?, datetime('now', '+1 hour'), 'ai-agent')").bind(contactId, `Call back: ${reason || "customer asked for a person"}`.slice(0, 200)).run();
      ws.send(JSON.stringify({ type: "conversation.item.create", item: { type: "function_call_output", call_id: e.call_id, output: JSON.stringify({ ok: true }) } }));
      ws.send(JSON.stringify({ type: "response.create" }));
    }
  };
  ws.onclose = async () => {
    if (contactId && lines.length) await db.prepare("INSERT INTO internal_notes (contact_id, user_email, body) VALUES (?, 'ai-agent', ?)").bind(contactId, `📞 AI voice agent call\n${lines.join("\n")}`.slice(0, 8000)).run();
  };
  ws.onerror = () => {};
}

export async function voiceAgentApi(req: Request, env: Env, user: User, path: string[]): Promise<Response | null> {
  if (path[0] !== "voice-agent") return null;
  if (req.method === "GET") return json(await vaSettings(env));
  if (req.method === "PUT" && user.role === "admin") {
    const b = (((await req.json().catch(() => ({}))) ?? {}) as Record<string, any>);
    if (["off", "always", "unanswered"].includes(b.mode)) await put(env, "voice_agent_mode", b.mode);
    if (b.delay != null) await put(env, "voice_agent_delay", String(Math.min(120, Math.max(5, Number(b.delay) || 20))));
    if (b.voice) await put(env, "voice_agent_voice", String(b.voice).slice(0, 30));
    if (b.prompt != null) await put(env, "voice_agent_prompt", String(b.prompt).slice(0, 4000));
    return json({ ok: true });
  }
  return json({ error: "not_found" }, 404);
}
