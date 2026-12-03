// Evaluate the app's own ephemeris (js/planets.js) at given instants, for
// solsys_ephemeris_check.py. Reads a JSON array of Julian dates (UTC, the
// time scale the app feeds it: JS Date) on stdin; writes one JSON object per
// date with what the app computes, unchanged: geocentric RA, Dec (degrees,
// J2000 equatorial) and distance for every planet, the Sun and the Moon.
//
// It imports the module the app ships rather than a copy, so the comparison
// measures exactly the code that runs on the device.
import { readFileSync } from 'node:fs';
import { computePlanetPositions, computeSunPosition, computeMoonPosition } from '../../../js/planets.js';

const UNIX_EPOCH_JD = 2440587.5;
const MS_PER_DAY = 86400000;

const jds = JSON.parse(readFileSync(0, 'utf8'));
const out = jds.map((jd) => {
  const date = new Date((jd - UNIX_EPOCH_JD) * MS_PER_DAY);
  const planets = {};
  for (const p of computePlanetPositions(date)) {
    planets[p.body] = { ra: p.ra, dec: p.dec, distance_au: p.distanceAu };
  }
  const sun = computeSunPosition(date);
  const moon = computeMoonPosition(date);
  return {
    jd,
    planets,
    sun: { ra: sun.ra, dec: sun.dec, distance_au: sun.distanceAu },
    moon: { ra: moon.ra, dec: moon.dec, distance_km: moon.distanceKm }
  };
});
process.stdout.write(JSON.stringify(out));
