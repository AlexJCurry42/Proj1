// Drives the prototype in headless Chromium (SwiftShader WebGL2) and writes
// screenshots + measurements to out/. Usage:
//   node run.mjs smoke | decades | precision | zfight | sweep | web | journey | devices | all
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = process.env.REPO || '/home/user/Proj1/.claude/worktrees/agent-a4a3140e843691d40';
const OUT = path.join(HERE, 'out');
await mkdir(OUT, { recursive: true });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.bin': 'application/octet-stream' };
const srv = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html';
    const root = p.startsWith('/repo/') ? REPO : HERE;
    if (p.startsWith('/repo/')) p = p.slice(5);
    const file = path.join(root, p);
    if (path.relative(root, file).startsWith('..')) throw new Error('outside');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch (e) { res.writeHead(404); res.end('nf'); }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${srv.address().port}`;
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--max-old-space-size=6000'] });

const PHONE = { width: 390, height: 844, dpr: 2 };
const TABLET = { width: 820, height: 1180, dpr: 2 };
const DESKTOP = { width: 1440, height: 900, dpr: 1 };
async function open(vp = PHONE, params = '') {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.dpr });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${BASE}/?raf=0${params}`);
  await page.waitForFunction(() => window.protoReady || document.body.dataset.err, null, { timeout: 300000 }).catch(() => {});
  if (errors.length) console.log('page errors:', errors.slice(0, 5));
  return { ctx, page, errors };
}
const log = [];
const note = (s) => { console.log(s); log.push(s); };

// Camera stops, one per decade of camera distance (log10 metres).
const DECADES = [];
for (let e = 7; e <= 27; e++) DECADES.push(e + (e === 27 ? 0 : 0.0));

async function shot(page, name, cam) {
  await page.evaluate((c) => { window.proto.setCam(c); for (let i = 0; i < 4; i++) window.proto.render(); }, cam);
  await page.screenshot({ path: path.join(OUT, name) });
}

const what = process.argv[2] || 'smoke';

if (what === 'smoke' || what === 'all') {
  const { ctx, page } = await open();
  const info = await page.evaluate(() => ({ counts: window.proto.counts, decodeMs: window.proto.decodeMs, halfFloat: window.proto.E.halfFloat }));
  note(`smoke: ${JSON.stringify(info)}`);
  await shot(page, 'smoke-earth.png', { focus: [0, 0, 0], logD: 7.4, yaw: 0.6, pitch: 0.3 });
  await shot(page, 'smoke-web.png', { focus: [0, 0, 0], logD: 26.2, yaw: 0.6, pitch: 0.3 });
  await ctx.close();
}

if (what === 'decades' || what === 'all') {
  const { ctx, page } = await open();
  const rows = [];
  for (const e of DECADES) {
    const cam = { focus: [0, 0, 0], logD: e === 7 ? 7.25 : e, yaw: 0.6, pitch: 0.3 };
    await page.evaluate((c) => window.proto.setCam(c), cam);
    const t = await page.evaluate(() => window.proto.timed(5));
    await page.screenshot({ path: path.join(OUT, `decade-${String(e).padStart(2, '0')}.png`) });
    const hud = await page.evaluate(() => ({ bar: document.getElementById('bartext').textContent, r1: document.getElementById('read1').textContent, r2: document.getElementById('read2').textContent, labels: [...document.querySelectorAll('.lab')].filter((l) => l.style.display !== 'none' && +l.style.opacity > 0.5).map((l) => l.textContent) }));
    rows.push({ logD: cam.logD, ms: +t.med.toFixed(1), points: t.points, perLayer: t.perLayer, ...hud });
    note(`decade 1e${e} m: ${t.med.toFixed(1)} ms, ${t.points} pts, bar "${hud.bar}", labels: ${hud.labels.join(' | ')}`);
  }
  await writeFile(path.join(OUT, 'decades.json'), JSON.stringify(rows, null, 1));
  await ctx.close();
}

if (what === 'web' || what === 'all') {
  const ONLY = (process.env.VARIANTS || '').split(',').filter(Boolean);
  const { ctx, page } = await open();
  const views = {
    whole: { focus: [0, 0, 0], logD: 26.15, yaw: 0.6, pitch: 0.3 },
    gpc: { focus: [0, 0, 0], logD: 25.55, yaw: 0.6, pitch: 0.3 },
    // inside DESI's northern footprint, ~600 Mpc out (dense bright-galaxy sample)
    region: await page.evaluate(() => ({ focus: (() => { const a = 185 * Math.PI / 180, b = 32 * Math.PI / 180, r = 600 * window.proto.U.Mpc; return [r * Math.cos(b) * Math.cos(a), r * Math.cos(b) * Math.sin(a), r * Math.sin(b)]; })(), logD: 24.95, yaw: 1.2, pitch: 0.25 })),
    local: { focus: (() => { const a = 150 * Math.PI / 180, b = -20 * Math.PI / 180, r = 140 * 3.0856775814913673e22; return [r * Math.cos(b) * Math.cos(a), r * Math.cos(b) * Math.sin(a), r * Math.sin(b)]; })(), logD: 24.75, yaw: 1.2, pitch: 0.25 },
    close: await page.evaluate(() => ({ focus: (() => { const a = 185 * Math.PI / 180, b = 32 * Math.PI / 180, r = 600 * window.proto.U.Mpc; return [r * Math.cos(b) * Math.cos(a), r * Math.cos(b) * Math.sin(a), r * Math.sin(b)]; })(), logD: 24.35, yaw: 1.2, pitch: 0.25 }))
  };
  const variants = {
    'a-v118': { tone: 0, sel: 0, slab: 0, colorMode: 0, realOnly: false },
    'b-hdr': { tone: 1, sel: 0, slab: 0, colorMode: 0, realOnly: false },
    'c-hdr-sel': { tone: 1, sel: 1, slab: 0, colorMode: 0, realOnly: false },
    'd-hdr-sel-slab': { tone: 1, sel: 1, slab: 0.12, colorMode: 0, realOnly: false },
    'e-slab-colour': { tone: 1, sel: 1, slab: 0.12, colorMode: 1, realOnly: false },
    'f-real-only': { tone: 1, sel: 1, slab: 0.12, colorMode: 0, realOnly: true },
    'g-slab-thin': { tone: 1, sel: 0, slab: 0.05, slabFloor: 0.04, colorMode: 0, realOnly: false },
    'i-splat4-slab': { tone: 1, sel: 0, slab: 0.08, slabFloor: 0.05, colorMode: 0, realOnly: false, splat: 4 },
    'j-splat8-slab': { tone: 1, sel: 0, slab: 0.08, slabFloor: 0.05, colorMode: 0, realOnly: false, splat: 8 },
    'k-local-splat6': { tone: 1, sel: 0, slab: 0.06, slabFloor: 0.04, colorMode: 0, realOnly: false, splat: 6, only: 'local' },
    'l-default-auto': { tone: 1, sel: 0, slab: 0.15, slabFloor: 0.25, colorMode: 0, realOnly: false, splat: 'auto' },
    'm-slice-auto': { tone: 1, sel: 0, slab: 0.05, slabFloor: 0.04, colorMode: 0, realOnly: false, splat: 'auto' },
    'n-slice-auto-real': { tone: 1, sel: 0, slab: 0.05, slabFloor: 0.04, colorMode: 0, realOnly: true, splat: 'auto' },
    'h-local-only-thin': { tone: 1, sel: 0, slab: 0.05, slabFloor: 0.04, colorMode: 0, realOnly: false, only: 'local' }
  };
  for (const [vn, cam] of Object.entries(views)) {
    for (const [name, o] of Object.entries(variants)) {
      if (ONLY.length && !ONLY.some((v) => name.startsWith(v))) continue;
      await page.evaluate((x) => { window.proto.setOpts({ only: null, slabFloor: 0.12, splat: 1, ...x }); }, o);
      await shot(page, `web-${vn}-${name}.png`, cam);
    }
  }
  await ctx.close();
}

if (what === 'precision' || what === 'all') {
  const { ctx, page } = await open();
  const res = await page.evaluate(() => {
    const { U, scene } = window.proto;
    const R = (ra, dec, d) => { const a = ra * Math.PI / 180, b = dec * Math.PI / 180; return [d * Math.cos(b) * Math.cos(a), d * Math.cos(b) * Math.sin(a), d * Math.sin(b)]; };
    const sun = scene.sunPos, moon = scene.moonPos;
    const desiGal = R(185, 32, 3000 * U.Mpc);   // a galaxy ~10 billion ly out
    const m31 = R(10.685, 41.269, 0.765 * U.Mpc);
    const proxima = (() => { const p = R(217.429, -62.680, 1.302 * U.pc); return [p[0] + sun[0], p[1] + sun[1], p[2] + sun[2]]; })();
    const cases = [];
    // focus, the layer's storage (float chunk origin+unit, or lattice), and the zoom
    for (let e = 7; e <= 9; e++) cases.push({ name: `Earth surface, d=1e${e}`, kind: 'float', focus: [6.371e6, 0, 0], origin: [0, 0, 0], unit: 6.371e6, logD: e });
    cases.push({ name: 'Moon surface, d=1e7', kind: 'float', focus: [moon[0] + 1.7374e6, moon[1], moon[2]], origin: moon, unit: 1.7374e6, logD: 7 });
    // Earth's orbit line seen at Earth: chunked arc (origin <= 1/32 orbit away, unit AU/1000) vs one whole-orbit chunk
    cases.push({ name: 'Earth-orbit line at Earth, chunked arc, d=1e7', kind: 'float', focus: [0, 0, 0], origin: [0.19 * U.AU, 0, 0], unit: U.AU / 1000, logD: 7 });
    cases.push({ name: 'Earth-orbit line at Earth, ONE chunk at Sun, d=1e7', kind: 'float', focus: [0, 0, 0], origin: sun, unit: U.AU, logD: 7 });
    for (let e = 10; e <= 13; e++) cases.push({ name: `Solar System (orbits, AU about Sun), d=1e${e}`, kind: 'float', focus: [0, 0, 0], origin: sun, unit: U.AU, logD: e });
    for (let e = 14; e <= 17; e++) cases.push({ name: `Proxima (stars, pc about Sun), d=1e${e}`, kind: 'float', focus: proxima, origin: sun, unit: U.pc, logD: e });
    for (let e = 11; e <= 13; e++) cases.push({ name: `Proxima (stars, FLOAT pc about Sun), d=1e${e}`, kind: 'float', focus: proxima, origin: sun, unit: U.pc, logD: e });
    for (let e = 11; e <= 17; e += 2) cases.push({ name: `Proxima (stars, INT32 lattice 1e-7 pc), d=1e${e}`, kind: 'int32', focus: proxima, origin: sun, step: 1e-7 * U.pc, logD: e });
    cases.push({ name: 'Earth-orbit line at Earth, INT32 (0.01 AU... 1e-5 AU step), d=1e7', kind: 'int32', focus: [0, 0, 0], origin: sun, step: 1e-5 * U.AU, logD: 7 });
    for (const e of [19, 21, 24, 26]) cases.push({ name: `Whole-universe INT32 lattice (7 pc step), DESI gal, d=1e${e}`, kind: 'int32', focus: desiGal, origin: [0, 0, 0], step: 2.1e17, logD: e });
    for (let e = 18; e <= 21; e++) cases.push({ name: `Galactic centre (MW model, kpc about Sun), d=1e${e}`, kind: 'float', focus: scene.gcPos, origin: sun, unit: U.kpc, logD: e });
    cases.push({ name: 'Andromeda disc (kpc about M31), d=1e19', kind: 'float', focus: m31, origin: m31, unit: U.kpc, logD: 19 });
    cases.push({ name: 'Andromeda (Local Group, kpc about Earth), d=1e20', kind: 'float', focus: m31, origin: [0, 0, 0], unit: U.kpc, logD: 20 });
    for (let e = 20; e <= 27; e++) cases.push({ name: `DESI galaxy 3,000 Mpc out (lattice), d=1e${e}`, kind: 'lattice', focus: desiGal, logD: e });
    for (let e = 22; e <= 27; e += 5) cases.push({ name: `Earth-centred web (lattice), d=1e${e}`, kind: 'lattice', focus: [0, 0, 0], logD: e });
    return cases.map((c) => ({ name: c.name, ...window.proto.probe(c), ...window.proto.wobble(c) }));
  });
  for (const r of res) note(`${r.name.padEnd(58)} in view ${String(r.inView).padStart(3)} | RTE max ${r.rteMax.toExponential(2)} px  wobble ${r.wobblePx.toExponential(2)} px | naive max ${r.naiveMax.toExponential(2)} px`);
  await writeFile(path.join(OUT, 'precision.json'), JSON.stringify(res, null, 1));
  await ctx.close();
}

if (what === 'zfight' || what === 'all') {
  const { ctx, page } = await open();
  const cams = await page.evaluate(() => {
    const { scene } = window.proto;
    const sat = window.proto.E.layers.find((l) => l.name === 'saturn');
    const out = [];
    for (let e = 7; e <= 27; e++) out.push({ name: `focus Earth d=1e${e}`, cam: { focus: [0, 0, 0], logD: e === 7 ? 7.1 : e, yaw: 0.6, pitch: 0.3 } });
    out.push({ name: 'Saturn + rings close', cam: { focus: sat.pos, logD: 8.4, yaw: 0.9, pitch: 0.15 } });
    out.push({ name: 'Saturn + rings, ring plane edge-on', cam: { focus: sat.pos, logD: 8.4, yaw: 0.9, pitch: 0.0 } });
    // Moon behind Earth, looking from beyond Earth along the Earth-Moon line
    const m = scene.moonPos, l = Math.hypot(...m), u = m.map((x) => -x / l);
    out.push({ name: 'Moon behind Earth, d=1e9 from Earth', cam: { focus: [0, 0, 0], logD: 9, yaw: Math.atan2(u[1], u[0]), pitch: Math.asin(u[2]) } });
    out.push({ name: 'Moon orbit line passing behind Earth', cam: { focus: [0, 0, 0], logD: 8.0, yaw: Math.atan2(u[1], u[0]) + 0.02, pitch: Math.asin(u[2]) + 0.05 } });
    return out;
  });
  for (const c of cams) {
    const r = await page.evaluate((cam) => { window.proto.setCam(cam); return { log: window.proto.zfight(0), std: (window.proto.E.stdNear = 1e-3, window.proto.E.stdFar = 1e21, window.proto.zfight(1)) }; }, c.cam);
    note(`zfight ${c.name.padEnd(40)} log-depth differing px ${r.log.differing} / lit ${r.log.litPixels} | standard(n=1e-3d,f=1e21d) differing ${r.std.differing}`);
    if (/Saturn|Moon/.test(c.name)) { await page.evaluate((cam) => { window.proto.setCam(cam); window.proto.render(); }, c.cam); await page.screenshot({ path: path.join(OUT, `zfight-${c.name.replace(/[^a-z0-9]+/gi, '-')}.png`) }); }
  }
  await ctx.close();
}

// Continuous zoom Earth -> edge with a slow orbit: per-frame image change and
// mean brightness. A pop is a frame-to-frame change far above its neighbours.
if (what === 'sweep' || what === 'all') {
  const { ctx, page } = await open(PHONE);
  const N = +(process.env.SWEEP_N || 480);
  const rows = await page.evaluate(async (N) => {
    const out = []; let prev = null;
    window.proto.render(true);
    for (let i = 0; i < N; i++) {
      const t = i / (N - 1);
      window.proto.setCam({ focus: [0, 0, 0], logD: 7.1 + t * 20.1, yaw: 0.6 + t * 0.8, pitch: 0.3 });
      window.proto.E.expoInstant = false;
      window.proto.E.lastExpoT = performance.now() - 16.7;   // simulate 60 fps for the exposure smoothing
      const t0 = performance.now();
      window.proto.render(false);
      const lum = window.proto.readFrame(4);
      const ms = performance.now() - t0;
      let mean = 0, diff = 0;
      for (let k = 0; k < lum.length; k++) { mean += lum[k]; if (prev) diff += Math.abs(lum[k] - prev[k]); }
      out.push({ logD: 7.1 + t * 20.1, mean: mean / lum.length, diff: prev ? diff / lum.length : 0, ms, pts: window.proto.E.stats.points });
      prev = lum;
    }
    return out;
  }, N);
  // pop score: diff relative to the median of its +-8 neighbours
  for (let i = 0; i < rows.length; i++) {
    const nb = rows.slice(Math.max(1, i - 8), Math.min(rows.length, i + 9)).map((r) => r.diff).sort((a, b) => a - b);
    rows[i].pop = rows[i].diff / Math.max(0.05, nb[nb.length >> 1]);
  }
  const worst = [...rows].sort((a, b) => b.pop - a.pop).slice(0, 8);
  note(`sweep ${N} frames over 20.1 decades: max mean-|dL| per frame ${Math.max(...rows.map((r) => r.diff)).toFixed(2)} (0-255), worst pop ratios: ${worst.map((r) => `${r.pop.toFixed(1)}@1e${r.logD.toFixed(2)}`).join(', ')}`);
  await writeFile(path.join(OUT, 'sweep.json'), JSON.stringify(rows));
  await ctx.close();
}

if (what === 'devices' || what === 'all') {
  for (const [vn, vp] of [['tablet', TABLET], ['desktop', DESKTOP]]) {
    const { ctx, page } = await open(vp);
    for (const e of [7.25, 9, 13, 17, 21, 23, 25.6, 27]) {
      await page.evaluate((c) => window.proto.setCam(c), { focus: [0, 0, 0], logD: e, yaw: 0.6, pitch: 0.3 });
      const t = await page.evaluate(() => window.proto.timed(3));
      await page.screenshot({ path: path.join(OUT, `${vn}-${String(e).replace('.', '_')}.png`) });
      note(`${vn} 1e${e}: ${t.med.toFixed(1)} ms ${t.points} pts`);
    }
    await ctx.close();
  }
}

if (what === 'journey' || what === 'all') {
  const { ctx, page } = await open();
  // A guided-journey leg Earth -> Andromeda -> a DESI region -> back to Earth, sampled
  const legs = await page.evaluate(() => {
    const { U } = window.proto;
    const R = (ra, dec, d) => { const a = ra * Math.PI / 180, b = dec * Math.PI / 180; return [d * Math.cos(b) * Math.cos(a), d * Math.cos(b) * Math.sin(a), d * Math.sin(b)]; };
    return [{ name: 'earth-to-m31', from: { focus: [0, 0, 0], logD: 7.3 }, to: { focus: R(10.685, 41.269, 0.765 * U.Mpc), logD: 20.0 } },
      { name: 'm31-to-desi', from: { focus: R(10.685, 41.269, 0.765 * U.Mpc), logD: 20.0 }, to: { focus: R(185, 32, 600 * U.Mpc), logD: 24.6 } },
      { name: 'desi-to-earth', from: { focus: R(185, 32, 600 * U.Mpc), logD: 24.6 }, to: { focus: [0, 0, 0], logD: 7.3 } }];
  });
  for (const leg of legs) {
    const samples = await page.evaluate((leg) => {
      window.proto.setCam({ ...leg.from, yaw: 0.6, pitch: 0.3 });
      const f = window.proto.setFlight(leg.to);
      const out = [];
      for (let i = 0; i <= 60; i++) { const c = f.at(f.dur * i / 60); out.push({ t: f.dur * i / 60, logD: c.logD, focusDist: Math.hypot(...c.focus) }); }
      const end = f.at(f.dur);
      return { dur: f.dur, S: f.S, out, endErr: Math.hypot(end.focus[0] - leg.to.focus[0], end.focus[1] - leg.to.focus[1], end.focus[2] - leg.to.focus[2]) / 10 ** leg.to.logD };
    }, leg);
    // speed in screen terms: change of log10(d) per second and focus motion in view-widths per second
    let maxRate = 0;
    for (let i = 1; i < samples.out.length; i++) {
      const a = samples.out[i - 1], b = samples.out[i];
      const pan = Math.abs(b.focusDist - a.focusDist) / 10 ** Math.min(a.logD, b.logD) / (b.t - a.t);
      maxRate = Math.max(maxRate, pan);
    }
    note(`journey ${leg.name}: ${samples.dur.toFixed(2)} s (path length S=${samples.S.toFixed(1)}), arrival error ${samples.endErr.toExponential(1)} view-widths, peak pan ${maxRate.toFixed(2)} view-distances/s, logD ${samples.out.map((o) => o.logD.toFixed(1)).filter((_, i) => i % 10 === 0).join(' > ')}`);
    for (const k of [0.25, 0.5, 0.75]) {
      await page.evaluate(([leg, k]) => { window.proto.setCam({ ...leg.from, yaw: 0.6, pitch: 0.3 }); const f = window.proto.setFlight(leg.to); window.proto.setCam(f.at(f.dur * k)); for (let i = 0; i < 4; i++) window.proto.render(); }, [leg, k]);
      await page.screenshot({ path: path.join(OUT, `journey-${leg.name}-${k * 100}.png`) });
    }
  }
  await ctx.close();
}

if (what === 'frames') {
  const { ctx, page } = await open(PHONE);
  const list = (process.env.FRAMES || '26.847,26.898').split(',').map(Number);
  for (const lg of list) {
    const t = (lg - 7.1) / 20.1;
    await page.evaluate((c) => { window.proto.setCam(c); for (let i = 0; i < 6; i++) window.proto.render(); }, { focus: [0, 0, 0], logD: lg, yaw: 0.6 + t * 0.8, pitch: 0.3 });
    const st = await page.evaluate(() => ({ e: window.proto.E.groupEnergy, m: window.proto.E.webMean }));
    note(`frame ${lg}: ${JSON.stringify(st)}`);
    await page.screenshot({ path: path.join(OUT, `frame-${lg}.png`) });
  }
  await ctx.close();
}

await writeFile(path.join(OUT, `log-${what}.txt`), log.join('\n'));
await browser.close();
srv.close();
