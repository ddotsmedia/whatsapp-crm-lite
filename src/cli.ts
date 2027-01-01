// Usage: node dist/cli.js migrate | create-admin <email> <password> [admin|agent] | backup <file.sqlite>
import "dotenv/config";
import { createEnv } from "./nest/env.provider.js";
import { hashPassword } from "./crypto.js";

const [cmd, email, pw, role = "admin"] = process.argv.slice(2);
const env = createEnv(); // applies migrations
if (cmd === "create-admin") {
  if (!email || !pw || pw.length < 12) { console.error("email and a 12+ character password required"); process.exit(1); }
  await env.DB.prepare("INSERT INTO admin_users (email, password_hash, role) VALUES (?, ?, ?) ON CONFLICT(email) DO UPDATE SET password_hash = excluded.password_hash, role = excluded.role, disabled = 0, pending = 0")
    .bind(email.toLowerCase(), await hashPassword(pw), role === "admin" ? "admin" : "reviewer").run();
  await env.DB.prepare("DELETE FROM admin_sessions WHERE user_id = (SELECT id FROM admin_users WHERE email = ?)").bind(email.toLowerCase()).run(); // sign out everywhere
  console.log(`User ${email} ready (${role}).`);
} else if (cmd === "backup") {
  if (!email) { console.error("backup <file.sqlite> required"); process.exit(1); }
  await env.DB.prepare("VACUUM INTO ?").bind(email).run(); // consistent copy while the app keeps running
  console.log(`Backup written to ${email}`);
} else if (cmd !== "migrate") { console.error("Commands: migrate | create-admin <email> <password> [admin|agent] | backup <file.sqlite>"); process.exit(1); }
else console.log("Migrations up to date.");
