// Map of the universe: the stream of a body's surface tiles (format tiles1,
// docs/universe/FORMATS.md section 6; the maths is bodytiles.js). One stream
// serves every tiled body of a map session, under one GPU budget:
//
//  · only a body meta.json names in its `tiles` list is streamed (setSources,
//    from data.js tileSources): the index is fetched from the URL meta.json
//    gives, checked against its sha256, and only once the body is more than
//    TILE_START_PX in radius on screen, so the first open of the map does not
//    grow (no request, no byte); a body it does not name is never asked for;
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
//    pool refills from the network or the service worker's tile cache.
//
// The GPU side is a small interface (createTileArrays), so the pool, the
// queue and the stream are unit-tested without a GL context.

import { tilePath, parseIndex, createTileSelector, TILE_PX } from './bodytiles.js';

const MB = 1024 * 1024;

/** A body's tiles are wanted from this radius on screen (CSS px), and dropped below TILE_STOP_PX (hysteresis). */
export const TILE_START_PX = 400;
export const TILE_STOP_PX = 340;
/** A tile fades in from what stood in for it over this long (ms): no pop. */
export const TILE_FADE_MS = 250;
/** Bytes a slot holds on the GPU: one 256 x 256 RGBA8 layer, no mipmaps. */
export const SLOT_BYTES = TILE_PX * TILE_PX * 4;
/** Layers per TEXTURE_2D_ARRAY (WebGL2 guarantees 256; small arrays let the pool grow in 8 MB steps). */
export const SLOTS_PER_ARRAY = 32;
/** The bodies the app can draw from tiles (their frames are known), when meta.json names their tiles. Giants keep their own globe. */
export const TILED_BODIES = Object.freeze(['earth', 'moon']);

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
     * is returned as `evicted`). Null when every slot is used at `stamp` (the frame needs them all).
     * @param {string} key @param {number} stamp
     * @returns {{slot: number, evicted: string | null} | null}
     */
    acquire(key, stamp) {
      const own = slotOf.get(key);
      if (own !== undefined) { used[own] = Math.max(used[own], stamp); return { slot: own, evicted: null }; }
      let s = free.length ? /** @type {number} */ (free.pop()) : next < capacity ? next++ : -1;
      /** @type {string | null} */ let evicted = null;
      if (s < 0) {
        let best = -1;
        for (let i = 0; i < next; i++) if (used[i] < stamp && (best < 0 || used[i] < used[best])) best = i;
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
 * @property {() => number} bytes                 GPU bytes of the arrays made (estimate: SLOT_BYTES a layer)
 * @property {() => boolean} lost
 * @property {() => void} reset                    forget the arrays (a lost context took them)
 * @property {() => void} dispose
 */

/**
 * TEXTURE_2D_ARRAYs of SLOTS_PER_ARRAY 256 x 256 RGBA8 layers, made through the renderer as the pool grows.
 * Linear filtering, no mipmaps (the level of detail keeps a texel near a pixel); clamped at the edges.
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
 *             selector: ReturnType<typeof createTileSelector>, maxLevel: number, ext: string, folder: string}} BodyTiles
 *          folder: the URL of the index's folder (ends in "/"), where its tiles are */

/** @typedef {Pick<import('../types/providers.js').TileSource, 'body' | 'url' | 'sha256'> & Partial<import('../types/providers.js').TileSource>} StreamSource */

/**
 * @param {{tier: string, gpu: TileGpu, now?: () => number,
 *          fetchJson?: (url: string, sha256: string) => Promise<any>,
 *          fetchImage?: (url: string, signal: AbortSignal) => Promise<any>,
 *          closeImage?: (image: any) => void, onChange?: () => void}} opts
 *        fetchJson: the index, checked against the sha256 meta.json gives
 */
export function createTileStream({ tier, gpu, now = () => performance.now(),
  fetchJson = defaultFetchJson, fetchImage = defaultFetchImage, closeImage = (im) => im?.close?.(), onChange = () => {} }) {
  const budget = TILE_BUDGETS[/** @type {keyof typeof TILE_BUDGETS} */ (tier)];
  if (!budget) throw new Error(`unknown tier "${tier}"`);
  const pool = createSlotPool(tileSlots(tier));
  /** @type {Map<string, BodyTiles>} */ const bodies = new Map();
  /** @type {Map<string, StreamSource>} */ let sources = new Map();
  /** @type {Map<string, string>} */ const urlOf = new Map();
  const queue = createFetchQueue({ limit: budget.fetches, load: (key, signal) => fetchImage(/** @type {string} */ (urlOf.get(key)), signal), onSettle: onChange });
  /** @type {Map<string, number>} */ const readyAt = new Map();      // key -> when it was uploaded
  /** @type {Map<string, number>} */ let wanted = new Map();         // key -> priority, this frame
  let stamp = 0, fading = false, uploads = 0, lostCount = 0, disposed = false;

  /** @param {string} id @returns {BodyTiles} */
  function bodyOf(id) {
    let b = bodies.get(id);
    if (!b) {
      b = { state: 'off', index: null, json: null, selector: createTileSelector(), maxLevel: -1, ext: 'jpg', folder: '' };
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

  /** @param {string} id @param {number} level @param {number} face @param {number} x @param {number} y @param {number} priority */
  function want(id, level, face, x, y, priority) {
    const b = bodyOf(id);
    if (!b.index?.has('color', level, face, x, y)) return;
    const key = tileKey(id, level, face, x, y);
    if (pool.slot(key) >= 0 || queue.failed(key)) return;
    if (!urlOf.has(key)) urlOf.set(key, b.folder + tilePath(id, 'color', level, face, x, y, b.ext).slice(id.length + 1));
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
        b.state = 'ready';
      }).catch(() => { b.state = 'none'; }).finally(onChange);
      return b.state;
    },
    /** @param {string} id */
    state: (id) => bodies.get(id)?.state ?? 'off',
    /**
     * What the loaded index says about the map (for the card), else null: its `source` (title, credit, size,
     * accuracy), whether parts of it are simulated, its finest level; and what meta.json's entry says: the
     * whole map simulated, its licence and credits.
     * @param {string} id
     * @returns {{source: any, simulated: boolean, maxLevel: number, entry: {simulated: boolean, license: string | null, credits: readonly string[]}} | null}
     */
    info(id) {
      const b = bodies.get(id), src = sources.get(id);
      if (b?.state !== 'ready' || !b.index) return null;
      const sim = b.json?.channels?.color?.simulated_fraction;
      return { source: b.json.source ?? null, simulated: b.index.simulated || (sim !== null && sim !== undefined), maxLevel: b.maxLevel,
        entry: { simulated: !!src?.simulated, license: src?.license ?? null, credits: src?.credits ?? [] } };
    },
    /** @param {string} id */
    maxLevel: (id) => bodies.get(id)?.maxLevel ?? -1,

    /** Start a frame: a new stamp for the pool's LRU, an empty want list. A lost context drops every slot. */
    beginFrame() {
      stamp++;
      fading = false;
      wanted = new Map();
      if (gpu.lost()) {
        if (pool.highWater() > 0 || readyAt.size) { pool.drop(); readyAt.clear(); gpu.reset(); lostCount++; }
        return false;
      }
      return true;
    },

    /**
     * The tiles to draw for a body (createTileSelector), with the tier's pixel target.
     * @param {string} id
     * @param {Omit<import('./bodytiles.js').SelectParams, 'pixelTarget' | 'maxLevel'>} params
     */
    select(id, params) {
      const b = bodyOf(id);
      return b.selector.select({ ...params, pixelTarget: budget.pixelTarget, maxLevel: Math.max(0, b.maxLevel) });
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
        const got = pool.acquire(key, stamp);
        if (!got) continue;                       // every slot drawn this frame: wait
        if (got.evicted) readyAt.delete(got.evicted);
        const image = queue.take(key);
        gpu.ensure(pool.highWater());
        gpu.upload(got.slot, image);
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
      for (const [id, b] of bodies) states[id] = b.state;
      return { ...queue.stats(), resident: pool.size(), capacity: pool.capacity, slotsMade: pool.highWater(), evictions: pool.evictions(),
        uploads, bytes: gpu.bytes(), lost: lostCount, bodies: states };
    },

    dispose() {
      disposed = true;
      queue.close(closeImage);
      pool.drop();
      gpu.dispose();
    }
  };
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

/** A tile decoded off the main thread, rows top first (as the globes' pictures, loader.js). @param {string} url @param {AbortSignal} signal */
async function defaultFetchImage(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return createImageBitmap(await res.blob(), { imageOrientation: 'none' });
}
