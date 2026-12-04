// Map of the universe: chunks and their level of detail (ENGINE-DESIGN.md
// 2.5). Pure and DOM-free: the decode workers cut and shuffle with it, the
// point layer chooses per frame how much of each chunk to draw with it, and
// the unit suite checks both in Node.
//
// A decoded point file is in Morton order, so a run of consecutive points is
// spatially compact: each run of CHUNK_POINTS is a chunk. Its points are
// then shuffled (a fixed, seeded shuffle, so a build always looks the same),
// which makes ANY prefix of the chunk a uniform subsample. Level of detail
// is then "draw the first n points": continuous in n, so it cannot pop, and
// each point drawn carries N/n points' light so the brightness holds.

/** Points per chunk. */
export const CHUNK_POINTS = 32768;
/** Fewest points drawn from a chunk that is in view at all. */
export const CHUNK_MIN_DRAWN = 64;
/** Points wanted per CSS px^2 of a chunk's projected area. */
export const POINTS_PER_PX2 = 3;

/**
 * A chunk, in its file's lattice units (centre and radius of its bounding
 * sphere, mean spacing of its points) and its place in the point array.
 * @typedef {{start: number, count: number, centre: [number, number, number], radius: number, spacing: number}} Chunk
 */

/** xorshift32: the shuffle's seeded generator. @param {number} seed */
function random(seed) {
  let s = (seed >>> 0) || 0x9e3779b9;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

/**
 * Cut a decoded point array into chunks, shuffle each in place, and measure
 * them. `points` is parseUPC's interleaved x, y, z, cls (Int16Array) or the
 * engine's Int32Array of the same layout; every array in `attrs` (one byte
 * per point) is permuted with it, so a point keeps its attributes.
 * @param {Int16Array | Int32Array} points
 * @param {Record<string, Uint8Array> | null} [attrs]
 * @param {{chunkPoints?: number, seed?: number}} [options]
 * @returns {Chunk[]}
 */
export function cutChunks(points, attrs = null, { chunkPoints = CHUNK_POINTS, seed = 1 } = {}) {
  const n = points.length / 4;
  if (!Number.isInteger(n)) throw new Error('points must be x, y, z, cls per point');
  const blocks = attrs ? Object.values(attrs) : [];
  for (const b of blocks) if (b.length !== n) throw new Error('an attribute block must have one byte per point');
  /** @type {Chunk[]} */
  const chunks = [];
  for (let start = 0, index = 0; start < n; start += chunkPoints, index++) {
    const count = Math.min(chunkPoints, n - start);
    const rnd = random(seed * 2654435761 + index);
    for (let i = count - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      if (j === i) continue;
      const a = (start + i) * 4, b = (start + j) * 4;
      for (let k = 0; k < 4; k++) { const t = points[a + k]; points[a + k] = points[b + k]; points[b + k] = t; }
      for (const block of blocks) { const t = block[start + i]; block[start + i] = block[start + j]; block[start + j] = t; }
    }
    chunks.push(measure(points, start, count));
  }
  return chunks;
}

/**
 * A chunk's bounding sphere (the box's centre, half its diagonal) and mean
 * spacing (box volume / count)^(1/3). A box flat along an axis (one plane
 * of the lattice) counts that axis as one step deep.
 * @param {Int16Array | Int32Array} points @param {number} start @param {number} count @returns {Chunk}
 */
export function measure(points, start, count) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = start; i < start + count; i++) {
    for (let k = 0; k < 3; k++) {
      const v = points[i * 4 + k];
      if (v < lo[k]) lo[k] = v;
      if (v > hi[k]) hi[k] = v;
    }
  }
  const ext = [0, 1, 2].map((k) => hi[k] - lo[k]);
  return {
    start, count,
    centre: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2],
    radius: Math.hypot(ext[0], ext[1], ext[2]) / 2,
    spacing: Math.cbrt(Math.max(ext[0], 1) * Math.max(ext[1], 1) * Math.max(ext[2], 1) / count)
  };
}

/**
 * How many of a chunk's `count` points to draw when its bounding sphere
 * covers `areaPx2` CSS px^2 of the screen: POINTS_PER_PX2 per px^2, at least
 * CHUNK_MIN_DRAWN, at most all of them. An eye inside the sphere (Infinity) takes all.
 * @param {number} areaPx2 @param {number} count
 */
export function chunkWant(areaPx2, count) {
  return Math.min(count, Math.max(CHUNK_MIN_DRAWN, Math.ceil(POINTS_PER_PX2 * areaPx2)));
}

/**
 * A chunk's bounding sphere against the view frustum, and its projected
 * area. `v` is the sphere's centre from the eye in units of d, `r` its
 * radius in units of d.
 * @param {import('../types/map-engine.js').FrameState} fs
 * @param {readonly number[]} v @param {number} r
 * @returns {{visible: boolean, areaPx2: number, w: number}}
 */
export function chunkInView(fs, v, r) {
  const x = fs.right[0] * v[0] + fs.right[1] * v[1] + fs.right[2] * v[2];
  const y = fs.up[0] * v[0] + fs.up[1] * v[1] + fs.up[2] * v[2];
  const w = fs.forward[0] * v[0] + fs.forward[1] * v[1] + fs.forward[2] * v[2];
  if (w < -r) return { visible: false, areaPx2: 0, w };
  // The four side planes: |x| fx <= w (and y), widened by the radius along each plane's normal.
  const nx = Math.hypot(fs.fx, 1), ny = Math.hypot(fs.fy, 1);
  if ((Math.abs(x) * fs.fx - w) / nx > r || (Math.abs(y) * fs.fy - w) / ny > r) return { visible: false, areaPx2: 0, w };
  if (w - r <= 1e-3) return { visible: true, areaPx2: Infinity, w };
  const rPx = r / w * fs.fy * fs.cssH / 2;
  return { visible: true, areaPx2: Math.PI * rPx * rPx, w };
}
