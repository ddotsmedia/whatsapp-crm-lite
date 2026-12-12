import { Inject, Injectable } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { ENV, ctx } from "./env.provider.js";
import { runDue } from "../auto.js";

/** Background jobs: scheduled messages, sequences, connector retries and broadcasts. */
@Injectable()
export class JobsService {
  constructor(@Inject(ENV) private env: any) {}
  @Cron("*/20 * * * * *")
  tick() { runDue(this.env, ctx, true); }
}
