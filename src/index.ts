import { Env, json } from "./env";
import { handleWebhook } from "./webhook";
import { currentUser, login, logout } from "./auth";
import { adminApi } from "./admin";

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/webhook") return handleWebhook(req, env);
    if (url.pathname.startsWith("/api/")) {
      // CSRF: session cookie is SameSite=Strict and every mutation must be a JSON request (forces CORS preflight).
      if (req.method !== "GET" && !(req.headers.get("content-type") ?? "").startsWith("application/json"))
        return json({ error: "json_required" }, 415);
      if (url.pathname === "/api/login" && req.method === "POST") return login(req, env);
      if (url.pathname === "/api/logout" && req.method === "POST") return logout(req, env);
      const user = await currentUser(req, env);
      if (!user) return json({ error: "unauthorized" }, 401);
      return adminApi(req, env, user, url.pathname.slice(5).split("/").filter(Boolean));
    }
    return env.ASSETS.fetch(req);
  },
};
