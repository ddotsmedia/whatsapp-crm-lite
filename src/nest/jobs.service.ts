import { backupAll, forEachWorkspace } from "../workspaces.js";
import { Inject, Injectable } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { ENV, ctx } from "./env.provider.js";
import { runDue } from "../auto.js";
import { setupEnrich, enqueueEnrich } from "../advanced/enrich.js";
import { start as startQueue } from "../advanced/queue.js";

/** Background jobs: scheduled messages, sequences, connector retries and broadcasts. */
@Injectable()
export class JobsService {
  constructor(@Inject(ENV) private env: any) { setupEnrich(env); startQueue(); this.backup(); }
  /** Daily database copies (also once at start), only when BACKUP_DIR is set. */
  @Cron("0 30 1 * * *")
  backup() { const dir = process.env.BACKUP_DIR; if (dir) void backupAll(dir).catch((e) => console.error("backup", e.message)); }
  @Cron("*/20 * * * * *")
  tick() { forEachWorkspace((e) => runDue(e, ctx, true)); }
  /** Catch-up for media that arrived while the app was down (no-op unless a media feature is on). */
  @Cron("0 */5 * * * *")
  enrich() { enqueueEnrich(); }
}
