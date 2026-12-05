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
  [MILKYWAY_SIM]: 'Grey-violet stars in the Milky Way are simulated from a model of the Galaxy, where no star is measured, '
    + 'and the glow of its disc is painted from the same model; their spiral arms, bar and dust lanes are illustrative, not measured. Not real stars.',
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
  if (lines.length && loaded.has(MILKYWAY_STARS) && measuredStarDim(Math.log10(fs.d), loaded.has(MILKYWAY_SIM) && !realOnly) < 1 - 1e-9) lines.push(MEASURED_DIM_LEGEND);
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
  displayGain: 3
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

// ---- The Milky Way's glow (ILLUSTRATIVE) ---------------------------------------
//
// Points alone leave the disc a scatter of dots with dark gaps between them; a
// picture of a spiral galaxy is a continuous glow. So under the simulated
// stars, which stay as sparkle, the scene paints one diffuse layer in the
// Galactic plane (layers/galaxyglow.js, shaders/galaxymodel.js GLOW_FRAGMENT):
// a bulge and core seen through their depth, the bar, an exponential disc
// lit along the same four arms as SPIRAL (edges broken by noise), dust lanes
// on the arms' inner edges, pink star-forming knots along the arms, colour by
// region, and a faint blue halo. Every number in GLOW is a display choice, not
// a measurement. It is drawn only while the simulated stars are loaded (so the
// legend's simulated line is up), it fades with them, and "Real data only"
// removes it.
//
// Where Gaia's stars are measured the illustration gives way to them: the
// glow is dimmed by the measured stars' own cover (measuredCover, a grid of
// their display light in the plane about the Sun, smoothed), so the real stars
// fill the place the glow leaves and no patch edge shows around the Sun.

/** The glow's display choices. Lengths in pc. */
export const GLOW = Object.freeze({
  // The disc layer is a square of this half-size about the centre; every term below is zero before its edge.
  halfSizePc: 30000,
  // The disc: exponential in radius, tapered to nothing from discEdgePc[0] to discEdgePc[1].
  discScalePc: 5000, discEdgePc: Object.freeze([12000, 20500]),
  // The arms (SPIRAL's phases and pitch): their half-width, a noise wobble of their centre line, light on and between them.
  armHalfWidthPc: 560, wobblePc: 300, armGain: 2.4, interArm: 0.25,
  // Dust lanes on each arm's inner edge, and a fine dust that mottles the inner disc: optical depths face-on.
  dustOffsetPc: 360, dustHalfWidthPc: 150, dustDepth: 1.0, mottleDepth: 0.35,
  // The bulge and core, seen through their depth (a flattened Gaussian along each line of sight), and the bar.
  coreSigmaPc: 420, coreLight: 1.6, bulgeSigmaPc: 1300, bulgeLight: 0.45, bulgeFlat: 0.6, barLight: 1.2,
  // Pink star-forming knots on the arms: at most one in each cell of this size (this share of cells), a Gaussian of this radius.
  knotCellPc: 200, knotShare: 0.45, knotRadiusPc: 45, knotLight: 3.2,
  // Inside the arms, a warm lens about the bar fills the disc (its light at the centre, its scale).
  lensLight: 0.7, lensScalePc: 2400,
  // The halo: faint and blue, out to haloEdgePc.
  haloScalePc: 8000, haloLight: 0.12, haloEdgePc: Object.freeze([16000, 28000]),
  // The light the whole glow is drawn with, in display units (the screen's 0..1, added).
  gain: 0.85, exposureSlope: 0.9, exposureShortSidePx: 800, exposureScreen: 1.6,
  // An inclined disc is seen through more of its depth: up to this many times its face-on light.
  pathMax: 3
});

/** The measured stars' cover: a grid about the Sun in the Galactic plane (display choices). */
export const COVER = Object.freeze({
  halfSizePc: 4000, cells: 128,
  // A measured star counts with its display light at the Milky Way rung: (refAbsMag - abs_g) / 8, clamped to 0..1, plus a floor.
  refAbsMag: 1, floor: 0.02,
  // The smoothing, in cells (Gaussian sigma), and the share of the peak cell's display light that hands the glow over
  // entirely...
  blurCells: 2.5, fullAt: 0.35,
  // ...but never below this display light per cell (the published build's peak is about 38 on a phone, 96 on a desktop):
  // a sparse catalogue covers little, and the glow stays whole under it.
  fullAtLeast: 10,
  // How much of the glow the measured stars take over where their cover is full: at the Milky Way rung (10^20.9 m)
  // and nearer (10^20.15 m), where each star is drawn fainter against the glow (glowExposure), so the glow stays under them.
  takeover: 0.75, takeoverNear: 0.3, takeoverMax: 0.97
});

const TAN_GLOW = TAN_PITCH, SIN_GLOW = SIN_PITCH;

/**
 * The glow's arms at Galactocentric (x, y) pc in the plane, without the noise
 * the shader adds: the summed strength of the four arms (0 between them, the
 * arm's strength on its centre line) and the dust lanes' face-on optical depth.
 * Mirrored in GLSL by shaders/galaxymodel.js GLOW_FRAGMENT.
 * @param {number} x @param {number} y
 */
export function glowArms(x, y) {
  const r = Math.max(Math.hypot(x, y), 1), phi = Math.atan2(y, x);
  const wind = Math.log(r / SPIRAL.armStartPc) / TAN_GLOW;
  let arms = 0, dust = 0;
  for (const [deg, strength] of SPIRAL.arms) {
    const s = r * SIN_GLOW * wrapPi(phi - BAR_PHI - deg * Math.PI / 180 - wind);   // across the arm, + inwards
    arms += strength * Math.exp(-0.5 * (s / GLOW.armHalfWidthPc) ** 2);
    dust += GLOW.dustDepth * strength * Math.exp(-0.5 * ((s - GLOW.dustOffsetPc) / GLOW.dustHalfWidthPc) ** 2);
  }
  const ring = smoothstep(0.7 * SPIRAL.armStartPc, 1.05 * SPIRAL.armStartPc, r);
  return { arms: arms * ring, dust: dust * ring };
}

/** The bar's surface light (face-on, before the gain) at Galactocentric (x, y) pc. @param {number} x @param {number} y */
export function glowBar(x, y) {
  const u = (x * Math.cos(BAR_PHI) + y * Math.sin(BAR_PHI)) / SPIRAL.barHalfLengthPc;
  const v = (-x * Math.sin(BAR_PHI) + y * Math.cos(BAR_PHI)) / SPIRAL.barHalfWidthPc;
  return GLOW.barLight * Math.exp(-0.5 * (u * u * u * u + v * v));
}

/**
 * The disc's surface light face-on (before the gain, without noise, knots or the bulge) at Galactocentric (x, y) pc:
 * exponential, lit on the arms, dimmed by the dust lanes, tapered to nothing at its edge.
 * @param {number} x @param {number} y
 */
export function glowDisc(x, y) {
  const r = Math.hypot(x, y), { arms, dust } = glowArms(x, y);
  const taper = 1 - smoothstep(GLOW.discEdgePc[0], GLOW.discEdgePc[1], r);
  return Math.exp(-r / GLOW.discScalePc) * taper * (GLOW.interArm + GLOW.armGain * arms) * Math.exp(-dust);
}

/**
 * The glow's exposure. The measured stars are drawn as dots of a fixed size in pixels, so their light per area of
 * the screen grows with the camera's distance (rule H8's limiting magnitude), about as d^0.9 at the Milky Way's
 * scales, and as the screen's short side shrinks, nearly as its -1.85th power (both measured on the drawn map:
 * 10^20.15 to 10^20.9 m; 1200 x 800, 600 x 400 and 390 x 844 CSS px). The glow follows both so that it meets the
 * real stars at about the same brightness (the screen's part as its -1.6th power, so that a phone's disc keeps its colours): 1 at the Milky Way rung on an 800 px short side, the distance held between
 * 10^19.8 and 10^21.1 m and the screen's part between 0.3 and 2.2.
 * @param {number} logD @param {number} [shortSidePx]  the view's short side, CSS px
 */
export const glowExposure = (logD, shortSidePx = GLOW.exposureShortSidePx) => 10 ** (GLOW.exposureSlope * (Math.min(21.1, Math.max(19.8, logD)) - 20.9))
  * Math.min(2.2, Math.max(0.3, (GLOW.exposureShortSidePx / Math.max(1, shortSidePx)) ** GLOW.exposureScreen));

/**
 * How much of the glow the measured stars take over where their cover is full, at camera distance 10^logD m, on a
 * view whose short side is shortSidePx CSS px: more on a small screen, where the stars are drawn brighter per area
 * than the glow follows (glowExposure's screen part is capped), at most COVER.takeoverMax. The glow layer scales it
 * by measuredStarDim, as the measured stars' light is: at galaxy scale they are dimmed and the glow stays nearly whole.
 * @param {number} logD @param {number} [shortSidePx]
 */
export const coverTakeover = (logD, shortSidePx = GLOW.exposureShortSidePx) => Math.min(COVER.takeoverMax,
  (COVER.takeoverNear + (COVER.takeover - COVER.takeoverNear) * smoothstep(20.15, 20.9, logD))
  * Math.max(1, GLOW.exposureShortSidePx / Math.max(1, shortSidePx)) ** 0.5);

// ---- The measured stars at galaxy scale (DISPLAY SETTINGS) ---------------------
//
// Seen from far enough to frame the whole disc, the measured stars (Gaia, within a few kpc of the Sun) are drawn as
// dots of a fixed size with the light rule H8 gives them, and read as a bright, speckled patch laid on the
// illustrative glow. So while the glow is drawn, as the view pulls back from MEASURED_DIM.nearLog to
// MEASURED_DIM.farLog the measured stars' light is scaled down to MEASURED_DIM.light (and with it the growth of
// a bright star's dot, rule H8's apparentSizeScale), and the glow gives way to them by the same factor
// (coverTakeover times it), so the Sun's neighbourhood keeps the glow's own brightness and colour. A display
// choice, not a measurement: no star is removed or moved, the legend says so while it applies, and with "Real
// data only" (no glow) the measured stars keep their full light at every scale.

/** The measured stars' dimming at galaxy scale (display choices): log10 m of the camera distance, and the light kept. */
export const MEASURED_DIM = Object.freeze({
  // Full light at and nearer than nearLog (the view of the Sun's neighbourhood, 10^20.15 m), the least from farLog
  // (the Milky Way rung, 10^20.9 m) outwards, a smoothstep in log distance between.
  nearLog: 20.15, farLog: 20.9,
  // The share of their light the measured stars keep from farLog on.
  light: 0.1
});

/**
 * The factor the measured Milky Way stars' light is drawn with (and the glow's cover takeover scaled by), at camera
 * distance 10^logD m: 1 nearer than MEASURED_DIM.nearLog or whenever the glow is not drawn ("Real data only", or the
 * simulated stars not loaded), MEASURED_DIM.light from MEASURED_DIM.farLog out, smooth and monotonic between.
 * @param {number} logD @param {boolean} glowOn  the glow is drawn (galaxyglow.js: not real-only, simulated stars loaded)
 */
export const measuredStarDim = (logD, glowOn) => (glowOn
  ? 1 - (1 - MEASURED_DIM.light) * smoothstep(MEASURED_DIM.nearLog, MEASURED_DIM.farLog, logD) : 1);

/** The legend's line while the measured stars are dimmed (galaxyLegendLines). */
export const MEASURED_DIM_LEGEND = 'At this scale the measured stars are dimmed to sit within the illustrative glow; '
  + '"Real data only" shows them at full brightness.';

/**
 * The glow's weight this frame: the model's fade, and 0 with "Real data only" or before the simulated stars load
 * (the legend flags the glow with them).
 * @param {FrameState} fs @param {{realOnly: boolean, simLoaded: boolean}} state
 */
export const glowWeight = (fs, { realOnly, simLoaded }) => (realOnly || !simLoaded ? 0 : milkyWayFade(fs));

/**
 * The measured stars' cover of the plane about the Sun, as a grid of COVER.cells^2 (row-major, x fastest,
 * from the corner at -halfSizePc about the Sun), 0 to 1. Adds the given stars to `sum` (their display light per
 * cell) and returns the smoothed, normalised cover. The grid's border is kept at 0, so the glow is whole beyond it.
 * @param {Float64Array} sum  COVER.cells^2, accumulated across calls
 * @param {ArrayLike<number>} points  lattice x, y, z, cls per point
 * @param {{centre: readonly number[], step: number}} lattice  pc about the SSB
 * @param {ArrayLike<number> | null} absBins  abs_g bins, or null
 * @param {{min: number, max: number, max_bin: number, missing?: number} | null} absScale
 */
export function addToCover(sum, points, lattice, absBins, absScale) {
  const n = COVER.cells, cell = 2 * COVER.halfSizePc / n, sun = icrsToGalactocentric([0, 0, 0]);
  const { x: X, y: Y } = GALACTOCENTRIC, c = GALACTOCENTRIC.centrePc;
  for (let i = 0; i < points.length / 4; i++) {
    const d0 = lattice.centre[0] + lattice.step * points[4 * i] - c[0];
    const d1 = lattice.centre[1] + lattice.step * points[4 * i + 1] - c[1];
    const d2 = lattice.centre[2] + lattice.step * points[4 * i + 2] - c[2];
    const gx = X[0] * d0 + X[1] * d1 + X[2] * d2 - sun[0], gy = Y[0] * d0 + Y[1] * d1 + Y[2] * d2 - sun[1];
    const ix = Math.floor(gx / cell + n / 2), iy = Math.floor(gy / cell + n / 2);
    if (ix < 0 || iy < 0 || ix >= n || iy >= n) continue;
    const bin = absBins ? absBins[i] : null;
    const abs = absScale && bin != null && bin !== absScale.missing ? absScale.min + bin * (absScale.max - absScale.min) / absScale.max_bin : 15;
    sum[iy * n + ix] += COVER.floor + Math.min(1, Math.max(0, (COVER.refAbsMag - abs) / 8));
  }
}

/**
 * The cover from the summed grid: smoothed (a separable Gaussian, bounded), scaled so that COVER.fullAt of its peak
 * cell's density (or COVER.fullAtLeast, if more) reads 1, clamped, border zero. Returns bytes (0..255) for an R8 texture.
 * @param {Float64Array} sum
 */
export function coverBytes(sum) {
  const n = COVER.cells, R = Math.ceil(3 * COVER.blurCells);
  const k = Array.from({ length: 2 * R + 1 }, (_, j) => Math.exp(-0.5 * ((j - R) / COVER.blurCells) ** 2));
  const kSum = k.reduce((a, b) => a + b, 0);
  const tmp = new Float64Array(n * n), out = new Float64Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let a = 0;
    for (let j = -R; j <= R; j++) { const xx = x + j; if (xx >= 0 && xx < n) a += k[j + R] * sum[y * n + xx]; }
    tmp[y * n + x] = a / kSum;
  }
  let peak = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let a = 0;
    for (let j = -R; j <= R; j++) { const yy = y + j; if (yy >= 0 && yy < n) a += k[j + R] * tmp[yy * n + x]; }
    out[y * n + x] = a / kSum;
    peak = Math.max(peak, a / kSum);
  }
  const bytes = new Uint8Array(n * n);
  if (!(peak > 0)) return bytes;
  for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) {
    // An edge fade over the outer eighth of the grid: no step where the grid ends.
    const edge = Math.min(x, y, n - 1 - x, n - 1 - y) / (n / 8);
    bytes[y * n + x] = Math.round(255 * Math.min(1, out[y * n + x] / Math.max(COVER.fullAtLeast, COVER.fullAt * peak)) * Math.min(1, edge));
  }
  return bytes;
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
