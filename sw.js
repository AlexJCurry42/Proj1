// Project Planetarium — service worker. Keeps the app shell (the page, its
// styles, code and icons, and the data released with them) so revisits and
// the installed PWA start instantly and offline, and keeps runtime data
// across deploys. All sky data — HiPS tiles, TAP queries, photographs — is
// cross-origin and never handled here: always live.
//
// One strategy per class of same-origin GET request (route() decides which):
//  · the start page (a navigation to the app's own URL) — the network's
//    page when it is this app's and arrives within NAV_TIMEOUT_MS, else the
//    page this VERSION installed: an installed app on one bar of signal
//    opens in seconds, and an error, or a redirect to someone else's page
//    (a captive Wi-Fi portal), never hides a working app. The network's
//    answer is shown but never stored;
//  · shell files (every path in SHELL) — CACHE-FIRST from this VERSION's
//    cache: zero network round-trips on a warm load. That cache is written
//    at install and never again, each file fetched under a version query,
//    so a VERSION is one consistent set of files, bundled data included.
//    Deploys bump VERSION, the browser re-checks sw.js on navigation, the
//    new worker installs its own cache and takes over — and js/swboot.js
//    reloads the page once per new version when that happens mid-session;
//  · the large runtime file (LARGE_DATA) — the copy in DATA_CACHE,
//    revalidated at most once per LARGE_MAX_AGE_MS with a conditional
//    request, so entering the 3-D mode does not download 10 MB each time
//    while a changed file still arrives within a day;
//  · other runtime data (data/… outside SHELL: the files the refresh
//    workflow rewrites without a VERSION bump) — stale-while-revalidate in
//    DATA_CACHE: the cached copy at once, a fresh one fetched behind it for
//    next time.
//  · the map of the universe's data (universe/, DATA-DESIGN A2): files under
//    universe/<stamp>/… never change under their URL (a file keeps its path
//    while its data is unchanged), so they are CACHE-FIRST in UNIVERSE_CACHE
//    and never revalidated: a second visit, a new shell version and a new
//    build that left them alone download none of them again.
//    universe/meta.json, which names every file of the current build, is the
//    network's when it answers within NAV_TIMEOUT_MS, else the cached copy
//    (offline, or a connection that hangs), stored afresh whenever it does
//    answer; then every stored file it no longer names is deleted, and only
//    those (ENGINE-DESIGN 8.4).
//  · the bodies' surface tiles (universe/tiles/<body>/…, js/universe/bodystream.js,
//    FORMATS.md section 6), fetched only once a body is approached: a body's
//    index.json is the network's when it answers within NAV_TIMEOUT_MS, else
//    the stored copy; a fresh index that differs from the stored one forgets
//    that body's stored tiles. Tiles are CACHE-FIRST in their own TILE_CACHE,
//    which keeps at most TILE_CACHE_MAX of them (the oldest stored go first).
//    None of it is part of the shell or of a build's meta.json.
// Everything else goes to the network untouched: other pages, media and
// Range requests, URLs with a query string, files that are neither shell
// nor data.
//
// DATA_CACHE is not versioned, so a deploy does not throw the 10 MB galaxy
// map away. It never holds a SHELL path: an old copy there would shadow the
// data a new version was released with.
//
// Cache storage failing (a quota, a full disk) is never the user's problem:
// a read that fails counts as a miss and a write that fails as a copy not
// kept, and the response goes through either way.

// Bump together with js/version.js (shown in the About panel).
const VERSION = 'dsa-shell-v165';
// Runtime data, kept across deploys. Named under this app's own `dsa-`
// prefix (sibling projects share the origin), and deliberately NOT under
// `dsa-shell-`, which activation clears.
const DATA_CACHE = 'dsa-data';
// How long the start page waits for the network before the installed page
// is shown instead.
const NAV_TIMEOUT_MS = 2500;
const LARGE_DATA = ['data/desi_web.bin'];
// The map's data, kept across deploys and keyed by build: not versioned, not under `dsa-shell-`.
const UNIVERSE_CACHE = 'dsa-universe';
const LARGE_MAX_AGE_MS = 24 * 3600 * 1000;
// The bodies' surface tiles, kept across deploys apart from everything else, capped by count: about
// 20 KB a 256 px JPEG tile, so some 60 MB at most (an estimate; Cache Storage reports no sizes).
const TILE_CACHE = 'dsa-tiles';
const TILE_CACHE_MAX = 3000;

// Everything one VERSION consists of. A change to any of these files needs
// a new VERSION to reach returning visitors (tools/shell-lock.mjs guards
// that), so never list a data file the refresh workflow rewrites
// (exoplanets_snapshot, constellations_lines/names/borders, …): it would
// change under an unchanged VERSION, and it may not exist on a fresh
// deploy, where one 404 fails the whole install. DATA_CACHE covers those.
const SHELL = [
  './',
  'manifest.webmanifest',
  'css/style.css',
  'js/app.js',
  'js/startup.js',
  'js/skyengine.js',
  'js/watchdog.js',
  'js/skytap.js',
  'js/skysession.js',
  'js/tappedsource.js',
  'js/parallax.js',
  'js/capabilities.js',
  'js/limitedmode.js',
  'js/astro.js',
  'js/blackholes.js',
  'js/catalogs.js',
  'js/clock.js',
  'js/dock.js',
  'js/conesearch.js',
  'js/constellations.js',
  'js/horizon.js',
  'js/markerfade.js',
  'js/markers.js',
  'js/motion.js',
  'js/net.js',
  'js/cameraowner.js',
  'js/navstate.js',
  'js/commands.js',
  'js/objnames.js',
  'js/descriptions.js',
  'js/desidata.js',
  'js/earth3d.js',
  'js/cosmos3d.js',
  'js/desiworker.js', // module Worker: not reachable by the import walk
  // The v119 map (js/universe/), behind the development switch in
  // js/mapentry.js: what js/universe/mode.js loads.
  'js/universe/camera.js',
  'js/universe/bodies.js',
  'js/universe/bodystream.js',
  'js/universe/bodytiles.js',
  'js/universe/relief.js',
  'js/universe/atmosphere.js',
  'js/universe/shaders/atmosphere.js',
  'js/universe/sun.js',
  'js/universe/moons.js',
  'js/universe/shaders/sun.js',
  'js/universe/chunks.js',
  'js/universe/data.js',
  'js/universe/decodepool.js',
  'js/universe/decodeworker.js', // module Worker: not reachable by the import walk
  'js/universe/exposure.js',
  'js/universe/geometry.js',
  'js/universe/gl.js',
  'js/universe/handover.js',
  'js/universe/input.js',
  'js/universe/labels.js',
  'js/universe/layer.js',
  'js/universe/layers/bodies.js',
  'js/universe/layers/edge.js',
  'js/universe/layers/points.js',
  'js/universe/layers/rings.js',
  'js/universe/layers/galaxyglow.js',
  'js/universe/loader.js',
  'js/universe/localgroup.js',
  'js/universe/galaxymodel.js',
  'js/universe/shaders/galaxymodel.js',
  'js/universe/markers.js',
  'js/universe/mode.js',
  'js/universe/sbf.js',
  'js/universe/scale.js',
  'js/universe/scene.js',
  'js/universe/shaders/bodies.js',
  'js/universe/shaders/relief.js',
  'js/universe/shaders/chunks.js',
  'js/universe/shaders/composite.js',
  'js/universe/shaders/points.js',
  'js/universe/shaders/rings.js',
  'js/universe/shaders/shell.js',
  'js/universe/smallbodies.js',
  'js/universe/solarsystem.js',
  'js/universe/tiers.js',
  'js/universe/units.js',
  'js/universe/upc.js',
  'js/observer.js',
  'js/overlay.js',
  'js/planets.js',
  'js/planetslayer.js',
  'js/prefs.js',
  'js/render3d.js',
  'js/iss.js',
  'js/loccard.js',
  'js/nightboot.js',
  'js/bootbar.js',
  'js/bootband.js',
  'js/swboot.js',
  'js/centerid.js',
  'js/constellation.js',
  'js/grid.js',
  'js/guide.js',
  'js/layersdock.js',
  'js/mapentry.js',
  'js/viewstate.js',
  'js/version.js',
  'js/search.js',
  'js/services.js',
  'js/searchui.js',
  'js/skynow.js',
  'js/sound.js',
  'js/spectrum.js',
  'js/surveys.js',
  'js/tilesignal.js',
  'js/skylayers.js',
  'js/testhooks.js',
  'js/starbloom.js',
  'js/suggest.js',
  'js/timesky.js',
  'js/timeui.js',
  'js/ui.js',
  'js/gestures.js',
  'js/toast.js',
  'js/coordformat.js',
  'js/simbad.js',
  'js/lightbox.js',
  'js/detailpanel.js',
  'js/tours.js',
  'js/vendor/aladin/aladin.js',
  'js/vendor/aladin/loader.js',
  'js/vendor/satellite/common-types.js',
  'js/vendor/satellite/constants.js',
  'js/vendor/satellite/ext.js',
  'js/vendor/satellite/io.js',
  'js/vendor/satellite/propagation.js',
  'js/vendor/satellite/transforms.js',
  'js/vendor/satellite/propagation/SatRec.js',
  'js/vendor/satellite/propagation/dpper.js',
  'js/vendor/satellite/propagation/dscom.js',
  'js/vendor/satellite/propagation/dsinit.js',
  'js/vendor/satellite/propagation/dspace.js',
  'js/vendor/satellite/propagation/gstime.js',
  'js/vendor/satellite/propagation/initl.js',
  'js/vendor/satellite/propagation/propagate.js',
  'js/vendor/satellite/propagation/sgp4.js',
  'js/vendor/satellite/propagation/sgp4init.js',
  'data/blackholes_stellar.json',
  'data/brightstars_seed.json',
  'data/blackholes_supermassive.json',
  'data/constellations.json',
  'data/messier_ngc.json',
  'data/object_types.json',
  'data/renders.json',
  'data/tours.json',
  'assets/earth_land.png',
  'assets/icon-180.png',
  'assets/icon-192.png',
  'assets/icon-512.png'
];

// The folder the app is served from, and the request classes as pathnames.
const APP = new URL('./', self.location.href);
const paths = (list) => new Set(list.map((u) => new URL(u, APP).pathname));
const SHELL_PATHS = paths(SHELL);
const START_PATHS = paths(['./', 'index.html']);
const LARGE_PATHS = paths(LARGE_DATA);
const DATA_PATH = new URL('data/', APP).pathname;
const isRuntimeData = (url) => url.pathname.startsWith(DATA_PATH) && !SHELL_PATHS.has(url.pathname);
const UNIVERSE_PATH = new URL('universe/', APP).pathname;
const UNIVERSE_META = new URL('universe/meta.json', APP).pathname;
// universe/<stamp>/<file>: a folder is named like u-20261204-414e5a1.
const TILES_PATH = new URL('universe/tiles/', APP).pathname;
const isTileIndex = (pathname) => /^[\w-]+\/index\.json$/.test(pathname.slice(TILES_PATH.length));
const isUniverseFile = (pathname) => pathname.startsWith(UNIVERSE_PATH) && /^[\w.-]+\//.test(pathname.slice(UNIVERSE_PATH.length));

// Cache keys are pathnames throughout: no query string, no fragment, and no
// request headers for a stored `Vary` to be compared with.
async function cached(cacheName, path) {
  try { return await (await caches.open(cacheName)).match(path); } catch (err) { return undefined; }
}
async function keep(cacheName, path, res) {
  try { await (await caches.open(cacheName)).put(path, res); return true; } catch (err) { return false; }
}
// Worth keeping: the whole file, from where it was asked for. Not an error
// page, not partial content, not a redirect's destination.
const complete = (res) => res.status === 200 && !res.redirected;
// A shell file as this VERSION's: no CDN edge can still hold the previous
// deploy's copy under a URL that did not exist before this one.
const versioned = (path) => `${path}?v=${VERSION}`;
// The same answer without the URL it was fetched from, so that what is
// served for a plain URL does not claim to be the versioned one (relative
// imports and import.meta.url resolve against it).
const detached = (res, body) => new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });

// ---- install: the whole shell, or nothing ----
// Every file is downloaded in full before any is stored, and one that does
// not arrive whole fails the install: the previous version keeps running,
// untouched, and the browser tries again on the next visit.
self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const files = await Promise.all([...SHELL_PATHS].map(async (path) => {
      const res = await fetch(versioned(path), { cache: 'no-cache', redirect: 'error' });
      if (res.status !== 200) throw new Error(`${path} answered ${res.status}`);
      return [path, detached(res, await res.blob())];
    }));
    const shell = await caches.open(VERSION);
    await Promise.all(files.map(([path, res]) => shell.put(path, res)));
    await self.skipWaiting();
  })());
});

// ---- activate: only this VERSION's shell stays ----
self.addEventListener('activate', (e) => {
  // Delete ONLY this app's outdated shell caches: project pages share one
  // origin (alexjcurry42.github.io), so an unscoped cleanup would wipe a
  // sibling project's caches on every update here.
  e.waitUntil((async () => {
    const outdated = (await caches.keys()).filter((k) => k.startsWith('dsa-shell-') && k !== VERSION);
    await tidyData(outdated).catch(() => null);   // best effort: data is simply fetched again
    await Promise.all(outdated.map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// DATA_CACHE holds runtime data only. A SHELL path found there is deleted
// (a file can join SHELL in a later version, and pre-release builds of v118
// stored bundled data there). Runtime data that versions before DATA_CACHE
// existed kept in their own shell cache is moved over before that cache
// goes, so updating from one does not cost a 10 MB download.
async function tidyData(outdated) {
  const data = await caches.open(DATA_CACHE);
  for (const req of await data.keys()) {
    if (SHELL_PATHS.has(new URL(req.url).pathname)) await data.delete(req);
  }
  for (const name of outdated) {
    const old = await caches.open(name);
    for (const req of await old.keys()) {
      const url = new URL(req.url);
      if (!isRuntimeData(url) || url.search || await data.match(url.pathname)) continue;
      const res = await old.match(req);
      if (res && complete(res)) await keep(DATA_CACHE, url.pathname, res);
    }
  }
}

// ---- the start page ----
// Network-first, so a new deploy's page is seen at once — but only a page
// that is this app's: a 200 HTML answer, asked for under this VERSION (a
// CDN edge cannot answer with an older page than the code beside it), with
// a redirect handed back unfollowed. Anything else — late, unreachable, an
// error status, a redirect — gives way to the installed page. With no
// installed page (its cache was lost) the network's answer is all there is,
// whatever it says: the browser follows the redirect or shows the error
// page, as it would without a worker.
async function startPage(e, url) {
  const giveUp = new AbortController();
  // By URL: fetch() refuses init options on a navigation request itself.
  const network = fetch(versioned(url.pathname), { cache: 'no-cache', redirect: 'manual', signal: giveUp.signal })
    .then((res) => (res.status === 200 ? detached(res, res.body) : res), () => null);
  let timer;
  const inTime = await Promise.race([network, new Promise((resolve) => { timer = setTimeout(resolve, NAV_TIMEOUT_MS); })]);
  clearTimeout(timer);
  const isApp = (res) => res.status === 200 && (res.headers.get('content-type') || '').includes('text/html');
  if (inTime && isApp(inTime)) return inTime;
  const installed = await cached(VERSION, APP.pathname);
  if (installed) { giveUp.abort(); return installed; }
  return await network || Response.error();
}

// ---- shell files ----
// A file missing from the cache (storage was lost) comes from the network
// and is not stored: only install writes this VERSION's cache.
async function shellFile(e, url) {
  return await cached(VERSION, url.pathname) || fetch(e.request);
}

// ---- runtime data ----
// The refresh must OUTLIVE the response: without waitUntil, returning the
// cached copy lets the browser stop the worker mid-refresh, leaving short
// sessions stale indefinitely.
async function runtimeData(e, url) {
  const fresh = fetch(e.request, { cache: 'no-cache' }).then((res) => {
    if (complete(res)) e.waitUntil(keep(DATA_CACHE, url.pathname, res.clone()));
    return res;
  });
  e.waitUntil(fresh.catch(() => null));
  return await cached(DATA_CACHE, url.pathname) || fresh;
}

// When the large file was last confirmed fresh, stored beside it as a tiny
// entry of its own (a 10 MB body is never re-written just to stamp it).
const stampPath = (path) => `${path}?dsa-checked`;
const stamp = (path) => keep(DATA_CACHE, stampPath(path), new Response(String(Date.now())));
async function checkedAt(path) {
  const hit = await cached(DATA_CACHE, stampPath(path));
  return hit ? Number(await hit.text()) || 0 : 0;
}

// The cached copy, as long as it was confirmed within LARGE_MAX_AGE_MS.
// Past that it still answers at once and is revalidated behind the
// response, with its own validators. With no copy, the download streams to
// the page while it is stored. Only a copy stored whole is stamped, so a
// write that failed is tried again on the next use.
async function largeData(e, url) {
  const path = url.pathname;
  const copy = await cached(DATA_CACHE, path);
  if (copy && Date.now() - await checkedAt(path) < LARGE_MAX_AGE_MS) return copy;
  const headers = {};
  const etag = copy?.headers.get('etag');
  const modified = copy?.headers.get('last-modified');
  if (etag) headers['If-None-Match'] = etag;
  if (modified) headers['If-Modified-Since'] = modified;
  // no-store: the conditional is ours, so a 304 reaches us as a 304.
  const fresh = fetch(path, { cache: 'no-store', headers }).then((res) => {
    if (res.status === 304) e.waitUntil(stamp(path));
    // The page reads `res` itself only when there was no copy to give it.
    else if (complete(res)) e.waitUntil(keep(DATA_CACHE, path, copy ? res : res.clone()).then((kept) => kept && stamp(path)));
    return res;
  });
  if (!copy) return fresh;
  e.waitUntil(fresh.catch(() => null));
  return copy;
}

// ---- the map's data ----
// A data file: the stored copy, or the network's, stored whole.
async function universeFile(e, url) {
  const copy = await cached(UNIVERSE_CACHE, url.pathname);
  if (copy) return copy;
  const res = await fetch(url.pathname);
  if (complete(res)) e.waitUntil(keep(UNIVERSE_CACHE, url.pathname, res.clone()));
  return res;
}

// After a fresh meta.json is stored: delete every stored data file it no
// longer names (meta.base + file.path, relative to it). Files a new build
// left unchanged keep their path, so they stay; old ones never accumulate.
// A meta.json that does not parse deletes nothing.
async function forgetUnnamed(res) {
  try {
    const meta = await res.json();
    if (typeof meta?.base !== 'string' || !Array.isArray(meta.files)) return;
    const named = new Set(meta.files.map((f) => new URL(meta.base + f.path, new URL(UNIVERSE_META, APP)).pathname));
    const cache = await caches.open(UNIVERSE_CACHE);
    for (const req of await cache.keys()) {
      const p = new URL(req.url).pathname;
      if (isUniverseFile(p) && !named.has(p)) await cache.delete(req);
    }
  } catch (err) { /* tidied next time */ }
}

// meta.json: the network's answer if it comes within NAV_TIMEOUT_MS (it names
// the current build), else the stored copy, as the start page does: a
// connection that hangs must not hold the map. The network's answer is
// stored whenever it arrives, for next time, and the files it no longer
// names are then forgotten; with no stored copy the page waits for the
// network, as it would without a worker.
async function universeMeta(e, url) {
  const network = fetch(url.pathname, { cache: 'no-cache' }).then((res) => {
    if (complete(res)) {
      const tidy = res.clone();
      e.waitUntil(keep(UNIVERSE_CACHE, url.pathname, res.clone()).then((kept) => kept && forgetUnnamed(tidy)));
    }
    return res;
  }, () => null);
  e.waitUntil(network);
  let timer;
  const inTime = await Promise.race([network, new Promise((resolve) => { timer = setTimeout(resolve, NAV_TIMEOUT_MS); })]);
  clearTimeout(timer);
  if (inTime?.ok) return inTime;
  const copy = await cached(UNIVERSE_CACHE, url.pathname);
  if (copy) return copy;
  return inTime || await network || Response.error();
}

// ---- the bodies' surface tiles ----
// A tile: the stored copy, or the network's, stored whole; past TILE_CACHE_MAX
// the oldest stored tiles are deleted (checked every TILE_TRIM_EVERY stores).
const TILE_TRIM_EVERY = 64;
let tilesStored = 0;
async function tileFile(e, url) {
  const copy = await cached(TILE_CACHE, url.pathname);
  if (copy) return copy;
  const res = await fetch(url.pathname);
  if (complete(res)) {
    e.waitUntil(keep(TILE_CACHE, url.pathname, res.clone()).then((kept) => (kept && ++tilesStored % TILE_TRIM_EVERY === 0 ? trimTiles() : null)));
  }
  return res;
}
async function trimTiles() {
  try {
    const cache = await caches.open(TILE_CACHE);
    const keys = await cache.keys();   // in the order stored
    for (const req of keys.slice(0, Math.max(0, keys.length - TILE_CACHE_MAX))) await cache.delete(req);
  } catch (err) { /* trimmed next time */ }
}
// A body's index: the network's within NAV_TIMEOUT_MS (stored afresh), else the
// stored copy. When the network's differs from the stored one, the body's map
// changed: its stored tiles are forgotten, so old and new never mix.
async function tileIndex(e, url) {
  const stored = await cached(TILE_CACHE, url.pathname);
  const network = fetch(url.pathname, { cache: 'no-cache' }).then((res) => {
    if (complete(res)) e.waitUntil(storeTileIndex(url.pathname, res.clone(), stored?.clone()));
    return res;
  }, () => null);
  e.waitUntil(network);
  let timer;
  const inTime = await Promise.race([network, new Promise((resolve) => { timer = setTimeout(resolve, NAV_TIMEOUT_MS); })]);
  clearTimeout(timer);
  if (inTime?.ok) return inTime;
  return stored || inTime || await network || Response.error();
}
async function storeTileIndex(path, res, stored) {
  try {
    const text = await res.text();
    if (stored && await stored.text() !== text) {
      const folder = path.slice(0, path.lastIndexOf('/') + 1);
      const cache = await caches.open(TILE_CACHE);
      for (const req of await cache.keys()) if (new URL(req.url).pathname.startsWith(folder)) await cache.delete(req);
    }
    await keep(TILE_CACHE, path, new Response(text, { status: 200, headers: res.headers }));
  } catch (err) { /* stored next time */ }
}

// ---- which strategy answers a request (none: the network, untouched) ----
function route(req, url) {
  if (req.method !== 'GET' || url.origin !== self.location.origin) return null; // sky data: always live
  // Media MUST bypass the worker: iOS fetches audio with Range headers and
  // rejects the full-body 200 a cache would answer with.
  if (req.headers.has('range') || url.pathname.endsWith('.mp3')) return null;
  if (req.mode === 'navigate') return START_PATHS.has(url.pathname) ? startPage : null;
  if (url.search) return null;
  if (SHELL_PATHS.has(url.pathname)) return shellFile;
  if (LARGE_PATHS.has(url.pathname)) return largeData;
  if (url.pathname === UNIVERSE_META) return universeMeta;
  if (url.pathname.startsWith(TILES_PATH)) return isTileIndex(url.pathname) ? tileIndex : tileFile;
  if (isUniverseFile(url.pathname)) return universeFile;
  if (isRuntimeData(url)) return runtimeData;
  return null;
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  const strategy = route(e.request, url);
  if (strategy) e.respondWith(strategy(e, url));
});

// js/swboot.js asks which version is running, so its reload guard is per
// version rather than per session.
self.addEventListener('message', (e) => {
  if (e.data?.type === 'dsa-version' && e.ports?.[0]) e.ports[0].postMessage({ version: VERSION });
});
