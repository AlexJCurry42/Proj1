// Project Planetarium — SIMBAD for the detail panel: the object-type
// dictionary and the cone search around a tapped position, through the
// mirror failover. (Split out of js/ui.js unchanged.)

import { fetchJSON, fetchFromMirrors, isAbort } from './net.js';
import { tapQueryUrl, parseTapJson, serviceCredit } from './services.js';
import { showToast } from './toast.js';
import { parallaxDistance, measurement } from './parallax.js';

/** @type {Record<string, string> | null} */
let objectTypesDict = null;
/**
 * What the detail panel shows for a SIMBAD object.
 * `distance` is what the parallax supports (js/parallax.js): a distance, or
 * why there is none. The parallax and its error are kept as given (null
 * when SIMBAD has none, never 0).
 * @typedef {{name: string, otype: string, ra: number, dec: number,
 *   parallaxMas: number | null, parallaxErrorMas: number | null,
 *   distance: import('./parallax.js').ParallaxDistance,
 *   spType: string | null, mag: number | null, source: string}} SimbadObject
 */
/** @type {Map<string, SimbadObject>} */
const simbadCache = new Map(); // "ra,dec,radius" (rounded) -> result

// ------------------------------------------------------- Object type dict ---

/** @returns {Promise<Record<string, string>>} */
async function loadObjectTypesDict() {
  if (objectTypesDict) return objectTypesDict;
  try {
    objectTypesDict = await fetchJSON('data/object_types.json');
  } catch (err) {
    objectTypesDict = {};
    showToast('Could not load object-type dictionary; raw codes will be shown.', 'error');
  }
  return /** @type {Record<string, string>} */ (objectTypesDict);   // set on both paths above
}

/** @param {string | null | undefined} code @returns {Promise<string>} */
export async function humanObjectType(code) {
  if (!code) return 'Unknown type';
  const dict = await loadObjectTypesDict();
  return Object.prototype.hasOwnProperty.call(dict, code) ? dict[code] : code;
}

// -------------------------------------------------------------- SIMBAD TAP --

/** On-demand cone-search of SIMBAD's TAP service around a clicked sky position.
 *  The default radius (72") suits a tap on the sky itself; a tap on a
 *  catalogue source with a precise position passes a few arcseconds, so the
 *  nearest SIMBAD object is not presented as the thing tapped when it is
 *  merely nearby. No object within the radius throws with `noMatch` set.
 *  `signal` aborts the lookup's requests (it then rejects with an AbortError).
 *  @param {unknown} ra @param {unknown} dec @param {number} [radiusDeg]
 *  @param {{ signal?: AbortSignal | null }} [options] @returns {Promise<SimbadObject>} */
export async function fetchSimbadNear(ra, dec, radiusDeg = 0.02, { signal = null } = {}) {
  // Never let bad inputs reach the ADQL string — "CIRCLE('ICRS', undefined,…)"
  // is a guaranteed HTTP 400 from the TAP parser.
  const raNum = Number(ra), decNum = Number(dec);
  if (!Number.isFinite(raNum) || !Number.isFinite(decNum)) {
    throw new Error('this source did not report usable coordinates');
  }
  const raQ = raNum.toFixed(6), decQ = decNum.toFixed(6);
  // The radius is part of the query, so it must be part of the key — a
  // same-position lookup at a different radius is a different answer.
  const key = `${raQ},${decQ},${radiusDeg}`;
  const cached = simbadCache.get(key);
  if (cached) return cached;

  // Minimal, parser-safe ADQL: no joins, and the DISTANCE expression is
  // selected under an alias then ordered by the alias — the pattern SIMBAD's
  // own TAP examples use. (Magnitude is skipped deliberately; the compound
  // flux join this replaced was 400-ing on the strict grammar.)
  const query =
    `SELECT TOP 1 oid, main_id, otype, ra, dec, plx_value, plx_err, sp_type, ` +
    `DISTANCE(POINT('ICRS', ra, dec), POINT('ICRS', ${raQ}, ${decQ})) AS dist ` +
    `FROM basic ` +
    `WHERE CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', ${raQ}, ${decQ}, ${radiusDeg})) = 1 ` +
    `ORDER BY dist ASC`;

  // Through the mirror failover (js/services.js): the CfA mirror first while
  // the CDS host is down. A failure throws with a `kind` (js/net.js); the
  // tap handler has its own fixed wording for it (js/app.js) and never
  // shows the error's message.
  const { data: json, mirror } = await fetchFromMirrors('simbadTap', (base) => tapQueryUrl(base, query), { parse: parseTapJson, signal });
  const rows = json.data || [];
  if (!rows.length) {
    // Not a failure of the service: nothing catalogued within the radius.
    // The tap handler shows the tapped source's own record instead when it
    // has one (js/app.js).
    throw Object.assign(new Error('No SIMBAD object found at this position'), { noMatch: true });
  }

  const cols = (json.metadata || []).map(m => m.name);
  const row = rows[0];
  /** A cell of the answer: TAP-JSON values are untyped. @param {string} name @returns {any} */
  const get = (name) => row[cols.indexOf(name)];

  // A column the answer lacks (an older mirror's schema) is missing, not 0.
  /** @param {string} name */
  const cell = (name) => (cols.includes(name) ? get(name) : null);
  const parallaxMas = measurement(cell('plx_value'));
  const parallaxErrorMas = measurement(cell('plx_err'));

  /** @type {SimbadObject} */
  const result = {
    name: get('main_id'),
    otype: get('otype'),
    ra: get('ra'),
    dec: get('dec'),
    parallaxMas,
    parallaxErrorMas,
    // Inverted only where the parallax supports it (js/parallax.js).
    distance: parallaxDistance(parallaxMas, parallaxErrorMas),
    spType: get('sp_type') || null,
    mag: null,
    // The credit names the server that actually answered.
    source: `${serviceCredit('simbadTap', mirror)}, via SIMBAD TAP cone search`
  };

  // V magnitude via a SEPARATE query so a schema hiccup in the flux table
  // can never break the main lookup (a compound join here once 400-ed).
  // It joins on `oid`, an internal id of the server that answered above, so
  // it is pinned to that same mirror — another server's oid would name a
  // different object.
  try {
    const oid = Number(get('oid'));
    if (Number.isInteger(oid)) {
      const magQuery = `SELECT V FROM allfluxes WHERE oidref = ${oid}`;
      const { data: magJson } = await fetchFromMirrors('simbadTap', (base) => tapQueryUrl(base, magQuery),
        { parse: parseTapJson, pin: mirror.url, signal });
      const v = /** @type {number | null | undefined} */ (magJson.data?.[0]?.[0]);
      if (v != null) result.mag = v;
    }
  } catch (err) {
    // Magnitude is a bonus, never a blocker; but an aborted lookup is not
    // cached without it.
    if (isAbort(err)) throw err;
  }

  simbadCache.set(key, result);
  return result;
}
