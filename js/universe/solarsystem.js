// Map of the universe: the Solar System at one instant of the app clock.
// Pure and DOM-free: positions and orbit guides from js/planets.js, the
// markers for each body (rules H2 and H3 through their radius and parent).
//
// Frames and units: geocentric J2000 equatorial (= the map's world frame, to
// well under an arcsecond), metres. js/planets.js is geometric (no light
// time): bodies are drawn where they ARE at the clock's instant; the readout
// says how long their light takes. Accuracy: planets to arcminutes (JPL's
// approximate elements), the Moon to ELP-2000/82 as truncated by Meeus;
// measured against Horizons by solsys_ephemeris_check.py. The other planets'
// moons (js/universe/moons.js): mean orbital elements about their parent, fitted
// to Horizons and checked by solsys_moons_check.py (run 47553595154), synchronous frames.

import { computePlanetPositions, computeSunPosition, computeMoonPosition, planetOrbit, ORBIT_BODIES } from '../planets.js';
import { raDecToVec, gmstDeg } from '../astro.js';
import { AU_M, M_PER_KM } from './units.js';
import { BODIES, MOON_BODIES } from './bodies.js';
import { MOON_ELEMENTS, moonOffsetM, moonOrbitM, synchronousFrame, MOON_PARENT_MIN_PX } from './moons.js';

/** @typedef {import('./markers.js').Marker} Marker */
/** @typedef {import('./layers/bodies.js').SolarSystemState} SolarSystemState */

/**
 * What the viewer is told about the Solar System's accuracy, in plain words,
 * until bodies have cards (then each card states its own). The figures are
 * the worst errors measured against NASA JPL's Horizons over 1900 to 2100 by
 * tools/universe/builders/solsys_ephemeris_check.py, run 47286279753
 * (Moon 65.7 km, Jupiter 1,862,316 km, Saturn 8,004,921 km).
 */
export const SOLAR_SYSTEM_ACCURACY = 'Sun, planets and Moon at true size, where they are at the time shown: the Moon to within '
  + '70 km, the planets to within 8 million km (Saturn, the worst; 1900-2100, checked against NASA JPL). Earth (cloud-free) and the '
  + 'Moon (without its slight rocking) are real pictures; the other planets are tinted.';

/** The Sun's name anchors the Solar System's scene, then gives way to Earth's (log10 m: where the belts have faded, rule H4). */
export const SUN_NAME_MAX_LOG_D = 15.5;

/** Orbit guides are recomputed when the clock has moved this far since the last ones (their shape barely changes). */
export const ORBIT_REFRESH_DAYS = 30;

/**
 * Positions of every body at `date`, geocentric world metres.
 * @param {Date} date
 * @returns {Record<string, number[]>}
 */
export function bodyPositions(date) {
  /** @type {Record<string, number[]>} */
  const out = { earth: [0, 0, 0] };
  const sun = computeSunPosition(date);
  out.sun = raDecToVec(sun.ra, sun.dec).map((x) => x * sun.distanceAu * AU_M);
  for (const p of computePlanetPositions(date)) out[p.body] = raDecToVec(p.ra, p.dec).map((x) => x * p.distanceAu * AU_M);
  const moon = computeMoonPosition(date);
  out.moon = raDecToVec(moon.ra, moon.dec).map((x) => x * moon.distanceKm * M_PER_KM);
  // The other planets' moons (moons.js): their parent's place plus their offset from mean elements.
  for (const el of MOON_ELEMENTS) {
    const p = out[el.parent], o = moonOffsetM(el, date);
    if (p) out[el.id] = [p[0] + o[0], p[1] + o[1], p[2] + o[2]];
  }
  return out;
}

/**
 * Earth's body frame (+X Greenwich, +Z north) in the world at `date`: turned
 * about the pole by Greenwich mean sidereal time (js/astro.js gmstDeg, the
 * same the sky view uses for an observer's zenith), so the face toward the
 * Sun is the day side of the clock's instant and an observer's side of the
 * globe matches their sky. Precession and nutation of the pole since J2000
 * (about a third of a degree by 2026) are not applied, as the sky view does
 * not apply them either. Column-major mat3, body -> world.
 * @param {Date} date
 */
export function earthRotation(date) {
  const t = gmstDeg(date) * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
  return [c, s, 0, -s, c, 0, 0, 0, 1];
}

/** The J2000 ecliptic pole in the world frame (IAU 1976 obliquity). */
const ECLIPTIC_POLE = (() => { const e = 84381.448 / 3600 * Math.PI / 180; return [0, -Math.sin(e), Math.cos(e)]; })();

/**
 * The Moon's body frame in the world: it keeps one face to Earth, so
 * longitude 0 (+X) points from the Moon to Earth's centre, and its north (+Z)
 * is the ecliptic pole made square to that (the Moon's own pole is within
 * about 1.5 degrees of it). The slight rocking of the face we see (libration,
 * up to about 8 degrees) is not modelled; the legend says so. Column-major
 * mat3, body -> world.
 * @param {readonly number[]} moonPosM  geocentric, metres
 */
export function moonRotation(moonPosM) {
  const r = Math.hypot(moonPosM[0], moonPosM[1], moonPosM[2]);
  const x = moonPosM.map((v) => -v / r);
  const p = ECLIPTIC_POLE, k = p[0] * x[0] + p[1] * x[1] + p[2] * x[2];
  const zr = [p[0] - k * x[0], p[1] - k * x[1], p[2] - k * x[2]], zn = Math.hypot(...zr);
  const z = zr.map((v) => v / zn);
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return [...x, ...y, ...z];
}

/** TT - UTC since 2017 (37 leap seconds + 32.184 s). Earlier it was a few seconds less (64.184 s in 2000), and
 * TDB differs from TT by under 2 ms: at most 0.05 degree of Jupiter's turn, the fastest. */
const TT_MINUS_UTC_MS = 69184;
/** J2000.0 (2000-01-01 12:00 TT) as a UTC-based Date time, read as TT. */
const J2000_MS = Date.UTC(2000, 0, 1, 12);

/**
 * A body's IAU pole and prime meridian at `date` (bodies.js RotationModel, with
 * the periodic terms it keeps), degrees.
 * @param {import('./bodies.js').RotationModel} model
 * @param {Date} date
 * @returns {{alpha0: number, delta0: number, w: number}}
 */
export function iauAngles(model, date) {
  const d = (date.getTime() + TT_MINUS_UTC_MS - J2000_MS) / 86400000, T = d / 36525;
  const r = Math.PI / 180, p = model.periodic ?? {};
  /** @param {readonly (readonly number[])[] | undefined} terms @param {(x: number) => number} f */
  const sum = (terms, f) => (terms ?? []).reduce((s, t) => s + t[0] * f((t[1] + t[2] * T) * r), 0);
  return {
    alpha0: model.alpha0[0] + model.alpha0[1] * T + sum(p.alpha0, Math.sin),
    delta0: model.delta0[0] + model.delta0[1] * T + sum(p.delta0, Math.cos),
    w: model.w[0] + model.w[1] * d + sum(p.w, Math.sin)
  };
}

/**
 * A body's frame in the world from its IAU rotation model: +Z its north pole
 * (alpha0, delta0), +X its prime meridian (W from the node of its equator on
 * the J2000 equator, at right ascension alpha0 + 90 degrees), +Y = Z x X. The
 * same convention as earthRotation and moonRotation: column-major mat3, body ->
 * world (J2000 equatorial). Light time is not applied, as positions are
 * geometric too.
 * @param {import('./bodies.js').RotationModel} model
 * @param {Date} date
 * @returns {number[]}
 */
export function iauRotation(model, date) {
  const { alpha0, delta0, w } = iauAngles(model, date), r = Math.PI / 180;
  const ca = Math.cos(alpha0 * r), sa = Math.sin(alpha0 * r), cd = Math.cos(delta0 * r), sd = Math.sin(delta0 * r);
  const cw = Math.cos(w * r), sw = Math.sin(w * r);
  const n = [-sa, ca, 0], q = [-sd * ca, -sd * sa, cd], z = [cd * ca, cd * sa, sd];   // node, pole x node, pole
  const x = [0, 1, 2].map((i) => cw * n[i] + sw * q[i]), y = [0, 1, 2].map((i) => -sw * n[i] + cw * q[i]);
  return [...x, ...y, ...z];
}

/**
 * Every body's frame in the world at `date`, by id: Earth's from sidereal time
 * (earthRotation), the Moon's facing Earth (moonRotation), the others' from their
 * IAU model (iauRotation). Column-major mat3, body -> world.
 * @param {Date} date
 * @param {Record<string, number[]>} positionsM  from bodyPositions(date)
 * @returns {Record<string, number[]>}
 */
export function bodyRotations(date, positionsM) {
  /** @type {Record<string, number[]>} */
  const out = {};
  for (const b of BODIES) {
    if (b.id === 'earth') out.earth = earthRotation(date);
    else if (b.id === 'moon') out.moon = moonRotation(positionsM.moon);
    else if (b.rotation) out[b.id] = iauRotation(b.rotation, date);
  }
  return out;
}

/**
 * The moons' frames (bodies.js MOON_BODIES, all synchronous): +Z the IAU north pole at `date` (iauAngles: alpha0,
 * delta0 and the periodic terms kept), +X toward the parent (moons.js synchronousFrame). Column-major mat3, body -> world.
 * @param {Date} date
 * @param {Record<string, number[]>} positionsM  from bodyPositions(date)
 * @returns {Record<string, number[]>}
 */
export function moonRotations(date, positionsM) {
  /** @type {Record<string, number[]>} */
  const out = {};
  const r = Math.PI / 180;
  for (const b of MOON_BODIES) {
    const at = positionsM[b.id], p = positionsM[b.parent];
    if (!at || !p) continue;
    const { alpha0, delta0 } = iauAngles(b.rotation, date);
    const pole = [Math.cos(delta0 * r) * Math.cos(alpha0 * r), Math.cos(delta0 * r) * Math.sin(alpha0 * r), Math.sin(delta0 * r)];
    out[b.id] = synchronousFrame(pole, [at[0] - p[0], at[1] - p[1], at[2] - p[2]]);
  }
  return out;
}

/**
 * The moons' orbits at `date` (moons.js moonOrbitM), metres from their parent's centre, ICRF, by moon id.
 * @param {Date} date
 * @returns {Record<string, Float64Array>}
 */
export function moonOrbitGuides(date) {
  /** @type {Record<string, Float64Array>} */
  const out = {};
  for (const el of MOON_ELEMENTS) out[el.id] = moonOrbitM(el, date, el.e > 0.01 ? 192 : 128);
  return out;
}

/**
 * Orbit guides at `date`: heliocentric AU triples by body id (the Earth-Moon barycentre's as 'earth').
 * @param {Date} date
 * @returns {Record<string, Float64Array>}
 */
export function orbitGuides(date) {
  /** @type {Record<string, Float64Array>} */
  const out = {};
  for (const body of ORBIT_BODIES) out[body] = planetOrbit(body, date, body === 'pluto' || body === 'neptune' ? 512 : 256);
  return out;
}

/**
 * Markers for the bodies: each carries its radius (H2: the marker gives way
 * to the body once it is large enough to see) and its parent (H3: the Moon
 * collapses into Earth, the planets into the Sun).
 * @param {Record<string, number[]>} positionsM
 * @returns {Marker[]}
 */
export function bodyMarkers(positionsM) {
  /** @type {Marker[]} */
  const planets = BODIES.filter((b) => b.id !== 'earth' && positionsM[b.id]).map((b) => ({
    id: `body:${b.id}`, name: b.name, kind: b.kind === 'star' ? 'sun' : 'planet', origin: /** @type {const} */ ('geocentre'),
    posM: positionsM[b.id], radiusM: b.radiusKm * M_PER_KM,
    ...(b.id === 'sun' ? { maxLogD: SUN_NAME_MAX_LOG_D } : { parentId: b.id === 'moon' ? 'home:earth' : 'body:sun' })
  }));
  // The other planets' moons: named only once their planet is large enough on screen (parentMinPx, moons.js MOON_PARENT_MIN_PX).
  const moons = MOON_BODIES.filter((b) => positionsM[b.id]).map((b) => ({
    id: `body:${b.id}`, name: b.name, kind: 'moon', origin: /** @type {const} */ ('geocentre'), posM: positionsM[b.id],
    radiusM: b.radiusKm * M_PER_KM, parentId: `body:${b.parent}`, parentMinPx: MOON_PARENT_MIN_PX
  }));
  return [...planets, ...moons];
}

/**
 * Everything the scene needs from the clock. Orbits are reused while the
 * clock stays within ORBIT_REFRESH_DAYS of the last ones.
 * @param {Date} date
 * @param {{orbitsAu: Record<string, Float64Array>, atMs: number} | null} [previous]
 * The moons (moons.js): their frames, and their orbits from their parent's centre (recomputed with every call: cheap;
 * layers/bodies.js uploads them again only when a day has passed, moons.js MOON_ORBIT_REFRESH_DAYS).
 * @returns {SolarSystemState & {markers: Marker[], orbitsAtMs: number, rotations: Record<string, number[]>,
 *           moons: {rotations: Record<string, number[]>, orbitsM: Record<string, Float64Array>, atMs: number}}}
 */
export function solarSystemAt(date, previous = null) {
  const positionsM = bodyPositions(date);
  const fresh = !previous || Math.abs(date.getTime() - previous.atMs) > ORBIT_REFRESH_DAYS * 86400000;
  return {
    positionsM,
    orbitsAu: fresh ? orbitGuides(date) : /** @type {{orbitsAu: Record<string, Float64Array>}} */ (previous).orbitsAu,
    orbitsAtMs: fresh ? date.getTime() : /** @type {{atMs: number}} */ (previous).atMs,
    markers: bodyMarkers(positionsM),
    rotations: bodyRotations(date, positionsM),
    moons: { rotations: moonRotations(date, positionsM), orbitsM: moonOrbitGuides(date), atMs: date.getTime() }
  };
}
