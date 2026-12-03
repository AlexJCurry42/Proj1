// Prototype data generator (Node). Reads the REAL data/desi_web.bin, measures
// its sky footprint and radial density, and writes:
//   data/fill.bin       synthetic cosmic web in the directions DESI did NOT
//                       measure, radial density matched to DESI (stand-in for
//                       the data architect's simulated fill)
//   data/localweb.bin   synthetic all-sky web within 300 Mpc (stand-in for a
//                       real all-sky survey such as 2MRS)
//   data/desi-stats.json  footprint fraction, n(r) histogram, lattice origin/step
// Both binaries: Int16Array(4N) x,y,z,type on DESI's own lattice, Morton order.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, '..', 'data');
const REPO = process.env.REPO || '/home/user/Proj1/.claude/worktrees/agent-a4a3140e843691d40';
const { parseDesiWebPacked } = await import(path.join(REPO, 'js/desidata.js'));
mkdirSync(OUT, { recursive: true });

const t0 = Date.now();
const buf = readFileSync(path.join(REPO, 'data/desi_web.bin'));
const d = parseDesiWebPacked(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const { count: N, origin, step, v } = d;
console.log(`DESI: ${N} points, step ${step.toFixed(4)} Mpc, origin ${origin[0].toFixed(1)}, decoded in ${Date.now() - t0} ms`);

// ---- footprint (equal-area cells: 1 deg in RA x 1/90 in sin(dec)) and n(r) ----
const NRA = 360, NDEC = 180;
const cell = new Uint32Array(NRA * NDEC);
const DR = 50, NR = 160;
const hist = new Float64Array(NR);
const cellOf = (x, y, z, r) => {
  let ra = Math.atan2(y, x); if (ra < 0) ra += 2 * Math.PI;
  const sd = z / r;
  const i = Math.min(NRA - 1, Math.floor(ra / (2 * Math.PI) * NRA));
  const j = Math.min(NDEC - 1, Math.floor((sd + 1) / 2 * NDEC));
  return j * NRA + i;
};
let rmax = 0;
for (let k = 0; k < N; k++) {
  const x = origin[0] + v[4 * k] * step, y = origin[1] + v[4 * k + 1] * step, z = origin[2] + v[4 * k + 2] * step;
  const r = Math.hypot(x, y, z);
  if (r < 1) continue;
  cell[cellOf(x, y, z, r)]++;
  hist[Math.min(NR - 1, Math.floor(r / DR))]++;
  if (r > rmax) rmax = r;
}
const nonzero = [...cell].filter((c) => c > 0).sort((a, b) => a - b);
const median = nonzero[nonzero.length >> 1];
const measured = new Uint8Array(NRA * NDEC);
let nMeasured = 0;
for (let i = 0; i < cell.length; i++) if (cell[i] >= 0.2 * median) { measured[i] = 1; nMeasured++; }
const fsky = nMeasured / cell.length;
console.log(`footprint: ${(fsky * 100).toFixed(1)}% of the sky measured (cells >= 20% of median ${median}), rmax ${rmax.toFixed(0)} Mpc`);

// ---- procedural web: Voronoi-skeleton projection on a hashed jittered grid ----
const LC = 32; // Mpc between nuclei (typical void size)
const hash = (i, j, k, s) => {
  let h = (i * 374761393 + j * 668265263 + k * 2147483647 + s * 1274126177) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};
const nucleus = (i, j, k) => [(i + hash(i, j, k, 1)) * LC, (j + hash(i, j, k, 2)) * LC, (k + hash(i, j, k, 3)) * LC];
function nearest4(p) {
  const ci = Math.floor(p[0] / LC), cj = Math.floor(p[1] / LC), ck = Math.floor(p[2] / LC);
  const best = [];
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
    const n = nucleus(ci + a, cj + b, ck + c);
    const dd = (n[0] - p[0]) ** 2 + (n[1] - p[1]) ** 2 + (n[2] - p[2]) ** 2;
    best.push([dd, n]);
  }
  best.sort((x, y) => x[0] - y[0]);
  return best.slice(0, 4).map((e) => e[1]);
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
// Solve rows·x = rhs (3x3) by Cramer.
function solve3(r0, r1, r2, h) {
  const det = dot(r0, cross(r1, r2));
  if (Math.abs(det) < 1e-9) return null;
  const c12 = cross(r1, r2), c20 = cross(r2, r0), c01 = cross(r0, r1);
  return [(h[0] * c12[0] + h[1] * c20[0] + h[2] * c01[0]) / det,
    (h[0] * c12[1] + h[1] * c20[1] + h[2] * c01[1]) / det,
    (h[0] * c12[2] + h[1] * c20[2] + h[2] * c01[2]) / det];
}
let seed = 7;
const rnd = () => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-12)) * Math.cos(2 * Math.PI * rnd());
function webify(p) {
  const [n1, n2, n3, n4] = nearest4(p);
  const u = rnd();
  const bis = (a, b) => [sub(b, a), (dot(b, b) - dot(a, a)) / 2]; // plane: n·x = h
  const [a1, h1] = bis(n1, n2), [a2, h2] = bis(n1, n3), [a3, h3] = bis(n1, n4);
  let q = null, s = 0.9;
  if (u < 0.22) { q = solve3(a1, a2, a3, [h1, h2, h3]); s = 1.6; }                 // node (cluster)
  else if (u < 0.70) {                                                            // filament
    const dir = cross(a1, a2); const l = Math.hypot(...dir);
    if (l > 1e-9) {
      const base = solve3(a1, a2, [dir[0] / l, dir[1] / l, dir[2] / l], [h1, h2, dot(p, dir) / l]);
      q = base; s = 0.9;
    }
  } else if (u < 0.88) {                                                          // wall
    const l2 = dot(a1, a1); const t = (h1 - dot(a1, p)) / l2;
    q = [p[0] + a1[0] * t, p[1] + a1[1] * t, p[2] + a1[2] * t]; s = 0.7;
  } else return p;                                                                // field
  if (!q || Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) > 0.8 * LC) return p;
  return [q[0] + gauss() * s, q[1] + gauss() * s, q[2] + gauss() * s];
}

// ---- write helpers ----
const levels = 16383;
const toLattice = (x) => Math.round((x - origin[0]) / step);
function writeLayer(file, pts, type) {
  const n = pts.length / 3;
  const keyed = new Array(n);
  const spread = (x) => { let k = 0; for (let i = 0; i < 10; i++) k |= ((x >> i) & 1) << (3 * i); return k; };
  for (let i = 0; i < n; i++) {
    const qx = Math.max(0, Math.min(levels, toLattice(pts[3 * i])));
    const qy = Math.max(0, Math.min(levels, toLattice(pts[3 * i + 1])));
    const qz = Math.max(0, Math.min(levels, toLattice(pts[3 * i + 2])));
    keyed[i] = [(spread(qx >> 4) | (spread(qy >> 4) << 1) | (spread(qz >> 4) << 2)) >>> 0, qx, qy, qz];
  }
  keyed.sort((a, b) => a[0] - b[0]);
  const out = new Int16Array(4 * n);
  for (let i = 0; i < n; i++) { out[4 * i] = keyed[i][1]; out[4 * i + 1] = keyed[i][2]; out[4 * i + 2] = keyed[i][3]; out[4 * i + 3] = type; }
  writeFileSync(path.join(OUT, file), Buffer.from(out.buffer));
  console.log(`${file}: ${n} points, ${(out.byteLength / 1e6).toFixed(1)} MB`);
}

// ---- the fill: DESI's n(r), directions outside the footprint ----
const cdf = new Float64Array(NR);
{ let s = 0; for (let i = 0; i < NR; i++) { s += hist[i]; cdf[i] = s; } for (let i = 0; i < NR; i++) cdf[i] /= s; }
const sampleR = () => { const u = rnd(); let i = 0; while (cdf[i] < u) i++; return (i + rnd()) * DR; };
const NFILL = Math.round(N * (1 - fsky) / fsky);
const fill = new Float64Array(NFILL * 3);
let made = 0, tries = 0;
while (made < NFILL) {
  tries++;
  const r = sampleR();
  const zz = 2 * rnd() - 1, ph = 2 * Math.PI * rnd(), s = Math.sqrt(1 - zz * zz);
  const p = [r * s * Math.cos(ph), r * s * Math.sin(ph), r * zz];
  if (r < 300 || measured[cellOf(p[0], p[1], p[2], r)]) continue; // within 300 Mpc the local layer covers all-sky
  const q = webify(p);
  const rq = Math.hypot(q[0], q[1], q[2]);
  if (measured[cellOf(q[0], q[1], q[2], rq)]) continue;
  fill[3 * made] = q[0]; fill[3 * made + 1] = q[1]; fill[3 * made + 2] = q[2];
  made++;
}
console.log(`fill generated in ${Date.now() - t0} ms (${tries} tries)`);
writeLayer('fill.bin', fill, 2);

// ---- local all-sky web within 300 Mpc ----
const NLOC = 400000;
const loc = new Float64Array(NLOC * 3);
for (let i = 0; i < NLOC; i++) {
  const r = 300 * Math.cbrt(rnd());
  const zz = 2 * rnd() - 1, ph = 2 * Math.PI * rnd(), s = Math.sqrt(1 - zz * zz);
  const q = webify([r * s * Math.cos(ph), r * s * Math.sin(ph), r * zz]);
  loc[3 * i] = q[0]; loc[3 * i + 1] = q[1]; loc[3 * i + 2] = q[2];
}
writeLayer('localweb.bin', loc, 0);

writeFileSync(path.join(OUT, 'desi-stats.json'), JSON.stringify({
  count: N, fsky, rmax, step, origin: [...origin], dr: DR, hist: [...hist],
  fill: NFILL, local: NLOC, measuredCells: nMeasured
}));
console.log(`done in ${Date.now() - t0} ms`);
