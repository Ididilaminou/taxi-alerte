const S = {acces: null, refresh: null};
try { S.refresh = localStorage.getItem("refresh"); } catch {}
const JSON_H = {"Content-Type": "application/json"};
let refreshEnCours = null;

function garder(j) {
  if (!j || typeof j.acces !== "string" || typeof j.refresh !== "string") {
    throw new Error("Réponse de session invalide");
  }
  S.acces = j.acces;
  S.refresh = j.refresh;
  try { localStorage.setItem("refresh", j.refresh); } catch {}
}

async function rafraichirSession() {
  if (!S.refresh) return false;
  if (refreshEnCours) return refreshEnCours;
  const ancienRefresh = S.refresh;
  refreshEnCours = (async () => {
    try {
      const r = await fetch("/auth/refresh", {
        method: "POST",
        headers: JSON_H,
        body: JSON.stringify({refresh: ancienRefresh})
      });
      if (r.status === 401) {
        // N'efface pas un jeton qui aurait déjà été renouvelé entre-temps.
        if (S.refresh === ancienRefresh) {
          S.acces = S.refresh = null;
          try { localStorage.removeItem("refresh"); } catch {}
        }
        return false;
      }
      if (!r.ok) return false;
      garder(await r.json());
      return true;
    } catch {
      return false; // hors ligne : conserver le refresh pour une prochaine tentative
    }
  })();
  try { return await refreshEnCours; }
  finally { refreshEnCours = null; }
}

async function api(url, opt = {}) {
  const headers = {...(opt.headers || {})};
  if (S.acces) headers.Authorization = "Bearer " + S.acces;
  let r = await fetch(url, {...opt, headers});
  if (r.status === 401 && await rafraichirSession()) {
    const retryHeaders = {...(opt.headers || {}), Authorization: "Bearer " + S.acces};
    r = await fetch(url, {...opt, headers: retryHeaders});
  }
  return r;
}

function charge(b, on) {
  if (!b) return;
  b.classList.toggle("charge", on);
  b.disabled = on;
}
