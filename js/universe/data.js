// Map of the universe: the data plan. From universe/meta.json to an ordered
// list of file jobs for this device, and a session that runs them and says
// what became ready. DOM-free and unit-tested.
//
// What is here: reading and checking meta.json (DATA-DESIGN.md A2), choosing
// files for a device tier and for "Real data only" under the equal-fraction
// rule (A6), the order files load in, the guard that keeps simulated points
// from ever passing as measured (A4), and the events the interface listens
// to. What is NOT here: fetching, decoding, the worker pool and the service
// worker's cache. Those are the data stream's, behind the Loader interface
// below, so this file runs unchanged in Node with a fake loader.
//
// No file name appears in this module and none may appear in any other:
// meta.json's `files` list is the only place a path comes from.
//
// The contract read here is DATA-DESIGN.md Part A as corrected by the
// approved updates U1 to U7 (docs/universe/FORMATS.md is the normative text
// once merged): `base` is relative to meta.json's own URL, a file is
// identified by (layer, tier), and only layers with numeric fractions are
// uniform samples.

import { BUDGETS } from './tiers.js';
import { AU_M, LY_M, PC_M, M_PER_KM, C_M_PER_S, EDGE_RADIUS_M, AFTERGLOW_RADIUS_M, MPC_M, unitMetres } from './units.js';

/** The one fixed path of the data contract. Everything else is `meta.base + file.path`, resolved against it. */
export const META_URL = 'universe/meta.json';
/** The meta.json layout this engine reads. */
export const META_FORMAT = 1;

// ---- the 16-bit attribute word of every point (DATA-DESIGN A4) ----
export const CLS_KIND_MASK = 0x7;
export const CLS_ENV_SHIFT = 3, CLS_ENV_MASK = 0x3;
/**
 * Bit 7: the environment bits mean something. Where it is clear the point
 * could not be classified (sampling too sparse) and must NOT be weighted as
 * a void: environment weights apply only where this bit is set.
 */
export const CLS_ENV_CLASSIFIED = 0x80;
export const CLS_SOURCE_SHIFT = 8, CLS_SOURCE_MASK = 0xF;
/** Source 15: a simulated point. Drawn in the simulated style, hidden by "Real data only", never given an object card. */
export const SOURCE_SIMULATED = 15;
/** The kinds that are drawn in a colour of their own; every other kind takes the galaxy colour. */
export const KIND_RED_GALAXY = 1, KIND_QUASAR = 3;

/** The measured web and the simulated fill that completes it: the pair the equal-fraction rule binds. */
export const WEB_REAL = 'web_real', WEB_FILL = 'web_fill';
const WEB_CHAIN = 'web';

// Files this small carry labels and records, not points: they load first so
// names are on screen before the megabytes behind them.
const ENTRY_BYTES = 64 * 1024;
// Fractions are decimal (0.05, 0.10 ...): compare with a tolerance far below
// the smallest tier step.
const F_EPS = 1e-9;

// ---- meta.json ----

/**
 * One entry of meta.json's `files` (docs/universe/FORMATS.md section 4), as
 * readMeta() has checked it.
 * @typedef {Object} MetaFile
 * @property {string} id
 * @property {string} path         relative to meta.base
 * @property {'upc1'|'sbf1'|'json'|'image'} format
 * @property {string} layer
 * @property {number|null} tier
 * @property {[number, number]|null} fraction
 * @property {number} [count]
 * @property {string|null} [unit]
 * @property {string|null} [origin]
 * @property {boolean} simulated
 * @property {number} bytes
 * @property {string} sha256
 * @property {string} [decoded_sha256]  UPC1 only
 * @property {string} [license]
 * @property {string[]} [credit_ids]
 * @property {number} [width]        image only
 * @property {number} [height]       image only
 * @property {string} [media_type]   image only
 */
/**
 * A checked, deeply frozen meta.json. Only what the engine relies on is
 * spelled out; FORMATS.md section 4 is the full contract.
 * @typedef {Object} Meta
 * @property {1} format
 * @property {string} build
 * @property {string} base           "<build>/", relative to meta.json's URL
 * @property {boolean} [fixture]
 * @property {Record<string, number>} constants
 * @property {Record<string, number>} cosmology
 * @property {{ z: number[], dc_Mpc: number[], lookback_Gyr: number[], age_Gyr: number[] }} [distance_table]
 * @property {MetaFile[]} files
 * @property {Record<string, { short: string, text: string, url: string|null, license: string }>} [credits]
 * @property {Record<string, string>} [accuracy]
 */

const FORMATS = Object.freeze(['upc1', 'sbf1', 'json', 'image']);
/** @param {string} what @returns {never} */
const fail = (what) => { throw new Error(`meta.json: ${what}`); };
/** @param {number} a @param {number} b @param {string} what */
const agree = (a, b, what) => { if (!(Math.abs(a - b) <= 1e-9 * Math.abs(b))) fail(`${what} is ${a}, the engine has ${b}`); };

/** @param {any} f  an untrusted files entry @param {Set<string>} seen */
function checkFile(f, seen) {
  const where = `files entry ${JSON.stringify(f?.id)}`;
  if (typeof f?.id !== 'string' || !f.id) fail('a files entry has no id');
  if (seen.has(f.id)) fail(`duplicate file id ${f.id}`);
  seen.add(f.id);
  // A path is joined to `base` and fetched: it must stay inside the build's directory.
  if (typeof f.path !== 'string' || !/^[\w.-]+(\/[\w.-]+)*$/.test(f.path) || f.path.split('/').includes('..')) fail(`${where}: bad path`);
  if (typeof f.layer !== 'string' || !f.layer) fail(`${where}: no layer`);
  if (!Number.isInteger(f.bytes) || f.bytes <= 0) fail(`${where}: bytes must be a positive integer`);
  if (!/^[0-9a-f]{64}$/.test(f.sha256 || '')) fail(`${where}: sha256 must be 64 hex digits`);
  if (typeof f.simulated !== 'boolean') fail(`${where}: simulated must be true or false`);
  if (!FORMATS.includes(f.format)) fail(`${where}: unknown format ${JSON.stringify(f.format)}`);
  // tier null: the layer's one and only file (a JSON layer, an image).
  if (f.tier !== null && (!Number.isInteger(f.tier) || f.tier < 0)) fail(`${where}: tier must be an integer, 0 or more, or null`);
  // A file is identified by (layer, tier): there are no part files.
  if (seen.has(`${f.layer}\n${f.tier}`)) fail(`${where}: a second file for tier ${f.tier} of ${f.layer}`);
  seen.add(`${f.layer}\n${f.tier}`);
  // A numeric fraction says the tier is a uniform sample; null says its
  // tiers are by priority (stars) or that it is not sampled at all.
  if (f.fraction != null) {
    const [lo, hi] = Array.isArray(f.fraction) ? f.fraction : [];
    if (!(lo >= 0 && hi > lo && hi <= 1)) fail(`${where}: fraction must be [lo, hi) within 0..1, or null`);
  }
  if (f.unit != null) unitMetres(f.unit);
  // The simulated fill is a layer of its own, never mixed into a measured one.
  if (f.simulated !== (f.layer === WEB_FILL)) fail(`${where}: simulated flag and layer disagree`);
}

/**
 * Check a parsed meta.json and return it deeply frozen. Throws with the
 * reason on anything the engine cannot rely on: a build that fails here is
 * treated as absent, exactly as a missing file is.
 * @param {any} json  the parsed, untrusted meta.json
 * @returns {Meta}
 */
export function readMeta(json) {
  if (json?.format !== META_FORMAT) fail(`format ${json?.format}, this engine reads ${META_FORMAT}`);
  if (typeof json.build !== 'string' || !json.build) fail('no build id');
  // Files are cached as immutable under their URL, so every build has a
  // directory of its own, named for the build, beside meta.json.
  if (typeof json.base !== 'string' || !/^[\w.-]+\/$/.test(json.base) || json.base !== `${json.build}/`) {
    fail(`base must be "<build>/", got ${JSON.stringify(json.base)}`);
  }
  const k = json.constants || fail('no constants');
  agree(k.c_kms * M_PER_KM, C_M_PER_S, 'constants.c_kms');
  agree(k.au_km * M_PER_KM, AU_M, 'constants.au_km');
  agree(k.pc_km * M_PER_KM, PC_M, 'constants.pc_km');
  agree(k.ly_km * M_PER_KM, LY_M, 'constants.ly_km');
  const c = json.cosmology || fail('no cosmology');
  // The edge is drawn before meta.json arrives, from the engine's own
  // figures: a build made with another cosmology must come with an engine
  // that knows it.
  if (Math.abs(c.D_particle_horizon_Mpc * MPC_M - EDGE_RADIUS_M) > 1e-6 * EDGE_RADIUS_M) fail(`particle horizon ${c.D_particle_horizon_Mpc} Mpc differs from the engine's`);
  if (Math.abs(c.D_last_scattering_Mpc * MPC_M - AFTERGLOW_RADIUS_M) > 1e-6 * AFTERGLOW_RADIUS_M) fail(`last scattering ${c.D_last_scattering_Mpc} Mpc differs from the engine's`);
  if (!Array.isArray(json.files)) fail('no files list');
  const seen = new Set();
  for (const f of json.files) checkFile(f, seen);
  for (const f of json.files) {
    if (f.tier === null && json.files.some((/** @type {any} */ g) => g !== f && g.layer === f.layer)) fail(`files entry ${JSON.stringify(f.id)}: an untiered file must be its layer's only file`);
  }
  /** @param {unknown} o @returns {unknown} */
  const freeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(freeze); } return o; };
  return /** @type {Meta} */ (freeze(json));
}

// ---- the plan ----

/**
 * One file to load.
 *
 * @typedef {Object} FileJob
 * @property {string} id         meta.json's file id
 * @property {string} url        absolute URL to fetch (meta.base + file.path against meta.json's URL): also the immutable cache key
 * @property {'upc1'|'sbf1'|'json'|'image'} format  how to decode it
 * @property {string} layer      the layer it belongs to (LayerRegistry routes on this)
 * @property {number|null} tier  tier index within its layer, null for a layer's only file; (layer, tier) identifies a file
 * @property {number[]|null} fraction  [lo, hi) sampling interval of a uniformly sampled layer, else null
 * @property {number} bytes      size on the wire
 * @property {string} sha256     of the file as served
 * @property {string|null} decodedSha256  of the decoded points (UPC1), for the decode worker's check
 * @property {number|null} count number of points or records, when meta states it
 * @property {boolean} simulated true only for the fill: NEVER drawn or described as measured
 * @property {string|null} unit  length unit of its positions, when it has one
 * @property {string|null} origin  "geocentre" | "heliocentre" | "SSB"
 * @property {string[]} creditIds  keys into meta.credits. For a point file they equal its points' source keys.
 * @property {'entry'|'first'|'refine'} stage  when it loads: labels and records, then each layer's first tier, then refinements
 * @property {string} chain      files that refine one another, in `step` order. The real web and its fill share one chain.
 * @property {number} step       position in the chain. Every job of a step is delivered together or not at all.
 */

// A layer's files as an unbroken run of tiers from 0. A tier whose
// predecessor is absent is dropped with everything above it: for a sampled
// layer it would not be a uniform sample, and for any layer the lower tier
// is what the higher one refines.
/** @param {MetaFile} f */
const tierOf = (f) => f.tier ?? 0;   // an untiered file is its layer's tier 0
/** @typedef {MetaFile & { fraction: [number, number] }} SampledFile */
/** @param {MetaFile} f @returns {f is SampledFile} */
const isSampled = (f) => !!f.fraction;
/** @param {MetaFile[]} files @returns {MetaFile[]} */
function tiersOf(files) {
  /** @type {MetaFile[]} */
  const run = [];
  for (const f of [...files].sort((a, b) => tierOf(a) - tierOf(b))) {
    if (tierOf(f) !== run.length) break;
    if (f.fraction) {
      // A sampled tier continues the interval of the one below it; above an
      // unsampled tier it continues nothing, so it is not a uniform sample.
      const below = run.length ? run[run.length - 1].fraction?.[1] : 0;
      if (below === undefined || Math.abs(f.fraction[0] - below) > F_EPS) break;
    }
    run.push(f);
  }
  return run;
}

/**
 * Choose and order the files for a device.
 *
 * The equal-fraction rule (DATA-DESIGN A6): with the fill on, the real web
 * and the simulated fill are drawn at the SAME sampling fraction f, or the
 * seam between them would be a step in brightness. So both stop at the
 * largest f that the tier allows and that both actually have, and they
 * advance through one chain, step by step, together. With "Real data only"
 * the fill is not loaded at all and the real web may go to the tier's
 * realOnlyFraction.
 *
 * Every other layer takes its tiers up to the device's detailTier, whether
 * they are uniform samples or, as for stars, ordered by priority
 * (fraction null).
 *
 * Order: files under 64 KB first (they carry labels), then the first step
 * of every layer in `layerOrder` (the scene lists first what its opening
 * view shows), then refinements step by step.
 *
 * @param {Meta} meta
 * @param {{metaUrl:string, tier:'phone'|'tablet'|'desktop', realOnly?:boolean, layerOrder?:string[]}} options
 *        `metaUrl` is the absolute URL meta.json was fetched from.
 * @returns {{jobs:FileJob[], fraction:number, totalBytes:number}}
 *          `fraction` is the web's sampling fraction this plan reaches (0 if the build has no web).
 */
export function planFiles(meta, { metaUrl, tier, realOnly = false, layerOrder = [WEB_REAL, WEB_FILL] }) {
  const budget = BUDGETS[tier];
  if (!budget) throw new Error(`unknown tier "${tier}"`);
  /** @type {Map<string, MetaFile[]>} */
  const byLayer = new Map();
  for (const f of meta.files) {
    if (realOnly && f.simulated) continue;
    const list = byLayer.get(f.layer) || [];
    byLayer.set(f.layer, list);
    list.push(f);
  }
  /** @param {string} layer */
  const sampled = (layer) => tiersOf(byLayer.get(layer) || []).filter(isSampled);
  const real = sampled(WEB_REAL), fill = sampled(WEB_FILL);
  const paired = !realOnly && fill.length > 0;
  const limit = realOnly ? budget.realOnlyFraction : budget.fraction;
  /** @param {SampledFile[]} run @param {number} h */
  const endsAt = (run, h) => run.some((f) => Math.abs(f.fraction[1] - h) <= F_EPS);
  // The fractions the web may stop at: tier boundaries of the real web
  // within the device's limit and, with the fill on, of the fill as well.
  // Each is one step of the chain; files between two of them go together.
  const stops = real.map((f) => f.fraction[1]).filter((h) => h <= limit + F_EPS && (!paired || endsAt(fill, h)));
  const fraction = stops.length ? stops[stops.length - 1] : 0;

  /** @type {FileJob[]} */
  const jobs = [];
  /** @param {string} layer */
  const rank = (layer) => { const i = layerOrder.indexOf(layer); return i < 0 ? layerOrder.length : i; };
  for (const [layer, files] of byLayer) {
    const web = layer === WEB_REAL || layer === WEB_FILL;
    // The web pair is held to the common fraction; every other layer, whether
    // sampled or by priority, takes its tiers up to the device's detail tier.
    const run = tiersOf(files).filter((f) => (web ? f.fraction && f.fraction[1] <= fraction + F_EPS : tierOf(f) <= budget.detailTier));
    run.forEach((f, index) => {
      // A web file passed the filter above only with a fraction.
      const step = web ? stops.findIndex((h) => /** @type {SampledFile} */ (f).fraction[1] <= h + F_EPS) : index;
      jobs.push({
        id: f.id, url: new URL(meta.base + f.path, metaUrl).href, format: f.format, layer, tier: f.tier,
        fraction: f.fraction || null, bytes: f.bytes, sha256: f.sha256, decodedSha256: f.decoded_sha256 ?? null,
        count: f.count ?? null, simulated: f.simulated, unit: f.unit ?? null, origin: f.origin ?? null,
        creditIds: f.credit_ids || [],
        stage: f.bytes < ENTRY_BYTES ? 'entry' : step === 0 ? 'first' : 'refine',
        chain: web ? WEB_CHAIN : layer, step
      });
    });
  }
  const STAGE = { entry: 0, first: 1, refine: 2 };
  jobs.sort((a, b) => STAGE[a.stage] - STAGE[b.stage]
    || (a.stage === 'refine' ? a.step - b.step : 0)
    || rank(a.layer) - rank(b.layer)
    || a.bytes - b.bytes
    || (a.id < b.id ? -1 : 1));
  return { jobs: jobs.map((j) => Object.freeze(j)), fraction, totalBytes: jobs.reduce((n, j) => n + j.bytes, 0) };
}

// ---- measured is measured, simulated is simulated ----

/**
 * The guard of DATA-DESIGN A4. A decoded point file is accepted only if
 * three independent statements agree: the file list (job.simulated), the
 * file's own header, and the source bits of every point. A pipeline bug
 * that mixed simulated points into a measured file, or the reverse, throws
 * here and the file is treated as missing.
 * @param {FileJob} job
 * @param {{ header: { layer: string, simulated: boolean, count: number }, points: Int16Array }} decoded
 *        parseUPC's result (points: x, y, z, cls per point)
 */
export function verifyDecoded(job, { header, points }) {
  /** @param {string} what @returns {never} */
  const bad = (what) => { throw new Error(`${job.id}: ${what}`); };
  if (header.layer !== job.layer) bad(`header says layer ${header.layer}, the file list says ${job.layer}`);
  if (header.simulated !== job.simulated) bad(`header says simulated ${header.simulated}, the file list says ${job.simulated}`);
  if (points.length !== header.count * 4) bad(`${points.length / 4} points decoded, the header says ${header.count}`);
  if (job.count !== null && job.count !== header.count) bad(`${header.count} points, the file list says ${job.count}`);
  for (let i = 3; i < points.length; i += 4) {
    if ((((points[i] >> CLS_SOURCE_SHIFT) & CLS_SOURCE_MASK) === SOURCE_SIMULATED) !== job.simulated) {
      bad(`point ${(i - 3) / 4} is ${job.simulated ? 'not ' : ''}marked simulated, against its file`);
    }
  }
}

// ---- the session ----

/**
 * Fetches and decodes one file. Implemented by the data stream (fetch with
 * progress, sha256 check, the decode workers, the service worker's
 * build-keyed cache); a test passes a fake.
 *
 * @typedef {Object} Loader
 * @property {(job:FileJob, io:{signal:AbortSignal, onProgress:(bytesLoaded:number) => void}) => Promise<*>} load
 *           Resolves with the file's decoded payload: for a point file,
 *           parseUPC's `{ header, points }`; for JSON, the parsed value.
 *           Rejects on any failure (network, hash, decode); the session then
 *           marks the layer and carries on with the others.
 */

/**
 * @typedef {Object} LayerLoadState
 * @property {'loading'|'ready'|'unavailable'} state
 *           ready: at least its first step is delivered. unavailable: its first step failed (retried on the next entry).
 * @property {number} fraction  sampling fraction delivered so far (1 for an untiered layer that is ready)
 * @property {boolean} simulated
 */

/**
 * What each event of a load session carries.
 * @typedef {Object} LoadEvents
 * @property {{ loadedBytes: number, totalBytes: number }} progress
 * @property {{ job: FileJob, data: any }} file
 * @property {{ layer: string } & LayerLoadState} layer
 * @property {{ failed: FileJob[] }} done
 */
/**
 * @typedef {Object} LoadSession
 * @property {<K extends keyof LoadEvents>(type: K, fn: (detail: LoadEvents[K]) => void) => () => boolean} on
 * @property {() => void} start   Begin loading. Calling it twice does nothing.
 * @property {() => void} cancel  Stop: in-flight loads are aborted and no further event is emitted.
 * @property {() => { loadedBytes: number, totalBytes: number, layers: Record<string, LayerLoadState> }} state
 *           A snapshot for the legend and the debug hook.
 */

/**
 * Run a plan through a loader.
 *
 * Events (on(type, fn) returns an unsubscribe function):
 *   'progress'  { loadedBytes, totalBytes }            as bytes arrive, for the indicator
 *   'file'      { job, data }                          a file is ready to draw. Delivered only when every job of its
 *                                                      step has loaded and the step before it was delivered, so the
 *                                                      real web and the fill always advance to a new fraction together
 *   'layer'     { layer, state, fraction, simulated }  a layer's LayerLoadState changed
 *   'done'      { failed: FileJob[] }                  nothing is left to load
 * A failed file ends its chain at the step before it: a lost higher tier
 * keeps the lower fraction, and every other layer continues.
 *
 * @param {{jobs:FileJob[], loader:Loader, concurrency?:number}} options
 *        `concurrency` matches the decode pool (two workers by design).
 * @returns {LoadSession}
 */
export function createLoadSession({ jobs, loader, concurrency = 2 }) {
  /** @type {{ [K in keyof LoadEvents]: Set<(detail: LoadEvents[K]) => void> }} */
  const listeners = { progress: new Set(), file: new Set(), layer: new Set(), done: new Set() };
  /** @template {keyof LoadEvents} K @param {K} type @param {LoadEvents[K]} detail */
  const emit = (type, detail) => {
    for (const fn of /** @type {Set<(detail: LoadEvents[K]) => void>} */ (listeners[type])) {
      try { fn(detail); } catch (err) { /* one bad listener must not stall the load */ }
    }
  };
  const abort = new AbortController();
  const totalBytes = jobs.reduce((n, j) => n + j.bytes, 0);
  /** @type {Map<FileJob, number>} */
  const loaded = new Map();        // job -> bytes received so far
  /** @type {Map<FileJob, any>} */
  const results = new Map();       // job -> decoded payload, until its step is delivered
  /** @type {FileJob[]} */
  const failed = [];
  /** @type {Map<string, { delivered: number, brokenAt: number }>} */
  const chains = new Map();        // chain -> { delivered: next step to deliver, brokenAt: first failed step }
  /** @type {Map<string, LayerLoadState>} */
  const layers = new Map();        // layer -> LayerLoadState
  let next = 0, running = 0, started = false, finished = false;

  for (const j of jobs) {
    if (!chains.has(j.chain)) chains.set(j.chain, { delivered: 0, brokenAt: Infinity });
    if (!layers.has(j.layer)) layers.set(j.layer, { state: 'loading', fraction: 0, simulated: j.simulated });
  }
  // Every job's chain and layer were registered just above, so these two
  // lookups always find one.
  /** @param {string} id */
  const chainOf = (id) => /** @type {{ delivered: number, brokenAt: number }} */ (chains.get(id));
  /** @param {string} id */
  const layerOf = (id) => /** @type {LayerLoadState} */ (layers.get(id));
  /** @param {string} chain @param {number} step */
  const stepJobs = (chain, step) => jobs.filter((j) => j.chain === chain && j.step === step);
  /** @param {string} layer @param {Partial<LayerLoadState>} patch */
  const setLayer = (layer, patch) => {
    const st = Object.assign(layerOf(layer), patch);
    emit('layer', { layer, ...st });
  };

  /** @param {string} chainId */
  function deliver(chainId) {
    const chain = chainOf(chainId);
    for (;;) {
      const group = stepJobs(chainId, chain.delivered);
      if (!group.length || chain.delivered >= chain.brokenAt || !group.every((j) => results.has(j))) return;
      chain.delivered++;
      for (const j of group) {
        const data = results.get(j);
        results.delete(j);
        emit('file', { job: j, data });
      }
      for (const layer of new Set(group.map((j) => j.layer))) {
        const reached = group.filter((j) => j.layer === layer).map((j) => (j.fraction ? j.fraction[1] : 1));
        setLayer(layer, { state: 'ready', fraction: Math.max(...reached) });
      }
    }
  }

  /** @param {FileJob} job */
  function breakChain(job) {
    const chain = chainOf(job.chain);
    chain.brokenAt = Math.min(chain.brokenAt, job.step);
    failed.push(job);
    // What was loaded past the break can never be delivered: let it go.
    for (const j of [...results.keys()]) if (j.chain === job.chain && j.step >= chain.brokenAt) results.delete(j);
    for (const j of jobs) {
      if (j.chain === job.chain && layerOf(j.layer).state === 'loading' && chain.brokenAt <= chain.delivered) {
        setLayer(j.layer, { state: 'unavailable' });
      }
    }
  }

  /** @param {FileJob} job */
  async function run(job) {
    try {
      const data = await loader.load(job, {
        signal: abort.signal,
        onProgress: (bytes) => {
          loaded.set(job, Math.min(job.bytes, bytes));
          emit('progress', { loadedBytes: [...loaded.values()].reduce((a, b) => a + b, 0), totalBytes });
        }
      });
      if (abort.signal.aborted) return;
      if (job.format === 'upc1') verifyDecoded(job, data);
      loaded.set(job, job.bytes);
      emit('progress', { loadedBytes: [...loaded.values()].reduce((a, b) => a + b, 0), totalBytes });
      results.set(job, data);
      deliver(job.chain);
    } catch (err) {
      if (!abort.signal.aborted) breakChain(job);
    }
  }

  function pump() {
    while (running < concurrency && next < jobs.length) {
      const job = jobs[next++];
      if (job.step >= chainOf(job.chain).brokenAt) continue;   // its chain ended below it
      running++;
      run(job).finally(() => { running--; pump(); });
    }
    if (!running && next >= jobs.length && !finished && !abort.signal.aborted) {
      finished = true;
      emit('done', { failed: [...failed] });
    }
  }

  return {
    on(type, fn) {
      if (!listeners[type]) throw new Error(`unknown event "${type}"`);
      const set = /** @type {Set<typeof fn>} */ (listeners[type]);
      set.add(fn);
      return () => set.delete(fn);
    },
    /** Begin loading. Calling it twice does nothing. */
    start() { if (!started) { started = true; pump(); } },
    /** Stop: in-flight loads are aborted and no further event is emitted. */
    cancel() { abort.abort(); },
    /** A snapshot for the legend and the debug hook. */
    state: () => ({
      loadedBytes: [...loaded.values()].reduce((a, b) => a + b, 0), totalBytes,
      layers: Object.fromEntries([...layers].map(([id, st]) => [id, { ...st }]))
    })
  };
}
