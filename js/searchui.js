// Project Planetarium — the search box UX: recents dropdown, instant
// suggestions from the curated catalogs, keyboard navigation, and the
// submit → resolve → detail-panel flow. Resolution itself lives in
// js/search.js; the suggestion index in js/suggest.js.

import { runSearch, supersedeSearch, getHistory, addToHistory, flyTo, parseCoordinates } from './search.js';
import { querySuggestions, suggestionCoords, findLocalMatch } from './suggest.js';
import { renderDetailPanel, currentDetailEpoch } from './detailpanel.js';
import { humanObjectType } from './simbad.js';
import { serviceCredit } from './services.js';
import { skySession, skyState, whenSky } from './skysession.js';

function debounce(fn, ms) {
  let t = null;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// Search is chrome, not a part of the sky: js/app.js starts it before the
// sky engine, and it works whether or not the sky ever arrives (the
// low-capability mode, js/limitedmode.js). The view is moved through the sky
// session (js/skysession.js): at once when the sky is ready, once it is
// ready when it is still starting (only the newest target), never when it
// is unavailable.
let pendingFlight = null;
function flyWhenSky(ra, dec, fov) {
  const s = skySession();
  if (s) { flyTo(s.aladin, ra, dec, fov); return; }
  if (skyState() === 'unavailable') return;
  const first = !pendingFlight;
  pendingFlight = { ra, dec, fov };
  if (first) {
    whenSky((sky) => {
      const f = pendingFlight;
      pendingFlight = null;
      if (f) flyTo(sky.aladin, f.ra, f.dec, f.fov);
    });
  }
}

export function initSearchUI() {
  const searchForm = document.getElementById('search-form');
  const searchInput = document.getElementById('search-input');
  const historyList = document.getElementById('search-history');
  const suggList = document.getElementById('search-suggestions');
  if (!searchForm || !searchInput) return;
  // First of all: the form is never submitted to the server. Without this a
  // press of Enter reloaded the page whenever the handler below was not yet
  // (or never) attached (defect D1).
  searchForm.addEventListener('submit', (e) => e.preventDefault());
  let currentSuggs = [];
  let activeIdx = -1;
  // Submit token: runSearch already refuses to fly for a superseded search,
  // but the panel render after it awaits one more lookup — guard it too so
  // a slow older submit can't overwrite the newer search's panel. Picking a
  // suggestion supersedes a pending submit the same way.
  let submitSeq = 0;

  // The visible "Searching…" state (aria-busy on the form for assistive
  // tech). It means exactly "a network search that is still the current one
  // is in flight": on while the current submit awaits the resolver, off the
  // moment that one settles OR anything newer supersedes it (another submit,
  // or a picked suggestion). A superseded search skips its own cleanup, so
  // whatever supersedes it clears the state.
  const busyEl = document.createElement('span');
  busyEl.className = 'search-busy';
  busyEl.textContent = 'Searching…';
  busyEl.hidden = true;   // styled by .search-busy in css/style.css
  searchForm.appendChild(busyEl);
  function setBusy(on) {
    busyEl.hidden = !on;
    if (on) searchForm.setAttribute('aria-busy', 'true');
    else searchForm.removeAttribute('aria-busy');
  }

  // DOM nodes + textContent, never innerHTML: history labels and queries are
  // RAW USER INPUT (and suggestion names come from data files) — a query
  // like "<img src=x onerror=…>" must render as text, not execute.
  function itemLi(title, sub, idxAttr, idx) {
    const li = document.createElement('li');
    li.dataset[idxAttr] = String(idx);
    li.role = 'option';
    li.id = `${idxAttr === 'idx' ? 'hist' : 'sugg'}-opt-${idx}`;
    li.setAttribute('aria-selected', 'false');
    li.append(title);
    const s = document.createElement('div');
    s.className = 'item-sub';
    s.textContent = sub;
    li.appendChild(s);
    return li;
  }

  // The combobox contract: aria-expanded mirrors whether EITHER list is
  // open, aria-controls names the open one, aria-activedescendant tracks
  // the keyboard-highlighted option.
  function syncExpanded() {
    const open = !historyList.hidden ? historyList : (!suggList.hidden ? suggList : null);
    searchInput.setAttribute('aria-expanded', String(!!open));
    if (open) searchInput.setAttribute('aria-controls', open.id);
    else {
      searchInput.removeAttribute('aria-controls');
      searchInput.removeAttribute('aria-activedescendant');
    }
  }

  function renderHistory() {
    historyList.replaceChildren(...getHistory().map((h, i) => itemLi(h.label, h.query, 'idx', i)));
  }
  searchInput.addEventListener('focus', () => {
    if (searchInput.value.trim().length >= 2) return;
    renderHistory();
    activeIdx = -1;
    historyList.hidden = getHistory().length === 0;
    syncExpanded();
  });
  searchInput.addEventListener('blur', () => setTimeout(() => {
    historyList.hidden = true;
    suggList.hidden = true;
    syncExpanded();
  }, 150));
  // mousedown, not click — same reason as the suggestion list below: the
  // input's blur hides this list after 150 ms, so a press held longer than
  // that landed on a hidden list and was silently lost.
  historyList.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li');
    if (!li) return;
    e.preventDefault();
    const h = getHistory()[Number(li.dataset.idx)];
    if (!h) return;
    searchInput.value = h.query;
    historyList.hidden = true;
    searchForm.requestSubmit(); // re-run the search, don't just fill the box
  });

  // Instant suggestions from the app's own curated objects (no network —
  // but the FIRST query awaits the catalog files, so a slow first call can
  // outlive later keystrokes; the token keeps only the newest one's list).
  let suggSeq = 0;
  const runSuggest = debounce(async () => {
    const token = ++suggSeq;
    const suggs = await querySuggestions(searchInput.value);
    if (token !== suggSeq) return;
    currentSuggs = suggs;
    activeIdx = -1;
    if (!currentSuggs.length) { suggList.hidden = true; syncExpanded(); return; }
    historyList.hidden = true;
    suggList.replaceChildren(...currentSuggs.map((s, i) => itemLi(s.name, s.typeLabel, 'i', i)));
    suggList.hidden = false;
    syncExpanded();
  }, 140);
  searchInput.addEventListener('input', () => {
    if (searchInput.value.trim().length >= 2) runSuggest();
    else { suggSeq++; suggList.hidden = true; syncExpanded(); }
  });

  function pickSuggestion(s) {
    const c = suggestionCoords(s);
    if (!c) return;
    supersedeSearch(); // a slow pending submit must not fly us away later
    submitSeq++;       // …nor render its panel: it is no longer current
    setBusy(false);
    flyWhenSky(c.ra, c.dec, s.fov ?? 0.8);
    addToHistory({ query: s.name, ra: c.ra, dec: c.dec, label: s.name });
    renderDetailPanel({ name: s.name, typeLabel: s.typeLabel, ra: c.ra, dec: c.dec });
    suggList.hidden = true;
    historyList.hidden = true;
    syncExpanded();
    searchInput.value = s.name;
    searchInput.blur();
  }
  // mousedown, not click: it must beat the input's blur handler.
  suggList.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li');
    if (!li) return;
    e.preventDefault();
    pickSuggestion(currentSuggs[Number(li.dataset.i)]);
  });
  // Arrow/Enter drive WHICHEVER list is open — the history dropdown
  // advertises the same combobox contract and must honor it too.
  searchInput.addEventListener('keydown', (e) => {
    const list = !suggList.hidden ? suggList : (!historyList.hidden ? historyList : null);
    if (!list) return;
    const n = list === suggList ? currentSuggs.length : getHistory().length;
    if (!n) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = ((activeIdx + (e.key === 'ArrowDown' ? 1 : -1)) % n + n) % n;
      [...list.children].forEach((el, i) => {
        el.classList.toggle('active', i === activeIdx);
        el.setAttribute('aria-selected', String(i === activeIdx));
      });
      searchInput.setAttribute('aria-activedescendant',
        `${list === suggList ? 'sugg' : 'hist'}-opt-${activeIdx}`);
    } else if (e.key === 'Enter' && activeIdx >= 0) {
      e.preventDefault();
      if (list === suggList) {
        pickSuggestion(currentSuggs[activeIdx]);
      } else {
        const h = getHistory()[activeIdx];
        if (!h) return;
        searchInput.value = h.query;
        historyList.hidden = true;
        searchForm.requestSubmit();
      }
    }
  });

  searchForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const query = searchInput.value;
    // An empty box searches for nothing, so it supersedes nothing: a search
    // still in flight stays the current one (and stays "Searching…").
    if (!query.trim()) { searchInput.blur(); return; }
    const token = ++submitSeq;
    setBusy(false); // a search still in flight is no longer the current one
    suggList.hidden = true;
    syncExpanded();
    const epoch = currentDetailEpoch();
    // A name the app already knows ("Andromeda", "Ring Nebula", "M31")
    // resolves locally — instantly, and even while the name service is down.
    const coords = parseCoordinates(query);
    if (!coords) {
      const local = await findLocalMatch(query);
      if (token !== submitSeq) return;
      if (local && suggestionCoords(local)) { pickSuggestion(local); return; }
    }
    setBusy(!coords); // coordinates need no network
    let result;
    try {
      result = await runSearch((ra, dec) => flyWhenSky(ra, dec, 0.6), query);
    } finally {
      if (token === submitSeq) setBusy(false);
    }
    renderHistory();
    searchInput.blur();
    // A resolved named object opens its detail card (with media if famous).
    if (result && result.name) {
      const typeLabel = result.otype ? await humanObjectType(result.otype) : 'Astronomical object';
      if (token !== submitSeq || epoch !== currentDetailEpoch()) return;
      renderDetailPanel({
        name: result.name,
        aliases: result.aliases,
        typeLabel,
        ra: result.ra,
        dec: result.dec,
        // The shared credit helper, naming the mirror that answered.
        source: `${serviceCredit('sesame', result.mirror)}, searching SIMBAD, NED and VizieR`
      });
    }
  });
}
