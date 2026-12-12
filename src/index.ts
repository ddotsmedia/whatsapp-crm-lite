import { Env, json } from "./env";
import { handleWebhook } from "./webhook";
import { currentUser, login, logout } from "./auth";
import { adminApi } from "./admin";
import { deliverDue, processBroadcasts, publicApi } from "./connectors";

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/webhook") return handleWebhook(req, env, ctx);
    if (url.pathname.startsWith("/api/")) {
      // CSRF: session cookie is SameSite=Strict and every mutation must be a JSON request (forces CORS preflight).
      if (!["GET", "DELETE"].includes(req.method) && !(req.headers.get("content-type") ?? "").startsWith("application/json"))
        return json({ error: "json_required" }, 415);
      if (url.pathname.startsWith("/api/v1/")) return publicApi(req, env, url.pathname.slice(8).split("/").filter(Boolean), ctx);
      if (url.pathname === "/api/login" && req.method === "POST") return login(req, env);
      if (url.pathname === "/api/logout" && req.method === "POST") return logout(req, env);
      const user = await currentUser(req, env);
      if (!user) return json({ error: "unauthorized" }, 401);
      return adminApi(req, env, user, url.pathname.slice(5).split("/").filter(Boolean), ctx);
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(_e: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(Promise.all([deliverDue(env), processBroadcasts(env, ctx)]));
  },
};
