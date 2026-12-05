// Map of the universe: shared meshes. A body's mesh is the one kind of float
// vertex position the engine uploads: of order 1, local to its own centre,
// placed by the frame state's ts() (shaders/chunks.js LOCAL_CHUNK). That is
// precise only while the eye keeps a fair fraction of the mesh's size away
// from its surface, which a body's zoom limit guarantees (BODY_CLEARANCE)
// and nothing guarantees for a shape the camera can fly inside or graze,
// such as the edge of the observable universe. Such a shape is an integer
// lattice like any point file (latticeSphere) and takes the exact path.

// Latitude-longitude grid of the unit sphere, +Z up (the celestial pole), in
// float64. The seam column is duplicated, so a texture coordinate can run
// 0..1 without one strip interpolating backwards across the whole map.
/** @param {number} lonSegments @param {number} latSegments */
function sphereGrid(lonSegments, latSegments) {
  const row = lonSegments + 1;
  const xyz = new Float64Array(row * (latSegments + 1) * 3);
  const indices = new Uint16Array(lonSegments * latSegments * 6);
  let p = 0, i = 0;
  for (let j = 0; j <= latSegments; j++) {
    const theta = j / latSegments * Math.PI;   // 0 at the north pole
    for (let k = 0; k <= lonSegments; k++) {
      const phi = k / lonSegments * 2 * Math.PI;
      xyz[p++] = Math.sin(theta) * Math.cos(phi);
      xyz[p++] = Math.sin(theta) * Math.sin(phi);
      xyz[p++] = Math.cos(theta);
    }
  }
  for (let j = 0; j < latSegments; j++) {
    for (let k = 0; k < lonSegments; k++) {
      const a = j * row + k, b = a + 1, c = a + row, d = c + 1;
      indices[i++] = a; indices[i++] = c; indices[i++] = b;
      indices[i++] = b; indices[i++] = c; indices[i++] = d;
    }
  }
  return { xyz, indices };
}

/**
 * A unit sphere for a body (Earth, the Moon, the Sun, a planet): float
 * positions, drawn with LOCAL_CHUNK at the body's true radius.
 * @returns {{positions:Float32Array, indices:Uint16Array}}
 */
export function unitSphere(lonSegments = 96, latSegments = 48) {
  const { xyz, indices } = sphereGrid(lonSegments, latSegments);
  return { positions: Float32Array.from(xyz), indices };
}

/**
 * Radius, in lattice steps, of latticeSphere(): coordinates stay inside
 * int32 and the sphere is round to one part in 2^30.
 */
export const SPHERE_LATTICE_RADIUS = 2 ** 30;

/**
 * A sphere as an int32 lattice of radius SPHERE_LATTICE_RADIUS steps, for a
 * shape the camera may get close to relative to its size (the edge and the
 * afterglow). Drawn with LATTICE_CHUNK, centre at the sphere's centre and
 * step = radius / SPHERE_LATTICE_RADIUS, it is placed exactly at any
 * distance and any focus.
 * @returns {{points:Int32Array, indices:Uint16Array}} x, y, z per vertex
 */
export function latticeSphere(lonSegments = 96, latSegments = 48) {
  const { xyz, indices } = sphereGrid(lonSegments, latSegments);
  return { points: Int32Array.from(xyz, (v) => Math.round(v * SPHERE_LATTICE_RADIUS)), indices };
}

/** Vertices along a tile patch's edge (bodystream.js): 32 segments, so a level-0 tile (90 degrees) bends every 2.8 degrees. */
export const TILE_GRID = 33;

/**
 * The one grid every tile patch of every body is drawn from: n x n vertices (p, q, 0), p from the tile's
 * left and q from its top, 0..1, then a skirt: each edge vertex again with z = 1, which the vertex shader
 * hangs below the surface, so no crack shows between neighbouring patches of different levels.
 * @returns {{grid: Float32Array, indices: Uint16Array}} (p, q, skirt) per vertex; triangles
 */
export function tileGrid(n = TILE_GRID) {
  const edge = 4 * (n - 1);
  const grid = new Float32Array((n * n + edge) * 3);
  const indices = new Uint16Array(((n - 1) * (n - 1) + edge) * 6);
  let p = 0, i = 0;
  for (let j = 0; j < n; j++) {
    for (let k = 0; k < n; k++) { grid[p++] = k / (n - 1); grid[p++] = j / (n - 1); grid[p++] = 0; }
  }
  for (let j = 0; j < n - 1; j++) {
    for (let k = 0; k < n - 1; k++) {
      const a = j * n + k, b = a + 1, c = a + n, d = c + 1;
      indices[i++] = a; indices[i++] = c; indices[i++] = b;
      indices[i++] = b; indices[i++] = c; indices[i++] = d;
    }
  }
  // The rim, once round (top left to right, right side down, bottom right to left, left side up), each
  // vertex followed by its skirt copy.
  /** @type {number[]} */ const rim = [];
  for (let k = 0; k < n - 1; k++) rim.push(k);
  for (let j = 0; j < n - 1; j++) rim.push(j * n + n - 1);
  for (let k = n - 1; k > 0; k--) rim.push((n - 1) * n + k);
  for (let j = n - 1; j > 0; j--) rim.push(j * n);
  const base = n * n;
  rim.forEach((v, r) => { grid[(base + r) * 3] = grid[v * 3]; grid[(base + r) * 3 + 1] = grid[v * 3 + 1]; grid[(base + r) * 3 + 2] = 1; });
  for (let r = 0; r < edge; r++) {
    const a = rim[r], b = rim[(r + 1) % edge], sa = base + r, sb = base + (r + 1) % edge;
    indices[i++] = a; indices[i++] = sa; indices[i++] = b;
    indices[i++] = b; indices[i++] = sa; indices[i++] = sb;
  }
  return { grid, indices };
}
