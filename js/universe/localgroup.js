// Map of the universe: the Local Group and the Local Volume (localvolume.json,
// LVDB: galaxies to about 13 Mpc with distances measured independently of
// redshift). Pure and DOM-free: it turns the JSON layer's envelope into an
// engine-computed point set for the galaxy point layer (an int32 lattice,
// never float world coordinates: layer.js rule 1), the named markers, and
// the sphere the survey web leaves to it (rule H7).
//
// What each galaxy carries to the GPU: its kind in the cls word (early
// types amber, the rest warm, as the web's palette), its absolute magnitude
// M_V (rule H8) and the radius of its glow in parsecs (rule H1): twice
// LVDB's half-light radius, or, for a galaxy LVDB gives no size for, RC3's
// isophotal radius (r25_arcmin: where the disc fades to 25 mag/arcsec^2).
// LVDB's values come first; RC3's (MV_rc3, r25_arcmin, added by the builder
// with their source) fill only what LVDB lacks: Andromeda has neither in
// LVDB. A value neither gives is stored as missing and the shader says so
// (GALAXY_UNMEASURED_ABS_MAG; no size: a point).

import { unitMetres, PC_M, MPC_M } from './units.js';
import { CLS_SOURCE_SHIFT, KIND_RED_GALAXY } from './data.js';

/** @typedef {import('./layers/points.js').PointSet} PointSet */
/** @typedef {import('./markers.js').Marker} Marker */

export const LOCALVOLUME = 'localvolume';
/** The lattice of the computed point set: 1 pc about the solar-system barycentre, int32. */
export const LOCALVOLUME_STEP_M = PC_M;
/** cls source code of the Local Volume Database (FORMATS.md 2), and bit 6: a redshift-independent distance. */
const SOURCE_LVDB = 8, CLS_REDSHIFT_INDEPENDENT = 0x40;
/** Kinds drawn amber like the web's red galaxies: old stellar populations. */
const EARLY_KINDS = new Set(['elliptical', 'dwarf_spheroidal', 'ultra_faint', 'globular_cluster']);
/** The Milky Way is drawn by its own layer; its LVDB row is not a point. */
const MILKY_WAY_IDS = new Set(['curated:milky_way']);
/** Byte encodings of the two attributes (a bin of 255 means "not measured"). */
export const LOCALVOLUME_ATTR_SCALES = Object.freeze({
  abs_mag: Object.freeze({ min: -24, max: 2, max_bin: 254, missing: 255 }),
  log_glow_radius_pc: Object.freeze({ min: 0, max: 5, max_bin: 254, missing: 255 })
});
/** Galaxies at least this luminous (M_V) carry a name on the map. */
export const NAMED_BRIGHTER_THAN_MV = -14;
/** With no M_V in the file, a spiral or a giant elliptical is still named: no such galaxy is faint. */
const NAMED_WITHOUT_MV = new Set(['spiral', 'elliptical']);

/** @param {number | null | undefined} value @param {{min:number, max:number, max_bin:number, missing:number}} s */
function toBin(value, s) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return s.missing;
  return Math.round((Math.max(s.min, Math.min(s.max, value)) - s.min) / (s.max - s.min) * s.max_bin);
}

/**
 * Half-light radius in parsecs from LVDB's angular radius (arcmin) and distance (kpc); null if either is missing.
 * @param {{rhalf_arcmin?: number | null, dist_kpc?: number | null}} item
 */
export function halfLightRadiusPc(item) {
  const a = item.rhalf_arcmin, r = item.dist_kpc;
  if (typeof a !== 'number' || typeof r !== 'number' || !(a > 0) || !(r > 0)) return null;
  return r * 1000 * Math.tan(a / 60 * Math.PI / 180);
}

/**
 * The radius a galaxy's glow is drawn to, in parsecs: twice its half-light
 * radius (LVDB), else its isophotal radius (RC3), else null (a point).
 * @param {{rhalf_arcmin?: number | null, r25_arcmin?: number | null, dist_kpc?: number | null}} item
 */
export function glowRadiusPc(item) {
  const half = halfLightRadiusPc(item);
  if (half) return 2 * half;
  return halfLightRadiusPc({ rhalf_arcmin: item.r25_arcmin, dist_kpc: item.dist_kpc });
}

/** Absolute V magnitude: LVDB's, else RC3's, else null. @param {{MV?: number | null, MV_rc3?: number | null}} item */
export function absoluteMagnitude(item) {
  if (typeof item.MV === 'number') return item.MV;
  return typeof item.MV_rc3 === 'number' ? item.MV_rc3 : null;
}

/**
 * The Local Volume as a point set, markers and the sphere it covers.
 * @param {any} envelope  the JSON layer (FORMATS.md 5; items with xyz_<unit>, MV, rhalf_arcmin, dist_kpc, kind)
 * @param {{apart?: readonly string[]}} [options]
 *        `apart`: ids whose glow goes in a set of its own (`apart`), for a galaxy whose model may
 *        replace its glow (Andromeda, galaxymodel.js); their names stay with the others'.
 * @returns {{set: PointSet, apart: PointSet, markers: Marker[],
 *            hole: {origin: 'SSB'|'heliocentre'|'geocentre', radiusM: number} | null, count: number}}
 */
export function localVolumePoints(envelope, { apart = [] } = {}) {
  const m = unitMetres(envelope.unit);
  const key = `xyz_${envelope.unit}`;
  const origin = /** @type {'SSB'|'heliocentre'|'geocentre'} */ (envelope.origin);
  if (!['SSB', 'heliocentre', 'geocentre'].includes(origin)) throw new Error(`localvolume: unknown origin "${envelope.origin}"`);
  /** @type {any[]} */
  const items = (envelope.items || []).filter((/** @type {any} */ it) => Array.isArray(it[key]) && it[key].length === 3 && !MILKY_WAY_IDS.has(it.id));
  const n = items.length;
  const points = new Int32Array(n * 4);
  const absMag = new Uint8Array(n), logRadius = new Uint8Array(n);
  /** @type {Marker[]} */
  const markers = [];
  items.forEach((it, i) => {
    for (let k = 0; k < 3; k++) {
      const q = Math.round(it[key][k] * m / LOCALVOLUME_STEP_M);
      if (!(Math.abs(q) < 2 ** 31)) throw new Error(`localvolume: ${it.id} lies outside the int32 lattice`);
      points[i * 4 + k] = q;
    }
    points[i * 4 + 3] = (EARLY_KINDS.has(it.kind) ? KIND_RED_GALAXY : 0) | CLS_REDSHIFT_INDEPENDENT | (SOURCE_LVDB << CLS_SOURCE_SHIFT);
    const mv = absoluteMagnitude(it);
    absMag[i] = toBin(mv, LOCALVOLUME_ATTR_SCALES.abs_mag);
    const r = glowRadiusPc(it);
    logRadius[i] = toBin(r ? Math.log10(r) : null, LOCALVOLUME_ATTR_SCALES.log_glow_radius_pc);
    if (mv !== null ? mv <= NAMED_BRIGHTER_THAN_MV : NAMED_WITHOUT_MV.has(it.kind)) {
      markers.push({ id: it.id, name: it.name || it.id, kind: 'localvolume', origin, posM: it[key].map((/** @type {number} */ x) => x * m),
        census: true, ...(mv !== null ? { absMag: mv } : {}) });
    }
  });
  // The sphere the builder states it covers (outer_radius_Mpc). A build
  // that does not state one masks nothing: the web is never cut on a guess.
  const outer = Number(envelope.outer_radius_Mpc);
  /** @param {(i: number) => boolean} keep @returns {PointSet} */
  const subset = (keep) => {
    const idx = items.map((_, i) => i).filter(keep);
    const p = new Int32Array(idx.length * 4);
    idx.forEach((i, k) => p.set(points.subarray(i * 4, i * 4 + 4), k * 4));
    return {
      points: p, simulated: false,
      lattice: { origin, centreM: [0, 0, 0], stepM: LOCALVOLUME_STEP_M },
      attrs: { abs_mag: Uint8Array.from(idx, (i) => absMag[i]), log_glow_radius_pc: Uint8Array.from(idx, (i) => logRadius[i]) },
      attrScales: LOCALVOLUME_ATTR_SCALES
    };
  };
  const isApart = (/** @type {number} */ i) => apart.includes(items[i].id);
  return {
    set: subset((i) => !isApart(i)),
    apart: subset(isApart),
    markers,
    hole: outer > 0 ? { origin, radiusM: outer * MPC_M } : null,
    count: n
  };
}
