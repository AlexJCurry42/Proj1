// Map of the universe: how the stars of the Milky Way's and Andromeda's
// models look (point appearances for layers/points.js; galaxymodel.js has
// the rules). Real stars as stars: measured brightness and colour seen from
// the eye (rule H8). Simulated stars in the simulated colour, with the light
// their magnitude gives times SIMULATED_LIGHT (`simulatedBrightness`), so a
// model's population dims with distance as the real one does.

import { STAR_APPEARANCE } from './points.js';
import { VERTEX_HEAD, FRAGMENT_HEAD, FRAME_CHUNK, LOCAL_CHUNK, DITHER_CHUNK } from './chunks.js';
import { COLOUR_SYSTEMS, SPIRAL, SPIRAL_NORM, BAR_PHI, GALACTOCENTRIC, GLOW, COVER, COVER_BINS, coverBinMag, SPRITE_LIGHT, SIMULATED_DUST_FACE, SIMULATED_DUST_PATH, MEASURED_DIM, MEASURED_FOLLOW, icrsToGalactocentric } from '../galaxymodel.js';
import { MAG_RANGE } from '../handover.js';
import { POINT_PX } from '../exposure.js';
import { CLS_SOURCE_SHIFT, CLS_SOURCE_MASK, SOURCE_SIMULATED } from '../data.js';

/** @param {number} x */
const f = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
/** @param {readonly number[]} v */
const v3 = (v) => `vec3(${v.map(f).join(', ')})`;
const rgbOf = v3;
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

const G_ = GLOW, C_ = GLOW.colour, LA = GLOW.localArm;
const SUN_G = icrsToGalactocentric([0, 0, 0]);
/** The four arms and the Local Arm (galaxymodel.js glowArms, localArm), with a wobble of their centre lines and a width scale. */
const ARMS_GLSL = `
// The arms at radius rr, azimuth phi: their summed light (returned), the ridges' light and the knots' flank, and the
// dust lanes' face-on optical depth. wob: pc to shift the centre lines by; ws: a width scale.
float glowArms(float rr, float phi, float wob, float ws, out float ridge, out float flank, out float dust) {
  float wind = log(rr / ${f(SPIRAL.armStartPc)}) / ${f(Math.tan(PITCH))};
  float arms = 0.0;
  ridge = 0.0; flank = 0.0; dust = 0.0;
${SPIRAL.arms.map(([deg, strength]) => `  {
    float a = phi - ${f(BAR_PHI + deg * Math.PI / 180)} - wind;
    float s = rr * ${f(Math.sin(PITCH))} * (a - 6.283185307 * floor((a + 3.141592654) / 6.283185307)) + wob;
    float w = ${f(G_.armHalfWidthPc)} * ws;
    arms += ${f(strength)} * exp(-0.5 * (s / w) * (s / w));
    ridge += ${f(strength)} * exp(-2.0 * (s / w) * (s / w));
    float o = (s + 0.45 * w) / w;
    flank += ${f(strength)} * exp(-3.0 * o * o);
    float ds = (s - ${f(G_.dustOffsetPc)}) / ${f(G_.dustHalfWidthPc)};
    dust += ${f(G_.dustDepth * strength)} * exp(-0.5 * ds * ds);
  }`).join('\n')}
  {
    // The Local Arm (ILLUSTRATIVE): a short arm through the Sun's azimuth.
    float along = log(rr / ${f(LA.radiusPc)}) / ${f(Math.tan(LA.pitchDeg * Math.PI / 180))};
    float a = phi - ${f(Math.atan2(SUN_G[1], SUN_G[0]))} - along;
    float s = rr * ${f(Math.sin(LA.pitchDeg * Math.PI / 180))} * (a - 6.283185307 * floor((a + 3.141592654) / 6.283185307)) + wob;
    float st = ${f(LA.strength)} * exp(-0.5 * (along / ${f(LA.azimuthSigma)}) * (along / ${f(LA.azimuthSigma)}));
    float w = ${f(G_.armHalfWidthPc * LA.widthShare)} * ws;
    arms += st * exp(-0.5 * (s / w) * (s / w));
    ridge += st * exp(-2.0 * (s / w) * (s / w));
    float o = (s + 0.45 * w) / w;
    flank += st * exp(-3.0 * o * o);
    float ds = (s - ${f(G_.dustOffsetPc * LA.widthShare)}) / ${f(G_.dustHalfWidthPc)};
    dust += ${f(G_.dustDepth)} * st * exp(-0.5 * ds * ds);
  }
  return arms;
}
`;

/**
 * GLSL of galaxymodel.js measuredFollow: the share of its light a measured star keeps, as the view pulls back, where
 * the glow is fainter than at the Sun (the glow's smooth face-on light there against the Sun's, at least
 * MEASURED_FOLLOW.least), so that Gaia's stars sit within the glow's pattern and no finger of them pokes out into a dark
 * gap. follow: 0 near (the stars as they are) to 1 at the Milky Way rung.
 */
const FOLLOW_GLSL = `${ARMS_GLSL}
// galaxymodel.js followEase: the stars take the glow's pattern early in their dimming (a cubic ease out).
float followEase(float follow) { float t = 1.0 - clamp(follow, 0.0, 1.0); return 1.0 - t * t * t; }
float measuredFollow(vec2 g, float follow) {
  if (follow <= 0.0) return 1.0;
  float r = length(g), rr = max(r, 1.0), ridge, flank, dust;
  float ring = smoothstep(${f(0.7 * SPIRAL.armStartPc)}, ${f(1.05 * SPIRAL.armStartPc)}, r);
  float arms = ring * glowArms(rr, atan(g.y, g.x), 0.0, 1.0, ridge, flank, dust);
  float s = exp(-r / ${f(GLOW.discScalePc)}) * (1.0 - smoothstep(${f(GLOW.discEdgePc[0])}, ${f(GLOW.discEdgePc[1])}, r))
    * (${f(GLOW.interArm)} + ${f(GLOW.armGain)} * arms) * exp(-dust * ring);
  return mix(1.0, clamp(s / ${f(MEASURED_FOLLOW.sunLight)}, ${f(MEASURED_FOLLOW.least)}, 1.0), followEase(follow));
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
  glsl: `${STAR_APPEARANCE.glsl.replace('vec3 pointLight(', 'vec3 starLight(')}${SPIRAL_GLSL}${FOLLOW_GLSL}
uniform float uMeasuredDim;   // a measured star's share of its light at galaxy scale (galaxymodel.js measuredStarDim)
uniform float uGalVolume;     // how far the glow's edge-on march takes over (galaxymodel.js glowVolume)
uniform float uSimScreen;     // a simulated star's light on a small screen (galaxymodel.js simulatedScreen)
uniform float uGlowScreen;    // the glow's lift on a short screen (max(1, glowScreen)); 1 on a desktop
// galaxymodel.js simulatedLift: the sparkle is lifted where the glow is (glowScreenAt), not in the core.
float simulatedLift(float r) {
  return (1.0 + (uGlowScreen - 1.0) * smoothstep(${f(GLOW.screenLiftPc[0])}, ${f(GLOW.screenLiftPc[1])}, r)) / uGlowScreen;
}
vec3 pointLight(int cls, vec4 value, bvec4 measured, vec3 eyeSpace) {
  vec3 light = starLight(cls, value, measured, eyeSpace);
  vec3 e = (eyeSpace - vec3(uGalCx, uGalCy, uGalCz)) * (uD / 3.0856775814913673e16);
  vec3 g = vec3(dot(e, ${v3(GALACTOCENTRIC.x)}), dot(e, ${v3(GALACTOCENTRIC.y)}), dot(e, ${v3(GALACTOCENTRIC.z)}));
  // A measured star: dimmed at galaxy scale, and more where the glow is faint (follow: 0 at full light, 1 at the most dimmed).
  if (((cls >> ${CLS_SOURCE_SHIFT}) & ${CLS_SOURCE_MASK}) != ${SOURCE_SIMULATED})
    return light * uMeasuredDim * measuredFollow(g.xy, (1.0 - uMeasuredDim) / ${f(1 - MEASURED_DIM.light)});
  // Seen edge-on, a simulated star is seen through the glow's dust (ILLUSTRATIVE, galaxymodel.js simulatedDust): the dust
  // between it and the eye, a layer GLOW.dustHeightPc thick, along a path as long as the view is grazing.
  vec3 v = normalize(vec3(dot(eyeSpace, ${v3(GALACTOCENTRIC.x)}), dot(eyeSpace, ${v3(GALACTOCENTRIC.y)}), dot(eyeSpace, ${v3(GALACTOCENTRIC.z)})));
  float sinE = abs(v.z), edge = uGalVolume * (1.0 - smoothstep(${f(GLOW.edgeOn[0])}, ${f(GLOW.edgeOn[1])}, sinE));
  float k = exp(-abs(g.z) / ${f(GLOW.dustHeightPc)}), away = g.z * v.z < 0.0 ? 1.0 : 0.0;   // towards the eye is -v
  float tau = ${f(SIMULATED_DUST_FACE)} * exp(-length(g.xy) / ${f(GLOW.mottleScalePc)}) * 0.5 * mix(2.0 - k, k, away) / max(sinE, ${f(1 / SIMULATED_DUST_PATH)});
  return light * uSimScreen * simulatedLift(length(g.xy)) * spiralWeight(g) * mix(vec3(1.0), exp(-tau * vec3(1.0, 1.15, 1.35)), edge);
}
`
});

/**
 * The Milky Way's glow (galaxymodel.js GLOW, ILLUSTRATIVE): a slab about the
 * Galactic plane, its corners aPos (-1..1) along the Galactocentric x, y and z
 * axes (z scaled to GLOW.slabHalfPc), drawn through the body-local path
 * (bindLocal: origin the centre, unit GLOW.halfSizePc). The layer draws its
 * far faces only (front faces culled), so each pixel is shaded once whether
 * the eye is outside the slab or in it.
 */
export const GLOW_VERTEX = `${VERTEX_HEAD}${FRAME_CHUNK}${LOCAL_CHUNK}
in vec3 aPos;
out vec3 vP;              // Galactocentric pc, on the slab's far face
void main() {
  vP = aPos * vec3(${f(GLOW.halfSizePc)}, ${f(GLOW.halfSizePc)}, ${f(GLOW.slabHalfPc)});
  gl_Position = projectEye(localToEye(aPos.x * ${v3(GALACTOCENTRIC.x)} + aPos.y * ${v3(GALACTOCENTRIC.y)} + aPos.z * ${f(GLOW.slabHalfPc / GLOW.halfSizePc)} * ${v3(GALACTOCENTRIC.z)}));
}
`;

/** The slab's 36 corners (12 triangles), each face wound counter-clockwise seen from outside. */
export const GLOW_BOX = (() => {
  /** @type {number[]} */ const out = [];
  for (let k = 0; k < 3; k++) for (const s of [-1, 1]) {
    const a = (k + 1) % 3, b = (k + 2) % 3;
    const corner = (/** @type {number} */ u, /** @type {number} */ v) => { const p = [0, 0, 0]; p[k] = s; p[a] = u; p[b] = v; return p; };
    // (a, b, k) is a right-handed cycle: a x b = k, so (u, v) counter-clockwise faces +k; flip for -k.
    const quad = s > 0 ? [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]] : [[-1, -1], [1, 1], [1, -1], [-1, -1], [-1, 1], [1, 1]];
    for (const [u, v] of quad) out.push(...corner(u, v));
  }
  return Float32Array.from(out);
})();

/**
 * GLSL: the light the measured stars add per CSS px^2 at a plane point (galaxymodel.js measuredLight), from the grid
 * (coverTextures) and rule H8. The glow subtracts it, so where the stars are the mean light and colour stay the glow's.
 */
export const MEASURED_LIGHT_GLSL = `
uniform sampler2D uCover0, uCover1, uCover2;   // counts by absolute G (galaxymodel.js coverTextures)
uniform sampler2D uCoverColour;                // their mean colour
uniform float uStarLimit;   // magLimit(d) (handover.js), as the stars' layer has it
uniform float uStarDim;     // the stars' share of their light (measuredStarDim) times the model's fade, times the probe
uniform float uFocalCss;    // the projection's focal length, CSS px
uniform float uStarFollow;  // how far the stars follow the glow's pattern (galaxymodel.js measuredFollow)
float starDotEnergy(float l) { float q = 1.0 + 2.0 * l * l; return l * q * q; }
vec3 measuredLight(vec2 g, vec3 eye, float cosView) {
  vec2 uv = (g - uSunG) / ${f(2 * COVER.halfSizePc)} + 0.5;
  if (uStarDim <= 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec3(0.0);
  vec4 c[3];
  c[0] = texture(uCover0, uv); c[1] = texture(uCover1, uv); c[2] = texture(uCover2, uv);
  float dist = max(length(vec3(g, 0.0) - eye), 10.0), dim = uStarDim * measuredFollow(g, uStarFollow);
  float lim = uStarLimit - 5.0 * log2(dist / 10.0) * ${f(1 / Math.log2(10))};
  float s = 0.0;
${Array.from({ length: COVER_BINS }, (_, b) => `  s += c[${b >> 2}].${'xyzw'[b & 3]} * starDotEnergy(dim * clamp((lim - ${f(coverBinMag(b))}) / ${f(MAG_RANGE)}, 0.0, 1.0));`).join('\n')}
  float px = uFocalCss / dist;          // CSS px per pc at the cell
  return texture(uCoverColour, uv).rgb * ${f(SPRITE_LIGHT * POINT_PX * POINT_PX / (2 * COVER.halfSizePc / COVER.cells) ** 2)} * s
    / (px * px * max(cosView, ${f(1 / G_.pathMax)}));
}
`;


/**
 * The glow's light (galaxymodel.js glowArms, glowBar, glowDisc and glowColour, with noise, knots, the bulge through its
 * depth, the halo, the edge-on march and the measured stars' light given way to). Bounded: four arms and the Local Arm,
 * four 4-octave noises and three hashes a pixel seen from above; GLOW.marchMax samples of the same arms (no noise)
 * seen edge-on; twelve magnitude bins and four texture reads where the measured stars are. Written to the screen's light
 * pass (added), dithered to the 8-bit step so its gradients do not band.
 */
export const GLOW_FRAGMENT = `${FRAGMENT_HEAD}${DITHER_CHUNK}
in vec3 vP;
uniform vec3 uEyeG;       // the eye, Galactocentric pc
uniform vec2 uSunG;       // the Sun, Galactocentric pc (the grid's centre)
uniform float uLight;     // GLOW.gain times the model's fade and the exposure (glowExposure; its screen part only where <= 1)
uniform float uScreen;    // a short screen's lift (glowScreen where > 1, else 1; galaxymodel.js glowScreenAt)
uniform float uTakeover;  // how much of the measured stars' light the glow gives way to (1; the suite's probe sets 0)
uniform float uVolume;    // how far the edge-on march may take over (glowVolume)
uniform int uSteps;       // the march's samples (glowDetail)
uniform vec2 uDetail;     // x: knots drawn, y: the dust's fine detail drawn (glowDetail)
out vec4 outLight;
${FOLLOW_GLSL}
${MEASURED_LIGHT_GLSL}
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
// The disc's colour (galaxymodel.js glowColour): old light between the arms, the arms' light, young light on the ridges.
vec3 discColour(float r, float arms, float ridge) {
  float outer = smoothstep(${f(G_.outerFromPc[0])}, ${f(G_.outerFromPc[1])}, r);
  vec3 c = mix(mix(${rgbOf(C_.interInner)}, ${rgbOf(C_.interOuter)}, outer), mix(${rgbOf(C_.armInner)}, ${rgbOf(C_.armOuter)}, outer), min(1.0, 2.0 * arms));
  return mix(c, ${rgbOf(C_.young)}, 0.5 * min(1.0, ridge) * (1.0 - 0.5 * outer));
}
// The bar and the lens about it, warm (surface light face-on, before the gain).
vec3 barLight(vec2 g, float r, float ring, float clump) {
  float u = (g.x * ${f(Math.cos(BAR_PHI))} + g.y * ${f(Math.sin(BAR_PHI))}) / ${f(SPIRAL.barHalfLengthPc)};
  float v = (-g.x * ${f(Math.sin(BAR_PHI))} + g.y * ${f(Math.cos(BAR_PHI))}) / ${f(SPIRAL.barHalfWidthPc)};
  return ${rgbOf(C_.lens)} * ${f(G_.lensLight)} * (1.0 - ring) * exp(-r / ${f(G_.lensScalePc)}) * (0.75 + 0.5 * clump)
    + ${rgbOf(C_.bar)} * ${f(G_.barLight)} * exp(-0.5 * (u * u * u * u + v * v)) * (0.8 + 0.4 * clump);
}

void main() {
  vec3 E = uEyeG, P = vP;
  float tFar = length(P - E);
  vec3 D = (P - E) / tFar;
  float az = abs(D.z);
  float edge = uVolume * (1.0 - smoothstep(${f(G_.edgeOn[0])}, ${f(G_.edgeOn[1])}, az));
  vec3 light = vec3(0.0), give = vec3(0.0);
  // ---- From above: the plane's picture where the ray crosses it ----
  float tz = az > 1e-6 ? -E.z / D.z : -1.0;
  vec2 g = E.xy + tz * D.xy;
  if (edge < 1.0 && tz > 0.0 && tz <= tFar + 1.0 && max(abs(g.x), abs(g.y)) < ${f(G_.halfSizePc)}) {
    float r = length(g), rr = max(r, 1.0), phi = atan(g.y, g.x);
    vec2 q = g * 0.001;                                   // kpc
    float path = min(1.0 / max(az, 1e-3), ${f(G_.pathMax)});
    float wobble = glowFbm(q * 0.9) - 0.5, clump = glowFbm(q * 2.7 + 5.0);
    float ridge, flank, dust;
    float arms = glowArms(rr, phi, ${f(2 * G_.wobblePc)} * wobble, 0.75 + 0.5 * clump, ridge, flank, dust);
    float ring = smoothstep(${f(0.7 * SPIRAL.armStartPc)}, ${f(1.05 * SPIRAL.armStartPc)}, r);
    // The edge: tapered, its start ragged.
    float taper = 1.0 - smoothstep(${f(G_.discEdgePc[0])}, ${f(G_.discEdgePc[1])}, r + ${f(G_.edgeRaggedPc)} * (glowFbm(q * 0.6 + 23.0) - 0.5));
    arms *= ring; ridge *= ring; flank *= ring;
    // Lanes broken into filaments, and a fine dust that mottles the inner disc (the detail goes first under the governor).
    float fil = mix(0.8, 0.35 + 1.3 * smoothstep(0.35, 0.75, glowFbm(q * 4.3 + 11.0)), uDetail.y);
    float mottle = mix(0.5, glowFbm(q * 6.1 + 3.0), uDetail.y);
    float tau = dust * ring * fil + ${f(G_.mottleDepth)} * mottle * exp(-r / ${f(G_.mottleScalePc)});
    float disc = exp(-r / ${f(G_.discScalePc)}) * taper * (${f(G_.interArm)} + ${f(G_.armGain)} * arms * (0.45 + 1.1 * clump));
    vec3 face = disc * discColour(r, arms, ridge) + barLight(g, r, ring, clump);
    // Dust absorbs, and reddens what it lets through.
    face *= path * exp(-tau * path * ${rgbOf(C_.reddening)});
    // Pink star-forming knots strung along the arms' outer flanks, each in a faint pink haze.
    if (uDetail.x > 0.5) {
      // One knot at most in each cell, its middle in the cell's inner part, round: its light ends before the cell's edge.
      vec2 kc = floor(g / ${f(G_.knotCellPc)}), kf = 0.3 + 0.4 * vec2(glowHash(kc + 31.0), glowHash(kc + 77.0));
      vec2 kp = (kc + kf) * ${f(G_.knotCellPc)} - g;
      float room = ${f(G_.knotCellPc)} * min(min(kf.x, kf.y), min(1.0 - kf.x, 1.0 - kf.y));
      float kr = ${f(G_.knotRadiusPc[0])} + ${f(G_.knotRadiusPc[1] - G_.knotRadiusPc[0])} * glowHash(kc + 13.0);
      float kl = length(kp), kd = kl * kl / (kr * kr);
      float knot = step(glowHash(kc), ${f(G_.knotShare)}) * smoothstep(0.35, 0.7, clump) * (0.3 + 0.7 * glowHash(kc + 5.0))
        * (exp(-0.5 * kd) + ${f(G_.knotHaze)} * exp(-0.125 * kd)) * (1.0 - smoothstep(0.55 * room, room, kl)) * min(flank, 1.0) * taper;
      face += ${rgbOf(C_.knot)} * ${f(G_.knotLight)} * knot * exp(-r / ${f(G_.knotScalePc)});
    }
    // A faint blue halo.
    face += ${rgbOf(C_.halo)} * ${f(G_.haloLight)} * exp(-r / ${f(G_.haloScalePc)}) * (1.0 - smoothstep(${f(G_.haloEdgePc[0])}, ${f(G_.haloEdgePc[1])}, r));
    light += (1.0 - edge) * face;
    // Where Gaia's stars are measured, the glow gives way to the light they add.
    give = (1.0 - edge) * uTakeover * measuredLight(g, E, az);
  }
  // ---- Edge-on: marched through the slab (thin and thick disc, dust in a thinner layer) ----
  vec3 trans = vec3(1.0);
  if (edge > 0.0) {
    // The ray's stretch inside the slab, within the disc's radius, before the far face.
    float t0 = 0.0, t1 = tFar;
    if (az > 1e-6) {
      float ta = (-${f(G_.slabHalfPc)} - E.z) / D.z, tb = (${f(G_.slabHalfPc)} - E.z) / D.z;
      t0 = max(t0, min(ta, tb)); t1 = min(t1, max(ta, tb));
    }
    float R = ${f(G_.discEdgePc[1])}, bq = dot(E.xy, D.xy), aq = max(dot(D.xy, D.xy), 1e-9), cq = dot(E.xy, E.xy) - R * R;
    float disc = bq * bq - aq * cq;
    if (disc > 0.0) { float sq = sqrt(disc); t0 = max(t0, (-bq - sq) / aq); t1 = min(t1, (-bq + sq) / aq); } else t1 = t0;
    vec3 vol = vec3(0.0);
    if (t1 > t0) {
      // Half the samples on each side of the ray's point nearest the plane, packed towards it (cubically), front to back.
      float tc = az > 1e-6 ? clamp(-E.z / D.z, t0, t1) : 0.5 * (t0 + t1);
      float half_ = float(uSteps / 2), jit = ditherUniform(gl_FragCoord.xy, 7);
      for (int i = 0; i < ${G_.marchMax}; i++) {
        if (i >= 2 * (uSteps / 2)) break;
        bool front = float(i) < half_;
        float u = front ? 1.0 - (float(i) + jit) / half_ : (float(i) - half_ + jit) / half_;
        float span = front ? tc - t0 : t1 - tc;
        float dt = span * 3.0 * u * u / half_;
        vec3 p = E + D * (front ? tc - span * u * u * u : tc + span * u * u * u);
        float r = length(p.xy), z = abs(p.z);
        // Seen edge-on the arms overlap along the line of sight: their light and dust as their mean round the disc
        // (no arm structure to alias between samples).
        float ring = smoothstep(${f(0.7 * SPIRAL.armStartPc)}, ${f(1.05 * SPIRAL.armStartPc)}, r);
        float taper = 1.0 - smoothstep(${f(G_.discEdgePc[0])}, ${f(G_.discEdgePc[1])}, r);
        float sigma = exp(-r / ${f(G_.discScalePc)}) * taper * (${f(G_.interArm)} + ${f(G_.armGain * G_.edgeOnArms)} * ring);
        vec3 surf = sigma * discColour(r, ${f(G_.edgeOnArms)} * ring, ${f(G_.edgeOnArms)} * ring) + barLight(p.xy, r, ring, 0.5);
        float rho = ${f(1 - G_.thickShare)} * exp(-z / ${f(G_.thinHeightPc)}) / ${f(2 * G_.thinHeightPc)}
          + ${f(G_.thickShare)} * exp(-z / ${f(G_.thickHeightPc)}) / ${f(2 * G_.thickHeightPc)};
        float tau = (${f(G_.edgeOnLaneDust)} * ring + ${f(G_.diffuseDust)}) * exp(-r / ${f(G_.mottleScalePc)}) * exp(-z / ${f(G_.dustHeightPc)}) / ${f(2 * G_.dustHeightPc)};
        vec3 att = exp(-tau * dt * ${rgbOf(C_.reddening)});
        vol += trans * surf * rho * dt * (1.0 - att) / max(tau * dt * ${rgbOf(C_.reddening)}, vec3(1e-6));
        trans *= att;
      }
    }
    light += edge * ${f(G_.edgeOnGain)} * vol;
  }
  // ---- The bulge and core: a flattened Gaussian integrated along the line of sight (relative to face-on through the centre),
  // seen through half the dust in front of it when the march ran ----
  vec3 C = vec3(-E.xy, -E.z / ${f(G_.bulgeFlat)}), Ds = vec3(D.xy, D.z / ${f(G_.bulgeFlat)});
  float dd = dot(Ds, Ds);
  vec3 off = C - Ds * (dot(C, Ds) / dd);
  float b2 = dot(off, off), norm = 1.0 / (sqrt(dd) * ${f(G_.bulgeFlat)});
  float bulge = norm * (${f(G_.coreLight)} * exp(-0.5 * b2 / ${f(G_.coreSigmaPc ** 2)}) + ${f(G_.bulgeLight)} * exp(-0.5 * b2 / ${f(G_.bulgeSigmaPc ** 2)}));
  light += bulge * mix(${rgbOf(C_.bulge)}, ${rgbOf(C_.core)}, exp(-0.5 * b2 / ${f(G_.coreSigmaPc ** 2)})) * mix(vec3(1.0), sqrt(trans), edge);
  // A short screen's lift (galaxymodel.js glowScreenAt): none in the core, the whole lift in the disc beyond, by the
  // ray's closest approach to the centre (face-on, the plane point's radius; continuous from ray to ray, so no seam).
  // Then a soft shoulder: light past the screen's white keeps its colour and structure instead of clipping flat
  // (compressed by its brightest channel, so the hue is kept; only the brightest core whitens); then the measured stars'
  // own light is given way to.
  float rClose = length(E + D * max(dot(-E, D), 0.0));
  vec3 lit = light * uLight * (1.0 + (uScreen - 1.0) * smoothstep(${f(G_.screenLiftPc[0])}, ${f(G_.screenLiftPc[1])}, rClose));
  float top = max(max(lit.r, lit.g), max(lit.b, 1e-6));
  vec3 glow = mix(lit * (1.0 - exp(-top)) / top, 1.0 - exp(-lit), smoothstep(${f(G_.whiteFrom[0])}, ${f(G_.whiteFrom[1])}, top));
  vec3 screen = max(glow - give, 0.0);
  // Where the measured stars crowd past the glow (galaxymodel.js measuredCrowding), the share of the light drawn here
  // before the glow that is kept (the layer blends the screen by this alpha): the glow's light over theirs.
  float glowL = dot(glow, vec3(0.2126, 0.7152, 0.0722)), giveL = dot(give, vec3(0.2126, 0.7152, 0.0722));
  float follow = followEase(uStarFollow);
  float keep = giveL > glowL ? 1.0 - follow + follow * glowL / giveL : 1.0;
  outLight = vec4(ditherToStep(screen, 1.0 / 255.0, ditherUniform(gl_FragCoord.xy, 0)), keep);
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
