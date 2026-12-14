import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ScheduleModule } from "@nestjs/schedule";
import { ServeStaticModule } from "@nestjs/serve-static";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { join } from "node:path";
import { ENV, ROOT, createEnv } from "./env.provider.js";
import { AppApiController, AuthController, OAuthController, WebhookController } from "./controllers.js";
import { envProxy, initWorkspaces } from "../workspaces.js";
import { RealtimeGateway } from "./realtime.gateway.js";
import { JobsService } from "./jobs.service.js";
import { AdvancedController } from "./advanced.controller.js";

@Module({
  imports: [
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: Number(process.env.RATE_LIMIT_PER_MIN || 1200) }]),
    // Admin panel (index.html) lives at /admin; "/" is the public features page (see main.ts). No catch-all SPA fallback.
    ServeStaticModule.forRoot({ rootPath: join(ROOT, "public"), renderPath: "/admin{/*path}", serveStaticOptions: { index: false }, exclude: ["/api/{*path}", "/webhook", "/docs/{*path}", "/realtime/{*path}", "/pay/{*path}", "/telegram/{*path}", "/metrics"] }),
  ],
  controllers: [WebhookController, AuthController, OAuthController, AdvancedController, AppApiController],
  providers: [{ provide: ENV, useFactory: () => { const b = createEnv(); initWorkspaces(b); return envProxy(b); } }, RealtimeGateway, JobsService, { provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
