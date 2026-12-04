// Project Planetarium — UI chrome: the global keyboard (Escape order, the
// shortcuts sheet, focus traps), the About/credits modal and red-light
// night-vision mode. Toasts (js/toast.js), the detail panel
// (js/detailpanel.js), the lightbox (js/lightbox.js), SIMBAD lookups
// (js/simbad.js), coordinate formatting (js/coordformat.js), dismiss
// gestures (js/gestures.js) and the "Show me something cool" flights
// (js/tours.js) were split out of this file unchanged.

import { SHELL_VERSION } from './version.js';
import { closeLightbox } from './lightbox.js';
import { dispatch } from './commands.js';

/**
 * An element index.html always has (the same lookup, typed as present).
 * @param {string} id @returns {HTMLElement}
 */
const byId = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
const detailPanel = () => byId('detail-panel');

// ------------------------------------------------------ Global keyboard ---

// Focus restoration for the shortcuts sheet: closing a dialog must return
// the keyboard where it was, not drop it on <body>.
/** @type {Element | null} */
let sheetOpener = null;
function restoreSheetFocus() {
  try { /** @type {HTMLElement | null} */ (sheetOpener)?.focus?.(); } catch (err) { /* element gone */ }
  sheetOpener = null;
}

/** Escape dismisses the topmost surface; Tab is trapped inside open modals. */
export function initKeyboard() {
  /** @param {KeyboardEvent} e */
  const typing = (e) => {
    const t = /** @type {HTMLElement | null} */ (e.target);
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      // Let the search field's native Escape (clear text) win while focused.
      if (e.target && /** @type {Element} */ (e.target).id === 'search-input') return;
      if (document.getElementById('lightbox')) { closeLightbox(); return; }
      const sheet = document.getElementById('shortcuts-sheet');
      if (sheet && !sheet.hidden) { sheet.hidden = true; restoreSheetFocus(); return; }
      const about = byId('about-modal');
      if (!about.hidden) { byId('about-close').click(); return; }
      // The time panel had its own uncoordinated Escape listener, so one
      // press closed it AND the topmost surface at once. It lives in the
      // precedence chain now (below About, above the detail panel).
      const timePanel = document.getElementById('time-panel');
      if (timePanel && !timePanel.hidden) { timePanel.hidden = true; return; }
      if (!detailPanel().hidden) void dispatch({ type: 'object.close' });
      return;
    }
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === '/') {
      e.preventDefault();
      document.getElementById('search-input')?.focus();
    } else if (e.key === '+' || e.key === '=') {
      document.getElementById('zoom-in')?.click();
    } else if (e.key === '-' || e.key === '_') {
      document.getElementById('zoom-out')?.click();
    } else if (e.key === '?') {
      const sheet = document.getElementById('shortcuts-sheet');
      if (!sheet) return;
      // Never stack over the About dialog — one modal at a time.
      if (!byId('about-modal').hidden) return;
      if (sheet.hidden) {
        // Opening: remember where focus came from, move it into the
        // dialog, keep Tab inside — the standard modal contract.
        sheetOpener = document.activeElement;
        sheet.hidden = false;
        document.getElementById('shortcuts-close')?.focus();
      } else {
        sheet.hidden = true;
        restoreSheetFocus();
      }
    }
  });
  trapFocus(byId('shortcuts-sheet'));
  document.getElementById('shortcuts-close')?.addEventListener('click', () => {
    byId('shortcuts-sheet').hidden = true;
    restoreSheetFocus();
  });
}

// First-visit orientation lives in js/guide.js (the click-through guided
// tour); the old static tips card it replaced was rendered from here.

/** @param {HTMLElement} container */
function trapFocus(container) {
  container.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    /** @type {NodeListOf<HTMLElement>} */
    const focusables = container.querySelectorAll('button, a[href], select, input, [tabindex]:not([tabindex="-1"])');
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
}

// NOTE: the modal first-run onboarding was retired deliberately — a welcome
// dialog stands between a new user and the sky. Discovery happens in place
// instead: the view-mode and "Show me something cool" buttons breathe until
// first pressed (see the .nudge pattern in app.js/style.css).

// --------------------------------------------------------------- About modal ---

export function initAboutModal() {
  const modal = byId('about-modal');
  byId('about-content').innerHTML = `
    <h2>Project Planetarium</h2>
    <p>Project Planetarium: a browser-based window on the whole sky, built with <a href="https://aladin.cds.unistra.fr/AladinLite/" target="_blank" rel="noopener">Aladin Lite v3</a>, streaming imagery and catalog data live from public astronomical archives.</p>
    <h3>Imagery &amp; sky rendering</h3>
    <ul>
      <li><strong>Aladin Lite v3.9.0-beta</strong> &mdash; CDS, Observatoire de Strasbourg &amp; CNRS. Bundled with this app as a <em>modified</em> copy (the changes are listed in <a href="https://github.com/AlexJCurry42/Proj1/blob/main/js/vendor/aladin/PATCHES.md" target="_blank" rel="noopener">js/vendor/aladin/PATCHES.md</a> in the repository); LGPL-3.0-or-later, <a href="https://github.com/cds-astro/aladin-lite" target="_blank" rel="noopener">upstream source</a></li>
      <li><strong>satellite.js</strong> (SGP4 propagation) &mdash; MIT license, bundled</li>
      <li>The spectrum rail holds nine bands, from visible light to infrared: SDSS9, Pan-STARRS, DESI LS, DSS2 and Gaia in visible light; 2MASS and SPHEREx in the near-infrared; unWISE and AllWISE further out in the infrared</li>
      <li>SDSS9, Pan-STARRS DR1, DSS2, 2MASS and AllWISE HiPS surveys, created by CDS and served from mirrors at NASA/IPAC, ESA, CSIRO, STScI and China-VO (CDS itself is the last resort for DSS2 and 2MASS)</li>
      <li><strong>DESI Legacy Imaging Surveys</strong> (DR10; DR11 as fallback), colour HiPS created and served by CDS, Strasbourg &mdash; credit: Legacy Surveys / D. Lang (Perimeter Institute)</li>
      <li><strong>Gaia DR4 star map</strong> &mdash; ESA/Gaia/DPAC, served by ESA's ESASky (the DR3 map is the fallback). Built from the measured brightness of the individual stars Gaia observed, not from photographs</li>
      <li><strong>SPHEREx</strong> &mdash; NASA/JPL-Caltech/IPAC; the quick-release colour mosaic, HiPS created and served by CDS, Strasbourg</li>
      <li><strong>unWISE</strong> &mdash; NASA/IPAC, reprocessing by D. Lang, A. Meisner and D. Schlegel; HiPS by CDS, Strasbourg</li>
    </ul>
    <p class="hint">DESI Legacy Surveys, SPHEREx and unWISE are served by CDS in Strasbourg alone, so while CDS is unreachable those three bands cannot load (the rail says so and stays on the band you were viewing); every other band has mirrors elsewhere.</p>
    <p class="hint">Why do bright stars look blotchy up close? The DSS2 optical imagery comes from photographic sky-survey plates: a bright star saturated the emulsion, and the red and blue exposures were taken years apart, so their images don't quite align — the orange/blue/black cores are plate artifacts, not real structure. Other bands (2MASS, Pan-STARRS) have their own, different bright-star artifacts. The <strong>Clean bright stars</strong> checkbox (layer dock → Display) covers those cores with a synthetic glow — positioned, sized and colored from the Yale Bright Star Catalogue — and can be switched off any time to see the raw observations.</p>
    <p class="hint">Want the sharpest possible view of a region? Slide the spectrum rail to <strong>Pan-STARRS</strong> — a modern CCD survey, far deeper and cleaner than the classic photographic DSS2 (it covers the sky north of declination −30°) — or, where it has data, to <strong>DESI LS</strong>, deeper still (it covers roughly half the sky, away from the Milky Way's plane). Every stop on the rail is real observational data, displayed exactly as the archives serve it — no post-processing — so image quality is set by each survey's telescope and era, not by your screen.</p>
    <p class="hint">The <strong>Gaia</strong> stop is a different kind of picture. ESA's Gaia spacecraft never photographed the sky: it measured the position, brightness and colour of each star individually, and this map adds up that measured light. It has no plate seams or saturated star cores, but it stops being sharp sooner than DSS2 when you zoom in, and nebulae and galaxies show only where Gaia resolved individual points in them.</p>
    <h3>Catalogs</h3>
    <ul>
      <li><strong>SIMBAD</strong> astronomical database &mdash; CDS, Strasbourg; queried through its mirror at the Center for Astrophysics | Harvard &amp; Smithsonian (CfA), with CDS as the fallback</li>
      <li><strong>VizieR</strong> catalog service &mdash; CDS, Strasbourg, including the Million Quasars (Milliquas) catalog</li>
      <li><strong>Gaia</strong> DR3 &mdash; ESA / Gaia Data Processing and Analysis Consortium</li>
      <li><strong>NASA Exoplanet Archive</strong> &mdash; NASA/IPAC, operated by Caltech</li>
      <li>Messier &amp; NGC/IC positions curated from standard published (SEDS/OpenNGC-derived) coordinates</li>
      <li>The full NGC/IC catalogue from <strong>OpenNGC</strong> by Mattia Verga, licensed <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a> (<a href="https://github.com/mattiaverga/OpenNGC" target="_blank" rel="noopener">source</a>)</li>
      <li>Constellation figures, names and IAU boundaries from the <strong>d3-celestial</strong> project (Olaf Frohn, BSD-3-Clause), based on Stellarium sky-culture data. Copyright (c) 2015, Olaf Frohn. All rights reserved. Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met: (1) Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer. (2) Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution. (3) Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission. THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.</li>
      <li><strong>DESI DR1</strong> redshifts power the Cosmic web 3-D mode &mdash; DESI Collaboration, obtained via the NOIRLab Astro Data Lab TAP service. Every point is a real spectroscopic measurement (a uniform random subsample of 3 million of DESI DR1's 18.7 million redshifts); the only modeling is redshift &rarr; distance, computed with flat Planck-2018 &Lambda;CDM</li>
    </ul>
    <h3>Black holes &amp; satellites</h3>
    <ul>
      <li>Stellar-mass black hole X-ray binaries curated from the <strong>BlackCAT</strong> catalog (Corral-Santana et al. 2016) and subsequent literature</li>
      <li>Sgr A* and M87* parameters from the <strong>Event Horizon Telescope Collaboration</strong> and <strong>GRAVITY Collaboration</strong></li>
      <li><strong>CelesTrak</strong> orbital element set (TLE) for the International Space Station</li>
    </ul>
    <h3>Name resolution</h3>
    <p>Object search first checks the app's own catalogue of notable objects (no network), then asks the CDS <strong>Sesame</strong> name resolver, which queries SIMBAD, NED and VizieR &mdash; through its CfA Harvard mirror, with CDS as the fallback.</p>
    <h3>Photographs &amp; artist impressions</h3>
    <p>Object photographs are real mission and observatory images — NASA/JPL-Caltech, NASA/ESA Hubble, ESO, ALMA, MESSENGER, Cassini, Voyager, New Horizons, and the Event Horizon Telescope Collaboration — served via <strong>Wikimedia Commons</strong> and credited individually beneath each image. Famous exoplanets use official NASA/ESO artist impressions.</p>
    <h3>Object descriptions</h3>
    <p>Short descriptions of notable objects are adapted (trimmed to two sentences) from <strong>Wikipedia</strong>, licensed <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a>; each one links to its source article. They are bundled with the app — showing them sends no request to Wikipedia.</p>
    <h3>Procedural renders</h3>
    <p>Objects without real imagery fall back to <strong>procedural illustrations</strong> generated in-browser from published parameters (planet class, stellar temperature, accretion physics) — never passed off as observations, and labeled as such.</p>
    <h3>Privacy</h3>
    <p><strong>No tracking by this app, ever.</strong> No analytics, no cookies, no accounts. Preferences (layers, night-vision mode) live only in your browser's local storage. The horizon overlay and Sky&nbsp;Now read your location and motion sensors on this device. Your location is rounded to about 11&nbsp;km (0.1&deg;) on the device before the app uses it, and the app never stores it or sends it anywhere as a location.</p>
    <p class="hint">To show the sky at all, the app necessarily talks to public astronomy services: imagery tiles stream from survey mirrors at NASA/IPAC (IRSA), STScI (MAST, hosted on Amazon S3), ESA (ESASky), CSIRO (CASDA) and China-VO, plus CDS Strasbourg, the only host of the DESI Legacy Surveys, SPHEREx and unWISE bands and a last resort for DSS2 and 2MASS; catalogue lookups and name searches go to SIMBAD, VizieR and Sesame (the CfA Harvard mirror or CDS); photographs load from Wikimedia Commons. Like any web request, those providers see standard connection metadata (your IP address, the tiles, sky regions or object names requested). The app adds no identifiers and no profiling. One thing to know: while Sky&nbsp;Now is in use the view points straight up, at the sky directly above you. The point straight overhead, together with the time, gives away where you are on Earth (both latitude and longitude, to within about 11&nbsp;km), and the view's centre is what catalogue layers ask those services about and what a shared link contains. So while Sky&nbsp;Now is in use, catalogue requests and any link you share reveal your approximate location. Move the view away from straight up first if you would rather they did not.</p>
    <h3>Open source</h3>
    <p>MIT-licensed. Source, bug reports and suggestions: <a href="https://github.com/AlexJCurry42/Proj1" target="_blank" rel="noopener">github.com/AlexJCurry42/Proj1</a>. Curated data last reviewed July 2026.</p>
    <p class="hint">Every dataset should be cited per its provider's own guidelines in any derived publication. This tool is for exploration and education, not a substitute for primary catalogs. Planet/Moon positions are geocentric and approximate (±arcminutes; Moon up to ~1° due to parallax).</p>
    <p class="hint">Tip: press <strong>?</strong> on a keyboard for controls and shortcuts; tap the little coordinates readout (bottom right) to learn what RA/Dec mean.</p>
    <p class="hint">App build: shell ${SHELL_VERSION}.</p>
  `;
  /** @type {Element | null} */
  let aboutReturnFocus = null;
  const open = () => {
    aboutReturnFocus = document.activeElement;
    modal.hidden = false;
    byId('about-close').focus();
  };
  byId('about-toggle').addEventListener('click', open);
  document.getElementById('brand-btn')?.addEventListener('click', open);
  const close = () => {
    modal.hidden = true;
    /** @type {HTMLElement | null} */ (aboutReturnFocus)?.focus?.({ preventScroll: true });
  };
  byId('about-close').addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  trapFocus(byId('about-card'));
}

// ---------------------------------------------------------- Red-light mode ---

export function initRedlightToggle() {
  const btn = byId('redlight-toggle');
  /** @param {boolean} active */
  const apply = (active) => {
    document.body.classList.toggle('redlight', active);
    btn.setAttribute('aria-pressed', String(active));
  };
  try { apply(localStorage.getItem('dsa-redlight') === '1'); } catch (err) { /* private mode */ }
  btn.addEventListener('click', () => {
    const active = !document.body.classList.contains('redlight');
    apply(active);
    try { localStorage.setItem('dsa-redlight', active ? '1' : '0'); } catch (err) { /* private mode */ }
  });
}

// --------------------------------------------------------------- Rail toggle ---
