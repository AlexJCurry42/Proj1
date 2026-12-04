// Project Planetarium — the unified sky-overlay engine. Constellations, the
// horizon & compass, the ISS, the star bloom, the coordinate grid, the
// crosshair's ID bubble and the marker-fade transitions all
// draw here, on ONE canvas driven by ONE animation loop.
//
// Why one: each full-viewport canvas costs the compositor a private buffer
// (~8–10 MB at phone DPR) and each private rAF loop wakes the CPU on its own
// schedule. The previous architecture ran four of each. This engine keeps a
// single buffer and a single loop that goes fully idle — zero work, loop
// stopped — whenever nothing is visible, fading, or animating.
//
// A layer registers with:
//   draw(ctx, view, state)  — paint at state.alpha; view = {W, H, fov, now}
//   z                       — stacking order (lower draws first)
//   everyFrame              — true/fn: repaint every frame while visible
//                             (satellites move; most layers don't)
//   extraSig()              — optional string folded into the dirty check
//                             (e.g. a 10 s time bucket for sidereal drift)
// and gets back a controller: show({reveal}) / hide() / dirty().
// state carries {alpha, revealStart} so layers can run entry animations.

import { motionOK } from './motion.js';

/** @typedef {import('./types/sky-engine.js').SkyEngine} SkyEngine */
/** @typedef {import('./types/sky-engine.js').SkyOverlay} SkyOverlay */
/** @typedef {import('./types/sky-engine.js').OverlayLayerSpec} OverlayLayerSpec */
/** @typedef {import('./types/sky-engine.js').OverlayState} OverlayState */
/** @typedef {import('./types/sky-engine.js').OverlayView} OverlayView */

// Checked live (not cached at load): the Animations toggle can flip mid-session.
const fadeTau = () => (motionOK() ? 110 : 1);

// Rest: once the view has been still for REST_FRAMES frames and nothing
// fades or animates, the loop STOPS (no frame is requested while idle).
export const REST_FRAMES = 30;

/**
 * One frame's decision, pure (unit-tested): repaint now, the new count of
 * frames with an unmoved VIEW, and whether the loop may stop asking for
 * frames. Rest keys on the view alone (engineSig): a layer's periodic
 * extraSig heartbeat (e.g. the hidden-ISS 2 s bucket) repaints once without
 * keeping the loop alive.
 * @param {{sig: string, lastSig: string, engineSig: string, lastEngineSig: string,
 *   quiet: number, fading: boolean, everyFrame: boolean, dirty: boolean}} s
 * @returns {{draw: boolean, quiet: number, rest: boolean}}
 */
export function frameDecision(s) {
  const busy = s.fading || s.everyFrame || s.dirty;
  const quiet = s.engineSig === s.lastEngineSig && !s.dirty ? s.quiet + 1 : 0;
  return { draw: s.sig !== s.lastSig || busy, quiet, rest: !busy && quiet >= REST_FRAMES };
}

/** @type {SkyOverlay | null} */
let inst = null;

/** @param {SkyEngine} aladin @returns {SkyOverlay} */
export function getOverlay(aladin) {
  if (inst) return inst;

  // index.html always has #sky-wrap, and a 2-D context on a new canvas is always given.
  const wrap = /** @type {HTMLElement} */ (document.getElementById('sky-wrap'));
  const canvas = document.createElement('canvas');
  canvas.id = 'overlay-canvas';
  wrap.appendChild(canvas);
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));

  let dpr = 1, W = 0, H = 0;
  /** @type {number | null} */
  let raf = null;
  let lastSig = '';
  let lastEngineSig = '';
  let lastT = 0;
  let dirty = true;
  let quiet = 0; // consecutive frames with an unmoved VIEW (rest detection)

  function resize() {
    // Capped at 2×, like the engine's own imagery canvas (hard-capped at 2×
    // inside its wasm core). At 3× (every recent iPhone) this full-screen
    // buffer was 1170×2532 — 11.3 MB, repainted on every view change; at
    // 2× it is 5.0 MB. Compared at deviceScaleFactor 3 (star bloom on
    // Sirius, constellation lines and grid labels over Orion, the M42
    // marker and label): the bloom is a soft glow and looks identical; text
    // and 1-px lines are a touch softer only when the screenshot is
    // magnified to device pixels; at normal viewing size the mean
    // difference is 0.2–0.3 of 255 per channel, with almost no pixel off
    // by more than 40.
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = wrap.getBoundingClientRect();
    W = r.width; H = r.height;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    dirty = true;
    ensureLoop();
  }
  window.addEventListener('resize', resize);
  resize();

  /** @type {(OverlayLayerSpec & {state: OverlayState})[]} */
  const layers = []; // sorted by z at registration

  // Screen projection shared by every layer, with per-frame result caching:
  // several layers ask for the same points (labels vs nodes), and the wasm
  // boundary crossing is the priciest part of a frame.
  /** @type {Map<string, ArrayLike<number> | null>} */
  let projCache = new Map();
  /** @param {number} ra @param {number} dec */
  const proj = (ra, dec) => {
    const key = ra + ',' + dec;
    let p = projCache.get(key);
    if (p === undefined) {
      try {
        const q = aladin.world2pix(ra, dec);
        p = (q && Number.isFinite(q[0]) && Number.isFinite(q[1])) ? q : null;
      } catch (err) { p = null; }
      projCache.set(key, p);
    }
    return p;
  };

  // The view's signature: where the engine looks, plus each visible layer's
  // extraSig. Cheap enough for the 1-s rest check below.
  function viewSig() {
    let engineSig = '';
    let fov = 60;
    try {
      const [ra, dec] = aladin.getRaDec();
      fov = aladin.getFov()[0];
      const rot = aladin.getRotation?.() ?? 0; // grid/horizon must track two-finger & lock rotations
      engineSig = `${ra.toFixed(5)},${dec.toFixed(5)},${fov.toFixed(4)},${rot.toFixed(3)},${W}x${H}`;
    } catch (err) { /* engine mid-init: draw anyway */ }
    let sig = engineSig;
    for (const L of layers) {
      if (L.extraSig && L.state.alpha > 0.004) sig += '|' + L.extraSig();
    }
    return { engineSig, sig, fov };
  }

  // At rest (frameDecision) the loop stops. What wakes it: pointer/wheel/key input on the sky, the engine's move
  // calls (flights, gyro, Sky Now, tours go through them), the time
  // controller (js/app.js), a layer's show/hide/dirty, and, while a layer is
  // visible, a 1-s timer that compares the signature without a frame (pan
  // inertia and real-time drift — extraSig buckets — are caught there).
  /** @type {ReturnType<typeof setTimeout> | null} */
  let restTimer = null;
  function restCheck() {
    restTimer = null;
    if (raf) return;
    if (viewSig().sig !== lastSig) ensureLoop();
    else restTimer = setTimeout(restCheck, 1000);
  }

  /** @param {number} now */
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(now - (lastT || now), 100);
    lastT = now;

    let fading = false;
    let anyVisible = false;
    let everyFrame = false;
    for (const L of layers) {
      const st = L.state;
      st.alpha += (st.target - st.alpha) * (1 - Math.exp(-dt / fadeTau()));
      if (Math.abs(st.target - st.alpha) > 0.004) fading = true;
      else st.alpha = st.target;
      if (st.revealStart != null && now - st.revealStart > (L.revealSpan || 2500)) st.revealStart = null;
      if (st.revealStart != null) fading = true;
      if (st.alpha > 0.004) {
        anyVisible = true;
        if (typeof L.everyFrame === 'function' ? L.everyFrame() : L.everyFrame) everyFrame = true;
      }
    }

    if (!anyVisible && !fading) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      cancelAnimationFrame(/** @type {number} */ (raf));
      raf = null; // fully idle until a controller wakes the loop
      return;
    }

    const { engineSig, sig, fov } = viewSig();
    const d = frameDecision({ sig, lastSig, engineSig, lastEngineSig, quiet, fading, everyFrame, dirty });
    quiet = d.quiet;
    lastEngineSig = engineSig;
    if (d.rest) {
      cancelAnimationFrame(/** @type {number} */ (raf));
      raf = null;
      if (!restTimer) restTimer = setTimeout(restCheck, 1000);
    }
    if (!d.draw) return;
    lastSig = sig;
    dirty = false;

    projCache = new Map();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const view = { W, H, fov, now, proj };
    for (const L of layers) {
      if (L.state.alpha <= 0.004) continue;
      ctx.save();
      try { L.draw(ctx, view, L.state); } catch (err) { /* one layer's bug must not kill the rest */ }
      ctx.restore();
    }
  }
  function ensureLoop() { if (!raf) { lastT = 0; raf = requestAnimationFrame(frame); } }
  // The view may move from here on: run at full rate until it rests again.
  const wakeMoving = () => { quiet = 0; ensureLoop(); };

  // Input on the sky: a press, a drag (any held pointer), the wheel, keys.
  wrap.addEventListener('pointerdown', wakeMoving, { capture: true, passive: true });
  wrap.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'touch') wakeMoving(); }, { capture: true, passive: true });
  wrap.addEventListener('wheel', wakeMoving, { capture: true, passive: true });
  window.addEventListener('keydown', wakeMoving, { capture: true, passive: true });
  // The engine's own move calls (flights, gyro, Sky Now, tours, restores)
  // wake the loop after they act; the engine still does the moving.
  const eng = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (aladin));
  for (const name of ['gotoRaDec', 'animateToRaDec', 'setFoV', 'zoomToFoV', 'setRotation', 'setFrame', 'setProjection']) {
    const orig = eng[name];
    if (typeof orig !== 'function') continue;
    eng[name] = function (/** @type {unknown[]} */ ...args) {
      const r = orig.apply(this, args);
      wakeMoving();
      return r;
    };
  }

  inst = {
    addLayer(spec) {
      const L = {
        ...spec,
        state: /** @type {OverlayState} */ ({ alpha: 0, target: 0, revealStart: null })
      };
      layers.push(L);
      layers.sort((a, b) => (a.z || 0) - (b.z || 0));
      return {
        show({ reveal = false } = {}) {
          L.state.target = 1;
          if (reveal && motionOK()) L.state.revealStart = performance.now();
          dirty = true;
          ensureLoop();
        },
        hide() {
          L.state.target = 0;
          L.state.revealStart = null;
          dirty = true;
          ensureLoop();
        },
        dirty() { dirty = true; ensureLoop(); },
        state: L.state
      };
    },
    wake: ensureLoop,
    get reduceMotion() { return !motionOK(); }
  };
  return inst;
}

// ---- shared drawing helpers ----

/**
 * Trace an [ra,dec] polyline as canvas subpaths via view.proj, breaking at
 * off-view gaps and projection glitches. Returns drawn pixel length (for
 * dash-based reveals).
 * @param {CanvasRenderingContext2D} ctx @param {OverlayView} view @param {ArrayLike<number>[]} line [ra, dec] points
 */
export function tracePath(ctx, view, line) {
  const MAX_SEG = 0.6 * Math.max(view.W, view.H);
  let len = 0, pen = false, px = 0, py = 0;
  for (let i = 0; i < line.length; i++) {
    const p = view.proj(line[i][0], line[i][1]);
    if (!p) { pen = false; continue; }
    if (!pen) { ctx.moveTo(p[0], p[1]); pen = true; }
    else {
      const d = Math.hypot(p[0] - px, p[1] - py);
      if (d > MAX_SEG) ctx.moveTo(p[0], p[1]);
      else { ctx.lineTo(p[0], p[1]); len += d; }
    }
    px = p[0]; py = p[1];
  }
  return len;
}

/** Halo-backed label text (strokeText halo beats shadowBlur ~10×). @param {CanvasRenderingContext2D} ctx @param {string} text @param {number} x @param {number} y @param {string} fill @param {string} halo @param {number} [haloWidth] */
export function haloText(ctx, text, x, y, fill, halo, haloWidth = 3) {
  ctx.strokeStyle = halo;
  ctx.lineWidth = haloWidth;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}
