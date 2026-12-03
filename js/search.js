// Project Planetarium — search box: Sesame name resolution (through its
// mirrors, js/services.js) + coordinate parsing.

import { showToast } from './ui.js';
import { fetchFromMirrors } from './net.js';
import { motionOK } from './motion.js';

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

const sesameCache = new Map(); // name (lowercased) -> resolved result
let searchHistory = []; // in-memory only, most-recent-first, max 10
let searchSeq = 0; // monotonic: identifies the newest runSearch call

/** Invalidate any in-flight name resolution: a newer intent (e.g. picking
 *  a suggestion) must stop a slow Sesame answer from flying the view away
 *  from it and polluting the history. */
export function supersedeSearch() { searchSeq++; }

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

/**
 * Resolve an object name via the Sesame resolver (SIMBAD/NED/VizieR).
 * Two distinct failures: err.notFound (the service answered: no such
 * object) and err.unreachable (no mirror answered).
 */
export async function resolveName(name) {
  const key = name.trim().toLowerCase();
  if (sesameCache.has(key)) return sesameCache.get(key);

  const { data: doc } = await fetchFromMirrors('sesame', (base) => base + encodeURIComponent(name.trim()),
    { parse: parseSesameXml });

  const notFound = () => Object.assign(new Error(`"${name}" was not found`), { notFound: true });
  const resolver = doc.querySelector('Resolver');
  if (!resolver) throw notFound();

  const jradeg = resolver.querySelector('jradeg')?.textContent;
  const jdedeg = resolver.querySelector('jdedeg')?.textContent;
  if (!jradeg || !jdedeg) throw notFound();

  const otype = resolver.querySelector('otype')?.textContent || null;
  const oname = resolver.querySelector('oname')?.textContent || name.trim();
  const aliases = Array.from(resolver.querySelectorAll('alias')).map(a => a.textContent);

  const result = { name: oname, ra: parseFloat(jradeg), dec: parseFloat(jdedeg), otype, aliases };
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

/** Fly the Aladin view to a target, respecting the animations switch. */
let fovTimer = null; // a newer flight must cancel the older one's pending
                     // FoV landing, or the stale timer snaps the view back
export function flyTo(aladin, ra, dec, fovDeg = 0.6) {
  clearTimeout(fovTimer);
  if (!motionOK() || typeof aladin.animateToRaDec !== 'function') {
    aladin.gotoRaDec(ra, dec);
    aladin.setFoV(fovDeg);
  } else {
    aladin.animateToRaDec(ra, dec, 1.2);
    fovTimer = setTimeout(() => aladin.setFoV(fovDeg), 1200);
  }
}

/** Run a full search: try coordinates first, then fall back to name resolution. */
export async function runSearch(aladin, rawQuery) {
  const query = rawQuery.trim();
  if (!query) return;
  // A newer search supersedes any resolution still in flight — a slow
  // Sesame answer must not fly the view away from the search that beat it.
  const token = ++searchSeq;

  const coords = parseCoordinates(query);
  if (coords) {
    flyTo(aladin, coords.ra, coords.dec);
    addToHistory({ query, ra: coords.ra, dec: coords.dec, label: `${coords.ra.toFixed(4)}, ${coords.dec.toFixed(4)}` });
    return { ra: coords.ra, dec: coords.dec };
  }

  try {
    const result = await resolveName(query);
    if (token !== searchSeq) return null;
    flyTo(aladin, result.ra, result.dec);
    addToHistory({ query, ra: result.ra, dec: result.dec, label: result.name });
    return result;
  } catch (err) {
    if (token !== searchSeq) return null;
    // Exactly ONE message, and never a raw error string. (The engine's
    // aladin.gotoObject used to run as a fallback here: it calls the same
    // Sesame service, so it could only fail again — with a second toast.)
    if (err.notFound) showToast(searchNotFoundMsg(query), 'error');
    else if (err.offline) showToast("Search can't reach the name service — you appear to be offline. Try a suggestion or coordinates.", 'error');
    else showToast(SEARCH_UNREACHABLE_MSG, 'error', 8000);
    return null;
  }
}
