// Map of the universe: the Milky Way's glow (galaxymodel.js GLOW, ILLUSTRATIVE).
// One square in the Galactic plane about the centre, drawn through the
// body-local path (bindLocal) in the screen's light pass, added: a continuous
// disc under the simulated stars, which stay on top as sparkle. It is drawn
// only while the simulated stars are loaded (the legend's simulated line is up
// then), fades with them (milkyWayFade), and "Real data only" removes it.
// Where Gaia's stars are measured it gives way to them: the measured stars'
// cover of the plane (galaxymodel.js addToCover, coverBytes) is a small
// texture made once as their files arrive. Seen from galaxy scale the measured
// stars are dimmed (galaxymodel.js measuredStarDim) and the glow gives way to
// them by the same factor; `measuredDim` hands that factor to their layer.
//
// Cost: two triangles; one fragment a pixel of the disc's footprint (four
// arms, two 4-octave noises and three single ones, one texture read); no
// download (the cover is made from stars already loaded).

import { GLOW_VERTEX, GLOW_FRAGMENT } from '../shaders/galaxymodel.js';
import { GLOW, COVER, GALACTOCENTRIC, glowWeight, glowExposure, coverTakeover, measuredStarDim, addToCover, coverBytes, icrsToGalactocentric } from '../galaxymodel.js';
import { PC_M } from '../units.js';

/** @typedef {import('../../types/map-engine.js').Layer} Layer */
/** @typedef {import('../../types/map-engine.js').Renderer} Renderer */
/** @typedef {import('../../types/map-engine.js').Program} Program */
/** @typedef {import('../../types/map-engine.js').FrameState} FrameState */

const SUN_G = icrsToGalactocentric([0, 0, 0]);

/**
 * @param {{id?: string}} [options]
 * @returns {Layer & {setSimLoaded: (on: boolean) => void, setRealOnly: (on: boolean) => void, measuredDim: (fs: FrameState) => number,
 *   addMeasured: (points: ArrayLike<number>, lattice: {centre: readonly number[], step: number}, absBins: ArrayLike<number> | null,
 *     absScale: {min: number, max: number, max_bin: number, missing?: number} | null) => void}}
 */
export function createGalaxyGlowLayer({ id = 'milkyway_glow' } = {}) {
  /** @type {Renderer} */ let renderer;
  /** @type {WebGL2RenderingContext} */ let gl;
  /** @type {Program} */ let program;
  /** @type {WebGLVertexArrayObject} */ let vao;
  /** @type {WebGLBuffer} */ let corners;
  /** @type {WebGLTexture} */ let cover;
  const coverSum = new Float64Array(COVER.cells * COVER.cells);
  let coverDirty = false, realOnly = false, simLoaded = false, drawn = 0;
  /** @type {{fs: FrameState, weight: number} | null} */ let prepared = null;
  const bytes = 4 * 2 * 4 + COVER.cells * COVER.cells;

  /** @param {Uint8Array} data */
  const upload = (data) => {
    gl.bindTexture(gl.TEXTURE_2D, cover);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, COVER.cells, COVER.cells, 0, gl.RED, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.bindTexture(gl.TEXTURE_2D, null);
  };

  return {
    id,

    init(r) {
      renderer = r;
      gl = r.gl;
      program = r.program(GLOW_VERTEX, GLOW_FRAGMENT);
      vao = r.vertexArray();
      gl.bindVertexArray(vao);
      corners = r.buffer(gl.ARRAY_BUFFER, Float32Array.of(-1, -1, 1, -1, -1, 1, 1, 1));
      gl.enableVertexAttribArray(program.attributes.aPos);
      gl.vertexAttribPointer(program.attributes.aPos, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      cover = r.texture();
      gl.bindTexture(gl.TEXTURE_2D, cover);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      upload(new Uint8Array(COVER.cells * COVER.cells));
      coverDirty = coverSum.some((x) => x > 0);
    },

    /** The simulated stars have loaded: the glow may be drawn (the legend flags it with them). */
    setSimLoaded(on) { simLoaded = !!on; },
    setRealOnly(on) { realOnly = !!on; },

    /** The factor the measured stars' light is drawn with this frame (galaxymodel.js measuredStarDim): 1 while the glow is not drawn. */
    measuredDim: (fs) => measuredStarDim(fs.logD, simLoaded && !realOnly),

    /** Measured stars (milkyway_stars) as they load: their cover of the plane, which the glow gives way to. */
    addMeasured(points, lattice, absBins, absScale) {
      addToCover(coverSum, points, lattice, absBins, absScale);
      coverDirty = true;
    },

    prepare(fs) {
      drawn = 0;
      if (coverDirty && gl) { upload(coverBytes(coverSum)); coverDirty = false; }
      const weight = glowWeight(fs, { realOnly, simLoaded });
      prepared = weight > 0 ? { fs, weight } : null;
      return { want: 0, bytes };
    },

    light(fs) {
      if (prepared?.fs !== fs) return;
      gl.useProgram(program.handle);
      renderer.bindFrame(program, fs);
      const ssb = fs.origins.SSB, c = GALACTOCENTRIC.centrePc;
      renderer.bindLocal(program, fs, [0, 1, 2].map((k) => ssb[k] + c[k] * PC_M), GLOW.halfSizePc * PC_M);
      const eye = icrsToGalactocentric([0, 1, 2].map((k) => (fs.eye[k] - ssb[k]) / PC_M));
      const u = program.uniforms;
      gl.uniform3f(u.uEyeG, eye[0], eye[1], eye[2]);
      gl.uniform2f(u.uSunG, SUN_G[0], SUN_G[1]);
      gl.uniform1f(u.uLight, GLOW.gain * prepared.weight * glowExposure(fs.logD, Math.min(fs.cssW, fs.cssH)));
      // The glow gives way to the measured stars only as far as they are drawn (dimmed at galaxy scale by the same factor).
      gl.uniform1f(u.uTakeover, coverTakeover(fs.logD, Math.min(fs.cssW, fs.cssH)) * measuredStarDim(fs.logD, true));
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, cover);
      gl.uniform1i(u.uCover, 0);
      gl.bindVertexArray(vao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindTexture(gl.TEXTURE_2D, null);
      drawn = 1;
    },

    dispose() {
      for (const o of [corners, vao, cover, program]) renderer.free(o);
      prepared = null;
    },

    stats: () => ({ state: 'ready', resident: 1, drawn, bytes })
  };
}
