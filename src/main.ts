import "reflect-metadata";
import "dotenv/config";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { SwaggerModule } from "@nestjs/swagger";
import helmet from "helmet";
import { AppModule } from "./nest/app.module.js";
import { openApiDoc } from "./nest/openapi.js";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false, logger: ["error", "warn", "log"] });
  app.use(helmet({ contentSecurityPolicy: { directives: { "script-src": ["'self'"], "img-src": ["'self'", "data:"], "connect-src": ["'self'", "ws:", "wss:"] } } }));

  SwaggerModule.setup("docs", app, openApiDoc as any);
  app.enableShutdownHooks();
  const port = Number(process.env.PORT || 8787);
  await app.listen(port, process.env.HOST || "127.0.0.1");
  new Logger("CRM").log(`WhatsApp CRM running on http://localhost:${port} (API docs: /docs)`);
}
bootstrap();
