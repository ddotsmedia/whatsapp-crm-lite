import "reflect-metadata";
import "dotenv/config";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { createRequire } from "node:module";
import express from "express";
import helmet from "helmet";
import { AppModule } from "./nest/app.module.js";
import { openApiDoc } from "./nest/openapi.js";
import { ENV, ROOT } from "./nest/env.provider.js";
import { join } from "node:path";
import { cfg } from "./advanced/config.js";
import { recordHttp, render } from "./advanced/metrics.js";
import { als, cookieSlug, currentSlug, workspaceEnv, wsCookie } from "./workspaces.js";

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, logger: ["error", "warn", "log"] });
  // Workspaces: /w/<slug>/... (public links, API v1) or the wcl_ws cookie (admin panel) pick the workspace database.
  app.use(async (req: any, res: any, next: any) => {
    const m = /^\/w\/([a-z0-9-]+)(\/.*)?$/.exec(req.path);
    if (m && (!m[2] || /^\/admin\/?$/.test(m[2]))) return (await workspaceEnv(m[1])) ? (res.setHeader("set-cookie", wsCookie(m[1])), res.redirect(302, "/admin/")) : res.status(404).end();
    const slug = m ? m[1] : cookieSlug(req.headers.cookie);
    const e = slug ? await workspaceEnv(slug) : null;
    if (m && !e) return res.status(404).end();
    if (m) req.url = req.url.slice(m[1].length + 3) || "/";
    e ? als.run(e, next) : next();
  });
  app.use(helmet({ contentSecurityPolicy: { directives: { "script-src": ["'self'"], "img-src": ["'self'", "data:", "https:"], "media-src": ["'self'", "blob:"], "connect-src": ["'self'", "ws:", "wss:"] } } }));
  // Embeddable scripts are loaded by other websites, so they must not be same-origin only.
  app.use(["/widget.js", "/livechat.js"], (_req: any, res: any, next: any) => { res.setHeader("Cross-Origin-Resource-Policy", "cross-origin"); next(); });

  // Public vs admin URLs. Admin panel: /admin (optionally only on ADMIN_HOST, e.g. admin.example.com).
  // Public: / (features page), /f/:slug (lead forms), /book/:slug (booking pages), /chat/* (live chat), /widget.js, /livechat.js, webhooks, /api/v1 (API keys).
  const adminHost = (process.env.ADMIN_HOST || "").toLowerCase();
  const isAdminHost = (req: any) => !adminHost || String(req.hostname || "").toLowerCase() === adminHost;
  const adminOnly = /^\/(admin(\/|$)|index\.html$|docs(\/|$)|realtime\/|auth\/|api\/(?!v1\/))/;
  app.use((req: any, res: any, next: any) => (adminHost && !isAdminHost(req) && adminOnly.test(req.path) ? res.status(404).end() : next()));
  app.use(/^\/$/, (req: any, res: any, next: any) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (adminHost && isAdminHost(req)) return res.redirect(302, "/admin/");
    res.sendFile("home.html", { root: join(ROOT, "public") });
  });
  // Lets the admin panel show public links (forms, widget) on the public domain when it differs.
  app.use("/public-config.js", (_req: any, res: any) => { const pub = JSON.stringify((process.env.PUBLIC_URL || "").replace(/\/$/, "")), ws = currentSlug(); res.type("js").send(ws ? `window.CRM_PUBLIC_URL=(${pub}||location.origin)+${JSON.stringify("/w/" + ws)};window.CRM_WORKSPACE=${JSON.stringify(ws)};` : `window.CRM_PUBLIC_URL=${pub};`); });

  // Behind a reverse proxy (Caddy/nginx), use the real client IP for rate limits. Example: TRUST_PROXY=1
  if (process.env.TRUST_PROXY) app.set("trust proxy", /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);

  // Prometheus metrics at /metrics (METRICS_ENABLED=1; optional METRICS_TOKEN bearer auth).
  if (cfg.metrics) {
    app.use((req: any, res: any, next: any) => { res.on("finish", () => recordHttp(req.method, req.path, res.statusCode)); next(); });
    const env = app.get(ENV);
    app.use("/metrics", async (req: any, res: any) => {
      if (!cfg.metricsToken && req.headers["x-forwarded-for"]) return res.status(404).end(); // no token: only for scrapers inside the server
      if (cfg.metricsToken && req.headers.authorization !== `Bearer ${cfg.metricsToken}`) return res.status(401).end();
      res.type("text/plain; version=0.0.4").send(await render(env));
    });
  }

  // API docs: Swagger UI static files (no build tools shipped) + the hand-written OpenAPI document.
  const uiDir = createRequire(import.meta.url)("swagger-ui-dist").getAbsoluteFSPath();
  app.use("/docs/ui", express.static(uiDir, { index: false }));
  app.use("/docs/init.js", (_req: any, res: any) => res.type("js").send(`window.onload=()=>{window.ui=SwaggerUIBundle({url:"/docs/openapi.json",dom_id:"#swagger-ui"})}`));
  app.use("/docs/openapi.json", (_req: any, res: any) => res.json(openApiDoc));
  app.use(/^\/docs\/?$/, (_req: any, res: any) => res.type("html").send(`<!doctype html><html><head><meta charset="utf-8"><title>Ddotscrm API</title>
<link rel="stylesheet" href="/docs/ui/swagger-ui.css"></head><body><div id="swagger-ui"></div><script src="/docs/ui/swagger-ui-bundle.js"></script><script src="/docs/init.js"></script></body></html>`));
  app.enableShutdownHooks();
  const port = Number(process.env.PORT || 8787);
  await app.listen(port, process.env.HOST || "127.0.0.1");
  new Logger("CRM").log(`Ddotscrm running on http://localhost:${port} (public: /, admin: /admin, API docs: /docs)`);
}
bootstrap();
