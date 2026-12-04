// Project Planetarium — the command dispatcher (specification 2.2). Every
// change of view the app makes on someone's behalf goes through here as a
// typed command: search, selection, time, the image band, the projection,
// scene entry, tour flights, and Back and Forward. Each command's payload is
// checked (finite numbers, bounds, allow-listed ids) before anything runs,
// and every command answers with a result: applied, superseded (something
// newer, or the person's own hand, came first), unsupported (not possible
// here), or failed, each with a sentence a person can read.
//
// Ordering: commands run in lanes (view, selection, survey, time, scene).
// Starting a command aborts the one before it in the same lane, through an
// AbortController whose signal the work carries, so a slow answer that
// arrives after the person moved on changes nothing.
//
// The camera: a flight holds the view as 'flight' in js/cameraowner.js for
// as long as it moves, so it stops gyro tracking or playback when it starts
// and is stopped by a drag, a pinch, the wheel, the arrow keys or the zoom
// buttons. In a 3-D scene the sky is not there to move: 'unsupported'.
//
// History: a deliberate navigation (a flight, a tour, entering a 3-D scene,
// asked for by the person) opens a new history entry; everything else
// replaces the current one (js/navstate.js). Back and Forward come back here
// as `view.apply`, which restores the view through these same commands.
//
// The page work a command needs (drawing the detail panel, resolving a
// search, a tour's flight, playback, the 3-D modes) is done by the module
// that owns it, which installs it here as a port (NavPorts). This file is
// DOM-free at import, so the unit suite drives all of it with fakes.
// Owner's guide: docs/how-it-works/navigation.md.

import { skySession, skyState, whenSky } from './skysession.js';
import { setAppTime } from './clock.js';
import { acquireView, releaseView, viewOwner } from './cameraowner.js';
import { SURVEYS } from './surveys.js';
import { motionOK } from './motion.js';
import { normRa, raDecToVec, angularSepDeg } from './astro.js';
import {
  SCENES, FOV_MIN, FOV_MAX, checkUtc, cleanDetail, sceneOfOwner, getViewState, selectionRecord,
  noteViewStateChanged, pushAddress, writeAddress, cancelAddressWrite, historyTarget
} from './navstate.js';

/** @typedef {import('./types/navigation.js').Command} Command */
/** @typedef {import('./types/navigation.js').CommandResult} CommandResult */
/** @typedef {import('./types/navigation.js').CommandSource} CommandSource */
/** @typedef {import('./types/navigation.js').NavPorts} NavPorts */
/** @typedef {import('./types/navigation.js').ViewTarget} ViewTarget */
/** @typedef {import('./types/navigation.js').ViewState} ViewState */
/** @typedef {import('./types/navigation.js').TourStop} TourStop */
/** @typedef {import('./types/navigation.js').SceneId} SceneId */
/** @typedef {import('./types/navigation.js').SearchHit} SearchHit */
/** @typedef {import('./detailpanel.js').DetailObject} DetailObject */
/** @typedef {import('./skysession.js').SkySession} SkySession */
/** @typedef {import('./types/sky-engine.js').SkyEngine} SkyEngine */

/** Time-lapse speeds: 0 stops; 1 is real time; the slider's top is 0.6 day per second (js/timeui.js). */
export const PLAY_MAX = 51840;
const MAX_QUERY = 200;
const MAX_NAME = 200;
const MAX_CAPTION = 1000;
const MAX_FADE_MS = 10000;
const SEARCH_FLIGHT_MS = 1200;

// ---------------------------------------------------------------- results ---

/** @param {any} [value] @returns {CommandResult} */
const applied = (value) => (value === undefined ? { status: 'applied' } : { status: 'applied', value });
/** @param {string} reason @returns {CommandResult} */
const superseded = (reason) => ({ status: 'superseded', reason });
/** @param {string} reason @returns {CommandResult} */
const unsupported = (reason) => ({ status: 'unsupported', reason });
/** @param {string} reason @param {string} [code] @returns {CommandResult} */
const failed = (reason, code) => (code ? { status: 'failed', reason, code } : { status: 'failed', reason });

const NO_SKY = 'The sky view is not available on this device.';
const IN_3D = 'The 3-D view is open. Go back to the sky first.';
const WENT_WRONG = 'That could not be done just now.';
/** Why a lane's work stopped, by the abort reason it was given. */
const STOPPED = /** @type {Record<string, string>} */ ({
  newer: 'A newer request replaced this one.',
  manual: 'You moved the view yourself, so the flight stopped.',
  evicted: 'Another feature took over the view.',
  steered: 'Something else moved the view, so the flight stopped.'
});
const SCENE_NAMES = /** @type {Record<SceneId, string>} */ ({ sky: 'sky', 'cosmic-web': 'cosmic web 3-D view', 'universe-map': 'map of the universe' });

// ------------------------------------------------------------- validation ---

/** @param {unknown} x @returns {x is number} */
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
/** @param {unknown} x @returns {x is Record<string, any>} */
const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
/** @param {unknown} id */
const onRail = (id) => typeof id === 'string' && SURVEYS.some((s) => s.id === id);
/** @param {unknown} x */
const validRa = (x) => finite(x) && Math.abs(x) <= 1e6;
/** @param {unknown} x */
const validDec = (x) => finite(x) && Math.abs(x) <= 90;
/** @param {unknown} x */
const validFov = (x) => finite(x) && x >= FOV_MIN && x <= FOV_MAX;
/** @param {number} ra */
const wrapRa = (ra) => (ra >= 0 && ra < 360 ? ra : normRa(ra));
/** @param {unknown} s @param {number} max */
const text = (s, max) => typeof s === 'string' && s.trim().length > 0 && s.length <= max;

const SOURCES = /** @type {readonly CommandSource[]} */ (['manual', 'tour', 'url', 'system', 'assistant']);
const POSITION = 'needs a position: RA and Dec in degrees, Dec between -90 and 90';
const FIELD = `needs a field of view between ${FOV_MIN} and ${FOV_MAX} degrees`;

/**
 * @typedef {{ ok: true, type: Command['type'], payload: any, source: CommandSource } |
 *           { ok: false, result: CommandResult }} Checked
 */

/**
 * Check a command and return its payload with every value bounded, or the
 * reason it is refused. Unknown fields are dropped.
 * @param {unknown} cmd @returns {Checked}
 */
export function checkCommand(cmd) {
  /** @param {string} why @returns {Checked} */
  const no = (why) => ({ ok: false, result: failed(`This command was refused: it ${why}.`) });
  if (!isObject(cmd) || typeof cmd.type !== 'string') return no('has no type');
  const source = cmd.source ?? 'manual';
  if (!SOURCES.includes(source)) return no('names an unknown source');
  if (cmd.id !== undefined && !text(cmd.id, 100)) return no('has an unusable id');
  const p = cmd.payload;
  /** @param {any} payload @returns {Checked} */
  const ok = (payload) => ({ ok: true, type: /** @type {Command['type']} */ (cmd.type), payload, source });
  switch (cmd.type) {
    case 'sky.goto': {
      if (!isObject(p) || !validRa(p.raDeg) || !validDec(p.decDeg)) return no(POSITION);
      if (p.fovDeg !== undefined && !validFov(p.fovDeg)) return no(FIELD);
      if (p.animate !== undefined && typeof p.animate !== 'boolean') return no('says "animate" with something other than true or false');
      return ok({ raDeg: wrapRa(p.raDeg), decDeg: p.decDeg, fovDeg: p.fovDeg, animate: p.animate });
    }
    case 'sky.setProjection':
      if (!isObject(p) || (p.projection !== 'SIN' && p.projection !== 'STG')) return no('needs the projection SIN (globe) or STG (inside)');
      return ok({ projection: p.projection });
    case 'survey.select':
      if (!isObject(p) || !onRail(p.surveyId)) return no('names a band that is not on the rail');
      if (p.fadeMs !== undefined && !(finite(p.fadeMs) && p.fadeMs >= 0 && p.fadeMs <= MAX_FADE_MS)) return no(`needs a fade between 0 and ${MAX_FADE_MS} ms`);
      return ok({ surveyId: p.surveyId, fadeMs: p.fadeMs });
    case 'time.set':
      if (!isObject(p) || !('timeUtc' in p) || (p.timeUtc !== null && !checkUtc(p.timeUtc))) return no('needs a UTC time (ISO 8601 ending in Z), or none to follow real time');
      return ok({ timeUtc: p.timeUtc });
    case 'time.play':
      // The slider's top can come out a hair above the maximum in floating point.
      if (!isObject(p) || !finite(p.speed) || p.speed < 0 || p.speed > PLAY_MAX * (1 + 1e-9)) return no(`needs a speed from 0 to ${PLAY_MAX} times real time`);
      return ok({ speed: p.speed < 1 ? 0 : Math.min(PLAY_MAX, p.speed) });
    case 'search.run':
      if (!isObject(p) || !text(p.query, MAX_QUERY)) return no(`needs something to search for, up to ${MAX_QUERY} characters`);
      return ok({ query: p.query.trim() });
    case 'object.select': {
      const record = isObject(p) ? cleanDetail(p.record) : null;
      if (!record) return no('needs an object with a name and a position');
      if (p?.fovDeg !== undefined && !validFov(p.fovDeg)) return no(FIELD);
      return ok({ record, fovDeg: p?.fovDeg });
    }
    case 'object.lookup': {
      if (!isObject(p) || !validRa(p.raDeg) || !validDec(p.decDeg)) return no(POSITION);
      if (p.radiusDeg !== undefined && !(finite(p.radiusDeg) && p.radiusDeg > 0 && p.radiusDeg <= 1)) return no('needs a search radius above 0 and at most 1 degree');
      const fallback = p.fallback === undefined ? undefined : cleanDetail(p.fallback);
      if (fallback === null) return no('has an unusable record of its own');
      return ok({ raDeg: wrapRa(p.raDeg), decDeg: p.decDeg, radiusDeg: p.radiusDeg, fallback });
    }
    case 'object.close':
      if (p !== undefined && !isObject(p)) return no('takes no payload');
      return ok({});
    case 'scene.enter':
      if (!isObject(p) || !SCENES.includes(p.scene)) return no(`needs a scene: ${SCENES.join(', ')}`);
      return ok({ scene: p.scene });
    case 'tour.fly': {
      const s = isObject(p) ? p.destination : null;
      if (!isObject(s) || !text(s.name, MAX_NAME) || typeof s.caption !== 'string' || s.caption.length > MAX_CAPTION ||
          !validRa(s.raDeg) || !validDec(s.decDeg) || !validFov(s.fovDeg) ||
          !(s.surveyId === null || s.surveyId === undefined || onRail(s.surveyId))) return no('needs a destination with a name, caption, position, field of view and a band on the rail');
      return ok({ destination: /** @type {TourStop} */ ({
        name: s.name, caption: s.caption, raDeg: wrapRa(s.raDeg), decDeg: s.decDeg, fovDeg: s.fovDeg, surveyId: s.surveyId ?? null
      }) });
    }
    case 'view.apply': {
      if (!isObject(p)) return no('needs a view to go to');
      /** @type {ViewTarget} */
      const t = {};
      if (p.scene !== undefined) { if (!SCENES.includes(p.scene)) return no('names an unknown scene'); t.scene = p.scene; }
      if (p.sky !== undefined) {
        const k = p.sky;
        if (!isObject(k) || !validRa(k.raDeg) || !validDec(k.decDeg)) return no(POSITION);
        if (k.fovDeg !== undefined && k.fovDeg !== null && !validFov(k.fovDeg)) return no(FIELD);
        t.sky = { raDeg: wrapRa(k.raDeg), decDeg: k.decDeg, fovDeg: k.fovDeg ?? null };
      }
      if (p.projection !== undefined) { if (p.projection !== 'SIN' && p.projection !== 'STG') return no('names an unknown projection'); t.projection = p.projection; }
      if (p.surveyId !== undefined) { if (!onRail(p.surveyId)) return no('names a band that is not on the rail'); t.surveyId = p.surveyId; }
      if (p.selection !== undefined) {
        const sel = p.selection === null ? null : cleanDetail(p.selection);
        if (p.selection !== null && !sel) return no('names an object without a usable position');
        t.selection = sel;
      }
      return ok(t);
    }
    default:
      return { ok: false, result: unsupported(`The app has no command called "${String(cmd.type).slice(0, 40)}".`) };
  }
}

// ----------------------------------------------------------------- flight ---

/**
 * A search-style flight: the engine's own glide to the target, then the
 * zoom lands (the animations switch off: one jump). Resolves true on
 * landing, false when `signal` stops it first, which also halts the glide
 * where it is.
 * @param {SkyEngine} aladin @param {number} ra @param {number} dec @param {number} fovDeg
 * @param {{ animate?: boolean, signal?: AbortSignal }} [opts]
 * @returns {Promise<boolean>}
 */
export function flyTo(aladin, ra, dec, fovDeg, { animate = motionOK(), signal } = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(false); return; }
    if (!animate || typeof aladin.animateToRaDec !== 'function') {
      aladin.gotoRaDec(ra, dec);
      aladin.setFoV(fovDeg);
      resolve(true);
      return;
    }
    aladin.animateToRaDec(ra, dec, SEARCH_FLIGHT_MS / 1000);
    const stop = () => {
      clearTimeout(timer);
      // Re-issuing where the view is now as a plain goto ends the engine's glide.
      try { const [r, d] = aladin.getRaDec(); aladin.gotoRaDec(r, d); } catch (err) { /* engine mid-init */ }
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      // Land exactly where it was sent, as the tours' arc does: the engine's
      // glide can still be a frame short on a loaded machine, and the entry
      // recorded at landing (Back and Forward) must be the target itself.
      try { aladin.gotoRaDec(ra, dec); aladin.setFoV(fovDeg); } catch (err) { /* engine hiccup */ }
      resolve(true);
    }, SEARCH_FLIGHT_MS);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

// -------------------------------------------------------------- dispatcher ---

/**
 * One lane's current piece of work.
 * @typedef {{ signal: AbortSignal, current: () => boolean, abort: (why: string) => void }} Task
 */

/**
 * What a dispatcher needs from the app. Every field defaults to the live
 * module; the unit suite passes fakes.
 * @typedef {Object} DispatcherDeps
 * @property {() => SkySession | null} [sky]
 * @property {() => import('./skysession.js').SkyState} [skyState]
 * @property {(fn: (s: SkySession) => void) => void} [whenSky]
 * @property {() => void} [push]       open a history entry (js/navstate.js pushAddress)
 * @property {() => void} [record]     write the current entry now (js/navstate.js writeAddress)
 * @property {() => void} [notify]     the view state changed (js/navstate.js)
 * @property {typeof flyTo} [fly]
 * @property {(d: Date | null) => void} [setTime]
 * @property {() => ViewState} [state]
 * @property {() => Partial<DetailObject> | null} [selection]
 */

/**
 * Options for one dispatch, which are not part of the command.
 * @typedef {{ onNetwork?: () => void }} DispatchOptions
 *   onNetwork  search.run: called when the search goes to the network (the "Searching…" state)
 */

/**
 * Make a dispatcher. The app has one (`dispatch` below); tests make their own.
 * @param {DispatcherDeps} [deps]
 */
export function createDispatcher(deps = {}) {
  const env = {
    sky: deps.sky ?? skySession,
    skyState: deps.skyState ?? skyState,
    whenSky: deps.whenSky ?? whenSky,
    push: deps.push ?? pushAddress,
    record: deps.record ?? writeAddress,
    notify: deps.notify ?? noteViewStateChanged,
    fly: deps.fly ?? flyTo,
    setTime: deps.setTime ?? setAppTime,
    state: deps.state ?? getViewState,
    selection: deps.selection ?? selectionRecord
  };
  /** @type {NavPorts} */
  const ports = {};
  /** @type {Map<string, AbortController>} */
  const lanes = new Map();

  /** Start the next piece of work in a lane, stopping the one before. @param {string} lane @returns {Task} */
  function begin(lane) {
    lanes.get(lane)?.abort('newer');
    const ctrl = new AbortController();
    lanes.set(lane, ctrl);
    return { signal: ctrl.signal, current: () => lanes.get(lane) === ctrl && !ctrl.signal.aborted, abort: (why) => ctrl.abort(why) };
  }
  /** @param {Task} task @returns {CommandResult} */
  const stopped = (task) => superseded(STOPPED[String(task.signal.reason)] || STOPPED.steered);

  const scene = () => sceneOfOwner(viewOwner());
  /** @param {{ type: string, payload: any, source: CommandSource }} c */
  const deliberate = (c) => (c.source === 'manual' || c.source === 'tour' || c.source === 'assistant') &&
    (c.type === 'sky.goto' || c.type === 'tour.fly' || (c.type === 'scene.enter' && c.payload.scene !== 'sky'));

  /** The sky, waiting for it while it starts (only the newest wait survives). @param {Task} task @returns {Promise<SkySession | null>} */
  function skyFor(task) {
    return new Promise((resolve) => {
      env.whenSky(resolve);
      task.signal.addEventListener('abort', () => resolve(null), { once: true });
    });
  }

  /**
   * Hold the view as 'flight' while `run` moves it; let go when it lands or stops.
   * @param {Task} task @param {() => Promise<boolean>} run @returns {Promise<CommandResult>}
   */
  async function flight(task, run) {
    acquireView('flight', (why) => task.abort(why === 'manual' ? 'manual' : 'evicted'), { yields: ['pan', 'zoom'] });
    let landed = false;
    try { landed = await run(); } catch (err) { console.error('flight failed:', err); }
    if (task.current()) releaseView('flight');
    env.notify();
    // Landed: record the entry at once, not after the address's usual pause,
    // so a Back pressed right away leaves an entry that Forward restores exactly.
    if (landed && task.current()) env.record();
    if (landed) return applied();
    return task.signal.aborted ? stopped(task) : superseded(STOPPED.steered);
  }

  /** @type {Record<Command['type'], (p: any, c: { type: string, payload: any, source: CommandSource }, o: DispatchOptions) => CommandResult | Promise<CommandResult>>} */
  const handlers = {
    'sky.goto': async (p, c) => {
      if (scene() !== 'sky') return unsupported(IN_3D);
      if (env.skyState() === 'unavailable') return unsupported(NO_SKY);
      const task = begin('view');
      const s = env.sky() ?? await skyFor(task);
      if (!s) return task.signal.aborted ? stopped(task) : unsupported(NO_SKY);
      if (deliberate(c)) env.push();
      let fov = p.fovDeg;
      if (fov === undefined) { try { fov = s.aladin.getFov()[0]; } catch (err) { fov = 60; } }
      return flight(task, () => env.fly(s.aladin, p.raDeg, p.decDeg, fov, { animate: p.animate !== false && motionOK(), signal: task.signal }));
    },

    'tour.fly': async (p, c) => {
      if (scene() !== 'sky') return unsupported(IN_3D);
      if (!ports.flyTour) return unsupported(NO_SKY);
      const fly = ports.flyTour;
      const task = begin('view');
      if (deliberate(c)) env.push();
      return flight(task, () => fly(p.destination, task.signal));
    },

    'sky.setProjection': (p, c) => {
      const s = env.sky();
      if (!s) return unsupported(NO_SKY);
      s.view.setViewMode(p.projection === 'STG' ? 'inside' : 'globe', { announce: c.source === 'manual' });
      env.notify();
      return applied();
    },

    'survey.select': (p) => {
      const s = env.sky();
      if (!s) return unsupported(NO_SKY);
      begin('survey');
      if (p.fadeMs !== undefined) s.spectrum.fadeToSurvey(p.surveyId, p.fadeMs);
      else {
        const v = s.spectrum.valueForSurveyId(p.surveyId);
        if (v == null) return unsupported('That band is not on the rail.');
        s.spectrum.setValue(v, { settle: true });
      }
      env.notify();
      return applied();
    },

    'time.set': (p) => {
      begin('time');
      env.setTime(p.timeUtc === null ? null : new Date(p.timeUtc));
      env.notify();
      return applied();
    },

    'time.play': (p) => {
      if (!ports.setPlayback) return unsupported('Time-lapse is not available here.');
      begin('time');
      ports.setPlayback(p.speed);
      env.notify();
      return applied();
    },

    'search.run': async (p, c, o) => {
      if (!ports.resolveSearch) return unsupported('Search is not ready yet.');
      const task = begin('selection');
      /** @type {import('./types/navigation.js').SearchOutcome} */
      let out;
      try {
        out = await ports.resolveSearch(p.query, { onNetwork: () => { if (task.current()) o.onNetwork?.(); }, signal: task.signal });
      } catch (err) {
        out = { ok: false, code: 'unreachable', reason: "Search can't reach the name service right now. Try a suggestion or coordinates." };
      }
      if (!task.current()) return stopped(task);
      if (!out.ok) return failed(out.reason, out.code);
      const hit = out.hit;
      if (!validRa(hit.raDeg) || !validDec(hit.decDeg) || !validFov(hit.fovDeg)) return failed('The answer did not include a usable position.');
      void dispatch({ type: 'sky.goto', payload: { raDeg: hit.raDeg, decDeg: hit.decDeg, fovDeg: hit.fovDeg }, source: c.source });
      const record = hit.record ? cleanDetail(hit.record) : null;
      if (record && ports.showObject) ports.showObject(record);
      env.notify();
      return applied(hit);
    },

    'object.select': (p, c) => {
      if (!ports.showObject) return unsupported('The detail panel is not available.');
      begin('selection');
      if (p.fovDeg !== undefined) void dispatch({ type: 'sky.goto', payload: { raDeg: p.record.ra, decDeg: p.record.dec, fovDeg: p.fovDeg }, source: c.source });
      ports.showObject(p.record);
      env.notify();
      return applied();
    },

    'object.lookup': async (p) => {
      if (!ports.lookupObject || !ports.showObject) return unsupported('Object details are not available here.');
      const lookup = ports.lookupObject, show = ports.showObject;
      const task = begin('selection');
      ports.showObjectLoading?.();
      /** @type {import('./types/navigation.js').LookupOutcome} */
      let out;
      try { out = await lookup({ raDeg: p.raDeg, decDeg: p.decDeg, radiusDeg: p.radiusDeg, fallback: p.fallback }, { signal: task.signal }); }
      catch (err) { out = { ok: false, reason: 'No details are available for that object right now.' }; }
      if (!task.current()) return stopped(task);
      const record = out.ok ? cleanDetail(out.record) : null;
      if (record) { show(record); env.notify(); return applied(record); }
      ports.closeObject?.();
      env.notify();
      return failed(out.ok ? 'No details are available for that object right now.' : out.reason);
    },

    'object.close': () => {
      begin('selection');
      ports.closeObject?.();
      env.notify();
      return applied();
    },

    'scene.enter': async (p, c) => {
      if (!ports.enterScene || !ports.sceneAvailable) return unsupported('The 3-D views are not available here.');
      if (p.scene !== 'sky' && !ports.sceneAvailable(p.scene)) return unsupported(`The ${SCENE_NAMES[/** @type {SceneId} */ (p.scene)]} is not available in this version.`);
      const enter = ports.enterScene;
      const task = begin('scene');
      if (deliberate(c)) env.push();
      let ok = false;
      try { ok = await enter(p.scene); } catch (err) { ok = false; }
      if (!task.current()) return stopped(task);
      env.notify();
      return ok ? applied() : failed(`The ${SCENE_NAMES[/** @type {SceneId} */ (p.scene)]} could not be opened.`);
    },

    'view.apply': async (/** @type {ViewTarget} */ t, c) => {
      /** @type {CommandResult[]} */
      const results = [];
      const source = c.source;
      if (t.scene && t.scene !== scene()) results.push(await dispatch({ type: 'scene.enter', payload: { scene: t.scene }, source }));
      if (scene() === 'sky' && env.sky()) {
        const now = env.state();
        if (t.projection && now.sky && t.projection !== now.sky.projection) {
          results.push(await dispatch({ type: 'sky.setProjection', payload: { projection: t.projection }, source }));
        }
        if (t.surveyId && t.surveyId !== now.surveyId) results.push(await dispatch({ type: 'survey.select', payload: { surveyId: t.surveyId }, source }));
        if (t.selection !== undefined) {
          const cur = env.selection();
          if (t.selection === null) { if (cur) results.push(await dispatch({ type: 'object.close', source })); }
          else if (!sameObject(cur, t.selection)) results.push(await dispatch({ type: 'object.select', payload: { record: t.selection }, source }));
        }
        if (t.sky && (!now.sky || moved(now.sky, t.sky))) {
          /** @type {{ raDeg: number, decDeg: number, fovDeg?: number }} */
          const to = { raDeg: t.sky.raDeg, decDeg: t.sky.decDeg };
          if (t.sky.fovDeg != null) to.fovDeg = t.sky.fovDeg;
          results.push(await dispatch({ type: 'sky.goto', payload: to, source }));
        }
      }
      return results.find((r) => r.status !== 'applied') ?? applied();
    }
  };

  /**
   * Run one command. Its checks and its first, synchronous part (drawing
   * the panel, starting a flight) happen before this returns; the promise
   * settles with the result.
   * @param {Command} command @param {DispatchOptions} [options] @returns {Promise<CommandResult>}
   */
  function dispatch(command, options = {}) {
    const c = checkCommand(command);
    if (!c.ok) return Promise.resolve(c.result);
    try {
      return Promise.resolve(handlers[c.type](c.payload, c, options)).catch((err) => {
        console.error(`command ${c.type} failed:`, err);
        return failed(WENT_WRONG);
      });
    } catch (err) {
      console.error(`command ${c.type} failed:`, err);
      return Promise.resolve(failed(WENT_WRONG));
    }
  }

  return {
    dispatch,
    /** Install the page work a module owns (each owner once, at its init). @param {NavPorts} p */
    installPorts: (p) => { Object.assign(ports, p); }
  };
}

/** @param {Partial<DetailObject> | null} a @param {DetailObject} b */
function sameObject(a, b) {
  return !!a && a.name === b.name && finite(a.ra) && finite(a.dec) &&
    angularSepDeg(raDecToVec(a.ra, a.dec), raDecToVec(b.ra, b.dec)) < 1e-4;
}

/** Whether the sky must move to reach `to` (a link's precision is 1e-5 degree). @param {import('./types/navigation.js').SkyView} from @param {{ raDeg: number, decDeg: number, fovDeg?: number | null }} to */
function moved(from, to) {
  if (angularSepDeg(raDecToVec(from.raDeg, from.decDeg), raDecToVec(to.raDeg, to.decDeg)) > 2e-5) return true;
  return to.fovDeg != null && Math.abs(from.fovDeg / to.fovDeg - 1) > 2e-3;
}

// ---------------------------------------------------------- the app's own ---

const app = createDispatcher();
/** The app's dispatcher. @type {(command: Command, options?: DispatchOptions) => Promise<CommandResult>} */
export const dispatch = app.dispatch;
/** @type {(p: NavPorts) => void} */
export const installPorts = app.installPorts;

/**
 * Back, Forward, or an address edited in the open tab: restore that entry's
 * view through the dispatcher (called once, by js/app.js, with the sky).
 */
export function listenToHistory() {
  addEventListener('popstate', (e) => {
    cancelAddressWrite();   // a pending write was for the entry just left
    const target = historyTarget(e.state, location.hash);
    if (target) void dispatch({ type: 'view.apply', payload: target, source: 'url' });
  });
}
