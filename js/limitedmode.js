// Project Planetarium — the low-capability mode (master specification 11.1,
// second bullet): what the app does when the sky engine cannot start.
//
// The sky is gone, the rest of the app is not. js/app.js starts the chrome
// first (search included), then the engine; when the engine throws, it calls
// startWithoutSky(), which
//   1. probes the capabilities and explains the failure (js/capabilities.js),
//      writing the full diagnostic report to the console;
//   2. tells every module there is no sky (js/skysession.js: 'unavailable'),
//      so search shows details without flying, and nothing waits forever;
//   3. shows the startup card (js/startup.js) with what still works;
//   4. puts away the controls that act on the sky alone (css/style.css,
//      body.sky-unavailable) and gives "Show me something cool" its
//      caption-only form (js/tours.js).
// Still working, unchanged: search of the bundled catalogues (and the name
// service, when reachable), object details, About and credits, red light.
// Nothing here retries or reloads by itself.

import { probeCapabilities, diagnoseEngineFailure, diagnosticReport, STILL_WORKS } from './capabilities.js';
import { showStartupFailure, foldStartupFailure } from './startup.js';
import { markSkyUnavailable } from './skysession.js';
import { initTourCaptions } from './tours.js';
import { SHELL_VERSION } from './version.js';

/** The class on <body> while there is no sky (css/style.css hides the sky-only controls). */
export const NO_SKY_CLASS = 'sky-unavailable';

/**
 * Carry on without the sky.
 * @param {unknown} err  what the engine start threw
 * @returns {import('./capabilities.js').Diagnosis}
 */
export function startWithoutSky(err) {
  const caps = probeCapabilities();
  const diagnosis = diagnoseEngineFailure(err, caps);
  const report = diagnosticReport({
    diagnosis, caps, error: err, version: SHELL_VERSION,
    userAgent: navigator.userAgent, when: new Date(), page: location.pathname
  });
  console.error('Project Planetarium: the sky engine did not start:', err);
  console.info(report);
  markSkyUnavailable();
  document.body.classList.add(NO_SKY_CLASS);
  showStartupFailure(diagnosis, report, STILL_WORKS);
  // Reaching for search folds the card out of its way (it reopens from its one line).
  document.getElementById('search-form')?.addEventListener('focusin', foldStartupFailure);
  void initTourCaptions();
  return diagnosis;
}
