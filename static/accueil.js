(() => {
  "use strict";
  const section = document.getElementById("accueil");
  const canvas = document.getElementById("accueilCanvas");
  if (!section || !canvas) return;

  const calme = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ctx = canvas.getContext("2d", {alpha: false});

  // ---------- Carrousel continu des fonctionnalités ----------
  const SLIDES = [
    {
      titre: "Suivi de trajet en direct 3D",
      texte: "Partage ton lien sécurisé : un proche voit ton taxi avancer sur la carte jusqu'à ton arrivée.",
      icone: '<path d="M12 21s-7-5.1-7-11a7 7 0 1 1 14 0c0 5.9-7 11-7 11Z"/><circle cx="12" cy="10" r="2.5"/>'
    },
    {
      titre: "SOS invisible & silencieux",
      texte: "Geste discret ou boutons volume sur Android : aucun son, aucune vibration, aucun écran d'alerte.",
      icone: '<path d="M12 3 4 6v6c0 5 3.4 8.5 8 9.8 4.6-1.3 8-4.8 8-9.8V6l-8-3Z"/><path d="M9.5 12.2 11.2 14l3.5-4"/>'
    },
    {
      titre: "Preuve audio chiffrée",
      texte: "Si tu l'autorises, le micro enregistre en sécurité lors d'un SOS pour l'équipe de vérification.",
      icone: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'
    },
    {
      titre: "Zones à risque autour de toi",
      texte: "Recherche n'importe quel quartier dans le monde et consulte les alertes confirmées avant de monter.",
      icone: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2V6Z"/><path d="M9 4v14M15 6v14"/>'
    }
  ];

  const slideEl = document.getElementById("accSlide");
  const dotsWrap = document.getElementById("accDots");
  const titreEl = document.getElementById("accSlideTitre");
  const texteEl = document.getElementById("accSlideTexte");
  const icoEl = document.getElementById("accSlideIco");
  let index = 0, slideTimer = 0, touchStartX = null;

  const dots = SLIDES.map((_, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "acc-dot";
    b.setAttribute("aria-label", `Fonctionnalité ${i + 1} sur ${SLIDES.length}`);
    b.innerHTML = "<i></i>";
    b.addEventListener("click", () => afficherSlide(i, true));
    dotsWrap?.appendChild(b);
    return b;
  });

  function majDots() {
    dots.forEach((d, i) => {
      d.classList.toggle("done", i < index);
      d.classList.remove("on");
      if (i === index) {
        void d.offsetWidth;
        d.classList.add("on");
      }
    });
  }

  function afficherSlide(i, manuel) {
    index = (i + SLIDES.length) % SLIDES.length;
    const s = SLIDES[index];
    if (slideEl) {
      slideEl.classList.add("sortie");
      setTimeout(() => {
        if (titreEl) titreEl.textContent = s.titre;
        if (texteEl) texteEl.textContent = s.texte;
        if (icoEl) icoEl.innerHTML = s.icone;
        slideEl.classList.remove("sortie");
      }, 170);
    }
    majDots();
    if (manuel) relancerCarrousel();
  }

  function relancerCarrousel() {
    clearInterval(slideTimer);
    if (!calme) slideTimer = setInterval(() => {
      if (section.classList.contains("on") && !document.hidden) afficherSlide(index + 1, false);
    }, 4200);
  }

  slideEl?.addEventListener("touchstart", e => { touchStartX = e.touches[0].clientX; }, {passive: true});
  slideEl?.addEventListener("touchend", e => {
    if (touchStartX === null) return;
    const dx = e.changedTouches[0].clientX - touchStartX;
    touchStartX = null;
    if (Math.abs(dx) > 40) afficherSlide(index + (dx < 0 ? 1 : -1), true);
  }, {passive: true});

  majDots();
  relancerCarrousel();

  // ---------- Animation continue Canvas : ville vivante + taxis + ondes GPS ----------
  if (!ctx) return;

  let W = 0, H = 0, DPR = 1, raf = 0, prev = 0, t = 0, actif = false;
  const COLS = 7, ROWS = 10;
  const taxis = [
    {x: 0.14, y: 0.30, dir: 0, v: 0.055, hero: true},
    {x: 0.68, y: 0.18, dir: 1, v: 0.042, hero: false},
    {x: 0.85, y: 0.44, dir: 2, v: 0.048, hero: false},
    {x: 0.30, y: 0.56, dir: 0, v: 0.038, hero: false},
    {x: 0.54, y: 0.42, dir: 3, v: 0.034, hero: false}
  ];
  // Trajet courbé principal (coordonnées normalisées)
  const route = [
    [0.08, 0.48], [0.24, 0.44], [0.38, 0.36],
    [0.54, 0.34], [0.70, 0.25], [0.84, 0.22]
  ];
  let prog = 0;

  function resize() {
    const r = section.getBoundingClientRect();
    if (!r.width || !r.height) return;
    DPR = Math.min(window.devicePixelRatio || 1, 1.35);
    W = r.width; H = r.height;
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }

  function pointRoute(u) {
    const n = route.length - 1;
    const s = Math.max(0, Math.min(1, u)) * n;
    const i = Math.min(n - 1, Math.floor(s));
    const f = s - i;
    const a = route[i], b = route[i + 1];
    return {
      x: (a[0] + (b[0] - a[0]) * f) * W,
      y: (a[1] + (b[1] - a[1]) * f) * H,
      ang: Math.atan2((b[1] - a[1]) * H, (b[0] - a[0]) * W)
    };
  }

  function dessinerGrille() {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#0D1A20");
    g.addColorStop(0.45, "#152932");
    g.addColorStop(1, "#0B151A");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // Perspective subtile de rues
    ctx.save();
    ctx.strokeStyle = "rgba(180, 210, 220, 0.08)";
    ctx.lineWidth = 1;
    const gx = W / COLS, gy = (H * 0.65) / ROWS;
    const driftY = (t * 6) % gy;
    for (let i = 0; i <= COLS; i++) {
      const x = i * gx;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + (x - W / 2) * 0.25, H * 0.72);
      ctx.stroke();
    }
    for (let j = -1; j <= ROWS; j++) {
      const y = j * gy + driftY;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }
    // Blocs urbains discrets
    ctx.fillStyle = "rgba(255, 255, 255, 0.028)";
    for (let i = 0; i < COLS; i++) {
      for (let j = 0; j < 6; j++) {
        if ((i * 7 + j * 13) % 3 === 0) continue;
        ctx.fillRect(i * gx + 8, j * gy + 8, gx - 16, gy - 16);
      }
    }
    ctx.restore();
  }

  function dessinerRoute() {
    // Halo sous le trajet
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    route.forEach(([rx, ry], idx) => {
      if (idx === 0) ctx.moveTo(rx * W, ry * H);
      else ctx.lineTo(rx * W, ry * H);
    });
    ctx.strokeStyle = "rgba(213, 166, 66, 0.16)";
    ctx.lineWidth = 12;
    ctx.stroke();

    // Pointillés animés
    ctx.setLineDash([10, 9]);
    ctx.lineDashOffset = -t * 28;
    ctx.strokeStyle = "rgba(231, 190, 93, 0.72)";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.setLineDash([]);

    // Destination avec ondes
    const end = route[route.length - 1];
    const ex = end[0] * W, ey = end[1] * H;
    for (let k = 0; k < 3; k++) {
      const ph = (t * 0.55 + k / 3) % 1;
      ctx.beginPath();
      ctx.arc(ex, ey, 8 + ph * 34, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(231, 190, 93, ${(1 - ph) * 0.55})`;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(ex, ey, 6, 0, Math.PI * 2);
    ctx.fillStyle = "#E7BE5D";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ex, ey, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = "#102027";
    ctx.fill();
    ctx.restore();
  }

  function dessinerVehicule(x, y, ang, hero) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);

    // Faisceau lumineux
    const beam = ctx.createLinearGradient(6, 0, hero ? 48 : 30, 0);
    beam.addColorStop(0, hero ? "rgba(255, 232, 165, 0.42)" : "rgba(220, 235, 240, 0.16)");
    beam.addColorStop(1, "rgba(255, 232, 165, 0)");
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(6, -3);
    ctx.lineTo(hero ? 48 : 30, hero ? -14 : -9);
    ctx.lineTo(hero ? 48 : 30, hero ? 14 : 9);
    ctx.lineTo(6, 3);
    ctx.closePath();
    ctx.fill();

    // Carrosserie
    const w = hero ? 18 : 11, h = hero ? 9.5 : 6;
    ctx.fillStyle = hero ? "#E7BE5D" : "rgba(180, 204, 212, 0.62)";
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, 3);
    ctx.fill();

    if (hero) {
      ctx.fillStyle = "#102027";
      ctx.fillRect(-3, -h / 2 + 2, 7, h - 4);
    }
    ctx.restore();

    if (hero) {
      const ph = (t * 0.9) % 1;
      ctx.beginPath();
      ctx.arc(x, y, 12 + ph * 22, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(231, 190, 93, ${(1 - ph) * 0.65})`;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }

  function maj(dt) {
    t += dt;
    prog = (prog + dt * 0.085) % 1;
    taxis.forEach(c => {
      if (c.hero) return;
      if (c.dir === 0) { c.x += c.v * dt; if (c.x > 1.08) c.x = -0.08; }
      else if (c.dir === 1) { c.x -= c.v * dt; if (c.x < -0.08) c.x = 1.08; }
      else if (c.dir === 2) { c.y += c.v * dt; if (c.y > 0.68) c.y = -0.04; }
      else { c.y -= c.v * dt; if (c.y < -0.04) c.y = 0.68; }
    });
  }

  function rendre() {
    dessinerGrille();
    dessinerRoute();
    taxis.forEach(c => {
      if (c.hero) {
        const p = pointRoute(prog);
        dessinerVehicule(p.x, p.y, p.ang, true);
      } else {
        const ang = c.dir === 0 ? 0 : c.dir === 1 ? Math.PI : c.dir === 2 ? Math.PI / 2 : -Math.PI / 2;
        dessinerVehicule(c.x * W, c.y * H, ang, false);
      }
    });
  }

  function tick(ms) {
    if (!actif) return;
    const now = ms / 1000, raw = now - prev;
    if (raw < 0.031) { raf = requestAnimationFrame(tick); return; } // ~30 fps éco batterie
    prev = now;
    maj(Math.min(0.05, Math.max(0, raw)));
    rendre();
    raf = requestAnimationFrame(tick);
  }

  function etat() {
    const marche = section.classList.contains("on") && !document.hidden && !calme;
    if (marche && !actif) { actif = true; prev = performance.now() / 1000; raf = requestAnimationFrame(tick); }
    else if (!marche && actif) { actif = false; cancelAnimationFrame(raf); }
  }

  resize();
  rendre();
  new ResizeObserver(() => { resize(); if (!actif) rendre(); }).observe(section);
  document.addEventListener("visibilitychange", etat);
  // Permet à app.js de suspendre/relancer l'animation lors du changement de vue
  window.taxiAlerteAccueilSync = etat;
  etat();
})();
