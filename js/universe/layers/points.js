// Map of the universe: the lattice point layer. It draws decoded point files
// (parseUPC's Int16Array of x, y, z, cls) and engine-computed positions
// (Int32Array, same layout) through the exact-lattice path, straight from
// the integers the file holds: 8 bytes a point on the GPU, never a float.
// A layer whose appearance declares extra byte attributes (stars, the Milky
// Way model) holds those in a second small buffer beside the lattice.
//
// This is the REFERENCE implementation of the Layer contract for points:
// enough to draw any point file correctly at any scale. The renderer stream
// grows it into the web layer proper (Morton chunks with culling, shuffled
// prefix level of detail, the adaptive kernel, the focal slab, environment
// weights and the hollow sprite for simulated points), keeping this file's
// interface.

import { pointsVertex, POINTS_FRAGMENT, WEB_APPEARANCE } from '../shaders/points.js';
import { arrivalFade, holeUniform } from '../handover.js';

/** @typedef {import('../../types/map-engine.js').Layer} Layer */
/** @typedef {import('../../types/map-engine.js').Renderer} Renderer */
/** @typedef {import('../../types/map-engine.js').Program} Program */
/** @typedef {import('../../types/map-engine.js').FrameState} FrameState */
/** @typedef {import('../upc.js').AttrScale} AttrScale */
/**
 * Points to draw (createPointLayer's addPoints).
 * @typedef {Object} PointSet
 * @property {Int16Array|Int32Array} points  x, y, z, cls per point, lattice integers
 * @property {{origin:'geocentre'|'heliocentre'|'SSB', centreM:number[], stepM:number}} lattice  from latticeOf(header)
 * @property {boolean} simulated  the file list's flag (FileJob.simulated), already verified against the points
 * @property {Record<string, Uint8Array> | null} [attrs]  parseUPC's attribute blocks; must hold every one the appearance declares
 * @property {Record<string, AttrScale> | null} [attrScales]  header.attr_scales
 */

/** Sprite diameter in CSS pixels (the design's base kernel). */
const POINT_PX = 1.6;
/** WebGL caps an attribute's stride at 255 bytes. */
const MAX_STRIDE_BYTES = 255;
/** Bytes per point in the attribute buffer: always 4 (MAX_POINT_ATTRIBUTES), aligned for every GPU. */
const ATTR_STRIDE_BYTES = 4;
/** A byte attribute with no scale in the header is read as its bin number. */
const BIN_SCALE = Object.freeze({ min: 0, max: 255, max_bin: 255 });

// The declared attribute blocks of one file, interleaved point by point,
// with the uniforms that turn a bin back into its physical value.
/**
 * @param {readonly string[]} names @param {Record<string, Uint8Array> | null} attrs
 * @param {Record<string, AttrScale> | null} scales @param {number} count
 */
function packAttributes(names, attrs, scales, count) {
  const n = names.length;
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
 * @param {number} [options.light]  light per point before fades (the renderer stream replaces this with measured exposure)
 * @param {import('../shaders/points.js').PointAppearance} [options.appearance]
 *        how its measured points look, and which byte attributes that needs (default: the galaxy web's)
 * @param {(fs:FrameState) => ({centreM: readonly number[], radiusM: number} | null)} [options.hole]
 *        rule H7: a sphere (world metres) another layer draws better, left empty; null: none
 * @param {(fs:FrameState) => Record<string, number>} [options.uniforms]
 *        values for the float uniforms the appearance declares, per frame (built from handover.js rules)
 * @returns {Layer & {addPoints:(set: PointSet) => void, setRealOnly:(on: boolean) => void, clear: () => void}}
 */
export function createPointLayer({ id, fade = () => 1, light = 1, appearance = WEB_APPEARANCE, hole = () => null, uniforms = () => ({}) }) {
  const attributeCount = appearance.attributes.length;
  // Set by init(), which the registry calls before anything else.
  /** @type {Renderer} */ let renderer;
  /** @type {WebGL2RenderingContext} */ let gl;
  /** @type {Program} */ let program;
  let maxPointPx = 64;
  /**
   * @typedef {{vao: WebGLVertexArrayObject, count: number, lattice: PointSet['lattice'], simulated: boolean,
   *   arrivedMs: number, buffer: WebGLBuffer, type: number, bytesPerPoint: number,
   *   attributes: (ReturnType<typeof packAttributes> & {buffer: WebGLBuffer}) | null, bytes: number}} HeldSet
   */
  /** @type {HeldSet[]} */
  const sets = [];            // one per file or buffer added
  let realOnly = false;
  /** @type {{fs: FrameState, alpha: number, now: number, visible: HeldSet[]} | null} */
  let prepared = null;        // { fs, alpha, now, visible: sets to draw }
  let drawn = 0;

  return {
    id,

    init(r) {
      renderer = r;
      gl = r.gl;
      program = r.program(pointsVertex(appearance), POINTS_FRAGMENT);
      maxPointPx = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)?.[1] || maxPointPx;
    },

    /** Add points to draw (a PointSet). They fade in over ARRIVAL_FADE_MS. */
    addPoints({ points, lattice, simulated, attrs = null, attrScales = null }) {
      if (!(points instanceof Int16Array || points instanceof Int32Array)) throw new TypeError('points must be an Int16Array or Int32Array lattice');
      const count = points.length / 4;
      const packed = attributeCount ? packAttributes(appearance.attributes, attrs, attrScales, count) : null;
      const vao = renderer.vertexArray();
      gl.bindVertexArray(vao);
      gl.enableVertexAttribArray(program.attributes.aPoint);
      if (packed) gl.enableVertexAttribArray(program.attributes.aAttr);
      gl.bindVertexArray(null);
      sets.push({
        vao, count, lattice, simulated, arrivedMs: performance.now(),
        buffer: renderer.buffer(gl.ARRAY_BUFFER, points),
        type: points instanceof Int16Array ? gl.SHORT : gl.INT,
        bytesPerPoint: points.BYTES_PER_ELEMENT * 4,
        attributes: packed && { ...packed, buffer: renderer.buffer(gl.ARRAY_BUFFER, packed.bytes) },
        bytes: points.byteLength + (packed ? packed.bytes.byteLength : 0)
      });
    },

    /** "Real data only": while on, simulated points are not drawn at all. */
    setRealOnly(on) { realOnly = !!on; },

    /** Give back every set held (for points the engine recomputes, such as small bodies at a new clock time). */
    clear() {
      for (const st of sets) for (const o of [st.buffer, st.vao, st.attributes?.buffer]) renderer.free(o);
      sets.length = 0;
      prepared = null;
    },

    prepare(fs) {
      const alpha = fade(fs);
      const now = performance.now();
      const visible = alpha > 0 ? sets.filter((s) => !(s.simulated && realOnly)) : [];
      prepared = { fs, alpha, now, visible };
      drawn = 0;
      return {
        want: visible.reduce((n, s) => n + s.count, 0),
        bytes: sets.reduce((n, s) => n + s.bytes, 0),
        animating: visible.some((s) => arrivalFade(now - s.arrivedMs) < 1)
      };
    },

    light(fs, pass) {
      if (prepared?.fs !== fs || !prepared.visible.length) return;
      const { uniforms: u, attributes } = program;
      gl.useProgram(program.handle);
      renderer.bindFrame(program, fs);
      gl.uniform1f(u.uPointPx, POINT_PX * pass.pxScale);
      gl.uniform1f(u.uHalfViewPx ?? null, fs.cssH / 2 * pass.pxScale);
      gl.uniform1f(u.uMaxPointPx ?? null, maxPointPx);
      gl.uniform4fv(u.uHole, holeUniform(fs, hole(fs)));
      for (const [name, value] of Object.entries(uniforms(fs))) gl.uniform1f(u[name] ?? null, value);
      for (const s of prepared.visible) {
        // Over budget: draw every k-th point. Files are in Morton order, so
        // a strided read is spatially even, and each point drawn carries k
        // points' light so the total does not change.
        const k = Math.min(Math.floor(MAX_STRIDE_BYTES / s.bytesPerPoint), Math.ceil(1 / pass.pointScale));
        const n = Math.floor(s.count / k);
        const origin = fs.origins[s.lattice.origin];
        renderer.bindLattice(program, fs, s.lattice.centreM.map((c, i) => origin[i] + c), s.lattice.stepM);
        gl.uniform1f(u.uLight, light * prepared.alpha * arrivalFade(prepared.now - s.arrivedMs) * k);
        gl.bindVertexArray(s.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, s.buffer);
        gl.vertexAttribIPointer(attributes.aPoint, 4, s.type, k * s.bytesPerPoint, 0);
        if (s.attributes) {
          gl.uniform4fv(u.uAttrMin, s.attributes.min);
          gl.uniform4fv(u.uAttrScale, s.attributes.scale);
          gl.uniform4fv(u.uAttrMissing, s.attributes.missing);
          gl.bindBuffer(gl.ARRAY_BUFFER, s.attributes.buffer);
          gl.vertexAttribPointer(attributes.aAttr, attributeCount, gl.UNSIGNED_BYTE, true, k * ATTR_STRIDE_BYTES, 0);
        }
        gl.drawArrays(gl.POINTS, 0, n);
        drawn += n;
      }
    },

    dispose() {
      for (const s of sets) for (const o of [s.buffer, s.vao, s.attributes?.buffer]) renderer.free(o);
      sets.length = 0;
      renderer.free(program);
      prepared = null;
    },

    stats: () => ({
      state: sets.length ? /** @type {const} */ ('ready') : /** @type {const} */ ('empty'),
      resident: sets.reduce((n, s) => n + s.count, 0),
      drawn,
      bytes: sets.reduce((n, s) => n + s.bytes, 0)
    })
  };
}
