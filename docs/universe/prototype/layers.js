// Prototype layers: one of each kind of thing the product must draw, at every
// scale. Everything except the Earth mask, the ephemeris and data/desi_web.bin
// is SYNTHETIC stand-in data (see README).
import { U, v3, radec, galToEq, rng, D2R, cosmo } from './common.js';
import { sphereMesh, ringMesh } from './engine.js';

const REPO = '/repo';
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export const fade = { smooth };

// Shared fade rule for "background" layers that represent a region: visible
// when the eye is outside the region by enough, judged on log10 of
// (eye distance to the region's anchor + d). See ENGINE-DESIGN.md section 1.
export function regionFade(fs, anchor, lo, hi, invert = false) {
  const s = Math.log10(v3.len(v3.sub(fs.eye, anchor)) + fs.d);
  const a = smooth(lo, hi, s);
  return invert ? 1 - a : a;
}

// ---------------------------------------------------------------- buffers --
function glBuf(gl, data, target = gl.ARRAY_BUFFER) {
  const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, gl.STATIC_DRAW); return b;
}

// --------------------------------------------------------- lattice points --
// Int16 x,y,z,type on a lattice (origin Mpc, step Mpc). Chunked by consecutive
// Morton ranges, shuffled inside each chunk so any PREFIX is a uniform
// subsample: LOD is "draw the first n of this chunk", continuous in n.
export class LatticeLayer {
  constructor(o) {
    Object.assign(this, { chunkSize: 32768, energy: 1, sizePx: 1.6, physMpc: 0.03, simLook: 1, selOn: 0, group: 'web', alpha: () => 1 }, o);
  }
  init(E) {
    const gl = E.gl, v = this.data, n = v.length / 4, r = rng(this.seed || 3);
    this.count = n;
    this.chunks = [];
    for (let s = 0; s < n; s += this.chunkSize) {
      const e = Math.min(n, s + this.chunkSize);
      for (let i = e - 1; i > s; i--) {           // Fisher-Yates within the chunk
        const j = s + Math.floor(r() * (i - s + 1));
        for (let k = 0; k < 4; k++) { const t = v[4 * i + k]; v[4 * i + k] = v[4 * j + k]; v[4 * j + k] = t; }
      }
      const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
      for (let i = s; i < e; i++) for (let k = 0; k < 3; k++) { const q = v[4 * i + k]; if (q < mn[k]) mn[k] = q; if (q > mx[k]) mx[k] = q; }
      const c = v3.scale(v3.add(mn, mx), 0.5);
      const vol = Math.max(1, (mx[0] - mn[0]) * (mx[1] - mn[1]) * (mx[2] - mn[2]));
      this.chunks.push({ first: s, count: e - s, c, rad: v3.len(v3.sub(mx, c)) + 1, spacing: Math.cbrt(vol / (e - s)) }); // lattice units
    }
    this.buf = glBuf(gl, v);
    this.data = null; // the GPU holds it now
  }
  prepare(E, fs) {
    const a = this.alpha(fs) * (E.opts.only && !this.name.startsWith(E.opts.only) ? 0 : 1);
    this.vis = [];
    this.a = a;
    if (a <= 0.001) return;
    const stepM = this.step * U.Mpc;
    const eyeL = [0, 1, 2].map((k) => (fs.eye[k] / U.Mpc - this.origin[k]) / this.step);
    this.eyeL = eyeL;
    const halfH = E.cssH / 2, screen = E.cssW * E.cssH;
    let want = 0;
    for (const ch of this.chunks) {
      const rel = v3.scale(v3.sub(ch.c, eyeL), stepM / fs.d);   // d units, double
      const x = v3.dot(fs.r, rel), y = v3.dot(fs.u, rel), w = v3.dot(fs.f, rel);
      const R = ch.rad * stepM / fs.d;
      // sphere vs frustum side planes (double precision on the CPU)
      if (w < -R) continue;
      const kx = Math.hypot(fs.fx, 1), ky = Math.hypot(fs.fy, 1);
      if (x * fs.fx - w > R * kx || -x * fs.fx - w > R * kx || y * fs.fy - w > R * ky || -y * fs.fy - w > R * ky) continue;
      let area;
      if (w <= R) area = screen; else { const rp = R / w * fs.fy * halfH; area = Math.min(screen, Math.PI * rp * rp); }
      const n = Math.min(ch.count, Math.max(64, Math.ceil(area * (E.opts.lodDensity ?? 3))));
      this.vis.push({ ch, n, area, w, R });
      want += n;
    }
    this.want = want;
  }
  light(E, fs) {
    if (!this.vis?.length) return;
    const gl = E.gl, P = E.P.lat;
    gl.useProgram(P.p);
    E.setCommon(P, fs);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.enableVertexAttribArray(P.a.aQ);
    gl.vertexAttribPointer(P.a.aQ, 4, gl.SHORT, false, 8, 0);
    const I = this.eyeL.map(Math.floor);
    gl.uniform3f(P.u.uEyeI, I[0], I[1], I[2]);
    gl.uniform3f(P.u.uEyeF, this.eyeL[0] - I[0], this.eyeL[1] - I[1], this.eyeL[2] - I[2]);
    gl.uniform1f(P.u.uStepD, this.step * U.Mpc / fs.d);
    gl.uniform3f(P.u.uEarthQ, -this.origin[0] / this.step, -this.origin[1] / this.step, -this.origin[2] / this.step);
    gl.uniform1f(P.u.uStepMpc, this.step);
    const splat = E.opts.splat === 'auto' ? 1 : (E.opts.splat || 1);      // kernel-density splatting: bigger sprite, same total light
    this.splatK = 1 / (splat * splat);
    gl.uniform1f(P.u.uSizePx, this.sizePx * splat * E.pxScale);
    // physical radius in HDR px at w = 1 d-unit: (phys/d) * fy * hH/2
    gl.uniform1f(P.u.uPhysPx, this.physMpc * U.Mpc / fs.d * fs.fy * E.hH / 2);
    gl.uniform1f(P.u.uCue, E.opts.cue ? 1 : 0);
    gl.uniform1f(P.u.uColorMode, E.opts.colorMode || 0);
    gl.uniform1f(P.u.uSimLook, this.simLook);
    gl.uniform1f(P.u.uFadeIn, 1);
    gl.uniform2f(P.u.uSlab, E.opts.slab || 0, E.opts.slabFloor ?? 0.12);
    gl.uniform1f(P.u.uSelOn, this.selOn && E.opts.sel ? 1 : 0);
    gl.uniform1f(P.u.uSelMaxR, 7000);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, E.selTex); gl.uniform1i(P.u.uSel, 1);
    let scale = 1;
    const budget = E.opts.pointBudget || 3e6;
    const total = E.groupWant?.[this.group] || this.want;
    if (total > budget) scale = budget / total;
    const e0 = (E.groupEnergy?.[this.group] ?? this.energy) * this.a * (this.splatK || 1);
    let drawn = 0;
    const auto = E.opts.splat === 'auto';
    for (const { ch, n, w, R } of this.vis) {
      const m = Math.max(16, Math.floor(n * scale));
      let k = 1;
      if (auto) {
        // adaptive kernel: ~ the projected mean spacing of the points DRAWN in
        // this chunk, 1..8 CSS px (crisp galaxies close up, a density field far away)
        const sp = ch.spacing * Math.cbrt(ch.count / m) * this.step * U.Mpc / fs.d;
        const px = sp / Math.max(w, R * 0.5, 1e-9) * fs.fy * E.cssH / 2;
        const sz = Math.min(8, Math.max(1, 0.6 * px / this.sizePx));
        gl.uniform1f(P.u.uSizePx, this.sizePx * sz * E.pxScale);
        k = 1 / (sz * sz);
      }
      gl.uniform1f(P.u.uEnergy, e0 * k * ch.count / m);
      gl.drawArrays(gl.POINTS, ch.first, m);
      drawn += m;
    }
    gl.disableVertexAttribArray(P.a.aQ);
    E.stats.points += drawn;
    E.stats.perLayer[this.name] = drawn;
  }
}

// ------------------------------------------------------------ float points --
// chunks: [{ origin: [m,m,m] double, unit: metres per local unit, pos: Float32Array(3n), col: Uint8Array(4n) }]
export class FloatPointsLayer {
  constructor(o) { Object.assign(this, { energy: 1, sizePx: 1.6, physM: 0, mode: 0, hole: null, alpha: () => 1, group: null }, o); }
  init(E) {
    const gl = E.gl;
    this.gpu = this.chunks.map((c) => {
      const n = c.pos.length / 3, r = rng(11);
      for (let i = n - 1; i > 0; i--) {                     // shuffle: prefix = subsample
        const j = Math.floor(r() * (i + 1));
        for (let k = 0; k < 3; k++) { const t = c.pos[3 * i + k]; c.pos[3 * i + k] = c.pos[3 * j + k]; c.pos[3 * j + k] = t; }
        for (let k = 0; k < 4; k++) { const t = c.col[4 * i + k]; c.col[4 * i + k] = c.col[4 * j + k]; c.col[4 * j + k] = t; }
      }
      let rad = 0;
      for (let i = 0; i < n; i++) rad = Math.max(rad, Math.hypot(c.pos[3 * i], c.pos[3 * i + 1], c.pos[3 * i + 2]));
      return { origin: c.origin, unit: c.unit, n, rad, pb: glBuf(gl, c.pos), cb: glBuf(gl, c.col) };
    });
  }
  light(E, fs) {
    const a = this.alpha(fs);
    if (a <= 0.001) return;
    const gl = E.gl, P = E.P.flt;
    gl.useProgram(P.p);
    E.setCommon(P, fs);
    let drawn = 0;
    for (const c of this.gpu) {
      const { T, S } = E.chunkTS(fs, c.origin, c.unit);
      const w = v3.dot(fs.f, T), R = c.rad * S;
      if (w < -R) continue;
      let n = c.n;
      if (w > R) { const rp = R / w * fs.fy * E.cssH / 2; n = Math.min(c.n, Math.max(64, Math.ceil(Math.PI * rp * rp * (E.opts.lodDensity ?? 3)))); }
      gl.bindBuffer(gl.ARRAY_BUFFER, c.pb);
      gl.enableVertexAttribArray(P.a.aP); gl.vertexAttribPointer(P.a.aP, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, c.cb);
      gl.enableVertexAttribArray(P.a.aC); gl.vertexAttribPointer(P.a.aC, 4, gl.UNSIGNED_BYTE, true, 0, 0);
      gl.uniform3f(P.u.uT, T[0], T[1], T[2]);
      gl.uniform1f(P.u.uS, S);
      gl.uniform1f(P.u.uEnergy, this.energy * a * c.n / n);
      gl.uniform1f(P.u.uSizePx, this.sizePx * E.pxScale);
      gl.uniform1f(P.u.uPhysPx, this.physM / fs.d * fs.fy * E.hH / 2);
      gl.uniform1f(P.u.uMode, this.mode);
      gl.uniform1f(P.u.uDpc, fs.d / U.pc);
      const h = this.hole || [0, 0, 0, 0];
      gl.uniform4f(P.u.uHole, h[0], h[1], h[2], h[3]);
      gl.drawArrays(gl.POINTS, 0, n);
      drawn += n;
    }
    gl.disableVertexAttribArray(P.a.aP); gl.disableVertexAttribArray(P.a.aC);
    E.stats.points += drawn;
    E.stats.perLayer[this.name] = drawn;
  }
}

// ----------------------------------------------------------------- bodies --
let SPHERE = null;
function sphereGpu(gl) {
  if (SPHERE) return SPHERE;
  const m = sphereMesh(128, 64);
  SPHERE = { pb: glBuf(gl, m.pos), ub: glBuf(gl, m.uv), ib: glBuf(gl, m.idx, gl.ELEMENT_ARRAY_BUFFER), n: m.idx.length };
  return SPHERE;
}
const rotZ = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, s, 0, -s, c, 0, 0, 0, 1]; };
// body frame -> world given a pole direction (unit) : columns e1, e2, pole
function poleFrame(pole) {
  const p = v3.norm(pole);
  const cz = v3.cross([0, 0, 1], p);
  const e1 = v3.len(cz) > 1e-6 ? v3.norm(cz) : [1, 0, 0];
  const e2 = v3.cross(p, e1);
  return [...e1, ...e2, ...p];
}
export class Body {
  constructor(o) { Object.assign(this, { colA: [0.6, 0.6, 0.6], colB: [0.6, 0.6, 0.6], emissive: 0, frame: [1, 0, 0, 0, 1, 0, 0, 0, 1], ring: null }, o); }
  init(E) {
    const gl = E.gl;
    this.sph = sphereGpu(gl);
    if (this.texUrl) {
      this.tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0]));
      const img = new Image();
      this.ready = new Promise((res) => {
        img.onload = () => {
          gl.bindTexture(gl.TEXTURE_2D, this.tex);
          gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gl.LUMINANCE, gl.UNSIGNED_BYTE, img);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          gl.generateMipmap(gl.TEXTURE_2D);
          this.hasTex = 1; res();
        };
        img.onerror = () => res();
      });
      img.src = this.texUrl;
    }
    if (this.ring) {
      const m = ringMesh(this.ring[0], this.ring[1]);
      this.rg = { pb: glBuf(gl, m.pos), ub: glBuf(gl, m.uv), ib: glBuf(gl, m.idx, gl.ELEMENT_ARRAY_BUFFER), n: m.idx.length };
    }
  }
  drawMesh(E, fs, g, ring) {
    const gl = E.gl, P = E.P.mesh;
    gl.useProgram(P.p);
    E.setCommon(P, fs);
    const { T, S } = E.chunkTS(fs, this.pos, this.radius);
    gl.uniform3f(P.u.uT, T[0], T[1], T[2]);
    gl.uniform1f(P.u.uS, S);
    gl.uniformMatrix3fv(P.u.uBody, false, new Float32Array(this.frame));
    gl.bindBuffer(gl.ARRAY_BUFFER, g.pb); gl.enableVertexAttribArray(P.a.aPos); gl.vertexAttribPointer(P.a.aPos, 3, gl.FLOAT, false, 0, 0);
    if (P.a.aUv !== undefined) { gl.bindBuffer(gl.ARRAY_BUFFER, g.ub); gl.enableVertexAttribArray(P.a.aUv); gl.vertexAttribPointer(P.a.aUv, 2, gl.FLOAT, false, 0, 0); }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.ib);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex || E.whiteTex); gl.uniform1i(P.u.uTex, 0);
    gl.uniform1f(P.u.uHasTex, this.hasTex ? 1 : 0);
    gl.uniform1f(P.u.uEmissive, this.emissive);
    gl.uniform1f(P.u.uRing, ring ? 1 : 0);
    gl.uniform3fv(P.u.uColA, this.colA); gl.uniform3fv(P.u.uColB, this.colB);
    const L = v3.norm(v3.sub(E.sunPos, this.pos));
    gl.uniform3f(P.u.uLight, L[0], L[1], L[2]);
    const V = v3.norm(v3.sub(fs.eye, this.pos));
    gl.uniform3f(P.u.uView, V[0], V[1], V[2]);
    if (ring) gl.disable(gl.CULL_FACE); else { gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); gl.frontFace(gl.CW); }
    gl.drawElements(gl.TRIANGLES, g.n, gl.UNSIGNED_SHORT, 0);
    gl.disable(gl.CULL_FACE);
    gl.disableVertexAttribArray(P.a.aPos); if (P.a.aUv !== undefined) gl.disableVertexAttribArray(P.a.aUv);
  }
  // apparent radius in CSS px
  pxRadius(E, fs) {
    const w = v3.dot(fs.f, v3.sub(this.pos, fs.eye));
    if (w <= 0) return 0;
    return this.radius / w * fs.fy * E.cssH / 2;
  }
  opaque(E, fs) {
    if (this.pxRadius(E, fs) < 0.05 && !this.ring) return;   // sub-pixel: nothing to occlude
    this.drawMesh(E, fs, this.sph, false);
    if (this.rg) this.drawMesh(E, fs, this.rg, true);
  }
  // A bright body is also a light source when it is small (the Sun from afar).
  light(E, fs) {
    if (!this.glow) return;
    const gl = E.gl, P = E.P.flt;
    if (!this.glowBuf) { this.glowBuf = glBuf(gl, new Float32Array([0, 0, 0])); this.glowCol = glBuf(gl, new Uint8Array([255, 240, 200, 131])); } // M = 4.83
    gl.useProgram(P.p); E.setCommon(P, fs);
    const { T } = E.chunkTS(fs, this.pos, 1);
    gl.uniform3f(P.u.uT, T[0], T[1], T[2]); gl.uniform1f(P.u.uS, 1 / fs.d);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.glowBuf); gl.enableVertexAttribArray(P.a.aP); gl.vertexAttribPointer(P.a.aP, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.glowCol); gl.enableVertexAttribArray(P.a.aC); gl.vertexAttribPointer(P.a.aC, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.uniform1f(P.u.uMode, 1); gl.uniform1f(P.u.uDpc, fs.d / U.pc);
    gl.uniform1f(P.u.uEnergy, 1.2); gl.uniform1f(P.u.uSizePx, 2.2 * E.pxScale); gl.uniform1f(P.u.uPhysPx, 0);
    gl.uniform4f(P.u.uHole, 0, 0, 0, 0);
    gl.drawArrays(gl.POINTS, 0, 1);
    gl.disableVertexAttribArray(P.a.aP); gl.disableVertexAttribArray(P.a.aC);
  }
}
export { poleFrame, rotZ };

// ------------------------------------------------------------------ lines --
// chunks: [{ origin (double m), unit (m), pts Float32Array(3n) line strip }]
export class LineLayer {
  constructor(o) { Object.assign(this, { color: [0.5, 0.7, 1, 0.5], dash: 0, alpha: () => 1 }, o); }
  init(E) {
    const gl = E.gl;
    this.gpu = this.chunks.map((c) => {
      const n = c.pts.length / 3, u = new Float32Array(n);
      for (let i = 1; i < n; i++) u[i] = u[i - 1] + Math.hypot(c.pts[3 * i] - c.pts[3 * i - 3], c.pts[3 * i + 1] - c.pts[3 * i - 2], c.pts[3 * i + 2] - c.pts[3 * i - 1]);
      return { origin: c.origin, unit: c.unit, n, pb: glBuf(gl, c.pts), ub: glBuf(gl, u), dash: c.dash ?? this.dash, alpha: c.alpha, color: c.color };
    });
  }
  lines(E, fs) {
    const a0 = this.alpha(fs);
    if (a0 <= 0.001) return;
    const gl = E.gl, P = E.P.line;
    gl.useProgram(P.p); E.setCommon(P, fs);
    for (const c of this.gpu) {
      const a = a0 * (c.alpha ? c.alpha(fs, E) : 1);
      if (a <= 0.001) continue;
      const { T, S } = E.chunkTS(fs, typeof c.origin === 'function' ? c.origin() : c.origin, c.unit);
      gl.uniform3f(P.u.uT, T[0], T[1], T[2]); gl.uniform1f(P.u.uS, S);
      const col = c.color || this.color;
      gl.uniform4f(P.u.uCol, col[0], col[1], col[2], col[3] * a);
      // dash period: in local units -> ~12 px on screen at the chunk's distance
      gl.uniform1f(P.u.uDash, c.dash ? c.dash : 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, c.pb); gl.enableVertexAttribArray(P.a.aP); gl.vertexAttribPointer(P.a.aP, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, c.ub); gl.enableVertexAttribArray(P.a.aU); gl.vertexAttribPointer(P.a.aU, 1, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.LINE_STRIP, 0, c.n);
    }
    gl.disableVertexAttribArray(P.a.aP); gl.disableVertexAttribArray(P.a.aU);
  }
}

// ------------------------------------------------------------------ edge --
export class EdgeShell {
  constructor(o) { Object.assign(this, o); }
  init(E) { this.sph = sphereGpu(E.gl); }
  light(E, fs) {
    const R = this.radius;
    const a = smooth(-2.2, -1.0, Math.log10(fs.d / R) ) ;
    if (a <= 0.001) return;
    const gl = E.gl, P = E.P.shell;
    gl.useProgram(P.p); E.setCommon(P, fs);
    const { T, S } = E.chunkTS(fs, [0, 0, 0], R);
    gl.uniform3f(P.u.uT, T[0], T[1], T[2]); gl.uniform1f(P.u.uS, S);
    gl.uniformMatrix3fv(P.u.uBody, false, new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]));
    const eyeN = v3.scale(fs.eye, 1 / R);
    gl.uniform3f(P.u.uView, eyeN[0], eyeN[1], eyeN[2]);
    gl.uniform1f(P.u.uAlpha, a * 3.0);
    gl.uniform1f(P.u.uInside, 1 - smooth(0.8, 1.6, v3.len(fs.eye) / R)); // no step as the eye crosses the shell
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sph.pb); gl.enableVertexAttribArray(P.a.aPos); gl.vertexAttribPointer(P.a.aPos, 3, gl.FLOAT, false, 0, 0);
    if (P.a.aUv !== undefined) { gl.bindBuffer(gl.ARRAY_BUFFER, this.sph.ub); gl.enableVertexAttribArray(P.a.aUv); gl.vertexAttribPointer(P.a.aUv, 2, gl.FLOAT, false, 0, 0); }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.sph.ib);
    gl.drawElements(gl.TRIANGLES, this.sph.n, gl.UNSIGNED_SHORT, 0);
    gl.disableVertexAttribArray(P.a.aPos); if (P.a.aUv !== undefined) gl.disableVertexAttribArray(P.a.aUv);
  }
}

// ============================================================ scene build ==
export async function buildScene(E, { planets, date }) {
  const gl = E.gl;
  E.whiteTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, E.whiteTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([255]));
  const labels = [];
  const L = (o) => { labels.push(o); return o; };

  // ---- Solar System from the app's own ephemeris (geocentric) ----
  const sunEq = planets.computeSunPosition(date);
  const sunPos = radec(sunEq.ra, sunEq.dec, sunEq.distanceAu * U.AU);
  E.sunPos = sunPos;
  const moonEq = planets.computeMoonPosition(date);
  const moonPos = radec(moonEq.ra, moonEq.dec, moonEq.distanceKm * 1e3);
  const gmst = ((280.46061837 + 360.98564736629 * ((date.getTime() / 86400000 + 2440587.5) - 2451545.0)) % 360) * D2R;

  const earth = E.addLayer(new Body({ name: 'Earth', pos: [0, 0, 0], radius: 6.371e6, texUrl: `${REPO}/assets/earth_land.png`, colA: [0.10, 0.30, 0.75], colB: [0.40, 0.66, 0.32], frame: rotZ(gmst - Math.PI) }));
  const moon = E.addLayer(new Body({ name: 'Moon', pos: moonPos, radius: 1.7374e6, colA: [0.62, 0.61, 0.58], colB: [0.62, 0.61, 0.58] }));
  const sun = E.addLayer(new Body({ name: 'Sun', pos: sunPos, radius: 6.957e8, colA: [1.0, 0.92, 0.75], colB: [1, 0.92, 0.75], emissive: 1, glow: true }));
  L({ name: 'Earth', pos: [0, 0, 0], rank: 0, body: earth, kind: 'home' });
  L({ name: 'Moon', pos: moonPos, rank: 2, body: moon, parent: [0, 0, 0] });
  L({ name: 'Sun', pos: sunPos, rank: 1, body: sun, parent: null, sepMin: 0 });

  const PL = { mercury: [2.4397e6, [0.55, 0.53, 0.5]], venus: [6.0518e6, [0.9, 0.82, 0.6]], mars: [3.3895e6, [0.8, 0.42, 0.25]], jupiter: [6.9911e7, [0.82, 0.72, 0.58]], saturn: [5.8232e7, [0.86, 0.78, 0.58]], uranus: [2.5362e7, [0.6, 0.82, 0.86]], neptune: [2.4622e7, [0.36, 0.5, 0.9]], pluto: [1.1883e6, [0.75, 0.68, 0.6]] };
  const PERIOD_D = { mercury: 88, venus: 224.7, mars: 687, jupiter: 4333, saturn: 10759, uranus: 30687, neptune: 60190, pluto: 90560 };
  const geo = planets.computePlanetPositions(date);
  const orbitChunks = [];
  for (const g of geo) {
    const [rad, col] = PL[g.body];
    const pos = radec(g.ra, g.dec, g.distanceAu * U.AU);
    const saturnPole = radec(40.589, 83.537);
    const b = E.addLayer(new Body({ name: g.body, pos, radius: rad, colA: col, colB: col, ring: g.body === 'saturn' ? [74500e3 / rad, 136780e3 / rad] : null, frame: g.body === 'saturn' ? poleFrame(saturnPole) : undefined }));
    L({ name: planets.PLANET_LABELS[g.body], pos, rank: g.body === 'pluto' ? 4 : 3, body: b, parent: sunPos, kind: g.body === 'pluto' ? 'dwarf' : 'planet' });
    // Heliocentric orbit sampled from the same ephemeris, placed around the
    // Sun's CURRENT geocentric position (so it passes through the planet).
    // Chunked: 32 sub-arcs, each with its own origin, so no float32 local
    // coordinate is large compared with what is near the eye.
    const N = 512, pts = [];
    for (let i = 0; i <= N; i++) {
      const t = new Date(date.getTime() + (i / N) * PERIOD_D[g.body] * 86400000);
      const gp = planets.computePlanetPositions(t).find((x) => x.body === g.body);
      const se = planets.computeSunPosition(t);
      const helio = v3.sub(radec(gp.ra, gp.dec, gp.distanceAu * U.AU), radec(se.ra, se.dec, se.distanceAu * U.AU));
      pts.push(v3.add(helio, sunPos));
    }
    for (let k = 0; k < 32; k++) {
      const seg = pts.slice(k * 16, k * 16 + 17), o = seg[0];
      const unit = U.AU / 1000;
      const arr = new Float32Array(seg.flatMap((p) => v3.scale(v3.sub(p, o), 1 / unit)));
      orbitChunks.push({ origin: o, unit, pts: arr, alpha: (fs, E2) => orbitAlpha(E2, fs, g.distanceAu * U.AU, sunPos, pos), color: [0.45, 0.65, 1.0, 0.55] });
    }
  }
  // Earth's own orbit (around the Sun, passing through the origin)
  {
    const N = 512, pts = [];
    for (let i = 0; i <= N; i++) {
      const t = new Date(date.getTime() + (i / N) * 365.25 * 86400000);
      const se = planets.computeSunPosition(t);
      pts.push(v3.add(v3.scale(radec(se.ra, se.dec, se.distanceAu * U.AU), -1), sunPos));
    }
    for (let k = 0; k < 32; k++) {
      const seg = pts.slice(k * 16, k * 16 + 17), o = seg[0], unit = U.AU / 1000;
      orbitChunks.push({ origin: o, unit, pts: new Float32Array(seg.flatMap((p) => v3.scale(v3.sub(p, o), 1 / unit))), alpha: (fs, E2) => orbitAlpha(E2, fs, U.AU, sunPos, [0, 0, 0]), color: [0.45, 0.85, 1.0, 0.6] });
    }
  }
  // Moon's orbit around Earth
  {
    const N = 360, pts = [];
    for (let i = 0; i <= N; i++) {
      const t = new Date(date.getTime() + (i / N) * 27.32 * 86400000);
      const m = planets.computeMoonPosition(t);
      pts.push(radec(m.ra, m.dec, m.distanceKm * 1e3));
    }
    orbitChunks.push({ origin: [0, 0, 0], unit: 1e3, pts: new Float32Array(pts.flatMap((p) => v3.scale(p, 1e-3))), alpha: (fs, E2) => orbitAlpha(E2, fs, 3.84e8, [0, 0, 0], moonPos), color: [0.7, 0.7, 0.75, 0.6] });
  }
  E.addLayer(new LineLayer({ name: 'orbits', chunks: orbitChunks }));

  // ---- belts and schematic regions (heliocentric) ----
  const r = rng(5);
  const ecl = [1, 0, 0, 0, Math.cos(23.44 * D2R), Math.sin(23.44 * D2R), 0, -Math.sin(23.44 * D2R), Math.cos(23.44 * D2R)];
  const eclToEq = (p) => [p[0], ecl[4] * p[1] - ecl[5] * p[2], ecl[5] * p[1] + ecl[4] * p[2]];
  const belt = (n, r0, r1, h, col) => {
    const pos = new Float32Array(n * 3), c = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      const rr = r0 + (r1 - r0) * r(), a = 2 * Math.PI * r();
      const p = eclToEq([rr * Math.cos(a), rr * Math.sin(a), r.gauss() * h * rr]);
      pos.set(p, 3 * i); c.set([...col, 255], 4 * i);
    }
    return { origin: sunPos, unit: U.AU, pos, col: c };
  };
  E.addLayer(new FloatPointsLayer({ name: 'asteroid belt', chunks: [belt(30000, 2.1, 3.3, 0.08, [200, 180, 150])], energy: 0.05, sizePx: 1.2, alpha: (fs) => smooth(10.6, 11.4, Math.log10(fs.d)) * (1 - smooth(13.2, 13.8, Math.log10(fs.d))) }));
  E.addLayer(new FloatPointsLayer({ name: 'Kuiper belt', chunks: [belt(30000, 30, 50, 0.1, [160, 190, 230])], energy: 0.05, sizePx: 1.2, alpha: (fs) => smooth(11.8, 12.6, Math.log10(fs.d)) * (1 - smooth(14.0, 14.6, Math.log10(fs.d))) }));
  // Oort cloud: SCHEMATIC. Hollow-ring sprites would carry it in product; here
  // a dashed outline plus a very faint cloud.
  {
    const n = 40000, pos = new Float32Array(n * 3), c = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      const rr = 2000 * Math.pow(50, r()), zz = 2 * r() - 1, ph = 2 * Math.PI * r(), s = Math.sqrt(1 - zz * zz);
      pos.set([rr * s * Math.cos(ph), rr * s * Math.sin(ph), rr * zz], 3 * i); c.set([150, 140, 200, 255], 4 * i);
    }
    E.addLayer(new FloatPointsLayer({ name: 'Oort cloud (schematic)', chunks: [{ origin: sunPos, unit: U.AU, pos, col: c }], energy: 0.02, sizePx: 1.2, alpha: (fs) => smooth(14.2, 15.0, Math.log10(fs.d)) * (1 - smooth(16.6, 17.2, Math.log10(fs.d))) }));
    const circ = (R) => { const a = []; for (let i = 0; i <= 256; i++) { const t = i / 256 * 2 * Math.PI; a.push(...eclToEq([R * Math.cos(t), R * Math.sin(t), 0])); } return new Float32Array(a); };
    E.addLayer(new LineLayer({ name: 'schematic outlines', chunks: [
      { origin: sunPos, unit: U.AU, pts: circ(120), dash: 0.05, color: [0.9, 0.7, 1.0, 0.5], alpha: (fs) => smooth(12.4, 13.0, Math.log10(fs.d)) * (1 - smooth(14.6, 15.2, Math.log10(fs.d))) },
      { origin: sunPos, unit: U.AU, pts: circ(2000), dash: 0.0016, color: [0.8, 0.7, 1.0, 0.4], alpha: (fs) => smooth(14.0, 14.6, Math.log10(fs.d)) * (1 - smooth(16.4, 17.0, Math.log10(fs.d))) },
      { origin: sunPos, unit: U.AU, pts: circ(100000), dash: 0.00004, color: [0.8, 0.7, 1.0, 0.4], alpha: (fs) => smooth(15.3, 15.9, Math.log10(fs.d)) * (1 - smooth(17.2, 17.8, Math.log10(fs.d))) }
    ] }));
    L({ name: 'Asteroid belt', pos: v3.add(sunPos, eclToEq([2.7 * U.AU * 0.7, -2.7 * U.AU * 0.7, 0])), rank: 5, extent: 2.7 * U.AU });
    L({ name: 'Kuiper belt', pos: v3.add(sunPos, eclToEq([40 * U.AU * 0.7, -40 * U.AU * 0.7, 0])), rank: 5, extent: 40 * U.AU });
    L({ name: 'Heliopause ~120 AU', pos: v3.add(sunPos, eclToEq([0, -120 * U.AU, 0])), rank: 6, extent: 120 * U.AU, kind: 'schematic' });
    L({ name: 'Oort cloud (never observed)', pos: v3.add(sunPos, eclToEq([0, -30000 * U.AU, 0])), rank: 5, extent: 3e4 * U.AU, kind: 'schematic' });
  }

  // ---- nearby stars: named real ones + a synthetic field within 60 pc ----
  {
    const named = [['Proxima Centauri', 217.429, -62.680, 1.302, 15.5, [255, 150, 110]], ['Alpha Centauri', 219.900, -60.835, 1.339, 4.1, [255, 240, 210]],
      ['Barnard\'s Star', 269.452, 4.693, 1.828, 13.2, [255, 150, 110]], ['Sirius', 101.287, -16.716, 2.637, 1.42, [200, 220, 255]],
      ['Vega', 279.235, 38.784, 7.68, 0.58, [200, 220, 255]], ['Arcturus', 213.915, 19.182, 11.26, -0.3, [255, 200, 150]],
      ['Betelgeuse', 88.793, 7.407, 168, -5.85, [255, 160, 110]], ['Polaris', 37.955, 89.264, 133, -3.6, [255, 245, 220]]];
    const n = 120000, pos = new Float32Array(n * 3), c = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      const rr = 60 * Math.cbrt(r()), zz = 2 * r() - 1, ph = 2 * Math.PI * r(), s = Math.sqrt(1 - zz * zz);
      const M = Math.min(16.5, Math.max(-2, 4.8 + 3.2 * r.gauss() + 3));
      const warm = Math.max(0, Math.min(1, (M - 2) / 12));
      pos.set([rr * s * Math.cos(ph), rr * s * Math.sin(ph), rr * zz], 3 * i);
      c.set([255, Math.round(235 - 80 * warm), Math.round(220 - 140 * warm), Math.round((M + 8) / 25 * 255)], 4 * i);
    }
    for (let k = 0; k < named.length; k++) {
      const [nm, ra, dec, dpc, M, col] = named[k];
      pos.set(radec(ra, dec, dpc), 3 * k); c.set([...col, Math.round((M + 8) / 25 * 255)], 4 * k);
      L({ name: nm, pos: v3.add(sunPos, radec(ra, dec, dpc * U.pc)), rank: k < 4 ? 6 : 7, extent: dpc * U.pc, parent: sunPos });
    }
    // keep the named ones at the front of the shuffle by giving them their own chunk
    const namedChunk = { origin: sunPos, unit: U.pc, pos: pos.slice(0, named.length * 3), col: c.slice(0, named.length * 4) };
    const field = { origin: sunPos, unit: U.pc, pos: pos.slice(named.length * 3), col: c.slice(named.length * 4) };
    E.addLayer(new FloatPointsLayer({ name: 'stars', chunks: [namedChunk, field], energy: 0.9, sizePx: 1.5, mode: 1, alpha: (fs) => regionFade(fs, sunPos, 19.3, 20.1, true) }));
  }

  // ---- the Milky Way: particle model, oriented by the IAU galactic frame ----
  const gcPos = galToEq([8.178 * U.kpc, 0, 0]);
  {
    const n = 300000, pos = new Float32Array(n * 3), c = new Uint8Array(n * 4);
    const toEq = (x, y, z) => galToEq([x, y, z]);
    for (let i = 0; i < n; i++) {
      let X, Y, Z, col;
      const u = r();
      if (u < 0.18) { // bulge + bar
        const bx = r.gauss() * 1.6, by = r.gauss() * 0.55, bz = r.gauss() * 0.45, ang = 27 * D2R;
        X = bx * Math.cos(ang) - by * Math.sin(ang); Y = bx * Math.sin(ang) + by * Math.cos(ang); Z = bz; col = [255, 214, 160, 255];
      } else {
        let R, ph;
        for (;;) {
          R = -2.6 * Math.log((r() || 1e-9) * (r() || 1e-9)); ph = 2 * Math.PI * r();
          const arm = Math.cos(2 * (ph - Math.log(Math.max(R, 0.5)) / Math.tan(12 * D2R)));
          if (R < 18 && r() < (0.35 + 0.65 * Math.pow(0.5 + 0.5 * arm, 3))) break;
        }
        X = R * Math.cos(ph); Y = R * Math.sin(ph); Z = (r() < 0.5 ? -1 : 1) * Math.log(1 / (r() || 1e-9)) * 0.25;
        const young = r() < 0.4;
        col = young ? [190, 210, 255, 255] : [255, 236, 210, 255];
      }
      // galactocentric (X toward Sun's side) -> heliocentric galactic (x toward GC)
      const p = toEq(8.178 - X, Y, Z + 0.02);
      pos.set(p, 3 * i); c.set(col, 4 * i);
    }
    // product: hole of 100 pc around the Sun where real stars take over
    E.addLayer(new FloatPointsLayer({ name: 'Milky Way model', chunks: [{ origin: sunPos, unit: U.kpc, pos, col: c }], energy: 0.25, sizePx: 1.6, hole: [0, 0, 0, 0.1], alpha: (fs) => smooth(15.5, 16.8, Math.log10(fs.d)) }));
    L({ name: 'Milky Way', pos: gcPos, rank: 1, extent: 15 * U.kpc, minLogD: 19.6 });
    L({ name: 'Galactic centre', pos: gcPos, rank: 6, extent: 3 * U.kpc, maxLogD: 20.7 });
  }

  // ---- Local Group: real-ish positions; Andromeda as a particle disc ----
  const LG = [['Andromeda (M31)', 10.685, 41.269, 0.765, 1], ['Triangulum (M33)', 23.462, 30.660, 0.84, 3], ['Large Magellanic Cloud', 80.894, -69.756, 0.050, 2], ['Small Magellanic Cloud', 13.187, -72.829, 0.062, 4],
    ['M32', 10.674, 40.865, 0.763, 8], ['M110', 10.092, 41.685, 0.82, 8], ['NGC 6822', 296.24, -14.80, 0.50, 7], ['IC 1613', 16.199, 2.118, 0.73, 7], ['Leo I', 152.117, 12.307, 0.254, 8], ['Sagittarius dSph', 283.83, -30.55, 0.026, 6], ['WLM', 0.492, -15.461, 0.93, 8]];
  {
    const n = 60000, pos = new Float32Array(n * 3), c = new Uint8Array(n * 4);
    const m31 = radec(10.685, 41.269, 1), N = [0, 0, 1];
    const eE = v3.norm(v3.cross(N, m31)), eN = v3.cross(m31, eE);
    const PA = 38 * D2R, inc = 77 * D2R;
    const maj = v3.add(v3.scale(eN, Math.cos(PA)), v3.scale(eE, Math.sin(PA)));
    const minSky = v3.add(v3.scale(eN, -Math.sin(PA)), v3.scale(eE, Math.cos(PA)));
    const normal = v3.norm(v3.add(v3.scale(m31, -Math.cos(inc)), v3.scale(minSky, Math.sin(inc))));
    const e2 = v3.cross(normal, maj);
    for (let i = 0; i < n; i++) {
      let R, ph; const u = r();
      if (u < 0.2) { R = Math.abs(r.gauss()) * 1.2; ph = 2 * Math.PI * r(); }
      else { for (;;) { R = -5.5 * Math.log((r() || 1e-9) * (r() || 1e-9)) * 0.5; ph = 2 * Math.PI * r(); const arm = Math.cos(2 * (ph - Math.log(Math.max(R, 0.5)) / Math.tan(10 * D2R))); if (R < 30 && r() < 0.4 + 0.6 * Math.pow(0.5 + 0.5 * arm, 3)) break; } }
      const zz = r.gauss() * 0.3;
      const p = v3.add(v3.add(v3.scale(maj, R * Math.cos(ph)), v3.scale(e2, R * Math.sin(ph))), v3.scale(normal, zz));
      pos.set(p, 3 * i); c.set(u < 0.2 ? [255, 214, 170, 255] : [210, 220, 255, 255], 4 * i);
    }
    E.addLayer(new FloatPointsLayer({ name: 'Andromeda model', chunks: [{ origin: radec(10.685, 41.269, 0.765 * U.Mpc), unit: U.kpc, pos, col: c }], energy: 0.25, sizePx: 1.5, alpha: (fs) => smooth(18.6, 19.6, Math.log10(fs.d)) }));
    // other Local Group members as sprites
    const m = LG.length, p2 = new Float32Array(m * 3), c2 = new Uint8Array(m * 4);
    LG.forEach(([nm, ra, dec, dist, rank], k) => {
      const p = radec(ra, dec, dist * 1000); // kpc
      p2.set(p, 3 * k); c2.set([230, 230, 255, rank < 5 ? 255 : 120], 4 * k);
      L({ name: nm, pos: radec(ra, dec, dist * U.Mpc), rank: 4 + rank * 0.5, extent: dist * U.Mpc, parent: [0, 0, 0] });
    });
    E.addLayer(new FloatPointsLayer({ name: 'Local Group galaxies', chunks: [{ origin: [0, 0, 0], unit: U.kpc, pos: p2, col: c2 }], energy: 3, sizePx: 2.2, physM: 3 * U.kpc, alpha: (fs) => smooth(19.0, 19.8, Math.log10(fs.d)) }));
  }

  // ---- named nearby clusters and superclusters (labels; points come from the web layers) ----
  for (const [nm, ra, dec, dMpc, rank, kind] of [['Virgo Cluster', 187.7, 12.4, 16.5, 3], ['Fornax Cluster', 54.62, -35.45, 19, 5], ['Coma Cluster', 194.95, 27.98, 100, 4], ['Perseus Cluster', 49.95, 41.51, 75, 5], ['Shapley Supercluster', 201.9, -31.5, 200, 4], ['Great Attractor region', 243.6, -60.9, 68, 5, 'contested'], ['Laniakea (approx. centre)', 243.6, -60.9, 77, 3, 'schematic']]) {
    L({ name: nm, pos: radec(ra, dec, dMpc * U.Mpc), rank, extent: dMpc * U.Mpc, kind, minLogD: 22.6 });
  }
  // ---- deep landmarks (positions: real directions, comoving distance from z) ----
  for (const [nm, ra, dec, z, rank] of [['JADES-GS-z14-0 (z = 14.32)', 53.083, -27.856, 14.32, 3], ['Quasar J0313-1806 (z = 7.64)', 48.32, -18.11, 7.64, 4], ['El Gordo cluster (z = 0.87)', 15.72, -49.25, 0.87, 5], ['SPT-CL J2106-5844 (z = 1.13)', 316.52, -58.74, 1.13, 6]]) {
    L({ name: nm, pos: radec(ra, dec, cosmo.dcMpc(z) * U.Mpc), rank, extent: cosmo.dcMpc(z) * U.Mpc, minLogD: 24.8 });
  }
  const edgeR = cosmo.horizonMpc * U.Mpc;
  L({ name: 'Edge of the observable universe', pos: radec(0, -55, edgeR), rank: 1, extent: edgeR, minLogD: 25.6, kind: 'edge' });

  return { labels, sunPos, moonPos, gcPos, edgeR, earth };
}

// orbit visibility: on screen radius between ~6 px and ~40 screen heights; and
// it fades as the eye moves far from the Sun.
function orbitAlpha(E, fs, a, centre, planetPos) {
  const px = a / fs.d * fs.fy * E.cssH / 2;
  return smooth(4, 14, px) * (1 - smooth(8e3, 4e4, px));
}

// --------------------------------------------- reference distance rings --
// Circles around Earth in the celestial-equator plane at round distances in
// the unit the HUD uses at that scale. Each fades by its on-screen radius, so
// two or three are visible at any zoom. The HUD labels them.
export const RINGS = [
  [1e7, '10,000 km'], [1e8, '100,000 km'], [3.844e8, 'Moon 384,400 km'], [1e9, '1 million km'],
  [1, '1 AU', 'AU'], [10, '10 AU', 'AU'], [100, '100 AU', 'AU'], [1000, '1,000 AU', 'AU'], [10000, '10,000 AU', 'AU'],
  [1, '1 light-year', 'ly'], [10, '10 light-years', 'ly'], [100, '100 light-years', 'ly'], [1e3, '1,000 light-years', 'ly'],
  [1e4, '10,000 light-years', 'ly'], [1e5, '100,000 light-years', 'ly'], [1e6, '1 million light-years', 'ly'],
  [1e7, '10 million light-years', 'ly'], [1e8, '100 million light-years', 'ly'], [1e9, '1 billion light-years', 'ly'],
  [1e10, '10 billion light-years', 'ly'], [3e10, '30 billion light-years', 'ly']
].map(([v, text, unit]) => ({ R: v * (unit === 'AU' ? U.AU : unit === 'ly' ? U.ly : 1), text }));
export function ringAlpha(E, fs, R) {
  const px = R / fs.d * fs.fy * E.cssH / 2;
  return smooth(45, 100, px) * (1 - smooth(500, 1100, px));
}
export function buildRings(E) {
  const uc = [];
  for (let i = 0; i <= 256; i++) { const t = i / 256 * 2 * Math.PI; uc.push(Math.cos(t), Math.sin(t), 0); }
  const pts = new Float32Array(uc);
  E.addLayer(new LineLayer({ name: 'distance rings', chunks: RINGS.map(({ R }) => ({ origin: [0, 0, 0], unit: R, pts, color: [0.55, 0.75, 1.0, 0.28], alpha: (fs, E2) => ringAlpha(E2, fs, R) })) }));
  return RINGS;
}
