// Project Planetarium — the DESI cosmic web in three dimensions. Every point
// is a real galaxy or quasar with a spectroscopically measured redshift from
// DESI Data Release 1, placed at its comoving position (Earth at the
// origin). This is the survey's signature product — the largest 3-D map of
// the universe — and it fundamentally cannot live on Aladin's celestial
// sphere, so it gets its own mode: a full-viewport WebGL point cloud with
// orbit, dolly and fly-through controls. No libraries; the little matrix
// math it needs is written here, in the same spirit as render3d.js.
//
// The dataset (data/desi_web.bin: 3,000,000 points in about 10 MB) is
// Action-generated and LAZY: nothing loads until the first flip of the dock
// switch, and it is decoded in a Worker (js/desiworker.js) so the page never
// freezes while nine million varints unpack.
//
// Lifecycle, because this mode runs NEXT TO the sky engine's own WebGL
// context on phones where memory is tight:
//   enter  → fetch (service-worker cached) → decode off-thread → one GL
//            context, one interleaved point buffer, Earth
//   exit   → the canvas shrinks to 1x1 at once (its full-resolution colour
//            and depth buffers go immediately); after RELEASE_GRACE_MS every
//            buffer, program and texture is deleted and the context itself
//            is released, so a quick return is instant and a finished visit
//            leaves nothing behind
//   return → rebuilt from scratch, identical to a first entry

import { parseDesiWebPacked } from './desidata.js';
import { initEarth } from './earth3d.js';
import { showToast } from './toast.js';
import { makeDismissable } from './gestures.js';
import { motionOK } from './motion.js';
import { acquireView, releaseView } from './cameraowner.js';
import { setDockCollapsed } from './dock.js';

const VERT = `
attribute vec4 aPoint;  // x, y, z on the LATTICE (not Mpc) + type — see js/desidata.js
uniform mat4 uMvp;
uniform vec3 uOrigin;   // lattice corner in Mpc
uniform float uStep;    // Mpc per lattice unit
uniform float uPx;      // viewport height in DEVICE px (size attenuation)
uniform float uDpr;     // device-pixel ratio: keeps sprite size in CSS px
varying float vType;
varying float vFade;
void main() {
  // Positions arrive quantized and are rebuilt here. One interleaved
  // 4 x SHORT attribute (8 bytes, 4-byte aligned) per point instead of 16
  // bytes of floats, and the main thread never builds a float array the
  // size of the whole map.
  vec3 world = uOrigin + aPoint.xyz * uStep;
  gl_Position = uMvp * vec4(world, 1.0);
  float w = max(gl_Position.w, 1.0);
  // Clamp bounds scale with DPR so a phone shows the same CSS-px sprites
  // as a laptop (raw device-px clamps halved them at dpr 2).
  gl_PointSize = clamp(uPx * 900.0 / w, uDpr, 4.5 * uDpr);
  // Distant points thin out gently instead of shimmering as 1px noise.
  vFade = clamp(2200.0 * (uPx / uDpr) / w, 0.25, 1.0);
  vType = aPoint.w;
}`;

const FRAG = `
precision mediump float;
varying float vType;
varying float vFade;
uniform float uAlpha;
void main() {
  // Soft round sprite — square points read as digital grit.
  vec2 d = gl_PointCoord - vec2(0.5);
  float r = dot(d, d);
  if (r > 0.25) discard;
  float core = smoothstep(0.25, 0.02, r);
  // Keep these two in step with the legend's colour key (.cosmos-dot-* in
  // css/style.css): galaxies warm, quasars blue.
  vec3 galaxy = vec3(0.98, 0.88, 0.70);   // warm starlight
  vec3 quasar = vec3(0.45, 0.75, 1.00);   // hot accretion blue
  vec3 col = mix(galaxy, quasar, step(0.5, vType));
  // Additive blending accumulates linearly with point count, so the per
  // point weight has to fall as the catalog grows or a 3-million-point map
  // is one white sheet. uAlpha carries that, set from the real count.
  gl_FragColor = vec4(col * core, core * uAlpha * vFade);
}`;

// ---- minimal mat4 (column-major, WebGL order) ----
const FOVY = 1.05;
function perspective(fovyRad, aspect, near, far) {
  const f = 1 / Math.tan(fovyRad / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0
  ]);
}
function lookAt(eye, center) {
  const up = [0, 0, 1]; // +z = north celestial pole
  let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
  let l = Math.hypot(zx, zy, zz) || 1; zx /= l; zy /= l; zz /= l;
  let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
  l = Math.hypot(xx, xy, xz) || 1; xx /= l; xy /= l; xz /= l;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]), 1
  ]);
}
function mul4(a, b) { // a * b
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

// ---- tuning ----
// How long the GL resources outlive an exit. Long enough that "back to the
// sky, oh wait, one more look" is instant; short enough that a finished
// visit does not keep ~35 MB of GPU memory next to the sky engine's context
// (on iOS that pressure is what makes a browser evict a context, and losing
// the SKY's context is a fatal path in this app).
const RELEASE_GRACE_MS = 15000;
let releaseGraceMs = RELEASE_GRACE_MS; // the test suite shortens it: setReleaseGrace
// Idle drift: after DRIFT_DELAY_MS without input the camera swings slowly
// around Earth for DRIFT_SPAN_MS, then stops and the loop sleeps until the
// next touch. TIME-based, in fixed 15 Hz steps of DRIFT_STEP_RAD: exactly
// the speed and step the drift always had on a 60 Hz screen (a step every
// 4th frame), but now the same on a 120 Hz iPhone or iPad instead of twice
// as fast and twice as costly there.
const DRIFT_DELAY_MS = 5000;
const DRIFT_SPAN_MS = 60000;
const DRIFT_STEP_MS = 1000 / 15;
const DRIFT_STEP_RAD = 0.0024;
// WebGL 1 caps a vertex attribute stride at 255 bytes; points are 8 bytes.
const MAX_STRIDE = 31;
// Phone-sized screens fold the layer dock on entry (it would cover half the
// map) and get it back on exit.
const SMALL_SCREEN = '(max-width: 640px), (max-height: 500px)';
// Controls that only act on the (hidden) sky carry data-sky-only in
// index.html, the one list of them. In the 3-D mode CSS hides them
// (body.cosmos-on) AND they are made inert here, so they are out of the tab
// order and the accessibility tree too, and fully restored on exit.
const SKY_ONLY = '[data-sky-only]';

// ---- module state (one instance ever) ----
let active = false;       // mode currently on screen
let reqSeq = 0;           // newest setCosmicWeb call wins across its awaits
let loading = null;       // in-flight dataset load: { promise, abort }
let onUserExit = null;    // flips the dock switch back off
// Chrome (built once, tiny, kept): legend, exit button, info control.
let legend = null, exitBtn = null, infoBtn = null;
// GL session (built per visit, released after the grace period).
let canvas = null, gl = null, prog = null, pointBuf = null, earth = null;
let uMvp = null, uPx = null, uDpr = null, uOrigin = null, uStep = null, uAlpha = null;
let pointCount = 0;
let dataOrigin = [0, 0, 0], dataStep = 1, pointAlpha = 0.55;
let releaseTimer = null;
const releasedCanvases = new WeakSet(); // deliberate releases: not a failure
// While the camera is moving, draw every Nth point. The file is stored in
// Morton (spatial) order, so a strided read is a SPATIALLY EVEN subsample,
// not a corner of the volume — which is what makes this free: one stride
// argument, no second buffer, no reordering.
let lodStride = 1, driftStride = 1, lastDrawnStride = 0, lastCamSig = '';
let prevYaw = 0, prevPitch = 0, prevDist = 0;
let raf = null, sleepTimer = null, lastFrameT = 0, driftAcc = 0, lastMvp = null;
// Inert attributes we set on entry (so exit removes exactly those) and the
// dock state we borrowed on a phone.
let madeInert = [];
let dockWasOpen = false;
// For the test suite and for anyone measuring on a device.
const stats = { decodeMs: 0, decodedInWorker: false, uploads: 0, releases: 0, frames: 0, pointsDrawn: 0 };

// Camera: spherical orbit around the origin (Earth). Distances in Mpc.
const cam = { yaw: 0.6, pitch: 0.35, dist: 4200 };
const vel = { yaw: 0, pitch: 0 };
let lastInteract = 0;

// ---- legend ----
// Opens on entry and stays until the person closes it (✕, swipe, the info
// control) or first drags the map — reading it must never race a timer.
// Once they have put it away it stays away on later entries this session;
// the info control in the corner brings it back at any time, and a legend
// brought back that way stays until it is closed again.
let legendSeen = false;
let legendPinned = false;
const legendOpen = () => !!legend && legend.style.display === 'block';
function setLegend(open, pinned = false) {
  if (!legend) return;
  legend.style.display = open ? 'block' : 'none';
  legendPinned = open && pinned;
  infoBtn?.setAttribute('aria-expanded', String(open));
  placeToasts();
}
// Toasts rise from the bottom-left, where the open legend sits on a phone
// (and, centred, on a tablet): while it is open they stack just above it.
// CSS (body.cosmos-legend-open #toast-container) reads the clearance.
function placeToasts() {
  const open = active && legendOpen();
  document.body.classList.toggle('cosmos-legend-open', open);
  if (open) {
    const clear = Math.ceil(window.innerHeight - legend.getBoundingClientRect().top);
    document.body.style.setProperty('--cosmos-legend-clear', `${clear}px`);
  } else {
    document.body.style.removeProperty('--cosmos-legend-clear');
  }
}
function hideLegend(byUser) {
  setLegend(false);
  if (byUser) legendSeen = true;
}

const ICON_X = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><line x1="7" y1="7" x2="17" y2="17"/><line x1="17" y1="7" x2="7" y2="17"/></svg>';
// A map-legend glyph (two keyed rows), not an (i): the top bar's (i) is About.
const ICON_LEGEND = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6.5" cy="8" r="1.6" fill="currentColor"/><line x1="10.5" y1="8" x2="19" y2="8"/><circle cx="6.5" cy="16" r="1.6" fill="currentColor"/><line x1="10.5" y1="16" x2="19" y2="16"/></svg>';

function buildChrome() {
  if (legend) return;
  legend = document.createElement('div');
  legend.id = 'cosmos-legend';
  legend.className = 'glass-panel';
  legend.setAttribute('role', 'region');
  legend.setAttribute('aria-label', 'About this 3-D map');
  exitBtn = document.createElement('button');
  exitBtn.id = 'cosmos-exit';
  exitBtn.className = 'glass-btn';
  exitBtn.textContent = 'Back to the sky';
  exitBtn.addEventListener('click', () => exitMode(true));
  infoBtn = document.createElement('button');
  infoBtn.id = 'cosmos-info';
  infoBtn.className = 'glass-btn';
  infoBtn.setAttribute('aria-label', 'Map legend: what am I looking at?');
  infoBtn.setAttribute('aria-controls', 'cosmos-legend');
  infoBtn.setAttribute('aria-expanded', 'false');
  infoBtn.title = 'About this map';
  infoBtn.innerHTML = ICON_LEGEND;
  infoBtn.addEventListener('click', () => {
    if (legendOpen()) hideLegend(true); else setLegend(true, true);
  });

  const title = document.createElement('strong');
  title.textContent = 'DESI DR1: the cosmic web in 3-D';
  const what = document.createElement('p');
  // Measured: each object's direction and redshift. Modelled: its distance,
  // computed from the redshift (flat Planck 2018 ΛCDM, js/desidata.js).
  what.textContent = 'Every point is a real galaxy or quasar: its direction and redshift are measured, and its distance is '
    + 'computed from the redshift with the Planck 2018 cosmology. Earth at the centre '
    + '(globe not to scale; up is the north celestial pole).';
  const key = document.createElement('p');
  key.className = 'cosmos-key';
  key.innerHTML = '<span class="cosmos-dot cosmos-dot-galaxy" aria-hidden="true"></span>Galaxies '
    + '<span class="cosmos-dot cosmos-dot-quasar" aria-hidden="true"></span>Quasars '
    + '<span class="cosmos-hint">· drag to orbit, pinch or scroll to fly</span>';
  const credit = document.createElement('p');
  credit.className = 'cosmos-credit';
  const close = document.createElement('button');
  close.className = 'legend-close';
  close.setAttribute('aria-label', 'Close the map legend');
  close.innerHTML = ICON_X;
  close.addEventListener('click', () => hideLegend(true));
  legend.append(title, what, key, credit, close);
  // Centered by left/right + auto margins, not a transform, so the swipe
  // needs no base transform to compose with.
  makeDismissable(legend, () => hideLegend(true));
  document.body.append(legend, infoBtn, exitBtn);
}
function setCreditCount(n) {
  const credit = legend?.querySelector('.cosmos-credit');
  if (credit) {
    credit.textContent = `${n.toLocaleString()} points. Data: DESI DR1 via NOIRLab Astro Data Lab. `
      + 'Coastlines: Natural Earth.';
  }
}

// ---- GL session ----
function makeCanvas() {
  const c = document.createElement('canvas');
  c.id = 'cosmos-canvas';
  c.setAttribute('aria-label', '3-D map of DESI galaxies and quasars — drag to orbit, pinch or scroll to fly');
  // A browser can evict the GL context (backgrounded mobile tab). Without
  // this, the loop kept drawing into a dead context and the takeover view
  // stayed permanently black. Recovery = full teardown; the next flip
  // rebuilds from the SW-cached dataset. A release WE asked for (the grace
  // period after exit ran out) is not a failure and is ignored here.
  c.addEventListener('webglcontextlost', (e) => {
    if (releasedCanvases.has(c) || c !== canvas) return;
    e.preventDefault();
    const wasActive = active;
    exitMode(false);
    clearTimeout(releaseTimer);
    releaseTimer = null;
    dropGL();
    if (wasActive) {
      onUserExit?.();
      showToast('The 3-D view lost its graphics context — flip the switch to re-enter.', 'info', 7000);
    }
  });
  attachControls(c);
  // Before the chrome, so the legend and buttons stack above it in the DOM
  // as well as by z-index.
  document.body.insertBefore(c, legend || null);
  return c;
}

function initGL(data) {
  canvas = makeCanvas();
  // depth:true so Earth can OCCLUDE the galaxies behind it. Without a depth
  // buffer every point draws over the globe and the map stays a flat sheet;
  // with one, the far half of the catalog goes behind Earth and the view
  // finally has a near side and a far side.
  gl = canvas.getContext('webgl', { antialias: false, depth: true, alpha: true });
  if (!gl) throw new Error('WebGL unavailable');
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
    return s;
  };
  const vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, FRAG);
  prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link');
  gl.detachShader(prog, vs); gl.detachShader(prog, fs);
  gl.deleteShader(vs); gl.deleteShader(fs);

  // ONE interleaved buffer, x/y/z/type as four SHORTs: an 8-byte stride and
  // a single attribute at offset 0, aligned the way Metal wants it.
  pointBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, pointBuf);
  gl.bufferData(gl.ARRAY_BUFFER, data.v, gl.STATIC_DRAW);
  stats.uploads++;
  uMvp = gl.getUniformLocation(prog, 'uMvp');
  uPx = gl.getUniformLocation(prog, 'uPx');
  uDpr = gl.getUniformLocation(prog, 'uDpr');
  uOrigin = gl.getUniformLocation(prog, 'uOrigin');
  uStep = gl.getUniformLocation(prog, 'uStep');
  uAlpha = gl.getUniformLocation(prog, 'uAlpha');
  pointCount = data.count;
  dataOrigin = [data.origin[0], data.origin[1], data.origin[2]];
  dataStep = data.step;
  // Keep a moving frame near ~800k points however big the catalog gets.
  lodStride = Math.min(MAX_STRIDE, Math.max(1, Math.ceil(pointCount / 800000)));
  // Idle drift is slow and unattended: half the points (with the same
  // brightness compensation) is indistinguishable at that pace and halves
  // the cost of every drift frame. Full detail lands when the drift stops.
  driftStride = Math.max(1, Math.ceil(lodStride / 2));
  // Brightness per point falls as the count rises. Square-root rather than
  // linear: linear makes a dense map dimmer than a sparse one overall, and
  // the eye reads the cosmic web by contrast, not absolute level.
  pointAlpha = Math.min(0.55, Math.max(0.07, 0.55 * Math.sqrt(400000 / Math.max(1, pointCount))));

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE); // additive: dense filaments glow

  // Earth is optional chrome: if it cannot be built the map still works, so
  // a failure here must never take the 3-D mode down with it.
  try {
    earth = initEarth(gl);
    earth.onReady = () => { lastCamSig = ''; lastDrawnStride = 0; wake(); };
  } catch (err) {
    earth = null;
  }
}

// Forget the GL session and take its canvas out of the page. Callers have
// already deleted what they could (a lost context cannot delete anything).
function dropGL() {
  stopLoop();
  canvas?.remove();
  canvas = gl = prog = pointBuf = earth = null;
  uMvp = uPx = uDpr = uOrigin = uStep = uAlpha = null;
  lastCamSig = ''; lastDrawnStride = 0; lastMvp = null;
}

// The grace period ran out: give every GPU object back, then the context.
function releaseGL() {
  releaseTimer = null;
  if (active || !gl) return;
  const g = gl, c = canvas;
  try {
    earth?.dispose();
    g.bindBuffer(g.ARRAY_BUFFER, null);
    g.useProgram(null);
    g.deleteBuffer(pointBuf);
    g.deleteProgram(prog);
  } catch (err) { /* a context lost meanwhile has nothing left to free */ }
  releasedCanvases.add(c);
  dropGL();
  try { g.getExtension('WEBGL_lose_context')?.loseContext(); } catch (err) { /* best effort */ }
  stats.releases++;
}

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(canvas.clientWidth * dpr);
  canvas.height = Math.round(canvas.clientHeight * dpr);
  gl.viewport(0, 0, canvas.width, canvas.height);
  // Force a redraw at the new size (the canvas dims are part of the
  // camera signature, but be explicit rather than rely on that).
  lastCamSig = ''; lastDrawnStride = 0;
}

// ---- render loop ----
// The loop runs only while something can change: a finger down, inertia
// coasting, drift pending or running, or a full-detail frame still owed.
// Otherwise it sleeps, and input wakes it.
function wake() {
  if (!active || !gl || raf != null) return;
  clearTimeout(sleepTimer);
  sleepTimer = null;
  lastFrameT = 0;
  raf = requestAnimationFrame(frame);
}
function stopLoop() {
  if (raf != null) cancelAnimationFrame(raf);
  raf = null;
  clearTimeout(sleepTimer);
  sleepTimer = null;
}

function frame(now) {
  raf = null;
  if (!active || !gl) return;
  const dt = lastFrameT ? Math.min(now - lastFrameT, 250) : 0;
  lastFrameT = now;
  // Inertia: unchanged from the original feel (per frame).
  cam.yaw += vel.yaw;
  cam.pitch = Math.max(-1.45, Math.min(1.45, cam.pitch + vel.pitch));
  vel.yaw *= 0.92;
  vel.pitch *= 0.92;
  if (Math.abs(vel.yaw) < 1e-6) vel.yaw = 0;
  if (Math.abs(vel.pitch) < 1e-6) vel.pitch = 0;

  // Idle drift (only when Animations are on), time-based: see DRIFT_*.
  const idle = performance.now() - lastInteract;
  const driftWindow = motionOK() && pointers.size === 0 && idle < DRIFT_DELAY_MS + DRIFT_SPAN_MS;
  const drifting = driftWindow && idle >= DRIFT_DELAY_MS;
  let drift = 0;
  if (drifting) {
    driftAcc += dt;
    const n = Math.floor(driftAcc / DRIFT_STEP_MS);
    if (n > 0) {
      driftAcc -= n * DRIFT_STEP_MS;
      drift = Math.min(n, 4) * DRIFT_STEP_RAD; // a stalled tab must not lurch
      cam.yaw += drift;
    }
  } else {
    driftAcc = 0;
  }

  // At rest the camera is bit-identical frame to frame — redrawing the
  // catalog anyway was the app's largest steady battery drain. Skip until
  // something actually moves. When motion DOES stop, one full-detail frame
  // still has to land: the last moving frame was drawn strided, so returning
  // early there would leave the thinned-out version on screen.
  const sig = `${cam.yaw.toFixed(5)},${cam.pitch.toFixed(5)},${cam.dist.toFixed(2)},${canvas.width}x${canvas.height}`;
  const changed = sig !== lastCamSig;
  lastCamSig = sig;
  // Thin the map only while it is moving FAST — a drag or a dolly, where the
  // eye cannot resolve individual points anyway — and during the unattended
  // drift (at driftStride, a lighter thinning). The drift's own step is
  // taken out of the speed so it can never trip the drag-level thinning.
  const speed = Math.abs(cam.yaw - prevYaw - drift) + Math.abs(cam.pitch - prevPitch)
    + Math.abs(cam.dist - prevDist) / Math.max(1, cam.dist);
  prevYaw = cam.yaw; prevPitch = cam.pitch; prevDist = cam.dist;
  let stride = 1;
  if (changed && speed > 0.004) stride = lodStride;
  else if (changed && drift > 0) stride = driftStride;
  // Nothing new to show: between drift steps the drift-detail frame stays
  // up (no full-detail flash every 66 ms); otherwise only a still-owed
  // full-detail frame is drawn.
  const draw = changed || (lastDrawnStride !== 1 && !drifting);
  if (draw) {
    lastDrawnStride = stride;
    drawScene(stride);
  }

  const moving = vel.yaw !== 0 || vel.pitch !== 0 || pointers.size > 0;
  if (moving || drifting || lastDrawnStride !== 1) {
    raf = requestAnimationFrame(frame);
  } else if (driftWindow) {
    // Waiting out the drift delay: sleep instead of spinning empty frames.
    sleepTimer = setTimeout(() => { sleepTimer = null; wake(); }, Math.max(16, DRIFT_DELAY_MS - idle));
  }
}

function drawScene(stride) {
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const eye = [cam.dist * cp * Math.cos(cam.yaw), cam.dist * cp * Math.sin(cam.yaw), cam.dist * sp];
  const aspect = canvas.width / Math.max(1, canvas.height);
  const mvp = mul4(perspective(FOVY, aspect, 2, 40000), lookAt(eye, [0, 0, 0]));
  lastMvp = mvp;
  const px = canvas.height / 900;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  gl.clearColor(0.01, 0.014, 0.03, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  // Earth first, opaque, writing depth. Everything after it is depth-TESTED
  // but does not write depth, so the globe hides the galaxies behind it while
  // the points still blend freely among themselves.
  if (earth) {
    try { earth.draw(mvp, eye); } catch (err) { earth = null; }
  }

  gl.useProgram(prog);
  if (earth) { gl.enable(gl.DEPTH_TEST); gl.depthMask(false); }
  // Attribute pointers are re-established per pass: two programs share the
  // context, and set-once state belongs to whichever was bound last.
  gl.bindBuffer(gl.ARRAY_BUFFER, pointBuf);
  const loc = gl.getAttribLocation(prog, 'aPoint');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 4, gl.SHORT, false, stride * 8, 0);
  gl.uniformMatrix4fv(uMvp, false, mvp);
  gl.uniform1f(uPx, px);
  gl.uniform1f(uDpr, dpr);
  gl.uniform3f(uOrigin, dataOrigin[0], dataOrigin[1], dataOrigin[2]);
  gl.uniform1f(uStep, dataStep);
  // A strided frame draws 1/stride of the light, so lift each point to keep
  // the map's brightness steady while the camera moves.
  gl.uniform1f(uAlpha, pointAlpha * (stride > 1 ? Math.sqrt(stride) : 1));
  const n = Math.floor(pointCount / stride);
  gl.drawArrays(gl.POINTS, 0, n);
  gl.disableVertexAttribArray(loc);
  if (earth) { gl.disable(gl.DEPTH_TEST); gl.depthMask(true); }
  stats.frames++;
  stats.pointsDrawn += n;
}

// ---- input: one-finger orbit, wheel / two-finger pinch dolly, keys ----
const pointers = new Map();
let pinchDist = 0;
function touched() {
  lastInteract = performance.now();
  wake();
}
// The first real drag puts an automatically opened legend away: the person
// has started exploring. One opened from the info control stays.
function dragged() {
  if (legendOpen() && !legendPinned) hideLegend(true);
}
function dolly(factor) {
  cam.dist = Math.max(60, Math.min(12000, cam.dist * factor));
  touched();
}
function attachControls(c) {
  c.addEventListener('pointerdown', (e) => {
    c.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
    touched();
  });
  c.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (pointers.size === 1) {
      vel.yaw = -dx * 0.0016;
      vel.pitch = dy * 0.0016;
      if (dx || dy) dragged();
      touched();
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist > 0 && d > 0) dolly(pinchDist / d);
      pinchDist = d;
      dragged();
    }
  });
  const up = (e) => { pointers.delete(e.pointerId); pinchDist = 0; touched(); };
  c.addEventListener('pointerup', up);
  c.addEventListener('pointercancel', up);
  c.addEventListener('wheel', (e) => {
    e.preventDefault();
    dragged();
    dolly(Math.exp(e.deltaY * 0.0012));
  }, { passive: false });
}

// Capture phase on document, so this runs BEFORE the app's central shortcut
// handler (js/ui.js, bubble phase). Escape: defer to an open modal/sheet/
// lightbox so their Escape wins; otherwise exit the mode. The sky shortcuts
// must not act invisibly on the hidden sky: "/" (focus the hidden search)
// is swallowed, and +/− and the arrow keys drive the 3-D camera instead.
const onKey = (e) => {
  if (!active) return;
  const higherOpen = () => document.getElementById('lightbox') ||
    !document.getElementById('shortcuts-sheet')?.hidden ||
    !document.getElementById('about-modal')?.hidden;
  if (e.key === 'Escape') {
    if (higherOpen()) return;
    e.stopImmediatePropagation();
    exitMode(true);
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))) return;
  if (higherOpen()) return;
  const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  switch (e.key) {
    case '/': stop(); return;
    case '+': case '=': stop(); dolly(1 / 1.2); return;
    case '-': case '_': stop(); dolly(1.2); return;
    default: break;
  }
  // Arrows orbit, unless focus is somewhere that scrolls with them.
  if (t?.closest?.('#layer-dock, [role="dialog"]')) return;
  const nudge = { ArrowLeft: [0.012, 0], ArrowRight: [-0.012, 0], ArrowUp: [0, 0.012], ArrowDown: [0, -0.012] }[e.key];
  if (nudge) {
    stop();
    vel.yaw = nudge[0];
    vel.pitch = nudge[1];
    touched();
  }
};
const onResize = () => { if (active && gl) { resize(); placeToasts(); wake(); } };

function setSkyControlsInert(on) {
  if (on) {
    madeInert = [];
    for (const el of document.querySelectorAll(SKY_ONLY)) {
      if (!el.inert) { el.inert = true; madeInert.push(el); }
    }
  } else {
    for (const el of madeInert) el.inert = false;
    madeInert = [];
  }
}

function enterMode() {
  if (active) return; // a double-enter would orphan a second rAF loop
  // Claim the view: taking it over while time playback or Sky Now gyro is
  // running would leave their per-frame loops driving the hidden 2-D camera
  // (and the clock ticking invisibly). Acquiring evicts them first. If WE
  // are later evicted, exit AND revert the dock switch — exitMode(true).
  acquireView('cosmos', () => exitMode(true));
  clearTimeout(releaseTimer);
  releaseTimer = null;
  active = true;
  document.body.classList.add('cosmos-on');
  setSkyControlsInert(true);
  // On a phone the open dock covers half the map: fold it for the visit.
  const dock = document.getElementById('layer-dock');
  dockWasOpen = false;
  if (dock && !dock.classList.contains('collapsed') && window.matchMedia?.(SMALL_SCREEN).matches) {
    dockWasOpen = true;
    setDockCollapsed(true);
  }
  canvas.style.display = 'block';
  exitBtn.style.display = 'flex';
  infoBtn.style.display = 'flex';
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onResize);
  resize();
  setLegend(!legendSeen); // after active: it places the toasts
  prevYaw = cam.yaw; prevPitch = cam.pitch; prevDist = cam.dist;
  lastInteract = performance.now();
  wake();
  exitBtn.focus({ preventScroll: true });
}

function exitMode(byUser) {
  if (!active) return;
  active = false;
  releaseView('cosmos');
  stopLoop();
  pointers.clear();
  vel.yaw = vel.pitch = 0;
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', onResize);
  // Focus must not be stranded on a control that is about to disappear.
  const hadFocus = [exitBtn, infoBtn, legend].some((el) => el?.contains(document.activeElement));
  document.body.classList.remove('cosmos-on');
  setSkyControlsInert(false);
  if (dockWasOpen) setDockCollapsed(false);
  dockWasOpen = false;
  if (canvas) {
    canvas.style.display = 'none';
    // The full-resolution colour + depth buffers go NOW; the rest of the
    // GL state survives the grace period for an instant return.
    canvas.width = 1;
    canvas.height = 1;
  }
  setLegend(false);
  exitBtn.style.display = 'none';
  infoBtn.style.display = 'none';
  if (hadFocus) document.getElementById('aladin-lite-div')?.focus({ preventScroll: true });
  clearTimeout(releaseTimer);
  releaseTimer = gl ? setTimeout(releaseGL, releaseGraceMs) : null;
  if (byUser) onUserExit?.();
}

// ---- dataset ----
// Why a load failed, in the words the person sees. A failed load rejects
// with one of these keys as `reason`; the error's own message ("HTTP 404",
// "Failed to fetch") is for the console only.
const LOAD_FAILED = {
  offline: 'The 3-D map couldn\'t be downloaded: you appear to be offline. Switch it on again once you are connected.',
  missing: 'The 3-D map\'s data file isn\'t on the server right now. Try again later.',
  unreachable: 'The 3-D map couldn\'t be downloaded just now. Switch it on again to retry.',
  damaged: 'The 3-D map\'s data file couldn\'t be read: it may be damaged. Try again later.'
};
const loadFailure = (reason, cause) => Object.assign(new Error(`3-D dataset: ${reason}`, { cause }), { reason });

// The decoder normally answers in well under a second (a second or two on a
// slow phone). One that has said nothing for this long never will: it is
// terminated and the main thread decodes instead.
const DECODE_TIMEOUT_MS = 12000;

// Decode in a module Worker and get the interleaved array back transferred.
// Rejects with a load failure when the Worker says the file is bad, and
// with a plain error when the Worker itself is the problem (it cannot be
// created, it crashes, or it never answers): loadData then decodes here on
// the main thread instead. An abandoned load (the switch went off) stops
// the Worker at once.
function decodeInWorker(buf, signal) {
  return new Promise((resolve, reject) => {
    let w;
    try {
      w = new Worker(new URL('./desiworker.js', import.meta.url), { type: 'module' });
    } catch (err) { reject(err); return; }
    // Every way out stops the clock and the Worker.
    const finish = (settle, value) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      w.terminate();
      settle(value);
    };
    const onAbort = () => finish(reject, signal.reason);
    const timer = setTimeout(() => finish(reject, new Error('the decoder never answered')), DECODE_TIMEOUT_MS);
    signal.addEventListener('abort', onAbort);
    w.onmessage = (e) => {
      if (e.data?.error) finish(reject, loadFailure('damaged', e.data.error));
      else finish(resolve, e.data);
    };
    w.onerror = (e) => { e.preventDefault?.(); finish(reject, new Error('the decoder failed')); };
    w.onmessageerror = () => finish(reject, new Error('the decoder\'s answer could not be read'));
    w.postMessage(buf, [buf]);
  });
}
async function fetchData(signal) {
  const offline = () => navigator.onLine === false;
  let res;
  try {
    res = await fetch('data/desi_web.bin', { signal });
  } catch (err) {
    if (signal.aborted) throw err;
    throw loadFailure(offline() ? 'offline' : 'unreachable', err);
  }
  if (res.status === 404 || res.status === 410) throw loadFailure('missing', `HTTP ${res.status}`);
  if (!res.ok) throw loadFailure(offline() ? 'offline' : 'unreachable', `HTTP ${res.status}`);
  try {
    return await res.arrayBuffer();
  } catch (err) {   // the connection dropped part-way through the body
    if (signal.aborted) throw err;
    throw loadFailure(offline() ? 'offline' : 'unreachable', err);
  }
}
async function loadData(signal) {
  const buf = await fetchData(signal);
  try {
    const d = await decodeInWorker(buf, signal);
    stats.decodeMs = d.decodeMs || 0;
    stats.decodedInWorker = true;
    return d;
  } catch (err) {
    if (err.reason || signal.aborted) throw err; // the file is bad, or nobody wants it any more
    // No usable Worker (very old engine, blocked by policy, crashed or
    // hung): decode on the main thread. The buffer went to the Worker when
    // it was posted, so read the file again (from the cache by now).
    const again = buf.byteLength ? buf : await fetchData(signal);
    const t0 = performance.now();
    let d;
    try { d = parseDesiWebPacked(again); } catch (e) { throw loadFailure('damaged', e); }
    stats.decodeMs = performance.now() - t0;
    stats.decodedInWorker = false;
    return d;
  }
}
// One load at a time; the switch going off abandons it (download and
// decoder stopped), so the next flip on is a real retry, never a wait on a
// stalled or failed attempt.
function startLoad() {
  const ac = new AbortController();
  return { promise: loadData(ac.signal), abort: () => ac.abort() };
}
function abandonLoad() {
  loading?.abort();
  loading = null;
}

/**
 * Dock wiring: flip the mode on/off. opts.onExit is called when the user
 * leaves via the in-mode controls (Escape / Back to the sky), so the dock
 * switch can follow. Returns false if the dataset isn't available.
 */
export async function setCosmicWeb(on, { onExit } = {}) {
  onUserExit = onExit || onUserExit;
  // The dataset load takes a moment; the user can flip the switch again in
  // that window. Only the NEWEST request may act after an await — without
  // this, on→off during the load still took over the viewport, and
  // on→off→on could stack a second entry.
  const token = ++reqSeq;
  if (!on) { abandonLoad(); exitMode(false); return true; }
  if (!gl) {
    loading ??= startLoad();
    const mine = loading;
    let data;
    try {
      data = await mine.promise;
    } catch (err) {
      if (loading === mine) loading = null; // a failed load is never kept
      if (token !== reqSeq) return true; // superseded: the newer call speaks
      console.warn('3-D dataset load failed:', err);
      showToast(LOAD_FAILED[err.reason] || LOAD_FAILED.unreachable, 'error', 8000);
      return false;
    }
    // Superseded while loading: a newer "on" awaits the same load and uses
    // it; an "off" has already abandoned it.
    if (token !== reqSeq) return true;
    if (loading === mine) loading = null; // the array goes to the GPU; let the heap copy go
    if (!gl) {
      buildChrome();
      try {
        initGL(data);
      } catch (err) {
        dropGL();
        showToast('3-D view unavailable: this device declined a WebGL context.', 'error', 7000);
        return false;
      }
      setCreditCount(pointCount);
    }
  }
  if (token !== reqSeq) return true; // superseded during GL setup
  enterMode();
  return true;
}

// ---- test-only hooks ----
// Nothing in the app calls these two; the browser suite does (and anyone
// measuring on a device may). Both are safe in anyone's hands: the first
// only reads, the second accepts nothing that could do harm.
/** Test-only. A snapshot of the mode's state: resources, loop, and where Earth is on screen. */
export function cosmosDebug() {
  let earthScreen = null;
  if (canvas && lastMvp && active) {
    const m = lastMvp, w = m[15]; // the origin's clip coordinates are the 4th column
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const r = (earth?.radius || 0) / Math.tan(FOVY / 2) / Math.max(1e-6, w) * (H / 2);
    const rect = canvas.getBoundingClientRect();
    earthScreen = { x: rect.left + (m[12] / w * 0.5 + 0.5) * W, y: rect.top + (0.5 - m[13] / w * 0.5) * H, r };
  }
  return {
    active,
    live: !!gl,
    canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
    pointCount, lodStride, driftStride,
    looping: raf != null,
    releasePending: releaseTimer != null,
    earth: earthScreen,
    ...stats
  };
}
/** Test-only. Shorten the release grace period, or restore it. Anything but
 *  a number of milliseconds from 0 to the real period is ignored, so a stray
 *  call can neither drop the GL session early by accident (NaN is "now" to a
 *  timer) nor make a finished visit hold on to GPU memory. */
export function setReleaseGrace(ms) {
  if (typeof ms === 'number' && ms >= 0 && ms <= RELEASE_GRACE_MS) releaseGraceMs = ms;
}
