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
 * @property {{updateHash: () => void, applyFovLimits: () => void}} view  the view-state controller (js/viewstate.js)
 */

/** @type {SkySession | null} */
let session = null;
/** @type {((s: SkySession) => void)[]} */
const waiting = [];

/**
 * Hand the sky over: called once, by js/app.js, when the engine and its
 * controllers are wired. Later calls are refused.
 * @param {SkySession} s
 */
export function provideSky(s) {
  if (session) throw new Error('the sky session is already provided');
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
  else waiting.push(fn);
}

/** The sky session, or null before js/app.js has provided it. @returns {SkySession | null} */
export function skySession() {
  return session;
}
