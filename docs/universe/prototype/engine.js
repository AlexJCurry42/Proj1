// Prototype engine (evidence, not product code).
//
// PRECISION SCHEME
//   CPU: one world frame in DOUBLE precision metres (geocentric ICRS). The
//   camera is (focus: double vec3, logD: double log10 metres, yaw, pitch).
//   GPU: nothing ever sees a world coordinate. Every draw is RELATIVE TO EYE
//   and SCALED BY d (the camera's distance to its focus), so the numbers the
//   GPU handles near the thing you are looking at are of order 1:
//     float layers: rel = uRot * (uT + uS * local)  where uT = (chunkOrigin-eye)/d
//                   is computed in double on the CPU, local is small
//     lattice layers (int16 positions): rel = uRot * (((q - uEyeI) - uEyeF) * uStepD)
//                   q - uEyeI is an EXACT float32 subtraction of integers, so the
//                   error is eps * |rel|: sub-pixel at any distance from Earth.
// DEPTH: logarithmic, w in d-units. Points write it per vertex (exact: one
//   vertex); meshes and lines write gl_FragDepth from a perspective-correct
//   varying w (exact per fragment). Depth range 1e-9 d .. 1e25 d.
// LIGHT: additive point layers accumulate into an RGBA16F target (optionally
//   reduced resolution), then a composite pass tone-maps (asinh) onto the
//   screen over the opaque bodies and lines.
import { U, v3 } from './common.js';

export const LOGZ_NEAR = 1e-9, LOGZ_FAR = 1e25;

const HEAD = `#version 300 es
precision highp float;
precision highp int;
uniform mat3 uRot;
uniform vec2 uProj;          // fx, fy
uniform vec3 uLogZ;          // near, 1/log2(far/near), mode (0 log, 1 standard)
uniform vec2 uStdNF;         // standard-depth near/far (d units), comparison only
float depth01(float w) {
  if (uLogZ.z < 0.5) return clamp(log2(max(w, uLogZ.x) / uLogZ.x) * uLogZ.y, 0.0, 1.0);
  float n = uStdNF.x, f = uStdNF.y;
  return (1.0 / n - 1.0 / w) / (1.0 / n - 1.0 / f);
}
vec4 projectCam(vec3 c) { return vec4(c.x * uProj.x, c.y * uProj.y, 0.0, -c.z); }
vec4 projectPoint(vec3 c) {
  vec4 p = projectCam(c);
  p.z = (depth01(p.w) * 2.0 - 1.0) * p.w;
  return p;
}
`;

// ---- shaders ----
const VS_LATTICE = HEAD + `
in vec4 aQ;                  // int16 lattice x,y,z,type (not normalized)
uniform vec3 uEyeI, uEyeF;   // eye in lattice units: integer part, fraction
uniform float uStepD;        // lattice step / d
uniform vec3 uEarthQ;        // Earth (origin) in lattice units
uniform float uStepMpc;
uniform sampler2D uSel;      // radial weight, r in [0, uSelMaxR] Mpc
uniform float uSelMaxR, uSelOn;
uniform float uEnergy, uSizePx, uPhysPx, uCue, uColorMode, uSimLook;
uniform float uFadeIn;       // 0..1 new-points fade (streaming)
uniform vec2 uSlab;          // focal slab: x = half-thickness (d units, 0 = off), y = floor weight
out vec3 vCol;
out float vE;
vec3 ramp(float t) {         // near warm -> far cool, for colour-by-distance
  return mix(mix(vec3(1.0, 0.82, 0.55), vec3(0.95, 0.95, 0.95), smoothstep(0.0, 0.45, t)),
             vec3(0.55, 0.72, 1.0), smoothstep(0.45, 1.0, t));
}
void main() {
  vec3 rel = ((aQ.xyz - uEyeI) - uEyeF) * uStepD;
  vec3 c = uRot * rel;
  gl_Position = projectPoint(c);
  float w = gl_Position.w;
  float rMpc = length(aQ.xyz - uEarthQ) * uStepMpc;
  float sel = uSelOn > 0.5 ? texture(uSel, vec2(clamp(rMpc / uSelMaxR, 0.0, 1.0), 0.5)).r : 1.0;
  // physical size: a galaxy ~ 30 kpc across grows from a dot into a blob
  float size = max(uSizePx, uPhysPx / max(w, 1e-9));
  gl_PointSize = min(size, 64.0);
  float grow = (uSizePx / size) * (uSizePx / size);   // a grown sprite spreads the same light (no flat discs)
  float cue = uCue > 0.5 ? clamp(1.0 / max(w, 1e-6), 0.3, 1.6) : 1.0;
  // context falloff: points far beyond the focus are background (1/w beyond 3 d)
  float bg = min(1.0, 3.0 / max(w, 1e-9));
  if (uSlab.x > 0.0) { float dz = (w - 1.0) / uSlab.x; cue *= mix(uSlab.y * bg, 1.0, exp(-dz * dz)); }
  else cue *= bg;
  vE = uEnergy * sel * cue * grow * uFadeIn;
  float t = aQ.w;
  vec3 gal = vec3(0.98, 0.86, 0.66), qso = vec3(0.45, 0.72, 1.0);
  vec3 col = t > 1.5 ? vec3(0.60, 0.58, 0.80) : (t > 0.5 ? qso : gal);
  if (uColorMode > 0.5 && t < 1.5) col = ramp(clamp(rMpc / 7000.0, 0.0, 1.0)) * (t > 0.5 ? vec3(0.8, 0.9, 1.2) : vec3(1.0));
  if (t > 1.5) { col = vec3(0.58, 0.56, 0.78); vE *= uSimLook; }
  vCol = col;
}`;
const VS_FLOATPTS = HEAD + `
in vec3 aP;                  // local position (layer units)
in vec4 aC;                  // rgb colour, a = log-luminance or weight
uniform vec3 uT;             // (chunk origin - eye) / d   [computed in double]
uniform float uS;            // metres per local unit / d
uniform float uEnergy, uSizePx, uPhysPx, uMode, uMpcPerD; // uMode 0 plain, 1 star magnitudes
uniform vec4 uHole;          // xyz centre (local), w radius: points inside are skipped
uniform float uDpc;          // d in parsecs (for star magnitudes)
out vec3 vCol;
out float vE;
void main() {
  vec3 rel = uT + uS * aP;
  vec3 c = uRot * rel;
  gl_Position = projectPoint(c);
  float w = gl_Position.w;
  float e = uEnergy;
  float size = max(uSizePx, uPhysPx / max(w, 1e-12));
  if (uMode > 0.5) {
    // aC.a encodes absolute magnitude M in [-8, 17]; apparent m from eye distance.
    float M = aC.a * 25.0 - 8.0;
    float m = M + 5.0 * log2(max(w * uDpc, 1e-9)) / 3.321928 - 5.0;
    e = uEnergy * clamp(exp2(-1.3288 * (m - 6.0)), 0.04, 60.0);
    size = uSizePx * clamp(1.0 + 0.25 * (6.0 - m), 1.0, 3.0);
  } else {
    e *= aC.a;
  }
  if (uHole.w > 0.0 && distance(aP, uHole.xyz) < uHole.w) e = 0.0;
  gl_PointSize = min(size, 64.0);
  vE = e * min(1.0, uSizePx / size * 2.0);
  vCol = aC.rgb;
}`;
const FS_POINTS = `#version 300 es
precision highp float;
in vec3 vCol;
in float vE;
out vec4 o;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d) * 4.0;
  if (r2 > 1.0 || vE <= 0.0) discard;
  float g = exp(-r2 * 3.0);
  o = vec4(vCol * vE * g, 0.0);
}`;
const VS_MESH = HEAD + `
in vec3 aPos;     // unit sphere (or ring) in body frame
in vec2 aUv;
uniform vec3 uT; uniform float uS;
uniform mat3 uBody;          // body frame -> world
out vec3 vN; out vec2 vUv; out float vW; out vec3 vLocal;
void main() {
  vec3 wdir = uBody * aPos;
  vN = wdir; vUv = aUv; vLocal = aPos;
  vec3 c = uRot * (uT + uS * wdir);
  gl_Position = projectCam(c);
  vW = gl_Position.w;
}`;
const FS_MESH = `#version 300 es
precision highp float;
uniform vec3 uLogZ; uniform vec2 uStdNF;
float depth01(float w) {
  if (uLogZ.z < 0.5) return clamp(log2(max(w, uLogZ.x) / uLogZ.x) * uLogZ.y, 0.0, 1.0);
  float n = uStdNF.x, f = uStdNF.y;
  return (1.0 / n - 1.0 / w) / (1.0 / n - 1.0 / f);
}
in vec3 vN; in vec2 vUv; in float vW; in vec3 vLocal;
uniform sampler2D uTex; uniform float uHasTex, uEmissive, uRing;
uniform vec3 uColA, uColB, uLight, uView;
out vec4 o;
void main() {
  gl_FragDepth = depth01(vW);
  vec3 n = normalize(vN);
  vec3 base = uColA;
  if (uHasTex > 0.5) base = mix(uColA, uColB, texture(uTex, vUv).r);
  if (uRing > 0.5) {         // ring: radial banding, lit flat
    float rr = length(vLocal.xy);
    base = mix(uColA, uColB, 0.5 + 0.5 * sin(rr * 60.0));
    o = vec4(base * 0.8, 1.0);
    return;
  }
  if (uEmissive > 0.5) { o = vec4(base, 1.0); return; }
  float d = max(dot(n, normalize(uLight)), 0.0);
  float lit = 0.06 + 1.0 * pow(d, 0.7);
  float rim = pow(1.0 - max(dot(n, normalize(uView)), 0.0), 3.0) * step(0.5, uHasTex);
  o = vec4(base * lit + vec3(0.35, 0.55, 1.0) * rim * 0.8 * (0.25 + d), 1.0);
}`;
const VS_LINE = HEAD + `
in vec3 aP; in float aU;
uniform vec3 uT; uniform float uS;
out float vW; out float vU;
void main() {
  vec3 c = uRot * (uT + uS * aP);
  gl_Position = projectCam(c);
  vW = gl_Position.w; vU = aU;
}`;
const FS_LINE = `#version 300 es
precision highp float;
uniform vec3 uLogZ; uniform vec2 uStdNF;
float depth01(float w) {
  if (uLogZ.z < 0.5) return clamp(log2(max(w, uLogZ.x) / uLogZ.x) * uLogZ.y, 0.0, 1.0);
  float n = uStdNF.x, f = uStdNF.y;
  return (1.0 / n - 1.0 / w) / (1.0 / n - 1.0 / f);
}
in float vW; in float vU;
uniform vec4 uCol; uniform float uDash;
out vec4 o;
void main() {
  gl_FragDepth = depth01(vW);
  if (uDash > 0.0 && fract(vU * uDash) > 0.55) discard;   // schematic = dashed
  o = uCol;
}`;
const VS_SHELL = VS_MESH;
const FS_SHELL = `#version 300 es
precision highp float;
uniform vec3 uLogZ; uniform vec2 uStdNF;
in vec3 vN; in vec2 vUv; in float vW; in vec3 vLocal;
uniform vec3 uView; uniform float uAlpha; uniform vec3 uEyeDir; uniform float uInside;
out vec4 o;
void main() {
  gl_FragDepth = clamp(log2(max(vW, uLogZ.x) / uLogZ.x) * uLogZ.y, 0.0, 1.0);
  vec3 n = normalize(vN);
  // a thin glowing shell: brighter where the line of sight grazes it
  float mu = abs(dot(n, normalize(uView - n)));
  float limb = 1.0 / max(mu, 0.03);
  limb = limb * limb * 0.04;                      // a thin bright rim, a faint face
  float lat = abs(fract(vUv.y * 18.0) - 0.5) < 0.02 || abs(fract(vUv.x * 36.0) - 0.5) < 0.01 ? 1.0 : 0.0;
  vec3 col = vec3(1.0, 0.62, 0.45) * mix(0.05, 0.006, uInside) * limb;   // uInside is continuous 0..1
  o = vec4(col * uAlpha, 0.0);
}`;
const VS_FULL = `#version 300 es
out vec2 vUv;
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
const FS_COMPOSITE = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uHdr;
uniform float uExposure, uTone;
out vec4 o;
void main() {
  vec3 h = texture(uHdr, vUv).rgb * uExposure;
  vec3 c;
  if (uTone < 0.5) c = min(h, vec3(1.0));                 // v118 style: linear, clips
  else {
    float L = max(max(h.r, h.g), h.b);
    float m = L > 1e-6 ? log(L * 6.0 + sqrt(L * L * 36.0 + 1.0)) / log(6.0 * 8.0 + sqrt(36.0 * 64.0 + 1.0)) : 0.0; // asinh, white at 8
    c = L > 1e-6 ? h * (min(m, 1.0) / L) : vec3(0.0);
  }
  o = vec4(c, 0.0);
}`;
// Transform-feedback probes: same transforms, outputs captured.
const VS_PROBE_LAT = HEAD + `
in vec4 aQ; uniform vec3 uEyeI, uEyeF; uniform float uStepD;
out vec4 vClip;
void main() { vClip = projectPoint(uRot * (((aQ.xyz - uEyeI) - uEyeF) * uStepD)); gl_Position = vClip; }`;
const VS_PROBE_FLT = HEAD + `
in vec3 aP; uniform vec3 uT; uniform float uS;
out vec4 vClip;
void main() { vClip = projectPoint(uRot * (uT + uS * aP)); gl_Position = vClip; }`;
// int32 lattice: exact integer subtraction of the eye's lattice cell, then float
const VS_PROBE_I32 = HEAD + `
in ivec3 aI; uniform ivec3 uEyeI32; uniform vec3 uEyeF; uniform float uStepD;
out vec4 vClip;
void main() { vClip = projectPoint(uRot * ((vec3(aI - uEyeI32) - uEyeF) * uStepD)); gl_Position = vClip; }`;
const VS_PROBE_NAIVE = `#version 300 es
precision highp float;
in vec3 aP;                  // world position in the layer's unit, float32 (v118 style)
uniform mat4 uMvp;
out vec4 vClip;
void main() { vClip = uMvp * vec4(aP, 1.0); gl_Position = vClip; }`;
// Exposure statistic: brightness-weighted mean E[L^2]/E[L]. Empty pixels add
// zero to both sums, so the result does not depend on how much of the screen
// is covered (a plain mean darkens a full screen and blows out a sparse one).
const FS_LUM = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uHdr;
out vec4 o;
void main() {
  float L = dot(texture(uHdr, vUv).rgb, vec3(0.2126, 0.7152, 0.0722));
  o = vec4(L, L * L, 0.0, 1.0);
}`;
const FS_REDUCE = `#version 300 es
precision highp float;
uniform sampler2D uLum; uniform float uLevel;
out vec4 o;
vec2 enc(float v) { float t = clamp((log2(max(v, 1e-12)) + 30.0) / 40.0, 0.0, 1.0) * 255.0; return vec2(floor(t) / 255.0, fract(t)); }
void main() {
  vec2 m = textureLod(uLum, vec2(0.5), uLevel).rg;
  o = vec4(enc(m.x), enc(m.y));
}`;
const FS_NULL = `#version 300 es
precision highp float; out vec4 o; void main() { o = vec4(0.0); }`;

// ---- GL helpers ----
function compile(gl, vs, fs, tfVaryings) {
  const mk = (t, s) => {
    const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o);
    if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o) + '\n' + s.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n'));
    return o;
  };
  const p = gl.createProgram();
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  if (tfVaryings) gl.transformFeedbackVaryings(p, tfVaryings, gl.SEPARATE_ATTRIBS);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, a.name); }
  const a = {}, na = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES);
  for (let i = 0; i < na; i++) { const at = gl.getActiveAttrib(p, i); a[at.name] = gl.getAttribLocation(p, at.name); }
  return { p, u, a };
}

export function sphereMesh(lonSeg = 96, latSeg = 48) {
  const pos = [], uv = [], idx = [];
  for (let j = 0; j <= latSeg; j++) {
    const v = j / latSeg, th = v * Math.PI, st = Math.sin(th), ct = Math.cos(th);
    for (let i = 0; i <= lonSeg; i++) {
      const u = i / lonSeg, ph = u * 2 * Math.PI;
      pos.push(st * Math.cos(ph), st * Math.sin(ph), ct); uv.push(u, v);
    }
  }
  const row = lonSeg + 1;
  for (let j = 0; j < latSeg; j++) for (let i = 0; i < lonSeg; i++) {
    const a = j * row + i, b = a + 1, c = a + row, d = c + 1; idx.push(a, c, b, b, c, d);
  }
  return { pos: new Float32Array(pos), uv: new Float32Array(uv), idx: new Uint16Array(idx) };
}
export function ringMesh(rIn, rOut, seg = 256) {
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= seg; i++) {
    const a = i / seg * 2 * Math.PI, c = Math.cos(a), s = Math.sin(a);
    pos.push(rIn * c, rIn * s, 0, rOut * c, rOut * s, 0); uv.push(0, 0, 1, 0);
    if (i < seg) { const k = 2 * i; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  return { pos: new Float32Array(pos), uv: new Float32Array(uv), idx: new Uint16Array(idx) };
}

// ---- engine ----
export class Engine {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: false, depth: true, alpha: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('no WebGL2');
    this.gl = gl;
    this.halfFloat = !!(gl.getExtension('EXT_color_buffer_half_float') || gl.getExtension('EXT_color_buffer_float'));
    this.opts = Object.assign({ hdrScale: 0.5, dprCap: 2, tone: 1, depthMode: 0, fovShortDeg: 40 }, opts);
    this.P = {
      lat: compile(gl, VS_LATTICE, FS_POINTS),
      flt: compile(gl, VS_FLOATPTS, FS_POINTS),
      mesh: compile(gl, VS_MESH, FS_MESH),
      line: compile(gl, VS_LINE, FS_LINE),
      shell: compile(gl, VS_SHELL, FS_SHELL),
      comp: compile(gl, VS_FULL, FS_COMPOSITE),
      reduce: compile(gl, VS_FULL, FS_REDUCE),
      lum: compile(gl, VS_FULL, FS_LUM),
      probeLat: compile(gl, VS_PROBE_LAT, FS_NULL, ['vClip']),
      probeFlt: compile(gl, VS_PROBE_FLT, FS_NULL, ['vClip']),
      probeNaive: compile(gl, VS_PROBE_NAIVE, FS_NULL, ['vClip']),
      probeI32: compile(gl, VS_PROBE_I32, FS_NULL, ['vClip'])
    };
    this.cam = { focus: [0, 0, 0], logD: 7.4, yaw: 0.6, pitch: 0.3 };
    this.layers = [];
    this.stats = { frames: 0, points: 0, lastMs: 0, perLayer: {} };
    this.vao = gl.createVertexArray();
    this.fsVao = gl.createVertexArray();
    this.resize();
  }

  resize() {
    const gl = this.gl, c = this.canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, this.opts.dprCap);
    this.dpr = dpr;
    c.width = Math.round(c.clientWidth * dpr); c.height = Math.round(c.clientHeight * dpr);
    this.W = c.width; this.H = c.height; this.cssW = c.clientWidth; this.cssH = c.clientHeight;
    const s = this.opts.hdrScale;
    this.hW = Math.max(1, Math.round(this.W * s)); this.hH = Math.max(1, Math.round(this.H * s));
    if (this.hdr) { gl.deleteTexture(this.hdr.tex); gl.deleteRenderbuffer(this.hdr.depth); gl.deleteFramebuffer(this.hdr.fb); }
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const fmt = this.halfFloat ? [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT] : [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE];
    gl.texImage2D(gl.TEXTURE_2D, 0, fmt[0], this.hW, this.hH, 0, fmt[1], fmt[2], null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, this.hW, this.hH);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('HDR FBO incomplete');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.hdr = { tex, depth, fb, levels: Math.floor(Math.log2(Math.max(this.hW, this.hH))) + 1 };
    if (!this.red) {
      const rt = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, rt);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const rf = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, rf);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.red = { rt, rf };
    }
    if (this.lum) { gl.deleteTexture(this.lum.tex); gl.deleteFramebuffer(this.lum.fb); }
    { // quarter-resolution (L, L^2) target, mipmapped for the reduction
      const lw = Math.max(1, this.hW >> 2), lh = Math.max(1, this.hH >> 2);
      const lt = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, lt);
      gl.texImage2D(gl.TEXTURE_2D, 0, this.halfFloat ? gl.RGBA16F : gl.RGBA8, lw, lh, 0, gl.RGBA, this.halfFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      const lf = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, lf);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lt, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.lum = { tex: lt, fb: lf, w: lw, h: lh, levels: Math.floor(Math.log2(Math.max(lw, lh))) + 1 };
    }
  }
  // Mean light of the web layers (measured auto-exposure). Product: read back
  // asynchronously one frame late (PBO + fence); prototype: synchronous.
  measure() {
    const gl = this.gl;
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(this.fsVao);
    // 1) per-pixel (L, L^2) at quarter resolution
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.lum.fb);
    gl.viewport(0, 0, this.lum.w, this.lum.h);
    gl.useProgram(this.P.lum.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.hdr.tex);
    gl.uniform1i(this.P.lum.u.uHdr, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // 2) mip-reduce to 1x1 and read back (product: async, one frame late)
    gl.bindTexture(gl.TEXTURE_2D, this.lum.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.red.rf);
    gl.viewport(0, 0, 1, 1);
    gl.useProgram(this.P.reduce.p);
    gl.uniform1i(this.P.reduce.u.uLum, 0); gl.uniform1f(this.P.reduce.u.uLevel, this.lum.levels - 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const px = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const dec = (a, b) => 2 ** (((a + b / 255) / 255) * 40 - 30);
    const m1 = dec(px[0], px[1]), m2 = dec(px[2], px[3]);
    this.webMean = m1 > 2e-9 ? m2 / m1 : 0;     // brightness-weighted mean
    this.webCover = m1;
    gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdr.fb);
    gl.viewport(0, 0, this.hW, this.hH);
    gl.enable(gl.DEPTH_TEST); gl.depthMask(false);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  }

  // ---- camera (double precision) ----
  get d() { return 10 ** this.cam.logD; }
  frameState() {
    const { focus, yaw, pitch } = this.cam, d = this.d;
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const back = [cp * Math.cos(yaw), cp * Math.sin(yaw), sp];          // focus -> eye
    const eye = v3.add(focus, v3.scale(back, d));
    const f = v3.scale(back, -1);
    const r = v3.norm(v3.cross(f, [0, 0, 1]));
    const u = v3.cross(r, f);
    // camera coords: x = r.v, y = u.v, z = -f.v ; GLSL mat3 is column-major
    const rot = [r[0], u[0], -f[0], r[1], u[1], -f[1], r[2], u[2], -f[2]];
    const aspect = this.W / this.H;
    const tShort = Math.tan(this.opts.fovShortDeg * Math.PI / 360);
    const fy = aspect >= 1 ? 1 / tShort : 1 / (tShort / aspect);
    const fx = fy / aspect;
    return { eye, d, rot, r, u, f, fx, fy, aspect, tShort };
  }
  // Project a world point (double) to CSS pixels; null if behind.
  project(fs, p) {
    const rel = v3.scale(v3.sub(p, fs.eye), 1 / fs.d);
    const x = v3.dot(fs.r, rel), y = v3.dot(fs.u, rel), w = v3.dot(fs.f, rel);
    if (w <= 1e-12) return null;
    return { x: (x * fs.fx / w * 0.5 + 0.5) * this.cssW, y: (0.5 - y * fs.fy / w * 0.5) * this.cssH, w };
  }
  // metres per CSS pixel at the focus distance
  metresPerPx(fs = this.frameState()) { return fs.d * 2 / fs.fy / this.cssH; }

  setCommon(prog, fs) {
    const gl = this.gl, u = prog.u;
    gl.uniformMatrix3fv(u.uRot, false, new Float32Array(fs.rot));
    gl.uniform2f(u.uProj, fs.fx, fs.fy);
    if (u.uLogZ) gl.uniform3f(u.uLogZ, LOGZ_NEAR, 1 / Math.log2(LOGZ_FAR / LOGZ_NEAR), this.opts.depthMode);
    if (u.uStdNF) gl.uniform2f(u.uStdNF, this.stdNear || 1e-3, this.stdFar || 1e21);
  }
  // T and S for a float chunk: origin (double metres) and metres per local unit
  chunkTS(fs, origin, unit) {
    return { T: [(origin[0] - fs.eye[0]) / fs.d, (origin[1] - fs.eye[1]) / fs.d, (origin[2] - fs.eye[2]) / fs.d], S: unit / fs.d };
  }

  addLayer(layer) { this.layers.push(layer); layer.init?.(this); return layer; }

  render() {
    const gl = this.gl, t0 = performance.now();
    const fs = this.frameState();
    this.fs = fs;
    this.stats.points = 0;
    for (const L of this.layers) L.prepare?.(this, fs);
    // Pass 1: HDR light (reduced resolution). Opaque bodies depth-only first.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdr.fb);
    gl.viewport(0, 0, this.hW, this.hH);
    gl.bindVertexArray(this.vao);
    gl.clearColor(0, 0, 0, 0); gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    gl.colorMask(false, false, false, false);
    gl.disable(gl.BLEND);
    for (const L of this.layers) L.opaque?.(this, fs);
    gl.colorMask(true, true, true, true);
    gl.depthMask(false);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    this.pxScale = this.dpr * this.opts.hdrScale;    // CSS px -> HDR texels
    for (const L of this.layers) if (L.group === 'web') L.light?.(this, fs);
    if (this.opts.autoExpo !== false) this.measure();
    for (const L of this.layers) if (L.group !== 'web') L.light?.(this, fs);
    // Pass 2: screen. Opaque bodies with colour, lines, then the light on top.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.W, this.H);
    gl.clearColor(0.006, 0.008, 0.018, 1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.BLEND);
    for (const L of this.layers) L.opaque?.(this, fs);
    gl.depthMask(false);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    this.pxScale = this.dpr;
    for (const L of this.layers) L.lines?.(this, fs);
    gl.disable(gl.DEPTH_TEST);
    gl.blendFunc(gl.ONE, gl.ONE);
    const P = this.P.comp;
    gl.useProgram(P.p);
    gl.bindVertexArray(this.fsVao);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.hdr.tex);
    gl.uniform1i(P.u.uHdr, 0);
    gl.uniform1f(P.u.uExposure, 1);
    gl.uniform1f(P.u.uTone, this.opts.tone);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.depthMask(true);
    this.stats.frames++;
    this.stats.lastCpuMs = performance.now() - t0;
    return fs;
  }

  // Render and block until the GPU is done: frame time for the log.
  timedRender() {
    const t0 = performance.now();
    this.render();
    const px = new Uint8Array(4);
    this.gl.readPixels(0, 0, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, px); // forces completion
    return performance.now() - t0;
  }
}

export { U };
