// Sends a signed fake WhatsApp webhook to a local dev server, so you can test without Meta.
// Usage: node scripts/send-test-message.mjs "Accountant required, ABC Trading, Dubai, AED 4000-5000, hr@abc.example" [from_user_id]
// Reads META_APP_SECRET and ALLOWED_PHONE_NUMBER_IDS from .dev.vars. URL defaults to http://localhost:8787.
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
const vars = Object.fromEntries(readFileSync(".dev.vars", "utf8").split(/\r?\n/).filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]));
const [text = "Driver wanted in Sharjah, call 0501234567", user = "AE.TEST1"] = process.argv.slice(2);
const pnid = (vars.ALLOWED_PHONE_NUMBER_IDS || "").split(",")[0];
const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages", value: {
  metadata: { phone_number_id: pnid }, contacts: [{ user_id: user, profile: { name: "Test Employer " + user } }],
  messages: [{ id: "wamid.test." + randomUUID(), from_user_id: user, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] } }] }] });
const res = await fetch((process.env.URL || "http://localhost:8787") + "/webhook", { method: "POST", body,
  headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + createHmac("sha256", vars.META_APP_SECRET).update(body).digest("hex") } });
console.log(res.status, await res.text());
