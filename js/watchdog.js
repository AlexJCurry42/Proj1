// Project Planetarium — the sky watchdog: a base layer that never paints is
// replaced, walking a fallback list. (Split out of js/app.js unchanged.)

import { SURVEYS, RESCUE_IDS, surveyUrl } from './surveys.js';
import { showToast } from './toast.js';
import { facts } from './testhooks.js';

// The sky IS the app. If the boot survey's server never answers, the
// celestial sphere is simply black — every control works, coordinates
// update, the horizon draws, and there is nothing on it. The rail never
// re-sets the base (so a band change can never flash black), so nothing
// else would ever re-point it: this does, by walking a fallback list —
// the boot band's own other mirrors first (the realistic failure is ONE
// host going down, and a mirror keeps the user on the band they chose),
// then other all-sky bands on their mirrors. spectrum.forceBase installs
// each candidate UNDER whatever band the user may already have picked, so
// their choice stays on screen and on the rail.
//
// The signal matters more than the reaction. AL:Resource.fetched is NOT a
// sign the sky painted: it reports fetches ATTEMPTED (257 of them in 42 s
// with the tile host unreachable). SUCCESS is a tile response under the
// base's URL with the base layer actually in the engine's stack
// (spectrum.baseState). FAILURE is an error naming the active URL ("HiPS …
// not found at url …"), or silence: a host that hangs instead of failing.
// Silence only counts where success is observable at all; without
// resource timing, the watchdog acts on explicit errors alone rather than
// risk swapping a working sky. If nothing paints, it says so plainly.
//
// It never retires for good: should the engine ever end up holding no
// image layer at all, it re-arms and walks the list again.

// The engine itself can die. On WebKit its WebAssembly core sometimes traps
// inside its per-frame update ("Unreachable code should not be executed" or
// "Out of bounds memory access", evaluating '…webclient_update(…)'), and
// every later call into it fails with "recursive use of an object …". No
// host can paint through a dead engine: walking the list would only end, a
// few seconds later, on the outage toast that blames the network. So a trap
// ends the walk at once, on that same end state, in words that fit. (A lone
// "recursive use" error is not a trap: that one call fails, the engine runs on.)
/** @param {unknown} t */
export const isEngineTrap = (t) =>
  /(Unreachable code should not be executed|Out of bounds memory access) \(evaluating '[\w$.]*webclient_update\(/i.test(String(t || ''));

/**
 * @param {{spectrum: import('./types/controllers.js').Rail, startSurvey: string, patienceMs?: number}} opts
 *        `patienceMs`: the browser suite's shorter wait for a silent host (0: the default)
 */
export function startSkyWatchdog({ spectrum, startSurvey, patienceMs = 0 }) {
  const TEST_PATIENCE = patienceMs;
  let activeUrl = surveyUrl(startSurvey);
  let activeId = startSurvey;
  let failed = false, walking = true, everLive = false, outageShown = false, swapShown = false, engineTrapped = false;
  let since = Date.now();
  facts.skyWatch = 'walking';   // test-only (js/testhooks.js), never read here
  /** @param {unknown} m */
  const note = (m) => {
    const t = String(m || '');
    if (isEngineTrap(t)) engineTrapped = true;
    if (walking && activeUrl && /HiPS/i.test(t) && t.includes(activeUrl)) failed = true;
  };
  window.addEventListener('error', (e) => note(e?.message || e?.error?.message));
  window.addEventListener('unhandledrejection', (e) => note(e?.reason?.message || e?.reason));

  /** @type {{id: string, url: string}[]} */
  const order = [];
  const boot = SURVEYS.find((sv) => sv.id === startSurvey);
  (boot ? boot.urls.slice(1) : []).forEach((url) => order.push({ id: startSurvey, url }));
  // All-sky bands with non-CDS mirrors only (RESCUE_IDS; the unit suite
  // holds it to that): a band that depends on CDS alone never rescues.
  for (const id of RESCUE_IDS) {
    if (id === startSurvey) continue;
    const sv = SURVEYS.find((x) => x.id === id);
    (sv ? sv.urls : []).forEach((url) => order.push({ id, url }));
  }
  let i = 0;
  const PATIENCE = TEST_PATIENCE || 14000;   // descriptor + first tile, on a slow phone link
  /** @param {string} id */
  const nameOf = (id) => SURVEYS.find((sv) => sv.id === id)?.name || id;
  const tick = () => {
    if (engineTrapped) {
      if (!outageShown) {
        outageShown = true;
        showToast('The sky view stopped working. Reload the page to bring it back. Everything else still works.', 'error', 15000);
      }
      walking = false;
      facts.skyWatch = 'outage';
      return;
    }
    const st = spectrum.baseState();
    if (!walking) {
      // Re-arm: a sky with no image layer at all is black, whatever
      // happened before. Start the walk again from the top.
      if (everLive && st.layerCount === 0) {
        walking = true; failed = true; i = 0;
        facts.skyWatch = 'walking';
      }
      return;
    }
    if (st.url === activeUrl && st.attemptFailed) failed = true;
    // Any live base ends the walk: normally the one it is trying, but the
    // rail may meanwhile have made the user's painted all-sky band the
    // base (js/skylayers.js, consolidate), which is just as good a sky.
    if (st.live) {
      walking = false;
      everLive = true;
      facts.skyWatch = 'live';
      // The base moved to another band and the rail moved with it (the
      // user had not picked a band of their own): say so, once.
      if (activeId !== startSurvey && st.snapped && !swapShown) {
        swapShown = true;
        showToast(`${nameOf(startSurvey)} isn't loading right now. Showing ${nameOf(activeId)} instead.`, 'info', 8000);
      }
      return;
    }
    const silentTooLong = st.canSeeTiles && Date.now() - since > PATIENCE;
    if (!failed && !silentTooLong) return;
    if (i >= order.length) {
      if (!outageShown) {
        outageShown = true;
        showToast('The sky imagery is not loading. None of the survey servers are answering from this network — a content blocker, a captive Wi-Fi portal, or an outage upstream. Everything else still works.', 'error', 15000);
      }
      walking = false;
      facts.skyWatch = 'outage';
      return;
    }
    const next = order[i++];
    activeUrl = next.url;
    activeId = next.id;
    failed = false;              // the next host gets a clean slate to prove itself
    since = Date.now();
    try { if (!spectrum.forceBase(next.id, next.url)) failed = true; } catch (err) { failed = true; }
  };
  setInterval(tick, 1000);
}
