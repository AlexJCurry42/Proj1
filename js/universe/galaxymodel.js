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
  [MILKYWAY_SIM]: 'Grey-violet stars in the Milky Way are simulated from a model of the Galaxy, where no star is measured. Not real stars.',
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
