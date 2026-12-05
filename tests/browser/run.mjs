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
//   queries — pathname -> the query string of every request seen
//   status — pathname -> answer with this error status instead
//   redirect — pathname -> answer 302 to this path (a captive portal)
//   stale  — pathname -> body served to requests WITHOUT a query string:
//            a CDN edge still holding the previous deploy's copy
// Every response carries an ETag, and a matching If-None-Match gets a 304,
// the way GitHub Pages answers.
//   universeFixture — serve /universe/ from the fixture build (tests/fixtures/universe/), as the
//            site serves a real build, for requests a page route cannot see (a service worker's)
const SRV = { down: false, delay: {}, body: {}, hits: {}, queries: {}, status: {}, redirect: {}, stale: {}, universeFixture: false };
const resetServer = () => Object.assign(SRV, { down: false, delay: {}, body: {}, hits: {}, queries: {}, status: {}, redirect: {}, stale: {}, universeFixture: false });
function startServer() {
  return new Promise((resolve) => {
    const srv = createServer(async (req, res) => {
      try {
        const u = new URL(req.url, 'http://x');
        let p = decodeURIComponent(u.pathname);
        const asked = p;
        SRV.hits[asked] = (SRV.hits[asked] || 0) + 1;
        (SRV.queries[asked] ||= []).push(u.search);
        if (SRV.down) { req.socket.destroy(); return; }
        if (SRV.delay[asked]) await new Promise((r) => setTimeout(r, SRV.delay[asked]));
        if (SRV.status[asked]) { res.writeHead(SRV.status[asked], { 'content-type': 'text/html' }); res.end(`<h1>${SRV.status[asked]}</h1>`); return; }
        if (SRV.redirect[asked]) { res.writeHead(302, { location: SRV.redirect[asked] }); res.end(); return; }
        if (SRV.stale[asked] != null && !u.search) {
          res.writeHead(200, { 'content-type': MIME[path.extname(asked)] || 'application/octet-stream' });
          res.end(SRV.stale[asked]);
          return;
        }
        if (p === '/' || p === '/engine-test.html') p = '/tests/browser/.cache/engine-test.html';
        if (SRV.universeFixture && p.startsWith('/universe/')) p = `/tests/fixtures${p}`;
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
//
// The engine's WebAssembly core trapping inside its per-frame update is the
// same class. WebKit words the trap two ways, both evaluating
// '…webclient_update(…)': "Unreachable code should not be executed" (a Rust
// panic) and "Out of bounds memory access". Either way the frame's borrow of
// the engine is still held, the render loop stops, and every later call into
// the engine reports wasm-bindgen's "recursive use of an object detected
// which would lead to unsafe aliasing in rust" (the wording in the engine's
// wasm), which may be all a scenario gets to see. It is not
// a re-entrant call from the app: the engine calls page code back only
// after update returns (positionChanged, zoomChanged, its own AL: events),
// and the app's only listener on its element (AL:Layer.added,
// js/skylayers.js) is dispatched from a promise, outside the wasm frame.
// Seen on starved WebKit runners (CI runs 47327516960, 47354888393,
// 47368649030) in scenarios that pass locally, and not provoked by eight
// local CHAOS_TILES runs (see routeSky), with or without the CPU starved.
// The "404" logged just before one trap is a bare "Failed to load resource",
// which this suite answers for every band's Moc.fits and Metadata.xml, so
// it need not have been a tile. A trap may reach a scenario only as the
// console tail of a timeout (47354888393) or as a probe's own evaluate
// failing (47368649030); the whole message is read either way. A trap the
// app provokes recurs on the retries and still fails. The patterns are the
// engine's exact wordings, so an assertion that fails in its own words never
// retries; the retry line prints the matched wording wherever it sits.
const CRASH_RE = new RegExp([
  /Target (page|crashed)|context or browser has been closed|engine never booted/.source,
  /(Unreachable code should not be executed|Out of bounds memory access) \(evaluating '[\w$.]*webclient_update\(/.source,
  /recursive use of an object detected which would lead to unsafe aliasing in rust/.source
].join('|'), 'i');
// Up to TWO fresh-context retries: under heavy memory pressure a
// software-rendered WebKit runner can crash the SAME scenario on
// back-to-back attempts (observed 2026-07-25). Assertion failures never
// retry, so a real regression still fails deterministically.
const MAX_CRASH_RETRIES = 2;
// SCENARIOS=<regex> runs only the scenarios whose name matches (local
// iteration, and the workflow's optional dispatch input; a push runs
// everything).
function onlyFilter(src) {
  if (!src) return null;
  try {
    if (src.length > 300) throw new Error('longer than 300 characters');
    return new RegExp(src, 'i');
  } catch (err) {
    console.error(`SCENARIOS is not a usable regular expression: ${err.message}`);
    process.exit(2);
  }
}
const ONLY = onlyFilter(process.env.SCENARIOS);
let filteredOut = 0;
// SHARD=i/n runs every n-th selected scenario, starting at the i-th (CI
// splits the slow WebKit suite this way; scenarios are independent).
const SHARD = (() => {
  const m = /^(\d+)\/(\d+)$/.exec(process.env.SHARD || '');
  if (!m) { if (process.env.SHARD) { console.error('SHARD must look like 2/4'); process.exit(2); } return null; }
  const i = +m[1], n = +m[2];
  if (i < 1 || i > n) { console.error('SHARD must look like 2/4'); process.exit(2); }
  return { i: i - 1, n };
})();
let shardSeq = 0, shardedOut = 0;
// Checks an engine cannot make the way the suite makes them on Chromium,
// proven there another way: printed where they happen and counted in the
// summary, so a green run never hides them.
const otherWay = [];
const noteOtherWay = (what) => { otherWay.push(what); console.log(`      proven another way on ${process.env.BROWSER_ENGINE || 'chromium'}: ${what}`); };
// Known engine anomalies a scenario met and worked around, printed where
// they happen and counted in the summary (see the scenario for each).
const anomalies = [];
const noteAnomaly = (what) => { anomalies.push(what); console.log(`      ANOMALY on ${process.env.BROWSER_ENGINE || 'chromium'}: ${what}`); };
// A scenario whose prerequisite is missing (say, data/desi_web.bin) calls
// skip(why): it is reported as SKIP with the reason and counted as skipped,
// never as passed, and the run exits non-zero unless ALLOW_SKIPS=1.
const skips = [];
class Skip extends Error {}
const skip = (why) => { throw new Skip(why); };
async function scenario(name, fn) {
  if (ONLY && !ONLY.test(name)) { filteredOut++; return; }
  if (SHARD && (shardSeq++ % SHARD.n) !== SHARD.i) { shardedOut++; return; }
  for (let attempt = 1; ; attempt++) {
    // A scenario that throws skips its own ctx.close(): its pages would keep
    // running (WebGL contexts, timers, tile requests) in the same browser
    // under every later scenario of the run. Whatever this attempt opened
    // and left open is closed once it ends, pass or fail.
    const openBefore = new Set(browser.contexts());
    const closeLeftovers = async () => {
      const left = browser.contexts().filter((c) => !openBefore.has(c));
      await Promise.all(left.map((c) => c.close().catch(() => {})));
      return left.length;
    };
    try {
      await fn();
      const left = await closeLeftovers();
      if (left) console.log(`      left ${left} browser context(s) open: closed`);
      passed++;
      console.log(`  ok  ${name}${attempt > 1 ? ` (after ${attempt - 1} renderer-crash retr${attempt > 2 ? 'ies' : 'y'})` : ''}`);
      return;
    } catch (err) {
      if (err instanceof Skip) {
        skips.push(name);
        console.warn(`SKIP  ${name}\n      ${err.message}`);
        await closeLeftovers();
        return;
      }
      if (attempt <= MAX_CRASH_RETRIES && CRASH_RE.test(err.message)) {
        const hit = CRASH_RE.exec(err.message);
        const at = hit && hit.index >= 100 ? ` … ${hit[0]}` : '';
        console.warn(`  retry ${name} (${attempt}/${MAX_CRASH_RETRIES}) — renderer crashed: ${err.message.slice(0, 100)}${at}`);
        await closeLeftovers();
        continue;
      }
      failures.push(name);
      console.error(`FAIL  ${name}\n      ${err.message}`);
      await debugDump(name);   // reads the failed page: before it is closed
      await closeLeftovers();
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
// Playwright reports every JavaScript console ERROR on WebKit as a page
// error (Chromium reports only uncaught exceptions). WebKit logs one such
// line, "<words> <url>.", for a fetch that fails, even one the app catches:
// offline, a runtime data file that was never cached fails that way, and
// js/constellation.js and js/descriptions.js catch it (retrying later).
// Playwright splits the line at its first colon, inside the URL. Only that
// shape, for the app's own data files, is set aside; it is printed.
const WEBKIT_FAILED_LOAD = (e) => /https?$/.test(e.name || '') && /^\/127\.0\.0\.1:\d+\/data\/[\w./-]+\.$/.test(e.message || '');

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
//   { status: n } — properties served, every tile (and Allsky) answered
//             with HTTP status n: a host whose tiles moved (404), a CDN
//             error (5xx), a refusal (403) or rate limiting (429)
// info: { url, sv, idx, mirror, base, cds } (sv is null for a host path
// that is not one of the table's mirrors; those are always refused).
const ALL_LIVE = () => 'live';
// The tile formats a band's fake `properties` lists (default jpeg); a
// scenario may set one and must clear it.
const SKY_FORMATS = {};
const CORS = { 'access-control-allow-origin': '*' };
// CHAOS_TILES=1 (local investigation only, off by default): every tile a
// scenario would serve live is instead, at random, a 404, a refused
// connection, a truncated or empty JPEG, or served (or 404ed) late; and
// newPage resizes the viewport every second or two. Written to try to
// provoke the engine's WebKit trap in webclient_update (see CRASH_RE);
// sky scenarios are expected to fail their own asserts under it, the thing
// to look for is a "CHAOS: engine trap" line.
const CHAOS_TILES = process.env.CHAOS_TILES === '1';
function chaosTile(tile) {
  const r = Math.random();
  if (r < 0.3) return { status: 404 };
  if (r < 0.45) return 'dead';
  if (r < 0.52) return { body: tile.subarray(0, Math.floor(tile.length * Math.random())) };
  if (r < 0.6) return { body: Buffer.alloc(0) };
  if (r < 0.85) return { after: Math.random() * 2500, then: Math.random() < 0.5 ? 'live' : { status: 404 } };
  return 'live';
}
async function routeSky(ctx, policy = ALL_LIVE) {
  ctx.__skyRouted = 0;   // how many sky requests the routes saw (the service-worker scenarios read it)
  await ctx.route(SURVEY_HOST_RE, async (route) => {
    ctx.__skyRouted++;
    const url = route.request().url();
    const m = locate(url);
    let mode = m ? policy({ url, ...m, cds: isCdsUrl(m.base) }) : 'dead';
    if (CHAOS_TILES && mode === 'live' && /\/Norder\d+\/Dir/.test(url)) mode = chaosTile(SKY_IMG[m.sv.id].tile);
    try {
      if (mode && typeof mode === 'object' && mode.body) {
        await route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'image/jpeg' }, body: mode.body });
        return;
      }
      if (mode && typeof mode === 'object' && mode.after != null) {
        await new Promise((r) => setTimeout(r, mode.after));
        mode = mode.then;
      }
      let tileStatus = 0;
      if (mode && typeof mode === 'object' && mode.status) { tileStatus = mode.status; mode = 'live'; }
      if (mode === 'hang') return;   // never answered
      if (mode === 'dead') { await route.abort('connectionrefused'); return; }
      const rest = url.slice(m.base.length).split('?')[0];
      if (tileStatus && /^\/Norder\d+\//.test(rest)) {
        await route.fulfill({ status: tileStatus, headers: { ...CORS, 'content-type': 'text/html' }, body: `<h1>${tileStatus}</h1>` });
        return;
      }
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
  // Overrides go where js/testhooks.js reads them, before the app starts.
  if (patienceMs) { try { const k = 'dsa-testhooks'; const o = JSON.parse(sessionStorage.getItem(k) || '{}'); o.skyPatienceMs = patienceMs; sessionStorage.setItem(k, JSON.stringify(o)); } catch (e) { /* no storage */ } }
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
  sky = ALL_LIVE, hash = '', settle = 3000, patienceMs = 0, beforeGoto = null, sw = false, hideStatus = false, deviceScaleFactor = 1
} = {}) {
  // The service worker registers on 127.0.0.1 (js/swboot.js). It is blocked
  // unless a scenario opts in, so its caching never changes what the other
  // scenarios measure.
  const ctx = await browser.newContext({ viewport, deviceScaleFactor, serviceWorkers: sw ? 'allow' : 'block' });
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
  // hideStatus: run the app as Safari sees cross-origin tiles — no
  // responseStatus on any resource-timing entry (js/tilesignal.js's
  // test-only switch, js/testhooks.js), so WebKit's path is proven on Chromium too.
  if (hideStatus) await ctx.addInitScript(() => { try { const k = 'dsa-testhooks'; const o = JSON.parse(sessionStorage.getItem(k) || '{}'); o.hideTileStatus = true; sessionStorage.setItem(k, JSON.stringify(o)); } catch (e) { /* no storage */ } });
  if (beforeGoto) await beforeGoto(ctx);
  const page = await ctx.newPage();
  // CPU_THROTTLE=<n> (Chromium): the page runs n times slower, as on a starved runner, to bring out
  // a scenario that reads the app before it is there (a race), not merely slowly.
  const cpuThrottle = Number(process.env.CPU_THROTTLE) || 0;
  if (cpuThrottle > 1 && ENGINE === 'chromium') await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: cpuThrottle });
  lastPage = page;
  page.__errors = [];
  page.__console = [];
  page.on('pageerror', (e) => {
    if (IGNORE_ERR.test(e.message)) return;
    if (WEBKIT_FAILED_LOAD(e)) { page.__console.push(`[webkit failed load] ${e.name}:/${e.message}`); return; }
    page.__errors.push(e.message);
    if (CHAOS_TILES && CRASH_RE.test(e.message)) console.log(`      CHAOS: engine trap: ${e.message.slice(0, 200)}`);
  });
  page.on('console', (m) => { page.__console.push(`[${m.type()}] ${m.text()}`.slice(0, 300)); });
  if (CHAOS_TILES) {
    page.on('console', (m) => { if (CRASH_RE.test(m.text())) console.log(`      CHAOS: engine trap (console): ${m.text().slice(0, 200)}`); });
    const resize = setInterval(() => {
      page.setViewportSize({ width: 600 + Math.floor(Math.random() * 800), height: 400 + Math.floor(Math.random() * 500) })
        .catch(() => clearInterval(resize));
    }, 1000 + Math.random() * 1500);
    page.on('close', () => clearInterval(resize));
  }
  await page.addInitScript(INIT);
  await page.addInitScript(SKY_PROBE, patienceMs);
  page.__dataReqs = [];
  // Only the app's own bundled data counts against the boot fetch budget —
  // survey hosts are routed, but keep the filter strict regardless.
  page.on('request', (r) => { const u = r.url(); if (u.startsWith(`${baseURL}/data/`)) page.__dataReqs.push(u.split('/data/')[1]); });
  // The page is waited for by what the suite needs, the engine up, on the
  // engine's 60-s budget: goto's own wait for the load event (30 s) once
  // timed out on a starved Chromium runner while the page was loading. The
  // load event is still awaited below, on the same budget, so a page whose
  // load hangs fails here, by name.
  await page.goto(`${baseURL}/engine-test.html${hash}`, { waitUntil: 'commit' });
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
  await page.waitForLoadState('load', { timeout: 60000 })
    .catch((err) => { throw new Error(`the page's load event never came (the engine is up): ${err.message.split('\n')[0]}`); });
  // The app's test hooks (js/testhooks.js), the same module instance it
  // loaded, kept on a variable of the suite's own so that waitForFunction
  // predicates can read it synchronously (they do not await promises).
  await page.evaluate(async () => { window.__testhooks = await import('/js/testhooks.js'); });
  // The overrides this scenario asked for reached the app (a test that
  // silently ran the default path would prove nothing).
  if (patienceMs || hideStatus) {
    const o = await page.evaluate(() => window.__testhooks.overrides);
    if (patienceMs) assert(o.skyPatienceMs === patienceMs, `the app did not take the test patience: ${JSON.stringify(o)}`);
    if (hideStatus) assert(o.hideTileStatus === true, `the app did not take hideTileStatus: ${JSON.stringify(o)}`);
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
// A tap on the open rail at band `idx`'s stop: one commit straight to that
// band (js/spectrum.js: a tap away from the thumb fades to the nearest stop;
// on the thumb it is a drag that settles there), nothing passed through.
// PAD is the rail's thumb-travel inset at each end (js/spectrum.js).
const tapRailStop = async (page, idx) => {
  const PAD = 15;
  const box = await page.locator('#spectrum-track').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + PAD + (box.height - 2 * PAD) * idx / (SURVEYS.length - 1));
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
    // Back to the base's band, the overlay above it fades out (620 ms) and
    // is then removed: the colour can match before the fade has finished,
    // so the top layer is given a moment to settle.
    let top = null;
    for (const t0 = Date.now(); ;) {
      const layers = await engineLayers(page);
      top = layers[layers.length - 1];
      if ((top && sv.urls.includes(top[1])) || Date.now() - t0 > 3000) break;
      await page.waitForTimeout(100);
    }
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
  if (bd !== 8 || (ct !== 6 && ct !== 2 && ct !== 0)) throw new Error(`unsupported png ct=${ct} bd=${bd}`);
  const ch = ct === 6 ? 4 : ct === 2 ? 3 : 1;   // 0: grey (the clouds' data tiles)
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

// Specification rule: no continuous frame loop when idle. Every
// requestAnimationFrame request is tagged with the module that asked
// (the first /js/ frame of its stack), so the app's own loops and the
// viewer's internal loop (js/vendor/aladin) are counted apart.
const RAF_TAGGER = () => {
  const orig = window.requestAnimationFrame.bind(window);
  window.__rafLog = [];
  window.requestAnimationFrame = function (cb) {
    const st = String(new Error().stack || '').split('\n');
    let tag = 'other';
    for (const l of st) {
      const m = l.match(/\/js\/([\w/.-]+\.js)/);
      if (m) { tag = m[1].startsWith('vendor/aladin') ? 'viewer' : m[1]; break; }
    }
    window.__rafLog.push([performance.now(), tag]);
    return orig(cb);
  };
};
const rafCount = (page, ms) => page.evaluate(async (ms) => {
  const t0 = performance.now();
  await new Promise((r) => setTimeout(r, ms));
  const by = {};
  for (const [t, tag] of window.__rafLog) if (t >= t0) by[tag] = (by[tag] || 0) + 1;
  const ours = Object.entries(by).filter(([k]) => k !== 'viewer').reduce((s, [, n]) => s + n, 0);
  return { ours, viewer: by.viewer || 0, by };
}, ms);
// Settled: none of the app's own frames for 1.5 s (bounded: an animation
// such as the horizon lock's leveling glide may still be finishing). A loop
// that never rests runs out the bound and is then counted below, so the
// failure names the frames rather than a timeout.
const ourFramesRest = (page) => page.waitForFunction(() => {
  const ours = window.__rafLog.filter(([, tag]) => tag !== 'viewer');
  return !ours.length || performance.now() - ours[ours.length - 1][0] > 1500;
}, null, { timeout: 20000, polling: 250 }).catch(() => { /* still asking: the count shows it */ });

await scenario('sky: idle asks for no animation frames of its own', async () => {
  const { ctx, page } = await newPage(browser, baseURL, {
    beforeGoto: (c) => c.addInitScript(RAF_TAGGER)
  });
  await ourFramesRest(page);
  const idle = await rafCount(page, 5000);
  console.log(`      idle 5 s: ours ${idle.ours}, viewer ${idle.viewer} ${JSON.stringify(idle.by)}`);
  assert(idle.ours <= 10, `the app's own loops must stop when idle: ${idle.ours} frames in 5 s ${JSON.stringify(idle.by)}`);
  // A drag: the overlays follow the sky (frames resume), then stop again.
  const drag = page.evaluate(async () => {
    const t0 = performance.now();
    await new Promise((r) => setTimeout(r, 1200));
    return window.__rafLog.filter(([t, tag]) => t >= t0 && tag !== 'viewer').length;
  });
  await page.mouse.move(300, 350);
  await page.mouse.down();
  for (let i = 1; i <= 15; i++) await page.mouse.move(300 + i * 8, 350, { steps: 1 });
  await page.mouse.up();
  const during = await drag;
  assert(during > 0, 'the overlays must redraw while the sky is dragged');
  await ourFramesRest(page);
  const after = await rafCount(page, 5000);
  console.log(`      drag: ours ${during}; after drag 5 s: ours ${after.ours}, viewer ${after.viewer} ${JSON.stringify(after.by)}`);
  assert(after.ours <= 10, `the loops must stop again after a drag: ${after.ours} frames in 5 s ${JSON.stringify(after.by)}`);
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
        // Count only calls issued by OUR image-layer logic (js/skylayers.js) (on the fake sky
        // nothing fails, so neither the watchdog nor the engine's own
        // fallback has any reason to load anything), and only the outer
        // call: given a URL, the engine re-enters this with a HiPS object.
        if (typeof la[0] === 'string' && (new Error().stack || '').includes('/js/skylayers.js')) {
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
    const mine = () => /\/js\/(spectrum|skylayers|app)\.js/.test(new Error().stack || '');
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
  // The last band (mid-rail) is preflighted (properties, then one real
  // image, each answered 900 ms late here) before it is loaded: keep
  // watching the disc until it arrives.
  const lastId = SURVEYS[Math.round((SURVEYS.length - 1) / 2)].id;
  for (const t1 = Date.now(); Date.now() - t1 < 15000;) {
    const b = await skyBand(page);
    darkest = Math.min(darkest, b.luma);
    if (b.id === lastId) break;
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

// The same promise through the dispatcher: a band applied from a link pasted
// into the open tab, then restored by Back and Forward (js/commands.js,
// 'view.apply' -> 'survey.select'), never shows black on the way.
await scenario('spectrum: a band applied from a link, then by Back and Forward, never goes black', async () => {
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false,
    sky: ({ sv }) => (sv.id === 'P/2MASS/color' ? 'live' : { after: 900, then: 'live' })
  });
  await waitForBand(page, 'P/2MASS/color', 15000, 'the boot band: ');
  const at = await page.evaluate(() => { const [ra, dec] = window.__aladin.getRaDec(); return { ra, dec, fov: window.__aladin.getFov()[0] }; });
  // The same spot each time, so only the band changes.
  const link = (id) => `#ra=${at.ra.toFixed(5)}&dec=${at.dec.toFixed(5)}&fov=${at.fov.toFixed(3)}&survey=${encodeURIComponent(id)}&v=1`;
  const GAIA = 'P/Gaia/color', DSS = 'P/DSS2/color';
  const watch = async (id, what) => {
    for (const t0 = Date.now(); Date.now() - t0 < 15000;) {
      const b = await skyBand(page);
      assert(b.luma > 30, `${what}: the disc went dark during the switch (luma ${b.luma.toFixed(0)}, ${b.name})`);
      if (b.id === id) return;
    }
    throw new Error(`${what}: ${id} never arrived (showing ${(await skyBand(page)).name})`);
  };
  await page.evaluate((h) => { location.hash = h; }, link(GAIA));
  await watch(GAIA, 'a link to Gaia');
  await page.evaluate((h) => { location.hash = h; }, link(DSS));
  await watch(DSS, 'a link to DSS2');
  await page.evaluate(() => history.back());
  await watch(GAIA, 'Back to Gaia');
  await page.evaluate(() => history.forward());
  await watch(DSS, 'Forward to DSS2');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// ============================================ the sky must never be black ===
// Everything below runs on the fake sky (routeSky): each band paints its own
// colour, so these assert what is ACTUALLY on screen, and each scenario
// decides which mirrors are alive. The watchdog's 14 s patience is cut to a
// few seconds through js/testhooks.js (skyPatienceMs).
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
      if (/\/js\/(spectrum|skylayers|app)\.js/.test(st)) window.__baseCalls.push(String(la[0]));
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
  // The thumb glides there (the label reads "unWISE + AllWISE" mid-glide).
  await page.waitForFunction(() => document.getElementById('spectrum-name').textContent === 'AllWISE', null, { timeout: 5000 })
    .catch(() => { /* asserted below */ });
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
  // The boot watchdog shares the shortened patience: on a starved runner (and
  // on WebKit, where a tile counts only once a probe has verified its host)
  // the boot band can take longer than that to prove itself, and the watchdog
  // then legitimately rescues the base onto another all-sky band. The
  // outage is measured against the band the watchdog ENDED on, once it has.
  await page.waitForFunction(() => window.__testhooks.facts.skyWatch !== 'walking', null, { timeout: 30000 })
    .catch(() => { throw new Error('the boot watchdog never finished its walk'); });
  const watch = await page.evaluate(() => window.__testhooks.facts.skyWatch);
  assert(watch === 'live', `the boot watchdog must end on a live base, ended ${watch}`);
  const bootName = (await railState(page)).name;
  const homeSv = SURVEYS.find((s) => s.name === bootName);
  const home = homeSv?.id;
  assert(homeSv && !homeSv.cdsOnly && homeSv.coverage !== 'partial', `premise: the sky opened on an all-sky, non-CDS band, not ${home}`);
  if (home !== TWOMASS) console.log(`      the boot watchdog rescued 2MASS onto ${homeSv.name} first (a slow boot): measured against ${homeSv.name}`);
  await openRail(page);
  const cdsOnly = SURVEYS.filter((s) => s.cdsOnly);
  assert(cdsOnly.length === 3, `expected three CDS-only bands, found ${cdsOnly.map((s) => s.name).join(', ')}`);
  for (const sv of cdsOnly) {
    const before = (await railState(page)).toasts.length;
    // Straight to the band with ONE tap at its stop, never by arrow steps:
    // each step commits the band it lands on (js/spectrum.js), so stepping
    // from 2MASS up to DESI LS passes Gaia and DSS2, and whenever a step
    // waits long enough for DSS2 to arrive (a slow keypress on a loaded
    // runner: reproduced every time with 1.5 s between steps), DSS2 is
    // rightly what is on screen when DESI LS fails, and the toast says
    // "Still showing DSS2". The claim here is about the band on screen
    // before the pick, so nothing may be passed through on the way.
    await tapRailStop(page, SURVEYS.indexOf(sv));
    const msg = `${sv.name} isn't loading right now. Still showing ${homeSv.name}.`;
    await page.waitForFunction((m) => window.__toasts.some((t) => t.includes(m)), msg, { timeout: 20000 })
      .catch(async () => { throw new Error(`${sv.name}: a band that never loads must be announced; toasts: ${(await railState(page)).toasts.join(' | ')}`); });
    await page.waitForFunction((id) => new URLSearchParams(location.hash.slice(1)).get('survey') === id, home, { timeout: 5000 }).catch(() => {});
    await page.waitForFunction((n) => document.getElementById('spectrum-name').textContent === n, homeSv.name, { timeout: 5000 }).catch(() => {});
    const st = await railState(page);
    const fresh = st.toasts.slice(before).filter((t) => NOT_LOADING_RE.test(t));
    assert(fresh.length === 1 && fresh[0].includes(msg), `${sv.name}: told once, naming both bands: ${fresh.join(' | ')}`);
    assert(st.name === homeSv.name, `${sv.name}: the rail must glide back to what is on screen, reads ${st.name}`);
    assert(st.hashSurvey === home, `${sv.name}: the permalink must glide back too, names ${st.hashSurvey}`);
    await waitForBand(page, home, 5000, `${sv.name}: the previous picture stays: `);
    const layers = await engineLayers(page);
    assert(layers.length === 1 && homeSv.urls.includes(layers[0][1]), `${sv.name}: no stray layers: ${JSON.stringify(layers)}`);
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

// ---- a host that answers but does not serve tiles ----
// A host can serve `properties` and fail every tile: tiles moved, a CDN
// error, a refusal, rate limiting. Those answers are not imagery: a layer
// whose tiles all fail paints BLACK. Such a mirror must be passed over like
// a dead one, the base must never be lost, the band must never be saved as
// the user's choice, and nothing of it may reach the screen. Each case also
// runs with tile statuses hidden, as Safari reports cross-origin tiles.
const GAIA = 'P/Gaia/color', WISE = 'P/allWISE/color', SDSS = 'P/SDSS9/color', DESI = 'P/DESI-Legacy-Surveys/DR10/color';
const seedPrefs = (prefs) => (c) => c.addInitScript((p) => {
  try { for (const [k, v] of Object.entries(p)) localStorage.setItem('dsa-' + k, JSON.stringify(v)); } catch (e) { /* private */ }
}, prefs);
const savedBand = (page) => page.evaluate(() => { try { return JSON.parse(localStorage.getItem('dsa-band')); } catch (e) { return null; } });
const HIDDEN = (hideStatus) => (hideStatus ? ' (statuses hidden, as on Safari)' : '');

for (const [status, hideStatus] of [[404, false], [503, false], [429, false], [403, false], [404, true], [403, true]]) {
  await scenario(`rail: an all-sky band whose tiles all answer ${status} fails over to its next mirror, never black${HIDDEN(hideStatus)}`, async () => {
    const gaia = SV(GAIA);
    const { ctx, page } = await newPage(browser, baseURL, {
      geolocation: false, patienceMs: 4000, hideStatus,
      sky: ({ base }) => (base === gaia.urls[0] ? { status } : 'live')
    });
    await openRail(page);
    await pressRail(page, 'ArrowUp');   // 2MASS → Gaia
    const darkest = await darkestWhile(page, 7000);
    await waitForBand(page, GAIA, 10000, 'Gaia from its second mirror: ');
    const layers = await engineLayers(page);
    assert(!layers.some(([, u]) => u === gaia.urls[0]), `the failing mirror must not be in the stack: ${JSON.stringify(layers)}`);
    assert(layers[layers.length - 1][1] === gaia.urls[1], `Gaia must come from its second mirror: ${JSON.stringify(layers)}`);
    assert(darkest > 30, `the disc went dark (luma ${darkest.toFixed(0)})`);
    const st = await railState(page);
    assert(st.name === 'Gaia' && st.hashSurvey === GAIA, `rail and hash name Gaia: ${st.name} / ${st.hashSurvey}`);
    assert(!st.toasts.some((t) => NOT_LOADING_RE.test(t)), `a mirror that worked is not a failure: ${st.toasts.join(' | ')}`);
    assert(st.layersMin >= 1, `the engine dropped to ${st.layersMin} image layers: ${st.layersZero}`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
    await ctx.close();
  });
}

for (const hideStatus of [false, true]) {
  await scenario(`rail: an all-sky band with no working mirror — told, glides back, base kept, never saved; a reload opens lit${HIDDEN(hideStatus)}`, async () => {
    const { ctx, page } = await newPage(browser, baseURL, {
      geolocation: false, patienceMs: 3000, hideStatus,
      sky: ({ sv }) => (sv.id === WISE ? { status: 404 } : 'live')
  });
  await openRail(page);
  await pressRail(page, 'End');   // 2MASS → AllWISE: three mirrors, every tile 404
  const msg = "AllWISE isn't loading right now. Still showing 2MASS.";
  let darkest = Infinity, everSaved = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 25000 && !(await page.evaluate((m) => window.__toasts.some((t) => t.includes(m)), msg))) {
    darkest = Math.min(darkest, (await skyBand(page)).luma);
    everSaved = everSaved || (await savedBand(page)) === WISE;
  }
  const st = await railState(page);
  assert(st.toasts.some((t) => t.includes(msg)), `a band with no working mirror must be announced: ${st.toasts.join(' | ')}`);
  await page.waitForFunction(() => document.getElementById('spectrum-name').textContent === '2MASS', null, { timeout: 5000 }).catch(() => {});
  // The address follows the rail a moment later, never with it: the glide
  // back calls onSettle, and the permalink is written by viewstate.js's
  // updateHash, debounced 400 ms (and re-armed by any zoom or position
  // event meanwhile). Under load that can land after the label has changed,
  // which is the only way this check ever failed. Wait for it, bounded: an
  // address that kept the failed band for good would still fail here.
  await page.waitForFunction((id) => new URLSearchParams(location.hash.slice(1)).get('survey') === id, TWOMASS, { timeout: 5000 }).catch(() => {});
  const back = await railState(page);
  assert(back.name === '2MASS' && back.hashSurvey === TWOMASS, `the rail and hash glide back to 2MASS: ${back.name} / ${back.hashSurvey}`);
  assert(darkest > 30, `the disc went dark while AllWISE was tried (luma ${darkest.toFixed(0)})`);
  await waitForBand(page, TWOMASS, 3000, 'the base stays on screen: ');
  const layers = await engineLayers(page);
  assert(layers.length === 1 && SV(TWOMASS).urls.includes(layers[0][1]), `only the 2MASS base remains: ${JSON.stringify(layers)}`);
  assert(back.layersMin >= 1, `the engine dropped to ${back.layersMin} image layers: ${back.layersZero}`);
  assert(!everSaved && (await savedBand(page)) !== WISE, 'a band that never showed must not be saved as the user\'s choice, even while it was being tried');
  // The next launch opens lit, on the band that was showing.
  await page.reload();
  await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 });
  await waitForBand(page, TWOMASS, 15000, 'after a reload: ');
  assert((await railState(page)).name === '2MASS', 'the reload opens on 2MASS');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
  });
}

for (const hideStatus of [false, true]) {
  await scenario(`watchdog: a saved all-sky band whose tiles all fail is rescued at boot, not left black${HIDDEN(hideStatus)}`, async () => {
    const { ctx, page } = await newPage(browser, baseURL, {
      geolocation: false, settle: 0, patienceMs: 3000, hideStatus,
      sky: ({ sv }) => (sv.id === GAIA ? { status: 404 } : 'live'),
      beforeGoto: seedPrefs({ band: GAIA, unstick104: true, default2mass: true })
  });
  // Gaia's mirrors both fail every tile, so the watchdog's first rescue band
  // (DSS2) must take over, and say so.
  await waitForBand(page, DSS2, 40000, 'rescued: ');
  await page.waitForFunction(() => window.__toasts.some((t) => /Showing DSS2 instead/.test(t)), null, { timeout: 5000 }).catch(() => {});
  const st = await railState(page);
  assert(st.toasts.some((t) => /Gaia isn't loading right now\. Showing DSS2 instead\./.test(t)), `the rescue must be announced: ${st.toasts.join(' | ')}`);
  assert(st.name === 'DSS2', `the rail names what is on screen: ${st.name}`);
  assert(!st.toasts.some((t) => OUTAGE_RE.test(t)), 'not an outage');
  // The failed base is retired a beat after the rescue has painted over it.
  await page.waitForFunction(() => window.__aladin.getStackLayers().length === 1, null, { timeout: 5000 }).catch(() => {});
  const layers = await engineLayers(page);
  assert(layers.length === 1 && SV(DSS2).urls.includes(layers[0][1]), `only the DSS2 base remains: ${JSON.stringify(layers)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
  });
}

for (const hideStatus of [false, true]) {
  await scenario(`rail: a band without an Allsky image whose tiles are slow never flashes black${HIDDEN(hideStatus)}`, async () => {
    const { ctx, page } = await newPage(browser, baseURL, {
      geolocation: false, patienceMs: 15000, hideStatus,
      hash: `#ra=83.82200&dec=-5.39100&fov=2.000&survey=${encodeURIComponent(TWOMASS)}`,
      sky: ({ sv, url }) => {
        if (sv.id !== GAIA) return 'live';
        if (/\/Allsky\./.test(url)) return { status: 404 };
        return /\/Npix\d+\./.test(url) ? { after: 4000, then: 'live' } : 'live';
      }
    });
    await waitForBand(page, TWOMASS, 15000, 'premise: ');
    await openRail(page);
    await pressRail(page, 'ArrowUp');   // 2MASS → Gaia
    const darkest = await darkestWhile(page, 11000);
    await waitForBand(page, GAIA, 10000, 'Gaia arrives: ');
    assert(darkest > 30, `the disc went dark while Gaia's tiles were in flight (luma ${darkest.toFixed(0)})`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
    await ctx.close();
  });
}

// A partial band is revealed on any tile answer — a 404 outside its
// footprint is coverage, not a dead host — but never on none at all.
await scenario('rail: a partial band whose tile host hangs is never revealed, and fails over', async () => {
  const sdss = SV(SDSS);
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false, patienceMs: 4000,
    sky: ({ base, url }) => (base === sdss.urls[0] && /\/Norder\d+\//.test(url) ? 'hang' : 'live')
  });
  await openRail(page);
  await pressRail(page, 'Home');   // 2MASS → SDSS9
  const darkest = await darkestWhile(page, 8000);
  await waitForBand(page, SDSS, 10000, 'SDSS9 from its second mirror: ');
  const layers = await engineLayers(page);
  assert(layers[layers.length - 1][1] === sdss.urls[1], `SDSS9 must come from its second mirror: ${JSON.stringify(layers)}`);
  assert(darkest > 30, `the hung mirror was revealed (luma ${darkest.toFixed(0)})`);
  const st = await railState(page);
  assert(!st.toasts.some((t) => NOT_LOADING_RE.test(t)), `no failure toast: ${st.toasts.join(' | ')}`);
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

// Owner's decision 52: a link to the view straight overhead carries the
// sharer's latitude. Sharing it says so — once per browser, never blocking.
await scenario('share: a zenith-centred view notes the latitude once; the link is still copied', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await page.evaluate(async () => {
    window.__observerModule = await import('/js/observer.js');
    window.__astroModule = await import('/js/astro.js');
    window.__clockModule = await import('/js/clock.js');
    // Deterministic copy path on both engines: no share sheet, a recording clipboard.
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied.push(t); } }, configurable: true });
  });
  await page.waitForFunction(() => !!window.__observerModule.cachedObserver(), null, { timeout: 15000 });
  const NOTE = 'This link shows roughly how far north or south you are.';
  const share = async (where) => {
    await page.evaluate((w) => {
      const o = window.__observerModule.cachedObserver();
      const z = window.__astroModule.zenithRaDec(o.lat, o.lon, window.__clockModule.appNow());
      window.__aladin.gotoRaDec(z.ra, w === 'zenith' ? z.dec : Math.max(-80, Math.min(80, z.dec - 20)));
    }, where);
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => window.__copied.length);
    await page.focus('#share-btn');
    await page.keyboard.press('Enter');
    await page.waitForFunction((n) => window.__copied.length > n && !!document.querySelector('#toast-container .toast-msg'), before, { timeout: 5000 });
    return page.evaluate(() => ({
      url: window.__copied[window.__copied.length - 1],
      toast: [...document.querySelectorAll('#toast-container .toast-msg')].pop().textContent,
      live: document.getElementById('toast-container').getAttribute('aria-live')
    }));
  };
  const first = await share('zenith');
  assert(first.toast.includes(NOTE), `first zenith share must carry the note, got "${first.toast}"`);
  assert(/copied/i.test(first.toast), `the link is still copied: "${first.toast}"`);
  assert(/#.*ra=/.test(first.url) || /[?#]/.test(first.url), `a link was produced: ${first.url}`);
  assert(first.live === 'polite', `the note is announced (aria-live=${first.live})`);
  assert(await page.evaluate(() => localStorage.getItem('dsa-zenithsharenote') === 'true'), 'remembered in prefs');
  const second = await share('zenith');
  assert(!second.toast.includes(NOTE) && /copied/i.test(second.toast), `second share: no note, got "${second.toast}"`);
  // A fresh browser profile, away from the zenith: no note either.
  await page.evaluate(() => localStorage.removeItem('dsa-zenithsharenote'));
  const away = await share('away');
  assert(!away.toast.includes(NOTE) && /copied/i.test(away.toast), `non-zenith view: no note, got "${away.toast}"`);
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
  // (A waitForFunction predicate must be synchronous: a returned promise is
  // truthy, so an async one passes at once without waiting.)
  await page.evaluate(async () => { window.__observerModule = await import('/js/observer.js'); });
  await page.waitForFunction(() => !!window.__observerModule.cachedObserver(), null, { timeout: 15000 });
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
    return import('/js/testhooks.js').then((h) => h.facts.speedMult);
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
  await page.waitForFunction(() => /crab/i.test(window.__testhooks.facts.bubble || ''), null, { timeout: 20000 })
    .catch(async () => {
      // Say where the view is and what the identification shows (WebKit CI diagnosis).
      const d = await page.evaluate(() => ({
        bubble: window.__testhooks.facts.bubble ?? null,
        card: document.getElementById('center-card').hidden ? null : document.getElementById('center-name').textContent,
        at: [...window.__aladin.getRaDec(), window.__aladin.getFov()[0]].map((x) => +x.toFixed(3))
      })).catch(() => null);
      throw new Error(`the Crab's sky bubble never showed at deep zoom: ${JSON.stringify(d)}; console tail: ${page.__console.slice(-6).join(' | ')}`);
    });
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
  await page.waitForFunction(() => /crab/i.test(window.__testhooks.facts.bubble || ''), null, { timeout: 5000 });
  // Off to an empty patch: card and bubble must retire.
  await page.evaluate(() => { window.__aladin.gotoRaDec(140, -35); });
  await page.waitForFunction(
    () => document.getElementById('center-card').hidden && !window.__testhooks.facts.bubble,
    null, { timeout: 5000 }
  );
  // A tour toast announcing the destination suppresses the duplicate card
  // for that one arrival — but the quiet sky bubble still labels it.
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('dsa:destination-announced', { detail: { ra: 83.63308, dec: 22.0145 } }));
    window.__aladin.gotoRaDec(83.63308, 22.0145);
  });
  await page.waitForFunction(() => /crab/i.test(window.__testhooks.facts.bubble || ''), null, { timeout: 5000 });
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
    const { renderDetailPanel } = await import('/js/detailpanel.js');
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
  // A bare tap has no record of its own to fall back on: one fixed plain
  // sentence, never the error's text.
  assert(shown[0].text.startsWith('No details are available for that object right now.') && !/HTTP|SIMBAD|\d/.test(shown[0].text),
    `a failed bare tap gets the one fixed sentence (no raw error text), got "${shown[0].text}"`);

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
  await waitFor(page, () => window.__toasts.some((t) => /Gaia star catalogue isn't answering right now/.test(t.text) && !/CDS/.test(t.text)), null, 20000, 'the Gaia outage message');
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
  // What each mirror does: by host (cfa, cds), or `inOrder`, by the order
  // the app asks in (which mirror comes first depends on which answered
  // last, so the cases about "the first one asked" script the order).
  let mode = { cfa: 'ok', cds: 'ok', delay: 0 };
  await page.route((u) => SESAME_HOST(new URL(u)), async (route) => {
    const u = new URL(route.request().url());
    const host = u.hostname === 'vizier.cfa.harvard.edu' ? 'cfa' : 'cds';
    asked.push(host);
    const does = mode.inOrder ? mode.inOrder[asked.length - 1] : mode[host];
    if (mode.delay) await new Promise((r) => setTimeout(r, mode.delay));
    const name = decodeURIComponent(u.search.slice(1));
    if (does === 'down') return route.abort('connectionrefused');
    if (does === 'nothing') return route.fulfill({ status: 200, headers: CORS, contentType: 'text/xml', body: sesameXml(name, null) });
    return route.fulfill({ status: 200, headers: CORS, contentType: 'text/xml', body: sesameXml(name, 12.3456, 45.678) });
  });
  const MIRROR_NAME = { cfa: 'CfA mirror', cds: 'CDS Strasbourg' };
  const credit = () => page.evaluate(() => [...document.querySelectorAll('#detail-content p.hint')]
    .map((p) => p.textContent).find((t) => t.startsWith('Source: '))?.slice(8) || '');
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
  // The credit names the mirror that answered.
  assert((await credit()).startsWith('Sesame name resolver (CfA mirror)'), `the credit must name the mirror that answered: "${await credit()}"`);

  // A catalogue number that merely STARTS a bundled designation ("NGC 1"
  // begins "NGC 1277", which the app knows) is not that object: the name
  // service is asked, and its answer is what opens.
  await search('NGC 1');
  await waitFor(page, () => /^NGC 1$/.test((document.querySelector('#detail-content h3')?.textContent || '').trim()), null, 10000,
    '"NGC 1" resolved by the name service, not hijacked by a longer bundled name');
  assert(asked.join(',') === 'cfa', `"NGC 1" must go to the name service, asked: ${asked.join(',') || 'nobody'}`);

  // 3. The first mirror fails: the second answers, silently.
  mode = { cfa: 'down', cds: 'ok', delay: 0 };
  await search('HD 4748');
  await waitFor(page, () => /HD 4748/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 10000, 'HD 4748 from the second mirror');
  assert(asked.join(',') === 'cfa,cds', `must fail over to the second mirror, got ${asked.join(',')}`);
  assert((await errorToasts()).length === 0, 'a working fallback stays silent');
  assert((await credit()).startsWith('Sesame name resolver (CDS Strasbourg)'), `the credit must follow the mirror that answered: "${await credit()}"`);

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

  // 5. "Nothing found" from one mirror is not the last word (a degraded
  //    mirror says that about real objects): the other is asked too. When
  //    both say it, that is the only "No results found", said once.
  const notFoundOnce = async (q, what) => {
    await search(q);
    await waitFor(page, () => window.__toasts.length > 0, null, 15000, `the not-found message (${what})`);
    await page.waitForTimeout(800); // a stray second message would land here
    errs = await errorToasts();
    assert(errs.length === 1 && errs[0].text.includes(`No results found for "${q}".`),
      `${what}: "No results found", once, expected; got ${JSON.stringify(errs)}`);
    assert([...asked].sort().join(',') === 'cds,cfa', `${what}: each mirror must be asked exactly once, got ${asked.join(',')}`);
  };
  mode = { cfa: 'nothing', cds: 'nothing', delay: 0 };
  await notFoundOnce('Zorblax 9', 'both mirrors answer nothing');
  // One answers nothing and the other cannot be reached: still an answer
  // ("not found"), not an outage.
  mode = { inOrder: ['nothing', 'down'], delay: 0 };
  await notFoundOnce('Zorblax 10', 'one mirror answers nothing, the other is down');

  // 6. The first mirror asked answers "nothing", the next one knows the
  //    object: it opens, silently, credited to the mirror that knew it.
  mode = { inOrder: ['nothing', 'ok'], delay: 0 };
  await search('HD 4749');
  await waitFor(page, () => /HD 4749/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 10000,
    'HD 4749 from the mirror asked second, after the first answered "nothing"');
  assert(asked.length === 2 && asked[0] !== asked[1], `both mirrors must be asked, once each, got ${asked.join(',')}`);
  assert((await errorToasts()).length === 0, `no message when the second mirror knows the object: ${JSON.stringify(await errorToasts())}`);
  assert((await credit()).startsWith(`Sesame name resolver (${MIRROR_NAME[asked[1]]})`),
    `the credit must name the mirror that answered (${asked[1]}): "${await credit()}"`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// "Searching…" (aria-busy on the form) means exactly: a network search that
// is still the current one is in flight. It once stayed up for good when a
// locally resolved search followed a slow network one.
await scenario('search: "Searching…" shows only while the current search is on the network', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await watchToasts(page);
  // Both name-service mirrors hang for 3 s, then fail.
  let asked = 0;
  await page.route((u) => SESAME_HOST(new URL(u)), async (route) => {
    asked++;
    await new Promise((r) => setTimeout(r, 3000));
    await route.abort('connectionrefused').catch(() => { /* the page moved on */ });
  });
  const submit = async (q) => {
    await page.fill('#search-input', q);
    await page.press('#search-input', 'Enter');
  };
  const busy = () => page.evaluate(() => document.getElementById('search-form').getAttribute('aria-busy') === 'true' ||
    !document.querySelector('#search-form .search-busy').hidden);
  const becomesBusy = (what) => waitFor(page, () => document.getElementById('search-form').getAttribute('aria-busy') === 'true' &&
    !document.querySelector('#search-form .search-busy').hidden, null, 3000, `"Searching…" for ${what}`);
  const errorToasts = async () => (await toasts(page)).filter((t) => /error/.test(t.kind));

  // A slow network search, then a name the app knows: the local result
  // supersedes it, so the busy state goes at once and stays gone when the
  // superseded search finally fails (which it does silently).
  await submit('zzqq');
  await becomesBusy('a network search');
  await submit('M31');
  await waitFor(page, () => /Andromeda/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 3000, 'M31 resolved locally');
  assert(!(await busy()), '"Searching…" must clear the moment a local result supersedes the network search');
  await page.waitForTimeout(7500); // both mirrors would have failed by now
  assert(asked === 1, `the superseded search is cancelled, so its fallback mirror is never asked (${asked} requests)`);
  assert(!(await busy()), '"Searching…" must not be left on by a superseded search');
  assert((await errorToasts()).length === 0, `a superseded search says nothing: ${JSON.stringify(await errorToasts())}`);

  // An empty box searches for nothing: the search in flight stays current.
  await submit('zzqq two');
  await becomesBusy('the second network search');
  await submit('');
  await page.waitForTimeout(300);
  assert(await busy(), 'an empty Enter must not end "Searching…" for the search still in flight');
  // Coordinates need no network: they supersede it and are never busy.
  await submit('10.5 41.2');
  await page.waitForTimeout(300);
  assert(!(await busy()), 'a coordinate search is not a network search: no "Searching…"');

  // The current search clears its own state when it settles, with its one message.
  await submit('zzqq three');
  await becomesBusy('the third network search');
  await waitFor(page, () => window.__toasts.some((t) => /error/.test(t.kind)), null, 20000, 'the unreachable message');
  assert(!(await busy()), '"Searching…" must clear when the current search fails');
  await page.waitForTimeout(4000); // the second search's leftovers would speak here
  const errs = await errorToasts();
  assert(errs.length === 1 && /can.t reach the name service/.test(errs[0].text),
    `one message, for the current search only: ${JSON.stringify(errs)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('search: an overtaken name lookup is cancelled on the network, silently, and the fallback is not asked', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await watchToasts(page);
  // The first name hangs (then fails, if nobody cancelled it); the second answers at once.
  const asked = [];
  await page.route((u) => SESAME_HOST(new URL(u)), async (route) => {
    const u = new URL(route.request().url());
    const name = decodeURIComponent(u.search.slice(1));
    asked.push(name);
    if (/slow/.test(name)) {
      await new Promise((r) => setTimeout(r, 8000));
      await route.abort('connectionrefused').catch(() => { /* cancelled by the page */ });
      return;
    }
    await route.fulfill({ status: 200, headers: CORS, contentType: 'text/xml', body: sesameXml('Xyzzy Second', 150.1, 2.2) })
      .catch(() => { /* page gone */ });
  });
  const failed = [];
  /** @type {Promise<void>} */
  const slowFailed = new Promise((resolve) => page.on('requestfailed', (r) => {
    if (!SESAME_HOST(new URL(r.url()))) return;
    failed.push({ url: decodeURIComponent(r.url()), why: r.failure()?.errorText || '' });
    if (/slow/.test(decodeURIComponent(r.url()))) resolve();
  }));
  const consoleFrom = page.__console.length;
  const submit = async (q) => {
    await page.fill('#search-input', q);
    await page.press('#search-input', 'Enter');
  };
  await submit('zzqq slow');
  await waitFor(page, () => document.getElementById('search-form').getAttribute('aria-busy') === 'true', null, 3000, '"Searching…" for the slow lookup');
  assert(asked.length === 1, `premise: the slow lookup is on the network (${JSON.stringify(asked)})`);
  await submit('zzqq quick');
  await waitFor(page, () => /Xyzzy Second/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 5000, 'the second answer shown');
  await waitFor(page, () => document.getElementById('search-form').getAttribute('aria-busy') !== 'true', null, 3000, '"Searching…" cleared');
  // Cancelled at once, long before the slow server would have given up.
  await Promise.race([slowFailed, page.waitForTimeout(2000)]);
  assert(failed.some((f) => /slow/.test(f.url)), `the overtaken request must be cancelled on the network: ${JSON.stringify(failed)}`);
  await page.waitForTimeout(6500); // past the slow server's own failure, and the fallback's would-be turn
  const slowAsks = asked.filter((n) => /slow/.test(n)).length;
  assert(slowAsks === 1, `the fallback server must not be asked for a lookup we cancelled (${JSON.stringify(asked)})`);
  const errs = (await toasts(page)).filter((t) => /error/.test(t.kind));
  assert(errs.length === 0, `a cancelled lookup says nothing: ${JSON.stringify(errs)}`);
  const consoleErrs = page.__console.slice(consoleFrom).filter((l) => /^\[(error|warning)\]/.test(l) && /abort|lookup|search|sesame|zzqq/i.test(l));
  assert(consoleErrs.length === 0, `a cancelled lookup logs nothing: ${consoleErrs.join(' | ')}`);
  assert(/Xyzzy Second/.test(await page.textContent('#detail-content h3')), 'the second answer stays shown');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// ---- navigation (js/navstate.js, js/commands.js; docs/how-it-works/navigation.md) ----
// The page's own modules, reached the way the suite reaches js/testhooks.js.
const navHooks = (page) => page.evaluate(async () => {
  window.__nav = { owner: await import('/js/cameraowner.js'), commands: await import('/js/commands.js') };
});
const skyNow = (page) => page.evaluate(() => {
  const [ra, dec] = window.__aladin.getRaDec();
  const h3 = document.getElementById('detail-panel').hidden ? null : document.querySelector('#detail-content h3')?.textContent || null;
  return { ra, dec, fov: window.__aladin.getFov()[0], panel: h3, entries: history.length, owner: window.__nav.owner.viewOwner(), hash: location.hash };
});
const sepDeg = (a, b) => {
  const r = Math.PI / 180;
  const c = Math.sin(a.dec * r) * Math.sin(b.dec * r) + Math.cos(a.dec * r) * Math.cos(b.dec * r) * Math.cos((a.ra - b.ra) * r);
  return Math.acos(Math.min(1, Math.max(-1, c))) / r;
};
// Settled at a place: nobody holds the view, and it is within `tol` degrees.
const settledAt = (page, at, tol, what) => waitFor(page, ([ra, dec, t]) => {
  if (window.__nav.owner.viewOwner() !== null) return false;
  const [r0, d0] = window.__aladin.getRaDec();
  const k = Math.PI / 180;
  const c = Math.sin(d0 * k) * Math.sin(dec * k) + Math.cos(d0 * k) * Math.cos(dec * k) * Math.cos((r0 - ra) * k);
  return Math.acos(Math.min(1, Math.max(-1, c))) / k < t;
}, [at.ra, at.dec, tol], 15000, what);
const M31 = { ra: 10.6847, dec: 41.269 };
const M42 = { ra: 83.8221, dec: -5.3911 };
const SGR = { ra: 266.41683, dec: -29.007811 };

await scenario('navigation: Back and Forward restore the view and the selection; pans never add history', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { geolocation: false });
  await navHooks(page);
  await watchToasts(page);
  const start = await skyNow(page);
  const search = async (q, at, panel) => {
    await page.fill('#search-input', q);
    await page.press('#search-input', 'Enter');
    await waitFor(page, (re) => new RegExp(re).test(document.querySelector('#detail-content h3')?.textContent || ''), panel, 8000, `${q} in the panel`);
    await settledAt(page, at, 0.05, `${q} landed`);
  };
  await search('M31', M31, 'Andromeda');
  const atM31 = await skyNow(page);
  assert(atM31.entries === start.entries + 1, `a search is a deliberate navigation: one new history entry (${start.entries} -> ${atM31.entries})`);
  // A pan by hand, then the address catches up: still the same entry.
  await page.mouse.move(300, 350);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(300 + i * 10, 350, { steps: 1 });
  await page.mouse.up();
  await page.waitForTimeout(900);
  const panned = await skyNow(page);
  assert(panned.entries === atM31.entries, `a pan replaces the entry, never adds one (${panned.entries})`);
  // The pan is not a tap: the M31 panel is still up, so this entry holds it
  // and Back below must bring it back. (Said here by name: the one WebKit
  // CI failure of that Back check left no trace of what the entry held.)
  const afterPan = await page.evaluate(() => ({ hidden: document.getElementById('detail-panel').hidden,
    h3: document.querySelector('#detail-content h3')?.textContent || '', state: history.state?.detail?.name ?? null }));
  assert(!afterPan.hidden && /Andromeda/.test(afterPan.h3), `a pan must leave the M31 panel up: ${JSON.stringify(afterPan)}`);
  assert(/[#&]v=1(&|$)/.test(panned.hash) && /^#ra=/.test(panned.hash), `the address follows the view, versioned: ${panned.hash}`);
  await search('M42', M42, 'Orion');
  const atM42 = await skyNow(page);
  assert(atM42.entries === start.entries + 2, `second search, second entry (${atM42.entries})`);
  assert(atM42.fov < 5, `premise: zoomed onto M42 (${atM42.fov})`);

  await page.evaluate(() => history.back());
  await settledAt(page, panned, 0.01, 'Back to where the pan left M31');
  await waitFor(page, () => /Andromeda/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 3000, 'Back brings the M31 panel back')
    .catch(async (err) => {
      const d = await page.evaluate(() => ({ hidden: document.getElementById('detail-panel').hidden,
        h3: document.querySelector('#detail-content h3')?.textContent || '', entry: history.state?.detail?.name ?? null })).catch(() => null);
      throw new Error(`${err.message}; panel and entry ${JSON.stringify(d)}`);
    });
  const back1 = await skyNow(page);
  assert(Math.abs(back1.fov - panned.fov) / panned.fov < 0.01, `Back restores the zoom too: ${back1.fov} vs ${panned.fov}`);
  assert(back1.entries === atM42.entries, 'Back never adds history');
  await page.evaluate(() => history.forward());
  // On a timeout, say what the entry held and where the view is (WebKit CI diagnosis).
  await settledAt(page, M42, 0.01, 'Forward to M42').catch(async (err) => {
    const d = await page.evaluate(() => ({ entry: history.state?.view?.sky ?? null, owner: window.__nav.owner.viewOwner(),
      at: [...window.__aladin.getRaDec(), window.__aladin.getFov()[0]] })).catch(() => null);
    throw new Error(`${err.message}; entry ${JSON.stringify(d)}`);
  });
  await waitFor(page, () => /Orion/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 3000, 'Forward brings the M42 panel back');
  await page.evaluate(() => history.go(-2));
  await settledAt(page, SGR, 0.01, 'Back to the start (Sgr A*)');
  await waitFor(page, () => document.getElementById('detail-panel').hidden, null, 3000, 'at the start nothing was selected: the panel closes');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('navigation: a drag on the sky stops a flight at once; nothing lands or snaps after it', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { geolocation: false });
  await navHooks(page);
  await watchToasts(page);
  // 1. "Show me something cool": the drag ends the flight, and its caption never shows.
  await page.click('#cool-btn');
  await waitFor(page, () => window.__nav.owner.viewOwner() === 'flight', null, 8000, 'a tour flight holds the view');
  await page.waitForTimeout(400); // well into the arc
  await page.mouse.move(300, 350);
  await page.mouse.down();
  const owner = await page.evaluate(() => window.__nav.owner.viewOwner());
  assert(owner === null, `the drag released the view at once (owner ${owner})`);
  const held = await skyNow(page);
  await page.waitForTimeout(600);
  await page.mouse.up();
  await page.waitForTimeout(5000); // past any landing and caption the flight would have had
  const after = await skyNow(page);
  assert(sepDeg(held, after) < 0.5 && Math.abs(after.fov / held.fov - 1) < 0.05,
    `the view stays where the hand stopped it: moved ${sepDeg(held, after).toFixed(3)} deg, fov ${held.fov.toFixed(2)} -> ${after.fov.toFixed(2)}`);
  const tours = await page.evaluate(async () => (await (await fetch('data/tours.json')).json()).destinations.map((t) => `${t.name} — `));
  const captions = (await toasts(page)).filter((t) => tours.some((p) => t.text.includes(p)));
  assert(captions.length === 0, `a cancelled flight shows no caption: ${JSON.stringify(captions)}`);
  // 2. A search flight (the engine's glide, then its zoom): the result says why it stopped, and the zoom never snaps in later.
  const r = await page.evaluate(async () => {
    const p = window.__nav.commands.dispatch({ type: 'sky.goto', payload: { raDeg: 83.8221, decDeg: -5.3911, fovDeg: 0.6 } });
    window.__flight = p;
    return window.__nav.owner.viewOwner();
  });
  assert(r === 'flight', `premise: the flight holds the view (${r})`);
  await page.waitForTimeout(300);
  await page.mouse.move(320, 330);
  await page.mouse.down();
  await page.mouse.up();
  const res = await page.evaluate(() => window.__flight);
  assert(res.status === 'superseded' && /moved the view yourself/.test(res.reason), `the result says so: ${JSON.stringify(res)}`);
  const stopped = await skyNow(page);
  await page.waitForTimeout(2000);
  const later = await skyNow(page);
  assert(Math.abs(later.fov - stopped.fov) / stopped.fov < 0.02, `no zoom snaps in after the flight stopped: ${stopped.fov.toFixed(2)} -> ${later.fov.toFixed(2)}`);
  assert(later.owner === null, 'nobody holds the view');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('navigation: select A then B while A is slow: A\'s late answer changes nothing', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { geolocation: false });
  await navHooks(page);
  await watchToasts(page);
  let asked = 0;
  // The name service answers A, slowly (4 s), with a real position.
  await page.route((u) => SESAME_HOST(new URL(u)), async (route) => {
    asked++;
    const name = decodeURIComponent(new URL(route.request().url()).search.slice(1));
    await new Promise((res) => setTimeout(res, 4000));
    await route.fulfill({ status: 200, headers: CORS, contentType: 'text/xml', body: sesameXml(name, 150.1, 2.2) }).catch(() => { /* page gone */ });
  });
  const start = await skyNow(page);
  // A: a name only the name service knows.
  await page.fill('#search-input', 'HD 86728');
  await page.press('#search-input', 'Enter');
  await waitFor(page, () => document.getElementById('search-form').getAttribute('aria-busy') === 'true', null, 3000, 'A is on the network');
  // B: picked from the suggestions while A is still out.
  await page.fill('#search-input', 'Orion Neb');
  await waitFor(page, () => [...document.querySelectorAll('#search-suggestions li')].some((l) => /Orion Nebula/.test(l.textContent || '')),
    null, 5000, 'B among the suggestions');
  await page.evaluate(() => [...document.querySelectorAll('#search-suggestions li')].find((l) => /Orion Nebula/.test(l.textContent || ''))
    .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })));
  await settledAt(page, M42, 0.05, 'B landed');
  await page.waitForTimeout(5000); // A's answer has arrived by now
  const end = await skyNow(page);
  assert(asked >= 1, `premise: A really went to the name service (${asked})`);
  assert(/Orion/.test(end.panel || ''), `the panel still shows B, got ${end.panel}`);
  assert(sepDeg(end, M42) < 0.05, `the view stays on B: ${end.ra.toFixed(3)}, ${end.dec.toFixed(3)}`);
  assert(end.entries === start.entries + 1, `only B made a history entry (${start.entries} -> ${end.entries})`);
  assert(!(await page.evaluate(() => document.getElementById('search-form').getAttribute('aria-busy'))), '"Searching…" is gone');
  const errs = (await toasts(page)).filter((t) => /error/.test(t.kind));
  assert(errs.length === 0, `A says nothing: ${JSON.stringify(errs)}`);
  // The same through the commands directly: a tap lookup overtaken by a close.
  const r = await page.evaluate(async () => {
    const { dispatch } = window.__nav.commands;
    const slow = dispatch({ type: 'search.run', payload: { query: 'HD 1234' } });
    await dispatch({ type: 'object.close' });
    return slow;
  });
  assert(r.status === 'superseded', `an overtaken search reports superseded: ${JSON.stringify(r)}`);
  await page.waitForTimeout(500);
  assert(await page.evaluate(() => document.getElementById('detail-panel').hidden), 'a closed panel stays closed when the late answer arrives');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('navigation: legacy links open as before; an address pasted into the open tab is applied, a hostile one ignored', async () => {
  // A band that left the rail, the inside view and no zoom: opens on 2MASS at the spot, inside.
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false, settle: 0, hash: '#ra=83.82200&dec=-5.39100&survey=P%2FNVSS&view=inside'
  });
  await navHooks(page);
  await waitForBand(page, 'P/2MASS/color', 15000, 'a removed band opens on 2MASS: ');
  const opened = await skyNow(page);
  assert(sepDeg(opened, M42) < 0.05, `at the linked spot: ${opened.ra.toFixed(3)}, ${opened.dec.toFixed(3)}`);
  assert(await page.evaluate(() => document.getElementById('view-toggle').getAttribute('aria-pressed') === 'true'), 'the inside view, as linked');
  await waitFor(page, () => /[#&]v=1(&|$)/.test(location.hash) && new URLSearchParams(location.hash.slice(1)).get('survey') === 'P/2MASS/color' &&
    new URLSearchParams(location.hash.slice(1)).get('view') === 'inside', null, 5000, 'the address is rewritten in the current format');
  // Pasted into the address bar of the open tab: applied through the dispatcher.
  const entries = (await skyNow(page)).entries;
  await page.evaluate(() => { location.hash = '#ra=10.68470&dec=41.26900&fov=8.000&survey=P%2FGaia%2Fcolor'; });
  await settledAt(page, M31, 0.01, 'the pasted link took effect');
  await waitForBand(page, 'P/Gaia/color', 15000, 'the pasted band: ');
  const pasted = await skyNow(page);
  assert(Math.abs(pasted.fov - 8) < 0.2, `the pasted zoom: ${pasted.fov}`);
  assert(pasted.entries === entries + 1, 'a pasted address is one entry, as the browser makes it');
  // Hostile or broken: nothing moves, nothing breaks.
  for (const h of ['#ra=NaN&dec=1', `#ra=1&dec=2&survey=${encodeURIComponent('<img src=x onerror=alert(1)>')}&pad=${'x'.repeat(3000)}`, '#ra=1e999&dec=0']) {
    await page.evaluate((x) => { location.hash = x; }, h);
    await page.waitForTimeout(500);
    const now = await skyNow(page);
    assert(sepDeg(now, M31) < 0.01, `${h.slice(0, 30)}…: the view did not move`);
  }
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
  // the highlight ring; the Sky Now step says what it needs and, truthfully,
  // what happens to the location (it is not "optional": Sky Now can't work
  // without it).
  await page.waitForSelector('#ui-guide', { timeout: 10000 });
  const welcome = await page.textContent('#ui-guide .guide-text');
  assert(/welcome/i.test(welcome), `first step should welcome, got: ${welcome}`);
  let sawLocationPromise = false;
  let ringShown = false;
  for (let i = 0; i < 5; i++) {
    await page.click('#ui-guide .guide-next');
    await page.waitForTimeout(250);
    const t = await page.textContent('#ui-guide .guide-text');
    if (/needs your location/i.test(t) && /11 km/.test(t) && /shared links reveal roughly where you are/.test(t)) sawLocationPromise = true;
    if (await page.evaluate(() => {
      const r = document.getElementById('guide-ring');
      return r && r.style.opacity === '1' && parseFloat(r.style.width) > 10;
    })) ringShown = true;
  }
  assert(sawLocationPromise, 'the Sky Now step must say it needs location, how it is rounded, and what the view reveals');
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

const hasDesi = (page) => page.evaluate(async () => {
  try { return (await fetch('data/desi_web.bin', { method: 'HEAD' })).ok; } catch (e) { return false; }
});
// Every 3-D scenario needs the real dataset: without it they would prove
// nothing, so they skip VISIBLY (counted, and failing the run) instead.
async function requireDesi(page, ctx) {
  if (await hasDesi(page)) return;
  await ctx.close();
  skip('data/desi_web.bin is missing: the 3-D mode cannot be exercised (the data pipeline publishes it)');
}

await scenario('cosmic web: 3-D mode enters and exits', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await requireDesi(page, ctx);
  await page.click('#dock-collapse');
  await page.waitForTimeout(700);
  // A missing, unreachable or damaged dataset is its own scenario below.
  await flipRow(page, 'Cosmic web 3-D');
  await page.waitForTimeout(3000);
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
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// ---- 3-D mode: orientation, chrome, memory, night vision ----
const cosmosDebug = (page) => page.evaluate(async () => (await import('./js/cosmos3d.js')).cosmosDebug());
const cosmosOn = (page) => page.waitForFunction(
  () => document.getElementById('cosmos-canvas')?.style.display === 'block', null, { timeout: 60000 });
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
  await requireDesi(page, ctx);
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
  assert(/real galaxy or quasar/.test(text) && /Earth at the centre/.test(text), 'the legend must say what a point is (galaxies AND quasars) and where Earth is');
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
  // A message during the visit (a long one, wrapping to three lines) must
  // not sit on the legend, nor on Back to the sky.
  await page.evaluate(async () => (await import('./js/toast.js')).showToast(
    'A long message that wraps onto three lines on a phone screen, the way a real failure message does here.', 'error', 30000));
  await page.waitForTimeout(500);
  const toastBox = await page.locator('.toast').boundingBox();
  assert(toastBox && !overlaps(toastBox, leg), `a toast must not cover the legend: toast ${JSON.stringify(toastBox)}, legend ${JSON.stringify(leg)}`);
  assert(!overlaps(toastBox, exit), `a toast must not cover Back to the sky: ${JSON.stringify(toastBox)}`);
  assert(!overlaps(toastBox, await page.locator('#cosmos-info').boundingBox()), 'a toast must not cover the legend control');
  // The same on a tablet and a desktop, where the legend is a centred card
  // and the toast's own corner may or may not reach it.
  for (const vp of [{ width: 820, height: 1180 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(500);
    const [t, l, e, i] = await Promise.all(['.toast', '#cosmos-legend', '#cosmos-exit', '#cosmos-info'].map((s) => page.locator(s).boundingBox()));
    assert(t && l && !overlaps(t, l), `${vp.width}x${vp.height}: a toast must not cover the legend: toast ${JSON.stringify(t)}, legend ${JSON.stringify(l)}`);
    assert(!overlaps(t, e) && !overlaps(t, i), `${vp.width}x${vp.height}: a toast must not cover Back to the sky or the legend control`);
    assert(t.y + t.height <= vp.height && t.x >= 0, `${vp.width}x${vp.height}: the toast must stay on screen: ${JSON.stringify(t)}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.click('.toast .toast-close');
  await page.waitForTimeout(400);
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
  await requireDesi(page, ctx);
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
  await requireDesi(page, ctx);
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
  // The test-only hooks are reachable by any page script: nothing it passes
  // may change the grace period except a sane number of milliseconds (NaN,
  // a negative or an overflowing delay is "now" to a timer; a string is
  // coerced; a huge one would keep the GPU memory). And the snapshot is a
  // copy: writing to it changes nothing.
  const hookProbe = await page.evaluate(async () => {
    const m = await import('./js/cosmos3d.js');
    for (const v of [NaN, -1, Infinity, 1e12, '0', null, undefined, {}, 2 ** 40]) m.setReleaseGrace(v);
    const snap = m.cosmosDebug();
    snap.active = false; snap.live = false; snap.uploads = -1;
    return m.cosmosDebug();
  });
  assert(hookProbe.active && hookProbe.live && hookProbe.uploads === u1, `writing to the debug snapshot must change nothing: ${JSON.stringify(hookProbe)}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1500);
  const held = await cosmosDebug(page);
  assert(held.live && held.releasePending, `stray setReleaseGrace values must be ignored: the GL session must outlive the exit by the grace period: ${JSON.stringify(held)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('cosmic web: red-light mode covers the 3-D view', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await requireDesi(page, ctx);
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
  // Dark adaptation: green and blue at most 15 % of red over the WHOLE
  // canvas (every lit pixel, the brightest included), measured with the
  // chrome hidden so only the canvas is on screen.
  const offRed = (img, x0 = 0, y0 = 0, w = img.w, h = img.h) => {
    let lit = 0, bad = 0, worst = null, brightest = null;
    const gr = [], br = [];
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const i = (y * img.w + x) * img.ch;
        const [r, g, b] = [img.data[i], img.data[i + 1], img.data[i + 2]];
        if (Math.max(r, g, b) <= 16) continue;   // black: no light to judge
        lit++;
        gr.push(g / Math.max(1, r)); br.push(b / Math.max(1, r));
        if (!brightest || r + g + b > brightest[0] + brightest[1] + brightest[2]) brightest = [r, g, b];
        if (g > 0.15 * r + 2 || b > 0.15 * r + 2) { bad++; if (!worst || g + b > worst[1] + worst[2]) worst = [r, g, b]; }
      }
    }
    const pct = (a, q) => (a.length ? Math.round(100 * a.sort((m, n) => m - n)[Math.min(a.length - 1, Math.floor(q * a.length))]) : null);
    return { lit, bad, worst, brightest, greenPct: { median: pct(gr, 0.5), max: pct(gr, 1) }, bluePct: { median: pct(br, 0.5), max: pct(br, 1) } };
  };
  await page.addStyleTag({ content: 'body > :not(#cosmos-canvas){ visibility: hidden !important; }' });
  await page.waitForTimeout(300);
  const whole = offRed(decodePng(await page.screenshot()));
  console.log(`      red mode, whole 3-D canvas: ${JSON.stringify(whole)}`);
  assert(whole.lit > 500, `premise: the 3-D canvas shows light to measure (${whole.lit} lit pixels)`);
  assert(whole.bad === 0, `red mode: ${whole.bad} of ${whole.lit} lit canvas pixels carry green or blue above 15 % of red, e.g. rgb(${whole.worst})`);
  // The legend's colour-key dots, the only colour its chrome carries.
  await page.evaluate(() => document.querySelector('style:last-of-type').remove());
  await page.click('#cosmos-info');
  await page.waitForTimeout(400);
  const shot = decodePng(await page.screenshot());
  for (const k of ['galaxy', 'quasar']) {
    const r = await page.locator(`#cosmos-legend .cosmos-dot-${k}`).boundingBox();
    const box = offRed(shot, Math.floor(r.x) - 2, Math.floor(r.y) - 2, Math.ceil(r.width) + 4, Math.ceil(r.height) + 4);
    console.log(`      red mode, ${k} key dot: ${JSON.stringify(box)}`);
    assert(box.lit > 4 && box.bad === 0, `red mode: the ${k} key dot shows green or blue light: ${JSON.stringify(box)}`);
  }
  // The sky's own chain (--red-filter), so the two views match. Compared
  // with the computed filter of an element that uses exactly
  // var(--red-filter) (the brand logo), so serialisation cannot differ.
  // (The key dots are set to that chain's red directly, unfiltered: their
  // pixels are judged above.)
  const filters = await page.evaluate(() => ({
    sky: getComputedStyle(document.querySelector('.brand-logo')).filter,
    canvas: getComputedStyle(document.getElementById('cosmos-canvas')).filter
  }));
  assert(/sepia/.test(filters.sky) && filters.canvas.startsWith(filters.sky),
    `the 3-D view must use the sky's red filter: ${JSON.stringify(filters)}`);
  await page.click('#redlight-toggle');
  await page.keyboard.press('Escape');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// The dock switch for the 3-D mode, as the person sees it.
const cosmosSwitch = (page) => page.evaluate(() => {
  const li = [...document.querySelectorAll('#layer-dock-list li')].find((el) => el.querySelector('.toggle-text')?.textContent === 'Cosmic web 3-D');
  return { checked: !!li?.querySelector('input').checked, loading: !!li?.classList.contains('loading') };
});

// Needs no dataset: every answer the server gives is scripted here.
await scenario('cosmic web: a missing file, no network or a damaged file each say so in plain words, and the next flip retries', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await watchToasts(page);
  await page.click('#dock-collapse');
  await page.waitForTimeout(500);
  let asked = 0;
  page.on('request', (r) => { if (/\/data\/desi_web\.bin$/.test(r.url())) asked++; });
  const failsWith = async (what, re) => {
    // Put the last message away: a repeat of the toast on screen only
    // extends its stay, so it would not be seen as said again.
    await page.evaluate(() => { document.querySelectorAll('.toast').forEach((t) => t.__dismiss?.()); });
    await page.waitForTimeout(600);
    await page.evaluate(() => { window.__toasts.length = 0; });
    const before = asked;
    await flipRow(page, 'Cosmic web 3-D');
    await waitFor(page, () => window.__toasts.some((t) => /error/.test(t.kind)), null, 30000, `the ${what} message`);
    const errs = (await toasts(page)).filter((t) => /error/.test(t.kind)).map((t) => t.text);
    assert(errs.length === 1 && re.test(errs[0]), `${what}: one plain message expected, got ${JSON.stringify(errs)}`);
    assert(!/pipeline|HTTP|\d{3}|Error|error|undefined|fetch|magic|varint|mismatch/.test(errs[0]), `${what}: no jargon or raw error text: "${errs[0]}"`);
    assert(asked > before, `${what}: the flip must ask for the file afresh, not reuse an earlier failure`);
    await waitFor(page, () => {
      const li = [...document.querySelectorAll('#layer-dock-list li')].find((el) => el.querySelector('.toggle-text')?.textContent === 'Cosmic web 3-D');
      return li && !li.querySelector('input').checked && !li.classList.contains('loading');
    }, null, 5000, `${what}: the switch returning to off`);
    return errs[0];
  };
  const said = {};
  // The file is not on the server.
  await ctx.route('**/data/desi_web.bin', (r) => r.fulfill({ status: 404, body: 'not found' }));
  said.missing = await failsWith('missing file', /isn.t on the server/);
  // Asked again: asked again, and the same answer.
  said.missing2 = await failsWith('missing file, second flip', /isn.t on the server/);
  await ctx.unroute('**/data/desi_web.bin');
  // The server is in trouble (not the file's fault, not the device's).
  await ctx.route('**/data/desi_web.bin', (r) => r.fulfill({ status: 503, body: 'busy' }));
  said.unreachable = await failsWith('server error', /couldn.t be downloaded just now/);
  await ctx.unroute('**/data/desi_web.bin');
  // A file that arrives but cannot be read.
  await ctx.route('**/data/desi_web.bin', (r) => r.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.from('this is not a cosmic-web file at all') }));
  said.damaged = await failsWith('damaged file', /damaged/);
  await ctx.unroute('**/data/desi_web.bin');
  // No network at all (counted by the browser's own failed request).
  await ctx.setOffline(true);
  said.offline = await failsWith('offline', /offline/);
  await ctx.setOffline(false);
  console.log(`      messages: ${JSON.stringify(said)}`);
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
// The map at rest with the web in: the first step of the web's files delivered (data.js state 'ready', or
// 'unavailable' when it is not there to draw), no decode at work and the loop asleep. "Asleep, no workers"
// alone is also true while meta.json or the web's first file is still in flight, before the web has ever
// been drawn: a starved runner read the light buffer then and found none.
const WEB_LAYERS = ['web_real', 'web_fill'];
async function mapSettledWithWeb(page, what, tries = 200) {
  let d;
  for (let i = 0; i < tries; i++) {
    d = await universeDebug(page);
    const web = WEB_LAYERS.map((id) => d.data?.layers?.[id]?.state);
    if (d.data && web.some(Boolean) && web.every((s) => s === undefined || s === 'ready' || s === 'unavailable') && !d.looping && d.workers === 0) return d;
    await page.waitForTimeout(150);
  }
  throw new Error(`${what}: the map never settled with the web in: ${JSON.stringify({ looping: d.looping, workers: d.workers, web: WEB_LAYERS.map((id) => d.data?.layers?.[id] ?? null), light: d.light })}`);
}
// The device's own offer of half-float render targets, asked of a fresh WebGL2 context (exposure.js lightTargetFormat).
const offersHalfFloat = (page) => page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  const yes = !!gl && !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return yes;
});
// A leg of a scenario this device cannot run (the rest of the scenario still runs and is checked):
// printed where it happens and counted in the summary.
const skippedLegs = [];
const skipLeg = (what) => { skippedLegs.push(what); console.log(`      skipped: ${what}`); };

await scenario('universe map: the GPU places lattice points and the edge within 0.01 px of an exact reference, 10^7 to 10^27 m', async () => {
  // A quick check at a few decades, foci and two orientations (one with every
  // back-vector component negative, where a floor()ed eye cell used to cost
  // pixels). The full proof (every decade, every layer type) is deferred.
  const { ctx, page } = await universeLab();
  const { rows, left } = await page.evaluate(async () => {
    const { createRenderer } = await import('./js/universe/gl.js');
    const { createProbe, sampleLattice } = await import('./js/universe/probe.js');
    const { frameState, FOCUS_PRECISION_FLOOR } = await import('./js/universe/camera.js');
    const { latticeSphere, SPHERE_LATTICE_RADIUS } = await import('./js/universe/geometry.js');
    const { SHELL_VERTEX } = await import('./js/universe/shaders/shell.js');
    const { AU_M, PC_M, MPC_M, EDGE_RADIUS_M } = await import('./js/universe/units.js');
    const renderer = createRenderer(document.getElementById('c'));
    const probe = createProbe(renderer);
    const viewport = { cssW: 390, cssH: 844 };
    const dir = (raDeg, decDeg, r) => { const a = raDeg * Math.PI / 180, b = decDeg * Math.PI / 180; return [r * Math.cos(b) * Math.cos(a), r * Math.cos(b) * Math.sin(a), r * Math.sin(b)]; };
    const sun = dir(250, -22.5, 0.985 * AU_M);
    const from = (o, v) => v.map((x, k) => x + o[k]);
    const foci = {
      'Earth': [0, 0, 0],
      'Proxima Centauri': from(sun, dir(217.4, -62.7, 1.302 * PC_M)),
      'a galaxy 9.8 billion light-years away': from(sun, dir(185, 32, 3000 * MPC_M)),
      'a point on the edge': dir(40, -50, EDGE_RADIUS_M)
    };
    const lattices = [
      { name: 'galaxy web, int16, 0.5 Mpc', bits: 16, centreM: sun, stepM: 0.5 * MPC_M },
      { name: 'nearby stars, int16, 0.004 pc', bits: 16, centreM: sun, stepM: 0.004 * PC_M },
      { name: 'whole universe, int32, 7 pc', bits: 32, centreM: [0, 0, 0], stepM: 2.1e17 }
    ];
    const poses = [[0.6, 0.3], [0.6 + Math.PI, -0.3]];
    const rows = [];
    for (const lat of lattices) {
      const max = lat.bits === 16 ? 32767 : 2147483647;
      for (const [where, nominal] of Object.entries(foci)) {
        const node = nominal.map((x, k) => Math.round((x - lat.centreM[k]) / lat.stepM));
        if (node.some((q) => Math.abs(q) > max * 0.99)) continue;
        const focus = node.map((q, k) => lat.centreM[k] + q * lat.stepM);
        const first = Math.max(7, Math.ceil(Math.log10(FOCUS_PRECISION_FLOOR * Math.hypot(...focus))));
        for (const logD of [first, 9, 11, 14, 17, 20, 23, 25, 27].filter((e) => e >= first)) {
          for (const [yaw, pitch] of poses) {
            const view = { focus, logD, yaw, pitch };
            const r = probe.lattice({ view, viewport, points: sampleLattice(frameState(view, viewport), lat), centreM: lat.centreM, stepM: lat.stepM });
            rows.push({ kind: lat.name, where, logD, yaw, inView: r.inView, maxErrorPx: r.maxErrorPx });
          }
        }
      }
    }
    // The edge and the afterglow: a lattice sphere through the shell's own vertex shader, focused on its surface.
    const sphere = latticeSphere();
    for (const [where, focus] of [['Earth', [0, 0, 0]], ['a point on the edge', dir(40, -50, EDGE_RADIUS_M)]]) {
      const first = Math.max(7, Math.ceil(Math.log10(FOCUS_PRECISION_FLOOR * Math.hypot(...focus))));
      for (const logD of [first, 20, 24, 26, 27].filter((e) => e >= first)) {
        for (const [yaw, pitch] of poses) {
          const r = probe.lattice({ view: { focus, logD, yaw, pitch }, viewport, points: sphere.points, components: 3, vertexSource: SHELL_VERTEX, attribute: 'aQ',
            centreM: [0, 0, 0], stepM: EDGE_RADIUS_M / SPHERE_LATTICE_RADIUS });
          rows.push({ kind: 'edge sphere', where, logD, yaw, inView: r.inView, maxErrorPx: r.maxErrorPx });
        }
      }
    }
    probe.dispose();
    const left = renderer.live();
    renderer.release();
    return { rows, left };
  });
  for (const r of rows) {
    const at = `${r.kind}, focus ${r.where}, d = 10^${r.logD} m, yaw ${r.yaw.toFixed(2)}`;
    if (r.kind !== 'edge sphere') assert(r.inView >= 1, `${at}: nothing in view to measure`);
    assert(r.maxErrorPx < 0.01, `${at}: ${r.maxErrorPx} px from the exact reference (${r.inView} points)`);
  }
  assert(rows.some((r) => r.kind === 'edge sphere' && r.where !== 'Earth' && r.inView > 0), 'the edge must be probed close to its surface');
  const worst = rows.reduce((a, b) => (b.maxErrorPx > a.maxErrorPx ? b : a));
  console.log(`      precision: ${rows.length} probes; worst ${worst.maxErrorPx.toExponential(2)} px (${worst.kind}, ${worst.where}, 10^${worst.logD} m)`);
  assert(left.buffers + left.vertexArrays + left.programs === 0, `the probe left GPU objects: ${JSON.stringify(left)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('cosmic web: a hung decoder or a stalled download never strands the switch, and off-then-on is a real retry', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  await requireDesi(page, ctx);
  await watchToasts(page);
  await page.click('#dock-collapse');
  await page.waitForTimeout(500);
  // A download that never finishes: the person gives up (off), the network
  // recovers, and the next flip must start a new download rather than wait
  // on the old one forever.
  const stalled = [];
  await ctx.route('**/data/desi_web.bin', (r) => { stalled.push(r); /* never answered */ });
  await flipRow(page, 'Cosmic web 3-D');
  await page.waitForTimeout(1500);
  assert(stalled.length === 1, `premise: the download is stalled (${stalled.length} requests held)`);
  await flipRow(page, 'Cosmic web 3-D'); // off
  await page.waitForTimeout(500);
  await ctx.unroute('**/data/desi_web.bin');
  await flipRow(page, 'Cosmic web 3-D'); // on again
  await waitFor(page, () => document.getElementById('cosmos-canvas')?.style.display === 'block', null, 60000,
    'the 3-D mode opening on the flip after a stalled download was abandoned');
  assert(!(await toasts(page)).some((t) => /error/.test(t.kind)), 'abandoning a download is not an error');
  // Leave, and let the GL session go at once, so the next visit is a whole
  // new load.
  await page.evaluate(async () => (await import('./js/cosmos3d.js')).setReleaseGrace(0));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  assert(!(await cosmosDebug(page)).live, 'premise: the GL session is released before the next visit');
  // A decoder Worker that never answers: abandoned after a timeout, the map
  // is decoded on the main thread instead, and the mode opens.
  await ctx.route('**/js/desiworker.js', (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: 'self.onmessage = () => {};' }));
  await page.evaluate(() => { window.__toasts.length = 0; });
  await flipRow(page, 'Cosmic web 3-D');
  await waitFor(page, () => document.getElementById('cosmos-canvas')?.style.display === 'block', null, 60000,
    'the 3-D mode opening after the hung worker is abandoned');
  const d = await cosmosDebug(page);
  assert(d.live && !d.decodedInWorker && d.pointCount > 500000, `the map must come from the main-thread fallback: ${JSON.stringify(d)}`);
  assert(!(await toasts(page)).some((t) => /error/.test(t.kind)), 'a fallback that works is silent');
  const sw = await cosmosSwitch(page);
  assert(sw.checked && !sw.loading, `the switch must read on, not loading: ${JSON.stringify(sw)}`);
  await page.keyboard.press('Escape');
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
  assert(r.statsAll.stars.bytes === 2 * 8 + 2 * 4, `a star holds its lattice record and one 4-byte attribute record (aligned for every GPU): ${JSON.stringify(r.statsAll.stars)}`);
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

await scenario('universe map: the web is drawn as light: half-float accumulation or the rgba8 fallback, measured exposure, asinh composite, kernel; simulated stays grey-violet', async () => {
  const { ctx, page } = await universeLab(2);
  const run = (format) => page.evaluate(async (format) => {
    const { createRenderer } = await import('./js/universe/gl.js');
    const { createLayerRegistry } = await import('./js/universe/layer.js');
    const { createPointLayer } = await import('./js/universe/layers/points.js');
    const { createCamera, project } = await import('./js/universe/camera.js');
    const { MPC_M } = await import('./js/universe/units.js');
    const { EXPOSURE_TARGET, POINT_LIGHT_MAX } = await import('./js/universe/exposure.js');
    // A fresh canvas for each run: the last one's context was given back.
    const old = document.getElementById('c');
    const canvas = old.cloneNode();
    old.replaceWith(canvas);
    const renderer = createRenderer(canvas, { hdrScale: 0.5, kernelCapPx: 6, lightFormat: format });
    const viewport = renderer.resize();
    const gl = renderer.gl;
    const layers = createLayerRegistry(renderer);
    const real = createPointLayer({ id: 'web_real', web: true });
    const fill = createPointLayer({ id: 'web_fill', web: true });
    layers.add(real); layers.add(fill);
    const lattice = { origin: 'SSB', centreM: [0, 0, 0], stepM: 0.5 * MPC_M };
    const base = [4000, -1500, 2200];
    // A seeded cloud of `n` points about a lattice node, `spread` steps across.
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const cloud = (centre, n, spread, cls) => {
      const p = new Int16Array(4 * n);
      for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) p[i * 4 + k] = k < 3 ? centre[k] + Math.round((rnd() + rnd() + rnd() - 1.5) * spread) : cls;
      return p;
    };
    const at = (q) => q.slice(0, 3).map((v) => v * 0.5 * MPC_M);
    const node = (dx, dy, dz) => [base[0] + dx, base[1] + dy, base[2] + dz];
    const SIM = 15 << 8;
    real.addPoints({ points: cloud(node(0, 0, 0), 4000, 3, 0), lattice, simulated: false });
    fill.addPoints({ points: cloud(node(0, 14, 0), 4000, 3, SIM), lattice, simulated: true });
    // A sparse set: 300 points hundreds of steps apart, so far apart that each sprite widens to the kernel cap,
    // and one of them alone in view.
    const sparse = cloud(node(0, -600, 0), 300, 300, 0);
    sparse.set([...node(0, 0, -16), 0], 0);
    real.addPoints({ points: sparse, lattice, simulated: false });
    const camera = createCamera();
    camera.set({ focus: at(node(0, 0, 0)), logD: Math.log10(40 * MPC_M), yaw: 0.6, pitch: 0.3 });
    const frame = () => {
      const fs = camera.frameState(viewport, { time: 0 });
      return { fs, plan: renderer.frame(fs, layers, { points: 1e7 }) };
    };
    // Draw until nothing is moving: uploads, arrival fades and the exposure's approach (frames, not a timer).
    // The pixels are read in the task of the frame that drew them (the drawing buffer is not preserved).
    const settle = async () => {
      let frames = 0;
      for (; frames < 400 && frame().plan.animating; frames++) await new Promise((r) => requestAnimationFrame(r));
      return { ...frame(), frames };
    };
    // The light the screen holds around a lattice node: a block of device px, less the background.
    const BACKGROUND = [3, 5, 16];
    const around = (fs, q, halfCss) => {
      const p = project(fs, at(q));
      const h = Math.round(halfCss * fs.dpr), x = Math.round(p.x * fs.dpr) - h, y = canvas.height - Math.round(p.y * fs.dpr) - h;
      const px = new Uint8Array(4 * (2 * h) * (2 * h));
      gl.readPixels(x, y, 2 * h, 2 * h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const sum = [0, 0, 0];
      let lit = 0, peak = 0;
      for (let i = 0; i < px.length; i += 4) {
        const c = [0, 1, 2].map((k) => Math.max(0, px[i + k] - BACKGROUND[k]));
        for (let k = 0; k < 3; k++) sum[k] += c[k];
        if (c[0] + c[1] + c[2] > 12) lit++;
        peak = Math.max(peak, px[i] + px[i + 1] + px[i + 2]);
      }
      return { sum, lit, peak };
    };
    const f1 = await settle();
    const light1 = renderer.light();
    const one = { cluster: around(f1.fs, node(0, 0, 0), 6), fill: around(f1.fs, node(0, 14, 0), 6) };
    // Four times the light in the same place (the same cloud three times more): the measured exposure brings it back.
    for (let i = 0; i < 3; i++) real.addPoints({ points: cloud(node(0, 0, 0), 4000, 3, 0), lattice, simulated: false });
    const f2 = await settle();
    const light2 = renderer.light();
    const four = { cluster: around(f2.fs, node(0, 0, 0), 6) };
    // Alone in view, the lone sparse point: the exposure brings it up to the cap, and its sprite is widened.
    camera.set({ focus: at(node(0, 0, -16)), logD: Math.log10(3 * MPC_M) });
    const f4 = await settle();
    one.lone = around(f4.fs, node(0, 0, -16), 6);
    camera.set({ focus: at(node(0, 0, 0)), logD: Math.log10(40 * MPC_M) });
    // Real data only, with the fill the only thing there is: no light pass at all, so no statistic.
    real.clear();
    fill.setRealOnly(true);
    const f3 = frame();
    const realOnly = { hdrWant: f3.plan.hdrWant, drawn: renderer.light().drawn, fillDrawn: layers.stats().web_fill.drawn };
    const live = renderer.live();
    const ext = !!gl.getExtension('EXT_color_buffer_float');
    layers.dispose();
    renderer.release();
    return { format: light1.format, light1, light2, one, four, realOnly, live, target: EXPOSURE_TARGET, max: POINT_LIGHT_MAX, ext,
      frames: [f1.frames, f2.frames] };
  }, format);
  const sum = (c) => c[0] + c[1] + c[2];
  for (const format of ['auto', 'rgba8']) {
    const r = await run(format);
    assert(r.frames.every((n) => n < 400), `the loop must be allowed to sleep once the exposure is measured and settled: ${r.frames}`);
    console.log(`      ${format}: ${JSON.stringify({ format: r.format, frames: r.frames, l1: r.light1, l2: r.light2, cluster: [sum(r.one.cluster.sum), sum(r.four.cluster.sum)], fill: r.one.fill.sum, lone: r.one.lone })}`);
    if (format === 'rgba8') assert(r.format === 'rgba8', `the fallback must be what it says: ${r.format}`);
    else assert(r.format === (r.ext ? 'rgba16f' : 'rgba8'), `half floats where the device renders into them: ${r.format}, EXT_color_buffer_float ${r.ext}`);
    // Measured: the statistic sits at the target (or the exposure is at a bound), and four times the light is taken back.
    for (const l of [r.light1, r.light2]) {
      assert(l.measurements > 0 && l.drawn, `the exposure must be measured from the frame: ${JSON.stringify(l)}`);
      const at = l.exposure * l.statistic / r.target;
      assert(Math.abs(at - 1) < 0.15 || l.exposure >= r.max * 0.99, `the statistic must sit at the target: exposure x statistic / target = ${at} (${JSON.stringify(l)})`);
    }
    assert(r.light2.exposure < r.light1.exposure / 2.5, `four times the points must lower the light per point: ${r.light1.exposure} -> ${r.light2.exposure}`);
    const ratio = sum(r.four.cluster.sum) / sum(r.one.cluster.sum);
    // (8-bit accumulation rounds every faint addition: the fallback keeps working, less exactly.)
    assert(ratio > (format === 'rgba8' ? 0.5 : 0.75) && ratio < 1.35, `the measured exposure must keep the cluster's brightness: ${ratio}`);
    // Tone-mapped, not clipped: the cluster's core is not a block of white.
    assert(r.four.cluster.peak < 3 * 250, `the cluster's core must not burn: peak ${r.four.cluster.peak}`);
    // Colour survives the composite: measured warm, simulated grey-violet (never quasar blue), dimmer.
    const c = r.one.cluster.sum, s = r.one.fill.sum;
    assert(sum(c) > 300 && c[0] > 1.2 * c[2], `the measured cluster must be warm: ${c}`);
    assert(sum(s) > 100 && s[2] > s[0] && s[2] > s[1] && s[2] < 1.45 * s[0], `the fill must be grey-violet: ${s}`);
    assert(sum(s) < sum(c), `the fill must be dimmer than measured galaxies: ${s} vs ${c}`);
    // The kernel: a lone point among sparse ones is widened (to the 6 px cap: 12 device px across).
    if (format !== 'rgba8') assert(r.one.lone.lit >= 40, `a sparse point's sprite must widen with the spacing: ${JSON.stringify(r.one.lone)}`);
    assert(r.realOnly.hdrWant === 0 && !r.realOnly.drawn && r.realOnly.fillDrawn === 0, `"Real data only" with only the fill in view: no light pass: ${JSON.stringify(r.realOnly)}`);
    assert(r.live.targets === 1, `the light pipeline's targets are the renderer's own: ${JSON.stringify(r.live)}`);
  }
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: the GPU twins of H8 (brightness from the eye), H1 (true-size glow, same surface brightness), H9 and H7 match handover.js', async () => {
  const { ctx, page } = await universeLab();
  const r = await page.evaluate(async () => {
    const { createRenderer } = await import('./js/universe/gl.js');
    const { frameState } = await import('./js/universe/camera.js');
    const { pointsVertex, STAR_APPEARANCE, GALAXY_APPEARANCE } = await import('./js/universe/shaders/points.js');
    const { FRAGMENT_HEAD } = await import('./js/universe/shaders/chunks.js');
    const H = await import('./js/universe/handover.js');
    const { PC_M, MPC_M } = await import('./js/universe/units.js');
    const renderer = createRenderer(document.getElementById('c'));
    const viewport = renderer.resize();
    const gl = renderer.gl;
    const NO_FRAGMENT = `${FRAGMENT_HEAD}out vec4 o;\nvoid main() { o = vec4(0.0); }\n`;
    // Run a point program's real vertex shader, through the renderer's real
    // uniform path, and capture what it hands the rasteriser.
    function capture(appearance, { view, points, stepM, attrs, attrMin, attrScale, attrMissing, uniforms = {}, hole = [0, 0, 0, 0] }) {
      const program = renderer.program(pointsVertex(appearance), NO_FRAGMENT, { feedback: ['vLight', 'gl_PointSize'] });
      const fs = frameState(view, viewport);
      const n = points.length / 4;
      gl.useProgram(program.handle);
      renderer.bindFrame(program, fs);
      renderer.bindLattice(program, fs, [0, 0, 0], stepM);
      const u = program.uniforms;
      gl.uniform1f(u.uPointPx, 1.6); gl.uniform1f(u.uHalfViewPx ?? null, fs.cssH / 2); gl.uniform1f(u.uMaxPointPx ?? null, 4096);
      gl.uniform1f(u.uLight, 1); gl.uniform4fv(u.uHole, hole);
      for (const [k, v] of Object.entries(uniforms)) gl.uniform1f(u[k] ?? null, v);
      gl.uniform4fv(u.uAttrMin, attrMin); gl.uniform4fv(u.uAttrScale, attrScale); gl.uniform4fv(u.uAttrMissing, attrMissing);
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      renderer.buffer(gl.ARRAY_BUFFER, points);
      gl.enableVertexAttribArray(program.attributes.aPoint);
      gl.vertexAttribIPointer(program.attributes.aPoint, 4, gl.INT, 0, 0);
      renderer.buffer(gl.ARRAY_BUFFER, attrs);
      gl.enableVertexAttribArray(program.attributes.aAttr);
      gl.vertexAttribPointer(program.attributes.aAttr, 2, gl.UNSIGNED_BYTE, true, 0, 0);
      const outs = [new Float32Array(n * 3), new Float32Array(n)].map((a) => ({ a, b: renderer.buffer(gl.TRANSFORM_FEEDBACK_BUFFER, a, gl.STREAM_READ) }));
      const tf = gl.createTransformFeedback();
      gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, tf);
      outs.forEach((o, i) => gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, i, o.b));
      gl.enable(gl.RASTERIZER_DISCARD);
      gl.beginTransformFeedback(gl.POINTS);
      gl.drawArrays(gl.POINTS, 0, n);
      gl.endTransformFeedback();
      gl.disable(gl.RASTERIZER_DISCARD);
      gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
      outs.forEach((o, i) => {
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, i, null);
        gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, o.b);
        gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, o.a);
      });
      gl.deleteTransformFeedback(tf);
      gl.bindVertexArray(null);
      return { fs, light: [...outs[0].a].filter((_, i) => i % 3 === 0), size: [...outs[1].a] };
    }
    const out = {};
    // H8: white stars (colour index not measured) of one absolute magnitude
    // at 1.3 to 120 pc along +X, seen from Earth (the naked-eye exposure) and
    // from 10^18.6 m (a deeper one), against the CPU rule.
    const step = 0.004 * PC_M, distPc = [1.3, 4, 12, 30, 60, 120];
    const pts = Int32Array.from(distPc.flatMap((p) => [Math.round(p * PC_M / step), 0, 0, 4]));
    const absBin = Math.round((1.5 + 5) / 25 * 255);
    const starAttrs = Uint8Array.from(distPc.flatMap(() => [absBin, 255]));
    const starMag = -5 + absBin * 25 / 255;
    out.stars = [];
    for (const logD of [7.5, 18.6]) {
      const view = { focus: [0, 0, 0], logD, yaw: Math.PI, pitch: 0 };   // the eye on -X, looking along +X
      const c = capture(STAR_APPEARANCE, { view, points: pts, stepM: step, attrs: starAttrs,
        attrMin: [-5, -0.5, 0, 0], attrScale: [25 / 255, 5 / 254, 0, 0], attrMissing: [-1, 255, -1, -1] });
      distPc.forEach((p, i) => {
        const eyeDist = Math.round(p * PC_M / step) * step + 10 ** logD;
        const cpu = H.apparentLight(starMag, eyeDist, H.magLimit(10 ** logD));
        out.stars.push({ logD, p, gpu: c.light[i], cpu, size: c.size[i], cpuSize: 1.6 * H.apparentSizeScale(cpu) });
      });
    }
    // H1 and surface brightness: a galaxy of M_V -18 with a 2 kpc glow radius,
    // seen from 20 and 40 kpc: drawn at its true size, same brightness per pixel.
    const g = Int32Array.from([0, 0, 0, 0]);
    const gAttrs = Uint8Array.from([Math.round((-18 + 24) / 26 * 254), Math.round(Math.log10(2000) / 5 * 254)]);
    const rPc = 10 ** (gAttrs[1] * 5 / 254);
    const gScale = { attrMin: [-24, 0, 0, 0], attrScale: [26 / 254, 5 / 254, 0, 0], attrMissing: [255, 255, -1, -1] };
    // One camera (one exposure), 20 kpc from the first copy; the second copy is 20 kpc farther along the view.
    const gc = capture(GALAXY_APPEARANCE, { view: { focus: [0, 0, 0], logD: Math.log10(20000 * PC_M), yaw: Math.PI, pitch: 0 },
      points: Int32Array.from([0, 0, 0, 0, 20000, 0, 0, 0]), stepM: PC_M, attrs: Uint8Array.from([...gAttrs, ...gAttrs]), ...gScale, uniforms: { uCensus: 0, uCensusLight: 0 } });
    out.glow = [20, 40].map((kpc, i) => ({ kpc, light: gc.light[i], size: gc.size[i], expectSize: 2 * rPc / (kpc * 1000) * gc.fs.fy * gc.fs.cssH / 2 }));
    // H9 at the census end: the light is exactly uCensusLight (times the warm galaxy colour, red 0xfa).
    out.census = capture(GALAXY_APPEARANCE, { view: { focus: [0, 0, 0], logD: 22, yaw: 0, pitch: 0 }, points: g, stepM: PC_M, attrs: gAttrs, ...gScale,
      uniforms: { uCensus: 1, uCensusLight: 0.123 } }).light[0];
    // H7: of two galaxies 5 and 20 Mpc out, a 13 Mpc hole about Earth removes the first only.
    const two = Int32Array.from([5e6, 0, 0, 0, 2e7, 0, 0, 0]);
    const hv = { focus: [0, 0, 0], logD: 24.5, yaw: 0.3, pitch: 0.1 };
    out.hole = capture(GALAXY_APPEARANCE, { view: hv, points: two, stepM: PC_M, attrs: Uint8Array.from([0, 255, 0, 255]), ...gScale,
      uniforms: { uCensus: 1, uCensusLight: 0.5 }, hole: H.holeUniform(frameState(hv, viewport), { centreM: [0, 0, 0], radiusM: 13 * MPC_M }) }).light;
    return out;
  });
  for (const s of r.stars) {
    assert(Math.abs(s.gpu - s.cpu) < 2e-3, `H8 twin at 10^${s.logD} m, ${s.p} pc: GPU ${s.gpu} vs CPU ${s.cpu}`);
    assert(Math.abs(s.size - s.cpuSize) < 1e-3, `H8 dot size at 10^${s.logD} m, ${s.p} pc: GPU ${s.size} vs CPU ${s.cpuSize}`);
  }
  assert(r.stars.some((s) => s.cpu > 0.5) && r.stars.some((s) => s.cpu === 0) && r.stars.some((s) => s.cpu > 0.05 && s.cpu < 0.95), `the cases span the range: ${JSON.stringify(r.stars)}`);
  for (const g of r.glow) assert(Math.abs(g.size / g.expectSize - 1) < 0.02, `H1: the glow is drawn at its true size: ${JSON.stringify(g)}`);
  assert(r.glow[0].light > 0.05 && Math.abs(r.glow[0].light - r.glow[1].light) < 2e-3, `surface brightness is the same at twice the distance: ${JSON.stringify(r.glow)}`);
  assert(Math.abs(r.census - 0.123 * 0xfa / 255) < 1e-4, `H9: at the census end a galaxy carries the web's light: ${r.census}`);
  assert(r.hole[0] === 0 && r.hole[1] > 0, `H7: the galaxy inside the sphere is masked, the one outside is not: ${r.hole}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: a point layer\'s dot carries the light its size says, 4 to 32 px', async () => {
  // The Local Group reads far dimmer on WebKit than on Chromium, the brightest (largest) dots most. This draws
  // dots of one constant light at four sizes through the real point layer and sums each dot's light: for the
  // Gaussian sprite of POINTS_FRAGMENT that total is light x (size/2)^2 x pi (1 - e^-3) / 3, on any engine.
  const { ctx, page } = await universeLab();
  const r = await page.evaluate(async () => {
    const { createRenderer } = await import('./js/universe/gl.js');
    const { createLayerRegistry } = await import('./js/universe/layer.js');
    const { createPointLayer } = await import('./js/universe/layers/points.js');
    const { GALAXY_APPEARANCE } = await import('./js/universe/shaders/points.js');
    const { frameState, project } = await import('./js/universe/camera.js');
    const { PC_M } = await import('./js/universe/units.js');
    const canvas = document.getElementById('c');
    const renderer = createRenderer(canvas);
    const viewport = renderer.resize();
    const layers = createLayerRegistry(renderer);
    // Census light only (H9 weight 1): every dot carries exactly 0.5, whatever its size.
    const layer = layers.add(createPointLayer({ id: 'dots', appearance: GALAXY_APPEARANCE, uniforms: () => ({ uCensus: 1, uCensusLight: 0.5 }) }));
    const view = { focus: [0, 0, 0], logD: Math.log10(1e5 * PC_M), yaw: 0, pitch: 0 };
    const fs = frameState(view, viewport);
    const pxPerPc = fs.fy * fs.cssH / 2 / 1e5;               // at depth 1
    const sizes = [4, 8, 16, 32];
    // Dots along the screen's horizontal, 60 px apart, each with a glow radius giving that diameter.
    const pts = [], abs = [], rad = [];
    sizes.forEach((px, i) => {
      const xPc = (i - 1.5) * 60 / pxPerPc;
      pts.push(...fs.right.map((c) => Math.round(c * xPc)), 0);
      abs.push(0);
      rad.push(Math.round(Math.log10(px / 2 / pxPerPc) / 5 * 254));
    });
    layer.addPoints({ points: Int32Array.from(pts), simulated: false, lattice: { origin: 'SSB', centreM: [0, 0, 0], stepM: PC_M },
      attrs: { abs_mag: Uint8Array.from(abs), log_glow_radius_pc: Uint8Array.from(rad) },
      attrScales: { abs_mag: { min: -24, max: 2, max_bin: 254, missing: 255 }, log_glow_radius_pc: { min: 0, max: 5, max_bin: 254, missing: 255 } } });
    // Points reach the GPU in the frames after they are added, and fade in from then.
    renderer.frame(frameState(view, viewport, {}), layers, { points: 1e6 });
    await new Promise((res) => setTimeout(res, 500));    // past the arrival fade
    const fs2 = frameState(view, viewport, {});
    renderer.frame(fs2, layers, { points: 1e6 });
    const gl = renderer.gl;
    const out = sizes.map((px, i) => {
      const xPc = (i - 1.5) * 60 / pxPerPc;
      const p = project(fs2, fs.right.map((c) => Math.round(c * xPc) * PC_M));
      const half = Math.ceil(px * fs2.dpr / 2) + 2;
      const x = Math.round(p.x * fs2.dpr) - half, y = Math.round((fs2.cssH - p.y) * fs2.dpr) - half;
      const block = new Uint8Array(4 * (2 * half) * (2 * half));
      gl.readPixels(x, y, 2 * half, 2 * half, gl.RGBA, gl.UNSIGNED_BYTE, block);
      let sum = 0;
      for (let k = 0; k < block.length; k += 4) sum += block[k] - Math.round(0.012 * 255);   // less the clear colour
      const expected = 0.5 * 0xfa * (px * fs2.dpr / 2) ** 2 * Math.PI * (1 - Math.exp(-3)) / 3;
      return { px, ratio: +(sum / expected).toFixed(3) };
    });
    return { out, range: [...gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)] };
  });
  console.log(`      dot light, measured / expected: ${JSON.stringify(r)}`);
  for (const d of r.out) assert(d.ratio > 0.8 && d.ratio < 1.2, `a ${d.px} px dot must carry the light its size says: ${JSON.stringify(r)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// The map's data: universe/meta.json and its build directory are served from
// the data foundation's fixture build (tests/fixtures/universe/), the same
// way the live site serves a real build from universe/.
// Only the data folder at the site root: a glob such as '**/universe/**'
// would also swallow the engine's own modules under js/universe/.
const routeUniverseFixtureAt = (dir) => (ctx) => ctx.route((url) => url.pathname.startsWith('/universe/'), async (route) => {
  const rel = new URL(route.request().url()).pathname.slice('/universe/'.length);
  try {
    // UNIVERSE_DATA_DIR serves another build in place of the fixture (an engineer looking at real data); never set in CI.
    const body = await readFile(path.join(process.env.UNIVERSE_DATA_DIR || path.join(ROOT, dir), rel));
    await route.fulfill({ body, contentType: rel.endsWith('.json') ? 'application/json' : 'application/octet-stream' });
  } catch (err) {
    await route.fulfill({ status: 404, body: 'not found' });
  }
});
// The galaxy models' fixture (tests/fixtures/universe-galaxy: the whole fixture plus their four layers).
const routeUniverseFixture = routeUniverseFixtureAt('tests/fixtures/universe');

// The map alone in a blank page (no sky engine), on the fixture build, as a given device.
async function mapLab(device) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', ...device });
  await ctx.route('**/map-lab.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="css/style.css"><body style="margin:0;background:#000"><div id="toast-container"></div>' }));
  await routeUniverseFixture(ctx);
  const page = await ctx.newPage();
  lastPage = page;
  page.__errors = [];
  page.__console = [];
  page.on('pageerror', (e) => page.__errors.push(e.message));
  page.on('console', (m) => { page.__console.push(`[${m.type()}] ${m.text()}`.slice(0, 300)); });
  const requests = [];
  page.on('request', (q) => { if (/\/universe\/u-/.test(q.url())) requests.push(new URL(q.url()).pathname.split('/').pop()); });
  await page.goto(`${baseURL}/map-lab.html`);
  await page.evaluate(async () => { window.__map = await import('./js/universe/mode.js'); await window.__map.setUniverseMap(true); });
  const debug = () => page.evaluate(() => window.__map.universeDebug());
  const until = async (cond, what, ms = 30000) => {
    let d;
    for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(200)) if (cond(d = await debug())) return d;
    throw new Error(`${what}: ${JSON.stringify({ state: d?.state, live: d?.live, lost: d?.contextsLost, tier: d?.tier, data: d?.data, layers: d?.layers?.web_real, workers: d?.workers, budget: d?.budget })} ${page.__errors.join("; ")} ${page.__console.slice(-5).join(" ")}`);
  };
  return { ctx, page, debug, until, requests };
}
const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  tablet: { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }
};

await scenario('universe map: loading in stages: the tier is the device, files decode in workers that end with the load, chunks draw within the budget', async () => {
  const { BUDGETS } = await import('../../js/universe/tiers.js');
  const fixture = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
  const fractionOf = Object.fromEntries(fixture.files.map((f) => [f.path.split('/').pop(), f.fraction]));
  for (const [name, device] of Object.entries(DEVICES)) {
    // Playwright emulates a phone or tablet (isMobile, a coarse pointer) on Chromium only; elsewhere the desktop runs.
    if (device.isMobile && ENGINE !== 'chromium') { noteOtherWay(`the ${name} tier by device emulation (Chromium only)`); continue; }
    const { ctx, page, until, requests } = await mapLab(device);
    const d = await until((x) => x.data && x.data.layers.web_real?.state === 'ready' && x.data.waiting === 0 && x.data.loadedBytes >= x.data.totalBytes && x.workers === 0 && x.layers.web_real.drawn > 0,
      `${name}: the load must finish, draw, and end its workers`);
    const b = BUDGETS[name];
    assert(d.tier === name, `the tier must follow the device: ${name} -> ${d.tier}`);
    assert(d.budget.points === b.pointsAtRest || (b.pointsAtRest === Infinity && d.budget.points === null), `at rest the frame may draw the tier's budget: ${JSON.stringify(d.budget)}`);
    assert(d.light.size[0] === Math.round(device.viewport.width * (device.deviceScaleFactor || 1) * b.hdrScale), `the light buffer is at the tier's scale: ${d.light.size}`);
    // Never beyond the device's sampling fraction (fill on: the fill's own fraction binds the real web too).
    const web = requests.filter((f) => /^web_/.test(f));
    assert(web.length > 0 && web.every((f) => fractionOf[f] && fractionOf[f][1] <= b.fraction + 1e-9), `${name} fetched web files beyond f = ${b.fraction}: ${web}`);
    assert(d.layers.web_real.chunks >= 2, `files arrive as chunks: ${JSON.stringify(d.layers.web_real)}`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
    console.log(`      ${name}: tier ${d.tier}, f ${d.data.layers.web_real.fraction}, budget ${d.budget.points}, light ${d.light.size}, web files ${web.join(' ')}`);
    await ctx.close();
  }
});

await scenario('universe map: the governor lowers the point budget under forced slow frames; a lost context rebuilds one tier lower, once; three visits leak nothing', async () => {
  const device = ENGINE === 'chromium' ? DEVICES.tablet : DEVICES.desktop;
  const { ctx, page, debug, until } = await mapLab(device);
  await until((x) => x.layers.web_real?.drawn > 0 && x.workers === 0, 'the web must load');
  const tier0 = (await debug()).tier;
  // GOVERNOR_THROTTLE=6 (off by default; Chromium only, through CDP) slows the CPU during the slow
  // frames, the way a software-rendered device draws them (220-290 ms each): the governor must hear those too.
  const throttle = Number(process.env.GOVERNOR_THROTTLE) || 0;
  let cdp = null;
  if (throttle > 1 && ENGINE === 'chromium') {
    cdp = await ctx.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    console.log(`      CPU throttled ${throttle}x for the slow frames`);
  } else if (throttle > 1) console.log(`      GOVERNOR_THROTTLE ignored on ${ENGINE} (Chromium only)`);
  // 30 ms frames while the view turns, for two seconds: the 90th percentile is over 22 ms, so the budget shrinks.
  const frames = await page.evaluate(async () => {
    window.__map.setFrameDelay(30);
    const start = performance.now();
    let n = 0;
    while (performance.now() - start < 2200) {
      const v = window.__map.universeDebug().view;
      window.__map.universeSetView({ yaw: v.yaw + 0.01 });
      await new Promise((r) => requestAnimationFrame(r));
      n++;
    }
    window.__map.setFrameDelay(0);
    return n;
  });
  if (cdp) { await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }); await cdp.detach(); }
  const slow = await debug();
  assert(slow.budget.scale < 1, `slow frames must lower the budget: ${JSON.stringify(slow.budget)}`);
  console.log(`      governor after 2.2 s of 30 ms frames (${frames} frames): ${JSON.stringify(slow.budget)}`);
  // A lost context while the map is open: rebuilt one tier down, and the data comes back.
  await page.evaluate(() => document.getElementById('cosmos-canvas').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
  const lower = await until((x) => x.contextsLost === 1 && x.state === 'on' && x.layers.web_real?.drawn > 0, 'the map must come back one tier lower');
  const expected = { desktop: 'tablet', tablet: 'phone' }[tier0];
  assert(lower.tier === expected, `one tier lower: ${tier0} -> ${lower.tier}`);
  assert(/lower detail/.test(await page.evaluate(() => document.getElementById('toast-container').textContent)), 'the person is told the map was reloaded at lower detail');
  // A second loss gives up: back to the sky.
  await page.evaluate(() => document.getElementById('cosmos-canvas').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
  await until((x) => x.contextsLost === 2 && x.state === 'off' && !x.live, 'a second loss must leave the map');
  // Three visits: nothing left behind (canvas, GPU session, workers).
  await page.evaluate(() => window.__map.setReleaseGrace(100));
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.__map.setUniverseMap(true));
    await until((x) => x.layers.web_real?.drawn > 0 && x.workers === 0, `visit ${i + 1} must draw the web`);
    await page.evaluate(() => window.__map.setUniverseMap(false));
    await until((x) => !x.live && x.workers === 0, `visit ${i + 1} must give everything back`, 5000);
  }
  const left = await page.evaluate(() => ({ canvases: document.querySelectorAll('canvas').length, d: window.__map.universeDebug() }));
  assert(left.canvases === 0 && !left.d.gpu && left.d.workers === 0 && left.d.releases >= 3, `three visits must leak nothing: ${JSON.stringify({ canvases: left.canvases, gpu: left.d.gpu, workers: left.d.workers, releases: left.d.releases })}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: the Slice switch thins the focal slab and "Real data only" hides the fill; the exposure is measured again after each', async () => {
  const { ctx, page, debug, until } = await mapLab(DEVICES.desktop);
  await until((x) => x.layers.web_real?.drawn > 0 && x.layers.web_fill?.drawn > 0 && x.workers === 0 && !x.looping, 'the web and the fill must draw');
  await page.evaluate(() => window.__map.universeSetView({ focus: [0, 0, 0], logD: 25.3 }));
  await until((x) => !x.looping, 'the view must settle');
  const sumOf = () => page.evaluate(() => { const r = window.__map.universeReadPixels(); const b = atob(r.data); let n = 0; for (let i = 0; i < b.length; i += 4) n += b.charCodeAt(i) + b.charCodeAt(i + 1) + b.charCodeAt(i + 2); return n; });
  const before = { d: await debug(), sum: await sumOf() };
  await page.click('#cosmos-legend button:has-text("Slice")');
  const sliced = await until((x) => x.switches.slice && !x.looping && x.light.measurements > before.d.light.measurements, 'Slice must be measured again');
  const afterSlice = await sumOf();
  assert(await page.evaluate(() => document.querySelector('#cosmos-legend button[aria-pressed="true"]')?.textContent) === 'Slice', 'the switch shows its state');
  assert(Math.abs(afterSlice - before.sum) > 0.02 * before.sum, `Slice must change what is drawn: ${before.sum} -> ${afterSlice}`);
  await page.click('#cosmos-legend button:has-text("Real data only")');
  const real = await until((x) => x.switches.realOnly && !x.looping && x.layers.web_fill.drawn === 0, '"Real data only" must hide the fill');
  assert(real.layers.web_real.drawn > 0, 'measured points stay');
  console.log(`      exposure: ${before.d.light.exposure.toFixed(4)} -> Slice ${sliced.light.exposure.toFixed(4)} -> real only ${real.light.exposure.toFixed(4)}; pixels ${before.sum} -> ${afterSlice}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: the 8-bit fallback matches half-float brightness at every scale, the Solar System to the whole universe', async () => {
  // Without half-float targets the web's light adds into an 8-bit buffer. Plain rounding dropped every write under
  // half a step, so a wide sprite's edges, and at a low exposure whole sprites, added nothing: a view entered from
  // the whole universe kept its exposure (an empty read was taken for an empty view) and the cosmic web at 10^25.75 m
  // drew an eighth of its light. The bound on the frame's total light (r + g + b over every pixel): 5%. The exposure
  // settles within EXPOSURE_SETTLED (2%) of its target on either path and the dither's noise averages out over the
  // frame (Chromium: within 0.4% at every scale); WebKit's half-float statistic reads about 10% under its own 8-bit
  // one and both of Chromium's at 10^25.75 m and 10^27 m, which the tone map turns into up to 3% of light. Before the
  // fix the frames differed by 7% (10^27 m), 20% (10^22.75 m) and 87% (10^25.75 m).
  const BOUND = 0.05;
  const SCALES = [12.85, 17.3, 20.9, 22.75, 25.75, 27.0];
  const rows = {};
  for (const format of ['rgba16f', 'rgba8']) {
    const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 390, height: 844 }, beforeGoto: async (c) => {
      if (format === 'rgba8') {
        await c.addInitScript(() => {
          const get = WebGL2RenderingContext.prototype.getExtension;
          WebGL2RenderingContext.prototype.getExtension = function (name) { return /color_buffer_(half_)?float/i.test(name) ? null : get.call(this, name); };
        });
      }
    } });
    await cosmosOn(page);
    // The half-float leg needs a device that renders into half floats; without them the 8-bit leg still runs.
    if (format === 'rgba16f' && !(await offersHalfFloat(page))) {
      skipLeg('the 8-bit fallback\'s half-float reference: no half-float here');
      await ctx.close();
      continue;
    }
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    // The light buffer is made the first time the web is drawn, in the format kept for the session. On
    // the whole universe the map opens on, the web is always in view: there the leg's format is settled
    // (from 10^12.85 m the web may not be drawn at all, and on a starved runner the views below were
    // reached before the web had loaded, leaving no light buffer to read).
    const opening = await mapSettledWithWeb(page, `${format}: the opening view settles`);
    assert(opening.light?.format === format, `${format}: the light buffer is ${format} as asked, on the opening view: ${JSON.stringify(opening.light)}`);
    // In order from the whole universe the map opens on: each view is entered with the last one's exposure.
    for (const logD of SCALES) {
      await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v), { focus: [0, 0, 0], logD, yaw: 0.6, pitch: 0.5 });
      await mapSettledWithWeb(page, `${format}: the view at 10^${logD} m settles`);
      const r = await page.evaluate(async () => {
        const m = await import('./js/universe/mode.js');
        const img = m.universeReadPixels(null), b = atob(img.data);
        let sum = 0;
        for (let i = 0; i < b.length; i += 4) sum += b.charCodeAt(i) + b.charCodeAt(i + 1) + b.charCodeAt(i + 2);
        return { sum, light: m.universeDebug().light };
      });
      assert(r.light?.format === format, `the light buffer is ${format} as asked: ${JSON.stringify(r.light)}`);
      (rows[logD] ??= {})[format] = { exposure: +r.light.exposure.toPrecision(4), target: +(r.light.target ?? 0).toPrecision(4), statistic: +(r.light.statistic ?? 0).toPrecision(4), sum: r.sum };
    }
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
    await ctx.close();
  }
  if (!rows[SCALES[0]].rgba16f) return;
  const off = [];
  for (const logD of SCALES) {
    const { rgba16f: h, rgba8: e } = rows[logD];
    off.push([logD, (e.sum - h.sum) / h.sum]);
    console.log(`      10^${logD} m: half-float exposure ${h.exposure} (target ${h.target}), light ${h.sum}; 8-bit exposure ${e.exposure} (target ${e.target}), light ${e.sum} (${(100 * off.at(-1)[1]).toFixed(2)}%)`);
  }
  for (const [logD, x] of off) assert(Math.abs(x) <= BOUND, `the 8-bit fallback draws 10^${logD} m as bright as half floats, within ${100 * BOUND}%: ${JSON.stringify(rows[logD])}`);
});

await scenario('universe map: ?universe=1 opens the map on the whole universe, draws the web from meta.json, and returns to the sky', async () => {
  // Without the switch nothing changes: the old row, and not one byte of js/universe/ fetched.
  {
    const { ctx, page } = await newPage(browser, baseURL);
    const universeReqs = [];
    page.on('request', (q) => { if (/\/(js\/)?universe\//.test(q.url())) universeReqs.push(q.url()); });
    assert(await rowState(page, 'Cosmic web 3-D') && !(await rowState(page, 'Map of the universe')), 'without the switch the dock must be unchanged');
    assert(!(await page.evaluate(() => document.getElementById('world-switch'))), 'without the switch there is no Sky | Universe control');
    await page.reload();
    await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 });
    await page.waitForTimeout(1500);
    assert(universeReqs.length === 0, `the map must not load at boot: ${universeReqs.join(', ')}`);
    assert(await page.evaluate(() => localStorage.getItem('dsa-universe-dev')) === null, 'the switch must not be stored unasked');
    await ctx.close();
  }
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 390, height: 844 }, beforeGoto: routeUniverseFixture });
  await cosmosOn(page);
  assert(await rowState(page, 'Map of the universe'), 'with the switch the dock row opens the new map');
  assert(await page.evaluate(() => document.querySelector('#world-switch [aria-checked="true"]')?.textContent) === 'Universe', 'the Sky | Universe switch shows the map');
  assert(!(await visible(page, '#layer-dock')), 'the layer dock is hidden in the map (owner decision)');
  await page.evaluate(async () => (await import('./js/universe/mode.js')).setReleaseGrace(500));
  // The data arrives: the measured web is drawn, the fill (if the build has one) is labelled as simulated.
  let d;
  for (let i = 0; i < 120; i++) {
    d = await universeDebug(page);
    if (d.layers.web_real?.drawn > 0 && d.data?.layers?.clusters?.state === 'ready') break;
    await page.waitForTimeout(250);
  }
  assert(d.state === 'on' && d.layers.web_real.drawn > 0, `the measured web must be drawn: ${JSON.stringify(d.layers)} ${JSON.stringify(d.data)}`);
  assert(Math.abs(d.view.logD - 27.117) < 0.01 && d.view.focus.every((x) => x === 0), `first view: the whole universe, ${JSON.stringify(d.view)}`);
  assert(d.layers.edge.drawn === 2, 'the edge and the afterglow are drawn');
  if (d.data.layers.web_fill?.state === 'ready') {
    assert(d.layers.web_fill.drawn > 0, 'the fill is drawn');
    assert(/simulated/i.test(await page.evaluate(() => document.getElementById('cosmos-legend').textContent)), 'drawn simulated points must be explained in the legend');
  }
  assert(/light-years/.test(d.readout) && !/parsec|\bpc\b/.test(d.readout), `the readout speaks light-years: ${d.readout}`);
  assert(d.markers >= 1 && await page.evaluate(() => [...document.querySelectorAll('#universe-marks div')].some((m) => m.style.display !== 'none' && /Earth/.test(m.textContent))),
    'Earth is marked at the centre');
  // The web is on screen: bright pixels away from the centre, inside the edge.
  const img = decodePng(await page.screenshot());
  let bright = 0;
  for (let y = 300; y < 544; y += 2) for (let x = 100; x < 290; x += 2) { const k = (y * img.w + x) * img.ch; if (img.data[k] + img.data[k + 1] + img.data[k + 2] > 120) bright++; }
  assert(bright > 3, `the web must be visible inside the edge: ${bright} bright pixels`);
  // Navigation: the wheel zooms in about the cursor, a drag orbits.
  await page.mouse.move(195, 422);
  for (let i = 0; i < 10; i++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(30); }
  await page.waitForTimeout(300);
  const zoomed = await universeDebug(page);
  assert(zoomed.view.logD < d.view.logD - 1.5, `the wheel must zoom in: ${d.view.logD} -> ${zoomed.view.logD}`);
  await page.mouse.move(150, 500); await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(150 + i * 15, 500);
  await page.mouse.up();
  await page.waitForTimeout(200);
  const turned = await universeDebug(page);
  assert(Math.abs(turned.view.yaw - zoomed.view.yaw) > 0.2 && turned.frames > zoomed.frames, 'a drag must orbit and redraw');
  // Back to the sky through the Sky | Universe switch: the sky and its controls return, the switches follow, the GPU is given back.
  // The canvas is read in the event that ends the landing's dissolve (the same task as its end), not after a
  // wall-clock wait that a busy machine can stretch past the 500 ms grace.
  await page.evaluate(async () => {
    const mode = window.__universeMode = await import('./js/universe/mode.js');
    window.__atExit = null;
    document.addEventListener('universe:dissolve', (e) => { if (e.detail.to === 'sky' && e.detail.phase === 'end' && !window.__atExit) window.__atExit = mode.universeDebug(); });
  });
  await page.click('#world-switch button:first-child');
  await page.waitForFunction(() => window.__atExit, null, { timeout: 10000 });
  const atExit = await page.evaluate(() => ({ state: window.__atExit.state, canvas: window.__atExit.canvas, live: window.__atExit.live, releasePending: window.__atExit.releasePending }));
  assert(atExit.state === 'off' && atExit.canvas?.width === 1 && atExit.canvas.height === 1, `the landing's end shrinks the canvas at once: ${JSON.stringify(atExit)}`);
  assert(atExit.live && atExit.releasePending, `the GPU session is kept for the grace period, not dropped at once: ${JSON.stringify(atExit)}`);
  await page.waitForTimeout(200);
  d = await universeDebug(page);
  assert(d.state === 'off', `the map is off: ${d.state}`);
  assert(await page.evaluate(() => getComputedStyle(document.getElementById('aladin-lite-div')).visibility === 'visible'), 'the sky is back');
  assert((await rowState(page, 'Map of the universe')).checked === false, 'the dock switch follows the exit');
  assert(await visible(page, '#layer-dock') && await page.evaluate(() => document.querySelector('#world-switch [aria-checked="true"]')?.textContent) === 'Sky', 'the dock and the Sky side of the switch come back');
  assert(!(await visible(page, '#universe-marks')) && !(await visible(page, '#universe-readout')), 'the map chrome is gone');
  await page.waitForFunction(() => !window.__universeMode.universeDebug().releasePending, null, { timeout: 10000 }).catch(() => {});
  d = await universeDebug(page);
  assert(!d.live && !d.canvas && !d.releasePending, `the GPU session must be released after the grace period: ${JSON.stringify(d)}`);
  assert(await page.evaluate(() => !document.getElementById('cosmos-canvas') && !document.getElementById('universe-marks')), 'no map canvas or overlay remains');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: the label "Observed sky" | "3D map" names the view on screen, changes with the scene, clear of every control', async () => {
  // Without the switch the public sky is as before: no label.
  {
    const { ctx, page } = await newPage(browser, baseURL);
    assert(await page.evaluate(() => !document.getElementById('view-label')), 'without ?universe=1 there is no view label');
    await ctx.close();
  }
  // LABEL_SHOTS=<dir>: the two phone screenshots for the owner, at twice the pixels.
  const SHOTS = process.env.LABEL_SHOTS;
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 320, height: 640 }, beforeGoto: routeUniverseFixture, deviceScaleFactor: SHOTS ? 2 : 1 });
  // ?universe=1 opens the map; the sky with the switch on comes first, on the way back.
  await cosmosOn(page);
  await page.click('#world-switch button:first-child');
  await page.waitForFunction(() => !document.body.classList.contains('universe-on'), null, { timeout: 10000 });
  const label = () => page.evaluate(() => {
    const el = document.getElementById('view-label');
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const hit = (b) => !(b.right <= r.left || b.left >= r.right || b.bottom <= r.top || b.top >= r.bottom);
    const covered = [...document.querySelectorAll('button, a[href], input, select, [role="button"], [role="radio"], [role="slider"], [tabindex], #universe-readout')]
      // The sky and the map themselves fill the screen: everything sits on them. The map's names (buttons for the
      // keyboard since the card) ride on the world and pass under every panel, as they always have.
      .filter((c) => c !== el && c.id !== 'aladin-lite-div' && c.id !== 'cosmos-canvas' && !c.closest('#universe-marks') && c.getClientRects().length && getComputedStyle(c).visibility !== 'hidden' && hit(c.getBoundingClientRect()))
      .map((c) => c.id || c.getAttribute('aria-label') || c.textContent.trim().slice(0, 20));
    return { text: el.textContent, live: el.getAttribute('aria-live'), role: el.getAttribute('role'), focusable: el.tabIndex >= 0 || !!el.querySelector('[tabindex], button, a'),
      shown: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0, covered, color: cs.color };
  });
  const sizes = [{ width: 320, height: 640 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }];
  /** @param {string} text @param {string} where */
  const checkAllSizes = async (text, where) => {
    for (const vp of sizes) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(300);
      const l = await label();
      assert(l.text === text && l.shown, `${where} at ${vp.width} px the label reads "${text}" and is on screen: ${JSON.stringify(l)}`);
      assert(l.covered.length === 0, `${where} at ${vp.width} px the label covers controls: ${l.covered.join(', ')}`);
    }
    await page.setViewportSize(sizes[0]);
    await page.waitForTimeout(300);
  };
  const l = await label();
  assert(l.role === 'status' && l.live === 'polite' && !l.focusable, `a polite live region, not focusable: ${JSON.stringify(l)}`);
  // Back from the map that ?universe=1 opened, the sky is said to be seen from Earth.
  await checkAllSizes('Observed sky from Earth', 'in the sky');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'label-sky.png') });
  // The text changes half way through the dissolve between the views: read it in that event.
  await page.evaluate(() => {
    window.__labelAtSwitch = [];
    document.addEventListener('universe:dissolve', (e) => e.detail.phase === 'mid' && window.__labelAtSwitch.push([document.body.classList.contains('universe-on'), document.getElementById('view-label').textContent]));
  });
  await page.click('#world-switch button:last-child');
  await page.waitForFunction(() => window.__labelAtSwitch.length === 1, null, { timeout: 30000 });
  assert(JSON.stringify(await page.evaluate(() => window.__labelAtSwitch)) === '[[true,"3D map"]]', 'the label turns to "3D map" as the map takes the screen');
  for (let i = 0; i < 80 && !((await universeDebug(page)).layers.web_real?.drawn > 0); i++) await page.waitForTimeout(250);
  await checkAllSizes('3D map', 'in the map');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'label-map.png') });
  // Red-light mode applies: the label takes its colour from the red tokens.
  await page.evaluate(() => document.body.classList.add('redlight'));
  const red = (await label()).color.match(/[\d.]+/g).map(Number);
  assert(red[0] > 200 && red[1] < 140 && red[2] < 130, `red-light mode turns the label red: ${red}`);
  await page.evaluate(() => document.body.classList.remove('redlight'));
  // Back to the sky.
  await page.click('#world-switch button:first-child');
  await page.waitForFunction(() => window.__labelAtSwitch.length === 2, null, { timeout: 10000 });
  assert(JSON.stringify((await page.evaluate(() => window.__labelAtSwitch))[1]) === '[false,"Observed sky from Earth"]', 'the label turns back to "Observed sky from Earth" with the sky');
  await checkAllSizes('Observed sky from Earth', 'back in the sky');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: the scale ladder: the owner\'s seven scales, one tap flies to each rung\'s distance, the marked rung follows the camera, any input pauses a flight, clear of every control', async () => {
  // Without ?universe=1 the public sky has no ladder.
  {
    const { ctx, page } = await newPage(browser, baseURL);
    assert(await page.evaluate(() => !document.getElementById('universe-ladder')), 'without ?universe=1 there is no scale ladder');
    await ctx.close();
  }
  // LADDER_SHOTS=<dir>: the phone pictures for the owner (nearest, middle and farthest rung).
  const SHOTS = process.env.LADDER_SHOTS;
  const PHONE = { width: 390, height: 844 };
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: PHONE, beforeGoto: routeUniverseFixture });
  await cosmosOn(page);
  await page.evaluate(async () => {
    window.__um = await import('./js/universe/mode.js');
    window.__us = await import('./js/universe/scale.js');
  });
  const dbg = () => page.evaluate(() => { const d = window.__um.universeDebug(); return { state: d.state, view: d.view, ladder: d.ladder }; });
  const RUNGS = await page.evaluate(() => window.__us.SCALE_RUNGS.map((r) => ({ ...r })));
  const rungOf = (id) => RUNGS.find((r) => r.id === id);
  // Seven rungs, farthest at the top, in the owner's words; a labelled group of buttons, every one keyboard reachable.
  const shape = await page.evaluate(() => {
    const nav = document.getElementById('universe-ladder');
    const buttons = [...nav.querySelectorAll('button')];
    return {
      label: nav.getAttribute('aria-label'), tag: nav.tagName,
      names: buttons.map((b) => b.textContent), ids: buttons.map((b) => b.dataset.rung),
      focusable: buttons.every((b) => b.tabIndex >= 0 && !b.closest('[inert]') && !b.disabled),
      titled: buttons.every((b) => b.title.length > 0)
    };
  });
  assert(shape.tag === 'NAV' && /scale/i.test(shape.label || ''), `the ladder is a labelled navigation group: ${JSON.stringify(shape)}`);
  assert(JSON.stringify(shape.names) === JSON.stringify(['Observable universe', 'Cosmic web', 'Local Group', 'Milky Way', 'Nearby star systems', 'Solar System', "Earth's surface"]),
    `the seven rungs, farthest at the top: ${shape.names.join(' | ')}`);
  assert(shape.names.every((n) => !/parsec|\bpc\b|\d/.test(n)), 'plain words, no parsecs and no numbers');
  assert(shape.focusable && shape.titled, `every rung is a reachable, described button: ${JSON.stringify(shape)}`);
  // The map opens on the whole universe: its rung is marked.
  let d = await dbg();
  assert(d.ladder.current === 'observable-universe', `the opening view marks "Observable universe": ${JSON.stringify(d.ladder)}`);

  // Clear of every other control (the view label scenario's check), with the legend open and closed, at its three sizes.
  const clear = () => page.evaluate(() => {
    const lad = document.getElementById('universe-ladder');
    const r = lad.getBoundingClientRect();
    const hit = (b) => !(b.right <= r.left || b.left >= r.right || b.bottom <= r.top || b.top >= r.bottom);
    const covered = [...document.querySelectorAll('button, a[href], input, select, [role="button"], [role="radio"], [role="slider"], [tabindex], #universe-readout, #view-label, #cosmos-legend')]
      // The map's names ride on the world and pass under every panel (keyboard buttons since the card).
      .filter((c) => !lad.contains(c) && c.id !== 'aladin-lite-div' && c.id !== 'cosmos-canvas' && !c.closest('#universe-marks') && c.getClientRects().length && getComputedStyle(c).visibility !== 'hidden' && hit(c.getBoundingClientRect()))
      .map((c) => c.id || c.getAttribute('aria-label') || c.textContent.trim().slice(0, 20));
    // Earth sits at the centre of the opening views: the ladder never covers it.
    const e = window.__um.universeDebug().earth;
    return { covered, onEarth: !!e && e.x >= r.left && e.x <= r.right && e.y >= r.top && e.y <= r.bottom, shown: lad.getClientRects().length > 0, onScreen: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && r.width > 0,
      legend: document.getElementById('cosmos-legend').style.display === 'block' };
  });
  const sizes = [{ width: 320, height: 640 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }];
  const checkAllSizes = async (where) => {
    for (const vp of sizes) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(300);
      const c = await clear();
      // A narrow screen has no room beside the open legend: the ladder steps aside until the legend is put away.
      if (c.legend && vp.width <= 580) { assert(!c.shown, `${where} at ${vp.width}x${vp.height} the ladder steps aside for the open legend`); continue; }
      assert(c.shown && c.onScreen, `${where} at ${vp.width}x${vp.height} the ladder is on screen`);
      assert(c.covered.length === 0, `${where} at ${vp.width}x${vp.height} the ladder overlaps: ${c.covered.join(', ')}`);
      assert(!c.onEarth, `${where} at ${vp.width}x${vp.height} the ladder covers Earth`);
    }
    await page.setViewportSize(PHONE);
    await page.waitForTimeout(300);
  };
  assert((await clear()).legend, 'the legend is open on entry');
  await checkAllSizes('with the legend open');
  // Where both fit, a tap on the ladder puts the automatically opened legend away, as any exploring does.
  await page.setViewportSize(sizes[2]);
  await page.waitForTimeout(300);
  await page.click('#universe-ladder [data-rung="local-group"]');
  assert(!(await clear()).legend, 'a tap on the ladder puts the automatically opened legend away');
  await page.waitForFunction(() => !window.__um.universeDebug().ladder.flying, null, { timeout: 20000 });
  await page.setViewportSize(PHONE);
  await page.waitForTimeout(300);

  /** Tap a rung and wait for its flight to end. */
  const fly = async (id) => {
    await page.click(`#universe-ladder [data-rung="${id}"]`);
    await page.waitForFunction(() => !window.__um.universeDebug().ladder.flying, null, { timeout: 20000 });
    return dbg();
  };
  // Each rung in the map: the camera lands at its distance (+-0.01), focus Earth, and that rung is the marked one.
  for (const id of ['solar-system', 'nearby-stars', 'milky-way', 'local-group', 'cosmic-web', 'observable-universe']) {
    d = await fly(id);
    const want = rungOf(id).logD;
    assert(Math.abs(d.view.logD - want) <= 0.01, `"${rungOf(id).name}" lands at ${want}: ${d.view.logD}`);
    assert(d.view.focus.every((x) => x === 0), `"${rungOf(id).name}" is seen with Earth at the focus: ${d.view.focus}`);
    assert(d.ladder.current === id, `"${rungOf(id).name}" is marked on arrival: ${d.ladder.current}`);
    assert(await page.evaluate((r) => document.querySelector(`[data-rung="${r}"]`).getAttribute('aria-current') === 'true' &&
      document.querySelectorAll('#universe-ladder [aria-current]').length === 1, id), `only "${id}" carries aria-current`);
    if (SHOTS) await page.mouse.move(5, 300);
    if (SHOTS && id === 'milky-way') await page.screenshot({ path: path.join(SHOTS, 'rung-mid.png') });
    if (SHOTS && id === 'observable-universe') await page.screenshot({ path: path.join(SHOTS, 'rung-far.png') });
  }
  await checkAllSizes('with the legend closed');

  // The marked rung follows the camera along a flight: sampled every frame, always the nearest rung, through every rung on the way down.
  await page.evaluate(() => {
    window.__marks = [];
    let flew = false;
    const t0 = performance.now();
    const tick = () => {
      const d = window.__um.universeDebug();
      flew ||= d.ladder.flying;
      window.__marks.push([d.view.logD, d.ladder.current, window.__us.nearestRung(d.view.logD).id]);
      if ((d.ladder.flying || !flew) && performance.now() - t0 < 20000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await fly('solar-system');
  await page.waitForTimeout(200);
  const marks = await page.evaluate(() => window.__marks);
  // A frame's sample may be one frame behind the draw: compare each mark with the nearest rung of the frame before or its own.
  const wrong = marks.filter(([, cur, want], i) => cur !== want && cur !== marks[i - 1]?.[2]);
  assert(wrong.length === 0, `the marked rung is the nearest one through the flight: ${JSON.stringify(wrong.slice(0, 5))}`);
  const visited = [...new Set(marks.map((m) => m[1]))];
  assert(JSON.stringify(visited) === JSON.stringify(['observable-universe', 'cosmic-web', 'local-group', 'milky-way', 'nearby-stars', 'solar-system']),
    `the mark steps down every rung on the way: ${visited.join(' > ')}`);
  // The gold dot sits on the marked rung once the flight has landed.
  const dot = await page.evaluate(() => {
    const m = document.querySelector('#universe-ladder .ladder-marker').getBoundingClientRect();
    const b = document.querySelector('#universe-ladder [aria-current="true"]').getBoundingClientRect();
    return Math.abs((m.top + m.bottom) / 2 - (b.top + b.bottom) / 2);
  });
  assert(dot < 1, `the gold dot is level with the marked rung: ${dot} px off`);
  if (SHOTS) {
    // The nearest rung, "Earth's surface", lands in the sky: its picture is the map at the Earth view it flies through, the rung marked.
    await page.evaluate(() => window.__um.universeSetView({ focus: [0, 0, 0], logD: Math.log10(3e7) }));
    await page.waitForFunction(() => window.__um.universeDebug().ladder.current === 'earth-surface', null, { timeout: 5000 });
    await page.mouse.move(5, 300);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOTS, 'rung-near.png') });
    await page.evaluate(() => window.__um.universeSetView({ focus: [0, 0, 0], logD: 12.85 }));
  }

  // Pinch and wheel zoom move the mark too.
  const canvasPoint = { x: 120, y: 420 };
  await page.mouse.move(canvasPoint.x, canvasPoint.y);
  for (let i = 0; i < 40 && (await dbg()).ladder.current === 'solar-system'; i++) {
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(60);
  }
  d = await dbg();
  const nearest = await page.evaluate((x) => window.__us.nearestRung(x).id, d.view.logD);
  assert(d.ladder.current === 'nearby-stars' && nearest === 'nearby-stars', `zooming out with the wheel marks the next rung: ${d.view.logD} ${d.ladder.current}`);

  // Any input pauses a flight in progress, where it is: a touch (pointer down), the wheel, a key.
  const pauses = [
    ['a pointer press', async () => { await page.mouse.move(canvasPoint.x, canvasPoint.y); await page.mouse.down(); await page.mouse.up(); }],
    ['the wheel', async () => { await page.mouse.move(canvasPoint.x, canvasPoint.y); await page.mouse.wheel(0, 1); }],
    ['an arrow key', async () => { await page.focus('#universe-ladder [data-rung="milky-way"]'); await page.keyboard.press('ArrowLeft'); }]
  ];
  for (const [what, act] of pauses) {
    await fly('solar-system');
    await page.click('#universe-ladder [data-rung="observable-universe"]');
    await page.waitForFunction(() => window.__um.universeDebug().view.logD > 15, null, { timeout: 10000 });
    assert((await dbg()).ladder.flying, `a flight is in progress before ${what}`);
    await act();
    const at = await dbg();
    assert(!at.ladder.flying, `${what} pauses the flight`);
    await page.waitForTimeout(600);
    const later = await dbg();
    assert(Math.abs(later.view.logD - at.view.logD) < 0.05 && later.view.logD < 26.5, `${what}: the camera stays where the flight paused (${at.view.logD} then ${later.view.logD})`);
  }

  // The keyboard: Tab reaches the rungs; Enter on a rung flies there; PageUp / PageDown step a rung out / in.
  await page.evaluate(() => document.activeElement?.blur());
  let tabs = 0;
  for (; tabs < 60 && !(await page.evaluate(() => !!document.activeElement?.closest('#universe-ladder'))); tabs++) await page.keyboard.press('Tab');
  assert(tabs < 60, 'Tab reaches the scale ladder');
  await page.focus('#universe-ladder [data-rung="milky-way"]');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !window.__um.universeDebug().ladder.flying, null, { timeout: 20000 });
  d = await dbg();
  assert(Math.abs(d.view.logD - 20.9) <= 0.01 && d.ladder.current === 'milky-way', `Enter on "Milky Way" flies there: ${d.view.logD}`);
  await page.keyboard.press('PageUp');
  await page.waitForFunction(() => !window.__um.universeDebug().ladder.flying, null, { timeout: 20000 });
  d = await dbg();
  assert(Math.abs(d.view.logD - 22.75) <= 0.01 && d.ladder.current === 'local-group', `PageUp steps out to "Local Group": ${d.view.logD}`);
  await page.keyboard.press('PageDown');
  await page.waitForFunction(() => !window.__um.universeDebug().ladder.flying, null, { timeout: 20000 });
  d = await dbg();
  assert(Math.abs(d.view.logD - 20.9) <= 0.01 && d.ladder.current === 'milky-way', `PageDown steps back to "Milky Way": ${d.view.logD}`);

  // "Earth's surface": the flight comes down to the Earth view and lands in the sky.
  await page.evaluate(() => {
    window.__landedAt = null;
    document.addEventListener('universe:state', (e) => { window.__landedAt ??= [e.detail.state, window.__um.universeDebug().view.logD]; });
  });
  await page.click('#universe-ladder [data-rung="earth-surface"]');
  await page.waitForFunction(() => window.__landedAt, null, { timeout: 20000 });
  const landed = await page.evaluate(() => window.__landedAt);
  assert(landed[0] === 'off' && Math.abs(landed[1] - rungOf('earth-surface').logD) <= 0.01, `"Earth's surface" lands in the sky from the Earth view: ${JSON.stringify(landed)}`);
  assert(!(await visible(page, '#universe-ladder')), 'the ladder leaves with the map');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: the Sky | Universe switch hands the subject over: the map opens on the sky\'s object or along its centre, the sky lands back on it', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', geolocation: false, beforeGoto: routeUniverseFixture });
  // ?universe=1 opens the map; back to the sky first, where this begins.
  await cosmosOn(page);
  await page.click('#world-switch button:first-child');
  await page.waitForFunction(() => !document.body.classList.contains('universe-on'), null, { timeout: 10000 });
  await navHooks(page);
  await page.evaluate(async () => { window.__nav.state = await import('/js/navstate.js'); });
  // Every step of the dissolves between the two views, with the label as it reads when the step is told
  // (js/mapentry.js turns the label on the same event, from a listener added before this one).
  await page.evaluate(() => {
    window.__dissolves = [];
    document.addEventListener('universe:dissolve', (e) => window.__dissolves.push({ ...e.detail, label: document.getElementById('view-label').textContent }));
  });
  const skyState = () => page.evaluate(() => { const v = window.__nav.state.getViewState(); return { ra: v.sky.raDeg, dec: v.sky.decDeg, fov: v.sky.fovDeg, surveyId: v.surveyId }; });
  const mapOn = async () => {
    await page.click('#world-switch button:last-child');
    await cosmosOn(page);
    // The label turns half way through lift-off's dissolve.
    await page.waitForFunction(() => document.getElementById('view-label').textContent === '3D map', null, { timeout: 10000 });
  };
  const viewLabel = () => page.evaluate(() => document.getElementById('view-label').textContent);
  // Back to the sky, which lands at `at` (within `tol` degrees; the checks on where it landed follow).
  // The label turns half way through the landing's dissolve, a 400-ms animation that a starved runner
  // stretches: it is read once the map has told the dissolve's end, never after a fixed wait.
  const skyBack = async (at, tol) => {
    assert(await viewLabel() === '3D map', `in the map the label reads "3D map": ${await viewLabel()}`);
    const n = await page.evaluate(() => window.__dissolves.length);
    await page.click('#world-switch button:first-child');
    await page.waitForFunction((k) => window.__dissolves.slice(k).some((e) => e.to === 'sky' && e.phase === 'end'), n, { timeout: 10000 });
    const told = await page.evaluate((k) => window.__dissolves.slice(k), n);
    const mid = told.find((e) => e.to === 'sky' && e.phase === 'mid');
    assert(mid?.label === 'Observed sky from Earth', `half way through the landing, the label says the sky is seen from Earth: ${JSON.stringify(told)}`);
    await page.waitForFunction(() => !document.body.classList.contains('universe-on') && window.__nav.owner.viewOwner() === null, null, { timeout: 10000 });
    await settledAt(page, at, tol, 'the sky landing from the map');
    assert(await viewLabel() === 'Observed sky from Earth', `landed from the map, the label says the sky is seen from Earth: ${await viewLabel()}`);
  };
  /** A map vector's sky direction. */
  const radec = (v) => { const r = Math.hypot(...v); return { ra: ((Math.atan2(v[1], v[0]) * 180 / Math.PI) + 360) % 360, dec: Math.asin(v[2] / r) * 180 / Math.PI }; };

  // 1. An object the map knows (the fixture's Large Magellanic Cloud), selected in the sky.
  const LMC = { ra: 80.8942, dec: -69.7561 };
  await page.evaluate(([ra, dec]) => window.__nav.commands.dispatch({ type: 'object.select', payload: { record: { name: 'Large Magellanic Cloud', ra, dec }, fovDeg: 8 }, source: 'manual' }), [LMC.ra, LMC.dec]);
  await settledAt(page, LMC, 0.05, 'the sky on the LMC');
  // A sky centre a little off the object, so landing on it is a real move.
  await page.evaluate(([ra, dec]) => window.__nav.commands.dispatch({ type: 'sky.goto', payload: { raDeg: ra + 6, decDeg: dec + 2, fovDeg: 8, animate: false }, source: 'manual' }), [LMC.ra, LMC.dec]);
  await page.waitForTimeout(300);
  const before = await skyState();
  await mapOn();
  let d;
  for (let i = 0; i < 120; i++) {
    d = await universeDebug(page);
    // The readout and Earth's place are read from the frame drawn after the opening.
    if (d.opened?.kind === 'object' && d.earth && /with Earth marked/.test(d.readout)) break;
    await page.waitForTimeout(250);
  }
  assert(d.opened?.kind === 'object' && d.opened.id === 'lvdb:lmc', `the map opens on the sky's object: ${JSON.stringify(d.opened)}`);
  const focusAt = radec(d.view.focus);
  assert(sepDeg(focusAt, LMC) < 0.5 && Math.hypot(...d.view.focus) > 1e20, `the map's focus is the LMC, at its distance: ${JSON.stringify(focusAt)} ${Math.hypot(...d.view.focus)}`);
  const vp = page.viewportSize();
  assert(d.earth && d.earth.x > 0 && d.earth.x < vp.width && d.earth.y > 0 && d.earth.y < vp.height, `Earth stays in view: ${JSON.stringify(d.earth)}`);
  assert(/Large Magellanic Cloud, with Earth marked/.test(d.readout), `the readout names it: ${d.readout}`);
  await skyBack(LMC, 0.5);
  const landed = await skyState();
  assert(sepDeg(landed, LMC) < 0.5, `the sky lands on the object: ${JSON.stringify(landed)}`);
  assert(Math.abs(landed.fov / before.fov - 1) < 0.01 && landed.surveyId === before.surveyId, `field of view and band restored: ${JSON.stringify(before)} -> ${JSON.stringify(landed)}`);

  // 2. Nothing selected: the map looks out from Earth along the sky's centre; back returns the same view.
  await page.evaluate(() => window.__nav.commands.dispatch({ type: 'object.close', source: 'manual' }));
  await page.evaluate(() => window.__nav.commands.dispatch({ type: 'sky.goto', payload: { raDeg: 150, decDeg: 30, fovDeg: 60, animate: false }, source: 'manual' }));
  await page.waitForTimeout(300);
  const wide = await skyState();
  await mapOn();
  d = await universeDebug(page);
  assert(d.opened?.kind === 'along' && d.view.focus.every((x) => x === 0) && Math.abs(d.view.logD - 27.117) < 0.01, `looking from Earth at the default scale: ${JSON.stringify(d.opened)} ${JSON.stringify(d.view)}`);
  const look = radec([-Math.cos(d.view.pitch) * Math.cos(d.view.yaw), -Math.cos(d.view.pitch) * Math.sin(d.view.yaw), -Math.sin(d.view.pitch)]);
  assert(sepDeg(look, wide) < 1e-4, `along the sky's centre: ${JSON.stringify(look)} vs ${JSON.stringify(wide)}`);
  const t0 = Date.now(), frames0 = d.frames;
  for (let i = 0; i < 120 && !/Looking out from Earth/.test(d.readout); i++) { await page.waitForTimeout(250); d = await universeDebug(page); }
  assert(/Looking out from Earth/.test(d.readout), `the readout says it looks from Earth: ${d.readout} [${Date.now() - t0} ms, frames ${frames0} -> ${d.frames}, looping ${d.looping}]`);
  await skyBack(wide, 1e-3);
  const again = await skyState();
  assert(sepDeg(again, wide) < 1e-4 && Math.abs(again.fov / wide.fov - 1) < 1e-3 && again.surveyId === wide.surveyId, `back to the same view: ${JSON.stringify(wide)} -> ${JSON.stringify(again)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: tapping an object flies to it and opens its card: what it is, how far, measured or modelled; "See it in the sky" lands the sky on it; empty space and Escape close it first; a drag opens nothing; clear of every control', async () => {
  // CARD_SHOTS=<dir>: the phone pictures for the owner (a planet's card, a galaxy's card).
  const SHOTS = process.env.CARD_SHOTS;
  const PHONE = { width: 390, height: 844 };
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', geolocation: false, viewport: PHONE, beforeGoto: routeUniverseFixture });
  await cosmosOn(page);
  await navHooks(page);
  await page.evaluate(async () => {
    window.__um = await import('./js/universe/mode.js');
    window.__nav.state = await import('/js/navstate.js');
  });
  const dbg = () => page.evaluate(() => window.__um.universeDebug());
  const radec = (v) => { const r = Math.hypot(...v); return { ra: ((Math.atan2(v[1], v[0]) * 180 / Math.PI) + 360) % 360, dec: Math.asin(v[2] / r) * 180 / Math.PI }; };
  // Put the camera somewhere and wait until one of `ids` is named on screen: its dot, in page px.
  const named = async (ids, view) => {
    await page.evaluate((v) => window.__um.universeSetView(v), view);
    let d;
    for (let i = 0; i < 80; i++) {
      d = await dbg();
      const m = ids.map((id) => d.marks.find((k) => k.id === id)).find(Boolean);
      if (m) {
        const o = await page.evaluate(() => { const b = document.getElementById('cosmos-canvas').getBoundingClientRect(); return { x: b.left, y: b.top }; });
        return { ...m, px: m.x + o.x, py: m.y + o.y };
      }
      await page.waitForTimeout(250);
    }
    throw new Error(`none of ${ids.join(', ')} is named at ${JSON.stringify(view)}: ${JSON.stringify(d.marks.map((k) => k.id))}`);
  };
  const arrived = async () => {
    let d;
    for (let i = 0; i < 60; i++) { d = await dbg(); if (!d.ladder.flying) return d; await page.waitForTimeout(250); }
    throw new Error(`the flight never arrived: ${JSON.stringify(d.view)}`);
  };
  // The card against every other control (the scale ladder scenario's check), and on screen.
  const cardClear = () => page.evaluate(() => {
    const card = document.getElementById('universe-card');
    const r = card.getBoundingClientRect();
    const hit = (b) => !(b.right <= r.left || b.left >= r.right || b.bottom <= r.top || b.top >= r.bottom);
    const covered = [...document.querySelectorAll('button, a[href], input, select, [role="button"], [role="radio"], [role="slider"], [tabindex], #universe-readout, #view-label, #cosmos-legend, #universe-ladder')]
      .filter((c) => !card.contains(c) && c.id !== 'aladin-lite-div' && c.id !== 'cosmos-canvas' && !c.closest('#universe-marks') && c.getClientRects().length && getComputedStyle(c).visibility !== 'hidden' && hit(c.getBoundingClientRect()))
      .map((c) => c.id || c.getAttribute('aria-label') || c.textContent.trim().slice(0, 20));
    return { covered, shown: card.style.display === 'block', onScreen: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && r.width > 0 };
  });
  const PLANETS = ['body:jupiter', 'body:mars', 'body:venus', 'body:saturn', 'body:mercury'];
  const SOLAR = { focus: [0, 0, 0], logD: 12.3, yaw: 0.6, pitch: 0.3 };

  // 1. A planet: a tap on its name flies to it and opens its card at once.
  let m = await named(PLANETS, SOLAR);
  await page.mouse.click(m.px + 2, m.py);
  let d = await dbg();
  assert(d.card.open && d.card.id === m.id && d.card.title === m.name, `the tap opens ${m.name}'s card: ${JSON.stringify(d.card)}`);
  d = await arrived();
  const radiusM = { 'body:jupiter': 69911e3, 'body:mars': 3389.5e3, 'body:venus': 6051.8e3, 'body:saturn': 58232e3, 'body:mercury': 2439.4e3 }[m.id];
  assert(Math.hypot(...d.view.focus) > 3e10 && Math.abs(d.view.logD - Math.log10(5 * radiusM)) < 0.01, `the flight arrives on ${m.name}, framed at five radii: ${JSON.stringify(d.view)}`);
  assert(d.card.open && /Planet/.test(d.card.text) && /(million km|AU) from Earth/.test(d.card.text) && /Light takes/.test(d.card.text), `what it is and how far: ${d.card.text}`);
  assert(/Modelled: its position at the time shown is computed from its orbit/.test(d.card.text), `a planet's place is modelled: ${d.card.text}`);
  assert(!/parsec|\bpc\b/i.test(d.card.text), `no parsecs: ${d.card.text}`);
  assert(d.card.sky && await visible(page, '#universe-card .card-sky'), 'a planet can be seen in the sky');
  const a11y = await page.evaluate(() => {
    const card = document.getElementById('universe-card');
    return { role: card.getAttribute('role'), label: document.getElementById(card.getAttribute('aria-labelledby'))?.textContent, focused: card.contains(document.activeElement),
      close: card.querySelector('.legend-close')?.getAttribute('aria-label'), sky: card.querySelector('.card-sky')?.tagName };
  });
  assert(a11y.role === 'dialog' && a11y.label === m.name && a11y.focused && /Close/.test(a11y.close || '') && a11y.sky === 'BUTTON', `a labelled dialog that takes focus, with buttons: ${JSON.stringify(a11y)}`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/card-planet.png` });
  // Clear of every control at the three sizes, and on the phone.
  for (const vp of [{ width: 320, height: 640 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }, PHONE]) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(300);
    const c = await cardClear();
    assert(c.shown && c.onScreen, `${vp.width}x${vp.height}: the card is on screen: ${JSON.stringify(c)}`);
    assert(c.covered.length === 0, `${vp.width}x${vp.height}: the card overlaps ${c.covered.join(', ')}`);
  }

  // 2. A tap on empty space closes it; the map stays.
  d = await dbg();
  const empty = [[PHONE.width / 2, 250], [60, 330], [PHONE.width - 60, 330]].find(([x, y]) => d.marks.every((k) => Math.hypot(k.x - x, k.y - y) > 60));
  await page.mouse.click(empty[0], empty[1]);
  d = await dbg();
  assert(!d.card.open && d.state === 'on', `a tap on empty space closes the card, in the map: ${JSON.stringify(d.card)}`);

  // 3. Escape closes the card first; only a second Escape leaves the map. (A tap on the globe itself opens its card too.)
  await page.mouse.click(PHONE.width / 2, PHONE.height / 2);
  d = await dbg();
  assert(d.card.open && d.card.id === m.id, `a tap on ${m.name}'s disc opens its card: ${JSON.stringify(d.card)}`);
  await page.keyboard.press('Escape');
  d = await dbg();
  assert(!d.card.open && d.state === 'on', `the first Escape closes the card and stays in the map: ${JSON.stringify({ card: d.card, state: d.state })}`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.body.classList.contains('universe-on'), null, { timeout: 10000 });
  await page.click('#world-switch button:last-child');
  await cosmosOn(page);
  await page.waitForFunction(() => document.getElementById('view-label').textContent === '3D map', null, { timeout: 10000 });

  // 4. A drag that starts on a name turns the view and opens nothing.
  m = await named(PLANETS, SOLAR);
  const yaw0 = (await dbg()).view.yaw;
  await page.mouse.move(m.px + 2, m.py);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(m.px + 2 + i * 10, m.py);
  await page.mouse.up();
  d = await dbg();
  assert(!d.card.open && Math.abs(d.view.yaw - yaw0) > 0.1, `a drag turns the view and opens no card: ${JSON.stringify({ card: d.card, yaw0, yaw: d.view.yaw })}`);

  // 5. The keyboard: a name is a button; Enter opens its card, Escape closes it and gives focus back to the name.
  m = await named(PLANETS, SOLAR);
  await page.evaluate((id) => document.querySelector(`#universe-marks [data-id="${id}"]`).focus(), m.id);
  const nameButton = await page.evaluate(() => ({ role: document.activeElement.getAttribute('role'), tab: document.activeElement.tabIndex, name: document.activeElement.textContent }));
  assert(nameButton.role === 'button' && nameButton.tab === 0 && nameButton.name === m.name, `a name on the map is a reachable button: ${JSON.stringify(nameButton)}`);
  await page.keyboard.press('Enter');
  d = await dbg();
  assert(d.card.open && d.card.id === m.id && await page.evaluate(() => document.getElementById('universe-card').contains(document.activeElement)), `Enter opens the card and focus moves into it: ${JSON.stringify(d.card)}`);
  await page.keyboard.press('Escape');
  d = await dbg();
  assert(!d.card.open && d.state === 'on' && await page.evaluate((id) => document.activeElement?.dataset?.id === id, m.id), 'Escape closes it and focus goes back to the name');
  await arrived();

  // 6. Earth: its card has no "See it in the sky" (it has no direction from Earth).
  m = await named(['home:earth'], { focus: [0, 0, 0], logD: 9.05, yaw: 0.6, pitch: 0.3 });
  await page.mouse.click(m.px, m.py);
  d = await dbg();
  assert(d.card.open && d.card.title === 'Earth' && !d.card.sky && !(await visible(page, '#universe-card .card-sky')), `Earth's card, without "See it in the sky": ${JSON.stringify(d.card)}`);
  assert(/Every distance on this map is measured from Earth/.test(d.card.text), `Earth's card: ${d.card.text}`);
  await page.keyboard.press('Escape');
  await arrived();

  // 7. A galaxy: Andromeda, measured; "See it in the sky" leaves the map and lands the sky on it.
  m = await named(['lvdb:m31'], { focus: [0, 0, 0], logD: 22.6, yaw: 2.6, pitch: 0.3 });
  await page.mouse.click(m.px + 2, m.py);
  d = await arrived();
  assert(d.card.open && d.card.id === 'lvdb:m31' && /Spiral galaxy/.test(d.card.text) && /million light-years from Earth/.test(d.card.text), `Andromeda's card: ${d.card.text}`);
  assert(/Measured: its distance comes from its own stars/.test(d.card.text), `a Local Group galaxy is measured: ${d.card.text}`);
  assert((await cardClear()).covered.length === 0, 'the galaxy card is clear of every control');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/card-galaxy.png` });
  const at = radec(d.view.focus);
  await page.click('#universe-card .card-sky');
  await page.waitForFunction(() => !document.body.classList.contains('universe-on') && window.__nav.owner.viewOwner() === null, null, { timeout: 10000 });
  await page.waitForTimeout(300);
  const sky = await page.evaluate(() => { const v = window.__nav.state.getViewState(); return { ra: v.sky.raDeg, dec: v.sky.decDeg }; });
  assert(sepDeg(sky, at) < 0.05, `the sky lands on Andromeda: ${JSON.stringify(sky)} vs ${JSON.stringify(at)}`);
  assert(await page.evaluate(() => document.getElementById('view-label').textContent) === 'Observed sky from Earth', 'the sky is said to be seen from Earth');
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: Dive to Earth and Land: one flight to the Earth view from anywhere, then the same button lands in the sky; an open card closes; any input stops a dive; instant with animations off; clear of every control', async () => {
  // DIVE_SHOTS=<dir>: the phone pictures for the owner (the button offering the dive, then Land).
  const SHOTS = process.env.DIVE_SHOTS;
  const PHONE = { width: 390, height: 844 };
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', geolocation: false, viewport: PHONE, beforeGoto: routeUniverseFixture });
  await cosmosOn(page);
  await navHooks(page);
  await page.evaluate(async () => {
    window.__um = await import('./js/universe/mode.js');
    window.__uc = await import('./js/universe/camera.js');
    window.__nav.motion = await import('/js/motion.js');
  });
  const dbg = () => page.evaluate(() => window.__um.universeDebug());
  const RUNG = await page.evaluate(() => window.__uc.VIEWS.earth.logD);
  const WHOLE = await page.evaluate(() => ({ ...window.__uc.VIEWS.whole }));
  const button = () => page.evaluate(() => {
    const b = document.getElementById('universe-home');
    return { text: b.textContent, aria: b.getAttribute('aria-label') || '', title: b.title, action: b.dataset.action, tag: b.tagName, tab: b.tabIndex,
      inert: !!b.closest('[inert]'), shown: b.getClientRects().length > 0 && getComputedStyle(b).visibility !== 'hidden' };
  });
  const offers = async (label) => {
    await page.waitForFunction((l) => document.getElementById('universe-home').textContent === l, label, { timeout: 10000 });
    const b = await button();
    assert(b.shown && b.tag === 'BUTTON' && b.tab >= 0 && !b.inert, `the Earth button is a reachable button on screen: ${JSON.stringify(b)}`);
    assert(b.aria.startsWith(label) && b.aria.length > label.length && b.title, `its accessible name starts with "${label}" and says more: ${JSON.stringify(b)}`);
    assert(b.action === (label === 'Land' ? 'land' : 'dive'), `its state: ${JSON.stringify(b)}`);
    return b;
  };
  const arrived = async () => {
    await page.waitForFunction(() => !window.__um.universeDebug().ladder.flying, null, { timeout: 20000 });
    return dbg();
  };
  const atEarthView = (d, what) => {
    assert(Math.abs(d.view.logD - RUNG) <= 0.01 && d.view.focus.every((x) => x === 0), `${what}: the dive arrives at the Earth view, focus Earth: ${JSON.stringify(d.view)}`);
  };
  // The button against every other control (the scale ladder scenario's check), at the three sizes.
  const clear = () => page.evaluate(() => {
    const me = document.getElementById('universe-home');
    const r = me.getBoundingClientRect();
    const hit = (b) => !(b.right <= r.left || b.left >= r.right || b.bottom <= r.top || b.top >= r.bottom);
    const covered = [...document.querySelectorAll('button, a[href], input, select, [role="button"], [role="radio"], [role="slider"], [tabindex], #universe-readout, #view-label, #cosmos-legend, #universe-ladder, #universe-card')]
      .filter((c) => c !== me && !c.contains(me) && c.id !== 'aladin-lite-div' && c.id !== 'cosmos-canvas' && !c.closest('#universe-marks') && c.getClientRects().length && getComputedStyle(c).visibility !== 'hidden' && getComputedStyle(c).display !== 'none' && hit(c.getBoundingClientRect()))
      .map((c) => c.id || c.getAttribute('aria-label') || c.textContent.trim().slice(0, 20));
    return { covered, onScreen: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && r.width > 0 };
  });
  const checkAllSizes = async (where) => {
    for (const vp of [{ width: 320, height: 640 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }]) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(300);
      const c = await clear();
      assert(c.onScreen, `${where} at ${vp.width}x${vp.height}: the Earth button is on screen`);
      assert(c.covered.length === 0, `${where} at ${vp.width}x${vp.height}: the Earth button overlaps ${c.covered.join(', ')}`);
    }
    await page.setViewportSize(PHONE);
    await page.waitForTimeout(300);
  };

  // 1. The whole universe: the one Earth button offers the dive ("Centre on Earth" is gone); clear of everything, legend open and closed.
  await offers('Dive to Earth');
  assert(await page.evaluate(() => ![...document.querySelectorAll('button')].some((b) => /Centre on Earth/.test(b.textContent))), 'no "Centre on Earth" button besides it');
  assert(await page.evaluate(() => document.getElementById('cosmos-legend').style.display === 'block'), 'the legend is open on entry');
  await checkAllSizes('the dive, legend open');
  await page.click('#cosmos-legend .legend-close');
  await checkAllSizes('the dive, legend closed');
  if (SHOTS) { await page.mouse.move(5, 300); await page.waitForTimeout(300); await page.screenshot({ path: `${SHOTS}/dive-far.png` }); }

  // 2. From the whole universe, by keyboard: Enter on the button dives; at the Earth view it reads "Land".
  await page.focus('#universe-home');
  await page.keyboard.press('Enter');
  assert((await dbg()).ladder.flying, 'Enter starts the dive');
  let d = await arrived();
  atEarthView(d, 'from the whole universe');
  await offers('Land');
  await checkAllSizes('Land');
  if (SHOTS) { await page.mouse.move(5, 300); await page.waitForTimeout(500); await page.screenshot({ path: `${SHOTS}/dive-land.png` }); }

  // 3. Land: the map leaves through the dissolve and the hand-over, and the sky is on screen.
  await page.click('#universe-home');
  await page.waitForFunction(() => !document.body.classList.contains('universe-on') && window.__nav.owner.viewOwner() === null &&
    getComputedStyle(document.getElementById('cosmos-canvas')).display === 'none', null, { timeout: 10000 });
  d = await dbg();
  assert(d.state === 'off' && !(await visible(page, '#universe-home')), `Land ends in the sky with the map closed: ${d.state}`);
  assert(await page.evaluate(() => document.getElementById('view-label').textContent) === 'Observed sky from Earth', 'the label says the sky is seen from Earth');

  // 4. From a focus on Andromeda with its card open: the card closes as the dive starts, which arrives at the Earth view.
  await page.click('#world-switch button:last-child');
  await cosmosOn(page);
  await page.waitForFunction(() => document.getElementById('view-label').textContent === '3D map', null, { timeout: 10000 });
  await page.evaluate(() => window.__um.universeSetView({ focus: [0, 0, 0], logD: 22.6, yaw: 2.6, pitch: 0.3 }));
  let m31 = null;
  for (let i = 0; i < 80 && !m31; i++) { m31 = (await dbg()).marks.find((k) => k.id === 'lvdb:m31'); if (!m31) await page.waitForTimeout(250); }
  assert(m31, 'Andromeda is named');
  const o = await page.evaluate(() => { const b = document.getElementById('cosmos-canvas').getBoundingClientRect(); return { x: b.left, y: b.top }; });
  await page.mouse.click(m31.x + o.x + 2, m31.y + o.y);
  d = await arrived();
  assert(d.card.open && d.card.id === 'lvdb:m31' && Math.hypot(...d.view.focus) > 1e22, `focused on Andromeda with its card open: ${JSON.stringify(d.card)}`);
  await offers('Dive to Earth');
  await page.click('#universe-home');
  d = await dbg();
  assert(!d.card.open && d.ladder.flying, `the card closes as the dive starts: ${JSON.stringify(d.card)}`);
  d = await arrived();
  atEarthView(d, 'from Andromeda');
  await offers('Land');

  // 5. Any input stops a dive where it is, and the button offers the dive again.
  const canvasPoint = { x: 120, y: 420 };
  const stops = [
    ['the wheel', async () => { await page.mouse.move(canvasPoint.x, canvasPoint.y); await page.mouse.wheel(0, 1); }],
    ['an arrow key', async () => { await page.keyboard.press('ArrowLeft'); }],
    ['a pointer press', async () => { await page.mouse.move(canvasPoint.x, canvasPoint.y); await page.mouse.down(); await page.mouse.up(); }]
  ];
  for (const [what, act] of stops) {
    await page.evaluate((v) => window.__um.universeSetView(v), WHOLE);
    await offers('Dive to Earth');
    await page.click('#universe-home');
    await page.waitForFunction(() => window.__um.universeDebug().view.logD < 26, null, { timeout: 10000 });
    assert((await dbg()).ladder.flying, `a dive is in progress before ${what}`);
    await act();
    const at = await dbg();
    assert(!at.ladder.flying, `${what} stops the dive`);
    await page.waitForTimeout(600);
    const later = await dbg();
    assert(Math.abs(later.view.logD - at.view.logD) < 0.05 && later.view.logD > RUNG + 1, `${what}: the camera stays where the dive stopped (${at.view.logD} then ${later.view.logD})`);
    await offers('Dive to Earth');
  }
  await page.keyboard.press('Escape');   // a card the pointer press may have opened
  if ((await dbg()).state !== 'on') {
    await page.click('#world-switch button:last-child');
    await cosmosOn(page);
  }

  // 6. Animations off: the dive and the landing are instant.
  await page.evaluate(() => window.__nav.motion.setAnimationsEnabled(false));
  await page.evaluate((v) => window.__um.universeSetView(v), WHOLE);
  await offers('Dive to Earth');
  await page.click('#universe-home');
  d = await dbg();
  assert(!d.ladder.flying, 'animations off: no flight');
  atEarthView(d, 'animations off');
  await offers('Land');
  await page.evaluate(() => { window.__ev = []; document.addEventListener('universe:dissolve', (e) => window.__ev.push(`${e.detail.to}:${e.detail.phase}`)); });
  await page.click('#universe-home');
  const instant = await page.evaluate(() => ({ state: window.__um.universeDebug().state, ev: window.__ev, canvas: getComputedStyle(document.getElementById('cosmos-canvas')).display }));
  assert(instant.state === 'off' && JSON.stringify(instant.ev) === '["sky:mid","sky:end"]' && instant.canvas === 'none', `animations off: Land is instant: ${JSON.stringify(instant)}`);
  await page.evaluate(() => window.__nav.motion.setAnimationsEnabled(true));
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: lift-off and landing: sky and map dissolve over 400 ms, both on screen mid-way, ending as the instant switch ends; instant with animations off; an input mid-way completes the switch', async () => {
  // LIFTOFF_SHOTS=<dir>: three frames of lift-off for the owner (start, middle, end).
  const SHOTS = process.env.LIFTOFF_SHOTS;
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 390, height: 844 }, beforeGoto: routeUniverseFixture });
  // ?universe=1 opens the map; back to the sky first, where lift-off begins.
  await cosmosOn(page);
  await page.click('#world-switch button:first-child');
  await page.waitForFunction(() => getComputedStyle(document.getElementById('cosmos-canvas')).display === 'none', null, { timeout: 10000 });
  // The dissolve's clock is held by the test (mode.js setDissolveClock), so "mid-way" is exactly mid-way.
  await page.evaluate(async () => {
    const m = window.__um = await import('./js/universe/mode.js');
    window.__nav = { state: await import('/js/navstate.js'), motion: await import('/js/motion.js') };
    window.__t = 0;
    m.setDissolveClock(() => window.__t);
    window.__ev = [];
    document.addEventListener('universe:state', (e) => { window.__ev.push(`state:${e.detail.state}`); queueMicrotask(() => window.__ev.push('next-microtask')); });
    document.addEventListener('universe:dissolve', (e) => window.__ev.push(`${e.detail.to}:${e.detail.phase}:${document.getElementById('view-label').textContent}`));
  });
  const frames = (n = 2) => page.evaluate((k) => new Promise((r) => { const f = () => (--k ? requestAnimationFrame(f) : r()); requestAnimationFrame(f); }), n);
  const at = async (t) => { await page.evaluate((x) => { window.__t = x; }, t); await frames(); };
  // Both layers as they are on screen: the map's canvas (its light read from its drawing buffer through the
  // universeReadPixels hook, never a page screenshot) and the sky's Aladin view under it.
  const snap = () => page.evaluate(() => {
    const m = window.__um, c = document.getElementById('cosmos-canvas'), sky = document.getElementById('aladin-lite-div');
    const d = m.universeDebug(), cs = c && getComputedStyle(c), ss = getComputedStyle(sky);
    const px = m.universeReadPixels();
    let light = 0;
    if (px) { const b = atob(px.data); for (let i = 0; i < b.length; i += 4) light += b.charCodeAt(i) + b.charCodeAt(i + 1) + b.charCodeAt(i + 2); }
    const skyCanvas = [...sky.querySelectorAll('canvas')].some((k) => k.width > 1 && k.height > 1);
    const v = window.__nav.state.getViewState().sky;
    return {
      state: d.state, dissolve: d.dissolve, universeOn: document.body.classList.contains('universe-on'),
      map: { shown: !!cs && cs.display !== 'none', opacity: cs ? Number(cs.opacity) : 0, touches: cs ? cs.pointerEvents : null, light, canvas: d.canvas },
      sky: { shown: ss.visibility === 'visible' && ss.display !== 'none' && skyCanvas, view: v && { ra: v.raDeg, dec: v.decDeg, fov: v.fovDeg } },
      label: document.getElementById('view-label').textContent, checked: document.querySelector('#world-switch [aria-checked="true"]')?.textContent,
      view: d.view
    };
  });
  // What an end state is, compared between the dissolve and the instant switch (the view to 1e-9).
  const endOf = (s) => JSON.stringify({ ...s, dissolve: null, map: { ...s.map, light: undefined }, sky: { ...s.sky, view: s.sky.view && Object.fromEntries(Object.entries(s.sky.view).map(([k, x]) => [k, x.toFixed(6)])) },
    view: { ...s.view, focus: s.view.focus.map((x) => x.toFixed(3)), logD: s.view.logD.toFixed(9), yaw: s.view.yaw.toFixed(9), pitch: s.view.pitch.toFixed(9) } });

  // 1. Lift-off, held at its start: the map is there at opacity 0 over the whole sky.
  await page.click('#world-switch button:last-child');
  await cosmosOn(page);
  await frames();
  let s = await snap();
  assert(s.state === 'on' && s.dissolve?.to === 'map' && s.map.opacity === 0 && s.sky.shown && s.label === 'Observed sky from Earth',
    `lift-off starts on the sky, the map unseen over it: ${JSON.stringify({ ...s, view: 0 })}`);
  // The map draws underneath meanwhile (the data arrives while the clock is held).
  await page.waitForFunction(() => window.__um.universeDebug().layers.web_real?.drawn > 0, null, { timeout: 60000 }).catch(() => {});
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, '1-start.png') });
  await at(200);
  s = await snap();
  assert(s.dissolve?.to === 'map' && Math.abs(s.map.opacity - 0.5) < 0.02 && s.sky.shown && s.map.shown && s.map.light > 0,
    `mid-way both views are on screen, the map at half over the sky, drawing: ${JSON.stringify({ ...s, view: 0 })}`);
  assert(s.label === '3D map' && s.universeOn, `the label turns at the midpoint: ${s.label}`);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, '2-mid.png') });
  await at(400);
  const lifted = await snap();
  assert(!lifted.dissolve && lifted.map.opacity === 1 && !lifted.sky.shown && lifted.label === '3D map' && lifted.checked === 'Universe',
    `lift-off ends on the map alone: ${JSON.stringify({ ...lifted, view: 0 })}`);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, '3-end.png') });
  assert(JSON.stringify(await page.evaluate(() => window.__ev.filter((e) => /^map:/.test(e)))) === '["map:mid:3D map","map:end:3D map"]', 'one midpoint, one end');

  // 2. Landing, held: the sky is back under the fading map at once, and touches go to it.
  await page.evaluate(() => { window.__t = 1000; window.__ev = []; });
  await page.click('#world-switch button:first-child');
  await page.waitForFunction(() => window.__um.universeDebug().dissolve?.to === 'sky', null, { timeout: 10000 });
  s = await snap();
  assert(s.state === 'off' && s.map.opacity === 1 && s.map.touches === 'none' && s.sky.shown && s.label === '3D map', `landing starts on the map over the sky: ${JSON.stringify({ ...s, view: 0 })}`);
  await at(1200);
  s = await snap();
  assert(Math.abs(s.map.opacity - 0.5) < 0.02 && s.map.shown && s.map.light > 0 && s.sky.shown && s.label === 'Observed sky from Earth',
    `mid-way through landing both views are on screen: ${JSON.stringify({ ...s, view: 0 })}`);
  await at(1400);
  const landed = await snap();
  assert(!landed.dissolve && !landed.map.shown && landed.map.canvas?.width === 1 && landed.sky.shown && landed.checked === 'Sky',
    `landing ends on the sky alone, the map's buffers given back: ${JSON.stringify({ ...landed, view: 0 })}`);

  // 3. Animations off: the same switch is instant, in the switch's own task, and ends in exactly the same state.
  await page.evaluate(() => { window.__nav.motion.setAnimationsEnabled(false); window.__ev = []; });
  await page.click('#world-switch button:last-child');
  await page.waitForFunction(() => window.__ev.includes('next-microtask'), null, { timeout: 30000 });
  assert(JSON.stringify(await page.evaluate(() => window.__ev)) === '["state:on","map:mid:3D map","map:end:3D map","next-microtask"]',
    `animations off: lift-off is instant: ${await page.evaluate(() => window.__ev)}`);
  // Read at the next frame: with animations off every element still carries a 0.001 ms transition
  // (style.css), which WebKit applies to the sky's visibility too.
  await frames();
  s = await snap();
  assert(endOf(s) === endOf(lifted), `the instant lift-off ends where the dissolve ended:\n${endOf(s)}\n${endOf(lifted)}`);
  await page.evaluate(() => { window.__ev = []; });
  await page.click('#world-switch button:first-child');
  await page.waitForFunction(() => window.__ev.includes('next-microtask'), null, { timeout: 30000 });
  assert(JSON.stringify(await page.evaluate(() => window.__ev)) === '["state:off","sky:mid:Observed sky from Earth","sky:end:Observed sky from Earth","next-microtask"]',
    `animations off: landing is instant: ${await page.evaluate(() => window.__ev)}`);
  await frames();
  s = await snap();
  assert(endOf(s) === endOf(landed), `the instant landing ends where the dissolve ended:\n${endOf(s)}\n${endOf(landed)}`);
  await page.evaluate(() => window.__nav.motion.setAnimationsEnabled(true));

  // 4. An input mid-way completes the switch (the clock stays held: it is the input, not time, that ends it).
  await page.evaluate(() => { window.__t = 5000; });
  await page.click('#world-switch button:last-child');
  await cosmosOn(page);
  await at(5200);
  assert((await snap()).dissolve?.to === 'map', 'held mid-way through lift-off');
  await page.mouse.move(195, 600);
  await page.mouse.down();
  await page.mouse.up();
  await frames();
  s = await snap();
  assert(endOf(s) === endOf({ ...lifted, view: s.view }), `a touch mid-way through lift-off completes it:\n${endOf(s)}\n${endOf({ ...lifted, view: s.view })}`);
  await page.evaluate(() => { window.__t = 6000; });
  await page.click('#world-switch button:first-child');
  await page.waitForFunction(() => window.__um.universeDebug().dissolve?.to === 'sky', null, { timeout: 10000 });
  await at(6200);
  await page.keyboard.press('Shift');
  await frames();
  s = await snap();
  assert(endOf(s) === endOf({ ...landed, sky: s.sky, view: s.view }) && s.sky.shown, `a key mid-way through landing completes it: ${endOf(s)}`);

  // 5. In real time each runs to completion, and in no frame are both views gone.
  await page.evaluate(() => {
    window.__um.setDissolveClock(null);
    window.__frames = [];
    const c = () => document.getElementById('cosmos-canvas');
    const f = () => {
      const k = c(), cs = k && getComputedStyle(k), ss = getComputedStyle(document.getElementById('aladin-lite-div'));
      window.__frames.push({ map: cs && cs.display !== 'none' ? Number(cs.opacity) : 0, sky: ss.visibility === 'visible' });
      window.__sampling = requestAnimationFrame(f);
    };
    window.__sampling = requestAnimationFrame(f);
    window.__ev = [];
  });
  for (const [button, to] of [['last', 'map'], ['first', 'sky']]) {
    await page.click(`#world-switch button:${button}-child`);
    await page.waitForFunction((x) => window.__ev.some((e) => e.startsWith(`${x}:end`)), to, { timeout: 10000 });
  }
  const run = await page.evaluate(() => { cancelAnimationFrame(window.__sampling); return { frames: window.__frames, ev: window.__ev }; });
  const blank = run.frames.filter((f) => !f.sky && f.map < 1);
  assert(blank.length === 0, `a frame with neither view whole: ${JSON.stringify(blank.slice(0, 3))}`);
  assert(run.frames.filter((f) => f.sky && f.map > 0.05 && f.map < 0.95).length >= 4, `the dissolves are seen in frames: ${JSON.stringify(run.frames.map((f) => f.map.toFixed(2)))}`);
  assert(['map:mid', 'map:end', 'sky:mid', 'sky:end'].every((p) => run.ev.some((e) => e.startsWith(p))), `both ran to completion: ${run.ev}`);
  s = await snap();
  assert(endOf(s) === endOf({ ...landed, sky: s.sky }) && s.sky.shown, `real time ends as the instant switch does: ${endOf(s)}`);

  // 6. The "Earth's surface" rung lands through the same dissolve.
  await page.click('#world-switch button:last-child');
  await page.waitForFunction(() => window.__ev.filter((e) => e.startsWith('map:end')).length === 2, null, { timeout: 10000 });
  await page.evaluate(() => { window.__ev = []; });
  // (Clicked in the page: on a phone the open legend can stand where the ladder is.)
  await page.evaluate(() => document.querySelector('#universe-ladder [data-rung="earth-surface"]').click());
  await page.waitForFunction(() => window.__ev.some((e) => e.startsWith('sky:end')), null, { timeout: 30000 });
  const ev = await page.evaluate(() => window.__ev);
  assert(JSON.stringify(ev) === '["state:off","next-microtask","sky:mid:Observed sky from Earth","sky:end:Observed sky from Earth"]', `the rung lands by the dissolve: ${ev}`);
  s = await snap();
  assert(!s.map.shown && s.map.canvas?.width === 1 && s.sky.shown && s.state === 'off', `and ends on the sky: ${JSON.stringify({ ...s, view: 0 })}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: the Local Group and the nearby stars are drawn from the fixture, each as bright as it looks from the eye, and named', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 390, height: 844 }, beforeGoto: routeUniverseFixture });
  await cosmosOn(page);
  const shots = process.env.UNIVERSE_SHOTS;
  const shot = async (name) => { if (shots) { await mkdir(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }); } };
  let d;
  for (let i = 0; i < 120; i++) {
    d = await universeDebug(page);
    if (d.data?.layers?.localvolume?.state === 'ready' && d.data?.layers?.stars_near?.state === 'ready' && d.data?.layers?.stars_named?.state === 'ready') break;
    await page.waitForTimeout(250);
  }
  assert(d.data.layers.localvolume.state === 'ready' && d.data.layers.stars_near.state === 'ready', `the two layers load: ${JSON.stringify(d.data.layers)}`);
  const MPC_M = 3.0856775814913673e22, PC_M = MPC_M / 1e6;
  // Andromeda in the middle of the Local Group's scale (the ladder's rung, 10^22.75 m), seen from the side so Earth is off-centre.
  const m31 = [0.5621, 0.106, 0.5019].map((x) => x * MPC_M);
  const settle = async (view) => {
    await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v), view);
    await page.waitForTimeout(700);   // past the 400 ms arrival fade
    return universeDebug(page);
  };
  // What the map draws, read from its drawing buffer in the same task as the frame (universeReadPixels),
  // never a page screenshot: on WebKit a screenshot can capture a WebGL canvas's cleared buffer once the
  // render loop sleeps (no preserveDrawingBuffer). Overlays are not in the buffer, so nothing covers it.
  const canvasShot = async (clip) => {
    const r = await page.evaluate(async (c) => (await import('./js/universe/mode.js')).universeReadPixels(c), clip || null);
    return { w: r.w, h: r.h, ch: r.ch, data: Buffer.from(r.data, 'base64') };
  };
  const brightAround = async (p, radius = 6) => {
    const img = await canvasShot({ x: Math.round(p.x) - radius, y: Math.round(p.y) - radius, width: 2 * radius, height: 2 * radius });
    let best = 0;
    for (let k = 0; k < img.data.length; k += img.ch) best = Math.max(best, img.data[k] + img.data[k + 1] + img.data[k + 2]);
    return best;
  };
  // Where the light near a point is: the brightest pixel within `radius` and its offset (to tell "dimmer" from "elsewhere").
  const brightestNear = async (p, radius = 60) => {
    const x0 = Math.max(0, Math.round(p.x) - radius), y0 = Math.max(0, Math.round(p.y) - radius);
    const img = await canvasShot({ x: x0, y: y0, width: 2 * radius, height: 2 * radius });
    let best = 0, at = null;
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
      const k = (y * img.w + x) * img.ch, v = img.data[k] + img.data[k + 1] + img.data[k + 2];
      if (v > best) { best = v; at = [x * (2 * radius) / img.w + x0 - p.x, y * (2 * radius) / img.h + y0 - p.y].map((c) => Math.round(c)); }
    }
    return { best, at };
  };
  const markerNames = () => page.evaluate(() => [...document.querySelectorAll('#universe-marks > div')].filter((m) => m.style.display !== 'none').map((m) => m.textContent));
  const projectOnPage = (posM) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), posM);

  d = await settle({ focus: m31, logD: 22.75, yaw: 0.9, pitch: 0.35 });
  // Andromeda's glow is a layer of its own (its model may replace it; galaxymodel.js): this fixture has no model.
  assert(d.layers.localvolume.drawn + d.layers.andromeda_glow.drawn === 5 && d.layers.andromeda_glow.drawn === 1,
    `every fixture galaxy is drawn: ${JSON.stringify([d.layers.localvolume, d.layers.andromeda_glow])}`);
  const lmc = await projectOnPage([0.0027, 0.0169, -0.0465].map((x) => x * MPC_M));
  const m31p = await projectOnPage(m31);
  assert(m31p && Math.abs(m31p.x - 195) < 2 && Math.abs(m31p.y - 422) < 2, `Andromeda is at the centre: ${JSON.stringify(m31p)}`);
  const m31Light = await brightAround(m31p);
  assert(m31Light > 60, `Andromeda glows at its place: ${m31Light} at ${JSON.stringify(m31p)}`);
  const names = await markerNames();
  assert(names.some((n) => /Andromeda \(M31\)/.test(n)) && names.some((n) => /Triangulum/.test(n)) && names.some((n) => /Earth/.test(n)), `the major galaxies and Earth are named: ${names}`);
  const lmcLight = lmc && await brightAround(lmc);
  console.log(`      local group light: LMC ${lmcLight}, Andromeda ${m31Light}; LMC brightest near ${JSON.stringify(await brightestNear(lmc, 20))}`);
  if (!(lmcLight > 150)) {
    const near = await brightestNear(lmc), m31near = await brightestNear(m31p);
    assert(false, `the Large Magellanic Cloud, beside the Milky Way, is bright: ${lmcLight} at ${JSON.stringify(lmc)}; brightest within 60 px ${JSON.stringify(near)}; ` +
      `Andromeda ${m31Light}, brightest near it ${JSON.stringify(m31near)}; GPU point sizes ${JSON.stringify(d.pointSizeRange)}; layer ${JSON.stringify(d.layers.localvolume)}`);
  }
  assert(/million light-years/.test(d.readout), `the readout speaks millions of light-years: ${d.readout}`);
  await shot('local-group');

  // H9: pulled far back the Local Group is part of the web's census; up close a galaxy carries its own light.
  // The nearby stars: Sirius in the middle at the nearby-star scale (10^17.3 m, 6 light-years), Earth beside it.
  const sirius = [-0.4943, 2.4768, -0.7585].map((x) => x * PC_M);
  d = await settle({ focus: sirius, logD: 17.3, yaw: 0.9, pitch: 0.35 });
  assert(d.layers.stars_near.drawn > 1000, `the measured stars are drawn: ${JSON.stringify(d.layers.stars_near)}`);
  await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
  await shot('nearby-stars');
  const img = await canvasShot();
  let stars = 0;
  for (let y = 140; y < img.h - 90; y += 1) for (let x = 0; x < img.w; x += 1) { const k = (y * img.w + x) * img.ch; if (img.data[k] + img.data[k + 1] + img.data[k + 2] > 150) stars++; }
  // The fixture holds 9,000 synthetic stars, mostly faint (five times sparser than the real build): a few shine here.
  assert(stars > 8, `stars shine at the nearby-star scale: ${stars} bright pixels`);
  const siriusP = await projectOnPage(sirius);
  const siriusLight = await brightAround(siriusP);
  assert(siriusLight > 200, `Sirius shines at its place: ${siriusLight} at ${JSON.stringify(siriusP)}`);
  const starNames = await markerNames();
  assert(starNames.some((n) => /Sirius/.test(n)) && starNames.some((n) => /Earth/.test(n)), `named stars and Earth are marked: ${starNames}`);
  // (Held, not necessarily drawn: a point layer skips its chunks outside the view.)
  assert(d.layers.localvolume.resident + d.layers.andromeda_glow.resident === 5 && /light-years/.test(d.readout),
    `the galaxies stay in the scene (faint, far away): ${d.readout} ${JSON.stringify([d.layers.localvolume, d.layers.andromeda_glow])}`);
  await shot('nearby-stars');

  // From outside the bubble (10^18.8 m) the stars are a cloud; by 10^20.3 m they have handed over (rule H4).
  d = await settle({ focus: [0, 0, 0], logD: 18.8, yaw: 0.5, pitch: 0.4 });
  assert(d.layers.stars_near.drawn > 1000, 'the bubble is drawn from outside');
  await shot('star-bubble');
  d = await settle({ focus: [0, 0, 0], logD: 20.3, yaw: 0.5, pitch: 0.4 });
  assert(d.layers.stars_near.drawn === 0, `beyond the measured bubble its stars have faded out: ${JSON.stringify(d.layers.stars_near)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: the Solar System at the app clock: true-size bodies lit by the real Sun, orbit guides, small bodies, spacecraft, markers that give way', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 390, height: 844 }, beforeGoto: routeUniverseFixture });
  await cosmosOn(page);
  const shots = process.env.UNIVERSE_SHOTS;
  const shot = async (name) => { if (shots) { await mkdir(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }); } };
  await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
  // A fixed instant: the views below are framed for where the bodies are then (the Moon moves 13 degrees a
  // day). 09:00 UTC on 4 Dec 2026 puts the Moon's dot just beside the text "Earth", where its name used to be
  // dropped (Checks 47292682041); names now take the other side or half a line up (markers.js).
  await page.evaluate(async () => (await import('./js/clock.js')).setAppTime(new Date('2026-12-04T09:00:00Z')));
  const read = async (clip) => {
    const r = await page.evaluate(async (c) => (await import('./js/universe/mode.js')).universeReadPixels(c), clip || null);
    return { w: r.w, h: r.h, ch: r.ch, data: Buffer.from(r.data, 'base64') };
  };
  const settle = async (view) => {
    await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v), view);
    await page.waitForTimeout(600);
    return universeDebug(page);
  };
  // Where the bodies are at the app clock, as the map computes them.
  const bodies = await page.evaluate(async () => {
    const { bodyPositions } = await import('./js/universe/solarsystem.js');
    const { appNow } = await import('./js/clock.js');
    return bodyPositions(appNow());
  });
  const onPage = (posM) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), posM);
  const markerNames = () => page.evaluate(() => [...document.querySelectorAll('#universe-marks > div')]
    .filter((m) => m.style.display !== 'none' && Number(m.style.opacity || 1) > 0.5).map((m) => m.textContent));
  const sum = (img, x, y) => { const k = (y * img.w + x) * img.ch; return img.data[k] + img.data[k + 1] + img.data[k + 2]; };

  // The small bodies and spacecraft files arrive with the rest of the fixture.
  for (let i = 0; i < 120; i++) {
    const dd = await universeDebug(page);
    if (dd.data?.layers?.smallbodies?.state === 'ready' && dd.data?.layers?.spacecraft?.state === 'ready') break;
    await page.waitForTimeout(250);
  }
  // 1. The Solar System's scale (the ladder's rung, 10^12.85 m), focus the Sun: the Sun shines, planets are named, orbits frame them.
  let d = await settle({ focus: bodies.sun, logD: 12.85, yaw: 0.6, pitch: 0.5 });
  assert(d.layers.smallbodies.drawn > 2000, `the fixture's small bodies are drawn at the clock: ${JSON.stringify(d.layers.smallbodies)}`);
  assert(d.layers.bodies.drawn === 11, `the Sun, eight planets, Pluto and the Moon are drawn: ${JSON.stringify(d.layers.bodies)}`);
  const sunP = await onPage(bodies.sun);
  const around = await read({ x: Math.round(sunP.x) - 4, y: Math.round(sunP.y) - 4, width: 8, height: 8 });
  let sunBest = 0;
  for (let y = 0; y < around.h; y++) for (let x = 0; x < around.w; x++) sunBest = Math.max(sunBest, sum(around, x, y));
  assert(sunBest > 500, `the Sun shines at its place: ${sunBest}`);
  const names = await markerNames();
  for (const n of ['Jupiter', 'Saturn', 'Sun']) assert(names.some((x) => x.includes(n)), `${n} is named at this scale: ${names}`);
  // What the planets' positions are worth, in plain words, while the Solar System is in view.
  const solarLine = () => page.evaluate(() => [...document.querySelectorAll('#cosmos-legend p')].find((p) => /8 million km/.test(p.textContent)));
  assert(await page.evaluate(() => [...document.querySelectorAll('#cosmos-legend p')].some((p) => !p.hidden && /Saturn/.test(p.textContent) && /8 million km/.test(p.textContent))),
    'the legend states the planets\' measured accuracy while the Solar System is in view');
  // Orbit guides: faint lines away from any body (count dim-but-lit pixels on the canvas).
  const whole = await read();
  let guide = 0;
  for (let y = 0; y < whole.h; y += 2) for (let x = 0; x < whole.w; x += 2) { const v = sum(whole, x, y); if (v > 60 && v < 400) guide++; }
  assert(guide > 100, `orbit guides are drawn: ${guide} pixels`);
  await shot('solar-system');

  // 2. Jupiter close up: a disc of its true radius, lit on the side facing the Sun.
  const jupiter = bodies.jupiter;
  d = await settle({ focus: jupiter, logD: Math.log10(69911e3 * 6), yaw: 0.6, pitch: 0.2 });
  const fsInfo = await page.evaluate(async (q) => {
    const m = await import('./js/universe/mode.js');
    const { sizePx } = await import('./js/universe/camera.js');
    const dbg = m.universeDebug();
    const p = m.universeProject(q.j);
    // The Sun's direction on screen from Jupiter: project a point 0.1 radius toward the Sun.
    const toSun = q.s.map((x, k) => x - q.j[k]), n = Math.hypot(...toSun);
    const sunward = m.universeProject(q.j.map((x, k) => x + toSun[k] / n * 69911e3 * 0.6));
    return { p, sunward, radiusPx: sizePx({ d: 10 ** dbg.view.logD, fy: 1 / Math.tan(20 * Math.PI / 180), cssH: 390 }, 69911e3, p.w) };
  }, { j: jupiter, s: bodies.sun });
  const img = await read();
  // Measure the disc's radius from its centre toward the Sun on screen: that side is lit to the limb
  // (the night side is darker than the sky, so its edge cannot be found against it).
  const ux = fsInfo.sunward.x - fsInfo.p.x, uy = fsInfo.sunward.y - fsInfo.p.y, un = Math.hypot(ux, uy);
  const bg = sum(img, 2, 2) + 6;   // the sky's own value in a corner, plus a margin
  let measured = 0;
  for (let t = 0; t < 400; t += 0.25) {
    const x = Math.round(fsInfo.p.x + ux / un * t), y = Math.round(fsInfo.p.y + uy / un * t);
    if (x < 0 || y < 0 || x >= img.w || y >= img.h || sum(img, x, y) <= bg) break;
    measured = t;
  }
  assert(Math.abs(measured / fsInfo.radiusPx - 1) < 0.06, `Jupiter's disc is its true size: ${measured} px against ${fsInfo.radiusPx.toFixed(1)} px`);
  // Day side: the point toward the Sun is lit, the opposite point dark.
  const sx = Math.round(fsInfo.sunward.x), sy = Math.round(fsInfo.sunward.y);
  const ox = Math.round(2 * fsInfo.p.x - fsInfo.sunward.x), oy = Math.round(2 * fsInfo.p.y - fsInfo.sunward.y);
  assert(sum(img, sx, sy) > 3 * sum(img, ox, oy) && sum(img, sx, sy) > 200, `lit toward the Sun (${sum(img, sx, sy)}), dark away (${sum(img, ox, oy)})`);
  await shot('jupiter');

  // 3. Earth and the Moon (10^9.05 m, the ladder's Moon distance, focus Earth): the Moon is marked; Earth is
  // about 6 px across, so its own marker is still there (H2 hands it over between 10^9.06 and 10^8.76 m on a phone).
  d = await settle({ focus: [0, 0, 0], logD: 9.05, yaw: 0.6, pitch: 0.3 });
  assert(d.layers.smallbodies.drawn === 0, `the belts do not paint over the Earth and Moon (rule H4): ${JSON.stringify(d.layers.smallbodies)}`);
  const em = await markerNames();
  assert(em.some((x) => x.includes('Moon')) && em.some((x) => x === 'Earth'), `at 10^9 m the Moon and Earth are marked: ${em}`);
  assert(!em.some((x) => /Venus|Mercury/.test(x)), `planets tens of millions of km behind are not named in the Earth and Moon's scene: ${em}`);
  await shot('earth-moon');
  d = await settle({ focus: [0, 0, 0], logD: 8.6, yaw: 0.6, pitch: 0.3 });
  const close = await markerNames();
  assert(!close.some((x) => x === 'Earth'), `closer in, the globe is large enough to see and its marker has given way: ${close}`);
  // Voyager 1, about 170 AU out: marked where its published state, extended to the clock, puts it.
  d = await settle({ focus: bodies.sun, logD: 13.9, yaw: 0.6, pitch: 0.5 });
  const outer = await markerNames();
  assert(outer.some((x) => x.includes('Voyager 1')), `Voyager 1 is marked at the scale of the heliosphere: ${outer}`);
  await shot('outer-solar-system');
  // 4. Far out (10^15 m), the planets have collapsed into the Sun (H3): no planet names, the Sun's own only.
  d = await settle({ focus: bodies.sun, logD: 15, yaw: 0.6, pitch: 0.5 });
  const far = await markerNames();
  assert(!far.some((x) => /Jupiter|Saturn|Mars/.test(x)), `planets collapse into the Sun from afar: ${far}`);
  await settle({ focus: [0, 0, 0], logD: 22.75, yaw: 0.6, pitch: 0.5 });
  assert(await page.evaluate(() => ![...document.querySelectorAll('#cosmos-legend p')].some((p) => !p.hidden && /8 million km/.test(p.textContent))),
    'the Solar System\'s accuracy line goes with the Solar System');
  void solarLine;
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// Saturn's rings (js/universe/layers/rings.js): an annulus in Saturn's equator plane, depth tested against the
// globe, lit by single scattering on the Sun's side and by transmitted light on the other, with Saturn's oblate
// shadow on them. Read from the drawing buffer at 1 Oct 2017, when the Sun stood 26 degrees above the rings'
// north face. The far rings behind the globe are checked against the same frame drawn without the rings (their
// draw skipped by a stand-in drawElements): the globe's pixels there must not change, the near rings' must.
// RINGS_SHOTS=<folder> also writes the owner's pictures (1280 x 800 at 2x, from the drawing buffer);
// RINGS_SHOTS_LIST=lit,close keeps only those.
await scenario('universe map: Saturn\'s rings: in its equator plane, lit and transmitting, Saturn\'s shadow on them, the globe hiding the far side', async () => {
  const DATE = '2017-10-01T00:00:00Z', A = 60268e3;
  const sub = (a, b) => a.map((x, k) => x - b[k]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = (a) => { const n = Math.hypot(...a); return a.map((x) => x / n); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const open = async (viewport, deviceScaleFactor) => {
    const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport, deviceScaleFactor, beforeGoto: routeUniverseFixture });
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    await page.evaluate(async (d) => (await import('./js/clock.js')).setAppTime(new Date(d)), DATE);
    // A stand-in drawElements that skips the rings' draw (the program with uFlat) while __hideRings is set.
    await page.evaluate(() => {
      const proto = WebGL2RenderingContext.prototype, draw = proto.drawElements;
      proto.drawElements = function (...args) {
        if (/** @type {any} */ (window).__hideRings) {
          const p = this.getParameter(this.CURRENT_PROGRAM);
          if (p && this.getUniformLocation(p, 'uFlat')) return;
        }
        return draw.apply(this, args);
      };
    });
    const g = await page.evaluate(async (d) => {
      const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(d));
      return { sat: ss.positionsM.saturn, sun: ss.positionsM.sun, rot: ss.rotations.saturn };
    }, DATE);
    // The ring plane's axes: e1 toward the Sun, e2 a quarter turn on; nLit the pole on the Sun's side.
    const n = [g.rot[6], g.rot[7], g.rot[8]], s = unit(sub(g.sun, g.sat)), sn = dot(s, n);
    const e1 = unit(s.map((x, k) => x - sn * n[k])), e2 = cross(n, e1), nLit = n.map((x) => x * Math.sign(sn));
    const at = (r, deg) => { const t = deg * Math.PI / 180; return g.sat.map((x, k) => x + A * r * (Math.cos(t) * e1[k] + Math.sin(t) * e2[k])); };
    const view = (el, az, logD, focus = g.sat) => {
      const a = el * Math.PI / 180, z = az * Math.PI / 180;
      const b = [0, 1, 2].map((k) => Math.cos(a) * (Math.cos(z) * e1[k] + Math.sin(z) * e2[k]) + Math.sin(a) * nLit[k]);
      return { focus, logD, yaw: Math.atan2(b[1], b[0]), pitch: Math.asin(b[2]) };
    };
    const set = async (v) => {
      await page.evaluate(async (x) => (await import('./js/universe/mode.js')).universeSetView(x), v);
      await page.waitForTimeout(400);
    };
    const read = async (hide = false) => {
      const r = await page.evaluate(async (h) => {
        /** @type {any} */ (window).__hideRings = h;
        const img = (await import('./js/universe/mode.js')).universeReadPixels(null);
        /** @type {any} */ (window).__hideRings = false;
        return img;
      }, hide);
      return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
    };
    const onPage = (posM) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), posM);
    return { ctx, page, g, sunElevationDeg: Math.asin(Math.abs(sn)) * 180 / Math.PI, at, view, set, read, onPage };
  };
  const sumAt = (img, p, dpr = 1) => {
    const x = Math.round(p.x * dpr), y = Math.round(p.y * dpr), k = (y * img.w + x) * 4;
    return img.data[k] + img.data[k + 1] + img.data[k + 2];
  };

  const m = await open({ width: 800, height: 600 }, 1);
  assert(m.sunElevationDeg > 24 && m.sunElevationDeg < 28, `the Sun ${m.sunElevationDeg.toFixed(1)} degrees above the rings on ${DATE}`);
  const logD = Math.log10(8 * A);
  // 1. 30 degrees above the lit face, 60 degrees round from the Sun.
  await m.set(m.view(30, 60, logD));
  const d1 = await universeDebug(m.page);
  assert(d1.layers.rings?.drawn === 1, `the rings are drawn: ${JSON.stringify(d1.layers.rings)}`);
  const lit = await m.read(), bare = await m.read(true);
  const P = async (r, deg) => m.onPage(m.at(r, deg));
  const ansaB = sumAt(lit, await P(1.75, -30)), gapIn = sumAt(lit, await P(1.04, -30));
  assert(ansaB > 150 && ansaB > 4 * gapIn + 20, `the B ring's ansa (${ansaB}) outshines the gap between ring and globe (${gapIn})`);
  const cassini = sumAt(lit, await P((117507 + 122340) / 2 / 60268, -30));
  assert(cassini < 0.7 * ansaB, `the Cassini Division (${cassini}) is darker than the B ring (${ansaB})`);
  const shadowed = sumAt(lit, await P(1.65, 180)), litTwin = sumAt(lit, await P(1.65, -60));
  assert(litTwin > 120 && shadowed < 0.35 * litTwin, `the B ring in Saturn's shadow (${shadowed}) is dark beside the lit B ring (${litTwin})`);
  const farP = await P(1.5, 240), nearP = await P(1.5, 60);
  const far = [sumAt(lit, farP), sumAt(bare, farP)], nearRing = [sumAt(lit, nearP), sumAt(bare, nearP)];
  assert(far[1] > 60, `the far point is on the lit globe: ${far[1]}`);
  assert(Math.abs(far[0] - far[1]) <= 6, `the globe hides the rings behind it: ${far[0]} with rings, ${far[1]} without`);
  assert(Math.abs(nearRing[0] - nearRing[1]) > 20, `the rings in front of the globe cover it: ${nearRing[0]} with rings, ${nearRing[1]} without`);
  // 2. From the unlit face: transmitted light, brightest where the rings are thin (the C ring outshines the B ring).
  await m.set(m.view(-25, 60, logD));
  const under = await m.read();
  const cUnder = sumAt(under, await P(1.4, -30)), bUnder = sumAt(under, await P(1.75, -30));
  assert(cUnder > bUnder + 5 && bUnder < ansaB / 2, `from the unlit face the C ring (${cUnder}) outshines the B ring (${bUnder}), dimmer than its lit face (${ansaB})`);
  // 3. One degree from edge-on: a thin line at the ansa.
  await m.set(m.view(1, 60, logD));
  const edge = await m.read();
  const ea = await P(1.75, -30);
  let rows = 0;
  for (let y = Math.round(ea.y) - 40; y <= Math.round(ea.y) + 40; y++) if (sumAt(edge, { x: ea.x, y }) > 30) rows++;
  assert(rows >= 1 && rows <= 8, `nearly edge-on the rings are a line: ${rows} px tall at the ansa`);
  // Second pass. 4. As bright as the globe: the lit B ring's ansa against the lit globe in the same frame (version 1: about half).
  console.log(`      rings: B ansa ${ansaB}, lit globe ${far[1]}, C under ${cUnder}, B under ${bUnder}`);
  assert(ansaB > 0.75 * far[1], `the lit B ring (${ansaB}) reads about as bright as the lit globe (${far[1]})`);
  // 5. Ringlets: across the B ring at its ansa the brightness rises and falls (version 1: one flat band).
  let turns = 0, prevV = null, prevS = 0;
  for (let r = 1.56; r <= 1.94; r += 0.004) {
    const v = sumAt(lit, await P(r, -30));
    if (prevV !== null && Math.abs(v - prevV) >= 3) { const sg = Math.sign(v - prevV); if (prevS && sg !== prevS) turns++; prevS = sg; }
    prevV = v;
  }
  assert(turns >= 6, `the B ring has ringlets: ${turns} turns in brightness across it`);
  // 6. The rings' shadow on the globe: from 20 degrees below the rings, globe points south of the rings whose way to
  // the Sun crosses the B ring are dark beside ones whose way crosses the Cassini Division (both uncovered by the rings).
  const sv = m.view(-20, 40, Math.log10(3.6 * A));
  await m.set(sv);
  const withR = await m.read(), noR = await m.read(true);
  const rot = m.g.rot, toB = (v) => [0, 1, 2].map((i) => rot[3 * i] * v[0] + rot[3 * i + 1] * v[1] + rot[3 * i + 2] * v[2]);
  const toW = (v) => [0, 1, 2].map((i) => rot[i] * v[0] + rot[3 + i] * v[1] + rot[6 + i] * v[2]);
  const sb = toB(unit(sub(m.g.sun, m.g.sat))), eyeDir = [0, 1, 2].map((k) => Math.cos(sv.pitch) * (k === 0 ? Math.cos(sv.yaw) : k === 1 ? Math.sin(sv.yaw) : 0) + (k === 2 ? Math.sin(sv.pitch) : 0));
  const eb = toB(eyeDir), q = 54364 / 60268;
  const globeAt = (rCross, phiOff) => {
    const phi = Math.atan2(eb[1], eb[0]) + phiOff;
    for (let lat = -0.001; lat > -1.5; lat -= 0.0005) {
      const pt = [Math.cos(lat) * Math.cos(phi), Math.cos(lat) * Math.sin(phi), q * Math.sin(lat)], t = -pt[2] / sb[2];
      if (Math.hypot(pt[0] + t * sb[0], pt[1] + t * sb[1]) >= rCross) return pt;
    }
    return null;
  };
  let pairs = 0;
  for (const off of [-0.6, -0.4, -0.2, 0, 0.2]) {
    const pB = globeAt(1.65, off), pC = globeAt((117507 + 122340) / 2 / 60268 + 0.01, off);
    if (!pB || !pC) continue;
    const xB = await m.onPage(m.g.sat.map((x, k) => x + A * toW(pB)[k])), xC = await m.onPage(m.g.sat.map((x, k) => x + A * toW(pC)[k]));
    const [b1, b0, c1, c0] = [sumAt(withR, xB), sumAt(noR, xB), sumAt(withR, xC), sumAt(noR, xC)];
    if (Math.abs(b1 - b0) > 4 || Math.abs(c1 - c0) > 4 || c0 < 60) continue;   // covered by the rings in front, or unlit
    console.log(`      ring shadow at offset ${off}: under B ${b0}, under the Cassini Division ${c0}`);
    assert(b0 < 0.45 * c0, `the B ring's shadow on the globe (${b0}) is dark beside the Cassini Division's (${c0})`);
    pairs++;
  }
  assert(pairs >= 1, 'at least one pair of globe points under the rings\' shadow was in view');
  assert(m.page.__errors.length === 0, `page errors: ${m.page.__errors.join('; ')}`);
  await m.ctx.close();

  // The owner's pictures, from the drawing buffer.
  const shots = process.env.RINGS_SHOTS;
  if (shots) {
    const only = (process.env.RINGS_SHOTS_LIST || '').split(',').filter(Boolean);
    await mkdir(shots, { recursive: true });
    const p = await open({ width: 1280, height: 800 }, 2);
    const close = p.view(35, 95, Math.log10(2.4 * A), p.at(1.8, 150));
    const views = { lit: p.view(30, 60, Math.log10(6 * A)), unlit: p.view(-30, 60, Math.log10(6 * A)), edge: p.view(2, 45, Math.log10(6 * A)), close,
      // Skimming the ring plane close up (2,000 km above the A ring), and the rings' shadow on the globe.
      skim: p.view(3, 100, Math.log10(0.6 * A), p.at(2.0, 150)), shadow: p.view(10, 80, Math.log10(3.6 * A)),
      // Close: 2,400 km from the A ring, 6 degrees above it (the simulated clumps show as streaks along the orbit).
      near: p.view(6, 100, Math.log10(0.04 * A), p.at(2.15, 150)) };
    for (const [name, v] of Object.entries(views)) {
      if (only.length && !only.includes(name)) continue;
      await p.set(v);
      const img = await p.read();
      const crc = (buf) => { const b = Buffer.alloc(4); b.writeUInt32BE(zlib.crc32(buf) >>> 0); return b; };
      const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 6;
      const raw = Buffer.alloc((img.w * 4 + 1) * img.h);
      for (let y = 0; y < img.h; y++) img.data.copy(raw, y * (img.w * 4 + 1) + 1, y * img.w * 4, (y + 1) * img.w * 4);
      // Opaque: the canvas's own alpha is not the picture's.
      for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) raw[y * (img.w * 4 + 1) + 1 + x * 4 + 3] = 255;
      const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
      await (await import('node:fs/promises')).writeFile(path.join(shots, `saturn-${name}-${ENGINE}.png`), png);
    }
    await p.ctx.close();
  }
});

// The fixture's 2,837 small bodies never clipped; the real belt (86,000 bodies, the committed build under
// universe/, served as the site serves it) added up to a white slab over the Sun and the inner planets at
// 10^12.5 m, because small bodies are drawn straight to the screen at a fixed light per body (H8: no
// exposure). Each body's light now falls as 1/scale^2 beyond 10^12.4 m (smallbodies.js smallBodyLight).
// Measured at this view (390 x 844, focus the Sun, yaw 0.6, pitch 0.5) on 4 Dec 2026: pixels with a
// channel at 255 were 1.39% before the fix on Chromium and WebKit, and 0.0003% after (one pixel, the
// Sun's core). The bound, 0.01% (33 pixels), is 30 times what the fix leaves and a hundredth of the fault.
// Small bodies never pass through the web's light buffer, so the 8-bit fallback (no half-float buffers)
// must read the same: it runs a second time with those extensions hidden.
await scenario('universe map: the real asteroid belt at 10^12.5 m is faint light, not a white slab, with half-float buffers or the 8-bit fallback', async () => {
  const SATURATED_MAX = 0.0001;
  const results = {};
  for (const format of ['rgba16f', 'rgba8']) {
    const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 390, height: 844 }, beforeGoto: async (c) => {
      if (format === 'rgba8') {
        await c.addInitScript(() => {
          const get = WebGL2RenderingContext.prototype.getExtension;
          WebGL2RenderingContext.prototype.getExtension = function (name) { return /color_buffer_(half_)?float/i.test(name) ? null : get.call(this, name); };
        });
      }
    } });
    await cosmosOn(page);
    // The half-float leg needs a device that renders into half floats; without them the 8-bit leg still runs.
    if (format === 'rgba16f' && !(await offersHalfFloat(page))) {
      skipLeg('the asteroid belt with half-float buffers: no half-float here');
      await ctx.close();
      continue;
    }
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    // The light buffer is made the first time the web is drawn, in the format kept for the session: on the
    // whole universe the map opens on, where the web is always in view (at 10^12.5 m it may not be drawn).
    const opening = await mapSettledWithWeb(page, `${format}: the opening view settles`);
    assert(opening.light?.format === format, `${format}: the light buffer is ${format} as asked, on the opening view: ${JSON.stringify(opening.light)}`);
    await page.evaluate(async () => (await import('./js/clock.js')).setAppTime(new Date('2026-12-04T09:00:00Z')));
    let d;
    for (let i = 0; i < 120; i++) {
      d = await universeDebug(page);
      if (d.data?.layers?.smallbodies?.state === 'ready') break;
      await page.waitForTimeout(250);
    }
    assert(d.data?.layers?.smallbodies?.state === 'ready', `the real build's small bodies load: ${JSON.stringify(d.data?.layers?.smallbodies)}`);
    const bodies = await page.evaluate(async () => (await import('./js/universe/solarsystem.js')).bodyPositions((await import('./js/clock.js')).appNow()));
    await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v), { focus: bodies.sun, logD: 12.5, yaw: 0.6, pitch: 0.5 });
    // The web's light (whose buffer's format is the leg's point) is in, and the view drawn and at rest.
    await mapSettledWithWeb(page, `${format}: the belt's view settles`);
    // The drawing buffer, and where points of the main belt's annulus (2.2 to 3.2 AU from the Sun, in the
    // ecliptic; no planet's orbit guide crosses it) fall on it.
    const r = await page.evaluate(async (sun) => {
      const m = await import('./js/universe/mode.js');
      const img = m.universeReadPixels(null);
      const AU = 1.495978707e11, eps = 84381.448 / 3600 * Math.PI / 180;
      // Points of an annulus [fromAu, toAu] about the Sun in the ecliptic, on the page.
      const ring = (fromAu, toAu) => {
        const at = [];
        for (let i = 0; i < 4000; i++) {
          const rad = (fromAu + (toAu - fromAu) * (i % 40) / 39) * AU, th = Math.floor(i / 40) / 100 * 2 * Math.PI;
          const x = rad * Math.cos(th), y = rad * Math.sin(th);
          const p = m.universeProject([sun[0] + x, sun[1] + y * Math.cos(eps), sun[2] + y * Math.sin(eps)]);
          if (p) at.push([p.x, p.y]);
        }
        return at;
      };
      // The belt, and for comparison an empty annulus between Jupiter's and Saturn's orbits.
      return { img, belt: ring(2.2, 3.2), gap: ring(6.5, 8.5), dpr: window.devicePixelRatio, stats: m.universeDebug().layers.smallbodies, light: m.universeDebug().light?.format };
    }, bodies.sun);
    const data = Buffer.from(r.img.data, 'base64'), w = r.img.w, h = r.img.h, n = w * h;
    let saturated = 0;
    for (let k = 0; k < data.length; k += 4) if (data[k] === 255 || data[k + 1] === 255 || data[k + 2] === 255) saturated++;
    // The brightness (r + g + b) of the distinct pixels under an annulus's points.
    const under = (at) => {
      const seen = new Map();
      for (const [x, y] of at) {
        const px = Math.round(x * r.dpr), py = Math.round(y * r.dpr);
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        const k = (py * w + px) * 4;
        seen.set(py * w + px, data[k] + data[k + 1] + data[k + 2]);
      }
      return [...seen.values()].sort((a, b) => a - b);
    };
    const beltPx = under(r.belt), gapPx = under(r.gap);
    // Lit: brighter than all but the brightest 1% of the empty annulus (the web's glow, stray bodies).
    const floor = gapPx[Math.floor(0.99 * (gapPx.length - 1))] ?? 0;
    const belt = beltPx.filter((v) => v > floor).length;
    const median = (a) => a[a.length >> 1] ?? 0;
    results[format] = { format: r.light, saturatedPct: +(100 * saturated / n).toFixed(4), beltLit: belt, beltSampled: beltPx.length,
      beltMedian: median(beltPx), gapMedian: median(gapPx), floor, bodies: r.stats.resident };
    assert(r.light === format, `the light buffer is ${format} as asked: ${r.light}`);
    assert(r.stats.resident > 20000, `the real belt is dense enough to have clipped: ${JSON.stringify(r.stats)}`);
    assert(saturated / n < SATURATED_MAX, `${format}: the belt does not clip to white at 10^12.5 m: ${(100 * saturated / n).toFixed(4)}% of pixels saturated (bound ${100 * SATURATED_MAX}%)`);
    assert(belt > 0, `${format}: the belt is still there: ${belt} of ${beltPx.length} pixels under the belt brighter than ${floor}: ${JSON.stringify(results[format])}`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
    await ctx.close();
  }
  console.log(`      asteroid belt at 10^12.5 m: ${JSON.stringify(results)}`);
  if (!results.rgba16f) return;
  // (The web's faint light under the belt is composited from either buffer, so a pixel or two may differ.)
  assert(Math.abs(results.rgba16f.beltLit - results.rgba8.beltLit) <= Math.max(2, 0.02 * results.rgba16f.beltLit),
    `the 8-bit fallback draws the belt as the half-float path does: ${JSON.stringify(results)}`);
});

await scenario('universe map: Earth is a globe with its picture, turned by the app clock, lit by the real Sun', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 390, height: 844 }, beforeGoto: routeUniverseFixture });
  await cosmosOn(page);
  const shots = process.env.UNIVERSE_SHOTS;
  await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
  let d;
  for (let i = 0; i < 120; i++) {
    d = await universeDebug(page);
    if (d.data?.layers?.earth_color?.state === 'ready') break;
    await page.waitForTimeout(250);
  }
  assert(d.data.layers.earth_color.state === 'ready', `the picture loads: ${JSON.stringify(d.data.layers)}`);
  // Look straight down on a place at local noon (the app clock set for it), and read the colour under the camera.
  const lookDown = async (iso, latDeg, lonDeg) => page.evaluate(async ({ iso, latDeg, lonDeg }) => {
    const { setAppTime } = await import('./js/clock.js');
    const { earthRotation } = await import('./js/universe/solarsystem.js');
    const m = await import('./js/universe/mode.js');
    setAppTime(new Date(iso));
    await new Promise((r) => setTimeout(r, 300));
    const R = earthRotation(new Date(iso)), la = latDeg * Math.PI / 180, lo = lonDeg * Math.PI / 180;
    const b = [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
    const v = [0, 1, 2].map((i) => R[i] * b[0] + R[3 + i] * b[1] + R[6 + i] * b[2]);
    m.universeSetView({ focus: [0, 0, 0], logD: Math.log10(2.2e7), yaw: Math.atan2(v[1], v[0]), pitch: Math.asin(v[2]) });
    await new Promise((r) => setTimeout(r, 400));
    const px = m.universeReadPixels({ x: 193, y: 420, width: 4, height: 4 });
    const bytes = Uint8Array.from(atob(px.data), (c) => c.charCodeAt(0));
    const sum = [0, 0, 0];
    for (let k = 0; k < bytes.length; k += 4) for (let c = 0; c < 3; c++) sum[c] += bytes[k + c];
    return sum.map((x) => Math.round(x / (bytes.length / 4)));
  }, { iso, latDeg, lonDeg });
  const sahara = await lookDown('2026-06-21T11:00:00Z', 23, 13);
  assert(sahara[1] > sahara[2] && sahara[0] > 40, `the Sahara at its noon is land, in daylight: ${sahara}`);
  const pacific = await lookDown('2026-06-21T22:40:00Z', 0, -160);
  assert(pacific[2] > 1.5 * pacific[0] && pacific[2] > 60, `the mid-Pacific at its noon is ocean, in daylight: ${pacific}`);
  // The same place at its midnight is on the night side.
  const night = await lookDown('2026-06-21T11:00:00Z', 0, -160);
  assert(night[0] + night[1] + night[2] < 0.25 * (pacific[0] + pacific[1] + pacific[2]), `the mid-Pacific at its midnight is dark: ${night}`);
  // What the pictures are, in plain words, while Earth and the Moon are in view.
  assert(await page.evaluate(() => [...document.querySelectorAll('#cosmos-legend p')].some((p) => !p.hidden && /cloud-free/.test(p.textContent) && /rocking/.test(p.textContent))),
    'the legend says Earth\'s picture is cloud-free and the Moon\'s rocking is not shown');
  if (shots) {
    await page.evaluate(async () => {
      const { setAppTime } = await import('./js/clock.js');
      setAppTime(new Date('2026-06-21T14:00:00Z'));
      (await import('./js/universe/mode.js')).universeSetView({ focus: [0, 0, 0], logD: Math.log10(3.2e7), yaw: 0.3, pitch: 0.4 });
    });
    await page.waitForTimeout(500);
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, 'earth-globe.png') });
  }
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: the Milky Way and Andromeda models: real stars as stars, simulated ones labelled and removed by real data only, Andromeda\'s glow retired', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 390, height: 844 },
    beforeGoto: routeUniverseFixtureAt('tests/fixtures/universe-galaxy') });
  await cosmosOn(page);
  const shots = process.env.UNIVERSE_SHOTS;
  const models = ['milkyway_stars', 'milkyway_sim', 'andromeda_stars', 'andromeda_sim'];
  let d;
  for (let i = 0; i < 120; i++) {
    d = await universeDebug(page);
    if (models.every((l) => d.data?.layers?.[l]?.state === 'ready') && d.data?.layers?.localvolume?.state === 'ready') break;
    await page.waitForTimeout(250);
  }
  for (const l of models) assert(d.data.layers[l]?.state === 'ready', `${l} loads: ${JSON.stringify(d.data.layers)}`);
  assert(!Object.keys(d.data.layers).some((l) => /_r\d/.test(l)), 'tier 0 only');
  // Views: a focus and the direction from it to the eye (world ICRS, geocentric metres).
  const view = (v) => page.evaluate(async (v) => {
    const m = await import('./js/universe/mode.js');
    const { PC_M } = await import('./js/universe/units.js');
    const unit = (p) => { const r = Math.hypot(...p); return p.map((x) => x / r); };
    const radec = (ra, dec, r) => { const a = ra * Math.PI / 180, b = dec * Math.PI / 180; return [r * Math.cos(b) * Math.cos(a), r * Math.cos(b) * Math.sin(a), r * Math.sin(b)]; };
    const gc = radec(266.405, -28.936, 8200 * PC_M), m31 = radec(10.6847, 41.2687, 761e3 * PC_M);
    const ngp = [-0.8676661375597, -0.198076337273, 0.4559838136873];
    let focus, dir;
    if (v.name === 'mw-face') { focus = gc; dir = ngp; }
    if (v.name === 'mw-centre') { focus = gc; dir = unit(gc.map((x) => -x)); }
    if (v.name === 'm31-earth') { focus = m31; dir = unit(m31.map((x) => -x)); }
    if (v.name === 'm31-face') {
      // Andromeda's disc normal: inclined 77 deg to our line of sight about the major axis (position angle 38 deg).
      const u = unit(m31.map((x) => -x)), a = 10.6847 * Math.PI / 180, b = 41.2687 * Math.PI / 180;
      const north = [-Math.sin(b) * Math.cos(a), -Math.sin(b) * Math.sin(a), Math.cos(b)], east = [-Math.sin(a), Math.cos(a), 0];
      const pa = 38 * Math.PI / 180, i = 77 * Math.PI / 180;
      const minor = north.map((n, k) => -Math.sin(pa) * n + Math.cos(pa) * east[k]);
      focus = m31; dir = unit(u.map((x, k) => Math.cos(i) * x + Math.sin(i) * minor[k]));
    }
    m.universeSetView({ focus, logD: v.logD, yaw: Math.atan2(dir[1], dir[0]), pitch: Math.asin(dir[2]) });
    const px = m.universeReadPixels(null);
    const bytes = Uint8Array.from(atob(px.data), (c) => c.charCodeAt(0));
    const sum = [0, 0, 0];
    for (let k = 0; k < bytes.length; k += 4) for (let c = 0; c < 3; c++) sum[c] += Math.max(0, bytes[k + c] - 6);
    const layers = m.universeDebug().layers;
    // The legend follows the render loop's next frame.
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const legend = [...document.querySelectorAll('#cosmos-legend p')].filter((p) => !p.hidden).map((p) => p.textContent).join(' | ');
    return { sum, legend, layers };
  }, v);
  const total = (r) => r.sum[0] + r.sum[1] + r.sum[2];
  const realOnly = (on) => page.evaluate(async (on) => (await import('./js/universe/mode.js')).universeSetRealOnly(on), on);
  // From outside the Galaxy: real and simulated stars both drawn; the legend says which is which.
  const face = await view({ name: 'mw-face', logD: Math.log10(5e4 * 3.0857e16) });
  assert(face.layers.milkyway_sim.drawn > 0 && face.layers.milkyway_stars.drawn > 0, `both Milky Way layers draw: ${JSON.stringify(face.layers)}`);
  assert(total(face) > 2000, `the Galaxy from outside has light: ${face.sum}`);
  assert(/real stars where Gaia measured/.test(face.legend) && /Grey-violet stars in the Milky Way are simulated/.test(face.legend), `legend: ${face.legend}`);
  // Real data only: the simulated stars and their legend line go; the real stars stay.
  await realOnly(true);
  const real = await view({ name: 'mw-face', logD: Math.log10(5e4 * 3.0857e16) });
  assert(real.layers.milkyway_sim.drawn === 0 && real.layers.milkyway_stars.drawn > 0, `real data only: ${JSON.stringify(real.layers)}`);
  assert(total(real) < total(face) && total(real) > 0, `less light without the simulated stars: ${real.sum} vs ${face.sum}`);
  assert(!/simulated/.test(real.legend), `no simulated line with real data only: ${real.legend}`);
  await realOnly(false);
  // Andromeda close: the model, its depth-is-modelled line, and the round glow retired.
  const m31 = await view({ name: 'm31-earth', logD: Math.log10(6e4 * 3.0857e16) });
  assert(m31.layers.andromeda_stars.drawn > 0 && m31.layers.andromeda_sim.drawn > 0, `Andromeda's layers draw: ${JSON.stringify(m31.layers)}`);
  assert(m31.layers.andromeda_glow.drawn === 0, 'the round glow retired once the real stars loaded');
  assert(total(m31) > 500, `Andromeda has light: ${m31.sum}`);
  assert(/how far each lies in front of or behind the disc is modelled/.test(m31.legend), `legend: ${m31.legend}`);
  // At the census the glow is Andromeda again, one galaxy of the web, and the model has gone.
  const census = await view({ name: 'm31-earth', logD: 24.2 });
  assert(census.layers.andromeda_glow.drawn === 1 && census.layers.andromeda_stars.drawn === 0, `census: ${JSON.stringify(census.layers)}`);
  // From Earth no model star is drawn into the sky, and the legend names none.
  const home = await page.evaluate(async () => {
    const m = await import('./js/universe/mode.js');
    m.universeSetView({ focus: [0, 0, 0], logD: 7.3 });
    m.universeReadPixels({ x: 0, y: 0, width: 4, height: 4 });
    const layers = m.universeDebug().layers;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return { layers, legend: [...document.querySelectorAll('#cosmos-legend p')].filter((p) => !p.hidden).map((p) => p.textContent).join(' | ') };
  });
  assert(home.layers.milkyway_stars.drawn === 0 && home.layers.milkyway_sim.drawn === 0, `no Milky Way model from Earth: ${JSON.stringify(home.layers)}`);
  assert(!/Gaia|Andromeda:/.test(home.legend), `no galaxy line from Earth: ${home.legend}`);
  // The open legend leaves most of a phone screen to the map while the Solar System is in view.
  const legendH = await page.evaluate(async () => {
    const m = await import('./js/universe/mode.js');
    m.universeSetView({ focus: [0, 0, 0], logD: 11.5 });
    m.universeReadPixels({ x: 0, y: 0, width: 4, height: 4 });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const btn = document.getElementById('cosmos-info');
    if (document.getElementById('cosmos-legend').style.display !== 'block') btn.click();
    await new Promise((r) => setTimeout(r, 100));
    return document.getElementById('cosmos-legend').getBoundingClientRect().height;
  });
  assert(legendH > 0 && legendH < 0.45 * 844, `the legend in the Solar System is ${legendH} px tall on an 844 px screen`);
  if (shots) {
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    await mkdir(shots, { recursive: true });
    for (const [name, logD] of [['mw-face', Math.log10(5.5e4 * 3.0857e16)], ['mw-centre', Math.log10(9.5e3 * 3.0857e16)],
      ['m31-face', Math.log10(7e4 * 3.0857e16)], ['m31-earth', Math.log10(7e4 * 3.0857e16)]]) {
      await view({ name, logD });
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(shots, `galaxy-${name}.png`) });
    }
  }
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('universe map: the Milky Way rung looks from above the disc with the Galactic centre in view, and loads the Milky Way\'s region tiers only there', async () => {
  /** @type {string[]} */
  const regionsAsked = [];
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 390, height: 844 },
    beforeGoto: async (c) => {
      c.on('request', (r) => { if (/\/universe\/.*_r\d+\.upc$/.test(r.url())) regionsAsked.push(r.url().split('/').pop()); });
      await routeUniverseFixtureAt('tests/fixtures/universe-galaxy')(c);
    } });
  await cosmosOn(page);
  let d;
  for (let i = 0; i < 120; i++) {
    d = await universeDebug(page);
    if (['milkyway_stars', 'milkyway_sim'].every((l) => d.data?.layers?.[l]?.state === 'ready') && !d.workers) break;
    await page.waitForTimeout(250);
  }
  // The first view (the whole universe) is as before: tier 0 of the model, no region file asked for.
  assert(regionsAsked.length === 0, `no region file at first open: ${regionsAsked.slice(0, 5)}`);
  const resident0 = d.layers.milkyway_stars.resident + d.layers.milkyway_sim.resident;
  await page.evaluate(() => document.querySelector('#universe-ladder [data-rung="milky-way"]').click());
  for (let i = 0; i < 240; i++) {
    d = await universeDebug(page);
    if (!d.ladder.flying && Math.abs(d.view.logD - 20.9) < 0.01) break;
    await page.waitForTimeout(250);
  }
  assert(Math.abs(d.view.logD - 20.9) < 0.01 && !d.ladder.flying, `the flight lands on the Milky Way rung: ${JSON.stringify({ view: d.view, ladder: d.ladder })}`);
  for (let i = 0; i < 240; i++) {
    d = await universeDebug(page);
    if (!d.data.waiting && !d.workers) break;
    await page.waitForTimeout(250);
  }
  // The fixture's region tiers all fit a phone's galaxyPoints: every one is asked for and drawn.
  const want = await page.evaluate(async () => (await (await fetch('./universe/meta.json')).json()).files
    .filter((f) => /^milkyway_(stars|sim)$/.test(f.layer) && f.region != null).reduce((a, f) => ({ n: a.n + 1, points: a.points + f.count }), { n: 0, points: 0 }));
  assert(new Set(regionsAsked).size === want.n, `${new Set(regionsAsked).size} of ${want.n} region files asked for`);
  const resident = d.layers.milkyway_stars.resident + d.layers.milkyway_sim.resident;
  assert(resident === resident0 + want.points, `resident ${resident0} -> ${resident}, +${want.points} wanted`);
  assert(d.data.layers.milkyway_stars.fraction === 1 && d.data.layers.milkyway_sim.fraction === 1, JSON.stringify(d.data.layers));
  // The view: the eye 50 degrees above the Galactic plane, on the side away from the centre; the centre on screen, away from Earth.
  const geo = await page.evaluate(async () => {
    const m = await import('./js/universe/mode.js');
    const { GALACTIC_CENTRE_DIR, GALACTIC_NORTH_DIR } = await import('./js/universe/scale.js');
    const { PC_M } = await import('./js/universe/units.js');
    const v = m.universeDebug().view;
    const back = [Math.cos(v.pitch) * Math.cos(v.yaw), Math.cos(v.pitch) * Math.sin(v.yaw), Math.sin(v.pitch)];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const gc = m.universeProject(GALACTIC_CENTRE_DIR.map((x) => x * 8200 * PC_M));
    const earth = m.universeProject([0, 0, 0]);
    return { elev: Math.asin(dot(back, GALACTIC_NORTH_DIR)) * 180 / Math.PI, towardCentre: dot(back, GALACTIC_CENTRE_DIR), gc, earth, w: innerWidth, h: innerHeight };
  });
  assert(Math.abs(geo.elev - 50) < 0.5 && geo.towardCentre < 0, `the eye: ${JSON.stringify(geo)}`);
  assert(geo.gc && geo.gc.x > 0 && geo.gc.x < geo.w && geo.gc.y > 0 && geo.gc.y < geo.h, `the centre on screen: ${JSON.stringify(geo.gc)}`);
  assert(Math.hypot(geo.gc.x - geo.earth.x, geo.gc.y - geo.earth.y) > 40, `the centre is not behind Earth: ${JSON.stringify(geo)}`);
  // The drawing holds the model's light: the map read back is lit.
  const lit = await page.evaluate(async () => {
    const px = (await import('./js/universe/mode.js')).universeReadPixels(null);
    const b = atob(px.data); let n = 0;
    for (let k = 0; k < b.length; k += 4) if (b.charCodeAt(k) + b.charCodeAt(k + 1) + b.charCodeAt(k + 2) > 60) n++;
    return n;
  });
  assert(lit > 500, `lit pixels at the Milky Way: ${lit}`);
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

// Every control of the top and bottom bars must be on screen and answer a
// tap at its own centre, down to the narrowest phone the app supports (D5:
// at 320 px the red-light button sat at x 338 to 374, off the screen).
await scenario('narrow phones: every top-bar and bottom-bar control is on screen and tappable, 320 to 390 px', async () => {
  const { ctx, page } = await newPage(browser, baseURL, { viewport: { width: 320, height: 568 }, settle: 1000 });
  const problems = [];
  for (const [w, h] of [[320, 568], [360, 740], [375, 667], [390, 844]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(300);
    const bad = await page.evaluate(() => {
      const out = [];
      for (const el of document.querySelectorAll('#top-bar button, #bottom-bar button, #search-input')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (!r.width) continue;
        const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) out.push(`${el.id} off screen [${Math.round(r.left)}, ${Math.round(r.right)}]`);
        else if (!(hit === el || el.contains(hit))) out.push(`${el.id} covered by ${hit?.id || hit?.className}`);
      }
      const ids = [...document.querySelectorAll('#top-bar button, #bottom-bar button')].filter((b) => getComputedStyle(b).display !== 'none').map((b) => b.id);
      return { out, ids };
    });
    if (bad.out.length) problems.push(`${w} px: ${bad.out.join('; ')}`);
    for (const id of ['redlight-toggle', 'cool-btn', 'share-btn', 'brand-btn', 'view-toggle']) {
      assert(bad.ids.includes(id), `${w} px: ${id} must stay offered (got ${bad.ids.join(', ')})`);
    }
  }
  assert(problems.length === 0, problems.join(' | '));
  // A real tap on the red-light button at 320 px.
  await page.setViewportSize({ width: 320, height: 568 });
  await page.waitForTimeout(300);
  await page.click('#redlight-toggle', { timeout: 3000 });
  assert(await page.evaluate(() => document.body.classList.contains('redlight')), 'the red-light button must work at 320 px');
  await page.click('#redlight-toggle', { timeout: 3000 });
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

// ---- startup without a graphics capability (master specification 11.1) ----
// A launch flag does NOT remove WebGL2 from this Chromium (--disable-es3-apis
// leaves it on: docs/BASELINE.md 3, case B), so the capability is taken away
// by an init script that runs before any app script: every canvas refuses a
// "webgl2" context and the WebGL2 constructor is gone. WebGL 1 stays, as on
// the older devices this case stands for. The WebAssembly case deletes the
// WebAssembly object the same way (as Safari's Lockdown Mode leaves it).
const NO_WEBGL2 = () => {
  const refuse = (proto) => {
    const orig = proto.getContext;
    proto.getContext = function (type, ...rest) { return /webgl2/i.test(String(type)) ? null : orig.call(this, type, ...rest); };
  };
  refuse(HTMLCanvasElement.prototype);
  if (typeof OffscreenCanvas !== 'undefined') refuse(OffscreenCanvas.prototype);
  try { delete window.WebGL2RenderingContext; } catch (e) { /* not configurable here */ }
};
const NO_WASM = () => { try { delete window.WebAssembly; } catch (e) { /* not configurable here */ } };
// The boot without the capability: the app's own words, the navigations of
// the main frame (a native form submit would add one), every page error.
async function noSkyPage(removeCapability, { viewport = { width: 390, height: 844 } } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, serviceWorkers: 'block' });
  await ctx.addInitScript(() => { try { localStorage.setItem('dsa-uiguide', 'true'); } catch (e) { /* private mode */ } });
  await ctx.addInitScript(removeCapability);
  await routeSky(ctx);
  // Name resolution is refused, as offline: the bundled catalogues must answer.
  await ctx.route((u) => !u.href.startsWith(baseURL) && !SURVEY_HOST_RE.test(u.href), (r) => r.abort('internetdisconnected').catch(() => {}));
  const page = await ctx.newPage();
  page.__errors = [];
  page.__console = [];
  page.__navs = [];
  page.on('pageerror', (e) => page.__errors.push(e.message));
  page.on('console', (m) => page.__console.push(`[${m.type()}] ${m.text()}`.slice(0, 600)));
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) page.__navs.push(f.url()); });
  await page.goto(`${baseURL}/engine-test.html`);
  await waitFor(page, () => !!document.getElementById('startup-failure'), null, 15000, 'the startup failure card');
  await page.evaluate(() => {
    window.__toasts = [];
    new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) {
        if (n.classList?.contains('toast')) window.__toasts.push({ kind: n.className, text: n.textContent || '' });
      }
    }).observe(document.getElementById('toast-container'), { childList: true });
  });
  return { ctx, page };
}
// Words a graphics failure must never use: network advice, or advice to
// weaken the browser's protection.
const NETWORK_ADVICE = /\bonline\b|network|content blocker|connection|internet/i;
const WEAKEN_ADVICE = /lockdown mode is off|turn off lockdown|disable (lockdown|security|protection)|allow unsafe|lower (the )?security|unsafe-eval/i;

await scenario('no WebGL2: the reason is named plainly; search, details, About and tour captions still work; Enter never reloads', async () => {
  const { ctx, page } = await noSkyPage(NO_WEBGL2);
  // What the browser offers, probed in the page: the case is the intended one.
  const offered = await page.evaluate(() => ({
    webgl2: !!document.createElement('canvas').getContext('webgl2'),
    webgl1: !!document.createElement('canvas').getContext('webgl')
  }));
  assert(!offered.webgl2 && offered.webgl1, `the fixture must remove WebGL2 only: ${JSON.stringify(offered)}`);
  const card = await page.evaluate(() => {
    const c = document.getElementById('startup-failure');
    return { text: c.textContent, buttons: [...c.querySelectorAll('button')].map((b) => b.textContent.trim()) };
  });
  assert(/WebGL2/.test(card.text), `the card must name the missing capability: ${card.text}`);
  assert(!NETWORK_ADVICE.test(card.text), `a graphics problem must not be blamed on the network: ${card.text}`);
  assert(!WEAKEN_ADVICE.test(card.text), `the card must not suggest weakening browser security: ${card.text}`);
  assert(/search/i.test(card.text) && /About/.test(card.text), `the card must say what still works: ${card.text}`);
  assert(card.buttons.some((b) => /copy/i.test(b)), `the card must offer a copyable report: ${JSON.stringify(card.buttons)}`);
  assert(!card.buttons.some((b) => /reload|try again/i.test(b)), `reloading cannot add WebGL2: no retry button, got ${JSON.stringify(card.buttons)}`);
  await waitFor(page, () => !document.getElementById('boot-screen'), null, 3000, 'the boot cover lifting');
  // The detailed diagnostic stays on the device: the console has it.
  assert(page.__console.some((l) => /webgl2: no/i.test(l)), `the console must hold the diagnostic report: ${page.__console.slice(-5).join(' | ')}`);

  // Search from the bundled catalogues: suggestions, then Enter opens the
  // object's details, and the page never navigates.
  await page.click('#search-input');
  await page.keyboard.type('M31');
  await waitFor(page, () => !document.getElementById('search-suggestions').hidden &&
    /Andromeda/.test(document.getElementById('search-suggestions').textContent), null, 5000, 'suggestions without a sky');
  await page.keyboard.press('Enter');
  await waitFor(page, () => !document.getElementById('detail-panel').hidden &&
    /Andromeda/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 5000, 'details without a sky');
  const panel = await page.evaluate(() => document.getElementById('detail-content').textContent);
  assert(/RA \(ICRS\)/.test(panel), `the details must show the bundled record: ${panel.slice(0, 200)}`);
  // A name the bundled data does not know goes to the name service, which is
  // unreachable here: one plain message, still no navigation.
  await page.fill('#search-input', 'HD 12345');
  await page.keyboard.press('Enter');
  await waitFor(page, () => window.__toasts.some((t) => /name service/.test(t.text)), null, 15000, 'the name service message');
  assert(page.__navs.length === 1, `the search box must never reload the page: ${JSON.stringify(page.__navs)}`);
  await page.evaluate(() => document.getElementById('detail-close').click());

  // About and credits.
  await page.click('#brand-btn');
  await waitFor(page, () => !document.getElementById('about-modal').hidden &&
    /Aladin Lite/.test(document.getElementById('about-content').textContent), null, 3000, 'About without a sky');
  await page.keyboard.press('Escape');

  // The tours' captions: the button stays, says where it would go, and why it cannot fly there.
  assert(await visible(page, '#cool-btn'), 'the tour button must stay');
  await page.click('#cool-btn');
  await waitFor(page, () => window.__toasts.some((t) => / — /.test(t.text)), null, 5000, 'a tour caption');
  const caption = (await toasts(page)).map((t) => t.text).find((t) => / — /.test(t));
  assert(/sky view/i.test(caption), `the caption must say the view cannot go there: ${caption}`);

  // Controls that act on the sky alone are not offered; what works is.
  for (const sel of ['#spectrum-rail', '#zoom-stack', '#skynow-btn', '#share-btn', '#layer-dock']) {
    assert(!(await visible(page, sel)), `${sel} acts on the sky alone and must not be offered without one`);
  }
  for (const sel of ['#search-input', '#brand-btn', '#redlight-toggle', '#cool-btn']) {
    assert(await visible(page, sel), `${sel} must stay available without a sky`);
  }
  // Reaching for search folded the card out of the way; it reopens from its
  // one line, and Hide folds it again.
  const folded = async () => {
    const [f, body, reopen] = await Promise.all([
      page.evaluate(() => document.getElementById('startup-failure').classList.contains('collapsed')),
      visible(page, '#startup-failure .startup-body'), visible(page, '#startup-failure .startup-reopen')]);
    assert(body !== f && reopen === f, `folded ${f}: the body shows ${body} and the one-line button ${reopen}; exactly one of them must`);
    return f;
  };
  assert(await folded(), 'reaching for search must fold the card out of the way');
  await page.click('#startup-failure .startup-reopen');
  assert(!(await folded()), 'the folded card must reopen');
  await page.click('#startup-failure .startup-hide');
  assert(await folded(), 'Hide must fold the card');
  // The only page error allowed is the engine's own refusal.
  const errs = page.__errors.filter((e) => !/WebGL2 not supported/i.test(e));
  assert(errs.length === 0, `page errors: ${errs.join('; ')}`);
  assert(page.__navs.length === 1, `no navigation at all: ${JSON.stringify(page.__navs)}`);
  await ctx.close();
});

await scenario('no WebAssembly: said at once, not after the 20 s engine timeout, without blaming the network', async () => {
  const t0 = Date.now();
  const { ctx, page } = await noSkyPage(NO_WASM);
  const ms = Date.now() - t0;
  const text = await page.evaluate(() => document.getElementById('startup-failure').textContent);
  assert(/WebAssembly/.test(text), `the card must name WebAssembly: ${text}`);
  assert(!NETWORK_ADVICE.test(text) && !WEAKEN_ADVICE.test(text), `no network blame, no weakening advice: ${text}`);
  assert(ms < 12000, `the person must be told at once, not after the engine timeout: ${ms} ms`);
  assert(await page.evaluate(() => !document.getElementById('search-form').closest('[hidden]')), 'search stays');
  await ctx.close();
});

await scenario('location denied: plain words, never the raw browser error', async () => {
  // The browser's own prompt answers the request. Headless Chromium as
  // pinned in CI leaves it pending for good (no answer at all, and the
  // Geolocation timeout only starts once permission is given), where newer
  // builds deny at once: a prompt that has not answered in 3 s is answered
  // here as a user's "Don't allow" would be (code 1), and said so below.
  const { ctx, page } = await newPage(browser, baseURL, {
    geolocation: false,
    beforeGoto: (c) => c.addInitScript(() => {
      const geo = navigator.geolocation;
      if (!geo) return;
      const real = geo.getCurrentPosition.bind(geo);
      geo.getCurrentPosition = (ok, fail, opts) => {
        let answered = false;
        const once = (fn) => (arg) => { if (!answered) { answered = true; fn?.(arg); } };
        const t = setTimeout(once(() => { console.info('dsa-test: location prompt unanswered'); fail?.({ code: 1, message: 'User denied Geolocation' }); }), 3000);
        real(once((p) => { clearTimeout(t); ok?.(p); }), once((e) => { clearTimeout(t); fail?.(e); }), opts);
      };
    })
  });
  await page.click('#skynow-btn');
  // The consent card comes up once the permission state is known (a busy
  // runner can take a while); where the state is not 'prompt' the error
  // comes straight away.
  const card = () => page.evaluate(() => !document.getElementById('loc-card').hidden);
  await page.waitForFunction(() => !document.getElementById('loc-card').hidden || !!document.querySelector('.toast-error .toast-msg'),
    null, { timeout: 15000 }).catch(() => { throw new Error('Sky Now showed neither the location card nor an error'); });
  if (await card()) await page.click('#loc-accept');
  await page.waitForFunction(() => !!document.querySelector('.toast-error .toast-msg'), null, { timeout: 15000 })
    .catch(() => { throw new Error('a denied location never said so in a toast'); });
  if (page.__console.some((l) => l.includes('dsa-test: location prompt unanswered'))) console.log('      the browser never answered the location prompt: answered as a denial after 3 s');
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

// Sound effects are OFF for a new visitor (owner's decision 32): one switch
// turns them on and the choice is remembered (the dock's saved layers,
// 'dsa-layers', key "Sound effects"); a saved choice, on or off, is kept
// exactly; nothing plays before a deliberate action. (The Easter egg in
// js/timeui.js has its own audio and its own trigger, untouched.)
await scenario('sound effects: off for a new visitor, one switch turns them on and it is remembered; boot is silent', async () => {
  const { ctx, page } = await newPage(browser, baseURL);
  const sfx = () => page.evaluate(async () => (await import('/js/testhooks.js')).facts.sfx);
  assert((await sfx()) === 0, 'boot must be silent');
  assert((await rowState(page, 'Sound effects')).checked === false, 'a new visitor starts with sound effects off');
  // A REAL pointer gesture unlocks audio (synthetic .click() does not).
  await page.click('#dock-collapse');
  await page.waitForTimeout(120);
  await page.click('#dock-collapse');
  await page.waitForTimeout(120);
  await flipRow(page, 'Coordinate grid');
  await page.waitForTimeout(150);
  await flipRow(page, 'Coordinate grid');
  await page.waitForTimeout(150);
  assert((await sfx()) === 0, `no sound while sound effects are off by default (count ${await sfx()})`);
  // One switch turns them on, and it is saved.
  await flipRow(page, 'Sound effects');
  await page.waitForTimeout(150);
  assert(await page.evaluate(() => JSON.parse(localStorage.getItem('dsa-layers') || '{}')['Sound effects'] === true),
    'turning sound effects on must be remembered');
  await flipRow(page, 'Coordinate grid');
  await page.waitForTimeout(150);
  const ticks = await sfx();
  assert(ticks >= 1, `gesture toggles tick once sound effects are on (count ${ticks})`);
  // Remembered: the next visit starts with them on, and boot is still silent.
  await page.reload();
  await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  assert((await rowState(page, 'Sound effects')).checked === true, 'the saved choice must be kept on the next visit');
  assert((await sfx()) === 0, 'boot must be silent with sound effects on');
  // Switched off again: later gestures stay silent.
  await page.click('#dock-collapse');
  await page.waitForTimeout(120);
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
  // Diagnosis for a WebKit CI failure: the rail's base state as the
  // watchdog reads it, every half second after the layer is removed.
  await page.evaluate(async () => {
    const { skySession } = await import('/js/skysession.js');
    const rail = skySession().spectrum;
    window.__wd = [];
    const t0 = performance.now();
    const sample = () => {
      const b = rail.baseState();
      window.__wd.push([Math.round(performance.now() - t0), b.layerCount, b.live, b.attemptFailed, b.canSeeTiles, String(b.url || '').replace(/^https:\/\//, '').slice(0, 40)]);
      if (window.__wd.length < 70) setTimeout(sample, 500);
    };
    const a = window.__aladin;
    window.__wdBefore = { stack: a.getStackLayers(), base: rail.baseState() };
    a.removeImageLayer(a.getStackLayers()[0]);
    sample();
  });
  await page.waitForFunction(() => window.__aladin.getStackLayers().length >= 1, null, { timeout: 30000 })
    .catch(async () => {
      const d = await page.evaluate(() => ({ before: window.__wdBefore, samples: window.__wd.filter((x, k) => k % 4 === 0) })).catch(() => null);
      throw new Error(`a sky with no image layer was never rescued; ${JSON.stringify(d)}`);
    });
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
      try { const k = 'dsa-testhooks'; const o = JSON.parse(sessionStorage.getItem(k) || '{}'); o.bootCeilingMs = 30000; sessionStorage.setItem(k, JSON.stringify(o)); } catch (e) { /* no storage */ }
      // Gone means seen, then removed: <body> now opens with a script
      // (js/nightboot.js) before the cover's markup is parsed. Lifted means
      // the cover stopped covering: it lets taps through and fades
      // (#boot-screen.boot-out); its removal is cleanup half a second later.
      let seen = false;
      new MutationObserver(() => {
        const cover = document.getElementById('boot-screen');
        if (cover) seen = true;
        if (cover?.classList.contains('boot-out') && !window.__coverLiftAt) window.__coverLiftAt = performance.now();
        if (!cover && seen && !window.__coverGoneAt) window.__coverGoneAt = performance.now();
      }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    })
  });
  await page.waitForFunction(() => !!window.__coverGoneAt, null, { timeout: 40000 })
    .catch(() => { throw new Error('the boot cover never lifted'); });
  const t = await page.evaluate(() => {
    const es = performance.getEntriesByType('resource');
    const props = es.filter((e) => /\/properties$/.test(e.name)).map((e) => e.responseEnd);
    const tiles = es.filter((e) => /\/Norder\d+\/(Dir\d+\/Npix\d+|Allsky)\./.test(e.name)).map((e) => e.responseEnd);
    return { lift: window.__coverLiftAt, gone: window.__coverGoneAt, firstTile: Math.min(...tiles), firstProps: Math.min(...props), signal: performance.getEntriesByName('dsa:first-tile')[0]?.startTime };
  });
  console.log(`      descriptor ${t.firstProps.toFixed(0)} ms, first tile ${t.firstTile.toFixed(0)} ms, signal ${t.signal?.toFixed(0)} ms, cover lifted ${t.lift?.toFixed(0)} ms, gone ${t.gone.toFixed(0)} ms`);
  // The cover lifts on the app's own first-tile signal (js/bootbar.js), a 400-ms beat after it. How long
  // it lingers is measured to the lift: on a starved runner the half-second cleanup timer that removes the
  // faded, click-through cover once ran a second late, and that is not the cover standing in anyone's way.
  assert(t.lift > 0 && t.lift <= t.gone, `the cover lifted (faded, letting taps through) before it was removed: ${JSON.stringify(t)}`);
  assert(t.signal >= t.firstTile && t.lift - t.signal >= 400, `the cover lifted on the first-tile signal, after its beat: ${JSON.stringify(t)}`);
  assert(t.lift > t.firstTile, `the cover lifted ${(t.firstTile - t.lift).toFixed(0)} ms BEFORE the first tile`);
  assert(t.lift - t.firstProps > 2500, `the cover lifted only ${(t.lift - t.firstProps).toFixed(0)} ms after the descriptor: the old signal`);
  assert(t.lift - t.firstTile < 2500, `the cover lingered ${(t.lift - t.firstTile).toFixed(0)} ms after the first tile`);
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
    // The moment the boot bar starts (it announces 'dsa:bootbar', dispatched
    // synchronously, before its first frame paints the bar): is the class already on?
    document.addEventListener('dsa:bootbar', () => { window.__redAtBoot = document.body.classList.contains('redlight'); }, { once: true });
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
    document.addEventListener('dsa:bootbar', () => { window.__bootStarted = true; }, { once: true });
  });
  const p2 = await ctx2.newPage();
  const errs = [];
  p2.on('pageerror', (e) => errs.push(e.message));
  await p2.goto(`${baseURL}/engine-test.html`, { waitUntil: 'domcontentloaded' });
  await p2.waitForTimeout(500);
  assert(await p2.evaluate(() => window.__bootStarted === true), 'the boot bar must still start without storage');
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
  let fail = null;   // 'refuses' (HTTP 400) or 'down'
  await page.route((u) => SIMBAD_HOSTS.test(u.hostname), (route) => {
    if (fail === 'refuses') return route.fulfill({ status: 400, headers: CORS, body: 'cannot parse this query' });
    if (fail === 'down') return route.abort('connectionrefused');
    const u = new URL(route.request().url());
    const q = u.searchParams.get('query') || '';
    const m = /CIRCLE\('ICRS', [\d.-]+, [\d.-]+, ([\d.e-]+)\)/.exec(q);
    if (m) radii.push(Number(m[1]));
    const body = /allfluxes/.test(q) ? tapJson(['V'], [[11.2]])
      : tapJson(['oid', 'main_id', 'otype', 'ra', 'dec', 'plx_value', 'sp_type', 'dist'],
        empty ? [] : [[42, 'HD 3765', '*', 10.2, 40.1, 50, 'K2V', 0.0001]]);
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body });
  });
  const tapGaia = (src, ra = 10.6847, dec = 41.2691) => page.evaluate(([s, r, d]) => window.__aladin.callbacksByEventName.objectClicked({
    ra: r, dec: d, catalog: { name: 'Gaia DR3' },
    data: { Source: s, RA_ICRS: r, DE_ICRS: d, Gmag: 17.346, BPmag: 18.1, RPmag: 16.6, Plx: 0.2, e_Plx: 0.3 }
  }), [src, ra, dec]);
  await tapGaia('387221123456789');
  await waitFor(page, () => /Gaia DR3 387221123456789/.test(document.querySelector('#detail-content h3')?.textContent || ''), null, 10000, 'the source\'s own record');
  let panel = await page.evaluate(() => document.getElementById('detail-content').textContent);
  assert(/17\.35 \(Gaia G\)/.test(panel), `the panel must show the source's own magnitude: ${panel.slice(0, 200)}`);
  assert(/no SIMBAD object within 5″/.test(panel), 'the panel must say why it shows the catalogue record');
  assert(!/\d pc\b|light-years/.test(panel) && /too imprecise for a distance/.test(panel),
    `a parallax with a 150 % error must not be turned into a distance, and the panel says why: ${panel.slice(0, 400)}`);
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
  // The lookup itself fails (SIMBAD refuses the query, or cannot be
  // reached): the tapped source's own record still opens, saying SIMBAD
  // could not be checked. No error message, and never the error's own text.
  await page.evaluate(() => document.getElementById('detail-close').click());
  for (const [how, src, ra] of [['refuses', '387221000000400', 11.5], ['down', '387221000000503', 12.5]]) {
    fail = how;
    await page.evaluate(() => { window.__toasts.length = 0; });
    await tapGaia(src, ra, 41.5);
    await waitFor(page, (s) => !document.getElementById('detail-panel').hidden &&
      (document.querySelector('#detail-content h3')?.textContent || '').includes(`Gaia DR3 ${s}`), src, 20000,
    `the source's own record when SIMBAD ${how}`);
    panel = await page.evaluate(() => document.getElementById('detail-content').textContent);
    assert(/17\.35 \(Gaia G\)/.test(panel), `SIMBAD ${how}: the panel must show the source's own record: ${panel.slice(0, 200)}`);
    assert(/SIMBAD could not be checked/.test(panel) && !/no SIMBAD object within/.test(panel),
      `SIMBAD ${how}: the credit must say SIMBAD could not be checked, not that it has nothing there: ${panel.slice(-220)}`);
    await page.waitForTimeout(600); // a late message or a closing panel would show here
    const said = await toasts(page);
    assert(said.length === 0, `SIMBAD ${how}: no message when the source's own record is shown, got ${JSON.stringify(said)}`);
    assert(!/HTTP|\b400\b|unreachable|refused/i.test(panel), `SIMBAD ${how}: no raw error text in the panel: ${panel.slice(-220)}`);
    assert(await page.evaluate(() => !document.getElementById('detail-panel').hidden), `SIMBAD ${how}: the panel must stay open`);
  }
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
  // Switching sound on by hand creates the context inside THAT tap. Left to
  // the next gesture, a sound played before one (the crosshair's touch)
  // would start the context outside a gesture, and stay silent on iOS.
  await page.click('#dock-collapse');
  await page.waitForTimeout(700);
  await page.locator('#layer-dock-list li', { hasText: 'Sound effects' }).locator('input').click();
  const enabled = await page.evaluate(() => ({ n: window.__acs.length, state: window.__acs[0]?.state }));
  assert((await rowState(page, 'Sound effects')).checked === true, 'premise: the tap switched sound effects on');
  assert(enabled.n === 1 && enabled.state === 'running',
    `switching sound effects on must create the audio context in that same tap: ${JSON.stringify(enabled)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
  // Saved ON (a person who chose sound before the default changed keeps it):
  // a tick, then sleep, then wake.
  ({ ctx, page } = await newPage(browser, baseURL, {
    beforeGoto: async (c) => {
      await spyAudio(c);
      await c.addInitScript(() => { try { localStorage.setItem('dsa-layers', JSON.stringify({ 'Sound effects': true })); } catch (e) { /* private */ } });
    }
  }));
  assert((await rowState(page, 'Sound effects')).checked === true, 'a saved "on" must stay on');
  await page.click('#dock-collapse');
  await page.waitForTimeout(120);
  await flipRow(page, 'Coordinate grid');
  await page.waitForTimeout(300);
  let s = await page.evaluate(async () => ({ n: window.__acs.length, state: window.__acs[0]?.state, sfx: (await import('/js/testhooks.js')).facts.sfx }));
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
async function swSession({ swBody = null } = {}) {
  resetServer();
  if (swBody) SRV.body['/sw.js'] = swBody;
  const { ctx, page } = await newPage(browser, baseURL, {
    sw: true, geolocation: false, settle: 0,
    beforeGoto: (c) => c.addInitScript(() => {
      try { sessionStorage.setItem('loads', String(Number(sessionStorage.getItem('loads') || 0) + 1)); } catch (e) { /* private */ }
    })
  });
  // The app's own requests that fail, for offlineBootFailed below.
  page.on('requestfailed', (r) => {
    if (r.url().startsWith(baseURL)) page.__console.push(`[request failed] ${r.url().slice(baseURL.length)} ${r.failure()?.errorText || ''}`.slice(0, 300));
  });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 60000 })
    .catch(() => { throw new Error('the service worker never took control on 127.0.0.1'); });
  // A load under the worker's control, so data goes through it too — at the
  // app's start URL (the server answers '/' with the fixture page), the only
  // page the worker answers for: an installed app opens there.
  await page.goto(`${baseURL}/`);
  await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 });
  await page.waitForTimeout(2500);
  return { ctx, page };
}
const loads = (page) => page.evaluate(() => Number(sessionStorage.getItem('loads') || 0));
// An offline start that never booted, with what tells why: whether the page
// is the installed one under the worker, which shell files the caches lack
// (a module a split added but the worker never installed), how many of the
// app's scripts came through the worker, whether the engine or its failure
// banner is there, and the page's errors, failed requests and console. One
// WebKit run (Checks 47221916154) failed here with none of this to go on.
async function offlineBootFailed(page, what) {
  const shell = /const SHELL = \[([\s\S]*?)\];/.exec(SW_SRC)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
  const d = await page.evaluate(async (shellList) => {
    const el = document.getElementById('boot-screen');
    const out = {
      controller: !!navigator.serviceWorker?.controller, readyState: document.readyState, path: location.pathname,
      hasA: typeof window.A !== 'undefined', rail: !!document.getElementById('spectrum-rail'),
      bootCover: el ? getComputedStyle(el).display : null,
      fatal: document.getElementById('fatal-banner')?.textContent?.slice(0, 300) || null
    };
    try {
      const keys = new Set();
      out.caches = await caches.keys();
      for (const k of out.caches) for (const r of await (await caches.open(k)).keys()) keys.add(new URL(r.url).pathname);
      out.notCached = shellList.map((f) => (f === './' ? '/' : `/${f}`)).filter((p) => !keys.has(p));
    } catch (e) { out.caches = String(e); }
    const js = performance.getEntriesByType('resource').filter((e) => /\/js\//.test(e.name));
    out.scripts = js.length;
    out.scriptsViaWorker = js.filter((e) => e.workerStart > 0).length;
    return out;
  }, shell).catch((e) => ({ evalFailed: String(e).slice(0, 200) }));
  // The engine's own start failing (its banner says it stalled, or lost its
  // graphics context) on a page that is otherwise the complete installed
  // app is the loaded software-rendered WebKit failure CRASH_RE already
  // retries on a fresh page, so it is said in those words and earns the
  // same retry. Anything else (a shell file the caches lack, a page not
  // under the worker, no engine script) fails as it is.
  const engineCrash = d.controller && d.hasA && Array.isArray(d.notCached) && d.notCached.length === 0 &&
    /stalled during startup|graphics context/.test(d.fatal || '');
  throw new Error(`${what}${engineCrash ? 'engine never booted (the engine, not the cache): ' : ''}the engine never came up from the cache: ${JSON.stringify(d)}; errors: ${page.__errors.join(' | ') || 'none'}; console tail: ${page.__console.slice(-12).join(' | ')}`);
}
// WebKit's console lines for failed loads the app caught (see WEBKIT_FAILED_LOAD).
const printFailedLoads = (page) => {
  const seen = [...new Set(page.__console.filter((l) => l.startsWith('[webkit failed load]')))];
  if (seen.length) console.log(`      caught by the app, logged by WebKit (not page errors): ${seen.join(' | ')}`);
};

// The installed app, started offline, paints its boot band. The sky hosts
// are faked by Playwright's routes, and on WebKit those never see the
// requests of a page a service worker controls: sw.js does not answer
// cross-origin requests, the browser fetches them itself, past the routes
// (Playwright supports routing a controlled page on Chromium only). So when
// the routes saw none of this load's sky requests while the page made some,
// the band is proven from the engine instead: 2MASS is its base layer and
// its host was asked for tiles. Anything else still fails, with diagnostics.
async function offlineBand(page, ctx, what, routedBefore) {
  try { return await waitForBand(page, TWOMASS, 20000, what); } catch (err) {
    const d = await page.evaluate((re) => {
      const sky = performance.getEntriesByType('resource').filter((e) => new RegExp(re).test(e.name));
      return {
        skyRequests: sky.length, viaWorker: sky.filter((e) => e.workerStart > 0).length,
        sample: sky.slice(-3).map((e) => ({ url: e.name.slice(0, 100), status: e.responseStatus ?? null, size: e.transferSize, ms: Math.round(e.duration) }))
      };
    }, SURVEY_HOST_RE.source);
    const routed = ctx.__skyRouted - routedBefore;
    const layers = await engineLayers(page);
    console.log(`      ${what}sky diagnostics: ${JSON.stringify({ engine: ENGINE, routed, ...d, layers })}`);
    if (ENGINE !== 'webkit' || routed > 0 || d.skyRequests === 0) throw err;
    assert(layers.length && SV(TWOMASS).urls.includes(layers[0][1]),
      `${what}the boot band 2MASS must be the engine's base: ${JSON.stringify(layers)}`);
    noteOtherWay(`${what}the sky's pixels (proven from the engine's layers: the routes cannot fake the sky for a controlled page here)`);
    return null;
  }
}

await scenario('service worker: the map\'s data files are cached by path: a second visit and a new shell version fetch none again; a new meta.json evicts only the files it no longer names', async () => {
  const { ctx, page } = await swSession();
  SRV.universeFixture = true;
  const fixtureMeta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
  const base = fixtureMeta.base;
  const files = fixtureMeta.files.filter((f) => f.layer.startsWith('web_')).map((f) => `/universe/${base}${f.path}`);
  // What the map's loader does: meta.json, then the build's files, from a page the worker controls.
  const fetchAll = (list) => page.evaluate(async (l) => {
    const out = [];
    for (const u of ['/universe/meta.json', ...l]) { const r = await fetch(u, u.endsWith('meta.json') ? { cache: 'no-cache' } : {}); out.push([u, r.status, (await r.arrayBuffer()).byteLength]); }
    return out;
  }, list);
  const buildHits = () => Object.entries(SRV.hits).filter(([p]) => files.includes(p)).reduce((n, [, h]) => n + h, 0);
  const first = await fetchAll(files);
  assert(first.every(([, st]) => st === 200), `the build must load: ${JSON.stringify(first)}`);
  await page.waitForTimeout(500);
  let c = await swCaches(page);
  assert(files.every((f) => (c['dsa-universe'] || []).includes(f)), `every build file must be kept: ${JSON.stringify(c['dsa-universe'])}`);
  assert(!(c[SW_VERSION] || []).some((p) => p.startsWith('/universe/')), 'the map\'s data is not in the shell cache');
  // A second visit: zero requests for the build's files (meta.json still asks the network: it names the build).
  for (const k of Object.keys(SRV.hits)) delete SRV.hits[k];
  await page.reload();
  await fetchAll(files);
  assert(buildHits() === 0, `a second visit must fetch no build file: ${JSON.stringify(SRV.hits)}`);
  assert(SRV.hits['/universe/meta.json'] >= 1, 'meta.json is asked of the network');
  // A deploy: a new shell version takes over; still zero requests for the build's files.
  // The app reloads once when a new version takes control (js/swboot.js): wait
  // for that reload before fetching, or it cuts the page's fetches short
  // (WebKit: "TypeError: Load failed").
  const n = await loads(page);
  SRV.body['/sw.js'] = SW_SRC.replace(`'${SW_VERSION}'`, `'${SW_VERSION}-next'`);
  await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); }).catch(() => { /* the reload can cut it short */ });
  await page.waitForFunction((x) => Number(sessionStorage.getItem('loads') || 0) > x, n, { timeout: 60000 })
    .catch(() => { throw new Error('the new shell version never reloaded the page'); });
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction((v) => caches.keys().then((k) => k.includes(v)), `${SW_VERSION}-next`, { timeout: 60000 });
  await page.waitForFunction(() => navigator.serviceWorker.controller && new Promise((res) => { const ch = new MessageChannel(); ch.port1.onmessage = (e) => res(/-next$/.test(e.data.version)); navigator.serviceWorker.controller.postMessage({ type: 'dsa-version' }, [ch.port2]); }), null, { timeout: 60000 });
  for (const k of Object.keys(SRV.hits)) delete SRV.hits[k];
  await fetchAll(files);
  assert(buildHits() === 0, `a new shell version must fetch no build file again: ${JSON.stringify(SRV.hits)}`);
  // A connection that hangs on meta.json: the cached copy answers within seconds, not never.
  SRV.delay['/universe/meta.json'] = 30000;
  const hung = await page.evaluate(async () => { const t = performance.now(); const r = await fetch('/universe/meta.json', { cache: 'no-cache' }); await r.json(); return { ms: performance.now() - t, status: r.status }; });
  delete SRV.delay['/universe/meta.json'];
  assert(hung.status === 200 && hung.ms < 6000, `a hanging meta.json must give way to the cached copy: ${JSON.stringify(hung)}`);
  // Offline: meta.json and the build come from the cache.
  SRV.down = true;
  const offline = await fetchAll(files);
  assert(offline.every(([, st]) => st === 200), `offline, the map's data must come from the cache: ${JSON.stringify(offline)}`);
  SRV.down = false;
  // A new build that changed one file: it has a new path; the files it left
  // unchanged keep theirs and stay cached; only the replaced one is evicted.
  const next = 'u-29991231-0000000';
  const t0 = fixtureMeta.files.find((f) => f.id === 'web_real_t0');
  const oldT0 = `/universe/${base}${t0.path}`;
  const newT0 = `/universe/${next}/web_real_t0.upc`;
  SRV.body[newT0] = await readFile(path.join(ROOT, 'tests/fixtures/universe', base + t0.path));
  SRV.body['/universe/meta.json'] = JSON.stringify({ ...fixtureMeta, build: next, base: '',
    files: fixtureMeta.files.map((f) => ({ ...f, path: f === t0 ? `${next}/web_real_t0.upc` : base + f.path })) });
  await page.evaluate(async (u) => {
    await fetch('/universe/meta.json', { cache: 'no-cache' }).then((r) => r.arrayBuffer());
    await fetch(u).then((r) => r.arrayBuffer());
  }, newT0);
  // The worker evicts once the network's meta.json is stored, in the
  // background (waitUntil), not before the page has its answer: a slow
  // answer is served from the cache first (NAV_TIMEOUT_MS) and evicts when it
  // lands. Wait for that, bounded, rather than assume it is done at once.
  let kept = [];
  for (const until = Date.now() + 20000; ;) {
    c = await swCaches(page);
    kept = c['dsa-universe'] || [];
    if ((kept.includes(newT0) && !kept.includes(oldT0)) || Date.now() > until) break;
    await page.waitForTimeout(200);
  }
  assert(kept.includes(newT0) && !kept.includes(oldT0), `the replaced file must give way to its new path: ${JSON.stringify(kept)}`);
  assert(files.filter((f) => f !== oldT0).every((f) => kept.includes(f)), `files the new build still names must stay cached: ${JSON.stringify(kept)}`);
  assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  await ctx.close();
});

await scenario('service worker: offline start, and a slow network falls back to the cached page in seconds', async () => {
  const { ctx, page } = await swSession();
  try {
    // Offline: the installed app still starts, and the sky (routed) paints.
    SRV.down = true;
    const routed = ctx.__skyRouted;
    await page.reload();
    await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 })
      .catch(() => offlineBootFailed(page, 'offline start failed: '));
    assert(await page.evaluate(() => !!navigator.serviceWorker.controller && !!document.getElementById('spectrum-rail')),
      'offline start: the page must be the installed app, under the worker');
    await offlineBand(page, ctx, 'offline start: ', routed);
    SRV.down = false;
    // The slow start below is a property of the INSTALLED app, so the
    // worker must still be registered. Headless WebKit (Playwright's build)
    // sometimes drops the registration during the simulated offline reload
    // above, while the page stays controlled: getRegistrations() is empty,
    // the next load goes to the network and the worker installs afresh.
    // The app never unregisters (only the startup-help Reset does), it did
    // not happen in 25 offline reloads of the same kind in a diagnostic,
    // and polling the registration made it go away (runs 47259708501 to
    // 47284941602; docs/how-it-works/startup.md, "Reload on a slow
    // connection"). On WebKit it is reported and the app is let to register
    // again, as it does on every load, before the slow start is measured;
    // on Chromium it is a failure.
    const registered = () => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length > 0);
    if (!(await registered())) {
      assert(ENGINE === 'webkit', 'the worker\'s registration disappeared during the offline start');
      noteAnomaly('the service-worker registration vanished during the simulated offline reload; re-registered before the slow start');
      await page.goto(`${baseURL}/`);
      const again = () => page.evaluate(async () => !!navigator.serviceWorker.controller && !!(await navigator.serviceWorker.getRegistration())?.active);
      for (const t = Date.now(); !(await again());) {
        assert(Date.now() - t < 60000, 'after the registration vanished, the app never registered its worker again');
        await page.waitForTimeout(500);
      }
      await page.waitForTimeout(2500);
    }
    // A weak signal: the page answers after 9 s. The installed page shows
    // after the 2.5 s race. A page that arrives is shown, never stored: the
    // installed page is the one released with this version's code, and a
    // newer deploy's page beside it would be a half-new app at the next
    // offline start.
    const marker = '<meta name="dsa-test-fresh" content="yes" />';
    const fixture = await readFile(path.join(CACHE, 'engine-test.html'), 'utf8');
    SRV.body['/'] = fixture.replace('</head>', `${marker}\n</head>`);
    SRV.delay['/'] = 9000;
    SRV.queries = {};
    // What the worker controls is when the page's response starts: the
    // navigation's responseStart, from the reload's own time origin. The
    // wall clock to DOMContentLoaded adds parsing and running the app's
    // modules, which a starved runner once stretched to ~6 s with the
    // fallback on time; it is printed, and bounded by the reload's own
    // timeout. A worker that waits on the 9-s network fails either way.
    const t0 = Date.now();
    await page.reload({ waitUntil: 'domcontentloaded' });
    const wall = Date.now() - t0;
    const fresh = await page.evaluate(() => !!document.querySelector('meta[name="dsa-test-fresh"]'));
    const responseStart = await page.evaluate(() => {
      const n = /** @type {PerformanceNavigationTiming | undefined} */ (performance.getEntriesByType('navigation')[0]);
      return n && n.responseStart > 0 ? Math.round(n.responseStart) : null;
    });
    // An engine without the entry is held to the wall clock, as before.
    const took = responseStart ?? wall;
    if (took >= 6000) {
      // What the slow start waited on: the navigation's own timing (did it
      // go through the worker; when did the response start), what the
      // server was asked for '/', and the same start as a navigation
      // rather than a reload (an installed app is opened, not reloaded).
      const timing = () => page.evaluate(() => {
        const n = performance.getEntriesByType('navigation')[0];
        return n ? Object.fromEntries(['type', 'workerStart', 'fetchStart', 'requestStart', 'responseStart', 'responseEnd', 'domContentLoadedEventEnd']
          .map((k) => [k, typeof n[k] === 'number' ? Math.round(n[k]) : n[k]])) : null;
      });
      const reload = { took, wall, fresh, timing: await timing(), asked: SRV.queries['/'] };
      await page.waitForTimeout(9500);
      SRV.queries = {};
      const t1 = Date.now();
      await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
      const nav = { took: Date.now() - t1, fresh: await page.evaluate(() => !!document.querySelector('meta[name="dsa-test-fresh"]')), timing: await timing(), asked: SRV.queries['/'] };
      console.log(`      slow network diagnostics: ${JSON.stringify({ reload, navigation: nav })}`);
    }
    assert(took < 6000, `the page's response started after ${took} ms: the navigation must fall back to the cache after ~2.5 s`);
    assert(!fresh, 'the slow answer cannot have been shown that fast');
    console.log(`      slow network: response after ${took} ms${responseStart === null ? ' (wall clock)' : ''}, page shown after ${wall} ms`);
    await page.waitForTimeout(9000);
    const installedPage = () => page.evaluate(async (v) => (await (await (await caches.open(v)).match('./'))?.text()) || '', SW_VERSION);
    assert(!(await installedPage()).includes('dsa-test-fresh'), 'a late network answer must not replace the installed page');
    // A page that arrives in time is shown — and not stored either.
    delete SRV.delay['/'];
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert(await page.evaluate(() => !!document.querySelector('meta[name="dsa-test-fresh"]')), 'a page that arrives in time must be shown');
    await page.waitForTimeout(1000);
    assert(!(await installedPage()).includes('dsa-test-fresh'), 'a navigation must never replace the installed page');
    printFailedLoads(page);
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
    // the runtime data untouched — and the data the shell bundles (SHELL
    // lists data/tours.json) is the NEW version's from the first load on:
    // the data cache holds only runtime files outside SHELL.
    const RUNTIME = '/data/constellation_zones.json';
    await page.evaluate((f) => fetch(f.slice(1)).then((r) => r.text()), RUNTIME);
    await page.evaluate(() => fetch('data/tours.json').then((r) => r.text()));
    await page.waitForTimeout(800);
    const before = await swCaches(page);
    assert((before['dsa-data'] || []).includes(RUNTIME), `a runtime data file should be in the data cache: ${JSON.stringify(before['dsa-data'])}`);
    assert(!(before['dsa-data'] || []).includes('/data/tours.json'), `a SHELL file must never be in the data cache: ${JSON.stringify(before['dsa-data'])}`);
    const tours = JSON.parse(await readFile(path.join(ROOT, 'data/tours.json'), 'utf8'));
    SRV.body['/data/tours.json'] = JSON.stringify({ ...tours, __deploy: 'vTEST1' });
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
    for (const f of [RUNTIME, '/data/desi_web.bin']) {
      assert((after['dsa-data'] || []).includes(f), `${f} must survive the version bump: ${JSON.stringify(after['dsa-data'])}`);
    }
    assert(!(after['dsa-data'] || []).includes('/data/tours.json'), `a SHELL file must not be migrated into the data cache: ${JSON.stringify(after['dsa-data'])}`);
    const firstTours = await page.evaluate(() => fetch('data/tours.json').then((r) => r.json()).then((j) => j.__deploy || 'old'));
    assert(firstTours === 'vTEST1', `the first load after an update must pair the new code with the new version's tours.json, got the ${firstTours} copy`);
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

// Storage is tight on iOS: a cache write that throws must never fail a
// download that succeeded (the 3-D mode needs the 10 MB map either way).
// Chromium: the running worker's Cache.prototype.put is made to reject,
// from Playwright's handle on the worker. Playwright has no such handle on
// WebKit (ctx.serviceWorkers() is Chromium-only), so there the worker is
// served as sw.js with a test hook in front (BREAK_PUT): on a message it
// makes every put reject and counts the rejections, which proves the
// failing writes really happened.
const BREAK_PUT = `// test hook (tests/browser/run.mjs)
let __putFailures = 0;
self.addEventListener('message', (e) => {
  if (e.data?.type === 'test-break-cache-put') {
    Cache.prototype.put = () => { __putFailures++; return Promise.reject(new DOMException('The quota has been exceeded.', 'QuotaExceededError')); };
    e.ports[0]?.postMessage('broken');
  }
  if (e.data?.type === 'test-put-failures') e.ports[0]?.postMessage(__putFailures);
});
`;
const askWorker = (page, type) => page.evaluate((t) => new Promise((resolve) => {
  const ch = new MessageChannel();
  const timer = setTimeout(() => resolve('no answer'), 5000);
  ch.port1.onmessage = (e) => { clearTimeout(timer); resolve(e.data); };
  navigator.serviceWorker.controller.postMessage({ type: t }, [ch.port2]);
}), type);
await scenario('service worker: a cache write that fails never fails the response', async () => {
  const hook = ENGINE !== 'chromium';
  const { ctx, page } = await swSession({ swBody: hook ? BREAK_PUT + SW_SRC : null });
  try {
    if (hook) {
      await page.evaluate(async () => (await caches.open('dsa-data')).delete('/data/desi_web.bin'));
      assert(await askWorker(page, 'test-break-cache-put') === 'broken', 'premise: the worker\'s cache writes are broken');
    } else {
      const [sw] = ctx.serviceWorkers();
      assert(sw, 'premise: a service worker is running');
      await sw.evaluate(async () => {
        await (await caches.open('dsa-data')).delete('/data/desi_web.bin');
        Cache.prototype.put = () => Promise.reject(new DOMException('The quota has been exceeded.', 'QuotaExceededError'));
      });
    }
    const r = await page.evaluate(async () => {
      try {
        const res = await fetch('data/desi_web.bin');
        return { status: res.status, size: (await res.arrayBuffer()).byteLength };
      } catch (err) { return { error: String(err) }; }
    });
    assert(r.status === 200 && r.size > 1e6, `the download must reach the page even when it cannot be cached: ${JSON.stringify(r)}`);
    const small = await page.evaluate(() => fetch('data/constellation_zones.json').then((x) => x.status, (e) => String(e)));
    assert(small === 200, `a small runtime file too: ${small}`);
    if (hook) {
      await page.waitForTimeout(500);
      const n = await askWorker(page, 'test-put-failures');
      assert(typeof n === 'number' && n >= 2, `the worker must have tried (and failed) to keep both files: ${n} failed writes`);
      console.log(`      ${ENGINE}: worker reached through a test hook in front of sw.js; ${n} cache writes failed, both responses arrived`);
    }
  } finally { resetServer(); await ctx.close(); }
});

// A navigation answered with a redirect to someone else's page (a captive
// Wi-Fi portal) or an error must neither replace the cached app shell nor
// be shown when a good shell is cached.
await scenario('service worker: a redirected or failed navigation never replaces or hides the cached app', async () => {
  const { ctx, page } = await swSession();
  try {
    const shell = () => page.evaluate(async (v) => (await (await (await caches.open(v)).match('./'))?.text()) || '', SW_VERSION);
    // The cached app must open: a navigation that fails outright (the
    // browser's error page) hides it as surely as a foreign page does.
    const opensApp = async (what) => {
      await page.reload({ waitUntil: 'domcontentloaded' })
        .catch((err) => { throw new Error(`${what}: the navigation failed instead of opening the cached app (${err.message.split('\n')[0]})`); });
      await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 })
        .catch(async () => { throw new Error(`${what} was shown instead of the cached app: ${(await page.content()).slice(0, 120)}`); });
    };
    SRV.body['/portal.html'] = '<!doctype html><title>Wi-Fi login</title><p>PORTAL</p>';
    SRV.redirect['/'] = '/portal.html';
    await opensApp('a redirect to a captive portal');
    assert(!(await shell()).includes('PORTAL'), 'a redirected answer must never be stored as the app shell');
    delete SRV.redirect['/'];
    for (const status of [404, 503]) {
      SRV.status['/'] = status;
      await opensApp(`a fast ${status}`);
      assert((await shell()).includes('spectrum-rail'), `the cached shell survives a ${status}`);
    }
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally { resetServer(); await ctx.close(); }
});

// Right after a deploy a CDN edge can still hold the previous copy of a file
// under its plain URL. The install asks for each file under a version query
// (which no edge has cached) and stores it under the plain URL.
await scenario('service worker: an update fetches every shell file by version, so a stale CDN copy is never pinned', async () => {
  const { ctx, page } = await swSession();
  try {
    const v = 'dsa-shell-vTEST3';
    SRV.queries = {};
    SRV.stale['/data/renders.json'] = '{"stale":true}';
    SRV.stale['/js/version.js'] = '/* the previous deploy */';
    SRV.body['/sw.js'] = SW_SRC.replace(`'${SW_VERSION}'`, `'${v}'`);
    const n = await loads(page);
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update())).catch(() => {});
    await page.waitForFunction((x) => Number(sessionStorage.getItem('loads') || 0) > x, n, { timeout: 60000 })
      .catch(() => { throw new Error('the update never took over'); });
    // What the new version stored, read before anything else: a stale
    // module pinned in it can stop the app from booting at all.
    await page.waitForLoadState('domcontentloaded');
    const got = await page.evaluate(async (name) => {
      const c = await caches.open(name);
      const text = async (u) => (await (await c.match(u))?.text()) || null;
      return { renders: await text('data/renders.json'), version: await text('js/version.js'), keys: (await c.keys()).map((r) => r.url) };
    }, v);
    assert(got.renders && !got.renders.includes('stale'), `the new cache holds the stale renders.json: ${String(got.renders).slice(0, 60)}`);
    assert(got.version && !got.version.includes('previous deploy'), 'the new cache holds the stale js/version.js');
    assert(got.keys.every((u) => !new URL(u).search), `shell files are stored under their plain URLs: ${got.keys.filter((u) => new URL(u).search).join(', ')}`);
    const shellList = /const SHELL = \[([\s\S]*?)\];/.exec(SW_SRC)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
    const unversioned = shellList.filter((f) => !(SRV.queries[f === './' ? '/' : `/${f}`] || []).some((q) => q === `?v=${v}`));
    assert(unversioned.length === 0, `install requests without ?v=${v}: ${unversioned.join(', ')}`);
    await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 })
      .catch(() => { throw new Error('the updated version never booted'); });
    // And the version still starts offline from what it stored.
    SRV.down = true;
    const routed = ctx.__skyRouted;
    await page.reload();
    await page.waitForFunction(() => window.__aladin, null, { timeout: 60000 })
      .catch(() => offlineBootFailed(page, 'offline start failed after a versioned install: '));
    await offlineBand(page, ctx, 'offline start after the update: ', routed);
    printFailedLoads(page);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally { resetServer(); await ctx.close(); }
});

await scenario('universe map: card extras: "Measured by" from the manifest\'s credits and a size only where the data hold one; "Fly here" once the view has left the thing, hidden on the way and when there', async () => {
  // CARDEXTRA_SHOTS=<dir>: phone pictures at 2x (a planet's card, a galaxy's card) with the new lines.
  const SHOTS = process.env.CARDEXTRA_SHOTS;
  const PHONE = { width: 390, height: 844 };
  // The fixture's M31 carries no size and its layer no RC3 credit; the published build has both. Its M31
  // record and its localvolume credits replace the fixture's (read from universe/ in the repository, never made up).
  const pub = JSON.parse(await readFile(path.join(ROOT, 'universe/meta.json'), 'utf8'));
  const pubLvFile = pub.files.find((f) => f.layer === 'localvolume');
  const pubLv = JSON.parse(await readFile(path.join(ROOT, 'universe', `${pub.base || ''}${pubLvFile.path}`), 'utf8'));
  const pubM31 = pubLv.items.find((it) => it.id === 'lvdb:m_031');
  const FIX = path.join(ROOT, 'tests/fixtures/universe');
  const fixMeta = JSON.parse(await readFile(path.join(FIX, 'meta.json'), 'utf8'));
  const lvEntry = fixMeta.files.find((f) => f.layer === 'localvolume');
  const lvRel = `${fixMeta.base}${lvEntry.path}`.replace(/^\/+/, '');
  const lv = JSON.parse(await readFile(path.join(FIX, lvRel), 'utf8'));
  const m31Item = lv.items.find((it) => it.id === 'lvdb:m31');
  for (const k of ['lvdb_key', 'rc3_name', 'rhalf_arcmin', 'r25_arcmin']) m31Item[k] = pubM31[k];
  const lvBody = Buffer.from(JSON.stringify(lv));
  // The loader checks every file against meta.json's sha256 and bytes.
  Object.assign(lvEntry, { credit_ids: pubLvFile.credit_ids, bytes: lvBody.length, sha256: createHash('sha256').update(lvBody).digest('hex') });
  for (const id of pubLvFile.credit_ids) fixMeta.credits[id] = pub.credits[id];
  const metaBody = JSON.stringify(fixMeta);
  const withPublishedM31 = async (ctx) => {
    await routeUniverseFixture(ctx);
    await ctx.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
    await ctx.route((url) => url.pathname === `/universe/${lvRel}`, (route) => route.fulfill({ body: lvBody, contentType: 'application/json' }));
  };
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', geolocation: false, viewport: PHONE, deviceScaleFactor: 2, beforeGoto: withPublishedM31 });
  try {
    await cosmosOn(page);
    await page.evaluate(async () => { window.__um = await import('./js/universe/mode.js'); });
    const meta = await page.evaluate(async () => (await fetch('universe/meta.json')).json());
    const dbg = () => page.evaluate(() => window.__um.universeDebug());
    const named = async (ids, view) => {
      await page.evaluate((v) => window.__um.universeSetView(v), view);
      let d;
      for (let i = 0; i < 80; i++) {
        d = await dbg();
        const m = ids.map((id) => d.marks.find((k) => k.id === id)).find(Boolean);
        if (m) {
          const o = await page.evaluate(() => { const b = document.getElementById('cosmos-canvas').getBoundingClientRect(); return { x: b.left, y: b.top }; });
          return { ...m, px: m.x + o.x, py: m.y + o.y };
        }
        await page.waitForTimeout(250);
      }
      throw new Error(`none of ${ids.join(', ')} is named at ${JSON.stringify(view)}: ${JSON.stringify(d.marks.map((k) => k.id))}`);
    };
    const arrived = async () => {
      let d;
      for (let i = 0; i < 60; i++) { d = await dbg(); if (!d.ladder.flying) return d; await page.waitForTimeout(250); }
      throw new Error(`the flight never arrived: ${JSON.stringify(d.view)}`);
    };
    const lines = () => page.evaluate(() => [...document.querySelectorAll('#universe-card-body p')].map((p) => p.textContent));
    const fly = '#universe-card .card-fly';

    // 1. A planet: its radius exactly as meta.json's constants give it; its place is computed, so no "Measured by".
    const m = await named(['body:jupiter', 'body:mars', 'body:venus', 'body:saturn', 'body:mercury'], { focus: [0, 0, 0], logD: 12.3, yaw: 0.6, pitch: 0.3 });
    await page.mouse.click(m.px + 2, m.py);
    let d = await dbg();
    assert(d.card.open && d.card.id === m.id && !d.card.fly && !(await visible(page, fly)), `on the way there "Fly here" is hidden: ${JSON.stringify(d.card)}`);
    d = await arrived();
    const km = meta.constants.planet_radius_km[m.id.slice(5)];
    let l = await lines();
    assert(l.includes(`Radius: ${km.toLocaleString('en-US')} km`), `${m.name}'s radius from meta.json (${km} km): ${JSON.stringify(l)}`);
    assert(!l.some((t) => /^Measured by/.test(t)), `a planet's place is computed: no "Measured by": ${JSON.stringify(l)}`);
    assert(!d.card.fly && !(await visible(page, fly)), 'there: "Fly here" is hidden');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/card-planet.png` });

    // 2. A pinch-out by wheel leaves the planet: "Fly here" shows; a press flies back, hidden on the way and once there.
    const there = d.view;
    await page.mouse.move(PHONE.width / 2, 200);
    for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(60); }
    await page.waitForFunction(() => window.__um.universeDebug().card.fly, null, { timeout: 5000 });
    d = await dbg();
    assert(d.card.open && d.view.logD > there.logD + 0.3 && await visible(page, fly), `zoomed out, the card offers "Fly here": ${JSON.stringify({ logD: d.view.logD, card: d.card })}`);
    const label = await page.evaluate((s) => { const b = document.querySelector(s); return { tag: b.tagName, text: b.textContent, inCard: document.getElementById('universe-card').contains(b) }; }, fly);
    assert(label.tag === 'BUTTON' && label.text === 'Fly here' && label.inCard, `a "Fly here" button in the card: ${JSON.stringify(label)}`);
    await page.click(fly);
    d = await dbg();
    assert(d.ladder.flying && !d.card.fly && d.card.open, `"Fly here" starts the flight and steps aside: ${JSON.stringify({ flying: d.ladder.flying, card: d.card })}`);
    d = await arrived();
    assert(Math.abs(d.view.logD - there.logD) < 0.01 && Math.hypot(...d.view.focus.map((x, i) => x - there.focus[i])) < 1e-3 * 10 ** there.logD,
      `back on ${m.name} as the card first framed it: ${JSON.stringify({ view: d.view, there })}`);
    assert(d.card.open && !d.card.fly && !(await visible(page, fly)), 'there again: "Fly here" is hidden');
    assert(await page.evaluate(() => document.getElementById('universe-card').contains(document.activeElement)), 'focus stays in the card as the button goes');
    await page.keyboard.press('Escape');

    // 3. A galaxy: "Measured by" its layer's credit as meta.json names it, and its measured size on the sky.
    const lvShort = meta.files.find((f) => f.layer === 'localvolume').credit_ids.map((id) => meta.credits[id].short);
    assert(lvShort.length === 2, `the published localvolume credits (LVDB, RC3): ${lvShort}`);
    const g = await named(['lvdb:m31'], { focus: [0.5621, 0.106, 0.5019].map((x) => x * 3.0856775814913673e22), logD: 21.6, yaw: 2.6, pitch: 0.3 });
    await page.mouse.click(g.px + 2, g.py);
    d = await arrived();
    l = await lines();
    assert(d.card.open && d.card.id === g.id, `${g.name}'s card: ${JSON.stringify(d.card)}`);
    assert(l.includes(`Measured by ${lvShort.join(' and ')}.`), `"Measured by" ${lvShort.join(', ')} from meta.json: ${JSON.stringify(l)}`);
    assert(l.includes(`Size on the sky: its disc reaches ${pubM31.r25_arcmin} arcminutes from its centre`), `its size on the sky as the data give it (${pubM31.r25_arcmin}'): ${JSON.stringify(l)}`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/card-galaxy.png` });
    // A cluster whose surveys this build does not credit gets no "Measured by" (never invented).
    const cl = await page.evaluate(async () => {
      const S = await import('./js/universe/scale.js');
      const meta = await (await fetch('universe/meta.json')).json();
      return S.measuredByLine('clusters', { catalogs: ['MCXC'] }, meta);
    });
    assert(cl === null, `the fixture credits its clusters to "curated", not MCXC: ${cl}`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally { await ctx.close(); }
});

// Saturn's globe (js/universe/shaders/bodies.js saturnStandIn, giantLight, giantHaze): until a Cassini map is
// published, an illustrative stand-in (flagged on the card) with bands by planetographic latitude and a blue-grey
// north polar region; a gas giant's limb darkening; the rings' shadow still on the globe; "Real data only"
// drops the stand-in. Read from the drawing buffer at 1 Oct 2017 (the Sun 26 degrees above the rings' north face).
// SATURN_SHOTS=<folder> also writes the owner's pictures (1280 x 800 at 2x): north, lit, limb.
await scenario('universe map: Saturn\'s globe: bands by latitude, a bluer north polar region, a darker limb, the rings\' shadow, flagged illustrative', async () => {
  const DATE = '2017-10-01T00:00:00Z', A = 60268e3, Q = 54364 / 60268;
  const sub = (a, b) => a.map((x, k) => x - b[k]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = (a) => { const n = Math.hypot(...a); return a.map((x) => x / n); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const open = async (viewport, deviceScaleFactor) => {
    const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport, deviceScaleFactor, beforeGoto: routeUniverseFixture });
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    await page.evaluate(async (d) => (await import('./js/clock.js')).setAppTime(new Date(d)), DATE);
    const g = await page.evaluate(async (d) => {
      const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(d));
      return { sat: ss.positionsM.saturn, sun: ss.positionsM.sun, rot: ss.rotations.saturn };
    }, DATE);
    const n = [g.rot[6], g.rot[7], g.rot[8]], s = unit(sub(g.sun, g.sat)), sn = dot(s, n);
    const e1 = unit(s.map((x, k) => x - sn * n[k])), e2 = cross(n, e1), nLit = n.map((x) => x * Math.sign(sn));
    const dirOf = (el, az) => {
      const a = el * Math.PI / 180, z = az * Math.PI / 180;
      return [0, 1, 2].map((k) => Math.cos(a) * (Math.cos(z) * e1[k] + Math.sin(z) * e2[k]) + Math.sin(a) * nLit[k]);
    };
    const view = (el, az, logD, focus = g.sat) => { const b = dirOf(el, az); return { focus, logD, yaw: Math.atan2(b[1], b[0]), pitch: Math.asin(b[2]) }; };
    const set = async (v) => {
      await page.evaluate(async (x) => (await import('./js/universe/mode.js')).universeSetView(x), v);
      await page.waitForTimeout(400);
    };
    const read = async () => {
      const r = await page.evaluate(async () => (await import('./js/universe/mode.js')).universeReadPixels(null));
      return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
    };
    const onPage = (posM) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), posM);
    const rot = g.rot;
    const toW = (v) => [0, 1, 2].map((i) => rot[i] * v[0] + rot[3 + i] * v[1] + rot[6 + i] * v[2]);
    const toB = (v) => [0, 1, 2].map((i) => rot[3 * i] * v[0] + rot[3 * i + 1] * v[1] + rot[3 * i + 2] * v[2]);
    // The surface point of planetographic latitude `lat` on the meridian facing direction `dir` (+ dLon), world metres.
    const surface = (lat, dir, dLon = 0) => {
      const eb = toB(dir), lon = Math.atan2(eb[1], eb[0]) + dLon * Math.PI / 180, p = lat * Math.PI / 180;
      const nb = [Math.cos(p) * Math.cos(lon), Math.cos(p) * Math.sin(lon), Math.sin(p)];
      const k = 1 / Math.sqrt(nb[0] ** 2 + nb[1] ** 2 + (Q * nb[2]) ** 2);
      return g.sat.map((x, i) => x + A * toW([nb[0] * k, nb[1] * k, Q * Q * nb[2] * k])[i]);
    };
    return { ctx, page, g, n, nLit, dirOf, view, set, read, onPage, toW, toB, surface };
  };
  const rgbAt = (img, p, dpr = 1) => {
    let r = 0, gg = 0, b = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const k = ((Math.round(p.y * dpr) + dy) * img.w + Math.round(p.x * dpr) + dx) * 4;
      r += img.data[k]; gg += img.data[k + 1]; b += img.data[k + 2];
    }
    return [r / 9, gg / 9, b / 9];
  };
  const sum = (c) => c[0] + c[1] + c[2];

  // The owner's pictures first (they are wanted even when a check below fails).
  const shots = process.env.SATURN_SHOTS;
  if (shots) {
    await mkdir(shots, { recursive: true });
    const p = await open({ width: 1280, height: 800 }, 2);
    const limbSide = unit(cross(p.dirOf(12, 35), p.n));   // the limb on the Sun's side
    const views = {
      north: p.view(52, 20, Math.log10(1.9 * A), p.g.sat.map((x, k) => x + 0.35 * A * p.nLit[k])),
      lit: p.view(22, 25, Math.log10(5.5 * A)),
      limb: p.view(12, 35, Math.log10(0.45 * A), p.g.sat.map((x, k) => x + 0.92 * A * limbSide[k]))
    };
    const crc = (buf) => { const b = Buffer.alloc(4); b.writeUInt32BE(zlib.crc32(buf) >>> 0); return b; };
    const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
    for (const [name, v] of Object.entries(views)) {
      await p.set(v);
      const img = await p.read();
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 6;
      const raw = Buffer.alloc((img.w * 4 + 1) * img.h);
      for (let y = 0; y < img.h; y++) img.data.copy(raw, y * (img.w * 4 + 1) + 1, y * img.w * 4, (y + 1) * img.w * 4);
      for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) raw[y * (img.w * 4 + 1) + 1 + x * 4 + 3] = 255;
      const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
      await (await import('node:fs/promises')).writeFile(path.join(shots, `saturn-globe-${name}-${ENGINE}.png`), png);
    }
    await p.ctx.close();
  }

  const m = await open({ width: 800, height: 600 }, 1);
  // 1. The lit face, 25 degrees above the rings, 20 degrees round from the Sun.
  const litDir = m.dirOf(25, 20);
  await m.set(m.view(25, 20, Math.log10(5 * A)));
  const lit = await m.read();
  // Bands: along the meridian facing the eye, the colour (a ratio, not the light) rises and falls with latitude.
  const ratios = [];
  for (let lat = 0; lat <= 40; lat += 1) {
    const c = rgbAt(lit, await m.onPage(m.surface(lat, litDir)));
    ratios.push((c[0] - c[2]) / (sum(c) + 1));
  }
  // A turn: the colour going back by at least 0.008 from its last extreme (noise between neighbours does not count).
  let turns = 0, dir = 0, ext = ratios[0];
  for (const v of ratios) {
    if (!dir) { if (Math.abs(v - ext) >= 0.008) { dir = Math.sign(v - ext); ext = v; } continue; }
    if ((v - ext) * dir > 0) ext = v;
    else if (Math.abs(v - ext) >= 0.008) { turns++; dir = -dir; ext = v; }
  }
  const spread = Math.max(...ratios) - Math.min(...ratios);
  console.log(`      bands: colour ratio spread ${spread.toFixed(3)}, ${turns} turns over 0-40 N`);
  assert(spread > 0.04 && turns >= 3, `the globe's colour varies in bands with latitude: spread ${spread.toFixed(3)}, ${turns} turns`);
  // The limb darker than the centre: the disc's centre against a point 96% of the way to its edge, across the equator.
  const side = unit(cross(m.n, litDir));
  const lc = sum(rgbAt(lit, await m.onPage(m.g.sat))), le = sum(rgbAt(lit, await m.onPage(m.g.sat.map((x, k) => x + 0.96 * A * side[k]))));
  console.log(`      limb: centre ${lc.toFixed(0)}, 96% out ${le.toFixed(0)}`);
  assert(lc > 150 && le < 0.75 * lc && le > 0.1 * lc, `the limb (${le.toFixed(0)}) is darker than the centre (${lc.toFixed(0)}) yet still lit`);
  // 2. From high in the north (as the Cassini pictures): the polar region is bluer than the mid-latitudes.
  const northDir = m.dirOf(60, 15);
  await m.set(m.view(60, 15, Math.log10(4 * A)));
  const north = await m.read();
  const blue = (c) => c[2] / (c[0] + 1);
  const pole = rgbAt(north, await m.onPage(m.surface(84, northDir))), mid = rgbAt(north, await m.onPage(m.surface(20, northDir)));
  console.log(`      pole ${pole.map(Math.round)}, 20 N ${mid.map(Math.round)}`);
  assert(blue(pole) > 1.25 * blue(mid) && pole[2] > 25, `the north polar region (${pole.map(Math.round)}) is bluer than 20 N (${mid.map(Math.round)})`);
  // "Real data only" drops the illustrative stand-in: the flat tint, the pole no bluer than 20 N.
  await m.page.evaluate(async () => (await import('./js/universe/mode.js')).universeSetRealOnly(true));
  await m.page.waitForTimeout(300);
  const real = await m.read();
  const pole2 = rgbAt(real, await m.onPage(m.surface(84, northDir))), mid2 = rgbAt(real, await m.onPage(m.surface(20, northDir)));
  assert(blue(pole2) < 1.1 * blue(mid2), `with Real data only the stand-in is gone: pole ${pole2.map(Math.round)}, 20 N ${mid2.map(Math.round)}`);
  await m.page.evaluate(async () => (await import('./js/universe/mode.js')).universeSetRealOnly(false));
  // 3. The rings' shadow still falls on the globe: from 20 degrees below the rings (their own draw skipped, so the
  // globe shows), a point whose way to the Sun crosses the B ring is dark beside one crossing the Cassini Division.
  await m.page.evaluate(() => {
    const proto = WebGL2RenderingContext.prototype, draw = proto.drawElements;
    proto.drawElements = function (...args) {
      const p = this.getParameter(this.CURRENT_PROGRAM);
      if (p && this.getUniformLocation(p, 'uFlat')) return;
      return draw.apply(this, args);
    };
  });
  await m.set(m.view(-20, 40, Math.log10(3.6 * A)));
  const under = await m.read();
  const sb = m.toB(unit(sub(m.g.sun, m.g.sat))), eb = m.toB(m.dirOf(-20, 40));
  const globeAt = (rCross, phiOff) => {
    const phi = Math.atan2(eb[1], eb[0]) + phiOff;
    for (let lat = -0.001; lat > -1.5; lat -= 0.0005) {
      const pt = [Math.cos(lat) * Math.cos(phi), Math.cos(lat) * Math.sin(phi), Q * Math.sin(lat)], t = -pt[2] / sb[2];
      if (Math.hypot(pt[0] + t * sb[0], pt[1] + t * sb[1]) >= rCross) return pt;
    }
    return null;
  };
  let pairs = 0;
  for (const off of [-0.4, -0.2, 0, 0.2]) {
    const pB = globeAt(1.65, off), pC = globeAt((117507 + 122340) / 2 / 60268 + 0.01, off);
    if (!pB || !pC) continue;
    const b0 = sum(rgbAt(under, await m.onPage(m.g.sat.map((x, k) => x + A * m.toW(pB)[k]))));
    const c0 = sum(rgbAt(under, await m.onPage(m.g.sat.map((x, k) => x + A * m.toW(pC)[k]))));
    if (c0 < 60) continue;
    console.log(`      ring shadow at ${off}: under B ${b0.toFixed(0)}, under the Cassini Division ${c0.toFixed(0)}`);
    assert(b0 < 0.5 * c0, `the B ring's shadow on the globe (${b0.toFixed(0)}) is dark beside the Cassini Division's (${c0.toFixed(0)})`);
    pairs++;
  }
  assert(pairs >= 1, 'a pair of globe points under the rings\' shadow was in view');
  assert(m.page.__errors.length === 0, `page errors: ${m.page.__errors.join('; ')}`);
  await m.ctx.close();
});

await scenario('universe map: the Milky Way rung reads as a spiral: the simulated disc\'s light lies on illustrative arms and a bar, flagged in the legend, and gone with real data only', async () => {
  // On the published build in the repository (universe/): the fixture's few thousand simulated stars are too
  // faint at this distance to carry a pattern. MILKYWAY_SHOTS=<dir> also writes pictures (desktop and phone,
  // deviceScaleFactor 2) of the Milky Way and Local Group rungs, named with MILKYWAY_SHOT_TAG.
  const shots = process.env.MILKYWAY_SHOTS, tag = process.env.MILKYWAY_SHOT_TAG || 'shot';
  const devices = shots ? [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]] : [['phone', { width: 390, height: 844 }]];
  for (const [device, viewport] of devices) {
    const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport, deviceScaleFactor: shots ? 2 : 1,
      beforeGoto: routeUniverseFixtureAt('universe') });
    try {
      await cosmosOn(page);
      let d;
      for (let i = 0; i < 120; i++) {
        d = await universeDebug(page);
        if (['milkyway_stars', 'milkyway_sim'].every((l) => d.data?.layers?.[l]?.state === 'ready') && !d.workers) break;
        await page.waitForTimeout(250);
      }
      await page.evaluate(() => document.querySelector('#universe-ladder [data-rung="milky-way"]').click());
      for (let i = 0; i < 480; i++) {
        d = await universeDebug(page);
        if (!d.ladder.flying && Math.abs(d.view.logD - 20.9) < 0.01 && !d.data.waiting && !d.workers) break;
        await page.waitForTimeout(250);
      }
      assert(!d.ladder.flying && Math.abs(d.view.logD - 20.9) < 0.01, `${device}: on the Milky Way rung: ${JSON.stringify(d.view)}`);
      // A frame's cost there: the median of 5 frames drawn and read back (readPixels waits for the GPU).
      const frame = await page.evaluate(async () => {
        const m = await import('./js/universe/mode.js');
        const t = [];
        for (let i = 0; i < 6; i++) { const t0 = performance.now(); m.universeReadPixels({ x: 0, y: 0, width: 2, height: 2 }); t.push(performance.now() - t0); }
        t.shift(); t.sort((a, b) => a - b);
        const L = m.universeDebug().layers;
        return { ms: t[2], drawn: L.milkyway_stars.drawn + L.milkyway_sim.drawn, resident: L.milkyway_stars.resident + L.milkyway_sim.resident };
      });
      console.log(`      ${device}: a frame at the Milky Way rung, ${frame.ms.toFixed(1)} ms (median of 5); ${frame.drawn} of ${frame.resident} Milky Way points drawn`);
      if (shots) {
        await mkdir(shots, { recursive: true });
        await page.waitForTimeout(600);
        await page.screenshot({ path: path.join(shots, `milkyway-${tag}-${device}.png`) });
      }
      // The light drawn on the strong arms' ridges and midway between arms, in 10 px boxes, and the legend.
      const read = () => page.evaluate(async () => {
        const m = await import('./js/universe/mode.js');
        const G = await import('./js/universe/galaxymodel.js');
        const { PC_M } = await import('./js/universe/units.js');
        const img = m.universeReadPixels(null), px = atob(img.data), scale = img.w / innerWidth;
        const s = G.spiralSamples([5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000, 13000]);
        const box = (g) => {
          const p = m.universeProject(G.galactocentricToIcrs(g).map((v) => v * PC_M));
          if (!p || p.x < 6 || p.y < 6 || p.x > innerWidth - 6 || p.y > innerHeight - 6) return null;
          let n = 0, c = 0;
          for (let j = Math.round((p.y - 5) * scale); j < Math.round((p.y + 5) * scale); j++) {
            for (let i = Math.round((p.x - 5) * scale); i < Math.round((p.x + 5) * scale); i++, c++) {
              const k = 4 * (j * img.w + i);
              n += px.charCodeAt(k) + px.charCodeAt(k + 1) + px.charCodeAt(k + 2);
            }
          }
          return n / c;
        };
        const mean = (pts) => { const v = pts.map(box).filter((x) => x != null); return { light: v.reduce((a, x) => a + x, 0) / Math.max(1, v.length), n: v.length }; };
        const arm = mean(s.arm), gap = mean(s.gap);
        const layers = m.universeDebug().layers;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const legend = [...document.querySelectorAll('#cosmos-legend p')].filter((p) => !p.hidden).map((p) => p.textContent).join(' | ');
        return { arm, gap, sim: layers.milkyway_sim.drawn, real: layers.milkyway_stars.drawn, legend };
      });
      const on = await read();
      console.log(`      ${device}: light on the arms ${on.arm.light.toFixed(1)} (${on.arm.n} boxes), between them ${on.gap.light.toFixed(1)} (${on.gap.n} boxes)`);
      assert(on.arm.n >= 8 && on.gap.n >= 8, `${device}: the arms are on screen: ${JSON.stringify(on)}`);
      assert(on.sim > 0 && on.real > 0, `${device}: both Milky Way layers draw: ${JSON.stringify(on)}`);
      assert(on.arm.light > 2 * on.gap.light, `${device}: the arms carry over twice the light between them: ${JSON.stringify(on)}`);
      assert(/spiral arms, bar and dust lanes are illustrative, not measured/.test(on.legend), `${device}: the legend flags the pattern: ${on.legend}`);
      await page.evaluate(async () => (await import('./js/universe/mode.js')).universeSetRealOnly(true));
      const off = await read();
      console.log(`      ${device}: real data only: on the arms ${off.arm.light.toFixed(1)}, between them ${off.gap.light.toFixed(1)}`);
      assert(off.sim === 0 && off.real > 0, `${device}: real data only draws no simulated star: ${JSON.stringify(off)}`);
      assert(off.arm.light < 0.5 * on.arm.light, `${device}: the arms go with the simulated stars: ${off.arm.light} vs ${on.arm.light}`);
      assert(!/simulated|illustrative/.test(off.legend), `${device}: no simulated line with real data only: ${off.legend}`);
      await page.evaluate(async () => (await import('./js/universe/mode.js')).universeSetRealOnly(false));
      if (shots) {
        await page.evaluate(() => document.querySelector('#universe-ladder [data-rung="local-group"]').click());
        for (let i = 0; i < 480; i++) {
          d = await universeDebug(page);
          if (!d.ladder.flying && d.ladder.current === 'local-group' && !d.data.waiting && !d.workers) break;
          await page.waitForTimeout(250);
        }
        await page.waitForTimeout(600);
        await page.screenshot({ path: path.join(shots, `milkyway-${tag}-localgroup-${device}.png`) });
      }
      assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
    } finally { await ctx.close(); }
  }
});

// Saturn's globe, third pass (js/universe/shaders/bodies.js saturnStandIn): the balance between the v142 stand-in
// (straight bands, faint streaks) and v144's (rows of curls, folded bands, marbled hexagon), toward Cassini's look.
// Read from the drawing buffer (universeReadPixels): along a row at 50 N and round a ring inside the hexagon the
// colour changes with longitude more than v142's did (0.0057, 0.0059) yet clearly less than v144's (about 0.022,
// 0.09): a band, both ends with margin. "Real data only" still drops it.
// SATURN_SWIRL_SHOTS=<folder> also writes pictures (1200 x 900): pole, oblique (35 N, the rings), equator close-up, far.
await scenario('universe map: Saturn\'s globe, third pass: the balance: rougher along longitude than v142\'s straight bands, calmer than v144\'s swirls, at 50 N and inside the hexagon', async () => {
  const DATE = '2017-10-01T00:00:00Z', A = 60268e3, Q = 54364 / 60268;
  const sub = (a, b) => a.map((x, k) => x - b[k]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = (a) => { const n = Math.hypot(...a); return a.map((x) => x / n); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1, beforeGoto: routeUniverseFixture });
  try {
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    await page.evaluate(async (d) => (await import('./js/clock.js')).setAppTime(new Date(d)), DATE);
    const g = await page.evaluate(async (d) => {
      const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(d));
      return { sat: ss.positionsM.saturn, sun: ss.positionsM.sun, rot: ss.rotations.saturn };
    }, DATE);
    const n = [g.rot[6], g.rot[7], g.rot[8]], s = unit(sub(g.sun, g.sat)), sn = dot(s, n);
    const e1 = unit(s.map((x, k) => x - sn * n[k])), e2 = cross(n, e1), nLit = n.map((x) => x * Math.sign(sn));
    const dirOf = (el, az) => {
      const a = el * Math.PI / 180, z = az * Math.PI / 180;
      return [0, 1, 2].map((k) => Math.cos(a) * (Math.cos(z) * e1[k] + Math.sin(z) * e2[k]) + Math.sin(a) * nLit[k]);
    };
    const view = (el, az, logD, focus = g.sat) => { const b = dirOf(el, az); return { focus, logD, yaw: Math.atan2(b[1], b[0]), pitch: Math.asin(b[2]) }; };
    const set = async (v) => { await page.evaluate(async (x) => (await import('./js/universe/mode.js')).universeSetView(x), v); await page.waitForTimeout(400); };
    const read = async () => {
      const r = await page.evaluate(async () => (await import('./js/universe/mode.js')).universeReadPixels(null));
      return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
    };
    const onPage = (posM) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), posM);
    const rot = g.rot;
    const toW = (v) => [0, 1, 2].map((i) => rot[i] * v[0] + rot[3 + i] * v[1] + rot[6 + i] * v[2]);
    const toB = (v) => [0, 1, 2].map((i) => rot[3 * i] * v[0] + rot[3 * i + 1] * v[1] + rot[3 * i + 2] * v[2]);
    const surface = (lat, dir, dLon = 0) => {
      const eb = toB(dir), lon = Math.atan2(eb[1], eb[0]) + dLon * Math.PI / 180, p = lat * Math.PI / 180;
      const nb = [Math.cos(p) * Math.cos(lon), Math.cos(p) * Math.sin(lon), Math.sin(p)];
      const k = 1 / Math.sqrt(nb[0] ** 2 + nb[1] ** 2 + (Q * nb[2]) ** 2);
      return g.sat.map((x, i) => x + A * toW([nb[0] * k, nb[1] * k, Q * Q * nb[2] * k])[i]);
    };
    const rgbAt = (img, p) => {
      const k = (Math.round(p.y) * img.w + Math.round(p.x)) * 4;
      return [img.data[k], img.data[k + 1], img.data[k + 2]];
    };
    // The pictures first (wanted even when a check below fails).
    const shots = process.env.SATURN_SWIRL_SHOTS;
    if (shots) {
      await mkdir(shots, { recursive: true });
      const views = {
        pole: view(89, 20, Math.log10(1.35 * A), g.sat.map((x, k) => x + 0.9 * A * Q * nLit[k])),
        oblique: view(35, 25, Math.log10(2.6 * A), g.sat.map((x, k) => x + 0.25 * A * nLit[k])),
        equator: view(8, 20, Math.log10(0.22 * A), surface(4, dirOf(8, 20))),
        far: view(25, 20, Math.log10(40 * A))
      };
      const crc = (buf) => { const b = Buffer.alloc(4); b.writeUInt32BE(zlib.crc32(buf) >>> 0); return b; };
      const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
      for (const [name, v] of Object.entries(views)) {
        await set(v);
        const img = await read();
        const ihdr = Buffer.alloc(13);
        ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 6;
        const raw = Buffer.alloc((img.w * 4 + 1) * img.h);
        for (let y = 0; y < img.h; y++) img.data.copy(raw, y * (img.w * 4 + 1) + 1, y * img.w * 4, (y + 1) * img.w * 4);
        for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) raw[y * (img.w * 4 + 1) + 1 + x * 4 + 3] = 255;
        const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
        await (await import('node:fs/promises')).writeFile(path.join(shots, `saturn-${name}-${ENGINE}.png`), png);
      }
    }
    // Roughness of a row of samples: the mean departure of each from the mean of its neighbours two steps
    // away, relative to the row's mean brightness (light falls off smoothly along a row; storms do not).
    const rough = (cs, k = 2) => {
      const l = cs.map((c) => c[0] + c[1] + c[2]), mean = l.reduce((a, b) => a + b, 0) / l.length;
      let d = 0;
      for (let i = k; i < l.length - k; i++) d += Math.abs(l[i] - (l[i - k] + l[i + k]) / 2);
      return { r: d / (l.length - 2 * k) / mean, mean };
    };
    // From above the north pole, about 2.5 Saturn radii above it: the row at 50 N across the lit side, and a ring inside the hexagon.
    const poleDir = dirOf(89, 20);
    await set(view(89, 20, Math.log10(3.5 * A)));
    const img = await read();
    const row = async (im, lat, from, to, step, lag) => {
      const cs = [];
      for (let lon = from; lon <= to; lon += step) cs.push(rgbAt(im, await onPage(surface(lat, poleDir, lon))));
      return rough(cs, lag);
    };
    // 50 N in steps of 0.5 degrees compared 2 degrees apart; 84 N in steps of 1.5 degrees compared 3 apart.
    // v142 scored 0.0057 and 0.0059 here, v144 about 0.022 and 0.09 (Chromium); straight bands would score about 0.
    const mid = await row(img, 50, -60, 60, 0.5, 4), hex = await row(img, 84, -150, 150, 1.5, 2);
    const MID_LO = 0.008, MID_HI = 0.017, HEX_LO = 0.009, HEX_HI = 0.05;
    console.log(`      along longitude: 50 N roughness ${mid.r.toFixed(4)} (mean ${mid.mean.toFixed(0)}), inside the hexagon (84 N) ${hex.r.toFixed(4)} (mean ${hex.mean.toFixed(0)})`);
    assert(mid.mean > 120 && hex.mean > 40, `both rows are on the lit globe: ${mid.mean.toFixed(0)}, ${hex.mean.toFixed(0)}`);
    assert(mid.r > MID_LO && mid.r < MID_HI, `at 50 N rougher than straight bands, calmer than v144: roughness ${mid.r.toFixed(4)} (want ${MID_LO} to ${MID_HI})`);
    assert(hex.r > HEX_LO && hex.r < HEX_HI, `inside the hexagon faint banding, no marbling: roughness ${hex.r.toFixed(4)} (want ${HEX_LO} to ${HEX_HI})`);
    // "Real data only" still drops it: the same row goes smooth.
    await page.evaluate(async () => (await import('./js/universe/mode.js')).universeSetRealOnly(true));
    await page.waitForTimeout(300);
    const flat = await row(await read(), 50, -60, 60, 0.5, 4);
    console.log(`      Real data only: 50 N roughness ${flat.r.toFixed(4)}`);
    assert(flat.r < 0.3 * mid.r, `with Real data only the swirls are gone: roughness ${flat.r.toFixed(4)}`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally { await ctx.close(); }
});

await scenario('universe map: the Milky Way disc is one continuous illustrative glow: arms without gaps, no seam around the measured stars near the Sun, flagged, and gone with real data only', async () => {
  // The map alone (no sky engine) on the published build in the repository (universe/), or UNIVERSE_DATA_DIR's.
  // MILKYWAY_PICS=<dir> also writes the views read here as PNGs (from universeReadPixels, never a screenshot).
  const pics = process.env.MILKYWAY_PICS;
  const phone = ENGINE === 'chromium' ? DEVICES.phone : { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 };
  const devices = pics ? [['desktop', { viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 }], ['phone', phone]] : [['phone', phone]];
  /** A PNG of universeReadPixels' rows (RGBA, top first). */
  const writePng = async (file, img) => {
    const rgba = Buffer.from(img.data, 'base64'), raw = Buffer.alloc((img.w * 3 + 1) * img.h);
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) for (let k = 0; k < 3; k++) raw[y * (img.w * 3 + 1) + 1 + 3 * x + k] = rgba[4 * (y * img.w + x) + k];
    const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 2;
    await mkdir(path.dirname(file), { recursive: true });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
  };
  for (const [device, opts] of devices) {
    const ctx = await browser.newContext({ serviceWorkers: 'block', ...opts });
    await ctx.route('**/map-lab.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="css/style.css"><body style="margin:0;background:#000"><div id="toast-container"></div>' }));
    await routeUniverseFixtureAt('universe')(ctx);
    const page = await ctx.newPage();
    lastPage = page;
    page.__errors = [];
    page.on('pageerror', (e) => page.__errors.push(e.message));
    try {
      await page.goto(`${baseURL}/map-lab.html`);
      await page.evaluate(async () => { window.__map = await import('./js/universe/mode.js'); await window.__map.setUniverseMap(true); });
      // The views: the Milky Way rung (Earth in focus, 50 degrees above the disc), the Sun's neighbourhood
      // from the same side, and the disc face-on about the Galactic centre.
      const views = await page.evaluate(async () => {
        const { SCALE_RUNGS } = await import('./js/universe/scale.js');
        const G = await import('./js/universe/galaxymodel.js');
        const { PC_M } = await import('./js/universe/units.js');
        const r = SCALE_RUNGS.find((x) => x.id === 'milky-way'), n = G.GALACTOCENTRIC.z;
        return {
          rung: { focus: [0, 0, 0], logD: r.logD, yaw: r.yaw, pitch: r.pitch },
          sun: { focus: [0, 0, 0], logD: 20.15, yaw: r.yaw, pitch: r.pitch },
          mid: { focus: [0, 0, 0], logD: (20.15 + r.logD) / 2, yaw: r.yaw, pitch: r.pitch },
          face: { focus: G.GALACTOCENTRIC.centrePc.map((v) => v * PC_M), logD: 20.95, yaw: Math.atan2(n[1], n[0]), pitch: Math.asin(n[2]) }
        };
      });
      const settle = async (view) => {
        await page.evaluate((v) => window.__map.universeSetView(v), view);
        let d;
        for (let i = 0; i < 240; i++) {
          d = await page.evaluate(() => window.__map.universeDebug());
          if (['milkyway_stars', 'milkyway_sim'].every((l) => d.data?.layers?.[l]?.state === 'ready') && !d.data.waiting && !d.workers) break;
          await page.waitForTimeout(250);
        }
        return d;
      };
      // The light along both strong arms' ridges (3 px boxes every 250 pc from 4.5 to 13 kpc), and around the Sun
      // in the plane: within 1.1 kpc (where the measured stars are dense) and from 2.2 to 3.4 kpc (where few are).
      const read = (name) => page.evaluate(async (name) => {
        const m = window.__map, G = await import('./js/universe/galaxymodel.js');
        const { PC_M } = await import('./js/universe/units.js');
        const t0 = performance.now();
        const img = m.universeReadPixels(null);
        const ms = performance.now() - t0;
        const px = atob(img.data), scale = img.w / innerWidth;
        // A box's mean colour, and (as its fourth value) the mean departure of its pixels' light from the box's mean:
        // a speckle of separate dots departs a lot, a continuous glow little.
        const box = (g, half) => {
          const p = m.universeProject(G.galactocentricToIcrs(g).map((v) => v * PC_M));
          if (!p || p.x < half || p.y < half || p.x > innerWidth - half || p.y > innerHeight - half) return null;
          const c = [0, 0, 0], l = [];
          for (let j = Math.round((p.y - half) * scale); j < Math.round((p.y + half) * scale); j++) {
            for (let i = Math.round((p.x - half) * scale); i < Math.round((p.x + half) * scale); i++) {
              let s = 0;
              for (let ch = 0; ch < 3; ch++) { const v = px.charCodeAt(4 * (j * img.w + i) + ch); c[ch] += v; s += v; }
              l.push(s);
            }
          }
          const k = l.length, mean = l.reduce((a, b) => a + b, 0) / k;
          return [...c.map((v) => v / k), l.reduce((a, b) => a + Math.abs(b - mean), 0) / k];
        };
        const radii = []; for (let r = 4500; r <= 13000; r += 250) radii.push(r);
        const ridge = G.spiralSamples(radii).arm.map((g) => box(g, 1.5)).filter(Boolean).map((c) => c[0] + c[1] + c[2]);
        const sorted = [...ridge].sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)] || 0;
        const sun = G.icrsToGalactocentric([0, 0, 0]);
        const ring = (r0, r1) => {
          const c = [0, 0, 0, 0]; let k = 0;
          for (let r = r0; r <= r1; r += (r1 - r0) / 4) for (let a = 0; a < 36; a++) {
            const b = box([sun[0] + r * Math.cos(a * Math.PI / 18), sun[1] + r * Math.sin(a * Math.PI / 18), 0], 2);
            if (b) { for (let ch = 0; ch < 4; ch++) c[ch] += b[ch]; k++; }
          }
          const s = c[0] + c[1] + c[2];
          return { light: s / Math.max(1, k), red: s ? c[0] / s : 0, blue: s ? c[2] / s : 0, speckle: s ? c[3] / s : 0, n: k };
        };
        const L = m.universeDebug().layers;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const legend = [...document.querySelectorAll('#cosmos-legend p')].filter((p) => !p.hidden).map((p) => p.textContent).join(' | ');
        return { name, ms, img, ridge: { n: ridge.length, median, gaps: ridge.filter((v) => v < 0.4 * median).length },
          inner: ring(150, 1100), outer: ring(2200, 3400), sim: L.milkyway_sim.drawn, real: L.milkyway_stars.drawn, glow: L.milkyway_glow?.drawn ?? null, legend };
      }, name);
      const out = {};
      for (const [name, view] of Object.entries(views)) {
        await settle(view);
        for (const realOnly of [false, true]) {
          await page.evaluate((on) => window.__map.universeSetRealOnly(on), realOnly);
          const r = await read(name);
          const key = `${name}${realOnly ? '-real' : ''}`;
          out[key] = r;
          if (pics) await writePng(path.join(pics, `${key}-${device}.png`), r.img);
          const f = (x) => x.toFixed(2);
          console.log(`      ${device} ${key}: ${r.ms.toFixed(1)} ms; ridge ${r.ridge.n} boxes, median ${f(r.ridge.median)}, ${r.ridge.gaps} gaps; ` +
            `near the Sun ${f(r.inner.light)} (red ${f(r.inner.red)}, blue ${f(r.inner.blue)}, speckle ${f(r.inner.speckle)}), beyond ${f(r.outer.light)} (red ${f(r.outer.red)}, blue ${f(r.outer.blue)}, speckle ${f(r.outer.speckle)}); drawn sim ${r.sim} real ${r.real} glow ${r.glow}`);
        }
        await page.evaluate(() => window.__map.universeSetRealOnly(false));
      }
      // The second pass (v158): the glow alone at the rung (layers/galaxyglow.js glowProbe: the measured stars at no light, the
      // glow whole), so the measured stars are judged against the glow they sit in (the Local Arm now lights the Sun's
      // neighbourhood, and its knots and dust give it texture of its own).
      await settle(views.rung);
      await page.evaluate(async () => Object.assign((await import('./js/universe/layers/galaxyglow.js')).glowProbe, { measured: 0, takeover: 0 }));
      out['rung-glow'] = await read('rung-glow');
      await page.evaluate(async () => Object.assign((await import('./js/universe/layers/galaxyglow.js')).glowProbe, { measured: 1, takeover: 1 }));
      // The arms are whole: few 3 px boxes on their ridges are dark against the ridge's median (v143's points alone
      // left 17 of 70 dark face-on on a desktop, 26 of 64 at the rung on a phone).
      for (const k of ['rung', 'face']) {
        const { n, gaps } = out[k].ridge;
        assert(n >= 30 && gaps <= 0.1 * n, `${device} ${k}: the arms are continuous: ${gaps} dark boxes of ${n}`);
        assert(out[k].glow === 1 && out[k].sim > 0 && out[k].real > 0, `${device} ${k}: glow, simulated and measured stars all draw: ${JSON.stringify({ glow: out[k].glow, sim: out[k].sim, real: out[k].real })}`);
      }
      // No seam around the measured stars: at the rung, the light and colour within 1.1 kpc of the Sun (where Gaia's stars
      // are dense) against 2.2 to 3.4 kpc out (where few are). v143 failed: 4.9 times the light on a phone, red 0.39 against 0.32 on a desktop.
      // (A phone's measured stars are drawn brighter per area than its glow can follow without washing out: about 1.7 times remains.)
      const { inner, outer } = out.rung;
      console.log(`      ${device}: across the measured stars' edge at the rung: light ${(inner.light / outer.light).toFixed(2)} times, red ${(inner.red - outer.red).toFixed(3)}, blue ${(inner.blue - outer.blue).toFixed(3)}`);
      assert(inner.n > 100 && outer.n > 100, `${device}: the Sun's neighbourhood is on screen: ${inner.n}, ${outer.n}`);
      assert(inner.light < 2 * outer.light && inner.light > 0.5 * outer.light, `${device}: no brightness step around the measured stars: ${inner.light} against ${outer.light}`);
      assert(Math.abs(inner.red - outer.red) < 0.05 && Math.abs(inner.blue - outer.blue) < 0.05, `${device}: no colour step around the measured stars: ${JSON.stringify({ inner, outer })}`);
      // v148: at the rung the measured stars are dimmed into the glow (galaxymodel.js measuredStarDim): no brighter patch and
      // no speckle of separate dots where they are. v147 (Chromium) failed both: 1.74 times the light on a phone, and a
      // speckle (mean departure of a pixel's light from its 4 CSS px box's mean, against the light) of 0.27 near the Sun
      // against 0.19 beyond on a desktop (0.25 against 0.18 on a phone); v148 measured 1.05 and 1.16 times, speckle 0.06 to 0.10.
      // v158: judged against the glow alone at the same places (v148's own measure, against the ring beyond, read 1.26 times and
      // speckle 0.126 against 0.089 on a phone once the Local Arm lit the Sun's neighbourhood: the glow's texture, not the stars').
      const alone = out['rung-glow'].inner;
      console.log(`      ${device}: at the rung, near the Sun against beyond: light ${(inner.light / outer.light).toFixed(2)} times, speckle ${inner.speckle.toFixed(3)} against ${outer.speckle.toFixed(3)}; ` +
        `against the glow alone there: light ${(inner.light / alone.light).toFixed(2)} times, speckle ${inner.speckle.toFixed(3)} against ${alone.speckle.toFixed(3)}`);
      assert(inner.light < 1.3 * alone.light && inner.light > 0.77 * alone.light, `${device}: at the rung the Sun's neighbourhood is as bright as the glow there: ${inner.light} against ${alone.light}`);
      assert(inner.speckle < 0.15 && inner.speckle < 1.25 * alone.speckle, `${device}: at the rung no speckle of measured stars: ${inner.speckle} against ${alone.speckle}`);
      // Close in (10^20.15 m) they are as before (undimmed): separate dots, as v147 drew them (speckle 0.35 desktop, 0.34 phone).
      assert(out.sun.inner.speckle > 0.25 && out.sun.inner.speckle > 2 * inner.speckle, `${device}: near the Sun the measured stars are dots as before: speckle ${out.sun.inner.speckle}`);
      // Halfway through the fade, between the two.
      assert(out.mid.inner.speckle < out.sun.inner.speckle && out.mid.inner.speckle > inner.speckle, `${device}: halfway, the speckle is between: ${out.mid.inner.speckle}`);
      // Real data only: no glow, so no dimming: the measured stars alone near the Sun keep most of the light glow and stars give
      // together (v147: 0.76 desktop, 0.91 phone); dimmed they would give about a tenth.
      assert(out['rung-real'].inner.light > 0.6 * inner.light, `${device}: real data only, the measured stars at the rung are not dimmed: ${out['rung-real'].inner.light} against ${inner.light}`);
      // The legend says they are dimmed while they are, and only then.
      assert(/At this scale the measured stars are dimmed to sit within the illustrative glow/.test(out.rung.legend), `${device}: the legend says the measured stars are dimmed: ${out.rung.legend}`);
      for (const k of ['sun', 'rung-real', 'sun-real']) assert(!/dimmed/.test(out[k].legend), `${device} ${k}: no dimming line: ${out[k].legend}`);
      // Flagged while drawn; real data only removes the glow and the simulated stars, keeping every measured star.
      assert(/glow of its disc is painted from the same model; .*spiral arms, bar and dust lanes are illustrative, not measured/.test(out.rung.legend), `${device}: the legend flags the glow: ${out.rung.legend}`);
      for (const k of ['rung-real', 'face-real', 'sun-real']) {
        assert(out[k].glow === 0 && out[k].sim === 0 && out[k].real > 0, `${device} ${k}: real data only draws measured stars alone: ${JSON.stringify({ glow: out[k].glow, sim: out[k].sim, real: out[k].real })}`);
        assert(!/simulated|illustrative|glow of its disc/.test(out[k].legend), `${device} ${k}: no simulated line: ${out[k].legend}`);
      }
      assert(out['face-real'].ridge.median < 0.25 * out.face.ridge.median, `${device}: the arms go with real data only: ${out['face-real'].ridge.median} against ${out.face.ridge.median}`);
      assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
    } finally { await ctx.close(); }
  }
});

// The tiled Earth (js/universe/bodystream.js, layers/bodies.js, shaders/bodies.js TILE_*; BODIES-PLAN items 4
// and 5), on the tile fixture tests/fixtures/universe-tiles/earth (bodytiles.py from the 2048 px Earth picture
// already published in universe/: a fixture, NOT the real tile set). Read from the drawing buffer
// (universeReadPixels). First open and a far view ask for no tile; past 400 px in radius the index and the
// tiles load, the level-0 parents standing in while the level-1 tiles are held back; the same view drawn
// from the tiles is sharper than from the far picture (the fixture build's 128 px one) by a measure the far
// picture fails; across a face edge (longitude 45) and a tile edge (longitude 0) the picture runs on with no
// seam. The fixture's meta.json is served with the `tiles` list of tests/fixtures/universe-tiles/meta-tiles.json
// (tiles1.py describe() of the fixture folder), so the app streams Earth because meta.json names it, from the
// index it names, checked against its sha256. EARTH_TILES_SHOTS=<folder> also writes far, mid and close pictures.
await scenario('universe map: the tiled Earth: first open asks for no tile; close up its tiles load, parents standing in meanwhile, sharper than the far picture, with no seam at a tile or a face edge', async () => {
  const DATE = '2025-03-20T10:40:00Z', R = 6378137;
  const tilesDir = path.join(ROOT, 'tests/fixtures/universe-tiles');
  /** @type {string[]} */ const tileRequests = [];
  /** @type {(() => void)[]} */ const held = [];
  let holdLevel1 = true, holdIndex = false;
  /** @type {(() => void)[]} */ const heldIndex = [];
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1,
    beforeGoto: async (c) => {
      await routeUniverseFixture(c);
      const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
      meta.tiles = JSON.parse(await readFile(path.join(tilesDir, 'meta-tiles.json'), 'utf8')).tiles;
      const metaBody = JSON.stringify(meta);
      await c.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
      c.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/universe/tiles/')) tileRequests.push(p); });
      // Registered last, so it answers before the fixture's route.
      await c.route((url) => url.pathname.startsWith('/universe/tiles/'), async (route) => {
        const rel = new URL(route.request().url()).pathname.slice('/universe/tiles/'.length);
        if (holdLevel1 && /^earth\/color\/1\//.test(rel)) await new Promise((resolve) => held.push(resolve));
        if (holdIndex && rel === 'earth/index.json') await new Promise((resolve) => heldIndex.push(resolve));
        try {
          await route.fulfill({ body: await readFile(path.join(tilesDir, rel)), contentType: rel.endsWith('.json') ? 'application/json' : 'image/jpeg' });
        } catch (err) { await route.fulfill({ status: 404, body: 'not found' }).catch(() => {}); }
      });
    } });
  try {
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    await page.waitForTimeout(2500);
    const debug = () => page.evaluate(async () => (await import('./js/universe/mode.js')).universeDebug());
    let d = await debug();
    assert(tileRequests.length === 0, `first open asks for no tile: ${tileRequests.join(', ')}`);
    assert(d.layers.bodies?.tiles && Object.keys(d.layers.bodies.tiles.bodies).length === 0, `no body's tiles are wanted at first open: ${JSON.stringify(d.layers.bodies?.tiles)}`);
    await page.evaluate(async (t) => (await import('./js/clock.js')).setAppTime(new Date(t)), DATE);
    const g = await page.evaluate(async (t) => {
      const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(t));
      return { earth: ss.positionsM.earth, rot: ss.rotations.earth };
    }, DATE);
    const toW = (v) => [0, 1, 2].map((i) => g.rot[i] * v[0] + g.rot[3 + i] * v[1] + g.rot[6 + i] * v[2]);
    const dirBody = (lon, lat) => { const a = lon * Math.PI / 180, b = lat * Math.PI / 180; return [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)]; };
    const Q = 6356752.3 / 6378136.6;
    const surface = (lon, lat) => { const v = dirBody(lon, lat); return toW([v[0], v[1], v[2] * Q]).map((x, i) => g.earth[i] + R * x); };
    // Looking down on 22 E, 8 N, about where the Sun is overhead at this time.
    const b = toW(dirBody(22, 8));
    const view = (dist, e = b) => ({ focus: g.earth, logD: Math.log10(dist), yaw: Math.atan2(e[1], e[0]), pitch: Math.asin(e[2]) });
    const set = async (dist, e = b) => { await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v), view(dist, e)); await page.waitForTimeout(300); };
    const read = async () => {
      const r = await page.evaluate(async () => (await import('./js/universe/mode.js')).universeReadPixels(null));
      return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
    };
    const tiles = async () => (await debug()).layers.bodies.tiles;
    const until = async (what, ok) => {
      let t;
      for (let i = 0; i < 160; i++) { t = await tiles(); if (ok(t)) return t; await page.waitForTimeout(125); }
      throw new Error(`${what}: ${JSON.stringify(t)}`);
    };
    // Earth's radius on screen is proportional to 1 / distance: measure once (far, a few px: nothing asked for), then
    // place the eye by radius.
    await set(200 * R);
    d = await debug();
    const k = d.earth.r * 200 * R;
    const at = (px) => k / px;                                       // by the layer's own measure, radius / distance
    const atTrue = (px) => R * Math.sqrt(1 + (k / R / px) ** 2);     // by the globe's true outline on screen
    const shots = process.env.EARTH_TILES_SHOTS;
    const crc = (buf) => { const x = Buffer.alloc(4); x.writeUInt32BE(zlib.crc32(buf) >>> 0); return x; };
    const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
    const shoot = async (name, img) => {
      if (!shots) return;
      await mkdir(shots, { recursive: true });
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 6;
      const raw = Buffer.alloc((img.w * 4 + 1) * img.h);
      for (let y = 0; y < img.h; y++) img.data.copy(raw, y * (img.w * 4 + 1) + 1, y * img.w * 4, (y + 1) * img.w * 4);
      for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) raw[y * (img.w * 4 + 1) + 1 + x * 4 + 3] = 255;
      const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
      await (await import('node:fs/promises')).writeFile(path.join(shots, `earth-${name}-${ENGINE}.png`), png);
    };
    const lum = (img, x, y) => {
      const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      const at1 = (i, j) => { const q = (j * img.w + i) * 4; return 0.2126 * img.data[q] + 0.7152 * img.data[q + 1] + 0.0722 * img.data[q + 2]; };
      return (1 - fy) * ((1 - fx) * at1(x0, y0) + fx * at1(x0 + 1, y0)) + fy * ((1 - fx) * at1(x0, y0 + 1) + fx * at1(x0 + 1, y0 + 1));
    };
    // Sharpness: the mean absolute Laplacian of luminance over the middle of the disc.
    const sharpness = (img, cx, cy, half) => {
      let s = 0, n = 0;
      for (let y = Math.round(cy - half); y < cy + half; y++) for (let x = Math.round(cx - half); x < cx + half; x++) {
        s += Math.abs(4 * lum(img, x, y) - lum(img, x - 1, y) - lum(img, x + 1, y) - lum(img, x, y - 1) - lum(img, x, y + 1)); n++;
      }
      return s / n;
    };
    // Far: a small globe, and no tile asked for.
    await set(at(25));
    const far = await read();
    await shoot('far', far);
    // Just under the close view's threshold (v169: a small whole globe asks for its index and coarse levels, bodystream.js
    // tileMode 'coarse'): with the index held back, the far picture alone is drawn, the sharpness reference.
    holdIndex = true;
    await set(at(370));
    for (let i = 0; i < 40 && !heldIndex.length; i++) await page.waitForTimeout(100);
    const pictureImg = await read();
    const centre = (await debug()).earth;
    assert(tileRequests.length === 1 && heldIndex.length === 1 && (await tiles()).frame.patches === 0, `below 400 px only the index, held: the far picture: ${tileRequests.join(', ')}`);
    holdIndex = false;
    for (const r of heldIndex.splice(0)) r();
    // Past 400 px: the index and the tiles. The level-1 tiles are held back: their level-0 parents stand in.
    await set(at(480));
    let t = await until('the level-0 parents stand in for the held level-1 tiles', (x) => x.bodies.earth === 'ready' && x.frame.patches > 0 &&
      x.frame.picture === 0 && x.frame.ancestor === x.frame.patches && x.frame.fading === 0);
    console.log(`      held level 1: ${JSON.stringify(t.frame)}; requests ${tileRequests.length}, in flight ${t.inFlight}`);
    assert(held.length > 0 && t.frame.own === 0, 'every drawn tile is a parent standing in while its own tile loads');
    const parentImg = await read();
    holdLevel1 = false;
    for (const r of held.splice(0)) r();
    t = await until('the level-1 tiles load and fade in', (x) => x.frame.patches > 0 && x.frame.own === x.frame.patches && x.frame.fading === 0 && x.inFlight === 0);
    console.log(`      loaded: ${JSON.stringify(t.frame)}; resident ${t.resident}, slots made ${t.slotsMade}, GPU ${(t.bytes / 2 ** 20).toFixed(0)} MB (estimate), peak fetches ${t.peak}`);
    assert(t.peak <= 8, `at most 8 tiles at once on a desktop: ${t.peak}`);
    const mid = await read();
    await shoot('mid', mid);
    // The same view as the far picture's, now from the tiles (still on: the tiles stop only under 340 px).
    await set(at(370));
    t = await until('the tiles draw at 370 px', (x) => x.frame.patches > 0 && x.frame.own === x.frame.patches && x.frame.fading === 0);
    const tiledImg = await read();
    const half = 0.45 * centre.r;
    const sp = sharpness(pictureImg, centre.x, centre.y, half), st = sharpness(tiledImg, centre.x, centre.y, half);
    const spParent = sharpness(parentImg, (await debug()).earth.x, (await debug()).earth.y, half);
    console.log(`      sharpness (mean |Laplacian|): far picture ${sp.toFixed(2)}, tiles ${st.toFixed(2)}; parents alone at 480 px ${spParent.toFixed(2)}`);
    assert(st > 2 * sp && st > 3, `the tiles are sharper than the far picture: ${st.toFixed(2)} against ${sp.toFixed(2)}`);
    // Closer (the globe 650 px in radius): no seam across the face edge at longitude 45 (faces 0 and 1) nor the tile edge at
    // longitude 0 (level 1, face 0): the step between the two pixels straddling the edge is no larger than its neighbours'.
    await set(atTrue(650));
    t = await until('closer, every tile its own', (x) => x.frame.patches > 0 && x.frame.own === x.frame.patches && x.frame.fading === 0 && x.inFlight === 0);
    const close = await read();
    const project = (p) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), p);
    for (const lon of [45, 0]) {
      let edge = 0, ref = 0, n = 0, dark = 0;
      for (let lat = -30; lat <= 36; lat += 1) {
        const P = await project(surface(lon, lat)), P2 = await project(surface(lon + 0.3, lat));
        if (!P || !P2) continue;
        const ux = P2.x - P.x, uy = P2.y - P.y, ul = Math.hypot(ux, uy);
        if (P.x < 4 || P.y < 4 || P.x > close.w - 5 || P.y > close.h - 5 || ul < 0.2) continue;
        const L = (s) => lum(close, P.x + s * ux / ul, P.y + s * uy / ul);
        if (L(0) < 25) continue;   // the night side or the sky
        edge += Math.abs(L(0.5) - L(-0.5));
        ref += (Math.abs(L(1.5) - L(0.5)) + Math.abs(L(-0.5) - L(-1.5)) + Math.abs(L(2.5) - L(1.5)) + Math.abs(L(-1.5) - L(-2.5))) / 4;
        if (L(0) < 0.6 * Math.min(L(-2), L(2))) dark++;
        n++;
      }
      console.log(`      ${lon === 45 ? 'face' : 'tile'} edge at longitude ${lon}: ${n} crossings, mean step across ${(edge / n).toFixed(2)}, beside it ${(ref / n).toFixed(2)}, dark ${dark}`);
      assert(n >= 25, `the edge at longitude ${lon} is on the lit globe: ${n} crossings`);
      assert(edge / n < 1.6 * (ref / n) + 1.5, `no seam at longitude ${lon}: step ${(edge / n).toFixed(2)} against ${(ref / n).toFixed(2)}`);
      assert(dark === 0, `no dark crack at longitude ${lon}`);
    }
    // Close up over the Nile delta and Sinai (the globe 1,200 px in radius): the picture for the owner (the fixture's
    // finest level, about 20 km a texel, magnified).
    await set(atTrue(1200), toW(dirBody(32, 28)));
    await until('close up', (x) => x.frame.patches > 0 && x.frame.own === x.frame.patches && x.frame.fading === 0 && x.inFlight === 0);
    await shoot('close', await read());
    assert(tileRequests.every((p) => /^\/universe\/tiles\/earth\//.test(p)), 'only Earth\'s tiles were asked for');
    assert(tileRequests.filter((p) => p === '/universe/tiles/earth/index.json').length === 1, `the index meta.json names, asked for once: ${tileRequests.filter((p) => !/\/color\//.test(p)).join(', ')}`);
    assert((await tiles()).bodies.moon === undefined, 'the Moon, which meta.json does not name, was never looked for');
    assert(!tileRequests.some((p) => /\/color\/[2-9]\//.test(p)), 'no level the index does not hold');
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally {
    for (const r of [...held.splice(0), ...heldIndex.splice(0)]) r();
    await ctx.close();
  }
});

// The same approach to Earth on the fixture build as published, whose meta.json names no tiles: the tile stream
// asks for nothing (no index, no 404), and Earth stays its picture.
await scenario('universe map: the tiled Earth: no tiles request when meta names none', async () => {
  const R = 6378137;
  /** @type {string[]} */ const tileRequests = [];
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1,
    beforeGoto: async (c) => {
      await routeUniverseFixture(c);
      c.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/universe/tiles/')) tileRequests.push(p); });
    } });
  try {
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    const debug = () => page.evaluate(async () => (await import('./js/universe/mode.js')).universeDebug());
    const meta = await page.evaluate(async () => (await fetch('universe/meta.json')).json());
    assert(meta.tiles === undefined, 'the fixture build names no tiles');
    let d;
    for (let i = 0; i < 80 && !(d = await debug()).data?.totalBytes; i++) await page.waitForTimeout(125);
    const set = async (dist) => { await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v), { focus: [0, 0, 0], logD: Math.log10(dist), yaw: 0.4, pitch: 0.1 }); await page.waitForTimeout(400); };
    await set(20 * R);
    d = await debug();
    const k = d.earth.r * 20 * R;
    for (const px of [480, 900]) {
      await set(k / px);
      d = await debug();
      assert(d.earth.r > 400, `Earth is ${d.earth.r} px in radius`);
    }
    await page.waitForTimeout(1000);
    d = await debug();
    console.log(`      Earth at ${d.earth.r.toFixed(0)} px: tile requests ${tileRequests.length}, tile stream ${JSON.stringify(d.layers.bodies.tiles.bodies)}, patches ${d.layers.bodies.tiles.frame.patches}`);
    assert(tileRequests.length === 0, `no tiles request when meta names none: ${tileRequests.join(', ')}`);
    assert(Object.keys(d.layers.bodies.tiles.bodies).length === 0 && d.layers.bodies.tiles.frame.patches === 0, `no body is streamed: ${JSON.stringify(d.layers.bodies.tiles)}`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally { await ctx.close(); }
});

// The Moon's relief on the tiled globe (bodystream.js resolveAux, shaders/bodies.js TILE_RELIEF_FRAGMENT,
// relief.js), on the Moon tile fixture tests/fixtures/universe-tiles/moon (make_moon.py: the published 1024 px
// Moon picture as colour, made-up heights as aux: a dome 5 km high, sigma 2.5 degrees, at 25 E 15 N; a fixture,
// NOT LOLA). Read from the drawing buffer (universeReadPixels). At a time when the Sun stands about 8 degrees
// above the dome (near the terminator), looking straight down on it: while every aux tile is held back the
// colour tiles are all drawn, their own, in full (aux never blocks colour), lit on the smooth sphere; once aux
// arrives the dome's sunward flank is brighter and its far flank darker than on the smooth sphere, and flat
// ground away from it is unchanged. RELIEF_SHOTS=<folder> writes the two pictures (with and without relief).
await scenario('universe map: the Moon\'s relief: aux streams behind the colour, never holding it back, and a dome is lit on its sunward side', async () => {
  const R = 1737400, DOME = { lon: 25, lat: 15, sigmaDeg: 2.5 };
  const tilesDir = path.join(ROOT, 'tests/fixtures/universe-tiles');
  /** @type {string[]} */ const tileRequests = [];
  /** @type {(() => void)[]} */ const held = [];
  let holdAux = true;
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1,
    beforeGoto: async (c) => {
      await routeUniverseFixture(c);
      const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
      meta.tiles = JSON.parse(await readFile(path.join(tilesDir, 'meta-tiles-moon.json'), 'utf8')).tiles;
      const metaBody = JSON.stringify(meta);
      await c.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
      c.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/universe/tiles/')) tileRequests.push(p); });
      await c.route((url) => url.pathname.startsWith('/universe/tiles/'), async (route) => {
        const rel = new URL(route.request().url()).pathname.slice('/universe/tiles/'.length);
        if (holdAux && /^moon\/aux\//.test(rel)) await new Promise((resolve) => held.push(resolve));
        const type = rel.endsWith('.json') ? 'application/json' : rel.endsWith('.png') ? 'image/png' : 'image/jpeg';
        try {
          await route.fulfill({ body: await readFile(path.join(tilesDir, rel)), contentType: type });
        } catch (err) { await route.fulfill({ status: 404, body: 'not found' }).catch(() => {}); }
      });
    } });
  try {
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    const debug = () => page.evaluate(async () => (await import('./js/universe/mode.js')).universeDebug());
    const tiles = async () => (await debug()).layers.bodies.tiles;
    const until = async (what, ok) => {
      let t;
      for (let i = 0; i < 160; i++) { t = await tiles(); if (ok(t)) return t; await page.waitForTimeout(125); }
      throw new Error(`${what}: ${JSON.stringify(t)}`);
    };
    const dirBody = (lon, lat) => { const a = lon * Math.PI / 180, b = lat * Math.PI / 180; return [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)]; };
    // A time when the Sun is 7 to 9 degrees above the dome (the scene's own Sun and Moon frame).
    const found = await page.evaluate(async ({ d }) => {
      const { solarSystemAt } = await import('./js/universe/solarsystem.js');
      for (let h = 0; h < 24 * 31; h++) {
        const date = new Date(Date.UTC(2025, 2, 1) + h * 3600e3);
        const ss = solarSystemAt(date), m = ss.rotations.moon, at = ss.positionsM.moon, sun = ss.positionsM.sun;
        const w = [0, 1, 2].map((i) => m[i] * d[0] + m[3 + i] * d[1] + m[6 + i] * d[2]);
        const s = [0, 1, 2].map((i) => sun[i] - at[i]), n = Math.hypot(...s);
        const elev = Math.asin((w[0] * s[0] + w[1] * s[1] + w[2] * s[2]) / n) * 180 / Math.PI;
        if (elev > 7 && elev < 9) return { date: date.toISOString(), elev, moon: at, rot: Array.from(m), sun };
      }
      return null;
    }, { d: dirBody(DOME.lon, DOME.lat) });
    assert(found, 'a time with the Sun low over the dome');
    await page.evaluate(async (t) => (await import('./js/clock.js')).setAppTime(new Date(t)), found.date);
    const toW = (v) => [0, 1, 2].map((i) => found.rot[i] * v[0] + found.rot[3 + i] * v[1] + found.rot[6 + i] * v[2]);
    const norm = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
    const dW = toW(dirBody(DOME.lon, DOME.lat));
    const sunDir = norm(found.sun.map((s, i) => s - found.moon[i]));
    const k0 = dW.reduce((a, x, i) => a + x * sunDir[i], 0);
    const sT = norm(sunDir.map((s, i) => s - k0 * dW[i]));               // toward the Sun along the ground at the dome
    const sP = [dW[1] * sT[2] - dW[2] * sT[1], dW[2] * sT[0] - dW[0] * sT[2], dW[0] * sT[1] - dW[1] * sT[0]];   // along the terminator
    const at = (theta, along = sT) => { const a = theta * Math.PI / 180; return norm(dW.map((x, i) => x * Math.cos(a) + along[i] * Math.sin(a))).map((x, i) => found.moon[i] + R * x); };
    // The camera comes to 1.15 lunar radii of the Moon in focus (camera.js focusLimit), so on a normal 1200x900 view: 'whole' is the
    // Moon 2.75 radii out, past TILE_START_PX in radius; 'close' puts the eye 0.4 lunar radii above the dome, so the terminator lies
    // near the view's edge. Both look at the Moon's centre over the dome.
    const D = 2.75 * R;
    const view = (eye) => ({ focus: found.moon, logD: Math.log10(eye), yaw: Math.atan2(dW[1], dW[0]), pitch: Math.asin(dW[2]) });
    const set = async (eye) => { await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v), view(eye)); await page.waitForTimeout(300); };
    const project = (p) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), p);
    const read = async () => {
      const r = await page.evaluate(async () => (await import('./js/universe/mode.js')).universeReadPixels(null));
      return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
    };
    const EYE = { whole: D, close: 1.4 * R };
    const side = norm([dW[1], -dW[0], 0]);
    await set(EYE.whole);
    const c0 = await project(found.moon), c1 = await project(found.moon.map((x, i) => x + R * side[i]));
    const radiusPx = Math.hypot(c1.x - c0.x, c1.y - c0.y) * Math.sqrt(1 - (R / D) ** 2);
    assert(radiusPx > 410, `the Moon is ${radiusPx.toFixed(0)} px in radius`);
    assert(Math.abs((await debug()).view.logD - Math.log10(D)) < 1e-9, 'the view is where it was set, inside the old 7,330 km limit');
    const colourOnly = (x) => x.bodies.moon === 'ready' && x.frame.patches > 0 && x.frame.own === x.frame.patches && x.frame.fading === 0 &&
      x.inFlight <= held.length && held.length > 0;
    /** @type {Record<string, {w: number, h: number, data: Buffer}>} */ const smooth = {}, relief = {};
    for (const v of ['whole', 'close']) {
      await set(EYE[v]);
      const t = await until(`${v}: the colour tiles drawn in full while every aux tile is held back`, colourOnly);
      assert(t.frame.relief === t.frame.patches && t.frame.reliefNone === t.frame.patches, `${v}: relief light on the smooth sphere: ${JSON.stringify(t.frame)}`);
      smooth[v] = await read();
    }
    const firstAux = tileRequests.findIndex((p) => /\/aux\//.test(p));
    assert(firstAux > 0 && tileRequests.slice(0, firstAux).some((p) => /\/color\//.test(p)), 'colour is asked for before aux');
    holdAux = false;
    for (const r of held.splice(0)) r();
    for (const v of ['close', 'whole']) {
      await set(EYE[v]);
      await until(`${v}: the aux tiles load`, (x) => x.frame.patches > 0 && x.frame.reliefOwn === x.frame.patches && x.inFlight === 0 && x.frame.fading === 0);
      await page.waitForTimeout(600);                                      // the relief's own fade (TILE_FADE_MS)
      const t = await tiles();
      console.log(`      ${v}: ${found.date}, the Sun ${found.elev.toFixed(1)} degrees over the dome; ${JSON.stringify(t.frame)}; aux resident ${t.aux.resident}`);
      relief[v] = await read();
    }
    const lum = (img, x, y) => {
      let s = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const q = ((Math.round(y) + j) * img.w + Math.round(x) + i) * 4;
        s += 0.2126 * img.data[q] + 0.7152 * img.data[q + 1] + 0.0722 * img.data[q + 2];
      }
      return s / 9;
    };
    for (const v of ['whole', 'close']) {
      await set(EYE[v]);
      /** @type {Record<string, number>} */ const ratio = {};
      for (const [name, theta, along] of [['sunward', DOME.sigmaDeg, sT], ['far', -DOME.sigmaDeg, sT], ['flat', 3 * DOME.sigmaDeg, sT], ['flatSide', 3 * DOME.sigmaDeg, sP]]) {
        const P = await project(at(theta, along));
        const img = relief[v];
        assert(P && P.x > 2 && P.y > 2 && P.x < img.w - 3 && P.y < img.h - 3, `${v} ${name} is on screen`);
        const a = lum(img, P.x, P.y), b = lum(smooth[v], P.x, P.y);
        assert(b > 8, `${v} ${name}: lit ground (${b.toFixed(1)})`);
        ratio[name] = a / b;
        console.log(`      ${v} ${name} (${theta} degrees from the dome${along === sT ? ' toward the Sun' : ', along the terminator'}, at ${P.x.toFixed(0)}, ${P.y.toFixed(0)}): relief ${a.toFixed(1)}, smooth ${b.toFixed(1)}, ratio ${ratio[name].toFixed(3)}`);
      }
      assert(ratio.sunward > 1.08, `${v}: the dome's sunward flank is brighter with relief: ${ratio.sunward}`);
      assert(ratio.far < 0.92, `${v}: its far flank is darker: ${ratio.far}`);
      for (const k2 of ['flat', 'flatSide']) assert(Math.abs(ratio[k2] - 1) < 0.04, `${v}: flat ground away from the dome is unchanged: ${k2} ${ratio[k2]}`);
    }
    const shots = process.env.RELIEF_SHOTS;
    if (shots) {
      const crc = (buf) => { const x = Buffer.alloc(4); x.writeUInt32BE(zlib.crc32(buf) >>> 0); return x; };
      const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
      await mkdir(shots, { recursive: true });
      for (const v of ['whole', 'close']) for (const [name, img] of [['relief', relief[v]], ['smooth', smooth[v]]]) {
        const ihdr = Buffer.alloc(13);
        ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 6;
        const raw = Buffer.alloc((img.w * 4 + 1) * img.h);
        for (let y = 0; y < img.h; y++) img.data.copy(raw, y * (img.w * 4 + 1) + 1, y * img.w * 4, (y + 1) * img.w * 4);
        for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) raw[y * (img.w * 4 + 1) + 1 + x * 4 + 3] = 255;
        const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
        await (await import('node:fs/promises')).writeFile(path.join(shots, `moon-${v}-${name}-${ENGINE}.png`), png);
      }
    }
    assert(tileRequests.every((p) => /^\/universe\/tiles\/moon\//.test(p)), 'only the Moon\'s tiles were asked for');
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally {
    for (const r of held.splice(0)) r();
    await ctx.close();
  }
});

// Earth's night lights, water and the Sun's glint (bodystream.js resolveExtra, shaders/bodies.js tileFragment with
// earthx, layers/bodies.js), on the Earth tile fixture's earthx channel (tests/fixtures/universe-tiles/make_earth.py:
// MADE-UP lights round real places, one made-up cluster in the Sahara flagged simulated, water derived from the
// colour; a fixture, NOT Black Marble). Read from the drawing buffer (universeReadPixels). At the March equinox,
// 18:00 UTC, looking down on 0 E 20 N, Earth 600 px in radius: the terminator crosses the disc, Europe, Africa and
// the Middle East are in the night, the Atlantic in the day. The same view is drawn from a build whose index has no
// earthx (meta.json naming that index) and from the fixture as made: while every earthx tile is held back the colour
// tiles are all drawn, their own (earthx never blocks colour), and the globe matches the build without earthx; once
// earthx arrives night cities are lit, a city in twilight partly, day-side land is unchanged (no lights by day, land
// matte), and the ocean at the mirror point glints; "Real data only" leaves out the simulated cluster and keeps the
// measured lights. EARTHX_SHOTS=<folder> writes the pictures (with, without, real data only, held).
await scenario('universe map: Earth\'s night lights and glint: earthx streams behind the colour; cities lit at night only, fading in through twilight; the sea glints by day, land stays matte; "Real data only" drops the simulated lights', async () => {
  const DATE = '2025-03-20T18:00:00Z', R = 6378137;
  const tilesDir = path.join(ROOT, 'tests/fixtures/universe-tiles');
  const entry = JSON.parse(await readFile(path.join(tilesDir, 'meta-tiles.json'), 'utf8')).tiles[0];
  const fullIndex = await readFile(path.join(tilesDir, 'earth/index.json'));
  const stripped = JSON.parse(fullIndex.toString('utf8'));
  // Both builds without the fixture's clouds (they have their own scenario): with earthx, and without.
  delete stripped.channels.clouds;
  const withXBody = Buffer.from(JSON.stringify(stripped));
  delete stripped.channels.earthx;
  const strippedBody = Buffer.from(JSON.stringify(stripped));
  const open = async (withX) => {
    /** @type {string[]} */ const tileRequests = [];
    /** @type {(() => void)[]} */ const held = [];
    const ctl = { hold: withX, tileRequests, held };
    const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 1400, height: 1400 }, deviceScaleFactor: 1,
      beforeGoto: async (c) => {
        await routeUniverseFixture(c);
        const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
        const served = withX ? withXBody : strippedBody;
        meta.tiles = [{ ...entry, bytes: served.length, sha256: createHash('sha256').update(served).digest('hex') }];
        const metaBody = JSON.stringify(meta);
        await c.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
        c.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/universe/tiles/')) tileRequests.push(p); });
        await c.route((url) => url.pathname.startsWith('/universe/tiles/'), async (route) => {
          const rel = new URL(route.request().url()).pathname.slice('/universe/tiles/'.length);
          if (ctl.hold && /^earth\/earthx\//.test(rel)) await new Promise((resolve) => held.push(resolve));
          const type = rel.endsWith('.json') ? 'application/json' : rel.endsWith('.png') ? 'image/png' : 'image/jpeg';
          try {
            const body = rel === 'earth/index.json' ? (withX ? withXBody : strippedBody) : await readFile(path.join(tilesDir, rel));
            await route.fulfill({ body, contentType: type });
          } catch (err) { await route.fulfill({ status: 404, body: 'not found' }).catch(() => {}); }
        });
      } });
    return { ctx, page, ctl };
  };
  const shots = process.env.EARTHX_SHOTS;
  const crc = (buf) => { const x = Buffer.alloc(4); x.writeUInt32BE(zlib.crc32(buf) >>> 0); return x; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
  const shoot = async (name, img) => {
    if (!shots) return;
    await mkdir(shots, { recursive: true });
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const raw = Buffer.alloc((img.w * 4 + 1) * img.h);
    for (let y = 0; y < img.h; y++) img.data.copy(raw, y * (img.w * 4 + 1) + 1, y * img.w * 4, (y + 1) * img.w * 4);
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) raw[y * (img.w * 4 + 1) + 1 + x * 4 + 3] = 255;
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    await (await import('node:fs/promises')).writeFile(path.join(shots, `earthx-${name}-${ENGINE}.png`), png);
  };
  const lum = (img, x, y) => {
    let s = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const q = ((Math.round(y) + j) * img.w + Math.round(x) + i) * 4;
      s += 0.2126 * img.data[q] + 0.7152 * img.data[q + 1] + 0.0722 * img.data[q + 2];
    }
    return s / 9;
  };
  // Drive one page to the view; returns helpers bound to it.
  const drive = async (page) => {
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    const debug = () => page.evaluate(async () => (await import('./js/universe/mode.js')).universeDebug());
    const tiles = async () => (await debug()).layers.bodies.tiles;
    const until = async (what, ok) => {
      let t;
      for (let i = 0; i < 200; i++) { t = await tiles(); if (ok(t)) return t; await page.waitForTimeout(125); }
      throw new Error(`${what}: ${JSON.stringify(t)}`);
    };
    await page.evaluate(async (t) => (await import('./js/clock.js')).setAppTime(new Date(t)), DATE);
    const g = await page.evaluate(async (t) => {
      const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(t));
      return { earth: ss.positionsM.earth, sun: ss.positionsM.sun, rot: ss.rotations.earth };
    }, DATE);
    const toW = (v) => [0, 1, 2].map((i) => g.rot[i] * v[0] + g.rot[3 + i] * v[1] + g.rot[6 + i] * v[2]);
    const norm = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const dirBody = (lon, lat) => { const a = lon * Math.PI / 180, b = lat * Math.PI / 180; return [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)]; };
    const eyeDir = toW(dirBody(0, 20));
    const sunDir = norm(g.sun.map((s, i) => s - g.earth[i]));
    const view = (dist) => ({ focus: g.earth, logD: Math.log10(dist), yaw: Math.atan2(eyeDir[1], eyeDir[0]), pitch: Math.asin(eyeDir[2]) });
    const set = async (dist) => { await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v), view(dist)); await page.waitForTimeout(300); };
    await set(20 * R);
    const k = (await debug()).earth.r * 20 * R;
    const dist = k / 600;
    await set(dist);
    const project = (p) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), p);
    const read = async () => {
      const r = await page.evaluate(async () => (await import('./js/universe/mode.js')).universeReadPixels(null));
      return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
    };
    const Q = 6356752.3 / 6378136.6;
    // A place: where it is on screen, the Sun's and the eye's cosines there (smooth sphere; the eye far off along eyeDir).
    const place = async (lon, lat) => {
      const v = dirBody(lon, lat), n = toW(v);
      const P = await project(toW([v[0], v[1], v[2] * Q]).map((x, i) => g.earth[i] + R * x));
      return { P, mu0: dot(n, sunDir), mu: dot(n, eyeDir) };
    };
    // The mirror point: the normal halfway between the Sun and the eye.
    const h = norm(sunDir.map((s, i) => s + eyeDir[i]));
    const glintP = await project(g.earth.map((x, i) => x + R * h[i]));
    return { debug, tiles, until, set, dist, read, place, glintP, h, sunDir, eyeDir };
  };
  const colourDrawn = (x) => x.bodies.earth === 'ready' && x.frame.patches > 0 && x.frame.own === x.frame.patches && x.frame.fading === 0;
  // 1. Without earthx: the colour alone, by TILE_FRAGMENT.
  let without, heldImg, withImg, realImg;
  {
    const { ctx, page, ctl } = await open(false);
    try {
      const d = await drive(page);
      const t = await d.until('the colour tiles, no earthx in the index', (x) => colourDrawn(x) && x.inFlight === 0);
      assert(t.frame.earthx === 0, `no earthx drawn: ${JSON.stringify(t.frame)}`);
      assert(!ctl.tileRequests.some((p) => /earthx/.test(p)), 'an index without earthx: no earthx tile asked for');
      without = await d.read();
      await shoot('without', without);
      assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
    } finally { await ctx.close(); }
  }
  // 2. With earthx: first held back (colour unblocked), then loaded.
  const { ctx, page, ctl } = await open(true);
  try {
    const d = await drive(page);
    let t = await d.until('the colour tiles drawn in full while every earthx tile is held back', (x) => colourDrawn(x) && x.inFlight <= ctl.held.length && ctl.held.length > 0);
    assert(t.frame.earthx === t.frame.patches && t.frame.earthxNone === t.frame.patches, `earthx program, nothing loaded: ${JSON.stringify(t.frame)}`);
    heldImg = await d.read();
    await shoot('held', heldImg);
    const firstX = ctl.tileRequests.findIndex((p) => /\/earthx\//.test(p));
    assert(firstX > 0 && ctl.tileRequests.slice(0, firstX).some((p) => /\/color\//.test(p)), 'colour is asked for before earthx');
    ctl.hold = false;
    for (const r of ctl.held.splice(0)) r();
    t = await d.until('the earthx tiles load', (x) => colourDrawn(x) && x.frame.earthxOwn === x.frame.patches && x.inFlight === 0);
    await page.waitForTimeout(600);
    t = await d.tiles();
    console.log(`      ${JSON.stringify(t.frame)}; earthx resident ${t.extras?.earthx}`);
    withImg = await d.read();
    await shoot('with', withImg);
    // Held back, the globe is the build without earthx: the same light on the same colour.
    let diff = 0, n = 0;
    for (let y = 7; y < without.h - 7; y += 7) for (let x = 7; x < without.w - 7; x += 7) { diff += Math.abs(lum(heldImg, x, y) - lum(without, x, y)); n++; }
    console.log(`      held against without earthx: mean |difference| ${(diff / n).toFixed(3)}`);
    assert(diff / n < 0.5, `held back, the globe is drawn as without earthx: ${diff / n}`);
    const at = async (name, lon, lat) => {
      const p = await d.place(lon, lat);
      assert(p.P && p.mu > 0.2 && p.P.x > 2 && p.P.y > 2 && p.P.x < withImg.w - 3 && p.P.y < withImg.h - 3, `${name} is on the visible disc: ${JSON.stringify(p)}`);
      const a = lum(withImg, p.P.x, p.P.y), b = lum(without, p.P.x, p.P.y);
      console.log(`      ${name} (${lon}, ${lat}): Sun ${(Math.asin(p.mu0) * 180 / Math.PI).toFixed(1)} degrees, with ${a.toFixed(1)}, without ${b.toFixed(1)}`);
      return { ...p, a, b };
    };
    // Night cities: lit, warm (red over blue).
    for (const [name, lon, lat] of [['Cairo', 31.2, 30.0], ['Istanbul', 28.9, 41.0], ['Moscow', 37.6, 55.8]]) {
      const c = await at(name, lon, lat);
      assert(c.mu0 < -0.2, `${name} is in the night`);
      assert(c.a > c.b + 40 && c.b < 15, `${name}: city lights at night: ${c.a} against ${c.b}`);
      const q = (Math.round(c.P.y) * withImg.w + Math.round(c.P.x)) * 4;
      assert(withImg.data[q] > withImg.data[q + 2] + 20, `${name}: warm lights: ${[...withImg.data.subarray(q, q + 3)]}`);
    }
    // A city in twilight (the Sun a few degrees down): partly lit, less than a city in full night of the same made-up brightness.
    const lagos = await at('Lagos (twilight)', 3.4, 6.5), mumbai = await at('Cairo', 31.2, 30.0);
    assert(lagos.mu0 < 0 && lagos.mu0 > -0.17, `Lagos is in twilight: ${lagos.mu0}`);
    assert(lagos.a > lagos.b + 3 && lagos.a - lagos.b < 0.8 * (mumbai.a - mumbai.b), `twilight lights fade in: ${lagos.a - lagos.b} against ${mumbai.a - mumbai.b}`);
    // Day-side land: no lights by day (New York is a fixture city), land matte (no glint).
    for (const [name, lon, lat] of [['New York (day)', -74.0, 40.7], ['Amazon (day)', -60, -5], ['Greenland (day)', -40, 72]]) {
      const c = await at(name, lon, lat);
      assert(c.mu0 > 0.1, `${name} is in the day`);
      assert(Math.abs(c.a - c.b) < 2.5, `${name}: unchanged by day: ${c.a} against ${c.b}`);
    }
    // The ocean at the mirror point glints; land never.
    const gp = d.glintP;
    assert(gp && gp.x > 2 && gp.y > 2, 'the mirror point is on screen');
    const ga = lum(withImg, gp.x, gp.y), gb = lum(without, gp.x, gp.y);
    console.log(`      glint at the mirror point (${gp.x.toFixed(0)}, ${gp.y.toFixed(0)}): with ${ga.toFixed(1)}, without ${gb.toFixed(1)}`);
    assert(ga > gb + 15 && ga > 1.3 * gb, `the sea glints at the mirror point: ${ga} against ${gb}`);
    // The simulated Sahara cluster: lit with earthx; left out under "Real data only" (Cairo stays).
    const sahara = await at('Sahara (simulated)', 10, 23);
    assert(sahara.a > sahara.b + 20, `the simulated cluster is drawn by default: ${sahara.a} against ${sahara.b}`);
    await page.evaluate(async () => (await import('./js/universe/mode.js')).universeSetRealOnly(true));
    await page.waitForTimeout(500);
    realImg = await d.read();
    await shoot('realonly', realImg);
    const sR = lum(realImg, sahara.P.x, sahara.P.y), cR = lum(realImg, mumbai.P.x, mumbai.P.y);
    console.log(`      Real data only: Sahara ${sR.toFixed(1)} (without ${sahara.b.toFixed(1)}), Cairo ${cR.toFixed(1)}`);
    assert(Math.abs(sR - sahara.b) < 3, `Real data only drops the simulated lights: ${sR} against ${sahara.b}`);
    assert(Math.abs(cR - mumbai.a) < 2, `and keeps the measured ones: ${cR} against ${mumbai.a}`);
    assert(ctl.tileRequests.every((p) => /^\/universe\/tiles\/earth\//.test(p)), 'only Earth\'s tiles');
    assert(!ctl.tileRequests.some((p) => /\/earthx\/[2-9]\//.test(p)), 'no earthx level the index does not hold');
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally {
    for (const r of ctl.held.splice(0)) r();
    await ctx.close();
  }
});

await scenario('universe map: the camera comes close to every body: 1.15 of its largest radius, the globe drawn whole there (Moon, Pluto, Jupiter, the Sun), and the Moon\'s tiles and relief show on a phone and a desktop', async () => {
  const tilesDir = path.join(ROOT, 'tests/fixtures/universe-tiles');
  const VIEWS_PX = [{ name: 'desktop', width: 1200, height: 900 }, { name: 'phone', width: 390, height: 844 }];
  const shots = process.env.CLOSE_SHOTS;
  const png = (img) => {
    const crc = (buf) => { const x = Buffer.alloc(4); x.writeUInt32BE(zlib.crc32(buf) >>> 0); return x; };
    const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const raw = Buffer.alloc((img.w * 4 + 1) * img.h);
    for (let y = 0; y < img.h; y++) img.data.copy(raw, y * (img.w * 4 + 1) + 1, y * img.w * 4, (y + 1) * img.w * 4);
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) raw[y * (img.w * 4 + 1) + 1 + x * 4 + 3] = 255;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  };
  for (const vp of VIEWS_PX) {
    /** @type {string[]} */ const tileRequests = [];
    const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1,
      beforeGoto: async (c) => {
        await routeUniverseFixture(c);
        const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
        meta.tiles = JSON.parse(await readFile(path.join(tilesDir, 'meta-tiles-moon.json'), 'utf8')).tiles;
        const metaBody = JSON.stringify(meta);
        await c.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
        c.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/universe/tiles/')) tileRequests.push(p); });
        await c.route((url) => url.pathname.startsWith('/universe/tiles/'), async (route) => {
          const rel = new URL(route.request().url()).pathname.slice('/universe/tiles/'.length);
          const type = rel.endsWith('.json') ? 'application/json' : rel.endsWith('.png') ? 'image/png' : 'image/jpeg';
          try {
            await route.fulfill({ body: await readFile(path.join(tilesDir, rel)), contentType: type });
          } catch (err) { await route.fulfill({ status: 404, body: 'not found' }).catch(() => {}); }
        });
      } });
    try {
      await cosmosOn(page);
      await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
      await page.evaluate(async () => (await import('./js/clock.js')).setAppTime(new Date(Date.UTC(2026, 11, 5, 12))));
      await page.waitForTimeout(300);
      const debug = () => page.evaluate(async () => (await import('./js/universe/mode.js')).universeDebug());
      const read = async () => {
        const r = await page.evaluate(async () => (await import('./js/universe/mode.js')).universeReadPixels(null));
        return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
      };
      const at = await page.evaluate(async () => {
        const { solarSystemAt } = await import('./js/universe/solarsystem.js');
        const { BODIES } = await import('./js/universe/bodies.js');
        const ss = solarSystemAt(new Date(Date.UTC(2026, 11, 5, 12)));
        return Object.fromEntries(BODIES.map((b) => [b.id, { posM: b.id === 'earth' ? [0, 0, 0] : ss.positionsM[b.id], a: b.equatorialRadiusKm * 1000, sun: ss.positionsM.sun }]));
      });
      // The eye on the body's sunward side (full phase), so every pixel of the globe in view is lit; the Sun is seen from Earth's side.
      const closest = async (id) => {
        const b = at[id];
        const s = id === 'sun' ? [-b.posM[0], -b.posM[1], -b.posM[2]] : b.sun.map((x, i) => x - b.posM[i]);
        const n = Math.hypot(...s), back = s.map((x) => x / n);
        // The app clock runs: put it back on the moment the positions are for (the scene's bodies follow), then set the view at once.
        const d = await page.evaluate(async (v) => {
          (await import('./js/clock.js')).setAppTime(new Date(Date.UTC(2026, 11, 5, 12)));
          const m = await import('./js/universe/mode.js');
          m.universeSetView(v);
          return m.universeDebug();
        }, { focus: b.posM, logD: -5, yaw: Math.atan2(back[1], back[0]), pitch: Math.asin(back[2]) });
        await page.waitForTimeout(300);
        return d;
      };
      for (const id of ['moon', 'pluto', 'jupiter', 'sun']) {
        const d = await closest(id);
        assert(d.limit.id === id, `${vp.name} ${id}: the body in focus: ${d.limit.id}`);
        const want = Math.log10(1.15 * at[id].a);
        assert(Math.abs(d.view.logD - want) < 1e-4, `${vp.name} ${id}: the nearest approach (within the few ms the clock ran) is 1.15 of its largest radius: ${10 ** d.view.logD} m`);
        // Drawn whole at the closest approach: the globe fills the view (60 degrees in radius, the view 20 across the short side) and
        // no pixel shows the background through it (a near plane or depth fault would cut a hole).
        if (id === 'moon') {
          const ok = (t) => t.bodies.moon === 'ready' && t.frame.patches > 0 && t.frame.own === t.frame.patches && t.frame.fading === 0 &&
            t.frame.reliefOwn === t.frame.patches && t.inFlight === 0;
          let t;
          for (let i = 0; i < 160; i++) { t = (await debug()).layers.bodies.tiles; if (ok(t)) break; await page.waitForTimeout(125); }
          assert(ok(t), `${vp.name}: the Moon's colour and relief tiles drawn at the closest approach: ${JSON.stringify(t)}`);
          await page.waitForTimeout(600);
          console.log(`      ${vp.name} ${vp.width}x${vp.height}: the Moon at ${(10 ** d.view.logD / 1e3).toFixed(0)} km: ${JSON.stringify(t.frame)}`);
        }
        const img = await read();
        let dark = 0, sum = 0;
        for (let q = 0; q < img.data.length; q += 4) {
          const l = 0.2126 * img.data[q] + 0.7152 * img.data[q + 1] + 0.0722 * img.data[q + 2];
          sum += l;
          if (l < 12) dark++;
        }
        console.log(`      ${vp.name} ${id}: eye ${(10 ** d.view.logD / 1e3).toFixed(0)} km from the centre; mean light ${(sum / (img.w * img.h)).toFixed(1)}; ${dark} background pixels of ${img.w * img.h}`);
        assert(dark === 0, `${vp.name} ${id}: the globe covers the whole view (${dark} background pixels)`);
        if (shots && (id === 'moon' || id === 'pluto')) {
          await mkdir(shots, { recursive: true });
          await (await import('node:fs/promises')).writeFile(path.join(shots, `closest-${id}-${vp.name}-${ENGINE}.png`), png(img));
        }
      }
      // Far from every body the old limit holds.
      await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v), { focus: [1e13, 2e12, -3e12], logD: -5 });
      const free = await debug();
      assert(free.limit.id === null && Math.abs(10 ** free.view.logD - 1.15 * 6371000) < 1, `${vp.name}: no body in focus, today's limit: ${JSON.stringify(free.limit)}`);
      assert(tileRequests.length > 0 && tileRequests.every((p) => /^\/universe\/tiles\/moon\//.test(p)), 'only the Moon\'s tiles were asked for');
      assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
    } finally {
      await ctx.close();
    }
  }
});

// Earth's atmosphere (BODIES-PLAN item 8; js/universe/atmosphere.js): computed lighting, single scattering, not
// data. Read from the drawing buffer (universeReadPixels), with the air switched off and on (atmosphere.js
// setAtmospheresEnabled, a debug lever) on the same view. The Earth tile fixture (made-up colours and lights).
// ATMO_SHOTS=<dir> writes the pictures (whole Earth by day, a crescent, the limb close up, a far Earth; each with
// and without the air) as PNGs.
await scenario('universe map: Earth\'s atmosphere: a blue rim outside the solid limb, brighter toward the Sun, redder at the terminator, dark on the night side; the ground hazed toward the limb, nearly unchanged at the disc\'s centre; a far Earth\'s rim neither flickers nor grows', async () => {
  const DATE = '2025-03-20T18:00:00Z', R = 6378137, RP = 6356752;
  const tilesDir = path.join(ROOT, 'tests/fixtures/universe-tiles');
  const entry = JSON.parse(await readFile(path.join(tilesDir, 'meta-tiles.json'), 'utf8')).tiles[0];
  // Without the fixture's clouds (their own scenario): since v169 the whole Earth 360 px in radius is drawn from its
  // coarse tiles, clouds included, and a cloud field would stand where the ground's haze is measured.
  const noClouds = JSON.parse((await readFile(path.join(tilesDir, 'earth/index.json'))).toString('utf8'));
  delete noClouds.channels.clouds;
  const noCloudsBody = Buffer.from(JSON.stringify(noClouds));
  const W = 1000, H = 1000;
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: W, height: H }, deviceScaleFactor: 1,
    beforeGoto: async (c) => {
      await routeUniverseFixture(c);
      const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
      meta.tiles = [{ ...entry, bytes: noCloudsBody.length, sha256: createHash('sha256').update(noCloudsBody).digest('hex') }];
      const metaBody = JSON.stringify(meta);
      await c.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
      await c.route((url) => url.pathname.startsWith('/universe/tiles/'), async (route) => {
        const rel = new URL(route.request().url()).pathname.slice('/universe/tiles/'.length);
        const type = rel.endsWith('.json') ? 'application/json' : rel.endsWith('.png') ? 'image/png' : 'image/jpeg';
        try { await route.fulfill({ body: rel === 'earth/index.json' ? noCloudsBody : await readFile(path.join(tilesDir, rel)), contentType: type }); } catch { await route.fulfill({ status: 404, body: 'not found' }).catch(() => {}); }
      });
    } });
  const shots = process.env.ATMO_SHOTS;
  const crc = (buf) => { const x = Buffer.alloc(4); x.writeUInt32BE(zlib.crc32(buf) >>> 0); return x; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
  const shoot = async (name, img) => {
    if (!shots) return;
    await mkdir(shots, { recursive: true });
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const raw = Buffer.alloc((img.w * 4 + 1) * img.h);
    for (let y = 0; y < img.h; y++) img.data.copy(raw, y * (img.w * 4 + 1) + 1, y * img.w * 4, (y + 1) * img.w * 4);
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) raw[y * (img.w * 4 + 1) + 1 + x * 4 + 3] = 255;
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    await (await import('node:fs/promises')).writeFile(path.join(shots, `atmosphere-${name}-${ENGINE}.png`), png);
  };
  // The mean colour of the 3 x 3 pixels round a point (bilinear-free: rounded centre).
  const rgb = (img, x, y) => {
    const s = [0, 0, 0];
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const q = ((Math.round(y) + j) * img.w + Math.round(x) + i) * 4;
      for (let c = 0; c < 3; c++) s[c] += img.data[q + c] / 9;
    }
    return s;
  };
  const px1 = (img, x, y) => { const q = (Math.floor(y) * img.w + Math.floor(x)) * 4; return [img.data[q], img.data[q + 1], img.data[q + 2]]; };
  const lumOf = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const fmt = (c) => c.map((x) => x.toFixed(0)).join(',');
  const air = (on) => page.evaluate(async (o) => (await import('./js/universe/atmosphere.js')).setAtmospheresEnabled(o), on);
  try {
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    const debug = () => page.evaluate(async () => (await import('./js/universe/mode.js')).universeDebug());
    await page.evaluate(async (t) => (await import('./js/clock.js')).setAppTime(new Date(t)), DATE);
    const g = await page.evaluate(async (t) => {
      const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(t));
      return { earth: ss.positionsM.earth, sun: ss.positionsM.sun };
    }, DATE);
    const norm = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const add = (a, b, k = 1) => a.map((x, i) => x + k * b[i]);
    const sunDir = norm(g.sun.map((s, i) => s - g.earth[i]));
    const north = [0, 0, 1];
    // The eye's direction from Earth: the Sun's turned by `deg` about the polar axis (the equinox Sun is in the equator's plane).
    const side = norm(cross(north, sunDir));
    const eyeAt = (deg) => { const a = deg * Math.PI / 180; return norm(add(sunDir.map((x) => x * Math.cos(a)), side, Math.sin(a))); };
    let eye = null;
    const set = async (eyeDir, dist, focus = g.earth) => {
      await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v),
        { focus, logD: Math.log10(dist), yaw: Math.atan2(eyeDir[1], eyeDir[0]), pitch: Math.asin(eyeDir[2]) });
      eye = add(focus, eyeDir, dist);
      await page.waitForTimeout(250);
    };
    const project = (p) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), p);
    const read = async () => {
      const r = await page.evaluate(async () => (await import('./js/universe/mode.js')).universeReadPixels(null));
      return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
    };
    const both = async () => { await air(false); const off = await read(); await air(true); const on = await read(); return { on, off }; };
    // Where on screen a ray from the eye grazes Earth at height hKm, on the limb toward world direction s
    // (the spheroid's local radius at that latitude: the shell is drawn oblate).
    const rimAt = async (s, hKm) => {
      const e = eye.map((x, i) => x - g.earth[i]), D = Math.hypot(...e), eh = e.map((x) => x / D);
      const sp = norm(add(s, eh, -dot(s, eh)));
      // The grazing point's own latitude sets the local radius: found by a few rounds.
      let rho = R + hKm * 1000, pt = null;
      for (let k = 0; k < 4; k++) {
        const cb = rho / D, sb = Math.sqrt(1 - cb * cb);
        pt = eh.map((x, i) => cb * x + sb * sp[i]);
        rho = R - (R - RP) * pt[2] ** 2 + hKm * 1000;
      }
      return project(g.earth.map((x, i) => x + rho * pt[i]));
    };
    const tiles = async () => (await debug()).layers.bodies.tiles;
    const settled = async () => {
      for (let i = 0; i < 200; i++) {
        await page.evaluate(async () => (await import('./js/universe/mode.js')).universeReadPixels({ x: 0, y: 0, width: 2, height: 2 }));
        const t = await tiles();
        if (t && t.inFlight === 0 && t.frame.fading === 0 && t.frame.patches > 0 && t.frame.own + t.frame.ancestor === t.frame.patches) return t;
        await page.waitForTimeout(100);
      }
      return tiles();
    };

    // 1. The whole Earth by day (the Sun 35 degrees behind the eye), 4 radii away (about 360 px in radius): the tiled globe.
    let dayEye = eyeAt(35);
    await set(dayEye, R * 4);
    await settled();
    let { on, off } = await both();
    await shoot('day-with', on); await shoot('day-without', off);
    const st = (await debug()).layers.bodies.atmosphere;
    console.log(`      atmosphere stats: ${JSON.stringify(st)}`);
    assert(st.rims.some((r) => r.id === 'earth' && r.analytic === 0) && st.luts.includes('earth') && st.steps >= 8 && st.haze, `the rim is marched close up: ${JSON.stringify(st)}`);
    const C = await project(g.earth);
    const centreOn = rgb(on, C.x, C.y), centreOff = rgb(off, C.x, C.y);
    // A point on the day side half way to the limb (toward the Sun), and one near the limb.
    const sunPerp = norm(add(sunDir, dayEye, -dot(sunDir, dayEye)));
    // (frac: the share of the angle from the disc's centre to the visible limb, which the eye at 4 R sees at acos(1 / 4).)
    const toward = async (frac) => { const t = frac * Math.acos(1 / 4); return project(g.earth.map((x, i) => x + R * (Math.cos(t) * dayEye[i] + Math.sin(t) * sunPerp[i]))); };
    const mid = await toward(0.3), near = await toward(0.97);
    const midOn = rgb(on, mid.x, mid.y), midOff = rgb(off, mid.x, mid.y), nearOn = rgb(on, near.x, near.y), nearOff = rgb(off, near.x, near.y);
    console.log(`      day side: centre ${fmt(centreOn)} (without ${fmt(centreOff)}), a third of the way ${fmt(midOn)} (${fmt(midOff)}), near the limb ${fmt(nearOn)} (${fmt(nearOff)})`);
    assert(Math.abs(lumOf(centreOn) - lumOf(centreOff)) < 0.15 * lumOf(centreOff) + 4, `the disc's centre changes little: ${fmt(centreOn)} against ${fmt(centreOff)}`);
    assert(Math.abs(lumOf(midOn) - lumOf(midOff)) < 0.2 * lumOf(midOff) + 4, `the day side away from the limb changes little: ${fmt(midOn)} against ${fmt(midOff)}`);
    const blueShare = (c) => c[2] / Math.max(1, c[0] + c[1] + c[2]);
    const hazeNear = lumOf(nearOn) - lumOf(nearOff), hazeMid = lumOf(midOn) - lumOf(midOff);
    assert(hazeNear > 8 && hazeNear > 3 * Math.abs(hazeMid), `the haze thickens toward the limb: ${hazeNear} near it against ${hazeMid} a third of the way`);
    assert(nearOn[2] > nearOn[0] + 10, `and it is blue: ${fmt(nearOn)}`);
    // The rim beyond the limb, toward the Sun: 10 to 30 km up.
    const rims = [];
    for (const h of [10, 20, 30]) { const p = await rimAt(sunPerp, h); rims.push({ h, p, on: rgb(on, p.x, p.y), off: rgb(off, p.x, p.y) }); }
    console.log(`      rim toward the Sun: ${rims.map((r) => `${r.h} km ${fmt(r.on)} (without ${fmt(r.off)})`).join('; ')}`);
    const rim20 = rims[1];
    assert(lumOf(rim20.on) > lumOf(rim20.off) + 12, `the rim lies outside the solid limb: ${fmt(rim20.on)} against ${fmt(rim20.off)}`);
    assert(blueShare(rim20.on) > blueShare(midOn) + 0.05 && rim20.on[2] > rim20.on[0], `the rim is bluer than the ground: ${fmt(rim20.on)} against ${fmt(midOn)}`);
    const out = await rimAt(sunPerp, 150);
    assert(lumOf(rgb(on, out.x, out.y)) < lumOf(rgb(off, out.x, out.y)) + 3, 'nothing 150 km up: the shell ends with the air');

    // 2. The limb close up, at the closest approach (7,330 km from the focus, a point on the limb): the half-lit
    //    Earth seen side on, the Sun 90 degrees from the eye. The sunward (noon) limb, the terminator limbs, the night limb.
    const halfEye = eyeAt(90);
    const closeAt = async (s, name) => {
      const sp = norm(add(s, halfEye, -dot(s, halfEye)));
      await set(halfEye, 7.4e6, g.earth.map((x, i) => x + R * sp[i]));
      await settled();
      const img = await both();
      if (name) { await shoot(`${name}-with`, img.on); await shoot(`${name}-without`, img.off); }
      const at = [];
      // One pixel each (about 3.7 km at this distance): the rim is a few tens of pixels across.
      for (const h of [2, 6, 10, 14, 18, 24, 30]) { const p = await rimAt(s, h); at.push({ h, on: px1(img.on, p.x, p.y), off: px1(img.off, p.x, p.y) }); }
      return at;
    };
    const noon = await closeAt(sunDir, 'limb-close');
    const nightRim = await closeAt(sunDir.map((x) => -x));
    const term = await closeAt(north);
    const sum = (list, f) => list.reduce((a, r) => a + f(r), 0);
    const L = (list) => sum(list, (r) => lumOf(r.on) - lumOf(r.off)) / list.length;
    // The rim's own colour: what the air adds to the sky behind it, low down (the lowest three heights).
    const redness = (list) => sum(list.slice(0, 3), (r) => r.on[0] - r.off[0]) / Math.max(1, sum(list.slice(0, 3), (r) => r.on[2] - r.off[2]));
    console.log(`      close up: noon rim ${noon.map((r) => `${r.h}:${fmt(r.on)}`).join(' ')}`);
    console.log(`      close up: terminator rim ${term.map((r) => `${r.h}:${fmt(r.on)}`).join(' ')}`);
    console.log(`      close up: night rim ${nightRim.map((r) => `${r.h}:${fmt(r.on)}/${fmt(r.off)}`).join(' ')}`);
    console.log(`      brightness above the sky: noon ${L(noon).toFixed(1)}, terminator ${L(term).toFixed(1)}, night ${L(nightRim).toFixed(1)}; red/blue low down: noon ${redness(noon).toFixed(2)}, terminator ${redness(term).toFixed(2)}`);
    assert(L(noon) > 25, `the sunward rim is bright: ${L(noon)}`);
    assert(L(noon) > L(term) + 5 && L(noon) > L(nightRim) + 20, `brighter toward the Sun: noon ${L(noon)}, terminator ${L(term)}, night ${L(nightRim)}`);
    assert(Math.abs(L(nightRim)) < 3, `the night-side limb is dark: ${L(nightRim)}`);
    assert(redness(term) > redness(noon) + 0.1, `the terminator rim is redder than the noon rim: ${redness(term)} against ${redness(noon)}`);
    assert(noon.every((r) => r.on[2] >= r.on[0] - 2) && noon[4].on[2] > noon[4].on[0] + 10, `the noon rim is blue: ${noon.map((r) => fmt(r.on)).join(' ')}`);

    // 3. A crescent (the Sun 135 degrees from the eye): a picture, and the twilight arc past the terminator.
    await set(eyeAt(135), R * 4);
    await settled();
    ({ on, off } = await both());
    await shoot('crescent-with', on); await shoot('crescent-without', off);

    // 4. A far Earth: about 3 and 20 px in radius, moved across the screen by thirds of a pixel. In linear light (the
    //    display values decoded, where light adds up), the whole dot's light varies no more with the air than without
    //    it (no flicker), the air adds light on and round the disc, and nothing more than a few pixels out (no bloat).
    for (const rPx of [3, 20]) {
      const farEye = eyeAt(70);
      const dist = R / Math.tan(rPx / (H / 2) * Math.tan(20 * Math.PI / 180));
      // The focus moved beside Earth, across the view: Earth moves on the screen.
      const across = norm(add(side, farEye, -dot(side, farEye))), pixelM = dist * Math.tan(20 * Math.PI / 180) / (H / 2);
      const lin = (v) => 1000 * (v / 255) ** 2.2;
      const sumLin = (data, q) => lin(data[q]) + lin(data[q + 1]) + lin(data[q + 2]);
      const centres = [], ons = [], offs = [];
      let wide = 0;
      for (let k = 0; k < 4; k++) {
        await set(farEye, dist, add(g.earth, across, (k / 3 + 0.1) * pixelM));
        const img = await both();
        if (k === 0) { await shoot(`far${rPx}-with`, img.on); await shoot(`far${rPx}-without`, img.off); }
        const c = await project(g.earth);
        centres.push(c.x);
        const r = (await debug()).earth.r;
        let on = 0, off = 0, beyond = 0;
        for (let y = Math.floor(c.y - r - 14); y <= c.y + r + 14; y++) for (let x = Math.floor(c.x - r - 14); x <= c.x + r + 14; x++) {
          const q = (y * img.on.w + x) * 4, dd = Math.hypot(x + 0.5 - c.x, y + 0.5 - c.y);
          if (dd < r + 4) { on += sumLin(img.on.data, q); off += sumLin(img.off.data, q); }
          else if (dd >= r + 5) beyond += Math.abs(sumLin(img.on.data, q) - sumLin(img.off.data, q));
        }
        ons.push(on); offs.push(off);
        wide = Math.max(wide, beyond);
      }
      const st2 = (await debug()).layers.bodies.atmosphere;
      const spread = (list) => { const m = list.reduce((a, b) => a + b, 0) / list.length; return (Math.max(...list) - Math.min(...list)) / m; };
      console.log(`      far Earth ${rPx} px at x ${centres.map((x) => x.toFixed(2)).join(', ')}: its light with the air ${ons.map((t) => t.toFixed(0)).join(', ')} ` +
        `(spread ${spread(ons).toFixed(3)}), without ${offs.map((t) => t.toFixed(0)).join(', ')} (spread ${spread(offs).toFixed(3)}); added beyond 5 px ${wide.toFixed(1)}; ${JSON.stringify(st2.rims)}`);
      assert(Math.abs(Math.abs(centres[3] - centres[0]) - 1) < 0.1, `Earth moved by a pixel in thirds: ${centres}`);
      assert(ons.every((t, i) => t > offs[i]), `a far Earth keeps its air: ${ons} against ${offs}`);
      assert(spread(ons) < spread(offs) + 0.05, `no flicker: the air adds no variation as Earth moves by fractions of a pixel: ${spread(ons)} against ${spread(offs)}`);
      const added = ons.reduce((a, b, i) => a + b - offs[i], 0) / ons.length;
      assert(wide < 0.02 * added + 1, `the rim does not grow beyond a few pixels: ${wide} against ${added}`);
      if (rPx === 3) assert(st2.rims.some((x) => x.id === 'earth' && x.analytic === 1), 'a far rim is the analytic profile');
    }
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally { await air(true).catch(() => {}); await ctx.close(); }
});

// Earth's clouds and their shadows (BODIES-PLAN item 9: bodystream.js selectChannel / resolveExtra, layers/bodies.js
// cloud shell in the blended pass, shaders/bodies.js CLOUD_*), on the Earth tile fixture's clouds channel
// (tests/fixtures/universe-tiles/make_clouds.py: MADE-UP sharp discs of full cover, dated 2025-03-20; a fixture, NOT
// NASA's clouds). Read from the drawing buffer (universeReadPixels). The same views are drawn from a build whose index
// has no clouds (meta.json naming that index; it asks for no cloud tile) and from the fixture as made (clouds asked
// for after colour). At the March equinox, 18:00 UTC: the DAY disc over the Atlantic brightens the dark sea; the
// SHADOW disc over the western Sahara, where the Sun is about 11 degrees up, darkens the ground just beyond its edge
// on the side away from the Sun and not on the Sun's side; the NIGHT disc over Moscow dims its lights. pi / 2 app days
// (and seven swings) after the snapshot the DAY disc has swayed to 2 degrees west of its place (EARTH_CLOUDS.driftMaxDeg: the sway,
// cloudDriftRad); under "Real data only" it is back where the snapshot has it. CLOUDS_SHOTS=<folder> writes the pictures (overview, day, terminator, night; with and
// without clouds; drifted; real data only).
await scenario('universe map: Earth\'s clouds: they stream behind the colour; lit white by day over the sea, their shadows fall away from the Sun near the terminator, city lights dim under them at night; they sway with the app clock, within 2 degrees of the snapshot, and stop under "Real data only"', async () => {
  const DATE = Date.parse('2025-03-20T18:00:00Z'), DAY = 86400000, R = 6378137, RKM = 6371;
  const tilesDir = path.join(ROOT, 'tests/fixtures/universe-tiles');
  const entry = JSON.parse(await readFile(path.join(tilesDir, 'meta-tiles.json'), 'utf8')).tiles[0];
  const fullIndex = await readFile(path.join(tilesDir, 'earth/index.json'));
  const noClouds = JSON.parse(fullIndex.toString('utf8'));
  delete noClouds.channels.clouds;
  const noCloudsBody = Buffer.from(JSON.stringify(noClouds));
  // The fixture's discs (make_clouds.py DISCS): lon, lat, radius in degrees, where the snapshot has them.
  const DISC = { day: [-45, 10, 3], shadow: [-15, 20, 2.5], night: [37.6, 55.8, 5] };
  const MOSCOW = [37.6, 55.8];
  const open = async (clouds) => {
    /** @type {string[]} */ const tileRequests = [];
    const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 1000, height: 1000 }, deviceScaleFactor: 1,
      beforeGoto: async (c) => {
        await routeUniverseFixture(c);
        const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
        meta.tiles = [clouds ? entry : { ...entry, bytes: noCloudsBody.length, sha256: createHash('sha256').update(noCloudsBody).digest('hex') }];
        const metaBody = JSON.stringify(meta);
        await c.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
        c.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/universe/tiles/')) tileRequests.push(p); });
        await c.route((url) => url.pathname.startsWith('/universe/tiles/'), async (route) => {
          const rel = new URL(route.request().url()).pathname.slice('/universe/tiles/'.length);
          const type = rel.endsWith('.json') ? 'application/json' : rel.endsWith('.png') ? 'image/png' : 'image/jpeg';
          try {
            const body = rel === 'earth/index.json' && !clouds ? noCloudsBody : await readFile(path.join(tilesDir, rel));
            await route.fulfill({ body, contentType: type });
          } catch (err) { await route.fulfill({ status: 404, body: 'not found' }).catch(() => {}); }
        });
      } });
    return { ctx, page, tileRequests };
  };
  const shots = process.env.CLOUDS_SHOTS;
  const crc = (buf) => { const x = Buffer.alloc(4); x.writeUInt32BE(zlib.crc32(buf) >>> 0); return x; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
  const shoot = async (name, img) => {
    if (!shots) return;
    await mkdir(shots, { recursive: true });
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const raw = Buffer.alloc((img.w * 4 + 1) * img.h);
    for (let y = 0; y < img.h; y++) img.data.copy(raw, y * (img.w * 4 + 1) + 1, y * img.w * 4, (y + 1) * img.w * 4);
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) raw[y * (img.w * 4 + 1) + 1 + x * 4 + 3] = 255;
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    await (await import('node:fs/promises')).writeFile(path.join(shots, `clouds-${name}-${ENGINE}.png`), png);
  };
  const lum = (img, x, y) => {
    let s = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const q = ((Math.round(y) + j) * img.w + Math.round(x) + i) * 4;
      s += 0.2126 * img.data[q] + 0.7152 * img.data[q + 1] + 0.0722 * img.data[q + 2];
    }
    return s / 9;
  };
  const rad = Math.PI / 180, Q = 6356752.3 / 6378136.6;
  const dirBody = (lon, lat) => [Math.cos(lat * rad) * Math.cos(lon * rad), Math.cos(lat * rad) * Math.sin(lon * rad), Math.sin(lat * rad)];
  const norm = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  // Drive one page; the views and places are worked out at the app time `t` (Earth's frame, the Sun, the drift).
  const drive = async (page, withClouds) => {
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    const debug = () => page.evaluate(async () => (await import('./js/universe/mode.js')).universeDebug());
    const tiles = async () => (await debug()).layers.bodies.tiles;
    const ready = (x) => x.bodies.earth === 'ready' && x.frame.patches > 0 && x.frame.own === x.frame.patches && x.frame.fading === 0 && x.inFlight === 0 &&
      (!withClouds || (x.frame.clouds > 0 && x.frame.cloudsOwn === x.frame.clouds));
    const until = async (what) => {
      let t;
      for (let i = 0; i < 200; i++) { t = await tiles(); if (ready(t)) { await page.waitForTimeout(600); return tiles(); } await page.waitForTimeout(125); }
      throw new Error(`${what}: ${JSON.stringify(t)}`);
    };
    const read = async () => {
      const r = await page.evaluate(async () => (await import('./js/universe/mode.js')).universeReadPixels(null));
      return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
    };
    const project = (p) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), p);
    let k = 0;
    /** At app time t, the eye over (lon, lat), Earth `px` in radius; returns the place helpers for that moment. */
    const view = async (t, lon, lat, px) => {
      const g = await page.evaluate(async (tt) => {
        (await import('./js/clock.js')).setAppTime(new Date(tt));
        const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(tt));
        return { earth: ss.positionsM.earth, sun: ss.positionsM.sun, rot: ss.rotations.earth };
      }, t);
      const toW = (v) => [0, 1, 2].map((i) => g.rot[i] * v[0] + g.rot[3 + i] * v[1] + g.rot[6 + i] * v[2]);
      const toB = (v) => [0, 1, 2].map((i) => g.rot[3 * i] * v[0] + g.rot[3 * i + 1] * v[1] + g.rot[3 * i + 2] * v[2]);
      const e = toW(dirBody(lon, lat));
      const set = async (dist) => {
        await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v),
          { focus: g.earth, logD: Math.log10(dist), yaw: Math.atan2(e[1], e[0]), pitch: Math.asin(e[2]) });
        await page.waitForTimeout(300);
      };
      if (!k) { await set(20 * R); k = (await debug()).earth.r * 20 * R; }
      await set(k / px);
      const sunB = toB(norm(g.sun.map((s, i) => s - g.earth[i])));
      const at = async (n) => project(toW([n[0], n[1], n[2] * Q]).map((x, i) => g.earth[i] + R * x));
      return { sunB, at };
    };
    return { debug, tiles, until, read, view };
  };
  // The drift the app applies at time t to the fixture's snapshot (its date read as the app reads it).
  const driftDeg = async (page, t, realOnly = false) => page.evaluate(async ([tt, ro]) => {
    const L = await import('./js/universe/layers/bodies.js');
    return L.cloudDriftRad(tt, L.snapshotTimeMs('2025-03-20'), ro) * 180 / Math.PI;
  }, [t, realOnly]);
  // Great-circle step from n toward unit tangent u by `ang` radians.
  const step = (n, u, ang) => norm(n.map((x, i) => x * Math.cos(ang) + u[i] * Math.sin(ang)));
  const VIEWS = async (d, page, tag) => {
    const out = {};
    // The sway's west extreme: pi / 2 days after the snapshot's 12:00 UTC (2 sin(3 x days) degrees).
    // (pi / 2 + 7 x 2 pi / 3 days: 2025-04-05 17:34 UTC, the DAY disc by day as at the scenario's time.)
    const t3 = Date.UTC(2025, 2, 20, 12) + (Math.PI / 2 + 14 * Math.PI / 3) * DAY;
    const drift0 = await driftDeg(page, DATE), drift3 = await driftDeg(page, t3);
    // Overview: Earth 420 px in radius over 0 E, 20 N: the day side west, the night east, the terminator across Africa.
    let v = await d.view(DATE, 0, 20, 420);
    await d.until(`${tag}: overview`);
    out.overview = { img: await d.read(), day: await v.at(dirBody(DISC.day[0] + drift0, DISC.day[1])), moscow: await v.at(dirBody(...MOSCOW)) };
    await shoot(`overview-${tag}`, out.overview.img);
    // Close up (Earth 3000 px in radius, about 2 km a pixel): the DAY disc; the SHADOW disc; Moscow at night.
    v = await d.view(DATE, DISC.day[0] + drift0, DISC.day[1], 3000);
    await d.until(`${tag}: day close up`);
    out.day = { img: await d.read(), centre: await v.at(dirBody(DISC.day[0] + drift0, DISC.day[1])) };
    await shoot(`day-${tag}`, out.day.img);
    const sc = dirBody(DISC.shadow[0] + drift0, DISC.shadow[1]);
    v = await d.view(DATE, DISC.shadow[0] + drift0, DISC.shadow[1], 3000);
    await d.until(`${tag}: terminator close up`);
    const mu0 = dot(sc, v.sunB), toSun = norm(v.sunB.map((s, i) => s - mu0 * sc[i]));
    // 25 km beyond the disc's edge, on the side away from the Sun and on the Sun's side (and a few points along the edge).
    const beyond = DISC.shadow[2] * rad + 25 / RKM;
    const side = norm([sc[1] * toSun[2] - sc[2] * toSun[1], sc[2] * toSun[0] - sc[0] * toSun[2], sc[0] * toSun[1] - sc[1] * toSun[0]]);
    out.term = { img: await d.read(), mu0, anti: [], sun: [], centre: await v.at(sc) };
    for (const tilt of [-0.25, 0, 0.25]) {
      const u = norm(toSun.map((x, i) => x * Math.cos(tilt) + side[i] * Math.sin(tilt)));
      out.term.anti.push(await v.at(step(sc, u.map((x) => -x), beyond)));
      out.term.sun.push(await v.at(step(sc, u, beyond)));
    }
    await shoot(`terminator-${tag}`, out.term.img);
    v = await d.view(DATE, ...MOSCOW, 3000);
    await d.until(`${tag}: night close up`);
    out.night = { img: await d.read(), moscow: await v.at(dirBody(...MOSCOW)) };
    await shoot(`night-${tag}`, out.night.img);
    // At the sway's west extreme: the overview again, the DAY disc where the drift has taken it; probes 4 degrees west
    // and east of the snapshot's place (1 degree inside the swayed disc's west edge; 3 degrees beyond its east edge).
    v = await d.view(t3, 0, 20, 420);
    await d.until(`${tag}: swayed west`);
    out.later = { img: await d.read(), moved: await v.at(dirBody(DISC.day[0] + drift3, DISC.day[1])),
      west: await v.at(dirBody(DISC.day[0] - 4, DISC.day[1])), was: await v.at(dirBody(DISC.day[0] + 4, DISC.day[1])),
      snapshot: await v.at(dirBody(DISC.day[0], DISC.day[1])) };
    await shoot(`later-${tag}`, out.later.img);
    return { ...out, drift0, drift3 };
  };
  // 1. Without clouds in the index: no cloud tile asked for; Earth as before.
  let without;
  {
    const { ctx, page, tileRequests } = await open(false);
    try {
      const d = await drive(page, false);
      without = await VIEWS(d, page, 'without');
      const t = await d.tiles();
      assert(t.frame.clouds === 0, `no clouds drawn: ${JSON.stringify(t.frame)}`);
      assert(!tileRequests.some((p) => /\/clouds\//.test(p)), 'an index without clouds: no cloud tile asked for');
      assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
    } finally { await ctx.close(); }
  }
  // 2. With clouds.
  const { ctx, page, tileRequests } = await open(true);
  try {
    const d = await drive(page, true);
    const w = await VIEWS(d, page, 'with');
    const t = await d.tiles();
    console.log(`      ${JSON.stringify(t.frame)}; clouds resident ${t.extras?.clouds}; drift at the scenario's time ${w.drift0.toFixed(2)} degrees, at the west extreme ${w.drift3.toFixed(2)}`);
    assert(Math.abs(w.drift0 - 2 * Math.sin(0.75)) < 0.01 && Math.abs(w.drift3 + 2) < 0.01, 'the drift: a sway of 2 degrees, east first, from the snapshot\'s date (12:00 UTC)');
    const firstC = tileRequests.findIndex((p) => /\/clouds\//.test(p));
    assert(firstC > 0 && tileRequests.slice(0, firstC).some((p) => /\/color\//.test(p)), 'colour is asked for before clouds');
    assert(!tileRequests.some((p) => /\/clouds\/[2-9]\//.test(p)), 'no clouds level the index does not hold');
    // Day: a cloud over the dark sea is bright, and white (no tint with the Sun high).
    const P = w.day.centre, a = lum(w.day.img, P.x, P.y), b = lum(without.day.img, P.x, P.y);
    const q = (Math.round(P.y) * w.day.img.w + Math.round(P.x)) * 4, px = [...w.day.img.data.subarray(q, q + 3)];
    console.log(`      day: cloud over the Atlantic ${a.toFixed(1)} (clear ${b.toFixed(1)}), rgb ${px}`);
    assert(a > b + 60, `the cloud brightens the sea by day: ${a} against ${b}`);
    assert(Math.max(...px) - Math.min(...px) < 0.12 * Math.max(...px), `white by day: ${px}`);
    const o = lum(w.overview.img, w.overview.day.x, w.overview.day.y), ob = lum(without.overview.img, w.overview.day.x, w.overview.day.y);
    assert(o > ob + 40, `overview: the DAY disc shows: ${o} against ${ob}`);
    // Near the terminator: the shadow falls beyond the edge away from the Sun, not on the Sun's side.
    const ratio = (img, imgNo, list) => list.reduce((s, p) => s + lum(img, p.x, p.y) / Math.max(1, lum(imgNo, p.x, p.y)), 0) / list.length;
    const rAnti = ratio(w.term.img, without.term.img, w.term.anti), rSun = ratio(w.term.img, without.term.img, w.term.sun);
    const elev = Math.asin(w.term.mu0) / rad;
    console.log(`      terminator: Sun ${elev.toFixed(1)} degrees up at the SHADOW disc (shadow ${(8 / Math.sin(elev * rad)).toFixed(0)} km away); ` +
      `25 km beyond its edge, with/without clouds: away from the Sun ${rAnti.toFixed(2)}, on the Sun's side ${rSun.toFixed(2)}`);
    assert(elev > 6 && elev < 16, `the Sun is low at the SHADOW disc: ${elev}`);
    assert(rAnti < 0.8 && rAnti < rSun - 0.15, `the shadow darkens the ground beside the cloud, away from the Sun: ${rAnti} against ${rSun}`);
    assert(rSun > 0.9, `no shadow on the Sun's side: ${rSun}`);
    const tc = w.term.centre, tq = (Math.round(tc.y) * w.term.img.w + Math.round(tc.x)) * 4, tpx = [...w.term.img.data.subarray(tq, tq + 3)];
    console.log(`      terminator: the cloud's colour with the Sun low ${tpx}`);
    assert(tpx[0] > tpx[2], `warmer light on the cloud as the Sun sets for it: ${tpx}`);
    // Night: the lights of Moscow dim under the cloud (the earthx channel lights them without clouds).
    const M = w.night.moscow, ma = lum(w.night.img, M.x, M.y), mb = lum(without.night.img, M.x, M.y);
    console.log(`      night: Moscow under cloud ${ma.toFixed(1)}, clear ${mb.toFixed(1)}`);
    assert(mb > 30 && ma < 0.5 * mb, `city lights dim under cloud at night: ${ma} against ${mb}`);
    // Drift: at the west extreme the DAY disc is 2 degrees west of its place: cloud 4 degrees west of it, clear 4 east.
    const L = w.later, mv = lum(L.img, L.moved.x, L.moved.y), mvb = lum(without.later.img, L.moved.x, L.moved.y);
    const wa = lum(L.img, L.was.x, L.was.y), wab = lum(without.later.img, L.was.x, L.was.y);
    const we = lum(L.img, L.west.x, L.west.y), web = lum(without.later.img, L.west.x, L.west.y);
    console.log(`      swayed west: at the drifted place ${mv.toFixed(1)} (clear ${mvb.toFixed(1)}); 4 degrees west ${we.toFixed(1)} (clear ${web.toFixed(1)}); 4 degrees east ${wa.toFixed(1)} (clear ${wab.toFixed(1)})`);
    assert(mv > mvb + 40 && we > web + 40 && Math.abs(wa - wab) < 4, `the pattern sways with the app clock: ${mv}/${mvb}, ${we}/${web}, ${wa}/${wab}`);
    // Real data only: no drift: the disc where the snapshot has it, the drifted place clear.
    await page.evaluate(async () => (await import('./js/universe/mode.js')).universeSetRealOnly(true));
    await page.waitForTimeout(500);
    await d.until('Real data only');
    const real = await d.read();
    await shoot('realonly', real);
    const rs = lum(real, L.snapshot.x, L.snapshot.y), rsb = lum(without.later.img, L.snapshot.x, L.snapshot.y), rm = lum(real, L.west.x, L.west.y);
    console.log(`      Real data only: at the snapshot's place ${rs.toFixed(1)} (clear ${rsb.toFixed(1)}); 4 degrees west ${rm.toFixed(1)} (clear ${web.toFixed(1)}); drift ${(await d.tiles()).frame.cloudDriftDeg}`);
    assert((await d.tiles()).frame.cloudDriftDeg === 0, 'Real data only: no drift');
    assert(rs > rsb + 40 && Math.abs(rm - web) < 4, `Real data only: the snapshot at its real place: ${rs}/${rsb}, ${rm}/${web}`);
    assert(tileRequests.every((p) => /^\/universe\/tiles\/earth\//.test(p)), 'only Earth\'s tiles');
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally {
    await ctx.close();
  }
});

// The living Sun (BODIES-PLAN item 14; js/universe/sun.js, shaders/sun.js). Read from the drawing buffer
// (universeReadPixels), each view drawn with the Sun as it is and as the previous build drew it (sun.js setSunEnabled
// false: the flat tint, no corona). The photosphere's limb follows the stated law (grey Eddington atmosphere seen
// through the Eddington-Barbier relation: sun.js limbRgb); the simulated granulation shows close up only, changes with
// the app clock, never between two draws of one moment, and is gone under "Real data only"; the corona falls with
// height, stops at CORONA.outerR, keeps its radial law under "Real data only" without the simulated streamers, and is
// lit at the closest approach; a far Sun's light is the previous build's. A generated fixture full-disc picture (a
// MADE-UP limb-darkened grey disc with one dark spot, dated 1 December 2026; NOT an SDO picture) is listed in meta.json
// as `sun_disc`: nothing asks for it at first open, it loads once the Sun is approached and its spot is drawn where the
// Sun's rotation has carried it. SUN_SHOTS=<folder> writes the pictures.
await scenario('universe map: the living Sun: a limb darkened by the stated law, simulated granulation close up only (gone under "Real data only"), a corona falling with height to 4 radii, a far Sun as bright as before, and a real disc picture drawn where it is when given', async () => {
  const S = await import('../../js/universe/sun.js');
  const DATE = '2026-12-05T12:00:00Z', R = S.SUN_RADIUS_KM * 1000, W = 1000, H = 1000, HALF = Math.tan(20 * Math.PI / 180);
  // The fixture disc picture: 128 px, the disc's centre in the middle, radius 0.45 of the width, grey by the stated law's
  // luminance (so the quiet Sun's relative brightness is 1), one dark spot north-east of centre.
  const PIC = 128, DISC = { cx: 0.5, cy: 0.5, r: 0.45 }, SPOT = { u: 0.36, v: 0.4, r: 0.05 };
  const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const law = (mu) => luma(S.limbRgb(mu)) / luma(S.limbRgb(1));
  const crc = (buf) => { const x = Buffer.alloc(4); x.writeUInt32BE(zlib.crc32(buf) >>> 0); return x; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
  const pngOf = (w, h, rgba) => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const raw = Buffer.alloc((w * 4 + 1) * h);
    for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  };
  const pic = Buffer.alloc(PIC * PIC * 4);
  for (let y = 0; y < PIC; y++) for (let x = 0; x < PIC; x++) {
    const u = (x + 0.5) / PIC, v = (y + 0.5) / PIC, dx = (u - DISC.cx) / DISC.r, dy = (v - DISC.cy) / DISC.r, rr = dx * dx + dy * dy;
    let g = rr < 1 ? 255 * law(Math.sqrt(1 - rr)) ** (1 / 2.2) : 0;
    if (Math.hypot(u - SPOT.u, v - SPOT.v) < SPOT.r) g *= 0.3;
    pic.fill(Math.round(g), (y * PIC + x) * 4, (y * PIC + x) * 4 + 3);
    pic[(y * PIC + x) * 4 + 3] = 255;
  }
  const picBody = pngOf(PIC, PIC, pic);
  const picPath = 'u-20261205-sunfixture/sun_disc_128.png';
  /** @type {string[]} */ const discRequests = [];
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: W, height: H }, deviceScaleFactor: 1,
    beforeGoto: async (c) => {
      await routeUniverseFixture(c);
      const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
      meta.files.push({ id: 'sun_disc_128', path: picPath, format: 'image', layer: 'sun_disc', tier: null, fraction: null, count: null, unit: null,
        origin: 'heliocentre', simulated: false, bytes: picBody.length, sha256: createHash('sha256').update(picBody).digest('hex'),
        license: 'Public domain', credit_ids: ['sun_fixture'], width: PIC, height: PIC, media_type: 'image/png',
        date: '2026-12-01T00:00:00Z', disc: DISC });
      meta.credits.sun_fixture = { short: 'Sun fixture', text: 'A made-up test picture, not SDO data.', url: 'https://example.org/', license: 'Public domain' };
      const metaBody = JSON.stringify(meta);
      await c.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
      c.on('request', (r) => { if (new URL(r.url()).pathname.endsWith('/sun_disc_128.png')) discRequests.push(r.url()); });
      await c.route((url) => url.pathname.endsWith('/sun_disc_128.png'), (route) => route.fulfill({ body: picBody, contentType: 'image/png' }));
    } });
  const shots = process.env.SUN_SHOTS;
  const shoot = async (name, img) => {
    if (!shots) return;
    await mkdir(shots, { recursive: true });
    await (await import('node:fs/promises')).writeFile(path.join(shots, `sun-${name}-${ENGINE}.png`), pngOf(img.w, img.h, img.data));
  };
  const norm = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const add = (a, b, k = 1) => a.map((x, i) => x + k * b[i]);
  const lumAt = (img, x, y, half = 1) => {
    let s = 0, n = 0;
    for (let j = -half; j <= half; j++) for (let i = -half; i <= half; i++) {
      const q = ((Math.round(y) + j) * img.w + Math.round(x) + i) * 4;
      s += luma([img.data[q], img.data[q + 1], img.data[q + 2]]); n++;
    }
    return s / n;
  };
  const rgbAt = (img, x, y) => {
    const s = [0, 0, 0];
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const q = ((Math.round(y) + j) * img.w + Math.round(x) + i) * 4; for (let c = 0; c < 3; c++) s[c] += img.data[q + c] / 9; }
    return s;
  };
  const fmt = (c) => c.map((x) => x.toFixed(0)).join(',');
  const enable = (on) => page.evaluate(async (o) => (await import('./js/universe/sun.js')).setSunEnabled(o), on);
  const realOnly = (on) => page.evaluate(async (o) => (await import('./js/universe/mode.js')).universeSetRealOnly(o), on);
  const sunStats = async () => (await page.evaluate(async () => (await import('./js/universe/mode.js')).universeDebug())).layers.bodies.sun;
  const read = async () => {
    const r = await page.evaluate(async () => (await import('./js/universe/mode.js')).universeReadPixels(null));
    return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
  };
  const both = async () => { await enable(false); const off = await read(); await enable(true); const on = await read(); return { on, off }; };
  try {
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    const setTime = (t) => page.evaluate(async (x) => (await import('./js/clock.js')).setAppTime(new Date(x)), t);
    await setTime(DATE);
    await page.waitForTimeout(1500);
    assert(discRequests.length === 0, `first open asks for no disc picture: ${discRequests}`);
    const g = await page.evaluate(async (t) => {
      const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(t));
      return { sun: ss.positionsM.sun, rot: ss.rotations.sun };
    }, DATE);
    const toEarth = norm(g.sun.map((x) => -x));
    let eye = null;
    const set = async (dir, dist, focus = g.sun) => {
      await setTime(DATE);
      await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v), { focus, logD: Math.log10(dist), yaw: Math.atan2(dir[1], dir[0]), pitch: Math.asin(dir[2]) });
      eye = add(focus, dir, dist);
      await page.waitForTimeout(200);
    };
    const project = (p) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), p);
    const distFor = (px) => R / (px / (H / 2) * HALF);

    // 1. The whole Sun, about 380 px in radius, seen from Earth's side: the limb by the stated law (granulation off: its
    //    cells are under a pixel). The disc picture is asked for now (the Sun is approached) and loads.
    await set(toEarth, distFor(380));
    for (let i = 0; i < 100 && !(await sunStats())?.disc; i++) await page.waitForTimeout(100);
    let st = await sunStats();
    console.log(`      whole Sun: ${JSON.stringify(st)}; disc picture requests ${discRequests.length}`);
    assert(discRequests.length === 1 && st.disc && st.discDate === '2026-12-01T00:00:00.000Z', `the disc picture loads once the Sun is approached: ${discRequests.length} ${JSON.stringify(st)}`);
    assert(st.limb === 1 && st.granulation === 0 && st.corona === 1, `the whole Sun: the computed disc, no granulation at this size, the corona on: ${JSON.stringify(st)}`);
    let { on, off } = await both();
    await shoot('whole', on); await shoot('whole-previous', off);
    const C = await project(g.sun);
    const Dn = distFor(380) / R;
    // The angle from the sub-eye point at which the limb angle is mu (eye Dn radii from the centre).
    const alphaFor = (mu) => { let lo = 0, hi = Math.acos(1 / Dn); for (let k = 0; k < 60; k++) { const a = (lo + hi) / 2, m = (Dn * Math.cos(a) - 1) / Math.sqrt(1 + Dn * Dn - 2 * Dn * Math.cos(a)); if (m > mu) lo = a; else hi = a; } return (lo + hi) / 2; };
    const sides = [[0, 0, 1], [0, 0, -1], cross(toEarth, [0, 0, 1]), cross([0, 0, 1], toEarth)].map((v) => norm(add(v, toEarth, -dot(v, toEarth))));
    const rows = [];
    for (const mu of [1, 0.8, 0.6, 0.4, 0.25]) {
      const a = alphaFor(mu);
      const got = [];
      for (const s of sides) { const p = await project(g.sun.map((x, i) => x + R * (Math.cos(a) * toEarth[i] + Math.sin(a) * s[i]))); got.push(rgbAt(on, p.x, p.y)); }
      got.sort((x, y) => luma(x) - luma(y));
      const med = got[1].map((x, i) => (x + got[2][i]) / 2);
      const want = S.limbRgb(mu).map((x) => 255 * S.toDisplay(x));
      rows.push({ mu, med, want });
    }
    console.log(`      limb (measured / the law): ${rows.map((r) => `mu ${r.mu}: ${fmt(r.med)} / ${fmt(r.want)}`).join('; ')}`);
    for (const r of rows) for (let c = 0; c < 3; c++) assert(Math.abs(r.med[c] - r.want[c]) <= 3 + 0.02 * r.want[c], `mu ${r.mu}: channel ${c} ${r.med[c].toFixed(1)} against the law's ${r.want[c].toFixed(1)}`);
    const centreL = luma(rows[0].med), limbL = luma(rows[4].med);
    assert(limbL < 0.8 * centreL && rows[4].med[2] / rows[4].med[0] < rows[0].med[2] / rows[0].med[0] - 0.05, `the limb is darker and redder than the centre: ${fmt(rows[4].med)} against ${fmt(rows[0].med)}`);
    assert(Math.abs(luma(rgbAt(off, C.x, C.y)) - luma([255, 0.93 * 255, 0.8 * 255])) < 3, 'the previous build drew the flat tint');

    // 2. The disc picture's spot: where its point of the Sun is now (the picture's date + the Sun's rotation since).
    const spot = await page.evaluate(async ([t, sp, pic]) => {
      const sun = await import('./js/universe/sun.js');
      const disc = sun.parseSunDisc({ layer: 'sun_disc', date: '2026-12-01T00:00:00Z', disc: pic.disc, width: pic.w, height: pic.h }, {});
      const p = sun.discToBody(sp.u, sp.v, disc);
      const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(t));
      const m = ss.rotations.sun;
      return [0, 1, 2].map((i) => m[i] * p[0] + m[3 + i] * p[1] + m[6 + i] * p[2]);
    }, [DATE, SPOT, { disc: DISC, w: PIC, h: PIC }]);
    const spotDir = norm(spot);
    await set(spotDir, distFor(380));
    ({ on, off } = await both());
    await shoot('disc-picture', on);
    const sc = await project(g.sun.map((x, i) => x + R * spotDir[i]));
    const beside = await project(g.sun.map((x, i) => x + R * norm(add(spotDir, sides[0], 0.25))[i]));
    const spotL = lumAt(on, sc.x, sc.y, 2), besideL = lumAt(on, beside.x, beside.y, 2);
    console.log(`      the picture's spot: ${spotL.toFixed(1)} at its place (${sc.x.toFixed(0)}, ${sc.y.toFixed(0)}), ${besideL.toFixed(1)} beside it; previous build ${lumAt(off, sc.x, sc.y, 2).toFixed(1)}`);
    assert(spotL < 0.55 * besideL, `the picture's dark spot is drawn where the Sun's rotation has carried it: ${spotL} against ${besideL}`);

    // 3. Granulation: at the closest approach (1.15 radii) the disc's centre shows cells; the same moment drawn twice is
    //    the same; four app minutes later it has changed; under "Real data only" it is gone. High-pass contrast: each
    //    pixel against the mean of the 9 x 9 round it, over the middle 300 x 300.
    const highPass = (img) => {
      const L = new Float64Array(img.w * img.h);
      for (let q = 0; q < L.length; q++) L[q] = luma([img.data[4 * q], img.data[4 * q + 1], img.data[4 * q + 2]]);
      const out = [];
      let mean = 0;
      for (let y = 350; y < 650; y += 2) for (let x = 350; x < 650; x += 2) {
        let s = 0;
        for (let j = -4; j <= 4; j++) for (let i = -4; i <= 4; i++) s += L[(y + j) * img.w + x + i];
        out.push(L[y * img.w + x] - s / 81); mean += L[y * img.w + x];
      }
      mean /= out.length;
      return { v: out, rms: Math.sqrt(out.reduce((a, b) => a + b * b, 0) / out.length) / mean };
    };
    const corr = (a, b) => { let ab = 0, aa = 0, bb = 0; for (let i = 0; i < a.length; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; } return ab / Math.sqrt(aa * bb); };
    await set(toEarth, 1.15 * R);
    st = await sunStats();
    const close1 = await read(), close2 = await read();
    await shoot('granulation', close1);
    const h1 = highPass(close1), h2 = highPass(close2);
    await page.evaluate(async (t) => (await import('./js/clock.js')).setAppTime(new Date(Date.parse(t) + 4 * 60000)), DATE);
    const later = highPass(await read());
    await realOnly(true);
    await setTime(DATE);
    const realClose = await read();
    const stReal = await sunStats();
    await shoot('granulation-realonly', realClose);
    const hReal = highPass(realClose);
    await realOnly(false);
    await set(toEarth, distFor(380));
    const farGran = highPass(await read());
    console.log(`      granulation: close ${JSON.stringify(st)} contrast ${h1.rms.toFixed(4)} (again ${h2.rms.toFixed(4)}, correlation ${corr(h1.v, h2.v).toFixed(3)}; 4 app minutes later ${corr(h1.v, later.v).toFixed(3)}); ` +
      `Real data only ${hReal.rms.toFixed(4)} (${stReal.granulation}); the whole Sun ${farGran.rms.toFixed(4)}`);
    assert(st.granulation === 1 && st.octaves >= 1 && h1.rms > 0.02, `granulation close up: ${h1.rms} ${JSON.stringify(st)}`);
    assert(corr(h1.v, h2.v) > 0.99, `one moment drawn twice is the same (no shimmer): ${corr(h1.v, h2.v)}`);
    assert(corr(h1.v, later.v) < 0.8, `the cells change with the app clock: ${corr(h1.v, later.v)}`);
    assert(stReal.granulation === 0 && hReal.rms < 0.006, `"Real data only": no granulation: ${hReal.rms}`);
    assert(farGran.rms < 0.006, `none on the whole Sun: ${farGran.rms}`);

    // 4. The corona, the Sun 90 px in radius: added light (against the previous build) by height, the mean of 48 angles.
    await set(toEarth, distFor(90));
    const corona = async () => {
      const { on: a, off: b } = await both();
      const c = await project(g.sun), Dc = distFor(90) / R;
      const ring = (bb) => {
        const rpx = Math.tan(Math.asin(bb / Dc)) / HALF * (H / 2), vals = [];
        for (let k = 0; k < 48; k++) { const t = 2 * Math.PI * k / 48; vals.push(lumAt(a, c.x + rpx * Math.cos(t), c.y + rpx * Math.sin(t), 0) - lumAt(b, c.x + rpx * Math.cos(t), c.y + rpx * Math.sin(t), 0)); }
        const m = vals.reduce((x, y) => x + y, 0) / vals.length;
        return { b: bb, mean: m, spread: Math.sqrt(vals.reduce((x, y) => x + (y - m) ** 2, 0) / vals.length) };
      };
      return { img: a, rings: [1.06, 1.15, 1.3, 1.6, 2, 2.6, 3.3, 3.8, 4.3, 5].map(ring) };
    };
    const co = await corona();
    await shoot('corona', co.img);
    await realOnly(true);
    const coReal = await corona();
    await shoot('corona-realonly', coReal.img);
    await realOnly(false);
    const show = (list) => list.map((r) => `${r.b}: ${r.mean.toFixed(1)}±${r.spread.toFixed(1)}`).join(' ');
    console.log(`      corona added light by height: ${show(co.rings)}`);
    console.log(`      Real data only: ${show(coReal.rings)}`);
    for (const list of [co.rings, coReal.rings]) {
      const inner = list.filter((r) => r.b < 4);
      assert(inner[0].mean > 40, `the corona is bright at the limb: ${inner[0].mean}`);
      for (let i = 1; i < inner.length; i++) assert(inner[i].mean < inner[i - 1].mean + 0.5, `it falls with height: ${show(inner)}`);
      assert(list.filter((r) => r.b > 4).every((r) => Math.abs(r.mean) < 0.5 && r.spread < 0.5), `nothing beyond ${S.CORONA.outerR} radii: ${show(list)}`);
    }
    const at2 = co.rings.find((r) => r.b === 2), at2r = coReal.rings.find((r) => r.b === 2);
    assert(at2.spread > at2r.spread + 2, `the simulated streamers shape it, and not under "Real data only": spread ${at2.spread} against ${at2r.spread}`);

    // 5. The limb at the closest approach, side on: the corona over the sky beyond the limb, brighter nearer it; nothing undefined.
    const side = sides[2];
    await set(norm(add(toEarth, side, 0)), 0.6 * R, g.sun.map((x, i) => x + R * side[i]));
    ({ on, off } = await both());
    await shoot('limb-close', on);
    const lc = await project(g.sun.map((x, i) => x + R * side[i]));
    const outward = await project(g.sun.map((x, i) => x + 1.3 * R * side[i]));
    const step = [outward.x - lc.x, outward.y - lc.y], sl = Math.hypot(...step), u2 = step.map((x) => x / sl);
    const prof = [];
    for (const k of [6, 40, 120, 300]) { const x = lc.x + u2[0] * k, y = lc.y + u2[1] * k; if (x > 2 && y > 2 && x < W - 3 && y < H - 3) prof.push({ k, add: lumAt(on, x, y) - lumAt(off, x, y) }); }
    console.log(`      the limb close up: added light outward from the limb ${prof.map((p) => `${p.k} px ${p.add.toFixed(1)}`).join(', ')}; ${JSON.stringify(await sunStats())}`);
    assert(prof.length >= 2 && prof[0].add > 20 && prof.every((p, i) => i === 0 || p.add < prof[i - 1].add + 1), `close up, the corona beyond the limb falls outward: ${JSON.stringify(prof)}`);

    // 6. A far Sun: about 1.5, 4 and 8 px in radius, moved across the screen by thirds of a pixel. In linear light its
    //    whole light is the previous build's within 3% (never brighter), and varies no more as it moves (no flicker).
    for (const rPx of [1.5, 4, 8]) {
      const dist = distFor(rPx), pixelM = dist * HALF / (H / 2);
      const across = norm(add(sides[2], toEarth, -dot(sides[2], toEarth)));
      const lin = (v) => 1000 * (v / 255) ** 2.2;
      const ons = [], offs = [];
      for (let k = 0; k < 4; k++) {
        await set(toEarth, dist, add(g.sun, across, (k / 3 + 0.1) * pixelM));
        const img = await both();
        if (k === 0) { await shoot(`far${rPx}`, img.on); await shoot(`far${rPx}-previous`, img.off); }
        const c = await project(g.sun);
        const box = Math.ceil(5 * rPx + 16);
        let a = 0, b = 0;
        for (let y = Math.floor(c.y - box); y <= c.y + box; y++) for (let x = Math.floor(c.x - box); x <= c.x + box; x++) {
          const q = (y * W + x) * 4;
          for (let ch = 0; ch < 3; ch++) { a += lin(img.on.data[q + ch]); b += lin(img.off.data[q + ch]); }
        }
        ons.push(a); offs.push(b);
      }
      const spread = (list) => { const m = list.reduce((x, y) => x + y, 0) / list.length; return (Math.max(...list) - Math.min(...list)) / m; };
      const ratio = ons.reduce((x, y) => x + y, 0) / offs.reduce((x, y) => x + y, 0);
      console.log(`      far Sun ${rPx} px: its light against the previous build ${ratio.toFixed(4)}; spread ${spread(ons).toFixed(3)} (previous ${spread(offs).toFixed(3)}); ${JSON.stringify(await sunStats())}`);
      if (rPx < 6) assert(ratio <= 1.03 && ratio >= 0.9, `a far Sun's light is the previous build's: ${ratio}`);
      else assert(ratio <= 1.03, `a far Sun is never brighter: ${ratio}`);
      assert(spread(ons) < spread(offs) + 0.02, `no flicker: ${spread(ons)} against ${spread(offs)}`);
    }
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally {
    await enable(true).catch(() => {});
    await ctx.close();
  }
});

// Planets from their tiles (BODIES-PLAN items 11, 12: bodystream.js TILED_BODIES, layers/bodies.js, shaders/bodies.js),
// on the fixtures tests/fixtures/universe-tiles/make_planets.py (MADE-UP pictures cut by the real builder, NOT maps):
// Jupiter as the Cassini map comes (west longitude, planetographic latitude) with coloured discs placed by
// planetocentric latitude, and Pluto with everything south of 30 S black (unimaged). Read from the drawing buffer
// (universeReadPixels). First open asks for no tile. Jupiter: each disc's centre is where universeProject puts its
// planetocentric point on the spheroid (within 2.5 px), not where the old placement (the direction scaled by (1, 1, c/a))
// would (up to 2 degrees off); the prime meridian and the pole follow the IAU frame (bodies.js) the projection uses.
// Pluto (at a date when its south is lit): the unimaged south a neutral grey, not black, with no black line at its edge,
// the same under "Real data only". Far away each globe is one flat colour close to the tiled globe's own.
// PLANET_TILES_SHOTS=<folder> writes the pictures.
await scenario('universe map: planets from their tiles: Jupiter\'s marks land on its spheroid where universeProject puts them; Pluto\'s unimaged south is a soft neutral grey (also under Real data only); no tile at first open; the far globe keeps the map\'s colour', async () => {
  const tilesDir = path.join(ROOT, 'tests/fixtures/universe-tiles');
  /** @type {string[]} */ const tileRequests = [];
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
  try {
    await ctx.route('**/map-lab.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="css/style.css"><body style="margin:0;background:#000"><div id="toast-container"></div>' }));
    await routeUniverseFixture(ctx);
    const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
    meta.tiles = JSON.parse(await readFile(path.join(tilesDir, 'meta-tiles-planets.json'), 'utf8')).tiles;
    const metaBody = JSON.stringify(meta);
    await ctx.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
    ctx.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/universe/tiles/')) tileRequests.push(p); });
    await ctx.route((url) => url.pathname.startsWith('/universe/tiles/'), async (route) => {
      const rel = new URL(route.request().url()).pathname.slice('/universe/tiles/'.length);
      try {
        await route.fulfill({ body: await readFile(path.join(tilesDir, rel)), contentType: rel.endsWith('.json') ? 'application/json' : 'image/jpeg' });
      } catch (err) { await route.fulfill({ status: 404, body: 'not found' }).catch(() => {}); }
    });
    const page = await ctx.newPage();
    lastPage = page;
    page.__errors = [];
    page.on('pageerror', (e) => page.__errors.push(e.message));
    await page.goto(`${baseURL}/map-lab.html`);
    await page.evaluate(async () => { window.__map = await import('./js/universe/mode.js'); await window.__map.setUniverseMap(true); });
    const debug = () => page.evaluate(() => window.__map.universeDebug());
    for (let i = 0; i < 80 && !(await debug()).data?.totalBytes; i++) await page.waitForTimeout(125);
    await page.waitForTimeout(1000);
    assert(tileRequests.length === 0, `first open asks for no tile: ${tileRequests.join(', ')}`);
    const tiles = async () => (await debug()).layers.bodies.tiles;
    const until = async (what, ok) => {
      let t;
      for (let i = 0; i < 200; i++) { t = await tiles(); if (ok(t)) return t; await page.waitForTimeout(125); }
      throw new Error(`${what}: ${JSON.stringify(t)}`);
    };
    const settled = (id) => (x) => x.bodies[id] === 'ready' && x.frame.patches > 0 && x.frame.own === x.frame.patches && x.frame.fading === 0 && x.inFlight === 0;
    const read = async () => {
      const r = await page.evaluate(() => window.__map.universeReadPixels(null));
      return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
    };
    const px = (img, x, y) => { const q = (Math.round(y) * img.w + Math.round(x)) * 4; return [img.data[q], img.data[q + 1], img.data[q + 2]]; };
    const shots = process.env.PLANET_TILES_SHOTS;
    const shoot = async (name, img) => {
      if (!shots) return;
      const raw = Buffer.alloc((img.w * 3 + 1) * img.h);
      for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) for (let k = 0; k < 3; k++) raw[y * (img.w * 3 + 1) + 1 + 3 * x + k] = img.data[4 * (y * img.w + x) + k];
      const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
      const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 2;
      await mkdir(shots, { recursive: true });
      const { writeFile } = await import('node:fs/promises');
      await writeFile(path.join(shots, `planet-${name}-${ENGINE}.png`), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
    };
    const dirBody = (lon, lat) => { const a = lon * Math.PI / 180, b = lat * Math.PI / 180; return [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)]; };
    // A time when the Sun stands at least minElev degrees above a body-frame direction (the scene's own frame and Sun).
    const litAt = (id, d, minElev, startMs, stepMs, n) => page.evaluate(async ({ id, d, minElev, startMs, stepMs, n }) => {
      const { solarSystemAt } = await import('./js/universe/solarsystem.js');
      for (let k = 0; k < n; k++) {
        const date = new Date(startMs + k * stepMs), ss = solarSystemAt(date), m = ss.rotations[id], at = ss.positionsM[id], sun = ss.positionsM.sun;
        const w = [0, 1, 2].map((i) => m[i] * d[0] + m[3 + i] * d[1] + m[6 + i] * d[2]);
        const s = [0, 1, 2].map((i) => sun[i] - at[i]), nn = Math.hypot(...s);
        const elev = Math.asin((w[0] * s[0] + w[1] * s[1] + w[2] * s[2]) / nn) * 180 / Math.PI;
        if (elev > minElev) return { date: date.toISOString(), elev, at, rot: Array.from(m) };
      }
      return null;
    }, { id, d, minElev, startMs, stepMs, n });
    const toW = (rot, v) => [0, 1, 2].map((i) => rot[i] * v[0] + rot[3 + i] * v[1] + rot[6 + i] * v[2]);
    const project = (p) => page.evaluate((q) => window.__map.universeProject(q), p);
    const look = async (found, eyeDir, dist) => {
      await page.evaluate(async (t) => (await import('./js/clock.js')).setAppTime(new Date(t)), found.date);
      await page.evaluate((v) => window.__map.universeSetView(v), { focus: found.at, logD: Math.log10(dist), yaw: Math.atan2(eyeDir[1], eyeDir[0]), pitch: Math.asin(eyeDir[2]) });
      await page.waitForTimeout(300);
    };

    // 1. Jupiter: each mark where its planetocentric point meets the spheroid.
    const A = 71492e3, Q = 66854 / 71492;
    const MARKS = { red: { lon: -60, lat: -20, is: ([r, g, b]) => r > 90 && r > 2 * g && r > 2 * b },
      green: { lon: 30, lat: 45, is: ([r, g, b]) => g > 80 && g > 1.6 * r && g > 1.6 * b },
      blue: { lon: 0, lat: 0, is: ([r, g, b]) => b > 80 && b > 1.6 * r && b > 1.3 * g },
      white: { lon: 120, lat: -60, is: ([r, g, b]) => r > 50 && b > 0.93 * r && g > 0.93 * r } };
    const T0 = Date.UTC(2025, 2, 20);
    for (const [name, mk] of Object.entries(MARKS)) {
      const d = dirBody(mk.lon, mk.lat);
      const found = await litAt('jupiter', d, Math.min(50, 80 - Math.abs(mk.lat)), T0, 10 * 60e3, 6 * 24 * 3);
      assert(found, `a time with the Sun high over the ${name} mark`);
      const dW = toW(found.rot, d);
      await look(found, dW, 2.4 * A);
      await until(`Jupiter's tiles for the ${name} mark`, settled('jupiter'));
      const img = await read();
      if (name === 'green') await shoot('jupiter-close', img);
      const k = 1 / Math.hypot(d[0], d[1], d[2] / Q);
      const P = await project(toW(found.rot, d.map((v) => v * k * A)).map((x, i) => found.at[i] + x));
      const O = await project(toW(found.rot, [d[0] * A, d[1] * A, d[2] * Q * A]).map((x, i) => found.at[i] + x));
      let sx = 0, sy = 0, n = 0;
      for (let y = Math.round(P.y - 90); y <= P.y + 90; y++) for (let x = Math.round(P.x - 90); x <= P.x + 90; x++) {
        if (x < 0 || y < 0 || x >= img.w || y >= img.h) continue;
        if (mk.is(px(img, x, y))) { sx += x; sy += y; n++; }
      }
      assert(n > 200, `the ${name} mark is drawn near where it should be: ${n} px`);
      const cx = sx / n, cy = sy / n, off = Math.hypot(cx - P.x, cy - P.y), old = Math.hypot(O.x - P.x, O.y - P.y);
      console.log(`      Jupiter ${name} mark (${mk.lon} E, ${mk.lat} planetocentric): ${n} px, centre ${off.toFixed(2)} px from universeProject's point; the old placement ${old.toFixed(1)} px away`);
      assert(off < 2.5, `the ${name} mark sits on its planetocentric point: ${off.toFixed(2)} px off`);
      if (Math.abs(mk.lat) >= 45) assert(old > 3 * off + 4, `the old placement would be visibly off: ${old.toFixed(1)} px`);
    }
    // Whole Jupiter, flattened: its outline's polar half-axis is c / a of the equatorial one (projected).
    {
      // Over longitude 180 on the equator (no mark there), at a time the Sun is near overhead there: the whole disc lit.
      const found = await litAt('jupiter', [-1, 0, 0], 80, T0, 5 * 60e3, 12 * 24 * 3);
      assert(found, 'a time with the Sun over 180 E');
      const pole = toW(found.rot, [0, 0, 1]), eye = toW(found.rot, [-1, 0, 0]);
      await look(found, eye, 3 * A);
      await until('whole Jupiter', settled('jupiter'));
      const img = await read();
      await shoot('jupiter-whole', img);
      const c = await project(found.at);
      // Walk out from the centre along the projected pole and along the equator until the sky.
      const proj = async (v) => project(v.map((x, i) => found.at[i] + x * A));
      const up = await proj(pole), side = await proj(toW(found.rot, [0, 1, 0]));
      const edge = async (to) => {
        const ux = to.x - c.x, uy = to.y - c.y, ul = Math.hypot(ux, uy);
        // The sky: its colour at the corner (the scene's dark blue), within a few levels.
        const sky = px(img, 4, 4);
        for (let s = 0; s < 2 * ul; s += 0.25) { const p = px(img, c.x + ux / ul * s, c.y + uy / ul * s); if (p.every((v, i) => Math.abs(v - sky[i]) <= 4)) return s; }
        return NaN;
      };
      const rPole = await edge(up), rEq = await edge(side);
      console.log(`      whole Jupiter: polar half-axis ${rPole.toFixed(1)} px, equatorial ${rEq.toFixed(1)} px, ratio ${(rPole / rEq).toFixed(4)} (c / a ${Q.toFixed(4)})`);
      assert(Math.abs(rPole / rEq - Q) < 0.015, `the globe is flattened as Jupiter: ${(rPole / rEq).toFixed(4)}`);
      // Far away: one flat colour, close to the tiled globe's own at the same lighting.
      const disc = (im, cx, cy, h) => { const s = [0, 0, 0]; let n = 0; for (let y = cy - h; y <= cy + h; y++) for (let x = cx - h; x <= cx + h; x++) { const p = px(im, x, y); s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; n++; } return s.map((v) => v / n); };
      const near = disc(img, Math.round(c.x), Math.round(c.y), 40);
      await look(found, eye, 400 * A);
      const lum = (v) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
      // WebKit on the CI machine has read this before the far globe's frame was drawn (the sky's colour, twice):
      // read again, for up to 5 s, until the globe is there; a globe that never comes still fails below.
      let fimg = await read(), fc = await project(found.at), far = disc(fimg, Math.round(fc.x), Math.round(fc.y), 1);
      for (let tries = 0; tries < 25 && lum(far) < 0.3 * lum(near); tries++) {
        await page.waitForTimeout(200);
        fimg = await read(); fc = await project(found.at); far = disc(fimg, Math.round(fc.x), Math.round(fc.y), 1);
      }
      await shoot('jupiter-far', fimg);
      assert(lum(far) >= 0.3 * lum(near), `the far globe is drawn at its projected place: read ${far.map((v) => v.toFixed(0))} there`);
      console.log(`      Jupiter tiled centre ${near.map((v) => v.toFixed(0))}, far globe ${far.map((v) => v.toFixed(0))}`);
      assert(far.every((v, i) => Math.abs(v / lum(far) - near[i] / lum(near)) < 0.08), 'the far globe has the tiled map\'s colour');
      assert(Math.abs(lum(far) / lum(near) - 1) < 0.15, 'and its brightness');
    }

    // 2. Pluto, at a date when its south is lit (about its 1988 equinox): the unimaged south a soft neutral grey.
    const RP = 1188.3e3;
    const dHole = dirBody(0, -35);
    const pf = await litAt('pluto', dHole, 40, Date.UTC(1988, 0, 1), 3 * 3600e3, 8 * 60);
    assert(pf, 'a time with Pluto\'s south lit');
    const pW = toW(pf.rot, dHole);
    await look(pf, pW, 2.4 * RP);
    await until('Pluto\'s tiles', settled('pluto'));
    let img = await read();
    await shoot('pluto-close', img);
    const at = async (lon, lat) => { const p = await project(toW(pf.rot, dirBody(lon, lat)).map((x, i) => pf.at[i] + x * RP)); return p; };
    const lumOf = (p) => 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
    const holeP = await at(0, -55), landP = await at(10, -10);
    const hole = px(img, holeP.x, holeP.y), land = px(img, landP.x, landP.y);
    // Along the meridian across the edge (30 S): no black line.
    const profile = [];
    for (let lat = -20; lat >= -45; lat -= 0.5) { const p = await at(5, lat); profile.push(lumOf(px(img, p.x, p.y))); }
    const t = await tiles();
    console.log(`      Pluto: unimaged south ${hole}, imaged ground ${land}; across the edge ${profile.map((v) => v.toFixed(0)).join(' ')}; patches with holes ${t.frame.holes}`);
    assert(t.frame.holes > 0, 'the tiles with holes are drawn as such');
    assert(Math.max(...hole) - Math.min(...hole) <= 10, `the unimaged area is neutral grey: ${hole}`);
    assert(lumOf(hole) > 12, `not black: ${hole}`);
    assert(lumOf(land) > lumOf(hole) * 1.5, 'the imaged ground is brighter than the grey');
    const floor = Math.min(...profile.slice(-10));
    assert(Math.min(...profile) >= 0.95 * floor,`no black line at the edge: ${Math.min(...profile).toFixed(0)} against ${floor.toFixed(0)}`);
    // "Real data only": the same (absence of data, not simulated data).
    await page.evaluate(() => window.__map.universeSetRealOnly(true));
    await page.waitForTimeout(300);
    img = await read();
    const hole2 = px(img, holeP.x, holeP.y);
    assert(hole2.every((v, i) => Math.abs(v - hole[i]) <= 2), `Real data only keeps the grey: ${hole2} against ${hole}`);
    await page.evaluate(() => window.__map.universeSetRealOnly(false));
    await look(pf, pW, 60 * RP);
    await shoot('pluto-far', await read());
    // Only the two bodies meta.json names were asked for, each index once; inside the desktop budget with both resident.
    const s = await tiles();
    assert(tileRequests.every((p) => /^\/universe\/tiles\/(jupiter|pluto)\//.test(p)), 'only the named bodies\' tiles');
    for (const id of ['jupiter', 'pluto']) assert(tileRequests.filter((p) => p === `/universe/tiles/${id}/index.json`).length === 1, `${id}'s index once`);
    assert(s.bytes <= 160 * 2 ** 20 && s.resident <= s.capacity, `inside the budget: ${s.bytes}`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally { await ctx.close(); }
});

// The Milky Way, second pass (js/universe/galaxymodel.js GLOW, layers/galaxyglow.js, shaders/galaxymodel.js): the
// illustrative disc drawn as a slab (seen edge-on it is a thin disc with a dust lane), and the hand-over from the
// measured stars to it continuous. On the published build in the repository (universe/). Read from the drawing buffer
// (universeReadPixels). The seam: along the Galactocentric radius through the Sun, at five distances through the
// measured stars' fade (10^20.15 to 10^20.9 m), the drawn light against the glow alone (galaxyglow.js glowProbe: the
// measured stars at no light and the glow whole), in 3-bin means of 200 pc bins. MILKYWAY2_PICS=<folder> writes pictures
// (1200 x 800) of the four views and the hand-over, with and without "Real data only", tagged MILKYWAY2_TAG.
await scenario('universe map: the Milky Way, second pass: a seamless hand-over from the measured stars, an artist-like disc (warm bar, blue outer arms, pink knots, dust lanes, thin edge-on), flagged and gone with real data only', async () => {
  const pics = process.env.MILKYWAY2_PICS, tag = process.env.MILKYWAY2_TAG || 'after';
  const phone = ENGINE === 'chromium' ? DEVICES.phone : { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 };
  const devices = [...(pics ? [['desktop', { viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 }]] : []), ['phone', phone]];
  const writePng = async (file, img) => {
    const rgba = Buffer.from(img.data, 'base64'), raw = Buffer.alloc((img.w * 3 + 1) * img.h);
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) for (let k = 0; k < 3; k++) raw[y * (img.w * 3 + 1) + 1 + 3 * x + k] = rgba[4 * (y * img.w + x) + k];
    const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 2;
    await mkdir(path.dirname(file), { recursive: true });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
  };
  for (const [device, opts] of devices) {
    const ctx = await browser.newContext({ serviceWorkers: 'block', ...opts });
    await ctx.route('**/map-lab.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="css/style.css"><body style="margin:0;background:#000"><div id="toast-container"></div>' }));
    await routeUniverseFixtureAt('universe')(ctx);
    // Playwright emulates a phone (a coarse pointer) on Chromium only: elsewhere the phone's viewport says so to tiers.js
    // detectTier, so that the map draws at the phone tier there too.
    if (device === 'phone' && ENGINE !== 'chromium') {
      await ctx.addInitScript(() => {
        const own = window.matchMedia.bind(window);
        window.matchMedia = (q) => (q === '(pointer: coarse)' ? { ...own(q), matches: true, media: q } : own(q));
      });
    }
    const page = await ctx.newPage();
    lastPage = page;
    page.__errors = [];
    page.on('pageerror', (e) => page.__errors.push(e.message));
    try {
      await page.goto(`${baseURL}/map-lab.html`);
      // Helpers in the page: views, the probe, boxes of the drawn image at Galactocentric places.
      await page.evaluate(async () => {
        const m = await import('./js/universe/mode.js'), G = await import('./js/universe/galaxymodel.js');
        const glow = await import('./js/universe/layers/galaxyglow.js');
        const { SCALE_RUNGS } = await import('./js/universe/scale.js');
        const { PC_M } = await import('./js/universe/units.js');
        await m.setUniverseMap(true);
        const X = G.GALACTOCENTRIC.x, Y = G.GALACTOCENTRIC.y, Z = G.GALACTOCENTRIC.z;
        const dirOf = (g) => { const v = [0, 1, 2].map((k) => g[0] * X[k] + g[1] * Y[k] + g[2] * Z[k]), n = Math.hypot(...v); return { yaw: Math.atan2(v[1], v[0]), pitch: Math.asin(v[2] / n) }; };
        const rung = SCALE_RUNGS.find((x) => x.id === 'milky-way'), centre = G.GALACTOCENTRIC.centrePc.map((v) => v * PC_M);
        const side = (el) => { const e = el * Math.PI / 180, a = 20 * Math.PI / 180; return dirOf([-Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)]); };
        const views = {
          face: { focus: centre, logD: 20.95, ...dirOf([0, 0, 1]) },
          tilt45: { focus: centre, logD: 20.95, ...side(45) },
          edge: { focus: centre, logD: 20.9, ...side(0) },
          handover: { focus: [0, 0, 0], logD: 20.53, yaw: rung.yaw, pitch: rung.pitch },
          rung: { focus: [0, 0, 0], logD: rung.logD, yaw: rung.yaw, pitch: rung.pitch }
        };
        let img = null, px = '';
        const read = () => { img = m.universeReadPixels(null); px = atob(img.data); return img; };
        // The mean colour of a box of half-size `half` CSS px about a Galactocentric place (pc), or null off screen.
        const boxAt = (p, half) => {
          if (!p) return null;
          const scale = img.w / innerWidth;
          if (p.x < half || p.y < half || p.x > innerWidth - half || p.y > innerHeight - half) return null;
          const c = [0, 0, 0]; let k = 0;
          for (let j = Math.round((p.y - half) * scale); j < Math.round((p.y + half) * scale); j++) {
            for (let i = Math.round((p.x - half) * scale); i < Math.round((p.x + half) * scale); i++, k++) for (let ch = 0; ch < 3; ch++) c[ch] += px.charCodeAt(4 * (j * img.w + i) + ch);
          }
          return c.map((v) => v / k);
        };
        const at = (g) => m.universeProject(G.galactocentricToIcrs(g).map((v) => v * PC_M));
        const box = (g, half) => boxAt(at(g), half);
        const mean = (list) => {
          const v = list.filter(Boolean), c = [0, 0, 0];
          for (const b of v) for (let k = 0; k < 3; k++) c[k] += b[k] / Math.max(1, v.length);
          const s = c[0] + c[1] + c[2];
          return { light: s, red: s ? c[0] / s : 0, green: s ? c[1] / s : 0, blue: s ? c[2] / s : 0, n: v.length };
        };
        const set = (v) => m.universeSetView(v);
        const sun = G.icrsToGalactocentric([0, 0, 0]);
        window.__mw2 = { m, G, glow, views, read, box, boxAt, at, mean, set, sun, pixels: () => ({ px, img }) };
      });
      const settle = async () => {
        let d;
        for (let i = 0; i < 360; i++) {
          d = await page.evaluate(() => window.__mw2.m.universeDebug());
          if (['milkyway_stars', 'milkyway_sim'].every((l) => d.data?.layers?.[l]?.state === 'ready') && !d.data.waiting && !d.workers) break;
          await page.waitForTimeout(250);
        }
        return d;
      };
      // The pictures first (wanted even when a check below fails).
      for (const name of ['face', 'tilt45', 'edge', 'handover', 'rung']) {
        await page.evaluate((n) => window.__mw2.set(window.__mw2.views[n]), name);
        await settle();
        for (const realOnly of [false, true]) {
          await page.evaluate((on) => window.__mw2.m.universeSetRealOnly(on), realOnly);
          const img = await page.evaluate(() => window.__mw2.read());
          if (pics) await writePng(path.join(pics, `milkyway2-${tag}-${name}${realOnly ? '-realonly' : ''}-${device}-${ENGINE}.png`), img);
        }
        await page.evaluate(() => window.__mw2.m.universeSetRealOnly(false));
      }
      // Every check is made and printed before the first failure is reported.
      const failed = [];
      const check = (ok, what) => { if (!ok) { failed.push(what); console.log(`      NOT MET: ${what}`); } };
      // 1. The seam. Along the Galactocentric radius through the Sun (5.2 to 11.2 kpc, 200 pc bins of three 4 CSS px boxes,
      // 3-bin means), at five distances through the measured stars' fade, the drawn light against the glow alone (the probe:
      // measured stars at no light, the glow whole): their ratio and colour shares. And over the measured stars' patch
      // (boxes of 8 CSS px within 3 kpc of the Sun) the same ratio, for streaks.
      const SEAM_LOGD = [20.15, 20.35, 20.53, 20.7, 20.9];
      const RATIO_TOL = 0.25, COLOUR_TOL = 0.05, STEP_TOL = 0.15, PATCH_TOL = 0.5;
      const profile = (logD) => page.evaluate(async (logD) => {
        const w = window.__mw2;
        w.set({ ...w.views.rung, logD });
        const radii = []; for (let r = 5200; r <= 11200; r += 200) radii.push(r);
        const phi = Math.atan2(w.sun[1], w.sun[0]);
        const patchAt = []; for (let x = -3000; x <= 3000; x += 250) for (let y = -3000; y <= 3000; y += 250) if (Math.hypot(x, y) <= 3000) patchAt.push([w.sun[0] + x, w.sun[1] + y, 0]);
        const along = () => {
          w.read();
          return { line: radii.map((r) => w.mean([-3, 0, 3].map((dp) => w.box([r * Math.cos(phi + dp * 200 / r / 3), r * Math.sin(phi + dp * 200 / r / 3), 0], 2)))),
            patch: patchAt.map((g) => w.mean([w.box(g, 4)])) };
        };
        const drawn = along();
        Object.assign(w.glow.glowProbe, { measured: 0, takeover: 0 });
        const ref = along();
        Object.assign(w.glow.glowProbe, { measured: 1, takeover: 1 });
        return { radii, drawn, ref };
      }, logD);
      const smooth = (list) => list.map((_, i) => {
        const s = list.slice(Math.max(0, i - 1), i + 2).filter((b) => b.n > 0);
        if (!s.length || list[i].n === 0) return null;
        const light = s.reduce((a, b) => a + b.light, 0) / s.length;
        return { light, red: s.reduce((a, b) => a + b.red * b.light, 0) / (light * s.length), blue: s.reduce((a, b) => a + b.blue * b.light, 0) / (light * s.length) };
      });
      for (const logD of SEAM_LOGD) {
        const p = await profile(logD);
        const d = smooth(p.drawn.line), r = smooth(p.ref.line);
        let worst = 0, worstCol = 0, step = 0, n = 0, prev = null;
        for (let i = 0; i < d.length; i++) {
          if (!d[i] || !r[i]) { prev = null; continue; }
          const ratio = Math.log(d[i].light / Math.max(1e-6, r[i].light));
          worst = Math.max(worst, Math.abs(ratio));
          worstCol = Math.max(worstCol, Math.abs(d[i].red - r[i].red), Math.abs(d[i].blue - r[i].blue));
          if (prev != null) step = Math.max(step, Math.abs(ratio - prev));
          prev = ratio; n++;
        }
        const patch = p.drawn.patch.map((b, i) => (b.n && p.ref.patch[i].n && p.ref.patch[i].light > 30 ? b.light / p.ref.patch[i].light : null)).filter((x) => x != null).sort((a, b) => a - b);
        const p95 = patch[Math.floor(0.95 * (patch.length - 1))] ?? 1, pMax = patch[patch.length - 1] ?? 1;
        console.log(`      ${device} seam at 10^${logD} m: drawn against the glow alone along the Sun's radius at most ${worst.toFixed(3)} (ln, ${n} bins), ` +
          `step ${step.toFixed(3)}, colour share ${worstCol.toFixed(3)}; over the measured stars' patch ${patch.length} boxes, 95th percentile ${p95.toFixed(2)} times, most ${pMax.toFixed(2)}`);
        check(n >= 12, `${device} 10^${logD}: the Sun's radius is on screen: ${n} bins`);
        check(worst < Math.log(1 + RATIO_TOL), `${device} 10^${logD}: no brightness step where the measured stars meet the glow: ${worst.toFixed(3)} (ln) against ${RATIO_TOL}`);
        check(step < STEP_TOL, `${device} 10^${logD}: no jump between neighbouring 200 pc bins: ${step.toFixed(3)}`);
        check(worstCol < COLOUR_TOL, `${device} 10^${logD}: no colour step: ${worstCol.toFixed(3)}`);
        check(patch.length > 100 && p95 < 1 + PATCH_TOL, `${device} 10^${logD}: no streak of measured stars over the glow: 95th percentile ${p95.toFixed(2)}`);
      }
      // 2. The look, face-on: a warm bar, blue outer arms, pink knots on the arms, dark dust lanes on their inner edges.
      const look = async (probe = {}) => page.evaluate(async (probe) => {
        const w = window.__mw2, G = w.G, S = G.SPIRAL;
        Object.assign(w.glow.glowProbe, probe);
        w.set(w.views.face);
        w.read();
        const along = (u) => [u * S.barHalfLengthPc * Math.cos(G.BAR_PHI), u * S.barHalfLengthPc * Math.sin(G.BAR_PHI), 0];
        const bar = w.mean([0.7, 0.85, -0.7, -0.85].map((u) => w.box(along(u), 2)));
        const outer = w.mean(G.spiralSamples([12500, 13000, 13500, 14000]).arm.map((g) => w.box(g, 2)));
        const pitch = S.pitchDeg * Math.PI / 180;
        const across = (r, sPc, k) => { const a = G.BAR_PHI + k * Math.PI + Math.log(r / S.armStartPc) / Math.tan(pitch) + sPc / (r * Math.sin(pitch)); return [r * Math.cos(a), r * Math.sin(a), 0]; };
        const radii = [5000, 5500, 6000, 6500, 7000, 7500, 8000, 9000, 10000, 11000];
        const ridge = w.mean(radii.flatMap((r) => [0, 1].map((k) => w.box(across(r, -150, k), 1.5))));
        const lane = w.mean(radii.flatMap((r) => [0, 1].map((k) => w.box(across(r, G.GLOW.dustOffsetPc, k), 1.5))));
        // Pink pixels (red well above green, blue above green, bright enough) within 14 kpc of the centre.
        const { px, img } = w.pixels();
        const c = w.at([0, 0, 0]), e = w.at([14000, 0, 0]), rad = Math.hypot(e.x - c.x, e.y - c.y), scale = img.w / innerWidth;
        let pink = 0;
        for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
          if (Math.hypot(x / scale - c.x, y / scale - c.y) > rad) continue;
          const k = 4 * (y * img.w + x), R = px.charCodeAt(k), Gr = px.charCodeAt(k + 1), B = px.charCodeAt(k + 2);
          if (R > 1.3 * Gr && B > 1.05 * Gr && R + Gr + B > 150) pink++;
        }
        Object.assign(w.glow.glowProbe, { governorScale: null });
        const L = w.m.universeDebug().layers;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const legend = [...document.querySelectorAll('#cosmos-legend p')].filter((p) => !p.hidden).map((p) => p.textContent).join(' | ');
        return { bar, outer, ridge, lane, pink, glow: L.milkyway_glow.drawn, sim: L.milkyway_sim.drawn, real: L.milkyway_stars.drawn, legend };
      }, probe);
      const face = await look();
      const f2 = (x) => x.toFixed(2);
      console.log(`      ${device} face-on: bar red ${f2(face.bar.red)} blue ${f2(face.bar.blue)} (light ${face.bar.light.toFixed(0)}); outer arms red ${f2(face.outer.red)} blue ${f2(face.outer.blue)}; ` +
        `ridge ${face.ridge.light.toFixed(0)}, dust lane ${face.lane.light.toFixed(0)}; ${face.pink} pink pixels`);
      check(face.bar.n >= 4 && face.bar.red > face.bar.blue + 0.06, `${device}: the bar is warm: ${JSON.stringify(face.bar)}`);
      check(face.outer.n >= 4 && face.outer.blue > face.outer.red + 0.03, `${device}: the outer arms are blue: ${JSON.stringify(face.outer)}`);
      check(face.lane.light < 0.75 * face.ridge.light, `${device}: dark dust lanes on the arms' inner edges: ${face.lane.light} against ${face.ridge.light}`);
      check(face.pink >= 30, `${device}: pink star-forming knots: ${face.pink} pixels`);
      check(face.glow === 1 && face.sim > 0 && face.real > 0, `${device}: glow, simulated and measured stars draw: ${JSON.stringify(face)}`);
      check(/Nobody has seen the Milky Way from outside: its disc is painted as a model in the shape the measurements suggest/.test(face.legend), `${device}: the legend says what the picture is: ${face.legend}`);
      // The governor drops the knots first.
      const lean = await look({ governorScale: 2 });
      console.log(`      ${device} governor scale 2: ${lean.pink} pink pixels`);
      check(lean.pink < 0.2 * face.pink, `${device}: the governor drops the knots: ${lean.pink} against ${face.pink}`);
      // 3. Edge-on: a thin disc with a dark dust lane along its middle. Across the disc 5 kpc from the centre, both sides.
      const edge = await page.evaluate(async () => {
        const w = window.__mw2, G = w.G, X = G.GALACTOCENTRIC;
        w.set(w.views.edge);
        w.read();
        // The disc's line on screen runs along the in-plane direction square to the view.
        const v = w.views.edge, dir = [Math.cos(v.pitch) * Math.cos(v.yaw), Math.cos(v.pitch) * Math.sin(v.yaw), Math.sin(v.pitch)];
        const dx = X.x[0] * dir[0] + X.x[1] * dir[1] + X.x[2] * dir[2], dy = X.y[0] * dir[0] + X.y[1] * dir[1] + X.y[2] * dir[2];
        const n = Math.hypot(dx, dy), side = [-dy / n, dx / n];
        const at = (s, z) => w.mean([w.box([s * side[0], s * side[1], z], 1)]).light;
        const zs = []; for (let z = -1500; z <= 1500; z += 50) zs.push(z);
        const prof = zs.map((z) => (at(5000, z) + at(-5000, z)) / 2);
        const mid = prof[zs.indexOf(0)], peak = Math.max(...prof), far = (prof[0] + prof[prof.length - 1]) / 2;
        return { zs, prof, mid, peak, far, centre: at(0, 600) };
      });
      console.log(`      ${device} edge-on, 5 kpc out: middle ${edge.mid.toFixed(0)}, brightest ${edge.peak.toFixed(0)}, 1.5 kpc off the plane ${edge.far.toFixed(0)}; bulge 600 pc up ${edge.centre.toFixed(0)}`);
      check(edge.peak > 60 && edge.mid < 0.7 * edge.peak, `${device}: edge-on a dust lane along the middle: ${edge.mid} against ${edge.peak}`);
      check(edge.far < 0.35 * edge.peak, `${device}: edge-on the disc is thin: ${edge.far} at 1.5 kpc against ${edge.peak}`);
      // 4. Real data only: no glow, no simulated star, no line about either; the edge-on band and the bar go dark.
      await page.evaluate(() => window.__mw2.m.universeSetRealOnly(true));
      const real = await look();
      const realEdge = await page.evaluate(async () => {
        const w = window.__mw2;
        w.set(w.views.edge);
        w.read();
        return w.mean([w.box([0, 0, 600], 2), w.box([0, 0, -600], 2)]).light;
      });
      console.log(`      ${device} real data only: bar ${real.bar.light.toFixed(0)}, ${real.pink} pink pixels, edge-on bulge ${realEdge.toFixed(0)}`);
      check(real.glow === 0 && real.sim === 0 && real.real > 0, `${device}: real data only draws the measured stars alone: ${JSON.stringify(real)}`);
      check(real.bar.light < 0.3 * face.bar.light && real.pink < 0.05 * face.pink && realEdge < 0.3 * edge.centre, `${device}: real data only removes the painted disc`);
      check(!/simulated|illustrative|painted|Nobody has seen/.test(real.legend), `${device}: no simulated line: ${real.legend}`);
      await page.evaluate(() => window.__mw2.m.universeSetRealOnly(false));
      // 5. Exposure stable: the frame's mean light as the view pulls back from the Sun's neighbourhood past the rung.
      const sweep = await page.evaluate(async () => {
        const w = window.__mw2, out = [];
        for (let logD = 20.0; logD <= 21.2001; logD += 0.05) {
          w.set({ ...w.views.rung, logD });
          const img = w.read(), px = w.pixels().px;
          let s = 0;
          for (let i = 0; i < px.length; i += 16) s += px.charCodeAt(i) + px.charCodeAt(i + 1) + px.charCodeAt(i + 2);
          out.push(s / (img.w * img.h / 4));
        }
        return out;
      });
      const jumps = sweep.slice(1).map((v, i) => v / sweep[i]);
      console.log(`      ${device} mean light 10^20.0 to 10^21.2 m: ${sweep.map((x) => x.toFixed(0)).join(' ')}; largest change between steps ${Math.max(...jumps.map((j) => Math.abs(Math.log(j)))).toFixed(3)} (ln)`);
      check(jumps.every((j) => j > 0.85 && j < 1.18), `${device}: the exposure changes smoothly with distance: ${jumps.map((j) => j.toFixed(2)).join(' ')}`);
      // 6. Cost at this device's tier: a frame drawn and read back (2 x 2 px; readPixels waits for the GPU), median of 7.
      const cost = await page.evaluate(async () => {
        const w = window.__mw2;
        const time = () => { const t = []; for (let i = 0; i < 8; i++) { const t0 = performance.now(); w.m.universeReadPixels({ x: 0, y: 0, width: 2, height: 2 }); t.push(performance.now() - t0); } t.shift(); t.sort((a, b) => a - b); return t[3]; };
        const out = { tier: w.m.universeDebug().tier };
        for (const name of ['rung', 'face', 'edge']) {
          w.set(w.views[name]);
          out[name] = time();
          Object.assign(w.glow.glowProbe, { governorScale: 2 });
          out[`${name}Lean`] = time();
          Object.assign(w.glow.glowProbe, { governorScale: null });
          w.m.universeSetRealOnly(true);
          out[`${name}Real`] = time();
          w.m.universeSetRealOnly(false);
        }
        return out;
      });
      console.log(`      ${device} (tier ${cost.tier}) frame ms, glow on / governor-lean / real data only: ` +
        ['rung', 'face', 'edge'].map((k) => `${k} ${cost[k].toFixed(1)} / ${cost[`${k}Lean`].toFixed(1)} / ${cost[`${k}Real`].toFixed(1)}`).join('; '));
      // Bounded at the phone tier (the brief's budget; a desktop's pictures are 1200 x 800 at full resolution): headless engines
      // draw in software, so these are a CPU rasteriser's times, not a phone GPU's; v148's glow measured 711 / 565 / 436 ms here.
      if (device === 'phone') for (const k of ['rung', 'face', 'edge']) check(cost[k] < 6 * cost[`${k}Real`] + 40, `${device} ${k}: the glow's cost is bounded: ${cost[k]} ms against ${cost[`${k}Real`]} ms without it`);
      assert(failed.length === 0, failed.join('\n      '));
      assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
    } finally { await ctx.close(); }
  }
});

// BODIES-PLAN item 13: Saturn's shadows both ways at two seasons, Uranus's rings, limb haze, Earth unchanged.
// Saturn (layers/rings.js shadowLight + globePenumbra, shaders/bodies.js ringShadow + ringPenumbraU) at a solstice-like
// date (2017-05-24, the Sun 26.7 degrees above the rings) and an equinox-like one (2009-05-01, about 1.5 degrees): the
// globe's shadow cuts the rings on the anti-Sun side out to the radius the spheroid's geometry gives, and the rings'
// shadow falls on the globe where the ray toward the Sun crosses them, darker under the B ring than under the Cassini
// Division. Uranus's nine rings (URANUS_RINGS) drawn in its equator plane, dark and neutral, and a far Uranus's ring
// light steady as it moves by thirds of a pixel. The limb haze (atmosphere.js, ATMOSPHERES): a rim beyond the limb on
// Mars, Venus and the giants; none on Mercury and the Moon. Earth: its pixels the same as the code at
// PREVIOUS_BUILD_REF (default HEAD: in a worktree with changes, the build before them; in a clean checkout trivially
// the same), the js/ files served from git. ITEM13_SHOTS=<folder> writes the pictures.
await scenario('universe map: Saturn\'s shadows both ways at two seasons, Uranus\'s narrow rings, limb haze on the planets with air (none on Mercury or the Moon), Earth unchanged', async () => {
  const A = 60268e3, Q = 54364 / 60268, W = 900, H = 700;
  const sub = (a, b) => a.map((x, k) => x - b[k]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = (a) => { const n = Math.hypot(...a); return a.map((x) => x / n); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const lumOf = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const lin = (v) => (v / 255) ** 2.2;
  const shots = process.env.ITEM13_SHOTS;
  const crc = (buf) => { const x = Buffer.alloc(4); x.writeUInt32BE(zlib.crc32(buf) >>> 0); return x; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
  const shoot = async (name, img) => {
    if (!shots) return;
    await mkdir(shots, { recursive: true });
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const raw = Buffer.alloc((img.w * 4 + 1) * img.h);
    for (let y = 0; y < img.h; y++) img.data.copy(raw, y * (img.w * 4 + 1) + 1, y * img.w * 4, (y + 1) * img.w * 4);
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) raw[y * (img.w * 4 + 1) + 1 + x * 4 + 3] = 255;
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    await (await import('node:fs/promises')).writeFile(path.join(shots, `item13-${name}-${ENGINE}.png`), png);
  };
  const rgb = (img, p) => {
    const s = [0, 0, 0];
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const q = ((Math.round(p.y) + j) * img.w + Math.round(p.x) + i) * 4;
      for (let c = 0; c < 3; c++) s[c] += img.data[q + c] / 9;
    }
    return s;
  };
  const fmt = (c) => c.map((x) => x.toFixed(1)).join(',');
  /** A page on the map with the rings' draw skippable (__hideRings) and the air switchable. */
  const open = async (extraRoute = null) => {
    const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: W, height: H }, deviceScaleFactor: 1,
      beforeGoto: async (c) => { await routeUniverseFixture(c); if (extraRoute) await extraRoute(c); } });
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    await page.evaluate(() => {
      const proto = WebGL2RenderingContext.prototype, draw = proto.drawElements;
      proto.drawElements = function (...args) {
        if (/** @type {any} */ (window).__hideRings) {
          const p = this.getParameter(this.CURRENT_PROGRAM);
          if (p && this.getUniformLocation(p, 'uFlat')) return;
        }
        return draw.apply(this, args);
      };
    });
    const at = async (date) => {
      await page.evaluate(async (d) => (await import('./js/clock.js')).setAppTime(new Date(d)), date);
      return page.evaluate(async (d) => {
        const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(d));
        return { pos: ss.positionsM, rot: ss.rotations };
      }, date);
    };
    const setView = async (focus, eyeDir, dist) => {
      await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v),
        { focus, logD: Math.log10(dist), yaw: Math.atan2(eyeDir[1], eyeDir[0]), pitch: Math.asin(Math.max(-1, Math.min(1, eyeDir[2]))) });
      await page.waitForTimeout(250);
    };
    const read = async ({ hide = false, air = true } = {}) => {
      const r = await page.evaluate(async (o) => {
        (await import('./js/universe/atmosphere.js')).setAtmospheresEnabled(o.air);
        /** @type {any} */ (window).__hideRings = o.hide;
        const img = (await import('./js/universe/mode.js')).universeReadPixels(null);
        /** @type {any} */ (window).__hideRings = false;
        (await import('./js/universe/atmosphere.js')).setAtmospheresEnabled(true);
        return img;
      }, { hide, air });
      return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
    };
    const project = (p) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), p);
    return { ctx, page, at, setView, read, project };
  };
  // A body's distance for a radius of rPx on screen (the map's vertical half field is 20 degrees at this viewport).
  const distFor = (R, rPx) => R / Math.tan(rPx / (H / 2) * Math.tan(20 * Math.PI / 180));

  const m = await open();
  try {
    // ---- 1. Saturn, two seasons ----
    for (const [season, date] of [['solstice', '2017-05-24T00:00:00Z'], ['equinox', '2009-05-01T00:00:00Z']]) {
      const g = await m.at(date);
      const sat = g.pos.saturn, rot = g.rot.saturn;
      const n = [rot[6], rot[7], rot[8]], s = unit(sub(g.pos.sun, sat)), sn = dot(s, n), elev = Math.asin(Math.abs(sn)) * 180 / Math.PI;
      const e1 = unit(s.map((x, k) => x - sn * n[k])), e2 = cross(n, e1), nLit = n.map((x) => x * Math.sign(sn));
      const ring = (r, deg) => { const t = deg * Math.PI / 180; return sat.map((x, k) => x + A * r * (Math.cos(t) * e1[k] + Math.sin(t) * e2[k])); };
      const dir = (el, az) => { const a = el * Math.PI / 180, z = az * Math.PI / 180; return [0, 1, 2].map((k) => Math.cos(a) * (Math.cos(z) * e1[k] + Math.sin(z) * e2[k]) + Math.sin(a) * nLit[k]); };
      console.log(`      Saturn ${season} (${date}): the Sun ${elev.toFixed(2)} degrees above the rings`);
      if (season === 'solstice') assert(elev > 25 && elev < 28, `solstice-like: ${elev}`);
      else assert(elev > 0.5 && elev < 3, `equinox-like: ${elev}`);
      // The globe's shadow on the rings, from above the lit face, 60 degrees round from the Sun.
      const eyeEl = season === 'solstice' ? 30 : 8;
      await m.setView(sat, dir(eyeEl, 60), 7 * A);
      const lit = await m.read(), bare = await m.read({ hide: true });
      await shoot(`saturn-${season}-whole`, lit);
      const val = async (r, deg) => { const p = await m.project(ring(r, deg)); return { p, v: lumOf(rgb(lit, p)) - lumOf(rgb(bare, p)) }; };
      // Where the geometry puts the shadow's outer edge straight behind the globe (layers/rings.js shadowLight, its twin).
      const sunB = [0, 1, 2].map((i) => rot[3 * i] * s[0] + rot[3 * i + 1] * s[1] + rot[3 * i + 2] * s[2]);
      const sp = [sunB[0], sunB[1], sunB[2] / Q], ss = dot(sp, sp), h2 = (sp[0] ** 2 + sp[1] ** 2) / ss;
      const rEdge = 1 / Math.sqrt(1 - h2);   // a point straight behind: miss = r sqrt(1 - h2) = 1
      const rIn = Math.min(rEdge - 0.08, 1.85);
      const inside = await val(rIn, 180), twin = await val(rIn, -60);
      console.log(`      ${season}: shadow edge behind the globe at ${rEdge.toFixed(3)} a; B ring in the shadow ${inside.v.toFixed(1)}, lit twin ${twin.v.toFixed(1)}`);
      assert(twin.v > 4 && inside.v < 0.35 * twin.v, `${season}: the globe's shadow cuts the rings on the anti-Sun side: ${inside.v} against ${twin.v}`);
      if (rEdge + 0.08 < 2.25) {
        const beyond = await val(rEdge + 0.08, 180), beyondTwin = await val(rEdge + 0.08, -60);
        console.log(`      ${season}: just beyond the edge (${(rEdge + 0.08).toFixed(3)} a) ${beyond.v.toFixed(1)}, its lit twin ${beyondTwin.v.toFixed(1)}`);
        assert(beyond.v > 0.6 * beyondTwin.v, `${season}: the shadow ends where the geometry says: ${beyond.v} against ${beyondTwin.v}`);
      }
      // The rings' shadow on the globe: from the side the Sun does not light of the rings, points of the globe whose ray
      // toward the Sun crosses the B ring are dark beside ones whose ray crosses the Cassini Division.
      const sv = dir(-20, 40);
      await m.setView(sat, sv, 3.6 * A);
      const withR = await m.read(), noR = await m.read({ hide: true });
      await shoot(`saturn-${season}-close`, withR);
      const toW = (v) => [0, 1, 2].map((i) => rot[i] * v[0] + rot[3 + i] * v[1] + rot[6 + i] * v[2]);
      const eb = [0, 1, 2].map((i) => rot[3 * i] * sv[0] + rot[3 * i + 1] * sv[1] + rot[3 * i + 2] * sv[2]);
      const step = -0.0002 * Math.sign(sunB[2]);
      const globeAt = (rCross, phiOff) => {
        const phi = Math.atan2(eb[1], eb[0]) + phiOff;
        for (let lat = step; Math.abs(lat) < 1.5; lat += step) {
          const pt = [Math.cos(lat) * Math.cos(phi), Math.cos(lat) * Math.sin(phi), Q * Math.sin(lat)], t = -pt[2] / sunB[2];
          if (Math.hypot(pt[0] + t * sunB[0], pt[1] + t * sunB[1]) >= rCross) return pt;
        }
        return null;
      };
      let pairs = 0;
      for (const off of [-0.6, -0.4, -0.2, 0, 0.2]) {
        const pB = globeAt(1.72, off), pC = globeAt((117507 + 122340) / 2 / 60268, off);
        if (!pB || !pC) continue;
        const xB = await m.project(sat.map((x, k) => x + A * toW(pB)[k])), xC = await m.project(sat.map((x, k) => x + A * toW(pC)[k]));
        const [b1, b0, c1, c0] = [lumOf(rgb(withR, xB)), lumOf(rgb(noR, xB)), lumOf(rgb(withR, xC)), lumOf(rgb(noR, xC))];
        if (Math.abs(b1 - b0) > 2 || Math.abs(c1 - c0) > 2 || c0 < 20) continue;   // covered by the rings in front, or unlit
        console.log(`      ${season}: ring shadow at offset ${off}: under B ${b0.toFixed(1)} at (${xB.x.toFixed(0)},${xB.y.toFixed(0)}), under the Cassini Division ${c0.toFixed(1)} at (${xC.x.toFixed(0)},${xC.y.toFixed(0)})`);
        assert(b0 < 0.6 * c0, `${season}: the B ring's shadow on the globe (${b0}) is darker than the Cassini Division's (${c0})`);
        pairs++;
      }
      if (season === 'solstice') assert(pairs >= 1, 'at least one pair of globe points under the rings\' shadow was in view');
      else console.log(`      ${season}: ${pairs} pairs in view (the band is a thin line near the equator)`);
    }

    // ---- 2. Uranus's rings ----
    const DATE_U = '2026-12-05T00:00:00Z';
    const gu = await m.at(DATE_U);
    const ur = gu.pos.uranus, rotU = gu.rot.uranus, RU = 25559e3;
    const nU = [rotU[6], rotU[7], rotU[8]], sU = unit(sub(gu.pos.sun, ur)), snU = dot(sU, nU);
    const f1 = unit(sU.map((x, k) => x - snU * nU[k])), f2 = cross(nU, f1), nUl = nU.map((x) => x * Math.sign(snU));
    const uDir = (el, az) => { const a = el * Math.PI / 180, z = az * Math.PI / 180; return [0, 1, 2].map((k) => Math.cos(a) * (Math.cos(z) * f1[k] + Math.sin(z) * f2[k]) + Math.sin(a) * nUl[k]); };
    const uRing = (rKm, deg) => { const t = deg * Math.PI / 180; return ur.map((x, k) => x + rKm * 1000 * (Math.cos(t) * f1[k] + Math.sin(t) * f2[k])); };
    console.log(`      Uranus ${DATE_U}: the Sun ${(Math.asin(Math.abs(snU)) * 180 / Math.PI).toFixed(1)} degrees above its rings`);
    await m.setView(ur, uDir(35, 70), distFor(51140e3, 300));
    const dbgU = await universeDebug(m.page);
    assert(dbgU.layers.rings?.systems?.includes('uranus'), `Uranus's rings are drawn: ${JSON.stringify(dbgU.layers.rings)}`);
    const uOn = await m.read(), uOff = await m.read({ hide: true });
    await shoot('uranus-rings', uOn);
    // The epsilon ring's ansae, on the sky beside the globe: the light it adds, and its colour.
    const sumBand = async (rKm) => {
      const add = [0, 0, 0];
      let n = 0;
      for (const deg of [-80, -100, 80, 100]) {
        const p = await m.project(uRing(rKm, deg));
        for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) {
          const q = ((Math.round(p.y) + j) * uOn.w + Math.round(p.x) + i) * 4;
          for (let c = 0; c < 3; c++) add[c] += uOn.data[q + c] - uOff.data[q + c];
          n++;
        }
      }
      return add.map((x) => x / n);
    };
    const eps = await sumBand(51140), between = await sumBand(50000);
    const globe = lumOf(rgb(uOff, await m.project(ur)));
    console.log(`      Uranus: epsilon ring adds ${fmt(eps)} (per pixel, mean of 7 x 7 at four ansae), between the rings ${fmt(between)}, the globe's centre ${globe.toFixed(0)}`);
    assert(lumOf(eps) > 0.5 && lumOf(eps) > 3 * Math.abs(lumOf(between)) + 0.2, `the epsilon ring is there: ${fmt(eps)} against ${fmt(between)} between the rings`);
    assert(Math.max(...eps) - Math.min(...eps) <= 0.25 * Math.max(...eps) + 0.5, `neutral grey: ${fmt(eps)}`);
    assert(lumOf(eps) < 0.5 * globe, `darker than the globe: ${fmt(eps)} against ${globe}`);
    // Close to the rings' ansa (about 15 km a pixel): the narrow rings one by one.
    await m.setView(uRing(46500, 160), uDir(35, 70), distFor(5000e3, 350));
    await shoot('uranus-rings-close', await m.read());
    // Far: Uranus about 6 px in radius, moved across by thirds of a pixel; the rings' whole light (with minus without, linear) steady.
    const farDist = distFor(RU, 6), pixelM = farDist * Math.tan(20 * Math.PI / 180) / (H / 2);
    const farDir = uDir(35, 70), acrossU = unit(cross(farDir, nU));
    const totals = [];
    for (let k = 0; k < 4; k++) {
      await m.setView(ur.map((x, i) => x + (k / 3 + 0.1) * pixelM * acrossU[i]), farDir, farDist);
      const on = await m.read(), off = await m.read({ hide: true });
      if (k === 0) await shoot('uranus-far', on);
      const c = await m.project(ur);
      let t = 0;
      for (let y = Math.floor(c.y - 20); y <= c.y + 20; y++) for (let x = Math.floor(c.x - 20); x <= c.x + 20; x++) {
        const q = (y * on.w + x) * 4;
        for (let ch = 0; ch < 3; ch++) t += lin(on.data[q + ch]) - lin(off.data[q + ch]);
      }
      totals.push(t);
    }
    const mean = totals.reduce((a, b) => a + b, 0) / totals.length, spread = (Math.max(...totals) - Math.min(...totals)) / Math.max(mean, 1e-9);
    console.log(`      far Uranus (6 px): the rings' light ${totals.map((t) => t.toFixed(4)).join(', ')} (spread ${spread.toFixed(3)})`);
    assert(mean > 0, `a far Uranus keeps its rings' light: ${totals}`);
    assert(spread < 0.25, `no flicker: the rings' light varies by ${spread} as Uranus moves by thirds of a pixel`);

    // ---- 3. Limb haze ----
    const gh = await m.at('2026-12-05T00:00:00Z');
    const rims = {};
    const radii = { mars: 3396.19e3, venus: 6051.8e3, jupiter: 71492e3, saturn: 60268e3, uranus: 25559e3, neptune: 24764e3, mercury: 2440.53e3, moon: 1737.4e3 };
    const polar = { mars: 3376.2 / 3396.19, venus: 1, jupiter: 66854 / 71492, saturn: 54364 / 60268, uranus: 24973 / 25559, neptune: 24341 / 24764, mercury: 2438.26 / 2440.53, moon: 1 };
    for (const id of ['mars', 'venus', 'jupiter', 'saturn', 'uranus', 'neptune', 'mercury', 'moon']) {
      const c0 = gh.pos[id], s = unit(sub(gh.pos.sun, c0)), R = radii[id];
      // The eye 70 degrees round from the Sun.
      const side = unit(cross(s, [0, 0, 1])), a70 = 70 * Math.PI / 180;
      const eye = unit(s.map((x, k) => Math.cos(a70) * x + Math.sin(a70) * side[k]));
      const D = distFor(R, 260);
      await m.setView(c0, eye, D);
      const off = await m.read({ air: false }), on = await m.read();
      const st = (await universeDebug(m.page)).layers.bodies.atmosphere;
      if (['mars', 'venus', 'jupiter', 'neptune', 'saturn', 'uranus'].includes(id)) await shoot(`${id}`, on);
      if (id === 'mars' || id === 'venus') await shoot(`${id}-without-air`, off);
      // Along the screen line from the centre through the sunward limb: what the air adds 1 to 14 px beyond the limb.
      const sunPerp = unit(s.map((x, k) => x - dot(s, eye) * eye[k]));
      // The visible limb toward the Sun (the sphere of radius a seen from D: the point at acos(a / D) from the eye's direction).
      // The spheroid's radius toward sunPerp (Uranus's Sun is near its pole: its limb there is 2% inside a).
      const pole = gh.rot[id] ? [gh.rot[id][6], gh.rot[id][7], gh.rot[id][8]] : [0, 0, 1], zc = dot(sunPerp, pole);
      const Rl = R * polar[id] / Math.sqrt(polar[id] ** 2 * (1 - zc * zc) + zc * zc);
      const cb = Rl / D, sb = Math.sqrt(1 - cb * cb);
      const C = await m.project(c0), L = await m.project(c0.map((x, k) => x + Rl * (cb * eye[k] + sb * sunPerp[k])));
      const len = Math.hypot(L.x - C.x, L.y - C.y), ux = (L.x - C.x) / len, uy = (L.y - C.y) / len;
      let added = 0, inner = 0;
      for (let d = 1; d <= 14; d++) added += lumOf(rgb(on, { x: L.x + ux * d, y: L.y + uy * d })) - lumOf(rgb(off, { x: L.x + ux * d, y: L.y + uy * d }));
      for (let d = 3; d <= 30; d++) inner += lumOf(rgb(on, { x: L.x - ux * d, y: L.y - uy * d })) - lumOf(rgb(off, { x: L.x - ux * d, y: L.y - uy * d }));
      rims[id] = { added, inner, rim: st.rims.map((r) => r.id).includes(id), steps: st.steps, limbPx: len };
    }
    console.log(`      limb haze (summed light the air adds beyond / inside the sunward limb): ${Object.entries(rims).map(([k, v]) => `${k} ${v.added.toFixed(0)} / ${v.inner.toFixed(0)}${v.rim ? '' : ' (no rim)'}`).join('; ')}`);
    // Mars and Venus: a clear rim; the giants' is a fraction of a pixel at this size (their hazes' scale heights are
    // under a thousandth of their radii), so only its presence is asked, and the limb darkened inside it.
    for (const id of ['mars', 'venus', 'jupiter', 'saturn', 'uranus', 'neptune']) {
      const big = id === 'mars' || id === 'venus';
      assert(rims[id].rim && rims[id].added > (big ? 20 : 2), `${id} has a haze rim beyond its limb: ${JSON.stringify(rims[id])}`);
      if (!big) assert(rims[id].inner < -20, `${id}: the limb is softly darkened inside it: ${JSON.stringify(rims[id])}`);
    }
    for (const id of ['mercury', 'moon']) assert(!rims[id].rim && rims[id].added === 0 && rims[id].inner === 0, `${id} has no air: ${JSON.stringify(rims[id])}`);
    assert(Object.values(rims).every((r) => r.steps <= 16), 'the march takes no more steps than Earth\'s');
    // The cards: computed lighting, not data, illustrative.
    const cards = await m.page.evaluate(async () => {
      const mod = await import('./js/universe/atmosphere.js');
      return ['mars', 'venus', 'jupiter', 'saturn', 'uranus', 'neptune'].map((id) => mod.atmosphereCardNote(id, { hazeDropped: false, realOnly: false }));
    });
    assert(cards.every((c) => typeof c === 'string' && /computed lighting/.test(c) && /illustrative/.test(c)), `cards: ${cards.join(' | ')}`);
    assert(m.page.__errors.length === 0, `page errors: ${m.page.__errors.join('; ')}`);
  } finally { await m.ctx.close(); }

  // ---- 4. Earth unchanged against the previous build ----
  const ref = process.env.PREVIOUS_BUILD_REF || 'HEAD';
  const { execFileSync } = await import('node:child_process');
  let gitOk = true;
  try { execFileSync('git', ['cat-file', '-e', `${ref}:js/universe/scene.js`], { cwd: ROOT, stdio: 'ignore' }); } catch { gitOk = false; }
  if (!gitOk) { console.log(`      Earth unchanged: not checked (no git or no ${ref} here)`); return; }
  const earthViews = async (fromGit) => {
    const v = await open(fromGit ? async (c) => {
      await c.route((url) => url.pathname.startsWith('/js/'), async (route) => {
        const rel = new URL(route.request().url()).pathname.slice(1);
        try { await route.fulfill({ body: execFileSync('git', ['show', `${ref}:${rel}`], { cwd: ROOT, maxBuffer: 64 << 20 }), contentType: 'text/javascript' }); }
        catch { await route.fulfill({ status: 404, body: 'not found' }); }
      });
    } : null);
    try {
      // Earth's picture in first (it arrives in its own time: the two builds must be read with it).
      for (let i = 0; i < 120; i++) {
        if ((await universeDebug(v.page)).data?.layers?.earth_color?.state === 'ready') break;
        await v.page.waitForTimeout(250);
      }
      assert((await universeDebug(v.page)).data?.layers?.earth_color?.state === 'ready', 'Earth\'s picture loads');
      // The app clock runs on from the time set (clock.js: now + offset), and a data file that lands later (the
      // spacecraft, the small bodies: mode.js updateSun) puts the Solar System at the clock's time THEN: Earth turned
      // by however long that load came after, different in each load of the page (up to 3 levels on its disc, WebKit
      // on CI and here). So every file is in first, and the time is set again just before each view is read.
      for (let i = 0; i < 120; i++) {
        const d = (await universeDebug(v.page)).data;
        if (d && !d.waiting && Object.values(d.layers ?? {}).every((l) => /** @type {any} */ (l).state !== 'loading')) break;
        await v.page.waitForTimeout(250);
      }
      const T = '2025-03-20T18:00:00Z';
      const g = await v.at(T);
      const e = g.pos.earth, s = unit(sub(g.pos.sun, e)), side = unit(cross([0, 0, 1], s));
      const out = [];
      for (const [deg, rPx] of [[35, 250], [90, 1600], [135, 250]]) {
        const a = deg * Math.PI / 180, eye = unit(s.map((x, k) => Math.cos(a) * x + Math.sin(a) * side[k]));
        await v.at(T);
        await v.setView(e, eye, distFor(6378137, rPx));
        out.push(await v.read());
      }
      return out;
    } finally { await v.ctx.close(); }
  };
  const before = await earthViews(true), after = await earthViews(false);
  for (const [i, img] of before.entries()) { await shoot(`earth-${i + 1}-previous`, img); await shoot(`earth-${i + 1}-now`, after[i]); }
  before.forEach((b, i) => {
    let diff = 0, max = 0;
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let k = 0; k < b.data.length; k++) {
      const d = Math.abs(b.data[k] - after[i].data[k]);
      if (d) { diff++; const px = (k >> 2) % b.w, py = Math.floor((k >> 2) / b.w); x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py); }
      max = Math.max(max, d);
    }
    if (diff) console.log(`      ... the differing pixels lie within x ${x0}..${x1}, y ${y0}..${y1}`);
    console.log(`      Earth view ${i + 1} against ${ref}: ${diff} bytes differ (largest ${max})`);
    // Two loads of the SAME build differed by 1 in a few hundred bytes here (Chromium, 5 Dec 2026: 256 and 18 bytes)
    // and by up to 3 on WebKit, before the time was pinned above (since: 0 bytes, WebKit); the bound stays at 1.
    assert(max <= 1, `Earth's pixels are unchanged in view ${i + 1}: ${diff} bytes differ, by up to ${max}`);
  });
});

// Real-data fixes (5 December 2026). sun.js discLimbProfile: the disc picture's own centre-to-limb profile is measured
// and divided out, so a browse picture run down to black at its limb (as SDO's HMI JPEGs; this one is MADE UP) leaves
// no dark band where it hands over to the computed disc, seen from 25 degrees off the picture's direction.
// shaders/bodies.js terminatorDay: the day term meets the night's floor with zero slope (no hard-edged band).
// bodystream.js extraPriority: the clouds' coarse levels are asked for before the night lights. CLOUD_FRAGMENT: the
// clouds are seen through the air like the ground; the clear sky's pixels are the ground's alone.
await scenario('universe map: real-data fixes: a browse-like Sun picture hands over to the computed disc with no dark band, the terminator has no corner, the clouds come before the night lights and are hazed like the ground', async () => {
  const S = await import('../../js/universe/sun.js');
  const SH = await import('../../js/universe/shaders/bodies.js');
  const W = 900, H = 900, HALF = Math.tan(20 * Math.PI / 180);
  const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const norm = (v) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const crc = (buf) => { const x = Buffer.alloc(4); x.writeUInt32BE(zlib.crc32(buf) >>> 0); return x; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
  const pngOf = (w, h, rgba) => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const raw = Buffer.alloc((w * 4 + 1) * h);
    for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  };
  // A browse-like disc picture (MADE UP): not linear in the light, black AT its limb, no spot.
  const PIC = 256, DISC = { cx: 0.5, cy: 0.5, r: 0.45 }, PDATE = '2026-12-01T00:00:00Z';
  const pic = Buffer.alloc(PIC * PIC * 4);
  for (let y = 0; y < PIC; y++) for (let x = 0; x < PIC; x++) {
    const dx = ((x + 0.5) / PIC - DISC.cx) / DISC.r, dy = ((y + 0.5) / PIC - DISC.cy) / DISC.r, rr = dx * dx + dy * dy;
    const g = rr < 1 ? 255 * Math.max(0, (0.4 + 0.6 * Math.sqrt(1 - rr) - 0.43) / 0.57) ** 0.8 : 0;
    pic.fill(Math.round(g), (y * PIC + x) * 4, (y * PIC + x) * 4 + 3);
    pic[(y * PIC + x) * 4 + 3] = 255;
  }
  const picBody = pngOf(PIC, PIC, pic);
  const tilesDir = path.join(ROOT, 'tests/fixtures/universe-tiles');
  const entry = JSON.parse(await readFile(path.join(tilesDir, 'meta-tiles.json'), 'utf8')).tiles[0];
  /** @type {string[]} */ const tileRequests = [];
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: W, height: H }, deviceScaleFactor: 1,
    beforeGoto: async (c) => {
      await routeUniverseFixture(c);
      const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
      meta.files.push({ id: 'sun_disc_256', path: 'u-20261205-sunfixture/sun_disc_256.png', format: 'image', layer: 'sun_disc', tier: null,
        fraction: null, count: null, unit: null, origin: 'heliocentre', simulated: false, bytes: picBody.length,
        sha256: createHash('sha256').update(picBody).digest('hex'), license: 'Public domain', credit_ids: ['sun_fixture'], width: PIC, height: PIC,
        media_type: 'image/png', date: PDATE, disc: DISC });
      meta.credits.sun_fixture = { short: 'Sun fixture', text: 'A made-up test picture, not SDO data.', url: 'https://example.org/', license: 'Public domain' };
      meta.tiles = [entry];
      const metaBody = JSON.stringify(meta);
      await c.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
      await c.route((url) => url.pathname.endsWith('/sun_disc_256.png'), (route) => route.fulfill({ body: picBody, contentType: 'image/png' }));
      c.on('request', (r) => { const q = new URL(r.url()).pathname; if (q.startsWith('/universe/tiles/')) tileRequests.push(q); });
      await c.route((url) => url.pathname.startsWith('/universe/tiles/'), async (route) => {
        const rel = new URL(route.request().url()).pathname.slice('/universe/tiles/'.length);
        const type = rel.endsWith('.json') ? 'application/json' : rel.endsWith('.png') ? 'image/png' : 'image/jpeg';
        try { await route.fulfill({ body: await readFile(path.join(tilesDir, rel)), contentType: type }); } catch (err) { await route.fulfill({ status: 404, body: 'not found' }).catch(() => {}); }
      });
    } });
  const read = async () => {
    const r = await page.evaluate(async () => (await import('./js/universe/mode.js')).universeReadPixels(null));
    return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
  };
  const lumAt = (img, p, half = 1) => {
    let s = 0, n = 0;
    for (let j = -half; j <= half; j++) for (let i = -half; i <= half; i++) {
      const q = ((Math.round(p.y) + j) * img.w + Math.round(p.x) + i) * 4;
      s += luma([img.data[q], img.data[q + 1], img.data[q + 2]]); n++;
    }
    return s / n;
  };
  const setTime = (t) => page.evaluate(async (x) => (await import('./js/clock.js')).setAppTime(new Date(x)), t);
  const at = (t) => page.evaluate(async (x) => {
    const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(x));
    return { pos: ss.positionsM, rot: ss.rotations };
  }, t);
  const setView = async (focus, dir, dist) => {
    await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v), { focus, logD: Math.log10(dist), yaw: Math.atan2(dir[1], dir[0]), pitch: Math.asin(dir[2]) });
    await page.waitForTimeout(300);
  };
  const project = (p) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), p);
  const distFor = (R, px) => R / (px / (H / 2) * HALF);
  const air = (on) => page.evaluate(async (o) => (await import('./js/universe/atmosphere.js')).setAtmospheresEnabled(o), on);
  try {
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    await page.evaluate(async () => (await import('./js/universe/mode.js')).universeSetRealOnly(true));   // no granulation, no cloud drift

    // 1. The Sun at its picture's date, seen 25 degrees round from the picture's direction. Along the equator toward the
    //    side the picture did not see, points at picture limb angle 0.6 .. 0.1 (the hand-over band is 0.2 .. 0.35) are
    //    drawn as the computed photosphere (the quiet Sun: the picture's gain is 1 everywhere).
    await setTime(PDATE);
    const gs = await at(PDATE);
    const RS = S.SUN_RADIUS_KM * 1000, m = gs.rot.sun, sunAt = gs.pos.sun;
    const toW = (v) => [0, 1, 2].map((i) => m[i] * v[0] + m[3 + i] * v[1] + m[6 + i] * v[2]);
    const fr = S.discFrame(Date.parse(PDATE));
    const obsW = norm(toW(fr.obs)), axisW = norm(toW(fr.ey));
    const side = norm(cross(axisW, obsW));
    const turn = (a) => norm(obsW.map((x, i) => x * Math.cos(a) + side[i] * Math.sin(a)));
    const eyeDir = turn(25 * Math.PI / 180), DS = distFor(RS, 330);
    await setView(sunAt, eyeDir, DS);
    let st;
    for (let i = 0; i < 100; i++) { st = (await universeDebug(page)).layers.bodies.sun; if (st?.disc) break; await page.waitForTimeout(100); }
    assert(st?.disc && st.discProfile, `the disc picture loads and its profile is measured: ${JSON.stringify(st)}`);
    const img = await read();
    const eye = eyeDir.map((x) => x * DS / RS);
    const muEye = (p) => dot(p, norm(eye.map((x, i) => x - p[i])));
    const rows = [];
    for (const mo of [0.6, 0.45, 0.33, 0.28, 0.24, 0.2, 0.1]) {
      const p = turn(Math.acos(mo));
      const q = await project(sunAt.map((x, i) => x + RS * p[i]));
      rows.push({ mo, got: lumAt(img, q), want: luma(S.limbRgb(muEye(p)).map((x) => 255 * S.toDisplay(x))) });
    }
    console.log(`      Sun 25 degrees off the picture's view (drawn / the law): ${rows.map((r) => `${r.mo}: ${r.got.toFixed(1)} / ${r.want.toFixed(1)}`).join('; ')}`);
    for (const r of rows) assert(Math.abs(r.got - r.want) <= 4 + 0.03 * r.want, `the quiet Sun is the computed disc at picture limb angle ${r.mo}: ${r.got.toFixed(1)} against ${r.want.toFixed(1)}`);

    // 2. Mars at half phase, air off: the light along the great circle from the subsolar point toward the eye, relative to
    //    the night floor and to mu0 = 0.3, follows terminatorDay (zero slope at the terminator), not the old corner.
    const DATE = '2025-03-20T18:00:00Z';
    await setTime(DATE);
    const g = await at(DATE);
    const mars = g.pos.mars, sM = norm(g.pos.sun.map((x, i) => x - mars[i]));
    const tM = norm(cross(cross(sM, [0, 0, 1]), sM));
    const RM = 3396.19e3;
    await setView(mars, tM, distFor(RM, 330));
    await air(false);
    await page.waitForTimeout(300);
    const mimg = await read();
    await air(true);
    const L = {};
    for (const mu0 of [0.3, 0.12, 0.06, 0.03, 0, -0.15]) {
      const th = Math.acos(mu0), p = sM.map((x, i) => x * Math.cos(th) + tM[i] * Math.sin(th));
      L[mu0] = lumAt(mimg, await project(mars.map((x, i) => x + RM * p[i])));
    }
    const rel = (mu0) => (L[mu0] - L[-0.15]) / (L[0.3] - L[-0.15]);
    console.log(`      Mars across the terminator (luma by mu0): ${Object.entries(L).map(([k, v]) => `${k}: ${v.toFixed(1)}`).join(', ')}`);
    assert(L[0.3] > L[-0.15] + 20, `Mars is lit at mu0 0.3: ${L[0.3]} against ${L[-0.15]}`);
    assert(Math.abs(L[0] - L[-0.15]) <= 1.5, `nothing past the terminator: ${L[0]} against the night's ${L[-0.15]}`);
    for (const mu0 of [0.12, 0.06, 0.03]) {
      const want = SH.terminatorDay(mu0) / 0.3;
      assert(Math.abs(rel(mu0) - want) < 0.03 + 0.2 * want, `mu0 ${mu0}: ${rel(mu0).toFixed(3)} against the toe's ${want.toFixed(3)} (the old corner's ${(mu0 / 0.3).toFixed(3)})`);
    }

    // 3. Earth's clouds (fixture tiles; the DAY disc at 45 W 10 N, 54 degrees from the eye 2.4 radii out, whose visible cap is 65 degrees): the coarse cloud tiles are
    //    asked for before the night lights'; the solid cloud near the limb is hazed (it changes with the air); a clear-sky
    //    pixel is the same with or without the cloud program drawn.
    const RE = 6378137, rad = Math.PI / 180, Q = 6356752.3 / 6378136.6;
    const dirBody = (lon, lat) => [Math.cos(lat * rad) * Math.cos(lon * rad), Math.cos(lat * rad) * Math.sin(lon * rad), Math.sin(lat * rad)];
    const mE = g.rot.earth, toWE = (v) => [0, 1, 2].map((i) => mE[i] * v[0] + mE[3 + i] * v[1] + mE[6 + i] * v[2]);
    const onEarth = (lon, lat) => { const d = dirBody(lon, lat); return toWE([d[0], d[1], d[2] * Q]).map((x, i) => g.pos.earth[i] + RE * x); };
    await setView(g.pos.earth, toWE(dirBody(10, 10)), distFor(RE, 430));
    let t;
    for (let i = 0; i < 300; i++) {
      t = (await universeDebug(page)).layers.bodies.tiles;
      if (t.frame.patches > 0 && t.frame.own === t.frame.patches && t.frame.clouds > 0 && t.frame.cloudsOwn === t.frame.clouds && t.inFlight === 0 && t.frame.fading === 0) break;
      await page.waitForTimeout(125);
    }
    await page.waitForTimeout(600);
    const firstClouds = tileRequests.findIndex((u) => u.includes('/clouds/')), firstLights = tileRequests.findIndex((u) => u.includes('/earthx/'));
    console.log(`      tile requests: the first clouds tile is #${firstClouds}, the first night-lights tile #${firstLights} of ${tileRequests.length}`);
    assert(firstClouds >= 0 && (firstLights < 0 || firstClouds < firstLights), `the clouds' coarse tiles come before the night lights': ${tileRequests.slice(0, 40).join(' ')}`);
    await page.evaluate(() => {
      const proto = WebGL2RenderingContext.prototype, draw = proto.drawElements;
      proto.drawElements = function (...args) {
        if (/** @type {any} */ (window).__hideClouds) { const p = this.getParameter(this.CURRENT_PROGRAM); if (p && this.getUniformLocation(p, 'uSunCloud')) return; }
        return draw.apply(this, args);
      };
    });
    const readEarth = (o) => page.evaluate(async (opt) => {
      (await import('./js/universe/atmosphere.js')).setAtmospheresEnabled(opt.air);
      /** @type {any} */ (window).__hideClouds = opt.hide;
      const r = (await import('./js/universe/mode.js')).universeReadPixels(null);
      /** @type {any} */ (window).__hideClouds = false;
      (await import('./js/universe/atmosphere.js')).setAtmospheresEnabled(true);
      return r;
    }, o).then((r) => ({ w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') }));
    const withAir = await readEarth({ air: true, hide: false }), noAir = await readEarth({ air: false, hide: false });
    const bare = await readEarth({ air: true, hide: true });
    const cloudP = await project(onEarth(-45, 10)), clearP = await project(onEarth(-35, 17));
    const cAir = lumAt(withAir, cloudP), cNo = lumAt(noAir, cloudP), cBare = lumAt(bare, cloudP);
    console.log(`      the DAY cloud near the limb: ${cAir.toFixed(1)} with the air, ${cNo.toFixed(1)} without (the ground there ${cBare.toFixed(1)}); clear sky ${lumAt(withAir, clearP).toFixed(1)} / ${lumAt(bare, clearP).toFixed(1)} with / without the clouds drawn`);
    assert(cNo > cBare + 20, `the cloud is drawn there: ${cNo} over the ground's ${cBare}`);
    assert(Math.abs(cAir - cNo) > 3, `a cloud near the limb is seen through the air like the ground: ${cAir} with the air, ${cNo} without`);
    let diff = 0;
    for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) {
      const q = ((Math.round(clearP.y) + j) * withAir.w + Math.round(clearP.x) + i) * 4;
      for (let c = 0; c < 3; c++) diff = Math.max(diff, Math.abs(withAir.data[q + c] - bare.data[q + c]));
    }
    assert(diff <= 1, `the clear sky's pixels are the ground's alone: they differ by ${diff} with the clouds drawn`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally { await ctx.close(); }
});

// Saturn's rings from a published measured profile (layer saturn_rings: rings.py's PNG, here its MADE-UP fixture
// tests/fixtures/universe-rings, written by `rings.py --fixture`: round depths per region, plus an OPAQUE BAND in the C
// ring at 80,000-82,000 km and an EMPTY GAP in the B ring at 104,000-106,000 km that the real rings do not have; NOT
// Cassini data). Listed in meta.json like the real one would be: nothing asks for it at first open; it loads once Saturn
// is approached; then the rings drawn change to it (read across the ring at one ansa: the band opaque where the built-in
// C ring is thin, the gap empty where the built-in B ring is opaque), and so does their shadow on the globe (points whose
// ray toward the Sun crosses the gap are lit, the band's are dark); the card says the optical depth is real and the colour
// illustrative, and under "Real data only" that the simulated close-up detail is left out. Without the layer the rings
// are drawn as by the code at PREVIOUS_BUILD_REF (default HEAD, as the item 13 scenario: in a worktree with changes, the
// build before them), the js/ files served from git. RINGS_SHOTS=<folder> writes the pictures.
await scenario('universe map: Saturn\'s rings from the published saturn_rings profile (a MADE-UP fixture): not fetched at first open, loaded on approach, the rings and their shadow on the globe follow it, the card says so; without the layer the rings are as before', async () => {
  const A = 60268e3, Q = 54364 / 60268, W = 900, H = 700, DATE = '2017-05-24T00:00:00Z';
  const R = await import('../../js/universe/layers/rings.js');
  const sub = (a, b) => a.map((x, k) => x - b[k]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = (a) => { const n = Math.hypot(...a); return a.map((x) => x / n); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const lumOf = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const png = await readFile(path.join(ROOT, 'tests/fixtures/universe-rings/saturn_rings_profile.png'));
  const frag = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe-rings/manifest-rings.json'), 'utf8'));
  const info = frag.images['saturn_rings_profile.png'];
  const PIC = 'u-20261205-ringsfixture/saturn_rings_profile.png';
  const shots = process.env.RINGS_SHOTS;
  const crc = (buf) => { const x = Buffer.alloc(4); x.writeUInt32BE(zlib.crc32(buf) >>> 0); return x; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
  const shoot = async (name, img) => {
    if (!shots) return;
    await mkdir(shots, { recursive: true });
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const raw = Buffer.alloc((img.w * 4 + 1) * img.h);
    for (let y = 0; y < img.h; y++) img.data.copy(raw, y * (img.w * 4 + 1) + 1, y * img.w * 4, (y + 1) * img.w * 4);
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) raw[y * (img.w * 4 + 1) + 1 + x * 4 + 3] = 255;
    const out = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    await (await import('node:fs/promises')).writeFile(path.join(shots, `rings-${name}-${ENGINE}.png`), out);
  };
  const px = (img, p, half = 0) => {
    const s = [0, 0, 0];
    let n = 0;
    for (let j = -half; j <= half; j++) for (let i = -half; i <= half; i++) {
      const q = ((Math.round(p.y) + j) * img.w + Math.round(p.x) + i) * 4;
      for (let c = 0; c < 3; c++) s[c] += img.data[q + c];
      n++;
    }
    return lumOf(s.map((x) => x / n));
  };
  const ref = process.env.PREVIOUS_BUILD_REF || 'HEAD';
  const { execFileSync } = await import('node:child_process');
  let gitOk = true;
  try { execFileSync('git', ['cat-file', '-e', `${ref}:js/universe/scene.js`], { cwd: ROOT, stdio: 'ignore' }); } catch { gitOk = false; }
  /** A page on the map: with the fixture layer in meta.json or not, the js/ from git or not; the rings' draw skippable (__hideRings). */
  const open = async ({ withLayer, fromGit }) => {
    /** @type {string[]} */ const requests = [];
    const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: W, height: H }, deviceScaleFactor: 1,
      beforeGoto: async (c) => {
        await routeUniverseFixture(c);
        if (withLayer) {
          const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
          meta.files.push({ id: 'saturn_rings_profile', path: PIC, format: 'image', layer: 'saturn_rings', tier: null, fraction: null, count: null,
            unit: null, origin: 'geocentre', simulated: false, bytes: png.length, sha256: createHash('sha256').update(png).digest('hex'),
            license: info.license, credit_ids: info.credit_ids, width: 4096, height: 1, media_type: 'image/png', profile: info.profile });
          Object.assign(meta.credits, frag.credits);
          Object.assign(meta.accuracy, frag.accuracy);
          const metaBody = JSON.stringify(meta);
          await c.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
          await c.route((url) => url.pathname.endsWith('/saturn_rings_profile.png'), (route) => route.fulfill({ body: png, contentType: 'image/png' }));
        }
        c.on('request', (r) => { if (new URL(r.url()).pathname.endsWith('/saturn_rings_profile.png')) requests.push(r.url()); });
        if (fromGit) {
          await c.route((url) => url.pathname.startsWith('/js/'), async (route) => {
            const rel = new URL(route.request().url()).pathname.slice(1);
            try { await route.fulfill({ body: execFileSync('git', ['show', `${ref}:${rel}`], { cwd: ROOT, maxBuffer: 64 << 20 }), contentType: 'text/javascript' }); }
            catch { await route.fulfill({ status: 404, body: 'not found' }); }
          });
        }
      } });
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    await page.evaluate(() => {
      const proto = WebGL2RenderingContext.prototype, draw = proto.drawElements;
      proto.drawElements = function (...args) {
        if (/** @type {any} */ (window).__hideRings) {
          const p = this.getParameter(this.CURRENT_PROGRAM);
          if (p && this.getUniformLocation(p, 'uFlat')) return;
        }
        return draw.apply(this, args);
      };
    });
    await page.evaluate(async (d) => (await import('./js/clock.js')).setAppTime(new Date(d)), DATE);
    await page.waitForTimeout(1500);
    const g = await page.evaluate(async (d) => {
      const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(d));
      return { pos: ss.positionsM, rot: ss.rotations };
    }, DATE);
    // The clock is set again with every view (it runs on in real time; Saturn turns 0.01 degrees a second).
    const setView = async (focus, eyeDir, dist) => {
      await page.evaluate(async (d) => (await import('./js/clock.js')).setAppTime(new Date(d)), DATE);
      await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v),
        { focus, logD: Math.log10(dist), yaw: Math.atan2(eyeDir[1], eyeDir[0]), pitch: Math.asin(Math.max(-1, Math.min(1, eyeDir[2]))) });
      await page.waitForTimeout(250);
    };
    const read = async (hide = false) => {
      const r = await page.evaluate(async (o) => {
        /** @type {any} */ (window).__hideRings = o;
        const img = (await import('./js/universe/mode.js')).universeReadPixels(null);
        /** @type {any} */ (window).__hideRings = false;
        return img;
      }, hide);
      return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
    };
    const project = (p) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), p);
    return { ctx, page, requests, g, setView, read, project };
  };

  /** The views of one page: the lit face from above (a sweep across the ring at one ansa) and the globe from under the rings. */
  const views = async (m, label) => {
    const sat = m.g.pos.saturn, rot = m.g.rot.saturn;
    const n = [rot[6], rot[7], rot[8]], s = unit(sub(m.g.pos.sun, sat)), sn = dot(s, n);
    const e1p = unit(s.map((x, k) => x - sn * n[k])), e2 = cross(n, e1p), nLit = n.map((x) => x * Math.sign(sn));
    const dir = (el, az) => { const a = el * Math.PI / 180, z = az * Math.PI / 180; return [0, 1, 2].map((k) => Math.cos(a) * (Math.cos(z) * e1p[k] + Math.sin(z) * e2[k]) + Math.sin(a) * nLit[k]); };
    const ring = (rKm, deg) => { const t = deg * Math.PI / 180; return sat.map((x, k) => x + rKm * 1000 * (Math.cos(t) * e1p[k] + Math.sin(t) * e2[k])); };
    await m.setView(sat, dir(30, 60), 7 * A);
    // The profile (when listed) is asked for now that Saturn is approached; wait for it before reading.
    if (label === 'fixture') {
      for (let i = 0; i < 60 && (await universeDebug(m.page)).layers.rings?.profile !== 'measured'; i++) await m.page.waitForTimeout(250);
      await m.setView(sat, dir(30, 60), 7 * A);
    }
    const lit = await m.read(), bare = await m.read(true);
    await shoot(`${label}-whole`, lit);
    // The sweep: the light the rings add at radius r, at the ansa 90 degrees from the eye's azimuth (sky behind it).
    const sweep = [];
    for (let rKm = 70000; rKm <= 139000; rKm += 250) {
      const p = await m.project(ring(rKm, -30));
      sweep.push({ rKm, add: px(lit, p) - px(bare, p), sky: px(bare, p) });
    }
    // The globe from under the rings: points whose ray toward the Sun crosses the ring plane at a given radius.
    const sv = dir(-20, 40);
    await m.setView(sat, sv, 3.6 * A);
    const withR = await m.read(), noR = await m.read(true);
    await shoot(`${label}-globe`, withR);
    const toW = (v) => [0, 1, 2].map((i) => rot[i] * v[0] + rot[3 + i] * v[1] + rot[6 + i] * v[2]);
    const eb = [0, 1, 2].map((i) => rot[3 * i] * sv[0] + rot[3 * i + 1] * sv[1] + rot[3 * i + 2] * sv[2]);
    const sunB = [0, 1, 2].map((i) => rot[3 * i] * s[0] + rot[3 * i + 1] * s[1] + rot[3 * i + 2] * s[2]);
    const step = -0.0002 * Math.sign(sunB[2]);
    const globeAt = (rA, phiOff) => {
      const phi = Math.atan2(eb[1], eb[0]) + phiOff;
      for (let lat = step; Math.abs(lat) < 1.5; lat += step) {
        const pt = [Math.cos(lat) * Math.cos(phi), Math.cos(lat) * Math.sin(phi), Q * Math.sin(lat)], t = -pt[2] / sunB[2];
        if (Math.hypot(pt[0] + t * sunB[0], pt[1] + t * sunB[1]) >= rA) return pt;
      }
      return null;
    };
    const shadow = [];
    for (const off of [-0.6, -0.4, -0.2, 0, 0.2]) {
      const at = async (rKm) => {
        const pt = globeAt(rKm / 60268, off);
        if (!pt) return null;
        const p = await m.project(sat.map((x, k) => x + A * toW(pt)[k]));
        const a = px(withR, p, 1), b = px(noR, p, 1);
        return Math.abs(a - b) > 2 ? null : { p, v: b };   // covered by the rings in front: not a reading of the shadow
      };
      const gap = await at(105000), band = await at(81000), cas = await at((117507 + 122340) / 2), b = await at(100000);
      if (gap && band && cas && b && cas.v > 20) shadow.push({ off, gap: gap.v, band: band.v, cas: cas.v, b: b.v });
    }
    return { sweep, shadow, whole: lit, globe: withR };
  };
  const at = (sw, km) => sw.reduce((best, x) => (Math.abs(x.rKm - km) < Math.abs(best.rKm - km) ? x : best)).add;
  const mean = (sw, lo, hi) => { const xs = sw.filter((x) => x.rKm >= lo && x.rKm <= hi).map((x) => x.add); return xs.reduce((a, b) => a + b, 0) / xs.length; };

  // 1. Without the layer: today's rings (the illustrative profile), the same pixels as the previous build's.
  const absentPage = await open({ withLayer: false, fromGit: false });
  let absent;
  try {
    absent = await views(absentPage, 'absent');
    const d = await universeDebug(absentPage.page);
    assert(d.layers.rings?.profile === 'illustrative' && absentPage.requests.length === 0, `no layer: the illustrative profile: ${JSON.stringify(d.layers.rings)}`);
    assert(absentPage.page.__errors.length === 0, `page errors: ${absentPage.page.__errors.join('; ')}`);
  } finally { await absentPage.ctx.close(); }
  if (gitOk) {
    const prevPage = await open({ withLayer: false, fromGit: true });
    try {
      const prev = await views(prevPage, 'previous');
      for (const [k, a, b] of [['whole', absent.whole, prev.whole], ['globe', absent.globe, prev.globe]]) {
        let diff = 0, max = 0, over = 0;
        for (let i = 0; i < a.data.length; i++) { const x = Math.abs(a.data[i] - b.data[i]); if (x) diff++; if (x > 2) over++; max = Math.max(max, x); }
        console.log(`      no layer, ${k}: ${diff} bytes differ from ${ref}'s (largest ${max}; ${over} by more than 2)`);
        // Two loads of one build differ by 1 here and there, and by a few levels at a handful of isolated points (the
        // clock runs on between the reads: points in the sky move; Chromium, 5 Dec 2026: 12 bytes over 2, largest 6).
        assert(over <= 60 && max <= 12, `without the layer the rings are drawn as before (${k}): ${diff} bytes differ, ${over} by more than 2, by up to ${max}`);
      }
    } finally { await prevPage.ctx.close(); }
  } else console.log(`      no layer against the previous build: not checked (no git or no ${ref} here)`);

  // 2. With the layer: not asked for at first open, loaded on approach, drawn by the rings and their shadow.
  const m = await open({ withLayer: true, fromGit: false });
  try {
    assert(m.requests.length === 0, `first open asks for no ring profile: ${m.requests}`);
    assert((await universeDebug(m.page)).layers.rings?.profile === 'illustrative', 'before the approach: the illustrative profile');
    const fx = await views(m, 'fixture');
    const d = await universeDebug(m.page);
    console.log(`      fixture: ${m.requests.length} request(s) for the profile; rings ${JSON.stringify(d.layers.rings)}`);
    assert(m.requests.length === 1 && d.layers.rings?.profile === 'measured', `the profile loads once Saturn is approached: ${m.requests.length} ${JSON.stringify(d.layers.rings)}`);
    const row = (sw) => sw.filter((x, i) => i % 8 === 0).map((x) => `${(x.rKm / 1000).toFixed(0)}k:${x.add.toFixed(0)}`).join(' ');
    console.log(`      across the ring, the light the rings add (before): ${row(absent.sweep)}`);
    console.log(`      across the ring, the light the rings add (fixture): ${row(fx.sweep)}`);
    const band = { before: at(absent.sweep, 81000), after: at(fx.sweep, 81000) }, gap = { before: at(absent.sweep, 105000), after: at(fx.sweep, 105000) };
    const cRing = { before: mean(absent.sweep, 76000, 79000), after: mean(fx.sweep, 76000, 79000) };
    console.log(`      the band at 81,000 km: ${band.before.toFixed(1)} before, ${band.after.toFixed(1)} with the fixture (the C ring beside it ${cRing.after.toFixed(1)}); the gap at 105,000 km: ${gap.before.toFixed(1)} before, ${gap.after.toFixed(1)} with the fixture`);
    assert(fx.sweep.filter((x) => x.rKm >= 80000 && x.rKm <= 106000).every((x) => x.sky < 12), 'the sweep is read against the sky');
    assert(band.after > band.before + 20 && band.after > 2.5 * cRing.after, `an opaque band where the fixture is opaque: ${band.after} against ${band.before} before and ${cRing.after} beside it`);
    assert(gap.before > 30 && gap.after < 0.15 * gap.before && gap.after < 4, `a gap where the fixture has one: ${gap.after} against ${gap.before} before`);
    // The shadow on the globe follows: under the gap lit like under the Cassini Division, under the band dark.
    for (const [k, list] of [['before', absent.shadow], ['fixture', fx.shadow]]) {
      console.log(`      ring shadow on the globe (${k}): ${list.map((x) => `off ${x.off}: gap ${x.gap.toFixed(0)}, band ${x.band.toFixed(0)}, B ${x.b.toFixed(0)}, Cassini ${x.cas.toFixed(0)}`).join('; ')}`);
    }
    assert(absent.shadow.length >= 1 && fx.shadow.length >= 1, 'globe points under the rings\' shadow were in view');
    assert(absent.shadow.every((x) => x.gap < 0.6 * x.cas && x.band > 0.6 * x.cas), 'before: dark under the B ring (105,000 km), lit under the thin C ring (81,000 km)');
    assert(fx.shadow.every((x) => x.gap > 0.8 * x.cas && x.band < 0.4 * x.cas && x.b < 0.6 * x.cas), 'with the fixture: lit under its gap, dark under its band, dark under its B ring');
    // The same points of the globe, before and with the fixture.
    const pairs = fx.shadow.map((x) => [x, absent.shadow.find((y) => y.off === x.off)]).filter(([, y]) => y);
    assert(pairs.length >= 1 && pairs.every(([x, y]) => x.gap > 4 * y.gap && x.band < 0.25 * y.band && Math.abs(x.cas - y.cas) <= 3),
      `the shadow follows the profile at the same points: ${JSON.stringify(pairs)}`);
    // The card: the optical depth real, the colour illustrative; under "Real data only" the simulated detail left out.
    await m.page.evaluate(async () => (await import('./js/universe/mode.js')).universeSetRealOnly(true));
    const d2 = await universeDebug(m.page);
    assert(d2.layers.rings?.detail === 0 && d2.layers.rings?.profile === 'measured', `Real data only: no simulated detail, the measured profile stays: ${JSON.stringify(d2.layers.rings)}`);
    // Saturn's name on the map at the Solar System's scale; a tap opens its card.
    await m.page.evaluate(async () => (await import('./js/universe/mode.js')).universeSetView({ focus: [0, 0, 0], logD: 12.6, yaw: 0.6, pitch: 0.3 }));
    let mark = null;
    for (let i = 0; i < 40 && !mark; i++) {
      mark = (await universeDebug(m.page)).marks.find((k) => k.id === 'body:saturn') ?? null;
      if (!mark) await m.page.waitForTimeout(250);
    }
    if (mark) {
      const o = await m.page.evaluate(() => { const b = document.getElementById('cosmos-canvas').getBoundingClientRect(); return { x: b.left, y: b.top }; });
      await m.page.mouse.click(mark.x + o.x + 2, mark.y + o.y);
      let card = (await universeDebug(m.page)).card;
      for (let i = 0; i < 20 && !card.open; i++) { await m.page.waitForTimeout(100); card = (await universeDebug(m.page)).card; }
      console.log(`      Saturn's card: ${card.text.slice(card.text.indexOf('Rings:'), card.text.indexOf('Rings:') + 220)}`);
      assert(card.open && card.id === 'body:saturn' && card.text.includes(R.RINGS_CARD_NOTE_MEASURED) && card.text.includes(R.RINGS_DETAIL_NOTE_REAL_ONLY),
        `the card: the measured profile, the colour illustrative, the detail left out under Real data only: ${card.text}`);
    } else {
      throw new Error('Saturn\'s mark was not shown at the solar-system view: the card could not be opened');
    }
    assert(m.page.__errors.length === 0, `page errors: ${m.page.__errors.join('; ')}`);
  } finally { await m.ctx.close(); }
});

await scenario('universe map: the planets\' moons: the Galilean four in a line through Jupiter at their distances, Titan\'s from Saturn, a tap opens Io\'s card, nothing of any moon in the overview; pictures of every system', async () => {
  const W = 900, H = 700, DATE = '2026-12-05T00:00:00Z';
  const sub = (a, b) => a.map((x, k) => x - b[k]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = (a) => { const n = Math.hypot(...a); return a.map((x) => x / n); };
  const shots = process.env.MOONS_SHOTS;
  const crc = (buf) => { const x = Buffer.alloc(4); x.writeUInt32BE(zlib.crc32(buf) >>> 0); return x; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
  const shoot = async (name, img) => {
    if (!shots) return;
    await mkdir(shots, { recursive: true });
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const raw = Buffer.alloc((img.w * 4 + 1) * img.h);
    for (let y = 0; y < img.h; y++) img.data.copy(raw, y * (img.w * 4 + 1) + 1, y * img.w * 4, (y + 1) * img.w * 4);
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) raw[y * (img.w * 4 + 1) + 1 + x * 4 + 3] = 255;
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    await (await import('node:fs/promises')).writeFile(path.join(shots, `moons-${name}-${ENGINE}.png`), png);
  };
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: W, height: H }, deviceScaleFactor: 1, beforeGoto: routeUniverseFixture });
  try {
    await cosmosOn(page);
    await page.evaluate(() => document.querySelector('#cosmos-legend .legend-close')?.click());
    await page.evaluate(async (d) => (await import('./js/clock.js')).setAppTime(new Date(d)), DATE);
    const g = await page.evaluate(async (d) => {
      const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(d));
      return { pos: ss.positionsM, rot: ss.rotations, moonRot: ss.moons.rotations };
    }, DATE);
    const P = g.pos;
    const setView = async (focus, eyeDir, dist) => {
      await page.evaluate(async (v) => (await import('./js/universe/mode.js')).universeSetView(v),
        { focus, logD: Math.log10(dist), yaw: Math.atan2(eyeDir[1], eyeDir[0]), pitch: Math.asin(Math.max(-1, Math.min(1, eyeDir[2]))) });
      await page.waitForTimeout(250);
      return universeDebug(page);
    };
    const read = async () => { const r = await page.evaluate(async () => (await import('./js/universe/mode.js')).universeReadPixels(null)); return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') }; };
    const project = (p) => page.evaluate(async (q) => (await import('./js/universe/mode.js')).universeProject(q), p);
    const peak = (img, p, r = 2) => {
      let best = 0;
      for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
        const x = Math.round(p.x) + i, y = Math.round(p.y) + j;
        if (x < 0 || y < 0 || x >= img.w || y >= img.h) continue;
        const q = (y * img.w + x) * 4;
        best = Math.max(best, img.data[q] + img.data[q + 1] + img.data[q + 2]);
      }
      return best;
    };
    const distFor = (R, rPx) => R / Math.tan(rPx / (H / 2) * Math.tan(20 * Math.PI / 180));
    const MOON_NAMES = ['Io', 'Europa', 'Ganymede', 'Callisto', 'Titan', 'Mimas', 'Triton', 'Charon', 'Phobos', 'Deimos', 'Oberon', 'Titania'];

    // 1. The overview (the ladder's Solar System rung, focus the Sun): no moon drawn, named or even looked at.
    let d = await setView(P.sun, unit([0.5, 0.6, 0.5]), 10 ** 12.85);
    const bodies = d.layers.bodies;
    assert(bodies.drawn === 11 && bodies.moons.parents.length === 0 && bodies.moons.globes.length === 0 && bodies.moons.orbits.length === 0 && bodies.moons.drawn === 0,
      `nothing of any moon in the overview: ${JSON.stringify(bodies.moons)}, drawn ${bodies.drawn}`);
    assert(!d.marks.some((m) => MOON_NAMES.includes(m.name)), `no moon named in the overview: ${d.marks.map((m) => m.name)}`);
    assert(bodies.moons.orbitsBuilt === 20, 'the orbits are uploaded once, small');

    // 2. Jupiter seen from Earth: the Galilean moons on a line through it, each at its distance in Jupiter radii.
    const J = P.jupiter, RJ = 71492e3, fromEarth = unit(sub([0, 0, 0], J));
    d = await setView(J, fromEarth, distFor(1.95e9, 0.85 * H / 2));
    const jp = await project(J);
    const want = { io: 5.9, europa: 9.39, ganymede: 14.97, callisto: 26.33 };   // a / Jupiter's equatorial radius (moons.js; JPL's a)
    const pts = {};
    for (const id of Object.keys(want)) {
      const rJ = Math.hypot(...sub(P[id], J)) / RJ;
      assert(Math.abs(rJ / want[id] - 1) < 0.02, `${id} at ${rJ.toFixed(2)} Jupiter radii (about ${want[id]})`);
      pts[id] = await project(P[id]);
    }
    // The line: through Jupiter along the mean of the moons' directions on screen (each sign-folded); every moon within
    // 8% of its distance from Jupiter off it (the orbits are seen within a few degrees of edge-on from Earth).
    const dirs = Object.values(pts).map((p) => unit([p.x - jp.x, p.y - jp.y, 0]));
    const ref = dirs.reduce((s, v) => { const k = Math.sign(dot(v, dirs[3])) || 1; return s.map((x, i) => x + k * v[i]); }, [0, 0, 0]);
    const axis = unit(ref);
    const offs = Object.entries(pts).map(([id, p]) => {
      const v = [p.x - jp.x, p.y - jp.y, 0], along = Math.abs(dot(v, axis)), across = Math.abs(v[0] * axis[1] - v[1] * axis[0]);
      return { id, along, across, ratio: across / Math.max(along, 1e-9) };
    });
    console.log(`      Galilean moons on screen from Earth's side (px from Jupiter, along / across the line): ${offs.map((o) => `${o.id} ${o.along.toFixed(0)}/${o.across.toFixed(1)}`).join(', ')}`);
    for (const o of offs) assert(o.ratio < 0.08 || o.along < 4, `${o.id} sits on the line through Jupiter: ${o.across.toFixed(1)} px off at ${o.along.toFixed(0)} px`);
    d = await universeDebug(page);
    assert(JSON.stringify(d.layers.bodies.moons.parents) === '["jupiter"]' && d.layers.bodies.moons.drawn === 4, `Jupiter's four drawn: ${JSON.stringify(d.layers.bodies.moons)}`);
    const img = await read();
    const sky = peak(img, { x: 30, y: 30 });
    const jPx = RJ / Math.hypot(...J) * (H / 2) / Math.tan(20 * Math.PI / 180) * (Math.hypot(...J) / distFor(1.95e9, 0.85 * H / 2));
    for (const [id, p] of Object.entries(pts)) {
      // A moon passing in front of or behind the disc is not a point against the sky: not judged here.
      if (offs.find((o) => o.id === id).along < 1.5 * jPx) { console.log(`      ${id} is over Jupiter's disc on this date: not judged as a point`); continue; }
      const v = peak(img, p);
      assert(v > sky + 30, `${id} is a visible point: ${v} against the sky ${sky}`);
      assert(v <= peak(img, jp, 1) + 1, `${id} does not outshine Jupiter`);
    }
    // ... and does not flicker: a small move of the view keeps every moon lit.
    await setView(J, unit(fromEarth.map((x, k) => x + [0.0004, -0.0003, 0.0002][k])), distFor(1.95e9, 0.85 * H / 2) * 1.003);
    const img2 = await read();
    for (const id of Object.keys(want)) assert(peak(img2, await project(P[id])) > sky + 30, `${id} still lit after a small move`);

    // 3. Titan's distance from Saturn, and Saturn's moons drawn when Saturn is approached.
    const S = P.saturn, RS = 60268e3;
    const titanRs = Math.hypot(...sub(P.titan, S)) / RS;
    assert(Math.abs(titanRs / 20.27 - 1) < 0.035, `Titan ${titanRs.toFixed(2)} Saturn radii from Saturn (about 20.3)`);
    const sPole = [g.rot.saturn[6], g.rot.saturn[7], g.rot.saturn[8]];
    const sunSide = Math.sign(dot(unit(sub(P.sun, S)), sPole)) || 1;   // the rings' lit face (the Sun is 8.6 degrees south of them on this date)
    const sunDir = unit(sub(P.sun, S));   // seen from near the Sun's side, so the globe shows lit
    d = await setView(S, unit(sunDir.map((x, k) => 0.85 * x + 0.5 * sunSide * sPole[k])), distFor(6.2e8, 0.9 * H / 2));
    assert(JSON.stringify(d.layers.bodies.moons.parents) === '["saturn"]' && d.layers.bodies.moons.globes.length === 7, `Saturn's seven: ${JSON.stringify(d.layers.bodies.moons)}`);
    assert(d.layers.bodies.moons.orbits.some((o) => o.id === 'titan'), 'Titan\'s orbit line shows');
    await shoot('saturn-system', await read());

    // 4. A tap on Io (named once Jupiter is near) opens its card: Moon of Jupiter, modelled, how close to Horizons.
    d = await setView(J, unit(fromEarth.map((x, k) => 0.9 * x + 0.3 * [g.rot.jupiter[6], g.rot.jupiter[7], g.rot.jupiter[8]][k])), distFor(1.95e9, 0.85 * H / 2));
    await shoot('jupiter-four', await read());
    const io = d.marks.find((m) => m.id === 'body:io');
    assert(io, `Io is named near Jupiter: ${d.marks.map((m) => m.name)}`);
    const rect = await page.evaluate(() => { const r = document.getElementById('cosmos-canvas').getBoundingClientRect(); return { x: r.left, y: r.top }; });
    await page.mouse.click(rect.x + io.x, rect.y + io.y);
    d = await universeDebug(page);
    assert(d.card.open && d.card.id === 'body:io' && d.card.title === 'Io', `the tap opens Io's card: ${JSON.stringify(d.card)}`);
    for (const want2 of ['Moon of Jupiter', 'Radius: 1,821 km.', 'Jupiter radii', 'Position approximate: from mean orbital elements fitted to NASA JPL Horizons, within 0.6 degrees', 'surface not drawn yet', 'eclipsed by nothing', 'Modelled']) {
      assert(d.card.text.includes(want2), `Io's card says "${want2}": ${d.card.text}`);
    }
    assert(!/discover/i.test(d.card.text), 'no unsourced discovery line');
    await page.keyboard.press('Escape');

    // 5. Pictures (MOONS_SHOTS): every system, and a close-up of Io at three radii, lit from the Sun's side.
    const view = async (name, focus, eye, dist) => { await setView(focus, eye, dist); await shoot(name, await read()); return universeDebug(page); };
    const poleOf = (id) => [g.rot[id][6], g.rot[id][7], g.rot[id][8]];
    const towards = (id, k, pole) => unit(unit(sub([0, 0, 0], P[id])).map((x, i) => x + k * pole[i]));
    d = await view('uranus-tilted', P.uranus, towards('uranus', 0.3, poleOf('uranus')), distFor(6.2e8, 0.9 * H / 2));
    assert(d.layers.bodies.moons.globes.length === 5, `Uranus's five: ${JSON.stringify(d.layers.bodies.moons)}`);
    d = await view('neptune-triton', P.neptune, towards('neptune', 0.5, poleOf('neptune')), distFor(3.8e8, 0.9 * H / 2));
    assert(d.layers.bodies.moons.globes.length === 1, 'Triton');
    d = await view('mars-phobos-deimos', P.mars, towards('mars', 0.5, poleOf('mars')), distFor(2.5e7, 0.9 * H / 2));
    assert(d.layers.bodies.moons.globes.length === 2, 'Phobos and Deimos');
    d = await view('pluto-charon', P.pluto, towards('pluto', 0.3, poleOf('pluto')), distFor(2.2e7, 0.9 * H / 2));
    assert(d.layers.bodies.moons.globes.length === 1, 'Charon');
    const toSun = unit(sub(P.sun, P.io));
    d = await view('io-closeup', P.io, unit(toSun.map((x, k) => x + 0.5 * fromEarth[k])), 3 * 1829.4e3);
    const ioG = d.layers.bodies.moons.globes.find((x) => x.id === 'io');
    assert(ioG && ioG.truePx > 50 && ioG.light === 1, `Io close up is a globe of its true size: ${JSON.stringify(ioG)}`);
    const close = await read(), centre = peak(close, { x: W / 2, y: H / 2 }, 1);
    assert(centre > 60, `Io's lit face at the centre: ${centre}`);
  } finally {
    await ctx.close();
  }
});

// Venus (bodies.js SURFACE_VIEWS, VENUS_DECK; layers/bodies.js; mode.js card switch), on the fixture
// tests/fixtures/universe-tiles/venus (make_planets.py: a MADE-UP grey picture, NOT a map, east-positive and centred on
// 60 E like the Magellan mosaic, cut by the real builder; a white disc at 100 E 20 N; a black strip 200-215 E, unimaged).
// Read from the drawing buffer (universeReadPixels). By default the cloud deck: pale yellow-white, nearly featureless,
// the white disc not drawn, and no tile asked for even close up. The card's switch ("Clouds" / "Surface (radar)", a group
// of toggle buttons, by keyboard) shows the tiles: the disc's centre where universeProject puts its point (so neither
// mirrored nor off-centre); the unimaged strip a neutral grey; the card says radar. The choice survives reselecting Venus;
// "Real data only" leaves out the deck's simulated streaks. VENUS_SHOTS=<folder> writes the pictures.
await scenario('universe map: Venus: its cloud deck by default (no tile asked for), the card\'s switch shows the radar surface tiles the right way round with unimaged grey, the card says radar, the choice kept; Real data only drops the deck\'s simulated streaks', async () => {
  const tilesDir = path.join(ROOT, 'tests/fixtures/universe-tiles');
  /** @type {string[]} */ const tileRequests = [];
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
  try {
    await ctx.route('**/map-lab.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="css/style.css"><body style="margin:0;background:#000"><div id="toast-container"></div>' }));
    await routeUniverseFixture(ctx);
    const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
    meta.tiles = JSON.parse(await readFile(path.join(tilesDir, 'meta-tiles-venus.json'), 'utf8')).tiles;
    const metaBody = JSON.stringify(meta);
    await ctx.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
    ctx.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/universe/tiles/')) tileRequests.push(p); });
    await ctx.route((url) => url.pathname.startsWith('/universe/tiles/'), async (route) => {
      const rel = new URL(route.request().url()).pathname.slice('/universe/tiles/'.length);
      try {
        await route.fulfill({ body: await readFile(path.join(tilesDir, rel)), contentType: rel.endsWith('.json') ? 'application/json' : 'image/jpeg' });
      } catch (err) { await route.fulfill({ status: 404, body: 'not found' }).catch(() => {}); }
    });
    const page = await ctx.newPage();
    lastPage = page;
    page.__errors = [];
    page.on('pageerror', (e) => page.__errors.push(e.message));
    await page.goto(`${baseURL}/map-lab.html`);
    await page.evaluate(async () => { window.__map = await import('./js/universe/mode.js'); await window.__map.setUniverseMap(true); });
    const debug = () => page.evaluate(() => window.__map.universeDebug());
    for (let i = 0; i < 80 && !(await debug()).data?.totalBytes; i++) await page.waitForTimeout(125);
    await page.waitForTimeout(1000);
    assert(tileRequests.length === 0, `first open asks for no tile: ${tileRequests.join(', ')}`);
    const tiles = async () => (await debug()).layers.bodies.tiles;
    const settled = (x) => x.bodies.venus === 'ready' && x.frame.patches > 0 && x.frame.own === x.frame.patches && x.frame.fading === 0 && x.inFlight === 0;
    const until = async (what, ok) => {
      let t;
      for (let i = 0; i < 200; i++) { t = await tiles(); if (ok(t)) return t; await page.waitForTimeout(125); }
      throw new Error(`${what}: ${JSON.stringify(t)}`);
    };
    const read = async () => {
      const r = await page.evaluate(() => window.__map.universeReadPixels(null));
      return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
    };
    const px = (img, x, y) => { const q = (Math.round(y) * img.w + Math.round(x)) * 4; return [img.data[q], img.data[q + 1], img.data[q + 2]]; };
    const lum = (p) => 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
    const shots = process.env.VENUS_SHOTS;
    const shoot = async (name, img) => {
      if (!shots) return;
      const raw = Buffer.alloc((img.w * 3 + 1) * img.h);
      for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) for (let k = 0; k < 3; k++) raw[y * (img.w * 3 + 1) + 1 + 3 * x + k] = img.data[4 * (y * img.w + x) + k];
      const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
      const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 2;
      await mkdir(shots, { recursive: true });
      const { writeFile } = await import('node:fs/promises');
      await writeFile(path.join(shots, `venus-${name}-${ENGINE}.png`), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
    };
    const dirBody = (lon, lat) => { const a = lon * Math.PI / 180, b = lat * Math.PI / 180; return [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)]; };
    const litAt = (d, minElev, startMs, stepMs, n) => page.evaluate(async ({ d, minElev, startMs, stepMs, n }) => {
      const { solarSystemAt } = await import('./js/universe/solarsystem.js');
      for (let k = 0; k < n; k++) {
        const date = new Date(startMs + k * stepMs), ss = solarSystemAt(date), m = ss.rotations.venus, at = ss.positionsM.venus, sun = ss.positionsM.sun;
        const w = [0, 1, 2].map((i) => m[i] * d[0] + m[3 + i] * d[1] + m[6 + i] * d[2]);
        const s = [0, 1, 2].map((i) => sun[i] - at[i]), nn = Math.hypot(...s);
        const elev = Math.asin((w[0] * s[0] + w[1] * s[1] + w[2] * s[2]) / nn) * 180 / Math.PI;
        if (elev > minElev) return { date: date.toISOString(), elev, at, rot: Array.from(m) };
      }
      return null;
    }, { d, minElev, startMs, stepMs, n });
    const toW = (rot, v) => [0, 1, 2].map((i) => rot[i] * v[0] + rot[3 + i] * v[1] + rot[6 + i] * v[2]);
    const project = (p) => page.evaluate((q) => window.__map.universeProject(q), p);
    const look = async (found, eyeDir, dist) => {
      await page.evaluate(async (t) => (await import('./js/clock.js')).setAppTime(new Date(t)), found.date);
      await page.evaluate((v) => window.__map.universeSetView(v), { focus: found.at, logD: Math.log10(dist), yaw: Math.atan2(eyeDir[1], eyeDir[0]), pitch: Math.asin(eyeDir[2]) });
      await page.waitForTimeout(300);
    };
    const R = 6051.8e3;
    const MARK = dirBody(100, 20);
    const found = await litAt(MARK, 60, Date.UTC(2025, 0, 1), 86400e3, 250);
    assert(found, 'a day with the Sun high over the white disc');
    const markW = toW(found.rot, MARK);
    const markAt = async () => project(markW.map((x, i) => found.at[i] + x * R));
    const whiteNear = (img, P, half) => {
      let sx = 0, sy = 0, n = 0;
      for (let y = Math.round(P.y - half); y <= P.y + half; y++) for (let x = Math.round(P.x - half); x <= P.x + half; x++) {
        if (x < 0 || y < 0 || x >= img.w || y >= img.h) continue;
        const [r, g, b] = px(img, x, y);
        if (b > 150 && b > 0.9 * r && g > 0.9 * r) { sx += x; sy += y; n++; }
      }
      return { n, cx: sx / n, cy: sy / n };
    };

    // 1. Close to Venus, over the disc: the cloud deck, no tile asked for.
    await look(found, markW, 2.4 * R);
    await page.waitForTimeout(800);
    let d = await debug();
    assert(d.layers.bodies.views.venus === 'clouds', `clouds by default: ${JSON.stringify(d.layers.bodies.views)}`);
    assert(tileRequests.length === 0, `no tile asked for while the clouds are shown, even close: ${tileRequests.join(', ')}`);
    let img = await read();
    await shoot('clouds', img);
    const P = await markAt(), C = await project(found.at);
    const deck = px(img, C.x, C.y);
    console.log(`      Venus cloud deck at the centre ${deck}, at the disc's place ${px(img, P.x, P.y)}`);
    assert(deck[0] >= deck[1] && deck[1] >= deck[2] && deck[2] > 0.6 * deck[0] && lum(deck) > 120, `pale yellow-white: ${deck}`);
    assert(whiteNear(img, P, 60).n < 20, 'the radar map\'s white disc is not drawn under the clouds');
    // Nearly featureless: around the disc's place the deck varies by a few per cent at most.
    const ring = [];
    for (let k = 0; k < 16; k++) { const a = k * Math.PI / 8; ring.push(lum(px(img, P.x + 50 * Math.cos(a), P.y + 50 * Math.sin(a)))); }
    const spread = (Math.max(...ring) - Math.min(...ring)) / (ring.reduce((x, y) => x + y, 0) / ring.length);
    console.log(`      deck spread over a 50 px ring: ${(100 * spread).toFixed(1)}%`);
    assert(spread < 0.2, `nearly featureless: ${spread}`);

    // 2. The card: a tap on Venus's name; its switch, by keyboard.
    // Its name is shown from a little farther (a globe filling the view carries no label).
    let venusMark = null;
    for (const k of [20, 60, 200, 600]) { await look(found, markW, k * R); d = await debug(); venusMark = d.marks.find((m) => m.id === 'body:venus'); if (venusMark) break; }
    assert(venusMark, `Venus is named: ${d.marks.map((m) => m.id).slice(0, 12)}`);
    const rect = await page.evaluate(() => { const r = document.getElementById('cosmos-canvas').getBoundingClientRect(); return { x: r.left, y: r.top }; });
    await page.mouse.click(rect.x + venusMark.x, rect.y + venusMark.y);
    d = await debug();
    assert(d.card.open && d.card.id === 'body:venus', `Venus's card: ${JSON.stringify(d.card)}`);
    assert(JSON.stringify(d.card.views) === JSON.stringify([{ view: 'clouds', label: 'Clouds', pressed: true }, { view: 'surface', label: 'Surface (radar)', pressed: false }]), `the switch: ${JSON.stringify(d.card.views)}`);
    assert(d.card.viewsLabel === 'What Venus\'s globe shows', d.card.viewsLabel);
    for (const want of ['cloud deck, as the eye would see it', 'SIMULATED', 'Surface (radar)', 'radar map']) assert(d.card.text.includes(want), `the card says "${want}": ${d.card.text}`);
    const role = await page.evaluate(() => document.querySelector('#universe-card .card-views')?.getAttribute('role'));
    assert(role === 'group', 'a group of toggle buttons');
    await page.focus('#universe-card button.card-view[data-view="surface"]');
    await page.keyboard.press('Enter');
    d = await debug();
    assert(d.card.views[1].pressed && !d.card.views[0].pressed && d.surfaceViews.venus === 'surface', `switched by keyboard: ${JSON.stringify(d.card.views)}`);
    assert(await page.evaluate(() => document.activeElement?.dataset?.view) === 'surface', 'the focus stays on the button used');
    for (const want of ['Showing the surface', 'RADAR brightness map', 'not what the eye sees', 'false colour', 'radar map']) assert(d.card.text.includes(want), `the card says "${want}": ${d.card.text}`);

    // 3. The surface: tiles, the white disc where universeProject puts its point.
    await look(found, markW, 2.4 * R);
    await until('Venus\'s tiles', settled);
    img = await read();
    await shoot('surface-fixture', img);
    const P2 = await markAt();
    const w = whiteNear(img, P2, 90);
    assert(w.n > 200, `the white disc is drawn near its place: ${w.n} px`);
    const off = Math.hypot(w.cx - P2.x, w.cy - P2.y);
    // Where a mirrored map (east read as west) or a map taken as centred on 0 would have put it.
    const Pm = await project(toW(found.rot, dirBody(-100, 20)).map((x, i) => found.at[i] + x * R));
    console.log(`      Venus surface (fixture): white disc ${w.n} px, centre ${off.toFixed(2)} px from universeProject's (100 E, 20 N); a mirrored map's place ${Pm ? Math.hypot(Pm.x - P2.x, Pm.y - P2.y).toFixed(0) : 'behind'} px away`);
    assert(off < 2.5, `the disc sits on its point: ${off.toFixed(2)} px off`);
    // The card with the surface shown (its map's own line now that the tiles are in).
    if (shots) { await mkdir(shots, { recursive: true }); await page.locator('#universe-card').screenshot({ path: path.join(shots, `venus-card-switch-${ENGINE}.png`) }); }

    // 4. The unimaged strip (200-215 E): a neutral grey, not black.
    const GAP = dirBody(207.5, 0);
    const gf = await litAt(GAP, 50, Date.UTC(2025, 0, 1), 86400e3, 250);
    assert(gf, 'a day with the strip lit');
    const gW = toW(gf.rot, GAP);
    await look(gf, gW, 2.4 * R);
    await until('Venus\'s tiles over the strip', settled);
    img = await read();
    await shoot('surface-unimaged', img);
    const gp = await project(gW.map((x, i) => gf.at[i] + x * R)), side = await project(toW(gf.rot, dirBody(190, 0)).map((x, i) => gf.at[i] + x * R));
    const hole = px(img, gp.x, gp.y), ground = px(img, side.x, side.y);
    const t = await tiles();
    console.log(`      Venus unimaged strip ${hole}, ground beside it ${ground}; patches with holes ${t.frame.holes}`);
    assert(t.frame.holes > 0, 'the tiles with holes are drawn as such');
    assert(Math.max(...hole) - Math.min(...hole) <= 10 && lum(hole) > 12, `neutral grey, not black: ${hole}`);

    // 5. Reselecting Venus keeps the choice; back to the clouds by a click; Real data only drops the streaks.
    await page.click('#universe-card .legend-close');
    d = await debug();
    assert(!d.card.open, 'closed');
    let vm2 = null;
    for (const k of [20, 60, 200, 600]) { await look(found, markW, k * R); d = await debug(); vm2 = d.marks.find((m) => m.id === 'body:venus'); if (vm2) break; }
    assert(vm2, 'Venus is named again');
    await page.mouse.click(rect.x + vm2.x, rect.y + vm2.y);
    d = await debug();
    assert(d.card.open && d.card.id === 'body:venus' && d.card.views[1].pressed, `reselected: the surface still shown: ${JSON.stringify(d.card.views)}`);
    await page.click('#universe-card button.card-view[data-view="clouds"]');
    const before = tileRequests.length;
    await look(found, markW, 2.4 * R);
    await page.waitForTimeout(500);
    img = await read();
    assert(whiteNear(img, await markAt(), 60).n < 20, 'clouds again: the disc gone');
    const deckSpread = async () => {
      const im = await read(), Q = await markAt(), v = [];
      for (let k = 0; k < 24; k++) { const a = k * Math.PI / 12; for (const r of [30, 60, 90]) v.push(lum(px(im, Q.x + r * Math.cos(a), Q.y + r * Math.sin(a)) )); }
      const m = v.reduce((x, y) => x + y, 0) / v.length;
      return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length) / m;
    };
    const withStreaks = await deckSpread();
    await page.evaluate(() => window.__map.universeSetRealOnly(true));
    await page.waitForTimeout(300);
    const realOnly = await deckSpread();
    img = await read();
    await shoot('clouds-real-only', img);
    d = await debug();
    console.log(`      deck spread: ${(100 * withStreaks).toFixed(2)}% with its simulated streaks, ${(100 * realOnly).toFixed(2)}% under Real data only`);
    assert(realOnly <= withStreaks + 0.002, 'Real data only: no streaks');
    assert(d.card.text.includes('Real data only: its simulated streaks are left out'), `the card says so: ${d.card.text}`);
    assert(d.card.views.length === 2, 'the real radar map stays offered under Real data only');
    await page.evaluate(() => window.__map.universeSetRealOnly(false));
    assert(tileRequests.length === before, 'nothing more asked for once the clouds are back');
    assert(tileRequests.every((p) => p.startsWith('/universe/tiles/venus/')) && tileRequests.filter((p) => p === '/universe/tiles/venus/index.json').length === 1, `only Venus's, its index once: ${tileRequests.slice(0, 4)}`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally { await ctx.close(); }
});

await scenario('universe map: the moons\' places as this engine computes them agree with JPL Horizons within each card\'s bound; Mimas\'s card says how close', async () => {
  // v168: moons.js's elements fitted to Horizons (run 47551622822); the fixture holds a subset of those places, the
  // card's bound (worstDeg) was measured over all of them. Computed by the page's own module, in this engine.
  const fx = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe-moons/horizons.json'), 'utf8'));
  const { ctx, page } = await newPage(browser, baseURL, { hash: '?universe=1', viewport: { width: 600, height: 400 }, deviceScaleFactor: 1, beforeGoto: routeUniverseFixture });
  try {
    const r = await page.evaluate(async (places) => {
      const M = await import('./js/universe/moons.js');
      const { bodyById } = await import('./js/universe/bodies.js');
      const out = {};
      for (const el of M.MOON_ELEMENTS) {
        let worst = 0, over = 0;
        for (const [jd, x, y, z] of places[el.id]) {
          const p = M.moonOffsetM(el, new Date((jd - 2451545.0) * 86400000 + Date.UTC(2000, 0, 1, 12) - 69184)).map((v) => v / 1000);
          const c = (p[0] * x + p[1] * y + p[2] * z) / Math.hypot(...p) / Math.hypot(x, y, z);
          const a = Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
          worst = Math.max(worst, a);
          if (a > el.worstDeg + 0.01) over++;
        }
        out[el.id] = { worst, over, bound: el.worstDeg };
      }
      const mimas = bodyById('mimas');
      return { out, card: M.moonCardNote(mimas, M.moonElementsById('mimas'), bodyById('saturn')) };
    }, fx.places);
    console.log(`      worst angle from Horizons on ${ENGINE}: ${Object.entries(r.out).map(([k, v]) => `${k} ${v.worst.toFixed(2)}`).join(', ')}`);
    for (const [id, v] of Object.entries(r.out)) assert(v.over === 0 && v.worst < 2, `${id}: ${v.worst.toFixed(3)} degrees from Horizons, card bound ${v.bound}`);
    assert(Object.keys(r.out).length === 20, 'all twenty moons');
    assert(/within 1\.1 degrees of Horizons' place 1990-2050, its resonant swing along the orbit included/.test(r.card), `Mimas's card: ${r.card}`);
    assert(!/to verify/.test(r.card), `nothing left to verify on Mimas's card: ${r.card}`);
    assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
  } finally { await ctx.close(); }
});

// The small whole Earth (STATUS "Next items" 3; bodystream.js tileMode, coarseShare; shaders/bodies.js uOver,
// TILE_TAPS_CHUNK). Below the close view's gate (TILE_START_PX) a whole Earth from COARSE_START_PX in radius streams
// its coarse levels (0-1) of colour, night lights and clouds, on the Earth tile fixture (tests/fixtures/universe-tiles/
// earth: make_earth.py's MADE-UP lights round real places, make_clouds.py's MADE-UP cloud discs; NOT real data). Read
// from the drawing buffer (universeReadPixels). At 19:00 UTC on 20 March 2025 (the Sun over 105 W), looking down on
// 10 E 25 N: a whole Earth 280 px across shows the fixture's DAY cloud disc (45 W 10 N, drifted) bright over the sea
// and the lights round Cairo on the night side, where the far picture (the index held back) shows neither; "Real data
// only" drops the lights the mask flags simulated (the Sahara cluster) and keeps Cairo's and the clouds; at the lower
// gate the tiles' share is 0 (the far picture), so crossing it changes the picture by less than a stated tolerance; at
// the upper gate (400 px) the coarse and the close view of one size differ by less than a stated tolerance; nothing is
// asked for while Earth is under the lower gate (first open included). Desktop (1200 x 900) and a phone (390 x 844,
// 3 device px a CSS px, touch: the phone tier). SMALL_EARTH_SHOTS=<folder> writes the pictures.
await scenario('universe map: the small whole Earth: from 60 px across its coarse tiles show the clouds by day and the night lights, faded in from the far picture with no pop at either gate; nothing asked for while Earth is smaller; Real data only drops the simulated lights', async () => {
  const DATE = '2025-03-20T19:00:00Z', R = 6378137, rad = Math.PI / 180, Q = 6356752.3 / 6378136.6;
  const tilesDir = path.join(ROOT, 'tests/fixtures/universe-tiles');
  const entry = JSON.parse(await readFile(path.join(tilesDir, 'meta-tiles.json'), 'utf8')).tiles[0];
  const CENTRE = [10, 25], DAY_DISC = [-45, 10], CAIRO = [31.2, 30.0], SIM = [10.0, 23.0];
  const { COARSE_START_PX, COARSE_STOP_PX } = await import('../../js/universe/bodystream.js');
  const shots = process.env.SMALL_EARTH_SHOTS;
  const shoot = async (name, img) => {
    if (!shots) return;
    const raw = Buffer.alloc((img.w * 3 + 1) * img.h);
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) for (let k = 0; k < 3; k++) raw[y * (img.w * 3 + 1) + 1 + 3 * x + k] = img.data[4 * (y * img.w + x) + k];
    const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 2;
    await mkdir(shots, { recursive: true });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(shots, `small-earth-${name}-${ENGINE}.png`), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
  };
  const dirBody = (lon, lat) => [Math.cos(lat * rad) * Math.cos(lon * rad), Math.cos(lat * rad) * Math.sin(lon * rad), Math.sin(lat * rad)];
  for (const device of ['desktop', 'phone']) {
    const phone = device === 'phone';
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: phone ? { width: 390, height: 844 } : { width: 1200, height: 900 },
      deviceScaleFactor: phone ? 3 : 1, ...(phone ? { isMobile: true, hasTouch: true } : {}) });
    /** @type {string[]} */ const tileRequests = [];
    const ctl = { holdIndex: false, /** @type {(() => void)[]} */ held: [] };
    try {
      await ctx.route('**/map-lab.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="css/style.css"><body style="margin:0;background:#000"><div id="toast-container"></div>' }));
      await routeUniverseFixture(ctx);
      const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
      meta.tiles = [entry];
      const metaBody = JSON.stringify(meta);
      await ctx.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
      ctx.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/universe/tiles/')) tileRequests.push(p); });
      await ctx.route((url) => url.pathname.startsWith('/universe/tiles/'), async (route) => {
        const rel = new URL(route.request().url()).pathname.slice('/universe/tiles/'.length);
        if (ctl.holdIndex && rel === 'earth/index.json') await new Promise((resolve) => ctl.held.push(resolve));
        const type = rel.endsWith('.json') ? 'application/json' : rel.endsWith('.png') ? 'image/png' : 'image/jpeg';
        try { await route.fulfill({ body: await readFile(path.join(tilesDir, rel)), contentType: type }); } catch (err) { await route.fulfill({ status: 404, body: 'not found' }).catch(() => {}); }
      });
      const page = await ctx.newPage();
      lastPage = page;
      page.__errors = [];
      page.on('pageerror', (e) => page.__errors.push(e.message));
      await page.goto(`${baseURL}/map-lab.html`);
      await page.evaluate(async () => { window.__map = await import('./js/universe/mode.js'); await window.__map.setUniverseMap(true); });
      const debug = () => page.evaluate(() => window.__map.universeDebug());
      for (let i = 0; i < 80 && !(await debug()).data?.totalBytes; i++) await page.waitForTimeout(125);
      await page.waitForTimeout(1000);
      assert(tileRequests.length === 0, `${device}: first open asks for no tile: ${tileRequests.join(', ')}`);
      const tiles = async () => (await debug()).layers.bodies.tiles;
      const until = async (what, ok) => {
        let t;
        for (let i = 0; i < 240; i++) { t = await tiles(); if (ok(t)) { await page.waitForTimeout(300); return tiles(); } await page.waitForTimeout(125); }
        throw new Error(`${device}: ${what}: ${JSON.stringify(t)}`);
      };
      const settled = (mode) => (x) => x.bodies.earth === 'ready' && x.frame.modes?.earth === mode && x.frame.patches > 0 && x.frame.own === x.frame.patches &&
        x.frame.fading === 0 && x.inFlight === 0 && x.frame.clouds > 0 && x.frame.cloudsOwn === x.frame.clouds && x.frame.earthx > 0 && x.frame.earthxOwn === x.frame.earthx;
      const read = async () => {
        const r = await page.evaluate(() => window.__map.universeReadPixels(null));
        return { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
      };
      const g = await page.evaluate(async (t) => {
        (await import('./js/clock.js')).setAppTime(new Date(t));
        const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(t));
        const L = await import('./js/universe/layers/bodies.js');
        return { earth: ss.positionsM.earth, rot: ss.rotations.earth, drift: L.cloudDriftRad(Date.parse(t), L.snapshotTimeMs('2025-03-20'), false) / (Math.PI / 180) };
      }, DATE);
      const toW = (v) => [0, 1, 2].map((i) => g.rot[i] * v[0] + g.rot[3 + i] * v[1] + g.rot[6 + i] * v[2]);
      const e = toW(dirBody(...CENTRE));
      const set = async (dist) => {
        await page.evaluate((v) => window.__map.universeSetView(v), { focus: g.earth, logD: Math.log10(dist), yaw: Math.atan2(e[1], e[0]), pitch: Math.asin(e[2]) });
        await page.waitForTimeout(400);
      };
      // Earth's radius on screen is proportional to 1 / distance: measured once from far (a few px: nothing asked for).
      await set(200 * R);
      const k = (await debug()).earth.r * 200 * R;
      const atPx = (px) => set(k / px);
      let dpr = 1;   // drawing-buffer px a CSS px (the renderer caps a phone's 3), from the first picture read
      const where = async (lon, lat) => {
        const n = dirBody(lon, lat), p = await page.evaluate((q) => window.__map.universeProject(q), toW([n[0], n[1], n[2] * Q]).map((x, i) => g.earth[i] + R * x));
        return { x: p.x * dpr, y: p.y * dpr };
      };
      const lumAt = (img, x, y) => { const q = (Math.round(y) * img.w + Math.round(x)) * 4; return 0.2126 * img.data[q] + 0.7152 * img.data[q + 1] + 0.0722 * img.data[q + 2]; };
      const mean = (img, p, h) => { let s = 0, n = 0; for (let y = -h; y <= h; y++) for (let x = -h; x <= h; x++) { s += lumAt(img, p.x + x, p.y + y); n++; } return s / n; };
      const peak = (img, p, h) => { let m = 0; for (let y = -h; y <= h; y++) for (let x = -h; x <= h; x++) m = Math.max(m, lumAt(img, p.x + x, p.y + y)); return m; };
      // Under the lower gate (a dot on the screen and a little more): nothing asked for.
      await atPx(20);
      await page.waitForTimeout(800);
      assert(tileRequests.length === 0, `${device}: nothing under ${COARSE_START_PX} px: ${tileRequests.join(', ')}`);
      // 140 px in radius (280 px across), the index held back: the far picture alone (the "before").
      ctl.holdIndex = true;
      await atPx(140);
      for (let i = 0; i < 40 && !ctl.held.length; i++) await page.waitForTimeout(100);
      assert(ctl.held.length === 1 && tileRequests.length === 1, `${device}: at 140 px the index is asked for: ${tileRequests.join(', ')}`);
      assert((await tiles()).frame.patches === 0, `${device}: the far picture while the index loads`);
      const before = await read();
      dpr = before.w / (phone ? 390 : 1200);
      await shoot(`${device}-before`, before);
      // The coarse tiles: index, colour, lights, clouds of levels 0-1 only (no relief), every one its own, faded in.
      const t0 = Date.now();
      ctl.holdIndex = false;
      for (const r of ctl.held.splice(0)) r();
      let t = await until('the coarse tiles at 140 px', settled('coarse'));
      const asked = tileRequests.slice();
      let bytes = 0;
      for (const p2 of asked) bytes += (await readFile(path.join(tilesDir, p2.slice('/universe/tiles/'.length)))).length;
      console.log(`      ${device}: whole Earth 280 px across, cold: ${asked.length} requests (${(bytes / 1024).toFixed(0)} KB of the fixture) settled in ${Date.now() - t0} ms; ` +
        `slots ${t.resident} of ${t.capacity}, GPU ${(t.bytes / 2 ** 20).toFixed(0)} MB (estimate); frame ${JSON.stringify({ patches: t.frame.patches, finest: t.frame.finest, earthx: t.frame.earthx, clouds: t.frame.clouds, over: t.frame.over })}`);
      assert(asked.every((p2) => /^\/universe\/tiles\/earth\/(index\.json|(color|earthx|clouds)\/[01]\/)/.test(p2)), `${device}: only the coarse colour, lights and clouds: ${asked.filter((p2) => !/\/[01]\//.test(p2))}`);
      assert(t.frame.over.earth === 1 && t.frame.relief === 0 && t.frame.finest <= 1, `${device}: the tiles in full at 140 px`);
      const after = await read();
      await shoot(`${device}-after`, after);
      // The DAY cloud disc over the sea (where the drift has it): bright and white with the tiles; the far picture has none.
      const cloud = await where(DAY_DISC[0] + g.drift, DAY_DISC[1]);
      const cA = mean(after, cloud, dpr), cB = mean(before, cloud, dpr);
      const q = (Math.round(cloud.y) * after.w + Math.round(cloud.x)) * 4, rgb = [...after.data.subarray(q, q + 3)];
      // Cairo's lights on the night side (a 2 px glow at this size): the tiles show them, the far picture does not.
      const cairo = await where(...CAIRO), sim = await where(...SIM);
      const lA = peak(after, cairo, 3 * dpr), lB = peak(before, cairo, 3 * dpr), sA = peak(after, sim, 3 * dpr), sB = peak(before, sim, 3 * dpr);
      console.log(`      ${device}: DAY cloud ${cA.toFixed(0)} (far picture ${cB.toFixed(0)}), rgb ${rgb}; Cairo's lights ${lA.toFixed(0)} (far picture ${lB.toFixed(0)}); the simulated Sahara cluster ${sA.toFixed(0)} (${sB.toFixed(0)})`);
      assert(cA > cB + 40, `${device}: the cloud shows by day on the small globe: ${cA} against ${cB}`);
      assert(Math.max(...rgb) - Math.min(...rgb) < 0.2 * Math.max(...rgb), `${device}: a white cloud: ${rgb}`);
      assert(lA > lB + 25, `${device}: city lights on the night side of the small globe: ${lA} against ${lB}`);
      assert(sA > sB + 25, `${device}: the simulated cluster is lit while simulated data are shown: ${sA} against ${sB}`);
      // Real data only: the lights the mask flags simulated go; Cairo's and the clouds stay.
      await page.evaluate(() => window.__map.universeSetRealOnly(true));
      await page.waitForTimeout(400);
      const real = await read();
      await shoot(`${device}-realonly`, real);
      const cR = mean(real, await where(DAY_DISC[0], DAY_DISC[1]), dpr), lR = peak(real, cairo, 3 * dpr), sR = peak(real, sim, 3 * dpr);
      console.log(`      ${device}: Real data only: the cloud at its snapshot's place ${cR.toFixed(0)}, Cairo ${lR.toFixed(0)}, the simulated cluster ${sR.toFixed(0)}`);
      assert(cR > cB + 40 && lR > lB + 25, `${device}: Real data only keeps the real clouds and lights: ${cR}, ${lR}`);
      assert(sR < sB + 8, `${device}: Real data only drops the simulated lights: ${sR} against ${sB}`);
      await page.evaluate(() => window.__map.universeSetRealOnly(false));
      if (!phone) {
        // The lower gate: just above its stop, coming from above (tiles on, their share 0) against the same size from below
        // (tiles off: the far picture): the same picture within the tolerance.
        const diff = (a, b, c, r) => {
          let s = 0, m = 0, n = 0;
          for (let y = Math.round(c.y - r); y <= c.y + r; y++) for (let x = Math.round(c.x - r); x <= c.x + r; x++) {
            if ((x - c.x) ** 2 + (y - c.y) ** 2 > r * r) continue;
            const v = Math.abs(lumAt(a, x, y) - lumAt(b, x, y));
            s += v; m = Math.max(m, v); n++;
          }
          return { mean: s / n, max: m };
        };
        const LOW = (COARSE_STOP_PX + COARSE_START_PX) / 2;
        await atPx(LOW);
        t = await until('just above the stop, from above', settled('coarse'));
        assert(t.frame.over.earth === 0, `the tiles' share at ${LOW} px is 0: ${t.frame.over.earth}`);
        const lowTiles = await read();
        const c = await page.evaluate((p2) => window.__map.universeProject(p2), g.earth);
        const r = (await debug()).earth.r;
        await atPx(15);
        await atPx(LOW);
        t = await tiles();
        assert(t.frame.patches === 0 && !t.frame.modes.earth, `from below at ${LOW} px: the far picture: ${JSON.stringify(t.frame.modes)}`);
        const lowFar = await read();
        const dLow = diff(lowTiles, lowFar, c, r - 1);
        // The upper gate: 380 px in radius on the coarse tiles, then the same view after the close view (still on: it stops under 340 px).
        await atPx(380);
        await until('380 px, coarse', settled('coarse'));
        const upCoarse = await read();
        await atPx(430);
        await until('430 px, the close view', settled('full'));
        await atPx(380);
        await until('380 px, the close view', settled('full'));
        const upFull = await read();
        const cu = await page.evaluate((p2) => window.__map.universeProject(p2), g.earth);
        const dUp = diff(upCoarse, upFull, cu, 0.9 * (await debug()).earth.r);
        console.log(`      crossing the lower gate (${LOW} px): mean |change| ${dLow.mean.toFixed(2)} of 255, largest ${dLow.max.toFixed(0)}; the upper gate (380 px, coarse against close): mean ${dUp.mean.toFixed(2)}, largest ${dUp.max.toFixed(0)}`);
        assert(dLow.mean < 2 && dLow.max < 40, `no pop at the lower gate: ${JSON.stringify(dLow)}`);
        assert(dUp.mean < 2 && dUp.max < 60, `no pop at the upper gate: ${JSON.stringify(dUp)}`);
        await shoot('desktop-gate-low-tiles', lowTiles);
        await shoot('desktop-gate-low-far', lowFar);
      }
      // Back under the stop: nothing more is asked for.
      await atPx(15);
      const n = tileRequests.length;
      await page.waitForTimeout(1000);
      assert(tileRequests.length === n && (await tiles()).frame.patches === 0, `${device}: nothing asked for under ${COARSE_STOP_PX} px`);
      assert(page.__errors.length === 0, `${device}: page errors: ${page.__errors.join('; ')}`);
    } finally {
      for (const r of ctl.held.splice(0)) r();
      await ctx.close();
    }
  }
});

// WebKit on CI (Playwright 1.56, 5 December 2026): the real Sun picture's limb profile (sun.js) and a tiled body's far
// colour (bodystream.js measureTile) were measured by drawing the decoded bitmap into a 2D canvas and reading it back,
// and there that read gave wrong values, different from run to run (the Sun burnt white, a far Jupiter grey), while
// the texture drawn from the same bitmap was right. Both are now read from the uploaded texture (gl.js
// readTexturePixels). Here every 2D canvas readback in the page returns noise and is counted: the app reads none, the
// Sun's centre seen with a law-grey picture is still the law's colour, and Jupiter's far colour is the one a page
// without the noise measures.
await scenario('universe map: pictures are measured on the GPU: with every 2D canvas readback turned to noise, the Sun\'s disc picture still divides out to the law and Jupiter\'s far colour is unchanged; no 2D canvas is read', async () => {
  const S = await import('../../js/universe/sun.js');
  const W = 1000, H = 1000, HALF = Math.tan(20 * Math.PI / 180), A = 71492e3, T0 = '2025-03-20T00:00:00Z';
  const tilesDir = path.join(ROOT, 'tests/fixtures/universe-tiles');
  const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const law = (mu) => luma(S.limbRgb(mu)) / luma(S.limbRgb(1));
  const crc = (buf) => { const x = Buffer.alloc(4); x.writeUInt32BE(zlib.crc32(buf) >>> 0); return x; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([len, td, crc(td)]); };
  // A 128 px disc picture (MADE UP), grey by the stated law's luminance: the quiet Sun everywhere, so its relative
  // brightness is 1 wherever its own profile is divided out.
  const PIC = 128, DISC = { cx: 0.5, cy: 0.5, r: 0.45 };
  const raw = Buffer.alloc((PIC * 4 + 1) * PIC);
  for (let y = 0; y < PIC; y++) for (let x = 0; x < PIC; x++) {
    const dx = ((x + 0.5) / PIC - DISC.cx) / DISC.r, dy = ((y + 0.5) / PIC - DISC.cy) / DISC.r, rr = dx * dx + dy * dy;
    const g = Math.round(rr < 1 ? 255 * law(Math.sqrt(1 - rr)) ** (1 / 2.2) : 0), q = y * (PIC * 4 + 1) + 1 + x * 4;
    raw[q] = raw[q + 1] = raw[q + 2] = g; raw[q + 3] = 255;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(PIC, 0); ihdr.writeUInt32BE(PIC, 4); ihdr[8] = 8; ihdr[9] = 6;
  const picBody = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
  meta.tiles = JSON.parse(await readFile(path.join(tilesDir, 'meta-tiles-planets.json'), 'utf8')).tiles;
  meta.files.push({ id: 'sun_disc_128', path: 'u-20261205-sunfixture/sun_disc_128.png', format: 'image', layer: 'sun_disc', tier: null, fraction: null,
    count: null, unit: null, origin: 'heliocentre', simulated: false, bytes: picBody.length, sha256: createHash('sha256').update(picBody).digest('hex'),
    license: 'Public domain', credit_ids: ['sun_fixture'], width: PIC, height: PIC, media_type: 'image/png', date: '2025-03-16T00:00:00Z', disc: DISC });
  meta.credits.sun_fixture = { short: 'Sun fixture', text: 'A made-up test picture, not SDO data.', url: 'https://example.org/', license: 'Public domain' };
  const metaBody = JSON.stringify(meta);
  // Every 2D canvas readback (a page's canvas or an OffscreenCanvas) gives noise and is counted.
  const NOISE = () => {
    /** @type {any} */ (window).__canvasReads = 0;
    for (const C of [globalThis.CanvasRenderingContext2D, globalThis.OffscreenCanvasRenderingContext2D]) {
      if (!C) continue;
      const read = C.prototype.getImageData;
      C.prototype.getImageData = function (...a) {
        /** @type {any} */ (window).__canvasReads++;
        const d = read.apply(this, a);
        for (let i = 0; i < d.data.length; i++) d.data[i] = (i * 7919 + 13) & 255;
        return d;
      };
    }
  };
  const open = async (noise) => {
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    await ctx.route('**/map-lab.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="css/style.css"><body style="margin:0;background:#000"><div id="toast-container"></div>' }));
    await routeUniverseFixture(ctx);
    await ctx.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
    await ctx.route((url) => url.pathname.endsWith('/sun_disc_128.png'), (route) => route.fulfill({ body: picBody, contentType: 'image/png' }));
    await ctx.route((url) => url.pathname.startsWith('/universe/tiles/'), async (route) => {
      const rel = new URL(route.request().url()).pathname.slice('/universe/tiles/'.length);
      try {
        await route.fulfill({ body: await readFile(path.join(tilesDir, rel)), contentType: rel.endsWith('.json') ? 'application/json' : 'image/jpeg' });
      } catch (err) { await route.fulfill({ status: 404, body: 'not found' }).catch(() => {}); }
    });
    if (noise) await ctx.addInitScript(NOISE);
    const page = await ctx.newPage();
    lastPage = page;
    page.__errors = [];
    page.on('pageerror', (e) => page.__errors.push(e.message));
    await page.goto(`${baseURL}/map-lab.html`);
    await page.evaluate(async () => { window.__map = await import('./js/universe/mode.js'); await window.__map.setUniverseMap(true); });
    const debug = () => page.evaluate(() => window.__map.universeDebug());
    for (let i = 0; i < 80 && !(await debug()).data?.totalBytes; i++) await page.waitForTimeout(125);
    await page.evaluate(async (t) => (await import('./js/clock.js')).setAppTime(new Date(t)), T0);
    const ss = await page.evaluate(async (t) => (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(t)).positionsM, T0);
    const look = async (focus, dir, dist) => {
      await page.evaluate((v) => window.__map.universeSetView(v), { focus, logD: Math.log10(dist), yaw: Math.atan2(dir[1], dir[0]), pitch: Math.asin(dir[2]) });
      await page.waitForTimeout(300);
    };
    /** Jupiter seen from its sunward side, 3 radii out, until its far colour is measured. */
    const jupiterMean = async () => {
      const j = ss.jupiter, toSun = ss.sun.map((x, i) => x - j[i]), n = Math.hypot(...toSun);
      await look(j, toSun.map((x) => x / n), 3 * A);
      let t;
      for (let i = 0; i < 200; i++) { t = (await debug()).layers.bodies.tiles; if (t?.means?.jupiter) return t.means.jupiter; await page.waitForTimeout(125); }
      throw new Error(`Jupiter's far colour is measured: ${JSON.stringify(t)}`);
    };
    return { ctx, page, debug, ss, look, jupiterMean };
  };

  // 1. With the noise: the Sun, 380 px in radius, from Earth's side; its centre is the law's at mu = 1.
  const p = await open(true);
  try {
    const sunAt = p.ss.sun, toEarth = sunAt.map((x) => -x / Math.hypot(...sunAt));
    const R = S.SUN_RADIUS_KM * 1000;
    await p.look(sunAt, toEarth, R / (380 / (H / 2) * HALF));
    let st;
    for (let i = 0; i < 100; i++) { st = (await p.debug()).layers.bodies.sun; if (st?.disc) break; await p.page.waitForTimeout(100); }
    assert(st?.disc && st.discProfile, `the disc picture is drawn and its profile measured: ${JSON.stringify(st)}`);
    await p.page.waitForTimeout(300);
    const img = await p.page.evaluate(() => window.__map.universeReadPixels(null));
    const data = Buffer.from(img.data, 'base64');
    const c = await p.page.evaluate((q) => window.__map.universeProject(q), sunAt);
    const got = [0, 0, 0];
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const q = ((Math.round(c.y) + j) * img.w + Math.round(c.x) + i) * 4; for (let k = 0; k < 3; k++) got[k] += data[q + k] / 9; }
    const want = S.limbRgb(1).map((x) => 255 * S.toDisplay(x));
    console.log(`      the Sun's centre with every canvas read noisy: ${got.map((v) => v.toFixed(1))} / the law ${want.map((v) => v.toFixed(1))}`);
    for (let k = 0; k < 3; k++) assert(Math.abs(got[k] - want[k]) <= 3 + 0.02 * want[k], `the Sun's centre, channel ${k}: ${got[k].toFixed(1)} against the law's ${want[k].toFixed(1)}`);

    // 2. Jupiter's far colour with the noise, against a page without it.
    const noisy = await p.jupiterMean();
    const reads = await p.page.evaluate(() => /** @type {any} */ (window).__canvasReads);
    assert(reads === 0, `the app reads no 2D canvas back: ${reads} reads`);
    assert(p.page.__errors.length === 0, `page errors: ${p.page.__errors.join('; ')}`);
    await p.ctx.close();
    const q = await open(false);
    try {
      const clean = await q.jupiterMean();
      console.log(`      Jupiter's far colour: ${noisy} with every canvas read noisy, ${clean} without`);
      assert(clean[0] > clean[2] && clean.every((v) => v > 0.1 && v < 0.95), `a tan Jupiter: ${clean}`);
      assert(noisy.every((v, k) => Math.abs(v - clean[k]) < 0.002), `the same far colour with the noise: ${noisy} against ${clean}`);
      assert(q.page.__errors.length === 0, `page errors: ${q.page.__errors.join('; ')}`);
    } finally { await q.ctx.close(); }
  } finally { await p.ctx.close().catch(() => {}); }
});

// Earth's clouds drawn as published, a year and more after the snapshot (layers/bodies.js cloudDriftRad; shaders/bodies.js
// CLOUD_FRAGMENT): up to v170 the layer turned east 6 degrees a day for ever, so on 2026-12-05 the real 2025-09-22
// snapshot stood 114 degrees east of its place (the south-east Pacific's stratocumulus deck, cover about 1, drawn as an
// almost solid sheet over a southern Africa the published tiles show clear, 0.00 to 0.09). On the Earth tile fixture
// (make_clouds.py: MADE-UP cover, dated 2025-03-20), 442 days on (2026-06-05 19:20 UTC, the Sun over 110 W), each place's
// drawn colour is read from the drawing buffer with and without the clouds (an index without them) and compared with the
// cover the fixture's own tiles hold there (decoded here, at the place less the app's drift, which stays within
// EARTH_CLOUDS.driftMaxDeg): with c the cover, G the clear ground and W a cloud top's colour, a pixel is
// c W + (1 - c)(1 - s c) G (s: the shadow's depth with the Sun high, 0.6; 0 when the governor dropped the shadows).
// W is solved from a thick place (cover about 0.87); a thin place (about 0.41) must then draw within 0.08 of its cover,
// a clear place (cover 0) as the clear ground, and on the small whole Earth (coarse tiles, footprint taps) the same,
// with the full-cover DAY disc drawn where the snapshot has it (up to v170 it stood 134 degrees east, on the night side).
// CLOUD_COVER_SHOTS=<folder> writes the pictures.
await scenario('universe map: Earth\'s clouds a year after their snapshot: each place draws the published cover (thin reads thin, clear reads clear, the full disc where the snapshot has it), close up and on the small whole Earth', async () => {
  const DATE = '2026-06-05T19:20:00Z', R = 6378137, rad = Math.PI / 180, Q = 6356752.3 / 6378136.6;
  const tilesDir = path.join(ROOT, 'tests/fixtures/universe-tiles');
  const entry = JSON.parse(await readFile(path.join(tilesDir, 'meta-tiles.json'), 'utf8')).tiles[0];
  const noClouds = JSON.parse((await readFile(path.join(tilesDir, 'earth/index.json'))).toString('utf8'));
  delete noClouds.channels.clouds;
  const noCloudsBody = Buffer.from(JSON.stringify(noClouds));
  const { dirToFace } = await import('../../js/universe/bodytiles.js');
  const { EARTH_CLOUDS } = await import('../../js/universe/bodies.js');
  const dirBody = (lon, lat) => [Math.cos(lat * rad) * Math.cos(lon * rad), Math.cos(lat * rad) * Math.sin(lon * rad), Math.sin(lat * rad)];
  // The fixture's cover at (lon, lat), level L: the mean of the 3 x 3 texels about it, 0..1.
  const tileCache = new Map();
  const cover = async (L, lon, lat) => {
    const f = dirToFace(...dirBody(lon, lat)), n = 254 << L;
    const i = Math.min(n - 1, Math.floor((f.a + 1) / 2 * n)), j = Math.min(n - 1, Math.floor((1 - f.b) / 2 * n));
    const tx = Math.floor(i / 254), ty = Math.floor(j / 254), key = `${L}/${f.face}/${ty}_${tx}`;
    if (!tileCache.has(key)) tileCache.set(key, decodePng(await readFile(path.join(tilesDir, `earth/clouds/${key}.png`))));
    const t = tileCache.get(key);
    let s = 0;
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) s += t.data[(j - 254 * ty + 1 + y) * t.w * t.ch + (i - 254 * tx + 1 + x) * t.ch];
    return s / 9 / 255;
  };
  const PLACES = { thick: [-112, 0], thin: [-110, 10], clear: [-110, 25], disc: [-45, 10] };
  const shots = process.env.CLOUD_COVER_SHOTS;
  const shoot = async (name, img) => {
    if (!shots) return;
    const raw = Buffer.alloc((img.w * 3 + 1) * img.h);
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) for (let k = 0; k < 3; k++) raw[y * (img.w * 3 + 1) + 1 + 3 * x + k] = img.data[4 * (y * img.w + x) + k];
    const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 2;
    await mkdir(shots, { recursive: true });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(shots, `cloud-cover-${name}-${ENGINE}.png`), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
  };
  // One page (with or without the clouds): two views, centred over 110 W 10 N, Earth 450 px (full tiles) and 200 px (coarse) in radius.
  const measure = async (withClouds) => {
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1000, height: 1000 }, deviceScaleFactor: 1 });
    try {
      await ctx.route('**/map-lab.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="css/style.css"><body style="margin:0;background:#000"><div id="toast-container"></div>' }));
      await routeUniverseFixture(ctx);
      const meta = JSON.parse(await readFile(path.join(ROOT, 'tests/fixtures/universe/meta.json'), 'utf8'));
      meta.tiles = [withClouds ? entry : { ...entry, bytes: noCloudsBody.length, sha256: createHash('sha256').update(noCloudsBody).digest('hex') }];
      const metaBody = JSON.stringify(meta);
      await ctx.route((url) => url.pathname === '/universe/meta.json', (route) => route.fulfill({ body: metaBody, contentType: 'application/json' }));
      await ctx.route((url) => url.pathname.startsWith('/universe/tiles/'), async (route) => {
        const rel = new URL(route.request().url()).pathname.slice('/universe/tiles/'.length);
        const type = rel.endsWith('.json') ? 'application/json' : rel.endsWith('.png') ? 'image/png' : 'image/jpeg';
        try {
          await route.fulfill({ body: rel === 'earth/index.json' && !withClouds ? noCloudsBody : await readFile(path.join(tilesDir, rel)), contentType: type });
        } catch (err) { await route.fulfill({ status: 404, body: 'not found' }).catch(() => {}); }
      });
      const page = await ctx.newPage();
      lastPage = page;
      page.__errors = [];
      page.on('pageerror', (e) => page.__errors.push(e.message));
      await page.goto(`${baseURL}/map-lab.html`);
      await page.evaluate(async () => { window.__map = await import('./js/universe/mode.js'); await window.__map.setUniverseMap(true); });
      const debug = () => page.evaluate(() => window.__map.universeDebug());
      for (let i = 0; i < 80 && !(await debug()).data?.totalBytes; i++) await page.waitForTimeout(125);
      const g = await page.evaluate(async (t) => {
        (await import('./js/clock.js')).setAppTime(new Date(t));
        const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(t));
        const L = await import('./js/universe/layers/bodies.js');
        return { earth: ss.positionsM.earth, rot: ss.rotations.earth, drift: L.cloudDriftRad(Date.parse(t), L.snapshotTimeMs('2025-03-20'), false) / (Math.PI / 180) };
      }, DATE);
      const toW = (v) => [0, 1, 2].map((i) => g.rot[i] * v[0] + g.rot[3 + i] * v[1] + g.rot[6 + i] * v[2]);
      const e = toW(dirBody(-110, 10));
      const set = async (dist) => {
        await page.evaluate((v) => window.__map.universeSetView(v), { focus: g.earth, logD: Math.log10(dist), yaw: Math.atan2(e[1], e[0]), pitch: Math.asin(e[2]) });
        await page.waitForTimeout(400);
      };
      await set(20 * R);
      const k = (await debug()).earth.r * 20 * R;
      const tiles = async () => (await debug()).layers.bodies.tiles;
      const settled = (x) => x.bodies.earth === 'ready' && x.frame.patches > 0 && x.frame.own === x.frame.patches && x.frame.fading === 0 && x.inFlight === 0 &&
        (!withClouds || (x.frame.clouds > 0 && x.frame.cloudsOwn === x.frame.clouds));
      const out = { drift: g.drift };
      for (const [view, px] of [['close', 450], ['small', 200]]) {
        await set(k / px);
        let t;
        for (let i = 0; i < 240; i++) { t = await tiles(); if (settled(t)) break; await page.waitForTimeout(125); }
        assert(settled(t), `${withClouds ? 'with' : 'without'} clouds, ${view}: the tiles settle: ${JSON.stringify(t)}`);
        await page.waitForTimeout(300);
        t = await tiles();
        const r = await page.evaluate(() => window.__map.universeReadPixels(null));
        const img = { w: r.w, h: r.h, data: Buffer.from(r.data, 'base64') };
        if (withClouds) await shoot(view, img);
        const lum = (x, y) => { const q = (Math.round(y) * img.w + Math.round(x)) * 4; return 0.2126 * img.data[q] + 0.7152 * img.data[q + 1] + 0.0722 * img.data[q + 2]; };
        const at = {};
        for (const [name, [lon, lat]] of Object.entries(PLACES)) {
          const n = dirBody(lon, lat), p = await page.evaluate((q) => window.__map.universeProject(q), toW([n[0], n[1], n[2] * Q]).map((x, i) => g.earth[i] + R * x));
          if (!p || p.x < 2 || p.y < 2 || p.x > img.w - 3 || p.y > img.h - 3) { at[name] = null; console.log(`      ${view}: ${name} off the picture: ${JSON.stringify(p)} (${img.w} x ${img.h})`); continue; }
          let s = 0;
          for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) s += lum(p.x + x, p.y + y);
          at[name] = s / 9;
        }
        out[view] = { at, level: t.frame.finest, mode: t.frame.modes?.earth, shadows: !!t.frame.cloudShadows };
      }
      assert(page.__errors.length === 0, `page errors: ${page.__errors.join('; ')}`);
      return out;
    } finally { await ctx.close(); }
  };
  const ground = await measure(false), drawn = await measure(true);
  const drift = drawn.drift;
  for (const view of ['close', 'small']) {
    const P = drawn[view].at, G = ground[view].at, L = Math.min(1, drawn[view].level), s = drawn[view].shadows ? EARTH_CLOUDS.shadow : 0;
    const c = {};
    for (const [name, [lon, lat]] of Object.entries(PLACES)) c[name] = await cover(L, lon - drift, lat);
    const mix = (cc, w, gg) => cc * w + (1 - cc) * (1 - s * cc) * gg;
    const W = (P.thick - (1 - c.thick) * (1 - s * c.thick) * G.thick) / c.thick;
    const want = mix(c.thin, W, G.thin);
    const f = (x) => (x == null ? 'n/a' : x.toFixed(1));
    console.log(`      ${view} (${drawn[view].mode}, level ${drawn[view].level}, drift ${drift.toFixed(2)} deg): covers ${Object.entries(c).map(([n, v]) => `${n} ${v.toFixed(2)}`).join(', ')}; ` +
      `drawn/clear: thick ${f(P.thick)}/${f(G.thick)}, thin ${f(P.thin)}/${f(G.thin)} (the cover asks ${want.toFixed(1)}, a cloud top ${W.toFixed(1)}), clear ${f(P.clear)}/${f(G.clear)}, disc ${f(P.disc)}/${f(G.disc)}`);
    assert(c.thick > 0.75 && c.thin > 0.3 && c.thin < 0.5 && c.clear < 0.02, `the fixture's covers at the places: ${JSON.stringify(c)}`);
    assert(W > G.thick + 60, `${view}: a cloud top is bright by day: ${W} over ${G.thick}`);
    assert(Math.abs(P.thin - want) < 0.08 * (W - G.thin), `${view}: thin cover reads thin: ${P.thin} drawn, ${want} for cover ${c.thin} (clear ${G.thin}, cloud ${W})`);
    assert(Math.abs(P.clear - G.clear) < 4, `${view}: clear reads clear: ${P.clear} against ${G.clear}`);
    if (view === 'small') {
      assert(P.disc != null && c.disc > 0.9 && P.disc > G.disc + 30, `${view}: the full-cover DAY disc drawn where the snapshot has it (65 degrees off, near the limb: hazed, the Sun lower): ${P.disc} (cloud ${W}, clear ${G.disc}, cover ${c.disc})`);
    }
  }
  assert(Math.abs(drift) <= EARTH_CLOUDS.driftMaxDeg + 1e-9, `442 days on, the layer is within ${EARTH_CLOUDS.driftMaxDeg} degrees of the snapshot's place: ${drift}`);
});

// The Milky Way glow's third pass (item 15, the phone pass). A: on a phone-sized view (390 x 844 CSS px at three device
// px each, the phone tier; and again with the 8-bit light fallback) the galactic core keeps its bulge, bar and dust lanes
// as on a desktop (v160 lifted all of the glow 2.6 times on a 390 px short side, galaxymodel.js glowScreen, and the
// shoulder and the piled-up sparkle burnt the inner 5 kpc to a flat white: 25% of the inner 3 kpc white against the
// desktop's 6%, its spread 0.14 against 0.34, the bar 1.28 times the light beside it against 1.71). B: at the hand-over
// (10^20.35 to 10^20.9 m, the measured stars dimming into the glow) no straight streak of measured stars stands out over
// the glow (v160: a cluster's line-of-sight finger from parallax errors, pointing at the Sun). Measured on the drawn frame
// less the glow alone (galaxyglow.js glowProbe): along rays from the Sun's place, a ray standing out of its neighbours;
// and in windows of the frame, the mean along every straight line (a straight seam sums along its whole length).
// Flagged and gone with real data only. MWPHONE_PICS=<dir> writes the pictures (MWPHONE_TAG names them: before / after);
// MWPHONE_DEVICES=desktop,phone,phone8 picks the legs.
await scenario('universe map: the Milky Way glow on a phone and at the hand-overs: the core keeps its bulge and dust lanes as on a desktop, no straight edge at any hand-over scale, flagged and gone with real data only', async () => {
  const pics = process.env.MWPHONE_PICS, tag = process.env.MWPHONE_TAG || 'after';
  const writePng = async (file, img) => {
    const rgba = Buffer.from(img.data, 'base64'), raw = Buffer.alloc((img.w * 3 + 1) * img.h);
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) for (let k = 0; k < 3; k++) raw[y * (img.w * 3 + 1) + 1 + 3 * x + k] = rgba[4 * (y * img.w + x) + k];
    const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = 2;
    await mkdir(path.dirname(file), { recursive: true });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
  };
  const phoneOpts = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, ...(ENGINE === 'chromium' ? { isMobile: true, hasTouch: true } : {}) };
  const devices = [['desktop', { viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 }, false], ['phone', phoneOpts, false], ['phone8', phoneOpts, true]]
    .filter(([d]) => !process.env.MWPHONE_DEVICES || process.env.MWPHONE_DEVICES.split(',').includes(d));
  // The hand-over sweep at the Milky Way rung's direction (focus the Sun): the glow fading in (MILKY_WAY_FADE 10^19.0 to
  // 10^19.8 m), the march taking over (10^19.9 to 10^20.4 m), the measured stars dimming (10^20.15 to 10^20.9 m), and the census (10^23.5 to 10^24 m).
  const SWEEP = [20.15, 20.35, 20.53, 20.7, 20.9];
  const SWEEP_PICS = [19.6, 20.35, 20.53, 23.75];
  const results = {};
  // The bands (from the drawn map, Chromium and WebKit; the report names the values before and after).
  const MWP = { WHITE: 0.06, SPREAD: 0.55, BAR: 0.6, FINGER: 6.5, STREAK: 25 };
  for (const [device, opts, rgba8] of devices) {
    const ctx = await browser.newContext({ serviceWorkers: 'block', ...opts });
    await ctx.route('**/map-lab.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="css/style.css"><body style="margin:0;background:#000"><div id="toast-container"></div>' }));
    await routeUniverseFixtureAt('universe')(ctx);
    // A phone's coarse pointer (tiers.js detectTier) where Playwright does not emulate one.
    if (device !== 'desktop' && ENGINE !== 'chromium') {
      await ctx.addInitScript(() => {
        const own = window.matchMedia.bind(window);
        window.matchMedia = (q) => (q === '(pointer: coarse)' ? { ...own(q), matches: true, media: q } : own(q));
      });
    }
    // The 8-bit fallback: no float colour buffers.
    if (rgba8) {
      await ctx.addInitScript(() => {
        const get = WebGL2RenderingContext.prototype.getExtension;
        WebGL2RenderingContext.prototype.getExtension = function (name) { return /color_buffer_(half_)?float/i.test(name) ? null : get.call(this, name); };
      });
    }
    const page = await ctx.newPage();
    lastPage = page;
    page.__errors = [];
    page.on('pageerror', (e) => page.__errors.push(e.message));
    try {
      await page.goto(`${baseURL}/map-lab.html`);
      await page.evaluate(async () => {
        const m = await import('./js/universe/mode.js'), G = await import('./js/universe/galaxymodel.js');
        const { SCALE_RUNGS } = await import('./js/universe/scale.js');
        const { PC_M } = await import('./js/universe/units.js');
        await m.setUniverseMap(true);
        const X = G.GALACTOCENTRIC.x, Y = G.GALACTOCENTRIC.y, Z = G.GALACTOCENTRIC.z;
        const dirOf = (g) => { const v = [0, 1, 2].map((k) => g[0] * X[k] + g[1] * Y[k] + g[2] * Z[k]), n = Math.hypot(...v); return { yaw: Math.atan2(v[1], v[0]), pitch: Math.asin(v[2] / n) }; };
        const rung = SCALE_RUNGS.find((x) => x.id === 'milky-way'), centre = G.GALACTOCENTRIC.centrePc.map((v) => v * PC_M);
        const side = (el) => { const e = el * Math.PI / 180, a = 20 * Math.PI / 180; return dirOf([-Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)]); };
        const views = {
          face: { focus: centre, logD: 20.95, ...dirOf([0, 0, 1]) },
          tilt45: { focus: centre, logD: 20.95, ...side(45) },
          edge: { focus: centre, logD: 20.9, ...side(0) },
          rung: { focus: [0, 0, 0], logD: rung.logD, yaw: rung.yaw, pitch: rung.pitch }
        };
        let img = null, px = '';
        const read = () => { img = m.universeReadPixels(null); px = atob(img.data); return img; };
        const lum = (k) => 0.2126 * px.charCodeAt(k) + 0.7152 * px.charCodeAt(k + 1) + 0.0722 * px.charCodeAt(k + 2);
        // The pixels within `radius` pc of a Galactocentric place, in the plane (the face-on view): their mean
        // luminance, its spread (standard deviation over the mean), and the share of them burnt white (every channel >= 250).
        const disc = (g, radius) => {
          const c = m.universeProject(G.galactocentricToIcrs(g).map((v) => v * PC_M));
          const e = m.universeProject(G.galactocentricToIcrs([g[0] + radius, g[1], g[2]]).map((v) => v * PC_M));
          const scale = img.w / innerWidth, rad = Math.hypot(e.x - c.x, e.y - c.y) * scale, cx = c.x * scale, cy = c.y * scale;
          let n = 0, s = 0, s2 = 0, white = 0;
          for (let y = Math.max(0, Math.floor(cy - rad)); y < Math.min(img.h, Math.ceil(cy + rad)); y++) {
            for (let x = Math.max(0, Math.floor(cx - rad)); x < Math.min(img.w, Math.ceil(cx + rad)); x++) {
              if (Math.hypot(x - cx, y - cy) > rad) continue;
              const k = 4 * (y * img.w + x), l = lum(k);
              n++; s += l; s2 += l * l;
              if (px.charCodeAt(k) >= 250 && px.charCodeAt(k + 1) >= 250 && px.charCodeAt(k + 2) >= 250) white++;
            }
          }
          const mean = s / Math.max(1, n);
          return { n, mean, spread: Math.sqrt(Math.max(0, s2 / Math.max(1, n) - mean * mean)) / Math.max(1e-6, mean), white: white / Math.max(1, n) };
        };
        // The mean luminance of a box of half-size `half` CSS px about each Galactocentric place (null off screen).
        const box = (g, half) => {
          const p = m.universeProject(G.galactocentricToIcrs(g).map((v) => v * PC_M));
          if (!p || p.x < half || p.y < half || p.x > innerWidth - half || p.y > innerHeight - half) return null;
          const scale = img.w / innerWidth;
          let s = 0, k = 0;
          for (let j = Math.round((p.y - half) * scale); j < Math.round((p.y + half) * scale); j++) {
            for (let i = Math.round((p.x - half) * scale); i < Math.round((p.x + half) * scale); i++, k++) s += lum(4 * (j * img.w + i));
          }
          return s / k;
        };
        const mean = (list) => { const v = list.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
        // The core's structure seen face-on: the bar's ends against the dust lanes just outside it (on the arms' inner
        // edges, 3.5 to 5.5 kpc) and the ridges beside them; the bulge 1.2 kpc out against the centre; and the inner 3 kpc's spread and white share.
        const core = () => {
          const S = G.SPIRAL, pitch = S.pitchDeg * Math.PI / 180;
          const across = (r, sPc, k) => { const a = G.BAR_PHI + k * Math.PI + Math.log(r / S.armStartPc) / Math.tan(pitch) + sPc / (r * Math.sin(pitch)); return [r * Math.cos(a), r * Math.sin(a), 0]; };
          const radii = [3500, 4000, 4500, 5000, 5500];
          const along = (u) => [u * S.barHalfLengthPc * Math.cos(G.BAR_PHI), u * S.barHalfLengthPc * Math.sin(G.BAR_PHI), 0];
          const ring = (r) => mean(Array.from({ length: 12 }, (_, i) => box([r * Math.cos(i * Math.PI / 6), r * Math.sin(i * Math.PI / 6), 0], 1.5)));
          return {
            centre: box([0, 0, 0], 1.5), bulge: ring(1200), bar: mean([0.7, 0.85, -0.7, -0.85].map((u) => box(along(u), 1.5))),
            // Square to the bar at the same distances from the centre: the bar's shape against the lens about it.
            beside: mean([0.7, 0.85, -0.7, -0.85].map((u) => { const p = along(u); return box([-p[1], p[0], 0], 1.5); })),
            lane: mean(radii.flatMap((r) => [0, 1].map((k) => box(across(r, G.GLOW.dustOffsetPc, k), 1.5)))),
            ridge: mean(radii.flatMap((r) => [0, 1].map((k) => box(across(r, -150, k), 1.5)))),
            inner: disc([0, 0, 0], 3000)
          };
        };
        // Straight streaks where the measured stars meet the glow: the drawn frame less the glow alone (glowProbe: the
        // measured stars at no light, nothing given way to), both reduced to about 260 px across (block means of
        // luminance); in windows of 0.3 of the short side (half-overlapping), for every 3 degrees of direction and every
        // 1 px offset, the mean difference along the line over its length in the window (lines shorter than 0.6 of the
        // window left out). Seamless, the stars' sparkle and the light given way to cancel along any line; a straight
        // streak of stars over the glow (or a straight step in it) sums along its length. Returned: the strongest line's
        // mean (luminance), where it is (device px), its direction; and the 99th percentile over all lines.
        const reduce = () => {
          const s = Math.max(1, Math.round(img.w / 260)), W = Math.floor(img.w / s), H = Math.floor(img.h / s);
          const L = new Float32Array(W * H);
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            let a = 0;
            for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) a += lum(4 * ((y * s + j) * img.w + x * s + i));
            L[y * W + x] = a / (s * s);
          }
          return { s, W, H, L };
        };
        const streaks = (drawn, alone) => {
          const { s, W, H } = drawn, D = drawn.L.map((v, k) => v - alone.L[k]);
          const n = Math.round(0.3 * Math.min(W, H)), half = Math.round(n / 2), R = Math.ceil(n * Math.SQRT2) + 1;
          const acc = new Float64Array(2 * R + 1), cnt = new Uint32Array(2 * R + 1);
          let best = { step: 0, x: 0, y: 0, deg: 0 };
          const all = [];
          for (let y0 = 0; y0 + n <= H; y0 += half) for (let x0 = 0; x0 + n <= W; x0 += half) {
            for (let deg = 0; deg < 180; deg += 3) {
              const c = Math.cos(deg * Math.PI / 180), sn = Math.sin(deg * Math.PI / 180);
              acc.fill(0); cnt.fill(0);
              for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
                const b = Math.round((x - n / 2) * c + (y - n / 2) * sn) + R;
                acc[b] += D[(y0 + y) * W + x0 + x]; cnt[b]++;
              }
              for (let b = 0; b < acc.length; b++) {
                if (cnt[b] < 0.6 * n) continue;
                const v = Math.abs(acc[b] / cnt[b]);
                all.push(v);
                if (v > best.step) best = { step: v, x: Math.round((x0 + n / 2) * s), y: Math.round((y0 + n / 2) * s), deg };
              }
            }
          }
          all.sort((a, b) => a - b);
          return { ...best, p99: all[Math.floor(0.99 * (all.length - 1))] ?? 0 };
        };
        // Fingers: a cluster's stars spread along the line of sight by parallax errors lie on a straight line pointing at
        // the Sun. Along rays from the Sun's place on screen (every degree; three bands of distance, a fraction of the
        // short side), the mean of the drawn frame less the glow alone, against the median of the rays 4 to 10 degrees
        // to either side: a finger over the glow stands out of its neighbours, a smooth hand-over or a broad patch does not.
        const fingers = (drawn, alone) => {
          const { s, W, H } = drawn, D = drawn.L.map((v, k) => v - alone.L[k]);
          const sun = m.universeProject([0, 0, 0]), scale = img.w / innerWidth;
          if (!sun) return { excess: 0, deg: 0, band: 0 };
          const cx = sun.x * scale / s, cy = sun.y * scale / s, short = Math.min(W, H);
          let best = { excess: 0, deg: 0, band: 0 };
          const bands = [];
          for (const [band, [a, b]] of [[0.06, 0.25], [0.2, 0.45], [0.4, 0.75]].entries()) {
            bands.push({ excess: 0, deg: 0 });
            const means = [];
            for (let deg = 0; deg < 360; deg++) {
              const c = Math.cos(deg * Math.PI / 180), sn = Math.sin(deg * Math.PI / 180);
              let sum = 0, k = 0, n = 0;
              for (let r = a * short; r <= b * short; r += 1, n++) {
                const x = Math.round(cx + r * c), y = Math.round(cy + r * sn);
                if (x < 0 || y < 0 || x >= W || y >= H) continue;
                sum += D[y * W + x]; k++;
              }
              means.push(k >= 0.6 * n ? sum / k : null);
            }
            for (let deg = 0; deg < 360; deg++) {
              if (means[deg] == null) continue;
              const side = [];
              for (let o = 4; o <= 10; o++) for (const sg of [-1, 1]) { const v = means[(deg + sg * o + 360) % 360]; if (v != null) side.push(v); }
              if (side.length < 8) continue;
              side.sort((p, q) => p - q);
              const ex = means[deg] - side[side.length >> 1];
              if (ex > best.excess) best = { excess: ex, deg, band };
              if (ex > bands[band].excess) bands[band] = { excess: ex, deg };
            }
          }
          return { ...best, bands };
        };
        window.__mwp = { m, G, views, read, core, disc, set: (v) => m.universeSetView(v),
          // The streak test at this view: the drawn frame against the glow alone.
          streaks: async () => {
            const glow = await import('./js/universe/layers/galaxyglow.js');
            read();
            const drawn = reduce();
            Object.assign(glow.glowProbe, { measured: 0, takeover: 0 });
            read();
            const alone = reduce();
            Object.assign(glow.glowProbe, { measured: 1, takeover: 1 });
            return { ...streaks(drawn, alone), finger: fingers(drawn, alone) };
          } };
      });
      // Settled: the Milky Way's layers ready and nothing loading (at most 30 s: a region tier may stay wanted).
      const settle = async () => {
        let d;
        for (let i = 0; i < 120; i++) {
          d = await page.evaluate(() => window.__mwp.m.universeDebug());
          if (['milkyway_stars', 'milkyway_sim'].every((l) => d.data?.layers?.[l]?.state === 'ready') && !d.data.waiting && !d.workers) break;
          await page.waitForTimeout(250);
        }
        return d;
      };
      const out = { tier: null, views: {}, sweep: [] };
      // The 8-bit leg: the core alone (the glow draws to the screen, not to the light buffer the fallback changes).
      for (const name of rgba8 ? ['face'] : ['face', 'tilt45', 'edge', 'rung']) {
        await page.evaluate((n) => window.__mwp.set(window.__mwp.views[n]), name);
        const d = await settle();
        out.tier = d?.tier ?? out.tier;
        for (const realOnly of [false, true]) {
          await page.evaluate((on) => window.__mwp.m.universeSetRealOnly(on), realOnly);
          const img = await page.evaluate(() => window.__mwp.read());
          if (pics) await writePng(path.join(pics, `mwphone-${tag}-${name}${realOnly ? '-realonly' : ''}-${device}-${ENGINE}.png`), img);
          if (name === 'face') {
            out.views[realOnly ? 'faceReal' : 'face'] = await page.evaluate(async () => {
              const core = window.__mwp.core();
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              const legend = [...document.querySelectorAll('#cosmos-legend p')].filter((p) => !p.hidden).map((p) => p.textContent).join(' | ');
              return { ...core, legend, glow: window.__mwp.m.universeDebug().layers.milkyway_glow.drawn };
            });
          }
        }
        await page.evaluate(() => window.__mwp.m.universeSetRealOnly(false));
      }
      for (const logD of rgba8 ? [] : [...SWEEP, ...SWEEP_PICS.filter((x) => !SWEEP.includes(x))]) {
        await page.evaluate((logD) => window.__mwp.set({ ...window.__mwp.views.rung, logD }), logD);
        await settle();
        for (const realOnly of logD === 20.35 ? [false, true] : [false]) {
          await page.evaluate((on) => window.__mwp.m.universeSetRealOnly(on), realOnly);
          const img = await page.evaluate(() => window.__mwp.read());
          if (pics && (SWEEP_PICS.includes(logD) || realOnly)) await writePng(path.join(pics, `mwphone-${tag}-handover-${logD}${realOnly ? '-realonly' : ''}-${device}-${ENGINE}.png`), img);
        }
        await page.evaluate(() => window.__mwp.m.universeSetRealOnly(false));
        if (SWEEP.includes(logD)) out.sweep.push({ logD, ...(await page.evaluate(() => window.__mwp.streaks())) });
      }
      const f = (x) => (x == null ? '-' : x.toFixed(x < 10 ? 2 : 0));
      const c = out.views.face;
      console.log(`      ${device} (tier ${out.tier}) face-on core: centre ${f(c.centre)}, bulge at 1.2 kpc ${f(c.bulge)}, bar ends ${f(c.bar)}, beside the bar ${f(c.beside)}, inner dust lanes ${f(c.lane)}, ridges ${f(c.ridge)}; ` +
        `inner 3 kpc mean ${f(c.inner.mean)}, spread ${f(c.inner.spread)}, white ${(100 * c.inner.white).toFixed(1)}%`);
      if (!rgba8) console.log(`      ${device} streaks, drawn less the glow alone along straight lines: strongest (where, direction) / 99th percentile: ` +
        out.sweep.map((s) => `10^${s.logD} ${f(s.step)} (${s.x}, ${s.y} px, ${s.deg} deg) / ${f(s.p99)}`).join('; '));
      if (!rgba8) console.log(`      ${device} fingers, rays from the Sun, drawn less the glow alone above their neighbours: ` +
        out.sweep.map((s) => `10^${s.logD} ${f(s.finger.excess)} (${s.finger.deg} deg, band ${s.finger.band}; by band ${s.finger.bands.map((b) => `${f(b.excess)} at ${b.deg}`).join(', ')})`).join('; '));
      out.errors = page.__errors.slice();
      results[device] = out;
    } finally { await ctx.close(); }
  }
  // Every check is made and printed before the first failure is reported.
  const failed = [];
  const check = (ok, what) => { if (!ok) { failed.push(what); console.log(`      NOT MET: ${what}`); } };
  const desk = results.desktop?.views.face;
  for (const [device, out] of Object.entries(results)) {
    const c = out.views.face, real = out.views.faceReal;
    check(out.errors.length === 0, `${device}: no page errors: ${out.errors.join('; ')}`);
    // Flagged, and gone with real data only.
    check(c.glow === 1 && /Nobody has seen the Milky Way from outside/.test(c.legend), `${device}: the glow is drawn and the legend says it is painted: ${c.legend}`);
    check(real.glow === 0 && !/simulated|illustrative|painted|Nobody has seen/.test(real.legend) && real.inner.mean < 0.3 * c.inner.mean,
      `${device}: real data only: no glow, no line about it, the core dark: ${real.inner.mean} against ${c.inner.mean}; ${real.legend}`);
    if (device === 'desktop' || !desk) continue;
    // A. The core as on the desktop (v160's phone: 25% of the inner 3 kpc white against 6%, its spread 0.14 against 0.34,
    // the bar 1.4 times the light beside it against 1.7).
    check(out.tier === 'phone', `${device}: drawn at the phone tier: ${out.tier}`);
    check(c.inner.white <= desk.inner.white + MWP.WHITE, `${device}: the core is not burnt white: ${(100 * c.inner.white).toFixed(1)}% of the inner 3 kpc against the desktop's ${(100 * desk.inner.white).toFixed(1)}%`);
    check(c.inner.spread >= MWP.SPREAD * desk.inner.spread, `${device}: the core keeps its structure: spread ${c.inner.spread.toFixed(2)} against the desktop's ${desk.inner.spread.toFixed(2)}`);
    check(c.bar / c.beside - 1 >= MWP.BAR * (desk.bar / desk.beside - 1), `${device}: the bar stands out of the lens: ${(c.bar / c.beside).toFixed(2)} against the desktop's ${(desk.bar / desk.beside).toFixed(2)}`);
  }
  // B. No straight streak of measured stars over the glow at the hand-over (v160: a cluster's line-of-sight finger).
  for (const [device, out] of Object.entries(results)) {
    for (const s of out.sweep) {
      if (s.logD < 20.35) continue;
      check(s.finger.excess <= MWP.FINGER, `${device} 10^${s.logD}: no finger of stars stands out along a ray from the Sun: ${s.finger.excess.toFixed(2)} (${s.finger.deg} deg)`);
      check(s.step <= MWP.STREAK, `${device} 10^${s.logD}: no straight streak where the measured stars meet the glow: ${s.step.toFixed(2)} at (${s.x}, ${s.y}) px, ${s.deg} deg`);
    }
  }
  assert(failed.length === 0, failed.join('\n      '));
});

// ---------------------------------------------------------------- done ---
await browser.close();
server.close();
await rm(path.join(CACHE, 'engine-test.html'), { force: true });

console.log(`\n${passed} passed, ${failures.length} failed, ${skips.length} skipped${filteredOut ? ` (${filteredOut} not selected by SCENARIOS)` : ''}${SHARD ? ` (shard ${SHARD.i + 1}/${SHARD.n}; ${shardedOut} in other shards)` : ''}` +
  `${failures.length ? ` — failed: ${failures.join('; ')}` : ''}${skips.length ? ` — skipped: ${skips.join('; ')}` : ''}`);
if (otherWay.length) console.log(`${otherWay.length} check${otherWay.length > 1 ? 's' : ''} proven another way on ${ENGINE}: ${otherWay.join('; ')}`);
if (skippedLegs.length) console.log(`${skippedLegs.length} leg${skippedLegs.length > 1 ? 's' : ''} of scenarios skipped on ${ENGINE} (the rest of each was run and checked): ${skippedLegs.join('; ')}`);
if (anomalies.length) console.log(`${anomalies.length} engine anomal${anomalies.length > 1 ? 'ies' : 'y'} met and worked around on ${ENGINE}: ${anomalies.join('; ')}`);
if (skips.length && process.env.ALLOW_SKIPS !== '1') {
  console.log(`${skips.length} scenario${skips.length > 1 ? 's' : ''} skipped: the run fails. Set ALLOW_SKIPS=1 to accept skips knowingly.`);
}
if (failures.length || (skips.length && process.env.ALLOW_SKIPS !== '1')) process.exitCode = 1;
