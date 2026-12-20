(() => {
"use strict";
const $ = id => document.getElementById(id);
const root = $("heroScene"), cv = $("scene");
if (!root || !cv) return;
const ctx = cv.getContext("2d", {alpha: false});
if (!ctx) return;
const calme = matchMedia("(prefers-reduced-motion: reduce)").matches;

const N = 10, R = .34, M = .05, K = .54, ZS = .92, LX = -.5, LY = -.85, TAU = Math.PI * 2;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const LIEUX = ["Bastos", "Mvan", "Mokolo", "Essos", "Melen", "Biyem-Assi", "Mendong", "Nlongkak", "Omnisport", "Ekounou", "Nsimeyong", "Santa Barbara"];
const PLAQUES = ["LT 124 BF", "CE 408 AD", "LT 731 KM", "CE 215 YB", "LT 962 DR"];
const EVENTS = ["1 proche te suit", "Itinéraire respecté", "Position partagée en direct", "SOS prêt : maintiens 2 s"];
const MUR = [58, 88, 98], TOIT = [98, 132, 142], VITRE = [22, 36, 42];
const PAL = [[236, 232, 220], [92, 112, 120], [176, 66, 56], [222, 178, 70], [222, 178, 70], [70, 96, 108], [160, 168, 166], [222, 178, 70]];
const rgb = (c, k = 1, a = 1) => `rgba(${c[0] * k | 0},${c[1] * k | 0},${c[2] * k | 0},${a})`;
const mul = (c, k) => [c[0] * k, c[1] * k, c[2] * k];

// ---------- monde (graine fixe : la même ville à chaque visite) ----------
let seed = 20261220;
const rnd = () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const edifices = [], arbres = [], parcs = [];
for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
  const x0 = i + R / 2 + M, x1 = i + 1 - R / 2 - M, y0 = j + R / 2 + M, y1 = j + 1 - R / 2 - M;
  const centre = Math.max(0, 1 - Math.hypot(i + .5 - N / 2, j + .5 - N / 2) / (N * .62));
  if (rnd() < .09) {
    parcs.push([x0, y0, x1, y1]);
    for (let k = 0; k < 4; k++) arbres.push({kind: 2, x: x0 + .1 + rnd() * (x1 - x0 - .2), y: y0 + .1 + rnd() * (y1 - y0 - .2), s: .8 + rnd() * .5, d: 0});
    continue;
  }
  const mk = (a0, a1, b0, b1) => {
    const h = .2 + rnd() * .5 + centre * rnd() * 1.4, fl = Math.max(2, Math.round(h / .1)), tone = .85 + rnd() * .3, lit = [[], []];
    for (let f = 0; f < fl; f++) { lit[0].push(rnd() < .32); lit[1].push(rnd() < .32); }
    edifices.push({kind: 0, x: (a0 + a1) / 2, y: (b0 + b1) / 2, l: a1 - a0, w: b1 - b0, h, side: mul(MUR, tone), top: mul(TOIT, tone), win: {fl, lit, ph: rnd() * 6.28}, d: 0});
  };
  if (rnd() < .5) {
    if (rnd() < .5) { const m = (x0 + x1) / 2; mk(x0, m - .02, y0, y1); mk(m + .02, x1, y0, y1); }
    else { const m = (y0 + y1) / 2; mk(x0, x1, y0, m - .02); mk(x0, x1, m + .02, y1); }
  } else mk(x0, x1, y0, y1);
}

// ---------- caméra / projection ----------
const estMobile = window.innerWidth < 600;
let W = 0, H = 0, DPR = 1, S0 = 100, S = 100, CX = 0, CY = 0, cs = 1, sn = 0, camX = 5, camY = 5, PX = 0, PY = 0, bg = null, qualite = estMobile ? 1.25 : 1.75;
let yaw = 0, yawT = 0, sim = 0, visible = true, actif = false, raf = 0, prev = 0, ema = .016, lent = 0, derHud = -9, derEvt = 0, iEvt = 0;
function P(x, y, z) { const dx = x - camX, dy = y - camY; PX = CX + (dx * cs - dy * sn) * S; PY = CY + (dx * sn + dy * cs) * S * K - (z || 0) * S * ZS; }

function resize() {
  const r = root.getBoundingClientRect();
  if (!r.width || !r.height) return;
  DPR = Math.min(window.devicePixelRatio || 1, qualite);
  W = r.width; H = r.height;
  cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
  S0 = Math.min(W / 5.4, H / 2.4); CX = W / 2; CY = H * .6;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "rgb(18,32,38)"); bg.addColorStop(1, "rgb(27,45,53)");
}

// ---------- voitures ----------
const cars = [];
let taxi = null, lieuActuel = "";
const nCars = window.innerWidth < 520 ? 10 : 16;

function poser(c) {
  const di = c.bi - c.ai, dj = c.bj - c.aj;
  c.ox = -dj * R * .2; c.oy = di * R * .2; c.ang = Math.atan2(dj, di);
  c.x = c.ai + di * c.t + c.ox; c.y = c.aj + dj * c.t + c.oy;
}
function base(col) {
  return {kind: 1, ai: 0, aj: 0, bi: 0, bj: 0, t: 0, v: 0, vmax: .35 + Math.random() * .35, ang: 0, ox: 0, oy: 0, x: 0, y: 0, d: 0,
    side: col, top: mul(col, 1.18), jaune: col === PAL[3], dwell: 0, arrive: false, path: null, pi: 0};
}
function creerVoiture() {
  const c = base(PAL[Math.floor(Math.random() * PAL.length)]);
  const d = DIRS[Math.floor(Math.random() * 4)];
  c.ai = 1 + Math.floor(Math.random() * (N - 1)); c.aj = 1 + Math.floor(Math.random() * (N - 1));
  c.bi = c.ai + d[0]; c.bj = c.aj + d[1]; c.t = Math.random(); c.v = c.vmax;
  poser(c); return c;
}
function nouveauTrajet() {
  const i0 = taxi.bi, j0 = taxi.bj;
  let di, dj, essais = 0;
  do { di = 3 + Math.floor(Math.random() * (N - 5)); dj = 3 + Math.floor(Math.random() * (N - 5)); }
  while (Math.abs(di - i0) + Math.abs(dj - j0) < 4 && ++essais < 30);
  const path = [[i0, j0]]; let ci = i0, cj = j0;
  const h = () => { while (ci !== di) { ci += Math.sign(di - ci); path.push([ci, cj]); } };
  const v = () => { while (cj !== dj) { cj += Math.sign(dj - cj); path.push([ci, cj]); } };
  Math.random() < .5 ? (h(), v()) : (v(), h());
  if (path.length < 2) path.push([i0 + 1, j0]);
  taxi.path = path; taxi.pi = 0; taxi.t = 0; taxi.arrive = false; taxi.dwell = 0;
  taxi.ai = i0; taxi.aj = j0; taxi.bi = path[1][0]; taxi.bj = path[1][1];
  let l; do { l = LIEUX[Math.floor(Math.random() * LIEUX.length)]; } while (l === lieuActuel);
  lieuActuel = l;
  $("hDest").textContent = "→ " + l;
  $("hPlaque").textContent = PLAQUES[Math.floor(Math.random() * PLAQUES.length)];
}
function creerTaxi() {
  taxi = base([238, 178, 48]); taxi.vmax = .5; taxi.v = .3;
  taxi.bi = 4 + Math.floor(Math.random() * 3); taxi.bj = 4 + Math.floor(Math.random() * 3);
  nouveauTrajet(); poser(taxi); cars.push(taxi);
}
function choisir(c) {
  const di = c.bi - c.ai, dj = c.bj - c.aj;
  c.ai = c.bi; c.aj = c.bj;
  const opts = []; let tot = 0;
  for (const d of DIRS) {
    if (d[0] === -di && d[1] === -dj) continue;
    const ni = c.ai + d[0], nj = c.aj + d[1];
    if (ni < 0 || nj < 0 || ni > N || nj > N) continue;
    const w = d[0] === di && d[1] === dj ? 3 : 1;
    opts.push([d, w]); tot += w;
  }
  if (!opts.length) { c.bi = c.ai - di; c.bj = c.aj - dj; return; }
  let r = Math.random() * tot, pick = opts[0][0];
  for (const [d, w] of opts) { r -= w; if (r <= 0) { pick = d; break; } }
  c.bi = c.ai + pick[0]; c.bj = c.aj + pick[1];
}
function majVoiture(c, dt) {
  let vmax = c.vmax;
  if (c === taxi) {
    if (c.dwell && sim >= c.dwell) nouveauTrajet();
    if (!c.dwell && c.pi === c.path.length - 2) vmax = Math.min(vmax, Math.max(.12, (1 - c.t) * 2.2));   // freine avant l'arrivée
  }
  if (c.dwell) vmax = 0;
  for (const o of cars) {   // distance de sécurité
    if (o === c || o.ai !== c.ai || o.aj !== c.aj || o.bi !== c.bi || o.bj !== c.bj) continue;
    const g = o.t - c.t;
    if (g > 0 && g < .3) vmax = g < .17 ? 0 : Math.min(vmax, o.v);
  }
  c.v += (vmax - c.v) * Math.min(1, dt * (vmax < c.v ? 5 : 2.2));
  if (!c.dwell) {
    c.t += c.v * dt;
    if (c.t >= 1) {
      if (c === taxi) {
        c.pi++;
        if (c.pi >= c.path.length - 1) { c.t = 1; c.v = 0; c.dwell = sim + 2.6; c.arrive = true; }
        else { c.t -= 1; c.ai = c.bi; c.aj = c.bj; c.bi = c.path[c.pi + 1][0]; c.bj = c.path[c.pi + 1][1]; }
      } else { c.t -= 1; choisir(c); }
    }
  }
  const di = c.bi - c.ai, dj = c.bj - c.aj, k = Math.min(1, dt * 5);
  c.ox += (-dj * R * .2 - c.ox) * k; c.oy += (di * R * .2 - c.oy) * k;
  let da = Math.atan2(dj, di) - c.ang; da = Math.atan2(Math.sin(da), Math.cos(da));
  c.ang += da * Math.min(1, dt * 7);
  c.x = c.ai + di * c.t + c.ox; c.y = c.aj + dj * c.t + c.oy;
}

// ---------- dessin ----------
const BX = new Float64Array(4), BY = new Float64Array(4), SX = new Float64Array(4), SY = new Float64Array(4);
const CXL = [1, 1, -1, -1], CYL = [-1, 1, 1, -1], NXL = [1, 0, -1, 0], NYL = [0, 1, 0, -1];

function fenetres(win, e, j, hh) {
  const arr = win.lit[e & 1], dx = SX[j] - SX[e];
  if (Math.abs(dx) < 10) return;
  const dy = SY[j] - SY[e];
  ctx.beginPath();
  for (let f = 0; f < win.fl; f++) {
    if (!arr[f]) continue;
    const yy = -(f + .55) / win.fl * hh;
    ctx.moveTo(SX[e] + dx * .14, SY[e] + dy * .14 + yy);
    ctx.lineTo(SX[e] + dx * .86, SY[e] + dy * .86 + yy);
  }
  ctx.stroke();
}

function box(x, y, z0, l, w, h, ang, side, top, win) {
  const ca = Math.cos(ang), sa = Math.sin(ang), hl = l / 2, hw = w / 2;
  for (let i = 0; i < 4; i++) {
    const a = CXL[i] * hl, b = CYL[i] * hw;
    BX[i] = x + a * ca - b * sa; BY[i] = y + a * sa + b * ca;
    P(BX[i], BY[i], z0); SX[i] = PX; SY[i] = PY;
  }
  const hh = h * S * ZS;
  for (let e = 0; e < 4; e++) {
    const nxw = NXL[e] * ca - NYL[e] * sa, nyw = NXL[e] * sa + NYL[e] * ca;
    if (nxw * sn + nyw * cs <= .001) continue;   // face tournée de dos
    const j = (e + 1) & 3, k = .5 + .62 * Math.max(0, nxw * LX + nyw * LY);
    ctx.fillStyle = rgb(side, k);
    ctx.beginPath();
    ctx.moveTo(SX[e], SY[e]); ctx.lineTo(SX[j], SY[j]); ctx.lineTo(SX[j], SY[j] - hh); ctx.lineTo(SX[e], SY[e] - hh);
    ctx.closePath(); ctx.fill();
    if (win) fenetres(win, e, j, hh);
  }
  ctx.fillStyle = rgb(top);
  ctx.beginPath(); ctx.moveTo(SX[0], SY[0] - hh);
  for (let i = 1; i < 4; i++) ctx.lineTo(SX[i], SY[i] - hh);
  ctx.closePath(); ctx.fill();
}

function dessinerEdifice(e) {
  ctx.setLineDash([S * .05, S * .04]); ctx.lineWidth = S * .03;
  ctx.strokeStyle = `rgba(236,190,90,${.42 + .22 * Math.sin(sim * .6 + e.win.ph)})`;
  box(e.x, e.y, 0, e.l, e.w, e.h, 0, e.side, e.top, e.win);
  ctx.setLineDash([]);
}

function dessinerVoiture(c) {
  const ca = Math.cos(c.ang), sa = Math.sin(c.ang), main = c === taxi;
  box(c.x, c.y, .012, main ? .34 : .3, .155, .07, c.ang, c.side, c.top, null);
  box(c.x - ca * .025, c.y - sa * .025, .082, .15, .13, .06, c.ang, VITRE, c.top, null);
  if (c.jaune || main) box(c.x - ca * .02, c.y - sa * .02, .142, .05, .075, .032, c.ang, main ? [255, 214, 110] : [240, 236, 224], main ? [255, 236, 160] : [250, 248, 240], null);
  const front = ca * sn + sa * cs > 0, s = front ? 1 : -1, fx = c.x + ca * .15 * s, fy = c.y + sa * .15 * s;
  ctx.fillStyle = front ? "rgba(255,244,200,.95)" : "rgba(214,60,50,.95)";
  for (const k of [-1, 1]) { P(fx - sa * .05 * k, fy + ca * .05 * k, .05); ctx.beginPath(); ctx.arc(PX, PY, S * .014, 0, TAU); ctx.fill(); }
  if (main) {   // halo lumineux du taxi suivi
    P(c.x, c.y, .17);
    const g = ctx.createRadialGradient(PX, PY, 0, PX, PY, S * .22);
    g.addColorStop(0, "rgba(255,210,100,.55)"); g.addColorStop(1, "rgba(255,210,100,0)");
    ctx.globalCompositeOperation = "lighter"; ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(PX, PY, S * .22, 0, TAU); ctx.fill();
    ctx.globalCompositeOperation = "source-over";
  }
}

function dessinerArbre(a) {
  P(a.x, a.y, 0); const x = PX, y = PY;
  ctx.fillStyle = "rgba(6,14,18,.25)"; ctx.beginPath(); ctx.ellipse(x + S * .03, y, S * .05 * a.s, S * .025 * a.s, 0, 0, TAU); ctx.fill();
  ctx.fillStyle = "rgb(40,84,76)"; ctx.beginPath(); ctx.arc(x, y - S * .1 * a.s, S * .06 * a.s, 0, TAU); ctx.fill();
  ctx.fillStyle = "rgba(120,170,140,.35)"; ctx.beginPath(); ctx.arc(x - S * .015, y - S * .115 * a.s, S * .03 * a.s, 0, TAU); ctx.fill();
}

function quad(x0, y0, x1, y1) {
  P(x0, y0, 0); ctx.moveTo(PX, PY); P(x1, y0, 0); ctx.lineTo(PX, PY);
  P(x1, y1, 0); ctx.lineTo(PX, PY); P(x0, y1, 0); ctx.lineTo(PX, PY); ctx.closePath();
}
const vu = (m) => PX > -S * m && PX < W + S * m && PY > -S * 2 && PY < H + S * 2;
const fila = [], trail = [];

function rendre() {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  const th = Math.PI / 4 + .2 * Math.sin(sim * .07) + yaw;
  cs = Math.cos(th); sn = Math.sin(th); S = S0 * (1 + .03 * Math.sin(sim * .11));

  // trottoirs, parcs, routes
  ctx.fillStyle = "rgb(46,68,76)"; ctx.beginPath();
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) { P(i + .5, j + .5, 0); if (vu(1.3)) quad(i + R / 2, j + R / 2, i + 1 - R / 2, j + 1 - R / 2); }
  ctx.fill();
  ctx.fillStyle = "rgb(33,64,60)"; ctx.beginPath();
  for (const p of parcs) quad(p[0], p[1], p[2], p[3]);
  ctx.fill();
  ctx.fillStyle = "rgb(27,43,50)"; ctx.beginPath();
  for (let i = 0; i <= N; i++) { quad(i - R / 2, -R / 2, i + R / 2, N + R / 2); quad(-R / 2, i - R / 2, N + R / 2, i + R / 2); }
  ctx.fill();
  ctx.setLineDash([S * .1, S * .09]); ctx.lineWidth = S * .014; ctx.strokeStyle = "rgba(243,241,233,.3)"; ctx.beginPath();
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
    if (i < N) { P(i + .5, j, 0); if (vu(1.3)) { P(i + R * .6, j, 0); ctx.moveTo(PX, PY); P(i + 1 - R * .6, j, 0); ctx.lineTo(PX, PY); } }
    if (j < N) { P(i, j + .5, 0); if (vu(1.3)) { P(i, j + R * .6, 0); ctx.moveTo(PX, PY); P(i, j + 1 - R * .6, 0); ctx.lineTo(PX, PY); } }
  }
  ctx.stroke(); ctx.setLineDash([]);

  // objets visibles, triés par profondeur
  fila.length = 0;
  for (const list of [edifices, arbres, cars]) for (const o of list) {
    P(o.x, o.y, 0);
    if (!vu(1.2)) continue;
    o.d = (o.x - camX) * sn + (o.y - camY) * cs; fila.push(o);
  }
  fila.sort((a, b) => a.d - b.d);

  // ombres des immeubles (un seul remplissage : pas de surépaisseur)
  ctx.fillStyle = "rgba(5,12,16,.3)"; ctx.beginPath();
  for (const o of fila) if (o.kind === 0) { const dx = o.h * .32, dy = o.h * .22; quad(o.x - o.l / 2 + dx, o.y - o.w / 2 + dy, o.x + o.l / 2 + dx, o.y + o.w / 2 + dy); }
  ctx.fill();

  // traînée du taxi
  const n = trail.length;
  if (n > 2) {
    ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.lineWidth = S * .05;
    const seg = 4, per = Math.ceil(n / seg);
    for (let s = 0; s < seg; s++) {
      const a = s * per, b = Math.min(n - 1, (s + 1) * per);
      if (b - a < 1) continue;
      ctx.strokeStyle = `rgba(213,166,66,${.1 + .5 * (s + 1) / seg})`; ctx.beginPath();
      P(trail[a][0], trail[a][1], 0); ctx.moveTo(PX, PY);
      for (let k = a + 1; k <= b; k++) { P(trail[k][0], trail[k][1], 0); ctx.lineTo(PX, PY); }
      ctx.stroke();
    }
  }

  // itinéraire restant (pointillés animés) + ondes de destination
  const path = taxi.path, fin = path[path.length - 1];
  if (!taxi.arrive) {
    ctx.beginPath(); P(taxi.x, taxi.y, 0); ctx.moveTo(PX, PY);
    for (let k = taxi.pi + 1; k < path.length; k++) { P(path[k][0], path[k][1], 0); ctx.lineTo(PX, PY); }
    ctx.lineWidth = S * .09; ctx.strokeStyle = "rgba(213,166,66,.14)"; ctx.stroke();
    ctx.setLineDash([S * .09, S * .07]); ctx.lineDashOffset = -sim * S * .5;
    ctx.lineWidth = S * .035; ctx.strokeStyle = "rgba(236,192,84,.95)"; ctx.stroke();
    ctx.setLineDash([]);
  }
  P(fin[0], fin[1], 0);
  for (let k = 0; k < 3; k++) {
    const ph = (sim * .6 + k / 3) % 1, rr = (.1 + .38 * ph) * S;
    ctx.strokeStyle = `rgba(236,192,84,${(1 - ph) * .65})`; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(PX, PY, rr, rr * K, 0, 0, TAU); ctx.stroke();
  }
  { // faisceau des phares
    const dx = Math.cos(taxi.ang), dy = Math.sin(taxi.ang), px = -dy, py = dx, f0 = .17, f1 = 1, w0 = .07, w1 = .3;
    P(taxi.x + dx * f0, taxi.y + dy * f0, 0); const ax = PX, ay = PY;
    P(taxi.x + dx * f1, taxi.y + dy * f1, 0);
    const g = ctx.createLinearGradient(ax, ay, PX, PY);
    g.addColorStop(0, "rgba(255,236,170,.32)"); g.addColorStop(1, "rgba(255,236,170,0)");
    ctx.fillStyle = g; ctx.beginPath();
    P(taxi.x + dx * f0 + px * w0, taxi.y + dy * f0 + py * w0, 0); ctx.moveTo(PX, PY);
    P(taxi.x + dx * f1 + px * w1, taxi.y + dy * f1 + py * w1, 0); ctx.lineTo(PX, PY);
    P(taxi.x + dx * f1 - px * w1, taxi.y + dy * f1 - py * w1, 0); ctx.lineTo(PX, PY);
    P(taxi.x + dx * f0 - px * w0, taxi.y + dy * f0 - py * w0, 0); ctx.lineTo(PX, PY);
    ctx.closePath(); ctx.fill();
  }
  P(taxi.x, taxi.y, 0);   // anneau sous le taxi
  { const ph = sim * .9 % 1, rr = (.18 + .16 * ph) * S; ctx.strokeStyle = `rgba(236,192,84,${(1 - ph) * .7})`; ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(PX, PY, rr, rr * K, 0, 0, TAU); ctx.stroke(); }

  for (const o of fila) o.kind === 0 ? dessinerEdifice(o) : o.kind === 1 ? dessinerVoiture(o) : dessinerArbre(o);

  // épingle de destination
  P(fin[0], fin[1], 0);
  const bob = Math.sin(sim * 3) * 3, r = S * .075, x = PX, y = PY - S * .03 - bob;
  ctx.fillStyle = "rgba(5,12,16,.35)"; ctx.beginPath(); ctx.ellipse(PX, PY, r * .8, r * .35, 0, 0, TAU); ctx.fill();
  ctx.fillStyle = "#D5A642"; ctx.beginPath(); ctx.moveTo(x, y);
  ctx.bezierCurveTo(x - r * 1.4, y - r * 1.2, x - r * 1.2, y - r * 3.3, x, y - r * 3.3);
  ctx.bezierCurveTo(x + r * 1.2, y - r * 3.3, x + r * 1.4, y - r * 1.2, x, y); ctx.fill();
  ctx.fillStyle = "#1D3038"; ctx.beginPath(); ctx.arc(x, y - r * 2.1, r * .55, 0, TAU); ctx.fill();
}

// ---------- boucle ----------
function maj(dt) {
  sim += dt;
  yaw += (yawT - yaw) * Math.min(1, dt * 3);
  for (const c of cars) majVoiture(c, dt);
  const k = Math.min(1, dt * 1.6);
  camX += (taxi.x - camX) * k; camY += (taxi.y - camY) * k;
  const l = trail[trail.length - 1];
  if (!l || Math.hypot(taxi.x - l[0], taxi.y - l[1]) > .06) { trail.push([taxi.x, taxi.y]); if (trail.length > 70) trail.shift(); }
  if (taxi.arrive && trail.length) trail.splice(0, 1);   // la traînée s'efface à l'arrivée
}

function hud() {
  const total = taxi.path.length - 1, prog = taxi.arrive ? 1 : Math.min(1, (taxi.pi + taxi.t) / total);
  $("hBar").style.width = (prog * 100).toFixed(0) + "%";
  $("hEta").textContent = taxi.arrive ? "Arrivé à destination" : `Arrivée dans ${Math.max(1, Math.ceil(total * (1 - prog) * .7))} min`;
  const s = Math.floor(sim) % 6;
  $("hSig").textContent = taxi.arrive ? "Position effacée" : s < 2 ? "Position envoyée à l’instant" : `Position envoyée il y a ${s} s`;
}

function tick(ms) {
  if (!actif) return;
  const now = ms / 1000, raw = now - prev;
  if (estMobile && raw < .031) { raf = requestAnimationFrame(tick); return; }   // ~30 fps sur mobile pour préserver la batterie
  prev = now;
  const dt = Math.min(.05, Math.max(0, raw));
  ema += (raw - ema) * .05;
  if (ema > (estMobile ? .05 : .028) && DPR > 1 && ++lent > 90) { qualite = 1; lent = 0; resize(); }   // téléphone modeste : on baisse la résolution
  maj(dt); rendre();
  if (sim - derHud > .5) { derHud = sim; hud(); }
  if (sim - derEvt > 4.5) {
    derEvt = sim; iEvt = (iEvt + 1) % EVENTS.length;
    const e = $("hEvent");
    if (e && e.offsetParent !== null) { e.textContent = EVENTS[iEvt]; e.style.animation = "none"; void e.offsetWidth; e.style.animation = ""; }
  }
  raf = requestAnimationFrame(tick);
}
function etat() {
  const marche = visible && !document.hidden && !calme;
  if (marche && !actif) { actif = true; prev = performance.now() / 1000; raf = requestAnimationFrame(tick); }
  else if (!marche && actif) { actif = false; cancelAnimationFrame(raf); }
}

// ---------- démarrage ----------
resize();
for (let i = 0; i < nCars; i++) cars.push(creerVoiture());
creerTaxi();
camX = taxi.x; camY = taxi.y;
for (let k = 0; k < (calme ? 160 : 30); k++) maj(.05);
rendre(); hud();
new ResizeObserver(() => { resize(); if (!actif) { rendre(); } }).observe(root);
if (!calme) {
  new IntersectionObserver(es => { visible = es[0].isIntersecting; etat(); }).observe(root);
  document.addEventListener("visibilitychange", etat);
  root.addEventListener("pointermove", e => { const r = root.getBoundingClientRect(); yawT = ((e.clientX - r.left) / r.width - .5) * .35; });
  root.addEventListener("pointerleave", () => { yawT = 0; });
  etat();
}
})();