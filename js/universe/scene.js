// Map of the universe: what is in the map. The one place where layers are
// put together, so that mode.js stays about the mode's life and each layer
// stays about itself. A stream adds its layer with one line here when it is
// integrated; the order added is the draw order within each pass.

import { createLayerRegistry } from './layer.js';
import { createEdgeLayer } from './layers/edge.js';

/**
 * Build the layers of one map session on a renderer.
 * @param {ReturnType<import('./gl.js').createRenderer>} renderer
 * @returns {{layers:ReturnType<typeof createLayerRegistry>, dispose:() => void}}
 */
export function createScene(renderer) {
  const layers = createLayerRegistry(renderer);
  layers.add(createEdgeLayer());
  return { layers, dispose: () => layers.dispose() };
}
