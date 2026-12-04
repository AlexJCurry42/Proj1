// Project Planetarium — a tap on the sky: the object's own record, or a
// SIMBAD lookup around the tapped position. Each tap is a command
// (js/commands.js: object.select, object.lookup, object.close), so a slow
// lookup that a newer tap, search or close overtook changes nothing.

import { showToast } from './toast.js';
import { fetchSimbadNear, humanObjectType } from './simbad.js';
import { isAbort } from './net.js';
import { tappedSourceRecord } from './tappedsource.js';
import { dispatch, installPorts } from './commands.js';

// A tapped catalogue source is matched to SIMBAD within this radius (5"):
// generous for Gaia's 2016 epoch against SIMBAD's J2000 positions for all
// but the fastest-moving stars, tight enough not to rename a faint star
// after a bright neighbour.
const PRECISE_TAP_RADIUS_DEG = 5 / 3600;

// What the tap handler tells the user when the SIMBAD lookup does not give
// a match. Fixed wording: an error's own message ("HTTP 400") is for the
// console, never for the screen. A source with its own record shows that
// record, and its credit line ends with which of the two it was; a tap with
// no record of its own gets the one sentence.
const NO_SIMBAD_MATCH = 'no SIMBAD object within 5″ of this position';
const SIMBAD_NOT_CHECKED = 'SIMBAD could not be checked for a match just now';
const TAP_NO_DETAILS_MSG = 'No details are available for that object right now.';

/**
 * The object.lookup command's work: SIMBAD around a position. Whatever goes
 * wrong (nothing in SIMBAD there, SIMBAD unreachable or refusing the query,
 * the device offline), a tapped source's own catalogue record is the honest
 * answer, not an error; without one, the one sentence.
 * An aborted `signal` (a newer tap, search or close) cancels the request
 * and rejects with an AbortError: no fallback, no warning.
 * @param {{ raDeg: number, decDeg: number, radiusDeg?: number, fallback?: import('./detailpanel.js').DetailObject }} where
 * @param {{ signal?: AbortSignal | null }} [options]
 * @returns {Promise<import('./types/navigation.js').LookupOutcome>}
 */
async function lookupNear({ raDeg, decDeg, radiusDeg, fallback }, { signal = null } = {}) {
  try {
    const rec = await fetchSimbadNear(raDeg, decDeg, radiusDeg, { signal });
    const typeLabel = await humanObjectType(rec.otype);
    return { ok: true, record: {
      name: rec.name,
      typeLabel,
      ra: rec.ra,
      dec: rec.dec,
      mag: rec.mag,
      spType: rec.spType,
      // What the parallax supports: a distance, or why there is none (js/parallax.js).
      distanceText: rec.distance.text,
      // The lookup names the mirror that actually answered.
      source: rec.source || 'SIMBAD (CDS Strasbourg), via SIMBAD TAP cone search'
    } };
  } catch (err) {
    if (isAbort(err)) throw err;
    if (fallback) {
      const noMatch = /** @type {{noMatch?: boolean} | null} */ (err)?.noMatch;
      return { ok: true, record: { ...fallback, source: `${fallback.source}; ${noMatch ? NO_SIMBAD_MATCH : SIMBAD_NOT_CHECKED}` } };
    }
    console.warn('Object lookup failed:', err);
    return { ok: false, reason: TAP_NO_DETAILS_MSG };
  }
}

/** @param {import('./types/sky-engine.js').SkyEngine} aladin */
export function initSkyTap(aladin) {
  installPorts({ lookupObject: lookupNear });
  aladin.on('objectClicked', async (object) => {
    // Every tap supersedes any lookup still in flight (the selection lane).
    if (!object) { void dispatch({ type: 'object.close' }); return; }
    const data = object.data || {};
    if (data._detail) {
      void dispatch({ type: 'object.select', payload: { record: data._detail } });
      return;
    }
    // Anything without pre-built detail is a raw hit on the progressive
    // Gaia DR3 star catalogue (the "Gaia stars" layer, js/catalogs.js) —
    // resolved on demand via SIMBAD TAP. Different catalogue sources expose
    // their position under different keys, so try the common ones and
    // validate before querying.
    const own = tappedSourceRecord(object);
    /** @param {unknown[]} v */
    const num = (...v) => v.filter((x) => x != null && x !== '').map(Number).find(Number.isFinite);
    const ra = num(object.ra, data.ra, data.RA, data.RAJ2000, data.RA_ICRS);
    const dec = num(object.dec, data.dec, data.DE, data.DEJ2000, data.DE_ICRS);
    if (ra === undefined || dec === undefined || Math.abs(dec) > 90) {
      // No usable position to ask SIMBAD about.
      if (own) {
        void dispatch({ type: 'object.select', payload: { record: { ...own, source: `${own.source}; ${SIMBAD_NOT_CHECKED}` } } });
        return;
      }
      showToast(TAP_NO_DETAILS_MSG, 'error');
      void dispatch({ type: 'object.close' });
      return;
    }
    // A catalogue source carries a precise position: only an object within
    // a few arcseconds of it is the same thing. (The 72" default, for a bare
    // tap, would name whatever SIMBAD object lies nearest — at M31's centre
    // an unrelated X-ray source for any faint star.)
    const r = await dispatch({ type: 'object.lookup', payload: {
      raDeg: ra, decDeg: dec,
      ...(own ? { radiusDeg: PRECISE_TAP_RADIUS_DEG, fallback: own } : {})
    } });
    if (r.status === 'failed' && r.reason) showToast(r.reason, 'error');
  });
}
