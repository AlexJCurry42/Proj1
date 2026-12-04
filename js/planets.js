// Project Planetarium — Solar System planet positions.
//
// Self-contained implementation of the JPL "Keplerian Elements for Approximate
// Positions of the Major Planets" low-precision formulae (Standish 1800-2050 AD
// table, as also reproduced in Meeus, "Astronomical Algorithms"). Accuracy is a
// few arcminutes over 1800-2050, which is more than sufficient for plotting
// planet markers on a sky map. No external ephemeris service is used.

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

// a (AU), e, I (deg), L (deg), long.peri (deg), long.node (deg) at J2000,
// and their linear rates per Julian century.
const ELEMENTS = {
  mercury: {
    a: [0.38709927, 0.00000037], e: [0.20563593, 0.00001906], I: [7.00497902, -0.00594749],
    L: [252.25032350, 149472.67411175], peri: [77.45779628, 0.16047689], node: [48.33076593, -0.12534081]
  },
  venus: {
    a: [0.72333566, 0.00000390], e: [0.00677672, -0.00004107], I: [3.39467605, -0.00078890],
    L: [181.97909950, 58517.81538729], peri: [131.60246718, 0.00268329], node: [76.67984255, -0.27769418]
  },
  earth: {
    a: [1.00000261, 0.00000562], e: [0.01671123, -0.00004392], I: [-0.00001531, -0.01294668],
    L: [100.46457166, 35999.37244981], peri: [102.93768193, 0.32327364], node: [0.0, 0.0]
  },
  mars: {
    a: [1.52371034, 0.00001847], e: [0.09339410, 0.00007882], I: [1.84969142, -0.00813131],
    L: [-4.55343205, 19140.30268499], peri: [-23.94362959, 0.44441088], node: [49.55953891, -0.29257343]
  },
  jupiter: {
    a: [5.20288700, -0.00011607], e: [0.04838624, -0.00013253], I: [1.30439695, -0.00183714],
    L: [34.39644051, 3034.74612775], peri: [14.72847983, 0.21252668], node: [100.47390909, 0.20469106]
  },
  saturn: {
    a: [9.53667594, -0.00125060], e: [0.05386179, -0.00050991], I: [2.48599187, 0.00193609],
    L: [49.95424423, 1222.49362201], peri: [92.59887831, -0.41897216], node: [113.66242448, -0.28867794]
  },
  uranus: {
    a: [19.18916464, -0.00196176], e: [0.04725744, -0.00004397], I: [0.77263783, -0.00242939],
    L: [313.23810451, 428.48202785], peri: [170.95427630, 0.40805281], node: [74.01692503, 0.04240589]
  },
  neptune: {
    a: [30.06992276, 0.00026291], e: [0.00859048, 0.00005105], I: [1.77004347, 0.00035372],
    L: [-55.12002969, 218.45945325], peri: [44.96476227, -0.32241464], node: [131.78422574, -0.00508664]
  },
  pluto: {
    a: [39.48211675, -0.00031596], e: [0.24882730, 0.00005170], I: [17.14001206, 0.00004818],
    L: [238.92903833, 145.20780515], peri: [224.06891629, -0.04062942], node: [110.30393684, -0.01183482]
  }
};

const OBLIQUITY_J2000_DEG = 23.43929111;

/** @param {number} deg */
function normalizeDeg(deg) {
  let d = deg % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

// Julian centuries since J2000.0 (JD 2451545.0) for a JS Date.
/** @param {Date} date */
function centuriesSinceJ2000(date) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  return (jd - 2451545.0) / 36525;
}

// Heliocentric ecliptic rectangular coordinates (AU, J2000 ecliptic frame) for one body.
/** @param {keyof typeof ELEMENTS} body @param {number} T */
function heliocentricEcliptic(body, T) {
  const el = ELEMENTS[body];
  const a = el.a[0] + el.a[1] * T;
  const e = el.e[0] + el.e[1] * T;
  const I = el.I[0] + el.I[1] * T;
  const L = el.L[0] + el.L[1] * T;
  const longPeri = el.peri[0] + el.peri[1] * T;
  const longNode = el.node[0] + el.node[1] * T;

  const argPeri = longPeri - longNode;
  const M = normalizeDeg(L - longPeri);

  // Solve Kepler's equation M = E - e* sin(E) (degrees) by Newton-Raphson.
  const eStar = e * RAD2DEG;
  let E = M + eStar * Math.sin(M * DEG2RAD);
  for (let i = 0; i < 8; i++) {
    const dM = M - (E - eStar * Math.sin(E * DEG2RAD));
    const dE = dM / (1 - e * Math.cos(E * DEG2RAD));
    E += dE;
    if (Math.abs(dE) < 1e-7) break;
  }

  // Position in the orbital plane.
  const xPrime = a * (Math.cos(E * DEG2RAD) - e);
  const yPrime = a * Math.sqrt(1 - e * e) * Math.sin(E * DEG2RAD);

  // Rotate by argument of perihelion, inclination, and longitude of ascending node
  // into the J2000 ecliptic frame.
  const cosArg = Math.cos(argPeri * DEG2RAD), sinArg = Math.sin(argPeri * DEG2RAD);
  const cosI = Math.cos(I * DEG2RAD), sinI = Math.sin(I * DEG2RAD);
  const cosNode = Math.cos(longNode * DEG2RAD), sinNode = Math.sin(longNode * DEG2RAD);

  const xOrb = cosArg * xPrime - sinArg * yPrime;
  const yOrb = sinArg * xPrime + cosArg * yPrime;

  const x = (cosNode * xOrb - sinNode * yOrb * cosI);
  const y = (sinNode * xOrb + cosNode * yOrb * cosI);
  const z = (yOrb * sinI);

  return { x, y, z };
}

// Convert J2000 ecliptic rectangular coords to equatorial RA/Dec (degrees).
/** @param {number} x @param {number} y @param {number} z */
function eclipticToEquatorial(x, y, z) {
  const eps = OBLIQUITY_J2000_DEG * DEG2RAD;
  const yEq = y * Math.cos(eps) - z * Math.sin(eps);
  const zEq = y * Math.sin(eps) + z * Math.cos(eps);
  let ra = Math.atan2(yEq, x) * RAD2DEG;
  if (ra < 0) ra += 360;
  const dec = Math.atan2(zEq, Math.sqrt(x * x + yEq * yEq)) * RAD2DEG;
  return { ra, dec };
}

/**
 * Compute geocentric apparent RA/Dec (ICRS-ish, J2000 equatorial, no light-time
 * or aberration correction — adequate to a few arcminutes) for all 8 planets
 * plus Pluto, at the given Date (defaults to now).
 */
export function computePlanetPositions(date = new Date()) {
  const T = centuriesSinceJ2000(date);
  const earth = heliocentricEcliptic('earth', T);

  const results = [];
  for (const body of /** @type {(keyof typeof ELEMENTS)[]} */ (Object.keys(ELEMENTS))) {
    if (body === 'earth') continue;
    const helio = heliocentricEcliptic(body, T);
    // Geocentric = heliocentric(planet) - heliocentric(Earth)
    const gx = helio.x - earth.x;
    const gy = helio.y - earth.y;
    const gz = helio.z - earth.z;
    const { ra, dec } = eclipticToEquatorial(gx, gy, gz);
    const distanceAu = Math.sqrt(gx * gx + gy * gy + gz * gz);
    results.push({ body, ra, dec, distanceAu });
  }
  return results;
}

/** The bodies of the planet table (the Earth-Moon barycentre's row is 'earth'). */
export const ORBIT_BODIES = /** @type {(keyof typeof ELEMENTS)[]} */ (Object.keys(ELEMENTS));

/**
 * One whole orbit of a body as its elements stand at `date`: `n` points
 * evenly spaced in eccentric anomaly (denser where the orbit bends most),
 * heliocentric, J2000 equatorial, in AU, as x, y, z triples (float64). A
 * guide for the eye, from the same mean elements as the positions: it is
 * the instantaneous ellipse, not the path the body will actually trace.
 * @param {keyof typeof ELEMENTS} body @param {Date} date @param {number} [n]
 */
export function planetOrbit(body, date, n = 256) {
  const T = centuriesSinceJ2000(date);
  const el = ELEMENTS[body];
  const a = el.a[0] + el.a[1] * T, e = el.e[0] + el.e[1] * T, I = (el.I[0] + el.I[1] * T) * DEG2RAD;
  const node = (el.node[0] + el.node[1] * T) * DEG2RAD, w = (el.peri[0] + el.peri[1] * T) * DEG2RAD - node;
  const eps = OBLIQUITY_J2000_DEG * DEG2RAD;
  const out = new Float64Array(n * 3);
  for (let k = 0; k < n; k++) {
    const E = k / n * 2 * Math.PI;
    const xp = a * (Math.cos(E) - e), yp = a * Math.sqrt(1 - e * e) * Math.sin(E);
    const xo = Math.cos(w) * xp - Math.sin(w) * yp, yo = Math.sin(w) * xp + Math.cos(w) * yp;
    const x = Math.cos(node) * xo - Math.sin(node) * yo * Math.cos(I);
    const y = Math.sin(node) * xo + Math.cos(node) * yo * Math.cos(I);
    const z = yo * Math.sin(I);
    out[k * 3] = x;
    out[k * 3 + 1] = y * Math.cos(eps) - z * Math.sin(eps);
    out[k * 3 + 2] = y * Math.sin(eps) + z * Math.cos(eps);
  }
  return out;
}

export const PLANET_LABELS = {
  mercury: 'Mercury', venus: 'Venus', mars: 'Mars', jupiter: 'Jupiter',
  saturn: 'Saturn', uranus: 'Uranus', neptune: 'Neptune', pluto: 'Pluto'
};

/**
 * Geocentric Sun position: the negated heliocentric Earth vector from the
 * same Keplerian table, so accuracy matches the planets (arcminutes).
 */
export function computeSunPosition(date = new Date()) {
  const T = centuriesSinceJ2000(date);
  const e = heliocentricEcliptic('earth', T);
  const { ra, dec } = eclipticToEquatorial(-e.x, -e.y, -e.z);
  return { ra, dec, distanceAu: Math.sqrt(e.x * e.x + e.y * e.y + e.z * e.z) };
}

// ---- the Moon: ELP-2000/82 as truncated by Meeus (decision 22) ----
//
// Meeus, "Astronomical Algorithms" (2nd ed., 1998), chapter 47: the 60
// largest periodic terms of Chapront's ELP-2000/82 lunar theory for
// longitude and distance (table 47.A) and the 60 largest for latitude (table
// 47.B), plus the additive terms of Venus, Jupiter and the Earth's
// flattening. Meeus quotes 10" in longitude and 4" in latitude; the data
// builders' ephemeris check against JPL Horizons (solsys_ephemeris_check.py)
// measures it. The series gives geometric
// coordinates referred to the mean equinox and ecliptic of DATE, in TT; they
// are rotated to J2000 equatorial (ICRS to well under an arcsecond) by the
// IAU 1976 precession, and the date is put on TT first: the Moon moves about
// half an arcsecond a second, so UTC's ~69 s offset alone would be ~35".

// D, M, M', F multipliers; longitude (1e-6 deg) and distance (1e-3 km) coefficients. Table 47.A.
const MOON_LR = [
  [0, 0, 1, 0, 6288774, -20905355], [2, 0, -1, 0, 1274027, -3699111], [2, 0, 0, 0, 658314, -2955968],
  [0, 0, 2, 0, 213618, -569925], [0, 1, 0, 0, -185116, 48888], [0, 0, 0, 2, -114332, -3149],
  [2, 0, -2, 0, 58793, 246158], [2, -1, -1, 0, 57066, -152138], [2, 0, 1, 0, 53322, -170733],
  [2, -1, 0, 0, 45758, -204586], [0, 1, -1, 0, -40923, -129620], [1, 0, 0, 0, -34720, 108743],
  [0, 1, 1, 0, -30383, 104755], [2, 0, 0, -2, 15327, 10321], [0, 0, 1, 2, -12528, 0],
  [0, 0, 1, -2, 10980, 79661], [4, 0, -1, 0, 10675, -34782], [0, 0, 3, 0, 10034, -23210],
  [4, 0, -2, 0, 8548, -21636], [2, 1, -1, 0, -7888, 24208], [2, 1, 0, 0, -6766, 30824],
  [1, 0, -1, 0, -5163, -8379], [1, 1, 0, 0, 4987, -16675], [2, -1, 1, 0, 4036, -12831],
  [2, 0, 2, 0, 3994, -10445], [4, 0, 0, 0, 3861, -11650], [2, 0, -3, 0, 3665, 14403],
  [0, 1, -2, 0, -2689, -7003], [2, 0, -1, 2, -2602, 0], [2, -1, -2, 0, 2390, 10056],
  [1, 0, 1, 0, -2348, 6322], [2, -2, 0, 0, 2236, -9884], [0, 1, 2, 0, -2120, 5751],
  [0, 2, 0, 0, -2069, 0], [2, -2, -1, 0, 2048, -4950], [2, 0, 1, -2, -1773, 4130],
  [2, 0, 0, 2, -1595, 0], [4, -1, -1, 0, 1215, -3958], [0, 0, 2, 2, -1110, 0],
  [3, 0, -1, 0, -892, 3258], [2, 1, 1, 0, -810, 2616], [4, -1, -2, 0, 759, -1897],
  [0, 2, -1, 0, -713, -2117], [2, 2, -1, 0, -700, 2354], [2, 1, -2, 0, 691, 0],
  [2, -1, 0, -2, 596, 0], [4, 0, 1, 0, 549, -1423], [0, 0, 4, 0, 537, -1117],
  [4, -1, 0, 0, 520, -1571], [1, 0, -2, 0, -487, -1739], [2, 1, 0, -2, -399, 0],
  [0, 0, 2, -2, -381, -4421], [1, 1, 1, 0, 351, 0], [3, 0, -2, 0, -340, 0],
  [4, 0, -3, 0, 330, 0], [2, -1, 2, 0, 327, 0], [0, 2, 1, 0, -323, 1165],
  [1, 1, -1, 0, 299, 0], [2, 0, 3, 0, 294, 0], [2, 0, -1, -2, 0, 8752]
];
// D, M, M', F multipliers; latitude (1e-6 deg) coefficients. Table 47.B.
const MOON_B = [
  [0, 0, 0, 1, 5128122], [0, 0, 1, 1, 280602], [0, 0, 1, -1, 277693], [2, 0, 0, -1, 173237],
  [2, 0, -1, 1, 55413], [2, 0, -1, -1, 46271], [2, 0, 0, 1, 32573], [0, 0, 2, 1, 17198],
  [2, 0, 1, -1, 9266], [0, 0, 2, -1, 8822], [2, -1, 0, -1, 8216], [2, 0, -2, -1, 4324],
  [2, 0, 1, 1, 4200], [2, 1, 0, -1, -3359], [2, -1, -1, 1, 2463], [2, -1, 0, 1, 2211],
  [2, -1, -1, -1, 2065], [0, 1, -1, -1, -1870], [4, 0, -1, -1, 1828], [0, 1, 0, 1, -1794],
  [0, 0, 0, 3, -1749], [0, 1, -1, 1, -1565], [1, 0, 0, 1, -1491], [0, 1, 1, 1, -1475],
  [0, 1, 1, -1, -1410], [0, 1, 0, -1, -1344], [1, 0, 0, -1, -1335], [0, 0, 3, 1, 1107],
  [4, 0, 0, -1, 1021], [4, 0, -1, 1, 833], [0, 0, 1, -3, 777], [4, 0, -2, 1, 671],
  [2, 0, 0, -3, 607], [2, 0, 2, -1, 596], [2, -1, 1, -1, 491], [2, 0, -2, 1, -451],
  [0, 0, 3, -1, 439], [2, 0, 2, 1, 422], [2, 0, -3, -1, 421], [2, 1, -1, 1, -366],
  [2, 1, 0, 1, -351], [4, 0, 0, 1, 331], [2, -1, 1, 1, 315], [2, -2, 0, -1, 302],
  [0, 0, 1, 3, -283], [2, 1, 1, -1, -229], [1, 1, 0, -1, 223], [1, 1, 0, 1, 223],
  [0, 1, -2, -1, -220], [2, 1, -1, -1, -220], [1, 0, 1, 1, -185], [2, -1, -2, -1, 181],
  [0, 1, 2, 1, -177], [4, 0, -2, -1, 176], [4, -1, -1, -1, 166], [1, 0, 1, -1, -164],
  [4, 0, 1, -1, 132], [1, 0, -1, -1, -119], [4, -1, 0, -1, 115], [2, -2, 0, 1, 107]
];

// UTC dates from which TAI - UTC took each value (IERS Bulletin C): leap seconds since 1972.
/** @type {[number, number][]} */
const LEAP_SECONDS = /** @type {[string, number][]} */ ([
  ['1972-01-01', 10], ['1972-07-01', 11], ['1973-01-01', 12], ['1974-01-01', 13], ['1975-01-01', 14],
  ['1976-01-01', 15], ['1977-01-01', 16], ['1978-01-01', 17], ['1979-01-01', 18], ['1980-01-01', 19],
  ['1981-07-01', 20], ['1982-07-01', 21], ['1983-07-01', 22], ['1985-07-01', 23], ['1988-01-01', 24],
  ['1990-01-01', 25], ['1991-01-01', 26], ['1992-07-01', 27], ['1993-07-01', 28], ['1994-07-01', 29],
  ['1996-01-01', 30], ['1997-07-01', 31], ['1999-01-01', 32], ['2006-01-01', 33], ['2009-01-01', 34],
  ['2012-07-01', 35], ['2015-07-01', 36], ['2017-01-01', 37]
]).map(([d, s]) => [Date.parse(`${d}T00:00:00Z`), Number(s)]);

/**
 * TT - UTC in seconds at `date`: 32.184 s plus TAI - UTC. Before 1972 (no
 * leap seconds) it is taken as 42.184 s, the 1972 value; the true offset
 * then (Delta T) was smaller by up to ~40 s, which moves the Moon by up to 20".
 * @param {Date} date
 */
export function ttMinusUtcSeconds(date) {
  const t = date.getTime();
  let tai = LEAP_SECONDS[0][1];
  for (const [from, s] of LEAP_SECONDS) if (t >= from) tai = s;
  return 32.184 + tai;
}

/**
 * The Moon's geocentric ecliptic coordinates, mean equinox and ecliptic of
 * date (no nutation), and its distance between centres, at Julian
 * Ephemeris Day `jde` (TT). Meeus chapter 47.
 * @param {number} jde
 * @returns {{lambda: number, beta: number, distanceKm: number}}  degrees, degrees, km
 */
export function moonEclipticOfDate(jde) {
  const T = (jde - 2451545.0) / 36525;
  const T2 = T * T, T3 = T2 * T, T4 = T3 * T;
  const Lp = 218.3164477 + 481267.88123421 * T - 0.0015786 * T2 + T3 / 538841 - T4 / 65194000;
  const D = 297.8501921 + 445267.1114034 * T - 0.0018819 * T2 + T3 / 545868 - T4 / 113065000;
  const M = 357.5291092 + 35999.0502909 * T - 0.0001536 * T2 + T3 / 24490000;
  const Mp = 134.9633964 + 477198.8675055 * T + 0.0087414 * T2 + T3 / 69699 - T4 / 14712000;
  const F = 93.2720950 + 483202.0175233 * T - 0.0036539 * T2 - T3 / 3526000 + T4 / 863310000;
  const A1 = 119.75 + 131.849 * T, A2 = 53.09 + 479264.290 * T, A3 = 313.45 + 481266.484 * T;
  const E = 1 - 0.002516 * T - 0.0000074 * T2;
  /** @param {number} d */
  const sin = (d) => Math.sin(d * DEG2RAD);
  /** @param {number} d */
  const cos = (d) => Math.cos(d * DEG2RAD);
  /** @param {number} m */
  const ecc = (m) => (m === 0 ? 1 : Math.abs(m) === 1 ? E : E * E);
  let sl = 0, sr = 0, sb = 0;
  for (const [d, m, mp, f, l, r] of MOON_LR) {
    const arg = d * D + m * M + mp * Mp + f * F;
    sl += l * ecc(m) * sin(arg);
    sr += r * ecc(m) * cos(arg);
  }
  for (const [d, m, mp, f, b] of MOON_B) sb += b * ecc(m) * sin(d * D + m * M + mp * Mp + f * F);
  sl += 3958 * sin(A1) + 1962 * sin(Lp - F) + 318 * sin(A2);
  sb += -2235 * sin(Lp) + 382 * sin(A3) + 175 * sin(A1 - F) + 175 * sin(A1 + F) + 127 * sin(Lp - Mp) - 115 * sin(Lp + Mp);
  const lambda = (((Lp + sl / 1e6) % 360) + 360) % 360;
  return { lambda, beta: sb / 1e6, distanceKm: 385000.56 + sr / 1000 };
}

/**
 * A unit vector in the mean equator and equinox of date, carried to J2000
 * (IAU 1976 precession, Lieske et al. 1977; Meeus 21.2 and 21.3).
 * @param {number[]} v @param {number} T  Julian centuries of TT from J2000
 */
function precessOfDateToJ2000(v, T) {
  const as = DEG2RAD / 3600;
  const zeta = (2306.2181 * T + 0.30188 * T * T + 0.017998 * T * T * T) * as;
  const z = (2306.2181 * T + 1.09468 * T * T + 0.018203 * T * T * T) * as;
  const theta = (2004.3109 * T - 0.42665 * T * T - 0.041833 * T * T * T) * as;
  // v_date = P v_J2000 with P = R3(-z) R2(theta) R3(-zeta); date -> J2000 is P transposed.
  const cs = Math.cos(zeta), ss = Math.sin(zeta), cz = Math.cos(z), sz = Math.sin(z), ct = Math.cos(theta), st = Math.sin(theta);
  const P = [
    [cs * ct * cz - ss * sz, -ss * ct * cz - cs * sz, -st * cz],
    [cs * ct * sz + ss * cz, -ss * ct * sz + cs * cz, -st * sz],
    [cs * st, -ss * st, ct]
  ];
  return [0, 1, 2].map((j) => P[0][j] * v[0] + P[1][j] * v[1] + P[2][j] * v[2]);
}

/**
 * The Moon's geocentric position at `date` (UTC): J2000 equatorial RA and
 * Dec (degrees) and the distance between the centres of Earth and Moon (km).
 * Geometric, without light time (1.3 s), aberration or nutation, like the
 * planets here. ELP-2000/82 as truncated by Meeus; see above.
 * @param {Date} [date]
 */
export function computeMoonPosition(date = new Date()) {
  const jde = date.getTime() / 86400000 + 2440587.5 + ttMinusUtcSeconds(date) / 86400;
  const T = (jde - 2451545.0) / 36525;
  const { lambda, beta, distanceKm } = moonEclipticOfDate(jde);
  // Mean obliquity of date (IAU 1980; Meeus 22.2), then the ecliptic of date to the equator of date.
  const eps = (84381.448 - 46.8150 * T - 0.00059 * T * T + 0.001813 * T * T * T) / 3600 * DEG2RAD;
  const l = lambda * DEG2RAD, b = beta * DEG2RAD;
  const x = Math.cos(b) * Math.cos(l), y = Math.cos(b) * Math.sin(l), z = Math.sin(b);
  const v = precessOfDateToJ2000([x, y * Math.cos(eps) - z * Math.sin(eps), y * Math.sin(eps) + z * Math.cos(eps)], T);
  let ra = Math.atan2(v[1], v[0]) * RAD2DEG;
  if (ra < 0) ra += 360;
  const dec = Math.asin(Math.max(-1, Math.min(1, v[2]))) * RAD2DEG;
  return { ra, dec, distanceKm };
}
