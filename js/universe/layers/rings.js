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
//   C ring          74,658 to  91,975     NSSDC fact sheet
//   B ring          91,975 to 117,507     NSSDC fact sheet
//   Cassini Div.   117,507 to 122,340     NSSDC fact sheet
//   A ring         122,340 to 136,780     NSSDC fact sheet
//   Encke gap      inner edge 133,410 (NSSDC page, run 47479780237); 325 km wide TO VERIFY
//   F ring         inner edge 139,826 (NSSDC page); 30 km wide (the low end of the sheet's 30 to 500 km) TO VERIFY
// The named gaps the owner asked for, TO VERIFY ON THE RUNNER the same way
// (the same check covers them; one the NSSDC page does not give fails it and
// must go, and the gap with it):
//   Colombo gap    inner edge 77,871 (NSSDC page); 150 km wide TO VERIFY
//   Maxwell gap    inner edge 87,491 (NSSDC page); 270 km wide TO VERIFY
//   Huygens gap    inner edge 117,507 (the B ring's outer edge; TO VERIFY as the gap's own row); 285 km wide (low end of 285 to 440) TO VERIFY
//   Keeler gap     inner edge 136,487 (NSSDC page); 35 km wide TO VERIFY
// The optical depths, the ringlet structure inside each region and the
// colours (ILLUSTRATIVE_PROFILE, ringletModulation) are NOT measured: they
// only make each region read as itself, at the resolution of a photograph.
// The real radial profile, a Cassini occultation from the PDS Ring-Moon
// Systems Node, is made by tools/universe/builders/rings.py
// (RING_PROFILE_FORMAT, its json says so in RINGS_PROFILE_LAYER's meta entry)
// and replaces this one through setProfile() once it is published.
//
// HOW BRIGHT (shaders/rings.js): Chandrasekhar's single scattering in a
// layer of particles, each a Lambert sphere (ringPhase: no free parameter),
// with an opposition surge (RING_OPPOSITION, ILLUSTRATIVE). The particles'
// albedo is the profile's colour times one gain, RING_GAIN, set (not
// measured) so that the B ring seen at zero phase reads as bright as the
// centre of Saturn's globe, as it does in photographs: the effective albedo
// stands in for the multiple scattering this model leaves out. Version 1
// had no phase function and no gain, so the lit rings came out at about
// half the globe's brightness.
//
// NEAR THE CAMERA (SIMULATED): below the profile's own texel, the shader adds
// finer ringlets and, closer still, clumps of particles stretched along the
// orbit (like the A ring's self-gravity wakes), each faded in by the pixel's
// footprint. Their placement is noise, not data: RINGS_DETAIL_NOTE says so.

import { RING_VERTEX, RING_FRAGMENT, RING_OPPOSITION } from '../shaders/rings.js';
import { bodyById } from '../bodies.js';
import { M_PER_KM } from '../units.js';

/** @typedef {import('../../types/map-engine.js').Layer} Layer */
/** @typedef {import('../../types/map-engine.js').Renderer} Renderer */
/** @typedef {import('../../types/map-engine.js').Program} Program */
/** @typedef {import('../../types/map-engine.js').FrameState} FrameState */
/** @typedef {import('./bodies.js').SolarSystemState} SolarSystemState */

/** What the card says of the rings (the bodies' "size and position real; surface not drawn"). */
export const RINGS_CARD_NOTE = 'Rings: shape and position real; brightness profile illustrative.';
/** What the card says once rings.py's measured profile is drawn (its colour is still illustrative). */
export const RINGS_CARD_NOTE_MEASURED = 'Rings: shape, position and optical depth real (Cassini occultation); colour illustrative.';
/** The detail near the camera, whatever the profile. */
export const RINGS_DETAIL_NOTE = 'Close up, the fine ringlets and particle clumps are simulated.';

/** The meta.json image layer of rings.py's profile (the scene hands it to setProfile). */
export const RINGS_PROFILE_LAYER = 'saturn_rings';

/** The ring boundaries and named gaps, km from Saturn's centre (sources in the header). */
export const RING_BOUNDARIES_KM = Object.freeze({
  dInner: 66900, dOuter: 74510,
  cInner: 74658, cOuter: 91975,
  bInner: 91975, bOuter: 117507,
  cassiniInner: 117507, cassiniOuter: 122340,
  aInner: 122340, aOuter: 136780,
  // The gaps and the F ring as the NSSDC fact sheet lists them: INNER EDGE radius + width. The inner edges
  // are the page's numbers (run 47479780237); Huygens' 117507 is the B ring's outer edge, TO VERIFY as the
  // gap's own row. The widths could not be read from that log: TO VERIFY ON A RUNNER (rings.py --check-boundaries).
  enckeInner: 133410, enckeWidth: 325,
  fInner: 139826, fWidth: 30,
  colomboInner: 77871, colomboWidth: 150,
  maxwellInner: 87491, maxwellWidth: 270,
  huygensInner: 117507, huygensWidth: 285,
  keelerInner: 136487, keelerWidth: 35
});
const K = RING_BOUNDARIES_KM;
/** The profile's radial range, km: the D ring's inner edge to the F ring's outer edge. Texel i covers [i, i+1] / width of it. */
export const RING_INNER_KM = K.dInner;
export const RING_OUTER_KM = K.fInner + K.fWidth;

/** The named gaps, [inner, outer] km: empty in the illustrative profile. */
export const RING_GAPS = Object.freeze(['encke', 'colombo', 'maxwell', 'huygens', 'keeler'].map((g) => {
  const a = /** @type {Record<string, number>} */ (K)[`${g}Inner`], w = /** @type {Record<string, number>} */ (K)[`${g}Width`];
  return Object.freeze({ name: g, fromKm: a, toKm: a + w });
}));

/**
 * ILLUSTRATIVE, NOT MEASURED: each region's mean normal optical depth, the
 * strength and kind of the ringlet structure laid over it (ringletModulation)
 * and its linear colour (C ring and Cassini Division grey, B and A tan), so
 * that the regions read as themselves until the real profile replaces it.
 * Ordered by radius; the gaps are cut out of them.
 * @type {ReadonlyArray<{name: string, fromKm: number, toKm: number, tau: number, structure: number, ramp: number, colour: readonly number[]}>}
 */
export const ILLUSTRATIVE_PROFILE = Object.freeze([
  { name: 'D', fromKm: K.dInner, toKm: K.dOuter, tau: 0.01, structure: 0.6, ramp: 0, colour: [0.46, 0.45, 0.44] },
  { name: 'C', fromKm: K.cInner, toKm: K.cOuter, tau: 0.1, structure: 0.7, ramp: 0, colour: [0.50, 0.49, 0.48] },
  { name: 'B', fromKm: K.bInner, toKm: K.bOuter, tau: 2.6, structure: 0.75, ramp: 0, colour: [0.93, 0.80, 0.60] },
  { name: 'Cassini Division', fromKm: K.cassiniInner, toKm: K.cassiniOuter, tau: 0.12, structure: 0.6, ramp: 1, colour: [0.56, 0.55, 0.54] },
  { name: 'A', fromKm: K.aInner, toKm: K.aOuter, tau: 0.6, structure: 0.35, ramp: 0, colour: [0.86, 0.76, 0.61] },
  { name: 'F', fromKm: K.fInner, toKm: K.fInner + K.fWidth, tau: 0.3, structure: 0, ramp: 0, colour: [0.80, 0.80, 0.80] }
].map((r) => Object.freeze(r)));

/**
 * The profile texture's format, the same for the built-in one and the PNG
 * rings.py writes: one row of `width` RGBA8 texels over [RING_INNER_KM,
 * RING_OUTER_KM]; rgb the linear colour, a = 1 - exp(-tau) (the fraction of
 * light a ring stops at normal incidence).
 */
export const RING_PROFILE_FORMAT = 'one row, RGBA8, linear colour + (1 - exp(-normal optical depth)), D inner edge to F outer edge';
/** About 9 km a texel: the Keeler gap is four texels, the Encke gap 36. */
export const ILLUSTRATIVE_WIDTH = 8192;

/** The illustrative region at a radius, or null in a gap or between rings. @param {number} rKm */
export function regionAt(rKm) {
  if (RING_GAPS.some((g) => rKm >= g.fromKm && rKm < g.toKm)) return null;
  return ILLUSTRATIVE_PROFILE.find((r) => rKm >= r.fromKm && rKm < r.toKm) ?? null;
}

// A smooth 1-D value noise in [-1, 1], one value per integer cell (a fixed hash: the same rings every time).
/** @param {number} i */
const hash1 = (i) => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return 2 * (s - Math.floor(s)) - 1; };
/** @param {number} x */
function noise1(x) {
  const i = Math.floor(x), f = x - i, w = f * f * (3 - 2 * f);
  return hash1(i) * (1 - w) + hash1(i + 1) * w;
}
/** ILLUSTRATIVE ringlet wavelengths, km, and their weights: the structure of a photograph's resolution and finer. */
const RINGLET_OCTAVES = Object.freeze([[2400, 0.9], [800, 0.8], [260, 0.7], [90, 0.5], [30, 0.35]]);

/**
 * ILLUSTRATIVE, NOT MEASURED: the factor on a region's mean optical depth at a
 * radius, from noise (no ringlet here is at a real radius): `structure` sets
 * how strongly it varies (the B ring's irregular bands, the C ring's
 * plateaus, a smooth A ring), `ramp` a rise across the region (the Cassini
 * Division's outer ramp). A log-normal factor whose mean is about 1, so the
 * region keeps its mean depth.
 * @param {number} rKm
 * @param {{fromKm: number, toKm: number, structure: number, ramp: number}} region
 */
export function ringletModulation(rKm, region) {
  let n = 0, norm = 0;
  for (const [lambda, w] of RINGLET_OCTAVES) { n += w * noise1(rKm / lambda + lambda); norm += w * w; }
  n /= Math.sqrt(norm);   // about unit variance
  const s = region.structure * 1.1, x = (rKm - region.fromKm) / (region.toKm - region.fromKm);
  const ramp = region.ramp ? 0.3 + 1.4 * x : 1;
  return ramp * Math.exp(s * n - s * s * 0.17);
}

/**
 * The illustrative profile as texels, each the average over its own radial
 * span (16 samples): a 30 km F ring in a 9 km texel is whole, a 35 km gap
 * four empty texels, and anything narrower a fainter texel, not a missing
 * one. Opacity is averaged as transmission; colour is weighted by the opacity
 * that carries it, and leans tan where a ringlet is denser (ILLUSTRATIVE).
 * @param {number} [width]
 * @returns {Uint8Array} width x 4
 */
export function illustrativeProfile(width = ILLUSTRATIVE_WIDTH) {
  const out = new Uint8Array(width * 4), S = 16, span = RING_OUTER_KM - RING_INNER_KM;
  for (let i = 0; i < width; i++) {
    let a = 0, r = 0, g = 0, b = 0;
    for (let s = 0; s < S; s++) {
      const rKm = RING_INNER_KM + (i + (s + 0.5) / S) / width * span, region = regionAt(rKm);
      if (!region) continue;
      const m = ringletModulation(rKm, region), op = 1 - Math.exp(-region.tau * m);
      // Denser ringlets a little brighter and redder (ILLUSTRATIVE), so the bands read on the lit face where tau saturates.
      const lm = Math.log(m), tan = Math.max(-0.08, Math.min(0.08, 0.05 * lm)), alb = Math.max(0.7, Math.min(1.12, 1 + 0.2 * lm));
      a += op; r += op * region.colour[0] * alb * (1 + tan); g += op * region.colour[1] * alb; b += op * region.colour[2] * alb * (1 - tan);
    }
    out.set(a > 0 ? [r / a, g / a, b / a, a / S].map((v) => Math.round(Math.min(1, v) * 255)) : [0, 0, 0, 0], i * 4);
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
 * The geometric part of single scattering in a layer of normal optical depth
 * tau (shaders/rings.js): on the Sun's side mu0/(mu0+mu) (1 - exp(-tau(1/mu0
 * + 1/mu))), on the other mu0/(mu0-mu) (exp(-tau/mu0) - exp(-tau/mu)). mu0
 * and mu are the signed sines of the Sun's and the eye's elevation above the
 * ring plane. Times albedo x phase / 4 it is the ring's I/F.
 * @param {number} tau @param {number} mu0 @param {number} mu
 */
export function ringScatter(tau, mu0, mu) {
  const m0 = Math.max(Math.abs(mu0), 1e-4), m = Math.max(Math.abs(mu), 1e-4);
  if (mu0 * mu >= 0) return Math.abs(mu0) / (m0 + m) * (1 - Math.exp(-tau * (1 / m0 + 1 / m)));
  if (Math.abs(m0 - m) > 1e-3) return Math.abs(mu0) / (m0 - m) * (Math.exp(-tau / m0) - Math.exp(-tau / m));
  return tau / m0 * Math.exp(-tau / m0);
}

/**
 * The phase function of a Lambert sphere (normalised to 1 over the sphere of
 * directions, 8/3 at zero phase): a ring particle seen at phase angle alpha
 * (between the Sun and the eye from the particle). Full from behind the
 * Sun, a crescent seen through the rings from the far side.
 * @param {number} cosAlpha
 */
export function ringPhase(cosAlpha) {
  const c = Math.max(-1, Math.min(1, cosAlpha)), a = Math.acos(c);
  return 8 / (3 * Math.PI) * (Math.sqrt(1 - c * c) + (Math.PI - a) * c);
}

export { RING_OPPOSITION };
/** @param {number} cosAlpha */
export function ringOpposition(cosAlpha) {
  return 1 + RING_OPPOSITION.amplitude * Math.exp(-Math.acos(Math.max(-1, Math.min(1, cosAlpha))) / RING_OPPOSITION.widthRad);
}

const luminance = (/** @type {readonly number[]} */ c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const SATURN = /** @type {import('../bodies.js').Body} */ (bodyById('saturn'));
const B_RING = /** @type {typeof ILLUSTRATIVE_PROFILE[number]} */ (ILLUSTRATIVE_PROFILE.find((r) => r.name === 'B'));
/**
 * The particles' albedo is the profile colour times this (CHOSEN, not
 * measured; see the header): the thick B ring at zero phase, without the
 * surge, then reads as bright as Saturn's globe facing the Sun (its tint,
 * shaders/bodies.js). The same for any Sun elevation: thick, at zero phase,
 * mu0/(mu0+mu) is 1/2.
 */
export const RING_GAIN = luminance(SATURN.tint) / (luminance(B_RING.colour) * ringPhase(1) / 4 * 0.5);

/**
 * The light a ring sends toward the eye per unit of its colour, in the
 * globe's units (shaders/rings.js): gain x phase / 4 x geometry, with the
 * surge on the lit face. Before the shadow and the night trace.
 * @param {number} tau @param {number} mu0 @param {number} mu @param {number} cosAlpha
 */
export function ringLight(tau, mu0, mu, cosAlpha) {
  const lit = mu0 * mu >= 0;
  return RING_GAIN * ringPhase(cosAlpha) / 4 * ringScatter(tau, mu0, mu) * (lit ? ringOpposition(cosAlpha) : 1);
}

/**
 * The rings' shadow on Saturn's globe (shaders/bodies.js ringShadow, in
 * float64): the fraction of sunlight reaching a point of the globe through
 * the rings, exp(-tau / |mu0|) at the radius where the ray toward the Sun
 * crosses the ring plane; 1 where it does not cross it outside the globe.
 * @param {readonly number[]} p  the point, body frame, units of a
 * @param {readonly number[]} sun  unit vector toward the Sun, body frame
 * @param {Uint8Array} level  a profile level
 * @param {number} aKm  Saturn's equatorial radius
 */
export function ringShadowOnGlobe(p, sun, level, aKm) {
  if (Math.abs(sun[2]) < 1e-6) return 1;
  const t = -p[2] / sun[2];
  if (t <= 0) return 1;
  const r = Math.hypot(p[0] + t * sun[0], p[1] + t * sun[1]) * aKm;
  return Math.exp(-tauAt(level, r) / Math.abs(sun[2]));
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

/**
 * Whether a meta.json entry describes a profile this layer can draw: rings.py's
 * format, over this layer's range, measured (not simulated). Anything else
 * leaves the built-in one, and its "illustrative" card, in place.
 * @param {any} meta
 */
export function acceptProfileMeta(meta) {
  return !!meta && meta.format === RING_PROFILE_FORMAT && meta.simulated === false
    && Math.abs(meta.inner_km - RING_INNER_KM) < 0.5 && Math.abs(meta.outer_km - RING_OUTER_KM) < 0.5
    && Number.isInteger(meta.width) && meta.width >= 256;
}

/**
 * A profile texture (TEXTURE_2D, one row, mipmapped, clamped) from the
 * built-in texels or an image in RING_PROFILE_FORMAT. Also used by the bodies
 * layer for the rings' shadow on the globe.
 * @param {Renderer} renderer
 * @param {Uint8Array | TexImageSource} source
 * @returns {{texture: WebGLTexture, bytes: number}}
 */
export function profileTexture(renderer, source) {
  const gl = renderer.gl, t = renderer.texture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  let bytes;
  if (source instanceof Uint8Array) {
    // The built-in profile, with the mip chain made here (opacity-weighted colour).
    const mips = profileMips(source);
    mips.forEach((m, level) => gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA, m.length / 4, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, m));
    bytes = mips.reduce((n, m) => n + m.length, 0);
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    bytes = Math.round(/** @type {{width: number}} */ (/** @type {unknown} */ (source)).width * 4 * 2);
  }
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return { texture: t, bytes };
}

/** @returns {Layer & {setState: (state: SolarSystemState) => void, setProfile: (image: TexImageSource, meta?: any) => boolean,
 *            illustrative: () => boolean, cardNote: () => string}} */
export function createRingsLayer() {
  const saturn = SATURN;
  const sunRadiusM = /** @type {import('../bodies.js').Body} */ (bodyById('sun')).radiusKm * M_PER_KM;
  const aKm = saturn.equatorialRadiusKm, aM = aKm * M_PER_KM, flat = saturn.polarRadiusKm / aKm;
  const innerA = RING_INNER_KM / aKm, outerA = RING_OUTER_KM / aKm;
  /** @type {Renderer} */ let renderer;
  /** @type {WebGL2RenderingContext} */ let gl;
  /** @type {Program} */ let program;
  /** @type {WebGLVertexArrayObject} */ let vao;
  /** @type {WebGLTexture | null} */ let profile = null;
  /** @type {WebGLBuffer[]} */ const owned = [];
  let indexCount = 0, bytes = 0, profileBytes = 0, drawn = 0, builtIn = true;
  /** @type {SolarSystemState | null} */ let state = null;
  /** @type {FrameState | null} */ let prepared = null;

  /** @param {Uint8Array | TexImageSource} source */
  function newProfile(source) {
    if (profile) renderer.free(profile);
    const made = profileTexture(renderer, source);
    profile = made.texture;
    profileBytes = made.bytes;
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
      builtIn = true;
      newProfile(illustrativeProfile());
    },

    /**
     * The real radial profile (rings.py's PNG, RING_PROFILE_FORMAT), replacing the illustrative one. With
     * `meta` (its meta.json entry) it is taken only if acceptProfileMeta says so; returns whether it was.
     */
    setProfile(image, meta) {
      if (!renderer || (meta !== undefined && !acceptProfileMeta(meta))) return false;
      builtIn = false;
      newProfile(image);
      return true;
    },

    /** Whether the profile drawn is the built-in illustrative one. */
    illustrative: () => builtIn,

    /** The card's line for the rings as drawn now. */
    cardNote: () => `${builtIn ? RINGS_CARD_NOTE : RINGS_CARD_NOTE_MEASURED} ${RINGS_DETAIL_NOTE}`,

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
      gl.uniform1f(u.uGain, RING_GAIN);
      gl.uniform1f(u.uAKm, aKm);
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
