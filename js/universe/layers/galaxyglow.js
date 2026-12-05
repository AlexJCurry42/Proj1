// Map of the universe: the Milky Way's glow (galaxymodel.js GLOW, ILLUSTRATIVE).
// A slab about the Galactic plane, drawn through the body-local path
// (bindLocal) in the screen's light pass, added, its far faces only: a
// continuous disc under the simulated stars, which stay on top as sparkle.
// Seen from above it is the plane's picture; seen edge-on it is marched
// through the slab (a thin disc with a dust lane). It is drawn only while the
// simulated stars are loaded (the legend's simulated line is up then), fades
// with them (milkyWayFade), and "Real data only" removes it.
// Where Gaia's stars are measured it gives way to them: a grid of their counts
// by absolute magnitude in the plane about the Sun (galaxymodel.js newCover,
// addToCover, coverTextures), made as their files arrive, tells the shader the
// light they add at each pixel, and the glow subtracts it (measuredLight), so
// the hand-over is seamless in brightness and colour. Seen from galaxy scale
// the measured stars are dimmed (galaxymodel.js measuredStarDim); `measuredDim`
// hands that factor to their layer, and the glow subtracts their dimmed light.
// Where they crowd past the glow (a cluster's line-of-sight finger, a straight
// streak at galaxy scale) the glow, drawn after them, keeps only the share of
// the light already drawn that its own light allows (galaxymodel.js
// measuredCrowding, as its fragment's alpha), as far as they follow the glow.
// On a short screen the glow is lifted (galaxymodel.js glowScreen) as the
// stars' dots pile up, but only beyond the core (galaxymodel.js
// glowScreenAt): the core is drawn at a desktop's exposure, so it keeps its
// bulge, bar and dust lanes instead of burning white.
//
// Cost: 12 triangles; one fragment a pixel of the slab's footprint: from above,
// five arms, four 4-octave noises and three single ones, and where the measured
// stars are four texture reads and twelve bins; edge-on, the march (tiers.js
// tier: 12 samples on a phone, 16 a tablet, 24 a desktop) of the same arms
// without noise. The governor drops the knots, then the dust's fine detail and
// half the march (galaxymodel.js glowDetail). No download: the grid is made from
// stars already loaded (three 128 x 128 RGBA half-float textures and one of bytes).

import { GLOW_VERTEX, GLOW_FRAGMENT, GLOW_BOX } from '../shaders/galaxymodel.js';
import { GLOW, COVER, GALACTOCENTRIC, glowWeight, glowExposure, glowScreen, glowVolume, glowDetail, measuredStarDim, MEASURED_DIM, newCover, addToCover, coverTextures, icrsToGalactocentric } from '../galaxymodel.js';
import { magLimit } from '../handover.js';
import { detectTier } from '../tiers.js';
import { PC_M } from '../units.js';

/** @typedef {import('../../types/map-engine.js').Layer} Layer */
/** @typedef {import('../../types/map-engine.js').Renderer} Renderer */
/** @typedef {import('../../types/map-engine.js').Program} Program */
/** @typedef {import('../../types/map-engine.js').FrameState} FrameState */
/** @typedef {{min: number, max: number, max_bin: number, missing?: number}} AttrScale */

const SUN_G = icrsToGalactocentric([0, 0, 0]);

/**
 * A test hook (the browser suite's seam check): factors on the measured stars' light, the glow's giving way to it, and
 * the glow's own light; and a tier and governor scale to draw at (null: the device's and the governor's). 1, 1, 1, null,
 * null in the app; the suite sets measured 0 and takeover 0 to read the glow alone.
 * @type {{measured: number, takeover: number, glow: number, tier: string | null, governorScale: number | null}}
 */
export const glowProbe = { measured: 1, takeover: 1, glow: 1, tier: null, governorScale: null };

/**
 * @param {{id?: string, tier?: string}} [options]  tier: tiers.js's (default: this device's)
 * @returns {Layer & {setSimLoaded: (on: boolean) => void, setRealOnly: (on: boolean) => void, setGovernorScale: (scale: number) => void,
 *   measuredDim: (fs: FrameState) => number,
 *   addMeasured: (points: ArrayLike<number>, lattice: {centre: readonly number[], step: number}, absBins: ArrayLike<number> | null,
 *     absScale: AttrScale | null, colourBins?: ArrayLike<number> | null, colourScale?: AttrScale | null) => void}}
 */
export function createGalaxyGlowLayer({ id = 'milkyway_glow', tier: tierOption } = {}) {
  /** @type {Renderer} */ let renderer;
  /** @type {WebGL2RenderingContext} */ let gl;
  /** @type {Program} */ let program;
  /** @type {WebGLVertexArrayObject} */ let vao;
  /** @type {WebGLBuffer} */ let corners;
  /** @type {WebGLTexture[]} */ let textures = [];
  const cover = newCover();
  let coverDirty = false, realOnly = false, simLoaded = false, drawn = 0, governorScale = 1;
  let tier = tierOption ?? 'desktop';
  /** @type {{fs: FrameState, weight: number} | null} */ let prepared = null;
  const n = COVER.cells;
  const bytes = 4 * GLOW_BOX.length + 3 * n * n * 8 + n * n * 4;

  /** @param {WebGLTexture} tex @param {number} internal @param {number} type @param {ArrayBufferView} data */
  const upload = (tex, internal, type, data) => {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, n, n, 0, gl.RGBA, type, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.bindTexture(gl.TEXTURE_2D, null);
  };
  const uploadCover = () => {
    const t = coverTextures(cover);
    t.counts.forEach((c, i) => upload(textures[i], gl.RGBA16F, gl.FLOAT, c));
    upload(textures[3], gl.RGBA8, gl.UNSIGNED_BYTE, t.colour);
  };

  return {
    id,

    init(r) {
      renderer = r;
      gl = r.gl;
      if (!tierOption && typeof globalThis.window?.matchMedia === 'function') tier = detectTier();
      program = r.program(GLOW_VERTEX, GLOW_FRAGMENT);
      vao = r.vertexArray();
      gl.bindVertexArray(vao);
      corners = r.buffer(gl.ARRAY_BUFFER, GLOW_BOX);
      gl.enableVertexAttribArray(program.attributes.aPos);
      gl.vertexAttribPointer(program.attributes.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      textures = [0, 1, 2, 3].map(() => {
        const t = r.texture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
        return t;
      });
      uploadCover();
      coverDirty = false;
    },

    /** The simulated stars have loaded: the glow may be drawn (the legend flags it with them). */
    setSimLoaded(on) { simLoaded = !!on; },
    setRealOnly(on) { realOnly = !!on; },
    /** The frame-rate governor's scale (>= 1, as layers/bodies.js's): past GLOW_DROP the knots go, then the fine dust. */
    setGovernorScale(scale) { governorScale = scale >= 1 ? scale : 1; },

    /** The factor the measured stars' light is drawn with this frame (galaxymodel.js measuredStarDim): 1 while the glow is not drawn. */
    measuredDim: (fs) => glowProbe.measured * measuredStarDim(fs.logD, simLoaded && !realOnly),

    /** Measured stars (milkyway_stars) as they load: their counts by magnitude and colour in the plane, which the glow gives way to. */
    addMeasured(points, lattice, absBins, absScale, colourBins = null, colourScale = null) {
      addToCover(cover, points, lattice, absBins, absScale, colourBins, colourScale);
      coverDirty = true;
    },

    prepare(fs) {
      drawn = 0;
      if (coverDirty && gl) { uploadCover(); coverDirty = false; }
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
      const u = program.uniforms, short = Math.min(fs.cssW, fs.cssH);
      const detail = glowDetail(glowProbe.tier ?? tier, glowProbe.governorScale ?? governorScale);
      gl.uniform3f(u.uEyeG, eye[0], eye[1], eye[2]);
      gl.uniform2f(u.uSunG, SUN_G[0], SUN_G[1]);
      // A short screen's lift goes to the shader (glowScreenAt): none in the core, the whole lift in the disc beyond.
      const screen = glowScreen(short);
      gl.uniform1f(u.uLight, glowProbe.glow * GLOW.gain * prepared.weight * glowExposure(fs.logD) * Math.min(1, screen));
      gl.uniform1f(u.uScreen, Math.max(1, screen));
      gl.uniform1f(u.uTakeover, glowProbe.takeover);
      gl.uniform1f(u.uVolume, glowVolume(fs.logD));
      gl.uniform1i(u.uSteps, detail.steps);
      gl.uniform2f(u.uDetail, detail.knots ? 1 : 0, detail.detail ? 1 : 0);
      // The measured stars' light as their layer draws it: rule H8's limit, their dimming and the model's fade.
      gl.uniform1f(u.uStarLimit, magLimit(fs.d));
      const dim = measuredStarDim(fs.logD, true);
      gl.uniform1f(u.uStarDim, glowProbe.measured * dim * prepared.weight);
      gl.uniform1f(u.uStarFollow, (1 - dim) / (1 - MEASURED_DIM.light));
      gl.uniform1f(u.uFocalCss, fs.fy * fs.cssH / 2);
      ['uCover0', 'uCover1', 'uCover2', 'uCoverColour'].forEach((name, i) => {
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, textures[i]);
        gl.uniform1i(u[name], i);
      });
      gl.bindVertexArray(vao);
      // The far faces only: each pixel once, whether the eye is outside the slab or in it.
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.FRONT);
      // Added, and the light already drawn (the Milky Way's stars: scene.js adds this layer after them) kept by the
      // fragment's alpha: 1 but where the measured stars crowd past the glow (galaxymodel.js measuredCrowding). The
      // screen's own alpha is left as it is.
      gl.blendFuncSeparate(gl.ONE, gl.SRC_ALPHA, gl.ZERO, gl.ONE);
      gl.drawArrays(gl.TRIANGLES, 0, GLOW_BOX.length / 3);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.disable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      for (let i = 3; i >= 0; i--) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, null); }
      drawn = 1;
    },

    dispose() {
      for (const o of [corners, vao, ...textures, program]) renderer.free(o);
      textures = [];
      prepared = null;
    },

    stats: () => ({ state: 'ready', resident: 1, drawn, bytes })
  };
}
