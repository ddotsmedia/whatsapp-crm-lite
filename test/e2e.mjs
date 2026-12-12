// Local end-to-end check against `wrangler dev`. Run: npm run e2e
import { spawn, execSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { rmSync, mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const SECRET = "test-app-secret", BASE = "http://127.0.0.1:8799";
const WIN = process.platform === "win32";
rmSync(".wrangler/e2e", { recursive: true, force: true });
execSync("npx wrangler d1 migrations apply whatsapp-crm-lite --local --persist-to .wrangler/e2e", { stdio: "ignore" });
const admin = execSync("node scripts/create-admin.mjs admin@test.local long-test-password admin").toString();
execSync(`npx wrangler d1 execute whatsapp-crm-lite --local --persist-to .wrangler/e2e --command "${WIN ? admin.trim() : admin.replace(/"/g, '\\"').replace(/\$/g, "\\$")}"`, { stdio: "ignore" });
const vars = { META_APP_SECRET: SECRET, WEBHOOK_VERIFY_TOKEN: "vt", ALLOWED_PHONE_NUMBER_IDS: "PN1", ALLOWED_WABA_IDS: "" };
mkdirSync(".wrangler/e2e", { recursive: true });
writeFileSync(".wrangler/e2e/test.env", Object.entries(vars).map(([k, v]) => `${k}=${v}`).join("\n"));
const dev = spawn("npx", ["wrangler", "dev", "--port", "8799", "--persist-to", ".wrangler/e2e", "--env-file", ".wrangler/e2e/test.env"], { stdio: "ignore", detached: !WIN, shell: WIN });
const stop = () => { try { WIN ? execSync(`taskkill /pid ${dev.pid} /T /F`, { stdio: "ignore" }) : process.kill(-dev.pid); } catch {} };

try {
  for (let i = 0; i < 60; i++) { try { await fetch(BASE + "/"); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
  const hook = (payload, secret = SECRET) => {
    const raw = JSON.stringify(payload);
    return fetch(BASE + "/webhook", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + createHmac("sha256", secret).update(raw).digest("hex") } });
  };
  const evt = (pnid, messages, contacts = []) => ({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages", value: { metadata: { phone_number_id: pnid }, contacts, messages } }] }] });
  const text = (id, body, extra = {}) => ({ id, timestamp: "1765530000", type: "text", text: { body }, ...extra });

  assert.equal(await (await fetch(BASE + "/webhook?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=42")).text(), "42");
  assert.equal((await fetch(BASE + "/webhook?hub.mode=subscribe&hub.verify_token=no&hub.challenge=42")).status, 403);

  const m1 = evt("PN1", [text("wamid.1", "Accountant required, ABC Trading, Dubai, AED 4,000-5,000, hr@abc.example")], [{ wa_id: "971500000001", user_id: "AE.1", profile: { name: "ABC HR" } }]);
  m1.entry[0].changes[0].value.messages[0].from = "971500000001"; m1.entry[0].changes[0].value.messages[0].from_user_id = "AE.1";
  assert.equal((await hook(m1, "wrong")).status, 401, "bad signature rejected");
  const [a, b] = await Promise.all([hook(m1), hook(m1)]); // concurrent duplicate delivery
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal((await hook(evt("OTHER", [text("wamid.x", "Driver needed")]))).status, 200);
  assert.equal((await hook(evt("PN1", [text("wamid.2", "Driver wanted in Sharjah", { from_user_id: "AE.2" })], [{ user_id: "AE.2", profile: { username: "driverco" } }]))).status, 200, "BSUID-only sender");
  const statusOnly = evt("PN1", undefined); statusOnly.entry[0].changes[0].value = { metadata: { phone_number_id: "PN1" }, statuses: [{ id: "s" }] };
  assert.equal((await hook(statusOnly)).status, 200);

  assert.equal((await fetch(BASE + "/api/contacts")).status, 401, "API requires login");
  const loginAs = async (email, password) => {
    const r = await fetch(BASE + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
    assert.equal(r.status, 200, "login " + email);
    const cookie = r.headers.get("set-cookie").split(";")[0];
    return (p, method = "GET", body) => fetch(BASE + "/api/" + p, { method, headers: { cookie, "content-type": "application/json" }, body: body && JSON.stringify(body) }).then(async (x) => ({ status: x.status, body: await x.json() }));
  };
  const api = await loginAs("admin@test.local", "long-test-password");

  let list = (await api("contacts")).body.items;
  assert.equal(list.length, 2, "one conversation per allowed sender");
  const abc = list.find((x) => x.name === "ABC HR");
  assert.ok(abc && list.some((x) => x.username === "driverco" && x.phone === null), "BSUID-only contact kept without phone");
  assert.equal(abc.unread, 1, "duplicate deliveries stored once");
  assert.equal((await api("contacts?unread=1")).body.items.length, 2);
  const detail = (await api(`contacts/${abc.id}`)).body;
  assert.equal(detail.messages.length, 1);
  assert.equal((await api("contacts?unread=1")).body.items.length, 1, "opening marks read");

  assert.equal((await api(`contacts/${abc.id}`, "PATCH", { stage: "bogus" })).status, 400);
  assert.equal((await api(`contacts/${abc.id}`, "PATCH", { stage: "qualified", company: "ABC Trading", assigned_to: 1 })).status, 200);
  assert.equal((await api(`contacts/${abc.id}/tags`, "POST", { name: "VIP" })).status, 200);
  await api(`contacts/${abc.id}/tags`, "POST", { name: "VIP" }); // idempotent
  const me = (await api("me")).body;
  const vip = me.tags.find((t) => t.name === "VIP");
  assert.equal(me.tags.length, 1);
  assert.deepEqual((await api(`contacts?tag=${vip.id}&stage=qualified&assigned=me&q=trading`)).body.items.map((x) => x.id), [abc.id], "combined filters");
  assert.equal((await api("contacts?stage=lost")).body.items.length, 0);

  assert.equal((await api("users", "POST", { email: "agent@test.local", password: "agent-password-1", role: "reviewer" })).status, 200);
  const agent = await loginAs("agent@test.local", "agent-password-1");
  assert.equal((await agent("contacts")).body.items.length, 2, "agent sees inbox");
  assert.equal((await agent("users", "POST", { email: "x@y.z", password: "xxxxxxxxxxxxxx" })).status, 403, "agent can't manage users");
  assert.equal((await agent(`tags/${vip.id}`, "DELETE")).status, 403);
  await agent(`contacts/${abc.id}`, "PATCH", { blocked: true }); // ignored for agents
  assert.equal((await api(`contacts/${abc.id}`)).body.contact.blocked, 0, "agent can't block");
  assert.equal((await api(`contacts/${abc.id}`, "PATCH", { blocked: true })).status, 200);
  assert.equal((await api("contacts")).body.items.length, 1, "blocked hidden by default");
  assert.ok((await api(`contacts/${abc.id}`)).body.activity.length >= 3, "activity logged");
  console.log("e2e: all checks passed");
} finally { stop(); }
