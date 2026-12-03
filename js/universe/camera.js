// Map of the universe: the camera and the per-frame state every layer draws
// from. Double precision throughout; DOM-free and unit-tested.
//
// THE MODEL (ENGINE-DESIGN.md 2.1, 3.1). The camera orbits a movable FOCUS
// at distance d = 10^logD metres, looking at it. Up is always +Z, the north
// celestial pole: no roll, so north never tilts. Zoom is logarithmic, which
// is what makes one gesture feel the same at the globe and at the edge.
//
// WHY A FRAME STATE. The GPU works in float32 and must never see a world
// coordinate (4.4e26 m at the edge, against 1e7 m at the globe). Once per
// frame, frameState() does every large subtraction in float64 and hands the
// layers an immutable FS with the two helpers that turn "where this file or
// body is" into small numbers: ts() for unit meshes and latticeEye() for
// integer lattices. Everything the GPU then handles is measured from the
// eye, in units of d, so it is of order 1 near whatever is being looked at.
//
// This module holds the camera's STATE and its maths. Flights, momentum and
// gestures are the navigation stream's (the Navigator and Input interfaces
// at the end of the file); nothing here moves on its own.

import { EARTH_RADIUS_M, EDGE_RADIUS_M } from './units.js';

/** Field of view across the SHORT side of the viewport. Every pixel threshold in the design was measured at this value. */
export const FOV_SHORT_SIDE_DEG = 40;
/** Pitch stops short of the poles: at +-90 degrees "right" is undefined and the view would spin. */
export const PITCH_LIMIT_RAD = 85 * Math.PI / 180;
/** The near plane, in units of d. The focus is always at depth 1, so the depth buffer sees the same range at every zoom. */
export const NEAR_D = 1e-3;
/** Closest approach to a focused body: 1.15 of its radius. */
export const BODY_CLEARANCE = 1.15;
/** Farthest view, log10 metres: three edge radii, where the whole observable universe fits across the short side. */
export const LOG_D_MAX = Math.log10(3 * EDGE_RADIUS_M);
/** Closest view of Earth, log10 metres. */
export const LOG_D_MIN_EARTH = Math.log10(BODY_CLEARANCE * EARTH_RADIUS_M);
/**
 * Where float64 itself runs out. A focus r metres from Earth is only known
 * to about 2e-16 r, so the view may not be narrower than this fraction of r
 * or the eye's own position would be visibly quantised (measured: 14 px of
 * error at d = 1e-15 r, under 0.002 px at 1e-10 r). The camera enforces it.
 * It lies below every zoom limit the design sets (1.15 radii of a body,
 * 15 kpc for a galaxy), so no view the map offers is lost.
 */
export const FOCUS_PRECISION_FLOOR = 1e-10;

const DEFAULT_YAW = 0.6, DEFAULT_PITCH = 0.3;
const EARTH = Object.freeze([0, 0, 0]);
const INT32_MIN = -2147483648, INT32_MAX = 2147483647;

/** A camera pose: where it looks, from how far, and from which side. */
const pose = (focus, logD, yaw = DEFAULT_YAW, pitch = DEFAULT_PITCH) => Object.freeze({ focus: Object.freeze([...focus]), logD, yaw, pitch });

/**
 * Named views. `whole` is the first thing the mode shows (owner decision 5:
 * the whole observable universe, pulled all the way back); `earth` is where
 * the "Earth" control dives to (focus Earth, 30,000 km out).
 */
export const VIEWS = Object.freeze({
  whole: pose(EARTH, LOG_D_MAX),
  earth: pose(EARTH, Math.log10(3e7))
});

// ---- small vector helpers (float64) ----
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

/** Unit vector from the focus back to the eye. */
function backOf(yaw, pitch) {
  const cp = Math.cos(pitch);
  return [cp * Math.cos(yaw), cp * Math.sin(yaw), Math.sin(pitch)];
}

/**
 * The immutable state of one frame (the FS contract).
 *
 * @typedef {Object} FrameState
 * @property {number[]} eye      eye position, world metres (float64)
 * @property {number[]} focus    what the camera looks at, world metres
 * @property {number} d          eye-to-focus distance, metres
 * @property {number} logD       log10(d)
 * @property {number} yaw
 * @property {number} pitch
 * @property {number[]} right    camera axes as unit vectors in the world frame.
 * @property {number[]} up       The rotation R of the design has these as its
 * @property {number[]} forward  rows: right, up, -forward.
 * @property {number[]} rot      R as a column-major mat3 for GLSL (uRot)
 * @property {number} fx         projection scales: clip.x = cam.x * fx,
 * @property {number} fy         clip.y = cam.y * fy, clip.w = -cam.z
 * @property {number} cssW       viewport in CSS pixels
 * @property {number} cssH
 * @property {number} dpr        device pixels per CSS pixel (capped by the renderer)
 * @property {number} hdrScale   light-target pixels per device pixel
 * @property {number} time       the app clock, ms since the epoch
 * @property {{geocentre:number[], heliocentre:number[], SSB:number[]}} origins
 *           where each data-file origin sits in the world frame at `time`
 * @property {(originM:number[], unitM:number) => {t:number[], s:number}} ts
 *           for a unit mesh or any body-local shape: eye-relative translation
 *           (origin - eye)/d and scale unit/d
 * @property {(centreM:number[], stepM:number) => {cell:number[], frac:number[], stepOverD:number}} latticeEye
 *           for an integer lattice: the lattice node nearest the eye (int32),
 *           the eye's offset from that node in lattice steps (each component
 *           within +-0.5 unless the eye is beyond the int32 range), and step/d
 */

/**
 * Build the frame state for a pose.
 * @param {{focus:number[], logD:number, yaw:number, pitch:number}} view
 * @param {{cssW:number, cssH:number, dpr?:number, hdrScale?:number}} viewport
 * @param {{time?:number, sunM?:number[]}} [at]  the app clock and the Sun's
 *        geocentric position then, in metres (js/planets.js). Heliocentric and
 *        barycentric files are placed at the Sun, always: one float64
 *        translation per file, no distance-dependent switch that could pop.
 * @returns {FrameState}
 */
export function frameState(view, viewport, { time = 0, sunM = EARTH } = {}) {
  const { yaw, pitch, logD } = view;
  const d = 10 ** logD;
  const back = backOf(yaw, pitch);
  const forward = [-back[0], -back[1], -back[2]];
  // right = forward x Z, normalised; up = right x forward. Pitch never
  // reaches the pole (PITCH_LIMIT_RAD), so the cross product is never zero.
  const rl = Math.hypot(forward[0], forward[1]);
  const right = [forward[1] / rl, -forward[0] / rl, 0];
  const up = [
    right[1] * forward[2] - right[2] * forward[1],
    right[2] * forward[0] - right[0] * forward[2],
    right[0] * forward[1] - right[1] * forward[0]
  ];
  const focus = [...view.focus];
  const eye = along(focus, back, d);

  const { cssW, cssH, dpr = 1, hdrScale = 1 } = viewport;
  const tanHalf = Math.tan(FOV_SHORT_SIDE_DEG * Math.PI / 360);
  const aspect = cssW / cssH;
  const fx = aspect >= 1 ? 1 / (tanHalf * aspect) : 1 / tanHalf;
  const fy = aspect >= 1 ? 1 / tanHalf : aspect / tanHalf;

  const sun = Object.freeze([...sunM]);
  return Object.freeze({
    eye: Object.freeze(eye), focus: Object.freeze(focus), d, logD, yaw, pitch,
    right: Object.freeze(right), up: Object.freeze(up), forward: Object.freeze(forward),
    rot: Object.freeze([right[0], up[0], back[0], right[1], up[1], back[1], right[2], up[2], back[2]]),
    fx, fy, cssW, cssH, dpr, hdrScale, time,
    origins: Object.freeze({ geocentre: EARTH, heliocentre: sun, SSB: sun }),
    ts(originM, unitM) {
      return { t: [(originM[0] - eye[0]) / d, (originM[1] - eye[1]) / d, (originM[2] - eye[2]) / d], s: unitM / d };
    },
    latticeEye(centreM, stepM) {
      const cell = [0, 0, 0], frac = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        const e = (eye[k] - centreM[k]) / stepM;
        // The shader subtracts `cell` from each point as INTEGERS, exactly,
        // then subtracts `frac`, which reaches it rounded to float32. The
        // cell is the NEAREST node, not the floor: with |frac| <= 0.5 every
        // node is at least |frac| away along each axis, so that rounding is
        // relative to the point's own offset from the eye. With floor(),
        // frac near 1 carried an absolute error of 3e-8 steps, which is
        // pixels when the step is far larger than d (a star lattice seen
        // from a planet's distance). An eye beyond the int32 range of the
        // lattice is clamped to its end; the rest goes into `frac`, which is
        // then large, but so is the distance to every point.
        cell[k] = clamp(Math.round(e), INT32_MIN, INT32_MAX);
        frac[k] = e - cell[k];
      }
      return { cell, frac, stepOverD: stepM / d };
    }
  });
}

/**
 * Project a world point (float64 metres) to the screen. This is the
 * reference the GPU is tested against.
 * @returns {{x:number, y:number, w:number}|null} CSS pixels from the top
 *          left and depth in units of d; null in front of the near plane.
 */
export function project(fs, pointM) {
  return projectRelative(fs, sub(pointM, fs.eye));
}

/**
 * project() for a point given as its offset from the eye, in metres. Far
 * from Earth the subtraction point - eye is where float64 loses precision,
 * so a caller that holds the offset more exactly than the two positions
 * (the precision probe's exact reference) passes it here.
 */
export function projectRelative(fs, relM) {
  const w = dot(fs.forward, relM) / fs.d;
  if (!(w > NEAR_D)) return null;
  return {
    x: (dot(fs.right, relM) / fs.d * fs.fx / w * 0.5 + 0.5) * fs.cssW,
    y: (0.5 - dot(fs.up, relM) / fs.d * fs.fy / w * 0.5) * fs.cssH,
    w
  };
}

/** The world direction (not normalised: forward component 1) through a screen point in CSS pixels. */
export function screenRay(fs, xCss, yCss) {
  const nx = (xCss / fs.cssW * 2 - 1) / fs.fx, ny = (1 - yCss / fs.cssH * 2) / fs.fy;
  return along(along(fs.forward, fs.right, nx), fs.up, ny);
}

/** Metres spanned by one CSS pixel at the focus. */
export function metresPerPx(fs) {
  return fs.d * 2 / (fs.fy * fs.cssH);
}

/** On-screen size in CSS pixels of a length `sizeM` seen at depth `w` (units of d, as project() returns). */
export function sizePx(fs, sizeM, w) {
  return sizeM / (w * fs.d) * fs.fy * fs.cssH / 2;
}

/**
 * The camera: a pose plus the limits it is held to. One instance per mode
 * session (mode.js keeps it across visits, so a return resumes the view).
 * @param {{focus:number[], logD:number, yaw:number, pitch:number}} [view]
 */
export function createCamera(view = VIEWS.whole) {
  let focus = [0, 0, 0], logD = 0, yaw = 0, pitch = 0;
  // minLogD follows what is focused (BODY_CLEARANCE of a body's radius, or a
  // galaxy's 15 kpc): the navigation stream sets it when the focus changes.
  const limits = { minLogD: LOG_D_MIN_EARTH, maxLogD: LOG_D_MAX, maxFocusM: EDGE_RADIUS_M };

  // The closest view of the current focus: the focused thing's own limit,
  // or float64's (FOCUS_PRECISION_FLOOR), whichever is farther.
  const minLogD = () => Math.max(limits.minLogD, Math.log10(FOCUS_PRECISION_FLOOR * Math.hypot(focus[0], focus[1], focus[2])));

  function set(v) {
    if (v.focus) focus = [...v.focus];
    if (v.logD !== undefined) logD = v.logD;
    if (v.yaw !== undefined) yaw = v.yaw;
    if (v.pitch !== undefined) pitch = v.pitch;
    // The focus may not leave the observable universe (there is nothing to look at beyond it).
    const r = Math.hypot(focus[0], focus[1], focus[2]);
    if (r > limits.maxFocusM) focus = focus.map((x) => x * limits.maxFocusM / r);
    logD = clamp(logD, minLogD(), limits.maxLogD);
    pitch = clamp(pitch, -PITCH_LIMIT_RAD, PITCH_LIMIT_RAD);
    yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));   // keep it in (-pi, pi]: a long orbit must not lose float precision
  }
  set(view);

  return {
    /** The current pose, as a frozen copy. */
    view: () => pose(focus, logD, yaw, pitch),
    /** Jump to a pose; any omitted field keeps its value. Clamped to the limits. */
    set,
    /** Change the zoom range (for a newly focused body or galaxy) and re-clamp. */
    setLimits(next) { Object.assign(limits, next); set({}); },
    /** Turn about the focus by angles in radians (positive pitch raises the eye toward north). */
    orbit(dYaw, dPitch) { set({ yaw: yaw + dYaw, pitch: pitch + dPitch }); },
    /**
     * Zoom by `factor` (new d / old d) about a screen point: the world point
     * under (xCss, yCss) on the plane through the focus stays under it, so
     * pinching on a thing flies toward it.
     */
    zoomAt(xCss, yCss, factor, viewport) {
      const fs = frameState({ focus, logD, yaw, pitch }, viewport);
      // The factor actually applied: at a zoom limit the focus must not
      // move either, or the point under the finger would slide.
      const applied = 10 ** (clamp(logD + Math.log10(factor), minLogD(), limits.maxLogD) - logD);
      const anchor = along(fs.eye, screenRay(fs, xCss, yCss), fs.d);
      set({ focus: along(anchor, sub(focus, anchor), applied), logD: logD + Math.log10(applied) });
    },
    /** The frame state for the current pose: see frameState(). */
    frameState: (viewport, at) => frameState({ focus, logD, yaw, pitch }, viewport, at)
  };
}

// ---- interfaces the navigation stream fills (ENGINE-DESIGN 3.2, 3.3) ----

/**
 * Flights and momentum. Owns nothing but motion: it reads and writes the
 * camera it was given through view()/set()/orbit()/zoomAt().
 *
 * @typedef {Object} Navigator
 * @property {(view:{focus?:number[], logD?:number, yaw?:number, pitch?:number},
 *             opts?:{instant?:boolean}) => {done:Promise<boolean>, cancel:() => void}} flyTo
 *           Fly to a pose along the van Wijk-Nuij path; `done` resolves true
 *           on arrival, false if cancelled. With `instant` (the app's
 *           Animations switch off) it jumps.
 * @property {(nowMs:number) => boolean} step
 *           Advance flights and momentum to `nowMs` (a requestAnimationFrame
 *           time). Returns true while the camera is still moving: the mode's
 *           loop keeps drawing exactly as long as this says so.
 * @property {() => void} stop  Cancel any flight and momentum (a touch does this).
 */

/**
 * Pointer, touch, wheel and key input turned into camera intents.
 *
 * @callback AttachInput
 * @param {HTMLCanvasElement} canvas
 * @param {ReturnType<typeof createCamera>} camera
 * @param {{navigator:Navigator, viewport:() => {cssW:number, cssH:number},
 *          wake:() => void, onExplore:() => void,
 *          onTap?:(x:number, y:number) => void, onDoubleTap?:(x:number, y:number) => void}} hooks
 *        `wake` restarts the sleeping render loop after any change;
 *        `onExplore` tells the mode the person has started moving the map
 *        (it puts an unpinned legend away).
 * @returns {{detach:() => void, key:(e:KeyboardEvent) => boolean}}
 *          `key` handles a keydown the mode forwards and returns true if it
 *          used it (the mode then stops the event reaching the hidden sky).
 */
