// Project Planetarium — what the start of the app tells the person: the boot
// cover's milestones, the persistent failure banner, and the ?debug=1 pane.
// (Split out of js/app.js; the startup card for a sky engine that could not
// start was added with js/capabilities.js. docs/how-it-works/startup.md.)

// The boot cover (js/bootbar.js, a classic script that runs before any
// module) listens for these on document: a milestone reached, or done.
/** @param {{to?: number, expectMs?: number, done?: boolean, force?: boolean}} detail */
export const boot = (detail) => document.dispatchEvent(new CustomEvent('dsa:boot', { detail }));

// On-page debug console for devices without dev tools (phones): append
// ?debug=1 to the URL and every console error / unhandled rejection is
// mirrored into a scrollable pane you can screenshot.
export function initDebugConsole() {
  if (!new URLSearchParams(location.search).has('debug')) return;
  const pane = document.createElement('div');
  pane.id = 'debug-pane';
  document.body.appendChild(pane);
  /** @param {string} kind @param {string} msg */
  const log = (kind, msg) => {
    const line = document.createElement('div');
    line.textContent = `[${kind}] ${msg}`;
    pane.appendChild(line);
    pane.scrollTop = pane.scrollHeight;
  };
  for (const kind of /** @type {const} */ (['error', 'warn'])) {
    const orig = console[kind].bind(console);
    console[kind] = (...args) => { orig(...args); log(kind, args.map(a => a instanceof Error ? `${a.message}\n${a.stack}` : String(a)).join(' ')); };
  }
  window.addEventListener('error', e => log('error', e.message + (e.filename ? ` @ ${e.filename}:${e.lineno}` : '')));
  window.addEventListener('unhandledrejection', e => log('rejection', String(e.reason?.message || e.reason)));
  log('info', `debug console active — aladin.js ${typeof /** @type {any} */ (window).A === 'undefined' ? 'NOT LOADED' : 'loaded'}, UA: ${navigator.userAgent}`);
}

// Persistent (non-toast) failure banner, for a failure after the sky engine
// started (a module that broke while wiring the app) and for a lost graphics
// context. A sky engine that could not start gets the startup card below
// instead. `tips` replaces the default advice, which is about downloads: a
// graphics problem is never put down to the network, and no advice asks the
// person to weaken the browser's protection (master specification 11.1).
const DEFAULT_TIPS = 'Things to check: you are online, and no content blocker or school or work network is blocking the sky-survey servers. Then reload.';
/** @param {string} message @param {string} [title] @param {string} [tips] */
export function showFatalError(message, title = 'The sky engine failed to start', tips = DEFAULT_TIPS) {
  console.error('Project Planetarium fatal:', message);
  document.getElementById('fatal-banner')?.remove();
  const banner = document.createElement('div');
  banner.id = 'fatal-banner';
  banner.setAttribute('role', 'alert');
  const h = document.createElement('h2');
  h.textContent = title;
  const p = document.createElement('p');
  p.textContent = `Reason: ${message}`;
  const tipsEl = document.createElement('p');
  tipsEl.textContent = tips;
  const btn = document.createElement('button');
  btn.textContent = 'Reload';
  btn.className = 'btn-primary';
  btn.addEventListener('click', () => location.reload());
  banner.append(h, p, tipsEl, btn);
  document.body.appendChild(banner);
}

/**
 * The startup card: why the sky view did not start (js/capabilities.js's
 * diagnosis), what the person can do, what still works, and the diagnostic
 * report to copy. It sits below the top bar, clear of the search box, and
 * folds to one line (Hide) so the rest of the app stays usable. "Try again"
 * is offered only where trying again can help, and only as a button: the app
 * never reloads by itself. The report stays on the device (the console, and
 * the clipboard when the person asks).
 * @param {import('./capabilities.js').Diagnosis} diagnosis
 * @param {string} report
 * @param {string} stillWorks  what the app can still do without the sky
 */
export function showStartupFailure(diagnosis, report, stillWorks) {
  document.getElementById('startup-failure')?.remove();
  /** @template {keyof HTMLElementTagNameMap} K @param {K} tag @param {string} [cls] @param {string} [text] @returns {HTMLElementTagNameMap[K]} */
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  };
  const card = el('section', 'glass-panel');
  card.id = 'startup-failure';
  card.setAttribute('role', 'alert');
  card.setAttribute('aria-labelledby', 'startup-failure-title');
  card.dataset.kind = diagnosis.kind;
  const body = el('div', 'startup-body');
  const h = el('h2', '', diagnosis.title);
  h.id = 'startup-failure-title';
  const actions = el('ul', 'startup-actions');
  for (const a of diagnosis.actions) actions.appendChild(el('li', '', a));
  const row = el('div', 'startup-row');
  if (diagnosis.retry) {
    const retry = el('button', 'glass-btn small wide startup-retry', 'Try again');
    retry.addEventListener('click', () => location.reload());
    row.appendChild(retry);
  }
  const copy = el('button', 'glass-btn small wide startup-copy', 'Copy diagnostic report');
  const text = el('textarea', 'startup-report');
  text.readOnly = true;
  text.value = report;
  text.hidden = true;
  text.setAttribute('aria-label', 'Diagnostic report');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(report);
      copy.textContent = 'Copied';
    } catch (err) {
      // No clipboard permission: show the text, selected, to copy by hand.
      copy.textContent = 'Copy the report below';
      text.hidden = false;
      text.focus();
      text.select();
    }
  });
  const hide = el('button', 'glass-btn small wide startup-hide', 'Hide');
  const reopen = el('button', 'glass-btn small wide startup-reopen', 'Sky view unavailable: why?');
  reopen.hidden = true;
  hide.addEventListener('click', () => { foldStartupFailure(); reopen.focus({ preventScroll: true }); });
  reopen.addEventListener('click', () => {
    card.classList.remove('collapsed');
    body.hidden = false;
    reopen.hidden = true;
    hide.focus({ preventScroll: true });
  });
  row.append(copy, hide);
  body.append(h, el('p', '', diagnosis.reason), actions, el('p', 'startup-still', stillWorks), row, text);
  card.append(body, reopen);
  document.body.appendChild(card);
}

/** Fold the startup card to its one-line form (nothing happens when there is none). */
export function foldStartupFailure() {
  const card = document.getElementById('startup-failure');
  if (!card || card.classList.contains('collapsed')) return;
  card.classList.add('collapsed');
  /** @type {HTMLElement} */ (card.querySelector('.startup-body')).hidden = true;
  /** @type {HTMLElement} */ (card.querySelector('.startup-reopen')).hidden = false;
}
