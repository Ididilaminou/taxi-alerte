// if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

const $ = i => document.getElementById(i);
const v = i => $(i).value.trim();
let id, cle, debut, tick, wl = null, lien = "";
let queue = [], derniere = null, dernierEnvoi = 0, derniereOk = 0;
let envoiEnCours = false, erreurGps = "", reseauKo = false, tSos = null, tToast = null;
let micro = null, rec = null;
const entetes = () => ({"Content-Type": "application/json", "X-Cle": cle});

// ---------- GPS : natif Android (marche écran verrouillé) ou navigateur ----------
const natif = !!window.Capacitor?.isNativePlatform?.();
const BG = natif ? (window.Capacitor.Plugins?.BackgroundGeolocation || window.Capacitor.registerPlugin?.("BackgroundGeolocation")) : null;
let gpsId = null;

async function demarrerGps() {
  if (BG) {
    try {
      gpsId = await BG.addWatcher({
        backgroundTitle: "Taxi Alerte",
        backgroundMessage: "Ton trajet est partagé avec ton proche.",
        requestPermissions: true,
        stale: false,
        distanceFilter: 0
      }, (loc, err) => {
        if (err) {
          if (err.code === "NOT_AUTHORIZED") {
            erreurGps = "Autorise la localisation pour Taxi Alerte dans les réglages. Sans elle, ton proche ne peut pas te suivre.";
            BG.openSettings();
          } else erreurGps = "Le GPS ne répond pas.";
          rafraichir();
          return;
        }
        onPos({coords: {latitude: loc.latitude, longitude: loc.longitude, accuracy: loc.accuracy}});
      });
    } catch {
      erreurGps = "Impossible de démarrer le suivi GPS.";
      rafraichir();
    }
    return;
  }
  gpsId = navigator.geolocation.watchPosition(onPos, err => {
    const m = {
      1: "Autorise la localisation dans les réglages du navigateur, puis recharge la page. Sans elle, ton proche ne peut pas te suivre.",
      2: "Ton téléphone ne trouve pas ta position. Vérifie que le GPS est activé.",
      3: "Le GPS met trop de temps à répondre. Vérifie que la localisation est activée."
    };
    erreurGps = m[err.code] || "Le GPS ne répond pas.";
    rafraichir();
  }, {enableHighAccuracy: true, maximumAge: 5000, timeout: 20000});
}

function arreterGps() {
  if (gpsId === null) return;
  if (BG) BG.removeWatcher({id: gpsId}).catch(() => {});
  else navigator.geolocation.clearWatch(gpsId);
  gpsId = null;
}

// ---------- utilitaires ----------
function vue(nom) {
  document.querySelectorAll(".vue").forEach(e => e.classList.toggle("on", e.id === nom));
  window.taxiAlerteAccueilSync?.();
  window.scrollTo(0, 0);
}
function toast(t) {
  const e = $("toast");
  e.textContent = t; e.classList.add("on");
  clearTimeout(tToast); tToast = setTimeout(() => e.classList.remove("on"), 3400);
}
function secouer(el) { el.classList.remove("secoue"); void el.offsetWidth; el.classList.add("secoue"); }
function numero(brut) {
  const n = brut.replace(/\D/g, "");
  return !n ? "" : n.length === 9 ? "237" + n : n;
}

// ---------- micro (SOS uniquement, avec consentement) ----------
const consentAudio = () => { try { return localStorage.getItem("consent_audio") === "1"; } catch { return false; } };
async function ouvrirMicro(silencieux = false) {
  if (micro || !consentAudio() || !navigator.mediaDevices?.getUserMedia) return;
  try { micro = await navigator.mediaDevices.getUserMedia({audio: true}); }
  catch { if (!silencieux) toast("Micro refusé : l'audio du SOS ne sera pas enregistré."); }
}
function arreterMicro() {
  if (rec && rec.state !== "inactive") { try { rec.stop(); } catch {} }
  if (micro) micro.getTracks().forEach(p => p.stop());
  rec = micro = null;
}

// ---------- plaque / QR ----------
function prefixeTaxi(val) {
  const prefixe = /CUY\s*$/i.test(val.trim()) ? "ID" : "CM";
  $("plaquePrefix").textContent = prefixe;
  $("fPrefix").textContent = prefixe;
}
function formaterIdentifiant(val) {
  const compact = val.toUpperCase().replace(/[\s-]/g, "");
  const match = compact.match(/^([A-Z]{2})(\d{3})([A-Z]{2})$/);
  return match ? `${match[1]} ${match[2]} ${match[3]}` : val;
}
$("plaque").addEventListener("input", e => {
  const valeur = e.target.value.trim();
  try {
    const url = new URL(valeur);
    if (url.hostname.toLowerCase() === "verify.taxi-yaounde.com") {
      const code = trouverIdentifiantQr(url.pathname.split("/").filter(Boolean).pop() || "");
      if (code) e.target.value = code.valeur;
    }
  } catch {}
  prefixeTaxi(e.target.value);
});

let qrStream = null, qrFrame = 0, qrActif = false, dernierScanQr = 0;
const qrCanvas = document.createElement("canvas"), qrContext = qrCanvas.getContext("2d", {willReadFrequently: true});

function trouverIdentifiantQr(raw) {
  const candidats = [String(raw || "").trim()];
  try { candidats.unshift(decodeURIComponent(candidats[0])); } catch {}
  const ajouterObjet = obj => {
    if (!obj || typeof obj !== "object") return;
    for (const [k, val] of Object.entries(obj)) {
      if (typeof val === "string" && /plaque|immatric|license|plate|registration|vehicule|vehicle|identifiant|portiere|door/i.test(k)) candidats.unshift(val.trim());
      else if (val && typeof val === "object") ajouterObjet(val);
    }
  };
  try { ajouterObjet(JSON.parse(candidats[0])); } catch {}
  try {
    const u = new URL(candidats[candidats.length - 1]);
    if (u.hostname.toLowerCase() === "verify.taxi-yaounde.com") {
      const code = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || "");
      if (code) candidats.unshift(code);
    }
    for (const [k, val] of u.searchParams) {
      if (/plaque|immatric|license|plate|registration|vehicule|vehicle|identifiant|portiere|door/i.test(k)) candidats.unshift(val.trim());
    }
  } catch {}
  for (const texte of candidats) {
    const porte = texte.match(/\b\d{2}[\s-]*\d{3}[\s-]*CUY\b/i);
    if (porte) return {valeur: porte[0].replace(/\s+/g, " ").toUpperCase(), type: "identifiant"};
    const plaque = texte.match(/\b[A-Z]{1,3}[ -]?\d{2,4}[ -]?[A-Z]{1,3}\b/i);
    if (plaque) return {valeur: formaterIdentifiant(plaque[0]), type: "plaque"};
  }
  const brut = candidats[0];
  if (brut && brut.length <= 20 && !/^https?:\/\//i.test(brut) && /^[A-Z0-9][A-Z0-9 -]{1,19}$/i.test(brut))
    return {valeur: brut.replace(/\s+/g, " ").toUpperCase(), type: "identifiant"};
  return null;
}

function arreterCameraQr() {
  qrActif = false;
  cancelAnimationFrame(qrFrame);
  if (qrStream) qrStream.getTracks().forEach(p => p.stop());
  qrStream = null;
  $("qrVideo").srcObject = null;
}

function fermerScannerQr() {
  arreterCameraQr();
  $("qrZone").hidden = true;
  $("btnScanner").disabled = false;
}

function resultatQr(raw) {
  arreterCameraQr();
  $("qrVideo").hidden = true;
  const trouve = trouverIdentifiantQr(raw);
  if (trouve) {
    $("plaque").value = trouve.valeur;
    prefixeTaxi(trouve.valeur);
    $("qrStatus").textContent = `${trouve.type === "plaque" ? "Plaque" : "Identifiant de taxi"} lu : ${trouve.valeur}. Vérifie-le avant de démarrer.`;
    toast("Identifiant du taxi ajouté.");
    setTimeout(fermerScannerQr, 1800);
    return;
  }
  $("qrStatus").textContent = "Le QR ne contient pas directement la plaque. Vérifie le numéro unique peint sur la portière et saisis-le à la place.";
  try {
    const u = new URL(raw);
    if (["taxiyaounde.com", "www.taxiyaounde.com", "verify.taxi-yaounde.com"].includes(u.hostname.toLowerCase())) {
      const el = $("qrOpenLink");
      if (el) { el.href = u.href; el.hidden = false; }
    }
  } catch {}
}

async function ouvrirScannerQr() {
  if (!navigator.mediaDevices?.getUserMedia) return toast("La caméra nécessite une page sécurisée (HTTPS).");
  $("btnScanner").disabled = true;
  $("qrVideo").hidden = false;
  $("qrOpenLink").hidden = true;
  $("qrStatus").textContent = "Autorise la caméra et vise le QR de la portière.";
  $("qrZone").hidden = false;
  try {
    qrStream = await navigator.mediaDevices.getUserMedia({video: {facingMode: {ideal: "environment"}}, audio: false});
    const video = $("qrVideo");
    video.srcObject = qrStream;
    await video.play();
    dernierScanQr = 0;
    let detecteur = null;
    if ("BarcodeDetector" in window) {
      try { detecteur = new BarcodeDetector({formats: ["qr_code"]}); } catch {}
    }
    qrActif = true;
    const lire = async () => {
      if (!qrActif) return;
      const maintenant = performance.now();
      if (maintenant - dernierScanQr < 180) { qrFrame = requestAnimationFrame(lire); return; }
      dernierScanQr = maintenant;
      try {
        let texte = "";
        if (detecteur) {
          const codes = await detecteur.detect(video);
          if (codes.length) texte = codes[0].rawValue;
        } else if (video.videoWidth && video.videoHeight) {
          const ratio = Math.min(1, 900 / video.videoWidth);
          qrCanvas.width = Math.round(video.videoWidth * ratio); qrCanvas.height = Math.round(video.videoHeight * ratio);
          qrContext.drawImage(video, 0, 0, qrCanvas.width, qrCanvas.height);
          const code = jsQR(qrContext.getImageData(0, 0, qrCanvas.width, qrCanvas.height).data, qrCanvas.width, qrCanvas.height, {inversionAttempts: "attemptBoth"});
          if (code) texte = code.data;
        }
        if (texte) return resultatQr(texte);
      } catch {}
      if (qrActif) qrFrame = requestAnimationFrame(lire);
    };
    lire();
  } catch (e) {
    arreterCameraQr();
    $("btnScanner").disabled = false;
    $("qrStatus").textContent = e.name === "NotAllowedError" ? "Autorise l’accès à la caméra dans ton navigateur, puis réessaie." : "Impossible d’ouvrir la caméra. Tu peux saisir la plaque ou le numéro de portière.";
  }
}

$("btnScanner").addEventListener("click", ouvrirScannerQr);
$("btnStopScan").addEventListener("click", fermerScannerQr);
document.addEventListener("visibilitychange", () => { if (document.hidden && qrActif) fermerScannerQr(); });

// ---------- trajet ----------
async function demarrer() {
  const plaque = v("plaque"), dest = v("dest"), proche = v("proche");
  if (!plaque) { secouer($("plaque").parentElement); $("plaque").focus(); return toast("Indique la plaque du taxi pour démarrer."); }
  if (!dest) { secouer($("dest")); $("dest").focus(); return toast("Indique ta destination pour démarrer."); }
  if (!window.isSecureContext) return toast("La localisation GPS nécessite une page sécurisée (HTTPS).");
  if (!BG && !navigator.geolocation) return toast("La localisation GPS n’est pas disponible sur ce navigateur.");
  const b = $("go");
  charge(b, true); b.textContent = "Démarrage…";
  try {
    const r = await api("/trip", {method: "POST", headers: JSON_H, body: JSON.stringify({plaque, destination: dest})});
    if (r.status === 401) { charge(b, false); b.textContent = "Créer et partager le trajet"; return vue("connexion"); }
    if (r.status === 429) throw "429";
    if (!r.ok) throw 0;
    const j = await r.json();
    id = j.id; cle = j.cle;
  } catch (e) {
    charge(b, false); b.textContent = "Créer et partager le trajet";
    return toast(e === "429" ? "Trop de trajets créés en peu de temps. Réessaie dans une heure."
                             : "Pas de réseau. Connecte-toi à internet, puis réessaie.");
  }
  debut = Date.now();
  try {
    localStorage.setItem("trajet", JSON.stringify({id, cle, plaque, dest, proche, debut}));
    localStorage.setItem("proche", proche);
  } catch {}
  await ouvrirMicro();
  lancer(plaque, dest);
  charge(b, false); b.textContent = "Créer et partager le trajet";
  partager();
}

function lancer(plaque, dest) {
  lien = (window.BASE_URL || location.origin) + "/suivi/" + id;
  $("fPlaque").textContent = plaque.toUpperCase();
  prefixeTaxi(plaque);
  $("fDest").textContent = "→ " + dest;
  demarrerGps();
  garderEcran();
  tick = setInterval(rafraichir, 1000);
  rafraichir();
  vue("route");
}

function rafraichir() {
  let mode = "attente", titre = "Ton proche te suit", texte = "Recherche de ta position…";
  if (erreurGps) { mode = "erreur"; titre = "Localisation bloquée"; texte = erreurGps; }
  else if (reseauKo) {
    const n = queue.length;
    titre = "Hors connexion";
    texte = `${n} position${n > 1 ? "s" : ""} gardée${n > 1 ? "s" : ""}. Envoi dès que tu captes.`;
  } else if (derniereOk) {
    mode = "ok";
    const s = Math.round((Date.now() - derniereOk) / 1000);
    texte = s < 5 ? "Position envoyée à l'instant" : `Dernière position envoyée il y a ${s} s`;
  }
  $("radar").dataset.mode = mode;
  $("titre").textContent = titre;
  $("sous").textContent = texte;
  const m = Math.floor((Date.now() - debut) / 60000);
  const age = derniereOk ? (Date.now() - derniereOk) / 1000 : 60;
  $("coeur").style.setProperty("--y", (2 + Math.min(age, 60) / 60 * 20) + "px");
  $("route").classList.toggle("chargement", !derniereOk && !erreurGps && !reseauKo);
  $("fTemps").textContent = m < 1 ? "En route depuis moins d'une minute" : `En route depuis ${m} min`;
}

async function garderEcran() { try { wl = await navigator.wakeLock.request("screen"); } catch {} }
document.addEventListener("visibilitychange", () => {
  if (id && document.visibilityState === "visible") garderEcran();
});

function onPos(p) {
  erreurGps = "";
  derniere = {lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy || 0)};
  const now = Date.now();
  if (now - dernierEnvoi < 8000) return;
  dernierEnvoi = now;
  queue.push({...derniere, ts: now / 1000});
  if (queue.length > 3) queue.shift();
  flush();
}

async function flush() {
  if (envoiEnCours || !id) return;
  envoiEnCours = true;
  try {
    while (queue.length) {
      let r;
      try {
        r = await fetch(`/trip/${id}/pos`, {method: "POST", headers: entetes(), body: JSON.stringify(queue[0])});
      } catch {
        reseauKo = true; rafraichir(); setTimeout(flush, 5000); return;
      }
      if (r.status === 404 || r.status === 403) {
        try { localStorage.removeItem("trajet"); } catch {}
        location.reload(); return;
      }
      if (r.status === 401) {
        try { localStorage.removeItem("trajet"); } catch {}
        finLocal("Trajet expiré", "Le lien de suivi n'est plus valide. Relance un trajet.");
        return;
      }
      if (!r.ok) { setTimeout(flush, 5000); return; }
      reseauKo = false; derniereOk = Date.now();
      queue.shift();
      const j = await r.json();
      if (j.arrive) return finLocal("Tu es arrivé", "Le trajet s'est terminé tout seul à destination. Ta position est effacée.");
      rafraichir();
    }
  } finally { envoiEnCours = false; }
}
window.addEventListener("online", flush);

async function partager() {
  const plaque = v("plaque") || $("fPlaque").textContent;
  const dest = v("dest") || $("fDest").textContent.replace("→ ", "");
  const msg = `🚕 Je prends le taxi ${plaque} en direction de ${dest}.\n\nPeux-tu ouvrir ce lien maintenant et suivre mon trajet sur la carte jusqu’à mon arrivée ? Garde la page à portée de main pour voir ma position et réagir si je t’envoie une alerte.\n\n📍 ${lien}`;
  const n = numero(v("proche"));

  const copier = async () => {
    try {
      if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(msg); toast("Lien copié. Envoie-le à ton proche."); }
      else throw new Error();
    } catch {
      const ta = document.createElement("textarea");
      ta.value = msg; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); toast("Lien copié. Envoie-le à ton proche."); }
      catch { toast("Copie impossible. Appuie sur « Renvoyer le lien »."); }
      ta.remove();
    }
  };

  if (navigator.share) {
    try { await navigator.share({title: "Mon trajet Taxi Alerte", text: msg}); }
    catch { await copier(); }
  } else if (n) {
    window.open(`https://wa.me/${n}?text=${encodeURIComponent(msg)}`, "_blank", "noopener");
  } else {
    await copier();
  }
}

// ---------- SOS : appui long de 2 secondes ----------
const bs = $("sos");
const armer = () => { bs.classList.add("hold"); navigator.vibrate?.(15); tSos = setTimeout(declencherSos, 2000); };
const annuler = () => { clearTimeout(tSos); bs.classList.remove("hold"); };
bs.addEventListener("pointerdown", armer);
["pointerup", "pointerleave", "pointercancel"].forEach(e => bs.addEventListener(e, annuler));
bs.addEventListener("keydown", e => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); armer(); } });
bs.addEventListener("keyup", annuler);
bs.addEventListener("contextmenu", e => e.preventDefault());

async function demarrerAudio(silencieux = false) {
  if (rec) return;
  await ouvrirMicro(silencieux);
  if (!micro) { if (!silencieux) toast("SOS envoyé, mais le micro est indisponible."); return; }
  if (!window.MediaRecorder || !MediaRecorder.isTypeSupported("audio/webm")) {
    if (!silencieux) toast("Cet appareil ne peut pas enregistrer l'audio.");
    return;
  }

  const tid = id, k = cle;   // figés : finLocal() remet id à null avant le dernier morceau
  let n = 0, file = Promise.resolve();
  try {
    rec = new MediaRecorder(micro, {mimeType: "audio/webm"});
    rec.ondataavailable = e => {
      if (!e.data || !e.data.size) return;
      const num = n++, fd = new FormData();
      fd.append("f", e.data, `audio-${num}.webm`);
      file = file.then(async () => {   // envoi dans l'ordre, un morceau à la fois
        const r = await fetch(`/trip/${tid}/audio/${num}`, {method: "POST", headers: {"X-Cle": k}, body: fd});
        if (!r.ok) throw new Error("HTTP " + r.status);
      }).catch(() => { if (!silencieux) toast("Un morceau audio n'a pas été transmis."); });
    };
    rec.onerror = () => { if (!silencieux) toast("Erreur pendant l'enregistrement audio."); };
    rec.start(2000);
    if (!silencieux) toast("Enregistrement audio SOS activé.");
  } catch {
    rec = null;
    if (!silencieux) toast("Impossible de démarrer l'enregistrement audio.");
  }
}

async function envoyerSos(tid) {
  for (let i = 0; i < 3; i++) {   // 3 essais si le réseau coupe
    try {
      const r = await fetch(`/trip/${tid}/sos`, {method: "POST", headers: entetes()});
      if (r.ok) return true;
    } catch {}
    await new Promise(ok => setTimeout(ok, 2000));
  }
  return false;
}

// ---------- SOS invisible / silencieux (aucun son, vibration, ni changement visible) ----------
let dernierSosSilencieux = 0, tapsDiscrets = [];
async function declencherSosSilencieux() {
  if (!id) return false;
  const now = Date.now();
  if (now - dernierSosSilencieux < 30000) return false;
  dernierSosSilencieux = now;
  const ok = await envoyerSos(id);
  if (ok) await demarrerAudio(true);
  return ok;
}
window.taxiAlerteSilentSos = declencherSosSilencieux;

// Geste discret dans l'app : 5 appuis rapides (< 2 s) sur le badge radar ou le logo en trajet
function enregistrerTapDiscret() {
  if (!id) return;
  const now = Date.now();
  tapsDiscrets = tapsDiscrets.filter(ts => now - ts < 2000);
  tapsDiscrets.push(now);
  if (tapsDiscrets.length >= 5) {
    tapsDiscrets = [];
    declencherSosSilencieux();
  }
}
$("radar")?.addEventListener("pointerdown", enregistrerTapDiscret);
document.querySelector(".app-header .brand")?.addEventListener("pointerdown", enregistrerTapDiscret);

async function declencherSos() {
  if (!id) return toast("Aucun trajet actif.");
  navigator.vibrate?.([200, 100, 200]);
  bs.classList.remove("hold"); bs.classList.add("envoye");
  $("sosTxt").textContent = "Alerte envoyée";

  const ok = await envoyerSos(id);
  if (ok) { toast("SOS transmis. Ton proche est prévenu."); await demarrerAudio(false); }
  else toast("Impossible de confirmer l'envoi du SOS. Appelle le 117.");

  setTimeout(() => { bs.classList.remove("envoye"); $("sosTxt").textContent = "Maintiens 2 s"; }, 5000);
  // on ne quitte pas la page : cela couperait l'enregistrement
}

// ---------- fin de trajet ----------
$("btnFin").onclick = () => $("voile").classList.add("on");
$("non").onclick = () => $("voile").classList.remove("on");
$("oui").onclick = async () => {
  $("voile").classList.remove("on");
  await fetch(`/trip/${id}/fin`, {method: "POST", headers: entetes()}).catch(() => {});
  finLocal("Bien arrivé", "Le trajet est terminé. Ta position est effacée et ton proche ne te suit plus.");
};
$("btnPartage").onclick = partager;
$("tripForm").addEventListener("submit", e => { e.preventDefault(); demarrer(); });

function finLocal(titre, texte) {
  arreterGps();
  clearInterval(tick);
  arreterMicro();
  if (wl) wl.release().catch(() => {});
  try { localStorage.removeItem("trajet"); } catch {}
  queue = []; id = null; derniereOk = 0;
  $("finTitre").textContent = titre;
  $("finTexte").textContent = texte;
  vue("fin");
}

// reprise après rechargement
(function reprendre() {
  let s;
  try {
    $("proche").value = localStorage.getItem("proche") || "";
    s = JSON.parse(localStorage.getItem("trajet") || "null");
  } catch { return; }
  if (!s) return;
  id = s.id; cle = s.cle; debut = s.debut || Date.now();
  $("plaque").value = s.plaque; $("dest").value = s.dest; $("proche").value = s.proche;
  lancer(s.plaque, s.dest);
  ouvrirMicro();
})();

$("nouveauTrajet").addEventListener("click", () => location.reload());

// ---------- AUTHENTIFICATION TAXI ALERTE ----------

let telSaisi = "";
let typeVerification = "";
let validationEnCours = false;

const consent = $("consent");

try {
  consent.checked = localStorage.getItem("consent_audio") === "1";
} catch {}

// Afficher un seul formulaire à la fois
function afficherFormulaireAuth(id) {
  [
    "formConnexion",
    "formInscription",
    "formMigration",
    "formCodeAuth"
  ].forEach(formId => {
    $(formId).hidden = formId !== id;
  });
}

// Gestion des erreurs HTTP
async function messageErreurAuth(r, messageDefaut) {
  if (r.status === 401) return "Numéro ou mot de passe incorrect.";
  if (r.status === 403) return "Compte suspendu.";
  if (r.status === 409) return "Ce numéro possède déjà un compte.";
  if (r.status === 429) return "Trop de tentatives. Réessaie plus tard.";
  if (r.status === 422) return "Vérifie les informations saisies.";

  try {
    const data = await r.json();
    if (data.detail) return data.detail;
  } catch {}

  return messageDefaut;
}

// ---------- CONNEXION ----------

$("formConnexion").addEventListener("submit", async e => {
  e.preventDefault();

  const telephone = v("telConnexion");
  const mot_de_passe = $("mdpConnexion").value;

  if (!telephone) {
    secouer($("telConnexion"));
    return $("telConnexion").focus();
  }

  if (mot_de_passe.length < 10) {
    secouer($("mdpConnexion"));
    return $("mdpConnexion").focus();
  }

  const b = $("btnConnexion");
  charge(b, true);

  try {
    const r = await fetch("/auth/connexion", {
      method: "POST",
      headers: JSON_H,
      body: JSON.stringify({
        telephone,
        mot_de_passe,
        appareil: natif ? "android" : "web"
      })
    });

    if (!r.ok) {
      throw await messageErreurAuth(
        r,
        "Connexion impossible. Réessaie."
      );
    }

    garder(await r.json());

    try {
      localStorage.setItem(
        "consent_audio",
        consent.checked ? "1" : "0"
      );
    } catch {}

    $("mdpConnexion").value = "";
    vue("depart");

  } catch (m) {
    toast(typeof m === "string" ? m : "Pas de réseau. Réessaie.");
  } finally {
    charge(b, false);
  }
});

// ---------- OUVRIR LES FORMULAIRES ----------

$("ouvrirInscription").addEventListener("click", () => {
  afficherFormulaireAuth("formInscription");
});

$("ouvrirMigration").addEventListener("click", () => {
  afficherFormulaireAuth("formMigration");
});


// ---------- MOT DE PASSE OUBLIÉ ----------

$("motDePasseOublie").addEventListener("click", async () => {
  const telephone = v("telConnexion");

  if (!telephone) {
    toast("Entre d'abord ton numéro de téléphone.");
    $("telConnexion").focus();
    return;
  }

  const b = $("motDePasseOublie");
  b.disabled = true;

  try {
    const r = await fetch("/auth/mot-de-passe-demander", {
      method: "POST",
      headers: JSON_H,
      body: JSON.stringify({ telephone })
    });

    if (!r.ok) {
      throw await messageErreurAuth(
        r,
        "Impossible de demander la réinitialisation."
      );
    }

    telSaisi = telephone;
    typeVerification = "mot-de-passe";

    $("telAuthRappel").textContent = telephone;
    $("codeAuth").value = "";
    $("mdpMigration").value = "";

    $("champNouveauMdp").hidden = false;
    $("mdpMigration").required = true;

    afficherFormulaireAuth("formCodeAuth");
    $("codeAuth").focus();

    toast("Si ton compte existe, un code SMS sera envoyé.");

  } catch (m) {
    toast(typeof m === "string" ? m : "Pas de réseau. Réessaie.");
  } finally {
    b.disabled = false;
  }
});


$("retourConnexion1").addEventListener("click", () => {
  afficherFormulaireAuth("formConnexion");
});

$("retourConnexion2").addEventListener("click", () => {
  afficherFormulaireAuth("formConnexion");
});

// ---------- INSCRIPTION : DEMANDE DU CODE ----------

$("formInscription").addEventListener("submit", async e => {
  e.preventDefault();

  const nom = v("nomInscription");
  const prenom = v("prenomInscription");
  const telephone = v("telInscription");
  const mot_de_passe = $("mdpInscription").value;
  const confirmation = $("mdpConfirmation").value;

  if (nom.length < 2) {
    secouer($("nomInscription"));
    return $("nomInscription").focus();
  }

  if (prenom.length < 2) {
    secouer($("prenomInscription"));
    return $("prenomInscription").focus();
  }

  if (!telephone) {
    secouer($("telInscription"));
    return $("telInscription").focus();
  }

  if (mot_de_passe.length < 10) {
    toast("Le mot de passe doit contenir au moins 10 caractères.");
    return $("mdpInscription").focus();
  }

  if (mot_de_passe !== confirmation) {
    toast("Les deux mots de passe ne correspondent pas.");
    secouer($("mdpConfirmation"));
    return $("mdpConfirmation").focus();
  }

  const b = $("btnInscription");
  charge(b, true);

  try {
    const r = await fetch("/auth/inscription", {
      method: "POST",
      headers: JSON_H,
      body: JSON.stringify({
        telephone,
        nom,
        prenom,
        mot_de_passe
      })
    });

    if (!r.ok) {
      throw await messageErreurAuth(
        r,
        "Impossible de démarrer l'inscription."
      );
    }

    telSaisi = telephone;
    typeVerification = "inscription";

    $("telAuthRappel").textContent = telephone;
    $("codeAuth").value = "";
    $("champNouveauMdp").hidden = true;
    $("mdpMigration").required = false;

    afficherFormulaireAuth("formCodeAuth");
    $("codeAuth").focus();

    toast("Code SMS envoyé. Vérifie ton téléphone.");

  } catch (m) {
    toast(typeof m === "string" ? m : "Pas de réseau. Réessaie.");
  } finally {
    charge(b, false);
  }
});

// ---------- ANCIEN COMPTE : DEMANDE DU CODE ----------

$("formMigration").addEventListener("submit", async e => {
  e.preventDefault();

  const telephone = v("telMigration");

  if (!telephone) {
    secouer($("telMigration"));
    return $("telMigration").focus();
  }

  const b = $("btnMigration");
  charge(b, true);

  try {
    const r = await fetch("/auth/migration-demander", {
      method: "POST",
      headers: JSON_H,
      body: JSON.stringify({ telephone })
    });

    if (!r.ok) {
      throw await messageErreurAuth(
        r,
        "Impossible de récupérer ce compte."
      );
    }

    telSaisi = telephone;
    typeVerification = "migration";

    $("telAuthRappel").textContent = telephone;
    $("codeAuth").value = "";
    $("mdpMigration").value = "";
    $("champNouveauMdp").hidden = false;
    $("mdpMigration").required = true;

    afficherFormulaireAuth("formCodeAuth");
    $("codeAuth").focus();

    toast("Code SMS envoyé pour récupérer ton compte.");

  } catch (m) {
    toast(typeof m === "string" ? m : "Pas de réseau. Réessaie.");
  } finally {
    charge(b, false);
  }
});

// ---------- VALIDATION DU CODE SMS ----------

$("codeAuth").addEventListener("input", e => {
  e.target.value = e.target.value
    .replace(/\D/g, "")
    .slice(0, 6);

  if (e.target.value.length === 6 && !validationEnCours) {
    $("formCodeAuth").requestSubmit();
  }
});

$("formCodeAuth").addEventListener("submit", async e => {
  e.preventDefault();

  if (validationEnCours) return;

  const code = v("codeAuth");

  if (code.length !== 6) {
    secouer($("codeAuth"));
    return $("codeAuth").focus();
  }

  const b = $("btnCodeAuth");
  const appareil = natif ? "android" : "web";

  let url = "";
  let donnees = {};

  if (typeVerification === "inscription") {
    url = "/auth/valider-inscription";

    donnees = {
      telephone: telSaisi,
      code,
      appareil
    };

  } else if (
    typeVerification === "migration" ||
    typeVerification === "mot-de-passe"
  ) {
    const mot_de_passe = $("mdpMigration").value;

    if (mot_de_passe.length < 10) {
      toast("Le mot de passe doit contenir au moins 10 caractères.");
      return $("mdpMigration").focus();
    }

    url = typeVerification === "migration"
      ? "/auth/migration-valider"
      : "/auth/mot-de-passe-valider";

    donnees = {
      telephone: telSaisi,
      code,
      mot_de_passe,
      appareil
    };

  } else {
    toast("Opération de vérification inconnue.");
    return;
  }

  validationEnCours = true;
  charge(b, true);

  try {
    const r = await fetch(url, {
      method: "POST",
      headers: JSON_H,
      body: JSON.stringify(donnees)
    });

    if (!r.ok) {
      throw await messageErreurAuth(
        r,
        "Code incorrect ou expiré."
      );
    }

    garder(await r.json());

    $("codeAuth").value = "";
    $("mdpMigration").value = "";
    $("mdpInscription").value = "";
    $("mdpConfirmation").value = "";

    try {
      localStorage.setItem(
        "consent_audio",
        consent.checked ? "1" : "0"
      );
    } catch {}

    typeVerification = "";
    telSaisi = "";

    vue("depart");

  } catch (m) {
    secouer($("codeAuth"));
    toast(typeof m === "string" ? m : "Pas de réseau. Réessaie.");
  } finally {
    validationEnCours = false;
    charge(b, false);
  }
});

// ---------- CHANGER DE NUMÉRO ----------

$("changerAuth").addEventListener("click", () => {
  $("codeAuth").value = "";

  if (typeVerification === "inscription") {
    afficherFormulaireAuth("formInscription");
    $("telInscription").focus();

  } else if (
    typeVerification === "migration" ||
    typeVerification === "mot-de-passe"
  ) {
    afficherFormulaireAuth("formMigration");
    $("telMigration").focus();

  } else {
    afficherFormulaireAuth("formConnexion");
  }
});


// démarrage : trajet actif → suivi ; sinon → écran d'accueil animé
const enTrajet = () => $("route").classList.contains("on");
if (!enTrajet()) vue("accueil");
if (S.refresh) rafraichirSession().catch(() => {});

$("btnCommencer")?.addEventListener("click", () => {
  const acc = $("accueil");
  const cible = S.refresh ? "depart" : "connexion";
  if (acc) {
    acc.classList.add("quitte");
    setTimeout(() => { acc.classList.remove("quitte"); vue(cible); }, 250);
  } else {
    vue(cible);
  }
});

// ---------- magnetic + origine du progress ----------
document.addEventListener("pointerdown", e => {
  const b = e.target.closest(".prog"); if (!b) return;
  const r = b.getBoundingClientRect();
  b.style.setProperty("--ox", (e.clientX - r.left) + "px"); b.style.setProperty("--oy", (e.clientY - r.top) + "px");
});
if (matchMedia("(hover:hover) and (pointer:fine)").matches) document.querySelectorAll(".magnet").forEach(b => {
  b.addEventListener("pointermove", e => {
    const r = b.getBoundingClientRect();
    b.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * .18}px,${(e.clientY - r.top - r.height / 2) * .28}px)`;
  });
  b.addEventListener("pointerleave", () => { b.style.transform = ""; });
});