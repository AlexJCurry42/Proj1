// Project Planetarium — SBF1, the small-body file of the Map of the universe
// (asteroids, trans-Neptunian objects and a few named showcase bodies).
// Written by tools/universe/sbf.py, which this file must stay in lockstep
// with; the normative description is docs/universe/FORMATS.md section 3.
//
// The file holds ORBITS, not positions: osculating heliocentric elements,
// referred to the mean ecliptic and equinox of J2000, valid at
// header.epoch_tdb_jd. The engine solves Kepler's equation for the app's
// clock; this module only unpacks.
//
//   bytes 0–3    magic "SBF1"
//   bytes 4–7    uint32 H — header length, a multiple of 4
//   then         H bytes of UTF-8 JSON, padded at the end with spaces
//   then         16 bytes per body, little-endian:
//                  0  float32  a      semi-major axis, AU
//                  4  uint16   e      × SBF_E_SCALE          → eccentricity (always < 1)
//                  6  uint16   inc    × SBF_INC_SCALE        → inclination, radians
//                  8  uint16   node   × SBF_ANGLE_SCALE      → longitude of ascending node, radians
//                 10  uint16   peri   × SBF_ANGLE_SCALE      → argument of perihelion, radians
//                 12  uint16   M      × SBF_ANGLE_SCALE      → mean anomaly at epoch, radians
//                 14  uint8    H      × 0.1 − 2              → absolute magnitude; 255 = unknown
//                 15  uint8    class  index into SBF_CLASSES
//
// Bodies are ordered by class, then by H (brightest first), so one class is
// one contiguous run: header.classes gives the counts in order.
//
// parseSBF(buffer) → { header, count, a, e, inc, node, peri, M, H, cls }
// keeps the stored integers in typed-array columns (nothing is lost and a
// Kepler loop can scale them itself); sbfBody(sbf, i) gives one body in
// physical units.
//
// Kept DOM-free so the unit suite can exercise it in plain Node, and so it
// can run in a Worker.

import { readHeader, checkProvenance, exactKeys } from './upc.js';

export const SBF_MAGIC = 'SBF1';
export const SBF_RECORD_BYTES = 16;
export const SBF_CLASSES = Object.freeze(['main_belt', 'neo', 'jupiter_trojan', 'hilda', 'centaur',
  'classical_kbo', 'resonant_tno', 'scattered_detached', 'showcase']);

export const SBF_E_SCALE = 1 / 65536;                 // eccentricity per count
export const SBF_INC_SCALE = Math.PI / 65535;         // radians per count: 0..π inclusive
export const SBF_ANGLE_SCALE = (2 * Math.PI) / 65536; // radians per count: the uint16 wraps exactly
export const SBF_H_SCALE = 0.1;
export const SBF_H_OFFSET = -2;
export const SBF_H_UNKNOWN = 255;

/** @param {unknown} x @returns {x is number} */
const isInt = (x) => Number.isInteger(x);

/**
 * A checked SBF1 header (docs/universe/FORMATS.md).
 * @typedef {Object} SbfHeader
 * @property {'smallbodies'} layer
 * @property {number} count
 * @property {number} epoch_tdb_jd
 * @property {'AU'} unit
 * @property {'ecliptic-J2000'} frame
 * @property {'heliocentre'} origin
 * @property {{ id: number, key: string, count: number }[]} classes
 * @property {{ index: number, name: string }[]} named
 * @property {false} simulated
 * @property {string} source
 * @property {string} license
 * @property {string[]} credit_ids
 * @property {string} build
 */
/**
 * A decoded SBF1 file. The integer columns are the stored counts: multiply
 * by the SBF_* scales.
 * @typedef {Object} SbfFile
 * @property {SbfHeader} header
 * @property {number} count
 * @property {Float32Array} a
 * @property {Uint16Array} e
 * @property {Uint16Array} inc
 * @property {Uint16Array} node
 * @property {Uint16Array} peri
 * @property {Uint16Array} M
 * @property {Uint8Array} H
 * @property {Uint8Array} cls
 */

/**
 * @param {Record<string, any>} h  an untrusted header
 * @returns {asserts h is SbfHeader}
 */
function checkHeader(h) {
  if (h.layer !== 'smallbodies') throw new Error(`header: layer must be "smallbodies", got "${h.layer}"`);
  if (!isInt(h.count) || h.count < 1 || h.count > 0x7fffffff) throw new Error('header: bad count');
  if (typeof h.epoch_tdb_jd !== 'number' || !(h.epoch_tdb_jd >= 2400000.5 && h.epoch_tdb_jd <= 2500000.5)) throw new Error('header: bad epoch_tdb_jd');
  if (h.unit !== 'AU' || h.frame !== 'ecliptic-J2000' || h.origin !== 'heliocentre') {
    throw new Error('header: unit, frame and origin must be "AU", "ecliptic-J2000", "heliocentre"');
  }
  if (!Array.isArray(h.classes) || h.classes.length !== SBF_CLASSES.length) throw new Error('header: classes must list every class');
  let total = 0;
  h.classes.forEach((/** @type {any} */ c, /** @type {number} */ i) => {
    exactKeys(c, ['id', 'key', 'count'], `classes[${i}]`);
    if (c.id !== i || c.key !== SBF_CLASSES[i] || !isInt(c.count) || c.count < 0) {
      throw new Error(`header: bad classes[${i}]`);
    }
    total += c.count;
  });
  if (total !== h.count) throw new Error('header: class counts do not add up to count');
  if (!Array.isArray(h.named)) throw new Error('header: named must be a list');
  let last = -1;
  h.named.forEach((/** @type {any} */ n, /** @type {number} */ i) => {
    exactKeys(n, ['index', 'name'], `named[${i}]`);
    if (!isInt(n.index) || n.index <= last || n.index >= h.count ||
        typeof n.name !== 'string' || n.name.trim() === '') {
      throw new Error(`header: bad named[${i}]`);
    }
    last = n.index;
  });
  checkProvenance(h);
  if (h.simulated) throw new Error('header: a small-body file is never simulated');
}

/**
 * Parse an SBF1 ArrayBuffer. Throws on anything malformed.
 * @param {ArrayBuffer} buffer
 * @returns {SbfFile}
 */
export function parseSBF(buffer) {
  const { header, body } = readHeader(buffer, SBF_MAGIC);
  checkHeader(header);
  const count = header.count;
  if (buffer.byteLength !== body + count * SBF_RECORD_BYTES) {
    throw new Error(`length mismatch: ${buffer.byteLength} bytes for ${count} bodies`);
  }
  const dv = new DataView(buffer, body);
  const a = new Float32Array(count);
  const e = new Uint16Array(count), inc = new Uint16Array(count), node = new Uint16Array(count);
  const peri = new Uint16Array(count), M = new Uint16Array(count);
  const H = new Uint8Array(count), cls = new Uint8Array(count);
  const perClass = new Array(SBF_CLASSES.length).fill(0);
  let prev = -1;
  for (let i = 0; i < count; i++) {
    const o = i * SBF_RECORD_BYTES;
    a[i] = dv.getFloat32(o, true);
    e[i] = dv.getUint16(o + 4, true);
    inc[i] = dv.getUint16(o + 6, true);
    node[i] = dv.getUint16(o + 8, true);
    peri[i] = dv.getUint16(o + 10, true);
    M[i] = dv.getUint16(o + 12, true);
    H[i] = dv.getUint8(o + 14);
    cls[i] = dv.getUint8(o + 15);
    if (!(a[i] > 0) || !Number.isFinite(a[i])) throw new Error(`body ${i}: semi-major axis is not positive and finite`);
    if (cls[i] >= SBF_CLASSES.length) throw new Error(`body ${i}: unassigned class ${cls[i]}`);
    const key = cls[i] * 256 + H[i];
    if (key < prev) throw new Error(`body ${i} is out of order (class, then H)`);
    prev = key;
    perClass[cls[i]]++;
  }
  header.classes.forEach((c, i) => {
    if (c.count !== perClass[i]) throw new Error(`header counts ${c.count} bodies of class ${c.key}, the records hold ${perClass[i]}`);
  });
  return { header, count, a, e, inc, node, peri, M, H, cls };
}

/**
 * Body i in physical units: a in AU, angles in radians, H in magnitudes
 * (NaN when unknown), cls as the class key, name if the header names it.
 * @param {SbfFile} sbf @param {number} i
 */
export function sbfBody(sbf, i) {
  if (!isInt(i) || i < 0 || i >= sbf.count) throw new Error(`no body ${i}`);
  const named = sbf.header.named.find((n) => n.index === i);
  return {
    a: sbf.a[i],
    e: sbf.e[i] * SBF_E_SCALE,
    inc: sbf.inc[i] * SBF_INC_SCALE,
    node: sbf.node[i] * SBF_ANGLE_SCALE,
    peri: sbf.peri[i] * SBF_ANGLE_SCALE,
    M: sbf.M[i] * SBF_ANGLE_SCALE,
    H: sbf.H[i] === SBF_H_UNKNOWN ? NaN : sbf.H[i] * SBF_H_SCALE + SBF_H_OFFSET,
    cls: SBF_CLASSES[sbf.cls[i]],
    name: named ? named.name : null
  };
}
