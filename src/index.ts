import { Env, json } from "./env";
import { handleWebhook } from "./webhook";
import { currentUser, login, logout } from "./auth";
import { adminApi } from "./admin";
import { publicApi } from "./connectors";
import { runDue } from "./auto";

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/webhook") return handleWebhook(req, env, ctx);
    if (url.pathname.startsWith("/api/")) {
      runDue(env, ctx);
      // CSRF: session cookie is SameSite=Strict and every mutation must be a JSON request or carry X-Requested-With (both force a CORS preflight).
      if (!["GET", "DELETE"].includes(req.method) && !(req.headers.get("content-type") ?? "").startsWith("application/json") && req.headers.get("x-requested-with") !== "crm")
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
    runDue(env, ctx, true);
  },
};
