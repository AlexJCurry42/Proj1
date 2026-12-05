// Map of the universe: how the stars of the Milky Way's and Andromeda's
// models look (point appearances for layers/points.js; galaxymodel.js has
// the rules). Real stars as stars: measured brightness and colour seen from
// the eye (rule H8). Simulated stars in the simulated colour, with the light
// their magnitude gives times SIMULATED_LIGHT (`simulatedBrightness`), so a
// model's population dims with distance as the real one does.

import { STAR_APPEARANCE } from './points.js';
import { COLOUR_SYSTEMS, SPIRAL, SPIRAL_NORM, BAR_PHI, GALACTOCENTRIC } from '../galaxymodel.js';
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
 */
export const MILKY_WAY_APPEARANCE = Object.freeze({
  ...STAR_APPEARANCE,
  simulatedBrightness: true,
  glsl: `${STAR_APPEARANCE.glsl.replace('vec3 pointLight(', 'vec3 starLight(')}${SPIRAL_GLSL}
vec3 pointLight(int cls, vec4 value, bvec4 measured, vec3 eyeSpace) {
  vec3 light = starLight(cls, value, measured, eyeSpace);
  if (((cls >> ${CLS_SOURCE_SHIFT}) & ${CLS_SOURCE_MASK}) != ${SOURCE_SIMULATED}) return light;
  vec3 g = (eyeSpace - vec3(uGalCx, uGalCy, uGalCz)) * (uD / 3.0856775814913673e16);
  return light * spiralWeight(vec3(dot(g, ${v3(GALACTOCENTRIC.x)}), dot(g, ${v3(GALACTOCENTRIC.y)}), dot(g, ${v3(GALACTOCENTRIC.z)})));
}
`
});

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
