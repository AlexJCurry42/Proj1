// Map of the universe: Saturn's rings.
//
// An annulus in Saturn's equator plane (its IAU body frame, solarsystem.js
// rotations.saturn: +Z the spin pole), from the D ring's inner edge to the F
// ring, at Saturn's position at the app clock. Drawn in the blended "lines"
// pass, depth tested against the globe the bodies layer wrote (shaders/rings.js
// says how it is lit, how it hides what is behind it, and Saturn's shadow).
//
// SHAPE AND POSITION ARE REAL; THE BRIGHTNESS PROFILE IS ILLUSTRATIVE.
// The boundary radii below are from the NSSDC Saturnian Rings Fact Sheet
// (NASA Space Science Data Coordinated Archive, D. R. Williams,
// https://nssdc.gsfc.nasa.gov/planetary/factsheet/satringfact.html), every
// one compared with that page on a runner by
// `tools/universe/builders/rings.py --check-boundaries` (TO VERIFY ON THE
// RUNNER: not yet run; a number the page does not give fails the check and
// must go). In km from Saturn's centre:
//   D ring          66,900 to  74,510     NSSDC fact sheet
//   C ring          74,658 to  92,000     NSSDC fact sheet
//   B ring          92,000 to 117,580     NSSDC fact sheet
//   Cassini Div.   117,580 to 122,170     NSSDC fact sheet
//   A ring         122,170 to 136,775     NSSDC fact sheet
//   Encke gap      centre 133,589, 325 km wide   NSSDC fact sheet
//   F ring         centre 140,180, 30 km wide (the low end of the sheet's 30 to 500 km)   NSSDC fact sheet
// The optical depths and colours given to each region (ILLUSTRATIVE_PROFILE)
// are NOT measured values: they only make each region read as itself. The
// real radial profile, a Cassini occultation from the PDS Ring-Moon Systems
// Node, is made by tools/universe/builders/rings.py (RING_PROFILE_FORMAT) and
// replaces this one through setProfile() once it is published.
//
// Saturn's globe is drawn by the bodies layer as a sphere of its mean radius;
// the shadow here is cast by the true oblate spheroid (a, c). The rings'
// shadow on the globe is a later item.

import { RING_VERTEX, RING_FRAGMENT } from '../shaders/rings.js';
import { bodyById } from '../bodies.js';
import { M_PER_KM } from '../units.js';

/** @typedef {import('../../types/map-engine.js').Layer} Layer */
/** @typedef {import('../../types/map-engine.js').Renderer} Renderer */
/** @typedef {import('../../types/map-engine.js').Program} Program */
/** @typedef {import('../../types/map-engine.js').FrameState} FrameState */
/** @typedef {import('./bodies.js').SolarSystemState} SolarSystemState */

/** What the card says of the rings (the bodies' "size and position real; surface not drawn"). */
export const RINGS_CARD_NOTE = 'Rings: shape and position real; brightness profile illustrative.';

/** The main ring boundaries, km from Saturn's centre (sources in the header). */
export const RING_BOUNDARIES_KM = Object.freeze({
  dInner: 66900, dOuter: 74510,
  cInner: 74658, cOuter: 92000,
  bInner: 92000, bOuter: 117580,
  cassiniInner: 117580, cassiniOuter: 122170,
  aInner: 122170, aOuter: 136775,
  enckeCentre: 133589, enckeWidth: 325,
  fCentre: 140180, fWidth: 30
});
const K = RING_BOUNDARIES_KM;
/** The profile's radial range, km: the D ring's inner edge to the F ring's outer edge. Texel i covers [i, i+1] / width of it. */
export const RING_INNER_KM = K.dInner;
export const RING_OUTER_KM = K.fCentre + K.fWidth / 2;

/**
 * ILLUSTRATIVE, NOT MEASURED: a normal optical depth and a linear colour for
 * each region between the boundaries above, so that the regions read as
 * themselves until the real profile replaces it. Ordered by radius.
 * @type {ReadonlyArray<{name: string, fromKm: number, toKm: number, tau: number, colour: readonly number[]}>}
 */
export const ILLUSTRATIVE_PROFILE = Object.freeze([
  { name: 'D', fromKm: K.dInner, toKm: K.dOuter, tau: 0.01, colour: [0.45, 0.43, 0.40] },
  { name: 'C', fromKm: K.cInner, toKm: K.cOuter, tau: 0.1, colour: [0.50, 0.46, 0.41] },
  { name: 'B', fromKm: K.bInner, toKm: K.bOuter, tau: 1.8, colour: [0.86, 0.78, 0.65] },
  { name: 'Cassini Division', fromKm: K.cassiniInner, toKm: K.cassiniOuter, tau: 0.12, colour: [0.52, 0.50, 0.47] },
  { name: 'A', fromKm: K.aInner, toKm: K.enckeCentre - K.enckeWidth / 2, tau: 0.6, colour: [0.78, 0.73, 0.64] },
  { name: 'A (outside the Encke gap)', fromKm: K.enckeCentre + K.enckeWidth / 2, toKm: K.aOuter, tau: 0.6, colour: [0.78, 0.73, 0.64] },
  { name: 'F', fromKm: K.fCentre - K.fWidth / 2, toKm: K.fCentre + K.fWidth / 2, tau: 0.3, colour: [0.80, 0.80, 0.80] }
].map((r) => Object.freeze(r)));

/**
 * The profile texture's format, the same for the built-in one and the PNG
 * rings.py writes: one row of `width` RGBA8 texels over [RING_INNER_KM,
 * RING_OUTER_KM]; rgb the linear colour, a = 1 - exp(-tau) (the fraction of
 * light a ring stops at normal incidence).
 */
export const RING_PROFILE_FORMAT = 'one row, RGBA8, linear colour + (1 - exp(-normal optical depth)), D inner edge to F outer edge';
export const ILLUSTRATIVE_WIDTH = 1024;

/** The illustrative region at a radius, or null in a gap. @param {number} rKm */
export function regionAt(rKm) {
  return ILLUSTRATIVE_PROFILE.find((r) => rKm >= r.fromKm && rKm < r.toKm) ?? null;
}

/**
 * The illustrative profile as texels, each the average over its own radial
 * span (16 samples): a 30 km F ring in a 72 km texel is a fainter texel, not
 * a missing one. Opacity is averaged as transmission; colour is weighted by
 * the opacity that carries it.
 * @param {number} [width]
 * @returns {Uint8Array} width x 4
 */
export function illustrativeProfile(width = ILLUSTRATIVE_WIDTH) {
  const out = new Uint8Array(width * 4), S = 16, span = RING_OUTER_KM - RING_INNER_KM;
  for (let i = 0; i < width; i++) {
    let a = 0, r = 0, g = 0, b = 0;
    for (let s = 0; s < S; s++) {
      const region = regionAt(RING_INNER_KM + (i + (s + 0.5) / S) / width * span);
      if (!region) continue;
      const op = 1 - Math.exp(-region.tau);
      a += op; r += op * region.colour[0]; g += op * region.colour[1]; b += op * region.colour[2];
    }
    out.set(a > 0 ? [r / a, g / a, b / a, a / S].map((v) => Math.round(v * 255)) : [0, 0, 0, 0], i * 4);
  }
  return out;
}

/**
 * The mip chain of a one-row profile, finest first, down to one texel: each
 * texel of a level is its two parents' average opacity and their colour
 * weighted by opacity. The GPU samples the level the pixel's footprint asks
 * for, so the rings never band or shimmer from afar.
 * @param {Uint8Array} level0  width x 4
 * @returns {Uint8Array[]}
 */
export function profileMips(level0) {
  const levels = [level0];
  for (let prev = level0; prev.length > 4;) {
    const w = prev.length / 8, next = new Uint8Array(w * 4);
    for (let i = 0; i < w; i++) {
      const p = prev.subarray(i * 8, i * 8 + 8), a0 = p[3], a1 = p[7], a = a0 + a1;
      for (let c = 0; c < 3; c++) next[i * 4 + c] = Math.round(a > 0 ? (p[c] * a0 + p[4 + c] * a1) / a : (p[c] + p[4 + c]) / 2);
      next[i * 4 + 3] = Math.round(a / 2);
    }
    levels.push(next);
    prev = next;
  }
  return levels;
}

/** Normal optical depth at a radius from a profile level (nearest texel): -ln(1 - a). @param {Uint8Array} level @param {number} rKm */
export function tauAt(level, rKm) {
  const w = level.length / 4, u = (rKm - RING_INNER_KM) / (RING_OUTER_KM - RING_INNER_KM);
  if (!(u >= 0 && u <= 1)) return 0;
  const a = level[Math.min(w - 1, Math.floor(u * w)) * 4 + 3] / 255;
  return Math.max(0, -Math.log(Math.max(1 - a, 1 / 255)));
}

/** The ring plane's normal in the world: Saturn's spin pole, column 3 of its body -> world mat3 (column-major). @param {readonly number[]} rot */
export const ringNormal = (rot) => [rot[6], rot[7], rot[8]];

/** A world vector in a body frame (the transpose of the column-major body -> world mat3). @param {readonly number[]} rot @param {readonly number[]} v */
export const toBody = (rot, v) => [0, 1, 2].map((i) => rot[3 * i] * v[0] + rot[3 * i + 1] * v[1] + rot[3 * i + 2] * v[2]);

/**
 * Sunlight reaching a ring point past the oblate globe (shaders/rings.js
 * shadowLight, in float64): 1 lit, 0 in the shadow, a smooth edge `soft`
 * wide (stretched units of a).
 * @param {number} x @param {number} y  the ring point, body frame, units of the equatorial radius a
 * @param {readonly number[]} sun  unit vector toward the Sun, body frame
 * @param {number} flat  c / a (1: a sphere of radius a)
 * @param {number} [soft]
 */
export function shadowLight(x, y, sun, flat, soft = 1e-5) {
  const sx = sun[0], sy = sun[1], sz = sun[2] / flat;
  const ss = sx * sx + sy * sy + sz * sz, b = x * sx + y * sy;
  const t = -b / ss, miss = Math.sqrt(Math.max(x * x + y * y - b * b / ss, 0));
  if (t <= 0) return 1;
  const e = Math.min(1, Math.max(0, (miss - (1 - soft)) / (2 * soft)));
  return e * e * (3 - 2 * e);
}

/**
 * The light a ring scatters toward the eye per unit colour (shaders/rings.js):
 * single scattering in a layer of normal optical depth tau. mu0 and mu are
 * the signed sines of the Sun's and the eye's elevation above the ring plane.
 * @param {number} tau @param {number} mu0 @param {number} mu
 */
export function ringScatter(tau, mu0, mu) {
  const m0 = Math.max(Math.abs(mu0), 1e-4), m = Math.max(Math.abs(mu), 1e-4);
  if (mu0 * mu >= 0) return Math.abs(mu0) / (m0 + m) * (1 - Math.exp(-tau * (1 / m0 + 1 / m)));
  if (Math.abs(m0 - m) > 1e-3) return Math.abs(mu0) / (m0 - m) * (Math.exp(-tau / m0) - Math.exp(-tau / m));
  return tau / m0 * Math.exp(-tau / m0);
}

const SEGMENTS = 512;

/**
 * The annulus mesh, units of a: inner vertices on the inner radius, outer ones far enough out that every chord clears the outer radius.
 * @param {number} innerA @param {number} outerA @param {number} [segments]
 */
export function ringMesh(innerA, outerA, segments = SEGMENTS) {
  const positions = new Float32Array((segments + 1) * 4), indices = new Uint16Array(segments * 6);
  const out = outerA / Math.cos(Math.PI / segments);
  for (let i = 0; i <= segments; i++) {
    const th = i / segments * 2 * Math.PI, c = Math.cos(th), s = Math.sin(th);
    positions.set([innerA * c, innerA * s, out * c, out * s], i * 4);
  }
  for (let i = 0; i < segments; i++) indices.set([2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2], i * 6);
  return { positions, indices };
}

/** @returns {Layer & {setState: (state: SolarSystemState) => void, setProfile: (image: TexImageSource) => void, illustrative: () => boolean}} */
export function createRingsLayer() {
  const saturn = /** @type {import('../bodies.js').Body} */ (bodyById('saturn'));
  const sunRadiusM = /** @type {import('../bodies.js').Body} */ (bodyById('sun')).radiusKm * M_PER_KM;
  const aM = saturn.equatorialRadiusKm * M_PER_KM, flat = saturn.polarRadiusKm / saturn.equatorialRadiusKm;
  const innerA = RING_INNER_KM / saturn.equatorialRadiusKm, outerA = RING_OUTER_KM / saturn.equatorialRadiusKm;
  /** @type {Renderer} */ let renderer;
  /** @type {WebGL2RenderingContext} */ let gl;
  /** @type {Program} */ let program;
  /** @type {WebGLVertexArrayObject} */ let vao;
  /** @type {WebGLTexture | null} */ let profile = null;
  /** @type {WebGLBuffer[]} */ const owned = [];
  let indexCount = 0, bytes = 0, profileBytes = 0, drawn = 0, builtIn = true;
  /** @type {SolarSystemState | null} */ let state = null;
  /** @type {FrameState | null} */ let prepared = null;

  /** @param {(t: WebGLTexture) => number} upload */
  function newProfile(upload) {
    if (profile) renderer.free(profile);
    const t = renderer.texture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    profileBytes = upload(t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    profile = t;
  }

  return {
    id: 'rings',

    init(r) {
      renderer = r;
      gl = r.gl;
      program = r.program(RING_VERTEX, RING_FRAGMENT);
      const mesh = ringMesh(innerA, outerA);
      vao = r.vertexArray();
      gl.bindVertexArray(vao);
      const positions = r.buffer(gl.ARRAY_BUFFER, mesh.positions);
      gl.enableVertexAttribArray(program.attributes.aPos);
      gl.vertexAttribPointer(program.attributes.aPos, 2, gl.FLOAT, false, 0, 0);
      const indices = r.buffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
      gl.bindVertexArray(null);
      owned.push(positions, indices);
      indexCount = mesh.indices.length;
      bytes = mesh.positions.byteLength + mesh.indices.byteLength;
      // The built-in, illustrative profile, with the mip chain made here (opacity-weighted colour).
      builtIn = true;
      newProfile(() => {
        const mips = profileMips(illustrativeProfile());
        mips.forEach((m, level) => gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA, m.length / 4, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, m));
        return mips.reduce((n, m) => n + m.length, 0);
      });
    },

    /** The real radial profile (rings.py's PNG, RING_PROFILE_FORMAT), replacing the illustrative one. */
    setProfile(image) {
      if (!renderer) return;
      builtIn = false;
      newProfile(() => {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.generateMipmap(gl.TEXTURE_2D);
        return Math.round(/** @type {{width: number}} */ (/** @type {unknown} */ (image)).width * 4 * 4 / 3);
      });
    },

    /** Whether the profile drawn is the built-in illustrative one. */
    illustrative: () => builtIn,

    /** Saturn's place, frame and the Sun's place at the app clock (solarsystem.js solarSystemAt). */
    setState(next) { state = next; },

    prepare(fs) {
      drawn = 0;
      prepared = fs;
      return { want: 0, bytes: bytes + profileBytes };
    },

    lines(fs) {
      const at = state?.positionsM.saturn, sun = state?.positionsM.sun, rot = state?.rotations?.saturn;
      if (prepared !== fs || !at || !sun || !rot || !profile) return;
      const toSun = [sun[0] - at[0], sun[1] - at[1], sun[2] - at[2]], sunDist = Math.hypot(...toSun);
      const sunBody = toBody(rot, toSun.map((x) => x / sunDist));
      const eyeBody = toBody(rot, [0, 1, 2].map((k) => (fs.eye[k] - at[k]) / aM));
      const u = program.uniforms;
      gl.useProgram(program.handle);
      renderer.bindFrame(program, fs);
      renderer.bindLocal(program, fs, at, aM);
      gl.uniformMatrix3fv(u.uBodyRot, false, rot);
      gl.uniform2f(u.uRange, innerA, outerA);
      gl.uniform3f(u.uSunBody, sunBody[0], sunBody[1], sunBody[2]);
      gl.uniform3f(u.uEyeBody, eyeBody[0], eyeBody[1], eyeBody[2]);
      gl.uniform1f(u.uFlat, flat);
      gl.uniform1f(u.uSunAngle, sunRadiusM / sunDist);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, profile);
      gl.uniform1i(u.uProfile, 0);
      gl.bindVertexArray(vao);
      // Premultiplied light (the shader's colour already carries its coverage); the pass's own blend after.
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      drawn = 1;
    },

    dispose() {
      if (profile) renderer.free(profile);
      profile = null;
      for (const o of [...owned, vao, program]) renderer.free(o);
      owned.length = 0;
      prepared = null;
    },

    stats: () => ({ state: state ? 'ready' : 'empty', resident: state ? 1 : 0, drawn, bytes: bytes + profileBytes })
  };
}
