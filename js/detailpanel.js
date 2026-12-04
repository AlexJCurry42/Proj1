// Project Planetarium — the object detail panel: one panel, three async
// writers kept in order by a shared epoch. (Split out of js/ui.js unchanged.)

import { SIMBAD_PAGE_URL } from './services.js';
import { constellationAt } from './constellation.js';
import { panelOpen, panelClose } from './sound.js';
import { attachRenderIfFamous } from './render3d.js';
import { attachDescription } from './descriptions.js';
import { riseSet } from './astro.js';
import { cachedObserver } from './observer.js';
import { appNow } from './clock.js';
import { toSexagesimalRA, toSexagesimalDec } from './coordformat.js';
import { makeSheetDraggable } from './gestures.js';

// index.html always has the panel and its content element.
const detailPanel = () => /** @type {HTMLElement} */ (document.getElementById('detail-panel'));
const detailContent = () => /** @type {HTMLElement} */ (document.getElementById('detail-content'));

/**
 * What the panel shows for one object. Writers: the sky tap (js/app.js),
 * search (js/searchui.js), the ISS (js/iss.js).
 * @typedef {Object} DetailObject
 * @property {string} [name]
 * @property {string[]} [aliases]
 * @property {string} [typeLabel]
 * @property {number} ra          ICRS degrees
 * @property {number} dec
 * @property {number | string | null} [mag]
 * @property {string | null} [spType]
 * @property {string | null} [distanceText]
 * @property {string[]} [badges]
 * @property {[string, unknown][]} [extraRows]
 * @property {string} [source]
 * @property {string} [approxNote]
 * @property {boolean} [skyVisibility]  false: no rise/set rows (satellites move too fast)
 * @property {import('./render3d.js').RenderEntry} [render]
 */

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

export function showDetailLoading() {
  detailEpoch++;
  detailPanel().hidden = false;
  detailContent().innerHTML = `<p id="detail-loading">Loading object details…</p>`;
}

/**
 * Render the object detail panel.
 * @param {DetailObject} obj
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
  const badges = (obj.badges || []).map((/** @type {string} */ b) => `<span class="badge-eht">${escapeHtml(b)}</span>`).join('');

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
  const slot = /** @type {HTMLElement | null} */ (detailContent().querySelector('.desc-slot'));
  attachRenderIfFamous(detailContent(), obj, slot);
  attachDescription(slot, obj);
  // Move keyboard focus into the freshly-opened panel (a11y), without
  // yanking it on every re-render while the panel is already open.
  if (wasHidden) /** @type {HTMLElement} */ (document.getElementById('detail-close')).focus({ preventScroll: true });
}

/** @param {string} label @param {unknown} value */
function row(label, value) {
  return `<div class="drow"><span>${escapeHtml(label)}</span><span>${escapeHtml(String(value))}</span></div>`;
}

// "Visible tonight" rows: is this object up in YOUR sky, and when does it
// rise and set? Shown only when the observer's location is already known —
// some feature the user chose (horizon, satellites, Sky Now) asked for it;
// the detail panel itself never triggers a permission prompt. Uses the app
// clock, so the rows follow the time scrubber.
/** @param {DetailObject} obj @returns {string[]} */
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
    const fmt = (/** @type {Date} */ d) => d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    if (rs.circumpolar) {
      rows.push(row('Rises / sets', 'Never sets from your latitude — up every clear night'));
    } else if (rs.neverRises) {
      rows.push(row('Rises / sets', 'Never rises from your latitude'));
    } else {
      // Neither circumpolar nor never rising: both times exist.
      rows.push(row('Rises / sets', `Rises ${fmt(/** @type {Date} */ (rs.rise))} · sets ${fmt(/** @type {Date} */ (rs.set))}`));
    }
  } catch (err) { /* a bad coordinate must not break the panel */ }
  return rows;
}

const escapeDiv = document.createElement('div');
/** @param {string} str */
function escapeHtml(str) {
  escapeDiv.textContent = str;
  return escapeDiv.innerHTML;
}

export function initDetailPanelClose() {
  /** @type {HTMLElement} */ (document.getElementById('detail-close')).addEventListener('click', closeDetailPanel);
  const panel = detailPanel();
  makeSheetDraggable(panel, panel, closeDetailPanel);
}
