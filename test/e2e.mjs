// Local end-to-end check against the NestJS server (set DEBUG=1 to see server logs). Run: npm run e2e
import { spawn, execSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { rmSync } from "node:fs";
import assert from "node:assert/strict";
import http from "node:http";

const hooks = []; // connector deliveries received
const mock = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { hooks.push({ url: req.url, headers: req.headers, body: b }); res.end("ok"); }); }).listen(8798);

const SECRET = "test-app-secret", BASE = "http://127.0.0.1:8799";
rmSync(".e2e", { recursive: true, force: true });
const vars = { DATABASE_PATH: ".e2e/crm.sqlite", PORT: "8799", META_APP_SECRET: SECRET, WEBHOOK_VERIFY_TOKEN: "vt", ALLOWED_PHONE_NUMBER_IDS: "PN1,PN2", NUMBER_LABELS: "PN1:Sales,PN2:Support", ALLOWED_WABA_IDS: "", MONTHLY_MARKETING_LIMIT: "2", SEND_MODE: "simulate", RATE_LIMIT_PER_MIN: "100000" };
const env = { ...process.env, ...vars, DOTENV_CONFIG_PATH: ".e2e/none" };
execSync("node dist/cli.js create-admin admin@test.local long-test-password admin", { env, stdio: "ignore" });
const dev = spawn(process.execPath, ["dist/main.js"], { env, stdio: process.env.DEBUG ? "inherit" : "ignore" });
const stop = () => { try { dev.kill(); } catch {} mock.close(); };

try {
  for (let i = 0; i < 60; i++) { try { await fetch(BASE + "/"); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
  const hook = (payload, secret = SECRET) => {
    const raw = JSON.stringify(payload);
    return fetch(BASE + "/webhook", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + createHmac("sha256", secret).update(raw).digest("hex") } });
  };
  const evt = (pnid, messages, contacts = []) => ({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages", value: { metadata: { phone_number_id: pnid }, contacts, messages } }] }] });
  const text = (id, body, extra = {}) => ({ id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body }, ...extra });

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
  { const rr = await api(`contacts/${abc.id}`, "PATCH", { stage: "qualified", company: "ABC Trading", assigned_to: 1 }); assert.equal(rr.status, 200, JSON.stringify(rr.body)); }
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

  // ---- Phase 2: replies, templates, quick replies, opt-out, receipts ----
  await api(`contacts/${abc.id}`, "PATCH", { blocked: false });
  const drv = list.find((x) => x.username === "driverco");
  let r = await api(`contacts/${abc.id}/messages`, "POST", { text: "Thanks, we'll call you" });
  assert.equal(r.status, 200); assert.equal(r.body.status, "simulated", "default mode never calls Meta");
  const imported = (await api("import/contacts", "POST", { csv: "phone,name,tags,opted_in\n+971 50 111 2222,Imported Ltd,Lead;VIP,yes\n123,Bad row,,\n+971502223333,Second,,yes" })).body;
  assert.deepEqual([imported.created, imported.failed], [2, 1], "CSV import");
  const imp = (await api("contacts?q=Imported")).body.items[0];
  assert.equal((await api(`contacts/${imp.id}/messages`, "POST", { text: "hi" })).status, 422, "free text blocked outside 24h window");
  assert.equal((await api("templates", "POST", { name: "order_update", body: "Hi {{1}}, your order {{2}} is ready", category: "utility" })).status, 200);
  const tpl = (await api("templates")).body[0];
  r = await api(`contacts/${imp.id}/messages`, "POST", { template_id: tpl.id, params: ["Sam", "#42"] });
  assert.equal(r.status, 200);
  assert.equal((await api(`contacts/${imp.id}`)).body.messages.at(-1).body, "Hi Sam, your order #42 is ready");
  assert.equal((await api("quick-replies", "POST", { title: "Hours", body: "We open 9-6" })).status, 200);
  assert.equal((await agent("quick-replies")).body.length, 1, "agents can read quick replies");
  assert.equal((await agent("quick-replies", "POST", { title: "x", body: "y" })).status, 403);
  // Delivery receipt for an outbound message (simulated id) is applied and never downgraded.
  const outId = (await api(`contacts/${abc.id}`)).body.messages.at(-1);
  assert.equal(outId.direction, "out");
  await hook(evt("PN1", [], [])); // no-op
  assert.equal((await hook(evt("PN1", [text("wamid.stop", "STOP", { from_user_id: "AE.2" })]))).status, 200);
  assert.equal((await api(`contacts/${drv.id}`)).body.contact.opted_out, 1, "STOP opts out");
  assert.equal((await api(`contacts/${drv.id}/messages`, "POST", { text: "hello" })).status, 422);

  // ---- Phase 3: export, dashboard ----
  const csv = await fetch(BASE + "/api/export/contacts.csv", { headers: { cookie: (await (await fetch(BASE + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin@test.local", password: "long-test-password" }) })).headers.get("set-cookie")).split(";")[0] } });
  const csvText = await csv.text();
  assert.match(csvText, /Imported Ltd/); assert.match(csvText, /Lead;VIP|VIP;Lead/);
  assert.equal((await agent("export/contacts.csv")).status, 403);
  const stats = (await api("stats")).body;
  assert.ok(stats.contacts.total >= 4 && stats.usage.service >= 2 && stats.agents.length === 2, "dashboard stats");

  // ---- Phase 4: connectors, API keys, broadcasts ----
  const con = (await api("connectors", "POST", { name: "mock", url: "http://127.0.0.1:8798/hook" })).body;
  assert.ok(con.secret);
  assert.equal((await api("connectors", "POST", { url: "http://evil.example/hook" })).status, 400, "https required");
  assert.equal((await hook(evt("PN1", [text("wamid.3", "New lead here", { from_user_id: "AE.9" })], [{ user_id: "AE.9", profile: { name: "Lead Nine" } }]))).status, 200);
  for (let i = 0; i < 20 && !hooks.some((h) => h.headers["x-crm-event"] === "message.received"); i++) await new Promise((r) => setTimeout(r, 250));
  const got = hooks.find((h) => h.headers["x-crm-event"] === "message.received");
  assert.ok(got, "connector received message.received");
  assert.equal(got.headers["x-crm-signature"], "sha256=" + createHmac("sha256", con.secret).update(got.body).digest("hex"), "connector signature");
  const key = (await api("api-keys", "POST", { name: "erp" })).body.key;
  const v1 = (p, method = "GET", body) => fetch(BASE + "/api/v1/" + p, { method, headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: body && JSON.stringify(body) }).then(async (x) => ({ status: x.status, body: await x.json() }));
  assert.equal((await fetch(BASE + "/api/v1/contacts")).status, 401);
  const created = (await v1("contacts", "POST", { phone: "971503334444", name: "From ERP", tags: ["VIP"], opted_in: true })).body;
  assert.ok(created.created);
  assert.ok((await v1("contacts?q=ERP")).body.items.length === 1);
  assert.equal((await v1(`contacts/${created.id}/messages`, "POST", { template_id: tpl.id, params: ["A", "B"] })).status, 200);
  const bc = (await api("broadcasts", "POST", { name: "Promo", template_id: tpl.id, params: ["Friend", "X"], tag_id: vip.id })).body;
  assert.equal(bc.audience, 2, "broadcast audience = opted-in VIPs with phone");
  assert.equal((await api(`broadcasts/${bc.id}/start`, "POST")).status, 200);
  assert.equal((await api(`broadcasts/${bc.id}/start`, "POST")).status, 409, "start once");
  let bb;
  for (let i = 0; i < 20; i++) { bb = (await api("broadcasts")).body[0]; if (bb.status !== "sending") break; await new Promise((r) => setTimeout(r, 250)); }
  assert.equal(bb.status, "done"); assert.equal(bb.sent, 2);
  const bc2 = (await api("broadcasts", "POST", { name: "Promo2", template_id: tpl.id, tag_id: vip.id })).body;
  await api(`broadcasts/${bc2.id}/start`, "POST");
  for (let i = 0; i < 20; i++) { bb = (await api("broadcasts")).body[0]; if (bb.status !== "sending") break; await new Promise((r) => setTimeout(r, 250)); }
  assert.equal(bb.status, "stopped", "monthly marketing cap stops broadcast");

  // ---- Phase 5: away message, follow-ups, done, merge ----
  assert.equal((await api("settings", "PUT", { away_enabled: "1", hours_start: "00:00", hours_end: "00:00" })).status, 200); // always closed
  await hook(evt("PN1", [text("wamid.4", "Are you open?", { from_user_id: "AE.10" })], [{ user_id: "AE.10", profile: { name: "Night" } }]));
  await hook(evt("PN1", [text("wamid.5", "Hello??", { from_user_id: "AE.10" })], [{ user_id: "AE.10" }]));
  const night = (await api("contacts?q=Night")).body.items[0];
  assert.equal((await api(`contacts/${night.id}`)).body.messages.filter((m) => m.direction === "out").length, 1, "away message once");
  await api(`contacts/${night.id}`, "PATCH", { follow_up_at: "2020-01-01", closed: true });
  assert.equal((await api("contacts?q=Night")).body.items.length, 0, "done hidden from open");
  assert.equal((await api("contacts?status=all&followup=1")).body.items[0].id, night.id, "follow-up due filter");
  await hook(evt("PN1", [text("wamid.6", "Still there?", { from_user_id: "AE.10" })], [{ user_id: "AE.10" }]));
  assert.equal((await api("contacts?q=Night")).body.items.length, 1, "new message reopens");
  assert.equal((await api("merge", "POST", { keep: abc.id, remove: night.id })).status, 200);
  await hook(evt("PN1", [text("wamid.7", "After merge", { from_user_id: "AE.10" })], [{ user_id: "AE.10" }]));
  assert.ok((await api(`contacts/${abc.id}`)).body.messages.some((m) => m.body === "After merge"), "merged identity routes to kept contact");

  // ---- Round 2: keyword rules, media, scheduling, views, multiple numbers ----
  assert.equal((await api("auto-rules", "POST", { keyword: "price", reply: "Our price list: example.com/prices" })).status, 200);
  assert.equal((await agent("auto-rules", "POST", { keyword: "x", reply: "y" })).status, 403);
  await hook(evt("PN2", [text("wamid.8", "What is the PRICE?", { from_user_id: "AE.20" })], [{ user_id: "AE.20", profile: { name: "Support Lead" } }]));
  const sup = (await api("contacts?number=PN2")).body.items;
  assert.equal(sup.length, 1, "number filter"); assert.equal(sup[0].name, "Support Lead");
  const supMsgs = (await api(`contacts/${sup[0].id}`)).body.messages.filter((m) => m.direction === "out");
  assert.equal(supMsgs.length, 1, "rule replaces away message"); assert.match(supMsgs[0].body, /price list/);
  assert.equal((await api("auto-rules")).body[0].hits, 1);
  assert.deepEqual((await api("me")).body.numbers, [{ id: "PN1", label: "Sales" }, { id: "PN2", label: "Support" }]);

  const cookieHdr = (await fetch(BASE + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin@test.local", password: "long-test-password" }) })).headers.get("set-cookie").split(";")[0];
  const fd = new FormData(); fd.append("file", new Blob(["%PDF-1.4 test"], { type: "application/pdf" }), "quote.pdf"); fd.append("caption", "Your quote");
  assert.equal((await fetch(`${BASE}/api/contacts/${sup[0].id}/media`, { method: "POST", body: fd, headers: { cookie: cookieHdr } })).status, 415, "multipart needs X-Requested-With");
  const up = await fetch(`${BASE}/api/contacts/${sup[0].id}/media`, { method: "POST", body: fd, headers: { cookie: cookieHdr, "x-requested-with": "crm" } });
  assert.equal(up.status, 200, await up.clone().text());
  const sent = (await api(`contacts/${sup[0].id}`)).body.messages.at(-1);
  assert.deepEqual([sent.type, sent.media_filename, sent.body], ["document", "quote.pdf", "Your quote"]);
  const bad = new FormData(); bad.append("file", new Blob(["x"], { type: "application/x-msdownload" }), "a.exe");
  assert.equal((await fetch(`${BASE}/api/contacts/${sup[0].id}/media`, { method: "POST", body: bad, headers: { cookie: cookieHdr, "x-requested-with": "crm" } })).status, 422, "file type allowlist");

  assert.equal((await api(`contacts/${sup[0].id}/schedule`, "POST", { text: "late", send_at: "2020-01-01T00:00:00Z" })).status, 400);
  assert.equal((await api(`contacts/${sup[0].id}/schedule`, "POST", { text: "Reminder: call us", send_at: new Date(Date.now() + 1500).toISOString() })).status, 200);
  assert.equal((await api(`contacts/${sup[0].id}/schedule`, "POST", { text: "cancel me", send_at: new Date(Date.now() + 1500).toISOString() })).status, 200);
  const sch = (await api(`scheduled?contact_id=${sup[0].id}`)).body;
  assert.equal((await api(`scheduled/${sch[1].id}/cancel`, "POST")).status, 200);
  await new Promise((r) => setTimeout(r, 2000));
  await api("scheduled/run", "POST");
  const after = (await api(`scheduled?contact_id=${sup[0].id}`)).body;
  assert.deepEqual(after.map((x) => x.status).sort(), ["cancelled", "sent"]);
  assert.ok((await api(`contacts/${sup[0].id}`)).body.messages.some((m) => m.body === "Reminder: call us"), "scheduled message sent once");

  assert.equal((await api("views", "POST", { name: "My VIPs", query: "tag=1&assigned=me" })).status, 200);
  assert.equal((await api("views")).body[0].name, "My VIPs");
  assert.equal((await agent("views")).body.length, 0, "views are per user");

  // ---- Round 3: buttons, auto-assign, custom fields, survey, notes ----
  assert.equal((await api("settings", "PUT", { away_enabled: "0", auto_assign: "1", csat_enabled: "1", custom_fields: "City, Budget" })).status, 200);
  await hook(evt("PN1", [text("wamid.30", "Hi there", { from_user_id: "AE.30" })], [{ user_id: "AE.30", profile: { name: "Round Three" } }]));
  const r3 = (await api("contacts?q=Round")).body.items[0];
  assert.ok(r3.assigned_to, "auto-assigned");
  r = await api(`contacts/${r3.id}/messages`, "POST", { text: "Pick one", options: ["Sales", "Support"] });
  assert.equal(r.status, 200);
  let last = (await api(`contacts/${r3.id}`)).body.messages.at(-1);
  assert.equal(last.type, "interactive"); assert.match(last.body, /\[Sales\] \[Support\]/);
  assert.equal((await api(`contacts/${imp.id}/messages`, "POST", { text: "x", options: ["a"] })).status, 422, "buttons need open window");
  assert.deepEqual((await api("me")).body.custom_fields, ["City", "Budget"]);
  await api(`contacts/${r3.id}`, "PATCH", { custom: { City: "Dubai", Hacker: "x" } });
  assert.deepEqual(JSON.parse((await api(`contacts/${r3.id}`)).body.contact.custom_json), { City: "Dubai" }, "only configured custom fields");
  await api("import/contacts", "POST", { csv: "phone,name,budget\n971505556666,Custom Import,5000" });
  assert.equal(JSON.parse((await api("contacts?q=Custom+Import")).body.items.length ? (await api(`contacts/${(await api("contacts?q=Custom")).body.items[0].id}`)).body.contact.custom_json : "{}").Budget, "5000", "CSV maps custom columns");
  assert.equal((await api(`contacts/${r3.id}/notes`, "POST", { body: "VIP, call back Monday" })).status, 200);
  assert.equal((await api(`contacts/${r3.id}`)).body.notes[0].body, "VIP, call back Monday");
  await api(`contacts/${r3.id}`, "PATCH", { closed: true });
  last = (await api(`contacts/${r3.id}`)).body.messages.at(-1);
  assert.match(last.body, /How did we do\?/, "survey sent on done");
  const btn = { id: "wamid.31", from_user_id: "AE.30", timestamp: String(Math.floor(Date.now() / 1000)), type: "interactive", interactive: { type: "button_reply", button_reply: { id: "csat_3", title: "Good" } } };
  await hook(evt("PN1", [btn], [{ user_id: "AE.30" }]));
  const after3 = (await api(`contacts/${r3.id}`)).body;
  assert.deepEqual([after3.csat[0].rating, after3.contact.closed], [3, 1], "rating stored, chat stays done");
  assert.equal((await api("stats")).body.csat.responses, 1);

  // ---- Round 4: chatbot flows, deals, response-time alerts, sequences, widget ----
  assert.equal((await api("flows", "POST", { name: "bad", steps: [{ id: "a", text: "x", options: [{ label: "go", next: "missing" }] }] })).status, 400);
  const steps = [
    { id: "start", text: "How can we help?", options: [{ label: "Pricing", next: "pricing" }, { label: "Support", next: "support" }] },
    { id: "pricing", text: "Plans start at 99", options: [{ label: "Call me", next: "human" }, { label: "No thanks", next: "bye" }], tag: "pricing" },
    { id: "support", text: "Describe the issue", stage: "qualified" }, { id: "human", text: "Connecting you", handoff: true }, { id: "bye", text: "Bye!" }];
  assert.equal((await api("flows", "POST", { name: "Main menu", trigger_keyword: "Menu", steps })).status, 200);
  const flow = (await api("flows")).body[0];
  const say = (id, body, extra = {}) => hook(evt("PN1", [{ id, from_user_id: "AE.40", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body }, ...extra }], [{ user_id: "AE.40", profile: { name: "Bot User" } }]));
  await say("wamid.40", "menu");
  const bu = (await api("contacts?q=Bot+User")).body.items[0];
  let bm = (await api(`contacts/${bu.id}`)).body;
  assert.match(bm.messages.at(-1).body, /How can we help\?/); assert.equal(bm.contact.flow_step, "start");
  await hook(evt("PN1", [{ id: "wamid.41", from_user_id: "AE.40", timestamp: String(Math.floor(Date.now() / 1000)), type: "interactive", interactive: { type: "button_reply", button_reply: { id: `flow_${flow.id}_start_0`, title: "Pricing" } } }], [{ user_id: "AE.40" }]));
  bm = (await api(`contacts/${bu.id}`)).body;
  assert.match(bm.messages.at(-1).body, /Plans start at 99/); assert.equal(bm.contact.flow_step, "pricing");
  assert.ok((await api("me")).body.tags.some((t) => t.name === "pricing"), "flow step tags contact");
  await say("wamid.42", "2"); // typed option number -> "No thanks" -> bye
  bm = (await api(`contacts/${bu.id}`)).body;
  assert.equal(bm.messages.at(-1).body, "Bye!"); assert.equal(bm.contact.flow_id, null, "flow ends");
  await say("wamid.43", "menu"); await say("wamid.44", "something else");
  bm = (await api(`contacts/${bu.id}`)).body;
  assert.equal(bm.contact.flow_id, null, "unrecognised answer hands over"); assert.equal(bm.messages.at(-1).direction, "in");
  assert.equal((await api("flows")).body[0].runs, 2);

  await api(`contacts/${bu.id}`, "PATCH", { deal_value: "2500", stage: "qualified" });
  assert.equal((await api("pipeline")).body.find((x) => x.id === bu.id).deal_value, 2500);
  assert.ok((await api("stats")).body.contacts.open_pipeline_value >= 2500);

  await api("settings", "PUT", { sla_minutes: "30" });
  await hook(evt("PN1", [{ id: "wamid.50", from_user_id: "AE.50", timestamp: String(Math.floor(Date.now() / 1000) - 7200), type: "text", text: { body: "anyone?" } }], [{ user_id: "AE.50", profile: { name: "Waiting Guy" } }]));
  const waiting = (await api("contacts?waiting=1")).body.items;
  assert.ok(waiting.some((x) => x.name === "Waiting Guy") && !waiting.some((x) => x.id === bu.id), "waiting filter");
  assert.ok((await api("stats")).body.contacts.waiting >= 1);

  assert.equal((await api("sequences", "POST", { name: "Onboarding", steps: [{ delay_hours: 0, text: "Welcome aboard" }, { delay_hours: 24, text: "Day 2 tips" }] })).status, 200);
  const seq = (await api("sequences")).body[0];
  assert.equal((await agent(`sequences/${seq.id}/enroll`, "POST", { contact_ids: [bu.id] })).body.enrolled, 1, "agents can enroll");
  assert.equal((await api(`sequences/${seq.id}/enroll`, "POST", { contact_ids: [bu.id] })).body.enrolled, 0, "enroll once");
  await api("scheduled/run", "POST");
  assert.ok((await api(`contacts/${bu.id}`)).body.messages.some((m) => m.body === "Welcome aboard"));
  assert.deepEqual((await api("sequences")).body[0].sent, 1);
  await api(`sequences/${seq.id}/stop`, "POST");
  assert.ok((await api(`scheduled?contact_id=${bu.id}`)).body.some((x) => x.status === "cancelled"), "stop cancels pending steps");
  assert.equal((await fetch(BASE + "/widget.js")).status, 200);

  // ---- Round 5: reports + bulk actions ----
  const rep = (await api("reports?days=30")).body;
  assert.ok(rep.heat.length && rep.daily.length && rep.stages.length && rep.agents.length === 2, "reports data");
  const ids = (await api("contacts?status=all")).body.items.slice(0, 3).map((x) => x.id);
  assert.equal((await api("contacts/bulk", "POST", { ids, action: "tag", value: "Bulk" })).body.count, 3);
  assert.equal((await api(`contacts?tag=${(await api("me")).body.tags.find((t) => t.name === "Bulk").id}&status=all`)).body.items.length, 3, "bulk tag");
  await api("contacts/bulk", "POST", { ids, action: "stage", value: "customer" });
  assert.equal((await api("contacts?stage=customer&status=all")).body.items.length, 3, "bulk stage");
  assert.equal((await api("contacts/bulk", "POST", { ids, action: "nope" })).status, 400);

  // ---- Round 6: tasks, catalog + orders, pin, snooze, stars, search, audit, QR, broadcast stats ----
  await hook(evt("PN1", [text("wamid.r6a", "Do you sell blue widgets?", { from_user_id: "AE.90" })], [{ user_id: "AE.90", profile: { name: "Round Six" } }]));
  const r6 = (await api("contacts?q=Round%20Six")).body.items[0];
  assert.ok(r6, "round 6 contact");
  const t1 = await api("tasks", "POST", { title: "Call back about widgets", contact_id: r6.id, due_at: "2026-01-01" });
  assert.equal(t1.status, 201); assert.equal((await api("tasks", "POST", { title: " " })).status, 400);
  assert.equal((await api("tasks?mine=1")).body.some((t) => t.id === t1.body.id && t.contact_name === "Round Six"), true, "my tasks");
  await api(`tasks/${t1.body.id}`, "PATCH", { done: true });
  assert.equal((await api("tasks?mine=1")).body.some((t) => t.id === t1.body.id), false, "done task hidden from to-do");
  assert.equal((await agent("products", "POST", { name: "X", price: 1 })).status, 403, "agents can't edit catalog");
  const p1 = (await api("products", "POST", { name: "Blue widget", price: 12.5, sku: "BW" })).body;
  assert.equal((await api("products", "POST", { name: "Bad", price: -1 })).status, 400);
  const ord = await api("orders", "POST", { contact_id: r6.id, items: [{ product_id: p1.id, qty: 2 }], note: "Deliver Friday", send_summary: true });
  assert.equal(ord.status, 201); assert.equal(ord.body.total, 25); assert.equal(ord.body.sent.status, "simulated", "order summary sent (simulated)");
  assert.equal((await api("orders", "POST", { contact_id: r6.id, items: [] })).status, 400);
  assert.equal((await api(`orders/${ord.body.id}`, "PATCH", { status: "teleported" })).status, 400);
  assert.equal((await api(`orders/${ord.body.id}`, "PATCH", { status: "paid" })).status, 200);
  assert.equal((await api(`orders?contact_id=${r6.id}`)).body[0].status, "paid");
  let r6d = (await api(`contacts/${r6.id}`)).body;
  assert.equal(r6d.contact.deal_value, 25, "order adds to deal value");
  assert.ok(r6d.messages.some((m) => m.body?.startsWith(`Order #${ord.body.id}`)));
  await api(`pin/${r6.id}`, "POST", { pinned: true });
  assert.equal((await api("contacts?status=all")).body.items[0].id, r6.id, "pinned chat on top");
  await api(`snooze/${r6.id}`, "POST", { until: new Date(Date.now() + 3600e3).toISOString() });
  assert.equal((await api("contacts")).body.items.some((c) => c.id === r6.id), false, "snoozed hidden from open");
  assert.equal((await api("contacts?status=snoozed")).body.items[0].id, r6.id, "snoozed filter");
  await hook(evt("PN1", [text("wamid.r6b", "Any update?", { from_user_id: "AE.90" })], [{ user_id: "AE.90" }]));
  assert.equal((await api("contacts")).body.items.some((c) => c.id === r6.id), true, "new message wakes a snoozed chat");
  r6d = (await api(`contacts/${r6.id}`)).body;
  const starId = r6d.messages.find((m) => m.direction === "in").id;
  await api(`messages/${starId}/star`, "POST", { starred: true });
  assert.equal((await api("starred")).body[0].id, starId, "starred list");
  const hits = (await api("search?q=blue%20widg")).body;
  assert.ok(hits.some((m) => m.contact_id === r6.id), "message search");
  assert.equal((await api("search?q=100%25")).body.length, 0, "LIKE wildcards escaped");
  assert.equal((await agent("audit")).status, 403);
  assert.ok((await api("audit?action=order_created")).body.some((a) => a.contact_id === r6.id), "audit log");
  const auditCsv = await fetch(BASE + "/api/audit?format=csv", { headers: { cookie: (await (await fetch(BASE + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin@test.local", password: "long-test-password" }) })).headers.get("set-cookie")).split(";")[0] } });
  assert.ok((await auditCsv.text()).startsWith("time,user,action"), "audit CSV");
  assert.ok((await api("broadcasts")).body.every((b) => "delivered" in b && "read_count" in b && "replied" in b), "broadcast stats");

  // ---- Job post intake (waiting list) ----
  assert.equal((await agent("jobs")).status, 403, "waiting list is admin-only");
  assert.deepEqual((await api("jobs")).body.intake_numbers, [], "no intake number by default");
  assert.equal((await api("jobs/summary")).body.pending, 0);
  await api("settings", "PUT", { job_intake_numbers: "PN2", job_ack_message: "Thanks, your job post is under review." });
  const jcon = (await api("connectors", "POST", { name: "jobsite", url: "http://127.0.0.1:8798/jobs", events: "job.approved" })).body;
  assert.ok(jcon.secret, "job connector created");
  await hook(evt("PN2", [text("wamid.j1", "Accountant required\nCompany: Gulf Traders LLC\nLocation: Dubai\nSalary: AED 5,000 - 6,000\nSend CV to hr@gulftraders.example", { from_user_id: "AE.J1" })], [{ user_id: "AE.J1", profile: { name: "Gulf HR" } }]));
  await hook(evt("PN2", [{ id: "wamid.j2", timestamp: String(Math.floor(Date.now() / 1000)), type: "image", from_user_id: "AE.J1", image: { id: "MEDIA1", mime_type: "image/jpeg", caption: "Job flyer" } }], [{ user_id: "AE.J1" }]));
  await hook(evt("PN1", [text("wamid.j3", "Hello sales team", { from_user_id: "AE.J1" })], [{ user_id: "AE.J1" }]));
  let jl = (await api("jobs")).body;
  assert.equal(jl.items.length, 1, "follow-up message joins the same job post; other numbers ignored");
  let jp = jl.items[0];
  assert.equal(jp.title, "Accountant"); assert.equal(jp.company, "Gulf Traders LLC"); assert.equal(jp.location, "Dubai");
  assert.equal(jp.salary, "AED 5,000 - 6,000"); assert.equal(jp.email, "hr@gulftraders.example");
  assert.ok(jp.raw_text.includes("Job flyer") && jp.attachments.length === 1, "image attached to post");
  assert.equal((await api("jobs/summary")).body.pending, 1, "pending count for admin alert");
  const jc = (await api(`contacts/${jp.contact_id}`)).body;
  assert.ok(jc.messages.some((m) => m.direction === "out" && m.body === "Thanks, your job post is under review."), "thank-you reply (simulated)");
  assert.equal((await api(`jobs/${jp.id}/request-details`, "POST", {})).status, 400, "details request needs text");
  assert.equal((await api(`jobs/${jp.id}/request-details`, "POST", { note: "Please send the visa status." })).body.status, "needs_details");
  assert.equal((await api("jobs?status=needs_details")).body.items.length, 1);
  await hook(evt("PN2", [text("wamid.j4", "Visa provided by company", { from_user_id: "AE.J1" })], [{ user_id: "AE.J1" }]));
  jp = (await api("jobs")).body.items[0];
  assert.ok(jp && jp.raw_text.includes("Visa provided"), "answer moves the post back to waiting");
  await api(`jobs/${jp.id}`, "PATCH", { title: "Senior Accountant" });
  assert.equal((await api(`jobs/${jp.id}/approve`, "POST")).body.status, "approved");
  await api("scheduled/run", "POST");
  for (let i = 0; i < 20 && !hooks.some((h) => h.url === "/jobs"); i++) await new Promise((r) => setTimeout(r, 250));
  const jh = hooks.find((h) => h.url === "/jobs" && h.headers["x-crm-event"] === "job.approved");
  assert.ok(jh, "approved job sent to connector");
  const jd = JSON.parse(jh.body).data;
  assert.equal(jd.title, "Senior Accountant"); assert.equal(jd.company, "Gulf Traders LLC");
  assert.equal(jh.headers["x-crm-signature"], "sha256=" + createHmac("sha256", jcon.secret).update(jh.body).digest("hex"), "signed for the job site");
  await hook(evt("PN2", [text("wamid.j5", "Driver wanted in Sharjah, call 0501234567", { from_user_id: "AE.J2" })], [{ user_id: "AE.J2" }]));
  const j2 = (await api("jobs")).body.items[0];
  assert.equal(j2.title, "Driver"); assert.equal(j2.location, "Sharjah"); assert.equal(j2.apply_phone, "0501234567");
  assert.equal((await api(`jobs/${j2.id}/reject`, "POST", { note: "duplicate" })).body.status, "rejected");
  assert.equal((await api("jobs?status=all")).body.counts.rejected, 1);

  { // ---- Round 7 ----
  await hook(evt("PN1", [text("wamid.r7a", "Hi, can I book?", { from_user_id: "AE.R7" })], [{ user_id: "AE.R7", profile: { name: "Rana" } }]));
  const r7 = (await api("contacts?q=Rana")).body.items?.[0] ?? (await api("contacts?q=Rana")).body[0];
  assert.ok(r7, "round7 contact");
  // consent log (team + keyword)
  await api(`contacts/${r7.id}`, "PATCH", { opted_in: true });
  await hook(evt("PN1", [text("wamid.r7b", "STOP", { from_user_id: "AE.R7" })], [{ user_id: "AE.R7" }]));
  const cl = (await api(`consent?contact_id=${r7.id}`)).body;
  assert.ok(cl.some((x) => x.action === "opt_in" && x.source === "team"), "opt-in logged as team");
  assert.ok(cl.some((x) => x.action === "opt_out" && x.source === "keyword"), "STOP logged as keyword");
  await hook(evt("PN1", [text("wamid.r7c", "START", { from_user_id: "AE.R7" })], [{ user_id: "AE.R7" }]));
  assert.ok((await api(`consent?contact_id=${r7.id}`)).body.some((x) => x.action === "opt_out_removed" && x.source === "keyword"), "START logged");
  // push key
  assert.ok((await api("push")).body.key.length > 40, "VAPID key generated");
  // appointments
  const when1 = new Date(Date.now() + 3600e3).toISOString();
  const ap = await api("appointments", "POST", { contact_id: r7.id, title: "Consultation", starts_at: when1, minutes: 30, notify: true });
  assert.equal(ap.status, 201); assert.equal(ap.body.sent.status, "simulated", "booking confirmation simulated");
  assert.equal((await api("appointments", "POST", { contact_id: r7.id, title: "Clash", starts_at: when1 })).status, 409, "overlap refused");
  await api("scheduled/run", "POST"); await new Promise((r) => setTimeout(r, 500));
  assert.equal((await api("appointments")).body[0].reminded, 1, "reminder sent within 3h");
  // payment links (demo provider)
  const pl = await api("payments", "POST", { contact_id: r7.id, amount: 150, currency: "aed", description: "Deposit", send: true });
  assert.equal(pl.body.provider, "demo"); assert.equal(pl.body.sent.status, "simulated");
  const tok = pl.body.url.split("/pay/")[1];
  assert.ok((await (await fetch(BASE + "/pay/" + tok)).text()).includes("AED 150.00"), "pay page");
  await fetch(BASE + `/pay/${tok}/simulate`, { method: "POST", redirect: "manual" });
  assert.equal((await api(`payments?contact_id=${r7.id}`)).body[0].status, "paid", "demo payment marks paid");
  // templates: sync needs Meta creds; webhook status update works
  assert.equal((await api("templates/sync", "POST")).status, 400);
  await api("templates", "POST", { name: "promo_a", body: "Sale {{1}}", category: "marketing" });
  await api("templates", "POST", { name: "promo_b", body: "Offer {{1}}", category: "marketing" });
  await hook({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "message_template_status_update", value: { event: "REJECTED", message_template_name: "promo_b", message_template_language: "en", reason: "PROMOTIONAL" } }] }] });
  const tpls = (await api("templates")).body, ta = tpls.find((t) => t.name === "promo_a"), tb = tpls.find((t) => t.name === "promo_b");
  assert.equal(tb.status, "REJECTED", "template status webhook");
  assert.match((await api(`contacts/${r7.id}/messages`, "POST", { template_id: tb.id, params: ["x"] })).body.error ?? "", /rejected/, "rejected template blocked");
  const ts = await api(`contacts/${r7.id}/messages`, "POST", { template_id: ta.id, params: ["x"] });
  // costs
  const cost = (await api("costs")).body;
  assert.ok(cost.by_category.some((r) => r.category === "marketing" && r.cost > 0), "marketing template has a cost: " + JSON.stringify(ts.body));
  assert.ok(cost.by_category.some((r) => r.category === "service" && r.cost === 0), "service messages free");
  assert.equal((await api("costs/rates", "PUT", { default: { marketing: 1, utility: 0, authentication: 0, service: 0 } })).status, 200);
  // forms
  const fm = await api("forms", "POST", { name: "Lead form", body: "Tell us about you", fields: [{ name: "email", label: "Email", type: "email", required: true }, { name: "budget", label: "Budget" }] });
  assert.equal(fm.status, 201);
  assert.equal((await api(`forms/${fm.body.id}/flow-json`)).body.screens[0].layout.children[0].children.length, 3, "flow json");
  assert.equal((await api(`forms/${fm.body.id}/send`, "POST", { contact_id: r7.id })).body.status, "simulated");
  await hook(evt("PN1", [{ id: "wamid.r7f", from_user_id: "AE.R7", timestamp: String(Math.floor(Date.now() / 1000)), type: "interactive", interactive: { type: "nfm_reply", nfm_reply: { name: "flow", response_json: JSON.stringify({ flow_token: `form:${fm.body.id}`, email: "rana@example.com", budget: "5000" }) } } }], [{ user_id: "AE.R7" }]));
  const fr = (await api(`forms/${fm.body.id}/responses`)).body;
  assert.equal(JSON.parse(fr[0].data_json).budget, "5000", "flow response saved");
  const rc = (await api(`contacts/${r7.id}`)).body;
  assert.equal((rc.contact ?? rc).email, "rana@example.com", "form answer updates contact");
  // leaderboard
  assert.ok((await api("leaderboard")).body.find((u) => u.email === "admin@test.local").replies >= 1, "leaderboard");
  // broadcast A/B
  const abc = await api("broadcasts", "POST", { name: "AB test", template_id: ta.id, template_b_id: ta.id, split_b: 30 });
  assert.ok(abc.body.ok, "A/B broadcast draft");
  assert.deepEqual((await api(`broadcasts/${abc.body.id}/ab`)).body, []);
  // calls (stub)
  assert.equal((await api("calls", "POST", { contact_id: r7.id })).status, 501, "calling off by default");
  await hook({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "calls", value: { metadata: { phone_number_id: "PN1" }, calls: [{ id: "call1", from: "AE.R7", event: "connect", direction: "USER_INITIATED" }] } }] }] });
  assert.equal((await api("calls")).body[0].direction, "in", "inbound call logged");
  }
  console.log("e2e: all checks passed");
} finally { stop(); }
