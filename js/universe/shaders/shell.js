// Map of the universe: the shell program, for the spheres that bound the
// map (the edge of the observable universe and the afterglow just inside
// it). A shell is light, not a surface: thin, brighter where the line of
// sight grazes it, almost invisible face-on.

import { VERTEX_HEAD, FRAGMENT_HEAD, FRAME_CHUNK, LOCAL_CHUNK } from './chunks.js';

export const SHELL_VERTEX = `${VERTEX_HEAD}${FRAME_CHUNK}${LOCAL_CHUNK}
in vec3 aPos;   // unit sphere
out vec3 vPos;

void main() {
  vPos = aPos;
  gl_Position = projectEye(localToEye(aPos));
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
