// Service worker: installable app shell + push alerts. API calls always go to the network.
const SHELL = ["/admin/", "/style.css", "/app.js", "/round7.js", "/icon.svg"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open("crm-v2").then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || !SHELL.includes(u.pathname)) return;
  e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open("crm-v2").then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request)));
});
self.addEventListener("push", (e) => {
  const d = (() => { try { return e.data.json(); } catch { return { title: "CRM Lite", body: e.data?.text() }; } })();
  e.waitUntil(self.registration.showNotification(d.title || "CRM Lite", { body: d.body, icon: "/icon.svg", data: { url: d.url || "/admin/#inbox" }, tag: "crm-msg", renotify: true }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window" }).then((ws) => { const w = ws.find((x) => x.url.startsWith(self.location.origin)); return w ? (w.navigate(e.notification.data.url), w.focus()) : self.clients.openWindow(e.notification.data.url); }));
});
