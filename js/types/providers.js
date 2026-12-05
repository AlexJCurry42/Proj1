// Project Planetarium — the astronomical data providers' contracts: the
// catalogue services and their mirrors, name resolution, and the map's
// meta.json, file plan and loaders.
//
// Types only: typedefs and no code, never loaded by the browser, not in the
// service worker's shell. Implemented by:
//   services.js, net.js   the service table and mirror failover (CatalogueFetch)
//   search.js             name resolution (NameResolver)
//   universe/data.js      meta.json, the plan and the load session
//   universe/loader.js    the browser's Loader

// ---- catalogue services and mirrors ----

/**
 * @typedef {{ url: string, name: string }} Mirror
 *   One host of a service: its base URL and the name a credit line shows.
 * @typedef {{ label: string, mirrors: Mirror[] }} Service
 * @typedef {'simbadTap' | 'vizierTap' | 'sesame' | 'gaiaHips'} ServiceKey
 */

/**
 * @typedef {{ metadata: { name: string }[], data: unknown[][] }} TapJson
 *   The TAP-JSON shape: column descriptions and rows of values.
 */

/**
 * @typedef {'offline' | 'unreachable' | 'missing' | 'rejected' | 'unknown-service' | 'aborted'} NetErrorKind
 * @typedef {Error & { kind: NetErrorKind, status?: number }} NetError
 */

/**
 * @template [T=string]
 * @typedef {{ data: T, mirror: Mirror, host: string, empty: boolean }} MirrorAnswer
 */

/**
 * Fetch from the first mirror of a service that gives a usable answer
 * (js/net.js fetchFromMirrors). Throws a NetError when none answers.
 * @typedef {<T = string>(key: ServiceKey, buildUrl: (base: string) => string, options?: {
 *   parse?: (text: string) => T,
 *   isEmpty?: ((data: T) => boolean) | null,
 *   timeoutMs?: number,
 *   pin?: string | null,
 *   fetchImpl?: typeof fetch | null
 * }) => Promise<MirrorAnswer<T>>} CatalogueFetch
 */

// ---- name resolution ----

/**
 * What a name resolves to (Sesame, through its mirrors).
 * @typedef {Object} NameResolution
 * @property {string} name        the resolver's main identifier
 * @property {number} ra          ICRS degrees
 * @property {number} dec
 * @property {string | null} otype
 * @property {string[]} aliases
 * @property {Mirror} mirror      who answered, for the credit
 */

/**
 * Resolve an object name. Rejects with `notFound: true` when every mirror
 * that answered found nothing, or with a NetError when none answered.
 * @typedef {(name: string) => Promise<NameResolution>} NameResolver
 */

// ---- the map of the universe: meta.json, the plan, the loaders ----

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
 * @property {number} [healpix_order]  region-tiered layers (FORMATS.md 2a)
 * @property {number|null} [region]    the HEALPix NESTED pixel of a region file; null in tier 0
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
 * @property {MetaTiles[]} [tiles]  the bodies' surface tiles (FORMATS.md section 6); absent when the build has none
 */

/**
 * One entry of meta.json's `tiles` (docs/universe/FORMATS.md section 6), as readMeta() has checked it.
 * @typedef {Object} MetaTiles
 * @property {string} id           = layer
 * @property {string} layer        <body>_tiles
 * @property {string} body
 * @property {'tiles1'} format
 * @property {string} path         of the body's index, relative to meta.json (tiles/<body>/ and the index's name)
 * @property {number} bytes        of the index
 * @property {string} sha256       of the index
 * @property {number} count        tile files
 * @property {number} tile_bytes
 * @property {string} tiles_sha256
 * @property {boolean} simulated
 * @property {string} license
 * @property {string[]} credit_ids
 */

/**
 * A body the tile stream may draw from tiles (data.js tileSources): only the bodies meta.json names.
 * @typedef {Object} TileSource
 * @property {string} id
 * @property {string} layer
 * @property {string} body
 * @property {string} url          absolute URL of the body's index
 * @property {number} bytes
 * @property {string} sha256       of the index, checked before it is read
 * @property {number} count
 * @property {boolean} simulated
 * @property {string} license
 * @property {readonly string[]} creditIds
 * @property {readonly string[]} credits  the credits' short names (meta.json `credits`)
 */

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
 * @property {{ waiting: FileJob[] }} idle   nothing is loading and what is left waits for its gate
 */

/**
 * @typedef {Object} LoadSession
 * @property {<K extends keyof LoadEvents>(type: K, fn: (detail: LoadEvents[K]) => void) => () => boolean} on
 * @property {() => void} start   Begin loading. Calling it twice does nothing.
 * @property {() => void} cancel  Stop: in-flight loads are aborted and no further event is emitted.
 * @property {() => void} poke    The gate may now open for a waiting job: look again.
 * @property {() => { loadedBytes: number, totalBytes: number, layers: Record<string, LayerLoadState>, waiting: number }} state
 *           A snapshot for the legend and the debug hook.
 */

export {};
