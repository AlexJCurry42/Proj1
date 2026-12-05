// Map of the universe: how the stars of the Milky Way's and Andromeda's
// models look (point appearances for layers/points.js; galaxymodel.js has
// the rules). Real stars as stars: measured brightness and colour seen from
// the eye (rule H8). Simulated stars in the simulated colour, with the light
// their magnitude gives times SIMULATED_LIGHT (`simulatedBrightness`), so a
// model's population dims with distance as the real one does.

import { STAR_APPEARANCE } from './points.js';
import { VERTEX_HEAD, FRAGMENT_HEAD, FRAME_CHUNK, LOCAL_CHUNK, DITHER_CHUNK } from './chunks.js';
import { COLOUR_SYSTEMS, SPIRAL, SPIRAL_NORM, BAR_PHI, GALACTOCENTRIC, GLOW, COVER } from '../galaxymodel.js';
import { CLS_SOURCE_SHIFT, CLS_SOURCE_MASK, SOURCE_SIMULATED } from '../data.js';

/** @param {number} x */
const f = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
/** @param {readonly number[]} v */
const v3 = (v) => `vec3(${v.map(f).join(', ')})`;
const PITCH = SPIRAL.pitchDeg * Math.PI / 180;

/**
 * GLSL of galaxymodel.js spiralWeight (the ILLUSTRATIVE spiral the simulated
 * Milky Way's light is shared along), from the same constants; the browser
 * suite reads the drawn light on the arms and between them.
 */
export const SPIRAL_GLSL = `
uniform float uGalCx, uGalCy, uGalCz;   // the Galactic centre from the eye, units of d (galaxymodel.js milkyWayUniforms)
float spiralSmooth(float e0, float e1, float x) { return smoothstep(e0, e1, x); }
float spiralWeight(vec3 g) {
  float r = max(length(g.xy), 1.0), phi = atan(g.y, g.x);
  float wind = log(r / ${f(SPIRAL.armStartPc)}) / ${f(Math.tan(PITCH))};
  float arms = 0.0, dust = 1.0;
${SPIRAL.arms.map(([deg, strength]) => `  {
    float a = phi - ${f(BAR_PHI + deg * Math.PI / 180)} - wind;
    float s = r * ${f(Math.sin(PITCH))} * (a - 6.283185307 * floor((a + 3.141592654) / 6.283185307));
    arms += ${f(strength)} * exp(-0.5 * (s / ${f(SPIRAL.armHalfWidthPc)}) * (s / ${f(SPIRAL.armHalfWidthPc)}));
    float ds = (s - ${f(SPIRAL.dustOffsetPc)}) / ${f(SPIRAL.dustHalfWidthPc)};
    dust *= 1.0 - ${f(SPIRAL.dustDepth * strength)} * exp(-0.5 * ds * ds);
  }`).join('\n')}
  float ring = spiralSmooth(${f(0.8 * SPIRAL.armStartPc)}, ${f(1.1 * SPIRAL.armStartPc)}, r);
  float inDisc = ring * (1.0 - spiralSmooth(${f(0.85 * SPIRAL.armEndPc)}, ${f(1.15 * SPIRAL.armEndPc)}, r));
  float disc = (1.0 + inDisc * (${f(SPIRAL.interArm)} + ${f(SPIRAL.armGain)} * arms - 1.0)) * (1.0 + inDisc * (dust - 1.0));
  float u = (g.x * ${f(Math.cos(BAR_PHI))} + g.y * ${f(Math.sin(BAR_PHI))}) / ${f(SPIRAL.barHalfLengthPc)};
  float v = (-g.x * ${f(Math.sin(BAR_PHI))} + g.y * ${f(Math.cos(BAR_PHI))}) / ${f(SPIRAL.barHalfWidthPc)};
  float rc = r / ${f(SPIRAL.coreRadiusPc)};
  float bar = max(${f(SPIRAL.barFloor)} + ${f(SPIRAL.barGain)} * exp(-0.5 * (u * u * u * u + v * v)), ${f(SPIRAL.coreLight)} * exp(-0.5 * rc * rc));
  float w = mix(bar, disc, ring);
  return ${f(SPIRAL.displayGain * SPIRAL_NORM)} * (1.0 + (w - 1.0) * exp(-abs(g.z) / ${f(SPIRAL.heightPc)}));
}
`;

/**
 * The Milky Way (milkyway_stars, milkyway_sim): Gaia's absolute G and BP-RP,
 * as the nearby stars. A simulated star's light is shared along the
 * illustrative spiral (galaxymodel.js SPIRAL); a measured star's never is.
 * A measured star's light is scaled by uMeasuredDim (galaxymodel.js
 * measuredStarDim: 1 except at galaxy scale with the glow drawn) before rule
 * H8 sizes its dot, so its dot shrinks with its light; the layer must set it.
 */
export const MILKY_WAY_APPEARANCE = Object.freeze({
  ...STAR_APPEARANCE,
  simulatedBrightness: true,
  glsl: `${STAR_APPEARANCE.glsl.replace('vec3 pointLight(', 'vec3 starLight(')}${SPIRAL_GLSL}
uniform float uMeasuredDim;   // a measured star's share of its light at galaxy scale (galaxymodel.js measuredStarDim)
vec3 pointLight(int cls, vec4 value, bvec4 measured, vec3 eyeSpace) {
  vec3 light = starLight(cls, value, measured, eyeSpace);
  if (((cls >> ${CLS_SOURCE_SHIFT}) & ${CLS_SOURCE_MASK}) != ${SOURCE_SIMULATED}) return light * uMeasuredDim;
  vec3 g = (eyeSpace - vec3(uGalCx, uGalCy, uGalCz)) * (uD / 3.0856775814913673e16);
  return light * spiralWeight(vec3(dot(g, ${v3(GALACTOCENTRIC.x)}), dot(g, ${v3(GALACTOCENTRIC.y)}), dot(g, ${v3(GALACTOCENTRIC.z)})));
}
`
});

/**
 * The Milky Way's glow (galaxymodel.js GLOW, ILLUSTRATIVE): a square in the
 * Galactic plane about the centre, its corners aPos (-1..1) along the
 * Galactocentric x and y axes, drawn through the body-local path (bindLocal:
 * origin the centre, unit GLOW.halfSizePc).
 */
export const GLOW_VERTEX = `${VERTEX_HEAD}${FRAME_CHUNK}${LOCAL_CHUNK}
in vec2 aPos;
out vec2 vG;              // Galactocentric pc in the plane
void main() {
  vG = aPos * ${f(GLOW.halfSizePc)};
  gl_Position = projectEye(localToEye(aPos.x * ${v3(GALACTOCENTRIC.x)} + aPos.y * ${v3(GALACTOCENTRIC.y)}));
}
`;

const G_ = GLOW;
/**
 * The glow's light at each point of the plane (galaxymodel.js glowArms,
 * glowBar and glowDisc, with noise, knots, the bulge through its depth, the
 * halo and the measured stars' cover). Bounded: four arms, four 4-octave noises
 * and three hashes a pixel. Written to the screen's light pass (added),
 * dithered to the 8-bit step so its gradients do not band.
 */
export const GLOW_FRAGMENT = `${FRAGMENT_HEAD}${DITHER_CHUNK}
in vec2 vG;
uniform vec3 uEyeG;       // the eye, Galactocentric pc
uniform vec2 uSunG;       // the Sun, Galactocentric pc (the cover's centre)
uniform float uLight;     // GLOW.gain times the model's fade and the exposure (glowExposure)
uniform float uTakeover;  // how much of the glow the measured stars take over where their cover is full
uniform sampler2D uCover; // the measured stars' cover (galaxymodel.js coverBytes)
out vec4 outLight;

float glowHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float glowNoise(vec2 p) {
  vec2 i = floor(p), u = fract(p);
  u = u * u * (3.0 - 2.0 * u);
  return mix(mix(glowHash(i), glowHash(i + vec2(1.0, 0.0)), u.x), mix(glowHash(i + vec2(0.0, 1.0)), glowHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float glowFbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * glowNoise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.0; a *= 0.5; }
  return s / 0.9375;
}

void main() {
  vec2 g = vG;
  float r = length(g), rr = max(r, 1.0), phi = atan(g.y, g.x);
  vec2 q = g * 0.001;                                   // kpc
  // The line of sight: an inclined disc is seen through more of its depth.
  vec3 D = normalize(vec3(g, 0.0) - uEyeG);
  float path = min(1.0 / max(abs(D.z), 1e-3), ${f(G_.pathMax)});
  float wobble = glowFbm(q * 0.9) - 0.5, clump = glowFbm(q * 2.7 + 5.0);
  float wind = log(rr / ${f(SPIRAL.armStartPc)}) / ${f(Math.tan(PITCH))};
  float arms = 0.0, ridge = 0.0, dust = 0.0;
${SPIRAL.arms.map(([deg, strength]) => `  {
    float a = phi - ${f(BAR_PHI + deg * Math.PI / 180)} - wind;
    float s = rr * ${f(Math.sin(PITCH))} * (a - 6.283185307 * floor((a + 3.141592654) / 6.283185307)) + ${f(2 * G_.wobblePc)} * wobble;
    float w = ${f(G_.armHalfWidthPc)} * (0.75 + 0.5 * clump);
    arms += ${f(strength)} * exp(-0.5 * (s / w) * (s / w));
    ridge += ${f(strength)} * exp(-2.0 * (s / w) * (s / w));
    float ds = (s - ${f(G_.dustOffsetPc)}) / ${f(G_.dustHalfWidthPc)};
    dust += ${f(G_.dustDepth * strength)} * exp(-0.5 * ds * ds);
  }`).join('\n')}
  float ring = smoothstep(${f(0.7 * SPIRAL.armStartPc)}, ${f(1.05 * SPIRAL.armStartPc)}, r);
  float taper = 1.0 - smoothstep(${f(G_.discEdgePc[0])}, ${f(G_.discEdgePc[1])}, r);
  arms *= ring; ridge *= ring;
  // Lanes broken into filaments, and a fine dust that mottles the inner disc.
  float tau = dust * ring * 1.8 * smoothstep(0.42, 0.8, glowFbm(q * 4.3 + 11.0)) + ${f(G_.mottleDepth)} * glowFbm(q * 6.1 + 3.0) * exp(-r / 7000.0);
  float disc = exp(-r / ${f(G_.discScalePc)}) * taper * (${f(G_.interArm)} + ${f(G_.armGain)} * arms * (0.45 + 1.1 * clump));
  // Colour by region: salmon and cream inside, blue-white in the outer arms; between the arms warmer and dimmer.
  float outer = smoothstep(7000.0, 14000.0, r);
  vec3 armCol = mix(vec3(1.0, 0.64, 0.52), vec3(0.58, 0.72, 1.0), outer);
  vec3 interCol = mix(vec3(1.0, 0.78, 0.6), vec3(0.66, 0.78, 1.0), outer);
  vec3 light = disc * mix(interCol, armCol, min(1.0, 2.0 * arms));
  light += vec3(1.0, 0.8, 0.6) * ${f(G_.lensLight)} * (1.0 - ring) * exp(-r / ${f(G_.lensScalePc)}) * (0.75 + 0.5 * clump);
  // The bar, warm yellow-white.
  float u = (g.x * ${f(Math.cos(BAR_PHI))} + g.y * ${f(Math.sin(BAR_PHI))}) / ${f(SPIRAL.barHalfLengthPc)};
  float v = (-g.x * ${f(Math.sin(BAR_PHI))} + g.y * ${f(Math.cos(BAR_PHI))}) / ${f(SPIRAL.barHalfWidthPc)};
  light += vec3(1.0, 0.86, 0.62) * ${f(G_.barLight)} * exp(-0.5 * (u * u * u * u + v * v)) * (0.8 + 0.4 * clump);
  // Dust absorbs, and reddens what it lets through.
  light *= path * exp(-tau * path * vec3(1.0, 1.3, 1.7));
  // Pink star-forming knots strung along the arms.
  vec2 kc = floor(g / ${f(G_.knotCellPc)});
  vec2 kp = (kc + 0.25 + 0.5 * vec2(glowHash(kc + 31.0), glowHash(kc + 77.0))) * ${f(G_.knotCellPc)} - g;
  float knot = step(glowHash(kc), ${f(G_.knotShare)}) * smoothstep(0.4, 0.7, clump) * (0.3 + 0.7 * glowHash(kc + 5.0)) * exp(-0.5 * dot(kp, kp) / ${f(G_.knotRadiusPc ** 2)}) * min(ridge, 1.0) * taper;
  light += vec3(1.0, 0.36, 0.56) * ${f(G_.knotLight)} * knot * exp(-r / 9000.0);
  // The bulge and core: a flattened Gaussian integrated along the line of sight (relative to face-on through the centre).
  vec3 C = vec3(-uEyeG.xy, -uEyeG.z / ${f(G_.bulgeFlat)}), Ds = vec3(D.xy, D.z / ${f(G_.bulgeFlat)});
  float dd = dot(Ds, Ds);
  vec3 off = C - Ds * (dot(C, Ds) / dd);
  float b2 = dot(off, off), norm = 1.0 / (sqrt(dd) * ${f(G_.bulgeFlat)});
  float bulge = norm * (${f(G_.coreLight)} * exp(-0.5 * b2 / ${f(G_.coreSigmaPc ** 2)}) + ${f(G_.bulgeLight)} * exp(-0.5 * b2 / ${f(G_.bulgeSigmaPc ** 2)}));
  light += bulge * mix(vec3(1.0, 0.78, 0.5), vec3(1.0, 0.93, 0.78), exp(-0.5 * b2 / ${f(G_.coreSigmaPc ** 2)}));
  // A faint blue halo.
  light += vec3(0.55, 0.68, 1.0) * ${f(G_.haloLight)} * exp(-r / ${f(G_.haloScalePc)}) * (1.0 - smoothstep(${f(G_.haloEdgePc[0])}, ${f(G_.haloEdgePc[1])}, r));
  // Where Gaia's stars are measured, they take the glow's place.
  float cover = texture(uCover, (g - uSunG) / ${f(2 * COVER.halfSizePc)} + 0.5).r;
  light *= uLight * (1.0 - uTakeover * cover);
  // A soft shoulder: light past the screen's white keeps its colour and structure instead of clipping flat.
  light = 1.0 - exp(-light);
  outLight = vec4(ditherToStep(light, 1.0 / 255.0, ditherUniform(gl_FragCoord.xy, 0)), 0.0);
}
`;

/** The colour system Andromeda's appearance is built for (FORMATS.md 2a `colour_system`). */
export const ANDROMEDA_COLOUR_SYSTEM = 'hst_acs_f475w_minus_f814w_vega';
const [c0, c1, c2, c3] = COLOUR_SYSTEMS[ANDROMEDA_COLOUR_SYSTEM].map((x) => x.toFixed(3));

/**
 * Andromeda (andromeda_stars, andromeda_sim): absolute magnitude in the
 * header's band, and its colour index through a display ramp in the header's
 * colour system (galaxymodel.js COLOUR_SYSTEMS): blue-white, white, orange, red.
 */
export const ANDROMEDA_APPEARANCE = Object.freeze({
  photometric: true,
  simulatedBrightness: true,
  attributes: Object.freeze(['abs_mag', 'colour']),
  glsl: `
vec3 andromedaColour(float c) {
  vec3 k = mix(vec3(0.66, 0.76, 1.0), vec3(1.0, 0.97, 0.92), smoothstep(${c0}, ${c1}, c));
  k = mix(k, vec3(1.0, 0.86, 0.62), smoothstep(${c1}, ${c2}, c));
  return mix(k, vec3(1.0, 0.62, 0.42), smoothstep(${c2}, ${c3}, c));
}
vec3 pointLight(int cls, vec4 value, bvec4 measured, vec3 eyeSpace) {
  vec3 colour = measured.y ? andromedaColour(value.y) : vec3(1.0);
  return colour * apparentLight(apparentMagnitude(value.x, eyeSpace));
}
`
});
