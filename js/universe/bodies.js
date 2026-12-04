// Map of the universe: the Sun, the planets, Pluto and the Moon as bodies.
// Pure data and DOM-free.
//
// SIZES are each body's mean (volumetric) radius, from the IAU Working Group
// on Cartographic Coordinates and Rotational Elements (Archinal et al. 2018,
// Celest. Mech. Dyn. Astr. 130:22), the Sun's from IAU 2015 Resolution B3 (the
// nominal solar radius). They are checked against JPL Horizons' physical data
// on a runner by tools/universe/builders/solsys_radii_check.py, which reads
// this file; a value that disagrees fails the check, so nothing here is
// unverified. Bodies are drawn as spheres of that radius: true size, but not
// their flattening (Saturn's poles are 10% closer than its equator).
//
// COLOURS are illustrative, not measured: a flat tint so a planet reads as
// itself. The card says "Size and position real; surface not drawn"
// (JOURNEY.md, ruling 5). Earth and the Moon get real imagery in their own step.
//
// POSITIONS come from js/planets.js at the app clock (geocentric, J2000).

/**
 * @typedef {Object} Body
 * @property {string} id         'sun', 'earth', 'moon', or js/planets.js's body key
 * @property {string} name
 * @property {'star'|'planet'|'dwarf_planet'|'moon'} kind
 * @property {number} radiusKm   mean radius (see the header for sources)
 * @property {string} horizonsId JPL Horizons body id, for the radius check
 * @property {readonly number[]} tint  illustrative linear RGB, 0..1
 */

/** @type {readonly Body[]} */
export const BODIES = Object.freeze(/** @type {Body[]} */ ([
  { id: 'sun', name: 'Sun', kind: 'star', radiusKm: 695700, horizonsId: '10', tint: [1, 0.93, 0.8] },
  { id: 'mercury', name: 'Mercury', kind: 'planet', radiusKm: 2439.4, horizonsId: '199', tint: [0.55, 0.53, 0.5] },
  { id: 'venus', name: 'Venus', kind: 'planet', radiusKm: 6051.8, horizonsId: '299', tint: [0.9, 0.82, 0.62] },
  { id: 'earth', name: 'Earth', kind: 'planet', radiusKm: 6371.0084, horizonsId: '399', tint: [0.25, 0.42, 0.7] },
  { id: 'moon', name: 'Moon', kind: 'moon', radiusKm: 1737.4, horizonsId: '301', tint: [0.6, 0.59, 0.57] },
  { id: 'mars', name: 'Mars', kind: 'planet', radiusKm: 3389.5, horizonsId: '499', tint: [0.75, 0.4, 0.25] },
  { id: 'jupiter', name: 'Jupiter', kind: 'planet', radiusKm: 69911, horizonsId: '599', tint: [0.82, 0.72, 0.58] },
  { id: 'saturn', name: 'Saturn', kind: 'planet', radiusKm: 58232, horizonsId: '699', tint: [0.88, 0.8, 0.6] },
  { id: 'uranus', name: 'Uranus', kind: 'planet', radiusKm: 25362, horizonsId: '799', tint: [0.6, 0.82, 0.86] },
  { id: 'neptune', name: 'Neptune', kind: 'planet', radiusKm: 24622, horizonsId: '899', tint: [0.36, 0.5, 0.85] },
  { id: 'pluto', name: 'Pluto', kind: 'dwarf_planet', radiusKm: 1188.3, horizonsId: '999', tint: [0.7, 0.62, 0.52] }
]).map((b) => Object.freeze({ ...b, tint: Object.freeze(b.tint) })));

/**
 * The Sun seen from far away is a star like the others (rule H8): its
 * absolute magnitude, IAU 2015 Resolution B2's nominal absolute bolometric
 * magnitude of the Sun. It is bolometric, where the star files give G or Hp
 * magnitudes; the difference is not corrected.
 */
export const SUN_ABS_MAG = 4.74;

/** @param {string} id */
export const bodyById = (id) => BODIES.find((b) => b.id === id);
