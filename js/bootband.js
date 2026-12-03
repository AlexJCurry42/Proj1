// Project Planetarium — which band the sky opens on. A pure function of the
// stored preferences and the link being opened: no DOM, no storage, no
// engine, so tests/unit.mjs can walk every historical install state through
// it. js/app.js reads the prefs, calls this, writes back `writes`, and drops
// the URL hash when `dropHash` says so.
//
// The saved band is stored as its survey ID (pref `band`), the app's stable
// key (js/surveys.js), written whenever the rail settles. Adding, removing
// or reordering bands on the rail therefore NEVER needs a migration again: a
// saved ID still names the same band wherever it now sits, and an ID that is
// no longer on the rail simply opens on the default band.
//
// Older installs saved a rail POSITION instead (pref `spectrum`, a number,
// 100 per stop), which three rail changes each had to convert. It is read
// exactly once, against the rail as it was in that install's era — told
// apart by the flags those conversions left behind — turned into an ID, and
// never consulted again:
//   no `rail7`          the original 8-stop rail (with DESI LS)
//   `rail7`, no `rail8` the 7-stop rail (DESI LS removed)
//   `rail8`             the 8-stop rail (Gaia added)
//
// Priority: a shared link > the saved band > the legacy saved survey id >
// 2MASS. Two older one-time behaviours stay:
//   unstick104    A broken survey-switch build could leave BOTH the saved band
//                 and the permalink hash pinned to a band that was black at
//                 the viewed spot, so every reload booted to a black sphere.
//                 Once, for an install that HAS a saved band, reset it to
//                 2MASS and drop the hash. Never on a fresh profile: there is
//                 nothing pinned, and a first visit is usually a shared link,
//                 which must survive.
//   default2mass  2MASS became the default band; applied once, then the
//                 user's own choice persists.
//
// And what the sky OPENS on, never what the user can pick:
//   · a band no longer on the rail (Fermi, NVSS, anything unknown) — saved
//     or linked — opens on 2MASS. A link's position and zoom still apply.
//   · never open on a partial-coverage band (SDSS, Pan-STARRS, DESI LS) from
//     a saved preference. Without a link the view opens on the galactic
//     centre, which SDSS and DESI LS do not cover at all and Pan-STARRS only
//     partly — and where a band has no data the engine paints BLACK (tiles
//     that do not exist are not transparent). A shared link naming one is
//     honoured: the sender was looking at its data, at that spot.
//   · the BASE layer is always an all-sky band. A linked partial band rides
//     as an overlay above a 2MASS base, so the boot watchdog judges and, if
//     need be, rescues a base that can paint anywhere.

import { SURVEYS, isAllSky, DEFAULT_SURVEY_ID } from './surveys.js';

export const STOP = 100;

// The rails of the position-saving era, top to bottom, as survey IDs.
const FERMI = 'P/Fermi/color', SDSS = 'P/SDSS9/color', PS1 = 'P/PanSTARRS/DR1/color-z-zg-g';
const DESI = 'P/DESI-Legacy-Surveys/DR10/color', DSS2 = 'P/DSS2/color', GAIA = 'P/Gaia/color';
const TWOMASS = 'P/2MASS/color', WISE = 'P/allWISE/color', NVSS = 'P/NVSS';
export const LEGACY_RAILS = {
  original: [FERMI, SDSS, PS1, DESI, DSS2, TWOMASS, WISE, NVSS],   // no rail7
  rail7: [FERMI, SDSS, PS1, DSS2, TWOMASS, WISE, NVSS],            // rail7
  rail8: [FERMI, SDSS, PS1, DSS2, GAIA, TWOMASS, WISE, NVSS]       // rail8
};

/** @param {unknown} id @returns {import('./surveys.js').Survey | null} */
const onRail = (id) => SURVEYS.find((s) => s.id === id) || null;

/**
 * The band a legacy saved position meant, in that install's era.
 * @param {unknown} position
 * @param {{ rail7?: unknown, rail8?: unknown }} [era]
 * @returns {string | null}
 */
export function legacyPositionToId(position, { rail7 = false, rail8 = false } = {}) {
  if (typeof position !== 'number' || !Number.isFinite(position)) return null;
  const rail = rail8 === true ? LEGACY_RAILS.rail8 : rail7 === true ? LEGACY_RAILS.rail7 : LEGACY_RAILS.original;
  return rail[Math.max(0, Math.min(rail.length - 1, Math.round(position / STOP)))];
}

/**
 * @typedef {Object} BootPrefs  stored values (undefined/null when absent)
 * @property {unknown} [band]          survey id
 * @property {unknown} [spectrum]      legacy position
 * @property {unknown} [survey]        legacy id
 * @property {unknown} [unstick104]
 * @property {unknown} [rail7]
 * @property {unknown} [rail8]
 * @property {unknown} [default2mass]  (booleans)
 */

/**
 * @param {BootPrefs} prefs
 * @param {string|null} linkedSurveyId  the `survey` of the link being opened
 * @returns {{ railId: string, spectrum: number, baseId: string,
 *             writes: Record<string, unknown>, dropHash: boolean }}
 *   railId — the band the rail opens on; spectrum — its rail value;
 *   baseId — the survey for the engine's base layer (always all-sky);
 *   writes — prefs to store; dropHash — discard the link before using it.
 */
export function bootBand(prefs = {}, linkedSurveyId = null) {
  /** @type {Record<string, unknown>} */
  const writes = {};
  let linked = linkedSurveyId || null;
  let dropHash = false;

  // The saved band, as an ID: the `band` pref, or — once — the legacy
  // position read against its own era's rail.
  let saved = typeof prefs.band === 'string' && prefs.band ? prefs.band : null;
  if (!saved) {
    saved = legacyPositionToId(prefs.spectrum, prefs);
    if (saved) writes.band = saved;
  }

  // unstick104: only an install that has a saved band can be stuck on one.
  if (prefs.unstick104 !== true) {
    writes.unstick104 = true;
    if (saved || prefs.survey != null) {
      saved = DEFAULT_SURVEY_ID;
      writes.band = saved;
      dropHash = !!linked;
      linked = null;
    }
  }

  const migrated2mass = prefs.default2mass === true;
  if (!migrated2mass) writes.default2mass = true;

  let railId;
  if (linked) {
    // A linked band that is no longer on the rail falls back to the default
    // band; the rest of the link (position, zoom) still applies.
    railId = onRail(linked) ? linked : DEFAULT_SURVEY_ID;
  } else if (!migrated2mass) {
    railId = DEFAULT_SURVEY_ID;
  } else {
    railId = [saved, prefs.survey].map(onRail).find(Boolean)?.id || DEFAULT_SURVEY_ID;
    // Never open on a partial band without a link that put the view on it.
    if (!isAllSky(onRail(railId))) railId = DEFAULT_SURVEY_ID;
  }

  // railId is on the rail by construction: every branch above either checked
  // it with onRail() or chose DEFAULT_SURVEY_ID, which tests/unit.mjs keeps on it.
  const rail = /** @type {import('./surveys.js').Survey} */ (onRail(railId));
  const baseId = isAllSky(rail) ? rail.id : DEFAULT_SURVEY_ID;
  return { railId, spectrum: SURVEYS.indexOf(rail) * STOP, baseId, writes, dropHash };
}
