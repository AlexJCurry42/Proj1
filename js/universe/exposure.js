// Map of the universe: the web drawn as light (ENGINE-DESIGN.md 5.2). The
// numbers and the pure rules of the light pipeline, written once, with the
// GLSL twins in shaders/composite.js and shaders/points.js. Pure and
// DOM-free, so the unit suite checks them in Node.
//
//   1. The web's points ADD their light into a half-resolution buffer of
//      half floats (or, where a device cannot render into half floats, an
//      8-bit buffer scaled down, each write dithered to its step so faint
//      light is kept on average: the "rgba8" fallback, ditherToStep).
//   2. Each sprite widens to the projected mean spacing of the points drawn
//      (kernelPx), carrying 1/k^2 of the light, so total light is conserved.
//   3. A soft focal slab through the focus weights each point by its depth
//      offset from the focus (slabWeight); "Slice" thins it.
//   4. Exposure is MEASURED from the frame: the brightness-weighted mean
//      E[L^2]/E[L] of the buffer, which empty pixels do not dilute, is held
//      at EXPOSURE_TARGET by setting the light per point (exposureTarget,
//      approachExposure), smoothed over EXPOSURE_SMOOTH_MS. However high the
//      exposure goes, no sprite is brighter at its centre than
//      POINT_LIGHT_CAP (pointPeak): a sparse view brings its galaxies up to
//      a visible level, and exposure cannot resurrect the faded background.
//   5. A composite pass tone-maps the buffer with asinh (toneMap) and adds
//      it over the bodies, lines and stars already on the screen.
//
// Only layers that declare lightTarget 'hdr' (the web: measured points and
// the simulated fill, one exposure for both so their seam is never a step)
// go through this. Stars, the Local Volume and the Solar System keep the
// absolute brightness rule H8 gives them and are drawn straight to the
// screen, so a change in the web's exposure never dims or burns them.

/** Mid level of the tone map, in the buffer's light units. */
export const TONE_MID = 1;
/** Light at which the tone map reaches white: 8 times the mid level. */
export const TONE_WHITE = 8 * TONE_MID;
/** The brightness-weighted mean light the exposure holds the web at. */
export const EXPOSURE_TARGET = 1.6 * TONE_MID;
/**
 * The brightest a sprite's centre may be, before the slab and rule H5 dim it: exposure cannot resurrect
 * faded background. The design's 0.6 left a lone galaxy at a fifth of white, so a sparse view (the
 * Virgo scale on real data) went dark; at the exposure's own target a lone galaxy shows at 0.45 of
 * white, the brightness the first demo gave every web point.
 */
export const POINT_LIGHT_CAP = EXPOSURE_TARGET;
/** Below this the web is considered black; the exposure never goes lower. */
export const POINT_LIGHT_MIN = 1e-6;
/**
 * The exposure never goes higher than this: every sprite is then at its
 * cap whatever its kernel (8 px is 5 base points wide, 1/25 of the light at
 * its centre), so more would change nothing but the time to come back.
 */
export const POINT_LIGHT_MAX = POINT_LIGHT_CAP * 25;
/** Time constant of the exposure's approach to its measured target, ms. */
export const EXPOSURE_SMOOTH_MS = 300;
/** The exposure counts as settled once within this factor of its target. */
export const EXPOSURE_SETTLED = 1.02;
/** A fade below this is too faint to measure: the exposure holds its last value. */
export const MEASURE_MIN_ALPHA = 0.05;

/** The design's base sprite: a point source is 1.6 CSS px across. */
export const POINT_PX = 1.6;
/** The kernel is this fraction of the projected mean spacing of the points drawn. */
export const KERNEL_OF_SPACING = 0.6;

/**
 * The focal slab (ENGINE-DESIGN 5.1 d/l and m/n): half-thickness in units of
 * d, and the weight of light outside it. "soft" is the default, "slice"
 * the control that thins it to read walls and filaments.
 */
export const SLABS = Object.freeze({
  soft: Object.freeze({ halfThickness: 0.15, floor: 0.25 }),
  slice: Object.freeze({ halfThickness: 0.05, floor: 0.04 })
});

/**
 * Light weights by environment (void, wall, filament, node), applied only
 * where the point's environment is classified (cls bit 7). The design's
 * values (ENGINE-DESIGN 1.2.3), not yet tuned on the tagged data (risk R6).
 */
export const ENV_WEIGHTS = Object.freeze([0.5, 1.0, 1.6, 2.0]);

/**
 * The format of the light buffer: half floats where the device can render
 * into them (EXT_color_buffer_float, or EXT_color_buffer_half_float), else
 * the "rgba8" fallback: linear 8-bit accumulation of light scaled by
 * RGBA8_STORE, with the same exposure loop and composite.
 * @param {{colorBufferFloat: boolean, colorBufferHalfFloat: boolean, forceRgba8?: boolean}} caps
 * @returns {'rgba16f'|'rgba8'}
 */
export function lightTargetFormat({ colorBufferFloat, colorBufferHalfFloat, forceRgba8 = false }) {
  if (forceRgba8) return 'rgba8';
  return colorBufferFloat || colorBufferHalfFloat ? 'rgba16f' : 'rgba8';
}
/** In the rgba8 fallback the buffer holds light / TONE_WHITE, so white is 1 and nothing below it clips. */
export const RGBA8_STORE = 1 / TONE_WHITE;
/** Light units per stored unit for a buffer format. @param {'rgba16f'|'rgba8'} format */
export const storeScale = (format) => (format === 'rgba8' ? RGBA8_STORE : 1);

/**
 * The tone map (the composite's GLSL twin): asinh of the light in units of
 * the mid level, white at TONE_WHITE. Linear for faint light (a lone galaxy
 * keeps its brightness relative to its neighbours), logarithmic for bright
 * (the core of a cluster does not burn out). Applied to luminance, so the
 * hue of each point is kept.
 * @param {number} light @returns {number} 0..1
 */
export function toneMap(light) {
  return Math.min(1, Math.asinh(Math.max(0, light) / TONE_MID) / Math.asinh(TONE_WHITE / TONE_MID));
}

/**
 * Sprite diameter in CSS px for points whose projected mean spacing is
 * `spacingPx` CSS px: the base point, widened to KERNEL_OF_SPACING of the
 * spacing, at most `capPx` (the tier's kernel cap). The GLSL twin is in
 * shaders/points.js. Each sprite carries 1 / (diameter / POINT_PX)^2 of its light.
 * @param {number} spacingPx @param {number} capPx
 */
export function kernelPx(spacingPx, capPx) {
  return Math.min(Math.max(KERNEL_OF_SPACING * spacingPx, POINT_PX), Math.max(capPx, POINT_PX));
}

/**
 * The focal slab's weight for a point at depth `w` (units of d; the focus
 * is at w = 1): 1 in the slab, falling as a Gaussian of the depth offset to
 * the slab's floor, which the background falloff (rule H5) multiplies.
 * @param {number} w @param {{halfThickness: number, floor: number}} slab @param {number} background  rule H5's weight at w
 */
export function slabWeight(w, { halfThickness, floor }, background) {
  const g = Math.exp(-(((w - 1) / halfThickness) ** 2));
  return floor * background + (1 - floor * background) * g;
}

// ---- the measured exposure ----

/**
 * The statistic travels from the GPU in one RGBA8 pixel: log2 of
 * E[L^2]/E[L] on 16 bits over [-STAT_LOG_RANGE, +STAT_LOG_RANGE], and a
 * byte that says whether the buffer held any light at all.
 */
export const STAT_LOG_RANGE = 24;

/** @param {number} stat  E[L^2]/E[L], > 0 @returns {[number, number, number, number]} the bytes the encode shader writes */
export function encodeStatistic(stat) {
  const x = Math.min(1, Math.max(0, (Math.log2(stat) + STAT_LOG_RANGE) / (2 * STAT_LOG_RANGE)));
  const v = Math.floor(x * 65535 + 0.5);
  return [v >> 8, v & 255, 255, 255];
}

/**
 * @param {ArrayLike<number>} bytes  one RGBA8 pixel from the encode pass
 * @returns {number | null} E[L^2]/E[L], or null when the buffer was empty
 */
export function decodeStatistic(bytes) {
  if (bytes[2] < 128) return null;
  const x = (bytes[0] * 256 + bytes[1]) / 65535;
  return 2 ** (x * 2 * STAT_LOG_RANGE - STAT_LOG_RANGE);
}

/**
 * The statistic summed on the CPU, for the rgba8 fallback: `bytes` are the
 * statistic target's RGBA8 texels, whose red channel holds the stored
 * luminance (light x `store`).
 * @param {Uint8Array} bytes @param {number} store
 * @returns {number | null} E[L^2]/E[L] in light units, or null when there is no light
 */
export function statisticOfBytes(bytes, store) {
  let s1 = 0, s2 = 0;
  for (let i = 0; i < bytes.length; i += 4) { const l = bytes[i]; s1 += l; s2 += l * l; }
  return s1 > 0 ? s2 / s1 / 255 / store : null;
}

/**
 * The statistic of an rgba8 read-back of a buffer the web WAS drawn into.
 * An 8-bit target rounds each sprite's light to steps of 1/255 (stored
 * units) as it adds it, so at a low exposure every sprite can round to
 * nothing: an empty read then does not mean "no light", only "fainter than
 * half a step". Taken as "nothing to measure" (null), the exposure held
 * whatever value it had, and a view entered from a brighter one stayed up
 * to a hundred times too dark. Here the empty read counts as that half
 * step, an upper bound on the true statistic: the exposure it calls for is
 * a lower bound on the right one, so the loop climbs without overshooting
 * until the light shows, then measures it as usual (or stops at
 * POINT_LIGHT_MAX, as the half-float path does on a faint view).
 * @param {Uint8Array} bytes @param {number} store
 * @returns {number} E[L^2]/E[L] in light units
 */
export function statisticOfDrawnBytes(bytes, store) {
  return statisticOfBytes(bytes, store) ?? RGBA8_HALF_STEP / store;
}
/** One step of an 8-bit target, in stored units. */
export const RGBA8_STEP = 1 / 255;
/** Half of one 8-bit step, in stored units: what an rgba8 target rounds away. */
export const RGBA8_HALF_STEP = RGBA8_STEP / 2;
/**
 * The step a light buffer's writes are dithered to, from its store (storeScale): an 8-bit step in the rgba8
 * fallback (store RGBA8_STORE), none for half floats (store 1).
 * @param {number} store
 */
export const storeStep = (store) => (store === RGBA8_STORE ? RGBA8_STEP : 0);

/**
 * Dithered rounding of one write to a target of `step` (the GLSL twin is in
 * shaders/points.js and shaders/composite.js): down to a whole number of
 * steps, plus one step with probability equal to the remainder (`u` uniform
 * on [0, 1)). The target's own round-to-nearest then keeps it exactly.
 * Plain rounding adds nothing for any write under half a step, and a wide
 * web sprite is MOSTLY such writes: in the rgba8 fallback the far scales
 * lost a third of their light and more, a loss the exposure cannot see
 * (the light it measures is what survived). Dithered, every write keeps its
 * light on average, so the 8-bit buffer holds the half-float one's light
 * plus noise of under one step per write, which the many sprites a pixel
 * sums average away. Step 0: unchanged (half floats).
 * @param {number} value @param {number} step @param {number} u
 */
export function ditherToStep(value, step, u) {
  return step > 0 ? Math.floor(value / step + u) * step : value;
}

/**
 * The exposure a measurement calls for. The buffer was drawn with light per
 * point `used` under a fade `alpha` (the layers' H4 fade), and its statistic
 * came back as `measured`. Light adds linearly, so the statistic is
 * proportional to the light per point: the light that puts it at
 * EXPOSURE_TARGET is used x TARGET / measured, with the fade divided out so
 * that exposure does not undo a fade. Null when there is nothing to
 * measure (an empty buffer, or a fade too faint to judge).
 * @param {{used: number, alpha: number, measured: number | null}} s
 * @returns {number | null}
 */
export function exposureTarget({ used, alpha, measured }) {
  if (measured == null || !(measured > 0) || !(alpha >= MEASURE_MIN_ALPHA)) return null;
  return clampExposure(used * alpha * EXPOSURE_TARGET / measured);
}

/**
 * One frame's move of the exposure towards its target: in log space, with
 * time constant EXPOSURE_SMOOTH_MS, so a change of scene brightens or dims
 * smoothly whatever the frame rate.
 * @param {number} current @param {number | null} target @param {number} dtMs
 */
export function approachExposure(current, target, dtMs) {
  if (target == null) return current;
  const k = 1 - Math.exp(-Math.max(0, dtMs) / EXPOSURE_SMOOTH_MS);
  return clampExposure(current * (target / current) ** k);
}

/** @param {number} e */
export const clampExposure = (e) => Math.min(POINT_LIGHT_MAX, Math.max(POINT_LIGHT_MIN, e));

/**
 * The light at the centre of one web sprite (the GLSL twin is in
 * shaders/points.js): the exposure, times the points it stands for
 * (`lod`, N/n) and its environment weight, spread over its kernel (k^2),
 * at most POINT_LIGHT_CAP; then the fades, the slab and rule H5.
 * @param {{exposure: number, lod?: number, env?: number, k?: number, fade?: number, slab?: number}} p
 */
export function pointPeak({ exposure, lod = 1, env = 1, k = 1, fade = 1, slab = 1 }) {
  return Math.min(exposure * lod * env / (k * k), POINT_LIGHT_CAP) * fade * slab;
}

/** True once `exposure` is within EXPOSURE_SETTLED of `target` (or there is nothing to approach). @param {number} exposure @param {number | null} target */
export function exposureSettled(exposure, target) {
  return target == null || Math.max(exposure / target, target / exposure) <= EXPOSURE_SETTLED;
}
