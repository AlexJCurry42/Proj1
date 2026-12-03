// Project Planetarium — service-worker bootstrap. Loaded from index.html
// (the one file that is always network-first and therefore always fresh)
// rather than from app.js, which is cache-first and can be a version
// behind — a stale app.js can't be trusted to notice its own staleness.
// External same-origin file (was inline) so the Content-Security-Policy
// needs no 'unsafe-inline' for scripts.
//
// Every load forces a cache-bypassing re-check of sw.js (reg.update()
// ignores the HTTP cache; GitHub Pages' max-age=600 on sw.js otherwise
// delays pickup, and iOS PWAs re-check lazily). When a NEW version's
// worker takes over mid-session, reload once so the page runs matching
// assets instead of fresh HTML on stale CSS/JS.
//
// The reload guard is per VERSION, not per session: a second deploy during
// the same session must reload again, or the old modules keep running
// beside newly imported lazy ones from the new version. It cannot loop:
// the page reloads at most once for any one version (the new worker is
// asked which version it is), never for a version it is already running,
// and at most MAX_RELOADS times in one tab session whatever happens.
//
// Registered on https, and on localhost / 127.0.0.1 (secure contexts too),
// which is how the browser suite exercises the worker.
const SW_ALLOWED = location.protocol === 'https:'
  || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
if ('serviceWorker' in navigator && SW_ALLOWED) {
  const MAX_RELOADS = 3;
  const KEY = 'dsa-swreloaded';
  const hadController = !!navigator.serviceWorker.controller;
  // Which version a worker is running; null when it does not say in time.
  /** @param {ServiceWorker | null | undefined} worker @returns {Promise<string | null>} */
  const versionOf = (worker) => new Promise((resolve) => {
    if (!worker || typeof MessageChannel !== 'function') { resolve(null); return; }
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 3000);
    ch.port1.onmessage = (e) => { clearTimeout(timer); resolve(e.data?.version || null); };
    try { worker.postMessage({ type: 'dsa-version' }, [ch.port2]); } catch (err) { clearTimeout(timer); resolve(null); }
  });
  // The version this page's code came from: the controlling worker's, or,
  // on a first visit, that of the worker whose install then claims the page
  // (the page and that worker came from the same deploy).
  let controlled = hadController;
  let loadedUnder = hadController ? versionOf(navigator.serviceWorker.controller) : Promise.resolve(null);
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', async () => {
    if (reloading) return;
    // First-ever install also fires this (clients.claim): nothing is stale.
    if (!controlled) {
      controlled = true;
      loadedUnder = versionOf(navigator.serviceWorker.controller);
      return;
    }
    const [was, now] = await Promise.all([loadedUnder, versionOf(navigator.serviceWorker.controller)]);
    if (was && now && was === now) return;          // same version: nothing to match up
    const tag = now || 'unknown';
    let state;
    try { state = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (err) { state = null; }
    // Older builds stored '1' here (one reload per session): read as a
    // reload for an unknown version.
    if (!state || typeof state !== 'object') state = { versions: state ? ['unknown'] : [], count: state ? 1 : 0 };
    if (state.versions.includes(tag) || state.count >= MAX_RELOADS) return;
    state.versions.push(tag);
    state.count++;
    try { sessionStorage.setItem(KEY, JSON.stringify(state)); } catch (err) { return; }   // no storage: no guard, no reload
    reloading = true;
    location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then((reg) => reg.update())
    .catch((err) => {
      // Shell caching is optional — the app runs fine without it — but a
      // failed install must be VISIBLE (console + the ?debug=1 pane), not
      // silently degrade offline support.
      console.warn('Service worker registration failed (offline support disabled):', err?.message || err);
    });
}
