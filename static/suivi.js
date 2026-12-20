const id = location.pathname.split("/").pop();
const $ = i => document.getElementById(i);
const feuille = $("feuille"), live = $("live");
const reduit = matchMedia("(prefers-reduced-motion: reduce)").matches;
const BLEU = "#1A73E8", GRIS = "#9AA0A6";

const ALERTES = {
  sos: {niveau: "sos", titre: "SOS : la personne demande de l'aide", texte: "Appelle-la maintenant. Si elle ne répond pas, appelle la police."},
  arret: {niveau: "vigilance", titre: "Le taxi est à l'arrêt", texte: "Il n'a pas bougé depuis 5 min. Appelle pour vérifier que tout va bien."},
  deviation: {niveau: "vigilance", titre: "Le taxi change d'itinéraire", texte: "Il s'écarte du trajet prévu. Appelle pour vérifier."},
  signal: {niveau: "vigilance", titre: "Plus de nouvelles depuis 5 min", texte: "Le téléphone n'a peut-être plus de réseau ou de batterie. Essaie de l'appeler."}
};

// ---------- carte (2D par défaut, comme Google Maps) ----------
const map = new maplibregl.Map({container: "map", style: "/bright-fixed.json",
  center: [11.502, 3.848], zoom: 15, pitch: 0, maxPitch: 70, attributionControl: {compact: true}});
const manquantes = new Set();
map.on("styleimagemissing", e => {
  if (manquantes.has(e.id)) return;
  manquantes.add(e.id);
  map.addImage(e.id, {width: 1, height: 1, data: new Uint8Array(4)});
});
map.on("style.load", () => {
  if (map.getLayer("building-3d")) {
    map.setLayoutProperty("building-3d", "visibility", mode3d ? "visible" : "none");
  } else {
    const src = map.getStyle().sources?.openmaptiles ? "openmaptiles" : null;
    if (src) {
      const label = map.getStyle().layers.find(l => l.type === "symbol")?.id;
      try {
        map.addLayer({
          id: "building-3d",
          type: "fill-extrusion",
          source: src,
          "source-layer": "building",
          minzoom: 14,
          layout: {visibility: mode3d ? "visible" : "none"},
          paint: {
            "fill-extrusion-color": "#D6D8D4",
            "fill-extrusion-height": ["coalesce", ["get", "render_height"], 12],
            "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
            "fill-extrusion-opacity": 0.78
          }
        }, label);
      } catch {}
    }
  }
});
new ResizeObserver(() => map.resize()).observe($("carte"));

let carteOk = false, route = null, parcours = [], total = 0;
let marker = null, destMarker = null, pos = null, direction = 0, mode3d = false;
let suit = true, raf = 0, ws, essais = 0, termine = false, derniereMaj = null, tToast = null;

map.on("load", () => {
  $("carteMsg").hidden = true;
  const vide = {type: "FeatureCollection", features: []};
  ["fait", "reste", "trace"].forEach(s => map.addSource(s, {type: "geojson", data: vide}));
  const sous = map.getStyle().layers.find(l => l.type === "symbol")?.id;   // la route passe sous les noms de rues
  const l = {"line-cap": "round", "line-join": "round"};
  map.addLayer({id: "fait", type: "line", source: "fait", layout: l, paint: {"line-color": GRIS, "line-width": 6}}, sous);
  map.addLayer({id: "reste-bord", type: "line", source: "reste", layout: l, paint: {"line-color": "#1558B0", "line-width": 9}}, sous);
  map.addLayer({id: "reste", type: "line", source: "reste", layout: l, paint: {"line-color": BLEU, "line-width": 6}}, sous);
  map.addLayer({id: "trace", type: "line", source: "trace", layout: l, paint: {"line-color": BLEU, "line-width": 5, "line-opacity": .75}}, sous);
  carteOk = true;
  lignes(); pinDestination();
});
map.on("error", e => {
  if (!carteOk) { $("carteMsg").hidden = false; $("carteMsg").textContent = "Le fond de carte ne répond pas. La position reste affichée."; }
  console.warn("MapLibre :", e.error || e);
});

// marqueurs : point bleu avec halo et cône de direction, épingle rouge
const elPos = document.createElement("div");
elPos.className = "pos";
elPos.innerHTML = '<span class="pos-halo"></span><span class="pos-fleche"></span><span class="pos-pt"></span>';
const elArr = document.createElement("div");
elArr.innerHTML = '<svg viewBox="0 0 24 36" width="30" height="44"><path d="M12 0C5.4 0 0 5.3 0 11.8 0 20.6 12 36 12 36s12-15.4 12-24.2C24 5.3 18.6 0 12 0z" fill="#EA4335"/><circle cx="12" cy="12" r="4.5" fill="#fff"/></svg>';

["dragstart", "zoomstart", "rotatestart", "pitchstart"].forEach(ev => map.on(ev, e => {
  if (e.originalEvent) { suit = false; $("centre").classList.add("on"); }
}));

// ---------- maths ----------
const sortie = t => 1 - Math.pow(1 - t, 3);
const dist = (a, b) => {
  const R = 6371000, r = Math.PI / 180, dp = (b[0] - a[0]) * r, dl = (b[1] - a[1]) * r;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const fmt = m => m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1).replace(".", ",")} km`;
const cap = (a, b) => {
  const r = Math.PI / 180, dl = (b[1] - a[1]) * r;
  const y = Math.sin(dl) * Math.cos(b[0] * r);
  const x = Math.cos(a[0] * r) * Math.sin(b[0] * r) - Math.sin(a[0] * r) * Math.cos(b[0] * r) * Math.cos(dl);
  return (Math.atan2(y, x) / r + 360) % 360;
};

// point du tracé le plus proche de la position
function projeter(p, r) {
  const k = Math.cos(p[0] * Math.PI / 180);
  let best = {d: Infinity, i: 0, pt: r[0]};
  for (let i = 0; i < r.length - 1; i++) {
    const a = r[i], b = r[i + 1];
    const ax = a[1] * k, ay = a[0], dx = b[1] * k - ax, dy = b[0] - ay, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((p[1] * k - ax) * dx + (p[0] - ay) * dy) / L)) : 0;
    const d = (p[1] * k - (ax + t * dx)) ** 2 + (p[0] - (ay + t * dy)) ** 2;
    if (d < best.d) best = {d, i, pt: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]};
  }
  best.m = Math.sqrt(best.d) * 111000;
  return best;
}

function ligne(src, coords) {
  const s = map.getSource(src);
  if (!s) return;
  s.setData(coords && coords.length > 1
    ? {type: "Feature", geometry: {type: "LineString", coordinates: coords.map(p => [p[1], p[0]])}}
    : {type: "FeatureCollection", features: []});
}

// route bleue devant, grise derrière ; sans route, on montre le tracé GPS
function lignes(p = pos) {
  if (!carteOk) return;
  if (route) {
    ligne("trace", null);
    if (p) {
      const j = projeter(p, route);
      if (j.m < 150) { ligne("fait", route.slice(0, j.i + 1).concat([j.pt])); ligne("reste", [j.pt].concat(route.slice(j.i + 1))); return; }
    }
    ligne("fait", null); ligne("reste", route);
  } else {
    ligne("fait", null); ligne("reste", null); ligne("trace", parcours);
  }
}

function pinDestination() {
  if (!carteOk || !route) return;
  const f = route[route.length - 1];
  if (destMarker) destMarker.remove();
  destMarker = new maplibregl.Marker({element: elArr, anchor: "bottom"}).setLngLat([f[1], f[0]]).addTo(map);
}

// ---------- caméra ----------
function camera(ll, dur) {
  if (!suit) return;
  map.easeTo({center: [ll[1], ll[0]], bearing: mode3d ? direction : 0, pitch: mode3d ? 60 : 0,
    zoom: Math.max(map.getZoom(), 16), duration: dur, easing: sortie, essential: true});
}
$("centre").onclick = () => { suit = true; $("centre").classList.remove("on"); if (pos) camera(pos, 800); };
$("btn3d").textContent = "3D";
$("btn3d").setAttribute("aria-pressed", "false");
$("btn3d").onclick = () => {
  mode3d = !mode3d;
  $("btn3d").textContent = mode3d ? "2D" : "3D";
  $("btn3d").setAttribute("aria-pressed", mode3d);
  if (map.getLayer("building-3d")) map.setLayoutProperty("building-3d", "visibility", mode3d ? "visible" : "none");
  suit = true; $("centre").classList.remove("on");
  map.easeTo({pitch: mode3d ? 60 : 0, bearing: mode3d ? direction : 0, duration: 600});
};

// le point glisse d'une position à l'autre au lieu de sauter
function deplacer(ll) {
  if (!marker) {
    marker = new maplibregl.Marker({element: elPos, rotationAlignment: "map", pitchAlignment: "map"})
      .setLngLat([ll[1], ll[0]]).addTo(map);
    pos = ll;
    lignes(ll);
    map.flyTo({center: [ll[1], ll[0]], zoom: 16, duration: 1200});
    return;
  }
  const depart = pos, t0 = performance.now(), d = dist(depart, ll);
  if (d > 8) { direction = cap(depart, ll); elPos.classList.add("cap"); marker.setRotation(direction); }
  const dur = reduit || d > 1500 ? 0 : 5000;
  cancelAnimationFrame(raf);
  camera(ll, dur);
  lignes(ll);
  const pas = t => {
    const k = dur ? Math.min(1, (t - t0) / dur) : 1, e = sortie(k);
    pos = [depart[0] + (ll[0] - depart[0]) * e, depart[1] + (ll[1] - depart[1]) * e];
    marker.setLngLat([pos[1], pos[0]]);
    if (k < 1) raf = requestAnimationFrame(pas);
  };
  raf = requestAnimationFrame(pas);
}

function afficherRoute(points) {
  if (!Array.isArray(points) || points.length < 2) return;
  const r = points.map(p => [Number(p[0]), Number(p[1])]);
  if (r.some(p => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) return;
  route = r;
  total = r.slice(1).reduce((s, p, i) => s + dist(r[i], p), 0);
  lignes(); pinDestination();
  if (!pos && carteOk) {
    const b = new maplibregl.LngLatBounds();
    r.forEach(p => b.extend([p[1], p[0]]));
    map.fitBounds(b, {padding: 70, maxZoom: 15, duration: 0});
  }
}

function recevoirParcours(points) {
  if (!Array.isArray(points)) return;
  parcours = points.filter(p => Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1])).map(p => [+p[0], +p[1]]);
  lignes();
}

// ---------- interface ----------
function toast(texte) {
  const e = $("toast");
  e.textContent = texte; e.classList.add("on");
  clearTimeout(tToast); tToast = setTimeout(() => e.classList.remove("on"), 3500);
}

let dernierGeocode = 0, dernierePosGeo = null, dernierePosTemps = null, dernierePosRaw = null, vitesseKmh = 0;

async function resoudreLieu(ll) {
  const now = Date.now();
  if (now - dernierGeocode < 25000) return;
  if (dernierePosGeo && dist(dernierePosGeo, ll) < 120) return;
  dernierGeocode = now;
  dernierePosGeo = ll;
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&accept-language=fr&lat=${ll[0]}&lon=${ll[1]}`);
    if (!r.ok) return;
    const j = await r.json();
    const a = j.address || {};
    const rue = a.road || a.pedestrian || a.amenity || "";
    const quartier = a.suburb || a.neighbourhood || a.city_district || a.town || a.city || "";
    const texte = [rue, quartier].filter(Boolean).join(" · ");
    if (texte && $("lieuTxt") && $("lieuActuel")) {
      $("lieuTxt").textContent = texte;
      $("lieuActuel").hidden = false;
    }
  } catch {}
}

function etat(m) {
  if (m.plaque) {
    $("plaque").textContent = m.plaque;
    $("plaquePrefix").textContent = /CUY\s*$/i.test(m.plaque) ? "ID" : "CM";
  }
  if (m.destination) $("dest").textContent = "→ " + m.destination;
  if (m.pos && Number.isFinite(m.pos.lat) && Number.isFinite(m.pos.lng)) {
    const ll = [m.pos.lat, m.pos.lng];
    const now = Date.now();
    if (dernierePosTemps && dernierePosRaw) {
      const dtS = (now - dernierePosTemps) / 1000;
      const dM = dist(dernierePosRaw, ll);
      if (dtS >= 2 && dtS < 120 && dM < 5000) {
        const inst = (dM / dtS) * 3.6;
        vitesseKmh = Math.round(vitesseKmh ? vitesseKmh * 0.6 + inst * 0.4 : inst);
      }
    }
    dernierePosRaw = ll;
    dernierePosTemps = now;
    if (!parcours.length || dist(parcours[parcours.length - 1], ll) >= 15) parcours.push(ll);
    deplacer(ll);
    resoudreLieu(ll);
    derniereMaj = now;
    $("info").textContent = m.reste == null ? "Position reçue. Calcul de l’itinéraire…" :
      (m.reste < 100 ? "Le taxi approche de sa destination." : `${fmt(m.reste)} à vol d’oiseau de la destination.`);
    if ($("telemetrie")) {
      $("telemetrie").hidden = false;
      $("tVitesse").textContent = vitesseKmh > 1 ? `${vitesseKmh} km/h` : "À l'arrêt";
      $("tDist").textContent = m.reste != null ? fmt(m.reste) : "—";
      if (m.reste != null) {
        const vRef = Math.max(vitesseKmh, 22);
        const min = Math.max(1, Math.round((m.reste / 1000) / vRef * 60));
        $("tEta").textContent = m.reste < 100 ? "< 1 min" : `${min} min`;
      } else $("tEta").textContent = "—";
    }
    if (total && m.reste != null) $("barre").style.width = `${Math.round(Math.max(0, Math.min(1, 1 - m.reste / total)) * 100)}%`;
  }
  afficherAlerte(m.alerte);
  if (m.fini) terminer();
  actualiserAge();
}

function afficherAlerte(type) {
  const a = ALERTES[type];
  $("alerte").hidden = !a;
  feuille.classList.toggle("sos", a?.niveau === "sos");
  feuille.classList.toggle("vigilance", a?.niveau === "vigilance");
  if (!a) return;
  $("aTitre").textContent = a.titre;
  $("aTexte").textContent = a.texte;
  $("appels").hidden = a.niveau !== "sos";
}

function actualiserAge() {
  if (termine || !derniereMaj) return;   // ← corrige le badge qui écrasait « Trajet terminé »
  const s = Math.floor((Date.now() - derniereMaj) / 1000);
  $("age").textContent = s < 10 ? "Position reçue à l’instant" : `Dernière position reçue il y a ${s} s`;
  $("age").classList.toggle("vieux", s >= 60);
  live.classList.toggle("attente", s >= 60);
  $("liveTxt").textContent = s >= 300 ? "Aucune nouvelle depuis 5 min" : s >= 60 ? "Position ancienne" : "Trajet en direct";
}

function terminer() {
  if (termine) return;
  termine = true;
  cancelAnimationFrame(raf);
  feuille.classList.remove("sos", "vigilance");
  $("corps").hidden = true;
  $("alerte").hidden = true;
  $("fin").hidden = false;
  $("fTitre").textContent = "Trajet terminé";
  $("fTexte").textContent = "Le trajet est terminé. La personne n’est plus suivie.";
  feuille.classList.add("fini");
  live.classList.remove("attente"); live.classList.add("fini");
  $("liveTxt").textContent = "Trajet terminé";
  if (marker) { marker.remove(); marker = null; }
  if (ws && ws.readyState <= WebSocket.OPEN) { try { ws.close(1000); } catch {} }
}

function connecter() {
  if (termine || !id) return;
  const protocole = location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(`${protocole}//${location.host}/ws/${encodeURIComponent(id)}`);
  ws.onopen = () => { essais = 0; live.classList.remove("attente"); $("liveTxt").textContent = "Connexion établie"; };
  ws.onmessage = e => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === "inconnu") {
      if (termine) return;   // le trajet vient de se terminer normalement
      termine = true;
      $("corps").hidden = true; $("fin").hidden = false;
      $("fTitre").textContent = "Trajet introuvable";
      $("fTexte").textContent = "Ce lien a expiré ou le trajet est déjà terminé.";
      live.classList.add("fini");
      $("liveTxt").textContent = "Trajet indisponible";
    } else if (m.type === "route") afficherRoute(m.points);
    else if (m.type === "parcours") recevoirParcours(m.points);
    else if (m.type === "etat") etat(m);
  };
  ws.onclose = () => {
    if (termine) return;
    live.classList.add("attente");
    $("liveTxt").textContent = "Reconnexion…";
    setTimeout(connecter, Math.min(15000, 1000 * (2 ** Math.min(essais++, 4))));
  };
  ws.onerror = () => ws.close();
}

// ---------- notifications ----------
function decodeCle(cle) {
  const base64 = cle.replace(/-/g, "+").replace(/_/g, "/");
  const brut = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
  return Uint8Array.from(brut, c => c.charCodeAt(0));
}

async function activerNotifications() {
  const bouton = $("notif");
  bouton.disabled = true;
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") throw new Error("Autorise les notifications dans les réglages du navigateur.");
    const cle = await fetch("/vapid").then(r => r.json());
    if (!cle.cle) throw new Error("Les notifications ne sont pas configurées sur ce serveur.");
    const sw = await navigator.serviceWorker.ready;
    const sub = await sw.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: decodeCle(cle.cle)});
    const rep = await fetch(`/trip/${encodeURIComponent(id)}/push`, {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(sub)});
    if (!rep.ok) throw new Error(rep.status === 429 ? "Limite de notifications atteinte pour ce trajet." : "Impossible d’activer les notifications.");
    bouton.hidden = true;
    toast("Tu recevras les alertes sur ce téléphone.");
  } catch (e) { toast(e.message || "Notifications indisponibles sur ce navigateur."); }
  finally { bouton.disabled = false; }
}

async function preparerNotifications() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return;
  try {
    const {cle} = await fetch("/vapid").then(r => r.json());
    if (!cle || Notification.permission === "denied") return;
    const sw = await navigator.serviceWorker.ready;
    if (await sw.pushManager.getSubscription()) return;
    $("notif").hidden = false;
  } catch {}
}

$("notif").addEventListener("click", activerNotifications);
setInterval(actualiserAge, 1000);
setInterval(() => { if (ws?.readyState === WebSocket.OPEN) ws.send("ping"); }, 25000);
connecter();
preparerNotifications();