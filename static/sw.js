const V = "taxi-alerte-v3";
const SHELL = ["/", "/manifest.json", "/icon.svg"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// réseau d'abord, cache en secours : la page du passager s'ouvre même hors-ligne
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin ||
      /^\/(ws|suivi|trip|health)/.test(u.pathname)) return;
  e.respondWith(
    fetch(e.request)
      .then(r => { const copie = r.clone(); caches.open(V).then(c => c.put(e.request, copie)); return r; })
      .catch(() => caches.match(e.request))
  );
});

self.addEventListener("push", e => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(d.titre || "Taxi Alerte", {
    body: d.texte || "",
    icon: "/icon.svg",
    vibrate: [400, 150, 400, 150, 400],
    requireInteraction: true,
    tag: "alerte-trajet",
    data: {url: d.url || "/"}
  }));
});

self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(clients.openWindow(e.notification.data.url));
});