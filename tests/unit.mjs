// Project Planetarium — unit tests. Dependency-free: plain Node (≥18), no
// test framework, no DOM. Run with `node tests/unit.mjs` (or `npm test`).
//
// Scope: the pure math the sky stands on — js/astro.js (sidereal time,
// coordinate transforms, rise/set), js/planets.js (the self-contained
// ephemeris, anchored to equinox/solstice ground truth), js/clock.js (the
// time scrubber's backbone), and the vendored SGP4 propagator. Modules that
// touch the DOM or the Aladin engine (ui.js, app.js, the overlay layers)
// are exercised in a real browser via the Playwright harness instead.

import { strict as assert } from 'node:assert';

import {
  D2R, R2D, normRa, wrap180, clamp01, smoothstep,
  raDecToVec, vecToRaDec, vecMix, angularSepDeg, subdivide, centroidOf,
  gmstDeg, zenithRaDec, altAzToRaDec, raDecToAltAz, riseSet
} from '../js/astro.js';
import {
  computePlanetPositions, computeSunPosition, computeMoonPosition, PLANET_LABELS
} from '../js/planets.js';
import { appNow, setAppTime, isTimeShifted, timeOffsetMs, onTimeChange } from '../js/clock.js';
import { twoline2satrec } from '../js/vendor/satellite/io.js';
import { propagate, gstime } from '../js/vendor/satellite/propagation.js';

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`FAIL  ${name}\n      ${err.message}`);
  }
}

const near = (a, b, tol, what = '') =>
  assert.ok(Math.abs(a - b) <= tol, `${what} expected ${a} ≈ ${b} (±${tol}), off by ${Math.abs(a - b)}`);

// Angular difference that respects the 360° wrap (RA comparisons).
const nearAngle = (a, b, tol, what = '') =>
  assert.ok(Math.abs(wrap180(a - b)) <= tol, `${what} expected ${a}° ≈ ${b}° (±${tol}°), off by ${Math.abs(wrap180(a - b))}°`);

// ------------------------------------------------------------ astro.js ---

await test('gmstDeg matches the textbook value at the J2000 epoch', () => {
  // Meeus ex. 12.a lineage: at JD 2451545.0 (2000-01-01 12:00 UT),
  // GMST = 280.46062° (the linear term's anchor point).
  near(gmstDeg(new Date('2000-01-01T12:00:00Z')), 280.46062, 0.01, 'GMST(J2000)');
});

await test('gmstDeg advances at the sidereal rate', () => {
  const t0 = new Date('2026-07-11T00:00:00Z');
  const t1 = new Date('2026-07-12T00:00:00Z');
  const advance = ((gmstDeg(t1) - gmstDeg(t0)) % 360 + 360) % 360;
  near(advance, 360.98564736629 % 360, 1e-6, 'sidereal advance per day');
});

await test('raDecToVec / vecToRaDec round-trip, including the RA seam and poles', () => {
  for (const [ra, dec] of [[0, 0], [359.9, 45], [0.1, -45], [180, 89.9], [270, -89.9], [123.456, 7.89]]) {
    const back = vecToRaDec(raDecToVec(ra, dec));
    nearAngle(back.ra, ra, 1e-9, `RA(${ra},${dec})`);
    near(back.dec, dec, 1e-9, `Dec(${ra},${dec})`);
  }
});

await test('altAzToRaDec and raDecToAltAz are inverses', () => {
  const date = new Date('2026-07-11T04:00:00Z');
  const lat = 37.77, lon = -122.42;
  for (const [alt, az] of [[90, 0], [45, 30], [10, 200], [0.5, 315], [-20, 90]]) {
    const eq = altAzToRaDec(alt, az, lat, lon, date);
    const back = raDecToAltAz(eq.ra, eq.dec, lat, lon, date);
    near(back.alt, alt, 1e-6, `alt(${alt},${az})`);
    if (Math.abs(alt) < 89) nearAngle(back.az, az, 1e-6, `az(${alt},${az})`);
  }
});

await test('the zenith is at altitude 90°', () => {
  const date = new Date('2026-01-15T20:00:00Z');
  const { ra, dec } = zenithRaDec(51.48, 0, date); // Greenwich
  near(raDecToAltAz(ra, dec, 51.48, 0, date).alt, 90, 1e-6, 'zenith altitude');
  near(dec, 51.48, 1e-9, 'zenith declination = latitude');
});

await test('riseSet: Polaris is circumpolar from mid-northern latitudes', () => {
  const rs = riseSet(37.95, 89.26, 48.85, 2.35, new Date('2026-07-11T00:00:00Z')); // from Paris
  assert.equal(rs.circumpolar, true);
  assert.equal(rs.neverRises, false);
  assert.equal(rs.rise, null);
  assert.ok(rs.altNow > 40, `Polaris altitude ≈ latitude, got ${rs.altNow}`);
});

await test('riseSet: the deep-southern sky never rises from mid-northern latitudes', () => {
  // Alpha Centauri (dec −60.8°) from London (lat 51.5°).
  const rs = riseSet(219.9, -60.83, 51.5, 0, new Date('2026-07-11T00:00:00Z'));
  assert.equal(rs.neverRises, true);
  assert.equal(rs.circumpolar, false);
  assert.ok(rs.altNow < 0, 'never-rising object is below the horizon');
});

await test('riseSet: a regular star rises and sets within one sidereal day, at the horizon', () => {
  const date = new Date('2026-07-11T06:00:00Z');
  const lat = 40.7, lon = -74.0; // New York
  const rs = riseSet(88.79, 7.41, lat, lon, date); // Betelgeuse
  assert.ok(rs.rise instanceof Date && rs.set instanceof Date && rs.transit instanceof Date);
  const day = 86400000;
  for (const [label, d] of [['rise', rs.rise], ['set', rs.set], ['transit', rs.transit]]) {
    const dt = d.getTime() - date.getTime();
    assert.ok(dt >= 0 && dt <= day, `${label} is within the next 24 h (got ${dt / 3600000} h)`);
  }
  // At the computed rise/set instants the altitude equals the refraction horizon.
  near(raDecToAltAz(88.79, 7.41, lat, lon, rs.rise).alt, -0.567, 0.01, 'altitude at rise');
  near(raDecToAltAz(88.79, 7.41, lat, lon, rs.set).alt, -0.567, 0.01, 'altitude at set');
  // At transit the altitude peaks at 90 − |lat − dec|.
  near(raDecToAltAz(88.79, 7.41, lat, lon, rs.transit).alt, rs.transitAlt, 0.01, 'altitude at transit');
  near(rs.transitAlt, 90 - Math.abs(lat - 7.41), 1e-9, 'transit altitude formula');
});

await test('riseSet: altNow agrees with raDecToAltAz', () => {
  const date = new Date('2026-03-01T22:00:00Z');
  const rs = riseSet(201.3, -11.16, 35, 139.7, date); // Spica from Tokyo
  near(rs.altNow, raDecToAltAz(201.3, -11.16, 35, 139.7, date).alt, 1e-9, 'altNow');
});

await test('small helpers: normRa, wrap180, clamp01, smoothstep, angularSepDeg', () => {
  near(normRa(-30), 330, 1e-9);
  near(normRa(725), 5, 1e-9);
  near(wrap180(350), -10, 1e-9);
  near(wrap180(-190), 170, 1e-9);
  assert.equal(clamp01(2), 1);
  assert.equal(clamp01(-1), 0);
  assert.equal(smoothstep(0), 0);
  assert.equal(smoothstep(1), 1);
  near(smoothstep(0.5), 0.5, 1e-9);
  near(angularSepDeg(raDecToVec(0, 0), raDecToVec(90, 0)), 90, 1e-9);
});

await test('subdivide keeps segments under the cap; centroidOf survives the RA seam', () => {
  // A realistic constellation-figure stroke (~30°). vecMix is a normalized
  // lerp, not a true slerp (by design — it's a drawing subdivision), so
  // segments may exceed the cap by a few percent; never by a multiple.
  const line = subdivide([[10, 5], [35, 20]], 3);
  assert.ok(line.length >= 9, `subdivision added waypoints (got ${line.length} points)`);
  for (let i = 1; i < line.length; i++) {
    const sep = angularSepDeg(raDecToVec(...line[i - 1]), raDecToVec(...line[i]));
    assert.ok(sep <= 3 * 1.15, `segment ${i} spans ${sep}°`);
  }
  const c = centroidOf([[[359, 10], [1, 10]]]); // straddles RA 0
  nearAngle(c[0], 0, 0.01, 'seam centroid RA');
  near(c[1], 10, 0.1, 'seam centroid Dec');
});

// ---------------------------------------------------------- planets.js ---

await test('Sun: RA ≈ 0° at the March 2000 equinox, dec ≈ +23.44° at the June solstice', () => {
  // Equinox 2000: March 20, 07:35 UTC. Solstice 2000: June 21, 01:48 UTC.
  const eq = computeSunPosition(new Date('2000-03-20T07:35:00Z'));
  nearAngle(eq.ra, 0, 0.05, 'Sun RA at equinox');
  near(eq.dec, 0, 0.05, 'Sun dec at equinox');
  const sol = computeSunPosition(new Date('2000-06-21T01:48:00Z'));
  near(sol.dec, 23.439, 0.02, 'Sun dec at solstice');
  assert.ok(eq.distanceAu > 0.98 && eq.distanceAu < 1.02, 'Earth–Sun distance ≈ 1 AU');
});

await test('planets: all nine bodies, finite coordinates, sane geocentric distances', () => {
  const results = computePlanetPositions(new Date('2026-07-11T00:00:00Z'));
  assert.equal(results.length, 8); // 7 planets + Pluto (Earth excluded)
  const range = {
    mercury: [0.5, 1.5], venus: [0.25, 1.75], mars: [0.35, 2.7],
    jupiter: [3.9, 6.5], saturn: [8.0, 11.1], uranus: [17.2, 21.2],
    neptune: [28.8, 31.4], pluto: [28.5, 51]
  };
  for (const p of results) {
    assert.ok(PLANET_LABELS[p.body], `label exists for ${p.body}`);
    assert.ok(Number.isFinite(p.ra) && p.ra >= 0 && p.ra < 360, `${p.body} RA in range`);
    assert.ok(Number.isFinite(p.dec) && Math.abs(p.dec) <= 90, `${p.body} dec in range`);
    const [lo, hi] = range[p.body];
    assert.ok(p.distanceAu > lo && p.distanceAu < hi,
      `${p.body} geocentric distance ${p.distanceAu.toFixed(2)} AU within [${lo}, ${hi}]`);
  }
});

await test('planets sit near the ecliptic; the ephemeris is stable across its 1800–2050 span', () => {
  for (const iso of ['1850-06-01T00:00:00Z', '1990-02-11T12:00:00Z', '2049-12-31T00:00:00Z']) {
    for (const p of computePlanetPositions(new Date(iso))) {
      const cap = p.body === 'pluto' ? 41 : 32; // ecliptic pole tilt 23.4° + inclination + margin
      assert.ok(Math.abs(p.dec) < cap, `${p.body} dec ${p.dec.toFixed(1)}° at ${iso}`);
    }
  }
});

await test('Moon: distance inside the real perigee–apogee envelope, dec inside ±29.5°', () => {
  for (const iso of ['2026-01-01T00:00:00Z', '2026-07-11T00:00:00Z', '2027-03-15T18:00:00Z']) {
    const m = computeMoonPosition(new Date(iso));
    assert.ok(m.distanceKm > 356000 && m.distanceKm < 407000, `distance ${Math.round(m.distanceKm)} km at ${iso}`);
    assert.ok(Math.abs(m.dec) < 29.6, `dec ${m.dec.toFixed(1)}° at ${iso}`);
    assert.ok(Number.isFinite(m.ra) && m.ra >= 0 && m.ra < 360, `RA at ${iso}`);
  }
});

await test('Moon: moves ~13°/day against the stars (sanity of the of-date → J2000 fix)', () => {
  const a = computeMoonPosition(new Date('2026-07-11T00:00:00Z'));
  const b = computeMoonPosition(new Date('2026-07-12T00:00:00Z'));
  const sep = angularSepDeg(raDecToVec(a.ra, a.dec), raDecToVec(b.ra, b.dec));
  assert.ok(sep > 11 && sep < 15.5, `daily lunar motion ${sep.toFixed(1)}°`);
});

// ------------------------------------------------------------ clock.js ---

await test('clock: appNow tracks real time until scrubbed, then holds the offset', () => {
  assert.equal(isTimeShifted(), false);
  assert.ok(Math.abs(appNow().getTime() - Date.now()) < 50, 'unscrubbed appNow ≈ now');

  const target = new Date('2030-06-15T22:30:00Z');
  setAppTime(target);
  assert.equal(isTimeShifted(), true);
  assert.ok(Math.abs(appNow().getTime() - target.getTime()) < 50, 'scrubbed appNow ≈ target');
  assert.ok(Math.abs(timeOffsetMs() - (target.getTime() - Date.now())) < 50, 'offset math');

  setAppTime(null);
  assert.equal(isTimeShifted(), false);
  assert.ok(Math.abs(appNow().getTime() - Date.now()) < 50, 'reset restores real time');
});

await test('clock: onTimeChange fires on change, not on no-ops, and unsubscribes cleanly', () => {
  const seen = [];
  const off = onTimeChange((d, offset) => seen.push(offset));
  setAppTime(null); // already at real time: no-op, must not fire
  assert.equal(seen.length, 0);
  setAppTime(new Date(Date.now() + 3600000));
  assert.equal(seen.length, 1);
  assert.ok(Math.abs(seen[0] - 3600000) < 50, 'listener receives the offset');
  off();
  setAppTime(null);
  assert.equal(seen.length, 1, 'unsubscribed listener stays quiet');
});

// -------------------------------------------------------- vendored SGP4 ---

await test('SGP4: a real ISS TLE propagates to a low-Earth-orbit state vector', () => {
  // Historical ISS element set (epoch 2019-12-09). Values only need to be
  // self-consistent: at its own epoch the station must sit at LEO altitude
  // moving at orbital speed.
  const rec = twoline2satrec(
    '1 25544U 98067A   19343.69339541  .00001764  00000-0  40967-4 0  9997',
    '2 25544  51.6439 211.2001 0007417  17.6667  85.6398 15.50103472202482'
  );
  assert.ok(Number.isFinite(rec.jdsatepoch), 'epoch parsed');
  const epochMs = (rec.jdsatepoch - 2440587.5) * 86400000;
  const pv = propagate(rec, new Date(epochMs));
  const r = Math.hypot(pv.position.x, pv.position.y, pv.position.z);
  const v = Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z);
  assert.ok(r > 6650 && r < 6810, `orbital radius ${r.toFixed(0)} km is ISS-like`);
  assert.ok(v > 7.5 && v < 7.8, `speed ${v.toFixed(2)} km/s is orbital`);
});

await test('SGP4: satellite.js gstime agrees with astro.js gmstDeg', () => {
  const date = new Date('2026-07-11T03:14:15Z');
  nearAngle(gstime(date) * R2D, gmstDeg(date), 0.01, 'two independent GMST implementations');
});

await test('constants: D2R/R2D are radians↔degrees', () => {
  near(D2R * 180, Math.PI, 1e-12);
  near(R2D * Math.PI, 180, 1e-9);
});

// ------------------------------------------- constellation determination ---
// js/constellation.js: IAU zones (Roman 1987) after J2000 → B1875
// precession. The zone table is Action-fetched; until data/ has it, only
// the precession math is testable.

const { toB1875, zoneLookup } = await import('../js/constellation.js');

await test('precession J2000→B1875: plausible shift, poles stay polar', () => {
  // General precession is ~1.74° along the ecliptic over 125 years: an
  // equatorial point's RA must shift west by roughly that much.
  const eq = toB1875(180, 0);
  near(eq.raH * 15, 180 - 1.74, 0.35, 'equatorial RA shift');
  // The J2000 celestial pole sits ~0.35°/25yr from the 1875 pole — well
  // under 2° away, and never flips hemisphere.
  const pole = toB1875(0, 90);
  assert.ok(pole.dec > 88 && pole.dec <= 90, `pole dec ${pole.dec}`);
});

await test('constellation zones: famous objects land in the right constellation', async () => {
  // No missing-file skip: the zone table is git-tracked, so its absence IS
  // a regression — a silent green here once hid eight real assertions.
  const { readFileSync } = await import('node:fs');
  const path = new URL('../data/constellation_zones.json', import.meta.url);
  const zones = JSON.parse(readFileSync(path)).zones;
  assert.ok(zones.length > 300, `${zones.length} zones`);
  const expect = [
    [101.287, -16.716, 'Canis Major'],   // Sirius
    [37.955, 89.264, 'Ursa Minor'],      // Polaris
    [10.685, 41.269, 'Andromeda'],       // M31
    [88.793, 7.407, 'Orion'],            // Betelgeuse
    [219.902, -60.834, 'Centaurus'],     // alpha Cen
    [83.633, 22.015, 'Taurus'],          // Crab Nebula
    [316.0, -88.0, 'Octans'],            // deep south
    [266.417, -29.008, 'Sagittarius']    // Sgr A*
  ];
  for (const [ra, dec, want] of expect) {
    const got = zoneLookup(zones, ra, dec);
    assert.equal(got, want, `(${ra}, ${dec}) → ${got}, expected ${want}`);
  }
});

await test('camera-owner arbiter: mutual exclusion + eviction chain', async () => {
  const { acquireView, releaseView, viewOwner } = await import('../js/cameraowner.js');
  const log = [];
  releaseView('gyro'); releaseView('play'); releaseView('cosmos'); // clean slate
  acquireView('gyro', () => log.push('gyro'));
  assert.equal(viewOwner(), 'gyro');
  acquireView('play', () => log.push('play')); // evicts gyro
  assert.equal(viewOwner(), 'play');
  assert.deepEqual(log, ['gyro'], 'acquiring evicts the previous owner');
  acquireView('cosmos', () => log.push('cosmos')); // evicts play
  assert.equal(viewOwner(), 'cosmos');
  assert.deepEqual(log, ['gyro', 'play']);
  releaseView('gyro'); // stale release from an already-evicted owner is ignored
  assert.equal(viewOwner(), 'cosmos', 'a stale release must not clear a newer owner');
  releaseView('cosmos');
  assert.equal(viewOwner(), null);
  // Same-owner re-acquire is a no-op (must not self-evict).
  log.length = 0;
  acquireView('play', () => log.push('a'));
  acquireView('play', () => log.push('b'));
  assert.deepEqual(log, [], 're-acquiring for the current owner does not evict it');
  releaseView('play');
});

await test('object names: one canonical spelling across every lookup', async () => {
  const { normalizeName, matchKeysFor } = await import('../js/objnames.js');
  // Designations collapse to one form no matter how they arrive.
  assert.equal(normalizeName('M 31'), 'm31');
  assert.equal(normalizeName('Messier 31'), 'm31');
  assert.equal(normalizeName('NGC104'), 'ngc 104');
  assert.equal(normalizeName('IC434'), 'ic 434');
  assert.equal(normalizeName('NAME Andromeda Galaxy'), 'andromeda galaxy');
  assert.equal(normalizeName('V* V645 Cen'), 'v645 cen');
  // Leading whitespace must not defeat the anchored prefix rules — these
  // exact strings come out of matchKeysFor's em-dash split, and the
  // Python pipeline mirror (tools/fetch_descriptions.py) collapses first.
  assert.equal(normalizeName(' * alf Ori'), 'alf ori');
  assert.equal(normalizeName(' NAME Betelgeuse'), 'betelgeuse');
  assert.equal(normalizeName('  V* V645 Cen'), 'v645 cen');
  // tools/fetch_descriptions.py mirrors these rules when writing lookup
  // keys — this block is the JS half of that contract.
  const keys = matchKeysFor('NGC 7293 — Helix Nebula', ['Ring Nebula (M57)']);
  for (const want of ['ngc 7293', 'helix nebula', 'm57', 'ring nebula']) {
    assert.ok(keys.includes(want), `compound labels must yield "${want}" (got ${keys.join(', ')})`);
  }
});

await test('DESI cosmic-web binary: both formats unpack, and reject corruption', async () => {
  const { parseDesiWeb, DESI_HEADER_BYTES, DESI_RECORD_BYTES, DESI_V2_HEADER_BYTES } =
    await import('../js/desidata.js');

  // ---- DSW1 (legacy, still the deployed file until the pipeline reruns) ----
  const scale = 0.21;
  const buf = new ArrayBuffer(DESI_HEADER_BYTES + 2 * DESI_RECORD_BYTES);
  const dv = new DataView(buf);
  [..."DSW1"].forEach((c, i) => dv.setUint8(i, c.charCodeAt(0)));
  dv.setUint32(4, 2, true);
  dv.setFloat32(8, scale, true);
  dv.setInt16(12, 1000, true); dv.setInt16(14, -2000, true); dv.setInt16(16, 30000, true); dv.setUint8(18, 0);
  dv.setInt16(20, -1, true); dv.setInt16(22, 0, true); dv.setInt16(24, 1, true); dv.setUint8(26, 1);
  const d1 = parseDesiWeb(buf);
  assert.equal(d1.count, 2);
  assert.equal(d1.version, 1);
  near(d1.step, scale, 1e-6, 'legacy scale becomes the lattice step');
  assert.deepEqual([...d1.origin], [0, 0, 0], 'legacy positions are absolute');
  assert.equal(d1.q[0], 1000); assert.equal(d1.q[1], -2000); assert.equal(d1.q[2], 30000);
  assert.equal(d1.type[0], 0); assert.equal(d1.type[1], 1);
  dv.setUint8(0, 88); // 'X'
  assert.throws(() => parseDesiWeb(buf), /magic/);

  // ---- DSW2: build one the way tools/fetch_desi_web.py does, then read it ----
  const pts = [[3, 1, 2, 0], [4, 1, 2, 1], [9, 7, 5, 0], [9, 7, 6, 1]]; // ascending-ish
  const body = [];
  const putVarint = (v) => {
    let u = (v << 1) ^ (v >> 31); u >>>= 0;
    while (u >= 0x80) { body.push((u & 0x7f) | 0x80); u = Math.floor(u / 128); }
    body.push(u);
  };
  let px = 0, py = 0, pz = 0;
  for (const [x, y, z] of pts) { putVarint(x - px); putVarint(y - py); putVarint(z - pz); px = x; py = y; pz = z; }
  const bitsetBytes = Math.ceil(pts.length / 8);
  const v2 = new ArrayBuffer(DESI_V2_HEADER_BYTES + body.length + bitsetBytes);
  const w = new DataView(v2);
  [..."DSW2"].forEach((c, i) => w.setUint8(i, c.charCodeAt(0)));
  w.setUint32(4, pts.length, true);
  w.setFloat32(8, -100, true); w.setFloat32(12, -200, true); w.setFloat32(16, -300, true);
  w.setFloat32(20, 0.5, true);
  w.setUint32(24, body.length, true);
  body.forEach((b, i) => w.setUint8(DESI_V2_HEADER_BYTES + i, b));
  pts.forEach((pt, i) => {
    if (pt[3]) {
      const o = DESI_V2_HEADER_BYTES + body.length + (i >> 3);
      w.setUint8(o, w.getUint8(o) | (1 << (i & 7)));
    }
  });
  const d2 = parseDesiWeb(v2);
  assert.equal(d2.version, 2);
  assert.equal(d2.count, pts.length);
  near(d2.step, 0.5, 1e-6, 'step');
  assert.deepEqual([...d2.origin], [-100, -200, -300], 'origin');
  // Delta-decoding must rebuild the ABSOLUTE lattice coordinates.
  pts.forEach((pt, i) => {
    assert.equal(d2.q[i * 3], pt[0], `x${i}`);
    assert.equal(d2.q[i * 3 + 1], pt[1], `y${i}`);
    assert.equal(d2.q[i * 3 + 2], pt[2], `z${i}`);
    assert.equal(d2.type[i], pt[3], `type${i}`);
  });

  // Corruption must throw rather than render nonsense: a truncated tail and
  // a count the varint block cannot possibly satisfy.
  assert.throws(() => parseDesiWeb(v2.slice(0, v2.byteLength - 1)), /length mismatch/);
  const badCount = v2.slice(0);
  new DataView(badCount).setUint32(4, pts.length + 50, true);
  assert.throws(() => parseDesiWeb(badCount));
});

await test('survey table: explicit mirrors, and CDS is never a first choice unless it is the only host', async () => {
  const { SURVEYS, surveyUrl, surveyIndex } = await import('../js/surveys.js');
  const ids = SURVEYS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'survey ids must be unique (they key permalinks and prefs)');
  assert.ok(surveyIndex('P/2MASS/color') >= 0, '2MASS is the boot default and must stay on the rail');
  // The saved-position migrations in js/bootband.js (rail7, rail8, rail9)
  // assume these positions. Inserting or moving a band needs a NEW migration
  // there (and a row in the boot-band test below), not an edit to these.
  assert.equal(SURVEYS.length, 9, 'the rail has 9 stops (see the rail9 migration)');
  assert.equal(surveyIndex('P/DESI-Legacy-Surveys/DR10/color'), 3, 'DESI LS must stay at rail position 3 (rail9)');
  assert.equal(surveyIndex('P/DSS2/color'), 4, 'DSS2 must stay at rail position 4');
  assert.equal(surveyIndex('P/Gaia/color'), 5, 'Gaia must stay at rail position 5 (rail8 + rail9)');
  assert.equal(surveyIndex('P/2MASS/color'), 6, '2MASS must stay at rail position 6');
  const isCds = (u) => /(^|\.)alasky(bis)?\.(cds\.)?(unistra|u-strasbg)\.fr$/.test(new URL(u).host);
  for (const s of SURVEYS) {
    assert.ok(Array.isArray(s.urls) && s.urls.length > 0, `${s.name} has no mirror to load from`);
    // CDS's own host went dark for weeks in November 2026 and took every
    // band that started there with it. It may be a band's LAST resort; it
    // may be a band's FIRST mirror only for a band nobody else serves, and
    // that band must say so explicitly.
    if (isCds(s.urls[0])) {
      assert.equal(s.cdsOnly, true, `${s.name}: an alasky host may never be a band's first mirror (mark a CDS-only band cdsOnly: true)`);
    }
    if (s.cdsOnly) {
      assert.ok(s.urls.every(isCds), `${s.name}: cdsOnly, yet it lists a non-CDS mirror — put that mirror first and drop cdsOnly`);
    }
    for (const u of s.urls) {
      const url = new URL(u);
      assert.equal(url.protocol, 'https:', `${s.name}: ${u} must be https (mixed content is blocked)`);
      assert.ok(!/^alaskybis\./.test(url.host), `${s.name}: ${u} — alaskybis no longer answers at all`);
      assert.ok(!u.endsWith('/'), `${s.name}: ${u} — no trailing slash (the engine appends /properties)`);
    }
    assert.ok(s.minFov > 0, `${s.name}: minFov must be positive`);
    assert.ok(s.coverage === undefined || s.coverage === 'partial', `${s.name}: coverage is 'partial' or absent`);
  }
  // The boot default and the watchdog's rescue bands become the BASE layer,
  // so they must cover the whole sky.
  for (const id of ['P/2MASS/color', 'P/DSS2/color', 'P/allWISE/color']) {
    assert.notEqual(SURVEYS[surveyIndex(id)].coverage, 'partial', `${id} must be an all-sky band`);
  }
  assert.equal(surveyUrl('P/2MASS/color'), SURVEYS[surveyIndex('P/2MASS/color')].urls[0]);
  assert.equal(surveyUrl('no/such/survey'), null);
});

await test('boot band: links, saved positions and every historical rail open on the right band', async () => {
  const { bootBand } = await import('../js/bootband.js');
  const { SURVEYS, surveyIndex } = await import('../js/surveys.js');
  const at = (id) => surveyIndex(id) * 100;
  const name = (v) => SURVEYS[Math.round(v / 100)].name;
  const ALL = { unstick104: true, rail7: true, rail8: true, rail9: true, default2mass: true };
  // The historical rails, as saved positions were stored on them.
  const DESI8 = ['Fermi', 'SDSS9', 'Pan-STARRS', 'DESI', 'DSS2', '2MASS', 'AllWISE', 'NVSS'];   // no rail flags
  const RAIL7 = ['Fermi', 'SDSS9', 'Pan-STARRS', 'DSS2', '2MASS', 'AllWISE', 'NVSS'];           // rail7
  const GAIA8 = ['Fermi', 'SDSS9', 'Pan-STARRS', 'DSS2', 'Gaia', '2MASS', 'AllWISE', 'NVSS'];   // rail7 + rail8
  const eras = [
    { era: 'original 8-stop DESI rail', rail: DESI8, flags: { unstick104: true, default2mass: true } },
    { era: '7-stop rail', rail: RAIL7, flags: { unstick104: true, default2mass: true, rail7: true } },
    { era: '8-stop Gaia rail', rail: GAIA8, flags: { unstick104: true, default2mass: true, rail7: true, rail8: true } },
    { era: 'today\'s 9-stop rail', rail: SURVEYS.map((s) => s.name), flags: ALL }
  ];
  for (const { era, rail, flags } of eras) {
    rail.forEach((savedName, i) => {
      const r = bootBand({ ...flags, spectrum: i * 100 }, null);
      // A saved DESI position from the original rail lands on DESI LS again.
      const want = savedName === 'DESI' ? 'DESI LS' : savedName;
      const saved = r.writes.spectrum ?? i * 100;
      assert.equal(name(saved), want, `${era}: saved ${savedName} must convert to ${want} on today's rail, got ${name(saved)}`);
      // The sky never OPENS on radio, gamma or a partial band without a
      // link (the default view is the galactic centre): those start on 2MASS.
      const refused = ['NVSS', 'Fermi', 'SDSS9', 'Pan-STARRS', 'DESI LS'].includes(want);
      const opens = refused ? '2MASS' : want;
      assert.equal(name(r.spectrum), opens, `${era}: saved ${savedName} should open on ${opens}, got ${name(r.spectrum)}`);
      assert.ok(!r.dropHash, `${era}: nothing to unstick`);
      assert.deepEqual([r.writes.rail7, r.writes.rail8, r.writes.rail9], [true, true, true], `${era}: every rail flag is set afterwards`);
      // The converted position is what gets saved, so the next boot (all
      // flags now set) opens on the same band without converting again.
      assert.equal(name(bootBand({ ...ALL, spectrum: saved }, null).spectrum), opens, `${era}: ${savedName} is stable on the next boot`);
    });
  }

  const cases = [
    // [what, prefs, linked survey, rail opens on, base layer, dropHash]
    ['fresh install', {}, null, '2MASS', '2MASS', false],
    ['fresh install opening a shared link (the usual first visit)', {}, 'P/Gaia/color', 'Gaia', 'Gaia', false],
    ['fresh install, link to a partial band: rail on it, base all-sky', {}, 'P/SDSS9/color', 'SDSS9', '2MASS', false],
    ['fresh install, link to DESI LS', {}, 'P/DESI-Legacy-Surveys/DR10/color', 'DESI LS', '2MASS', false],
    ['fresh install, link to NVSS still opens on 2MASS', {}, 'P/NVSS', '2MASS', '2MASS', false],
    ['every flag set, saved AllWISE', { ...ALL, spectrum: at('P/allWISE/color') }, null, 'AllWISE', 'AllWISE', false],
    ['every flag set, saved Pan-STARRS: not opened on without a link', { ...ALL, spectrum: at('P/PanSTARRS/DR1/color-z-zg-g') }, null, '2MASS', '2MASS', false],
    ['every flag set, saved DESI LS: not opened on without a link', { ...ALL, spectrum: at('P/DESI-Legacy-Surveys/DR10/color') }, null, '2MASS', '2MASS', false],
    ['every flag set, a link to the saved partial band opens on it', { ...ALL, spectrum: at('P/SDSS9/color') }, 'P/SDSS9/color', 'SDSS9', '2MASS', false],
    ['every flag set, saved Fermi is refused', { ...ALL, spectrum: at('P/Fermi/color') }, null, '2MASS', '2MASS', false],
    ['every flag set, a link beats the saved band', { ...ALL, spectrum: at('P/allWISE/color') }, 'P/DSS2/color', 'DSS2', 'DSS2', false],
    ['a link beats an old-era saved band too', { unstick104: true, default2mass: true, spectrum: 500 }, 'P/Gaia/color', 'Gaia', 'Gaia', false],
    ['no saved position: the legacy survey pref', { ...ALL, survey: 'P/allWISE/color' }, null, 'AllWISE', 'AllWISE', false],
    ['before the 2MASS default: 2MASS once, whatever was saved', { unstick104: true, rail7: true, rail8: true, rail9: true, spectrum: at('P/DSS2/color') }, null, '2MASS', '2MASS', false],
    // unstick104 runs only for an install with a saved band: it resets that
    // band AND drops the link, which may be what pinned the black sky.
    ['pre-unstick install with a saved band', { spectrum: 700, survey: 'P/NVSS' }, 'P/NVSS', '2MASS', '2MASS', true],
    ['profile with other prefs but no saved band keeps its link', { uiguide: true }, 'P/allWISE/color', 'AllWISE', 'AllWISE', false]
  ];
  for (const [what, prefs, linked, rail, baseName, drop] of cases) {
    const r = bootBand(prefs, linked);
    assert.equal(name(r.spectrum), rail, `${what}: rail should open on ${rail}, got ${name(r.spectrum)}`);
    assert.equal(r.railId, SURVEYS[Math.round(r.spectrum / 100)].id, `${what}: railId matches the rail value`);
    assert.equal(SURVEYS[surveyIndex(r.baseId)].name, baseName, `${what}: base should be ${baseName}`);
    assert.notEqual(SURVEYS[surveyIndex(r.baseId)].coverage, 'partial', `${what}: the base must be all-sky`);
    assert.equal(r.dropHash, drop, `${what}: dropHash`);
    assert.ok(r.writes.unstick104 === true || prefs.unstick104 === true, `${what}: unstick104 is recorded`);
    if (drop) assert.equal(name(r.writes.spectrum), '2MASS', `${what}: the saved band resets to 2MASS in today's coordinates`);
  }
  // Pure: the inputs are not mutated.
  const p = { spectrum: 300 };
  bootBand(p, null);
  assert.deepEqual(p, { spectrum: 300 });
});

await test('vendored engine: local patches are still applied', async () => {
  // aladin.js is NOT byte-identical to upstream (js/vendor/aladin/PATCHES.md).
  // Re-vendoring the engine silently drops these, so fail loudly instead.
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../js/vendor/aladin/aladin.js', import.meta.url), 'utf8');
  assert.ok(src.includes('AladinLiteLogger-disabled-by-ProjectPlanetarium'),
    'usage-beacon patch missing: the engine would report page URLs to CDS');
  const m = src.match(/data:application\/wasm;base64,([A-Za-z0-9+/=]+)/);
  assert.ok(m, 'embedded WASM core not found');
  const wasm = Buffer.from(m[1], 'base64');
  assert.ok(WebAssembly.validate(wasm), 'patched WASM core no longer validates');
  const grey = Buffer.from('43cdcccc3d'.repeat(3) + '430000803f104c', 'hex');
  const black = Buffer.from('4300000000'.repeat(3) + '430000803f104c', 'hex');
  assert.equal(wasm.indexOf(grey), -1, 'void clear colour is gray again (0.1): the area around the sphere will not be black');
  assert.ok(wasm.indexOf(black) >= 0, 'black void clear colour not found in the WASM core');
});

await test('version consistency: sw.js VERSION and js/version.js SHELL_VERSION match', async () => {
  // The two constants are hand-synced (a worker script can't import an ES
  // module); this test is the drift guard — CI fails any commit that bumps
  // one without the other.
  const { readFileSync } = await import('node:fs');
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const ver = readFileSync(new URL('../js/version.js', import.meta.url), 'utf8');
  const swV = sw.match(/VERSION = 'dsa-shell-(v\d+)'/)?.[1];
  const shellV = ver.match(/SHELL_VERSION = '(v\d+)'/)?.[1];
  assert.ok(swV && shellV, 'both version constants must be present and well-formed');
  assert.equal(swV, shellV, `sw.js is ${swV} but js/version.js is ${shellV}`);
});

// ------------------------------------------------------------- summary ---

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  process.exitCode = 1;
}
