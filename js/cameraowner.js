// Project Planetarium — the single "who owns the view" arbiter.
//
// Every feature that drives the camera by itself holds the view here while
// it does, and acquiring the view evicts whoever held it before, so two
// loops never fight over the camera:
//   'flight'    a flight to a place: search, suggestions, "Show me something
//               cool", Sky Now's zenith, Back and Forward (js/commands.js)
//   'gyro'      Sky Now gyro tracking (js/skynow.js)
//   'play'      time-lapse playback, whose camera is js/timesky.js (js/timeui.js)
//   'cosmos'    the cosmic web 3-D mode (js/cosmos3d.js)
//   'universe'  the map of the universe (opened through js/mapentry.js)
// The person's own hands come first: manual input (a drag, a pinch, the
// wheel, the arrow keys, the zoom buttons; js/viewstate.js reports it)
// evicts an owner that yields to that kind of input. A flight yields to
// panning and zooming; gyro tracking yields to panning (zooming while the
// phone steers is fine); playback and the 3-D modes yield to neither.
// Two assists act only while nobody holds the view: the horizon lock
// (js/horizon.js) and a one-off time-travel turn (js/timesky.js).
//
// Deliberately DOM-free and engine-free so the invariant is unit-testable.

/** @typedef {'evicted' | 'manual'} EvictReason */
/** @typedef {'pan' | 'zoom'} ManualInput */
/** @typedef {(reason: EvictReason) => void} Evictor */

/** @type {{ name: string, onEvict?: Evictor, yields: readonly ManualInput[] } | null} */
let owner = null;
let evicting = false;  // re-entrancy guard: an onEvict that re-acquires must not recurse

/** @param {EvictReason} reason */
function evict(reason) {
  if (!owner || evicting) return;
  evicting = true;
  const prev = owner;
  owner = null;
  try { prev.onEvict?.(reason); } catch (err) { /* a bad evictor must not block the new owner */ }
  evicting = false;
}

/**
 * Claim the view for `name`. If someone else holds it, their `onEvict` runs
 * first (so they can stop their loop / release their lock cleanly), told
 * 'evicted'. Calling acquire for the CURRENT owner is a no-op that just
 * refreshes its evictor and what it yields to. onEvict must be idempotent
 * and must NOT itself call acquire for a third party (it may call release()).
 * @param {string} name @param {Evictor} [onEvict]
 * @param {{ yields?: readonly ManualInput[] }} [opts]  the manual input that ends this owner's hold
 */
export function acquireView(name, onEvict, { yields = [] } = {}) {
  if (owner && owner.name === name) { owner.onEvict = onEvict; owner.yields = yields; return; }
  evict('evicted');
  owner = { name, onEvict, yields };
}

/** Release the view if `name` currently holds it (idempotent; a stale
 * @param {string} name
 *  release from an already-evicted owner is ignored). */
export function releaseView(name) {
  if (owner && owner.name === name) owner = null;
}

/**
 * The person moved the view by hand: an owner that yields to this kind of
 * input lets go (its onEvict is told 'manual'). Anything else keeps it.
 * @param {ManualInput} kind
 */
export function manualInput(kind) {
  if (owner && owner.yields.includes(kind)) evict('manual');
}

/** The current owner's name, or null. */
export function viewOwner() { return owner ? owner.name : null; }
