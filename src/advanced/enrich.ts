import { tokenFor } from "../numbers.js";
import { cfg } from "./config.js";
import { storage } from "./storage.js";
import { ocr, transcribe } from "./ai.js";
import { add, register } from "./queue.js";
import { bus } from "../nest/events.js";
import { counters } from "./metrics.js";

/** Background processing of inbound attachments: archive to storage, transcribe voice notes, OCR images. Each step has its own flag. */
export function setupEnrich(env: any) {
  register("enrich", async () => {
    const rows = (await env.DB.prepare(`SELECT id, phone_number_id, media_id, media_mime, type FROM messages WHERE direction = 'in' AND media_id IS NOT NULL AND enriched_at IS NULL ORDER BY id LIMIT 10`).all()).results as any[];
    for (const m of rows) {
      const token = await tokenFor(env, m.phone_number_id);
      const set: Record<string, string | null> = {};
      const audio = /^audio\//.test(m.media_mime ?? "") || m.type === "audio", image = /^image\//.test(m.media_mime ?? "");
      if (token && (cfg.mediaArchive || (audio && cfg.transcribe) || (image && cfg.ocr))) {
        const auth = { authorization: `Bearer ${token}` };
        const meta = (await (await fetch(`https://graph.facebook.com/${env.GRAPH_API_VERSION}/${encodeURIComponent(m.media_id)}`, { headers: auth })).json()) as any;
        if (meta?.url && Number(meta.file_size ?? 0) <= 20_000_000) {
          const f = await fetch(meta.url, { headers: auth });
          if (!f.ok) throw new Error(`media download ${f.status}`); // retried by the queue
          const buf = Buffer.from(await f.arrayBuffer()), mime = meta.mime_type || m.media_mime || "application/octet-stream";
          if (cfg.mediaArchive) { const key = `${new Date().toISOString().slice(0, 7)}/${m.id}-${m.media_id}`; await storage().put(key, buf, mime); set.media_key = key; counters.mediaStored++; }
          if (audio && cfg.transcribe) { set.transcript = (await transcribe(buf, mime)).slice(0, 10000); counters.transcribed++; }
          if (image && cfg.ocr) { set.ocr_text = (await ocr(buf, mime)).slice(0, 10000) || null; counters.ocr++; }
        }
      }
      const cols = Object.keys(set);
      await env.DB.prepare(`UPDATE messages SET ${cols.map((c) => `${c} = ?, `).join("")}enriched_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(...cols.map((c) => set[c]), m.id).run();
      if (cols.length) bus.emit("inbox", { type: "enriched", id: m.id });
    }
    if (rows.length === 10) add("enrich");
  });
}

/** Called after each accepted webhook. No-op unless one of the media features is on. */
export const enqueueEnrich = () => { if (cfg.enrich) add("enrich"); };
