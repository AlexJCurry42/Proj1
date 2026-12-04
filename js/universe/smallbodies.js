// Map of the universe: small bodies and spacecraft at the app clock. Pure
// and DOM-free.
//
// SMALL BODIES (smallbodies.bin, SBF1): osculating heliocentric elements,
// mean ecliptic and equinox of J2000, at header.epoch_tdb_jd. Each body is
// moved along its own ellipse to the clock's instant (two-body motion:
// Kepler's equation), rotated to the map's frame (J2000 equatorial, the IAU
// 1976 obliquity JPL uses for these elements) and put on an int32 lattice
// about the Sun (1e-5 AU). Accuracy is the builder's measured statement
// (meta.json accuracy: good near the elements' date, worse years away and
// after close planetary passes); the positions are computed, never measured,
// and the card says so.
//
// SPACECRAFT (spacecraft.json): a published state (position and velocity,
// heliocentric ICRS) extended in a straight line to the clock's instant, as
// the builder states and measures.

import { SBF_E_SCALE, SBF_INC_SCALE, SBF_ANGLE_SCALE } from './sbf.js';
import { AU_M } from './units.js';
import { CLS_SOURCE_SHIFT } from './data.js';
import { ttMinusUtcSeconds } from '../planets.js';

/** @typedef {import('./sbf.js').SbfFile} SbfFile */
/** @typedef {import('./markers.js').Marker} Marker */

/** Light per small body while its belts are close enough to spread over the screen: faint dots, many of them. */
export const SMALL_BODY_LIGHT = 0.35;
/**
 * Beyond this scale (the eye's distance from the Sun plus the view's, the
 * belts' own measure: scene.js BELTS_IN) each body's light falls as the
 * square of the scale, so the belts' light per pixel stays what it is here
 * however far out the eye goes. With a fixed light per body the main belt,
 * 10^5 bodies in an annulus whose area on screen shrinks as 1/scale^2,
 * added up straight on the screen to a solid white slab hiding the Sun and
 * the inner planets (10^12.5 m on a phone: hundreds of bodies a pixel).
 */
export const SMALL_BODY_FULL_LIGHT_M = 10 ** 12.4;

/**
 * Light per small body at the scale `scaleM` (the eye's distance from the Sun plus the view's, metres).
 * @param {number} scaleM
 */
export function smallBodyLight(scaleM) {
  return SMALL_BODY_LIGHT * Math.min(1, (SMALL_BODY_FULL_LIGHT_M / Math.max(scaleM, 1)) ** 2);
}

/**
 * Light per small body in a frame: smallBodyLight at the eye's distance from the Sun (the heliocentre origin) plus the view's.
 * @param {{eye: readonly number[], d: number, origins: Record<string, readonly number[]>}} fs
 */
export function smallBodyLightAt(fs) {
  const sun = fs.origins.heliocentre || [0, 0, 0];
  return smallBodyLight(Math.hypot(fs.eye[0] - sun[0], fs.eye[1] - sun[1], fs.eye[2] - sun[2]) + fs.d);
}

/** The small bodies' lattice: 1e-5 AU a step about the Sun (as the orbit guides). */
export const SMALL_BODY_STEP_M = 1e-5 * AU_M;
/** Gaussian gravitational constant k in degrees: mean motion n = K / a^1.5 degrees a day (a in AU). */
const K_DEG_PER_DAY = 0.9856076686;
/** The obliquity of the J2000 ecliptic JPL uses for elements (IAU 1976): 84381.448 arcsec. */
const OBLIQUITY_RAD = 84381.448 / 3600 * Math.PI / 180;
/** cls source for a position the engine computes (FORMATS.md 2: 9 model), kind 0. */
const CLS_COMPUTED = 9 << CLS_SOURCE_SHIFT;

/** Julian Date (TT) of a JS Date. @param {Date} date */
export function julianDateTT(date) {
  return date.getTime() / 86400000 + 2440587.5 + ttMinusUtcSeconds(date) / 86400;
}

/**
 * Every body's heliocentric position at `date`, on the lattice, with its class byte.
 * @param {SbfFile} sbf @param {Date} date
 * @returns {{points: Int32Array, cls: Uint8Array}}  x, y, z, cls word per body; the SBF1 class per body
 */
export function smallBodyPoints(sbf, date) {
  const dt = julianDateTT(date) - sbf.header.epoch_tdb_jd;
  const n = sbf.count;
  const points = new Int32Array(n * 4);
  const ce = Math.cos(OBLIQUITY_RAD), se = Math.sin(OBLIQUITY_RAD);
  const scale = AU_M / SMALL_BODY_STEP_M;
  for (let i = 0; i < n; i++) {
    const a = sbf.a[i], e = sbf.e[i] * SBF_E_SCALE;
    const inc = sbf.inc[i] * SBF_INC_SCALE, node = sbf.node[i] * SBF_ANGLE_SCALE, w = sbf.peri[i] * SBF_ANGLE_SCALE;
    const M = sbf.M[i] * SBF_ANGLE_SCALE + K_DEG_PER_DAY / (a * Math.sqrt(a)) * dt * Math.PI / 180;
    // Kepler's equation by Newton's method from a starting guess that converges for every e < 1.
    const Mr = ((M % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
    let E = e < 0.8 ? Mr : Math.PI * Math.sign(Mr || 1);
    for (let k = 0; k < 30; k++) {
      const dE = (E - e * Math.sin(E) - Mr) / (1 - e * Math.cos(E));
      E -= dE;
      if (Math.abs(dE) < 1e-12) break;
    }
    const xp = a * (Math.cos(E) - e), yp = a * Math.sqrt(1 - e * e) * Math.sin(E);
    const cw = Math.cos(w), sw = Math.sin(w), cn = Math.cos(node), sn = Math.sin(node), ci = Math.cos(inc), si = Math.sin(inc);
    const xo = cw * xp - sw * yp, yo = sw * xp + cw * yp;
    const x = cn * xo - sn * yo * ci, y = sn * xo + cn * yo * ci, z = yo * si;
    points[i * 4] = Math.round(x * scale);
    points[i * 4 + 1] = Math.round((y * ce - z * se) * scale);
    points[i * 4 + 2] = Math.round((y * se + z * ce) * scale);
    points[i * 4 + 3] = CLS_COMPUTED;
  }
  return { points, cls: sbf.cls };
}

/**
 * Spacecraft markers at `date`: each published state extended in a straight
 * line (FORMATS.md 5: heliocentric ICRS, AU and AU/day, at epoch_tdb_jd).
 * @param {any} envelope @param {Date} date
 * @returns {Marker[]}
 */
export function spacecraftMarkers(envelope, date) {
  const dt = julianDateTT(date) - envelope.epoch_tdb_jd;
  return (envelope.items || []).filter((/** @type {any} */ it) => Array.isArray(it.xyz_au) && Array.isArray(it.vxyz_au_per_day))
    .map((/** @type {any} */ it) => ({
      id: it.id, name: it.name || it.id, kind: 'spacecraft', origin: /** @type {const} */ ('heliocentre'),
      posM: it.xyz_au.map((/** @type {number} */ x, /** @type {number} */ k) => (x + it.vxyz_au_per_day[k] * dt) * AU_M),
      parentId: 'body:sun'
    }));
}
