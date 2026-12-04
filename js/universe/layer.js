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

/** @typedef {import('../types/map-engine.js').Layer} Layer */
/** @typedef {import('../types/map-engine.js').LayerRegistry} LayerRegistry */
/** @typedef {import('../types/map-engine.js').Renderer} Renderer */
// The Layer contract itself (members, passes, stats) is in js/types/map-engine.js.

const REQUIRED = /** @type {const} */ (['init', 'prepare', 'dispose', 'stats']);
const OPTIONAL = /** @type {const} */ (['opaque', 'lines', 'light', 'labels', 'pick']);
const PASSES = /** @type {const} */ (['opaque', 'lines', 'light']);

/**
 * A point file's lattice in metres, from its header (DATA-DESIGN A3): the
 * conversion is done once per file, in float64.
 * @param {{unit:string, origin:string, lattice:{center:number[], step:number}}} header
 * @returns {{origin:'geocentre'|'heliocentre'|'SSB', centreM:number[], stepM:number}}
 *          `centreM` is relative to the named origin; add FrameState.origins[origin] for the world position.
 */
export function latticeOf(header) {
  const m = unitMetres(header.unit);
  const origin = /** @type {const} */ (['geocentre', 'heliocentre', 'SSB']).find((o) => o === header.origin);
  if (!origin) throw new Error(`unknown origin "${header.origin}"`);
  const { center, step } = header.lattice;
  if (!(step > 0) || center?.length !== 3 || !center.every(Number.isFinite)) throw new Error('bad lattice in header');
  return { origin, centreM: center.map((c) => c * m), stepM: step * m };
}

/**
 * The set of layers of one map session.
 * @param {Renderer} renderer
 * @returns {LayerRegistry}
 */
export function createLayerRegistry(renderer) {
  /** @type {Layer[]} */
  const layers = [];          // in the order added: the draw order within a pass
  /** @type {Map<Layer, unknown>} */
  const failed = new Map();   // layer -> the error that switched it off

  // One layer's fault must not take the map down: it is switched off,
  // reported in stats, and every other layer continues.
  /** @template T @param {Layer} layer @param {() => T} fn @param {T} [fallback] @returns {T | undefined} */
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
      if (layer.lightTarget !== undefined && layer.lightTarget !== 'screen' && layer.lightTarget !== 'hdr') throw new TypeError(`layer "${layer.id}": lightTarget must be 'screen' or 'hdr'`);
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
     * The points and the largest fade of the layers whose light goes into
     * the light buffer (lightTarget 'hdr') are summed apart, for the renderer.
     * @returns {import('../types/map-engine.js').FramePlan}
     */
    prepare(fs, budget) {
      let want = 0, bytes = 0, animating = false, hdrWant = 0, hdrAlpha = 0;
      for (const layer of layers) {
        const r = /** @type {{want: number, bytes: number, animating?: boolean, alpha?: number}} */ (guard(layer, () => layer.prepare(fs, budget), { want: 0, bytes: 0 }));
        want += r.want;
        bytes += r.bytes;
        animating ||= !!r.animating;
        if (layer.lightTarget === 'hdr' && !failed.has(layer) && r.want > 0) {
          hdrWant += r.want;
          hdrAlpha = Math.max(hdrAlpha, r.alpha ?? 1);
        }
      }
      return { want, bytes, pointScale: want > budget.points ? budget.points / want : 1, animating, hdrWant, hdrAlpha };
    },
    /** Run one pass over every layer that takes part in it (a light pass: the layers whose lightTarget is the pass's target). */
    draw(kind, fs, pass) {
      if (!PASSES.includes(kind)) throw new Error(`unknown pass "${kind}"`);
      for (const layer of layers) {
        if (kind === 'light' && (layer.lightTarget || 'screen') !== (pass.target || 'screen')) continue;
        const draw = layer[kind];
        if (draw) guard(layer, () => draw.call(layer, fs, pass));
      }
    },
    /** Every layer's label records for this frame, for placement (labels.js). */
    labels(fs) {
      return layers.flatMap((layer) => {
        const labels = layer.labels;
        return labels ? /** @type {ReturnType<typeof labels>} */ (guard(layer, () => labels.call(layer, fs), [])) : [];
      });
    },
    /** What is under a screen point: the first answer, asking the layers drawn last (on top) first. */
    pick(fs, xCss, yCss) {
      for (let i = layers.length - 1; i >= 0; i--) {
        const pick = layers[i].pick;
        const hit = pick ? guard(layers[i], () => pick.call(layers[i], fs, xCss, yCss), null) : null;
        if (hit) return hit;
      }
      return null;
    },
    /** Per-layer stats by id; a layer that was switched off reports state "failed". */
    stats() {
      return Object.fromEntries(layers.map((l) => [l.id, failed.has(l) ? { state: /** @type {const} */ ('failed'), resident: 0, drawn: 0, bytes: 0 } : l.stats()]));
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
