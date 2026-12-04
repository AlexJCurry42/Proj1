// Map of the universe: the shared GLSL every program is built from. This is
// the heart of the engine's precision (ENGINE-DESIGN.md 2.1 to 2.3):
//
//  * Nothing here, and nothing in any layer, takes a world coordinate. A
//    vertex is either a point of an INTEGER LATTICE or a point of a small
//    mesh LOCAL to its own body. Both are turned straight into "eye space":
//    the vector from the eye, in units of d (the camera's distance to its
//    focus), along the world axes. Near whatever is being looked at those
//    numbers are of order 1, where float32 is at its finest.
//  * For a lattice the eye's own cell is subtracted from each point AS
//    INTEGERS, which is exact. Only then does anything become a float, so
//    the rounding that follows is relative to the point's distance from the
//    eye, at any zoom and any distance from Earth.
//  * Depth is ordinary perspective depth on those d-unit coordinates, with
//    the near plane at NEAR_D and no far plane. The focus is always at depth
//    1, so the depth buffer sees the same range at every scale.
//
// A vertex shader is: VERTEX_HEAD + FRAME_CHUNK + (LATTICE_CHUNK or
// LOCAL_CHUNK) + its own main(), ending in
//     gl_Position = projectEye(latticeToEye(aPoint.xyz));    // or localToEye(aPos)
// The uniforms are set by the renderer's bindFrame / bindLattice /
// bindLocal (gl.js) from the frame state; a layer never computes them.

import { NEAR_D } from '../camera.js';
import { BACKGROUND_FROM_D, MAG_RANGE, BRIGHT_SIZE_GAIN } from '../handover.js';

// GLSL ES has no implicit int-to-float conversion: a float literal needs its point.
/** @param {number} x */
const float = (x) => (Number.isInteger(x) ? `${x}.0` : String(x));

export const VERTEX_HEAD = `#version 300 es
precision highp float;
precision highp int;
`;

export const FRAGMENT_HEAD = `#version 300 es
precision highp float;
`;

/**
 * The dither of a write to an 8-bit light buffer (exposure.js ditherToStep):
 * a uniform draw on [0, 1) hashed from the pixel and a seed (the point, so
 * sprites that overlap draw apart), and the rounding it drives.
 */
export const DITHER_CHUNK = `
// Interleaved gradient noise, shifted per seed. In floats: WebKit's GL returned 0 for every pixel
// from an integer (uint multiply and shift) hash, which left the 8-bit buffer undithered there.
float ditherUniform(vec2 fragCoord, int seed) {
  int s = seed & 0xffff;
  vec2 q = floor(fragCoord) + vec2(float(s % 509) * 5.588238, float((s / 509) % 131) * 7.123457);
  return fract(52.9829189 * fract(dot(q, vec2(0.06711056, 0.00583715))));
}
vec3 ditherToStep(vec3 v, float step, float u) {
  return step > 0.0 ? floor(v / step + u) * step : v;
}
`;

/** Rotation into camera axes, projection, the depth convention, and rule H5. */
export const FRAME_CHUNK = `
uniform mat3 uRot;    // world axes -> camera axes (rows: right, up, -forward)
uniform vec2 uProj;   // fx, fy
uniform float uD;     // d in metres, for rules that need a true distance (a star's apparent brightness)

// Eye space (world axes, units of d) to clip space. w is the depth in units
// of d; z is standard perspective depth with the near plane at ${float(NEAR_D)} d and
// the far plane at infinity: z/w = 1 - 2 near/w.
vec4 projectEye(vec3 eyeSpace) {
  vec3 c = uRot * eyeSpace;
  float w = -c.z;
  return vec4(c.x * uProj.x, c.y * uProj.y, w - ${float(2 * NEAR_D)}, w);
}

// Rule H5: light from a point more than ${float(BACKGROUND_FROM_D)} d away falls off as 1/depth,
// so a near view is not painted over by everything behind it.
float backgroundFalloff(float w) {
  return min(1.0, ${float(BACKGROUND_FROM_D)} / max(w, ${float(NEAR_D)}));
}

// Rule H8 (handover.js apparentLight): the camera's limiting magnitude for
// this frame is uMagLimit (magLimit(d)); a source is 0 at the limit and full
// ${float(MAG_RANGE)} magnitudes brighter.
uniform float uMagLimit;
uniform float uLogDOver10pc;   // log10(d / 10 pc)

// |v| without overflow: eye-space vectors reach 1e20, whose square float32 cannot hold.
float safeLength(vec3 v) {
  float s = max(max(abs(v.x), abs(v.y)), abs(v.z));
  return s > 0.0 ? s * length(v / s) : 0.0;
}

// Apparent magnitude of absolute magnitude absMag at eyeSpace (units of d from the eye).
float apparentMagnitude(float absMag, vec3 eyeSpace) {
  // log10(r / 10 pc) = log2(|eyeSpace|) / log2(10) + log10(d / 10 pc), so nothing large is ever formed.
  return absMag + 5.0 * (log2(max(safeLength(eyeSpace), 1e-30)) * ${(1 / Math.log2(10)).toFixed(9)} + uLogDOver10pc);
}

float apparentLight(float mag) {
  return clamp((uMagLimit - mag) / ${float(MAG_RANGE)}, 0.0, 1.0);
}

// Rule H8 (handover.js apparentSizeScale): brighter sources are larger dots.
float apparentSizeScale(float light) {
  float l = clamp(light, 0.0, 1.0);
  return 1.0 + ${float(BRIGHT_SIZE_GAIN)} * l * l;
}
`;

/**
 * Integer lattices: int16 from data files, int32 for positions the engine
 * computes. One path serves both (the attribute is an ivec, fed by
 * vertexAttribIPointer with SHORT or INT).
 */
export const LATTICE_CHUNK = `
uniform ivec3 uEyeCell;     // the lattice node nearest the eye
uniform vec3 uEyeFrac;      // the eye's offset from that node, in lattice steps (within +-0.5)
uniform float uStepOverD;   // lattice step / d

// q - cell, exactly. Subtracting whole int32 values could overflow when a
// point and the eye are at opposite ends of an int32 lattice, so the two
// 16-bit halves are subtracted separately (each difference fits easily) and
// recombined in float: hi * 65536 is exact, and the one rounding left is
// relative to the result. Whenever |q - cell| < 2^24 the result is exact.
// Then uEyeFrac: because the cell is the NEAREST node, |frac| <= |q - cell -
// frac| on every axis, so frac's own float32 rounding is relative to the
// point's offset too. Every rounding in latticeToEye is therefore relative
// to the point's distance from the eye (ENGINE-CONTRACTS.md 3.1).
vec3 latticeDelta(ivec3 q, ivec3 cell) {
  ivec3 hi = (q >> 16) - (cell >> 16);
  ivec3 lo = (q & 0xFFFF) - (cell & 0xFFFF);
  return vec3(hi) * 65536.0 + vec3(lo);
}

vec3 latticeToEye(ivec3 q) {
  return (latticeDelta(q, uEyeCell) - uEyeFrac) * uStepOverD;
}
`;

/**
 * Body-local shapes: a unit sphere, a ring, a unit circle. The ONLY float
 * positions the engine allows, because they are local to their own centre
 * and of order 1.
 */
export const LOCAL_CHUNK = `
uniform vec3 uT;    // (the shape's origin - eye) / d, computed in float64
uniform float uS;   // the shape's unit / d

vec3 localToEye(vec3 p) {
  return uT + uS * p;
}
`;
