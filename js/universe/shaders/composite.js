// Map of the universe: the screen-space programs of the light pipeline
// (ENGINE-DESIGN.md 5.2, 10.2): the exposure statistic and the tone-mapping
// composite. None of them sees a position: they read the light buffer and
// write pixels, over one triangle that covers the target.
//
//   lum        light buffer -> (L, L^2) at a quarter of the screen's resolution
//              (its mip chain then averages both to one texel)
//   encode     the top mip -> E[L^2]/E[L] packed into one RGBA8 pixel
//              (exposure.js decodeStatistic reads it back)
//   composite  light buffer -> asinh tone map, added over the screen

import { VERTEX_HEAD, FRAGMENT_HEAD, DITHER_CHUNK } from './chunks.js';
import { TONE_MID, TONE_WHITE, STAT_LOG_RANGE } from '../exposure.js';

/** @param {number} x */
const float = (x) => (Number.isInteger(x) ? `${x}.0` : String(x));

/** Rec. 709 luminance: what the exposure measures and the tone map compresses. */
const LUMINANCE = 'vec3(0.2126, 0.7152, 0.0722)';

/** One triangle over the whole target, from gl_VertexID alone (no buffer). */
export const SCREEN_VERTEX = `${VERTEX_HEAD}
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) << 2), float((gl_VertexID & 2) << 1)) - 1.0;
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

export const LUM_FRAGMENT = `${FRAGMENT_HEAD}${DITHER_CHUNK}
uniform sampler2D uLight;
uniform float uStep;       // the target's step (the rgba8 fallback: 1/255), 0 for half floats
in vec2 vUv;
out vec4 outLum;
void main() {
  // Bilinear at the centre of a 2 x 2 block of the light buffer: their mean.
  float l = dot(texture(uLight, vUv).rgb, ${LUMINANCE});
  // An 8-bit target: dithered, so the faint texels the mean makes are not rounded out of the statistic.
  l = ditherToStep(vec3(l), uStep, ditherUniform(gl_FragCoord.xy, 0)).x;
  outLum = vec4(l, l * l, 0.0, 1.0);
}
`;

export const ENCODE_FRAGMENT = `${FRAGMENT_HEAD}
uniform sampler2D uLum;
uniform float uTopLevel;   // the mip level holding one texel: the mean over the whole buffer
uniform float uStore;      // light units per stored unit
out vec4 outStat;
void main() {
  vec2 m = textureLod(uLum, vec2(0.5), uTopLevel).rg;
  if (!(m.x > 0.0)) { outStat = vec4(0.0); return; }
  // E[L^2] / E[L] in stored units, times uStore: light units.
  float stat = max(m.y / m.x * uStore, 1e-30);
  float x = clamp((log2(stat) + ${float(STAT_LOG_RANGE)}) / ${float(2 * STAT_LOG_RANGE)}, 0.0, 1.0);
  float v = floor(x * 65535.0 + 0.5);
  float hi = floor(v / 256.0);
  outStat = vec4(hi / 255.0, (v - hi * 256.0) / 255.0, 1.0, 1.0);
}
`;

export const COMPOSITE_FRAGMENT = `${FRAGMENT_HEAD}
uniform sampler2D uLight;
uniform float uStore;      // light units per stored unit
in vec2 vUv;
out vec4 outColour;
void main() {
  vec3 c = texture(uLight, vUv).rgb * uStore;
  float l = dot(c, ${LUMINANCE});
  // asinh on luminance (exposure.js toneMap), so each point keeps its hue.
  float t = min(asinh(l / ${float(TONE_MID)}) / ${float(Math.asinh(TONE_WHITE / TONE_MID))}, 1.0);
  outColour = vec4(l > 0.0 ? min(c * (t / l), vec3(1.0)) : vec3(0.0), 1.0);
}
`;
