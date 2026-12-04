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

import { VERTEX_HEAD, FRAGMENT_HEAD, FRAME_CHUNK, LATTICE_CHUNK, DITHER_CHUNK } from './chunks.js';
import { CLS_KIND_MASK, CLS_SOURCE_SHIFT, CLS_SOURCE_MASK, SOURCE_SIMULATED, KIND_RED_GALAXY, KIND_QUASAR, CLS_ENV_SHIFT, CLS_ENV_MASK, CLS_ENV_CLASSIFIED } from '../data.js';
import { KERNEL_OF_SPACING } from '../exposure.js';
import { NEAR_D } from '../camera.js';
import { PC_M } from '../units.js';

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
 *           length(eyeSpace) * uD metres. May use any function of FRAME_CHUNK. A source with an
 *           absolute magnitude uses apparentMagnitude() + gWidenMag and apparentLight() (rule H8).
 * @property {boolean} [photometric]
 *           true when the light is apparentLight() of a magnitude (rule H8): the dot then grows with
 *           its light (apparentSizeScale), as stars do on a chart, and rule H5 does not apply (H8
 *           already dims the source with its distance from the eye).
 * @property {string} [radius]
 *           GLSL defining
 *             float pointRadiusM(vec4 value, bvec4 measured)
 *           the source's physical radius in metres (0: a point). The sprite is then drawn at its
 *           true size (rule H1), never smaller than a point, and gWidenMag holds how many
 *           magnitudes fainter each sprite pixel is than if all the light were in a point: so a
 *           resolved glow keeps its surface brightness, whatever its distance.
 * @property {boolean} [simulatedBrightness]
 *           true for a model's simulated stars (the galaxy models): a simulated point keeps the
 *           simulated colour, and carries SIMULATED_LIGHT times the brightness (lightLevel) its own
 *           magnitude gives, so the model dims with distance as real stars do. Its colour is never
 *           the appearance's. False (the web's fill): one fixed light, as before.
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

/** The colour of a star from its measured BP-RP colour index (Gaia): blue-white, white, yellow, orange, red. */
const STAR_COLOUR_GLSL = `
vec3 starColour(float bpRp) {
  vec3 c = mix(vec3(0.66, 0.76, 1.0), vec3(1.0, 0.97, 0.92), smoothstep(-0.3, 0.6, bpRp));
  c = mix(c, vec3(1.0, 0.86, 0.62), smoothstep(0.6, 1.4, bpRp));
  return mix(c, vec3(1.0, 0.62, 0.42), smoothstep(1.4, 3.0, bpRp));
}
`;
/** A star whose absolute magnitude the file does not give is drawn as if this faint (most such stars are faint red dwarfs). */
export const STAR_UNMEASURED_ABS_MAG = 15;

/** Stars (stars_near): measured brightness and colour, seen from the eye (rule H8). */
export const STAR_APPEARANCE = Object.freeze({
  photometric: true,
  attributes: Object.freeze(['abs_g', 'bp_rp']),
  glsl: `${STAR_COLOUR_GLSL}
vec3 pointLight(int cls, vec4 value, bvec4 measured, vec3 eyeSpace) {
  float absMag = measured.x ? value.x : ${STAR_UNMEASURED_ABS_MAG.toFixed(1)};
  vec3 colour = measured.y ? starColour(value.y) : vec3(1.0);
  return colour * apparentLight(apparentMagnitude(absMag, eyeSpace));
}
`
});

/**
 * The naked-eye stars beyond the measured bubble (stars_bright, Hipparcos):
 * absolute Hp magnitude and B-V colour, the same rule H8. The colour ramp in
 * B-V is a display choice (blue-white, white, orange, red), not a conversion.
 */
export const BRIGHT_STAR_APPEARANCE = Object.freeze({
  photometric: true,
  attributes: Object.freeze(['abs_hp', 'b_v']),
  glsl: `
vec3 starColourBV(float bv) {
  vec3 c = mix(vec3(0.66, 0.76, 1.0), vec3(1.0, 0.97, 0.92), smoothstep(-0.3, 0.45, bv));
  c = mix(c, vec3(1.0, 0.86, 0.62), smoothstep(0.45, 1.1, bv));
  return mix(c, vec3(1.0, 0.62, 0.42), smoothstep(1.1, 1.9, bv));
}
vec3 pointLight(int cls, vec4 value, bvec4 measured, vec3 eyeSpace) {
  vec3 colour = measured.y ? starColourBV(value.y) : vec3(1.0);
  return colour * apparentLight(apparentMagnitude(value.x, eyeSpace));
}
`
});

/**
 * Small bodies (smallbodies.bin): positions computed from measured orbits,
 * one faint dot each, tinted by orbit class. Illustrative tints, not
 * colours: grey for the main belt, Hildas and Jupiter's trojans, amber for
 * near-Earth objects, blue-grey beyond Jupiter (Centaurs and the Kuiper
 * belt), white for the named showcase bodies.
 */
export const SMALL_BODY_APPEARANCE = Object.freeze({
  attributes: Object.freeze(['sbf_class']),
  glsl: `
vec3 pointLight(int cls, vec4 value, bvec4 measured, vec3 eyeSpace) {
  int c = int(value.x + 0.5);
  return c == 1 ? vec3(1.0, 0.72, 0.42)
    : c == 8 ? vec3(1.0)
    : c >= 4 ? vec3(0.62, 0.72, 0.95)
    : vec3(0.72, 0.7, 0.66);
}
`
});

/** A galaxy with no measured luminosity is drawn as if this faint (an ultra-faint dwarf). */
export const GALAXY_UNMEASURED_ABS_MAG = -6;
/**
 * Galaxies with measured luminosity and size (the Local Volume): a glow of
 * the radius localgroup.js gives their glow (rule H1: twice the half-light radius, or the isophotal radius),
 * as bright as they look from the eye (H8), blending into the web's equal
 * light per galaxy at large scales (H9: uCensus, the weight, and
 * uCensusLight, the web's light per point). Colour by type, as the web.
 */
export const GALAXY_APPEARANCE = Object.freeze({
  photometric: true,
  attributes: Object.freeze(['abs_mag', 'log_glow_radius_pc']),
  radius: `
float pointRadiusM(vec4 value, bvec4 measured) {
  return measured.y ? exp2(value.y * ${Math.log2(10)}) * ${PC_M.toExponential(6)} : 0.0;
}
`,
  glsl: `
uniform float uCensus;
uniform float uCensusLight;
vec3 pointLight(int cls, vec4 value, bvec4 measured, vec3 eyeSpace) {
  vec3 colour = (cls & ${CLS_KIND_MASK}) == ${KIND_RED_GALAXY} ? ${rgb(POINT_COLOURS.redGalaxy)} : ${rgb(POINT_COLOURS.galaxy)};
  float absMag = measured.x ? value.x : ${GALAXY_UNMEASURED_ABS_MAG.toFixed(1)};
  float own = apparentLight(apparentMagnitude(absMag, eyeSpace) + gWidenMag);
  return colour * mix(own, uCensusLight, uCensus);
}
`
});

/** A simulated sprite at least this wide (CSS px) is drawn as a hollow ring: its shape differs as soon as a shape can be seen. */
export const RING_FROM_PX = 3;

/**
 * The vertex shader for a point layer with the given appearance.
 *
 * `web: true` is the web drawn as light (ENGINE-DESIGN 5.2, exposure.js):
 * the sprite widens to the projected mean spacing of the points drawn
 * (uSpacing, per chunk) and carries 1/k^2 of the light; the soft focal slab
 * (uSlab) replaces rule H5's falloff with its own weight, which includes it;
 * classified environments are weighted (uEnvWeight). Its light goes into the
 * light buffer, where the exposure sets the light per point (uLight).
 * @param {PointAppearance} [appearance]
 * @param {{web?: boolean}} [options]
 */
export function pointsVertex(appearance = WEB_APPEARANCE, { web = false } = {}) {
  if (web && appearance.photometric) throw new Error('the web drawn as light is census light, not a photometric appearance');
  const n = appearance.attributes.length;
  if (n > MAX_POINT_ATTRIBUTES) throw new RangeError(`a point appearance may read at most ${MAX_POINT_ATTRIBUTES} attributes`);
  return `${VERTEX_HEAD}${FRAME_CHUNK}${LATTICE_CHUNK}
in ivec4 aPoint;          // lattice x, y, z; cls
${n ? `in vec4 aAttr;            // the declared byte attributes, as bin / 255
uniform vec4 uAttrMin;    // value = min + bin * scale, per attribute (header.attr_scales)
uniform vec4 uAttrScale;
uniform vec4 uAttrMissing; // the bin that means "not measured", or -1` : ''}
uniform float uPointPx;   // sprite diameter of a point source, target pixels
uniform float uHalfViewPx; // half the target's height, pixels
uniform float uMaxPointPx; // the largest sprite the GPU draws
uniform float uLight;     // light per point, after the layer's fades
uniform vec4 uHole;       // rule H7: centre (eye space) and radius (units of d) left empty; radius 0: none
${web ? `uniform float uSpacing;   // mean spacing of the points drawn from this chunk, units of d
uniform float uKernelCapPx; // the widest kernel, target pixels
uniform vec2 uSlab;       // the focal slab: half-thickness (units of d), weight outside it
uniform vec4 uEnvWeight;  // light weights of void, wall, filament, node
uniform float uRingFromPx; // a simulated sprite this wide (target px) or wider is a hollow ring
uniform float uCap;       // the brightest a sprite's centre may be (exposure.js pointPeak)
uniform float uFade;      // the layer's fade times the chunk's arrival fade
out float vRing;
flat out int vSeed;       // the point, for the dither of an 8-bit light buffer` : ''}
out vec3 vLight;
float gWidenMag = 0.0;    // rule H8 for a resolved glow: 5 log10(sprite / point)
${appearance.simulatedBrightness ? 'float lightLevel(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }' : ''}
${appearance.radius || ''}
${appearance.glsl}
void main() {
  vec3 eyeSpace = latticeToEye(aPoint.xyz);
  gl_Position = projectEye(eyeSpace);
  ${n ? `vec4 bin = floor(aAttr * 255.0 + 0.5);
  vec4 value = uAttrMin + bin * uAttrScale;
  bvec4 measured = notEqual(bin, uAttrMissing);` : `vec4 value = vec4(0.0);
  bvec4 measured = bvec4(false);`}
  float px = uPointPx;
  ${appearance.radius ? `// Rule H1: true size, from the physical radius, the depth and the projection.
  float rPx = pointRadiusM(value, measured) / uD / max(gl_Position.w, ${NEAR_D.toExponential()}) * uProj.y * uHalfViewPx;
  px = clamp(2.0 * rPx, uPointPx, uMaxPointPx);
  gWidenMag = 5.0 * log2(px / uPointPx) * ${Math.LOG10E / Math.LOG2E};` : ''}
  bool simulated = ((aPoint.w >> ${CLS_SOURCE_SHIFT}) & ${CLS_SOURCE_MASK}) == ${SOURCE_SIMULATED};
  vec3 light = simulated ? ${rgb(POINT_COLOURS.simulated)} * ${SIMULATED_LIGHT.toFixed(2)}${appearance.simulatedBrightness ? ' * lightLevel(pointLight(aPoint.w, value, measured, eyeSpace))' : ''} : pointLight(aPoint.w, value, measured, eyeSpace);
  float kept = uHole.w > 0.0 && safeLength(eyeSpace - uHole.xyz) < uHole.w ? 0.0 : 1.0;
  ${appearance.photometric ? `// Rule H8: a bright source is a larger dot; a resolved glow keeps its true size (H1) when that is larger.
  px = max(px, uPointPx * apparentSizeScale(max(light.r, max(light.g, light.b))));` : ''}
  // Never ask for a dot larger than the GPU draws: the GLES spec clamps it, but drivers that drop an
  // oversized point instead are a known hazard, and the size rules above (H1, H8) can exceed the limit.
  gl_PointSize = min(px, uMaxPointPx);
  // Rule H5 is for sources of unknown luminosity (the web's census points); a source with a
  // magnitude is already as faint as its distance from the eye makes it (H8), so H5 would count it twice.
  ${web ? `// The kernel: ${KERNEL_OF_SPACING} of the projected spacing of the points drawn, never below a point,
  // never above the cap; light 1/k^2 so the total is conserved (exposure.js kernelPx).
  float w = max(gl_Position.w, ${NEAR_D.toExponential()});
  float spacingPx = uSpacing / w * uProj.y * uHalfViewPx;
  float k = clamp(${KERNEL_OF_SPACING.toFixed(3)} * spacingPx / uPointPx, 1.0, max(uKernelCapPx / uPointPx, 1.0));
  gl_PointSize = min(uPointPx * k, uMaxPointPx);
  // The focal slab (exposure.js slabWeight): full light at the focus's depth, the floor times rule H5 outside.
  float dw = (gl_Position.w - 1.0) / uSlab.x;
  float outside = uSlab.y * backgroundFalloff(gl_Position.w);
  float slab = mix(outside, 1.0, exp(-dw * dw));
  int env = (aPoint.w >> ${CLS_ENV_SHIFT}) & ${CLS_ENV_MASK};
  float envWeight = (aPoint.w & ${CLS_ENV_CLASSIFIED}) != 0 ? uEnvWeight[env] : 1.0;
  vRing = simulated && gl_PointSize >= uRingFromPx ? 1.0 : 0.0;
  vSeed = gl_VertexID;
  // exposure.js pointPeak: uLight is the exposure times the points this one stands for.
  vLight = light * min(uLight * envWeight / (k * k), uCap) * uFade * slab * kept;` : `vLight = light * uLight * ${appearance.photometric ? '1.0' : 'backgroundFalloff(gl_Position.w)'} * kept;`}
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

/**
 * The web's sprite: the same Gaussian for a measured point; for a simulated
 * point wide enough to have a shape (vRing), a hollow ring carrying the same
 * total light, so the fill never takes a measured galaxy's look close up.
 */
export const WEB_POINTS_FRAGMENT = `${FRAGMENT_HEAD}${DITHER_CHUNK}
in vec3 vLight;
in float vRing;
flat in int vSeed;
uniform float uStep;      // the light buffer's step (the rgba8 fallback: 1/255), 0 for half floats
out vec4 outLight;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  // The ring's profile, scaled to the disc's total: the Gaussian exp(-3 r^2) holds pi (1 - e^-3) / 3 over the
  // unit disc, a ring of radius 0.65 and width 0.18 holds about 2 pi 0.65 0.18 sqrt(pi).
  float dr = (sqrt(r2) - 0.65) / 0.18;
  float ring = exp(-dr * dr) * 0.7673;
  vec3 c = vLight * (vRing > 0.5 ? ring : exp(-3.0 * r2));
  // An 8-bit buffer: dithered to its step (exposure.js ditherToStep), the same draw for the three channels.
  outLight = vec4(ditherToStep(c, uStep, ditherUniform(gl_FragCoord.xy, vSeed)), 0.0);
}
`;
