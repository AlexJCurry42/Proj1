// Map of the universe: the precision probe. A measuring instrument, loaded
// by the browser test suite and by anyone checking a device; the app itself
// never imports it.
//
// It answers one question: where does the GPU put a point, against where
// float64 says it belongs? The vertex shader under test is the layer's REAL
// one, run through the renderer's real uniform path; transform feedback
// captures its gl_Position, so nothing is rasterised and the answer is not
// limited to a pixel. Any layer added later is probed the same way, with
// its own vertex source (ENGINE-DESIGN.md 11.1: maximum error under
// 0.01 px for every layer type at every decade).

import { frameState, project } from './camera.js';
import { FRAGMENT_HEAD } from './shaders/chunks.js';
import { POINTS_VERTEX } from './shaders/points.js';
import { SHELL_VERTEX } from './shaders/shell.js';

const NO_FRAGMENT = `${FRAGMENT_HEAD}out vec4 o;\nvoid main() { o = vec4(0.0); }\n`;
const INT16_MAX = 32767, INT32_MAX = 2147483647;

/**
 * Lattice nodes spread through the view, for a probe: the node nearest the
 * focus first, then nodes at depths from 0.05 d to 1,000 d across the
 * frustum. Deterministic. Nodes outside the lattice's integer range are
 * left out.
 * @returns {Int16Array|Int32Array} x, y, z, 0 per point
 */
export function sampleLattice(fs, { centreM, stepM, bits, count = 200 }) {
  const max = bits === 16 ? INT16_MAX : INT32_MAX;
  let seed = 12345;
  const random = () => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; };
  const nodes = [];
  const push = (world) => {
    const q = world.map((x, k) => Math.round((x - centreM[k]) / stepM));
    if (q.every((v) => Math.abs(v) <= max)) nodes.push(...q, 0);
  };
  push(fs.focus);
  for (let i = 1; i < count; i++) {
    const w = 10 ** (-1.3 + 4.3 * random()) * fs.d;
    const nx = (random() * 1.8 - 0.9) / fs.fx, ny = (random() * 1.8 - 0.9) / fs.fy;
    push([0, 1, 2].map((k) => fs.eye[k] + (fs.forward[k] + fs.right[k] * nx + fs.up[k] * ny) * w));
  }
  return bits === 16 ? Int16Array.from(nodes) : Int32Array.from(nodes);
}

/** @param {ReturnType<import('./gl.js').createRenderer>} renderer */
export function createProbe(renderer) {
  const gl = renderer.gl;
  const programs = new Map();   // vertex source -> program capturing gl_Position
  const programFor = (vertexSource) => {
    if (!programs.has(vertexSource)) programs.set(vertexSource, renderer.program(vertexSource, NO_FRAGMENT, { feedback: ['gl_Position'] }));
    return programs.get(vertexSource);
  };

  // Run `count` vertices through `program` and return their clip coordinates.
  function capture(program, attribute, data, components, count) {
    const out = renderer.buffer(gl.ARRAY_BUFFER, new Float32Array(count * 4), gl.STREAM_READ);
    const vao = renderer.vertexArray();
    const input = renderer.buffer(gl.ARRAY_BUFFER, data);
    const feedback = gl.createTransformFeedback();
    gl.bindVertexArray(vao);
    gl.enableVertexAttribArray(program.attributes[attribute]);
    if (data instanceof Float32Array) gl.vertexAttribPointer(program.attributes[attribute], components, gl.FLOAT, false, 0, 0);
    else gl.vertexAttribIPointer(program.attributes[attribute], components, data instanceof Int16Array ? gl.SHORT : gl.INT, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, feedback);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, out);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, count);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.bindVertexArray(null);
    const clip = new Float32Array(count * 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, out);
    gl.getBufferSubData(gl.ARRAY_BUFFER, 0, clip);
    gl.deleteTransformFeedback(feedback);
    for (const o of [out, input, vao]) renderer.free(o);
    return clip;
  }

  // Compare captured clip coordinates with the float64 projection of the
  // same points. Only points on or near the screen count: an error far off
  // screen is never seen.
  function compare(fs, clip, worldOf, count) {
    let inView = 0, maxErrorPx = 0;
    const first = { gpu: null, exact: null };
    for (let i = 0; i < count; i++) {
      const exact = project(fs, worldOf(i));
      if (!exact || exact.x < -fs.cssW || exact.x > 2 * fs.cssW || exact.y < -fs.cssH || exact.y > 2 * fs.cssH) continue;
      const w = clip[4 * i + 3];
      const gpu = { x: (clip[4 * i] / w * 0.5 + 0.5) * fs.cssW, y: (0.5 - clip[4 * i + 1] / w * 0.5) * fs.cssH };
      if (i === 0) { first.gpu = gpu; first.exact = exact; }
      inView++;
      // A point the GPU lost entirely (NaN, behind the eye) is an unbounded error, not a skipped one.
      const error = Math.hypot(gpu.x - exact.x, gpu.y - exact.y);
      maxErrorPx = Math.max(maxErrorPx, Number.isFinite(error) && w > 0 ? error : Infinity);
    }
    return { inView, maxErrorPx, first };
  }

  return {
    /**
     * Probe an integer lattice drawn by a vertex shader built on LATTICE_CHUNK.
     * @param {object} c
     * @param {{focus:number[], logD:number, yaw:number, pitch:number}} c.view
     * @param {{cssW:number, cssH:number}} c.viewport
     * @param {Int16Array|Int32Array} c.points  x, y, z, cls per point
     * @param {number[]} c.centreM  lattice centre, world metres
     * @param {number} c.stepM
     * @param {string} [c.vertexSource]  the layer's vertex shader (default: the point layer's)
     * @param {string} [c.attribute]
     * @returns {{inView:number, maxErrorPx:number, first:{gpu:Object, exact:Object}}}
     */
    lattice({ view, viewport, points, centreM, stepM, vertexSource = POINTS_VERTEX, attribute = 'aPoint' }) {
      const fs = frameState(view, viewport);
      const program = programFor(vertexSource);
      const count = points.length / 4;
      gl.useProgram(program.handle);
      renderer.bindFrame(program, fs);
      renderer.bindLattice(program, fs, centreM, stepM);
      const clip = capture(program, attribute, points, 4, count);
      return compare(fs, clip, (i) => [0, 1, 2].map((k) => centreM[k] + points[4 * i + k] * stepM), count);
    },

    /**
     * Probe a body-local shape drawn by a vertex shader built on LOCAL_CHUNK.
     * @param {object} c
     * @param {Float32Array} c.positions  x, y, z per vertex, in the shape's own units
     * @param {number[]} c.originM  the shape's origin, world metres
     * @param {number} c.unitM      metres per local unit
     */
    local({ view, viewport, positions, originM, unitM, vertexSource = SHELL_VERTEX, attribute = 'aPos' }) {
      const fs = frameState(view, viewport);
      const program = programFor(vertexSource);
      const count = positions.length / 3;
      gl.useProgram(program.handle);
      renderer.bindFrame(program, fs);
      renderer.bindLocal(program, fs, originM, unitM);
      const clip = capture(program, attribute, positions, 3, count);
      return compare(fs, clip, (i) => [0, 1, 2].map((k) => originM[k] + positions[3 * i + k] * unitM), count);
    },

    /**
     * Jitter: orbit in `steps` tiny steps and return the worst difference
     * between how far the GPU moved the lattice node at the focus and how
     * far it really moved, in CSS pixels. This is what a shimmering point
     * looks like, and it can be large even where the static error is small.
     */
    wobble({ view, viewport, centreM, stepM, bits, steps = 40, yawStep = 2e-5 }) {
      const node = sampleLattice(frameState(view, viewport), { centreM, stepM, bits, count: 1 });
      let worst = 0, previous = null;
      for (let s = 0; s < steps; s++) {
        const { first } = this.lattice({ view: { ...view, yaw: view.yaw + s * yawStep }, viewport, points: node, centreM, stepM });
        if (previous && first.gpu) {
          worst = Math.max(worst,
            Math.abs((first.gpu.x - previous.gpu.x) - (first.exact.x - previous.exact.x)),
            Math.abs((first.gpu.y - previous.gpu.y) - (first.exact.y - previous.exact.y)));
        }
        if (first.gpu) previous = first;
      }
      return worst;
    },

    dispose() {
      for (const p of programs.values()) renderer.free(p);
      programs.clear();
    }
  };
}
