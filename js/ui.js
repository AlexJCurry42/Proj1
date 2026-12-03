// Project Planetarium — UI chrome: toasts, object detail panel, sky destinations,
// about/credits modal, red-light night-vision mode.

import { fetchJSON, fetchFromMirrors } from './net.js';
import { tapQueryUrl, parseTapJson, serviceCredit, SIMBAD_PAGE_URL } from './services.js';
import { SHELL_VERSION } from './version.js';
import { constellationAt } from './constellation.js';
import { readPref, writePref } from './prefs.js';
import { flightStart, panelOpen, panelClose } from './sound.js';
import { attachRenderIfFamous } from './render3d.js';
import { attachDescription } from './descriptions.js';
import { riseSet, raDecToVec, vecToRaDec, angularSepDeg } from './astro.js';
import { cachedObserver } from './observer.js';
import { appNow } from './clock.js';
import { SURVEYS } from './spectrum.js';
import { motionOK } from './motion.js';

let objectTypesDict = null;
const simbadCache = new Map(); // "ra,dec,radius" (rounded) -> result

// ---------------------------------------------------------------- Toasts ---

// One notification at a time. Bursts are common here (layer load + engine
// hint + tour caption can all fire together) and stacked toasts flood the
// sky, so a new message replaces the current one; repeating the same
// message just extends its stay instead of re-animating.
let activeToast = null;
let activeTimer = null;

export function showToast(message, kind = 'info', timeoutMs = 6000) {
  const container = document.getElementById('toast-container');

  if (activeToast && activeToast.textContent === message && !activeToast.classList.contains('toast-out')) {
    clearTimeout(activeTimer);
    activeTimer = setTimeout(activeToast.__dismiss, timeoutMs);
    return;
  }
  if (activeToast) {
    clearTimeout(activeTimer);
    activeToast.remove(); // replaced instantly: never two on screen
  }

  // ONE announcement mechanism: the container is the live region (errors
  // assertive, the rest polite). A role=alert/status on each toast as well
  // made screen readers announce the same message twice.
  container.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  const msgSpan = document.createElement('span');
  msgSpan.className = 'toast-msg';
  msgSpan.textContent = message;
  const closeBtn = document.createElement('button');
  closeBtn.className = 'toast-close';
  closeBtn.setAttribute('aria-label', 'Dismiss');
  closeBtn.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><line x1="7" y1="7" x2="17" y2="17"/><line x1="17" y1="7" x2="7" y2="17"/></svg>';
  el.append(msgSpan, closeBtn);
  container.appendChild(el);
  activeToast = el;
  closeBtn.addEventListener('click', () => el.__dismiss());
  makeDismissable(el, () => el.__dismiss());

  el.__dismiss = () => {
    if (activeToast === el) { activeToast = null; activeTimer = null; }
    // Graceful exit: play the out animation, then remove (with a safety
    // timeout so reduced-motion users aren't left with a stuck toast).
    el.classList.add('toast-out');
    el.addEventListener('animationend', () => el.remove(), { once: true });
    setTimeout(() => el.remove(), 500);
  };
  activeTimer = setTimeout(el.__dismiss, timeoutMs);
}

// ------------------------------------------------------- Object type dict ---

async function loadObjectTypesDict() {
  if (objectTypesDict) return objectTypesDict;
  try {
    objectTypesDict = await fetchJSON('data/object_types.json');
  } catch (err) {
    objectTypesDict = {};
    showToast('Could not load object-type dictionary; raw codes will be shown.', 'error');
  }
  return objectTypesDict;
}

export async function humanObjectType(code) {
  if (!code) return 'Unknown type';
  const dict = await loadObjectTypesDict();
  return Object.prototype.hasOwnProperty.call(dict, code) ? dict[code] : code;
}

// ----------------------------------------------------------- Coord format ---

export function toSexagesimalRA(raDeg) {
  // Round to 0.1 s of time FIRST, then decompose, so 59.96 s carries into the
  // next minute instead of printing the invalid "60.0s".
  let ds = Math.round((((raDeg % 360) + 360) % 360) / 15 * 36000); // deciseconds
  ds = ds % 864000;
  const hh = Math.floor(ds / 36000);
  const mm = Math.floor((ds % 36000) / 600);
  const ss = (ds % 600) / 10;
  return `${String(hh).padStart(2, '0')}h ${String(mm).padStart(2, '0')}m ${ss.toFixed(1).padStart(4, '0')}s`;
}

export function toSexagesimalDec(decDeg) {
  const sign = decDeg < 0 ? '-' : '+';
  // Same carry-safe rounding, in tenths of an arcsecond.
  let das = Math.round(Math.abs(decDeg) * 36000);
  const dd = Math.floor(das / 36000);
  const mm = Math.floor((das % 36000) / 600);
  const ss = (das % 600) / 10;
  return `${sign}${String(dd).padStart(2, '0')}° ${String(mm).padStart(2, '0')}' ${ss.toFixed(1).padStart(4, '0')}"`;
}

// -------------------------------------------------------------- SIMBAD TAP --

/** On-demand cone-search of SIMBAD's TAP service around a clicked sky position.
 *  The default radius (72") suits a tap on the sky itself; a tap on a
 *  catalogue source with a precise position passes a few arcseconds, so the
 *  nearest SIMBAD object is not presented as the thing tapped when it is
 *  merely nearby. No object within the radius throws with `noMatch` set. */
export async function fetchSimbadNear(ra, dec, radiusDeg = 0.02) {
  // Never let bad inputs reach the ADQL string — "CIRCLE('ICRS', undefined,…)"
  // is a guaranteed HTTP 400 from the TAP parser.
  const raNum = Number(ra), decNum = Number(dec);
  if (!Number.isFinite(raNum) || !Number.isFinite(decNum)) {
    throw new Error('this source did not report usable coordinates');
  }
  const raQ = raNum.toFixed(6), decQ = decNum.toFixed(6);
  // The radius is part of the query, so it must be part of the key — a
  // same-position lookup at a different radius is a different answer.
  const key = `${raQ},${decQ},${radiusDeg}`;
  if (simbadCache.has(key)) return simbadCache.get(key);

  // Minimal, parser-safe ADQL: no joins, and the DISTANCE expression is
  // selected under an alias then ordered by the alias — the pattern SIMBAD's
  // own TAP examples use. (Magnitude is skipped deliberately; the compound
  // flux join this replaced was 400-ing on the strict grammar.)
  const query =
    `SELECT TOP 1 oid, main_id, otype, ra, dec, plx_value, sp_type, ` +
    `DISTANCE(POINT('ICRS', ra, dec), POINT('ICRS', ${raQ}, ${decQ})) AS dist ` +
    `FROM basic ` +
    `WHERE CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', ${raQ}, ${decQ}, ${radiusDeg})) = 1 ` +
    `ORDER BY dist ASC`;

  // Through the mirror failover (js/services.js): the CfA mirror first while
  // the CDS host is down. A failure throws with a `kind` (js/net.js); the
  // tap handler has its own fixed wording for it (js/app.js) and never
  // shows the error's message.
  const { data: json, mirror } = await fetchFromMirrors('simbadTap', (base) => tapQueryUrl(base, query), { parse: parseTapJson });
  const rows = json.data || [];
  if (!rows.length) {
    // Not a failure of the service: nothing catalogued within the radius.
    // The tap handler shows the tapped source's own record instead when it
    // has one (js/app.js).
    const err = new Error('No SIMBAD object found at this position');
    err.noMatch = true;
    throw err;
  }

  const cols = (json.metadata || []).map(m => m.name);
  const row = rows[0];
  const get = (name) => row[cols.indexOf(name)];

  const result = {
    name: get('main_id'),
    otype: get('otype'),
    ra: get('ra'),
    dec: get('dec'),
    distancePc: get('plx_value') ? 1000 / get('plx_value') : null,
    spType: get('sp_type') || null,
    mag: null,
    // The credit names the server that actually answered.
    source: `${serviceCredit('simbadTap', mirror)}, via SIMBAD TAP cone search`
  };

  // V magnitude via a SEPARATE query so a schema hiccup in the flux table
  // can never break the main lookup (a compound join here once 400-ed).
  // It joins on `oid`, an internal id of the server that answered above, so
  // it is pinned to that same mirror — another server's oid would name a
  // different object.
  try {
    const oid = Number(get('oid'));
    if (Number.isInteger(oid)) {
      const magQuery = `SELECT V FROM allfluxes WHERE oidref = ${oid}`;
      const { data: magJson } = await fetchFromMirrors('simbadTap', (base) => tapQueryUrl(base, magQuery),
        { parse: parseTapJson, pin: mirror.url });
      const v = magJson.data?.[0]?.[0];
      if (v != null) result.mag = v;
    }
  } catch (err) { /* magnitude is a bonus, never a blocker */ }

  simbadCache.set(key, result);
  return result;
}

// --------------------------------------------------------------- Detail panel ---

const detailPanel = () => document.getElementById('detail-panel');
const detailContent = () => document.getElementById('detail-content');

// The detail panel has THREE async writers (sky tap, search submit,
// suggestion pick) — each guards against itself, but only a SHARED epoch
// can stop a slow writer from overwriting a newer one's panel (or
// reopening a dismissed one). Every render/close bumps it; every async
// writer captures it before awaiting and re-checks before rendering.
let detailEpoch = 0;
export const currentDetailEpoch = () => detailEpoch;

export function closeDetailPanel() {
  detailEpoch++;
  if (!detailPanel().hidden) panelClose();
  // If the keyboard was inside the panel (✕ or Escape), hand it back to the
  // sky container instead of letting it drop to <body> — the panel's opener
  // is usually a canvas tap, so there is no single control to return to.
  if (detailPanel().contains(document.activeElement)) {
    document.getElementById('aladin-lite-div')?.focus?.({ preventScroll: true });
  }
  detailPanel().hidden = true;
  detailContent().innerHTML = '';
}

// ------------------------------------------------------------- Lightbox ---

let lightboxReturnFocus = null;

export function openLightbox(src, caption) {
  closeLightbox();
  lightboxReturnFocus = document.activeElement;
  const lb = document.createElement('div');
  lb.id = 'lightbox';
  lb.setAttribute('role', 'dialog');
  lb.setAttribute('aria-label', caption || 'Enlarged image');
  const img = document.createElement('img');
  img.src = src;
  img.alt = caption || '';
  const cap = document.createElement('p');
  cap.textContent = caption || '';
  const btn = document.createElement('button');
  btn.className = 'glass-btn small';
  btn.id = 'lightbox-close';
  btn.setAttribute('aria-label', 'Close enlarged image');
  btn.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><line x1="7" y1="7" x2="17" y2="17"/><line x1="17" y1="7" x2="7" y2="17"/></svg>';
  btn.addEventListener('click', closeLightbox);
  lb.addEventListener('click', (e) => { if (e.target === lb) closeLightbox(); });
  lb.append(img, cap, btn);
  document.body.appendChild(lb);
  btn.focus();
}

export function closeLightbox() {
  const lb = document.getElementById('lightbox');
  if (!lb) return;
  lb.remove();
  lightboxReturnFocus?.focus?.({ preventScroll: true });
  lightboxReturnFocus = null;
}

// ------------------------------------------------------ Global keyboard ---

/** Escape dismisses the topmost surface; Tab is trapped inside open modals. */
/**
 * Swipe-to-dismiss for cards and toasts: a horizontal drag past the
 * threshold slides the element away and calls onDismiss; short drags
 * spring back. Drags that begin on buttons/links/inputs are ignored so
 * every explicit control keeps working.
 */
export function makeDismissable(el, onDismiss, baseTransform = '') {
  let startX = null, startY = null, dx = 0, active = false;
  const setX = (x) => { el.style.transform = `${baseTransform} translateX(${x}px)`.trim(); };
  el.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button, a, input, select')) return;
    startX = e.clientX; startY = e.clientY; dx = 0; active = true;
    el.setPointerCapture?.(e.pointerId);
  });
  el.addEventListener('pointermove', (e) => {
    if (!active) return;
    dx = e.clientX - startX;
    if (Math.abs(e.clientY - startY) > 60 && Math.abs(dx) < 30) {
      // Escaped vertically: restore EVERYTHING the drag touched — a leaked
      // inline opacity/transition left survivors faded and unanimated.
      active = false;
      el.style.transform = '';
      el.style.opacity = '';
      el.style.transition = '';
      return;
    }
    el.style.transition = 'none';
    setX(dx);
    el.style.opacity = String(Math.max(0.25, 1 - Math.abs(dx) / 180));
  });
  const end = () => {
    if (!active) return;
    active = false;
    if (Math.abs(dx) > 70) {
      el.style.transition = 'transform 0.18s ease, opacity 0.18s ease';
      setX(dx > 0 ? 400 : -400);
      el.style.opacity = '0';
      setTimeout(() => { el.style.cssText = ''; onDismiss(); }, 180);
    } else {
      el.style.transition = 'transform 0.2s ease, opacity 0.2s ease';
      el.style.transform = '';
      el.style.opacity = '';
    }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

// Focus restoration for the shortcuts sheet: closing a dialog must return
// the keyboard where it was, not drop it on <body>.
let sheetOpener = null;
function restoreSheetFocus() {
  try { sheetOpener?.focus?.(); } catch (err) { /* element gone */ }
  sheetOpener = null;
}

export function initKeyboard() {
  const typing = (e) => {
    const t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      // Let the search field's native Escape (clear text) win while focused.
      if (e.target && e.target.id === 'search-input') return;
      if (document.getElementById('lightbox')) { closeLightbox(); return; }
      const sheet = document.getElementById('shortcuts-sheet');
      if (sheet && !sheet.hidden) { sheet.hidden = true; restoreSheetFocus(); return; }
      const about = document.getElementById('about-modal');
      if (!about.hidden) { document.getElementById('about-close').click(); return; }
      // The time panel had its own uncoordinated Escape listener, so one
      // press closed it AND the topmost surface at once. It lives in the
      // precedence chain now (below About, above the detail panel).
      const timePanel = document.getElementById('time-panel');
      if (timePanel && !timePanel.hidden) { timePanel.hidden = true; return; }
      if (!detailPanel().hidden) closeDetailPanel();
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
      if (!document.getElementById('about-modal').hidden) return;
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
  trapFocus(document.getElementById('shortcuts-sheet'));
  document.getElementById('shortcuts-close')?.addEventListener('click', () => {
    document.getElementById('shortcuts-sheet').hidden = true;
    restoreSheetFocus();
  });
}

// First-visit orientation lives in js/guide.js (the click-through guided
// tour); the old static tips card it replaced was rendered from here.

function trapFocus(container) {
  container.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const focusables = container.querySelectorAll('button, a[href], select, input, [tabindex]:not([tabindex="-1"])');
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
}

export function showDetailLoading() {
  detailEpoch++;
  detailPanel().hidden = false;
  detailContent().innerHTML = `<p id="detail-loading">Loading object details…</p>`;
}

/**
 * Render the object detail panel.
 * obj: { name, aliases, typeLabel, ra, dec, mag, distanceText, badges, extraRows, source, approxNote }
 */
export function renderDetailPanel(obj) {
  detailEpoch++;
  const wasHidden = detailPanel().hidden;
  detailPanel().hidden = false;
  if (wasHidden) panelOpen();
  const rows = [];
  rows.push(row('RA (ICRS)', `${toSexagesimalRA(obj.ra)} / ${obj.ra.toFixed(5)}°`));
  rows.push(row('Dec (ICRS)', `${toSexagesimalDec(obj.dec)} / ${obj.dec.toFixed(5)}°`));
  if (obj.mag !== undefined && obj.mag !== null) rows.push(row('Magnitude', obj.mag));
  if (obj.spType) rows.push(row('Spectral type', obj.spType));
  if (obj.distanceText) rows.push(row('Distance', obj.distanceText));
  const constName = constellationAt(obj.ra, obj.dec); // IAU determination; null until the zone table's first fetch
  if (constName) rows.push(row('Constellation', constName));
  for (const r of visibilityRows(obj)) rows.push(r);
  for (const [label, value] of obj.extraRows || []) rows.push(row(label, value));

  const nameForLinks = encodeURIComponent(obj.name || '');
  const badges = (obj.badges || []).map(b => `<span class="badge-eht">${escapeHtml(b)}</span>`).join('');

  detailContent().innerHTML = `
    <h3>${escapeHtml(obj.name || 'Unknown object')}${badges}</h3>
    <span class="dtype">${escapeHtml(obj.typeLabel || 'Unknown type')}</span>
    ${obj.aliases && obj.aliases.length ? `<p class="hint">Also known as: ${escapeHtml(obj.aliases.join(', '))}</p>` : ''}
    <div class="desc-slot" hidden></div>
    <div class="drows">${rows.join('')}</div>
    ${obj.approxNote ? `<p class="approx-note">⚠ ${escapeHtml(obj.approxNote)}</p>` : ''}
    ${obj.source ? `<p class="hint">Source: ${escapeHtml(obj.source)}</p>` : ''}
    <div class="dlinks">
      <a href="${SIMBAD_PAGE_URL}?Ident=${nameForLinks}" target="_blank" rel="noopener">SIMBAD</a>
      <a href="https://ned.ipac.caltech.edu/cgi-bin/objsearch?objname=${nameForLinks}" target="_blank" rel="noopener">NED</a>
      <a href="https://en.wikipedia.org/w/index.php?search=${nameForLinks}" target="_blank" rel="noopener">Wikipedia</a>
    </div>
  `;
  // Famous objects (and every black hole) get a procedural 3-D render,
  // inserted between the type chip and the data rows; notable objects get
  // their bundled two-sentence description. Both fire-and-forget — the slot
  // element, recreated by every render, is how a stale call detects that a
  // newer panel replaced this one while its lookup was in flight.
  const slot = detailContent().querySelector('.desc-slot');
  attachRenderIfFamous(detailContent(), obj, slot);
  attachDescription(slot, obj);
  // Move keyboard focus into the freshly-opened panel (a11y), without
  // yanking it on every re-render while the panel is already open.
  if (wasHidden) document.getElementById('detail-close').focus({ preventScroll: true });
}

function row(label, value) {
  return `<div class="drow"><span>${escapeHtml(label)}</span><span>${escapeHtml(String(value))}</span></div>`;
}

// "Visible tonight" rows: is this object up in YOUR sky, and when does it
// rise and set? Shown only when the observer's location is already known —
// some feature the user chose (horizon, satellites, Sky Now) asked for it;
// the detail panel itself never triggers a permission prompt. Uses the app
// clock, so the rows follow the time scrubber.
function visibilityRows(obj) {
  if (obj.skyVisibility === false) return []; // e.g. satellites: too fast for fixed-point rise/set
  const obs = cachedObserver();
  if (!obs || !Number.isFinite(obj.ra) || !Number.isFinite(obj.dec)) return [];
  const rows = [];
  try {
    const rs = riseSet(obj.ra, obj.dec, obs.lat, obs.lon, appNow());
    rows.push(row('In your sky', rs.altNow >= 0
      ? `Up now — ${Math.round(rs.altNow)}° above the horizon`
      : 'Below the horizon right now'));
    const fmt = (d) => d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    if (rs.circumpolar) {
      rows.push(row('Rises / sets', 'Never sets from your latitude — up every clear night'));
    } else if (rs.neverRises) {
      rows.push(row('Rises / sets', 'Never rises from your latitude'));
    } else {
      rows.push(row('Rises / sets', `Rises ${fmt(rs.rise)} · sets ${fmt(rs.set)}`));
    }
  } catch (err) { /* a bad coordinate must not break the panel */ }
  return rows;
}

const escapeDiv = document.createElement('div');
function escapeHtml(str) {
  escapeDiv.textContent = str;
  return escapeDiv.innerHTML;
}

export function initDetailPanelClose() {
  document.getElementById('detail-close').addEventListener('click', closeDetailPanel);
  const panel = document.getElementById('detail-panel');
  makeSheetDraggable(panel, panel, closeDetailPanel);
}

// ------------------------------------------------- Mobile sheet gestures ---

const isPhone = () => window.matchMedia('(max-width: 640px)').matches;

/**
 * Swipe-down-to-dismiss for mobile bottom sheets. A drag can start from the
 * grabber, or from anywhere in the sheet while its scroller sits at the top.
 * The sheet follows the finger; past ~90 px (or a quick flick) it dismisses,
 * otherwise it springs back.
 */
function makeSheetDraggable(sheet, scroller, onDismiss) {
  let startY = null, curY = 0, dragging = false, startT = 0;

  sheet.addEventListener('touchstart', (e) => {
    if (!isPhone()) return;
    const fromGrabber = !!e.target.closest('.sheet-grabber');
    if (!fromGrabber && scroller && scroller.scrollTop > 2) return;
    startY = e.touches[0].clientY;
    startT = Date.now();
    curY = 0;
    dragging = false;
  }, { passive: true });

  sheet.addEventListener('touchmove', (e) => {
    if (startY == null || !isPhone()) return;
    const dy = e.touches[0].clientY - startY;
    if (!dragging && dy > 8) dragging = true;
    if (dragging) {
      if (e.cancelable) e.preventDefault(); // the gesture owns this move, not the scroller
      curY = Math.max(0, dy);
      sheet.style.transition = 'none';
      sheet.style.transform = `translateY(${curY}px)`;
    }
  }, { passive: false });

  const end = () => {
    if (startY == null) return;
    const velocity = curY / Math.max(Date.now() - startT, 1); // px/ms
    sheet.style.transition = '';
    if (dragging && (curY > 90 || velocity > 0.55)) onDismiss();
    // Clear the inline transform on the next frame so the stylesheet's
    // transition animates the sheet the rest of the way (down or back up).
    requestAnimationFrame(() => { sheet.style.transform = ''; });
    startY = null; curY = 0; dragging = false;
  };
  sheet.addEventListener('touchend', end);
  sheet.addEventListener('touchcancel', end);

  // A plain tap on the grabber also dismisses.
  sheet.querySelector('.sheet-grabber')?.addEventListener('click', onDismiss);
}

// ------------------------------------------------- Show me something cool ---

export async function initTours(aladin, spectrum) {
  let tours;
  try {
    tours = (await fetchJSON('data/tours.json')).destinations;
  } catch (err) {
    showToast('Could not load the sky destinations.', 'error');
    return;
  }
  const btn = document.getElementById('cool-btn');
  if (!btn) return;

  // A shuffle bag: every press is a surprise, and nothing repeats until
  // every destination has been seen once. Fisher–Yates — a sort(random)
  // comparator is a known non-uniform shuffle.
  let bag = [];
  function draw() {
    if (!bag.length) {
      bag = [...tours];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
    }
    return bag.pop();
  }

  // Each press is ONE continuous camera arc — the van Wijk & Nuij (2003)
  // optimal pan-zoom path, the same math behind d3/Google-Earth flights.
  // The old three-act choreography (rise, engine glide, descend) stopped
  // dead twice at the act seams and guessed the glide's landing time; here
  // position and zoom follow a single hyperbolic geodesic at constant
  // perceived velocity, so the camera never halts or kinks mid-journey.
  // Pressing again mid-flight starts the next from wherever the view is;
  // touching the sky hands control back instantly.
  let flightToken = 0;
  document.getElementById('sky-wrap')?.addEventListener('pointerdown', () => {
    flightToken++;
  }, true);

  const RHO = 1.42, RHO2 = RHO * RHO, RHO4 = RHO2 * RHO2;
  function flyPath(toRa, toDec, toFov, token, onProgress) {
    return new Promise((resolve) => {
      let ra0, dec0, w0;
      try { [ra0, dec0] = aladin.getRaDec(); w0 = aladin.getFov()[0]; } catch (err) { resolve(false); return; }
      if (!Number.isFinite(w0) || w0 <= 0) { resolve(false); return; }
      const p0 = raDecToVec(ra0, dec0);
      const p1 = raDecToVec(toRa, toDec);
      const d = angularSepDeg(p0, p1); // pan distance, degrees
      const w1 = Math.max(0.02, toFov); // "width" = field of view

      // The path: u(s) = pan progress along the great circle (0..d), w(s) =
      // field of view. Both come from one hyperbolic geodesic in (u, w)
      // space — it widens exactly enough to cross the distance and narrows
      // into the target with no separate zoom-out/zoom-in phases.
      let S, uOf, wOf;
      if (d < 0.02) { // pure zoom: the geodesic degenerates to an exponential
        S = Math.abs(Math.log(w1 / w0)) / RHO;
        const k = w1 < w0 ? -1 : 1;
        uOf = () => 0;
        wOf = (s) => w0 * Math.exp(k * RHO * s);
      } else {
        const b0 = (w1 * w1 - w0 * w0 + RHO4 * d * d) / (2 * w0 * RHO2 * d);
        const b1 = (w1 * w1 - w0 * w0 - RHO4 * d * d) / (2 * w1 * RHO2 * d);
        const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
        const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
        S = (r1 - r0) / RHO;
        uOf = (s) => (w0 / RHO2) * (Math.cosh(r0) * Math.tanh(RHO * s + r0) - Math.sinh(r0));
        wOf = (s) => w0 * Math.cosh(r0) / Math.cosh(RHO * s + r0);
      }
      if (!(S > 1e-6) || !Number.isFinite(S)) { // already there
        try { aladin.gotoRaDec(toRa, toDec); aladin.setFoV(w1); } catch (err) { /* engine hiccup */ }
        resolve(true);
        return;
      }
      // Constant perceived velocity: duration scales with path length.
      const ms = Math.min(4200, Math.max(1800, S * 820));

      // True slerp along the great circle (vecMix is an nlerp — fine for
      // short drawing segments, visibly non-uniform across half the sky).
      const om = d * Math.PI / 180, so = Math.sin(om);
      const posAt = (f) => {
        if (so < 1e-6) return [toRa, toDec];
        const ka = Math.sin((1 - f) * om) / so;
        const kb = Math.sin(f * om) / so;
        const { ra, dec } = vecToRaDec([
          p0[0] * ka + p1[0] * kb, p0[1] * ka + p1[1] * kb, p0[2] * ka + p1[2] * kb
        ]);
        return [ra, dec];
      };

      const t0 = performance.now();
      let expected = null; // what WE last set, read back (engine may clamp)
      const step = (t) => {
        if (token !== flightToken) { resolve(false); return; }
        // External steering — gyro tracking engaging, a search fly-to —
        // moves the camera between our frames. Detect it and yield: two
        // animators fighting over the view is the worst kind of jank.
        if (expected) {
          try {
            const fovNow = aladin.getFov()[0];
            const [raNow, decNow] = aladin.getRaDec();
            const posErr = angularSepDeg(raDecToVec(raNow, decNow), raDecToVec(expected[1], expected[2]));
            if (Math.abs(fovNow - expected[0]) > expected[0] * 0.05 + 0.01 ||
                posErr > Math.max(1, fovNow * 0.1)) {
              resolve(false);
              return;
            }
          } catch (err) { /* transient read failure: keep flying */ }
        }
        const u01 = Math.min(1, (t - t0) / ms);
        const s = S * u01;
        const frac = d < 0.02 ? u01 : Math.max(0, Math.min(1, uOf(s) / d));
        const [ra, dec] = posAt(frac);
        try {
          aladin.setFoV(Math.max(0.02, wOf(s)));
          aladin.gotoRaDec(ra, dec);
          expected = [aladin.getFov()[0], ...aladin.getRaDec()];
        } catch (err) { /* engine hiccup: skip this frame */ }
        onProgress?.(u01, ms);
        if (u01 < 1) { requestAnimationFrame(step); return; }
        try { aladin.gotoRaDec(toRa, toDec); aladin.setFoV(w1); } catch (err) { /* engine hiccup */ }
        resolve(true);
      };
      requestAnimationFrame(step);
    });
  }

  btn.addEventListener('click', async () => {
    // Not while the cosmic-web 3-D mode owns the viewport: a flight would
    // animate the hidden 2-D camera and its caption would leak over the
    // takeover (the sky-tap that normally cancels a flight is unreachable
    // under the cosmos canvas).
    if (document.body.classList.contains('cosmos-on')) return;
    const t = draw();
    const token = ++flightToken;
    // The caption is withheld until the object is actually on screen: it
    // appears after touchdown, once the wavelength reveal has settled.
    // (A canceled or superseded flight never shows its caption at all.)
    const announce = () => {
      if (token === flightToken) showToast(`${t.name} — ${t.caption}`, 'info', 12000);
    };
    // Arm the crosshair card's stand-down NOW — it identifies the
    // destination at touchdown, before the delayed caption exists, and the
    // same text popping twice was the original bug.
    window.dispatchEvent(new CustomEvent('dsa:destination-announced', { detail: { ra: t.ra, dec: t.dec } }));

    if (!motionOK()) {
      aladin.gotoRaDec(t.ra, t.dec);
      if (spectrum && t.survey) {
        const v = spectrum.valueForSurveyId(t.survey);
        if (v != null) spectrum.setValue(v, { settle: true });
      }
      aladin.setFoV(t.fov_deg);
      announce(); // no animation to wait out
      return;
    }

    // Unlock the zoom floor for the destination survey now, so the descent
    // can't slam into the CURRENT survey's floor mid-path (the fade's settle
    // re-locks the proper range on arrival).
    const destFloor = SURVEYS.find(s => s.id === t.survey)?.minFov;
    try { aladin.setFoVRange?.(Math.min(destFloor ?? 0.02, t.fov_deg), 320); } catch (err) { /* older builds */ }

    // The wavelength reveal rides the final 45% of the arc — the fast pan
    // happens in one steady light, and the new survey breathes in as the
    // camera settles onto the destination.
    let fadeStarted = false;
    const startFade = (msLeft) => {
      if (fadeStarted || !spectrum || !t.survey) return;
      fadeStarted = true;
      spectrum.fadeToSurvey(t.survey, Math.max(700, msLeft + 500));
    };

    let landed = false;
    flightStart(); // the departure swell rides the arc
    try {
      landed = await flyPath(t.ra, t.dec, t.fov_deg, token, (u01, ms) => {
        if (u01 >= 0.55) startFade(ms * (1 - u01));
      });
      if (landed) {
        startFade(900);
        // The reveal fade runs ~1.4 s past touchdown; the caption follows it.
        setTimeout(announce, 1500);
      }
    } finally {
      if (token === flightToken) {
        // Canceled before any fade could settle: re-lock the zoom limits
        // for the survey we're actually still on.
        if (!landed && !fadeStarted) spectrum?.setValue?.(spectrum.getValue(), { settle: true });
      }
    }
  });
}

// NOTE: the modal first-run onboarding was retired deliberately — a welcome
// dialog stands between a new user and the sky. Discovery happens in place
// instead: the view-mode and "Show me something cool" buttons breathe until
// first pressed (see the .nudge pattern in app.js/style.css).

// --------------------------------------------------------------- About modal ---

export function initAboutModal() {
  const modal = document.getElementById('about-modal');
  document.getElementById('about-content').innerHTML = `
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
  let aboutReturnFocus = null;
  const open = () => {
    aboutReturnFocus = document.activeElement;
    modal.hidden = false;
    document.getElementById('about-close').focus();
  };
  document.getElementById('about-toggle').addEventListener('click', open);
  document.getElementById('brand-btn')?.addEventListener('click', open);
  const close = () => {
    modal.hidden = true;
    aboutReturnFocus?.focus?.({ preventScroll: true });
  };
  document.getElementById('about-close').addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  trapFocus(document.getElementById('about-card'));
}

// ---------------------------------------------------------- Red-light mode ---

export function initRedlightToggle() {
  const btn = document.getElementById('redlight-toggle');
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

