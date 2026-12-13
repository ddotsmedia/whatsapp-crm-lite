// Website live chat. Embed: <script src="https://YOUR-CRM/livechat.js" data-title="Chat with us" async></script>  (server needs WEBCHAT_ENABLED=1)
(function () {
  var s = document.currentScript, base = new URL(s.src).origin, title = s.getAttribute("data-title") || "Chat with us", KEY = "crm_livechat";
  var tok = localStorage.getItem(KEY), last = 0, timer, box, log, input;
  function req(path, body) { return fetch(base + "/chat/" + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}).then(function (r) { return r.json(); }); }
  function css(e, c) { e.style.cssText = c; return e; }
  function add(m) { var d = css(document.createElement("div"), "margin:6px 0;padding:8px 10px;border-radius:10px;max-width:80%;white-space:pre-wrap;" + (m.direction === "in" ? "background:#dcf8c6;margin-left:auto" : "background:#f0f0f0")); d.textContent = m.body; log.appendChild(d); log.scrollTop = 1e6; last = Math.max(last, m.id); }
  function poll() { if (tok) req("poll?token=" + tok + "&after=" + last).then(function (r) { if (r.error) { localStorage.removeItem(KEY); tok = null; } (r.items || []).forEach(add); }).catch(function () {}); }
  function open() {
    if (!box) {
      box = css(document.createElement("div"), "position:fixed;right:20px;bottom:84px;width:320px;height:420px;background:#fff;border-radius:12px;box-shadow:0 4px 24px #0003;display:flex;flex-direction:column;font:14px system-ui;z-index:2147483000");
      var h = css(document.createElement("div"), "background:#128c7e;color:#fff;padding:12px;border-radius:12px 12px 0 0;font-weight:600"); h.textContent = title;
      log = css(document.createElement("div"), "flex:1;overflow:auto;padding:8px");
      var f = css(document.createElement("form"), "display:flex;border-top:1px solid #eee");
      input = css(document.createElement("input"), "flex:1;border:0;padding:12px;font:inherit;outline:0"); input.placeholder = "Type a message…"; input.maxLength = 4000;
      f.appendChild(input); f.onsubmit = function (e) { e.preventDefault(); var t = input.value.trim(); if (!t) return; input.value = "";
        (tok ? Promise.resolve() : req("start", {}).then(function (r) { tok = r.token; localStorage.setItem(KEY, tok); })).then(function () { return req("send", { token: tok, text: t }); }).then(poll); };
      box.append(h, log, f); document.body.appendChild(box); poll();
    } else box.style.display = box.style.display === "none" ? "flex" : "none";
    clearInterval(timer); if (box.style.display !== "none") timer = setInterval(poll, 4000);
  }
  var b = css(document.createElement("button"), "position:fixed;right:20px;bottom:20px;width:56px;height:56px;border-radius:50%;border:0;background:#128c7e;color:#fff;font-size:26px;cursor:pointer;box-shadow:0 2px 12px #0004;z-index:2147483000");
  b.textContent = "💬"; b.setAttribute("aria-label", title); b.onclick = open; document.body.appendChild(b);
})();
