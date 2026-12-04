// Map of the universe: the Solar System at one instant of the app clock.
// Pure and DOM-free: positions and orbit guides from js/planets.js, the
// markers for each body (rules H2 and H3 through their radius and parent).
//
// Frames and units: geocentric J2000 equatorial (= the map's world frame, to
// well under an arcsecond), metres. js/planets.js is geometric (no light
// time): bodies are drawn where they ARE at the clock's instant; the readout
// says how long their light takes. Accuracy: planets to arcminutes (JPL's
// approximate elements), the Moon to ELP-2000/82 as truncated by Meeus;
// measured against Horizons by solsys_ephemeris_check.py.

import { computePlanetPositions, computeSunPosition, computeMoonPosition, planetOrbit, ORBIT_BODIES } from '../planets.js';
import { raDecToVec } from '../astro.js';
import { AU_M, M_PER_KM } from './units.js';
import { BODIES } from './bodies.js';

/** @typedef {import('./markers.js').Marker} Marker */
/** @typedef {import('./layers/bodies.js').SolarSystemState} SolarSystemState */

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
  return BODIES.filter((b) => b.id !== 'earth' && positionsM[b.id]).map((b) => ({
    id: `body:${b.id}`, name: b.name, kind: b.kind === 'star' ? 'sun' : 'planet', origin: /** @type {const} */ ('geocentre'),
    posM: positionsM[b.id], radiusM: b.radiusKm * M_PER_KM,
    ...(b.id === 'sun' ? {} : { parentId: b.id === 'moon' ? 'home:earth' : 'body:sun' })
  }));
}

/**
 * Everything the scene needs from the clock. Orbits are reused while the
 * clock stays within ORBIT_REFRESH_DAYS of the last ones.
 * @param {Date} date
 * @param {{orbitsAu: Record<string, Float64Array>, atMs: number} | null} [previous]
 * @returns {SolarSystemState & {markers: Marker[], orbitsAtMs: number}}
 */
export function solarSystemAt(date, previous = null) {
  const positionsM = bodyPositions(date);
  const fresh = !previous || Math.abs(date.getTime() - previous.atMs) > ORBIT_REFRESH_DAYS * 86400000;
  return {
    positionsM,
    orbitsAu: fresh ? orbitGuides(date) : /** @type {{orbitsAu: Record<string, Float64Array>}} */ (previous).orbitsAu,
    orbitsAtMs: fresh ? date.getTime() : /** @type {{atMs: number}} */ (previous).atMs,
    markers: bodyMarkers(positionsM)
  };
}
