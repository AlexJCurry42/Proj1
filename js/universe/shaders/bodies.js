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

import { GIANT_LOOK, SATURN_HEXAGON, EARTH_CLOUDS, VENUS_DECK } from '../bodies.js';
import { UNIMAGED_MAX } from '../bodystream.js';
import { VERTEX_HEAD, FRAGMENT_HEAD, FRAME_CHUNK, LATTICE_CHUNK, LOCAL_CHUNK } from './chunks.js';
import { RELIEF_CHUNK } from './relief.js';
import { ATMOSPHERE_CHUNK } from './atmosphere.js';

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
vec2 rot2(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
// Value-noise fbm in [0, 1] whose octaves fade out once one of their cells spans
// under ~2 pixels (px: this pixel's footprint in the same units as p): no shimmer
// far away, and the loop stops there, so a distant globe costs a few octaves.
float fbmAA(vec3 p, float px, int octaves) {
  float s = 0.0, a = 0.5, f = 1.0;
  for (int i = 0; i < 9; i++) {
    if (i >= octaves) break;
    float keep = 1.0 - smoothstep(0.3, 0.75, px * f);
    if (keep <= 0.0) break;
    s += a * keep * (vnoise(p * f + float(i) * 17.3) - 0.5);
    a *= 0.5; f *= 2.03;
  }
  return 0.5 + s * 1.25;
}
// A few small eddies: at most one in a cell of a 3-D lattice on the direction (p, cells about
// ${L.eddyCellDeg} degrees), held by a minority of cells and placed at random inside its cell, so
// they fall in no rows and show no grid. Returns the displacement of the point the flow came from
// (lattice units, along east and north) and, in z, a white storm's core where the eddy holds one.
vec3 eddy(vec3 p, vec3 east, vec3 north) {
  vec3 c = floor(p);
  float h = h31(c + 5.0);
  if (h < ${f(1 - L.eddyShare)}) return vec3(0.0);
  vec3 o3 = p - c - (0.3 + 0.4 * vec3(h31(c + 13.0), h31(c + 29.0), h31(c + 47.0)));
  vec2 o = vec2(dot(o3, east), dot(o3, north));
  float h2 = h31(c + 61.0), R = 0.08 + 0.1 * h2, r = length(o3);
  float g = exp(-r * r / (R * R)) * smoothstep(0.3, 0.2, r);
  vec2 d = rot2(o, (h2 < 0.5 ? 1.0 : -1.0) * (1.5 + 2.0 * h2) * g) - o;
  // A storm's core: round, or drawn out a little along the flow into a short streak.
  float core = h > ${f(1 - 0.25 * L.eddyShare)} ? smoothstep(0.6 * R, 0.25 * R, length(vec2(o.x / (1.0 + 2.5 * h31(c + 71.0)), o.y))) : 0.0;
  return vec3(d, core);
}
// Small round cloud tops: one in some cells of a 3-D lattice, kept inside its cell (no grid shows).
float speckle(vec3 p) {
  vec3 c = floor(p), f = p - c;
  float h = h31(c + 41.0);
  vec3 at = 0.3 + 0.4 * vec3(h31(c + 3.0), h31(c + 9.0), h31(c + 27.0));
  float r = 0.08 + 0.12 * h;
  return h > 0.55 ? smoothstep(r, 0.5 * r, length(f - at)) : 0.0;
}
// sc: the planetocentric direction, body frame. Planetographic latitude
// (the latitude of the surface normal) is what the bands follow. Everything is
// noise or cells on the 3-D direction: no seam at longitude 0 or at the pole.
vec3 saturnStandIn(vec3 sc) {
  vec3 nb = normalize(vec3(sc.xy, sc.z * uPolarFlat));
  float rxy = length(nb.xy);
  float colat = degrees(atan(rxy, nb.z)), lat = 90.0 - colat, alat = abs(lat);
  float lon = atan(nb.y, nb.x);
  // This pixel's footprint on the unit sphere (radians), and in degrees.
  float px = max(length(fwidth(nb)), 1e-7), pxd = degrees(px);
  float detail = 1.0 - smoothstep(0.25, 1.2, pxd);
  // The north polar hexagon (${H.sides} sides, its flat sides at ${H.latDeg} N): its own "radius" q.
  float sector = 2.0 * PI / ${f(H.sides)};
  float qh = colat * cos(mod(lon - ${f(H.rotationRad)}, sector) - sector * 0.5);
  float apothem = 90.0 - ${f(H.latDeg)};
  // Near the hexagon the bands take its shape; further out they are round.
  float hexShape = lat > 0.0 ? 1.0 - smoothstep(apothem + 4.0, apothem + 22.0, colat) : 0.0;
  float latB = 90.0 - mix(colat, qh, hexShape);
  // How stirred the flow is: calm in the mid-latitudes, more toward the pole.
  float stir = mix(${f(L.stirMid)}, 1.0, smoothstep(30.0, 68.0, lat));
  // 1. A few eddies curl the flow about them before anything is read.
  vec3 east = vec3(-sin(lon), cos(lon), 0.0), north = vec3(-nb.z * cos(lon), -nb.z * sin(lon), rxy);
  float K = ${f(+(180 / Math.PI / L.eddyCellDeg).toFixed(4))};
  vec3 vx = colat > 4.0 ? eddy(nb * K, east, north) * vec3(stir * detail, stir * detail, detail) : vec3(0.0);
  vec3 w = normalize(nb + (vx.x * east + vx.y * north) / K);
  float vlat = degrees(vx.y / K);
  // 2. Shear: each band slides along its latitude against its neighbours (streaks are drawn out
  //    along the flow); near the pole the flow winds into a gentle spiral.
  float twist = ${f(L.bandShear)} * sin(radians(lat) * 14.0) + ${f(L.polarTwist)} * exp(-colat / 7.0) + exp(-colat / 18.0);
  w.xy = rot2(w.xy, twist);
  // Stretched along longitude (z carries latitude away from the pole): streaks, not blobs.
  vec3 q = vec3(w.xy, w.z * ${f(L.stretch)});
  float pxs = px * mix(1.0, ${f(L.stretch)}, rxy);
  // 3. Lightly domain-warped fbm: band edges wave gently.
  vec3 o = vec3(fbmAA(q * 3.0, pxs * 3.0, 3), fbmAA(q * 3.0 + 5.2, pxs * 3.0, 3), 0.0);
  float m = fbmAA(q * 6.0 + 1.6 * (o - 0.5), pxs * 6.0, 5);
  latB += vlat + (m - 0.5) * stir * ${f(L.edgeWarpDeg)};
  // 4. Zonal bands: cream, peach and pale gold, soft-edged.
  float r = radians(latB);
  float b1 = sin(r * 14.0 + 0.4), b2 = sin(r * 31.0 + 1.7), b3 = sin(r * 67.0 + 0.3);
  vec3 cream = ${v3(L.cream)}, butter = ${v3(L.butterscotch)}, pale = ${v3(L.pale)}, peach = ${v3(L.peach)};
  vec3 col = mix(cream, butter, clamp(0.45 + 0.3 * b1 + 0.17 * b2 + 0.1 * b3, 0.0, 1.0));
  col = mix(col, peach, 0.5 * smoothstep(0.2, 0.9, b3) * (1.0 - smoothstep(50.0, 70.0, alat)));
  col = mix(col, pale, 0.55 * (1.0 - smoothstep(6.0, 16.0, abs(latB))));
  col = mix(col, butter, 0.2 * smoothstep(14.0, 24.0, latB) * (1.0 - smoothstep(34.0, 44.0, latB)));
  col = mix(col, ${v3(L.greyCream)}, 0.6 * smoothstep(46.0, 62.0, alat) * (1.0 - hexShape));
  // Toward the hexagon, soft ochre and cream rings with faint lanes.
  float polarRings = smoothstep(52.0, 66.0, lat);
  col = mix(col, mix(${v3(L.ochre)}, pale, 0.55 + 0.45 * b2), polarRings * 0.25);
  col *= 1.0 - polarRings * 0.08 * smoothstep(0.55, 0.95, b3);
  // 5. Streaks: noise drawn out along the flow, finer ones fading in close up; a few thin pale ones.
  float fil = fbmAA(q * 16.0 + 1.0 * (o - 0.5), pxs * 16.0, 8);
  float ridge = 1.0 - abs(2.0 * fil - 1.0);
  col *= 1.0 + (fil - 0.5) * 0.18 * detail;
  col = mix(col, pale * 1.06, detail * stir * 0.2 * pow(ridge, 8.0));
  // Fine speckle: small bright cloud tops where a pixel is small enough to hold them, and toward the pole.
  col = mix(col, pale * 1.1, 0.2 * speckle(w * 240.0) * (1.0 - smoothstep(0.05, 0.14, pxd)));
  if (lat > 58.0 && pxd < 0.35) col = mix(col, pale * 1.1, 0.25 * smoothstep(58.0, 70.0, lat) * speckle(w * 90.0) * (1.0 - smoothstep(0.12, 0.35, pxd)));
  // 6. Storms: the small white cores of a few eddies.
  col = mix(col, pale * 1.12, clamp(vx.z, 0.0, 1.0) * 0.6);
  // 7. The ribbon: a thin bright line near ${L.ribbonLatDeg} N with small waves and a faint darker edge on its equator side.
  float rl = ${f(L.ribbonLatDeg)} + 0.5 * sin(lon * 9.0 + 0.9 * sin(lon * 4.0)) + 0.15 * sin(lon * 31.0 + 1.3) + 0.6 * (o.x - 0.5);
  float d = lat + vlat + (m - 0.5) * 0.4 - rl;
  float rw = max(0.12, 0.6 * pxd * pxd);
  col = mix(col, pale * 1.18, (0.55 + 0.25 * fil) * exp(-d * d / rw) * (0.4 + 0.6 * detail));
  col *= 1.0 - detail * 0.07 * exp(-(d + 0.7) * (d + 0.7) / 0.3);
  // 8. The north polar region: a paler blue collar round the hexagon, and inside it smooth deep blue
  //    with faint banding that follows its sides, fine speckle and a small dark eye.
  if (colat < apothem + 26.0) {
    vec3 blue = ${v3(L.polarBlue)}, deep = ${v3(L.hexBlue)};
    float edge = qh + 0.7 * (m - 0.5) + 0.4 * (fil - 0.5);
    col = mix(col, mix(col, ${v3(L.collarBlue)}, 0.75), smoothstep(apothem + 13.0, apothem + 1.0, edge) * (0.75 + 0.25 * fil));
    float lane = edge - apothem - 0.6;
    col *= 1.0 - detail * 0.08 * exp(-lane * lane / 0.05);   // a faint lane hugging it
    float ew = max(0.15, 1.5 * pxd);
    float inside = smoothstep(apothem + ew, apothem - ew, edge);
    if (inside > 0.0) {
      vec2 sp = rot2(normalize(w).xy, 2.0 * exp(-colat / 4.0));   // the spiral's gentle winding
      float t = fbmAA(vec3(sp * 25.0, 1.3), px * 25.0, 5);
      float rings = sin(qh * 3.1 + 1.5 * (t - 0.5) + 0.8 * sin(lon * 3.0 - 2.0 * log(colat + 0.5)));
      vec3 hexCol = mix(blue, deep, 0.45 + 0.4 * smoothstep(apothem - 1.0, 2.0, qh));
      hexCol *= 0.95 + detail * (0.06 * rings * t + 0.34 * (t - 0.5));
      hexCol = mix(hexCol, ${v3(L.gold)}, 0.06 * smoothstep(0.6, 0.75, t) * detail);   // a faint warm tint
      hexCol = mix(hexCol, blue * 1.4, 0.3 * speckle(w * 300.0) * (1.0 - smoothstep(0.05, 0.14, pxd)));
      // The eye: a small dark vortex at the pole.
      hexCol = mix(hexCol, deep * 0.6, 0.5 * (1.0 - smoothstep(0.8, 3.0, colat)));
      hexCol = mix(hexCol, ${v3(L.eye)}, 1.0 - smoothstep(0.2, 1.1, colat));
      col = mix(col, hexCol, inside);
    }
    col = mix(col, pale, detail * 0.1 * exp(-(edge - apothem - 0.25) * (edge - apothem - 0.25) / 0.06));   // the jet: a thin pale rim
  }
  // The south pole: a cooler grey-tan cap and a small dark vortex.
  float scol = 90.0 + lat;
  col = mix(col, ${v3(L.greyCream)} * 0.85, smoothstep(22.0, 6.0, scol));
  col *= 1.0 - 0.3 * detail * (1.0 - smoothstep(0.0, 1.5, scol));
  return col;
}
`;

/** A body's small picture (equirectangular, centred on longitude 0, top row north), read by direction: the far view, and what a tile fades in from. */
const PICTURE_CHUNK = `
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
`;

/** Light on the night side: none from the Sun, a trace so the limb still reads against the sky. */
export const NIGHT_LIGHT = 0.03;

/**
 * The day term's toe, in mu0 (the cosine of the Sun's zenith angle). The globes are lit in display units, so Lambert's
 * max(mu0, 0) ran down to the night's floor in a straight ramp and met it at a corner, which the eye reads as a
 * hard-edged dark band just past the terminator (a Mach band) on every globe, with or without air. Over the last
 * TERMINATOR_TOE of mu0 the light now falls to nothing with zero slope instead (a cubic matching the ramp's value and
 * slope where it starts): no light past the terminator, nothing changed where mu0 >= TERMINATOR_TOE (about 7 degrees
 * of Sun). A display choice (illustrative); terminatorDay is the JS twin of the GLSL.
 */
export const TERMINATOR_TOE = 0.12;
/** @param {number} mu0 */
export function terminatorDay(mu0) {
  const w = TERMINATOR_TOE;
  if (mu0 >= w) return mu0;
  if (mu0 <= 0) return 0;
  return mu0 * mu0 * (2 * w - mu0) / (w * w);
}
const TERMINATOR_CHUNK = `
float terminatorDay(float mu0) {
  const float W = ${f(TERMINATOR_TOE)};
  float x = clamp(mu0, 0.0, W);
  return mu0 >= W ? mu0 : x * x * (2.0 * W - x) / (W * W);
}
`;

/**
 * Venus's cloud deck (bodies.js VENUS_DECK): the brightness factor at a direction from the centre (body frame, unit),
 * 1 everywhere but for the SIMULATED streaks and polar collars when `simulated` (off under "Real data only").
 * The JS twin of the GLSL venusDeck.
 * @param {readonly number[]} d @param {boolean} simulated
 */
export function venusDeck(d, simulated) {
  if (!simulated) return 1;
  const lat = Math.asin(Math.max(-1, Math.min(1, d[2]))), lon = Math.atan2(d[1], d[0]);
  const s = 0.6 * Math.sin(lat * 9 + 1.3 * Math.sin(lon + lat * 2)) + 0.4 * Math.sin(lat * 19 - lon * 2 + 0.8 * Math.sin(lon * 3 + lat * 5));
  const t = Math.max(0, Math.min(1, (Math.abs(d[2]) - VENUS_DECK.polarFrom) / (1 - VENUS_DECK.polarFrom)));
  return 1 + VENUS_DECK.streak * s + VENUS_DECK.polar * t * t * (3 - 2 * t);
}
const VENUS_DECK_CHUNK = `
float venusDeck(vec3 d, float simulated) {
  if (simulated < 0.5) return 1.0;
  float lat = asin(clamp(d.z, -1.0, 1.0)), lon = atan(d.y, d.x);
  float s = 0.6 * sin(lat * 9.0 + 1.3 * sin(lon + lat * 2.0)) + 0.4 * sin(lat * 19.0 - lon * 2.0 + 0.8 * sin(lon * 3.0 + lat * 5.0));
  float t = clamp((abs(d.z) - ${f(VENUS_DECK.polarFrom)}) / ${f(1 - VENUS_DECK.polarFrom)}, 0.0, 1.0);
  return 1.0 + ${f(VENUS_DECK.streak)} * s + ${f(VENUS_DECK.polar)} * t * t * (3.0 - 2.0 * t);
}
`;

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
uniform float uRingSunAngle;     // the Sun's angular radius seen from the body, radians (the shadow's penumbra)
uniform float uGiant;    // 1 for a gas giant (Saturn): its own light (limb darkening, haze rim, soft terminator)
uniform float uFill;     // 1: Saturn's illustrative stand-in where there is no map, or where the map has no data
uniform float uPolarFlat; // (a / c)^2: planetocentric -> planetographic latitude
uniform vec3 uShape;     // (1, 1, c / a), as the vertex shader's
uniform vec3 uEyeBody;   // the eye, body frame, units of a (the atmosphere)
uniform vec3 uSunBody;   // toward the Sun, body frame, unit (the atmosphere)
uniform vec2 uDeck;      // Venus's cloud deck: x 1 to draw it (the tint as cloud tops), y 1 for its simulated streaks
in vec3 vBody;
in vec3 vSurface;
in vec3 vToEye;
out vec4 outColour;
const float PI = 3.14159265;
${ATMOSPHERE_CHUNK}${PICTURE_CHUNK}${TERMINATOR_CHUNK}// Sunlight let through the rings to this point of the globe (1 where its ray toward the Sun misses them).
float ringShadow() {
  vec3 s = transpose(uBodyRot) * uSunDir;
  float t = -vSurface.z / (abs(s.z) > 1e-5 ? s.z : 1e-5);
  vec2 c = vSurface.xy + t * s.xy;
  float r = length(c), span = uRingRange.y - uRingRange.x;
  float u = (r - uRingRange.x) / span;
  // The penumbra: the Sun's disc from here, projected onto the ring plane, along the radius (layers/rings.js ringPenumbraU).
  float along = abs(dot(c, s.xy)) / max(r * length(s.xy), 1e-6);
  float w = max(t, 0.0) * uRingSunAngle;
  float pen = length(vec2(w / max(abs(s.z), 1e-3) * along, w * sqrt(max(0.0, 1.0 - along * along)))) / span;
  // The footprint of this pixel on the ring plane, or the penumbra if wider, picks the profile's mip level (a box
  // filter): a soft, unaliased shadow.
  float dx = dFdx(u), dy = dFdy(u);
  vec4 prof = textureGrad(uRingProfile, vec2(u, 0.5), vec2(max(abs(dx), 2.0 * pen), 0.0), vec2(dy, 0.0));
  float tau = -log(max(1.0 - prof.a, 1.0 / 255.0));
  return t > 0.0 && u >= 0.0 && u <= 1.0 ? exp(-tau / max(abs(s.z), 1e-3)) : 1.0;
}
${GIANT_CHUNK}${VENUS_DECK_CHUNK}
void main() {
  vec3 n = normalize(vNormal);
  float mu0 = dot(n, uSunDir);
  float day = terminatorDay(mu0);
  float mu = 1.0;
  if (uGiant > 0.5) {
    mu = clamp(dot(n, normalize(vToEye)), 0.0, 1.0);
    day = giantLight(mu0, mu);
  }
  if (uRings > 0.5) day *= ringShadow();
  // A picture is read by planetocentric latitude (the direction from the centre to this point), as the tiles are.
  vec3 surface = uMapped > 0.5 ? picture(normalize(vSurface)) : uTint;
  if (uDeck.x > 0.5) surface = uTint * venusDeck(normalize(vSurface), uDeck.y);
  if (uGiant > 0.5 && uFill > 0.5) {
    // The stand-in: everywhere without a map; with one, only where it has no data (black).
    float w = uMapped > 0.5 ? 1.0 - smoothstep(0.015, 0.05, max(surface.r, max(surface.g, surface.b))) : 1.0;
    if (w > 0.0) surface = mix(surface, saturnStandIn(normalize(vSurface)), w);
  }
  // The air (shaders/atmosphere.js; uAtmOn 0 for a body without): the sunlight through it, then the haze.
  vec3 inv = vec3(1.0, 1.0, 1.0 / uShape.z), pS = normalize(vSurface * inv);
  vec3 lit = surface * (${NIGHT_LIGHT.toFixed(3)} + (1.0 - ${NIGHT_LIGHT.toFixed(3)}) * day * atmSunlight(pS, uSunBody));
  if (uGiant > 0.5) lit = giantHaze(lit, mu, mu0, day);
  lit = atmAerial(lit, pS, uEyeBody * inv, uSunBody);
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

/**
 * A tiled globe (bodystream.js, FORMATS.md section 6): one patch per drawn tile, all from one shared
 * TILE_GRID x TILE_GRID grid (geometry.js tileGrid) with a skirt round its edge (z = 1) that hides the
 * cracks between neighbours of different levels. Each patch is placed from its own origin, the tile's
 * centre on the surface (bindLocal in float64), so its vertices stay small numbers close up.
 */
/** Where the direction d (unit, body frame) from the centre meets the spheroid uShape, in units of a (layers/bodies.js spheroidScale). */
const SPHEROID_CHUNK = `
float spheroidScale(vec3 d) { return inversesqrt(dot(d / uShape, d / uShape)); }
`;

export const TILE_VERTEX = `${VERTEX_HEAD}${FRAME_CHUNK}${LOCAL_CHUNK}
in vec3 aPos;           // the patch grid, body-local: (p, q, skirt): p from the tile's left, q from its top, 0..1; skirt 1 on the hanging edge
uniform mat3 uBodyRot;  // body frame -> world axes
uniform vec3 uShape;    // (1, 1, c / a)
${SPHEROID_CHUNK}uniform mat3 uFace;     // the face's centre, right and up axes (columns), body frame
uniform vec4 uBounds;   // a0, a1, b0, b1 of the tile
uniform vec3 uOrigin;   // the patch origin: the tile's centre direction where it meets the spheroid, body frame, units of a
uniform float uSkirt;   // how far the skirt hangs, units of a
out vec2 vPQ;
out vec3 vNormal;
out vec3 vBody;
void main() {
  float a = mix(uBounds.x, uBounds.y, aPos.x), b = mix(uBounds.w, uBounds.z, aPos.y);
  vec3 d = normalize(uFace[0] + tan(0.78539816 * a) * uFace[1] + tan(0.78539816 * b) * uFace[2]);
  // d is the texel's PLANETOCENTRIC direction (the tiles' convention): the point is where it meets the spheroid
  // (x^2 + y^2 + (z a / c)^2 = 1), and the light takes the spheroid's normal there, (x, y, z (a / c)^2).
  vec3 s = d * spheroidScale(d) * (1.0 - aPos.z * uSkirt);
  vPQ = aPos.xy;
  vBody = d;
  vNormal = uBodyRot * normalize(d / (uShape * uShape));
  gl_Position = projectEye(localToEye(uBodyRot * (s - uOrigin)));
}
`;


// ---------------------------------------------------------------- Earth's night side and Sun glint

/**
 * Earth's night lights on the tiled globe (the earthx channel: R lights, relative radiance (R/255)^2; G water
 * fraction; B simulated fraction; FORMATS.md section 6). Display choices, not measurements: the bodies are drawn
 * straight to the screen with the scene's fixed light (exposure.js: the Solar System keeps its own brightness, it
 * does not go through the web's HDR exposure), so the lights are put on a display scale of their own:
 *  - they fade in as the Sun sinks below the local horizon: none while it is up (mu0 >= 0, so never on the day
 *    side), in full once it is `fullBelowDeg` down (nautical twilight), smoothly in between;
 *  - shown = colour * (1 - exp(-gain * relative radiance)): the source's brightest lights reach 1 - exp(-gain) of
 *    white, never clipped; faint towns stay faint (the curve is linear near 0);
 *  - warm: a sodium-and-LED mix, the brightest cores whiter. Illustrative colours: the composite's brightness only.
 */
export const EARTH_LIGHTS = Object.freeze({
  fullBelowDeg: 10,
  gain: 1.6,
  warm: Object.freeze([1.0, 0.66, 0.34]),
  core: Object.freeze([1.0, 0.88, 0.7])
});

/**
 * The Sun's glint on water: COMPUTED LIGHTING, not data (the card says so). A microfacet sea: Beckmann slopes of
 * the Cox and Munk (1954) clean-surface variance, sigma^2 = 0.003 + 0.00512 U for a wind of U m/s (ILLUSTRATIVE:
 * one wind everywhere, `windMs`), Schlick's Fresnel term from water's normal-incidence reflectance (0.02, n = 1.33)
 * and Smith-Schlick masking. In the scene's units (white Lambert ground under an overhead Sun = 1) the glint's
 * radiance factor is pi F D G / (4 mu): about 0.13 with the Sun and the eye overhead, brighter toward grazing
 * angles where the Fresnel term grows (never dimmed at the limb by a fudge). Shown as 1 - exp(-glint) of white.
 * Water only (the channel's G); land stays matte.
 */
export const SEA_GLINT = Object.freeze({
  windMs: 7,
  slopeVariance: 0.003 + 0.00512 * 7,
  f0: 0.02,
  minMu: 0.02,
  sun: Object.freeze([1.0, 0.97, 0.92])
});

const smoothstepJs = (/** @type {number} */ e0, /** @type {number} */ e1, /** @type {number} */ x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
const LIGHTS_FULL_MU0 = -Math.sin(EARTH_LIGHTS.fullBelowDeg * Math.PI / 180);
const GLINT_K = Math.sqrt(SEA_GLINT.slopeVariance) * Math.sqrt(2 / Math.PI);

/** How much of the night lights shows at a point whose Sun is mu0 = cos(zenith angle) (JS twin of the GLSL). @param {number} mu0 */
export const nightLightsWeight = (mu0) => 1 - smoothstepJs(LIGHTS_FULL_MU0, 0, mu0);

/** The lights' display level, 0..1 of white, from relative radiance (0..1). @param {number} rel */
export const lightsDisplay = (rel) => 1 - Math.exp(-EARTH_LIGHTS.gain * Math.max(0, rel));

/**
 * The glint's radiance factor (JS twin of the GLSL): mu0, mu the cosines of the Sun's and the eye's angles from
 * the normal, nh the normal against the half vector, vh the eye against it.
 * @param {number} mu0 @param {number} mu @param {number} nh @param {number} vh
 */
export function seaGlint(mu0, mu, nh, vh) {
  if (mu0 <= 0 || mu <= 0 || nh <= 0) return 0;
  const m2 = SEA_GLINT.slopeVariance, k = GLINT_K, m = Math.max(mu, SEA_GLINT.minMu), c2 = nh * nh;
  const d = Math.exp(-(1 - c2) / (c2 * m2)) / (c2 * c2);                    // pi m^2 times Beckmann's D
  const f = SEA_GLINT.f0 + (1 - SEA_GLINT.f0) * (1 - Math.max(0, vh)) ** 5;
  const g = mu0 / (mu0 * (1 - k) + k) * (m / (m * (1 - k) + k));
  return f * g * d / (4 * m * m2);
}

/** The GLSL twin of EARTH_LIGHTS, SEA_GLINT, nightLightsWeight, lightsDisplay and seaGlint (TILE_* with earthx). */
const EARTHX_CHUNK = `
const float LIGHTS_FULL_MU0 = ${f(+LIGHTS_FULL_MU0.toFixed(6))};
const float LIGHTS_GAIN = ${f(EARTH_LIGHTS.gain)};
const vec3 LIGHTS_WARM = ${v3(EARTH_LIGHTS.warm)};
const vec3 LIGHTS_CORE = ${v3(EARTH_LIGHTS.core)};
const float GLINT_M2 = ${f(+SEA_GLINT.slopeVariance.toFixed(6))};
const float GLINT_K = ${f(+GLINT_K.toFixed(6))};
const float GLINT_F0 = ${f(SEA_GLINT.f0)};
const float GLINT_MIN_MU = ${f(SEA_GLINT.minMu)};
const vec3 GLINT_SUN = ${v3(SEA_GLINT.sun)};
float nightLightsWeight(float mu0) { return 1.0 - smoothstep(LIGHTS_FULL_MU0, 0.0, mu0); }
float seaGlint(float mu0, float mu, float nh, float vh) {
  if (mu0 <= 0.0 || mu <= 0.0 || nh <= 0.0) return 0.0;
  float m = max(mu, GLINT_MIN_MU), c2 = nh * nh;
  float d = exp(-(1.0 - c2) / (c2 * GLINT_M2)) / (c2 * c2);
  float fr = GLINT_F0 + (1.0 - GLINT_F0) * pow(1.0 - max(vh, 0.0), 5.0);
  float g = mu0 / (mu0 * (1.0 - GLINT_K) + GLINT_K) * (m / (m * (1.0 - GLINT_K) + GLINT_K));
  return fr * g * d / (4.0 * m * GLINT_M2);
}
// The night lights and the glint added to the lit ground. x: the earthx texel (R lights coded, G water, B simulated);
// n: the smooth spheroid's normal (the sea is flat at a tile's scale); realOnly 1: what the data flag simulated is left out;
// sunTint: the sunlight let through the air (atmSunlight; 1 without), on the glint as on the ground.
vec3 earthNightAndGlint(vec3 lit, vec3 x, vec3 n, vec3 toSun, vec3 toEye, float realOnly, vec3 sunTint) {
  float keep = 1.0 - realOnly * step(0.5 / 255.0, x.b);
  float rel = x.r * x.r * keep;
  float mu0 = dot(n, toSun);
  vec3 lights = mix(LIGHTS_WARM, LIGHTS_CORE, smoothstep(0.25, 1.0, rel)) * (1.0 - exp(-LIGHTS_GAIN * rel)) * nightLightsWeight(mu0);
  vec3 h = normalize(toSun + toEye);
  float glint = seaGlint(mu0, dot(n, toEye), dot(n, h), dot(toEye, h));
  return lit + lights + x.g * keep * (1.0 - exp(-glint)) * GLINT_SUN * sunTint;
}
`;

// ---------------------------------------------------------------- the tiled globe's fragment programs

/**
 * A tile read over this pixel's footprint (the tile programs and the clouds'; needs `in vec2 vPQ`). The tile arrays
 * have no mipmaps (bodystream.js createTileArrays): while a texel covers a pixel or more, which the level of detail
 * aims at, the read is one bilinear tap, as before; on a small globe drawn from level 0 (coarse tiles below
 * TILE_START_PX, bodystream.js tileMode) a texel can be a fraction of a pixel, and an n x n grid of taps (n the
 * footprint in texels, at most TILE_TAPS_MAX) spread over the footprint averages it, so the coarse tiles of a small
 * globe do not shimmer (a box filter, as a mip level would be, without its GPU memory). sq 1: R is a square-root
 * code (earthx's lights, relative radiance R^2): the radiances are averaged, the light kept, and the code of the
 * mean returned. gPQx, gPQy: dFdx, dFdy of vPQ, set at the top of main (derivatives in uniform control flow).
 */
export const TILE_TAPS_MAX = 4;
const TILE_TAPS_CHUNK = `
vec2 gPQx, gPQy;
vec3 tileTaps(sampler2DArray t, vec4 w, float sq) {
  vec2 uv = w.zw + w.y * vPQ, ex = w.y * gPQx, ey = w.y * gPQy;
  float span = max(length(ex), length(ey)) * 256.0;
  if (span <= 1.0) return textureLod(t, vec3(uv, w.x), 0.0).rgb;
  int n = int(min(ceil(span), ${f(TILE_TAPS_MAX)}));
  vec3 s = vec3(0.0);
  for (int j = 0; j < ${TILE_TAPS_MAX}; j++) {
    if (j >= n) break;
    for (int i = 0; i < ${TILE_TAPS_MAX}; i++) {
      if (i >= n) break;
      vec2 o = ((float(i) + 0.5) / float(n) - 0.5) * ex + ((float(j) + 0.5) / float(n) - 0.5) * ey;
      vec3 c = textureLod(t, vec3(uv + o, w.x), 0.0).rgb;
      c.r = mix(c.r, c.r * c.r, sq);
      s += c;
    }
  }
  s /= float(n * n);
  s.r = mix(s.r, sqrt(s.r), sq);
  return s;
}
`;

/**
 * The fragment program of a tiled globe, by what its index lists (layers/bodies.js picks one per body):
 *  - neither relief nor earthx: TILE_FRAGMENT, the colour lit by the Sun in world axes;
 *  - relief (aux, RELIEF_CHUNK): normals from the aux tile, light worked out in the BODY frame (the sphere normal is
 *    the vertex direction, the Sun and the eye given in body axes); the Moon (uLunar 1) in the illustrative
 *    airless-body light (reliefLunarLight), any other body Lambert with the relief normal;
 *  - earthx (EARTHX_CHUNK): Earth's night lights and the Sun's glint on its water, added to the lit ground.
 * Each data channel X (Aux, Earthx) has the same uniforms: uXSrc / uXUnder (the arrays), uXWin / uXUnderWin
 * (bodytiles.js tileUvWindow at the channel's level), uXFade (0: nothing loaded) and uXUnderOn (0: nothing
 * under). Every variant carries the atmosphere (shaders/atmosphere.js, ATMOSPHERE_CHUNK), switched per body by
 * uAtmOn: the sunlight through the air on the day term (and the glint), then the haze between the ground and the
 * eye (atmAerial) last. Clouds (BODIES-PLAN 9) are one more channel here and one more name in bodystream.js
 * EXTRA_CHANNELS; they are drawn on their own over the globe (CLOUD_*, below), hazed there by the same atmAerial.
 * holes: a map with unimaged areas (the index's unimaged_fraction): in a tile that has some (uHoles), its black texels
 * (brightest channel <= UNIMAGED_MAX) are drawn as uHoleGrey, a neutral dark grey, over a soft edge (a 9-tap mask a few
 * texels wide), then lit like the ground. Nothing is invented on them.
 * The point is where the texel's planetocentric direction meets the spheroid; the light uses the spheroid's normal.
 * @param {{relief?: boolean, earthx?: boolean, holes?: boolean}} [opts]
 */
export function tileFragment({ relief = false, earthx = false, holes = false } = {}) {
  const bodyFrame = relief || earthx;
  const extra = (/** @type {string} */ x, /** @type {string} */ what) => `uniform sampler2DArray u${x}Src;   // ${what} (or the ancestor standing in for it)
uniform sampler2DArray u${x}Under; // what it fades in over
uniform vec4 u${x}Win;           // layer, scale, offsetS, offsetT (bodytiles.js tileUvWindow at the channel's level)
uniform vec4 u${x}UnderWin;
uniform float u${x}Fade;         // 0: nothing loaded; 1: the channel tile
uniform float u${x}UnderOn;      // 1: u${x}Under holds the channel; 0: nothing under
`;
  return `${FRAGMENT_HEAD}
precision highp sampler2DArray;
in vec2 vPQ;
in vec3 vNormal;
in vec3 vBody;
uniform sampler2DArray uSrc;    // the array holding the tile (or the ancestor standing in for it)
uniform sampler2DArray uUnder;  // the array holding what it fades in over
uniform vec4 uSrcWin;           // layer, scale, offsetS, offsetT (bodytiles.js tileUvWindow)
uniform vec4 uUnderWin;
uniform float uFade;            // 0..1: src over under
uniform float uUnderPicture;    // 1: under is the body's small picture (or its tint without one)
uniform float uOver;            // 0..1: the tiles' share over the far picture (bodystream.js coarseShare; 1 close up)
uniform sampler2D uMap;
uniform float uMapped;
uniform vec3 uTint;
uniform vec3 uShape;            // (1, 1, c / a): the spheroid, as the vertex shader's
${SPHEROID_CHUNK}uniform vec3 uSunBody;          // toward the Sun, body frame, unit
uniform vec3 uEyeBody;          // the eye, body frame, units of the equatorial radius, from the body's centre
${bodyFrame ? '' : `uniform vec3 uSunDir;
`}${relief ? `${extra('Aux', 'the aux tile')}uniform vec3 uFaceRight;        // the patch's cube face's right axis (bodytiles.js faceAxes(face).r), body frame
uniform float uLunar;           // 1: the illustrative airless-body light (the Moon)
` : ''}${earthx ? `${extra('Earthx', 'the earthx tile')}uniform float uRealOnly;        // 1: "Real data only": lights and water the data flag simulated are left out
` : ''}${holes ? `uniform vec2 uHoles;            // 1 where the index gives the tile (x: src, y: under) unimaged texels
uniform float uHoleGrey;        // the grey an unimaged texel is shown in (bodystream.js UNIMAGED_GREY)
` : ''}out vec4 outColour;
const float PI = 3.14159265;
${ATMOSPHERE_CHUNK}${PICTURE_CHUNK}${TERMINATOR_CHUNK}
${relief ? RELIEF_CHUNK : ''}${earthx ? EARTHX_CHUNK : ''}${TILE_TAPS_CHUNK}
vec3 tileColour(sampler2DArray t, vec4 w) { return tileTaps(t, w, 0.0); }
${holes ? `// How much of this point is unimaged (0..1): black texels (bodystream.js UNIMAGED_MAX) averaged over nine taps up to
// four texels apart, so the hole's edge is soft rather than a hard black line (and next to it nothing is darker than the grey).
float holeAt(sampler2DArray t, vec4 w, vec2 o) {
  vec3 c = texture(t, vec3(w.zw + w.y * vPQ + o, w.x)).rgb;
  return 1.0 - smoothstep(${f(+(UNIMAGED_MAX).toFixed(5))}, ${f(+(UNIMAGED_MAX * 3).toFixed(5))}, max(c.r, max(c.g, c.b)));
}
float holeMask(sampler2DArray t, vec4 w) {
  const float e = 2.0 / 256.0, g = 4.0 / 256.0;
  return (holeAt(t, w, vec2(0.0)) * 2.0 + holeAt(t, w, vec2(e, 0.0)) + holeAt(t, w, vec2(-e, 0.0)) + holeAt(t, w, vec2(0.0, e)) +
    holeAt(t, w, vec2(0.0, -e)) + holeAt(t, w, vec2(g, g)) + holeAt(t, w, vec2(-g, g)) + holeAt(t, w, vec2(g, -g)) +
    holeAt(t, w, vec2(-g, -g))) / 10.0;
}
` : ''}void main() {
  gPQx = dFdx(vPQ); gPQy = dFdy(vPQ);
${bodyFrame ? '' : `  vec3 n = normalize(vNormal);
  float day = terminatorDay(dot(n, uSunDir));
`}  // The picture is read in every fragment (derivatives must be taken in uniform control flow).
  vec3 far = uMapped > 0.5 ? picture(normalize(vBody)) : uTint;
  vec3 under = uUnderPicture > 0.5 ? far : tileColour(uUnder, uUnderWin);
  vec3 surface = uFade > 0.0 ? mix(under, tileColour(uSrc, uSrcWin), uFade) : under;
${holes ? `  float holeU = uUnderPicture < 0.5 && uHoles.y > 0.5 ? holeMask(uUnder, uUnderWin) : 0.0;
  float holeS = uFade > 0.0 && uHoles.x > 0.5 ? holeMask(uSrc, uSrcWin) : 0.0;
  float hole = uFade > 0.0 ? mix(holeU, holeS, uFade) : holeU;
  // Near a hole nothing is darker than the grey: the resampled texels at its edge (dark, not black) draw no black line.
  surface = max(mix(surface, vec3(uHoleGrey), hole), vec3(uHoleGrey) * smoothstep(0.0, 0.2, hole));
` : ''}  // A small globe (coarse tiles): the far picture until the globe has grown past the gate, the tiles over it as it grows.
  surface = mix(far, surface, uOver);
${bodyFrame ? `  vec3 d = normalize(vBody);                       // the direction the colour texel was found from
  vec3 dS = normalize(d / (uShape * uShape));      // the smooth spheroid's normal where d meets it
  vec3 toEye = normalize(uEyeBody - d * spheroidScale(d));
${relief ? `  vec3 ntsUnder = uAuxUnderOn > 0.5 ? reliefNormalTS(tileColour(uAuxUnder, uAuxUnderWin)) : vec3(0.0, 0.0, 1.0);
  vec3 nts = uAuxFade > 0.0 ? normalize(mix(ntsUnder, reliefNormalTS(tileColour(uAuxSrc, uAuxWin)), uAuxFade)) : ntsUnder;
  vec3 nB = reliefToBody(d, uFaceRight, nts);     // the writer's frame: N = d (bodyrelief.py)
  float day = uLunar > 0.5 ? reliefLunarLight(nB, dS, uSunBody, toEye)
    : terminatorDay(dot(nB, uSunBody)) * smoothstep(-RELIEF_TERMINATOR_SOFTNESS, RELIEF_TERMINATOR_SOFTNESS, dot(dS, uSunBody));
` : `  float day = terminatorDay(dot(dS, uSunBody));
`}` : ''}  // The air: sphere space (z over c / a) makes the ground the unit sphere; this point (d where it meets the spheroid) is there.
  vec3 inv = vec3(1.0, 1.0, 1.0 / uShape.z), pS = normalize(normalize(vBody) * inv);
  vec3 sunTint = atmSunlight(pS, uSunBody);
  vec3 colour = surface * (${NIGHT_LIGHT.toFixed(3)} + (1.0 - ${NIGHT_LIGHT.toFixed(3)}) * day * sunTint);
${earthx ? `  vec3 xUnder = uEarthxUnderOn > 0.5 ? tileTaps(uEarthxUnder, uEarthxUnderWin, 1.0) : vec3(0.0);
  vec3 x = uEarthxFade > 0.0 ? mix(xUnder, tileTaps(uEarthxSrc, uEarthxWin, 1.0), uEarthxFade) : xUnder;
  // The lights and the glint come in with the tiles' share (none on the far picture).
  colour = mix(colour, earthNightAndGlint(colour, x, dS, uSunBody, toEye, uRealOnly, sunTint), uOver);
` : ''}  // (Clouds and their shadows, BODIES-PLAN 9, go here: over the lit ground, under the haze.)
  colour = atmAerial(colour, pS, uEyeBody * inv, uSunBody);
  outColour = vec4(colour, 1.0);
}
`;
}

/** A tiled globe without relief or earthx (the colour, lit in world axes). */
export const TILE_FRAGMENT = tileFragment();

/** A tiled globe whose index lists relief (aux): see tileFragment. A body WITHOUT aux is drawn by TILE_FRAGMENT. */
export const TILE_RELIEF_FRAGMENT = tileFragment({ relief: true });

/** Earth's tiled globe when its index lists earthx: night lights and the Sun's glint on water (tileFragment). */
export const TILE_EARTHX_FRAGMENT = tileFragment({ earthx: true });

// ---------------------------------------------------------------- Clouds and their shadows

const C = EARTH_CLOUDS;
/** Clouds stay sunlit a little past the ground's terminator: the Sun sets for a cloud top heightKm up when it is
 * acos(R / (R + h)) below the ground's horizon (about 2.9 degrees for 8 km), i.e. mu0 down to -sin of that. */
export const CLOUD_SUNSET_MU0 = -Math.sin(Math.acos(6371 / (6371 + C.heightKm)));
/** The shadow's offset uses the Sun's elevation down to this mu0 (about 3 degrees): lower, the offset stops growing
 * (and the shadow has faded out: CLOUD_SHADOW_FADE_MU0). */
export const CLOUD_SHADOW_MIN_MU0 = 0.05;
/** The light on the clouds is white once the Sun is this high for them (mu0, about 20 degrees), warmer below. */
export const CLOUD_WHITE_MU0 = 0.35;
/** A shadow is full once the Sun is this high (mu0) where the cloud is, and fades out to none at the horizon. */
export const CLOUD_SHADOW_FADE_MU0 = 0.1;

/**
 * The colour of a cloud top in the scene's units (white Lambert ground under an overhead Sun = 1), from mu0, the
 * cosine of the Sun's zenith angle at the cloud (JS twin of the GLSL cloudShade): white by day, the light reddened
 * (EARTH_CLOUDS.twilight) as the Sun sets for it, at night the same trace of light as the ground (NIGHT_LIGHT), so a
 * cloud over a city at night covers its lights. Illustrative.
 * @param {number} mu0 @returns {number[]}
 */
export function cloudShade(mu0) {
  const day = terminatorDay(Math.min(1, (mu0 - CLOUD_SUNSET_MU0) / (1 - CLOUD_SUNSET_MU0)));
  const w = smoothstepJs(CLOUD_SUNSET_MU0, CLOUD_WHITE_MU0, mu0);
  const light = NIGHT_LIGHT + (1 - NIGHT_LIGHT) * day;
  return C.twilight.map((t) => (t + (1 - t) * w) * light);
}

/** How far a cloud's shadow lies from the point under it, km, on the side away from the Sun (JS twin). @param {number} mu0 */
export const cloudShadowOffsetKm = (mu0) => C.heightKm / Math.max(mu0, CLOUD_SHADOW_MIN_MU0);

/** The share of the direct light a cloud of cover `cover` takes from its shadow (JS twin). @param {number} cover @param {number} mu0 */
export const cloudShadowDepth = (cover, mu0) => cover * C.shadow * smoothstepJs(0, CLOUD_SHADOW_FADE_MU0, mu0);

/**
 * Earth's clouds (the tiles' `clouds` channel, layers/bodies.js), drawn in the blended pass over the tiled globe,
 * depth tested against it, never writing depth. One patch per cloud tile, on the shared grid (no skirt: a skirt
 * would blend twice), in the CLOUD frame: the body frame turned about its axis by the drift (uBodyRot is cloud frame
 * -> world). Two draws of the same patches:
 *  - uShadow 1, first: each grid point moved from the cloud shell (EARTH_CLOUDS.heightKm up) along the Sun's rays down
 *    to the ground (flat-ground offset heightKm / mu0, mu0 kept above CLOUD_SHADOW_MIN_MU0), so the patch lands where
 *    its shadow falls and reads its own cover there: the ground darkened by cloudShadowDepth;
 *  - uShadow 0: the cloud shell itself, its cover as opacity over the ground, lit by cloudShade, then seen through the
 *    air between it and the eye (atmAerial, the ground's own haze; ATMOSPHERE_CHUNK, uniforms by layers/bodies.js
 *    bindAir in the cloud frame), so clouds fade into the limb's haze like the ground under them.
 * uLift raises both a hair above the ground's facets (half a grid cell's sag at this level, as the skirt's depth).
 */
export const CLOUD_VERTEX = `${VERTEX_HEAD}${FRAME_CHUNK}${LOCAL_CHUNK}
in vec3 aPos;           // the patch grid (p, q, skirt); the skirt is not used
uniform mat3 uBodyRot;  // cloud frame -> world axes
uniform vec3 uShape;    // (1, 1, c / a)
${SPHEROID_CHUNK}uniform mat3 uFace;
uniform vec4 uBounds;
uniform vec3 uOrigin;   // the patch origin, cloud frame, units of a
uniform vec3 uSunCloud; // toward the Sun, cloud frame, unit
uniform float uHeight;  // the cloud shell's height, units of a
uniform float uLift;    // a hair above the ground's facets, units of a
uniform float uShadow;  // 1: the shadow on the ground; 0: the clouds
out vec2 vPQ;
out float vMu0;
out vec3 vCloud;        // the point drawn, cloud frame, units of a (the haze between it and the eye)
void main() {
  float a = mix(uBounds.x, uBounds.y, aPos.x), b = mix(uBounds.w, uBounds.z, aPos.y);
  vec3 d = normalize(uFace[0] + tan(0.78539816 * a) * uFace[1] + tan(0.78539816 * b) * uFace[2]);
  // d is planetocentric (the tiles' convention): the ground point is where it meets the spheroid, its normal the spheroid's.
  float mu0 = dot(normalize(d / (uShape * uShape)), uSunCloud);
  vec3 p = d * spheroidScale(d) * (1.0 + uHeight + uLift);
  if (uShadow > 0.5) {
    vec3 g = d * spheroidScale(d) * (1.0 + uHeight) - uSunCloud * (uHeight / max(mu0, ${f(CLOUD_SHADOW_MIN_MU0)}));
    vec3 gd = normalize(g);
    p = gd * spheroidScale(gd) * (1.0 + uLift);
  }
  vPQ = aPos.xy;
  vMu0 = mu0;
  vCloud = p;
  gl_Position = projectEye(localToEye(uBodyRot * (p - uOrigin)));
}
`;

export const CLOUD_FRAGMENT = `${FRAGMENT_HEAD}
precision highp sampler2DArray;
in vec2 vPQ;
in float vMu0;
in vec3 vCloud;
uniform vec3 uShape;            // (1, 1, c / a)
uniform vec3 uSunBody;          // toward the Sun, CLOUD frame, unit (the haze)
uniform vec3 uEyeBody;          // the eye, CLOUD frame, units of a (the haze)
uniform sampler2DArray uSrc;    // the clouds tile (or the ancestor standing in for it)
uniform sampler2DArray uUnder;  // what it fades in over
uniform vec4 uSrcWin;           // layer, scale, offsetS, offsetT (bodytiles.js tileUvWindow at the channel's level)
uniform vec4 uUnderWin;
uniform float uFade;            // 0: nothing loaded; 1: the tile
uniform float uUnderOn;         // 1: uUnder holds clouds; 0: clear sky under
uniform float uShadow;          // 1: the shadow pass
uniform float uOver;            // 0..1: the tiles' share over the far picture (bodystream.js coarseShare; 1 close up)
uniform float uHeight;          // the cloud shell's height, units of a (the limb's sliver, below)
out vec4 outColour;
${ATMOSPHERE_CHUNK}${TILE_TAPS_CHUNK}const float SUNSET_MU0 = ${f(+CLOUD_SUNSET_MU0.toFixed(6))};
const vec3 TWILIGHT = ${v3(C.twilight)};
float cover(sampler2DArray t, vec4 w) { return tileTaps(t, w, 0.0).r; }
${TERMINATOR_CHUNK}vec3 cloudShade(float mu0) {
  float day = terminatorDay(min((mu0 - SUNSET_MU0) / (1.0 - SUNSET_MU0), 1.0));
  float w = smoothstep(SUNSET_MU0, ${f(CLOUD_WHITE_MU0)}, mu0);
  return mix(TWILIGHT, vec3(1.0), w) * (${NIGHT_LIGHT.toFixed(3)} + (1.0 - ${NIGHT_LIGHT.toFixed(3)}) * day);
}
void main() {
  gPQx = dFdx(vPQ); gPQy = dFdy(vPQ);
  // The shell's sliver beyond the ground's limb (where the eye's ray grazes it: mu under sqrt(2 h)) is a fraction of a
  // pixel on a small globe and broke into bright specks; it fades out over that band and two pixels' worth of mu
  // (a few pixels close up, where the sliver is resolved, so the close view barely changes).
  vec3 invS = vec3(1.0, 1.0, 1.0 / uShape.z);
  float muE = dot(normalize(vCloud * invS), normalize(uEyeBody - vCloud));
  float limb = smoothstep(0.0, sqrt(2.0 * uHeight) + 2.0 * fwidth(muE), muE);
  float under = uUnderOn > 0.5 ? cover(uUnder, uUnderWin) : 0.0;
  float c = (uFade > 0.0 ? mix(under, cover(uSrc, uSrcWin), uFade) : under) * uOver * limb;
  if (uShadow > 0.5) {
    outColour = vec4(0.0, 0.0, 0.0, c * ${f(C.shadow)} * smoothstep(0.0, ${f(CLOUD_SHADOW_FADE_MU0)}, vMu0));
  } else {
    // The haze between the cloud and the eye (atmAerial, as the ground under it gets): no cloud looks pasted on at the
    // limb. Taken at the ground below it (8 km is a hair of the air's depth); where there is no cloud (c = 0) nothing
    // is drawn, so the clear sky's pixels are the ground's alone, as before.
    vec3 inv = vec3(1.0, 1.0, 1.0 / uShape.z);
    vec3 col = c > 0.0 ? atmAerial(cloudShade(vMu0), normalize(vCloud * inv), uEyeBody * inv, uSunBody) : vec3(0.0);
    outColour = vec4(col, c);
  }
}
`;
