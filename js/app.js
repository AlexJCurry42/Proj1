// Project Planetarium — application entry point: boot sequencing and wiring
// only. The substance lives in controllers:
//   js/layersdock.js — every dock switch, its lazy loading and consent flows
//   js/viewstate.js  — view mode, zoom floors, permalink hash, share, HUD
//   js/skyengine.js  — starting the sky engine, its shared view events
//   js/watchdog.js   — replacing a base layer that never paints
//   js/skytap.js     — a tap on the sky: the object's record or SIMBAD
//   js/startup.js    — the boot cover's milestones, the failure banner and card
//   js/limitedmode.js — the app without a sky, when the engine cannot start
//   js/skysession.js — where other modules get the sky engine and its
//                      controllers (provided once, below)
//   (plus the long-standing dock/timeui/searchui/centerid/... modules)
// This file decides ORDER: chrome first (a sky-engine failure must still
// leave a working shell, search included), then the engine, then everything
// that needs it. An engine that cannot start is explained and the app goes on
// without a sky (js/limitedmode.js; docs/how-it-works/startup.md).

import { initAboutModal, initRedlightToggle, initKeyboard } from './ui.js';
import { showToast } from './toast.js';
import { initDetailPanelClose } from './detailpanel.js';
import { initTours } from './tours.js';
import { initUiGuide } from './guide.js';
import { primeConstellations } from './constellation.js';
import { initSpectrumBar } from './spectrum.js';
import { bootBand } from './bootband.js';
import { readPref, writePref } from './prefs.js';
import { initMarkerFades } from './markerfade.js';
import { initMotion } from './motion.js';
import { initDockCollapse, collapseDock } from './dock.js';
import { initTimeControl } from './timeui.js';
import { initSearchUI } from './searchui.js';
import { initCenterId } from './centerid.js';
import { initSkyNow } from './skynow.js';
import { onTimeChange } from './clock.js';
import { getOverlay } from './overlay.js';
import { initTimeSky } from './timesky.js';
import { nudgeUntilPressed, initViewState } from './viewstate.js';
import { parseLink, dropLink, initAddress } from './navstate.js';
import { listenToHistory } from './commands.js';
import { initLayersDock } from './layersdock.js';
import { overrides } from './testhooks.js';
import { boot, initDebugConsole, showFatalError } from './startup.js';
import { startSkyEngine, fanOutViewEvents } from './skyengine.js';
import { startSkyWatchdog } from './watchdog.js';
import { initSkyTap } from './skytap.js';
import { provideSky } from './skysession.js';
import { startWithoutSky } from './limitedmode.js';

const SGR_A_STAR = { ra: 266.41683, dec: -29.007811 };

/** @param {(...args: any[]) => void} fn @param {number} ms */
function debounce(fn, ms) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let t;
  return (/** @type {any[]} */ ...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

async function main() {
  // Reaching here means the whole module graph (and the engine script ahead
  // of it) has downloaded and parsed — the boot bar's first real milestone.
  boot({ to: 45 });
  // Aladin-independent chrome first, so a sky-engine failure still leaves a
  // working shell (dock, about modal, red-light mode). Each piece is
  // fault-isolated: right after a deploy the HTTP cache can briefly pair a
  // stale index.html with fresh JS, and a missing element in one widget must
  // cost that widget, not the sky.
  // Search is chrome too: it needs no sky to find an object and show its
  // details, and attached here, Enter can never submit the bare form (which
  // reloaded the page while the engine was starting or had failed: D1).
  for (const initChrome of [initMotion, initRedlightToggle, initAboutModal, initDetailPanelClose,
                            initKeyboard, initDockCollapse, initTimeControl, initUiGuide, initSearchUI]) {
    try { initChrome(); } catch (err) { console.error('chrome init failed:', err); }
  }

  // The IAU constellation zone table (detail panel's Constellation row):
  // tiny, but strictly off the boot path.
  (window.requestIdleCallback || ((fn) => setTimeout(fn, 4000)))(() => primeConstellations());

  // Which band the sky opens on: a shared link, the saved band (stored by
  // survey ID, so rail changes never need a migration; a legacy saved rail
  // POSITION is converted once, against its own era's rail), and the
  // refusals that keep the sky from OPENING black (a band no longer on the
  // rail opens on 2MASS; a partial-coverage band only via a link; the base
  // layer is always all-sky). All of it is the pure function in
  // js/bootband.js, where the unit suite walks every historical install
  // state through it. The link is parsed BEFORE anything can touch the hash:
  // a first visit is usually a shared link, and it must survive. (The link
  // reader, js/navstate.js, checks and bounds every value in it.)
  let linkedView = parseLink(location.hash);
  const band = bootBand({
    band: readPref('band', null),
    spectrum: readPref('spectrum', null),
    survey: readPref('survey', null),
    unstick104: readPref('unstick104', false),
    rail7: readPref('rail7', false),
    rail8: readPref('rail8', false),
    default2mass: readPref('default2mass', false)
  }, linkedView?.surveyId ?? null);
  for (const [k, v] of Object.entries(band.writes)) writePref(k, v);
  if (band.dropHash) {
    // Only for an install from before the unstick shipped that still has a
    // saved band: the hash may be the very thing pinning a black sky.
    linkedView = null;
    if (location.hash) dropLink();
  }
  const initialSpectrum = band.spectrum;
  // The survey the engine's constructor puts in the BASE layer: always an
  // all-sky band. When the rail opens on a partial band (SDSS, Pan-STARRS,
  // DESI LS) it arrives as an overlay above this, right after construction.
  const startSurvey = band.baseId;

  // View mode: 'globe' looks AT the celestial sphere (orthographic, ≤180°);
  // 'inside' stands WITHIN it (stereographic — the planetarium projection,
  // where the sky wraps around you and the view can open past 180°).
  // Ongoing view-mode state lives in js/viewstate.js; boot only needs the
  // starting values for the engine's constructor.
  const viewMode = (linkedView?.projection === 'STG' ? 'inside' : null) || readPref('viewmode', 'globe');

  // ----------------------------------------------------------- Sky engine ---
  // The engine, the boot cover's milestones and the lost-context banner
  // (js/skyengine.js).
  // If it cannot start (no WebGL2, no WebAssembly, a stalled or missing
  // engine), say precisely why and carry on without a sky: search, details,
  // About and tour captions keep working. No retry, no reload by itself.
  let aladin;
  try {
    aladin = await startSkyEngine({ startSurvey, viewMode });
  } catch (err) {
    startWithoutSky(err);
    boot({ done: true, force: true }); // no sky is coming: lift the cover now
    return;
  }
  const fadeCatalog = initMarkerFades(aladin); // layer toggles cross-fade markers

  // Time-lapse playback: each clock tick must wake the overlay engine (its
  // loop idles when nothing animates) so the horizon and other time-aware
  // layers redraw as the played clock advances.
  onTimeChange(() => { try { getOverlay(aladin).wake(); } catch (err) { /* pre-init tick */ } });

  if (linkedView) {
    aladin.gotoRaDec(linkedView.raDeg, linkedView.decDeg);
    if (linkedView.fovDeg) aladin.setFoV(linkedView.fovDeg);
  } else {
    aladin.gotoRaDec(SGR_A_STAR.ra, SGR_A_STAR.dec);
  }

  // One dispatcher per engine event, fanned out (js/skyengine.js).
  const { onZoom, onPosition } = fanOutViewEvents(aladin);

  // Moving the sky puts the open layer dock away (its outside-tap dismissal
  // lives in dock.js; this is the pan/zoom/flight path).
  onPosition(collapseDock);
  onZoom(collapseDock);

  // Time travel turns the SKY, planetarium-style: the camera holds the
  // user's line of sight in their local frame while the clock moves.
  initTimeSky(aladin);

  // View-state controller: mode toggle, zoom floors, permalink, share, HUD.
  // The spectrum bar is created immediately after — each needs the other
  // (onSettle → applyFovLimits; FoV floor → spectrum value), so the
  // controller takes a function accessor instead of the instance.
  let spectrum = null;
  const view = initViewState(aladin, {
    onZoom, onPosition,
    initialViewMode: viewMode,
    spectrum: () => spectrum
  });

  // How long a silent survey host is given before the next mirror is tried.
  // Production keeps the defaults (14 s for the base, 10 s for a rail band);
  // the browser suite shortens it (js/testhooks.js) so its failover
  // scenarios take seconds, not minutes.
  const TEST_PATIENCE = Number(overrides.skyPatienceMs) > 0 ? Number(overrides.skyPatienceMs) : 0;

  // One slider, the whole spectrum: settles persist position + permalink.
  spectrum = initSpectrumBar(aladin, {
    // The survey the constructor put in the BASE layer. The rail never
    // re-sets the base; it cross-fades overlays above this one, and only the
    // watchdog below replaces it (spectrum.forceBase).
    baseSurveyId: startSurvey,
    // Every settle (the user's, a rescue by the watchdog below, the glide
    // back from a band that would not load) updates the permalink and the
    // zoom floor.
    onSettle: () => {
      view.updateHash();
      view.applyFovLimits();
    },
    // The band the user chose is saved as theirs once it is ON SCREEN, never
    // before: a band whose tiles never arrive is never what the next launch
    // opens on. Saved by its ID, never by rail position (js/bootband.js).
    onShown: (id) => writePref('band', id),
    // A band whose every mirror failed: say so in plain words. The rail has
    // already glided back to the band that is actually on screen.
    onUnavailable: (failed, showing) => showToast(`${failed} isn't loading right now. Still showing ${showing}.`, 'info', 8000),
    // Test-only: the browser suite shortens how long a silent mirror is given.
    patienceMs: TEST_PATIENCE || undefined,
    // Collapsed by default: menus must not open themselves over the sky on
    // a first visit — the guided tour points them out instead.
    collapsed: readPref('spectrumcollapsed', true) === true,
    onCollapse: (c) => writePref('spectrumcollapsed', c)
  });
  spectrum.setValue(initialSpectrum);
  view.applyFovLimits();

  // ----------------------------------------------------- Sky watchdog ---
  // A base layer that never paints is replaced, walking a fallback list
  // (js/watchdog.js).
  startSkyWatchdog({ spectrum, startSurvey, patienceMs: TEST_PATIENCE });

  // Bright stars in DSS2 show orange/blue/black blotched cores at ANY zoom
  // deep enough to resolve them. That is the survey data, not a bug: the
  // stars saturated the photographic emulsion, the red and blue plates were
  // exposed years apart (so their images don't align), and JPEG tiles add
  // chroma blocking on the clipped cores. The app can't repaint a
  // photographic survey — but it can explain, once, at the moment the user
  // is probably looking at it.
  let artifactNoteShown = readPref('artifactnote', false) === true;
  const maybeExplainPlateArtifacts = debounce(() => {
    if (artifactNoteShown) return;
    let fov;
    try { fov = aladin.getFov()[0]; } catch (err) { return; }
    if (fov > 2.5 || spectrum.nearestSurveyId() !== 'P/DSS2/color') return;
    artifactNoteShown = true;
    writePref('artifactnote', true);
    showToast('Colored blotches on bright stars are artifacts of the photographic survey plates — the star saturated the emulsion, and the red and blue exposures were taken years apart. Not real structure. Scrub the spectrum rail for a cleaner band.', 'info', 14000);
  }, 800);
  onZoom(maybeExplainPlateArtifacts);

  initTours(aladin, spectrum);
  nudgeUntilPressed(document.getElementById('cool-btn'), 'coolhint');

  // The layer dock (left): every switch, its lazy loading and consent flows.
  const dock = initLayersDock(aladin, { onZoom, onPosition, fadeCatalog });
  // Motion tracking switches on the horizon/compass overlay for orientation.
  initSkyNow(aladin, { onTrackingStart: (lat, lon) => dock.onTrackingStart(lat, lon) });

  // Whatever known object sits under the crosshair gets named (layer
  // toggles notwithstanding) — with its full description when we have one.
  initCenterId(aladin, { onPosition, onZoom });

  // ----------------------------------------------------- Object detail UX ---
  // A tap on the sky (js/skytap.js).
  initSkyTap(aladin);

  window.addEventListener('error', (e) => {
    console.error('Unhandled error:', e.error || e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    console.error('Unhandled promise rejection:', e.reason);
  });

  // PWA service-worker registration lives inline in index.html: the page is
  // network-first (always fresh), while THIS file is cache-first and may be
  // a version behind — registration from here once left phones running new
  // HTML against stale CSS/JS with no way to converge.

  // The sky's engine and controllers, for modules that need them later
  // (js/skysession.js): the one place they are handed over.
  provideSky({ aladin, onZoom, onPosition, spectrum, view });
  // From here the address follows the view (js/navstate.js), and Back and
  // Forward restore it through the dispatcher (js/commands.js).
  initAddress();
  listenToHistory();

  // Everything interactive is wired. This marks the chrome ready; the boot
  // screen actually lifts once the sky has also begun to paint (bootbar.js),
  // so the cover masks the initial tile-in instead of vanishing over black.
  boot({ done: true });
}

initDebugConsole();
main().catch(err => {
  boot({ done: true, force: true }); // force: no sky is coming, and the banner (z:150) sits below the boot screen (z:400)
  // The banner says it in plain words; the exception itself (whose text can
  // be anything, and means nothing to a visitor) goes to the console.
  console.error('Project Planetarium: startup failed:', err);
  showFatalError('the app could not finish starting. The details are in the browser console.');
});
