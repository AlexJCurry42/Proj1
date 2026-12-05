// Map of the universe: the mode. Entering and leaving, the chrome that
// belongs to the mode itself, the render loop, and the life of the GPU
// session. What is IN the map is scene.js; how it is drawn is gl.js.
//
// This is the successor of js/cosmos3d.js and keeps what that mode got
// right, by the same means: the view arbiter (js/cameraowner.js) so that
// time playback and gyro tracking stop underneath it; sky-only controls
// hidden by CSS and made inert; the layer dock hidden (owner decision) and given
// back; a legend that opens on entry and stays until the person puts it
// away; "Back to the sky" taking focus; Escape deferring to an open dialog;
// a render loop that sleeps when nothing changes; and a release of every
// GPU object a few seconds after leaving, because this context lives beside
// the sky engine's own on phones where memory is tight.
//
// It shares cosmos3d.js's DOM ids and its body class on purpose, so the
// stylesheet (canvas, buttons, legend, hidden sky controls, red-light
// filter) applies unchanged. The two modules therefore never run in one
// page: the development switch in js/layersdock.js loads this one INSTEAD
// of cosmos3d.js, and at the release cut cosmos3d.js is removed.
//
// HOW THE APP SWITCHES BETWEEN THE SKY AND THE MAP (the contract for the
// interface stream; docs/universe/ENGINE-CONTRACTS.md 7):
//   setUniverseMap(true | false, handoff?)   enter or leave; resolves true if the map is in the asked state.
//                                  On entry, `handoff` (what the sky shows: js/universe/camera.js)
//                                  places the camera; without it a later entry resumes the view.
//   universeHandback()             where the sky should land after the last exit (camera.js landingPlan)
//   universeState()                'off' | 'on'
//   showView('whole' | 'earth')    the opening view, and the dive to Earth
//   document event 'universe:state', detail { state, reason }
//   document event 'universe:dissolve', detail { to: 'map'|'sky', phase: 'mid'|'end' }: every entry
//                                  and exit cross-fades the two views (lift-off and landing, JOURNEY 4);
//                                  the view label turns at 'mid'
// Any control anywhere in the app may call the functions (after a dynamic
// import: this module is lazy and must stay out of the boot graph) and
// keeps itself in step by listening for the event, which also fires when
// the map is left from the inside (Escape, eviction, a lost context).

import { showToast } from '../toast.js';
import { makeDismissable } from '../gestures.js';
import { acquireView, releaseView } from '../cameraowner.js';
import { appNow, onTimeChange } from '../clock.js';
import { computeSunPosition } from '../planets.js';
import { raDecToVec } from '../astro.js';
import { cachedObserver } from '../observer.js';
import { createRenderer } from './gl.js';
import { createCamera, createNavigator, project, sizePx, metresPerPx, VIEWS, openingPlan, poseFor, openingLine, landingPlan, earthButton, atEarthView, diveTarget, flyHereShown } from './camera.js';
import { createScene, POINT_LAYERS, SCENE_JSON_LAYERS, SCENE_OTHER_LAYERS, SCENE_APPROACH_LAYERS, SPACECRAFT } from './scene.js';
import { detectTier, lowerTier, createGovernor, refineWanted, BUDGETS } from './tiers.js';
import { AU_M, EARTH_RADIUS_M } from './units.js';
import { META_URL, readMeta, planFiles, createLoadSession, isMilkyWayRegionJob, tileSources, WEB_FILL, WEB_REAL } from './data.js';
import { milkyWayFade } from './galaxymodel.js';
import { latticeOf } from './layer.js';
import { createFetchLoader } from './loader.js';
import { createDecodePool, decodeWorkersAlive } from './decodepool.js';
import { attachInput } from './input.js';
import { createMarkerOverlay, markersFromEnvelope, FIXED_MARKERS } from './markers.js';
import { readoutLines, distanceText, createCosmology, SCALE_RUNGS, nearestRung, objectCard } from './scale.js';
import { motionOK } from '../motion.js';
import { SOLAR_SYSTEM_ACCURACY } from './solarsystem.js';
import { skyMapDissolve } from './handover.js';
import { bodyById, SURFACE_VIEWS } from './bodies.js';

/** The event every entry control listens for. detail: { state: 'off'|'on', reason }. */
export const UNIVERSE_STATE_EVENT = 'universe:state';
/**
 * The dissolve between the sky and the map (handover.js skyMapDissolve).
 * detail: { to: 'map'|'sky', phase: 'mid'|'end' }: 'mid' when the view label
 * turns, 'end' when the dissolve is over (both in the switch's own task when
 * it is instant).
 */
export const UNIVERSE_DISSOLVE_EVENT = 'universe:dissolve';

// How long the GPU session outlives an exit: long enough that "back to the
// sky, one more look" is instant, short enough that a finished visit does
// not hold GPU memory beside the sky engine's context.
let releaseGraceMs = 15000;
// Controls that only act on the hidden sky carry data-sky-only in
// index.html: that attribute is the one list. The stylesheet hides them
// (body.cosmos-on [data-sky-only]); making them inert takes them out of the
// tab order and the accessibility tree too, as js/cosmos3d.js does.
const SKY_ONLY = '[data-sky-only]';
// Keyboard steps, until the navigation stream's input module takes the keys
// over: one press turns the view 3 degrees or zooms by half again.
const KEY_ORBIT_RAD = 3 * Math.PI / 180;
const KEY_ZOOM_FACTOR = 1.5;
// Frames further apart than this are not one interaction (a tab hidden mid-drag): the governor is
// not told about them. A run's end already resets the clock (frame()), so this only has to be well
// above the slowest real frame: a software-rendered device takes 250 ms and more per frame, and it
// is the device the governor exists for (at 250 ms it heard nothing and never lowered the budget).
const GOVERNOR_GAP_MS = 1000;
// JSON layers drawn as named markers, and the order their files load in
// after the web (DATA-DESIGN A7, U6).
const MARKER_LAYERS = ['landmarks', 'structures', 'clusters'];

// ---- module state (one instance ever) ----
let active = false;
// Chrome: built once, tiny, kept.
let sliceBtn = null, realOnlyBtn = null;
let legend = null, exitBtn = null, infoBtn = null, homeBtn = null, readout = null, simulatedNote = null, dataNote = null, solarNote = null;
let webNote = null, galaxyNote = null;
// The card of a tapped thing (decision 17): its panel, its parts, what it is about, and the marker it was opened from by key.
let card = null, cardTitle = null, cardBody = null, cardSky = null, cardFly = null;
// The card's lines about how its body is drawn (scene.cardNotes), and its switch of what the globe shows (Venus).
let cardNotesEl = null, cardViews = null;
/** What a body's globe shows (scene.surfaceSwitch: Venus's clouds or radar surface), by body id, kept across GPU sessions. @type {Map<string, string>} */
const surfaceViews = new Map();
/** The card's thing, where it is, and the view its flight ends on ("Fly here" flies there again). @type {{id: string, posM: number[], to: {focus: number[], logD: number}} | null} */
let cardOf = null;
/** @type {HTMLElement | null} */
let cardOpener = null;
/** A tapped body is framed at this many of its LARGEST radii (the camera's own limit is 1.15 of them: camera.js focusLimit). */
const CARD_FRAME_RADII = 5;
// The scale ladder (decision 19): its panel, its rung buttons by id, the gold dot.
let ladder = null, ladderMarker = null, ladderCurrent = '';
/** @type {Map<string, HTMLButtonElement>} */
const rungButtons = new Map();
/** The fill has loaded; "Real data only" is on (then nothing simulated is drawn or explained). */
let fillReady = false, realOnly = false;
// The GPU session: built per visit, released after the grace period.
let canvas = null, renderer = null, scene = null, governor = null, input = null, marks = null, load = null, pool = null;
let cosmology = null;             // from meta.json's distance_table, once loaded
let tier = null;                 // chosen on first entry; a lost context lowers it once
let rebuiltLower = false;
/** @type {'auto'|'rgba8'} the light buffer's format: 'rgba8' forces the fallback (setLightFormat, a test lever) */
let lightFormat = 'auto';
let slice = false;   // the "Slice" switch, kept across GPU sessions (realOnly is above)
let releaseTimer = null;
const releasedCanvases = new WeakSet();   // a release we asked for is not a failure
// The camera outlives the GPU session: a later entry resumes the view.
const camera = createCamera(VIEWS.whole);
// The map's one flight path (camera.js createNavigator): the ladder flies with it. Any input stops it where it is.
const flights = createNavigator(camera, { animate: motionOK });
let sunM = [0, 0, 0];            // the Sun from Earth at the app clock, metres
let stopClock = null;
let raf = null, dirty = false, lastFs = null, lastViewKey = '';
let madeInert = [];
// The hand-over with the sky (camera.js): the things the map knows, by
// marker source; their other names, by id; how this visit opened, and the
// camera pose it opened at (the readout's opening line lasts while the view
// is still that pose); where the sky should land after the last exit.
/** @type {Map<string, readonly import('./markers.js').Marker[]>} */
const objectSets = new Map();
/** @type {Map<string, string[]>} */
const otherNames = new Map();
/** The cards' facts from the JSON layers' items, by id (kind, measured redshift, how the distance was found, which surveys, size). @type {Map<string, any>} */
const itemInfo = new Map();
/** meta.json's accuracy line per layer, once it has loaded. @type {Record<string, string> | null} */
let metaAccuracy = null;
/** meta.json itself, once it has loaded: its files' credits and its constants give the card's "Measured by" and size lines. @type {any} */
let metaManifest = null;
/** @type {import('./camera.js').SkyHandoff | null} */
let openedFrom = null;
/** @type {import('./camera.js').OpeningPlan | null} */
let opened = null;
let openedKey = '', dataSettled = false;
/** @type {ReturnType<typeof landingPlan> | null} */
let handback = null;
const stats = { frames: 0, releases: 0, contextsLost: 0, markers: 0 };
/** @type {{to: 'map'|'sky', start: number, mid: boolean, raf: number | null} | null} the dissolve under way */
let dissolve = null;
let dissolveNow = () => performance.now();   // its clock: a test lever (setDissolveClock)

function announce(state, reason) {
  document.dispatchEvent(new CustomEvent(UNIVERSE_STATE_EVENT, { detail: { state, reason } }));
}

// ---- legend ----
// Opens on entry and stays until the person closes it or starts exploring:
// reading it must never race a timer. Once put away it stays away on later
// entries this session; the legend control brings it back, and a legend
// asked for that way stays until it is closed again.
let legendSeen = false, legendPinned = false;
const legendOpen = () => !!legend && legend.style.display === 'block';
function setLegend(open, pinned = false) {
  // The legend and a card share the bottom of a phone: one at a time.
  if (open) closeCard();
  legend.style.display = open ? 'block' : 'none';
  legendPinned = open && pinned;
  infoBtn.setAttribute('aria-expanded', String(open));
  // On a narrow screen the open legend fills the space the scale ladder uses: the ladder steps aside until it closes (style.css).
  document.body.classList.toggle('universe-legend-open', open);
}
function hideLegend() {
  setLegend(false);
  legendSeen = true;
}
/** The person has started moving the map: an automatically opened legend steps aside. */
function noteExploring() {
  if (legendOpen() && !legendPinned) hideLegend();
}

const ICON_X = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><line x1="7" y1="7" x2="17" y2="17"/><line x1="17" y1="7" x2="7" y2="17"/></svg>';
const ICON_LEGEND = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6.5" cy="8" r="1.6" fill="currentColor"/><line x1="10.5" y1="8" x2="19" y2="8"/><circle cx="6.5" cy="16" r="1.6" fill="currentColor"/><line x1="10.5" y1="16" x2="19" y2="16"/></svg>';

// A toggle button for one of the web's switches: aria-pressed carries its state.
/** @param {string} label @param {string} title @param {(on: boolean) => void} set */
function switchButton(label, title, set) {
  const b = Object.assign(document.createElement('button'), { className: 'glass-btn', textContent: label, title });
  b.setAttribute('aria-pressed', 'false');
  Object.assign(b.style, { width: 'auto', height: '30px', padding: '0 12px', marginRight: '8px', fontSize: '12px', display: 'inline-flex' });
  b.addEventListener('click', () => set(b.getAttribute('aria-pressed') !== 'true'));
  return b;
}

function buildChrome() {
  if (legend) return;
  const el = (tag, props, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const close = el('button', { className: 'legend-close', innerHTML: ICON_X });
  close.setAttribute('aria-label', 'Close the map legend');
  close.addEventListener('click', hideLegend);
  // The legend's content is the interface stream's (legend.js). Until it
  // lands, this says only what is true of the map as it stands.
  legend = el('div', { id: 'cosmos-legend', className: 'glass-panel' },
    el('strong', { textContent: 'Map of the universe' }),
    el('p', { textContent: 'Earth is at the centre and every distance is to scale; up is the north celestial pole.' }),
    // D6 and the owner's decision 34: what is measured, what is modelled.
    webNote = el('p', { className: 'cosmos-key', textContent: 'Each galaxy or quasar of the web is a real one: its direction and redshift are measured, and its distance is computed from the redshift with the Planck 2018 cosmology. The glowing sphere, 46 billion light-years away, is the calculated limit of what light has had time to reach us: a model, not a wall and not the edge of the data. Just inside it, the afterglow of the Big Bang.' }),
    simulatedNote = el('p', { className: 'cosmos-key', hidden: true,
      textContent: 'Grey-violet points are simulated: what the standard cosmological model predicts where no survey has looked. Not real galaxies.' }),
    // Shown while the Solar System is in view: what its positions are worth.
    solarNote = el('p', { className: 'cosmos-key', hidden: true, textContent: SOLAR_SYSTEM_ACCURACY }),
    // Shown while a galaxy model is loaded and in view: what is real, what is modelled, what is simulated.
    galaxyNote = el('p', { className: 'cosmos-key', hidden: true }),
    dataNote = el('p', { className: 'cosmos-hint', hidden: true }),
    // The web's two switches (ENGINE-DESIGN 5.4). Here until the map menu (decision 10) exists to hold them.
    el('div', { className: 'universe-switches' }, sliceBtn = switchButton('Slice', 'Thin the view to a slice through the centre, to read walls and filaments', universeSetSlice),
      realOnlyBtn = switchButton('Real data only', 'Hide the simulated points', universeSetRealOnly)),
    el('p', { className: 'cosmos-credit', textContent: 'In development. Drag to turn, pinch or scroll to zoom; arrow keys and + and − work too.' }),
    close);
  legend.setAttribute('role', 'region');
  legend.setAttribute('aria-label', 'About this map');
  makeDismissable(legend, hideLegend);
  exitBtn = el('button', { id: 'cosmos-exit', className: 'glass-btn', textContent: 'Back to the sky' });
  exitBtn.addEventListener('click', () => exit('user'));
  infoBtn = el('button', { id: 'cosmos-info', className: 'glass-btn', title: 'About this map', innerHTML: ICON_LEGEND });
  infoBtn.setAttribute('aria-label', 'Map legend: what am I looking at?');
  infoBtn.setAttribute('aria-controls', 'cosmos-legend');
  infoBtn.setAttribute('aria-expanded', 'false');
  infoBtn.addEventListener('click', () => { if (legendOpen()) hideLegend(); else setLegend(true, true); });
  // The always-visible Earth button (decision 5): "Dive to Earth" from
  // anywhere, "Land" once at the Earth view (JOURNEY 4; camera.js earthButton).
  homeBtn = el('button', { id: 'universe-home', type: 'button', className: 'glass-btn' });
  Object.assign(homeBtn.style, { display: 'none', position: 'fixed', zIndex: '46', width: 'auto', height: '36px', padding: '0 14px',
    fontSize: '13px', fontWeight: '600', left: 'calc(12px + var(--safe-left))', bottom: 'calc(12px + var(--safe-bottom))' });
  homeBtn.addEventListener('click', onEarthButton);
  showEarthButton(camera.view());
  readout = el('div', { id: 'universe-readout', className: 'glass-panel' });
  // Below the switch and the view label under it ("3D map", js/mapentry.js).
  readout.setAttribute('role', 'status');
  Object.assign(readout.style, { display: 'none', position: 'fixed', zIndex: '46', top: 'calc(86px + var(--safe-top))', left: 'calc(12px + var(--safe-left))',
    padding: '6px 10px', fontSize: '12px', lineHeight: '1.45', maxWidth: 'calc(100vw - 24px)', pointerEvents: 'none' });
  buildLadder();
  buildCard();
  document.body.append(legend, infoBtn, exitBtn, homeBtn, readout, ladder, card);
}

// ---- the card (decision 17) ----
// A tap on a named thing (or Enter on its name) flies there and opens its
// card: what it is, how far from Earth, whether its place is measured,
// modelled or simulated (scale.js objectCard), and "See it in the sky",
// which leaves the map and lands the sky on it through the hand-over. A tap
// on empty space closes it; so does Escape, before a second one leaves.
function buildCard() {
  card = Object.assign(document.createElement('section'), { id: 'universe-card', className: 'glass-panel', tabIndex: -1 });
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'false');
  card.setAttribute('aria-labelledby', 'universe-card-title');
  card.setAttribute('aria-describedby', 'universe-card-body');
  cardTitle = Object.assign(document.createElement('h2'), { id: 'universe-card-title' });
  cardBody = Object.assign(document.createElement('div'), { id: 'universe-card-body' });
  cardSky = Object.assign(document.createElement('button'), { type: 'button', className: 'glass-btn card-sky', textContent: 'See it in the sky' });
  cardSky.addEventListener('click', seeInSky);
  // "Fly here" (ENGINE-DESIGN 6.4): back to the thing once the view has left it; hidden while there.
  cardFly = Object.assign(document.createElement('button'), { type: 'button', className: 'glass-btn card-fly', textContent: 'Fly here', hidden: true });
  cardFly.addEventListener('click', flyHere);
  const close = Object.assign(document.createElement('button'), { type: 'button', className: 'legend-close', innerHTML: ICON_X });
  close.setAttribute('aria-label', 'Close the card');
  close.addEventListener('click', () => closeCard());
  const actions = Object.assign(document.createElement('div'), { className: 'card-actions' });
  actions.append(cardFly, cardSky);
  // What the globe shows (Venus: "Clouds" / "Surface (radar)"), for a body the scene offers it for (showSurfaceSwitch).
  cardViews = Object.assign(document.createElement('div'), { className: 'card-views', hidden: true });
  cardViews.setAttribute('role', 'group');
  cardViews.style.marginTop = '8px';
  card.append(cardTitle, cardBody, cardViews, actions, close);
  makeDismissable(card, () => closeCard());
}

const cardOpen = () => !!card && card.style.display === 'block';

/** The card's lines about how its body is drawn, as the scene says now. @param {string} markerId */
function showCardNotes(markerId) {
  if (!cardNotesEl) return;
  cardNotesEl.replaceChildren(...(scene?.cardNotes(markerId) ?? []).map((t) => Object.assign(document.createElement('p'), { textContent: t, className: 'card-accuracy' })));
}

/**
 * The card's switch of what a body's globe shows (scene.surfaceSwitch: Venus's "Clouds" / "Surface (radar)"): a group of
 * toggle buttons, the one shown pressed (aria-pressed); hidden for any other body. Focus stays on the button used.
 * @param {string} markerId @param {string} [name]
 */
function showSurfaceSwitch(markerId, name) {
  if (!cardViews) return;
  const sw = markerId.startsWith('body:') ? scene?.surfaceSwitch(markerId) ?? null : null;
  const focused = cardViews.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset.view : null;
  cardViews.hidden = !sw;
  if (!sw) { cardViews.replaceChildren(); return; }
  const id = markerId.slice(5);
  if (name) cardViews.setAttribute('aria-label', `What ${name}'s globe shows`);
  const label = Object.assign(document.createElement('span'), { textContent: 'Globe: ', className: 'card-views-label' });
  Object.assign(label.style, { fontSize: '12px', marginRight: '6px' });
  label.setAttribute('aria-hidden', 'true');
  const buttons = sw.options.map((o) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'glass-btn card-view', textContent: o.label });
    b.dataset.view = o.id;
    b.setAttribute('aria-pressed', String(o.id === sw.current));
    Object.assign(b.style, { width: 'auto', height: '30px', padding: '0 12px', marginRight: '8px', fontSize: '12px', display: 'inline-flex' });
    b.addEventListener('click', () => universeSetSurfaceView(id, o.id));
    return b;
  });
  cardViews.replaceChildren(label, ...buttons);
  if (focused) buttons.find((b) => b.dataset.view === focused)?.focus({ preventScroll: true });
}

/**
 * Show one of a body's views (bodies.js SURFACE_VIEWS; Venus: 'clouds' or 'surface'): the card's switch, and a test lever.
 * Kept across GPU sessions and card openings. False for a body or view the scene does not have.
 * @param {string} bodyId @param {string} view
 */
export function universeSetSurfaceView(bodyId, view) {
  if (!SURFACE_VIEWS[bodyId]?.options.some((o) => o.id === view) || (scene && !scene.setSurfaceView(bodyId, view))) return false;
  surfaceViews.set(bodyId, view);
  if (cardOpen() && cardOf?.id === `body:${bodyId}`) { showCardNotes(cardOf.id); showSurfaceSwitch(cardOf.id); }
  renderer?.touch();
  invalidate();
  return true;
}

/** Open the card of a marker and fly to it with the map's one flight path. @param {import('./markers.js').Marker} marker */
function openCard(marker) {
  if (!active) return;
  const o = marker.origin === 'geocentre' ? [0, 0, 0] : sunM;
  const posM = [o[0] + marker.posM[0], o[1] + marker.posM[1], o[2] + marker.posM[2]];
  const c = objectCard(marker, itemInfo.get(marker.id) ?? null, { posM, cosmology, accuracy: metaAccuracy, manifest: metaManifest });
  if (legendOpen()) hideLegend();
  const active0 = document.activeElement;
  cardOpener = active0 instanceof HTMLElement && active0.closest('#universe-marks') ? active0 : null;
  cardTitle.textContent = c.title;
  const line = (/** @type {string} */ text, /** @type {string} */ cls) => Object.assign(document.createElement('p'), { textContent: text, className: cls });
  const status = line(c.statusLine, 'card-status');
  status.dataset.status = c.status;
  cardBody.replaceChildren(line(c.what, 'card-what'), ...c.distance.map((t) => line(t, 'card-distance')),
    ...(c.redshift ? [line(c.redshift, 'card-distance')] : []), ...(c.size ? [line(c.size, 'card-size')] : []),
    ...(c.measuredBy ? [line(c.measuredBy, 'card-measured-by')] : []),
    status, ...(c.accuracy ? [line(c.accuracy, 'card-accuracy')] : []));
  cardNotesEl = Object.assign(document.createElement('div'), { className: 'card-notes' });
  cardBody.append(cardNotesEl);
  showCardNotes(marker.id);
  showSurfaceSwitch(marker.id, marker.name);
  cardSky.hidden = !c.inSky;
  card.style.transform = '';
  card.style.opacity = '';
  card.style.display = 'block';
  document.body.classList.add('universe-card-open');
  const radiusM = largestRadiusM(marker);
  flights.flyTo({ focus: posM, ...(radiusM ? { logD: Math.log10(radiusM * CARD_FRAME_RADII) } : {}) });
  // The view the flight ends on, as the navigator holds it (with Animations off it is already there).
  const to = flights.target() ?? camera.view();
  cardOf = { id: marker.id, posM, to: { focus: [...(to.focus ?? posM)], logD: to.logD ?? camera.view().logD } };
  showFlyHere(camera.view());
  invalidate();
  card.focus({ preventScroll: true });
}

/** "Fly here" while the camera is away from the card's view (camera.js flyHereShown); each drawn frame asks. @param {import('../types/map-engine.js').View} view */
function showFlyHere(view) {
  const shown = cardOpen() && flyHereShown(view, cardOf?.to ?? null, flights.target());
  if (cardFly.hidden !== !shown) {
    // Focus on the button as it goes stays in the card.
    if (!shown && document.activeElement === cardFly) card.focus({ preventScroll: true });
    cardFly.hidden = !shown;
  }
}

/** "Fly here": the card's own flight again, from wherever the camera now is. */
function flyHere() {
  if (!cardOf || !active) return;
  noteExploring();
  flights.flyTo(cardOf.to);
  showFlyHere(camera.view());
  invalidate();
}

/** Close the card; focus that was in it goes back to the name it was opened from. */
function closeCard() {
  if (!cardOpen()) return;
  const hadFocus = card.contains(document.activeElement);
  card.style.display = 'none';
  document.body.classList.remove('universe-card-open');
  cardOf = null;
  if (hadFocus) {
    if (cardOpener?.isConnected && cardOpener.style.display !== 'none') cardOpener.focus({ preventScroll: true });
    else /** @type {HTMLElement} */ (document.activeElement)?.blur?.();
  }
  cardOpener = null;
}

/** "See it in the sky": centre the map on the thing (the flight ends there) and leave; the hand-over lands the sky on it. */
function seeInSky() {
  if (!cardOf) return;
  const { posM } = cardOf;
  closeCard();
  flights.stop();
  camera.set({ focus: posM });
  exit('user');
}

/** A tap on the canvas: the named thing under it opens its card; empty space closes the card. @param {number} x @param {number} y */
function onTap(x, y) {
  if (!active || !lastFs || !marks) return;
  const hit = marks.pick(lastFs, x, y);
  if (hit) openCard(hit);
  else closeCard();
}

/**
 * A marker's largest radius: a Solar System body's equatorial radius (globes are drawn flattened, and the
 * equatorial radius is their unit; the marker carries the mean), else the marker's own. 0: none.
 * @param {{id: string, radiusM?: number}} marker
 */
function largestRadiusM(marker) {
  const b = bodyById(marker.id === 'home:earth' ? 'earth' : marker.id.replace(/^body:/, ''));
  return b && (marker.id === 'home:earth' || marker.id.startsWith('body:')) ? b.equatorialRadiusKm * 1000 : marker.radiusM ?? 0;
}

/**
 * The bodies the camera keeps its distance from, where they are now (camera.js focusLimit): Earth, and the
 * body markers at the app clock (the Sun alone before the scene is up), each with its largest radius.
 * @param {readonly import('./markers.js').Marker[]} markers
 * @returns {import('./camera.js').FocusBody[]}
 */
function focusBodies(markers) {
  /** @type {import('./camera.js').FocusBody[]} */
  const out = [{ id: 'earth', posM: [0, 0, 0], radiusM: largestRadiusM({ id: 'home:earth' }) }];
  for (const m of markers) {
    if (!m.id.startsWith('body:')) continue;
    const o = m.origin === 'geocentre' ? [0, 0, 0] : sunM;
    out.push({ id: m.id.slice(5), posM: [o[0] + m.posM[0], o[1] + m.posM[1], o[2] + m.posM[2]], radiusM: largestRadiusM(m) });
  }
  if (!out.some((b) => b.id === 'sun')) out.push({ id: 'sun', posM: [...sunM], radiusM: largestRadiusM({ id: 'body:sun' }) });
  return out;
}

// ---- the scale ladder ----
// The owner's seven scales (scale.js SCALE_RUNGS), the farthest at the top.
// One tap is one flight to that rung's distance, focus Earth (JOURNEY 4,
// "Ladder."); "Earth's surface" flies to the Earth view and lands in the
// sky. The rung nearest the live zoom is marked as the camera moves, by
// flight, pinch, wheel or keys (frame() calls showLadder).
function buildLadder() {
  const list = document.createElement('ol');
  for (const rung of [...SCALE_RUNGS].reverse()) {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'ladder-rung', textContent: rung.name });
    b.dataset.rung = rung.id;
    b.title = rung.lands ? 'Fly down to Earth and land in the sky' : `Fly to the ${rung.name} scale`;
    b.addEventListener('click', () => flyToRung(rung));
    rungButtons.set(rung.id, b);
    const li = document.createElement('li');
    li.append(b);
    list.append(li);
  }
  ladderMarker = Object.assign(document.createElement('span'), { className: 'ladder-marker' });
  ladderMarker.setAttribute('aria-hidden', 'true');
  const track = Object.assign(document.createElement('div'), { className: 'ladder-track' });
  track.append(list, ladderMarker);
  ladder = Object.assign(document.createElement('nav'), { id: 'universe-ladder', className: 'glass-panel' });
  ladder.setAttribute('aria-label', 'Scale ladder: fly to a scale');
  ladder.append(track);
}

/** @param {typeof SCALE_RUNGS[number]} rung */
function flyToRung(rung) {
  noteExploring();
  // A rung with a side of view turns to it on the way (the Milky Way's: from above the disc, scale.js).
  const side = 'yaw' in rung ? { yaw: rung.yaw, pitch: rung.pitch } : {};
  const { done } = flights.flyTo({ focus: VIEWS.earth.focus, logD: rung.logD, ...side });
  invalidate();
  if (rung.lands) void done.then((arrived) => { if (arrived && active) exit('user'); });
}

/** One rung nearer (-1) or farther (+1) than the current one, or than the rung being flown to. @param {number} by */
function stepRung(by) {
  const at = flights.target()?.logD ?? camera.view().logD;
  const i = SCALE_RUNGS.indexOf(nearestRung(at)) + by;
  if (i >= 0 && i < SCALE_RUNGS.length) flyToRung(SCALE_RUNGS[i]);
}

/** Mark the rung nearest the camera's distance and move the gold dot to it. @param {number} logD */
function showLadder(logD) {
  const current = nearestRung(logD).id;
  if (current !== ladderCurrent) {
    rungButtons.get(ladderCurrent)?.removeAttribute('aria-current');
    rungButtons.get(current)?.setAttribute('aria-current', 'true');
    ladderCurrent = current;
  }
  // Rung k (0: Earth's surface) is drawn k places up from the bottom; between rungs the dot moves in log distance.
  const r = SCALE_RUNGS;
  let pos = 0;
  if (logD >= r[r.length - 1].logD) pos = r.length - 1;
  else if (logD > r[0].logD) {
    const k = r.findIndex((x) => x.logD > logD) - 1;
    pos = k + (logD - r[k].logD) / (r[k + 1].logD - r[k].logD);
  }
  // In rows from the top, for the stylesheet (it places the dot whether or not the ladder is on screen now).
  ladderMarker.style.setProperty('--ladder-row', String(r.length - 1 - pos));
}

// ---- "Dive to Earth" and "Land" (JOURNEY 4, decision 5) ----
// The dive is one flight of the map's one flight path, from wherever the
// camera is, to the Earth view with the observer's place facing you; any
// input stops it where it is, and the button offers the dive again. At the
// Earth view the same button lands: the exit every way out takes (the
// dissolve and the hand-over). With Animations off both are instant.
let earthAction = '';

/** Set the button's words for the camera's view (each frame drawn; only a change touches the DOM). @param {import('../types/map-engine.js').View} view */
function showEarthButton(view) {
  const b = earthButton(view, flights.flying());
  if (b.action === earthAction) return;
  earthAction = b.action;
  homeBtn.textContent = b.label;
  homeBtn.title = b.title;
  homeBtn.setAttribute('aria-label', b.aria);
  homeBtn.dataset.action = b.action;
}

function onEarthButton() {
  if (!active) return;
  if (earthButton(camera.view(), flights.flying()).action === 'land') {
    flights.stop();
    exit('user');
  } else {
    diveToEarth();
  }
}

/** One flight to the Earth view; a dive already under way carries on. */
function diveToEarth() {
  const to = flights.target();
  if (to && atEarthView(/** @type {import('../types/map-engine.js').View} */ (to)) && to.focus?.every((x) => x === 0)) return;
  closeCard();
  noteExploring();
  flights.flyTo(diveTarget(camera.view(), cachedObserver(), appNow()), { instant: !active });
  invalidate();
}

// ---- the hand-over with the sky ----
/** Markers of one source: drawn by the overlay, and known as hand-over subjects. @param {string} source @param {readonly import('./markers.js').Marker[]} markers */
function setMarks(source, markers) {
  marks?.set(source, markers);
  objectSets.set(source, markers);
  retryOpening();
}

/** The things the map knows now, in the world frame. @returns {import('./camera.js').MapObject[]} */
function mapObjects() {
  return [...FIXED_MARKERS, ...[...objectSets.values()].flat()].map((m) => {
    const o = m.origin === 'geocentre' ? [0, 0, 0] : sunM;
    return { id: m.id, names: [m.name, ...(otherNames.get(m.id) || [])], posM: [o[0] + m.posM[0], o[1] + m.posM[1], o[2] + m.posM[2]] };
  });
}

const viewKeyOf = (/** @type {import('../types/map-engine.js').View} */ v) => `${v.focus},${v.logD},${v.yaw},${v.pitch}`;

/** Open on a plan: the camera jumps there (a cut, no flight). @param {import('./camera.js').OpeningPlan} plan */
function applyOpening(plan) {
  opened = plan;
  const pose = poseFor(plan);
  if (pose) camera.set(pose);
  openedKey = pose ? viewKeyOf(camera.view()) : '';
  invalidate();
}

// A subject the map's data had not loaded yet when the map opened: found
// later, the map moves to it, unless the person has moved the view since.
function retryOpening() {
  if (!active || !opened || opened.kind === 'object' || opened.kind === 'none' || viewKeyOf(camera.view()) !== openedKey) return;
  const plan = openingPlan(openedFrom, mapObjects());
  if (plan.kind === 'object') applyOpening(plan);
}

// ---- the GPU session ----
function startSession() {
  const c = document.createElement('canvas');
  c.id = 'cosmos-canvas';
  c.setAttribute('aria-label', 'Map of the universe, from Earth to the edge of the observable universe');
  // A browser can take the context away (a backgrounded tab, memory
  // pressure). A release WE asked for is not a failure and is ignored.
  c.addEventListener('webglcontextlost', (e) => {
    if (releasedCanvases.has(c) || c !== canvas) return;
    e.preventDefault();
    onContextLost();
  });
  // Before the chrome, so the legend and buttons stack above it in the DOM
  // as well as by z-index.
  document.body.insertBefore(c, legend);
  tier ??= detectTier();
  try {
    const budget = BUDGETS[tier];
    renderer = createRenderer(c, { hdrScale: budget.hdrScale, kernelCapPx: budget.kernelCapPx, lightFormat });
    scene = createScene(renderer);
    scene.setRealOnly(realOnly);
    scene.setSlice(slice);
    for (const [id, view] of surfaceViews) scene.setSurfaceView(id, view);
  } catch (err) {
    c.remove();
    renderer = scene = null;
    throw err;
  }
  canvas = c;
  governor = createGovernor(tier);
  marks = createMarkerOverlay(document.body, { onActivate: openCard });
  input = attachInput(c, camera, { navigator: flights, viewport: () => renderer.viewport(), wake: invalidate, onExplore: noteExploring, onTap });
  startData();
}

// ---- data: meta.json, then the files this scene draws ----
function setDataNote(text) {
  dataNote.textContent = text;
  dataNote.hidden = !text;
}

async function startData() {
  const mine = renderer;
  dataSettled = false;
  let meta;
  const metaUrl = new URL(META_URL, document.baseURI).href;
  try {
    const response = await fetch(metaUrl, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    meta = readMeta(await response.json());
  } catch (err) {
    if (renderer === mine) { setDataNote('The galaxy data is not available yet: only the edge is drawn.'); dataSettled = true; invalidate(); }
    return;
  }
  if (renderer !== mine) return;   // the session ended while meta.json was in flight
  try { cosmology = createCosmology(meta.distance_table); } catch (err) { cosmology = null; }
  metaAccuracy = meta.accuracy && typeof meta.accuracy === 'object' ? /** @type {Record<string, string>} */ (meta.accuracy) : null;
  metaManifest = meta;
  // The bodies' surface tiles: only the bodies meta.json names are streamed, from the index it names.
  scene.setTiles(tileSources(meta, metaUrl));
  const order = [...POINT_LAYERS, ...SCENE_JSON_LAYERS, ...SCENE_OTHER_LAYERS, ...MARKER_LAYERS, ...SCENE_APPROACH_LAYERS];
  const wanted = new Set(order);
  const { jobs } = planFiles(meta, { metaUrl, tier, layerOrder: order });
  // Loading in stages (decision 36): every layer's first step comes with the map; the web's further
  // tiers wait until the view needs them (refineWanted, judged each frame in webDemand) and fit.
  // The Milky Way's region tiers (data.js) wait until its model is in view, then come a tier at a time while they fit.
  // A globe's picture in SCENE_APPROACH_LAYERS waits until its body is approached (first open does not grow).
  const gate = (/** @type {import('../types/providers.js').FileJob} */ job) => (isMilkyWayRegionJob(job) ? galaxyOpen(job)
    : SCENE_APPROACH_LAYERS.includes(job.layer) ? !!scene?.approachOpen(job.layer)
      : job.chain !== 'web' || job.step === 0 || refineOpen(job));
  // The decode workers exist while there is something to decode: made on demand, ended when the load is done and with the session.
  const decodePool = () => (renderer === mine && typeof Worker === 'function' ? (pool ||= createDecodePool()) : null);
  const mineJobs = jobs.filter((j) => wanted.has(j.layer));
  /** @param {import('../types/providers.js').FileJob} job */
  const refineOpen = (job) => {
    // The whole step must fit: the real web and the fill of that step come together.
    const stepBytes = mineJobs.filter((j) => j.chain === job.chain && j.step === job.step).reduce((n, j) => n + 8 * (j.count ?? j.bytes), 0);
    return !!demand && refineWanted({ ...demand, stepBytes });
  };
  /** @param {import('../types/providers.js').FileJob} job */
  const galaxyOpen = (job) => {
    if (!lastFs || !(milkyWayFade(lastFs) > 0) || !demand) return false;
    // About 16 bytes a point once drawn (lattice and attributes), the whole tier at once.
    const stepBytes = mineJobs.filter((j) => j.chain === job.chain && j.step === job.step).reduce((n, j) => n + 16 * (j.count ?? j.bytes), 0);
    return demand.heldBytes + stepBytes <= demand.capBytes;
  };
  load = createLoadSession({ jobs: mineJobs, loader: createFetchLoader({ pool: decodePool }), gate });
  load.on('idle', () => { pool?.terminate(); pool = null; });
  load.on('file', ({ job, data }) => {
    if (job.format === 'upc1') {
      try {
        scene.addPointFile(job, data);
      } catch (err) {
        setDataNote(`Some data could not be drawn (${job.layer}).`);
      }
    } else if (job.format === 'json') {
      for (const it of data?.items || []) {
        if (!it || typeof it.id !== 'string') continue;
        otherNames.set(it.id, [it.name, ...(it.names || [])].filter((n) => typeof n === 'string'));
        itemInfo.set(it.id, { kind: it.kind, z: it.z, z_kind: it.z_kind, dist_method: it.dist_method, status: it.status,
          catalogs: it.catalogs, lvdb_key: it.lvdb_key, rc3_name: it.rc3_name, rhalf_arcmin: it.rhalf_arcmin, r25_arcmin: it.r25_arcmin, record: it.record, as_of: it.as_of });
      }
      setMarks(job.layer, scene.addJson(job.layer, data) ?? markersFromEnvelope(job.layer, data));
      if (job.layer === SPACECRAFT) updateSun();
    } else if (job.format === 'sbf1') {
      scene.addSmallBodies(data);
      updateSun();
    } else if (job.format === 'image') {
      scene.addPicture(job.layer, data, { file: metaManifest?.files?.find((/** @type {any} */ f) => f?.id === job.id), credits: metaManifest?.credits });
    }
    invalidate();
  });
  load.on('layer', ({ layer, state }) => {
    // The fill is explained wherever it is drawn: never mistaken for measured galaxies.
    if (layer === WEB_FILL) {
      fillReady = state === 'ready';
      simulatedNote.hidden = !fillReady || realOnly;
    }
  });
  load.on('done', () => { pool?.terminate(); pool = null; });
  load.on('done', () => { dataSettled = true; invalidate(); });
  load.on('done', ({ failed }) => setDataNote(failed.length ? `Some data could not be loaded (${failed.map((j) => j.layer).join(', ')}).` : ''));
  load.start();
}

// Forget the session and take its canvas out of the page. Callers have
// already freed what they could (a lost context cannot free anything).
function dropSession() {
  finishDissolve();
  if (raf != null) cancelAnimationFrame(raf);
  raf = null;
  load?.cancel();
  pool?.terminate();
  pool = null;
  input?.detach();
  marks?.dispose();
  canvas?.remove();
  canvas = renderer = scene = governor = lastFs = input = marks = load = demand = null;
  simulatedNote.hidden = true;
  fillReady = false;
  setDataNote('');
}

// The grace period ran out: give every GPU object back, then the context.
function releaseSession() {
  releaseTimer = null;
  if (active || !renderer) return;
  releasedCanvases.add(canvas);
  try {
    scene.dispose();
    renderer.release();
  } catch (err) { /* a context lost meanwhile has nothing left to free */ }
  dropSession();
  stats.releases++;
}

// The context is gone while the map is on screen. Once, the map comes back
// by itself one tier lower: losing detail is better than losing the map.
// A second loss, or a loss at the lowest tier, returns to the sky.
function onContextLost() {
  stats.contextsLost++;
  const wasActive = active;
  clearTimeout(releaseTimer);
  releaseTimer = null;
  const lower = lowerTier(tier);
  if (wasActive && lower && !rebuiltLower) {
    rebuiltLower = true;
    tier = lower;
    dropSession();
    try {
      startSession();
      canvas.style.display = 'block';
      resize();
      showToast('Reloaded the map at lower detail.', 'info', 6000);
      return;
    } catch (err) { /* no new context either: fall through and leave */ }
  }
  exit('context-lost');
  clearTimeout(releaseTimer);
  releaseTimer = null;
  dropSession();
  if (wasActive) showToast('The map lost its graphics context. Open it again to reload it.', 'info', 7000);
}

// ---- the dissolve between the sky and the map (JOURNEY 4, decision 40) ----
// Lift-off (to the map) and landing (to the sky) are one cross-fade, written
// once here: every way in or out (the Sky | Universe switch, the dock,
// "Back to the sky", Escape, the "Earth's surface" rung, eviction) passes
// through it. The map's canvas and its markers fade over the sky; the sky
// stays on screen underneath until the dissolve ends, so no frame shows
// neither. Any input during it completes the switch at once: never a half
// state. With the Animations setting off it is instant.
const SKY_VIEW_IDS = ['aladin-lite-div', 'overlay-canvas'];
const DISSOLVE_INPUTS = ['pointerdown', 'wheel', 'keydown', 'touchstart'];

/** @param {'map'|'sky'} to @param {'mid'|'end'} phase */
function tellDissolve(to, phase) {
  document.dispatchEvent(new CustomEvent(UNIVERSE_DISSOLVE_EVENT, { detail: { to, phase } }));
}

/** The map's share of the screen: its canvas and its markers. @param {number | null} opacity null: as styled */
function setMapOpacity(opacity) {
  const v = opacity === null ? '' : String(opacity);
  if (canvas) canvas.style.opacity = v;
  const m = document.getElementById('universe-marks');
  if (m) m.style.opacity = v;
}

/** Keep the sky on screen under the map while the map dissolves in (body.cosmos-on hides it otherwise). @param {boolean} on */
function holdSky(on) {
  for (const id of SKY_VIEW_IDS) {
    const el = document.getElementById(id);
    if (el) el.style.visibility = on ? 'visible' : '';
  }
}

/** The state a dissolve ends in, the same whether it ran or was instant. @param {'map'|'sky'} to */
function endDissolve(to) {
  setMapOpacity(null);
  if (canvas) canvas.style.pointerEvents = '';
  if (to === 'map') {
    holdSky(false);
    return;
  }
  marks?.show(false);
  if (canvas) {
    canvas.style.display = 'none';
    // The full-resolution colour and depth buffers go NOW; the rest of the
    // session survives the grace period for an instant return.
    canvas.width = 1;
    canvas.height = 1;
  }
}

/** The instant switch: the label turns and the end state is reached in this task. @param {'map'|'sky'} to */
function cutTo(to) {
  tellDissolve(to, 'mid');
  endDissolve(to);
  tellDissolve(to, 'end');
}

/** Begin the dissolve to `to` (a dissolve under way completes first). @param {'map'|'sky'} to */
function startDissolve(to) {
  finishDissolve();
  if (!motionOK() || !canvas) { cutTo(to); return; }
  dissolve = { to, start: dissolveNow(), mid: false, raf: null };
  if (to === 'map') holdSky(true);
  // Leaving, the fading map lets touches through to the sky.
  else canvas.style.pointerEvents = 'none';
  setMapOpacity(skyMapDissolve(0, to).map);
  for (const type of DISSOLVE_INPUTS) window.addEventListener(type, finishDissolve, true);
  dissolve.raf = requestAnimationFrame(stepDissolve);
}

function stepDissolve() {
  const d = dissolve;
  if (!d) return;
  d.raf = null;
  const s = skyMapDissolve(dissolveNow() - d.start, d.to);
  if (s.done) { finishDissolve(); return; }
  setMapOpacity(s.map);
  if (!d.mid && s.label === d.to) { d.mid = true; tellDissolve(d.to, 'mid'); }
  d.raf = requestAnimationFrame(stepDissolve);
}

/** Complete the dissolve under way at once (its end, an input, another switch, a release). */
function finishDissolve() {
  const d = dissolve;
  if (!d) return;
  dissolve = null;
  if (d.raf != null) cancelAnimationFrame(d.raf);
  for (const type of DISSOLVE_INPUTS) window.removeEventListener(type, finishDissolve, true);
  if (!d.mid) tellDissolve(d.to, 'mid');
  endDissolve(d.to);
  tellDissolve(d.to, 'end');
}

// ---- render loop ----
// Runs only while something can change: the view moved, the canvas changed
// size, the clock moved the Sun, or a layer is mid-fade. Otherwise it
// sleeps, and whatever changes next wakes it.
function invalidate() {
  dirty = true;
  if (active && renderer && raf == null) raf = requestAnimationFrame(frame);
}

// What the web in view would gain from its next tier, for the load session's gate (refineWanted).
/** @type {null | {visibleChunks: number, saturated: number, visibleResident: number, pendingBytes: number, budgetPoints: number, heldBytes: number, capBytes: number}} */
let demand = null;
function webDemand() {
  const parts = [WEB_REAL, WEB_FILL].map((id) => /** @type {any} */ (scene.layers.get(id))?.demand?.()).filter(Boolean);
  const sum = (/** @type {string} */ k) => parts.reduce((n, p) => n + p[k], 0);
  const b = BUDGETS[tier];
  // What the screen and the light buffers hold besides the layers' buffers (colour, depth, the HDR targets).
  const screenBytes = canvas.width * canvas.height * 8 * 1.5;
  demand = {
    visibleChunks: sum('visibleChunks'), saturated: sum('saturated'), visibleResident: sum('visibleResident'), pendingBytes: sum('pendingBytes'),
    budgetPoints: governor.budget({ moving: false }).points, heldBytes: renderer.live().bufferBytes + screenBytes, capBytes: b.gpuCapBytes
  };
  if (load?.state().waiting) load.poke();
}

let lastFrameMs = 0;
let frameDelayMs = 0;   // the test suite's lever: a forced slow frame (setFrameDelay)
function frame() {
  raf = null;
  if (!active || !renderer) return;
  const now = performance.now();
  if (frameDelayMs) while (performance.now() - now < frameDelayMs) { /* a slow frame, on purpose */ }
  // A flight moves the camera first: this frame draws where it is now.
  const flying = flights.step(now);
  const v = camera.view();
  const viewKey = `${v.focus},${v.logD},${v.yaw},${v.pitch}`;
  if (dirty || viewKey !== lastViewKey) {
    // The governor hears the frame times of interaction only: frames in a run, while the view moves.
    const moving = viewKey !== lastViewKey;
    if (moving && lastFrameMs && now - lastFrameMs < GOVERNOR_GAP_MS) governor.sample(performance.now() - lastFrameMs, now);
    lastFrameMs = now;
    lastViewKey = viewKey;
    lastFs = camera.frameState(renderer.viewport(), { time: appNow().getTime(), sunM });
    // The tiles' share follows the points' (tiles on screen go as 1 / texel size squared).
    scene.setGovernorScale(1 / Math.sqrt(governor.scale?.() ?? 1));
    const plan = renderer.frame(lastFs, scene.layers, governor.budget({ moving }));
    stats.frames++;
    webDemand();
    // A moving frame draws to the moving budget; the frame after it, at rest, draws the full one.
    dirty = plan.animating || moving || flying;
    stats.markers = marks.update(lastFs);
    updateNotes(lastFs);
    showReadout(lastFs);
    showLadder(lastFs.logD);
    showEarthButton(v);
    showFlyHere(v);
  }
  if (dirty) raf = requestAnimationFrame(frame);
  else lastFrameMs = 0;
}

// The legend says what is in view: the Solar System's accuracy while it is
// part of the view (the web's paragraph steps aside meanwhile, so the open
// legend leaves most of a phone screen to the map), the galaxy models' lines
// while they are loaded and in view.
function updateNotes(fs) {
  const solar = scene.solarSystemInView(fs);
  solarNote.hidden = !solar;
  webNote.hidden = solar;
  // The fill's note is about the web too: it steps aside with it.
  simulatedNote.hidden = !fillReady || realOnly || solar;
  const lines = scene.galaxyLegend(fs);
  galaxyNote.textContent = lines.join(' ');
  galaxyNote.hidden = !lines.length;
}

// The readout (ENGINE-DESIGN 4.2): where the focus is, how long its light
// has travelled, and how wide the view is, all worded by scale.js.
function showReadout(fs) {
  const viewAcrossM = metresPerPx(fs) * Math.min(fs.cssW, fs.cssH);
  const lines = readoutLines({
    focusDistanceM: Math.hypot(...fs.focus), viewAcrossM, eyeDistanceM: Math.hypot(...fs.eye), cosmology
  });
  if (!/across$/.test(lines[1])) lines.push(`View ${distanceText(viewAcrossM)} across`);
  // What the sky handed over, and that it is seen from Earth: while the view is still where it opened.
  if (opened && openedKey && viewKeyOf(camera.view()) === openedKey) lines.push(openingLine(opened, dataSettled));
  readout.replaceChildren(...lines.filter(Boolean).map((t, i) => Object.assign(document.createElement('div'), {
    textContent: t, style: i ? 'color: var(--text-secondary)' : 'color: var(--text-primary); font-weight: 600'
  })));
}

function resize() {
  renderer.resize();
  invalidate();
}
const onResize = () => { if (active && renderer) resize(); };

// The Solar System at the app clock: the Sun's position for the frame state,
// the bodies and their markers. On entry and when the clock moves, never per frame.
function updateSun() {
  if (scene) {
    const ss = scene.setTime(appNow());
    sunM = [...ss.sunM];
    setMarks('bodies', ss.markers);
    camera.setBodies(focusBodies(ss.markers));
  } else {
    const s = computeSunPosition(appNow());
    sunM = raDecToVec(s.ra, s.dec).map((x) => x * s.distanceAu * AU_M);
    camera.setBodies(focusBodies([]));
  }
  invalidate();
}

// ---- keys ----
// Capture phase on document, so this runs BEFORE the app's shortcut handler
// (js/ui.js). Escape defers to an open dialog, then leaves the map. The
// sky's shortcuts must not act on the hidden sky: "/" is swallowed, and
// + / - and the arrows drive this camera instead.
const onKey = (e) => {
  if (!active) return;
  const higherOpen = () => document.getElementById('lightbox') ||
    !document.getElementById('shortcuts-sheet')?.hidden ||
    !document.getElementById('about-modal')?.hidden;
  if (e.key === 'Escape') {
    if (higherOpen()) return;
    e.stopImmediatePropagation();
    // The card first; only a second Escape leaves the map.
    if (cardOpen()) { closeCard(); return; }
    exit('user');
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))) return;
  if (higherOpen()) return;
  // Arrows orbit, unless focus is somewhere that scrolls with them.
  const scrolls = () => !!t?.closest?.('#layer-dock, [role="dialog"]');
  let zoom = 0, turn = null;
  switch (e.key) {
    case '/': break;
    case 'PageUp': stepRung(1); e.preventDefault(); e.stopImmediatePropagation(); return;
    case 'PageDown': stepRung(-1); e.preventDefault(); e.stopImmediatePropagation(); return;
    case '+': case '=': zoom = 1 / KEY_ZOOM_FACTOR; break;
    case '-': case '_': zoom = KEY_ZOOM_FACTOR; break;
    case 'ArrowLeft': if (scrolls()) return; turn = [1, 0]; break;
    case 'ArrowRight': if (scrolls()) return; turn = [-1, 0]; break;
    case 'ArrowUp': if (scrolls()) return; turn = [0, 1]; break;
    case 'ArrowDown': if (scrolls()) return; turn = [0, -1]; break;
    default: return;
  }
  e.preventDefault();
  e.stopImmediatePropagation();
  flights.stop();
  if (zoom) {
    const viewport = renderer.viewport();
    camera.zoomAt(viewport.cssW / 2, viewport.cssH / 2, zoom, viewport);
  } else if (turn) {
    camera.orbit(turn[0] * KEY_ORBIT_RAD, turn[1] * KEY_ORBIT_RAD);
  } else {
    return;
  }
  noteExploring();
  invalidate();
};

function setSkyControlsInert(on) {
  if (on) {
    madeInert = [];
    for (const el of document.querySelectorAll(SKY_ONLY)) {
      if (!el.inert) { el.inert = true; madeInert.push(el); }
    }
  } else {
    for (const el of madeInert) el.inert = false;
    madeInert = [];
  }
}

// ---- entering and leaving ----
/** @param {import('./camera.js').SkyHandoff} [handoff] */
function enter(handoff) {
  if (active) return true;
  finishDissolve();
  buildChrome();
  if (!renderer) {
    try {
      startSession();
    } catch (err) {
      showToast('The map of the universe needs WebGL2, which this device did not provide.', 'error', 7000);
      return false;
    }
  }
  // Claim the view: time playback and gyro tracking would otherwise keep
  // driving the hidden sky. If we are evicted in turn, leave.
  acquireView('universe', () => exit('evicted'));
  clearTimeout(releaseTimer);
  releaseTimer = null;
  active = true;
  document.body.classList.add('cosmos-on', 'universe-on');
  setSkyControlsInert(true);
  // The owner's decision: no layer dock in the map (the stylesheet hides it).
  const dockEl = document.getElementById('layer-dock');
  if (dockEl && !dockEl.inert) { dockEl.inert = true; madeInert.push(dockEl); }
  canvas.style.display = 'block';
  setLegend(!legendSeen);
  exitBtn.style.display = 'flex';
  infoBtn.style.display = 'flex';
  homeBtn.style.display = 'flex';
  readout.style.display = 'block';
  ladder.style.display = 'block';
  marks.show(true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);
  // The Solar System is live at the app clock: recomputed on entry and when
  // the clock is scrubbed or ticks during playback, never per frame.
  stopClock = onTimeChange(updateSun);
  updateSun();
  // Where to open: what the sky shows (camera.js). Without a hand-over the view resumes.
  handback = null;
  if (handoff !== undefined) {
    openedFrom = handoff;
    applyOpening(openingPlan(handoff, mapObjects()));
  } else {
    openedFrom = opened = null;
    openedKey = '';
  }
  resize();
  // Draw now, so the map has its picture from the first frame it is seen in.
  if (raf != null) cancelAnimationFrame(raf);
  raf = null;
  frame();
  exitBtn.focus({ preventScroll: true });
  announce('on', 'request');
  // Lift-off: the map dissolves in over the sky.
  startDissolve('map');
  return true;
}

function exit(reason) {
  if (!active) return;
  finishDissolve();
  active = false;
  flights.stop();
  handback = landingPlan(camera.view().focus, opened);
  releaseView('universe');
  if (raf != null) cancelAnimationFrame(raf);
  raf = null;
  stopClock?.();
  stopClock = null;
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', onResize);
  // Focus must not be stranded on a control that is about to disappear.
  const hadFocus = [exitBtn, infoBtn, homeBtn, legend, ladder, card, document.getElementById('universe-marks')].some((el) => el?.contains(document.activeElement));
  closeCard();
  document.body.classList.remove('cosmos-on', 'universe-on');
  setSkyControlsInert(false);
  setLegend(false);
  exitBtn.style.display = 'none';
  infoBtn.style.display = 'none';
  homeBtn.style.display = 'none';
  readout.style.display = 'none';
  ladder.style.display = 'none';
  if (hadFocus) document.getElementById('aladin-lite-div')?.focus({ preventScroll: true });
  clearTimeout(releaseTimer);
  releaseTimer = renderer ? setTimeout(releaseSession, releaseGraceMs) : null;
  announce('off', reason);
  // Landing: the map dissolves away over the sky (a lost context has nothing left to show: at once).
  if (reason === 'context-lost') cutTo('sky');
  else startDissolve('sky');
}

// setUniverseMap, universeState, showView and UNIVERSE_STATE_EVENT are the
// switch contract, UniverseModeSwitch in js/types/controllers.js.

/**
 * Enter or leave the map.
 * @param {boolean} on
 * @param {import('./camera.js').SkyHandoff} [handoff] on entry: what the sky shows, which places the camera
 * @returns {Promise<boolean>} true if the map is now in the state asked for;
 *          false if it could not be entered (no WebGL2: a toast has said so).
 */
export async function setUniverseMap(on, handoff) {
  if (on) return enter(handoff);
  exit('request');
  return true;
}

/**
 * Where the sky should land after the last exit: a direction from Earth
 * (what the map was centred on), or 'unchanged' (the focus was Earth); null
 * while the map is open or before it was ever left.
 */
export function universeHandback() {
  return active ? null : handback;
}

/** 'on' while the map has the viewport, otherwise 'off'. */
export function universeState() {
  return active ? 'on' : 'off';
}

/**
 * Go to a named view: 'whole' (the whole observable universe, pulled all
 * the way back: where the first entry starts; a jump) or 'earth' (the dive
 * to the globe: the "Dive to Earth" flight, instant with Animations off).
 * @param {'whole'|'earth'} name
 */
export function showView(name) {
  if (!VIEWS[name]) throw new Error(`unknown view "${name}"`);
  if (name === 'earth') { diveToEarth(); return; }
  flights.stop();
  camera.set(VIEWS[name]);
  noteExploring();
  invalidate();
}

// ---- test and measurement hooks (no effect on the app) ----

/** A snapshot of the mode: state, resources, the loop, the view, and where Earth is on screen. */
export function universeDebug() {
  let earth = null;
  if (active && lastFs) {
    const p = project(lastFs, [0, 0, 0]);
    const rect = canvas.getBoundingClientRect();
    if (p) earth = { x: rect.left + p.x, y: rect.top + p.y, r: sizePx(lastFs, EARTH_RADIUS_M, p.w) };
  }
  return {
    state: universeState(),
    live: !!renderer,
    tier,
    canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
    looping: raf != null,
    releasePending: releaseTimer != null,
    view: camera.view(),
    limit: camera.limit(),
    opened: opened ? { kind: opened.kind, id: opened.kind === 'object' ? opened.object.id : null, name: 'name' in opened ? opened.name : null } : null,
    handback,
    earth,
    layers: scene ? scene.layers.stats() : {},
    data: load ? load.state() : null,
    readout: readout ? readout.textContent : '',
    gpu: renderer ? renderer.live() : null,
    light: renderer ? renderer.light() : null,
    workers: decodeWorkersAlive(),
    switches: { slice, realOnly },
    budget: governor ? { ...governor.budget({ moving: false }), moving: governor.budget({ moving: true }).points, scale: governor.scale?.() ?? 1 } : null,
    demand,
    dissolve: dissolve ? { to: dissolve.to, map: Number(canvas?.style.opacity), mid: dissolve.mid } : null,
    ladder: { current: ladderCurrent, flying: flights.flying(), target: flights.target()?.logD ?? null },
    earthButton: homeBtn ? { action: homeBtn.dataset.action ?? '', label: homeBtn.textContent, aria: homeBtn.getAttribute('aria-label') ?? '' } : null,
    card: { open: cardOpen(), id: cardOf?.id ?? null, title: cardTitle?.textContent ?? '', text: cardBody?.textContent ?? '', sky: !!cardSky && !cardSky.hidden, fly: !!cardFly && !cardFly.hidden,
      views: cardViews && !cardViews.hidden ? [...cardViews.querySelectorAll('button')].map((b) => ({ view: b.dataset.view ?? '', label: b.textContent ?? '', pressed: b.getAttribute('aria-pressed') === 'true' })) : [],
      viewsLabel: cardViews?.getAttribute('aria-label') ?? '' },
    surfaceViews: Object.fromEntries(surfaceViews),
    marks: marks ? marks.shown() : [],
    pointSizeRange: renderer ? ((r) => (r ? Array.from(r) : null))(renderer.gl.getParameter(renderer.gl.ALIASED_POINT_SIZE_RANGE)) : null, // null on a lost context
    ...stats
  };
}

/**
 * Jump the camera to a pose: the test suite's and a measurer's lever (a
 * person moves the camera with the input module and the flights). The pose
 * is drawn before this returns.
 * @param {Partial<import('../types/map-engine.js').View>} view
 */
export function universeSetView(view) {
  flights.stop();
  camera.set(view);
  // Draw the pose now: universeProject and universeDebug read the last frame, and on a busy machine the
  // loop may not have drawn one by the time the caller reads (CI: "the Moon is 0 px in radius").
  if ((active || dissolve) && renderer) {
    lastFs = camera.frameState(renderer.viewport(), { time: appNow().getTime(), sunM });
    renderer.frame(lastFs, scene.layers, governor.budget({ moving: false }));
  }
  invalidate();
}

/**
 * What the map draws, read straight from the drawing buffer: draws the
 * current view now and reads a rectangle of it back in the same task, as
 * base64 RGBA rows top first (CSS px in, device px out). A page screenshot
 * is not a reliable reading of a WebGL canvas without preserveDrawingBuffer
 * (WebKit's can capture the cleared buffer once the loop sleeps).
 * @param {{x: number, y: number, width: number, height: number} | null} [clip]  CSS px; null: the whole canvas
 */
export function universeReadPixels(clip = null) {
  if ((!active && !dissolve) || !renderer) return null;
  const viewport = renderer.viewport();
  lastFs = camera.frameState(viewport, { time: appNow().getTime(), sunM });
  renderer.frame(lastFs, scene.layers, governor.budget({ moving: false }));
  const gl = renderer.gl, dpr = lastFs.dpr;
  const c = clip || { x: 0, y: 0, width: lastFs.cssW, height: lastFs.cssH };
  const x = Math.max(0, Math.round(c.x * dpr)), w = Math.min(gl.drawingBufferWidth - x, Math.round(c.width * dpr));
  const yTop = Math.max(0, Math.round(c.y * dpr)), h = Math.min(gl.drawingBufferHeight - yTop, Math.round(c.height * dpr));
  const raw = new Uint8Array(w * h * 4);
  gl.readPixels(x, gl.drawingBufferHeight - yTop - h, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw);
  // GL rows run bottom up; return them top first, like an image.
  const rows = new Uint8Array(raw.length);
  for (let r = 0; r < h; r++) rows.set(raw.subarray((h - 1 - r) * w * 4, (h - r) * w * 4), r * w * 4);
  let text = '';
  for (let i = 0; i < rows.length; i += 0x8000) text += String.fromCharCode(...rows.subarray(i, i + 0x8000));
  return { w, h, ch: 4, data: btoa(text) };
}

/**
 * Where a world point (metres, geocentric ICRS) is on the page in the last
 * frame drawn, in CSS px, or null if it is behind the camera or no frame
 * has been drawn.
 * @param {readonly number[]} posM
 */
export function universeProject(posM) {
  if (!active || !lastFs || !canvas) return null;
  const p = project(lastFs, posM);
  if (!p) return null;
  const rect = canvas.getBoundingClientRect();
  return { x: rect.left + p.x, y: rect.top + p.y, w: p.w };
}

/**
 * "Real data only": the simulated fill is not drawn (owner decision 31: on
 * by default, this is the switch). Kept across GPU sessions.
 * @param {boolean} on
 */
export function universeSetRealOnly(on) {
  realOnly = !!on;
  realOnlyBtn?.setAttribute('aria-pressed', String(realOnly));
  scene?.setRealOnly(realOnly);
  if (simulatedNote) simulatedNote.hidden = !fillReady || realOnly;
  // An open card says what is drawn now (its notes; Venus's switch).
  if (cardOpen() && cardOf) { showCardNotes(cardOf.id); showSurfaceSwitch(cardOf.id); }
  renderer?.touch();
  invalidate();
}

/**
 * "Slice": the thin focal slab, for reading walls and filaments (ENGINE-DESIGN 5.1). Kept across GPU sessions.
 * @param {boolean} on
 */
export function universeSetSlice(on) {
  slice = !!on;
  sliceBtn?.setAttribute('aria-pressed', String(slice));
  scene?.setSlice(slice);
  renderer?.touch();
  invalidate();
}

/**
 * The light buffer's format for the next GPU session: 'rgba8' forces the
 * fallback a device without half-float render targets gets; 'auto' chooses
 * (the test suite's lever, so the fallback is exercised on every engine).
 * @param {'auto'|'rgba8'} format
 */
export function setLightFormat(format) { lightFormat = format; }

/** Make every frame take at least `ms` (0: off): the test suite's lever for the governor. @param {number} ms */
export function setFrameDelay(ms) { frameDelayMs = ms; }

/** The dissolve's clock (ms; null: performance.now): the test suite's lever, to hold a dissolve mid-way. @param {(() => number) | null} fn */
export function setDissolveClock(fn) { dissolveNow = fn || (() => performance.now()); }

/** Shorten (or restore) the release grace period: the test suite's lever. */
export function setReleaseGrace(ms) { releaseGraceMs = ms; }
