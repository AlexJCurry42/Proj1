// Project Planetarium — WHERE the catalogue services are served from.
//
// Why mirror lists: in November 2026 CDS (Strasbourg) took servers offline
// after a security incident. Imagery moved to survey mirrors (js/surveys.js);
// this file does the same for the catalogue calls. Each service lists its
// hosts best first; js/net.js fetchFromMirrors() walks the list, starting
// with whichever host answered last in this session. CDS stays in every list
// as a fallback, because CDS may recover.
//
// Verified from GitHub Actions on 2026-12-03 (tools/probe-services.mjs, with
// an Origin header, the way a browser sends it):
//  · SIMBAD TAP: the CfA mirror (simbad.harvard.edu) answers all four of the
//    app's queries with 200, CORS `*` and the same TAP-JSON shape; the CDS
//    host 404s every query.
//  · Sesame: the CfA VizieR host answers directly (200, CORS `*`, ~0.6 s);
//    the CDS URL only works through a slow redirect to CfA.
//  · VizieR TAP (Milliquas) and the Gaia DR3 HiPS catalogue: CDS only, both
//    timing out, and no browser-usable replacement exists today.
//
// `name` is what a credit line shows ("SIMBAD (CfA mirror)").
// tests/health-check.mjs imports this table, so the daily check probes
// exactly the hosts the app uses. Kept DOM-free so Node can import it.

/**
 * @typedef {{ url: string, name: string }} Mirror
 *   One host of a service: its base URL and the name a credit line shows.
 * @typedef {{ label: string, mirrors: Mirror[] }} Service
 * @typedef {'simbadTap' | 'vizierTap' | 'sesame' | 'gaiaHips'} ServiceKey
 */

/** @type {Record<ServiceKey, Service>} */
export const SERVICES = {
  simbadTap: {
    label: 'SIMBAD',
    mirrors: [
      { url: 'https://simbad.harvard.edu/simbad/sim-tap/sync', name: 'CfA mirror' },
      { url: 'https://simbad.cds.unistra.fr/simbad/sim-tap/sync', name: 'CDS Strasbourg' }
    ]
  },
  vizierTap: {
    label: 'VizieR',
    mirrors: [
      { url: 'https://tapvizier.cds.unistra.fr/TAPVizieR/tap/sync', name: 'CDS Strasbourg' }
    ]
  },
  sesame: {
    label: 'Sesame name resolver',
    // Both end in '?': the object name is appended, URL-encoded.
    mirrors: [
      { url: 'https://vizier.cfa.harvard.edu/viz-bin/nph-sesame/-oxp/SNVA?', name: 'CfA mirror' },
      { url: 'https://cds.unistra.fr/cgi-bin/nph-sesame/-oxp/SNVA?', name: 'CDS Strasbourg' }
    ]
  },
  gaiaHips: {
    label: 'Gaia DR3 star catalogue',
    // A HiPS catalogue base: the engine appends /properties and tile paths.
    mirrors: [
      { url: 'https://hipscat.cds.unistra.fr/HiPSCatService/I/355/gaiadr3', name: 'CDS Strasbourg' },
      { url: 'https://axel.u-strasbg.fr/HiPSCatService/I/355/gaiadr3', name: 'CDS Strasbourg (axel)' }
    ]
  }
};

/** The SIMBAD object page the detail panel links to (a navigation, not a
 *  fetch, so no CORS needed). The CDS page 404s; the CfA one serves. */
export const SIMBAD_PAGE_URL = 'https://simbad.harvard.edu/simbad/sim-basic';

/**
 * A synchronous TAP query URL in the TAP-JSON format the app parses.
 * @param {string} base @param {string} adql @returns {string}
 */
export const tapQueryUrl = (base, adql) =>
  `${base}?request=doQuery&lang=adql&format=json&query=${encodeURIComponent(adql)}`;

/**
 * "SIMBAD (CfA mirror)" — the credit for whichever mirror served.
 * @param {ServiceKey} key
 * @param {Mirror | null} [mirror]
 * @returns {string}
 */
export const serviceCredit = (key, mirror) =>
  `${SERVICES[key]?.label || key}${mirror?.name ? ` (${mirror.name})` : ''}`;

/**
 * @typedef {{ metadata: { name: string }[], data: unknown[][] }} TapJson
 *   The TAP-JSON shape: column descriptions and rows of values.
 */

/**
 * Parse TAP-JSON, or throw: a 200 maintenance page is not an answer.
 * @param {string} text @returns {TapJson}
 */
export function parseTapJson(text) {
  const json = JSON.parse(text);
  if (!json || !Array.isArray(json.metadata) || !Array.isArray(json.data)) {
    throw new Error('not a TAP-JSON response');
  }
  return json;
}

/**
 * Accept a HiPS CATALOGUE descriptor only (an image HiPS is not it).
 * @param {string} text @returns {string}
 */
export function parseHipsCatalogProperties(text) {
  if (!/^\s*dataproduct_type\s*=\s*catalog\b/mi.test(text)) {
    throw new Error('not a HiPS catalogue descriptor');
  }
  return text;
}
