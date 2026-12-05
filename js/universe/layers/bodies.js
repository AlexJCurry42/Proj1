// Map of the universe: the Solar System's bodies and their orbits.
//
// - The Sun, the planets, Pluto, Earth and the Moon as spheres of their true
//   mean radius (rule H1; js/universe/bodies.js), at their positions at the
//   app clock (js/planets.js, geocentric J2000), the day side facing the
//   Sun. Illustrative flat tints: "size and position real; surface not
//   drawn". Opaque: they write depth and hide what is behind them.
// - Each planet's orbit (and Pluto's) as a guide: the ellipse of its mean
//   elements at the app clock, an int32 lattice about the Sun (1e-5 AU,
//   about 1,500 km), drawn while its radius at the camera's scale is in a window of
//   apparent sizes (sizeWindowAlpha), so orbits frame the planetary system
//   and step aside both up close and from far away.
//
// - Each globe is its true spheroid (equatorial and polar radii), and
//   Saturn's takes the rings' shadow from their profile (the built-in
//   illustrative one until setRingProfile gives rings.py's).
// - Saturn is drawn as a gas giant (bodies.js GIANT_LOOK, all illustrative):
//   limb darkening, a haze rim, a soft terminator; its surface is its Cassini
//   map (saturn_color, loaded only once Saturn is approached: SATURN_MAP_APPROACH_PX)
//   and an illustrative stand-in (bands, streaks, storms, the ribbon, the polar
//   hexagon) where there is no map or the map has no data. "Real data only"
//   drops the stand-in: the flat tint, or the map alone. The card says which
//   (saturnCardNote).
//
// The scene positions everything through setTime(date), called by the mode
// when the clock moves (never per frame, ENGINE-DESIGN 7).

import { BODY_VERTEX, BODY_FRAGMENT, ORBIT_VERTEX, ORBIT_FRAGMENT } from '../shaders/bodies.js';
import { unitSphere } from '../geometry.js';
import { sizePx, project } from '../camera.js';
import { sizeWindowAlpha } from '../handover.js';
import { BODIES, SATURN_HEXAGON } from '../bodies.js';
import { AU_M, M_PER_KM } from '../units.js';
import { profileTexture, illustrativeProfile, RING_INNER_KM, RING_OUTER_KM } from './rings.js';

/** @typedef {import('../../types/map-engine.js').Layer} Layer */
/** @typedef {import('../../types/map-engine.js').Renderer} Renderer */
/** @typedef {import('../../types/map-engine.js').Program} Program */
/** @typedef {import('../../types/map-engine.js').FrameState} FrameState */
/** @typedef {import('../../types/map-engine.js').Vec3} Vec3 */

/** The orbit lattice: 1e-5 AU a step about the Sun (int32 reaches 21,000 AU). */
export const ORBIT_STEP_M = 1e-5 * AU_M;
/** An orbit shows while its radius on screen is in this window (CSS px): it frames the system, never fills the view. */
export const ORBIT_WINDOW = Object.freeze({ inFrom: 18, inTo: 60, outFrom: 1500, outTo: 6000 });
const ORBIT_COLOUR = [0.55, 0.65, 0.85], ORBIT_ALPHA = 0.35;

/**
 * @typedef {Object} SolarSystemState
 * @property {Readonly<Record<string, Vec3>>} positionsM   geocentric world metres, by body id
 * @property {Readonly<Record<string, Float64Array>>} orbitsAu  heliocentric J2000 equatorial AU triples, by body id
 * @property {Readonly<Record<string, readonly number[]>>} [rotations]  body frame -> world, column-major mat3, by body id
 *           (a body without one is drawn with its frame along the world axes)
 */
const IDENTITY = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1]);

/** The gas giants drawn with a giant's light (and, for Saturn, the stand-in). */
export const GIANT_IDS = Object.freeze(['saturn']);
/** Saturn's map is fetched once its radius on screen reaches this (CSS px): first open does not grow. */
export const SATURN_MAP_APPROACH_PX = 40;

/**
 * What Saturn's card says about its globe.
 * @param {{mapped: boolean, realOnly: boolean}} s
 */
export function saturnCardNote({ mapped, realOnly }) {
  const look = 'Limb darkening and haze are illustrative.';
  if (mapped && realOnly) return `Globe: colour from a Cassini map; where the map has no data it is left dark (Real data only). ${look}`;
  if (mapped) return `Globe: colour from a Cassini map; where the map has no data (near the poles) an illustrative stand-in fills it: simulated, not measured. ${look}`;
  if (realOnly) return `Globe: shape real; surface not drawn (a flat illustrative tint). ${look}`;
  return `Globe: shape real; its soft bands with gently waving edges, faint streaks, the thin bright ribbon, a few small eddies and white storm spots, and the polar colours (a pale blue collar, smooth blue inside the hexagon, a dark eye) are an illustrative stand-in until a Cassini map is loaded: simulated, not measured, none of them a real storm. The north polar hexagon's ${SATURN_HEXAGON.sides} sides and latitude (about ${SATURN_HEXAGON.latDeg} N) are real. ${look}`;
}

/** @returns {Layer & {setState: (state: SolarSystemState) => void, setPicture: (id: string, image: TexImageSource) => void,
 *            pictureCount: () => number, screenOf: (id: string) => ({x: number, y: number, w: number} | null),
 *            setRingProfile: (image: TexImageSource) => void, setRealOnly: (on: boolean) => void,
 *            apparentPx: (id: string) => number, cardNote: (id: string) => string | null, illustrative: (id: string) => boolean}} */
export function createBodiesLayer() {
  /** @type {Renderer} */ let renderer;
  /** @type {WebGL2RenderingContext} */ let gl;
  /** @type {Program} */ let bodyProgram;
  /** @type {Program} */ let orbitProgram;
  /** @type {WebGLVertexArrayObject} */ let sphereVao;
  /** @type {WebGLBuffer[]} */ const owned = [];
  let sphereIndexCount = 0, bytes = 0;
  /** @type {SolarSystemState | null} */ let state = null;
  /** @type {{id: string, vao: WebGLVertexArrayObject, buffer: WebGLBuffer, count: number, aAu: number}[]} */
  let orbits = [];
  /** @type {{fs: FrameState, orbitAlpha: Map<string, number>} | null} */ let prepared = null;
  /** @type {Map<string, WebGLTexture>} */ const pictures = new Map();
  let drawn = 0;
  /** @type {WebGLTexture | null} */ let ringProfile = null;
  let ringBytes = 0;
  let realOnly = false;

  function freeOrbits() {
    for (const o of orbits) { renderer.free(o.buffer); renderer.free(o.vao); bytes -= o.count * 12; }
    orbits = [];
  }

  return {
    id: 'bodies',

    init(r) {
      renderer = r;
      gl = r.gl;
      bodyProgram = r.program(BODY_VERTEX, BODY_FRAGMENT);
      orbitProgram = r.program(ORBIT_VERTEX, ORBIT_FRAGMENT);
      const mesh = unitSphere(128, 64);   // a smooth limb close up (8,385 vertices, 16-bit indices)
      sphereVao = r.vertexArray();
      gl.bindVertexArray(sphereVao);
      const positions = r.buffer(gl.ARRAY_BUFFER, mesh.positions);
      gl.enableVertexAttribArray(bodyProgram.attributes.aPos);
      gl.vertexAttribPointer(bodyProgram.attributes.aPos, 3, gl.FLOAT, false, 0, 0);
      const indices = r.buffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
      gl.bindVertexArray(null);
      owned.push(positions, indices);
      sphereIndexCount = mesh.indices.length;
      bytes = mesh.positions.byteLength + mesh.indices.byteLength;
      const made = profileTexture(r, illustrativeProfile());
      ringProfile = made.texture;
      ringBytes = made.bytes;
    },

    /** The rings' real profile (rings.py's PNG), for their shadow on Saturn: the scene gives it with the rings layer's. */
    setRingProfile(image) {
      if (!renderer) return;
      if (ringProfile) renderer.free(ringProfile);
      const made = profileTexture(renderer, image);
      ringProfile = made.texture;
      ringBytes = made.bytes;
    },

    /** A body's picture (earth_color, moon_color): an equirectangular map centred on longitude 0. */
    setPicture(id, image) {
      if (!renderer) return;
      const old = pictures.get(id);
      if (old) renderer.free(old);
      const t = renderer.texture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      pictures.set(id, t);
    },

    pictureCount: () => pictures.size,

    /** "Real data only": Saturn's illustrative stand-in is not drawn. */
    setRealOnly(on) { realOnly = !!on; },

    /** A body's radius on screen in the last prepared frame (CSS px; 0 behind the eye or unknown). @param {string} id */
    apparentPx(id) {
      const at = state?.positionsM[id], b = BODIES.find((x) => x.id === id);
      if (!at || !b || !prepared) return 0;
      const p = project(prepared.fs, at);
      return p && p.w > 0 ? sizePx(prepared.fs, b.equatorialRadiusKm * M_PER_KM, p.w) : 0;
    },

    /** The card's line about a body's globe, or null when it has none to add. @param {string} id */
    cardNote: (id) => (id === 'saturn' ? saturnCardNote({ mapped: pictures.has(id), realOnly }) : null),

    /** Whether a body's globe shows something illustrative (Saturn's stand-in). @param {string} id */
    illustrative: (id) => id === 'saturn' && !realOnly,

    /** New positions and orbits (from the app clock). Orbits are rebuilt only when given. */
    setState(next) {
      const rebuild = !state || state.orbitsAu !== next.orbitsAu;
      state = next;
      if (!rebuild || !renderer) return;
      freeOrbits();
      for (const [id, au] of Object.entries(next.orbitsAu)) {
        const count = au.length / 3;
        const q = new Int32Array(au.length);
        for (let i = 0; i < au.length; i++) q[i] = Math.round(au[i] * AU_M / ORBIT_STEP_M);
        const vao = renderer.vertexArray();
        gl.bindVertexArray(vao);
        const buffer = renderer.buffer(gl.ARRAY_BUFFER, q);
        gl.enableVertexAttribArray(orbitProgram.attributes.aQ);
        gl.vertexAttribIPointer(orbitProgram.attributes.aQ, 3, gl.INT, 0, 0);
        gl.bindVertexArray(null);
        let aAu = 0;
        for (let i = 0; i < count; i++) aAu = Math.max(aAu, Math.hypot(au[i * 3], au[i * 3 + 1], au[i * 3 + 2]));
        orbits.push({ id, vao, buffer, count, aAu });
        bytes += q.byteLength;
      }
    },

    prepare(fs) {
      drawn = 0;
      /** @type {Map<string, number>} */
      const orbitAlpha = new Map();
      if (state) {
        for (const o of orbits) {
          // Its size at the camera's own scale (radius against the focus distance): judged from the eye's distance
          // to the Sun, an orbit the eye sits on would pass for small while it cuts the view as a straight line.
          const px = sizePx(fs, o.aAu * AU_M, 1);
          const a = sizeWindowAlpha(px, ORBIT_WINDOW) * ORBIT_ALPHA;
          if (a > 0) orbitAlpha.set(o.id, a);
        }
      }
      prepared = { fs, orbitAlpha };
      return { want: 0, bytes: bytes + ringBytes };
    },

    opaque(fs, pass) {
      if (prepared?.fs !== fs || !state) return;
      const sun = state.positionsM.sun;
      const u = bodyProgram.uniforms;
      gl.useProgram(bodyProgram.handle);
      renderer.bindFrame(bodyProgram, fs);
      gl.bindVertexArray(sphereVao);
      // The rings' profile on its own unit, for Saturn's globe (uRings says which body takes it).
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, ringProfile);
      gl.uniform1i(u.uRingProfile, 1);
      for (const b of BODIES) {
        const at = state.positionsM[b.id];
        if (!at) continue;
        const aKm = b.equatorialRadiusKm ?? b.radiusKm;
        renderer.bindLocal(bodyProgram, fs, at, aKm * M_PER_KM);
        gl.uniform3f(u.uShape, 1, 1, (b.polarRadiusKm ?? aKm) / aKm);
        gl.uniform1f(u.uRings, b.id === 'saturn' ? 1 : 0);
        const giant = GIANT_IDS.includes(b.id);
        gl.uniform1f(u.uGiant, giant ? 1 : 0);
        gl.uniform1f(u.uFill, giant && !realOnly ? 1 : 0);
        gl.uniform1f(u.uPolarFlat, (aKm / (b.polarRadiusKm ?? aKm)) ** 2);
        if (b.id === 'saturn') gl.uniform2f(u.uRingRange, RING_INNER_KM / aKm, RING_OUTER_KM / aKm);
        const d = [sun[0] - at[0], sun[1] - at[1], sun[2] - at[2]], n = Math.hypot(...d) || 1;
        gl.uniform3f(u.uSunDir, d[0] / n, d[1] / n, d[2] / n);
        gl.uniform3fv(u.uTint, b.tint);
        gl.uniform1f(u.uGlow, b.kind === 'star' ? 1 : 0);
        gl.uniformMatrix3fv(u.uBodyRot, false, state.rotations?.[b.id] ?? IDENTITY);
        const picture = pictures.get(b.id);
        gl.uniform1f(u.uMapped, picture ? 1 : 0);
        if (picture) {
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, picture);
          gl.uniform1i(u.uMap, 0);
        }
        gl.drawElements(gl.TRIANGLES, sphereIndexCount, gl.UNSIGNED_SHORT, 0);
        // A depth-only pass draws nothing visible: only the visible pass counts.
        if (!pass.depthOnly) drawn++;
      }
    },

    lines(fs) {
      if (prepared?.fs !== fs || !prepared.orbitAlpha.size) return;
      gl.useProgram(orbitProgram.handle);
      renderer.bindFrame(orbitProgram, fs);
      renderer.bindLattice(orbitProgram, fs, fs.origins.heliocentre, ORBIT_STEP_M);
      for (const o of orbits) {
        const a = prepared.orbitAlpha.get(o.id);
        if (!a) continue;
        gl.uniform4f(orbitProgram.uniforms.uColour, ORBIT_COLOUR[0], ORBIT_COLOUR[1], ORBIT_COLOUR[2], a);
        gl.bindVertexArray(o.vao);
        gl.drawArrays(gl.LINE_LOOP, 0, o.count);
      }
    },

    /** Where a body is on screen in the last prepared frame (for tests and markers). @param {string} id */
    screenOf(id) {
      const at = state?.positionsM[id];
      return at && prepared ? project(prepared.fs, at) : null;
    },

    dispose() {
      freeOrbits();
      for (const t of pictures.values()) renderer.free(t);
      pictures.clear();
      if (ringProfile) renderer.free(ringProfile);
      ringProfile = null;
      for (const o of [...owned, sphereVao, bodyProgram, orbitProgram]) renderer.free(o);
      owned.length = 0;
      prepared = null;
    },

    stats: () => ({ state: state ? 'ready' : 'empty', resident: state ? BODIES.length : 0, drawn, bytes: bytes + ringBytes })
  };
}
