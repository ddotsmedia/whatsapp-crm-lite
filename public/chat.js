"use strict";
// Everyday chat tools (reply, react, voice notes, location, duty switch) and the WhatsApp setup page.
PAGES.splice(PAGES.findIndex((p) => p[0] === "settings"), 0, ["waSetup", "🩺", "WhatsApp setup", true], ["chatStaff", "🧑‍💼", "Chat & staff", true]);
const isWaChat = (c) => (c.channel || "whatsapp") === "whatsapp";
const short = (m) => m.body ? m.body.slice(0, 90) : /^audio/.test(m.media_mime || "") ? "🎤 Voice note" : m.media_mime ? "📎 Attachment" : `[${m.type}]`;
let replyTo = null; // { chat, id, text }
window.replyTarget = (chat) => replyTo?.chat === chat ? replyTo.id : null;
/** True while a redraw would lose something: a recording, a playing voice note, an open emoji picker or a chosen reply. */
window.chatBusy = () => !!replyTo || !!document.querySelector("#recording, .msgs .pick") || [...document.querySelectorAll(".msgs audio")].some((a) => !a.paused);
window.replyDone = () => { replyTo = null; };

// ---------- Message bubbles ----------
/** Called by the chat view for each message: quoted text above, map link and player, and reactions below. */
window.bubbleTop = (m, d) => {
  if (!m.reply_to_wa_id) return null;
  const q = d.messages.find((x) => x.wa_message_id === m.reply_to_wa_id);
  return el("div", { class: "quote", onclick: () => q && document.getElementById("m" + q.id)?.scrollIntoView({ block: "center", behavior: "smooth" }) }, q ? short(q) : "Earlier message");
};
window.bubbleEnd = (m, d) => {
  const c = d.contact, can = isWaChat(c) && d.window_open && !c.blocked && !c.opted_out && m.status !== "failed";
  return [m.latitude != null && el("a", { href: `https://www.google.com/maps?q=${m.latitude},${m.longitude}`, target: "_blank", rel: "noopener" }, "🗺️ Open map"),
    (m.reaction_in || m.reaction_out) && el("span", { class: "reacts" }, m.reaction_in && el("span", { title: "Customer's reaction" }, m.reaction_in), m.reaction_out && el("button", { title: "Our reaction. Click to remove", onclick: () => react(m, c.id, "") }, m.reaction_out)),
    can && el("span", { class: "acts" }, el("button", { title: "Reply to this message", "aria-label": "Reply to this message", onclick: () => setReply(c.id, m) }, "↩"),
      el("button", { title: "React", "aria-label": "React", onclick: (e) => { const box = e.target.parentNode, open = box.querySelector(".pick"); if (open) return open.remove();
        box.append(el("span", { class: "pick" }, ["👍", "❤️", "😂", "😮", "🙏", "✅"].map((x) => el("button", { onclick: () => react(m, c.id, x) }, x)))); } }, "☺"))];
};
window.audioPlayer = (m) => el("button", { onclick: async (e) => {
  const b = e.target; b.disabled = true;
  const r = await fetch(`/api/messages/${m.id}/media`).catch(() => null);
  if (!r?.ok) { b.disabled = false; return toast("The recording couldn't be loaded", true); }
  const a = el("audio", { controls: true, src: URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: m.media_mime.split(";")[0] })) }); b.replaceWith(a); a.play().catch(() => {});
} }, m.type === "audio" && /ogg/.test(m.media_mime) ? "▶ Play voice note" : "▶ Play audio");
async function react(m, chat, emoji) { const r = await send(`messages/${m.id}/react`, { emoji }); r.ok ? openContact(chat) : alertErr(r); }
function setReply(chat, m) { replyTo = m && { chat, id: m.id, text: short(m) }; drawReply(); document.querySelector(".composer textarea")?.focus(); }
function drawReply() { const n = $("#replybar"); if (n) n.replaceChildren(...(replyTo ? [el("div", { class: "quote row" }, el("span", { style: "flex:1" }, "Replying to: " + replyTo.text), el("button", { "aria-label": "Cancel reply", onclick: () => setReply(replyTo.chat, null) }, "✕"))] : [])); }

// ---------- Composer: quote bar, typing, voice, location ----------
const chatComposer = composer;
composer = function (id, d) {
  if (replyTo && replyTo.chat !== id) replyTo = null;
  const box = chatComposer(id, d), ta = box.querySelector("textarea"), c = d.contact;
  if (!ta || !d.window_open || !isWaChat(c)) return box;
  let typed = 0;
  ta.addEventListener("input", () => { if (ta.value && !ta.value.startsWith("/") && Date.now() - typed > 20000) { typed = Date.now(); send(`contacts/${id}/typing`).catch(() => {}); } });
  const loc = async (body) => { const r = await send(`contacts/${id}/location`, body); r.ok ? openContact(id) : alertErr(r); };
  box.prepend(el("div", { id: "replybar" }));
  box.append(el("div", { class: "row chatbar" }, el("span", {}, voiceButton(id)), el("button", { title: "Sends a button that shares their location", onclick: () => loc({ ask: true }) }, "📍 Ask location"), el("button", { title: "Send our location", onclick: () => loc({}) }, "🏢 Our location")));
  setTimeout(drawReply);
  return box;
};
function voiceButton(id) {
  const start = el("button", { title: "Record a voice note (up to 3 minutes)", onclick: async () => {
    const type = ["audio/ogg;codecs=opus", "audio/webm;codecs=opus"].find((t) => window.MediaRecorder?.isTypeSupported(t));
    if (!type || !navigator.mediaDevices) return toast("Voice notes need a recent Chrome, Edge, Firefox or Safari", true);
    let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); } catch { return toast("Allow the microphone in your browser first", true); }
    const rec = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 20000 }), parts = [], began = Date.now(); let ok = false;
    const time = el("span", { class: "err", role: "status" }, "● 0:00"), stop = (send_) => { ok = send_; if (rec.state !== "inactive") rec.stop(); };
    const ui = el("span", { class: "row", id: "recording" }, time, el("button", { class: "primary", onclick: () => stop(true) }, "Send voice note"), el("button", { onclick: () => stop(false) }, "Cancel"));
    const t = setInterval(() => { const s = Math.floor((Date.now() - began) / 1000); time.textContent = `● ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; if (!ui.isConnected) stop(false); else if (s >= 180) stop(true); }, 500);
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    rec.onstop = async () => {
      clearInterval(t); stream.getTracks().forEach((x) => x.stop());
      if (!ok || Date.now() - began < 700) return ui.replaceWith(start);
      time.textContent = "Sending…"; ui.querySelectorAll("button").forEach((b) => (b.disabled = true));
      const fd = new FormData(); fd.append("file", new Blob(parts, { type }), "voice");
      const r = await fetch(`/api/contacts/${id}/voice`, { method: "POST", body: fd, headers: { "x-requested-with": "crm" } }).catch(() => null), b = await r?.json().catch(() => ({}));
      const here = ui.isConnected; ui.replaceWith(start); if (!r?.ok) toast(b?.error || "The voice note wasn't sent", true); else if (here) openContact(id);
    };
    start.replaceWith(ui); rec.start(1000);
  } }, "🎤 Voice note");
  return start;
}

// ---------- On duty / off duty switch ----------
function dutyButton() {
  const w = $("#who"); if (!w || !w.childElementCount || !me || $("#duty")) return;
  const mine = me.users.find((u) => u.id === me.id); if (!mine) return;
  w.append(el("button", { id: "duty", title: "New chats are only assigned to people who are on duty", onclick: async () => { const r = await send(`staff/${me.id}`, { available: !mine.available }, "PATCH"); if (!r.ok) return alertErr(r); mine.available = mine.available ? 0 : 1; $("#duty").remove(); dutyButton(); toast(mine.available ? "You're on duty" : "You're off duty: no new chats will be assigned to you"); } }, mine.available ? "🟢 On duty" : "⚪ Off duty"));
}
new MutationObserver(dutyButton).observe($("#who"), { childList: true }); dutyButton();

// ---------- Chat & staff page ----------
async function chatStaff() {
  const [staff, st] = (await Promise.all([api("staff"), api("settings")])).map((r) => r.body);
  const patch = async (id, b) => { const r = await send(`staff/${id}`, b, "PATCH"); if (!r.ok) return alertErr(r); toast("Saved"); await loadMe(); };
  const form = (title, kids, map = (d) => d) => el("form", { class: "card", onsubmit: async (e) => { e.preventDefault(); const r = await send("settings", map(Object.fromEntries(new FormData(e.target))), "PUT"); r.ok ? toast("Saved") : alertErr(r); } }, el("h3", {}, title), kids, el("p", {}, el("button", { class: "primary" }, "Save")));
  const inp = (label, name, attrs = {}) => el("label", {}, label, el("input", { name, value: st[name] ?? "", ...attrs }));
  app.replaceChildren(el("h1", {}, "Chat & staff"),
    el("div", { class: "card" }, el("h3", {}, "Who takes new chats"), el("p", { class: "muted" }, "New chats go to people who are on duty and below their limit. If nobody is free, the chat waits and is handed out as soon as someone is."),
      st.auto_assign !== "1" ? el("p", { class: "muted" }, "Automatic assignment is off. Turn it on under Settings, or set up teams.") : null,
      el("table", {}, el("tr", {}, ["Person", "On duty", "Open chats", "Most open chats at once"].map((h) => el("th", {}, h))), staff.map((u) => el("tr", {}, el("td", {}, u.email),
        el("td", {}, el("input", { type: "checkbox", "aria-label": `${u.email} on duty`, checked: !!u.available, style: "width:auto", onchange: (e) => patch(u.id, { available: e.target.checked }) })), el("td", {}, u.open),
        el("td", {}, el("input", { type: "number", min: 0, "aria-label": `Chat limit for ${u.email}`, style: "width:90px", placeholder: "No limit", value: u.max_open || "", onchange: (e) => patch(u.id, { max_open: Number(e.target.value) || 0 }) })))))),
    form("Close quiet chats automatically", [el("p", { class: "muted" }, "Closes a chat when someone on your team replied last and the customer stayed quiet. Pinned and snoozed chats stay open, and so do chats with a follow-up date or a scheduled message. A new message from the customer reopens the chat."),
      inp("Close after this many quiet hours (0 = off)", "autoclose_hours", { type: "number", min: 0, max: 8760 }), inp("Last message to the customer (optional)", "autoclose_message", { maxlength: 1000, placeholder: "We're closing this chat for now. Write to us any time!" }),
      el("p", { class: "muted" }, "The last message is only sent within 24 hours of the customer's last message, so choose 23 hours or less if you want it sent.")]),
    form("Blue ticks and typing", [el("label", { class: "row" }, el("input", { type: "checkbox", name: "read_receipts", checked: st.read_receipts === "1", style: "width:auto" }), "Show customers blue ticks when we open their chat, and “typing…” while we write")], (d) => ({ read_receipts: d.read_receipts ? "1" : "0" })),
    form("Our location", [el("p", { class: "muted" }, "Used by the “Our location” button. In Google Maps, right-click your business and click the numbers to copy them."),
      inp("Coordinates", "biz_location", { placeholder: "24.4539, 54.3773", pattern: "\\s*-?\\d{1,2}(\\.\\d+)?\\s*,\\s*-?\\d{1,3}(\\.\\d+)?\\s*" }), inp("Business name", "biz_name", { maxlength: 100 }), inp("Address", "biz_address", { maxlength: 200 })]));
}

// ---------- WhatsApp setup page ----------
async function waSetup() {
  const s = (await api("setup")).body, h = s.health, ago = (x) => x ? when(/Z$/.test(x) ? x : x.replace(" ", "T") + "Z") : "";
  const step = (done, title, ...kids) => el("div", { class: "card" }, el("h3", {}, (done ? "✅ " : "⬜ ") + title), ...kids);
  const p = (...k) => el("p", {}, ...k), hint = (...k) => el("p", { class: "muted" }, ...k), page = (id, t) => el("button", { onclick: () => go(id) }, t);
  const url = (window.CRM_PUBLIC_URL || location.origin).replace(/\/w\/[^/]+$/, "") + "/webhook", copy = (t) => el("button", { onclick: () => navigator.clipboard.writeText(t).then(() => toast("Copied")) }, "Copy");
  const hasNum = s.numbers.length > 0, hasTok = hasNum && s.numbers.every((n) => n.has_token), result = el("div");
  const steps = [s.secret_set && !!s.verify_token || !s.main, hasNum, hasTok, !!h.webhook, s.templates > 0, s.live, !!(s.last_in && s.last_out)];
  const warn = [h.bad_signature && (!h.webhook || h.bad_signature.at > h.webhook.at) && `Something reached the webhook with a wrong signature (${ago(h.bad_signature.at)}). If you connected Meta, check that META_APP_SECRET matches the App Secret in your Meta app.`,
    h.unknown_number && `Meta is sending messages for a number that isn't added here: ${h.unknown_number.detail} (${ago(h.unknown_number.at)}). Add it on the WhatsApp numbers page.`,
    s.main && !s.secret_set && "META_APP_SECRET is empty, so every incoming message is refused.", ...s.failed.map((f) => `${f.n} message${f.n > 1 ? "s" : ""} failed in the last 7 days: ${f.error}`)].filter(Boolean);
  const check = async (e) => {
    const b = e?.target; if (b) b.disabled = true; result.replaceChildren(hint("Asking Meta…")); const r = await send("setup/check"); if (b) b.disabled = false;
    if (!r.ok) return result.replaceChildren(p(r.body.error || "Failed"));
    result.replaceChildren(...r.body.numbers.map((n) => el("div", { class: "card" }, el("b", {}, (n.ok ? "🟢 " : "🔴 ") + (n.name || n.label), n.phone ? " · " + n.phone : ""),
      n.can_send ? hint(`Can send: ${n.can_send.toLowerCase()} · quality: ${(n.quality || "unknown").toLowerCase()} · status: ${(n.status || "unknown").toLowerCase()}`) : null, n.problems.map((x) => el("p", { class: "err" }, x)), (n.warnings || []).map((x) => p("⚠️ " + x)),
      n.status && n.status !== "CONNECTED" ? el("form", { class: "row", onsubmit: async (ev) => { ev.preventDefault(); const q = await send("setup/register", { id: n.id, pin: new FormData(ev.target).get("pin") }); q.ok ? (toast("Number registered"), check()) : alertErr(q); } }, el("input", { name: "pin", inputmode: "numeric", pattern: "\\d{6}", maxlength: 6, required: true, autocomplete: "off", placeholder: "6-digit two-step PIN" }), el("button", { class: "primary" }, "Register number")) : null)),
      ...r.body.wabas.map((w) => el("div", { class: "card row" }, w.subscribed ? `🟢 Business account ${w.waba} sends its messages to your Meta app` : w.error ? `🔴 Business account ${w.waba}: ${w.error}` : `🔴 Business account ${w.waba} is not connected to your Meta app yet`,
        w.subscribed === false ? el("button", { class: "primary", onclick: async () => { const q = await send("setup/subscribe", { waba: w.waba }); q.ok ? (toast("Connected"), check()) : alertErr(q); } }, "Connect it") : null)),
      r.body.numbers.length ? "" : hint("Add a number first."), r.body.numbers.length && !r.body.wabas.length ? hint("Add the WABA ID to your number to check the business account and sync templates.") : "");
  };
  const token = el("code", {}, "••••••••");
  app.replaceChildren(el("h1", {}, "WhatsApp setup"),
    el("p", {}, el("b", {}, `${steps.filter(Boolean).length} of ${steps.length} steps done. `), s.live ? "🟢 Live: messages are really sent." : "🟡 Test mode: messages are saved here but not sent to customers."),
    warn.length ? el("div", { class: "card" }, el("h3", {}, "Needs attention"), warn.map((x) => p("⚠️ " + x))) : "",
    step(steps[0], "1. Connect Meta to this CRM", s.main ? [p("In your Meta app, open WhatsApp › Configuration and enter these. Then subscribe to the “messages” field."), p("Callback URL: ", el("code", {}, url), " ", copy(url)),
      s.verify_token ? p("Verify token: ", token, " ", el("button", { onclick: () => { token.textContent = s.verify_token; } }, "Show"), " ", copy(s.verify_token)) : el("p", { class: "err" }, "WEBHOOK_VERIFY_TOKEN is not set on the server."),
      hint(h.verified ? `Meta confirmed the address ${ago(h.verified.at)}.` : "Meta has not confirmed the address yet.", s.secret_set ? "" : " Also set META_APP_SECRET on the server.")] : hint("Set up once for the whole CRM, in the main workspace.")),
    step(steps[1], "2. Add your WhatsApp number", hint(hasNum ? s.numbers.map((n) => n.label).join(", ") : "You need the phone number ID and the WABA ID from WhatsApp Manager."), page("waNumbers", "WhatsApp numbers")),
    step(steps[2], "3. Add an access token", hint(hasTok ? "Every number has a token." : "Create a permanent System User token in Meta Business settings with the whatsapp_business_messaging and whatsapp_business_management permissions, and add it to the number.")),
    step(steps[3], "4. Test the connection", hint(h.webhook ? `Last update from Meta: ${ago(h.webhook.at)}.` : "Nothing received from Meta yet. The check below is free and sends no messages."), el("button", { class: "primary", onclick: check }, "Check with Meta"), result),
    step(steps[4], "5. Get your templates", hint(s.templates ? `${s.templates} usable template${s.templates > 1 ? "s" : ""}.` : "Approved templates are needed to write to customers after 24 hours."), el("button", { onclick: async (e) => { e.target.disabled = true; const r = await send("templates/sync"); r.ok ? (toast(`${r.body.synced} templates synced`), waSetup()) : (alertErr(r), (e.target.disabled = false)); } }, "Sync from Meta")),
    step(steps[5], "6. Go live", hint(s.live ? "Sending is on." : "Set SEND_MODE=live in the server's settings file and restart the CRM. Do this last: from then on, replies, automations and broadcasts really go out, and Meta may bill you.")),
    step(steps[6], "7. Send a test", hint(s.last_in && s.last_out ? `Last received ${ago(s.last_in)}, last sent ${ago(s.last_out)}.` : "Message your business number from your own phone, then answer it in the inbox."), page("inbox", "Open the inbox")));
}
