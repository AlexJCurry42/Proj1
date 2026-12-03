// Project Planetarium — what the network says about the sky's tile hosts.
//
// The one place that decides "a real tile of this band arrived" and "the
// engine reported this URL failed". The boot cover (js/bootbar.js, through
// js/app.js), the rail's image layers (js/spectrum.js) and the boot watchdog
// (js/app.js) all read these answers; none has a rule of its own.
//
// Two kinds of evidence, kept apart because the sky depends on the
// difference:
//   ANSWER  — the host sent something back for a tile request: any status,
//             404 and 5xx included. For a partial-coverage band that is
//             enough to know the host is serving (404 is normal outside its
//             footprint).
//   SUCCESS — a tile actually arrived (2xx). An all-sky band is revealed,
//             consolidated and judged live on this alone: a host that
//             answers every tile with 404, 5xx, 403 or 429 paints BLACK, and
//             treating its answers as arrival put a black layer over a
//             working sky.
// The status comes from resource timing's `responseStatus` where the browser
// exposes it. Safari does not, for cross-origin resources, so there a tile
// entry's status is unknown; it counts as a success only for a host that a
// probe (probeHost below: one real image, fetched and checked) has VERIFIED
// serves tiles. A host whose entries ever carried a status is one whose
// browser exposes it, so for that host an entry without one (a network
// error) is a failure, not an unknown.
//
// Only requests the ENGINE made count as evidence about a layer: the probe's
// own fetches are told apart by their initiator type and never count as a
// layer's tiles (they only teach whether statuses are visible).
//
// Everything but watchTiles() and watchEngineErrors() is DOM-free, so the
// unit suite drives it with fake entries.

/** A HiPS image tile (`Norder…/Dir…/Npix…`) or a low-order mosaic
 *  (`Norder…/Allsky`). Side files (properties, Moc.fits, Metadata.xml)
 *  answer long before any imagery, so they are never evidence of a tile. */
export const TILE_PATH = /\/Norder\d+\/(Dir\d+\/Npix\d+|Allsky)\.(jpe?g|png|webp)(\?|$)/i;

/** 'allsky' or 'tile' for a tile URL, null for anything else. */
export const tileKind = (url) => {
  const m = TILE_PATH.exec(String(url || ''));
  return m ? (/^Allsky$/i.test(m[1]) ? 'allsky' : 'tile') : null;
};

// ---- tile formats ----
// The engine reads a band's `hips_tile_format` and keeps the format a layer
// already claims if the descriptor lists it. A layer created from a URL
// claims 'png' until then, so the engine's own pick is PNG whenever it is
// listed, then webp, then JPEG. The rail asks an opaque all-sky band for the
// lightest format instead (a colour PNG tile is several times the bytes of
// the same tile as JPEG); a band whose transparency matters keeps the
// engine's pick. Whoever probes a host must probe this same format.

/** The formats a `properties` file lists, lower-case. */
export function parseTileFormats(text) {
  const line = /^\s*hips_tile_format\s*=\s*(.*)$/m.exec(String(text || ''))?.[1] || '';
  return line.toLowerCase().split(/[\s,]+/).filter(Boolean);
}

/** The lowest order the host serves (`hips_order_min`), default 3. */
export function parseOrderMin(text) {
  const n = Number(/^\s*hips_order_min\s*=\s*(\d+)\s*$/m.exec(String(text || ''))?.[1]);
  return Number.isInteger(n) && n >= 0 ? n : 3;
}

/**
 * The image format the engine will request.
 * @param {string[]} formats  from parseTileFormats
 * @param {{keepTransparency?: boolean}} opts  true: the engine's own pick
 *   (PNG first; partial bands, bands with gaps, the constructor's base);
 *   false: the lightest opaque format the host offers (what js/spectrum.js
 *   sets on an all-sky band without gaps)
 * @returns {'webp'|'jpeg'|'png'|null} null when no image format is offered
 */
export function tileFormat(formats, { keepTransparency = false } = {}) {
  const has = (f) => (formats || []).includes(f);
  const order = keepTransparency ? ['png', 'webp', 'jpeg'] : ['webp', 'jpeg', 'png'];
  return order.find(has) || null;
}

/** The file extension HiPS uses for a format. */
export const formatExt = (format) => (format === 'jpeg' ? 'jpg' : format);

// ---- the probe ----
const IMAGE_MAGIC = [[0xff, 0xd8], [0x89, 0x50, 0x4e, 0x47], [0x52, 0x49, 0x46, 0x46]];   // JPEG, PNG, RIFF (webp)
const isImage = (bytes) => IMAGE_MAGIC.some((sig) => sig.every((b, i) => bytes[i] === b));

async function fetchImage(url, { signal, fetchFn }) {
  try {
    const r = await fetchFn(url, { mode: 'cors', signal });
    if (!r.ok) return false;
    return isImage(new Uint8Array(await r.arrayBuffer()));
  } catch (err) { return false; }
}

/**
 * Is this mirror serving the band? Reads its `properties` (the formats on
 * offer) and, unless the band is partial-coverage, fetches ONE real image —
 * the low-order `Allsky` mosaic, in the format the engine will be asked for
 * — and requires a 2xx response whose bytes are an image. A host without an
 * `Allsky` file is not wrong (the engine then draws from order-`min` tiles),
 * so it is asked for the first tile of its lowest order instead, which every
 * all-sky HiPS has; only then is it accepted, and the ledger is told not to
 * trust its `Allsky` answers. The request is CORS like the engine's own
 * (every mirror must allow it, or WebGL could not use its tiles), with the
 * same credentials mode, so the engine's identical request that follows can
 * come from the HTTP cache.
 *
 * A partial-coverage band is not tile-probed: where it has no data its tiles
 * do not exist, and the spot probed may be one of those.
 *
 * @returns {Promise<{ok: boolean, formats?: string[], format?: string,
 *   allsky?: boolean|null}>}  allsky: whether its Allsky was proven (null:
 *   not probed)
 */
export async function probeHost(url, { partial = false, keepTransparency = false, signal, fetchFn = globalThis.fetch } = {}) {
  let text;
  try {
    const r = await fetchFn(url + '/properties', { mode: 'cors', signal });
    if (!r.ok) return { ok: false };
    text = await r.text().catch(() => '');
  } catch (err) { return { ok: false }; }
  const formats = parseTileFormats(text);
  const format = tileFormat(formats, { keepTransparency });
  if (partial) return { ok: true, formats, format, allsky: null };
  if (!format) return { ok: false, formats };
  const ext = formatExt(format);
  if (await fetchImage(`${url}/Norder3/Allsky.${ext}`, { signal, fetchFn })) return { ok: true, formats, format, allsky: true };
  if (signal?.aborted) return { ok: false, formats };
  const order = parseOrderMin(text);
  const tile = await fetchImage(`${url}/Norder${order}/Dir0/Npix0.${ext}`, { signal, fetchFn });
  return tile ? { ok: true, formats, format, allsky: false } : { ok: false, formats };
}

// ---- the ledger ----

/** A resource-timing entry as evidence, or null if it is not a tile. */
export function readEntry(e, { hideStatus = false } = {}) {
  const kind = tileKind(e?.name);
  if (!kind) return null;
  return {
    url: e.name,
    kind,
    at: e.responseEnd || e.startTime || 1,
    status: hideStatus ? 0 : (Number(e.responseStatus) || 0),
    byEngine: e.initiatorType !== 'fetch'
  };
}

/**
 * Per-host record of tile evidence. `hosts` are the base URLs of every
 * mirror (js/surveys.js); an entry is filed under each host it lies under.
 * Times are in the performance.now() clock of resource timing.
 */
export function createTileLedger(hosts) {
  const byHost = new Map();
  const host = (u) => {
    let h = byHost.get(u);
    if (!h) {
      h = { answer: 0, okKnown: 0, unknownTile: 0, unknownAllsky: 0, statusVisible: false, verified: null };
      byHost.set(u, h);
    }
    return h;
  };
  const lastSuccess = (u) => {
    const h = byHost.get(u);
    if (!h) return 0;
    if (h.statusVisible || !h.verified) return h.okKnown;
    return Math.max(h.okKnown, h.unknownTile, h.verified.allsky ? h.unknownAllsky : 0);
  };
  return {
    /** File one readEntry() record. */
    note(rec) {
      if (!rec) return;
      for (const u of hosts) {
        if (!rec.url.startsWith(u + '/')) continue;
        const h = host(u);
        if (rec.status > 0) h.statusVisible = true;
        if (!rec.byEngine) continue;
        h.answer = Math.max(h.answer, rec.at);
        if (rec.status >= 200 && rec.status < 300) h.okKnown = Math.max(h.okKnown, rec.at);
        else if (rec.status === 0) {
          if (rec.kind === 'allsky') h.unknownAllsky = Math.max(h.unknownAllsky, rec.at);
          else h.unknownTile = Math.max(h.unknownTile, rec.at);
        }
      }
    },
    /** A probe proved this host serves tiles (`allsky`: its Allsky too). */
    verify(u, { allsky = true } = {}) { host(u).verified = { allsky: allsky !== false }; },
    /** Time of the latest tile answer of any status (0: none). */
    lastAnswer: (u) => byHost.get(u)?.answer || 0,
    /** Time of the latest tile that arrived (0: none). */
    lastSuccess,
    answeredSince: (u, t) => { const a = byHost.get(u)?.answer || 0; return a > 0 && a >= t; },
    succeededSince: (u, t) => { const s = lastSuccess(u); return s > 0 && s >= t; },
    /** Entries of unknown status have arrived and nothing has verified the
     *  host yet: only a probe can tell whether they were tiles. */
    needsVerification: (u) => { const h = byHost.get(u); return !!h && !h.statusVisible && !h.verified && (h.unknownTile > 0 || h.unknownAllsky > 0); },
    /** Whether this host's entries carry their status (not on Safari). */
    statusVisible: (u) => !!byHost.get(u)?.statusVisible
  };
}

// ---- the engine's failure report ----

/** The hosts an engine error message names. A survey that fails raises an
 *  error naming its URL ("HiPS … not found at url <url>"). */
export function failedHosts(message, hosts) {
  const t = String(message || '');
  if (!/HiPS/i.test(t)) return [];
  return hosts.filter((u) => t.includes(u));
}

/** Calls onFail(url) for every host an engine error names, for as long as
 *  the page lives. */
export function watchEngineErrors(win, hosts, onFail) {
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
 * only select that same, safe path.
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
