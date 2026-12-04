// Project Planetarium — a tap on the sky: the object's own record, or a
// SIMBAD lookup around the tapped position. (Split out of js/app.js
// unchanged.)

import { showToast } from './toast.js';
import { renderDetailPanel, showDetailLoading, closeDetailPanel, currentDetailEpoch } from './detailpanel.js';
import { fetchSimbadNear, humanObjectType } from './simbad.js';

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

/** The tapped source's own record, for a hit on a catalogue that carries a
 *  precise position (the Gaia DR3 progressive catalogue, under VizieR's or
 *  the Gaia archive's column names); null for anything else. The tap handler
 *  completes its `source` line (NO_SIMBAD_MATCH or SIMBAD_NOT_CHECKED). */
/**
 * @param {import('./types/sky-engine.js').SkySource | null} object
 * @returns {import('./detailpanel.js').DetailObject | null}
 */
function tappedSourceRecord(object) {
  const d = object?.data || {};
  /** @param {string[]} keys */
  const pick = (...keys) => keys.map((k) => d[k]).find((v) => v != null && v !== '');
  /** @param {string[]} keys */
  const num = (...keys) => { const v = Number(pick(...keys)); return Number.isFinite(v) ? v : null; };
  const id = pick('Source', 'source_id', 'SOURCE_ID', 'DR3Name');
  const ra = num('RA_ICRS', 'ra', 'RAJ2000') ?? (Number.isFinite(Number(object?.ra)) ? Number(object?.ra) : null);
  const dec = num('DE_ICRS', 'dec', 'DEJ2000') ?? (Number.isFinite(Number(object?.dec)) ? Number(object?.dec) : null);
  if (id == null || ra == null || dec == null) return null;
  const catName = String(object?.catalog?.name || 'Gaia DR3');
  const name = /^Gaia/i.test(String(id)) ? String(id) : `${/^Gaia DR\d$/.test(catName) ? catName : 'Gaia DR3'} ${id}`;
  const g = num('Gmag', 'phot_g_mean_mag');
  const plx = num('Plx', 'parallax');
  const ePlx = num('e_Plx', 'parallax_error');
  // Parallax inverted only where it is measured well (better than 20 %).
  const goodPlx = plx != null && plx > 0 && (ePlx == null || plx / ePlx >= 5);
  /** @type {[string, unknown][]} */
  const rows = [];
  const bp = num('BPmag', 'phot_bp_mean_mag'), rp = num('RPmag', 'phot_rp_mean_mag');
  if (bp != null && rp != null) rows.push(['BP − RP colour', (bp - rp).toFixed(2)]);
  return {
    name,
    typeLabel: 'Star (Gaia catalogue source)',
    ra, dec,
    mag: g != null ? `${g.toFixed(2)} (Gaia G)` : null,
    distanceText: goodPlx ? `${(1000 / plx).toFixed(1)} pc (from parallax)` : null,
    extraRows: rows,
    source: `${catName} catalogue (ESA/Gaia/DPAC, via CDS)`
  };
}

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
        distanceText: rec.distancePc ? `${rec.distancePc.toFixed(1)} pc (from parallax)` : null,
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
