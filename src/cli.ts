// Usage: node dist/cli.js migrate | create-admin <email> <password> [admin|agent]
import "dotenv/config";
import { createEnv } from "./nest/env.provider.js";
import { hashPassword } from "./crypto.js";

const [cmd, email, pw, role = "admin"] = process.argv.slice(2);
const env = createEnv(); // applies migrations
if (cmd === "create-admin") {
  if (!email || !pw || pw.length < 12) { console.error("email and a 12+ character password required"); process.exit(1); }
  await env.DB.prepare("INSERT INTO admin_users (email, password_hash, role) VALUES (?, ?, ?) ON CONFLICT(email) DO UPDATE SET password_hash = excluded.password_hash, role = excluded.role, disabled = 0")
    .bind(email.toLowerCase(), await hashPassword(pw), role === "admin" ? "admin" : "reviewer").run();
  console.log(`User ${email} ready (${role}).`);
} else if (cmd !== "migrate") { console.error("Commands: migrate | create-admin <email> <password> [admin|agent]"); process.exit(1); }
else console.log("Migrations up to date.");
