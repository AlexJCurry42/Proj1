// Map of the universe: the cube-sphere tile maths of planet surface maps
// (format "tiles1", docs/universe/FORMATS.md section 6; the writer and the
// reference implementation is tools/universe/builders/bodytiles.py).
// Pure: no DOM, no GL, no loading. Unit-tested in tests/unit.mjs.
//
//  · projection: direction <-> (face, a, b), equal-angle mapping, exactly as
//    FORMATS.md states it (ties between faces go to the lowest index);
//  · tiles: (level, face, x, y) -> (a, b) bounds, corner and centre
//    directions, and the texture window of a tile or of an ancestor standing
//    in for it (the 1 px border: picture texels are 1..254 of 256);
//  · files: tilePath() and parseIndex() of the body folder's index (index.json);
//  · level of detail: createTileSelector().select() picks the tiles to draw
//    by screen-space error, culled by the horizon and a view cone.
//
// Lengths in the selector are in units of the body's radius and measured
// from the sub-eye point, so an eye 10 m above the ground and one millions
// of km away are both exact to far below a texel. The body is a sphere here:
// pass the radius the tiles are drawn on.

/** Tile edge in px, picture px per tile edge (the other two are the border). */
export const TILE_PX = 256;
export const INNER_PX = 254;
/** The channels this reader knows; others in an index are ignored (FORMATS.md). */
export const KNOWN_CHANNELS = Object.freeze(['color', 'aux', 'earthx', 'clouds']);
const FACE_NAMES = ['+X', '+Y', '-X', '-Y', '+Z', '-Z'];
const MAX_LEVEL_ALLOWED = 20;
const Q = Math.PI / 4;
const FOUR_OVER_PI = 4 / Math.PI;

// Face table: for face f, FACES[9 f + 0..2] = centre c, 3..5 = right r, 6..8 = up u (body-fixed).
// prettier-ignore
const FACES = new Float64Array([
  1, 0, 0,   0, 1, 0,   0, 0, 1,
  0, 1, 0,  -1, 0, 0,   0, 0, 1,
  -1, 0, 0,  0, -1, 0,  0, 0, 1,
  0, -1, 0,  1, 0, 0,   0, 0, 1,
  0, 0, 1,   0, 1, 0,  -1, 0, 0,
  0, 0, -1,  0, 1, 0,   1, 0, 0
]);

/**
 * @typedef {{ face: number, a: number, b: number }} FacePoint
 * @typedef {{ a0: number, a1: number, b0: number, b1: number }} TileBounds
 *   a0 <= a <= a1 (left to right), b0 <= b <= b1 (bottom to top)
 * @typedef {{ level: number, x: number, y: number, scale: number, offsetS: number, offsetT: number }} UvWindow
 *   the tile to sample and the window in it: s = offsetS + scale p, t = offsetT + scale q, where
 *   (p, q) in [0, 1] is the position inside the drawn tile (p from its left, q from its top)
 */

/** Centre, right and up axes of a face (copies, for tests and shaders). @param {number} face */
export function faceAxes(face) {
  checkFace(face);
  const o = face * 9;
  return {
    c: [FACES[o], FACES[o + 1], FACES[o + 2]],
    r: [FACES[o + 3], FACES[o + 4], FACES[o + 5]],
    u: [FACES[o + 6], FACES[o + 7], FACES[o + 8]]
  };
}

/**
 * (face, a, b) of a direction (any length, not zero): the face whose centre has the largest dot product
 * (ties: the lowest index), a = (4/pi) atan2(d.r, d.c), b = (4/pi) atan2(d.u, d.c).
 * @param {number} x @param {number} y @param {number} z
 * @param {FacePoint} [out]
 * @returns {FacePoint}
 */
export function dirToFace(x, y, z, out = { face: 0, a: 0, b: 0 }) {
  // d . c for faces 0..5 is x, y, -x, -y, z, -z; strict > keeps the lowest index on ties.
  let face = 0, best = x;
  if (y > best) { face = 1; best = y; }
  if (-x > best) { face = 2; best = -x; }
  if (-y > best) { face = 3; best = -y; }
  if (z > best) { face = 4; best = z; }
  if (-z > best) { face = 5; }
  const o = face * 9;
  const dc = x * FACES[o] + y * FACES[o + 1] + z * FACES[o + 2];
  const dr = x * FACES[o + 3] + y * FACES[o + 4] + z * FACES[o + 5];
  const du = x * FACES[o + 6] + y * FACES[o + 7] + z * FACES[o + 8];
  out.face = face;
  out.a = FOUR_OVER_PI * Math.atan2(dr, dc);
  out.b = FOUR_OVER_PI * Math.atan2(du, dc);
  return out;
}

/**
 * Unit direction of face coordinates: normalize(c + tan(pi a/4) r + tan(pi b/4) u).
 * @param {number} face @param {number} a @param {number} b
 * @param {Float64Array|number[]} [out] receives x, y, z at `offset`
 * @param {number} [offset]
 * @returns {Float64Array|number[]}
 */
export function faceToDir(face, a, b, out = new Float64Array(3), offset = 0) {
  const o = face * 9;
  const ta = Math.tan(Q * a), tb = Math.tan(Q * b);
  const x = FACES[o] + ta * FACES[o + 3] + tb * FACES[o + 6];
  const y = FACES[o + 1] + ta * FACES[o + 4] + tb * FACES[o + 7];
  const z = FACES[o + 2] + ta * FACES[o + 5] + tb * FACES[o + 8];
  const k = 1 / Math.sqrt(x * x + y * y + z * z);
  out[offset] = x * k;
  out[offset + 1] = y * k;
  out[offset + 2] = z * k;
  return out;
}

/**
 * (a, b) bounds of tile (x, y) at a level: x counts from a = -1, y from b = +1. Exact binary fractions,
 * so the tiles of a level share their edges bit for bit.
 * @param {number} level @param {number} x @param {number} y
 * @param {TileBounds} [out]
 * @returns {TileBounds}
 */
export function tileBounds(level, x, y, out = { a0: 0, a1: 0, b0: 0, b1: 0 }) {
  const step = 2 / (1 << level);
  out.a0 = x * step - 1;
  out.a1 = (x + 1) * step - 1;
  out.b1 = 1 - y * step;
  out.b0 = 1 - (y + 1) * step;
  return out;
}

/**
 * The four corner directions of a tile, in order top-left, top-right, bottom-right, bottom-left (a cycle
 * round the tile), then its centre (a, b midpoint): 15 numbers.
 * @param {number} level @param {number} face @param {number} x @param {number} y
 * @param {Float64Array|number[]} [out]
 * @returns {Float64Array|number[]}
 */
export function tileDirections(level, face, x, y, out = new Float64Array(15)) {
  const step = 2 / (1 << level);
  const a0 = x * step - 1, a1 = (x + 1) * step - 1, b1 = 1 - y * step, b0 = 1 - (y + 1) * step;
  faceToDir(face, a0, b1, out, 0);
  faceToDir(face, a1, b1, out, 3);
  faceToDir(face, a1, b0, out, 6);
  faceToDir(face, a0, b0, out, 9);
  faceToDir(face, (a0 + a1) / 2, (b0 + b1) / 2, out, 12);
  return out;
}

/**
 * Texture coordinates of face point (a, b) in tile (x, y) of a level (FORMATS.md): u_f = (a + 1)/2 N,
 * v_f = (1 - b)/2 N, s = (u_f - 254 x + 1)/256, t = (v_f - 254 y + 1)/256 (t = 0 at the image's top row).
 * @param {number} level @param {number} x @param {number} y @param {number} a @param {number} b
 * @param {{ s: number, t: number }} [out]
 */
export function faceUv(level, x, y, a, b, out = { s: 0, t: 0 }) {
  const n = INNER_PX * (1 << level);
  out.s = ((a + 1) / 2 * n - INNER_PX * x + 1) / TILE_PX;
  out.t = ((1 - b) / 2 * n - INNER_PX * y + 1) / TILE_PX;
  return out;
}

/**
 * Where to sample to draw tile (level, x, y) of some face from its own texture (ancestorLevel = level) or
 * from an ancestor's (parent fallback: ancestorLevel < level; the same face). The window skips the 1 px
 * border: the drawn tile's picture spans texels 1..254 of its own tile, or a 254 / 2^k texel part of the
 * ancestor's picture, k = level - ancestorLevel.
 * @param {number} level @param {number} x @param {number} y
 * @param {number} [ancestorLevel]
 * @param {UvWindow} [out]
 * @returns {UvWindow}
 */
export function tileUvWindow(level, x, y, ancestorLevel = level, out = { level: 0, x: 0, y: 0, scale: 0, offsetS: 0, offsetT: 0 }) {
  if (!Number.isInteger(ancestorLevel) || ancestorLevel < 0 || ancestorLevel > level) {
    throw new RangeError(`tileUvWindow: ancestor level ${ancestorLevel} is not in 0..${level}`);
  }
  const k = level - ancestorLevel;
  const ax = Math.floor(x / 2 ** k), ay = Math.floor(y / 2 ** k);
  const span = INNER_PX / 2 ** k;                 // ancestor texels across the drawn tile
  out.level = ancestorLevel;
  out.x = ax;
  out.y = ay;
  out.scale = span / TILE_PX;
  out.offsetS = (1 + (x - ax * 2 ** k) * span) / TILE_PX;
  out.offsetT = (1 + (y - ay * 2 ** k) * span) / TILE_PX;
  return out;
}

// ---------------------------------------------------------------- files

/**
 * Path of a tile file relative to the folder holding the body folders: <body>/<channel>/<L>/<face>/<y>_<x>.<ext>.
 * @param {string} body @param {string} channel
 * @param {number} level @param {number} face @param {number} x @param {number} y
 * @param {string} ext
 */
export function tilePath(body, channel, level, face, x, y, ext) {
  checkTile(level, face, x, y);
  return `${body}/${channel}/${level}/${face}/${y}_${x}.${ext}`;
}

/**
 * @typedef {object} TileIndex
 * @property {string} body
 * @property {number} sourceLevelMax
 * @property {boolean} simulated
 * @property {string[]} channels          the known channels present
 * @property {(channel: string) => number} maxLevel   the finest level, -1 for an absent channel
 * @property {(channel: string) => string|null} extension
 * @property {(channel: string, level: number, face: number, x: number, y: number) => boolean} has
 */

/**
 * Validate a parsed body index (the index.json in the body folder) and give its presence bitmaps a query interface. Throws an Error
 * naming the first problem. Unknown top-level and channel fields, and unknown channels, are ignored.
 * @param {any} json
 * @returns {TileIndex}
 */
export function parseIndex(json) {
  const fail = (/** @type {string} */ msg) => { throw new Error(`tiles1 index: ${msg}`); };
  if (!json || typeof json !== 'object' || Array.isArray(json)) fail('not a JSON object');
  if (json.format !== 'tiles1') fail(`format is ${JSON.stringify(json.format)}, not "tiles1"`);
  if (json.projection !== 'cube-equal-angle') fail(`projection ${JSON.stringify(json.projection)} is not "cube-equal-angle"`);
  if (!Array.isArray(json.faces) || json.faces.join() !== FACE_NAMES.join()) fail('faces are not ["+X","+Y","-X","-Y","+Z","-Z"]');
  if (json.tile_px !== TILE_PX || json.border_px !== 1 || json.face_px_level0 !== INNER_PX) {
    fail('tile geometry is not tile_px 256, border_px 1, face_px_level0 254');
  }
  if (typeof json.body !== 'string' || !json.body) fail('no body');
  if (!json.channels || typeof json.channels !== 'object' || Array.isArray(json.channels)) fail('no channels object');
  /** @type {Map<string, { ext: string, bits: Uint8Array[] }>} */
  const channels = new Map();
  for (const name of KNOWN_CHANNELS) {
    if (!Object.hasOwn(json.channels, name)) continue;
    const ch = json.channels[name];
    const where = `channel ${name}`;
    if (!ch || typeof ch !== 'object') fail(`${where} is not an object`);
    if (typeof ch.extension !== 'string' || !/^[a-z0-9]{1,8}$/.test(ch.extension)) fail(`${where}: bad extension`);
    const levels = ch.levels;
    if (!Array.isArray(levels) || levels.length === 0 || levels.length > MAX_LEVEL_ALLOWED + 1 ||
        levels.some((l, i) => l !== i)) {
      fail(`${where}: levels must be [0, 1, ..., top] (at most ${MAX_LEVEL_ALLOWED})`);
    }
    if (!ch.presence || typeof ch.presence !== 'object') fail(`${where}: no presence`);
    /** @type {Uint8Array[]} */
    const bits = [];
    for (const level of levels) {
      const count = 6 * 4 ** level;
      const bytes = decodeBase64(ch.presence[String(level)], `${where} level ${level} presence`, fail);
      if (bytes.length !== Math.ceil(count / 8)) {
        fail(`${where} level ${level} presence: ${bytes.length} bytes, expected ${Math.ceil(count / 8)} (${count} bits)`);
      }
      if (count % 8 && bytes[bytes.length - 1] >> (count % 8)) fail(`${where} level ${level} presence: bits set past the last tile`);
      const listed = ch.tiles && ch.tiles[String(level)];
      if (listed !== undefined) {
        let on = 0;
        for (const v of bytes) for (let w = v; w; w &= w - 1) on++;
        if (listed !== on) fail(`${where} level ${level}: tiles says ${listed}, the presence bitmap holds ${on}`);
      }
      bits.push(bytes);
    }
    channels.set(name, { ext: ch.extension, bits });
  }
  const names = [...channels.keys()];
  return {
    body: json.body,
    sourceLevelMax: Number.isInteger(json.source_level_max) ? json.source_level_max : -1,
    simulated: json.simulated === true,
    channels: names,
    maxLevel: (channel) => { const c = channels.get(channel); return c ? c.bits.length - 1 : -1; },
    extension: (channel) => channels.get(channel)?.ext ?? null,
    has(channel, level, face, x, y) {
      const c = channels.get(channel);
      if (!c || !Number.isInteger(level) || level < 0 || level >= c.bits.length) return false;
      const t = 2 ** level;
      if (!(face >= 0 && face < 6 && x >= 0 && x < t && y >= 0 && y < t) ||
          !Number.isInteger(face) || !Number.isInteger(x) || !Number.isInteger(y)) return false;
      const k = face * t * t + y * t + x;
      return ((c.bits[level][Math.floor(k / 8)] >> (k % 8)) & 1) === 1;
    }
  };
}

/** @param {unknown} text @param {string} what @param {(msg: string) => never} fail */
function decodeBase64(text, what, fail) {
  if (typeof text !== 'string' || text.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) fail(`${what} is not base64`);
  const bin = atob(/** @type {string} */ (text));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** @param {number} face */
function checkFace(face) {
  if (!Number.isInteger(face) || face < 0 || face > 5) throw new RangeError(`face ${face} is not 0..5`);
}

/** @param {number} level @param {number} face @param {number} x @param {number} y */
function checkTile(level, face, x, y) {
  checkFace(face);
  if (!Number.isInteger(level) || level < 0 || level > MAX_LEVEL_ALLOWED) throw new RangeError(`level ${level} is not 0..${MAX_LEVEL_ALLOWED}`);
  const t = 2 ** level;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= t || y >= t) {
    throw new RangeError(`tile ${x}, ${y} is not on a level-${level} face (0..${t - 1})`);
  }
}

// ---------------------------------------------------------------- level of detail

/**
 * @typedef {object} SelectParams
 * @property {number} radius         body radius, metres (the sphere the tiles are drawn on)
 * @property {ArrayLike<number>} eye  eye position in the body-fixed frame, metres from the centre
 * @property {ArrayLike<number>|null} [forward]  unit view direction in the body-fixed frame; null: no view-cone cull
 * @property {number} fovY           vertical field of view, radians
 * @property {number} [aspect]       viewport width / height (default 2; only widens the cull cone)
 * @property {number} viewportPx     viewport height, px
 * @property {number} pixelTarget    largest texel on screen, px (2 phone, 1 desktop)
 * @property {number} [governorScale] frame-rate governor factor, >= 1 coarsens (default 1)
 * @property {number} maxLevel       finest level that exists (an index's maxLevel)
 * @property {number} [maxTiles]     most tiles to return (default 512; the visible roots are always kept)
 */

/**
 * @typedef {object} TileList  reused by the selector: valid until its next select()
 * @property {number} count
 * @property {Uint8Array} level @property {Uint8Array} face @property {Uint32Array} x @property {Uint32Array} y
 * @property {Float64Array} distance  nearest distance from the eye to the tile, in body radii
 * @property {Float64Array} texelPx   the tile's texel at that distance on screen, px
 * @property {boolean} capped         maxTiles stopped some refinement
 */

/** Angle subtended by a texel along a face's centre lines (its largest), radians: (pi/2) / (254 * 2^L). @param {number} level */
export function texelAngle(level) {
  return Math.PI / 2 / (INNER_PX * 2 ** level);
}

/**
 * A tile selector with its own reusable buffers. select() descends the quadtree from the six roots,
 * nearest tile first: a tile is refined while its texel on screen (at its nearest point to the eye) exceeds
 * pixelTarget * governorScale and a finer level exists; tiles wholly beyond the horizon or outside a
 * conservative view cone are dropped. When refining would pass maxTiles the tile is kept as it is, so it
 * is the farthest tiles that stay coarse. Output is ordered near to far (ties: creation order).
 */
export function createTileSelector() {
  let cap = 0;
  /** @type {Uint8Array} */ let nLevel = new Uint8Array(0);
  /** @type {Uint8Array} */ let nFace = new Uint8Array(0);
  /** @type {Uint32Array} */ let nX = new Uint32Array(0);
  /** @type {Uint32Array} */ let nY = new Uint32Array(0);
  /** @type {Float64Array} */ let nDist = new Float64Array(0);
  /** @type {Float64Array} */ let nPx = new Float64Array(0);
  /** @type {Int32Array} */ let heap = new Int32Array(0);
  let used = 0, heapLen = 0;
  /** @type {TileList} */
  const list = {
    count: 0, level: new Uint8Array(0), face: new Uint8Array(0), x: new Uint32Array(0), y: new Uint32Array(0),
    distance: new Float64Array(0), texelPx: new Float64Array(0), capped: false
  };
  const dirs = new Float64Array(15);
  // Per-select state: sub-eye direction n, altitude h (radii), horizon angle, view cone, screen factor.
  let nx = 0, ny = 0, nz = 1, h = 1, horizon = 0, kPx = 1;
  let useCone = false, fx = 0, fy = 0, fz = 0, cone = 0;
  const nA = new Float64Array(6), nB = new Float64Array(6), nFront = new Uint8Array(6);

  /** @param {number} min */
  function grow(min) {
    let size = Math.max(1024, cap);
    while (size < min) size *= 2;
    if (size === cap) return;
    const g8 = (/** @type {Uint8Array} */ a) => { const b = new Uint8Array(size); b.set(a); return b; };
    const g32 = (/** @type {Uint32Array} */ a) => { const b = new Uint32Array(size); b.set(a); return b; };
    const g64 = (/** @type {Float64Array} */ a) => { const b = new Float64Array(size); b.set(a); return b; };
    nLevel = g8(nLevel); nFace = g8(nFace); nX = g32(nX); nY = g32(nY); nDist = g64(nDist); nPx = g64(nPx);
    const hp = new Int32Array(size); hp.set(heap); heap = hp;
    cap = size;
  }

  /** Angle from n to the great-circle arc between corners i and j of `dirs`. @param {number} i @param {number} j */
  function arcAngle(i, j) {
    const px = dirs[i], py = dirs[i + 1], pz = dirs[i + 2], qx = dirs[j], qy = dirs[j + 1], qz = dirs[j + 2];
    const mx = py * qz - pz * qy, my = pz * qx - px * qz, mz = px * qy - py * qx;   // m = P x Q
    // n x P . m <= 0 and n x Q . m >= 0 (foot of n between P and Q): (P x n) . m >= 0, (n x Q) . m >= 0
    const s1 = (py * nz - pz * ny) * mx + (pz * nx - px * nz) * my + (px * ny - py * nx) * mz;
    const s2 = (ny * qz - nz * qy) * mx + (nz * qx - nx * qz) * my + (nx * qy - ny * qx) * mz;
    if (s1 >= 0 && s2 >= 0) {
      const mm = Math.sqrt(mx * mx + my * my + mz * mz);
      const d = Math.abs(nx * mx + ny * my + nz * mz) / mm;
      return Math.asin(Math.min(1, d));
    }
    return Math.min(pointAngle(px, py, pz), pointAngle(qx, qy, qz));
  }

  /** @param {number} px @param {number} py @param {number} pz */
  function pointAngle(px, py, pz) {
    const cx = ny * pz - nz * py, cy = nz * px - nx * pz, cz = nx * py - ny * px;
    return Math.atan2(Math.sqrt(cx * cx + cy * cy + cz * cz), nx * px + ny * py + nz * pz);
  }

  /**
   * Make node (level, face, x, y); returns its index, or -1 when it cannot be seen (nothing kept).
   * @param {number} level @param {number} face @param {number} x @param {number} y @param {number} parentDist
   */
  function makeNode(level, face, x, y, parentDist) {
    tileDirections(level, face, x, y, dirs);
    // Nearest angle from the sub-eye point to the tile: 0 inside, else the nearest edge (corners included).
    const step = 2 / (1 << level);
    const a0 = x * step - 1, b1 = 1 - y * step;
    let theta;
    if (nFront[face] && nA[face] >= a0 && nA[face] <= a0 + step && nB[face] <= b1 && nB[face] >= b1 - step) {
      theta = 0;
    } else {
      theta = Math.min(arcAngle(0, 3), arcAngle(3, 6), arcAngle(6, 9), arcAngle(9, 0));
    }
    if (theta > horizon) return -1;
    if (useCone) {
      // Bounding ball: the centre point and the largest chord to a corner (the tile is convex, so its
      // farthest point from the centre is a corner); seen from the eye, is any of it inside the cone?
      const cx = dirs[12], cy = dirs[13], cz = dirs[14];
      let s2 = 0;
      for (let i = 0; i < 12; i += 3) {
        const dx = dirs[i] - cx, dy = dirs[i + 1] - cy, dz = dirs[i + 2] - cz;
        s2 = Math.max(s2, dx * dx + dy * dy + dz * dz);
      }
      const s = Math.sqrt(s2);
      const vx = cx - nx - h * nx, vy = cy - ny - h * ny, vz = cz - nz - h * nz;   // centre - eye
      const dist = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (dist > s) {
        const alpha = Math.acos(Math.max(-1, Math.min(1, (vx * fx + vy * fy + vz * fz) / dist)));
        if (alpha - Math.asin(s / dist) > cone) return -1;
      }
    }
    const chord = 2 * Math.sin(theta / 2);
    const d = Math.max(parentDist, Math.sqrt(h * h + (1 + h) * chord * chord));
    if (used >= cap) grow(used + 1);
    const k = used++;
    nLevel[k] = level; nFace[k] = face; nX[k] = x; nY[k] = y;
    nDist[k] = d;
    nPx[k] = texelAngle(level) / d * kPx;
    return k;
  }

  const less = (/** @type {number} */ i, /** @type {number} */ j) => nDist[i] < nDist[j] || (nDist[i] === nDist[j] && i < j);
  /** @param {number} k */
  function push(k) {
    let i = heapLen++;
    heap[i] = k;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!less(heap[i], heap[p])) break;
      const t = heap[i]; heap[i] = heap[p]; heap[p] = t; i = p;
    }
  }
  function pop() {
    const top = heap[0];
    heap[0] = heap[--heapLen];
    let i = 0;
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let m = i;
      if (l < heapLen && less(heap[l], heap[m])) m = l;
      if (r < heapLen && less(heap[r], heap[m])) m = r;
      if (m === i) break;
      const t = heap[i]; heap[i] = heap[m]; heap[m] = t; i = m;
    }
    return top;
  }

  /** @param {number} k */
  function emit(k) {
    const c = list.count;
    if (c >= list.level.length) {
      const size = Math.max(256, 2 * list.level.length);
      const o = list;
      const lv = new Uint8Array(size); lv.set(o.level); o.level = lv;
      const fc = new Uint8Array(size); fc.set(o.face); o.face = fc;
      const xx = new Uint32Array(size); xx.set(o.x); o.x = xx;
      const yy = new Uint32Array(size); yy.set(o.y); o.y = yy;
      const di = new Float64Array(size); di.set(o.distance); o.distance = di;
      const tp = new Float64Array(size); tp.set(o.texelPx); o.texelPx = tp;
    }
    list.level[c] = nLevel[k]; list.face[c] = nFace[k]; list.x[c] = nX[k]; list.y[c] = nY[k];
    list.distance[c] = nDist[k]; list.texelPx[c] = nPx[k];
    list.count = c + 1;
  }

  /**
   * @param {SelectParams} p
   * @returns {TileList}
   */
  function select(p) {
    const R = p.radius;
    const ex = p.eye[0], ey = p.eye[1], ez = p.eye[2];
    const len = Math.sqrt(ex * ex + ey * ey + ez * ez);
    if (!(R > 0) || !(len > 0) || !Number.isFinite(len)) throw new RangeError('select: needs radius > 0 and a finite eye off the centre');
    nx = ex / len; ny = ey / len; nz = ez / len;
    h = Math.max((len - R) / R, 1e-12);                   // altitude in radii; at or under the ground: a hair above
    horizon = Math.atan(Math.sqrt(h * (2 + h)));         // angle from the sub-eye point to the horizon
    kPx = p.viewportPx / (2 * Math.tan(p.fovY / 2));
    const target = p.pixelTarget * (p.governorScale ?? 1);
    const maxLevel = Math.max(0, Math.min(MAX_LEVEL_ALLOWED, Math.floor(p.maxLevel)));
    const maxTiles = p.maxTiles ?? 512;
    const f = p.forward;
    useCone = !!f;
    if (f) {
      const fl = Math.hypot(f[0], f[1], f[2]);
      fx = f[0] / fl; fy = f[1] / fl; fz = f[2] / fl;
      cone = Math.atan(Math.tan(p.fovY / 2) * Math.sqrt(1 + (p.aspect ?? 2) ** 2));
    }
    for (let face = 0; face < 6; face++) {
      const o = face * 9;
      const dc = nx * FACES[o] + ny * FACES[o + 1] + nz * FACES[o + 2];
      nFront[face] = dc > 0 ? 1 : 0;
      nA[face] = FOUR_OVER_PI * Math.atan2(nx * FACES[o + 3] + ny * FACES[o + 4] + nz * FACES[o + 5], dc);
      nB[face] = FOUR_OVER_PI * Math.atan2(nx * FACES[o + 6] + ny * FACES[o + 7] + nz * FACES[o + 8], dc);
    }
    used = 0; heapLen = 0;
    list.count = 0; list.capped = false;
    if (cap < 64) grow(64);
    let frontier = 0;                                    // tiles queued + tiles emitted
    for (let face = 0; face < 6; face++) {
      const k = makeNode(0, face, 0, 0, 0);
      if (k >= 0) { push(k); frontier++; }
    }
    while (heapLen > 0) {
      const k = pop();
      const level = nLevel[k];
      if (level < maxLevel && nPx[k] > target) {
        const mark = used;
        if (cap < used + 4) grow(used + 4);
        const face = nFace[k], x2 = nX[k] * 2, y2 = nY[k] * 2, d = nDist[k];
        let vis = 0;
        for (let c = 0; c < 4; c++) if (makeNode(level + 1, face, x2 + (c & 1), y2 + (c >> 1), d) >= 0) vis++;
        if (frontier - 1 + vis <= maxTiles) {
          frontier += vis - 1;
          if (cap < heapLen + vis) grow(heapLen + vis);
          for (let c = mark; c < used; c++) push(c);
          continue;
        }
        used = mark;                                      // over budget: keep this tile as it is
        list.capped = true;
      }
      emit(k);
    }
    return list;
  }

  return { select };
}
