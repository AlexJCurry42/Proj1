// Map of the universe: the large round moons of the planets and Pluto (BODIES-PLAN item 16, first half):
// where they are at the app clock, their orbits, the frame they turn in, what their card says, and when
// they are worth drawing. Pure maths, DOM-free and node-testable; the physical table (radii, IAU poles,
// tints) is bodies.js MOON_BODIES, the drawing layers/bodies.js.
//
// ORBITS: mean orbital elements about the parent, NASA JPL Solar System Dynamics "Planetary Satellite
// Mean Elements" (https://ssd.jpl.nasa.gov/sats/elem/), epoch J2000.0 (2000-01-01 12:00 TDB), each in
// the reference plane JPL gives it: the moon's LOCAL LAPLACE PLANE, whose pole JPL states as a right
// ascension and declination in the ICRF (MOON_ELEMENTS[].plane). JPL's convention (to verify on the
// runner with the rest): the inclination is to that plane; the node is counted in that plane from the
// plane's own ascending node on the ICRF equator (right ascension plane.raDeg + 90 degrees), the
// argument of periapsis from the moon's node, the mean anomaly from periapsis. Over time the mean
// anomaly runs at n, the argument of periapsis turns once in apsidePeriodYr (forward) and the node once
// in nodePeriodYr (backward for a prograde orbit, forward for a retrograde one such as Triton's), where
// JPL gives them and they were typed here (null: none applied; the check lists JPL's). Positions are geometric, ICRF (= the map's J2000 world frame), relative to the
// parent's centre; solarsystem.js adds the parent's place.
// Charon is the exception: JPL's table is not used. Pluto's prime meridian is by IAU definition the one
// facing Charon (Archinal et al. 2018), so Charon is placed on Pluto's longitude 0 at its distance:
// in Pluto's equator (the plane), along Pluto's W (bodies.js, already checked on a runner), a circle.
//
// NOT VERIFIED: every number here was typed from memory of JPL's table and carries `verified: false`;
// tools/universe/builders/solsys_moons_check.py compares each one with JPL's page and each moon's place
// with JPL Horizons on a runner and prints PASS/FAIL per number. Until it has passed, the cards say
// "to verify". Mean elements leave out the moons' mutual pulls: along the orbit a moon can be off by
// degrees, and Mimas (its swing in step with Tethys, about 44 degrees over 70 years) by tens of
// degrees; the card says "position approximate".
// A CROSS-CHECK of the two memories (unit tests): for a synchronous moon the IAU's W (bodies.js, typed from
// memory of a different table) puts longitude 0 toward the parent, so the moon's place from these elements
// should lie opposite the moon's own +X of the IAU frame. For the Galilean moons, Saturn's six inner large
// moons and Triton they agree within 8 degrees (Charon exactly, by construction). For Phobos, Deimos,
// Iapetus and Uranus's five they do NOT (14 to 170 degrees): one of the two memories is wrong for them;
// those moons carry `phaseDoubt: true`, and their cards say where they are along the orbit is not yet known.
// URANUS: its moons orbit the way Uranus turns, backwards about the IAU north pole (RA 257.311, Dec
// -15.175; their IAU W runs backwards too), so their plane's pole here is the opposite one (RA 77.311,
// Dec +15.175), the pole of their motion; how JPL's page states it is to verify.
//
// ROTATION: every one of these moons turns once per orbit, keeping one face to its parent (synchronous;
// Hyperion, which tumbles, is not in scope). Its frame (synchronousFrame): +Z its IAU north pole
// (bodies.js MOON_BODIES rotation, alpha0 and delta0 with the periodic terms kept), +X toward the
// parent's centre made square to the pole: longitude 0 faces the parent, as the IAU defines these
// moons' prime meridians on average. The slight rocking (optical libration of an eccentric orbit) is
// therefore not drawn. The IAU's W is kept in bodies.js only for the check.

import { smoothstep } from './handover.js';

/** @template T @param {T} o @returns {T} */
const deepFreeze = (o) => {
  if (o && typeof o === 'object') { for (const v of Object.values(o)) deepFreeze(v); Object.freeze(o); }
  return o;
};

/** Where the numbers come from (keys of MOON_ELEMENTS[].source). */
export const MOON_SOURCES = deepFreeze({
  'jpl-sat-elem': { title: 'NASA JPL Solar System Dynamics: Planetary Satellite Mean Elements (epoch J2000.0, local Laplace plane)',
    url: 'https://ssd.jpl.nasa.gov/sats/elem/sep.html', fields: 'a, e, w, M, i, node, n, P, Pw, Pnode, Laplace plane RA and Dec' },
  'iau-pluto-w': { title: 'IAU WGCCRE (Archinal et al. 2018): Pluto\'s prime meridian faces Charon; Charon\'s distance from JPL\'s table',
    url: 'https://doi.org/10.1007/s10569-017-9805-5', fields: 'Pluto alpha0, delta0, W (bodies.js); a' }
});

/**
 * @typedef {Object} MoonElements
 * @property {string} id      bodies.js MOON_BODIES id
 * @property {string} parent  the planet's (or Pluto's) bodies.js id
 * @property {{raDeg: number, decDeg: number, kind: 'laplace' | 'parent-equator'}} plane  the reference plane's pole, ICRF
 * @property {number} aKm     semi-major axis
 * @property {number} e
 * @property {number} periDeg argument of periapsis w at the epoch
 * @property {number} meanAnomalyDeg  M at the epoch
 * @property {number} incDeg  to the reference plane
 * @property {number} nodeDeg from the reference plane's node on the ICRF equator
 * @property {number} nDegPerDay  mean motion
 * @property {number} periodDays  sidereal period P as JPL states it
 * @property {number | null} apsidePeriodYr  Pw (null: not given or not applied)
 * @property {number | null} nodePeriodYr    Pnode (null: not given or not applied)
 * @property {string} source  a key of MOON_SOURCES
 * @property {boolean} verified  false until solsys_moons_check.py has passed on a runner
 * @property {boolean} [phaseDoubt]  true: the elements and the IAU W disagree on where it is along its orbit (header)
 */

/** Uranus's equator, the pole of its five large moons' motion (opposite the IAU north pole; see the header; to verify). */
const URANUS_PLANE = { raDeg: 77.311, decDeg: 15.175, kind: /** @type {const} */ ('laplace') };
/** Saturn's equator (to verify), the Laplace plane of its inner moons in JPL's table. */
const SATURN_PLANE = { raDeg: 40.578, decDeg: 83.537, kind: /** @type {const} */ ('laplace') };

/** @type {readonly MoonElements[]} */
export const MOON_ELEMENTS = deepFreeze(/** @type {MoonElements[]} */ ([
  // Mars
  { id: 'phobos', phaseDoubt: true, parent: 'mars', plane: { raDeg: 317.724, decDeg: 52.924, kind: 'laplace' }, aKm: 9375, e: 0.0151, periDeg: 150.247,
    meanAnomalyDeg: 92.474, incDeg: 1.075, nodeDeg: 164.931, nDegPerDay: 1128.8444155, periodDays: 0.3189, apsidePeriodYr: 1.131, nodePeriodYr: 2.262 },
  { id: 'deimos', phaseDoubt: true, parent: 'mars', plane: { raDeg: 316.700, decDeg: 53.564, kind: 'laplace' }, aKm: 23457, e: 0.0002, periDeg: 290.496,
    meanAnomalyDeg: 296.230, incDeg: 1.788, nodeDeg: 339.600, nDegPerDay: 285.1618919, periodDays: 1.2624, apsidePeriodYr: 27.0, nodePeriodYr: 54.537 },
  // Jupiter
  { id: 'io', parent: 'jupiter', plane: { raDeg: 268.057, decDeg: 64.495, kind: 'laplace' }, aKm: 421800, e: 0.0040, periDeg: 49.1,
    meanAnomalyDeg: 330.9, incDeg: 0.0, nodeDeg: 0.0, nDegPerDay: 203.4889538, periodDays: 1.769, apsidePeriodYr: 1.244, nodePeriodYr: 7.425 },
  { id: 'europa', parent: 'jupiter', plane: { raDeg: 268.084, decDeg: 64.506, kind: 'laplace' }, aKm: 671100, e: 0.0094, periDeg: 45.0,
    meanAnomalyDeg: 345.4, incDeg: 0.5, nodeDeg: 184.0, nDegPerDay: 101.3747235, periodDays: 3.551, apsidePeriodYr: 1.394, nodePeriodYr: 30.184 },
  { id: 'ganymede', parent: 'jupiter', plane: { raDeg: 268.168, decDeg: 64.543, kind: 'laplace' }, aKm: 1070400, e: 0.0013, periDeg: 198.3,
    meanAnomalyDeg: 324.8, incDeg: 0.2, nodeDeg: 58.5, nDegPerDay: 50.3176081, periodDays: 7.155, apsidePeriodYr: 63.549, nodePeriodYr: 137.733 },
  { id: 'callisto', parent: 'jupiter', plane: { raDeg: 268.639, decDeg: 64.749, kind: 'laplace' }, aKm: 1882700, e: 0.0074, periDeg: 43.8,
    meanAnomalyDeg: 87.4, incDeg: 0.3, nodeDeg: 309.1, nDegPerDay: 21.5710715, periodDays: 16.689, apsidePeriodYr: 227.984, nodePeriodYr: 577.009 },
  // Saturn
  { id: 'mimas', parent: 'saturn', plane: SATURN_PLANE, aKm: 185539, e: 0.0196, periDeg: 332.499, meanAnomalyDeg: 14.848, incDeg: 1.574,
    nodeDeg: 173.027, nDegPerDay: 381.9944948, periodDays: 0.942, apsidePeriodYr: 0.493, nodePeriodYr: 0.986 },
  { id: 'enceladus', parent: 'saturn', plane: SATURN_PLANE, aKm: 238042, e: 0.0047, periDeg: 0.076, meanAnomalyDeg: 199.686, incDeg: 0.003,
    nodeDeg: 342.507, nDegPerDay: 262.7318978, periodDays: 1.370, apsidePeriodYr: null, nodePeriodYr: null },
  { id: 'tethys', parent: 'saturn', plane: SATURN_PLANE, aKm: 294672, e: 0.0001, periDeg: 45.202, meanAnomalyDeg: 243.367, incDeg: 1.091,
    nodeDeg: 259.842, nDegPerDay: 190.6979109, periodDays: 1.888, apsidePeriodYr: null, nodePeriodYr: null },
  { id: 'dione', parent: 'saturn', plane: SATURN_PLANE, aKm: 377415, e: 0.0022, periDeg: 284.315, meanAnomalyDeg: 322.232, incDeg: 0.028,
    nodeDeg: 290.415, nDegPerDay: 131.5349307, periodDays: 2.737, apsidePeriodYr: null, nodePeriodYr: null },
  { id: 'rhea', parent: 'saturn', plane: { raDeg: 40.578, decDeg: 83.537, kind: 'laplace' }, aKm: 527068, e: 0.0002, periDeg: 241.619,
    meanAnomalyDeg: 179.781, incDeg: 0.333, nodeDeg: 351.042, nDegPerDay: 79.6900459, periodDays: 4.518, apsidePeriodYr: null, nodePeriodYr: null },
  { id: 'titan', parent: 'saturn', plane: { raDeg: 36.213, decDeg: 83.537, kind: 'laplace' }, aKm: 1221865, e: 0.0288, periDeg: 180.532,
    meanAnomalyDeg: 163.310, incDeg: 0.306, nodeDeg: 28.060, nDegPerDay: 22.5769756, periodDays: 15.945, apsidePeriodYr: null, nodePeriodYr: null },
  { id: 'iapetus', phaseDoubt: true, parent: 'saturn', plane: { raDeg: 284.715, decDeg: 78.749, kind: 'laplace' }, aKm: 3560854, e: 0.0293, periDeg: 271.606,
    meanAnomalyDeg: 201.789, incDeg: 8.298, nodeDeg: 81.105, nDegPerDay: 4.5379416, periodDays: 79.331, apsidePeriodYr: null, nodePeriodYr: null },
  // Uranus
  { id: 'miranda', phaseDoubt: true, parent: 'uranus', plane: URANUS_PLANE, aKm: 129846, e: 0.0013, periDeg: 68.312, meanAnomalyDeg: 311.330, incDeg: 4.338,
    nodeDeg: 326.438, nDegPerDay: 254.6906892, periodDays: 1.413, apsidePeriodYr: null, nodePeriodYr: null },
  { id: 'ariel', phaseDoubt: true, parent: 'uranus', plane: URANUS_PLANE, aKm: 190929, e: 0.0012, periDeg: 115.349, meanAnomalyDeg: 39.481, incDeg: 0.041,
    nodeDeg: 22.394, nDegPerDay: 142.8356681, periodDays: 2.520, apsidePeriodYr: null, nodePeriodYr: null },
  { id: 'umbriel', phaseDoubt: true, parent: 'uranus', plane: URANUS_PLANE, aKm: 265986, e: 0.0039, periDeg: 84.709, meanAnomalyDeg: 12.469, incDeg: 0.128,
    nodeDeg: 33.485, nDegPerDay: 86.8688923, periodDays: 4.144, apsidePeriodYr: null, nodePeriodYr: null },
  { id: 'titania', phaseDoubt: true, parent: 'uranus', plane: URANUS_PLANE, aKm: 436298, e: 0.0011, periDeg: 284.400, meanAnomalyDeg: 24.614, incDeg: 0.079,
    nodeDeg: 99.771, nDegPerDay: 41.3514316, periodDays: 8.706, apsidePeriodYr: null, nodePeriodYr: null },
  { id: 'oberon', phaseDoubt: true, parent: 'uranus', plane: URANUS_PLANE, aKm: 583511, e: 0.0014, periDeg: 104.400, meanAnomalyDeg: 283.088, incDeg: 0.068,
    nodeDeg: 279.771, nDegPerDay: 26.7394932, periodDays: 13.463, apsidePeriodYr: null, nodePeriodYr: null },
  // Neptune (retrograde)
  { id: 'triton', parent: 'neptune', plane: { raDeg: 299.456, decDeg: 43.414, kind: 'laplace' }, aKm: 354759, e: 0.0000, periDeg: 66.142,
    meanAnomalyDeg: 352.257, incDeg: 156.865, nodeDeg: 177.608, nDegPerDay: 61.2572637, periodDays: 5.877, apsidePeriodYr: null, nodePeriodYr: 688.0 },
  // Pluto: Charon on Pluto's prime meridian (see the header); its elements follow Pluto's IAU model.
  { id: 'charon', parent: 'pluto', plane: { raDeg: 132.993, decDeg: -6.163, kind: 'parent-equator' }, aKm: 19591, e: 0, periDeg: 0,
    meanAnomalyDeg: 302.695, incDeg: 0, nodeDeg: 0, nDegPerDay: 56.3625225, periodDays: 6.387, apsidePeriodYr: null, nodePeriodYr: null,
    source: 'iau-pluto-w' }
].map((m) => ({ source: 'jpl-sat-elem', verified: false, ...m }))));

/** @param {string} id */
export const moonElementsById = (id) => MOON_ELEMENTS.find((m) => m.id === id);

/** The planets (and Pluto) that have moons here, each with its moons' ids, outermost last. */
export const MOON_SYSTEMS = deepFreeze(MOON_ELEMENTS.reduce((/** @type {Record<string, string[]>} */ out, m) => {
  (out[m.parent] ??= []).push(m.id);
  return out;
}, {}));

/** TT - UTC since 2017 and J2000.0, as solarsystem.js iauAngles takes them. */
const TT_MINUS_UTC_MS = 69184, J2000_MS = Date.UTC(2000, 0, 1, 12), DAY_MS = 86400000, YEAR_D = 365.25;
const RAD = Math.PI / 180;

/** Days of TT since J2000.0 at a Date (UTC). @param {Date} date */
export const daysSinceJ2000 = (date) => (date.getTime() + TT_MINUS_UTC_MS - J2000_MS) / DAY_MS;

/** Eccentric anomaly E (radians) from the mean anomaly M (radians): Newton's method. @param {number} M @param {number} e */
export function solveKepler(M, e) {
  let E = e < 0.8 ? M : Math.PI;
  for (let k = 0; k < 30; k++) {
    const dE = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    E -= dE;
    if (Math.abs(dE) < 1e-14) break;
  }
  return E;
}

/**
 * The reference plane's axes in the ICRF: N its ascending node on the ICRF equator, Q = P x N, P its pole.
 * @param {number} raDeg @param {number} decDeg
 */
export function planeAxes(raDeg, decDeg) {
  const a = raDeg * RAD, d = decDeg * RAD;
  const P = [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
  const N = [-Math.sin(a), Math.cos(a), 0];
  const Q = [P[1] * N[2] - P[2] * N[1], P[2] * N[0] - P[0] * N[2], P[0] * N[1] - P[1] * N[0]];
  return { N, Q, P };
}

/**
 * The elements at `days` since J2000 (degrees): the periapsis and node turned by their precession, and the moon's
 * mean longitude run on at n (n is taken as the SIDEREAL mean motion, as the IAU's W rate of these synchronous moons
 * is: the mean anomaly runs at n less the periapsis's and node's turn along the orbit, so precession moves the
 * ellipse, not the moon; to verify with the rest).
 * @param {MoonElements} el @param {number} days
 */
export function elementsAt(el, days) {
  const retro = el.incDeg > 90 ? -1 : 1;
  const dPeri = el.apsidePeriodYr ? 360 / (el.apsidePeriodYr * YEAR_D) * days : 0;
  const dNode = el.nodePeriodYr ? -retro * 360 / (el.nodePeriodYr * YEAR_D) * days : 0;
  return { aKm: el.aKm, e: el.e, incDeg: el.incDeg, periDeg: el.periDeg + dPeri, nodeDeg: el.nodeDeg + dNode,
    meanAnomalyDeg: el.meanAnomalyDeg + el.nDegPerDay * days - dPeri - retro * dNode };
}

/**
 * A point of the orbit at eccentric anomaly E, ICRF metres from the parent's centre.
 * @param {MoonElements} el @param {{aKm: number, e: number, incDeg: number, periDeg: number, nodeDeg: number}} now @param {number} E
 * @param {number[]} [out]
 */
function orbitPoint(el, now, E, out = [0, 0, 0]) {
  const a = now.aKm * 1000, e = now.e;
  const xp = a * (Math.cos(E) - e), yp = a * Math.sqrt(1 - e * e) * Math.sin(E);   // in the orbit, x toward periapsis
  const w = now.periDeg * RAD, O = now.nodeDeg * RAD, i = now.incDeg * RAD;
  const cw = Math.cos(w), sw = Math.sin(w), cO = Math.cos(O), sO = Math.sin(O), ci = Math.cos(i), si = Math.sin(i);
  // In the reference plane (x its node on the ICRF equator, z its pole): R3(-node) R1(-i) R3(-w).
  const x = (cO * cw - sO * sw * ci) * xp + (-cO * sw - sO * cw * ci) * yp;
  const y = (sO * cw + cO * sw * ci) * xp + (-sO * sw + cO * cw * ci) * yp;
  const z = sw * si * xp + cw * si * yp;
  const { N, Q, P } = planeAxes(el.plane.raDeg, el.plane.decDeg);
  for (let k = 0; k < 3; k++) out[k] = x * N[k] + y * Q[k] + z * P[k];
  return out;
}

/**
 * Where a moon is at `date`, ICRF metres from its parent's centre (geometric).
 * @param {MoonElements} el @param {Date} date
 */
export function moonOffsetM(el, date) {
  const now = elementsAt(el, daysSinceJ2000(date));
  return orbitPoint(el, now, solveKepler(((now.meanAnomalyDeg % 360) + 360) % 360 * RAD, now.e));
}

/**
 * The orbit at `date` (its ellipse with the periapsis and node of that moment), `count` points evenly in
 * eccentric anomaly, ICRF metres from the parent's centre (x, y, z triples).
 * @param {MoonElements} el @param {Date} date @param {number} [count]
 */
export function moonOrbitM(el, date, count = 128) {
  const now = elementsAt(el, daysSinceJ2000(date)), out = new Float64Array(count * 3), p = [0, 0, 0];
  for (let k = 0; k < count; k++) {
    orbitPoint(el, now, 2 * Math.PI * k / count, p);
    out[k * 3] = p[0]; out[k * 3 + 1] = p[1]; out[k * 3 + 2] = p[2];
  }
  return out;
}

/** The orbit's pole (unit, ICRF) at `date`: the direction of the moon's motion's angular momentum. @param {MoonElements} el @param {Date} date */
export function orbitPole(el, date) {
  const now = elementsAt(el, daysSinceJ2000(date));
  const a = orbitPoint(el, now, 0), b = orbitPoint(el, now, Math.PI / 2);
  const h = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], n = Math.hypot(h[0], h[1], h[2]);
  return h.map((v) => v / n);
}

/**
 * A synchronous moon's frame: +Z its north pole, +X toward the parent made square to it, +Y = Z x X.
 * Column-major mat3, body -> world (as solarsystem.js's frames).
 * @param {readonly number[]} pole  unit, world
 * @param {readonly number[]} offsetM  the moon's place relative to its parent (any length)
 */
export function synchronousFrame(pole, offsetM) {
  const r = Math.hypot(offsetM[0], offsetM[1], offsetM[2]) || 1;
  const t = [-offsetM[0] / r, -offsetM[1] / r, -offsetM[2] / r];
  const k = t[0] * pole[0] + t[1] * pole[1] + t[2] * pole[2];
  const xr = [t[0] - k * pole[0], t[1] - k * pole[1], t[2] - k * pole[2]], xn = Math.hypot(xr[0], xr[1], xr[2]) || 1;
  const x = xr.map((v) => v / xn), z = pole;
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return [...x, ...y, ...z];
}

// ---- when the moons are worth drawing (layers/bodies.js) ----

/**
 * A planet's moons (their globes, orbits and names) show only once the planet itself is this large on
 * screen (its radius, CSS px), fading in to twice that: in the Solar System's overview no planet is near
 * this, so nothing of its moons is drawn, named or even looked at (no cost).
 */
export const MOON_PARENT_MIN_PX = 1.5;
/** A moon smaller than this on screen (radius, CSS px) is drawn as a disc of this radius, dimmed so it does not
 * flicker as it falls between pixels nor outshine its planet (moonPoint). */
export const MOON_POINT_PX = 1.5;
/** ... never dimmer than this share of its lit colour while its planet's moons show at all. */
export const MOON_POINT_FLOOR = 0.6;
/** A moon's orbit line shows while its radius on screen is in this window (CSS px), times the planet's gate. */
export const MOON_ORBIT_WINDOW = Object.freeze({ inFrom: 12, inTo: 40, outFrom: 4000, outTo: 16000 });
export const MOON_ORBIT_ALPHA = 0.3;
/** ... and gives way once the planet's own radius on screen passes `from` (gone at `to`, CSS px): close to a planet
 * the view is about the planet (its rings, its face), as the planets' own orbit guides give way near one. */
export const MOON_ORBIT_PARENT_FADE = Object.freeze({ from: 40, to: 80 });
/** The share (0..1) of a moon's orbit line kept for the planet's radius on screen (CSS px). @param {number} parentPx */
export const moonOrbitParentFade = (parentPx) => 1 - smoothstep(MOON_ORBIT_PARENT_FADE.from, MOON_ORBIT_PARENT_FADE.to, parentPx);
/** The moons' orbit lines are uploaded again once the clock has moved this far from the last ones (Phobos's periapsis turns about a degree a day). */
export const MOON_ORBIT_REFRESH_DAYS = 1;

/** The share (0..1) of a planet's moons shown, from the planet's radius on screen (CSS px). @param {number} parentPx */
export const moonGate = (parentPx) => smoothstep(MOON_PARENT_MIN_PX, 2 * MOON_PARENT_MIN_PX, parentPx);

/**
 * How a moon of `truePx` radius on screen is drawn: its radius on screen and the share of its lit colour.
 * At MOON_POINT_PX and above: as it is. Below: a disc of MOON_POINT_PX whose light falls with its true area,
 * never below MOON_POINT_FLOOR; `gate` (moonGate) fades all of it.
 * @param {number} truePx @param {number} gate
 */
export function moonPoint(truePx, gate) {
  if (!(truePx > 0) || !(gate > 0)) return { drawPx: 0, light: 0 };
  if (truePx >= MOON_POINT_PX) return { drawPx: truePx, light: gate };
  return { drawPx: MOON_POINT_PX, light: gate * Math.max(MOON_POINT_FLOOR, (truePx / MOON_POINT_PX) ** 2) };
}

// ---- the card ----

/** "1,821.5" @param {number} x @param {number} [digits] */
const num = (x, digits = 0) => x.toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/**
 * A moon's card lines: its parent, size, orbit, rotation, accuracy and what its globe is. Every value
 * from the tables is marked "to verify" until its table is verified (solsys_moons_check.py,
 * solsys_radii_check.py, solsys_poles_check.py on a runner).
 * @param {{name: string, radiusKm: number, shapeKm: readonly number[], verified?: boolean}} body  bodies.js MOON_BODIES entry
 * @param {MoonElements} el
 * @param {{name: string, equatorialRadiusKm: number}} parent
 */
export function moonCardNote(body, el, parent) {
  const sizeTv = body.verified ? '' : ' (to verify)', orbitTv = el.verified ? '' : ' (to verify)';
  const [a, b, c] = body.shapeKm;
  const triaxial = a - c > 0.05 * a;
  const size = triaxial
    ? `Size: ${num(a, 1)} x ${num(b, 1)} x ${num(c, 1)} km${sizeTv}, drawn as that ellipsoid, its long axis toward ${parent.name}.`
    : `Radius: ${num(body.radiusKm, body.radiusKm < 1000 ? 1 : 0)} km${sizeTv}.`;
  const days = el.periodDays, retro = el.incDeg > 90;
  const orbit = `Orbit: about ${num(el.aKm)} km from ${parent.name}'s centre (${num(el.aKm / parent.equatorialRadiusKm, 1)} ${parent.name} radii), ` +
    `once every ${days < 2 ? `${num(days * 24, 1)} hours` : `${num(days, 2)} days`}${retro ? `, backwards (retrograde), tilted about ${num(el.incDeg)} degrees` : ''}${orbitTv}.`;
  const turn = `It turns once per orbit, keeping one face to ${parent.name} (synchronous); its slight rocking is not drawn.`;
  const where = el.source === 'iau-pluto-w'
    ? `Position: on ${parent.name}'s prime meridian, which by definition faces it; approximate (to verify).`
    : el.phaseDoubt ? 'Position: where it is along its orbit is not yet known (two sources typed here disagree; to be checked against NASA JPL); its orbit is approximate.'
    : 'Position approximate: computed from mean orbital elements, it can be off by degrees along its orbit, and some moons by more over decades (to be checked against NASA JPL).';
  const globe = 'Globe: size and position real; surface not drawn yet (a flat illustrative tint). Lit by the Sun; eclipsed by nothing: shadows of planets and moons are not drawn.';
  return `Moon of ${parent.name}. ${size} ${orbit} ${turn} ${where} ${globe}`;
}
