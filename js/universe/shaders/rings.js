// Map of the universe: the program for Saturn's rings.
//
// The rings are a flat annulus in Saturn's equator plane, a mesh local to
// Saturn's centre (LOCAL_CHUNK) in units of its equatorial radius a, turned
// into the world by Saturn's body frame (uBodyRot, +Z its spin pole). They
// are drawn in the blended "lines" pass: depth tested against the globe the
// opaque pass wrote, never written, so the globe hides the far side of the
// rings and the near side covers the globe, from any side.
//
// Everything per fragment is in Saturn's body frame, in units of a:
//  * the radial profile (layers/rings.js: colour and normal opacity across
//    radius), sampled with explicit derivatives of the radial coordinate, so
//    its mipmaps filter it by the pixel's footprint: no banding or shimmer
//    far away, and the widest footprint wins when the rings are seen edge-on;
//  * light by single scattering in a layer of particles of normal optical
//    depth tau (Chandrasekhar's classical solution): on the side the Sun
//    shines on, diffuse reflection mu0/(mu0+mu) (1 - exp(-tau(1/mu0+1/mu)));
//    on the other side, diffuse transmission mu0/(mu0-mu) (exp(-tau/mu0) -
//    exp(-tau/mu)), which is dimmer and brightest where the rings are thin.
//    Both go to zero as the Sun reaches the ring plane, and the annulus
//    itself narrows to a line as the eye does: the rings vanish edge-on;
//  * how much they hide of what is behind them, 1 - exp(-tau/|mu|), as
//    premultiplied alpha (the layer sets the blend for it and restores it);
//  * Saturn's shadow: a ray from the ring point toward the Sun against the
//    oblate spheroid x^2 + y^2 + (z a/c)^2 = a^2, softened by the Sun's own
//    angular radius (the penumbra) or the pixel's footprint, whichever is
//    wider. The same test is in layers/rings.js (shadowLight) for the tests.

import { VERTEX_HEAD, FRAGMENT_HEAD, FRAME_CHUNK, LOCAL_CHUNK } from './chunks.js';
import { NIGHT_LIGHT } from './bodies.js';

export const RING_VERTEX = `${VERTEX_HEAD}${FRAME_CHUNK}${LOCAL_CHUNK}
in vec2 aPos;          // the ring plane in Saturn's body frame, units of a
uniform mat3 uBodyRot; // body frame -> world axes
out vec2 vPlane;
void main() {
  vPlane = aPos;
  gl_Position = projectEye(localToEye(uBodyRot * vec3(aPos, 0.0)));
}
`;

export const RING_FRAGMENT = `${FRAGMENT_HEAD}
in vec2 vPlane;
uniform sampler2D uProfile;  // width x 1: rgb colour, a = 1 - exp(-tau) at normal incidence
uniform vec2 uRange;         // the profile's inner and outer radius, units of a
uniform vec3 uSunBody;       // unit vector toward the Sun, body frame
uniform vec3 uEyeBody;       // the eye, body frame, units of a
uniform float uFlat;         // c / a
uniform float uSunAngle;     // the Sun's angular radius seen from Saturn, radians
out vec4 outColour;

// Light reaching a ring point (x, y, 0) from the Sun past the oblate globe: 1 lit, 0 in the shadow.
// In coordinates where z is stretched by a/c the spheroid is the unit sphere and the ray stays straight.
float shadowLight(vec2 p, vec3 s) {
  vec3 sp = vec3(s.xy, s.z / uFlat);
  float ss = dot(sp, sp);
  float b = dot(p, sp.xy);
  float t = -b / ss;                                   // along the ray to its closest approach (a, real units)
  float miss = sqrt(max(dot(p, p) - b * b / ss, 0.0)); // closest approach to the centre, stretched units
  float w = max(t * uSunAngle, fwidth(miss)) + 1e-5;   // the penumbra, or the pixel, whichever is wider
  return t <= 0.0 ? 1.0 : smoothstep(1.0 - w, 1.0 + w, miss);
}

void main() {
  float r = length(vPlane);
  float u = (r - uRange.x) / (uRange.y - uRange.x);
  // Derivatives before any discard: the footprint picks the mip level.
  vec4 prof = textureGrad(uProfile, vec2(u, 0.5), vec2(dFdx(u), 0.0), vec2(dFdy(u), 0.0));
  float lit = shadowLight(vPlane, uSunBody);
  if (u < 0.0 || u > 1.0 || prof.a <= 0.0) discard;
  float tau = -log(max(1.0 - prof.a, 1.0 / 255.0));
  vec3 v = normalize(uEyeBody - vec3(vPlane, 0.0));
  float mu = max(abs(v.z), 1e-4);
  float mu0 = abs(uSunBody.z);
  float cover = 1.0 - exp(-tau / mu);
  float scatter;
  if (uSunBody.z * v.z >= 0.0) {
    scatter = mu0 / (mu0 + mu) * (1.0 - exp(-tau * (1.0 / max(mu0, 1e-4) + 1.0 / mu)));
  } else if (abs(mu0 - mu) > 1e-3) {
    scatter = mu0 / (mu0 - mu) * (exp(-tau / max(mu0, 1e-4)) - exp(-tau / mu));
  } else {
    scatter = tau / max(mu0, 1e-4) * exp(-tau / max(mu0, 1e-4));
  }
  vec3 light = prof.rgb * (scatter * lit + ${NIGHT_LIGHT.toFixed(3)} * cover);
  outColour = vec4(light, cover);
}
`;
