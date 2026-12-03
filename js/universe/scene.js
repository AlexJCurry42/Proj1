// Map of the universe: what is in the map. The one place where layers are
// put together, so that mode.js stays about the mode's life and each layer
// stays about itself. A stream adds its layer with one line here when it is
// integrated; the order added is the draw order within each pass.

import { createLayerRegistry } from './layer.js';
import { createEdgeLayer } from './layers/edge.js';
import { createPointLayer } from './layers/points.js';
import { regionFade } from './handover.js';
import { WEB_REAL, WEB_FILL } from './data.js';
import { KPC_M } from './units.js';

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

/** The data layers this scene draws points for: file jobs for any other point layer are not fetched. */
export const POINT_LAYERS = Object.freeze([WEB_REAL, WEB_FILL]);

/**
 * Build the layers of one map session on a renderer.
 * @param {Renderer} renderer
 * @returns {Scene}
 */
export function createScene(renderer) {
  const layers = createLayerRegistry(renderer);
  layers.add(createEdgeLayer());
  for (const id of POINT_LAYERS) layers.add(createPointLayer({ id, fade: webFade, light: WEB_LIGHT }));
  return { layers, dispose: () => layers.dispose() };
}
