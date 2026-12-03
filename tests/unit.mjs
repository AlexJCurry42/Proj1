// Project Planetarium — unit tests. Dependency-free: plain Node (≥18), no
// test framework, no DOM. Run with `node tests/unit.mjs` (or `npm test`).
//
// Scope: everything that can be checked without a browser or a network —
//  · the math the sky stands on: js/astro.js, js/planets.js (anchored to
//    equinox/solstice ground truth), js/clock.js, the vendored SGP4
//    propagator, precession and the IAU constellation zones;
//  · the pure logic modules: the camera-owner arbiter, object names, the
//    DESI binary format and its Worker, location rounding (js/observer.js),
//    the boot-band choice (js/bootband.js, every historical install state);
//  · the tables the app is served from: js/surveys.js and js/services.js,
//    fetchFromMirrors() with a fake fetch, and the health check's verdict
//    logic with canned responses;
//  · release gates: data sanity, vendored-code hashes and patches, sw.js
//    SHELL completeness, the version-bump lock (tools/shell-lock.mjs), the
//    modulepreload list, and the About panel's credits against the table.
// Modules that need the DOM or the Aladin engine (ui.js, app.js, the rail,
// the overlay layers) are exercised in a real browser by
// tests/browser/run.mjs instead.

import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';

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

await test('DESI cosmic-web binary: the packed GPU layout is x, y, z, type interleaved and 4-byte aligned', async () => {
  const { parseDesiWeb, parseDesiWebPacked, interleavePoints, DESI_V2_HEADER_BYTES, DESI_HEADER_BYTES, DESI_RECORD_BYTES } =
    await import('../js/desidata.js');
  // The pure helper.
  const v = interleavePoints(Int16Array.from([1, 2, 3, -4, -5, -6]), Uint8Array.from([0, 1]));
  assert.deepEqual([...v], [1, 2, 3, 0, -4, -5, -6, 1]);
  assert.equal(v.BYTES_PER_ELEMENT * 4, 8, 'one point is an 8-byte, 4-byte-aligned vertex');
  assert.throws(() => interleavePoints(new Int16Array(5), new Uint8Array(2)), /interleave/);
  assert.equal(interleavePoints(new Int16Array(0), new Uint8Array(0)).length, 0);

  // DSW2: the direct packed decoder must equal interleave(parse) exactly,
  // including negative deltas and multi-byte varints.
  const pts = [];
  let s = 7;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s; };
  for (let i = 0; i < 37; i++) pts.push([rnd() % 16000, rnd() % 16000, rnd() % 16000, rnd() & 1]);
  const body = [];
  const putVarint = (x) => {
    let u = (x << 1) ^ (x >> 31); u >>>= 0;
    while (u >= 0x80) { body.push((u & 0x7f) | 0x80); u = Math.floor(u / 128); }
    body.push(u);
  };
  let px = 0, py = 0, pz = 0;
  for (const [x, y, z] of pts) { putVarint(x - px); putVarint(y - py); putVarint(z - pz); px = x; py = y; pz = z; }
  const bitsetBytes = Math.ceil(pts.length / 8);
  const buf = new ArrayBuffer(DESI_V2_HEADER_BYTES + body.length + bitsetBytes);
  const w = new DataView(buf);
  [..."DSW2"].forEach((c, i) => w.setUint8(i, c.charCodeAt(0)));
  w.setUint32(4, pts.length, true);
  w.setFloat32(8, -7000, true); w.setFloat32(12, -7000, true); w.setFloat32(16, -7000, true);
  w.setFloat32(20, 0.85, true);
  w.setUint32(24, body.length, true);
  body.forEach((b, i) => w.setUint8(DESI_V2_HEADER_BYTES + i, b));
  pts.forEach((pt, i) => {
    if (pt[3]) { const o = DESI_V2_HEADER_BYTES + body.length + (i >> 3); w.setUint8(o, w.getUint8(o) | (1 << (i & 7))); }
  });
  const ref = parseDesiWeb(buf);
  const packed = parseDesiWebPacked(buf);
  assert.equal(packed.count, pts.length);
  assert.equal(packed.version, 2);
  assert.ok(packed.v instanceof Int16Array && packed.v.length === pts.length * 4);
  assert.deepEqual([...packed.v], [...interleavePoints(ref.q, ref.type)]);
  assert.deepEqual([...packed.origin], [...ref.origin]);
  near(packed.step, 0.85, 1e-6, 'step');
  assert.throws(() => parseDesiWebPacked(buf.slice(0, buf.byteLength - 1)), /length mismatch/);

  // Legacy DSW1 still opens in the packed layout.
  const old = new ArrayBuffer(DESI_HEADER_BYTES + DESI_RECORD_BYTES);
  const dv = new DataView(old);
  [..."DSW1"].forEach((c, i) => dv.setUint8(i, c.charCodeAt(0)));
  dv.setUint32(4, 1, true); dv.setFloat32(8, 0.5, true);
  dv.setInt16(12, 10, true); dv.setInt16(14, -20, true); dv.setInt16(16, 30, true); dv.setUint8(18, 1);
  assert.deepEqual([...parseDesiWebPacked(old).v], [10, -20, 30, 1]);
});

await test('DESI worker: decodes off the main thread and is cached for offline use', async () => {
  const { readFileSync: readData } = await import('node:fs');
  const shellLock = await import('../tools/shell-lock.mjs');
  const src = readData(new URL('../js/desiworker.js', import.meta.url), 'utf8');
  assert.match(src, /import \{ parseDesiWebPacked \} from '\.\/desidata\.js'/);
  assert.match(src, /postMessage\(d, \[d\.v\.buffer\]\)/, 'the result must be TRANSFERRED, not copied');
  assert.ok(shellLock.readShell().includes('js/desiworker.js'), 'sw.js SHELL must list js/desiworker.js');
  const c3 = readData(new URL('../js/cosmos3d.js', import.meta.url), 'utf8');
  assert.match(c3, /new Worker\(new URL\('\.\/desiworker\.js', import\.meta\.url\), \{ type: 'module' \}\)/);
});

await test('survey table: explicit mirrors, and CDS is never a first choice unless it is the only host', async () => {
  const { SURVEYS, surveyUrl, surveyIndex, DEFAULT_SURVEY_ID, RESCUE_IDS } = await import('../js/surveys.js');
  const ids = SURVEYS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'survey ids must be unique (they key permalinks and prefs)');
  // Saved preferences hold band IDs (js/bootband.js), so positions on the
  // rail are free to change — but these IDs are what saved prefs, links and
  // tours point at, and the default must be a band that paints everywhere.
  const def = SURVEYS[surveyIndex(DEFAULT_SURVEY_ID)];
  assert.ok(def, 'the default band (2MASS) must stay on the rail');
  assert.notEqual(def.coverage, 'partial', 'the default band must cover the whole sky');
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
  // The boot watchdog's rescue bands become the BASE layer when the boot
  // band fails: each must cover the whole sky and have a non-CDS mirror, so
  // a CDS outage can never leave the rescue itself black.
  assert.ok(RESCUE_IDS.length >= 2, 'the watchdog needs rescue bands');
  for (const id of RESCUE_IDS) {
    const s = SURVEYS[surveyIndex(id)];
    assert.ok(s, `rescue band ${id} must be on the rail`);
    assert.notEqual(s.coverage, 'partial', `rescue band ${s.name} must be all-sky`);
    assert.ok(!s.cdsOnly && !isCds(s.urls[0]), `rescue band ${s.name} must not depend on CDS`);
  }
  assert.equal(surveyUrl(DEFAULT_SURVEY_ID), def.urls[0]);
  assert.equal(surveyUrl('no/such/survey'), null);
  // Every tour stop flies to a band that is on the rail (its caption
  // describes what that band shows).
  const { readFileSync } = await import('node:fs');
  const tours = JSON.parse(readFileSync(new URL('../data/tours.json', import.meta.url), 'utf8')).destinations;
  for (const t of tours) {
    assert.ok(surveyIndex(t.survey) >= 0, `tour stop "${t.name}" uses ${t.survey}, which is not on the rail`);
  }
});

await test('boot band: saved bands by ID, every historical rail, links, and removed bands', async () => {
  const { bootBand, LEGACY_RAILS, legacyPositionToId } = await import('../js/bootband.js');
  const { SURVEYS, surveyIndex, DEFAULT_SURVEY_ID } = await import('../js/surveys.js');
  const nameOf = (id) => SURVEYS[surveyIndex(id)]?.name || id;
  const ALL = { unstick104: true, default2mass: true, rail7: true, rail8: true };
  const onRail = (id) => surveyIndex(id) >= 0;
  const partial = (id) => SURVEYS[surveyIndex(id)]?.coverage === 'partial';
  // What a saved band should open on: itself; 2MASS if it is gone from the
  // rail; 2MASS if it is a partial band (never opened on without a link).
  const opensOn = (id) => (onRail(id) && !partial(id) ? id : DEFAULT_SURVEY_ID);

  // Every historical era, every saved position: the position means the band
  // that sat there in THAT era's rail; it is converted to that band's ID
  // once, and from then on the ID decides — wherever the band now sits.
  const eras = [
    { era: 'original 8-stop rail (no rail7)', rail: LEGACY_RAILS.original, flags: { unstick104: true, default2mass: true } },
    { era: '7-stop rail (rail7)', rail: LEGACY_RAILS.rail7, flags: { unstick104: true, default2mass: true, rail7: true } },
    { era: '8-stop Gaia rail (rail8)', rail: LEGACY_RAILS.rail8, flags: ALL }
  ];
  assert.deepEqual(LEGACY_RAILS.original.map(nameOf).slice(0, 4), ['P/Fermi/color', 'SDSS9', 'Pan-STARRS', 'DESI LS']);
  for (const { era, rail, flags } of eras) {
    rail.forEach((id, i) => {
      assert.equal(legacyPositionToId(i * 100, flags), id, `${era}: position ${i} is ${id}`);
      const r = bootBand({ ...flags, spectrum: i * 100 }, null);
      assert.equal(r.writes.band, id, `${era}: saved position ${i} must be stored as ${id}`);
      assert.equal(r.railId, opensOn(id), `${era}: saved ${nameOf(id)} should open on ${nameOf(opensOn(id))}, got ${nameOf(r.railId)}`);
      assert.equal(r.spectrum, surveyIndex(r.railId) * 100, `${era}: the rail value is the band's current position`);
      // The next boot reads the stored ID — and the legacy position, still
      // in storage, is ignored from then on.
      const next = bootBand({ ...flags, band: r.writes.band, spectrum: 0 }, null);
      assert.equal(next.railId, r.railId, `${era}: ${nameOf(id)} is stable on the next boot`);
      assert.equal(next.writes.band, undefined, `${era}: no conversion runs twice`);
    });
  }

  // No migration is ever needed again: shuffle the rail and every saved ID
  // still opens on its own band, at its new position.
  const original = SURVEYS.slice();
  try {
    SURVEYS.reverse();
    for (const s of SURVEYS) {
      const r = bootBand({ ...ALL, band: s.id }, null);
      assert.equal(r.railId, opensOn(s.id), `reordered rail: saved ${s.name} opens on ${nameOf(opensOn(s.id))}`);
      assert.equal(r.spectrum, SURVEYS.indexOf(SURVEYS[surveyIndex(r.railId)]) * 100, 'reordered rail: value follows the band');
    }
  } finally {
    SURVEYS.splice(0, SURVEYS.length, ...original);
  }

  const cases = [
    // [what, prefs, linked survey, rail opens on, base layer, dropHash]
    ['fresh install', {}, null, '2MASS', '2MASS', false],
    ['fresh install opening a shared link (the usual first visit)', {}, 'P/Gaia/color', 'Gaia', 'Gaia', false],
    ['fresh install, link to a partial band: rail on it, base all-sky', {}, 'P/SDSS9/color', 'SDSS9', '2MASS', false],
    ['fresh install, link to DESI LS', {}, 'P/DESI-Legacy-Surveys/DR10/color', 'DESI LS', '2MASS', false],
    ['fresh install, link to a removed band (NVSS) opens on 2MASS', {}, 'P/NVSS', '2MASS', '2MASS', false],
    ['link to an unknown band opens on 2MASS', { ...ALL, band: 'P/allWISE/color' }, 'P/no/such', '2MASS', '2MASS', false],
    ['saved SPHEREx', { ...ALL, band: 'P/SPHEREx/color' }, null, 'SPHEREx', 'SPHEREx', false],
    ['saved unWISE', { ...ALL, band: 'P/unWISE/color-W2-W1W2-W1' }, null, 'unWISE', 'unWISE', false],
    ['saved Fermi (removed) opens on 2MASS', { ...ALL, band: 'P/Fermi/color' }, null, '2MASS', '2MASS', false],
    ['saved Pan-STARRS: not opened on without a link', { ...ALL, band: 'P/PanSTARRS/DR1/color-z-zg-g' }, null, '2MASS', '2MASS', false],
    ['a link to the saved partial band opens on it', { ...ALL, band: 'P/SDSS9/color' }, 'P/SDSS9/color', 'SDSS9', '2MASS', false],
    ['a link beats the saved band', { ...ALL, band: 'P/allWISE/color' }, 'P/DSS2/color', 'DSS2', 'DSS2', false],
    ['the saved ID beats a stale legacy position', { ...ALL, band: 'P/Gaia/color', spectrum: 600 }, null, 'Gaia', 'Gaia', false],
    ['no saved band: the legacy survey pref', { ...ALL, survey: 'P/allWISE/color' }, null, 'AllWISE', 'AllWISE', false],
    ['before the 2MASS default: 2MASS once, whatever was saved', { unstick104: true, rail7: true, rail8: true, spectrum: 300 }, null, '2MASS', '2MASS', false],
    // unstick104 runs only for an install with a saved band: it resets that
    // band AND drops the link, which may be what pinned the black sky.
    ['pre-unstick install with a saved band', { spectrum: 700, survey: 'P/NVSS' }, 'P/NVSS', '2MASS', '2MASS', true],
    ['profile with other prefs but no saved band keeps its link', { uiguide: true }, 'P/allWISE/color', 'AllWISE', 'AllWISE', false]
  ];
  for (const [what, prefs, linked, rail, baseName, drop] of cases) {
    const r = bootBand(prefs, linked);
    assert.equal(nameOf(r.railId), rail, `${what}: rail should open on ${rail}, got ${nameOf(r.railId)}`);
    assert.equal(r.spectrum, surveyIndex(r.railId) * 100, `${what}: rail value matches the band`);
    assert.equal(nameOf(r.baseId), baseName, `${what}: base should be ${baseName}`);
    assert.notEqual(SURVEYS[surveyIndex(r.baseId)].coverage, 'partial', `${what}: the base must be all-sky`);
    assert.equal(r.dropHash, drop, `${what}: dropHash`);
    assert.ok(r.writes.unstick104 === true || prefs.unstick104 === true, `${what}: unstick104 is recorded`);
    if (drop) assert.equal(r.writes.band, DEFAULT_SURVEY_ID, `${what}: the saved band resets to 2MASS`);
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

// ------------------------------------------------- location privacy ---
// js/observer.js is the single entry point of the device location. Sky Now
// turns it into the view centre (Dec = latitude, RA = sidereal time), which
// reaches catalogue services and the share link, so it must never hold more
// than 0.1° (~11 km) of precision, whichever path filled it.

const decimals = (x) => (String(x).split('.')[1] || '').length;

await test('observer: the geolocation path never yields more than one decimal place', async () => {
  const fixes = [[37.774929, -122.419416], [-33.868820, 151.209290], [51.47783, -0.00139],
    [0.04999, 179.97], [89.99, -179.96], [-0.04, 0.04]];
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    for (const [i, [lat, lon]] of fixes.entries()) {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: lat, longitude: lon, accuracy: 5 } }) } }
      });
      // A fresh module instance per fix: the observer caches for the session.
      const obsMod = await import(`../js/observer.js?geo=${i}`);
      const seen = [];
      obsMod.onObserver((o) => seen.push(o));
      const o = await obsMod.requestObserver();
      for (const v of [o, obsMod.cachedObserver(), seen[0]]) {
        assert.ok(v, 'observer delivered to every reader');
        assert.ok(decimals(v.lat) <= 1 && decimals(v.lon) <= 1, `(${lat}, ${lon}) leaked as (${v.lat}, ${v.lon})`);
      }
      near(o.lat, lat, 0.05 + 1e-9, 'rounded latitude');
      nearAngle(o.lon, lon, 0.05 + 1e-9, 'rounded longitude');
      assert.ok(o.lon >= -180 && o.lon < 180, `longitude ${o.lon} in [-180, 180)`);
      assert.ok(!Object.is(o.lat, -0) && !Object.is(o.lon, -0), 'no negative zero');
    }
  } finally {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved);
    else delete globalThis.navigator;
  }
});

await test('observer: seedObserver rounds too, and rejects impossible coordinates', async () => {
  const obsMod = await import('../js/observer.js?seed=1');
  const o = obsMod.seedObserver(-12.345678, 98.765432);
  assert.deepEqual({ ...o }, { lat: -12.3, lon: 98.8 });
  assert.deepEqual({ ...obsMod.cachedObserver() }, { lat: -12.3, lon: 98.8 });
  assert.ok(Object.isFrozen(o), 'observer is immutable: no consumer can write precision back');
  for (let k = 0; k < 500; k++) {
    const lat = Math.random() * 180 - 90, lon = Math.random() * 360 - 180;
    const r = obsMod.seedObserver(lat, lon);
    assert.ok(decimals(r.lat) <= 1 && decimals(r.lon) <= 1, `(${lat}, ${lon}) leaked as (${r.lat}, ${r.lon})`);
  }
  assert.throws(() => obsMod.seedObserver(NaN, 0));
  assert.throws(() => obsMod.seedObserver(91, 0));
  // Rounded input keeps every consumer meaningful: the zenith of the rounded
  // location is within 0.08° of the true zenith.
  const date = new Date('2026-07-11T04:00:00Z');
  const exact = zenithRaDec(37.774929, -122.419416, date);
  const coarse = obsMod.seedObserver(37.774929, -122.419416);
  const z = zenithRaDec(coarse.lat, coarse.lon, date);
  assert.ok(angularSepDeg(raDecToVec(exact.ra, exact.dec), raDecToVec(z.ra, z.dec)) < 0.08, 'zenith shift under 0.08°');
});

// ------------------------------------------------- bundled data sanity ---
// The scheduled refresh (.github/workflows/data-refresh.yml) rewrites data/
// from upstream sources, two of them mutable branches of personal repos,
// and runs THIS suite before committing. These tests are the gate a
// vandalised or broken upstream file must pass to reach the live site.
// Floors sit well under today's counts; ceilings catch a runaway file.

const { readFileSync: readData, existsSync: dataExists } = await import('node:fs');
const dataJson = (f) => JSON.parse(readData(new URL(`../data/${f}`, import.meta.url), 'utf8'));
const inRange = (n, lo, hi, what) => assert.ok(n >= lo && n <= hi, `${what}: ${n} records, expected ${lo}–${hi}`);
const shortText = (s, max, what) => {
  assert.equal(typeof s, 'string', `${what} must be a string`);
  assert.ok(s.length >= 1 && s.length <= max, `${what} is ${s.length} chars (max ${max}): ${JSON.stringify(s.slice(0, 80))}`);
  assert.ok(!/[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(s), `${what} contains control or bidi-override characters`);
};
const optText = (s, max, what) => { if (s !== null && s !== undefined) shortText(s, max, what); };

await test('data: exactly 88 constellations, with conservative names', () => {
  const NAME = /^(?=.*\p{L})[\p{L}' .-]{1,40}$/u;
  const names = dataJson('constellations_names.json');
  const lines = dataJson('constellations_lines.json');
  const borders = dataJson('constellations_borders.json');
  for (const [f, d] of [['names', names], ['lines', lines], ['borders', borders]]) {
    assert.equal(d.type, 'FeatureCollection', `constellations_${f}.json is a FeatureCollection`);
    assert.ok(Array.isArray(d.features), `constellations_${f}.json has features`);
  }
  const ids = new Set(names.features.map((f) => f.id));
  assert.equal(ids.size, 88, `${ids.size} distinct constellations in the names file`);
  assert.equal(new Set(lines.features.map((f) => f.id)).size, 88, 'the figures file covers exactly 88 constellations');
  inRange(names.features.length, 88, 89, 'name features (Serpens is split in two)');
  for (const f of names.features) {
    assert.ok(/^[A-Z][A-Za-z]{2}$/.test(f.id), `constellation id ${JSON.stringify(f.id)}`);
    const n = f.properties?.name;
    assert.ok(typeof n === 'string' && NAME.test(n), `constellation name ${JSON.stringify(n)} fails the name pattern`);
    const [ra, dec] = f.geometry.coordinates;
    assert.ok(Math.abs(ra) <= 360 && Math.abs(dec) <= 90, `label position of ${n}`);
  }
  for (const f of lines.features) {
    assert.ok(ids.has(f.id), `figure ${f.id} has a name`);
    assert.equal(f.geometry.type, 'MultiLineString');
    for (const seg of f.geometry.coordinates) for (const [ra, dec] of seg) {
      assert.ok(Number.isFinite(ra) && Number.isFinite(dec) && Math.abs(ra) <= 360 && Math.abs(dec) <= 90, `figure ${f.id} vertex`);
    }
  }
  inRange(borders.features.length, 200, 400, 'border features');
});

await test('data: every bundled catalogue parses with a plausible record count', async () => {
  inRange(dataJson('ngc_full.json').objects.length, 11000, 20000, 'ngc_full.json');
  inRange(dataJson('brightstars.json').stars.length, 8000, 10000, 'brightstars.json');
  inRange(dataJson('brightstars_faint.json').stars.length, 45000, 120000, 'brightstars_faint.json');
  inRange(dataJson('brightstars_seed.json').stars.length, 40, 200, 'brightstars_seed.json');
  inRange(dataJson('constellation_zones.json').zones.length, 300, 420, 'constellation_zones.json');
  inRange(dataJson('constellations.json').figures.length, 20, 88, 'constellations.json (fallback figures)');
  const desc = dataJson('descriptions.json');
  inRange(desc.articles.length, 500, 3000, 'descriptions.json articles');
  inRange(Object.keys(desc.index).length, 700, 6000, 'descriptions.json index');
  const mn = dataJson('messier_ngc.json');
  assert.equal(mn.messier.length, 110, 'all 110 Messier objects');
  inRange(dataJson('blackholes_stellar.json').objects.length, 20, 200, 'blackholes_stellar.json');
  inRange(dataJson('blackholes_supermassive.json').objects.length, 20, 200, 'blackholes_supermassive.json');
  inRange(dataJson('tours.json').destinations.length, 50, 300, 'tours.json');
  inRange(dataJson('renders.json').entries.length, 60, 400, 'renders.json');
  assert.ok(Object.keys(dataJson('object_types.json')).length > 100, 'object_types.json');
  dataJson('PROVENANCE.json');
  // Star rows: [ra, dec, V, B-V|null], all finite.
  for (const f of ['brightstars.json', 'brightstars_faint.json']) {
    for (const s of dataJson(f).stars) {
      assert.ok(s[0] >= 0 && s[0] < 360 && Math.abs(s[1]) <= 90 && Number.isFinite(s[2]), `${f}: bad star ${JSON.stringify(s)}`);
    }
  }
  // Exoplanet CSV: the exact header the app parses, and a sane row count.
  const csv = readData(new URL('../data/exoplanets_snapshot.csv', import.meta.url), 'utf8').trim().split('\n');
  assert.equal(csv[0].trim(), 'pl_name,hostname,ra,dec,discoverymethod,disc_year,sy_dist', 'exoplanet CSV header');
  inRange(csv.length - 1, 5500, 20000, 'exoplanets_snapshot.csv');
  // ISS TLE: a name line and two checksummed element lines.
  const tle = readData(new URL('../data/satellites_tle.txt', import.meta.url), 'utf8').trim().split('\n');
  assert.equal(tle.length, 3, 'satellites_tle.txt holds exactly one TLE');
  assert.ok(/^1 25544U/.test(tle[1]) && /^2 25544 /.test(tle[2]), 'the TLE is the ISS (25544)');
  for (const l of tle.slice(1)) {
    const sum = [...l.slice(0, 68)].reduce((a, c) => a + (c === '-' ? 1 : /\d/.test(c) ? +c : 0), 0) % 10;
    assert.equal(sum, +l[68], `TLE checksum of line ${l[0]}`);
  }
  // DESI binary: decodes, with a plausible point count.
  const { parseDesiWeb } = await import('../js/desidata.js');
  const bin = readData(new URL('../data/desi_web.bin', import.meta.url));
  inRange(parseDesiWeb(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length)).count, 500000, 6000000, 'desi_web.bin');
});

await test('data: every text field that reaches a label is a sane length', () => {
  for (const [name, type, , , , common] of dataJson('ngc_full.json').objects) {
    shortText(name, 64, 'NGC name'); shortText(type, 8, `type of ${name}`); optText(common, 80, `common name of ${name}`);
  }
  const mn = dataJson('messier_ngc.json');
  for (const o of [...mn.messier, ...mn.ngc_ic]) { shortText(o.name, 80, `name of ${o.id}`); optText(o.id, 16, 'Messier/NGC id'); }
  for (const f of ['blackholes_stellar.json', 'blackholes_supermassive.json']) {
    for (const o of dataJson(f).objects) shortText(o.name, 80, `${f} name`);
  }
  for (const z of dataJson('constellation_zones.json').zones) {
    assert.ok(/^[A-Za-z]{3,4}$/.test(z[3]), `zone abbreviation ${JSON.stringify(z[3])}`);
  }
  for (const f of dataJson('constellations.json').figures) shortText(f.name, 40, 'fallback figure name');
  const desc = dataJson('descriptions.json');
  for (const [title, text] of desc.articles) { shortText(title, 200, 'description title'); shortText(text, 2000, `description of ${title}`); }
  for (const [key, i] of Object.entries(desc.index)) {
    shortText(key, 120, 'description key');
    assert.ok(Number.isInteger(i) && i >= 0 && i < desc.articles.length, `description index ${key} → ${i}`);
  }
  const csv = readData(new URL('../data/exoplanets_snapshot.csv', import.meta.url), 'utf8').trim().split('\n').slice(1);
  for (const row of csv) {
    // Names with commas arrive quoted; a label still has to be short.
    assert.ok(row.length <= 400, `exoplanet row is ${row.length} chars`);
    const name = row.startsWith('"') ? row.slice(1, row.indexOf('"', 1)) : row.split(',')[0];
    shortText(name, 64, 'exoplanet name');
  }
  shortText(readData(new URL('../data/satellites_tle.txt', import.meta.url), 'utf8').split('\n')[0].trim(), 24, 'TLE name');
  for (const d of dataJson('tours.json').destinations) {
    shortText(d.id, 40, 'tour id'); shortText(d.name, 80, `tour name ${d.id}`); shortText(d.caption, 600, `tour caption ${d.id}`);
  }
  for (const e of dataJson('renders.json').entries) {
    optText(e.title, 80, 'render title'); optText(e.blurb, 400, `blurb of ${e.title}`);
    for (const m of e.match) shortText(m, 80, `match key of ${e.title}`);
  }
});

await test('data: tours name real surveys, never zoomed past a survey\'s resolution', async () => {
  const { SURVEYS } = await import('../js/surveys.js');
  const byId = new Map(SURVEYS.map((s) => [s.id, s]));
  for (const d of dataJson('tours.json').destinations) {
    assert.ok(Number.isFinite(d.ra) && d.ra >= 0 && d.ra < 360 && Math.abs(d.dec) <= 90, `tour ${d.id} position`);
    assert.ok(Number.isFinite(d.fov_deg) && d.fov_deg > 0, `tour ${d.id} field of view`);
    if (d.survey === undefined) continue;
    const s = byId.get(d.survey);
    assert.ok(s, `tour ${d.id}: survey ${JSON.stringify(d.survey)} is not an id in js/surveys.js`);
    assert.ok(d.fov_deg >= s.minFov, `tour ${d.id}: fov ${d.fov_deg}° is below ${s.name}'s minFov ${s.minFov}°`);
  }
});

await test('data: every object photograph is credited, licensed and linkable', () => {
  const LICENCES = /^(Public domain|CC0 1\.0|CC BY(-SA)? \d\.\d( IGO)?)$/;
  for (const e of dataJson('renders.json').entries) {
    if (!e.photo) continue;
    const p = e.photo;
    shortText(p.file, 200, `Commons file of ${e.title}`);
    assert.ok(!/[[\]{}|#<>]/.test(p.file), `${p.file}: not a valid Commons title`);
    assert.ok(['photo', 'art'].includes(p.kind), `${p.file}: kind`);
    shortText(p.credit, 160, `credit of ${p.file}`);
    assert.ok(!/\bCC[ -]BY|public domain/i.test(p.credit), `${p.file}: the licence belongs in "license", not in the credit`);
    if (p.license !== undefined) assert.ok(LICENCES.test(p.license), `${p.file}: licence ${JSON.stringify(p.license)}`);
  }
});

// ------------------------------------------------ vendored-code integrity ---

await test('vendored code: js/vendor/PROVENANCE.json hashes match the files', async () => {
  const { readdirSync, statSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const base = new URL('../js/vendor/', import.meta.url);
  const prov = JSON.parse(readData(new URL('PROVENANCE.json', base), 'utf8'));
  for (const [rel, rec] of Object.entries(prov.files)) {
    const buf = readData(new URL(rel, base));
    assert.equal(buf.length, rec.bytes, `${rel}: ${buf.length} bytes, PROVENANCE.json records ${rec.bytes}`);
    assert.equal(createHash('sha256').update(buf).digest('hex'), rec.sha256,
      `${rel} no longer matches its recorded sha256. If this is a deliberate local patch, document it in js/vendor/aladin/PATCHES.md and update js/vendor/PROVENANCE.json`);
  }
  // Every vendored file must be recorded: an unrecorded file has no integrity trail.
  const walk = (dir, pre = '') => readdirSync(new URL(dir, base)).flatMap((n) =>
    statSync(new URL(dir + n, base)).isDirectory() ? walk(`${dir}${n}/`, `${pre}${n}/`) : [`${pre}${n}`]);
  const onDisk = walk('').filter((f) => f !== 'PROVENANCE.json' && !f.endsWith('.md'));
  for (const f of onDisk) assert.ok(prov.files[f], `js/vendor/${f} is not recorded in PROVENANCE.json`);
  assert.ok(dataExists(new URL('aladin/GPL-3.0.txt', base)), 'LGPL-3.0 needs the GPL-3.0 text alongside it');
});

// ------------------------------------------- service-worker shell guards ---

const shellLock = await import('../tools/shell-lock.mjs');

await test('service worker: every SHELL entry exists and every module the page loads is in SHELL', () => {
  const path = (p) => new URL(`../${p}`, import.meta.url);
  const shell = shellLock.readShell();
  assert.equal(new Set(shell).size, shell.length, 'SHELL has duplicate entries');
  // A listed file that does not exist fails cache.addAll: the whole install.
  const missing = shell.map(shellLock.shellFile).filter((f) => !dataExists(path(f)));
  assert.deepEqual(missing, [], `SHELL lists files that do not exist (the service worker would never install): ${missing.join(', ')}`);
  // Walk the module graph from what index.html loads.
  const html = readData(path('index.html'), 'utf8');
  const local = (u) => !/^(https?:|data:|\/\/|#)/.test(u);
  const roots = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]).filter(local);
  const linked = [...html.matchAll(/<link\b[^>]*\brel="(?:stylesheet|manifest)"[^>]*\bhref="([^"]+)"/g)].map((m) => m[1]).filter(local);
  assert.ok(roots.includes('js/app.js'), 'index.html loads js/app.js');
  const IMPORT = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|import\s*['"]([^'"]+)['"]/g;
  const seen = new Set();
  const queue = [...roots];
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    assert.ok(dataExists(path(f)), `${f} is imported but does not exist`);
    const src = readData(path(f), 'utf8');
    for (const m of src.matchAll(IMPORT)) {
      const spec = m[1] || m[2] || m[3];
      if (!spec.startsWith('.')) continue; // bare or absolute URL: not ours
      const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/') + 1) : '';
      queue.push(new URL(spec, `file:///${dir}`).pathname.slice(1));
    }
  }
  assert.ok(seen.size > 40, `module walk reached only ${seen.size} files: the import scanner is broken`);
  // Non-literal dynamic imports cannot be followed: forbid them so the walk stays complete.
  for (const f of seen) {
    if (f.startsWith('js/vendor/aladin/')) continue; // bundled engine: no app imports inside
    assert.ok(!/\bimport\(\s*[^'")\s]/.test(readData(path(f), 'utf8')), `${f} has a non-literal import(): list its targets in SHELL by hand and extend this test`);
  }
  const notInShell = [...seen, ...linked].filter((f) => !shell.includes(f));
  assert.deepEqual(notInShell, [], `loaded by the page but missing from sw.js SHELL (offline start would break): ${notInShell.join(', ')}`);
});

await test('service worker: shell code never changes under an unchanged VERSION', () => {
  const version = shellLock.readVersion();
  const { hash } = shellLock.shellHash();
  const lock = shellLock.readLock();
  assert.ok(lock, `tests/shell.lock.json is missing: run \`${shellLock.LOCK_COMMAND}\` and commit it`);
  assert.equal(lock.version, version,
    `sw.js VERSION is ${version} but tests/shell.lock.json records ${lock.version}. ` +
    `Run \`${shellLock.LOCK_COMMAND}\` to record the new version, and commit tests/shell.lock.json.`);
  assert.equal(hash, lock.hash,
    `The service-worker shell changed but VERSION is still ${version}, so returning visitors would keep the old code (sw.js serves the shell cache-first). ` +
    `Bump VERSION in sw.js and SHELL_VERSION in js/version.js to the same new value, then run \`${shellLock.LOCK_COMMAND}\` and commit tests/shell.lock.json.`);
});

// ---------------------------------------- service-worker behaviour ---
// sw.js itself, run in a bare VM context as a worker served from a project
// sub-folder (as on GitHub Pages), against a fake network and fake cache
// storage. The browser suite proves the same flows end to end; these pin
// the cases a real browser cannot be made to produce on demand.

const { runInNewContext } = await import('node:vm');
const SW_ORIGIN = 'https://sky.example';
const SW_APP = '/app/';
const swShell = shellLock.readShell().map((u) => new URL(u, SW_ORIGIN + SW_APP).pathname);
const swVersion = `dsa-shell-${shellLock.readVersion()}`;
const text = (res) => res.text();

// A response as fetch() would hand it over. `redirected` and the
// opaque-redirect form (redirect: 'manual') cannot be constructed, so they
// are set on the object.
function answer(body, { status = 200, type = 'application/json', headers = {}, redirected = false } = {}) {
  const res = new Response(status === 304 ? null : body, { status, headers: { 'content-type': type, ...headers } });
  if (redirected) Object.defineProperty(res, 'redirected', { value: true });
  return res;
}
const opaqueRedirect = () => Object.defineProperties(new Response(null), { status: { value: 0 }, type: { value: 'opaqueredirect' } });

function startWorker({ stores = {} } = {}) {
  const w = {
    stores: new Map(Object.entries(stores).map(([name, entries]) => [name, new Map(Object.entries(entries))])),
    asked: [],                 // every network request: { path, search, init }
    network: null,             // (url, init) -> Response | undefined; unset or undefined: the default below
    offline: false,
    failReads: false,
    failWrites: null,          // a cache name, or true for every cache
    timers: [],
    now: Date.UTC(2026, 0, 1),
    skippedWaiting: false,
    claimed: false
  };
  const key = (k) => { const u = new URL(typeof k === 'string' ? k : k.url, SW_ORIGIN + SW_APP); return u.pathname + u.search; };
  const cache = (name) => {
    if (!w.stores.has(name)) w.stores.set(name, new Map());
    const map = w.stores.get(name);
    return {
      async match(k) {
        if (w.failReads) throw new Error('UnknownError');
        const hit = map.get(key(k));
        return hit === undefined ? undefined : (typeof hit === 'string' ? answer(hit) : hit.clone());
      },
      async put(k, res) {
        if (w.failWrites === true || w.failWrites === name) throw new Error('QuotaExceededError');
        if (res.status === 206) throw new TypeError('partial content cannot be cached');
        map.set(key(k), new Response(await res.arrayBuffer(), { status: res.status, headers: res.headers }));
      },
      async delete(k) { return map.delete(key(k)); },
      async keys() { return [...map.keys()].map((p) => ({ url: SW_ORIGIN + p })); },
      // As the browser's: every request must answer 200 before anything is stored.
      async addAll(reqs) {
        const got = await Promise.all(reqs.map(async (r) => {
          const res = await fetch(r);
          if (!res.ok) throw new TypeError(`${r.url} answered ${res.status}`);
          return [r, res];
        }));
        for (const [r, res] of got) await this.put(r, res);
      }
    };
  };
  const listeners = {};
  const self = {
    location: new URL('sw.js', SW_ORIGIN + SW_APP),
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: async () => { w.skippedWaiting = true; },
    clients: { claim: async () => { w.claimed = true; } }
  };
  // A worker resolves a relative URL against its own location; Node's Request does not.
  class WorkerRequest extends Request {
    constructor(input, init) { super(typeof input === 'string' ? new URL(input, self.location).href : input, init); }
  }
  const fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, self.location);
    // What was asked for, whether the options came as an init or on a Request.
    // (Copied: sw.js runs in another realm, and its plain objects would fail a strict deepEqual.)
    const options = { ...init, headers: init.headers && { ...init.headers } };
    for (const k of ['cache', 'redirect']) if (options[k] === undefined && typeof input === 'object' && input[k] !== undefined) options[k] = input[k];
    w.asked.push({ path: url.pathname, search: url.search, init: options });
    if (w.offline) throw new TypeError('Failed to fetch');
    const res = await (w.network && w.network(url, options));
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    // By default every file exists, and says which deploy and URL it is.
    return res || answer(`live ${url.pathname}${url.search}`, { type: /\/$|\.html$/.test(url.pathname) ? 'text/html' : 'application/json' });
  };
  const caches = {
    open: async (name) => cache(name),
    keys: async () => [...w.stores.keys()],
    delete: async (name) => w.stores.delete(name),
    // Every cache, oldest first, as the browser walks them.
    async match(k) {
      for (const name of w.stores.keys()) {
        const hit = await cache(name).match(k);
        if (hit) return hit;
      }
      return undefined;
    }
  };
  runInNewContext(readData(new URL('../sw.js', import.meta.url), 'utf8'), {
    self, location: self.location, fetch, URL, Request: WorkerRequest, Response, Headers, AbortController, caches,
    Date: { now: () => w.now },
    setTimeout: (fn) => w.timers.push(fn),
    clearTimeout: (id) => { w.timers[id - 1] = null; }
  });
  // Lifecycle and fetch events; settled() resolves once every waitUntil has
  // (a strategy may add one after its response is already on its way).
  const dispatch = (type, props = {}) => {
    const waits = [];
    const e = { ...props, waitUntil: (p) => { waits.push(p); }, respondWith: (p) => { e.response = p; } };
    e.settled = async () => { for (let i = 0; i < waits.length; i++) await waits[i]; };
    listeners[type](e);
    return e;
  };
  w.install = () => dispatch('install').settled();
  w.activate = () => dispatch('activate').settled();
  // A request from the page: { handled: false } when the worker leaves it to
  // the network, else its response, once the work behind it has finished.
  w.request = async (path, { mode = 'cors', method = 'GET', headers = {}, origin = SW_ORIGIN } = {}) => {
    const e = dispatch('fetch', { request: { url: new URL(path, origin + SW_APP).href, method, mode, headers: new Headers(headers) } });
    if (!e.response) return { handled: false };
    const res = await e.response;
    await e.settled();
    return { handled: true, res };
  };
  w.keys = (name) => [...(w.stores.get(name)?.keys() || [])].sort();
  w.stored = async (name, path) => { const hit = w.stores.get(name)?.get(path); return hit === undefined ? null : (typeof hit === 'string' ? hit : hit.clone().text()); };
  return w;
}
// A worker that has installed and activated from the default network.
async function runningWorker(options) {
  const w = startWorker(options);
  await w.install();
  await w.activate();
  w.asked.length = 0;
  return w;
}

await test('service worker: install fetches every SHELL file under its version, stores it under its plain path — or installs nothing', async () => {
  const w = startWorker();
  await w.install();
  assert.deepEqual(w.keys(swVersion), [...swShell].sort(), 'this version\'s cache is exactly SHELL, under plain paths');
  assert.deepEqual(w.asked.map((r) => r.path).sort(), [...swShell].sort(), 'one request per file');
  for (const r of w.asked) {
    assert.equal(r.search, `?v=${swVersion}`, `${r.path} must be asked for under the version`);
    assert.equal(r.init.cache, 'no-cache');
    assert.equal(r.init.redirect, 'error', 'a shell file that redirects is not this app\'s');
  }
  assert.equal(await w.stored(swVersion, `${SW_APP}js/app.js`), `live ${SW_APP}js/app.js?v=${swVersion}`);
  assert.ok(w.skippedWaiting);
  // One file that is not there, or a cache that cannot be written: no install, and nothing half-stored.
  for (const [why, breakIt] of [
    ['a 404', (x) => { x.network = (url) => (url.pathname.endsWith('/js/astro.js') ? answer('gone', { status: 404 }) : undefined); }],
    ['a partial answer', (x) => { x.network = (url) => (url.pathname.endsWith('/js/astro.js') ? answer('half', { status: 206 }) : undefined); }],
    ['a network failure', (x) => { x.offline = true; }],
    ['a full disk', (x) => { x.failWrites = true; }]
  ]) {
    const x = startWorker();
    breakIt(x);
    await assert.rejects(x.install(), `${why} must fail the install`);
    assert.ok(!x.skippedWaiting, `${why}: the worker must not take over`);
    assert.deepEqual(x.keys(swVersion), [], `${why}: nothing may be stored`);
  }
});

await test('service worker: one strategy per request class, and everything else is left to the network', async () => {
  const w = await runningWorker();
  const handled = async (path, init) => (await w.request(path, init)).handled;
  // Shell files: this version's cache, no network.
  for (const f of ['js/app.js', 'css/style.css', 'data/tours.json', 'assets/icon-192.png', './']) {
    const r = await w.request(f);
    assert.ok(r.handled, f);
    assert.equal(await text(r.res), `live ${new URL(f, SW_ORIGIN + SW_APP).pathname}?v=${swVersion}`, `${f} must come from the installed copy`);
  }
  assert.deepEqual(w.asked, [], 'a warm load of the shell costs no network request');
  // The start page, under either name and with any query.
  for (const f of ['./', 'index.html', './?debug=1']) assert.ok(await handled(f, { mode: 'navigate' }), `navigation to ${f}`);
  // Runtime data.
  assert.ok(await handled('data/brightstars.json'));
  assert.ok(await handled('data/desi_web.bin'));
  // Not ours.
  for (const [what, path, init] of [
    ['another page', 'docs/', { mode: 'navigate' }],
    ['a shell file opened as a page', 'data/tours.json', { mode: 'navigate' }],
    ['a query string on a shell file', 'js/app.js?x=1'],
    ['a query string on a data file', 'data/brightstars.json?x=1'],
    ['a file that is neither shell nor data', 'README.md'],
    ['a look-alike folder', 'js/data/x.json'],
    ['media', 'assets/egg-crucified.mp3'],
    ['a Range request', 'data/desi_web.bin', { headers: { range: 'bytes=0-99' } }],
    ['a POST', 'data/brightstars.json', { method: 'POST' }],
    ['another origin', 'data/brightstars.json', { origin: 'https://tiles.example' }]
  ]) assert.ok(!(await handled(path, init)), `${what} must be left to the network`);
  assert.deepEqual(w.keys(swVersion), [...swShell].sort(), 'nothing is ever added to this version\'s cache');
  assert.deepEqual(w.keys('dsa-data'), [`${SW_APP}data/brightstars.json`, `${SW_APP}data/desi_web.bin`, `${SW_APP}data/desi_web.bin?dsa-checked`]);
});

await test('service worker: the start page is the network\'s when it is the app\'s and in time, else the installed one — and is never stored', async () => {
  const page = (body, init) => answer(body, { type: 'text/html; charset=utf-8', ...init });
  const installed = `live ${SW_APP}?v=${swVersion}`;
  const open = async (w, respond, path = './') => {
    w.asked.length = 0;
    w.network = respond;
    const r = await w.request(path, { mode: 'navigate' });
    return r.res.type === 'error' ? 'a network error' : (r.res.type === 'opaqueredirect' ? 'the redirect' : text(r.res));
  };
  const w = await runningWorker();
  assert.equal(await open(w, () => page('NEW PAGE')), 'NEW PAGE', 'a good page in time is shown');
  assert.deepEqual([w.asked[0].path, w.asked[0].search, w.asked[0].init.redirect, w.asked[0].init.cache],
    [SW_APP, `?v=${swVersion}`, 'manual', 'no-cache'], 'asked for under the version, redirects not followed');
  assert.equal(await open(w, () => page('NEW PAGE'), 'index.html?debug=1'), 'NEW PAGE');
  assert.equal(w.asked[0].path + w.asked[0].search, `${SW_APP}index.html?v=${swVersion}`);
  for (const [what, respond] of [
    ['a redirect (a captive portal)', () => opaqueRedirect()],
    ['a 503', () => page('<h1>503</h1>', { status: 503 })],
    ['a 404', () => page('<h1>404</h1>', { status: 404 })],
    ['a 200 that is not a page', () => answer('{}')],
    ['a network failure', () => { throw new TypeError('Failed to fetch'); }]
  ]) assert.equal(await open(w, respond), installed, `${what} must give way to the installed page`);
  // A network slower than the timer: the installed page, and the request is dropped.
  w.asked.length = 0;
  w.network = () => new Promise(() => {});
  const slow = w.request('./', { mode: 'navigate' });
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  w.timers.at(-1)();
  assert.equal(await text((await slow).res), installed, 'a slow network gives way to the installed page');
  assert.ok(w.asked[0].init.signal.aborted, 'the request nobody is waiting for is aborted');
  assert.equal(await w.stored(swVersion, SW_APP), installed, 'no navigation ever rewrites the installed page');
  // No installed page (its cache was lost): the network's answer, whatever it is.
  w.stores.get(swVersion).delete(SW_APP);
  assert.equal(await open(w, () => opaqueRedirect()), 'the redirect', 'the browser is left to follow it');
  assert.equal(await open(w, () => page('<h1>503</h1>', { status: 503 })), '<h1>503</h1>');
  assert.equal(await open(w, () => { throw new TypeError('Failed to fetch'); }), 'a network error');
  assert.equal(await open(w, () => page('NEW PAGE')), 'NEW PAGE');
  assert.deepEqual(w.keys(swVersion).includes(SW_APP), false, 'and still nothing is stored');
});

await test('service worker: activation keeps SHELL paths out of the data cache, adopts older runtime data, and clears only its own old caches', async () => {
  const D = `${SW_APP}data/`;
  const w = startWorker({ stores: {
    // A version from before the data cache existed kept everything here.
    'dsa-shell-v100': {
      [SW_APP]: 'old page', [`${SW_APP}js/app.js`]: 'old code',
      [`${D}tours.json`]: 'old tours', [`${D}brightstars.json`]: 'old stars', [`${D}desi_web.bin`]: 'old map',
      [`${D}ngc_full.json?x=1`]: 'a query'
    },
    // A bundled file's old copy, and runtime data already here.
    'dsa-data': { [`${D}tours.json`]: 'older tours', [`${D}brightstars.json`]: 'newer stars', [`${D}desi_web.bin?dsa-checked`]: '5' },
    'sibling-project-v3': { '/other/index.html': 'theirs' }
  } });
  await w.install();
  await w.activate();
  assert.ok(w.claimed);
  assert.deepEqual([...w.stores.keys()].sort(), ['dsa-data', swVersion, 'sibling-project-v3'].sort(), 'only this app\'s outdated shell caches go');
  assert.deepEqual(w.keys('dsa-data'), [`${D}brightstars.json`, `${D}desi_web.bin`, `${D}desi_web.bin?dsa-checked`],
    'bundled data is deleted, runtime data adopted, queries and code left behind');
  assert.equal(await w.stored('dsa-data', `${D}brightstars.json`), 'newer stars', 'a copy already in the data cache wins over an older one');
  assert.equal(await w.stored('dsa-data', `${D}desi_web.bin`), 'old map');
  const tours = await w.request('data/tours.json');
  assert.equal(await text(tours.res), `live ${D}tours.json?v=${swVersion}`, 'new code gets the tours.json it was released with');
  // Storage trouble during the tidy-up must not stop the takeover.
  const x = startWorker({ stores: { 'dsa-shell-v100': { [`${D}brightstars.json`]: 'old stars' } } });
  await x.install();
  x.failReads = true;
  x.failWrites = 'dsa-data';
  await x.activate();
  assert.ok(x.claimed && !x.stores.has('dsa-shell-v100'), 'activation completes regardless');
});

await test('service worker: runtime data is served stale and refreshed behind, and only a whole, direct answer is kept', async () => {
  const P = `${SW_APP}data/brightstars.json`;
  const w = await runningWorker();
  const get = async (respond) => { w.asked.length = 0; w.network = respond; return w.request('data/brightstars.json'); };
  // Nothing cached: the network's answer, kept for next time.
  assert.equal(await text((await get(() => answer('stars v1'))).res), 'stars v1');
  assert.equal(w.asked[0].init.cache, 'no-cache');
  assert.equal(await w.stored('dsa-data', P), 'stars v1');
  // Cached: that copy now, the fresh one for next time.
  assert.equal(await text((await get(() => answer('stars v2'))).res), 'stars v1');
  assert.equal(await w.stored('dsa-data', P), 'stars v2');
  // Never kept: an error page, partial content, a redirect's destination. The cached copy stays.
  for (const [what, respond] of [
    ['a 404', () => answer('<h1>404</h1>', { status: 404 })],
    ['a 503', () => answer('<h1>503</h1>', { status: 503 })],
    ['partial content', () => answer('sta', { status: 206 })],
    ['a redirected answer', () => answer('<p>Wi-Fi login</p>', { redirected: true })],
    ['a network failure', () => { throw new TypeError('Failed to fetch'); }]
  ]) {
    assert.equal(await text((await get(respond)).res), 'stars v2', `${what}: the cached copy still answers`);
    assert.equal(await w.stored('dsa-data', P), 'stars v2', `${what} must not replace the cached copy`);
  }
  // With no copy, the page sees what the network said, and nothing is kept.
  w.stores.get('dsa-data').delete(P);
  assert.equal((await get(() => answer('<h1>404</h1>', { status: 404 }))).res.status, 404);
  assert.equal((await get(() => answer('sta', { status: 206 }))).res.status, 206);
  await assert.rejects(get(() => { throw new TypeError('Failed to fetch'); }), 'offline with no copy is a network error');
  assert.equal(await w.stored('dsa-data', P), null);
});

await test('service worker: the large file is downloaded once, revalidated at most daily, and stamped only when stored whole', async () => {
  const P = `${SW_APP}data/desi_web.bin`;
  const DAY = 24 * 3600 * 1000;
  const w = await runningWorker();
  const get = async (respond) => { w.asked.length = 0; w.network = respond; return text((await w.request('data/desi_web.bin')).res); };
  assert.equal(await get(() => answer('map v1', { headers: { etag: '"1"' } })), 'map v1');
  assert.deepEqual([w.asked[0].init.cache, w.asked[0].init.headers], ['no-store', {}], 'the first download is unconditional');
  assert.equal(await w.stored('dsa-data', `${P}?dsa-checked`), String(w.now));
  // Within a day: the copy, and no request at all.
  w.now += DAY - 1000;
  assert.equal(await get(() => answer('map v2')), 'map v1');
  assert.deepEqual(w.asked, []);
  // A day on: the copy at once, one conditional request behind it; a 304 makes it fresh again.
  w.now += 2000;
  assert.equal(await get(() => answer(null, { status: 304 })), 'map v1');
  assert.deepEqual(w.asked.map((r) => r.init.headers), [{ 'If-None-Match': '"1"' }]);
  assert.equal(await get(() => answer('map v2')), 'map v1');
  assert.deepEqual(w.asked, [], 'after a 304 the copy counts as fresh');
  // A changed file replaces the copy behind the response.
  w.now += DAY + 1;
  assert.equal(await get(() => answer('map v2', { headers: { etag: '"2"' } })), 'map v1');
  assert.equal(await w.stored('dsa-data', P), 'map v2');
  // An error or a failure while revalidating keeps the copy, and is asked again next time.
  w.now += DAY + 1;
  for (const respond of [() => answer('<h1>503</h1>', { status: 503 }), () => { throw new TypeError('Failed to fetch'); }]) {
    assert.equal(await get(respond), 'map v2');
    assert.equal(w.asked.length, 1);
    assert.equal(await w.stored('dsa-data', P), 'map v2');
  }
  // A full disk: the download still reaches the page; with no copy stored there is no stamp, so the next use downloads again.
  w.stores.get('dsa-data').clear();
  w.failWrites = 'dsa-data';
  assert.equal(await get(() => answer('map v3')), 'map v3', 'a cache write that fails must not fail the download');
  assert.deepEqual(w.keys('dsa-data'), []);
  w.failWrites = null;
  assert.equal(await get(() => answer('map v3')), 'map v3');
  assert.deepEqual(w.keys('dsa-data'), [P, `${P}?dsa-checked`]);
});

await test('service worker: cache storage that fails never fails a response the network can give', async () => {
  const w = await runningWorker();
  w.failReads = true;
  w.failWrites = true;
  w.network = (url) => answer(`network ${url.pathname}`, { type: url.pathname.endsWith('/') ? 'text/html' : 'text/javascript' });
  assert.equal(await text((await w.request('./', { mode: 'navigate' })).res), `network ${SW_APP}`);
  for (const f of ['js/app.js', 'data/tours.json', 'data/brightstars.json', 'data/desi_web.bin']) {
    assert.equal(await text((await w.request(f)).res), `network ${SW_APP}${f}`, `${f} must fall back to the network`);
  }
  // Even the start page when the network is too slow to beat the timer: with no readable cache, it is waited for.
  let arrive;
  w.network = () => new Promise((resolve) => { arrive = () => resolve(answer('LATE PAGE', { type: 'text/html' })); });
  const slow = w.request('./', { mode: 'navigate' });
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  w.timers.at(-1)();
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  arrive();
  assert.equal(await text((await slow).res), 'LATE PAGE');
});

// ------------------------------------------- catalogue mirror failover ---

await test('services table: every mirror is https, CDS stays as a fallback, CfA first where verified', async () => {
  const { SERVICES, SIMBAD_PAGE_URL, tapQueryUrl, serviceCredit } = await import('../js/services.js');
  for (const [key, svc] of Object.entries(SERVICES)) {
    assert.ok(svc.label && svc.mirrors.length > 0, `${key} needs a label and at least one mirror`);
    for (const m of svc.mirrors) {
      assert.equal(new URL(m.url).protocol, 'https:', `${key}: ${m.url} must be https`);
      assert.ok(m.name, `${key}: ${m.url} needs a credit name`);
    }
  }
  assert.match(SERVICES.simbadTap.mirrors[0].url, /harvard\.edu/, 'SIMBAD: the CfA mirror answers; CDS 404s');
  assert.ok(SERVICES.simbadTap.mirrors.some((m) => /cds\.unistra\.fr/.test(m.url)), 'SIMBAD keeps CDS as a fallback');
  assert.match(SERVICES.sesame.mirrors[0].url, /harvard\.edu.*\?$/, 'Sesame: CfA first, ending in ?');
  assert.ok(SERVICES.sesame.mirrors.every((m) => m.url.endsWith('?')), 'Sesame bases take the name appended');
  assert.match(SIMBAD_PAGE_URL, /^https:\/\/simbad\.harvard\.edu\//);
  assert.equal(tapQueryUrl('https://x/sync', "SELECT 'a b'"),
    "https://x/sync?request=doQuery&lang=adql&format=json&query=SELECT%20'a%20b'");
  assert.equal(serviceCredit('simbadTap', SERVICES.simbadTap.mirrors[0]), 'SIMBAD (CfA mirror)');
  // The service worker must precache the new module (offline boot).
  const { readFileSync } = await import('node:fs');
  assert.ok(readFileSync(new URL('../sw.js', import.meta.url), 'utf8').includes("'js/services.js'"),
    'sw.js SHELL must list js/services.js');
});

await test('fetchFromMirrors: which failures move on, 400 does not, sticky winner, unparseable 200', async () => {
  const { fetchFromMirrors, resetMirrorState, mirrorOrder } = await import('../js/net.js');
  const { SERVICES, parseTapJson } = await import('../js/services.js');
  const [cfa, cds] = SERVICES.simbadTap.mirrors.map((m) => m.url);
  const TAP_OK = JSON.stringify({ metadata: [{ name: 'main_id' }], data: [['M 31']] });
  // A scripted fetch: per base URL, what that server does.
  const stub = (script) => {
    const calls = [];
    const fn = async (url, init) => {
      calls.push(url);
      const r = script[url.startsWith(cfa) ? cfa : cds];
      if (r === 'network') throw new TypeError('Failed to fetch');
      if (r === 'hang') {
        return new Promise((resolve, reject) => init.signal.addEventListener('abort',
          () => reject(new DOMException('The operation was aborted.', 'AbortError'))));
      }
      return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => r.body ?? '' };
    };
    fn.calls = calls;
    return fn;
  };
  const go = (fetchImpl, extra = {}) =>
    fetchFromMirrors('simbadTap', (b) => `${b}?q`, { parse: parseTapJson, fetchImpl, ...extra });

  for (const failure of [{ status: 404 }, { status: 429 }, { status: 500 }, { status: 503 }, 'network',
    { status: 200, body: '<html>Down for maintenance</html>' }]) {
    resetMirrorState();
    const f = stub({ [cfa]: failure, [cds]: { status: 200, body: TAP_OK } });
    const r = await go(f);
    assert.equal(r.mirror.url, cds, `${JSON.stringify(failure)} on the first mirror must fail over`);
    assert.equal(r.host, new URL(cds).host);
    assert.deepEqual(r.data.data, [['M 31']]);
    assert.equal(f.calls.length, 2, 'one attempt per mirror: no same-host retry');
  }

  // 400: the query itself is wrong — every mirror would reject it.
  resetMirrorState();
  let f = stub({ [cfa]: { status: 400 }, [cds]: { status: 200, body: TAP_OK } });
  await assert.rejects(go(f), (e) => e.status === 400 && e.kind === 'rejected');
  assert.equal(f.calls.length, 1, 'a 400 must not be retried on another mirror');

  // Sticky: the mirror that answered is asked FIRST next time.
  resetMirrorState();
  f = stub({ [cfa]: { status: 404 }, [cds]: { status: 200, body: TAP_OK } });
  await go(f);
  assert.deepEqual(mirrorOrder('simbadTap').map((m) => m.url), [cds, cfa]);
  f = stub({ [cfa]: { status: 200, body: TAP_OK }, [cds]: { status: 200, body: TAP_OK } });
  assert.equal((await go(f)).mirror.url, cds, 'the last winner is asked first');
  assert.equal(f.calls.length, 1);

  // pin: only that mirror, and it does not move the sticky choice.
  resetMirrorState();
  f = stub({ [cfa]: { status: 200, body: TAP_OK }, [cds]: { status: 404 } });
  await assert.rejects(go(f, { pin: cds }), (e) => e.kind === 'unreachable');
  assert.equal(f.calls.length, 1);
  assert.equal(mirrorOrder('simbadTap')[0].url, cfa);

  // A hung mirror times out and fails over.
  resetMirrorState();
  f = stub({ [cfa]: 'hang', [cds]: { status: 200, body: TAP_OK } });
  assert.equal((await go(f, { timeoutMs: 50 })).mirror.url, cds);

  // Everything down: one error, marked unreachable, naming the service.
  resetMirrorState();
  f = stub({ [cfa]: { status: 503 }, [cds]: 'network' });
  await assert.rejects(go(f), (e) => e.kind === 'unreachable' && /SIMBAD is unreachable/.test(e.message));
  resetMirrorState();
});

await test('health check: verdicts from canned responses (OK / OUTAGE / DRIFT / hard gates)', async () => {
  const hc = await import('./health-check.mjs');
  const ok = { status: 200, cors: '*', shapeOk: true };
  const noCors = { status: 200, cors: null, shapeOk: true };
  const notFound = { status: 404, cors: null, shapeOk: false };
  const dead = { status: 0, cors: null, shapeOk: false, error: 'ETIMEDOUT' };
  const wrongShape = { status: 200, cors: '*', shapeOk: false, note: 'columns missing [otype]' };
  const maintenance = { status: 200, cors: '*', shapeOk: false, note: 'not JSON' };

  // One live mirror is enough; the dead CDS host is just noted.
  let v = hc.serviceVerdict([{ host: 'simbad.harvard.edu', query: ok }, { host: 'simbad.cds.unistra.fr', query: notFound }]);
  assert.equal(v.verdict, 'OK');
  assert.match(v.detail, /served by simbad\.harvard\.edu/);
  // Down everywhere, canary included — an upstream 404 is an OUTAGE, not drift.
  v = hc.serviceVerdict([{ host: 'a', query: notFound, canary: notFound }, { host: 'b', query: dead, canary: dead }]);
  assert.equal(v.verdict, 'OUTAGE');
  // The canary answers but our query no longer fits: DRIFT.
  v = hc.serviceVerdict([{ host: 'a', query: wrongShape, canary: ok }, { host: 'b', query: dead, canary: dead }]);
  assert.equal(v.verdict, 'DRIFT');
  // CORS gone everywhere: the browser can't use it — drift, not an outage…
  assert.equal(hc.serviceVerdict([{ host: 'a', query: noCors, canary: noCors }]).verdict, 'DRIFT');
  // …but a server-side pipeline doesn't need CORS.
  assert.equal(hc.serviceVerdict([{ host: 'a', query: noCors }], { cors: false }).verdict, 'OK');
  // A maintenance page on query AND canary is an outage.
  assert.equal(hc.serviceVerdict([{ host: 'a', query: maintenance, canary: maintenance }]).verdict, 'OUTAGE');

  // Rail bands: hard gate; down to the last of several mirrors = DEGRADED.
  assert.equal(hc.bandVerdict('DSS2', [{ host: 'a', ok: false, note: 'x' }, { host: 'b', ok: false, note: 'y' }]).verdict, 'FAIL');
  assert.equal(hc.bandVerdict('DSS2', [{ host: 'a', ok: true }, { host: 'b', ok: false, note: 'y' }]).verdict, 'DEGRADED');
  assert.equal(hc.bandVerdict('2MASS', [{ host: 'a', ok: true }]).verdict, 'OK');
  assert.equal(hc.bandVerdict('DSS2', [{ host: 'a', ok: true }, { host: 'b', ok: true }]).verdict, 'OK');

  // Photos: a 404 is a hard failure; rate limits and 5xx are an outage.
  assert.equal(hc.photoVerdict([{ file: 'a', status: 200 }, { file: 'b', status: 404 }]).verdict, 'FAIL');
  assert.equal(hc.photoVerdict([{ file: 'a', status: 200 }, { file: 'b', status: 429 }]).verdict, 'OUTAGE');
  assert.equal(hc.photoVerdict([{ file: 'a', status: 200 }]).verdict, 'OK');

  // Only red verdicts fail the job; outages and degraded bands are warnings.
  const results = [
    { name: 'x', verdict: 'OK', detail: '' }, { name: 'y', verdict: 'OUTAGE', detail: 'down' },
    { name: 'z', verdict: 'DEGRADED', detail: 'last mirror' }, { name: 'i', verdict: 'INFO', detail: '' }
  ];
  assert.equal(hc.finalExitCode(results), 0);
  assert.equal(hc.finalExitCode([...results, { name: 'd', verdict: 'DRIFT', detail: '' }]), 1);
  assert.equal(hc.finalExitCode([...results, { name: 'f', verdict: 'FAIL', detail: '' }]), 1);
  assert.equal(hc.annotation(results[1]), '::warning title=OUTAGE::y: down');
  assert.match(hc.annotation({ name: 'd', verdict: 'DRIFT', detail: 'q' }), /^::error title=DRIFT::/);
  assert.equal(hc.annotation(results[0]), null);
  const table = hc.summaryTable([...results, { name: 'p|q', verdict: 'DRIFT', detail: 'a\nb' }]);
  assert.ok(table.includes('| Check | Verdict | Detail |'));
  assert.ok(table.includes('| p\\|q | ❌ DRIFT | a b |'), table);
});

await test('health check: gatherService probes the real query, canaries only on failure', async () => {
  const hc = await import('./health-check.mjs');
  const { SERVICES } = await import('../js/services.js');
  const TAP = (cols) => JSON.stringify({ metadata: cols.map((name) => ({ name })), data: [cols.map(() => 1)] });
  const bases = SERVICES.simbadTap.mirrors.map((m) => m.url);
  const seen = [];
  // CfA answers the canary but the real query lost a column (drift); CDS 404s.
  const fakeProbe = async (url) => {
    seen.push(url);
    if (url.startsWith(bases[1])) return { status: 404, cors: null, body: 'nope' };
    return { status: 200, cors: '*', body: url.endsWith('canary') ? TAP(['main_id']) : TAP(['main_id', 'ra', 'dec']) };
  };
  const canary = Object.assign((b) => `${b}?canary`, { shape: hc.tapShape(['main_id']) });
  const drift = await hc.gatherService({
    mirrors: bases, canary,
    query: (b, p) => hc.step(`${b}?galaxies`, hc.tapShape(['main_id', 'otype', 'ra', 'dec']), p)
  }, fakeProbe);
  assert.equal(seen.length, 4, 'the query on both mirrors, then a canary on both');
  const v = hc.serviceVerdict(drift);
  assert.equal(v.verdict, 'DRIFT');
  assert.match(v.detail, /otype/);
  // Healthy: no canary requests at all.
  seen.length = 0;
  const good = await hc.gatherService({
    mirrors: bases, canary, query: (b, p) => hc.step(`${b}?x`, hc.tapShape(['main_id']), p)
  }, fakeProbe);
  assert.equal(seen.length, 2);
  assert.equal(hc.serviceVerdict(good).verdict, 'OK');
  // The Gaia check must demand a CATALOGUE descriptor, not any HiPS.
  assert.equal(hc.hipsCatalogShape('hips_tile_format = png\ndataproduct_type = image').ok, false);
  assert.equal(hc.hipsCatalogShape('dataproduct_type = catalog\nhips_order = 10').ok, true);
});

await test('health check: HEALPix tile maths — NESTED round trip, known faces, frames, in-coverage tile', async () => {
  const hc = await import('./health-check.mjs');
  // Every pixel centre maps back to its own pixel, orders 0–6.
  for (let order = 0; order <= 6; order++) {
    const n = 12 * 4 ** order;
    for (let p = 0; p < n; p++) {
      const { theta, phi } = hc.pix2angNest(order, p);
      assert.equal(hc.ang2pixNest(order, theta, phi), p, `order ${order} pixel ${p}`);
    }
  }
  // The twelve base faces where the scheme puts them: 0–3 round the north
  // pole (face k spans longitudes k·90°…k·90°+90°), 4–7 on the equator
  // (face 4 centred on longitude 0), 8–11 round the south pole.
  for (let k = 0; k < 4; k++) {
    assert.equal(hc.ang2pixNest(0, 0.1, (k * 90 + 45) * D2R), k);
    assert.equal(hc.ang2pixNest(0, Math.PI / 2, k * 90 * D2R + 0.01), 4 + k);
    assert.equal(hc.ang2pixNest(0, Math.PI - 0.1, (k * 90 + 45) * D2R), 8 + k);
  }
  // Not circular: any position lies within one pixel of the centre of the
  // pixel it is assigned (pixel size at order 3 ≈ 7.3°), at random points.
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 2000; i++) {
    const ra = rnd() * 360, dec = Math.asin(2 * rnd() - 1) * R2D;
    const p = hc.ang2pixNest(3, (90 - dec) * D2R, ra * D2R);
    const c = hc.pix2angNest(3, p);
    const sep = angularSepDeg(raDecToVec(ra, dec), raDecToVec(c.phi * R2D, 90 - c.theta * R2D));
    assert.ok(sep < 7.4, `(${ra.toFixed(2)}, ${dec.toFixed(2)}) is ${sep.toFixed(2)}° from its pixel's centre`);
  }
  // Galactic frame: Sgr A* sits at the galactic centre, the NGP at b = 90°.
  const sgr = hc.equatorialToGalactic(266.41683, -29.007811);
  nearAngle(sgr.l, 359.944, 0.01, 'Sgr A* l');
  near(sgr.b, -0.046, 0.01, 'Sgr A* b');
  near(hc.equatorialToGalactic(192.85948, 27.12825).b, 90, 0.01, 'NGP b');
  // The probe tile: the band's own frame, format and order range.
  assert.equal(hc.probeTilePath('hips_order = 9\nhips_frame = equatorial\nhips_tile_format = jpeg'), 'Norder3/Dir0/Npix172.jpg');
  assert.match(hc.probeTilePath('hips_order = 11\nhips_frame = galactic\nhips_tile_format = png jpeg'), /^Norder3\/Dir0\/Npix\d+\.png$/);
  assert.match(hc.probeTilePath('hips_order = 2\nhips_tile_format = jpeg'), /^Norder2\//, 'never deeper than the HiPS goes');
  assert.match(hc.probeTilePath('hips_order = 9\nhips_order_min = 4\nhips_tile_format = jpeg'), /^Norder4\//, 'never shallower either');
  const deep = hc.probeTilePath('hips_order = 12\nhips_order_min = 6\nhips_tile_format = jpeg');
  const deepPix = Number(/Npix(\d+)/.exec(deep)[1]);
  assert.equal(deep, `Norder6/Dir${Math.floor(deepPix / 10000) * 10000}/Npix${deepPix}.jpg`, 'Dir is the pixel index rounded down to 10 000');
  // M51 (the probe position) is in the northern sky, inside SDSS, Pan-STARRS
  // and the DESI Legacy Surveys' footprint; the old fixed Npix0 was not.
  const m51 = hc.ang2pixNest(3, (90 - 47.1952) * D2R, 202.4696 * D2R);
  assert.notEqual(m51, 0);
});

await test('health check: a CDS-only band with no live mirror is an outage, a multi-host band a failure', async () => {
  const hc = await import('./health-check.mjs');
  const down = [{ host: 'alasky.cds.unistra.fr', ok: false, note: 'descriptor 404' }];
  // CDS not serving a band only CDS hosts: nothing here can fix it.
  assert.equal(hc.bandVerdict('unWISE', down, { cdsOnly: true }).verdict, 'OUTAGE');
  assert.equal(hc.finalExitCode([{ name: 'u', ...hc.bandVerdict('unWISE', down, { cdsOnly: true }) }]), 0);
  // CDS serves the descriptor but the tile fails: our path or data no longer fits.
  assert.equal(hc.bandVerdict('unWISE', [{ host: 'alasky.cds.unistra.fr', ok: false, served: true, note: 'tile 404' }], { cdsOnly: true }).verdict, 'FAIL');
  // Several hosts and none live: still a hard failure.
  assert.equal(hc.bandVerdict('DSS2', [{ host: 'a', ok: false, note: 'x' }, { host: 'b', ok: false, note: 'y' }]).verdict, 'FAIL');
  // A single non-CDS host down: a failure (another mirror can be found).
  assert.equal(hc.bandVerdict('Pan-STARRS', [{ host: 'mast', ok: false, note: 'x' }]).verdict, 'FAIL');
  assert.equal(hc.bandVerdict('SPHEREx', [{ host: 'alasky', ok: true }], { cdsOnly: true }).verdict, 'OK');
  // The flag comes from the survey table: exactly the three CDS-only bands.
  const { SURVEYS } = await import('../js/surveys.js');
  assert.deepEqual(SURVEYS.filter((sv) => sv.cdsOnly).map((sv) => sv.name), ['DESI LS', 'SPHEREx', 'unWISE']);
  const src = readFileSync(new URL('./health-check.mjs', import.meta.url), 'utf8');
  assert.ok(!/Fermi|NVSS/.test(src), 'the health check still names a band that left the rail');
  assert.ok(!/\/Norder3\/Dir0\/Npix0\.\$\{/.test(src), 'the fixed out-of-coverage tile probe is back');
});

await test('about panel: the imagery credits and band text match the survey table', async () => {
  const { SURVEYS } = await import('../js/surveys.js');
  const ui = readFileSync(new URL('../js/ui.js', import.meta.url), 'utf8');
  const about = ui.slice(ui.indexOf('<h3>Imagery &amp; sky rendering</h3>'), ui.indexOf('<h3>Catalogs</h3>'));
  assert.ok(about.length > 200, 'imagery section not found');
  for (const sv of SURVEYS) assert.ok(about.includes(sv.name), `${sv.name} missing from the imagery credits`);
  assert.match(about, /nine bands, from visible light to infrared/);
  assert.ok(SURVEYS.length === 9, 'update "nine bands" in js/ui.js');
  assert.match(about, /DESI Legacy Surveys, SPHEREx and unWISE are served by CDS in Strasbourg alone/);
  assert.match(about, /SPHEREx<\/strong> &mdash; NASA\/JPL-Caltech\/IPAC/);
  assert.match(about, /unWISE<\/strong> &mdash; NASA\/IPAC, reprocessing by D\. Lang, A\. Meisner and D\. Schlegel/);
  // No user-visible text may name a band that left the rail.
  const files = ['index.html', ...readdirSync(new URL('../js/', import.meta.url)).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`)];
  for (const f of files) {
    const text = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');   // comments are not user-visible
    if (f === 'js/bootband.js') continue;   // legacy survey IDs for old saved prefs, never shown
    assert.ok(!/\b(Fermi|NVSS)\b|gamma[- ]ray|\bradio (survey|band|HiPS)/i.test(text), `${f} still names a removed band in user-visible text`);
  }
});

await test('service worker: runtime data lives outside the versioned shell cache', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const data = /const DATA_CACHE = '([^']+)'/.exec(sw)?.[1];
  assert.ok(data, 'DATA_CACHE missing');
  assert.ok(data.startsWith('dsa-') && !data.startsWith('dsa-shell-'),
    `${data}: must carry the app's own prefix but not the versioned one activation clears`);
  assert.match(sw, /k\.startsWith\('dsa-shell-'\) && k !== VERSION/, 'activation must still clear only old shell caches');
  const nav = Number(/const NAV_TIMEOUT_MS = (\d+)/.exec(sw)?.[1]);
  assert.ok(nav >= 1500 && nav <= 4000, `navigation timeout ${nav} ms`);
  // The page's reset must clear the data cache too.
  assert.ok(readFileSync(new URL('../js/bootbar.js', import.meta.url), 'utf8').includes(`k === '${data}'`), 'bootbar reset must clear the data cache');
});

await test('boot graph: modulepreload hints match the static module graph; the satellite library stays lazy', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const norm = (base, rel) => new URL(rel, `https://x/${base}`).pathname.slice(1);
  const deps = (f) => [...read(f).matchAll(/^\s*(?:import|export)\s[^;]*?from\s*['"](\.[^'"]+)['"]|^\s*import\s*['"](\.[^'"]+)['"]/gm)]
    .map((m) => norm(f, m[1] || m[2]));
  const seen = new Set(['js/app.js']);
  const queue = ['js/app.js'];
  while (queue.length) for (const d of deps(queue.shift())) if (!seen.has(d)) { seen.add(d); queue.push(d); }
  seen.delete('js/app.js');
  const html = read('index.html');
  const head = html.slice(0, html.indexOf('</head>'));
  const hints = [...head.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)].map((m) => m[1]);
  // The 2.4 MB engine first: it is the long pole of a cold start.
  assert.equal(hints[0], 'js/vendor/aladin/aladin.js', 'the engine must be the first hint');
  assert.equal(new Set(hints).size, hints.length, 'duplicate modulepreload hints');
  const missing = [...seen].filter((f) => !hints.includes(f));
  const extra = hints.slice(1).filter((f) => !seen.has(f));
  assert.deepEqual(missing, [], `boot modules without a modulepreload hint in index.html: ${missing.join(', ')}`);
  assert.deepEqual(extra, [], `modulepreload hints for modules the boot graph no longer loads: ${extra.join(', ')}`);
  const sw = read('sw.js');
  for (const h of hints) assert.ok(sw.includes(`'${h}'`), `${h} is preloaded but not in the service worker's SHELL`);
  // The ISS (and its 16-file satellite library) loads only when the Solar
  // System layer is switched on.
  assert.ok(!seen.has('js/iss.js'), 'js/iss.js is back in the static boot graph');
  assert.ok(![...seen].some((f) => f.startsWith('js/vendor/satellite/')), 'the satellite library is back in the boot graph');
});

await test('observer: a refused or failed fix keeps the GeolocationPositionError code', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    for (const [code, message] of [[1, 'User denied Geolocation'], [3, 'Timeout expired']]) {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { geolocation: { getCurrentPosition: (ok, fail) => fail({ code, message }) } }
      });
      const obsMod = await import(`../js/observer.js?fail=${code}`);
      await assert.rejects(obsMod.requestObserver(), (e) => e instanceof Error && e.code === code && e.message === message);
    }
  } finally {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved);
    else delete globalThis.navigator;
  }
});

// ------------------------------------------- review B (v118) follow-ups ---

const repoFile = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const appSources = () => ['index.html', ...readdirSync(new URL('../js/', import.meta.url))
  .filter((f) => f.endsWith('.js')).map((f) => `js/${f}`)];
// Text a user can read: comments removed (HTML comments, JS block comments
// and whole-line // comments), everything else kept.
const userText = (f) => {
  let s = repoFile(f).replace(/<!--[\s\S]*?-->/g, '');
  if (f.endsWith('.js')) s = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return s;
};

await test('privacy: no user-visible text claims the location never leaves the device', async () => {
  // Sky Now centres the view on the zenith, and the view centre goes to
  // catalogue services and into shared links: the location (rounded to
  // ~11 km) DOES leave the device that way. Any wording that says it never
  // does is false.
  const FALSE_CLAIMS = [
    /never\s+leaves?\b/i,
    /(?:stays?|remains?|kept|used)\s+(?:only\s+)?on\s+(?:this|the|your)\s+device(?!\s+before)/i,
    /on\s+this\s+device\s+only/i,
    /never\s+(?:sent|shared|transmitted|uploaded)\s+anywhere/i,
    /\bnot\s+sent\s+anywhere/i,
    /approximate\s+latitude/i
  ];
  const hits = [];
  for (const f of appSources()) {
    const text = userText(f);
    for (const re of FALSE_CLAIMS) {
      const m = re.exec(text);
      if (m) hits.push(`${f}: "${text.slice(Math.max(0, m.index - 40), m.index + 60).replace(/\s+/g, ' ')}"`);
    }
  }
  assert.deepEqual(hits, [], `false location-privacy claims:\n  ${hits.join('\n  ')}`);
  // One sentence, said the same way everywhere it is short.
  const { LOCATION_PRIVACY_NOTE } = await import('../js/observer.js');
  assert.ok(typeof LOCATION_PRIVACY_NOTE === 'string' && /11\s*km/.test(LOCATION_PRIVACY_NOTE) &&
    /Sky Now/.test(LOCATION_PRIVACY_NOTE) && /shared links/.test(LOCATION_PRIVACY_NOTE),
  'js/observer.js must export the one short privacy sentence (rounding, Sky Now, links)');
  const card = /<div id="loc-card"[\s\S]*?<\/div>\s*<div class="loc-actions">/.exec(repoFile('index.html'))?.[0] || '';
  assert.ok(card.replace(/\s+/g, ' ').includes(LOCATION_PRIVACY_NOTE.replace(/\s+/g, ' ')),
    'the location consent card must carry LOCATION_PRIVACY_NOTE verbatim');
  for (const f of ['js/guide.js', 'js/skynow.js', 'js/layersdock.js']) {
    assert.ok(/\bLOCATION_PRIVACY_NOTE\b/.test(repoFile(f)), `${f} must use LOCATION_PRIVACY_NOTE, not its own wording`);
  }
  const about = userText('js/ui.js');
  assert.ok(/approximate location/.test(about) && /11&nbsp;km|11 km/.test(about),
    'About must say the view centre can reveal your approximate location');
});

await test('search: a local name wins only when it cannot be a truncated designation', async () => {
  // The suggestion index reads the bundled data files through fetch().
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const body = readFileSync(new URL(`../${url}`, import.meta.url), 'utf8');
    return { ok: true, status: 200, text: async () => body };
  };
  try {
    const { findLocalMatch } = await import('../js/suggest.js');
    const name = async (q) => (await findLocalMatch(q))?.name ?? null;
    // Catalogue numbers that merely START another designation go to the
    // network resolver.
    for (const q of ['NGC 1', 'NGC 2', 'IC 1', 'ngc1', 'M3 ', 'HD 1', 'Sirius', 'Andromeda II', 'Cyg', 'Alpha', 'Cen']) {
      const got = await name(q);
      assert.ok(got === null || got.toLowerCase().replace(/\s+/g, '') === q.trim().toLowerCase().replace(/\s+/g, ''),
        `"${q}" must not resolve locally to "${got}" (it would hijack the network resolver)`);
    }
    // These must resolve locally (no network).
    const m31 = await name('M31');
    assert.ok(m31, 'M31 resolves locally');
    for (const q of ['M 31', 'm31', 'Andromeda', 'andromeda galaxy', 'NGC 224', 'NGC224', 'ngc  224']) {
      assert.equal(await name(q), m31, `"${q}" must resolve locally to ${m31}`);
    }
    assert.match(await name('Ring Nebula') || '', /Ring Nebula/);
    assert.match(await name('ring') || '', /Ring Nebula/, 'a whole leading word of a descriptive name still resolves');
    assert.equal(await name('M3'), 'M3', '"M3" is M3, never M31');
    assert.match(await name('Crab') || '', /Crab Nebula/, 'a proper name without its type word resolves');
    assert.equal(await name('Pleiades cluster'), 'Pleiades', 'and with a type word the name lacks');
    // Case and accents do not matter.
    assert.equal(await name('ANDROMEDA'), m31);
    assert.equal(await name('Andrómeda'), m31);
  } finally {
    globalThis.fetch = savedFetch;
  }
});

await test('net: every failure carries a kind callers can word plainly; unknown keys are not TypeErrors', async () => {
  const { fetchFromMirrors, fetchText, resetMirrorState } = await import('../js/net.js');
  const { SERVICES } = await import('../js/services.js');
  resetMirrorState();
  const reply = (status, body = '') => async () => ({ ok: status >= 200 && status < 300, status, text: async () => body });
  const kindOf = async (p) => { try { await p; return 'none'; } catch (e) { return e.kind; } };
  assert.equal(await kindOf(fetchFromMirrors('simbadTap', (b) => b, { fetchImpl: reply(400) })), 'rejected', 'HTTP 400: the service refused the query');
  assert.equal(await kindOf(fetchFromMirrors('simbadTap', (b) => b, { fetchImpl: reply(503) })), 'unreachable');
  assert.equal(await kindOf(fetchFromMirrors('simbadTap', (b) => b, { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } })), 'unreachable');
  assert.equal(await kindOf(fetchFromMirrors('simbadTap', (b) => b, { fetchImpl: reply(200, 'x'), parse: () => { throw new Error('no'); } })), 'unreachable');
  for (const opts of [{}, { pin: 'https://nowhere.example/' }]) {
    let err = null;
    try { await fetchFromMirrors('noSuchService', (b) => b, { ...opts, fetchImpl: reply(200) }); } catch (e) { err = e; }
    assert.ok(err && !(err instanceof TypeError) && err.kind === 'unknown-service',
      `an unknown service key must fail with kind "unknown-service", got ${err?.constructor?.name} ${err?.kind} ${err?.message}`);
  }
  assert.equal(await kindOf(fetchFromMirrors('simbadTap', (b) => b, { pin: 'https://nowhere.example/', fetchImpl: reply(200) })), 'unknown-service');
  // fetchText: a single host.
  const savedFetch = globalThis.fetch;
  try {
    globalThis.fetch = reply(404);
    assert.equal(await kindOf(fetchText('https://x.example/a', { retries: 0 })), 'missing');
    globalThis.fetch = reply(400);
    assert.equal(await kindOf(fetchText('https://x.example/a', { retries: 0 })), 'rejected');
    globalThis.fetch = reply(500);
    assert.equal(await kindOf(fetchText('https://x.example/a', { retries: 0 })), 'unreachable');
  } finally { globalThis.fetch = savedFetch; }
  assert.ok(SERVICES.simbadTap, 'premise');
  resetMirrorState();
});

await test('fetchFromMirrors: an empty answer asks the next mirror; unreachable and not found stay distinct', async () => {
  const { fetchFromMirrors, resetMirrorState } = await import('../js/net.js');
  const { SERVICES } = await import('../js/services.js');
  const [cfa, cds] = SERVICES.sesame.mirrors;
  const run = async (script) => {
    resetMirrorState();
    const calls = [];
    const fetchImpl = async (url) => {
      const who = url.startsWith(cfa.url) ? 'cfa' : 'cds';
      calls.push(who);
      if (script[who] === 'down') throw new TypeError('Failed to fetch');
      if (script[who] === 'refuses') return { ok: false, status: 400, text: async () => '' };
      return { ok: true, status: 200, text: async () => script[who] };
    };
    try {
      const r = await fetchFromMirrors('sesame', (b) => b + 'x', { fetchImpl, isEmpty: (t) => t === 'nothing' });
      return { calls, data: r.data, mirror: r.mirror.name, empty: !!r.empty };
    } catch (e) { return { calls, kind: e.kind }; }
  };
  let r = await run({ cfa: 'nothing', cds: 'hit' });
  assert.deepEqual(r, { calls: ['cfa', 'cds'], data: 'hit', mirror: cds.name, empty: false }, `an empty first answer must ask the next mirror: ${JSON.stringify(r)}`);
  r = await run({ cfa: 'nothing', cds: 'nothing' });
  assert.ok(r.empty && r.calls.length === 2 && r.mirror === cfa.name, `every mirror empty: one empty answer, not an outage: ${JSON.stringify(r)}`);
  r = await run({ cfa: 'nothing', cds: 'down' });
  assert.ok(r.empty && !r.kind, `an empty answer plus a dead mirror is still an answer: ${JSON.stringify(r)}`);
  r = await run({ cfa: 'nothing', cds: 'refuses' });
  assert.ok(r.empty && !r.kind && r.calls.length === 2, `an empty answer outranks a later mirror's refusal: ${JSON.stringify(r)}`);
  r = await run({ cfa: 'refuses', cds: 'hit' });
  assert.deepEqual(r, { calls: ['cfa'], kind: 'rejected' }, 'a refusal with no answer before it still stops the walk');
  r = await run({ cfa: 'down', cds: 'down' });
  assert.equal(r.kind, 'unreachable', 'no answer at all is an outage');
  r = await run({ cfa: 'hit', cds: 'hit' });
  assert.deepEqual(r.calls, ['cfa'], 'a real answer stops the walk');
  resetMirrorState();
});

await test('workflows: every action is pinned to a full commit SHA with a version comment', () => {
  const dir = new URL('../.github/workflows/', import.meta.url);
  const bad = [];
  let n = 0;
  for (const f of readdirSync(dir).filter((x) => /\.ya?ml$/.test(x))) {
    readFileSync(new URL(f, dir), 'utf8').split('\n').forEach((line, i) => {
      const m = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/.exec(line);
      if (!m) return;
      n++;
      const [, ref, rest] = m;
      if (ref.startsWith('./')) return;   // a local action: versioned with the repository itself
      if (!/^[\w.-]+\/[\w.\/-]+@[0-9a-f]{40}$/.test(ref) || !/^\s+#\s*v\d/.test(rest)) bad.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.ok(n > 0, 'no uses: lines found: the scanner is broken');
  assert.deepEqual(bad, [], `actions must be pinned as owner/repo@<40-hex SHA> # vX.Y.Z:\n  ${bad.join('\n  ')}`);
});

await test('data refresh: whole-token dataset selection, no partial downloads parsed, shrink guards', async () => {
  const wf = repoFile('.github/workflows/data-refresh.yml');
  // contains() on a STRING matches substrings: 'desi' would match a future
  // 'desidr2'. Selection must test whole tokens.
  assert.ok(!/contains\(\s*env\.SETS\s*,/.test(wf), 'dataset selection must not use contains(env.SETS, …) (substring match)');
  const ids = [...wf.matchAll(/^\s+id:\s*(\w+)\s*$/gm)].map((m) => m[1]);
  assert.ok(ids.length >= 8, `dataset steps not found: ${ids}`);
  for (const id of ids) {
    assert.ok(wf.includes(`if: contains(fromJSON(env.SETS_JSON), '${id}')`), `step ${id} must be selected by whole token`);
  }
  // A download that fails part-way must never be parsed.
  assert.ok(!/\|\|\s*true\b/.test(wf), '`|| true` after a download lets a cut-off file through');
  // Every counted dataset compares itself with the committed snapshot.
  for (const [kind, file] of [['csv', 'data/exoplanets_snapshot.csv'], ['json:objects', 'data/ngc_full.json'],
    ['json:stars', 'data/brightstars.json'], ['json:stars', 'data/brightstars_faint.json'],
    ['json:articles', 'data/descriptions.json'], ['desi', 'data/desi_web.bin']]) {
    assert.ok(wf.includes(`python3 tools/snapshot_guard.py ${kind} ${file}`), `${file} needs the not-much-smaller-than-before guard`);
  }
  // The guard itself, against temporary files.
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const tmp = mkdtempSync(`${tmpdir()}/guard-`);
  const guard = (kind, now, before) => {
    writeFileSync(`${tmp}/new`, now);
    writeFileSync(`${tmp}/old`, before);
    try {
      execFileSync('python3', ['-I', new URL('../tools/snapshot_guard.py', import.meta.url).pathname, kind, `${tmp}/new`, '--previous', `${tmp}/old`], { stdio: 'pipe' });
      return 'ok';
    } catch (e) { return 'fail'; }
  };
  const stars = (n) => JSON.stringify({ stars: Array.from({ length: n }, (_, i) => [i, 0, 7, null]) });
  try {
    assert.equal(guard('json:stars', stars(100), stars(100)), 'ok');
    assert.equal(guard('json:stars', stars(95), stars(100)), 'ok', 'a small drop is normal churn');
    assert.equal(guard('json:stars', stars(50), stars(100)), 'fail', 'a file cut to half must be refused');
    assert.equal(guard('json:stars', stars(150), stars(100)), 'ok', 'growth is fine');
    assert.equal(guard('csv', 'h\n' + 'r\n'.repeat(40), 'h\n' + 'r\n'.repeat(100)), 'fail');
    assert.equal(guard('json:stars', '{"stars": [1, 2', stars(100)), 'fail', 'a truncated file does not even parse');
    const desi = (n) => { const b = Buffer.alloc(32); b.write('DSW2', 0); b.writeUInt32LE(n, 4); return b; };
    assert.equal(guard('desi', desi(3000000), desi(3000000)), 'ok');
    assert.equal(guard('desi', desi(1000000), desi(3000000)), 'fail');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

await test('connection hints: index.html warms exactly the hosts a first visit queries first', async () => {
  const { SERVICES } = await import('../js/services.js');
  const { SURVEYS, DEFAULT_SURVEY_ID } = await import('../js/surveys.js');
  const head = repoFile('index.html').split('</head>')[0];
  const hints = [...head.matchAll(/<link rel="(preconnect|dns-prefetch)" href="https:\/\/([^/"]+)\/?"/g)].map((m) => ({ rel: m[1], host: m[2] }));
  const host = (u) => new URL(u).host;
  const bootHost = host(SURVEYS.find((s) => s.id === DEFAULT_SURVEY_ID).urls[0]);
  // A tap on the sky (SIMBAD), a name search (Sesame), and the photographs
  // in the detail panel (Commons, which redirects to upload.wikimedia.org).
  const expected = new Set([bootHost, host(SERVICES.simbadTap.mirrors[0].url), host(SERVICES.sesame.mirrors[0].url),
    'commons.wikimedia.org', 'upload.wikimedia.org']);
  const got = new Set(hints.map((h) => h.host));
  assert.deepEqual([...got].sort(), [...expected].sort(), 'connection hints must name exactly the first-choice hosts');
  assert.deepEqual(hints.filter((h) => h.rel === 'preconnect').map((h) => h.host), [bootHost],
    'only the boot band host earns a full preconnect');
});

await test('shortcuts sheet: lists the arrow keys, which pan the sky', () => {
  const sheet = /<div id="shortcuts-sheet"[\s\S]*?<\/div>\s*<\/div>/.exec(repoFile('index.html'))?.[0] || '';
  assert.ok(/←|&larr;/.test(sheet) && /→|&rarr;/.test(sheet) && /↑|&uarr;/.test(sheet) && /↓|&darr;/.test(sheet),
    'the sheet must show the four arrow keys');
  assert.ok(/Pan the sky/.test(sheet.split(/←|&larr;/)[1] || ''), 'the arrow-key row must say it pans the sky');
});

await test('3-D mode: the sky-only controls are listed once, in the markup', () => {
  const css = repoFile('css/style.css');
  const js = repoFile('js/cosmos3d.js');
  const html = repoFile('index.html');
  assert.ok(!/body\.cosmos-on\s*:is\(#/.test(css), 'css/style.css must not keep its own list of sky-only ids');
  assert.ok(!/SKY_ONLY\s*=\s*\[/.test(js), 'js/cosmos3d.js must not keep its own list of sky-only ids');
  assert.ok(/body\.cosmos-on \[data-sky-only\]/.test(css), 'CSS hides [data-sky-only] in 3-D');
  assert.ok(/\[data-sky-only\]/.test(js), 'the script makes [data-sky-only] inert in 3-D');
  const marked = [...html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*\bdata-sky-only\b[^>]*>|<[^>]*\bdata-sky-only\b[^>]*\bid="([^"]+)"[^>]*>/g)].map((m) => m[1] || m[2]);
  for (const id of ['view-toggle', 'share-btn', 'cool-btn', 'bottom-bar', 'spectrum-rail', 'spectrum-chip', 'zoom-stack',
    'coords-hud', 'time-panel', 'time-chip', 'crosshair', 'center-card', 'detail-panel', 'loc-card']) {
    assert.ok(marked.includes(id), `#${id} must carry data-sky-only`);
  }
});

await test('test-only hooks: the unused one is gone, the others are marked test-only', () => {
  for (const f of appSources()) {
    assert.ok(!/__dsaDebugLog/.test(repoFile(f)), `${f}: __dsaDebugLog is set and never used: remove it`);
  }
  // Globals the app writes for the browser suite and never acts on.
  for (const [f, hook] of [['js/sound.js', '__sfx'], ['js/timeui.js', '__speedMult']]) {
    const writes = repoFile(f).split('\n').filter((l) => new RegExp(`window\\.${hook}\\s*=`).test(l));
    assert.ok(writes.length > 0, `premise: ${f} writes window.${hook}`);
    for (const l of writes) assert.ok(/test-only/.test(l), `${f}: mark window.${hook} "test-only" where it is written: ${l.trim()}`);
  }
});

await test('catalogue messages say what the app knows, not a guessed cause', () => {
  const src = userText('js/catalogs.js');
  assert.ok(!/CDS outage/.test(src), 'js/catalogs.js must not blame a "CDS outage" it cannot know about');
  assert.ok(!/\$\{err\.message\}/.test(userText('js/constellations.js')), 'no raw error text in the constellation boundaries message');
});

// ------------------------------------------------- tile evidence (sky) ---

await test('tile signal: a tile answer is not a tile — success needs a 2xx, or a verified host where statuses are hidden', async () => {
  const { createTileLedger, readEntry, tileKind } = await import('../js/tilesignal.js');
  const H = 'https://host.example/hips/Band', P = 'https://other.example/Partial';
  const e = (path, status, at, initiatorType = 'fetch') => readEntry({ name: H + path, responseStatus: status, responseEnd: at, initiatorType });
  assert.equal(tileKind(H + '/Norder3/Allsky.jpg'), 'allsky');
  assert.equal(tileKind(H + '/Norder5/Dir0/Npix12.png'), 'tile');
  assert.equal(tileKind(H + '/Moc.fits'), null, 'side files are never tiles');
  assert.equal(tileKind(H + '/properties'), null);
  // Chromium: statuses visible. 404, 5xx, 403, 429 are answers, not tiles.
  let L = createTileLedger([H, P]);
  assert.ok(!L.anySuccess());
  for (const s of [404, 503, 403, 429]) L.note(e('/Norder3/Dir0/Npix1.jpg', s, 100));
  assert.ok(L.answeredSince(H, 50) && !L.succeededSince(H, 50), 'failing tiles are answers only');
  assert.ok(!L.succeededSince(H, 0) && !L.anySuccess() && !L.answeredSince(P, 0));
  L.note(e('/Norder3/Dir0/Npix1.jpg', 200, 200));
  assert.ok(L.succeededSince(H, 150) && !L.succeededSince(H, 250) && L.anySuccess());
  assert.equal(L.lastAnswer(H), 200);
  // The engine loads its Allsky with an <img> and its view tiles with
  // fetch(): the initiator says nothing, and both count.
  L = createTileLedger([H]);
  L.note(e('/Norder3/Allsky.jpg', 200, 10, 'img'));
  assert.ok(L.succeededSince(H, 0));
  L.note(e('/Norder0/Dir0/Npix3.jpg', 200, 20, 'fetch'));
  assert.ok(L.succeededSince(H, 15));
  // A network error (status 0) on a host that shows statuses is a failure,
  // even once a probe has verified the host.
  L.note(e('/Norder3/Dir0/Npix1.jpg', 0, 30));
  L.verify(H);
  assert.ok(!L.succeededSince(H, 25) && L.answeredSince(H, 25) && !L.needsVerification(H));
  // Safari: no statuses. Nothing counts until a probe verified the host.
  L = createTileLedger([H]);
  L.note(e('/Norder3/Allsky.jpg', 0, 10, 'img'));
  L.note(e('/Norder3/Dir0/Npix1.jpg', 0, 20));
  assert.ok(L.needsVerification(H) && !L.succeededSince(H, 0) && !L.anySuccess(), 'unknown entries are not successes on their own');
  L.verify(H, { allsky: false });
  assert.ok(L.succeededSince(H, 20) && !L.succeededSince(H, 21) && L.anySuccess(), 'a host with no proven Allsky: only its tiles count');
  L.note(e('/Norder3/Allsky.jpg', 0, 30, 'img'));
  assert.ok(!L.succeededSince(H, 21), 'its Allsky answers stay untrusted');
  L.verify(H, { allsky: true });
  assert.ok(L.succeededSince(H, 30) && !L.needsVerification(H));
  // The test hook: statuses hidden, as Safari reports them.
  assert.equal(readEntry({ name: H + '/Norder3/Allsky.jpg', responseStatus: 404, responseEnd: 5 }, { hideStatus: true }).status, 0);
});

await test('tile signal: the probed format is the requested format; the probe needs a real image', async () => {
  const { tileFormat, parseProperties, probeHost, failedHosts } = await import('../js/tilesignal.js');
  assert.deepEqual(parseProperties('x = 1\nhips_tile_format = PNG jpeg\nhips_frame = Galactic\nhips_order = 9\n'), { formats: ['png', 'jpeg'], coverOrder: 3, frame: 'galactic' });
  assert.deepEqual(parseProperties(''), { formats: [], coverOrder: 3, frame: 'equatorial' });
  assert.equal(parseProperties('hips_order = 2').coverOrder, 2, 'never deeper than the survey goes');
  assert.equal(parseProperties('hips_order = 9\nhips_order_min = 4').coverOrder, 4, 'never shallower either');
  // The engine keeps PNG when listed; an opaque band is asked for JPEG.
  assert.equal(tileFormat(['png', 'jpeg'], { keepTransparency: true }), 'png');
  assert.equal(tileFormat(['png', 'jpeg']), 'jpeg');
  assert.equal(tileFormat(['webp', 'png', 'jpeg']), 'png', 'webp on offer: left to the engine, as in v117');
  assert.equal(tileFormat(['webp', 'jpeg']), 'webp');
  assert.equal(tileFormat(['webp', 'png']), 'png', 'no JPEG on offer: the engine\'s own pick');
  assert.equal(tileFormat(['webp', 'jpeg'], { keepTransparency: true }), 'webp');
  assert.equal(tileFormat(['jpeg'], { keepTransparency: true }), 'jpeg');
  assert.equal(tileFormat(['fits']), null);
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const fake = (routes) => {
    const asked = [];
    const fetchFn = async (url) => {
      const path = url.replace('https://h.example', '');
      asked.push(path);
      const r = routes[path];
      if (!r) return { ok: false, status: 404 };
      if (r.throws) throw new TypeError('Failed to fetch');
      return { ok: r.status === 200, status: r.status, text: async () => r.body, arrayBuffer: async () => (r.bytes || new Uint8Array()).buffer };
    };
    return { fetchFn, asked };
  };
  const props = { status: 200, body: 'hips_tile_format = png jpeg\nhips_order = 9\nhips_order_min = 0\n' };
  // An all-sky band: the Allsky in the format it will be asked for.
  let f = fake({ '/properties': props, '/Norder3/Allsky.jpg': { status: 200, bytes: JPEG } });
  let r = await probeHost('https://h.example', { fetchFn: f.fetchFn });
  assert.deepEqual(r, { ok: true, format: 'jpeg', allsky: true });
  assert.deepEqual(f.asked, ['/properties', '/Norder3/Allsky.jpg']);
  // Keeping transparency, PNG is what the engine requests, so PNG is probed.
  f = fake({ '/properties': props, '/Norder3/Allsky.png': { status: 200, bytes: PNG } });
  r = await probeHost('https://h.example', { fetchFn: f.fetchFn, keepTransparency: true });
  assert.deepEqual([r.ok, r.format], [true, 'png']);
  // No Allsky: one real tile of the order every HiPS has proves the host.
  f = fake({ '/properties': props, '/Norder3/Dir0/Npix0.jpg': { status: 200, bytes: JPEG } });
  r = await probeHost('https://h.example', { fetchFn: f.fetchFn });
  assert.deepEqual(r, { ok: true, format: 'jpeg', allsky: false });
  // Tiles failing, refused, or a 200 that is not an image (an error page): rejected.
  for (const bad of [{ status: 503 }, { status: 403 }, { status: 429 }, { throws: true }, { status: 200, bytes: new TextEncoder().encode('<html>') }]) {
    f = fake({ '/properties': props, '/Norder3/Allsky.jpg': bad, '/Norder3/Dir0/Npix0.jpg': bad });
    assert.equal((await probeHost('https://h.example', { fetchFn: f.fetchFn })).ok, false, JSON.stringify(bad));
  }
  assert.equal((await probeHost('https://h.example', { fetchFn: fake({}).fetchFn })).ok, false, 'no properties');
  assert.equal((await probeHost('https://h.example', { fetchFn: fake({ '/properties': { status: 200, body: 'hips_tile_format = fits' } }).fetchFn })).ok, false, 'no image format');
  // A partial band is asked for the tile holding the view centre. Orion
  // (83.8, −5.4) is in order-3 cell 334 and the LMC (80.9, −69.75) in 517:
  // the cells the real Pan-STARRS host answered 200 and 404 for those views.
  const ORION = { ra: 83.8, dec: -5.4 }, LMC = { ra: 80.9, dec: -69.75 };
  f = fake({ '/properties': props, '/Norder3/Dir0/Npix334.png': { status: 200, bytes: PNG }, '/Norder3/Allsky.png': { status: 200, bytes: PNG } });
  r = await probeHost('https://h.example', { fetchFn: f.fetchFn, keepTransparency: true, at: ORION });
  assert.deepEqual(r, { ok: true, format: 'png', allsky: false, covered: true, cover: { coverOrder: 3, frame: 'equatorial', cell: 334 } });
  assert.deepEqual(f.asked, ['/properties', '/Norder3/Dir0/Npix334.png'], 'the Allsky says nothing about a position, so it is not asked for');
  // A tile that does not exist there is coverage, not a failed mirror…
  for (const status of [404, 403]) {
    f = fake({ '/properties': props, '/Norder3/Dir0/Npix517.png': { status } });
    r = await probeHost('https://h.example', { fetchFn: f.fetchFn, keepTransparency: true, at: LMC });
    assert.deepEqual([r.ok, r.covered, r.cover.cell], [true, false, 517], String(status));
  }
  // …but a mirror that errors or hangs up is a failed mirror.
  for (const bad of [{ status: 500 }, { throws: true }]) {
    f = fake({ '/properties': props, '/Norder3/Dir0/Npix517.png': bad });
    assert.equal((await probeHost('https://h.example', { fetchFn: f.fetchFn, keepTransparency: true, at: LMC })).ok, false);
  }
  // A galactic-frame survey is addressed in its own frame (Sgr A* is at
  // l ≈ 0, b ≈ 0: equatorial face 4, far from its equatorial-frame cell).
  f = fake({ '/properties': { status: 200, body: 'hips_tile_format = jpeg\nhips_frame = galactic\n' } });
  r = await probeHost('https://h.example', { fetchFn: f.fetchFn, at: { ra: 266.41683, dec: -29.007811 } });
  assert.equal(r.covered, false);
  assert.notEqual(r.cover.cell, 450, 'not the equatorial cell');
  // A frame this app cannot address: the band is checked like an all-sky one.
  f = fake({ '/properties': { status: 200, body: 'hips_tile_format = jpeg\nhips_frame = ecliptic\n' }, '/Norder3/Allsky.jpg': { status: 200, bytes: JPEG } });
  r = await probeHost('https://h.example', { fetchFn: f.fetchFn, at: ORION });
  assert.deepEqual(r, { ok: true, format: 'jpeg', allsky: true });
  // The engine's failure report names hosts.
  assert.deepEqual(failedHosts('HiPS not found at url https://h.example/x', ['https://h.example/x', 'https://y']), ['https://h.example/x']);
  assert.deepEqual(failedHosts('TypeError https://h.example/x', ['https://h.example/x']), [], 'only HiPS errors');
});

// ------------------------------------------------------------- summary ---

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  process.exitCode = 1;
}
