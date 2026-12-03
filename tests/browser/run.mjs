// Project Planetarium — browser regression suite. Runs the REAL app against
// the REAL bundled Aladin Lite engine in headless Chromium or WebKit,
// covering the behavior the unit tests can't see: boot and the boot cover,
// the sky actually painting, rail and watchdog failover, catalogue
// failover, lazy layers, flights, the 3-D mode, the map of the universe
// (js/universe/: precision, layers, the mode), red-light mode,
// accessibility, and the service worker. Survey and catalogue hosts are
// answered by routed fakes (routeSky and friends), so the suite runs the
// same offline, in CI and during a real upstream outage. Most scenarios
// began life as a bug the unit suite missed.
//
// Run: `node tests/browser/run.mjs`
//   needs: playwright (CI: `npm i --no-save playwright`) and a browser
//   (CI: `npx playwright install --with-deps chromium` or `webkit`). The
//   sky engine is bundled with the app (js/vendor/aladin/), so no download.
// Env overrides: PLAYWRIGHT_MODULE, CHROME_PATH, and BROWSER_ENGINE
//   (chromium | webkit — webkit is the closest CI proxy for iOS Safari,
//   the platform where every audio/gesture bug in this app's history
//   actually lived; see docs/DEVICE-CHECKLIST.md for the on-device pass).

import { createServer } from 'node:http';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { readFile, mkdir, rm, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SURVEYS } from '../../js/surveys.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CACHE = path.join(ROOT, 'tests/browser/.cache');

// The Deep sky badge, computed from the data files with the app's own
// dedup rule (js/catalogs.js: curated id + Messier's NGC cross-id) — a
// hard-coded snapshot went stale every time the monthly OpenNGC refresh
// landed, reddening the next unrelated push.
const _mn = JSON.parse(await readFile(path.join(ROOT, 'data/messier_ngc.json'), 'utf8'));
const _curated = [..._mn.messier, ..._mn.ngc_ic];
const _ids = new Set(_curated.flatMap((o) => [o.id, o.ngc].filter(Boolean)
  .map((s) => String(s).replace(/\s+/g, '').toUpperCase())));
const DEEP_COUNT = _curated.length +
  JSON.parse(await readFile(path.join(ROOT, 'data/ngc_full.json'), 'utf8'))
    .objects.filter(([n]) => !_ids.has(String(n).replace(/\s+/g, '').toUpperCase())).length;

// ---- locate playwright + chromium (CI installs them; the dev sandbox has
// them preinstalled at fixed paths) ----
async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    'playwright',
    '/opt/node22/lib/node_modules/playwright/index.mjs'
  ].filter(Boolean);
  for (const c of candidates) {
    try { return await import(c); } catch (err) { /* next */ }
  }
  throw new Error('playwright not found — npm i --no-save playwright');
}
function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  return undefined; // let playwright resolve its own managed chromium
}

// ---- fixture ----
// The engine is BUNDLED with the app (js/vendor/aladin/), so the fixture is
// simply the production page: no download, no tag surgery, and the suite
// exercises the exact engine build every user runs. The engine-test.html
// name is kept so scenario URLs stay stable.
async function prepareFixture() {
  await mkdir(CACHE, { recursive: true });
  await copyFile(path.join(ROOT, 'index.html'), path.join(CACHE, 'engine-test.html'));
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv', '.txt': 'text/plain', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
// Knobs for the service-worker scenarios (the server runs in this process):
//   down   — every request is dropped (the connection is destroyed): offline
//   delay  — pathname -> ms before answering (a weak signal)
//   body   — pathname -> replacement body (a deploy, or a changed data file)
//   hits   — pathname -> requests seen (a 304 counts too)
// Every response carries an ETag, and a matching If-None-Match gets a 304,
// the way GitHub Pages answers.
const SRV = { down: false, delay: {}, body: {}, hits: {} };
const resetServer = () => { SRV.down = false; SRV.delay = {}; SRV.body = {}; SRV.hits = {}; };
function startServer() {
  return new Promise((resolve) => {
    const srv = createServer(async (req, res) => {
      try {
        let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        const asked = p;
        SRV.hits[asked] = (SRV.hits[asked] || 0) + 1;
        if (SRV.down) { req.socket.destroy(); return; }
        if (SRV.delay[asked]) await new Promise((r) => setTimeout(r, SRV.delay[asked]));
        if (p === '/' || p === '/engine-test.html') p = '/tests/browser/.cache/engine-test.html';
        const file = path.join(ROOT, p);
        // Boundary-safe containment: a bare startsWith(ROOT) also matches a
        // sibling like ROOT + '-secret'. path.relative rejects '..' escapes
        // and absolute re-roots (loopback test tool, but do it right).
        const rel = path.relative(ROOT, file);
        if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('traversal');
        const body = SRV.body[asked] != null ? Buffer.from(SRV.body[asked]) : await readFile(file);
        const etag = `"${createHash('sha1').update(body).digest('hex').slice(0, 16)}"`;
        if (req.headers['if-none-match'] === etag) { res.writeHead(304, { etag }); res.end(); return; }
        res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', etag });
        res.end(body);
      } catch (err) {
        res.writeHead(404);
        res.end('not found');
      }
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

// ---- tiny harness ----
let passed = 0;
const failures = [];
// Software-rendered WebKit occasionally loses its renderer under heavy
// canvas/WebGL load — every later protocol call then reports a closed
// target — and under the same pressure can fail the engine's wasm INIT on
// a fresh page ("engine never booted", with webgl2 reporting fine). Both
// are environment crashes, not product regressions, so ONLY those
// signatures earn one fresh-context retry; assertion failures never do —
// and a genuine boot regression still fails deterministically on retry.
const CRASH_RE = /Target (page|crashed)|context or browser has been closed|engine never booted/i;
// Up to TWO fresh-context retries: under heavy memory pressure a
// software-rendered WebKit runner can crash the SAME scenario on
// back-to-back attempts (observed 2026-07-25). Assertion failures never
// retry, so a real regression still fails deterministically.
const MAX_CRASH_RETRIES = 2;
// SCENARIOS=<regex> runs only the scenarios whose name matches (local
// iteration; CI runs everything).
const ONLY = process.env.SCENARIOS ? new RegExp(process.env.SCENARIOS, 'i') : null;
let skipped = 0;
async function scenario(name, fn) {
  if (ONLY && !ONLY.test(name)) { skipped++; return; }
  for (let attempt = 1; ; attempt++) {
    try {
      await fn();
      passed++;
      console.log(`  ok  ${name}${attempt > 1 ? ` (after ${attempt - 1} renderer-crash retr${attempt > 2 ? 'ies' : 'y'})` : ''}`);
      return;
    } catch (err) {
      if (attempt <= MAX_CRASH_RETRIES && CRASH_RE.test(err.message)) {
        console.warn(`  retry ${name} (${attempt}/${MAX_CRASH_RETRIES}) — renderer crashed: ${err.message.slice(0, 100)}`);
        continue;
      }
      failures.push(name);
      console.error(`FAIL  ${name}\n      ${err.message}`);
      await debugDump(name);
      return;
    }
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
// DEBUG_SKY=<dir>: on a failure, print the page's console tail and the
// engine's layer stack, and save a screenshot there. Off by default.
let lastPage = null;
async function debugDump(name) {
  const dir = process.env.DEBUG_SKY;
  if (!dir || !lastPage || lastPage.isClosed()) return;
  try {
    const layers = await lastPage.evaluate(() => {
      const a = window.__aladin;
      return (a?.getStackLayers() || []).map((n) => {
        const l = a.view.imageLayers.get(n);
        return [n, l?.url, l?.getOpacity?.()];
      });
    });
    console.error(`      layers: ${JSON.stringify(layers)}`);
    console.error(`      console: ${lastPage.__console.slice(-15).join('\n               ')}`);
    await mkdir(dir, { recursive: true });
    await lastPage.screenshot({ path: path.join(dir, name.replace(/[^a-z0-9]+/gi, '_').slice(0, 60) + '.png') });
  } catch (err) { console.error(`      (debug dump failed: ${err.message})`); }
}

// Shared page bootstrap: engine hook + error collection.
const INIT = () => {
  let _A;
  Object.defineProperty(window, 'A', {
    configurable: true,
    get() { return _A; },
    set(v) {
      _A = v;
      const o = v.aladin.bind(v);
      v.aladin = (...a) => { const x = o(...a); window.__aladin = x; return x; };
      const oc = v.catalog?.bind(v);
      if (oc) { window.__cats = []; v.catalog = (op) => { const c = oc(op); window.__cats.push(c); return c; }; }
    }
  });
};
// Blanket-ignore network noise: the bundled engine's survey fetches fail
// loudly on offline/CI-degraded networks, and stack-based attribution of
// bare fetch errors proved flaky under real conditions (async stacks can
// thread engine failures through app frames; WebKit omits stacks
// entirely). App-side fetch bugs are covered by behavior asserts instead.
// Network noise from the VENDORED ENGINE's own third-party survey fetches,
// which this sandbox cannot reach. The last two are WebKit's wording for
// the same blocked cross-origin request that Chromium reports as "Failed to
// fetch" — without them the suite was red on webkit for four releases while
// chromium passed, which is exactly the engine the users are on.
const IGNORE_ERR = /HiPS|CDS ID|Failed to fetch|points to a HiPS|NetworkError|Load failed|access control checks|not allowed by Access-Control-Allow-Origin/i;

// ---- a deterministic fake sky ----
// The suite used to pass on a completely black sky: nothing asserted that
// imagery painted, and every survey host was whatever the network allowed
// (in the dev sandbox, nothing but MAST). Every page now gets its survey
// hosts from Playwright request routing instead: for each mirror in
// js/surveys.js a valid HiPS `properties` file, and a solid JPEG — one
// distinct colour per BAND — for every `Norder*/…` tile and `Allsky`
// request, with CORS headers, the way the real hosts serve them. So a
// screenshot says not just "the sky is lit" but WHICH band is on screen, and
// a scenario can make any mirror dead, hung or slow and know exactly what
// the app had to work with. Real survey hosts are never contacted.
const BAND_RGB = {
  'P/SDSS9/color': [60, 90, 220],
  'P/PanSTARRS/DR1/color-z-zg-g': [60, 200, 220],
  'P/DESI-Legacy-Surveys/DR10/color': [230, 230, 80],
  'P/DSS2/color': [128, 128, 128],   // mid-grey
  'P/Gaia/color': [80, 200, 80],
  'P/2MASS/color': [220, 120, 40],
  'P/SPHEREx/color': [200, 60, 200],
  'P/unWISE/color-W2-W1W2-W1': [40, 140, 100],
  'P/allWISE/color': [200, 50, 50]
};
for (const sv of SURVEYS) {
  if (!BAND_RGB[sv.id]) throw new Error(`fake sky: give ${sv.name} a colour in BAND_RGB`);
}
// Every host any band is served from, plus CDS's (the engine's own default).
const SURVEY_HOST_RE = /^https:\/\/(irsa\.ipac\.caltech\.edu|casda\.csiro\.au|skies\.esac\.esa\.int|stpubdata\.s3\.us-east-1\.amazonaws\.com|hips\.china-vo\.org|alasky(bis)?\.(cds\.)?(unistra|u-strasbg)\.fr)\//;
// url -> { sv, idx, mirror, base } for every mirror in the table
const MIRRORS = SURVEYS.flatMap((sv, idx) => sv.urls.map((base, mirror) => ({ sv, idx, mirror, base })))
  .sort((a, b) => b.base.length - a.base.length);
const locate = (url) => MIRRORS.find((m) => url === m.base || url.startsWith(m.base + '/')) || null;
const bandOfUrl = (url) => locate(String(url || ''))?.sv || null;
const isCdsUrl = (url) => /^https:\/\/alasky/.test(url);

// Solid-colour JPEGs, encoded once by the browser itself (a tile, and the
// Allsky mosaic: 27 x 29 tiles of 64 px for an order-3, 512-px HiPS — a
// mosaic of the wrong size makes the engine's WASM core panic).
const SKY_IMG = {};
async function makeSkyImages(browser) {
  const ctx = await browser.newContext();
  const lab = await ctx.newPage();
  for (const [id, rgb] of Object.entries(BAND_RGB)) {
    const [tile, allsky] = await lab.evaluate((c) => [[512, 512], [1728, 1856]].map(([w, h]) => {
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const g = cv.getContext('2d');
      g.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
      g.fillRect(0, 0, w, h);
      return cv.toDataURL('image/jpeg', 0.95).split(',')[1];
    }), rgb);
    SKY_IMG[id] = { tile: Buffer.from(tile, 'base64'), allsky: Buffer.from(allsky, 'base64') };
  }
  await ctx.close();
}

// policy(info) -> how this request is answered:
//   'live'  — properties, tiles and Allsky served
//   'empty' — properties served, every tile 404s (a band legitimately empty
//             at the viewed spot: coverage, not a dead server)
//   'dead'  — connection refused
//   'hang'  — never answered at all
//   { after: ms, then: <one of the above> } — that, after a delay
// info: { url, sv, idx, mirror, base, cds } (sv is null for a host path
// that is not one of the table's mirrors; those are always refused).
const ALL_LIVE = () => 'live';
// The tile formats a band's fake `properties` lists (default jpeg); a
// scenario may set one and must clear it.
const SKY_FORMATS = {};
const CORS = { 'access-control-allow-origin': '*' };
async function routeSky(ctx, policy = ALL_LIVE) {
  await ctx.route(SURVEY_HOST_RE, async (route) => {
    const url = route.request().url();
    const m = locate(url);
    let mode = m ? policy({ url, ...m, cds: isCdsUrl(m.base) }) : 'dead';
    try {
      if (mode && typeof mode === 'object') {
        await new Promise((r) => setTimeout(r, mode.after));
        mode = mode.then;
      }
      if (mode === 'hang') return;   // never answered
      if (mode === 'dead') { await route.abort('connectionrefused'); return; }
      const rest = url.slice(m.base.length).split('?')[0];
      if (rest === '/properties') {
        const partial = m.sv.coverage === 'partial';
        await route.fulfill({
          status: 200, headers: { ...CORS, 'content-type': 'text/plain' },
          body: [
            `creator_did = ivo://CDS/${m.sv.id}`, `obs_title = ${m.sv.name} (test fixture)`,
            'hips_frame = equatorial', 'hips_order = 3', 'hips_order_min = 0',
            'hips_tile_width = 512', `hips_tile_format = ${SKY_FORMATS[m.sv.id] || 'jpeg'}`, 'dataproduct_type = image',
            `moc_sky_fraction = ${partial ? '0.4' : '1'}`, ''
          ].join('\n')
        });
        return;
      }
      const img = SKY_IMG[m.sv.id];
      if (mode !== 'empty' && /^\/Norder3\/Allsky\.(jpg|png)$/.test(rest)) {
        await route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'image/jpeg' }, body: img.allsky });
        return;
      }
      if (mode !== 'empty' && /^\/Norder\d+\/Dir\d+\/Npix\d+\.(jpg|png)$/.test(rest)) {
        await route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'image/jpeg' }, body: img.tile });
        return;
      }
      await route.fulfill({ status: 404, headers: CORS, body: '' });   // Moc.fits, Metadata.xml, …
    } catch (err) { /* the page or context closed while this was pending */ }
  });
}

// Page instrumentation installed before the app loads: every toast ever
// shown, the fewest image layers the engine held once it first had one, and
// the watchdog's patience (shortened for tests; see js/app.js).
const SKY_PROBE = (patienceMs) => {
  if (patienceMs) window.__dsaSkyPatienceMs = patienceMs;
  window.__toasts = [];
  window.__layersMin = null;
  window.__layerEvents = [];   // the recent history, reported if the stack ever empties
  const sample = (ev) => {
    const a = window.__aladin;
    let n;
    try { n = a.getStackLayers().length; } catch (e) { return; }
    if (ev?.type) {
      window.__layerEvents.push(`${Math.round(performance.now())} ${ev.type.slice(9)} ${ev.detail?.layer?.layer} -> ${n}`);
      if (window.__layerEvents.length > 24) window.__layerEvents.shift();
    }
    if (n > 0) window.__layersEver = true;
    if (window.__layersEver) {
      window.__layersMin = Math.min(window.__layersMin ?? n, n);
      if (n === 0 && !window.__layersZero) window.__layersZero = window.__layerEvents.join(' | ');
    }
  };
  // Removal is where a stack can hit zero: check synchronously on every one
  // (capture phase: the engine's layer events do not bubble), and poll too.
  document.addEventListener('AL:Layer.removed', sample, true);
  document.addEventListener('AL:Layer.added', sample, true);
  setInterval(sample, 100);
  new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType === 1 && n.classList.contains('toast')) window.__toasts.push(n.textContent || '');
      }
    }
  }).observe(document, { childList: true, subtree: true });
};

async function newPage(browser, baseURL, {
  geolocation = true, guide = false, viewport = { width: 600, height: 700 },
  sky = ALL_LIVE, hash = '', settle = 3000, patienceMs = 0, beforeGoto = null, sw = false
} = {}) {
  // The service worker registers on 127.0.0.1 (js/swboot.js). It is blocked
  // unless a scenario opts in, so its caching never changes what the other
  // scenarios measure.
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, serviceWorkers: sw ? 'allow' : 'block' });
  if (geolocation) {
    await ctx.grantPermissions(['geolocation'], { origin: baseURL });
    await ctx.setGeolocation({ latitude: 37.77, longitude: -122.42 });
  }
  // The first-run guided tour would sit over the UI in every scenario;
  // pre-dismiss it except where the tour itself is under test.
  if (!guide) {
    await ctx.addInitScript(() => {
      try { localStorage.setItem('dsa-uiguide', 'true'); } catch (e) { /* private mode */ }
    });
  }
  await routeSky(ctx, sky);
  if (beforeGoto) await beforeGoto(ctx);
  const page = await ctx.newPage();
  lastPage = page;
  page.__errors = [];
  page.__console = [];
  page.on('pageerror', (e) => { if (!IGNORE_ERR.test(e.message)) page.__errors.push(e.message); });
  page.on('console', (m) => { page.__console.push(`[${m.type()}] ${m.text()}`.slice(0, 300)); });
  await page.addInitScript(INIT);
  await page.addInitScript(SKY_PROBE, patienceMs);
  page.__dataReqs = [];
  // Only the app's own bundled data counts against the boot fetch budget —
  // survey hosts are routed, but keep the filter strict regardless.
  page.on('request', (r) => { const u = r.url(); if (u.startsWith(`${baseURL}/data/`)) page.__dataReqs.push(u.split('/data/')[1]); });
  await page.goto(`${baseURL}/engine-test.html${hash}`);
  try {
    await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 });
  } catch (err) {
    // The engine never came up — report everything we know instead of a
    // bare timeout, so CI logs are actionable.
    const diag = await page.evaluate(() => ({
      hasA: typeof window.A !== 'undefined',
      fatal: document.getElementById('fatal-banner')?.textContent?.slice(0, 300) || null,
      webgl2: (() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch (e) { return String(e); } })()
    })).catch(() => ({ evalFailed: true }));
    throw new Error(`engine never booted: ${JSON.stringify(diag)}; errors: ${page.__errors.join(' | ')}; console tail: ${page.__console.slice(-8).join(' | ')}`);
  }
  if (settle) await page.waitForTimeout(settle);
  return { ctx, page };
}

// ---- sky truth helpers ----
// Which band is on screen: the median colour of five patches of the disc,
// clear of the crosshair and the chrome, matched to the fake sky's colours.
async function skyBand(page) {
  const img = decodePng(await page.screenshot());
  const ch = [[], [], []];
  for (const [fx, fy] of [[0.3, 0.4], [0.7, 0.4], [0.33, 0.62], [0.67, 0.62], [0.5, 0.3]]) {
    const cx = Math.round(img.w * fx), cy = Math.round(img.h * fy);
    for (let y = cy - 6; y < cy + 6; y++) {
      for (let x = cx - 6; x < cx + 6; x++) {
        const i = (y * img.w + x) * img.ch;
        for (let k = 0; k < 3; k++) ch[k].push(img.data[i + k]);
      }
    }
  }
  const rgb = ch.map((a) => a.sort((p, q) => p - q)[a.length >> 1]);
  let best = null, bestD = Infinity;
  for (const [id, c] of Object.entries(BAND_RGB)) {
    const d = Math.hypot(c[0] - rgb[0], c[1] - rgb[1], c[2] - rgb[2]);
    if (d < bestD) { bestD = d; best = id; }
  }
  const luma = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  return { rgb, luma, id: bestD < 40 ? best : null, name: bestD < 40 ? SURVEYS.find((s) => s.id === best).name : (luma < 12 ? 'black' : `rgb(${rgb})`) };
}
async function waitForBand(page, id, timeout = 15000, what = '') {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeout) {
    last = await skyBand(page);
    if (last.id === id) return last;
    await page.waitForTimeout(250);
  }
  throw new Error(`${what}expected ${SURVEYS.find((s) => s.id === id).name} on screen, saw ${last?.name}`);
}
// The engine's real stack, bottom first: [layer name, URL it loads from].
const engineLayers = (page) => page.evaluate(() => {
  const a = window.__aladin;
  return (a.getStackLayers() || []).map((n) => [n, String(a.view.imageLayers.get(n)?.url || '').replace(/\/+$/, '')]);
});
const railState = (page) => page.evaluate(() => ({
  name: document.getElementById('spectrum-name').textContent,
  hashSurvey: new URLSearchParams(location.hash.slice(1)).get('survey'),
  toasts: window.__toasts.slice(),
  layersMin: window.__layersMin,
  layersZero: window.__layersZero || null
}));
const hashSurvey = (page) => page.evaluate(() => new URLSearchParams(location.hash.slice(1)).get('survey'));
const pressRail = async (page, key, n = 1) => {
  for (let k = 0; k < n; k++) {
    await page.keyboard.press(key);
    await page.waitForTimeout(120);
  }
};
const openRail = async (page) => {
  await page.click('#spectrum-collapse');
  await page.waitForTimeout(500);
  await page.focus('#spectrum-track');
};
// Walk every stop top to bottom by keyboard. At each: the rail's name, the
// permalink's survey id, the top image layer's URL and the colour on screen
// must all be that band's, per js/surveys.js.
async function walkRail(page, what = 'rail walk') {
  await pressRail(page, 'Home');
  for (let i = 0; i < SURVEYS.length; i++) {
    if (i) await pressRail(page, 'ArrowDown');
    const sv = SURVEYS[i];
    await page.waitForFunction((id) => new URLSearchParams(location.hash.slice(1)).get('survey') === id, sv.id, { timeout: 5000 })
      .catch(() => { /* asserted below */ });
    await waitForBand(page, sv.id, 15000, `${what}, stop ${i}: `);
    // The thumb glides there (the label reads "A + B" mid-glide).
    await page.waitForFunction((n) => document.getElementById('spectrum-name').textContent === n, sv.name, { timeout: 5000 })
      .catch(() => { /* asserted below */ });
    const st = await railState(page);
    assert(st.name === sv.name, `${what}, stop ${i}: rail reads "${st.name}", expected "${sv.name}"`);
    assert(st.hashSurvey === sv.id, `${what}, stop ${i}: hash names ${st.hashSurvey}, expected ${sv.id}`);
    const layers = await engineLayers(page);
    const top = layers[layers.length - 1];
    assert(top && sv.urls.includes(top[1]), `${what}, stop ${i}: top layer ${JSON.stringify(top)} is not one of ${sv.name}'s URLs`);
  }
}

// Dock-row helpers as real functions with arguments — no string-built code
// anywhere in the suite (mirrors the app's own no-eval discipline).
// ---- pixel truth for the 3-D view ----
// The cosmic web is rendered entirely from bundled data by our own WebGL —
// no tile CDN — so unlike the sky surveys its OUTPUT can actually be checked
// here. A WebGL canvas clears its drawing buffer after compositing, so
// readPixels from the page returns zeros; the composited PNG is the honest
// source. Playwright emits 8-bit truecolour, the only case this decodes.
function decodePng(buf) {
  let o = 8, w = 0, h = 0, ct = 0, bd = 0;
  const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString('ascii', o + 4, o + 8);
    const data = buf.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    o += 12 + len;
  }
  if (bd !== 8 || (ct !== 6 && ct !== 2)) throw new Error(`unsupported png ct=${ct} bd=${bd}`);
  const ch = ct === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch, out = Buffer.alloc(h * stride);
  let p = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[p++];
    const line = raw.subarray(p, p + stride); p += stride;
    const cur = out.subarray(y * stride, (y + 1) * stride);
    const prev = y ? out.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0, b = prev[x], c = x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); }
      cur[x] = v & 255;
    }
  }
  return { w, h, ch, data: out };
}
const meanLuma = (img) => {
  let sum = 0;
  for (let i = 0; i < img.w * img.h; i++) sum += img.data[i * img.ch] + img.data[i * img.ch + 1] + img.data[i * img.ch + 2];
  return sum / (img.w * img.h);
};

const flipRow = (page, label) => page.evaluate((lbl) => {
  const find = (l) => [...document.querySelectorAll('#layer-dock-list li')].find(
    (li) => li.querySelector('.toggle-text')?.textContent === l);
  find(lbl).querySelector('input').click();
}, label);
const rowState = (page, label) => page.evaluate((lbl) => {
  const find = (l) => [...document.querySelectorAll('#layer-dock-list li')].find(
    (li) => li.querySelector('.toggle-text')?.textContent === l);
  const li = find(lbl);
  return li ? {
    checked: li.querySelector('input').checked,
    count: li.querySelector('.toggle-count')?.textContent || '',
    loading: li.classList.contains('loading')
  } : null;
}, label);

// ============================================================ scenarios ===
const pw = await loadPlaywright();
await prepareFixture();
const server = await startServer();
const baseURL = `http://127.0.0.1:${server.address().port}`;
const ENGINE = process.env.BROWSER_ENGINE || 'chromium';
const LAUNCH_ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
let browser;
if (ENGINE === 'webkit') {
  browser = await pw.webkit.launch();
} else if (chromePath()) {
  browser = await pw.chromium.launch({ executablePath: chromePath(), args: LAUNCH_ARGS });
} else {
  // Playwright's default headless target is the minimal "headless shell",
  // which can't give Aladin a WebGL context; the full chromium build (new
  // headless mode) can. Fall back for playwright versions without channels.
  try {
    browser = await pw.chromium.launch({ channel: 'chromium', args: LAUNCH_ARGS });
  } catch (err) {
    browser = await pw.chromium.launch({ args: LAUNCH_ARGS });
  }
}
console.log(`engine: ${ENGINE}`);
await makeSkyImages(browser);

await scenario('boot: lean fetch budget, no dead chrome, zero errors (granted geo)', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  const dataFiles = new Set(page.__dataReqs.map((u) => u.split('?')[0]));
  // boot may fetch: tours, the star tiers (faint arrives on idle — off the
  // critical path by design), the ISS TLE (observer already granted) —
  // never the catalogs of default-off layers.
  // (descriptions.json joins on idle with the identification set; the file
  // is Action-generated, so a 404 for it is normal on a fresh checkout.)
  const allowed = ['tours.json', 'brightstars.json', 'brightstars_faint.json', 'brightstars_seed.json', 'satellites_tle.txt', 'messier_ngc.json', 'constellation_zones.json', 'descriptions.json'];
  for (const f of dataFiles) {
    assert(allowed.includes(f), `unexpected boot fetch: ${f}`);
  }
  const boot = await page.evaluate(() => {
    const find = (l) => [...document.querySelectorAll('#layer-dock-list li')].find(
      (li) => li.querySelector('.toggle-text')?.textContent === l);
    return {
      warp: !!document.getElementById('warp-canvas'),
      satToggle: !!find('Satellites & ISS'),
      horizon: find('Horizon & compass')?.querySelector('input').checked,
      locCardHidden: document.getElementById('loc-card').hidden
    };
  });
  assert(!boot.warp, 'warp canvas should not exist');
  assert(!boot.satToggle, 'satellite toggle should not exist');
  assert(boot.horizon === true, 'horizon should default on');
  assert(boot.locCardHidden, 'consent card must not show when permission already granted');
  // Every catalog — Solar System included — starts OFF for a new user; the
  // count badge still shows what the switch offers (11: Sun, Moon, planets;
  // the ISS joins the count only when the layer is actually enabled).
  await page.waitForTimeout(1500);
  const solar = await rowState(page, 'Solar System');
  assert(solar.checked === false, 'Solar System must start off for new users');
  assert(solar.count === '11', `Solar System count should be 11 while off, got "${solar.count}"`);
  // The boot loading screen must have retired itself (removed, not merely
  // faded — a lingering full-screen div would swallow every tap).
  assert(await page.evaluate(() => !document.getElementById('boot-screen')),
    'boot screen must remove itself once the sky is interactive');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// The boot cover is an OPAQUE, full-screen, z-400 div, and the fatal-error
// banner sits BENEATH it at z-150. It used to lift only when BOTH the chrome
// reported ready and the sky began painting; only the second had a ceiling.
// So anything that stopped app.js reaching done() left that cover up for
// good: a black screen, no text, no way out, with a working app behind it.
// This drives exactly that case — app.js never loads — and requires the
// cover to come off anyway and leave something actionable on screen.
await scenario('boot cover: lifts even if the app never reports ready', async () => {
  const ctx = await browser.newContext({ viewport: { width: 600, height: 700 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.route('**/js/app.js', (r) => r.abort());
  await page.goto(`${baseURL}/engine-test.html`, { waitUntil: 'domcontentloaded' });

  // Before the hard ceiling the cover is still up — that is the old,
  // permanent state, so assert it to prove the ceiling is what frees it.
  await page.waitForTimeout(5200);
  assert(await page.evaluate(() => !!document.getElementById('boot-screen')),
    'cover should still be up at 5 s: the sky ceiling alone must not free it');

  await page.waitForFunction(() => !document.getElementById('boot-screen'), null, { timeout: 15000 })
    .catch(() => { throw new Error('the boot cover never lifted — a stalled app leaves a black screen'); });

  const help = await page.evaluate(() => {
    const b = document.getElementById('boot-help');
    return b ? { text: b.textContent, buttons: [...b.querySelectorAll('button')].map((x) => x.textContent) } : null;
  });
  assert(help, 'a stalled start must say so, not just drop the user on a blank page');
  assert(help.buttons.length >= 2 && help.buttons.some((t) => /reset/i.test(t)),
    `recovery must offer a reset: got ${JSON.stringify(help.buttons)}`);
  await ctx.close();
});

// The void around the sphere must be TRUE black — pixels off on an OLED
// panel — not the engine's hard-coded rgb(26,26,26) WebGL clear colour,
// which the vendored copy patches out (js/vendor/aladin/PATCHES.md). A
// portrait viewport leaves unambiguous void above and below the sphere;
// the app chrome, the overlay layer and the attribution logo are hidden so
// only the sky renderer's own pixels are measured.
await scenario('sky: the void around the sphere is pure black', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { viewport: { width: 430, height: 900 } });
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    document.querySelectorAll('body > *:not(#sky-wrap), #overlay-canvas, .aladin-logo')
      .forEach((e) => { e.style.visibility = 'hidden'; });
  });
  await page.waitForTimeout(500);
  const img = decodePng(await page.screenshot());
  let lit = 0, brightest = 0;
  for (const [y0, y1] of [[0, 180], [720, 900]]) {
    for (let y = y0; y < y1; y++) {
      for (let x = 0; x < img.w; x++) {
        const i = (y * img.w + x) * img.ch;
        const v = Math.max(img.data[i], img.data[i + 1], img.data[i + 2]);
        if (v > 0) lit++;
        if (v > brightest) brightest = v;
      }
    }
  }
  assert(lit === 0, `void must be pure black: ${lit} non-black pixels, brightest channel ${brightest}`);
  await ctx.close();
});

await scenario('location consent: boot never asks; Sky Now anchors the card', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { geolocation: false });
  await page.waitForTimeout(1200);
  assert(await page.evaluate(() => document.getElementById('loc-card').hidden),
    'boot must NEVER show the consent card');
  const horizon = await rowState(page, 'Horizon & compass');
  assert(horizon.checked === false, 'horizon layer waits quietly without permission');
  // The first (and only) ask is anchored to the Sky Now tap.
  await page.click('#skynow-btn');
  await page.waitForFunction(() => !document.getElementById('loc-card').hidden, null, { timeout: 5000 });
  await page.click('#loc-decline');
  await page.waitForTimeout(400);
  assert(await page.evaluate(() => document.getElementById('loc-card').hidden),
    'declining hides the card');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('lazy dock: Deep sky fetches its own files on first flip, shimmer clears', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  page.__dataReqs.length = 0;
  // The shimmer can clear within milliseconds against a local server, so
  // watch for it with an observer instead of sampling on a timer.
  const sawShimmer = page.evaluate((lbl) => new Promise((resolve) => {
    const li = [...document.querySelectorAll('#layer-dock-list li')].find(
      (el) => el.querySelector('.toggle-text')?.textContent === lbl);
    if (li.classList.contains('loading')) { resolve(true); return; }
    const mo = new MutationObserver(() => {
      if (li.classList.contains('loading')) { mo.disconnect(); resolve(true); }
    });
    mo.observe(li, { attributes: true, attributeFilter: ['class'] });
    setTimeout(() => { mo.disconnect(); resolve(li.classList.contains('loading')); }, 3000);
  }), 'Deep sky');
  await flipRow(page, 'Deep sky');
  assert(await sawShimmer, 'row should shimmer while loading');
  await page.waitForTimeout(3500);
  const done = await rowState(page, 'Deep sky');
  assert(!done.loading, 'shimmer must clear');
  assert(done.count.replace(/,/g, '') === String(DEEP_COUNT),
    `Deep sky count should be ${DEEP_COUNT}, got "${done.count}"`);
  // The open dock behaves like a popover: moving the view or tapping
  // outside puts it away (taps inside — like the flips above — leave it).
  await page.click('#dock-collapse');
  await page.waitForTimeout(700); // past the anti-slam grace window
  assert(await page.evaluate(() => !document.getElementById('layer-dock').classList.contains('collapsed')),
    'chevron must expand the dock');
  await page.evaluate(() => { const a = window.__aladin; const [ra, dec] = a.getRaDec(); a.gotoRaDec(ra + 20, dec); });
  await page.waitForTimeout(400);
  assert(await page.evaluate(() => document.getElementById('layer-dock').classList.contains('collapsed')),
    'moving the view must collapse the dock');
  await page.click('#dock-collapse');
  await page.waitForTimeout(700);
  await page.mouse.click(520, 400); // a tap on the open sky, away from the dock
  await page.waitForTimeout(300);
  assert(await page.evaluate(() => document.getElementById('layer-dock').classList.contains('collapsed')),
    'tapping off the dock must collapse it');

  // ngc_full is this layer's own lazy file — the flip must fetch it. The
  // curated messier_ngc file is SHARED (crosshair ID loads it at idle) and
  // fetchJSON dedupes per session, so it must NOT appear a second time here.
  const fetched = page.__dataReqs.map((u) => u.split('?')[0]);
  assert(fetched.includes('ngc_full.json'),
    `expected ngc_full.json on first flip, got: ${[...new Set(fetched)].join(', ')}`);
  assert(fetched.filter((u) => u === 'messier_ngc.json').length <= 1,
    'messier_ngc.json must be fetched at most once per session (dedupe)');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('flight: continuous arc, exact landing, survey settles', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await page.evaluate(() => {
    window.__trace = [];
    window.__tracing = true;
    const rec = (t) => {
      try { const [ra, dec] = window.__aladin.getRaDec(); window.__trace.push([t, window.__aladin.getFov()[0], ra, dec]); } catch (e) { /* mid-init */ }
      if (window.__tracing) requestAnimationFrame(rec);
    };
    requestAnimationFrame(rec);
  });
  await page.click('#cool-btn');
  // The caption is deliberately delayed until touchdown + reveal — and other
  // toasts can precede it (the one-time DSS2 artifact note fires on the same
  // landing), so find the toast that names a tour destination rather than
  // trusting whichever toast happens to be first.
  const tours = await page.evaluate(async () => (await (await fetch('data/tours.json')).json()).destinations);
  const prefixes = tours.map((t) => `${t.name} — `);
  // Generous timeout: the caption sits downstream of a ~4 s flight, the
  // reveal fade, AND live CDS survey-metadata fetches — on a loaded
  // software-rendered runner 20 s proved flaky (WebKit CI, 2026-07-21).
  await page.waitForFunction((ps) =>
    [...document.querySelectorAll('.toast')].some((el) => ps.some((p) => (el.textContent || '').includes(p))),
  prefixes, { timeout: 40000 });
  const toastTexts = await page.evaluate(() => [...document.querySelectorAll('.toast')].map((el) => el.textContent || ''));
  const dest = tours.find((t) => toastTexts.some((x) => x.includes(`${t.name} — `)));
  assert(dest, 'destination not identified from toast');
  // Settle is condition-, not clock-based: the longest flights (4.2 s) plus
  // the survey fade tail and the hash debounce legitimately take ~5 s even
  // on fast hardware — a fixed sleep here was a flake on slow CI runners.
  // "Settled" = the permalink hash carries BOTH the destination survey and
  // its exact coordinates (a DSS2-bound flight matches the survey from
  // frame one, so the survey alone proves nothing).
  await page.waitForFunction(
    ({ sv, ra, dec }) => {
      const p = new URLSearchParams(location.hash.slice(1));
      if (p.get('survey') !== sv) return false;
      const dra = ((+p.get('ra') - ra + 540) % 360) - 180;
      return Math.hypot(dra, +p.get('dec') - dec) < 0.01;
    },
    { sv: dest.survey, ra: dest.ra, dec: dest.dec }, { timeout: 25000 }
  ).catch(() => { /* asserted below with a readable message */ });
  const r = await page.evaluate(() => {
    window.__tracing = false;
    const p = new URLSearchParams(location.hash.slice(1));
    return { trace: window.__trace, hash: { survey: p.get('survey'), ra: +p.get('ra'), dec: +p.get('dec') } };
  });
  assert(dest.survey === r.hash.survey, `survey should settle to ${dest.survey}, got ${r.hash.survey}`);
  const landErr = Math.hypot(((r.hash.ra - dest.ra + 540) % 360) - 180, r.hash.dec - dest.dec);
  assert(landErr < 0.01, `landing error ${landErr.toFixed(4)}°`);
  // no stalls: inside the moving window, never 8+ consecutive static frames
  const tr = r.trace;
  let start = -1, end = -1;
  for (let k = 1; k < tr.length; k++) {
    const moving = Math.abs(tr[k][1] - tr[k - 1][1]) > 1e-4 ||
      Math.hypot(((tr[k][2] - tr[k - 1][2] + 540) % 360) - 180, tr[k][3] - tr[k - 1][3]) > 1e-4;
    if (moving) { if (start < 0) start = k; end = k; }
  }
  let run = 0;
  for (let k = start + 1; k <= end; k++) {
    const still = Math.abs(tr[k][1] - tr[k - 1][1]) < 1e-5 &&
      Math.hypot(((tr[k][2] - tr[k - 1][2] + 540) % 360) - 180, tr[k][3] - tr[k - 1][3]) < 1e-5;
    run = still ? run + 1 : 0;
    assert(run < 8, `flight stalled for ${run + 1} frames mid-journey`);
  }
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('star bloom: activates only where the plate core resolves', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  const alphaAt = (ra, dec) => page.evaluate(([ra, dec]) => {
    const a = window.__aladin, cv = document.getElementById('overlay-canvas');
    const p = a.world2pix(ra, dec);
    if (!p) return null;
    const dpr = cv.width / cv.clientWidth;
    return cv.getContext('2d').getImageData(Math.round(p[0] * dpr), Math.round(p[1] * dpr), 1, 1).data[3];
  }, [ra, dec]);
  const at = async (ra, dec, fov) => {
    await page.evaluate(([ra, dec, fov]) => { window.__aladin.gotoRaDec(ra, dec); window.__aladin.setFoV(fov); }, [ra, dec, fov]);
    await page.waitForTimeout(700);
  };
  await at(114.7912, 34.5842, 2.4); // V≈4.9 star, above threshold
  assert((await alphaAt(114.7912, 34.5842)) === 0, 'V4.9 star must be untouched at fov 2.4°');
  await at(114.7912, 34.5842, 0.4);
  assert((await alphaAt(114.7912, 34.5842)) > 240, 'V4.9 star must be covered at fov 0.4°');
  await at(101.287, -16.716, 20); // Sirius wide
  assert((await alphaAt(101.287, -16.716)) === 0, 'Sirius must be untouched at fov 20°');
  await at(101.287, -16.716, 5);
  assert((await alphaAt(101.287, -16.716)) > 240, 'Sirius must be covered at fov 5°');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('horizon lock: never steers mid-drag; budgeted leveling after', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await page.evaluate(() => {
    const a = window.__aladin;
    const orig = a.setRotation.bind(a);
    window.__rotCalls = [];
    a.setRotation = (v) => { window.__rotCalls.push(v); return orig(v); };
  });
  await page.evaluate(async () => {
    const a = window.__aladin;
    const { zenithRaDec } = await import('/js/astro.js');
    const z = zenithRaDec(37.77, -122.42, new Date());
    a.gotoRaDec((z.ra + 80) % 360, 5);
    a.setFoV(60);
    await new Promise((r) => setTimeout(r, 300));
    a.setRotation(100);
  });
  await page.waitForTimeout(3200); // drain the setup episode
  const rotBefore = await page.evaluate(() => window.__aladin.getRotation());
  await page.mouse.move(300, 350);
  await page.mouse.down();
  await page.waitForTimeout(60);
  await page.evaluate(() => { window.__rotCalls = []; });
  for (let i = 1; i <= 15; i++) await page.mouse.move(300 + i * 8, 350, { steps: 1 });
  const duringDrag = await page.evaluate(() => window.__rotCalls.length);
  await page.mouse.up();
  await page.waitForTimeout(3200);
  const rotAfter = await page.evaluate(() => window.__aladin.getRotation());
  assert(duringDrag === 0, `lock issued ${duringDrag} rotations during the drag`);
  // Leveling must be BOUNDED, not runaway. The per-episode budget scales with
  // the tilt (js/horizon.js: max(28, min(120, |err|*1.1))), and this swipe
  // tilts the view enough that a full, correct level is ~37° — so a 36° cap
  // sat just under the scenario's own legitimate budget and flaked whenever
  // timing landed on the high side. 50° still fails hard on a runaway level
  // (the skip-zone/budget bug this guards produced 100°+), while accepting a
  // single correct leveling episode.
  assert(Math.abs(rotAfter - rotBefore) < 50, `post-swipe leveling exceeded budget: ${Math.abs(rotAfter - rotBefore).toFixed(1)}°`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('spectrum: a multi-stop tap is one direct fade, no intermediate surveys', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await page.evaluate(() => {
    const a = window.__aladin;
    window.__layerCalls = [];
    for (const m of ['setBaseImageLayer', 'setOverlayImageLayer']) {
      const om = a[m].bind(a);
      a[m] = (...la) => {
        // Count only calls issued by OUR spectrum logic (on the fake sky
        // nothing fails, so neither the watchdog nor the engine's own
        // fallback has any reason to load anything), and only the outer
        // call: given a URL, the engine re-enters this with a HiPS object.
        if (typeof la[0] === 'string' && (new Error().stack || '').includes('/js/spectrum.js')) {
          window.__layerCalls.push(la[0].replace(/\/+$/, ''));
        }
        return om(...la);
      };
    }
  });
  // The rail starts as its collapsed pill now — expand it first, as a user
  // would, before aiming at the track.
  await page.click('#spectrum-collapse');
  await page.waitForTimeout(500);
  const track = await page.locator('#spectrum-track').boundingBox();
  await page.mouse.click(track.x + track.width / 2, track.y + 14); // top stop: SDSS9, 5 stops from the 2MASS boot survey
  await page.waitForTimeout(1600);
  const calls = await page.evaluate(() => window.__layerCalls);
  // Every band strictly between the boot band and the top stop, by its real URLs.
  const from = SURVEYS.findIndex((sv) => sv.id === 'P/2MASS/color');
  const between = SURVEYS.slice(1, from).flatMap((sv) => sv.urls);
  const touched = calls.filter((c) => between.includes(c));
  assert(touched.length === 0, `intermediate surveys touched: ${touched.join(', ')}`);
  const top = SURVEYS[0];
  assert(calls.length === 1 && top.urls.includes(calls[0]), `exactly one load, ${top.name}'s: ${calls.join(', ')}`);
  const survey = await page.evaluate(() => new URLSearchParams(location.hash.slice(1)).get('survey'));
  assert(survey === top.id, `should settle on ${top.name}, got ${survey}`);
  await waitForBand(page, top.id, 10000, 'after the tap: ');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// The black flash between bands had exactly one cause: swapping the BASE
// layer tore the current imagery down, and a base with no tiles paints black.
// The rail now cross-fades overlays ABOVE a base it never touches. This
// asserts that property, and — on the fake sky, where every band paints —
// the pixels too: sampled through every transition, the disc is never black.
await scenario('spectrum: a band change never tears down the base (no black flash)', async () => {
  // Every band but the boot band answers slowly, so each cross-fade runs
  // while the incoming band's tiles are still in flight.
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false,
    sky: ({ sv }) => (sv.id === 'P/2MASS/color' ? 'live' : { after: 900, then: 'live' })
  });
  await page.evaluate(() => {
    const a = window.__aladin;
    window.__ev = [];
    // Nothing in the app may re-set the base — not the rail, and not the
    // watchdog's rescue either (forceBase sinks a new layer underneath).
    const mine = () => /\/js\/(spectrum|app)\.js/.test(new Error().stack || '');
    const ob = a.setBaseImageLayer.bind(a);
    a.setBaseImageLayer = (...la) => {
      if (mine()) window.__ev.push(['base', String(la[0]?.id || la[0])]);
      return ob(...la);
    };
    const oo = a.setOverlayImageLayer.bind(a);
    a.setOverlayImageLayer = (...la) => {
      if (mine()) window.__ev.push(['add', String(la[1])]);
      return oo(...la);
    };
    if (a.removeImageLayer) {
      const orm = a.removeImageLayer.bind(a);
      a.removeImageLayer = (...la) => {
        if (mine()) window.__ev.push(['remove', String(la[0])]);
        return orm(...la);
      };
    }
  });
  await page.click('#spectrum-collapse');
  await page.waitForTimeout(500);
  const track = await page.locator('#spectrum-track').boundingBox();
  // Walk across the spectrum: down to the infrared end, back up to visible
  // light, then mid-rail.
  let darkest = Infinity;
  for (const f of [0.94, 0.06, 0.5]) {
    await page.mouse.click(track.x + track.width / 2, track.y + track.height * f);
    const t0 = Date.now();
    while (Date.now() - t0 < 1500) darkest = Math.min(darkest, (await skyBand(page)).luma);
  }
  assert(darkest > 30, `the disc went dark during a band change (luma ${darkest.toFixed(0)})`);
  const ev = await page.evaluate(() => window.__ev);

  const baseCalls = ev.filter((e) => e[0] === 'base').map((e) => e[1]);
  assert(baseCalls.length === 0,
    `the rail must never re-set the base layer — that is the black flash: ${baseCalls.join(', ')}`);
  assert(ev.some((e) => e[0] === 'add'), 'no overlay was ever raised: the rail changed nothing');

  // Bookkeeping sanity: a layer is only ever dropped after its replacement
  // went up, so the running count must never go negative.
  let live = 0, low = Infinity;
  for (const [kind] of ev) {
    if (kind === 'add') live++;
    else if (kind === 'remove') { live--; low = Math.min(low, live); }
  }
  assert(low >= 0, `dropped more overlays than were raised (count fell to ${low})`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// ============================================ the sky must never be black ===
// Everything below runs on the fake sky (routeSky): each band paints its own
// colour, so these assert what is ACTUALLY on screen, and each scenario
// decides which mirrors are alive. The watchdog's 14 s patience is cut to a
// few seconds through window.__dsaSkyPatienceMs.
const SV = (id) => SURVEYS.find((s) => s.id === id);
const TWOMASS = 'P/2MASS/color', DSS2 = 'P/DSS2/color', PANSTARRS = 'P/PanSTARRS/DR1/color-z-zg-g';
const OUTAGE_RE = /sky imagery is not loading/i;
const NOT_LOADING_RE = /isn't loading/i;
const isMast = (u) => u.startsWith('https://stpubdata.s3.us-east-1.amazonaws.com/');

await scenario('sky: paints at boot — the middle of the disc is lit, with the boot band', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { geolocation: false, settle: 0 });
  // Lit within 15 s of the engine coming up, and lit with 2MASS, the default.
  const got = await waitForBand(page, TWOMASS, 15000, 'boot: ');
  assert(got.luma > 40, `the disc is barely lit (luma ${got.luma.toFixed(0)})`);
  const st = await railState(page);
  assert(st.name === '2MASS', `rail should read 2MASS, got ${st.name}`);
  assert(!st.toasts.some((t) => NOT_LOADING_RE.test(t) || OUTAGE_RE.test(t)), `no failure toast on a healthy boot: ${st.toasts.join(' | ')}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('watchdog: boot host dead, the band\'s later mirror alive — stays on 2MASS', async () => {
  const twomass = SV(TWOMASS);
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false, settle: 0, patienceMs: 3000,
    sky: ({ base }) => (base === twomass.urls[0] ? 'dead' : 'live')
  });
  await waitForBand(page, TWOMASS, 25000, 'failover to the 2MASS mirror: ');
  const layers = await engineLayers(page);
  assert(layers.length >= 1 && layers[0][1] === twomass.urls[1], `the base should load from 2MASS's second mirror: ${JSON.stringify(layers)}`);
  const st = await railState(page);
  assert(st.name === '2MASS', `rail should still read 2MASS, got ${st.name}`);
  assert(!st.toasts.some((t) => OUTAGE_RE.test(t) || NOT_LOADING_RE.test(t)), `a mirror of the same band needs no announcement: ${st.toasts.join(' | ')}`);
  assert(st.layersMin == null || st.layersMin >= 1, `the engine dropped to ${st.layersMin} image layers`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// Every 2MASS host HANGS (never answers, never fails). The engine holds every
// later layer until earlier requests settle, so a hung boot survey used to
// freeze all imagery; the watchdog must still land on DSS2, say so once, and
// move the rail and the permalink with it.
await scenario('watchdog: every boot-band host hangs — lands on DSS2, says so, rail and hash follow', async () => {
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false, settle: 0, patienceMs: 3000,
    sky: ({ sv }) => (sv.id === TWOMASS ? 'hang' : 'live')
  });
  await waitForBand(page, DSS2, 30000, 'failover to DSS2: ');
  await page.waitForFunction((id) => new URLSearchParams(location.hash.slice(1)).get('survey') === id, DSS2, { timeout: 5000 }).catch(() => {});
  // The announcement follows on the watchdog's next tick.
  await page.waitForFunction(() => window.__toasts.some((t) => /Showing/.test(t)), null, { timeout: 5000 }).catch(() => {});
  const st = await railState(page);
  assert(st.name === 'DSS2', `the rail must name what is on screen (DSS2), got ${st.name}`);
  assert(st.hashSurvey === DSS2, `the permalink must name DSS2, got ${st.hashSurvey}`);
  assert(st.toasts.some((t) => /2MASS isn't loading right now\. Showing DSS2 instead\./.test(t)),
    `the swap must be announced: ${st.toasts.join(' | ')}`);
  assert(!st.toasts.some((t) => OUTAGE_RE.test(t)), 'not an outage');
  // A rescue is not the user's choice: it is not saved as their band.
  const saved = await page.evaluate(() => localStorage.getItem('dsa-band'));
  assert(saved == null, `the rescue band must not be saved as the user's preference (dsa-band=${saved})`);
  const layers = await engineLayers(page);
  assert(layers.length === 1 && SV(DSS2).urls.includes(layers[0][1]), `exactly one layer, DSS2: ${JSON.stringify(layers)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('watchdog: total outage — the user is told, no page errors, no CDS-only rescue', async () => {
  const asked = new Set();
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false, settle: 0, patienceMs: 2000,
    sky: ({ sv }) => { asked.add(sv.id); return 'dead'; }
  });
  await page.waitForFunction((re) => window.__toasts.some((t) => new RegExp(re, 'i').test(t)), OUTAGE_RE.source, { timeout: 60000 })
    .catch(() => { throw new Error('a total outage must explain itself in a toast'); });
  const st = await railState(page);
  assert(st.name === '2MASS', `with nothing loading the rail stays on the boot band, got ${st.name}`);
  // The rescue walk tries only all-sky bands with non-CDS mirrors.
  const cdsOnlyTried = SURVEYS.filter((s) => s.cdsOnly && asked.has(s.id)).map((s) => s.name);
  assert(cdsOnlyTried.length === 0, `the watchdog must never rescue with a CDS-only band: tried ${cdsOnlyTried.join(', ')}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// The v117 regression. The boot survey fails while the user has already
// picked a band on the rail; recovery used to call setBaseImageLayer, which
// the engine applies to whatever layer is FIRST — by then the user's own
// overlay — so the rail said one band, another was on screen, and stepping
// to the rescue band dropped the last layer: a black sky for good.
// Non-MAST hosts fail ~5 s after being asked (or, in the second variant,
// hang for good); MAST (Pan-STARRS, DSS2's fourth mirror) answers.
// Afterwards every host comes back and the whole rail must still paint.
async function pickBeforeFailover(stepsUp, pickedId, failure) {
  let outage = true;
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false, settle: 0, patienceMs: 3000,
    sky: ({ base }) => (!outage || isMast(base) ? 'live' : failure)
  });
  await page.evaluate(() => {
    const a = window.__aladin;
    window.__baseCalls = [];
    const ob = a.setBaseImageLayer.bind(a);
    a.setBaseImageLayer = (...la) => {
      const st = new Error().stack || '';
      if (/\/js\/(spectrum|app)\.js/.test(st)) window.__baseCalls.push(String(la[0]));
      return ob(...la);
    };
  });
  // The user steps up the rail before the watchdog has acted: the boot
  // cover may still be up, so the keys go straight to the track.
  await page.waitForFunction(() => document.getElementById('spectrum-track'));
  const early = await engineLayers(page);
  assert(!early.some(([n]) => /^dsa-base-/.test(n)), `premise: the watchdog must not have acted yet (${JSON.stringify(early)})`);
  for (let k = 0; k < stepsUp; k++) {
    await page.evaluate(() => document.getElementById('spectrum-track')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })));
    await page.waitForTimeout(150);
  }
  const picked = SV(pickedId);
  // Wait for the rescue: the bottom layer becomes DSS2 on MAST.
  const mast = SV(DSS2).urls.find(isMast);
  await page.waitForFunction((u) => {
    const a = window.__aladin;
    const s = a.getStackLayers();
    return s.length && String(a.view.imageLayers.get(s[0])?.url || '').replace(/\/+$/, '') === u;
  }, mast, { timeout: 60000 }).catch(() => { throw new Error('the watchdog never installed DSS2 (MAST) as the base'); });
  await page.waitForTimeout(1500);
  await waitForBand(page, pickedId, 10000, 'after failover, the user\'s band: ');
  const st = await railState(page);
  assert(st.name === picked.name, `the rail must still name the user's band ${picked.name}, got ${st.name}`);
  assert(st.hashSurvey === pickedId, `the permalink must name ${pickedId}, got ${st.hashSurvey}`);
  assert(!st.toasts.some((t) => /Showing .* instead/.test(t)), `the user's own pick is not a swap to announce: ${st.toasts.join(' | ')}`);
  const layers = await engineLayers(page);
  assert(SV(DSS2).urls.includes(layers[0][1]), `a working base (DSS2) must sit underneath: ${JSON.stringify(layers)}`);
  assert(picked.urls.includes(layers[layers.length - 1][1]), `the user's band must be on top: ${JSON.stringify(layers)}`);
  // Back to every host answering: the rescue band, another, the rescue
  // band again (the old code's path to zero layers), then the whole rail.
  outage = false;
  await openRail(page);
  const goTo = async (id) => {
    // Where the rail is committed (the permalink), not the label, which
    // reads "A + B" while the thumb glides.
    const now = await hashSurvey(page);
    const cur = SURVEYS.findIndex((s) => s.id === now);
    const want = SURVEYS.findIndex((s) => s.id === id);
    await pressRail(page, want > cur ? 'ArrowDown' : 'ArrowUp', Math.abs(want - cur));
    await waitForBand(page, id, 15000, `stepping to ${SV(id).name}: `);
  };
  await goTo(DSS2);
  await goTo('P/Gaia/color');
  await goTo(DSS2);
  await walkRail(page, 'after recovery');
  const end = await railState(page);
  assert(end.layersMin >= 1, `the engine was left with ${end.layersMin} image layers at some point: ${end.layersZero}`);
  const baseCalls = await page.evaluate(() => window.__baseCalls);
  assert(baseCalls.length === 0, `app code must never call setBaseImageLayer (it replaces the first layer, whatever it is): ${baseCalls.join(', ')}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
}
await scenario('watchdog: the user picks a band before failover — it stays on screen, rail and hash', async () => {
  await pickBeforeFailover(4, PANSTARRS, { after: 5000, then: 'dead' });   // 2MASS → Gaia → DSS2 → DESI LS → Pan-STARRS
});
await scenario('watchdog: the user picks the rescue band itself (DSS2) before failover, hosts hanging', async () => {
  // Here the dead hosts HANG: the boot survey sits in the engine's load
  // queue, holding the user's band behind it until the watchdog retires it.
  await pickBeforeFailover(2, DSS2, 'hang');   // 2MASS → Gaia → DSS2
});

await scenario('rail: a band whose first mirror is dead paints from its second, remembered for the session', async () => {
  const wise = SV('P/allWISE/color');
  const asked = [];
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false, patienceMs: 3000,
    sky: ({ base, url }) => {
      if (url.endsWith('/properties')) asked.push(base);
      return base === wise.urls[0] ? 'dead' : 'live';
    }
  });
  await openRail(page);
  await pressRail(page, 'End');   // 2MASS → AllWISE, the bottom stop
  await waitForBand(page, wise.id, 20000, 'AllWISE from its second mirror: ');
  let layers = await engineLayers(page);
  assert(layers[layers.length - 1][1] === wise.urls[1], `AllWISE should load from ${wise.urls[1]}: ${JSON.stringify(layers)}`);
  let st = await railState(page);
  assert(st.name === 'AllWISE' && st.hashSurvey === wise.id, `rail/hash should name AllWISE: ${st.name} / ${st.hashSurvey}`);
  assert(!st.toasts.some((t) => NOT_LOADING_RE.test(t)), `a band that loaded from a mirror is not a failure: ${st.toasts.join(' | ')}`);
  // Away (to its neighbour, unWISE) and back: the mirror that worked is
  // used straight away.
  const neighbour = SURVEYS[SURVEYS.indexOf(wise) - 1];
  await pressRail(page, 'ArrowUp');
  await waitForBand(page, neighbour.id, 10000, `away to ${neighbour.name}: `);
  const before = asked.filter((u) => u === wise.urls[0]).length;
  await pressRail(page, 'End');
  await waitForBand(page, wise.id, 10000, 'AllWISE again: ');
  layers = await engineLayers(page);
  assert(layers[layers.length - 1][1] === wise.urls[1], 'the second visit should go straight to the mirror that worked');
  assert(asked.filter((u) => u === wise.urls[0]).length === before, 'the dead mirror should not be asked again this session');
  st = await railState(page);
  assert(st.layersMin >= 1, `the engine dropped to ${st.layersMin} image layers`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// Addendum from the UX review: a band that will not load used to leave the
// chip, thumb and hash claiming it while the old picture stayed up, so a
// visitor concluded one band looks exactly like another. Three bands depend
// on CDS alone (DESI LS, SPHEREx, unWISE): a CDS outage must degrade
// cleanly for each — one toast naming both bands, the rail and the
// permalink gliding back, the previous picture never replaced by black.
await scenario('rail: a CDS outage — each CDS-only band says so and the rail glides back', async () => {
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false, patienceMs: 3000,
    sky: ({ cds }) => (cds ? 'hang' : 'live')
  });
  await openRail(page);
  const cdsOnly = SURVEYS.filter((s) => s.cdsOnly);
  assert(cdsOnly.length === 3, `expected three CDS-only bands, found ${cdsOnly.map((s) => s.name).join(', ')}`);
  for (const sv of cdsOnly) {
    const before = (await railState(page)).toasts.length;
    const want = SURVEYS.indexOf(sv), from = SURVEYS.findIndex((s) => s.id === TWOMASS);
    await pressRail(page, want > from ? 'ArrowDown' : 'ArrowUp', Math.abs(want - from));
    const msg = `${sv.name} isn't loading right now. Still showing 2MASS.`;
    await page.waitForFunction((m) => window.__toasts.some((t) => t.includes(m)), msg, { timeout: 20000 })
      .catch(() => { throw new Error(`${sv.name}: a band that never loads must be announced`); });
    await page.waitForFunction((id) => new URLSearchParams(location.hash.slice(1)).get('survey') === id, TWOMASS, { timeout: 5000 }).catch(() => {});
    await page.waitForFunction(() => document.getElementById('spectrum-name').textContent === '2MASS', null, { timeout: 5000 }).catch(() => {});
    const st = await railState(page);
    const fresh = st.toasts.slice(before).filter((t) => NOT_LOADING_RE.test(t));
    assert(fresh.length === 1 && fresh[0].includes(msg), `${sv.name}: told once, naming both bands: ${fresh.join(' | ')}`);
    assert(st.name === '2MASS', `${sv.name}: the rail must glide back to what is on screen, reads ${st.name}`);
    assert(st.hashSurvey === TWOMASS, `${sv.name}: the permalink must glide back too, names ${st.hashSurvey}`);
    await waitForBand(page, TWOMASS, 5000, `${sv.name}: the previous picture stays: `);
    const layers = await engineLayers(page);
    assert(layers.length === 1 && SV(TWOMASS).urls.includes(layers[0][1]), `${sv.name}: no stray layers: ${JSON.stringify(layers)}`);
  }
  const st = await railState(page);
  assert(st.layersMin >= 1, `the engine dropped to ${st.layersMin} image layers: ${st.layersZero}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// Empty coverage is not a failed server: DESI LS loads, but has no data at
// the galactic centre (every tile 404s). The rail must stay on it, quietly.
// (What the engine paints where a band has no tiles is black — that is the
// band's true look there, and why the sky never OPENS on a partial band.)
await scenario('rail: a band that loads but is empty here is not a failure', async () => {
  const desi = SV('P/DESI-Legacy-Surveys/DR10/color');
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false, patienceMs: 2000,
    sky: ({ sv }) => (sv.id === desi.id ? 'empty' : 'live')
  });
  await openRail(page);
  await pressRail(page, 'ArrowUp', 3);   // 2MASS → Gaia → DSS2 → DESI LS
  await page.waitForTimeout(7000);       // well past the shortened patience
  const st = await railState(page);
  assert(st.name === 'DESI LS', `the rail must stay on DESI LS, reads ${st.name}`);
  assert(st.hashSurvey === desi.id, `the permalink must stay on DESI LS, names ${st.hashSurvey}`);
  assert(!st.toasts.some((t) => NOT_LOADING_RE.test(t)), `empty coverage must not be reported as a failure: ${st.toasts.join(' | ')}`);
  const layers = await engineLayers(page);
  assert(desi.urls.includes(layers[layers.length - 1][1]), `DESI LS must be the top layer: ${JSON.stringify(layers)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// A shared link is usually opened by someone who has never visited: a
// fresh profile (not even the guided tour dismissed). It must be honoured —
// a one-time migration used to strip the hash before it was read.
await scenario('link: a first visit opens exactly the shared view', async () => {
  const gaia = SV('P/Gaia/color');
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false, guide: true, settle: 0,
    hash: `#ra=83.82200&dec=-5.39100&fov=12.000&survey=${encodeURIComponent(gaia.id)}`
  });
  await waitForBand(page, gaia.id, 15000, 'the linked band: ');
  await page.waitForTimeout(1500);
  const r = await page.evaluate(() => {
    const [ra, dec] = window.__aladin.getRaDec();
    return { ra, dec, fov: window.__aladin.getFov()[0], hash: location.hash, name: document.getElementById('spectrum-name').textContent };
  });
  assert(r.name === 'Gaia', `rail should open on the linked band (Gaia), got ${r.name}`);
  assert(Math.hypot(r.ra - 83.822, r.dec + 5.391) < 0.05, `view should open at the linked spot, got ${r.ra.toFixed(3)}, ${r.dec.toFixed(3)}`);
  assert(Math.abs(r.fov - 12) < 1, `view should open at the linked fov, got ${r.fov.toFixed(2)}`);
  const p = new URLSearchParams(r.hash.slice(1));
  assert(p.get('survey') === gaia.id, `the permalink must keep the linked band, has ${p.get('survey')}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('rail: walks all 9 stops by keyboard — name, hash, layer URL and colour agree', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { geolocation: false });
  await openRail(page);
  await walkRail(page);
  const st = await railState(page);
  assert(SURVEYS.length === 9, `the rail has ${SURVEYS.length} stops; update this scenario's name`);
  assert(!st.toasts.some((t) => NOT_LOADING_RE.test(t)), `no band failed: ${st.toasts.join(' | ')}`);
  assert(st.layersMin >= 1, `the engine dropped to ${st.layersMin} image layers`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// On a slow link the 2.4 MB engine alone takes longer than the boot cover's
// old 9 s ceiling, which then declared "did not finish starting" over an app
// that was still loading fine — and nothing removed that box afterwards.
await scenario('boot cover: a slow engine download still boots, with no startup-help box left', async () => {
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false, settle: 0,
    beforeGoto: (c) => c.route('**/js/vendor/aladin/aladin.js', async (route) => {
      await new Promise((r) => setTimeout(r, 11000));
      try { await route.continue(); } catch (err) { /* closed */ }
    })
  });
  await page.waitForFunction(() => !document.getElementById('boot-screen'), null, { timeout: 30000 })
    .catch(() => { throw new Error('the boot cover never lifted'); });
  await waitForBand(page, TWOMASS, 15000, 'slow boot: ');
  const help = await page.evaluate(() => document.getElementById('boot-help')?.textContent || null);
  assert(!help, `a slow but healthy boot must not leave the startup-help box: "${help}"`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('time: playback moves the Moon; Back to now stops and resets', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  // WebKit CI renders the sky in software, and fast playback re-projects
  // the whole view every frame — the saturated main thread starves
  // Playwright's multi-step click protocol (hit-target checks scheduled
  // between frames) past its timeout. What this scenario asserts is the
  // CLOCK LOGIC behind the buttons, not their hit-testing (every other
  // scenario exercises real clicks), so drive the time controls directly.
  const tap = (sel) => page.evaluate((s) => document.querySelector(s).click(), sel);
  const moonPos = () => page.evaluate(() => {
    for (const c of window.__cats) if (c.name === 'Moon' && c.sources?.length) return [c.sources[0].ra, c.sources[0].dec];
    return null;
  });
  const m0 = await moonPos();
  assert(m0, 'Moon marker missing');
  // The camera anchors in the observer's local frame — wait for the
  // geolocation cache (the horizon layer's boot flow fills it).
  await page.waitForFunction(async () => {
    const { cachedObserver } = await import('/js/observer.js');
    return !!cachedObserver();
  }, null, { timeout: 15000 });
  const centerRa = () => page.evaluate(() => window.__aladin.getRaDec()[0]);
  const ra0 = await centerRa();
  await tap('#time-btn');
  await page.waitForTimeout(300);
  await tap('#time-play');
  await page.waitForTimeout(2400); // hr/s → ~2.4 h of sky time
  const m1 = await moonPos();
  const moved = Math.hypot(((m1[0] - m0[0] + 540) % 360) - 180, m1[1] - m0[1]);
  assert(moved > 0.4, `Moon should move ≳1° under playback, moved ${moved.toFixed(2)}°`);
  // Planetarium behavior: the SKY ITSELF turns — the camera holds the
  // local line of sight, so the view center's RA streams during playback…
  const raPlay = await centerRa();
  const drift = Math.abs(((raPlay - ra0 + 540) % 360) - 180);
  assert(drift > 10, `view should stream with the diurnal motion, drifted ${drift.toFixed(1)}°`);
  const chip = await page.evaluate(() => document.getElementById('time-chip'));
  assert(chip !== null, 'chip element missing');
  await tap('#time-now');
  await page.waitForTimeout(700);
  const stopped = await page.evaluate(async () => (await import('/js/clock.js')).playSpeed() === 0);
  const chipHidden = await page.evaluate(() => document.getElementById('time-chip').hidden);
  assert(stopped && chipHidden, 'Back to now must stop playback and retire the chip');
  // …and Back to now turns it home again (round-trip through the anchor).
  const raBack = await centerRa();
  const home = Math.abs(((raBack - ra0 + 540) % 360) - 180);
  assert(home < 3, `Back to now should return the view (off by ${home.toFixed(2)}°)`);
  // The Easter egg: day/s + play cues the bundled track. The audio file
  // may not be deployed yet (owner-supplied), so the assertions target the
  // TRIGGER logic via its hook — armed at day/s playback, disarmed at stop.
  assert(await page.evaluate(() => !window.__eggWanted), 'egg must be unarmed before day/s playback');
  await tap('#time-btn');
  await page.waitForTimeout(300);
  await page.evaluate(() => { // slide to ∞ — the only position that arms the egg
    const s = document.getElementById('time-speed');
    s.value = '1000';
    s.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await tap('#time-play');
  await page.waitForTimeout(400);
  assert(await page.evaluate(() => window.__eggWanted === true), 'egg must arm on day/s playback');
  // Made in Heaven: the armed egg transforms the UI chrome (violet aura
  // theme — sky overlays were deliberately removed as clutter).
  assert(await page.evaluate(() => document.body.classList.contains('heaven')),
    'heaven theme must accompany the armed egg');
  await tap('#time-now');
  await page.waitForTimeout(400);
  assert(await page.evaluate(() => window.__eggWanted === false), 'egg must disarm when playback stops');
  assert(await page.evaluate(() => !document.body.classList.contains('heaven')),
    'heaven theme must lift when playback stops');
  // The slider→speed mapping across the whole track: EXACT real time at
  // the far left (value 0 is a falsy number — a `|| 500` fallback once
  // served hour-speed there), hour exactly at center, the maximum at ∞.
  const multAt = (val) => page.evaluate((v) => {
    const s = document.getElementById('time-speed');
    s.value = String(v);
    s.dispatchEvent(new Event('input', { bubbles: true }));
    return window.__speedMult;
  }, val);
  assert(Math.abs(await multAt(0) - 1) < 1e-9, 'far left must map to exactly real time (1×)');
  assert(Math.abs(await multAt(500) - 3600) < 0.01, 'center must map to one hour per second');
  assert(Math.abs(await multAt(1000) - 51840) < 0.01, '∞ must map to the maximum rate');
  // Real-time playback is a real STATE: play at 1× reads as playing, keeps
  // the clock honest (unshifted — the offset is frozen, not accrued), and
  // never arms the egg.
  await multAt(0);
  await tap('#time-play');
  await page.waitForTimeout(600);
  const rt = await page.evaluate(async () => {
    const { playSpeed, isTimeShifted, timeOffsetMs } = await import('/js/clock.js');
    return {
      speed: playSpeed(), shifted: isTimeShifted(), offset: timeOffsetMs(),
      egg: window.__eggWanted,
      playing: document.getElementById('time-play').getAttribute('aria-pressed')
    };
  });
  assert(rt.speed === 1, `1× must register as playing at speed 1 (got ${rt.speed})`);
  assert(rt.offset === 0 && rt.shifted === false,
    'real-time playback from now must not shift the clock by even a millisecond');
  assert(!rt.egg, '1× must never arm the egg');
  assert(rt.playing === 'true', 'the play button must show playing at 1×');
  // …and the camera must genuinely TRACK it: the planetarium loop retargets
  // every ~250 ms of app time, which at 1× is every ~250 ms real. (The
  // shipped v96 debounce swallowed all sub-15× motion — the audit's
  // simulation found 1× produced ZERO engine calls; this pins the fix.)
  await page.evaluate(() => {
    const a = window.__aladin;
    const orig = a.gotoRaDec.bind(a);
    window.__gotoCalls = 0;
    a.gotoRaDec = (...args) => { window.__gotoCalls++; return orig(...args); };
  });
  await page.waitForTimeout(1600);
  const gotoCalls = await page.evaluate(() => { const n = window.__gotoCalls; return n; });
  assert(gotoCalls >= 2, `1× playback must stream the camera (got ${gotoCalls} retargets in 1.6 s)`);
  await tap('#time-now');
  await page.waitForTimeout(300);
  assert(await page.evaluate(async () => (await import('/js/clock.js')).playSpeed() === 0),
    'Back to now must stop real-time playback too');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('coordinate grid: draws, rescales with zoom, keeps edge labels', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  const overlayInk = () => page.evaluate(() => {
    const cv = document.getElementById('overlay-canvas');
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++;
    return n;
  });
  await page.waitForTimeout(900);
  const before = await overlayInk();
  await flipRow(page, 'Coordinate grid');
  await page.waitForTimeout(800);
  const wide = await overlayInk();
  assert(wide > before + 2000, `grid should add visible lines (ink ${before} -> ${wide})`);
  // Zoom deep: the graticule must follow in real time, never vanish.
  // The star bloom and the center-ID bubble also ink this view — settle
  // the bubble first, then compare grid-on vs grid-off LIKE FOR LIKE.
  await page.evaluate(() => { window.__aladin.gotoRaDec(83.6, 22.0); window.__aladin.setFoV(1.5); });
  await page.waitForFunction(() => /crab/i.test(window.__dsaBubble || ''), null, { timeout: 20000 });
  await page.waitForTimeout(500);
  const deepOn = await overlayInk();
  await flipRow(page, 'Coordinate grid');
  await page.waitForTimeout(600);
  const deepOff = await overlayInk();
  assert(deepOn > deepOff + 2000, `grid must draw at deep zoom and clear when off (on ${deepOn}, off ${deepOff})`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});


await scenario('center ID: a known object under the crosshair pops its card', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  // Park the crosshair on the Crab Nebula (M1) — curated AND toured, so the
  // card must carry both a type line and a real description. (The boot view
  // itself may legitimately pop Sgr A* first — wait for the Crab by name.)
  await page.evaluate(() => { window.__aladin.gotoRaDec(83.63308, 22.0145); window.__aladin.setFoV(2); });
  await page.waitForFunction(
    () => !document.getElementById('center-card').hidden &&
      /crab/i.test(document.getElementById('center-name').textContent),
    null, { timeout: 20000 } // identification data loads on browser idle
  );
  const card = await page.evaluate(() => ({
    name: document.getElementById('center-name').textContent,
    desc: document.getElementById('center-desc').textContent
  }));
  assert(/crab/i.test(card.name), `card should name the Crab Nebula, got "${card.name}"`);
  assert(card.desc.length > 50, 'the known description must be shown');
  // Zoomed in this close, the object also gets its in-sky label bubble.
  await page.waitForFunction(() => /crab/i.test(window.__dsaBubble || ''), null, { timeout: 5000 });
  // Off to an empty patch: card and bubble must retire.
  await page.evaluate(() => { window.__aladin.gotoRaDec(140, -35); });
  await page.waitForFunction(
    () => document.getElementById('center-card').hidden && !window.__dsaBubble,
    null, { timeout: 5000 }
  );
  // A tour toast announcing the destination suppresses the duplicate card
  // for that one arrival — but the quiet sky bubble still labels it.
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('dsa:destination-announced', { detail: { ra: 83.63308, dec: 22.0145 } }));
    window.__aladin.gotoRaDec(83.63308, 22.0145);
  });
  await page.waitForFunction(() => /crab/i.test(window.__dsaBubble || ''), null, { timeout: 5000 });
  const dupCard = await page.evaluate(() => !document.getElementById('center-card').hidden);
  assert(!dupCard, 'card must stand down when the tour toast already announced the object');
  // The crosshair itself is part of the feature — it must exist and sit centered.
  const cross = await page.locator('#crosshair').boundingBox();
  const vp = page.viewportSize();
  assert(cross && Math.abs(cross.x + cross.width / 2 - vp.width / 2) < 2, 'crosshair must mark the view center');
  // Bundled descriptions: a curated object WITHOUT a tour caption (M2) gets
  // its Wikipedia extract on the card, with the CC BY-SA attribution link.
  await page.evaluate(() => { window.__aladin.gotoRaDec(323.3625, -0.8233); window.__aladin.setFoV(2); });
  // (the description fill runs in the background after the identification
  // set loads — wait for the text itself, not just the card)
  await page.waitForFunction(
    () => !document.getElementById('center-card').hidden &&
      /M2/.test(document.getElementById('center-name').textContent) &&
      /globular/i.test(document.getElementById('center-desc')?.textContent || ''),
    null, { timeout: 10000 });
  const m2 = await page.evaluate(() => ({
    desc: document.getElementById('center-desc')?.textContent || '',
    credit: document.querySelector('#center-desc .obj-desc-credit')?.href || null
  }));
  assert(/globular cluster/i.test(m2.desc), `M2 card should describe the cluster, got "${m2.desc.slice(0, 80)}"`);
  assert(m2.credit && m2.credit.includes('en.wikipedia.org'), 'card description must carry its attribution link');
  // …and the detail panel fills its description slot the same way.
  const panel = await page.evaluate(async () => {
    const { renderDetailPanel } = await import('/js/ui.js');
    renderDetailPanel({ name: 'M2', typeLabel: 'Globular cluster', ra: 323.3625, dec: -0.8233 });
    await new Promise((r) => setTimeout(r, 700));
    const slot = document.querySelector('#detail-content .desc-slot');
    return {
      text: slot?.querySelector('.obj-desc')?.textContent || '',
      credit: slot?.querySelector('.obj-desc-credit')?.textContent || null
    };
  });
  assert(/globular cluster/i.test(panel.text), 'detail panel must show the bundled description');
  assert(panel.credit === 'Wikipedia · CC BY-SA 4.0', `attribution must be exact, got "${panel.credit}"`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// ---- catalogue services: mirror failover and honest failure ----
// Every catalogue host is faked with Playwright request routing, so these
// run identically offline, in CI, and while CDS is down for real.
const tapJson = (cols, rows) => JSON.stringify({ metadata: cols.map((name) => ({ name })), data: rows });
const SIMBAD_HOSTS = /^simbad\.(harvard\.edu|cds\.unistra\.fr)$/;
const SESAME_HOST = (u) => u.hostname === 'vizier.cfa.harvard.edu' || (u.hostname === 'cds.unistra.fr' && u.pathname.includes('sesame'));
const sesameXml = (name, ra, dec) => `<?xml version="1.0" encoding="UTF-8"?>
<Sesame><Target option="SNVA"><name>${name}</name>
${ra == null ? '<INFO>*** Nothing found ***</INFO>' : `<Resolver name="S=Simbad"><otype>*</otype><jradeg>${ra}</jradeg><jdedeg>${dec}</jdedeg><oname>${name}</oname></Resolver>`}
</Target></Sesame>`;
// Every toast ever shown (showToast replaces the visible one, so counting
// what is on screen would hide a double message).
const watchToasts = (page) => page.evaluate(() => {
  window.__toasts = [];
  new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) {
      if (n.classList?.contains('toast')) window.__toasts.push({ kind: n.className, text: n.textContent || '' });
    }
  }).observe(document.getElementById('toast-container'), { childList: true });
});
const toasts = (page) => page.evaluate(() => window.__toasts);
// waitForFunction with a diagnosis: on timeout, say what WAS on screen.
async function waitFor(page, fn, arg, timeout, what) {
  try {
    await page.waitForFunction(fn, arg, { timeout });
  } catch (err) {
    const seen = await toasts(page).catch(() => null);
    throw new Error(`${what}: timed out; toasts=${JSON.stringify(seen)}; console tail: ${page.__console.slice(-6).join(' | ')}`);
  }
}
const tapRawObject = (page, ra, dec) => page.evaluate(([r, d]) =>
  window.__aladin.callbacksByEventName.objectClicked({ ra: r, dec: d, data: {} }), [ra, dec]);

await scenario('catalogue failover: SIMBAD primary 404s, the next mirror answers a tap silently', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await watchToasts(page);
  const hits = [];
  await page.route((u) => SIMBAD_HOSTS.test(u.hostname), (route) => {
    const u = new URL(route.request().url());
    const q = u.searchParams.get('query') || '';
    hits.push(`${u.hostname} ${/allfluxes/.test(q) ? 'allfluxes' : 'detail'}`);
    if (u.hostname === 'simbad.harvard.edu') return route.fulfill({ status: 404, headers: CORS, body: 'not here' });
    const body = /allfluxes/.test(q)
      ? tapJson(['V'], [[3.44]])
      : tapJson(['oid', 'main_id', 'otype', 'ra', 'dec', 'plx_value', 'sp_type', 'dist'],
        [[1575544, 'M  31', 'AGN', 10.684708, 41.26875, null, null, 0.0001]]);
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body });
  });
  await tapRawObject(page, 10.6847, 41.2691);
  await waitFor(page, () => !document.getElementById('detail-panel').hidden &&
    /M\s+31/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 10000, 'detail panel for the mirror-resolved object');
  const panel = await page.evaluate(() => ({
    text: document.getElementById('detail-content').textContent,
    simbad: [...document.querySelectorAll('#detail-content .dlinks a')].find((a) => a.textContent === 'SIMBAD')?.href || ''
  }));
  assert(/3\.44/.test(panel.text), 'the magnitude (allfluxes) must come from the mirror that resolved the object');
  assert(JSON.stringify(hits) === JSON.stringify(['simbad.harvard.edu detail', 'simbad.cds.unistra.fr detail', 'simbad.cds.unistra.fr allfluxes']),
    `expected primary 404 → mirror, then allfluxes pinned to the same mirror; got ${hits.join(', ')}`);
  assert(panel.simbad.startsWith('https://simbad.harvard.edu/simbad/sim-basic?Ident='), `SIMBAD link must use the live page host, got ${panel.simbad}`);
  // A fallback that works stays silent.
  assert(!(await toasts(page)).some((t) => /error/.test(t.kind)), `no error toast expected: ${JSON.stringify(await toasts(page))}`);
  // A second tap starts at the mirror that answered (sticky): one request, no 404 first.
  hits.length = 0;
  await tapRawObject(page, 10.70, 41.30);
  await page.waitForTimeout(500);
  assert(hits[0] === 'simbad.cds.unistra.fr detail', `the next lookup must start at the last good mirror, got ${hits.join(', ')}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('catalogue outage: every SIMBAD mirror down — one clear message, panel closes, switch returns to off', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await watchToasts(page);
  let simbadAsked = 0;
  await page.route((u) => SIMBAD_HOSTS.test(u.hostname), (route) => {
    simbadAsked++;
    return new URL(route.request().url()).hostname === 'simbad.harvard.edu'
      ? route.fulfill({ status: 503, headers: CORS, body: '<html>maintenance</html>' })
      : route.abort('connectionrefused');
  });
  await tapRawObject(page, 10.6847, 41.2691);
  await waitFor(page, () => document.getElementById('detail-panel').hidden, null, 20000, 'detail panel closing after the failed lookup');
  let shown = (await toasts(page)).filter((t) => /error/.test(t.kind));
  assert(shown.length === 1, `exactly one error toast for a failed tap, got ${JSON.stringify(shown)}`);
  assert(/unreachable right now/.test(shown[0].text) && !/HTTP \d/.test(shown[0].text),
    `the message must say the source is unreachable (no raw HTTP code), got "${shown[0].text}"`);

  // A live catalogue layer: one message in plain words, and its switch
  // goes back to off instead of sitting on with nothing drawn.
  await page.evaluate(() => { window.__toasts.length = 0; });
  await flipRow(page, 'Galaxies');
  await waitFor(page, () => {
    const li = [...document.querySelectorAll('#layer-dock-list li')].find((el) => el.querySelector('.toggle-text')?.textContent === 'Galaxies');
    return li && !li.querySelector('input').checked;
  }, null, 20000, 'galaxies switch returning to off');
  shown = (await toasts(page)).filter((t) => /error/.test(t.kind));
  assert(shown.length === 1, `exactly one message for the layer, got ${JSON.stringify(shown)}`);
  assert(/Galaxies couldn.t load/.test(shown[0].text) && /off and on/.test(shown[0].text),
    `layer message must say what failed and how to retry, got "${shown[0].text}"`);
  assert(!/SIMBAD|TAP|next session/.test(shown[0].text), `no jargon / false retry promise: "${shown[0].text}"`);
  // Retry = switch it on again: it really queries again, and on a second
  // failure the switch returns to off again (the same message stays up).
  const before = simbadAsked;
  await flipRow(page, 'Galaxies');
  assert((await rowState(page, 'Galaxies')).checked === true, 'the switch flips on for the retry');
  await waitFor(page, () => {
    const li = [...document.querySelectorAll('#layer-dock-list li')].find((el) => el.querySelector('.toggle-text')?.textContent === 'Galaxies');
    return li && !li.querySelector('input').checked;
  }, null, 20000, 'galaxies switch off after the retry');
  assert(simbadAsked > before, 'switching the layer on again must re-query');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('Gaia stars: every catalogue host down — the message shows and the switch returns to off', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await watchToasts(page);
  const asked = [];
  await page.route((u) => /^(hipscat\.cds\.unistra\.fr|axel\.u-strasbg\.fr)$/.test(u.hostname), (route) => {
    asked.push(new URL(route.request().url()).hostname);
    return asked.length === 1
      ? route.fulfill({ status: 404, headers: CORS, body: 'no' })
      : route.abort('timedout');
  });
  await flipRow(page, 'Gaia stars');
  await waitFor(page, () => window.__toasts.some((t) => /Gaia star catalogue is offline \(CDS outage\)/.test(t.text)), null, 20000, 'the Gaia outage message');
  const row = await rowState(page, 'Gaia stars');
  assert(row.checked === false, 'the Gaia switch must return to off');
  assert(!row.loading, 'the shimmer must clear');
  assert(asked.join(',') === 'hipscat.cds.unistra.fr,axel.u-strasbg.fr', `both catalogue hosts must be tried in order, got ${asked.join(',')}`);
  assert((await toasts(page)).filter((t) => /error/.test(t.kind)).length === 1, 'exactly one message');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('name search: local names need no network; Sesame fails over; outages say so exactly once', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await watchToasts(page);
  const asked = [];
  let mode = { cfa: 'ok', cds: 'ok', delay: 0 };
  await page.route((u) => SESAME_HOST(new URL(u)), async (route) => {
    const u = new URL(route.request().url());
    const host = u.hostname === 'vizier.cfa.harvard.edu' ? 'cfa' : 'cds';
    asked.push(host);
    if (mode.delay) await new Promise((r) => setTimeout(r, mode.delay));
    const name = decodeURIComponent(u.search.slice(1));
    if (mode[host] === 'down') return route.abort('connectionrefused');
    if (mode[host] === 'nothing') return route.fulfill({ status: 200, headers: CORS, contentType: 'text/xml', body: sesameXml(name, null) });
    return route.fulfill({ status: 200, headers: CORS, contentType: 'text/xml', body: sesameXml(name, 12.3456, 45.678) });
  });
  const search = async (q) => {
    await page.evaluate(() => { window.__toasts.length = 0; });
    asked.length = 0;
    await page.fill('#search-input', q);
    await page.waitForTimeout(300); // let the suggestion list render, as a typist would see it
    await page.press('#search-input', 'Enter');
  };
  const errorToasts = async () => (await toasts(page)).filter((t) => /error/.test(t.kind));

  // 1. Bundled names resolve locally — even with every name service down.
  mode = { cfa: 'down', cds: 'down', delay: 0 };
  await search('Ring Nebula');
  await waitFor(page, () => /Ring Nebula/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 5000, 'Ring Nebula resolved locally');
  await search('Andromeda');
  await waitFor(page, () => /Andromeda Galaxy/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 5000, 'Andromeda resolved locally');
  assert(asked.length === 0, `local names must not touch the network, asked: ${asked.join(',')}`);
  assert((await errorToasts()).length === 0, 'no error for a locally known name');

  // 2. The first Sesame mirror (CfA) answers.
  mode = { cfa: 'ok', cds: 'ok', delay: 0 };
  await search('HD 4747');
  await waitFor(page, () => /HD 4747/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 10000, 'HD 4747 from the first mirror');
  assert(asked.join(',') === 'cfa', `the first Sesame mirror must be asked first and only, got ${asked.join(',')}`);

  // 3. The first mirror fails: the second answers, silently.
  mode = { cfa: 'down', cds: 'ok', delay: 0 };
  await search('HD 4748');
  await waitFor(page, () => /HD 4748/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 10000, 'HD 4748 from the second mirror');
  assert(asked.join(',') === 'cfa,cds', `must fail over to the second mirror, got ${asked.join(',')}`);
  assert((await errorToasts()).length === 0, 'a working fallback stays silent');

  // 4. Both down: a visible "Searching…" state while in flight, then
  //    exactly one plain message — no raw error text, no "No results".
  mode = { cfa: 'down', cds: 'down', delay: 400 };
  await search('HD 9999');
  await waitFor(page, () => document.getElementById('search-form').getAttribute('aria-busy') === 'true' &&
    !document.querySelector('#search-form .search-busy').hidden, null, 3000, 'the Searching… busy state');
  await waitFor(page, () => window.__toasts.length > 0, null, 20000, 'the unreachable message');
  await page.waitForTimeout(1500); // a stray second message would land here
  let errs = await errorToasts();
  assert(errs.length === 1, `exactly one message when the name service is unreachable, got ${JSON.stringify(errs)}`);
  assert(errs[0].text.includes("Search can't reach the name service right now. Try a suggestion or coordinates."),
    `plain unreachable message expected, got "${errs[0].text}"`);
  assert(await page.evaluate(() => !document.getElementById('search-form').hasAttribute('aria-busy') &&
    document.querySelector('#search-form .search-busy').hidden), 'the busy state must clear');

  // 5. A genuine negative answer is the only "No results found" — and it
  //    is an answer, so no other mirror is asked.
  mode = { cfa: 'nothing', cds: 'nothing', delay: 0 };
  await search('Zorblax 9');
  await waitFor(page, () => window.__toasts.length > 0, null, 10000, 'the not-found message');
  await page.waitForTimeout(800);
  errs = await errorToasts();
  assert(errs.length === 1 && /No results found for "Zorblax 9"/.test(errs[0].text),
    `a not-found answer must say so once, got ${JSON.stringify(errs)}`);
  assert(asked.length === 1, `a negative answer is an answer: no failover, got ${asked.join(',')}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('onboarding: guided tour steps through, persists; ? and / work', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { geolocation: false, guide: true });
  // Menus must NOT open themselves on a first visit — the tour points
  // instead. (Their expanded state is the user's choice, persisted.)
  assert(await page.evaluate(() => document.getElementById('layer-dock').classList.contains('collapsed')),
    'layer dock must start collapsed');
  assert(await page.evaluate(() => document.getElementById('spectrum-rail').classList.contains('collapsed')),
    'spectrum rail must start collapsed');
  // The click-through tour: welcome first, then Next walks the targets with
  // the highlight ring; the Sky Now step says what it needs and where the
  // location stays (it is not "optional": Sky Now can't work without it).
  await page.waitForSelector('#ui-guide', { timeout: 10000 });
  const welcome = await page.textContent('#ui-guide .guide-text');
  assert(/welcome/i.test(welcome), `first step should welcome, got: ${welcome}`);
  let sawLocationPromise = false;
  let ringShown = false;
  for (let i = 0; i < 5; i++) {
    await page.click('#ui-guide .guide-next');
    await page.waitForTimeout(250);
    const t = await page.textContent('#ui-guide .guide-text');
    if (/needs your location/i.test(t) && /stays on this device/i.test(t) && /11 km/.test(t)) sawLocationPromise = true;
    if (await page.evaluate(() => {
      const r = document.getElementById('guide-ring');
      return r && r.style.opacity === '1' && parseFloat(r.style.width) > 10;
    })) ringShown = true;
  }
  assert(sawLocationPromise, 'the Sky Now step must say it needs location, kept on-device and rounded');
  assert(ringShown, 'the highlight ring must mark targets');
  await page.click('#ui-guide .guide-next'); // "Done" on the last step
  await page.waitForTimeout(300);
  assert(await page.evaluate(() => !document.getElementById('ui-guide')),
    'finishing the tour must remove it');
  await page.reload();
  await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 });
  await page.waitForTimeout(3500);
  await page.waitForTimeout(2500); // past the tour's own appearance delay
  assert(await page.evaluate(() => !document.getElementById('ui-guide')),
    'a finished tour must never return');
  // Keyboard: "?" opens the controls sheet, Esc closes it, "/" focuses search.
  await page.keyboard.press('?');
  assert(!(await page.evaluate(() => document.getElementById('shortcuts-sheet').hidden)), '? must open the shortcuts sheet');
  await page.keyboard.press('Escape');
  assert(await page.evaluate(() => document.getElementById('shortcuts-sheet').hidden), 'Esc must close the shortcuts sheet');
  await page.keyboard.press('/');
  const focused = await page.evaluate(() => document.activeElement?.id);
  assert(focused === 'search-input', `/ must focus search (focused: ${focused})`);
  // Hostile markup in a search must render as TEXT, never execute — the
  // history dropdown once fed raw queries through innerHTML (stored XSS).
  await page.evaluate(async () => {
    const { addToHistory } = await import('/js/search.js');
    addToHistory({ query: '<img src=x onerror="window.__xss=1">', ra: null, dec: null, label: '<b>evil</b>' });
    document.getElementById('search-input').blur();
  });
  await page.click('#search-input');
  await page.waitForTimeout(400);
  const hist = await page.evaluate(() => ({
    xss: window.__xss,
    html: document.getElementById('search-history').innerHTML
  }));
  assert(!hist.xss && hist.html.includes('&lt;b&gt;evil&lt;/b&gt;'),
    'search history must render hostile input inert');
  // Coordinate parsing: impossible clock/angle values must be rejected, and
  // 360° must normalize to the canonical 0°.
  const coords = await page.evaluate(async () => {
    const { parseCoordinates } = await import('/js/search.js');
    return {
      badHour: parseCoordinates('25 10 10 +20 10 10'),
      badMin: parseCoordinates('10 61 10 +20 10 10'),
      badDec: parseCoordinates('10 10 10 +91 10 10'),
      overPole: parseCoordinates('10 10 10 +90 00 01'),
      wrap: parseCoordinates('360 45'),
      good: parseCoordinates('12 30 00 -45 30 00'),
      huge: parseCoordinates('1'.repeat(500))
    };
  });
  assert(coords.badHour === null && coords.badMin === null && coords.badDec === null &&
    coords.overPole === null && coords.huge === null, 'impossible coordinates must be rejected');
  assert(coords.wrap && coords.wrap.ra === 0 && coords.wrap.dec === 45, '360° must normalize to 0°');
  assert(coords.good && Math.abs(coords.good.ra - 187.5) < 1e-9 && Math.abs(coords.good.dec + 45.5) < 1e-9,
    'valid sexagesimal must parse exactly');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('cosmic web: 3-D mode enters and exits, or degrades gracefully without data', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await page.click('#dock-collapse');
  await page.waitForTimeout(700);
  // The dataset is Action-generated: this scenario proves BOTH sides of
  // that fact — full mode when the file is deployed, honest degradation
  // (toast + reverted switch, no errors) when it isn't.
  const hasData = await page.evaluate(async () => {
    try { return (await fetch('data/desi_web.bin')).ok; } catch (e) { return false; }
  });
  await flipRow(page, 'Cosmic web 3-D');
  await page.waitForTimeout(3000);
  if (hasData) {
    assert(await page.evaluate(() => document.getElementById('cosmos-canvas')?.style.display === 'block'),
      '3-D canvas must take the viewport');
    assert(await page.evaluate(() => /DESI DR1/.test(document.getElementById('cosmos-legend')?.textContent || '')),
      'legend must name and credit DESI');
    // The exit control is a TEXT button: it must be wide enough for its
    // label (the .glass-btn base is a 40px icon circle) and sit centered.
    const exit = await page.locator('#cosmos-exit').boundingBox();
    assert(exit && exit.width > 90, `exit button must fit its label, width ${exit?.width}`);
    assert(Math.abs(exit.x + exit.width / 2 - page.viewportSize().width / 2) < 3,
      'exit button must be horizontally centered');
    // The legend obeys the app-wide notification contract: an ✕ dismisses
    // it while the 3-D mode itself stays up.
    await page.click('#cosmos-legend .legend-close');
    await page.waitForTimeout(250);
    assert(await page.evaluate(() => document.getElementById('cosmos-legend').style.display === 'none'),
      'the legend ✕ must dismiss it');
    assert(await page.evaluate(() => document.getElementById('cosmos-canvas').style.display === 'block'),
      'dismissing the legend must not exit the mode');

    // Earth is the view's anchor: three million points with nothing among
    // them give the eye no centre, no sense of facing, no near and far.
    // Assert the globe is actually submitted as geometry every frame (its
    // sphere is the only indexed draw in this view) and that the legend is
    // honest about the one thing that cannot be true of it — the scale.
    const globe = await page.evaluate(async () => {
      const gl = document.getElementById('cosmos-canvas').getContext('webgl');
      const proto = Object.getPrototypeOf(gl);
      const orig = proto.drawElements;
      let calls = 0, verts = 0;
      proto.drawElements = function (m, c, t, o) { calls++; verts = c; return orig.call(this, m, c, t, o); };
      // Nudge the camera so fresh frames are drawn, then stop hooking.
      const c = document.getElementById('cosmos-canvas');
      const r = c.getBoundingClientRect();
      c.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left + 300, clientY: r.top + 350, pointerId: 1, bubbles: true }));
      for (let i = 0; i < 6; i++) {
        c.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + 300 + i * 5, clientY: r.top + 350 + i * 2, pointerId: 1, bubbles: true }));
        await new Promise((z) => requestAnimationFrame(z));
      }
      c.dispatchEvent(new PointerEvent('pointerup', { clientX: r.left + 330, clientY: r.top + 362, pointerId: 1, bubbles: true }));
      await new Promise((z) => setTimeout(z, 400));
      proto.drawElements = orig;
      return { calls, verts, depth: !!gl.getContextAttributes().depth };
    });
    assert(globe.calls > 0, 'Earth never drew: the 3-D view has no anchor at its centre');
    assert(globe.verts > 1000, `Earth should be a real sphere mesh, got ${globe.verts} indices`);
    // Without a depth buffer every point draws over the globe and the map
    // stays a flat sheet instead of a volume with a near and a far side.
    assert(globe.depth, 'the 3-D context must have a depth buffer so Earth can occlude what is behind it');
    const legendText = await page.evaluate(() => document.getElementById('cosmos-legend')?.textContent || '');
    assert(/not to scale/i.test(legendText), 'the legend must say the globe is not to scale');
    assert(/north celestial pole/.test(legendText), 'the legend should say what IS true: the axis is real');

    // Detail budget. The map is meant to be the full DESI catalog, which is
    // far too many points to redraw every frame of a drag — so it thins
    // while moving and must come back to FULL resolution once still. An
    // earlier build keyed that off "camera moved at all", and because the
    // idle drift never stops, the full-detail frame never landed and the
    // map sat permanently at a quarter of what it had downloaded.
    const draws = await page.evaluate(async () => {
      const gl = document.getElementById('cosmos-canvas').getContext('webgl');
      const proto = Object.getPrototypeOf(gl);
      const orig = proto.drawArrays;
      const seen = [];
      proto.drawArrays = function (m, f, c) { seen.push(c); return orig.call(this, m, f, c); };
      const c = document.getElementById('cosmos-canvas');
      const r = c.getBoundingClientRect();
      c.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left + 300, clientY: r.top + 350, pointerId: 1, bubbles: true }));
      for (let i = 0; i < 20; i++) {
        c.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + 300 + i * 7, clientY: r.top + 350 + i * 3, pointerId: 1, bubbles: true }));
        await new Promise((z) => requestAnimationFrame(z));
      }
      c.dispatchEvent(new PointerEvent('pointerup', { clientX: r.left + 440, clientY: r.top + 410, pointerId: 1, bubbles: true }));
      const moving = seen.slice();
      const movingMax = moving.length ? Math.max(...moving) : 0;
      seen.length = 0;
      // Wait for the full-detail frame rather than guessing how long inertia
      // takes. A fixed pause raced the frame rate: once Earth was added each
      // frame costs more, so the same 3.5 s covered fewer frames and caught
      // the map still thinned out. The invariant is that full detail ARRIVES.
      const deadline = Date.now() + 20000;
      let settledMax = 0;
      while (Date.now() < deadline) {
        settledMax = seen.length ? Math.max(...seen) : 0;
        if (settledMax >= movingMax && settledMax > 0) break;
        await new Promise((z) => setTimeout(z, 250));
      }
      proto.drawArrays = orig;
      return { movingMax, settledMax };
    });
    assert(draws.settledMax > 0, 'no frame was drawn after the camera settled');
    assert(draws.movingMax === 0 || draws.settledMax >= draws.movingMax,
      `full detail must come back once the camera settles: settled ${draws.settledMax} vs moving ${draws.movingMax}`);
    // Escape leaves the mode AND flips the dock switch back off.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    assert(await page.evaluate(() => document.getElementById('cosmos-canvas').style.display === 'none'),
      'Escape must return to the sky');
    const st = await rowState(page, 'Cosmic web 3-D');
    assert(st.checked === false, 'the dock switch must follow the exit');
  } else {
    const st = await rowState(page, 'Cosmic web 3-D');
    assert(st.checked === false, 'the switch must revert when the dataset is absent');
    assert(await page.evaluate(() => [...document.querySelectorAll('.toast')].some((t) => /DESI 3-D/.test(t.textContent || ''))),
      'a toast must explain the missing dataset');
  }
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// ---- 3-D mode: orientation, chrome, memory, night vision ----
const cosmosDebug = (page) => page.evaluate(async () => (await import('./js/cosmos3d.js')).cosmosDebug());
const cosmosOn = (page) => page.waitForFunction(
  () => document.getElementById('cosmos-canvas')?.style.display === 'block', null, { timeout: 60000 });
const hasDesi = (page) => page.evaluate(async () => {
  try { return (await fetch('data/desi_web.bin', { method: 'HEAD' })).ok; } catch (e) { return false; }
});
const visible = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
}, sel);
const overlaps = (a, b) => !!(a && b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height);
const dragCanvas = async (page, x, y, dx) => {
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x + (i * dx) / 8, y, { steps: 1 });
  await page.mouse.up();
  await page.waitForTimeout(200);
};

await scenario('cosmic web: on a phone the legend stays clear of Earth, closes, and comes back', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { viewport: { width: 390, height: 844 } });
  if (!(await hasDesi(page))) { await ctx.close(); return; } // the scenario above covers a missing dataset
  // Open the dock before entry: on a phone the mode must fold it, then give it back.
  await page.click('#dock-collapse');
  await page.waitForTimeout(700);
  assert(!(await page.evaluate(() => document.getElementById('layer-dock').classList.contains('collapsed'))), 'dock should start open');
  await flipRow(page, 'Cosmic web 3-D');
  await cosmosOn(page);
  await page.waitForTimeout(1500);
  assert(await page.evaluate(() => document.getElementById('layer-dock').classList.contains('collapsed')),
    'the layer dock must fold on a phone so it does not cover the map');
  const dbg = await cosmosDebug(page);
  assert(dbg.earth && dbg.earth.r > 10, `Earth must be on screen: ${JSON.stringify(dbg.earth)}`);
  const leg = await page.locator('#cosmos-legend').boundingBox();
  assert(leg, 'the legend must open on entry');
  // Never over Earth: the legend box keeps clear of the globe's disc.
  const { x, y, r } = dbg.earth;
  const nx = Math.max(leg.x, Math.min(x, leg.x + leg.width)), ny = Math.max(leg.y, Math.min(y, leg.y + leg.height));
  assert(Math.hypot(nx - x, ny - y) > r + 8, `legend ${JSON.stringify(leg)} covers Earth at ${x},${y} r${r}`);
  // Compact, and full width minus margins: not a narrow column.
  assert(leg.width >= 390 - 2 * 12 - 2 && leg.x >= 11, `legend should span the phone width, got ${leg.width} at x ${leg.x}`);
  assert(leg.height < 844 * 0.3, `legend must be compact, got ${leg.height}px tall`);
  const text = await page.evaluate(() => document.getElementById('cosmos-legend').textContent);
  assert(/Galaxies/.test(text) && /Quasars/.test(text), 'the legend needs a colour key');
  assert(/real galaxy/.test(text) && /Earth at the centre/.test(text), 'the legend must say what a point is and where Earth is');
  assert(!/center/.test(text), 'one spelling: centre');
  // The key's colours are the shader's: warm galaxies, blue quasars.
  const dots = await page.evaluate(() => ['galaxy', 'quasar'].map((k) =>
    getComputedStyle(document.querySelector(`#cosmos-legend .cosmos-dot-${k}`)).backgroundColor));
  assert(dots[0] === 'rgb(250, 224, 179)' && dots[1] === 'rgb(115, 191, 255)', `key colours drifted from the shader: ${dots}`);
  // Back to the sky clear of the dock; the legend control present and uncovered.
  const exit = await page.locator('#cosmos-exit').boundingBox();
  assert(!overlaps(exit, await page.locator('#layer-dock').boundingBox()), 'Back to the sky must not overlap the dock');
  assert(await visible(page, '#cosmos-info'), 'the legend control must be visible');
  assert(!overlaps(leg, await page.locator('#cosmos-info').boundingBox()), 'the legend must not cover its own control');
  // No timer: still up after the old 12 s auto-hide would have fired.
  await page.waitForTimeout(12500);
  assert(await visible(page, '#cosmos-legend'), 'the legend must stay until dismissed, not time out');
  // The first drag puts it away.
  await dragCanvas(page, 195, 300, 80);
  assert(!(await visible(page, '#cosmos-legend')), 'the first drag must put the legend away');
  // The control brings it back, and a legend asked for survives a drag.
  await page.click('#cosmos-info');
  await page.waitForTimeout(150);
  assert(await visible(page, '#cosmos-legend'), 'the legend control must bring it back');
  assert(await page.evaluate(() => document.getElementById('cosmos-info').getAttribute('aria-expanded')) === 'true', 'aria-expanded must follow');
  await dragCanvas(page, 195, 300, 60);
  assert(await visible(page, '#cosmos-legend'), 'a legend the person asked for stays until closed');
  await page.click('#cosmos-legend .legend-close');
  await page.waitForTimeout(150);
  assert(!(await visible(page, '#cosmos-legend')), 'the ✕ must close it');
  await page.click('#cosmos-info');
  await page.waitForTimeout(150);
  assert(await visible(page, '#cosmos-legend'), 'and it comes back again');
  await page.click('#cosmos-exit');
  await page.waitForTimeout(800);
  assert(!(await page.evaluate(() => document.getElementById('layer-dock').classList.contains('collapsed'))),
    'the dock must be restored open on exit');
  assert(await page.evaluate(() => localStorage.getItem('dsa-dockcollapsed')) === 'false',
    'folding the dock for the visit must not overwrite the saved preference');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('cosmic web: sky-only controls are hidden and unfocusable in 3-D, and restored after', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  if (!(await hasDesi(page))) { await ctx.close(); return; }
  const SKY = ['#cool-btn', '#skynow-btn', '#gyro-toggle', '#time-btn', '#search-input', '#spectrum-track',
    '#view-toggle', '#share-btn', '#zoom-in', '#coords-hud'];
  const shown = async () => { const out = {}; for (const s of SKY) out[s] = await visible(page, s); return out; };
  const before = await shown();
  // Some things are inert on the sky too (the collapsed layer list), so the
  // bar is "3-D mode leaves nothing inert that was not inert before".
  const inertIds = () => page.evaluate(() => [...document.querySelectorAll('[inert]')].map((n) => n.id || n.className).sort().join(','));
  const inertBefore = await inertIds();
  assert(before['#cool-btn'] && before['#search-input'] && before['#skynow-btn'], `sky controls should start visible: ${JSON.stringify(before)}`);
  await flipRow(page, 'Cosmic web 3-D');
  await cosmosOn(page);
  await page.waitForTimeout(1200);
  const during = await shown();
  const stillShown = SKY.filter((s) => during[s]);
  assert(stillShown.length === 0, `sky-only controls visible in 3-D: ${stillShown.join(', ')}`);
  assert(await page.evaluate(() => document.activeElement?.id === 'cosmos-exit'), 'Back to the sky must take focus on entry');
  assert(await visible(page, '#cosmos-exit'), 'Back to the sky must be visible');
  // Out of the tab order and the accessibility tree too.
  assert(await page.evaluate((sel) => sel.every((s) => document.querySelector(s)?.closest('[inert]')), SKY),
    'hidden sky controls must be inert');
  const tabbed = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    tabbed.push(await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName));
  }
  const leaked = tabbed.filter((id) => SKY.includes('#' + id));
  assert(leaked.length === 0, `Tab reached hidden sky controls: ${leaked.join(', ')}`);
  // Sky shortcuts must not act invisibly: "/" must not focus the hidden search,
  // and "+" acts on the 3-D camera, not the hidden zoom button.
  await page.evaluate(() => {
    document.getElementById('cosmos-exit').focus();
    let n = 0;
    document.getElementById('zoom-in').addEventListener('click', () => n++);
    window.__zoomClicks = () => n;
  });
  await page.keyboard.press('/');
  assert(await page.evaluate(() => document.activeElement?.id !== 'search-input'), '"/" must not focus the hidden search');
  await page.keyboard.press('+');
  assert(await page.evaluate(() => window.__zoomClicks()) === 0, '"+" must not zoom the hidden sky');
  // At rest the render loop sleeps: no redraws while nothing moves.
  await page.waitForTimeout(1000);
  const a = await cosmosDebug(page);
  await page.waitForTimeout(1500);
  const b = await cosmosDebug(page);
  assert(b.frames === a.frames && !b.looping, `the 3-D view kept working at rest: ${b.frames - a.frames} redraws, looping ${b.looping}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  const after = await shown();
  const lost = SKY.filter((s) => before[s] && !after[s]);
  assert(lost.length === 0, `sky controls not restored after exit: ${lost.join(', ')}`);
  assert(await inertIds() === inertBefore, `3-D mode must leave inert exactly as it found it: before "${inertBefore}", after "${await inertIds()}"`);
  await page.keyboard.press('/');
  assert(await page.evaluate(() => document.activeElement?.id === 'search-input'), '"/" must work again on the sky');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('cosmic web: three visits leak no canvas, context or buffer, and the sky returns at the same view', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  if (!(await hasDesi(page))) { await ctx.close(); return; }
  // Count the 3-D mode's GPU objects: it is the app's only WebGL1 user (the
  // sky engine is WebGL2), so these counters see this mode alone.
  await page.evaluate(async () => {
    const c = { buffers: 0, textures: 0, programs: 0, shaders: 0, contexts: 0, released: 0 };
    const P = WebGLRenderingContext.prototype;
    const wrap = (name, key, d) => {
      const o = P[name];
      P[name] = function (...a) { const r = o.apply(this, a); if (d ? a[0] : r) c[key] += d || 1; return r; };
    };
    wrap('createBuffer', 'buffers'); wrap('deleteBuffer', 'buffers', -1);
    wrap('createTexture', 'textures'); wrap('deleteTexture', 'textures', -1);
    wrap('createProgram', 'programs'); wrap('deleteProgram', 'programs', -1);
    wrap('createShader', 'shaders'); wrap('deleteShader', 'shaders', -1);
    const gc = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (t, ...a) {
      const had = this.__ctx;
      const r = gc.call(this, t, ...a);
      if (t === 'webgl' && r && !had) { c.contexts++; this.__ctx = true; }
      return r;
    };
    // Released contexts: count loseContext() itself (the canvas is already
    // out of the document by then, so no listener up the tree would see it).
    const probe = document.createElement('canvas').getContext('webgl')?.getExtension('WEBGL_lose_context');
    if (probe) {
      const LP = Object.getPrototypeOf(probe), ol = LP.loseContext;
      LP.loseContext = function () { c.released++; return ol.call(this); };
      probe.loseContext();
      c.released = 0;
      c.contexts = 0; // the probe's own context is not the mode's
    }
    window.__glCount = c;
    (await import('./js/cosmos3d.js')).setReleaseGrace(400);
  });
  const view = () => page.evaluate(() => [...window.__aladin.getRaDec(), window.__aladin.getFov()[0]].map((v) => v.toFixed(6)).join(','));
  const view0 = await view();
  const canvases0 = await page.evaluate(() => document.querySelectorAll('canvas').length);
  for (let i = 0; i < 3; i++) {
    await flipRow(page, 'Cosmic web 3-D');
    await cosmosOn(page);
    await page.waitForTimeout(800);
    const d = await cosmosDebug(page);
    assert(d.live && d.decodedInWorker, `visit ${i + 1}: the map must be live and decoded in the worker`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    const shrunk = await cosmosDebug(page);
    assert(!shrunk.canvas || (shrunk.canvas.width <= 1 && shrunk.canvas.height <= 1),
      `visit ${i + 1}: the canvas must shrink at once on exit, got ${JSON.stringify(shrunk.canvas)}`);
    await page.waitForTimeout(1200); // past the (shortened) grace period
    const gone = await cosmosDebug(page);
    assert(!gone.live && !gone.canvas, `visit ${i + 1}: the GL context must be released after the grace period`);
  }
  const c = await page.evaluate(() => ({ ...window.__glCount }));
  assert(c.contexts === 3 && c.released === 3, `contexts made/released: ${c.contexts}/${c.released}`);
  assert(c.buffers === 0 && c.textures === 0 && c.programs === 0 && c.shaders === 0, `GPU objects leaked: ${JSON.stringify(c)}`);
  assert(await page.evaluate(() => !document.getElementById('cosmos-canvas')), 'no 3-D canvas may remain');
  assert(await page.evaluate(() => document.querySelectorAll('canvas').length) === canvases0, 'canvas count must return to where it started');
  assert(!(await page.evaluate(() => document.body.classList.contains('cosmos-on'))), 'the mode class must be gone');
  assert(await page.evaluate(() => getComputedStyle(document.getElementById('aladin-lite-div')).visibility === 'visible'), 'the sky must be visible again');
  const view1 = await view();
  assert(view1 === view0, `the sky must come back at the same view: ${view0} vs ${view1}`);
  // A deliberate release is not a failure: no "lost its graphics context" toast.
  assert(!(await page.evaluate(() => [...document.querySelectorAll('.toast')].some((t) => /lost its graphics/.test(t.textContent)))),
    'a deliberate release must not be reported as a context loss');
  // Within the grace period a return is instant: same context, no re-upload.
  await page.evaluate(async () => (await import('./js/cosmos3d.js')).setReleaseGrace(15000));
  await flipRow(page, 'Cosmic web 3-D');
  await cosmosOn(page);
  const u1 = (await cosmosDebug(page)).uploads;
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await flipRow(page, 'Cosmic web 3-D');
  await cosmosOn(page);
  assert((await cosmosDebug(page)).uploads === u1, 'a quick return must reuse the live GL state');
  await page.keyboard.press('Escape');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('cosmic web: red-light mode covers the 3-D view', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  if (!(await hasDesi(page))) { await ctx.close(); return; }
  await flipRow(page, 'Cosmic web 3-D');
  await cosmosOn(page);
  await page.click('#cosmos-legend .legend-close');
  await page.waitForTimeout(2500);
  // The composited screenshot is the honest source (see decodePng): sample
  // the middle of the globe, which is blue-green in full colour.
  const earthColour = async () => {
    const e = (await cosmosDebug(page)).earth;
    const img = decodePng(await page.screenshot({ clip: { x: e.x - e.r * 0.6, y: e.y - e.r * 0.6, width: e.r * 1.2, height: e.r * 1.2 } }));
    let R = 0, G = 0, B = 0;
    for (let i = 0; i < img.w * img.h; i++) { R += img.data[i * img.ch]; G += img.data[i * img.ch + 1]; B += img.data[i * img.ch + 2]; }
    const n = img.w * img.h;
    return { R: Math.round(R / n), G: Math.round(G / n), B: Math.round(B / n) };
  };
  const plain = await earthColour();
  assert(plain.B > plain.R, `Earth should read blue before red mode: ${JSON.stringify(plain)}`);
  await page.click('#redlight-toggle');
  await page.waitForTimeout(500);
  assert(await page.evaluate(() => /sepia/.test(getComputedStyle(document.getElementById('cosmos-canvas')).filter)),
    'red-light mode must filter the 3-D canvas');
  const red = await earthColour();
  assert(red.R > 2 * red.B && red.R > 2 * red.G, `the 3-D view must turn red in night-vision mode: ${JSON.stringify(red)}`);
  await page.click('#redlight-toggle');
  await page.keyboard.press('Escape');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// ---- the map of the universe (v119, js/universe/) ----
// The engine's contracts in a real WebGL2 context. The first two scenarios
// run on a bare page (a canvas and nothing else): they exercise the engine
// modules directly, with no app around them. The last two run the mode in
// the app, behind its development switch (?universe=1).
async function universeLab(deviceScaleFactor = 1) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor, serviceWorkers: 'block' });
  await ctx.route('**/universe-lab.html', (route) => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><body style="margin:0"><canvas id="c" style="display:block;width:100vw;height:100vh"></canvas>'
  }));
  const page = await ctx.newPage();
  lastPage = page;
  page.__errors = [];
  page.__console = [];
  page.on('pageerror', (e) => page.__errors.push(e.message));
  page.on('console', (m) => { page.__console.push(`[${m.type()}] ${m.text()}`.slice(0, 300)); });
  await page.goto(`${baseURL}/universe-lab.html`);
  return { ctx, page };
}
const universeDebug = (page) => page.evaluate(async () => (await import('./js/universe/mode.js')).universeDebug());

await scenario('universe map: the GPU places every lattice and mesh within 0.01 px of float64, from 10^7 m to 10^27 m', async () => {
  const { ctx, page } = await universeLab();
  const { rows, left } = await page.evaluate(async () => {
    const { createRenderer } = await import('./js/universe/gl.js');
    const { createProbe, sampleLattice } = await import('./js/universe/probe.js');
    const { frameState, FOCUS_PRECISION_FLOOR, LOG_D_MAX } = await import('./js/universe/camera.js');
    const { unitSphere } = await import('./js/universe/geometry.js');
    const { AU_M, PC_M, KPC_M, MPC_M, EARTH_RADIUS_M, EDGE_RADIUS_M } = await import('./js/universe/units.js');
    const renderer = createRenderer(document.getElementById('c'));
    const probe = createProbe(renderer);
    const viewport = { cssW: 390, cssH: 844 };   // the phone the design's thresholds are stated for
    const dir = (raDeg, decDeg, r) => { const a = raDeg * Math.PI / 180, b = decDeg * Math.PI / 180; return [r * Math.cos(b) * Math.cos(a), r * Math.cos(b) * Math.sin(a), r * Math.sin(b)]; };
    // The Sun from Earth on some day: where heliocentric and barycentric files are anchored.
    const sun = dir(250, -22.5, 0.985 * AU_M);
    const from = (o, v) => v.map((x, k) => x + o[k]);
    const foci = {
      'Earth': [0, 0, 0],
      'the Moon': dir(100, 20, 384400e3),
      'Neptune': from(sun, dir(5, 2, 30 * AU_M)),
      'Proxima Centauri, 4.2 light-years': from(sun, dir(217.4, -62.7, 1.302 * PC_M)),
      'the Galactic centre': from(sun, dir(266.4, -28.9, 8.2 * KPC_M)),
      'Andromeda, 2.5 million light-years': from(sun, dir(10.7, 41.3, 761 * KPC_M)),
      'a galaxy 9.8 billion light-years away': from(sun, dir(185, 32, 3000 * MPC_M)),
      'a quasar 42 billion light-years away, near the edge': from(sun, dir(40, -50, 13000 * MPC_M))
    };
    // One lattice of each kind the map holds (DATA-DESIGN A5 steps), and one no file uses that stresses the path.
    const lattices = [
      { name: 'galaxy web, int16, 0.5 Mpc step', bits: 16, centreM: sun, stepM: 0.5 * MPC_M },
      { name: 'Milky Way model, int16, 1.2 pc step', bits: 16, centreM: sun, stepM: 1.2 * PC_M },
      { name: 'nearby stars, int16, 0.004 pc step', bits: 16, centreM: sun, stepM: 0.004 * PC_M },
      { name: 'Solar System, int32, 150 m step about Earth', bits: 32, centreM: [0, 0, 0], stepM: 1e-6 * AU_M },
      { name: 'one int32 lattice across the whole universe, 7 pc step', bits: 32, centreM: [0, 0, 0], stepM: 2.1e17 }
    ];
    const rows = [];
    for (const lat of lattices) {
      const max = lat.bits === 16 ? 32767 : 2147483647;
      for (const [where, nominal] of Object.entries(foci)) {
        const node = nominal.map((x, k) => Math.round((x - lat.centreM[k]) / lat.stepM));
        if (node.some((q) => Math.abs(q) > max * 0.99)) continue;   // this lattice does not reach that far
        const focus = node.map((q, k) => lat.centreM[k] + q * lat.stepM);   // data exists only on nodes
        // Every decade the camera allows at this focus (camera.js: FOCUS_PRECISION_FLOOR).
        const first = Math.max(7, Math.ceil(Math.log10(FOCUS_PRECISION_FLOOR * Math.hypot(...focus))));
        for (let logD = first; logD <= 27; logD++) {
          const view = { focus, logD, yaw: 0.6, pitch: 0.3 };
          const points = sampleLattice(frameState(view, viewport), lat);
          const r = probe.lattice({ view, viewport, points, centreM: lat.centreM, stepM: lat.stepM });
          const row = { kind: lat.name, where, logD, inView: r.inView, maxErrorPx: r.maxErrorPx };
          if (logD === first || logD % 5 === 0) row.wobblePx = probe.wobble({ view, viewport, ...lat });
          rows.push(row);
        }
      }
    }
    // Body-local meshes: a unit sphere at its body's true radius, focused on a vertex of its surface.
    const sphere = unitSphere();
    const vertex = [0, 1, 2].map((k) => sphere.positions[3 * 2000 + k]);
    for (const [name, originM, radiusM, decades] of [
      ['Earth, unit sphere', [0, 0, 0], EARTH_RADIUS_M, [7, 8, 9, 12]],
      ['the Moon, unit sphere', foci['the Moon'], 1737400, [7, 8, 9]],
      ['a Sun-sized body at Proxima, unit sphere', foci['Proxima Centauri, 4.2 light-years'], 6.957e8, [9, 10, 14]],
      ['the edge sphere, focused on its surface', [0, 0, 0], EDGE_RADIUS_M, [17, 20, 23, 26, 27]]
    ]) {
      const focus = vertex.map((x, k) => originM[k] + x * radiusM);
      for (const logD of decades) {
        const r = probe.local({ view: { focus, logD, yaw: 0.6, pitch: 0.3 }, viewport, positions: sphere.positions, originM, unitM: radiusM });
        rows.push({ kind: name, where: 'its surface', logD, inView: r.inView, maxErrorPx: r.maxErrorPx });
      }
    }
    // The first view itself: the whole edge sphere from three radii out.
    const whole = probe.local({ view: { focus: [0, 0, 0], logD: LOG_D_MAX, yaw: 0.6, pitch: 0.3 }, viewport, positions: sphere.positions, originM: [0, 0, 0], unitM: EDGE_RADIUS_M });
    rows.push({ kind: 'the edge sphere, whole', where: 'Earth', logD: LOG_D_MAX, inView: whole.inView, maxErrorPx: whole.maxErrorPx });
    probe.dispose();
    const left = renderer.live();
    renderer.release();
    return { rows, left };
  });
  const lattice = rows.filter((r) => /int(16|32)/.test(r.kind));
  assert(lattice.length > 300, `only ${lattice.length} lattice probes ran`);
  for (let e = 7; e <= 27; e++) assert(lattice.some((r) => r.logD === e), `no probe at 10^${e} m`);
  assert(lattice.some((r) => /9\.8 billion/.test(r.where) && /int16/.test(r.kind)) && lattice.some((r) => /42 billion/.test(r.where)),
    'a focus billions of light-years from Earth must be probed');
  for (const r of rows) {
    const at = `${r.kind}, focus ${r.where}, d = 10^${r.logD} m`;
    assert(r.inView >= 1, `${at}: nothing in view to measure`);
    assert(r.maxErrorPx < 0.01, `${at}: ${r.maxErrorPx} px from the float64 reference (${r.inView} points)`);
    assert(r.wobblePx === undefined || r.wobblePx < 0.005, `${at}: wobbles ${r.wobblePx} px during a slow orbit`);
  }
  const worst = (list, key) => list.reduce((a, b) => ((b[key] ?? 0) > (a[key] ?? 0) ? b : a));
  const w = worst(rows, 'maxErrorPx'), j = worst(rows, 'wobblePx');
  const points = rows.reduce((n, r) => n + r.inView, 0);
  console.log(`      precision: ${rows.length} probes, ${points} points in view; worst error ${w.maxErrorPx.toExponential(2)} px (${w.kind}, ${w.where}, 10^${w.logD} m); ` +
    `worst wobble ${j.wobblePx.toExponential(2)} px (${j.kind}, ${j.where}, 10^${j.logD} m)`);
  assert(left.buffers + left.vertexArrays + left.programs === 0, `the probe left GPU objects: ${JSON.stringify(left)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: decoded point files and the edge draw through the Layer contract; simulated never passes as measured', async () => {
  const { ctx, page } = await universeLab(2);
  const r = await page.evaluate(async () => {
    const { createRenderer } = await import('./js/universe/gl.js');
    const { createLayerRegistry, latticeOf } = await import('./js/universe/layer.js');
    const { createPointLayer } = await import('./js/universe/layers/points.js');
    const { createEdgeLayer } = await import('./js/universe/layers/edge.js');
    const { createCamera, project, VIEWS } = await import('./js/universe/camera.js');
    const { createLoadSession } = await import('./js/universe/data.js');
    const { MPC_M } = await import('./js/universe/units.js');
    const canvas = document.getElementById('c');
    const renderer = createRenderer(canvas);
    const viewport = renderer.resize();
    const gl = renderer.gl;
    const layers = createLayerRegistry(renderer);
    const web = layers.add(createPointLayer({ id: 'web_real' }));
    const fill = layers.add(createPointLayer({ id: 'web_fill' }));
    // A layer with per-point byte attributes, as star files carry. This
    // appearance is a TEST PATTERN that shows the decoded values as colour;
    // the real star rule (apparent brightness, BP-RP colour) is the renderer stream's.
    const stars = layers.add(createPointLayer({
      id: 'stars',
      appearance: {
        attributes: ['abs_g', 'bp_rp'],
        glsl: `vec3 pointLight(int cls, vec4 value, bvec4 measured, vec3 eyeSpace) {
          return vec3((value.x + 5.0) / 25.0, measured.y ? 1.0 : 0.0, (value.y + 0.5) / 5.0) * step(0.0, length(eyeSpace) * uD);
        }`
      }
    }));
    const edge = layers.add(createEdgeLayer());
    let refused = '';
    try { layers.add({ id: 'web_real', init() {}, prepare() {}, dispose() {}, stats() {} }); } catch (e) { refused += `dup:${e.message};`; }
    try { layers.add({ id: 'broken', init() {} }); } catch (e) { refused += `shape:${e.message};`; }

    // IN-TEST FAKES of parseUPC's result and of the file jobs, shaped exactly
    // like the contract; replace with js/universe/upc.js and the fixture
    // build under tests/fixtures/universe/ when the data foundation lands.
    const SIM = 15 << 8, QUASAR = 3, RED = 1;
    const base = [4000, -1500, 2200];   // a lattice node 2,400 Mpc from Earth: 7.7 billion light-years
    const node = (dx, dy, dz, cls) => [base[0] + dx, base[1] + dy, base[2] + dz, cls];
    const decoded = (job, pts, extra = {}) => ({
      header: { layer: job.layer, tier: 0, count: pts.length, unit: job.unit, frame: 'ICRS', origin: 'SSB', lattice: { center: [0, 0, 0], step: 0.5 },
        simulated: job.simulated, ...extra.header },
      count: pts.length, points: Int16Array.from(pts.flat()), attrs: extra.attrs || {}
    });
    const job = (layer, simulated, count) => ({ id: `${layer}_t0`, url: `x/${layer}`, format: 'upc1', layer, tier: 0, fraction: null, bytes: 1000,
      sha256: '', decodedSha256: null, count, simulated, unit: 'Mpc', origin: 'SSB', creditIds: [], stage: 'first', chain: layer, step: 0 });
    const files = {
      web_real: (j) => decoded(j, [node(0, 0, 0, 0), node(40, 0, 0, QUASAR), node(-40, 0, 0, RED)]),
      web_fill: (j) => decoded(j, [node(0, 40, 0, SIM), node(0, -40, 0, SIM | QUASAR)]),
      stars: (j) => decoded(j, [node(0, 0, 40, 0), node(0, 0, -40, 0)], {
        // abs_g: bin 255 is M = 20, bin 51 is M = 0. bp_rp: bin 254 is 4.5; bin 255 means not measured.
        attrs: { abs_g: Uint8Array.from([255, 51]), bp_rp: Uint8Array.from([254, 255]), unknown_block: Uint8Array.from([1, 2]) },
        header: { attr_scales: { abs_g: { min: -5, max: 20, max_bin: 255 }, bp_rp: { min: -0.5, max: 4.5, max_bin: 254, missing: 255 } } }
      })
    };
    const jobs = [job('web_real', false, 3), job('web_fill', true, 2), job('stars', false, 2)];
    const session = createLoadSession({ jobs, loader: { load: async (j) => files[j.layer](j) } });
    session.on('file', ({ job: j, data }) => layers.get(j.layer).addPoints({
      points: data.points, attrs: data.attrs, attrScales: data.header.attr_scales, lattice: latticeOf(data.header), simulated: j.simulated
    }));
    await new Promise((done) => { session.on('done', done); session.start(); });
    let noAttrs = '';
    try { stars.addPoints({ points: new Int16Array(4), lattice: latticeOf(files.stars(jobs[2]).header), simulated: false, attrs: {} }); } catch (e) { noAttrs = e.message; }

    const camera = createCamera();
    const sunM = [1.2e11, -8e10, -3.5e10];
    const at = (q) => q.slice(0, 3).map((v, k) => sunM[k] + v * 0.5 * MPC_M);
    camera.set({ focus: at(base), logD: Math.log10(120 * MPC_M), yaw: 0.6, pitch: 0.3 });
    const BACKGROUND = [3, 5, 16];   // gl.js CLEAR_COLOUR in 8 bits
    const draw = (budget = { points: 1e6 }) => {
      const fs = camera.frameState(viewport, { time: 0, sunM });
      const plan = renderer.frame(fs, layers, budget);
      // The light the GPU left around a lattice node: the 5 x 5 pixels that
      // hold its sprite, summed, less the background those pixels started with.
      const colourAt = (q) => {
        const p = project(fs, at(q));
        const px = new Uint8Array(100);
        gl.readPixels(Math.floor(p.x * fs.dpr) - 2, canvas.height - Math.floor(p.y * fs.dpr) - 3, 5, 5, gl.RGBA, gl.UNSIGNED_BYTE, px);
        const sum = [0, 0, 0];
        for (let i = 0; i < 100; i += 4) for (let k = 0; k < 3; k++) sum[k] += px[i + k] - BACKGROUND[k];
        return sum;
      };
      return { fs, plan, colourAt };
    };
    // Newly arrived data fades in: the loop is asked to keep drawing until it has.
    const fading = draw().plan.animating;
    await new Promise((z) => setTimeout(z, 450));
    const f1 = draw();
    const seen = {
      galaxy: f1.colourAt(node(0, 0, 0)), quasar: f1.colourAt(node(40, 0, 0)), red: f1.colourAt(node(-40, 0, 0)),
      simulated: f1.colourAt(node(0, 40, 0)), simulatedQuasar: f1.colourAt(node(0, -40, 0)),
      starA: f1.colourAt(node(0, 0, 40)), starB: f1.colourAt(node(0, 0, -40)), empty: f1.colourAt(node(25, 25, 25))
    };
    const settled = f1.plan.animating;
    const statsAll = layers.stats();
    // Real data only: simulated points are not drawn at all.
    fill.setRealOnly(true);
    const f2 = draw();
    const realOnly = { simulated: f2.colourAt(node(0, 40, 0)), galaxy: f2.colourAt(node(0, 0, 0)), fillDrawn: layers.stats().web_fill.drawn, want: f2.plan.want };
    fill.setRealOnly(false);
    // Over budget: every layer is granted the same share, and draws fewer points.
    const f3 = draw({ points: 3 });
    const tight = { pointScale: f3.plan.pointScale, drawn: Object.values(layers.stats()).reduce((n, s) => n + (s.state === 'ready' ? s.drawn : 0), 0) };
    // A layer draws nothing for a frame state it was not prepared for (rule 6 of the contract).
    const drawnBefore = layers.stats().web_real.drawn;
    web.light(camera.frameState(viewport), { kind: 'light', pxScale: 1, pointScale: 1 });
    const staleDrawn = layers.stats().web_real.drawn - drawnBefore;
    // The edge: from the first view the whole sphere glows; from the globe it is absent.
    camera.set(VIEWS.whole);
    const far = draw();
    const rim = new Uint8Array(4 * canvas.width);
    gl.readPixels(0, canvas.height >> 1, canvas.width, 1, gl.RGBA, gl.UNSIGNED_BYTE, rim);
    let lit = 0, warm = 0;
    for (let i = 0; i < rim.length; i += 4) { if (rim[i] > 40) lit++; if (rim[i] > rim[i + 2] + 20) warm++; }
    const edgeFar = { lit, warm, drawn: layers.stats().edge.drawn, labels: layers.labels(far.fs).map((l) => `${l.name}|${l.kind}|${l.status}`) };
    camera.set(VIEWS.earth);
    draw();
    const edgeNear = layers.stats().edge.drawn;
    // A layer that throws is switched off; the others keep drawing.
    const bad = layers.add({ id: 'bad', init() {}, prepare() { throw new Error('boom'); }, light() {}, dispose() {}, stats: () => ({ state: 'ready', resident: 0, drawn: 0, bytes: 0 }) });
    camera.set(VIEWS.whole);
    draw();
    const afterFault = { bad: layers.stats().bad.state, edge: layers.stats().edge.drawn, id: bad.id };
    const before = renderer.live();
    layers.dispose();
    const after = renderer.live();
    renderer.release();
    return { refused, noAttrs, fading, settled, seen, statsAll, realOnly, tight, staleDrawn, edgeFar, edgeNear, afterFault, before, after,
      lost: gl.isContextLost(), state: session.state().layers };
  });
  assert(/dup:.*already registered/.test(r.refused) && /shape:.*has no prepare\(\)/.test(r.refused), `the registry must refuse a duplicate id and a layer without the contract's methods: ${r.refused}`);
  assert(/no "abs_g" attribute/.test(r.noAttrs), `a file without the attributes its layer declares must be refused: ${r.noAttrs}`);
  assert(r.fading === true && r.settled === false, `arriving data must fade in, then let the loop sleep: ${r.fading}, ${r.settled}`);
  const s = r.seen;
  const sum = (c) => c[0] + c[1] + c[2];
  const hue = (c) => c.map((v) => v / sum(c));
  // Measured points: colour by type (#fadca8 warm, #ffb066 amber, #5fb4ff blue).
  assert(sum(s.galaxy) > 150 && s.galaxy[0] > 1.3 * s.galaxy[2], `a galaxy must be warm: ${s.galaxy}`);
  assert(s.quasar[2] > 1.8 * s.quasar[0], `a quasar must be blue: ${s.quasar}`);
  assert(s.red[0] > 2 * s.red[2] && hue(s.red)[1] < hue(s.galaxy)[1], `a red galaxy must be amber: ${s.red}`);
  // Simulated points: their own grey-violet (#9490b8) at 40% of the light, whatever kind they claim.
  for (const c of [s.simulated, s.simulatedQuasar]) {
    assert(sum(c) > 0.2 * sum(s.galaxy) && sum(c) < 0.6 * sum(s.galaxy), `a simulated point must be dimmer than a measured one: ${c} vs ${s.galaxy}`);
    assert(c[2] > c[0] && c[2] > c[1] && c[2] < 1.45 * c[0], `a simulated point must be grey-violet, not quasar blue: ${c}`);
  }
  assert(hue(s.simulated).every((v, k) => Math.abs(v - hue(s.simulatedQuasar)[k]) < 0.02), `a simulated point's kind must not change its look: ${s.simulated} vs ${s.simulatedQuasar}`);
  assert(Math.abs(sum(s.empty)) < 30, `empty space must be dark: ${s.empty}`);
  // Byte attributes arrive decoded with the file's scales. The test pattern
  // shows M = 20 with BP-RP 4.5 measured as white, and M = 0 with BP-RP
  // missing as (0.2, 0, 1).
  assert(sum(s.starA) > 150 && hue(s.starA).every((v) => Math.abs(v - 1 / 3) < 0.03), `attribute values decoded wrongly: ${s.starA}`);
  assert(Math.abs(s.starB[0] / s.starB[2] - 0.2) < 0.04 && Math.abs(s.starB[1]) < 0.03 * s.starB[2], `attribute scale or the missing bin decoded wrongly: ${s.starB}`);
  assert(r.statsAll.web_real.resident === 3 && r.statsAll.web_real.bytes === 24 && r.statsAll.web_real.drawn === 3,
    `the web holds 8 bytes a point and nothing else: ${JSON.stringify(r.statsAll.web_real)}`);
  assert(r.statsAll.stars.bytes === 2 * 8 + 2 * 2, `a star holds its lattice record and its declared bytes: ${JSON.stringify(r.statsAll.stars)}`);
  assert(r.state.web_fill.state === 'ready' && r.state.web_fill.simulated === true, `layer state: ${JSON.stringify(r.state)}`);
  assert(r.realOnly.fillDrawn === 0 && Math.abs(sum(r.realOnly.simulated)) < 30 && sum(r.realOnly.galaxy) > 150 && r.realOnly.want === 5,
    `"Real data only" must draw no simulated point and leave measured ones: ${JSON.stringify(r.realOnly)}`);
  assert(r.tight.pointScale < 1 && r.tight.drawn < 7 && r.tight.drawn > 0, `an over-budget frame must thin every layer: ${JSON.stringify(r.tight)}`);
  assert(r.staleDrawn === 0, `a layer must not draw for a frame it was not prepared for: ${r.staleDrawn} points`);
  assert(r.edgeFar.drawn === 2 && r.edgeFar.lit > 8 && r.edgeFar.warm > 8, `from outside, the edge must glow: ${JSON.stringify(r.edgeFar)}`);
  assert(r.edgeFar.labels.join(';') === 'Edge of the observable universe|edge|established;Afterglow of the Big Bang (CMB)|edge|established', `edge labels: ${r.edgeFar.labels}`);
  assert(r.edgeNear === 0, 'at the globe the edge must not be drawn at all');
  assert(r.afterFault.bad === 'failed' && r.afterFault.edge === 2, `a failing layer must be isolated: ${JSON.stringify(r.afterFault)}`);
  assert(r.before.buffers > 0 && r.after.buffers + r.after.vertexArrays + r.after.textures + r.after.programs === 0, `dispose must free every GPU object: ${JSON.stringify(r.after)}`);
  assert(r.lost, 'release must give the context back');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: only behind the development switch; it opens on the whole universe, dives to Earth and leaves cleanly', async () => {
  // Without the switch nothing changes: the old row, and not one byte of js/universe/ fetched.
  {
    const { ctx, page } = await newPage(browser, baseURL);
    const universeReqs = [];
    page.on('request', (q) => { if (/\/js\/universe\//.test(q.url())) universeReqs.push(q.url()); });
    assert(await rowState(page, 'Cosmic web 3-D') && !(await rowState(page, 'Map of the universe')), 'without the switch the dock must be unchanged');
    assert(await page.evaluate(() => localStorage.getItem('dsa-universe-dev')) === null, 'the switch must not be stored unasked');
    await page.reload();
    await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 });
    await page.waitForTimeout(1500);
    assert(universeReqs.length === 0, `the map's modules must not load at boot: ${universeReqs.join(', ')}`);
    await ctx.close();
  }
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1' });
  assert(await rowState(page, 'Map of the universe') && !(await rowState(page, 'Cosmic web 3-D')), 'with the switch the row opens the new map instead');
  assert(await page.evaluate(() => localStorage.getItem('dsa-universe-dev')) === 'true', 'the switch is remembered for this browser');
  await page.evaluate(() => {
    window.__universeEvents = [];
    document.addEventListener('universe:state', (e) => window.__universeEvents.push(`${e.detail.state}:${e.detail.reason}`));
  });
  const SKY = ['#cool-btn', '#skynow-btn', '#time-btn', '#search-input', '#spectrum-track', '#view-toggle', '#share-btn', '#zoom-in', '#coords-hud'];
  const inertIds = () => page.evaluate(() => [...document.querySelectorAll('[inert]')].map((n) => n.id || n.className).sort().join(','));
  const inertBefore = await inertIds();
  await page.click('#dock-collapse');
  await page.waitForTimeout(700);
  await flipRow(page, 'Map of the universe');
  await cosmosOn(page);
  await page.waitForTimeout(800);
  let d = await universeDebug(page);
  assert(d.state === 'on' && d.live && d.tier === 'desktop', `the map must be on: ${JSON.stringify(d)}`);
  assert((await rowState(page, 'Map of the universe')).checked, 'the switch is on');
  // Owner decision 5: the first view is the whole observable universe, pulled all the way back, Earth at the centre.
  assert(Math.abs(d.view.logD - 27.117) < 0.01 && d.view.focus.every((x) => x === 0), `first view: ${JSON.stringify(d.view)}`);
  const vp = page.viewportSize();
  assert(Math.abs(d.earth.x - vp.width / 2) < 1 && Math.abs(d.earth.y - vp.height / 2) < 1, `Earth must be at the centre: ${JSON.stringify(d.earth)}`);
  assert(d.layers.edge.drawn === 2, `the edge must be drawn: ${JSON.stringify(d.layers)}`);
  // The edge of the observable universe is on screen: a warm limb around the centre, dark space in the middle.
  const img = decodePng(await page.screenshot());
  const px = (x, y) => { const i = (Math.round(y) * img.w + Math.round(x)) * img.ch; return [img.data[i], img.data[i + 1], img.data[i + 2]]; };
  let limb = 0;
  for (let x = 0; x < vp.width / 2; x++) { const c = px(x, vp.height / 2); if (c[0] > 120 && c[0] > c[2] + 40) limb++; }
  assert(limb >= 2, 'the limb of the edge sphere must be visible in the first view');
  const mid = px(vp.width / 2 - 60, vp.height / 2);
  assert(mid[0] + mid[1] + mid[2] < 120, `inside the sphere the map is dark until data arrives: ${mid}`);
  // The mode's chrome, as v118's: legend up and named, Back to the sky focused and centred, sky controls gone.
  const legendText = await page.evaluate(() => document.getElementById('cosmos-legend').textContent);
  assert(/^Map of the universe/.test(legendText) && /north celestial pole/.test(legendText) && /to scale/.test(legendText), `legend: ${legendText}`);
  assert(!/DESI DR1|not to scale|parsec/i.test(legendText), 'the legend must not carry the old mode\'s text');
  assert(await page.evaluate(() => document.activeElement?.id === 'cosmos-exit'), 'Back to the sky must take focus on entry');
  const exit = await page.locator('#cosmos-exit').boundingBox();
  assert(exit.width > 90 && Math.abs(exit.x + exit.width / 2 - vp.width / 2) < 3, 'the exit button fits its label and is centred');
  const shown = []; for (const sel of SKY) if (await visible(page, sel)) shown.push(sel);
  assert(shown.length === 0, `sky-only controls visible in the map: ${shown.join(', ')}`);
  assert(await page.evaluate((sel) => sel.every((q) => document.querySelector(q)?.closest('[inert]')), SKY), 'hidden sky controls must be inert');
  assert(await page.evaluate(() => getComputedStyle(document.getElementById('aladin-lite-div')).visibility === 'hidden'), 'the sky is hidden under the map');
  assert(JSON.stringify(await page.evaluate(() => window.__universeEvents)) === '["on:request"]', 'entry must be announced once');
  // At rest the loop sleeps.
  const a = await universeDebug(page);
  await page.waitForTimeout(1200);
  const b = await universeDebug(page);
  assert(b.frames === a.frames && !b.looping, `the map kept drawing at rest: ${b.frames - a.frames} frames`);
  // Sky shortcuts must not act on the hidden sky; + and the arrows drive this camera.
  await page.evaluate(() => { let n = 0; document.getElementById('zoom-in').addEventListener('click', () => n++); window.__zoomClicks = () => n; });
  await page.keyboard.press('/');
  assert(await page.evaluate(() => document.activeElement?.id !== 'search-input'), '"/" must not focus the hidden search');
  await page.keyboard.press('+');
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(300);
  d = await universeDebug(page);
  assert(await page.evaluate(() => window.__zoomClicks()) === 0, '"+" must not zoom the hidden sky');
  assert(Math.abs(d.view.logD - (27.117 - Math.log10(1.5))) < 0.01 && Math.abs(d.view.yaw - (0.6 + 3 * Math.PI / 180)) < 1e-9, `keys must move the camera: ${JSON.stringify(d.view)}`);
  assert(d.frames > b.frames, 'a moved camera must be redrawn');
  assert(!(await visible(page, '#cosmos-legend')), 'exploring puts an unasked legend away');
  await page.click('#cosmos-info');
  assert(await visible(page, '#cosmos-legend') && await page.evaluate(() => document.getElementById('cosmos-info').getAttribute('aria-expanded')) === 'true', 'the legend control brings it back');
  await page.keyboard.press('ArrowUp');
  assert(await visible(page, '#cosmos-legend'), 'a legend the person asked for stays');
  await page.click('#cosmos-legend .legend-close');
  assert(!(await visible(page, '#cosmos-legend')), 'the ✕ closes it');
  // The dive to Earth: the contract's showView.
  await page.evaluate(async () => (await import('./js/universe/mode.js')).showView('earth'));
  await page.waitForTimeout(300);
  d = await universeDebug(page);
  assert(Math.abs(10 ** d.view.logD - 3e7) < 1 && d.earth.r > 80 && d.earth.r < 200, `the Earth view: ${JSON.stringify(d.view)}, globe radius ${d.earth.r} px`);
  assert(d.layers.edge.drawn === 0, 'at the globe the edge is not drawn');
  // Red-light mode covers the map, by the same rule as before.
  await page.evaluate(async () => (await import('./js/universe/mode.js')).showView('whole'));
  await page.click('#redlight-toggle');
  await page.waitForTimeout(400);
  assert(await page.evaluate(() => /sepia/.test(getComputedStyle(document.getElementById('cosmos-canvas')).filter)), 'red-light mode must filter the map');
  const redImg = decodePng(await page.screenshot());
  let blue = 0;
  for (let i = 0; i < redImg.w * redImg.h; i += 7) { const k = i * redImg.ch; if (redImg.data[k + 2] > 60 && redImg.data[k + 2] > redImg.data[k]) blue++; }
  assert(blue === 0, `${blue} sampled pixels are still blue in red-light mode`);
  await page.click('#redlight-toggle');
  // Escape leaves: the switch follows, the sky and its controls come back exactly.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  d = await universeDebug(page);
  assert(d.state === 'off' && d.canvas.width === 1 && d.canvas.height === 1 && d.releasePending, `leaving must shrink the canvas at once and schedule the release: ${JSON.stringify(d)}`);
  assert((await rowState(page, 'Map of the universe')).checked === false, 'the dock switch must follow the exit');
  assert(JSON.stringify(await page.evaluate(() => window.__universeEvents)) === '["on:request","off:user"]', 'leaving must be announced');
  assert(!(await page.evaluate(() => document.body.classList.contains('cosmos-on'))), 'the mode class must be gone');
  assert(await inertIds() === inertBefore, 'the map must leave inert exactly as it found it');
  await page.keyboard.press('/');
  assert(await page.evaluate(() => document.activeElement?.id === 'search-input'), '"/" must work again on the sky');
  // A later entry resumes where the person was; the contract's functions work from anywhere.
  await page.evaluate(async () => { const m = await import('./js/universe/mode.js'); await m.setUniverseMap(true); m.showView('earth'); });
  await page.waitForTimeout(300);
  await page.evaluate(async () => (await import('./js/universe/mode.js')).setUniverseMap(false));
  await page.evaluate(async () => (await import('./js/universe/mode.js')).setUniverseMap(true));
  await page.waitForTimeout(300);
  d = await universeDebug(page);
  assert(d.state === 'on' && Math.abs(10 ** d.view.logD - 3e7) < 1, `a return must resume the view: ${JSON.stringify(d.view)}`);
  assert((await rowState(page, 'Map of the universe')).checked, 'an entry made elsewhere must light the switch');
  // Time playback takes the view back: the map is evicted and says so.
  await page.evaluate(async () => (await import('./js/cameraowner.js')).acquireView('test-owner', () => {}));
  await page.waitForTimeout(300);
  assert((await universeDebug(page)).state === 'off', 'another owner of the view must evict the map');
  assert((await page.evaluate(() => window.__universeEvents)).at(-1) === 'off:evicted', 'eviction must be announced with its reason');
  await page.evaluate(async () => (await import('./js/cameraowner.js')).releaseView('test-owner'));
  // The switch can be turned off again.
  await page.goto(`${baseURL}/engine-test.html?universe=0`);
  await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  assert(await rowState(page, 'Cosmic web 3-D') && !(await rowState(page, 'Map of the universe')), '?universe=0 must restore the old row');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: three visits leak nothing; a lost context comes back one tier lower, and a second returns to the sky', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1' });
  // Count this mode's GPU objects and contexts alone: the sky engine is WebGL2 as well, so filter by canvas.
  await page.evaluate(async () => {
    const c = { buffers: 0, vertexArrays: 0, textures: 0, programs: 0, shaders: 0, contexts: 0, released: 0 };
    const P = WebGL2RenderingContext.prototype;
    const mine = (gl) => gl.canvas?.id === 'cosmos-canvas';
    const wrap = (name, key, d) => {
      const o = P[name];
      P[name] = function (...a) { const r = o.apply(this, a); if (mine(this) && (d ? a[0] : r)) c[key] += d || 1; return r; };
    };
    for (const [kind, key] of [['Buffer', 'buffers'], ['VertexArray', 'vertexArrays'], ['Texture', 'textures'], ['Program', 'programs'], ['Shader', 'shaders']]) {
      wrap(`create${kind}`, key); wrap(`delete${kind}`, key, -1);
    }
    const gc = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (t, ...a) {
      const had = this.__ctx;
      const r = gc.call(this, t, ...a);
      if (t === 'webgl2' && r && !had && this.id === 'cosmos-canvas') { c.contexts++; this.__ctx = true; }
      return r;
    };
    const probe = document.createElement('canvas').getContext('webgl2').getExtension('WEBGL_lose_context');
    const LP = Object.getPrototypeOf(probe), ol = LP.loseContext;
    LP.loseContext = function () { c.released++; return ol.call(this); };
    probe.loseContext();
    c.released = 0;
    window.__glCount = c;
    (await import('./js/universe/mode.js')).setReleaseGrace(400);
  });
  const view = () => page.evaluate(() => [...window.__aladin.getRaDec(), window.__aladin.getFov()[0]].map((v) => v.toFixed(6)).join(','));
  const view0 = await view();
  const canvases0 = await page.evaluate(() => document.querySelectorAll('canvas').length);
  for (let i = 0; i < 3; i++) {
    await flipRow(page, 'Map of the universe');
    await cosmosOn(page);
    await page.waitForTimeout(500);
    const d = await universeDebug(page);
    assert(d.live && d.gpu.buffers === 2 && d.gpu.programs === 1, `visit ${i + 1}: the map must be live: ${JSON.stringify(d.gpu)}`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    const shrunk = await universeDebug(page);
    assert(shrunk.canvas.width <= 1 && shrunk.canvas.height <= 1, `visit ${i + 1}: the canvas must shrink at once on exit`);
    await page.waitForTimeout(1000);   // past the (shortened) grace period
    const gone = await universeDebug(page);
    assert(!gone.live && !gone.canvas && !gone.releasePending, `visit ${i + 1}: the session must be released after the grace period`);
  }
  let c = await page.evaluate(() => ({ ...window.__glCount }));
  assert(c.contexts === 3 && c.released === 3, `contexts made/released: ${c.contexts}/${c.released}`);
  assert(c.buffers === 0 && c.vertexArrays === 0 && c.textures === 0 && c.programs === 0 && c.shaders === 0, `GPU objects leaked: ${JSON.stringify(c)}`);
  assert(await page.evaluate(() => !document.getElementById('cosmos-canvas')), 'no map canvas may remain');
  assert(await page.evaluate(() => document.querySelectorAll('canvas').length) === canvases0, 'canvas count must return to where it started');
  assert(await page.evaluate(() => getComputedStyle(document.getElementById('aladin-lite-div')).visibility === 'visible'), 'the sky must be visible again');
  assert(await view() === view0, 'the sky must come back at the same view');
  assert(!(await page.evaluate(() => window.__toasts.some((t) => /graphics context|lower detail/.test(t)))), 'a deliberate release is not a context loss');
  // Within the grace period a return is instant: the same session, nothing rebuilt.
  await page.evaluate(async () => (await import('./js/universe/mode.js')).setReleaseGrace(15000));
  await flipRow(page, 'Map of the universe');
  await cosmosOn(page);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await flipRow(page, 'Map of the universe');
  await cosmosOn(page);
  c = await page.evaluate(() => ({ ...window.__glCount }));
  assert(c.contexts === 4, `a quick return must reuse the live session, contexts ${c.contexts}`);
  // The browser takes the context away while the map is up: it comes back by itself, one tier lower.
  const lose = () => page.evaluate(() => document.getElementById('cosmos-canvas').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
  assert((await universeDebug(page)).tier === 'desktop', 'this viewport starts on the desktop tier');
  await lose();
  await page.waitForTimeout(800);
  let d = await universeDebug(page);
  assert(d.state === 'on' && d.live && d.tier === 'tablet' && d.contextsLost === 1, `a lost context must rebuild one tier lower: ${JSON.stringify(d)}`);
  assert(await page.evaluate(() => window.__toasts.some((t) => /Reloaded the map at lower detail/.test(t))), 'the rebuild must be explained');
  assert(d.layers.edge.drawn === 2 && d.canvas.width > 1, 'the rebuilt map must draw');
  assert((await rowState(page, 'Map of the universe')).checked, 'the switch stays on through a rebuild');
  // A second loss returns to the sky with an explanation, and leaves nothing behind.
  await lose();
  await page.waitForTimeout(800);
  d = await universeDebug(page);
  assert(d.state === 'off' && !d.live && !d.canvas && d.contextsLost === 2, `a second loss must leave the map: ${JSON.stringify(d)}`);
  assert(await page.evaluate(() => window.__toasts.some((t) => /lost its graphics context/.test(t))), 'the exit must be explained');
  assert((await rowState(page, 'Map of the universe')).checked === false, 'the switch must follow');
  assert(await page.evaluate(() => getComputedStyle(document.getElementById('aladin-lite-div')).visibility === 'visible'), 'the sky must be back');
  // And the map can be opened again afterwards.
  await flipRow(page, 'Map of the universe');
  await cosmosOn(page);
  assert((await universeDebug(page)).live, 'the map must reopen after a lost context');
  await page.keyboard.press('Escape');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('phone layout: dock rows never truncate their labels', async () => {
  // iPhone-class viewport: the dock narrows via the max-width media query,
  // and "Horizon & compass" once ellipsized there — the first thing a
  // design-minded eye catches. Deep sky is flipped on first so the widest
  // count (five digits with separators) is in play while measuring. The
  // tablet pass covers the wider-screen dock, which truncated the same
  // label at 820 px (its rows use a larger font than the phone's).
  for (const viewport of [{ width: 390, height: 844 }, { width: 820, height: 1180 }]) {
    const { ctx, page } = await newPage(browser, baseURL, { viewport });
    await page.click('#dock-collapse');
    await page.waitForTimeout(700);
    await flipRow(page, 'Deep sky');
    await page.waitForTimeout(3000);
    const bad = await page.evaluate(() => [...document.querySelectorAll('#layer-dock-list .toggle-text')]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => el.textContent));
    assert(bad.length === 0, `truncated dock labels at ${viewport.width} px: ${bad.join(', ')}`);
    // The dock as a whole must still fit the viewport.
    const dock = await page.locator('#layer-dock').boundingBox();
    assert(dock.x >= 0 && dock.x + dock.width <= viewport.width, `dock must fit the ${viewport.width} px viewport`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
    await ctx.close();
  }
});

// Press Tab n times; report where each stop landed.
async function tabWalk(page, n) {
  const stops = [];
  for (let i = 0; i < n; i++) {
    await page.keyboard.press('Tab');
    stops.push(await page.evaluate(() => {
      const a = document.activeElement;
      return {
        id: a.id || `${a.tagName}.${a.className}`,
        inDockList: !!a.closest?.('#layer-dock-list'),
        inEngine: !!a.closest?.('#aladin-lite-div') && a.id !== 'aladin-lite-div'
      };
    }));
  }
  return stops;
}

await scenario('collapsed dock: inert, no tab stops; opening restores them', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  // Collapsed is the default: the faded list must be gone for keyboards
  // and screen readers alike (inert), not merely invisible.
  assert(await page.evaluate(() => document.getElementById('layer-dock').classList.contains('collapsed')),
    'dock starts collapsed');
  assert(await page.evaluate(() => document.getElementById('layer-dock-list').inert === true),
    'a collapsed dock list must be inert');
  await page.evaluate(() => document.activeElement?.blur());
  const closed = await tabWalk(page, 25);
  assert(!closed.some((s) => s.inDockList),
    `Tab must never reach the collapsed dock's switches: ${closed.map((s) => s.id).join(' > ')}`);
  // Open it: inert lifts, and Tab from the chevron walks into the switches.
  await page.click('#dock-collapse');
  await page.waitForTimeout(600);
  assert(await page.evaluate(() => document.getElementById('layer-dock-list').inert === false),
    'an open dock list must not be inert');
  await page.focus('#dock-collapse');
  const open = await tabWalk(page, 3);
  assert(open.every((s) => s.inDockList),
    `Tab from the chevron must enter the open dock: ${open.map((s) => s.id).join(' > ')}`);
  // Folding it again (focus inside the list) restores inert and hands the
  // keyboard to the chevron rather than dropping it on <body>.
  await page.evaluate(() => document.getElementById('dock-collapse').click());
  await page.waitForTimeout(300);
  assert(await page.evaluate(() => document.getElementById('layer-dock-list').inert === true),
    'folding again must restore inert');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('red mode: no white, blue or green light left in the chrome', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { viewport: { width: 820, height: 1180 } });
  await page.click('#redlight-toggle');
  await page.click('#spectrum-collapse');
  await page.waitForTimeout(500);
  await page.click('#dock-collapse');
  await page.waitForTimeout(1500); // folds, row entrances and fades settle
  assert(await page.evaluate(() => document.body.classList.contains('redlight') &&
    !document.getElementById('layer-dock').classList.contains('collapsed') &&
    !document.getElementById('spectrum-rail').classList.contains('collapsed')), 'red mode with dock and rail open');
  // Both switch states must be on screen (the Animations switch is on).
  assert(await page.evaluate(() => {
    const boxes = [...document.querySelectorAll('#layer-dock-list input[role="switch"]')];
    return boxes.some((b) => b.checked) && boxes.some((b) => !b.checked);
  }), 'expected checked and unchecked switches in view');
  // Every reasonably lit pixel over the dock, the rail and both button bars
  // must be RED light: green and blue well below red. Anti-aliased edges of
  // red shapes on black stay red, so the tolerance is tiny.
  const report = [];
  for (const sel of ['#layer-dock', '#spectrum-rail', '#top-bar', '#bottom-bar']) {
    const box = await page.locator(sel).boundingBox();
    const img = decodePng(await page.screenshot({ clip: box }));
    let lit = 0, bad = 0, worst = null;
    for (let i = 0; i < img.w * img.h; i++) {
      const r = img.data[i * img.ch], g = img.data[i * img.ch + 1], b = img.data[i * img.ch + 2];
      if (Math.max(r, g, b) < 40) continue; // too dark to matter
      lit++;
      if (g > 0.5 * r + 10 || b > 0.5 * r + 10) {
        bad++;
        if (!worst || g + b > worst[1] + worst[2]) worst = [r, g, b];
      }
    }
    report.push(`${sel}: ${bad}/${lit} non-red${worst ? ` (worst rgb ${worst.join(',')})` : ''}`);
    assert(lit > 200, `${sel}: expected visible chrome to sample, got ${lit} lit pixels`);
    assert(bad <= lit * 0.002, `non-red light in red mode — ${report.join('; ')}`);
  }
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('engine logo: hidden and never a tab stop; Aladin Lite credited in About', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { viewport: { width: 390, height: 844 } });
  const logo = await page.evaluate(() => {
    const c = document.querySelector('#aladin-lite-div .aladin-logo-container');
    if (!c) return { missing: true };
    const r = c.getBoundingClientRect();
    return { display: getComputedStyle(c).display, w: r.width, h: r.height };
  });
  assert(logo.missing || (logo.display === 'none' && logo.w === 0 && logo.h === 0),
    `the engine logo must not render: ${JSON.stringify(logo)}`);
  await page.evaluate(() => document.activeElement?.blur());
  const stops = await tabWalk(page, 12);
  assert(!stops.some((s) => s.inEngine), `no engine link may take focus: ${stops.map((s) => s.id).join(' > ')}`);
  // The credit lives where credits belong.
  await page.click('#brand-btn');
  await page.waitForTimeout(400);
  assert(await page.evaluate(() => [...document.querySelectorAll('#about-content a')]
    .some((a) => /Aladin Lite/.test(a.textContent) && /aladin\.cds\.unistra\.fr/.test(a.href))),
  'the About panel must credit Aladin Lite with a link');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('location denied: plain words, never the raw browser error', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { geolocation: false });
  await page.click('#skynow-btn');
  await page.waitForTimeout(600);
  if (await page.evaluate(() => !document.getElementById('loc-card').hidden)) await page.click('#loc-accept');
  await page.waitForFunction(() => !!document.querySelector('.toast-error .toast-msg'), null, { timeout: 15000 });
  const msg = await page.evaluate(() => document.querySelector('.toast-error .toast-msg').textContent);
  assert(/Sky Now needs your location/.test(msg) && /tap Sky Now again/.test(msg),
    `a denial must say in plain words how to allow location: ${msg}`);
  assert(!/User denied|Geolocation/.test(msg), `the raw browser error must never show: ${msg}`);
  // The GeolocationPositionError code decides, not the message text: 1 is a
  // denial whatever the text says, 2 and 3 are not (the permission here IS
  // denied, so only the code can make the last one read as "not denied").
  const byCode = await page.evaluate(async () => {
    const { locationFailureMessage: m } = await import('./js/skynow.js');
    return { one: await m({ code: 1, message: '' }), two: await m({ code: 2, message: 'User denied Geolocation' }) };
  });
  assert(/needs your location/.test(byCode.one), `code 1 must read as denied: ${byCode.one}`);
  assert(/couldn’t find your location/.test(byCode.two), `code 2 must not read as denied: ${byCode.two}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('time chip: the year outside this year, a state not a play glyph; focus in and back', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  const year = new Date().getFullYear();
  await page.click('#time-btn');
  await page.waitForTimeout(300);
  assert(await page.evaluate(() => document.getElementById('time-panel').contains(document.activeElement)),
    'opening the time panel must move focus into it');
  const setDate = (v) => page.evaluate((val) => {
    const d = document.getElementById('time-date');
    d.value = val;
    d.dispatchEvent(new Event('change', { bubbles: true }));
  }, v);
  await setDate(`${year + 5}-06-01`);
  await page.waitForTimeout(300);
  let chip = await page.textContent('#time-chip');
  assert(chip.includes(String(year + 5)), `another year must show in the chip: "${chip}"`);
  assert(!chip.includes('▶'), `the chip must not wear a play glyph: "${chip}"`);
  await setDate(`${year}-${new Date().getMonth() < 6 ? '11' : '02'}-15`);
  await page.waitForTimeout(300);
  chip = await page.textContent('#time-chip');
  assert(!chip.includes(String(year)), `the current year stays implicit: "${chip}"`);
  // Running time-lapse is named as a state, not offered as a button.
  await page.click('#time-play');
  await page.waitForTimeout(400);
  chip = await page.textContent('#time-chip');
  assert(/Time-lapse/.test(chip) && !chip.includes('▶'), `a playing chip must describe the state: "${chip}"`);
  await page.click('#time-play');
  // Escape closes the panel and returns focus to the clock button.
  await page.focus('#time-date');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  assert(await page.evaluate(() => document.getElementById('time-panel').hidden), 'Escape closes the time panel');
  const back = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  assert(back === 'time-btn', `closing must return focus to the clock button, got ${back}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('skip link: lands on the sky, and the arrow keys pan it', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Tab');
  assert(await page.evaluate(() => document.activeElement?.classList.contains('skip-link')),
    'the first Tab stop is the skip link');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  assert(await page.evaluate(() => document.activeElement?.id === 'aladin-lite-div'),
    'the skip link must move focus onto the sky');
  const before = await page.evaluate(() => window.__aladin.getRaDec());
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(600);
  const after = await page.evaluate(() => window.__aladin.getRaDec());
  const moved = Math.hypot(((after[0] - before[0] + 540) % 360) - 180, after[1] - before[1]);
  assert(moved > 0.5, `the arrow keys must pan the sky (moved ${moved.toFixed(2)}°)`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('touch targets: toast ✕, legend ✕ and tour Skip answer across 44 × 44', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { guide: true, viewport: { width: 390, height: 844 } });
  await page.waitForSelector('#ui-guide .guide-skip', { timeout: 10000 });
  await page.click('#coords-hud'); // an info toast, with its ✕
  await page.waitForSelector('.toast .toast-close');
  // The 3-D legend only exists inside the cosmic-web mode; its ✕ is styled
  // by selector, so a stand-in with the same structure measures the CSS.
  await page.evaluate(() => {
    const lg = document.createElement('div');
    lg.id = 'cosmos-legend';
    lg.className = 'glass-panel';
    lg.style.cssText = 'display:block; top:60%; bottom:auto'; // clear of the tour card
    lg.innerHTML = '<strong>Stand-in</strong><p>legend</p><button class="legend-close" aria-label="Close"></button>';
    document.body.appendChild(lg);
  });
  await page.waitForTimeout(400); // entrance animations settle
  for (const sel of ['.toast .toast-close', '#cosmos-legend .legend-close', '#ui-guide .guide-skip']) {
    const hit = await page.evaluate((s) => {
      const el = document.querySelector(s);
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const misses = [];
      for (const [dx, dy] of [[-21, 0], [21, 0], [0, -21], [0, 21], [-21, -21], [21, 21], [-21, 21], [21, -21]]) {
        const at = document.elementFromPoint(cx + dx, cy + dy);
        if (!at || !(at === el || el.contains(at))) misses.push(`${dx},${dy}→${at ? at.id || at.className : 'none'}`);
      }
      return { size: `${Math.round(r.width)}×${Math.round(r.height)}`, misses };
    }, sel);
    assert(hit.misses.length === 0, `${sel} (${hit.size} visible) must answer taps across 44×44: ${hit.misses.join('; ')}`);
  }
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('sound effects: gestures tick, boot is silent, checkbox mutes', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  const sfx = () => page.evaluate(() => window.__sfx || 0);
  // Boot fires programmatic toggles — none of them may make a sound.
  assert((await sfx()) === 0, 'boot must be silent');
  // A REAL pointer gesture unlocks audio (synthetic .click() does not).
  await page.click('#dock-collapse');
  await page.waitForTimeout(120);
  await page.click('#dock-collapse');
  await page.waitForTimeout(120);
  // Two gesture toggles (the first click also unlocks the AudioContext).
  await flipRow(page, 'Coordinate grid');
  await page.waitForTimeout(150);
  await flipRow(page, 'Coordinate grid');
  await page.waitForTimeout(150);
  const afterTicks = await sfx();
  assert(afterTicks >= 1, `gesture toggles should tick (count ${afterTicks})`);
  // Mute via the Sound effects checkbox: later gestures stay silent.
  await flipRow(page, 'Sound effects');
  await page.waitForTimeout(150);
  const muted = await sfx();
  await flipRow(page, 'Constellations');
  await page.waitForTimeout(300);
  assert((await sfx()) === muted, 'no ticks while Sound effects is off');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// ============================== performance & integration follow-ups ===
const tileBand = (u) => (/\/Norder\d+\/(Dir\d+\/Npix\d+|Allsky)\./.test(u) ? bandOfUrl(u)?.name || '?' : null);
const pan = (page) => page.evaluate(() => { const [ra, dec] = window.__aladin.getRaDec(); window.__aladin.gotoRaDec(ra + 25, dec + 10); });
async function darkestWhile(page, ms) {
  let darkest = Infinity;
  const t0 = Date.now();
  while (Date.now() - t0 < ms) darkest = Math.min(darkest, (await skyBand(page)).luma);
  return darkest;
}

// A layer hidden under an opaque band — even at opacity 0 — still fetched
// and decoded every tile the view needed (one pan: 5 tiles of the hidden
// base plus 5 of the band on screen, on this fake sky). Once an all-sky band
// has painted it becomes the only layer; a partial band, or one with gaps
// (SPHEREx), keeps the all-sky base beneath it. Never fewer than one layer,
// never a dark frame, setBaseImageLayer never called.
await scenario('sky: a painted all-sky band becomes the only layer — one band\'s tiles per pan, never black', async () => {
  const tiles = [];
  const { ctx, page } = await newPage(browser, baseURL, { geolocation: false });
  ctx.on('request', (r) => { const b = tileBand(r.url()); if (b) tiles.push(b); });
  await page.evaluate(() => {
    const a = window.__aladin;
    window.__baseCalls = 0;
    const ob = a.setBaseImageLayer.bind(a);
    a.setBaseImageLayer = (...la) => { window.__baseCalls++; return ob(...la); };
    a.setFoV(20);
  });
  await page.waitForTimeout(1500);
  await openRail(page);
  const step = async (key, n, id) => {
    await pressRail(page, key, n);
    await waitForBand(page, id, 15000, `stepping to ${SV(id).name}: `);
    return darkestWhile(page, 6000);   // through the consolidation
  };
  let darkest = await step('ArrowUp', 2, DSS2);                   // 2MASS → Gaia → DSS2
  let layers = await engineLayers(page);
  assert(layers.length === 1 && SV(DSS2).urls.includes(layers[0][1]), `DSS2 should be the only layer once painted: ${JSON.stringify(layers)}`);
  tiles.length = 0;
  await pan(page);
  await page.waitForTimeout(3500);
  const by = tiles.reduce((m, b) => ({ ...m, [b]: (m[b] || 0) + 1 }), {});
  console.log(`      tiles for one pan with DSS2 on screen: ${JSON.stringify(by)}`);
  assert(by.DSS2 > 0 && Object.keys(by).length === 1, `one pan must fetch only the band on screen: ${JSON.stringify(by)}`);
  await waitForBand(page, DSS2, 5000, 'after the pan: ');
  darkest = Math.min(darkest, await step('End', 1, 'P/allWISE/color'));
  layers = await engineLayers(page);
  assert(layers.length === 1 && SV('P/allWISE/color').urls.includes(layers[0][1]), `AllWISE should now be the only layer: ${JSON.stringify(layers)}`);
  // A partial band keeps an all-sky base under it.
  darkest = Math.min(darkest, await step('Home', 1, 'P/SDSS9/color'));
  layers = await engineLayers(page);
  assert(layers.length === 2 && SV('P/allWISE/color').urls.includes(layers[0][1]) && SV('P/SDSS9/color').urls.includes(layers[1][1]),
    `SDSS9 must ride above an all-sky base: ${JSON.stringify(layers)}`);
  // SPHEREx (gaps) keeps one too.
  const sph = SURVEYS.findIndex((s) => s.id === 'P/SPHEREx/color');
  darkest = Math.min(darkest, await step('ArrowDown', sph, 'P/SPHEREx/color'));
  layers = await engineLayers(page);
  assert(layers.length === 2 && SV('P/SPHEREx/color').urls.includes(layers[1][1]), `SPHEREx must keep a base under it: ${JSON.stringify(layers)}`);
  const st = await railState(page);
  assert(darkest > 30, `the disc went dark (luma ${darkest.toFixed(0)})`);
  assert(st.layersMin >= 1, `the engine dropped to ${st.layersMin} image layers: ${st.layersZero}`);
  assert((await page.evaluate(() => window.__baseCalls)) === 0, 'setBaseImageLayer must never be called');
  assert(!st.toasts.some((t) => NOT_LOADING_RE.test(t) || OUTAGE_RE.test(t)), `no failure toast: ${st.toasts.join(' | ')}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// After consolidation the watchdog still guards the sky: the band that is
// now the base can be rescued like any base.
await scenario('watchdog: after the user\'s band became the base, a sky with no layer is rescued', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { geolocation: false, patienceMs: 2000 });
  await openRail(page);
  await pressRail(page, 'ArrowUp', 2);
  await waitForBand(page, DSS2, 15000, 'DSS2: ');
  await page.waitForFunction(() => window.__aladin.getStackLayers().length === 1, null, { timeout: 15000 })
    .catch(() => { throw new Error('DSS2 never became the only layer'); });
  // Something outside the rail removes the last layer: black. The watchdog
  // must notice and put a sky back.
  await page.evaluate(() => { const a = window.__aladin; a.removeImageLayer(a.getStackLayers()[0]); });
  await page.waitForFunction(() => window.__aladin.getStackLayers().length >= 1, null, { timeout: 30000 })
    .catch(() => { throw new Error('a sky with no image layer was never rescued'); });
  const got = await skyBand(page);
  await page.waitForTimeout(3000);
  const after = await skyBand(page);
  assert(after.luma > 30, `still dark after the rescue (${got.name} → ${after.name})`);
  await ctx.close();
});

// The boot cover lifted 0.7 s after the engine's first descriptor event —
// success or failure — so it could come off seconds before any sky had
// painted. It now waits for the first real tile (the sky ceiling is
// lengthened here so the tile signal alone is watched).
await scenario('boot cover: stays up while tiles are delayed, lifts once the first tile lands', async () => {
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false, settle: 0,
    sky: ({ url }) => (/\/Norder\d+\//.test(url) ? { after: 4500, then: 'live' } : 'live'),
    beforeGoto: (c) => c.addInitScript(() => {
      window.__dsaBootCeilingMs = 30000;
      // Gone means seen, then removed: <body> now opens with a script
      // (js/nightboot.js) before the cover's markup is parsed.
      let seen = false;
      new MutationObserver(() => {
        const cover = document.getElementById('boot-screen');
        if (cover) seen = true;
        else if (seen && !window.__coverGoneAt) window.__coverGoneAt = performance.now();
      }).observe(document, { childList: true, subtree: true });
    })
  });
  await page.waitForFunction(() => !!window.__coverGoneAt, null, { timeout: 40000 })
    .catch(() => { throw new Error('the boot cover never lifted'); });
  const t = await page.evaluate(() => {
    const es = performance.getEntriesByType('resource');
    const props = es.filter((e) => /\/properties$/.test(e.name)).map((e) => e.responseEnd);
    const tiles = es.filter((e) => /\/Norder\d+\/(Dir\d+\/Npix\d+|Allsky)\./.test(e.name)).map((e) => e.responseEnd);
    return { gone: window.__coverGoneAt, firstTile: Math.min(...tiles), firstProps: Math.min(...props), signal: window.__bootFirstTile };
  });
  console.log(`      descriptor ${t.firstProps.toFixed(0)} ms, first tile ${t.firstTile.toFixed(0)} ms, cover gone ${t.gone.toFixed(0)} ms`);
  assert(t.gone > t.firstTile, `the cover lifted ${(t.firstTile - t.gone).toFixed(0)} ms BEFORE the first tile`);
  assert(t.gone - t.firstProps > 2500, `the cover lifted only ${(t.gone - t.firstProps).toFixed(0)} ms after the descriptor: the old signal`);
  assert(t.gone - t.firstTile < 2500, `the cover lingered ${(t.gone - t.firstTile).toFixed(0)} ms after the first tile`);
  await waitForBand(page, TWOMASS, 10000, 'after the cover lifted: ');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// Night vision must be on before the boot bar paints, not when ui.js runs.
await scenario('boot cover: night-vision red mode is on before the boot bar starts (storage errors guarded)', async () => {
  const ctx = await browser.newContext({ viewport: { width: 600, height: 700 }, serviceWorkers: 'block' });
  await routeSky(ctx);
  await ctx.addInitScript(() => {
    try { localStorage.setItem('dsa-redlight', '1'); localStorage.setItem('dsa-uiguide', 'true'); } catch (e) { /* private */ }
    // The moment the boot bar starts (it defines window.__boot, then its
    // first frame paints the bar): is the class already on?
    let boot;
    Object.defineProperty(window, '__boot', {
      configurable: true,
      get() { return boot; },
      set(v) { boot = v; window.__redAtBoot = document.body.classList.contains('redlight'); }
    });
    // …and earlier still, the moment the cover's markup exists: the class
    // must be on before the cover can paint (js/nightboot.js runs ahead of
    // the markup; the cover precedes js/bootbar.js, so while that script
    // downloads the browser may paint the cover).
    new MutationObserver((recs, obs) => {
      if (!document.getElementById('boot-screen')) return;
      window.__redAtCover = document.body.classList.contains('redlight');
      const s = document.querySelector('script[src="js/nightboot.js"]');
      window.__nightFirst = !!s && !!(s.compareDocumentPosition(document.getElementById('boot-screen')) & Node.DOCUMENT_POSITION_FOLLOWING);
      obs.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  const page = await ctx.newPage();
  await page.goto(`${baseURL}/engine-test.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__redAtBoot !== undefined, null, { timeout: 10000 });
  // …long before any module has run (ui.js is what applied it until now).
  const r = await page.evaluate(() => ({ atBoot: window.__redAtBoot, bar: getComputedStyle(document.getElementById('boot-fill')).width }));
  assert(r.atBoot === true, 'body must carry the redlight class before the boot bar starts');
  assert(await page.evaluate(() => window.__redAtCover) === true,
    'body must carry the redlight class when the boot cover\'s markup is inserted, before it can paint');
  // (A mutation callback runs a little after the insertion, so pin the
  // order itself too: the script that applies the class precedes the cover.)
  assert(await page.evaluate(() => window.__nightFirst) === true, 'js/nightboot.js must load ahead of the boot cover\'s markup');
  // The preference read must survive storage being unavailable.
  const ctx2 = await browser.newContext({ viewport: { width: 600, height: 700 }, serviceWorkers: 'block' });
  await routeSky(ctx2);
  await ctx2.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } });
  });
  const p2 = await ctx2.newPage();
  const errs = [];
  p2.on('pageerror', (e) => errs.push(e.message));
  await p2.goto(`${baseURL}/engine-test.html`, { waitUntil: 'domcontentloaded' });
  await p2.waitForTimeout(500);
  assert(await p2.evaluate(() => typeof window.__boot?.done === 'function'), 'the boot bar must still start without storage');
  assert(!errs.some((m) => /bootbar|localStorage|denied/i.test(m)), `storage errors escaped: ${errs.join('; ')}`);
  await ctx.close();
  await ctx2.close();
});

// The rail's accessibility: the hidden slider is inert while collapsed; its
// value grows upward like the thumb; the value text names the band; a tap
// is announced once; the collapsed pill names the band, to sight and to
// assistive technology.
await scenario('rail: accessible — inert when folded, value up is up, band named and announced, pill says the band', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { geolocation: false });
  let a = await page.evaluate(() => {
    const t = document.getElementById('spectrum-track');
    return { inert: t.inert, pill: document.getElementById('spectrum-pill-name')?.textContent,
      label: document.getElementById('spectrum-collapse').getAttribute('aria-label') };
  });
  assert(a.inert === true, 'the collapsed rail\'s slider must be inert');
  assert(a.pill === '2MASS', `the collapsed pill should name 2MASS, says "${a.pill}"`);
  assert(/currently 2MASS/.test(a.label), `the expand button should name the band: "${a.label}"`);
  // Tab order: the folded slider is skipped.
  const snap = await page.accessibility?.snapshot?.({ interestingOnly: true }).catch(() => null);
  if (snap) assert(!JSON.stringify(snap).includes('Choose a sky survey'), 'the folded slider is still in the accessibility tree');
  await openRail(page);
  a = await page.evaluate(() => {
    const t = document.getElementById('spectrum-track');
    return { inert: t.inert, now: +t.getAttribute('aria-valuenow'), min: +t.getAttribute('aria-valuemin'), max: +t.getAttribute('aria-valuemax'), text: t.getAttribute('aria-valuetext') };
  });
  assert(a.inert === false, 'the open rail\'s slider must not be inert');
  assert(a.min === 1 && a.max === SURVEYS.length, `range should be 1..${SURVEYS.length}: ${a.min}..${a.max}`);
  assert(/^2MASS: Near-infrared/.test(a.text), `value text should name the band: "${a.text}"`);
  await pressRail(page, 'ArrowUp');
  await page.waitForFunction(() => /^Gaia:/.test(document.getElementById('spectrum-track').getAttribute('aria-valuetext')), null, { timeout: 5000 });
  const up = await page.evaluate(() => +document.getElementById('spectrum-track').getAttribute('aria-valuenow'));
  assert(up === a.now + 1, `Arrow Up (a screen reader's increment) must increase the value: ${a.now} → ${up}`);
  const gaiaText = await page.evaluate(() => document.getElementById('spectrum-track').getAttribute('aria-valuetext'));
  assert(/^Gaia: Visible light/.test(gaiaText), `"Optical" reads as visible light, like the rail's end label: "${gaiaText}"`);
  // A tap is announced politely, once, after it settles.
  await page.evaluate(() => document.activeElement?.blur());
  const track = await page.locator('#spectrum-track').boundingBox();
  await page.mouse.click(track.x + track.width / 2, track.y + track.height - 14);   // the bottom stop
  await page.waitForTimeout(1500);
  const live = await page.evaluate(() => {
    const el = document.getElementById('spectrum-live');
    return { text: el?.textContent, polite: el?.getAttribute('aria-live') };
  });
  const last = SURVEYS[SURVEYS.length - 1].name;
  assert(live.polite === 'polite' && live.text === `Sky imagery: ${last}`, `a tap must be announced: ${JSON.stringify(live)}`);
  // Folding again: inert, and the pill follows the band.
  await page.click('#spectrum-collapse');
  await page.waitForTimeout(500);
  a = await page.evaluate(() => ({ inert: document.getElementById('spectrum-track').inert,
    pill: document.getElementById('spectrum-pill-name').textContent,
    label: document.getElementById('spectrum-collapse').getAttribute('aria-label'),
    pillBox: document.getElementById('spectrum-pill-name').getBoundingClientRect().toJSON(),
    rail: document.getElementById('spectrum-rail').getBoundingClientRect().toJSON() }));
  assert(a.inert === true && a.pill === last && a.label.includes(`currently ${last}`), `folded again: ${JSON.stringify(a)}`);
  assert(a.pillBox.width > 0 && a.pillBox.bottom <= a.rail.bottom && a.pillBox.right <= a.rail.right,
    `the pill's name must fit inside the pill: ${JSON.stringify(a)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// A heavy band takes a while: the chip stays up and says so, calmly, until
// the band has arrived; then it goes as usual.
await scenario('rail: a slow band shows a calm loading state until it arrives', async () => {
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false, patienceMs: 15000,
    sky: ({ sv, url }) => (sv.id === 'P/Gaia/color' && /\/Norder\d+\//.test(url) ? { after: 6000, then: 'live' } : 'live')
  });
  await openRail(page);
  await pressRail(page, 'ArrowUp');   // 2MASS → Gaia
  await page.waitForTimeout(3500);    // past the chip's usual 2 s
  let c = await page.evaluate(() => {
    const chip = document.getElementById('spectrum-chip');
    return { visible: chip.classList.contains('visible'), loading: chip.classList.contains('loading'), band: document.getElementById('spectrum-band').textContent };
  });
  assert(c.visible && c.loading && /Loading Gaia/.test(c.band), `while Gaia loads the chip must say so: ${JSON.stringify(c)}`);
  await waitForBand(page, TWOMASS, 1000, 'meanwhile the previous band stays: ');
  await waitForBand(page, 'P/Gaia/color', 15000, 'Gaia arrives: ');
  await page.waitForTimeout(3000);
  c = await page.evaluate(() => {
    const chip = document.getElementById('spectrum-chip');
    return { visible: chip.classList.contains('visible'), loading: chip.classList.contains('loading'), band: document.getElementById('spectrum-band').textContent };
  });
  assert(!c.loading && !c.visible && c.band === SV('P/Gaia/color').band, `once arrived the chip settles and goes: ${JSON.stringify(c)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// Given several tile formats the engine picks PNG over JPEG; for an all-sky
// band with no transparency to keep, the rail asks for the lighter JPEG.
await scenario('rail: an all-sky band offering JPEG and PNG is loaded as JPEG; a partial band keeps PNG', async () => {
  SKY_FORMATS['P/Gaia/color'] = 'png jpeg';
  SKY_FORMATS['P/SDSS9/color'] = 'png jpeg';
  try {
    const asked = [];
    const { ctx, page } = await newPage(browser, baseURL, { geolocation: false });
    ctx.on('request', (r) => { const u = r.url(); if (tileBand(u)) asked.push(`${bandOfUrl(u).name} ${u.split('.').pop()}`); });
    await openRail(page);
    await pressRail(page, 'ArrowUp');
    await waitForBand(page, 'P/Gaia/color', 15000, 'Gaia: ');
    await pressRail(page, 'Home');
    await waitForBand(page, 'P/SDSS9/color', 15000, 'SDSS9: ');
    const gaia = asked.filter((x) => x.startsWith('Gaia '));
    const sdss = asked.filter((x) => x.startsWith('SDSS9 '));
    assert(gaia.length && gaia.every((x) => x.endsWith('jpg')), `Gaia should be fetched as JPEG: ${gaia.join(', ')}`);
    assert(sdss.length && sdss.every((x) => x.endsWith('png')), `SDSS9 (partial) keeps PNG: ${sdss.join(', ')}`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
    await ctx.close();
  } finally {
    delete SKY_FORMATS['P/Gaia/color'];
    delete SKY_FORMATS['P/SDSS9/color'];
  }
});

// A tap on a catalogue source with a precise position asks SIMBAD within a
// few arcseconds, credits the mirror that answered, and when nothing is
// there shows the source's own record instead of an error.
await scenario('tap: a Gaia source is matched within arcseconds, or shown as itself', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await watchToasts(page);
  const radii = [];
  let empty = true;
  await page.route((u) => SIMBAD_HOSTS.test(u.hostname), (route) => {
    const u = new URL(route.request().url());
    const q = u.searchParams.get('query') || '';
    const m = /CIRCLE\('ICRS', [\d.-]+, [\d.-]+, ([\d.e-]+)\)/.exec(q);
    if (m) radii.push(Number(m[1]));
    const body = /allfluxes/.test(q) ? tapJson(['V'], [[11.2]])
      : tapJson(['oid', 'main_id', 'otype', 'ra', 'dec', 'plx_value', 'sp_type', 'dist'],
        empty ? [] : [[42, 'HD 3765', '*', 10.2, 40.1, 50, 'K2V', 0.0001]]);
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body });
  });
  const tapGaia = (src) => page.evaluate((s) => window.__aladin.callbacksByEventName.objectClicked({
    ra: 10.6847, dec: 41.2691, catalog: { name: 'Gaia DR3' },
    data: { Source: s, RA_ICRS: 10.6847, DE_ICRS: 41.2691, Gmag: 17.346, BPmag: 18.1, RPmag: 16.6, Plx: 0.2, e_Plx: 0.3 }
  }), src);
  await tapGaia('387221123456789');
  await waitFor(page, () => /Gaia DR3 387221123456789/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 10000, 'the source\'s own record');
  let panel = await page.evaluate(() => document.getElementById('detail-content').textContent);
  assert(/17\.35 \(Gaia G\)/.test(panel), `the panel must show the source's own magnitude: ${panel.slice(0, 200)}`);
  assert(/no SIMBAD object within 5″/.test(panel), 'the panel must say why it shows the catalogue record');
  assert(!/Distance/.test(panel), 'a parallax with a 150 % error must not be turned into a distance');
  assert(radii.length && radii.every((r) => r <= 6 / 3600 && r > 0), `a catalogue source must be matched within arcseconds: ${radii.join(', ')}`);
  assert(!(await toasts(page)).some((t) => /error/.test(t.kind)), 'no error toast when SIMBAD simply has nothing there');
  // A match: SIMBAD's record, credited to the mirror that answered.
  empty = false;
  radii.length = 0;
  await tapGaia('387221999999999');
  await waitFor(page, () => /HD 3765/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 10000, 'the SIMBAD match');
  panel = await page.evaluate(() => document.getElementById('detail-content').textContent);
  assert(/Source: SIMBAD .*via SIMBAD TAP cone search/.test(panel) && /Harvard|CfA|CDS/.test(panel), `credit must name the mirror: ${panel.slice(-200)}`);
  // A bare tap (no catalogue position) keeps the wider radius.
  radii.length = 0;
  await tapRawObject(page, 10.6847, 41.2691);
  await page.waitForTimeout(1500);
  assert(radii[0] === 0.02, `a bare tap keeps the 72" radius, got ${radii.join(', ')}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// The ISS module and its 16-file satellite library are not loaded at boot
// (Solar System starts off); switching the layer on loads them.
await scenario('lazy ISS: the satellite library loads only when Solar System is switched on', async () => {
  const { ctx, page } = await newPage(browser, baseURL);   // geolocation granted: the observer is known
  const loaded = () => page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /\/js\/(iss\.js|vendor\/satellite\/)/.test(n)).length);
  await page.waitForTimeout(1500);
  assert((await loaded()) === 0, 'iss.js / the satellite library must not load at boot');
  // The horizon layer (on by default) has the observer; switch Solar System on.
  await flipRow(page, 'Solar System');
  await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => /\/js\/iss\.js/.test(e.name)), null, { timeout: 10000 })
    .catch(() => { throw new Error('switching Solar System on never loaded js/iss.js'); });
  await page.waitForTimeout(1500);
  assert((await loaded()) >= 10, 'the satellite library should have loaded with iss.js');
  await page.waitForFunction(() => {
    const li = [...document.querySelectorAll('#layer-dock-list li')].find((el) => el.querySelector('.toggle-text')?.textContent === 'Solar System');
    return li?.querySelector('.toggle-count')?.textContent === '12';
  }, null, { timeout: 10000 }).catch(() => { throw new Error('the ISS never joined the Solar System count'); });
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// Sound effects off: no AudioContext at all. On: created on the first
// gesture, suspended two seconds after the last sound, resumed by the next.
await scenario('sound: no audio context while muted; the context sleeps when idle and wakes for a sound', async () => {
  const spyAudio = (c) => c.addInitScript(() => {
    const O = window.AudioContext;
    window.__acs = [];
    window.AudioContext = class extends O { constructor(...a) { super(...a); window.__acs.push(this); } };
  });
  // Muted (saved off) — taps make no context.
  let { ctx, page } = await newPage(browser, baseURL, {
    beforeGoto: async (c) => {
      await spyAudio(c);
      await c.addInitScript(() => { try { localStorage.setItem('dsa-layers', JSON.stringify({ 'Sound effects': false })); } catch (e) { /* private */ } });
    }
  });
  const muted = await rowState(page, 'Sound effects');
  assert(muted.checked === false, `premise: the saved preference mutes sound (${JSON.stringify(muted)})`);
  await page.click('#dock-collapse');
  await page.waitForTimeout(200);
  await page.click('#dock-collapse');
  await flipRow(page, 'Coordinate grid');
  await page.waitForTimeout(300);
  assert((await page.evaluate(() => window.__acs.length)) === 0, 'no AudioContext may exist while sound effects are off');
  await ctx.close();
  // On: a tick, then sleep, then wake.
  ({ ctx, page } = await newPage(browser, baseURL, { beforeGoto: spyAudio }));
  await page.click('#dock-collapse');
  await page.waitForTimeout(120);
  await flipRow(page, 'Coordinate grid');
  await page.waitForTimeout(300);
  let s = await page.evaluate(() => ({ n: window.__acs.length, state: window.__acs[0]?.state, sfx: window.__sfx || 0 }));
  assert(s.n === 1 && s.state === 'running' && s.sfx >= 1, `a gesture with sound on makes one running context: ${JSON.stringify(s)}`);
  await page.waitForTimeout(3000);
  s = await page.evaluate(() => ({ n: window.__acs.length, state: window.__acs[0]?.state }));
  assert(s.state === 'suspended', `the context must sleep two seconds after the last sound: ${JSON.stringify(s)}`);
  await flipRow(page, 'Coordinate grid');
  await page.waitForTimeout(300);
  s = await page.evaluate(() => ({ n: window.__acs.length, state: window.__acs[0]?.state }));
  assert(s.n === 1 && s.state === 'running', `the next sound wakes the same context: ${JSON.stringify(s)}`);
  // Muting suspends it at once.
  await flipRow(page, 'Sound effects');
  await page.waitForTimeout(300);
  s = await page.evaluate(() => window.__acs[0]?.state);
  assert(s === 'suspended', `muting must let the audio hardware sleep: ${s}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// ---- the service worker (opted in: every other scenario blocks it) ----
const SW_SRC = await readFile(path.join(ROOT, 'sw.js'), 'utf8');
const SW_VERSION = /const VERSION = '([^']+)'/.exec(SW_SRC)[1];
const swCaches = (page) => page.evaluate(async () => {
  const out = {};
  for (const k of await caches.keys()) out[k] = (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname + new URL(r.url).search);
  return out;
});
async function swSession() {
  resetServer();
  const { ctx, page } = await newPage(browser, baseURL, {
    sw: true, geolocation: false, settle: 0,
    beforeGoto: (c) => c.addInitScript(() => {
      try { sessionStorage.setItem('loads', String(Number(sessionStorage.getItem('loads') || 0) + 1)); } catch (e) { /* private */ }
    })
  });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 60000 })
    .catch(() => { throw new Error('the service worker never took control on 127.0.0.1'); });
  // A load under the worker's control, so data goes through it too.
  await page.reload();
  await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 });
  await page.waitForTimeout(2500);
  return { ctx, page };
}
const loads = (page) => page.evaluate(() => Number(sessionStorage.getItem('loads') || 0));

await scenario('service worker: offline start, and a slow network falls back to the cached page in seconds', async () => {
  const { ctx, page } = await swSession();
  try {
    // Offline: the installed app still starts, and the sky (routed) paints.
    SRV.down = true;
    await page.reload();
    await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 })
      .catch(() => { throw new Error('offline start failed: the engine never came up from the cache'); });
    await waitForBand(page, TWOMASS, 20000, 'offline start: ');
    SRV.down = false;
    // A weak signal: the page answers after 9 s. The cached page shows
    // after the 2.5 s race; the late answer still refreshes the cache.
    const marker = '<meta name="dsa-test-fresh" content="yes" />';
    SRV.body['/engine-test.html'] = (await readFile(path.join(CACHE, 'engine-test.html'), 'utf8')).replace('</head>', `${marker}\n</head>`);
    SRV.delay['/engine-test.html'] = 9000;
    const t0 = Date.now();
    await page.reload({ waitUntil: 'domcontentloaded' });
    const took = Date.now() - t0;
    const fresh = await page.evaluate(() => !!document.querySelector('meta[name="dsa-test-fresh"]'));
    assert(took < 6000, `the page took ${took} ms: the navigation must fall back to the cache after ~2.5 s`);
    assert(!fresh, 'the slow answer cannot have been shown that fast');
    console.log(`      slow network: page shown after ${took} ms`);
    await page.waitForTimeout(9000);
    const cached = await page.evaluate(async (v) => (await (await (await caches.open(v)).match('./'))?.text()) || '', SW_VERSION);
    assert(cached.includes('dsa-test-fresh'), 'the late network answer must refresh the cached page');
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally { resetServer(); await ctx.close(); }
});

await scenario('service worker: data outlives a deploy, the 10 MB map is checked at most daily, one reload per version', async () => {
  const { ctx, page } = await swSession();
  try {
    const fetchBin = () => page.evaluate(async () => {
      const r = await fetch('data/desi_web.bin');
      const b = new Uint8Array(await r.arrayBuffer());
      return { status: r.status, size: b.length, head: String.fromCharCode(...b.slice(0, 7)) };
    });
    const hits = () => SRV.hits['/data/desi_web.bin'] || 0;
    const first = await fetchBin();
    assert(first.status === 200 && first.size > 1e6, `premise: the galaxy map loads (${JSON.stringify(first)})`);
    await page.waitForTimeout(500);
    const h1 = hits();
    await fetchBin();
    await fetchBin();
    await page.waitForTimeout(800);
    assert(hits() === h1, `a recent copy must not be fetched again (${hits() - h1} more requests)`);
    // A day later: one conditional request; an unchanged file costs a 304.
    const age = () => page.evaluate(async () => (await caches.open('dsa-data')).put('/data/desi_web.bin?dsa-checked', new Response('0')));
    await age();
    const kept = await fetchBin();
    await page.waitForTimeout(1500);
    assert(hits() === h1 + 1 && kept.size === first.size, `a day-old copy is revalidated once and kept: ${hits() - h1} requests`);
    await fetchBin();
    await page.waitForTimeout(500);
    assert(hits() === h1 + 1, 'after a 304 the copy counts as fresh again');
    // A genuinely changed file reaches the user on the next use.
    SRV.body['/data/desi_web.bin'] = 'CHANGED-map';
    await age();
    await fetchBin();
    await page.waitForTimeout(1500);
    const changed = await fetchBin();
    assert(changed.head === 'CHANGED', `a changed data file must reach the user: ${JSON.stringify(changed)}`);
    delete SRV.body['/data/desi_web.bin'];

    // A deploy: a new VERSION. Exactly one reload, the old shell cache gone,
    // the runtime data untouched.
    const before = await swCaches(page);
    assert((before['dsa-data'] || []).includes('/data/tours.json'), `small data should be in the data cache: ${JSON.stringify(Object.keys(before))}`);
    const deploy = async (v) => {
      const n = await loads(page);
      SRV.body['/sw.js'] = SW_SRC.replace(`'${SW_VERSION}'`, `'${v}'`);
      await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update())).catch(() => { /* the reload can cut it short */ });
      await page.waitForFunction((x) => Number(sessionStorage.getItem('loads') || 0) > x, n, { timeout: 60000 })
        .catch(() => { throw new Error(`the ${v} update never reloaded the page`); });
      await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 });
      await page.waitForTimeout(6000);   // a loop would show here
      return (await loads(page)) - n;
    };
    const r1 = await deploy('dsa-shell-vTEST1');
    assert(r1 === 1, `the update must reload exactly once, reloaded ${r1} times`);
    const after = await swCaches(page);
    assert(after['dsa-shell-vTEST1'] && !after[SW_VERSION], `the old shell cache must go: ${JSON.stringify(Object.keys(after))}`);
    for (const f of ['/data/tours.json', '/data/desi_web.bin']) {
      assert((after['dsa-data'] || []).includes(f), `${f} must survive the version bump: ${JSON.stringify(after['dsa-data'])}`);
    }
    const h2 = hits();
    await fetchBin();
    await page.waitForTimeout(500);
    assert(hits() === h2, 'after a deploy the 10 MB map must come from the cache, not the network');
    // A second deploy in the same tab session reloads once more.
    const r2 = await deploy('dsa-shell-vTEST2');
    assert(r2 === 1, `a second deploy in the same session must reload exactly once too, reloaded ${r2} times`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally { resetServer(); await ctx.close(); }
});

// ---------------------------------------------------------------- done ---
await browser.close();
server.close();
await rm(path.join(CACHE, 'engine-test.html'), { force: true });

console.log(`\n${passed} passed, ${failures.length} failed${skipped ? `, ${skipped} skipped` : ''}${failures.length ? ` — ${failures.join('; ')}` : ''}`);
if (failures.length) process.exitCode = 1;
