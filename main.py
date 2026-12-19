import asyncio
import json
import math
import os
import secrets
import sqlite3
import time
from collections import defaultdict
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from urllib.parse import urlparse
from pywebpush import webpush, WebPushException

BASE = os.path.dirname(os.path.abspath(__file__))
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

# ---------- base de données ----------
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

class Abo(BaseModel):
    endpoint: str = Field(max_length=600)
    keys: dict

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
                params={"overview": "full", "geometries": "geojson"})
            coords = r.json()["routes"][0]["geometry"]["coordinates"]
            return [(la, lo) for lo, la in coords]
    except Exception:
        return None


async def charger_route(tid, depart):
    t = trips.get(tid)
    if not t:
        return
    route = await calculer_route(depart, t["destination"])
    t = trips.get(tid)
    if t and route:
        t["route"] = route
        sauver(tid, force=True)
        await diffuser(tid, {"type": "route", "points": route})


# ---------- diffusion ----------
def etat(t):
    reste = None
    if t["pos"] and t.get("route"):
        reste = int(dist_m((t["pos"]["lat"], t["pos"]["lng"]), t["route"][-1]))
    return {"type": "etat", "plaque": t["plaque"], "destination": t["destination"],
            "pos": t["pos"], "alerte": t["alerte"], "fini": t["fini"], "reste": reste}


async def diffuser(tid, msg):
    for ws in list(watchers.get(tid, [])):
        try:
            await ws.send_json(msg)
        except Exception:
            watchers[tid].discard(ws)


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
    vivants = []
    for sub in t.get("subs", []):
        if await asyncio.to_thread(_envoyer_push, sub, payload):
            vivants.append(sub)
    t["subs"] = vivants


async def declencher(tid, t, type_):
    if t["alerte"] == type_:
        return
    t["alerte"] = type_
    asyncio.create_task(notifier(tid, type_))

# ---------- veille ----------
async def veille():
    while True:
        await asyncio.sleep(20)
        now = time.time()
        for tid, t in list(trips.items()):
            if now - t.get("debut", now) > DUREE_MAX:
                supprimer(tid)
                await diffuser(tid, {"type": "inconnu"})
                continue
            if not t["alerte"] and now - t["dernier"] > ARRET_MAX:
                t["alerte"] = "signal"
                sauver(tid, force=True)
                await diffuser(tid, etat(t))
                await declencher(tid, t, "signal")


@asynccontextmanager
async def lifespan(_):
    tache = asyncio.create_task(veille())
    yield
    tache.cancel()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


# ---------- API ----------
@app.get("/health")
async def health():
    return {"ok": True, "trajets": len(trips)}


@app.post("/trip")
async def creer(d: TripIn, req: Request):
    ip, now = ip_de(req), time.time()
    creations[ip] = [x for x in creations[ip] if now - x < 3600]
    if len(creations[ip]) >= MAX_PAR_HEURE:
        raise HTTPException(429, "Trop de trajets, réessaie plus tard")
    creations[ip].append(now)
    tid, cle = secrets.token_hex(6), secrets.token_urlsafe(16)
    trips[tid] = {"cle": cle, "plaque": d.plaque.strip().upper(),
                  "destination": d.destination.strip(),
                  "pos": None, "ancre": None, "ancre_ts": now, "dernier": now, "debut": now,
                  "alerte": None, "fini": False,
                  "route": None, "route_demandee": False, "ecarts": 0, "subs": [] }
                                 
    sauver(tid, force=True)
    return {"id": tid, "cle": cle}


@app.post("/trip/{tid}/pos")
async def position(tid: str, p: Pos, x_cle: str | None = Header(default=None)):
    t = trajet_autorise(tid, x_cle)
    now = time.time()
    pt = (p.lat, p.lng)
    t["pos"] = {"lat": p.lat, "lng": p.lng, "ts": p.ts or now}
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
            
    elif not t["route_demandee"]:
        t["route_demandee"] = True
        asyncio.create_task(charger_route(tid, pt))

    # arrivée automatique
    if t["route"] and now - t["debut"] > 60 and dist_m(pt, t["route"][-1]) < ARRIVEE_M:
        t["fini"], t["pos"] = True, None
        await diffuser(tid, etat(t))
        supprimer(tid)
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
    t["alerte"] = "sos"
    sauver(tid, force=True)
    await diffuser(tid, etat(t))
    await declencher(tid, t, "sos")
    return {"ok": True}


@app.post("/trip/{tid}/fin")
async def fin(tid: str, x_cle: str | None = Header(default=None)):
    t = trajet_autorise(tid, x_cle)
    t["fini"], t["pos"] = True, None
    await diffuser(tid, etat(t))
    supprimer(tid)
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
    try:
        while True:
            await websocket.receive_text()   # les "ping" du client gardent la connexion ouverte
    except WebSocketDisconnect:
        pass
    finally:
        watchers.get(tid, set()).discard(websocket)


@app.get("/suivi/{tid}")
async def suivi(tid: str):
    return FileResponse(os.path.join(BASE, "static", "suivi.html"))


app.mount("/", StaticFiles(directory=os.path.join(BASE, "static"), html=True), name="static")