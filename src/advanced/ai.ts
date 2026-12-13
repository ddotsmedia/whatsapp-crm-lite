import { cfg } from "./config.js";

/** OpenAI-compatible helpers (OpenAI, Azure-style proxies, Groq, OpenRouter, Ollama, LM Studio ...). Never called without a key. */
export async function chat(messages: unknown[], model = cfg.aiModel, jsonMode = false): Promise<string> {
  if (!cfg.aiKey) throw new Error("AI_API_KEY not set");
  const r = await fetch(`${cfg.aiBase}/chat/completions`, {
    method: "POST", headers: { authorization: `Bearer ${cfg.aiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model, messages, temperature: 0.2, ...(jsonMode ? { response_format: { type: "json_object" } } : {}) }),
  });
  const j = (await r.json().catch(() => ({}))) as any;
  if (!r.ok) throw new Error(j?.error?.message ?? `AI ${r.status}`);
  return String(j.choices?.[0]?.message?.content ?? "").trim();
}

const transcriptText = (msgs: { direction: string; body: string | null; transcript?: string | null }[]) =>
  msgs.map((m) => `${m.direction === "in" ? "Customer" : "Agent"}: ${m.body ?? m.transcript ?? ""}`).join("\n").slice(-12000);

export const summarize = (msgs: any[]) => chat([
  { role: "system", content: "Summarize this WhatsApp customer conversation for a CRM in 3-5 short bullet points: need, status, next step. Plain text." },
  { role: "user", content: transcriptText(msgs) },
]);

export async function extractLead(msgs: any[]) {
  const out = await chat([
    { role: "system", content: 'Extract lead details from this WhatsApp conversation. Reply with JSON only: {"name":null,"email":null,"company":null,"city":null,"interest":null,"budget":null,"urgency":"low|medium|high|null","suggested_stage":null,"suggested_tags":[]}. Use null when unknown; never invent.' },
    { role: "user", content: transcriptText(msgs) },
  ], cfg.aiModel, true);
  try { return JSON.parse(out); } catch { return { raw: out }; }
}

/** Whisper-style transcription via /audio/transcriptions. */
export async function transcribe(audio: Buffer, mime: string): Promise<string> {
  const fd = new FormData();
  fd.append("file", new Blob([new Uint8Array(audio)], { type: mime }), `voice.${mime.includes("ogg") ? "ogg" : mime.split("/")[1] || "bin"}`);
  fd.append("model", cfg.transcribeModel);
  const r = await fetch(`${cfg.aiBase}/audio/transcriptions`, { method: "POST", headers: { authorization: `Bearer ${cfg.aiKey}` }, body: fd });
  const j = (await r.json().catch(() => ({}))) as any;
  if (!r.ok) throw new Error(j?.error?.message ?? `transcribe ${r.status}`);
  return String(j.text ?? "").trim();
}

/** OCR through a vision-capable chat model. */
export const ocr = (img: Buffer, mime: string) => chat([{ role: "user", content: [
  { type: "text", text: "Transcribe all text visible in this image exactly. If there is no text, reply with an empty string." },
  { type: "image_url", image_url: { url: `data:${mime};base64,${img.toString("base64")}` } },
] }], cfg.ocrModel);
