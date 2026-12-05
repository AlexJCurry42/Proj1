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

import { regionFade, censusWeight, MAG_RANGE } from './handover.js';
import { POINT_PX } from './exposure.js';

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

/**
 * What the picture of the disc is, for the legend and the Milky Way's card: no one has seen the Galaxy from outside;
 * its look is a model in the shape the measurements suggest, as artists paint it.
 */
export const MILKY_WAY_OUTSIDE = 'Nobody has seen the Milky Way from outside: its disc is painted as a model in the shape the measurements suggest, '
  + 'the way artists picture it, not a photograph.';

/** The legend's line for each galaxy, real and simulated (shown while its model is loaded and in view). */
export const GALAXY_LEGEND = Object.freeze({
  [MILKYWAY_STARS]: 'Milky Way: real stars where Gaia measured their distances.',
  [MILKYWAY_SIM]: 'Grey-violet stars in the Milky Way are simulated from a model of the Galaxy, where no star is measured, '
    + 'and the glow of its disc is painted from the same model; their spiral arms, bar and dust lanes are illustrative, not measured. Not real stars. '
    + MILKY_WAY_OUTSIDE,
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
// stars, which stay as sparkle, the scene paints the disc as one diffuse layer
// (layers/galaxyglow.js, shaders/galaxymodel.js GLOW_FRAGMENT), the way
// artists picture a barred spiral seen from outside: a warm bulge and core
// seen through their depth, a warm bar and the lens about it, an exponential
// disc lit along the same four arms as SPIRAL and a short Local Arm through the
// Sun, the arms' ridges blue-white with young light and bluer outwards, pink
// star-forming knots strung along their outer flanks, dark dust lanes on their
// inner edges, a soft ragged edge, and a faint blue halo. It is drawn in a
// slab about the plane: seen from above it is the plane's picture (thin-disc
// approximation), seen edge-on it is marched through the slab, a thin disc
// (McMillan 2017's thin-disc scale height, the simulated stars' own) with a
// dark dust lane along its middle (GLOW.dustHeightPc, illustrative) that cuts
// across the bulge. Every number in GLOW is a display choice, not a
// measurement, unless its comment names a source. It is drawn only while the
// simulated stars are loaded (so the legend's simulated line is up), it fades
// with them, and "Real data only" removes it.
//
// Where Gaia's stars are measured the illustration gives way to them, so that
// the two meet without a seam: the glow subtracts, pixel by pixel, the light
// the measured stars add there (measuredLightGlsl, from a grid of their counts
// by absolute magnitude in the plane about the Sun, coverTextures). The stars
// keep their own colours and sparkle; the mean brightness and colour of the
// neighbourhood stay the glow's, at every distance of the hand-over.

/** The glow's display choices (ILLUSTRATIVE unless a source is named). Lengths in pc. */
export const GLOW = Object.freeze({
  // The disc layer: a slab of this half-size about the centre and this half-thickness about the plane; nothing is drawn outside it.
  halfSizePc: 30000, slabHalfPc: 2400,
  // The disc: exponential in radius, tapered to nothing from discEdgePc[0] to discEdgePc[1] (the taper's start ragged by noise).
  discScalePc: 5000, discEdgePc: Object.freeze([12000, 20500]), edgeRaggedPc: 2500,
  // The arms (SPIRAL's phases and pitch): their half-width, a noise wobble of their centre line, light on and between them.
  armHalfWidthPc: 560, wobblePc: 300, armGain: 2.4, interArm: 0.25,
  // The Local Arm (Orion Spur), ILLUSTRATIVE: a short arm through the Sun's azimuth, its ridge this far from the centre at the Sun's
  // azimuth, this pitch, this strength and width (a share of the arms'), and this half-extent in azimuth (radians, a Gaussian).
  localArm: Object.freeze({ radiusPc: 8050, pitchDeg: 12, strength: 0.9, widthShare: 0.75, azimuthSigma: 0.5 }),
  // Dust lanes on each arm's inner edge, and a fine dust that mottles the inner disc: optical depths face-on.
  dustOffsetPc: 360, dustHalfWidthPc: 150, dustDepth: 1.0, mottleDepth: 0.3, mottleScalePc: 7000,
  // The bulge and core, seen through their depth (a flattened Gaussian along each line of sight), and the bar.
  coreSigmaPc: 420, coreLight: 1.6, bulgeSigmaPc: 1300, bulgeLight: 0.45, bulgeFlat: 0.6, barLight: 1.2,
  // Pink star-forming knots on the arms' outer flanks: at most one in each cell of this size (this share of cells), a
  // Gaussian of radius knotRadiusPc[0] to [1], and a soft pink haze about it; fewer outwards (an exponential of knotScalePc).
  knotCellPc: 350, knotShare: 0.6, knotRadiusPc: Object.freeze([30, 60]), knotLight: 4.5, knotHaze: 0.3, knotScalePc: 6000,
  // Inside the arms, a warm lens about the bar fills the disc (its light at the centre, its scale).
  lensLight: 0.7, lensScalePc: 2400,
  // The halo: faint and blue, out to haloEdgePc (drawn in the face-on picture only).
  haloScalePc: 8000, haloLight: 0.12, haloEdgePc: Object.freeze([16000, 28000]),
  // The light the whole glow is drawn with, in display units (the screen's 0..1, added).
  gain: 0.85, exposureSlope: 0.9, exposureShortSidePx: 800, exposureScreen: 1.85, exposureScreenRange: Object.freeze([0.3, 2.6]),
  // A short screen's lift (glowScreen) is taken from this distance from the centre to this one (pc; a smoothstep), so a
  // phone's core and bar are drawn at a desktop's exposure and the disc beyond, where the measured stars meet it, at the
  // whole lift as v160 drew it (their grid, COVER, reaches 4.2 kpc from the centre, faded over its outer 500 pc; with the
  // lift ending at 7 kpc instead, a phone's hand-over at 10^20.15 m showed a step of 0.30 (ln) at 5 to 7 kpc).
  screenLiftPc: Object.freeze([2500, 5000]),
  // The shoulder keeps the hue of bright light (compressed by its brightest channel), whitening it only from whiteFrom[0]
  // to whiteFrom[1] (in units of the shoulder's scale): the core burns white, the bar stays warm.
  whiteFrom: Object.freeze([8, 24]),
  // An inclined disc is seen through more of its depth: up to this many times its face-on light.
  pathMax: 3,
  // Seen edge-on: the thin disc's scale height (McMillan 2017, as the simulated stars: galaxy_params / galaxy.py's note,
  // 0.3 kpc), a thick disc's share of the light and its height (McMillan 2017's 0.9 kpc; the share ILLUSTRATIVE), and the
  // dust's scale height (ILLUSTRATIVE). The march takes over from the face-on picture as the view's elevation falls from
  // edgeOn[1] to edgeOn[0] (sine of the angle to the plane), only from the Galaxy's scale out (volumeLog, log10 m).
  thinHeightPc: 300, thickHeightPc: 900, thickShare: 0.12, dustHeightPc: 70, diffuseDust: 0.08,
  // The marched light's share: seen edge-on the disc's light piles up along tens of kpc and would burn to white.
  edgeOnGain: 0.8,
  // Seen edge-on the arms overlap along the line of sight: the march takes their mean strength and their lanes' mean dust.
  edgeOnArms: 0.35, edgeOnLaneDust: 0.3,
  edgeOn: Object.freeze([0.1, 0.3]), volumeLog: Object.freeze([19.9, 20.4]),
  // Samples of the march along a view ray, by device tier (tiers.js); the governor halves them.
  marchSteps: Object.freeze({ phone: 12, tablet: 16, desktop: 24 }), marchMax: 24,
  // Colours (display choices): the old light between the arms (inner, outer), the arms' light (inner, outer), the young
  // light on their ridges, the bar and lens, the bulge's outskirts and core, the knots, the halo; dust reddens as
  // exp(-tau * reddening).
  colour: Object.freeze({
    interInner: Object.freeze([1.0, 0.84, 0.62]), interOuter: Object.freeze([0.62, 0.72, 1.0]),
    armInner: Object.freeze([1.0, 0.93, 0.84]), armOuter: Object.freeze([0.55, 0.7, 1.0]),
    young: Object.freeze([0.74, 0.85, 1.0]), bar: Object.freeze([1.0, 0.74, 0.4]), lens: Object.freeze([1.0, 0.8, 0.55]),
    bulge: Object.freeze([1.0, 0.76, 0.46]), core: Object.freeze([1.0, 0.93, 0.8]),
    knot: Object.freeze([1.0, 0.36, 0.62]), halo: Object.freeze([0.55, 0.68, 1.0]), reddening: Object.freeze([1.0, 1.3, 1.7])
  }),
  // Where the colour turns from inner to outer (pc).
  outerFromPc: Object.freeze([7000, 14000])
});

/** The governor's scale (>= 1, layers/bodies.js setGovernorScale's) past which the knots go, then the dust's fine detail and half the march. */
export const GLOW_DROP = Object.freeze({ knots: 1.2, detail: 1.5 });

/**
 * What the glow draws at this tier and governor scale: the knots, the dust's fine detail (filaments and mottling),
 * and the march's samples. The knots go first, then the detail and half the samples.
 * @param {string} tier @param {number} governorScale  >= 1
 */
export function glowDetail(tier, governorScale = 1) {
  const full = GLOW.marchSteps[/** @type {'phone'|'tablet'|'desktop'} */ (tier)] ?? GLOW.marchSteps.desktop;
  return { knots: governorScale <= GLOW_DROP.knots, detail: governorScale <= GLOW_DROP.detail,
    steps: governorScale <= GLOW_DROP.detail ? full : Math.max(6, Math.round(full / 2)) };
}

/** The measured stars' grid: about the Sun in the Galactic plane, counts by absolute magnitude (display machinery). */
export const COVER = Object.freeze({
  halfSizePc: 4000, cells: 128,
  // Absolute G in 1-magnitude bins from magBins[0] to magBins[1] (12 bins, three RGBA textures); brighter stars count in
  // the first bin, fainter ones are left out (they are below every limit the hand-over reaches).
  magBins: Object.freeze([-9, 3]),
  // The smoothing, in cells (Gaussian sigma).
  blurCells: 1
});
export const COVER_BINS = COVER.magBins[1] - COVER.magBins[0];
/** The absolute magnitude a bin stands for (its middle). @param {number} b */
export const coverBinMag = (b) => COVER.magBins[0] + b + 0.5;

/**
 * The light of a measured star's sprite, per CSS px^2 of its square, in the screen's units: shaders/points.js
 * POINTS_FRAGMENT's Gaussian exp(-3 r^2) over the sprite's disc, pi (1 - e^-3) / 3 of its radius^2, a quarter of the
 * square of its width. Times POINT_PX^2 (exposure.js) and rule H8's size growth, it is the light one star adds.
 */
export const SPRITE_LIGHT = Math.PI * (1 - Math.exp(-3)) / 3 / 4;

/** A star's colour from its BP-RP (the twin of shaders/points.js STAR_COLOUR_GLSL; keep the two in step). @param {number} bpRp */
export function starColour(bpRp) {
  const mix = (/** @type {number[]} */ a, /** @type {number[]} */ b, /** @type {number} */ t) => a.map((v, k) => v + (b[k] - v) * t);
  let c = mix([0.66, 0.76, 1.0], [1.0, 0.97, 0.92], smoothstep(-0.3, 0.6, bpRp));
  c = mix(c, [1.0, 0.86, 0.62], smoothstep(0.6, 1.4, bpRp));
  return mix(c, [1.0, 0.62, 0.42], smoothstep(1.4, 3.0, bpRp));
}

/**
 * The light rule H8 gives one star as its dot's light times its area (POINTS_FRAGMENT's sprite), relative to a faint
 * point: l (1 + 2 l^2)^2 for a light l (0..1, after the galaxy-scale dimming). Mirrored in GLSL (measuredLightGlsl).
 * @param {number} l
 */
export const starDotEnergy = (l) => l * (1 + 2 * l * l) ** 2;

/** An empty grid of the measured stars (addToCover fills it). */
export function newCover() {
  const n = COVER.cells * COVER.cells;
  return { counts: new Float32Array(n * COVER_BINS), colour: new Float64Array(n * 3), weight: new Float64Array(n), stars: 0 };
}

/**
 * Add measured stars (milkyway_stars) to the grid: per cell, their counts by absolute G, and their mean colour
 * (weighted by their light, 10^(-0.4 abs_g)). A star without a measured abs_g is left out (drawn as a faint red dwarf,
 * it adds no light at these scales); one without BP-RP counts as white, as the stars' shader draws it.
 * @param {ReturnType<typeof newCover>} cover
 * @param {ArrayLike<number>} points  lattice x, y, z, cls per point
 * @param {{centre: readonly number[], step: number}} lattice  pc about the SSB
 * @param {ArrayLike<number> | null} absBins  abs_g bins, or null
 * @param {{min: number, max: number, max_bin: number, missing?: number} | null} absScale
 * @param {ArrayLike<number> | null} [colourBins]  bp_rp bins, or null
 * @param {{min: number, max: number, max_bin: number, missing?: number} | null} [colourScale]
 */
export function addToCover(cover, points, lattice, absBins, absScale, colourBins = null, colourScale = null) {
  if (!absBins || !absScale) return;
  const n = COVER.cells, cell = 2 * COVER.halfSizePc / n, sun = icrsToGalactocentric([0, 0, 0]);
  const { x: X, y: Y } = GALACTOCENTRIC, c = GALACTOCENTRIC.centrePc;
  for (let i = 0; i < points.length / 4; i++) {
    const bin = absBins[i];
    if (bin === absScale.missing) continue;
    const abs = absScale.min + bin * (absScale.max - absScale.min) / absScale.max_bin;
    const b = Math.max(0, Math.floor(abs - COVER.magBins[0]));
    if (b >= COVER_BINS) continue;
    const d0 = lattice.centre[0] + lattice.step * points[4 * i] - c[0];
    const d1 = lattice.centre[1] + lattice.step * points[4 * i + 1] - c[1];
    const d2 = lattice.centre[2] + lattice.step * points[4 * i + 2] - c[2];
    const gx = X[0] * d0 + X[1] * d1 + X[2] * d2 - sun[0], gy = Y[0] * d0 + Y[1] * d1 + Y[2] * d2 - sun[1];
    const ix = Math.floor(gx / cell + n / 2), iy = Math.floor(gy / cell + n / 2);
    if (ix < 0 || iy < 0 || ix >= n || iy >= n) continue;
    const k = iy * n + ix;
    cover.counts[k * COVER_BINS + b] += 1;
    const cb = colourBins ? colourBins[i] : null;
    const rgb = colourScale && cb != null && cb !== colourScale.missing
      ? starColour(colourScale.min + cb * (colourScale.max - colourScale.min) / colourScale.max_bin) : [1, 1, 1];
    const w = 10 ** (-0.4 * Math.max(abs, COVER.magBins[0]));
    for (let ch = 0; ch < 3; ch++) cover.colour[3 * k + ch] += w * rgb[ch];
    cover.weight[k] += w;
    cover.stars++;
  }
}

/**
 * The grid as textures: the counts smoothed (a separable Gaussian, bounded; counts are kept, only spread), faded to
 * zero over the grid's outer eighth (no step where it ends), as floats in three RGBA textures (bins 0-3, 4-7, 8-11,
 * row-major, x fastest, from the corner at -halfSizePc about the Sun); and each cell's mean colour as RGBA bytes.
 * @param {ReturnType<typeof newCover>} cover
 */
export function coverTextures(cover) {
  const n = COVER.cells, B = COVER_BINS, R = Math.ceil(3 * COVER.blurCells);
  const k = Array.from({ length: 2 * R + 1 }, (_, j) => Math.exp(-0.5 * ((j - R) / COVER.blurCells) ** 2));
  const kSum = k.reduce((a, b) => a + b, 0);
  const tmp = new Float32Array(n * n * B), out = new Float32Array(n * n * B);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) for (let b = 0; b < B; b++) {
    let a = 0;
    for (let j = -R; j <= R; j++) { const xx = x + j; if (xx >= 0 && xx < n) a += k[j + R] * cover.counts[(y * n + xx) * B + b]; }
    tmp[(y * n + x) * B + b] = a / kSum;
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const edge = Math.min(1, Math.max(0, Math.min(x, y, n - 1 - x, n - 1 - y) / (n / 8)));
    for (let b = 0; b < B; b++) {
      let a = 0;
      for (let j = -R; j <= R; j++) { const yy = y + j; if (yy >= 0 && yy < n) a += k[j + R] * tmp[(yy * n + x) * B + b]; }
      out[(y * n + x) * B + b] = edge * a / kSum;
    }
  }
  const counts = [0, 1, 2].map((t) => {
    const tex = new Float32Array(n * n * 4);
    for (let i = 0; i < n * n; i++) for (let ch = 0; ch < 4; ch++) tex[4 * i + ch] = out[i * B + 4 * t + ch];
    return tex;
  });
  const colour = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    const w = cover.weight[i];
    for (let ch = 0; ch < 3; ch++) colour[4 * i + ch] = w > 0 ? Math.round(255 * cover.colour[3 * i + ch] / w) : 255;
    colour[4 * i + 3] = 255;
  }
  return { counts, colour };
}

/**
 * The light the measured stars add per CSS px^2 of the screen, in the screen's units, about a cell where they number
 * counts[b] per magnitude bin (in a cell of COVER's size): each star's dot (SPRITE_LIGHT POINT_PX^2 starDotEnergy of its
 * rule-H8 light) over the cell's area on the screen. Mirrored in GLSL (measuredLightGlsl); the browser suite compares the
 * drawn hand-over with the glow alone.
 * @param {ArrayLike<number>} counts  per bin
 * @param {{limit: number, dim: number, distPc: number, focalCssPx: number, cosView: number}} view
 *   limit: magLimit(d) (handover.js); dim: measuredStarDim times the model's fade; distPc: eye to the cell;
 *   focalCssPx: the projection's focal length in CSS px; cosView: |cos| of the view's angle to the plane's normal
 */
export function measuredLight(counts, { limit, dim, distPc, focalCssPx, cosView }) {
  const mu = 5 * Math.log10(distPc / 10);
  let s = 0;
  for (let b = 0; b < COVER_BINS; b++) s += counts[b] * starDotEnergy(dim * Math.min(1, Math.max(0, (limit - mu - coverBinMag(b)) / MAG_RANGE)));
  const cellPc = 2 * COVER.halfSizePc / COVER.cells;
  return SPRITE_LIGHT * POINT_PX * POINT_PX * s * distPc * distPc / (cellPc * cellPc * focalCssPx * focalCssPx * Math.max(cosView, 1 / GLOW.pathMax));
}

const TAN_GLOW = TAN_PITCH, SIN_GLOW = SIN_PITCH;
const L_ARM = GLOW.localArm, TAN_LOCAL = Math.tan(L_ARM.pitchDeg * Math.PI / 180), SIN_LOCAL = Math.sin(L_ARM.pitchDeg * Math.PI / 180);
/** The Sun's Galactocentric azimuth, the Local Arm's middle. */
const SUN_PHI = (() => { const s = icrsToGalactocentric([0, 0, 0]); return Math.atan2(s[1], s[0]); })();

/**
 * The glow's arms at Galactocentric (x, y) pc in the plane, without the noise
 * the shader adds: the summed strength of the four arms and the Local Arm (0
 * between them, the arm's strength on its centre line) and the dust lanes'
 * face-on optical depth. Mirrored in GLSL by shaders/galaxymodel.js GLOW_FRAGMENT.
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
  const local = localArm(r, phi);
  arms += local.arms; dust += local.dust;
  const ring = smoothstep(0.7 * SPIRAL.armStartPc, 1.05 * SPIRAL.armStartPc, r);
  return { arms: arms * ring, dust: dust * ring };
}

/**
 * The Local Arm (ILLUSTRATIVE): its light and dust at radius r, azimuth phi.
 * @param {number} r @param {number} phi
 */
export function localArm(r, phi) {
  const along = Math.log(r / L_ARM.radiusPc) / TAN_LOCAL;           // the ridge's azimuth here, from the Sun's
  const s = r * SIN_LOCAL * wrapPi(phi - SUN_PHI - along);
  const w = GLOW.armHalfWidthPc * L_ARM.widthShare, a = L_ARM.strength * Math.exp(-0.5 * (along / L_ARM.azimuthSigma) ** 2);
  return { arms: a * Math.exp(-0.5 * (s / w) ** 2),
    dust: GLOW.dustDepth * a * Math.exp(-0.5 * ((s - GLOW.dustOffsetPc * L_ARM.widthShare) / GLOW.dustHalfWidthPc) ** 2) };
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

/** @param {readonly number[]} a @param {readonly number[]} b @param {number} t */
const mix3 = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);

/**
 * The colour (r, g, b, max 1) of the disc's light at Galactocentric (x, y) pc, without noise: the old light between the
 * arms, the arms' light, blue-white young light on their ridges; warm inside, blue outside. Mirrored in GLSL.
 * @param {number} x @param {number} y
 */
export function glowColour(x, y) {
  const r = Math.hypot(x, y), { arms } = glowArms(x, y), C = GLOW.colour;
  const outer = smoothstep(GLOW.outerFromPc[0], GLOW.outerFromPc[1], r);
  const arm = mix3(C.armInner, C.armOuter, outer), inter = mix3(C.interInner, C.interOuter, outer);
  const c = mix3(mix3(inter, arm, Math.min(1, 2 * arms)), C.young, 0.5 * Math.min(1, arms) * (1 - 0.5 * outer));
  const m = Math.max(...c);
  return c.map((v) => v / m);
}

/**
 * The thin disc's light seen edge-on, relative to its middle, at height z pc, through the dust lane (no dust in front):
 * how the march's emission and absorption stack up along a ray in the plane (the thick disc left out).
 * Emission exp(-|z|/h), the lane's optical depth tauMid exp(-|z|/hd) at the middle: a dark line in a thin bright band.
 * @param {number} z @param {number} tauMid  the lane's optical depth along the ray at z = 0
 */
export const edgeOnProfile = (z, tauMid) => Math.exp(-Math.abs(z) / GLOW.thinHeightPc)
  * (1 - Math.exp(-tauMid * Math.exp(-Math.abs(z) / GLOW.dustHeightPc))) / Math.max(1e-9, tauMid * Math.exp(-Math.abs(z) / GLOW.dustHeightPc));

/**
 * The glow's exposure. The measured stars are drawn as dots of a fixed size in pixels, so their light per area of
 * the screen grows with the camera's distance (rule H8's limiting magnitude), about as d^0.9 at the Milky Way's
 * scales, and as the screen's short side shrinks, nearly as its -1.85th power (both measured on the drawn map:
 * 10^20.15 to 10^20.9 m; 1200 x 800, 600 x 400 and 390 x 844 CSS px). The glow follows both so that it meets the
 * real stars at about the same brightness (the shader's shoulder keeps the hue of bright light, so a phone's disc keeps
 * its colours): 1 at the Milky Way rung on an 800 px short side, the distance held between 10^19.8 and 10^21.1 m and the
 * screen's part within GLOW.exposureScreenRange.
 * @param {number} logD @param {number} [shortSidePx]  the view's short side, CSS px
 */
export const glowExposure = (logD, shortSidePx = GLOW.exposureShortSidePx) => 10 ** (GLOW.exposureSlope * (Math.min(21.1, Math.max(19.8, logD)) - 20.9))
  * glowScreen(shortSidePx);

/**
 * The screen's part of the glow's exposure (glowExposure): 1 on an 800 px short side, about its -1.85th power within
 * GLOW.exposureScreenRange (2.6 on a 390 px phone).
 * @param {number} shortSidePx  the view's short side, CSS px
 */
export function glowScreen(shortSidePx) {
  return Math.min(GLOW.exposureScreenRange[1], Math.max(GLOW.exposureScreenRange[0], (GLOW.exposureShortSidePx / Math.max(1, shortSidePx)) ** GLOW.exposureScreen));
}

/**
 * The screen's part of the glow's exposure at a distance r pc from the Galactic centre (galaxyglow.js; GLSL in
 * shaders/galaxymodel.js GLOW_FRAGMENT, where r is the view ray's closest approach to the centre: face-on, the plane
 * point's radius): on a short screen (glowScreen > 1) the lift is 1 within GLOW.screenLiftPc[0] and the whole lift from
 * GLOW.screenLiftPc[1] out, a smoothstep between. v160 lifted the whole glow (2.6 times on a 390 px phone), and the
 * shoulder burnt the bulge, the bar and the inner dust lanes to a flat white; now a phone's core is drawn as a
 * desktop's, and the disc where the measured stars meet it is lifted as before (their dots pile up on a short screen).
 * A screen of 800 px or wider: its glowScreen everywhere, as before.
 * @param {number} r  pc @param {number} screen  glowScreen
 */
export function glowScreenAt(r, screen) {
  if (!(screen > 1)) return screen;
  return 1 + (screen - 1) * smoothstep(GLOW.screenLiftPc[0], GLOW.screenLiftPc[1], r);
}

/**
 * The share of their light the simulated stars keep on a short screen at r pc from the centre, beyond simulatedScreen
 * (which holds their piled-up dots at the glow's lift): where the glow is not lifted (glowScreenAt), neither is their
 * sparkle, else the core's sparkle alone burns it white. 1 on a screen of 800 px or wider. Mirrored in GLSL
 * (shaders/galaxymodel.js MILKY_WAY_APPEARANCE, with uGlowScreen = max(1, glowScreen)).
 * @param {number} r  pc @param {number} shortSidePx  CSS px
 */
export function simulatedLift(r, shortSidePx) {
  const screen = Math.max(1, glowScreen(shortSidePx));
  return glowScreenAt(r, screen) / screen;
}

/**
 * Where the measured stars crowd past the glow (a cluster's line-of-sight finger from parallax errors, seen from galaxy
 * scale as a straight streak), the share of the light already drawn there that the glow keeps (shaders/galaxymodel.js
 * GLOW_FRAGMENT writes it as alpha; galaxyglow.js blends the screen by it): the glow's own light over the measured stars'
 * mean light, at most 1, applied as far as the stars follow the glow's pattern (galaxymodel.js measuredFollow: 0 near,
 * 1 at the Milky Way rung). A display choice like measuredStarDim: no star is removed or moved, and with "Real data
 * only" there is no glow and nothing is scaled.
 * @param {number} glow  the glow's light (luminance, display units) @param {number} stars  the measured stars' mean light there
 * @param {number} follow  0..1
 */
export function measuredCrowding(glow, stars, follow) {
  const f = followEase(follow);
  return stars > glow ? 1 - f + f * glow / stars : 1;
}

/**
 * The dust a simulated star is seen through edge-on (ILLUSTRATIVE; shaders/galaxymodel.js MILKY_WAY_APPEARANCE): its
 * face-on optical depth at the centre (falling off as the glow's mottling, GLOW.mottleScalePc), and the longest path
 * through the layer, in layer thicknesses (a grazing view meets the disc's edge before more).
 */
export const SIMULATED_DUST_FACE = 3, SIMULATED_DUST_PATH = 40;

/**
 * The simulated stars' light on a small screen, against a desktop's: their dots are of a fixed size in CSS px, so on a
 * short screen they pile up as about its -1.85th power per area (glowExposure), while the glow follows only within
 * GLOW.exposureScreenRange; this factor (at most 1) keeps the sparkle in the same balance with the glow as on a desktop.
 * @param {number} shortSidePx  the view's short side, CSS px
 */
export const simulatedScreen = (shortSidePx) => {
  const piled = (GLOW.exposureShortSidePx / Math.max(1, shortSidePx)) ** GLOW.exposureScreen;
  return Math.min(1, Math.min(GLOW.exposureScreenRange[1], Math.max(GLOW.exposureScreenRange[0], piled)) / piled);
};

/** How far the edge-on march may take over (0 near home, 1 from the Galaxy's scale out). @param {number} logD */
export const glowVolume = (logD) => smoothstep(GLOW.volumeLog[0], GLOW.volumeLog[1], logD);

// ---- The measured stars at galaxy scale (DISPLAY SETTINGS) ---------------------
//
// Seen from far enough to frame the whole disc, the measured stars (Gaia, within a few kpc of the Sun) are drawn as
// dots of a fixed size with the light rule H8 gives them, and read as a bright, speckled patch laid on the
// illustrative glow. So while the glow is drawn, as the view pulls back from MEASURED_DIM.nearLog to
// MEASURED_DIM.farLog the measured stars' light is scaled down to MEASURED_DIM.light (and with it the growth of
// a bright star's dot, rule H8's apparentSizeScale), and the glow gives way to the light they still add (it
// subtracts it, measuredLight), so the Sun's neighbourhood keeps the glow's own brightness and colour. A display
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
 * The factor the measured Milky Way stars' light is drawn with (and the light the glow gives way to scaled by), at
 * camera distance 10^logD m: 1 nearer than MEASURED_DIM.nearLog or whenever the glow is not drawn ("Real data only",
 * or the simulated stars not loaded), MEASURED_DIM.light from MEASURED_DIM.farLog out, smooth and monotonic between.
 * @param {number} logD @param {boolean} glowOn  the glow is drawn (galaxyglow.js: not real-only, simulated stars loaded)
 */
export const measuredStarDim = (logD, glowOn) => (glowOn
  ? 1 - (1 - MEASURED_DIM.light) * smoothstep(MEASURED_DIM.nearLog, MEASURED_DIM.farLog, logD) : 1);

/**
 * How the measured stars follow the glow's pattern as they are dimmed (display choices): where the glow's smooth face-on
 * light (glowDisc) is fainter than at the Sun, a measured star keeps that share of its light, at least `least`, in step
 * with the dimming (none at nearLog, all from farLog). So Gaia's stars sit within the arms and gaps of the glow, and no
 * finger of them (their distances spread along the line of sight) pokes out into a dark gap. sunLight: glowDisc at the Sun.
 */
export const MEASURED_FOLLOW = Object.freeze({ least: 0.15, sunLight: (() => { const s = icrsToGalactocentric([0, 0, 0]); return glowDisc(s[0], s[1]); })() });

/**
 * The share of its light a measured star at Galactocentric (x, y) pc keeps for the glow's pattern, at camera distance
 * 10^logD m with the glow drawn or not (1 without it, and near). Mirrored in GLSL (shaders/galaxymodel.js FOLLOW_GLSL).
 * @param {number} x @param {number} y @param {number} logD @param {boolean} glowOn
 */
export function measuredFollow(x, y, logD, glowOn) {
  const follow = followEase((1 - measuredStarDim(logD, glowOn)) / (1 - MEASURED_DIM.light));
  return 1 + (Math.min(1, Math.max(MEASURED_FOLLOW.least, glowDisc(x, y) / MEASURED_FOLLOW.sunLight)) - 1) * follow;
}

/**
 * How far the measured stars take the glow's pattern (measuredFollow) and are kept within it (measuredCrowding) as their
 * dimming goes from none (0) to full (1): early, a cubic ease out, so that a cluster's line-of-sight finger (a straight
 * streak of stars) does not stand out over the faint glow while the view pulls back through the hand-over (v160 took
 * the pattern in step with the dimming: at 10^20.35 to 10^20.7 m the finger showed). 0 and 1 are kept: the stars as they
 * are near, the rung's picture unchanged. Mirrored in GLSL (shaders/galaxymodel.js followEase).
 * @param {number} follow  0..1
 */
export function followEase(follow) {
  const t = 1 - Math.min(1, Math.max(0, follow));
  return 1 - t * t * t;
}

/** The legend's line while the measured stars are dimmed (galaxyLegendLines). */
export const MEASURED_DIM_LEGEND = 'At this scale the measured stars are dimmed to sit within the illustrative glow; '
  + '"Real data only" shows them at full brightness.';

/**
 * The glow's weight this frame: the model's fade, and 0 with "Real data only" or before the simulated stars load
 * (the legend flags the glow with them).
 * @param {FrameState} fs @param {{realOnly: boolean, simLoaded: boolean}} state
 */
export const glowWeight = (fs, { realOnly, simLoaded }) => (realOnly || !simLoaded ? 0 : milkyWayFade(fs));

/** Metres in a parsec (units.js PC_M; repeated so this module stays free of imports beyond handover.js and exposure.js). */
const PC_IN_M = 3.0856775814913673e16;

/**
 * The uniforms the Milky Way's appearance reads (the point layer's `uniforms`):
 * the Galactic centre seen from the eye, in units of d.
 * @param {FrameState} fs
 */
export function milkyWayUniforms(fs) {
  const ssb = fs.origins.SSB, c = GALACTOCENTRIC.centrePc.map((v) => v * PC_IN_M);
  return { uGalCx: (ssb[0] + c[0] - fs.eye[0]) / fs.d, uGalCy: (ssb[1] + c[1] - fs.eye[1]) / fs.d, uGalCz: (ssb[2] + c[2] - fs.eye[2]) / fs.d,
    uGalVolume: glowVolume(Math.log10(fs.d)), uSimScreen: simulatedScreen(Math.min(fs.cssW, fs.cssH)),
    uGlowScreen: Math.max(1, glowScreen(Math.min(fs.cssW, fs.cssH))) };
}
