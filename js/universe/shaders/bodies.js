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

import { GIANT_LOOK, SATURN_HEXAGON } from '../bodies.js';
import { VERTEX_HEAD, FRAGMENT_HEAD, FRAME_CHUNK, LATTICE_CHUNK, LOCAL_CHUNK } from './chunks.js';

export const BODY_VERTEX = `${VERTEX_HEAD}${FRAME_CHUNK}${LOCAL_CHUNK}
in vec3 aPos;          // the unit sphere in the body's own frame (+X longitude 0, +Y 90 E, +Z its north)
uniform mat3 uBodyRot; // body frame -> world axes (Earth: turned by sidereal time; the Moon: longitude 0 toward Earth)
uniform vec3 uShape;   // (1, 1, c / a): the spheroid in units of its equatorial radius a
out vec3 vNormal;      // world axes, for the light
out vec3 vBody;        // body frame, for the picture
out vec3 vSurface;     // body frame, units of a, for the rings' shadow
out vec3 vToEye;       // world axes, from this point toward the eye (any length), for the limb
void main() {
  vec3 s = aPos * uShape;
  vec3 p = uBodyRot * s;
  vNormal = uBodyRot * (aPos / uShape);
  vBody = aPos;
  vSurface = s;
  vToEye = -localToEye(p);
  gl_Position = projectEye(localToEye(p));
}
`;

const f = (/** @type {number} */ x) => (Number.isInteger(x) ? `${x}.0` : String(x));
const v3 = (/** @type {readonly number[]} */ c) => `vec3(${c.map(f).join(', ')})`;
const L = GIANT_LOOK, H = SATURN_HEXAGON;

/**
 * A gas giant's light, and Saturn's illustrative stand-in surface. All of it is
 * illustrative (js/universe/bodies.js GIANT_LOOK, SATURN_STAND_IN): no number
 * here is a measurement except the hexagon's latitude and its six sides.
 * giantLight and giantHaze mirror bodies.js giantLight / giantHazeWeight.
 */
const GIANT_CHUNK = `
float giantLight(float mu0, float mu) {
  float m0 = clamp((mu0 + ${f(L.terminatorWrap)}) / ${f(1 + L.terminatorWrap)}, 0.0, 1.0);
  m0 = m0 * m0 * (3.0 - 2.0 * m0) * 0.35 + m0 * 0.65;   // a soft toe at the terminator
  return pow(m0, ${f(L.minnaertK)}) * pow(max(mu, 0.02), ${f(L.minnaertK - 1)});
}
vec3 giantHaze(vec3 lit, float mu, float mu0, float day) {
  float rim = pow(1.0 - mu, ${f(L.hazePower)});
  float sunSide = smoothstep(-0.15, 0.35, mu0);
  return mix(lit, ${v3(L.hazeColour)} * (0.15 + 0.85 * day), ${f(L.hazeStrength)} * rim * sunSide);
}
float h31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float vnoise(vec3 p) {
  vec3 i = floor(p), q = fract(p);
  q = q * q * (3.0 - 2.0 * q);
  return mix(mix(mix(h31(i), h31(i + vec3(1, 0, 0)), q.x), mix(h31(i + vec3(0, 1, 0)), h31(i + vec3(1, 1, 0)), q.x), q.y),
             mix(mix(h31(i + vec3(0, 0, 1)), h31(i + vec3(1, 0, 1)), q.x), mix(h31(i + vec3(0, 1, 1)), h31(i + vec3(1, 1, 1)), q.x), q.y), q.z);
}
// A small storm: a bright oval at (latDeg, a cell of longitude), present in some cells only.
float storms(float lat, float lon, float latC, float cells, float seed, float detail) {
  float c = floor(lon / (2.0 * PI) * cells), h = h31(vec3(c, seed, 7.0));
  float lonC = (c + 0.25 + 0.5 * h31(vec3(c, seed, 3.0))) * 2.0 * PI / cells;
  float dLon = (lon - lonC) * cos(radians(lat)) * 180.0 / PI, dLat = lat - latC - (h - 0.5) * 3.0;
  float r = 0.35 + 0.5 * h31(vec3(c, seed, 11.0));
  return h > 0.55 ? detail * exp(-(dLon * dLon / (4.0 * r * r) + dLat * dLat / (r * r))) : 0.0;
}
// sc: the planetocentric direction, body frame. Planetographic latitude
// (the latitude of the surface normal) is what the bands follow.
vec3 saturnStandIn(vec3 sc) {
  vec3 nb = normalize(vec3(sc.xy, sc.z * uPolarFlat));
  float lat = degrees(asin(clamp(nb.z, -1.0, 1.0)));
  float lon = atan(nb.y, nb.x);
  // How many degrees of latitude one pixel spans: fine detail fades out before it would shimmer.
  float px = max(fwidth(lat), 1e-4);
  float detail = 1.0 - smoothstep(0.25, 1.2, px);
  float fine = 1.0 - smoothstep(0.05, 0.3, px);
  // Latitude warped a little by slow noise: bands that wander and streaks that are not straight.
  float warp = (vnoise(vec3(nb.xy * 5.0, lat * 0.12)) - 0.5) * 2.2 * detail;
  float lw = lat + warp;
  float r = radians(lw);
  float band = 0.45 + 0.26 * sin(r * 15.0 + 0.4) + 0.16 * sin(r * 33.0 + 1.7) + 0.08 * sin(r * 71.0 + 0.3);
  vec3 cream = ${v3(L.cream)}, butter = ${v3(L.butterscotch)}, pale = ${v3(L.pale)};
  vec3 col = mix(cream, butter, clamp(band, 0.0, 1.0));
  // Broad zones: a pale equatorial zone, warmer mid-latitudes, cooler grey-cream toward the poles.
  float alat = abs(lat);
  col = mix(col, pale, 0.55 * (1.0 - smoothstep(6.0, 16.0, alat)));
  col = mix(col, butter, 0.2 * smoothstep(14.0, 24.0, lat) * (1.0 - smoothstep(34.0, 44.0, lat)));
  col = mix(col, ${v3(L.greyCream)}, smoothstep(46.0, 62.0, alat));
  // Fine streaks along the latitude lines.
  float s1 = vnoise(vec3(nb.xy * 9.0, lw * 2.4)), s2 = vnoise(vec3(nb.xy * 30.0, lw * 6.0));
  // Finer still, for close views: it fades in only where a pixel spans well under a tenth of a degree.
  float closeUp = 1.0 - smoothstep(0.01, 0.06, px);
  float s3 = closeUp > 0.0 ? vnoise(vec3(nb.xy * 350.0, lw * 24.0)) + 0.5 * vnoise(vec3(nb.xy * 1000.0, lw * 70.0)) - 0.75 : 0.0;
  col *= 1.0 + detail * (s1 - 0.5) * 0.11 + fine * (s2 - 0.5) * 0.08 + closeUp * s3 * 0.09;
  // Small storms.
  float st = storms(lat, lon, 52.0, 40.0, 1.0, fine) + storms(lat, lon, 33.0, 30.0, 2.0, fine) + storms(lat, lon, -38.0, 30.0, 3.0, fine)
           + storms(lat, lon, 66.0, 26.0, 4.0, fine);
  col = mix(col, pale * 1.06, clamp(st, 0.0, 1.0) * 0.55);
  // The ribbon: a bright wavy line near ${L.ribbonLatDeg} N, with a darker edge on its equator side.
  // Its wave is irregular (noise on a slow sine), its body broken into bright knots.
  float rl = ${f(L.ribbonLatDeg)} + 0.5 * sin(lon * 9.0 + 0.9 * sin(lon * 4.0)) + 0.9 * (vnoise(vec3(nb.xy * 7.0, 3.0)) - 0.5);
  float d = lat - rl;
  float knots = 0.6 + 0.4 * vnoise(vec3(nb.xy * 40.0, lat * 2.0));
  col = mix(col, pale * 1.2, detail * knots * exp(-d * d / 0.35));
  col = mix(col, pale, detail * 0.25 * exp(-(d - 1.2) * (d - 1.2) / 1.5));
  col *= 1.0 - detail * 0.18 * exp(-(d + 0.9) * (d + 0.9) / 0.35);
  // The north polar region: blue-grey, the hexagon (${H.sides} sides, its flat sides at ${H.latDeg} N), its jet and the vortex.
  float colat = 90.0 - lat;
  float sector = 2.0 * PI / ${f(H.sides)};
  float q = colat * cos(mod(lon - ${f(H.rotationRad)}, sector) - sector * 0.5);   // the hexagon's own "radius"
  float apothem = 90.0 - ${f(H.latDeg)};
  vec3 blue = ${v3(L.polarBlue)}, deep = ${v3(L.hexBlue)};
  // Outside the hexagon a pale grey-cream collar, a hint of blue just outside its edge.
  col = mix(col, ${v3(L.greyCream)}, 0.5 * smoothstep(apothem + 16.0, apothem + 6.0, colat));
  col = mix(col, mix(col, blue, 0.45), smoothstep(apothem + 7.0, apothem + 0.5, q));
  float edgeWobble = 0.5 * (vnoise(vec3(nb.xy * 60.0, 5.0)) - 0.5);
  float inside = smoothstep(apothem + 1.1, apothem - 1.1, q + edgeWobble);
  vec3 hexCol = mix(blue, deep, smoothstep(apothem - 1.0, 3.0, colat));
  hexCol *= 1.0 + detail * (vnoise(vec3(nb.xy * 22.0, 9.0)) - 0.5) * 0.18 + fine * (vnoise(vec3(nb.xy * 90.0, 2.0)) - 0.5) * 0.08;
  col = mix(col, hexCol, inside);
  col = mix(col, pale, detail * 0.35 * exp(-(q - apothem - 0.6) * (q - apothem - 0.6) / 0.6));   // the jet: a soft pale rim
  // The vortex: a brighter swirl about a small dark eye.
  float vortex = 1.0 - smoothstep(0.0, 3.5, colat);
  col = mix(col, blue * 1.2, detail * 0.45 * vortex * (0.5 + 0.5 * cos(colat * 4.0)));
  col = mix(col, deep * 0.6, detail * (1.0 - smoothstep(0.2, 0.7, colat)));
  // The south pole: a cooler grey-tan cap and a small dark vortex.
  float scol = 90.0 + lat;
  col = mix(col, ${v3(L.greyCream)} * 0.85, smoothstep(22.0, 6.0, scol));
  col *= 1.0 - 0.35 * detail * (1.0 - smoothstep(0.0, 1.5, scol));
  return col;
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
uniform float uGiant;    // 1 for a gas giant (Saturn): its own light (limb darkening, haze rim, soft terminator)
uniform float uFill;     // 1: Saturn's illustrative stand-in where there is no map, or where the map has no data
uniform float uPolarFlat; // (a / c)^2: planetocentric -> planetographic latitude
in vec3 vBody;
in vec3 vSurface;
in vec3 vToEye;
out vec4 outColour;
const float PI = 3.14159265;
// Longitude and latitude from the body-frame normal, per fragment. Where
// longitude wraps (180 degrees) the screen derivative of u jumps by 1, which
// would pick the smallest mip and draw a line: the derivative is taken from
// whichever of u and u shifted half a turn is continuous there.
vec3 picture(vec3 b) {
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
${GIANT_CHUNK}
void main() {
  vec3 n = normalize(vNormal);
  float mu0 = dot(n, uSunDir);
  float day = max(mu0, 0.0);
  float mu = 1.0;
  if (uGiant > 0.5) {
    mu = clamp(dot(n, normalize(vToEye)), 0.0, 1.0);
    day = giantLight(mu0, mu);
  }
  if (uRings > 0.5) day *= ringShadow();
  // A giant's map is read by planetocentric latitude (the direction from the centre); the others' as before.
  vec3 surface = uMapped > 0.5 ? picture(uGiant > 0.5 ? normalize(vSurface) : normalize(vBody)) : uTint;
  if (uGiant > 0.5 && uFill > 0.5) {
    // The stand-in: everywhere without a map; with one, only where it has no data (black).
    float w = uMapped > 0.5 ? 1.0 - smoothstep(0.015, 0.05, max(surface.r, max(surface.g, surface.b))) : 1.0;
    if (w > 0.0) surface = mix(surface, saturnStandIn(normalize(vSurface)), w);
  }
  vec3 lit = surface * (${NIGHT_LIGHT.toFixed(3)} + (1.0 - ${NIGHT_LIGHT.toFixed(3)}) * day);
  if (uGiant > 0.5) lit = giantHaze(lit, mu, mu0, day);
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
