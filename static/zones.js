const $ = id => document.getElementById(id);
let toutes = [], filtre = "tout", carteOk = false, tToast;

const toast = message => {
  const el = $("toast");
  if (!el) return;
  el.textContent = message;
  el.classList.add("on");
  clearTimeout(tToast);
  tToast = setTimeout(() => el.classList.remove("on"), 3600);
};

const map = new maplibregl.Map({
  container: "zmap",
  style: "/bright-fixed.json",
  center: [11.502, 3.848],
  zoom: 15,
  attributionControl: {compact: true}
});
map.addControl(new maplibregl.NavigationControl({showCompass: false}), "top-right");
const iconesManquantes = new Set();

map.on("styleimagemissing", (e) => {
    const nom = e.id;

    if (iconesManquantes.has(nom)) return;
    iconesManquantes.add(nom);

    const taille = 16;
    const pixels = new Uint8Array(taille * taille * 4);

    map.addImage(nom, {
        width: taille,
        height: taille,
        data: pixels
    });
});
map.on("load", () => {
  map.addSource("z", {type: "geojson", data: {type: "FeatureCollection", features: []}});
  map.addLayer({
    id: "zones", type: "circle", source: "z",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 10, 16, 46],
      "circle-color": ["match", ["get", "niveau"], "grave", "#AD3F35", "#D5A642"],
      "circle-opacity": .5,
      "circle-stroke-width": 2,
      "circle-stroke-color": "#1D3038"
    }
  });
  carteOk = true;
  rendre();
});
map.on("error", e => console.warn("MapLibre :", e.error || e));

function coordonneesValides(z) {
  if (!z || z.lat === null || z.lng === null) return false;
  const lat = Number(z.lat), lng = Number(z.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

function rendre() {
  const donnees = Array.isArray(toutes) ? toutes : [];
  const f = donnees.filter(z => filtre === "tout" || z.type === filtre);
  const valides = f.filter(coordonneesValides);

  if (carteOk) {
    const source = map.getSource("z");
    if (source) source.setData({
      type: "FeatureCollection",
      features: valides.map(z => ({
        type: "Feature",
        properties: {niveau: z.niveau || "attention", n: Number(z.n) || 1, type: z.type || "autre"},
        geometry: {type: "Point", coordinates: [Number(z.lng), Number(z.lat)]}
      }))
    });
  }

  const graves = f.filter(z => z.niveau === "grave").length;
  const titre = $("zTitre"), texte = $("zTexte");
  if (focusLieu) {
    const proches = valides.filter(z => distanceKm(focusLieu.lat, focusLieu.lng, Number(z.lat), Number(z.lng)) <= 2);
    const gravesProches = proches.filter(z => z.niveau === "grave").length;
    if (titre) titre.textContent = focusLieu.nom;
    if (texte) texte.textContent = proches.length
      ? `${proches.length} signalement${proches.length > 1 ? "s" : ""} confirmé${proches.length > 1 ? "s" : ""} à moins de 2 km${gravesProches ? ` (${gravesProches} grave${gravesProches > 1 ? "s" : ""})` : ""}.`
      : "Aucune zone confirmée à moins de 2 km pour ce filtre.";
    return;
  }
  if (titre) titre.textContent = f.length
    ? `${f.length} zone${f.length > 1 ? "s" : ""} signalée${f.length > 1 ? "s" : ""}`
    : "Rien à signaler";
  if (texte) texte.textContent = f.length
    ? (graves
      ? `${graves} en alerte grave. Reste vigilant dans ces secteurs.`
      : "Reste vigilant dans ces secteurs.")
    : "Aucune zone confirmée pour ce filtre sur les 30 derniers jours.";
}

let focusLieu = null, searchMarker = null, userMarker = null, searchTimer = 0;

function distanceKm(lat1, lng1, lat2, lng2) {
  const rad = d => d * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function centrerSur(lat, lng, nom, estUtilisateur = false) {
  focusLieu = {lat, lng, nom};
  map.flyTo({center: [lng, lat], zoom: 14.5, essential: true});
  if (estUtilisateur) {
    if (!userMarker) {
      const el = document.createElement("div");
      el.className = "zuser-dot";
      userMarker = new maplibregl.Marker({element: el}).setLngLat([lng, lat]).addTo(map);
    } else userMarker.setLngLat([lng, lat]);
  } else {
    if (!searchMarker) {
      const el = document.createElement("div");
      el.className = "zpin";
      searchMarker = new maplibregl.Marker({element: el}).setLngLat([lng, lat]).addTo(map);
    } else searchMarker.setLngLat([lng, lat]);
  }
  rendre();
}

const zSearch = $("zSearch"), zClear = $("zClear"), zResults = $("zResults"), zForm = $("zSearchForm"), zLocate = $("zLocate");

function fermerResultats() {
  if (zResults) { zResults.hidden = true; zResults.innerHTML = ""; }
}

async function rechercherLieu(q) {
  if (!q || q.length < 2) return fermerResultats();
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=4&accept-language=fr&q=${encodeURIComponent(q)}`;
    const r = await fetch(url, {headers: {Accept: "application/json"}});
    if (!r.ok) throw new Error("HTTP " + r.status);
    const items = await r.json();
    if (!zResults) return;
    if (!Array.isArray(items) || !items.length) {
      zResults.innerHTML = '<div class="zsearch-item">Aucun lieu trouvé.</div>';
      zResults.hidden = false;
      return;
    }
    zResults.innerHTML = "";
    items.forEach(item => {
      const parts = String(item.display_name || "").split(",");
      const court = parts[0]?.trim() || item.name || "Lieu";
      const suite = parts.slice(1, 4).join(",").trim();
      const b = document.createElement("button");
      b.type = "button";
      b.className = "zsearch-item";
      b.innerHTML = `<strong></strong>${suite ? "<small></small>" : ""}`;
      b.querySelector("strong").textContent = court;
      if (suite) b.querySelector("small").textContent = suite;
      b.addEventListener("click", () => {
        if (zSearch) zSearch.value = court;
        if (zClear) zClear.hidden = false;
        fermerResultats();
        centrerSur(Number(item.lat), Number(item.lon), court, false);
      });
      zResults.appendChild(b);
    });
    zResults.hidden = false;
  } catch {
    toast("Recherche indisponible. Vérifie ta connexion.");
  }
}

zSearch?.addEventListener("input", e => {
  const q = e.target.value.trim();
  if (zClear) zClear.hidden = !q;
  clearTimeout(searchTimer);
  if (!q) { fermerResultats(); focusLieu = null; rendre(); return; }
  searchTimer = setTimeout(() => rechercherLieu(q), 380);
});

zForm?.addEventListener("submit", e => {
  e.preventDefault();
  rechercherLieu(zSearch?.value.trim() || "");
});

zClear?.addEventListener("click", () => {
  if (zSearch) zSearch.value = "";
  zClear.hidden = true;
  fermerResultats();
  focusLieu = null;
  if (searchMarker) { searchMarker.remove(); searchMarker = null; }
  rendre();
});

zLocate?.addEventListener("click", () => {
  if (!navigator.geolocation) return toast("Localisation indisponible.");
  toast("Recherche de ta position…");
  navigator.geolocation.getCurrentPosition(
    pos => {
      fermerResultats();
      centrerSur(pos.coords.latitude, pos.coords.longitude, "Autour de toi", true);
    },
    () => toast("Autorise la localisation pour centrer la carte."),
    {enableHighAccuracy: true, timeout: 12000, maximumAge: 30000}
  );
});

async function chargerZones() {
  const titre = $("zTitre"), texte = $("zTexte");
  try {
    const r = await fetch("/zones", {headers: {Accept: "application/json"}, cache: "no-store"});
    if (!r.ok) throw new Error(`Erreur API ${r.status}`);
    const j = await r.json();
    if (!Array.isArray(j)) throw new Error("Format de réponse API invalide");
    toutes = j;
    rendre();
  } catch (e) {
    console.error("Chargement des zones :", e);
    toutes = [];
    rendre();
    if (titre) titre.textContent = "Zones indisponibles";
    if (texte) texte.textContent = "Impossible de charger les zones. Réessaie plus tard.";
  }
}

const filtres = $("filtres");
if (filtres && typeof pillGlide === "function") {
  pillGlide(filtres, type => { filtre = type || "tout"; rendre(); });
}
chargerZones();

const signaler = $("signaler"), annuler = $("annuler"), voile = $("voile");
if (signaler && voile) signaler.onclick = () => voile.classList.add("on");
if (annuler && voile) annuler.onclick = () => voile.classList.remove("on");

document.querySelectorAll("[data-s]").forEach(button => {
  button.onclick = () => {
    if (voile) voile.classList.remove("on");
    if (!S.refresh) {
      toast("Connecte-toi avant d'envoyer un signalement.");
      location.href = "/";
      return;
    }
    if (!navigator.geolocation) return toast("Localisation indisponible.");
    navigator.geolocation.getCurrentPosition(async position => {
      try {
        const r = await api("/signalement", {
          method: "POST",
          headers: JSON_H,
          body: JSON.stringify({
            lat: position.coords.latitude,
            lng: position.coords.longitude,
            type: button.dataset.s
          })
        });
        if (r.ok) {
          toast("Signalement reçu. Il sera publié après vérification.");
        } else if (r.status === 401) {
          toast("Ta session a expiré. Reconnecte-toi.");
        } else if (r.status === 429) {
          toast("Limite de signalements atteinte. Réessaie plus tard.");
        } else {
          const detail = await r.json().catch(() => ({}));
          toast(detail.detail || "Envoi impossible.");
        }
      } catch (e) {
        console.error("Envoi du signalement :", e);
        toast("Pas de réseau. Réessaie.");
      }
    }, (err) => {
        console.error("GPS :", err.code, err.message);
        toast("Erreur GPS " + err.code + " : " + err.message);
    }, {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 30000
    });
  };
});
