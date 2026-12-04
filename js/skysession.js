// Project Planetarium — the hand-off point for the sky. js/app.js starts the
// sky engine and its view controllers, then provides them here once; any
// module that needs them asks here instead of being passed them through
// app.js or reaching for a global. (The map of the universe's journey
// between scales takes the sky over through this.)
//
// The view itself has one owner at a time (js/cameraowner.js): a module
// that takes the view over still acquires it there; this module only says
// where the sky's engine and controllers are.

/**
 * What the sky offers other modules.
 * @typedef {Object} SkySession
 * @property {import('./types/sky-engine.js').SkyEngine} aladin  the sky engine
 * @property {import('./skyengine.js').ViewEventSubscribe} onZoom      field of view changed
 * @property {import('./skyengine.js').ViewEventSubscribe} onPosition  view centre changed
 * @property {import('./types/controllers.js').Rail} spectrum     the image rail
 * @property {SkyViewController} view  the view-state controller (js/viewstate.js)
 */

/**
 * What js/viewstate.js offers: the address write (js/navstate.js), the zoom
 * floor, and the globe or inside view.
 * @typedef {Object} SkyViewController
 * @property {() => void} updateHash      write the address once the view rests
 * @property {() => void} applyFovLimits
 * @property {() => 'globe' | 'inside'} viewMode
 * @property {(mode: 'globe' | 'inside', opts?: {announce?: boolean}) => void} setViewMode
 */

/**
 * Whether there is a sky: 'starting' until js/app.js provides it ('ready') or
 * says it cannot start ('unavailable': the low-capability mode,
 * js/limitedmode.js). A module that works without a sky (search, details,
 * tour captions) asks this instead of assuming the engine exists.
 * @typedef {'starting' | 'ready' | 'unavailable'} SkyState
 */

/** @type {SkySession | null} */
let session = null;
let unavailable = false;
/** @type {((s: SkySession) => void)[]} */
const waiting = [];

/**
 * Hand the sky over: called once, by js/app.js, when the engine and its
 * controllers are wired. Later calls are refused.
 * @param {SkySession} s
 */
export function provideSky(s) {
  if (session) throw new Error('the sky session is already provided');
  if (unavailable) throw new Error('the sky was already declared unavailable');
  session = Object.freeze({ ...s });
  for (const fn of waiting.splice(0)) {
    try { fn(session); } catch (err) { console.error('sky session consumer failed:', err); }
  }
}

/**
 * Run `fn` with the sky session: now if it is provided, otherwise as soon as
 * it is. A module that loads lazily (the map) uses this.
 * @param {(s: SkySession) => void} fn
 */
export function whenSky(fn) {
  if (session) fn(session);
  else if (!unavailable) waiting.push(fn);
}

/**
 * Say the sky will not come: called once, by js/app.js, when the engine
 * could not start. Everything still waiting for it is dropped.
 */
export function markSkyUnavailable() {
  if (session) throw new Error('the sky session is already provided');
  unavailable = true;
  waiting.length = 0;
}

/** @returns {SkyState} */
export function skyState() {
  return session ? 'ready' : unavailable ? 'unavailable' : 'starting';
}

/** The sky session, or null before js/app.js has provided it. @returns {SkySession | null} */
export function skySession() {
  return session;
}
