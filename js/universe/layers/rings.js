// Map of the universe: Saturn's rings, and Uranus's (URANUS RINGS below; one
// draw per system, RING_SYSTEMS, each skipped while under RING_MIN_PX).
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
// Systems Node, is made by tools/universe/builders/rings.py and published as
// the image layer RINGS_PROFILE_LAYER (its meta.json entry's `profile` says
// RING_PROFILE_FORMAT and the range: ringProfileMeta). The scene fetches it
// once Saturn is approached (RINGS_PROFILE_APPROACH_PX; never at first open)
// and hands it to setProfile() here and to the bodies layer's
// setRingProfile() (the shadow on the globe), so both draw the same profile;
// the card then says RINGS_CARD_NOTE_MEASURED (its colour stays illustrative).
// No layer, or an entry that does not match: this illustrative one stays.
//
// "REAL DATA ONLY" (setRealOnly): the simulated close-up detail below is not
// drawn and the card says so; the profile drawn stays (the measured one is
// real; the illustrative one, flagged on the card, until it is published).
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
//
// SHADOWS BOTH WAYS (BODIES-PLAN 13), at the app clock's Sun, on the oblate
// globe (c/a from bodies.js), soft by the Sun's own angular radius: at Saturn
// (9.5 AU) the Sun is 695,700 km / 1.43e9 km = 4.9e-4 rad (1.7 arcmin) in
// radius (the layer works it out each frame from the real distance), so a
// shadow edge cast from d km away is blurred over 2 x d x 4.9e-4 km (about
// 120 km across the rings behind the globe, 60 to 140 km on the globe):
//  * the globe's shadow on the rings: shaders/rings.js shadowLight (twin:
//    shadowLight + globePenumbra here), the penumbra from the true distance
//    along the ray to the globe (BODIES-PLAN 13 fix: it was the ray's
//    parameter, short by up to a factor c/a);
//  * the rings' shadow on the globe: shaders/bodies.js ringShadow (twin:
//    ringShadowOnGlobe, ringPenumbraU here): exp(-tau / |sin(Sun's
//    elevation)|) of the profile at the radius where the ray toward the Sun
//    crosses the ring plane, the profile read over the pixel's footprint or
//    the penumbra's radial width, whichever is wider (its mipmaps are box
//    filters): the B ring's shadow is dark, the Cassini Division's thin, the
//    edges soft. Through whatever profile is drawn: the illustrative one
//    until rings.py's measured one is published (setProfile/setRingProfile).
//
// URANUS'S RINGS (URANUS_RINGS below): the nine main narrow rings, each a
// circle at the radius and the mean width of the NSSDC Uranian Rings Fact
// Sheet (every number TO VERIFY ON A RUNNER: rings.py --check-uranus), in
// Uranus's equator plane (its IAU frame, solarsystem.js rotations.uranus: the
// pole 98 degrees from its orbit's), lit by the same single-scattering law as
// Saturn's, dark and neutral grey (particle albedo URANUS_RING_LOOK, to
// verify). Their profile is built here texel by texel as the exact share of
// each texel a ring covers, so a ring narrower than a texel or a pixel keeps
// its total light (the mipmaps average it, never sample it): no flicker, no
// ring missing from afar. No simulated detail on them. Not drawn: the
// eccentricities and inclinations (epsilon's width varies 20 to 96 km round
// it: drawn at its mean), the faint lambda and zeta rings, the dusty outer mu
// and nu rings (not in the fact sheet pinned here), their shadow on the globe.

import { RING_VERTEX, RING_FRAGMENT, RING_OPPOSITION } from '../shaders/rings.js';
import { bodyById } from '../bodies.js';
import { M_PER_KM } from '../units.js';
import { sizePx } from '../camera.js';
import { toHalf } from '../atmosphere.js';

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
/** The same under "Real data only", where that detail is not drawn. */
export const RINGS_DETAIL_NOTE_REAL_ONLY = 'The simulated close-up ringlets and particle clumps are left out (Real data only).';

/** What Uranus's card says of its rings. */
export const URANUS_RINGS_CARD_NOTE = 'Rings: the nine main rings drawn as circles at their published radii and mean widths ' +
  '(NSSDC fact sheet), dark grey as they are; their eccentricities, the faint dusty rings and ' +
  'the rings\' shadow on the globe are not drawn; their brightness is computed lighting.';

/** The meta.json image layer of rings.py's profile (the scene hands it to setProfile). */
export const RINGS_PROFILE_LAYER = 'saturn_rings';
/** The profile is fetched once Saturn's radius on screen reaches this (CSS px; the rings then span about 20 px): first open does not grow. */
export const RINGS_PROFILE_APPROACH_PX = 8;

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
 * The mip chain of a one-row profile (bytes, or floats 0..1), finest first, down to one texel: each
 * texel of a level is its two parents' average opacity and their colour
 * weighted by opacity. The GPU samples the level the pixel's footprint asks
 * for, so the rings never band or shimmer from afar.
 * @template {Uint8Array | Float32Array} T
 * @param {T} level0  width x 4
 * @returns {T[]}
 */
export function profileMips(level0) {
  /** @type {any[]} */ const levels = [level0];
  const float = level0 instanceof Float32Array, q = float ? (/** @type {number} */ x) => x : Math.round;
  for (let prev = /** @type {Uint8Array | Float32Array} */ (level0); prev.length > 4;) {
    const w = prev.length / 8, next = float ? new Float32Array(w * 4) : new Uint8Array(w * 4);
    for (let i = 0; i < w; i++) {
      const p = prev.subarray(i * 8, i * 8 + 8), a0 = p[3], a1 = p[7], a = a0 + a1;
      for (let c = 0; c < 3; c++) next[i * 4 + c] = q(a > 0 ? (p[c] * a0 + p[4 + c] * a1) / a : (p[c] + p[4 + c]) / 2);
      next[i * 4 + 3] = q(a / 2);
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

/**
 * The half width of the globe's penumbra on the rings at a ring point (shaders/rings.js shadowLight), in the
 * stretched units shadowLight's `miss` is in: the distance along the ray to the globe's limb times the Sun's
 * angular radius. 0 where the point is on the Sun's side of the globe.
 * @param {number} x @param {number} y  the ring point, body frame, units of a
 * @param {readonly number[]} sun  unit vector toward the Sun, body frame
 * @param {number} flat  c / a @param {number} sunAngle  the Sun's angular radius, radians
 */
export function globePenumbra(x, y, sun, flat, sunAngle) {
  const sx = sun[0], sy = sun[1], sz = sun[2] / flat, ss = sx * sx + sy * sy + sz * sz;
  const t = -(x * sx + y * sy) / ss;
  return t > 0 ? t * Math.sqrt(ss) * sunAngle : 0;
}

/**
 * The rings' penumbra on the globe as a width in the profile's coordinate u (shaders/bodies.js ringShadow): the
 * Sun's disc seen from the globe point, projected along the ray onto the ring plane, is an ellipse of semi-axes
 * d theta / |sin e| (toward the Sun's azimuth) and d theta (across), d the distance to the plane (units of a),
 * theta the Sun's angular radius, e its elevation; its extent along the radius, over the profile's span.
 * @param {readonly number[]} p  the globe point, body frame, units of a
 * @param {readonly number[]} sun  unit vector toward the Sun, body frame
 * @param {number} sunAngle  radians @param {number} spanA  the profile's outer minus inner radius, units of a
 */
export function ringPenumbraU(p, sun, sunAngle, spanA) {
  const sz = Math.max(Math.abs(sun[2]), 1e-3), t = -p[2] / (Math.abs(sun[2]) > 1e-5 ? sun[2] : 1e-5);
  if (t <= 0) return 0;
  const cx = p[0] + t * sun[0], cy = p[1] + t * sun[1], r = Math.hypot(cx, cy) || 1, sh = Math.hypot(sun[0], sun[1]) || 1;
  const along = Math.abs((cx * sun[0] + cy * sun[1]) / (r * sh));
  const w = t * sunAngle;
  return Math.hypot(w / sz * along, w * Math.sqrt(Math.max(0, 1 - along * along))) / spanA;
}

// ---- Uranus's rings ----

/**
 * Uranus's nine main rings, from the NSSDC Uranian Rings Fact Sheet (NASA Space Science Data Coordinated Archive,
 * D. R. Williams, https://nssdc.gsfc.nasa.gov/planetary/factsheet/uranringfact.html): radii, widths and optical
 * depths as the page prints them, read on a runner (run 47534697339, 5 Dec 2026;
 * `tools/universe/builders/rings.py --check-uranus` fails on a radius the page does not print). The
 * sheet's "distance" is taken as the ring's mean radius; width and normal optical depth are the ranges it gives
 * (they vary round each ring), drawn at their middle.
 *   ring      radius km   width km   optical depth   source
 *   6         41,837      1.5        ~0.3            NSSDC fact sheet, read on run 47534697339
 *   5         42,234      ~2         ~0.5            NSSDC fact sheet, read on run 47534697339
 *   4         42,571      ~2         ~0.3            NSSDC fact sheet, read on run 47534697339
 *   alpha     44,718      4 - 10     ~0.4            NSSDC fact sheet, read on run 47534697339
 *   beta      45,661      5 - 11     ~0.3            NSSDC fact sheet, read on run 47534697339
 *   eta       47,176      1.6        ~0.4-           NSSDC fact sheet, read on run 47534697339 (its broad faint skirt not drawn)
 *   gamma     47,627      1 - 4      ~0.3+           NSSDC fact sheet, read on run 47534697339
 *   delta     48,300      3 - 7      ~0.5            NSSDC fact sheet, read on run 47534697339
 *   epsilon   51,149      20 - 96    0.5 - 2.3       NSSDC fact sheet, read on run 47534697339 (eccentric: 20 km wide at periapsis, ~96 at apoapsis)
 * @type {ReadonlyArray<{name: string, radiusKm: number, widthKm: readonly number[], tau: readonly number[]}>}
 */
export const URANUS_RINGS = Object.freeze([
  // Radii, widths and optical depths as the NSSDC Uranian Rings Fact Sheet prints them (read on a runner,
  // run 47534697339, 5 Dec 2026); "~" values taken as given, ranges as their ends.
  { name: '6', radiusKm: 41837, widthKm: [1.5, 1.5], tau: [0.3, 0.3] },
  { name: '5', radiusKm: 42234, widthKm: [2, 2], tau: [0.5, 0.5] },
  { name: '4', radiusKm: 42571, widthKm: [2, 2], tau: [0.3, 0.3] },
  { name: 'alpha', radiusKm: 44718, widthKm: [4, 10], tau: [0.4, 0.4] },
  { name: 'beta', radiusKm: 45661, widthKm: [5, 11], tau: [0.3, 0.3] },
  { name: 'eta', radiusKm: 47176, widthKm: [1.6, 1.6], tau: [0.4, 0.4] },
  { name: 'gamma', radiusKm: 47627, widthKm: [1, 4], tau: [0.3, 0.3] },
  { name: 'delta', radiusKm: 48300, widthKm: [3, 7], tau: [0.5, 0.5] },
  { name: 'epsilon', radiusKm: 51149, widthKm: [20, 96], tau: [0.5, 2.3] }
].map((r) => Object.freeze({ ...r, widthKm: Object.freeze(r.widthKm), tau: Object.freeze(r.tau) })));

/** The radii alone, as rings.py --check-uranus reads them (keys: the rings' names). */
export const URANUS_RING_RADII_KM = Object.freeze({
  six: 41837, five: 42234, four: 42571, alpha: 44718, beta: 45661, eta: 47176, gamma: 47627, delta: 48300, epsilon: 51149
});

/** The Uranian profile's radial range, km (a little inside ring 6, a little outside epsilon at its widest). */
export const URANUS_RING_INNER_KM = 41500;
export const URANUS_RING_OUTER_KM = 51500;
/** 1.2 km a texel (8192: the widest texture every WebGL2 device here takes, as Saturn's): ring 6 (2 km) spans two, its light whole. */
export const URANUS_PROFILE_WIDTH = 8192;

/**
 * How dark the rings are: the particles' albedo against Uranus's geometric albedo (both TO VERIFY: the NSSDC
 * ring sheet's albedo and the NSSDC Uranus fact sheet's geometric albedo, as remembered), and their colour,
 * a neutral grey (they are; the value only carries the albedo through the shader's colour x gain).
 */
export const URANUS_RING_LOOK = Object.freeze({ albedo: 0.03, globeAlbedo: 0.488, colour: Object.freeze([0.5, 0.5, 0.5]) });

/**
 * Uranus's ring profile in RING_PROFILE_FORMAT over [URANUS_RING_INNER_KM, URANUS_RING_OUTER_KM]: each texel's
 * opacity is the share of it each ring covers times that ring's 1 - exp(-tau) (exact, no sampling), so the
 * profile's light is conserved however narrow a ring is.
 * @param {number} [width]
 * @returns {Uint8Array} width x 4
 */
export function uranusProfile(width = URANUS_PROFILE_WIDTH) {
  const f = uranusProfileFloat(width), out = new Uint8Array(width * 4);
  for (let i = 0; i < f.length; i++) out[i] = Math.round(f[i] * 255);
  return out;
}

/**
 * The same profile in floats (RGBA, 0..1): what the GPU gets, as RGBA16F mipmaps (profileTexture), so a faint
 * narrow ring is not rounded away in the coarse levels an 8-bit chain would have (2 km of ring 6 at opacity 0.22 in a
 * 300 km texel is 1/3 of an 8-bit step).
 * @param {number} [width]
 * @returns {Float32Array} width x 4
 */
export function uranusProfileFloat(width = URANUS_PROFILE_WIDTH) {
  const op = new Float64Array(width), span = URANUS_RING_OUTER_KM - URANUS_RING_INNER_KM, texel = span / width;
  for (const ring of URANUS_RINGS) {
    const w = (ring.widthKm[0] + ring.widthKm[1]) / 2 || 0.5, tau = (ring.tau[0] + ring.tau[1]) / 2;
    const a0 = ring.radiusKm - w / 2 - URANUS_RING_INNER_KM, a1 = a0 + w, o = 1 - Math.exp(-tau);
    for (let i = Math.max(0, Math.floor(a0 / texel)); i <= Math.min(width - 1, Math.floor(a1 / texel)); i++) {
      const cover = Math.max(0, Math.min(a1, (i + 1) * texel) - Math.max(a0, i * texel)) / texel;
      op[i] = 1 - (1 - op[i]) * (1 - cover * o);
    }
  }
  const out = new Float32Array(width * 4), c = URANUS_RING_LOOK.colour;
  for (let i = 0; i < width; i++) if (op[i] > 0) out.set([c[0], c[1], c[2], op[i]], i * 4);
  return out;
}

/**
 * The Uranian particles' albedo per unit of profile colour, in the globe's units (Saturn's RING_GAIN's
 * convention): a thick ring at zero phase reads as Uranus's globe times the ratio of the albedos, that ratio
 * turned into display units (gamma 2.2, as shaders/atmosphere.js atmEnc) as the globe's tint is.
 */
export const URANUS_RING_GAIN = (() => {
  const uranus = /** @type {import('../bodies.js').Body} */ (bodyById('uranus'));
  const ratio = (URANUS_RING_LOOK.albedo / URANUS_RING_LOOK.globeAlbedo) ** (1 / 2.2);
  return luminance(uranus.tint) * ratio / (luminance(URANUS_RING_LOOK.colour) * ringPhase(1) / 4 * 0.5);
})();

/**
 * The ring systems the layer draws: Saturn's (its profile replaceable by rings.py's) and Uranus's. `detail`: the
 * simulated fine structure close up (Saturn only).
 */
export const RING_SYSTEMS = Object.freeze([
  Object.freeze({ body: 'saturn', innerKm: RING_INNER_KM, outerKm: RING_OUTER_KM, detail: 1 }),
  Object.freeze({ body: 'uranus', innerKm: URANUS_RING_INNER_KM, outerKm: URANUS_RING_OUTER_KM, detail: 0 })
]);
/** Below this outer radius on screen (CSS px) a system is not drawn (its whole light is under a hundredth of a pixel's). */
export const RING_MIN_PX = 0.75;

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
 * What acceptProfileMeta reads, from RINGS_PROFILE_LAYER's meta.json files entry (FORMATS.md 4: an image of one row
 * whose `profile` gives the format, the range in km and that the colour is illustrative), or null when the entry is
 * not such a profile.
 * @param {any} entry
 */
export function ringProfileMeta(entry) {
  const p = entry?.profile;
  if (!entry || entry.layer !== RINGS_PROFILE_LAYER || entry.height !== 1 || !p || typeof p !== 'object' || p.colour_illustrative !== true) return null;
  return { format: p.format, inner_km: p.inner_km, outer_km: p.outer_km, width: entry.width, simulated: entry.simulated };
}

/**
 * A profile texture (TEXTURE_2D, one row, mipmapped, clamped) from the
 * built-in texels or an image in RING_PROFILE_FORMAT. Also used by the bodies
 * layer for the rings' shadow on the globe.
 * @param {Renderer} renderer
 * @param {Uint8Array | Float32Array | TexImageSource} source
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
  } else if (source instanceof Float32Array) {
    // A float profile (Uranus's): half-float mips, so faint narrow rings survive the coarse levels.
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
    const mips = profileMips(source);
    mips.forEach((m, level) => gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA16F, m.length / 4, 1, 0, gl.RGBA, gl.HALF_FLOAT, toHalf(m)));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    bytes = mips.reduce((n, m) => n + m.length * 2, 0);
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
 *            illustrative: () => boolean, cardNote: () => string, setRealOnly: (on: boolean) => void}} */
export function createRingsLayer() {
  const sunRadiusM = /** @type {import('../bodies.js').Body} */ (bodyById('sun')).radiusKm * M_PER_KM;
  /** @type {Renderer} */ let renderer;
  /** @type {WebGL2RenderingContext} */ let gl;
  /** @type {Program} */ let program;
  /** @type {WebGLBuffer[]} */ const owned = [];
  /**
   * Each system: its body's shape, its mesh and its profile.
   * @type {{body: string, aKm: number, aM: number, flat: number, innerA: number, outerA: number, detail: number, gain: number,
   *         vao: WebGLVertexArrayObject | null, indexCount: number, profile: WebGLTexture | null, profileBytes: number}[]}
   */
  const systems = RING_SYSTEMS.map((sys) => {
    const b = /** @type {import('../bodies.js').Body} */ (bodyById(sys.body)), aKm = b.equatorialRadiusKm;
    return { body: sys.body, aKm, aM: aKm * M_PER_KM, flat: b.polarRadiusKm / aKm, innerA: sys.innerKm / aKm, outerA: sys.outerKm / aKm,
      detail: sys.detail, gain: sys.body === 'saturn' ? RING_GAIN : URANUS_RING_GAIN, vao: null, indexCount: 0, profile: null, profileBytes: 0 };
  });
  const saturn = systems[0];
  let bytes = 0, drawn = 0, builtIn = true, realOnly = false;
  /** @type {string[]} */ let drawnList = [];
  /** @type {SolarSystemState | null} */ let state = null;
  /** @type {FrameState | null} */ let prepared = null;

  /** @param {typeof systems[number]} sys @param {Uint8Array | Float32Array | TexImageSource} source */
  function newProfile(sys, source) {
    if (sys.profile) renderer.free(sys.profile);
    const made = profileTexture(renderer, source);
    sys.profile = made.texture;
    sys.profileBytes = made.bytes;
  }
  const allBytes = () => bytes + systems.reduce((n, sys) => n + sys.profileBytes, 0);

  return {
    id: 'rings',

    init(r) {
      renderer = r;
      gl = r.gl;
      program = r.program(RING_VERTEX, RING_FRAGMENT);
      bytes = 0;
      for (const sys of systems) {
        const mesh = ringMesh(sys.innerA, sys.outerA);
        sys.vao = r.vertexArray();
        gl.bindVertexArray(sys.vao);
        const positions = r.buffer(gl.ARRAY_BUFFER, mesh.positions);
        gl.enableVertexAttribArray(program.attributes.aPos);
        gl.vertexAttribPointer(program.attributes.aPos, 2, gl.FLOAT, false, 0, 0);
        const indices = r.buffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
        gl.bindVertexArray(null);
        owned.push(positions, indices);
        sys.indexCount = mesh.indices.length;
        bytes += mesh.positions.byteLength + mesh.indices.byteLength;
        newProfile(sys, sys.body === 'saturn' ? illustrativeProfile() : uranusProfileFloat());
      }
      builtIn = true;
    },

    /**
     * Saturn's real radial profile (rings.py's PNG, RING_PROFILE_FORMAT), replacing the illustrative one. With
     * `meta` (its meta.json entry) it is taken only if acceptProfileMeta says so; returns whether it was.
     */
    setProfile(image, meta) {
      if (!renderer || (meta !== undefined && !acceptProfileMeta(meta))) return false;
      builtIn = false;
      newProfile(saturn, image);
      return true;
    },

    /** Whether Saturn's profile drawn is the built-in illustrative one. */
    illustrative: () => builtIn,

    /** Saturn's card line for its rings as drawn now (Uranus's: URANUS_RINGS_CARD_NOTE, on its own card). */
    cardNote: () => `${builtIn ? RINGS_CARD_NOTE : RINGS_CARD_NOTE_MEASURED} ${realOnly ? RINGS_DETAIL_NOTE_REAL_ONLY : RINGS_DETAIL_NOTE}`,

    /** "Real data only": the simulated close-up detail is not drawn (the profile stays; the card says which it is). */
    setRealOnly(on) { realOnly = !!on; },

    /** The bodies' places, frames and the Sun's place at the app clock (solarsystem.js solarSystemAt). */
    setState(next) { state = next; },

    prepare(fs) {
      drawn = 0;
      drawnList = [];
      prepared = fs;
      return { want: 0, bytes: allBytes() };
    },

    lines(fs) {
      const sun = state?.positionsM.sun;
      if (prepared !== fs || !sun) return;
      const u = program.uniforms;
      let bound = false;
      for (const sys of systems) {
        const at = state?.positionsM[sys.body], rot = state?.rotations?.[sys.body];
        if (!at || !rot || !sys.profile || !sys.vao) continue;
        // Too small on screen to hold any light worth a draw (and not in front of the eye).
        const eyeD = Math.hypot(fs.eye[0] - at[0], fs.eye[1] - at[1], fs.eye[2] - at[2]);
        if (eyeD > sys.outerA * sys.aM && sizePx(fs, sys.outerA * sys.aM, eyeD / fs.d) < RING_MIN_PX) continue;
        const toSun = [sun[0] - at[0], sun[1] - at[1], sun[2] - at[2]], sunDist = Math.hypot(...toSun);
        const sunBody = toBody(rot, toSun.map((x) => x / sunDist));
        const eyeBody = toBody(rot, [0, 1, 2].map((k) => (fs.eye[k] - at[k]) / sys.aM));
        if (!bound) {
          gl.useProgram(program.handle);
          renderer.bindFrame(program, fs);
          // Premultiplied light (the shader's colour already carries its coverage); the pass's own blend after.
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          bound = true;
        }
        renderer.bindLocal(program, fs, at, sys.aM);
        gl.uniformMatrix3fv(u.uBodyRot, false, rot);
        gl.uniform2f(u.uRange, sys.innerA, sys.outerA);
        gl.uniform3f(u.uSunBody, sunBody[0], sunBody[1], sunBody[2]);
        gl.uniform3f(u.uEyeBody, eyeBody[0], eyeBody[1], eyeBody[2]);
        gl.uniform1f(u.uFlat, sys.flat);
        gl.uniform1f(u.uSunAngle, sunRadiusM / sunDist);
        gl.uniform1f(u.uGain, sys.gain);
        gl.uniform1f(u.uAKm, sys.aKm);
        gl.uniform1f(u.uDetail, realOnly ? 0 : sys.detail);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, sys.profile);
        gl.uniform1i(u.uProfile, 0);
        gl.bindVertexArray(sys.vao);
        gl.drawElements(gl.TRIANGLES, sys.indexCount, gl.UNSIGNED_SHORT, 0);
        drawn++;
        drawnList.push(sys.body);
      }
      if (bound) gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    },

    dispose() {
      for (const sys of systems) {
        if (sys.profile) renderer.free(sys.profile);
        if (sys.vao) renderer.free(sys.vao);
        sys.profile = null; sys.vao = null; sys.profileBytes = 0;
      }
      for (const o of [...owned, program]) renderer.free(o);
      owned.length = 0;
      prepared = null;
    },

    stats: () => ({ state: state ? 'ready' : 'empty', resident: state ? systems.length : 0, drawn, systems: [...drawnList], bytes: allBytes(),
      profile: builtIn ? 'illustrative' : 'measured', detail: realOnly ? 0 : 1 })
  };
}
