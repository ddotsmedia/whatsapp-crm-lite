import { tempLogin } from "../account.js";
import { All, Controller, Get, Inject, Post, Req, Res } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request as ExReq, Response as ExRes } from "express";
import { ENV, ctx } from "./env.provider.js";
import { STAFF_BODY, headRequest, toWebRequest, sendWebResponse } from "./bridge.js";
import { handleWebhook } from "../webhook.js";
import { currentUser, login, logout } from "../auth.js";
import { allProviders, oauth, signup, signupEnabled } from "../signup.js";
import { adminApi } from "../admin.js";
import { publicApi } from "../connectors.js";
import { runDue } from "../auto.js";
import { payPublic } from "../round7.js";
import { agentReply, teamRoute, telegramWebhook } from "../respond.js";
import { autoAssign } from "../engage.js";
import { leadForm, webchat } from "../sleek.js";
import { bookingPage } from "../kommo.js";
import { mcp as mcpHandler, socialWebhook, storeWebhook } from "../wati.js";
import { json } from "../env.js";
import { bus } from "./events.js";
import { enqueueEnrich } from "../advanced/enrich.js";

/** CSRF: session cookie is SameSite=Strict and mutations must be JSON or carry X-Requested-With (both force a CORS preflight). */
const csrfOk = (r: Request) => ["GET", "DELETE", "HEAD"].includes(r.method) || (r.headers.get("content-type") ?? "").startsWith("application/json") || r.headers.get("x-requested-with") === "crm";

@Controller()
export class WebhookController {
  constructor(@Inject(ENV) private env: any) {}
  @All("webhook")
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async webhook(@Req() req: ExReq, @Res() res: ExRes) {
    const r = await handleWebhook(await toWebRequest(req), this.env, ctx);
    if (req.method === "POST" && r.status === 200) { bus.emit("inbox", { type: "message" }); enqueueEnrich(); }
    await sendWebResponse(res, r);
  }
  /** Payment link page (demo checkout in test mode) and Stripe webhook. */
  @All("pay/*path")
  async pay(@Req() req: ExReq, @Res() res: ExRes) { const r = await toWebRequest(req); await sendWebResponse(res, await payPublic(r, this.env, new URL(r.url).pathname.slice(5).split("/").filter(Boolean))); }
  /** Telegram bot webhook (TELEGRAM_ENABLED=1 + TELEGRAM_WEBHOOK_SECRET). */
  @Post("telegram/webhook")
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async telegram(@Req() req: ExReq, @Res() res: ExRes) {
    const t = await telegramWebhook(await toWebRequest(req), this.env, ctx);
    await sendWebResponse(res, t.res);
    if (!t.contactId) return;
    bus.emit("inbox", { type: "message" });
    if (!(await teamRoute(this.env, t.contactId, t.body ?? null))) await autoAssign(this.env, t.contactId);
    await agentReply(this.env, t.contactId, t.body ?? null, ctx).catch((e) => console.error("agent", e.message));
  }
  /** Instagram + Messenger webhook (META_SOCIAL_ENABLED=1). */
  @All("meta/webhook")
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async social(@Req() req: ExReq, @Res() res: ExRes) {
    const t = await socialWebhook(await toWebRequest(req), this.env, ctx);
    await sendWebResponse(res, t.res);
    for (const c of t.contacts) {
      bus.emit("inbox", { type: "message" });
      if (!(await teamRoute(this.env, c.id, c.body))) await autoAssign(this.env, c.id);
      await agentReply(this.env, c.id, c.body, ctx).catch((e) => console.error("agent", e.message));
    }
  }
  /** Shopify / WooCommerce order + cart webhooks (STORE_ENABLED=1). */
  @Post("store/webhook/:platform")
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async store(@Req() req: ExReq, @Res() res: ExRes) { await sendWebResponse(res, await storeWebhook(await toWebRequest(req), this.env, String(req.params.platform), ctx)); }
  /** MCP server for AI tools (MCP_ENABLED=1, API key). */
  @Post("mcp")
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async mcp(@Req() req: ExReq, @Res() res: ExRes) { await sendWebResponse(res, await mcpHandler(await toWebRequest(req), this.env, ctx)); }
  /** Website live chat for public/livechat.js (WEBCHAT_ENABLED=1). */
  @All("chat/:action")
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async chat(@Req() req: ExReq, @Res() res: ExRes) {
    const t = await webchat(await toWebRequest(req), this.env, String(req.params.action), ctx);
    await sendWebResponse(res, t.res);
    if (!t.contactId) return;
    bus.emit("inbox", { type: "message" });
    if (!(await teamRoute(this.env, t.contactId, t.body ?? null))) await autoAssign(this.env, t.contactId);
    await agentReply(this.env, t.contactId, t.body ?? null, ctx).catch((e) => console.error("agent", e.message));
  }
  /** Hosted web lead form (GET shows, POST saves). */
  @All("f/:slug")
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async form(@Req() req: ExReq, @Res() res: ExRes) { await sendWebResponse(res, await leadForm(await toWebRequest(req), this.env, String(req.params.slug), ctx)); }
  /** Public booking page (GET shows free slots, POST books). */
  @All("book/:slug")
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async book(@Req() req: ExReq, @Res() res: ExRes) { await sendWebResponse(res, await bookingPage(await toWebRequest(req), this.env, String(req.params.slug), ctx)); }
  @Get("health")
  health() { this.env.DB.prepare("SELECT 1").first(); return { ok: true, time: new Date().toISOString() }; }
}

@Controller("api")
export class AuthController {
  constructor(@Inject(ENV) private env: any) {}
  @Post("login")
  @Throttle({ default: { limit: 20, ttl: 60_000 } }) // brute-force protection
  async login(@Req() req: ExReq, @Res() res: ExRes) { const r = await toWebRequest(req); await sendWebResponse(res, csrfOk(r) ? await login(r, this.env) : json({ error: "json_required" }, 415)); }
  @Post("signup")
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async signup(@Req() req: ExReq, @Res() res: ExRes) { const r = await toWebRequest(req); await sendWebResponse(res, csrfOk(r) ? await signup(r, this.env) : json({ error: "json_required" }, 415)); }
  /** Public: which sign-up / social sign-in options the login page should show. */
  @Get("auth-options")
  authOptions() { return { signup: signupEnabled(this.env), providers: allProviders(this.env) }; }
  @Post("logout")
  async logout(@Req() req: ExReq, @Res() res: ExRes) { await sendWebResponse(res, await logout(await toWebRequest(req), this.env)); }
}

/** Social sign-in (OAuth): /auth/:provider starts, /auth/:provider/callback finishes (Apple posts the callback). */
@Controller("auth")
export class OAuthController {
  constructor(@Inject(ENV) private env: any) {}
  @Get("temp/:token")
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async temp(@Req() req: ExReq, @Res() res: ExRes) { await sendWebResponse(res, await tempLogin(await toWebRequest(req), this.env, String(req.params.token))); }
  @Get(":provider")
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async start(@Req() req: ExReq, @Res() res: ExRes) { await sendWebResponse(res, await oauth(await toWebRequest(req), this.env, String(req.params.provider), false)); }
  @All(":provider/callback")
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async callback(@Req() req: ExReq, @Res() res: ExRes) { await sendWebResponse(res, await oauth(await toWebRequest(req), this.env, String(req.params.provider), true)); }
}

@Controller("api")
export class AppApiController {
  constructor(@Inject(ENV) private env: any) {}
  /** Public REST API for other systems (API key auth). Documented at /docs. */
  @All("v1/*path")
  async v1(@Req() req: ExReq, @Res() res: ExRes) {
    const r = await toWebRequest(req);
    if (!csrfOk(r)) return sendWebResponse(res, json({ error: "json_required" }, 415));
    await sendWebResponse(res, await publicApi(r, this.env, new URL(r.url).pathname.slice(8).split("/").filter(Boolean), ctx));
  }
  /** Team app API (session cookie auth). */
  @All("*path")
  async api(@Req() req: ExReq, @Res() res: ExRes) {
    const user = await currentUser(headRequest(req), this.env); // before reading the body: only staff may send large ones
    if (!user) return sendWebResponse(res, json({ error: "unauthorized" }, 401));
    runDue(this.env, ctx);
    const r = await toWebRequest(req, STAFF_BODY);
    if (!csrfOk(r)) return sendWebResponse(res, json({ error: "json_required" }, 415));
    const out = await adminApi(r, this.env, user, new URL(r.url).pathname.slice(5).split("/").filter(Boolean), ctx);
    if (r.method !== "GET" && out.status < 400 && !r.url.endsWith("/typing")) bus.emit("inbox", { type: "change" });
    await sendWebResponse(res, out);
  }
}
