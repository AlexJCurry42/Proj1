// Map of the universe: pointer, touch and wheel input turned into camera
// moves. The demo's minimum (ENGINE-DESIGN.md 3.2): one finger or the left
// mouse button orbits about the focus, a pinch or the wheel zooms about the
// point under the fingers or cursor. Momentum, pan, double-tap and fly-to
// are the navigation stream's (js/types/map-engine.js: Navigator, AttachInput).
// Any touch, click or wheel stops a flight in progress where it is.

/** Radians of orbit per CSS pixel of drag. */
const ORBIT_RAD_PER_PX = 0.005;
/** Zoom per wheel pixel, as a power of e: 100 px of wheel is a factor of 1.2. */
const WHEEL_ZOOM_PER_PX = 0.0018;
/** A wheel "line" (Firefox's deltaMode 1) in pixels. */
const WHEEL_LINE_PX = 16;

/**
 * @param {HTMLCanvasElement} canvas
 * @param {import('../types/map-engine.js').Camera} camera
 * @param {{viewport:() => import('../types/map-engine.js').Viewport, wake:() => void, onExplore:() => void,
 *          navigator?: {stop: () => void}}} hooks
 * @returns {{detach:() => void}}
 */
export function attachInput(canvas, camera, { viewport, wake, onExplore, navigator: flights }) {
  const pointers = new Map();   // pointerId -> {x, y} in canvas CSS px
  /** @param {MouseEvent} e */
  const local = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const pair = () => {
    const [a, b] = [...pointers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  /** @param {PointerEvent} e */
  const down = (e) => {
    canvas.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, local(e));
    flights?.stop();
    onExplore();
  };
  /** @param {PointerEvent} e */
  const move = (e) => {
    const was = pointers.get(e.pointerId);
    if (!was) return;
    const now = local(e);
    if (pointers.size === 1) {
      camera.orbit(-(now.x - was.x) * ORBIT_RAD_PER_PX, (now.y - was.y) * ORBIT_RAD_PER_PX);
      pointers.set(e.pointerId, now);
    } else if (pointers.size === 2) {
      const before = pair();
      pointers.set(e.pointerId, now);
      const after = pair();
      if (before.span > 0 && after.span > 0) camera.zoomAt(after.x, after.y, before.span / after.span, viewport());
    } else {
      pointers.set(e.pointerId, now);
    }
    wake();
  };
  /** @param {PointerEvent} e */
  const up = (e) => { pointers.delete(e.pointerId); };
  /** @param {WheelEvent} e */
  const wheel = (e) => {
    e.preventDefault();
    flights?.stop();
    const px = e.deltaY * (e.deltaMode === 1 ? WHEEL_LINE_PX : 1);
    const at = local(e);
    camera.zoomAt(at.x, at.y, Math.exp(px * WHEEL_ZOOM_PER_PX), viewport());
    onExplore();
    wake();
  };

  canvas.style.touchAction = 'none';
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', wheel, { passive: false });
  return {
    detach() {
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
      canvas.removeEventListener('wheel', wheel);
      pointers.clear();
    }
  };
}
