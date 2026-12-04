// Project Planetarium — starting the sky engine (the bundled Aladin Lite)
// and sharing its view events. (Split out of js/app.js unchanged.)

import { surveyUrl } from './surveys.js';
import { boot, showFatalError } from './startup.js';
import { engineError } from './capabilities.js';

/** @typedef {import('./types/sky-engine.js').SkyEngine} SkyEngine */

/**
 * Wait for the engine's WebAssembly core and build the engine on
 * #aladin-lite-div, its base layer on `startSurvey`. Throws when the engine
 * did not load (code 'engine-missing'), stalled ('engine-stalled') or refused
 * to start (the engine's own error, e.g. no WebGL2); js/app.js then explains
 * it (js/capabilities.js) and keeps the rest of the app working.
 * @param {{startSurvey: string, viewMode: string}} opts
 * @returns {Promise<SkyEngine>}
 */
export async function startSkyEngine({ startSurvey, viewMode }) {
  if (typeof /** @type {any} */ (window).A === 'undefined') {
    throw engineError('engine-missing', 'the bundled Aladin Lite engine failed to load (js/vendor/aladin/): window.A is undefined');
  }
  // A.init resolves once Aladin's WASM core is downloaded and compiled. It can
  // stall silently (e.g. Safari Lockdown Mode disables WebAssembly), so race
  // it against a timeout rather than awaiting it unconditionally.
  // The compile is the long pole: let the bar creep toward here, and tell the
  // boot cover this stage may take up to the 20 s allowed below, so a slow
  // device is not mistaken for a stalled start.
  const ENGINE_INIT_MS = 20000;
  boot({ to: 85, expectMs: ENGINE_INIT_MS + 1000 });
  await Promise.race([
    A.init,
    new Promise((_, reject) => setTimeout(() =>
      reject(engineError('engine-stalled', 'the Aladin Lite engine did not finish its WebAssembly start within 20 s')), ENGINE_INIT_MS))
  ]);

  const aladin = A.aladin('#aladin-lite-div', {
    // The engine's default log:true fires a startup usage beacon to
    // alasky.unistra.fr/AladinLiteLogger carrying pageUrl + referrer.
    // The app promises "no tracking, ever", so it stays OFF. (Belt and
    // suspenders: the logger URL is also neutered in the vendored bundle,
    // since that host serves real tiles and can't be blocked by CSP.)
    log: false,
    // A URL, not the registry ID: the engine's own ID resolution only ever
    // reaches CDS's hosts, whose survey paths all 404'd in the November 2026
    // outage (js/surveys.js).
    survey: surveyUrl(startSurvey),
    fov: viewMode === 'inside' ? 240 : 180,
    projection: viewMode === 'inside' ? 'STG' : 'SIN',
    showFullscreenControl: false,
    showCooGridControl: false,
    showLayersControl: false,
    showGotoControl: false,
    showZoomControl: false,
    showFrame: false,
    showCooLocation: false,
    showFov: false,
    showStatusBar: false,
    showProjectionControl: false,
    cooFrame: 'ICRS',
    // Black INSIDE the sphere, where no tile has painted yet. Despite the
    // name this does not touch the void AROUND the sphere — that is the WebGL
    // clear colour, hard-coded gray in the engine and patched to true black
    // in the vendored copy (js/vendor/aladin/PATCHES.md).
    backgroundColor: '#000000'
  });
  try { aladin.setBackgroundColor?.('#000000'); } catch (err) { /* option above covers newer builds */ }
  boot({ to: 94 }); // engine live — what remains is wiring the chrome

  // A lost WebGL context leaves a permanently black sky (the wasm renderer
  // has no recovery path) — surface it with a one-tap reload instead of a
  // frozen app. Capture phase: webglcontextlost does not bubble, but the
  // capture traversal still passes through this ancestor.
  /** @type {HTMLElement} */ (document.getElementById('aladin-lite-div')).addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    // A graphics problem: no network advice (js/startup.js's default tips).
    showFatalError('the browser reclaimed the graphics context (low memory or a long-backgrounded tab is the usual cause). Reloading restores the sky.',
      'The sky renderer stopped', 'Closing other tabs or apps that draw graphics makes it less likely to happen again.');
  }, true);
  return aladin;
}

/**
 * Subscribe to a view event; every subscriber is called.
 * @typedef {(fn: (...args: any[]) => void) => unknown} ViewEventSubscribe
 */

/**
 * Aladin Lite stores a single callback per event name, so if each module
 * called aladin.on('zoomChanged', …) they would silently overwrite one
 * another. One dispatcher owns each event and fans it out.
 * @param {SkyEngine} aladin
 * @returns {{onZoom: ViewEventSubscribe, onPosition: ViewEventSubscribe}}
 */
export function fanOutViewEvents(aladin) {
  /** @type {Set<(...args: any[]) => void>} */
  const zoomSubs = new Set();
  /** @type {Set<(...args: any[]) => void>} */
  const positionSubs = new Set();
  aladin.on('zoomChanged', (...args) => { for (const fn of zoomSubs) fn(...args); });
  aladin.on('positionChanged', (...args) => { for (const fn of positionSubs) fn(...args); });
  return {
    onZoom: (fn) => zoomSubs.add(fn),
    onPosition: (fn) => positionSubs.add(fn)
  };
}
