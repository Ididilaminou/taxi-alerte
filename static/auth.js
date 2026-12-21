// static/auth.js — connexion, inscription, récupération d'ancien compte, mot de passe oublié
(() => {
  "use strict";
  const g = id => document.getElementById(id);
  const FORMS = ["formConnexion", "formInscription", "formMigration", "formCodeAuth"];
  const appareil = window.Capacitor?.isNativePlatform?.() ? "android" : "web";
  let mode = "", tel = "";   // mode : inscription | migration | reset

  const montrer = nom => FORMS.forEach(f => { g(f).hidden = f !== nom; });
  const post = (url, corps) => fetch(url, {method: "POST", headers: JSON_H, body: JSON.stringify(corps)});
  async function echec(r, defaut) {
    try { const j = await r.json(); if (typeof j.detail === "string") return j.detail; } catch {}
    return defaut;
  }
  const message = e => typeof e === "string" ? e : "Pas de réseau. Réessaie.";
  const terminer = j => {
    garder(j);
    ["mdpConnexion", "mdpInscription", "mdpConfirmation", "mdpMigration", "codeAuth"].forEach(i => { g(i).value = ""; });
    vue("depart");
  };

  const consent = g("consent");
  try { consent.checked = localStorage.getItem("consent_audio") === "1"; } catch {}

  function attendreCode(m, t) {
    mode = m; tel = t;
    g("telAuthRappel").textContent = t;
    g("champNouveauMdp").hidden = m === "inscription";
    g("codeAuth").value = ""; g("mdpMigration").value = "";
    montrer("formCodeAuth");
    g("codeAuth").focus();
  }

  function ouvrirRecuperation(m) {
    mode = m;
    const f = g("formMigration"), reset = m === "reset";
    f.querySelector("span").textContent = reset ? "Mot de passe oublié" : "Ancien utilisateur";
    f.querySelector("h2").textContent = reset ? "Réinitialiser ton mot de passe" : "Récupérer ton compte";
    f.querySelector("p").textContent = reset
      ? "Nous t'envoyons un code par SMS pour en choisir un nouveau."
      : "Nous allons vérifier ton numéro avant de te permettre de créer un mot de passe.";
    g("telMigration").value = g("telConnexion").value;
    montrer("formMigration");
  }

  g("ouvrirInscription").onclick = () => montrer("formInscription");
  g("ouvrirMigration").onclick = () => ouvrirRecuperation("migration");
  g("motDePasseOublie").onclick = () => ouvrirRecuperation("reset");
  g("retourConnexion1").onclick = g("retourConnexion2").onclick = () => montrer("formConnexion");
  g("changerAuth").onclick = () => montrer(mode === "inscription" ? "formInscription" : "formMigration");

  // connexion
  g("formConnexion").addEventListener("submit", async e => {
    e.preventDefault();
    const t = g("telConnexion").value.trim(), m = g("mdpConnexion").value;
    if (!t) { secouer(g("telConnexion")); return g("telConnexion").focus(); }
    if (m.length < 10) { secouer(g("mdpConnexion")); return toast("Le mot de passe fait au moins 10 caractères."); }
    const b = g("btnConnexion"); charge(b, true);
    try {
      const r = await post("/auth/connexion", {telephone: t, mot_de_passe: m, appareil});
      if (!r.ok) throw await echec(r, "Connexion impossible.");
      try { localStorage.setItem("consent_audio", consent.checked ? "1" : "0"); } catch {}
      terminer(await r.json());
    } catch (err) { secouer(g("mdpConnexion")); toast(message(err)); }
    finally { charge(b, false); }
  });

  // inscription : envoie le code SMS
  g("formInscription").addEventListener("submit", async e => {
    e.preventDefault();
    const nom = g("nomInscription").value.trim(), prenom = g("prenomInscription").value.trim();
    const t = g("telInscription").value.trim(), m = g("mdpInscription").value, c = g("mdpConfirmation").value;
    if (nom.length < 2 || prenom.length < 2 || !t) return toast("Remplis ton nom, ton prénom et ton numéro.");
    if (m.length < 10) { secouer(g("mdpInscription")); return toast("Mot de passe : 10 caractères minimum."); }
    if (m !== c) { secouer(g("mdpConfirmation")); return toast("Les deux mots de passe ne sont pas identiques."); }
    const b = g("btnInscription"); charge(b, true);
    try {
      const r = await post("/auth/inscription", {telephone: t, nom, prenom, mot_de_passe: m});
      if (!r.ok) throw await echec(r, "Inscription impossible.");
      attendreCode("inscription", t);
    } catch (err) { toast(message(err)); }
    finally { charge(b, false); }
  });

  // ancien compte / mot de passe oublié : envoie le code SMS
  g("formMigration").addEventListener("submit", async e => {
    e.preventDefault();
    const t = g("telMigration").value.trim();
    if (!t) { secouer(g("telMigration")); return g("telMigration").focus(); }
    const b = g("btnMigration"); charge(b, true);
    try {
      const url = mode === "reset" ? "/auth/mot-de-passe-demander" : "/auth/migration-demander";
      const r = await post(url, {telephone: t});
      if (!r.ok) throw await echec(r, "Envoi du code impossible.");
      attendreCode(mode, t);
    } catch (err) { toast(message(err)); }
    finally { charge(b, false); }
  });

  // validation du code
  g("formCodeAuth").addEventListener("submit", async e => {
    e.preventDefault();
    const code = g("codeAuth").value.trim(), m = g("mdpMigration").value;
    if (code.length !== 6) return secouer(g("codeAuth"));
    if (mode !== "inscription" && m.length < 10) { secouer(g("mdpMigration")); return toast("Choisis un mot de passe de 10 caractères minimum."); }
    const b = g("btnCodeAuth"); charge(b, true);
    try {
      let r;
      if (mode === "inscription") r = await post("/auth/valider-inscription", {telephone: tel, code, appareil});
      else r = await post(mode === "reset" ? "/auth/mot-de-passe-valider" : "/auth/migration-valider",
                          {telephone: tel, code, mot_de_passe: m, appareil});
      if (!r.ok) throw await echec(r, "Code incorrect ou expiré.");
      terminer(await r.json());
    } catch (err) { secouer(g("codeAuth")); toast(message(err)); }
    finally { charge(b, false); }
  });

  g("codeAuth").addEventListener("input", e => {
    e.target.value = e.target.value.replace(/\D/g, "").slice(0, 6);
    if (e.target.value.length === 6 && mode === "inscription") g("formCodeAuth").requestSubmit();
  });
})();