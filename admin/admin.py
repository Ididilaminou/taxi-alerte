import io, os, threading, json, sqlite3
from cryptography.fernet import Fernet
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response, StreamingResponse
from auth import db, admin, db_lock   

router = APIRouter()
fernet = Fernet(os.environ["AUDIO_KEY"])
CELLULE = 0.0015   # ~165 m


def trace(a, action, cible):
    with db_lock:
        db.execute("INSERT INTO audit(admin_id,action,cible) VALUES(?,?,?)", (a["id"], action, cible))
        db.commit()


def chemin_base_trajets():
    dossier = os.getenv("DATA_DIR") or os.path.dirname(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    )
    return os.path.join(dossier, "trajets.db")

@router.get("/admin/stats")
async def statistiques(a=Depends(admin)):
    maintenant = time.time()

    with db_lock:
        utilisateurs = db.execute("""
            SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN suspendu=1 THEN 1 ELSE 0 END) AS suspendus,
                SUM(CASE WHEN cree >= ? THEN 1 ELSE 0 END) AS nouveaux_7j
            FROM users
        """, (maintenant - 7 * 86400,)).fetchone()

        sessions_actives = db.execute("""
            SELECT COUNT(*) FROM sessions WHERE expire > ?
        """, (maintenant,)).fetchone()[0]

        signalements = db.execute("""
            SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN verifie=1 THEN 1 ELSE 0 END) AS confirmes,
                SUM(CASE WHEN verifie!=1 THEN 1 ELSE 0 END) AS non_confirmes
            FROM signalements
        """).fetchone()

    trajets_total = 0
    trajets_en_cours = 0
    chemin = chemin_base_trajets()

    if os.path.isfile(chemin):
        try:
            with sqlite3.connect(chemin, timeout=5) as connexion:
                connexion.row_factory = sqlite3.Row
                lignes = connexion.execute(
                    "SELECT data FROM trips"
                ).fetchall()

                trajets_total = len(lignes)

                for ligne in lignes:
                    try:
                        trajet = json.loads(ligne["data"])
                        if not trajet.get("fini", False):
                            trajets_en_cours += 1
                    except (ValueError, TypeError):
                        continue
        except sqlite3.Error:
            raise HTTPException(
                500, "Impossible de lire la base des trajets"
            )

    trace(a, "consultation_stats", "-")

    return {
        "utilisateurs": {
            "total": utilisateurs["total"] or 0,
            "suspendus": utilisateurs["suspendus"] or 0,
            "nouveaux_7j": utilisateurs["nouveaux_7j"] or 0,
            "sessions_actives": sessions_actives
        },
        "signalements": {
            "total": signalements["total"] or 0,
            "confirmes": signalements["confirmes"] or 0,
            "non_confirmes": signalements["non_confirmes"] or 0
        },
        "trajets": {
            "total": trajets_total,
            "en_cours": trajets_en_cours
        }
    }


@router.get("/admin/utilisateurs")
async def liste_utilisateurs(
    q: str = "",
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    a=Depends(admin)
):
    recherche = f"%{q.strip()}%"

    with db_lock:
        total = db.execute("""
            SELECT COUNT(*) FROM users
            WHERE telephone LIKE ?
        """, (recherche,)).fetchone()[0]

        lignes = db.execute("""
            SELECT id, telephone, role, suspendu, faux, cree
            FROM users
            WHERE telephone LIKE ?
            ORDER BY cree DESC
            LIMIT ? OFFSET ?
        """, (recherche, limit, offset)).fetchall()

    trace(a, "consultation_utilisateurs", q.strip() or "-")

    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "utilisateurs": [dict(r) for r in lignes]
    }


import time
from typing import Literal
from pydantic import BaseModel, Field
from auth import utilisateur, limite


def purger():
    """Rétention : 90 jours pour les signalements et audios, sessions et codes expirés."""
    lim, now = time.time() - 90 * 86400, time.time()
    fichiers = db.execute("SELECT a.chemin FROM audio a JOIN signalements s ON s.trip_id=a.trip_id WHERE s.cree<?", (lim,)).fetchall()
    for r in fichiers:
        try:
            os.remove(r["chemin"])
        except OSError:
            pass
    with db_lock:
        db.execute("DELETE FROM audio WHERE trip_id IN (SELECT trip_id FROM signalements WHERE cree<?)", (lim,))
        db.execute("DELETE FROM signalements WHERE cree<?", (lim,))
        db.execute("DELETE FROM sessions WHERE expire<?", (now,))
        db.execute("DELETE FROM otp WHERE expire<?", (now,))
        db.commit()


# @router.get("/admin/signalements")
# async def liste(a=Depends(admin)):
#     trace(a, "liste_signalements", "-")
#     return [dict(r) | {"audio": db.execute("SELECT count(*) FROM audio WHERE trip_id=?", (r["trip_id"],)).fetchone()[0]}
#             for r in db.execute("SELECT * FROM signalements ORDER BY cree DESC LIMIT 200")]


@router.get("/admin/sos/{tid}/audio")
async def ecouter(tid: str, a=Depends(admin)):
    morceaux = db.execute("SELECT chemin FROM audio WHERE trip_id=? ORDER BY n", (tid,)).fetchall()
    if not morceaux:
        raise HTTPException(404)
    trace(a, "ecoute_audio", tid)
    # ✅ FIX #4 : gère les fichiers manquants et streame au lieu de tout charger
    def gen():
        for m in morceaux:
            try:
                with open(m["chemin"], "rb") as fh:
                    yield fernet.decrypt(fh.read())
            except (OSError, Exception):
                continue   # fichier purgé ou corrompu → on saute
    return StreamingResponse(gen(), media_type="audio/webm")


def masquer(tel):
    return tel[:6] + "••••" + tel[-2:] if tel and len(tel) > 8 else "—"


@router.get("/admin/signalements")
async def liste(statut: str = "attente", limit: int = Query(30, ge=1, le=100),
                offset: int = Query(0, ge=0), a=Depends(admin)):
    cond = {"attente": "s.verifie=0", "valide": "s.verifie=1",
            "faux": "s.verifie=-1", "tous": "1=1"}.get(statut)
    if cond is None:
        raise HTTPException(400)
    with db_lock:
        total = db.execute(f"SELECT count(*) FROM signalements s WHERE {cond}").fetchone()[0]
        rows = db.execute(f"""
            SELECT s.id, s.trip_id, s.type, s.lat, s.lng, s.verifie, s.cree, u.telephone,
                   (SELECT count(*) FROM audio WHERE trip_id=s.trip_id) AS audio
            FROM signalements s LEFT JOIN users u ON u.id=s.user_id
            WHERE {cond} ORDER BY s.cree DESC LIMIT ? OFFSET ?""", (limit, offset)).fetchall()
    trace(a, "liste_signalements", statut)
    out = []
    for r in rows:
        d = dict(r)
        d["telephone"] = masquer(d["telephone"])   # l'admin n'a pas besoin du numéro complet
        out.append(d)
    return {"total": total, "signalements": out}


@router.get("/admin/zones-risque")
async def zones_risque(a=Depends(admin)):
    """Résumé des secteurs les plus signalés : volume sur 30 jours et dernière semaine."""
    now = time.time()
    with db_lock:
        rows = db.execute(f"""
          SELECT CAST(lat/{CELLULE} AS INT) - (lat/{CELLULE} < CAST(lat/{CELLULE} AS INT)) a,
                 CAST(lng/{CELLULE} AS INT) - (lng/{CELLULE} < CAST(lng/{CELLULE} AS INT)) b,
                 count(*) n, SUM(cree>=?) r7, group_concat(DISTINCT type) types
          FROM signalements
          WHERE lat IS NOT NULL AND lng IS NOT NULL AND verifie>=0 AND cree>=?
          GROUP BY a,b ORDER BY n DESC LIMIT 8""", (now - 7 * 86400, now - 30 * 86400)).fetchall()
    return [{"lat": (r["a"] + .5) * CELLULE, "lng": (r["b"] + .5) * CELLULE,
             "n": r["n"], "recents": r["r7"] or 0, "types": r["types"] or ""} for r in rows]


@router.post("/admin/signalements/{sid}/{decision}")
async def trancher(sid: int, decision: str, a=Depends(admin)):
    if decision not in ("valider", "faux"):
        raise HTTPException(400, "Décision invalide")

    with db_lock:
        s = db.execute(
            "SELECT user_id, verifie FROM signalements WHERE id=?",
            (sid,)
        ).fetchone()

        if not s:
            raise HTTPException(404, "Signalement introuvable")

        if s["verifie"] != 0:
            raise HTTPException(
                409,
                "Ce signalement a déjà été traité."
            )

        valeur = 1 if decision == "valider" else -1

        db.execute(
            "UPDATE signalements SET verifie=? WHERE id=? AND verifie=0",
            (valeur, sid)
        )

        if decision == "faux" and s["user_id"] is not None:
            db.execute(
                "UPDATE users SET faux=faux+1 WHERE id=?",
                (s["user_id"],)
            )

            db.execute(
                "UPDATE users SET suspendu=1 WHERE id=? AND faux>=3",
                (s["user_id"],)
            )

        db.commit()

    trace(a, decision, str(sid))

    return {"ok": True, "statut": decision}


@router.get("/admin/analyse-ia")
async def analyse_ia(a=Depends(admin)):
    """Agent d'analyse des zones à risque : score 0-100, tendance et recommandations."""
    now = time.time()
    poids = {"sos": 4, "agression": 3, "vol": 2, "arnaque": 1}
    with db_lock:
        rows = db.execute(f"""
            SELECT CAST(lat/{CELLULE} AS INT) - (lat/{CELLULE} < CAST(lat/{CELLULE} AS INT)) a,
                   CAST(lng/{CELLULE} AS INT) - (lng/{CELLULE} < CAST(lng/{CELLULE} AS INT)) b,
                   type, cree
            FROM signalements
            WHERE lat IS NOT NULL AND lng IS NOT NULL AND verifie >= 0 AND cree >= ?
        """, (now - 30 * 86400,)).fetchall()

    secteurs = {}
    for r in rows:
        cle = (r["a"], r["b"])
        s = secteurs.setdefault(cle, {"total": 0, "r7": 0, "r7_prev": 0, "score_brut": 0, "types": {}})
        s["total"] += 1
        t = r["type"] or "autre"
        s["types"][t] = s["types"].get(t, 0) + 1
        s["score_brut"] += poids.get(t, 1)
        age = now - float(r["cree"] or 0)
        if age <= 7 * 86400:
            s["r7"] += 1
            s["score_brut"] += poids.get(t, 1)
        elif age <= 14 * 86400:
            s["r7_prev"] += 1

    alertes = []
    for (ga, gb), s in secteurs.items():
        score = min(100, round(s["score_brut"] * 6.5))
        if s["r7"] > s["r7_prev"] and s["r7"] >= 2:
            tendance = "hausse"
        elif s["r7"] < s["r7_prev"]:
            tendance = "baisse"
        else:
            tendance = "stable"
        dominant = max(s["types"], key=s["types"].get) if s["types"] else "autre"
        if score >= 70:
            reco = "Priorité haute : vérifier les signalements en attente et surveiller les audios SOS."
        elif score >= 40:
            reco = "Vigilance accrue recommandée sur ce secteur pendant les heures de pointe."
        else:
            reco = "Secteur à suivre : maintenir la validation manuelle des nouveaux signalements."
        alertes.append({
            "lat": (ga + 0.5) * CELLULE,
            "lng": (gb + 0.5) * CELLULE,
            "score": score,
            "total": s["total"],
            "recents_7j": s["r7"],
            "tendance": tendance,
            "type_dominant": dominant,
            "recommandation": reco
        })

    alertes.sort(key=lambda x: (x["score"], x["recents_7j"]), reverse=True)
    top = alertes[:6]
    critiques = sum(1 for x in top if x["score"] >= 70)
    if not top:
        resume = "Aucun secteur à risque détecté sur les 30 derniers jours."
    elif critiques:
        resume = f"{critiques} secteur(s) critique(s) détecté(s) sur {len(secteurs)} zone(s) active(s). Traitement prioritaire conseillé."
    else:
        resume = f"{len(secteurs)} zone(s) surveillée(s) sans pic critique détecté cette semaine."

    trace(a, "analyse_ia", str(len(top)))
    return {"resume": resume, "zones": top, "genere_a": now}


@router.get("/admin/audit")
async def journal_audit(limit: int = Query(40, ge=1, le=100), a=Depends(admin)):
    """Dernières actions d'administration enregistrées dans la table audit."""
    with db_lock:
        rows = db.execute("""
            SELECT id, admin_id, action, cible, cree
            FROM audit ORDER BY id DESC LIMIT ?
        """, (limit,)).fetchall()
    return {"actions": [dict(r) for r in rows]}