// Project Planetarium — the way into the "Map of the universe" (js/universe/):
// its development switch, the Sky | Universe switch and the automatic
// opening. Today it is a development switch, off for everyone; when the map
// is released, this module is its public entry. (Split out of
// js/layersdock.js unchanged; the dock's own Universe switch stays there and
// opens the map through openUniverseMap.)
//
// This module imports nothing that needs a page, so the unit suite reads its
// parser directly; the map itself is a lazy import, here and nowhere else.
// (Typed, but not in the type check's list yet: the compiler follows that
// lazy import, so this file joins when js/universe/mode.js does.)

import { readPref, writePref } from './prefs.js';
import { dispatch } from './commands.js';

/**
 * What the address asks of the development switch: `universe=1` or
 * `universe=0`, in the query or typed at the end of the #fragment that holds
 * the view, after `#`, `?` or `&`.
 * @param {string} search location.search
 * @param {string} hash location.hash
 * @returns {'1'|'0'|null}
 */
export function universeAskedIn(search, hash) {
  const m = /[?&]universe=([01])(?=&|$)/.exec(search) || /[#?&]universe=([01])(?=&|$)/.exec(hash);
  return m ? /** @type {'1'|'0'} */ (m[1]) : null;
}

// Development switch for the v119 "Map of the universe" (js/universe/). Off
// for everyone until the release is cut. Opening the app with `?universe=1`
// turns it on for this browser and opens the map; `?universe=0` turns it off
// again. While on, the dock's Universe switch opens the new map INSTEAD of
// the cosmic web (the two share their chrome and never run in one page).
// The app's address always ends in a #fragment holding the view, so people
// type the switch at the very end: `universe=1` is accepted there too,
// after `?` or `&`. Read once, when this module loads, before the app
// rewrites the fragment. (No page, no address: the unit suite.)
const UNIVERSE_ASKED = globalThis.location ? universeAskedIn(location.search, location.hash) : null;
const universeAsked = () => UNIVERSE_ASKED;

/** Whether the development switch is on for this browser (the address's ask is stored first). */
export function universeMapEnabled() {
  const asked = universeAsked();
  if (asked === '1' || asked === '0') writePref('universe-dev', asked === '1');
  return readPref('universe-dev', false) === true;
}

/**
 * Enter (true) or leave (false) the map: the one lazy import of js/universe/.
 * Resolves to whether the map is now in the state asked for.
 * @param {boolean} on
 * @returns {Promise<boolean>}
 */
export async function openUniverseMap(on) {
  return (await import('./universe/mode.js')).setUniverseMap(on);
}

// The owner's entry design for the map (docs/universe/ui, concept B): a
// "Sky | Universe" switch, two peers. Shown only behind the development
// switch; the map itself is a lazy import, and the switch keeps in step with
// it through its 'universe:state' event (also fired when the map is left
// from inside).
function addWorldSwitch() {
  const group = document.createElement('div');
  group.id = 'world-switch';
  group.className = 'world-switch glass-panel';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'World');
  /** @param {string} text @param {boolean} map */
  const option = (text, map) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(!map));
    b.textContent = text;
    // Through the scene.enter command (js/commands.js), like the dock's switch.
    b.addEventListener('click', () => {
      void dispatch({ type: 'scene.enter', payload: { scene: map ? 'universe-map' : 'sky' }, source: 'manual' });
    });
    return b;
  };
  const sky = option('Sky', false), universe = option('Universe', true);
  group.append(sky, universe);
  // The name of the view on screen, under the switch: a polite live region,
  // never focusable, so a change is read out without moving anyone.
  const label = document.createElement('div');
  label.id = 'view-label';
  label.className = 'view-label';
  label.setAttribute('role', 'status');
  label.setAttribute('aria-live', 'polite');
  label.textContent = viewLabelText('off');
  document.body.append(group, label);
  document.addEventListener('universe:state', (e) => {
    const state = /** @type {CustomEvent<{state: string}>} */ (e).detail.state;
    const on = state === 'on';
    sky.setAttribute('aria-checked', String(!on));
    universe.setAttribute('aria-checked', String(on));
    label.textContent = viewLabelText(on ? 'on' : 'off');
  });
}

/**
 * The always-visible label naming the view on screen (docs/universe/JOURNEY.md
 * 4, decision 40). It names what is SEEN: the map only once js/universe/mode.js
 * has switched the scene over (its 'universe:state' event, fired in the same
 * task as the switch). While the map is loading, or after it failed to open,
 * the sky is what is on screen, so the label says so.
 * @param {'off'|'loading'|'on'|'failed'} state the map's state
 * @returns {'Observed sky'|'3D map'}
 */
export function viewLabelText(state) {
  return state === 'on' ? '3D map' : 'Observed sky';
}

/**
 * With the development switch on: keep the dock's Universe switch in step
 * with the map (it is also left from inside: Escape, "Back to the sky",
 * eviction), add the Sky | Universe switch, and open the map when the
 * address asked for it. Called by js/layersdock.js after it built that switch.
 * @param {{setChecked: (on: boolean) => void}} dockSwitch
 */
export function initUniverseEntry(dockSwitch) {
  if (!universeMapEnabled()) return;
  document.addEventListener('universe:state', (e) => dockSwitch.setChecked(/** @type {CustomEvent<{state: string}>} */ (e).detail.state === 'on'));
  addWorldSwitch();
  if (universeAsked() === '1') {
    // Asked for by the address: no new history entry.
    void dispatch({ type: 'scene.enter', payload: { scene: 'universe-map' }, source: 'url' });
  }
}
