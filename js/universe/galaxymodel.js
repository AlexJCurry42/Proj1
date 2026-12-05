// Map of the universe: the models of the Milky Way and Andromeda (decisions
// 23, 38, 42; the contract in docs/universe/JOURNEY.md, the format in
// docs/universe/FORMATS.md 2a). Pure and DOM-free: the rules the scene uses
// to draw the four layers, the words the legend and a card say about them,
// and the check that a file says what the drawing assumes.
//
//   milkyway_stars   real stars (Gaia DR3) beyond the 100 pc bubble        measured
//   milkyway_sim     a model's stars where no star is measured             SIMULATED
//   andromeda_stars  real stars (PHAT) at their measured places on the sky;
//                    how far each lies in front of or behind the disc is
//                    modelled (header depth "modelled", depth_pc per star)
//   andromeda_sim    a model's stars for Andromeda                         SIMULATED
//
// Every layer is a lattice of whole parsecs about the SSB (origin SSB, unit
// pc), drawn through the exact-lattice path as stars are: hand-over rules H1
// to H9 as for stars. A simulated point is drawn in the simulated colour and
// carries SIMULATED_LIGHT of the light its magnitude gives (shaders/points.js,
// `simulatedBrightness`), and "Real data only" removes it.
//
// Hand-over (rules H4, H7, H9):
//   - The Milky Way's model fades in by eye from home from 10^19.0 to 10^19.8 m
//     (JOURNEY T3), while the measured bubble (stars_near, stars_bright) fades
//     out from 10^19.3 to 10^20.1: no star is in both (the builder leaves the
//     bubble's 100 pc and the naked-eye stars out, H7), so nothing is drawn twice.
//   - Andromeda's model needs no fade in: its stars are 0.78 Mpc away and as
//     faint from Earth as they are (H8).
//   - Both models give way to the census (H9, 10^23.5 to 10^24.0 m), where a
//     galaxy is one survey point's light.
//   - The stopgaps retire when the real data for their galaxy is loaded:
//     Andromeda's round glow (its localvolume point) cross-fades with the model
//     (glow = census weight, model = 1 - census weight), so at census scales
//     Andromeda is one galaxy of the web again. The Milky Way's engine-drawn
//     schematic was never built: JOURNEY.md allowed skipping it once the model
//     was close, and it is.

import { regionFade, censusWeight } from './handover.js';

/** @typedef {import('../types/map-engine.js').FrameState} FrameState */

export const MILKYWAY_STARS = 'milkyway_stars', MILKYWAY_SIM = 'milkyway_sim';
export const ANDROMEDA_STARS = 'andromeda_stars', ANDROMEDA_SIM = 'andromeda_sim';
/** The four layers, in load order: the real stars before the simulated ones. */
export const GALAXY_MODEL_LAYERS = Object.freeze([MILKYWAY_STARS, ANDROMEDA_STARS, MILKYWAY_SIM, ANDROMEDA_SIM]);
/** The layers of each galaxy. */
export const MILKY_WAY_LAYERS = Object.freeze([MILKYWAY_STARS, MILKYWAY_SIM]);
export const ANDROMEDA_LAYERS = Object.freeze([ANDROMEDA_STARS, ANDROMEDA_SIM]);

/** H4: the Milky Way's model fades in as the eye leaves home (log10 m, by eye). */
export const MILKY_WAY_FADE = Object.freeze({ anchorM: Object.freeze([0, 0, 0]), fromLog: 19.0, toLog: 19.8 });
const milkyWayIn = regionFade(MILKY_WAY_FADE);

/** H9: a model's weight; 1 below the census, 0 above it. @param {number} d */
export const modelWeight = (d) => 1 - censusWeight(d);

/** The Milky Way's model, its visibility at this frame. @param {FrameState} fs */
export const milkyWayFade = (fs) => milkyWayIn(fs) * modelWeight(fs.d);

/** Andromeda's model, its visibility at this frame. @param {FrameState} fs */
export const andromedaFade = (fs) => modelWeight(fs.d);

/**
 * Andromeda's round glow (its localvolume point): the stopgap until its real
 * stars are loaded, then only the census point (H9), cross-fading with the model.
 * @param {number} d  focus distance, metres
 * @param {boolean} realLoaded  andromeda_stars has loaded
 */
export const andromedaGlowWeight = (d, realLoaded) => (realLoaded ? censusWeight(d) : 1);

/** Andromeda's rows in localvolume.json (the real build's LVDB key and the fixture's). */
export const ANDROMEDA_GLOW_IDS = Object.freeze(['lvdb:m_031', 'lvdb:m31']);

/**
 * The colour systems the Andromeda layers may state, each with the colour
 * ramp the drawing uses (display stops in that system, blue-white to red;
 * not a conversion to another system). A new band is an entry here.
 */
export const COLOUR_SYSTEMS = Object.freeze({
  // HST ACS F475W - F814W (Vega): young blue stars near -0.3, the red giants
  // that dominate PHAT from about 1.5 to 3 and beyond.
  hst_acs_f475w_minus_f814w_vega: Object.freeze([-0.3, 0.6, 1.6, 3.2])
});
/** The bands Andromeda's `abs_mag` may be in. Drawn as given (rule H8 takes the magnitude as it is). */
export const BANDS = Object.freeze(['hst_acs_f814w_vega', 'hst_acs_f475w_vega']);

/**
 * Check a decoded galaxy-model file's header against what the drawing
 * assumes; returns the reason it cannot be drawn, or null.
 * @param {string} layer
 * @param {any} header  parseUPC's header
 */
export function headerProblem(layer, header) {
  if (header.unit !== 'pc' || header.origin !== 'SSB') return `${layer}: unit ${header.unit}, origin ${header.origin} (pc about the SSB expected)`;
  if (ANDROMEDA_LAYERS.includes(layer)) {
    if (header.depth !== 'modelled') return `${layer}: header depth is ${JSON.stringify(header.depth)}, "modelled" expected`;
    if (!BANDS.includes(header.band)) return `${layer}: band ${JSON.stringify(header.band)} has no drawing rule`;
    if (!Object.hasOwn(COLOUR_SYSTEMS, header.colour_system)) return `${layer}: colour system ${JSON.stringify(header.colour_system)} has no colour ramp`;
  }
  return null;
}

/** Parsecs in a light-year (IAU: 1 pc = 3.261564 ly). */
const LY_PER_PC = 3.261564;
/** @param {number} x */
const group = (x) => Math.round(x).toLocaleString('en-US');

/**
 * A card's line for one Andromeda star from its `depth_pc` (the modelled
 * offset along our line of sight from Andromeda's distance, positive farther).
 * @param {number} depthPc
 */
export function andromedaDepthLine(depthPc) {
  const ly = Math.abs(depthPc) * LY_PER_PC;
  if (ly < 50) return 'Placed at Andromeda\'s distance; how far it lies in front of or behind the disc is modelled, not measured.';
  return `Placed about ${group(ly)} light-years ${depthPc > 0 ? 'behind' : 'in front of'} the middle of Andromeda's disc, `
    + 'along our line of sight: a modelled depth, not a measured one. Its place on the sky is measured.';
}

/** The legend's line for each galaxy, real and simulated (shown while its model is loaded and in view). */
export const GALAXY_LEGEND = Object.freeze({
  [MILKYWAY_STARS]: 'Milky Way: real stars where Gaia measured their distances.',
  [MILKYWAY_SIM]: 'Grey-violet stars in the Milky Way are simulated from a model of the Galaxy, where no star is measured; '
    + 'their spiral arms, bar and dust lanes are illustrative, not measured. Not real stars.',
  [ANDROMEDA_STARS]: 'Andromeda: real stars at their measured places on the sky; how far each lies in front of or behind the disc is modelled.',
  [ANDROMEDA_SIM]: 'Grey-violet stars in Andromeda are simulated from a model of it. Not real stars.'
});

/**
 * The legend lines for what is loaded and in view, in a fixed order.
 * @param {FrameState} fs @param {ReadonlySet<string>} loaded  galaxy-model layers holding points
 * @param {boolean} realOnly  "Real data only" is on
 */
export function galaxyLegendLines(fs, loaded, realOnly) {
  /** @type {string[]} */
  const lines = [];
  /** @param {readonly string[]} layers @param {number} fade */
  const add = (layers, fade) => {
    if (!(fade > 0)) return;
    for (const l of layers) if (loaded.has(l) && !(realOnly && (l === MILKYWAY_SIM || l === ANDROMEDA_SIM))) lines.push(/** @type {Record<string, string>} */ (GALAXY_LEGEND)[l]);
  };
  add(MILKY_WAY_LAYERS, milkyWayFade(fs));
  // Andromeda is named in the legend only once the eye has left the bubble: from Earth its stars are below the eye's limit (H8).
  add(ANDROMEDA_LAYERS, fs.d > 10 ** MILKY_WAY_FADE.fromLog ? andromedaFade(fs) : 0);
  return lines;
}

// ---- The Milky Way's simulated disc as a spiral (ILLUSTRATIVE) ----------------
//
// The simulated stars (milkyway_sim) are drawn from McMillan 2017's discs and
// bulge, which are axisymmetric: galaxy_params.py leaves the bar's orientation
// and the spiral arms out because their numbers could not be checked against a
// source. So that the disc reads as a spiral galaxy, the drawing shares each
// SIMULATED star's light along an illustrative pattern: brighter on four
// logarithmic arms and a central bar, darker between the arms and along a dust
// lane on each arm's inner edge. The pattern moves no star and adds none; its
// mean weight over the model's thin disc is 1 (SPIRAL_NORM), so the model's
// total light is kept and only shared out. Every number in SPIRAL is a display
// choice, not a measurement: a picture of what a barred spiral looks like,
// laid on our Galaxy's model, flagged in the legend, and gone with "Real data
// only" (it touches simulated stars only; a measured star keeps its light).

/**
 * The Galactocentric frame the simulated stars were placed in (galaxy_params
 * ASTROPY_FRAME, astropy 8.0.3 "v4.0"): the centre in ICRS pc from the SSB and
 * the frame's x (from the Sun's side towards the centre), y (towards l = 90 deg)
 * and z (north) axes in ICRS, printed from galaxy_params.galactocentric_to_icrs.
 */
export const GALACTOCENTRIC = Object.freeze({
  centrePc: Object.freeze([-445.6863, -7094.0568, -3929.7081]),
  x: Object.freeze([-0.0570958203, -0.8739415856, -0.4826656941]),
  y: Object.freeze([0.4941107627, -0.4448286178, 0.7469819643]),
  z: Object.freeze([-0.8675221158, -0.1958407662, 0.4572217983])
});

/** The illustrative pattern (display choices, see above). Lengths in pc, angles in degrees. */
export const SPIRAL = Object.freeze({
  // The bar's long axis against the Sun-centre line, its near end at positive Galactic longitude.
  barAngleDeg: 27, barHalfLengthPc: 3400, barHalfWidthPc: 700,
  // Four trailing logarithmic arms: two strong ones from the bar's ends, two weaker between them.
  pitchDeg: 14, armStartPc: 3600, armEndPc: 19000,
  arms: Object.freeze([Object.freeze([0, 1]), Object.freeze([180, 1]), Object.freeze([90, 0.6]), Object.freeze([270, 0.6])]),
  armHalfWidthPc: 420, interArm: 0.08, armGain: 3,
  // A dust lane on each arm's inner (concave) edge.
  dustOffsetPc: 330, dustHalfWidthPc: 140, dustDepth: 0.8,
  // The bulge's core keeps its light; the pattern thins out above the plane.
  coreRadiusPc: 700, coreLight: 0.05, barFloor: 0.03, barGain: 1.4, heightPc: 700,
  // How much brighter the simulated disc is drawn than its magnitudes give, so that it reads beside the
  // measured stars near the Sun (a display gain on simulated light only, like SIMULATED_LIGHT itself).
  displayGain: 8
});

const TAU = 2 * Math.PI;
/** @param {number} a */
const wrapPi = (a) => a - TAU * Math.floor((a + Math.PI) / TAU);
/** @param {number} e0 @param {number} e1 @param {number} x */
const smoothstep = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
/** The bar's near end, as a Galactocentric azimuth (x from the Sun's side towards the centre). */
export const BAR_PHI = Math.PI - SPIRAL.barAngleDeg * Math.PI / 180;
const TAN_PITCH = Math.tan(SPIRAL.pitchDeg * Math.PI / 180), SIN_PITCH = Math.sin(SPIRAL.pitchDeg * Math.PI / 180);

/**
 * The pattern's weight before normalisation at Galactocentric (x, y, z) pc.
 * Mirrored in GLSL by shaders/galaxymodel.js SPIRAL_GLSL; keep the two in step.
 * @param {number} x @param {number} y @param {number} z
 */
function rawWeight(x, y, z) {
  const S = SPIRAL, r = Math.max(Math.hypot(x, y), 1), phi = Math.atan2(y, x);
  const wind = Math.log(r / S.armStartPc) / TAN_PITCH;
  let arms = 0, dust = 1;
  for (const [deg, strength] of S.arms) {
    const s = r * SIN_PITCH * wrapPi(phi - BAR_PHI - deg * Math.PI / 180 - wind);   // across the arm, + inwards
    arms += strength * Math.exp(-0.5 * (s / S.armHalfWidthPc) ** 2);
    dust *= 1 - S.dustDepth * strength * Math.exp(-0.5 * ((s - S.dustOffsetPc) / S.dustHalfWidthPc) ** 2);
  }
  const ring = smoothstep(0.8 * S.armStartPc, 1.1 * S.armStartPc, r);
  const inDisc = ring * (1 - smoothstep(S.armEndPc * 0.85, S.armEndPc * 1.15, r));
  const disc = (1 + inDisc * (S.interArm + S.armGain * arms - 1)) * (1 + inDisc * (dust - 1));
  const u = x * Math.cos(BAR_PHI) + y * Math.sin(BAR_PHI), v = -x * Math.sin(BAR_PHI) + y * Math.cos(BAR_PHI);
  const bar = Math.max(S.barFloor + S.barGain * Math.exp(-0.5 * ((u / S.barHalfLengthPc) ** 4 + (v / S.barHalfWidthPc) ** 2)),
    S.coreLight * Math.exp(-0.5 * (r / S.coreRadiusPc) ** 2));
  const w = (1 - ring) * bar + ring * disc;
  return 1 + (w - 1) * Math.exp(-Math.abs(z) / S.heightPc);
}

/**
 * The mean of the pattern over an exponential disc of scale length rdPc in the plane (midpoint rule).
 * @param {number} rdPc @param {number} [norm]
 */
export function spiralMeanOverDisc(rdPc, norm = 1) {
  let sum = 0, mass = 0;
  for (let i = 0; i < 250; i++) {
    const r = (i + 0.5) * 25000 / 250, m = r * Math.exp(-r / rdPc);
    for (let j = 0; j < 360; j++) {
      const a = (j + 0.5) * TAU / 360;
      sum += m * rawWeight(r * Math.cos(a), r * Math.sin(a), 0);
      mass += m;
    }
  }
  return norm * sum / mass;
}

/** The normalisation: the pattern's mean over the model's thin disc (McMillan 2017's Rd, 2.5 kpc) is 1. */
export const SPIRAL_NORM = 1 / spiralMeanOverDisc(2500);

/**
 * The weight a simulated Milky Way star's light is drawn with, at Galactocentric (x, y, z) pc.
 * @param {number} x @param {number} y @param {number} z
 */
export const spiralWeight = (x, y, z) => SPIRAL_NORM * rawWeight(x, y, z);

/** ICRS pc from the SSB to Galactocentric pc. @param {readonly number[]} p */
export function icrsToGalactocentric(p) {
  const d = p.map((v, k) => v - GALACTOCENTRIC.centrePc[k]);
  const dot = (/** @type {readonly number[]} */ a) => a[0] * d[0] + a[1] * d[1] + a[2] * d[2];
  return [dot(GALACTOCENTRIC.x), dot(GALACTOCENTRIC.y), dot(GALACTOCENTRIC.z)];
}

/** Galactocentric pc to ICRS pc from the SSB. @param {readonly number[]} g */
export const galactocentricToIcrs = (g) => [0, 1, 2].map((k) => GALACTOCENTRIC.centrePc[k]
  + g[0] * GALACTOCENTRIC.x[k] + g[1] * GALACTOCENTRIC.y[k] + g[2] * GALACTOCENTRIC.z[k]);

/**
 * Points on the strong arms' ridges and midway between arms (Galactocentric pc,
 * in the plane) at the given radii: where the drawn light should be high and low.
 * @param {readonly number[]} radii
 */
export function spiralSamples(radii) {
  /** @type {number[][]} */
  const arm = [], gap = [];
  for (const r of radii) {
    const wind = Math.log(r / SPIRAL.armStartPc) / TAN_PITCH;
    for (const [deg, strength] of SPIRAL.arms) {
      if (strength < 1) continue;
      const phi = BAR_PHI + deg * Math.PI / 180 + wind;
      // The ridge, just outside its dust lane; the gap, 45 degrees on from it, between two arms.
      const ridge = phi - 0.5 * SPIRAL.armHalfWidthPc / (r * SIN_PITCH);
      arm.push([r * Math.cos(ridge), r * Math.sin(ridge), 0]);
      gap.push([r * Math.cos(phi + Math.PI / 4), r * Math.sin(phi + Math.PI / 4), 0]);
    }
  }
  return { arm, gap };
}

/** Metres in a parsec (units.js PC_M; repeated so this module stays free of imports beyond handover.js). */
const PC_IN_M = 3.0856775814913673e16;

/**
 * The uniforms the Milky Way's appearance reads (the point layer's `uniforms`):
 * the Galactic centre seen from the eye, in units of d.
 * @param {FrameState} fs
 */
export function milkyWayUniforms(fs) {
  const ssb = fs.origins.SSB, c = GALACTOCENTRIC.centrePc.map((v) => v * PC_IN_M);
  return { uGalCx: (ssb[0] + c[0] - fs.eye[0]) / fs.d, uGalCy: (ssb[1] + c[1] - fs.eye[1]) / fs.d, uGalCz: (ssb[2] + c[2] - fs.eye[2]) / fs.d };
}
