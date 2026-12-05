// Map of the universe: the large round moons of the planets and Pluto (BODIES-PLAN item 16, first half):
// where they are at the app clock, their orbits, the frame they turn in, what their card says, and when
// they are worth drawing. Pure maths, DOM-free and node-testable; the physical table (radii, IAU poles,
// tints) is bodies.js MOON_BODIES, the drawing layers/bodies.js.
//
// ORBITS (v168). Each moon is a PRECESSING ELLIPSE about its parent: at `days` since J2000.0 (TDB, taken as TT)
//   node = nodeDeg + nodeRateDegPerDay days, argument of periapsis = periDeg + periRateDegPerDay days,
//   mean anomaly = meanAnomalyDeg + meanMotionDegPerDay days (+ libration: ampDeg sin(2 pi days / periodDays + phaseDeg)),
// the inclination to a fixed reference plane whose pole is `plane` (RA, Dec, ICRF), the node counted in that plane
// from the plane's own ascending node on the ICRF equator (right ascension of the pole + 90 degrees). That is the
// convention of NASA JPL's "Planetary Satellite Mean Elements" (https://ssd.jpl.nasa.gov/sats/elem/sep.html; its
// legend, as printed in run 47551622822: "node: longitude of the ascending node measured from the node of the
// reference plane on the ICRF equator"; "i: inclination with respect to the reference plane").
// WHERE THE NUMBERS COME FROM:
// - `table`: JPL's row for the moon EXACTLY as the page prints it (ephemeris, frame, epoch, a, e, w, M, i, node, P,
//   P apsis, P node, and for Laplace frames the plane's pole and tilt), copied from the raw rows the check printed
//   (run 47551622822; the check compares every number with the page). It is what the card quotes (a, P).
// - `plane`: the table's Laplace pole (printed to 0.1 degree) for Mars's, Jupiter's and Saturn's moons; for the
//   tables JPL gives in the planet's EQUATORIAL frame (Uranus, Neptune, Pluto), the planet's pole: the IAU's
//   (bodies.js; Archinal et al. 2018), for Uranus the pole of its moons' motion (RA 77.311, Dec +15.175), opposite
//   the IAU north pole, as JPL's Uranian Laplace planes are stated (RA 77.3, Dec 15.2, tilt 180).
// - the elements and rates: FITTED by least squares to JPL Horizons' geometric places of the moon from its parent's
//   centre (ICRF), 782 per moon from 1990 to 2050 (every 30 days, and 25 points per window over 1.5 orbits from
//   J2000 and from 2026-12-05), printed by tools/universe/builders/solsys_moons_check.py --dump in run 47551622822,
//   with the plane held at the pole above, started from JPL's row. WHY NOT THE TABLE ALONE: placed from the table as
//   printed (M run at 360 / P, the precessions at P apsis and P node in either sense), the moons are right at J2000
//   for Mars, Jupiter, Uranus and Pluto (0.1 to 1 degree) but drift tens to 180 degrees within decades (P is
//   printed to 4 to 6 digits: Phobos's 0.3187 days alone is off by hundreds of degrees over 25 years), and Saturn's
//   SAT441 rows are 5 to 157 degrees from Horizons even at J2000. JPL's page itself warns that these mean elements
//   "are not intended for ephemeris computation". Mimas and Tethys carry a LIBRATION term (their 2:1 resonance swings
//   Mimas about 44 degrees and Tethys about 2 along their orbits, once in about 71 years), fitted with the rest.
// - `worstDeg`: the largest angle, seen from the parent, between the place here and Horizons' over those 782 places
//   (1990-2050), measured by tests/unit.mjs on a fixture of them (tests/fixtures/universe-moons, a subset)
//   and over all of them by the check on a runner. The card states it rounded up. Outside 1990-2050 the error
//   grows (Mimas's libration fitted over 60 years, the rates' small errors): the card says so.
// Positions are geometric, ICRF (= the map's J2000 world frame), relative to the parent's centre; solarsystem.js
// adds the parent's place.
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

/** The runner run whose log holds JPL's rows and Horizons' places these elements come from. */
export const MOON_FIT_RUN = '47551622822';

/** Where the numbers come from (keys of MOON_ELEMENTS[].source). */
export const MOON_SOURCES = deepFreeze({
  'jpl-sat-elem': { title: 'NASA JPL Solar System Dynamics: Planetary Satellite Mean Elements (the `table` rows, as printed)',
    url: 'https://ssd.jpl.nasa.gov/sats/elem/sep.html', fields: 'ephemeris, frame, epoch, a, e, w, M, i, node, P, P apsis, P node, R.A., Dec., Tilt' },
  'horizons-fit': { title: `Mean elements fitted to NASA JPL Horizons' places 1990-2050 (run ${MOON_FIT_RUN})`,
    url: 'https://ssd.jpl.nasa.gov/horizons/', fields: 'a, e, i, node, w, M, their rates, Mimas\'s and Tethys\'s libration' }
});

/**
 * @typedef {Object} MoonTableRow  JPL's row as printed (null: the page prints "-" or the column is not in its table)
 * @property {string} ephemeris @property {'laplace' | 'equatorial' | 'ecliptic'} frame @property {string} epoch
 * @property {number} a @property {number} e @property {number} w @property {number} M @property {number} i @property {number} node
 * @property {number} P  days ("sidereal period" in JPL's legend)
 * @property {number | null} Papsis @property {number | null} Pnode  years
 * @property {number} [ra] @property {number} [dec] @property {number} [tilt]  the Laplace plane's pole, degrees (Laplace frames only)
 */

/**
 * @typedef {Object} MoonElements
 * @property {string} id      bodies.js MOON_BODIES id
 * @property {string} parent  the planet's (or Pluto's) bodies.js id
 * @property {{raDeg: number, decDeg: number, from: string}} plane  the reference plane's pole, ICRF
 * @property {MoonTableRow} table  JPL's mean elements as printed
 * @property {number} aKm     semi-major axis (fitted)
 * @property {number} e
 * @property {number} incDeg  to the reference plane
 * @property {number} nodeDeg from the reference plane's node on the ICRF equator, at J2000
 * @property {number} periDeg argument of periapsis at J2000
 * @property {number} meanAnomalyDeg  at J2000
 * @property {number} meanMotionDegPerDay  the mean anomaly's rate
 * @property {number} nodeRateDegPerDay
 * @property {number} periRateDegPerDay
 * @property {{ampDeg: number, periodDays: number, phaseDeg: number}} [libration]  added to the mean anomaly
 * @property {number} worstDeg  measured: the largest angle from Horizons' place, 1990-2050
 * @property {string} source  a key of MOON_SOURCES (the elements'; the table's is 'jpl-sat-elem')
 * @property {boolean} verified  true: the elements were measured against Horizons' places from a runner (MOON_FIT_RUN)
 */

/** The planets' poles for JPL's equatorial-frame tables (bodies.js rotation alpha0, delta0 at J2000; Uranus's reversed). */
const URANUS_MOTION_POLE = { raDeg: 77.311, decDeg: 15.175, from: 'IAU Uranus pole, reversed (the moons\' motion)' };
const NEPTUNE_POLE = { raDeg: 299.36, decDeg: 43.46, from: 'IAU Neptune pole (J2000, without its periodic term)' };
const PLUTO_POLE = { raDeg: 132.993, decDeg: -6.163, from: 'IAU Pluto pole' };

/** @type {readonly MoonElements[]} */
export const MOON_ELEMENTS = deepFreeze(/** @type {MoonElements[]} */ ([
  // Mars (MAR099)
  { id: 'phobos', parent: 'mars', plane: { raDeg: 317.7, decDeg: 52.9, from: 'table' },
    table: { ephemeris: 'MAR099', frame: 'laplace', epoch: '2000-01-01.5 TDB', a: 9375.0, e: 0.015, w: 216.3, M: 189.7, i: 1.1, node: 169.2, P: 0.3187, Papsis: 1.1, Pnode: 2.3, ra: 317.7, dec: 52.9, tilt: 0.0 },
    aKm: 9374.7, e: 0.015141, incDeg: 1.0741, nodeDeg: 169.2627, periDeg: 215.5404, meanAnomalyDeg: 190.2419,
    meanMotionDegPerDay: 1128.409594549, nodeRateDegPerDay: -0.4357852122, periRateDegPerDay: 0.8710834348, worstDeg: 0.81 },
  { id: 'deimos', parent: 'mars', plane: { raDeg: 316.6, decDeg: 53.5, from: 'table' },
    table: { ephemeris: 'MAR099', frame: 'laplace', epoch: '2000-01-01.5 TDB', a: 23457.0, e: 0.0, w: 0.0, M: 205.0, i: 1.8, node: 54.3, P: 1.2625, Papsis: 0.0, Pnode: 56.2, ra: 316.6, dec: 53.5, tilt: 0.9 },
    aKm: 23457.4, e: 0.000251, incDeg: 1.7947, nodeDeg: 55.2695, periDeg: 194.1468, meanAnomalyDeg: 10.0767,
    meanMotionDegPerDay: 285.144072694, nodeRateDegPerDay: -0.0181611221, periRateDegPerDay: 0.0359666805, worstDeg: 0.36 },
  // Jupiter (JUP365)
  { id: 'io', parent: 'jupiter', plane: { raDeg: 268.1, decDeg: 64.5, from: 'table' },
    table: { ephemeris: 'JUP365', frame: 'laplace', epoch: '2000-01-01.5 TDB', a: 421800.0, e: 0.004, w: 49.1, M: 330.9, i: 0.0, node: 0.0, P: 1.762732, Papsis: 1.333, Pnode: 0.0, ra: 268.1, dec: 64.5, tilt: 0.0 },
    aKm: 421756, e: 0.000263, incDeg: 0.0038, nodeDeg: 307.9147, periDeg: 104.8364, meanAnomalyDeg: 327.1721,
    meanMotionDegPerDay: 202.839267466, nodeRateDegPerDay: 0.0428411392, periRateDegPerDay: 0.6068487748, worstDeg: 0.525 },
  { id: 'europa', parent: 'jupiter', plane: { raDeg: 268.1, decDeg: 64.5, from: 'table' },
    table: { ephemeris: 'JUP365', frame: 'laplace', epoch: '2000-01-01.5 TDB', a: 671100.0, e: 0.009, w: 45.0, M: 345.4, i: 0.5, node: 184.0, P: 3.525463, Papsis: 1.394, Pnode: 30.202, ra: 268.1, dec: 64.5, tilt: 0.0 },
    aKm: 670945.7, e: 0.000569, incDeg: 0.4623, nodeDeg: 183.937, periDeg: 45.0837, meanAnomalyDeg: 345.4505,
    meanMotionDegPerDay: 100.687369798, nodeRateDegPerDay: -0.0326805755, periRateDegPerDay: 0.7200342493, worstDeg: 1.247 },
  { id: 'ganymede', parent: 'jupiter', plane: { raDeg: 268.2, decDeg: 64.6, from: 'table' },
    table: { ephemeris: 'JUP365', frame: 'laplace', epoch: '2000-01-01.5 TDB', a: 1070400.0, e: 0.001, w: 198.3, M: 324.8, i: 0.2, node: 58.5, P: 7.155588, Papsis: 68.301, Pnode: 137.812, ra: 268.2, dec: 64.6, tilt: 0.1 },
    aKm: 1070437.1, e: 0.00186, incDeg: 0.2259, nodeDeg: 41.3987, periDeg: 244.5556, meanAnomalyDeg: 295.6987,
    meanMotionDegPerDay: 50.312041559, nodeRateDegPerDay: -0.0059670402, periRateDegPerDay: 0.0115329492, worstDeg: 0.147 },
  { id: 'callisto', parent: 'jupiter', plane: { raDeg: 268.7, decDeg: 64.8, from: 'table' },
    table: { ephemeris: 'JUP365', frame: 'laplace', epoch: '2000-01-01.5 TDB', a: 1882700.0, e: 0.007, w: 43.8, M: 87.4, i: 0.3, node: 309.1, P: 16.69044, Papsis: 277.921, Pnode: 577.264, ra: 268.7, dec: 64.8, tilt: 0.4 },
    aKm: 1882744, e: 0.007293, incDeg: 0.2235, nodeDeg: 300.0667, periDeg: 54.0728, meanAnomalyDeg: 86.2483,
    meanMotionDegPerDay: 21.569282605, nodeRateDegPerDay: -0.0018386781, periRateDegPerDay: 0.0036287051, worstDeg: 0.053 },
  // Saturn (SAT441)
  { id: 'mimas', parent: 'saturn', plane: { raDeg: 40.6, decDeg: 83.5, from: 'table' },
    table: { ephemeris: 'SAT441', frame: 'laplace', epoch: '2000-01-01.5 TDB', a: 186000.0, e: 0.02, w: 160.4, M: 275.3, i: 1.6, node: 66.2, P: 0.942422, Papsis: 0.493, Pnode: 0.986, ra: 40.6, dec: 83.5, tilt: 0.0 },
    aKm: 185529.5, e: 0.019755, incDeg: 1.5729, nodeDeg: 172.9837, periDeg: 332.7581, meanAnomalyDeg: 14.2029,
    meanMotionDegPerDay: 380.99371528, nodeRateDegPerDay: -0.999490567, periRateDegPerDay: 2.0003821002, libration: { ampDeg: -44.082, periodDays: 26019.3, phaseDeg: 320.73 }, worstDeg: 1.038 },
  { id: 'enceladus', parent: 'saturn', plane: { raDeg: 40.6, decDeg: 83.5, from: 'table' },
    table: { ephemeris: 'SAT441', frame: 'laplace', epoch: '2000-01-01.5 TDB', a: 238400.0, e: 0.005, w: 119.5, M: 57.0, i: 0.0, node: 0.0, P: 1.370218, Papsis: 2.916, Pnode: 0.0, ra: 40.6, dec: 83.5, tilt: 0.0 },
    aKm: 238032.1, e: 0.0003, incDeg: 0.0024, nodeDeg: 204.0425, periDeg: 316.0659, meanAnomalyDeg: 22.1487,
    meanMotionDegPerDay: 262.720376676, nodeRateDegPerDay: 1.1322556683, periRateDegPerDay: -1.1207357905, worstDeg: 1.005 },
  { id: 'tethys', parent: 'saturn', plane: { raDeg: 40.6, decDeg: 83.5, from: 'table' },
    table: { ephemeris: 'SAT441', frame: 'laplace', epoch: '2000-01-01.5 TDB', a: 295000.0, e: 0.001, w: 335.3, M: 0.0, i: 1.1, node: 273.0, P: 1.887802, Papsis: 0.005, Pnode: 4.982, ra: 40.6, dec: 83.5, tilt: 0.0 },
    aKm: 294672.8, e: 0.000023, incDeg: 1.0919, nodeDeg: 259.742, periDeg: 354.8918, meanAnomalyDeg: 293.7758,
    meanMotionDegPerDay: 190.70129949, nodeRateDegPerDay: -0.1978385037, periRateDegPerDay: 0.1944446173, libration: { ampDeg: 2.121, periodDays: 25985.8, phaseDeg: 320.63 }, worstDeg: 0.079 },
  { id: 'dione', parent: 'saturn', plane: { raDeg: 40.6, decDeg: 83.5, from: 'table' },
    table: { ephemeris: 'SAT441', frame: 'laplace', epoch: '2000-01-01.5 TDB', a: 377700.0, e: 0.002, w: 116.0, M: 212.0, i: 0.0, node: 0.0, P: 2.736916, Papsis: 11.698, Pnode: 0.0, ra: 40.6, dec: 83.5, tilt: 0.0 },
    aKm: 377399, e: 0.000217, incDeg: 0.0034, nodeDeg: 222.6804, periDeg: 46.3014, meanAnomalyDeg: 267.9271,
    meanMotionDegPerDay: 131.536534202, nodeRateDegPerDay: 4.2778869852, periRateDegPerDay: -4.2794908046, worstDeg: 0.297 },
  { id: 'rhea', parent: 'saturn', plane: { raDeg: 40.6, decDeg: 83.5, from: 'table' },
    table: { ephemeris: 'SAT441', frame: 'laplace', epoch: '2000-01-01.5 TDB', a: 527200.0, e: 0.001, w: 44.3, M: 31.5, i: 0.3, node: 133.7, P: 4.517503, Papsis: 33.939, Pnode: 35.775, ra: 40.6, dec: 83.5, tilt: 0.0 },
    aKm: 527067.1, e: 0.000995, incDeg: 0.3273, nodeDeg: 350.8664, periDeg: 213.15, meanAnomalyDeg: 208.1518,
    meanMotionDegPerDay: 79.688529854, nodeRateDegPerDay: -0.027673266, periRateDegPerDay: 0.0291890003, worstDeg: 0.079 },
  { id: 'titan', parent: 'saturn', plane: { raDeg: 36.4, decDeg: 84.0, from: 'table' },
    table: { ephemeris: 'SAT441', frame: 'laplace', epoch: '2000-01-01.5 TDB', a: 1221900.0, e: 0.029, w: 78.3, M: 11.7, i: 0.3, node: 78.6, P: 15.945448, Papsis: 346.68, Pnode: 687.37, ra: 36.4, dec: 84.0, tilt: 0.6 },
    aKm: 1221865.3, e: 0.028701, incDeg: 0.3463, nodeDeg: 23.5554, periDeg: 184.622, meanAnomalyDeg: 163.551,
    meanMotionDegPerDay: 22.575558392, nodeRateDegPerDay: -0.001318668, periRateDegPerDay: 0.0027360361, worstDeg: 0.034 },
  { id: 'iapetus', parent: 'saturn', plane: { raDeg: 288.7, decDeg: 78.9, from: 'table' },
    table: { ephemeris: 'SAT441', frame: 'laplace', epoch: '2000-01-01.5 TDB', a: 3561700.0, e: 0.028, w: 254.5, M: 74.8, i: 7.6, node: 86.5, P: 79.331002, Papsis: 1662.9, Pnode: 3130.302, ra: 288.7, dec: 78.9, tilt: 14.8 },
    aKm: 3560843, e: 0.028428, incDeg: 7.5758, nodeDeg: 74.8214, periDeg: 276.5545, meanAnomalyDeg: 208.8882,
    meanMotionDegPerDay: 4.537664606, nodeRateDegPerDay: -0.0003201289, periRateDegPerDay: 0.0006004441, worstDeg: 0.13 },
  // Uranus (URA182)
  { id: 'miranda', parent: 'uranus', plane: URANUS_MOTION_POLE,
    table: { ephemeris: 'URA182', frame: 'equatorial', epoch: '2000-01-01.5 TDB', a: 129846.0, e: 0.001, w: 154.8, M: 73.0, i: 4.4, node: 100.9, P: 1.413479, Papsis: 8.939, Pnode: 17.787 },
    aKm: 129828.8, e: 0.000238, incDeg: 4.4267, nodeDeg: 100.8563, periDeg: 51.6224, meanAnomalyDeg: 176.2916,
    meanMotionDegPerDay: 254.693207309, nodeRateDegPerDay: -0.0554126018, periRateDegPerDay: 0.0528513267, worstDeg: 1.754 },
  { id: 'ariel', parent: 'uranus', plane: URANUS_MOTION_POLE,
    table: { ephemeris: 'URA182', frame: 'equatorial', epoch: '2000-01-01.5 TDB', a: 190929.0, e: 0.001, w: 9.6, M: 193.5, i: 0.0, node: 0.0, P: 2.520379, Papsis: 28.901, Pnode: 0.0 },
    aKm: 190929, e: 0.000553, incDeg: 0.0089, nodeDeg: 103.1797, periDeg: 304.1383, meanAnomalyDeg: 155.7989,
    meanMotionDegPerDay: 142.835987556, nodeRateDegPerDay: -0.0240005898, periRateDegPerDay: 0.0236630263, worstDeg: 0.27 },
  { id: 'umbriel', parent: 'uranus', plane: URANUS_MOTION_POLE,
    table: { ephemeris: 'URA182', frame: 'equatorial', epoch: '2000-01-01.5 TDB', a: 265986.0, e: 0.004, w: 183.4, M: 253.0, i: 0.1, node: 174.8, P: 4.144177, Papsis: 64.126, Pnode: 129.945 },
    aKm: 265979.8, e: 0.00382, incDeg: 0.0712, nodeDeg: 188.4253, periDeg: 156.919, meanAnomalyDeg: 265.9106,
    meanMotionDegPerDay: 86.860365075, nodeRateDegPerDay: -0.0085028266, periRateDegPerDay: 0.0170110504, worstDeg: 0.109 },
  { id: 'titania', parent: 'uranus', plane: URANUS_MOTION_POLE,
    table: { ephemeris: 'URA182', frame: 'equatorial', epoch: '2000-01-01.5 TDB', a: 436298.0, e: 0.002, w: 184.0, M: 68.1, i: 0.1, node: 29.5, P: 8.705869, Papsis: 579.928, Pnode: 1644.649 },
    aKm: 436283.1, e: 0.001641, incDeg: 0.067, nodeDeg: 346.0379, periDeg: 238.9082, meanAnomalyDeg: 56.621,
    meanMotionDegPerDay: 41.347643831, nodeRateDegPerDay: 0.0028495209, periRateDegPerDay: 0.0009215526, worstDeg: 0.197 },
  { id: 'oberon', parent: 'uranus', plane: URANUS_MOTION_POLE,
    table: { ephemeris: 'URA182', frame: 'equatorial', epoch: '2000-01-01.5 TDB', a: 583511.0, e: 0.002, w: 132.2, M: 143.6, i: 0.1, node: 76.8, P: 13.463237, Papsis: 158.604, Pnode: 192.798 },
    aKm: 583450.3, e: 0.001388, incDeg: 0.1948, nodeDeg: 40.1851, periDeg: 139.7542, meanAnomalyDeg: 172.6267,
    meanMotionDegPerDay: 26.737708873, nodeRateDegPerDay: -0.0017678768, periRateDegPerDay: 0.0035409623, worstDeg: 0.184 },
  // Neptune (NEP098, retrograde)
  { id: 'triton', parent: 'neptune', plane: NEPTUNE_POLE,
    table: { ephemeris: 'NEP098', frame: 'equatorial', epoch: '2000-01-01.5 TDB', a: 354800.0, e: 0.0, w: 0.0, M: 63.0, i: 157.3, node: 177.7, P: 5.8792, Papsis: 675.2, Pnode: 299.4 },
    aKm: 354759.1, e: 0.000127, incDeg: 156.8254, nodeDeg: 177.8682, periDeg: 77.0813, meanAnomalyDeg: 341.516,
    meanMotionDegPerDay: 61.256141752, nodeRateDegPerDay: 0.0014340246, periRateDegPerDay: 0.0025527326, worstDeg: 0.008 },
  // Pluto (PLU060)
  { id: 'charon', parent: 'pluto', plane: PLUTO_POLE,
    table: { ephemeris: 'PLU060', frame: 'equatorial', epoch: '2000-01-01.5 TDB', a: 19600.0, e: 0.0, w: 0.0, M: 304.1, i: 0.0, node: 0.0, P: 6.387222, Papsis: null, Pnode: null },
    aKm: 19595.8, e: 0.000161, incDeg: 0.005, nodeDeg: 352.3588, periDeg: 162.9364, meanAnomalyDeg: 148.8257,
    meanMotionDegPerDay: 56.362522545, nodeRateDegPerDay: 0.1205322422, periRateDegPerDay: -0.1205242197, worstDeg: 0.09 }
].map((m) => ({ source: 'horizons-fit', verified: true, ...m }))));

/** @param {string} id */
export const moonElementsById = (id) => MOON_ELEMENTS.find((m) => m.id === id);

/** The planets (and Pluto) that have moons here, each with its moons' ids, outermost last. */
export const MOON_SYSTEMS = deepFreeze(MOON_ELEMENTS.reduce((/** @type {Record<string, string[]>} */ out, m) => {
  (out[m.parent] ??= []).push(m.id);
  return out;
}, {}));

/** The years over which each moon's worstDeg was measured against Horizons. */
export const MOON_CHECKED_YEARS = Object.freeze([1990, 2050]);

/** TT - UTC since 2017 and J2000.0, as solarsystem.js iauAngles takes them. */
const TT_MINUS_UTC_MS = 69184, J2000_MS = Date.UTC(2000, 0, 1, 12), DAY_MS = 86400000;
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
 * The elements at `days` since J2000 (degrees): node, periapsis and mean anomaly run on at their rates, the
 * mean anomaly with its libration where the moon has one (header).
 * @param {MoonElements} el @param {number} days
 */
export function elementsAt(el, days) {
  const lib = el.libration ? el.libration.ampDeg * Math.sin(2 * Math.PI * days / el.libration.periodDays + el.libration.phaseDeg * RAD) : 0;
  return { aKm: el.aKm, e: el.e, incDeg: el.incDeg, periDeg: el.periDeg + el.periRateDegPerDay * days,
    nodeDeg: el.nodeDeg + el.nodeRateDegPerDay * days, meanAnomalyDeg: el.meanAnomalyDeg + el.meanMotionDegPerDay * days + lib };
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

/** The card's bound on a moon's place: its measured worstDeg rounded UP to a tenth of a degree. @param {MoonElements} el */
export const moonAccuracyDeg = (el) => Math.max(0.1, Math.ceil(el.worstDeg * 10 - 1e-9) / 10);

/**
 * A moon's card lines: its parent, size, orbit, rotation, accuracy and what its globe is. A value not checked
 * on a runner is marked "to verify" (MOON_BODIES[].verified: the mean radius against Horizons,
 * solsys_radii_check.py; the axes against pck00011, solsys_poles_check.py; MOON_ELEMENTS[].verified: the
 * orbit and place, solsys_moons_check.py).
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
  const days = el.table.P, retro = el.incDeg > 90, aKm = el.table.a;
  const orbit = `Orbit: about ${num(aKm)} km from ${parent.name}'s centre (${num(aKm / parent.equatorialRadiusKm, 1)} ${parent.name} radii), ` +
    `once every ${days < 2 ? `${num(days * 24, 1)} hours` : `${num(days, 2)} days`}${retro ? `, backwards (retrograde), tilted about ${num(el.incDeg)} degrees` : ''}${orbitTv}.`;
  const turn = `It turns once per orbit, keeping one face to ${parent.name} (synchronous); its slight rocking is not drawn.`;
  const [from, to] = MOON_CHECKED_YEARS;
  const where = `Position approximate: from mean orbital elements fitted to NASA JPL Horizons, within ${num(moonAccuracyDeg(el), 1)} degrees ` +
    `of Horizons' place ${from}-${to}${el.verified ? '' : ' (to verify)'}${el.libration ? ', its resonant swing along the orbit included' : ''}; ` +
    'further off before and after those years.';
  const globe = 'Globe: size and position real; surface not drawn yet (a flat illustrative tint). Lit by the Sun; eclipsed by nothing: shadows of planets and moons are not drawn.';
  return `Moon of ${parent.name}. ${size} ${orbit} ${turn} ${where} ${globe}`;
}
