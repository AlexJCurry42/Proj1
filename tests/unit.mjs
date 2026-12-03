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
//  · the map of the universe (js/universe/): wording and units, the camera
//    and frame state, the handover rules, the label vocabulary, device
//    tiers, and the data plan with its equal-fraction and simulated guards;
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
  await assert.rejects(go(f), (e) => e.status === 400 && !e.unreachable);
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
  await assert.rejects(go(f, { pin: cds }), (e) => e.unreachable);
  assert.equal(f.calls.length, 1);
  assert.equal(mirrorOrder('simbadTap')[0].url, cfa);

  // A hung mirror times out and fails over.
  resetMirrorState();
  f = stub({ [cfa]: 'hang', [cds]: { status: 200, body: TAP_OK } });
  assert.equal((await go(f, { timeoutMs: 50 })).mirror.url, cds);

  // Everything down: one error, marked unreachable, naming the service.
  resetMirrorState();
  f = stub({ [cfa]: { status: 503 }, [cds]: 'network' });
  await assert.rejects(go(f), (e) => e.unreachable === true && /SIMBAD is unreachable/.test(e.message));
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

// ------------------------------------------- the map of the universe (v119) ---
// js/universe/: the pure contracts every stream builds on. WebGL behaviour
// (the precision path, layers, the mode) is in tests/browser/run.mjs.

const U = {
  units: await import('../js/universe/units.js'),
  scale: await import('../js/universe/scale.js'),
  camera: await import('../js/universe/camera.js'),
  handover: await import('../js/universe/handover.js'),
  labels: await import('../js/universe/labels.js'),
  tiers: await import('../js/universe/tiers.js'),
  data: await import('../js/universe/data.js'),
  layer: await import('../js/universe/layer.js'),
  points: await import('../js/universe/shaders/points.js')
};
const PHONE_VIEW = { cssW: 390, cssH: 844 };

await test('universe/scale: the unit ladder reads as the design tabulates it', () => {
  const { distanceText, formatNumber } = U.scale;
  const { AU_M, LY_M, PC_M, MPC_M } = U.units;
  // ENGINE-DESIGN.md 4.2, the "Shown as" examples.
  assert.equal(distanceText(384400e3), '384,400 km');
  assert.equal(distanceText(2e9), '2 million km');
  assert.equal(distanceText(30 * AU_M), '30 AU');
  assert.equal(distanceText(1.302 * PC_M), '4.2 light-years');
  assert.equal(distanceText(8200 * PC_M), '26,700 light-years');
  assert.equal(distanceText(761e3 * PC_M), '2.5 million light-years');
  assert.equal(distanceText(5313 * MPC_M), '17.3 billion light-years');
  // The rung boundaries, each side.
  assert.equal(distanceText(999000e3), '999,000 km');
  assert.equal(distanceText(1.2e9), '1.2 million km');
  assert.equal(distanceText(0.0999 * AU_M), '14.9 million km');
  assert.equal(distanceText(0.1 * AU_M), '0.1 AU');
  assert.equal(distanceText(2990 * AU_M), '2,990 AU');
  assert.equal(distanceText(3000 * AU_M), '0.047 light-years');
  assert.equal(distanceText(1 * LY_M), '1 light-year');
  assert.equal(distanceText(999000 * LY_M), '999,000 light-years');
  assert.equal(distanceText(1e6 * LY_M), '1 million light-years');
  assert.equal(distanceText(1e9 * LY_M), '1 billion light-years');
  assert.equal(distanceText(14151.2 * MPC_M), '46.2 billion light-years');
  // A value that rounds up to the next rung reads in that rung.
  assert.equal(distanceText(999960e3), '1 million km');
  assert.equal(distanceText(999970 * LY_M), '1 million light-years');
  assert.equal(distanceText(999.97e6 * LY_M), '1 billion light-years');
  // Never parsecs, on any rung, across the whole range of the map.
  for (let e = 6.5; e <= 27.2; e += 0.1) assert.ok(!/pc|parsec/i.test(distanceText(10 ** e)), `parsecs at 1e${e} m`);
  // Rounding: no false precision.
  assert.equal(formatNumber(0.0474), '0.047');
  assert.equal(formatNumber(4.2465), '4.2');
  assert.equal(formatNumber(30.04), '30');
  assert.equal(formatNumber(173.4), '173');
  assert.equal(formatNumber(6371), '6,370');
  assert.equal(formatNumber(12742), '12,700');
  assert.equal(formatNumber(384400), '384,400');
  assert.throws(() => formatNumber(-1), RangeError);
  assert.throws(() => formatNumber(NaN), RangeError);
});

await test('universe/scale: light-travel wording, and the readout line for each regime', () => {
  const { lightTimeText, yearsText, readoutLines, createCosmology, OUTSIDE_VIEW_LINES } = U.scale;
  const { AU_M, LY_M, PC_M, MPC_M, EDGE_RADIUS_M } = U.units;
  assert.equal(lightTimeText(384400e3), '1.3 seconds');      // the Moon (journey stop 2)
  assert.equal(lightTimeText(AU_M), '8.3 minutes');          // the Sun (stop 3)
  assert.equal(lightTimeText(9.5 * AU_M), '79 minutes');     // Saturn (readout table)
  assert.equal(lightTimeText(30.1 * AU_M), '4.2 hours');     // Neptune (data 7.4)
  assert.equal(lightTimeText(173 * AU_M), '24 hours');       // Voyager 1
  assert.equal(lightTimeText(2000 * AU_M), '12 days');
  assert.equal(lightTimeText(1.302 * PC_M), '4.2 years');    // Proxima
  assert.equal(lightTimeText(LY_M), '1 year');
  assert.equal(yearsText(168000), '168,000 years');
  assert.equal(yearsText(2.48e6), '2.5 million years');
  assert.equal(yearsText(10.53e9), '10.5 billion years');
  assert.equal(yearsText(999960), '1 million years');
  assert.equal(yearsText(999.97e6), '1 billion years');

  // IN-TEST FAKE of meta.json's distance_table (three exact rows of
  // DATA-DESIGN 2.14): replace with the fixture build's table when it lands.
  const cosmology = createCosmology({ z: [0, 2, 14.44], dc_Mpc: [0, 5313, 10376], lookback_Gyr: [0, 10.53, 13.51] });
  const lines = (v) => readoutLines({ viewAcrossM: 12742e3, cosmology, ...v });
  assert.deepEqual(lines({ focusDistanceM: 0 }), ['Centred on Earth', 'View 12,700 km across']);
  // Decision: the ladder wins over the design's "1.4 billion km" example (ENGINE-CONTRACTS.md 6).
  assert.deepEqual(lines({ focusDistanceM: 9.5 * AU_M, name: 'Saturn' }), ['Saturn · 9.5 AU from Earth', 'Light takes 79 minutes']);
  assert.deepEqual(lines({ focusDistanceM: 1.302 * PC_M, name: 'Proxima Centauri' }),
    ['Proxima Centauri · 4.2 light-years from Earth', 'Light takes 4.2 years']);
  assert.deepEqual(lines({ focusDistanceM: 168000 * LY_M, name: 'Large Magellanic Cloud' }),
    ['Large Magellanic Cloud · 168,000 light-years from Earth', 'Its light left 168,000 years ago']);
  // The Local Group: light-travel time is the distance, no redshift, no "(now)".
  assert.deepEqual(lines({ focusDistanceM: 761e3 * PC_M, name: 'Andromeda' }),
    ['Andromeda · 2.5 million light-years from Earth', 'Its light left 2.5 million years ago']);
  // Beyond: comoving, said to be "now", with the table's lookback (z = 2).
  assert.deepEqual(lines({ focusDistanceM: 5313 * MPC_M }), ['17.3 billion light-years from Earth (now)', 'Its light left 10.5 billion years ago']);
  // No table yet: no lookback is invented, and no redshift ever appears.
  assert.deepEqual(readoutLines({ focusDistanceM: 5313 * MPC_M, viewAcrossM: 1 }), ['17.3 billion light-years from Earth (now)', '']);
  for (const d of [0, AU_M, PC_M, MPC_M, 5000 * MPC_M]) assert.ok(!/z\s*=|redshift/i.test(lines({ focusDistanceM: d }).join(' ')));
  assert.deepEqual(lines({ focusDistanceM: 0, eyeDistanceM: 3 * EDGE_RADIUS_M }), [...OUTSIDE_VIEW_LINES]);
  assert.match(OUTSIDE_VIEW_LINES[0], /a view no one can have/);
});

await test('universe/scale: the distance table is interpolated, never integrated; redshift only when measured', () => {
  const { createCosmology, redshiftText } = U.scale;
  const { MPC_M } = U.units;
  // IN-TEST FAKE shaped like meta.json's distance_table (z = 0 plus 600
  // log-spaced values to 1100), from a flat Planck 2018 integral. Replace
  // with the fixture build's table when the data foundation lands; the
  // tolerances below allow for this stand-in's simpler radiation term.
  const H0 = 67.36, OM = 0.3153, OR = 9.2e-5, OL = 1 - OM - OR;
  const E = (z) => Math.sqrt(OM * (1 + z) ** 3 + OR * (1 + z) ** 4 + OL);
  const table = { z: [0], dc_Mpc: [0], lookback_Gyr: [0] };
  let dc = 0, t = 0, prev = 0;
  for (let i = 0; i < 600; i++) {
    const z = 10 ** (-4 + i * (Math.log10(1100) + 4) / 599);
    for (let k = 0; k < 64; k++) {        // midpoint rule in ln(1 + z)
      const x0 = Math.log1p(prev) + (Math.log1p(z) - Math.log1p(prev)) * (k + 0.5) / 64;
      const zm = Math.expm1(x0), dx = (Math.log1p(z) - Math.log1p(prev)) / 64;
      dc += dx * (1 + zm) / E(zm) * 299792.458 / H0;
      t += dx / E(zm) * 977.792 / H0;
    }
    prev = z;
    table.z.push(z); table.dc_Mpc.push(dc); table.lookback_Gyr.push(t);
  }
  const c = createCosmology(table);
  // DATA-DESIGN 2.14: z, D_C (Mpc), lookback (Gyr).
  for (const [z, dcMpc, look] of [[0.0231, 102, 0.330], [0.1, 434, 1.351], [0.5, 1952, 5.21], [1, 3402, 7.95],
    [2, 5313, 10.53], [3.5, 6953, 12.00], [8.13, 9167, 13.17], [14.44, 10376, 13.51]]) {
    near(c.distanceAt(z) / MPC_M, dcMpc, dcMpc * 0.004, `D_C(z=${z})`);
    near(c.redshiftAt(dcMpc * MPC_M), z, z * 0.012, `z(D_C=${dcMpc})`);
    near(c.lookbackYearsAt(dcMpc * MPC_M) / 1e9, look, 0.03, `lookback at ${dcMpc} Mpc`);
  }
  // Both directions agree, and the ends clamp instead of extrapolating.
  for (const z of [0.003, 0.7, 5, 300]) near(c.redshiftAt(c.distanceAt(z)), z, z * 1e-6, 'round trip');
  assert.equal(c.lookbackYearsAt(0), 0);
  assert.equal(c.lookbackYearsAt(1e30), table.lookback_Gyr.at(-1) * 1e9);
  assert.throws(() => createCosmology({ z: [0, 1], dc_Mpc: [0, 1] }), /one length/);
  assert.throws(() => createCosmology({ z: [0, 1, 1], dc_Mpc: [0, 1, 2], lookback_Gyr: [0, 1, 2] }), /increasing/);
  assert.throws(() => createCosmology({ z: [0.1, 1], dc_Mpc: [1, 2], lookback_Gyr: [1, 2] }), /z = 0/);

  assert.equal(redshiftText(0.63, 'spectroscopic'), 'Redshift 0.63 (spectroscopic)');
  assert.equal(redshiftText(14.44, 'spectroscopic'), 'Redshift 14.44 (spectroscopic)');
  assert.equal(redshiftText(0.0231, 'photometric'), 'Redshift 0.0231 (photometric)');
  assert.equal(redshiftText(9.4, 'candidate'), 'Redshift 9.4 (candidate)');
  // Not measured, or measured we know not how: nothing is shown.
  assert.equal(redshiftText(0.63, undefined), null);
  assert.equal(redshiftText(0.63, 'derived'), null);
  assert.equal(redshiftText(null, 'spectroscopic'), null);
});

await test('universe/scale: scale bar, rail rungs, reference rings, anchors and the clock line', () => {
  const { scaleBar, SCALE_RUNGS, RAIL_LOG_MIN, RAIL_LOG_MAX, railFraction, nearestRung, REFERENCE_RINGS, readScaleAnchors, shownForText } = U.scale;
  const { AU_M, LY_M } = U.units;
  // A bar of 1, 2 or 5 units, never longer than 110 px, at every scale of the map.
  const seen = new Set();
  for (let logD = 6.9; logD <= 27.2; logD += 0.05) {
    const fs = U.camera.frameState({ focus: [0, 0, 0], logD, yaw: 0.6, pitch: 0.3 }, PHONE_VIEW);
    const bar = scaleBar(U.camera.metresPerPx(fs));
    assert.ok(bar.px <= 110 + 1e-9 && bar.px > 110 / 2.6, `bar ${bar.px} px at 1e${logD.toFixed(2)} m ("${bar.text}")`);
    assert.match(bar.text, /^(0\.\d*)?[125]?(,?0)* (km|million km|AU|light-years?|million light-years|billion light-years)$/, bar.text);
    seen.add(bar.text.replace(/^[\d.,]+ /, ''));
  }
  assert.deepEqual([...seen], ['km', 'million km', 'AU', 'light-years', 'light-year', 'million light-years', 'billion light-years']);
  assert.deepEqual(scaleBar(18.5e3), { px: 2e6 / 18.5e3, text: '2,000 km' });
  assert.equal(scaleBar(LY_M / 100).text, '1 light-year');

  assert.deepEqual(SCALE_RUNGS.map((r) => `${r.name} ${r.logD}`), ['Earth 7.35', 'Moon’s orbit 9.05', 'Solar System 12.85',
    'Nearest stars 16.85', 'Milky Way 20.75', 'Local Group 22.75', 'Virgo & Laniakea 24.2', 'Cosmic web 25.75', 'Most distant 26.45', 'The edge 27']);
  assert.ok(SCALE_RUNGS.every((r) => r.logD > RAIL_LOG_MIN && r.logD < RAIL_LOG_MAX));
  assert.equal(railFraction(RAIL_LOG_MIN), 0);
  assert.equal(railFraction(40), 1);
  assert.equal(nearestRung(12).name, 'Solar System');
  assert.equal(nearestRung(U.camera.LOG_D_MAX).name, 'The edge');

  assert.deepEqual(REFERENCE_RINGS.map((r) => r.text), ['10,000 km', '100,000 km', 'Moon 384,400 km', '1 million km',
    '1 AU', '10 AU', '100 AU', '1,000 AU', '10,000 AU',
    '1 light-year', '10 light-years', '100 light-years', '1,000 light-years', '10,000 light-years', '100,000 light-years',
    '1 million light-years', '10 million light-years', '100 million light-years', '1 billion light-years', '10 billion light-years',
    '30 billion light-years']);
  assert.equal(REFERENCE_RINGS[4].radiusM, AU_M);
  assert.equal(REFERENCE_RINGS.at(-1).radiusM, 30e9 * LY_M);
  for (let i = 1; i < REFERENCE_RINGS.length; i++) assert.ok(REFERENCE_RINGS[i].radiusM > REFERENCE_RINGS[i - 1].radiusM);

  // meta.json's scale_anchors (DATA-DESIGN 7.4), in the units the files use.
  const anchors = readScaleAnchors([{ id: 'earth', r: 6371, unit: 'km', label: 'Earth' }, { id: 'proxima', r: 1.302, unit: 'pc', label: 'Proxima Centauri' },
    { id: 'm31', r: 761, unit: 'kpc', label: 'Andromeda (M31)' }, { id: 'edge', r: 14151.2, unit: 'Mpc', label: 'Edge' }]);
  assert.deepEqual(anchors.map((a) => a.text), ['6,370 km', '4.2 light-years', '2.5 million light-years', '46.2 billion light-years']);
  assert.throws(() => readScaleAnchors([{ id: 'x', r: 1, unit: 'furlong', label: 'x' }]), /unknown length unit/);

  assert.equal(shownForText(new Date('2027-03-04T14:00:00Z'), 'UTC'), 'Planets shown for 4 March 2027 14:00');
  assert.equal(shownForText(new Date('2027-12-31T23:05:00Z'), 'UTC'), 'Planets shown for 31 December 2027 23:05');
});

await test('universe/camera: the frame is orthonormal, north is up, and the focus sits at the centre at depth 1', () => {
  const { frameState, project, sizePx, metresPerPx, screenRay, FOV_SHORT_SIDE_DEG, NEAR_D } = U.camera;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const view of [{ focus: [0, 0, 0], logD: 7.4, yaw: 0.6, pitch: 0.3 }, { focus: [3e25, -8e25, 2e25], logD: 21, yaw: -2.9, pitch: -1.4 },
    { focus: [1.5e11, 0, 0], logD: 12, yaw: 3.1, pitch: 1.48 }]) {
    for (const viewport of [PHONE_VIEW, { cssW: 1440, cssH: 900 }]) {
      const fs = frameState(view, viewport);
      for (const [a, b, want] of [['right', 'right', 1], ['up', 'up', 1], ['forward', 'forward', 1], ['right', 'up', 0], ['right', 'forward', 0], ['up', 'forward', 0]]) {
        near(dot(fs[a], fs[b]), want, 1e-12, `${a}.${b}`);
      }
      assert.ok(fs.up[2] > 0, 'north (the +Z pole) must be up on screen');
      near(fs.right[2], 0, 1e-15, 'no roll: right stays in the equatorial plane');
      near(Math.hypot(...fs.eye.map((e, k) => e - view.focus[k])), 10 ** view.logD, 10 ** view.logD * 1e-12, 'eye distance');
      // rot is R (rows right, up, -forward) in column-major order.
      assert.deepEqual([fs.rot[0], fs.rot[3], fs.rot[6]], fs.right);
      assert.deepEqual([fs.rot[2], fs.rot[5], fs.rot[8]], fs.forward.map((x) => -x));
      const p = project(fs, view.focus);
      near(p.x, viewport.cssW / 2, 1e-6, 'focus x'); near(p.y, viewport.cssH / 2, 1e-6, 'focus y'); near(p.w, 1, 1e-9, 'focus depth');
      // The field of view is 40 degrees across the SHORT side.
      const half = Math.tan(FOV_SHORT_SIDE_DEG * Math.PI / 360);
      const [shortScale, longScale] = viewport.cssW < viewport.cssH ? [fs.fx, fs.fy] : [fs.fy, fs.fx];
      near(shortScale * half, 1, 1e-12, 'short-side field of view');
      near(longScale / shortScale, Math.min(viewport.cssW, viewport.cssH) / Math.max(viewport.cssW, viewport.cssH), 1e-12, 'square pixels');
      // A screen ray and project() are inverses.
      const ray = screenRay(fs, 100, 200);
      const q = project(fs, fs.eye.map((e, k) => e + ray[k] * fs.d * 2.5));
      near(q.x, 100, 1e-6); near(q.y, 200, 1e-6); near(q.w, 2.5, 1e-9);
      near(sizePx(fs, metresPerPx(fs) * 10, 1), 10, 1e-9, 'sizePx agrees with metresPerPx');
      assert.equal(project(fs, fs.eye.map((e, k) => e - fs.forward[k] * fs.d)), null, 'behind the eye');
      assert.equal(project(fs, fs.eye.map((e, k) => e + fs.forward[k] * fs.d * NEAR_D / 2)), null, 'inside the near plane');
    }
  }
  // Immutable: a layer cannot disturb the frame for the layers after it.
  const fs = frameState({ focus: [0, 0, 0], logD: 8, yaw: 0, pitch: 0 }, PHONE_VIEW, { time: 123, sunM: [1, 2, 3] });
  assert.ok(Object.isFrozen(fs) && Object.isFrozen(fs.eye) && Object.isFrozen(fs.rot) && Object.isFrozen(fs.origins));
  assert.throws(() => { 'use strict'; fs.eye[0] = 1; }, TypeError);
  assert.equal(fs.time, 123);
  assert.deepEqual([fs.origins.geocentre, fs.origins.heliocentre, fs.origins.SSB], [[0, 0, 0], [1, 2, 3], [1, 2, 3]]);
});

await test('universe/camera: latticeEye and ts carry every large subtraction in float64', () => {
  const { frameState } = U.camera;
  const { MPC_M, AU_M } = U.units;
  const fs = frameState({ focus: [-7.4e25, -1.8e25, 4.6e25], logD: 21, yaw: 0.6, pitch: 0.3 }, PHONE_VIEW);
  for (const [centreM, stepM] of [[[0, 0, 0], 0.5 * MPC_M], [[1.4e11, 2e10, -3e9], 2.1e17], [[0, 0, 0], 1e-6 * AU_M]]) {
    const { cell, frac, stepOverD } = fs.latticeEye(centreM, stepM);
    near(stepOverD, stepM / fs.d, stepM / fs.d * 1e-15);
    for (let k = 0; k < 3; k++) {
      const e = (fs.eye[k] - centreM[k]) / stepM;
      assert.ok(Number.isInteger(cell[k]) && cell[k] >= -(2 ** 31) && cell[k] <= 2 ** 31 - 1, `cell ${cell[k]} must be an int32`);
      near(cell[k] + frac[k], e, Math.abs(e) * 1e-15, 'cell + frac is the eye');
      // Inside the lattice's range the cell is the NEAREST node (|frac| <= 0.5, so frac's float32 rounding is
      // relative to every point's offset); beyond it the cell is clamped and frac takes the rest.
      if (Math.abs(e) < 2 ** 31 - 1) assert.ok(cell[k] === Math.round(e) && Math.abs(frac[k]) <= 0.5);
      else assert.ok(Math.abs(cell[k]) >= 2 ** 31 - 1);
    }
  }
  const { t, s } = fs.ts([1e20, 0, 0], 6.371e6);
  near(s, 6.371e6 / fs.d, 1e-30);
  near(t[0], (1e20 - fs.eye[0]) / fs.d, 1e-9);
});

await test('universe/camera: limits, the first view, and zoom about a screen point', () => {
  const { createCamera, project, VIEWS, LOG_D_MAX, LOG_D_MIN_EARTH, PITCH_LIMIT_RAD, FOCUS_PRECISION_FLOOR } = U.camera;
  const { EDGE_RADIUS_M, EARTH_RADIUS_M, MPC_M } = U.units;
  near(LOG_D_MAX, 27.12, 0.005, 'the farthest view is three edge radii');
  near(10 ** LOG_D_MIN_EARTH, 1.15 * EARTH_RADIUS_M, 1);
  // Owner decision 5: the first view is the whole observable universe. The
  // edge sphere must fit across the short side, with little to spare.
  const cam = createCamera();
  assert.deepEqual(cam.view(), VIEWS.whole);
  const whole = cam.frameState(PHONE_VIEW);
  const limbPx = Math.tan(Math.asin(EDGE_RADIUS_M / whole.d)) * whole.fx * PHONE_VIEW.cssW / 2;
  assert.ok(limbPx <= PHONE_VIEW.cssW / 2 && limbPx > 0.9 * PHONE_VIEW.cssW / 2, `edge limb at ${limbPx} px of ${PHONE_VIEW.cssW / 2}`);
  near(10 ** VIEWS.earth.logD, 3e7, 1e-3, 'the Earth view is 30,000 km out');
  assert.ok(Object.isFrozen(VIEWS.whole) && Object.isFrozen(VIEWS.whole.focus));

  cam.set({ logD: 99, pitch: 9, yaw: 7 });
  assert.equal(cam.view().logD, LOG_D_MAX);
  assert.equal(cam.view().pitch, PITCH_LIMIT_RAD);
  near(cam.view().yaw, 7 - 2 * Math.PI, 1e-12, 'yaw wraps');
  cam.set({ logD: -5 });
  assert.equal(cam.view().logD, LOG_D_MIN_EARTH);
  cam.orbit(0.1, -9);
  assert.equal(cam.view().pitch, -PITCH_LIMIT_RAD);
  // The focus may not leave the observable universe.
  cam.set({ focus: [9e27, 0, 0], logD: 26 });
  near(Math.hypot(...cam.view().focus), EDGE_RADIUS_M, EDGE_RADIUS_M * 1e-12);
  // Where float64 runs out, the camera stops: a focus r away may not be viewed closer than 1e-10 r.
  const far = [3000 * MPC_M, 0, 0];
  cam.set({ focus: far, logD: 7 });
  near(cam.view().logD, Math.log10(FOCUS_PRECISION_FLOOR * 3000 * MPC_M), 1e-12);
  cam.setLimits({ minLogD: 20.7 });       // a focused galaxy: 15 kpc
  near(cam.view().logD, 20.7, 1e-12);
  cam.setLimits({ minLogD: LOG_D_MIN_EARTH });

  // Zoom about a point: what is under the finger stays under it.
  for (const [x, y, factor] of [[80, 600, 0.25], [300, 100, 4], [195, 422, 0.5], [10, 10, 1.7]]) {
    cam.set({ focus: [2e22, -1e22, 5e21], logD: 22.5, yaw: 1.1, pitch: -0.4 });
    const before = cam.frameState(PHONE_VIEW);
    const ray = U.camera.screenRay(before, x, y);
    const under = before.eye.map((e, k) => e + ray[k] * before.d);
    cam.zoomAt(x, y, factor, PHONE_VIEW);
    near(cam.view().logD, 22.5 + Math.log10(factor), 1e-12, 'log zoom');
    const after = project(cam.frameState(PHONE_VIEW), under);
    near(after.x, x, 1e-6, 'x under the finger'); near(after.y, y, 1e-6, 'y under the finger');
  }
  // At a zoom limit the view must not slide sideways either.
  cam.set({ focus: [0, 0, 0], logD: LOG_D_MAX, yaw: 0.6, pitch: 0.3 });
  cam.zoomAt(50, 50, 10, PHONE_VIEW);
  assert.deepEqual(cam.view(), VIEWS.whole);
});

await test('universe/handover: one rule set for every fade, and nothing narrower than half a decade', () => {
  const H = U.handover;
  assert.equal(H.smoothstep(2, 4, 1), 0); assert.equal(H.smoothstep(2, 4, 3), 0.5); assert.equal(H.smoothstep(2, 4, 9), 1);
  // H2: a marker is full below 6 px and gone by 12.
  assert.equal(H.markerAlpha(5.9), 1); assert.equal(H.markerAlpha(9), 0.5); assert.equal(H.markerAlpha(12), 0);
  // H3: children collapse into their parent between 30 and 14 px.
  assert.equal(H.childAlpha(14), 0); assert.equal(H.childAlpha(22), 0.5); assert.equal(H.childAlpha(31), 1);
  // H5.
  assert.equal(H.backgroundFalloff(0.5), 1); assert.equal(H.backgroundFalloff(3), 1); assert.equal(H.backgroundFalloff(30), 0.1);
  // H4: judged on where the EYE is, not the focus.
  const gc = [-1.6e20, -2.2e20, -1.2e20];
  const web = H.regionFade({ anchorM: gc, fromLog: 21.15, toLog: 21.75 });
  const stars = H.regionFade({ anchorM: [0, 0, 0], fromLog: 19.3, toLog: 20.1, fadeOut: true });
  const at = (focus, logD) => U.camera.frameState({ focus, logD, yaw: 0.6, pitch: 0.3 }, PHONE_VIEW);
  assert.equal(web(at([0, 0, 0], 7.4)), 0, 'no web light at the globe');
  assert.equal(web(at([0, 0, 0], 23)), 1);
  assert.equal(web(at([3e24, 0, 0], 12)), 1, 'looking closely at something far outside the Galaxy, the web is on');
  assert.equal(stars(at([0, 0, 0], 12)), 1); assert.equal(stars(at([0, 0, 0], 21)), 0);
  let last = 0;
  for (let logD = 20; logD <= 23; logD += 0.01) { const a = web(at([0, 0, 0], logD)); assert.ok(a >= last && a - last < 0.03, 'continuous, monotonic'); last = a; }
  // H6: a fade narrower than half a decade is refused where it is defined.
  assert.equal(H.MIN_FADE_DECADES, 0.5);
  assert.throws(() => H.regionFade({ anchorM: gc, fromLog: 21, toLog: 21.4 }), /rule H6/);
  assert.throws(() => H.regionFade({ anchorM: gc, fromLog: 21, toLog: 21 }), RangeError);
  // Size windows (reference rings) and data arriving.
  const ring = { inFrom: 45, inTo: 100, outFrom: 500, outTo: 1100 };
  assert.deepEqual([40, 300, 1200].map((px) => H.sizeWindowAlpha(px, ring)), [0, 1, 0]);
  assert.deepEqual([0, 200, 400, 9000].map(H.arrivalFade), [0, 0.5, 1, 1]);
});

await test('universe/labels: the record and the six statuses are a closed vocabulary', () => {
  const { labelRecord, labelText, LABEL_STATUS, LABEL_KINDS } = U.labels;
  assert.deepEqual(Object.keys(LABEL_STATUS), ['established', 'debated', 'single-study', 'model-derived', 'schematic', 'simulated']);
  assert.ok(LABEL_KINDS.includes('simulated-region') && LABEL_KINDS.includes('home') && Object.isFrozen(LABEL_KINDS));
  const ok = { id: 'structure:oort', name: 'Oort cloud', worldPos: [1e15, 0, 0], rank: 5, kind: 'structure', status: 'schematic', extentM: 4.5e15 };
  const rec = labelRecord(ok);
  assert.ok(Object.isFrozen(rec) && Object.isFrozen(rec.worldPos));
  assert.equal(labelText(rec), 'Oort cloud · schematic');
  assert.equal(labelText(labelRecord({ ...ok, status: 'single-study' })), 'Oort cloud · one study');
  assert.equal(labelText(labelRecord({ ...ok, status: 'established', parentPos: [0, 0, 0], minLogD: 14 })), 'Oort cloud');
  // The fill is never described as measured.
  assert.match(LABEL_STATUS.simulated.card, /^Simulated: .*Not real galaxies\.$/);
  for (const bad of [{ status: 'real' }, { status: undefined }, { kind: 'blob' }, { worldPos: [1, 2] }, { worldPos: [1, NaN, 3] }, { id: '' },
    { name: '' }, { rank: -1 }, { extentM: 0 }, { parentPos: 'sun' }, { minLogD: 'x' }]) {
    assert.throws(() => labelRecord({ ...ok, ...bad }), TypeError, JSON.stringify(bad));
  }
});

await test('universe/tiers: the initial tier is the form factor, and budgets are one table', () => {
  const { initialTier, BUDGETS, TIERS, lowerTier, fixedGovernor, GOVERNOR } = U.tiers;
  assert.equal(initialTier({ coarsePointer: true, shortSidePx: 390 }), 'phone');
  assert.equal(initialTier({ coarsePointer: true, shortSidePx: 499 }), 'phone');
  assert.equal(initialTier({ coarsePointer: true, shortSidePx: 500 }), 'tablet');
  assert.equal(initialTier({ coarsePointer: true, shortSidePx: 820 }), 'tablet');
  assert.equal(initialTier({ coarsePointer: false, shortSidePx: 390 }), 'desktop');
  assert.deepEqual(TIERS, ['phone', 'tablet', 'desktop']);
  // ENGINE-DESIGN 8.2.
  assert.deepEqual(TIERS.map((t) => [BUDGETS[t].fraction, BUDGETS[t].realOnlyFraction]), [[0.10, 0.10], [0.20, 0.20], [0.40, 1.0]]);
  assert.deepEqual(TIERS.map((t) => BUDGETS[t].gpuCapBytes / 2 ** 20), [110, 220, 450]);
  assert.deepEqual(TIERS.map((t) => BUDGETS[t].kernelCapPx), [6, 8, 8]);
  assert.deepEqual(TIERS.map((t) => BUDGETS[t].maxLabels), [12, 24, 24]);
  const keys = Object.keys(BUDGETS.phone);
  for (const t of TIERS) { assert.deepEqual(Object.keys(BUDGETS[t]), keys); assert.ok(Object.isFrozen(BUDGETS[t])); }
  assert.deepEqual([lowerTier('desktop'), lowerTier('tablet'), lowerTier('phone')], ['tablet', 'phone', null]);
  assert.throws(() => lowerTier('watch'), /unknown tier/);
  const g = fixedGovernor('phone');
  g.sample(40);
  assert.deepEqual([g.budget({ moving: true }), g.budget({ moving: false })], [{ points: 1.2e6 }, { points: 2.5e6 }]);
  assert.ok(GOVERNOR.slowFrameMs === 22 && GOVERNOR.fastFrameMs === 12 && GOVERNOR.floorPoints === 300000);
});

// IN-TEST FAKE of universe/meta.json, shaped exactly like the contract
// (DATA-DESIGN.md A2 with the approved updates U4 and U5). Replace with the
// fixture build under tests/fixtures/universe/ when the data foundation lands.
const META_URL_FOR_TESTS = 'https://example.test/app/universe/meta.json';
function fakeMeta(change = (m) => m) {
  const sha = (n) => n.toString(16).padStart(64, '0');
  let n = 0;
  const file = (layer, tier, fraction, bytes, extra = {}) => ({
    id: tier === null ? layer : `${layer}_t${tier}`, path: `${tier === null ? layer : `${layer}_t${tier}`}.${extra.format === 'json' ? 'json' : 'upc'}`, format: 'upc1', bytes, sha256: sha(++n),
    decoded_sha256: sha(1000 + n), count: Math.round(bytes / 4), layer, tier, fraction, unit: 'Mpc', origin: 'SSB',
    simulated: layer === 'web_fill', license: 'CC BY 4.0', credit_ids: [layer === 'web_fill' ? 'simulated' : 'desi_dr1'], ...extra
  });
  const F = [[0, 0.05], [0.05, 0.10], [0.10, 0.20], [0.20, 0.40], [0.40, 0.70], [0.70, 1.00]];
  return change({
    format: 1, build: 'u-20270115-3f2a9c1', base: 'u-20270115-3f2a9c1/',
    cosmology: { name: 'Planck 2018', H0: 67.36, Om: 0.3153, D_last_scattering_Mpc: 13870.7, D_particle_horizon_Mpc: 14151.2 },
    constants: { c_kms: 299792.458, au_km: 149597870.7, pc_km: 30856775814913.673, ly_km: 9460730472580.8 },
    files: [
      ...F.map((f, t) => file('web_real', t, f, [3.7e6, 3.7e6, 7e6, 13e6, 19e6, 19e6][t])),
      ...F.slice(0, 4).map((f, t) => file('web_fill', t, f, [7e6, 6e6, 13e6, 26e6][t])),
      file('stars', 0, null, 4e5, { unit: 'pc', credit_ids: ['gaia_dr3'] }),
      file('stars', 1, null, 2e6, { unit: 'pc', credit_ids: ['gaia_dr3'] }),
      file('milkyway', 0, null, 1.6e6, { unit: 'pc', credit_ids: ['mw_model'] }),
      // A layer's only file has tier null (the data foundation's fixture build).
      file('landmarks', null, null, 25e3, { format: 'json', unit: 'Mpc', credit_ids: [] }),
      file('clusters', null, null, 2.6e6, { format: 'json', credit_ids: ['erass1'] })
    ]
  });
}

await test('universe/data: meta.json is checked before anything trusts it', () => {
  const { readMeta, META_URL } = U.data;
  assert.equal(META_URL, 'universe/meta.json');
  const meta = readMeta(fakeMeta());
  assert.ok(Object.isFrozen(meta) && Object.isFrozen(meta.files) && Object.isFrozen(meta.files[0]) && Object.isFrozen(meta.files[0].fraction));
  const bad = (change, why) => assert.throws(() => readMeta(fakeMeta(change)), why);
  bad((m) => ({ ...m, format: 2 }), /format 2/);
  bad((m) => ({ ...m, base: 'universe/other/' }), /base must be/);
  bad((m) => ({ ...m, base: '../' }), /base must be/);
  bad((m) => { m.files[0].path = '../../js/app.js'; return m; }, /bad path/);
  bad((m) => { m.files[0].path = 'https://evil.test/x.upc'; return m; }, /bad path/);
  bad((m) => { m.files[1].id = m.files[0].id; return m; }, /duplicate file id/);
  bad((m) => { m.files[1].tier = 0; return m; }, /second file for tier 0/);
  bad((m) => { m.files[0].sha256 = 'abc'; return m; }, /sha256/);
  bad((m) => { m.files[0].bytes = 0; return m; }, /bytes/);
  bad((m) => { m.files[0].format = 'zip'; return m; }, /unknown format/);
  bad((m) => { m.files[0].fraction = [0.2, 0.1]; return m; }, /fraction/);
  bad((m) => { m.files[0].tier = 1.5; return m; }, /tier must be/);
  bad((m) => { m.files.at(-1).layer = 'landmarks'; m.files.at(-1).tier = 0; return m; }, /untiered file must be its layer's only file/);
  bad((m) => { m.files[0].unit = 'furlong'; return m; }, /unknown length unit/);
  // Simulated is a layer of its own: a measured layer cannot carry the flag, nor the fill lack it.
  bad((m) => { m.files[0].simulated = true; return m; }, /simulated flag and layer disagree/);
  bad((m) => { m.files.find((f) => f.layer === 'web_fill').simulated = false; return m; }, /simulated flag and layer disagree/);
  // One source of truth for constants and for the edge.
  bad((m) => { m.constants.au_km = 149597870; return m; }, /constants\.au_km/);
  bad((m) => { m.cosmology.D_particle_horizon_Mpc = 14300; return m; }, /particle horizon/);
});

await test('universe/data: the plan obeys the equal-fraction rule on every tier, with and without the fill', () => {
  const { readMeta, planFiles, WEB_REAL, WEB_FILL } = U.data;
  const meta = readMeta(fakeMeta());
  const plan = (tier, realOnly = false, m = meta) => planFiles(m, { metaUrl: META_URL_FOR_TESTS, tier, realOnly });
  const reach = (p, layer) => Math.max(0, ...p.jobs.filter((j) => j.layer === layer).map((j) => j.fraction[1]));
  for (const [tier, f] of [['phone', 0.10], ['tablet', 0.20], ['desktop', 0.40]]) {
    const p = plan(tier);
    assert.equal(p.fraction, f);
    assert.equal(reach(p, WEB_REAL), f, `${tier}: real web fraction`);
    assert.equal(reach(p, WEB_FILL), f, `${tier}: the fill is drawn at the same fraction`);
    assert.equal(p.totalBytes, p.jobs.reduce((n, j) => n + j.bytes, 0));
  }
  // Real data only: no simulated file is even planned; a desktop then takes every real galaxy.
  for (const [tier, f] of [['phone', 0.10], ['tablet', 0.20], ['desktop', 1.0]]) {
    const p = plan(tier, true);
    assert.equal(p.fraction, f);
    assert.equal(reach(p, WEB_REAL), f);
    assert.ok(p.jobs.every((j) => !j.simulated), `${tier}: real-only plans no simulated file`);
  }
  // A build whose fill stops early holds the real web back with it.
  const shortFill = readMeta(fakeMeta((m) => { m.files = m.files.filter((f) => !(f.layer === 'web_fill' && f.tier >= 2)); return m; }));
  assert.equal(plan('desktop', false, shortFill).fraction, 0.10);
  assert.equal(reach(plan('desktop', false, shortFill), WEB_REAL), 0.10);
  assert.equal(plan('desktop', true, shortFill).fraction, 1.0, 'real-only is not bound by the fill');
  // A missing middle tier ends the chain below it: a tier is only a uniform sample on top of its predecessors.
  const gap = readMeta(fakeMeta((m) => { m.files = m.files.filter((f) => !(f.layer === 'web_real' && f.tier === 1)); return m; }));
  assert.equal(plan('desktop', false, gap).fraction, 0.05);
  // Fill tiers cut at other fractions: the pair stops only where both have a boundary.
  const coarseFill = readMeta(fakeMeta((m) => {
    m.files = m.files.filter((f) => !(f.layer === 'web_fill' && f.tier >= 1));
    m.files.find((f) => f.layer === 'web_fill').fraction = [0, 0.10];
    return m;
  }));
  const coarse = plan('desktop', false, coarseFill);
  assert.equal(coarse.fraction, 0.10);
  assert.deepEqual(coarse.jobs.filter((j) => j.chain === 'web').map((j) => `${j.id}:${j.step}`).sort(), ['web_fill_t0:0', 'web_real_t0:0', 'web_real_t1:0']);

  // Layers that are not uniform samples (stars: by priority, fraction null) follow the detail tier instead.
  const tiersOf = (p, layer) => p.jobs.filter((j) => j.layer === layer).map((j) => j.tier);
  assert.deepEqual(tiersOf(plan('phone'), 'stars'), [0]);
  assert.deepEqual(tiersOf(plan('tablet'), 'stars'), [0, 1]);
  assert.deepEqual(tiersOf(plan('desktop', true), 'stars'), [0, 1]);
  assert.throws(() => plan('watch'), /unknown tier/);
});

await test('universe/data: jobs carry what the engine needs, in the order the map opens', () => {
  const { readMeta, planFiles } = U.data;
  const p = planFiles(readMeta(fakeMeta()), { metaUrl: META_URL_FOR_TESTS, tier: 'phone' });
  // Labels first, then the whole-universe web (real and fill together), then the rest, then refinements.
  assert.deepEqual(p.jobs.map((j) => `${j.stage} ${j.id}`), ['entry landmarks', 'first web_real_t0', 'first web_fill_t0',
    'first stars_t0', 'first milkyway_t0', 'first clusters', 'refine web_real_t1', 'refine web_fill_t1']);
  const j = p.jobs.find((x) => x.id === 'web_fill_t1');
  assert.deepEqual(j, {
    id: 'web_fill_t1', url: 'https://example.test/app/universe/u-20270115-3f2a9c1/web_fill_t1.upc', format: 'upc1', layer: 'web_fill', tier: 1,
    fraction: [0.05, 0.10], bytes: 6e6, sha256: j.sha256, decodedSha256: j.decodedSha256, count: 1.5e6, simulated: true, unit: 'Mpc',
    origin: 'SSB', creditIds: ['simulated'], stage: 'refine', chain: 'web', step: 1
  });
  assert.ok(Object.isFrozen(j) && /^[0-9a-f]{64}$/.test(j.sha256) && /^[0-9a-f]{64}$/.test(j.decodedSha256));
  // Every URL lives in the build's own directory beside meta.json: immutable, cacheable by URL.
  for (const job of p.jobs) assert.ok(job.url.startsWith('https://example.test/app/universe/u-20270115-3f2a9c1/'), job.url);
  // The scene says which layers its opening view needs first.
  const near1 = planFiles(readMeta(fakeMeta()), { metaUrl: META_URL_FOR_TESTS, tier: 'phone', layerOrder: ['stars', 'milkyway'] });
  assert.deepEqual(near1.jobs.slice(0, 3).map((x) => x.id), ['landmarks', 'stars_t0', 'milkyway_t0']);
  // The engine holds no file name of its own: none appears anywhere in js/universe/.
  for (const f of readdirSync(new URL('../js/universe/', import.meta.url), { recursive: true }).filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(new URL(`../js/universe/${f}`, import.meta.url), 'utf8').replace(/\bmeta\.json/g, '');
    assert.ok(!/['"`/][\w.-]+\.(upc|bin|sbf|json|jpg|png)\b/.test(src), `js/universe/${f} names a data file`);
  }
});

// IN-TEST FAKE of parseUPC's result ({ header, count, points, attrs }; x, y,
// z, cls per point). Replace with js/universe/upc.js on the fixture build.
function fakeDecoded(job, n = 6, clsOf = () => (job.simulated ? 15 << 8 : 0)) {
  const points = new Int16Array(n * 4);
  for (let i = 0; i < n; i++) points.set([i, -i, 2 * i, clsOf(i)], i * 4);
  const header = { layer: job.layer, tier: job.tier, fraction: job.fraction, count: n, unit: job.unit, frame: 'ICRS', origin: job.origin,
    lattice: { center: [0, 0, 0], step: 0.5 }, simulated: job.simulated };
  return { header, count: n, points, attrs: {} };
}

await test('universe/data: a file must agree with the file list, its header and every point about being simulated', () => {
  const { readMeta, planFiles, verifyDecoded, SOURCE_SIMULATED, CLS_SOURCE_SHIFT, CLS_ENV_CLASSIFIED } = U.data;
  const jobs = planFiles(readMeta(fakeMeta()), { metaUrl: META_URL_FOR_TESTS, tier: 'phone' }).jobs.map((j) => ({ ...j, count: 6 }));
  const real = jobs.find((j) => j.id === 'web_real_t0'), fill = jobs.find((j) => j.id === 'web_fill_t0');
  assert.equal(SOURCE_SIMULATED, 15);
  assert.equal(CLS_ENV_CLASSIFIED, 0x80);
  verifyDecoded(real, fakeDecoded(real));
  verifyDecoded(fill, fakeDecoded(fill));
  // Other sources, kinds and the environment bits do not matter to this guard.
  verifyDecoded(real, fakeDecoded(real, 6, (i) => (i % 9) << CLS_SOURCE_SHIFT | 3 | 0x98));
  // One simulated point in a measured file, or one measured point in the fill.
  assert.throws(() => verifyDecoded(real, fakeDecoded(real, 6, (i) => (i === 4 ? 15 << 8 : 0))), /point 4 is marked simulated/);
  assert.throws(() => verifyDecoded(fill, fakeDecoded(fill, 6, (i) => (i === 2 ? 3 << 8 : 15 << 8))), /point 2 is not marked simulated/);
  // The header disagreeing with the file list.
  const lying = fakeDecoded(real); lying.header.simulated = true;
  assert.throws(() => verifyDecoded(real, lying), /header says simulated true/);
  const moved = fakeDecoded(real); moved.header.layer = 'web_fill';
  assert.throws(() => verifyDecoded(real, moved), /header says layer web_fill/);
  assert.throws(() => verifyDecoded({ ...real, count: 7 }, fakeDecoded(real)), /6 points, the file list says 7/);
  const short = fakeDecoded(real); short.points = short.points.subarray(0, 20);
  assert.throws(() => verifyDecoded(real, short), /5 points decoded/);
  // A header's lattice becomes metres once, in float64.
  const lat = U.layer.latticeOf({ unit: 'Mpc', origin: 'SSB', lattice: { center: [1, -2, 0], step: 0.5 } });
  assert.deepEqual(lat, { origin: 'SSB', centreM: [U.units.MPC_M, -2 * U.units.MPC_M, 0], stepM: 0.5 * U.units.MPC_M });
  assert.throws(() => U.layer.latticeOf({ unit: 'Mpc', origin: 'galactic', lattice: { center: [0, 0, 0], step: 1 } }), /unknown origin/);
  assert.throws(() => U.layer.latticeOf({ unit: 'Mpc', origin: 'SSB', lattice: { center: [0, 0, 0], step: 0 } }), /bad lattice/);
});

await test('universe/data: a load session delivers the real web and the fill together, and survives failures', async () => {
  const { readMeta, planFiles, createLoadSession } = U.data;
  const plan = planFiles(readMeta(fakeMeta()), { metaUrl: META_URL_FOR_TESTS, tier: 'tablet' });
  const jobs = plan.jobs.map((j) => ({ ...j, count: j.format === 'upc1' ? 6 : j.count }));
  // A fake Loader (the data stream's fetch + decode workers implement the real one).
  const run = async ({ failing = [], slow = [] } = {}) => {
    const log = [], layerEvents = [], progress = [];
    let inFlight = 0, peak = 0;
    const loader = {
      async load(job, { onProgress, signal }) {
        peak = Math.max(peak, ++inFlight);
        onProgress(job.bytes / 2);
        await new Promise((r) => setTimeout(r, slow.includes(job.id) ? 30 : 1));
        inFlight--;
        if (signal.aborted) throw new Error('aborted');
        if (failing.includes(job.id)) throw new Error('404');
        return job.format === 'upc1' ? fakeDecoded(job) : { layer: job.layer, items: [] };
      }
    };
    const session = createLoadSession({ jobs, loader });
    session.on('file', ({ job, data }) => { assert.ok(data); log.push(job.id); });
    session.on('layer', (e) => layerEvents.push(`${e.layer}:${e.state}@${e.fraction}`));
    session.on('progress', (e) => progress.push(e.loadedBytes / e.totalBytes));
    const done = new Promise((r) => session.on('done', r));
    session.start();
    session.start();
    const { failed } = await done;
    return { log, layerEvents, progress, failed: failed.map((j) => j.id), state: session.state(), peak };
  };

  const ok = await run();
  assert.equal(ok.log.length, jobs.length);
  assert.deepEqual(ok.failed, []);
  assert.equal(ok.peak, 2, 'two loads at a time: the decode pool');
  assert.ok(ok.progress.every((p, i) => p >= (ok.progress[i - 1] ?? 0) && p <= 1) && ok.progress.at(-1) === 1, 'progress climbs to 1');
  assert.deepEqual(ok.state.layers.web_real, { state: 'ready', fraction: 0.20, simulated: false });
  assert.deepEqual(ok.state.layers.web_fill, { state: 'ready', fraction: 0.20, simulated: true });
  assert.deepEqual(ok.state.layers.landmarks, { state: 'ready', fraction: 1, simulated: false });
  // Equal fraction at every moment: each real tier is delivered in the same breath as its fill tier.
  const webOrder = (r) => r.log.filter((id) => id.startsWith('web_'));
  for (const r of [ok, await run({ slow: ['web_fill_t0', 'web_fill_t2'] }), await run({ slow: ['web_real_t0', 'web_real_t1'] })]) {
    const w = webOrder(r);
    for (let t = 0; t < 3; t++) {
      assert.deepEqual(w.slice(2 * t, 2 * t + 2).sort(), [`web_fill_t${t}`, `web_real_t${t}`], `tier ${t} arrives as a pair: ${w}`);
    }
  }
  // A fill tier that fails keeps BOTH at the fraction below; nothing above it is fetched or drawn.
  const lost = await run({ failing: ['web_fill_t1'] });
  assert.deepEqual(webOrder(lost).sort(), ['web_fill_t0', 'web_real_t0']);
  assert.deepEqual(lost.failed, ['web_fill_t1']);
  assert.equal(lost.state.layers.web_real.fraction, 0.05);
  assert.equal(lost.state.layers.web_fill.fraction, 0.05);
  assert.equal(lost.state.layers.web_real.state, 'ready');
  assert.equal(lost.log.length, jobs.length - 4, 'every other layer still loads');
  // A first tier that fails marks its layer unavailable, and only that layer.
  const gone = await run({ failing: ['stars_t0'] });
  assert.equal(gone.state.layers.stars.state, 'unavailable');
  assert.ok(gone.layerEvents.includes('stars:unavailable@0'));
  assert.ok(!gone.log.includes('stars_t1') && gone.log.includes('milkyway_t0') && gone.log.includes('web_real_t2'));
  // A file that fails the simulated guard is a failed file.
  const mixed = createLoadSession({ jobs, loader: { load: async (job) => (job.format === 'upc1' ? fakeDecoded(job, 6, () => 0) : {}) } });
  const mixedDone = new Promise((r) => mixed.on('done', r));
  const delivered = [];
  mixed.on('file', ({ job }) => delivered.push(job.id));
  mixed.start();
  assert.deepEqual((await mixedDone).failed.map((j) => j.id), ['web_fill_t0']);
  assert.ok(!delivered.some((id) => id.startsWith('web_')), 'unmarked "fill" points must never be delivered, nor the real web without its fill');
  // Cancelled: silence.
  let events = 0;
  const cancelled = createLoadSession({ jobs, loader: { load: () => new Promise((r) => setTimeout(() => r({}), 5)) } });
  for (const type of ['file', 'layer', 'done', 'progress']) cancelled.on(type, () => events++);
  cancelled.start();
  cancelled.cancel();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(events, 0);
  assert.throws(() => cancelled.on('ready', () => {}), /unknown event/);
});

await test('universe/data: the fixture build reads, plans and decodes the way the demo uses it', async () => {
  const { readMeta, planFiles, verifyDecoded } = U.data;
  const { parseUPC } = await import('../js/universe/upc.js');
  const dir = new URL('../tests/fixtures/universe/', import.meta.url);
  const meta = readMeta(JSON.parse(readFileSync(new URL('meta.json', dir), 'utf8')));
  const metaUrl = new URL('meta.json', dir).href;
  const plan = planFiles(meta, { metaUrl, tier: 'phone' });
  const ids = plan.jobs.map((j) => j.id);
  assert.equal(plan.fraction, 0.10);
  for (const id of ['web_real_t0', 'web_real_t1', 'web_fill_t0', 'web_fill_t1', 'clusters', 'landmarks', 'structures']) assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes('web_real_t2') && !ids.includes('stars_near_t1'), 'the phone tier stops at f = 0.10 and star tier 0');
  // Every planned point file decodes with the foundation's parser and passes the simulated guard.
  for (const job of plan.jobs.filter((j) => j.format === 'upc1')) {
    const decoded = parseUPC(readFileSync(new URL(job.url)).buffer.slice(0));
    verifyDecoded(job, decoded);
    U.layer.latticeOf(decoded.header);
  }
  // JSON layers share one envelope; the markers read `items` with `id` and `xyz_<unit>`.
  const { markersFromEnvelope } = await import('../js/universe/markers.js');
  for (const job of plan.jobs.filter((j) => ['clusters', 'landmarks', 'structures'].includes(j.layer))) {
    const marks = markersFromEnvelope(job.layer, JSON.parse(readFileSync(new URL(job.url), 'utf8')));
    assert.ok(marks.length > 0 && marks.every((m) => m.name && m.posM.every(Number.isFinite) && m.origin === 'SSB'), job.layer);
  }
});

await test('universe/shaders: every program is built from the shared chunk; attributes extend a point, never its position', () => {
  const { pointsVertex, WEB_APPEARANCE, POINT_COLOURS, MAX_POINT_ATTRIBUTES } = U.points;
  const web = pointsVertex();
  assert.equal(web, pointsVertex(WEB_APPEARANCE));
  // The galaxy web: integers in, no extra attribute, position through the exact path.
  assert.match(web, /in ivec4 aPoint;/);
  assert.ok(!/aAttr/.test(web), 'the web declares no byte attributes: 8 bytes a point');
  assert.match(web, /gl_Position = projectEye\(eyeSpace\);/);
  assert.match(web, /vec3 eyeSpace = latticeToEye\(aPoint\.xyz\);/);
  // A simulated point takes the simulated look before any layer's appearance is consulted.
  assert.match(web, /simulated \? vec3\(0\.5804, 0\.5647, 0\.7216\) \* 0\.40 : pointLight\(/);
  assert.equal(POINT_COLOURS.simulated, '#9490b8');
  // Stars: two byte attributes, decoded with the file's scales.
  const stars = pointsVertex({ attributes: ['abs_g', 'bp_rp'], glsl: 'vec3 pointLight(int cls, vec4 value, bvec4 measured, vec3 eyeSpace) { return vec3(1.0); }' });
  assert.match(stars, /in vec4 aAttr;/);
  assert.match(stars, /uniform vec4 uAttrMin;[\s\S]*uniform vec4 uAttrScale;[\s\S]*uniform vec4 uAttrMissing;/);
  assert.match(stars, /vec3 eyeSpace = latticeToEye\(aPoint\.xyz\);/, 'attributes never touch the position');
  assert.equal(MAX_POINT_ATTRIBUTES, 4);
  assert.throws(() => pointsVertex({ attributes: ['a', 'b', 'c', 'd', 'e'], glsl: '' }), RangeError);
  // The precision rule, as far as text can hold it: in js/universe/ a float
  // vertex attribute is only ever a body-local mesh (aPos) or a point's byte attributes (aAttr).
  const dir = new URL('../js/universe/', import.meta.url);
  for (const f of readdirSync(dir, { recursive: true }).filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    for (const m of src.matchAll(/vertexAttribPointer\(([^,]+),/g)) {
      assert.ok(/attributes\.(aPos|aAttr)$|^program\.attributes\[attribute\]$/.test(m[1].trim()), `js/universe/${f}: float attribute ${m[1]}`);
    }
    for (const m of src.matchAll(/^\s*in (vec\d|float) (\w+);/gm)) {
      if (/^v[A-Z]/.test(m[2])) continue;   // a varying into a fragment shader
      assert.ok(['aPos', 'aAttr'].includes(m[2]), `js/universe/${f}: float vertex input ${m[2]}`);
    }
    assert.ok(!/uniform mat4/.test(src), `js/universe/${f}: a mat4 means a world matrix on the GPU`);
  }
});

await test('universe/mode: lazy, behind the development switch, and in step with the mode it replaces', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  // Nothing in js/universe/ may be a static import of the boot graph.
  const statics = (f) => [...read(f).matchAll(/^\s*(?:import|export)\s[^;]*?from\s*['"](\.[^'"]+)['"]/gm)].map((m) => new URL(m[1], `https://x/${f}`).pathname.slice(1));
  const seen = new Set(['js/app.js']);
  const queue = ['js/app.js'];
  while (queue.length) for (const d of statics(queue.shift())) if (!seen.has(d)) { seen.add(d); queue.push(d); }
  assert.deepEqual([...seen].filter((f) => f.startsWith('js/universe/')), [], 'js/universe/ must load only on entering the map');
  assert.ok(!/universe/.test(read('index.html')), 'index.html must not mention the map before the release is cut');
  // The one way in is the dock's switch, and only behind the development switch.
  const dock = read('js/layersdock.js');
  assert.match(dock, /universeMap\s*\?\s*await \(await import\('\.\/universe\/mode\.js'\)\)\.setUniverseMap\(v\)\s*:\s*await \(await import\('\.\/cosmos3d\.js'\)\)\.setCosmicWeb\(/);
  assert.match(dock, /readPref\('universe-dev', false\) === true/);
  const others = readdirSync(new URL('../js/', import.meta.url)).filter((f) => f.endsWith('.js') && f !== 'layersdock.js');
  for (const f of others) assert.ok(!/universe\/|universe-dev/.test(read(`js/${f}`)), `js/${f} reaches the map outside the development switch`);
  // While both modes exist they share the stylesheet's rule for sky-only controls: three copies, one list.
  const list = (src) => [...src.match(/const SKY_ONLY = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const css = [...read('css/style.css').match(/body\.cosmos-on :is\(([^)]*)\)\{ display: none !important; \}/)[1].matchAll(/#([\w-]+)/g)].map((m) => m[1]);
  assert.deepEqual(list(read('js/universe/mode.js')), list(read('js/cosmos3d.js')));
  assert.deepEqual(list(read('js/universe/mode.js')), css);
  // The mode-switch contract's names.
  const mode = read('js/universe/mode.js');
  for (const name of ['setUniverseMap', 'universeState', 'showView', 'universeDebug', 'setReleaseGrace']) assert.match(mode, new RegExp(`export (async )?function ${name}\\(`));
  assert.match(mode, /export const UNIVERSE_STATE_EVENT = 'universe:state';/);
  assert.match(dock, /addEventListener\('universe:state'/);
});

// ------------------------------------------------------------- summary ---

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  process.exitCode = 1;
}
