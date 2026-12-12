// Local end-to-end check against `wrangler dev`. Run: npm run e2e
import { spawn, execSync } from "node:child_process";
import { createHmac } from "node:crypto";
import http from "node:http";
import { rmSync, mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const SECRET = "test-app-secret", BASE = "http://127.0.0.1:8799";
const imports = new Map(); // idempotency-key -> job id
const mock = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    assert.equal(req.headers.authorization, "Bearer mock-token");
    const key = req.headers["idempotency-key"];
    if (!imports.has(key)) imports.set(key, String(1000 + imports.size));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ job_id: imports.get(key), url: `https://jobs.example/jobs/${imports.get(key)}`, received: JSON.parse(b) }));
  });
}).listen(8798);

const WIN = process.platform === "win32";
rmSync(".wrangler/e2e", { recursive: true, force: true });
execSync("npx wrangler d1 migrations apply whatsapp-crm-lite --local --persist-to .wrangler/e2e", { stdio: "ignore" });
const admin = execSync("node scripts/create-admin.mjs admin@test.local long-test-password admin").toString();
execSync(`npx wrangler d1 execute whatsapp-crm-lite --local --persist-to .wrangler/e2e --command "${WIN ? admin.trim() : admin.replace(/"/g, '\\"').replace(/\$/g, "\\$")}"`, { stdio: "ignore" });
const vars = { META_APP_SECRET: SECRET, WEBHOOK_VERIFY_TOKEN: "vt", ALLOWED_PHONE_NUMBER_IDS: "PN1", ALLOWED_WABA_IDS: "", DEFAULT_TARGET: "ddotsjobs",
  PUBLISH_TARGETS: JSON.stringify([{ id: "ddotsjobs", type: "http", url: "http://127.0.0.1:8798/import", tokenSecret: "DDOTSJOBS_IMPORT_TOKEN" }]), DDOTSJOBS_IMPORT_TOKEN: "mock-token" };
mkdirSync(".wrangler/e2e", { recursive: true });
writeFileSync(".wrangler/e2e/test.env", Object.entries(vars).map(([k, v]) => `${k}=${v}`).join("\n"));
const dev = spawn("npx", ["wrangler", "dev", "--port", "8799", "--persist-to", ".wrangler/e2e", "--env-file", ".wrangler/e2e/test.env"], { stdio: "ignore", detached: !WIN, shell: WIN });
const stop = () => { try { WIN ? execSync(`taskkill /pid ${dev.pid} /T /F`, { stdio: "ignore" }) : process.kill(-dev.pid); } catch {} mock.close(); };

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

  assert.equal((await fetch(BASE + "/api/submissions")).status, 401, "admin API requires login");
  const login = await fetch(BASE + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin@test.local", password: "long-test-password" }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const api = (p, method = "GET", body) => fetch(BASE + "/api/" + p, { method, headers: { cookie, "content-type": "application/json" }, body: body && JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

  const list = (await api("submissions?status=pending")).body.items;
  assert.equal(list.length, 2, "one submission per unique allowed message");
  const acc = list.find((x) => x.title === "Accountant");
  assert.ok(acc && list.some((x) => x.title === "Driver"));
  assert.equal((await api(`submissions/${acc.id}/action`, "POST", { action: "reject" })).status, 422, "reject needs reason");
  assert.equal((await api(`submissions/${acc.id}`, "PATCH", { company_name: "ABC Trading LLC" })).status, 200);
  const [p1, p2] = await Promise.all([api(`submissions/${acc.id}/action`, "POST", { action: "approve" }), api(`submissions/${acc.id}/action`, "POST", { action: "approve" })]);
  assert.deepEqual([p1.status, p2.status].sort(), [200, 409], "double approval -> one publish");
  const pub = (await api(`submissions/${acc.id}`)).body.submission;
  assert.equal(pub.status, "published"); assert.equal(pub.published_job_id, "1000");
  assert.equal(imports.size, 1);
  assert.equal((await api(`submissions/${acc.id}/action`, "POST", { action: "publish" })).body.status, "conflict", "no republish");
  console.log("e2e: all checks passed");
} finally { stop(); }
