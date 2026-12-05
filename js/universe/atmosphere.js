// Map of the universe: atmospheres (BODIES-PLAN item 8). COMPUTED LIGHTING, not data: single scattering of
// sunlight in a thin shell of air above a globe, from per-body parameters (bodies.js ATMOSPHERES; Earth's
// Rayleigh values standard, the rest illustrative and flagged on the card). Pure and DOM-free; the GPU side is
// shaders/atmosphere.js (its GLSL twin) and layers/bodies.js (which draws it).
//
// The model (Bruneton and Neyret 2008, simplified: single scattering only, no multiple scattering):
//  - air of three parts: Rayleigh (molecules, exponential with height), Mie (haze or dust, exponential) and an
//    ozone-like absorbing layer (a tent in height); extinction = the sum, scattering = Rayleigh + Mie;
//  - a TRANSMITTANCE LUT, built once per body on the CPU (transmittanceLut): the light let through from a point at
//    height h toward a direction of cosine mu (from the local vertical) to the top of the air, 0 where the ray
//    meets the ground (the planet's shadow). 64 x 32 texels, RGBA16F, 16 KB a body;
//  - the light scattered toward the eye along the view ray, marched in `steps` samples (the tier's: 8 phone, 12
//    tablet, 16 desktop, tiers.js atmosphereSteps), spaced more closely near the ray's lowest point, with the
//    sunlight at each sample from the LUT and the view's transmittance accumulated on the way.
// Units: lengths in the globe's equatorial radius a; the oblate globe is made round by dividing body-frame z by
// c / a ("sphere space"), where the ground is the unit sphere and the top of the air 1 + top / a. Radiance in the
// scene's units: a white matte ground under an overhead Sun is 1, so the Sun's irradiance is pi.
//
// What is drawn (layers/bodies.js):
//  - THE RIM: a shell slightly larger than the globe, blended additively in the "lines" pass, on the sky beyond
//    the limb only (the globe's own pixels get the haze from the surface programs). A pixel covers a band of
//    heights as wide as itself (pxA, units of a); the rim's light is box-filtered over that band with an analytic
//    profile (rimProfileIntegral), so a far globe's rim keeps its total light in about a pixel: it neither
//    flickers nor grows. Below ANALYTIC_BELOW_PX of radius on screen the march is replaced by that profile alone
//    (rimAnalytic: one LUT read), crossfaded over ANALYTIC_BLEND_PX; below MIN_PX nothing is drawn.
//  - THE HAZE on the ground (aerial perspective): the surface programs (BODY_FRAGMENT far away, tileFragment
//    close up) march the view ray from the ground up. The colour map is a picture taken from above at a high Sun
//    (Blue Marble), so it is kept as it is where the Sun and the eye are high: the sunlight is weighted by
//    T(sun) / T(overhead), the ground seen through T(view) / T(straight down), and only the haze beyond what a
//    straight-down view holds is added (groundHaze). So the disc's centre changes little, the haze thickens toward
//    the limb, the ground reddens toward the terminator, and the night lights and the glint go through the same air.
//  - The governor (atmosphereLevel): first fewer march steps, then no ground haze; the rim always stays.
//  - Clouds and their shadows (BODIES-PLAN 9) go between the ground and the haze: the surface programs light the
//    ground (with atmSunlight), then would lay clouds over it, then apply atmAerial: that is the seam.

import { ATMOSPHERES } from './bodies.js';
import { BUDGETS } from './tiers.js';

export const LUT_W = 64, LUT_H = 32;
/** No rim below this radius on screen (CSS px): the globe is a dot. */
export const MIN_PX = 1.5;
/** Below this radius on screen (CSS px) the rim is the analytic profile alone; crossfaded over the next ANALYTIC_BLEND_PX. */
export const ANALYTIC_BELOW_PX = 48;
export const ANALYTIC_BLEND_PX = 24;
/** The governor's tile scale (layers/bodies.js setGovernorScale) past which the steps are halved, and past which the ground haze goes. */
export const STEPS_DROP_SCALE = 1;
export const HAZE_DROP_SCALE = 1.25;
/** The least number of march steps. */
export const MIN_STEPS = 4;

/** A debug and picture lever: false draws no atmosphere anywhere (no effect on the app unless called). */
let enabled = true;
/** @param {boolean} on */
export function setAtmospheresEnabled(on) { enabled = !!on; }
export const atmospheresEnabled = () => enabled;

/**
 * A body's atmosphere parameters, or null when it has none drawn.
 * @param {string} id
 */
export function atmosphereOf(id) {
  const p = /** @type {Record<string, import('./bodies.js').AtmosphereParams>} */ (ATMOSPHERES)[id];
  return enabled && p && p.on ? p : null;
}

/**
 * @typedef {Object} AtmosphereUnits  the parameters in units of the equatorial radius a (what the shader takes)
 * @property {number[]} ray   Rayleigh scattering per a
 * @property {number[]} mieSca
 * @property {number[]} mieExt
 * @property {number[]} abs   the absorbing layer's peak per a
 * @property {number} hR  scale heights, units of a
 * @property {number} hM
 * @property {number} top     top of the air above the ground, units of a
 * @property {number} absCentre
 * @property {number} absHalf
 * @property {number} g
 * @property {number[]} tau0      extinction optical depth of a ray grazing the ground, R G B (rimAnalytic)
 * @property {number[]} tau0R     ... its Rayleigh scattering part
 * @property {number[]} tau0M     ... its Mie scattering part
 */

/**
 * The parameters in units of a.
 * @param {import('./bodies.js').AtmosphereParams} p @param {number} aKm
 * @returns {AtmosphereUnits}
 */
export function atmosphereUnits(p, aKm) {
  const s = (/** @type {readonly number[]} */ v) => v.map((x) => x * aKm);
  const u = { ray: s(p.rayleighPerKm), mieSca: s(p.mieScaPerKm), mieExt: s(p.mieExtPerKm), abs: s(p.absorbPerKm),
    hR: p.rayleighHKm / aKm, hM: p.mieHKm / aKm, top: p.topKm / aKm, absCentre: p.absorbCentreKm / aKm, absHalf: p.absorbHalfWidthKm / aKm,
    g: p.mieG, tau0: [0, 0, 0], tau0R: [0, 0, 0], tau0M: [0, 0, 0] };
  // A ray grazing the ground: its optical depths, numerically (both halves from the tangent point).
  const parts = pathParts(u, 1, 0, 2 * Math.sqrt((1 + u.top) ** 2 - 1), 256);
  for (let c = 0; c < 3; c++) {
    u.tau0[c] = parts.ray * u.ray[c] + parts.mie * u.mieExt[c] + parts.abs * u.abs[c];
    u.tau0R[c] = parts.ray * u.ray[c];
    u.tau0M[c] = parts.mie * u.mieSca[c];
  }
  return u;
}

/**
 * Densities at height h (units of a): Rayleigh and Mie relative to the ground, the absorbing layer relative to its peak.
 * @param {AtmosphereUnits} u @param {number} h
 */
export function densities(u, h) {
  return { ray: Math.exp(-h / u.hR), mie: Math.exp(-h / u.hM), abs: Math.max(0, 1 - Math.abs(h - u.absCentre) / u.absHalf) };
}

/**
 * Column amounts (density times length) of the three parts along a ray from radius r, direction cosine mu from
 * the vertical, over length L, sampled n times a half, closer near the lowest point.
 * @param {AtmosphereUnits} u @param {number} r @param {number} mu @param {number} L @param {number} n
 */
function pathParts(u, r, mu, L, n) {
  const tc = Math.min(Math.max(-r * mu, 0), L);
  let ray = 0, mie = 0, abs = 0;
  for (const [len, sign] of [[tc, -1], [L - tc, 1]]) {
    if (len <= 0) continue;
    for (let i = 0; i < n; i++) {
      const s = (i + 0.5) / n, t = tc + sign * len * s * s, dt = len * 2 * s / n;
      const h = Math.sqrt(r * r + t * t + 2 * r * mu * t) - 1;
      const d = densities(u, Math.max(h, 0));
      ray += d.ray * dt; mie += d.mie * dt; abs += d.abs * dt;
    }
  }
  return { ray, mie, abs };
}

/**
 * Transmittance from height h (units of a) toward direction cosine mu to the top of the air: R G B, 0 where the
 * ray meets the ground.
 * @param {AtmosphereUnits} u @param {number} h @param {number} mu
 */
export function transmittance(u, h, mu) {
  const r = 1 + Math.max(h, 0), R = 1 + u.top;
  if (mu < 0 && r * r * (1 - mu * mu) < 1) return [0, 0, 0];
  const L = -r * mu + Math.sqrt(Math.max(0, r * r * mu * mu - r * r + R * R));
  const p = pathParts(u, r, mu, L, 48);
  return [0, 1, 2].map((c) => Math.exp(-(p.ray * u.ray[c] + p.mie * u.mieExt[c] + p.abs * u.abs[c])));
}

/** The LUT's coordinates (0..1) of height h and cosine mu: more texels near the ground and the horizon. @param {AtmosphereUnits} u @param {number} h @param {number} mu */
export function lutCoords(u, h, mu) {
  return { x: 0.5 + 0.5 * Math.sign(mu) * Math.sqrt(Math.abs(mu)), y: Math.sqrt(Math.min(1, Math.max(0, h / u.top))) };
}

/** The height and cosine at a LUT texel's centre. @param {AtmosphereUnits} u @param {number} i @param {number} j */
function lutTexel(u, i, j) {
  const x = i / (LUT_W - 1), y = j / (LUT_H - 1);
  const s = 2 * x - 1;
  return { h: y * y * u.top, mu: Math.sign(s) * s * s };
}

/**
 * The transmittance LUT: LUT_W x LUT_H RGBA float (A = 1), x = cosine (lutCoords), y = height; texel (i, j) is
 * exactly at x = i / (W - 1), y = j / (H - 1), so the shader reads at (x (W - 1) + 0.5) / W.
 * @param {AtmosphereUnits} u
 */
export function transmittanceLut(u) {
  const out = new Float32Array(LUT_W * LUT_H * 4);
  for (let j = 0; j < LUT_H; j++) for (let i = 0; i < LUT_W; i++) {
    const { h, mu } = lutTexel(u, i, j);
    const t = transmittance(u, h, mu), q = (j * LUT_W + i) * 4;
    out[q] = t[0]; out[q + 1] = t[1]; out[q + 2] = t[2]; out[q + 3] = 1;
  }
  return out;
}

/** The LUT read as the shader reads it (bilinear between texel centres). @param {Float32Array} lut @param {AtmosphereUnits} u @param {number} h @param {number} mu */
export function lutRead(lut, u, h, mu) {
  const { x, y } = lutCoords(u, h, mu);
  const fx = x * (LUT_W - 1), fy = y * (LUT_H - 1);
  const i0 = Math.min(LUT_W - 2, Math.floor(fx)), j0 = Math.min(LUT_H - 2, Math.floor(fy)), ax = fx - i0, ay = fy - j0;
  const at = (/** @type {number} */ i, /** @type {number} */ j, /** @type {number} */ c) => lut[(j * LUT_W + i) * 4 + c];
  return [0, 1, 2].map((c) => (at(i0, j0, c) * (1 - ax) + at(i0 + 1, j0, c) * ax) * (1 - ay) + (at(i0, j0 + 1, c) * (1 - ax) + at(i0 + 1, j0 + 1, c) * ax) * ay);
}

/** Float32 to IEEE half (round to nearest), for an RGBA16F upload. @param {Float32Array} f */
export function toHalf(f) {
  const out = new Uint16Array(f.length), b = new Float32Array(1), w = new Uint32Array(b.buffer);
  for (let i = 0; i < f.length; i++) {
    b[0] = f[i];
    const x = w[0], sign = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 127 + 15, m = x & 0x7fffff;
    if (e <= 0) out[i] = sign | (e < -10 ? 0 : ((m | 0x800000) >>> (1 - e + 13)));
    else if (e >= 31) out[i] = sign | 0x7c00;
    else out[i] = sign | (e << 10) | ((m + 0x1000) >>> 13);
  }
  return out;
}

export const phaseRayleigh = (/** @type {number} */ nu) => 3 / (16 * Math.PI) * (1 + nu * nu);
/** Cornette-Shanks. @param {number} nu @param {number} g */
export const phaseMie = (nu, g) => 3 / (8 * Math.PI) * (1 - g * g) * (1 + nu * nu) / ((2 + g * g) * (1 + g * g - 2 * g * nu) ** 1.5);

const dot = (/** @type {readonly number[]} */ a, /** @type {readonly number[]} */ b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (/** @type {readonly number[]} */ a) => Math.hypot(a[0], a[1], a[2]);

/**
 * Single scattering along a ray (JS twin of the shader's atmMarch): from o + t0 d (the eye's side) to o + t1 d,
 * sphere space, d unit, sun unit. Returns the light scattered toward the eye (scene units) and the transmittance.
 * @param {AtmosphereUnits} u @param {Float32Array} lut @param {readonly number[]} o @param {readonly number[]} d
 * @param {number} t0 @param {number} t1 @param {readonly number[]} sun @param {number} steps
 */
export function march(u, lut, o, d, t0, t1, sun, steps) {
  const tc = Math.min(Math.max(-dot(o, d), t0), t1);
  const l1 = tc - t0, l2 = t1 - tc;
  const n1 = l1 <= 0 ? 0 : l2 <= 0 ? steps : Math.max(1, Math.min(steps - 1, Math.round(steps * l1 / (l1 + l2))));
  const nu = dot(d, sun), pR = phaseRayleigh(nu), pM = phaseMie(nu, u.g);
  const tau = [0, 0, 0], light = [0, 0, 0];
  for (let i = 0; i < steps; i++) {
    const first = i < n1, n = first ? n1 : steps - n1, k = first ? n1 - 1 - i : i - n1;
    const s = (k + 0.5) / n, t = first ? tc - l1 * s * s : tc + l2 * s * s, dt = (first ? l1 : l2) * 2 * s / n;
    const x = [o[0] + t * d[0], o[1] + t * d[1], o[2] + t * d[2]], r = len(x), h = Math.max(r - 1, 0);
    const de = densities(u, h);
    const ts = lutRead(lut, u, h, dot(x, sun) / r);
    for (let c = 0; c < 3; c++) {
      const ext = (de.ray * u.ray[c] + de.mie * u.mieExt[c] + de.abs * u.abs[c]) * dt;
      light[c] += (de.ray * u.ray[c] * pR + de.mie * u.mieSca[c] * pM) * ts[c] * Math.exp(-(tau[c] + 0.5 * ext)) * dt;
      tau[c] += ext;
    }
  }
  return { light: light.map((x) => Math.PI * x), trans: tau.map((x) => Math.exp(-x)) };
}

/**
 * Ein(z) = integral from 0 to z of (1 - e^-t) / t dt (the entire exponential integral): the rim profile's
 * integral. A series below 1, E1's rational approximation (Abramowitz and Stegun 5.1.56) above.
 * @param {number} z
 */
export function ein(z) {
  if (z < 1) return z * (1 - z * (1 / 4 - z * (1 / 18 - z * (1 / 96 - z * (1 / 600 - z / 4320)))));
  const e1 = Math.exp(-z) / z * (z * z + 2.334733 * z + 0.250621) / (z * z + 3.330657 * z + 1.681534);
  return e1 + Math.log(z) + 0.5772156649;
}

/**
 * The rim's profile: a ray passing at height h has optical depth tau0 e^(-h / hR) and lets through
 * 1 - exp(-tau) of scattered light; its integral over the heights [h1, h2], per channel (rimAnalytic's filter).
 * @param {AtmosphereUnits} u @param {number} h1 @param {number} h2
 */
export function rimProfileIntegral(u, h1, h2) {
  const a = Math.max(h1, 0), b = Math.max(h2, 0);
  return u.tau0.map((t) => u.hR * (ein(t * Math.exp(-a / u.hR)) - ein(t * Math.exp(-b / u.hR))));
}

/**
 * The analytic rim (JS twin of the shader's atmRimAnalytic): the light of a pixel whose centre's ray passes at
 * height hc (units of a; negative: over the ground) and which spans pxA in height, the Sun at cosine muS from the
 * vertical of the ray's lowest point, at scattering cosine nu.
 * @param {AtmosphereUnits} u @param {Float32Array} lut @param {number} hc @param {number} pxA @param {number} muS @param {number} nu
 */
export function rimAnalytic(u, lut, hc, pxA, muS, nu) {
  const lo = Math.max(hc - pxA / 2, 0), hi = hc + pxA / 2;
  if (hi <= 0 || lo >= u.top) return [0, 0, 0];
  const band = rimProfileIntegral(u, lo, hi);
  const hRef = Math.min(Math.max(u.hR * Math.log(Math.max(u.tau0[1], 1)), lo), Math.min(hi, u.top));
  const ts = lutRead(lut, u, hRef, muS), pR = phaseRayleigh(nu), pM = phaseMie(nu, u.g);
  return [0, 1, 2].map((c) => Math.PI * (u.tau0R[c] * pR + u.tau0M[c] * pM) / u.tau0[c] * ts[c] * band[c] / pxA);
}

/**
 * How much of the atmosphere the frame can afford: the tier's march steps, halved once the governor steps down,
 * and the ground haze dropped after that; the rim always stays.
 * @param {string} tier @param {number} governorScale  layers/bodies.js setGovernorScale's (>= 1)
 */
export function atmosphereLevel(tier, governorScale) {
  const full = (BUDGETS[tier] ?? BUDGETS.desktop).atmosphereSteps;
  return { steps: governorScale > STEPS_DROP_SCALE ? Math.max(MIN_STEPS, Math.round(full / 2)) : full, haze: governorScale <= HAZE_DROP_SCALE };
}

/**
 * The analytic rim's share (0: marched, 1: analytic) at a radius on screen (CSS px).
 * @param {number} px
 */
export const analyticShare = (px) => Math.min(1, Math.max(0, (ANALYTIC_BELOW_PX + ANALYTIC_BLEND_PX - px) / ANALYTIC_BLEND_PX));

/**
 * The card's line about a body's atmosphere, or null when none is drawn.
 * @param {string} id @param {{hazeDropped: boolean, realOnly: boolean}} how
 */
export function atmosphereCardNote(id, { hazeDropped, realOnly }) {
  const p = atmosphereOf(id);
  if (!p) return null;
  return `Atmosphere: computed lighting (single scattering of sunlight), not data: ${p.basis}` +
    `${p.illustrative ? ' (illustrative: not measured)' : ''}.` +
    `${realOnly ? ' Kept under Real data only: it is lighting, not data.' : ''}` +
    `${hazeDropped ? ' The haze on the ground is set aside for now to keep the frame rate (the rim stays; it returns when the device keeps up).' : ''}`;
}

/**
 * The ground's haze (JS twin of the shader's atmAerial): the colour map stands for the ground seen straight down at
 * a high Sun, so it is kept there; seen at a slant it is dimmed by T(view) / T(straight down), and the haze added
 * is what the slant path holds beyond a straight-down view's (inscatter (1 - (1 - T1) Tmu / ((1 - Tmu) T1))).
 * Linear units in and out.
 * @param {readonly number[]} ground @param {{light: number[], trans: number[]}} m  the march from the eye to the ground
 * @param {readonly number[]} tDown  the transmittance straight down from the top
 */
export function groundHaze(ground, m, tDown) {
  return [0, 1, 2].map((c) => {
    const tm = m.trans[c], t1 = tDown[c];
    const extra = 1 - tm > 1e-4 ? Math.max(0, 1 - (1 - t1) * tm / ((1 - tm) * t1)) : 0;
    return ground[c] * Math.min(1, tm / t1) + m.light[c] * extra;
  });
}
