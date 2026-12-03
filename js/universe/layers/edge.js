// Map of the universe: the edge. Two spheres centred on Earth, at their true
// distances for the adopted cosmology: the particle horizon ("Edge of the
// observable universe") and, just inside it, where the afterglow of the Big
// Bang is now. They are the map's boundary, not its subject
// (ENGINE-DESIGN.md 4.3; owner decision 3).
//
// This is the REFERENCE implementation of the Layer contract for a mesh: a
// lattice sphere (geometry.js) drawn through the exact path with
// bindLattice, faded with the shared rules, offering labels. The near-home stream finishes it (the
// "Before the first galaxies" band and the cards).

import { SHELL_VERTEX, SHELL_FRAGMENT } from '../shaders/shell.js';
import { latticeSphere, SPHERE_LATTICE_RADIUS } from '../geometry.js';
import { regionFade, smoothstep } from '../handover.js';
import { labelRecord } from '../labels.js';
import { EDGE_RADIUS_M, AFTERGLOW_RADIUS_M } from '../units.js';

/** @typedef {import('../../types/map-engine.js').Layer} Layer */
/** @typedef {import('../../types/map-engine.js').Renderer} Renderer */
/** @typedef {import('../../types/map-engine.js').Program} Program */
/** @typedef {import('../../types/map-engine.js').FrameState} FrameState */

const EARTH = [0, 0, 0];
const WARM = [1.0, 0.62, 0.45];
// A shell seen from outside is the whole observable universe as one glowing
// sphere; from inside it is a faint boundary that must not wash out the
// web. These are the light of its face in the two cases (the limb is
// brighter: see shaders/shell.js).
const LIGHT_OUTSIDE = 0.006, LIGHT_INSIDE = 0.0007;
// The blend between the two as the eye crosses the shell, in units of its
// radius. Wide on purpose: a switch at the crossing was the one pop the
// prototype's zoom sweep found.
const CROSS_FROM = 0.8, CROSS_TO = 1.6;
// From inside, the edge appears only at universe scales: it fades in as the
// eye's distance scale grows from 10^-2.2 to 10^-1 of its radius.
const APPEAR_FROM_DECADES = -2.2, APPEAR_TO_DECADES = -1;

/** @param {number} radiusM @param {number} decDeg */
const onSphere = (radiusM, decDeg) => {
  const dec = decDeg * Math.PI / 180;
  return [radiusM * Math.cos(dec), 0, radiusM * Math.sin(dec)];
};

/** @returns {Layer} */
export function createEdgeLayer() {
  const shells = [
    { radiusM: EDGE_RADIUS_M, light: 1, id: 'edge:horizon', name: 'Edge of the observable universe', labelDec: -55 },
    { radiusM: AFTERGLOW_RADIUS_M, light: 0.5, id: 'edge:afterglow', name: 'Afterglow of the Big Bang (CMB)', labelDec: 55 }
  ].map((s) => ({
    ...s,
    appear: regionFade({ anchorM: EARTH, fromLog: Math.log10(s.radiusM) + APPEAR_FROM_DECADES, toLog: Math.log10(s.radiusM) + APPEAR_TO_DECADES }),
    label: labelRecord({
      id: s.id, name: s.name, worldPos: onSphere(s.radiusM, s.labelDec), rank: 1, kind: 'edge', status: 'established',
      extentM: s.radiusM
    })
  }));
  // Set by init(), which the registry calls before anything else.
  /** @type {Renderer} */ let renderer;
  /** @type {WebGL2RenderingContext} */ let gl;
  /** @type {Program} */ let program;
  /** @type {WebGLVertexArrayObject} */ let vao;
  /** @type {WebGLBuffer} */ let positions;
  /** @type {WebGLBuffer} */ let indices;
  let indexCount = 0;
  /** @type {{fs: FrameState, shells: {s: typeof shells[number], light: number}[]} | null} */
  let prepared = null;
  let drawn = 0, bytes = 0;

  return {
    id: 'edge',

    init(r) {
      renderer = r;
      gl = r.gl;
      program = r.program(SHELL_VERTEX, SHELL_FRAGMENT);
      const mesh = latticeSphere();
      vao = r.vertexArray();
      gl.bindVertexArray(vao);
      positions = r.buffer(gl.ARRAY_BUFFER, mesh.points);
      gl.enableVertexAttribArray(program.attributes.aQ);
      gl.vertexAttribIPointer(program.attributes.aQ, 3, gl.INT, 0, 0);
      indices = r.buffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
      gl.bindVertexArray(null);
      indexCount = mesh.indices.length;
      bytes = mesh.points.byteLength + mesh.indices.byteLength;
    },

    prepare(fs) {
      const eyeM = Math.hypot(fs.eye[0], fs.eye[1], fs.eye[2]);
      prepared = {
        fs,
        shells: shells.map((s) => {
          const outside = smoothstep(CROSS_FROM, CROSS_TO, eyeM / s.radiusM);
          return { s, light: s.light * s.appear(fs) * (LIGHT_INSIDE + (LIGHT_OUTSIDE - LIGHT_INSIDE) * outside) };
        }).filter((x) => x.light > 0)
      };
      drawn = 0;
      return { want: 0, bytes };
    },

    light(fs) {
      if (prepared?.fs !== fs || !prepared.shells.length) return;
      gl.useProgram(program.handle);
      renderer.bindFrame(program, fs);
      gl.bindVertexArray(vao);
      gl.uniform3fv(program.uniforms.uColour, WARM);
      for (const { s, light } of prepared.shells) {
        renderer.bindLattice(program, fs, EARTH, s.radiusM / SPHERE_LATTICE_RADIUS);
        gl.uniform3f(program.uniforms.uEyeLocal, fs.eye[0] / s.radiusM, fs.eye[1] / s.radiusM, fs.eye[2] / s.radiusM);
        gl.uniform1f(program.uniforms.uLight, light);
        gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
        drawn++;
      }
    },

    labels: () => shells.map((s) => s.label),

    dispose() {
      for (const o of [positions, indices, vao, program]) renderer.free(o);
      prepared = null;
    },

    stats: () => ({ state: 'ready', resident: shells.length, drawn, bytes })
  };
}
