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
in vec3 aPos;     // the unit sphere, +Z the celestial pole
out vec3 vNormal;
void main() {
  vNormal = aPos;
  gl_Position = projectEye(localToEye(aPos));
}
`;

/** Light on the night side: none from the Sun, a trace so the limb still reads against the sky. */
export const NIGHT_LIGHT = 0.03;

export const BODY_FRAGMENT = `${FRAGMENT_HEAD}
in vec3 vNormal;
uniform vec3 uTint;      // linear RGB
uniform vec3 uSunDir;    // unit vector from the body's centre to the Sun, world axes
uniform float uGlow;     // 1 for the Sun (it is the light), 0 for a lit body
out vec4 outColour;
void main() {
  vec3 n = normalize(vNormal);
  float day = max(dot(n, uSunDir), 0.0);
  vec3 lit = uTint * (${NIGHT_LIGHT.toFixed(3)} + (1.0 - ${NIGHT_LIGHT.toFixed(3)}) * day);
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
