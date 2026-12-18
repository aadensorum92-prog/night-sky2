// 2D overlay: constellation lines, boundaries, grids, compass, labels and the search target.
// Drawn at device resolution, so text and lines stay sharp at every zoom.
import { mvec, mT, dot, norm, D2R, R2D, vec } from './astro.js';
import { ridge } from './horizon.js';

const COL = {
  line: 'rgba(120,160,230,0.42)', bound: 'rgba(150,140,210,0.28)', gridAz: 'rgba(110,190,160,0.28)',
  gridEq: 'rgba(110,150,230,0.26)', star: 'rgba(228,232,242,0.86)', desig: 'rgba(200,210,230,0.6)',
  planet: '#ffd27a', moon: '#f1ead8', sun: '#ffc46b', cons: 'rgba(140,172,232,0.78)',
  galaxies: '#d8b6ff', nebulae: '#ff9db0', clusters: '#9fe3c2', compass: '#ff8f6b', compass2: 'rgba(255,190,160,0.75)',
  horizon: 'rgba(255,170,130,0.45)', target: '#7fe0ff',
};

// angle above the landscape silhouette (radians); negative = hidden by the ground
export function aboveGround(e) {
  return Math.asin(Math.max(-1, Math.min(1, e[2]))) - ridge(Math.atan2(e[0], e[1]));
}

export function makeProjector(C) {
  const { k, w, h } = C;
  const cz = v => C.jToCam[6] * v[0] + C.jToCam[7] * v[1] + C.jToCam[8] * v[2];
  const P = {
    j(v) { // J2000 vector -> screen point (css px), or null when far behind
      const c = mvec(C.jToCam, v);
      if (c[2] > 0.92) return null;
      const d = 1 - c[2];
      const e = mvec(C.jToEnu, v);
      return [w / 2 + 2 * c[0] / d * k, h / 2 - 2 * c[1] / d * k, c[2], aboveGround(e)];
    },
    e(v) { // ENU vector -> screen
      const c = mvec(C.R, v);
      if (c[2] > 0.92) return null;
      const d = 1 - c[2];
      return [w / 2 + 2 * c[0] / d * k, h / 2 - 2 * c[1] / d * k, c[2], aboveGround(v)];
    },
    cz,
    on(p, m = 0) { return p && p[0] > -m && p[0] < w + m && p[1] > -m && p[1] < h + m; },
  };
  return P;
}

function slerpPts(a, b, step) {
  const ang = Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
  const n = Math.max(1, Math.ceil(ang / step));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    if (ang < 1e-9) { out.push(a); continue; }
    const s = Math.sin(ang), f0 = Math.sin((1 - t) * ang) / s, f1 = Math.sin(t * ang) / s;
    out.push([a[0] * f0 + b[0] * f1, a[1] * f0 + b[1] * f1, a[2] * f0 + b[2] * f1]);
  }
  return out;
}

// stroke a polyline of screen points (null = break); clips at the horizon when asked
function strokeProjected(ctx, pts, C, clip, gap = 0) {
  const { w, h } = C;
  const runs = [];
  let cur = [], prev = null;
  const flush = () => { if (cur.length > 1) runs.push(cur); cur = []; };
  for (const p of pts) {
    if (!p) { flush(); prev = null; continue; }
    if (clip) {
      const pin = p[3] >= 0;
      if (prev && pin !== (prev[3] >= 0)) {
        const t = prev[3] / (prev[3] - p[3]);
        const x = [prev[0] + (p[0] - prev[0]) * t, prev[1] + (p[1] - prev[1]) * t, p[2], 0];
        if (pin) cur = [x]; else { cur.push(x); flush(); }
      }
      prev = p;
      if (pin) cur.push(p);
      continue;
    }
    cur.push(p); prev = p;
  }
  flush();
  for (let run of runs) {
    if (gap) run = trim(run, gap);
    if (!run) continue;
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    for (const p of run) { minx = Math.min(minx, p[0]); maxx = Math.max(maxx, p[0]); miny = Math.min(miny, p[1]); maxy = Math.max(maxy, p[1]); }
    if (maxx < 0 || minx > w || maxy < 0 || miny > h) continue;
    ctx.moveTo(run[0][0], run[0][1]);
    for (let i = 1; i < run.length; i++) ctx.lineTo(run[i][0], run[i][1]);
  }
}
function trim(run, gap) {
  const len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  let total = 0;
  for (let i = 1; i < run.length; i++) total += len(run[i - 1], run[i]);
  if (total < gap * 2.6) return null;
  const cut = (r) => {
    let g = gap;
    while (r.length > 1) {
      const l = len(r[0], r[1]);
      if (l > g) { const t = g / l; r[0] = [r[0][0] + (r[1][0] - r[0][0]) * t, r[0][1] + (r[1][1] - r[0][1]) * t, r[0][2], r[0][3]]; return r; }
      g -= l; r.shift();
    }
    return r;
  };
  run = cut(run.slice());
  run.reverse(); run = cut(run); run.reverse();
  return run;
}

class Labeler {
  constructor(ctx, w, h, scale) { this.ctx = ctx; this.rects = []; this.w = w; this.h = h; this.s = scale; this.cache = new Map(); }
  width(text, font) {
    const key = font + '|' + text;
    let v = this.cache.get(key);
    if (v === undefined) { this.ctx.font = font; v = this.ctx.measureText(text).width; this.cache.set(key, v); }
    return v;
  }
  block(x, y, r) { this.rects.push([x - r, y - r, x + r, y + r]); }
  place(text, x, y, o) {
    const size = o.size * this.s, font = `${o.weight || 500} ${size}px Jost, system-ui, sans-serif`;
    const tw = this.width(text, font);
    const tries = o.center ? [[-tw / 2, -size / 2]] : [[o.dx, -size * 0.5 + (o.dy || 0)], [-tw - o.dx, -size * 0.5], [-tw / 2, -size - o.dx * 0.6], [-tw / 2, o.dx * 0.6]];
    for (const [ox, oy] of tries) {
      const x0 = x + ox - 2, y0 = y + oy - 2, x1 = x + ox + tw + 2, y1 = y + oy + size + 2;
      if (x1 < 0 || y1 < 0 || x0 > this.w || y0 > this.h) return false;
      let hit = false;
      for (const r of this.rects) if (x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1]) { hit = true; break; }
      if (hit) continue;
      this.rects.push([x0, y0, x1, y1]);
      const c = this.ctx;
      c.font = font; c.textBaseline = 'top';
      c.lineWidth = 3; c.strokeStyle = 'rgba(2,4,10,0.75)'; c.lineJoin = 'round';
      c.strokeText(text, x + ox, y + oy);
      c.fillStyle = o.color; c.fillText(text, x + ox, y + oy);
      return true;
    }
    return false;
  }
}

export function drawOverlay(C) {
  const { ctx, w, h, dpr, S, D, sky } = C;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const P = makeProjector(C);
  C.P = P;
  const fov = C.fovDeg, clip = S.ground && !S.camera;
  const L = new Labeler(ctx, w, h, S.labelSize);
  ctx.lineCap = 'round';

  // grids
  if (S.gridAltAz) {
    ctx.beginPath(); ctx.strokeStyle = COL.gridAz; ctx.lineWidth = 0.8;
    const st = gridStep(fov);
    for (let a = -90 + st; a < 90; a += st) {
      if (clip && a < 0) continue;
      const pts = [];
      for (let z = 0; z <= 360; z += Math.min(st / 2, 2)) pts.push(P.e(enu(a, z)));
      strokeProjected(ctx, pts, C, false);
    }
    for (let z = 0; z < 360; z += st * (fov > 60 ? 1.5 : 1)) {
      const pts = [];
      for (let a = clip ? 0 : -90; a <= 90 - st * 0.5; a += Math.min(st / 2, 2)) pts.push(P.e(enu(a, z)));
      strokeProjected(ctx, pts, C, false);
    }
    ctx.stroke();
  }
  if (S.gridEq) {
    ctx.beginPath(); ctx.strokeStyle = COL.gridEq; ctx.lineWidth = 0.8;
    const st = gridStep(fov), Pi = mT(sky.P);
    const toJ = (ra, de) => mvec(Pi, vec(ra, de));
    for (let de = -90 + st; de < 90; de += st) {
      const pts = [];
      for (let ra = 0; ra <= 360; ra += Math.min(st / 2, 2)) pts.push(P.j(toJ(ra, de)));
      strokeProjected(ctx, pts, C, clip);
    }
    for (let ra = 0; ra < 360; ra += st * (fov > 60 ? 1 : 1)) {
      const pts = [];
      for (let de = -90 + st; de <= 90 - st; de += Math.min(st / 2, 2)) pts.push(P.j(toJ(ra, de)));
      strokeProjected(ctx, pts, C, clip);
    }
    ctx.stroke();
    // celestial equator a little brighter
    ctx.beginPath(); ctx.strokeStyle = 'rgba(130,170,250,0.45)';
    const pts = []; for (let ra = 0; ra <= 360; ra += 2) pts.push(P.j(toJ(ra, 0)));
    strokeProjected(ctx, pts, C, clip); ctx.stroke();
  }

  // constellation boundaries
  if (S.bounds && D.bounds) {
    ctx.beginPath(); ctx.strokeStyle = COL.bound; ctx.lineWidth = 0.8; ctx.setLineDash([3, 4]);
    for (const line of D.bounds) {
      const pts = [];
      for (let i = 0; i < line.length - 1; i++) {
        const sub = slerpPts(line[i], line[i + 1], 2 * D2R);
        for (let j = i ? 1 : 0; j < sub.length; j++) pts.push(P.j(sub[j]));
      }
      strokeProjected(ctx, pts, C, clip);
    }
    ctx.stroke(); ctx.setLineDash([]);
  }

  // constellation lines
  if (S.lines && D.cons) {
    ctx.beginPath(); ctx.strokeStyle = COL.line; ctx.lineWidth = fov < 20 ? 1.2 : 1;
    const gap = Math.max(3.5, Math.min(9, 600 / fov * 0.06 + 3));
    for (const c of D.cons) for (const seg of c.segs) for (let i = 0; i < seg.length - 1; i++) {
      const pts = slerpPts(seg[i], seg[i + 1], 1.5 * D2R).map(v => P.j(v));
      strokeProjected(ctx, pts, C, clip, gap);
    }
    ctx.stroke();
  }

  // horizon line and compass
  if (S.compass) {
    if (!clip) {
      ctx.beginPath(); ctx.strokeStyle = COL.horizon; ctx.lineWidth = 1;
      const pts = []; for (let z = 0; z <= 360; z += 1) pts.push(P.e(enu(0, z)));
      strokeProjected(ctx, pts, C, false); ctx.stroke();
    }
    const dirs = [['N', 0], ['NE', 45], ['E', 90], ['SE', 135], ['S', 180], ['SW', 225], ['W', 270], ['NW', 315]];
    for (const [t, z] of dirs) {
      const p = P.e(enu(1.2 + (clip ? ridge(z * D2R) * R2D : 0), z));
      if (!P.on(p, 0)) continue;
      const big = t.length === 1;
      L.place(t, p[0], p[1] - 10, { size: big ? 18 : 13, weight: big ? 600 : 500, color: big ? COL.compass : COL.compass2, center: true });
    }
    const zen = P.e([0, 0, 1]);
    if (P.on(zen)) L.place('Zenith', zen[0], zen[1], { size: 11, color: 'rgba(255,200,170,0.6)', center: true });
  }

  // label reservations: bright bodies first
  const labelBodies = [];
  for (const b of sky.bodies) {
    if (!S.planets) break;
    const p = P.j(b.dir);
    if (!P.on(p, 30) || (clip && p[3] < -b.radius)) continue;
    const rpx = Math.max(b.radius * C.k * 2 / (1 - p[2]), 2);
    L.block(p[0], p[1], Math.min(rpx, 60) + 2);
    labelBodies.push([b, p, rpx]);
  }
  if (S.nPlanets) for (const [b, p, rpx] of labelBodies) {
    if (b.id === 'sun' && !S.showSun) continue;
    const col = b.id === 'moon' ? COL.moon : b.id === 'sun' ? COL.sun : COL.planet;
    L.place(b.name, p[0], p[1], { size: 14, weight: 600, color: col, dx: Math.min(rpx, 400) + 6 });
  }

  // stars
  const starMag = 2.5 + 2.7 * Math.log10(60 / fov);
  if (S.nStars && D.stars) {
    const st = D.stars;
    for (const i of st.named) {
      const m = st.mag[i];
      if (m > starMag + 0.4) continue;
      const v = [st.pos[i * 3], st.pos[i * 3 + 1], st.pos[i * 3 + 2]];
      const p = P.j(v);
      if (!P.on(p, 10) || (clip && p[3] < 0)) continue;
      const meta = st.meta.get(i);
      L.place(meta.name, p[0], p[1], { size: 12.5, color: COL.star, dx: 5 + Math.max(0, 2.2 - m) * 1.3 });
    }
    if (fov < 30) for (const i of st.desig) {
      const m = st.mag[i];
      if (m > starMag - 0.3) continue;
      const v = [st.pos[i * 3], st.pos[i * 3 + 1], st.pos[i * 3 + 2]];
      const p = P.j(v);
      if (!P.on(p, 10) || (clip && p[3] < 0)) continue;
      L.place(st.meta.get(i).desig, p[0], p[1], { size: 11, color: COL.desig, dx: 5 });
    }
  }

  // deep-sky labels
  if (D.dso) {
    const dsoMag = 5.8 + 3.2 * Math.log10(60 / fov);
    for (const o of D.dso) {
      if (!S['n' + o.group[0].toUpperCase() + o.group.slice(1)]) continue;
      const m = o.mag == null ? 9 : o.mag;
      if (m > dsoMag && !(o.name && m < dsoMag + 1)) continue;
      if (!o.name && !/^M\d/.test(o.id) && fov > 25) continue;
      const p = P.j(o.v);
      if (!P.on(p, 10) || (clip && p[3] < 0)) continue;
      const rpx = o.ar * C.k;
      L.place(o.label, p[0], p[1], { size: 11.5, color: COL[o.group], dx: Math.max(5, Math.min(rpx * 0.7, 80)) });
    }
  }

  // constellation names
  if (S.nCons && D.cons) {
    for (const c of D.cons) {
      if (c.rank === 3 && fov > 75) continue;
      if (c.rank === 2 && fov > 110) continue;
      const p = P.j(c.v);
      if (!P.on(p, 0) || (clip && p[3] < 0)) continue;
      L.place(c.name, p[0], p[1], { size: fov < 40 ? 15 : 13, weight: 500, color: COL.cons, center: true });
    }
  }

  // search target
  if (C.target) drawTarget(C, P);

  // reticle
  if (C.reticle) {
    ctx.strokeStyle = 'rgba(200,225,255,0.45)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(w / 2, h / 2, 16, 0, Math.PI * 2);
    for (const [a, b] of [[-26, -20], [20, 26]]) { ctx.moveTo(w / 2 + a, h / 2); ctx.lineTo(w / 2 + b, h / 2); ctx.moveTo(w / 2, h / 2 + a); ctx.lineTo(w / 2, h / 2 + b); }
    ctx.stroke();
  }
}

function drawTarget(C, P) {
  const { ctx, w, h } = C, t = C.target;
  const v = t.dir();
  const p = P.j(v);
  const m = 40;
  ctx.lineWidth = 1.5; ctx.strokeStyle = COL.target; ctx.fillStyle = COL.target;
  if (p && p[0] > m && p[0] < w - m && p[1] > m + 30 && p[1] < h - m - 30 && p[2] < 0.3) {
    const r = Math.max(14, Math.min(t.rpx ? t.rpx(C) + 8 : 14, 200));
    ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, Math.PI * 2); ctx.stroke();
    return;
  }
  // off screen: arrow at the edge pointing the shortest way round
  const c = mvec(C.jToCam, v);
  let ang = Math.atan2(-c[1], c[0]);
  if (Math.hypot(c[0], c[1]) < 1e-6) ang = Math.PI / 2;
  const cx = w / 2, cy = h / 2, rx = w / 2 - 46, ry = h / 2 - 90;
  const s = Math.min(Math.abs(rx / Math.cos(ang) || 1e9), Math.abs(ry / Math.sin(ang) || 1e9));
  const x = cx + Math.cos(ang) * s, y = cy + Math.sin(ang) * s;
  ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
  ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(-8, -11); ctx.lineTo(-3, 0); ctx.lineTo(-8, 11); ctx.closePath(); ctx.fill();
  ctx.restore();
  const sep = Math.acos(Math.max(-1, Math.min(1, -c[2]))) * R2D;
  ctx.font = '600 13px Jost, system-ui, sans-serif'; ctx.textBaseline = 'middle';
  const txt = `${t.name} ${Math.round(sep)}°`, tw = ctx.measureText(txt).width;
  const tx = Math.max(8, Math.min(w - tw - 8, x - Math.cos(ang) * 34 - tw / 2)), ty = y - Math.sin(ang) * 30;
  ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(2,4,10,0.8)'; ctx.strokeText(txt, tx, ty);
  ctx.fillText(txt, tx, ty);
}

function gridStep(fov) {
  for (const s of [30, 15, 10, 5, 2, 1, 0.5, 0.25]) if (fov / s >= 3.5) return s;
  return 0.1;
}
function enu(altDeg, azDeg) {
  const a = altDeg * D2R, z = azDeg * D2R;
  return [Math.cos(a) * Math.sin(z), Math.cos(a) * Math.cos(z), Math.sin(a)];
}
export { enu };
