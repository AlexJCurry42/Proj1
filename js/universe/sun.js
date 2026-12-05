// Map of the universe: the living Sun (BODIES-PLAN item 14). The numbers, the
// pure maths (testable in Node) and the small painter layers/bodies.js calls
// to draw the photosphere (opaque pass) and the corona (blended pass); the
// GLSL is shaders/sun.js, whose every formula has its JavaScript twin here.
//
// PHOTOSPHERE: COMPUTED, not a picture.
// - Limb darkening: a grey atmosphere in the Eddington approximation,
//   T(tau)^4 = 3/4 Teff^4 (tau + 2/3), seen through the Eddington-Barbier
//   relation, I_lambda(mu) = B_lambda(T(tau = mu)) (both textbook results,
//   e.g. Rybicki & Lightman 1979, sections 1.8 and 1.7; Gray, "The
//   Observation and Analysis of Stellar Photospheres"). Integrated over
//   wavelength it gives the Eddington law I(mu) / I(1) = (2 + 3 mu) / 5
//   exactly (eddingtonLaw); at each wavelength it darkens the limb more in
//   blue than in red, so the limb reddens. Teff = 5772 K, IAU 2015
//   Resolution B3's nominal effective temperature: the centre is the Planck
//   light of 6103 K (tau = 1), the extreme limb of 4853 K (tau = 0). The grey
//   model darkens the visible limb a little more than the Sun does (at
//   550 nm about 0.33 at the limb; observed values are near 0.4: to verify
//   against Neckel & Labs 1994): it is a model, the card says computed.
// - Colour: the Planck light at each limb angle, through the CIE 1931 2-degree
//   colour matching functions (the multi-lobe fit of Wyman, Sloan & Shirley
//   2013, JCGT 2(2); coefficients to verify against the paper), to linear sRGB
//   (IEC 61966-2-1 matrix), scaled so the centre's brightest channel is 1, and
//   shown with the display power DISPLAY_GAMMA like the other bodies.
// - Far away it is the old flat tint (bodies.js BODIES sun.tint), cross-faded
//   to the computed disc as its radius on screen grows from LIMB_FADE_PX[0]
//   to [1]: a far Sun's light does not change (and the computed disc is not
//   brighter on average than the tint, so it never brightens on the way).
//
// GRANULATION: SIMULATED (flagged on the card; off under "Real data only").
// Illustrative animated cells (GRANULATION): cells of about 1,000 km (solar
// granules are about 1,000 to 1,500 km across), each living about 8 minutes
// (observed lifetimes are 5 to 10 minutes), at the app clock; rms contrast
// 10% at the disc's centre falling toward the limb (illustrative; observed
// white-light contrast is of that order: to verify). Faded per pixel so no
// cell is drawn below GRANULATION.fadeFromPx (no shimmer on a far Sun);
// drawn at all only when the Sun's radius on screen makes its cells that
// large (granulationOn). A second, finer octave (illustrative) fades in
// closer. The governor drops it, then the cells (sunLevel); never the disc.
//
// SUNSPOTS, FACULAE: none is invented. When a real full-disc picture is
// published (layer SUN_DISC_LAYER, an orthographic picture of the disc as
// seen from Earth at one stated date, solar north up: SDO's own pointing),
// it is fetched once the Sun is approached (SUN_DISC_APPROACH_PX) and its
// features are drawn where they were on that date, turned since then with
// the Sun's IAU rotation (rigid: differential rotation is not modelled): its
// brightness relative to the quiet Sun at the same limb angle in the picture
// (the picture's own centre-to-limb profile, measured from it once on load:
// discLimbProfile; a browse picture is not linear and runs to black at its
// limb, so the law above cannot stand for it) multiplies the computed
// photosphere. The side not seen on that date is the plain computed disc.
// The app asks for no picture until meta.json lists one.
//
// CORONA: COMPUTED lighting, the K-corona's fall with height by the
// Baumbach (1937) law as Allen's Astrophysical Quantities gives it,
// I / I_sun = 1e-6 (0.0532 r^-2.5 + 1.425 r^-7 + 2.565 r^-17) for a ray
// passing r solar radii from the centre (coefficients to verify). It is
// shown far brighter than it is (a millionth of the disc: seen only in
// eclipses), compressed by a power (CORONA.compress) so it reads out to a
// few radii, and stops at CORONA.outerR. The rays from an eye inside it (the
// closest approach, 1.15 radii) take only the part of the line of sight in
// front of the eye: each term r^-k is the projection of an emissivity
// falling as r^-(k+1), whose share beyond the eye is tabulated
// (coronaTables). It fades in as the Sun grows from CORONA.fromPx to toPx in
// radius on screen, so a far Sun neither grows nor flickers. STREAMERS are
// SIMULATED structure (streamerWeight), off under "Real data only" and the
// first thing the governor drops.

import { BODIES } from './bodies.js';
import { iauRotation } from './solarsystem.js';
import { computeSunPosition } from '../planets.js';
import { sizePx } from './camera.js';
import { SUN_VERTEX, sunDiscFragment, sunCoronaFragment } from './shaders/sun.js';

/** @typedef {import('../types/map-engine.js').FrameState} FrameState */
/** @typedef {import('../types/map-engine.js').Renderer} Renderer */
/** @typedef {import('../types/map-engine.js').Vec3} Vec3 */

const SUN = /** @type {typeof BODIES[number]} */ (BODIES.find((b) => b.id === 'sun'));
/** The Sun's radius, km (IAU 2015 B3 nominal; bodies.js). */
export const SUN_RADIUS_KM = SUN.equatorialRadiusKm;
/** The Sun's nominal effective temperature, K (IAU 2015 Resolution B3). */
export const SUN_TEFF_K = 5772;
/** The display's power (as shaders/atmosphere.js atmEnc): linear light ^ (1 / 2.2) is what is written. */
export const DISPLAY_GAMMA = 2.2;
/** Entries of the limb table (mu = i / (N - 1)). */
export const LIMB_TABLE_N = 17;
/** The computed disc cross-fades in from the flat tint as the Sun's radius on screen goes from [0] to [1] CSS px. */
export const LIMB_FADE_PX = Object.freeze([6, 16]);

/**
 * The simulated granulation: illustrative. mean and std are the cell pattern's own statistics (measured on
 * granulationValue over the sphere; the unit suite checks them), so the drawn pattern has zero mean and rms `rms`.
 */
export const GRANULATION = Object.freeze({
  cellKm: 1000, lifetimeS: 480, rms: 0.12, limbContrast: 0.65, lane: 0.5,
  fadeFromPx: 2, fadeToPx: 5, octaveScale: 3, octaveGain: 0.15, drift: 1.7,
  mean: 0.2688, std: 0.2772
});
/** The Sun's photosphere takes the picture's features only where the picture saw it at least this obliquely (mu from [0] to [1]). */
export const DISC_PICTURE_FADE = Object.freeze([0.2, 0.35]);

/**
 * The corona: the Baumbach law's terms [coefficient, power] (units of 1e-6 of the disc's brightness; to verify), shown
 * as peak * (I / I(1)) ^ compress, tapered to nothing from taperFromR to outerR (solar radii), faded in from fromPx to
 * toPx of the Sun's radius on screen. tableA, tableB: entries of the line-of-sight tables. Display choices: peak,
 * compress, the radii and the fade.
 */
export const CORONA = Object.freeze({
  terms: Object.freeze([Object.freeze([0.0532, 2.5]), Object.freeze([1.425, 7]), Object.freeze([2.565, 17])]),
  peak: 0.55, compress: 0.35, outerR: 4, taperFromR: 3, fromPx: 8, toPx: 28, tableA: 65, tableB: 33
});
/** The simulated streamers' shape (all illustrative; shaders/sun.js streamers). */
export const STREAMERS = Object.freeze({ tilt: 0.26, phase: 0.9, width: 0.32, count: 5, wobble: 1.3, sharp: 4, gain: 7, hole: 0.6, norm: 1 });
/** The governor's scale (layers/bodies.js setGovernorScale) past which the streamers go, then each granulation octave. */
export const SUN_DROP_SCALES = Object.freeze({ streamers: 1, octave2: 1.2, octave1: 1.45 });
/** Granulation octaves by tier at full frame rate. */
export const SUN_OCTAVES = Object.freeze({ phone: 1, tablet: 2, desktop: 2 });

/** The real full-disc picture's layer in meta.json, and the Sun's radius on screen (CSS px) at which it is fetched. */
export const SUN_DISC_LAYER = 'sun_disc';
export const SUN_DISC_APPROACH_PX = 60;
/** The largest side of the disc picture on the GPU, by tier (RGBA8 with mipmaps: 5.6 MB at 1024, 22 MB at 2048). */
export const SUN_DISC_PX = Object.freeze({ phone: 1024, tablet: 2048, desktop: 2048 });

// ---------------------------------------------------------------- photosphere

/** The grey atmosphere's temperature at optical depth tau (Eddington approximation). @param {number} tau @param {number} [teff] */
export const greyTemperature = (tau, teff = SUN_TEFF_K) => teff * (0.75 * (tau + 2 / 3)) ** 0.25;

/** The Eddington limb-darkening law, wavelength-integrated: I(mu) / I(1). @param {number} mu */
export const eddingtonLaw = (mu) => (2 + 3 * mu) / 5;

/** @param {number} l @param {number} m @param {number} s1 @param {number} s2 */
const lobe = (l, m, s1, s2) => { const t = (l - m) / (l < m ? s1 : s2); return Math.exp(-0.5 * t * t); };

/**
 * CIE 1931 2-degree colour matching functions, Wyman, Sloan & Shirley's multi-lobe fit (to verify).
 * @param {number} nm @returns {number[]} [x, y, z]
 */
export function cie1931(nm) {
  return [
    1.056 * lobe(nm, 599.8, 37.9, 31.0) + 0.362 * lobe(nm, 442.0, 16.0, 26.7) - 0.065 * lobe(nm, 501.1, 20.4, 26.2),
    0.821 * lobe(nm, 568.8, 46.9, 40.5) + 0.286 * lobe(nm, 530.9, 16.3, 31.1),
    1.217 * lobe(nm, 437.0, 11.8, 36.0) + 0.681 * lobe(nm, 459.0, 26.0, 13.8)
  ];
}

/** Planck's law up to a constant factor (per unit wavelength). @param {number} nm @param {number} T */
export function planck(nm, T) {
  const x = nm * 1e-9;
  return 1e-25 / (x ** 5 * Math.expm1(1.4387769e-2 / (x * T)));
}

/** Linear sRGB of the Planck light at T (arbitrary but common scale). @param {number} T @returns {number[]} */
export function blackbodyRgb(T) {
  const s = [0, 0, 0];
  for (let nm = 380; nm <= 780; nm += 2) {
    const b = planck(nm, T), c = cie1931(nm);
    for (let i = 0; i < 3; i++) s[i] += b * c[i];
  }
  const [X, Y, Z] = s;
  return [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.2040 * Y + 1.0570 * Z];
}

/**
 * The centre's brightest channel, linear (a display choice): under 1, so the granules brighter than the mean are not
 * clipped (0.85 is 0.93 of white on the display).
 */
export const DISC_PEAK = 0.85;
const CENTRE_MAX = Math.max(...blackbodyRgb(greyTemperature(1)));
/** The photosphere at limb angle mu, linear sRGB, the centre's brightest channel DISC_PEAK. @param {number} mu */
export const limbRgb = (mu) => blackbodyRgb(greyTemperature(Math.min(1, Math.max(0, mu)))).map((/** @type {number} */ x) => x / CENTRE_MAX * DISC_PEAK);

/** The limb table the disc program reads (LIMB_TABLE_N entries of linear RGB, mu = i / (N - 1)). */
export function limbTable() {
  const out = new Float32Array(3 * LIMB_TABLE_N);
  for (let i = 0; i < LIMB_TABLE_N; i++) out.set(limbRgb(i / (LIMB_TABLE_N - 1)), 3 * i);
  return out;
}

/** What the disc program writes for linear light: the display value. @param {number} x */
export const toDisplay = (x) => Math.max(0, x) ** (1 / DISPLAY_GAMMA);

/** The disc's flux colour (the light of the whole disc: intensity weighted by mu), linear sRGB, brightest channel 1. */
export function discFluxRgb() {
  const s = [0, 0, 0], n = 200;
  for (let i = 0; i < n; i++) {
    const mu = (i + 0.5) / n, c = limbRgb(mu);
    for (let k = 0; k < 3; k++) s[k] += c[k] * mu;
  }
  const m = Math.max(...s);
  return s.map((x) => x / m);
}

/** The share of the computed disc (against the flat tint) at a radius on screen (CSS px). @param {number} px */
export const limbFade = (px) => smooth(LIMB_FADE_PX[0], LIMB_FADE_PX[1], px);

/** GLSL's smoothstep. @param {number} a @param {number} b @param {number} x */
export function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------- granulation

/**
 * A granule cell's size on screen (CSS px) at the point of the Sun nearest the eye, for the Sun's radius on screen
 * (camera.js sizePx: radius over the distance to the centre) and the eye's distance from the centre in radii.
 * @param {number} radiusPx @param {number} distanceRadii
 */
export const granuleCellPx = (radiusPx, distanceRadii = Infinity) =>
  radiusPx * GRANULATION.cellKm / SUN_RADIUS_KM * (Number.isFinite(distanceRadii) ? distanceRadii / (distanceRadii - 1) : 1);
/** The granulation's per-pixel fade by its cells' size on screen (shaders/sun.js cellFade). @param {number} cellPx */
export const granulationFade = (cellPx) => smooth(GRANULATION.fadeFromPx, GRANULATION.fadeToPx, cellPx);
/** Whether any granulation can show (its cells nearest the eye reach the fade). @param {number} radiusPx @param {number} [distanceRadii] */
export const granulationOn = (radiusPx, distanceRadii) => granuleCellPx(radiusPx, distanceRadii) > GRANULATION.fadeFromPx;

/** GLSL's fract. @param {number} x */
const fract = (x) => x - Math.floor(x);
/** shaders/sun.js sunHash. @param {number[]} p */
export function sunHash(p) {
  let [x, y, z] = p.map((v) => fract(v * 0.1031));
  const d = x * z + y * y + z * x + 31.32 * (x + y + z);
  x += d; y += d; z += d;
  return fract((x + y) * z);
}
/** @param {number[]} p */
const sunHash3 = (p) => { const h = sunHash(p); return [fract(h), fract(h * 57 + 0.31), fract(h * 3249 + 0.67)]; };

/**
 * The granulation's cell pattern at q (cells of unit size) and time t (lifetimes), before its mean and spread are
 * taken out: the twin of shaders/sun.js granulation.
 * @param {number[]} q @param {number} t
 */
export function granulationValue(q, t) {
  const i = q.map(Math.floor), fq = q.map(fract);
  let f1 = 9, f2 = 9, life = 0;
  for (let z = -1; z <= 1; z++) for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
    const o = [x, y, z], c = i.map((v, k) => v + o[k]);
    const h = sunHash(c.map((v) => v + 7.7)), tt = t + h;
    const n = Math.floor(tt), fr = tt - n;
    const a = sunHash3(c.map((v) => v + n * 0.618)), b = sunHash3(c.map((v) => v + (n + 1) * 0.618));
    const s = smooth(0, 1, fr);
    const pt = o.map((v, k) => v + 0.05 + 0.9 * (a[k] + (b[k] - a[k]) * s) - fq[k]);
    const d2 = pt[0] * pt[0] + pt[1] * pt[1] + pt[2] * pt[2];
    if (d2 < f1) { f2 = f1; f1 = d2; life = Math.sin(Math.PI * fr) * (0.5 + h); } else if (d2 < f2) f2 = d2;
  }
  const d1 = Math.sqrt(f1), lane = smooth(0, GRANULATION.lane, Math.sqrt(f2) - d1);
  return lane * (1 - 0.8 * d1 * d1) * (0.55 + 0.45 * life);
}

/** The app clock in granule lifetimes, wrapped (float32 keeps its fraction). @param {number} timeMs */
export const granuleTime = (timeMs) => (timeMs / 1000 / GRANULATION.lifetimeS) % 4096;

// ---------------------------------------------------------------- corona

/** The corona's brightness for a ray passing r radii from the centre, whole line of sight (units of 1e-6 of the disc). @param {number} r */
export const coronaLaw = (r) => CORONA.terms.reduce((s, [c, k]) => s + c * r ** -k, 0);

/** @param {number} n @param {number} a @param {number} b @param {number} [steps] integral of cos^n over [a, b] (Simpson) */
function cosPowIntegral(n, a, b, steps = 2048) {
  if (b <= a) return 0;
  const h = (b - a) / steps, g = (/** @type {number} */ x) => Math.max(0, Math.cos(x)) ** n;
  let s = g(a) + g(b);
  for (let i = 1; i < steps; i++) s += (i % 2 ? 4 : 2) * g(a + i * h);
  return s * h / 3;
}

/**
 * The line-of-sight tables: for each term r^-k (an emissivity falling as r^-(k+1)), a ray's share beyond the eye.
 * A: by the eye's angle th = atan(s, b) seen from the ray's closest point (s the eye's place along the ray from it),
 *    th from -pi/2 (far before it: the whole line) to pi/2: the integral of cos^(k-1) from th to pi/2 over its whole.
 * B: for rays whose closest point lies behind the eye (th from 0 to pi/2), the same divided by cos^k th: the brightness
 *    is then re^-k times it (re the eye's distance), which stays finite as b goes to 0.
 * @returns {{a: Float32Array, b: Float32Array}}  3 values (the terms) per entry
 */
export function coronaTables() {
  const a = new Float32Array(3 * CORONA.tableA), b = new Float32Array(3 * CORONA.tableB);
  CORONA.terms.forEach(([, k], j) => {
    const whole = cosPowIntegral(k - 1, -Math.PI / 2, Math.PI / 2);
    for (let i = 0; i < CORONA.tableA; i++) {
      const th = -Math.PI / 2 + Math.PI * i / (CORONA.tableA - 1);
      a[3 * i + j] = cosPowIntegral(k - 1, th, Math.PI / 2) / whole;
    }
    for (let i = 0; i < CORONA.tableB; i++) {
      const th = Math.PI / 2 * i / (CORONA.tableB - 1), c = Math.cos(th);
      // At th = pi/2 the ratio's limit: the integral is (pi/2 - th)^k / k to first order, cos^k th the same without 1/k.
      b[3 * i + j] = i === CORONA.tableB - 1 ? 1 / k / whole : cosPowIntegral(k - 1, th, Math.PI / 2) / c ** k / whole;
    }
  });
  return { a, b };
}

/**
 * The corona's brightness along one ray from the eye (units of 1e-6 of the disc), the JavaScript twin of the shader's:
 * eye at e, direction d (unit), Sun frame, units of its radius. NaN when the ray meets the Sun.
 * @param {number[]} e @param {number[]} d @param {{a: Float32Array, b: Float32Array}} [tables]
 */
export function coronaRay(e, d, tables = coronaTables()) {
  const ed = e[0] * d[0] + e[1] * d[1] + e[2] * d[2];
  const c = e.map((v, i) => v - ed * d[i]);
  const b = Math.hypot(c[0], c[1], c[2]), s = ed;
  if (b < 1 && s < -Math.sqrt(1 - b * b)) return NaN;
  const th = Math.atan2(s, b);
  const look = (/** @type {Float32Array} */ t, /** @type {number} */ n, /** @type {number} */ x) => {
    const xi = Math.min(1, Math.max(0, x)) * (n - 1), i = Math.min(Math.floor(xi), n - 2), w = xi - i;
    return [0, 1, 2].map((j) => t[3 * i + j] + (t[3 * (i + 1) + j] - t[3 * i + j]) * w);
  };
  if (b >= 0.5) {
    const F = look(tables.a, CORONA.tableA, (th + Math.PI / 2) / Math.PI);
    return CORONA.terms.reduce((sum, [cf, k], j) => sum + cf * b ** -k * F[j], 0);
  }
  const re = Math.hypot(e[0], e[1], e[2]), G = look(tables.b, CORONA.tableB, th / (Math.PI / 2));
  return CORONA.terms.reduce((sum, [cf, k], j) => sum + cf * re ** -k * G[j], 0);
}

/** The corona's display value (before its colour and fade) for a brightness K at a ray passing b radii out. @param {number} K @param {number} b */
export const coronaDisplay = (K, b) => CORONA.peak * Math.max(0, K / coronaLaw(1)) ** CORONA.compress * (1 - smooth(CORONA.taperFromR, CORONA.outerR, b));

/** The corona's strength by the Sun's radius on screen (CSS px): nothing on a far Sun. @param {number} px */
export const coronaStrength = (px) => smooth(CORONA.fromPx, CORONA.toPx, px);

/**
 * The simulated streamers' weight at a direction u (unit, Sun frame) and radius r: the twin of shaders/sun.js streamers.
 * @param {number[]} u @param {number} r
 */
export function streamerWeight(u, r) {
  const S = STREAMERS;
  const lat = Math.asin(Math.min(1, Math.max(-1, u[2]))), lon = Math.atan2(u[1], u[0]);
  const z = (lat - S.tilt * Math.sin(lon + S.phase)) / (S.width / Math.sqrt(Math.max(r, 1)));
  const belt = Math.exp(-z * z);
  const rays = (0.5 + 0.5 * Math.sin(S.count * lon + S.wobble * Math.sin(3 * lon + 0.4))) ** S.sharp;
  const hole = smooth(0.75, 1.3, Math.abs(lat)), grow = smooth(1.05, 1.6, r);
  return (1 - S.hole * hole) * (1 + S.gain * grow * belt * (0.35 + rays)) / S.norm;
}

// ---------------------------------------------------------------- levels, card

/**
 * What of the Sun is drawn on a tier at a governor scale (>= 1): the streamers go first, then the granulation's octaves.
 * The disc and the corona's radial law always stay.
 * @param {string} tier @param {number} governorScale
 */
export function sunLevel(tier, governorScale) {
  const full = SUN_OCTAVES[/** @type {'phone'|'tablet'|'desktop'} */ (tier)] ?? SUN_OCTAVES.desktop;
  const octaves = governorScale > SUN_DROP_SCALES.octave1 ? 0 : governorScale > SUN_DROP_SCALES.octave2 ? Math.min(full, 1) : full;
  return { streamers: governorScale <= SUN_DROP_SCALES.streamers, octaves };
}

/**
 * The Sun's card line about its globe. No number on it that is not checked.
 * @param {{realOnly: boolean, disc: SunDisc | null, dropped?: {streamers: boolean, granulation: boolean}}} s
 */
export function sunCardNote({ realOnly, disc, dropped = { streamers: false, granulation: false } }) {
  const surface = `Disc: computed, not a picture: limb darkening from a model of the Sun's atmosphere, colour from its ${SUN_TEFF_K.toLocaleString('en')} K effective temperature (IAU 2015).`;
  const spots = disc
    ? ` Sunspots and bright patches: a real picture (${disc.credit || 'credited in the data'}) of ${disc.dateLabel}, turned with the Sun's rotation since then; the side not seen that day is plain.`
    : ' No sunspots are drawn: none is invented until a real picture of the disc is loaded.';
  const corona = 'Corona: its fall with height follows a published law for the light scattered by its electrons (computed lighting), shown far brighter than it is (it is seen only in eclipses).';
  if (realOnly) {
    return `${surface}${spots} ${corona} Real data only: the simulated granulation and streamers are not drawn.`;
  }
  const gran = dropped.granulation ? ' The simulated granulation is off to keep the frame rate.'
    : ' Granulation: SIMULATED cells about 1,000 km across, each living about 8 minutes at the app clock, not observed; seen only close up.';
  const streamers = dropped.streamers ? ' Its simulated streamers are off to keep the frame rate.' : ' Its streamers are SIMULATED, not observed.';
  return `${surface}${spots}${gran} ${corona}${streamers}`;
}

// ---------------------------------------------------------------- the real disc picture

/**
 * @typedef {Object} SunDisc   a full-disc picture's description (meta.json file entry)
 * @property {number} dateMs   when it was taken (UTC ms)
 * @property {string} dateLabel  that day, as the card says it
 * @property {number} cx       the disc's centre, share of the picture's width from the left
 * @property {number} cy       the disc's centre, share of its height from the top
 * @property {number} ru       the disc's radius, share of the width
 * @property {number} rv       the disc's radius, share of the height
 * @property {string} credit   short credit, from meta.json credits
 */

/**
 * A sun_disc file entry from meta.json, checked: `date` (ISO UTC), `disc` {cx, cy, r} (centre as shares of width and
 * height, radius as a share of the width), `width` and `height` (px), credit_ids resolved through `credits`. Null when
 * anything is missing or out of range: then nothing is drawn from it.
 * @param {any} file @param {Record<string, {short?: string}> | null | undefined} [credits]
 * @returns {SunDisc | null}
 */
export function parseSunDisc(file, credits) {
  if (!file || file.layer !== SUN_DISC_LAYER || file.simulated) return null;
  const dateMs = typeof file.date === 'string' ? Date.parse(file.date) : NaN;
  const d = file.disc, w = Number(file.width), h = Number(file.height);
  if (!Number.isFinite(dateMs) || !d || !(w > 0) || !(h > 0)) return null;
  const { cx, cy, r } = d;
  if (![cx, cy, r].every((x) => typeof x === 'number' && Number.isFinite(x)) || !(r > 0 && r <= 0.5) || !(cx > 0 && cx < 1) || !(cy > 0 && cy < 1)) return null;
  const credit = (Array.isArray(file.credit_ids) ? file.credit_ids : []).map((/** @type {string} */ id) => credits?.[id]?.short).filter((/** @type {unknown} */ x) => typeof x === 'string').join(', ');
  const dateLabel = new Date(dateMs).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return { dateMs, dateLabel, cx, cy, ru: r, rv: r * w / h, credit };
}

/**
 * The picture's frame in the Sun's own frame at its date: toward its observer (Earth; SDO's orbit is the same to a
 * part in 10^4), its up (solar north projected on the sky) and its right (up x toward the observer: solar west).
 * @param {number} dateMs
 * @returns {{obs: number[], ex: number[], ey: number[]}}
 */
export function discFrame(dateMs) {
  const date = new Date(dateMs);
  const s = computeSunPosition(date), ra = s.ra * Math.PI / 180, dec = s.dec * Math.PI / 180;
  const toEarth = [-Math.cos(dec) * Math.cos(ra), -Math.cos(dec) * Math.sin(ra), -Math.sin(dec)];
  const m = iauRotation(/** @type {import('./bodies.js').RotationModel} */ (SUN.rotation), date);
  const obs = [0, 1, 2].map((i) => m[3 * i] * toEarth[0] + m[3 * i + 1] * toEarth[1] + m[3 * i + 2] * toEarth[2]);
  const up = [-obs[2] * obs[0], -obs[2] * obs[1], 1 - obs[2] * obs[2]], n = Math.hypot(...up);
  const ey = up.map((x) => x / n);
  const ex = [ey[1] * obs[2] - ey[2] * obs[1], ey[2] * obs[0] - ey[0] * obs[2], ey[0] * obs[1] - ey[1] * obs[0]];
  return { obs, ex, ey };
}

/**
 * Where a point of the Sun (unit vector, Sun frame) is in the picture: [u, v] (top-left origin) and its limb angle
 * there (mu <= 0: not seen that day).
 * @param {number[]} p @param {SunDisc} disc @param {{obs: number[], ex: number[], ey: number[]}} [frame]
 */
export function bodyToDisc(p, disc, frame = discFrame(disc.dateMs)) {
  const dot = (/** @type {number[]} */ a) => a[0] * p[0] + a[1] * p[1] + a[2] * p[2];
  return { u: disc.cx + dot(frame.ex) * disc.ru, v: disc.cy - dot(frame.ey) * disc.rv, mu: dot(frame.obs) };
}

/**
 * The point of the Sun (unit vector, Sun frame) a picture position shows (the near side), or null off the disc.
 * @param {number} u @param {number} v @param {SunDisc} disc @param {{obs: number[], ex: number[], ey: number[]}} [frame]
 */
export function discToBody(u, v, disc, frame = discFrame(disc.dateMs)) {
  const x = (u - disc.cx) / disc.ru, y = (disc.cy - v) / disc.rv, z2 = 1 - x * x - y * y;
  if (z2 < 0) return null;
  const z = Math.sqrt(z2);
  return [0, 1, 2].map((i) => x * frame.ex[i] + y * frame.ey[i] + z * frame.obs[i]);
}

/** Entries of the picture's own centre-to-limb table (mu = i / (N - 1)), and the side (px) it is measured at. */
export const DISC_PROFILE_N = 33;
export const DISC_PROFILE_PX = 512;

/**
 * The picture's OWN centre-to-limb profile (the quiet Sun's brightness at each limb angle in the picture), which the
 * disc program divides out so that only the picture's features (spots, faculae) multiply the computed photosphere.
 * Measured, not assumed: a browse picture is not linear in the Sun's light (SDO's HMI JPEGs fall to black at the
 * limb), so dividing by a law instead left a dark band just inside the picture's limb, seen as a crescent where the
 * picture hands over to the plain computed disc on the side not seen that day.
 * For each pixel of the disc (its centre in the picture at (x + 0.5, y + 0.5)), its limb angle mu in the picture and
 * its luma (Rec. 709 weights on the encoded values); per bin of mu (centred on i / (n - 1)) the MEDIAN (spots and
 * faculae barely move it), turned to linear light with DISPLAY_GAMMA as the program does. A bin with fewer than 8
 * pixels (the extreme limb) takes its neighbour's toward the centre. Pure.
 * @param {ArrayLike<number>} rgba  rows top first, 4 bytes a pixel @param {number} w @param {number} h
 * @param {SunDisc} disc @param {number} [n]
 * @returns {Float32Array}  linear luma by mu = i / (n - 1)
 */
export function discLimbProfile(rgba, w, h, disc, n = DISC_PROFILE_N) {
  const hist = new Uint32Array(n * 256), count = new Uint32Array(n);
  for (let y = 0; y < h; y++) {
    const py = (disc.cy - (y + 0.5) / h) / disc.rv;
    for (let x = 0; x < w; x++) {
      const px = ((x + 0.5) / w - disc.cx) / disc.ru, r2 = px * px + py * py;
      if (r2 >= 1) continue;
      const k = Math.round(Math.sqrt(1 - r2) * (n - 1)), q = 4 * (y * w + x);
      const v = Math.min(255, Math.round(0.2126 * rgba[q] + 0.7152 * rgba[q + 1] + 0.0722 * rgba[q + 2]));
      hist[k * 256 + v]++; count[k]++;
    }
  }
  const out = new Float32Array(n);
  let carry = 0;
  for (let k = n - 1; k >= 0; k--) {
    if (count[k] >= 8) {
      let seen = 0, v = 0;
      while (v < 255 && (seen += hist[k * 256 + v]) * 2 < count[k]) v++;
      carry = (v / 255) ** DISPLAY_GAMMA;
    }
    out[k] = carry;
  }
  return out;
}

/** The profile's value at a limb angle (linear between entries): the twin of shaders/sun.js discProfile. @param {ArrayLike<number>} t @param {number} mu */
export function profileAt(t, mu) {
  const x = Math.min(1, Math.max(0, mu)) * (t.length - 1), i = Math.min(Math.floor(x), t.length - 2);
  return t[i] + (t[i + 1] - t[i]) * (x - i);
}

/**
 * A feature's brightness relative to the quiet Sun at the same limb angle in the picture (the twin of the disc
 * program's `rel`): the picture's linear luma there over the profile, kept in [0, 2].
 * @param {number} picLinear @param {ArrayLike<number>} profile @param {number} mu  the limb angle in the picture
 */
export const discRelative = (picLinear, profile, mu) => Math.min(2, Math.max(0, picLinear / Math.max(profileAt(profile, mu), 1e-4)));

/** The disc picture's size on the GPU for a tier: its largest side at most SUN_DISC_PX. @param {string} tier @param {number} w @param {number} h */
export function discTextureSize(tier, w, h) {
  const max = SUN_DISC_PX[/** @type {'phone'|'tablet'|'desktop'} */ (tier)] ?? SUN_DISC_PX.desktop;
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

// ---------------------------------------------------------------- the painter

/**
 * An image's pixels drawn at w x h (RGBA rows top first), or null where no 2D canvas can read them (Node, a tainted
 * image): the disc program then falls back to dividing by the law.
 * @param {any} image @param {number} w @param {number} h
 */
function readImagePixels(image, w, h) {
  try {
    const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h)
      : typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width: w, height: h }) : null;
    const c2d = /** @type {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null} */ (canvas?.getContext('2d', { willReadFrequently: true }) ?? null);
    if (!c2d) return null;
    c2d.drawImage(/** @type {CanvasImageSource} */ (image), 0, 0, w, h);
    return c2d.getImageData(0, 0, w, h).data;
  } catch {
    return null;
  }
}

let enabled = true;
/** A debug lever (tests): false draws the Sun as before this module (the flat tint, no corona). @param {boolean} on */
export function setSunEnabled(on) { enabled = !!on; }
export const sunEnabled = () => enabled;

/**
 * The Sun's painter, made by layers/bodies.js on the shared sphere mesh.
 * @param {Renderer} renderer
 * @param {{positions: WebGLBuffer, indices: WebGLBuffer, count: number, tier: string}} mesh
 */
export function createSunPainter(renderer, { positions, indices, count, tier }) {
  const gl = renderer.gl;
  const G = GRANULATION;
  /** @type {import('../types/map-engine.js').Program | null} */ let discProgram = null;
  /** @type {import('../types/map-engine.js').Program | null} */ let coronaProgram = null;
  /** @type {WebGLVertexArrayObject | null} */ let discVao = null;
  /** @type {WebGLVertexArrayObject | null} */ let coronaVao = null;
  /** @type {WebGLTexture | null} */ let blank = null;
  /** @type {WebGLTexture | null} */ let discTexture = null;
  let discBytes = 0, discLod = 0, realOnly = false, governorScale = 1, generation = 0;
  /** @type {Float32Array | null} */ let discProfile = null;
  /** @type {SunDisc | null} */ let disc = null;
  /** @type {{obs: number[], ex: number[], ey: number[]} | null} */ let frame = null;
  const limb = limbTable(), tables = coronaTables();
  const flux = discFluxRgb().map(toDisplay);
  // What the last frame drew (debug hook and tests).
  let last = { px: 0, limb: 0, granulation: 0, octaves: 0, corona: 0, streamers: false, disc: false };

  const bindVao = (/** @type {import('../types/map-engine.js').Program} */ p) => {
    const vao = renderer.vertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, positions);
    gl.enableVertexAttribArray(p.attributes.aPos);
    gl.vertexAttribPointer(p.attributes.aPos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bindVertexArray(null);
    return vao;
  };

  function ensureDisc() {
    if (discProgram) return discProgram;
    discProgram = renderer.program(SUN_VERTEX, sunDiscFragment({ limbN: LIMB_TABLE_N, gamma: DISPLAY_GAMMA, granulation: G, discFade: DISC_PICTURE_FADE, profileN: DISC_PROFILE_N }));
    discVao = bindVao(discProgram);
    blank = renderer.texture();
    gl.bindTexture(gl.TEXTURE_2D, blank);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.bindTexture(gl.TEXTURE_2D, null);
    return discProgram;
  }

  /** @param {FrameState} fs @param {Vec3} at */
  const radiusPx = (fs, at) => {
    const eye = fs.eye ?? at, aM = SUN_RADIUS_KM * 1000;
    const dist = Math.hypot(eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]);
    return { dist, px: dist > aM ? sizePx(fs, aM, dist / fs.d) : Infinity };
  };

  /** @param {readonly number[]} m @param {readonly number[]} w */
  const toBody = (m, w) => [0, 1, 2].map((i) => m[3 * i] * w[0] + m[3 * i + 1] * w[1] + m[3 * i + 2] * w[2]);

  return {
    /** Whether the painter draws the Sun (else layers/bodies.js draws it as before). */
    on: () => enabled,

    /**
     * The photosphere, in the opaque pass (depth written). @param {FrameState} fs @param {Vec3} at  the Sun's centre
     * @param {readonly number[]} rot  Sun frame -> world, column-major @param {readonly number[]} tint  the old flat tint
     */
    disc(fs, at, rot, tint) {
      const p = ensureDisc(), u = p.uniforms;
      const { px, dist } = radiusPx(fs, at);
      const level = sunLevel(tier, governorScale);
      const lf = limbFade(px);
      const gran = !realOnly && level.octaves > 0 && lf >= 1 && granulationOn(px, dist / (SUN_RADIUS_KM * 1000)) ? 1 : 0;
      gl.useProgram(p.handle);
      renderer.bindFrame(p, fs);
      renderer.bindLocal(p, fs, at, SUN_RADIUS_KM * 1000);
      gl.bindVertexArray(discVao);
      gl.uniformMatrix3fv(u.uBodyRot, false, rot);
      // The unit sphere's facets lie within 1 / cos(pi / 64) of the true sphere: the mesh is grown to cover it, the true limb found per fragment.
      gl.uniform1f(u.uScale, 1 / Math.cos(Math.PI / 64));
      gl.uniform3fv(u.uTint, tint);
      gl.uniform1f(u.uLimbOn, lf);
      gl.uniform3fv(u['uLimb[0]'], limb);   // (an array's uniform is listed by its first element)
      gl.uniform1f(u.uGranOn, gran);
      gl.uniform1i(u.uOctaves, level.octaves);
      gl.uniform1f(u.uGranTime, granuleTime(fs.time));
      gl.uniform1f(u.uCellsPerA, SUN_RADIUS_KM / G.cellKm);
      gl.uniform1f(u.uGranRms, G.rms);
      const showDisc = !!(disc && frame && discTexture);
      gl.uniform1f(u.uDiscOn, showDisc ? 1 : 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, showDisc ? discTexture : blank);
      gl.uniform1i(u.uDisc, 0);
      if (showDisc && disc && frame) {
        gl.uniform3fv(u.uDiscObs, frame.obs);
        gl.uniform3fv(u.uDiscEx, frame.ex);
        gl.uniform3fv(u.uDiscEy, frame.ey);
        gl.uniform4f(u.uDiscUv, disc.cx, disc.cy, disc.ru, disc.rv);
        gl.uniform1f(u.uDiscCentreLod, discLod);
        gl.uniform1f(u.uDiscProfileOn, discProfile ? 1 : 0);
        if (discProfile) gl.uniform1fv(u['uDiscProfile[0]'], discProfile);
      } else {
        gl.uniform3f(u.uDiscObs, 0, 0, 1); gl.uniform3f(u.uDiscEx, 1, 0, 0); gl.uniform3f(u.uDiscEy, 0, 1, 0);
        gl.uniform4f(u.uDiscUv, 0.5, 0.5, 0.5, 0.5);
        gl.uniform1f(u.uDiscCentreLod, 0);
        gl.uniform1f(u.uDiscProfileOn, 0);
      }
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
      last = { ...last, px, limb: lf, granulation: gran, octaves: gran ? level.octaves : 0, disc: showDisc };
    },

    /** The corona, in the blended pass (added; depth tested). @param {FrameState} fs @param {Vec3} at @param {readonly number[]} rot */
    corona(fs, at, rot) {
      const { px } = radiusPx(fs, at);
      const strength = coronaStrength(px);
      const level = sunLevel(tier, governorScale);
      const streamers = !realOnly && level.streamers;
      last = { ...last, corona: strength, streamers: strength > 0 && streamers };
      if (!(strength > 0)) return;
      if (!coronaProgram) {
        coronaProgram = renderer.program(SUN_VERTEX, sunCoronaFragment({ terms: CORONA.terms, fullAt1: coronaLaw(1), peak: CORONA.peak,
          compress: CORONA.compress, outerR: CORONA.outerR, taperFromR: CORONA.taperFromR, tableA: CORONA.tableA, tableB: CORONA.tableB, streamers: STREAMERS }));
        coronaVao = bindVao(coronaProgram);
      }
      const p = coronaProgram, u = p.uniforms, aM = SUN_RADIUS_KM * 1000;
      const eye = fs.eye ?? at;
      gl.useProgram(p.handle);
      renderer.bindFrame(p, fs);
      renderer.bindLocal(p, fs, at, aM);
      gl.bindVertexArray(coronaVao);
      gl.uniformMatrix3fv(u.uBodyRot, false, rot);
      // The unit sphere's facets (128 x 64) lie within 1 / cos(pi / 64) of the true sphere.
      gl.uniform1f(u.uScale, CORONA.outerR / Math.cos(Math.PI / 64));
      const e = toBody(rot, [(eye[0] - at[0]) / aM, (eye[1] - at[1]) / aM, (eye[2] - at[2]) / aM]);
      gl.uniform3f(u.uEyeBody, e[0], e[1], e[2]);
      gl.uniform3fv(u['uCdfA[0]'], tables.a);
      gl.uniform3fv(u['uCdfB[0]'], tables.b);
      gl.uniform1f(u.uStrength, strength);
      gl.uniform1f(u.uStreamers, streamers ? 1 : 0);
      gl.uniform3fv(u.uColour, flux);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    },

    /**
     * A real full-disc picture and its description (parseSunDisc); null takes it away. Scaled to the tier's size.
     * @param {TexImageSource | null} image @param {SunDisc | null} description
     */
    async setDisc(image, description) {
      const mine = ++generation;
      if (discTexture) { renderer.free(discTexture); discTexture = null; discBytes = 0; }
      disc = null; frame = null; discProfile = null;
      if (!image || !description) return;
      const iw = /** @type {any} */ (image).width, ih = /** @type {any} */ (image).height;
      const size = discTextureSize(tier, iw, ih);
      /** @type {TexImageSource} */ let source = image;
      if (size.w !== iw || size.h !== ih) {
        const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(size.w, size.h) : Object.assign(document.createElement('canvas'), { width: size.w, height: size.h });
        const c2d = /** @type {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null} */ (canvas.getContext('2d'));
        if (!c2d) return;
        c2d.drawImage(/** @type {CanvasImageSource} */ (image), 0, 0, size.w, size.h);
        source = canvas;
      }
      if (mine !== generation) return;
      ensureDisc();
      const t = renderer.texture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      discTexture = t;
      discBytes = Math.round(size.w * size.h * 4 * 4 / 3);
      // The mip whose texel spans a sixteenth of the disc's diameter (read between four texels at the centre): the quiet
      // Sun's level there, for the fallback (the law) when the picture's own profile cannot be measured.
      discLod = Math.max(0, Math.log2(description.ru * 2 * size.w / 16));
      const k = Math.min(1, DISC_PROFILE_PX / Math.max(iw, ih)), pw = Math.max(1, Math.round(iw * k)), ph = Math.max(1, Math.round(ih * k));
      const px = readImagePixels(image, pw, ph);
      discProfile = px ? discLimbProfile(px, pw, ph, description) : null;
      disc = description;
      frame = discFrame(description.dateMs);
    },

    /** "Real data only": no simulated granulation nor streamers. @param {boolean} on */
    setRealOnly(on) { realOnly = !!on; },
    /** @param {number} scale  layers/bodies.js setGovernorScale's (>= 1) */
    setGovernorScale(scale) { governorScale = scale >= 1 ? scale : 1; },
    cardNote() {
      const level = sunLevel(tier, governorScale);
      return sunCardNote({ realOnly, disc, dropped: { streamers: !level.streamers, granulation: level.octaves === 0 } });
    },
    bytes: () => discBytes + (blank ? 4 : 0),
    stats: () => ({ ...last, discDate: disc ? new Date(disc.dateMs).toISOString() : null, discProfile: !!discProfile, level: sunLevel(tier, governorScale), realOnly }),
    dispose() {
      generation++;
      for (const o of [discTexture, blank, discVao, coronaVao, discProgram, coronaProgram]) if (o) renderer.free(o);
      discTexture = blank = discVao = coronaVao = null;
      discProgram = coronaProgram = null;
      disc = null; frame = null; discProfile = null;
    }
  };
}
