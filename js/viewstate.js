// Project Planetarium — view-state controller: the globe/inside view mode
// (projection + FoV caps), the per-survey zoom floor with its ease-out,
// the share button, the floating zoom buttons, arrow-key panning, the
// search placeholder's phone-width fit and the coordinates HUD. (The link
// itself, and the address it lives in, are js/navstate.js's.) Everything here answers one question —
// "what is the camera allowed to show, and how do we describe it?" —
// extracted from app.js, which now only boots and wires.

import { showToast } from './toast.js';
import { toSexagesimalRA, toSexagesimalDec } from './coordformat.js';
import { SURVEYS, STOP } from './spectrum.js';
import { readPref, writePref } from './prefs.js';
import { motionOK } from './motion.js';
import { scheduleAddressWrite, writeAddress } from './navstate.js';
import { manualInput } from './cameraowner.js';
import { cachedObserver, isZenithCentred, ZENITH_SHARE_NOTE } from './observer.js';
import { appNow } from './clock.js';

function debounce(fn, ms) {
  let t = null;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

/** First-discovery nudge: the button breathes until pressed once, ever. */
export function nudgeUntilPressed(btn, prefKey) {
  if (!btn || readPref(prefKey, false) === true) return;
  btn.classList.add('nudge');
  btn.addEventListener('click', () => {
    btn.classList.remove('nudge');
    writePref(prefKey, true);
  }, { once: true });
}

/**
 * @param spectrum accessor returning the spectrum-bar API (it is created
 *        AFTER this controller, because its onSettle callback needs
 *        applyFovLimits/updateHash from here — a function reference breaks
 *        the chicken-and-egg cleanly).
 */
export function initViewState(aladin, { onZoom, onPosition, initialViewMode, spectrum }) {
  let viewMode = initialViewMode;
  const projectionFor = (mode) => mode === 'inside' ? 'STG' : 'SIN';
  const maxFovFor = (mode) => mode === 'inside' ? 300 : 180;

  // Zoom stops where the data does. Each survey has an honest floor
  // (~1 data pixel per screen pixel); zooming past it just magnifies plate
  // grain into orange/blue/black blotches. The engine range enforces the
  // floor against pinch, wheel and buttons alike; when a spectrum scrub
  // lands on a coarser survey while zoomed below its floor, the view eases
  // out to it instead of snapping.
  function currentFovFloor() {
    const s = spectrum();
    return SURVEYS[Math.min(SURVEYS.length - 1, Math.max(0, Math.round(s.getValue() / STOP)))].minFov;
  }
  let fovEaseToken = 0;
  function applyFovLimits() {
    const floor = currentFovFloor();
    const max = maxFovFor(viewMode);
    const token = ++fovEaseToken;
    let fov = 60;
    try { fov = aladin.getFov()[0]; } catch (err) { /* engine mid-init */ }
    const finish = () => { try { aladin.setFoVRange?.(floor, max); } catch (err) { /* older builds */ } };
    if (fov >= floor || !motionOK()) { finish(); return; }
    // Ease out to the new floor over ~450 ms, then lock the range.
    const from = fov, t0 = performance.now();
    const step = (t) => {
      if (token !== fovEaseToken) return;
      const u = Math.min(1, (t - t0) / 450);
      const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
      try { aladin.setFoV(from + (floor - from) * e); } catch (err) { /* engine hiccup */ }
      if (u < 1) requestAnimationFrame(step); else finish();
    };
    requestAnimationFrame(step);
  }

  // Every view is a shareable permalink: js/navstate.js keeps the address
  // following the view (replaced while it pans, never adding history), and
  // the share button writes it at once.
  const updateHash = scheduleAddressWrite;

  /** True (and remembered, so only the first time ever) when the view is
   *  centred on the cached location's zenith at the displayed time. */
  function zenithShareNote() {
    if (readPref('zenithsharenote', false) === true) return false;
    const observer = cachedObserver();
    if (!observer) return false;
    let ra, dec;
    try { [ra, dec] = aladin.getRaDec(); } catch (err) { return false; }
    if (!isZenithCentred(ra, dec, observer, appNow())) return false;
    writePref('zenithsharenote', true);
    return true;
  }

  document.getElementById('share-btn')?.addEventListener('click', async () => {
    writeAddress();
    const url = location.href;
    // A view centred on the person's own zenith carries their latitude in
    // the link: say so once per browser, with the share (never a block).
    const note = zenithShareNote() ? ZENITH_SHARE_NOTE : '';
    if (navigator.share) {
      if (note) showToast(note, 'info', 8000);
      try { await navigator.share({ title: 'Project Planetarium', url }); return; }
      catch (err) { if (err.name === 'AbortError') return; }
    }
    try {
      await navigator.clipboard.writeText(url);
      showToast(note ? `Link to this view copied to clipboard. ${note}` : 'Link to this view copied to clipboard.', 'info', note ? 9000 : 6000);
    } catch (err) {
      showToast(note ? `${note} ${url}` : url, 'info', 12000);
    }
  });

  // ------------------------------------------------------- View mode toggle ---
  const viewBtn = document.getElementById('view-toggle');
  function applyViewMode(mode, { announce = true } = {}) {
    viewMode = mode;
    try { aladin.setProjection(projectionFor(mode)); } catch (err) { /* engine hiccup */ }
    try {
      const fov = aladin.getFov()[0];
      if (mode === 'inside' && fov >= 150) aladin.setFoV(240); // reveal the wraparound
      if (mode === 'globe' && fov > 180) aladin.setFoV(180);   // globe caps at a hemisphere
    } catch (err) { /* keep current FoV */ }
    applyFovLimits();
    viewBtn?.setAttribute('aria-pressed', String(mode === 'inside'));
    writePref('viewmode', mode);
    updateHash();
    if (announce) {
      showToast(mode === 'inside'
        ? 'Inside view: you are standing at the center of the sky, looking out. Zoom all the way out and it curves around you like a planetarium dome.'
        : 'Globe view: the celestial sphere seen from outside.', 'info', 6000);
    }
  }
  viewBtn?.setAttribute('aria-pressed', String(viewMode === 'inside'));
  if (viewBtn) nudgeUntilPressed(viewBtn, 'viewhint');
  viewBtn?.addEventListener('click', () => {
    applyViewMode(viewMode === 'inside' ? 'globe' : 'inside');
  });

  // Floating zoom controls (Aladin's own chrome is disabled for a clean sky).
  function zoomBy(factor) {
    try {
      const fov = aladin.getFov()[0];
      aladin.setFoV(Math.min(maxFovFor(viewMode), Math.max(0.02, fov * factor)));
    } catch (err) { /* engine mid-animation; ignore */ }
  }
  document.getElementById('zoom-in')?.addEventListener('click', () => { manualInput('zoom'); zoomBy(0.5); });
  document.getElementById('zoom-out')?.addEventListener('click', () => { manualInput('zoom'); zoomBy(2); });

  // The person's own hands come first (js/cameraowner.js): a drag or pinch
  // on the sky, or the wheel, ends a flight in progress (and a drag ends gyro
  // tracking) before the engine moves the view. Capture phase, so it is
  // heard before the engine's own handlers.
  const skyWrap = document.getElementById('sky-wrap');
  skyWrap?.addEventListener('pointerdown', () => manualInput('pan'), true);
  skyWrap?.addEventListener('wheel', () => manualInput('zoom'), { capture: true, passive: true });

  // Keyboard panning. "Skip to sky view" lands focus on the sky container
  // (#aladin-lite-div, tabindex=-1), but the engine has no keyboard
  // navigation of its own, so the arrows pan from here: a tenth of the view
  // per press, a third with Shift. Steps are taken in SCREEN directions via
  // pix2world, so they stay right under view rotation and in either
  // projection. (+ and − already zoom from anywhere: js/ui.js.)
  const skyEl = document.getElementById('aladin-lite-div');
  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  skyEl?.addEventListener('keydown', (e) => {
    const dir = ARROWS[e.key];
    if (!dir || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault(); // never scroll the page instead
    manualInput('pan');
    try {
      const w = skyEl.clientWidth, h = skyEl.clientHeight;
      const step = Math.min(w, h) * (e.shiftKey ? 0.33 : 0.1);
      const to = aladin.pix2world(w / 2 + dir[0] * step, h / 2 + dir[1] * step);
      if (to && Number.isFinite(to[0]) && Number.isFinite(to[1])) aladin.gotoRaDec(to[0], to[1]);
    } catch (err) { /* step lands off the sphere, or the engine is mid-init */ }
  });

  // The phone search pill leaves ~100 px for the input, which clipped
  // "Search the sky" to "Search the sk". Below the phone breakpoint the
  // placeholder is the short word; the field's label and aria-label keep
  // the descriptive name for assistive tech at every width.
  const searchIn = document.getElementById('search-input');
  const phoneWidth = window.matchMedia?.('(max-width: 640px)');
  if (searchIn && phoneWidth) {
    const fitPlaceholder = () => { searchIn.placeholder = phoneWidth.matches ? 'Search' : 'Search the sky'; };
    fitPlaceholder();
    phoneWidth.addEventListener?.('change', fitPlaceholder);
  }

  // ------------------------------------------------------- Coordinates HUD ---
  // One whisper of text, bottom-right: the view center's coordinates.
  // (The engine's own location/FoV/status widgets are disabled at init —
  // their grey boxes and magenta text fought the design.)
  const coordsHud = document.getElementById('coords-hud');
  const updateCoordsHud = debounce(() => {
    try {
      const [ra, dec] = aladin.getRaDec();
      coordsHud.textContent = `${toSexagesimalRA(ra)}  ${toSexagesimalDec(dec)}`;
    } catch (err) { /* transient state during animation */ }
  }, 150);
  onPosition(updateCoordsHud);
  onZoom(updateCoordsHud);
  updateCoordsHud();
  // The readout doubles as its own explainer — a first-timer has no reason
  // to know what "5h 34m / +22°" means until they tap it.
  coordsHud?.addEventListener('click', () => {
    showToast('These are the view center’s sky coordinates: Right Ascension (the sky’s longitude, measured in hours-minutes-seconds) and Declination (its latitude, in degrees). Flip on the Coordinate grid layer to see these lines drawn on the sky.', 'info', 12000);
  });

  return {
    applyFovLimits, updateHash,
    /** @returns {'globe' | 'inside'} */
    viewMode: () => viewMode,
    setViewMode: applyViewMode
  };
}
