// Project Planetarium — a tap on the sky: the object's own record, or a
// SIMBAD lookup around the tapped position. (Split out of js/app.js
// unchanged.)

import { showToast } from './toast.js';
import { renderDetailPanel, showDetailLoading, closeDetailPanel, currentDetailEpoch } from './detailpanel.js';
import { fetchSimbadNear, humanObjectType } from './simbad.js';
import { tappedSourceRecord } from './tappedsource.js';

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

/** @param {import('./types/sky-engine.js').SkyEngine} aladin */
export function initSkyTap(aladin) {
  // ----------------------------------------------------- Object detail UX ---
  // Tap sequence token: two quick taps launch two SIMBAD lookups, and on a
  // slow connection the FIRST can resolve last — without the token it would
  // overwrite the newer panel (or reopen one the user already dismissed).
  let tapSeq = 0;
  aladin.on('objectClicked', async (object) => {
    tapSeq++; // every tap supersedes any lookup still in flight
    if (!object) { closeDetailPanel(); return; }
    const data = object.data || {};
    if (data._detail) {
      renderDetailPanel(data._detail);
      return;
    }
    // Anything without pre-built detail is a raw hit on the progressive
    // Gaia DR3 star catalogue (the "Gaia stars" layer, js/catalogs.js) —
    // resolved on demand via SIMBAD TAP. Different catalogue sources expose
    // their position under different keys, so try the common ones and
    // validate before querying.
    const token = tapSeq;
    showDetailLoading();
    // Two staleness guards: the tap token (a newer TAP), and the shared
    // panel epoch (a newer render from ANY writer — search, suggestion —
    // or a dismissal; epoch captured after our own loading render).
    const epoch = currentDetailEpoch();
    const stale = () => token !== tapSeq || epoch !== currentDetailEpoch();
    const own = tappedSourceRecord(object);
    try {
      /** @param {unknown[]} v */
      const num = (...v) => v.filter((x) => x != null && x !== '').map(Number).find(Number.isFinite);
      const ra = num(object.ra, data.ra, data.RA, data.RAJ2000, data.RA_ICRS);
      const dec = num(object.dec, data.dec, data.DE, data.DEJ2000, data.DE_ICRS);
      // A catalogue source carries a precise position: only an object
      // within a few arcseconds of it is the same thing. (The 72" default,
      // for a bare tap, would name whatever SIMBAD object lies nearest —
      // at M31's centre an unrelated X-ray source for any faint star.)
      const rec = await fetchSimbadNear(ra, dec, own ? PRECISE_TAP_RADIUS_DEG : undefined);
      const typeLabel = await humanObjectType(rec.otype);
      if (stale()) return;
      renderDetailPanel({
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
      });
    } catch (err) {
      if (stale()) return;
      // Whatever went wrong (nothing in SIMBAD at that position, SIMBAD
      // unreachable or refusing the query, the device offline), the tapped
      // source's own catalogue record is the honest answer, not an error.
      if (own) {
        renderDetailPanel({ ...own, source: `${own.source}; ${/** @type {{noMatch?: boolean} | null} */ (err)?.noMatch ? NO_SIMBAD_MATCH : SIMBAD_NOT_CHECKED}` });
        return;
      }
      console.warn('Object lookup failed:', err);
      showToast(TAP_NO_DETAILS_MSG, 'error');
      closeDetailPanel();
    }
  });
}
