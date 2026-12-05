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
// A row of vortices: rings hRow degrees tall in latitude, each with cells about as wide
// round it. Some cells hold a vortex that turns the flow about its centre
// (its sense alternates ring by ring, as the shear between jets alternates):
// returns the displacement of the point the flow came from (degrees east, north)
// and, in z, a storm's bright core where a cell holds one.
vec3 vortexRow(float lat, float lon, float strength, float hRow, float seed) {
  float i = floor((lat + 90.0) / hRow), latC = -90.0 + hRow * (i + 0.5);
  float n = max(1.0, floor(360.0 * cos(radians(latC)) / hRow));
  float t = fract(lon / (2.0 * PI) + 1.0), c = floor(t * n);
  c = mod(c, n);
  float h = h31(vec3(c, i, 7.0 + seed)), h2 = h31(vec3(c, i, 3.0 + seed)), h3 = h31(vec3(c, i, 11.0 + seed));
  if (h < 0.3) return vec3(0.0);
  float lonC = (c + 0.5 + 0.16 * (h2 - 0.5)) / n * 2.0 * PI;
  float dLon = mod(lon - lonC + PI, 2.0 * PI) - PI;
  vec2 o = vec2(degrees(dLon) * cos(radians(lat)), lat - latC - 0.5 * (h3 - 0.5));
  float R = hRow * (0.17 + 0.17 * h3), r = length(o);
  float g = exp(-r * r / (R * R)) * smoothstep(0.5 * hRow, 0.3 * hRow, r);
  float sense = mod(i, 2.0) < 0.5 ? 1.0 : -1.0;
  vec2 d = rot2(o, sense * strength * (2.0 + 2.5 * h2) * g) - o;
  float core = h > 0.86 ? smoothstep(0.55 * R, 0.3 * R, r) * (0.7 + 0.3 * smoothstep(0.3 * R, 0.0, r)) : 0.0;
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
// noise on the 3-D direction (no seam at longitude 0 or at the pole), or cells
// whose count round a ring is whole.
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
  // How stirred the flow is: gentle in the mid-latitudes, strong toward the pole.
  float stir = mix(${f(L.stirMid)}, 1.0, smoothstep(30.0, 68.0, lat));
  // 1. Vortices in rows: the flow is curled about them before anything is read.
  vec3 vx = colat > 5.0 ? vortexRow(lat, lon, stir * stir * detail, ${f(L.vortexRowDeg)}, 0.0) : vec3(0.0);
  // Toward the pole a second, finer row of eddies.
  if (lat > 55.0 && colat > 3.0) vx += vortexRow(lat, lon, detail * smoothstep(55.0, 65.0, lat), ${f(L.vortexRowDeg / 2)}, 5.0);
  vec3 east = vec3(-sin(lon), cos(lon), 0.0), north = vec3(-nb.z * cos(lon), -nb.z * sin(lon), rxy);
  vec3 w = normalize(nb + radians(vx.x) * east + radians(vx.y) * north);
  // 2. Shear: each band slides along its latitude against its neighbours (festoons and streaks
  //    are drawn out along the flow); near the pole the flow winds into a spiral.
  float twist = ${f(L.bandShear)} * sin(radians(lat) * 14.0) + ${f(L.polarTwist)} * exp(-colat / 7.0) + 1.5 * exp(-colat / 18.0);
  w.xy = rot2(w.xy, twist);
  // Stretched along longitude (z carries latitude away from the pole): streaks, not blobs.
  vec3 q = vec3(w.xy, w.z * ${f(L.stretch)});
  float pxs = px * mix(1.0, ${f(L.stretch)}, rxy);
  // 3. Domain-warped fbm: band edges meander, fold and scallop.
  vec3 o = vec3(fbmAA(q * 3.0, pxs * 3.0, 3), fbmAA(q * 3.0 + 5.2, pxs * 3.0, 3), 0.0);
  float m = fbmAA(q * 6.0 + 2.2 * (o - 0.5), pxs * 6.0, 7);
  latB += vx.y + (m - 0.5) * stir * ${f(L.edgeWarpDeg)};
  // 4. Zonal bands: cream, peach and pale gold, soft-edged.
  float r = radians(latB);
  float b1 = sin(r * 14.0 + 0.4), b2 = sin(r * 31.0 + 1.7), b3 = sin(r * 67.0 + 0.3);
  vec3 cream = ${v3(L.cream)}, butter = ${v3(L.butterscotch)}, pale = ${v3(L.pale)}, peach = ${v3(L.peach)};
  vec3 col = mix(cream, butter, clamp(0.45 + 0.28 * b1 + 0.16 * b2, 0.0, 1.0));
  col = mix(col, peach, 0.4 * smoothstep(0.2, 0.9, b3) * (1.0 - smoothstep(50.0, 70.0, alat)));
  col = mix(col, pale, 0.55 * (1.0 - smoothstep(6.0, 16.0, abs(latB))));
  col = mix(col, butter, 0.2 * smoothstep(14.0, 24.0, latB) * (1.0 - smoothstep(34.0, 44.0, latB)));
  col = mix(col, ${v3(L.greyCream)}, 0.6 * smoothstep(46.0, 62.0, alat) * (1.0 - hexShape));
  // Toward the hexagon, ochre and cream rings with thin dark lanes (the first picture's look).
  float polarRings = smoothstep(52.0, 66.0, lat);
  col = mix(col, mix(${v3(L.ochre)}, pale, 0.5 + 0.5 * b2), polarRings * 0.55);
  col *= 1.0 - polarRings * 0.35 * smoothstep(0.55, 0.95, b3);
  // 5. Filaments: ridged noise drawn out along the flow, finer ones fading in close up.
  float fil = fbmAA(q * 16.0 + 1.7 * (o - 0.5), pxs * 16.0, 9);
  float ridge = 1.0 - abs(2.0 * fil - 1.0);
  col *= 1.0 + (fil - 0.5) * 0.22 * detail;
  col = mix(col, pale * 1.08, detail * stir * 0.5 * pow(ridge, 6.0));
  // Fine speckle: small bright cloud tops, only where a pixel is small enough to hold them.
  col = mix(col, pale * 1.1, 0.45 * speckle(w * 240.0) * (1.0 - smoothstep(0.05, 0.14, pxd)));
  // 6. Storms: the bright cores of some vortices.
  col = mix(col, pale * 1.12, clamp(vx.z, 0.0, 1.0) * 0.75 * detail);
  // 7. The ribbon: a bright wavy line near ${L.ribbonLatDeg} N with a darker edge on its equator side,
  //    curled by the vortices that sit on it.
  float rl = ${f(L.ribbonLatDeg)} + 0.6 * sin(lon * 9.0 + 0.9 * sin(lon * 4.0)) + 1.2 * (o.x - 0.5);
  float d = lat + vx.y + (m - 0.5) * 0.8 - rl;
  float knots = 0.6 + 0.4 * fil;
  col = mix(col, pale * 1.22, detail * knots * exp(-d * d / 0.3));
  col *= 1.0 - detail * 0.16 * exp(-(d + 0.9) * (d + 0.9) / 0.35);
  // 8. The north polar region: a blue-grey collar, a dark lane hugging the hexagon, and inside it
  //    deep blue filled with gold and cream swirls winding into the dark eye of the vortex.
  if (colat < apothem + 26.0) {
    vec3 blue = ${v3(L.polarBlue)}, deep = ${v3(L.hexBlue)}, gold = ${v3(L.gold)};
    float edge = qh + 0.4 * (m - 0.5);
    col = mix(col, mix(col, blue, 0.35), smoothstep(apothem + 9.0, apothem + 1.5, edge) * (0.6 + 0.4 * fil));
    float lane = edge - apothem - 0.8 - 0.3 * (fil - 0.5);
    col *= 1.0 - detail * 0.5 * exp(-lane * lane / 0.04);   // the dark lane hugging it
    float ew = max(0.15, 1.5 * pxd);
    float inside = smoothstep(apothem + ew, apothem - ew, edge);
    if (inside > 0.0) {
      vec2 sp = rot2(normalize(w).xy, 4.0 * exp(-colat / 3.0) + 1.0 * exp(-colat / 10.0));   // the spiral's winding
      float pxp = px * 10.0;
      vec3 sq = vec3(sp * 10.0, 1.3);
      vec3 so = vec3(fbmAA(sq, pxp, 4), fbmAA(sq + 4.7, pxp, 4), 0.0);
      float t = fbmAA(sq * 2.5 + 2.6 * (so - 0.5), pxp * 2.5, 7);
      float tr = 1.0 - abs(2.0 * t - 1.0);
      vec3 hexCol = mix(blue, deep, 0.3 + 0.7 * smoothstep(0.3, 0.7, so.y)) * (0.85 + 0.3 * t);
      // Gold and cream: patches where the stirred field is high, and thin filaments along its contours.
      float goldW = 0.75 * smoothstep(0.58, 0.7, t) + 0.6 * pow(tr, 5.0) * smoothstep(0.45, 0.6, so.x);
      hexCol = mix(hexCol, mix(gold, pale, 0.5 * fil), detail * clamp(goldW, 0.0, 1.0) * smoothstep(1.5, 5.0, colat));
      hexCol = mix(hexCol, pale, detail * 0.45 * pow(tr, 10.0) * smoothstep(2.0, 6.0, colat));
      // The eye: dark at the centre, a few spiral arms of the vortex around it.
      float arms = 0.5 + 0.5 * sin(3.0 * lon + 9.0 * log(colat + 0.4) + 4.0 * (so.x - 0.5));
      hexCol = mix(hexCol, deep * 0.75, (1.0 - smoothstep(1.0, 5.0, colat)) * 0.5 * arms);
      hexCol = mix(hexCol, ${v3(L.eye)}, 1.0 - smoothstep(0.3, 1.6, colat));
      col = mix(col, hexCol, inside);
    }
    col = mix(col, pale, detail * 0.3 * exp(-(edge - apothem - 0.25) * (edge - apothem - 0.25) / 0.06));   // the jet: a thin pale rim
  }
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
