// Project Planetarium — test and measurement hooks, in one place.
//
// The app keeps no window.__ globals for tests. What the browser suite reads
// (`facts`) the app writes here and never acts on; what a test may change
// (`overrides`) the app reads only from here. Tests reach the same module
// instance the page loaded by importing js/testhooks.js, resolved against
// document.baseURI, from inside the page; they install overrides before the
// app starts by putting JSON under the sessionStorage key TESTHOOKS_KEY
// (tests/browser/run.mjs, addInitScript).
// Nothing in the app writes that key, and every override can only select a
// path the app already has (a shorter patience, a longer ceiling, the
// stricter tile evidence Safari gives).
//
// js/bootbar.js is a classic script that runs before any module, so it
// cannot import this file: it reads the same key itself for its one
// override, and marks its first tile with performance.mark (FIRST_TILE_MARK).
//
// The Easter egg in js/timeui.js keeps its own window.__eggWanted hook: the
// owner asked for the egg to stay exactly as it is.

/** The sessionStorage key a test puts its overrides under (JSON). */
export const TESTHOOKS_KEY = 'dsa-testhooks';
/** The performance mark js/bootbar.js sets when the first real tile arrives. */
export const FIRST_TILE_MARK = 'dsa:first-tile';

/**
 * @typedef {Object} TestOverrides
 * @property {number} [skyPatienceMs]    the boot watchdog's patience (js/app.js), shortened for tests
 * @property {number} [bootCeilingMs]    the boot cover's sky ceiling (js/bootbar.js reads it itself)
 * @property {boolean} [hideTileStatus]  report every tile's status as unknown, as Safari does cross-origin (js/tilesignal.js)
 */

/** @returns {TestOverrides} */
function readOverrides() {
  try {
    const v = JSON.parse(globalThis.sessionStorage?.getItem(TESTHOOKS_KEY) || 'null');
    return v && typeof v === 'object' ? v : {};
  } catch (err) { return {}; }   // no storage (private mode), or not JSON: no overrides
}

/** Read once, when the app loads. */
export const overrides = Object.freeze(readOverrides());

/**
 * What the app reports for the browser suite. Written by the app, never read
 * by it.
 * @type {{bubble: string | null, sfx: number, speedMult: number | null, skyWatch: 'walking' | 'live' | 'outage' | null}}
 *   bubble     the crosshair ID bubble's object name, null while none shows (js/centerid.js)
 *   sfx        sound effects the app tried to play (js/sound.js)
 *   speedMult  the playback speed the time slider maps to (js/timeui.js)
 *   skyWatch   the boot watchdog: still walking its list, ended on a live base, or ended
 *              with nothing painting (js/watchdog.js); null before it starts
 */
export const facts = { bubble: null, sfx: 0, speedMult: null, skyWatch: null };
