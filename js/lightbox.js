// Project Planetarium — the enlarged-image lightbox. (Split out of js/ui.js
// unchanged.)

/** @type {Element | null} */
let lightboxReturnFocus = null;

/** @param {string} src @param {string} [caption] */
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
  /** @type {HTMLElement | null} */ (lightboxReturnFocus)?.focus?.({ preventScroll: true });
  lightboxReturnFocus = null;
}
