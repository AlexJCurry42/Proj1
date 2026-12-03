// Map of the universe: lengths and times in SI, and the frame conventions
// every other module in js/universe/ assumes.
//
// WORLD FRAME (the only one): geocentric ICRS, right-handed, in METRES, held
// in float64 on the CPU. +X is RA 0h Dec 0, +Y is RA 6h Dec 0, +Z is the
// north celestial pole. Earth's centre is the origin, so float64 is finest
// (better than a nanometre) exactly where sub-kilometre precision is needed.
//
// The numbers below are definitions (IAU 2012 astronomical unit, IAU 2015
// parsec, the Julian light-year), not measurements, so they are constants in
// code. universe/meta.json repeats them for the pipeline's side; readMeta()
// in data.js refuses a build whose constants disagree, which keeps the two
// copies one source of truth.

export const M_PER_KM = 1000;
/** Speed of light, m/s (exact, SI). */
export const C_M_PER_S = 299792458;
/** Astronomical unit, m (exact, IAU 2012 Resolution B2). */
export const AU_M = 149597870700;
/** Julian year, s (exact: 365.25 days of 86,400 s). */
export const JULIAN_YEAR_S = 31557600;
/** Light-year, m (exact: Julian year x c). */
export const LY_M = C_M_PER_S * JULIAN_YEAR_S;
/** Parsec, m (IAU 2015 Resolution B2: 648,000/pi astronomical units). */
export const PC_M = AU_M * 648000 / Math.PI;
export const KPC_M = PC_M * 1e3;
export const MPC_M = PC_M * 1e6;

/** Metres per unit, for every unit a data file's header may state (DATA-DESIGN A1). */
/** @type {Readonly<Record<string, number>>} */
export const UNIT_M = Object.freeze({ km: M_PER_KM, AU: AU_M, pc: PC_M, kpc: KPC_M, Mpc: MPC_M });

/**
 * Metres per unit of a data file. Throws on a unit the contract does not
 * define: a silently assumed unit would misplace a whole layer.
 * @param {string} unit @returns {number}
 */
export function unitMetres(unit) {
  const m = UNIT_M[unit];
  if (!m) throw new Error(`unknown length unit "${unit}"`);
  return m;
}

/** Earth's mean radius, m (IUGG; the data contract's earth_radius_km). */
export const EARTH_RADIUS_M = 6371000;

// The standard model's two boundaries, as comoving distances for the adopted
// cosmology (Planck 2018; DATA-DESIGN 2.13). They are needed before
// meta.json arrives (the edge is drawn at entry, with no network), so they
// live here; meta.cosmology carries the same values and data.js checks them.
/** Particle horizon: the edge of the observable universe, m. */
export const EDGE_RADIUS_M = 14151.2 * MPC_M;
/** Last scattering: where the afterglow of the Big Bang (CMB) is now, m. */
export const AFTERGLOW_RADIUS_M = 13870.7 * MPC_M;
