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
//       For sources of unknown luminosity only; H8 replaces it where the
//       luminosity is known.
//   H6  Nothing switches. Every fade is a smoothstep at least
//       MIN_FADE_DECADES wide, which is what regionFade enforces.
//   H7  Overlaps are masked in the data or the shader, never drawn twice:
//       holeUniform gives a point layer the sphere it must leave empty.
//   H8  Apparent brightness: a source of known absolute magnitude is as
//       bright as it looks from the EYE, under an exposure that deepens
//       with the scale (magLimit, apparentLight).
//   H9  Luminosity to census: galaxies with luminosities blend into the
//       web's one light per galaxy over a fixed range (censusWeight).
//   docs/universe/JOURNEY.md section 1 is the normative text for H8 and H9.
//
// A layer's visibility is a product of these. A layer-specific "if the
// camera is nearer than X, hide" is a bug by the contract.

import { PC_M } from './units.js';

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
 * @param {readonly number[]} rule.anchorM   the region's anchor, world metres (relative to `origin` if given)
 * @param {'geocentre'|'heliocentre'|'SSB'} [rule.origin]  a moving origin the anchor is relative to
 *        (the Sun's belts are anchored on the Sun wherever the clock puts it)
 * @param {number} rule.fromLog     log10 metres where the fade starts
 * @param {number} rule.toLog       log10 metres where it ends
 * @param {boolean} [rule.fadeOut]  true for a layer that DISAPPEARS with distance
 * @returns {(fs:import('../types/map-engine.js').FrameState) => number} opacity 0..1
 */
export function regionFade({ anchorM, fromLog, toLog, fadeOut = false, origin }) {
  if (!(toLog - fromLog >= MIN_FADE_DECADES)) {
    throw new RangeError(`regionFade: ${fromLog}..${toLog} is narrower than ${MIN_FADE_DECADES} decade (rule H6)`);
  }
  const anchor = [...anchorM];
  return (fs) => {
    const o = origin ? fs.origins[origin] : [0, 0, 0];
    const away = Math.hypot(fs.eye[0] - anchor[0] - o[0], fs.eye[1] - anchor[1] - o[1], fs.eye[2] - anchor[2] - o[2]);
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

// ---- the sky end: the dissolve between the sky and the map ----

/**
 * The dissolve between the observed sky and the map (JOURNEY 4, decision
 * 40): every hand-over, lift-off (to 'map') and landing (to 'sky') alike,
 * cross-fades the two over ARRIVAL_FADE_MS, never a cut. `map` is the map's
 * opacity, drawn over the sky, which stays on screen underneath until the
 * dissolve ends, so the sky's share of what is seen is `sky` = 1 - `map`
 * and no frame is without either. A smoothstep in time (H6). The always-visible
 * label turns at the midpoint (`label`). With animations off it is instant:
 * the end state at once.
 * @param {number} elapsedMs since the dissolve began
 * @param {'map'|'sky'} to the view being handed to
 * @param {boolean} [animate] the Animations setting
 * @returns {{map: number, sky: number, label: 'map'|'sky', done: boolean}}
 */
export function skyMapDissolve(elapsedMs, to, animate = true) {
  const from = to === 'map' ? 'sky' : 'map';
  const e = animate ? Math.max(0, elapsedMs) : ARRIVAL_FADE_MS;
  const w = smoothstep(0, ARRIVAL_FADE_MS, e);   // weight of the view arriving
  const map = to === 'map' ? w : 1 - w;
  return { map, sky: 1 - map, label: e >= ARRIVAL_FADE_MS / 2 ? to : from, done: e >= ARRIVAL_FADE_MS };
}

// ---- H7: masked overlaps ----

/**
 * H7. The sphere a point layer leaves empty because another layer draws
 * what is inside it better (the Local Volume's measured distances inside
 * the surveys' redshift distances), as the point program's uHole: centre
 * from the eye in units of d, radius in units of d. Radius 0 masks nothing.
 * @param {import('../types/map-engine.js').FrameState} fs
 * @param {{centreM: readonly number[], radiusM: number} | null | undefined} hole  world metres
 * @returns {number[]} [x, y, z, r]
 */
export function holeUniform(fs, hole) {
  if (!hole || !(hole.radiusM > 0)) return [0, 0, 0, 0];
  const c = hole.centreM;
  return [(c[0] - fs.eye[0]) / fs.d, (c[1] - fs.eye[1]) / fs.d, (c[2] - fs.eye[2]) / fs.d, hole.radiusM / fs.d];
}

// ---- H8: apparent brightness ----

/** Ten parsecs, m: where apparent and absolute magnitude agree. */
export const TEN_PC_M = 10 * PC_M;
/**
 * H8. The camera's exposure: the faintest apparent magnitude that still
 * draws, as anchors [log10 d, magnitude], linear in log d between them and
 * flat beyond the ends. Near home it is the naked eye's limit, so the stars
 * look as they do in the sky; it deepens with the scale, like a longer
 * exposure for a larger scene, so the solar neighbourhood shows as a cloud
 * of stars from outside and the Local Group's dwarfs show at its scale.
 * Monotonic and at most MAX_EXPOSURE_SLOPE magnitudes per decade, so a zoom
 * brightens things gradually and nothing switches (H6).
 */
export const EXPOSURE_CURVE = Object.freeze([
  [15, 6.5], [17.3, 11], [18.6, 12], [20, 13], [20.9, 16], [22.75, 24], [24.5, 30]
].map((a) => Object.freeze(a)));
/** Magnitudes per decade of distance the exposure may change at most. */
export const MAX_EXPOSURE_SLOPE = 5;
/** H8. A source this many magnitudes brighter than the limit draws at full light. */
export const MAG_RANGE = 8;

/** H8. The limiting magnitude for a camera at distance `d` (m) from its focus. @param {number} d */
export function magLimit(d) {
  const x = Math.log10(d), c = EXPOSURE_CURVE;
  if (!(x > c[0][0])) return c[0][1];
  for (let i = 1; i < c.length; i++) {
    if (x <= c[i][0]) return c[i - 1][1] + (c[i][1] - c[i - 1][1]) * (x - c[i - 1][0]) / (c[i][0] - c[i - 1][0]);
  }
  return c[c.length - 1][1];
}

/** Apparent magnitude of a source of absolute magnitude `absMag` at `distM` metres. @param {number} absMag @param {number} distM */
export function apparentMagnitude(absMag, distM) {
  return absMag + 5 * Math.log10(distM / TEN_PC_M);
}

/**
 * H8. Light (0..1) of a source `distM` metres from the eye under the limit
 * `mLim`: 0 at the limit, 1 from MAG_RANGE magnitudes brighter, linear in
 * magnitude between, so equal steps of magnitude are equal steps of
 * brightness, as on a star chart. A source resolved into a glow keeps its
 * surface brightness: its magnitude per sprite is raised by 5 log10 of how
 * many times wider than a point it is drawn (shaders/points.js). The GLSL
 * twin is apparentLight() in shaders/chunks.js.
 * @param {number} absMag @param {number} distM @param {number} mLim
 */
export function apparentLight(absMag, distM, mLim) {
  return Math.max(0, Math.min(1, (mLim - apparentMagnitude(absMag, distM)) / MAG_RANGE));
}

/** H8. A source at full light is drawn this many times wider than a faint one. */
export const BRIGHT_SIZE_GAIN = 2;

/**
 * H8. How many times wider than a faint point a source of light `light`
 * (0..1, apparentLight) is drawn: 1 + BRIGHT_SIZE_GAIN x light^2, so the
 * brightest stars are larger dots, as on a star chart and in the sky view,
 * while faint ones stay points. The GLSL twin is apparentSizeScale() in
 * shaders/chunks.js.
 * @param {number} light
 */
export function apparentSizeScale(light) {
  const l = Math.max(0, Math.min(1, light));
  return 1 + BRIGHT_SIZE_GAIN * l * l;
}

// ---- H9: luminosity to census ----

/** H9. log10 d (m) over which galaxies with luminosities blend into the web's equal light per galaxy. */
export const CENSUS_FROM_LOG = 23.5, CENSUS_TO_LOG = 24.0;

/** H9. 0: each galaxy as bright as it is (H8); 1: each galaxy one equal unit, like a survey point. @param {number} d */
export function censusWeight(d) {
  return smoothstep(CENSUS_FROM_LOG, CENSUS_TO_LOG, Math.log10(d));
}
