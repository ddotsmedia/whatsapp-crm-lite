import { Env, json } from "./env";
import { handleWebhook } from "./webhook";
import { currentUser, login, logout } from "./auth";
import { adminApi } from "./admin";

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/webhook") return handleWebhook(req, env);
    if (url.pathname === "/jobs.json" && req.method === "GET") {
      // Public feed of jobs published to the built-in board. Only reviewed public fields.
      const { results } = await env.DB.prepare(`SELECT id, title, company_name, location, category, job_type, experience, description,
          salary_min, salary_max, salary_currency, public_contact_email, public_contact_phone, application_url, closing_date, approved_at
        FROM job_submissions WHERE status = 'published' AND published_job_id LIKE 'internal-%' ORDER BY id DESC LIMIT 200`).all();
      return json(results, 200, { "cache-control": "public, max-age=60", "access-control-allow-origin": "*" });
    }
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
