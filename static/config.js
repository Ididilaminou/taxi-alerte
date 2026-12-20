window.API_BASE = "https://section-eds-decimal-logs.trycloudflare.com";
(() => {
  const natif = !!window.Capacitor?.isNativePlatform?.();
  window.BASE_URL = natif ? window.API_BASE : location.origin;
  if (!natif) return;
  const f = window.fetch.bind(window);
  window.fetch = (u, o) => f(typeof u === "string" && u.startsWith("/") ? window.API_BASE + u : u, o);
})();