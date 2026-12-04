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
import { getViewState, selectionRecord } from './navstate.js';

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

/** @typedef {import('./types/navigation.js').ViewState} ViewState */
/** @typedef {import('./types/navigation.js').Command} Command */
/** @typedef {{raDeg: number, decDeg: number, fovDeg: number, surveyId: string | null}} SkyBefore */

/**
 * What the sky shows, handed to the map on entry (js/universe/camera.js):
 * the detail panel's object, if one is open, and the view's centre and field.
 * @param {ViewState} state @param {Record<string, any> | null} record the detail panel's record
 * @returns {{selection: {id: string | null, name: string | null, aliases: string[], raDeg: number, decDeg: number} | null,
 *            sky: {raDeg: number, decDeg: number, fovDeg: number} | null}}
 */
export function handoffFrom(state, record) {
  const ok = (/** @type {unknown} */ x) => typeof x === 'number' && Number.isFinite(x);
  const selection = record && ok(record.ra) && ok(record.dec) && Math.abs(record.dec) <= 90 ? {
    id: typeof record.id === 'string' ? record.id : null,
    name: typeof record.name === 'string' ? record.name : null,
    aliases: Array.isArray(record.aliases) ? record.aliases.filter((a) => typeof a === 'string') : [],
    raDeg: record.ra, decDeg: record.dec
  } : null;
  return { selection, sky: state.sky ? { raDeg: state.sky.raDeg, decDeg: state.sky.decDeg, fovDeg: state.sky.fovDeg } : null };
}

/**
 * The commands that land the sky after the map (rule 2 of the hand-over):
 * centred on the map's direction from Earth with the band and field of view
 * the sky had before the map; or, when the map hands back no direction (its
 * focus was Earth), exactly the view the sky had. At once: no flight.
 * @param {{kind: 'unchanged'} | {kind: 'direction', raDeg: number, decDeg: number} | null} back the map's hand-back
 * @param {SkyBefore | null} before the sky as the map was entered
 * @param {ViewState} now
 * @returns {Command[]}
 */
export function landingCommands(back, before, now) {
  if (!back) return [];
  /** @type {Command[]} */
  const out = [];
  if (before?.surveyId && now.surveyId !== before.surveyId) out.push({ type: 'survey.select', payload: { surveyId: before.surveyId }, source: 'system' });
  const fovDeg = before?.fovDeg ?? now.sky?.fovDeg;
  const to = back.kind === 'direction' ? { raDeg: back.raDeg, decDeg: back.decDeg } : before;
  if (to && fovDeg !== undefined) {
    const cur = now.sky;
    const d2r = Math.PI / 180;
    const sep = cur ? Math.acos(Math.min(1, Math.sin(cur.decDeg * d2r) * Math.sin(to.decDeg * d2r) +
      Math.cos(cur.decDeg * d2r) * Math.cos(to.decDeg * d2r) * Math.cos((cur.raDeg - to.raDeg) * d2r))) / d2r : Infinity;
    if (!cur || sep > 2e-5 || Math.abs(cur.fovDeg / fovDeg - 1) > 2e-3) {
      out.push({ type: 'sky.goto', payload: { raDeg: to.raDeg, decDeg: to.decDeg, fovDeg, animate: false }, source: 'system' });
    }
  }
  return out;
}

/** @type {SkyBefore | null} the sky as the map was last entered */
let skyBefore = null;

/**
 * Enter (true) or leave (false) the map: the one lazy import of js/universe/.
 * Entering hands the map what the sky shows (handoffFrom), so it opens on
 * it. Resolves to whether the map is now in the state asked for.
 * @param {boolean} on
 * @returns {Promise<boolean>}
 */
export async function openUniverseMap(on) {
  const mode = await import('./universe/mode.js');
  if (!on) return mode.setUniverseMap(false);
  const state = getViewState();
  if (mode.universeState() !== 'on') skyBefore = state.sky ? { raDeg: state.sky.raDeg, decDeg: state.sky.decDeg, fovDeg: state.sky.fovDeg, surveyId: state.surveyId } : null;
  return mode.setUniverseMap(true, handoffFrom(state, selectionRecord()));
}

/**
 * Land the sky where the map hands it back, through the navigation
 * commands. For a person leaving the map (the Sky switch, "Back to the
 * sky", Escape); Back and Forward restore their own entry instead.
 */
async function landSky() {
  const back = (await import('./universe/mode.js')).universeHandback();
  for (const c of landingCommands(back, skyBefore, getViewState())) await dispatch(c);
}

// The owner's entry design for the map (docs/universe/ui, concept B): a
// "Sky | Universe" switch, two peers. Shown only behind the development
// switch; the map itself is a lazy import, and the switch keeps in step with
// it through its 'universe:state' event (also fired when the map is left
// from inside).
let mapOn = false;
/** The sky on screen was landed in from the map. */
let landedFromMap = false;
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
    // Back to the sky from the map lands it where the map hands it back.
    b.addEventListener('click', async () => {
      const leaving = !map && mapOn;
      const r = await dispatch({ type: 'scene.enter', payload: { scene: map ? 'universe-map' : 'sky' }, source: 'manual' });
      if (leaving && r.status === 'applied') await landSky();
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
    const { state, reason } = /** @type {CustomEvent<{state: string, reason: string}>} */ (e).detail;
    const on = state === 'on';
    // The sky after the map is said to be seen from Earth (viewLabelText).
    if (mapOn && !on) landedFromMap = true;
    mapOn = on;
    // Left from inside by the person ("Back to the sky", Escape): land the sky too.
    if (!on && reason === 'user') void landSky();
    sky.setAttribute('aria-checked', String(!on));
    universe.setAttribute('aria-checked', String(on));
  });
  // The label turns at the midpoint of the dissolve between the two views
  // (JOURNEY 4, decision 40; in the switch's own task when it is instant).
  document.addEventListener('universe:dissolve', (e) => {
    const { to, phase } = /** @type {CustomEvent<{to: string, phase: string}>} */ (e).detail;
    if (phase === 'mid') label.textContent = viewLabelText(to === 'map' ? 'on' : 'off', landedFromMap);
  });
}

/**
 * The always-visible label naming the view on screen (docs/universe/JOURNEY.md
 * 4, decision 40). It names what is SEEN: the map only once js/universe/mode.js
 * has dissolved the scene half way over (its 'universe:dissolve' event,
 * phase 'mid'). While the map is loading, or after it failed to open,
 * the sky is what is on screen, so the label says so. Back from the map,
 * where the eye can be anywhere, it adds that the sky is seen from Earth.
 * @param {'off'|'loading'|'on'|'failed'} state the map's state
 * @param {boolean} [fromMap] the sky on screen was landed in from the map
 * @returns {'Observed sky'|'Observed sky from Earth'|'3D map'}
 */
export function viewLabelText(state, fromMap = false) {
  if (state === 'on') return '3D map';
  return fromMap ? 'Observed sky from Earth' : 'Observed sky';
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
