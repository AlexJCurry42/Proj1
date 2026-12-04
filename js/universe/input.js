// Map of the universe: pointer, touch and wheel input turned into camera
// moves. The demo's minimum (ENGINE-DESIGN.md 3.2): one finger or the left
// mouse button orbits about the focus, a pinch or the wheel zooms about the
// point under the fingers or cursor. Momentum, pan, double-tap and fly-to
// are the navigation stream's (js/types/map-engine.js: Navigator, AttachInput).
// Any touch, click or wheel stops a flight in progress where it is.
// A tap (one finger or the left button, down and up within TAP_SLOP_PX and
// TAP_MAX_MS, no second finger at any moment) is handed to `onTap`: the mode
// opens the card of what is under it (decision 17). A drag or pinch never is.

/** Radians of orbit per CSS pixel of drag. */
const ORBIT_RAD_PER_PX = 0.005;
/** Zoom per wheel pixel, as a power of e: 100 px of wheel is a factor of 1.2. */
const WHEEL_ZOOM_PER_PX = 0.0018;
/** A wheel "line" (Firefox's deltaMode 1) in pixels. */
const WHEEL_LINE_PX = 16;
/** A press that travels farther than this (CSS px) is a drag, not a tap. */
export const TAP_SLOP_PX = 8;
/** A press held longer than this (ms) is not a tap. */
export const TAP_MAX_MS = 600;

/**
 * Whether a finished press was a tap: one pointer throughout, barely moved, quickly released.
 * @param {{travelPx: number, ms: number, pointers: number, cancelled?: boolean}} press
 *        travelPx: farthest distance from where it went down; pointers: most pointers down at once
 */
export function isTap({ travelPx, ms, pointers, cancelled = false }) {
  return !cancelled && pointers === 1 && travelPx <= TAP_SLOP_PX && ms <= TAP_MAX_MS;
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {import('../types/map-engine.js').Camera} camera
 * @param {{viewport:() => import('../types/map-engine.js').Viewport, wake:() => void, onExplore:() => void,
 *          navigator?: {stop: () => void}, onTap?: (x: number, y: number) => void}} hooks  `onTap`: canvas CSS px
 * @returns {{detach:() => void}}
 */
export function attachInput(canvas, camera, { viewport, wake, onExplore, navigator: flights, onTap }) {
  const pointers = new Map();   // pointerId -> {x, y} in canvas CSS px
  /** The press under way, from the first pointer down to the last up. @type {{x: number, y: number, t0: number, travel: number, pointers: number, cancelled: boolean} | null} */
  let press = null;
  /** @param {MouseEvent} e */
  const local = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const pair = () => {
    const [a, b] = [...pointers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.hypot(a.x - b.x, a.y - b.y) };
  };

  /** @param {PointerEvent} e */
  const down = (e) => {
    canvas.setPointerCapture?.(e.pointerId);
    const at = local(e);
    pointers.set(e.pointerId, at);
    if (!press) press = { ...at, t0: e.timeStamp, travel: 0, pointers: 0, cancelled: e.button > 0 };
    press.pointers = Math.max(press.pointers, pointers.size);
    flights?.stop();
    onExplore();
  };
  /** @param {PointerEvent} e */
  const move = (e) => {
    const was = pointers.get(e.pointerId);
    if (!was) return;
    const now = local(e);
    if (press) press.travel = Math.max(press.travel, Math.hypot(now.x - press.x, now.y - press.y));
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
  const up = (e) => {
    if (!pointers.delete(e.pointerId) || pointers.size || !press) return;
    const p = press;
    press = null;
    if (isTap({ travelPx: p.travel, ms: e.timeStamp - p.t0, pointers: p.pointers, cancelled: p.cancelled || e.type === 'pointercancel' })) onTap?.(p.x, p.y);
  };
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
      press = null;
    }
  };
}
