// Map of the universe: what is in the map. The one place where layers are
// put together, so that mode.js stays about the mode's life and each layer
// stays about itself. A stream adds its layer with one line here when it is
// integrated; the order added is the draw order within each pass.

import { createLayerRegistry } from './layer.js';
import { createEdgeLayer } from './layers/edge.js';
import { createPointLayer } from './layers/points.js';
import { regionFade, censusWeight } from './handover.js';
import { WEB_REAL, WEB_FILL } from './data.js';
import { KPC_M } from './units.js';
import { STAR_APPEARANCE, BRIGHT_STAR_APPEARANCE, GALAXY_APPEARANCE, SMALL_BODY_APPEARANCE } from './shaders/points.js';
import { smallBodyPoints, spacecraftMarkers, SMALL_BODY_STEP_M } from './smallbodies.js';
import { LOCALVOLUME, localVolumePoints } from './localgroup.js';
import { markersFromEnvelope } from './markers.js';
import { createBodiesLayer } from './layers/bodies.js';
import { solarSystemAt } from './solarsystem.js';
import { SUN_ABS_MAG } from './bodies.js';
import { CLS_SOURCE_SHIFT } from './data.js';
import { latticeOf } from './layer.js';
import { GALAXY_MODEL_LAYERS, MILKY_WAY_LAYERS, ANDROMEDA_STARS, ANDROMEDA_GLOW_IDS, milkyWayFade, andromedaFade,
  andromedaGlowWeight, headerProblem, galaxyLegendLines } from './galaxymodel.js';
import { MILKY_WAY_APPEARANCE, ANDROMEDA_APPEARANCE } from './shaders/galaxymodel.js';

/** @typedef {import('../types/map-engine.js').Renderer} Renderer */
/** @typedef {import('../types/map-engine.js').Scene} Scene */
/** @typedef {import('../types/map-engine.js').FrameState} FrameState */

// Rule H4 for the galaxy web: it fades in as the EYE leaves the Milky Way,
// 10^21.15 to 10^21.75 m from the Galactic centre (ENGINE-DESIGN 2.4), so a
// view of the Galaxy is not painted over by the universe behind it. The
// anchor is the Galactic centre seen from Earth (RA 266.405, Dec -28.936,
// 8.2 kpc); the Sun's 1 AU offset is nothing at this scale.
const GALACTIC_CENTRE_M = (() => {
  const a = 266.405 * Math.PI / 180, b = -28.936 * Math.PI / 180, r = 8.2 * KPC_M;
  return [r * Math.cos(b) * Math.cos(a), r * Math.cos(b) * Math.sin(a), r * Math.sin(b)];
})();
const WEB_FADE = { anchorM: GALACTIC_CENTRE_M, fromLog: 21.15, toLog: 21.75 };
/**
 * Light per web point. Points add linearly and nothing tone-maps them yet
 * (the renderer stream's HDR pipeline), so a modest value keeps dense
 * regions from burning out to white.
 */
const WEB_LIGHT = 0.45;
/**
 * Interim exposure for the web, until the HDR pipeline measures it. The
 * number of points landing on a pixel grows with the camera distance, so
 * beyond WEB_EXPOSURE_FULL_M the light per point falls as d^-1.5 (between
 * the d^-2 of a filled sheet and the d^-1 of thin filaments, chosen by eye
 * on the first real build): the web keeps its texture when a whole survey
 * fits on screen, in place of a white blot. Never below WEB_EXPOSURE_FLOOR,
 * so the surveys still show as a glow around Earth in the widest view.
 */
const WEB_EXPOSURE_FULL_M = 1e25;
const WEB_EXPOSURE_FLOOR = 0.008;
/** @param {number} d */
export const webExposure = (d) => Math.max(WEB_EXPOSURE_FLOOR, Math.min(1, (WEB_EXPOSURE_FULL_M / d) ** 1.5));
const webFade = (() => {
  const region = regionFade(WEB_FADE);
  return (/** @type {FrameState} */ fs) => region(fs) * webExposure(fs.d);
})();

/** cls source of a value the engine computes from a model, not a catalogue point (FORMATS.md 2: 9 model). */
const SOURCE_MODEL = 9;
export const STARS_NEAR = 'stars_near', STARS_BRIGHT = 'stars_bright', STARS_NAMED = 'stars_named';
// Rule H4 for the measured stars around the Sun (about 100 pc): the bubble
// fades as the EYE leaves it, 10^19.3 to 10^20.1 m from home (ENGINE-DESIGN
// 2.4), because beyond it nothing is measured: the fade is the edge of the
// data, said plainly in the legend (JOURNEY.md T3). Home is Earth; the Sun's
// 1 AU offset is nothing at this scale.
const STARS_FADE = { anchorM: [0, 0, 0], fromLog: 19.3, toLog: 20.1, fadeOut: true };

/** The data layers this scene draws points for, in the order they load: file jobs for any other point layer are not fetched. */
export const POINT_LAYERS = Object.freeze([WEB_REAL, WEB_FILL, STARS_NEAR, STARS_BRIGHT, ...GALAXY_MODEL_LAYERS]);
export const SMALLBODIES = 'smallbodies', SPACECRAFT = 'spacecraft';
/** JSON layers the scene itself turns into drawing (the rest are markers only). */
export const SCENE_JSON_LAYERS = Object.freeze([LOCALVOLUME, STARS_NAMED, SPACECRAFT]);
/** The bodies' pictures: image layer -> body id (equirectangular maps, centred on longitude 0). */
const PICTURE_LAYERS = Object.freeze({ earth_color: 'earth', moon_color: 'moon' });
/** Other files the scene draws (SBF1 small bodies, the globes' pictures). */
export const SCENE_OTHER_LAYERS = Object.freeze([SMALLBODIES, ...Object.keys(PICTURE_LAYERS)]);
// Rule H4 for the belts of small bodies, anchored on the Sun wherever the
// clock puts it: they fade in as the eye leaves the inner planets (from
// 10^11.4 to 10^11.9 m from the Sun, so the Earth and Moon views are not
// painted over) and out beyond the Kuiper belt (10^14.5 to 10^15.5 m), where
// the Solar System becomes a point.
const BELTS_IN = { anchorM: [0, 0, 0], origin: /** @type {const} */ ('heliocentre'), fromLog: 11.4, toLog: 11.9 };
const BELTS_OUT = { anchorM: [0, 0, 0], origin: /** @type {const} */ ('heliocentre'), fromLog: 14.5, toLog: 15.5, fadeOut: true };
/** Light per small body: faint dots, many of them. */
const SMALL_BODY_LIGHT = 0.35;

/**
 * Build the layers of one map session on a renderer.
 * @param {Renderer} renderer
 * @returns {Scene}
 */
export function createScene(renderer) {
  const layers = createLayerRegistry(renderer);
  // Rule H7: inside the sphere the Local Volume covers, its measured
  // distances replace the surveys' redshift distances. Empty until it loads.
  /** @type {{origin: 'SSB'|'heliocentre'|'geocentre', radiusM: number} | null} */
  let localHole = null;
  /** @param {FrameState} fs */
  const webHole = (fs) => localHole && { centreM: fs.origins[localHole.origin], radiusM: localHole.radiusM };
  layers.add(createEdgeLayer());
  // The Solar System at the app clock: bodies at true size and their orbit guides.
  const bodies = createBodiesLayer();
  layers.add(bodies);
  // The Sun seen from afar is a star (rule H8): one point at the heliocentre,
  // hidden by the Sun's own sphere (depth) wherever that sphere is drawn.
  const sunStar = createPointLayer({ id: 'sun_star', appearance: STAR_APPEARANCE });
  layers.add(sunStar);
  sunStar.addPoints({
    points: Int32Array.from([0, 0, 0, 4 | (SOURCE_MODEL << CLS_SOURCE_SHIFT)]), simulated: false,
    lattice: { origin: 'heliocentre', centreM: [0, 0, 0], stepM: 1 },
    attrs: { abs_g: Uint8Array.of(0), bp_rp: Uint8Array.of(255) },
    attrScales: { abs_g: { min: SUN_ABS_MAG, max: SUN_ABS_MAG + 1, max_bin: 255 }, bp_rp: { min: -0.5, max: 4.5, max_bin: 254, missing: 255 } }
  });
  /** @type {{orbitsAu: Record<string, Float64Array>, atMs: number} | null} */
  let orbitsCache = null;
  const beltsIn = regionFade(BELTS_IN), beltsOut = regionFade(BELTS_OUT);
  const smallBodies = createPointLayer({ id: SMALLBODIES, appearance: SMALL_BODY_APPEARANCE, light: SMALL_BODY_LIGHT,
    fade: (fs) => beltsIn(fs) * beltsOut(fs) });
  layers.add(smallBodies);
  /** @type {import('./sbf.js').SbfFile | null} */ let sbf = null;
  /** @type {any} */ let spacecraft = null;
  /** @type {number | null} */ let bodiesAtMs = null;
  for (const id of [WEB_REAL, WEB_FILL]) layers.add(createPointLayer({ id, fade: webFade, light: WEB_LIGHT, hole: webHole }));
  layers.add(createPointLayer({ id: STARS_NEAR, appearance: STAR_APPEARANCE, fade: regionFade(STARS_FADE) }));
  // The naked-eye stars beyond the bubble (a stand-in, JOURNEY.md 6): a
  // selection by brightness as seen from Earth, so it hands over with the bubble.
  layers.add(createPointLayer({ id: STARS_BRIGHT, appearance: BRIGHT_STAR_APPEARANCE, fade: regionFade(STARS_FADE) }));
  // Rule H9: each galaxy as bright as it is, blending into one web point's light.
  const localVolume = createPointLayer({ id: LOCALVOLUME, appearance: GALAXY_APPEARANCE,
    uniforms: (fs) => ({ uCensus: censusWeight(fs.d), uCensusLight: WEB_LIGHT * webFade(fs) }) });
  layers.add(localVolume);
  // Andromeda's round glow, apart from the others: the stopgap until its real
  // stars load, then only its census light (H9), cross-fading with the model.
  /** @type {Set<string>} */ const modelsLoaded = new Set();
  const andromedaGlow = createPointLayer({ id: 'andromeda_glow', appearance: GALAXY_APPEARANCE,
    fade: (fs) => andromedaGlowWeight(fs.d, modelsLoaded.has(ANDROMEDA_STARS)),
    uniforms: (fs) => ({ uCensus: censusWeight(fs.d), uCensusLight: WEB_LIGHT * webFade(fs) }) });
  layers.add(andromedaGlow);
  // The galaxy models (galaxymodel.js): stars as stars (H1 to H9), the simulated ones in the simulated style.
  for (const id of GALAXY_MODEL_LAYERS) {
    const milkyWay = MILKY_WAY_LAYERS.includes(id);
    layers.add(createPointLayer({ id, appearance: milkyWay ? MILKY_WAY_APPEARANCE : ANDROMEDA_APPEARANCE,
      fade: milkyWay ? milkyWayFade : andromedaFade }));
  }
  let realOnly = false;
  return {
    layers,
    addPointFile(job, data) {
      if (GALAXY_MODEL_LAYERS.includes(job.layer)) {
        const problem = headerProblem(job.layer, data.header);
        if (problem) throw new Error(problem);
      }
      const layer = /** @type {any} */ (layers.get(job.layer));
      if (!layer?.addPoints) return false;
      layer.addPoints({ points: data.points, lattice: latticeOf(data.header), simulated: job.simulated,
        attrs: data.attrs, attrScales: data.header.attr_scales || null });
      if (GALAXY_MODEL_LAYERS.includes(job.layer)) modelsLoaded.add(job.layer);
      return true;
    },
    setRealOnly(on) {
      realOnly = !!on;
      for (const id of POINT_LAYERS) /** @type {any} */ (layers.get(id))?.setRealOnly?.(realOnly);
    },
    galaxyLegend: (fs) => galaxyLegendLines(fs, modelsLoaded, realOnly),
    setTime(date) {
      const ss = solarSystemAt(date, orbitsCache);
      orbitsCache = { orbitsAu: ss.orbitsAu, atMs: ss.orbitsAtMs };
      bodies.setState(ss);
      // Small bodies follow the clock (two-body motion). They are recomputed only when it moved.
      if (sbf && bodiesAtMs !== date.getTime()) {
        bodiesAtMs = date.getTime();
        const { points, cls } = smallBodyPoints(sbf, date);
        smallBodies.clear();
        smallBodies.addPoints({ points, simulated: false, lattice: { origin: 'heliocentre', centreM: [0, 0, 0], stepM: SMALL_BODY_STEP_M },
          attrs: { sbf_class: cls }, attrScales: { sbf_class: { min: 0, max: 255, max_bin: 255 } } });
      }
      const craft = spacecraft ? spacecraftMarkers(spacecraft, date) : [];
      return { sunM: ss.positionsM.sun, markers: [...ss.markers, ...craft] };
    },
    solarSystemInView(fs) { return beltsOut(fs) > 0; },
    addPicture(layer, image) {
      const body = /** @type {Record<string, string>} */ (PICTURE_LAYERS)[layer];
      if (!body) return false;
      bodies.setPicture(body, image);
      return true;
    },
    addSmallBodies(file) {
      sbf = file;
      bodiesAtMs = null;
    },
    addJson(layer, envelope) {
      if (layer === LOCALVOLUME) {
        const lv = localVolumePoints(envelope, { apart: ANDROMEDA_GLOW_IDS });
        localVolume.addPoints(lv.set);
        if (lv.apart.points.length) andromedaGlow.addPoints(lv.apart);
        localHole = lv.hole;
        return lv.markers;
      }
      if (layer === STARS_NAMED) return markersFromEnvelope('stars_named', envelope);
      if (layer === SPACECRAFT) { spacecraft = envelope; return []; }   // placed by setTime, at the clock
      return null;
    },
    dispose: () => layers.dispose()
  };
}
