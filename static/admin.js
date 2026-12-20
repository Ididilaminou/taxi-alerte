
"use strict";

const $ = (id) => document.getElementById(id);

let pageActuelle = 0;
const limite = 50;
let rechercheEnCours = "";

function afficherErreur(message) {
    const tbody = $("usersTable");
    if (!tbody) return;
    const tr = document.createElement("tr"), td = document.createElement("td");
    td.colSpan = 5; td.className = "empty-state"; td.textContent = message;
    tr.appendChild(td); tbody.replaceChildren(tr);
}

function nombre(valeur) {
    return Number(valeur || 0).toLocaleString("fr-FR");
}

function dateLisible(timestamp) {
    if (!timestamp) return "—";

    const date = new Date(Number(timestamp) * 1000);

    if (Number.isNaN(date.getTime())) return "—";

    return date.toLocaleDateString("fr-FR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric"
    });
}

async function chargerStatistiques() {
    const reponse = await api("/admin/stats");

    if (!reponse.ok) {
        throw new Error(
            reponse.status === 403
                ? "Accès réservé à l'administration."
                : "Impossible de charger les statistiques."
        );
    }

    const data = await reponse.json();

    $("totalUsers").textContent =
        nombre(data.utilisateurs.total);

    $("newUsers").textContent =
        nombre(data.utilisateurs.nouveaux_7j);

    $("activeSessions").textContent =
        nombre(data.utilisateurs.sessions_actives);

    $("suspendedUsers").textContent =
        nombre(data.utilisateurs.suspendus);

    $("totalReports").textContent =
        nombre(data.signalements.total);

    $("confirmedReports").textContent =
        nombre(data.signalements.confirmes);

    $("unconfirmedReports").textContent =
        nombre(data.signalements.non_confirmes);

    $("totalTrips").textContent =
        nombre(data.trajets.total);

    $("activeTrips").textContent =
        nombre(data.trajets.en_cours);

    $("lastUpdate").textContent =
        "Actualisé à " +
        new Date().toLocaleTimeString("fr-FR", {
            hour: "2-digit",
            minute: "2-digit"
        });
}

async function chargerUtilisateurs() {
    const params = new URLSearchParams({
        q: rechercheEnCours,
        limit: String(limite),
        offset: String(pageActuelle * limite)
    });

    const reponse = await api(
        "/admin/utilisateurs?" + params.toString()
    );

    if (!reponse.ok) {
        throw new Error(
            reponse.status === 403
                ? "Accès refusé."
                : "Impossible de charger les utilisateurs."
        );
    }

    const data = await reponse.json();

    const tbody = $("usersTable");
    tbody.replaceChildren();

    $("usersCount").textContent =
        nombre(data.total) + " utilisateur(s)";

    if (!data.utilisateurs.length) {
        afficherErreur("Aucun utilisateur trouvé.");
        mettreAJourPagination(data.total);
        return;
    }

    for (const utilisateur of data.utilisateurs) {
        const tr = document.createElement("tr");

        const id = document.createElement("td");
        id.textContent = utilisateur.id;

        const telephone = document.createElement("td");
        telephone.textContent = utilisateur.telephone;

        const role = document.createElement("td");
        role.textContent = utilisateur.role;

        const statut = document.createElement("td");
        statut.textContent = utilisateur.suspendu
            ? "Suspendu"
            : "Actif";

        const inscription = document.createElement("td");
        inscription.textContent = dateLisible(utilisateur.cree);

        tr.append(id, telephone, role, statut, inscription);
        tbody.appendChild(tr);
    }

    mettreAJourPagination(data.total);
}

function mettreAJourPagination(total) {
    const totalPages = Math.max(1, Math.ceil(total / limite));

    $("pageInfo").textContent =
        `Page ${pageActuelle + 1} / ${totalPages}`;

    $("prevPage").disabled = pageActuelle <= 0;
    $("nextPage").disabled =
        pageActuelle + 1 >= totalPages;
}

async function actualiserTableau() {
    const bouton = $("refreshBtn");

    bouton.disabled = true;
    bouton.textContent = "Chargement...";

    try {
            await chargerStatistiques();
            await chargerUtilisateurs();
            await chargerSignalements();
            await chargerZonesRisque();
            await chargerAudit();
    } catch (erreur) {
        console.error("Erreur administration :", erreur);
        afficherErreur(erreur.message);
        alert(erreur.message);
    } finally {
        bouton.disabled = false;
        bouton.textContent = "↻ Actualiser";
    }
}

function initialiserEvenements() {
    $("refreshBtn").addEventListener(
        "click",
        actualiserTableau
    );

    $("prevPage").addEventListener("click", async () => {
        if (pageActuelle <= 0) return;

        pageActuelle--;
        await chargerUtilisateurs();
    });

    $("nextPage").addEventListener("click", async () => {
        pageActuelle++;
        await chargerUtilisateurs();
    });

    let delaiRecherche;

    $("searchUsers").addEventListener("input", (event) => {
        clearTimeout(delaiRecherche);

        delaiRecherche = setTimeout(async () => {
            rechercheEnCours = event.target.value.trim();
            pageActuelle = 0;

            try {
                await chargerUtilisateurs();
            } catch (erreur) {
                console.error(erreur);
                afficherErreur(erreur.message);
            }
        }, 350);
    });
}

async function demarrerAdministration() {
    initialiserEvenements();

    if (typeof S === "undefined" || !S.refresh) {
        afficherErreur(
            "Connecte-toi d'abord à Taxi Alerte avec ton compte administrateur."
        );
        return;
    }

    const sessionValide = await rafraichirSession();

    if (!sessionValide) {
        afficherErreur(
            "Session expirée. Retourne te connecter à Taxi Alerte."
        );
        return;
    }

    await actualiserTableau();
}

document.addEventListener(
    "DOMContentLoaded",
    demarrerAdministration
);

let statutRep = "attente";
const LIBELLES = {agression: "Agression", arnaque: "Arnaque", vol: "Vol", sos: "SOS"};

function td(contenu) {
    const c = document.createElement("td");
    if (contenu instanceof Node) c.append(contenu); else c.textContent = contenu;
    return c;
}
function bouton(texte, classe, action) {
    const b = document.createElement("button");
    b.className = "mini " + (classe || "");
    b.textContent = texte;
    b.addEventListener("click", () => action(b));
    return b;
}
function lienCarte(lat, lng, texte) {
    const la = Number(lat), ln = Number(lng);
    if (!Number.isFinite(la) || !Number.isFinite(ln)) return "—";
    const a = document.createElement("a");
    a.href = `https://www.openstreetmap.org/?mlat=${la}&mlon=${ln}#map=17/${la}/${ln}`;
    a.target = "_blank"; a.rel = "noopener noreferrer";
    a.textContent = texte || "Voir";
    return a;
}

async function ecouter(tid, b) {
    b.disabled = true; b.textContent = "Chargement…";
    try {
        const r = await api(`/admin/sos/${encodeURIComponent(tid)}/audio`);
        if (!r.ok) throw new Error();
        const url = URL.createObjectURL(await r.blob());
        const audio = new Audio(url);
        audio.onended = () => { URL.revokeObjectURL(url); b.textContent = "▶ Réécouter"; };
        await audio.play();
        b.textContent = "▶ En lecture";
    } catch {
        b.textContent = "Audio indisponible";
    } finally { b.disabled = false; }
}

async function trancher(id, decision, b) {
    b.disabled = true;
    try {
        const r = await api(`/admin/signalements/${id}/${decision}`, {method: "POST"});
        if (!r.ok) throw new Error();
        await Promise.all([chargerSignalements(), chargerZonesRisque(), chargerStatistiques()]);
    } catch { b.disabled = false; alert("Action impossible. Réessaie."); }
}

async function chargerSignalements() {
    const r = await api(`/admin/signalements?statut=${statutRep}&limit=30`);
    if (!r.ok) throw new Error("Impossible de charger les signalements.");
    const d = await r.json();
    const tb = $("repTable");
    tb.replaceChildren();
    $("repCount").textContent = nombre(d.total) + " signalement(s)";
    if (!d.signalements.length) {
        const tr = document.createElement("tr"), c = td("Aucun signalement dans cette catégorie.");
        c.colSpan = 6; c.className = "empty-state"; tr.append(c); tb.append(tr);
        return;
    }
    for (const s of d.signalements) {
        const tr = document.createElement("tr");
        const type = document.createElement("span");
        type.className = "badge" + (s.type === "sos" ? " sos" : "");
        type.textContent = LIBELLES[s.type] || s.type;

        const audio = s.audio > 0 && s.trip_id
            ? bouton("▶ Écouter", "", b => ecouter(s.trip_id, b)) : "—";

        const actions = document.createElement("div");
        actions.className = "actions";
        if (s.verifie !== 1) actions.append(bouton("Valider", "ok", b => trancher(s.id, "valider", b)));
        if (s.verifie !== -1) actions.append(bouton("Faux", "non", b => trancher(s.id, "faux", b)));

        tr.append(
            td(type),
            td(new Date(Number(s.cree) * 1000).toLocaleString("fr-FR", {day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit"})),
            td(s.telephone || "—"),
            td(lienCarte(s.lat, s.lng)),
            td(audio),
            td(actions)
        );
        tb.append(tr);
    }
}

async function chargerZonesRisque() {
    const box = $("zonesRisque"), resumeEl = $("iaResume");
    const r = await api("/admin/analyse-ia");
    if (!r.ok) throw new Error("Impossible de charger l'analyse IA.");
    const data = await r.json();
    if (resumeEl) resumeEl.textContent = data.resume || "";
    box.replaceChildren();
    const zones = Array.isArray(data.zones) ? data.zones : [];
    if (!zones.length) return;
    const TEND = {hausse: "↗ Hausse", baisse: "↘ Baisse", stable: "→ Stable"};
    zones.forEach((z, i) => {
        const row = document.createElement("div");
        row.className = "metric-row";
        const gauche = document.createElement("span");
        gauche.append(`${i + 1}. `, lienCarte(z.lat, z.lng, `Secteur ${i + 1}`));
        const detail = document.createElement("small");
        detail.textContent = `${LIBELLES[z.type_dominant] || z.type_dominant} · ${z.recents_7j} / 7 j · ${TEND[z.tendance] || z.tendance} — ${z.recommandation}`;
        gauche.append(detail);
        const score = document.createElement("strong");
        score.textContent = `${z.score}/100`;
        row.append(gauche, score);
        box.append(row);
    });
}

async function chargerAudit() {
    const tb = $("auditTable");
    if (!tb) return;
    const r = await api("/admin/audit?limit=30");
    if (!r.ok) return;
    const d = await r.json();
    tb.replaceChildren();
    const items = Array.isArray(d.actions) ? d.actions : [];
    if (!items.length) {
        const tr = document.createElement("tr"), c = td("Aucune action enregistrée.");
        c.colSpan = 4; c.className = "empty-state"; tr.append(c); tb.append(tr);
        return;
    }
    items.forEach(a => {
        const tr = document.createElement("tr");
        const dt = a.cree ? new Date(Number(a.cree) * 1000).toLocaleString("fr-FR", {day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit"}) : "—";
        tr.append(td(dt), td(`#${a.admin_id}`), td(a.action), td(a.cible || "—"));
        tb.append(tr);
    });
}

$("filtresRep").addEventListener("click", async e => {
    const b = e.target.closest("button[data-statut]");
    if (!b) return;
    statutRep = b.dataset.statut;
    document.querySelectorAll("#filtresRep button").forEach(x => x.classList.toggle("on", x === b));
    try { await chargerSignalements(); } catch (err) { alert(err.message); }
});