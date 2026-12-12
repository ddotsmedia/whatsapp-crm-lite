import "reflect-metadata";
import "dotenv/config";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { SwaggerModule } from "@nestjs/swagger";
import helmet from "helmet";
import { AppModule } from "./nest/app.module.js";
import { openApiDoc } from "./nest/openapi.js";

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, logger: ["error", "warn", "log"] });
  app.use(helmet({ contentSecurityPolicy: { directives: { "script-src": ["'self'"], "img-src": ["'self'", "data:"], "connect-src": ["'self'", "ws:", "wss:"] } } }));

  // Behind a reverse proxy (Caddy/nginx), use the real client IP for rate limits. Example: TRUST_PROXY=1
  if (process.env.TRUST_PROXY) app.set("trust proxy", /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);

  SwaggerModule.setup("docs", app, openApiDoc as any);
  app.enableShutdownHooks();
  const port = Number(process.env.PORT || 8787);
  await app.listen(port, process.env.HOST || "127.0.0.1");
  new Logger("CRM").log(`WhatsApp CRM running on http://localhost:${port} (API docs: /docs)`);
}
bootstrap();
