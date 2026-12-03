// Project Planetarium — which band the sky opens on. A pure function of the
// stored preferences and the link being opened: no DOM, no storage, no
// engine, so tests/unit.mjs can walk every historical install state through
// it. js/app.js reads the prefs, calls this, writes back `writes`, and drops
// the URL hash when `dropHash` says so.
//
// Priority: a shared link > the saved rail position > the legacy saved survey
// id > the 2MASS default. On top of that sit four one-time migrations, each
// keyed by a flag so it runs once per install:
//
//   unstick104  A broken survey-switch build could leave BOTH the saved band
//               and the permalink hash pinned to a band that is black at the
//               viewed spot (radio and gamma are near-empty sky, the optical
//               surveys have coverage gaps), so every reload booted to a black
//               sphere. Once, for an install that HAS a saved band, reset it
//               to 2MASS and drop the hash. Never on a fresh profile: there is
//               nothing pinned to unstick, and a first visit is usually a
//               shared link, which must survive.
//   rail7       The rail lost its DESI stop (position 3); every stop after it
//               moved up one.
//   rail8       Gaia was inserted at position 4; every stop from 2MASS on
//               moved down one.
//   rail9       DESI LS came back at position 3; every stop from DSS2 on moved
//               down one.
//   default2mass  2MASS became the default band; applied once, then the
//               user's own choice persists.
//
// Each rail migration converts a saved position into the NEXT rail's
// coordinates, so an install can arrive from any era and run the tail of the
// chain. One exception: an install that never ran rail7 saved its position on
// the original DESI rail, which differs from today's only by Gaia (inserted
// at 5), so it is mapped straight across — that keeps a saved DESI position
// on DESI LS, where the step-by-step chain would have folded it into DSS2.
//
// Refusals decide what the sky OPENS on, never what the user can pick:
//   · never open on radio (NVSS) or gamma (Fermi) — near-empty sky reads as a
//     broken app; the rail opens on 2MASS instead.
//   · never open on a partial-coverage band (SDSS, Pan-STARRS, DESI LS) from
//     a saved preference. Without a link the view opens on the galactic
//     centre, which SDSS and DESI LS do not cover at all and Pan-STARRS only
//     partly — and where a band has no data the engine paints BLACK (tiles
//     that do not exist are not transparent). A shared link naming one is
//     honoured: the sender was looking at its data, at that spot.
//   · the BASE layer is always an all-sky band. A linked partial band rides
//     as an overlay above a 2MASS base, so the boot watchdog judges and, if
//     need be, rescues a base that can paint anywhere.

import { SURVEYS, isAllSky } from './surveys.js';

export const STOP = 100;
const DEFAULT_ID = 'P/2MASS/color';
const DEFAULT_IDX = SURVEYS.findIndex((s) => s.id === DEFAULT_ID);
const NEVER_OPEN_ON = new Set(['P/NVSS', 'P/Fermi/color']);

/**
 * @param {object} prefs  stored values (undefined/null when absent):
 *   spectrum (number), survey (legacy id), unstick104, rail7, rail8, rail9,
 *   default2mass (booleans)
 * @param {string|null} linkedSurveyId  the `survey` of the link being opened
 * @returns {{ spectrum: number, railId: string, baseId: string,
 *             writes: object, dropHash: boolean }}
 *   spectrum — the rail value to open on; railId — that band's id;
 *   baseId — the survey for the engine's base layer (always all-sky);
 *   writes — prefs to store; dropHash — discard the link before using it.
 */
export function bootBand(prefs = {}, linkedSurveyId = null) {
  const last = SURVEYS.length - 1;
  const writes = {};
  let saved = typeof prefs.spectrum === 'number' && Number.isFinite(prefs.spectrum) ? prefs.spectrum : null;
  let linked = linkedSurveyId;
  let dropHash = false;

  // unstick104: only an install that has a saved band can be stuck on one.
  if (prefs.unstick104 !== true) {
    writes.unstick104 = true;
    if (saved != null || prefs.survey != null) {
      saved = DEFAULT_IDX * STOP;   // already in today's rail coordinates
      writes.spectrum = saved;
      dropHash = !!linked;
      linked = null;
      // The reset value needs no conversion: mark the rail migrations done.
      prefs = { ...prefs, rail7: true, rail8: true, rail9: true };
    }
  }

  if (saved != null && (prefs.rail7 !== true || prefs.rail8 !== true || prefs.rail9 !== true)) {
    let i = Math.round(saved / STOP);
    if (prefs.rail7 !== true) {
      // Original 8-stop rail (… Pan-STARRS 2, DESI 3, DSS2 4, 2MASS 5 …) to
      // today's: identical up to DSS2, then Gaia sits at 5.
      if (i >= 5) i += 1;
    } else {
      if (prefs.rail8 !== true && i >= 4) i += 1;   // Gaia inserted at 4
      if (prefs.rail9 !== true && i >= 3) i += 1;   // DESI LS back at 3
    }
    saved = Math.max(0, Math.min(last, i)) * STOP;
    writes.spectrum = saved;
  }
  writes.rail7 = true;
  writes.rail8 = true;
  writes.rail9 = true;

  const migrated2mass = prefs.default2mass === true;
  if (!migrated2mass) writes.default2mass = true;

  const linkedIdx = SURVEYS.findIndex((s) => s.id === linked);
  const legacyIdx = SURVEYS.findIndex((s) => s.id === prefs.survey);
  let spectrum = linkedIdx >= 0 ? linkedIdx * STOP
    : !migrated2mass ? DEFAULT_IDX * STOP
      : saved != null ? Math.max(0, Math.min(last * STOP, saved))
        : legacyIdx >= 0 ? legacyIdx * STOP : DEFAULT_IDX * STOP;

  let rail = SURVEYS[Math.round(spectrum / STOP)];
  if (NEVER_OPEN_ON.has(rail.id) || (!isAllSky(rail) && rail.id !== linked)) {
    spectrum = DEFAULT_IDX * STOP;
    rail = SURVEYS[DEFAULT_IDX];
  }
  const baseId = isAllSky(rail) ? rail.id : DEFAULT_ID;
  return { spectrum, railId: rail.id, baseId, writes, dropHash };
}
