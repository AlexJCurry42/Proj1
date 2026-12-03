// Map of the universe: the shell program, for the spheres that bound the
// map (the edge of the observable universe and the afterglow just inside
// it). A shell is light, not a surface: thin, brighter where the line of
// sight grazes it, almost invisible face-on.
//
// Its vertices are an int32 lattice (geometry.js latticeSphere), not a float
// mesh: the camera can focus on a quasar near the edge, with the eye a
// sliver of the radius from the shell, and only the exact path keeps the
// limb steady there.

import { VERTEX_HEAD, FRAGMENT_HEAD, FRAME_CHUNK, LATTICE_CHUNK } from './chunks.js';
import { SPHERE_LATTICE_RADIUS } from '../geometry.js';

export const SHELL_VERTEX = `${VERTEX_HEAD}${FRAME_CHUNK}${LATTICE_CHUNK}
in ivec3 aQ;    // a node of the lattice sphere
out vec3 vPos;  // the same point on the unit sphere

void main() {
  vPos = vec3(aQ) / ${SPHERE_LATTICE_RADIUS}.0;
  gl_Position = projectEye(latticeToEye(aQ));
}
`;

export const SHELL_FRAGMENT = `${FRAGMENT_HEAD}
in vec3 vPos;
uniform vec3 uEyeLocal;   // the eye in the sphere's own units (radius 1)
uniform vec3 uColour;
uniform float uLight;     // after the layer's fades
out vec4 outLight;

void main() {
  vec3 n = normalize(vPos);
  // The path through a thin shell lengthens as the line of sight grazes it
  // (1 / cos of its angle to the normal): a bright limb, a faint face.
  // Clamped so the limb stays finite.
  float mu = abs(dot(n, normalize(uEyeLocal - n)));
  float limb = 1.0 / max(mu, 0.03);
  outLight = vec4(uColour * uLight * limb * limb, 0.0);
}
`;
