import hashlib, hmac, os, secrets, sqlite3, threading, time
from collections import defaultdict
import re
import httpx, jwt, phonenumbers
from fastapi import APIRouter, Header, HTTPException, Request, Depends, UploadFile, File
from fastapi.responses import FileResponse
from pathlib import Path
import uuid
from pydantic import BaseModel, Field

BASE = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.getenv("DATA_DIR", BASE)
SECRET = os.environ["JWT_SECRET"].encode()
AT_KEY = os.getenv("AT_API_KEY", "")
AT_USER = os.getenv("AT_USERNAME", "sandbox")

SMSGATE_USER = os.getenv("SMSGATE_USER", "").strip()
SMSGATE_PASS = os.getenv("SMSGATE_PASS", "").strip()

NOM_AVATAR = re.compile(r"^\d+_[0-9a-f]{32}\.(jpg|png|webp)$")

db = sqlite3.connect(os.path.join(DATA_DIR, "users.db"), check_same_thread=False)
db.row_factory = sqlite3.Row
db_lock = threading.Lock()   # 🔒 sérialise les écritures entre thread purger et event loop

db.executescript("""
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, telephone TEXT UNIQUE NOT NULL,
  role TEXT DEFAULT 'user', suspendu INTEGER DEFAULT 0, faux INTEGER DEFAULT 0, cree REAL DEFAULT (strftime('%s','now')));
CREATE TABLE IF NOT EXISTS inscriptions_en_attente(
    telephone TEXT PRIMARY KEY,
    nom TEXT NOT NULL,
    prenom TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    expire REAL NOT NULL
);  
CREATE TABLE IF NOT EXISTS otp(telephone TEXT PRIMARY KEY, hache TEXT, expire REAL, essais INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY, user_id INTEGER, refresh TEXT UNIQUE, appareil TEXT, expire REAL);
CREATE TABLE IF NOT EXISTS signalements(id INTEGER PRIMARY KEY, trip_id TEXT, user_id INTEGER, lat REAL, lng REAL,
  type TEXT, verifie INTEGER DEFAULT 0, cree REAL DEFAULT (strftime('%s','now')));
CREATE TABLE IF NOT EXISTS audio(trip_id TEXT, n INTEGER, chemin TEXT, sha TEXT, PRIMARY KEY(trip_id, n));
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, admin_id INTEGER, action TEXT, cible TEXT, cree REAL DEFAULT (strftime('%s','now')));
""")

db.executescript("""
CREATE TABLE IF NOT EXISTS rate_limit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cle TEXT NOT NULL,
    cree REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_cle_cree
ON rate_limit_events(cle, cree);
""")
db.commit()

db.execute("""
CREATE TABLE IF NOT EXISTS otp_blocages (
    telephone TEXT PRIMARY KEY,
    bloque_jusqua REAL NOT NULL
)
""")
db.commit()
# Migration automatique des anciens comptes
colonnes = {
    r["name"]
    for r in db.execute("PRAGMA table_info(users)").fetchall()
}

with db_lock:
    if "nom" not in colonnes:
        db.execute("ALTER TABLE users ADD COLUMN nom TEXT")

    if "prenom" not in colonnes:
        db.execute("ALTER TABLE users ADD COLUMN prenom TEXT")

    if "photo" not in colonnes:
        db.execute("ALTER TABLE users ADD COLUMN photo TEXT")

    if "password_hash" not in colonnes:
        db.execute("ALTER TABLE users ADD COLUMN password_hash TEXT")

    db.commit()

router = APIRouter(prefix="/auth")
limites: dict[str, list] = defaultdict(list)
DERNIER_NETTOYAGE_LIMITES = 0.0

def limite(cle, maxi, fenetre=3600):
    """Rate-limit en mémoire. Purge les fenêtres expirées toutes les 10 min."""
    global DERNIER_NETTOYAGE_LIMITES
    now = time.time()
    if now - DERNIER_NETTOYAGE_LIMITES > 600:
        DERNIER_NETTOYAGE_LIMITES = now
        for k in list(limites):
            limites[k] = [x for x in limites[k] if now - x < fenetre]
            if not limites[k]:
                limites.pop(k, None)
    limites[cle] = [x for x in limites[cle] if now - x < fenetre]
    if len(limites[cle]) >= maxi:
        raise HTTPException(429, "Trop de demandes. Réessaie plus tard.")
    limites[cle].append(now)

def limite_persistante(cle, maxi, fenetre):
    now = time.time()

    with db_lock:
        db.execute(
            "DELETE FROM rate_limit_events WHERE cle=? AND cree<=?",
            (cle, now - fenetre)
        )

        nombre = db.execute(
            "SELECT COUNT(*) FROM rate_limit_events WHERE cle=?",
            (cle,)
        ).fetchone()[0]

        if nombre >= maxi:
            ancien = db.execute(
                "SELECT MIN(cree) FROM rate_limit_events WHERE cle=?",
                (cle,)
            ).fetchone()[0]

            attente = max(1, int(fenetre - (now - ancien)) + 1)
            db.commit()

            raise HTTPException(
                429,
                f"Trop de demandes. Réessaie dans {attente} secondes.",
                headers={"Retry-After": str(attente)}
            )

        db.execute(
            "INSERT INTO rate_limit_events(cle, cree) VALUES(?, ?)",
            (cle, now)
        )
        db.commit()

def limiter_sms(tel, req):
    """Limite les envois SMS par numéro et par adresse IP."""
    ip = req.client.host if req.client else "inconnue"

    # Maximum 1 SMS par minute pour un même numéro
    limite_persistante("delai_sms:" + tel, 1, 60)

    # Maximum 5 SMS par heure pour un même numéro
    limite_persistante("sms_tel:" + tel, 5, 3600)

    # Maximum 20 SMS par heure depuis une même adresse IP
    limite_persistante("sms_ip:" + ip, 20, 3600)



def verifier_limite_connexion(cle, maxi, fenetre):
    now = time.time()

    with db_lock:
        db.execute(
            "DELETE FROM rate_limit_events WHERE cle=? AND cree<=?",
            (cle, now - fenetre)
        )

        nombre = db.execute(
            "SELECT COUNT(*) FROM rate_limit_events WHERE cle=?",
            (cle,)
        ).fetchone()[0]

        db.commit()

    if nombre >= maxi:
        raise HTTPException(
            429,
            "Trop de tentatives. Réessaie dans quelques minutes."
        )        

def e164(brut):
    try:
        n = phonenumbers.parse(brut, "CM")
        if not phonenumbers.is_valid_number(n):
            raise ValueError
        return phonenumbers.format_number(n, phonenumbers.PhoneNumberFormat.E164)
    except Exception:
        raise HTTPException(422, "Numéro invalide")


def hacher_mot_de_passe(mot_de_passe: str) -> str:
    """Hache un mot de passe avec scrypt et un sel aléatoire."""
    sel = secrets.token_bytes(16)

    derive = hashlib.scrypt(
        mot_de_passe.encode("utf-8"),
        salt=sel,
        n=2**14,
        r=8,
        p=1,
        dklen=64
    )

    return f"scrypt${sel.hex()}${derive.hex()}"


def verifier_mot_de_passe(mot_de_passe: str, empreinte: str) -> bool:
    """Vérifie un mot de passe sans comparaison vulnérable au timing."""
    try:
        algorithme, sel_hex, derive_hex = empreinte.split("$")

        if algorithme != "scrypt":
            return False

        sel = bytes.fromhex(sel_hex)
        derive_attendu = bytes.fromhex(derive_hex)

        derive_actuel = hashlib.scrypt(
            mot_de_passe.encode("utf-8"),
            salt=sel,
            n=2**14,
            r=8,
            p=1,
            dklen=len(derive_attendu)
        )

        return hmac.compare_digest(derive_actuel, derive_attendu)

    except (ValueError, TypeError):
        return False


def hache(tel, code):
    return hmac.new(SECRET, f"{tel}:{code}".encode(), hashlib.sha256).hexdigest()

async def envoyer_sms(tel, texte):
    if os.getenv("DEV", "").strip().lower() in {"1", "true", "yes", "on"}:
        print(f"[SMS DEV] {tel} : {texte}")
        return

    if SMSGATE_USER and SMSGATE_PASS:   # SMS envoyé depuis ta puce
        try:
            async with httpx.AsyncClient(timeout=15) as c:
                r = await c.post("https://api.sms-gate.app/3rdparty/v1/message",
                                 auth=(SMSGATE_USER, SMSGATE_PASS),
                                 json={"message": texte, "phoneNumbers": [tel]})
        except httpx.HTTPError:
            raise HTTPException(502, "Envoi du SMS impossible")
        if r.status_code >= 300:
            print("SMSGATE :", r.status_code, r.text[:200])
            raise HTTPException(502, "Envoi du SMS impossible")
        return

    if AT_KEY:
        async with httpx.AsyncClient(timeout=10) as c:
            r = await c.post("https://api.africastalking.com/version1/messaging",
                             headers={"apiKey": AT_KEY, "Accept": "application/json"},
                             data={"username": AT_USER, "to": tel, "message": texte})
        if r.status_code >= 300:
            raise HTTPException(502, "Envoi du SMS impossible")
        return

    raise HTTPException(503, "SMS indisponible")

class Demande(BaseModel):
    telephone: str = Field(max_length=25)


class Verif(Demande):
    code: str = Field(min_length=6, max_length=6)
    appareil: str = Field(default="web", max_length=80)


class Inscription(BaseModel):
    telephone: str = Field(min_length=8, max_length=25)
    nom: str = Field(min_length=2, max_length=80)
    prenom: str = Field(min_length=2, max_length=80)
    mot_de_passe: str = Field(min_length=10, max_length=128)


class Connexion(BaseModel):
    telephone: str = Field(min_length=8, max_length=25)
    mot_de_passe: str = Field(min_length=10, max_length=128)
    appareil: str = Field(default="web", max_length=80)

class MigrationMotDePasse(BaseModel):
    telephone: str = Field(min_length=8, max_length=25)
    code: str = Field(min_length=6, max_length=6)
    mot_de_passe: str = Field(min_length=10, max_length=128)
    appareil: str = Field(default="web", max_length=80)


class Rafraichir(BaseModel):
    refresh: str = Field(max_length=100)

def jetons(user_id, role, appareil):
    refresh = secrets.token_urlsafe(48)

    with db_lock:
        cur = db.execute(
            """INSERT INTO sessions(user_id,refresh,appareil,expire)
               VALUES(?,?,?,?)""",
            (
                user_id,
                hashlib.sha256(refresh.encode()).hexdigest(),
                appareil,
                time.time() + 30 * 86400
            )
        )
        session_id = cur.lastrowid
        db.commit()

    acces = jwt.encode(
        {
            "sub": str(user_id),
            "sid": session_id,
            "role": role,
            "exp": time.time() + 900
        },
        SECRET,
        algorithm="HS256"
    )

    return {"acces": acces, "refresh": refresh}

@router.post("/otp")
async def otp(d: Demande, req: Request):
    raise HTTPException(
        410,
        "La connexion par SMS est désactivée. "
        "Utilise la connexion avec mot de passe."
    )

@router.post("/migration-demander")
async def migration_demander(d: Demande, req: Request):
    tel = e164(d.telephone)
    now = time.time()

    with db_lock:
        u = db.execute(
            """
            SELECT id, password_hash, suspendu
            FROM users
            WHERE telephone=?
            """,
            (tel,)
        ).fetchone()

    if not u or u["password_hash"] is not None:
        raise HTTPException(
            400,
            "Migration impossible. Vérifie ton numéro ou connecte-toi."
        )

    if u["suspendu"]:
        raise HTTPException(403, "Compte suspendu.")

    with db_lock:
        blocage = db.execute(
            "SELECT bloque_jusqua FROM otp_blocages WHERE telephone=?",
            (tel,)
        ).fetchone()

        if blocage and blocage["bloque_jusqua"] > now:
            raise HTTPException(
                429,
                "Numéro temporairement bloqué."
            )

        if blocage:
            db.execute(
                "DELETE FROM otp_blocages WHERE telephone=?",
                (tel,)
            )
            db.commit()

    limiter_sms(tel, req)

    code = f"{secrets.randbelow(10**6):06d}"

    with db_lock:
        db.execute(
            "INSERT OR REPLACE INTO otp VALUES(?,?,?,0)",
            (tel, hache(tel, code), now + 300)
        )
        db.commit()

    try:
        await envoyer_sms(
            tel,
            f"Taxi Alerte : ton code de migration est {code}. "
            "Valable 5 min. Ne le partage à personne."
        )
    except Exception:
        with db_lock:
            db.execute("DELETE FROM otp WHERE telephone=?", (tel,))
            db.commit()
        raise

    return {"ok": True, "message": "Code de vérification envoyé."}


@router.post("/migration-valider")
async def migration_valider(d: MigrationMotDePasse):
    tel = e164(d.telephone)
    now = time.time()

    with db_lock:
        blocage = db.execute(
            "SELECT bloque_jusqua FROM otp_blocages WHERE telephone=?",
            (tel,)
        ).fetchone()

        if blocage and blocage["bloque_jusqua"] > now:
            reste = int(blocage["bloque_jusqua"] - now) + 1
            raise HTTPException(
                429,
                f"Numéro bloqué. Réessaie dans {reste} secondes."
            )

        if blocage:
            db.execute(
                "DELETE FROM otp_blocages WHERE telephone=?",
                (tel,)
            )

        u = db.execute(
            """
            SELECT id, role, suspendu, password_hash
            FROM users WHERE telephone=?
            """,
            (tel,)
        ).fetchone()

        if not u or u["password_hash"] is not None:
            db.commit()
            raise HTTPException(
                400,
                "Ce compte ne nécessite plus de migration."
            )

        if u["suspendu"]:
            db.commit()
            raise HTTPException(
                403,
                "Compte suspendu."
            )

        o = db.execute(
            "SELECT * FROM otp WHERE telephone=?",
            (tel,)
        ).fetchone()

        if not o or o["expire"] < now:
            db.commit()
            raise HTTPException(
                401,
                "Code expiré. Demande un nouveau code."
            )

        correct = hmac.compare_digest(
            o["hache"],
            hache(tel, d.code)
        )

        if not correct:
            essais = o["essais"] + 1

            if essais >= 3:
                db.execute(
                    "INSERT OR REPLACE INTO otp_blocages VALUES(?,?)",
                    (tel, now + 900)
                )
                db.execute("DELETE FROM otp WHERE telephone=?", (tel,))
                db.commit()

                raise HTTPException(
                    429,
                    "3 codes incorrects. Numéro bloqué pendant 15 minutes."
                )

            db.execute(
                "UPDATE otp SET essais=? WHERE telephone=?",
                (essais, tel)
            )
            db.commit()

            raise HTTPException(
                401,
                f"Code incorrect. Il te reste {3 - essais} tentative(s)."
            )

        # Enregistrer le premier mot de passe
        empreinte = hacher_mot_de_passe(d.mot_de_passe)

        db.execute(
            "UPDATE users SET password_hash=? WHERE id=?",
            (empreinte, u["id"])
        )

        db.execute(
            "DELETE FROM sessions WHERE user_id=?",
            (u["id"],)
        )

        db.execute("DELETE FROM otp WHERE telephone=?", (tel,))
        db.commit()

    return jetons(u["id"], u["role"], d.appareil)


@router.post("/mot-de-passe-demander")
async def mot_de_passe_demander(d: Demande, req: Request):
    tel = e164(d.telephone)
    now = time.time()

    with db_lock:
        u = db.execute(
            """
            SELECT id, password_hash, suspendu
            FROM users
            WHERE telephone=?
            """,
            (tel,)
        ).fetchone()

        blocage = db.execute(
            "SELECT bloque_jusqua FROM otp_blocages WHERE telephone=?",
            (tel,)
        ).fetchone()

    # Réponse générique pour ne pas révéler l'existence d'un compte
    if not u or not u["password_hash"] or u["suspendu"]:
        return {
            "ok": True,
            "message": "Si le compte existe, un code sera envoyé."
        }

    if blocage and blocage["bloque_jusqua"] > now:
        raise HTTPException(429, "Numéro temporairement bloqué.")

    limiter_sms(tel, req)

    code = f"{secrets.randbelow(10**6):06d}"

    with db_lock:
        db.execute(
            "INSERT OR REPLACE INTO otp VALUES(?,?,?,0)",
            (tel, hache(tel, code), now + 300)
        )
        db.commit()

    try:
        await envoyer_sms(
            tel,
            f"Taxi Alerte : ton code de réinitialisation est {code}. "
            "Valable 5 minutes. Ne le partage à personne."
        )
    except Exception:
        with db_lock:
            db.execute("DELETE FROM otp WHERE telephone=?", (tel,))
            db.commit()
        raise

    return {
        "ok": True,
        "message": "Si le compte existe, un code sera envoyé."
    }


@router.post("/mot-de-passe-valider")
async def mot_de_passe_valider(d: MigrationMotDePasse):
    tel = e164(d.telephone)
    now = time.time()

    with db_lock:
        blocage = db.execute(
            "SELECT bloque_jusqua FROM otp_blocages WHERE telephone=?",
            (tel,)
        ).fetchone()

        if blocage and blocage["bloque_jusqua"] > now:
            reste = int(blocage["bloque_jusqua"] - now) + 1
            raise HTTPException(
                429,
                f"Numéro bloqué. Réessaie dans {reste} secondes."
            )

        if blocage:
            db.execute(
                "DELETE FROM otp_blocages WHERE telephone=?",
                (tel,)
            )

        u = db.execute(
            """
            SELECT id, role, suspendu, password_hash
            FROM users
            WHERE telephone=?
            """,
            (tel,)
        ).fetchone()

        if not u or not u["password_hash"]:
            db.commit()
            raise HTTPException(400, "Réinitialisation impossible.")

        if u["suspendu"]:
            db.commit()
            raise HTTPException(403, "Compte suspendu.")

        o = db.execute(
            "SELECT * FROM otp WHERE telephone=?",
            (tel,)
        ).fetchone()

        if not o or o["expire"] < now:
            db.commit()
            raise HTTPException(
                401,
                "Code expiré. Demande un nouveau code."
            )

        correct = hmac.compare_digest(
            o["hache"],
            hache(tel, d.code)
        )

        if not correct:
            essais = o["essais"] + 1

            if essais >= 3:
                db.execute(
                    "INSERT OR REPLACE INTO otp_blocages VALUES(?,?)",
                    (tel, now + 900)
                )
                db.execute("DELETE FROM otp WHERE telephone=?", (tel,))
                db.commit()

                raise HTTPException(
                    429,
                    "3 codes incorrects. Numéro bloqué pendant 15 minutes."
                )

            db.execute(
                "UPDATE otp SET essais=? WHERE telephone=?",
                (essais, tel)
            )
            db.commit()

            raise HTTPException(
                401,
                f"Code incorrect. Il te reste {3 - essais} tentative(s)."
            )

        empreinte = hacher_mot_de_passe(d.mot_de_passe)

        db.execute(
            "UPDATE users SET password_hash=? WHERE id=?",
            (empreinte, u["id"])
        )

        db.execute(
            "DELETE FROM sessions WHERE user_id=?",
            (u["id"],)
        )

        db.execute("DELETE FROM otp WHERE telephone=?", (tel,))
        db.commit()

    return jetons(u["id"], u["role"], d.appareil)


@router.post("/inscription")
async def inscrire(d: Inscription, req: Request):
    tel = e164(d.telephone)
    nom = d.nom.strip()
    prenom = d.prenom.strip()

    if len(nom) < 2 or len(prenom) < 2:
        raise HTTPException(422, "Nom et prénom obligatoires")

    now = time.time()

    # Vérifier que le numéro n'est pas déjà enregistré
    with db_lock:
        existe = db.execute(
            "SELECT id FROM users WHERE telephone=?",
            (tel,)
        ).fetchone()

        if existe:
            raise HTTPException(
                409,
                "Ce numéro possède déjà un compte. Connecte-toi."
            )

        blocage = db.execute(
            "SELECT bloque_jusqua FROM otp_blocages WHERE telephone=?",
            (tel,)
        ).fetchone()

        if blocage and blocage["bloque_jusqua"] > now:
            raise HTTPException(429, "Numéro temporairement bloqué.")

    # Limites anti-abus
    limiter_sms(tel, req)

    code = f"{secrets.randbelow(10**6):06d}"
    empreinte = hacher_mot_de_passe(d.mot_de_passe)

    # Stockage provisoire : aucun compte n'est encore créé
    with db_lock:
        db.execute(
            """
            INSERT OR REPLACE INTO inscriptions_en_attente
            (telephone, nom, prenom, password_hash, expire)
            VALUES (?, ?, ?, ?, ?)
            """,
            (tel, nom, prenom, empreinte, now + 600)
        )

        db.execute(
            "INSERT OR REPLACE INTO otp VALUES(?,?,?,0)",
            (tel, hache(tel, code), now + 300)
        )
        db.commit()

    try:
        await envoyer_sms(
            tel,
            f"Taxi Alerte : ton code d'inscription est {code}. "
            "Valable 5 min. Ne le partage à personne."
        )
    except Exception:
        with db_lock:
            db.execute("DELETE FROM otp WHERE telephone=?", (tel,))
            db.execute(
                "DELETE FROM inscriptions_en_attente WHERE telephone=?",
                (tel,)
            )
            db.commit()
        raise

    return {"ok": True, "message": "Code d'inscription envoyé."}


@router.post("/valider-inscription")
async def valider_inscription(d: Verif):
    tel = e164(d.telephone)
    now = time.time()


    with db_lock:
        # Vérifier le blocage du numéro
        blocage = db.execute(
            "SELECT bloque_jusqua FROM otp_blocages WHERE telephone=?",
            (tel,)
        ).fetchone()

        if blocage and blocage["bloque_jusqua"] > now:
            reste = int(blocage["bloque_jusqua"] - now) + 1
            raise HTTPException(
                429,
                f"Numéro bloqué. Réessaie dans {reste} secondes."
            )

        if blocage:
            db.execute(
                "DELETE FROM otp_blocages WHERE telephone=?",
                (tel,)
            )

            db.commit()
            
        # Vérifier l'inscription provisoire
        attente = db.execute(
            """
            SELECT * FROM inscriptions_en_attente
            WHERE telephone=? AND expire>?
            """,
            (tel, now)
        ).fetchone()

        if not attente:
            db.commit()
            raise HTTPException(
                400,
                "Inscription expirée. Recommence l'inscription."
            )

        # Vérifier le code SMS
        o = db.execute(
            "SELECT * FROM otp WHERE telephone=?",
            (tel,)
        ).fetchone()

        if not o or o["expire"] < now:
            db.commit()
            raise HTTPException(
                401,
                "Code expiré. Recommence l'inscription."
            )

        correct = hmac.compare_digest(
            o["hache"],
            hache(tel, d.code)
        )

        if not correct:
            essais = o["essais"] + 1

            if essais >= 3:
                db.execute(
                    "INSERT OR REPLACE INTO otp_blocages VALUES(?,?)",
                    (tel, now + 900)
                )
                db.execute("DELETE FROM otp WHERE telephone=?", (tel,))
                db.execute(
                    "DELETE FROM inscriptions_en_attente WHERE telephone=?",
                    (tel,)
                )
                db.commit()

                raise HTTPException(
                    429,
                    "3 codes incorrects. Numéro bloqué pendant 15 minutes."
                )

            db.execute(
                "UPDATE otp SET essais=? WHERE telephone=?",
                (essais, tel)
            )
            db.commit()

            raise HTTPException(
                401,
                f"Code incorrect. Il te reste {3 - essais} tentative(s)."
            )

        # Vérifier une dernière fois que le compte n'existe pas
        existe = db.execute(
            "SELECT id FROM users WHERE telephone=?",
            (tel,)
        ).fetchone()

        if existe:
            db.execute("DELETE FROM otp WHERE telephone=?", (tel,))
            db.execute(
                "DELETE FROM inscriptions_en_attente WHERE telephone=?",
                (tel,)
            )
            db.commit()
            raise HTTPException(409, "Ce numéro possède déjà un compte.")

        # Création définitive du compte
        db.execute(
            """
            INSERT INTO users (telephone, nom, prenom, password_hash)
            VALUES (?, ?, ?, ?)
            """,
            (
                tel,
                attente["nom"],
                attente["prenom"],
                attente["password_hash"]
            )
        )

        u = db.execute(
            "SELECT id, role, suspendu FROM users WHERE telephone=?",
            (tel,)
        ).fetchone()

        # Consommer le code et l'inscription provisoire
        db.execute("DELETE FROM otp WHERE telephone=?", (tel,))
        db.execute(
            "DELETE FROM inscriptions_en_attente WHERE telephone=?",
            (tel,)
        )
        db.commit()

    return jetons(u["id"], u["role"], d.appareil)


@router.post("/connexion")
async def connexion(d: Connexion, req: Request):
    tel = e164(d.telephone)
    ip = req.client.host if req.client else "inconnue"

    cle_tel = "connexion_tel:" + tel
    cle_ip = "connexion_ip:" + ip

    # Vérifier les limites sans enregistrer de tentative
    verifier_limite_connexion(cle_tel, 10, 900)
    verifier_limite_connexion(cle_ip, 30, 900)

    with db_lock:
        u = db.execute(
            """
            SELECT id, role, suspendu, password_hash
            FROM users
            WHERE telephone=?
            """,
            (tel,)
        ).fetchone()

    # Ne pas révéler si le numéro existe
    if not u or not u["password_hash"]:
        limite_persistante(cle_tel, 10, 900)
        limite_persistante(cle_ip, 30, 900)
        raise HTTPException(
            401,
            "Numéro ou mot de passe incorrect."
        )

    if not verifier_mot_de_passe(d.mot_de_passe, u["password_hash"]):
        limite_persistante(cle_tel, 10, 900)
        limite_persistante(cle_ip, 30, 900)
        raise HTTPException(
            401,
            "Numéro ou mot de passe incorrect."
        )

    if u["suspendu"]:
        raise HTTPException(403, "Compte suspendu.")

    return jetons(u["id"], u["role"], d.appareil)


@router.post("/verifier")
async def verifier(d: Verif):
    tel = e164(d.telephone)

    with db_lock:
        u = db.execute(
            """
            SELECT id, password_hash
            FROM users
            WHERE telephone=?
            """,
            (tel,)
        ).fetchone()

        attente = db.execute(
            """
            SELECT telephone
            FROM inscriptions_en_attente
            WHERE telephone=? AND expire>?
            """,
            (tel, time.time())
        ).fetchone()

    if attente:
        raise HTTPException(
            400,
            "Utilise la validation d'inscription."
        )

    if u and not u["password_hash"]:
        raise HTTPException(
            400,
            "Ancien compte : utilise la migration par SMS."
        )

    raise HTTPException(
        400,
        "La connexion par SMS est désactivée. Utilise ton mot de passe."
    )
@router.post("/refresh")
async def refresh(d: Rafraichir):
    h = hashlib.sha256(d.refresh.encode()).hexdigest()

    with db_lock:
        s = db.execute(
            """SELECT * FROM sessions
               WHERE refresh=? AND expire>?""",
            (h, time.time())
        ).fetchone()

        if not s:
            raise HTTPException(401, "Session expirée ou invalide")

        u = db.execute(
            """SELECT id, role, suspendu
               FROM users WHERE id=?""",
            (s["user_id"],)
        ).fetchone()

        if not u or u["suspendu"]:
            db.execute(
                "DELETE FROM sessions WHERE user_id=?",
                (s["user_id"],)
            )
            db.commit()
            raise HTTPException(401, "Compte indisponible")

        # Consommation unique de l'ancien refresh token
        db.execute(
            "DELETE FROM sessions WHERE id=?",
            (s["id"],)
        )
        db.commit()

    return jetons(u["id"], u["role"], s["appareil"])

def utilisateur(authorization: str | None = Header(default=None)):
    try:
        if not authorization:
            raise ValueError()

        parts = authorization.split()

        if len(parts) != 2 or parts[0].lower() != "bearer":
            raise ValueError("En-tête Authorization invalide")

        token = parts[1]

        d = jwt.decode(token, SECRET, algorithms=["HS256"])

        with db_lock:
            u = db.execute(
                """SELECT id, role, suspendu
                   FROM users
                   WHERE id=?""",
                (int(d["sub"]),)
            ).fetchone()

            session = db.execute(
                """SELECT id FROM sessions
                   WHERE id=? AND user_id=? AND expire>?""",
                (d["sid"], int(d["sub"]), time.time())
            ).fetchone()

        if u and session and not u["suspendu"]:
            return u

    except Exception:
        pass

    raise HTTPException(401, "Connexion requise")


def admin(authorization: str | None = Header(default=None)):
    u = utilisateur(authorization)
    if u["role"] != "admin":
        raise HTTPException(403)
    return u

class ProfilModification(BaseModel):
    nom: str = Field(min_length=2, max_length=80)
    prenom: str = Field(min_length=2, max_length=80)


@router.get("/moi")
async def mon_profil(u=Depends(utilisateur)):
    profil = db.execute(
        "SELECT id, telephone, nom, prenom, photo FROM users WHERE id=?",
        (u["id"],)
    ).fetchone()

    if not profil:
        raise HTTPException(404, "Compte introuvable")

    return {
        "id": profil["id"],
        "telephone": profil["telephone"],
        "nom": profil["nom"],
        "prenom": profil["prenom"],
        "photo": f"/auth/avatar/{profil['photo']}" if profil["photo"] else None
    }


@router.put("/moi")
async def modifier_profil(d: ProfilModification, u=Depends(utilisateur)):
    nom = d.nom.strip()
    prenom = d.prenom.strip()

    if len(nom) < 2 or len(prenom) < 2:
        raise HTTPException(422, "Nom et prénom obligatoires")

    with db_lock:
        db.execute(
            "UPDATE users SET nom=?, prenom=? WHERE id=?",
            (nom, prenom, u["id"])
        )
        db.commit()

    return {"ok": True, "nom": nom, "prenom": prenom}


DOSSIER_AVATARS = Path(DATA_DIR) / "avatars"
DOSSIER_AVATARS.mkdir(parents=True, exist_ok=True)

@router.get("/avatar/{fichier}")
async def afficher_photo(fichier: str):
    if not NOM_AVATAR.fullmatch(fichier):
        raise HTTPException(404, "Photo introuvable")
    chemin = DOSSIER_AVATARS / fichier
    if not chemin.is_file():
        raise HTTPException(404, "Photo introuvable")
    return FileResponse(chemin, headers={"Cache-Control": "private, max-age=3600"})

@router.post("/moi/photo")
async def modifier_photo(
    photo: UploadFile = File(...),
    u=Depends(utilisateur)
):
    contenu = await photo.read(2 * 1024 * 1024 + 1)

    if len(contenu) > 2 * 1024 * 1024:
        raise HTTPException(413, "Photo trop volumineuse (2 Mo maximum)")

    signatures = {
        "image/jpeg": contenu.startswith(b"\xff\xd8\xff"),
        "image/png": contenu.startswith(b"\x89PNG\r\n\x1a\n"),
        "image/webp": (
            contenu.startswith(b"RIFF")
            and contenu[8:12] == b"WEBP"
        )
    }

    if not signatures.get(photo.content_type, False):
        raise HTTPException(415, "Format accepté : JPG, PNG ou WEBP")

    extension = {
        "image/jpeg": ".jpg",
        "image/png": ".png",
        "image/webp": ".webp"
    }[photo.content_type]

    nom_fichier = f"{u['id']}_{uuid.uuid4().hex}{extension}"
    chemin = DOSSIER_AVATARS / nom_fichier

    profil = db.execute(
        "SELECT photo FROM users WHERE id=?", (u["id"],)
    ).fetchone()

    chemin.write_bytes(contenu)

    with db_lock:
        db.execute(
            "UPDATE users SET photo=? WHERE id=?",
            (nom_fichier, u["id"])
        )
        db.commit()

    if profil and profil["photo"]:
        ancien = DOSSIER_AVATARS / profil["photo"]
        try:
            ancien.unlink(missing_ok=True)
        except OSError:
            pass

        return {"ok": True, "photo": f"/auth/avatar/{nom_fichier}"}

@router.delete("/moi/photo")
async def supprimer_photo(u=Depends(utilisateur)):

    profil = db.execute(
        "SELECT photo FROM users WHERE id=?",
        (u["id"],)
    ).fetchone()

    if not profil:
        raise HTTPException(404, "Compte introuvable")

    if not profil["photo"]:
        return {"ok": True, "message": "Aucune photo à supprimer"}

    ancien = DOSSIER_AVATARS / profil["photo"]

    # Retirer la référence dans SQLite
    with db_lock:
        db.execute(
            "UPDATE users SET photo=NULL WHERE id=?",
            (u["id"],)
        )
        db.commit()

    # Supprimer le fichier physique
    try:
        ancien.unlink(missing_ok=True)
    except OSError:
        pass

    return {"ok": True, "message": "Photo supprimée"}


@router.get("/avatar/{user_id}")
async def afficher_photo(user_id: int):
    profil = db.execute(
        "SELECT photo FROM users WHERE id=?", (user_id,)
    ).fetchone()

    if not profil or not profil["photo"]:
        raise HTTPException(404, "Photo introuvable")

    chemin = DOSSIER_AVATARS / profil["photo"]

    if not chemin.is_file() or chemin.parent != DOSSIER_AVATARS:
        raise HTTPException(404, "Photo introuvable")

    return FileResponse(chemin)    

@router.post("/sortie")
async def sortie(d: Rafraichir):
    with db_lock:
        db.execute("DELETE FROM sessions WHERE refresh=?", (hashlib.sha256(d.refresh.encode()).hexdigest(),))
        db.commit()
    return {"ok": True}

@router.delete("/moi")
async def supprimer(u=Depends(utilisateur)):
    # 1) Fichiers audio sur disque
    for r in db.execute(
        "SELECT a.chemin FROM audio a "
        "JOIN signalements s ON s.trip_id=a.trip_id "
        "WHERE s.user_id=?",
        (u["id"],)
    ).fetchall():
        try:
            os.remove(r["chemin"])
        except OSError:
            pass

    # 2) Photo de profil
    profil = db.execute(
        "SELECT photo FROM users WHERE id=?",
        (u["id"],)
    ).fetchone()

    if profil and profil["photo"]:
        try:
            (DOSSIER_AVATARS / profil["photo"]).unlink(missing_ok=True)
        except OSError:
            pass

    # 3) Suppression des données SQL
    with db_lock:
        db.execute(
            "DELETE FROM audio WHERE trip_id IN "
            "(SELECT trip_id FROM signalements WHERE user_id=?)",
            (u["id"],)
        )
        db.execute("DELETE FROM signalements WHERE user_id=?", (u["id"],))
        db.execute("DELETE FROM sessions WHERE user_id=?", (u["id"],))
        db.execute("DELETE FROM users WHERE id=?", (u["id"],))
        db.commit()

    return {"ok": True}