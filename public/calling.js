"use strict";
// WhatsApp calling softphone (WebRTC in the browser; the server relays SDP to Meta). Incoming calls ring every signed-in
// agent; the first to answer takes it. Outgoing calls start from the 📞 Call button on a contact.
let waPc = null, waCallId = null, waTimer = null, waStream = null;
const waBar = () => $("#waCallBar") || document.body.appendChild(el("div", { id: "waCallBar", class: "wa-callbar" }));
async function waPeer() {
  waStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
  waStream.getTracks().forEach((t) => pc.addTrack(t, waStream));
  const audio = el("audio", { autoplay: true }); document.body.append(audio);
  pc.ontrack = (e) => (audio.srcObject = e.streams[0]);
  pc.onconnectionstatechange = () => ["failed", "closed"].includes(pc.connectionState) && waCleanup();
  pc._audio = audio; return pc;
}
const waGathered = (pc) => new Promise((r) => { if (pc.iceGatheringState === "complete") return r(); const t = setTimeout(r, 3000); pc.onicegatheringstatechange = () => pc.iceGatheringState === "complete" && (clearTimeout(t), r()); });
function waCleanup() {
  clearInterval(waTimer); waStream?.getTracks().forEach((t) => t.stop()); waPc?._audio?.remove(); waPc?.close(); waPc = null; waCallId = null; $("#waCallBar")?.remove();
}
function waInCall(label) {
  const start = Date.now(), t = el("span", {}, "0:00"), mute = el("button", { onclick: () => { const a = waStream?.getAudioTracks()[0]; if (a) { a.enabled = !a.enabled; mute.textContent = a.enabled ? "🎙️ Mute" : "🔇 Unmute"; } } }, "🎙️ Mute");
  waBar().replaceChildren(el("b", {}, "📞 ", label, " "), t, mute, el("button", { class: "danger", onclick: waHangup }, "Hang up"));
  clearInterval(waTimer); waTimer = setInterval(() => { const s = Math.floor((Date.now() - start) / 1000); t.textContent = ` ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} `; }, 1000);
}
async function waHangup() { const id = waCallId; waCleanup(); if (id) await send(`wacall/${id}/end`); }
async function waCall(contactId) {
  if (waPc) return toast("You're already on a call");
  try {
    waPc = await waPeer(); const offer = await waPc.createOffer(); await waPc.setLocalDescription(offer); await waGathered(waPc);
    const r = await send("wacall/start", { contact_id: contactId, sdp: waPc.localDescription.sdp });
    if (!r.ok) { waCleanup(); if (r.body?.need_permission && confirm(r.body.error + "\n\nSend the permission request now?")) { const p = await send("wacall/permission", { contact_id: contactId }); p.ok ? toast("Permission request " + p.body.status) : alertErr(p); return; } return alertErr(r); }
    waCallId = r.body.id;
    if (r.body.status === "simulated") { waInCall("Simulated call (SEND_MODE is not live)"); return; }
    waBar().replaceChildren(el("b", {}, "📞 Calling… "), el("button", { class: "danger", onclick: waHangup }, "Cancel"));
  } catch (e) { waCleanup(); toast("Microphone or call error: " + e.message); }
}
async function waAnswer(id) {
  if (waPc) return toast("You're already on a call");
  try {
    const c = (await api(`wacall/${id}`)).body; if (!c?.sdp_offer) return toast("This call has ended");
    waPc = await waPeer(); await waPc.setRemoteDescription({ type: "offer", sdp: c.sdp_offer });
    const ans = await waPc.createAnswer(); await waPc.setLocalDescription(ans); await waGathered(waPc);
    const r = await send(`wacall/${id}/answer`, { sdp: waPc.localDescription.sdp });
    if (!r.ok) { waCleanup(); return alertErr(r); }
    waCallId = id; waInCall("On call");
  } catch (e) { waCleanup(); toast("Microphone or call error: " + e.message); }
}
function waRing(e) {
  if (waPc) return;
  const who = e.from || "a customer";
  waBar().replaceChildren(el("b", {}, "📲 Incoming WhatsApp call from ", who, " "), el("button", { class: "primary", onclick: () => waAnswer(e.id) }, "Answer"),
    el("button", { class: "danger", onclick: async () => { $("#waCallBar")?.remove(); await send(`wacall/${e.id}/reject`); } }, "Decline"),
    e.contact_id ? el("button", { onclick: () => openContact(e.contact_id) }, "Open chat") : null);
  if (Notification?.permission === "granted") new Notification("Incoming WhatsApp call", { body: who });
}
function waOnEvent(e) {
  if (e.type === "incoming") waRing(e);
  else if (e.type === "answered" && e.id === waCallId && waPc) waPc.setRemoteDescription({ type: "answer", sdp: e.sdp }).then(() => waInCall("On call"));
  else if (e.type === "taken" && e.id !== waCallId && !waPc) $("#waCallBar")?.remove();
  else if (e.type === "ended") { if (e.id === waCallId) { waCleanup(); toast("Call ended"); } else if (!waPc) $("#waCallBar")?.remove(); }
}
(function waHook() { if (typeof sock !== "undefined" && sock) { sock.on("call", waOnEvent); api("wacall/active").then((r) => (r.body || []).filter((c) => c.status === "ringing").forEach((c) => waRing({ id: c.id, contact_id: c.contact_id, from: c.name || c.phone }))); } else setTimeout(waHook, 1000); })();

// AI voice agent settings.
PAGES.splice(PAGES.findIndex((p) => p[0] === "settings"), 0, ["voiceAgent", "🤖", "AI voice agent", true]);
async function voiceAgent() {
  const s = (await api("voice-agent")).body || {};
  const save = async (b) => { const r = await send("voice-agent", b, "PUT"); r.ok ? toast("Saved") : alertErr(r); };
  app.replaceChildren(el("h1", {}, "AI voice agent"),
    s.available ? null : el("p", { class: "err" }, "Off: set VOICE_AGENT_ENABLED=1 and an OpenAI AI_API_KEY (plus CALLING_ENABLED=1 and SEND_MODE=live for real calls)."),
    el("p", { class: "muted" }, "Answers WhatsApp calls with a realtime AI voice that uses your knowledge base. The transcript is saved as a note on the contact, and it creates a call-back task when the caller needs a person."),
    el("div", { class: "card" },
      el("label", {}, "When to answer ", el("select", { onchange: (e) => save({ mode: e.target.value }) }, opt("off", "Off", s.mode), opt("always", "Every call", s.mode), opt("unanswered", "Only if no one answers", s.mode))),
      el("label", {}, " after ", el("input", { type: "number", min: 5, max: 120, value: s.delay, style: "width:70px", onchange: (e) => save({ delay: e.target.value }) }), " seconds"),
      el("p", {}, el("label", {}, "Voice ", el("select", { onchange: (e) => save({ voice: e.target.value }) }, ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"].map((v) => opt(v, v, s.voice))))),
      el("label", {}, "Instructions", el("textarea", { style: "width:100%;min-height:120px", onchange: (e) => save({ prompt: e.target.value }) }, s.prompt))));
}
