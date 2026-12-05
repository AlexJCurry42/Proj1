// Map of the universe: the programs for solid bodies and orbit guides.
//
// A body is a unit sphere local to its own centre (LOCAL_CHUNK), drawn at
// its true radius (rule H1) in the opaque pass, where it writes depth, so it
// hides what lies behind it. Its day side faces the real Sun: the direction
// to the Sun from the body's centre at the app clock is a uniform. The Sun
// itself glows (no lighting).
//
// An orbit is a closed polyline on an int32 lattice about the Sun
// (LATTICE_CHUNK): the exact path, so it stays on the body even close up.

import { VERTEX_HEAD, FRAGMENT_HEAD, FRAME_CHUNK, LATTICE_CHUNK, LOCAL_CHUNK } from './chunks.js';

export const BODY_VERTEX = `${VERTEX_HEAD}${FRAME_CHUNK}${LOCAL_CHUNK}
in vec3 aPos;          // the unit sphere in the body's own frame (+X longitude 0, +Y 90 E, +Z its north)
uniform mat3 uBodyRot; // body frame -> world axes (Earth: turned by sidereal time; the Moon: longitude 0 toward Earth)
uniform vec3 uShape;   // (1, 1, c / a): the spheroid in units of its equatorial radius a
out vec3 vNormal;      // world axes, for the light
out vec3 vBody;        // body frame, for the picture
out vec3 vSurface;     // body frame, units of a, for the rings' shadow
void main() {
  vec3 s = aPos * uShape;
  vec3 p = uBodyRot * s;
  vNormal = uBodyRot * (aPos / uShape);
  vBody = aPos;
  vSurface = s;
  gl_Position = projectEye(localToEye(p));
}
`;

/** Light on the night side: none from the Sun, a trace so the limb still reads against the sky. */
export const NIGHT_LIGHT = 0.03;

export const BODY_FRAGMENT = `${FRAGMENT_HEAD}
in vec3 vNormal;
uniform vec3 uTint;      // linear RGB
uniform vec3 uSunDir;    // unit vector from the body's centre to the Sun, world axes
uniform float uGlow;     // 1 for the Sun (it is the light), 0 for a lit body
uniform sampler2D uMap;  // the body's picture, equirectangular, centred on longitude 0, top row north
uniform float uMapped;   // 1 when the picture is there, else the tint
uniform mat3 uBodyRot;   // body frame -> world axes
uniform float uRings;    // 1 for Saturn: the rings' shadow falls on it
uniform sampler2D uRingProfile;  // the rings' profile (layers/rings.js RING_PROFILE_FORMAT)
uniform vec2 uRingRange;         // its inner and outer radius, units of a
in vec3 vBody;
in vec3 vSurface;
out vec4 outColour;
const float PI = 3.14159265;
// Longitude and latitude from the body-frame normal, per fragment. Where
// longitude wraps (180 degrees) the screen derivative of u jumps by 1, which
// would pick the smallest mip and draw a line: the derivative is taken from
// whichever of u and u shifted half a turn is continuous there.
vec3 picture() {
  vec3 b = normalize(vBody);
  float u = atan(b.y, b.x) / (2.0 * PI) + 0.5;
  float v = 0.5 - asin(clamp(b.z, -1.0, 1.0)) / PI;
  float w = fract(u + 0.5);
  vec2 dx = vec2(abs(dFdx(u)) < abs(dFdx(w)) ? dFdx(u) : dFdx(w), dFdx(v));
  vec2 dy = vec2(abs(dFdy(u)) < abs(dFdy(w)) ? dFdy(u) : dFdy(w), dFdy(v));
  return textureGrad(uMap, vec2(u, v), dx, dy).rgb;
}
// Sunlight let through the rings to this point of the globe (1 where its ray toward the Sun misses them).
float ringShadow() {
  vec3 s = transpose(uBodyRot) * uSunDir;
  float t = -vSurface.z / (abs(s.z) > 1e-5 ? s.z : 1e-5);
  float u = (length(vSurface.xy + t * s.xy) - uRingRange.x) / (uRingRange.y - uRingRange.x);
  // The footprint of this pixel on the ring plane picks the profile's mip level: a soft, unaliased shadow.
  vec4 prof = textureGrad(uRingProfile, vec2(u, 0.5), vec2(dFdx(u), 0.0), vec2(dFdy(u), 0.0));
  float tau = -log(max(1.0 - prof.a, 1.0 / 255.0));
  return t > 0.0 && u >= 0.0 && u <= 1.0 ? exp(-tau / max(abs(s.z), 1e-3)) : 1.0;
}
void main() {
  vec3 n = normalize(vNormal);
  float day = max(dot(n, uSunDir), 0.0);
  if (uRings > 0.5) day *= ringShadow();
  vec3 surface = uMapped > 0.5 ? picture() : uTint;
  vec3 lit = surface * (${NIGHT_LIGHT.toFixed(3)} + (1.0 - ${NIGHT_LIGHT.toFixed(3)}) * day);
  outColour = vec4(mix(lit, uTint, uGlow), 1.0);
}
`;

export const ORBIT_VERTEX = `${VERTEX_HEAD}${FRAME_CHUNK}${LATTICE_CHUNK}
in ivec3 aQ;
void main() {
  gl_Position = projectEye(latticeToEye(aQ));
}
`;

export const ORBIT_FRAGMENT = `${FRAGMENT_HEAD}
uniform vec4 uColour;    // straight alpha
out vec4 outColour;
void main() { outColour = uColour; }
`;
