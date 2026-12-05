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
// Then, when a layer draws into it, the web's light pass (ENGINE-DESIGN.md
// 5.2; the rules and numbers are exposure.js):
//   hdr     a light buffer at the tier's hdrScale of the screen (half floats,
//           or the checked "rgba8" fallback): the bodies' depth again, then
//           the light of every layer whose lightTarget is 'hdr', added
//   measure (L, L^2) at a quarter resolution, its mip chain to one texel,
//           E[L^2]/E[L] packed into one pixel and read back asynchronously
//           (pixel-pack buffer and fence, a frame or more late): the exposure
//           for the next frames
//   composite  the buffer tone-mapped with asinh and added over the screen
// Layers that keep their own brightness (rule H8: stars, the Local Volume,
// the Solar System) are not touched by any of this.

import { VERTEX_HEAD } from './shaders/chunks.js';
import { magLimit, TEN_PC_M } from './handover.js';
import { SCREEN_VERTEX, LUM_FRAGMENT, ENCODE_FRAGMENT, COMPOSITE_FRAGMENT } from './shaders/composite.js';
import { lightTargetFormat, storeScale, storeStep, decodeStatistic, statisticOfDrawnBytes, exposureTarget, approachExposure, exposureSettled, POINT_LIGHT_CAP } from './exposure.js';

/** @typedef {import('../types/map-engine.js').Renderer} Renderer */
/** @typedef {import('../types/map-engine.js').Program} Program */
/** @typedef {import('../types/map-engine.js').LightState} LightState */

/** Device pixels per CSS pixel are capped here: beyond 2 the eye gains nothing and the fill cost is squared. */
const DPR_CAP = 2;
/** Exposure before the first measurement: a quarter of the cap, so a first frame neither burns nor hides. */
const FIRST_EXPOSURE = POINT_LIGHT_CAP / 4;
/** Longest frame interval the exposure's smoothing counts, ms (a frame after a sleep is not 10 s of approach). */
const MAX_EXPOSURE_DT_MS = 100;
/** The space behind the map: near black with a little blue, as the sky view's own background. */
/** @type {[number, number, number, number]} */
const CLEAR_COLOUR = [0.012, 0.02, 0.063, 1];

// Program, Pass and Renderer, the contract a layer sees, are in
// js/types/map-engine.js.

/**
 * The bytes of an RGBA8 texture as uploaded (rows in texture order: row 0 first, i.e. the image's top row when it was
 * uploaded without UNPACK_FLIP_Y), read back through a framebuffer: one mip `level` of a TEXTURE_2D, or one `layer`
 * of a TEXTURE_2D_ARRAY; the rectangle (x, y, w, h). What the programs sample, by construction. Used where a picture
 * just uploaded is measured (sun.js the disc picture's limb profile, bodystream.js a tile's mean colour) instead of
 * drawing the decoded ImageBitmap into a 2D canvas and reading that back: Playwright 1.56's WebKit (the CI's) gave
 * values there that changed from run to run (a Sun burnt white, a far Jupiter grey), while the texture drawn from
 * the same bitmap, and readPixels, were right. A synchronous read, so only once per picture or level-0 tile.
 * The framebuffer, read-framebuffer and pixel-pack bindings are restored. Null: the texture cannot be read.
 * @param {WebGL2RenderingContext} gl @param {WebGLTexture} texture
 * @param {{level?: number, layer?: number, x?: number, y?: number, w: number, h: number}} at  layer >= 0: an array's
 * @returns {Uint8Array | null}
 */
export function readTexturePixels(gl, texture, { level = 0, layer = -1, x = 0, y = 0, w, h }) {
  if (!gl || !texture || !(w > 0 && h > 0) || gl.isContextLost()) return null;
  const prevRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), prevPack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
  const fb = gl.createFramebuffer();
  try {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
    if (layer >= 0) gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, level, layer);
    else gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, level);
    if (gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const out = new Uint8Array(w * h * 4);
    gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  } catch {
    return null;
  } finally {
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPack);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevRead);
    gl.deleteFramebuffer(fb);
  }
}

/**
 * Create the renderer on a canvas. Throws if the device offers no WebGL2
 * context (the mode then shows a toast and stays off).
 * @param {HTMLCanvasElement} canvas
 * @param {{hdrScale?: number, kernelCapPx?: number, lightFormat?: 'auto'|'rgba8'}} [options]
 *        `hdrScale`: light-buffer pixels per device pixel (the tier's);
 *        `kernelCapPx`: the tier's widest point kernel; `lightFormat` 'rgba8'
 *        forces the fallback (the test suite's lever: it must keep working
 *        on a device without half-float render targets).
 * @returns {Renderer}
 */
export function createRenderer(canvas, { hdrScale = 0.5, kernelCapPx = 8, lightFormat = 'auto' } = {}) {
  const context = canvas.getContext('webgl2', { antialias: false, depth: true, alpha: false, stencil: false });
  if (!context) throw new Error('WebGL2 unavailable');
  const gl = context;

  // The ledger: everything created through this renderer, until freed.
  const live = { buffer: new Map(), vertexArray: new Set(), texture: new Set(), program: new Set() };
  let viewport = { cssW: 1, cssH: 1, dpr: 1, hdrScale: 1 };
  let released = false;

  // The light pipeline's own GPU objects (targets, programs, the read-back
  // buffer): not a layer's, so not in the ledger; release() frees them.
  /** @type {any} */
  let lt = null;
  const exposureState = { exposure: FIRST_EXPOSURE, target: /** @type {number | null} */ (null), statistic: /** @type {number | null} */ (null),
    measurements: 0, lastMs: 0, drawn: false,
    // Whether the exposure is known to fit what is drawn: a measurement of a frame drawn since the
    // content last changed (epoch) found the light per point it was drawn with. Until then the loop
    // keeps drawing and measuring; after it, the loop may sleep and no read-back is issued.
    frame: 0, epoch: 0, signature: '', confirmed: false };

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

  /**
   * Compile and link, and look the locations up once.
   * @param {string} vertexSource @param {string} fragmentSource @param {string[] | null} feedback
   * @returns {Program}
   */
  function link(vertexSource, fragmentSource, feedback) {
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
    return { handle, uniforms, attributes };
  }


  // ---- the web's light pipeline (exposure.js has the rules) ----

  /** Make the light pipeline's targets for a canvas of w x h device px, in `format`; null if the format is not renderable here. */
  /** @param {number} w @param {number} h @param {'rgba16f'|'rgba8'} format */
  function makeTargets(w, h, format) {
    const internal = format === 'rgba16f' ? gl.RGBA16F : gl.RGBA8;
    const lw = Math.max(1, Math.round(w * hdrScale)), lh = Math.max(1, Math.round(h * hdrScale));
    // The statistic's target: about half the light buffer, rounded UP to powers of two, so that its mip
    // chain averages every texel (a non-power-of-two chain may drop rows and columns) and each of its
    // texels' bilinear sample, 1 to 2 light texels apart, leaves no light texel unread.
    const pow2 = (/** @type {number} */ x) => 2 ** Math.ceil(Math.log2(Math.max(1, x)));
    const sw = pow2(lw / 2), sh = pow2(lh / 2);
    const topLevel = Math.floor(Math.log2(Math.max(sw, sh)));
    /** @param {number} tw @param {number} th @param {number} levels @param {number} fmt */
    const tex = (tw, th, levels, fmt) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, levels, fmt, tw, th);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_NEAREST : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    /** @param {WebGLTexture | null} t */
    const fbo = (t) => {
      const f = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      return f;
    };
    const t = { format, w, h, lw, lh, sw, sh, topLevel,
      light: tex(lw, lh, 1, internal), lum: tex(sw, sh, topLevel + 1, internal), stat: tex(1, 1, 1, gl.RGBA8),
      depth: gl.createRenderbuffer(), lightFbo: /** @type {WebGLFramebuffer | null} */ (null),
      lumFbo: /** @type {WebGLFramebuffer | null} */ (null), statFbo: /** @type {WebGLFramebuffer | null} */ (null) };
    gl.bindRenderbuffer(gl.RENDERBUFFER, t.depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, lw, lh);
    t.lightFbo = fbo(t.light);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, t.depth);
    let ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    t.lumFbo = fbo(t.lum);
    ok &&= gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    t.statFbo = fbo(t.stat);
    ok &&= gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (!ok) { dropTargets(t); return null; }
    return t;
  }
  /** @param {any} t */
  function dropTargets(t) {
    for (const f of [t.lightFbo, t.lumFbo, t.statFbo]) if (f) gl.deleteFramebuffer(f);
    for (const x of [t.light, t.lum, t.stat]) gl.deleteTexture(x);
    gl.deleteRenderbuffer(t.depth);
  }

  // The light pipeline for the current canvas size: built on first use,
  // rebuilt on a resize. The half-float buffer is tried first; if this
  // device cannot render into it, the rgba8 fallback, once and for good.
  function lightPipeline() {
    const w = canvas.width, h = canvas.height;
    if (lt?.targets && lt.targets.w === w && lt.targets.h === h) return lt;
    if (!lt) {
      const vao = gl.createVertexArray();
      lt = {
        format: lightTargetFormat({
          colorBufferFloat: !!gl.getExtension('EXT_color_buffer_float'),
          colorBufferHalfFloat: !!gl.getExtension('EXT_color_buffer_half_float'),
          forceRgba8: lightFormat === 'rgba8'
        }),
        targets: null, vao,
        lum: link(SCREEN_VERTEX, LUM_FRAGMENT, null), encode: link(SCREEN_VERTEX, ENCODE_FRAGMENT, null),
        composite: link(SCREEN_VERTEX, COMPOSITE_FRAGMENT, null),
        pbo: gl.createBuffer(), pending: null
      };
    }
    if (lt.targets) dropTargets(lt.targets);
    lt.targets = makeTargets(w, h, lt.format);
    if (!lt.targets && lt.format !== 'rgba8') {
      lt.format = 'rgba8';
      lt.targets = makeTargets(w, h, 'rgba8');
    }
    if (!lt.targets) throw new Error('no light buffer could be made');
    // The read-back: one encoded pixel, or (rgba8) the whole statistic target, which the CPU sums: an
    // 8-bit mip chain would round faint light away level by level.
    if (lt.pending) { gl.deleteSync(lt.pending.fence); lt.pending = null; }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, lt.pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, lt.format === 'rgba8' ? lt.targets.sw * lt.targets.sh * 4 : 4, gl.STREAM_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    return lt;
  }

  /** @param {Program} p */
  function screenPass(p) {
    gl.useProgram(p.handle);
    gl.bindVertexArray(lt.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // Each frame: a read-back that finished since the last one gives a new
  // target; the exposure moves towards it (it jumps to the first).
  /** @param {number} now */
  function collectExposure(now) {
    const dtMs = exposureState.lastMs ? Math.min(MAX_EXPOSURE_DT_MS, now - exposureState.lastMs) : 0;
    exposureState.lastMs = now;
    const pending = lt?.pending;
    if (pending && gl.getSyncParameter(pending.fence, gl.SYNC_STATUS) === gl.SIGNALED) {
      const rgba8 = lt.format === 'rgba8';
      const bytes = new Uint8Array(rgba8 ? lt.targets.sw * lt.targets.sh * 4 : 4);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, lt.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, bytes);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteSync(pending.fence);
      lt.pending = null;
      // (rgba8: the web was drawn, so an empty read is light rounded away, not darkness: exposure.js.)
      const measured = rgba8 ? statisticOfDrawnBytes(bytes, storeScale('rgba8')) : decodeStatistic(bytes);
      const target = exposureTarget({ used: pending.used, alpha: pending.alpha, measured });
      if (target != null) {
        exposureState.statistic = /** @type {number} */ (measured) / (pending.used * pending.alpha);
        if (exposureState.measurements++ === 0) exposureState.exposure = target;
        exposureState.target = target;
      }
      // An empty buffer (nothing in view) needs no exposure: that is as settled as it gets.
      if (pending.frame >= exposureState.epoch && (target == null || exposureSettled(pending.used, target))) exposureState.confirmed = true;
    }
    exposureState.exposure = approachExposure(exposureState.exposure, exposureState.target, dtMs);
  }


  /**
   * The web's light: into the light buffer, measured, and composited over the screen.
   * @param {import('../types/map-engine.js').FrameState} fs
   * @param {import('../types/map-engine.js').LayerRegistry} layers
   * @param {import('../types/map-engine.js').FramePlan} plan
   * @param {(kind: import('../types/map-engine.js').Pass['kind']) => import('../types/map-engine.js').Pass} pass
   */
  function drawWebLight(fs, layers, plan, pass) {
    const { targets: t, format } = lightPipeline();
    const store = storeScale(format);
    const pxScale = fs.dpr * t.lw / canvas.width;
    // Light per point this frame: the measured exposure, in the buffer's stored units.
    const used = exposureState.exposure;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.lightFbo);
    gl.viewport(0, 0, t.lw, t.lh);
    gl.clearColor(0, 0, 0, 0);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    // The bodies again, depth only, so the globe hides the web behind it here too.
    gl.disable(gl.BLEND);
    gl.colorMask(false, false, false, false);
    layers.draw('opaque', fs, { ...pass('opaque'), pxScale, depthOnly: true });
    gl.colorMask(true, true, true, true);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    layers.draw('light', fs, { ...pass('light'), target: 'hdr', pxScale, exposure: used * store, lightStore: store });

    // The statistic, unless the last one is still on its way back.
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    if (!lt.pending && !exposureState.confirmed) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.lumFbo);
      gl.viewport(0, 0, t.sw, t.sh);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t.light);
      gl.useProgram(lt.lum.handle);
      gl.uniform1i(lt.lum.uniforms.uLight, 0);
      gl.uniform1f(lt.lum.uniforms.uStep, storeStep(store));
      screenPass(lt.lum);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, lt.pbo);
      if (format === 'rgba8') {
        gl.readPixels(0, 0, t.sw, t.sh, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      } else {
        gl.bindTexture(gl.TEXTURE_2D, t.lum);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.statFbo);
        gl.viewport(0, 0, 1, 1);
        gl.useProgram(lt.encode.handle);
        gl.uniform1i(lt.encode.uniforms.uLum, 0);
        gl.uniform1f(lt.encode.uniforms.uTopLevel, t.topLevel);
        gl.uniform1f(lt.encode.uniforms.uStore, 1 / store);
        screenPass(lt.encode);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      lt.pending = { fence: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), used, alpha: plan.hdrAlpha, frame: exposureState.frame };
      // A fence that is never flushed may never signal.
      gl.flush();
    }

    // Tone-mapped and added over the screen.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.light);
    gl.useProgram(lt.composite.handle);
    gl.uniform1i(lt.composite.uniforms.uLight, 0);
    gl.uniform1f(lt.composite.uniforms.uStore, 1 / store);
    screenPass(lt.composite);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.enable(gl.DEPTH_TEST);
  }

  /** @type {Renderer} */
  const renderer = {
    gl,

    /**
     * Compile and link. `feedback` names vertex outputs to capture with
     * transform feedback (the precision probe captures gl_Position itself).
     */
    program(vertexSource, fragmentSource, { feedback = null } = {}) {
      const p = link(vertexSource, fragmentSource, feedback);
      live.program.add(p.handle);
      return p;
    },


    /** A buffer filled with `data` (a typed array), or of `data` bytes to be filled later, counted in the ledger. */
    buffer(target, data, usage = gl.STATIC_DRAW) {
      const b = gl.createBuffer();
      gl.bindBuffer(target, b);
      if (typeof data === 'number') gl.bufferData(target, data, usage);
      else gl.bufferData(target, data, usage);
      live.buffer.set(b, typeof data === 'number' ? data : data.byteLength);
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
      viewport = { cssW, cssH, dpr, hdrScale };
      return viewport;
    },
    viewport: () => viewport,

    /**
     * Draw one frame of the registered layers: LayerRegistry.prepare's
     * result for this frame. `budget` comes from the governor (tiers.js).
     */
    frame(fs, layers, budget) {
      const plan = layers.prepare(fs, budget);
      collectExposure(performance.now());
      /** @param {import('../types/map-engine.js').Pass['kind']} kind @returns {import('../types/map-engine.js').Pass} */
      const pass = (kind) => ({ kind, target: 'screen', pxScale: fs.dpr, pointScale: plan.pointScale, kernelCapPx });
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

      // A new epoch whenever what the light buffer holds may have changed: the view, the points in it,
      // their fade, anything still animating, or a change a layer cannot see from here (touch()).
      const signature = [...fs.eye, ...fs.rot, fs.d, canvas.width, canvas.height, plan.hdrWant, plan.hdrAlpha].join(',');
      exposureState.frame++;
      if (signature !== exposureState.signature || plan.animating) {
        exposureState.signature = signature;
        exposureState.epoch = exposureState.frame;
        exposureState.confirmed = false;
      }
      exposureState.drawn = plan.hdrWant > 0;
      if (exposureState.drawn) drawWebLight(fs, layers, plan, pass);

      gl.depthMask(true);
      gl.bindVertexArray(null);
      // The loop keeps running while the exposure is still on its way, or a read-back is outstanding.
      const exposureMoving = exposureState.drawn && (!exposureState.confirmed || !exposureSettled(exposureState.exposure, exposureState.target));
      return { ...plan, animating: plan.animating || exposureMoving };
    },

    /** Something changed what the light buffer holds that the frame state does not show (a layer's switch): measure again. */
    touch() { exposureState.signature = ''; },

    light: () => ({
      format: lt ? lt.format : null, exposure: exposureState.exposure, target: exposureState.target,
      statistic: exposureState.statistic, measurements: exposureState.measurements, drawn: exposureState.drawn,
      size: lt?.targets ? [lt.targets.lw, lt.targets.lh] : null
    }),

    /** What is alive on the GPU: counts, and the bytes held in buffers. */
    live: () => ({
      buffers: live.buffer.size, vertexArrays: live.vertexArray.size, textures: live.texture.size, programs: live.program.size,
      bufferBytes: [...live.buffer.values()].reduce((a, b) => a + b, 0),
      targets: lt ? 1 : 0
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
      if (lt) {
        if (lt.targets) dropTargets(lt.targets);
        if (lt.pending) gl.deleteSync(lt.pending.fence);
        for (const p of [lt.lum, lt.encode, lt.composite]) gl.deleteProgram(p.handle);
        gl.deleteBuffer(lt.pbo);
        gl.deleteVertexArray(lt.vao);
        lt = null;
      }
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  };
  return renderer;
}
