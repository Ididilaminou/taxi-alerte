
const $ = id => document.getElementById(id);

const toast = message => {
  const e = $("toast");
  if (!e) return;
  e.textContent = message;
  e.classList.add("on");
  setTimeout(() => e.classList.remove("on"), 3500);
};

const messageProfil = message => {
  const e = $("profilMessage");
  if (e) e.textContent = message;
};

// Nettoyage de session uniquement
const vider = () => {
  try {
    ["refresh", "trajet", "proche"].forEach(k => localStorage.removeItem(k));
  } catch {}
  location.href = "/";
};

 // Déconnexion
$("sortir").onclick = async () => {
  const bouton = $("sortir");
  bouton.disabled = true;

  try {
    if (S.refresh) {
      await api("/auth/sortie", {
        method: "POST",
        headers: JSON_H,
        body: JSON.stringify({refresh: S.refresh})
      });
    }
  } catch (e) {
    console.warn("Déconnexion serveur :", e);
  } finally {
    vider();
  }
};

// Suppression du compte
const b = $("suppr");
let t;

const armer = () => {
  if (t) return;

  b.classList.add("hold");
  navigator.vibrate?.(15);

  t = setTimeout(async () => {
    t = null;
    b.classList.remove("hold");

    try {
      const r = await api("/auth/moi", {method: "DELETE"});

      if (r.ok) {
        vider();
      } else {
        toast("Suppression impossible. Reconnecte-toi puis réessaie.");
      }
    } catch {
      toast("Pas de réseau.");
    }
  }, 2000);
};

const annuler = () => {
  clearTimeout(t);
  t = null;
  b.classList.remove("hold");
};

b.addEventListener("pointerdown", armer);
["pointerup", "pointerleave", "pointercancel"].forEach(e =>
  b.addEventListener(e, annuler)
);

b.addEventListener("keydown", e => {
  if ((e.key === " " || e.key === "Enter") && !e.repeat) {
    e.preventDefault();
    armer();
  }
});

b.addEventListener("keyup", annuler);

// -----------------------------
// CHARGEMENT DU PROFIL
// -----------------------------

const photo = $("photoPreview");
const placeholder = $("photoPlaceholder");
const photoInput = $("photoInput");
const supprimerPhoto = $("supprimerPhoto");

function afficherPhoto(url) {
  if (url) {
    photo.src = url + (url.includes("?") ? "&" : "?") + "v=" + Date.now();
    photo.hidden = false;
    placeholder.hidden = true;
    supprimerPhoto.hidden = false;
  } else {
    photo.removeAttribute("src");
    photo.hidden = true;
    placeholder.hidden = false;
    supprimerPhoto.hidden = true;
  }
}

async function chargerProfil() {
  try {
    const r = await api("/auth/moi");

    if (r.status === 401) {
      messageProfil("Connecte-toi pour accéder à ton profil.");
      return;
    }

    if (!r.ok) {
      throw new Error("Chargement impossible");
    }

    const profil = await r.json();

    $("nom").value = profil.nom || "";
    $("prenom").value = profil.prenom || "";
    $("telephone").value = profil.telephone || "";

    afficherPhoto(profil.photo || null);

  } catch (e) {
    messageProfil("Impossible de charger ton profil. Vérifie ta connexion.");
  }
}

// -----------------------------
// ENREGISTREMENT DES INFORMATIONS
// -----------------------------

$("profileForm").addEventListener("submit", async e => {
  e.preventDefault();

  const bouton = $("enregistrer");
  const nom = $("nom").value.trim();
  const prenom = $("prenom").value.trim();

  if (nom.length < 2 || prenom.length < 2) {
    messageProfil("Le nom et le prénom doivent contenir au moins 2 caractères.");
    return;
  }

  charge(bouton, true);
  messageProfil("Enregistrement en cours...");

  try {
    const r = await api("/auth/moi", {
      method: "PUT",
      headers: JSON_H,
      body: JSON.stringify({nom, prenom})
    });

    const data = await r.json().catch(() => ({}));

    if (!r.ok) {
      throw new Error(data.detail || "Enregistrement impossible.");
    }

    messageProfil("Tes informations ont été enregistrées.");

    $("nom").value = data.nom || nom;
    $("prenom").value = data.prenom || prenom;

  } catch (e) {
    messageProfil(e.message || "Erreur réseau. Réessaie.");
  } finally {
    charge(bouton, false);
  }
});

// -----------------------------
// CHOIX ET ENVOI DE LA PHOTO
// -----------------------------

$("choisirPhoto").addEventListener("click", () => {
  photoInput.click();
});

photoInput.addEventListener("change", async () => {
  const fichier = photoInput.files[0];

  if (!fichier) return;

  const formats = ["image/jpeg", "image/png", "image/webp"];

  if (!formats.includes(fichier.type)) {
    toast("Format accepté : JPG, PNG ou WEBP.");
    photoInput.value = "";
    return;
  }

  if (fichier.size > 2 * 1024 * 1024) {
    toast("La photo ne doit pas dépasser 2 Mo.");
    photoInput.value = "";
    return;
  }

  // Prévisualisation locale
  const anciennePhoto = photo.src;
  const ancienneVisibilite = photo.hidden;
  const anciennePlace = placeholder.hidden;

  const urlLocale = URL.createObjectURL(fichier);
  photo.src = urlLocale;
  photo.hidden = false;
  placeholder.hidden = true;

  messageProfil("Envoi de la photo en cours...");

  const formulaire = new FormData();
  formulaire.append("photo", fichier);

  try {
    const r = await api("/auth/moi/photo", {
      method: "POST",
      body: formulaire
    });

    const data = await r.json().catch(() => ({}));

    if (!r.ok) {
      throw new Error(data.detail || "Envoi de la photo impossible.");
    }

    afficherPhoto(data.photo);
    messageProfil("Photo de profil mise à jour.");
    toast("Photo enregistrée.");

  } catch (e) {
    photo.src = anciennePhoto;
    photo.hidden = ancienneVisibilite;
    placeholder.hidden = anciennePlace;

    messageProfil(e.message || "Erreur lors de l'envoi de la photo.");
  } finally {
    URL.revokeObjectURL(urlLocale);
    photoInput.value = "";
  }
});

// -----------------------------
// RETRAIT DE LA PHOTO
// -----------------------------

supprimerPhoto.addEventListener("click", async () => {
  if (!confirm("Veux-tu vraiment retirer ta photo de profil ?")) return;

  supprimerPhoto.disabled = true;

  try {
    const r = await api("/auth/moi/photo", {
      method: "DELETE"
    });

    const data = await r.json().catch(() => ({}));

    if (!r.ok) {
      throw new Error(data.detail || "Impossible de retirer la photo.");
    }

    afficherPhoto(null);
    messageProfil("Photo de profil retirée.");
    toast("Photo supprimée.");

  } catch (e) {
    messageProfil(e.message || "Erreur réseau.");
  } finally {
    supprimerPhoto.disabled = false;
  }
});

// Démarrage
chargerProfil();
