// Project Planetarium — the spectrum rail. Every imagery survey on one vertical
// track at the top-right, ordered by wavelength: visible light at the top,
// infrared at the bottom. The rail selects one survey; the engine renders
// the switch.
//
// Interaction model:
//  - the thumb critically-damps toward the pointer (eased glide, never a
//    jump — taps and keyboard steps travel there smoothly),
//  - the survey is COMMITTED once the rail settles on a stop, and it arrives
//    as a CROSS-FADE: the incoming survey is brought up as an overlay above
//    whatever is already on screen, and the outgoing layer is dropped only
//    once the new one has loaded and is fully opaque. The rail never re-sets
//    the base layer, which is what keeps a switch from ever flashing black
//    (see the long note on survey selection below). Imagery is not touched
//    mid-drag — only on settle.
// Custom pointer-driven slider (native vertical range inputs are unreliable
// across engines) with full keyboard support: arrows step between surveys,
// Home/End jump to the spectrum's ends.

// minFov (degrees) is each survey's honest zoom floor: roughly where one
// data pixel fills a screen pixel. Zooming past it just magnifies plate
// grain — on DSS2 the misregistered red/blue plates dissolve into orange,
// blue and black blotches — so the app stops where the data does.
import { motionOK } from './motion.js';
import { spectrumShift } from './sound.js';
import { SURVEYS } from './surveys.js';
import { createTileLedger, watchTiles, watchEngineErrors, probeHost } from './tilesignal.js';
import { overrides } from './testhooks.js';

export { SURVEYS };

export const STOP = 100;
export const MAX_VALUE = (SURVEYS.length - 1) * STOP;
export const DEFAULT_VALUE = SURVEYS.findIndex(s => s.name === '2MASS') * STOP;

const PAD = 15; // px of thumb-travel inset at each end of the track
const smoothstep = (t) => t * t * (3 - 2 * t);

/**
 * The image rail: one band at a time over the engine's base layer.
 * @param {import('./types/sky-engine.js').SkyEngine} aladin
 * @returns {import('./types/controllers.js').Rail}
 */
export function initSpectrumBar(aladin, {
  onSettle, onShown, collapsed = false, onCollapse, baseSurveyId, onUnavailable, patienceMs
} = {}) {
  const rail = document.getElementById('spectrum-rail');
  const track = document.getElementById('spectrum-track');
  const thumb = document.getElementById('spectrum-thumb');
  const chip = document.getElementById('spectrum-chip');
  const nameEl = document.getElementById('spectrum-name');
  const bandEl = document.getElementById('spectrum-band');
  const dotsEl = document.getElementById('spectrum-dots');
  const collapseBtn = document.getElementById('spectrum-collapse');

  for (let i = 0; i < SURVEYS.length; i++) {
    const dot = document.createElement('span');
    dot.className = 'spectrum-dot';
    dot.style.top = `calc(${PAD}px + (100% - ${2 * PAD}px) * ${i / (SURVEYS.length - 1)})`;
    dotsEl.appendChild(dot);
  }
  const dots = [...dotsEl.children];
  // The slider's range follows the survey table, not the markup's guess:
  // one step per band, counted from the bottom (see applyEngine).
  track.setAttribute('aria-valuemin', '1');
  track.setAttribute('aria-valuemax', String(SURVEYS.length));

  // Band changes made by tap or by a tour are announced, politely, once the
  // rail settles — the chip is visual only (aria-hidden). A keyboard user
  // on the slider already hears its value text, so not to them twice.
  const live = document.createElement('span');
  live.className = 'visually-hidden';
  live.setAttribute('aria-live', 'polite');
  live.setAttribute('aria-atomic', 'true');
  live.id = 'spectrum-live';
  document.body.appendChild(live);
  let lastAnnounced = -1, announceTimer = null;
  function announce(idx) {
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => {
      announceTimer = null;
      if (idx !== appliedIdx || idx === lastAnnounced) return;
      lastAnnounced = idx;
      if (document.activeElement === track) return;
      live.textContent = `Sky imagery: ${SURVEYS[idx].name}`;
    }, 700);
  }

  // The collapsed pill names the band on screen: a short label under the
  // gradient glyph (aria-hidden; the button's own label says it to assistive
  // technology). It reuses the glyph's show-when-collapsed styling; its own
  // look, the shorter folded glyph and the dimmed loading state are in
  // css/style.css (.spectrum-pill-name).
  const PILL_SHORT = { 'Pan-STARRS': 'PS1' };
  const pillName = document.createElement('span');
  pillName.id = 'spectrum-pill-name';
  pillName.className = 'pill-glyph spectrum-pill-name';
  pillName.setAttribute('aria-hidden', 'true');
  (rail.querySelector('.spectrum-glyph') || collapseBtn).insertAdjacentElement('afterend', pillName);
  let pillState = '';
  function updatePill() {
    const sv = SURVEYS[appliedIdx];
    const c = rail.classList.contains('collapsed');
    const state = `${appliedIdx}|${chipLoading}|${c}`;
    if (state === pillState) return;   // runs per frame from applyEngine: write only on change
    pillState = state;
    pillName.textContent = PILL_SHORT[sv.name] || sv.name;
    pillName.classList.toggle('loading', chipLoading);
    collapseBtn.setAttribute('aria-label', c
      ? `Expand the spectrum control, currently ${sv.name}${chipLoading ? ' (loading)' : ''}`
      : 'Collapse the spectrum control');
  }

  let value = DEFAULT_VALUE;   // displayed (eased) position
  let target = DEFAULT_VALUE;  // where the pointer/keyboard wants to be
  let dragging = false;
  let raf = null;
  let settlePending = false;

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
  const PATIENCE_MS = patienceMs > 0 ? patienceMs : 10000;
  const bootIdx = SURVEYS.findIndex(s => s.id === baseSurveyId);
  // -1 would mean 'no stop matches the base', making the base unreachable
  // and stranding an overlay forever; fall back to the documented default.
  let baseIdx = bootIdx >= 0 ? bootIdx : Math.round(DEFAULT_VALUE / STOP);
  let appliedIdx = baseIdx;      // what the rail has committed
  let liveLayer = null;          // the overlay on screen; null = the base is showing
  let incoming = null;           // an overlay still proving itself, or null
  let layerSeq = 0;
  let fadeRaf = null, fadeDone = null;
  const goodMirror = new Map();  // band index -> the mirror that worked this session
  const abandoned = new Set();   // layer names that must never come back

  // ---- what the engine really holds ----
  const engineView = () => aladin.view || null;
  const stack = () => { try { return [...(aladin.getStackLayers?.() || [])]; } catch (err) { return []; } };
  const queuedCount = () => { try { return engineView().imageLayersBeingQueried.size; } catch (err) { return 0; } };
  const inStack = (name) => !!name && stack().includes(name);
  const partial = (idx) => SURVEYS[idx].coverage === 'partial';
  const keepsBase = (idx) => partial(idx) || SURVEYS[idx].gaps === true;
  // The constructor's base is still being queried when this runs; its name
  // is the engine's first (and only) layer.
  let base = { name: null, layer: null, idx: baseIdx, url: SURVEYS[baseIdx].urls[0] };
  try {
    base.name = engineView()?.getFirstLayer?.() || null;
    base.layer = (base.name && aladin.getOverlayImageLayer?.(base.name)) || null;
    if (base.layer?.url) base.url = String(base.layer.url).replace(/\/+$/, '');
  } catch (err) { /* older builds: the name stays unknown */ }
  let baseAttempt = null;        // a rescue base still proving itself
  let snapped = false;           // the last rescue moved the rail with it
  // With nothing loaded yet, the engine installs its hard-coded default
  // survey (CDS's DSS) whenever its load queue drains — as a layer this
  // module knows nothing about, stacked over whatever the user picked. The
  // boot watchdog walks real mirrors instead, so that fallback is switched off.
  try { if (engineView()) engineView().empty = false; } catch (err) { /* non-fatal */ }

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
  function unqueue(entry, hung = false) {
    const v = engineView();
    if (!v || !entry?.layer) return;
    try {
      const q = entry.layer.query;
      if (q && Array.isArray(v.promises) && v.promises.includes(q)) {
        v.promises = v.promises.filter((p) => p !== q);
        if (hung) lastHungRelease = Date.now();
      }
      if (v.imageLayersBeingQueried?.get(entry.name) === entry.layer) v.imageLayersBeingQueried.delete(entry.name);
    } catch (err) { /* non-fatal */ }
  }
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
    const name = e?.detail?.layer?.layer;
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

  function ramp(layer, from, to, after, ms = FADE_MS) {
    const apply = (o) => { try { layer.setOpacity?.(o); } catch (err) { /* non-fatal */ } };
    const finish = () => { apply(to); after?.(); };
    if (!motionOK() || !(ms > 0)) { finish(); return; }
    apply(from);
    const t0 = performance.now();
    fadeDone = finish;
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ms);
      apply(from + (to - from) * smoothstep(t));
      if (t < 1) { fadeRaf = requestAnimationFrame(step); return; }
      fadeRaf = null; fadeDone = null;
      after?.();
    };
    fadeRaf = requestAnimationFrame(step);
  }

  function startIncoming(idx, mirror, { fadeMs, persist = false, prev = liveLayer, tried = 1 } = {}) {
    const entry = { kind: 'overlay', idx, mirror, url: SURVEYS[idx].urls[mirror], prev, tried, fadeMs, persist, requeued: 0 };
    incoming = entry;
    syncLoading();
    preflight(entry, (ok) => {
      if (incoming !== entry) return;
      if (!ok || !load(entry)) overlayFailed(entry);
    });
    watch();
  }

  // The incoming band is ready: fade it in over what is on screen, then
  // retire what it replaced.
  function reveal(entry) {
    goodMirror.set(entry.idx, entry.mirror);
    shown.add(entry.url);
    incoming = null;
    liveLayer = entry;
    syncLoading();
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
    const e = liveLayer;
    const old = base;
    base = { name: e.name, layer: e.layer, idx: e.idx, url: e.url, proven: true };
    baseIdx = e.idx;
    liveLayer = null;
    dropLayer(old);
  }

  // This mirror is out: the next one, or — every mirror tried — give up.
  function overlayFailed(entry) {
    dropLayer(entry);
    if (incoming === entry) incoming = null;
    syncLoading();
    const n = SURVEYS[entry.idx].urls.length;
    if (entry.tried < n) {
      startIncoming(entry.idx, (entry.mirror + 1) % n, { fadeMs: entry.fadeMs, persist: entry.persist, prev: entry.prev, tried: entry.tried + 1 });
    } else {
      goodMirror.delete(entry.idx);
      bandFailed(entry.idx);
    }
  }

  // `persist`: this is the user's own choice of band, to be saved as theirs
  // once it is on screen (onShown) and not before: a band that never paints
  // is never saved.
  function commitSurvey(idx, fadeMs, persist = false) {
    idx = Math.max(0, Math.min(SURVEYS.length - 1, idx));
    if (idx === appliedIdx) return;
    appliedIdx = idx;
    settleFade();
    if (incoming) { dropLayer(incoming); incoming = null; }
    syncLoading();
    announce(idx);
    const onScreen = () => { if (persist) onShown?.(SURVEYS[idx].id); };

    // Back to the band already on screen: nothing to load.
    if (liveLayer && idx === liveLayer.idx) { onScreen(); return; }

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
      return;
    }

    startIncoming(idx, goodMirror.get(idx) ?? 0, { fadeMs, persist });
  }

  // A band that will not load: say so, and glide the rail back to the band
  // that is actually on screen.
  function bandFailed(idx) {
    const showing = liveLayer ? liveLayer.idx : baseIdx;
    appliedIdx = showing;
    syncLoading();
    lastAnnounced = showing;   // the toast already says what is showing
    onUnavailable?.(SURVEYS[idx].name, SURVEYS[showing].name);
    if (dragging) return;      // the finger owns the thumb; its release re-commits
    target = showing * STOP;
    showChip();
    scheduleChipHide();
    onSettle?.(target);
    if (motionOK()) {
      animate();
    } else {
      value = target;
      applyEngine(value);
      paint(value);
    }
  }

  // One poll drives every load still proving itself.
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
    const b = baseAttempt;
    if (b && b.state === 'loading') {
      if (hasFailed(b)) { dropLayer(b); b.state = 'dead'; }
      else if (ready(b)) promoteBase(b);
    }
    if (consolidatable()) consolidate();
    if (!incoming && !(baseAttempt && baseAttempt.state !== 'dead') && !consolidatePending()) {
      clearInterval(watchTimer);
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

  // A rescue base the engine has accepted goes just ABOVE the base it is
  // replacing (or to the very bottom if that one is gone) and so under any
  // band the user picked. It stays invisible until its tiles arrive.
  function placeBase(entry) {
    const v = engineView();
    if (!v?.swapLayers || entry.placed) return;
    entry.placed = true;
    try {
      for (let guard = 0; guard < 32; guard++) {
        const list = v.overlayLayers || [];
        const k = list.indexOf(entry.name);
        const old = list.indexOf(base.name);
        const want = old >= 0 ? old + 1 : 0;
        if (k <= want) break;
        v.swapLayers(list[k - 1], entry.name);
      }
    } catch (err) { /* stays higher up: still a picture */ }
  }
  // Its tiles are arriving: it becomes the base. The old base goes, and —
  // only if the user has not picked a band of their own — the rail moves to
  // it and the rest of the app is told (hash, zoom floor). It is not their
  // choice, so it is not saved as one (no onShown).
  function promoteBase(entry) {
    baseAttempt = null;
    placeBase(entry);
    try { entry.layer.setOpacity?.(1); } catch (err) { /* non-fatal */ }
    const old = base;
    const userPicked = !!liveLayer || !!incoming || appliedIdx !== old.idx;
    shown.add(entry.url);
    base = { name: entry.name, layer: entry.layer, idx: entry.idx, url: entry.url, proven: true };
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
      value = target = baseIdx * STOP;
      applyEngine(value);
      paint(value);
      onSettle?.(value);
    } else if (liveLayer && liveLayer.idx === baseIdx && !incoming) {
      // The user's band IS the rescued band: the base now shows it, so the
      // duplicate overlay above can fade away.
      const out = liveLayer;
      liveLayer = null;
      settleFade();
      ramp(out.layer, 1, 0, () => dropLayer(out));
    }
  }

  // The label chip is feedback, not furniture: visible while the user is
  // adjusting, then gone two seconds after the adjustment settles — or, if
  // the band is still arriving then, two seconds after it has arrived. A
  // heavy band (Gaia and SPHEREx serve tiles of up to about 1 MB) can take
  // a while on a phone connection, and the previous band stays on screen
  // meanwhile, so the chip says so calmly: "Loading…" in place of the band
  // description, and the `loading` class for styling. Nothing animates.
  let chipTimer = null;
  let chipLoading = false;
  function showChip() {
    clearTimeout(chipTimer);
    chipTimer = null;
    chip.classList.add('visible');
  }
  function scheduleChipHide() {
    clearTimeout(chipTimer);
    chipTimer = setTimeout(() => {
      chipTimer = null;
      if (!chipLoading) chip.classList.remove('visible');
    }, 2000);
  }
  // Called whenever `incoming` may have changed.
  function syncLoading() {
    const loading = !!incoming && incoming.idx === appliedIdx;
    if (loading === chipLoading) return;
    chipLoading = loading;
    chip.classList.toggle('loading', loading);
    if (loading) {
      bandEl.textContent = `Loading ${SURVEYS[appliedIdx].name}… the current view stays until it arrives`;
    } else {
      bandEl.textContent = SURVEYS[Math.round(value / STOP)].band;
      if (chip.classList.contains('visible') && !chipTimer && !dragging) scheduleChipHide();
    }
    updatePill();
  }

  // Visual-only: name, band, dots, thumb position and ARIA. The imagery
  // itself is NOT touched per-frame — it is committed once when the rail
  // settles (commitSurvey), so a drag previews the label live but never
  // fires a burst of colliding survey loads. While between two stops the
  // name reads "A + B" so the user sees which pair they are sliding across.
  // Every write here is deduped against what is already on screen. The label
  // only changes a handful of times across a whole glide, but this runs once
  // per frame — blindly rewriting two text nodes, eight dot classes and two
  // ARIA attributes every frame put ~13 DOM mutations against the main thread
  // exactly while the engine was decoding a new survey's tiles.
  let lastNear = -1, lastLabel = null, lastValueNow = null;
  function applyEngine(v) {
    const idx = Math.min(Math.floor(v / STOP), SURVEYS.length - 2);
    const frac = (v - idx * STOP) / STOP;
    const near = Math.round(v / STOP);
    const label = (frac > 0.18 && frac < 0.82)
      ? `${SURVEYS[idx].name} + ${SURVEYS[idx + 1].name}`
      : SURVEYS[near].name;
    if (label !== lastLabel) {
      lastLabel = label;
      nameEl.textContent = label;
      // Between two stops the text names the pair; at a stop, the band and
      // what it shows ("2MASS: Near-infrared — through the dust").
      // The rail's ends read "Visible" and "Infrared", so the survey table's
      // "Optical" is spoken as visible light here too.
      track.setAttribute('aria-valuetext', label === SURVEYS[near].name
        ? `${label}: ${SURVEYS[near].band.replace(/^Optical\b/, 'Visible light')}` : label);
    }
    if (near !== lastNear) {
      if (lastNear >= 0) dots[lastNear].classList.remove('active');
      dots[near].classList.add('active');
      lastNear = near;
      if (!chipLoading) bandEl.textContent = SURVEYS[near].band;
    }
    // ARIA's value grows UPWARD on a vertical slider (a screen reader's
    // "increment" is Arrow Up), and the thumb moves up toward visible light,
    // where the internal value is smallest — so the exposed value is the
    // stop counted from the bottom: AllWISE 1 … SDSS9 9.
    const valueNow = String(SURVEYS.length - Math.round(v / STOP));
    if (valueNow !== lastValueNow) {
      lastValueNow = valueNow;
      track.setAttribute('aria-valuenow', valueNow);
    }
    updatePill();
  }

  // getBoundingClientRect() forces a synchronous layout, and the drag/glide
  // loop called it EVERY frame — the single most expensive thing on the rail's
  // hot path, and it competes with the engine's own work during a swap. The
  // track's geometry only moves on resize, orientation change and the collapse
  // fold, so read it once and invalidate on exactly those.
  let rectCache = null, paintedY = null;
  function trackRect() {
    if (!rectCache) rectCache = track.getBoundingClientRect();
    return rectCache;
  }
  function invalidateRect() {
    rectCache = null;
    paintedY = null; // geometry moved: the next paint must write even if y matches
  }

  function paint(v) {
    const rect = trackRect();
    const travel = rect.height - 2 * PAD;
    const y = PAD + (v / MAX_VALUE) * travel;
    if (y === paintedY) return; // the thumb has not moved: nothing to write
    paintedY = y;
    thumb.style.top = `${y}px`;
    chip.style.top = `${rect.top + y}px`;
  }

  function tick() {
    const delta = target - value;
    if (Math.abs(delta) < 0.35 && !dragging) {
      value = target;
      applyEngine(value);
      paint(value);
      // Settled: apply the survey once. A drag's release is the user's
      // choice; the end of a glide whose band was committed when it began
      // (fadeToSurvey, a failed band's glide back) changes nothing here.
      commitSurvey(Math.round(value / STOP), undefined, settlePending);
      raf = null;
      if (settlePending) {
        settlePending = false;
        scheduleChipHide(); // the adjustment is finished: 2s grace, then fade
        onSettle?.(value);
      }
      return;
    }
    // Under the finger the thumb tracks 1:1 — any easing here reads as lag.
    // The glide is reserved for taps, keyboard steps and the release snap.
    value += dragging ? delta : delta * 0.2;
    applyEngine(value);
    paint(value);
    raf = requestAnimationFrame(tick);
  }
  const animate = () => { if (!raf) raf = requestAnimationFrame(tick); };

  function valueFromPointer(clientY) {
    const rect = trackRect();
    const travel = rect.height - 2 * PAD;
    const t = (clientY - rect.top - PAD) / travel;
    return Math.max(0, Math.min(MAX_VALUE, t * MAX_VALUE));
  }

  function thumbClientY() {
    const rect = trackRect();
    return rect.top + PAD + (value / MAX_VALUE) * (rect.height - 2 * PAD);
  }

  function startDrag(clientY) {
    dragging = true;
    track.classList.add('dragging');
    showChip();
    target = valueFromPointer(clientY);
    animate();
  }

  function release() {
    if (!dragging) return;
    dragging = false;
    track.classList.remove('dragging');
    const near = Math.round(target / STOP) * STOP;
    if (Math.abs(target - near) <= 15) target = near; // magnetic snap
    settlePending = true;
    animate();
  }

  // Pointer model, tuned to coexist with sky navigation. A touch landing on
  // the thumb scrubs immediately, 1:1. A touch elsewhere on the track is
  // NOT acted on at pointerdown — it becomes a jump on release if it stays a
  // tap, becomes a scrub if it travels vertically, and is discarded entirely
  // if it travels mostly sideways (that's a sky pan brushing the rail, and
  // it used to yank the survey).
  const THUMB_GRAB = 26; // px above/below the thumb that scrub instantly
  const SLOP = 8;        // px of travel before a touch declares its intent
  let gesture = null;    // 'drag' | 'pending' | 'dead'
  let startX = 0, startY = 0;

  track.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { track.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
    startX = e.clientX; startY = e.clientY;
    invalidateRect(); // one fresh read per gesture, then cached for its frames
    if (Math.abs(e.clientY - thumbClientY()) <= THUMB_GRAB) {
      gesture = 'drag';
      startDrag(e.clientY);
    } else {
      gesture = 'pending';
    }
  });
  track.addEventListener('pointermove', (e) => {
    if (gesture === 'drag') {
      target = valueFromPointer(e.clientY);
      animate();
    } else if (gesture === 'pending') {
      const dx = Math.abs(e.clientX - startX), dy = Math.abs(e.clientY - startY);
      if (dy > SLOP && dy >= dx) {
        gesture = 'drag';
        startDrag(e.clientY);
      } else if (dx > SLOP && dx > dy) {
        gesture = 'dead'; // sideways: a navigation gesture, not slider input
      }
    }
  });
  track.addEventListener('pointerup', (e) => {
    if (gesture === 'pending') {
      // A clean tap picks a survey: ONE direct cross-fade to the nearest
      // stop. (Gliding the value there walked through every survey in
      // between — each crossing a survey swap and a burst of tile loads,
      // which read as jitter.)
      showChip();
      const stopIdx = Math.round(valueFromPointer(e.clientY) / STOP);
      api.fadeToSurvey(SURVEYS[stopIdx].id, 650);
    }
    gesture = null;
    release();
  });
  track.addEventListener('pointercancel', () => {
    gesture = null;
    release();
  });

  track.addEventListener('keydown', (e) => {
    const stopIdx = Math.round(target / STOP);
    let next = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'PageDown') next = Math.min(SURVEYS.length - 1, stopIdx + 1);
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft' || e.key === 'PageUp') next = Math.max(0, stopIdx - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = SURVEYS.length - 1;
    if (next == null) return;
    e.preventDefault();
    showChip();
    api.fadeToSurvey(SURVEYS[next].id, 550); // one direct fade, like taps
  });

  window.addEventListener('resize', () => { invalidateRect(); paint(value); });
  // The chip is position:fixed off the track's viewport rect, so a scroll
  // moves it even though the track's own box is unchanged.
  window.addEventListener('scroll', invalidateRect, { passive: true });

  // ---- collapse / expand ----
  // Collapsed, the track is invisible: `inert` takes it out of the Tab order
  // and the accessibility tree until the rail opens again.
  function setTrackInert(c) {
    track.inert = c;
    if (c) track.setAttribute('inert', ''); else track.removeAttribute('inert');
  }
  function setCollapsed(c) {
    if (c && document.activeElement === track) collapseBtn.focus({ preventScroll: true });
    rail.classList.toggle('collapsed', c);
    chip.classList.toggle('collapsed', c);
    if (c) { clearTimeout(chipTimer); chip.classList.remove('visible'); }
    setTrackInert(c);
    collapseBtn.setAttribute('aria-expanded', String(!c));
    updatePill();
    onCollapse?.(c);
    // The track's geometry changes as the fold animates: repaint on arrival.
    if (!c) setTimeout(() => { invalidateRect(); paint(value); }, 450);
  }
  collapseBtn.addEventListener('click', () => setCollapsed(!rail.classList.contains('collapsed')));
  if (collapsed) {
    rail.classList.add('collapsed');
    chip.classList.add('collapsed');
    setTrackInert(true);
    collapseBtn.setAttribute('aria-expanded', 'false');
  }
  updatePill();
  rail.querySelector('#spectrum-track').addEventListener('transitionend', () => { invalidateRect(); paint(value); });

  // Programmatic survey selection, used by the "Show me something cool"
  // flights and the tap / keyboard handlers. The thumb GLIDES to the target
  // (visual feedback) while the survey is committed at once, as one
  // cross-faded overlay above the base — never a per-stop burst.
  const api = {
    // RECOVERY ONLY: the boot watchdog's way to replace a base that never
    // painted. The candidate is preflighted, loaded invisibly, slotted in
    // just above the base it replaces (so UNDER any band the user picked
    // meanwhile, whose choice stays on screen and on the rail), and made the
    // base once its tiles arrive; only then is the old base retired, so the
    // sky is never left with no image layer. If the user has not picked a
    // band, the rail moves to the rescued band (it is what is on screen) and
    // the app is told, as for any settle, without saving it as their choice.
    forceBase(id, url) {
      const i = SURVEYS.findIndex((sv) => sv.id === id);
      if (i < 0) return false;
      url = url || SURVEYS[i].urls[0];
      // An earlier rescue still in progress is superseded, and the base being
      // replaced is taken out of the engine's load queue if it is stuck there
      // (a hung request would otherwise hold every later layer).
      if (baseAttempt) { dropLayer(baseAttempt); baseAttempt = null; }
      if (base.name && !inStack(base.name)) unqueue(base, true);
      const entry = { kind: 'base', idx: i, url };
      baseAttempt = entry;
      preflight(entry, (ok) => {
        if (baseAttempt !== entry) return;
        if (!ok || !load(entry)) entry.state = 'dead';
      });
      watch();
      return true;
    },
    // What the boot watchdog needs to know about the base: which URL it is
    // trying, whether that attempt has already failed, whether the base is
    // in the engine with a tile of it arrived, whether the last rescue moved
    // the rail, and how many image layers the engine holds at all (0 = a
    // black sky, whatever else is going on).
    baseState() {
      const layers = stack();
      return {
        url: baseAttempt ? baseAttempt.url : base.url,
        attemptFailed: !!baseAttempt && baseAttempt.state === 'dead',
        live: !baseAttempt && baseLive(),
        snapped,
        canSeeTiles,
        layerCount: layers.length + queuedCount()
      };
    },
    setValue(v, { settle = false } = {}) {
      // A direct set supersedes any in-flight glide: the single tick loop
      // always eases toward the latest `target`.
      value = target = Math.max(0, Math.min(MAX_VALUE, v));
      applyEngine(value);
      paint(value);
      commitSurvey(Math.round(value / STOP), undefined, settle); // apply immediately (no glide)
      if (settle) onSettle?.(value);
    },
    getValue: () => target,
    nearestSurveyId: () => SURVEYS[Math.round(target / STOP)].id,
    valueForSurveyId: (id) => {
      const i = SURVEYS.findIndex(s => s.id === id);
      return i >= 0 ? i * STOP : null;
    },
    // Kept so the flight code's call stays valid, but it does NOT prefetch:
    // the destination is loaded cold when the flight's fade commits it (about
    // a second, masked by the flight). A hidden early overlay would need its
    // own failover and cleanup if the flight is cancelled, for little gain.
    primeSurvey() { /* deliberately nothing: see above */ },
    // `ms` is the cross-fade's length (taps and keys pass ~600, flights pass
    // the time left in the arc); omitted, the default fade is used.
    fadeToSurvey(id, ms) {
      const i = SURVEYS.findIndex(s => s.id === id);
      if (i < 0) return;
      const toV = i * STOP;
      const fromV = target;
      // The wavelength change gets its crystalline sweep — rising toward
      // the shorter, visible wavelengths (index 0), falling toward infrared.
      if (Math.round(fromV / STOP) !== i && motionOK()) spectrumShift(toV < fromV);
      showChip();
      // Commit the selection NOW — the survey swap, permalink, saved position
      // and FoV floor must not wait on the cosmetic thumb glide. That glide is
      // frame-paced and crawls while the engine is busy, so deferring the
      // commit to it left the sky (and the hash) a beat behind the tap. The
      // thumb still eases over for feedback; when motion is reduced it snaps.
      target = toV;
      commitSurvey(i, Number.isFinite(ms) && ms > 0 ? Math.min(ms, 4000) : undefined, true);
      scheduleChipHide();
      onSettle?.(toV);
      if (motionOK()) {
        animate();
      } else {
        value = toV;
        applyEngine(value);
        paint(value);
      }
    }
  };
  return api;
}
