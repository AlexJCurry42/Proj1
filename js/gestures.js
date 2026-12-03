// Project Planetarium — dismiss gestures shared by cards, toasts and sheets:
// swipe sideways to dismiss a card or a toast, swipe down to close a phone's
// bottom sheet. (Split out of js/ui.js unchanged.)

/**
 * Swipe-to-dismiss for cards and toasts: a horizontal drag past the
 * threshold slides the element away and calls onDismiss; short drags
 * spring back. Drags that begin on buttons/links/inputs are ignored so
 * every explicit control keeps working.
 * @param {HTMLElement} el @param {() => void} onDismiss @param {string} [baseTransform]
 */
export function makeDismissable(el, onDismiss, baseTransform = '') {
  let startX = 0, startY = 0, dx = 0, active = false;
  /** @param {number} x */
  const setX = (x) => { el.style.transform = `${baseTransform} translateX(${x}px)`.trim(); };
  el.addEventListener('pointerdown', (e) => {
    if (/** @type {Element} */ (e.target).closest('button, a, input, select')) return;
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

// ------------------------------------------------- Mobile sheet gestures ---

const isPhone = () => window.matchMedia('(max-width: 640px)').matches;

/**
 * Swipe-down-to-dismiss for mobile bottom sheets. A drag can start from the
 * grabber, or from anywhere in the sheet while its scroller sits at the top.
 * The sheet follows the finger; past ~90 px (or a quick flick) it dismisses,
 * otherwise it springs back.
 * @param {HTMLElement} sheet @param {HTMLElement | null} scroller @param {() => void} onDismiss
 */
export function makeSheetDraggable(sheet, scroller, onDismiss) {
  /** @type {number | null} */
  let startY = null;
  let curY = 0, dragging = false, startT = 0;

  sheet.addEventListener('touchstart', (e) => {
    if (!isPhone()) return;
    const fromGrabber = !!/** @type {Element} */ (e.target).closest('.sheet-grabber');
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
