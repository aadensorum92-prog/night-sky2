// Night Sky — app shell: state, input, sensors, UI, render loop.
import { computeSky, mmul, mvec, mT, dot, cross, norm, vec, toRaDec, altAz, D2R, R2D, EQ2GAL, moonPhaseName } from './astro.js';
import { Renderer } from './render.js';
import { drawOverlay, aboveGround } from './overlay.js';
import { fetchText, loadImage, parseStars, newCatalog, prepConstellations, prepBounds, prepDso } from './data.js';
import { declination } from './wmm.js';
import { guessLocation } from './tz.js';

const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem('nightsky.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('nightsky.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const DEFAULTS = {
  nPlanets: true, nStars: true, nCons: true, nGalaxies: true, nNebulae: true, nClusters: true,
  planets: true, lines: true, bounds: false, milkyway: true, dso: true, ground: true, compass: true,
  gridAltAz: false, gridEq: false, extinction: true, faint: true, camera: false, red: false, showSun: true,
  bright: 1, starSize: 1, mw: 1, labelSize: 1, compassOffset: 0, camFov: 50,
};
const S = Object.assign({}, DEFAULTS, store.get('settings', {}));
S.camera = false; // the camera always starts off; it needs a fresh permission
const saveSettings = () => store.set('settings', S);

const st = {
  mode: 'drag', az: 180 * D2R, alt: 35 * D2R, fov: 75 * D2R,
  vel: [0, 0], anim: null, dirty: true, lastDraw: 0,
  loc: store.get('loc', null), timeOffset: 0, uiVisible: true, target: null, infoObj: null,
  follow: { raw: null, smooth: null, events: 0, absolute: false, iosDelta: null, lastEvent: 0, warned: false },
  w: 0, h: 0, dpr: 1, sky: null, view: null,
};
if (!st.loc) st.loc = { ...guessLocation(), src: 'tz' };

const D = { stars: newCatalog(), cons: null, bounds: null, dso: null };
let R; // renderer
const inFrame = (() => { try { return window.self !== window.top; } catch { return true; } })();
// false only when the page's permissions policy says the feature is blocked (e.g. in a sandboxed preview)
const policyAllows = f => { try { const p = document.permissionsPolicy || document.featurePolicy; return !p || p.allowsFeature(f); } catch { return true; } };

// ---------------- helpers ----------------
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const fmtDeg = (d, p = 0) => d.toFixed(p) + '°';
const CARD = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const cardinal = az => CARD[Math.round(az / 22.5) % 16];
function fmtRa(ra) { const h = ra / 15, H = Math.floor(h), m = (h - H) * 60, M = Math.floor(m), s = Math.round((m - M) * 60); return `${H}h ${String(M).padStart(2, '0')}m ${String(s % 60).padStart(2, '0')}s`; }
function fmtDec(d) { const s = d < 0 ? '−' : '+', a = Math.abs(d), D0 = Math.floor(a), m = Math.round((a - D0) * 60); return `${s}${D0}° ${String(m % 60).padStart(2, '0')}′`; }
const fmtTime = d => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const now = () => new Date(Date.now() + st.timeOffset);
let toastT;
function toast(msg, ms = 4200) {
  const t = $('toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms);
}
const mark = () => { st.dirty = true; };

// ---------------- view ----------------
function dragMatrix(az, alt) {
  const f = [Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt)];
  const r = [Math.cos(az), -Math.sin(az), 0];
  const u = cross(r, f);
  return [...r, ...u, -f[0], -f[1], -f[2]]; // rows: right, up, back (ENU -> camera)
}
function viewAzAlt(Rv) { // forward direction of a view matrix
  const f = [-Rv[6], -Rv[7], -Rv[8]];
  return [Math.atan2(f[0], f[1]), Math.asin(clamp(f[2], -1, 1))];
}
const kScale = () => (Math.min(st.w, st.h) / 2) / (2 * Math.tan(st.fov / 4));

// ---------------- device orientation ----------------
function rotFromEuler(a, b, g) { // W3C: device -> earth (ENU)
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
  return [
    ca * cg - sa * sb * sg, -cb * sa, ca * sg + cg * sa * sb,
    cg * sa + ca * sb * sg, ca * cb, sa * sg - ca * cg * sb,
    -cb * sg, sb, cb * cg];
}
function onOrient(e, absEvent) {
  if (e.alpha == null && e.beta == null) return;
  const f = st.follow;
  const absolute = absEvent || e.absolute === true;
  if (f.absolute && !absolute) return; // prefer the absolute stream once we have it
  f.absolute = absolute;
  let alpha = e.alpha || 0;
  const h = e.webkitCompassHeading;
  if (!absolute && typeof h === 'number' && h >= 0) {
    // iOS: alpha is relative to an arbitrary start; tie it to the compass while the phone is upright-ish
    if (Math.abs(e.gamma || 0) < 25) {
      const d = ((alpha - (360 - h)) % 360 + 540) % 360 - 180;
      if (f.iosDelta == null) f.iosDelta = d;
      else f.iosDelta += ((d - f.iosDelta + 540) % 360 - 180) * 0.04;
    }
    if (f.iosDelta != null) alpha -= f.iosDelta;
  } else if (!absolute && !f.warned && f.events > 30) {
    f.warned = true; toast('This browser gives no compass heading, so the direction may be off. Use the heading correction in Layers.');
  }
  const decl = st.decl || 0;
  alpha = alpha - decl - S.compassOffset;
  f.raw = rotFromEuler(alpha * D2R, (e.beta || 0) * D2R, (e.gamma || 0) * D2R);
  f.events++; f.lastEvent = performance.now();
}
let orientBound = false;
function bindOrientation() {
  if (orientBound) return;
  orientBound = true;
  if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', e => onOrient(e, true));
  window.addEventListener('deviceorientation', e => onOrient(e, false));
}
async function enableFollow(fromGesture) {
  try {
    if (fromGesture && typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r === 'denied') throw new Error('denied');
    }
  } catch {
    setMode('drag');
    toast('Motion access was not allowed, so the sky follows your finger instead.');
    return;
  }
  bindOrientation();
  setMode('follow');
  const start = st.follow.events;
  setTimeout(() => {
    if (st.mode === 'follow' && st.follow.events === start) {
      setMode('drag');
      toast(inFrame
        ? 'This preview can’t read your phone’s motion sensors. Drag to explore here, or open the installed app to point at the sky.'
        : 'No motion sensor data arrived, so the sky follows your finger instead.', 7000);
    }
  }, 1600);
}
function screenAngle() {
  const a = (screen.orientation && typeof screen.orientation.angle === 'number') ? screen.orientation.angle : (window.orientation || 0);
  return a * D2R;
}
function followMatrix(dt) {
  const f = st.follow;
  if (!f.raw) return null;
  const o = screenAngle(), M = f.raw;
  const right = mvec(M, [Math.cos(o), -Math.sin(o), 0]);
  const up = mvec(M, [Math.sin(o), Math.cos(o), 0]);
  const back = mvec(M, [0, 0, 1]);
  if (!f.smooth) f.smooth = [right, up, back];
  const tau = clamp(0.05 * Math.sqrt(60 / (st.fov * R2D)), 0.04, 0.35);
  const k = 1 - Math.exp(-dt / tau);
  const sm = f.smooth;
  let change = 0;
  for (let i = 0; i < 3; i++) {
    const t = [right, up, back][i];
    for (let j = 0; j < 3; j++) { const d = (t[j] - sm[i][j]) * k; sm[i][j] += d; change = Math.max(change, Math.abs(d)); }
  }
  // re-orthonormalise
  const b = norm(sm[2]); let r = norm(sub3(sm[0], scale3(b, dot(sm[0], b)))); const u = cross(b, r);
  f.smooth = [r, u, b];
  if (change > 1e-6) st.dirty = true;
  return [...r, ...u, ...b];
}
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];

function setMode(m) {
  if (m === 'drag' && st.mode === 'follow' && st.view) {
    const [az, alt] = viewAzAlt(st.view);
    st.az = az; st.alt = alt;
  }
  st.mode = m;
  for (const b of document.querySelectorAll('#mode button')) b.setAttribute('aria-pressed', String(b.dataset.m === m));
  $('point').style.display = 'none';
  if (m === 'follow') st.fov = Math.min(st.fov, 100 * D2R);
  mark();
}

// ---------------- frame ----------------
function resize() {
  st.w = window.innerWidth; st.h = window.innerHeight;
  st.dpr = Math.min(window.devicePixelRatio || 1, 3) * (st.quality || 1);
  R && R.resize(st.w, st.h, st.dpr);
  const ov = $('ov');
  ov.width = Math.round(st.w * st.dpr); ov.height = Math.round(st.h * st.dpr);
  mark();
}

let lastT = performance.now(), slowFrames = 0;
function loop(t) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, (t - lastT) / 1000); lastT = t;
  if (!R) return;
  let view;
  if (st.mode === 'follow') {
    view = followMatrix(dt) || dragMatrix(st.az, st.alt);
  } else {
    if (st.anim) {
      st.dirty = true;
    } else if (!pointers.size && (Math.abs(st.vel[0]) + Math.abs(st.vel[1]) > 1e-5)) {
      st.az += st.vel[0] * dt; st.alt = clamp(st.alt + st.vel[1] * dt, -Math.PI / 2, Math.PI / 2);
      const decay = Math.exp(-dt * 4.5); st.vel = [st.vel[0] * decay, st.vel[1] * decay];
      st.dirty = true;
    }
    view = null; // built in render(), after the sky for this instant is known
  }
  // keep the sky turning with time: redraw more often when zoomed in
  const tick = st.fov * R2D < 2 ? 250 : st.fov * R2D < 15 ? 1000 : 3000;
  if (t - st.lastDraw > tick) st.dirty = true;
  if (!st.dirty) return;
  st.dirty = false; st.lastDraw = t;
  const t0 = performance.now();
  render(view);
  const ft = performance.now() - t0;
  // keep pointing mode smooth on slower phones
  if (st.mode === 'follow' && ft > 30) { if (++slowFrames > 40 && (st.quality || 1) > 0.55) { st.quality = (st.quality || 1) * 0.8; slowFrames = 0; resize(); } }
  else slowFrames = Math.max(0, slowFrames - 1);
}

function render(view) {
  const date = now();
  const sky = computeSky(date, st.loc.lat, st.loc.lon);
  st.sky = sky;
  if (!view) {
    // drag mode: when zoomed in, hold the same patch of sky in view while the Earth turns
    const busy = pointers.size || Math.abs(st.vel[0]) + Math.abs(st.vel[1]) > 1e-5;
    if (st.anim) {
      const a = st.anim, p = clamp((performance.now() - a.t0) / a.dur, 0, 1), e = p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
      const tv = a.dirFn(sky), te = mvec(sky.toEnu, tv);
      const az1 = Math.atan2(te[0], te[1]), alt1 = Math.asin(clamp(te[2], -1, 1));
      const daz = ((az1 - a.az0) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
      st.az = a.az0 + daz * e; st.alt = a.alt0 + (alt1 - a.alt0) * e;
      if (a.fov1) st.fov = a.fov0 + (a.fov1 - a.fov0) * e;
      if (p >= 1) { st.anim = null; st.lockJ = tv; st.az = az1; st.alt = alt1; }
    } else if (!busy && st.lockJ && st.fov < 20 * D2R) {
      const e = mvec(sky.toEnu, st.lockJ);
      st.az = Math.atan2(e[0], e[1]); st.alt = Math.asin(clamp(e[2], -1, 1));
    }
    view = dragMatrix(st.az, st.alt);
    st.lockJ = mvec(mT(sky.toEnu), [-view[6], -view[7], -view[8]]);
  }
  st.view = view;
  const jToEnu = sky.toEnu, jToCam = mmul(view, jToEnu);
  const k = kScale(), fovDeg = st.fov * R2D;
  const mlim = clamp(6.4 + 2.5 * Math.log10(60 / fovDeg), 5.2, 13.5);
  st.mlim = mlim; st.k = k; st.jToCam = jToCam;

  // bodies: point glare + resolved discs
  const pts = { n: 0, pos: new Float32Array(30), mag: new Float32Array(10), col: new Float32Array(30), fade: new Float32Array(10) };
  const discs = [];
  if (S.planets) for (const b of sky.bodies) {
    const c = mvec(jToCam, b.dir);
    if (c[2] > 0.6) continue;
    const rpx = b.radius * k * 2 / (1 - c[2]);
    const isDisc = b.id === 'sun' || b.id === 'moon';
    const fade = isDisc ? (b.id === 'sun' ? 1 : 0.6) : 1 - clamp((rpx - 1.2) / 2.5, 0, 1);
    const i = pts.n++;
    pts.pos.set(b.dir, i * 3); pts.mag[i] = b.mag + (b.id === 'sun' ? 8 : b.id === 'moon' ? 3 : 0); pts.col.set(b.col, i * 3); pts.fade[i] = fade;
    if (rpx >= 0.9 || isDisc) discs.push(discFor(b, c, rpx, jToCam, k, date));
  }
  const groundLight = sky.bodies[0] ? sunGlow(sky) : [0, 0, 0];
  R.draw({
    k, radPerPx: 1 / k, camToJ: mT(jToCam), camToEnu: mT(view), jToCam, jToEnu, gal: EQ2GAL,
    mw: S.milkyway ? 0.7 * S.mw : 0, mlim, faint: S.faint ? 1 : 0, ext: S.extinction ? 1 : 0, bright: S.bright,
    starSize: S.starSize, dso: S.dso, dsoI: 0.9, points: pts, discs, ground: S.ground, camera: S.camera, groundLight,
  });
  drawOverlay({
    ctx: $('ov').getContext('2d'), w: st.w, h: st.h, dpr: st.dpr, k, jToCam, jToEnu, R: view, S, D, sky,
    fovDeg, target: st.target, reticle: st.uiVisible && st.mode === 'follow',
  });
  if (S.camera) syncCamera();
  hud(view, date);
}
function sunGlow(sky) {
  const sun = sky.bodies[0];
  const alt = mvec(sky.toEnu, sun.dir)[2];
  const moon = sky.bodies.find(b => b.id === 'moon');
  const malt = mvec(sky.toEnu, moon.dir)[2];
  const m = malt > 0 ? 0.012 * moon.k : 0;
  const s = clamp((alt + 0.2) * 0.12, 0, 0.08);
  return [m + s * 0.8, m + s * 0.9, m * 1.1 + s];
}

function screenAngleOf(c0, dir, t, jToCam, k) {
  // screen angle (y up) of a small step from dir along tangent t
  const eps = 1e-4;
  const p0 = proj(c0, k), w = norm([dir[0] + t[0] * eps, dir[1] + t[1] * eps, dir[2] + t[2] * eps]);
  const p1 = proj(mvec(jToCam, w), k);
  return Math.atan2(-(p1[1] - p0[1]), p1[0] - p0[0]);
}
const proj = (c, k) => [st.w / 2 + 2 * c[0] / (1 - c[2]) * k, st.h / 2 - 2 * c[1] / (1 - c[2]) * k];
const MOON_POLE = vec(270, 66.56), MARS_POLE = vec(317.68, 52.89);
const KIND = { sun: 0, moon: 1, jupiter: 2, saturn: 3, mars: 4 };
function discFor(b, c, rpx, jToCam, k, date) {
  const p = proj(c, k);
  const tang = v => { const d = dot(v, b.dir); return [v[0] - d * b.dir[0], v[1] - d * b.dir[1], v[2] - d * b.dir[2]]; };
  let sun = [0, 0, 1];
  if (b.sunDir) {
    const i = b.phaseAngle * D2R, phs = screenAngleOf(c, b.dir, tang(b.sunDir), jToCam, k);
    sun = [Math.sin(i) * Math.cos(phs), Math.sin(i) * Math.sin(phs), Math.cos(i)];
  }
  const pole = b.id === 'moon' ? MOON_POLE : b.id === 'mars' ? MARS_POLE : (b.pole || MOON_POLE);
  const php = screenAngleOf(c, b.dir, tang(pole), jToCam, k);
  const sB = dot(pole, b.dir) * -1, cB = Math.sqrt(Math.max(0, 1 - sB * sB));
  const kind = KIND[b.id] ?? 5;
  const gain = b.id === 'moon' ? 1.35 : b.id === 'sun' ? 1 : 1.25;
  return { x: p[0] - st.w / 2, y: st.h / 2 - p[1], r: Math.max(rpx, 0.7), extent: b.id === 'saturn' ? 2.35 : b.id === 'sun' ? 3.2 : 1.06,
    kind, sun, pole: [cB * Math.cos(php), cB * Math.sin(php), sB], col: b.col, flat: b.flat || 0, gain, earth: 1 - (b.k ?? 1) };
}

// ---------------- HUD ----------------
function hud(view, date) {
  if (!st.uiVisible) return;
  const [az, alt] = viewAzAlt(view);
  const azd = ((az * R2D) % 360 + 360) % 360;
  const fov = st.fov * R2D;
  const loc = `${Math.abs(st.loc.lat).toFixed(1)}°${st.loc.lat >= 0 ? 'N' : 'S'} ${Math.abs(st.loc.lon).toFixed(1)}°${st.loc.lon >= 0 ? 'E' : 'W'}`;
  const ds = date.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + fmtTime(date);
  const off = Math.abs(st.timeOffset) > 60000;
  $('hud').innerHTML = `<b>${cardinal(azd)} ${Math.round(azd)}°</b> · alt ${Math.round(alt * R2D)}° · ${fov < 1 ? fov.toFixed(2) : fov < 10 ? fov.toFixed(1) : Math.round(fov)}° view<br><span class="${off ? 'off' : ''}">${ds}</span> · ${loc}`;
}

// ---------------- picking ----------------
function tapDir(x, y) {
  const k = st.k, q = [(x - st.w / 2) / k / 2, (st.h / 2 - y) / k / 2], r2 = q[0] * q[0] + q[1] * q[1];
  const d = [2 * q[0] / (1 + r2), 2 * q[1] / (1 + r2), -(1 - r2) / (1 + r2)];
  return mvec(mT(st.jToCam), d);
}
function pick(x, y, tolPx = 22) {
  if (!st.sky || !st.jToCam) return null;
  const k = st.k, tol = tolPx / k, v = tapDir(x, y), cosTol = Math.cos(tol);
  const hidden = u => S.ground && !S.camera && aboveGround(mvec(st.sky.toEnu, u)) < -0.002;
  // Sun, Moon and planets
  if (S.planets) {
    let best = null;
    for (const b of st.sky.bodies) {
      const a = Math.acos(clamp(dot(b.dir, v), -1, 1));
      if (a < b.radius + tol && !hidden(b.dir) && (!best || a - b.radius < best[1])) best = [b, a - b.radius];
    }
    if (best) return { kind: 'body', o: best[0] };
  }
  // stars
  let bs = null;
  const st0 = D.stars, n = R.starCount(st.mlim + 0.3);
  for (let i = 0; i < n; i++) {
    const d = st0.pos[i * 3] * v[0] + st0.pos[i * 3 + 1] * v[1] + st0.pos[i * 3 + 2] * v[2];
    if (d < cosTol) continue;
    const a = Math.acos(Math.min(1, d)) * k - (st.mlim - st0.mag[i]) * 1.6;
    if (!bs || a < bs[1]) bs = [i, a];
  }
  // deep-sky objects
  let bd = null;
  if (D.dso) for (const o of D.dso) {
    const a = Math.acos(clamp(dot(o.v, v), -1, 1));
    const r = Math.max(o.ar, tol * 0.8);
    if (a < r && (!bd || a / r < bd[1])) bd = [o, a / r];
  }
  if (bd && (!bs || bd[1] < 0.6 || bs[1] > 8)) { if (!hidden(bd[0].v)) return { kind: 'dso', o: bd[0] }; }
  if (bs) { const i = bs[0]; const u = [st0.pos[i * 3], st0.pos[i * 3 + 1], st0.pos[i * 3 + 2]]; if (!hidden(u)) return { kind: 'star', i }; }
  if (bd && !hidden(bd[0].v)) return { kind: 'dso', o: bd[0] };
  // constellation under the finger
  if (D.cons) {
    let bc = null;
    for (const c of D.cons) { const a = Math.acos(clamp(dot(c.v, v), -1, 1)); if (!bc || a < bc[1]) bc = [c, a]; }
    if (bc && bc[1] * k < Math.min(st.w, st.h) * 0.3) return { kind: 'cons', o: bc[0] };
  }
  return null;
}

const SPEC = { O: 'blue', B: 'blue-white', A: 'white', F: 'yellow-white', G: 'yellow', K: 'orange', M: 'red' };
let consByAbbr = {};
function objInfo(sel) {
  const rows = [];
  let name, sub, dirFn, thr = -0.5667, size = 0;
  if (sel.kind === 'body') {
    const b = sel.o; name = b.name; size = b.radius;
    dirFn = sky => sky.bodies.find(x => x.id === b.id).dir;
    if (b.id === 'moon') {
      const waxing = isWaxing();
      sub = moonPhaseName(b.k, waxing);
      rows.push(['Illuminated', Math.round(b.k * 100) + '%'], ['Distance', Math.round(b.distKm).toLocaleString() + ' km']);
      thr = 0.125;
    } else if (b.id === 'sun') {
      sub = 'Star'; rows.push(['Distance', (b.distKm / 1.495978707e8).toFixed(4) + ' AU']); thr = -0.833;
    } else {
      sub = 'Planet';
      rows.push(['Distance', b.distAU.toFixed(2) + ' AU (' + Math.round(b.distKm / 1e6).toLocaleString() + ' million km)']);
      rows.push(['Apparent size', (b.radius * 2 * R2D * 3600).toFixed(1) + '″'], ['Illuminated', Math.round(b.k * 100) + '%']);
    }
    rows.unshift(['Magnitude', b.mag.toFixed(1)]);
  } else if (sel.kind === 'star') {
    const i = sel.i, m = D.stars.meta.get(i) || {}, mag = D.stars.mag[i];
    const u = [D.stars.pos[i * 3], D.stars.pos[i * 3 + 1], D.stars.pos[i * 3 + 2]];
    name = m.name || m.desig || 'Star';
    const con = m.desig ? consByAbbr[m.desig.split(' ').pop()] : null;
    sub = ['Star', m.sp ? `${m.sp}-type, ${SPEC[m.sp]}` : '', con ? 'in ' + con.name : ''].filter(Boolean).join(' · ');
    if (m.name && m.desig) sub = m.desig + ' · ' + sub;
    rows.push(['Magnitude', mag.toFixed(2)]);
    if (m.ly) rows.push(['Distance', (+m.ly).toLocaleString() + ' light years']);
    dirFn = () => u;
  } else if (sel.kind === 'dso') {
    const o = sel.o; name = o.name || o.id; size = o.ar;
    sub = [o.name ? o.id + (o.alt ? ' / ' + o.alt : '') : (o.alt || ''), o.kind].filter(Boolean).join(' · ');
    if (o.mag != null) rows.push(['Magnitude', o.mag.toFixed(1)]);
    if (o.a) rows.push(['Size', o.b && o.b !== o.a ? `${fmtArc(o.a)} × ${fmtArc(o.b)}` : fmtArc(o.a)]);
    dirFn = () => o.v;
  } else {
    const c = sel.o; name = c.name; sub = 'Constellation' + (c.en && c.en !== c.name ? ' · the ' + c.en : '');
    dirFn = () => c.v;
  }
  const dir = dirFn(st.sky);
  const [alt, az] = altAz(mvec(st.sky.toEnu, dir));
  rows.push(['Position', `alt ${fmtDeg(alt, 1)}, az ${fmtDeg(az, 1)} ${cardinal(az)}`]);
  const [ra, de] = toRaDec(dir);
  rows.push(['RA / Dec', `${fmtRa(ra)}  ${fmtDec(de)}`]);
  const rs = riseSet(dirFn, thr);
  if (rs) rows.push(['Rise / set', rs]);
  return { name, sub, rows, dirFn, size };
}
const fmtArc = a => a >= 60 ? (a / 60).toFixed(1) + '°' : (a < 1 ? (a * 60).toFixed(0) + '″' : (+a).toFixed(a < 10 ? 1 : 0) + '′');
function isWaxing() {
  const d = now(), a = computeSky(d, 0, 0, false), b = computeSky(new Date(d.getTime() + 3600e3), 0, 0, false);
  return b.bodies.find(x => x.id === 'moon').k > a.bodies.find(x => x.id === 'moon').k;
}
function riseSet(dirFn, thr) {
  const t0 = now().getTime(), step = 10 * 60e3;
  let prev = null, rise = null, set = null, up = 0, n = 0;
  for (let t = t0; t <= t0 + 24 * 3600e3; t += step) {
    const sky = computeSky(new Date(t), st.loc.lat, st.loc.lon);
    const alt = Math.asin(clamp(mvec(sky.toEnu, dirFn(sky))[2], -1, 1)) * R2D - thr;
    n++; if (alt > 0) up++;
    if (prev !== null) {
      const tc = t - step * alt / (alt - prev[1]);
      if (prev[1] <= 0 && alt > 0 && !rise) rise = tc;
      if (prev[1] > 0 && alt <= 0 && !set) set = tc;
    }
    prev = [t, alt];
  }
  if (up === n) return 'Above the horizon all day';
  if (up === 0) return 'Stays below the horizon today';
  const parts = [];
  if (rise) parts.push([rise, 'rises ' + fmtTime(new Date(rise))]);
  if (set) parts.push([set, 'sets ' + fmtTime(new Date(set))]);
  return parts.sort((a, b) => a[0] - b[0]).map(x => x[1]).join(', ').replace(/^./, c => c.toUpperCase());
}

function showInfo(sel) {
  if (!sel) { hideInfo(); return; }
  const info = objInfo(sel);
  st.infoObj = info;
  $('iName').textContent = info.name; $('iSub').textContent = info.sub;
  const dl = $('iRows'); dl.textContent = '';
  for (const [k, v] of info.rows) { const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v; dl.append(dt, dd); }
  $('iGo').style.display = st.mode === 'drag' ? '' : 'none';
  $('info').classList.add('open');
}
function hideInfo() { $('info').classList.remove('open'); st.infoObj = null; }

function setTarget(info) {
  st.target = { name: info.name, dir: () => info.dirFn(st.sky), rpx: () => info.size * st.k };
  mark();
}
function goTo(dirFn, zoomTo) {
  st.vel = [0, 0];
  st.anim = { t0: performance.now(), dur: 900, dirFn, az0: st.az, alt0: st.alt, fov0: st.fov, fov1: zoomTo || 0 };
  mark();
}

// ---------------- search ----------------
let index = null;
function buildIndex() {
  index = [];
  const sky = st.sky;
  for (const b of sky.bodies) index.push({ name: b.name, sub: b.id === 'sun' ? 'Star' : b.id === 'moon' ? 'Moon' : 'Planet', key: b.name.toLowerCase(), sel: { kind: 'body', id: b.id }, rank: -30 });
  for (const c of D.cons || []) index.push({ name: c.name, sub: 'Constellation' + (c.en !== c.name ? ' · ' + c.en : ''), key: (c.name + ' ' + c.en + ' ' + c.id).toLowerCase(), sel: { kind: 'cons', o: c }, rank: -5 });
  for (const i of D.stars.named) { const m = D.stars.meta.get(i); index.push({ name: m.name, sub: 'Star' + (m.desig ? ' · ' + m.desig : ''), key: (m.name + ' ' + (m.desig || '')).toLowerCase(), sel: { kind: 'star', i }, rank: D.stars.mag[i] }); }
  for (const o of D.dso || []) if (o.name || /^M\d/.test(o.id) || o.mag < 9) index.push({ name: o.label, sub: [o.name ? o.id : '', o.kind].filter(Boolean).join(' · '), key: (o.label + ' ' + o.id + ' ' + o.id.replace(' ', '') + ' ' + (o.alt || '')).toLowerCase(), sel: { kind: 'dso', o }, rank: (o.mag ?? 9) });
}
function search(q) {
  if (!index) buildIndex();
  q = q.trim().toLowerCase();
  const ul = $('results'); ul.textContent = '';
  let res;
  if (!q) res = index.filter(x => x.sel.kind === 'body').concat(index.filter(x => x.sel.kind === 'star' && x.rank < 1.5));
  else res = index.filter(x => x.key.includes(q)).sort((a, b) => (a.key.indexOf(q) > 0) - (b.key.indexOf(q) > 0) || a.rank - b.rank).slice(0, 40);
  for (const r of res) {
    const sel = resolveSel(r.sel);
    const dir = selDir(sel);
    const alt = Math.asin(clamp(mvec(st.sky.toEnu, dir)[2], -1, 1)) * R2D;
    const li = document.createElement('li'), b = document.createElement('button');
    const s1 = document.createElement('span'); s1.textContent = r.name;
    const s2 = document.createElement('small'); s2.textContent = `${r.sub} · ${alt > 0 ? 'up ' + Math.round(alt) + '°' : 'below horizon'}`;
    b.append(s1, s2);
    b.onclick = () => {
      closeSheets();
      const info = objInfo(sel); setTarget(info);
      if (st.mode === 'drag') goTo(info.dirFn, sel.kind === 'cons' ? 50 * D2R : (sel.kind === 'dso' && sel.o.ar ? clamp(sel.o.ar * 8, 1 * D2R, 40 * D2R) : null));
      showInfo(sel);
    };
    li.append(b); ul.append(li);
  }
}
const resolveSel = s => s.kind === 'body' ? { kind: 'body', o: st.sky.bodies.find(b => b.id === s.id) } : s;
const selDir = s => s.kind === 'body' ? s.o.dir : s.kind === 'star' ? [D.stars.pos[s.i * 3], D.stars.pos[s.i * 3 + 1], D.stars.pos[s.i * 3 + 2]] : s.o.v;

// ---------------- input ----------------
const pointers = new Map();
let gesture = null, lastTap = null, tapTimer = null;
function onDown(e) {
  if (e.target !== $('ov')) return;
  $('ov').setPointerCapture?.(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
  st.vel = [0, 0]; st.anim = null;
  if (pointers.size === 1) gesture = { x0: e.clientX, y0: e.clientY, t0: performance.now(), moved: 0, hist: [] };
  else gesture && (gesture.moved = 99);
  if (pointers.size === 2) pinchStart();
}
let pinch = null;
function pinchStart() {
  const [a, b] = [...pointers.values()];
  pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
}
function onMove(e) {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX; p.y = e.clientY;
  if (pointers.size === 1 && gesture) {
    gesture.moved = Math.max(gesture.moved, Math.hypot(e.clientX - gesture.x0, e.clientY - gesture.y0));
    if (st.mode === 'drag' && gesture.moved > 4) {
      const k = kScale();
      st.az -= dx / k; st.alt = clamp(st.alt + dy / k, -Math.PI / 2, Math.PI / 2);
      gesture.hist.push([performance.now(), -dx / k, dy / k]);
      if (gesture.hist.length > 6) gesture.hist.shift();
      mark();
    }
  } else if (pointers.size === 2 && pinch) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    if (d > 10) zoomBy(pinch.d / d);
    if (st.mode === 'drag') { const k = kScale(); st.az -= (mx - pinch.mx) / k; st.alt = clamp(st.alt + (my - pinch.my) / k, -Math.PI / 2, Math.PI / 2); }
    pinch = { d, mx, my };
    mark();
  }
}
function onUp(e) {
  const p = pointers.get(e.pointerId);
  pointers.delete(e.pointerId);
  if (pointers.size === 1) { pinchStart(); pinch = null; const q = [...pointers.values()][0]; gesture = { x0: q.x, y0: q.y, t0: performance.now(), moved: 99, hist: [] }; return; }
  if (pointers.size) return;
  pinch = null;
  if (!gesture || !p) return;
  const g = gesture; gesture = null;
  if (g.moved < 9 && performance.now() - g.t0 < 400) { tap(p.x, p.y); return; }
  if (st.mode === 'drag' && g.hist.length > 1) {
    const h = g.hist, dt = (h[h.length - 1][0] - h[0][0]) / 1000;
    if (dt > 0 && performance.now() - h[h.length - 1][0] < 80) {
      let sx = 0, sy = 0; for (const x of h.slice(1)) { sx += x[1]; sy += x[2]; }
      st.vel = [sx / dt, sy / dt];
    }
  }
}
function tap(x, y) {
  const t = performance.now();
  if (lastTap && t - lastTap.t < 320 && Math.hypot(x - lastTap.x, y - lastTap.y) < 40) {
    clearTimeout(tapTimer); lastTap = null; setUi(!st.uiVisible); return;
  }
  lastTap = { t, x, y };
  clearTimeout(tapTimer);
  tapTimer = setTimeout(() => {
    if (!st.uiVisible) { flashShowUi(); return; }
    if (document.querySelector('.sheet.open')) { closeSheets(); return; }
    const sel = pick(x, y);
    if (sel) showInfo(sel); else hideInfo();
  }, 260);
}
function zoomBy(f) {
  const t = clamp(Math.tan(st.fov / 4) * f, Math.tan(0.03 * D2R / 4), Math.tan((st.mode === 'follow' ? 110 : 170) * D2R / 4));
  st.fov = 4 * Math.atan(t);
  mark();
}

// ---------------- UI ----------------
function setUi(on) {
  st.uiVisible = on;
  document.body.classList.toggle('noui', !on);
  $('showui').classList.remove('on');
  if (on) toast('Double-tap the sky to hide controls', 1800); else toast('Double-tap to bring controls back', 1800);
  mark();
}
let showUiT;
function flashShowUi() { const b = $('showui'); b.classList.add('on'); clearTimeout(showUiT); showUiT = setTimeout(() => b.classList.remove('on'), 3000); }
function closeSheets() { for (const s of document.querySelectorAll('.sheet')) s.classList.remove('open'); }
function openSheet(id) {
  const s = $(id), was = s.classList.contains('open');
  closeSheets(); hideInfo();
  if (!was) s.classList.add('open');
}
function syncControls() {
  for (const c of document.querySelectorAll('.chip[data-k]')) c.setAttribute('aria-pressed', String(!!S[c.dataset.k]));
  for (const r of document.querySelectorAll('input[type=range][data-k]')) {
    r.value = S[r.dataset.k];
    const o = r.nextElementSibling, k = r.dataset.k;
    o.textContent = k === 'compassOffset' ? (S[k] > 0 ? '+' : '') + S[k] + '°' : k === 'camFov' ? S[k] + '°' : (+S[k]).toFixed(2).replace(/\.?0+$/, '') + '×';
  }
  document.body.classList.toggle('red', !!S.red);
  $('lat').value = (+st.loc.lat).toFixed(4); $('lon').value = (+st.loc.lon).toFixed(4);
  const src = { gps: 'from your device', manual: 'set by hand', tz: 'estimated from your time zone' }[st.loc.src] || '';
  st.decl = declination(st.loc.lat, st.loc.lon, new Date());
  $('locNote').textContent = `Location ${src}. Magnetic declination here: ${st.decl >= 0 ? '+' : ''}${st.decl.toFixed(1)}°.`;
  syncWhen();
}
function syncWhen() {
  const d = now(), pad = n => String(n).padStart(2, '0');
  $('when').value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function setLoc(lat, lon, src) {
  st.loc = { lat: clamp(lat, -90, 90), lon: ((lon + 540) % 360) - 180, src };
  store.set('loc', st.loc); syncControls(); mark();
}
function requestGps(quiet) {
  if (!navigator.geolocation) { if (!quiet) toast('Location is not available on this device.'); return; }
  const fail = () => { if (!quiet || st.loc.src === 'tz') toast(inFrame ? 'Location isn’t available in this preview. Using an estimate from your time zone; you can type yours in Layers.' : 'Couldn’t get your location. Using an estimate from your time zone; you can type yours in Layers.', 6000); };
  if (!policyAllows('geolocation')) { fail(); return; }
  navigator.geolocation.getCurrentPosition(
    p => { setLoc(p.coords.latitude, p.coords.longitude, 'gps'); if (!quiet) toast('Location updated.'); },
    fail, { enableHighAccuracy: false, timeout: 12000, maximumAge: 30 * 60e3 });
}
let camStream = null;
async function setCamera(on) {
  const v = $('cam');
  if (on) {
    try {
      camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } }, audio: false });
      v.srcObject = camStream; v.style.display = 'block'; await v.play().catch(() => {});
    } catch {
      S.camera = false; syncControls();
      toast(inFrame ? 'The camera isn’t available in this preview.' : 'Camera access was not allowed.');
      return;
    }
  } else {
    if (camStream) camStream.getTracks().forEach(t => t.stop());
    camStream = null; v.srcObject = null; v.style.display = 'none';
  }
  mark();
}
function syncCamera() {
  // scale the video so the camera's field of view matches the sky's zoom
  const s = Math.tan(S.camFov * D2R / 2) / Math.tan(st.fov / 2);
  $('cam').style.transform = `scale(${clamp(s, 0.2, 40)})`;
}
let wakeLock = null;
async function keepAwake() { if (!policyAllows('screen-wake-lock')) return; try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not allowed */ } }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && wakeLock) keepAwake(); });
async function goFullscreen() {
  const el = document.documentElement;
  try {
    if (document.fullscreenElement || document.webkitFullscreenElement) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
    else throw 0;
  } catch {
    const ios = /iP(hone|ad|od)/.test(navigator.userAgent);
    toast(ios ? 'On iPhone, tap Share then “Add to Home Screen” to run full screen.' : 'Full screen isn’t available here. Install the app from your browser menu for a full-screen view.', 6000);
  }
}

function wireUi() {
  for (const b of document.querySelectorAll('#mode button')) b.onclick = () => b.dataset.m === 'follow' ? enableFollow(true) : setMode('drag');
  $('bSearch').onclick = () => { openSheet('search'); search($('q').value); setTimeout(() => $('search').classList.contains('open') && $('q').focus({ preventScroll: true }), 300); };
  $('bLayers').onclick = () => { syncWhen(); openSheet('layers'); };
  $('bHide').onclick = () => setUi(false);
  $('showui').onclick = () => setUi(true);
  $('bFull').onclick = goFullscreen;
  $('zin').onclick = () => zoomBy(1 / 1.6);
  $('zout').onclick = () => zoomBy(1.6);
  for (const x of document.querySelectorAll('[data-close]')) x.onclick = closeSheets;
  $('infoX').onclick = hideInfo;
  $('iGo').onclick = () => { if (st.infoObj) { goTo(st.infoObj.dirFn); hideInfo(); } };
  $('iTrack').onclick = () => { if (st.infoObj) { setTarget(st.infoObj); hideInfo(); toast('Follow the arrow to find ' + st.target.name + '. Tap the sky away from it to clear.'); } };
  for (const c of document.querySelectorAll('.chip[data-k]')) c.onclick = () => {
    const k = c.dataset.k; S[k] = !S[k]; saveSettings(); syncControls(); mark();
    if (k === 'camera') setCamera(S.camera);
  };
  for (const r of document.querySelectorAll('input[type=range][data-k]')) r.oninput = () => { S[r.dataset.k] = +r.value; saveSettings(); syncControls(); mark(); };
  for (const b of document.querySelectorAll('[data-dt]')) b.onclick = () => { st.timeOffset += +b.dataset.dt; syncWhen(); index = null; mark(); };
  $('now').onclick = () => { st.timeOffset = 0; syncWhen(); mark(); };
  $('when').onchange = () => { const t = new Date($('when').value); if (!isNaN(t)) { st.timeOffset = t.getTime() - Date.now(); mark(); } };
  $('gps').onclick = () => requestGps(false);
  $('setLoc').onclick = () => { const a = parseFloat($('lat').value), o = parseFloat($('lon').value); if (isFinite(a) && isFinite(o)) setLoc(a, o, 'manual'); };
  $('reset').onclick = () => { Object.assign(S, DEFAULTS); saveSettings(); setCamera(false); syncControls(); mark(); };
  $('q').oninput = () => search($('q').value);
  $('q').onkeydown = e => { if (e.key === 'Enter') $('results').querySelector('button')?.click(); };
  const ov = $('ov');
  ov.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  ov.addEventListener('wheel', e => { e.preventDefault(); zoomBy(Math.exp(e.deltaY * 0.0015)); }, { passive: false });
  window.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT') return;
    const s = st.fov / 20;
    if (e.key === 'ArrowLeft') st.az -= s; else if (e.key === 'ArrowRight') st.az += s;
    else if (e.key === 'ArrowUp') st.alt = clamp(st.alt + s, -1.57, 1.57); else if (e.key === 'ArrowDown') st.alt = clamp(st.alt - s, -1.57, 1.57);
    else if (e.key === '+' || e.key === '=') zoomBy(1 / 1.3); else if (e.key === '-') zoomBy(1.3);
    else if (e.key === 'h') setUi(!st.uiVisible); else if (e.key === 'Escape') { closeSheets(); hideInfo(); }
    else return;
    mark();
  });
  window.addEventListener('resize', resize);
  screen.orientation?.addEventListener?.('change', () => { st.follow.smooth = null; resize(); });
  document.addEventListener('gesturestart', e => e.preventDefault());
  // pointing-at readout in follow mode
  setInterval(() => {
    const el = $('point');
    if (st.mode !== 'follow' || !st.uiVisible || !st.sky) { el.style.display = 'none'; return; }
    const sel = pick(st.w / 2, st.h / 2, 26);
    if (!sel || sel.kind === 'cons') { el.style.display = 'none'; return; }
    const name = sel.kind === 'body' ? sel.o.name : sel.kind === 'dso' ? sel.o.label : (D.stars.meta.get(sel.i)?.name || D.stars.meta.get(sel.i)?.desig);
    if (!name) { el.style.display = 'none'; return; }
    el.textContent = name; el.style.display = 'block';
  }, 400);
}

// ---------------- boot ----------------
async function boot() {
  const bar = $('bar'), prog = $('prog');
  try { R = new Renderer($('sky')); }
  catch (err) { prog.textContent = 'Sorry, this device can’t run the 3D sky (' + err.message + ')'; return; }
  resize();
  wireUi(); syncControls();
  let got = 0; const total = 4.9e6;
  const onBytes = n => { got += n; bar.style.width = Math.min(100, got / total * 100) + '%'; };
  const [a, cons, bounds, dso, mw, moon] = await Promise.all([
    fetchText('data/stars-a.csv', onBytes), fetchText('data/constellations.json', onBytes).then(JSON.parse),
    fetchText('data/bounds.json', onBytes).then(JSON.parse), fetchText('data/dso.json', onBytes).then(JSON.parse),
    loadImage('img/milkyway.jpg'), loadImage('img/moon.jpg'),
  ]).catch(err => { prog.textContent = 'Couldn’t load sky data: ' + err.message; throw err; });
  parseStars(a, D.stars);
  D.cons = prepConstellations(cons);
  consByAbbr = Object.fromEntries(D.cons.map(c => [c.id, c]));
  D.bounds = prepBounds(bounds);
  D.dso = prepDso(dso);
  R.setDso(D.dso.filter(o => o.si > 0));
  R.setImage('mw', mw, true); R.setImage('moon', moon, true);
  R.setStars(D.stars.pos.subarray(0, D.stars.n * 3), D.stars.mag.subarray(0, D.stars.n), D.stars.col.subarray(0, D.stars.n * 3));
  prog.textContent = 'Ready. Loading fainter stars in the background…';
  const hasTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
  $('goPoint').disabled = false; $('goDrag').disabled = false;
  if (!hasTouch) { $('goPoint').style.display = 'none'; $('goDrag').textContent = 'Start'; $('goDrag').classList.add('pri'); }
  const start = async follow => {
    $('splash').classList.add('gone');
    setTimeout(() => $('splash').remove(), 600);
    if (follow) enableFollow(true);
    keepAwake();
    if (st.loc.src !== 'manual') requestGps(true);
    if (hasTouch && !inFrame && document.documentElement.requestFullscreen && !/iP(hone|ad|od)/.test(navigator.userAgent)) document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    setTimeout(() => toast(follow ? 'Hold your phone up to the sky. Pinch to zoom, tap anything to identify it.' : 'Drag to look around, pinch to zoom, tap anything to identify it.', 5000), 700);
  };
  $('goPoint').onclick = () => start(true);
  $('goDrag').onclick = () => start(false);
  requestAnimationFrame(loop);
  // second half of the catalogue: fainter stars for deep zoom
  fetchText('data/stars-b.csv', onBytes).then(b => {
    parseStars(b, D.stars);
    R.setStars(D.stars.pos.subarray(0, D.stars.n * 3), D.stars.mag.subarray(0, D.stars.n), D.stars.col.subarray(0, D.stars.n * 3));
    if ($('prog')) $('prog').textContent = 'Ready';
    bar.style.width = '100%';
    mark();
  }).catch(() => {});
  window.nightSky = { st, S, mark, search, pick, showInfo }; // handy for debugging from the console
  if ('serviceWorker' in navigator && !inFrame && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
boot();
