// Map of the universe: the Layer contract and the registry that drives it.
// Everything the map draws is a layer: the web, the stars, the bodies, the
// rings, the edge. The renderer knows the passes, the registry knows the
// layers, and a layer knows only its own data (ENGINE-DESIGN.md 10.1).
//
// RULES EVERY LAYER KEEPS (the reviewer checks these; the precision test
// and the registry enforce what they can):
//  1. Positions are integer lattices (int16 from files, int32 for what the
//     engine computes) or unit meshes local to their own centre. A layer
//     never uploads a float world coordinate, and positions everything
//     through renderer.bindLattice / bindLocal and the shared GLSL.
//  2. Visibility is a product of the shared rules in handover.js. No
//     "if nearer than X" of its own.
//  3. Simulated data is never drawn, labelled or described as measured.
//  4. Every GPU object is made through the renderer and freed in dispose().
//  5. It leaves GL state as it found it, apart from the bound program,
//     vertex array, buffers and active texture.
//  6. It draws nothing unless prepare() ran for the same frame state.

import { unitMetres } from './units.js';

/**
 * @typedef {Object} LayerStats
 * @property {'empty'|'loading'|'ready'|'unavailable'|'failed'} state
 *           empty: nothing to draw yet. failed: it threw and the registry switched it off.
 * @property {number} resident  points (or items) held on the GPU
 * @property {number} drawn     points (or items) drawn in the last frame
 * @property {number} bytes     GPU bytes held
 */

/**
 * @typedef {Object} Layer
 * @property {string} id
 *           Unique. A layer fed by data files uses the file list's layer id, so files route to it by name.
 * @property {(renderer:ReturnType<import('./gl.js').createRenderer>) => void} init
 *           Build programs and static buffers. Called once, when added.
 * @property {(fs:import('./camera.js').FrameState, budget:{points:number}) => {want:number, bytes:number, animating?:boolean}} prepare
 *           Called once per frame before any pass: cull, choose detail, work out fades. Returns the
 *           points it wants to draw (0 for a layer that draws none), the GPU bytes it holds, and
 *           `animating: true` while something of its own is still changing (a fade in progress),
 *           which keeps the render loop awake for another frame.
 * @property {(fs:import('./camera.js').FrameState, pass:import('./gl.js').Pass) => void} [opaque]
 *           Solid bodies. Depth is written here and nowhere else.
 * @property {(fs:import('./camera.js').FrameState, pass:import('./gl.js').Pass) => void} [lines]
 *           Orbits, rings, outlines: alpha blended, premultiplied by nothing (SRC_ALPHA, ONE_MINUS_SRC_ALPHA).
 * @property {(fs:import('./camera.js').FrameState, pass:import('./gl.js').Pass) => void} [light]
 *           Points and glows: LINEAR light, added (ONE, ONE). Draw at most want x pass.pointScale points,
 *           with each point's light raised so the total does not change.
 * @property {(fs:import('./camera.js').FrameState) => Readonly<import('./labels.js').LabelRecord>[]} [labels]
 *           The records it offers for labelling this frame (built with labelRecord()).
 * @property {(fs:import('./camera.js').FrameState, xCss:number, yCss:number) => (Object|null)} [pick]
 *           What is under a screen point, or null.
 * @property {() => void} dispose  Free every GPU object. The layer is not used again.
 * @property {() => LayerStats} stats
 */

const REQUIRED = ['init', 'prepare', 'dispose', 'stats'];
const OPTIONAL = ['opaque', 'lines', 'light', 'labels', 'pick'];
const PASSES = ['opaque', 'lines', 'light'];

/**
 * A point file's lattice in metres, from its header (DATA-DESIGN A3): the
 * conversion is done once per file, in float64.
 * @param {{unit:string, origin:string, lattice:{center:number[], step:number}}} header
 * @returns {{origin:'geocentre'|'heliocentre'|'SSB', centreM:number[], stepM:number}}
 *          `centreM` is relative to the named origin; add FrameState.origins[origin] for the world position.
 */
export function latticeOf(header) {
  const m = unitMetres(header.unit);
  if (!['geocentre', 'heliocentre', 'SSB'].includes(header.origin)) throw new Error(`unknown origin "${header.origin}"`);
  const { center, step } = header.lattice;
  if (!(step > 0) || center?.length !== 3 || !center.every(Number.isFinite)) throw new Error('bad lattice in header');
  return { origin: header.origin, centreM: center.map((c) => c * m), stepM: step * m };
}

/**
 * The set of layers of one map session.
 * @param {ReturnType<import('./gl.js').createRenderer>} renderer
 */
export function createLayerRegistry(renderer) {
  const layers = [];          // in the order added: the draw order within a pass
  const failed = new Map();   // layer -> the error that switched it off

  // One layer's fault must not take the map down: it is switched off,
  // reported in stats, and every other layer continues.
  function guard(layer, fn, fallback) {
    if (failed.has(layer)) return fallback;
    try {
      return fn();
    } catch (err) {
      failed.set(layer, err);
      console.error(`universe layer "${layer.id}" switched off:`, err);
      return fallback;
    }
  }

  return {
    /** Check a layer against the contract, initialise it and add it. Returns the layer. */
    add(layer) {
      if (typeof layer?.id !== 'string' || !layer.id) throw new TypeError('a layer needs an id');
      if (layers.some((l) => l.id === layer.id)) throw new Error(`layer "${layer.id}" is already registered`);
      for (const m of REQUIRED) if (typeof layer[m] !== 'function') throw new TypeError(`layer "${layer.id}" has no ${m}()`);
      for (const m of OPTIONAL) if (layer[m] !== undefined && typeof layer[m] !== 'function') throw new TypeError(`layer "${layer.id}": ${m} must be a function`);
      layer.init(renderer);
      layers.push(layer);
      return layer;
    },
    /** The layer with this id, or undefined. */
    get: (id) => layers.find((l) => l.id === id),

    /**
     * Prepare every layer for a frame and share out the point budget: if
     * together they want more points than the frame may draw, each is
     * granted the same share of what it asked for.
     * @returns {{want:number, bytes:number, pointScale:number, animating:boolean}}
     */
    prepare(fs, budget) {
      let want = 0, bytes = 0, animating = false;
      for (const layer of layers) {
        const r = guard(layer, () => layer.prepare(fs, budget), { want: 0, bytes: 0 });
        want += r.want;
        bytes += r.bytes;
        animating ||= !!r.animating;
      }
      return { want, bytes, pointScale: want > budget.points ? budget.points / want : 1, animating };
    },
    /** Run one pass over every layer that takes part in it. */
    draw(kind, fs, pass) {
      if (!PASSES.includes(kind)) throw new Error(`unknown pass "${kind}"`);
      for (const layer of layers) if (layer[kind]) guard(layer, () => layer[kind](fs, pass));
    },
    /** Every layer's label records for this frame, for placement (labels.js). */
    labels(fs) {
      return layers.flatMap((layer) => (layer.labels ? guard(layer, () => layer.labels(fs), []) : []));
    },
    /** What is under a screen point: the first answer, asking the layers drawn last (on top) first. */
    pick(fs, xCss, yCss) {
      for (let i = layers.length - 1; i >= 0; i--) {
        const hit = layers[i].pick ? guard(layers[i], () => layers[i].pick(fs, xCss, yCss), null) : null;
        if (hit) return hit;
      }
      return null;
    },
    /** Per-layer stats by id; a layer that was switched off reports state "failed". */
    stats() {
      return Object.fromEntries(layers.map((l) => [l.id, failed.has(l) ? { state: 'failed', resident: 0, drawn: 0, bytes: 0 } : l.stats()]));
    },
    /** Dispose every layer and empty the registry. */
    dispose() {
      for (const layer of layers) {
        try { layer.dispose(); } catch (err) { /* a context lost meanwhile has nothing left to free */ }
      }
      layers.length = 0;
      failed.clear();
    }
  };
}
