// Project Planetarium — the one view state (specification 2.2): what the app
// is showing, as one serialisable ViewState; the link that carries part of
// it; and the browser history entry that carries all of it.
//
// Nothing here keeps a copy of the state. getViewState() asks the module
// that owns each piece, every time:
//   sky position and zoom   the sky engine (js/skysession.js)
//   projection              the view controller (js/viewstate.js)
//   image band              the rail (js/spectrum.js)
//   time                    the app clock (js/clock.js)
//   scene                   who holds the view (js/cameraowner.js)
//   selection               the detail panel's record (js/detailpanel.js)
// Changes are announced from the subscriptions those owners already have.
//
// The address: replaced while the view pans (debounced, as before), pushed
// only by a deliberate navigation (js/commands.js decides which), and read
// back on Back and Forward, where js/commands.js applies it. A link carries
// only the sky view and the band: never the observer, the clock or the
// selection. Owner's guide: docs/how-it-works/navigation.md.
//
// DOM-free at import, so the unit suite runs all of it; `history` and
// `location` are touched only by the address functions at the end.

import { SURVEYS, DEFAULT_SURVEY_ID } from './surveys.js';
import { skySession, whenSky } from './skysession.js';
import { appNow, isTimeShifted, onTimeChange } from './clock.js';
import { viewOwner } from './cameraowner.js';
import { normRa } from './astro.js';

/** @typedef {import('./types/navigation.js').ViewState} ViewState */
/** @typedef {import('./types/navigation.js').LinkView} LinkView */
/** @typedef {import('./types/navigation.js').ViewTarget} ViewTarget */
/** @typedef {import('./types/navigation.js').SceneId} SceneId */
/** @typedef {import('./detailpanel.js').DetailObject} DetailObject */

/** The ViewState schema, and the `v` a link carries. */
export const VIEW_SCHEMA = 1;
/** @type {readonly SceneId[]} */
export const SCENES = Object.freeze(/** @type {SceneId[]} */ (['sky', 'cosmic-web', 'universe-map']));
/** The field of view the sky allows, in degrees (js/viewstate.js caps it per projection). */
export const FOV_MIN = 0.02;
export const FOV_MAX = 320;
/** The longest address fragment read at all (a real one is about 100 characters). */
export const MAX_LINK_LENGTH = 2048;
const MAX_NUMBER_TEXT = 32;
const MAX_NAME = 200;
const MAX_TEXT = 1000;
const ADDRESS_DEBOUNCE_MS = 400;

/** Which scene each owner of the view stands for; every other owner moves the sky. */
const SCENE_OF_OWNER = /** @type {Record<string, SceneId>} */ ({ cosmos: 'cosmic-web', universe: 'universe-map' });
/** @param {string | null} owner @returns {SceneId} */
export const sceneOfOwner = (owner) => (owner && SCENE_OF_OWNER[owner]) || 'sky';

/** @param {unknown} id */
const onRail = (id) => typeof id === 'string' && SURVEYS.some((s) => s.id === id);
/** @param {unknown} x @returns {x is number} */
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
/** RA into [0, 360), leaving a value already there exactly as it is. @param {number} ra */
const wrapRa = (ra) => (ra >= 0 && ra < 360 ? ra : normRa(ra));
/** @param {number} x @param {number} lo @param {number} hi */
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// ------------------------------------------------------------------ links ---

const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
/** A plain decimal number, or null: no hex, no spaces, no trailing junk. @param {string | null} s */
function strictNumber(s) {
  if (s === null || s.length > MAX_NUMBER_TEXT || !NUMBER_RE.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Read a link's fragment (#ra=…&dec=…&fov=…&survey=…[&view=inside][&v=1]).
 * Every link the app has ever written opens exactly as it did: the same
 * wrap of RA, clamps of Dec and field of view, and band rules (a band that
 * has left the rail, or any unknown id, reads as the default band, which
 * is what js/bootband.js opened before). Numbers must be plain decimals;
 * an over-long fragment is not read; unknown keys are ignored. Null when
 * there is no position (the sky then opens where it always does).
 * @param {unknown} hash location.hash
 * @returns {LinkView | null}
 */
export function parseLink(hash) {
  if (typeof hash !== 'string' || hash.length > MAX_LINK_LENGTH) return null;
  /** @type {URLSearchParams} */
  let p;
  try { p = new URLSearchParams(hash.replace(/^#/, '')); } catch (err) { return null; }
  const ra = strictNumber(p.get('ra'));
  const dec = strictNumber(p.get('dec'));
  if (ra === null || dec === null) return null;
  const fov = strictNumber(p.get('fov'));
  const survey = p.get('survey');
  const v = p.get('v');
  return {
    linkVersion: v !== null && /^\d{1,3}$/.test(v) ? Number(v) : 0,
    raDeg: normRa(ra),                        // the very arithmetic links were always read with
    decDeg: clamp(dec, -90, 90),
    fovDeg: fov === null ? null : clamp(fov, FOV_MIN, FOV_MAX),
    surveyId: !survey ? null : onRail(survey) ? survey : DEFAULT_SURVEY_ID,
    projection: p.get('view') === 'inside' ? 'STG' : null
  };
}

/**
 * The link fragment for a state: exactly the format every release wrote,
 * then the version. Empty when there is no sky to describe.
 * @param {ViewState} state @returns {string}
 */
export function encodeLink(state) {
  const sky = state?.sky;
  if (!sky || !state.surveyId) return '';
  const view = sky.projection === 'STG' ? '&view=inside' : '';
  return `#ra=${sky.raDeg.toFixed(5)}&dec=${sky.decDeg.toFixed(5)}&fov=${sky.fovDeg.toFixed(3)}` +
    `&survey=${encodeURIComponent(state.surveyId)}${view}&v=${VIEW_SCHEMA}`;
}

// ------------------------------------------------------------ validation ---

const UTC_RE = /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
/** An ISO 8601 UTC instant the clock can hold (the Date range), or null. @param {unknown} s */
export function checkUtc(s) {
  return typeof s === 'string' && UTC_RE.test(s) && Number.isFinite(Date.parse(s)) ? s : null;
}

/**
 * A copy of `x` if it is a ViewState of this schema, with every field
 * checked and bounded and nothing else kept; otherwise null.
 * @param {unknown} x @returns {ViewState | null}
 */
export function validateViewState(x) {
  if (!x || typeof x !== 'object') return null;
  const s = /** @type {Record<string, any>} */ (x);
  if (s.schemaVersion !== VIEW_SCHEMA || !SCENES.includes(s.scene)) return null;
  const timeUtc = s.timeUtc === null ? null : checkUtc(s.timeUtc);
  if (s.timeUtc !== null && !timeUtc) return null;
  /** @type {ViewState['sky']} */
  let sky = null;
  if (s.sky !== null) {
    const k = s.sky;
    if (!k || typeof k !== 'object' || !finite(k.raDeg) || !finite(k.decDeg) || Math.abs(k.decDeg) > 90 ||
        !finite(k.fovDeg) || k.fovDeg < FOV_MIN || k.fovDeg > FOV_MAX || (k.projection !== 'SIN' && k.projection !== 'STG')) return null;
    sky = { raDeg: wrapRa(k.raDeg), decDeg: k.decDeg, fovDeg: k.fovDeg, projection: k.projection };
  }
  if (s.surveyId !== null && !onRail(s.surveyId)) return null;
  /** @type {ViewState['selection']} */
  let selection = null;
  if (s.selection !== null) {
    const o = s.selection;
    if (!o || typeof o !== 'object' || typeof o.name !== 'string' || !o.name || o.name.length > MAX_NAME ||
        !finite(o.raDeg) || !finite(o.decDeg) || Math.abs(o.decDeg) > 90 ||
        !(o.id === null || (typeof o.id === 'string' && o.id.length <= MAX_NAME))) return null;
    selection = { id: o.id, name: o.name, raDeg: wrapRa(o.raDeg), decDeg: o.decDeg };
  }
  return { schemaVersion: VIEW_SCHEMA, scene: s.scene, timeUtc, sky, surveyId: s.surveyId, selection };
}

/**
 * Plain data only: finite numbers, bounded strings and arrays, plain
 * objects without prototype keys, at most five levels deep.
 * @param {unknown} v @param {number} depth @returns {unknown}
 */
function plainData(v, depth) {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string') return v.length <= MAX_TEXT ? v : undefined;
  if (typeof v !== 'object' || depth > 4) return undefined;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => plainData(x, depth + 1)).filter((x) => x !== undefined);
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return undefined;
  /** @type {Record<string, unknown>} */
  const out = {};
  let n = 0;
  for (const key of Object.keys(v)) {
    if (n >= 50) break;
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const c = plainData(/** @type {Record<string, unknown>} */ (v)[key], depth + 1);
    if (c !== undefined) { out[key] = c; n++; }
  }
  return out;
}

/**
 * A detail-panel record made safe to keep in history and to show again:
 * plain, bounded data with a real position. Null otherwise.
 * @param {unknown} x @returns {DetailObject | null}
 */
export function cleanDetail(x) {
  const c = /** @type {Record<string, any> | null | undefined} */ (plainData(x, 0));
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  if (!finite(c.ra) || !finite(c.dec) || Math.abs(c.dec) > 90) return null;
  if (c.name !== undefined && (typeof c.name !== 'string' || c.name.length > MAX_NAME)) delete c.name;
  return /** @type {DetailObject} */ (c);
}

// --------------------------------------------------------- reading state ---

/** @typedef {import('./skysession.js').SkySession} SkySession */
/**
 * Everything a ViewState is read from (the live sources, or a test's).
 * @typedef {Object} ViewSources
 * @property {SkySession | null} sky
 * @property {string | null} owner      js/cameraowner.js viewOwner()
 * @property {Date} now                 the app clock
 * @property {boolean} shifted          the clock is not following real time
 * @property {Partial<DetailObject> | null} record  what the detail panel shows
 */

/**
 * The view state, read from its sources.
 * @param {ViewSources} src @returns {ViewState}
 */
export function readViewState({ sky, owner, now, shifted, record }) {
  /** @type {ViewState['sky']} */
  let view = null;
  /** @type {string | null} */
  let surveyId = null;
  if (sky) {
    try {
      const [ra, dec] = sky.aladin.getRaDec();
      const fov = sky.aladin.getFov()[0];
      if (finite(ra) && finite(dec) && finite(fov)) {
        view = {
          raDeg: wrapRa(ra), decDeg: clamp(dec, -90, 90), fovDeg: clamp(fov, FOV_MIN, FOV_MAX),
          projection: sky.view.viewMode() === 'inside' ? 'STG' : 'SIN'
        };
      }
      const id = sky.spectrum.nearestSurveyId();
      surveyId = onRail(id) ? id : null;
    } catch (err) { view = null; /* the engine is mid-init: no view to describe yet */ }
  }
  const selection = record && finite(record.ra) && finite(record.dec) && Math.abs(record.dec) <= 90
    ? { id: null, name: String(record.name || '').slice(0, MAX_NAME) || 'Unknown object', raDeg: wrapRa(record.ra), decDeg: record.dec }
    : null;
  return {
    schemaVersion: VIEW_SCHEMA,
    scene: sceneOfOwner(owner),
    timeUtc: shifted ? now.toISOString() : null,
    sky: view, surveyId, selection
  };
}

/** @type {() => Partial<DetailObject> | null} */
let selectionSource = () => null;
/**
 * The detail panel says where its record is (called once, by js/detailpanel.js).
 * @param {() => Partial<DetailObject> | null} fn
 */
export function provideSelectionSource(fn) { selectionSource = fn; }
/** The record the detail panel shows, or null. */
export function selectionRecord() {
  try { return selectionSource(); } catch (err) { return null; }
}

/** The app's view state, now. @returns {ViewState} */
export function getViewState() {
  return readViewState({ sky: skySession(), owner: viewOwner(), now: appNow(), shifted: isTimeShifted(), record: selectionRecord() });
}

// ---------------------------------------------------------- change events ---

/**
 * @typedef {Object} ViewSourceSubscriptions
 * @property {(fn: (s: SkySession) => void) => void} whenSky
 * @property {(fn: () => void) => () => boolean} onTimeChange
 * @property {(type: string, fn: () => void) => void} listen   a document event
 */

/**
 * Call `note` whenever a source of the view state reports a change: the
 * sky engine's zoom and position events, the app clock, and the map's
 * 'universe:state' event. (The rail, the detail panel and the 3-D scenes
 * change through js/commands.js, which calls noteViewStateChanged.)
 * Returns a function that stops it.
 * @param {() => void} note @param {ViewSourceSubscriptions} subs @returns {() => void}
 */
export function watchViewSources(note, subs) {
  let live = true;
  const fire = () => { if (live) note(); };
  // The engine's subscriptions cannot be removed (js/skyengine.js): they go quiet instead.
  subs.whenSky((s) => { s.onZoom(fire); s.onPosition(fire); });
  const offTime = subs.onTimeChange(fire);
  subs.listen('universe:state', fire);
  return () => { live = false; offTime(); };
}

/** @type {Set<() => void>} */
const listeners = new Set();
let watching = false;
/** Tell every listener the view state may have changed. */
export function noteViewStateChanged() {
  for (const fn of listeners) {
    try { fn(); } catch (err) { console.error('view-state listener failed:', err); }
  }
}
/**
 * Subscribe to view-state changes (the address writer does). Returns the unsubscribe.
 * @param {() => void} fn @returns {() => boolean}
 */
export function onViewStateChange(fn) {
  listeners.add(fn);
  if (!watching) {
    watching = true;
    watchViewSources(noteViewStateChanged, {
      whenSky, onTimeChange,
      listen: (type, f) => globalThis.document?.addEventListener(type, f)
    });
  }
  return () => listeners.delete(fn);
}

// --------------------------------------------------------- history entries ---

/**
 * The history entry this module writes: the full state, and the panel's
 * record so Back can show the same card again.
 * @typedef {{ nav: 1, view: ViewState, detail: DetailObject | null }} NavEntry
 */

/**
 * What to restore for a history entry (Back, Forward, or an address edited
 * in an open tab). Our own entry gives the scene, view, band, projection
 * and selection, never the clock: going back does not move time. Anything
 * else (an entry from an older version, an edited address) gives only what
 * its link says. Null when there is nothing usable.
 * @param {unknown} entry history.state @param {string} hash location.hash
 * @returns {ViewTarget | null}
 */
export function historyTarget(entry, hash) {
  const e = /** @type {Partial<NavEntry> | null} */ (entry && typeof entry === 'object' ? entry : null);
  const view = e?.nav === VIEW_SCHEMA ? validateViewState(e.view) : null;
  if (view) {
    /** @type {ViewTarget} */
    const t = { scene: view.scene };
    if (view.sky) {
      t.sky = { raDeg: view.sky.raDeg, decDeg: view.sky.decDeg, fovDeg: view.sky.fovDeg };
      t.projection = view.sky.projection;
    }
    if (view.surveyId) t.surveyId = view.surveyId;
    t.selection = view.selection
      ? (cleanDetail(e?.detail) ?? { name: view.selection.name, ra: view.selection.raDeg, dec: view.selection.decDeg })
      : null;
    return t;
  }
  const link = parseLink(hash);
  if (!link) return null;
  /** @type {ViewTarget} */
  const t = { sky: { raDeg: link.raDeg, decDeg: link.decDeg, fovDeg: link.fovDeg } };
  if (link.surveyId) t.surveyId = link.surveyId;
  if (link.projection) t.projection = link.projection;
  return t;
}

// --------------------------------------------------------------- address ---
// Browser only from here on.

/** The full address for a state (the page without its query, as always). @param {ViewState} state */
export function addressFor(state) {
  const h = encodeLink(state);
  return h ? location.origin + location.pathname + h : location.href;
}

/** @param {ViewState} state @returns {NavEntry} */
const entryFor = (state) => ({ nav: VIEW_SCHEMA, view: state, detail: cleanDetail(selectionRecord()) });

/** @type {ReturnType<typeof setTimeout> | undefined} */
let writeTimer;
/** Replace the current history entry with the view as it is now. */
export function writeAddress() {
  clearTimeout(writeTimer);
  writeTimer = undefined;
  try {
    const s = getViewState();
    history.replaceState(entryFor(s), '', addressFor(s));
  } catch (err) { /* a browser refusing (rate limit): the next write catches up */ }
}
/** Replace it once the view has been still for a moment (pans never add entries). */
export function scheduleAddressWrite() {
  clearTimeout(writeTimer);
  writeTimer = setTimeout(writeAddress, ADDRESS_DEBOUNCE_MS);
}
/** Drop a pending write: the entry it was meant for is no longer the current one. */
export function cancelAddressWrite() {
  clearTimeout(writeTimer);
  writeTimer = undefined;
}
/**
 * A deliberate navigation is starting: settle the current entry as it is
 * now, then open a new one, which follows the view from here.
 */
export function pushAddress() {
  writeAddress();
  try { history.pushState(history.state, '', location.href); } catch (err) { /* a refusal leaves one entry: as before */ }
}
/** Remove the link from the address (the one-time unstick, js/bootband.js). */
export function dropLink() {
  try { history.replaceState(null, '', location.pathname + location.search); } catch (err) { /* nothing to drop */ }
}
/** Keep the address following the view (called once, by js/app.js, with the sky). */
export function initAddress() {
  onViewStateChange(scheduleAddressWrite);
}
