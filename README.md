
# 🚕 TAXI ALERTE

**Une plateforme intelligente pour renforcer la sécurité des déplacements en taxi.**

Taxi Alerte est un projet d'application visant à améliorer la sécurité des passagers et à faciliter la gestion des alertes et signalements liés aux déplacements en taxi.

---

## 1. Présentation du projet

Taxi Alerte ambitionne de proposer une solution numérique permettant aux utilisateurs de mieux sécuriser leurs déplacements, de signaler des situations suspectes ou dangereuses et de faciliter la communication en cas d'incident.

Le projet repose sur une architecture composée d'un frontend web, d'une API backend et d'une base de données.

### Objectifs principaux

- Renforcer la sécurité des passagers.
- Faciliter les signalements d'incidents.
- Permettre une meilleure gestion des alertes.
- Sécuriser les comptes utilisateurs.
- Faciliter la communication avec les utilisateurs.
- Construire une plateforme évolutive adaptée au contexte africain.

---

## 2. Fonctionnalités

### Gestion des comptes

- Inscription avec numéro de téléphone.
- Vérification du numéro par code OTP.
- Connexion avec mot de passe.
- Réinitialisation du mot de passe.
- Gestion du profil utilisateur.
- Ajout et suppression de photo de profil.
- Gestion des sessions.

### Sécurité

- Hachage des mots de passe avec Scrypt.
- Vérification des codes OTP avec HMAC-SHA256.
- Authentification par JWT.
- Renouvellement des sessions.
- Limitation des tentatives de connexion.
- Blocage temporaire après plusieurs codes incorrects.

### Signalements

- Enregistrement des signalements associés aux trajets.
- Stockage des coordonnées géographiques.
- Gestion des fichiers audio associés aux signalements.

---

## 3. Technologies utilisées

| Composant                    | Technologie           |
| ---------------------------- | --------------------- |
| Backend                      | Python                |
| Framework API                | FastAPI               |
| Base de données             | SQLite                |
| Authentification             | JWT                   |
| Sécurité des mots de passe | Scrypt                |
| Vérification OTP            | HMAC-SHA256           |
| Requêtes HTTP               | HTTPX                 |
| Téléphones                 | PhoneNumbers          |
| Frontend                     | HTML, CSS, JavaScript |

---

## 4. Architecture du projet

```text
taxi-alerte/
│
├── api/
│   ├── main.py
│   └── auth.py
│
├── static/
│   ├── app.css
│   ├── app.js
│   ├── compte.html
│   └── ...
│
├── data/
│   └── users.db
│
├── .env
├── .gitignore
├── requirements.txt
└── README.md
```

Cette structure est indicative. Conserver les fichiers et dossiers réellement présents dans le projet.

---

## 5. Installation

### Prérequis

- Windows 10 ou Windows 11.
- Python 3.10 ou version compatible.
- PowerShell.
- Un navigateur web.

### Étape 1 : Accéder au projet

```powershell
cd "$env:USERPROFILE\Desktop\taxi-alerte"
```

### Étape 2 : Créer un environnement virtuel

```powershell
python -m venv .venv
```

### Étape 3 : Activer l'environnement

```powershell
.\.venv\Scripts\Activate.ps1
```

Si PowerShell bloque l'activation :

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\.venv\Scripts\Activate.ps1
```

### Étape 4 : Installer les dépendances

```powershell
python -m pip install --upgrade pip
pip install -r requirements.txt
```

---

## 6. Configuration de l'environnement

Créer un fichier `.env` à la racine du projet.

Exemple :

```env
JWT_SECRET=REMPLACER_PAR_UN_SECRET_ALEATOIRE
```

Générer un secret sécurisé :

```powershell
python -c "import secrets; print(secrets.token_urlsafe(48))"
```

Copier le résultat dans `JWT_SECRET`.

**Important :**

- Ne jamais publier le fichier `.env`.
- Ne jamais partager les clés API ou mots de passe.
- Ne pas modifier le JWT_SECRET sur une installation active sans prévoir l'invalidation des sessions existantes.

### Fichier .gitignore

```gitignore
.env
.venv/
__pycache__/
*.pyc
*.db
*.sqlite
```

---

## 7. Démarrage du serveur

Depuis la racine du projet :

```powershell
uvicorn api.main:app --reload --host 127.0.0.1 --port 8000
```

API locale :

```text
http://127.0.0.1:8000
```

Documentation automatique FastAPI :

```text
http://127.0.0.1:8000/docs
```

---

## 8. Authentification et API

Les principales routes identifiées dans `api/auth.py` sont :

| Méthode | Route                           | Description                               |
| -------- | ------------------------------- | ----------------------------------------- |
| POST     | `/auth/inscription`           | Démarrer une inscription                 |
| POST     | `/auth/valider-inscription`   | Valider le code OTP                       |
| POST     | `/auth/connexion`             | Connexion utilisateur                     |
| POST     | `/auth/refresh`               | Renouveler une session                    |
| POST     | `/auth/sortie`                | Déconnexion                              |
| POST     | `/auth/mot-de-passe-demander` | Demander un code de réinitialisation     |
| POST     | `/auth/mot-de-passe-valider`  | Valider le nouveau mot de passe           |
| POST     | `/auth/migration-demander`    | Démarrer la migration d'un ancien compte |
| POST     | `/auth/migration-valider`     | Terminer la migration                     |
| GET      | `/auth/moi`                   | Consulter son profil                      |
| PUT      | `/auth/moi`                   | Modifier son profil                       |
| POST     | `/auth/moi/photo`             | Ajouter une photo                         |
| DELETE   | `/auth/moi/photo`             | Supprimer une photo                       |
| DELETE   | `/auth/moi`                   | Supprimer son compte                      |

Les routes peuvent évoluer. La documentation `/docs` reste la référence pour les routes réellement enregistrées.

---

## 9. Base de données

Taxi Alerte utilise SQLite pour stocker les données.

Les tables identifiées dans le module d'authentification comprennent :

- `users` : comptes utilisateurs.
- `inscriptions_en_attente` : inscriptions provisoires.
- `otp` : codes de vérification.
- `sessions` : sessions utilisateurs.
- `otp_blocages` : blocages temporaires.
- `rate_limit_events` : limitations de fréquence.
- `signalements` : signalements d'incidents.
- `audio` : références des fichiers audio.
- `audit` : journal d'audit.

**Attention :** ne jamais supprimer la base de données pour résoudre une erreur sans avoir effectué une sauvegarde.

---

## 10. Système SMS et OTP

Les codes OTP servent notamment à vérifier les numéros de téléphone lors de l'inscription et de certaines opérations sensibles.

Le fournisseur SMS doit être configuré et testé avant toute utilisation réelle.

### Fournisseur envisagé : Twilio

Site officiel :

https://www.twilio.com/

Documentation :

https://www.twilio.com/docs/messaging

L'intégration Twilio reste à réaliser et à valider dans le backend.

Avant la mise en production, il faudra :

1. Configurer le compte Twilio.
2. Récupérer les identifiants API.
3. Vérifier la compatibilité avec les numéros camerounais (+237).
4. Configurer les variables d'environnement.
5. Adapter la fonction `envoyer_sms()`.
6. Tester l'envoi et la réception des OTP.

Ne jamais inscrire les identifiants Twilio directement dans le code source.

---

## 11. Vérification du backend

Vérifier la syntaxe :

```powershell
python -m py_compile .\api\auth.py
```

Tester l'importation du module :

```powershell
python -c "from dotenv import load_dotenv; load_dotenv(); from api.auth import router; print('AUTH OK -', len(router.routes), 'routes')"
```

Tester ensuite les fonctionnalités avec des comptes de test.

---

## 12. Dépannage

### Erreur JWT_SECRET

Si Python affiche :

```text
KeyError: 'JWT_SECRET'
```

Vérifier que :

- La variable existe dans `.env`.
- Le fichier `.env` est chargé au démarrage.
- Le nom est exactement `JWT_SECRET`.

### Erreur limiter_sms

Si Python affiche :

```text
NameError: name 'limiter_sms' is not defined
```

Vérifier que la fonction `limiter_sms()` existe dans `api/auth.py` et qu'elle est définie avant ses appels.

### Erreur HTTP 422

Une erreur 422 indique généralement que les données envoyées par le frontend ne correspondent pas aux contraintes du backend.

Pour l'inscription, les champs attendus sont :

```json
{
  "telephone": "+2376XXXXXXXX",
  "nom": "Nom",
  "prenom": "Prenom",
  "mot_de_passe": "motdepasse123"
}
```

### Erreur HTTP 500

Consulter le terminal Uvicorn et identifier la dernière ligne utile de la trace d'erreur.

Éviter de modifier plusieurs fichiers simultanément.

### SMS non envoyé

Vérifier :

- La configuration du fournisseur.
- Les identifiants.
- Les restrictions du compte d'essai.
- La compatibilité du numéro destinataire.
- Les réponses de l'API du fournisseur.

---

## 13. Sécurité et bonnes pratiques

- Utiliser HTTPS en production.
- Ne jamais stocker les mots de passe en clair.
- Protéger les secrets et les clés API.
- Limiter les tentatives de connexion.
- Limiter les demandes de codes OTP.
- Vérifier les autorisations avant chaque opération sensible.
- Contrôler les fichiers envoyés par les utilisateurs.
- Effectuer régulièrement des sauvegardes.
- Ne pas exposer le serveur de développement directement sur Internet.
- Protéger les données personnelles des utilisateurs.

---

## 14. État actuel du projet

| Élément               | État                              |
| ----------------------- | ---------------------------------- |
| Backend FastAPI         | Présent                           |
| Authentification        | Implémentée                      |
| Gestion des sessions    | Implémentée                      |
| Base SQLite             | Présente                          |
| Gestion du profil       | Présente                          |
| Système OTP            | Parcours backend présents         |
| Envoi SMS               | Fournisseur à finaliser et tester |
| Intégration Twilio     | À réaliser                       |
| Déploiement production | À préparer                       |

---

## 15. Vision du projet

Taxi Alerte ambitionne de devenir une plateforme de sécurité et d'assistance pour les déplacements en taxi, en mettant la technologie au service des passagers et des acteurs du transport.

Le projet évoluera progressivement vers une solution fiable, sécurisée, accessible et adaptée aux réalités locales.

---

**TAXI ALERTE — La sécurité de vos déplacements, notre priorité.**
