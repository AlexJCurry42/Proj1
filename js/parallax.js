// Project Planetarium — a distance from a parallax, only where the parallax
// supports one (master specification 5.2 and 5.4). Pure and DOM-free: the
// SIMBAD lookup (js/simbad.js) and a tapped Gaia source (js/tappedsource.js)
// both go through parallaxDistance(), so there is one rule.
//
// The rule (simple inversion, d = 1000 / parallax, distance in parsecs for a
// parallax in milliarcseconds):
//   · the parallax must be a number (null, empty or missing is "no parallax",
//     never zero), positive, and at least PLX_FLOOR_MAS;
//   · it must come with a positive error, and parallax / error (the
//     signal-to-noise) must be at least PLX_MIN_SNR. At S/N 5 the distance is
//     uncertain by about 20 %, the usual limit for plain inversion; below it
//     the inverse of a parallax is a biased and unstable estimate.
// Anything else says why there is no distance. The number shown has the
// significant figures its relative error supports (two at 20 %), in
// light-years (the app's default unit, owner's ruling) with parsecs beside
// them, and the parallax and its error, so the precision is visible.

/** The smallest signal-to-noise for which a parallax is simply inverted. */
export const PLX_MIN_SNR = 5;
/** A parallax under this (milliarcseconds) gives no distance at any S/N: it is
 *  below the precision of any catalogue the app reads (Gaia DR3's best is a
 *  few hundredths of a milliarcsecond). */
export const PLX_FLOOR_MAS = 0.01;
const LY_PER_PC = 3.26156;

/**
 * What a parallax says about distance.
 * @typedef {{kind: 'distance', pc: number, text: string}
 *   | {kind: 'uncertain' | 'unknown', pc?: undefined, text: string}} ParallaxDistance
 *   distance   well measured: `pc` and its text
 *   uncertain  a parallax exists but cannot be inverted (no error, too imprecise, too small)
 *   unknown    no parallax, or one that is zero or negative
 */

/**
 * A measured value as a number, or null when there is none. Null, undefined,
 * an empty or blank string and anything not a finite number are "no value":
 * never 0 (Number(null) and Number('') are 0, which is how a missing parallax
 * once became a measurement).
 * @param {unknown} v
 * @returns {number | null}
 */
export function measurement(v) {
  if (v == null) return null;
  if (typeof v === 'string' && !v.trim()) return null;
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** @param {number} x @param {number} sig */
const sigFig = (x, sig) => new Intl.NumberFormat('en-US', { minimumSignificantDigits: sig, maximumSignificantDigits: sig }).format(x);
/** A typographic minus, so a negative value reads as one. @param {string} s */
const minus = (s) => s.replace(/^-/, '−');

/**
 * The parallax as text: with its error, both to the error's second significant figure.
 * @param {number} plx @param {number | null} err
 */
function plxText(plx, err) {
  if (err == null || !(err > 0)) return `${minus(new Intl.NumberFormat('en-US', { maximumSignificantDigits: 3, useGrouping: false }).format(plx))} mas`;
  const decimals = Math.min(4, Math.max(0, 1 - Math.floor(Math.log10(err))));
  return `${minus(plx.toFixed(decimals))} ± ${err.toFixed(decimals)} mas`;
}

/**
 * The distance a parallax supports (see the rule at the top of this file).
 * @param {unknown} parallaxMas  the parallax, milliarcseconds (as the catalogue gives it)
 * @param {unknown} errorMas     its standard error, milliarcseconds
 * @returns {ParallaxDistance}
 */
export function parallaxDistance(parallaxMas, errorMas) {
  const plx = measurement(parallaxMas);
  const rawErr = measurement(errorMas);
  const err = rawErr != null && rawErr > 0 ? rawErr : null;
  if (plx == null) return { kind: 'unknown', text: 'Unknown: this record has no parallax' };
  if (!(plx > 0)) {
    return { kind: 'unknown', text: `Unknown: the measured parallax (${plxText(plx, err)}) is not positive, so it gives no distance` };
  }
  if (err == null) {
    return { kind: 'uncertain', text: `Uncertain: the parallax (${plxText(plx, null)}) has no stated error, so no distance is derived from it` };
  }
  const snr = plx / err;
  if (snr < PLX_MIN_SNR) {
    return { kind: 'uncertain', text: `Uncertain: the parallax (${plxText(plx, err)}) is too imprecise for a distance (signal-to-noise ${snr.toFixed(1)}; at least ${PLX_MIN_SNR} is needed)` };
  }
  if (plx < PLX_FLOOR_MAS) {
    return { kind: 'uncertain', text: `Uncertain: the parallax (${plxText(plx, err)}) is too small to give a distance (under ${PLX_FLOOR_MAS} mas)` };
  }
  const pc = 1000 / plx;
  // Significant figures from the relative error: 2 at 20 %, 3 at 5 %, 4 at best.
  const sig = Math.min(4, Math.max(2, 1 - Math.floor(Math.log10(err / plx))));
  return {
    kind: 'distance',
    pc,
    text: `≈ ${sigFig(pc * LY_PER_PC, sig)} light-years (${sigFig(pc, sig)} pc), from a parallax of ${plxText(plx, err)}`
  };
}
