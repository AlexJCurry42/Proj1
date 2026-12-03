// Project Planetarium — what the network says about the sky's tile hosts.
//
// The one place that decides "a real tile of this band arrived" and "the
// engine reported this URL failed". The image layers (js/spectrum.js), the
// boot watchdog (js/app.js) and the boot cover (js/bootbar.js) all act on
// these answers; none has a rule of its own.
//
// Two kinds of evidence, kept apart because the sky depends on the
// difference:
//   ANSWER  — the host sent something back for a tile request: any status,
//             404 and 5xx included. It says the host is reachable, nothing
//             more.
//   SUCCESS — a tile actually arrived (2xx). A layer is revealed, made the
//             base and judged live on this alone: a host that answers every
//             tile with 404, 5xx, 403 or 429 paints BLACK, and treating its
//             answers as arrival put a black layer over a working sky.
// The status comes from resource timing's `responseStatus` where the browser
// exposes it. Safari does not, for cross-origin resources, so there a tile
// entry's status is unknown; it counts as a success only for a host that a
// probe (probeHost below: one real image, fetched and checked) has VERIFIED
// serves tiles. A host whose entries ever carried a status is one whose
// browser exposes it, so for that host an entry without one (a network
// error) is a failure, not an unknown.
//
// The probe's own requests are resource entries like any other (the engine
// loads its view tiles with fetch() too, so they cannot be told apart). They
// finish before the layer they vouch for is created, and callers only ask
// what happened SINCE a layer was created, so a probe is never mistaken for
// that layer's tiles.
//
// Everything but watchTiles() and watchEngineErrors() is DOM-free, so the
// unit suite drives it with fake entries, and tests/health-check.mjs shares
// the tile addressing.

/** A HiPS image tile (`Norder…/Dir…/Npix…`) or a low-order mosaic
 *  (`Norder…/Allsky`). Side files (properties, Moc.fits, Metadata.xml)
 *  answer long before any imagery, so they are never evidence of a tile. */
export const TILE_PATH = /\/Norder\d+\/(Dir\d+\/Npix\d+|Allsky)\.(jpe?g|png|webp)(\?|$)/i;

/**
 * 'allsky' or 'tile' for a tile URL, null for anything else.
 * @param {unknown} url @returns {'allsky' | 'tile' | null}
 */
export const tileKind = (url) => {
  const m = TILE_PATH.exec(String(url || ''));
  return m ? (/^Allsky$/i.test(m[1]) ? 'allsky' : 'tile') : null;
};

// ---- which tile holds a position ----
// HiPS tiles are HEALPix cells in the NESTED scheme (Górski et al. 2005;
// HEALPix's ang2pix_nest), in the survey's own frame.

const D2R = Math.PI / 180;
// Interleave the bits of v into the even bit positions.
/** @param {number} v */
const spread = (v) => { let r = 0; for (let b = 0; b < 30; b++) if (v & (1 << b)) r += 2 ** (2 * b); return r; };

/**
 * NESTED HEALPix pixel index at `order` for colatitude theta, longitude phi (radians).
 * @param {number} order @param {number} theta @param {number} phi @returns {number}
 */
export function ang2pixNest(order, theta, phi) {
  const nside = 2 ** order;
  const z = Math.cos(theta), za = Math.abs(z);
  const tt = (((phi % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (Math.PI / 2);   // in [0, 4)
  let face, ix, iy;
  if (za <= 2 / 3) {                       // equatorial region
    const t1 = nside * (0.5 + tt), t2 = nside * z * 0.75;
    const jp = Math.floor(t1 - t2), jm = Math.floor(t1 + t2);
    const ifp = Math.floor(jp / nside), ifm = Math.floor(jm / nside);
    face = ifp === ifm ? (ifp % 4) + 4 : ifp < ifm ? ifp % 4 : (ifm % 4) + 8;
    ix = ((jm % nside) + nside) % nside;
    iy = nside - (((jp % nside) + nside) % nside) - 1;
  } else {                                  // polar caps
    const ntt = Math.min(3, Math.floor(tt)), tp = tt - ntt;
    const tmp = nside * Math.sqrt(3 * (1 - za));
    const jp = Math.min(nside - 1, Math.floor(tp * tmp)), jm = Math.min(nside - 1, Math.floor((1 - tp) * tmp));
    if (z >= 0) { face = ntt; ix = nside - jm - 1; iy = nside - jp - 1; } else { face = ntt + 8; ix = jp; iy = jm; }
  }
  return face * nside * nside + spread(ix) + 2 * spread(iy);
}

/**
 * ICRS (J2000) RA/Dec in degrees → galactic { l, b } in degrees.
 * @param {number} ra @param {number} dec @returns {{ l: number, b: number }}
 */
export function equatorialToGalactic(ra, dec) {
  const R = [[-0.0548755604, -0.8734370902, -0.4838350155],
    [0.4941094279, -0.4448296300, 0.7469822445],
    [-0.8676661490, -0.1980763734, 0.4559837762]];
  const v = [Math.cos(dec * D2R) * Math.cos(ra * D2R), Math.cos(dec * D2R) * Math.sin(ra * D2R), Math.sin(dec * D2R)];
  const g = R.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
  return { l: ((Math.atan2(g[1], g[0]) / D2R) + 360) % 360, b: Math.asin(Math.max(-1, Math.min(1, g[2]))) / D2R };
}

/**
 * `Norder…/Dir…/Npix…` for a cell (no extension).
 * @param {number} order @param {number} ipix @returns {string}
 */
export const tilePath = (order, ipix) => `Norder${order}/Dir${Math.floor(ipix / 10000) * 10000}/Npix${ipix}`;

// ---- a survey's `properties` ----
// The engine reads a band's `hips_tile_format` and keeps the format a layer
// already claims if the descriptor lists it. A layer created from a URL
// claims 'png' until then, so the engine's own pick is PNG whenever it is
// listed, then webp, then JPEG. PNG matters only for its transparency, and a
// colour PNG tile is several times the bytes of the same tile as JPEG
// (Gaia's and SPHEREx's run to about 1 MB), so a band with no transparency
// to keep is asked for JPEG when its host offers it and no webp (as in
// v117; a host offering webp is left to the engine). Whoever probes a host
// must probe the format that will be requested: tileFormat() is the one
// place that choice is made, and js/spectrum.js sets its answer on the layer.

/** @param {unknown} text @param {string} key @returns {string} */
const prop = (text, key) => new RegExp(`^\\s*${key}\\s*=\\s*(.*?)\\s*$`, 'm').exec(String(text || ''))?.[1] || '';

/**
 * What the app needs from a `properties` file.
 * @param {unknown} text
 * @returns {{formats: string[], coverOrder: number, frame: string}}
 *   formats — `hips_tile_format`, lower-case; coverOrder — the order whose
 *   tiles say where the survey has data (3, the order every HiPS has,
 *   clamped to the survey's own `hips_order_min`…`hips_order`); frame —
 *   `hips_frame`, lower-case.
 */
export function parseProperties(text) {
  /** @param {string} key @param {number} fallback */
  const int = (key, fallback) => { const v = prop(text, key), n = Number(v); return v !== '' && Number.isInteger(n) && n >= 0 ? n : fallback; };
  return {
    formats: prop(text, 'hips_tile_format').toLowerCase().split(/[\s,]+/).filter(Boolean),
    coverOrder: Math.max(int('hips_order_min', 0), Math.min(3, int('hips_order', 3))),
    frame: (prop(text, 'hips_frame') || 'equatorial').toLowerCase()
  };
}

/**
 * The image format to request.
 * @param {string[]} formats  from parseProperties
 * @param {{keepTransparency?: boolean}} opts  true: the engine's own pick,
 *   PNG first (partial bands, bands with gaps, the constructor's base);
 *   false: JPEG when offered without webp (an opaque all-sky band), else
 *   the engine's pick
 * @returns {'jpeg'|'png'|'webp'|null} null when no image format is offered
 */
export function tileFormat(formats, { keepTransparency = false } = {}) {
  /** @param {string} f */
  const has = (f) => (formats || []).includes(f);
  if (!keepTransparency && has('jpeg') && !has('webp')) return 'jpeg';
  return /** @type {const} */ (['png', 'webp', 'jpeg']).find(has) || null;
}

/**
 * The file extension HiPS uses for a format.
 * @param {string} format @returns {string}
 */
export const formatExt = (format) => (format === 'jpeg' ? 'jpg' : format);

/**
 * The cell holding an ICRS position at a survey's coverage order.
 * @param {{coverOrder: number, frame: string}} cover  from parseProperties
 * @param {{ra: number, dec: number}} at  degrees
 * @returns {number|null} null for a frame this app cannot address
 */
export function coverageCell(cover, at) {
  let lon = at.ra, lat = at.dec;
  if (cover.frame.startsWith('gal')) ({ l: lon, b: lat } = equatorialToGalactic(at.ra, at.dec));
  else if (!cover.frame.startsWith('equ')) return null;
  return ang2pixNest(cover.coverOrder, (90 - lat) * D2R, lon * D2R);
}

// ---- the probe ----
const IMAGE_MAGIC = [[0xff, 0xd8], [0x89, 0x50, 0x4e, 0x47], [0x52, 0x49, 0x46, 0x46]];   // JPEG, PNG, RIFF (webp)
/** @param {Uint8Array} bytes */
const isImage = (bytes) => IMAGE_MAGIC.some((sig) => sig.every((b, i) => bytes[i] === b));

// 'image': a 2xx whose bytes are an image. 'missing': the host answered that
// the tile does not exist (404, or the 403 an object store gives for a
// missing key). 'failed': anything else, an error page served as 200 included.
/**
 * @param {string} url
 * @param {{ signal?: AbortSignal, fetchFn: typeof fetch }} opts
 * @returns {Promise<'image' | 'missing' | 'failed'>}
 */
async function fetchImage(url, { signal, fetchFn }) {
  try {
    const r = await fetchFn(url, { mode: 'cors', signal });
    if (r.ok) return isImage(new Uint8Array(await r.arrayBuffer())) ? 'image' : 'failed';
    return r.status === 404 || r.status === 403 ? 'missing' : 'failed';
  } catch (err) { return 'failed'; }
}

/**
 * Is this mirror serving the band? Reads its `properties` and fetches ONE
 * real image, in the format the engine will be asked for, requiring a 2xx
 * response whose bytes are an image:
 *
 *  · an all-sky band — the low-order `Allsky` mosaic. A host without one is
 *    not wrong (the engine then draws from tiles alone), so it is asked
 *    for the first tile of its coverage order instead, which every all-sky
 *    HiPS has; it is then accepted with `allsky: false`, and the ledger is
 *    told not to trust its `Allsky` answers.
 *  · a partial-coverage band (`at` given) — the tile holding that position,
 *    at the survey's coverage order. An image means the band has imagery
 *    there. A tile the host says does not exist means it has none THERE
 *    (`covered: false`): the mirror is fine, and the answer is about the
 *    position. (Its `Allsky` proves nothing about a position: real partial
 *    surveys have one, black where they have no data.)
 *
 * The requests are CORS like the engine's own (every mirror must allow it,
 * or WebGL could not use its tiles), with the same credentials mode, so the
 * engine's identical request that follows can come from the HTTP cache.
 *
 * @param {string} url  the mirror's base URL
 * @param {{at?: {ra: number, dec: number}|null, keepTransparency?: boolean,
 *   signal?: AbortSignal, fetchFn?: typeof fetch}} opts
 * @returns {Promise<{ok: boolean, format?: string, allsky?: boolean,
 *   covered?: boolean, cover?: {coverOrder: number, frame: string, cell: number}}>}
 *   ok — the mirror answered as a serving host; format — what to request;
 *   allsky — whether its Allsky was proven; covered — false when a partial
 *   band has no imagery at `at`; cover — what was asked, so the caller can
 *   tell when the view has moved to another cell.
 */
export async function probeHost(url, { at = null, keepTransparency = false, signal, fetchFn = globalThis.fetch } = {}) {
  let text;
  try {
    const r = await fetchFn(url + '/properties', { mode: 'cors', signal });
    if (!r.ok) return { ok: false };
    text = await r.text().catch(() => '');
  } catch (err) { return { ok: false }; }
  const info = parseProperties(text);
  const format = tileFormat(info.formats, { keepTransparency });
  if (!format) return { ok: false };
  const ext = formatExt(format);
  /** @param {string} path */
  const ask = (path) => fetchImage(`${url}/${path}.${ext}`, { signal, fetchFn });

  const cell = at ? coverageCell(info, at) : null;
  if (cell != null) {
    const cover = { coverOrder: info.coverOrder, frame: info.frame, cell };
    const got = await ask(tilePath(info.coverOrder, cell));
    if (got === 'failed') return { ok: false };
    return { ok: true, format, allsky: false, covered: got === 'image', cover };
  }
  if (await ask('Norder3/Allsky') === 'image') return { ok: true, format, allsky: true };
  if (signal?.aborted) return { ok: false };
  return await ask(tilePath(info.coverOrder, 0)) === 'image' ? { ok: true, format, allsky: false } : { ok: false };
}

// ---- the ledger ----

/**
 * What one resource-timing entry says about a tile request.
 * @typedef {Object} TileRecord
 * @property {string} url
 * @property {'allsky' | 'tile'} kind
 * @property {number} at       performance.now() time it finished
 * @property {number} status   HTTP status; 0 when the browser does not expose it
 */

/**
 * A resource-timing entry as evidence, or null if it is not a tile.
 * @param {{ name?: string, responseEnd?: number, startTime?: number, responseStatus?: number } | null | undefined} e
 * @param {{ hideStatus?: boolean }} [opts]
 * @returns {TileRecord | null}
 */
export function readEntry(e, { hideStatus = false } = {}) {
  const kind = tileKind(e?.name);
  if (!kind || !e) return null;
  return {
    url: /** @type {string} */ (e.name),   // tileKind() matched it
    kind,
    at: e.responseEnd || e.startTime || 1,
    status: hideStatus ? 0 : (Number(e.responseStatus) || 0)
  };
}

/**
 * Per-host record of tile evidence. `hosts` are the base URLs of every
 * mirror (js/surveys.js); an entry is filed under each host it lies under.
 * Times are in the performance.now() clock of resource timing.
 * @param {string[]} hosts
 */
export function createTileLedger(hosts) {
  /**
   * @typedef {{ answer: number, okKnown: number, unknownTile: number, unknownAllsky: number,
   *   statusVisible: boolean, verified: { allsky: boolean } | null }} HostEvidence
   */
  /** @type {Map<string, HostEvidence>} */
  const byHost = new Map();
  /** @param {string} u @returns {HostEvidence} */
  const host = (u) => {
    let h = byHost.get(u);
    if (!h) {
      h = { answer: 0, okKnown: 0, unknownTile: 0, unknownAllsky: 0, statusVisible: false, verified: null };
      byHost.set(u, h);
    }
    return h;
  };
  /** @param {string} u */
  const lastSuccess = (u) => {
    const h = byHost.get(u);
    if (!h) return 0;
    if (h.statusVisible || !h.verified) return h.okKnown;
    return Math.max(h.okKnown, h.unknownTile, h.verified.allsky ? h.unknownAllsky : 0);
  };
  return {
    /** File one readEntry() record. @param {TileRecord | null} rec */
    note(rec) {
      if (!rec) return;
      for (const u of hosts) {
        if (!rec.url.startsWith(u + '/')) continue;
        const h = host(u);
        h.answer = Math.max(h.answer, rec.at);
        if (rec.status > 0) h.statusVisible = true;
        if (rec.status >= 200 && rec.status < 300) h.okKnown = Math.max(h.okKnown, rec.at);
        else if (rec.status === 0) {
          if (rec.kind === 'allsky') h.unknownAllsky = Math.max(h.unknownAllsky, rec.at);
          else h.unknownTile = Math.max(h.unknownTile, rec.at);
        }
      }
    },
    /**
     * A probe proved this host serves tiles (`allsky`: its Allsky too).
     * @param {string} u @param {{ allsky?: boolean }} [opts]
     */
    verify(u, { allsky = true } = {}) { host(u).verified = { allsky: allsky !== false }; },
    /** Time of the latest tile answer of any status (0: none). @param {string} u */
    lastAnswer: (u) => byHost.get(u)?.answer || 0,
    /** A tile request was answered, with any status, at or after `t`. @param {string} u @param {number} t */
    answeredSince: (u, t) => { const a = byHost.get(u)?.answer || 0; return a > 0 && a >= t; },
    /** A tile arrived at or after `t`. @param {string} u @param {number} t */
    succeededSince: (u, t) => { const s = lastSuccess(u); return s > 0 && s >= t; },
    /** A tile arrived from any host at all. */
    anySuccess: () => [...byHost.keys()].some((u) => lastSuccess(u) > 0),
    /** Entries of unknown status have arrived and nothing has verified the
     *  host yet: only a probe can tell whether they were tiles. @param {string} u */
    needsVerification: (u) => { const h = byHost.get(u); return !!h && !h.statusVisible && !h.verified && (h.unknownTile > 0 || h.unknownAllsky > 0); }
  };
}

// ---- the engine's failure report ----

/** The hosts an engine error message names. A survey that fails raises an
 *  error naming its URL ("HiPS … not found at url <url>").
 *  @param {unknown} message @param {string[]} hosts @returns {string[]} */
export function failedHosts(message, hosts) {
  const t = String(message || '');
  if (!/HiPS/i.test(t)) return [];
  return hosts.filter((u) => t.includes(u));
}

/** Calls onFail(url) for every host an engine error names, for as long as
 *  the page lives.
 *  @param {Window} win @param {string[]} hosts @param {(url: string) => void} onFail */
export function watchEngineErrors(win, hosts, onFail) {
  /** @param {unknown} m */
  const note = (m) => { for (const u of failedHosts(m, hosts)) onFail(u); };
  win.addEventListener('error', (e) => note(e?.message || e?.error?.message));
  win.addEventListener('unhandledrejection', (e) => note(e?.reason?.message || e?.reason));
}

// ---- resource timing ----

/**
 * Feeds every tile entry, past and future, to onRecord(readEntry(...)).
 * Returns false where resource timing is not available (then nothing can be
 * seen, and callers fall back to the engine's acceptance alone).
 *
 * TEST-ONLY: window.__dsaTestHideTileStatus = true makes every entry's
 * status unknown, which is how Safari reports cross-origin tiles; the browser
 * suite sets it to prove that path on Chromium. Set by anything else it can
 * only select that same, stricter path.
 * @param {Window & typeof globalThis & { __dsaTestHideTileStatus?: boolean }} win
 * @param {(rec: TileRecord) => void} onRecord
 * @returns {boolean}
 */
export function watchTiles(win, onRecord) {
  const hideStatus = win.__dsaTestHideTileStatus === true;
  try {
    new win.PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const rec = readEntry(e, { hideStatus });
        if (rec) onRecord(rec);
      }
    }).observe({ type: 'resource', buffered: true });
    return true;
  } catch (err) { return false; }
}
