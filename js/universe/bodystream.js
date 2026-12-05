// Map of the universe: the stream of a body's surface tiles (format tiles1,
// docs/universe/FORMATS.md section 6; the maths is bodytiles.js). One stream
// serves every tiled body of a map session, under one GPU budget:
//
//  · only a body meta.json names in its `tiles` list is streamed (setSources,
//    from data.js tileSources): the index is fetched from the URL meta.json
//    gives, checked against its sha256, and only once the body is more than
//    COARSE_START_PX in radius on screen (its coarse levels only, up to
//    TILE_START_PX: tileMode), so the first open of the map does not grow (no
//    request, no byte); a body it does not name is never asked for;
//  · the tiles are beside the index, in its folder (FORMATS.md section 6);
//  · a fetch queue, at most `fetches` tiles at once (4 on a phone, 8 on a
//    desktop), coarse levels first, decoded off the main thread by
//    createImageBitmap;
//  · a pool of slots in TEXTURE_2D_ARRAYs of SLOTS_PER_ARRAY layers each,
//    allocated as they are needed up to the tier's budget, recycled least
//    recently used first (never a slot drawn in the current frame);
//  · at most `uploadsPerFrame` uploads a frame;
//  · while a tile loads its nearest loaded ancestor stands in for it (a
//    window of the ancestor's picture), and once loaded it fades in over
//    TILE_FADE_MS from that ancestor (or from the body's small picture);
//  · a lost context drops every slot (the GPU objects went with it); the
//    pool refills from the network or the service worker's tile cache;
//  · data channels behind the colour (EXTRA_CHANNELS: `aux`, relief,
//    relief.js; `earthx`, Earth's night lights, water and simulated mask),
//    each when the index lists it: the same tiles' channel tiles (or their
//    nearest ancestor that has the channel: its levels may stop coarser than
//    the colour's) go through the same queue, pool, upload cap and fade,
//    behind every colour tile: they are asked for after all the frame's colour
//    (AUX_PRIORITY; but the clouds' coarse levels 0-1 come right after the
//    colour's levels 0-1, CLOUD_COARSE_PRIORITY), uploaded after it, and a colour tile that finds every
//    slot drawn takes a data slot (relief falls back to the smooth sphere's
//    normal, lights and water to none; colour is never held back by them).
//    Decoded without colour conversion (data, not a picture). setExtras(false)
//    (or setAux) stops asking for any of them and frees their slots (the
//    governor's first drop); setExtras(on, channels) does so for some only
//    (the governor keeps clouds a step longer). resolveExtra(channel, ...)
//    serves every channel alike;
//  · `clouds` (Earth's cloud cover, one snapshot) is drawn as its own shell
//    that turns about the body's axis (layers/bodies.js), so its tiles are
//    chosen in the shell's own frame: selectChannel(id, 'clouds', ...) runs a
//    selector of its own, down to the channel's finest level, and
//    resolveExtra gives each of those tiles, behind the colour like the rest;
//  · several tiled bodies share the one pool: when it is full, the tiles of a
//    body not drawn this frame go first (least recently used among them), and
//    only then the drawn body's own older tiles (BODIES-PLAN items 11, 12);
//  · each body's level-0 colour tiles are measured once as they are uploaded
//    (meanColour): the far, small globe takes that mean colour instead of its
//    flat tint, so it matches the map it gives way to; unimaged texels (the
//    index's unimaged_fraction: a source's black holes, never painted) count as
//    the neutral grey the tiled globe shows them in (UNIMAGED_GREY);
//  · unimaged(id, level, face, x, y): the share of a tile the index says has no
//    data in the source (0 when it says nothing).
//
// The GPU side is a small interface (createTileArrays), so the pool, the
// queue and the stream are unit-tested without a GL context.

import { tilePath, parseIndex, createTileSelector, TILE_PX } from './bodytiles.js';
import { BODIES } from './bodies.js';
import { readTexturePixels } from './gl.js';

const MB = 1024 * 1024;

/** A body's tiles are wanted from this radius on screen (CSS px), and dropped below TILE_STOP_PX (hysteresis). */
export const TILE_START_PX = 400;
export const TILE_STOP_PX = 340;
/**
 * Below TILE_START_PX a whole globe is small, but not a dot: from COARSE_START_PX in radius on screen (CSS px; 60 px
 * across; dropped under COARSE_STOP_PX) a body's COARSE levels stream, 0 to COARSE_MAX_LEVEL only (6 + 24 tiles a
 * channel at most, its visible half about 5 + 14), colour, night lights and clouds (not relief: a small globe shows
 * none), so a small whole Earth shows its real clouds and lights, the same data the close view starts from (no pop
 * at TILE_START_PX). Nothing below COARSE_STOP_PX: the overview and first open of the map ask for nothing. The
 * tiles' share over the far picture (coarseShare) rises from 0 at COARSE_START_PX to 1 at COARSE_FULL_PX, so the
 * clouds and lights fade in with the globe's size, never pop in at the gate.
 */
export const COARSE_START_PX = 30;
export const COARSE_STOP_PX = 26;
export const COARSE_FULL_PX = 45;
export const COARSE_MAX_LEVEL = 1;

/**
 * What a body's tiles do at radius `px` on screen (CSS px), given what they did last frame: 'full' (the close view,
 * every level), 'coarse' (levels 0 to COARSE_MAX_LEVEL) or 'off' (nothing asked for). Hysteresis at both gates.
 * @param {number} px @param {'off' | 'coarse' | 'full'} [prev] @returns {'off' | 'coarse' | 'full'}
 */
export function tileMode(px, prev = 'off') {
  if (px >= TILE_START_PX || (prev === 'full' && px >= TILE_STOP_PX)) return 'full';
  if (px >= COARSE_START_PX || (prev !== 'off' && px >= COARSE_STOP_PX)) return 'coarse';
  return 'off';
}

/** The tiles' share over the far picture at radius `px` (0..1, smooth): 0 up to COARSE_START_PX, 1 from COARSE_FULL_PX. @param {number} px */
export function coarseShare(px) {
  const t = Math.min(1, Math.max(0, (px - COARSE_START_PX) / (COARSE_FULL_PX - COARSE_START_PX)));
  return t * t * (3 - 2 * t);
}

/** A tile fades in from what stood in for it over this long (ms): no pop. */
export const TILE_FADE_MS = 250;
/** Bytes a slot holds on the GPU: one 256 x 256 RGBA8 layer, no mipmaps. */
export const SLOT_BYTES = TILE_PX * TILE_PX * 4;
/** Layers per TEXTURE_2D_ARRAY (WebGL2 guarantees 256; small arrays let the pool grow in 8 MB steps). */
export const SLOTS_PER_ARRAY = 32;
/**
 * The bodies the app can draw from tiles, when meta.json names their tiles: every body of bodies.js (each has its
 * IAU frame and its spheroid), but the Sun (its own painter, sun.js) and Saturn (its own globe: the rings' shadow and
 * the flagged stand-in are drawn on its sphere, not on tiles yet). A body meta.json does not name keeps its globe.
 */
export const TILED_BODIES = Object.freeze(BODIES.filter((b) => b.kind !== 'star' && b.id !== 'saturn').map((b) => b.id));
/**
 * The colour an unimaged texel is shown in (tile texel units, as the JPEG's bytes / 255): a neutral dark grey, not
 * terrain (shaders/bodies.js draws it with a soft edge). A texel counts as unimaged in a tile the index says has holes
 * when its brightest channel is at most UNIMAGED_MAX (the builder's rule: bodytiles.py NODATA_BLACK = 6 of 255).
 */
export const UNIMAGED_GREY = 0.24;
export const UNIMAGED_MAX = 6 / 255;

/**
 * Per device tier. ESTIMATES, not measurements (BODIES-PLAN item 15 measures them on an iPhone):
 * gpuBytesEstimate is the ceiling of the tile slots (SLOT_BYTES each); pixelTarget is the largest
 * texel on screen in device px before a finer level is wanted.
 */
export const TILE_BUDGETS = Object.freeze({
  phone: Object.freeze({ gpuBytesEstimate: 36 * MB, fetches: 4, uploadsPerFrame: 2, pixelTarget: 2 }),
  tablet: Object.freeze({ gpuBytesEstimate: 80 * MB, fetches: 6, uploadsPerFrame: 3, pixelTarget: 1.5 }),
  desktop: Object.freeze({ gpuBytesEstimate: 160 * MB, fetches: 8, uploadsPerFrame: 4, pixelTarget: 1 })
});

/** Slots a tier may hold: whole arrays under its estimate. @param {string} tier */
export function tileSlots(tier) {
  const b = TILE_BUDGETS[/** @type {keyof typeof TILE_BUDGETS} */ (tier)];
  if (!b) throw new Error(`unknown tier "${tier}"`);
  return Math.floor(b.gpuBytesEstimate / SLOT_BYTES / SLOTS_PER_ARRAY) * SLOTS_PER_ARRAY;
}

/** The key of a tile in the pool and the queue. @param {string} body @param {number} level @param {number} face @param {number} x @param {number} y */
export const tileKey = (body, level, face, x, y) => `${body}/${level}/${face}/${y}_${x}`;
/** The data channels streamed behind the colour when an index lists them (FORMATS.md section 6). */
export const EXTRA_CHANNELS = Object.freeze(['aux', 'earthx', 'clouds']);
/**
 * The key of a data channel's tile. @param {string} body @param {string} channel
 * @param {number} level @param {number} face @param {number} x @param {number} y
 */
export const extraKey = (body, channel, level, face, x, y) => tileKey(`${body}:${channel}`, level, face, x, y);
/** The key of an aux (relief) tile. @param {string} body @param {number} level @param {number} face @param {number} x @param {number} y */
export const auxKey = (body, level, face, x, y) => extraKey(body, 'aux', level, face, x, y);
/** Whether a pool or queue key is an aux tile's. @param {string} key */
export const isAuxKey = (key) => key.includes(':aux/');
/** Whether a pool or queue key is any data channel's (not colour). @param {string} key */
export const isExtraKey = (key) => /:[a-z]+\//.test(key);
/** Data loads rank after every colour load of the frame (colour priorities are level * 1e6 + order). */
export const AUX_PRIORITY = 1e9;
/** The far side's level-0 colour tiles, for the far colour (meanColour): after the frame's drawn colour, before data. */
export const MEAN_PRIORITY = 0.9e9;
/**
 * The clouds' coarse levels (0 to CLOUD_COARSE_LEVEL) rank right after the colour's coarse levels (0 and 1: priorities
 * under 2e6) and before the colour's finer ones: on a cold cache a whole Earth had its clouds only after every colour
 * tile and most night-light tiles (about two minutes on a slow machine), so it showed cloudless first. They are at
 * most 6 + 24 tiles (the pool's budget is unchanged; a phone's 160 slots keep them). Finer cloud levels stay behind
 * the colour like every data channel.
 */
export const CLOUD_COARSE_LEVEL = 1;
export const CLOUD_COARSE_PRIORITY = 1.5e6;
/** A data channel's load priority at level l, `order` ranking it in the frame (near first). @param {string} channel @param {number} l @param {number} order */
export const extraPriority = (channel, l, order) =>
  channel === 'clouds' && l <= CLOUD_COARSE_LEVEL ? CLOUD_COARSE_PRIORITY + l * 1e5 + order : AUX_PRIORITY + l * 1e6 + order;

// ---------------------------------------------------------------- slot pool

/**
 * Slots 0..capacity-1, handed out in order (so the arrays behind them are made only as needed), then
 * recycled least recently used first. A slot used at the current stamp is never taken.
 * @param {number} capacity
 */
export function createSlotPool(capacity) {
  if (!(Number.isInteger(capacity) && capacity >= 0)) throw new RangeError(`slot pool: capacity ${capacity}`);
  /** @type {(string | null)[]} */ const keyOf = new Array(capacity).fill(null);
  const used = new Float64Array(capacity).fill(-Infinity);
  /** @type {Map<string, number>} */ const slotOf = new Map();
  /** @type {number[]} */ let free = [];
  let next = 0, evictions = 0;
  return {
    capacity,
    /** Slots ever handed out since the last drop (the arrays that must exist). */
    highWater: () => next,
    size: () => slotOf.size,
    evictions: () => evictions,
    /** @param {string} key */
    slot: (key) => slotOf.get(key) ?? -1,
    /** @param {string} key @param {number} stamp */
    touch(key, stamp) {
      const s = slotOf.get(key);
      if (s !== undefined && stamp > used[s]) used[s] = stamp;
    },
    /**
     * A slot for `key`, marked used at `stamp`: its own, a free one, or the least recently used one (whose key
     * is returned as `evicted`). Null when every slot is used at `stamp` (the frame needs them all). `prefer`: when a
     * slot must be taken, the least recently used one whose key passes it goes first (a body not drawn now), then any.
     * @param {string} key @param {number} stamp @param {(key: string) => boolean} [prefer]
     * @returns {{slot: number, evicted: string | null} | null}
     */
    acquire(key, stamp, prefer) {
      const own = slotOf.get(key);
      if (own !== undefined) { used[own] = Math.max(used[own], stamp); return { slot: own, evicted: null }; }
      let s = free.length ? /** @type {number} */ (free.pop()) : next < capacity ? next++ : -1;
      /** @type {string | null} */ let evicted = null;
      if (s < 0) {
        let best = -1;
        if (prefer) for (let i = 0; i < next; i++) {
          const k = keyOf[i];
          if (used[i] < stamp && k !== null && prefer(k) && (best < 0 || used[i] < used[best])) best = i;
        }
        if (best < 0) for (let i = 0; i < next; i++) if (used[i] < stamp && (best < 0 || used[i] < used[best])) best = i;
        if (best < 0) return null;
        s = best;
        evicted = keyOf[s];
        if (evicted !== null) slotOf.delete(evicted);
        evictions++;
      }
      keyOf[s] = key;
      used[s] = stamp;
      slotOf.set(key, s);
      return { slot: s, evicted };
    },
    /** The keys held. */
    keys: () => [...slotOf.keys()],
    /**
     * Free the least recently used slot whose key passes `pick`, even one used at the current stamp (an aux
     * slot giving way to colour). Returns the slot freed, or -1 when no key passes.
     * @param {(key: string) => boolean} pick
     */
    releaseOldest(pick) {
      /** @type {string | null} */ let best = null;
      let bestUsed = Infinity;
      for (const [key, s] of slotOf) if (pick(key) && used[s] <= bestUsed) { best = key; bestUsed = used[s]; }
      if (best === null) return -1;
      const s = /** @type {number} */ (slotOf.get(best));
      this.release(best);
      return s;
    },
    /** @param {string} key */
    release(key) {
      const s = slotOf.get(key);
      if (s === undefined) return;
      slotOf.delete(key);
      keyOf[s] = null;
      used[s] = -Infinity;
      free.push(s);
    },
    /** A lost context: every slot is empty, and the arrays must be made again. */
    drop() {
      slotOf.clear();
      keyOf.fill(null);
      used.fill(-Infinity);
      free = [];
      next = 0;
    }
  };
}

// ---------------------------------------------------------------- fetch queue

/**
 * At most `limit` loads at once, best priority first (lowest number). request() replaces what is wanted:
 * waiting keys no longer wanted are forgotten; loads already started finish (their result waits in
 * `ready` until taken or discarded). A load that fails is not tried again in this session.
 * @template T
 * @param {{limit: number, load: (key: string, signal: AbortSignal) => Promise<T>, onSettle?: () => void}} opts
 */
export function createFetchQueue({ limit, load, onSettle = () => {} }) {
  /** @type {{key: string, priority: number}[]} */ let waiting = [];
  /** @type {Map<string, AbortController>} */ const inFlight = new Map();
  /** @type {Map<string, T>} */ const ready = new Map();
  /** @type {Set<string>} */ const failed = new Set();
  let started = 0, peak = 0, closed = false;

  function pump() {
    while (!closed && inFlight.size < limit && waiting.length) {
      const { key } = /** @type {{key: string}} */ (waiting.shift());
      const ctl = new AbortController();
      inFlight.set(key, ctl);
      started++;
      peak = Math.max(peak, inFlight.size);
      Promise.resolve().then(() => load(key, ctl.signal)).then((value) => {
        if (inFlight.get(key) !== ctl) return;
        inFlight.delete(key);
        if (!closed) ready.set(key, value);
      }, () => {
        if (inFlight.get(key) !== ctl) return;
        inFlight.delete(key);
        if (!ctl.signal.aborted) failed.add(key);
      }).finally(() => { pump(); onSettle(); });
    }
  }

  return {
    /** @param {{key: string, priority: number}[]} list */
    request(list) {
      /** @type {Map<string, number>} */ const best = new Map();
      for (const { key, priority } of list) {
        if (inFlight.has(key) || ready.has(key) || failed.has(key)) continue;
        const p = best.get(key);
        if (p === undefined || priority < p) best.set(key, priority);
      }
      waiting = [...best].map(([key, priority]) => ({ key, priority })).sort((a, b) => a.priority - b.priority);
      pump();
    },
    /** @param {string} key */
    has: (key) => ready.has(key),
    /** Take a loaded result (it leaves the queue). @param {string} key */
    take(key) { const v = ready.get(key); ready.delete(key); return v; },
    readyKeys: () => [...ready.keys()],
    /** @param {string} key */
    failed: (key) => failed.has(key),
    inFlight: () => inFlight.size,
    waiting: () => waiting.length,
    stats: () => ({ inFlight: inFlight.size, waiting: waiting.length, ready: ready.size, failed: failed.size, started, peak }),
    /** Stop: abort what is in flight and hand back what was never taken. @param {(value: T) => void} [discard] */
    close(discard) {
      closed = true;
      for (const ctl of inFlight.values()) ctl.abort();
      inFlight.clear();
      waiting = [];
      for (const v of ready.values()) discard?.(v);
      ready.clear();
    }
  };
}

// ---------------------------------------------------------------- GPU arrays

/**
 * @typedef {object} TileGpu  the GPU side of the pool (createTileArrays; a fake in the unit tests)
 * @property {(slots: number) => void} ensure     arrays exist for slots 0..slots-1
 * @property {(slot: number, image: any) => void} upload
 * @property {(slot: number) => (WebGLTexture | null)} texture  the array holding a slot
 * @property {(slot: number, x: number, y: number, w: number, h: number) => (Uint8Array | null)} [read]  a slot's
 *           texels in that rectangle, RGBA rows in upload order (top first); null: cannot be read
 * @property {() => number} bytes                 GPU bytes of the arrays made (estimate: SLOT_BYTES a layer)
 * @property {() => boolean} lost
 * @property {() => void} reset                    forget the arrays (a lost context took them)
 * @property {() => void} dispose
 */

/**
 * TEXTURE_2D_ARRAYs of SLOTS_PER_ARRAY 256 x 256 RGBA8 layers, made through the renderer as the pool grows.
 * Linear filtering, no mipmaps (the level of detail keeps a texel near a pixel; below level 0's own size, a small
 * globe, the tile programs average the pixel's footprint themselves: shaders/bodies.js TILE_TAPS_CHUNK, no GPU
 * memory for mip chains); clamped at the edges.
 * @param {import('../types/map-engine.js').Renderer} renderer
 * @returns {TileGpu}
 */
export function createTileArrays(renderer) {
  const gl = renderer.gl;
  /** @type {WebGLTexture[]} */ let arrays = [];
  return {
    ensure(slots) {
      while (arrays.length * SLOTS_PER_ARRAY < slots) {
        const t = renderer.texture();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
        gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, TILE_PX, TILE_PX, SLOTS_PER_ARRAY);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        arrays.push(t);
      }
    },
    upload(slot, image) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, arrays[Math.floor(slot / SLOTS_PER_ARRAY)]);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, slot % SLOTS_PER_ARRAY, TILE_PX, TILE_PX, 1, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    },
    texture: (slot) => arrays[Math.floor(slot / SLOTS_PER_ARRAY)] ?? null,
    read(slot, x, y, w, h) {
      const t = arrays[Math.floor(slot / SLOTS_PER_ARRAY)];
      return t ? readTexturePixels(gl, t, { layer: slot % SLOTS_PER_ARRAY, x, y, w, h }) : null;
    },
    bytes: () => arrays.length * SLOTS_PER_ARRAY * SLOT_BYTES,
    lost: () => gl.isContextLost(),
    reset() { arrays = []; },
    dispose() { for (const t of arrays) renderer.free(t); arrays = []; }
  };
}

// ---------------------------------------------------------------- the stream

/**
 * What stands for one drawn tile this frame: `src` (the tile itself, or its nearest loaded ancestor) fading
 * in over `under` (the next loaded ancestor below it, or the body's picture when under < 0).
 * @typedef {object} TileDraw
 * @property {number} src        slot, or -1: nothing loaded (draw the picture)
 * @property {number} srcLevel   the level of the tile in `src`
 * @property {number} fade       0..1: how much of src shows over under
 * @property {number} under      slot, or -1: the picture
 * @property {number} underLevel
 */

/** @typedef {{state: 'off'|'index'|'ready'|'none', index: import('./bodytiles.js').TileIndex | null, json: any,
 *             selector: ReturnType<typeof createTileSelector>, maxLevel: number, ext: string, folder: string,
 *             extra: Record<string, {max: number, ext: string}>, holes: Uint8Array[] | null,
 *             means: Map<number, number[]>, mean: number[] | null}} BodyTiles
 *          folder: the URL of the index's folder (ends in "/"), where its tiles are; extra: per data channel, its
 *          finest level (-1: not in the index) and extension; holes: the colour's unimaged_fraction per level (0..255 a
 *          tile, null: none); means: the level-0 colour tiles measured, by face; mean: their average once all are */

/**
 * What a decoded tile holds, for the far globe's colour: the sum of its colour texels (0..1 a channel) that are not
 * black, how many those are, and how many black ones (brightest channel <= UNIMAGED_MAX). Null: cannot be measured.
 * @typedef {{sum: number[], n: number, black: number}} TileMeasure
 */

/**
 * The default measure: the tile's texels as uploaded, read back from its slot (TileGpu read: gl.js
 * readTexturePixels; once per level-0 colour tile, six a body), inside its 1 px border (the neighbours' texels).
 * Not the decoded bitmap drawn into a 2D canvas: CI's WebKit read that back wrong (gl.js readTexturePixels). Null
 * where the slot cannot be read (the far globe keeps its tint).
 * @param {TileGpu} gpu @param {number} slot @returns {TileMeasure | null}
 */
export function measureTile(gpu, slot) {
  const px = gpu.read?.(slot, 1, 1, TILE_PX - 2, TILE_PX - 2);
  return px ? measurePixels(px) : null;
}

/** measureTile's sum over RGBA bytes. @param {ArrayLike<number>} rgba @returns {TileMeasure} */
export function measurePixels(rgba) {
  const sum = [0, 0, 0], max = Math.round(UNIMAGED_MAX * 255);
  let n = 0, black = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) <= max) { black++; continue; }
    sum[0] += rgba[i] / 255; sum[1] += rgba[i + 1] / 255; sum[2] += rgba[i + 2] / 255; n++;
  }
  return { sum, n, black };
}

/** Base64 to bytes (atob: browsers and Node). @param {unknown} s */
function bytesOf(s) {
  if (typeof s !== 'string' || typeof atob !== 'function') return null;
  try { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); } catch { return null; }
}

/** @typedef {Pick<import('../types/providers.js').TileSource, 'body' | 'url' | 'sha256'> & Partial<import('../types/providers.js').TileSource>} StreamSource */

/**
 * @param {{tier: string, gpu: TileGpu, now?: () => number,
 *          fetchJson?: (url: string, sha256: string) => Promise<any>,
 *          fetchImage?: (url: string, signal: AbortSignal, kind?: 'colour' | 'data') => Promise<any>,
 *          closeImage?: (image: any) => void, onChange?: () => void,
 *          measure?: (image: any, slot: number) => (TileMeasure | null)}} opts
 *        fetchJson: the index, checked against the sha256 meta.json gives; measure: a level-0 colour tile's texels
 *        (the decoded image, and the slot it was just uploaded to), for the far globe's colour (default measureTile)
 */
export function createTileStream({ tier, gpu, now = () => performance.now(),
  fetchJson = defaultFetchJson, fetchImage = defaultFetchImage, closeImage = (im) => im?.close?.(), onChange = () => {}, measure = (_image, slot) => measureTile(gpu, slot) }) {
  const budget = TILE_BUDGETS[/** @type {keyof typeof TILE_BUDGETS} */ (tier)];
  if (!budget) throw new Error(`unknown tier "${tier}"`);
  const pool = createSlotPool(tileSlots(tier));
  /** @type {Map<string, BodyTiles>} */ const bodies = new Map();
  /** @type {Map<string, StreamSource>} */ let sources = new Map();
  /** @type {Map<string, string>} */ const urlOf = new Map();
  const queue = createFetchQueue({ limit: budget.fetches, onSettle: onChange,
    load: (key, signal) => fetchImage(/** @type {string} */ (urlOf.get(key)), signal, isExtraKey(key) ? 'data' : 'colour') });
  /** @type {Map<string, number>} */ const readyAt = new Map();      // key -> when it was uploaded
  /** @type {Map<string, number>} */ let wanted = new Map();         // key -> priority, this frame
  let stamp = 0, fading = false, uploads = 0, lostCount = 0, disposed = false, auxGaveWay = 0;
  /** @type {Set<string>} */ const off = new Set();   // data channels set aside (setExtras)
  /** @type {Map<string, ReturnType<typeof createTileSelector>>} */ const channelSelectors = new Map();
  /** @type {TileDraw[]} */ let extraDraws = [];   // this frame's data draws, in case a slot one reads gives way to colour
  /** @type {Set<string>} */ let inView = new Set();  // the bodies whose tiles this frame draws (their slots are taken last)
  /** The body a pool key belongs to. @param {string} key */
  const bodyOfKey = (key) => key.slice(0, key.indexOf('/')).split(':')[0];
  const notInView = (/** @type {string} */ key) => !inView.has(bodyOfKey(key));

  /** @param {string} id @returns {BodyTiles} */
  function bodyOf(id) {
    let b = bodies.get(id);
    if (!b) {
      b = { state: 'off', index: null, json: null, selector: createTileSelector(), maxLevel: -1, ext: 'jpg', folder: '', extra: {},
        holes: null, means: new Map(), mean: null };
      bodies.set(id, b);
    }
    return b;
  }

  /** @param {string} key */
  function fadeOf(key) {
    const t = readyAt.get(key);
    const f = t === undefined ? 1 : Math.min(1, Math.max(0, (now() - t) / TILE_FADE_MS));
    if (f < 1) fading = true;
    return f;
  }

  /** @param {string} id @param {number} level @param {number} face @param {number} x @param {number} y @param {number} priority @param {string} [channel] */
  function want(id, level, face, x, y, priority, channel = 'color') {
    const b = bodyOf(id), colour = channel === 'color';
    if (!b.index?.has(channel, level, face, x, y)) return;
    const key = colour ? tileKey(id, level, face, x, y) : extraKey(id, channel, level, face, x, y);
    if (pool.slot(key) >= 0 || queue.failed(key)) return;
    if (!urlOf.has(key)) urlOf.set(key, b.folder + tilePath(id, channel, level, face, x, y, colour ? b.ext : b.extra[channel].ext).slice(id.length + 1));
    const p = wanted.get(key);
    if (p === undefined || priority < p) wanted.set(key, priority);
  }

  return {
    pool,
    budget,
    /**
     * The bodies meta.json names tiles for (data.js tileSources). Only these are ever asked for.
     * @param {readonly StreamSource[]} list
     */
    setSources(list) { sources = new Map(list.map((s) => [s.body, s])); },
    /** @param {string} id */
    source: (id) => sources.get(id) ?? null,
    /**
     * Ask for a body's index (once; only call this when the body is large on screen). Returns its state:
     * 'off', with no request, for a body meta.json does not name.
     * @param {string} id
     */
    activate(id) {
      const src = sources.get(id);
      if (!src) return bodies.get(id)?.state ?? 'off';
      const b = bodyOf(id);
      if (b.state !== 'off' || disposed) return b.state;
      b.state = 'index';
      b.folder = src.url.slice(0, src.url.lastIndexOf('/') + 1);
      fetchJson(src.url, src.sha256).then((json) => {
        const index = parseIndex(json);
        if (index.body !== id || index.maxLevel('color') < 0) throw new Error(`tiles1 index of ${id}: no color channel`);
        b.index = index;
        b.json = json;
        b.maxLevel = index.maxLevel('color');
        b.ext = /** @type {string} */ (index.extension('color'));
        for (const ch of EXTRA_CHANNELS) b.extra[ch] = { max: index.maxLevel(ch), ext: index.extension(ch) ?? 'png' };
        // The colour's unimaged share per tile (bodytiles.py: one byte a tile, face-major, 255 = all of it), when given.
        const uf = json.channels?.color?.unimaged_fraction;
        if (uf && typeof uf === 'object') {
          const levels = [];
          for (let l = 0; l <= b.maxLevel; l++) {
            const bytes = bytesOf(uf[String(l)]);
            if (!bytes || bytes.length !== 6 * 4 ** l) break;
            levels.push(bytes);
          }
          b.holes = levels.length ? levels : null;
        }
        b.state = 'ready';
      }).catch(() => { b.state = 'none'; }).finally(onChange);
      return b.state;
    },
    /** @param {string} id */
    state: (id) => bodies.get(id)?.state ?? 'off',
    /**
     * What the loaded index says about the map (for the card), else null: its `source` (title, credit, size,
     * accuracy), whether parts of it are simulated, its finest level; what meta.json's entry says: the whole map
     * simulated, its licence and credits; and the index's coverage.
     * @param {string} id
     * @returns {{source: any, simulated: boolean, maxLevel: number, entry: {simulated: boolean, license: string | null, credits: readonly string[]},
     *            coverage: any} | null}  coverage: the index's `coverage` (unimaged share, label), or null
     */
    info(id) {
      const b = bodies.get(id), src = sources.get(id);
      if (b?.state !== 'ready' || !b.index) return null;
      const sim = b.json?.channels?.color?.simulated_fraction;
      const cov = b.json?.coverage && typeof b.json.coverage === 'object' ? b.json.coverage : null;
      return { source: b.json.source ?? null, simulated: b.index.simulated || (sim !== null && sim !== undefined), maxLevel: b.maxLevel,
        entry: { simulated: !!src?.simulated, license: src?.license ?? null, credits: src?.credits ?? [] }, coverage: cov };
    },
    /**
     * The share (0..1) of tile (level, face, x, y) the index says has no data in the source (unimaged_fraction), at
     * the finest level it gives at or above `level` (that tile's ancestor's); 0 when it says nothing.
     * @param {string} id @param {number} level @param {number} face @param {number} x @param {number} y
     */
    unimaged(id, level, face, x, y) {
      const h = bodies.get(id)?.holes;
      if (!h) return 0;
      const l = Math.min(level, h.length - 1), k = level - l, t = 2 ** l;
      return (h[l][face * t * t + (y >> k) * t + (x >> k)] ?? 0) / 255;
    },
    /** Whether the index gives any tile unimaged texels. @param {string} id */
    hasHoles: (id) => !!bodies.get(id)?.holes?.some((lv) => lv.some((v) => v > 0)),
    /**
     * The mean colour (tile texel units, 0..1) of a body's map, from its level-0 colour tiles once every one the index
     * holds was uploaded and measured (unimaged texels counted as UNIMAGED_GREY), else null. Kept while the session
     * lasts, whatever is evicted: the far globe's colour.
     * @param {string} id
     */
    meanColour: (id) => bodies.get(id)?.mean ?? null,
    /** @param {string} id */
    maxLevel: (id) => bodies.get(id)?.maxLevel ?? -1,
    /** Whether a body's loaded index lists a data channel (EXTRA_CHANNELS). @param {string} id @param {string} channel */
    hasChannel: (id, channel) => hasChannel(id, channel),
    /** Whether a body's loaded index lists relief (an aux channel). @param {string} id */
    hasAux: (id) => hasChannel(id, 'aux'),
    /**
     * What the loaded index says about a body's data channel, else null: its `source` (null for a channel with
     * several, earthx: channelJson gives them), whether parts of it are simulated, its finest level.
     * @param {string} id @param {string} channel
     */
    channelInfo: (id, channel) => channelInfo(id, channel),
    /** The loaded index's own entry for a data channel (its sources, encoding), else null. @param {string} id @param {string} channel */
    channelJson: (id, channel) => (hasChannel(id, channel) ? bodies.get(id)?.json?.channels?.[channel] ?? null : null),
    /** What the loaded index says about a body's relief (its aux channel), else null. @param {string} id */
    reliefInfo: (id) => channelInfo(id, 'aux'),
    /**
     * Data channels on or off for every body (the governor's drops, layers/bodies.js): every one, or those named.
     * Off: none of the channel's tiles is asked for, uploaded or resolved, and its slots are freed for colour.
     * Back on, they stream again.
     * @param {boolean} on @param {readonly string[]} [channels]
     */
    setExtras(on, channels = EXTRA_CHANNELS) {
      for (const ch of channels) {
        if (!on === off.has(ch)) continue;
        if (on) { off.delete(ch); continue; }
        off.add(ch);
        for (const key of pool.keys()) if (key.includes(`:${ch}/`)) { pool.release(key); readyAt.delete(key); }
      }
    },
    /** setExtras, by the name relief first had. @param {boolean} on */
    setAux(on) { this.setExtras(on); },
    /** Whether a data channel is on (none named: every one). @param {string} [channel] */
    extrasOn: (channel) => (channel ? !off.has(channel) : off.size === 0),
    auxOn: () => !off.has('aux'),

    /** Start a frame: a new stamp for the pool's LRU, an empty want list. A lost context drops every slot. */
    beginFrame() {
      stamp++;
      fading = false;
      wanted = new Map();
      extraDraws = [];
      inView = new Set();
      if (gpu.lost()) {
        if (pool.highWater() > 0 || readyAt.size) { pool.drop(); readyAt.clear(); gpu.reset(); lostCount++; }
        return false;
      }
      return true;
    },

    /**
     * The tiles to draw for a body (createTileSelector), with the tier's pixel target, never finer than `levelCap`
     * (COARSE_MAX_LEVEL for a small globe, tileMode 'coarse').
     * @param {string} id
     * @param {Omit<import('./bodytiles.js').SelectParams, 'pixelTarget' | 'maxLevel'>} params
     * @param {number} [levelCap]
     */
    select(id, params, levelCap = Infinity) {
      const b = bodyOf(id);
      inView.add(id);
      // Until the far colour is known, the level-0 tiles of the far side too (six tiles at most, once), after this
      // frame's drawn colour and before any data channel: meanColour needs every face.
      if (b.state === 'ready' && !b.mean) for (let f = 0; f < 6; f++) if (!b.means.has(f)) want(id, 0, f, 0, 0, MEAN_PRIORITY + f);
      return b.selector.select({ ...params, pixelTarget: budget.pixelTarget, maxLevel: Math.max(0, Math.min(b.maxLevel, levelCap)) });
    },

    /**
     * The tiles of a data channel drawn as a layer of its own (clouds): a selector of its own (the colour's list
     * stays valid), down to the channel's finest level. Params as select(), in that layer's own frame.
     * @param {string} id @param {string} channel
     * @param {Omit<import('./bodytiles.js').SelectParams, 'pixelTarget' | 'maxLevel'>} params
     * @param {number} [levelCap]  as select()'s
     */
    selectChannel(id, channel, params, levelCap = Infinity) {
      const key = `${id}:${channel}`;
      let sel = channelSelectors.get(key);
      if (!sel) { sel = createTileSelector(); channelSelectors.set(key, sel); }
      const max = bodies.get(id)?.extra[channel]?.max ?? 0;
      return sel.select({ ...params, pixelTarget: budget.pixelTarget, maxLevel: Math.max(0, Math.min(max, levelCap)) });
    },

    /**
     * What to draw for tile (level, face, x, y) of a body, and the loads it needs (itself and its missing
     * ancestors, coarse first; `order` ranks it among this frame's tiles, near first).
     * @param {string} id @param {number} level @param {number} face @param {number} x @param {number} y @param {number} order
     * @param {TileDraw} [out]
     * @returns {TileDraw}
     */
    resolve(id, level, face, x, y, order, out = { src: -1, srcLevel: 0, fade: 0, under: -1, underLevel: 0 }) {
      out.src = -1; out.under = -1; out.fade = 0; out.srcLevel = 0; out.underLevel = 0;
      for (let l = level; l >= 0; l--) {
        const k = level - l, ax = x >> k, ay = y >> k;
        const key = tileKey(id, l, face, ax, ay);
        const s = pool.slot(key);
        if (s < 0) { want(id, l, face, ax, ay, l * 1e6 + order); continue; }
        pool.touch(key, stamp);
        if (out.src < 0) {
          out.src = s; out.srcLevel = l; out.fade = fadeOf(key);
          if (out.fade >= 1) break;
        } else {
          out.under = s; out.underLevel = l;
          break;
        }
      }
      return out;
    },

    /**
     * A data channel (EXTRA_CHANNELS) for tile (level, face, x, y) of a body: its own channel tile at min(level,
     * the channel's finest level), or the nearest loaded ancestor's, fading in over the next one below (under
     * < 0: none; the smooth sphere for relief, no lights or water for earthx). src < 0: nothing to draw (none
     * loaded, not in the index, or data off). Asks for what is missing behind every colour tile of the frame;
     * never changes what `resolve` gives the colour.
     * @param {string} channel @param {string} id @param {number} level @param {number} face @param {number} x @param {number} y
     * @param {number} order @param {TileDraw} [out]
     * @returns {TileDraw}
     */
    resolveExtra(channel, id, level, face, x, y, order, out = { src: -1, srcLevel: 0, fade: 0, under: -1, underLevel: 0 }) {
      out.src = -1; out.under = -1; out.fade = 0; out.srcLevel = 0; out.underLevel = 0;
      const b = bodies.get(id), max = b?.extra[channel]?.max ?? -1;
      if (off.has(channel) || !b || b.state !== 'ready' || max < 0) return out;
      extraDraws.push(out);
      for (let l = Math.min(level, max); l >= 0; l--) {
        const k = level - l, ax = x >> k, ay = y >> k;
        const key = extraKey(id, channel, l, face, ax, ay);
        const s = pool.slot(key);
        if (s < 0) { want(id, l, face, ax, ay, extraPriority(channel, l, order), channel); continue; }
        pool.touch(key, stamp);
        if (out.src < 0) {
          out.src = s; out.srcLevel = l; out.fade = fadeOf(key);
          if (out.fade >= 1) break;
        } else {
          out.under = s; out.underLevel = l;
          break;
        }
      }
      return out;
    },

    /**
     * The relief (aux) for a tile: resolveExtra('aux', ...).
     * @param {string} id @param {number} level @param {number} face @param {number} x @param {number} y @param {number} order
     * @param {TileDraw} [out]
     * @returns {TileDraw}
     */
    resolveAux(id, level, face, x, y, order, out) { return this.resolveExtra('aux', id, level, face, x, y, order, out); },

    /** End a frame: queue this frame's loads, upload what arrived (at most uploadsPerFrame), drop what is no longer wanted. */
    endFrame() {
      if (gpu.lost()) return;
      queue.request([...wanted].map(([key, priority]) => ({ key, priority })));
      const arrived = queue.readyKeys();
      // Wanted first, coarse first; anything no longer wanted is handed back.
      arrived.sort((a, b) => (wanted.get(a) ?? Infinity) - (wanted.get(b) ?? Infinity));
      let n = 0;
      for (const key of arrived) {
        if (!wanted.has(key)) { closeImage(queue.take(key)); continue; }
        if (n >= budget.uploadsPerFrame) continue;
        // A full pool gives up a body not drawn now first (several tiled bodies share it), then this body's oldest.
        let got = pool.acquire(key, stamp, notInView);
        // Every slot drawn this frame: a colour tile takes a data slot (relief, lights give way); else it waits.
        if (!got && !isExtraKey(key)) {
          const freed = pool.releaseOldest(isExtraKey);
          if (freed >= 0) {
            auxGaveWay++;
            // This frame's data draws that read the freed slot go without it (the slot now holds colour).
            for (const d of extraDraws) {
              if (d.under === freed) d.under = -1;
              if (d.src === freed) { d.src = d.under; d.srcLevel = d.underLevel; d.fade = d.src >= 0 ? 1 : 0; d.under = -1; }
            }
            got = pool.acquire(key, stamp);
          }
        }
        if (!got) continue;
        if (got.evicted) readyAt.delete(got.evicted);
        const image = queue.take(key);
        gpu.ensure(pool.highWater());
        gpu.upload(got.slot, image);
        noteMean(key, image, got.slot);
        closeImage(image);
        readyAt.set(key, now());
        fading = true;
        n++;
        uploads++;
      }
      // Fully faded tiles need no time stamp.
      if (readyAt.size > 4 * pool.capacity) for (const [k, t] of readyAt) if (now() - t > TILE_FADE_MS) readyAt.delete(k);
    },

    /** Something is still changing: loads queued or in flight, results waiting, or a tile fading in. */
    busy: () => fading || wanted.size > 0 || queue.inFlight() > 0 || queue.readyKeys().length > 0 ||
      [...bodies.values()].some((b) => b.state === 'index'),

    /** @param {number} slot */
    texture: (slot) => gpu.texture(slot),
    bytes: () => gpu.bytes(),

    stats() {
      /** @type {Record<string, string>} */ const states = {};
      /** @type {Record<string, number[]>} */ const means = {};   // the far colour (meanColour), once measured
      for (const [id, b] of bodies) { states[id] = b.state; if (b.mean) means[id] = b.mean.map((v) => Math.round(v * 1e4) / 1e4); }
      /** @type {Record<string, number>} */ const extras = Object.fromEntries(EXTRA_CHANNELS.map((c) => [c, 0]));
      let aux = 0;
      for (const key of pool.keys()) {
        if (!isExtraKey(key)) continue;
        aux++;
        const c = key.slice(key.indexOf(':') + 1, key.indexOf('/'));
        extras[c] = (extras[c] ?? 0) + 1;
      }
      // aux: every data channel together (the governor drops them together); extras: resident slots per channel.
      // aux.on: relief and earthx on (the governor's first drop); extrasOff: the channels set aside now.
      return { ...queue.stats(), resident: pool.size(), capacity: pool.capacity, slotsMade: pool.highWater(), evictions: pool.evictions(),
        uploads, bytes: gpu.bytes(), lost: lostCount, bodies: states, means, aux: { on: !off.has('aux'), resident: aux, gaveWay: auxGaveWay }, extras,
        extrasOff: [...off] };
    },

    dispose() {
      disposed = true;
      queue.close(closeImage);
      pool.drop();
      gpu.dispose();
    }
  };

  /**
   * A level-0 colour tile just uploaded: measured (once per face) for the far globe's colour; when every level-0 tile
   * the index holds is measured, their mean is kept (texels of unimaged black as UNIMAGED_GREY in a tile with holes).
   * @param {string} key @param {any} image @param {number} slot  where it was uploaded
   */
  function noteMean(key, image, slot) {
    if (isExtraKey(key)) return;
    const m = /^([a-z0-9]+)\/0\/(\d)\//.exec(key);
    const b = m ? bodies.get(m[1]) : null;
    if (!m || !b?.index || b.mean || b.means.has(Number(m[2]))) return;
    const face = Number(m[2]), r = measure(image, slot);
    if (!r || r.n + r.black === 0) return;
    const holes = (b.holes?.[0]?.[face] ?? 0) > 0;
    const g = holes ? UNIMAGED_GREY * r.black : 0, all = r.n + r.black;
    b.means.set(face, [(r.sum[0] + g) / all, (r.sum[1] + g) / all, (r.sum[2] + g) / all]);
    const faces = [0, 1, 2, 3, 4, 5].filter((f) => b.index?.has('color', 0, f, 0, 0));
    if (faces.length && faces.every((f) => b.means.has(f))) {
      b.mean = [0, 1, 2].map((c) => faces.reduce((acc, f) => acc + /** @type {number[]} */ (b.means.get(f))[c], 0) / faces.length);
    }
  }

  /** @param {string} id @param {string} channel */
  function hasChannel(id, channel) {
    const b = bodies.get(id);
    return b?.state === 'ready' && (b.extra[channel]?.max ?? -1) >= 0;
  }

  /** @param {string} id @param {string} channel @returns {{source: any, simulated: boolean, maxLevel: number} | null} */
  function channelInfo(id, channel) {
    const b = bodies.get(id);
    if (!b || !hasChannel(id, channel)) return null;
    const ch = b.json?.channels?.[channel] ?? {};
    const sim = ch.simulated_fraction;
    return { source: ch.source ?? null, simulated: sim !== null && sim !== undefined, maxLevel: b.extra[channel].max };
  }
}

/** @param {ArrayBuffer} buffer */
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** A body's index, checked against the sha256 meta.json lists (as loader.js checks every data file). @param {string} url @param {string} sha256 */
async function defaultFetchJson(url, sha256) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buffer = await res.arrayBuffer();
  // crypto.subtle exists in every secure context the app is served from.
  if (globalThis.crypto?.subtle) {
    const sha = hex(await crypto.subtle.digest('SHA-256', buffer));
    if (sha !== sha256) throw new Error(`${url}: sha256 ${sha} is not the one meta.json lists`);
  }
  return JSON.parse(new TextDecoder().decode(buffer));
}

/**
 * A tile decoded off the main thread, rows top first (as the globes' pictures, loader.js). An aux tile ('data')
 * is decoded without colour conversion or premultiplication: its bytes are numbers (relief.js), not colours.
 * @param {string} url @param {AbortSignal} signal @param {'colour' | 'data'} [kind]
 */
async function defaultFetchImage(url, signal, kind = 'colour') {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return kind === 'data'
    ? createImageBitmap(await res.blob(), { imageOrientation: 'none', colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
    : createImageBitmap(await res.blob(), { imageOrientation: 'none' });
}
