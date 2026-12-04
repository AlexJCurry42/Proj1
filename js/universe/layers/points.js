// Map of the universe: the lattice point layer. It draws decoded point files
// (parseUPC's Int16Array of x, y, z, cls) and engine-computed positions
// (Int32Array, same layout) through the exact-lattice path, straight from
// the integers the file holds: 8 bytes a point on the GPU, never a float.
// A layer whose appearance declares extra byte attributes (stars, the Milky
// Way model) holds those in a second small buffer beside the lattice.
//
// Every set of points is held as CHUNKS (chunks.js): runs of the file's
// Morton order, each shuffled so that any prefix is a uniform subsample,
// with a bounding sphere and a mean spacing. Each frame a chunk outside the
// view is skipped, one in view draws its first n points, n growing with its
// projected area, and the frame's point budget scales every n alike; each
// point drawn carries N/n points' light, so the brightness never changes
// with the detail (ENGINE-DESIGN.md 2.5). Uploads are spread over frames,
// at most UPLOAD_BYTES_PER_FRAME, and each chunk fades in as it lands.
//
// `web: true` is the web drawn as light (exposure.js): the layer's light
// goes into the light buffer (lightTarget 'hdr') at the measured exposure,
// each sprite widened to the projected spacing of the points drawn from its
// chunk, weighted by the focal slab and the environment.

import { pointsVertex, POINTS_FRAGMENT, WEB_POINTS_FRAGMENT, WEB_APPEARANCE, RING_FROM_PX } from '../shaders/points.js';
import { arrivalFade, holeUniform } from '../handover.js';
import { cutChunks, chunkWant, chunkInView, POINTS_PER_PX2 } from '../chunks.js';
import { POINT_PX, SLABS, ENV_WEIGHTS, POINT_LIGHT_CAP, storeStep } from '../exposure.js';

/** @typedef {import('../../types/map-engine.js').Layer} Layer */
/** @typedef {import('../../types/map-engine.js').Renderer} Renderer */
/** @typedef {import('../../types/map-engine.js').Program} Program */
/** @typedef {import('../../types/map-engine.js').FrameState} FrameState */
/** @typedef {import('../upc.js').AttrScale} AttrScale */
/** @typedef {import('../chunks.js').Chunk} Chunk */
/**
 * Points to draw (createPointLayer's addPoints).
 * @typedef {Object} PointSet
 * @property {Int16Array|Int32Array} points  x, y, z, cls per point, lattice integers
 * @property {{origin:'geocentre'|'heliocentre'|'SSB', centreM:number[], stepM:number}} lattice  from latticeOf(header)
 * @property {boolean} simulated  the file list's flag (FileJob.simulated), already verified against the points
 * @property {Record<string, Uint8Array> | null} [attrs]  parseUPC's attribute blocks; must hold every one the appearance declares
 * @property {Record<string, AttrScale> | null} [attrScales]  header.attr_scales
 * @property {Chunk[] | null} [chunks]  the decode worker's chunk table (points already shuffled to it); null: cut here
 */

/** Bytes per point in the attribute buffer: always 4 (MAX_POINT_ATTRIBUTES), aligned for every GPU. */
const ATTR_STRIDE_BYTES = 4;
/** A byte attribute with no scale in the header is read as its bin number. */
const BIN_SCALE = Object.freeze({ min: 0, max: 255, max_bin: 255 });
/** Most bytes sent to the GPU in one frame, over every point layer (ENGINE-DESIGN 8.1): no frame hitches on an upload. */
export const UPLOAD_BYTES_PER_FRAME = 4 * 1024 * 1024;

// One upload allowance per frame, shared by every point layer of every
// renderer (a frame state is made once per frame and handed to them all).
/** @type {FrameState | null} */
let uploadFrame = null;
let uploadLeft = 0;
/** @param {FrameState} fs */
function uploadAllowance(fs) {
  if (uploadFrame !== fs) { uploadFrame = fs; uploadLeft = UPLOAD_BYTES_PER_FRAME; }
  return uploadLeft;
}

// The declared attribute blocks of one file, interleaved point by point,
// with the uniforms that turn a bin back into its physical value.
/**
 * @param {readonly string[]} names @param {Record<string, Uint8Array> | null} attrs
 * @param {Record<string, AttrScale> | null} scales @param {number} count
 */
function packAttributes(names, attrs, scales, count) {
  // Four bytes a point whatever the count: Metal (WebKit, iPhone) wants 4-byte-aligned vertex strides,
  // and a 2- or 3-byte stride falls to ANGLE's software conversion, a known source of engine-specific bugs.
  const bytes = new Uint8Array(count * ATTR_STRIDE_BYTES);
  const min = [0, 0, 0, 0], scale = [0, 0, 0, 0], missing = [-1, -1, -1, -1];
  names.forEach((name, k) => {
    const block = attrs?.[name];
    if (!(block instanceof Uint8Array) || block.length !== count) throw new Error(`the file has no "${name}" attribute for its ${count} points`);
    for (let i = 0; i < count; i++) bytes[i * ATTR_STRIDE_BYTES + k] = block[i];
    /** @type {AttrScale} */
    const s = scales?.[name] || BIN_SCALE;
    min[k] = s.min;
    scale[k] = (s.max - s.min) / s.max_bin;
    missing[k] = s.missing ?? -1;
  });
  return { bytes, min, scale, missing };
}

/**
 * @param {object} options
 * @param {string} options.id     the data layer id whose files this layer draws
 * @param {(fs:FrameState) => number} [options.fade]
 *        the layer's visibility, built from handover.js (for a region layer: regionFade)
 * @param {number | ((fs: FrameState) => number)} [options.light]
 *        light per point before fades (a web layer: times the measured exposure); a function: per frame
 * @param {import('../shaders/points.js').PointAppearance} [options.appearance]
 *        how its measured points look, and which byte attributes that needs (default: the galaxy web's)
 * @param {(fs:FrameState) => ({centreM: readonly number[], radiusM: number} | null)} [options.hole]
 *        rule H7: a sphere (world metres) another layer draws better, left empty; null: none
 * @param {(fs:FrameState) => Record<string, number>} [options.uniforms]
 *        values for the float uniforms the appearance declares, per frame (built from handover.js rules)
 * @param {boolean} [options.web]  the web drawn as light: light buffer, measured exposure, kernel, slab (exposure.js)
 * @returns {Layer & {addPoints:(set: PointSet) => void, setRealOnly:(on: boolean) => void, setSlab:(name: 'soft'|'slice') => void,
 *   clear: () => void, demand: () => {visibleChunks: number, visibleResident: number, saturated: number, pendingBytes: number}}}
 */
export function createPointLayer({ id, fade = () => 1, light = 1, appearance = WEB_APPEARANCE, hole = () => null, uniforms = () => ({}), web = false }) {
  const attributeCount = appearance.attributes.length;
  // Set by init(), which the registry calls before anything else.
  /** @type {Renderer} */ let renderer;
  /** @type {WebGL2RenderingContext} */ let gl;
  /** @type {Program} */ let program;
  let maxPointPx = 64;
  /**
   * A set of points held: its buffers (allocated whole, filled chunk by
   * chunk), its chunk table, and how far the upload has got.
   * @typedef {{vao: WebGLVertexArrayObject, count: number, lattice: PointSet['lattice'], simulated: boolean,
   *   buffer: WebGLBuffer, type: number, bytesPerPoint: number, chunks: Chunk[], arrivedMs: number[], uploaded: number,
   *   source: {points: Int16Array|Int32Array, attrBytes: Uint8Array | null} | null,
   *   attributes: {min: number[], scale: number[], missing: number[], buffer: WebGLBuffer} | null, bytes: number}} HeldSet
   */
  /** @type {HeldSet[]} */
  const sets = [];            // one per file or buffer added
  let realOnly = false;
  /** @type {{halfThickness: number, floor: number}} */
  let slab = SLABS.soft;
  /** @typedef {{set: HeldSet, chunk: Chunk, index: number, n: number}} DrawItem */
  /** @type {{fs: FrameState, alpha: number, now: number, items: DrawItem[]} | null} */
  let prepared = null;
  let drawn = 0;
  let demand = { visibleChunks: 0, visibleResident: 0, saturated: 0, pendingBytes: 0 };

  // Send the next chunks of every set still uploading, within this frame's allowance.
  /** @param {FrameState} fs @param {number} now */
  function upload(fs, now) {
    for (const s of sets) {
      while (s.source && s.uploaded < s.chunks.length) {
        const c = s.chunks[s.uploaded];
        const bytes = c.count * (s.bytesPerPoint + (s.attributes ? ATTR_STRIDE_BYTES : 0));
        // At least one chunk a frame, whatever its size, so a large one cannot stall.
        if (bytes > uploadAllowance(fs) && uploadLeft < UPLOAD_BYTES_PER_FRAME) return;
        uploadLeft -= bytes;
        gl.bindBuffer(gl.ARRAY_BUFFER, s.buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, c.start * s.bytesPerPoint, s.source.points, c.start * 4, c.count * 4);
        if (s.attributes && s.source.attrBytes) {
          gl.bindBuffer(gl.ARRAY_BUFFER, s.attributes.buffer);
          gl.bufferSubData(gl.ARRAY_BUFFER, c.start * ATTR_STRIDE_BYTES, s.source.attrBytes, c.start * ATTR_STRIDE_BYTES, c.count * ATTR_STRIDE_BYTES);
        }
        s.arrivedMs[s.uploaded++] = now;
        if (s.uploaded === s.chunks.length) s.source = null;   // the CPU copy is no longer needed
      }
    }
  }

  return {
    id,
    lightTarget: web ? 'hdr' : 'screen',

    init(r) {
      renderer = r;
      gl = r.gl;
      program = r.program(pointsVertex(appearance, { web }), web ? WEB_POINTS_FRAGMENT : POINTS_FRAGMENT);
      maxPointPx = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)?.[1] || maxPointPx;
    },

    /** Add points to draw (a PointSet). They are uploaded over the next frames and fade in chunk by chunk. */
    addPoints({ points, lattice, simulated, attrs = null, attrScales = null, chunks = null }) {
      if (!(points instanceof Int16Array || points instanceof Int32Array)) throw new TypeError('points must be an Int16Array or Int32Array lattice');
      const count = points.length / 4;
      // Checked before anything is shuffled or allocated: a file without the declared attributes is refused whole.
      for (const name of appearance.attributes) {
        if (!(attrs?.[name] instanceof Uint8Array) || attrs[name].length !== count) throw new Error(`the file has no "${name}" attribute for its ${count} points`);
      }
      const table = chunks || cutChunks(points, attrs);
      const packed = attributeCount ? packAttributes(appearance.attributes, attrs, attrScales, count) : null;
      const bytesPerPoint = points.BYTES_PER_ELEMENT * 4;
      const vao = renderer.vertexArray();
      gl.bindVertexArray(vao);
      gl.enableVertexAttribArray(program.attributes.aPoint);
      if (packed) gl.enableVertexAttribArray(program.attributes.aAttr);
      gl.bindVertexArray(null);
      const buffer = renderer.buffer(gl.ARRAY_BUFFER, count * bytesPerPoint);
      /** @type {HeldSet['attributes']} */
      const attributes = packed && { min: packed.min, scale: packed.scale, missing: packed.missing,
        buffer: renderer.buffer(gl.ARRAY_BUFFER, count * ATTR_STRIDE_BYTES) };
      sets.push({
        vao, count, lattice, simulated, buffer, attributes, chunks: table, arrivedMs: new Array(table.length).fill(0), uploaded: 0,
        source: table.length ? { points, attrBytes: packed ? packed.bytes : null } : null,
        type: points instanceof Int16Array ? gl.SHORT : gl.INT, bytesPerPoint,
        bytes: count * bytesPerPoint + (packed ? count * ATTR_STRIDE_BYTES : 0)
      });
    },

    /** "Real data only": while on, simulated points are not drawn at all. */
    setRealOnly(on) { realOnly = !!on; },

    /** The focal slab of a web layer: 'soft' (default) or 'slice' (thin, for reading walls and filaments). */
    setSlab(name) {
      if (!SLABS[name]) throw new Error(`unknown slab "${name}"`);
      slab = SLABS[name];
    },

    /** Give back every set held (for points the engine recomputes, such as small bodies at a new clock time). */
    clear() {
      for (const st of sets) for (const o of [st.buffer, st.vao, st.attributes?.buffer]) renderer.free(o);
      sets.length = 0;
      prepared = null;
    },

    prepare(fs) {
      const alpha = fade(fs);
      const now = performance.now();
      upload(fs, now);
      drawn = 0;
      /** @type {DrawItem[]} */
      const items = [];
      let want = 0, visibleResident = 0, saturated = 0, fading = false;
      const screenPx2 = fs.cssW * fs.cssH;
      if (alpha > 0) {
        for (const s of sets) {
          if (s.simulated && realOnly) continue;
          const origin = fs.origins[s.lattice.origin], step = s.lattice.stepM;
          for (let i = 0; i < s.uploaded; i++) {
            const c = s.chunks[i];
            const v = [0, 1, 2].map((k) => (origin[k] + s.lattice.centreM[k] + c.centre[k] * step - fs.eye[k]) / fs.d);
            const seen = chunkInView(fs, v, c.radius * step / fs.d);
            if (!seen.visible) continue;
            const n = chunkWant(seen.areaPx2, c.count);
            items.push({ set: s, chunk: c, index: i, n });
            want += n;
            // The share of the chunk in view: its sphere's projected area against the screen's.
            visibleResident += c.count * Math.min(1, screenPx2 / seen.areaPx2);
            if (POINTS_PER_PX2 * seen.areaPx2 > c.count) saturated++;
            fading ||= arrivalFade(now - s.arrivedMs[i]) < 1;
          }
        }
      }
      demand = { visibleChunks: items.length, visibleResident: Math.round(visibleResident), saturated, pendingBytes: sets.reduce((b, s) => b + (s.source ? s.bytes : 0), 0) };
      prepared = { fs, alpha, now, items };
      return {
        want,
        bytes: sets.reduce((n, s) => n + s.bytes, 0),
        animating: fading || sets.some((s) => !!s.source),
        alpha
      };
    },

    light(fs, pass) {
      if (prepared?.fs !== fs || !prepared.items.length) return;
      const { uniforms: u, attributes } = program;
      gl.useProgram(program.handle);
      renderer.bindFrame(program, fs);
      gl.uniform1f(u.uPointPx, POINT_PX * pass.pxScale);
      gl.uniform1f(u.uHalfViewPx ?? null, fs.cssH / 2 * pass.pxScale);
      gl.uniform1f(u.uMaxPointPx ?? null, maxPointPx);
      gl.uniform4fv(u.uHole, holeUniform(fs, hole(fs)));
      if (web) {
        gl.uniform1f(u.uKernelCapPx, (pass.kernelCapPx ?? 8) * pass.pxScale);
        gl.uniform2f(u.uSlab, slab.halfThickness, slab.floor);
        gl.uniform4fv(u.uEnvWeight, ENV_WEIGHTS);
        gl.uniform1f(u.uRingFromPx, RING_FROM_PX * pass.pxScale);
      }
      for (const [name, value] of Object.entries(uniforms(fs))) gl.uniform1f(u[name] ?? null, value);
      // A web layer's light per point is the measured exposure (the renderer's); its fades come after the cap.
      const perPoint = typeof light === 'function' ? light(fs) : light;
      const base = web ? perPoint * (pass.exposure ?? 0) : perPoint * prepared.alpha;
      if (web) gl.uniform1f(u.uCap, POINT_LIGHT_CAP * (pass.lightStore ?? 1));
      // An 8-bit light buffer: each write dithered to its step, so faint sprite edges keep their light (exposure.js ditherToStep).
      if (web) gl.uniform1f(u.uStep ?? null, storeStep(pass.lightStore ?? 1));
      /** @type {HeldSet | null} */
      let bound = null;
      for (const { set: s, chunk: c, index, n } of prepared.items) {
        if (bound !== s) {
          bound = s;
          const origin = fs.origins[s.lattice.origin];
          renderer.bindLattice(program, fs, s.lattice.centreM.map((x, i) => origin[i] + x), s.lattice.stepM);
          gl.bindVertexArray(s.vao);
          gl.bindBuffer(gl.ARRAY_BUFFER, s.buffer);
          gl.vertexAttribIPointer(attributes.aPoint, 4, s.type, s.bytesPerPoint, 0);
          if (s.attributes) {
            gl.uniform4fv(u.uAttrMin, s.attributes.min);
            gl.uniform4fv(u.uAttrScale, s.attributes.scale);
            gl.uniform4fv(u.uAttrMissing, s.attributes.missing);
            gl.bindBuffer(gl.ARRAY_BUFFER, s.attributes.buffer);
            gl.vertexAttribPointer(attributes.aAttr, attributeCount, gl.UNSIGNED_BYTE, true, ATTR_STRIDE_BYTES, 0);
          }
        }
        // The frame's budget thins every chunk alike; the points drawn carry the others' light.
        const m = Math.max(1, Math.min(c.count, Math.floor(n * pass.pointScale)));
        const arrival = arrivalFade(prepared.now - s.arrivedMs[index]);
        if (web) {
          gl.uniform1f(u.uLight, base * c.count / m);
          gl.uniform1f(u.uFade, prepared.alpha * arrival);
        } else {
          gl.uniform1f(u.uLight, base * arrival * c.count / m);
        }
        // The kernel follows the spacing of the points DRAWN: a thinned chunk's points are farther apart.
        if (web) gl.uniform1f(u.uSpacing, c.spacing * s.lattice.stepM * Math.cbrt(c.count / m) / fs.d);
        gl.drawArrays(gl.POINTS, c.start, m);
        drawn += m;
      }
    },

    /** What more data would give this layer: its chunks in view, about how many of their points fall in the view, how many of those chunks would draw more if they had it, bytes still to upload. */
    demand: () => demand,

    dispose() {
      for (const s of sets) for (const o of [s.buffer, s.vao, s.attributes?.buffer]) renderer.free(o);
      sets.length = 0;
      renderer.free(program);
      prepared = null;
    },

    stats: () => ({
      state: sets.length ? /** @type {const} */ ('ready') : /** @type {const} */ ('empty'),
      resident: sets.reduce((n, s) => n + (s.uploaded === s.chunks.length ? s.count : s.chunks.slice(0, s.uploaded).reduce((a, c) => a + c.count, 0)), 0),
      drawn,
      bytes: sets.reduce((n, s) => n + s.bytes, 0),
      chunks: sets.reduce((n, s) => n + s.chunks.length, 0)
    })
  };
}
