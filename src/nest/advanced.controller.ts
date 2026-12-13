import { Controller, Get, Inject, Param, Post, Req, Res } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request as ExReq, Response as ExRes } from "express";
import { ENV } from "./env.provider.js";
import { toWebRequest, sendWebResponse } from "./bridge.js";
import { currentUser } from "../auth.js";
import { json } from "../env.js";
import { cfg } from "../advanced/config.js";
import { extractLead, summarize } from "../advanced/ai.js";
import { counters } from "../advanced/metrics.js";
import { stats } from "../advanced/queue.js";

/** Optional AI helper: conversation summary and lead extraction. Returns 501 unless AI_ENABLED=1 and AI_API_KEY are set. */
@Controller("api/advanced")
export class AdvancedController {
  constructor(@Inject(ENV) private env: any) {}
  private async auth(req: ExReq, res: ExRes) {
    const r = await toWebRequest(req);
    if (!(await currentUser(r, this.env))) { await sendWebResponse(res, json({ error: "unauthorized" }, 401)); return false; }
    return true;
  }
  @Get("status")
  async status(@Req() req: ExReq, @Res() res: ExRes) {
    if (!(await this.auth(req, res))) return;
    res.json({ ai: cfg.aiEnabled, transcribe: cfg.transcribe, ocr: cfg.ocr, media_archive: cfg.mediaArchive, storage: cfg.storage, metrics: cfg.metrics, queue: stats.backend });
  }
  @Post("contacts/:id/:kind")
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async ai(@Param("id") id: string, @Param("kind") kind: string, @Req() req: ExReq, @Res() res: ExRes) {
    if (req.headers["x-requested-with"] !== "crm" && !(req.headers["content-type"] ?? "").startsWith("application/json")) return res.status(415).json({ error: "json_required" });
    if (!(await this.auth(req, res))) return;
    if (!["summary", "extract"].includes(kind)) return res.status(404).json({ error: "not_found" });
    if (!cfg.aiEnabled) return res.status(501).json({ error: "ai_disabled", hint: "Set AI_ENABLED=1 and AI_API_KEY in .env" });
    const msgs = ((await this.env.DB.prepare("SELECT direction, body, transcript FROM (SELECT * FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT 60) ORDER BY id").bind(Number(id)).all()).results as any[]);
    if (!msgs.length) return res.status(404).json({ error: "no_messages" });
    counters.ai++;
    try { res.json(kind === "summary" ? { summary: await summarize(msgs) } : { lead: await extractLead(msgs) }); }
    catch (e: any) { res.status(502).json({ error: "ai_failed", detail: String(e?.message ?? e).slice(0, 300) }); }
  }
}
