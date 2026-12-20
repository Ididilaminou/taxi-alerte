const V = "taxi-alerte-v7";   // ⚠️ bump la version pour forcer le refresh

const SHELL = ["/", "/manifest.json", "/icon.svg", "/icon-192.png", "/icon-512.png", "/apple-touch-icon.png", "/taxi-yaounde.jpg", "/fonts/manrope-latin.woff2", "/vendor/maplibre-gl.js", "/vendor/maplibre-gl.css", "/vendor/jsQR.js", "/session.js", "/ui.js", "/app.js", "/zones.js"];

self.addEventListener("install", e => {
  e.waitUntil(
    caches.open(V).then(c =>
      // ✅ FIX #16 : chaque fichier est mis en cache indépendamment, un échec ne bloque pas
      Promise.allSettled(SHELL.map(u => c.add(u)))
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin ||
      /^\/(ws|suivi|trip|health|auth|admin|vapid|signalement|zones$)/.test(u.pathname)) return;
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
    icon: "/icon-192.png",
    vibrate: [400, 150, 400, 150, 400],
    requireInteraction: true,
    tag: "alerte-trajet",
    data: {url: d.url || "/"}
  }));
});

self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = e.notification.data?.url || "/";
  e.waitUntil(clients.openWindow(new URL(url, self.location.origin).href));   // ✅ URL absolue
});