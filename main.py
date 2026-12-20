import asyncio
import hashlib
import json
import math
import os
import re
import secrets
import sqlite3
import time
from collections import defaultdict
from contextlib import asynccontextmanager
from urllib.parse import urlparse
from fastapi.middleware.cors import CORSMiddleware

import httpx
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from pywebpush import WebPushException, webpush

BASE = os.path.dirname(os.path.abspath(__file__))
load_dotenv(os.path.join(BASE, ".env"), override=False)

import sys
sys.path.insert(0, os.path.join(BASE, "api"))

from admin.admin import fernet, purger, router as admin_router
from auth import db as udb, db_lock as udb_lock, router as auth_router, utilisateur

DATA_DIR = os.getenv("DATA_DIR", BASE)
CONTACT = os.getenv("CONTACT_EMAIL", "contact@example.com")

ARRET_MAX = 300          # secondes sans mouvement avant alerte
SEUIL_M = 30             # sous 30 m, le taxi n'a pas bougé
DEVIATION_M = 300        # écart max à l'itinéraire (m)
DEVIATION_PTS = 3        # points consécutifs hors itinéraire avant alerte
ARRIVEE_M = 100          # arrivée automatique sous 100 m de la destination
DUREE_MAX = 6 * 3600     # un trajet oublié est supprimé après 6 h
MAX_PAR_HEURE = 10       # trajets créés par IP et par heure
MAX_PROCHES = 10         # connexions de suivi simultanées par trajet
ACC_MAX = float(os.getenv("ACC_MAX", "100"))   # précision GPS max acceptée (m). Mets ACC_MAX=3000 dans .env pour tester sur PC
HEADERS = {"User-Agent": f"taxi-alerte/1.0 ({CONTACT})"}

VAPID_PRIV = os.getenv("VAPID_PRIVATE_KEY", "")
VAPID_PUB = os.getenv("VAPID_PUBLIC_KEY", "")
VAPID_MAIL = "mailto:" + CONTACT
PUSH_HOTES = ("fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com")
TEXTES = {
    "arret": "le taxi est à l'arrêt depuis 5 min. Appelle pour vérifier.",
    "signal": "plus de nouvelles depuis 5 min. Essaie de l'appeler.",
    "sos": "SOS ! La personne demande de l'aide. Appelle-la maintenant.",
    "deviation": "le taxi change d'itinéraire. Appelle pour vérifier.",
}

trips: dict[str, dict] = {}
watchers: dict[str, set] = {}
creations: dict[str, list] = defaultdict(list)
dernier_save: dict[str, float] = {}

# ---------- base de données des trajets ----------
os.makedirs(DATA_DIR, exist_ok=True)
db = sqlite3.connect(os.path.join(DATA_DIR, "trajets.db"), check_same_thread=False)
db.execute("CREATE TABLE IF NOT EXISTS trips (id TEXT PRIMARY KEY, data TEXT)")


def sauver(tid, force=False):
    t = trips.get(tid)
    if not t:
        return
    now = time.time()
    if not force and now - dernier_save.get(tid, 0) < 20:
        return
    dernier_save[tid] = now
    db.execute("INSERT OR REPLACE INTO trips VALUES (?, ?)", (tid, json.dumps(t)))
    db.commit()


def supprimer(tid):
    trips.pop(tid, None)
    dernier_save.pop(tid, None)
    db.execute("DELETE FROM trips WHERE id = ?", (tid,))
    db.commit()


for _id, _data in db.execute("SELECT id, data FROM trips").fetchall():
    _t = json.loads(_data)
    if "cle" not in _t:
        continue
    _t["dernier"] = _t["ancre_ts"] = time.time()
    _t["route_demandee"] = bool(_t.get("route"))
    trips[_id] = _t


# ---------- modèles ----------
class TripIn(BaseModel):
    plaque: str = Field(min_length=2, max_length=20)
    destination: str = Field(min_length=2, max_length=80)


class Pos(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    ts: float | None = None
    acc: float | None = Field(default=None, ge=0, le=100000)


class Abo(BaseModel):
    endpoint: str = Field(max_length=600)
    keys: dict


class SignalementIn(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    type: str = Field(min_length=2, max_length=32)


signalements_creations: dict[int, list[float]] = defaultdict(list)


# ---------- géométrie ----------
def dist_m(a, b):
    r = 6371000
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def dist_segment_m(p, a, b):
    k = math.cos(math.radians(p[0])) * 111320
    px, py = p[1] * k, p[0] * 110574
    ax, ay = a[1] * k, a[0] * 110574
    bx, by = b[1] * k, b[0] * 110574
    dx, dy = bx - ax, by - ay
    L = dx * dx + dy * dy
    t = 0 if L == 0 else max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / L))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def dist_route(p, route):
    return min(dist_segment_m(p, route[i], route[i + 1]) for i in range(len(route) - 1))


# ---------- itinéraire ----------
async def calculer_route(depart, destination):
    try:
        lat, lng = depart
        vb = f"{lng - 0.15},{lat + 0.15},{lng + 0.15},{lat - 0.15}"
        async with httpx.AsyncClient(timeout=10, headers=HEADERS) as c:
            g = await c.get("https://nominatim.openstreetmap.org/search", params={
                "q": destination, "format": "json", "limit": 1,
                "countrycodes": "cm", "viewbox": vb})
            res = g.json()
            if not res:
                return None
            arr = (float(res[0]["lat"]), float(res[0]["lon"]))
            r = await c.get(
                f"https://router.project-osrm.org/route/v1/driving/{lng},{lat};{arr[1]},{arr[0]}",
                params={"overview": "simplified", "geometries": "geojson"})
            r.raise_for_status()
            routes = r.json().get("routes") or []
            if not routes:
                return None
            coords = routes[0]["geometry"]["coordinates"]
            return [(la, lo) for lo, la in coords]
    except Exception:
        return None


async def charger_route(tid, depart):
    t = trips.get(tid)
    if not t:
        return
    route = await calculer_route(depart, t["destination"])
    t = trips.get(tid)
    if not t:
        return
    if route:
        t["route"] = route
        t["route_essais"] = 0
        sauver(tid, force=True)
        await diffuser(tid, {"type": "route", "points": route})
    else:
        essais = t.get("route_essais", 0)
        t["route_essais"] = essais + 1
        t["route_prochaine"] = time.time() + min(300, 10 * (2 ** min(essais, 5)))
        t["route_demandee"] = False


# ---------- diffusion ----------
def etat(t):
    reste = None
    if t["pos"] and t.get("route"):
        reste = int(dist_m((t["pos"]["lat"], t["pos"]["lng"]), t["route"][-1]))
    return {"type": "etat", "plaque": t["plaque"], "destination": t["destination"],
            "pos": t["pos"], "alerte": t["alerte"], "fini": t["fini"], "reste": reste}


def parcours_leger(t, maxi=400):
    p = t.get("parcours", [])
    pas = max(1, len(p) // maxi)
    out = p[::pas]
    if p and (len(p) - 1) % pas:
        out.append(p[-1])
    return out

async def diffuser(tid, msg):
    """✅ FIX #18 : envoi parallèle, les erreurs ne bloquent pas les autres watchers."""
    cibles = list(watchers.get(tid, ()))
    if not cibles:
        return
    résultats = await asyncio.gather(*(w.send_json(msg) for w in cibles), return_exceptions=True)
    for w, r in zip(cibles, résultats):
        if isinstance(r, Exception):
            watchers.get(tid, set()).discard(w)

def ip_de(req: Request):
    xf = req.headers.get("x-forwarded-for")
    if xf:
        return xf.split(",")[0].strip()
    return req.client.host if req.client else "?"


def trajet_autorise(tid, cle):
    t = trips.get(tid)
    if not t:
        raise HTTPException(404)
    if not cle or not secrets.compare_digest(cle, t["cle"]):
        raise HTTPException(403)
    return t


# ---------- notifications push ----------
def hote_ok(url):
    u = urlparse(url)
    return u.scheme == "https" and bool(u.hostname) and any(
        u.hostname == h or u.hostname.endswith("." + h) for h in PUSH_HOTES)


def _envoyer_push(sub, payload):
    try:
        webpush(subscription_info=sub, data=json.dumps(payload),
                vapid_private_key=VAPID_PRIV, vapid_claims={"sub": VAPID_MAIL}, ttl=3600)
        return True
    except WebPushException as e:
        r = getattr(e, "response", None)
        return getattr(r, "status_code", 0) not in (404, 410)   # abonnement expiré : on le retire
    except Exception:
        return True


async def notifier(tid, alerte):
    t = trips.get(tid)
    if not t or not VAPID_PRIV:
        return
    payload = {"titre": "⚠️ Alerte Taxi Alerte",
               "texte": f"Taxi {t['plaque']} : {TEXTES.get(alerte, 'alerte')}",
               "url": f"/suivi/{tid}"}
    envoyes = list(t.get("subs", []))
    resultats = await asyncio.gather(*(
        asyncio.to_thread(_envoyer_push, sub, payload) for sub in envoyes))
    t = trips.get(tid)
    if t:
        par_url = {sub["endpoint"]: ok for sub, ok in zip(envoyes, resultats)}
        t["subs"] = [sub for sub in t.get("subs", []) if par_url.get(sub["endpoint"], True)]


async def declencher(tid, t, type_):
    t["alerte"] = type_
    asyncio.create_task(notifier(tid, type_))


# ---------- veille ----------
async def veille():
    dernier_purge = 0
    while True:
        await asyncio.sleep(5)   # ✅ FIX #23 : plus réactif
        now = time.time()
        if now - dernier_purge > 3600:
            dernier_purge = now
            try:
                await asyncio.to_thread(purger)
            except Exception as e:
                print("purge :", e)
        for tid, t in list(trips.items()):
            if now - t.get("debut", now) > DUREE_MAX:
                await fermer_trajet(tid, raison="expire")
                continue
            if not t["alerte"] and now - t["dernier"] > ARRET_MAX:
                t["alerte"] = "signal"
                sauver(tid, force=True)
                await diffuser(tid, etat(t))
                await declencher(tid, t, "signal")


async def fermer_trajet(tid, raison="fin"):
    if raison == "expire":
        await diffuser(tid, {"type": "inconnu"})
    supprimer(tid)
    for w in list(watchers.pop(tid, set())):
        try:
            await w.close(code=1000)
        except Exception:
            pass


@asynccontextmanager
async def lifespan(_):
    tache = asyncio.create_task(veille())
    yield
    tache.cancel()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["https://localhost", "http://localhost", "capacitor://localhost"],
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["Content-Type", "Authorization", "X-Cle"],
    max_age=600,
)

@app.middleware("http")
async def entetes_securite(req, call_next):
    r = await call_next(req)
    r.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data: blob: https://tiles.openfreemap.org; "
        "connect-src 'self' wss: ws: https://tiles.openfreemap.org https://demotiles.maplibre.org; "
        "worker-src blob:; child-src blob:; media-src 'self' blob:; "
        "frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
    r.headers["X-Content-Type-Options"] = "nosniff"
    r.headers["Referrer-Policy"] = "no-referrer"
    r.headers["Permissions-Policy"] = "geolocation=(self), microphone=(self), camera=(self)"
    r.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return r


app.include_router(auth_router)
app.include_router(admin_router)


# ---------- API ----------
@app.get("/zones")
async def zones():
    """Zones publiques calculées uniquement à partir des signalements validés."""
    limite_temps = time.time() - 30 * 86400
    with udb_lock:
        rows = udb.execute(
            """SELECT lat, lng, type FROM signalements
               WHERE verifie = 1 AND cree >= ? AND lat IS NOT NULL AND lng IS NOT NULL
               ORDER BY cree DESC""",
            (limite_temps,),
        ).fetchall()

    groupes: dict[tuple[str, int, int], list[tuple[float, float]]] = defaultdict(list)
    for row in rows:
        lat, lng = row["lat"], row["lng"]
        if lat is None or lng is None:
            continue
        try:
            lat, lng = float(lat), float(lng)
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(lat) and math.isfinite(lng) and -90 <= lat <= 90 and -180 <= lng <= 180):
            continue
        type_ = str(row["type"] or "autre").strip().lower()
        # Regroupement en cellules d'environ 100 m à l'équateur.
        groupes[(type_, round(lat * 1000), round(lng * 1000))].append((lat, lng))

    resultat = []
    for (type_, _, _), points in groupes.items():
        n = len(points)
        resultat.append({
            "lat": sum(p[0] for p in points) / n,
            "lng": sum(p[1] for p in points) / n,
            "type": type_,
            "n": n,
            "niveau": "grave" if type_ == "sos" or n >= 3 else "attention",
        })
    return resultat


@app.post("/signalement", status_code=201)
async def creer_signalement(d: SignalementIn, u=Depends(utilisateur)):
    """Enregistre un signalement authentifié ; sa publication attend une validation."""
    if not (math.isfinite(d.lat) and math.isfinite(d.lng)):
        raise HTTPException(422, "Coordonnées invalides")
    type_ = d.type.strip().lower()
    if not re.fullmatch(r"[a-z][a-z0-9_-]{1,31}", type_):
        raise HTTPException(422, "Type de signalement invalide")

    now = time.time()
    historique = [t for t in signalements_creations[u["id"]] if now - t < 3600]
    if len(historique) >= 5:
        raise HTTPException(429, "Limite de signalements atteinte pour cette heure")
    historique.append(now)
    signalements_creations[u["id"]] = historique

    with udb_lock:
        cur = udb.execute(
            "INSERT INTO signalements(user_id, lat, lng, type, verifie) VALUES(?,?,?,?,0)",
            (u["id"], d.lat, d.lng, type_),
        )
        udb.commit()
        signalement_id = cur.lastrowid
    return {"ok": True, "id": signalement_id, "statut": "en_attente_validation"}


@app.get("/health")
async def health():
    return {"ok": True, "trajets": len(trips)}


@app.post("/trip")
async def creer(d: TripIn, req: Request, u=Depends(utilisateur)):
    ip, now = ip_de(req), time.time()
    creations[ip] = [x for x in creations[ip] if now - x < 3600]
    if len(creations[ip]) >= MAX_PAR_HEURE:
        raise HTTPException(429, "Trop de trajets, réessaie plus tard")
    creations[ip].append(now)
    tid, cle = secrets.token_hex(12), secrets.token_urlsafe(24)
    trips[tid] = {"user_id": u["id"], "cle": cle, "plaque": d.plaque.strip().upper(),
                  "destination": d.destination.strip(),
                  "pos": None, "ancre": None, "ancre_ts": now, "dernier": now, "debut": now,
                  "alerte": None, "fini": False,
                  "route": None, "route_demandee": False, "ecarts": 0, "subs": []}
    sauver(tid, force=True)
    return {"id": tid, "cle": cle}


@app.post("/trip/{tid}/pos")
async def position(tid: str, p: Pos, x_cle: str | None = Header(default=None)):
    t = trajet_autorise(tid, x_cle)
    now = time.time()
    pt = (p.lat, p.lng)
    t["dernier"] = now

    # filtre GPS : précision trop mauvaise ou saut impossible (> 250 km/h)
    if p.acc is not None and p.acc > ACC_MAX:
        return {"ok": True}
    prev = t.get("pos")
    if prev:
        d = dist_m((prev["lat"], prev["lng"]), pt)
        if d > 200 and d / max(now - t.get("pos_t", now), 1) > 70:
            return {"ok": True}

    t["pos"] = {"lat": p.lat, "lng": p.lng, "ts": p.ts or now}
    t["pos_t"] = now
    parcours = t.setdefault("parcours", [])
    if not parcours or dist_m((parcours[-1][0], parcours[-1][1]), pt) >= 15:
        parcours.append([p.lat, p.lng])
    if len(parcours) > 5000:
        del parcours[:-5000]
    t["dernier"] = now

    # arrêt prolongé
    if t["ancre"] is None or dist_m(t["ancre"], pt) > SEUIL_M:
        t["ancre"], t["ancre_ts"] = pt, now
        if t["alerte"] in ("arret", "signal"):
            t["alerte"] = None
    elif now - t["ancre_ts"] > ARRET_MAX and not t["alerte"]:
        await declencher(tid, t, "arret")

    # déviation d'itinéraire
    if t["route"]:
        if dist_route(pt, t["route"]) > DEVIATION_M:
            t["ecarts"] += 1
        else:
            t["ecarts"] = 0
            if t["alerte"] == "deviation":
                t["alerte"] = None
        if t["ecarts"] >= DEVIATION_PTS and not t["alerte"]:
            await declencher(tid, t, "deviation")
    elif not t["route_demandee"] and now >= t.get("route_prochaine", 0):
        t["route_demandee"] = True
        asyncio.create_task(charger_route(tid, pt))

    # arrivée automatique
    if t["route"] and now - t["debut"] > 60 and dist_m(pt, t["route"][-1]) < ARRIVEE_M:
        t["fini"], t["pos"] = True, None
        await diffuser(tid, etat(t))
        await fermer_trajet(tid, raison="fin")
        return {"ok": True, "arrive": True}

    sauver(tid, force=bool(t["alerte"]))
    await diffuser(tid, etat(t))
    return {"ok": True}


@app.get("/vapid")
async def vapid():
    return {"cle": VAPID_PUB if VAPID_PRIV else ""}


@app.post("/trip/{tid}/push")
async def abonner(tid: str, a: Abo):
    t = trips.get(tid)
    if not t:
        raise HTTPException(404)
    if not hote_ok(a.endpoint) or not {"p256dh", "auth"} <= set(a.keys):
        raise HTTPException(400)
    sub = a.model_dump()
    subs = [s for s in t.setdefault("subs", []) if s["endpoint"] != sub["endpoint"]]
    if len(subs) >= MAX_PROCHES:
        raise HTTPException(429)
    subs.append(sub)
    t["subs"] = subs
    sauver(tid, force=True)
    return {"ok": True}

@app.post("/trip/{tid}/sos")
async def sos(tid: str, x_cle: str | None = Header(default=None)):
    t = trajet_autorise(tid, x_cle)

    if not t.get("sos_id"):
        p = t["pos"] or {}

        with udb_lock:
            cur = udb.execute(
                """INSERT INTO signalements
                   (trip_id, user_id, lat, lng, type)
                   VALUES (?, ?, ?, ?, 'sos')""",
                (tid, t.get("user_id"), p.get("lat"), p.get("lng"))
            )
            udb.commit()
            t["sos_id"] = cur.lastrowid

    await declencher(tid, t, "sos")
    sauver(tid, force=True)
    await diffuser(tid, etat(t))

    return {"ok": True}


@app.post("/trip/{tid}/audio/{n}")
async def audio(
    tid: str,
    n: int,
    f: UploadFile,
    x_cle: str | None = Header(default=None)
):
    t = trajet_autorise(tid, x_cle)

    if not t.get("sos_id") or not 0 <= n < 2000:
        raise HTTPException(400, "Audio ou SOS invalide")

    # Lire un octet supplémentaire pour détecter les dépassements
    brut = await f.read(2_000_001)

    if not brut:
        raise HTTPException(400, "Fichier audio vide")

    if len(brut) > 2_000_000:
        raise HTTPException(413, "Fichier audio trop volumineux")

    dossier = os.path.join(DATA_DIR, "audio")
    os.makedirs(dossier, exist_ok=True)

    chemin = os.path.join(dossier, f"{tid}_{n:04d}.enc")
    temporaire = chemin + ".tmp"

    try:
        chiffre = fernet.encrypt(brut)

        with open(temporaire, "wb") as fh:
            fh.write(chiffre)

        os.replace(temporaire, chemin)

        with udb_lock:
            cur = udb.execute(
                """INSERT OR REPLACE INTO audio
                   VALUES (?, ?, ?, ?)""",
                (
                    tid,
                    n,
                    chemin,
                    hashlib.sha256(brut).hexdigest()
                )
            )

            # Ne jamais valider automatiquement le signalement SOS.
            udb.commit()

    except Exception:
        if os.path.exists(temporaire):
            os.remove(temporaire)
        raise HTTPException(500, "Impossible d'enregistrer l'audio")

    finally:
        await f.close()

    return {"ok": True}


@app.post("/trip/{tid}/fin")
async def fin(tid: str, x_cle: str | None = Header(default=None)):
    t = trajet_autorise(tid, x_cle)
    t["fini"], t["pos"] = True, None
    await diffuser(tid, etat(t))
    await fermer_trajet(tid, raison="fin")
    return {"ok": True}


@app.websocket("/ws/{tid}")
async def ws(websocket: WebSocket, tid: str):
    await websocket.accept()
    t = trips.get(tid)
    if not t or len(watchers.get(tid, ())) >= MAX_PROCHES:
        await websocket.send_json({"type": "inconnu"})
        await websocket.close()
        return
    watchers.setdefault(tid, set()).add(websocket)
    await websocket.send_json(etat(t))
    if t["route"]:
        await websocket.send_json({"type": "route", "points": t["route"]})
    await websocket.send_json({"type": "parcours", "points": parcours_leger(t)})
    try:
        while True:
            await websocket.receive_text()   # les "ping" du client gardent la connexion ouverte
    except WebSocketDisconnect:
        pass
    finally:
        ws_set = watchers.get(tid)
        if ws_set is not None:
            ws_set.discard(websocket)
            if not ws_set:
                watchers.pop(tid, None)


@app.get("/suivi/{tid}")
async def suivi(tid: str):
    return FileResponse(os.path.join(BASE, "static", "suivi.html"))

@app.get("/admin", include_in_schema=False)
async def page_admin():
    return FileResponse(os.path.join(BASE, "static", "admin.html"))
# toujours en dernier : il capte toutes les URL non déclarées au-dessus
app.mount("/", StaticFiles(directory=os.path.join(BASE, "static"), html=True), name="static")