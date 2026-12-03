// Project Planetarium — service worker: caches the app shell (HTML/CSS/JS/data/
// icons) so revisits and the installed PWA start instantly. All sky data —
// HiPS tiles, TAP queries, photographs — is cross-origin and passes straight
// through to the network, always live.
//
// Strategy, per resource class (this ordering is why warm loads are fast):
//  · navigations — network-first, but RACED against a short timer: a fresh
//    index.html whenever the network answers within NAV_TIMEOUT_MS, the
//    cached page otherwise (an installed app on one bar of signal used to
//    show nothing for tens of seconds, until the fetch finally failed). A
//    late network answer still refreshes the cached page for next time;
//  · Action-refreshed data (data/…) — kept in DATA_CACHE, which is NOT
//    versioned, so a deploy no longer throws away the 10 MB galaxy map and
//    every other runtime file. Small files are stale-while-revalidate:
//    served from cache instantly, refreshed in the background for next time
//    (they change without a VERSION bump, so cache-first would stick).
//    Large files (LARGE_DATA) are revalidated at most once a day, with a
//    conditional request, so entering the 3-D mode does not re-download
//    10 MB each time — while a changed file still arrives within a day;
//  · versioned shell (js/css/icons) — CACHE-FIRST: immutable within a
//    VERSION, zero network round-trips on warm loads. Deploys bump VERSION,
//    the browser re-checks sw.js on navigation, the new worker installs a
//    fresh cache and takes over — and js/swboot.js reloads the page once
//    per new version when that happens mid-session, so "test right after
//    deploy" still works.
// (Pure network-first was the previous strategy; it paid one conditional
// request per asset per load — dozens of RTTs on mobile, felt like bloat.)

// NOTE: never list Action-generated data files (exoplanets_snapshot,
// constellations_lines/names/borders) here — they may not exist on a fresh
// deploy and one 404 fails the entire install. Runtime caching covers them.
// Bump together with js/version.js (shown in the About panel).
const VERSION = 'dsa-shell-v117';
// Runtime data, kept across deploys. Named under this app's own `dsa-`
// prefix (sibling projects share the origin), and deliberately NOT under
// `dsa-shell-`, which activation clears.
const DATA_CACHE = 'dsa-data';
// How long a navigation waits for the network before the cached page is
// shown instead.
const NAV_TIMEOUT_MS = 2500;
// Large runtime files: revalidated at most once per LARGE_MAX_AGE_MS.
const LARGE_DATA = /\/data\/desi_web\.bin$/;
const LARGE_MAX_AGE_MS = 24 * 3600 * 1000;

const SHELL = [
  './',
  'manifest.webmanifest',
  'css/style.css',
  'js/app.js',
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
  'js/objnames.js',
  'js/descriptions.js',
  'js/desidata.js',
  'js/earth3d.js',
  'js/cosmos3d.js',
  'js/desiworker.js', // module Worker: not reachable by the import walk
  // The v119 map (js/universe/), behind the development switch in
  // js/layersdock.js: what js/universe/mode.js loads.
  'js/universe/camera.js',
  'js/universe/data.js',
  'js/universe/geometry.js',
  'js/universe/gl.js',
  'js/universe/handover.js',
  'js/universe/input.js',
  'js/universe/labels.js',
  'js/universe/layer.js',
  'js/universe/layers/edge.js',
  'js/universe/layers/points.js',
  'js/universe/loader.js',
  'js/universe/markers.js',
  'js/universe/mode.js',
  'js/universe/scale.js',
  'js/universe/scene.js',
  'js/universe/shaders/chunks.js',
  'js/universe/shaders/points.js',
  'js/universe/shaders/shell.js',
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
  'js/viewstate.js',
  'js/version.js',
  'js/search.js',
  'js/services.js',
  'js/searchui.js',
  'js/skynow.js',
  'js/sound.js',
  'js/spectrum.js',
  'js/surveys.js',
  'js/starbloom.js',
  'js/suggest.js',
  'js/timesky.js',
  'js/timeui.js',
  'js/ui.js',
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

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VERSION)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'no-cache' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  // Delete ONLY this app's outdated SHELL caches. Project pages share one
  // origin (alexjcurry42.github.io), so an unscoped cleanup would silently
  // wipe any sibling project's caches on every update here. DATA_CACHE is
  // kept: it is not tied to a version. Runtime data an older version kept
  // in its own shell cache (before DATA_CACHE existed) is moved over first,
  // so this deploy does not cost a re-download either.
  e.waitUntil((async () => {
    const keys = await caches.keys();
    const old = keys.filter((k) => k.startsWith('dsa-shell-') && k !== VERSION);
    try {
      const data = await caches.open(DATA_CACHE);
      for (const k of old) {
        const c = await caches.open(k);
        for (const req of await c.keys()) {
          if (!new URL(req.url).pathname.includes('/data/') || await data.match(req)) continue;
          const res = await c.match(req);
          if (res && res.ok) await data.put(req, res);
        }
      }
    } catch (err) { /* best effort: the data is simply fetched again */ }
    await Promise.all(old.map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// When a large data file was last confirmed fresh, stored beside it as a
// tiny synthetic entry (a 10 MB body is never re-written just to stamp it).
const stampKey = (req) => new Request(new URL(req.url).pathname + '?dsa-checked');
async function checkedAt(cache, req) {
  const hit = await cache.match(stampKey(req));
  return hit ? Number(await hit.text()) || 0 : 0;
}
const stamp = (cache, req) => cache.put(stampKey(req), new Response(String(Date.now())));

// A large file: cached copy first; revalidated (conditionally, using the
// cached copy's validators) only when it was last confirmed over a day ago.
async function largeData(e, req) {
  const cache = await caches.open(DATA_CACHE);
  const hit = await cache.match(req);
  const refresh = async () => {
    const headers = {};
    const etag = hit?.headers.get('etag');
    const lm = hit?.headers.get('last-modified');
    if (etag) headers['If-None-Match'] = etag;
    if (lm) headers['If-Modified-Since'] = lm;
    // no-store: the conditional is ours, so a 304 reaches us as a 304.
    const res = await fetch(req.url, { cache: 'no-store', headers });
    if (res.status === 304) { await stamp(cache, req); return null; }
    if (res.ok) { await cache.put(req, res.clone()); await stamp(cache, req); }
    return res;
  };
  if (!hit) {
    const res = await refresh();
    return res || Response.error();
  }
  if (Date.now() - await checkedAt(cache, req) > LARGE_MAX_AGE_MS) {
    e.waitUntil(refresh().catch(() => null));
  }
  return hit;
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // sky data: always live

  // Media MUST bypass the worker: iOS fetches audio with Range headers and
  // rejects the full-body 200 a cache respondWith() would produce — the
  // Easter egg track simply refused to play through the old handler.
  if (e.request.headers.get('range') !== null || url.pathname.endsWith('.mp3')) return;

  // Navigations: network-first so a fresh deploy's index.html is never
  // missed — but only for NAV_TIMEOUT_MS; then the cached page. The
  // network request carries on either way and refreshes the cache when it
  // lands. (cache:'no-cache' forces etag revalidation past GitHub Pages'
  // max-age=600; navigations must be re-requested by URL because fetch()
  // rejects init options on mode:'navigate'.)
  if (e.request.mode === 'navigate') {
    const network = fetch(e.request.url, { cache: 'no-cache' })
      .then(async (res) => {
        // Cache as the offline shell ONLY a real HTML document: a
        // top-level navigation to a non-HTML in-scope asset (…/data/
        // tours.json, css/style.css) must not overwrite './' and make
        // the installed PWA open to raw JSON offline.
        if (res.ok && (res.headers.get('content-type') || '').includes('text/html')) {
          const c = await caches.open(VERSION);
          await c.put('./', res.clone());
        }
        return res;
      });
    // The refresh must outlive the response it lost the race to.
    e.waitUntil(network.catch(() => null));
    const cachedShell = () => caches.open(VERSION).then((c) => c.match('./'))
      .then((hit) => hit || caches.match('./'));
    e.respondWith((async () => {
      let timer;
      const late = new Promise((resolve) => { timer = setTimeout(() => resolve('late'), NAV_TIMEOUT_MS); });
      const first = await Promise.race([network.then((res) => ({ res }), () => ({ failed: true })), late]);
      clearTimeout(timer);
      if (first !== 'late' && first.res) return first.res;
      const hit = await cachedShell();
      if (hit) return hit;
      // Nothing cached (a first visit): the network is all there is.
      return network.catch(() => Response.error());
    })());
    return;
  }

  // Action-refreshed data, in the unversioned DATA_CACHE.
  if (url.pathname.includes('/data/')) {
    if (LARGE_DATA.test(url.pathname)) {
      e.respondWith(largeData(e, e.request).catch(() => caches.match(e.request).then((hit) => hit || Response.error())));
      return;
    }
    // Small files: stale-while-revalidate — instant from cache, silently
    // refreshed behind for the next load. The background refresh must
    // OUTLIVE the response: without waitUntil, returning the cached hit
    // lets the browser kill the worker mid-refresh, leaving short sessions
    // stale indefinitely.
    const refresh = caches.open(DATA_CACHE).then((c) =>
      fetch(e.request, { cache: 'no-cache' })
        .then(async (res) => {
          if (res.ok) await c.put(e.request, res.clone());
          return res;
        })
        .catch(() => null)
    );
    e.waitUntil(refresh);
    e.respondWith((async () => {
      // A file the shell precached (offline start on a fresh install) is
      // in this version's cache until its first refresh lands here.
      const hit = await (await caches.open(DATA_CACHE)).match(e.request)
        || await (await caches.open(VERSION)).match(e.request);
      return hit || refresh.then((res) => res || Response.error());
    })());
    return;
  }

  // Versioned shell: cache-first. Immutable within a VERSION — a warm load
  // costs zero network round-trips.
  // Match within THIS version's cache only: the global caches.match walks
  // caches in creation order and could serve the OLD version's asset in
  // the brief claim-before-activate-cleanup overlap.
  e.respondWith(
    caches.open(VERSION).then((c) => c.match(e.request)).then((hit) => hit ||
      fetch(e.request, { cache: 'no-cache' }).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(e.request, copy));
        }
        return res;
      })
    )
  );
});

// js/swboot.js asks which version is running, so its reload guard is per
// version rather than per session.
self.addEventListener('message', (e) => {
  if (e.data?.type === 'dsa-version' && e.ports?.[0]) e.ports[0].postMessage({ version: VERSION });
});
