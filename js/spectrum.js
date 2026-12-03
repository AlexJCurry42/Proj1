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
import { createSkyLayers } from './skylayers.js';

export { SURVEYS };

export const STOP = 100;
export const MAX_VALUE = (SURVEYS.length - 1) * STOP;
export const DEFAULT_VALUE = SURVEYS.findIndex(s => s.name === '2MASS') * STOP;

const PAD = 15; // px of thumb-travel inset at each end of the track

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
      if (idx !== layers.appliedIdx() || idx === lastAnnounced) return;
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
    const sv = SURVEYS[layers.appliedIdx()];
    const c = rail.classList.contains('collapsed');
    const state = `${layers.appliedIdx()}|${chipLoading}|${c}`;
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


  // ---- the image layers (js/skylayers.js) ----
  // Every band choice goes to the engine through here: the cross-fade, mirror
  // failover and the boot watchdog's rescue are that module's. It tells the
  // rail when the band on screen is still loading, when a band failed, and
  // when a rescue moved the base under a rail the user had not touched.
  const layers = createSkyLayers(aladin, {
    baseSurveyId,
    fallbackIdx: Math.round(DEFAULT_VALUE / STOP),
    patienceMs,
    onShown,
    onLoadingChange: () => syncLoading(),
    onBandFailed,
    onBaseRescued(idx) {
      value = target = idx * STOP;
      applyEngine(value);
      paint(value);
      onSettle?.(value);
    }
  });
  // A committed band is announced once the rail settles.
  function commitSurvey(idx, fadeMs, persist = false) {
    if (layers.commit(idx, fadeMs, persist)) announce(layers.appliedIdx());
  }
  // A band that will not load: say so, and glide the rail back to the band
  // that is actually on screen.
  function onBandFailed(idx, showing) {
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
  // Called whenever the image layers' loading state may have changed (js/skylayers.js).
  function syncLoading() {
    const loading = layers.loading();
    if (loading === chipLoading) return;
    chipLoading = loading;
    chip.classList.toggle('loading', loading);
    if (loading) {
      bandEl.textContent = `Loading ${SURVEYS[layers.appliedIdx()].name}… the current view stays until it arrives`;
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
    // painted (js/skylayers.js).
    forceBase: (id, url) => layers.forceBase(id, url),
    // What the boot watchdog needs to know about the base (js/skylayers.js).
    baseState: () => layers.baseState(),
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
