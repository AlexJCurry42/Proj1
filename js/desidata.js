// Project Planetarium — the DESI cosmic-web binary format (data/desi_web.bin,
// written by tools/fetch_desi_web.py). Every point is a REAL spectroscopically
// measured galaxy or quasar, placed in comoving space (flat Planck-2018 ΛCDM
// turns each redshift into a distance in the pipeline — the browser only
// unpacks). Two versions are understood:
//
// DSW2 (current) — built for MILLIONS of points. Three things make that fit:
//   · Quantization to a 14-bit lattice per axis (~0.85 Mpc cells over the
//     survey volume). That sounds lossy and is not: peculiar velocities smear
//     a galaxy's redshift-derived distance by several Mpc, so finer steps
//     would only be storing noise more precisely.
//   · Morton (Z-order) sorting, so consecutive points are spatial neighbours.
//   · Delta + zigzag varint between them, which then costs ~1 byte per axis.
//   Measured on the real catalog: 8.00 B/pt (DSW1) → 3.65 B/pt, and the rate
//   IMPROVES with density because neighbours get closer.
//
//   bytes  0–3   magic "DSW2"
//   bytes  4–7   uint32 count N
//   bytes  8–19  float32 originX, originY, originZ — lattice corner, Mpc
//   bytes 20–23  float32 step — Mpc per lattice unit
//   bytes 24–27  uint32 posBytes — length of the varint block
//   then         posBytes of varints: 3 per point (dx, dy, dz), zigzagged
//                deltas against the previous point in Morton order
//   then         ceil(N/8) bytes: bit i set = point i is a quasar
//
// DSW1 (legacy; the deployed file is DSW2, this reader is kept so an old
// cached copy still opens) — 8 bytes per point: int16 x, y, z in units of
// `scale`, uint8 type, uint8 reserved.
//
// Two output shapes, both deliberately quantized rather than float:
//  · parseDesiWeb       → { count, origin, step, q: Int16Array(3N), type: Uint8Array(N) }
//  · parseDesiWebPacked → { count, origin, step, v: Int16Array(4N) } — x, y, z,
//    type per point, INTERLEAVED. This is what the GPU gets: one buffer with
//    an 8-byte stride and a single 4 x SHORT attribute at offset 0, so every
//    vertex fetch is 4-byte aligned. (The earlier 6-byte position stride plus
//    a separate 1-byte type stream are formats Safari's Metal backend may have
//    to convert into hidden aligned copies.) The vertex shader rebuilds world
//    position as origin + v.xyz * step, so the map never becomes a float
//    array: 8 bytes per point on the GPU instead of 16.
//
// Kept DOM-free so the unit suite can exercise it in plain Node, and so the
// decode can run in a Worker (js/desiworker.js) off the main thread.

export const DESI_MAGIC = 'DSW1';        // legacy
export const DESI_MAGIC_V2 = 'DSW2';
export const DESI_RECORD_BYTES = 8;      // legacy
export const DESI_HEADER_BYTES = 12;     // legacy
export const DESI_V2_HEADER_BYTES = 28;

function magicOf(dv) {
  return String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
}

/**
 * Parse a desi_web.bin ArrayBuffer (either version).
 * @returns {{count:number, origin:Float64Array, step:number,
 *            q:Int16Array, type:Uint8Array, version:number}}
 * Throws on anything malformed — the caller treats that as a missing file.
 */
export function parseDesiWeb(buffer) {
  const dv = new DataView(buffer);
  if (buffer.byteLength < 12) throw new Error('truncated header');
  const magic = magicOf(dv);
  if (magic === DESI_MAGIC_V2) return parseV2(buffer, dv);
  if (magic === DESI_MAGIC) return parseV1(buffer, dv);
  throw new Error(`bad magic "${magic}"`);
}

/**
 * Interleave separate position and type arrays into the GPU layout:
 * Int16Array(4N) of x, y, z, type. Pure; used for the legacy format and as
 * the reference the unit suite checks the direct packed decoder against.
 */
export function interleavePoints(q, type) {
  const n = type.length;
  if (q.length !== n * 3) throw new Error(`interleave: ${q.length} coords for ${n} types`);
  const v = new Int16Array(n * 4);
  for (let i = 0, j = 0, k = 0; i < n; i++, j += 3, k += 4) {
    v[k] = q[j]; v[k + 1] = q[j + 1]; v[k + 2] = q[j + 2]; v[k + 3] = type[i];
  }
  return v;
}

/**
 * Parse straight into the interleaved GPU layout (see the header). For DSW2
 * the varints are decoded directly into the 4-wide array: no 3N intermediate
 * the size of the map is ever allocated.
 * @returns {{count:number, origin:Float64Array, step:number, v:Int16Array, version:number}}
 */
export function parseDesiWebPacked(buffer) {
  const dv = new DataView(buffer);
  if (buffer.byteLength < 12) throw new Error('truncated header');
  const magic = magicOf(dv);
  if (magic === DESI_MAGIC_V2) {
    const d = parseV2(buffer, dv, true);
    return { count: d.count, origin: d.origin, step: d.step, v: d.q, version: 2 };
  }
  if (magic === DESI_MAGIC) {
    const d = parseV1(buffer, dv);
    return { count: d.count, origin: d.origin, step: d.step, v: interleavePoints(d.q, d.type), version: 1 };
  }
  throw new Error(`bad magic "${magic}"`);
}

function parseV1(buffer, dv) {
  const count = dv.getUint32(4, true);
  const scaleMpc = dv.getFloat32(8, true);
  if (!Number.isFinite(scaleMpc) || scaleMpc <= 0) throw new Error('bad scale');
  if (buffer.byteLength !== DESI_HEADER_BYTES + count * DESI_RECORD_BYTES) {
    throw new Error(`length mismatch: ${buffer.byteLength} bytes for ${count} points`);
  }
  const q = new Int16Array(count * 3);
  const type = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const o = DESI_HEADER_BYTES + i * DESI_RECORD_BYTES;
    q[i * 3] = dv.getInt16(o, true);
    q[i * 3 + 1] = dv.getInt16(o + 2, true);
    q[i * 3 + 2] = dv.getInt16(o + 4, true);
    type[i] = dv.getUint8(o + 6);
  }
  return { count, origin: Float64Array.from([0, 0, 0]), step: scaleMpc, q, type, version: 1 };
}

// packed=false: q is Int16Array(3N) plus a separate type array.
// packed=true:  q is Int16Array(4N) with the type in every 4th slot.
function parseV2(buffer, dv, packed = false) {
  const count = dv.getUint32(4, true);
  const origin = Float64Array.from([dv.getFloat32(8, true), dv.getFloat32(12, true), dv.getFloat32(16, true)]);
  const step = dv.getFloat32(20, true);
  const posBytes = dv.getUint32(24, true);
  if (!Number.isFinite(step) || step <= 0) throw new Error('bad step');
  if (!origin.every(Number.isFinite)) throw new Error('bad origin');
  const bitsetBytes = Math.ceil(count / 8);
  if (buffer.byteLength !== DESI_V2_HEADER_BYTES + posBytes + bitsetBytes) {
    throw new Error(`length mismatch: ${buffer.byteLength} bytes for ${count} points`);
  }
  const bytes = new Uint8Array(buffer, DESI_V2_HEADER_BYTES, posBytes);
  const S = packed ? 4 : 3;
  const q = new Int16Array(count * S);
  let p = 0, x = 0, y = 0, z = 0;
  for (let i = 0; i < count; i++) {
    const o = i * S;
    // Three zigzag varints per point, inlined: at ~9 million varints for a
    // 3 M-point map, a helper call per value is the whole decode budget.
    for (let a = 0; a < 3; a++) {
      let shift = 0, u = 0, b = 0;
      do {
        if (p >= posBytes) throw new Error('varint block overran');
        b = bytes[p++];
        u += (b & 0x7f) * (shift ? 2 ** shift : 1);
        shift += 7;
        if (shift > 35) throw new Error('varint too long');
      } while (b & 0x80);
      const d = (u >>> 1) ^ -(u & 1);   // un-zigzag
      if (a === 0) { x += d; q[o] = x; }
      else if (a === 1) { y += d; q[o + 1] = y; }
      else { z += d; q[o + 2] = z; }
    }
  }
  if (p !== posBytes) throw new Error(`varint block had ${posBytes - p} trailing bytes`);
  const bits = new Uint8Array(buffer, DESI_V2_HEADER_BYTES + posBytes, bitsetBytes);
  if (packed) {
    for (let i = 0; i < count; i++) q[i * 4 + 3] = (bits[i >> 3] >> (i & 7)) & 1;
    return { count, origin, step, q, type: null, version: 2 };
  }
  const type = new Uint8Array(count);
  for (let i = 0; i < count; i++) type[i] = (bits[i >> 3] >> (i & 7)) & 1;
  return { count, origin, step, q, type, version: 2 };
}
