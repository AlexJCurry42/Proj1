// Project Planetarium — the record of a tapped catalogue source (the Gaia DR3
// progressive catalogue, under VizieR's or the Gaia archive's column names).
// Pure and DOM-free, so the unit suite can feed it fixtures; js/skytap.js
// shows it when SIMBAD has no match or cannot be checked. (Moved out of
// js/skytap.js; the parallax rule is now js/parallax.js's.)

import { parallaxDistance, measurement } from './parallax.js';

/**
 * The tapped source's own record, for a hit on a catalogue that carries a
 * precise position; null for anything else. The tap handler completes its
 * `source` line (no SIMBAD match, or SIMBAD not checked).
 * @param {import('./types/sky-engine.js').SkySource | null} object
 * @returns {import('./detailpanel.js').DetailObject | null}
 */
export function tappedSourceRecord(object) {
  const d = object?.data || {};
  /** The first of `keys` that has a value (null and '' are no value). @param {string[]} keys */
  const pick = (...keys) => keys.map((k) => d[k]).find((v) => measurement(v) != null || (typeof v === 'string' && v.trim() !== ''));
  /** The first of `keys` that has a number; never 0 for a missing value. @param {string[]} keys */
  const num = (...keys) => keys.map((k) => measurement(d[k])).find((v) => v != null) ?? null;
  const id = pick('Source', 'source_id', 'SOURCE_ID', 'DR3Name');
  const ra = num('RA_ICRS', 'ra', 'RAJ2000') ?? measurement(object?.ra);
  const dec = num('DE_ICRS', 'dec', 'DEJ2000') ?? measurement(object?.dec);
  if (id == null || ra == null || dec == null) return null;
  const catName = String(object?.catalog?.name || 'Gaia DR3');
  const name = /^Gaia/i.test(String(id)) ? String(id) : `${/^Gaia DR\d$/.test(catName) ? catName : 'Gaia DR3'} ${id}`;
  const g = num('Gmag', 'phot_g_mean_mag');
  /** @type {[string, unknown][]} */
  const rows = [];
  const bp = num('BPmag', 'phot_bp_mean_mag'), rp = num('RPmag', 'phot_rp_mean_mag');
  if (bp != null && rp != null) rows.push(['BP − RP colour', (bp - rp).toFixed(2)]);
  return {
    name,
    typeLabel: 'Star (Gaia catalogue source)',
    ra, dec,
    mag: g != null ? `${g.toFixed(2)} (Gaia G)` : null,
    // A distance only where the parallax supports one; otherwise why not.
    distanceText: parallaxDistance(num('Plx', 'parallax'), num('e_Plx', 'parallax_error')).text,
    extraRows: rows,
    source: `${catName} catalogue (ESA/Gaia/DPAC, via CDS)`
  };
}
