// Map of the universe: the Sun, the planets, Pluto and the Moon as bodies.
// Pure data and DOM-free.
//
// SIZES are each body's mean (volumetric) radius, from the IAU Working Group
// on Cartographic Coordinates and Rotational Elements (Archinal et al. 2018,
// Celest. Mech. Dyn. Astr. 130:22), the Sun's from IAU 2015 Resolution B3 (the
// nominal solar radius). They are checked against JPL Horizons' physical data
// on a runner by tools/universe/builders/solsys_radii_check.py, which reads
// this file; a value that disagrees fails the check, so nothing in BODIES is
// unverified (MOON_BODIES, the moons, below: checked the same way, run 47553729741; `verified` says so). Bodies are drawn as spheres of that radius: true size, but not
// yet their flattening (Saturn's poles are 10% closer than its equator).
//
// SHAPES AND FRAMES (equatorialRadiusKm, polarRadiusKm, rotation) are from the
// same IAU report (Archinal et al. 2018). Each body is an
// oblate spheroid: a = the equatorial radius, c = the polar radius (the mean of
// the north and south polar radii where the report gives both, as for Mars).
// None of these bodies has two unequal equatorial radii in the report; one that
// did would take the mean of the pair here. The rotation model gives the north
// pole's right ascension and declination (alpha0, delta0: J2000 equatorial,
// degrees, constant + rate per Julian century T) and the prime meridian W
// (degrees, constant + rate per day d), counted from J2000.0 TDB. Jupiter's
// and Saturn's W are System III (the period of the magnetic field), not any
// cloud band's. The report's periodic terms are left out where every one is
// under 0.1 degree (Mercury, Jupiter); they are kept for Mars (its slow pole
// precession: 0.42, 1.59 and 0.58 degrees) and Neptune (0.70, 0.51 and 0.48
// degrees), in NAIF's kernel form: amplitude times the sine (alpha0, W) or
// cosine (delta0) of phase + rate * T. The Moon keeps its own frame
// (solarsystem.js moonRotation): the report's lunar model is dominated by
// periodic terms of several degrees, so its rotation is null here. Earth's
// frame in the scene stays the sidereal-time one the sky view shares; its IAU
// model is listed so the check covers it.
// CHECKED on a runner by tools/universe/builders/solsys_poles_check.py, which
// compares every one of these numbers (a and c, the pole, W and its rate, each
// kept periodic term) with NAIF's generic planetary constants kernel
// pck00011.tpc and fails on any disagreement (passed 5 December 2026, dev run
// 47459028844). A changed value must pass that check again before it ships.
//
// COLOURS are illustrative, not measured: a flat tint so a planet reads as
// itself. The card says "Size and position real; surface not drawn"
// (JOURNEY.md, ruling 5). Mercury's, Mars's, Jupiter's and Pluto's tints are
// the mean of their published maps' level-0 tiles (builds u-20261205-929064d
// and, Pluto, u-20261205-59cbd44; in tile texel units, as the tiled globe
// draws them; Pluto's unimaged south counted as the grey it is shown in,
// bodystream.js UNIMAGED_GREY), so the far globe matches the
// map it gives way to before the map has loaded; once it has, the far globe
// takes the loaded tiles' own mean (layers/bodies.js farTint). Earth and the Moon get real imagery in their own step;
// Saturn a Cassini map (saturn_color, when published) and, until then and where
// the map has no data, an illustrative stand-in (GIANT_LOOK below), flagged on its card.
//
// POSITIONS come from js/planets.js at the app clock (geocentric, J2000).

/**
 * One periodic term, as NAIF's kernels write it: amplitude (degrees) times the
 * sine (alpha0, W) or cosine (delta0) of phase + rate * T (degrees, degrees
 * per Julian century).
 * @typedef {readonly number[]} PeriodicTerm  [amplitudeDeg, phaseDeg, ratePerCenturyDeg]
 */

/**
 * The IAU rotation model of a body (Archinal et al. 2018). T is Julian
 * centuries and d days from J2000.0 TDB.
 * @typedef {Object} RotationModel
 * @property {readonly number[]} alpha0  north pole right ascension: [degrees, degrees per century]
 * @property {readonly number[]} delta0  north pole declination: [degrees, degrees per century]
 * @property {readonly number[]} w       prime meridian: [degrees, degrees per day]
 * @property {{alpha0?: readonly PeriodicTerm[], delta0?: readonly PeriodicTerm[], w?: readonly PeriodicTerm[]}} [periodic]
 *           the periodic terms kept (see the header)
 */

/**
 * @typedef {Object} Body
 * @property {string} id         'sun', 'earth', 'moon', or js/planets.js's body key
 * @property {string} name
 * @property {'star'|'planet'|'dwarf_planet'|'moon'} kind
 * @property {number} radiusKm   mean radius (see the header for sources)
 * @property {number} equatorialRadiusKm  a (see the header)
 * @property {number} polarRadiusKm       c (see the header)
 * @property {RotationModel | null} rotation  IAU rotation model; null: the body keeps its own frame (the Moon)
 * @property {string} horizonsId JPL Horizons body id, for the radius check
 * @property {readonly number[]} tint  illustrative linear RGB, 0..1
 */

/** @template T @param {T} o @returns {T} */
const deepFreeze = (o) => {
  if (o && typeof o === 'object') { for (const v of Object.values(o)) deepFreeze(v); Object.freeze(o); }
  return o;
};

/** @type {readonly Body[]} */
export const BODIES = deepFreeze(/** @type {Body[]} */ ([
  { id: 'sun', name: 'Sun', kind: 'star', radiusKm: 695700, horizonsId: '10', tint: [1, 0.93, 0.8],
    equatorialRadiusKm: 695700, polarRadiusKm: 695700,
    rotation: { alpha0: [286.13, 0], delta0: [63.87, 0], w: [84.176, 14.1844] } },
  { id: 'mercury', name: 'Mercury', kind: 'planet', radiusKm: 2439.4, horizonsId: '199', tint: [0.4, 0.4, 0.4],
    equatorialRadiusKm: 2440.53, polarRadiusKm: 2438.26,
    rotation: { alpha0: [281.0103, -0.0328], delta0: [61.4155, -0.0049], w: [329.5988, 6.1385108] } },
  { id: 'venus', name: 'Venus', kind: 'planet', radiusKm: 6051.8, horizonsId: '299', tint: [0.9, 0.82, 0.62],
    equatorialRadiusKm: 6051.8, polarRadiusKm: 6051.8,
    rotation: { alpha0: [272.76, 0], delta0: [67.16, 0], w: [160.20, -1.4813688] } },
  { id: 'earth', name: 'Earth', kind: 'planet', radiusKm: 6371.0084, horizonsId: '399', tint: [0.25, 0.42, 0.7],
    equatorialRadiusKm: 6378.1366, polarRadiusKm: 6356.7519,
    rotation: { alpha0: [0, -0.641], delta0: [90, -0.557], w: [190.147, 360.9856235] } },
  { id: 'moon', name: 'Moon', kind: 'moon', radiusKm: 1737.4, horizonsId: '301', tint: [0.6, 0.59, 0.57],
    equatorialRadiusKm: 1737.4, polarRadiusKm: 1737.4, rotation: null },
  { id: 'mars', name: 'Mars', kind: 'planet', radiusKm: 3389.5, horizonsId: '499', tint: [0.47, 0.37, 0.36],
    equatorialRadiusKm: 3396.19, polarRadiusKm: 3376.20,
    rotation: {
      alpha0: [317.269202, -0.10927547], delta0: [54.432516, -0.05827105], w: [176.049863, 350.891982443297],
      periodic: { alpha0: [[0.419057, 79.398797, 0.5042615]], delta0: [[1.591274, 166.325722, 0.5042615]], w: [[0.584542, 95.391654, 0.5042615]] }
    } },
  { id: 'jupiter', name: 'Jupiter', kind: 'planet', radiusKm: 69911, horizonsId: '599', tint: [0.63, 0.61, 0.58],
    equatorialRadiusKm: 71492, polarRadiusKm: 66854,
    rotation: { alpha0: [268.056595, -0.006499], delta0: [64.495303, 0.002413], w: [284.95, 870.536] } },
  { id: 'saturn', name: 'Saturn', kind: 'planet', radiusKm: 58232, horizonsId: '699', tint: [0.88, 0.8, 0.6],
    equatorialRadiusKm: 60268, polarRadiusKm: 54364,
    rotation: { alpha0: [40.589, -0.036], delta0: [83.537, -0.004], w: [38.90, 810.7939024] } },
  { id: 'uranus', name: 'Uranus', kind: 'planet', radiusKm: 25362, horizonsId: '799', tint: [0.6, 0.82, 0.86],
    equatorialRadiusKm: 25559, polarRadiusKm: 24973,
    rotation: { alpha0: [257.311, 0], delta0: [-15.175, 0], w: [203.81, -501.1600928] } },
  { id: 'neptune', name: 'Neptune', kind: 'planet', radiusKm: 24622, horizonsId: '899', tint: [0.36, 0.5, 0.85],
    equatorialRadiusKm: 24764, polarRadiusKm: 24341,
    rotation: {
      alpha0: [299.36, 0], delta0: [43.46, 0], w: [249.978, 541.1397757],
      periodic: { alpha0: [[0.70, 357.85, 52.316]], delta0: [[-0.51, 357.85, 52.316]], w: [[-0.48, 357.85, 52.316]] }
    } },
  { id: 'pluto', name: 'Pluto', kind: 'dwarf_planet', radiusKm: 1188.3, horizonsId: '999', tint: [0.44, 0.37, 0.35],
    equatorialRadiusKm: 1188.3, polarRadiusKm: 1188.3,
    rotation: { alpha0: [132.993, 0], delta0: [-6.163, 0], w: [302.695, 56.3625225] } }
]));

/**
 * @typedef {Body & {parent: string, shapeKm: readonly number[], synchronous: true, verified: boolean, rotation: RotationModel}} MoonBody
 *   parent: its planet's id; shapeKm: the three radii a >= b >= c (a toward the parent, c along the pole);
 *   verified: true once solsys_radii_check.py and solsys_poles_check.py have passed with it on a runner
 */

/**
 * THE LARGE ROUND MOONS (BODIES-PLAN item 16), and Phobos and Deimos (small and irregular: drawn as the
 * ellipsoids of their three radii). Their orbits are js/universe/moons.js. Kept apart from BODIES (the
 * planets' tile stream lists BODIES' ids); bodyById finds both.
 * SIZES: the IAU report's three radii (Archinal et al. 2018), VERIFIED against NAIF's pck00011.tpc with the
 * poles and W (solsys_poles_check.py, run 47548670169: all 20 agree), and the mean radius, VERIFIED against the
 * one JPL Horizons states (solsys_radii_check.py, run 47551792829: every moon within 0.5%; Tethys's 531 km,
 * the three radii's mean, failed and is now Horizons' "Mean Radius (km) = 536.3 +- 1.5"). Where Horizons gives
 * three radii (Phobos "13.1 x11.1 x9.3", Deimos, Miranda, Ariel) it is their mean that is compared; Phobos's
 * axes there are a newer solution than pck00011's 13.0 x 11.4 x 9.1, which are drawn (the poles check's).
 * The cards say "to verify" for a moon whose `verified` is false.
 * FRAMES: synchronous (moons.js synchronousFrame): the pole from the IAU model here (alpha0, delta0, with
 * the periodic terms kept that the check's bound needs: Triton's pole swings by 32 degrees, Mimas's by 14),
 * longitude 0 toward the parent. W (the IAU prime meridian) is listed for the check (its rate must be the
 * mean motion: synchronous), not used to draw.
 * TINTS are illustrative, by eye: "size and position real; surface not drawn yet" (the card says so).
 * @type {readonly MoonBody[]}
 */
export const MOON_BODIES = deepFreeze(/** @type {MoonBody[]} */ ([
  ['phobos', 'Phobos', 'mars', '401', [13.0, 11.4, 9.1], 11.08, [0.32, 0.29, 0.27],
    { alpha0: [317.67071657, -0.10844326], delta0: [52.88627266, -0.06134706], w: [35.18774440, 1128.84475928],
      periodic: { alpha0: [[-1.78428399, 190.72646643, 15917.10818695]], delta0: [[-1.07516537, 190.72646643, 15917.10818695]] } }],
  ['deimos', 'Deimos', 'mars', '402', [7.8, 6.0, 5.1], 6.2, [0.4, 0.36, 0.32],
    { alpha0: [316.65705808, -0.10518014], delta0: [53.50992033, -0.05979094], w: [79.39932954, 285.16188899],
      periodic: { alpha0: [[3.09217726, 121.46893664, 660.22803474], [0.22980637, 231.05028581, 660.99123540]],
        delta0: [[1.83936004, 121.46893664, 660.22803474], [0.14325320, 231.05028581, 660.99123540]] } }],
  ['io', 'Io', 'jupiter', '501', [1829.4, 1819.4, 1815.7], 1821.49, [0.82, 0.74, 0.42],
    { alpha0: [268.05, -0.009], delta0: [64.50, 0.003], w: [200.39, 203.4889538],
      periodic: { alpha0: [[0.094, 283.90, 4850.7]], delta0: [[0.040, 283.90, 4850.7]] } }],
  ['europa', 'Europa', 'jupiter', '502', [1562.6, 1560.3, 1559.5], 1560.8, [0.78, 0.72, 0.62],
    { alpha0: [268.08, -0.009], delta0: [64.51, 0.003], w: [36.022, 101.3747235],
      periodic: { alpha0: [[1.086, 355.80, 1191.3]], delta0: [[0.468, 355.80, 1191.3]] } }],
  ['ganymede', 'Ganymede', 'jupiter', '503', [2631.2, 2631.2, 2631.2], 2631.2, [0.5, 0.46, 0.42],
    { alpha0: [268.20, -0.009], delta0: [64.57, 0.003], w: [44.064, 50.3176081],
      periodic: { alpha0: [[0.431, 119.90, 262.1], [0.091, 229.80, 64.3]], delta0: [[0.186, 119.90, 262.1]] } }],
  ['callisto', 'Callisto', 'jupiter', '504', [2410.3, 2410.3, 2410.3], 2410.3, [0.3, 0.27, 0.24],
    { alpha0: [268.72, -0.009], delta0: [64.83, 0.003], w: [259.51, 21.5710715],
      periodic: { alpha0: [[0.590, 229.80, 64.3]], delta0: [[0.254, 229.80, 64.3]] } }],
  ['mimas', 'Mimas', 'saturn', '601', [207.8, 196.7, 190.6], 198.2, [0.66, 0.65, 0.63],
    { alpha0: [40.66, -0.036], delta0: [83.52, -0.004], w: [333.46, 381.9945550],
      periodic: { alpha0: [[13.56, 177.40, -36505.5]], delta0: [[-1.53, 177.40, -36505.5]] } }],
  ['enceladus', 'Enceladus', 'saturn', '602', [256.6, 251.4, 248.3], 252.1, [0.9, 0.9, 0.9],
    { alpha0: [40.66, -0.036], delta0: [83.52, -0.004], w: [6.32, 262.7318996] }],
  ['tethys', 'Tethys', 'saturn', '603', [538.4, 528.3, 526.3], 536.3, [0.8, 0.8, 0.78],
    { alpha0: [40.66, -0.036], delta0: [83.52, -0.004], w: [8.95, 190.6979085],
      periodic: { alpha0: [[9.66, 300.00, -7225.9]], delta0: [[-1.09, 300.00, -7225.9]] } }],
  ['dione', 'Dione', 'saturn', '604', [563.4, 561.3, 559.6], 561.4, [0.72, 0.71, 0.69],
    { alpha0: [40.66, -0.036], delta0: [83.52, -0.004], w: [357.6, 131.5349316] }],
  ['rhea', 'Rhea', 'saturn', '605', [765.0, 763.1, 762.4], 763.5, [0.7, 0.69, 0.67],
    { alpha0: [40.38, -0.036], delta0: [83.55, -0.004], w: [235.16, 79.6900478],
      periodic: { alpha0: [[3.10, 345.20, -1016.3]], delta0: [[-0.35, 345.20, -1016.3]] } }],
  ['titan', 'Titan', 'saturn', '606', [2575.15, 2574.78, 2574.47], 2574.73, [0.75, 0.55, 0.28],
    { alpha0: [39.4827, 0], delta0: [83.4279, 0], w: [186.5855, 22.5769768] }],
  ['iapetus', 'Iapetus', 'saturn', '608', [745.7, 745.7, 712.1], 734.5, [0.45, 0.42, 0.38],
    { alpha0: [318.16, -3.949], delta0: [75.03, -1.143], w: [355.2, 4.5379572] }],
  ['miranda', 'Miranda', 'uranus', '705', [240.4, 234.2, 232.9], 235.8, [0.55, 0.55, 0.55],
    { alpha0: [257.43, 0], delta0: [-15.08, 0], w: [30.70, -254.6906892],
      periodic: { alpha0: [[4.41, 102.23, -2024.22]], delta0: [[4.25, 102.23, -2024.22]] } }],
  ['ariel', 'Ariel', 'uranus', '701', [581.1, 577.9, 577.7], 578.9, [0.58, 0.57, 0.56],
    { alpha0: [257.43, 0], delta0: [-15.10, 0], w: [156.22, -142.8356681],
      periodic: { alpha0: [[0.29, 304.01, -51.94]], delta0: [[0.28, 304.01, -51.94]] } }],
  ['umbriel', 'Umbriel', 'uranus', '702', [584.7, 584.7, 584.7], 584.7, [0.32, 0.32, 0.32],
    { alpha0: [257.43, 0], delta0: [-15.10, 0], w: [108.05, -86.8688923],
      periodic: { alpha0: [[0.21, 308.71, -93.17]], delta0: [[0.20, 308.71, -93.17]] } }],
  ['titania', 'Titania', 'uranus', '703', [788.9, 788.9, 788.9], 788.9, [0.45, 0.44, 0.43],
    { alpha0: [257.43, 0], delta0: [-15.10, 0], w: [77.74, -41.3514316],
      periodic: { alpha0: [[0.29, 340.82, -75.32]], delta0: [[0.28, 340.82, -75.32]] } }],
  ['oberon', 'Oberon', 'uranus', '704', [761.4, 761.4, 761.4], 761.4, [0.4, 0.38, 0.37],
    { alpha0: [257.43, 0], delta0: [-15.10, 0], w: [6.77, -26.7394932],
      periodic: { alpha0: [[0.16, 259.14, -504.81]], delta0: [[0.16, 259.14, -504.81]] } }],
  ['triton', 'Triton', 'neptune', '801', [1352.6, 1352.6, 1352.6], 1352.6, [0.78, 0.72, 0.68],
    { alpha0: [299.36, 0], delta0: [41.17, 0], w: [296.53, -61.2572637],
      periodic: {
        alpha0: [[-32.35, 177.85, 52.316], [-6.28, 355.70, 104.632], [-2.08, 173.55, 156.948], [-0.74, 351.40, 209.264],
          [-0.28, 169.25, 261.580], [-0.11, 347.10, 313.896], [-0.07, 164.95, 366.212]],
        delta0: [[22.55, 177.85, 52.316], [2.10, 355.70, 104.632], [0.55, 173.55, 156.948], [0.16, 351.40, 209.264],
          [0.05, 169.25, 261.580]] } }],
  ['charon', 'Charon', 'pluto', '901', [606.0, 606.0, 606.0], 606.0, [0.42, 0.41, 0.4],
    { alpha0: [132.993, 0], delta0: [-6.163, 0], w: [122.695, 56.3625225] }]
].map(([id, name, parent, horizonsId, shapeKm, radiusKm, tint, rotation]) => ({
  id, name, kind: 'moon', parent, horizonsId, shapeKm, radiusKm, tint, rotation,
  equatorialRadiusKm: /** @type {number[]} */ (shapeKm)[0], polarRadiusKm: /** @type {number[]} */ (shapeKm)[2], synchronous: true, verified: true
}))));

/**
 * The Sun seen from far away is a star like the others (rule H8): its
 * absolute magnitude, IAU 2015 Resolution B2's nominal absolute bolometric
 * magnitude of the Sun. It is bolometric, where the star files give G or Hp
 * magnitudes; the difference is not corrected.
 */
export const SUN_ABS_MAG = 4.74;

/**
 * A gas giant's look (Saturn's for now): ILLUSTRATIVE, every number chosen by
 * eye against Cassini pictures, none measured. Colours are linear RGB.
 * - Light: a Minnaert law (brightness mu0^k mu^(k-1), mu0 and mu the cosines
 *   of the Sun's and the eye's angle from the normal), k > 1 darkens the limb;
 *   the terminator is softened by letting the light wrap `terminatorWrap` past it.
 * - Haze: toward the limb the colour turns to a pale haze, (1 - mu)^hazePower.
 * - The stand-in surface (shaders/bodies.js saturnStandIn), drawn until a real
 *   map is published and where a map has no data: soft zonal bands by
 *   planetographic latitude whose edges wave gently (lightly domain-warped
 *   noise), faint streaks drawn out along the flow, a few small eddies and
 *   white storm spots scattered at random (no rows), a thin bright wavy ribbon
 *   near `ribbonLatDeg` N, a paler blue collar round the north polar hexagon,
 *   smooth blue inside it with faint banding and a small dark eye. Band
 *   latitudes, colours and every storm are NOT measured; the card says so.
 */
export const GIANT_LOOK = deepFreeze({
  minnaertK: 1.2, terminatorWrap: 0.1, hazePower: 3, hazeStrength: 0.5, hazeColour: [0.62, 0.66, 0.72],
  ribbonLatDeg: 42,
  // The flow (all illustrative): the eddies' lattice cell (degrees) and the share of cells holding one,
  // band shear (radians), the polar spiral's winding (radians), the stretch of streaks along longitude,
  // how far band edges wave (degrees), and the mid-latitudes' share of the stirring (the pole's is 1).
  eddyCellDeg: 5, eddyShare: 0.2, bandShear: 0.3, polarTwist: 3, stretch: 8, edgeWarpDeg: 6, stirMid: 0.6,
  cream: [0.86, 0.75, 0.58], butterscotch: [0.84, 0.66, 0.45], pale: [0.93, 0.88, 0.78], greyCream: [0.8, 0.77, 0.7],
  peach: [0.9, 0.7, 0.55], ochre: [0.66, 0.5, 0.3], gold: [0.95, 0.78, 0.46], eye: [0.06, 0.08, 0.12],
  polarBlue: [0.36, 0.56, 0.84], hexBlue: [0.18, 0.37, 0.7], collarBlue: [0.72, 0.8, 0.9]
});

/**
 * Rayleigh scattering of standard dry air at sea level (15 C, 1013.25 hPa), per km, at a wavelength in micrometres:
 * 8 pi^3 (n^2 - 1)^2 / (3 N lambda^4) times King's factor 1.048, n from Peck and Reeder (1972). See ATMOSPHERES.
 * @param {number} um
 */
export function rayleighAirPerKm(um) {
  const s2 = 1 / (um * um), n = 1 + (8060.51 + 2480990 / (132.274 - s2) + 17455.7 / (39.32957 - s2)) * 1e-8;
  const N = 2.546899e25, lambdaM = um * 1e-6;
  return 8 * Math.PI ** 3 * (n * n - 1) ** 2 / (3 * N * lambdaM ** 4) * 1.048 * 1000;
}

/**
 * @typedef {Object} AtmosphereParams
 * @property {boolean} on          drawn (js/universe/atmosphere.js); the others wait for their own item
 * @property {boolean} illustrative  true: the numbers are chosen by eye, not checked against a source (the card says so)
 * @property {string} basis        what the numbers rest on, for the card
 * @property {number} topKm        height of the shell above the globe (a) where the air is taken to end
 * @property {readonly number[]} rayleighPerKm   Rayleigh (molecular) scattering at the ground, per km, at 680, 550, 440 nm (R, G, B)
 * @property {number} rayleighHKm  its scale height
 * @property {readonly number[]} mieScaPerKm     haze / dust scattering at the ground, per km (R, G, B)
 * @property {readonly number[]} mieExtPerKm     haze / dust extinction (scattering + absorption) at the ground, per km
 * @property {number} mieHKm       its scale height
 * @property {number} mieG         its asymmetry (Cornette-Shanks phase function; > 0 forward)
 * @property {readonly number[]} absorbPerKm     an ozone-like absorbing layer's peak absorption, per km (R, G, B)
 * @property {number} absorbCentreKm  ... its peak height (a tent profile)
 * @property {number} absorbHalfWidthKm  ... and half width (zero at centre +- half width)
 */

/**
 * Atmospheres (BODIES-PLAN item 8; drawn by js/universe/atmosphere.js as COMPUTED LIGHTING, single scattering, not
 * data). Wavelengths: R 680 nm, G 550 nm, B 440 nm.
 * EARTH. Rayleigh: computed from physics (rayleighAirPerKm): beta = 8 pi^3 (n^2 - 1)^2 / (3 N lambda^4) times the
 * King correction factor F = 1.048 (depolarisation of air), for standard dry air (15 C, 1013.25 hPa: N = 2.546899e25
 * per m^3) with the refractive index of Peck and Reeder (1972, J. Opt. Soc. Am. 62, 958), the method of Bucholtz
 * (1995, Appl. Opt. 34, 2765) and Bodhaine et al. (1999, J. Atmos. Oceanic Technol. 16, 1854). Scale height 8.5 km,
 * so that the column's optical depth at 550 nm is about Bodhaine et al.'s 0.0973 (checked in the unit tests, with
 * the lambda^-4 law; the constants are as remembered, "to verify" against the papers, not fetched here).
 * The haze (Mie: scattering 3.996e-6, extinction 4.44e-6 per metre, scale height 1.2 km, g = 0.8) and the ozone
 * layer (absorption 0.650e-6, 1.881e-6, 0.085e-6 per metre at its peak, a tent from 10 to 40 km) are the same
 * implementation's: a typical clear day, not any day's measurement: ILLUSTRATIVE ("to verify" against that source;
 * not fetched here). Top of the air: 60 km (Bruneton's; above it Rayleigh is under 1e-3 of the ground's).
 * MARS, VENUS, THE GIANTS (BODIES-PLAN 13): ILLUSTRATIVE, chosen by eye against how their limbs look in pictures,
 * none measured, every one flagged on the card as computed lighting, not data:
 *  - Mars: a thin CO2 air and dust of vertical optical depth about 0.3 (a clear season), scale height 11 km, that
 *    absorbs blue (single-scattering albedo about 0.97, 0.66, 0.31 in R, G, B: more than measured dust, so the rim
 *    reads warm against the dark sky): a thin butterscotch rim;
 *  - Venus: a pale, nearly white haze above the cloud deck (the globe), optical depth about 0.17, scale height 8 km,
 *    and the little CO2 above the cloud tops (Rayleigh about a twentieth of Earth's sea level's): a bright rim;
 *  - Jupiter, Saturn: a thin haze over the cloud tops (optical depth about 0.08 and 0.05, absorbing a third or so):
 *    a soft, slightly darkened limb and a faint rim, Saturn's on top of its own giant light (GIANT_LOOK);
 *  - Uranus, Neptune: clear hydrogen air (more Rayleigh scattering) and a faint haze: the same, slightly bluer.
 * The same machinery and march as Earth's, so no body's air costs more than Earth's. TITAN's haze is listed, not
 * drawn (Titan is not drawn yet).
 * @type {Readonly<Record<string, AtmosphereParams>>}
 */
export const ATMOSPHERES = deepFreeze({
  earth: {
    on: true, illustrative: false,
    basis: 'the scattering by air is worked out from its standard refractive index (physics); the haze and the ozone layer are a typical clear day, illustrative',
    topKm: 60,
    rayleighPerKm: [0.68, 0.55, 0.44].map((um) => rayleighAirPerKm(um)), rayleighHKm: 8.5,
    mieScaPerKm: [3.996e-3, 3.996e-3, 3.996e-3], mieExtPerKm: [4.44e-3, 4.44e-3, 4.44e-3], mieHKm: 1.2, mieG: 0.8,
    absorbPerKm: [0.65e-3, 1.881e-3, 0.085e-3], absorbCentreKm: 25, absorbHalfWidthKm: 15
  },
  mars: {
    on: true, illustrative: true,
    basis: 'a thin carbon dioxide air and reddish dust, chosen by eye',
    topKm: 80,
    rayleighPerKm: [0.06e-3, 0.13e-3, 0.32e-3], rayleighHKm: 11.1,
    mieScaPerKm: [0.0243, 0.0185, 0.0105], mieExtPerKm: [0.025, 0.028, 0.034], mieHKm: 11, mieG: 0.65,
    absorbPerKm: [0, 0, 0], absorbCentreKm: 0, absorbHalfWidthKm: 1
  },
  venus: {
    on: true, illustrative: true,
    basis: 'a pale haze above the cloud deck, chosen by eye',
    topKm: 80,
    rayleighPerKm: [0.04e-3, 0.09e-3, 0.2e-3], rayleighHKm: 15.9,
    mieScaPerKm: [0.0205, 0.02, 0.0185], mieExtPerKm: [0.021, 0.021, 0.021], mieHKm: 8, mieG: 0.7,
    absorbPerKm: [0, 0.0005, 0.0025], absorbCentreKm: 5, absorbHalfWidthKm: 10
  },
  // Listed for a later item (BODIES-PLAN 16, the moons): not drawn (Titan is not drawn yet).
  titan: {
    on: false, illustrative: true, basis: 'a thick orange haze, chosen by eye', topKm: 600,
    rayleighPerKm: [0.002e-3, 0.005e-3, 0.012e-3], rayleighHKm: 40,
    mieScaPerKm: [0.004, 0.003, 0.0015], mieExtPerKm: [0.005, 0.005, 0.005], mieHKm: 60, mieG: 0.6,
    absorbPerKm: [0, 0, 0], absorbCentreKm: 0, absorbHalfWidthKm: 1
  },
  jupiter: {
    on: true, illustrative: true, basis: 'a thin limb haze over the cloud tops, chosen by eye', topKm: 300,
    rayleighPerKm: [0.01e-3, 0.02e-3, 0.05e-3], rayleighHKm: 27,
    mieScaPerKm: [0.0016, 0.0015, 0.0013], mieExtPerKm: [0.0027, 0.0027, 0.0027], mieHKm: 30, mieG: 0.6,
    absorbPerKm: [0, 0, 0], absorbCentreKm: 0, absorbHalfWidthKm: 1
  },
  saturn: {
    on: true, illustrative: true, basis: 'a thin limb haze over the cloud tops, chosen by eye', topKm: 400,
    rayleighPerKm: [0.008e-3, 0.016e-3, 0.04e-3], rayleighHKm: 60,
    mieScaPerKm: [0.0005, 0.0005, 0.00045], mieExtPerKm: [0.0008, 0.0008, 0.0008], mieHKm: 60, mieG: 0.6,
    absorbPerKm: [0, 0, 0], absorbCentreKm: 0, absorbHalfWidthKm: 1
  },
  uranus: {
    on: true, illustrative: true, basis: 'clear hydrogen air and a faint haze over the cloud deck, chosen by eye', topKm: 300,
    rayleighPerKm: [0.06e-3, 0.15e-3, 0.35e-3], rayleighHKm: 28,
    mieScaPerKm: [0.0006, 0.0006, 0.0006], mieExtPerKm: [0.001, 0.001, 0.001], mieHKm: 30, mieG: 0.6,
    absorbPerKm: [0, 0, 0], absorbCentreKm: 0, absorbHalfWidthKm: 1
  },
  neptune: {
    on: true, illustrative: true, basis: 'clear hydrogen air and a faint haze over the cloud deck, chosen by eye', topKm: 250,
    rayleighPerKm: [0.08e-3, 0.2e-3, 0.45e-3], rayleighHKm: 20,
    mieScaPerKm: [0.0008, 0.0008, 0.0008], mieExtPerKm: [0.0013, 0.0013, 0.0013], mieHKm: 22, mieG: 0.6,
    absorbPerKm: [0, 0, 0], absorbCentreKm: 0, absorbHalfWidthKm: 1
  }
});

/**
 * Saturn's north polar hexagon: a six-sided jet stream about 78 degrees N, found
 * in Voyager pictures (Godfrey 1988) and seen again by Cassini.
 * Its sides and latitude are well known; its turn about the pole here
 * (rotationRad, in the body's System III frame) is illustrative.
 */
export const SATURN_HEXAGON = deepFreeze({ sides: 6, latDeg: 78, rotationRad: 0.5 });

/**
 * Earth's clouds (the tiles' `clouds` channel: one real snapshot, its date on the card). The numbers here are
 * the drawing's, ILLUSTRATIVE, and the card states them (layers/bodies.js cloudsCardNote):
 * - heightKm: every cloud is drawn on one shell this high above the ground; their shadows fall from it, so a
 *   shadow lies heightKm / sin(Sun's elevation) away on the side away from the Sun (real cloud tops: about 1 to
 *   15 km; one height for all);
 * - driftDegPerDay, driftMaxDeg: the SIMULATED motion: the whole cloud layer sways east and west about Earth's
 *   axis with the app clock, never more than driftMaxDeg from where the snapshot has it (layers/bodies.js
 *   cloudDriftRad: driftMaxDeg sin(driftDegPerDay / driftMaxDeg x days since the snapshot), so at most
 *   driftDegPerDay, about 7.7 m/s at the equator, the order of real winds; real clouds move with the weather, not
 *   as one sheet). Bounded: a layer turning east for ever (up to v170) stood 114 degrees from its place a year
 *   on (the south-east Pacific's deck over a cloudless southern Africa). "Real data only" stops it: the
 *   snapshot stays where it was taken;
 * - shadow: the share of the direct sunlight a fully cloudy column takes from the ground under its shadow
 *   (the sky's light stays);
 * - twilight: the colour of sunlight on the clouds as the Sun sets for them (reddened through a long path).
 */
export const EARTH_CLOUDS = deepFreeze({ heightKm: 8, driftDegPerDay: 6, driftMaxDeg: 2, shadow: 0.6, twilight: [1.0, 0.56, 0.36] });

/**
 * Venus's cloud deck: what its globe shows by default (layers/bodies.js, shaders/bodies.js venusDeck). No real global
 * cloud map is published (bodytiles.py venusclouds has no source), so the deck is a COMPUTED LOOK: the flat tint of
 * BODIES (a pale yellow-white, illustrative) under the scene's sunlight and Venus's limb haze (ATMOSPHERES.venus),
 * nearly featureless as the eye sees Venus. On it, SIMULATED and flagged on the card: faint streaks along latitude that
 * waver with longitude (`streak`, the brightness swing) and slightly brighter polar collars (`polar`, from |sin lat|
 * `polarFrom` up), fixed to the planet's frame (the real cloud tops circle it in about four days, and their markings
 * show mostly in ultraviolet). "Real data only" leaves them out: the flat tint and the computed light alone.
 */
export const VENUS_DECK = deepFreeze({ streak: 0.035, polar: 0.03, polarFrom: 0.8 });

/**
 * Bodies whose globe can show two things, chosen on the card (layers/bodies.js setSurfaceView): Venus shows its cloud
 * deck (VENUS_DECK) by default; "Surface (radar)" shows its Magellan radar map from its tiles (when meta.json names
 * them; nothing of them is fetched before the switch, and then only once Venus is TILE_START_PX on screen).
 * @type {Readonly<Record<string, {initial: string, options: readonly {id: string, label: string, tiles: boolean}[]}>>}
 */
export const SURFACE_VIEWS = deepFreeze({
  venus: { initial: 'clouds', options: [{ id: 'clouds', label: 'Clouds', tiles: false }, { id: 'surface', label: 'Surface (radar)', tiles: true }] }
});

/**
 * Planetographic latitude (of the surface normal) at a point of a spheroid
 * with polar/equatorial ratio q = c / a, from its planetocentric direction.
 * @param {readonly number[]} dir  the direction from the centre, body frame (any length)
 * @param {number} q
 */
export function planetographicLatDeg(dir, q) {
  const [x, y, z] = dir, nz = z / (q * q);
  return Math.atan2(nz, Math.hypot(x, y)) * 180 / Math.PI;
}

/**
 * A giant's day-side light, as the shader's giantLight (Minnaert, softened terminator).
 * @param {number} mu0  cosine of the Sun's angle from the normal
 * @param {number} mu   cosine of the eye's angle from the normal
 */
export function giantLight(mu0, mu) {
  const w = GIANT_LOOK.terminatorWrap, k = GIANT_LOOK.minnaertK;
  let m = Math.min(1, Math.max(0, (mu0 + w) / (1 + w)));
  m = m * m * (3 - 2 * m) * 0.35 + m * 0.65;
  return m ** k * Math.max(mu, 0.02) ** (k - 1);
}

/**
 * Whether a point lies inside the hexagon (planetographic latitude and longitude, degrees).
 * @param {number} latDeg @param {number} lonDeg
 */
export function insideHexagon(latDeg, lonDeg) {
  const sector = 2 * Math.PI / SATURN_HEXAGON.sides;
  const t = ((lonDeg * Math.PI / 180 - SATURN_HEXAGON.rotationRad) % sector + sector) % sector;
  return (90 - latDeg) * Math.cos(t - sector / 2) < 90 - SATURN_HEXAGON.latDeg;
}

/** A body of BODIES or MOON_BODIES by id (a moon's entry carries its parent, shapeKm, synchronous, verified). @param {string} id
 * @returns {Body | MoonBody | undefined} */
export const bodyById = (id) => BODIES.find((b) => b.id === id) ?? MOON_BODIES.find((b) => b.id === id);
