// Map of the universe: relief of a tiled body, read from its `aux` channel
// (format "tiles1", docs/universe/FORMATS.md section 6; the writer is
// tools/universe/builders/bodyrelief.py, the encoding constants are in
// tools/universe/contract.py). Pure: no DOM, no GL. Unit-tested in
// tests/unit.mjs against a fixture the writer made
// (the aux samples in the tests fixtures folder, relief). The GLSL twin of every function
// here is js/universe/shaders/relief.js (RELIEF_CHUNK).
//
//  · decoding: an aux texel (R, G, B bytes) -> a tangent-space unit normal
//    and a height in metres above the body's reference sphere;
//  · frames: the tangent frame at a body-frame direction d on cube face f,
//    T = normalize(r - (r.d) d), B = d x T, N = d (r the face's right axis,
//    bodytiles.js faceAxes), and the turn of a tangent-space normal into the
//    body frame;
//  · light: an ILLUSTRATIVE photometric model for airless bodies (the Moon):
//    Lommel-Seeliger, 2 mu0 / (mu0 + mu), evaluated with the RELIEF normal,
//    so a crater's sunward wall is bright and the far wall dark near the
//    terminator, and the full Moon is flat-bright to the limb (no Lambert
//    limb darkening). A display choice, flagged: no constant here is fitted
//    to a measurement.
//
// Relief is stored at true scale (slopes from heights in metres on the body's
// real radius). DISPLAY_EXAGGERATION is the one named display setting; it is 1
// (none), and a renderer that ever raises it must say so on the body's card.

import { faceAxes } from './bodytiles.js';

/** aux R, G: x = (v - AUX_NORMAL_ZERO) / AUX_NORMAL_UNIT (contract.py). */
export const AUX_NORMAL_ZERO = 128;
export const AUX_NORMAL_UNIT = 127;

/**
 * The illustrative photometric model and its named constants. Display choices, not measurements.
 *  · model: Lommel-Seeliger (single scattering in a dark regolith), normalised so that flat ground with the
 *    Sun and the eye overhead is 1.
 *  · terminatorSoftness: the cosine of the Sun's angle from the SPHERE's normal over which relief light fades
 *    out past the body's terminator (0.03: about 1.7 degrees); peaks just beyond it still catch the light,
 *    deeper ground does not (no cast shadows are traced).
 *  · minMu: the smallest cosine of the eye's angle used, so a slope turned away at the limb stays finite.
 */
export const LUNAR_PHOTOMETRY = Object.freeze({
  model: 'Lommel-Seeliger',
  illustrative: true,
  terminatorSoftness: 0.03,
  minMu: 0.02
});

/** Vertical exaggeration applied for display: 1 = true relief. Raising it is a flagged display choice. */
export const DISPLAY_EXAGGERATION = 1;

/**
 * @typedef {{ offsetM: number, scaleM: number, referenceRadiusM: number, verticalExaggeration: number }} AuxHeight
 */

/**
 * The aux channel's height decoding from a body index (index.json, parsed JSON). Throws if absent or malformed.
 * @param {any} index
 * @returns {AuxHeight}
 */
export function auxHeight(index) {
  const aux = index && index.channels && index.channels.aux;
  const h = aux && aux.height;
  const ok = (/** @type {unknown} */ x) => typeof x === 'number' && Number.isFinite(x);
  if (!h || !ok(h.offset_m) || !ok(h.scale_m) || !(h.scale_m > 0) || !ok(h.reference_radius_m) || !(h.reference_radius_m > 0)) {
    throw new Error('tiles1 index: channel aux has no valid height {offset_m, scale_m > 0, reference_radius_m > 0}');
  }
  const ve = aux.vertical_exaggeration ?? 1;
  if (ve !== 1) throw new Error(`tiles1 index: aux vertical_exaggeration ${ve}: the data must be true scale (1)`);
  return { offsetM: h.offset_m, scaleM: h.scale_m, referenceRadiusM: h.reference_radius_m, verticalExaggeration: 1 };
}

/**
 * Tangent-space unit normal of an aux texel's R and G bytes (z outward, reconstructed).
 * @param {number} r @param {number} g
 * @param {number[]|Float64Array} [out]
 */
export function decodeAuxNormal(r, g, out = [0, 0, 0]) {
  const x = (r - AUX_NORMAL_ZERO) / AUX_NORMAL_UNIT, y = (g - AUX_NORMAL_ZERO) / AUX_NORMAL_UNIT;
  const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
  const k = 1 / Math.hypot(x, y, z);
  out[0] = x * k;
  out[1] = y * k;
  out[2] = z * k;
  return out;
}

/** Height in metres above the reference sphere of an aux texel's B byte. @param {number} b @param {AuxHeight} h */
export function decodeAuxHeight(b, h) {
  return h.offsetM + h.scaleM * b;
}

/**
 * A tangent-space normal with its slope multiplied by k (k = 1: unchanged), renormalised.
 * @param {ArrayLike<number>} nts @param {number} k
 * @param {number[]|Float64Array} [out]
 */
export function exaggerate(nts, k, out = [0, 0, 0]) {
  const x = nts[0] * k, y = nts[1] * k, z = nts[2], n = 1 / Math.hypot(x, y, z);
  out[0] = x * n;
  out[1] = y * n;
  out[2] = z * n;
  return out;
}

/**
 * Tangent frame at unit body-frame direction d on a face: T = normalize(r - (r.d) d), B = d x T.
 * @param {number} face @param {ArrayLike<number>} d
 * @returns {{ t: number[], b: number[] }}
 */
export function tangentFrame(face, d) {
  const { r } = faceAxes(face);
  const k = r[0] * d[0] + r[1] * d[1] + r[2] * d[2];
  let t = [r[0] - k * d[0], r[1] - k * d[1], r[2] - k * d[2]];
  const n = 1 / Math.hypot(t[0], t[1], t[2]);
  t = t.map((v) => v * n);
  const b = [d[1] * t[2] - d[2] * t[1], d[2] * t[0] - d[0] * t[2], d[0] * t[1] - d[1] * t[0]];
  return { t, b };
}

/**
 * A tangent-space normal turned into the body frame at unit direction d on a face (unit length out).
 * @param {number} face @param {ArrayLike<number>} d @param {ArrayLike<number>} nts
 * @param {number[]|Float64Array} [out]
 */
export function tangentToBody(face, d, nts, out = [0, 0, 0]) {
  const { t, b } = tangentFrame(face, d);
  const x = nts[0] * t[0] + nts[1] * b[0] + nts[2] * d[0];
  const y = nts[0] * t[1] + nts[1] * b[1] + nts[2] * d[1];
  const z = nts[0] * t[2] + nts[1] * b[2] + nts[2] * d[2];
  const n = 1 / Math.hypot(x, y, z);
  out[0] = x * n;
  out[1] = y * n;
  out[2] = z * n;
  return out;
}

/** Lommel-Seeliger 2 mu0 / (mu0 + mu); 0 where the Sun or the eye is below the local horizon. @param {number} mu0 @param {number} mu */
export function lommelSeeliger(mu0, mu) {
  if (!(mu0 > 0) || !(mu > 0)) return 0;
  return 2 * mu0 / (mu0 + mu);
}

/**
 * Brightness factor (multiplies the albedo / colour texel) of a point of an airless body, by the illustrative
 * model: Lommel-Seeliger with the relief normal n, faded out past the sphere's terminator. 1 for flat ground
 * with the Sun and the eye overhead. All vectors in one frame (the body frame, say), unit length.
 * @param {ArrayLike<number>} n      relief normal
 * @param {ArrayLike<number>} d      sphere normal (the unit direction of the point from the body's centre)
 * @param {ArrayLike<number>} toSun  from the point toward the Sun
 * @param {ArrayLike<number>} toEye  from the point toward the eye
 */
export function lunarLight(n, d, toSun, toEye) {
  const P = LUNAR_PHOTOMETRY;
  const mu0 = n[0] * toSun[0] + n[1] * toSun[1] + n[2] * toSun[2];
  const mu = Math.max(n[0] * toEye[0] + n[1] * toEye[1] + n[2] * toEye[2], P.minMu);
  const s = d[0] * toSun[0] + d[1] * toSun[1] + d[2] * toSun[2];
  return lommelSeeliger(mu0, mu) * smoothstep(-P.terminatorSoftness, P.terminatorSoftness, s);
}

/** GLSL's smoothstep. @param {number} e0 @param {number} e1 @param {number} x */
function smoothstep(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}
