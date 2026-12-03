// Map of the universe: the renderer. One WebGL2 context, the programs built
// from the shared GLSL (shaders/chunks.js), the three passes of a frame, and
// the ledger of every GPU object, so that leaving the map gives all of it
// back (this context lives beside the sky engine's own on phones where
// memory is tight).
//
// A frame, in order:
//   opaque  bodies: depth tested and WRITTEN, no blending
//   lines   orbits, rings, outlines: depth tested, alpha blended
//   light   points and shells: depth tested, ADDED (linear light)
// Only opaque bodies write depth; everything else is tested against them,
// so the globe hides the galaxies behind it at every scale.
//
// This is the minimum that proves the precision path. The half-resolution
// HDR light target, measured exposure, the tone-mapping composite and
// picking are the renderer stream's: they slot in between the passes here
// without changing what a layer sees (FrameState.hdrScale and pass.pxScale
// already carry the light target's scale).

import { VERTEX_HEAD } from './shaders/chunks.js';
import { magLimit, TEN_PC_M } from './handover.js';

/** @typedef {import('../types/map-engine.js').Renderer} Renderer */
/** @typedef {import('../types/map-engine.js').Program} Program */

/** Device pixels per CSS pixel are capped here: beyond 2 the eye gains nothing and the fill cost is squared. */
const DPR_CAP = 2;
/** The space behind the map: near black with a little blue, as the sky view's own background. */
/** @type {[number, number, number, number]} */
const CLEAR_COLOUR = [0.012, 0.02, 0.063, 1];

// Program, Pass and Renderer, the contract a layer sees, are in
// js/types/map-engine.js.

/**
 * Create the renderer on a canvas. Throws if the device offers no WebGL2
 * context (the mode then shows a toast and stays off).
 * @param {HTMLCanvasElement} canvas
 * @returns {Renderer}
 */
export function createRenderer(canvas) {
  const context = canvas.getContext('webgl2', { antialias: false, depth: true, alpha: false, stencil: false });
  if (!context) throw new Error('WebGL2 unavailable');
  const gl = context;

  // The ledger: everything created through this renderer, until freed.
  const live = { buffer: new Map(), vertexArray: new Set(), texture: new Set(), program: new Set() };
  let viewport = { cssW: 1, cssH: 1, dpr: 1, hdrScale: 1 };
  let released = false;

  /** @param {number} type @param {string} source */
  function compile(type, source) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('no shader object: the context is lost');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) || 'shader failed to compile';
      gl.deleteShader(shader);
      throw new Error(log);
    }
    return shader;
  }

  /** @type {Renderer} */
  const renderer = {
    gl,

    /**
     * Compile and link. `feedback` names vertex outputs to capture with
     * transform feedback (the precision probe captures gl_Position itself).
     */
    program(vertexSource, fragmentSource, { feedback = null } = {}) {
      if (!vertexSource.startsWith(VERTEX_HEAD)) throw new Error('a vertex shader must be built from shaders/chunks.js');
      const vs = compile(gl.VERTEX_SHADER, vertexSource);
      const fs = compile(gl.FRAGMENT_SHADER, fragmentSource);
      const handle = gl.createProgram();
      if (!handle) throw new Error('no program object: the context is lost');
      gl.attachShader(handle, vs);
      gl.attachShader(handle, fs);
      if (feedback) gl.transformFeedbackVaryings(handle, feedback, gl.SEPARATE_ATTRIBS);
      gl.linkProgram(handle);
      // Linked or not, the shader objects are no longer needed: the program keeps what it uses.
      gl.detachShader(handle, vs); gl.detachShader(handle, fs);
      gl.deleteShader(vs); gl.deleteShader(fs);
      if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(handle) || 'program failed to link';
        gl.deleteProgram(handle);
        throw new Error(log);
      }
      /** @type {Program['uniforms']} */
      const uniforms = {};
      /** @type {Program['attributes']} */
      const attributes = {};
      // (An active index always has its info while the context lives.)
      for (let i = 0; i < gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS); i++) {
        const { name } = /** @type {WebGLActiveInfo} */ (gl.getActiveUniform(handle, i));
        uniforms[name] = gl.getUniformLocation(handle, name);
      }
      for (let i = 0; i < gl.getProgramParameter(handle, gl.ACTIVE_ATTRIBUTES); i++) {
        const { name } = /** @type {WebGLActiveInfo} */ (gl.getActiveAttrib(handle, i));
        attributes[name] = gl.getAttribLocation(handle, name);
      }
      live.program.add(handle);
      return { handle, uniforms, attributes };
    },

    /** A buffer filled with `data` (a typed array) and counted in the ledger. */
    buffer(target, data, usage = gl.STATIC_DRAW) {
      const b = gl.createBuffer();
      gl.bindBuffer(target, b);
      gl.bufferData(target, data, usage);
      live.buffer.set(b, data.byteLength);
      return b;
    },
    vertexArray() {
      const v = gl.createVertexArray();
      live.vertexArray.add(v);
      return v;
    },
    texture() {
      const t = gl.createTexture();
      live.texture.add(t);
      return t;
    },
    /** Give back anything made by buffer(), vertexArray(), texture() or program(). */
    free(object) {
      const handle = /** @type {Program} */ (object)?.handle || object;
      if (live.buffer.delete(handle)) gl.deleteBuffer(handle);
      else if (live.vertexArray.delete(handle)) gl.deleteVertexArray(handle);
      else if (live.texture.delete(handle)) gl.deleteTexture(handle);
      else if (live.program.delete(handle)) gl.deleteProgram(handle);
    },

    // ---- the frame state on the GPU: the only way a layer positions anything ----

    /** Set uRot, uProj, uD and the exposure (uMagLimit, uLogDOver10pc). Call once per program per frame, after gl.useProgram. */
    bindFrame(program, fs) {
      gl.uniformMatrix3fv(program.uniforms.uRot, false, fs.rot);
      gl.uniform2f(program.uniforms.uProj, fs.fx, fs.fy);
      // A program that does not use uD has no location for it; WebGL ignores a null location.
      gl.uniform1f(program.uniforms.uD ?? null, fs.d);
      // Rule H8: the camera's exposure for this frame, and log10(d / 10 pc) for apparent magnitudes.
      gl.uniform1f(program.uniforms.uMagLimit ?? null, magLimit(fs.d));
      gl.uniform1f(program.uniforms.uLogDOver10pc ?? null, Math.log10(fs.d / TEN_PC_M));
    },
    /** Set the lattice uniforms for one file or buffer: its centre (world metres, float64) and step (metres). */
    bindLattice(program, fs, centreM, stepM) {
      const { cell, frac, stepOverD } = fs.latticeEye(centreM, stepM);
      gl.uniform3i(program.uniforms.uEyeCell, cell[0], cell[1], cell[2]);
      gl.uniform3f(program.uniforms.uEyeFrac, frac[0], frac[1], frac[2]);
      gl.uniform1f(program.uniforms.uStepOverD, stepOverD);
    },
    /** Set uT and uS for a body-local shape: its origin (world metres, float64) and the metres one local unit spans. */
    bindLocal(program, fs, originM, unitM) {
      const { t, s } = fs.ts(originM, unitM);
      gl.uniform3f(program.uniforms.uT, t[0], t[1], t[2]);
      gl.uniform1f(program.uniforms.uS, s);
    },

    // ---- the frame ----

    /** Match the drawing buffer to the canvas's CSS size and return the viewport the camera needs. */
    resize() {
      const dpr = Math.min(globalThis.devicePixelRatio || 1, DPR_CAP);
      const cssW = Math.max(1, canvas.clientWidth), cssH = Math.max(1, canvas.clientHeight);
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
      viewport = { cssW, cssH, dpr, hdrScale: 1 };
      return viewport;
    },
    viewport: () => viewport,

    /**
     * Draw one frame of the registered layers: LayerRegistry.prepare's
     * result for this frame. `budget` comes from the governor (tiers.js).
     */
    frame(fs, layers, budget) {
      const plan = layers.prepare(fs, budget);
      /** @param {import('../types/map-engine.js').Pass['kind']} kind */
      const pass = (kind) => ({ kind, pxScale: fs.dpr, pointScale: plan.pointScale });
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(...CLEAR_COLOUR);
      gl.clearDepth(1);
      gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      // LEQUAL: light at infinite distance lands exactly on the cleared depth and must still draw.
      gl.depthFunc(gl.LEQUAL);

      gl.disable(gl.BLEND);
      layers.draw('opaque', fs, pass('opaque'));

      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      layers.draw('lines', fs, pass('lines'));

      gl.blendFunc(gl.ONE, gl.ONE);
      layers.draw('light', fs, pass('light'));

      gl.depthMask(true);
      gl.bindVertexArray(null);
      return plan;
    },

    /** What is alive on the GPU: counts, and the bytes held in buffers. */
    live: () => ({
      buffers: live.buffer.size, vertexArrays: live.vertexArray.size, textures: live.texture.size, programs: live.program.size,
      bufferBytes: [...live.buffer.values()].reduce((a, b) => a + b, 0)
    }),

    /**
     * Give everything back: any object a layer left behind, then the context
     * itself. After this the renderer is dead; the mode makes a new one.
     */
    release() {
      if (released) return;
      released = true;
      for (const b of live.buffer.keys()) gl.deleteBuffer(b);
      for (const v of live.vertexArray) gl.deleteVertexArray(v);
      for (const t of live.texture) gl.deleteTexture(t);
      for (const p of live.program) gl.deleteProgram(p);
      live.buffer.clear(); live.vertexArray.clear(); live.texture.clear(); live.program.clear();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  };
  return renderer;
}
