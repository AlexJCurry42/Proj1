// Map of the universe: the lattice point program. A point is four integers:
// lattice x, y, z and the 16-bit attribute word `cls` (DATA-DESIGN.md A4).
// A layer whose files carry extra per-point bytes (a star's absolute
// magnitude and colour, the Milky Way model's component) declares them in
// its APPEARANCE and gets them as one more vertex attribute; the galaxy
// web declares none, and its 8 bytes a point are untouched.
//
// What is fixed here, for every layer: the position (the exact-lattice
// path: attributes are never positions), the sprite, rule H5, and the look
// of a simulated point. Source 15 can never take a measured point's look,
// whatever a layer's appearance says, because the appearance is not asked.
//
// What a layer chooses: the light of a MEASURED point, as a PointAppearance.

import { VERTEX_HEAD, FRAGMENT_HEAD, FRAME_CHUNK, LATTICE_CHUNK } from './chunks.js';
import { CLS_KIND_MASK, CLS_SOURCE_SHIFT, CLS_SOURCE_MASK, SOURCE_SIMULATED, KIND_RED_GALAXY, KIND_QUASAR } from '../data.js';

/** @param {string} hex */
const rgb = (hex) => `vec3(${[1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(4)).join(', ')})`;

/** The palette (ENGINE-DESIGN 5.3). The legend's colour key must use these same values. */
export const POINT_COLOURS = Object.freeze({
  galaxy: '#fadca8',       // warm
  redGalaxy: '#ffb066',    // amber
  quasar: '#5fb4ff',       // saturated sky blue
  simulated: '#9490b8'     // desaturated grey-violet: must not be a blue (quasars are)
});
/** A simulated point carries this fraction of a measured point's light. */
export const SIMULATED_LIGHT = 0.4;
/** A point carries at most this many extra byte attributes (one vec4). */
export const MAX_POINT_ATTRIBUTES = 4;

/**
 * How a layer's measured points look.
 *
 * @typedef {Object} PointAppearance
 * @property {readonly string[]} attributes
 *           Names of the `u8` attribute blocks the rule reads (parseUPC's `attrs`), at most four.
 *           The n-th name arrives as the n-th component of `value`.
 * @property {string} glsl
 *           GLSL defining
 *             vec3 pointLight(int cls, vec4 value, bvec4 measured, vec3 eyeSpace)
 *           the linear RGB light of one measured point before the layer's fades.
 *           `value` holds the declared attributes in their physical units (decoded with the file's
 *           header.attr_scales); `measured` is false where the file says the value is missing;
 *           `eyeSpace` is the point from the eye in units of d, so its true distance is
 *           length(eyeSpace) * uD metres. May use any function of FRAME_CHUNK.
 */

/** The galaxy web: colour by type (owner decision: never by distance), one unit of light each. */
export const WEB_APPEARANCE = Object.freeze({
  attributes: Object.freeze([]),
  glsl: `
vec3 pointLight(int cls, vec4 value, bvec4 measured, vec3 eyeSpace) {
  int kind = cls & ${CLS_KIND_MASK};
  return kind == ${KIND_QUASAR} ? ${rgb(POINT_COLOURS.quasar)}
    : kind == ${KIND_RED_GALAXY} ? ${rgb(POINT_COLOURS.redGalaxy)} : ${rgb(POINT_COLOURS.galaxy)};
}
`
});

/**
 * The vertex shader for a point layer with the given appearance.
 * @param {PointAppearance} [appearance]
 */
export function pointsVertex(appearance = WEB_APPEARANCE) {
  const n = appearance.attributes.length;
  if (n > MAX_POINT_ATTRIBUTES) throw new RangeError(`a point appearance may read at most ${MAX_POINT_ATTRIBUTES} attributes`);
  return `${VERTEX_HEAD}${FRAME_CHUNK}${LATTICE_CHUNK}
in ivec4 aPoint;          // lattice x, y, z; cls
${n ? `in vec4 aAttr;            // the declared byte attributes, as bin / 255
uniform vec4 uAttrMin;    // value = min + bin * scale, per attribute (header.attr_scales)
uniform vec4 uAttrScale;
uniform vec4 uAttrMissing; // the bin that means "not measured", or -1` : ''}
uniform float uPointPx;   // sprite diameter in target pixels
uniform float uLight;     // light per point, after the layer's fades
out vec3 vLight;
${appearance.glsl}
void main() {
  vec3 eyeSpace = latticeToEye(aPoint.xyz);
  gl_Position = projectEye(eyeSpace);
  gl_PointSize = uPointPx;
  ${n ? `vec4 bin = floor(aAttr * 255.0 + 0.5);
  vec4 value = uAttrMin + bin * uAttrScale;
  bvec4 measured = notEqual(bin, uAttrMissing);` : `vec4 value = vec4(0.0);
  bvec4 measured = bvec4(false);`}
  bool simulated = ((aPoint.w >> ${CLS_SOURCE_SHIFT}) & ${CLS_SOURCE_MASK}) == ${SOURCE_SIMULATED};
  vec3 light = simulated ? ${rgb(POINT_COLOURS.simulated)} * ${SIMULATED_LIGHT.toFixed(2)} : pointLight(aPoint.w, value, measured, eyeSpace);
  vLight = light * uLight * backgroundFalloff(gl_Position.w);
}
`;
}

export const POINTS_FRAGMENT = `${FRAGMENT_HEAD}
in vec3 vLight;
out vec4 outLight;

void main() {
  // A soft round sprite: light falls off as a Gaussian from the centre.
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  outLight = vec4(vLight * exp(-3.0 * r2), 0.0);
}
`;
