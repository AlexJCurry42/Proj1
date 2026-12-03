// Map of the universe: body-local meshes. These are the only float vertex
// positions the engine uploads: each is of order 1 and local to its own
// centre, then placed by the frame state's ts() (see shaders/chunks.js).

/**
 * A unit sphere as a latitude-longitude grid, +Z up (the celestial pole).
 * The seam column is duplicated, so a texture coordinate can run 0..1
 * without one strip interpolating backwards across the whole map.
 * @returns {{positions:Float32Array, indices:Uint16Array}}
 */
export function unitSphere(lonSegments = 96, latSegments = 48) {
  const row = lonSegments + 1;
  const positions = new Float32Array(row * (latSegments + 1) * 3);
  const indices = new Uint16Array(lonSegments * latSegments * 6);
  let p = 0, i = 0;
  for (let j = 0; j <= latSegments; j++) {
    const theta = j / latSegments * Math.PI;   // 0 at the north pole
    for (let k = 0; k <= lonSegments; k++) {
      const phi = k / lonSegments * 2 * Math.PI;
      positions[p++] = Math.sin(theta) * Math.cos(phi);
      positions[p++] = Math.sin(theta) * Math.sin(phi);
      positions[p++] = Math.cos(theta);
    }
  }
  for (let j = 0; j < latSegments; j++) {
    for (let k = 0; k < lonSegments; k++) {
      const a = j * row + k, b = a + 1, c = a + row, d = c + 1;
      indices[i++] = a; indices[i++] = c; indices[i++] = b;
      indices[i++] = b; indices[i++] = c; indices[i++] = d;
    }
  }
  return { positions, indices };
}
