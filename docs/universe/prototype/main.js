// Prototype page: builds the scene, HUD, controls and the measurement API
// (window.proto) that run.mjs drives. Evidence, not product code.
import { Engine } from './engine.js';
import { U, v3, radec, cosmo, distText, lightTimeText } from './common.js';
import { buildScene, buildRings, LatticeLayer, regionFade, fade, ringAlpha } from './layers.js';

const q = new URLSearchParams(location.search);
const canvas = document.getElementById('c');
const E = new Engine(canvas, {
  hdrScale: +(q.get('hdr') || 0.5), tone: +(q.get('tone') ?? 1), cue: +(q.get('cue') || 0), sel: +(q.get('sel') ?? 0), splat: q.get('splat') || 'auto',
  colorMode: +(q.get('color') || 0), slab: +(q.get('slab') ?? 0.15), slabFloor: +(q.get('slabFloor') || 0.25), pointBudget: +(q.get('budget') || 3e6), lodDensity: +(q.get('lod') || 3)
});
const planets = await import('/repo/js/planets.js');
const DATE = new Date(q.get('date') || '2026-12-03T12:00:00Z');
const scene = await buildScene(E, { planets, date: DATE });
const rings = buildRings(E);

// ---------------------------------------------------------------- the web --
const stats = await (await fetch('data/desi-stats.json')).json();
const { parseDesiWebPacked } = await import('/repo/js/desidata.js');
const T0 = performance.now();
const desi = parseDesiWebPacked(await (await fetch('/repo/data/desi_web.bin')).arrayBuffer());
const decodeMs = performance.now() - T0;
const lat = { origin: [...desi.origin], step: desi.step };
// selection weight texture: n(r) per unit volume from DESI's own histogram
{
  const gl = E.gl, N = 256, w = new Float32Array(N);
  const nr = stats.hist.map((h, i) => h / (4 * Math.PI * ((i + 0.5) * stats.dr) ** 2 * stats.dr * stats.fsky));
  const peak = Math.max(...nr.slice(2));
  const beta = +(q.get('beta') || 0.6);
  for (let i = 0; i < N; i++) {
    const r = i / (N - 1) * 7000, b = Math.min(nr.length - 1, Math.floor(r / stats.dr));
    w[i] = Math.min(20, Math.max(1, Math.pow(peak / Math.max(nr[b], peak / 400), beta)));
  }
  E.selTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, E.selTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, N, 1, 0, gl.RED, gl.FLOAT, w);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
}
const webAlpha = (fs) => regionFade(fs, scene.gcPos, 21.15, 21.75); // external galaxies appear once the eye is ~50-200 kpc out
const showFill = q.get('fill') !== '0';
const local = new LatticeLayer({ name: 'local web (synthetic stand-in)', data: new Int16Array(await (await fetch('data/localweb.bin')).arrayBuffer()), ...lat, alpha: webAlpha, seed: 4 });
const real = new LatticeLayer({ name: 'DESI DR1 (real)', data: desi.v, ...lat, alpha: webAlpha, selOn: 1, seed: 5 });
const fillData = showFill ? new Int16Array(await (await fetch('data/fill.bin')).arrayBuffer()) : null;
const fill = showFill ? new LatticeLayer({ name: 'simulated fill (synthetic)', data: fillData, ...lat, alpha: (fs) => webAlpha(fs) * (E.opts.realOnly ? 0 : 1), selOn: 1, simLook: +(q.get('sim') || 0.4), seed: 6 }) : null;
// Exposure for the whole web group, shared by real and simulated so the seam
// between them is not a brightness step. Analytic: mean visible density.
const exposure = {
  // Measured auto-exposure: the engine measures the mean light of the web
  // layers each frame (E.webMean); the per-point energy is scaled so that the
  // mean sits at a fixed target. Shared by real and simulated layers, so the
  // seam between them is never a brightness step. Smoothed over ~300 ms.
  prepare(E2, fs) {
    let want = 0, a = 0;
    for (const L of [local, real, fill]) { if (L?.vis) want += L.want || 0; a = Math.max(a, L?.a || 0); }
    E2.groupWant = { web: want };
    const target = +(q.get('expo') || 1.6);
    const cur = E2.groupEnergy?.web ?? 0.3;
    let next = cur;
    if (E2.webMean > 1e-9 && (E2.webAlphaPrev || 0) > 0.05 && E2.webEnergyUsed) next = Math.min(+(q.get('ecap') || 0.6), Math.max(1e-4, E2.webEnergyUsed * E2.webAlphaPrev * target / E2.webMean)); // alpha-normalised: fades are not undone
    const now = performance.now(), dt = E2.lastExpoT ? Math.min(250, now - E2.lastExpoT) : 1e9;
    E2.lastExpoT = now;
    const k = E2.expoInstant ? 1 : 1 - Math.exp(-dt / 300);
    const e = Math.exp(Math.log(cur) + (Math.log(next) - Math.log(cur)) * k);
    E2.groupEnergy = { web: e };
    E2.webEnergyUsed = e; E2.webAlphaPrev = a;
  }
};
// insert web layers BEFORE the bodies' light passes don't matter (additive);
// but prepare order matters: lattice layers, then exposure.
for (const L of [local, real, fill]) if (L) E.addLayer(L);
E.addLayer(exposure);
const edge = await import('./layers.js').then((m) => E.addLayer(new m.EdgeShell({ name: 'edge', radius: scene.edgeR })));

// ------------------------------------------------------------------- HUD --
const hud = {
  bar: document.getElementById('bar'), barText: document.getElementById('bartext'),
  read1: document.getElementById('read1'), read2: document.getElementById('read2'),
  labels: document.getElementById('labels'), rail: document.getElementById('rail'), here: document.getElementById('here'), railName: document.getElementById('railname')
};
export const LADDER = [
  { name: 'Earth', logD: 7.35 }, { name: 'Moon’s orbit', logD: 9.05 }, { name: 'Solar System', logD: 12.85 },
  { name: 'Nearest stars', logD: 16.85 }, { name: 'Milky Way', logD: 20.75 }, { name: 'Local Group', logD: 22.75 },
  { name: 'Virgo & Laniakea', logD: 24.2 }, { name: 'Cosmic web', logD: 25.75 }, { name: 'Most distant', logD: 26.45 }, { name: 'The edge', logD: 27.0 }
];
const LOG_MIN = 6.9, LOG_MAX = 27.25;
function niceBar(mpp) {
  const target = mpp * 110;
  const units = [[1e3, 'km', 1e9], [1e9, 'million km', 0.1 * U.AU], [U.AU, 'AU', 3000 * U.AU], [U.ly, 'light-year', 1e6 * U.ly], [U.ly * 1e6, 'million light-year', 1e9 * U.ly], [U.ly * 1e9, 'billion light-year', Infinity]];
  let u = units.find((x) => target < x[2]) || units[units.length - 1];
  if (target < 1e3) u = units[0];
  const val = target / u[0], p = 10 ** Math.floor(Math.log10(val));
  const nice = [5, 2, 1].map((m) => m * p).find((x) => x <= val) || p;
  const plural = nice === 1 ? '' : 's';
  const name = /km|AU/.test(u[1]) ? u[1] : u[1] + plural;
  return { px: nice * u[0] / mpp, text: `${nice.toLocaleString('en-US')} ${name}` };
}
// rail
LADDER.forEach((r, i) => {
  const b = document.createElement('button');
  b.className = 'rung'; b.textContent = r.name; b.dataset.i = i;
  b.style.top = `${(1 - (r.logD - LOG_MIN) / (LOG_MAX - LOG_MIN)) * 100}%`;
  b.onclick = () => flyTo({ focus: [0, 0, 0], logD: r.logD });
  hud.rail.append(b);
});
const railMark = document.createElement('div'); railMark.className = 'railmark'; hud.rail.append(railMark);

const labelEls = new Map();
const labelAlpha = new Map();
let lastHudT = 0;
function updateHud(fs, instant = false) {
  const now = performance.now(), dt = instant ? 1e9 : Math.min(250, now - (lastHudT || now)); lastHudT = now;
  const k = 1 - Math.exp(-dt / 160);
  const mpp = E.metresPerPx(fs);
  const b = niceBar(mpp);
  hud.bar.style.width = `${b.px}px`; hud.barText.textContent = b.text;
  // readout: distance from Earth to the focus, and light-travel time beyond the Galaxy
  const r = v3.len(E.cam.focus);
  if (r < 1e3) { hud.read1.textContent = 'Centred on Earth'; hud.read2.textContent = `View ${distText(mpp * Math.min(E.cssW, E.cssH))} across`; }
  else {
    hud.read1.textContent = `${distText(r)} from Earth`;
    const lt = lightTimeText(r);
    if (r > 3e20) {
      const z = cosmo.zOfDc(r / U.Mpc), lb = cosmo.lookbackGyr(z);
      hud.read2.textContent = `Light left ${lb < 1 ? `${Math.round(lb * 1000).toLocaleString('en-US')} million` : lb.toFixed(1) + ' billion'} years ago (z = ${z < 0.1 ? z.toFixed(3) : z.toFixed(2)})`;
    } else hud.read2.textContent = lt ? `Light takes ${lt.replace(/^1 light-(\w+)s$/, '1 light-$1')}` : '';
  }
  railMark.style.top = `${(1 - (E.cam.logD - LOG_MIN) / (LOG_MAX - LOG_MIN)) * 100}%`;
  { // name of the nearest rung beside the marker
    let best = LADDER[0]; for (const r2 of LADDER) if (Math.abs(r2.logD - E.cam.logD) < Math.abs(best.logD - E.cam.logD)) best = r2;
    const rr = hud.rail.getBoundingClientRect();
    hud.railName.textContent = best.name;
    hud.railName.style.top = `${rr.top + rr.height * (1 - (E.cam.logD - LOG_MIN) / (LOG_MAX - LOG_MIN))}px`;
  }
  // "you are here": Earth marker when the globe is small, edge arrow when off-screen
  const ep = E.project(fs, [0, 0, 0]);
  const earthPx = ep ? scene.earth.pxRadius(E, fs) : 0;
  if (ep && ep.x > 0 && ep.x < E.cssW && ep.y > 0 && ep.y < E.cssH) {
    hud.here.className = earthPx < 6 ? 'here on' : 'here';
    hud.here.style.transform = `translate(${ep.x}px, ${ep.y}px)`;
  } else {
    const cx = E.cssW / 2, cy = E.cssH / 2;
    const rel = v3.sub([0, 0, 0], fs.eye);
    let dx = v3.dot(fs.r, rel), dy = -v3.dot(fs.u, rel);
    const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    const t = Math.min((cx - 24) / Math.abs(dx || 1e-9), (cy - 60) / Math.abs(dy || 1e-9));
    hud.here.className = 'here off';
    hud.here.style.transform = `translate(${cx + dx * t}px, ${cy + dy * t}px) rotate(${Math.atan2(dy, dx)}rad)`;
  }
  // labels: rule, then greedy collision by rank
  const cand = [];
  for (const lab of scene.labels) {
    const p = E.project(fs, lab.pos);
    let a = 0;
    if (p && p.x > -50 && p.x < E.cssW + 50 && p.y > -20 && p.y < E.cssH + 20) {
      a = 1;
      if (lab.body) {
        const rp = lab.body.pxRadius(E, fs);
        a *= 1 - fade.smooth(120, 260, rp);
      }
      if (lab.extent) { const px = lab.extent / fs.d * fs.fy * E.cssH / 2; a *= fade.smooth(14, 40, px) * (1 - fade.smooth(2500, 6000, px)); }
      if (lab.parent) { const pp = E.project(fs, lab.parent); if (pp) a *= fade.smooth(14, 30, Math.hypot(pp.x - p.x, pp.y - p.y)); }
      if (lab.minLogD) a *= fade.smooth(lab.minLogD - 0.3, lab.minLogD + 0.2, E.cam.logD);
      if (lab.maxLogD) a *= 1 - fade.smooth(lab.maxLogD - 0.2, lab.maxLogD + 0.3, E.cam.logD);
      // relevance: things far behind the focus (more than ~300 d from the eye) are background, not labelled
      const ed = v3.len(v3.sub(lab.pos, fs.eye));
      if (lab.kind !== 'home') a *= 1 - fade.smooth(2.0, 2.6, Math.log10(ed / fs.d));
    }
    cand.push({ lab, p, a });
  }
  // ring labels
  for (const ring of rings) {
    const ra = ringAlpha(E, fs, ring.R);
    if (ra < 0.05) continue;
    // the ring point nearest the bottom-centre of the screen
    let best = null;
    for (let i = 0; i < 48; i++) { const t = i / 48 * 2 * Math.PI; const p = E.project(fs, [ring.R * Math.cos(t), ring.R * Math.sin(t), 0]); if (p && p.y < E.cssH - 70 && p.x > 30 && p.x < E.cssW - 120 && (!best || p.y > best.y)) best = p; }
    if (best) cand.push({ lab: { name: ring.text, rank: 9, kind: 'ring', key: 'ring:' + ring.text }, p: best, a: ra });
  }
  cand.sort((x, y) => x.lab.rank - y.lab.rank);
  const placed = [];
  const seen = new Set();
  for (const c of cand) {
    const key = c.lab.key || c.lab.name;
    seen.add(key);
    let target = c.a > 0.02 ? c.a : 0;
    let rect = null;
    if (target > 0) {
      const w = c.lab.name.length * 6.6 + 14, h = 17;
      rect = { x: c.p.x + 6, y: c.p.y - h / 2, w, h };
      if (rect.x + w > E.cssW - 8) rect.x = c.p.x - 6 - w;
      if (placed.some((o) => !(rect.x + rect.w < o.x || o.x + o.w < rect.x || rect.y + rect.h < o.y || o.y + o.h < rect.y))) target = 0;
      else placed.push(rect);
    }
    const cur = labelAlpha.get(key) ?? 0;
    const na = cur + (target - cur) * k;
    labelAlpha.set(key, na);
    let el = labelEls.get(key);
    if (na < 0.02) { if (el) el.style.display = 'none'; continue; }
    if (!el) { el = document.createElement('div'); el.className = `lab ${c.lab.kind || ''}`; el.innerHTML = `<i></i><span></span>`; el.querySelector('span').textContent = c.lab.name; hud.labels.append(el); labelEls.set(key, el); }
    el.style.display = 'block';
    el.style.opacity = na.toFixed(3);
    const left = rect && rect.x < c.p.x;
    el.classList.toggle('left', !!left);
    el.style.transform = `translate(${c.p.x}px, ${c.p.y}px)`;
  }
  for (const [key, el] of labelEls) if (!seen.has(key)) el.style.display = 'none';
}

// ------------------------------------------------------------ navigation --
// Fly-to along the van Wijk & Nuij optimal zoom-and-pan path, evaluated from
// whichever end is nearer so the arrival is exact (see design section 2).
function vanWijk(w0, w1, u1, rho = 1.42) {
  if (u1 < 1e-9 * Math.min(w0, w1)) {
    const S = Math.abs(Math.log(w1 / w0)) / rho, k = Math.sign(Math.log(w1 / w0));
    return { S, at: (s) => ({ u: 0, w: w0 * Math.exp(k * rho * s) }) };
  }
  const half = (wa, wb, sign) => {
    const b = (wb * wb - wa * wa + sign * rho ** 4 * u1 * u1) / (2 * wa * rho * rho * u1);
    return -Math.asinh(b);
  };
  const r0 = half(w0, w1, 1), r1 = -half(w1, w0, 1); // r1 from the far end
  const S = (r1 - r0) / rho;
  const uFrom = (wa, ra, s) => wa / (rho * rho) * (Math.cosh(ra) * Math.tanh(rho * s + ra) - Math.sinh(ra));
  const wFrom = (wa, ra, s) => wa * Math.cosh(ra) / Math.cosh(rho * s + ra);
  const rr0 = half(w1, w0, 1);   // reversed path parameters
  return {
    S, at: (s) => s <= S / 2 ? { u: uFrom(w0, r0, s), w: wFrom(w0, r0, s) }
      : { u: u1 - uFrom(w1, rr0, S - s), w: wFrom(w1, rr0, S - s) }
  };
}
let flight = null;
function flyTo(target, seconds) {
  const c0 = { focus: [...E.cam.focus], logD: E.cam.logD, yaw: E.cam.yaw, pitch: E.cam.pitch };
  const c1 = { focus: target.focus || c0.focus, logD: target.logD, yaw: target.yaw ?? c0.yaw, pitch: target.pitch ?? c0.pitch };
  const dvec = v3.sub(c1.focus, c0.focus), u1 = v3.len(dvec);
  const path = vanWijk(10 ** c0.logD, 10 ** c1.logD, u1);
  const dur = seconds ?? Math.max(0.9, Math.min(7, 0.35 * path.S + 0.6));
  flight = { c0, c1, dvec, u1, path, dur, t0: null };
  return dur;
}
function flightAt(f, t) {
  const x = Math.min(1, t / f.dur), e = x * x * (3 - 2 * x);
  const { u, w } = f.path.at(e * f.path.S);
  const k = f.u1 > 0 ? u / f.u1 : 0;
  return { focus: v3.add(f.c0.focus, v3.scale(f.dvec, k)), logD: Math.log10(w), yaw: f.c0.yaw + (f.c1.yaw - f.c0.yaw) * e, pitch: f.c0.pitch + (f.c1.pitch - f.c0.pitch) * e };
}
// zoom about a screen point: the world point under the cursor stays put
function zoomAt(px, py, factor) {
  const fs = E.frameState();
  const nx = (px / E.cssW) * 2 - 1, ny = 1 - (py / E.cssH) * 2;
  const dir = v3.norm(v3.add(v3.add(v3.scale(fs.r, nx / fs.fx), v3.scale(fs.u, ny / fs.fy)), fs.f));
  const P = v3.add(fs.eye, v3.scale(dir, fs.d / v3.dot(dir, fs.f)));   // on the focus plane
  E.cam.focus = v3.add(P, v3.scale(v3.sub(E.cam.focus, P), factor));
  E.cam.logD = Math.max(LOG_MIN, Math.min(LOG_MAX, E.cam.logD + Math.log10(factor)));
}
// pointer controls (mouse + touch): drag orbits, wheel / pinch zoom about the point, double-click flies
const ptr = new Map(); let pinch = 0;
canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); ptr.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
canvas.addEventListener('pointermove', (e) => {
  const p = ptr.get(e.pointerId); if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
  if (ptr.size === 1) { E.cam.yaw -= dx * 0.005; E.cam.pitch = Math.max(-1.5, Math.min(1.5, E.cam.pitch + dy * 0.005)); }
  else if (ptr.size === 2) {
    const [a, b] = [...ptr.values()], dd = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinch) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, pinch / dd);
    pinch = dd;
  }
});
const up = (e) => { ptr.delete(e.pointerId); pinch = 0; };
canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.clientX, e.clientY, Math.exp(e.deltaY * 0.002)); }, { passive: false });

// ------------------------------------------------------------- the loop --
let rafOn = q.get('raf') !== '0';
function tick(now) {
  if (flight) {
    flight.t0 ??= now;
    Object.assign(E.cam, flightAt(flight, (now - flight.t0) / 1000));
    if (now - flight.t0 >= flight.dur * 1000) flight = null;
  }
  const fs = E.render();
  updateHud(fs);
  if (rafOn) requestAnimationFrame(tick);
}
if (rafOn) requestAnimationFrame(tick);

// ---------------------------------------------------- measurement API --
function readFrame(step = 4) {
  const gl = E.gl, W = E.W, H = E.H, px = new Uint8Array(W * H * 4);
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const w = Math.floor(W / step), h = Math.floor(H / step), lum = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = ((y * step) * W + x * step) * 4; lum[y * w + x] = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; }
  return lum;
}
// GPU vs double-precision projection via transform feedback
function tfCapture(prog, setup, n, attr) {
  const gl = E.gl;
  gl.useProgram(prog.p);
  setup(prog);
  const out = gl.createBuffer();
  gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, out);
  gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, n * 16, gl.STREAM_READ);
  const tf = gl.createTransformFeedback();
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tf);
  gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, out);
  gl.enable(gl.RASTERIZER_DISCARD);
  gl.bindVertexArray(E.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, attr.buf);
  gl.enableVertexAttribArray(attr.loc);
  if (attr.int) gl.vertexAttribIPointer(attr.loc, attr.size, attr.type, 0, 0);
  else gl.vertexAttribPointer(attr.loc, attr.size, attr.type, false, 0, 0);
  gl.beginTransformFeedback(gl.POINTS);
  gl.drawArrays(gl.POINTS, 0, n);
  gl.endTransformFeedback();
  gl.disable(gl.RASTERIZER_DISCARD);
  gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
  gl.disableVertexAttribArray(attr.loc);
  const res = new Float32Array(n * 4);
  gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, out);
  gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, res);
  gl.deleteBuffer(out); gl.deleteTransformFeedback(tf);
  return res;
}
const f32 = (x) => Math.fround(x);
function mat4f(fs, unit) {
  // naive float32 MVP in `unit`-sized world units, with the eye translation inside (v118 style)
  const e = fs.eye.map((x) => x / unit);
  const R = [fs.r, fs.u, fs.f.map((x) => -x)];
  const m = new Float32Array(16);
  // view: rows R, translation -R*e ; projection: x*fx, y*fy, w = -z
  const P = [fs.fx, fs.fy];
  for (let row = 0; row < 3; row++) for (let c = 0; c < 3; c++) {
    const v = R[row][c];
    if (row < 2) m[c * 4 + row] = v * P[row];
    else m[c * 4 + 3] = -v;
  }
  const t = R.map((row) => -(row[0] * e[0] + row[1] * e[1] + row[2] * e[2]));
  m[12] = t[0] * P[0]; m[13] = t[1] * P[1]; m[15] = -t[2];
  return m;
}
function probe(c) {
  if (c.kind === 'lattice') { // snap the focus onto a lattice node: data exists only there
    c = { ...c, focus: c.focus.map((x, k) => (lat.origin[k] + Math.round((x / U.Mpc - lat.origin[k]) / lat.step) * lat.step) * U.Mpc) };
  }
  Object.assign(E.cam, { focus: c.focus, logD: c.logD, yaw: c.yaw ?? 0.6, pitch: c.pitch ?? 0.3 });
  let fs = E.frameState();
  const gl = E.gl, n = c.n || 400;
  // probe points around the focus, in the layer's own storage format
  const rr = (() => { let s = 12345; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; })();
  const ref = [], gpuIn = [], naiveIn = [];
  let kindProg, attr, setup;
  if (c.kind === 'lattice') {
    const fL = c.focus.map((x, k) => (x / U.Mpc - lat.origin[k]) / lat.step);
    const spread = Math.max(2, 3 * 10 ** c.logD / U.Mpc / lat.step);
    const qa = new Int16Array(n * 4);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) qa[4 * i + k] = Math.round(fL[k] + (rr() * 2 - 1) * spread * (i === 0 ? 0 : 1));
    for (let i = 0; i < n; i++) {
      const pM = [0, 1, 2].map((k) => (lat.origin[k] + qa[4 * i + k] * lat.step) * U.Mpc);
      ref.push(pM);
      naiveIn.push(...[0, 1, 2].map((k) => f32(lat.origin[k] + qa[4 * i + k] * lat.step))); // float32 world Mpc
    }
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, qa, gl.STATIC_DRAW);
    const eyeL = fs.eye.map((x, k) => (x / U.Mpc - lat.origin[k]) / lat.step), I = eyeL.map(Math.floor);
    kindProg = E.P.probeLat;
    attr = { buf: b, loc: kindProg.a.aQ, size: 4, type: gl.SHORT };
    setup = (P) => { E.setCommon(P, fs); gl.uniform3f(P.u.uEyeI, ...I); gl.uniform3f(P.u.uEyeF, eyeL[0] - I[0], eyeL[1] - I[1], eyeL[2] - I[2]); gl.uniform1f(P.u.uStepD, lat.step * U.Mpc / fs.d); };
    c.unit = U.Mpc;
  } else if (c.kind === 'int32') {
    // int32 lattice about c.origin with c.step metres per unit
    const fI = c.focus.map((x, k) => Math.round((x - c.origin[k]) / c.step));
    c = { ...c, focus: fI.map((v, k) => c.origin[k] + v * c.step) };
    Object.assign(E.cam, { focus: c.focus });
    const fs2 = E.frameState(); fs = fs2;
    const ia = new Int32Array(n * 3);
    const spread = Math.max(2, 3 * 10 ** c.logD / c.step);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) ia[3 * i + k] = fI[k] + Math.round((rr() * 2 - 1) * spread * (i === 0 ? 0 : 1));
    for (let i = 0; i < n; i++) { const p = [0, 1, 2].map((k) => c.origin[k] + ia[3 * i + k] * c.step); ref.push(p); naiveIn.push(...p.map((x) => f32(x / c.step))); }
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, ia, gl.STATIC_DRAW);
    const eyeL = fs2.eye.map((x, k) => (x - c.origin[k]) / c.step), I = eyeL.map(Math.floor);
    kindProg = E.P.probeI32;
    attr = { buf: b, loc: kindProg.a.aI, size: 3, type: gl.INT, int: true };
    setup = (P) => { E.setCommon(P, fs2); gl.uniform3i(P.u.uEyeI32, I[0], I[1], I[2]); gl.uniform3f(P.u.uEyeF, eyeL[0] - I[0], eyeL[1] - I[1], eyeL[2] - I[2]); gl.uniform1f(P.u.uStepD, c.step / fs2.d); };
    c.unit = c.step;
  } else {
    // float chunk: origin (double) and unit as the layer would store them
    const loc = new Float32Array(n * 3);
    const fLoc = v3.scale(v3.sub(c.focus, c.origin), 1 / c.unit);
    const spread = 3 * 10 ** c.logD / c.unit;
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) loc[3 * i + k] = f32(fLoc[k] + (rr() * 2 - 1) * spread * (i === 0 ? 0 : 1));
    for (let i = 0; i < n; i++) {
      const p = [0, 1, 2].map((k) => c.origin[k] + loc[3 * i + k] * c.unit);
      ref.push(p);
      naiveIn.push(...p.map((x) => f32(x / c.unit)));
    }
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, loc, gl.STATIC_DRAW);
    kindProg = E.P.probeFlt;
    attr = { buf: b, loc: kindProg.a.aP, size: 3, type: gl.FLOAT };
    const { T, S } = E.chunkTS(fs, c.origin, c.unit);
    setup = (P) => { E.setCommon(P, fs); gl.uniform3f(P.u.uT, ...T); gl.uniform1f(P.u.uS, S); };
  }
  const gpu = tfCapture(kindProg, setup, n, attr);
  // naive (one float32 world frame in the layer unit, eye translation inside the matrix)
  const nb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, nb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(naiveIn), gl.STATIC_DRAW);
  const mvp = mat4f(fs, c.unit);
  const naive = tfCapture(E.P.probeNaive, (P) => gl.uniformMatrix4fv(P.u.uMvp, false, mvp), n, { buf: nb, loc: E.P.probeNaive.a.aP, size: 3, type: gl.FLOAT });
  const toPx = (cl, i) => ({ x: (cl[4 * i] / cl[4 * i + 3] * 0.5 + 0.5) * E.cssW, y: (0.5 - cl[4 * i + 1] / cl[4 * i + 3] * 0.5) * E.cssH, w: cl[4 * i + 3] });
  let eG = [], eN = [], inView = 0;
  for (let i = 0; i < n; i++) {
    const p = E.project(fs, ref[i]);
    if (!p || p.x < -E.cssW || p.x > 2 * E.cssW || p.y < -E.cssH || p.y > 2 * E.cssH) continue;
    inView++;
    const g = toPx(gpu, i), m = toPx(naive, i);
    eG.push(Math.hypot(g.x - p.x, g.y - p.y));
    eN.push(Number.isFinite(m.x) && m.w > 0 ? Math.hypot(m.x - p.x, m.y - p.y) : 1e9);
  }
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1] ?? 0; };
  return { inView, rteMax: Math.max(0, ...eG), rteMed: med(eG), naiveMax: Math.max(0, ...eN), naiveMed: med(eN), gpuFirst: toPx(gpu, 0), refFirst: E.project(fs, ref[0]) };
}
// wobble: orbit in tiny steps, compare GPU motion with exact motion
function wobble(c, steps = 40, dyaw = 2e-5) {
  let worst = 0, worstNaive = 0, prev = null;
  for (let s = 0; s < steps; s++) {
    const r = probe({ ...c, yaw: (c.yaw ?? 0.6) + s * dyaw, n: 1 });
    if (prev && r.refFirst && r.gpuFirst) {
      // the first probe point sits exactly at the focus (a galaxy / star / surface point)
      worst = Math.max(worst, Math.abs((r.gpuFirst.x - prev.g.x) - (r.refFirst.x - prev.r.x)), Math.abs((r.gpuFirst.y - prev.g.y) - (r.refFirst.y - prev.r.y)));
    }
    if (r.refFirst) prev = { g: r.gpuFirst, r: r.refFirst };
  }
  return { wobblePx: worst };
}
// z-fighting: draw opaque bodies + lines in forward and reversed order; any
// pixel that differs is an ordering (depth) failure.
function zfight(mode) {
  E.opts.depthMode = mode;
  const opaque = E.layers.filter((L) => L.opaque || L.lines);
  const others = E.layers.filter((L) => !(L.opaque || L.lines));
  const run = (order) => {
    E.layers = [...others, ...order];
    const fs = E.frameState(); E.fs = fs;
    const gl = E.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, E.W, E.H);
    gl.bindVertexArray(E.vao);
    gl.clearColor(0, 0, 0, 1); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND);
    E.pxScale = E.dpr;
    for (const L of order) L.opaque?.(E, fs);
    gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    for (const L of order) L.lines?.(E, fs);
    gl.depthMask(true);
    return readFrame(1);
  };
  const a = run(opaque), b = run([...opaque].reverse());
  E.layers = [...others.filter((L) => !opaque.includes(L))];
  // restore original order
  E.layers = window.__layersOrig;
  let diff = 0, lit = 0;
  for (let i = 0; i < a.length; i++) { if (a[i] > 4 || b[i] > 4) lit++; if (Math.abs(a[i] - b[i]) > 24) diff++; }
  E.opts.depthMode = 0;
  return { differing: diff, litPixels: lit };
}
window.__layersOrig = [...E.layers];

window.proto = {
  E, scene, LADDER, U, cosmo, stats, decodeMs,
  counts: { desi: desi.count, fill: fill?.count || 0, local: local.count },
  setCam(c) { Object.assign(E.cam, c); },
  setOpts(o) { Object.assign(E.opts, o); },
  render(instant = true) { E.expoInstant = instant; const fs = E.render(); updateHud(fs, instant); E.expoInstant = false; return fs; },
  timed(n = 5) { const t = []; for (let i = 0; i < n; i++) t.push(E.timedRender()); t.sort((a, b) => a - b); updateHud(E.fs, true); return { med: t[t.length >> 1], min: t[0], points: E.stats.points, perLayer: { ...E.stats.perLayer } }; },
  readFrame, probe, wobble, zfight,
  flyTo, flightAt: (t) => flight && flightAt(flight, t), clearFlight: () => { flight = null; },
  setFlight(target, seconds) { const d = flyTo(target, seconds); const f = flight; flight = null; return { dur: d, at: (t) => flightAt(f, t), S: f.path.S }; },
  zoomAt, stopRaf() { rafOn = false; }
};
window.protoReady = true;
document.body.classList.add('ready');
