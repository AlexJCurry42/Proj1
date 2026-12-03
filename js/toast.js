// Project Planetarium — toasts: one notification at a time. (Split out of
// js/ui.js unchanged.)

import { makeDismissable } from './gestures.js';

// One notification at a time. Bursts are common here (layer load + engine
// hint + tour caption can all fire together) and stacked toasts flood the
// sky, so a new message replaces the current one; repeating the same
// message just extends its stay instead of re-animating.
/** A toast and its exit. @typedef {HTMLDivElement & {__dismiss: () => void}} ToastElement */

/** @type {ToastElement | null} */
let activeToast = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let activeTimer = null;

/** @param {string} message @param {'info' | 'error' | string} [kind] @param {number} [timeoutMs] */
export function showToast(message, kind = 'info', timeoutMs = 6000) {
  // index.html always has the container.
  const container = /** @type {HTMLElement} */ (document.getElementById('toast-container'));

  if (activeToast && activeToast.textContent === message && !activeToast.classList.contains('toast-out')) {
    clearTimeout(activeTimer ?? undefined);
    activeTimer = setTimeout(activeToast.__dismiss, timeoutMs);
    return;
  }
  if (activeToast) {
    clearTimeout(activeTimer ?? undefined);
    activeToast.remove(); // replaced instantly: never two on screen
  }

  // ONE announcement mechanism: the container is the live region (errors
  // assertive, the rest polite). A role=alert/status on each toast as well
  // made screen readers announce the same message twice.
  container.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
  const el = /** @type {ToastElement} */ (document.createElement('div'));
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
