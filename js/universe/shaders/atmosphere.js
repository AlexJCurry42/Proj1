// Map of the universe: the atmosphere's GLSL (js/universe/atmosphere.js is its JS twin and says what is drawn).
// COMPUTED LIGHTING, not data. Everything in "sphere space": the body frame with z divided by c / a, lengths in
// units of the equatorial radius a, so the ground is the unit sphere and the top of the air 1 + top.
//
// ATMOSPHERE_CHUNK goes into the surface programs (BODY_FRAGMENT, tileFragment): atmSunlight (the sunlight that
// reaches the ground, relative to an overhead Sun) and atmAerial (the haze between the ground and the eye). The
// rim is its own program (ATMOSPHERE_SHELL_*), drawn by layers/bodies.js in the blended pass.
//
// Colours: the bodies are drawn in display units (exposure.js: the Solar System keeps its own brightness; maps
// are sRGB pictures shaded as they are). The air is worked out in linear light and turned back with atmEnc.

import { VERTEX_HEAD, FRAGMENT_HEAD, FRAME_CHUNK, LOCAL_CHUNK } from './chunks.js';
import { LUT_W, LUT_H } from '../atmosphere.js';

const f = (/** @type {number} */ x) => (Number.isInteger(x) ? `${x}.0` : String(x));

/** The uniforms and functions every program drawing air shares. */
export const ATMOSPHERE_CHUNK = `
uniform sampler2D uAtmLut;   // transmittance to the top of the air: x cosine (sqrt-spaced about 0), y height (sqrt)
uniform float uAtmOn;        // 1: this body has air drawn
uniform float uAtmHaze;      // 1: the ground's haze is drawn (the governor drops it second)
uniform int uAtmSteps;       // march samples
uniform vec3 uAtmRay;        // Rayleigh scattering at the ground, per a, R G B
uniform vec3 uAtmMieSca;     // haze scattering
uniform vec3 uAtmMieExt;     // haze extinction
uniform vec3 uAtmAbs;        // the absorbing layer's peak
uniform vec4 uAtmH;          // Rayleigh and Mie scale heights, top of the air, the absorbing layer's centre (units of a)
uniform vec2 uAtmAbsG;       // the absorbing layer's half width; Mie asymmetry g
uniform vec3 uAtmTau0;       // optical depth of a ray grazing the ground (the analytic rim)
uniform vec3 uAtmTau0R;      // ... its Rayleigh scattering part
uniform vec3 uAtmTau0M;      // ... its Mie scattering part
uniform vec3 uAtmTDown;      // transmittance straight down from the top to the ground
const float ATM_PI = 3.14159265;

vec3 atmDec(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }
vec3 atmEnc(vec3 c) { return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2)); }

// Rayleigh, Mie (relative to the ground) and the absorbing layer (relative to its peak) at height h.
vec3 atmDens(float h) {
  return vec3(exp(-h / uAtmH.x), exp(-h / uAtmH.y), max(0.0, 1.0 - abs(h - uAtmH.w) / uAtmAbsG.x));
}
vec3 atmLut(float h, float mu) {
  float x = 0.5 + 0.5 * sign(mu) * sqrt(abs(mu));
  float y = sqrt(clamp(h / uAtmH.z, 0.0, 1.0));
  return texture(uAtmLut, vec2((x * ${f(LUT_W - 1)} + 0.5) / ${f(LUT_W)}, (y * ${f(LUT_H - 1)} + 0.5) / ${f(LUT_H)})).rgb;
}
float atmPhaseR(float nu) { return 3.0 / (16.0 * ATM_PI) * (1.0 + nu * nu); }
float atmPhaseM(float nu, float g) {
  float g2 = g * g;
  return 3.0 / (8.0 * ATM_PI) * (1.0 - g2) * (1.0 + nu * nu) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * g * nu, 1.5));
}

// Single scattering along o + t d, t from t0 (the eye's side) to t1, samples closer near the ray's lowest point
// (atmosphere.js march). light: scattered toward the eye (scene units, the Sun's irradiance pi); trans: let through.
void atmMarch(vec3 o, vec3 d, float t0, float t1, vec3 sun, out vec3 light, out vec3 trans) {
  float tc = clamp(-dot(o, d), t0, t1);
  float l1 = tc - t0, l2 = t1 - tc;
  int steps = uAtmSteps;
  int n1 = l1 <= 0.0 ? 0 : l2 <= 0.0 ? steps : clamp(int(floor(float(steps) * l1 / (l1 + l2) + 0.5)), 1, steps - 1);
  float nu = dot(d, sun), pR = atmPhaseR(nu), pM = atmPhaseM(nu, uAtmAbsG.y);
  vec3 tau = vec3(0.0);
  light = vec3(0.0);
  for (int i = 0; i < 32; i++) {
    if (i >= steps) break;
    bool first = i < n1;
    float n = float(first ? n1 : steps - n1), k = float(first ? n1 - 1 - i : i - n1);
    float s = (k + 0.5) / n;
    float t = first ? tc - l1 * s * s : tc + l2 * s * s;
    float dt = (first ? l1 : l2) * 2.0 * s / n;
    vec3 x = o + t * d;
    float r = length(x), h = max(r - 1.0, 0.0);
    vec3 de = atmDens(h);
    vec3 ext = (de.x * uAtmRay + de.y * uAtmMieExt + de.z * uAtmAbs) * dt;
    vec3 ts = atmLut(h, dot(x, sun) / r);
    light += (de.x * uAtmRay * pR + de.y * uAtmMieSca * pM) * ts * exp(-(tau + 0.5 * ext)) * dt;
    tau += ext;
  }
  light *= ATM_PI;
  trans = exp(-tau);
}

// Ein(z) = integral 0..z of (1 - e^-t) / t dt, per channel (atmosphere.js ein).
vec3 atmEin(vec3 z) {
  vec3 series = z * (1.0 - z * (0.25 - z * (1.0 / 18.0 - z * (1.0 / 96.0 - z * (1.0 / 600.0 - z / 4320.0)))));
  vec3 zz = max(z, vec3(1.0));
  vec3 e1 = exp(-zz) / zz * (zz * zz + 2.334733 * zz + 0.250621) / (zz * zz + 3.330657 * zz + 1.681534);
  return mix(series, e1 + log(zz) + 0.5772157, step(1.0, z));
}
// The rim's profile integrated over the heights [h1, h2] (atmosphere.js rimProfileIntegral).
vec3 atmBand(float h1, float h2) {
  float a = max(h1, 0.0), b = max(h2, 0.0);
  return uAtmH.x * (atmEin(uAtmTau0 * exp(-a / uAtmH.x)) - atmEin(uAtmTau0 * exp(-b / uAtmH.x)));
}
// The analytic rim of a pixel whose centre's ray passes at height hc and which spans pxA (atmosphere.js rimAnalytic).
vec3 atmRimAnalytic(float hc, float pxA, float muS, float nu) {
  float lo = max(hc - 0.5 * pxA, 0.0), hi = hc + 0.5 * pxA;
  if (hi <= 0.0 || lo >= uAtmH.z) return vec3(0.0);
  float hRef = clamp(uAtmH.x * log(max(uAtmTau0.y, 1.0)), lo, min(hi, uAtmH.z));
  vec3 ts = atmLut(hRef, muS);
  float pR = atmPhaseR(nu), pM = atmPhaseM(nu, uAtmAbsG.y);
  return ATM_PI * (uAtmTau0R * pR + uAtmTau0M * pM) / uAtmTau0 * ts * atmBand(lo, hi) / pxA;
}

// The sunlight reaching the ground at a point of normal nS, relative to an overhead Sun, as a factor on the
// display-unit colour of the day term (the map is a picture at a high Sun). 1 without air.
vec3 atmSunlight(vec3 nS, vec3 sun) {
  if (uAtmOn < 0.5) return vec3(1.0);
  return atmEnc(atmLut(0.0, dot(nS, sun)) / uAtmTDown);
}

// The haze between the ground point pS and the eye eS (sphere space; atmosphere.js groundHaze): the ground seen
// through T(view) / T(straight down), plus the haze beyond a straight-down view's. Display units in and out.
// The seam for clouds (BODIES-PLAN 9): lay them over the lit ground before this.
vec3 atmAerial(vec3 colour, vec3 pS, vec3 eS, vec3 sun) {
  if (uAtmOn < 0.5 || uAtmHaze < 0.5) return colour;
  vec3 d = normalize(pS - eS);
  float R = 1.0 + uAtmH.z, b = dot(pS, d), c = dot(pS, pS) - R * R;
  float t0 = max(-b - sqrt(max(b * b - c, 0.0)), -length(pS - eS));
  vec3 light, trans;
  atmMarch(pS, d, t0, 0.0, sun, light, trans);
  vec3 extra = clamp(1.0 - (1.0 - uAtmTDown) * trans / max((1.0 - trans) * uAtmTDown, vec3(1e-6)), 0.0, 1.0);
  extra *= step(vec3(1e-4), 1.0 - trans);
  return atmEnc(atmDec(colour) * min(trans / uAtmTDown, vec3(1.0)) + light * extra);
}
`;

/** The rim: a shell over the globe (the shared unit sphere, scaled), in the body's own frame. */
export const ATMOSPHERE_SHELL_VERTEX = `${VERTEX_HEAD}${FRAME_CHUNK}${LOCAL_CHUNK}
in vec3 aPos;
uniform mat3 uBodyRot;   // body frame -> world axes
uniform vec3 uShape;     // (1, 1, c / a)
uniform float uShellR;   // the shell's radius, units of a (sphere space): the top of the air, a pixel's band and the mesh's chords
out vec3 vBody;          // body frame, units of a
void main() {
  vec3 s = aPos * uShape * uShellR;
  vBody = s;
  gl_Position = projectEye(localToEye(uBodyRot * s));
}
`;

export const ATMOSPHERE_SHELL_FRAGMENT = `${FRAGMENT_HEAD}
in vec3 vBody;
uniform vec3 uShape;
uniform vec3 uEyeBody;   // the eye, body frame, units of a
uniform vec3 uSunBody;   // toward the Sun, body frame, unit
uniform float uPxA;      // a pixel's size at the body's distance, units of a
uniform float uAnalytic; // 0: marched; 1: the analytic profile alone; between: crossfaded
// How a pixel on the limb (its centre over the ground) is treated (layers/bodies.js drawRims):
//  0 (far): mixed by coverage, blended ONE, ONE_MINUS_SRC_ALPHA (the ground keeps its share; the rim's light is kept
//    whole, so a far rim neither flickers nor grows);
//  1 and 2 (close): the globe's facets sag inside the true limb by a fraction of a pixel, so whether such a pixel
//    holds ground is not known here: 1 draws the sky's pixels only (added), 2 the limb's only, blended MAX with the
//    rim's own radiance there (no bright line where ground is, no dark dot where the facets left sky).
uniform int uLimbMode;
out vec4 outColour;
${ATMOSPHERE_CHUNK}
void main() {
  vec3 inv = vec3(1.0, 1.0, 1.0 / uShape.z);
  vec3 o = vBody * inv, e = uEyeBody * inv, sun = uSunBody;
  vec3 d = normalize(o - e);
  float R = 1.0 + uAtmH.z;
  bool inside = dot(e, e) < R * R;
  // One fragment a ray: where it enters the shell (eye outside) or leaves it (eye inside).
  if (inside ? dot(o, d) < 0.0 : dot(o, d) > 0.0) discard;
  float tc = -dot(o, d);
  vec3 c = o + tc * d;
  float b = length(c);
  vec3 up = c / max(b, 1e-6);
  float nu = dot(d, sun);
  vec3 rim;
  if (inside) {
    // Close up, inside the air: the ray itself, from the eye to the shell (the ground's own program hazes the ground).
    float t0 = -length(o - e);
    if (b < 1.0 && tc > t0) discard;
    vec3 tr;
    atmMarch(o, d, t0, 0.0, sun, rim, tr);
  } else {
    float p = uPxA, hc = b - 1.0;
    float lo = hc - 0.5 * p, hi = hc + 0.5 * p;
    if (hi <= 0.0 || lo >= uAtmH.z) discard;
    if ((uLimbMode == 1 && hc < 0.0) || (uLimbMode == 2 && hc >= 0.0)) discard;
    vec3 marched = vec3(0.0), analytic = vec3(0.0);
    if (uAnalytic < 1.0) {
      // The ray at a height in this pixel's band, shifted parallel to itself; the band's light from the profile.
      float hlo = max(lo, 0.0);
      float href = clamp(hc, hlo, min(hlo + 2.0 * uAtmH.x, 0.999 * uAtmH.z));
      float L = sqrt(max(R * R - (1.0 + href) * (1.0 + href), 0.0));
      vec3 tr;
      atmMarch(up * (1.0 + href), d, -L, L, sun, marched, tr);
      vec3 point = 1.0 - exp(-uAtmTau0 * exp(-href / uAtmH.x));
      vec3 ratio = atmBand(hlo, hi) / max(p * point, vec3(1e-12));
      marched *= mix(vec3(1.0), ratio, smoothstep(0.05 * uAtmH.x, 0.1 * uAtmH.x, p));
    }
    if (uAnalytic > 0.0) analytic = atmRimAnalytic(hc, p, dot(up, sun), nu);
    rim = mix(marched, analytic, uAnalytic);
    // A pixel whose centre is over the ground was drawn as ground in full, though only its share (1 - skyShare) is: the
    // rest is the rim's (its band above the ground), so the two are mixed by coverage (antialiasing, no bright line;
    // rim is that band's light over the whole pixel, so its own radiance is rim / skyShare).
    // Close (modes 1, 2), every pixel within half a pixel of the limb shows the rim's own radiance over its sky part.
    float skyShare = clamp(0.5 + hc / p, 1e-3, 1.0);
    if (uLimbMode != 0) {
      outColour = vec4(atmEnc(rim / skyShare), 0.0);
      return;
    }
    if (hc < 0.0) {
      outColour = vec4(atmEnc(rim / skyShare) * skyShare, skyShare);
      return;
    }
  }
  outColour = vec4(atmEnc(rim), 0.0);
}
`;
