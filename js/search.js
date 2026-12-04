// Project Planetarium — search: coordinate parsing, the app's own names
// (js/suggest.js), and Sesame name resolution through its mirrors
// (js/services.js). resolveQuery is the search.run command's port
// (js/commands.js): it finds a place and never moves the view itself.

import { fetchFromMirrors, isAbort } from './net.js';
import { findLocalMatch, suggestionCoords } from './suggest.js';
import { humanObjectType } from './simbad.js';
import { serviceCredit } from './services.js';

/** Parse a Sesame XML answer, or throw: a mirror's maintenance page (HTML,
 *  or XML of another shape) is not an answer and must fail over. */
function parseSesameXml(text) {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (doc.querySelector('parsererror') ||
      !(doc.documentElement?.nodeName === 'Sesame' || doc.querySelector('Target'))) {
    throw new Error('not a Sesame response');
  }
  return doc;
}

// The plain-language search messages (exactly one per search).
export const SEARCH_UNREACHABLE_MSG = "Search can't reach the name service right now. Try a suggestion or coordinates.";
export const searchNotFoundMsg = (q) => `No results found for "${q}".`;

export const SEARCH_OFFLINE_MSG = "Search can't reach the name service — you appear to be offline. Try a suggestion or coordinates.";
export const SEARCH_REJECTED_MSG = "The name service couldn't handle that search. Try a suggestion or coordinates.";

const sesameCache = new Map(); // name (lowercased) -> resolved result
let searchHistory = []; // in-memory only, most-recent-first, max 10

/**
 * Parse "13 29 52 +47 11 43" (sexagesimal RA h m s, Dec d m s) or
 * "202.4696 47.1953" / "202.4696, 47.1953" (decimal degrees) input.
 * Returns { ra, dec } in decimal degrees, or null if it doesn't look like coordinates.
 */
export function parseCoordinates(raw) {
  const text = raw.trim();
  if (text.length > 80) return null; // no coordinate form is this long

  // Decimal degrees: "ra dec" or "ra, dec", two floats.
  const decimalMatch = text.match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (decimalMatch) {
    const ra = parseFloat(decimalMatch[1]);
    const dec = parseFloat(decimalMatch[2]);
    // 360° IS 0°: normalize to one canonical form.
    if (ra >= 0 && ra <= 360 && dec >= -90 && dec <= 90) return { ra: ra % 360, dec };
    return null;
  }

  // Sexagesimal: "HH MM SS(.s) +/-DD MM SS(.s)" with space or colon separators.
  const sexMatch = text.match(
    /^(\d{1,2})[h: ]+(\d{1,2})[m: ]+(\d{1,2}(?:\.\d+)?)s?\s+([+-]?\d{1,3})[d: °]+(\d{1,2})['m: ]+(\d{1,2}(?:\.\d+)?)"?s?$/
  );
  if (sexMatch) {
    const [, rh, rm, rs, dd, dm, ds] = sexMatch;
    const h = parseFloat(rh), m = parseFloat(rm), s = parseFloat(rs);
    const dDeg = Math.abs(parseFloat(dd)), dMin = parseFloat(dm), dSec = parseFloat(ds);
    // Reject impossible clock/angle values instead of silently overflowing
    // (25h, 61m, 75s, ±95°…); the poles are ±90° 00′ 00″ exactly.
    if (h > 23 || m > 59 || s >= 60) return null;
    if (dDeg > 90 || dMin > 59 || dSec >= 60) return null;
    const decAbs = dDeg + dMin / 60 + dSec / 3600;
    if (decAbs > 90) return null;
    const ra = ((h + m / 60 + s / 3600) * 15) % 360;
    const decSign = dd.trim().startsWith('-') ? -1 : 1;
    return { ra, dec: decSign * decAbs };
  }

  return null;
}

/** The resolver block of a Sesame answer that carries a position, or null
 *  for a valid answer that found nothing. */
const sesameHit = (doc) => [...doc.querySelectorAll('Resolver')]
  .find((r) => r.querySelector('jradeg')?.textContent && r.querySelector('jdedeg')?.textContent) || null;

/**
 * Resolve an object name via the Sesame resolver (SIMBAD/NED/VizieR).
 * A mirror answering "nothing found" is not the last word: a degraded mirror
 * can say that about a real object, so the next mirror is asked as well.
 * Two distinct failures: err.notFound (every mirror that answered found
 * nothing) and err.kind 'unreachable'/'offline' (none answered: js/net.js).
 * The result names the mirror that answered (result.mirror), for the credit.
 * This is the app's NameResolver (js/types/providers.js).
 * @param {string} name
 * @param {{ signal?: AbortSignal | null }} [options] aborts the lookup (an AbortError)
 * @returns {Promise<import('./types/providers.js').NameResolution>}
 */
export async function resolveName(name, { signal = null } = {}) {
  const key = name.trim().toLowerCase();
  if (sesameCache.has(key)) return sesameCache.get(key);

  const { data: doc, mirror, empty } = await fetchFromMirrors('sesame', (base) => base + encodeURIComponent(name.trim()),
    { parse: parseSesameXml, isEmpty: (d) => !sesameHit(d), signal });
  if (empty) throw Object.assign(new Error(`"${name}" was not found`), { notFound: true });

  const resolver = sesameHit(doc);
  const otype = resolver.querySelector('otype')?.textContent || null;
  const oname = resolver.querySelector('oname')?.textContent || name.trim();
  const aliases = Array.from(resolver.querySelectorAll('alias')).map(a => a.textContent);

  const result = {
    name: oname,
    ra: parseFloat(resolver.querySelector('jradeg').textContent),
    dec: parseFloat(resolver.querySelector('jdedeg').textContent),
    otype, aliases, mirror
  };
  sesameCache.set(key, result);
  return result;
}

export function addToHistory(entry) {
  searchHistory = searchHistory.filter(h => h.query.toLowerCase() !== entry.query.toLowerCase());
  searchHistory.unshift(entry);
  if (searchHistory.length > 10) searchHistory.length = 10;
}

export function getHistory() {
  return searchHistory;
}

/**
 * Find what a query names: coordinates first, then a name the app already
 * knows (instant, and even while the name service is down), then Sesame.
 * `onNetwork` is called when it goes to the network (the "Searching…"
 * state). Never throws and never moves the view: the search.run command
 * (js/commands.js) decides what happens with the answer, and drops it if
 * the person has moved on, and aborts `signal` so the request in flight is
 * cancelled: that rejects with an AbortError, which is not a failure and
 * gets no sentence). Failures come back as one plain sentence.
 * @param {string} rawQuery @param {{ onNetwork?: () => void, signal?: AbortSignal | null }} [hooks]
 * @returns {Promise<import('./types/navigation.js').SearchOutcome>}
 */
export async function resolveQuery(rawQuery, { onNetwork, signal = null } = {}) {
  const query = rawQuery.trim();
  const coords = parseCoordinates(query);
  if (coords) {
    return { ok: true, hit: { kind: 'coordinates', raDeg: coords.ra, decDeg: coords.dec, fovDeg: 0.6, record: null,
      label: `${coords.ra.toFixed(4)}, ${coords.dec.toFixed(4)}`, name: null } };
  }
  const local = await findLocalMatch(query);
  const at = local && suggestionCoords(local);
  if (at) {
    return { ok: true, hit: { kind: 'local', raDeg: at.ra, decDeg: at.dec, fovDeg: local.fov ?? 0.8,
      record: { name: local.name, typeLabel: local.typeLabel, ra: at.ra, dec: at.dec }, label: local.name, name: local.name } };
  }
  onNetwork?.();
  let result;
  try {
    result = await resolveName(query, { signal });
  } catch (err) {
    if (isAbort(err)) throw err;
    // Exactly ONE message, and never a raw error string.
    if (err.notFound) return { ok: false, code: 'not-found', reason: searchNotFoundMsg(query) };
    if (err.kind === 'offline') return { ok: false, code: 'offline', reason: SEARCH_OFFLINE_MSG };
    if (err.kind === 'rejected') return { ok: false, code: 'rejected', reason: SEARCH_REJECTED_MSG };
    return { ok: false, code: 'unreachable', reason: SEARCH_UNREACHABLE_MSG };
  }
  let typeLabel = 'Astronomical object';
  if (result.otype) { try { typeLabel = await humanObjectType(result.otype); } catch (err) { typeLabel = result.otype; } }
  // A resolved named object opens its detail card (with media if famous),
  // crediting the mirror that answered.
  return { ok: true, hit: { kind: 'resolved', raDeg: result.ra, decDeg: result.dec, fovDeg: 0.6, label: result.name, name: result.name,
    record: { name: result.name, aliases: result.aliases, typeLabel, ra: result.ra, dec: result.dec,
      source: `${serviceCredit('sesame', result.mirror)}, searching SIMBAD, NED and VizieR` } } };
}
