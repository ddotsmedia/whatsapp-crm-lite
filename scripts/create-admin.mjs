// Usage: node scripts/create-admin.mjs <email> <password> [admin|reviewer]
// Prints SQL to run with: npx wrangler d1 execute whatsapp-crm-lite --remote --command "<sql>"
import { webcrypto as crypto } from "node:crypto";
const [email, pw, role = "admin"] = process.argv.slice(2);
if (!email || !pw || pw.length < 12) { console.error("email and a 12+ character password required"); process.exit(1); }
const hex = (b) => Buffer.from(b).toString("hex");
const salt = crypto.getRandomValues(new Uint8Array(16));
const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
const q = (s) => "'" + s.replace(/'/g, "''") + "'";
console.log(`INSERT INTO admin_users (email, password_hash, role) VALUES (${q(email.toLowerCase())}, ${q(`pbkdf2$100000$${hex(salt)}$${hex(bits)}`)}, ${q(role)});`);
