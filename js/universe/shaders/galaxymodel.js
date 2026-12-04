// Map of the universe: how the stars of the Milky Way's and Andromeda's
// models look (point appearances for layers/points.js; galaxymodel.js has
// the rules). Real stars as stars: measured brightness and colour seen from
// the eye (rule H8). Simulated stars in the simulated colour, with the light
// their magnitude gives times SIMULATED_LIGHT (`simulatedBrightness`), so a
// model's population dims with distance as the real one does.

import { STAR_APPEARANCE } from './points.js';
import { COLOUR_SYSTEMS } from '../galaxymodel.js';

/** The Milky Way (milkyway_stars, milkyway_sim): Gaia's absolute G and BP-RP, as the nearby stars. */
export const MILKY_WAY_APPEARANCE = Object.freeze({ ...STAR_APPEARANCE, simulatedBrightness: true });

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
