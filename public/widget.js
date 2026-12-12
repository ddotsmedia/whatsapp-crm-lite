// Website "Chat on WhatsApp" button. Usage:
// <script src="https://YOUR-CRM/widget.js" data-phone="9715XXXXXXXX" data-text="Hello!" data-label="Chat with us" async></script>
(function () {
  var s = document.currentScript, phone = (s.getAttribute("data-phone") || "").replace(/\D/g, "");
  if (!phone) return;
  var a = document.createElement("a");
  a.href = "https://wa.me/" + phone + "?text=" + encodeURIComponent(s.getAttribute("data-text") || "");
  a.target = "_blank"; a.rel = "noopener";
  a.setAttribute("aria-label", s.getAttribute("data-label") || "Chat on WhatsApp");
  a.textContent = s.getAttribute("data-label") || "Chat on WhatsApp";
  a.style.cssText = "position:fixed;right:20px;bottom:20px;z-index:99999;background:#25d366;color:#fff;font:600 15px system-ui,sans-serif;padding:12px 18px;border-radius:30px;box-shadow:0 4px 12px rgba(0,0,0,.25);text-decoration:none";
  document.body.appendChild(a);
})();
