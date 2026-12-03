// Project Planetarium — the boot loading bar's driver. Loaded as a CLASSIC
// blocking script right after the boot-screen markup, so it runs before
// anything else has even started downloading (it was inline until the
// Content-Security-Policy arrived: external same-origin scripts keep the
// policy free of 'unsafe-inline'). app.js reports milestones and retires the
// screen with 'dsa:boot' events on document (detail {to, expectMs} or
// {done, force}); this script announces itself with 'dsa:bootbar' once it is
// listening. Events, not a window global: the app keeps none.

// Frame-buster: a meta-delivered CSP cannot set frame-ancestors, so this is
// the only way to stop a hostile page from framing the app and redressing
// the geolocation-consent tap. Runs before the app paints; a no-op at top
// level (top === self).
if (window.top !== window.self) {
  try { window.top.location = window.self.location.href; }
  catch (e) { document.documentElement.style.display = 'none'; } // cross-origin: at least don't render
}

// (Night-vision red mode is applied before this, ahead of the cover's
// markup, by js/nightboot.js.)

(() => {
  const fill = document.getElementById('boot-fill');
  let target = 12, shown = 0, timer = null;
  // Ease toward the current stage's cap so the bar keeps breathing while a
  // slow stage (the wasm engine download + compile) is still in flight —
  // asymptotic, so it never falsely reaches the cap.
  timer = setInterval(() => {
    shown = Math.min(target, shown + Math.max(0.35, (target - shown) * 0.10));
    fill.style.width = shown + '%';
  }, 120);

  // The screen lifts only when BOTH conditions hold: the chrome is wired
  // (app.js calls done()) AND the sky has started painting. The old
  // behaviour retired on wiring alone — with a warm wasm cache the engine
  // came up in a blink, the cover vanished, and the user watched the sky
  // tile in from black for a second. The next one lifted 0.7 s after the
  // engine's first AL:Resource.fetched event — but that fires when a
  // survey's descriptor request SETTLES, success or failure, so the cover
  // could lift seconds before any sky painted (measured: 1.7 s, against a
  // first tile at 5.0 s).
  //
  // The signal now is the one the sky watchdog uses (js/skylayers.js): a
  // resource-timing entry for a real HiPS TILE — a `Norder…/Dir…/Npix…` or
  // `Norder…/Allsky` image — that did not fail. Any band's tile counts (the
  // watchdog may have moved the sky to another band). A short beat after it
  // masks the tile-in, then the cover lifts. Where resource timing is not
  // available the descriptor event is all there is, as before.
  let chromeReady = false, skyPainting = false, retired = false;
  function retire() {
    if (retired || !chromeReady || !skyPainting) return;
    retired = true;
    if (timer) { clearInterval(timer); timer = null; }
    fill.style.width = '100%';
    const el = document.getElementById('boot-screen');
    el.classList.add('boot-out');
    setTimeout(() => el.remove(), 500);
  }
  const TILE_RE = /\/Norder\d+\/(Dir\d+\/Npix\d+|Allsky)\.(jpe?g|png|webp)(\?|$)/i;
  // responseStatus is exposed for CORS fetches (every tile: WebGL needs
  // CORS) where the browser implements it; where it does not, a tile entry
  // is taken at its word (failed connections leave no entry).
  const realTile = (e) => TILE_RE.test(e.name) && !(e.responseStatus >= 300);
  const PAINT_BEAT_MS = 400;
  let sawTile = false;
  const tileArrived = () => {
    if (sawTile) return;
    sawTile = true;
    try { performance.mark('dsa:first-tile'); } catch (e) { /* diagnostics and the browser suite only */ }
    setTimeout(() => { skyPainting = true; retire(); }, PAINT_BEAT_MS);
  };
  let tileObserver = null;
  try {
    tileObserver = new PerformanceObserver((list) => {
      if (list.getEntries().some(realTile)) { tileObserver.disconnect(); tileArrived(); }
    });
    tileObserver.observe({ type: 'resource', buffered: true });
  } catch (e) {
    tileObserver = null;
    // No resource timing: hold the cover a beat past the first descriptor
    // fetch, the best signal left. This listener is registered before the
    // engine (or even app.js) runs, so it can't miss it.
    document.addEventListener('AL:Resource.fetched', function onFetch() {
      document.removeEventListener('AL:Resource.fetched', onFetch);
      setTimeout(() => { skyPainting = true; retire(); }, 700);
    });
  }
  // Ceiling: a blocked or offline CDN never paints a sky — the cover must
  // still lift so it can never trap taps behind a full-screen div. (The
  // browser suite may lengthen it, to watch the tile signal alone: it puts
  // its overrides under the key js/testhooks.js documents, which this
  // classic script cannot import, so it reads that one value itself.)
  let ceilingOverride = 0;
  try { ceilingOverride = Number(JSON.parse(sessionStorage.getItem('dsa-testhooks') || 'null')?.bootCeilingMs) || 0; } catch (e) { /* no storage */ }
  const SKY_CEILING_MS = ceilingOverride > 0 ? ceilingOverride : 4500;
  setTimeout(() => { skyPainting = true; retire(); }, SKY_CEILING_MS);

  // STALL ceiling. The one above only forces `skyPainting`; `chromeReady` is
  // set by exactly one thing, app.js reaching done(). So anything that kept
  // app.js from getting there — a fetch that hangs instead of failing, a
  // module that never resolves, a throw outside its own try — left this
  // OPAQUE, full-screen, z-400 cover up forever, with the fatal-error banner
  // (z-150) sitting uselessly beneath it. Nothing may hold the cover
  // indefinitely, so a boot that has STALLED lifts it and says so.
  //
  // Stalled, not merely slow: on a slow link the 2.4 MB engine alone can
  // take well over 9 s to arrive (app.js allows its compile another 20 s),
  // and declaring that "did not finish starting" is false. So the boot
  // counts as progressing while the engine script is still downloading,
  // while a stage app.js announced with an expected duration is inside it
  // (the engine compile: `to(85, 21000)`), or while anything else arrived or
  // a milestone was reported in the last STALL_MS. Only after STALL_AFTER_MS with no progress, or the absolute
  // HARD_MS ceiling, does the help appear — and done() removes it again if
  // the boot completes after all.
  const STALL_AFTER_MS = 9000, STALL_MS = 8000, HARD_MS = 40000;
  const t0 = Date.now();
  let lastProgress = t0, busyUntil = 0;
  const engineLoading = () => {
    if (typeof window.A !== 'undefined') return false;
    try {
      return !performance.getEntriesByType('resource').some((e) => /\/vendor\/aladin\/aladin\.js(\?|$)/.test(e.name));
    } catch (e) { return false; }
  };
  try {
    new PerformanceObserver(() => { lastProgress = Date.now(); }).observe({ type: 'resource' });
  } catch (e) { /* no resource timing: milestones alone count as progress */ }
  const stallCheck = setInterval(() => {
    if (retired && chromeReady) { clearInterval(stallCheck); return; }
    const now = Date.now();
    if (chromeReady || now - t0 < STALL_AFTER_MS) return;
    const stalled = now - t0 >= HARD_MS
      || (!engineLoading() && now > busyUntil && now - lastProgress > STALL_MS);
    if (!stalled) return;
    clearInterval(stallCheck);
    skyPainting = true;
    forceLift();
    showStartupHelp();
  }, 500);
  function forceLift() {
    const ready = chromeReady;
    chromeReady = true;
    retire();
    chromeReady = ready;   // done() still runs its part when the boot completes
  }

  // Deliberately self-contained: plain DOM, no imports, no app CSS. This has
  // to work in exactly the case where the module graph did NOT come up.
  function showStartupHelp() {
    if (document.getElementById('boot-help')) return;
    const box = document.createElement('div');
    box.id = 'boot-help';
    box.setAttribute('role', 'alert');
    box.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);'
      + 'z-index:401;max-width:min(92vw,420px);padding:18px 20px;border-radius:14px;'
      + 'background:rgba(22,24,32,0.96);color:#e9ecf4;border:1px solid rgba(255,255,255,0.14);'
      + 'font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;'
      + 'box-shadow:0 18px 50px rgba(0,0,0,0.6);text-align:left';
    const h = document.createElement('strong');
    h.style.cssText = 'display:block;font-size:15px;margin-bottom:6px';
    h.textContent = 'The sky did not finish starting';
    const p1 = document.createElement('p');
    p1.style.cssText = 'margin:0 0 10px';
    p1.textContent = 'The app stopped making progress while starting, so the loading cover was lifted to get it out of your way. '
      + 'A stale cached copy is the usual cause. Reset clears the cached copy and every setting this app has saved on this device, then reloads.';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
    const mk = (label, primary) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'flex:1 1 auto;min-height:40px;padding:0 14px;border-radius:10px;cursor:pointer;'
        + 'font:600 13px inherit;border:1px solid rgba(255,255,255,0.18);'
        + (primary ? 'background:#3b6ef0;color:#fff' : 'background:rgba(255,255,255,0.08);color:#e9ecf4');
      return b;
    };
    const reload = mk('Reload', false);
    reload.addEventListener('click', () => location.reload());
    const reset = mk('Reset app data & reload', true);
    reset.addEventListener('click', async () => {
      reset.disabled = true;
      reset.textContent = 'Resetting…';
      // Clear every layer that can pin a broken start: the worker and its
      // shell caches, this app's saved preferences, and the permalink hash
      // (a survey or position recorded there has stranded the view before).
      try {
        if (navigator.serviceWorker) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
        }
      } catch (e) { /* carry on: each step is best-effort */ }
      try {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k.indexOf('dsa-shell-') === 0 || k === 'dsa-data').map((k) => caches.delete(k)));
      } catch (e) { /* ditto */ }
      try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k && k.indexOf('dsa-') === 0) localStorage.removeItem(k);
        }
      } catch (e) { /* private mode */ }
      try { sessionStorage.clear(); } catch (e) { /* private mode */ }
      location.replace(location.pathname);
    });
    row.append(reload, reset);
    box.append(h, p1, row);
    document.body.appendChild(box);
  }

  // p: percent reached. expectMs: how long the stage starting now may
  // legitimately take, so the stall ceiling leaves it alone until then.
  function to(p, expectMs) {
    if (p > target) lastProgress = Date.now();
    if (expectMs > 0) busyUntil = Math.max(busyUntil, Date.now() + expectMs);
    target = Math.max(target, p);
  }
  // force lifts immediately (the fatal-error path: there is no sky coming,
  // and the error banner sits BELOW the cover, so it must come off now).
  // A startup-help box shown while the boot looked stalled is wrong once
  // the boot has completed, so it goes.
  function done(force) {
    chromeReady = true;
    if (force) skyPainting = true;
    retire();
    document.getElementById('boot-help')?.remove();
  }
  document.addEventListener('dsa:boot', (e) => {
    const d = e.detail || {};
    if (d.done) done(d.force);
    else to(d.to, d.expectMs);
  });
  document.dispatchEvent(new Event('dsa:bootbar'));
})();
