// Map of the universe: the Sun's programs (js/universe/sun.js holds the
// numbers, their sources and the JavaScript twins of every formula here).
//
// SUN_VERTEX draws the shared unit sphere (layers/bodies.js) local to the
// Sun's centre, in its own IAU frame (uBodyRot), scaled by uScale: 1 for the
// photosphere, the corona's outer radius (and the mesh's chords) for the
// corona's shell.
//
// sunDiscFragment: the photosphere, opaque. The point is found by the exact
// ray-sphere hit from the mesh's chord (so the limb is the true sphere's), its
// limb angle mu gives the colour from a table (sun.js limbTable: the grey
// atmosphere in the Eddington approximation with the Eddington-Barbier
// relation), the optional real disc picture (sun.js SUN_DISC) multiplies the
// relative brightness of its features, and the SIMULATED granulation
// (illustrative cells, sun.js GRANULATION) is laid on top, faded per pixel so
// no cell is drawn smaller than a few pixels. Display-encoded like the other
// bodies (pow 1/2.2). Far away (uLimbOn 0) it is the old flat tint.
//
// sunCoronaFragment: the corona, added in the blended pass. Each fragment of
// the shell is one view ray: its brightness is the K-corona law (sun.js
// CORONA) integrated along the part of the ray in front of the eye (tables of
// the line-of-sight share, sun.js coronaTables), compressed for the screen,
// and, unless "Real data only", shaped by SIMULATED streamers. Only the
// shell's far side is drawn (where each ray leaves it), so where a ray meets
// the Sun the disc's depth hides it, pixel for pixel with the disc's own limb.

import { VERTEX_HEAD, FRAGMENT_HEAD, FRAME_CHUNK, LOCAL_CHUNK } from './chunks.js';

const f = (/** @type {number} */ x) => (Number.isInteger(x) ? `${x}.0` : String(x));

export const SUN_VERTEX = `${VERTEX_HEAD}${FRAME_CHUNK}${LOCAL_CHUNK}
in vec3 aPos;          // the unit sphere, the Sun's own frame (+Z its north pole)
uniform mat3 uBodyRot; // Sun frame -> world axes (IAU, at the app clock)
uniform float uScale;  // the sphere's radius, units of the Sun's radius
out vec3 vBody;        // Sun frame, units of its radius
out vec3 vToEye;       // world axes, from this point toward the eye (eye-relative units)
void main() {
  vec3 s = aPos * uScale;
  vec3 p = uBodyRot * s;
  vBody = s;
  vToEye = -localToEye(p);
  gl_Position = projectEye(localToEye(p));
}
`;

/**
 * The photosphere's fragment program.
 * @param {{limbN: number, gamma: number, granulation: {mean: number, std: number, fadeFromPx: number, fadeToPx: number,
 *          octaveScale: number, octaveGain: number, limbContrast: number, drift: number, lane: number}, discFade: readonly number[],
 *          profileN?: number}} k
 */
export function sunDiscFragment(k) {
  const g = k.granulation, last = k.limbN - 1, pn = k.profileN ?? 33;
  return `${FRAGMENT_HEAD}
in vec3 vBody;
in vec3 vToEye;
uniform mat3 uBodyRot;
uniform vec3 uTint;         // the old flat tint (display values): the far Sun
uniform float uLimbOn;      // 0: the flat tint (a far Sun); 1: the computed photosphere
uniform vec3 uLimb[${k.limbN}];   // linear RGB by mu = i / ${last} (sun.js limbTable)
uniform float uGranOn;      // the simulated granulation's strength (0: off: far, "Real data only", or the governor)
uniform int uOctaves;       // its octaves (1 or 2)
uniform float uGranTime;    // the app clock in granule lifetimes (wrapped)
uniform float uCellsPerA;   // granule cells per solar radius
uniform float uGranRms;     // its rms contrast at the disc's centre
uniform float uDiscOn;      // 1: a real full-disc picture is given
uniform sampler2D uDisc;    // that picture, sRGB-encoded, top row solar north
uniform vec3 uDiscObs;      // toward its observer at its date, Sun frame
uniform vec3 uDiscEx;       // the picture's right, Sun frame
uniform vec3 uDiscEy;       // the picture's up (solar north projected), Sun frame
uniform vec4 uDiscUv;       // the disc's centre (u, v) and radius (u, v) in the picture
uniform float uDiscCentreLod;  // the mip level that averages the disc's central part (the fallback below)
uniform float uDiscProfileOn;  // 1: the picture's own centre-to-limb profile is given (sun.js discLimbProfile)
uniform float uDiscProfile[${pn}];  // its quiet Sun's linear luma by limb angle mu = i / ${pn - 1} in the picture
out vec4 outColour;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
vec3 limbAt(float mu) {
  float x = clamp(mu, 0.0, 1.0) * ${f(last)};
  int i = min(int(x), ${last - 1});
  return mix(uLimb[i], uLimb[i + 1], x - float(i));
}
float discProfile(float mu) {   // sun.js profileAt
  float x = clamp(mu, 0.0, 1.0) * ${f(pn - 1)};
  int i = min(int(x), ${pn - 2});
  return mix(uDiscProfile[i], uDiscProfile[i + 1], x - float(i));
}
float sunHash(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
vec3 sunHash3(vec3 p) {
  float h = sunHash(p);
  return fract(h * vec3(1.0, 57.0, 3249.0) + vec3(0.0, 0.31, 0.67));
}
// Cells of unit size (sun.js granulationValue is the twin): each cell's seed drifts smoothly from one life to the next,
// lives offset per cell, so the lanes move and nothing jumps.
float granulation(vec3 q, float t) {
  vec3 i = floor(q), fq = fract(q);
  float f1 = 9.0, f2 = 9.0, life = 0.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 o = vec3(float(x), float(y), float(z)), c = i + o;
    float h = sunHash(c + 7.7), tt = t + h;
    float n = floor(tt), fr = tt - n;
    vec3 a = sunHash3(c + n * 0.618), b = sunHash3(c + (n + 1.0) * 0.618);
    vec3 pt = o + 0.05 + 0.9 * mix(a, b, smoothstep(0.0, 1.0, fr)) - fq;
    float d2 = dot(pt, pt);
    if (d2 < f1) { f2 = f1; f1 = d2; life = sin(3.14159265 * fr) * (0.5 + h); } else if (d2 < f2) { f2 = d2; }
  }
  float d1 = sqrt(f1), lane = smoothstep(0.0, ${f(g.lane)}, sqrt(f2) - d1);
  float v = lane * (1.0 - 0.8 * d1 * d1) * (0.55 + 0.45 * life);
  return (v - ${f(g.mean)}) / ${f(g.std)};
}
float cellFade(float cellPx) { return smoothstep(${f(g.fadeFromPx)}, ${f(g.fadeToPx)}, cellPx); }
void main() {
  // The ray from the eye through this fragment of the chord, in the Sun's frame, and its hit on the true sphere.
  vec3 d = normalize(transpose(uBodyRot) * (-vToEye));
  vec3 o = vBody;
  float bb = dot(o, d), cc = dot(o, o) - 1.0, disc = bb * bb - cc;
  if (disc < 0.0) discard;   // beyond the true limb (the mesh is grown to cover it): the corona's
  vec3 p = normalize(o + (-bb - sqrt(disc)) * d);
  float mu = clamp(-dot(p, d), 0.0, 1.0);
  vec3 lin = limbAt(mu);
  float gain = 1.0;
  // The real picture: its features' brightness relative to the quiet Sun at the same limb angle in the picture (sun.js
  // discRelative): its own measured profile; failing that, its centre times the law (which a non-linear picture misses).
  vec2 xy = vec2(dot(p, uDiscEx), dot(p, uDiscEy));
  vec2 uv = uDiscUv.xy + vec2(xy.x * uDiscUv.z, -xy.y * uDiscUv.w);
  vec3 pic = pow(texture(uDisc, uv).rgb, vec3(${f(k.gamma)}));
  float mo = dot(p, uDiscObs);
  float quiet;
  if (uDiscProfileOn > 0.5) {
    quiet = discProfile(mo);
  } else {
    vec3 mid = pow(textureLod(uDisc, uDiscUv.xy, uDiscCentreLod).rgb, vec3(${f(k.gamma)}));
    quiet = dot(mid, LUMA) * dot(limbAt(mo), LUMA) / dot(uLimb[${last}], LUMA);
  }
  float rel = clamp(dot(pic, LUMA) / max(quiet, 1e-4), 0.0, 2.0);
  gain = mix(1.0, rel, uDiscOn * smoothstep(${f(k.discFade[0])}, ${f(k.discFade[1])}, mo));
  // The granulation: cells uCellsPerA a radius; each octave fades in once its cells span a few pixels.
  vec3 q = p * uCellsPerA;
  float cellPx = 1.0 / max(max(length(dFdx(q)), length(dFdy(q))), 1e-6);
  if (uGranOn > 0.0) {
    float w1 = cellFade(cellPx);
    float g = w1 > 0.0 ? w1 * granulation(q, uGranTime) : 0.0;
    float w2 = uOctaves > 1 ? cellFade(cellPx / ${f(g.octaveScale)}) : 0.0;
    if (w2 > 0.0) g += ${f(g.octaveGain)} * w2 * granulation(q * ${f(g.octaveScale)} + 19.1, uGranTime * ${f(g.drift)});
    gain *= 1.0 + uGranOn * uGranRms * (${f(1 - g.limbContrast)} + ${f(g.limbContrast)} * mu) * g;
  }
  vec3 col = pow(max(lin * gain, vec3(0.0)), vec3(${f(1 / k.gamma)}));
  outColour = vec4(mix(uTint, col, uLimbOn), 1.0);
}
`;
}

/**
 * The corona's fragment program.
 * @param {{terms: readonly (readonly number[])[], fullAt1: number, peak: number, compress: number, outerR: number, taperFromR: number,
 *          tableA: number, tableB: number, streamers: {tilt: number, phase: number, width: number, count: number, wobble: number,
 *          sharp: number, gain: number, hole: number, norm: number}}} k
 */
export function sunCoronaFragment(k) {
  const [t0, t1, t2] = k.terms, s = k.streamers, a1 = k.tableA - 1, b1 = k.tableB - 1;
  return `${FRAGMENT_HEAD}
in vec3 vBody;
uniform vec3 uEyeBody;     // the eye, Sun frame, units of its radius
uniform vec3 uCdfA[${k.tableA}];   // share of each term's line of sight beyond the eye, by its angle (-pi/2..pi/2)
uniform vec3 uCdfB[${k.tableB}];   // the same over cos^k of the angle, for rays whose closest point lies behind the eye (0..pi/2)
uniform float uStrength;   // 0..1: fades the corona in as the Sun grows on screen
uniform float uStreamers;  // 1: the simulated streamers
uniform vec3 uColour;      // display colour of the scattered sunlight
out vec4 outColour;
const float HALF_PI = 1.5707963;
vec3 cdfA(float th) {
  float x = clamp((th + HALF_PI) / 3.14159265, 0.0, 1.0) * ${f(a1)};
  int i = min(int(x), ${a1 - 1});
  return mix(uCdfA[i], uCdfA[i + 1], x - float(i));
}
vec3 cdfB(float th) {
  float x = clamp(th / HALF_PI, 0.0, 1.0) * ${f(b1)};
  int i = min(int(x), ${b1 - 1});
  return mix(uCdfB[i], uCdfB[i + 1], x - float(i));
}
// SIMULATED streamers (sun.js streamerWeight is the twin): a belt along a tilted, warped sheet, narrowing outward,
// broken into a few helmets along longitude; darker coronal holes over the poles. They turn with the Sun.
float streamers(vec3 u, float r) {
  float lat = asin(clamp(u.z, -1.0, 1.0)), lon = atan(u.y, u.x);
  float sheet = ${f(s.tilt)} * sin(lon + ${f(s.phase)});
  float w = ${f(s.width)} / sqrt(max(r, 1.0));
  float z = (lat - sheet) / w;
  float belt = exp(-z * z);
  float rays = 0.5 + 0.5 * sin(${f(s.count)} * lon + ${f(s.wobble)} * sin(3.0 * lon + 0.4));
  rays = pow(rays, ${f(s.sharp)});
  float hole = smoothstep(0.75, 1.3, abs(lat));
  float grow = smoothstep(1.05, 1.6, r);
  return (1.0 - ${f(s.hole)} * hole) * (1.0 + ${f(s.gain)} * grow * belt * (0.35 + rays)) / ${f(s.norm)};
}
float igNoise(vec2 p) { return fract(52.9829189 * fract(dot(floor(p), vec2(0.06711056, 0.00583715)))); }
void main() {
  vec3 o = vBody, e = uEyeBody;
  vec3 d = normalize(o - e);
  // One fragment a ray: where it leaves the shell, behind the Sun for a ray that meets it, so the disc's depth hides
  // it there (to the pixel the disc drew: no gap and no overlap at the limb).
  if (dot(o, d) < 0.0) discard;
  vec3 c = o - dot(o, d) * d;            // the ray's closest point to the centre
  float b = length(c);
  float s = dot(e - c, d);               // the eye along the ray from that point (negative: before it)
  float th = atan(s, b);
  float K;
  if (b >= 0.5) {
    vec3 F = cdfA(th);
    K = ${f(t0[0])} * pow(b, -${f(t0[1])}) * F.x + ${f(t1[0])} * pow(b, -${f(t1[1])}) * F.y + ${f(t2[0])} * pow(b, -${f(t2[1])}) * F.z;
  } else {
    // The closest point lies behind the eye (it looks outward): in terms of the eye's own distance, which stays finite.
    float re = length(e);
    vec3 G = cdfB(th);
    K = ${f(t0[0])} * pow(re, -${f(t0[1])}) * G.x + ${f(t1[0])} * pow(re, -${f(t1[1])}) * G.y + ${f(t2[0])} * pow(re, -${f(t2[1])}) * G.z;
  }
  // Where the light along the ray comes from: the closest point, or the eye when that point lies behind it.
  vec3 at = s > 0.0 ? e : c;
  float r = length(at);
  if (uStreamers > 0.5) K *= streamers(at / max(r, 1e-6), r);
  float taper = 1.0 - smoothstep(${f(k.taperFromR)}, ${f(k.outerR)}, b);
  float D = uStrength * ${f(k.peak)} * pow(max(K / ${f(k.fullAt1)}, 0.0), ${f(k.compress)}) * taper;
  // A step of dither against banding (fixed per pixel: no flicker).
  float n = (igNoise(gl_FragCoord.xy) - 0.5) / 255.0;
  outColour = vec4(max(uColour * D + n * step(0.002, D), vec3(0.0)), 0.0);
}
`;
}
