// Project Planetarium — sexagesimal RA and Dec for display. (Split out of
// js/ui.js unchanged.)

/** @param {number} raDeg @returns {string} */
export function toSexagesimalRA(raDeg) {
  // Round to 0.1 s of time FIRST, then decompose, so 59.96 s carries into the
  // next minute instead of printing the invalid "60.0s".
  let ds = Math.round((((raDeg % 360) + 360) % 360) / 15 * 36000); // deciseconds
  ds = ds % 864000;
  const hh = Math.floor(ds / 36000);
  const mm = Math.floor((ds % 36000) / 600);
  const ss = (ds % 600) / 10;
  return `${String(hh).padStart(2, '0')}h ${String(mm).padStart(2, '0')}m ${ss.toFixed(1).padStart(4, '0')}s`;
}

/** @param {number} decDeg @returns {string} */
export function toSexagesimalDec(decDeg) {
  const sign = decDeg < 0 ? '-' : '+';
  // Same carry-safe rounding, in tenths of an arcsecond.
  let das = Math.round(Math.abs(decDeg) * 36000);
  const dd = Math.floor(das / 36000);
  const mm = Math.floor((das % 36000) / 600);
  const ss = (das % 600) / 10;
  return `${sign}${String(dd).padStart(2, '0')}° ${String(mm).padStart(2, '0')}' ${ss.toFixed(1).padStart(4, '0')}"`;
}
