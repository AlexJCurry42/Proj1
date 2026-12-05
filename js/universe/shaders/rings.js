// Map of the universe: the program for planetary rings (Saturn's, and
// Uranus's narrow rings: layers/rings.js RING_SYSTEMS, one draw each).
//
// The rings are a flat annulus in the planet's equator plane, a mesh local to
// its centre (LOCAL_CHUNK) in units of its equatorial radius a, turned
// into the world by its body frame (uBodyRot, +Z its spin pole). They
// are drawn in the blended "lines" pass: depth tested against the globe the
// opaque pass wrote, never written, so the globe hides the far side of the
// rings and the near side covers the globe, from any side.
//
// Everything per fragment is in Saturn's body frame, in units of a:
//  * the radial profile (layers/rings.js: colour and normal opacity across
//    radius), sampled with explicit derivatives of the radial coordinate, so
//    its mipmaps filter it by the pixel's footprint: no banding or shimmer
//    far away, and the widest footprint wins when the rings are seen edge-on;
//  * SIMULATED detail finer than the profile's texel (Saturn only: uDetail), faded in as the
//    footprint shrinks below each scale (so it never aliases): ringlets
//    across radius, then clumps of particles stretched along the orbit,
//    trailing by about 20 degrees (like the A ring's self-gravity wakes), in
//    coordinates local to the eye's own azimuth so float32 holds them;
//  * light by single scattering in a layer of particles of normal optical
//    depth tau (Chandrasekhar's classical solution), each particle a Lambert
//    sphere (layers/rings.js ringPhase) of albedo colour x uGain: on the side
//    the Sun shines on, diffuse reflection mu0/(mu0+mu) (1 - exp(-tau(1/mu0+1/mu)))
//    with an opposition surge; on the other side, diffuse transmission
//    mu0/(mu0-mu) (exp(-tau/mu0) - exp(-tau/mu)), dimmer, brightest where the
//    rings are thin, and seen at a high phase angle (the particles' crescents).
//    Both go to zero as the Sun reaches the ring plane, and the annulus itself
//    narrows to a line as the eye does: the rings vanish edge-on;
//  * how much they hide of what is behind them, 1 - exp(-tau/|mu|), as
//    premultiplied alpha (the layer sets the blend for it and restores it);
//  * the planet's shadow: a ray from the ring point toward the Sun against the
//    oblate spheroid x^2 + y^2 + (z a/c)^2 = a^2, softened by the Sun's own
//    angular radius times the true distance to the limb (the penumbra) or the
//    pixel's footprint, whichever is wider. The same test is in
//    layers/rings.js (shadowLight, globePenumbra) for the tests.

import { VERTEX_HEAD, FRAGMENT_HEAD, FRAME_CHUNK, LOCAL_CHUNK } from './chunks.js';
import { NIGHT_LIGHT } from './bodies.js';

/** ILLUSTRATIVE: the opposition surge on the lit face, 1 + amplitude exp(-alpha / width), alpha in radians (layers/rings.js). */
export const RING_OPPOSITION = Object.freeze({ amplitude: 0.4, widthRad: 2 * Math.PI / 180 });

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
uniform float uGain;         // the particles' albedo per unit of profile colour (layers/rings.js RING_GAIN)
uniform float uAKm;          // a, km (the simulated detail's scales are in km)
uniform float uDetail;       // 1: the simulated fine structure close up (Saturn); 0: none (Uranus)
out vec4 outColour;
const float PI = 3.14159265;

// Light reaching a ring point (x, y, 0) from the Sun past the oblate globe: 1 lit, 0 in the shadow.
// In coordinates where z is stretched by a/c the spheroid is the unit sphere and the ray stays straight.
float shadowLight(vec2 p, vec3 s) {
  vec3 sp = vec3(s.xy, s.z / uFlat);
  float ss = dot(sp, sp);
  float b = dot(p, sp.xy);
  float t = -b / ss;                                   // along the ray to its closest approach (a, real units)
  float miss = sqrt(max(dot(p, p) - b * b / ss, 0.0)); // closest approach to the centre, stretched units
  float w = max(t * sqrt(ss) * uSunAngle, fwidth(miss)) + 1e-5;   // the penumbra (true distance x the Sun's radius), or the pixel
  return t <= 0.0 ? 1.0 : smoothstep(1.0 - w, 1.0 + w, miss);
}

// Value noise on integer cells, hashed in floats (exact below 2^24; WebKit's integer hashing has misled before).
float hash(vec2 c) {
  c = mod(c, 4096.0);
  return fract(sin(dot(c, vec2(12.9898, 78.233))) * 43758.5453);
}
float noise1(float x) {
  float i = floor(x), f = x - i;
  return mix(hash(vec2(i, 7.0)), hash(vec2(i + 1.0, 7.0)), f * f * (3.0 - 2.0 * f)) * 2.0 - 1.0;
}
float noise2(vec2 x) {
  vec2 i = floor(x), f = x - i, w = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), w.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), w.x), w.y) * 2.0 - 1.0;
}
// How much of a feature of wavelength lambda a footprint fp shows: all of it at four pixels a wave, none at one.
float shows(float lambda, float fp) { return smoothstep(1.0, 4.0, lambda / max(fp, 1e-6)); }

// SIMULATED: the factor on tau from detail finer than the profile, at radius rKm and azimuthal distance sKm from
// the eye's azimuth; fr, fs the pixel's footprint across and along (km).
float detail(float rKm, float sKm, float fr, float fs, float texelKm) {
  float m = 0.0;
  // Ringlets finer than a texel (the profile's own structure stops there).
  m += 0.45 * noise1(rKm / (texelKm * 0.4)) * shows(texelKm * 0.4, fr);
  m += 0.35 * noise1(rKm / 1.3 + 17.0) * shows(1.3, fr);
  // Clumps along the orbit, trailing by about 20 degrees: hundreds of metres, then tens.
  vec2 q = vec2(rKm * 0.94 + sKm * 0.34, -rKm * 0.34 + sKm * 0.94);
  float fq = max(fr, fs);
  m += 0.6 * noise2(q / vec2(0.25, 0.9)) * shows(0.25, fq);
  m += 0.4 * noise2(q / vec2(0.06, 0.18) + 31.0) * shows(0.06, fq);
  return exp(m);
}

void main() {
  float r = length(vPlane);
  float u = (r - uRange.x) / (uRange.y - uRange.x);
  // Derivatives before any discard: the footprint picks the mip level.
  vec2 du = vec2(dFdx(u), dFdy(u));
  vec4 prof = textureGrad(uProfile, vec2(u, 0.5), vec2(du.x, 0.0), vec2(du.y, 0.0));
  float lit = shadowLight(vPlane, uSunBody);
  // The detail's coordinates: radius, and distance along the orbit from the eye's own azimuth (small near the eye).
  vec2 eyeDir = length(uEyeBody.xy) > 0.0 ? normalize(uEyeBody.xy) : vec2(1.0, 0.0);
  float az = atan(eyeDir.x * vPlane.y - eyeDir.y * vPlane.x, dot(eyeDir, vPlane));
  float rKm = r * uAKm, sKm = r * az * uAKm;
  float fr = fwidth(rKm), fs = fwidth(sKm);
  float texelKm = (uRange.y - uRange.x) * uAKm / float(textureSize(uProfile, 0).x);
  if (u < 0.0 || u > 1.0 || prof.a <= 0.0) discard;
  float tau = -log(max(1.0 - prof.a, 1.0 / 255.0)) * (uDetail > 0.5 ? detail(rKm, sKm, fr, fs, texelKm) : 1.0);
  vec3 v = normalize(uEyeBody - vec3(vPlane, 0.0));
  float mu = max(abs(v.z), 1e-4);
  float mu0 = abs(uSunBody.z);
  float cover = 1.0 - exp(-tau / mu);
  // The particles' phase function (a Lambert sphere) at the phase angle between the Sun and the eye.
  float ca = clamp(dot(uSunBody, v), -1.0, 1.0), alpha = acos(ca);
  float phase = 8.0 / (3.0 * PI) * (sqrt(1.0 - ca * ca) + (PI - alpha) * ca);
  float scatter;
  if (uSunBody.z * v.z >= 0.0) {
    scatter = mu0 / (mu0 + mu) * (1.0 - exp(-tau * (1.0 / max(mu0, 1e-4) + 1.0 / mu)));
    scatter *= 1.0 + ${RING_OPPOSITION.amplitude.toFixed(3)} * exp(-alpha / ${RING_OPPOSITION.widthRad.toFixed(5)});
  } else if (abs(mu0 - mu) > 1e-3) {
    scatter = mu0 / (mu0 - mu) * (exp(-tau / max(mu0, 1e-4)) - exp(-tau / mu));
  } else {
    scatter = tau / max(mu0, 1e-4) * exp(-tau / max(mu0, 1e-4));
  }
  vec3 light = prof.rgb * (uGain * phase * 0.25 * scatter * lit + ${NIGHT_LIGHT.toFixed(3)} * cover);
  outColour = vec4(light, cover);
}
`;
