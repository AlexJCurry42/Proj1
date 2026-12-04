// Project Planetarium — the sky's image layers: what the rail's band choice
// does in the engine. A band arrives as a cross-fade that can never show
// black, a mirror that does not serve fails over to the next, and the boot
// watchdog's rescue replaces a base that never painted. The rail
// (js/spectrum.js) owns the control and the thumb; this module owns every
// image layer the engine holds, and tells the rail what happened.
//
// Split out of js/spectrum.js unchanged: the long notes below are the ones
// that stood there.

import { motionOK } from './motion.js';
import { SURVEYS } from './surveys.js';
import { createTileLedger, watchTiles, watchEngineErrors, probeHost } from './tilesignal.js';
import { overrides } from './testhooks.js';

/** @typedef {import('./types/sky-engine.js').SkyImageLayer} SkyImageLayer */
/**
 * One image layer this module puts into the engine: a band the user picked
 * (`overlay`), a rescue base (`base`), or the base itself. preflight() sets
 * `state` and the times before anything reads them.
 * @typedef {Object} LayerEntry
 * @property {'overlay' | 'base'} [kind]
 * @property {number} idx             the band
 * @property {string} url             the mirror's base URL
 * @property {number} [mirror]        its index in the band's urls
 * @property {string | null} name     the engine's layer name, once loaded
 * @property {SkyImageLayer | null} layer
 * @property {'preflight' | 'loading' | 'dropped' | 'dead'} [state]
 * @property {number} t0              Date.now() when the current step began
 * @property {number} t0Perf          performance.now() when the layer was created
 * @property {AbortController | null} [ctl]
 * @property {string} [format]        the tile format the preflight probed
 * @property {'pending' | 'ok' | 'failed'} [query]
 * @property {LayerEntry | null} [prev]  what it replaces, dropped once it is revealed
 * @property {number} [tried]         mirrors tried for this band
 * @property {number} requeued
 * @property {number} [fadeMs]
 * @property {boolean} [persist]      the user's own choice: save it once on screen
 * @property {number} [revealedAt]
 * @property {boolean} [placed]       a rescue base already slotted above the old base
 * @property {boolean} [proven]       a base with a tile arrived
 */

/** @param {number} t */
const smoothstep = (t) => t * t * (3 - 2 * t);

/**
 * What the rail is told.
 * @typedef {Object} SkyLayerHooks
 * @property {string | null | undefined} baseSurveyId  the survey the engine's constructor put in the base
 * @property {number} fallbackIdx      the band to treat as the base when that one is not on the rail
 * @property {number} [patienceMs]     how long a silent mirror is given (default 10 s)
 * @property {(id: string) => void} [onShown]  the user's band is on screen: save it as their choice
 * @property {() => void} onLoadingChange      `loading()` may have changed
 * @property {(idx: number, showing: number) => void} onBandFailed  every mirror of band `idx` failed; `showing` is on screen
 * @property {(idx: number) => void} onBaseRescued  a rescue base painted and the user had not picked a band: move the rail to it
 */

/**
 * @param {import('./types/sky-engine.js').SkyEngine} aladin
 * @param {SkyLayerHooks} hooks
 */
export function createSkyLayers(aladin, { baseSurveyId, fallbackIdx, patienceMs, onShown, onLoadingChange, onBandFailed, onBaseRescued }) {
  // ---- survey selection: a cross-fade that can never show black ----
  //
  // Why not setBaseImageLayer: swapping the BASE tears the current imagery
  // down and rebuilds it, so every switch showed the empty sky — black —
  // until the new survey's tiles arrived. Worse, the engine implements it as
  // "replace whichever layer is FIRST in the stack", and a survey that fails
  // to load is never added: after a failed boot survey the first layer can
  // be the user's own overlay, which setBaseImageLayer would then silently
  // replace. This module never calls it.
  //
  // Every selection rides above the base as a named overlay, and arrives in
  // three steps, each of which can fail over to the band's next mirror:
  //   1. PREFLIGHT — this module asks the mirror itself first (probeHost in
  //      js/tilesignal.js): its `properties`, and ONE real image in the
  //      format the layer will request. A host can serve `properties` and
  //      fail every tile (tiles moved, a CDN error, a refusal, rate
  //      limiting), and a layer whose tiles all fail paints black; and the
  //      engine loads layers strictly in order (each new layer waits for
  //      every earlier one to settle), so one host that hangs inside the
  //      engine's queue would freeze ALL imagery. A mirror that does not
  //      serve an image here never gets that far.
  //   2. LOAD — the layer is handed to the engine at opacity 0. A layer whose
  //      tiles have not arrived paints BLACK, not transparent, so it must not
  //      be visible yet.
  //   3. REVEAL — once the engine holds it AND a tile of it has ARRIVED (a
  //      successful response, not merely an answer: see `ready`), it fades
  //      in over the picture on screen, and only then is the outgoing layer
  //      removed. There is never a frame with nothing (or nothing but black)
  //      up, and a band that never loads leaves the previous picture exactly
  //      where it was.
  // An error naming the mirror's URL, or no tile past `patienceMs`, moves on
  // to the next mirror; the mirror that worked is remembered for the session.
  // When every mirror has failed the user is told once and the rail glides
  // back to the band actually on screen, so the label never lies. A band is
  // saved as the user's choice only once it is on screen (`onShown`), so a
  // band that never painted is never what the next launch opens on.
  //
  // The base changes only through forceBase (the boot watchdog's rescue),
  // which goes through the same three steps and slots the new base in UNDER
  // any band the user has picked.
  const FADE_MS = 620;
  const PATIENCE_MS = patienceMs && patienceMs > 0 ? patienceMs : 10000;
  const bootIdx = SURVEYS.findIndex(s => s.id === baseSurveyId);
  // -1 would mean 'no stop matches the base', making the base unreachable
  // and stranding an overlay forever; fall back to the documented default.
  let baseIdx = bootIdx >= 0 ? bootIdx : fallbackIdx;
  let appliedIdx = baseIdx;      // what the rail has committed
  /** @type {LayerEntry | null} */
  let liveLayer = null;          // the overlay on screen; null = the base is showing
  /** @type {LayerEntry | null} */
  let incoming = null;           // an overlay still proving itself, or null
  let layerSeq = 0;
  /** @type {number | null} */
  let fadeRaf = null;
  /** @type {(() => void) | null} */
  let fadeDone = null;
  /** @type {Map<number, number>} */
  const goodMirror = new Map();  // band index -> the mirror that worked this session
  /** @type {Set<string>} */
  const abandoned = new Set();   // layer names that must never come back

  // ---- what the engine really holds ----
  const engineView = () => aladin.view || null;
  const stack = () => { try { return [...(aladin.getStackLayers?.() || [])]; } catch (err) { return []; } };
  // (A missing view or queue throws, and reads as nothing queued.)
  const queuedCount = () => { try { return /** @type {Map<string, SkyImageLayer>} */ (/** @type {import('./types/sky-engine.js').SkyEngineView} */ (engineView()).imageLayersBeingQueried).size; } catch (err) { return 0; } };
  /** @param {string | null | undefined} name */
  const inStack = (name) => !!name && stack().includes(name);
  /** @param {number} idx */
  const partial = (idx) => SURVEYS[idx].coverage === 'partial';
  /** @param {number} idx */
  const keepsBase = (idx) => partial(idx) || SURVEYS[idx].gaps === true;
  // The constructor's base is still being queried when this runs; its name
  // is the engine's first (and only) layer.
  /** @type {LayerEntry} */
  let base = /** @type {LayerEntry} */ ({ name: null, layer: null, idx: baseIdx, url: SURVEYS[baseIdx].urls[0] });
  try {
    base.name = engineView()?.getFirstLayer?.() || null;
    base.layer = (base.name && aladin.getOverlayImageLayer?.(base.name)) || null;
    if (base.layer?.url) base.url = String(base.layer.url).replace(/\/+$/, '');
  } catch (err) { /* older builds: the name stays unknown */ }
  /** @type {LayerEntry | null} */
  let baseAttempt = null;        // a rescue base still proving itself
  let snapped = false;           // the last rescue moved the rail with it
  // With nothing loaded yet, the engine installs its hard-coded default
  // survey (CDS's DSS) whenever its load queue drains — as a layer this
  // module knows nothing about, stacked over whatever the user picked. The
  // boot watchdog walks real mirrors instead, so that fallback is switched off.
  try { const v = engineView(); if (v) v.empty = false; } catch (err) { /* non-fatal */ }

  // ---- which tiles have arrived ----
  // js/tilesignal.js keeps the evidence, per mirror: a tile ANSWER (a
  // response of any status) and a tile SUCCESS (a 2xx; or, where the browser
  // hides statuses, an answer from a host a probe has verified). An all-sky
  // layer is revealed, made the base and judged live on SUCCESS: a 404, 5xx,
  // 403 or 429 is an answer, and a layer with nothing but those is black.
  const ALL_URLS = SURVEYS.flatMap((s) => s.urls);
  const ledger = createTileLedger(ALL_URLS);
  // Mirrors a layer of this session was shown from: their tiles are probably
  // in the browser's caches (see `ready`).
  const shown = new Set();
  // The constructor's base is the one layer no preflight vouched for. Where
  // statuses are hidden its answers mean nothing until a probe has verified
  // its host, so that probe is made, once, when its first tile answers.
  const bootUrl = base.url;
  let bootProbed = false;
  function verifyBootBase() {
    if (bootProbed || !ledger.needsVerification(bootUrl)) return;
    bootProbed = true;
    probeHost(bootUrl, { keepTransparency: true })
      .then((res) => { if (res.ok) ledger.verify(bootUrl, { allsky: res.allsky }); });
  }
  const canSeeTiles = watchTiles(window, (rec) => { ledger.note(rec); verifyBootBase(); }, { hideStatus: overrides.hideTileStatus === true });

  // A failed survey raises an error naming its URL ("HiPS … not found at url
  // <url>").
  const erroredUrls = new Set();
  watchEngineErrors(window, ALL_URLS, (u) => erroredUrls.add(u));

  // Take a not-yet-accepted layer out of the engine's load queue, so a hung
  // request cannot hold every LATER layer. Layers queued before this moment
  // already wait on it; `lastHungRelease` lets the watch loop requeue those.
  let lastHungRelease = 0;
  /** @param {LayerEntry | null} entry @param {boolean} [hung] */
  function unqueue(entry, hung = false) {
    const v = engineView();
    if (!v || !entry?.layer) return;
    try {
      const q = entry.layer.query;
      if (q && Array.isArray(v.promises) && v.promises.includes(q)) {
        v.promises = v.promises.filter((p) => p !== q);
        if (hung) lastHungRelease = Date.now();
      }
      const queued = v.imageLayersBeingQueried;
      if (queued && entry.name && queued.get(entry.name) === entry.layer) queued.delete(entry.name);
    } catch (err) { /* non-fatal */ }
  }
  /** @param {LayerEntry | null} entry */
  function dropLayer(entry) {
    if (!entry) return;
    entry.state = 'dropped';
    try { entry.ctl?.abort(); } catch (err) { /* already settled */ }
    if (!entry.name) return;
    abandoned.add(entry.name);
    if (inStack(entry.name)) {
      try { aladin.removeImageLayer(entry.name); } catch (err) { /* already gone */ }
    } else {
      unqueue(entry);
    }
  }
  // A layer abandoned while still queued can complete later; it must not
  // reappear over the picture. A rescue base is slotted into place the
  // moment the engine accepts it — synchronously, before a frame can draw it.
  const aladinDiv = aladin.aladinDiv || document.getElementById('aladin-lite-div');
  aladinDiv?.addEventListener('AL:Layer.added', (e) => {
    const name = /** @type {CustomEvent} */ (e)?.detail?.layer?.layer;
    if (!name) return;
    if (abandoned.has(name)) {
      try { aladin.removeImageLayer(name); } catch (err) { /* already gone */ }
      return;
    }
    if (baseAttempt && name === baseAttempt.name) placeBase(baseAttempt);
  });

  const viewCentre = () => {
    try {
      const [ra, dec] = aladin.getRaDec();
      return Number.isFinite(ra) && Number.isFinite(dec) ? { ra, dec } : null;
    } catch (err) { return null; }
  };
  // Step 1: is the mirror serving this band's tiles? An all-sky band is
  // asked for its low-order mosaic; a partial band for the tile under the
  // view, where "no such tile" is coverage and not a failed mirror. (No
  // timeout here: the watch loop gives up on silence and aborts.)
  /** @param {LayerEntry} entry @param {(ok: boolean) => void} then */
  function preflight(entry, then) {
    entry.state = 'preflight';
    entry.t0 = Date.now();
    entry.ctl = typeof AbortController === 'function' ? new AbortController() : null;
    probeHost(entry.url, {
      at: partial(entry.idx) ? viewCentre() : null,
      keepTransparency: keepsBase(entry.idx),
      signal: entry.ctl?.signal
    }).then((res) => {
      if (entry.state !== 'preflight') return;
      if (res.ok) {
        entry.format = res.format;
        // A real image arrived from this host: where statuses are hidden,
        // its tile answers can now be believed.
        if (res.covered !== false) ledger.verify(entry.url, { allsky: res.allsky });
      }
      then(res.ok);
    });
  }
  // Step 2: hand it to the engine, invisible.
  /** @param {LayerEntry} entry */
  function load(entry) {
    const name = (entry.kind === 'base' ? 'dsa-base-' : 'dsa-blend-') + (++layerSeq);
    let layer = null;
    try {
      layer = aladin.setOverlayImageLayer(entry.url, name) || aladin.getOverlayImageLayer?.(name);
    } catch (err) { layer = null; }
    if (!layer) return false;
    try { layer.setOpacity?.(0); } catch (err) { /* non-fatal */ }
    // The format the preflight probed is the format requested (tileFormat
    // in js/tilesignal.js chose it: JPEG for a band with no transparency to
    // keep, where offered without webp). The engine keeps a format set before its
    // descriptor parses whenever the descriptor lists it, and this one came
    // from that list.
    if (entry.format) {
      try { layer.imgFormat = entry.format; } catch (err) { /* engine default */ }
    }
    Object.assign(entry, { name, layer, state: 'loading', t0: Date.now(), t0Perf: performance.now(), query: 'pending' });
    erroredUrls.delete(entry.url);   // a fresh attempt gets a clean slate
    const q = layer.query;
    if (q && typeof q.then === 'function') {
      q.then(() => { entry.query = 'ok'; }, () => { entry.query = 'failed'; });
    }
    if (entry.kind === 'base' && inStack(name)) placeBase(entry);   // the engine had it cached
    watch();
    return true;
  }
  /** @param {LayerEntry} entry */
  const hasFailed = (entry) => entry.query === 'failed' || erroredUrls.has(entry.url);
  // Step 3's gate: the engine holds the layer AND it has something to show.
  // For an all-sky band that is a tile that ARRIVED since the layer was
  // created; a host answering 404, 5xx, 403 or 429 has shown nothing. For a
  // partial band any tile answer will do (a 404 is normal outside its
  // footprint), but never none at all: a partial band whose tile host hangs
  // is not revealed, and its mirror's patience runs out like any other's.
  // If nothing answers at all, the tiles may all have come from the
  // browser's memory cache, which leaves no trace: for a mirror already
  // shown this session, acceptance plus a moment will do.
  /** @param {LayerEntry} entry */
  function ready(entry) {
    if (!inStack(entry.name)) return false;
    if (!canSeeTiles) return true;
    const since = entry.t0Perf;
    if (partial(entry.idx) ? ledger.answeredSince(entry.url, since) : ledger.succeededSince(entry.url, since)) return true;
    return shown.has(entry.url) && !ledger.answeredSince(entry.url, since) && Date.now() - entry.t0 > 1500;
  }

  // Fast-forward any fade in flight: land it on its final opacity and run its
  // cleanup, so a rapid second tap can never strand a half-faded layer.
  function settleFade() {
    if (fadeRaf) { cancelAnimationFrame(fadeRaf); fadeRaf = null; }
    const done = fadeDone; fadeDone = null;
    if (done) done();
  }

  /**
   * @param {SkyImageLayer | null} layer @param {number} from @param {number} to
   * @param {(() => void) | null} [after] @param {number} [ms]
   */
  function ramp(layer, from, to, after, ms = FADE_MS) {
    /** @param {number} o */
    const apply = (o) => { try { layer?.setOpacity?.(o); } catch (err) { /* non-fatal */ } };
    const finish = () => { apply(to); after?.(); };
    if (!motionOK() || !(ms > 0)) { finish(); return; }
    apply(from);
    const t0 = performance.now();
    fadeDone = finish;
    /** @param {number} now */
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ms);
      apply(from + (to - from) * smoothstep(t));
      if (t < 1) { fadeRaf = requestAnimationFrame(step); return; }
      fadeRaf = null; fadeDone = null;
      after?.();
    };
    fadeRaf = requestAnimationFrame(step);
  }

  /**
   * @param {number} idx @param {number} mirror
   * @param {{fadeMs?: number, persist?: boolean, prev?: LayerEntry | null, tried?: number}} [opts]
   */
  function startIncoming(idx, mirror, { fadeMs, persist = false, prev = liveLayer, tried = 1 } = {}) {
    /** @type {LayerEntry} */
    const entry = /** @type {LayerEntry} */ ({ kind: 'overlay', idx, mirror, url: SURVEYS[idx].urls[mirror], prev, tried, fadeMs, persist, requeued: 0 });
    incoming = entry;
    onLoadingChange();
    preflight(entry, (ok) => {
      if (incoming !== entry) return;
      if (!ok || !load(entry)) overlayFailed(entry);
    });
    watch();
  }

  // The incoming band is ready: fade it in over what is on screen, then
  // retire what it replaced.
  /** @param {LayerEntry} entry */
  function reveal(entry) {
    goodMirror.set(entry.idx, /** @type {number} */ (entry.mirror));   // an overlay always names its mirror
    shown.add(entry.url);
    incoming = null;
    liveLayer = entry;
    onLoadingChange();
    if (entry.persist) onShown?.(SURVEYS[entry.idx].id);
    settleFade();
    ramp(entry.layer, 0, 1, () => {
      const prev = entry.prev;
      entry.prev = null;
      if (prev) dropLayer(prev);
      entry.revealedAt = Date.now();
      watch();   // the base below may now be retired (consolidate)
    }, entry.fadeMs);
  }

  // ---- one layer, once the user's band has painted ----
  // A layer at opacity 0, or one hidden under an opaque band, still fetches
  // and decodes every tile the view needs (measured: one pan asked for the
  // same number of tiles from the invisible base as from the band on
  // screen), doubling data, decode work and texture memory on every band
  // but the boot band. So once an ALL-SKY band is fully up — revealed, the
  // fade finished, its tiles arrived and gone quiet, nothing else loading
  // — the layer under it is removed and the band becomes the base. Only the
  // bottom layer is ever removed, from under an opaque, painted layer above
  // it, so the stack never drops below one layer and nothing black is ever
  // shown. setBaseImageLayer is still never called: the engine's first
  // layer simply becomes the band already on screen, and the next band
  // cross-fades in above it exactly as before.
  //
  // Never for a partial band (the base stays all-sky, so it can paint
  // anywhere and the watchdog judges something that can) or for a band whose
  // tiles have transparent gaps (`gaps` in js/surveys.js: the base shows
  // through them), never while a
  // rescue base is proving itself, and never while the base has not
  // painted (the watchdog may still be walking it).
  const SOLE_QUIET_MS = 2500;
  function consolidatable() {
    const e = liveLayer;
    if (!e || incoming || baseAttempt || fadeRaf || !e.revealedAt || e.prev) return false;
    if (keepsBase(e.idx) || !inStack(e.name)) return false;
    if (!base.name || base.name === e.name || !baseLive()) return false;
    const now = Date.now();
    if (now - e.revealedAt < 1000) return false;
    if (!canSeeTiles) return now - e.revealedAt > SOLE_QUIET_MS * 2;
    return ledger.succeededSince(e.url, e.t0Perf) && performance.now() - ledger.lastAnswer(e.url) > SOLE_QUIET_MS;
  }
  // Polled while the band is settling; given up after two minutes of a
  // view that never goes quiet (it then simply keeps both layers).
  const consolidatePending = () => !!liveLayer && !keepsBase(liveLayer.idx)
    && !!liveLayer.revealedAt && Date.now() - liveLayer.revealedAt < 120000;
  function consolidate() {
    const e = /** @type {LayerEntry} */ (liveLayer);   // only when consolidatable()
    const old = base;
    base = /** @type {LayerEntry} */ ({ name: e.name, layer: e.layer, idx: e.idx, url: e.url, proven: true });
    baseIdx = e.idx;
    liveLayer = null;
    dropLayer(old);
  }

  // This mirror is out: the next one, or — every mirror tried — give up.
  /** @param {LayerEntry} entry */
  function overlayFailed(entry) {
    dropLayer(entry);
    if (incoming === entry) incoming = null;
    onLoadingChange();
    const n = SURVEYS[entry.idx].urls.length;
    // An overlay always carries its mirror and how many have been tried.
    const tried = /** @type {number} */ (entry.tried), mirror = /** @type {number} */ (entry.mirror);
    if (tried < n) {
      startIncoming(entry.idx, (mirror + 1) % n, { fadeMs: entry.fadeMs, persist: entry.persist, prev: entry.prev, tried: tried + 1 });
    } else {
      goodMirror.delete(entry.idx);
      bandFailed(entry.idx);
    }
  }

  // Returns false when `idx` is already the committed band (nothing changes).
  // `persist`: this is the user's own choice of band, to be saved as theirs
  // once it is on screen (onShown) and not before: a band that never paints
  // is never saved.
  /** @param {number} idx @param {number} [fadeMs] @param {boolean} [persist] @returns {boolean} */
  function commitSurvey(idx, fadeMs, persist = false) {
    idx = Math.max(0, Math.min(SURVEYS.length - 1, idx));
    if (idx === appliedIdx) return false;
    appliedIdx = idx;
    settleFade();
    if (incoming) { dropLayer(incoming); incoming = null; }
    onLoadingChange();
    const onScreen = () => { if (persist) onShown?.(SURVEYS[idx].id); };

    // Back to the band already on screen: nothing to load.
    if (liveLayer && idx === liveLayer.idx) { onScreen(); return true; }

    // Back to the survey the base holds: fade the overlay off and drop it —
    // but only above a base that has painted. Dropping the overlay above a
    // base that is gone would leave no image layer at all, and above one
    // whose tiles never arrived it would uncover black; then the band is
    // loaded like any other.
    if (idx === baseIdx && (!liveLayer || baseLive())) {
      const out = liveLayer;
      liveLayer = null;
      if (out) ramp(out.layer, 1, 0, () => dropLayer(out), fadeMs);
      onScreen();
      return true;
    }

    startIncoming(idx, goodMirror.get(idx) ?? 0, { fadeMs, persist });
    return true;
  }

  // A band that will not load: the rail is told, and goes back to the band
  // that is actually on screen.
  /** @param {number} idx */
  function bandFailed(idx) {
    const showing = liveLayer ? liveLayer.idx : baseIdx;
    appliedIdx = showing;
    onLoadingChange();
    onBandFailed(idx, showing);
  }

  // One poll drives every load still proving itself.
  /** @type {ReturnType<typeof setInterval> | null} */
  let watchTimer = null;
  function watch() {
    if (!watchTimer) watchTimer = setInterval(watchTick, 200);
  }
  function watchTick() {
    const e = incoming;
    if (e) {
      const waited = Date.now() - e.t0;
      if (e.state === 'preflight') {
        if (waited > PATIENCE_MS) overlayFailed(e);
      } else if (e.state === 'loading') {
        if (ready(e)) {
          reveal(e);
        } else if (e.query === 'ok' && !inStack(e.name)) {
          // Its own host answered, but the engine has not added it: it is
          // queued behind an earlier layer still loading — at worst a boot
          // survey whose host hangs, until the watchdog gives up on it. Not
          // this mirror's fault, so silence does not count against it. Once
          // a hung request it was waiting on has been released, it is
          // queued again (it would otherwise wait on that request forever).
          if (e.t0 < lastHungRelease && e.requeued < 3) {
            dropLayer(e);
            const again = { ...e, name: null, layer: null, ctl: null, requeued: e.requeued + 1 };
            incoming = again;   // same band: the loading state is unchanged
            if (!load(again)) overlayFailed(again);
          }
        } else if (hasFailed(e) || waited > PATIENCE_MS) {
          overlayFailed(e);
        }
      }
    }
    abandonRescueIfBasePainted();
    const b = baseAttempt;
    if (b && b.state === 'loading') {
      if (hasFailed(b)) { dropLayer(b); b.state = 'dead'; }
      else if (ready(b)) promoteBase(b);
    }
    if (consolidatable()) consolidate();
    if (!incoming && !(baseAttempt && baseAttempt.state !== 'dead') && !consolidatePending()) {
      clearInterval(/** @type {ReturnType<typeof setInterval>} */ (watchTimer));
      watchTimer = null;
    }
  }

  // The base is live once the engine holds it and a tile of it has arrived:
  // always so for a base this module revealed or promoted, and for the
  // constructor's base from its first successful tile on. (Without resource
  // timing, the engine holding it is all that can be known.)
  function baseLive() {
    if (!base.name || !inStack(base.name)) return false;
    if (!base.proven && (!canSeeTiles || ledger.succeededSince(base.url, 0))) {
      base.proven = true;
      shown.add(base.url);
    }
    return !!base.proven;
  }

  // The watchdog starts a rescue when the base has been SILENT past its
  // patience, which a slow link or a starved device can also cause: the
  // base's first tile may still arrive while the rescue is proving itself.
  // Then the base is a working sky and the band the user opened on, so the
  // rescue still in progress is abandoned (it would otherwise replace a
  // painting base, and the watchdog would walk on to another band and say
  // the first one "isn't loading"). Only on observed tile success: without
  // resource timing the rescue was started by an explicit error, not silence.
  function abandonRescueIfBasePainted() {
    const b = baseAttempt;
    if (!b || !canSeeTiles || !base.name || !inStack(base.name)) return;
    if (!ledger.succeededSince(base.url, 0)) return;
    dropLayer(b);
    baseAttempt = null;
  }

  // A rescue base the engine has accepted goes just ABOVE the base it is
  // replacing (or to the very bottom if that one is gone) and so under any
  // band the user picked. It stays invisible until its tiles arrive.
  /** @param {LayerEntry} entry */
  function placeBase(entry) {
    const v = engineView();
    if (!v?.swapLayers || entry.placed) return;
    entry.placed = true;
    try {
      for (let guard = 0; guard < 32; guard++) {
        const list = v.overlayLayers || [];
        const name = /** @type {string} */ (entry.name);   // placed once the engine holds it
        const k = list.indexOf(name);
        const old = base.name ? list.indexOf(base.name) : -1;
        const want = old >= 0 ? old + 1 : 0;
        if (k <= want) break;
        v.swapLayers(list[k - 1], name);
      }
    } catch (err) { /* stays higher up: still a picture */ }
  }
  // Its tiles are arriving: it becomes the base. The old base goes, and —
  // only if the user has not picked a band of their own — the rail moves to
  // it and the rest of the app is told (hash, zoom floor). It is not their
  // choice, so it is not saved as one (no onShown).
  /** @param {LayerEntry} entry */
  function promoteBase(entry) {
    baseAttempt = null;
    placeBase(entry);
    try { entry.layer?.setOpacity?.(1); } catch (err) { /* non-fatal */ }
    const old = base;
    const userPicked = !!liveLayer || !!incoming || appliedIdx !== old.idx;
    shown.add(entry.url);
    base = /** @type {LayerEntry} */ ({ name: entry.name, layer: entry.layer, idx: entry.idx, url: entry.url, proven: true });
    baseIdx = entry.idx;
    // The old one (black, or at best stalled) goes a beat later, once the
    // new base has had a moment to paint over it.
    if (old.name && old.name !== entry.name) {
      if (inStack(old.name)) setTimeout(() => dropLayer(old), 800);
      else dropLayer(old);
    }
    snapped = !userPicked;
    if (!userPicked) {
      appliedIdx = baseIdx;
      onBaseRescued(baseIdx);
    } else if (liveLayer && liveLayer.idx === baseIdx && !incoming) {
      // The user's band IS the rescued band: the base now shows it, so the
      // duplicate overlay above can fade away.
      const out = liveLayer;
      liveLayer = null;
      settleFade();
      ramp(out.layer, 1, 0, () => dropLayer(out));
    }
  }

  // RECOVERY ONLY: the boot watchdog's way to replace a base that never
  // painted. The candidate is preflighted, loaded invisibly, slotted in
  // just above the base it replaces (so UNDER any band the user picked
  // meanwhile, whose choice stays on screen and on the rail), and made the
  // base once its tiles arrive; only then is the old base retired, so the
  // sky is never left with no image layer. If the user has not picked a
  // band, the rail moves to the rescued band (it is what is on screen) and
  // the app is told, as for any settle, without saving it as their choice.
  /** @param {string} id @param {string} [url] @returns {boolean} */
  function forceBase(id, url) {
    const i = SURVEYS.findIndex((sv) => sv.id === id);
    if (i < 0) return false;
    url = url || SURVEYS[i].urls[0];
    // An earlier rescue still in progress is superseded, and the base being
    // replaced is taken out of the engine's load queue if it is stuck there
    // (a hung request would otherwise hold every later layer).
    if (baseAttempt) { dropLayer(baseAttempt); baseAttempt = null; }
    if (base.name && !inStack(base.name)) unqueue(base, true);
    /** @type {LayerEntry} */
    const entry = /** @type {LayerEntry} */ ({ kind: 'base', idx: i, url });
    baseAttempt = entry;
    preflight(entry, (ok) => {
      if (baseAttempt !== entry) return;
      if (!ok || !load(entry)) entry.state = 'dead';
    });
    watch();
    return true;
  }
  // What the boot watchdog needs to know about the base: which URL it is
  // trying, whether that attempt has already failed, whether the base is
  // in the engine with a tile of it arrived, whether the last rescue moved
  // the rail, and how many image layers the engine holds at all (0 = a
  // black sky, whatever else is going on).
  /** @returns {import('./types/controllers.js').RailBaseState} */
  function baseState() {
    abandonRescueIfBasePainted();
    const layers = stack();
    return {
      url: baseAttempt ? baseAttempt.url : base.url,
      attemptFailed: !!baseAttempt && baseAttempt.state === 'dead',
      live: !baseAttempt && baseLive(),
      snapped,
      canSeeTiles,
      layerCount: layers.length + queuedCount()
    };
  }

  return {
    /** Show band `idx`, cross-faded over what is on screen. False if it already is the committed band. */
    commit: commitSurvey,
    forceBase,
    baseState,
    /** The band the rail has committed (a failed band hands back the one on screen). */
    appliedIdx: () => appliedIdx,
    /** The committed band is still arriving. */
    loading: () => !!incoming && incoming.idx === appliedIdx
  };
}
