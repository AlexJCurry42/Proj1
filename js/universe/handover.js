// Map of the universe: how things appear, hand over to one another and fade,
// from the globe to the edge. One rule set, written once
// (ENGINE-DESIGN.md 2.4, rules H1 to H7), so that no layer invents its own
// and no scene needs tuning by hand. Pure and DOM-free.
//
//   H1  Physical things are drawn at true size, always. (A rule for layers:
//       use camera.sizePx to know how large that is on screen.)
//   H2  A marker stands in for a thing too small to see: markerAlpha.
//   H3  Children collapse into their parent as they converge: childAlpha.
//   H4  A layer that IS a region fades by where the eye is: regionFade.
//   H5  Far background does not paint over the foreground: backgroundFalloff.
//   H6  Nothing switches. Every fade is a smoothstep at least
//       MIN_FADE_DECADES wide, which is what regionFade enforces.
//   H7  Overlaps are masked in the data or the shader, never drawn twice.
//       (A rule for layers; there is nothing to share until two overlap.)
//
// A layer's visibility is a product of these. A layer-specific "if the
// camera is nearer than X, hide" is a bug by the contract.

/** Hermite smoothstep from 0 at `lo` to 1 at `hi`. @param {number} lo @param {number} hi @param {number} x */
export function smoothstep(lo, hi, x) {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

// H2: the thing itself takes over between these apparent sizes (CSS px).
export const MARKER_FULL_PX = 6, MARKER_GONE_PX = 12;

/** H2. Opacity of a marker for a thing whose own disc is `thingPx` across: full below 6 px, gone by 12 px. */
/** @param {number} thingPx */
export function markerAlpha(thingPx) {
  return 1 - smoothstep(MARKER_FULL_PX, MARKER_GONE_PX, thingPx);
}

// H3: a child's label or marker fades as it closes on its parent (CSS px).
export const CHILD_GONE_PX = 14, CHILD_FULL_PX = 30;

/** H3. Opacity of a child's label or marker `separationPx` from its parent on screen. */
/** @param {number} separationPx */
export function childAlpha(separationPx) {
  return smoothstep(CHILD_GONE_PX, CHILD_FULL_PX, separationPx);
}

/**
 * H6. The narrowest fade allowed, in decades of distance. At the fastest
 * zoom the app performs (about 3 decades a second) half a decade still
 * lasts 150 ms, so a fade can never read as a switch.
 */
export const MIN_FADE_DECADES = 0.5;

/**
 * H4. A fade for a layer that represents a REGION (the star bubble, the web
 * beyond the Milky Way). It is judged on log10(|eye - anchor| + d): how far
 * the eye is from the region's anchor, never on where the focus is, so the
 * web appears as the camera leaves the Galaxy wherever it is looking.
 *
 * @param {object} rule
 * @param {readonly number[]} rule.anchorM   the region's anchor, world metres
 * @param {number} rule.fromLog     log10 metres where the fade starts
 * @param {number} rule.toLog       log10 metres where it ends
 * @param {boolean} [rule.fadeOut]  true for a layer that DISAPPEARS with distance
 * @returns {(fs:import('../types/map-engine.js').FrameState) => number} opacity 0..1
 */
export function regionFade({ anchorM, fromLog, toLog, fadeOut = false }) {
  if (!(toLog - fromLog >= MIN_FADE_DECADES)) {
    throw new RangeError(`regionFade: ${fromLog}..${toLog} is narrower than ${MIN_FADE_DECADES} decade (rule H6)`);
  }
  const anchor = [...anchorM];
  return (fs) => {
    const away = Math.hypot(fs.eye[0] - anchor[0], fs.eye[1] - anchor[1], fs.eye[2] - anchor[2]);
    const a = smoothstep(fromLog, toLog, Math.log10(away + fs.d));
    return fadeOut ? 1 - a : a;
  };
}

/** H5: light from points more than this many focus distances away falls off as 1/depth. */
export const BACKGROUND_FROM_D = 3;

/** H5. Light weight of a point at depth `w` (units of d). The GLSL twin is backgroundFalloff() in shaders/chunks.js. */
/** @param {number} w */
export function backgroundFalloff(w) {
  return Math.min(1, BACKGROUND_FROM_D / w);
}

/**
 * Opacity of something that is legible only within a window of apparent
 * sizes: it fades in between `inFrom` and `inTo` pixels and out between
 * `outFrom` and `outTo` (reference rings 45-100 / 500-1,100; label extents
 * 14-40 / 2,500-6,000; orbit lines).
 * @param {number} px @param {{inFrom: number, inTo: number, outFrom: number, outTo: number}} window
 */
export function sizeWindowAlpha(px, { inFrom, inTo, outFrom, outTo }) {
  return smoothstep(inFrom, inTo, px) * (1 - smoothstep(outFrom, outTo, px));
}

/** How long newly arrived data takes to reach full light, ms (ENGINE-DESIGN 2.5). */
export const ARRIVAL_FADE_MS = 400;

/** Light weight of data that arrived `elapsedMs` ago: a linear ramp over ARRIVAL_FADE_MS, in time, not frames. */
/** @param {number} elapsedMs */
export function arrivalFade(elapsedMs) {
  return Math.max(0, Math.min(1, elapsedMs / ARRIVAL_FADE_MS));
}
