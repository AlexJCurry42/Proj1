// Prototype (throwaway evidence, not product code): units, cosmology, maths.
// World frame: geocentric, ICRS equatorial, metres, in DOUBLE precision on the
// CPU. +z = north celestial pole, +x = RA 0h. Earth is the origin.

export const U = {
  m: 1, km: 1e3, AU: 1.495978707e11, ly: 9.4607304725808e15,
  pc: 3.0856775814913673e16, kpc: 3.0856775814913673e19, Mpc: 3.0856775814913673e22
};
export const D2R = Math.PI / 180;

// ---- cosmology: flat Planck 2018 with radiation (prototype's own table;
// the product takes this table from the data side) ----
const H0 = 67.36, OM = 0.3153, OR = 9.2e-5, OL = 1 - OM - OR, C = 299792.458;
const DH_MPC = C / H0;                       // Hubble distance, Mpc
const HUBBLE_TIME_GYR = 977.792 / H0;        // 1/H0 in Gyr
const E = (z) => Math.sqrt(OM * (1 + z) ** 3 + OR * (1 + z) ** 4 + OL);
// Integrate in x = ln(1+z) so the table spans z = 0 .. 1e8 evenly.
const NT = 4000, XMAX = Math.log(1 + 1e8);
const tabZ = new Float64Array(NT + 1), tabD = new Float64Array(NT + 1), tabT = new Float64Array(NT + 1);
{
  let d = 0, t = 0, px = 0;
  const f = (x) => { const z = Math.exp(x) - 1; return [(1 + z) / E(z), 1 / E(z)]; }; // dD/dx, dT/dx
  let [pd, pt] = f(0);
  for (let i = 0; i <= NT; i++) {
    const x = (i / NT) * XMAX;
    if (i > 0) {
      // Simpson on the sub-interval
      const xm = (px + x) / 2, [md, mt] = f(xm), [cd, ct] = f(x), h = x - px;
      d += h / 6 * (pd + 4 * md + cd); t += h / 6 * (pt + 4 * mt + ct);
      pd = cd; pt = ct;
    }
    tabZ[i] = Math.exp(x) - 1; tabD[i] = d * DH_MPC; tabT[i] = t * HUBBLE_TIME_GYR;
    px = x;
  }
}
const interp = (xs, ys, v) => {
  if (v <= xs[0]) return ys[0];
  let lo = 0, hi = xs.length - 1;
  if (v >= xs[hi]) return ys[hi];
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= v) lo = m; else hi = m; }
  const k = (v - xs[lo]) / (xs[hi] - xs[lo]);
  return ys[lo] + k * (ys[hi] - ys[lo]);
};
export const cosmo = {
  dcMpc: (z) => interp(tabZ, tabD, z),             // comoving distance
  zOfDc: (dMpc) => interp(tabD, tabZ, dMpc),
  lookbackGyr: (z) => interp(tabZ, tabT, z),
  horizonMpc: tabD[NT],                            // particle horizon (z -> 1e8)
  lastScatterMpc: 0,
  ageGyr: 0
};
cosmo.lastScatterMpc = cosmo.dcMpc(1090);
{ // age = lookback to z = infinity (z=1e8 is close enough)
  cosmo.ageGyr = tabT[NT];
}

// ---- small vector helpers (double) ----
export const v3 = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
  lerp: (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]
};
export function radec(raDeg, decDeg, dist = 1) {
  const a = raDeg * D2R, b = decDeg * D2R;
  return [dist * Math.cos(b) * Math.cos(a), dist * Math.cos(b) * Math.sin(a), dist * Math.sin(b)];
}
// Galactic (l, b) -> ICRS rotation: rows of the IAU ICRS->Galactic matrix, transposed.
const G = [[-0.0548755604, -0.8734370902, -0.4838350155],
  [0.4941094279, -0.4448296300, 0.7469822445],
  [-0.8676661490, -0.1980763734, 0.4559837762]];
export function galToEq(v) {
  return [G[0][0] * v[0] + G[1][0] * v[1] + G[2][0] * v[2],
    G[0][1] * v[0] + G[1][1] * v[1] + G[2][1] * v[2],
    G[0][2] * v[0] + G[1][2] * v[1] + G[2][2] * v[2]];
}

// Deterministic PRNG so every run of the prototype draws the same scene.
export function rng(seed = 1) {
  let s = seed >>> 0 || 1;
  const r = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  r.gauss = () => { const u = r() || 1e-12, v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  return r;
}

// ---- distance wording: the unit ladder the HUD uses ----
// Returns { value, unit, text } for a length in metres. Units chosen by size
// so the number is always 1..999 (or a clean "million/billion").
const fmt = (x) => {
  if (x >= 100) return Math.round(x).toLocaleString('en-US');
  if (x >= 10) return x.toFixed(0);
  if (x >= 1) return (Math.round(x * 10) / 10).toString();
  return x.toPrecision(2);
};
export function distText(m) {
  if (m < 1e9) return `${fmt(m / 1e3)} km`;                      // up to 1,000,000 km
  if (m < 0.1 * U.AU) return `${fmt(m / 1e9)} million km`;
  if (m < 3000 * U.AU) return `${fmt(m / U.AU)} AU`;            // astronomical units
  if (m < 1e6 * U.ly) return `${fmt(m / U.ly)} light-years`;
  if (m < 1e9 * U.ly) return `${fmt(m / U.ly / 1e6)} million light-years`;
  return `${fmt(m / U.ly / 1e9)} billion light-years`;
}
// Light-travel phrasing for nearby things (where light time ~ distance).
export function lightTimeText(m) {
  const s = m / 299792458;
  if (s < 120) return `${fmt(s)} light-seconds`;
  if (s < 7200) return `${fmt(s / 60)} light-minutes`;
  if (s < 2 * 86400) return `${fmt(s / 3600)} light-hours`;
  if (s < 365.25 * 86400) return `${fmt(s / 86400)} light-days`;
  return null;
}
