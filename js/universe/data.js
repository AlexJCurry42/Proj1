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
/**
 * The layers whose every point is simulated (FORMATS.md 2, 2a): the fill
 * and the galaxy models' simulated populations. No other layer may say so.
 */
export const SIMULATED_LAYERS = Object.freeze([WEB_FILL, 'milkyway_sim', 'andromeda_sim']);

// Files this small carry labels and records, not points: they load first so
// names are on screen before the megabytes behind them.
const ENTRY_BYTES = 64 * 1024;
// Fractions are decimal (0.05, 0.10 ...): compare with a tolerance far below
// the smallest tier step.
const F_EPS = 1e-9;

// ---- meta.json ----

/** @typedef {import('../types/providers.js').MetaFile} MetaFile */
/** @typedef {import('../types/providers.js').Meta} Meta */
/** @typedef {import('../types/providers.js').FileJob} FileJob */
/** @typedef {import('../types/providers.js').Loader} Loader */
/** @typedef {import('../types/providers.js').LayerLoadState} LayerLoadState */
/** @typedef {import('../types/providers.js').LoadEvents} LoadEvents */
/** @typedef {import('../types/providers.js').LoadSession} LoadSession */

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
  // A path is joined to `base` and fetched: it must stay inside universe/.
  if (typeof f.path !== 'string' || !/^[\w.-]+(\/[\w.-]+)*$/.test(f.path) || f.path.split('/').includes('..')) fail(`${where}: bad path`);
  if (typeof f.layer !== 'string' || !f.layer) fail(`${where}: no layer`);
  if (!Number.isInteger(f.bytes) || f.bytes <= 0) fail(`${where}: bytes must be a positive integer`);
  if (!/^[0-9a-f]{64}$/.test(f.sha256 || '')) fail(`${where}: sha256 must be 64 hex digits`);
  if (typeof f.simulated !== 'boolean') fail(`${where}: simulated must be true or false`);
  if (!FORMATS.includes(f.format)) fail(`${where}: unknown format ${JSON.stringify(f.format)}`);
  // tier null: the layer's one and only file (a JSON layer, an image).
  if (f.tier !== null && (!Number.isInteger(f.tier) || f.tier < 0)) fail(`${where}: tier must be an integer, 0 or more, or null`);
  // A file is identified by (layer, tier, region): region is the HEALPix
  // sky pixel of a region-tiered layer (FORMATS.md 2a), null elsewhere.
  if (f.region != null && (!Number.isInteger(f.region) || f.region < 0 || !Number.isInteger(f.healpix_order))) fail(`${where}: bad region`);
  const key = `${f.layer}\n${f.tier}\n${f.region ?? ''}`;
  if (seen.has(key)) fail(`${where}: a second file for tier ${f.tier} of ${f.layer}${f.region != null ? `, region ${f.region}` : ''}`);
  seen.add(key);
  // A numeric fraction says the tier is a uniform sample; null says its
  // tiers are by priority (stars) or that it is not sampled at all.
  if (f.fraction != null) {
    const [lo, hi] = Array.isArray(f.fraction) ? f.fraction : [];
    if (!(lo >= 0 && hi > lo && hi <= 1)) fail(`${where}: fraction must be [lo, hi) within 0..1, or null`);
  }
  if (f.unit != null) unitMetres(f.unit);
  // A simulated population is a layer of its own, never mixed into a measured one.
  if (f.simulated !== SIMULATED_LAYERS.includes(f.layer)) fail(`${where}: simulated flag and layer disagree`);
}

/** The format of a body's surface tiles (FORMATS.md section 6). */
export const TILES_FORMAT = 'tiles1';
const HEX64 = /^[0-9a-f]{64}$/;

/** @param {any} t  an untrusted tiles entry @param {Set<string>} bodies */
function checkTiles(t, bodies) {
  const where = `tiles entry ${JSON.stringify(t?.id)}`;
  const body = typeof t?.body === 'string' && /^[a-z][a-z0-9]*$/.test(t.body) ? t.body : fail(`${where}: bad body`);
  if (bodies.has(body)) fail(`${where}: a second tiles entry for ${body}`);
  bodies.add(body);
  // One entry per layer <body>_tiles; its index sits in the fixed folder tiles/<body>/ beside meta.json.
  if (t.layer !== `${body}_tiles` || t.id !== t.layer) fail(`${where}: id and layer must be ${body}_tiles`);
  if (t.format !== TILES_FORMAT) fail(`${where}: unknown format ${JSON.stringify(t.format)}`);
  // The index's own name is meta.json's to give (no file name in the engine); it must stay in its body's folder.
  if (typeof t.path !== 'string' || !/^tiles\/[a-z][a-z0-9]*\/[\w.-]+$/.test(t.path) || !t.path.startsWith(`tiles/${body}/`) ||
    t.path.endsWith('/..') || t.path.endsWith('/.')) fail(`${where}: bad path`);
  for (const k of ['bytes', 'count', 'tile_bytes']) if (!Number.isInteger(t[k]) || t[k] <= 0) fail(`${where}: ${k} must be a positive integer`);
  for (const k of ['sha256', 'tiles_sha256']) if (!HEX64.test(t[k] || '')) fail(`${where}: ${k} must be 64 hex digits`);
  if (typeof t.simulated !== 'boolean') fail(`${where}: simulated must be true or false`);
  if (typeof t.license !== 'string' || !t.license) fail(`${where}: no license`);
  if (!Array.isArray(t.credit_ids) || !t.credit_ids.every((/** @type {unknown} */ c) => typeof c === 'string' && c)) fail(`${where}: credit_ids must be a list of ids`);
}

/**
 * The bodies meta.json names surface tiles for, each with what the tile stream and the card need: where its
 * index is (`path` against meta.json's own URL, not `base`: the folders live at a fixed place), the index's
 * sha256 (checked as every data file's is), whether the map is simulated, its licence and its credits
 * (credit_ids resolved through `credits` to their short names, as the card's "Measured by" line does).
 * @param {Meta} meta @param {string} metaUrl  the absolute URL meta.json was fetched from
 * @returns {import('../types/providers.js').TileSource[]}
 */
export function tileSources(meta, metaUrl) {
  const credits = meta.credits ?? {};
  return (meta.tiles ?? []).map((t) => Object.freeze({
    id: t.id, layer: t.layer, body: t.body, url: new URL(t.path, metaUrl).href, bytes: t.bytes, sha256: t.sha256, count: t.count,
    simulated: t.simulated, license: t.license, creditIds: Object.freeze([...t.credit_ids]),
    credits: Object.freeze(t.credit_ids.map((id) => credits[id]?.short).filter((s) => typeof s === 'string' && s !== ''))
  }));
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
  // Files are cached as immutable under their URL: each lives in the folder
  // of the build that first wrote it, and a later build that leaves it
  // unchanged names the same path. base is "" (paths "<stamp>/<name>"), or
  // "<build>/" in a meta.json written before stamps.
  if (json.base !== '' && json.base !== `${json.build}/`) {
    fail(`base must be "" or "<build>/", got ${JSON.stringify(json.base)}`);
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
  // The bodies' surface tiles (FORMATS.md section 6): absent in a build that publishes none.
  if (json.tiles !== undefined) {
    if (!Array.isArray(json.tiles)) fail('tiles must be a list');
    const bodies = new Set();
    for (const t of json.tiles) checkTiles(t, bodies);
  }
  for (const f of json.files) {
    if (f.tier === null && json.files.some((/** @type {any} */ g) => g !== f && g.layer === f.layer)) fail(`files entry ${JSON.stringify(f.id)}: an untiered file must be its layer's only file`);
  }
  /** @param {unknown} o @returns {unknown} */
  const freeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(freeze); } return o; };
  return /** @type {Meta} */ (freeze(json));
}

// ---- the plan ----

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

/** The Milky Way model's layers whose tiers 1 and up come in sky regions (HEALPix order 1, 48 a tier). */
export const MILKY_WAY_REGION_LAYERS = Object.freeze(['milkyway_stars', 'milkyway_sim']);

/**
 * A planned Milky Way region job: it waits until the eye is at the Galaxy's
 * scale (the map's gate, mode.js). @param {FileJob} job
 */
export const isMilkyWayRegionJob = (job) => MILKY_WAY_REGION_LAYERS.includes(job.layer) && job.step > 0;

/**
 * The Milky Way model's region tiers a device takes, before region streaming
 * by where the eye is: at the Galaxy's scale, from Earth, every region is in
 * view, so a tier is taken whole (all its regions) or not at all. Tiers go in
 * order, the real stars' before the simulated ones' of the same tier, while
 * the layers' points (tier 0 included) stay within `galaxyPoints`; a layer
 * stops at its first tier that does not fit. Each tier is one step of its
 * layer's chain, so it is drawn when all its regions are in, never a region
 * at a time. Their stage is always 'refine': small as each file is, none
 * comes with the map's first view.
 * @param {Meta} meta @param {string} metaUrl @param {MetaFile[]} regional
 * @param {FileJob[]} planned  the jobs planned so far (the layers' tier 0)
 * @param {number} galaxyPoints
 * @returns {FileJob[]}
 */
function milkyWayRegionJobs(meta, metaUrl, regional, planned, galaxyPoints) {
  let points = planned.filter((j) => MILKY_WAY_REGION_LAYERS.includes(j.layer)).reduce((n, j) => n + (j.count ?? 0), 0);
  /** @type {Map<string, number>} layer -> highest tier taken */
  const reached = new Map(planned.filter((j) => MILKY_WAY_REGION_LAYERS.includes(j.layer) && j.tier === 0).map((j) => [j.layer, 0]));
  const tiers = [...new Set(regional.map(tierOf))].sort((a, b) => a - b);
  /** @type {FileJob[]} */
  const jobs = [];
  for (const tier of tiers) {
    for (const layer of MILKY_WAY_REGION_LAYERS) {
      if (reached.get(layer) !== tier - 1) continue;
      const files = regional.filter((f) => f.layer === layer && tierOf(f) === tier);
      const count = files.reduce((n, f) => n + (f.count ?? 0), 0);
      if (!files.length || points + count > galaxyPoints) { reached.delete(layer); continue; }
      points += count;
      reached.set(layer, tier);
      for (const f of files) {
        jobs.push({
          id: f.id, url: new URL(meta.base + f.path, metaUrl).href, format: f.format, layer, tier: f.tier,
          fraction: null, bytes: f.bytes, sha256: f.sha256, decodedSha256: f.decoded_sha256 ?? null,
          count: f.count ?? null, simulated: f.simulated, unit: f.unit ?? null, origin: f.origin ?? null,
          creditIds: f.credit_ids || [], stage: 'refine', chain: layer, step: tier
        });
      }
    }
  }
  return jobs;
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
  /** @type {MetaFile[]} */
  const regional = [];
  for (const f of meta.files) {
    if (realOnly && f.simulated) continue;
    // Region files (tier 1 and up of the galaxy models): the Milky Way's are
    // planned below, all regions of a tier together; Andromeda's wait for
    // streaming by where the eye is. Tier 0 is all-sky.
    if (f.region != null) {
      if (MILKY_WAY_REGION_LAYERS.includes(f.layer)) regional.push(f);
      continue;
    }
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
  jobs.push(...milkyWayRegionJobs(meta, metaUrl, regional, jobs, budget.galaxyPoints));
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
 * Run a plan through a loader.
 *
 * Events (on(type, fn) returns an unsubscribe function):
 *   'progress'  { loadedBytes, totalBytes }            as bytes arrive, for the indicator
 *   'file'      { job, data }                          a file is ready to draw. Delivered only when every job of its
 *                                                      step has loaded and the step before it was delivered, so the
 *                                                      real web and the fill always advance to a new fraction together
 *   'layer'     { layer, state, fraction, simulated }  a layer's LayerLoadState changed
 *   'done'      { failed: FileJob[] }                  nothing is left to load
 *   'idle'      { waiting: FileJob[] }                 nothing is loading; the jobs left wait for their gate
 * A failed file ends its chain at the step before it: a lost higher tier
 * keeps the lower fraction, and every other layer continues.
 *
 * Loading in stages (decision 36): a job the `gate` refuses is not started
 * yet. It waits, in its place, while later jobs that the gate lets through
 * go ahead, until poke() finds the gate open. The map gates the web's
 * refinements on what the view needs (mode.js); everything else is let through.
 *
 * @param {{jobs:FileJob[], loader:Loader, concurrency?:number, gate?:(job: FileJob) => boolean}} options
 *        `concurrency` matches the decode pool (two workers by design).
 * @returns {LoadSession}
 */
export function createLoadSession({ jobs, loader, concurrency = 2, gate = () => true }) {
  /** @type {{ [K in keyof LoadEvents]: Set<(detail: LoadEvents[K]) => void> }} */
  const listeners = { progress: new Set(), file: new Set(), layer: new Set(), done: new Set(), idle: new Set() };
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
  /** @type {FileJob[]} */
  const queue = [...jobs];         // not yet started, in plan order
  let running = 0, started = false, finished = false, idleSaid = false;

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
        const mine = group.filter((j) => j.layer === layer);
        if (mine.some((j) => j.fraction)) {
          setLayer(layer, { state: 'ready', fraction: Math.max(...mine.map((j) => (j.fraction ? j.fraction[1] : 1))) });
          continue;
        }
        // A layer by priority (stars, the galaxy models): the share of its planned points delivered,
        // so a layer whose further tiers still wait does not read as whole.
        const all = jobs.filter((j) => j.layer === layer && j.chain === chainId);
        const total = all.reduce((n, j) => n + (j.count ?? 0), 0);
        const done = all.filter((j) => j.step < chain.delivered).reduce((n, j) => n + (j.count ?? 0), 0);
        setLayer(layer, { state: 'ready', fraction: total > 0 ? done / total : 1 });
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
    if (!started || abort.signal.aborted) return;
    for (let i = 0; running < concurrency && i < queue.length;) {
      const job = queue[i];
      if (job.step >= chainOf(job.chain).brokenAt) { queue.splice(i, 1); continue; }   // its chain ended below it
      // A job waits for its gate, and for the step before it in its chain to be under way.
      const earlier = queue.some((j, k) => k < i && j.chain === job.chain && j.step < job.step);
      if (earlier || !gate(job)) { i++; continue; }
      queue.splice(i, 1);
      running++;
      idleSaid = false;
      run(job).finally(() => { running--; pump(); });
    }
    if (running || finished || abort.signal.aborted) return;
    if (!queue.length) {
      finished = true;
      emit('done', { failed: [...failed] });
    } else if (!idleSaid) {
      idleSaid = true;
      emit('idle', { waiting: [...queue] });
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
    poke() { pump(); },
    /** Stop: in-flight loads are aborted and no further event is emitted. */
    cancel() { abort.abort(); },
    /** A snapshot for the legend and the debug hook. */
    state: () => ({
      loadedBytes: [...loaded.values()].reduce((a, b) => a + b, 0), totalBytes,
      layers: Object.fromEntries([...layers].map(([id, st]) => [id, { ...st }])),
      waiting: queue.length
    })
  };
}
