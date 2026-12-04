// Project Planetarium — UPC1 ("Universe Point Chunk"), the one binary format
// for every point layer of the Map of the universe: measured galaxies and
// quasars, the simulated fill, nearby stars, the Milky Way model. Written by
// tools/universe/upc.py, which this file must stay in lockstep with; the
// normative description is docs/universe/FORMATS.md section 2.
//
//   bytes 0–3    magic "UPC1"
//   bytes 4–7    uint32 H — header length, a multiple of 4
//   then         H bytes of UTF-8 JSON, padded at the end with spaces
//   then         header.posBytes of varints: 3 per point (dx, dy, dz),
//                zigzagged deltas against the previous point in Morton order
//                (the first point's are against 0, 0, 0)
//   then         0–3 zero bytes, to a multiple of 4
//   then         one block per header.attrs entry, each followed by 0–3 zero
//                bytes: attrs[0] is `cls`, pairs of varints (run length,
//                16-bit value); every later block is one raw byte per point
//
// A point is a SIGNED int16 lattice triple v, so it maps straight onto a
// WebGL SHORT attribute. Its position, in header.unit and measured from
// header.origin, is header.lattice.center + v × header.lattice.step.
//
// parseUPC(buffer) → { header, count, points, attrs }
//   · header — the parsed JSON header (lattice.center, lattice.step, unit,
//     origin, simulated, attr_scales, ... and any extra fields, untouched)
//   · points — Int16Array(4N): x, y, z, cls per point, INTERLEAVED. This is
//     the GPU layout the 3-D mode has used since v118: one buffer, 8-byte
//     stride, a single 4 × SHORT attribute, every fetch 4-byte aligned. The
//     varints are decoded straight into it; no 3N intermediate exists.
//   · attrs — { name: Uint8Array(N) } for every block after cls (stars carry
//     abs_g and bp_rp, the Milky Way model carries comp). Copies, so the
//     file's own buffer can be released or transferred.
//
// The 16-bit cls word (fits a SHORT with room to spare: bits 12–15 are zero):
//   bits 0–2   kind                  CLS_KINDS
//   bits 3–4   environment           CLS_ENVIRONMENTS; valid only if bit 7 set
//   bit  5     group-compressed      radial position moved to its group's distance
//   bit  6     distance is redshift-independent
//   bit  7     environment classified
//   bits 8–11  source (survey)       CLS_SOURCES; 15 = SIMULATED
//
// THE AGREEMENT RULE. A simulated point must never pass for a measured one.
// So three things have to agree or the file is refused: the header's
// `simulated` flag, the source of EVERY point (all 15, or none), and the
// file's entry in meta.json. parseUPC enforces the first two;
// checkAgainstManifest adds the third.
//
// Everything malformed throws — the caller treats that as a missing file.
// Kept DOM-free so the unit suite can exercise it in plain Node, and so the
// decode can run in a Worker off the main thread.

export const UPC_MAGIC = 'UPC1';
export const UPC_UNITS = Object.freeze(['km', 'AU', 'pc', 'Mpc']);
export const UPC_ORIGINS = Object.freeze(['geocentre', 'heliocentre', 'SSB']);

// Indexed by the field's value; null marks a value no file may contain.
export const CLS_KINDS = Object.freeze(['galaxy', 'red_galaxy', 'blue_galaxy', 'quasar', 'star',
  'star_cluster', 'model_particle', null]);
export const CLS_ENVIRONMENTS = Object.freeze(['void', 'wall', 'filament', 'node']);
export const CLS_SOURCES = Object.freeze(['desi_dr1', 'sdss_dr17', '6dfgs', '2mrs', 'milliquas',
  '2dfgrs', 'gaia_dr3', 'hipparcos', 'lvdb', 'model', 'phat', null, null, null, null, 'simulated']);
export const CLS_SOURCE_SIMULATED = 15;

/** @param {number} c */
export const clsKind = (c) => c & 7;
/** Environment 0..3. Only meaningful where clsEnvClassified(c) is true. @param {number} c */
export const clsEnv = (c) => (c >> 3) & 3;
/** @param {number} c */
export const clsGroupCompressed = (c) => ((c >> 5) & 1) === 1;
/** @param {number} c */
export const clsDistanceIndependent = (c) => ((c >> 6) & 1) === 1;
/** @param {number} c */
export const clsEnvClassified = (c) => ((c >> 7) & 1) === 1;
/** @param {number} c */
export const clsSource = (c) => (c >> 8) & 15;
/** @param {number} c */
export const clsIsSimulated = (c) => ((c >> 8) & 15) === CLS_SOURCE_SIMULATED;

/**
 * A checked UPC1 header (docs/universe/FORMATS.md). Its top level may carry
 * further fields; everything nested is closed.
 * @typedef {Object} UpcHeader
 * @property {string} layer
 * @property {number} tier
 * @property {[number, number] | null} fraction
 * @property {number} count
 * @property {string} unit
 * @property {'ICRS'} frame
 * @property {string} origin
 * @property {{ center: [number, number, number], step: number }} lattice
 * @property {'morton'} order
 * @property {number} posBytes
 * @property {{ name: string, enc: 'rle-u16' | 'u8', bytes: number }[]} attrs
 * @property {boolean} simulated
 * @property {string} source
 * @property {string} license
 * @property {string[]} credit_ids
 * @property {string} build
 * @property {boolean} [schematic]
 * @property {Record<string, AttrScale>} [attr_scales]
 */
/**
 * How the bytes of one u8 attribute map to physical values.
 * @typedef {{ min: number, max: number, max_bin: number, missing?: number }} AttrScale
 */
/**
 * A decoded UPC1 file.
 * @typedef {Object} UpcFile
 * @property {UpcHeader} header
 * @property {number} count
 * @property {Int16Array} points  x, y, z, cls per point
 * @property {Record<string, Uint8Array>} attrs  the u8 blocks by name
 */

/**
 * Build a cls word from its fields (tests and tools; the pipeline writes the
 * real ones). env: 0..3, or null/undefined for "not classified".
 * @param {{ kind?: number, env?: number | null, groupCompressed?: boolean,
 *   distanceIndependent?: boolean, source?: number }} [fields]
 * @returns {number}
 */
export function makeCls({ kind = 0, env = null, groupCompressed = false, distanceIndependent = false, source = 0 } = {}) {
  const c = (kind & 7) | (env === null ? 0 : ((env & 3) << 3) | 0x80) |
    (groupCompressed ? 0x20 : 0) | (distanceIndependent ? 0x40 : 0) | ((source & 15) << 8);
  return checkCls(c);
}

/**
 * Throw unless `c` is a well-formed cls word; returns it.
 * @param {number} c @returns {number}
 */
export function checkCls(c) {
  if (!Number.isInteger(c) || c < 0 || c > 0xffff) throw new Error(`cls ${c} is not a 16-bit value`);
  if (c >> 12) throw new Error(`cls 0x${c.toString(16)}: reserved bits 12-15 are set`);
  if (CLS_KINDS[c & 7] === null) throw new Error(`cls 0x${c.toString(16)}: kind ${c & 7} is unassigned`);
  if (CLS_SOURCES[(c >> 8) & 15] === null) throw new Error(`cls 0x${c.toString(16)}: source ${(c >> 8) & 15} is unassigned`);
  if (!(c & 0x80) && (c & 0x18)) throw new Error(`cls 0x${c.toString(16)}: environment bits set without the classified bit`);
  return c;
}

/**
 * Physical value of one byte of a scaled attribute block:
 * min + bin / max_bin × (max − min), or NaN for the missing marker.
 * `scale` is header.attr_scales[name].
 * @param {AttrScale} scale @param {number} bin @returns {number}
 */
export function attrValue(scale, bin) {
  if (scale.missing !== undefined && bin === scale.missing) return NaN;
  return scale.min + (bin / scale.max_bin) * (scale.max - scale.min);
}

// ------------------------------------------------------------- framing ---

/** @param {unknown} x @returns {x is number} */
const isInt = (x) => Number.isInteger(x);
/** @param {unknown} x @returns {x is number} */
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
/** @param {unknown} x */
const isStr = (x) => typeof x === 'string' && x.trim() !== '';
/** @param {unknown} x @returns {x is Record<string, any>} */
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const ID = /^[a-z0-9][a-z0-9_]*$/;
const BUILD = /^u-[0-9]{8}-[0-9a-f]{7}$/;

/**
 * Throw unless `obj` is an object with exactly `keys` (plus any of
 * `optional`). Objects nested inside a header are closed; only the header's
 * top level may carry extra fields.
 * @param {unknown} obj @param {string[]} keys @param {string} what @param {string[]} [optional]
 */
export function exactKeys(obj, keys, what, optional = []) {
  if (!isObj(obj)) throw new Error(`header: ${what} must be an object`);
  for (const k of keys) if (!(k in obj)) throw new Error(`header: ${what} is missing ${k}`);
  for (const k of Object.keys(obj)) {
    if (!keys.includes(k) && !optional.includes(k)) throw new Error(`header: ${what} has unknown field ${k}`);
  }
}

/**
 * The framing UPC1 and SBF1 share: magic, uint32 header length, JSON header
 * padded with spaces. Returns { header, body } where body is the offset of
 * the first byte after the header (always a multiple of 4). The header is
 * untrusted JSON: the format's own check gives it its type.
 * @param {unknown} buffer @param {string} magic
 * @returns {{ header: Record<string, any>, body: number }}
 */
export function readHeader(buffer, magic) {
  if (!(buffer instanceof ArrayBuffer)) throw new Error('expected an ArrayBuffer');
  if (buffer.byteLength < 8) throw new Error('truncated header');
  const dv = new DataView(buffer);
  const got = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (got !== magic) throw new Error(`bad magic "${got}"`);
  const hlen = dv.getUint32(4, true);
  if (hlen === 0 || hlen % 4 !== 0) throw new Error(`header length ${hlen} is not a positive multiple of 4`);
  if (8 + hlen > buffer.byteLength) throw new Error('truncated header');
  const bytes = new Uint8Array(buffer, 8, hlen);
  let end = hlen;
  while (end > 0 && bytes[end - 1] === 0x20) end--;
  if (end < 2 || bytes[0] !== 0x7b || bytes[end - 1] !== 0x7d) throw new Error('header is not a JSON object padded with spaces');
  let header;
  try {
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end)));
  } catch (err) {
    throw new Error(`header is not UTF-8 JSON: ${/** @type {Error} */ (err).message}`);
  }
  if (!isObj(header)) throw new Error('header is not a JSON object');
  return { header, body: 8 + hlen };
}

/**
 * The provenance fields every file of a build carries.
 * @param {Record<string, any>} h  an untrusted header
 */
export function checkProvenance(h) {
  if (typeof h.simulated !== 'boolean') throw new Error('header: simulated must be true or false');
  if (!isStr(h.source)) throw new Error('header: source missing');
  if (!isStr(h.license)) throw new Error('header: license missing');
  if (!Array.isArray(h.credit_ids) || h.credit_ids.length === 0 ||
      !h.credit_ids.every((/** @type {unknown} */ c) => typeof c === 'string' && ID.test(c)) ||
      new Set(h.credit_ids).size !== h.credit_ids.length) {
    throw new Error('header: credit_ids must be a non-empty list of distinct ids');
  }
  if (typeof h.build !== 'string' || !BUILD.test(h.build)) throw new Error('header: bad build id');
}

/**
 * @param {Record<string, any>} h  an untrusted header
 * @returns {asserts h is UpcHeader}
 */
function checkHeader(h) {
  if (typeof h.layer !== 'string' || !ID.test(h.layer)) throw new Error('header: bad layer');
  if (!isInt(h.tier) || h.tier < 0) throw new Error('header: bad tier');
  const f = h.fraction;
  if (f !== null && !(Array.isArray(f) && f.length === 2 && isNum(f[0]) && isNum(f[1]) && f[0] >= 0 && f[0] < f[1] && f[1] <= 1)) {
    throw new Error('header: fraction must be null or [lo, hi] with 0 <= lo < hi <= 1');
  }
  if (!isInt(h.count) || h.count < 1 || h.count > 0x7fffffff) throw new Error('header: bad count');
  if (!UPC_UNITS.includes(h.unit)) throw new Error(`header: unknown unit "${h.unit}"`);
  if (h.frame !== 'ICRS') throw new Error(`header: frame must be "ICRS", got "${h.frame}"`);
  if (!UPC_ORIGINS.includes(h.origin)) throw new Error(`header: unknown origin "${h.origin}"`);
  const lat = h.lattice;
  exactKeys(lat, ['center', 'step'], 'lattice');
  if (!Array.isArray(lat.center) || lat.center.length !== 3 || !lat.center.every(isNum)) throw new Error('header: bad lattice centre');
  if (!isNum(lat.step) || lat.step <= 0) throw new Error('header: bad lattice step');
  if (h.order !== 'morton') throw new Error(`header: order must be "morton", got "${h.order}"`);
  // Three varints per point, each 1–3 bytes.
  if (!isInt(h.posBytes) || h.posBytes < 3 * h.count || h.posBytes > 9 * h.count) throw new Error('header: posBytes impossible for count');
  if (!Array.isArray(h.attrs) || h.attrs.length === 0) throw new Error('header: attrs missing');
  const names = new Set();
  h.attrs.forEach((/** @type {any} */ a, /** @type {number} */ i) => {
    exactKeys(a, ['name', 'enc', 'bytes'], `attrs[${i}]`);
    if (typeof a.name !== 'string' || !ID.test(a.name) || !isInt(a.bytes) || a.bytes < 1) throw new Error(`header: bad attrs[${i}]`);
    if (names.has(a.name)) throw new Error(`header: attribute "${a.name}" repeats`);
    names.add(a.name);
    if (i === 0) {
      if (a.name !== 'cls' || a.enc !== 'rle-u16') throw new Error('header: attrs[0] must be the cls word (rle-u16)');
    } else if (a.enc !== 'u8') {
      throw new Error(`header: attribute "${a.name}" has encoding "${a.enc}", expected "u8"`);
    } else if (a.bytes !== h.count) {
      throw new Error(`header: attribute "${a.name}" is ${a.bytes} bytes for ${h.count} points`);
    }
  });
  checkProvenance(h);
  if (h.schematic !== undefined && typeof h.schematic !== 'boolean') throw new Error('header: schematic must be true or false');
  if (h.attr_scales !== undefined) {
    if (!isObj(h.attr_scales)) throw new Error('header: attr_scales must be an object');
    for (const [name, s] of Object.entries(h.attr_scales)) {
      if (name === 'cls' || !names.has(name)) throw new Error(`header: attr_scales names "${name}", which is not a u8 attribute of this file`);
      exactKeys(s, ['min', 'max', 'max_bin'], `attr_scales.${name}`, ['missing']);
      if (!isNum(s.min) || !isNum(s.max) || !(s.min < s.max) || !isInt(s.max_bin) || s.max_bin < 1 || s.max_bin > 255 ||
          (s.missing !== undefined && !(isInt(s.missing) && s.missing > s.max_bin && s.missing <= 255))) {
        throw new Error(`header: bad attr_scales entry for "${name}"`);
      }
    }
  }
}

// -------------------------------------------------------------- decoder ---

/**
 * Parse a UPC1 ArrayBuffer.
 * @param {ArrayBuffer} buffer
 * @returns {UpcFile}
 * Throws on anything malformed, including a file whose `simulated` flag and
 * per-point sources disagree.
 */
export function parseUPC(buffer) {
  const { header, body } = readHeader(buffer, UPC_MAGIC);
  checkHeader(header);
  const count = header.count;
  const posBytes = header.posBytes;

  // Lay the blocks out first: the total must be exactly the file.
  /** @param {number} n */
  const pad4 = (n) => (n + 3) & ~3;
  const posStart = body;
  let p = pad4(posStart + posBytes);
  const blocks = header.attrs.map((a) => {
    const start = p;
    p = pad4(start + a.bytes);
    return start;
  });
  if (p !== buffer.byteLength) {
    throw new Error(`length mismatch: ${buffer.byteLength} bytes, the header describes ${p}`);
  }
  const all = new Uint8Array(buffer);
  /** @param {number} from @param {number} to @param {string} what */
  const needZero = (from, to, what) => {
    for (let i = from; i < to; i++) if (all[i] !== 0) throw new Error(`padding after ${what} is not zero`);
  };
  needZero(posStart + posBytes, blocks[0], 'the position block');
  header.attrs.forEach((a, i) => needZero(blocks[i] + a.bytes, i + 1 < blocks.length ? blocks[i + 1] : p, `attribute "${a.name}"`));

  // ---- positions: three zigzag varints per point, straight into x, y, z ----
  const bytes = new Uint8Array(buffer, posStart, posBytes);
  const points = new Int16Array(count * 4);
  let q = 0, x = 0, y = 0, z = 0;
  let px = 0, py = 0, pz = 0;         // previous point, offset to unsigned, for the order check
  for (let i = 0; i < count; i++) {
    // Inlined and unrolled (a delta between int16 values is at most 17 bits
    // zigzagged, so at most 3 bytes): at three varints per point a helper
    // call or a general loop per value is the whole decode budget. Reading
    // past the block yields undefined (→ 0), caught by the q check below.
    for (let a = 0; a < 3; a++) {
      let u = bytes[q++];
      if (u & 0x80) {
        const b1 = bytes[q++];
        u = (u & 0x7f) | ((b1 & 0x7f) << 7);
        if (b1 & 0x80) {
          const b2 = bytes[q++];
          if (b2 & 0x80) throw new Error('varint longer than 3 bytes');
          if (b2 === 0) throw new Error('varint not in its shortest form');
          u |= b2 << 14;
        } else if (b1 === 0) {
          throw new Error('varint not in its shortest form');
        }
      }
      if (q > posBytes) throw new Error('varint block overran');
      const d = (u >>> 1) ^ -(u & 1);   // un-zigzag
      if (a === 0) x += d; else if (a === 1) y += d; else z += d;
    }
    if (((x + 32768) | (y + 32768) | (z + 32768)) & ~0xffff) {
      throw new Error(`point ${i} leaves the int16 lattice range`);
    }
    // Morton order: the axis whose two values differ in the highest bit
    // decides; when two axes tie on that bit, z outranks y outranks x.
    const ux = x + 32768, uy = y + 32768, uz = z + 32768;
    if (i > 0) {
      let m = pz ^ uz, less = pz <= uz;
      const dy = py ^ uy, dx = px ^ ux;
      if (m < dy && m < (m ^ dy)) { m = dy; less = py <= uy; }
      if (m < dx && m < (m ^ dx)) { less = px <= ux; }
      if (!less) throw new Error(`point ${i} is out of Morton order`);
    }
    px = ux; py = uy; pz = uz;
    const o = i * 4;
    points[o] = x; points[o + 1] = y; points[o + 2] = z;
  }
  if (q !== posBytes) throw new Error(`varint block had ${posBytes - q} trailing bytes`);

  // ---- cls: (run length, value) pairs into every 4th slot -----------------
  const clsBytes = new Uint8Array(buffer, blocks[0], header.attrs[0].bytes);
  const clsEnd = clsBytes.length;
  const varint = () => {
    let shift = 0, u = 0, b = 0;
    do {
      if (q >= clsEnd) throw new Error('cls block overran');
      b = clsBytes[q++];
      u += (b & 0x7f) * 2 ** shift;      // a run length may pass 2^31
      shift += 7;
      if (shift > 35) throw new Error('cls varint too long');
    } while (b & 0x80);
    if (b === 0 && shift > 7) throw new Error('cls varint not in its shortest form');
    return u;
  };
  q = 0;
  let i = 0, simulated = 0, last = -1;
  while (q < clsEnd) {
    const run = varint();
    const value = checkCls(varint());
    if (run < 1 || run > count - i) throw new Error('cls runs do not cover exactly count points');
    if (value === last) throw new Error('two consecutive cls runs hold the same value');
    last = value;
    if (clsIsSimulated(value)) simulated += run;
    for (const end = i + run; i < end; i++) points[i * 4 + 3] = value;
  }
  if (i !== count) throw new Error('cls runs do not cover exactly count points');

  // ---- the agreement rule --------------------------------------------------
  if (header.simulated && simulated !== count) {
    throw new Error(`simulated flag disagreement: header says simulated, ${count - simulated} of ${count} points do not carry source 15`);
  }
  if (!header.simulated && simulated !== 0) {
    throw new Error(`simulated flag disagreement: header says measured, ${simulated} point(s) carry source 15`);
  }

  // ---- further blocks: one byte per point, returned by name ---------------
  /** @type {Record<string, Uint8Array>} */
  const attrs = {};
  for (let k = 1; k < header.attrs.length; k++) {
    const name = header.attrs[k].name;
    const values = all.slice(blocks[k], blocks[k] + count);
    const scale = header.attr_scales?.[name];
    if (scale) {
      for (let j = 0; j < count; j++) {
        if (values[j] > scale.max_bin && values[j] !== scale.missing) {
          throw new Error(`attribute "${name}": byte ${values[j]} is above max_bin and is not the missing marker`);
        }
      }
    }
    attrs[name] = values;
  }

  return { header, count, points, attrs };
}

/**
 * The third leg of the agreement rule: the file must be the one meta.json
 * lists. `entry` is the file's object in meta.files. Throws on any
 * difference in layer, tier, fraction, count, unit, origin or — above all —
 * the simulated flag.
 * @param {UpcHeader} header @param {unknown} entry
 */
export function checkAgainstManifest(header, entry) {
  if (!isObj(entry) || entry.format !== 'upc1') throw new Error('manifest entry is not a UPC1 file');
  if (header.simulated !== entry.simulated) {
    throw new Error(`simulated flag disagreement: file says ${header.simulated}, meta.json says ${entry.simulated}`);
  }
  for (const key of /** @type {const} */ (['layer', 'tier', 'count', 'unit', 'origin'])) {
    if (header[key] !== entry[key]) throw new Error(`manifest disagreement on ${key}: file ${header[key]}, meta.json ${entry[key]}`);
  }
  const a = header.fraction, b = entry.fraction;
  if ((a === null) !== (b === null) || (a !== null && (a[0] !== b[0] || a[1] !== b[1]))) {
    throw new Error('manifest disagreement on fraction');
  }
}
