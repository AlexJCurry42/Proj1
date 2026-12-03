// Project Planetarium — application entry point: boot sequencing and wiring
// only. The substance lives in controllers:
//   js/layersdock.js — every dock switch, its lazy loading and consent flows
//   js/viewstate.js  — view mode, zoom floors, permalink hash, share, HUD
//   (plus the long-standing dock/timeui/searchui/centerid/... modules)
// This file decides ORDER: chrome first (a sky-engine failure must still
// leave a working shell), then the engine, then everything that needs it.

import { initAboutModal, initRedlightToggle, initKeyboard } from './ui.js';
import { showToast } from './toast.js';
import {
  renderDetailPanel, showDetailLoading, closeDetailPanel, currentDetailEpoch, initDetailPanelClose
} from './detailpanel.js';
import { fetchSimbadNear, humanObjectType } from './simbad.js';
import { initTours } from './tours.js';
import { initUiGuide } from './guide.js';
import { primeConstellations } from './constellation.js';
import { SURVEYS, initSpectrumBar } from './spectrum.js';
import { surveyUrl, RESCUE_IDS } from './surveys.js';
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
import { parseViewHash, nudgeUntilPressed, initViewState } from './viewstate.js';
import { initLayersDock } from './layersdock.js';
import { overrides } from './testhooks.js';

const SGR_A_STAR = { ra: 266.41683, dec: -29.007811 };

// A tapped catalogue source is matched to SIMBAD within this radius (5"):
// generous for Gaia's 2016 epoch against SIMBAD's J2000 positions for all
// but the fastest-moving stars, tight enough not to rename a faint star
// after a bright neighbour.
const PRECISE_TAP_RADIUS_DEG = 5 / 3600;

// What the tap handler tells the user when the SIMBAD lookup does not give
// a match. Fixed wording: an error's own message ("HTTP 400") is for the
// console, never for the screen. A source with its own record shows that
// record, and its credit line ends with which of the two it was; a tap with
// no record of its own gets the one sentence.
const NO_SIMBAD_MATCH = 'no SIMBAD object within 5″ of this position';
const SIMBAD_NOT_CHECKED = 'SIMBAD could not be checked for a match just now';
const TAP_NO_DETAILS_MSG = 'No details are available for that object right now.';

/** The tapped source's own record, for a hit on a catalogue that carries a
 *  precise position (the Gaia DR3 progressive catalogue, under VizieR's or
 *  the Gaia archive's column names); null for anything else. The tap handler
 *  completes its `source` line (NO_SIMBAD_MATCH or SIMBAD_NOT_CHECKED). */
function tappedSourceRecord(object) {
  const d = object?.data || {};
  const pick = (...keys) => keys.map((k) => d[k]).find((v) => v != null && v !== '');
  const num = (...keys) => { const v = Number(pick(...keys)); return Number.isFinite(v) ? v : null; };
  const id = pick('Source', 'source_id', 'SOURCE_ID', 'DR3Name');
  const ra = num('RA_ICRS', 'ra', 'RAJ2000') ?? (Number.isFinite(Number(object?.ra)) ? Number(object.ra) : null);
  const dec = num('DE_ICRS', 'dec', 'DEJ2000') ?? (Number.isFinite(Number(object?.dec)) ? Number(object.dec) : null);
  if (id == null || ra == null || dec == null) return null;
  const catName = String(object?.catalog?.name || 'Gaia DR3');
  const name = /^Gaia/i.test(String(id)) ? String(id) : `${/^Gaia DR\d$/.test(catName) ? catName : 'Gaia DR3'} ${id}`;
  const g = num('Gmag', 'phot_g_mean_mag');
  const plx = num('Plx', 'parallax');
  const ePlx = num('e_Plx', 'parallax_error');
  // Parallax inverted only where it is measured well (better than 20 %).
  const goodPlx = plx != null && plx > 0 && (ePlx == null || plx / ePlx >= 5);
  const rows = [];
  const bp = num('BPmag', 'phot_bp_mean_mag'), rp = num('RPmag', 'phot_rp_mean_mag');
  if (bp != null && rp != null) rows.push(['BP − RP colour', (bp - rp).toFixed(2)]);
  return {
    name,
    typeLabel: 'Star (Gaia catalogue source)',
    ra, dec,
    mag: g != null ? `${g.toFixed(2)} (Gaia G)` : null,
    distanceText: goodPlx ? `${(1000 / plx).toFixed(1)} pc (from parallax)` : null,
    extraRows: rows,
    source: `${catName} catalogue (ESA/Gaia/DPAC, via CDS)`
  };
}

function debounce(fn, ms) {
  let t = null;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// The boot cover (js/bootbar.js, a classic script that runs before any
// module) listens for these on document: a milestone reached, or done.
/** @param {{to?: number, expectMs?: number, done?: boolean, force?: boolean}} detail */
const boot = (detail) => document.dispatchEvent(new CustomEvent('dsa:boot', { detail }));

async function main() {
  // Reaching here means the whole module graph (and the engine script ahead
  // of it) has downloaded and parsed — the boot bar's first real milestone.
  boot({ to: 45 });
  // Aladin-independent chrome first, so a sky-engine failure still leaves a
  // working shell (dock, about modal, red-light mode). Each piece is
  // fault-isolated: right after a deploy the HTTP cache can briefly pair a
  // stale index.html with fresh JS, and a missing element in one widget must
  // cost that widget, not the sky.
  for (const initChrome of [initMotion, initRedlightToggle, initAboutModal, initDetailPanelClose,
                            initKeyboard, initDockCollapse, initTimeControl, initUiGuide]) {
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
  // a first visit is usually a shared link, and it must survive.
  let linkedView = parseViewHash();
  const band = bootBand({
    band: readPref('band', null),
    spectrum: readPref('spectrum', null),
    survey: readPref('survey', null),
    unstick104: readPref('unstick104', false),
    rail7: readPref('rail7', false),
    rail8: readPref('rail8', false),
    default2mass: readPref('default2mass', false)
  }, linkedView?.survey ?? null);
  for (const [k, v] of Object.entries(band.writes)) writePref(k, v);
  if (band.dropHash) {
    // Only for an install from before the unstick shipped that still has a
    // saved band: the hash may be the very thing pinning a black sky.
    linkedView = null;
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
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
  const viewMode = linkedView?.view || readPref('viewmode', 'globe');

  // ----------------------------------------------------------- Sky engine ---
  if (typeof window.A === 'undefined') {
    throw new Error('the bundled Aladin Lite engine failed to load (js/vendor/aladin/) — an incomplete deploy or a corrupted cache is the usual cause; reload to re-fetch.');
  }
  // A.init resolves once Aladin's WASM core is downloaded and compiled. It can
  // stall silently (e.g. Safari Lockdown Mode disables WebAssembly), so race
  // it against a timeout rather than awaiting it unconditionally.
  // The compile is the long pole: let the bar creep toward here, and tell the
  // boot cover this stage may take up to the 20 s allowed below, so a slow
  // device is not mistaken for a stalled start.
  const ENGINE_INIT_MS = 20000;
  boot({ to: 85, expectMs: ENGINE_INIT_MS + 1000 });
  await Promise.race([
    A.init,
    new Promise((_, reject) => setTimeout(() =>
      reject(new Error('the Aladin Lite engine stalled during startup (20 s timeout). Anything that blocks WebAssembly or WebGL — such as Safari Lockdown Mode — causes this.')), ENGINE_INIT_MS))
  ]);

  const aladin = A.aladin('#aladin-lite-div', {
    // The engine's default log:true fires a startup usage beacon to
    // alasky.unistra.fr/AladinLiteLogger carrying pageUrl + referrer.
    // The app promises "no tracking, ever", so it stays OFF. (Belt and
    // suspenders: the logger URL is also neutered in the vendored bundle,
    // since that host serves real tiles and can't be blocked by CSP.)
    log: false,
    // A URL, not the registry ID: the engine's own ID resolution only ever
    // reaches CDS's hosts, whose survey paths all 404'd in the November 2026
    // outage (js/surveys.js).
    survey: surveyUrl(startSurvey),
    fov: viewMode === 'inside' ? 240 : 180,
    projection: viewMode === 'inside' ? 'STG' : 'SIN',
    showFullscreenControl: false,
    showCooGridControl: false,
    showLayersControl: false,
    showGotoControl: false,
    showZoomControl: false,
    showFrame: false,
    showCooLocation: false,
    showFov: false,
    showStatusBar: false,
    showProjectionControl: false,
    cooFrame: 'ICRS',
    // Black INSIDE the sphere, where no tile has painted yet. Despite the
    // name this does not touch the void AROUND the sphere — that is the WebGL
    // clear colour, hard-coded gray in the engine and patched to true black
    // in the vendored copy (js/vendor/aladin/PATCHES.md).
    backgroundColor: '#000000'
  });
  try { aladin.setBackgroundColor?.('#000000'); } catch (err) { /* option above covers newer builds */ }
  boot({ to: 94 }); // engine live — what remains is wiring the chrome

  // A lost WebGL context leaves a permanently black sky (the wasm renderer
  // has no recovery path) — surface it with a one-tap reload instead of a
  // frozen app. Capture phase: webglcontextlost does not bubble, but the
  // capture traversal still passes through this ancestor.
  document.getElementById('aladin-lite-div').addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    showFatalError('the browser reclaimed the graphics context (low memory or a long-backgrounded tab is the usual cause). Reloading restores the sky.',
      'The sky renderer stopped');
  }, true);
  const fadeCatalog = initMarkerFades(aladin); // layer toggles cross-fade markers

  // Time-lapse playback: each clock tick must wake the overlay engine (its
  // loop idles when nothing animates) so the horizon and other time-aware
  // layers redraw as the played clock advances.
  onTimeChange(() => { try { getOverlay(aladin).wake(); } catch (err) { /* pre-init tick */ } });

  if (linkedView) {
    aladin.gotoRaDec(linkedView.ra, linkedView.dec);
    if (linkedView.fov) aladin.setFoV(linkedView.fov);
  } else {
    aladin.gotoRaDec(SGR_A_STAR.ra, SGR_A_STAR.dec);
  }

  // Aladin Lite stores a single callback per event name, so if each module
  // called aladin.on('zoomChanged', …) they would silently overwrite one
  // another. One dispatcher owns each event and fans it out.
  const zoomSubs = new Set();
  const positionSubs = new Set();
  aladin.on('zoomChanged', (...args) => { for (const fn of zoomSubs) fn(...args); });
  aladin.on('positionChanged', (...args) => { for (const fn of positionSubs) fn(...args); });
  const onZoom = (fn) => zoomSubs.add(fn);
  const onPosition = (fn) => positionSubs.add(fn);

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
  // The sky IS the app. If the boot survey's server never answers, the
  // celestial sphere is simply black — every control works, coordinates
  // update, the horizon draws, and there is nothing on it. The rail never
  // re-sets the base (so a band change can never flash black), so nothing
  // else would ever re-point it: this does, by walking a fallback list —
  // the boot band's own other mirrors first (the realistic failure is ONE
  // host going down, and a mirror keeps the user on the band they chose),
  // then other all-sky bands on their mirrors. spectrum.forceBase installs
  // each candidate UNDER whatever band the user may already have picked, so
  // their choice stays on screen and on the rail.
  //
  // The signal matters more than the reaction. AL:Resource.fetched is NOT a
  // sign the sky painted: it reports fetches ATTEMPTED (257 of them in 42 s
  // with the tile host unreachable). SUCCESS is a tile response under the
  // base's URL with the base layer actually in the engine's stack
  // (spectrum.baseState). FAILURE is an error naming the active URL ("HiPS …
  // not found at url …"), or silence: a host that hangs instead of failing.
  // Silence only counts where success is observable at all; without
  // resource timing, the watchdog acts on explicit errors alone rather than
  // risk swapping a working sky. If nothing paints, it says so plainly.
  //
  // It never retires for good: should the engine ever end up holding no
  // image layer at all, it re-arms and walks the list again.
  (() => {
    let activeUrl = surveyUrl(startSurvey);
    let activeId = startSurvey;
    let failed = false, walking = true, everLive = false, outageShown = false, swapShown = false;
    let since = Date.now();
    const note = (m) => {
      const t = String(m || '');
      if (walking && activeUrl && /HiPS/i.test(t) && t.includes(activeUrl)) failed = true;
    };
    window.addEventListener('error', (e) => note(e?.message || e?.error?.message));
    window.addEventListener('unhandledrejection', (e) => note(e?.reason?.message || e?.reason));

    const order = [];
    const boot = SURVEYS.find((sv) => sv.id === startSurvey);
    (boot ? boot.urls.slice(1) : []).forEach((url) => order.push({ id: startSurvey, url }));
    // All-sky bands with non-CDS mirrors only (RESCUE_IDS; the unit suite
    // holds it to that): a band that depends on CDS alone never rescues.
    for (const id of RESCUE_IDS) {
      if (id === startSurvey) continue;
      const sv = SURVEYS.find((x) => x.id === id);
      (sv ? sv.urls : []).forEach((url) => order.push({ id, url }));
    }
    let i = 0;
    const PATIENCE = TEST_PATIENCE || 14000;   // descriptor + first tile, on a slow phone link
    const nameOf = (id) => SURVEYS.find((sv) => sv.id === id)?.name || id;
    const tick = () => {
      const st = spectrum.baseState();
      if (!walking) {
        // Re-arm: a sky with no image layer at all is black, whatever
        // happened before. Start the walk again from the top.
        if (everLive && st.layerCount === 0) {
          walking = true; failed = true; i = 0;
        }
        return;
      }
      if (st.url === activeUrl && st.attemptFailed) failed = true;
      // Any live base ends the walk: normally the one it is trying, but the
      // rail may meanwhile have made the user's painted all-sky band the
      // base (js/skylayers.js, consolidate), which is just as good a sky.
      if (st.live) {
        walking = false;
        everLive = true;
        // The base moved to another band and the rail moved with it (the
        // user had not picked a band of their own): say so, once.
        if (activeId !== startSurvey && st.snapped && !swapShown) {
          swapShown = true;
          showToast(`${nameOf(startSurvey)} isn't loading right now. Showing ${nameOf(activeId)} instead.`, 'info', 8000);
        }
        return;
      }
      const silentTooLong = st.canSeeTiles && Date.now() - since > PATIENCE;
      if (!failed && !silentTooLong) return;
      if (i >= order.length) {
        if (!outageShown) {
          outageShown = true;
          showToast('The sky imagery is not loading. None of the survey servers are answering from this network — a content blocker, a captive Wi-Fi portal, or an outage upstream. Everything else still works.', 'error', 15000);
        }
        walking = false;
        return;
      }
      const next = order[i++];
      activeUrl = next.url;
      activeId = next.id;
      failed = false;              // the next host gets a clean slate to prove itself
      since = Date.now();
      try { if (!spectrum.forceBase(next.id, next.url)) failed = true; } catch (err) { failed = true; }
    };
    setInterval(tick, 1000);
  })();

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

  initSearchUI(aladin);

  // ----------------------------------------------------- Object detail UX ---
  // Tap sequence token: two quick taps launch two SIMBAD lookups, and on a
  // slow connection the FIRST can resolve last — without the token it would
  // overwrite the newer panel (or reopen one the user already dismissed).
  let tapSeq = 0;
  aladin.on('objectClicked', async (object) => {
    tapSeq++; // every tap supersedes any lookup still in flight
    if (!object) { closeDetailPanel(); return; }
    const data = object.data || {};
    if (data._detail) {
      renderDetailPanel(data._detail);
      return;
    }
    // Anything without pre-built detail is a raw hit on the progressive
    // Gaia DR3 star catalogue (the "Gaia stars" layer, js/catalogs.js) —
    // resolved on demand via SIMBAD TAP. Different catalogue sources expose
    // their position under different keys, so try the common ones and
    // validate before querying.
    const token = tapSeq;
    showDetailLoading();
    // Two staleness guards: the tap token (a newer TAP), and the shared
    // panel epoch (a newer render from ANY writer — search, suggestion —
    // or a dismissal; epoch captured after our own loading render).
    const epoch = currentDetailEpoch();
    const stale = () => token !== tapSeq || epoch !== currentDetailEpoch();
    const own = tappedSourceRecord(object);
    try {
      const num = (...v) => v.filter((x) => x != null && x !== '').map(Number).find(Number.isFinite);
      const ra = num(object.ra, data.ra, data.RA, data.RAJ2000, data.RA_ICRS);
      const dec = num(object.dec, data.dec, data.DE, data.DEJ2000, data.DE_ICRS);
      // A catalogue source carries a precise position: only an object
      // within a few arcseconds of it is the same thing. (The 72" default,
      // for a bare tap, would name whatever SIMBAD object lies nearest —
      // at M31's centre an unrelated X-ray source for any faint star.)
      const rec = await fetchSimbadNear(ra, dec, own ? PRECISE_TAP_RADIUS_DEG : undefined);
      const typeLabel = await humanObjectType(rec.otype);
      if (stale()) return;
      renderDetailPanel({
        name: rec.name,
        typeLabel,
        ra: rec.ra,
        dec: rec.dec,
        mag: rec.mag,
        spType: rec.spType,
        distanceText: rec.distancePc ? `${rec.distancePc.toFixed(1)} pc (from parallax)` : null,
        // The lookup names the mirror that actually answered.
        source: rec.source || 'SIMBAD (CDS Strasbourg), via SIMBAD TAP cone search'
      });
    } catch (err) {
      if (stale()) return;
      // Whatever went wrong (nothing in SIMBAD at that position, SIMBAD
      // unreachable or refusing the query, the device offline), the tapped
      // source's own catalogue record is the honest answer, not an error.
      if (own) {
        renderDetailPanel({ ...own, source: `${own.source}; ${err?.noMatch ? NO_SIMBAD_MATCH : SIMBAD_NOT_CHECKED}` });
        return;
      }
      console.warn('Object lookup failed:', err);
      showToast(TAP_NO_DETAILS_MSG, 'error');
      closeDetailPanel();
    }
  });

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

  // Everything interactive is wired. This marks the chrome ready; the boot
  // screen actually lifts once the sky has also begun to paint (bootbar.js),
  // so the cover masks the initial tile-in instead of vanishing over black.
  boot({ done: true });
}

// On-page debug console for devices without dev tools (phones): append
// ?debug=1 to the URL and every console error / unhandled rejection is
// mirrored into a scrollable pane you can screenshot.
function initDebugConsole() {
  if (!new URLSearchParams(location.search).has('debug')) return;
  const pane = document.createElement('div');
  pane.id = 'debug-pane';
  document.body.appendChild(pane);
  const log = (kind, msg) => {
    const line = document.createElement('div');
    line.textContent = `[${kind}] ${msg}`;
    pane.appendChild(line);
    pane.scrollTop = pane.scrollHeight;
  };
  for (const kind of ['error', 'warn']) {
    const orig = console[kind].bind(console);
    console[kind] = (...args) => { orig(...args); log(kind, args.map(a => a instanceof Error ? `${a.message}\n${a.stack}` : String(a)).join(' ')); };
  }
  window.addEventListener('error', e => log('error', e.message + (e.filename ? ` @ ${e.filename}:${e.lineno}` : '')));
  window.addEventListener('unhandledrejection', e => log('rejection', String(e.reason?.message || e.reason)));
  log('info', `debug console active — aladin.js ${typeof window.A === 'undefined' ? 'NOT LOADED' : 'loaded'}, UA: ${navigator.userAgent}`);
}

// Persistent (non-toast) failure banner: if the sky engine can't start there
// is no app to speak of, so the user must see why, not a 15-second toast.
function showFatalError(message, title = 'The sky engine failed to start') {
  console.error('Project Planetarium fatal:', message);
  document.getElementById('fatal-banner')?.remove();
  const banner = document.createElement('div');
  banner.id = 'fatal-banner';
  banner.setAttribute('role', 'alert');
  const h = document.createElement('h2');
  h.textContent = title;
  const p = document.createElement('p');
  p.textContent = `Reason: ${message}`;
  const tips = document.createElement('p');
  tips.textContent = 'Things to check: you are online; no content blocker or school/work network is blocking the sky-survey servers; and Lockdown Mode is off for this site. Then reload.';
  const btn = document.createElement('button');
  btn.textContent = 'Reload';
  btn.className = 'btn-primary';
  btn.addEventListener('click', () => location.reload());
  banner.append(h, p, tips, btn);
  document.body.appendChild(banner);
}

initDebugConsole();
main().catch(err => {
  boot({ done: true, force: true }); // force: no sky is coming, and the banner (z:150) sits below the boot screen (z:400)
  // The banner says it in plain words; the exception itself (whose text can
  // be anything, and means nothing to a visitor) goes to the console.
  console.error('Project Planetarium: startup failed:', err);
  showFatalError('the app could not finish starting. The details are in the browser console.');
});
