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

await test('Moon: the full ELP-2000/82 series reproduces Meeus example 47.a; time runs on TT', async () => {
  const P = await import('../js/planets.js');
  // Meeus, Astronomical Algorithms (2nd ed.), example 47.a: 1992 April 12, 0h TD = JDE 2448724.5.
  const m = P.moonEclipticOfDate(2448724.5);
  near(m.lambda, 133.162655, 2e-6, 'geocentric longitude, mean equinox of date');
  near(m.beta, -3.229126, 2e-6, 'geocentric latitude');
  near(m.distanceKm, 368409.7, 0.1, 'distance between the centres');
  // TT - UTC: 32.184 s plus the leap seconds in force (37 since 2017 January 1).
  assert.equal(P.ttMinusUtcSeconds(new Date('2026-12-04T00:00:00Z')), 69.184);
  assert.equal(P.ttMinusUtcSeconds(new Date('1990-06-01T00:00:00Z')), 57.184);
  assert.equal(P.ttMinusUtcSeconds(new Date('2016-12-31T23:59:59Z')), 68.184);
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

await test('overlay loop: redraws on any change, stops asking for frames once the view rests', async () => {
  const { frameDecision, REST_FRAMES } = await import('../js/overlay.js');
  const still = { sig: 'v|a', lastSig: 'v|a', engineSig: 'v', lastEngineSig: 'v', quiet: 0, fading: false, everyFrame: false, dirty: false };
  // A still view with nothing to do: no repaint, and after REST_FRAMES frames the loop stops.
  let q = 0, d;
  for (let i = 0; i < REST_FRAMES; i++) {
    d = frameDecision({ ...still, quiet: q });
    assert.equal(d.draw, false, 'nothing changed: no repaint');
    assert.equal(d.rest, i === REST_FRAMES - 1, `frame ${i}: rests only after ${REST_FRAMES} still frames`);
    q = d.quiet;
  }
  // A moving view repaints and restarts the count.
  d = frameDecision({ ...still, quiet: 100, sig: 'w|a', engineSig: 'w' });
  assert.deepEqual(d, { draw: true, quiet: 0, rest: false });
  // A layer's heartbeat (extraSig only) repaints but does not keep the loop alive.
  d = frameDecision({ ...still, quiet: REST_FRAMES, sig: 'v|b' });
  assert.deepEqual(d, { draw: true, quiet: REST_FRAMES + 1, rest: true });
  // Dirty (time change, selection, marker, resize), fades and every-frame layers repaint and never rest.
  for (const k of ['dirty', 'fading', 'everyFrame']) {
    d = frameDecision({ ...still, quiet: 500, [k]: true });
    assert.equal(d.draw, true, `${k}: repaint`);
    assert.equal(d.rest, false, `${k}: keep the loop`);
  }
  assert.equal(frameDecision({ ...still, quiet: 500, dirty: true }).quiet, 0, 'dirty restarts the still count');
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

await test('camera-owner arbiter: manual input ends only an owner that yields to it, and the evictor is told why', async () => {
  const { acquireView, releaseView, viewOwner, manualInput } = await import('../js/cameraowner.js');
  const why = [];
  acquireView('flight', (r) => why.push(['flight', r]), { yields: ['pan', 'zoom'] });
  manualInput('zoom');
  assert.equal(viewOwner(), null, 'a flight yields to a pinch or the wheel');
  acquireView('gyro', (r) => why.push(['gyro', r]), { yields: ['pan'] });
  manualInput('zoom');
  assert.equal(viewOwner(), 'gyro', 'zooming while the phone steers keeps tracking');
  manualInput('pan');
  assert.equal(viewOwner(), null, 'a drag ends gyro tracking');
  acquireView('play', (r) => why.push(['play', r]));
  manualInput('pan');
  assert.equal(viewOwner(), 'play', 'panning during playback is allowed: it keeps playing');
  acquireView('flight', (r) => why.push(['flight', r]), { yields: ['pan', 'zoom'] });
  assert.deepEqual(why, [['flight', 'manual'], ['gyro', 'manual'], ['play', 'evicted']]);
  acquireView('flight', () => why.push('refreshed'), { yields: [] });
  manualInput('pan');
  assert.equal(viewOwner(), 'flight', 're-acquiring refreshes what the owner yields to');
  releaseView('flight');
  manualInput('pan');
  assert.equal(viewOwner(), null, 'manual input with nobody holding the view does nothing');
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
      // A JSDoc type reference, `import('./x.js').Name`, loads nothing (js/types/ is only ever named this way).
      if (m[2] && /^\.(?!then\b|catch\b|finally\b)[A-Za-z_$]/.test(src.slice(m.index + m[0].length))) continue;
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
  // The type contracts (js/types/) ship nothing: never loaded, never cached.
  assert.deepEqual([...seen, ...shell].filter((f) => f.startsWith('js/types/')), [], 'js/types/ holds typedefs only: nothing may import it at run time or cache it');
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

await test('privacy: a zenith-centred view is recognised for its location and time', async () => {
  const { isZenithCentred, ZENITH_SHARE_NOTE } = await import('../js/observer.js');
  const { zenithRaDec, gmstDeg } = await import('../js/astro.js');
  assert.equal(ZENITH_SHARE_NOTE, 'This link shows roughly how far north or south you are.');
  const when = new Date('2026-03-20T04:00:00Z');
  const here = { lat: 37.8, lon: -122.4 };
  const z = zenithRaDec(here.lat, here.lon, when);
  assert.equal(isZenithCentred(z.ra, z.dec, here, when), true, 'the zenith itself');
  assert.equal(isZenithCentred(z.ra, z.dec + 1.5, here, when), true, '1.5° away still counts');
  assert.equal(isZenithCentred(z.ra, z.dec + 3, here, when), false, '3° north is not the zenith');
  assert.equal(isZenithCentred(z.ra + 3 / Math.cos(z.dec * Math.PI / 180), z.dec, here, when), false, '3° east is not the zenith');
  assert.equal(isZenithCentred(z.ra, z.dec, null, when), false, 'no location, no note');
  assert.equal(isZenithCentred(z.ra, z.dec, undefined, when), false, 'no location, no note');
  assert.equal(isZenithCentred(z.ra, z.dec, here, new Date(when.getTime() + 3600e3)), false, 'an hour later the zenith has moved on');
  // Across the 0h/24h wrap: a longitude that puts local sidereal time at 0.5°.
  const lon = ((0.5 - gmstDeg(when)) % 360 + 540) % 360 - 180;
  const wrapObs = { lat: 10, lon };
  assert.ok(Math.abs(zenithRaDec(10, lon, when).ra - 0.5) < 1e-6);
  assert.equal(isZenithCentred(359.5, 10, wrapObs, when), true, 'RA 23h58m is 1° from a zenith at RA 0h02m');
  assert.equal(isZenithCentred(357, 10, wrapObs, when), false, '3.5° across the wrap is not');
  // Near the poles RA hardly matters: any RA at Dec 89° is within 2° of a zenith at 89.9°.
  const polar = { lat: 89.9, lon: 0 };
  for (const ra of [0, 90, 180, 270]) assert.equal(isZenithCentred(ra, 89, polar, when), true, `RA ${ra} at Dec 89 near the north pole`);
  assert.equal(isZenithCentred(0, 86, polar, when), false, 'Dec 86 is ~4° from a zenith at 89.9');
  assert.equal(isZenithCentred(123, -89.5, { lat: -89.9, lon: 45 }, when), true, 'south pole');
  assert.equal(isZenithCentred(123, 89.5, { lat: -89.9, lon: 45 }, when), false, 'the other pole');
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

await test('net: combineSignals aborts when either source does, and lets go of its sources', async () => {
  const { combineSignals, isAbort, fetchFromMirrors, resetMirrorState } = await import('../js/net.js');
  // A source that counts its live abort listeners.
  const counted = () => {
    const ctrl = new AbortController();
    let live = 0;
    const add = ctrl.signal.addEventListener.bind(ctrl.signal), remove = ctrl.signal.removeEventListener.bind(ctrl.signal);
    ctrl.signal.addEventListener = (t, fn, o) => { if (t === 'abort') live++; add(t, fn, o); };
    ctrl.signal.removeEventListener = (t, fn, o) => { if (t === 'abort') live--; remove(t, fn, o); };
    return { ctrl, live: () => live };
  };
  for (const which of [0, 1]) {
    const a = counted(), b = counted();
    const both = combineSignals(a.ctrl.signal, b.ctrl.signal);
    assert.ok(!both.signal.aborted, 'neither source aborted yet');
    assert.equal(a.live() + b.live(), 2, 'one listener on each source');
    [a, b][which].ctrl.abort(`why-${which}`);
    assert.ok(both.signal.aborted, `aborting source ${which} aborts the combined signal`);
    assert.equal(both.signal.reason, `why-${which}`, 'with that source\'s reason');
    assert.equal(a.live() + b.live(), 0, 'an abort removes every listener');
  }
  {
    const a = counted(), b = counted();
    const both = combineSignals(a.ctrl.signal, null, b.ctrl.signal, undefined);
    both.dispose();
    assert.equal(a.live() + b.live(), 0, 'dispose() removes every listener');
    a.ctrl.abort();
    assert.ok(!both.signal.aborted, 'a disposed combination no longer follows its sources');
    both.dispose(); // twice is harmless
  }
  {
    const a = new AbortController();
    a.abort('early');
    const both = combineSignals(a.signal, new AbortController().signal);
    assert.ok(both.signal.aborted && both.signal.reason === 'early', 'an already-aborted source aborts at once');
  }
  // In fetchFromMirrors: a caller's abort cancels the request in flight
  // (the timeout still applies too) and never moves on to the next mirror.
  resetMirrorState();
  const calls = [];
  const hang = (url, init) => new Promise((resolve, reject) => {
    calls.push(url);
    init.signal.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
  });
  const caller = new AbortController();
  const p = fetchFromMirrors('simbadTap', (b) => b, { fetchImpl: hang, signal: caller.signal });
  await Promise.resolve();
  caller.abort('newer');
  let err = null;
  try { await p; } catch (e) { err = e; }
  assert.ok(isAbort(err) && err.kind === 'aborted', `an aborted lookup rejects with an AbortError, got ${err?.name} ${err?.kind}`);
  assert.equal(calls.length, 1, 'the next mirror is not asked for a lookup its caller aborted');
  calls.length = 0;
  err = null;
  try { await fetchFromMirrors('simbadTap', (b) => b, { fetchImpl: hang, timeoutMs: 10, signal: new AbortController().signal }); } catch (e) { err = e; }
  assert.ok(err && err.kind === 'unreachable' && /timed out/.test(err.cause?.message) && calls.length > 1,
    `a timeout with a live caller signal is still a timeout that moves on: ${err?.kind} ${err?.cause?.message} ${calls.length}`);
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

await test('release gate: every push runs the required checks, and only a commit that passed them all is published', () => {
  const wf = (f) => repoFile(`.github/workflows/${f}`);
  // The job block of `id` in a workflow: from "  id:" to the next job.
  const job = (text, id) => (new RegExp(`\\n  ${id}:\\n([\\s\\S]*?)(?=\\n  [\\w-]+:\\n|$)`).exec(text) || [])[1] || '';
  const gate = wf('checks.yml');
  assert.match(gate, /\non:\n  push:\n    branches: \['\*\*'\]\n/, 'every push to every branch, no path filter: a required check must exist on every commit');
  assert.match(job(gate, 'unit'), /uses: \.\/\.github\/workflows\/unit-tests\.yml/);
  assert.match(job(gate, 'static'), /uses: \.\/\.github\/workflows\/lint\.yml/);
  assert.match(job(gate, 'browser'), /uses: \.\/\.github\/workflows\/browser-tests\.yml/);
  // The checks run in the gate only, never a second time from their own push trigger.
  for (const f of ['unit-tests.yml', 'lint.yml', 'browser-tests.yml']) {
    assert.match(wf(f), /\non:\n  workflow_call:/, `${f} is called by the gate`);
    assert.doesNotMatch(wf(f), /\n  push:/, `${f} must not run on push by itself`);
  }
  for (const i of [1, 2, 3, 4]) assert.ok(wf('browser-tests.yml').includes(`{ engine: chromium, shard: ${i}/4 }`), `Chromium shard ${i} of 4`);
  // A quote inside a single-quoted description once made a whole workflow file invalid (no dispatch, no run).
  for (const f of ['checks.yml', 'browser-tests.yml', 'universe-build.yml', 'universe-dev.yml', 'data-refresh.yml']) {
    for (const [i, line] of wf(f).split('\n').entries()) {
      const m = /^\s+(?:description|name): '(.*)'\s*$/.exec(line);
      if (m) assert.ok(!/(^|[^'])'([^']|$)/.test(m[1]), `${f}:${i + 1} has an unescaped quote inside a quoted string`);
    }
  }
  for (const i of [1, 2, 3, 4]) assert.ok(wf('browser-tests.yml').includes(`{ engine: webkit, shard: ${i}/4 }`), `WebKit shard ${i} of 4`);
  assert.match(wf('browser-tests.yml'), /SHARD: \$\{\{ matrix\.shard \}\}/, 'the shard reaches the runner');
  // One name for branch protection: it runs always and fails unless all three succeeded.
  assert.match(job(gate, 'gate'), /name: All checks passed\n    needs: \[unit, static, browser\]\n    if: always\(\)/);
  assert.match(job(gate, 'gate'), /\[ "\$RESULTS" = "success success success" \]/);
  assert.match(wf('lint.yml'), /npm run typecheck/, 'the type check');
  // Publishing needs every check, on the live branch, and only once Pages publishes from Actions.
  const build = job(gate, 'build');
  assert.match(build, /needs: \[unit, static, browser, pages-source\]/);
  assert.match(build, /if: needs\.pages-source\.outputs\.build_type == 'workflow'\n/, 'no status function in the condition: every need must have succeeded');
  assert.match(job(gate, 'pages-source'), /if: github\.ref == 'refs\/heads\/claude\/deep-sky-atlas-81s2ak'/);
  assert.match(job(gate, 'deploy'), /needs: build\n/);
  assert.match(job(gate, 'promote'), /needs: \[unit, static, browser, gate\]/);
  // Workflow commits start no workflow: both bots ask for the gate.
  assert.match(wf('data-refresh.yml'), /HEAD:refs\/heads\/\$CANDIDATE"\n\s+gh api -X POST "repos\/\$GITHUB_REPOSITORY\/actions\/workflows\/checks\.yml\/dispatches"/);
  assert.match(wf('universe-build.yml'), /actions\/workflows\/checks\.yml\/dispatches/);
});

await test('browser suite: no waitForFunction predicate is async (a promise is truthy: it would pass at once)', () => {
  const src = repoFile('tests/browser/run.mjs');
  const bad = src.split('\n').map((l, i) => [l, i + 1]).filter(([l]) => /waitForFunction\(\s*async\b/.test(l)).map(([l, n]) => `run.mjs:${n}: ${l.trim()}`);
  assert.deepEqual(bad, [], `async waitForFunction predicates never wait:\n  ${bad.join('\n  ')}`);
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

await test('test hooks: one module, and the app keeps no window.__ globals (the Easter egg excepted)', () => {
  // Every test and debugging hook goes through js/testhooks.js. The only
  // window.__ left in the app is the Easter egg's own, which the owner asked
  // to keep exactly as it is.
  const found = [];
  for (const f of [...appSources(), 'sw.js', 'index.html']) {
    repoFile(f).split('\n').forEach((l, i) => {
      if (/\b(?:window|globalThis|self)\.__\w/.test(l) && !(f === 'js/timeui.js' && /window\.__eggWanted = want;/.test(l)) && f !== 'js/testhooks.js') found.push(`${f}:${i + 1}: ${l.trim()}`);
    });
  }
  assert.deepEqual(found, [], `window.__ globals in the app: use js/testhooks.js instead:\n  ${found.join('\n  ')}`);
  // The facts are written for the suite and never read back by the app.
  for (const f of appSources().filter((x) => x !== 'js/testhooks.js')) {
    const reads = repoFile(f).split('\n').filter((l) => /\bfacts\.\w+/.test(l) && !/\bfacts\.\w+(\s*=[^=]|\+\+)/.test(l));
    assert.deepEqual(reads, [], `${f} reads a test fact: facts are written for the suite, never acted on`);
  }
  // The boot cover cannot import the module; it must read the same key.
  const key = /TESTHOOKS_KEY = '([^']+)'/.exec(repoFile('js/testhooks.js'))?.[1];
  assert.ok(key && repoFile('js/bootbar.js').includes(`sessionStorage.getItem('${key}')`), 'js/bootbar.js must read the overrides under the same key');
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
  points: await import('../js/universe/shaders/points.js'),
  exposure: await import('../js/universe/exposure.js'),
  chunks: await import('../js/universe/chunks.js')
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

  // The rungs themselves: the scale ladder's test below.
  assert.ok(SCALE_RUNGS.every((r) => r.logD > RAIL_LOG_MIN && r.logD < RAIL_LOG_MAX));
  assert.equal(railFraction(RAIL_LOG_MIN), 0);
  assert.equal(railFraction(40), 1);
  assert.equal(nearestRung(12).name, 'Solar System');
  assert.equal(nearestRung(U.camera.LOG_D_MAX).name, 'Observable universe');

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

await test('universe/scale: the scale ladder is the owner\'s seven scales with JOURNEY.md 2\'s distances; the current rung is the nearest', () => {
  const { SCALE_RUNGS, nearestRung } = U.scale;
  // The table of JOURNEY.md section 2, read from the document itself.
  const doc = readFileSync(new URL('../docs/universe/JOURNEY.md', import.meta.url), 'utf8');
  const section = doc.slice(doc.indexOf('## 2. The seven scales'), doc.indexOf('## 3.'));
  const rows = section.split('\n').filter((l) => /^\| [A-Z]/.test(l) && !/^\| Rung/.test(l)).map((l) => l.split('|').map((c) => c.trim()));
  assert.equal(rows.length, 7);
  assert.deepEqual(SCALE_RUNGS.map((r) => r.name), rows.map((r) => r[1]));
  // The owner's words (NEXT-CHAT-PROMPT item 4), in order.
  assert.deepEqual(SCALE_RUNGS.map((r) => r.name.toLowerCase()),
    ["earth's surface", 'solar system', 'nearby star systems', 'milky way', 'local group', 'cosmic web', 'observable universe']);
  for (const [i, r] of SCALE_RUNGS.entries()) {
    const cell = rows[i][2];
    if (cell === '(the sky view)') {
      // The sky view is not a map distance: the rung flies to the Earth view (focus Earth, 30,000 km) and lands.
      assert.ok(r.lands, `${r.name} lands in the sky`);
      assert.equal(r.logD, U.camera.VIEWS.earth.logD);
    } else {
      assert.ok(!r.lands, `${r.name} stays in the map`);
      assert.equal(r.logD, Number(cell.split(' ')[0]), `${r.name}: ${cell}`);
    }
    assert.doesNotMatch(r.name, /parsec|pc\b/i);
  }
  // Which rung is current: on each rung, between rungs (nearest in log distance; the midpoint goes out), beyond the ends.
  for (const r of SCALE_RUNGS) assert.equal(nearestRung(r.logD).id, r.id, `on ${r.name}`);
  const at = (/** @type {number} */ logD) => nearestRung(logD).name;
  assert.equal(at(9), "Earth's surface");
  assert.equal(at(11), 'Solar System');
  assert.equal(at(15), 'Solar System');
  assert.equal(at(15.1), 'Nearby star systems');
  assert.equal(at((17.3 + 20.9) / 2), 'Milky Way');
  assert.equal(at(21.8), 'Milky Way');
  assert.equal(at(21.9), 'Local Group');
  assert.equal(at(24.3), 'Cosmic web');
  assert.equal(at(26.4), 'Observable universe');
  assert.equal(at(6.5), "Earth's surface");
  assert.equal(at(U.camera.LOG_D_MIN_EARTH), "Earth's surface");
  assert.equal(at(U.camera.LOG_D_MAX), 'Observable universe');
  assert.equal(at(40), 'Observable universe');
});

await test('universe/camera: a flight lands exactly on its target along the van Wijk-Nuij path, in 0.9 to 7 s; stop() leaves it where it is', async () => {
  const { createNavigator, flightPath, flightSeconds } = U.camera;
  const { createCamera, VIEWS } = U.camera;
  // Every ladder flight from every rung: arrival is exact, the time is the design's, the zoom never leaves the two ends' range by more than the path's lift.
  const rungs = U.scale.SCALE_RUNGS;
  for (const a of rungs) {
    for (const b of rungs) {
      const cam = createCamera({ ...VIEWS.whole, logD: a.logD });
      const nav = createNavigator(cam);
      const { done } = nav.flyTo({ focus: [0, 0, 0], logD: b.logD });
      let t = 0;
      const seen = [];
      while (nav.step(t)) { seen.push(cam.view().logD); t += 16; }
      assert.equal(await done, true);
      assert.equal(cam.view().logD, b.logD, `${a.name} -> ${b.name}`);
      const secs = flightSeconds(flightPath([0, 0, 0], a.logD, [0, 0, 0], b.logD).S);
      assert.ok(Math.abs(t / 1000 - secs) < 0.02 && secs >= 0.9 && secs <= 7, `${a.name} -> ${b.name}: ${t} ms`);
      // A pure zoom is monotonic in log distance.
      for (let i = 1; i < seen.length; i++) assert.ok((seen[i] - seen[i - 1]) * (b.logD - a.logD) >= -1e-12);
    }
  }
  // A flight with a pan (from a focus 1 Mpc away to Earth) zooms out on the way and lands exactly on Earth.
  const cam = createCamera({ focus: [3.0857e22, 0, 0], logD: 21, yaw: 0.2, pitch: 0.1 });
  const nav = createNavigator(cam);
  const flight = nav.flyTo({ focus: [0, 0, 0], logD: 12.85 });
  let t = 0, top = -Infinity;
  while (nav.step(t)) { top = Math.max(top, cam.view().logD); t += 16; }
  assert.equal(await flight.done, true);
  assert.deepEqual([...cam.view().focus], [0, 0, 0]);
  assert.equal(cam.view().logD, 12.85);
  assert.ok(top > 21.5, `the path rises above both ends: ${top}`);
  assert.ok(Math.abs(cam.view().yaw - 0.2) < 1e-12 && Math.abs(cam.view().pitch - 0.1) < 1e-12, 'the orientation is kept');
  // stop(): the camera stays where the flight had it, and done says false.
  const nav2 = createNavigator(cam);
  const f2 = nav2.flyTo({ logD: 27 });
  nav2.step(0); nav2.step(1000);
  const mid = cam.view().logD;
  assert.ok(mid > 12.85 && mid < 27, `mid-flight at ${mid}`);
  nav2.stop();
  assert.equal(nav2.step(2000), false);
  assert.equal(cam.view().logD, mid);
  assert.equal(await f2.done, false);
  // A new flight replaces one in progress; with animations off a flight is a jump.
  const f3 = nav2.flyTo({ logD: 20 });
  const f4 = nav2.flyTo({ logD: 22 });
  assert.equal(await f3.done, false);
  while (nav2.step(t)) t += 16;
  assert.equal(await f4.done, true);
  const still = createNavigator(cam, { animate: () => false });
  const f5 = still.flyTo({ logD: 17.3 });
  assert.equal(cam.view().logD, 17.3);
  assert.equal(await f5.done, true);
  assert.equal(still.step(0), false);
});

await test('universe/camera: the Earth button reads "Dive to Earth" away from the Earth view (and mid-dive) and "Land" at it; the dive ends there with L facing you', async () => {
  const { earthButton, atEarthView, diveTarget, createCamera, createNavigator, VIEWS, EARTH_VIEW_BAND } = U.camera;
  const { raDecToVec, zenithRaDec } = await import('../js/astro.js');
  const DIVE = { action: 'dive', label: 'Dive to Earth' }, LAND = { action: 'land', label: 'Land' };
  const pick = (/** @type {any} */ b) => ({ action: b.action, label: b.label });
  const rung = U.scale.SCALE_RUNGS[0].logD;
  assert.equal(VIEWS.earth.logD, rung, 'the Earth view is the "Earth\'s surface" rung');
  // Mid-flight at the Earth view (a flight leaving it, or a dive's last frames): still the dive, until settled.
  assert.deepEqual(pick(earthButton(VIEWS.earth, true)), DIVE);
  // Far, at every scale, focus Earth: the dive.
  for (const r of U.scale.SCALE_RUNGS.slice(1)) assert.deepEqual(pick(earthButton({ ...VIEWS.earth, logD: r.logD })), DIVE, r.name);
  assert.deepEqual(pick(earthButton(VIEWS.whole)), DIVE, 'the whole universe');
  // A focus elsewhere (Andromeda, 2.4e22 m), even at the Earth view's distance: the dive.
  const M31 = [1.9e22, 0.9e22, 1.1e22];
  assert.deepEqual(pick(earthButton({ focus: M31, logD: 21.5, yaw: 1, pitch: 0.2 })), DIVE);
  assert.deepEqual(pick(earthButton({ focus: M31, logD: rung, yaw: 1, pitch: 0.2 })), DIVE);
  // At the Earth view, any side: Land; inside its band too; just outside it, the dive.
  for (const [yaw, pitch] of [[0.6, 0.3], [-2, -1.2], [3, 1.4]]) assert.deepEqual(pick(earthButton({ focus: [0, 0, 0], logD: rung, yaw, pitch })), LAND);
  assert.deepEqual(pick(earthButton({ focus: [1e4, 0, 0], logD: rung + 0.04, yaw: 0, pitch: 0 })), LAND);
  assert.deepEqual(pick(earthButton({ focus: [0, 0, 0], logD: rung + EARTH_VIEW_BAND.logD + 0.01, yaw: 0, pitch: 0 })), DIVE);
  assert.deepEqual(pick(earthButton({ focus: [0, 0, 0], logD: rung - EARTH_VIEW_BAND.logD - 0.01, yaw: 0, pitch: 0 })), DIVE);
  assert.deepEqual(pick(earthButton({ focus: [0, 0.02 * 10 ** rung, 0], logD: rung, yaw: 0, pitch: 0 })), DIVE);
  // Labelled: the accessible name starts with the visible words and changes with them; a title says what a press does.
  for (const b of [earthButton(VIEWS.whole), earthButton(VIEWS.earth)]) assert.ok(b.aria.startsWith(b.label) && b.aria.length > b.label.length && b.title.length > 0, JSON.stringify(b));
  assert.notEqual(earthButton(VIEWS.whole).aria, earthButton(VIEWS.earth).aria);
  // A dive from Andromeda: "Dive to Earth" all the way (mid-flight too), "Land" on arrival at the rung, focus Earth.
  const date = new Date('2026-12-04T20:00:00Z');
  const observer = { lat: 51.5, lon: -0.1 };
  const cam = createCamera({ focus: M31, logD: 21.5, yaw: 1, pitch: 0.2 });
  const nav = createNavigator(cam);
  const { done } = nav.flyTo(diveTarget(cam.view(), observer, date));
  let t = 0, steps = 0;
  while (nav.step(t)) { assert.deepEqual(pick(earthButton(cam.view(), nav.flying())), DIVE, `mid-dive at ${cam.view().logD}`); t += 16; steps++; }
  assert.equal(nav.flying(), false);
  assert.ok(steps > 30 && t <= 7000 + 16, `one flight of up to 7 s: ${t} ms`);
  assert.equal(await done, true);
  assert.deepEqual([...cam.view().focus], [0, 0, 0]);
  assert.ok(Math.abs(cam.view().logD - rung) <= 0.01 && atEarthView(cam.view()));
  assert.deepEqual(pick(earthButton(cam.view())), LAND);
  // L facing you: the eye is straight above the observer's place at that instant.
  const z = zenithRaDec(observer.lat, observer.lon, date), L = raDecToVec(z.ra, z.dec);
  const v = cam.view(), back = [Math.cos(v.pitch) * Math.cos(v.yaw), Math.cos(v.pitch) * Math.sin(v.yaw), Math.sin(v.pitch)];
  near(back[0] * L[0] + back[1] * L[1] + back[2] * L[2], 1, 1e-12, 'the eye is over L');
  // Without a location, the side of Earth already facing the camera stays facing it.
  const keep = diveTarget({ focus: M31, logD: 21.5, yaw: 1, pitch: 0.2 }, null, date);
  assert.deepEqual([keep.yaw, keep.pitch, keep.logD, ...keep.focus], [1, 0.2, rung, 0, 0, 0]);
  // Stopped mid-dive, the button offers the dive again; with animations off the dive is a jump.
  const cam2 = createCamera(VIEWS.whole), nav2 = createNavigator(cam2);
  nav2.flyTo(diveTarget(cam2.view(), null, date));
  nav2.step(0); nav2.step(1500);
  nav2.stop();
  assert.deepEqual(pick(earthButton(cam2.view())), DIVE, `stopped at ${cam2.view().logD}`);
  const cam3 = createCamera(VIEWS.whole);
  createNavigator(cam3, { animate: () => false }).flyTo(diveTarget(cam3.view(), null, date));
  assert.deepEqual(pick(earthButton(cam3.view())), LAND);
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

await test('universe/handover: H8 brightness from the eye under an exposure that deepens smoothly with scale; H9 and H7', () => {
  const H = U.handover;
  const { PC_M, MPC_M } = U.units;
  // Apparent magnitude: equal at 10 pc, 5 fainter per factor of 10 in distance.
  assert.equal(H.apparentMagnitude(4.8, 10 * PC_M), 4.8);
  assert.ok(Math.abs(H.apparentMagnitude(4.8, 100 * PC_M) - 9.8) < 1e-12);
  // The exposure: the naked eye's limit near home, deeper with scale, flat beyond the ends.
  assert.equal(H.magLimit(1e7), 6.5); assert.equal(H.magLimit(1e15), 6.5); assert.equal(H.magLimit(1e30), 30);
  let last = -Infinity;
  for (let x = 14; x <= 26; x += 0.01) {
    const m = H.magLimit(10 ** x);
    assert.ok(m >= last - 1e-12, 'monotonic');
    if (last > -Infinity) assert.ok(m - last <= H.MAX_EXPOSURE_SLOPE * 0.01 + 1e-9, `at most ${H.MAX_EXPOSURE_SLOPE} magnitudes a decade at 10^${x.toFixed(2)}`);
    last = m;
  }
  // Light: 0 at the limit, full MAG_RANGE brighter, linear between.
  const lim = 6.5;
  assert.equal(H.apparentLight(lim, 10 * PC_M, lim), 0);
  assert.equal(H.apparentLight(lim - H.MAG_RANGE, 10 * PC_M, lim), 1);
  assert.equal(H.apparentLight(lim - H.MAG_RANGE / 2, 10 * PC_M, lim), 0.5);
  // Seen from Earth, a Sun-like star at 1.3 pc is a bright naked-eye star; at 300 pc it is gone.
  assert.ok(H.apparentLight(4.8, 1.3 * PC_M, H.magLimit(1e7)) > 0.5);
  assert.equal(H.apparentLight(4.8, 300 * PC_M, H.magLimit(1e7)), 0);
  // At the Local Group's scale (eye about 1.8 Mpc out) Andromeda is full and a dwarf at 1 Mpc shows, fainter.
  const lg = H.magLimit(10 ** 22.75);
  assert.equal(H.apparentLight(-21, 2 * MPC_M, lg), 1);
  const dwarf = H.apparentLight(-8, 1.8 * MPC_M, lg);
  assert.ok(dwarf > 0.2 && dwarf < 0.9, `dwarf ${dwarf}`);
  // H9: luminosity below 10^23.5, census above 10^24, half a decade between (H6).
  assert.equal(H.censusWeight(10 ** 23.4), 0); assert.equal(H.censusWeight(10 ** 24.1), 1);
  assert.equal(H.CENSUS_TO_LOG - H.CENSUS_FROM_LOG, H.MIN_FADE_DECADES);
  // H7: the hole in eye space, units of d; none when there is nothing to mask.
  const fs = U.camera.frameState({ focus: [0, 0, 0], logD: 24, yaw: 0.3, pitch: 0.2 }, PHONE_VIEW);
  const h = H.holeUniform(fs, { centreM: [0, 0, 0], radiusM: 13 * MPC_M });
  assert.ok(Math.abs(Math.hypot(h[0], h[1], h[2]) - 1) < 1e-12 && Math.abs(h[3] - 13 * MPC_M / 1e24) < 1e-15);
  assert.deepEqual(H.holeUniform(fs, null), [0, 0, 0, 0]);
});

await test('universe/localgroup: LVDB items become an int32 lattice with magnitude, size, kind and the sphere the web leaves to them', async () => {
  const LG = await import('../js/universe/localgroup.js');
  const { MPC_M, PC_M } = U.units;
  const env = {
    layer: 'localvolume', unit: 'Mpc', origin: 'SSB', outer_radius_Mpc: 13,
    items: [
      { id: 'curated:milky_way', name: 'Milky Way', kind: 'spiral', MV: -21, xyz_Mpc: [0, 0, 0.008] },
      { id: 'lvdb:m31', name: 'Andromeda', kind: 'spiral', MV: -21.5, rhalf_arcmin: 60, dist_kpc: 776.25, xyz_Mpc: [0.6, 0.12, 0.47] },
      { id: 'lvdb:dra', name: 'Draco', kind: 'dwarf_spheroidal', MV: -8.8, rhalf_arcmin: null, dist_kpc: 76, xyz_Mpc: [-0.004, 0.062, 0.043] },
      { id: 'lvdb:x', name: 'No brightness', kind: 'dwarf_irregular', MV: null, xyz_Mpc: [1, 2, 3] }
    ]
  };
  const r = LG.localVolumePoints(env);
  assert.equal(r.count, 3, 'the Milky Way is drawn by its own layer, not as a point');
  assert.ok(r.set.points instanceof Int32Array && r.set.points.length === 12 && r.set.simulated === false);
  assert.equal(r.set.lattice.stepM, PC_M);
  assert.equal(r.set.points[0], Math.round(0.6 * MPC_M / PC_M));
  const cls = (i) => r.set.points[i * 4 + 3];
  assert.equal(cls(0) & 7, 0, 'a spiral is a plain galaxy'); assert.equal(cls(1) & 7, U.data.KIND_RED_GALAXY, 'a dwarf spheroidal is drawn amber');
  assert.equal((cls(0) >> 8) & 15, 8, 'source: LVDB'); assert.ok(cls(0) & 0x40, 'distance independent of redshift');
  const s = LG.LOCALVOLUME_ATTR_SCALES;
  const value = (name, i) => s[name].min + r.set.attrs[name][i] / s[name].max_bin * (s[name].max - s[name].min);
  assert.ok(Math.abs(value('abs_mag', 0) + 21.5) < 0.06 && Math.abs(value('abs_mag', 1) + 8.8) < 0.06);
  assert.equal(r.set.attrs.abs_mag[2], s.abs_mag.missing, 'no M_V: stored as not measured');
  // Andromeda's half-light radius: 776.25 kpc x tan(1 deg) = 13.55 kpc.
  assert.ok(Math.abs(LG.halfLightRadiusPc(env.items[1]) - 13549.5) < 1);
  assert.ok(Math.abs(10 ** value('log_glow_radius_pc', 0) / (2 * 13549.5) - 1) < 0.03, 'the glow: twice the half-light radius');
  assert.equal(r.set.attrs.log_glow_radius_pc[1], s.log_glow_radius_pc.missing, 'no angular size: a point');
  // RC3 fills what LVDB lacks, never more: its isophotal radius is the glow; its M_V names the galaxy.
  const filled = LG.localVolumePoints({ ...env, items: [{ id: 'lvdb:m_031', name: 'Andromeda Galaxy (M31)', kind: 'spiral', MV: null, MV_rc3: -21.2,
    rhalf_arcmin: null, r25_arcmin: 95.3, dist_kpc: 776.25, xyz_Mpc: [0.573, 0.108, 0.512] }] });
  const fv = (name) => s[name].min + filled.set.attrs[name][0] / s[name].max_bin * (s[name].max - s[name].min);
  assert.ok(Math.abs(fv('abs_mag') + 21.2) < 0.06);
  assert.ok(Math.abs(10 ** fv('log_glow_radius_pc') / (776250 * Math.tan(95.3 / 60 * Math.PI / 180)) - 1) < 0.03);
  assert.equal(filled.markers[0].absMag, -21.2);
  // Names follow the galaxy's own light: shown at the Local Group's scale, gone once H9 has merged it into the web.
  const M = await import('../js/universe/markers.js');
  const named = (logD) => M.placeMarkers(U.camera.frameState({ focus: [0.573, 0.108, 0.512].map((x) => x * MPC_M), logD, yaw: 0.9, pitch: 0.35 }, PHONE_VIEW),
    filled.markers).length;
  assert.equal(named(22.75), 1); assert.equal(named(24.2), 0);
  assert.equal(LG.absoluteMagnitude({ MV: -9, MV_rc3: -12 }), -9, "LVDB's value first");
  assert.deepEqual(r.markers.map((m) => m.name), ['Andromeda'], 'named from M_V -14 and brighter');
  assert.deepEqual(r.hole, { origin: 'SSB', radiusM: 13 * MPC_M });
  assert.equal(LG.localVolumePoints({ ...env, outer_radius_Mpc: undefined }).hole, null, 'no stated extent: the web is not cut');
});

await test('universe/solarsystem: bodies at the clock, orbit guides closed and to scale, markers with radius and parent', async () => {
  const SS = await import('../js/universe/solarsystem.js');
  const { AU_M } = U.units;
  const date = new Date('2026-12-04T12:00:00Z');
  const p = SS.bodyPositions(date);
  const r = (v) => Math.hypot(...v);
  assert.deepEqual(p.earth, [0, 0, 0], 'Earth is the world origin');
  assert.ok(Math.abs(r(p.sun) / AU_M - 1) < 0.02, 'the Sun about 1 AU away');
  assert.ok(r(p.moon) > 356e6 && r(p.moon) < 407e6, 'the Moon inside its perigee-apogee range');
  for (const id of ['mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto']) assert.ok(r(p[id]) > 0.2 * AU_M, id);
  const o = SS.orbitGuides(date);
  const earth = o.earth, n = earth.length / 3;
  for (let i = 0; i < n; i++) assert.ok(Math.abs(Math.hypot(earth[i * 3], earth[i * 3 + 1], earth[i * 3 + 2]) - 1) < 0.02, 'Earth orbit about 1 AU');
  // Jupiter's position at the clock lies on its orbit guide (both from the same elements), to well under 0.1 AU.
  const jHelio = p.jupiter.map((x, k) => (x - p.sun[k]) / AU_M);
  let best = Infinity;
  for (let i = 0; i < o.jupiter.length / 3; i++) best = Math.min(best, Math.hypot(o.jupiter[i * 3] - jHelio[0], o.jupiter[i * 3 + 1] - jHelio[1], o.jupiter[i * 3 + 2] - jHelio[2]));
  assert.ok(best < 0.1, `Jupiter sits on its guide: ${best.toFixed(3)} AU`);
  const m = SS.bodyMarkers(p);
  assert.equal(m.find((x) => x.id === 'body:moon').parentId, 'home:earth');
  assert.equal(m.find((x) => x.id === 'body:mars').parentId, 'body:sun');
  assert.ok(!m.find((x) => x.id === 'body:earth'), "Earth's marker is the map's own");
  assert.ok(m.every((x) => x.radiusM > 0));
});

await test('universe/solarsystem: Earth turns by sidereal time (the sky view\'s zenith), the Moon keeps longitude 0 toward Earth', async () => {
  const SS = await import('../js/universe/solarsystem.js');
  const { zenithRaDec, raDecToVec } = await import('../js/astro.js');
  const date = new Date('2026-12-04T21:30:00Z');
  const R = SS.earthRotation(date);
  const apply = (m, v) => [0, 1, 2].map((i) => m[i] * v[0] + m[3 + i] * v[1] + m[6 + i] * v[2]);   // column-major
  // An observer at 51.5 N, 0.1 W: their point on the globe, turned into the world, is the sky view's zenith direction.
  const lat = 51.5, lon = -0.1;
  const body = [Math.cos(lat * Math.PI / 180) * Math.cos(lon * Math.PI / 180), Math.cos(lat * Math.PI / 180) * Math.sin(lon * Math.PI / 180), Math.sin(lat * Math.PI / 180)];
  const z = zenithRaDec(lat, lon, date);
  const want = raDecToVec(z.ra, z.dec), got = apply(R, body);
  assert.ok(Math.hypot(got[0] - want[0], got[1] - want[1], got[2] - want[2]) < 1e-9, `observer's side faces their zenith: ${got} vs ${want}`);
  // The Moon: longitude 0 (body +X) points from the Moon to Earth's centre; its north is near the ecliptic pole.
  const moonPos = [2.1e8, -2.9e8, -1.4e8];
  const M = SS.moonRotation(moonPos);
  const toEarth = moonPos.map((x) => -x / Math.hypot(...moonPos));
  const x = apply(M, [1, 0, 0]);
  assert.ok(Math.hypot(x[0] - toEarth[0], x[1] - toEarth[1], x[2] - toEarth[2]) < 1e-12, 'the near side faces Earth');
  const north = apply(M, [0, 0, 1]), eps = 84381.448 / 3600 * Math.PI / 180;
  const pole = [0, -Math.sin(eps), Math.cos(eps)];
  assert.ok(north[0] * pole[0] + north[1] * pole[1] + north[2] * pole[2] > Math.cos(6 * Math.PI / 180), 'north within the Moon\'s inclination of the ecliptic pole');
  // Both are rotations: orthonormal, right-handed.
  for (const m of [R, M]) {
    const c = [0, 3, 6].map((k) => [m[k], m[k + 1], m[k + 2]]);
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    assert.ok(Math.abs(dot(c[0], c[1])) < 1e-12 && Math.abs(dot(c[0], c[0]) - 1) < 1e-12);
    const cross = [c[0][1] * c[1][2] - c[0][2] * c[1][1], c[0][2] * c[1][0] - c[0][0] * c[1][2], c[0][0] * c[1][1] - c[0][1] * c[1][0]];
    assert.ok(dot(cross, c[2]) > 0.999999, 'right-handed');
  }
  const ss = SS.solarSystemAt(date);
  assert.ok(ss.rotations.earth && ss.rotations.moon, 'the scene state carries both');
});

await test('universe/solarsystem: every body\'s IAU frame: rotations, pole at (alpha0, delta0), W at its rate, Saturn and Uranus tilted as known; Earth and Moon unchanged', async () => {
  const SS = await import('../js/universe/solarsystem.js');
  const { BODIES } = await import('../js/universe/bodies.js');
  const { raDecToVec } = await import('../js/astro.js');
  const apply = (m, v) => [0, 1, 2].map((i) => m[i] * v[0] + m[3 + i] * v[1] + m[6 + i] * v[2]);   // column-major
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const sepDeg = (a, b) => Math.atan2(Math.hypot(...cross(a, b)), dot(a, b)) * 180 / Math.PI;
  const date = new Date('2026-12-04T21:30:00Z');
  const ss = SS.solarSystemAt(date);
  assert.deepEqual(Object.keys(ss.rotations).sort(), BODIES.map((b) => b.id).sort(), 'one frame per body');
  // Shapes: oblate or round, a >= c, the mean radius between them.
  for (const b of BODIES) {
    assert.ok(b.equatorialRadiusKm >= b.polarRadiusKm && b.polarRadiusKm > 0, b.id);
    assert.ok(b.radiusKm <= b.equatorialRadiusKm * 1.0001 && b.radiusKm >= b.polarRadiusKm * 0.9999, `${b.id}: mean radius between c and a`);
  }
  assert.ok(Math.abs(1 - 54364 / 60268 - (1 - BODIES.find((b) => b.id === 'saturn').polarRadiusKm / BODIES.find((b) => b.id === 'saturn').equatorialRadiusKm)) < 1e-12);
  // Orthonormal, determinant +1.
  for (const [id, m] of Object.entries(ss.rotations)) {
    const c = [0, 3, 6].map((k) => [m[k], m[k + 1], m[k + 2]]);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) assert.ok(Math.abs(dot(c[i], c[j]) - (i === j ? 1 : 0)) < 1e-12, `${id} orthonormal`);
    assert.ok(Math.abs(dot(cross(c[0], c[1]), c[2]) - 1) < 1e-12, `${id} determinant +1`);
  }
  // At J2000.0 TT the pole is (alpha0, delta0): the constants, plus the kept periodic terms at T = 0 (Mars, Neptune).
  const j2000 = new Date(Date.UTC(2000, 0, 1, 12) - 69184), r = Math.PI / 180;
  for (const b of BODIES.filter((x) => x.rotation)) {
    const m = b.rotation, p = m.periodic ?? {};
    const a = m.alpha0[0] + (p.alpha0 ?? []).reduce((s, t) => s + t[0] * Math.sin(t[1] * r), 0);
    const d = m.delta0[0] + (p.delta0 ?? []).reduce((s, t) => s + t[0] * Math.cos(t[1] * r), 0);
    const pole = apply(SS.iauRotation(m, j2000), [0, 0, 1]);
    assert.ok(sepDeg(pole, raDecToVec(a, d)) < 1e-9, `${b.id}: pole at (${a}, ${d})`);
    // W advances by its rate over a day, besides its periodic terms (Neptune's moves 1.2e-5 degree in a day).
    const dw = (t) => {
      const T = (t.getTime() - j2000.getTime()) / 86400000 / 36525;
      return SS.iauAngles(m, t).w - (p.w ?? []).reduce((s, q) => s + q[0] * Math.sin((q[1] + q[2] * T) * r), 0);
    };
    const w0 = dw(j2000), w1 = dw(new Date(j2000.getTime() + 86400000));
    assert.ok(Math.abs(w1 - w0 - m.w[1]) < 1e-9, `${b.id}: W advances ${w1 - w0} vs ${m.w[1]} per day`);
    // The prime meridian is W from the equator's node at right ascension alpha0 + 90 degrees.
    const R = SS.iauRotation(m, j2000), node = raDecToVec(a + 90, 0), x = apply(R, [1, 0, 0]);
    assert.ok(Math.abs(sepDeg(node, x) - Math.abs(((SS.iauAngles(m, j2000).w % 360) + 540) % 360 - 180)) < 1e-6, `${b.id}: W from the node`);
  }
  // Sanity against the textbook: obliquity to the orbit (the orbit guide's normal at the clock), Saturn 26.73, Uranus 97.77 degrees.
  for (const [id, want] of [['saturn', 26.73], ['uranus', 97.77]]) {
    const o = ss.orbitsAu[id], k = Math.floor(o.length / 9) * 3;
    const n0 = cross([o[0], o[1], o[2]], [o[k], o[k + 1], o[k + 2]]), eps = 84381.448 / 3600 * r;
    const normal = dot(n0, [0, -Math.sin(eps), Math.cos(eps)]) > 0 ? n0 : n0.map((v) => -v);   // both orbit prograde: north of the ecliptic
    // The IAU's "north" is the pole north of the invariable plane; obliquity is from the spin pole, the other one when W runs backwards (Uranus).
    const spin = BODIES.find((b) => b.id === id).rotation.w[1] < 0 ? -1 : 1;
    const tilt = sepDeg(apply(ss.rotations[id], [0, 0, spin]), normal);
    assert.ok(Math.abs(tilt - want) < 1, `${id} tilted ${tilt.toFixed(2)} degrees, textbook ${want}`);
  }
  // Earth's IAU model and the sidereal-time frame the scene uses agree to within a degree (same convention).
  const earthIau = SS.iauRotation(BODIES.find((b) => b.id === 'earth').rotation, date);
  for (const v of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) assert.ok(sepDeg(apply(earthIau, v), apply(ss.rotations.earth, v)) < 1, 'Earth: IAU and GMST frames agree');
  // Earth and Moon unchanged: the same as earthRotation and moonRotation, and as before this change (values from v136).
  assert.deepEqual(ss.rotations.earth, SS.earthRotation(date));
  assert.deepEqual(ss.rotations.moon, SS.moonRotation(ss.positionsM.moon));
  const v136 = {
    earth: [0.8068884530857965, 0.5907038380413745, 0, -0.5907038380413745, 0.8068884530857965, 0, 0, 0, 1],
    moon: [0.8966207483736219, 0.36888690127233115, 0.24493608892040325, -0.4372087610272622, 0.8251467130865754, 0.35774488279139266,
      -0.07014080743000174, -0.427849688503005, 0.9011242484701812]
  };
  for (const id of ['earth', 'moon']) ss.rotations[id].forEach((x, i) => assert.ok(Math.abs(x - v136[id][i]) < 1e-12, `${id} unchanged at ${i}`));
});

await test('universe/markers: a name belongs to what is in the scene; Earth always; the Sun keeps its name over Earth', async () => {
  const M = await import('../js/universe/markers.js');
  const { AU_M } = U.units;
  const earth = M.FIXED_MARKERS.find((x) => x.id === 'home:earth');
  const fsAt = (focus, logD) => U.camera.frameState({ focus, logD, yaw: 0.6, pitch: 0.3 }, PHONE_VIEW);
  // The Earth and Moon view (10^9.05 m): Venus, 40 million km behind Earth on screen, is not in this scene.
  const venus = { id: 'body:venus', name: 'Venus', kind: 'planet', origin: 'geocentre', posM: [-3e10, -2.6e10, -1.2e10], radiusM: 6.05e6 };
  const moon = { id: 'body:moon', name: 'Moon', kind: 'planet', origin: 'geocentre', posM: [0, 0, 3.844e8], radiusM: 1.737e6, parentId: 'home:earth' };
  const names = M.placeMarkers(fsAt([0, 0, 0], 9.05), [earth, venus, moon]).map((x) => x.marker.name);
  assert.ok(names.includes('Moon') && names.includes('Earth'), `the Moon and Earth are in the scene: ${names}`);
  assert.ok(!names.includes('Venus'), `Venus is not: ${names}`);
  // Far beyond, Earth is still marked: it is where every distance is measured from.
  const far = U.camera.frameState({ focus: [3e20, 0, 0], logD: 21, yaw: Math.PI, pitch: 0 }, PHONE_VIEW);   // looking back toward Earth
  assert.ok(M.placeMarkers(far, [earth]).some((x) => x.marker.id === 'home:earth'), 'Earth keeps its mark from far away');
  // The Solar System's scale: the Sun 1 AU from Earth, their names would collide; the Sun keeps its own.
  const sunPos = [AU_M * 0.2, AU_M * 0.98, 0];
  const sun = { id: 'body:sun', name: 'Sun', kind: 'sun', origin: 'geocentre', posM: sunPos, radiusM: 6.957e8, maxLogD: 15.5 };
  const ss = M.placeMarkers(fsAt(sunPos, 12.85), [earth, sun]).map((x) => x.marker.name);
  assert.ok(ss.includes('Sun'), `the Sun keeps its name at the Solar System's scale: ${ss}`);
  // Far beyond the Solar System, Earth's mark stands for both.
  const lg = M.placeMarkers(fsAt([0, 0, 0], 22.75), [earth, sun]).map((x) => x.marker.name);
  assert.deepEqual(lg, ['Earth'], `from the Local Group, Earth is marked, not the Sun: ${lg}`);
});

await test('universe/markers: a name whose dot sits under another name\'s text moves to the other side, never lost (the Moon beside Earth, 2026-12-04T09:00Z)', async () => {
  const M = await import('../js/universe/markers.js');
  const SS = await import('../js/universe/solarsystem.js');
  const earth = M.FIXED_MARKERS.find((x) => x.id === 'home:earth');
  // The browser scenario's Earth and Moon view at the instant it failed on GitHub (Checks 47292682041): the Moon,
  // 45 px east of Earth, fell under the text "Earth" and its name was dropped.
  const fs = U.camera.frameState({ focus: [0, 0, 0], logD: 9.05, yaw: 0.6, pitch: 0.3 }, PHONE_VIEW);
  for (const iso of ['2026-12-04T07:00:00Z', '2026-12-04T08:00:00Z', '2026-12-04T09:00:00Z', '2026-12-04T12:00:00Z']) {
    const moon = SS.solarSystemAt(new Date(iso)).markers.find((x) => x.id === 'body:moon');
    const shown = M.placeMarkers(fs, [earth, moon]);
    assert.deepEqual(shown.map((x) => x.marker.name).sort(), ['Earth', 'Moon'], `${iso}: both named`);
    // No two label boxes overlap, whichever side each label took.
    const [a, b] = shown.map((x) => x.box);
    assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${iso}: boxes overlap ${JSON.stringify(shown.map((x) => [x.side, x.box]))}`);
  }
  // Two names on one spot still collide: the lower rank gives way.
  const twin = { ...earth, id: 'twin', name: 'Twin', kind: 'planet', radiusM: undefined };
  assert.deepEqual(M.placeMarkers(fs, [earth, twin]).map((x) => x.marker.name), ['Earth']);
});

await test('universe/input: a tap is one pointer, barely moved, quickly released; a drag or a pinch never is', async () => {
  const I = await import('../js/universe/input.js');
  assert.ok(I.isTap({ travelPx: 0, ms: 120, pointers: 1 }), 'a still, quick press');
  assert.ok(I.isTap({ travelPx: I.TAP_SLOP_PX, ms: I.TAP_MAX_MS, pointers: 1 }), 'a finger\'s jitter, at the limits');
  assert.ok(!I.isTap({ travelPx: I.TAP_SLOP_PX + 1, ms: 120, pointers: 1 }), 'a drag');
  assert.ok(!I.isTap({ travelPx: 40, ms: 300, pointers: 1 }), 'a long drag');
  assert.ok(!I.isTap({ travelPx: 0, ms: 120, pointers: 2 }), 'a pinch, even a still one');
  assert.ok(!I.isTap({ travelPx: 0, ms: I.TAP_MAX_MS + 1, pointers: 1 }), 'a long press');
  assert.ok(!I.isTap({ travelPx: 0, ms: 120, pointers: 1, cancelled: true }), 'a cancelled press or another mouse button');
});

await test('universe/markers: a tap picks the named dot or name under it, a body by its disc, nothing in empty space', async () => {
  const M = await import('../js/universe/markers.js');
  const earth = M.FIXED_MARKERS.find((x) => x.id === 'home:earth');
  const moon = { id: 'body:moon', name: 'Moon', kind: 'planet', origin: 'geocentre', posM: [0, 0, 3.844e8], radiusM: 1.737e6, parentId: 'home:earth' };
  const fs = U.camera.frameState({ focus: [0, 0, 0], logD: 9.05, yaw: 0.6, pitch: 0.3 }, PHONE_VIEW);
  const placed = M.placeMarkers(fs, [earth, moon]);
  const m = placed.find((p) => p.marker.id === 'body:moon');
  assert.ok(m, 'the Moon is named in this view');
  assert.equal(M.pickMarker(fs, [earth, moon], placed, m.x + 5, m.y - 4)?.id, 'body:moon', 'beside the Moon\'s dot');
  assert.equal(M.pickMarker(fs, [earth, moon], placed, m.box.x + m.box.w - 2, m.box.y + 8)?.id, 'body:moon', 'on its name');
  assert.equal(M.pickMarker(fs, [earth, moon], placed, 20, 20), null, 'empty space');
  // Close up, Earth's marker has given way to its globe (H2): a tap on the disc is still on Earth.
  const near = U.camera.frameState({ focus: [0, 0, 0], logD: 7.5, yaw: 0.6, pitch: 0.3 }, PHONE_VIEW);
  assert.equal(M.pickMarker(near, [earth], M.placeMarkers(near, [earth]), 195 + 60, 422 - 40)?.id, 'home:earth', 'a tap on the globe');
});

await test('universe/scale: a card says what a thing is, how far in the unit ladder, and whether it is measured, modelled or simulated', async () => {
  const S = await import('../js/universe/scale.js');
  const M = await import('../js/universe/markers.js');
  const { MPC_M } = U.units;
  const noParsecs = (c) => assert.ok(!/parsec|\bpc\b|kpc|Mpc/i.test(JSON.stringify(c)), `no parsecs: ${JSON.stringify(c)}`);
  // Measured: Andromeda, a Local Volume galaxy (its distance from its own stars).
  const m31 = { id: 'lvdb:m_031', name: 'Andromeda Galaxy (M31)', kind: 'localvolume', origin: 'SSB', posM: [0.6 * MPC_M, 0.11 * MPC_M, 0.53 * MPC_M] };
  const a = S.objectCard(m31, { kind: 'spiral' }, { posM: m31.posM, accuracy: { localvolume: 'Distances are measured from the galaxies\' own stars.' } });
  assert.deepEqual([a.title, a.what, a.status], ['Andromeda Galaxy (M31)', 'Spiral galaxy', 'measured']);
  assert.deepEqual(a.distance, ['2.6 million light-years from Earth', 'Its light left 2.6 million years ago']);
  assert.match(a.statusLine, /^Measured: its distance comes from its own stars/);
  assert.equal(a.accuracy, 'Distances are measured from the galaxies\' own stars.');
  assert.equal(a.inSky, true, 'Andromeda can be seen in the sky');
  noParsecs(a);
  // Modelled: the Moon, computed from its orbit at the clock.
  const moon = { id: 'body:moon', name: 'Moon', kind: 'planet', origin: 'geocentre', posM: [0, 0, 3.844e8], radiusM: 1.737e6 };
  const b = S.objectCard(moon, null, { posM: moon.posM });
  assert.deepEqual([b.title, b.what, b.status], ['Moon', "Earth's moon", 'modelled']);
  assert.deepEqual(b.distance, ['384,400 km from Earth', 'Light takes 1.3 seconds']);
  assert.match(b.statusLine, /^Modelled: its position at the time shown is computed from its orbit/);
  assert.equal(b.inSky, true);
  assert.equal(S.objectCard({ id: 'body:jupiter', name: 'Jupiter', kind: 'planet', origin: 'geocentre', posM: [6e11, 0, 0] }, null, { posM: [6e11, 0, 0] }).what, 'Planet');
  assert.equal(S.objectCard({ id: 'body:sun', name: 'Sun', kind: 'sun', origin: 'geocentre', posM: [1.5e11, 0, 0] }, null, { posM: [1.5e11, 0, 0] }).what, 'Our star');
  // Simulated: a point of the fill, never a catalogue-like card.
  const c = S.objectCard({ id: 'fill', kind: 'simulated' }, null, { posM: [1e25, 0, 0] });
  assert.equal(c.status, 'simulated');
  assert.match(c.statusLine, /^Simulated: .*Not a real galaxy/);
  assert.deepEqual(c.distance, [], 'no distance for a random position');
  assert.equal(c.inSky, false, 'nothing real to see in the sky');
  // "See it in the sky": absent for Earth (no direction from Earth), present for the Milky Way's centre.
  const earth = M.FIXED_MARKERS.find((x) => x.id === 'home:earth');
  const e = S.objectCard(earth, null, { posM: [0, 0, 0] });
  assert.equal(e.inSky, false, 'Earth has no direction in the sky');
  assert.deepEqual(e.distance, ['Every distance on this map is measured from Earth.']);
  const mw = M.FIXED_MARKERS.find((x) => x.id === 'galaxy:milky-way');
  const w = S.objectCard(mw, null, { posM: mw.posM });
  assert.deepEqual([w.what, w.distance[0], w.inSky], ['Our galaxy, marked at its centre', '26,700 light-years from Earth', true]);
  // A landmark: direction and redshift measured, distance computed; a redshift only with how it was measured.
  const land = { id: 'gn-z11', name: 'GN-z11', kind: 'landmarks', origin: 'SSB', posM: [9000 * MPC_M, 0, 0] };
  const l = S.objectCard(land, { kind: 'galaxy', z: 10.6, z_kind: 'spectroscopic' }, { posM: land.posM });
  assert.deepEqual([l.what, l.redshift], ['Galaxy', 'Redshift 10.6 (spectroscopic)']);
  assert.match(l.statusLine, /computed from the redshift/);
  assert.equal(S.objectCard(land, { kind: 'galaxy', z: 10.6, z_kind: 'unrecorded' }, { posM: land.posM }).redshift, null, 'no kind, no redshift');
  noParsecs(l);
});

await test('universe/scale: a card\'s "Measured by" and size lines come from the published manifest and the item, never invented', async () => {
  const S = await import('../js/universe/scale.js');
  const M = await import('../js/universe/markers.js');
  const { MPC_M } = U.units;
  const meta = JSON.parse(readFileSync(new URL('../universe/meta.json', import.meta.url), 'utf8'));
  // A cluster: only the surveys that saw it, by their short credit; the layer's others are not named.
  const virgo = { id: 'cl-virgo', name: 'Virgo Cluster', kind: 'clusters', origin: 'SSB', posM: [16.5 * MPC_M, 0, 0] };
  assert.equal(S.measuredByLine('clusters', { catalogs: ['MCXC'] }, meta), 'Measured by MCXC.');
  assert.equal(S.measuredByLine('clusters', { catalogs: ['ACT-DR5', 'PSZ2', 'MCXC'] }, meta), 'Measured by MCXC, ACT-DR5 and PSZ2.', 'the manifest\'s order, joined in words');
  const v = S.objectCard(virgo, { catalogs: ['MCXC'], M500_1e14Msun: 1.21 }, { posM: virgo.posM, manifest: meta });
  assert.equal(v.measuredBy, 'Measured by MCXC.');
  assert.equal(v.size, null, 'a cluster file carries no size: no size line (a mass is not a size)');
  // A Local Volume galaxy: LVDB, and RC3 only where RC3 gave it something; its size on the sky as the item gives it.
  const m31 = { id: 'lvdb:m_031', name: 'Andromeda', kind: 'localvolume', origin: 'SSB', posM: [0.6 * MPC_M, 0.11 * MPC_M, 0.53 * MPC_M] };
  const a = S.objectCard(m31, { kind: 'spiral', lvdb_key: 'm_031', rc3_name: 'NGC 224', rhalf_arcmin: null, r25_arcmin: 95.3 }, { posM: m31.posM, manifest: meta });
  assert.equal(a.measuredBy, 'Measured by Local Volume Database and RC3.');
  assert.equal(a.size, 'Size on the sky: its disc reaches 95.3 arcminutes from its centre');
  const dwarf = S.objectCard(m31, { kind: 'ultra_faint', lvdb_key: 'andromeda_16', rhalf_arcmin: 1 }, { posM: m31.posM, manifest: meta });
  assert.equal(dwarf.measuredBy, 'Measured by Local Volume Database.', 'no RC3 entry, no RC3 credit');
  assert.equal(dwarf.size, 'Size on the sky: half its light lies within 1 arcminute of its centre');
  assert.equal(S.measuredByLine('localvolume', { lvdb_key: null }, meta), null, 'a curated entry is not LVDB\'s');
  // A record holder carries its as-of date; the landmarks credit NED.
  assert.equal(S.measuredByLine('landmarks', { record: 'most distant galaxy', as_of: '2026-12-03' }, meta), 'Measured by NED; record as of December 2026.');
  assert.equal(S.measuredByLine('landmarks', { record: null, as_of: '2026-12-03' }, meta), 'Measured by NED.');
  // Earth's picture is credited; the planets' places are computed, the Milky Way's centre is no file's, and the fill is simulated: no line.
  const earth = M.FIXED_MARKERS.find((x) => x.id === 'home:earth');
  const e = S.objectCard(earth, null, { posM: [0, 0, 0], manifest: meta });
  assert.deepEqual([e.measuredBy, e.size], ['Measured by NASA Visible Earth (Blue Marble).', 'Radius: 6,371 km']);
  const mars = { id: 'body:mars', name: 'Mars', kind: 'planet', origin: 'geocentre', posM: [2e11, 0, 0], radiusM: 3.3895e6 };
  const p = S.objectCard(mars, null, { posM: mars.posM, manifest: meta });
  assert.deepEqual([p.measuredBy, p.size], [null, 'Radius: 3,389.5 km'], 'the radius exactly as meta.json gives it');
  assert.equal(S.objectCard({ id: 'body:moon', name: 'Moon', kind: 'planet', origin: 'geocentre', posM: [3.8e8, 0, 0] }, null, { posM: [3.8e8, 0, 0], manifest: meta }).size, 'Radius: 1,737.4 km');
  assert.equal(S.objectCard({ id: 'body:sun', name: 'Sun', kind: 'sun', origin: 'geocentre', posM: [1.5e11, 0, 0] }, null, { posM: [1.5e11, 0, 0], manifest: meta }).size, 'Radius: 695,700 km');
  assert.equal(S.objectCard({ id: 'body:pluto', name: 'Pluto', kind: 'planet', origin: 'geocentre', posM: [5e12, 0, 0] }, null, { posM: [5e12, 0, 0], manifest: meta }).size, 'Radius: 1,188.3 km');
  const mw = M.FIXED_MARKERS.find((x) => x.id === 'galaxy:milky-way');
  assert.deepEqual(['measuredBy', 'size'].map((k) => S.objectCard(mw, null, { posM: mw.posM, manifest: meta })[k]), [null, null]);
  const fill = S.objectCard({ id: 'fill', kind: 'simulated' }, null, { posM: [1e25, 0, 0], manifest: meta });
  assert.deepEqual([fill.measuredBy, fill.size], [null, null], 'a simulated point is nobody\'s measurement');
  // Not in the data, not said: no manifest, a layer with no file, a credit without a short name, a body with no radius.
  assert.equal(S.objectCard(mars, null, { posM: mars.posM }).size, null);
  assert.equal(S.objectCard(virgo, { catalogs: ['MCXC'] }, { posM: virgo.posM }).measuredBy, null);
  assert.equal(S.measuredByLine('stars_named', null, meta), null, 'no stars_named file in this build');
  assert.equal(S.measuredByLine('x', null, { files: [{ layer: 'x', credit_ids: ['a'] }], credits: { a: { text: 'no short' } } }), null);
  assert.equal(S.sizeLine({ id: 'body:ceres', kind: 'planet' }, null, meta.constants), null);
  assert.equal(S.sizeLine({ id: 'lvdb:x', kind: 'localvolume' }, { rhalf_arcmin: 0, r25_arcmin: null }, meta.constants), null);
});

await test('universe/camera: "Fly here" shows on an open card only once the camera is away from its view, never on the way there', () => {
  const C = U.camera;
  const to = { focus: [2e11, 0, 0], logD: Math.log10(5 * 3.3895e6) };
  const view = (focus, logD) => ({ focus, logD, yaw: 0.6, pitch: 0.3 });
  assert.equal(C.flyHereShown(view(to.focus, to.logD), to), false, 'there: hidden');
  assert.equal(C.flyHereShown(view([2e11 + 100e3, 0, 0], to.logD + 0.03), to), false, 'a nudge after arriving still counts as there');
  assert.equal(C.flyHereShown(view(to.focus, to.logD + 1), to), true, 'zoomed out: shown');
  assert.equal(C.flyHereShown(view([2e11 + 5e6, 0, 0], to.logD), to), true, 'panned away: shown');
  assert.equal(C.flyHereShown(view([0, 0, 0], 12), to, { focus: [...to.focus], logD: to.logD }), false, 'on the way there: hidden');
  assert.equal(C.flyHereShown(view([0, 0, 0], 12), to, { focus: [0, 0, 0], logD: 7.5 }), true, 'flying somewhere else: shown');
  assert.equal(C.flyHereShown(view([0, 0, 0], 12), null), false, 'no card: hidden');
});

await test('universe/smallbodies: Kepler motion at the clock, on the lattice; spacecraft extended in a straight line', async () => {
  const SB = await import('../js/universe/smallbodies.js');
  const { AU_M } = U.units;
  // One body on a circular orbit of 4 AU in the ecliptic, at the ascending node at the epoch (all angles 0).
  const epoch = 2461200.5;
  const sbf = { header: { epoch_tdb_jd: epoch }, count: 1, a: Float32Array.of(4), e: Uint16Array.of(0), inc: Uint16Array.of(0),
    node: Uint16Array.of(0), peri: Uint16Array.of(0), M: Uint16Array.of(0), H: Uint8Array.of(100), cls: Uint8Array.of(0) };
  const at = (jd) => new Date((jd - 2440587.5) * 86400000 - 69.184 * 1000);   // TT -> UTC in 2026
  const r = (jd) => [...SB.smallBodyPoints(sbf, at(jd)).points.slice(0, 3)].map((q) => q * SB.SMALL_BODY_STEP_M / AU_M);
  const p0 = r(epoch);
  assert.ok(Math.abs(p0[0] - 4) < 1e-4 && Math.abs(p0[1]) < 1e-4 && Math.abs(p0[2]) < 1e-4, `at the epoch, on +X: ${p0}`);
  // A quarter period later (P = 4^1.5 years of 365.25689 days ... n = 0.9856076686 / 8 deg/day): 90 degrees on, in the ecliptic.
  const quarter = 90 / (0.9856076686 / 8);
  const p1 = r(epoch + quarter), eps = 84381.448 / 3600 * Math.PI / 180;
  assert.ok(Math.abs(p1[0]) < 1e-3 && Math.abs(p1[1] - 4 * Math.cos(eps)) < 1e-3 && Math.abs(p1[2] - 4 * Math.sin(eps)) < 1e-3,
    `a quarter turn on, rotated from the ecliptic to the equator: ${p1}`);
  // A very eccentric orbit converges too (e = 0.999).
  sbf.e[0] = 65470; sbf.M[0] = 10;
  assert.ok(r(epoch).every(Number.isFinite), 'Kepler converges at e near 1');
  // Spacecraft: position + velocity x days, heliocentric.
  const craft = SB.spacecraftMarkers({ epoch_tdb_jd: epoch, items: [{ id: 'spacecraft:v1', name: 'Voyager 1', xyz_au: [100, 0, 0], vxyz_au_per_day: [0.01, 0, 0] }] }, at(epoch + 100));
  assert.ok(Math.abs(craft[0].posM[0] / AU_M - 101) < 1e-6 && craft[0].origin === 'heliocentre' && craft[0].parentId === 'body:sun');
});

await test('universe/smallbodies: each body\'s light is unchanged up to 10^12.4 m, falls as 1/scale^2 beyond, with no step at the knee', async () => {
  const SB = await import('../js/universe/smallbodies.js');
  const knee = SB.SMALL_BODY_FULL_LIGHT_M;
  assert.equal(knee, 10 ** 12.4);
  // Below the knee: the full light per body, wherever the eye is.
  for (const s of [0, 1, 1e9, 10 ** 11.4, 10 ** 12, knee * 0.999, knee]) assert.equal(SB.smallBodyLight(s), SB.SMALL_BODY_LIGHT, `full light at ${s} m`);
  // Above: 1/scale^2, so light per body times the belt's area on screen (also 1/scale^2 ... per body) stays put.
  for (const f of [1.001, 2, 10, 10 ** 3.1]) {
    const got = SB.smallBodyLight(knee * f), want = SB.SMALL_BODY_LIGHT / (f * f);
    assert.ok(Math.abs(got / want - 1) < 1e-12, `1/scale^2 at ${f} x the knee: ${got} against ${want}`);
  }
  assert.ok(Math.abs(SB.smallBodyLight(10 ** 12.5) / SB.SMALL_BODY_LIGHT - 10 ** -0.2) < 1e-12, 'a tenth of a decade out: 10^-0.2 of the light');
  // Continuous at the knee: the two sides meet within a part in 10^6 of a step of 10^-6 in scale.
  const below = SB.smallBodyLight(knee * (1 - 1e-9)), above = SB.smallBodyLight(knee * (1 + 1e-9));
  assert.ok(Math.abs(above - below) / SB.SMALL_BODY_LIGHT < 1e-8, `no step at the knee: ${below} / ${above}`);
  // Monotone: never brighter farther out.
  let last = Infinity;
  for (let lg = 10; lg <= 16; lg += 0.05) { const v = SB.smallBodyLight(10 ** lg); assert.ok(v <= last && v > 0, `monotone at 10^${lg.toFixed(2)} m`); last = v; }
  // A frame: the scale is the eye's distance from the Sun (the heliocentre origin) plus the view's distance.
  const sun = [1.2e11, -4e10, 3e10];
  const fs = { eye: [sun[0] + 3e12, sun[1] + 4e12, sun[2]], d: 1e12, origins: { heliocentre: sun } };
  assert.ok(Math.abs(SB.smallBodyLightAt(fs) / SB.smallBodyLight(6e12) - 1) < 1e-12, 'smallBodyLightAt measures from the Sun');
  assert.equal(SB.smallBodyLightAt({ eye: [sun[0] + 1e11, sun[1], sun[2]], d: 1e11, origins: { heliocentre: sun } }), SB.SMALL_BODY_LIGHT, 'near the Sun: full light');
});

await test('universe/markers: H2 gives way to the body, H3 collapses the child into its parent, the brighter galaxy keeps its name', async () => {
  const M = await import('../js/universe/markers.js');
  const at = (logD, focus = [0, 0, 0]) => U.camera.frameState({ focus, logD, yaw: 0.4, pitch: 0.3 }, PHONE_VIEW);
  const earth = M.FIXED_MARKERS.find((x) => x.id === 'home:earth');
  const alphaOf = (fs, list, id) => M.placeMarkers(fs, list).find((x) => x.marker.id === id)?.alpha ?? 0;
  // H2 (390 px phone, 40 degree view): Earth's marker is full from afar and gone once the globe is large.
  assert.equal(alphaOf(at(9.5), [earth], 'home:earth'), 1);
  assert.equal(alphaOf(at(8.0), [earth], 'home:earth'), 0);
  // H3: the Moon's marker collapses into Earth's as their separation shrinks (about 10^9.84 to 10^10.17 m).
  // North of Earth on screen (up is the pole), so the two names never collide side by side.
  const moon = { id: 'body:moon', name: 'Moon', kind: 'planet', origin: 'geocentre', posM: [0, 0, 3.844e8], radiusM: 1.7374e6, parentId: 'home:earth' };
  const sideways = (logD) => U.camera.frameState({ focus: [0, 0, 0], logD, yaw: Math.PI / 2, pitch: 0 }, PHONE_VIEW);
  assert.equal(alphaOf(sideways(9.6), [earth, moon], 'body:moon'), 1);
  assert.equal(alphaOf(sideways(10.4), [earth, moon], 'body:moon'), 0);
  const mid = alphaOf(sideways(10.0), [earth, moon], 'body:moon');
  assert.ok(mid > 0 && mid < 1, `a fade, not a switch: ${mid}`);
  // Two galaxies on top of each other: the brighter (Andromeda, M_V -21.8) keeps its name over M110 (-16), nearer or not.
  const MPC = U.units.MPC_M;
  const m31 = { id: 'lvdb:m_031', name: 'Andromeda Galaxy (M31)', kind: 'localvolume', origin: 'SSB', posM: [0.573 * MPC, 0.108 * MPC, 0.512 * MPC], absMag: -21.77 };
  const fs = at(22.75, m31.posM);
  // M110 a little way from Andromeda toward the eye: nearer, on the same spot of the screen.
  const m110 = { ...m31, id: 'lvdb:ngc_205', name: 'M110 (NGC 205)', posM: m31.posM.map((x, k) => x + (fs.eye[k] - x) * 0.05), absMag: -16.4 };
  const names = M.placeMarkers(fs, [m110, m31]).map((x) => x.marker.name);
  assert.deepEqual(names, ['Andromeda Galaxy (M31)'], `only one fits, and it is Andromeda: ${names}`);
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

await test('universe/exposure: the web as light: buffer format and fallback, asinh tone map, kernel, slab, measured exposure', () => {
  const E = U.exposure;
  // The half-float buffer where the device can render into it; the rgba8 fallback otherwise, or when forced.
  assert.equal(E.lightTargetFormat({ colorBufferFloat: true, colorBufferHalfFloat: false }), 'rgba16f');
  assert.equal(E.lightTargetFormat({ colorBufferFloat: false, colorBufferHalfFloat: true }), 'rgba16f');
  assert.equal(E.lightTargetFormat({ colorBufferFloat: false, colorBufferHalfFloat: false }), 'rgba8');
  assert.equal(E.lightTargetFormat({ colorBufferFloat: true, colorBufferHalfFloat: true, forceRgba8: true }), 'rgba8');
  assert.equal(E.storeScale('rgba16f'), 1);
  assert.equal(E.storeScale('rgba8') * E.TONE_WHITE, 1, 'the fallback stores white at 1: nothing below white clips');
  // ENGINE-DESIGN 5.2: asinh, white at 8 x the mid level; monotonic, linear near 0, never above 1.
  assert.equal(E.toneMap(0), 0);
  near(E.toneMap(E.TONE_WHITE), 1, 1e-12, 'white');
  near(E.toneMap(1e-4) / 1e-4, 1 / Math.asinh(8), 1e-6, 'linear for faint light');
  assert.equal(E.toneMap(1e6), 1);
  for (let x = 0.01; x < 6; x *= 1.3) assert.ok(E.toneMap(x * 1.3) > E.toneMap(x));
  // Around the mid level ten times the light is under five times as bright: a cluster's core does not burn.
  assert.ok(E.toneMap(6) / E.toneMap(0.6) < 5);
  // The kernel: a point (1.6 px) up to 0.6 of the projected spacing, at most the tier's cap.
  assert.equal(E.kernelPx(1, 6), 1.6);
  near(E.kernelPx(5, 6), 3, 1e-12);
  assert.equal(E.kernelPx(100, 6), 6);
  assert.equal(E.kernelPx(100, 8), 8);
  // The slab: 1 at the focus, the floor times rule H5 far from it; Slice is thinner and darker outside.
  assert.equal(E.slabWeight(1, E.SLABS.soft, 1), 1);
  near(E.slabWeight(5, E.SLABS.soft, 0.6), E.SLABS.soft.floor * 0.6, 1e-9);
  assert.ok(E.slabWeight(1.1, E.SLABS.slice, 1) < E.slabWeight(1.1, E.SLABS.soft, 1));
  assert.deepEqual([E.SLABS.soft.halfThickness, E.SLABS.soft.floor, E.SLABS.slice.halfThickness, E.SLABS.slice.floor], [0.15, 0.25, 0.05, 0.04]);
  assert.deepEqual([...E.ENV_WEIGHTS], [0.5, 1, 1.6, 2]);
  // The statistic's round trip through one RGBA8 pixel: 16 bits of log2 over +-24 octaves.
  for (const s of [1e-6, 0.003, 0.6, 1.6, 53, 4e5]) near(E.decodeStatistic(E.encodeStatistic(s)) / s, 1, 3e-4, `statistic ${s}`);
  assert.equal(E.decodeStatistic([0, 0, 0, 0]), null, 'an empty buffer is no measurement');
  // The rgba8 fallback sums on the CPU: two texels of stored 51 and 102 (light 1.6 and 3.2 at 1/8): (1.6^2 + 3.2^2) / 4.8.
  near(E.statisticOfBytes(Uint8Array.from([51, 0, 0, 255, 102, 0, 0, 255, 0, 0, 0, 255]), 1 / 8), (1.6 ** 2 + 3.2 ** 2) / 4.8, 1e-9);
  assert.equal(E.statisticOfBytes(new Uint8Array(16), 1 / 8), null);
  // A buffer the web was drawn into that reads empty is light rounded away, fainter than half an 8-bit step:
  // that bound, not "nothing to measure", so the exposure climbs (and never past what the light calls for).
  near(E.statisticOfDrawnBytes(new Uint8Array(16), 1 / 8), 0.5 / 255 * 8, 1e-12);
  near(E.statisticOfDrawnBytes(Uint8Array.from([51, 0, 0, 255]), 1 / 8), 1.6, 1e-9, 'light that shows is measured as before');
  {
    // The rounding: a sprite whose stored light is under half a step adds nothing to an 8-bit target. A view whose
    // right exposure is 100 times the current one reads empty; the bound's exposure is above the current one and
    // at most the right one, and repeating it reaches the light (here the true statistic scales with the exposure).
    const rightExposure = 0.5, perExposure = E.EXPOSURE_TARGET / rightExposure;
    let e = rightExposure / 100;
    for (let i = 0; i < 4; i++) {
      const stored = perExposure * e * E.RGBA8_STORE;
      const byte = Math.round(stored * 255);
      const t = E.exposureTarget({ used: e, alpha: 1, measured: E.statisticOfDrawnBytes(Uint8Array.from([byte, 0, 0, 255]), E.RGBA8_STORE) });
      assert.ok(t > e * 1.01 || byte > 0, `an empty read raises the exposure: ${e} -> ${t}`);
      assert.ok(t <= rightExposure * 1.000001 || byte > 0, `and never past the right one: ${t}`);
      e = t;
    }
    near(e, rightExposure, 0.2 * rightExposure, 'the climb reaches the light');
  }
  // The dither of an 8-bit write: whole steps, the remainder kept on average. Plain rounding of a write under half
  // a step adds nothing; dithered, the mean over the draw is the write itself, whatever its size.
  assert.equal(E.storeStep(E.RGBA8_STORE), 1 / 255);
  assert.equal(E.storeStep(1), 0, 'half floats are not dithered');
  assert.equal(E.ditherToStep(0.123, 0, 0.9), 0.123);
  for (const v of [0.1 / 255, 0.49 / 255, 0.7 / 255, 3.3 / 255, 0.5]) {
    let mean = 0;
    const N = 1000;
    for (let i = 0; i < N; i++) {
      const q = E.ditherToStep(v, E.RGBA8_STEP, (i + 0.5) / N);
      assert.ok(Math.abs(q * 255 - Math.round(q * 255)) < 1e-9, `a whole number of steps: ${q * 255}`);
      assert.ok(q >= v - E.RGBA8_STEP && q <= v + E.RGBA8_STEP, 'within one step of the write');
      mean += q / N;
    }
    near(mean, v, 1e-3 * E.RGBA8_STEP, `the dithered write keeps its light on average: ${v * 255} steps`);
  }
  // A wide sprite's edge: 200 overlapping writes of 0.3 of a step are lost to rounding, kept by the dither.
  assert.equal(200 * Math.round(0.3), 0);
  near([...Array(200)].reduce((s, _, i) => s + E.ditherToStep(0.3 / 255, E.RGBA8_STEP, ((i * 0.618034) % 1)), 0), 60 / 255, 1.01 / 255);
  // The exposure: the light that puts the statistic at the target, the fade divided out.
  near(E.exposureTarget({ used: 0.5, alpha: 1, measured: 3.2 }), 0.25, 1e-12);
  near(E.exposureTarget({ used: 0.5, alpha: 0.5, measured: 1.6 }), 0.25, 1e-12, 'a half-faded web is not brightened back');
  assert.equal(E.exposureTarget({ used: 0.5, alpha: 1, measured: null }), null);
  assert.equal(E.exposureTarget({ used: 0.5, alpha: 0.01, measured: 1 }), null, 'a fade too faint to judge keeps the exposure');
  assert.equal(E.exposureTarget({ used: 1, alpha: 1, measured: 1e-12 }), E.POINT_LIGHT_MAX);
  assert.equal(E.exposureTarget({ used: 1, alpha: 1, measured: 1e12 }), E.POINT_LIGHT_MIN);
  // Smoothed in time, not frames: 300 ms takes it 1 - 1/e of the way in log space, at any frame rate.
  near(Math.log(E.approachExposure(1, Math.E, 300)), 1 - 1 / Math.E, 1e-9);
  let e60 = 1, e120 = 1;
  for (let i = 0; i < 18; i++) e60 = E.approachExposure(e60, 4, 1000 / 60);
  for (let i = 0; i < 36; i++) e120 = E.approachExposure(e120, 4, 1000 / 120);
  near(e60, e120, 1e-9, '60 and 120 Hz');
  assert.equal(E.approachExposure(0.3, null, 16), 0.3);
  assert.ok(E.exposureSettled(1, 1.01) && !E.exposureSettled(1, 1.1) && E.exposureSettled(1, null));
  // No sprite's centre beyond the cap, whatever the exposure; fades and the slab act after it.
  assert.equal(E.pointPeak({ exposure: 100 }), E.POINT_LIGHT_CAP);
  near(E.pointPeak({ exposure: 100, fade: 0.5, slab: 0.25 }), E.POINT_LIGHT_CAP / 8, 1e-12);
  near(E.pointPeak({ exposure: 0.4, k: 2 }), 0.1, 1e-12);
});

await test('universe/chunks: Morton runs cut into chunks, shuffled so any prefix is a uniform sample, sized for level of detail', () => {
  const C = U.chunks;
  // 100,000 points on a 64^3 lattice in Morton-like runs (here: sorted by x), with one attribute.
  const n = 100000;
  const pts = new Int16Array(n * 4);
  const attr = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    pts[i * 4] = Math.floor(i / n * 64) - 32; pts[i * 4 + 1] = (i * 7) % 64 - 32; pts[i * 4 + 2] = (i * 13) % 64 - 32; pts[i * 4 + 3] = i % 8;
    attr[i] = (pts[i * 4] + pts[i * 4 + 1] + 64) & 255;    // an attribute that depends on the position
  }
  const before = new Map();
  for (let i = 0; i < n; i++) before.set(`${pts[i * 4]},${pts[i * 4 + 1]},${pts[i * 4 + 2]},${pts[i * 4 + 3]}`, (before.get(`${pts[i * 4]},${pts[i * 4 + 1]},${pts[i * 4 + 2]},${pts[i * 4 + 3]}`) || 0) + 1);
  const chunks = C.cutChunks(pts, { a: attr });
  assert.deepEqual(chunks.map((c) => [c.start, c.count]), [[0, 32768], [32768, 32768], [65536, 32768], [98304, 1696]]);
  // A permutation within each chunk: the same points, each still with its own attribute.
  const after = new Map();
  for (let i = 0; i < n; i++) {
    const k = `${pts[i * 4]},${pts[i * 4 + 1]},${pts[i * 4 + 2]},${pts[i * 4 + 3]}`;
    after.set(k, (after.get(k) || 0) + 1);
    assert.equal(attr[i], (pts[i * 4] + pts[i * 4 + 1] + 64) & 255, 'a point keeps its attribute');
  }
  assert.deepEqual([...after].sort(), [...before].sort());
  for (const c of chunks) for (let i = c.start; i < c.start + c.count; i++) {
    assert.ok(Math.floor(i / 32768) * 32768 === c.start, 'no point leaves its chunk');
  }
  // Any prefix is uniform: the first 1,000 points of chunk 0 span its whole x range evenly.
  const xs = Array.from({ length: 1000 }, (_, i) => pts[i * 4]);
  const lo = Math.min(...xs), hi = Math.max(...xs);
  assert.ok(lo <= -31 && hi >= -13, `the prefix must reach both ends of the chunk (x -32..-12): ${lo}..${hi}`);
  const meanX = xs.reduce((a, b) => a + b, 0) / xs.length;
  near(meanX, -32 + 32768 / n * 64 / 2 - 0.5, 1.2, 'mean of the prefix');
  // Deterministic: the same build always looks the same.
  const again = new Int16Array(4 * 40000).map((_, i) => i % 97);
  const again2 = again.slice();
  C.cutChunks(again); C.cutChunks(again2);
  assert.deepEqual(again, again2);
  // Bounds and spacing: the box's centre, half its diagonal, (volume / count)^(1/3); a flat box counts one step deep.
  const box = Int16Array.from([0, 0, 0, 0, 10, 0, 0, 0, 0, 20, 0, 0, 10, 20, 0, 0]);
  const m = C.measure(box, 0, 4);
  assert.deepEqual(m.centre, [5, 10, 0]);
  near(m.radius, Math.hypot(10, 20) / 2, 1e-12);
  near(m.spacing, Math.cbrt(10 * 20 * 1 / 4), 1e-12);
  // Level of detail: 3 points per px^2 of projected area, at least 64, at most all.
  assert.equal(C.chunkWant(0.001, 32768), 64);
  assert.equal(C.chunkWant(1000, 32768), 3000);
  assert.equal(C.chunkWant(1e6, 32768), 32768);
  assert.equal(C.chunkWant(Infinity, 500), 500);
  assert.equal(C.chunkWant(1000, 10), 10);
  // The frustum: a sphere at the focus is in view; one behind the eye or far off to the side is not;
  // an eye inside a sphere takes all of it.
  const fs = U.camera.frameState({ focus: [0, 0, 0], logD: 0, yaw: 0.3, pitch: 0.2 }, PHONE_VIEW);
  const at = (p) => p.map((x, k) => x - fs.eye[k]);
  const ahead = C.chunkInView(fs, at([0, 0, 0]), 0.01);
  assert.ok(ahead.visible && ahead.areaPx2 > 0 && ahead.areaPx2 < 1e4);
  near(ahead.w, 1, 1e-9);
  assert.equal(C.chunkInView(fs, fs.forward.map((c) => -2 * c), 0.5).visible, false, 'behind the eye');
  assert.equal(C.chunkInView(fs, [0, 1, 2].map((k) => fs.forward[k] + 5 * fs.right[k]), 0.5).visible, false, 'off to the side');
  assert.equal(C.chunkInView(fs, [0, 1, 2].map((k) => fs.forward[k] + 5 * fs.right[k]), 5).visible, true, 'a large sphere reaching into the view');
  assert.equal(C.chunkInView(fs, [0, 0, 0], 0.5).areaPx2, Infinity);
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
  bad((m) => ({ ...m, base: 'u-20270101-0000000/' }), /base must be/);
  // The stamped form: base "", each path in the folder of the build that first wrote it.
  const stamped = readMeta(fakeMeta((m) => ({ ...m, base: '', files: m.files.map((f, i) => ({ ...f, path: `${i % 2 ? m.build : 'u-20261204-d444c1e'}/${f.path}` })) })));
  assert.equal(U.data.planFiles(stamped, { metaUrl: META_URL_FOR_TESTS, tier: 'phone' }).jobs.find((j) => j.id === 'web_real_t0').url,
    'https://example.test/app/universe/u-20261204-d444c1e/web_real_t0.upc');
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
  // A sampled tier above an unsampled one continues no interval: it ends the
  // layer's run (found by the type check: this used to throw a TypeError).
  const mixed = readMeta(fakeMeta((m) => { m.files.find((f) => f.layer === 'stars' && f.tier === 1).fraction = [0, 0.5]; return m; }));
  assert.deepEqual(tiersOf(plan('desktop', false, mixed), 'stars'), [0]);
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

await test('universe/tiers: the governor shrinks the budget on slow frames and grows it back on fast ones, within the floor and the tier', () => {
  const { createGovernor, BUDGETS, GOVERNOR } = U.tiers;
  const g = createGovernor('phone');
  assert.deepEqual([g.budget({ moving: true }).points, g.budget({ moving: false }).points], [1.2e6, 2.5e6]);
  let t = 0;
  // A second of 30 ms frames: one step down (x 0.75), not more.
  for (; t < 1100; t += 30) g.sample(30, t);
  near(g.scale(), 0.75, 1e-12, 'one slow second');
  assert.equal(g.budget({ moving: true }).points, 0.9e6);
  // Fast frames for under three seconds change nothing; for three seconds, one step up.
  for (const end = t + 2000; t < end; t += 8) g.sample(8, t);
  near(g.scale(), 0.75, 1e-12, 'two fast seconds');
  for (const end = t + 1200; t < end; t += 8) g.sample(8, t);
  near(g.scale(), 0.75 * 1.15, 1e-12, 'three fast seconds');
  // Slow for ever: never below the floor.
  for (const end = t + 30000; t < end; t += 40) g.sample(40, t);
  assert.equal(g.budget({ moving: true }).points, GOVERNOR.floorPoints);
  // Fast for ever: never above the tier's own figures.
  for (const end = t + 120000; t < end; t += 8) g.sample(8, t);
  assert.equal(g.scale(), 1);
  assert.deepEqual([g.budget({ moving: true }).points, g.budget({ moving: false }).points], [BUDGETS.phone.pointsMoving, BUDGETS.phone.pointsAtRest]);
  // A few slow frames among fast ones (under 10%) are not a slow 90th percentile.
  const h = createGovernor('tablet');
  for (let i = 0, s = 0; s < 1500; i++, s += 10) h.sample(i % 20 === 0 ? 60 : 10, s);
  assert.equal(h.scale(), 1);
  // A device too slow for five frames a second (software rendering: 250-600 ms frames) is
  // still judged, on its last few frames, and lowered once per judging window: over 2.2 s,
  // 250 ms frames close two windows (at 1000 and 2000 ms), the slower ones only one (a window
  // reopens at the step and needs a full second, and three frames, before it is judged again).
  for (const [frameMs, steps] of [[250, 2], [400, 1], [600, 1], [900, 1]]) {
    const v = createGovernor('tablet');
    for (let s = 0; s < 2200; s += frameMs) v.sample(frameMs, s);
    near(v.scale(), GOVERNOR.shrink ** steps, 1e-12, `${frameMs} ms frames`);
  }
  // ... and one slow frame among fast ones is still no slow 90th percentile there.
  const w = createGovernor('tablet');
  for (const [ms, s] of [[10, 0], [10, 400], [300, 1100], [10, 1110]]) w.sample(ms, s);
  assert.equal(w.scale(), 1);
  assert.equal(createGovernor('desktop').budget({ moving: false }).points, Infinity);
  assert.throws(() => createGovernor('watch'), /unknown tier/);
});

await test("universe/tiers and data: the web's next tier loads only when the view needs it and it fits; a gated job waits in its place", async () => {
  const { refineWanted } = U.tiers;
  const base = { visibleChunks: 40, saturated: 20, visibleResident: 400000, pendingBytes: 0, budgetPoints: 2.5e6, heldBytes: 60e6, stepBytes: 38e6, capBytes: 110 * 2 ** 20 };
  assert.equal(refineWanted(base), true);
  assert.equal(refineWanted({ ...base, visibleResident: 2e6 }), false, 'the points in view already fill the budget');
  assert.equal(refineWanted({ ...base, saturated: 5 }), false, 'the eye is not close enough for detail');
  assert.equal(refineWanted({ ...base, pendingBytes: 1 }), false, 'the last step is still uploading');
  assert.equal(refineWanted({ ...base, heldBytes: 80e6 }), false, 'the step would not fit under the tier\'s ceiling');
  assert.equal(refineWanted({ ...base, visibleChunks: 0, saturated: 0 }), false, 'nothing of the web in view');

  const { planFiles, createLoadSession } = U.data;
  const { jobs } = planFiles(U.data.readMeta(fakeMeta((m) => { for (const f of m.files) f.count = 2; return m; })), { metaUrl: META_URL_FOR_TESTS, tier: 'tablet' });
  let open = false;
  const started = [];
  const session = createLoadSession({
    jobs, gate: (j) => j.chain !== 'web' || j.step === 0 || open,
    loader: { load: async (j) => { started.push(j.id); await new Promise((r) => setTimeout(r, 1)); return j.format === 'upc1'
      ? { header: { layer: j.layer, simulated: j.simulated, count: 2 }, points: Int16Array.from([0, 0, 0, j.simulated ? 15 << 8 : 0, 1, 1, 1, j.simulated ? 15 << 8 : 0]) } : {}; } }
  });
  const idle = new Promise((r) => session.on('idle', r));
  let done = false;
  session.on('done', () => { done = true; });
  session.start();
  const { waiting } = await idle;
  assert.ok(!done && waiting.length > 0 && waiting.every((j) => j.chain === 'web' && j.step > 0), `only the web's refinements wait: ${waiting.map((j) => j.id)}`);
  assert.ok(started.includes('stars_t1') && started.includes('clusters'), 'what comes after a waiting job is not held up by it');
  assert.equal(session.state().waiting, waiting.length);
  open = true;
  const finished = new Promise((r) => session.on('done', r));
  session.poke();
  await finished;
  assert.deepEqual(started.filter((id) => id.startsWith('web_real')), ['web_real_t0', 'web_real_t1', 'web_real_t2'], 'a chain\'s steps start in order');
  assert.equal(session.state().layers.web_real.fraction, 0.2);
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
  for (const id of ['web_real_t0', 'web_real_t1', 'web_real_t2', 'web_fill_t0', 'web_fill_t1', 'web_fill_t2', 'clusters', 'landmarks', 'structures']) assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes('web_real_t3') && !ids.includes('stars_near_t1'), 'the phone tier stops at f = 0.10 and star tier 0');
  // Every planned point file decodes with the foundation's parser and passes the simulated guard.
  for (const job of plan.jobs.filter((j) => j.format === 'upc1')) {
    const decoded = parseUPC(Uint8Array.from(readFileSync(new URL(job.url))).buffer);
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

await test('universe/data: the galaxy fixture reads; the map plans tier 0 of each galaxy model with the map, the Milky Way\'s region tiers after it (Andromeda\'s come later); every file decodes and passes the guard', async () => {
  const { readMeta, planFiles, verifyDecoded } = U.data;
  const { parseUPC } = await import('../js/universe/upc.js');
  const dir = new URL('../tests/fixtures/universe-galaxy/', import.meta.url);
  const meta = readMeta(JSON.parse(readFileSync(new URL('meta.json', dir), 'utf8')));
  const metaUrl = new URL('meta.json', dir).href;
  for (const tier of ['phone', 'desktop']) {
    const ids = planFiles(meta, { metaUrl, tier }).jobs.map((j) => j.id);
    for (const id of ['milkyway_stars_t0', 'milkyway_sim_t0', 'andromeda_stars_t0', 'andromeda_sim_t0']) assert.ok(ids.includes(id), `${tier}: ${id}`);
    assert.ok(!ids.some((id) => /^andromeda_.*_r\d+$/.test(id)), `${tier}: no Andromeda region file is planned yet`);
    // The fixture's Milky Way is small: every region tier fits every device, and none comes with the first view.
    const regions = planFiles(meta, { metaUrl, tier }).jobs.filter((j) => /_r\d+$/.test(j.id));
    assert.equal(regions.length, meta.files.filter((f) => /^milkyway_(stars|sim)$/.test(f.layer) && f.region != null).length, tier);
    assert.ok(regions.every((j) => j.stage === 'refine' && j.step === j.tier && j.chain === j.layer && U.data.isMilkyWayRegionJob(j)), tier);
  }
  const realOnly = planFiles(meta, { metaUrl, tier: 'phone', realOnly: true }).jobs.map((j) => j.id);
  assert.ok(realOnly.includes('andromeda_stars_t0') && !realOnly.includes('andromeda_sim_t0') && !realOnly.includes('milkyway_sim_t0'), 'Real data only leaves the simulated models out');
  for (const job of planFiles(meta, { metaUrl, tier: 'phone' }).jobs.filter((j) => j.format === 'upc1')) {
    const decoded = parseUPC(Uint8Array.from(readFileSync(new URL(job.url))).buffer);
    verifyDecoded(job, decoded);
  }
  // A simulated layer is one the format names; any other layer claiming to be simulated is refused.
  const bad = JSON.parse(readFileSync(new URL('meta.json', dir), 'utf8'));
  bad.files.find((f) => f.id === 'andromeda_stars_t0').simulated = true;
  assert.throws(() => readMeta(bad), /simulated flag and layer disagree/);
  // (layer, tier, region) names one file.
  const dup = JSON.parse(readFileSync(new URL('meta.json', dir), 'utf8'));
  dup.files.push({ ...dup.files.find((f) => f.id === 'milkyway_stars_t1_r00'), id: 'copy' });
  assert.throws(() => readMeta(dup), /a second file/);
});

await test('universe/galaxymodel: the Milky Way\'s centre, its published model and the Milky Way rung agree: the centre is l = 0, b = 0 at 8.2 kpc, the model\'s disc is centred there in the Galactic plane, the rung looks from above the disc', async () => {
  const { parseUPC } = await import('../js/universe/upc.js');
  const { FIXED_MARKERS } = await import('../js/universe/markers.js');
  const { GALACTIC_CENTRE_DIR, GALACTIC_NORTH_DIR, MILKY_WAY_VIEW_ELEVATION_DEG, SCALE_RUNGS } = U.scale;
  const dir = new URL('../universe/', import.meta.url);
  const meta = JSON.parse(readFileSync(new URL('meta.json', dir), 'utf8'));
  const G = meta.frames.icrs_to_galactic;
  const toGal = (/** @type {number[]} */ v) => G.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
  const dot = (/** @type {readonly number[]} */ a, /** @type {readonly number[]} */ b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  // The centre's direction is l = 0, b = 0 and the pole b = 90 in the build's own frame matrix.
  const gc = toGal([...GALACTIC_CENTRE_DIR]), pole = toGal([...GALACTIC_NORTH_DIR]);
  assert.ok(Math.abs(gc[0] - 1) < 1e-6 && Math.abs(gc[1]) < 1e-4 && Math.abs(gc[2]) < 1e-4, `centre ${gc}`);
  assert.ok(Math.abs(pole[2] - 1) < 1e-6, `pole ${pole}`);
  // The map's Milky Way marker sits there, 8.2 kpc from the Sun.
  const mark = FIXED_MARKERS.find((m) => m.id === 'galaxy:milky-way');
  const PC = U.units.PC_M;
  const r = Math.hypot(...mark.posM) / PC;
  assert.ok(Math.abs(r - 8200) < 1e-6 && dot(mark.posM.map((x) => x / (r * PC)), GALACTIC_CENTRE_DIR) > 1 - 1e-12, `marker at ${r} pc`);
  // The published simulated model (tier 0): centred on the marker, flat in the Galactic plane. The measured stars: about the Sun, in the same plane.
  const stats = (/** @type {string} */ id) => {
    const f = meta.files.find((x) => x.id === id);
    const b = readFileSync(new URL(f.path, dir));
    const d = parseUPC(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
    const { center, step } = d.header.lattice;
    const pts = [];
    for (let i = 0; i < d.count; i++) pts.push([0, 1, 2].map((k) => center[k] + d.points[i * 4 + k] * step));
    const c = [0, 1, 2].map((k) => pts.reduce((n, p) => n + p[k], 0) / pts.length);
    const rms = (/** @type {readonly number[]} */ u) => Math.sqrt(pts.reduce((n, p) => n + dot(p.map((x, k) => x - c[k]), u) ** 2, 0) / pts.length);
    return { c, height: rms(GALACTIC_NORTH_DIR), along: rms(GALACTIC_CENTRE_DIR) };
  };
  const sim = stats('milkyway_sim_t0'), real = stats('milkyway_stars_t0');
  const gcPc = GALACTIC_CENTRE_DIR.map((x) => x * 8200);
  assert.ok(Math.hypot(...sim.c.map((x, k) => x - gcPc[k])) < 300, `simulated centroid ${sim.c.map(Math.round)} pc, centre ${gcPc.map(Math.round)}`);
  assert.ok(sim.height < 0.25 * sim.along, `simulated disc: ${sim.height} pc thick, ${sim.along} pc long`);
  assert.ok(Math.hypot(...real.c) < 200 && real.height < 0.6 * real.along, `measured stars: centroid ${real.c.map(Math.round)}, ${real.height} thick, ${real.along} long`);
  // The rung: focus Earth, the eye above the disc on the side away from the centre, so the centre is in view and off Earth.
  const rung = SCALE_RUNGS.find((x) => x.id === 'milky-way');
  assert.ok('yaw' in rung && 'pitch' in rung);
  const fs = U.camera.frameState({ focus: [0, 0, 0], logD: rung.logD, yaw: rung.yaw, pitch: rung.pitch }, { cssW: 1280, cssH: 800 });
  const back = fs.forward.map((x) => -x);
  assert.ok(Math.abs(Math.asin(dot(back, GALACTIC_NORTH_DIR)) * 180 / Math.PI - MILKY_WAY_VIEW_ELEVATION_DEG) < 0.1);
  assert.ok(dot(back, GALACTIC_CENTRE_DIR) < 0, 'the eye is on the side away from the centre');
  for (const [w, h] of [[1280, 800], [390, 844]]) {
    const f = U.camera.frameState({ focus: [0, 0, 0], logD: rung.logD, yaw: rung.yaw, pitch: rung.pitch }, { cssW: w, cssH: h });
    const v = mark.posM.map((x, k) => x - f.eye[k]);
    const z = dot(v, f.forward), x = dot(v, f.right) / z * f.fx * w / 2, y = dot(v, f.up) / z * f.fy * h / 2;
    assert.ok(Math.abs(x) < w / 2 && Math.abs(y) < h / 2 && Math.hypot(x, y) > 0.1 * Math.min(w, h), `${w}x${h}: the centre at ${x.toFixed(0)}, ${y.toFixed(0)} px from Earth`);
  }
});

await test('universe/data: the Milky Way\'s region tiers per device: whole tiers in order, real before simulated, within the tier\'s galaxyPoints; gated until the model is in view', async () => {
  const { readMeta, planFiles, isMilkyWayRegionJob, MILKY_WAY_REGION_LAYERS } = U.data;
  const { BUDGETS } = U.tiers;
  const metaUrl = new URL('../universe/meta.json', import.meta.url).href;
  const meta = readMeta(JSON.parse(readFileSync(new URL(metaUrl), 'utf8')));
  /** @param {string} tier @param {boolean} [realOnly] */
  const take = (tier, realOnly = false) => {
    const jobs = planFiles(meta, { metaUrl, tier, realOnly }).jobs.filter((j) => MILKY_WAY_REGION_LAYERS.includes(j.layer));
    /** @type {Record<string, number>} */
    const top = {};
    for (const j of jobs) top[j.layer] = Math.max(top[j.layer] ?? 0, j.tier);
    const points = jobs.reduce((n, j) => n + j.count, 0), bytes = jobs.reduce((n, j) => n + j.bytes, 0);
    return { jobs, top, points, bytes };
  };
  // The published build: stars 20k / 80k / 200k / 500k by tier, simulated 15k / 300k / 1.67M.
  const want = { phone: { milkyway_stars: 1, milkyway_sim: 1 }, tablet: { milkyway_stars: 3, milkyway_sim: 1 }, desktop: { milkyway_stars: 3, milkyway_sim: 2 } };
  for (const tier of ['phone', 'tablet', 'desktop']) {
    const t = take(tier);
    assert.deepEqual(t.top, want[tier], tier);
    assert.ok(t.points <= BUDGETS[tier].galaxyPoints, `${tier}: ${t.points} points`);
    // Whole tiers: every region of a tier taken is planned.
    for (const [layer, top] of Object.entries(t.top)) {
      for (let k = 1; k <= top; k++) {
        assert.equal(t.jobs.filter((j) => j.layer === layer && j.tier === k).length, meta.files.filter((f) => f.layer === layer && f.tier === k).length, `${tier} ${layer} t${k}`);
      }
    }
    // Tier 0 comes with the map as before; the regions are refinements the map's gate holds back.
    for (const j of t.jobs) {
      if (j.tier === 0) assert.ok(j.stage !== 'refine' && !isMilkyWayRegionJob(j), j.id);
      else assert.ok(j.stage === 'refine' && j.step === j.tier && isMilkyWayRegionJob(j), j.id);
    }
  }
  assert.equal(take('phone').points, 415000);
  assert.equal(take('tablet').points, 1115000);
  assert.equal(take('desktop').points, 2787227);
  // Real data only: no simulated file, and the real stars may take what the model's would have.
  const ro = take('phone', true);
  assert.ok(ro.jobs.every((j) => !j.simulated) && ro.top.milkyway_stars === 2, JSON.stringify(ro.top));
  // A plan's first steps are those of before: no region file is in the opening stages.
  const opening = (/** @type {string} */ tier) => planFiles(meta, { metaUrl, tier }).jobs.filter((j) => j.stage !== 'refine').map((j) => j.id);
  for (const tier of ['phone', 'desktop']) assert.ok(!opening(tier).some((id) => /^milkyway_.*_r\d+$/.test(id)), tier);
});

await test('universe/galaxymodel: the models hand over with the bubble and the census, Andromeda\'s glow retires to the census, a card says the depth is modelled', async () => {
  const G = await import('../js/universe/galaxymodel.js');
  const { censusWeight } = U.handover;
  const fsAt = (logD) => ({ d: 10 ** logD, eye: [0, 0, 0], origins: { SSB: [0, 0, 0], heliocentre: [0, 0, 0], geocentre: [0, 0, 0] } });
  // From Earth and inside the bubble no model star is drawn; beyond it the model is whole; at the census it has gone.
  assert.equal(G.milkyWayFade(fsAt(7)), 0);
  assert.equal(G.milkyWayFade(fsAt(18.9)), 0);
  assert.equal(G.milkyWayFade(fsAt(20)), 1);
  assert.equal(G.milkyWayFade(fsAt(24.2)), 0);
  // The model's fade-in starts before the bubble's fade-out ends (no empty gap), and is whole once the bubble is gone (H4).
  assert.ok(G.MILKY_WAY_FADE.fromLog < 20.1 && G.MILKY_WAY_FADE.toLog <= 20.1);
  // Andromeda's glow and model cross-fade: together they are always one Andromeda.
  for (const logD of [18, 21, 23.6, 23.75, 23.9, 25]) {
    const d = 10 ** logD;
    assert.ok(Math.abs(G.andromedaGlowWeight(d, true) + G.andromedaFade(fsAt(logD)) - 1) < 1e-12, `logD ${logD}`);
    assert.equal(G.andromedaGlowWeight(d, false), 1, 'without its real stars the glow stays (stopgap)');
    assert.equal(G.andromedaGlowWeight(d, true), censusWeight(d));
  }
  // The drawing's assumptions are checked on the header.
  const head = { unit: 'pc', origin: 'SSB', depth: 'modelled', band: 'hst_acs_f814w_vega', colour_system: 'hst_acs_f475w_minus_f814w_vega' };
  assert.equal(G.headerProblem('andromeda_stars', head), null);
  assert.match(G.headerProblem('andromeda_stars', { ...head, depth: 'measured' }), /modelled/);
  assert.match(G.headerProblem('andromeda_sim', { ...head, colour_system: 'johnson_b_minus_v' }), /colour ramp/);
  assert.match(G.headerProblem('milkyway_stars', { unit: 'Mpc', origin: 'SSB' }), /pc about the SSB/);
  assert.equal(G.headerProblem('milkyway_stars', { unit: 'pc', origin: 'SSB' }), null);
  // A card's depth line: modelled, in light-years, with the side.
  assert.match(G.andromedaDepthLine(1000), /about 3,262 light-years behind .*modelled depth, not a measured one/);
  assert.match(G.andromedaDepthLine(-500), /in front of/);
  assert.match(G.andromedaDepthLine(3), /modelled, not measured/);
  // The legend names what is loaded and in view, simulated lines only while simulated stars may be drawn.
  const all = new Set(G.GALAXY_MODEL_LAYERS);
  assert.deepEqual(G.galaxyLegendLines(fsAt(7), all, false), [], 'nothing from Earth');
  const out = G.galaxyLegendLines(fsAt(21), all, false);
  assert.equal(out.length, 5);
  assert.ok(out.includes(G.MEASURED_DIM_LEGEND), 'the measured stars are said to be dimmed at this scale');
  assert.ok(out.some((l) => /how far each lies in front of or behind the disc is modelled/.test(l)));
  assert.equal(G.galaxyLegendLines(fsAt(21), all, true).filter((l) => /simulated/i.test(l)).length, 0);
});

await test('universe/localgroup: a galaxy drawn by its own model can be set apart from the Local Volume\'s glows', async () => {
  const { localVolumePoints } = await import('../js/universe/localgroup.js');
  const env = JSON.parse(readFileSync(new URL('../tests/fixtures/universe-galaxy/u-20261204-f1c0e31/localvolume.json', import.meta.url), 'utf8'));
  const whole = localVolumePoints(env);
  const split = localVolumePoints(env, { apart: ['lvdb:m31', 'lvdb:m_031'] });
  assert.equal(split.apart.points.length, 4, 'Andromeda alone');
  assert.equal(split.set.points.length + split.apart.points.length, whole.set.points.length);
  assert.equal(split.markers.length, whole.markers.length, 'its name stays');
  assert.deepEqual([...split.apart.points.slice(0, 3)], [...whole.set.points].slice(4 * env.items.filter((it) => it.id !== 'curated:milky_way' && Array.isArray(it.xyz_Mpc)).findIndex((it) => it.id === 'lvdb:m31'), 4 * env.items.filter((it) => it.id !== 'curated:milky_way' && Array.isArray(it.xyz_Mpc)).findIndex((it) => it.id === 'lvdb:m31') + 3));
});

await test('universe/shaders: a model\'s simulated stars keep their magnitude\'s light in the simulated colour; the web\'s simulated points do not change', async () => {
  const { pointsVertex, WEB_APPEARANCE } = U.points;
  const { MILKY_WAY_APPEARANCE, ANDROMEDA_APPEARANCE } = await import('../js/universe/shaders/galaxymodel.js');
  assert.match(pointsVertex(WEB_APPEARANCE), /simulated \? vec3\(0\.5804, 0\.5647, 0\.7216\) \* 0\.40 : pointLight\(/);
  for (const a of [MILKY_WAY_APPEARANCE, ANDROMEDA_APPEARANCE]) {
    const src = pointsVertex(a);
    assert.match(src, /simulated \? vec3\(0\.5804, 0\.5647, 0\.7216\) \* 0\.40 \* lightLevel\(pointLight\(aPoint\.w, value, measured, eyeSpace\)\) : pointLight\(/);
  }
  assert.deepEqual(ANDROMEDA_APPEARANCE.attributes, ['abs_mag', 'colour']);
  assert.deepEqual(MILKY_WAY_APPEARANCE.attributes, ['abs_g', 'bp_rp']);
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

await test('universe/mode: lazy, behind the development switch, and in step with the mode it replaces', async () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  // Nothing in js/universe/ may be a static import of the boot graph.
  const statics = (f) => [...read(f).matchAll(/^\s*(?:import|export)\s[^;]*?from\s*['"](\.[^'"]+)['"]/gm)].map((m) => new URL(m[1], `https://x/${f}`).pathname.slice(1));
  const seen = new Set(['js/app.js']);
  const queue = ['js/app.js'];
  while (queue.length) for (const d of statics(queue.shift())) if (!seen.has(d)) { seen.add(d); queue.push(d); }
  assert.deepEqual([...seen].filter((f) => f.startsWith('js/universe/')), [], 'js/universe/ must load only on entering the map');
  assert.ok(!/universe/.test(read('index.html')), 'index.html must not mention the map before the release is cut');
  // The one way in is the map's entry module (js/mapentry.js), only
  // behind the development switch; the dock's switch opens the map through it.
  const dock = read('js/layersdock.js');
  const entry = read('js/mapentry.js');
  assert.match(dock, /universeMap\s*\?\s*await openUniverseMap\(v\)\s*:\s*await \(await import\('\.\/cosmos3d\.js'\)\)\.setCosmicWeb\(/);
  assert.match(entry, /const mode = await import\('\.\/universe\/mode\.js'\);\n  if \(!on\) return mode\.setUniverseMap\(false\);/);
  assert.match(entry, /readPref\('universe-dev', false\) === true/);
  assert.match(entry, /export function initUniverseEntry\(dockSwitch\) \{\n  if \(!universeMapEnabled\(\)\) return;/);
  const others = readdirSync(new URL('../js/', import.meta.url)).filter((f) => f.endsWith('.js') && f !== 'mapentry.js');
  for (const f of others) assert.ok(!/universe\/|universe-dev/.test(read(`js/${f}`)), `js/${f} reaches the map outside its entry module`);
  // Both modes mark sky-only controls through the one list: the data-sky-only attribute in index.html.
  const selector = (src) => src.match(/const SKY_ONLY = '([^']+)';/)?.[1];
  assert.equal(selector(read('js/universe/mode.js')), '[data-sky-only]');
  assert.equal(selector(read('js/cosmos3d.js')), '[data-sky-only]');
  assert.match(read('css/style.css'), /body\.cosmos-on \[data-sky-only\]\{ display: none !important; \}/);
  // The switch is read from the query or from the end of the fragment, where people type it.
  const { universeAskedIn: askedIn } = await import('../js/mapentry.js');
  assert.equal(askedIn('?universe=1', ''), '1');
  assert.equal(askedIn('?a=b&universe=0', '#ra=1'), '0');
  assert.equal(askedIn('', '#ra=240.05&dec=-39.3&fov=180&survey=P%2FSPHEREx%2Fcolor?universe=1'), '1');
  assert.equal(askedIn('', '#ra=240.05&universe=1&fov=180'), '1');
  assert.equal(askedIn('', '#universe=0'), '0');
  assert.equal(askedIn('', '#ra=1&dec=2'), null);
  assert.equal(askedIn('?universe=2', '#notuniverse=1x'), null);
  // The mode-switch contract's names.
  const mode = read('js/universe/mode.js');
  for (const name of ['setUniverseMap', 'universeState', 'showView', 'universeDebug', 'setReleaseGrace']) assert.match(mode, new RegExp(`export (async )?function ${name}\\(`));
  assert.match(mode, /export const UNIVERSE_STATE_EVENT = 'universe:state';/);
  assert.match(entry, /addEventListener\('universe:state'/);
});

await test('mapentry: the view label names what is on screen; the map only once it has the screen', async () => {
  const { viewLabelText } = await import('../js/mapentry.js');
  assert.equal(viewLabelText('off'), 'Observed sky');
  assert.equal(viewLabelText('on'), '3D map');
  // Loading or failed: the sky is still what is seen, so nothing names the map yet.
  assert.equal(viewLabelText('loading'), 'Observed sky');
  assert.equal(viewLabelText('failed'), 'Observed sky');
  // Back from the map, the sky is said to be seen from Earth; the map itself is never "from Earth".
  assert.equal(viewLabelText('off', true), 'Observed sky from Earth');
  assert.equal(viewLabelText('failed', true), 'Observed sky from Earth');
  assert.equal(viewLabelText('on', true), '3D map');
  // It changes at the midpoint of the dissolve between the views (mode.js's 'universe:dissolve', phase 'mid'),
  // which every entry and exit starts after the scene's own event.
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const mode = read('js/universe/mode.js');
  assert.match(mode, /document\.body\.classList\.add\('cosmos-on', 'universe-on'\);[^]*?announce\('on', 'request'\);\n[^\n]*\n  startDissolve\('map'\);/);
  assert.match(mode, /announce\('off', reason\);[^]*?startDissolve\('sky'\);/);
  assert.match(read('js/mapentry.js'), /if \(phase === 'mid'\) label\.textContent = viewLabelText\(to === 'map' \? 'on' : 'off', landedFromMap\);/);
  assert.match(read('js/mapentry.js'), /if \(mapOn && !on\) landedFromMap = true;\n    mapOn = on;/);
});

await test('universe/handover: lift-off and landing dissolve the sky and the map over 400 ms; the label turns half way; instant with animations off', () => {
  const { skyMapDissolve: D, ARRIVAL_FADE_MS } = U.handover;
  assert.equal(ARRIVAL_FADE_MS, 400);
  // Lift-off: the map's opacity rises 0 -> 1 as a smoothstep in time; the sky's share is the rest.
  const up = [-50, 0, 100, 200, 300, 400, 900].map((t) => D(t, 'map'));
  assert.deepEqual(up.map((s) => +s.map.toFixed(4)), [0, 0, 0.1563, 0.5, 0.8438, 1, 1]);
  for (const s of up) assert.ok(Math.abs(s.map + s.sky - 1) < 1e-12, 'the two views share the screen: never both gone');
  assert.deepEqual(up.map((s) => s.label), ['sky', 'sky', 'sky', 'map', 'map', 'map', 'map']);
  assert.deepEqual(up.map((s) => s.done), [false, false, false, false, false, true, true]);
  // Landing is the exact reverse.
  for (const t of [0, 50, 150, 199, 200, 250, 399, 400]) {
    const a = D(t, 'map'), b = D(t, 'sky');
    assert.ok(Math.abs(a.map - b.sky) < 1e-12 && a.done === b.done, `landing mirrors lift-off at ${t} ms`);
    assert.equal(b.label, t >= 200 ? 'sky' : 'map');
  }
  // Monotonic and continuous: no frame jumps.
  let last = 0;
  for (let t = 0; t <= 400; t += 4) { const m = D(t, 'map').map; assert.ok(m >= last && m - last < 0.02); last = m; }
  // Animations off: the end state at once, whatever the time.
  for (const t of [0, 10, 1000]) {
    assert.deepEqual(D(t, 'map', false), { map: 1, sky: 0, label: 'map', done: true });
    assert.deepEqual(D(t, 'sky', false), { map: 0, sky: 1, label: 'sky', done: true });
  }
});

await test('universe/camera: sky and map hand their subject over: directions round-trip, object, direction or unchanged', async () => {
  const L = await import('../js/universe/camera.js');
  const { LOG_D_MAX } = await import('../js/universe/camera.js');
  const { raDecToVec } = await import('../js/astro.js');
  const sepRad = (a, b) => { const u = raDecToVec(a.raDeg, a.decDeg), v = raDecToVec(b.raDeg, b.decDeg); return Math.atan2(Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]), u[0] * v[0] + u[1] * v[1] + u[2] * v[2]); };
  // Sky -> map -> sky directions round-trip within 1e-6 rad, at any length, across the RA wrap and near the poles.
  for (const [ra, dec] of [[0, 0], [359.9999, 12.5], [187.706, 12.391], [80.8942, -69.7561], [10, 89.99], [200, -89.99], [123.4, -0.001]]) {
    for (const r of [1, 4e16, 3e26]) {
      const back = L.raDecOf(L.dirOf(ra, dec).map((x) => x * r));
      assert.ok(sepRad({ raDeg: ra, decDeg: dec }, back) < 1e-6, `${ra},${dec} at ${r} m round-trips: ${JSON.stringify(back)}`);
    }
    // ...and map -> sky -> map.
    const v = [Math.cos(ra), Math.sin(dec), 0.3];
    const n = Math.hypot(...v), rd = L.raDecOf(v), w = L.dirOf(rd.raDeg, rd.decDeg);
    assert.ok(Math.acos(Math.min(1, (v[0] * w[0] + v[1] * w[1] + v[2] * w[2]) / n)) < 1e-6);
  }
  assert.equal(L.raDecOf([0, 0, 0]), null);
  // Looking along a direction: the camera's forward (minus "back") is the direction, focus Earth, the default scale.
  const back = (p) => [Math.cos(p.pitch) * Math.cos(p.yaw), Math.cos(p.pitch) * Math.sin(p.yaw), Math.sin(p.pitch)];
  const along = L.poseAlong(L.dirOf(187.706, 12.391));
  assert.deepEqual(along.focus, [0, 0, 0]);
  assert.equal(along.logD, LOG_D_MAX);
  assert.ok(sepRad({ raDeg: 187.706, decDeg: 12.391 }, L.raDecOf(back(along).map((x) => -x))) < 1e-6);
  // The map's things (world metres).
  const MPC = 3.0856775814913673e22;
  const virgo = { id: 'cluster:virgo', names: ['Virgo Cluster', 'M87'], posM: L.dirOf(187.706, 12.391).map((x) => x * 16.5 * MPC) };
  const lmc = { id: 'lvdb:lmc', names: ['Large Magellanic Cloud'], posM: L.dirOf(80.8942, -69.7561).map((x) => x * 0.04959 * MPC) };
  const earth = { id: 'home:earth', names: ['Earth'], posM: [0, 0, 0] };
  const objects = [earth, virgo, lmc];
  const sky = { raDeg: 10, decDeg: 20, fovDeg: 60 };
  // (a) A selection the map knows, by id, by any name (case and punctuation aside), or by direction alone.
  for (const selection of [{ id: 'cluster:virgo', raDeg: 0, decDeg: 0 }, { name: 'm 87', raDeg: 0, decDeg: 0 }, { name: 'Messier 87', raDeg: 187.7062, decDeg: 12.3911 }]) {
    const plan = L.openingPlan({ selection, sky }, objects);
    assert.equal(plan.kind, 'object', JSON.stringify(selection));
    assert.equal(plan.object.id, 'cluster:virgo');
  }
  // Framed on it with Earth in view (within 20 degrees of the centre, the short side's half-field).
  const pose = L.poseFor(L.openingPlan({ selection: { name: 'Large Magellanic Cloud', raDeg: 80.8942, decDeg: -69.7561 }, sky }, objects));
  assert.deepEqual(pose.focus, lmc.posM);
  const b = back(pose), d = 10 ** pose.logD, eye = pose.focus.map((x, i) => x + b[i] * d);
  const toEarth = eye.map((x) => -x), fwd = b.map((x) => -x);
  const offDeg = Math.acos((toEarth[0] * fwd[0] + toEarth[1] * fwd[1] + toEarth[2] * fwd[2]) / Math.hypot(...toEarth)) * 180 / Math.PI;
  assert.ok(offDeg > 5 && offDeg < 20, `Earth stays in view, ${offDeg} degrees off centre`);
  // (c) A selection the map does not know stays a direction, and the readout says so; no distance is invented.
  const dirPlan = L.openingPlan({ selection: { name: 'Some quasar', raDeg: 30, decDeg: -40 }, sky }, objects);
  assert.equal(dirPlan.kind, 'direction');
  assert.deepEqual(L.poseFor(dirPlan).focus, [0, 0, 0]);
  assert.match(L.openingLine(dirPlan), /from Earth.*direction only/);
  assert.doesNotMatch(L.openingLine(dirPlan), /light-years|\d/);
  // (b) Nothing selected: looking out from Earth along the sky's centre; a narrow sky centred on a known thing opens on it.
  assert.equal(L.openingPlan({ selection: null, sky }, objects).kind, 'along');
  assert.equal(L.openingPlan({ selection: null, sky: { raDeg: 187.71, decDeg: 12.39, fovDeg: 60 } }, objects).kind, 'along');
  assert.equal(L.openingPlan({ selection: null, sky: { raDeg: 187.71, decDeg: 12.39, fovDeg: 2 } }, objects).object?.id, 'cluster:virgo');
  assert.match(L.openingLine(L.openingPlan({ selection: null, sky }, objects)), /from Earth/);
  assert.equal(L.openingPlan({ selection: null, sky: null }, objects).kind, 'none');
  assert.equal(L.poseFor({ kind: 'none' }), null);
  // Earth is never a subject.
  assert.equal(L.findObject({ name: 'Earth', raDeg: 0, decDeg: 0 }, objects), null);
  // Map -> sky: the opened thing hands back the sky's own position for it; another focus, its direction from Earth; Earth, unchanged.
  const openedPlan = L.openingPlan({ selection: { name: 'M87', raDeg: 187.7058, decDeg: 12.3912 }, sky }, objects);
  assert.deepEqual(L.landingPlan(virgo.posM, openedPlan), { kind: 'direction', raDeg: 187.7058, decDeg: 12.3912, name: 'M87' });
  const toLmc = L.landingPlan(lmc.posM, openedPlan);
  assert.ok(toLmc.kind === 'direction' && sepRad(toLmc, { raDeg: 80.8942, decDeg: -69.7561 }) < 1e-6 && toLmc.name === null);
  assert.deepEqual(L.landingPlan([0, 0, 0], openedPlan), { kind: 'unchanged' });
  assert.deepEqual(L.landingPlan([1e6, 0, 0], null), { kind: 'unchanged' });
  assert.equal(L.landingPlan([0, 0, 1e20], L.openingPlan({ selection: null, sky }, objects)).decDeg, 90);
});

await test('mapentry: the hand-over\'s sky side: what the sky shows, and the commands that land it', async () => {
  const { handoffFrom, landingCommands } = await import('../js/mapentry.js');
  const state = (ra, dec, fov, surveyId = 'P/SDSS9/color') => ({ schemaVersion: 1, scene: 'sky', timeUtc: null, sky: { raDeg: ra, decDeg: dec, fovDeg: fov, projection: 'SIN' }, surveyId, selection: null });
  assert.deepEqual(handoffFrom(state(10, 20, 60), { name: 'M87', aliases: ['Virgo A', 3], ra: 187.7, dec: 12.4 }),
    { selection: { id: null, name: 'M87', aliases: ['Virgo A'], raDeg: 187.7, decDeg: 12.4 }, sky: { raDeg: 10, decDeg: 20, fovDeg: 60 } });
  assert.equal(handoffFrom(state(10, 20, 60), null).selection, null);
  assert.equal(handoffFrom(state(10, 20, 60), { name: 'x', ra: NaN, dec: 0 }).selection, null);
  const before = { raDeg: 10, decDeg: 20, fovDeg: 60, surveyId: 'P/SDSS9/color' };
  // A direction: centred on it, the field of view and band of before.
  assert.deepEqual(landingCommands({ kind: 'direction', raDeg: 187.7, decDeg: 12.4 }, before, state(10, 20, 60, 'P/PanSTARRS/DR1/color-z-zg-g')), [
    { type: 'survey.select', payload: { surveyId: 'P/SDSS9/color' }, source: 'system' },
    { type: 'sky.goto', payload: { raDeg: 187.7, decDeg: 12.4, fovDeg: 60, animate: false }, source: 'system' }]);
  // Unchanged: nothing to do when the sky is still where it was; back to it if it moved.
  assert.deepEqual(landingCommands({ kind: 'unchanged' }, before, state(10, 20, 60)), []);
  assert.deepEqual(landingCommands({ kind: 'unchanged' }, before, state(11, 20, 60)), [{ type: 'sky.goto', payload: { raDeg: 10, decDeg: 20, fovDeg: 60, animate: false }, source: 'system' }]);
  assert.deepEqual(landingCommands(null, before, state(11, 20, 60)), []);
  // Both ways end to end: a sky direction opens the map on it, the map's focus lands the sky on it;
  // a focus with no sky direction (Earth itself) keeps the sky's previous view.
  const C = await import('../js/universe/camera.js');
  const virgo = { id: 'cluster:virgo', names: ['Virgo Cluster'], posM: C.dirOf(187.706, 12.391).map((x) => x * 5e23) };
  const objects = [{ id: 'home:earth', names: ['Earth'], posM: [0, 0, 0] }, virgo];
  const opened = C.openingPlan(handoffFrom(state(10, 20, 60), { name: 'Virgo Cluster', ra: 187.706, dec: 12.391 }), objects);
  assert.equal(opened.kind, 'object');
  assert.deepEqual(landingCommands(C.landingPlan(C.poseFor(opened).focus, opened), before, state(10, 20, 60)),
    [{ type: 'sky.goto', payload: { raDeg: 187.706, decDeg: 12.391, fovDeg: 60, animate: false }, source: 'system' }]);
  const along = C.openingPlan(handoffFrom(state(10, 20, 60), null), objects);
  assert.equal(along.kind, 'along');
  const earthFocus = C.landingPlan(C.poseFor(along).focus, along);
  assert.deepEqual(earthFocus, { kind: 'unchanged' });
  assert.deepEqual(landingCommands(earthFocus, before, state(10, 20, 60)), [], 'the sky keeps its view');
  assert.deepEqual(landingCommands(earthFocus, before, state(10, 20, 30)), [{ type: 'sky.goto', payload: { raDeg: 10, decDeg: 20, fovDeg: 60, animate: false }, source: 'system' }], 'the sky gets its previous view back');
  // Every command it makes is one the dispatcher accepts.
  const { checkCommand } = await import('../js/commands.js');
  for (const c of landingCommands({ kind: 'direction', raDeg: 359.99, decDeg: -89.9 }, before, state(10, 20, 60, 'P/PanSTARRS/DR1/color-z-zg-g'))) assert.ok(checkCommand(c).ok, JSON.stringify(c));
});

await test('universe/layers/bodies: a depth-only pass is not counted as drawn', async () => {
  const { createBodiesLayer } = await import('../js/universe/layers/bodies.js');
  const noop = () => {};
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? 0 : noop) });
  const program = () => ({ handle: {}, attributes: {}, uniforms: {} });
  const renderer = /** @type {any} */ ({ gl, program, vertexArray: () => ({}), buffer: () => ({}), free: noop, texture: () => ({}), bindFrame: noop, bindLocal: noop });
  const layer = /** @type {any} */ (createBodiesLayer());
  layer.init(renderer);
  layer.setState({ positionsM: { sun: [0, 0, 0], earth: [1.5e11, 0, 0] }, orbitsAu: {} });
  const fs = {};
  layer.prepare(fs);
  layer.opaque(fs, { kind: 'opaque', depthOnly: true });
  assert.equal(layer.stats().drawn, 0, 'the depth-only pass draws nothing visible');
  layer.opaque(fs, { kind: 'opaque' });
  assert.equal(layer.stats().drawn, 2, 'the visible pass counts each body once');
  layer.opaque(fs, { kind: 'opaque', depthOnly: true });
  assert.equal(layer.stats().drawn, 2, 'a later depth-only pass adds nothing');
});

// ------------------------------------------- startup and capabilities ---

// A fake browser for js/capabilities.js: each capability on or off.
function fakeEnv({ webgl2 = true, webgl = true, wasm = true, compile = true, workers = true, local = true, session = true } = {}) {
  const lost = [];
  const store = (ok) => ({
    setItem: (k) => { if (!ok) throw Object.assign(new Error('denied'), { name: 'SecurityError' }); },
    removeItem: () => {}
  });
  return {
    lost,
    env: {
      createCanvas: () => ({
        getContext: (type) => {
          if (type === 'webgl2' && webgl2) return { getExtension: (n) => (n === 'WEBGL_lose_context' ? { loseContext: () => lost.push('webgl2') } : null) };
          if (type === 'webgl' && webgl) return { getExtension: (n) => (n === 'WEBGL_lose_context' ? { loseContext: () => lost.push('webgl') } : null) };
          return null;
        }
      }),
      WebAssembly: wasm ? { Module: function () { if (!compile) throw new Error('CompileError: refused by policy'); } } : undefined,
      Worker: workers ? function () {} : undefined,
      localStorage: local ? store(true) : store(false),
      sessionStorage: session ? store(true) : store(false)
    }
  };
}

await test('capabilities: the probe reports each capability on its own, and releases the contexts it made', async () => {
  const { probeCapabilities } = await import('../js/capabilities.js');
  let f = fakeEnv();
  assert.deepEqual(probeCapabilities(f.env), { webgl2: true, webgl: true, webassembly: true, workers: true, storage: 'persistent' });
  assert.deepEqual(f.lost.sort(), ['webgl', 'webgl2'], 'every probe context must be released at once');
  f = fakeEnv({ webgl2: false });
  assert.equal(probeCapabilities(f.env).webgl2, false);
  assert.equal(probeCapabilities(f.env).webgl, true, 'WebGL 1 is reported separately');
  assert.equal(probeCapabilities(fakeEnv({ wasm: false }).env).webassembly, false);
  assert.equal(probeCapabilities(fakeEnv({ compile: false }).env).webassembly, false, 'WebAssembly that may not compile is absent for the engine');
  assert.equal(probeCapabilities(fakeEnv({ workers: false }).env).workers, false);
  assert.equal(probeCapabilities(fakeEnv({ local: false }).env).storage, 'session-only');
  assert.equal(probeCapabilities(fakeEnv({ local: false, session: false }).env).storage, 'none');
  // A canvas that throws is a capability that is absent, not a crash.
  const throwing = { ...fakeEnv().env, createCanvas: () => { throw new Error('no document'); } };
  const caps = probeCapabilities(throwing);
  assert.equal(caps.webgl2, false);
  assert.equal(caps.webgl, false);
});

await test('capabilities: an engine failure is explained by what is missing, in plain words, never by the network', async () => {
  const { probeCapabilities, diagnoseEngineFailure, engineError } = await import('../js/capabilities.js');
  const caps = (o) => probeCapabilities(fakeEnv(o).env);
  const webglErr = new Error('WebGL2 not supported by your browser');
  const cases = [
    // [error, capabilities, expected kind, retry offered]
    [webglErr, caps({ webgl2: false }), 'webgl2-missing', false],
    [webglErr, caps({ webgl2: false, webgl: false }), 'webgl2-missing', false],
    [new ReferenceError('WebAssembly is not defined'), caps({ wasm: false }), 'webassembly-missing', false],
    [engineError('engine-stalled', 'stalled'), caps({ compile: false }), 'webassembly-missing', false],
    // The engine script itself never arrived, but WebAssembly is missing: that explains it.
    [engineError('engine-missing', 'no A'), caps({ wasm: false }), 'webassembly-missing', false],
    [engineError('engine-missing', 'no A'), caps(), 'engine-missing', true],
    // The browser offers WebGL2 yet the engine could not get a context.
    [webglErr, caps(), 'graphics-failed', true],
    [engineError('engine-stalled', 'stalled'), caps(), 'engine-stalled', true],
    [new Error('Worker is not defined'), caps({ workers: false }), 'workers-missing', false],
    [new TypeError('x is undefined'), caps(), 'unknown', true]
  ];
  for (const [err, c, kind, retry] of cases) {
    const d = diagnoseEngineFailure(err, c);
    assert.equal(d.kind, kind, `${err.message} with ${JSON.stringify(c)}`);
    assert.equal(d.retry, retry, `${kind}: retry`);
    const words = [d.title, d.reason, ...d.actions].join(' ');
    assert.ok(d.title && d.reason && d.actions.length, `${kind}: a title, a reason and something to do`);
    // Graphics and capability failures are never put down to the network,
    // and no failure suggests weakening the browser's protection.
    if (kind !== 'engine-missing' && kind !== 'unknown') {
      assert.ok(!/\bonline\b|network|content blocker|connection|internet/i.test(words), `${kind} blames the network: ${words}`);
    }
    assert.ok(!/turn off|switch off|disable|lockdown mode is off|allow unsafe|lower (the )?security/i.test(words), `${kind} suggests weakening security: ${words}`);
    assert.ok(!/\bTypeError\b|\bReferenceError\b|undefined|not defined/.test(words), `${kind}: no raw error text on screen: ${words}`);
  }
  assert.match(diagnoseEngineFailure(webglErr, caps({ webgl2: false })).reason, /WebGL2/);
  assert.match(diagnoseEngineFailure(new Error('x'), caps({ wasm: false })).reason, /WebAssembly/);
});

await test('capabilities: the diagnostic report is plain text with the probe and the error, for the person to copy', async () => {
  const { probeCapabilities, diagnoseEngineFailure, diagnosticReport } = await import('../js/capabilities.js');
  const caps = probeCapabilities(fakeEnv({ webgl2: false }).env);
  const err = new Error('WebGL2 not supported by your browser');
  const report = diagnosticReport({
    diagnosis: diagnoseEngineFailure(err, caps), caps, error: err,
    version: 'dsa-shell-v999', userAgent: 'TestBrowser/1.0', when: new Date('2026-12-04T10:00:00Z'), page: '/index.html'
  });
  for (const want of ['dsa-shell-v999', 'TestBrowser/1.0', '2026-12-04T10:00:00.000Z', 'webgl2: no', 'webgl: yes',
    'webassembly: yes', 'workers: yes', 'storage: persistent', 'webgl2-missing', 'WebGL2 not supported by your browser']) {
    assert.ok(report.includes(want), `the report must include ${want}:\n${report}`);
  }
  assert.ok(report.split('\n').length < 60, 'the report stays short enough to paste');
});

await test('sky session: starting, then unavailable; waiters are dropped and the sky can no longer be provided', async () => {
  // A fresh module instance (the query string), so no other test's state leaks in.
  const s = await import('../js/skysession.js?unavailable');
  assert.equal(s.skyState(), 'starting');
  let called = 0;
  s.whenSky(() => called++);
  s.markSkyUnavailable();
  assert.equal(s.skyState(), 'unavailable');
  s.whenSky(() => called++);
  assert.equal(called, 0, 'nothing waits for a sky that will not come');
  assert.equal(s.skySession(), null);
  assert.throws(() => s.provideSky(/** @type {any} */ ({})), /unavailable/);
  const r = await import('../js/skysession.js?ready');
  r.whenSky(() => called++);
  r.provideSky(/** @type {any} */ ({ aladin: {} }));
  assert.equal(r.skyState(), 'ready');
  assert.equal(called, 1);
  assert.throws(() => r.markSkyUnavailable(), /already provided/);
});

await test('3-D legends: a measured direction and redshift, a distance computed with the stated cosmology; the edge is a model (D6, decision 34)', () => {
  // The legend sentences as the two engines build them (string literals in the source).
  const strings = (f) => repoFile(f).replace(/'\s*\+\s*'/g, '');   // joined literals read as one
  for (const f of ['js/cosmos3d.js', 'js/universe/mode.js']) {
    const text = strings(f);
    assert.doesNotMatch(text, /at its measured distance|Each point is a measured galaxy/, `${f}: a modelled distance called measured`);
    assert.match(text, /redshift/, `${f}: the legend must say the redshift is what is measured`);
    assert.match(text, /computed from the redshift/, `${f}: the legend must say the distance is computed`);
    assert.match(text, /Planck 2018/, `${f}: the legend must name the cosmology`);
  }
  const map = strings('js/universe/mode.js');
  assert.doesNotMatch(map, /sphere is the edge of the observable universe/, 'the edge is not a thing the map measured');
  assert.match(map, /calculated limit of what light has had time to reach us/);
  assert.match(map, /not a wall/);
  assert.match(map, /not the edge of the data/);
});

await test('sound effects: off unless switched on (decision 32); the tour and About never say sound is on', () => {
  // The audio module starts silent until the dock applies the person's choice.
  assert.match(repoFile('js/sound.js'), /^let enabled = false;/m, 'js/sound.js must start with sound effects off');
  // The switch's default for someone with no saved choice (a saved one wins: js/dock.js addToggle).
  const row = /addToggle\(catalogList, \{\s*label: 'Sound effects',[^}]*?checked: (true|false)/.exec(repoFile('js/layersdock.js'));
  assert.ok(row, 'the Sound effects switch is built in js/layersdock.js');
  assert.equal(row[1], 'false', 'a new visitor starts with sound effects off');
  assert.match(repoFile('js/dock.js'), /const initial = saved \?\? checked;/, 'a saved choice, on or off, is kept exactly');
  for (const f of ['js/guide.js', 'js/ui.js']) {
    assert.doesNotMatch(userText(f).replace(/^import .*$/gm, ''), /sound|audio/i, `${f}: the first-visit tour and About must not say or imply sound is on`);
  }
});

// ------------------------------------------------- parallax and distance ---

await test('parallax: a distance only from a positive parallax with an error and S/N >= 5; every other case says why', async () => {
  const { parallaxDistance, PLX_MIN_SNR, measurement } = await import('../js/parallax.js');
  assert.equal(PLX_MIN_SNR, 5);
  // null, undefined, '' and junk are missing, never zero; a real 0 stays 0.
  for (const v of [null, undefined, '', '   ', 'abc', NaN, Infinity]) assert.equal(measurement(v), null, `measurement(${String(v)})`);
  assert.equal(measurement(0), 0);
  assert.equal(measurement('2.5'), 2.5);
  const fixtures = [
    // [parallax mas, error mas, kind, text must match, text must not match]
    [null, null, 'unknown', /no parallax/, /\d+(\.\d+)? pc/],
    [undefined, 0.1, 'unknown', /no parallax/, /pc/],
    ['', 0.1, 'unknown', /no parallax/, /pc/],
    [-2.5, 0.8, 'unknown', /not positive/, /pc|-400/],
    [-2.5, null, 'unknown', /not positive/, /pc/],
    [0, 0.3, 'unknown', /not positive/, /pc|Infinity/],
    [0.05, null, 'uncertain', /no stated error/, /pc|20000|20,000/],
    [0.05, 0, 'uncertain', /no stated error/, /pc/],
    [0.05, 0.1, 'uncertain', /too imprecise/, /pc|20000|20,000/],
    [0.2, 0.3, 'uncertain', /too imprecise/, /pc/],
    [2.0, 0.5, 'uncertain', /too imprecise/, /pc/]   // S/N 4: just short
  ];
  for (const [plx, err, kind, yes, no] of fixtures) {
    const d = parallaxDistance(plx, err);
    assert.equal(d.kind, kind, `${plx} ± ${err}`);
    assert.match(d.text, yes, `${plx} ± ${err}: ${d.text}`);
    assert.doesNotMatch(d.text, no, `${plx} ± ${err}: ${d.text}`);
    assert.equal(d.pc, undefined, `${plx} ± ${err}: no number of parsecs`);
  }
  // Good: 1000 / parallax, to the precision the measurement supports.
  let d = parallaxDistance(2.0, 0.4);   // S/N exactly 5: 500 pc ± 20 %
  assert.equal(d.kind, 'distance');
  near(d.pc, 500, 1e-9);
  assert.match(d.text, /^≈ 1,600 light-years \(500 pc\)/, d.text);
  assert.match(d.text, /2\.0 ± 0\.4 mas|2\.00 ± 0\.40 mas/);
  d = parallaxDistance(768.0665, 0.0499);   // Proxima Centauri, Gaia DR3
  assert.equal(d.kind, 'distance');
  assert.match(d.text, /^≈ 4\.246 light-years \(1\.302 pc\)/, d.text);
  d = parallaxDistance(0.813, 0.04);   // ≈ 5 % error: three significant figures, never 0.1 pc
  assert.match(d.text, /^≈ 4,010 light-years \(1,230 pc\)/, d.text);
  // Never negative, never enormous, never infinite.
  for (const [p, e] of [[-0.001, 0.0001], [1e-9, 1e-11], [1e-9, null], [0.005, 0.0005]]) {
    const v = parallaxDistance(p, e);
    assert.ok(v.kind !== 'distance' || v.pc < 1e7, `${p} ± ${e}: ${v.text}`);
    assert.doesNotMatch(v.text, /-\d|Infinity|NaN/, `${p} ± ${e}: ${v.text}`);
  }
});

await test('parallax: the SIMBAD tap path asks for the error and never inverts a null, negative, tiny or error-less parallax', async () => {
  const savedFetch = globalThis.fetch;
  const asked = [];
  let answer = null;
  globalThis.fetch = async (url) => {
    const q = new URL(String(url)).searchParams.get('query') || '';
    asked.push(q);
    const body = /allfluxes/.test(q)
      ? { metadata: [{ name: 'V' }], data: [] }
      : { metadata: ['oid', 'main_id', 'otype', 'ra', 'dec', 'plx_value', 'plx_err', 'sp_type', 'dist'].map((name) => ({ name })),
          data: [[1, 'TEST', '*', 10, 20, answer[0], answer[1], 'G2V', 0]] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const { fetchSimbadNear } = await import('../js/simbad.js');
    const cases = [
      [[-2.5, 0.8], 'unknown'], [[0, 0.5], 'unknown'], [[null, null], 'unknown'],
      [[0.05, 0.4], 'uncertain'], [[0.05, null], 'uncertain'], [[12.5, 0.05], 'distance']
    ];
    let i = 0;
    for (const [plx, kind] of cases) {
      answer = plx;
      const rec = await fetchSimbadNear(10 + i++ * 0.01, 20, 1 / 3600);
      assert.equal(rec.distance.kind, kind, `SIMBAD plx ${plx[0]} ± ${plx[1]}: ${rec.distance.text}`);
      assert.doesNotMatch(rec.distance.text, /-\d|Infinity|NaN/);
      assert.equal(rec.parallaxMas, plx[0] == null ? null : plx[0], 'a null parallax stays null');
    }
    assert.match(asked.find((q) => /FROM basic/.test(q)), /plx_err/, 'the query must ask for the parallax error');
    assert.match(fetchSimbadNear.toString(), /parallaxDistance/, 'SIMBAD uses the one parallax rule');
  } finally {
    globalThis.fetch = savedFetch;
  }
});

await test('parallax: a tapped Gaia source follows the same rule, under both column spellings', async () => {
  const { tappedSourceRecord } = await import('../js/tappedsource.js');
  const src = (data) => tappedSourceRecord({ ra: 10, dec: 20, catalog: { name: 'Gaia DR3' }, data: { Source: '123', RA_ICRS: 10, DE_ICRS: 20, Gmag: 12.3, ...data } });
  const dist = (data) => src(data)?.distanceText || '';
  assert.match(dist({ Plx: 0.05 }), /no stated error/, 'a parallax without an error is not a measured distance (D3)');
  assert.match(dist({ Plx: 0.05, e_Plx: null }), /no stated error/);
  assert.match(dist({ Plx: 0.05, e_Plx: '' }), /no stated error/);
  assert.match(dist({ Plx: -1.2, e_Plx: 0.3 }), /not positive/);
  assert.match(dist({ Plx: 0, e_Plx: 0.3 }), /not positive/);
  assert.match(dist({ Plx: null, e_Plx: 0.3 }), /no parallax/);
  assert.match(dist({}), /no parallax/);
  assert.match(dist({ Plx: 0.2, e_Plx: 0.3 }), /too imprecise/);
  assert.match(dist({ Plx: 10.0, e_Plx: 0.05 }), /\(100\.0 pc\)/);
  assert.match(dist({ parallax: 10.0, parallax_error: 0.05 }), /\(100\.0 pc\)/, 'the Gaia archive spelling');
  const rec = src({ Plx: 10.0, e_Plx: 0.05 });
  assert.equal(rec.name, 'Gaia DR3 123');
  assert.equal(rec.mag, '12.30 (Gaia G)');
  assert.equal(src({ Source: null }), null, 'no id: not a catalogue source record');
});

// ----------------------------------------------- navigation state (2.2) ---
// js/navstate.js: the one ViewState, its links and its history entries
// (docs/how-it-works/navigation.md). DOM-free, so all of it runs here.

// The link reader every release up to v123 shipped (js/viewstate.js
// parseViewHash), kept verbatim as the reference the new reader must match.
function legacyParseViewHash(hash) {
  try {
    const p = new URLSearchParams(hash.slice(1));
    const ra = parseFloat(p.get('ra'));
    const dec = parseFloat(p.get('dec'));
    const fov = parseFloat(p.get('fov'));
    if (!Number.isFinite(ra) || !Number.isFinite(dec)) return null;
    return {
      ra: ((ra % 360) + 360) % 360,
      dec: Math.min(90, Math.max(-90, dec)),
      fov: Number.isFinite(fov) ? Math.min(320, Math.max(0.02, fov)) : null,
      survey: p.get('survey'),
      view: p.get('view') === 'inside' ? 'inside' : null
    };
  } catch (err) { return null; }
}

await test('navigation state: every legacy link opens exactly as it did (position, zoom, band, projection)', async () => {
  const { parseLink } = await import('../js/navstate.js');
  const { bootBand } = await import('../js/bootband.js');
  const { SURVEYS } = await import('../js/surveys.js');
  const enc = encodeURIComponent;
  const links = [
    ...SURVEYS.map((s) => `#ra=83.82200&dec=-5.39100&fov=12.000&survey=${enc(s.id)}`),
    ...SURVEYS.map((s) => `#ra=10.68470&dec=41.26900&fov=1.500&survey=${enc(s.id)}&view=inside`),
    `#ra=266.41683&dec=-29.00781&fov=60.000&survey=${enc('P/NVSS')}`,           // a band that left the rail
    `#ra=266.41683&dec=-29.00781&fov=60.000&survey=${enc('P/Fermi/color')}`,
    `#ra=266.41683&dec=-29.00781&fov=60.000&survey=${enc('P/Not/a/band')}`,     // unknown
    '#ra=12.5&dec=-30.25&survey=P%2F2MASS%2Fcolor',                             // no fov
    '#ra=12.5&dec=-30.25',                                                      // no fov, no band
    '#ra=-10&dec=95&fov=0.001',                                                  // wrapped and clamped
    '#ra=720.5&dec=-120&fov=999&view=globe',
    '#ra=359.999999&dec=0&fov=320',
    '#ra=0&dec=0&fov=60&survey=&view=inside',                                    // empty band
    '#dec=10&fov=3', '#ra=10', '#', '', '#survey=P%2FGaia%2Fcolor',              // not a link: Sgr A*
    '#ra=83.822&dec=-5.391&fov=12&survey=P%2FGaia%2Fcolor&universe=1',           // the map switch typed at the end
    '#ra=1e2&dec=-2.5e1&fov=1E1'
  ];
  for (const h of links) {
    const old = legacyParseViewHash(h);
    const got = parseLink(h);
    if (!old) { assert.equal(got, null, `${h}: not a link before, not a link now`); continue; }
    assert.ok(got, `${h}: a link before must stay a link`);
    assert.equal(got.raDeg, old.ra, `${h}: ra`);
    assert.equal(got.decDeg, old.dec, `${h}: dec`);
    assert.equal(got.fovDeg, old.fov, `${h}: fov`);
    assert.equal(got.projection, old.view === 'inside' ? 'STG' : null, `${h}: view`);
    // The band is allow-listed, and opens on exactly what it opened on before.
    const before = bootBand({ unstick104: true, default2mass: true }, old.survey ?? null);
    const after = bootBand({ unstick104: true, default2mass: true }, got.surveyId);
    assert.deepEqual([after.railId, after.baseId, after.dropHash], [before.railId, before.baseId, before.dropHash], `${h}: the band it opens on`);
    const stuck = bootBand({ band: 'P/DSS2/color' }, got.surveyId);
    assert.equal(stuck.dropHash, bootBand({ band: 'P/DSS2/color' }, old.survey ?? null).dropHash, `${h}: the old unstick erase still applies the same way`);
    assert.ok(got.surveyId === null || SURVEYS.some((s) => s.id === got.surveyId), `${h}: only a band on the rail comes out`);
    assert.equal(got.linkVersion, 0, `${h}: a link without v is a legacy link`);
  }
});

await test('navigation state: malformed, oversized and hostile links are refused or bounded, never thrown', async () => {
  const { parseLink, MAX_LINK_LENGTH } = await import('../js/navstate.js');
  for (const h of ['#ra=abc&dec=1', '#ra=NaN&dec=1', '#ra=Infinity&dec=1', '#ra=1e999&dec=1', '#ra=1&dec=-Infinity',
    '#ra=12abc&dec=1', '#ra=0x10&dec=1', '#ra= 1&dec=1', '#ra=1&dec=1.2.3', '#ra=&dec=', '#ra=1%00&dec=2']) {
    assert.equal(parseLink(h), null, `${h} is not a usable position`);
  }
  for (const v of [null, undefined, 42, {}, ['#ra=1&dec=2']]) assert.equal(parseLink(/** @type {any} */ (v)), null, `${String(v)} is not a link`);
  const long = `#ra=1&dec=2&fov=3&survey=P%2FGaia%2Fcolor&pad=${'x'.repeat(MAX_LINK_LENGTH)}`;
  assert.equal(parseLink(long), null, 'an over-long address is not read at all');
  assert.equal(parseLink(`#ra=${'1'.repeat(40)}&dec=2`), null, 'an over-long number is refused');
  for (const bad of [['java', 'script:alert(1)'].join(''), '<script>alert(1)</script>', 'x'.repeat(500), '../../etc', 'P/Gaia/color\u0000']) {
    const got = parseLink(`#ra=1&dec=2&survey=${encodeURIComponent(bad)}`);
    assert.equal(got?.surveyId, 'P/2MASS/color', `${JSON.stringify(bad).slice(0, 40)}: an unknown band opens on the default band`);
  }
  const extra = parseLink('#__proto__=1&constructor=2&ra=1&dec=2&lat=37.77&lon=-122.42&obs=1&t=2020-01-01T00:00:00Z&sel=M31&scene=cosmic-web&v=1');
  assert.deepEqual(Object.keys(extra).sort(), ['decDeg', 'fovDeg', 'linkVersion', 'projection', 'raDeg', 'surveyId'], 'unknown keys are ignored, never copied');
  assert.equal(extra.linkVersion, 1);
  assert.equal(Object.getPrototypeOf(extra), Object.prototype, 'no prototype pollution');
  assert.equal(parseLink('#ra=1&dec=2&v=abc').linkVersion, 0, 'a nonsense version is a legacy link');
  assert.equal(parseLink('#ra=1&dec=2&v=7').raDeg, 1, 'a newer version is read for the fields it shares');
  assert.equal(parseLink('#ra=1&dec=2&ra=5').raDeg, 1, 'a repeated key: the first one counts, as before');
});

await test('navigation state: a link round-trips, is the old format plus v=1, and never carries the observer', async () => {
  const { encodeLink, parseLink, VIEW_SCHEMA } = await import('../js/navstate.js');
  assert.equal(VIEW_SCHEMA, 1);
  const state = {
    schemaVersion: 1, scene: 'sky', timeUtc: '2031-05-04T03:02:01.000Z',
    sky: { raDeg: 83.8221234, decDeg: -5.3911234, fovDeg: 12.34567, projection: 'STG' },
    surveyId: 'P/PanSTARRS/DR1/color-z-zg-g', selection: { id: null, name: 'Orion Nebula', raDeg: 83.82, decDeg: -5.39 },
    lat: 37.77, lon: -122.42, observer: { lat: 37.77, lon: -122.42 }
  };
  const h = encodeLink(/** @type {any} */ (state));
  // The writer before (js/viewstate.js currentViewUrl), plus the version key at the end.
  const old = `#ra=${(83.8221234).toFixed(5)}&dec=${(-5.3911234).toFixed(5)}&fov=${(12.34567).toFixed(3)}&survey=${encodeURIComponent(state.surveyId)}&view=inside`;
  assert.equal(h, `${old}&v=1`);
  assert.deepEqual([...new URLSearchParams(h.slice(1)).keys()], ['ra', 'dec', 'fov', 'survey', 'view', 'v'], 'nothing but the view goes in a link');
  assert.ok(!/37\.77|122\.42|lat|lon|Orion|2031/.test(h), 'no observer, selection or time in a link');
  const back = parseLink(h);
  near(back.raDeg, 83.82212, 1e-9); near(back.decDeg, -5.39112, 1e-9); near(back.fovDeg, 12.346, 1e-9);
  assert.equal(back.surveyId, state.surveyId);
  assert.equal(back.projection, 'STG');
  assert.equal(back.linkVersion, 1);
  const globe = encodeLink(/** @type {any} */ ({ ...state, sky: { ...state.sky, projection: 'SIN' } }));
  assert.ok(!globe.includes('view='), 'the globe view is the default and is not written');
  assert.equal(encodeLink(/** @type {any} */ ({ ...state, sky: null })), '', 'no sky, no link');
  // Every state the reader accepts, the writer writes and the reader reads back.
  for (const [ra, dec, fov] of [[0, -90, 0.02], [359.999994, 90, 320], [180, 0, 60]]) {
    const s = { ...state, sky: { raDeg: ra, decDeg: dec, fovDeg: fov, projection: 'SIN' } };
    const p = parseLink(encodeLink(/** @type {any} */ (s)));
    assert.ok(p && Math.abs(wrap180(p.raDeg - ra)) < 1e-5 && Math.abs(p.decDeg - dec) < 1e-5 && Math.abs(p.fovDeg - fov) < 1e-3, `round trip at ${ra}, ${dec}, ${fov}`);
  }
});

await test('navigation state: a state is checked field by field; anything else is dropped', async () => {
  const { validateViewState } = await import('../js/navstate.js');
  const good = {
    schemaVersion: 1, scene: 'sky', timeUtc: null,
    sky: { raDeg: 10, decDeg: 20, fovDeg: 30, projection: 'SIN' },
    surveyId: 'P/Gaia/color', selection: { id: null, name: 'M31', raDeg: 10.68, decDeg: 41.27 }
  };
  assert.deepEqual(validateViewState(good), good);
  assert.deepEqual(validateViewState({ ...good, junk: 1, sky: { ...good.sky, extra: 2 } }), good, 'unknown fields are dropped');
  assert.deepEqual(validateViewState({ ...good, timeUtc: '2031-05-04T03:02:01.000Z' }).timeUtc, '2031-05-04T03:02:01.000Z');
  assert.deepEqual(validateViewState({ ...good, sky: null, surveyId: null, selection: null }).sky, null, 'no sky is a valid state');
  for (const [what, bad] of [
    ['scene', { ...good, scene: 'mars' }],
    ['schema', { ...good, schemaVersion: 2 }],
    ['ra', { ...good, sky: { ...good.sky, raDeg: NaN } }],
    ['dec', { ...good, sky: { ...good.sky, decDeg: 95 } }],
    ['fov', { ...good, sky: { ...good.sky, fovDeg: 0 } }],
    ['projection', { ...good, sky: { ...good.sky, projection: 'TAN' } }],
    ['survey', { ...good, surveyId: 'P/NVSS' }],
    ['time', { ...good, timeUtc: 'yesterday' }],
    ['time not UTC', { ...good, timeUtc: '2031-05-04T03:02:01+02:00' }],
    ['selection name', { ...good, selection: { ...good.selection, name: 'x'.repeat(5000) } }],
    ['selection position', { ...good, selection: { ...good.selection, decDeg: -91 } }],
    ['not an object', 'state'], ['null', null]
  ]) assert.equal(validateViewState(/** @type {any} */ (bad)), null, `${what}: refused`);
});

await test('navigation state: read from the modules that own each piece, never kept as a copy', async () => {
  const { readViewState } = await import('../js/navstate.js');
  const sky = {
    aladin: { getRaDec: () => [370.5, 45], getFov: () => [12, 12] },
    spectrum: { nearestSurveyId: () => 'P/DSS2/color' },
    view: { viewMode: () => 'inside' }
  };
  const now = new Date('2031-05-04T03:02:01Z');
  const rec = { name: 'Andromeda Galaxy', typeLabel: 'Galaxy', ra: 10.6847, dec: 41.269 };
  const s = readViewState({ sky: /** @type {any} */ (sky), owner: null, now, shifted: true, record: rec });
  assert.deepEqual(s, {
    schemaVersion: 1, scene: 'sky', timeUtc: '2031-05-04T03:02:01.000Z',
    sky: { raDeg: 10.5, decDeg: 45, fovDeg: 12, projection: 'STG' },
    surveyId: 'P/DSS2/color',
    selection: { id: null, name: 'Andromeda Galaxy', raDeg: 10.6847, decDeg: 41.269 }
  });
  assert.equal(readViewState({ sky: null, owner: 'cosmos', now, shifted: false, record: null }).scene, 'cosmic-web');
  assert.equal(readViewState({ sky: null, owner: 'universe', now, shifted: false, record: null }).scene, 'universe-map');
  assert.equal(readViewState({ sky: null, owner: 'gyro', now, shifted: false, record: null }).scene, 'sky', 'gyro and playback move the sky; the scene is still the sky');
  const none = readViewState({ sky: null, owner: null, now, shifted: false, record: null });
  assert.deepEqual([none.sky, none.surveyId, none.timeUtc, none.selection], [null, null, null, null]);
  const broken = { ...sky, aladin: { getRaDec: () => { throw new Error('mid-init'); }, getFov: () => [1] } };
  assert.equal(readViewState({ sky: /** @type {any} */ (broken), owner: null, now, shifted: false, record: null }).sky, null, 'an engine that cannot answer yet reads as no sky');
  assert.equal(readViewState({ sky: /** @type {any} */ (sky), owner: null, now, shifted: false, record: { name: 'x', ra: NaN, dec: 1 } }).selection, null, 'a record without a position is not a selection');
});

await test('navigation state: changes are announced from the existing subscriptions', async () => {
  const { watchViewSources } = await import('../js/navstate.js');
  const subs = { zoom: [], position: [], doc: [] };
  const session = { onZoom: (fn) => subs.zoom.push(fn), onPosition: (fn) => subs.position.push(fn) };
  let notes = 0;
  const stop = watchViewSources(() => notes++, {
    whenSky: (fn) => fn(/** @type {any} */ (session)),
    onTimeChange,
    listen: (type, fn) => subs.doc.push([type, fn])
  });
  subs.zoom[0](); subs.position[0]();
  assert.equal(notes, 2, 'the sky engine\'s zoom and position events');
  setAppTime(new Date(Date.now() + 3600e3));
  assert.equal(notes, 3, 'the app clock');
  setAppTime(null);
  assert.deepEqual(subs.doc.map(([t]) => t), ['universe:state'], 'the map announces its own state');
  subs.doc[0][1]();
  assert.equal(notes, 5);
  stop();
  setAppTime(new Date(Date.now() + 7200e3));
  setAppTime(null);
  assert.equal(notes, 5, 'unsubscribed from the clock');
});

await test('navigation state: a history entry comes back checked; a foreign or missing one falls back to the address', async () => {
  const { historyTarget, cleanDetail } = await import('../js/navstate.js');
  const view = {
    schemaVersion: 1, scene: 'sky', timeUtc: '2031-05-04T03:02:01.000Z',
    sky: { raDeg: 10, decDeg: 20, fovDeg: 30, projection: 'STG' },
    surveyId: 'P/Gaia/color', selection: { id: null, name: 'M31', raDeg: 10.68, decDeg: 41.27 }
  };
  const detail = { name: 'M31', typeLabel: 'Galaxy', ra: 10.68, dec: 41.27, extraRows: [['Mass', '1e12']], render: { type: 'star', title: null, params: { temp: 5800 } } };
  const t = historyTarget({ nav: 1, view, detail }, '#ra=1&dec=2');
  assert.deepEqual(t, {
    scene: 'sky', sky: { raDeg: 10, decDeg: 20, fovDeg: 30 }, projection: 'STG', surveyId: 'P/Gaia/color', selection: detail
  }, 'our own entry: everything but the clock (Back never moves time)');
  assert.equal(historyTarget({ nav: 1, view: { ...view, selection: null }, detail: null }, '').selection, null, 'no selection then: the panel closes');
  const fromHash = historyTarget(null, '#ra=83.822&dec=-5.391&fov=12&survey=P%2FGaia%2Fcolor');
  assert.deepEqual(fromHash, { sky: { raDeg: 83.822, decDeg: -5.391, fovDeg: 12 }, surveyId: 'P/Gaia/color' },
    'an entry without our state (an edited address, an older version): only what the link says');
  assert.ok(!('selection' in fromHash) && !('scene' in fromHash) && !('projection' in fromHash), 'and leaves the rest alone');
  assert.deepEqual(historyTarget({ nav: 1, view: { ...view, scene: 'mars' } }, '#ra=1&dec=2').sky, { raDeg: 1, decDeg: 2, fovDeg: null }, 'a damaged entry falls back to the address');
  assert.equal(historyTarget({ some: 'other app' }, '#nothing'), null);
  // A display record from history is plain data, bounded.
  const hostile = JSON.parse('{"name":"x","ra":1,"dec":2,"__proto__":{"polluted":1},"constructor":{"x":1},"extraRows":[["a","b"]]}');
  const clean = cleanDetail({ ...hostile, fn: () => 1, typeLabel: 'y'.repeat(5000), aliases: Array(500).fill('a') });
  assert.equal(/** @type {any} */ ({}).polluted, undefined);
  assert.ok(clean && !('fn' in clean) && !Object.keys(clean).includes('constructor') && clean.typeLabel === undefined && clean.aliases.length <= 50);
  assert.deepEqual(clean.extraRows, [['a', 'b']]);
  assert.equal(cleanDetail({ name: 'x', ra: NaN, dec: 1 }), null, 'a record needs a position');
  assert.equal(cleanDetail({ name: 'x', ra: 1, dec: 200 }), null);
  assert.equal(cleanDetail('M31'), null);
});

// ---------------------------------------------------- commands (2.2) ---
// js/commands.js: one dispatcher, a checked union of commands, results that
// say applied / superseded / unsupported / failed in words. Driven here with
// a fake sky and fake ports; the real ones are the browser suite's.

/** A fake sky, a fake rail and view controller, and a flight that lands when told. */
function navRig({ ready = true } = {}) {
  const sky = { ra: 266.4, dec: -29, fov: 60, mode: 'globe', band: 'P/2MASS/color' };
  const calls = [];
  const aladin = {
    getRaDec: () => [sky.ra, sky.dec], getFov: () => [sky.fov, sky.fov],
    gotoRaDec: (ra, dec) => { calls.push(['goto', ra, dec]); sky.ra = ra; sky.dec = dec; },
    setFoV: (f) => { calls.push(['fov', f]); sky.fov = f; }
  };
  const session = {
    aladin,
    spectrum: {
      nearestSurveyId: () => sky.band, getValue: () => 0,
      valueForSurveyId: (id) => (id === 'P/Gaia/color' ? 400 : 500),
      setValue: (v, o) => { calls.push(['rail', v, o]); sky.band = v === 400 ? 'P/Gaia/color' : sky.band; },
      fadeToSurvey: (id, ms) => { calls.push(['fade', id, ms]); sky.band = id; }
    },
    view: { viewMode: () => sky.mode, setViewMode: (m, o) => { calls.push(['mode', m, o]); sky.mode = m; }, updateHash() {}, applyFovLimits() {} },
    onZoom() {}, onPosition() {}
  };
  const flights = [];
  let pushes = 0, notes = 0, state = ready ? 'ready' : 'starting';
  const waiting = [];
  let shown = null;
  const deps = {
    sky: () => (state === 'ready' ? session : null),
    skyState: () => state,
    whenSky: (fn) => waiting.push(fn),
    push: () => { pushes++; },
    record: () => {},
    notify: () => { notes++; },
    setTime: (d) => calls.push(['time', d && d.toISOString()]),
    selection: () => shown,
    state: () => ({
      schemaVersion: 1, scene: 'sky', timeUtc: null,
      sky: { raDeg: sky.ra, decDeg: sky.dec, fovDeg: sky.fov, projection: sky.mode === 'inside' ? 'STG' : 'SIN' },
      surveyId: sky.band, selection: shown ? { id: null, name: shown.name, raDeg: shown.ra, decDeg: shown.dec } : null
    }),
    fly: (al, ra, dec, fov, { signal }) => new Promise((resolve) => {
      const f = { ra, dec, fov, land: () => { al.gotoRaDec(ra, dec); al.setFoV(fov); resolve(true); }, steer: () => resolve(false) };
      flights.push(f);
      signal.addEventListener('abort', () => resolve(false), { once: true });
    })
  };
  const ports = {
    showObject: (r) => { calls.push(['show', r.name]); shown = r; },
    showObjectLoading: () => calls.push(['loading']),
    closeObject: () => { calls.push(['close']); shown = null; },
    objectShown: () => !!shown
  };
  return {
    sky, calls, flights, deps, ports, session,
    pushes: () => pushes, notes: () => notes,
    becomeReady: () => { state = 'ready'; for (const fn of waiting.splice(0)) fn(session); },
    becomeUnavailable: () => { state = 'unavailable'; waiting.length = 0; }
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const readable = (r) => assert.ok(typeof r.reason === 'string' && r.reason.length > 8 && r.reason.length < 200 &&
  !/undefined|null|NaN|\[object|Error:|HTTP \d/.test(r.reason) && /^[A-Z]/.test(r.reason), `a reason a person can read: ${JSON.stringify(r.reason)}`);

await test('commands: every payload is checked before anything runs, and a refusal says why', async () => {
  const { createDispatcher, PLAY_MAX } = await import('../js/commands.js');
  const rig = navRig();
  const d = createDispatcher(rig.deps);
  d.installPorts({ ...rig.ports, resolveSearch: async () => assert.fail('must not run'), setPlayback: () => assert.fail('must not run'),
    flyTour: async () => assert.fail('must not run'), sceneAvailable: () => true, enterScene: async () => assert.fail('must not run'),
    lookupObject: async () => assert.fail('must not run') });
  const stop = { name: 'M31', caption: 'x', raDeg: 10, decDeg: 41, fovDeg: 3, surveyId: null };
  const bad = [
    {}, null, 'sky.goto', { type: 'sky.goto' }, { type: 'sky.goto', payload: { raDeg: 10 } },
    { type: 'sky.goto', payload: { raDeg: NaN, decDeg: 0 } }, { type: 'sky.goto', payload: { raDeg: 1e400, decDeg: 0 } },
    { type: 'sky.goto', payload: { raDeg: 10, decDeg: 91 } }, { type: 'sky.goto', payload: { raDeg: 10, decDeg: 0, fovDeg: 0 } },
    { type: 'sky.goto', payload: { raDeg: 10, decDeg: 0, fovDeg: 1000 } }, { type: 'sky.goto', payload: { raDeg: '10', decDeg: 0 } },
    { type: 'sky.goto', payload: { raDeg: 10, decDeg: 0, animate: 'yes' } },
    { type: 'sky.goto', payload: { raDeg: 10, decDeg: 0 }, source: 'hacker' },
    { type: 'sky.setProjection', payload: { projection: 'TAN' } },
    { type: 'survey.select', payload: { surveyId: 'P/NVSS' } }, { type: 'survey.select', payload: { surveyId: 'P/Gaia/color', fadeMs: -1 } },
    { type: 'survey.select', payload: { surveyId: 'P/Gaia/color', fadeMs: 1e9 } },
    { type: 'time.set', payload: { timeUtc: 'tomorrow' } }, { type: 'time.set', payload: { timeUtc: 1234 } }, { type: 'time.set', payload: {} },
    { type: 'time.play', payload: { speed: -1 } }, { type: 'time.play', payload: { speed: PLAY_MAX * 2 } }, { type: 'time.play', payload: { speed: Infinity } },
    { type: 'search.run', payload: { query: '' } }, { type: 'search.run', payload: { query: '   ' } }, { type: 'search.run', payload: { query: 'x'.repeat(201) } },
    { type: 'search.run', payload: { query: 42 } },
    { type: 'object.select', payload: { record: { name: 'x', ra: NaN, dec: 0 } } }, { type: 'object.select', payload: {} },
    { type: 'object.select', payload: { record: { name: 'x', ra: 1, dec: 2 }, fovDeg: -3 } },
    { type: 'object.lookup', payload: { raDeg: 10, decDeg: -100 } }, { type: 'object.lookup', payload: { raDeg: 10, decDeg: 0, radiusDeg: 5 } },
    { type: 'scene.enter', payload: { scene: 'mars' } },
    { type: 'tour.fly', payload: { destination: { ...stop, fovDeg: 0 } } }, { type: 'tour.fly', payload: { destination: { ...stop, name: '' } } },
    { type: 'tour.fly', payload: { destination: { ...stop, surveyId: 'P/NVSS' } } }, { type: 'tour.fly', payload: {} },
    { type: 'view.apply', payload: { scene: 'mars' } }, { type: 'view.apply', payload: { sky: { raDeg: 1, decDeg: 100 } } },
    { type: 'view.apply', payload: { surveyId: 'P/NVSS' } }, { type: 'view.apply', payload: { selection: { name: 'x', ra: 'a', dec: 0 } } }
  ];
  for (const c of bad) {
    const r = await d.dispatch(/** @type {any} */ (c));
    assert.equal(r.status, 'failed', `${JSON.stringify(c)?.slice(0, 120)} must be refused, got ${r.status}`);
    readable(r);
  }
  const unknown = await d.dispatch(/** @type {any} */ ({ type: 'universe.delete', payload: {} }));
  assert.equal(unknown.status, 'unsupported');
  readable(unknown);
  assert.deepEqual(rig.calls, [], 'nothing ran');
  assert.equal(rig.pushes(), 0);
  assert.equal(rig.flights.length, 0);
});

await test('commands: sky.goto flies under the arbiter: applied, superseded by a newer one or by the hand, refused in 3-D', async () => {
  const { createDispatcher } = await import('../js/commands.js');
  const { acquireView, releaseView, viewOwner, manualInput } = await import('../js/cameraowner.js');
  const rig = navRig();
  const d = createDispatcher(rig.deps);
  const a = d.dispatch({ type: 'sky.goto', payload: { raDeg: 370, decDeg: 41, fovDeg: 3 } });
  assert.equal(viewOwner(), 'flight', 'a flight holds the view');
  assert.equal(rig.pushes(), 1, 'a deliberate navigation opens a history entry');
  assert.equal(rig.flights[0].ra, 10, 'RA arrives wrapped');
  const b = d.dispatch({ type: 'sky.goto', payload: { raDeg: 83.8, decDeg: -5.4, fovDeg: 2 } });
  assert.equal((await a).status, 'superseded', 'a newer navigation supersedes the older one');
  readable(await a);
  rig.flights[1].land();
  assert.equal((await b).status, 'applied');
  assert.equal(viewOwner(), null, 'the view is released on landing');
  assert.deepEqual([rig.sky.ra, rig.sky.dec, rig.sky.fov], [83.8, -5.4, 2]);
  // The hand wins: manual input cancels the flight.
  const c = d.dispatch({ type: 'sky.goto', payload: { raDeg: 1, decDeg: 2 } });
  assert.equal(rig.flights[2].fov, 2, 'without a field of view, the current one is kept');
  manualInput('pan');
  const rc = await c;
  assert.equal(rc.status, 'superseded');
  assert.match(rc.reason, /moved the view yourself/);
  assert.equal(viewOwner(), null);
  // Zoom input cancels a flight too.
  const z = d.dispatch({ type: 'sky.goto', payload: { raDeg: 1, decDeg: 2 } });
  manualInput('zoom');
  assert.equal((await z).status, 'superseded');
  // Gyro tracking taking over evicts the flight, and a flight evicts it.
  let gyroStopped = 0;
  const g = d.dispatch({ type: 'sky.goto', payload: { raDeg: 1, decDeg: 2 } });
  acquireView('gyro', () => gyroStopped++, { yields: ['pan'] });
  assert.equal((await g).status, 'superseded');
  assert.equal(viewOwner(), 'gyro');
  const h = d.dispatch({ type: 'sky.goto', payload: { raDeg: 5, decDeg: 6 } });
  assert.equal(gyroStopped, 1, 'a flight stops gyro tracking: two loops never drive the sky');
  rig.flights.at(-1).steer();
  const rh = await h;
  assert.equal(rh.status, 'superseded', 'a flight something else steered away from');
  readable(rh);
  // From a link, Back or Forward: no new history entry.
  const before = rig.pushes();
  const u = d.dispatch({ type: 'sky.goto', payload: { raDeg: 5, decDeg: 6 }, source: 'url' });
  rig.flights.at(-1).land();
  assert.equal((await u).status, 'applied');
  assert.equal(rig.pushes(), before, 'restoring a view never adds history');
  // In 3-D the sky is not there to move.
  acquireView('cosmos', () => {});
  const r3 = await d.dispatch({ type: 'sky.goto', payload: { raDeg: 5, decDeg: 6 } });
  assert.equal(r3.status, 'unsupported');
  readable(r3);
  releaseView('cosmos');
  assert.equal(viewOwner(), null);
  // No sky yet: the newest target waits for it; no sky ever: unsupported.
  const late = navRig({ ready: false });
  const dl = createDispatcher(late.deps);
  const w1 = dl.dispatch({ type: 'sky.goto', payload: { raDeg: 1, decDeg: 1 } });
  const w2 = dl.dispatch({ type: 'sky.goto', payload: { raDeg: 2, decDeg: 2 } });
  assert.equal((await w1).status, 'superseded', 'only the newest target waits for the sky');
  late.becomeReady();
  await tick();
  assert.equal(late.flights.length, 1);
  assert.equal(late.flights[0].ra, 2);
  late.flights[0].land();
  assert.equal((await w2).status, 'applied');
  late.becomeUnavailable();
  const none = await dl.dispatch({ type: 'sky.goto', payload: { raDeg: 1, decDeg: 1 } });
  assert.equal(none.status, 'unsupported');
  readable(none);
  assert.equal(viewOwner(), null);
});

await test('commands: a slow selection never lands after the user moved on (search, tap lookup, select, close)', async () => {
  const { createDispatcher } = await import('../js/commands.js');
  const rig = navRig();
  const d = createDispatcher(rig.deps);
  /** @type {((v: any) => void)[]} */
  const slow = [];
  let network = 0;
  d.installPorts({
    ...rig.ports,
    resolveSearch: (q, { onNetwork }) => new Promise((resolve) => { onNetwork?.(); slow.push(resolve); }),
    lookupObject: () => new Promise((resolve) => slow.push(resolve))
  });
  // Search for A (slow), then select B: A's answer arrives and changes nothing.
  const a = d.dispatch({ type: 'search.run', payload: { query: 'HD 1' } }, { onNetwork: () => network++ });
  assert.equal(network, 1, 'the caller hears when a search goes to the network');
  const b = await d.dispatch({ type: 'object.select', payload: { record: { name: 'B', ra: 50, dec: 5 }, fovDeg: 0.8 } });
  assert.equal(b.status, 'applied');
  slow[0]({ ok: true, hit: { kind: 'resolved', raDeg: 10, decDeg: 10, fovDeg: 0.6, record: { name: 'A', ra: 10, dec: 10 }, label: 'A', name: 'A' } });
  const ra = await a;
  assert.equal(ra.status, 'superseded');
  readable(ra);
  assert.deepEqual(rig.calls.filter((c) => c[0] === 'show').map((c) => c[1]), ['B'], 'the panel shows B only');
  assert.deepEqual(rig.flights.map((f) => f.ra), [50], 'the view never flies to A');
  // A tap's lookup, then the panel is closed: the late answer does not reopen it.
  const t = d.dispatch({ type: 'object.lookup', payload: { raDeg: 20, decDeg: 20 } });
  assert.deepEqual(rig.calls.at(-1), ['loading'], 'the panel says it is loading at once');
  await d.dispatch({ type: 'object.close' });
  slow[1]({ ok: true, record: { name: 'Tapped', ra: 20, dec: 20 } });
  assert.equal((await t).status, 'superseded');
  assert.ok(!rig.calls.some((c) => c[0] === 'show' && c[1] === 'Tapped'), 'a closed panel stays closed');
  // A lookup that is still current shows its record; one that fails closes the panel and says why.
  const t2 = d.dispatch({ type: 'object.lookup', payload: { raDeg: 20, decDeg: 20, radiusDeg: 5 / 3600 } });
  slow[2]({ ok: true, record: { name: 'Star', ra: 20, dec: 20 } });
  assert.equal((await t2).status, 'applied');
  assert.deepEqual(rig.calls.at(-1), ['show', 'Star']);
  const t3 = d.dispatch({ type: 'object.lookup', payload: { raDeg: 20, decDeg: 20 } });
  slow[3]({ ok: false, reason: 'No details are available for that object right now.' });
  const r3 = await t3;
  assert.equal(r3.status, 'failed');
  assert.equal(r3.reason, 'No details are available for that object right now.');
  assert.deepEqual(rig.calls.at(-1), ['close']);
  // Two searches: only the second one's answer counts.
  const s1 = d.dispatch({ type: 'search.run', payload: { query: 'first' } });
  const s2 = d.dispatch({ type: 'search.run', payload: { query: 'second' } });
  slow[5]({ ok: false, code: 'not-found', reason: 'No results found for "second".' });
  slow[4]({ ok: true, hit: { kind: 'resolved', raDeg: 1, decDeg: 1, fovDeg: 0.6, record: null, label: 'first', name: 'first' } });
  assert.equal((await s1).status, 'superseded');
  const r2 = await s2;
  assert.deepEqual([r2.status, r2.code, r2.reason], ['failed', 'not-found', 'No results found for "second".']);
  assert.equal(rig.flights.length, 1, 'neither search moved the view');
  const { viewOwner, releaseView } = await import('../js/cameraowner.js');
  releaseView('flight');
  assert.equal(viewOwner(), null);
});

await test('commands: a search flies and opens the panel through the same commands, and fails in words', async () => {
  const { createDispatcher } = await import('../js/commands.js');
  const { releaseView } = await import('../js/cameraowner.js');
  const rig = navRig();
  const d = createDispatcher(rig.deps);
  const answers = {
    '10.5 41.2': { ok: true, hit: { kind: 'coordinates', raDeg: 10.5, decDeg: 41.2, fovDeg: 0.6, record: null, label: '10.5000, 41.2000', name: null } },
    m31: { ok: true, hit: { kind: 'local', raDeg: 10.68, decDeg: 41.27, fovDeg: 3, record: { name: 'Andromeda Galaxy', typeLabel: 'Galaxy', ra: 10.68, dec: 41.27 }, label: 'Andromeda Galaxy', name: 'Andromeda Galaxy' } },
    zz: { ok: false, code: 'offline', reason: "Search can't reach the name service — you appear to be offline. Try a suggestion or coordinates." },
    broken: { ok: true, hit: { kind: 'resolved', raDeg: NaN, decDeg: 0, fovDeg: 0.6, record: null, label: 'x', name: 'x' } }
  };
  d.installPorts({ ...rig.ports, resolveSearch: async (q) => answers[q] });
  const c = await d.dispatch({ type: 'search.run', payload: { query: '10.5 41.2' } });
  assert.equal(c.status, 'applied');
  assert.equal(c.value.kind, 'coordinates');
  assert.deepEqual([rig.flights[0].ra, rig.flights[0].dec, rig.flights[0].fov], [10.5, 41.2, 0.6]);
  assert.ok(!rig.calls.some((x) => x[0] === 'show'), 'coordinates open no panel');
  assert.equal(rig.pushes(), 1, 'a search is a deliberate navigation');
  const l = await d.dispatch({ type: 'search.run', payload: { query: 'm31' } });
  assert.equal(l.status, 'applied');
  assert.deepEqual(rig.calls.filter((x) => x[0] === 'show'), [['show', 'Andromeda Galaxy']]);
  assert.equal(rig.flights[1].fov, 3);
  const o = await d.dispatch({ type: 'search.run', payload: { query: 'zz' } });
  assert.deepEqual([o.status, o.code], ['failed', 'offline']);
  readable(o);
  const x = await d.dispatch({ type: 'search.run', payload: { query: 'broken' } });
  assert.equal(x.status, 'failed');
  readable(x);
  const throwing = createDispatcher(rig.deps);
  throwing.installPorts({ resolveSearch: async () => { throw new Error('HTTP 500 from somewhere'); } });
  const t = await throwing.dispatch({ type: 'search.run', payload: { query: 'q' } });
  assert.equal(t.status, 'failed');
  readable(t);
  const noPorts = await createDispatcher(rig.deps).dispatch({ type: 'search.run', payload: { query: 'q' } });
  assert.equal(noPorts.status, 'unsupported', 'a command whose module is not there');
  readable(noPorts);
  for (const f of rig.flights) f.land();
  releaseView('flight');
});

await test('commands: time, band, projection, tours and scenes each go through their one function', async () => {
  const { createDispatcher, PLAY_MAX } = await import('../js/commands.js');
  const { viewOwner, releaseView } = await import('../js/cameraowner.js');
  const rig = navRig();
  const d = createDispatcher(rig.deps);
  const played = [], toured = [], entered = [];
  /** @type {((ok: boolean) => void)[]} */
  const loads = [];
  d.installPorts({
    ...rig.ports,
    setPlayback: (s) => played.push(s),
    flyTour: (stop, signal) => new Promise((resolve) => { toured.push(stop); signal.addEventListener('abort', () => resolve(false)); loads.push(resolve); }),
    sceneAvailable: (s) => s !== 'universe-map',
    enterScene: (s) => new Promise((resolve) => { entered.push(s); loads.push(resolve); })
  });
  assert.equal((await d.dispatch({ type: 'time.set', payload: { timeUtc: '2031-05-04T03:02:01.000Z' } })).status, 'applied');
  assert.equal((await d.dispatch({ type: 'time.set', payload: { timeUtc: '+010000-01-01T00:00:00.000Z' } })).status, 'applied', 'any instant the clock can hold');
  assert.equal((await d.dispatch({ type: 'time.set', payload: { timeUtc: null } })).status, 'applied');
  assert.deepEqual(rig.calls.filter((c) => c[0] === 'time'), [['time', '2031-05-04T03:02:01.000Z'], ['time', '+010000-01-01T00:00:00.000Z'], ['time', null]]);
  for (const s of [3600, 0, 0.5, PLAY_MAX * (1 + 1e-12)]) assert.equal((await d.dispatch({ type: 'time.play', payload: { speed: s } })).status, 'applied');
  assert.deepEqual(played, [3600, 0, 0, PLAY_MAX], 'below 1x stops; the top of the slider is exactly the maximum');
  assert.equal((await d.dispatch({ type: 'survey.select', payload: { surveyId: 'P/Gaia/color' } })).status, 'applied');
  assert.equal((await d.dispatch({ type: 'survey.select', payload: { surveyId: 'P/DSS2/color', fadeMs: 900 } })).status, 'applied');
  assert.deepEqual(rig.calls.filter((c) => c[0] === 'rail' || c[0] === 'fade'), [['rail', 400, { settle: true }], ['fade', 'P/DSS2/color', 900]]);
  await d.dispatch({ type: 'sky.setProjection', payload: { projection: 'STG' } });
  await d.dispatch({ type: 'sky.setProjection', payload: { projection: 'SIN' }, source: 'url' });
  assert.deepEqual(rig.calls.filter((c) => c[0] === 'mode'), [['mode', 'inside', { announce: true }], ['mode', 'globe', { announce: false }]],
    'a restored projection is not announced');
  // A tour flight holds the view, adds history, and is superseded by the next press.
  const stop = { name: 'Orion Nebula', caption: 'A stellar nursery.', raDeg: 83.82, decDeg: -5.39, fovDeg: 1.2, surveyId: 'P/DSS2/color' };
  const p0 = rig.pushes();
  const t1 = d.dispatch({ type: 'tour.fly', payload: { destination: stop }, source: 'tour' });
  assert.equal(viewOwner(), 'flight');
  const t2 = d.dispatch({ type: 'tour.fly', payload: { destination: { ...stop, name: 'Pleiades' } }, source: 'tour' });
  assert.equal((await t1).status, 'superseded');
  loads.at(-1)(true);
  assert.equal((await t2).status, 'applied');
  assert.equal(viewOwner(), null);
  assert.deepEqual(toured.map((t) => t.name), ['Orion Nebula', 'Pleiades']);
  assert.equal(rig.pushes(), p0 + 2);
  // Scenes: entering adds history and is superseded by leaving before it loaded.
  const e1 = d.dispatch({ type: 'scene.enter', payload: { scene: 'cosmic-web' } });
  const e2 = d.dispatch({ type: 'scene.enter', payload: { scene: 'sky' } });
  loads.at(-2)(true); loads.at(-1)(true);
  assert.equal((await e1).status, 'superseded');
  assert.equal((await e2).status, 'applied');
  assert.deepEqual(entered, ['cosmic-web', 'sky']);
  assert.equal(rig.pushes(), p0 + 3, 'entering a scene adds history; leaving does not');
  const um = await d.dispatch({ type: 'scene.enter', payload: { scene: 'universe-map' } });
  assert.equal(um.status, 'unsupported');
  readable(um);
  const e3 = d.dispatch({ type: 'scene.enter', payload: { scene: 'cosmic-web' } });
  loads.at(-1)(false);
  const r3 = await e3;
  assert.equal(r3.status, 'failed', 'a scene that could not open');
  readable(r3);
  assert.ok(rig.notes() > 0, 'changes are announced for the address');
  releaseView('flight');
});

await test('commands: a search flight lands exactly on its target even when the engine\'s glide stops short; a stopped one stays put', async () => {
  const { flyTo } = await import('../js/commands.js');
  const v = { ra: 0, dec: 0, fov: 60 };
  // An engine whose glide, when the flight's time is up, is still a little short of the target
  // (a slow frame on a loaded machine): the flight must not record that as its landing.
  const engine = {
    getRaDec: () => [v.ra, v.dec], getFov: () => [v.fov],
    gotoRaDec: (ra, dec) => { v.ra = ra; v.dec = dec; },
    setFoV: (f) => { v.fov = f; },
    animateToRaDec: (ra, dec) => { v.ra = ra * 0.999; v.dec = dec * 0.999; }
  };
  assert.equal(await flyTo(/** @type {any} */ (engine), 83.8221, -5.3911, 0.8, { animate: true }), true);
  assert.deepEqual([v.ra, v.dec, v.fov], [83.8221, -5.3911, 0.8], 'landed exactly where it was sent');
  const ctrl = new AbortController();
  const p = flyTo(/** @type {any} */ (engine), 10, 10, 2, { animate: true, signal: ctrl.signal });
  ctrl.abort('manual');
  assert.equal(await p, false);
  await new Promise((r) => setTimeout(r, 1300));
  assert.ok(Math.abs(v.ra - 9.99) < 1e-9 && v.fov === 0.8, `a stopped flight neither lands nor zooms afterwards: ${JSON.stringify(v)}`);
});

await test('commands: view.apply restores scene, band, projection, selection and view through the same commands, skipping what already matches', async () => {
  const { createDispatcher } = await import('../js/commands.js');
  const { releaseView } = await import('../js/cameraowner.js');
  const rig = navRig();
  const d = createDispatcher(rig.deps);
  d.installPorts({ ...rig.ports, sceneAvailable: () => true, enterScene: async () => true });
  const p0 = rig.pushes();
  const r = d.dispatch({ type: 'view.apply', payload: {
    scene: 'sky', sky: { raDeg: 10.68, decDeg: 41.27, fovDeg: 3 }, projection: 'STG', surveyId: 'P/Gaia/color',
    selection: { name: 'Andromeda Galaxy', ra: 10.68, dec: 41.27 }
  }, source: 'url' });
  await tick();
  rig.flights.at(-1).land();
  assert.equal((await r).status, 'applied');
  assert.deepEqual(rig.calls.map((c) => c[0]), ['mode', 'rail', 'show', 'goto', 'fov']);
  assert.equal(rig.pushes(), p0, 'Back and Forward add no history');
  // The same target again: nothing to do, nothing done.
  rig.calls.length = 0;
  const again = await d.dispatch({ type: 'view.apply', payload: {
    scene: 'sky', sky: { raDeg: 10.68, decDeg: 41.27, fovDeg: 3 }, projection: 'STG', surveyId: 'P/Gaia/color',
    selection: { name: 'Andromeda Galaxy', ra: 10.68, dec: 41.27 }
  }, source: 'url' });
  assert.equal(again.status, 'applied');
  assert.deepEqual(rig.calls, [], 'already there');
  // An entry with no selection closes the panel; one without a selection field leaves it.
  await d.dispatch({ type: 'view.apply', payload: { surveyId: 'P/Gaia/color' }, source: 'url' });
  assert.deepEqual(rig.calls, []);
  await d.dispatch({ type: 'view.apply', payload: { selection: null }, source: 'url' });
  assert.deepEqual(rig.calls, [['close']]);
  releaseView('flight');
});

await test('watchdog: recognises the sky engine\'s WebKit traps in its per-frame update, nothing else', async () => {
  const { isEngineTrap } = await import('../js/watchdog.js');
  // The wordings CI runs 47327516960 and 47354888393 recorded.
  assert.ok(isEngineTrap("Unreachable code should not be executed (evaluating 'M.webclient_update(B,this.__wbg_ptr,A)')"));
  assert.ok(isEngineTrap("RuntimeError: Out of bounds memory access (evaluating 'M.webclient_update(B,this.__wbg_ptr,A)')"));
  // The aftermath alone is not a trap: a re-entrant call fails by itself.
  assert.ok(!isEngineTrap('Error: recursive use of an object detected which would lead to unsafe aliasing in rust'));
  // A trap elsewhere in the engine (an image-load closure: a wrong-size
  // Allsky mosaic), ordinary errors, and nothing at all are not either.
  assert.ok(!isEngineTrap("Unreachable code should not be executed (evaluating 'M._dyn_core__ops__function__FnMut__A____Output___R_as_wasm_bindgen__closure__WasmClosure___describe__invoke__h17c378d820227b4d(Q,A,S(I))')"));
  assert.ok(!isEngineTrap('HiPS P/2MASS/color not found at url https://example.org/hips'));
  assert.ok(!isEngineTrap(undefined));
  assert.ok(!isEngineTrap(''));
});

// ------------------------------------------- bodytiles: tiles1 tile maths ---
// js/universe/bodytiles.js: the cube-sphere projection, tile windows, the
// index reader and the screen-space-error tile selector (FORMATS.md 6).

const BT = await import('../js/universe/bodytiles.js');

await test('bodytiles: projection agrees with the Python builder (bodytiles.py)', () => {
  // Reference values made by running tools/universe/builders/bodytiles.py's dir_to_face() and
  // face_dir() (numpy, float64) on these inputs with python3 on 5 December 2026, printed with repr().
  const fwd = [
    [[1, 0.3, -0.2], 0, 0.3710943163109694, -0.2513318327560048],
    [[0.1, 2, 0.5], 1, -0.06360900502470551, 0.3119165215094773],
    [[-3, 0.4, 1.1], 2, -0.16876985263536545, 0.44747340951662523],
    [[0.2, -1, -0.7], 3, 0.2513318327560048, -0.7776004488568592],
    [[0.3, -0.4, 5], 4, -0.10164269466446359, -0.07630289694334494],
    [[0.6, 0.2, -4], 5, 0.06360900502470551, 0.1895725691099585],
    [[1, 1, 1], 0, 1.0, 1.0],
    [[1, -1, -1], 0, -1.0, -1.0],
    [[-1, 0, 0], 2, 0.0, 0.0],
    [[0, 0, 1], 4, 0.0, 0.0],
    [[0.5, 0.5, 0], 0, 1.0, 0.0]
  ];
  for (const [d, face, a, b] of fwd) {
    const r = BT.dirToFace(d[0], d[1], d[2]);
    assert.equal(r.face, face, `face of ${d}`);
    near(r.a, a, 1e-15, `a of ${d}`);
    near(r.b, b, 1e-15, `b of ${d}`);
  }
  const inv = [
    [0, 0.25, -0.5, [0.9086633352183306, 0.18074437515937392, -0.37638067707860257]],
    [1, -0.9, 0.1, [0.6482881788799114, 0.7590479329574326, 0.059738367885448486]],
    [2, 0.7, 0.7, [-0.7557023530826018, -0.4630949975682196, 0.4630949975682196]],
    [3, -1, 1, [-0.5773502691896257, -0.5773502691896258, 0.5773502691896257]],
    [4, 0.3, -0.6, [0.44394699300180984, 0.20917943015992344, 0.8712950323527736]],
    [5, -0.2, 0.8, [0.5830185184376282, -0.1270965678982287, -0.802456148077441]]
  ];
  for (const [face, a, b, v] of inv) {
    const d = BT.faceToDir(face, a, b);
    for (let i = 0; i < 3; i++) near(d[i], v[i], 1e-15, `face ${face} (${a}, ${b}) [${i}]`);
  }
  // The face table's handedness: r x u = c for every face.
  for (let f = 0; f < 6; f++) {
    const { c, r, u } = BT.faceAxes(f);
    assert.deepEqual([r[1] * u[2] - r[2] * u[1], r[2] * u[0] - r[0] * u[2], r[0] * u[1] - r[1] * u[0]].map((v) => v + 0), c);
  }
});

await test('bodytiles: direction -> (face, a, b) -> direction round trip, edges and corners included', () => {
  const vals = [];
  for (let i = 0; i <= 40; i++) vals.push(-1 + i / 20);
  vals.push(-1 + 1e-12, 1 - 1e-12, 1e-15, -1e-15, 0.9999999, -0.9999999);
  let worst = 0, n = 0;
  const fp = { face: 0, a: 0, b: 0 }, d2 = new Float64Array(3);
  for (let f = 0; f < 6; f++) {
    for (const a of vals) {
      for (const b of vals) {
        const d = BT.faceToDir(f, a, b);
        BT.dirToFace(d[0], d[1], d[2], fp);
        assert.ok(Math.abs(fp.a) <= 1 + 1e-15 && Math.abs(fp.b) <= 1 + 1e-15, 'a, b within the face');
        BT.faceToDir(fp.face, fp.a, fp.b, d2);
        worst = Math.max(worst, Math.hypot(d[0] - d2[0], d[1] - d2[1], d[2] - d2[2]));
        if (Math.abs(a) < 0.999 && Math.abs(b) < 0.999) {
          assert.equal(fp.face, f);
          near(fp.a, a, 1e-14); near(fp.b, b, 1e-14);
        }
        n++;
      }
    }
  }
  // Directions not built from face coordinates: the cube's corners, edges, axes and a spiral.
  const extra = [];
  for (const sx of [-1, 0, 1]) for (const sy of [-1, 0, 1]) for (const sz of [-1, 0, 1]) if (sx || sy || sz) extra.push([sx, sy, sz]);
  for (let i = 0; i < 2000; i++) {
    const z = 1 - (2 * i + 1) / 2000, rr = Math.sqrt(1 - z * z), lon = i * 2.399963229728653;
    extra.push([rr * Math.cos(lon), rr * Math.sin(lon), z]);
  }
  for (const v of extra) {
    const l = Math.hypot(...v);
    BT.dirToFace(v[0], v[1], v[2], fp);
    BT.faceToDir(fp.face, fp.a, fp.b, d2);
    worst = Math.max(worst, Math.hypot(v[0] / l - d2[0], v[1] / l - d2[1], v[2] / l - d2[2]));
    n++;
  }
  assert.ok(worst < 1e-12, `worst round-trip error ${worst} over ${n} directions`);
  // Ties go to the lowest face index (as numpy's argmax).
  assert.equal(BT.dirToFace(1, 1, 1).face, 0);
  assert.equal(BT.dirToFace(-1, -1, 1).face, 2);
  assert.equal(BT.dirToFace(0, -1, -1).face, 3);
});

await test('bodytiles: tile bounds tile each face exactly at levels 0-4, corners shared bit for bit', () => {
  const tb = { a0: 0, a1: 0, b0: 0, b1: 0 }, nb = { a0: 0, a1: 0, b0: 0, b1: 0 };
  for (let L = 0; L <= 4; L++) {
    const t = 1 << L;
    let area = 0;
    for (let y = 0; y < t; y++) {
      for (let x = 0; x < t; x++) {
        BT.tileBounds(L, x, y, tb);
        assert.ok(tb.a1 > tb.a0 && tb.b1 > tb.b0);
        area += (tb.a1 - tb.a0) * (tb.b1 - tb.b0);
        if (x === 0) assert.equal(tb.a0, -1);
        if (x === t - 1) assert.equal(tb.a1, 1);
        if (y === 0) assert.equal(tb.b1, 1);
        if (y === t - 1) assert.equal(tb.b0, -1);
        if (x + 1 < t) { BT.tileBounds(L, x + 1, y, nb); assert.equal(nb.a0, tb.a1, 'no gap or overlap in a'); }
        if (y + 1 < t) { BT.tileBounds(L, x, y + 1, nb); assert.equal(nb.b1, tb.b0, 'no gap or overlap in b'); }
      }
    }
    assert.equal(area, 4, `level ${L} covers the face once`);
    // Every face point falls in exactly one tile (half-open bounds), the one floor() names.
    for (let i = 0; i < 200; i++) {
      const a = Math.sin(i * 12.9898) * 0.999999, b = Math.cos(i * 78.233) * 0.999999;
      let hits = 0;
      for (let y = 0; y < t; y++) {
        for (let x = 0; x < t; x++) {
          BT.tileBounds(L, x, y, tb);
          if (a >= tb.a0 && a < tb.a1 && b > tb.b0 && b <= tb.b1) {
            hits++;
            assert.equal(x, Math.floor((a + 1) / 2 * t)); assert.equal(y, Math.floor((1 - b) / 2 * t));
          }
        }
      }
      assert.equal(hits, 1);
    }
  }
  // Neighbouring tiles' corner directions agree exactly; the centre is inside.
  const d = BT.tileDirections(3, 1, 2, 5), e = BT.tileDirections(3, 1, 3, 5), g = BT.tileDirections(3, 1, 2, 6);
  assert.deepEqual([...d.slice(3, 6)], [...e.slice(0, 3)], 'top-right = right neighbour\'s top-left');
  assert.deepEqual([...d.slice(6, 9)], [...e.slice(9, 12)]);
  assert.deepEqual([...d.slice(9, 12)], [...g.slice(0, 3)], 'bottom-left = lower neighbour\'s top-left');
  const c = BT.dirToFace(d[12], d[13], d[14]);
  BT.tileBounds(3, 2, 5, tb);
  assert.ok(c.face === 1 && c.a > tb.a0 && c.a < tb.a1 && c.b > tb.b0 && c.b < tb.b1);
});

await test('bodytiles: texture windows skip the border; a parent stands in for a child at the same picture point', () => {
  // The picture spans texels 1..254 of 256: a tile's (a, b) bounds map to s, t = 1/256 and 255/256.
  const tb = BT.tileBounds(2, 1, 3), uv = { s: 0, t: 0 };
  BT.faceUv(2, 1, 3, tb.a0, tb.b1, uv); assert.equal(uv.s, 1 / 256); assert.equal(uv.t, 1 / 256);
  BT.faceUv(2, 1, 3, tb.a1, tb.b0, uv); assert.equal(uv.s, 255 / 256); assert.equal(uv.t, 255 / 256);
  // Face pixel i's centre is tile pixel i - 254 x + 1 (FORMATS.md): pixel 254 x is texel 1's centre.
  BT.faceUv(2, 1, 3, 2 * (254 + 0.5) / (254 * 4) - 1, 1 - 2 * (3 * 254 + 0.5) / (254 * 4), uv);
  near(uv.s, 1.5 / 256, 1e-15); near(uv.t, 1.5 / 256, 1e-15);
  const own = BT.tileUvWindow(4, 9, 6);
  assert.deepEqual(own, { level: 4, x: 9, y: 6, scale: 254 / 256, offsetS: 1 / 256, offsetT: 1 / 256 });
  const win = { level: 0, x: 0, y: 0, scale: 0, offsetS: 0, offsetT: 0 };
  for (const [L, x, y] of [[4, 9, 6], [3, 0, 7], [5, 31, 0], [4, 5, 10]]) {
    const b = BT.tileBounds(L, x, y);
    for (let k = 0; k <= L; k++) {
      BT.tileUvWindow(L, x, y, L - k, win);
      assert.equal(win.level, L - k);
      assert.equal(win.x, x >> k); assert.equal(win.y, y >> k);
      for (const [p, q] of [[0, 0], [1, 1], [0.3, 0.8], [0.5, 0.5], [1, 0], [0.01, 0.99]]) {
        const a = b.a0 + p * (b.a1 - b.a0), bb = b.b1 - q * (b.b1 - b.b0);
        BT.faceUv(L - k, win.x, win.y, a, bb, uv);   // where the ancestor's own picture has that face point
        near(win.offsetS + win.scale * p, uv.s, 1e-13, `L${L} k${k} s`);
        near(win.offsetT + win.scale * q, uv.t, 1e-13, `L${L} k${k} t`);
        assert.ok(uv.s >= 1 / 256 - 1e-15 && uv.s <= 255 / 256 + 1e-15, 'inside the ancestor\'s picture');
      }
    }
  }
  assert.throws(() => BT.tileUvWindow(2, 0, 0, 3), /ancestor level/);
});

await test('bodytiles: tile paths follow the builder\'s layout', () => {
  // bodytiles.py tile_paths() gives "color/0/0/0_0.jpg" (channel/L/face/y_x.ext) under <body>/.
  assert.equal(BT.tilePath('synth', 'color', 0, 0, 0, 0, 'jpg'), 'synth/color/0/0/0_0.jpg');
  assert.equal(BT.tilePath('earth', 'color', 3, 4, 2, 5, 'jpg'), 'earth/color/3/4/5_2.jpg');
  assert.throws(() => BT.tilePath('earth', 'color', 1, 0, 2, 0, 'jpg'), /not on a level-1 face/);
  assert.throws(() => BT.tilePath('earth', 'color', 1, 6, 0, 0, 'jpg'), /face 6/);
  assert.throws(() => BT.tilePath('earth', 'color', 1.5, 0, 0, 0, 'jpg'), /level/);
});

await test('bodytiles: index.json from the builder is read; malformed ones are refused', () => {
  // index.json as bodytiles.py tile_body() wrote it for a synthetic 1024 x 512 picture (levels 0..0),
  // python3, 5 December 2026; the level-2 bitmap below is bodytiles.py bitmap() of bits {0, 5, 17, 40, 95}
  // and the level-1 one of all 24 bits.
  const real = {
    format: 'tiles1', body: 'synth', frame: 'body-fixed: +X lon 0 lat 0, +Y lon 90 E, +Z north pole',
    projection: 'cube-equal-angle', faces: ['+X', '+Y', '-X', '-Y', '+Z', '-Z'], tile_px: 256, border_px: 1,
    face_px_level0: 254, source_level_max: 0, simulated: false, source: { title: 'synthetic' },
    channels: { color: {
      extension: 'jpg', media_type: 'image/jpeg', quality: 85, colour_space: 'sRGB', levels: [0],
      presence: { 0: 'Pw==' }, tiles: { 0: 6 }, bytes: { 0: 33609 }, simulated_fraction: null
    } }
  };
  const idx = BT.parseIndex(real);
  assert.equal(idx.body, 'synth');
  assert.deepEqual(idx.channels, ['color']);
  assert.equal(idx.maxLevel('color'), 0);
  assert.equal(idx.maxLevel('aux'), -1);
  assert.equal(idx.extension('color'), 'jpg');
  for (let f = 0; f < 6; f++) assert.ok(idx.has('color', 0, f, 0, 0));
  assert.ok(!idx.has('color', 1, 0, 0, 0) && !idx.has('color', 0, 6, 0, 0) && !idx.has('color', 0, 0, 1, 0));
  assert.ok(!idx.has('clouds', 0, 0, 0, 0));
  const sparse = structuredClone(real);
  Object.assign(sparse.channels.color, { levels: [0, 1, 2], presence: { 0: 'Pw==', 1: '////', 2: 'IQACAAABAAAAAACA' },
    tiles: { 0: 6, 1: 24, 2: 5 } });
  sparse.channels.future = { anything: true };              // unknown channels are ignored
  const sp = BT.parseIndex(sparse);
  assert.equal(sp.maxLevel('color'), 2);
  const on = [];
  for (let f = 0; f < 6; f++) for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) if (sp.has('color', 2, f, x, y)) on.push(f * 16 + y * 4 + x);
  assert.deepEqual(on, [0, 5, 17, 40, 95]);
  assert.ok(sp.has('color', 1, 5, 1, 1));
  const bad = (mutate, re) => {
    const j = structuredClone(real);
    mutate(j);
    assert.throws(() => BT.parseIndex(j), re);
  };
  bad((j) => { j.format = 'tiles2'; }, /format/);
  bad((j) => { j.channels.color.levels = [0, 2]; j.channels.color.presence[2] = 'IQACAAABAAAAAACA'; }, /levels must be/);
  bad((j) => { j.channels.color.presence[0] = '//8='; }, /2 bytes, expected 1/);
  bad((j) => { j.channels.color.presence[0] = '/w=='; }, /bits set past the last tile/);
  bad((j) => { j.channels.color.tiles[0] = 5; }, /tiles says 5/);
  bad((j) => { j.channels.color.presence[0] = 'P*=='; }, /not base64/);
  bad((j) => { j.faces = ['+X', '-X', '+Y', '-Y', '+Z', '-Z']; }, /faces/);
  assert.throws(() => BT.parseIndex(null), /not a JSON object/);
});

await test('bodytiles: tile selection by screen-space error, horizon and view cone', () => {
  const R = 6371e3;
  const lon = 20 * Math.PI / 180, lat = 30 * Math.PI / 180;
  const up = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
  const east = [-Math.sin(lon), Math.cos(lon), 0];
  const fovY = 50 * Math.PI / 180, viewportPx = 1000, K = viewportPx / (2 * Math.tan(fovY / 2));
  const sel = BT.createTileSelector();
  const run = (alt, extra = {}) => {
    const eye = up.map((v) => v * (R + alt));
    const p = { radius: R, eye, forward: up.map((v) => -v), fovY, aspect: 16 / 9, viewportPx, pixelTarget: 1,
      governorScale: 1, maxLevel: 8, maxTiles: 4096, ...extra };
    const l = sel.select(p);
    const tiles = [];
    for (let i = 0; i < l.count; i++) {
      tiles.push({ level: l.level[i], face: l.face[i], x: l.x[i], y: l.y[i], dist: l.distance[i], px: l.texelPx[i] });
    }
    return { tiles, capped: l.capped, p };
  };
  // Independent checks of one result by dense sampling of each tile (33 x 33 points, edges included).
  const check = ({ tiles, capped, p }) => {
    const e = p.eye.map((v) => v / R), h = Math.hypot(...e) - 1;
    const d = new Float64Array(3);
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      if (i) assert.ok(t.dist >= tiles[i - 1].dist, 'near to far');
      assert.ok(Number.isFinite(t.dist) && Number.isFinite(t.px) && t.dist > 0);
      const b = BT.tileBounds(t.level, t.x, t.y);
      let nearSide = false, dmin = Infinity;
      for (let j = 0; j <= 32; j++) {
        for (let k = 0; k <= 32; k++) {
          BT.faceToDir(t.face, b.a0 + (b.a1 - b.a0) * j / 32, b.b0 + (b.b1 - b.b0) * k / 32, d);
          if (e[0] * d[0] + e[1] * d[1] + e[2] * d[2] >= 1 - 1e-12) nearSide = true;
          dmin = Math.min(dmin, Math.hypot(e[0] - d[0], e[1] - d[1], e[2] - d[2]));
        }
      }
      assert.ok(nearSide, `tile ${t.level}/${t.face}/${t.y}_${t.x} is wholly beyond the horizon (h ${h})`);
      assert.ok(t.dist <= dmin * (1 + 1e-9), 'the reported distance is not beyond the tile\'s nearest point');
      if (t.level < p.maxLevel && !capped) {
        const px = BT.texelAngle(t.level) / dmin * K;
        assert.ok(px <= p.pixelTarget * p.governorScale * (1 + 1e-9), `leaf texel ${px} px over the target`);
      }
    }
  };
  // Far away (10 million km): no more than the roots, the far face culled.
  const far = run(1e10);
  check(far);
  assert.ok(far.tiles.length <= 6 && far.tiles.every((t) => t.level === 0), JSON.stringify(far.tiles));
  assert.ok(!far.tiles.some((t) => t.face === 2), 'the face opposite the eye is beyond the horizon');
  // One radius up, and 300 km up: deeper tiles, the deepest near the sub-eye point.
  for (const alt of [R, 300e3]) {
    const r = run(alt);
    check(r);
    const deepest = Math.max(...r.tiles.map((t) => t.level));
    assert.ok(deepest >= (alt === R ? 2 : 4), `deepest level ${deepest} at ${alt} m`);
    const sub = BT.dirToFace(up[0], up[1], up[2]);
    const t0 = r.tiles[0], b0 = BT.tileBounds(t0.level, t0.x, t0.y);
    assert.ok(t0.level === deepest && t0.face === sub.face && sub.a >= b0.a0 && sub.a <= b0.a1 && sub.b >= b0.b0 && sub.b <= b0.b1,
      'the nearest tile holds the sub-eye point and is of the deepest level');
    const dDeep = Math.max(...r.tiles.filter((t) => t.level === deepest).map((t) => t.dist));
    for (const t of r.tiles) if (t.dist > 4 * dDeep) assert.ok(t.level < deepest, 'far tiles are coarser');
  }
  // 10 m above the ground, looking at the horizon: a few tiles, all of the deepest level, finite.
  const low = run(10, { forward: east });
  check(low);
  assert.ok(low.tiles.length >= 1 && low.tiles.length <= 16, `${low.tiles.length} tiles at 10 m`);
  assert.ok(low.tiles.every((t) => t.level === 8), 'all at the deepest level');
  near(low.tiles[0].dist, 10 / R, 1e-15, 'nearest distance is the altitude');
  // The governor's factor coarsens monotonically; maxTiles caps, keeping the near tiles fine.
  let prev = Infinity;
  const counts = [];
  for (const g of [1, 1.5, 2, 3, 4, 8, 16]) {
    const n = run(300e3, { governorScale: g }).tiles.length;
    counts.push(n);
    assert.ok(n <= prev, `governor ${g}: ${n} tiles after ${prev}`);
    prev = n;
  }
  assert.ok(counts[counts.length - 1] < counts[0], counts.join());
  const full = run(300e3);
  const capped = run(300e3, { maxTiles: 40 });
  check(capped);
  assert.ok(capped.capped && capped.tiles.length <= 40 && full.tiles.length > 40);
  assert.equal(capped.tiles[0].level, full.tiles[0].level, 'the nearest tile is still refined fully');
  // Without a view cone (forward null) at least as many tiles; the result is deterministic.
  assert.ok(run(300e3, { forward: null }).tiles.length >= full.tiles.length);
  assert.deepEqual(run(300e3).tiles, full.tiles);
  // maxLevel caps the depth.
  assert.ok(run(300e3, { maxLevel: 2 }).tiles.every((t) => t.level <= 2));
});

// ------------------------------------------------------ Saturn's rings ---

await test('universe/layers/rings: the ring plane is Saturn\'s equator (its IAU pole), the boundaries in the header are the ones drawn', async () => {
  const R = await import('../js/universe/layers/rings.js');
  const SS = await import('../js/universe/solarsystem.js');
  const { bodyById } = await import('../js/universe/bodies.js');
  const date = new Date('2026-12-04T12:00:00Z');
  const rot = SS.solarSystemAt(date).rotations.saturn;
  // The pole from the IAU model directly: alpha0, delta0 at T Julian centuries from J2000 (TT - UTC is nothing here).
  const T = (date.getTime() - Date.UTC(2000, 0, 1, 12)) / 864e5 / 36525, d2r = Math.PI / 180;
  const sat = bodyById('saturn').rotation;
  const a0 = (sat.alpha0[0] + sat.alpha0[1] * T) * d2r, d0 = (sat.delta0[0] + sat.delta0[1] * T) * d2r;
  const pole = [Math.cos(d0) * Math.cos(a0), Math.cos(d0) * Math.sin(a0), Math.sin(d0)];
  const n = R.ringNormal(rot);
  for (let k = 0; k < 3; k++) near(n[k], pole[k], 1e-6, `normal[${k}]`);
  // The mesh lies in z = 0 of the body frame (perpendicular to the pole in the world) and covers the profile.
  const mesh = R.ringMesh(1.1, 2.33, 64);
  let rMin = Infinity, rMax = 0;
  for (let i = 0; i < mesh.positions.length; i += 2) { const r = Math.hypot(mesh.positions[i], mesh.positions[i + 1]); rMin = Math.min(rMin, r); rMax = Math.max(rMax, r); }
  near(rMin, 1.1, 1e-6, 'inner vertices on the inner radius');
  assert.ok(rMax * Math.cos(Math.PI / 64) >= 2.33 - 1e-6, 'every outer chord clears the outer radius');
  assert.ok(Math.max(...mesh.indices) < mesh.positions.length / 2);
  // Boundaries ordered, and every one of them written in the header with its source.
  const K = R.RING_BOUNDARIES_KM;
  const order = [K.dInner, K.dOuter, K.cInner, K.cOuter, K.bOuter, K.cassiniOuter, K.enckeInner, K.aOuter, K.fInner];
  for (let i = 1; i < order.length; i++) assert.ok(order[i] > order[i - 1], `boundary ${i} in order`);
  assert.equal(K.cOuter, K.bInner); assert.equal(K.bOuter, K.cassiniInner); assert.equal(K.cassiniOuter, K.aInner);
  // The edges as the NSSDC fact sheet prints them (run 47466862095's log; to verify until the re-run passes).
  assert.deepEqual([K.cOuter, K.bOuter, K.cassiniOuter, K.aOuter], [91975, 117507, 122340, 136780]);
  const { readFile } = await import('node:fs/promises');
  const header = (await readFile(new URL('../js/universe/layers/rings.js', import.meta.url), 'utf8')).split('\nimport ')[0];
  for (const [k, v] of Object.entries(K)) assert.ok(header.includes(v.toLocaleString('en-US')) || header.includes(`${v} km`), `${k} = ${v} is listed in the header`);
  assert.ok(/NSSDC Saturnian Rings Fact Sheet/.test(header) && /ILLUSTRATIVE/.test(header));
  assert.ok(/illustrative/i.test(R.RINGS_CARD_NOTE) && /real/.test(R.RINGS_CARD_NOTE));
});

await test('universe/layers/rings: Saturn\'s shadow on the rings: behind the planet dark, beside it lit, the oblate shadow shorter than a sphere\'s', async () => {
  const R = await import('../js/universe/layers/rings.js');
  const { bodyById } = await import('../js/universe/bodies.js');
  const s = bodyById('saturn'), q = s.polarRadiusKm / s.equatorialRadiusKm;
  const e = 26.7 * Math.PI / 180, sun = [Math.cos(e), 0, Math.sin(e)];   // the Sun 26.7 degrees above the rings, toward +x
  assert.equal(R.shadowLight(-1.6, 0, sun, q), 0, 'behind the planet from the Sun: dark');
  assert.equal(R.shadowLight(1.6, 0, sun, q), 1, 'toward the Sun: lit');
  assert.equal(R.shadowLight(0, 1.6, sun, q), 1, 'beside the planet: lit');
  assert.equal(R.shadowLight(-0.3, 1.6, sun, q), 1, 'beside and a little behind: lit');
  // Along the anti-Sun line the shadow ends at sqrt(q^2 cos^2 e + sin^2 e) / sin e (oblate), 1 / sin e (sphere of radius a).
  const edgeO = Math.sqrt(q * q * Math.cos(e) ** 2 + Math.sin(e) ** 2) / Math.sin(e), edgeS = 1 / Math.sin(e);
  near(edgeO, 2.055, 0.005, 'oblate shadow edge'); near(edgeS, 2.227, 0.005, 'sphere shadow edge');
  for (const r of [1.9, 2.05]) assert.equal(R.shadowLight(-r, 0, sun, q), 0, `r ${r}: dark either way`);
  assert.equal(R.shadowLight(-2.15, 0, sun, q), 1, 'r 2.15: lit past the oblate planet\'s shadow');
  assert.equal(R.shadowLight(-2.15, 0, sun, 1), 0, '... but dark behind a sphere of the equatorial radius');
  assert.equal(R.shadowLight(-2.3, 0, sun, q), 1, 'r 2.3: lit either way');
  // The edge is smooth over its width, and centred on the analytic edge.
  near(R.shadowLight(-edgeO, 0, sun, q, 0.01), 0.5, 1e-6, 'half light on the edge');
  // The Sun in the ring plane (equinox): a strip one equatorial radius wide behind the planet, whatever the flattening.
  const eq = [1, 0, 0];
  assert.equal(R.shadowLight(-2, 0.5, eq, q), 0);
  assert.equal(R.shadowLight(-2, 1.2, eq, q), 1);
  assert.equal(R.shadowLight(-2, 0.99, eq, q), R.shadowLight(-2, 0.99, eq, 1), 'at equinox the oblate and sphere shadows agree');
});

await test('universe/layers/rings: light by single scattering: lit side reflects, unlit side transmits (brightest where thin), nothing edge-on to the Sun', async () => {
  const R = await import('../js/universe/layers/rings.js');
  const mu0 = 0.44;
  assert.ok(R.ringScatter(1.8, mu0, 0.5) > 4 * R.ringScatter(1.8, mu0, -0.5), 'thick B ring: much brighter on the lit side');
  assert.ok(R.ringScatter(0.1, mu0, -0.5) > R.ringScatter(1.8, mu0, -0.5), 'unlit side: the thin ring outshines the thick one');
  let best = 0, bestTau = 0;
  for (let tau = 0.01; tau < 5; tau += 0.01) { const t = R.ringScatter(tau, mu0, -0.5); if (t > best) { best = t; bestTau = tau; } }
  assert.ok(bestTau > 0.1 && bestTau < 1, `transmitted light peaks at a middling depth: ${bestTau}`);
  near(R.ringScatter(1, mu0, -mu0 - 1e-6), R.ringScatter(1, mu0, -mu0 - 2e-3), 2e-3, 'continuous where mu = mu0');
  for (const mu of [0.5, -0.5, 0.01]) assert.equal(R.ringScatter(1, 0, mu), 0, 'the Sun in the ring plane: no light either side');
  assert.ok(R.ringScatter(1, 0.01, 0.5) < 0.03, 'and nearly none just off it');
});

await test('universe/layers/rings: the ILLUSTRATIVE profile: depths by region, texel averages, mip levels filtered by footprint', async () => {
  const R = await import('../js/universe/layers/rings.js');
  const K = R.RING_BOUNDARIES_KM;
  const p = R.illustrativeProfile();
  assert.equal(p.length, R.ILLUSTRATIVE_WIDTH * 4);
  const tau = (rKm, level = p) => R.tauAt(level, rKm);
  // Second pass: ringlets vary the depth inside each region; each region's mean (as transmission) stays near its own.
  const meanTau = (a, b) => { let t = 0, n = 0; for (let r = a; r < b; r += 3) { t += Math.exp(-tau(r)); n++; } return -Math.log(t / n); };
  near(meanTau(K.bInner, K.bOuter), 1.8, 0.4, 'B ring');
  near(meanTau(K.cassiniInner + 300, K.cassiniOuter), 0.12, 0.04, 'Cassini Division');
  near(meanTau(K.cInner, K.cOuter), 0.1, 0.03, 'C ring');
  near(meanTau(K.aInner, K.enckeInner - 200), 0.6, 0.15, 'A ring');
  assert.equal(tau(K.enckeInner + K.enckeWidth / 2), 0, 'the Encke gap is empty at full resolution');
  assert.equal(tau((K.aOuter + K.fInner) / 2), 0, 'nothing between the A and F rings');
  const f = tau(K.fInner + K.fWidth / 2);
  assert.ok(f > 0.03 && f <= 0.31, `the 30 km F ring is drawn, not missing: ${f}`);
  assert.equal(tau(K.dInner - 1), 0); assert.equal(tau(R.RING_OUTER_KM + 1), 0);
  const mips = R.profileMips(p);
  assert.equal(mips.length, Math.log2(R.ILLUSTRATIVE_WIDTH) + 1);
  assert.equal(mips[mips.length - 1].length, 4, 'down to one texel');
  // Each level keeps the mean opacity (transmission) within the rounding of its steps.
  const meanA = (m) => { let s = 0; for (let i = 3; i < m.length; i += 4) s += m[i]; return s / (m.length / 4); };
  mips.forEach((m, k) => near(meanA(m), meanA(p), 0.5 * k + 0.01, `level ${k} mean opacity`));
  // A footprint wider than the Encke gap sees it as a dimming of the A ring, not as a hole that comes and goes.
  const lvl = mips[6];   // 64 texels, about 570 km
  const enc = tau(K.enckeInner + K.enckeWidth / 2, lvl), aRing = tau(K.aInner + 4000, lvl);
  assert.ok(enc > 0.2 && enc < aRing, `Encke at 570 km footprint: ${enc} against ${aRing}`);
  // Colour is weighted by opacity: an empty texel beside the B ring does not grey it.
  const bTex = 2 * Math.floor(((K.bInner + K.bOuter) / 2 - R.RING_INNER_KM) / (R.RING_OUTER_KM - R.RING_INNER_KM) * R.ILLUSTRATIVE_WIDTH / 2);
  const a0 = p[bTex * 4 + 3], a1 = p[bTex * 4 + 7];
  for (let c = 0; c < 3; c++) near(mips[1][bTex * 2 + c], (p[bTex * 4 + c] * a0 + p[bTex * 4 + 4 + c] * a1) / (a0 + a1), 1, `B colour ${c} at level 1`);
});

await test('universe/layers/rings: draws once per frame in the blended pass, premultiplied, and gives the pass its blend back', async () => {
  const { createRingsLayer } = await import('../js/universe/layers/rings.js');
  const calls = [];
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? k : (...a) => calls.push([k, ...a])) });
  const program = () => ({ handle: {}, attributes: {}, uniforms: {} });
  const freed = [];
  const renderer = /** @type {any} */ ({ gl, program, vertexArray: () => ({}), buffer: () => ({}), free: (o) => freed.push(o), texture: () => ({}),
    bindFrame: () => {}, bindLocal: (p, fs, at, unit) => calls.push(['bindLocal', at, unit]) });
  const layer = createRingsLayer();
  layer.init(renderer);
  // BODIES-PLAN 13: Saturn's 14 levels and Uranus's 14 (both 8192 texels wide).
  assert.equal(calls.filter((c) => c[0] === 'texImage2D').length, 28, 'the illustrative profile and its own mip chain, and Uranus\'s');
  assert.ok(layer.illustrative());
  const fs = /** @type {any} */ ({ eye: [0, 0, 0] });
  layer.prepare(fs, { points: 1 });
  layer.lines(fs, { kind: 'lines' });
  assert.equal(layer.stats().drawn, 0, 'nothing without Saturn\'s state');
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  layer.setState(/** @type {any} */ ({ positionsM: { sun: [0, 0, 0], saturn: [1.4e12, 0, 0] }, orbitsAu: {}, rotations: { saturn: I } }));
  calls.length = 0;
  layer.prepare(fs, { points: 1 });
  layer.lines(fs, { kind: 'lines' });
  assert.equal(layer.stats().drawn, 1);
  const blends = calls.filter((c) => c[0] === 'blendFunc').map((c) => c.slice(1).join());
  assert.deepEqual(blends, ['ONE,ONE_MINUS_SRC_ALPHA', 'SRC_ALPHA,ONE_MINUS_SRC_ALPHA']);
  assert.equal(calls.find((c) => c[0] === 'bindLocal')[2], 60268e3, 'one local unit is Saturn\'s equatorial radius');
  layer.lines({}, { kind: 'lines' });
  assert.equal(calls.filter((c) => c[0] === 'drawElements').length, 1, 'never for a frame it did not prepare');
  layer.dispose();
  assert.ok(freed.length >= 5, 'program, vertex array, two buffers and the profile are given back');
});

// ------------------------------------------ Saturn's rings, second pass ---

await test('universe/layers/rings (2nd pass): as bright as the globe at low phase, Lambert-sphere particles, an opposition surge, the unlit face dimmer', async () => {
  const R = await import('../js/universe/layers/rings.js');
  const { bodyById } = await import('../js/universe/bodies.js');
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const B = R.ILLUSTRATIVE_PROFILE.find((r) => r.name === 'B'), globe = lum(bodyById('saturn').tint);
  // The phase function is normalised over the sphere (integral of P dOmega / 4 pi = 1), 8/3 at zero phase, 0 at full forward.
  let integral = 0;
  for (let i = 0; i < 4000; i++) { const a = (i + 0.5) / 4000 * Math.PI; integral += R.ringPhase(Math.cos(a)) * Math.sin(a) * Math.PI / 4000 / 2; }
  near(integral, 1, 1e-4, 'phase normalised'); near(R.ringPhase(1), 8 / 3, 1e-9); near(R.ringPhase(-1), 0, 1e-9);
  // The calibration: a thick B ring at zero phase, without the surge, reads as the globe's tint; at any Sun elevation.
  for (const elev of [5, 15, 26.7]) {
    const s = Math.sin(elev * Math.PI / 180);
    near(R.ringLight(20, s, s, 1) / R.ringOpposition(1) * lum(B.colour), globe, 1e-3, `B ring at zero phase, Sun ${elev} degrees up`);
  }
  // Version 1's light (no phase, no gain) at the scenario's lit view was under half the globe; now above 0.65 of it.
  const s = Math.sin(26.7 * Math.PI / 180), mu = 0.5, cosA = Math.cos(52 * Math.PI / 180);
  assert.ok(R.ringScatter(1.8, s, mu) * lum(B.colour) < 0.5 * globe, 'version 1 was dim');
  assert.ok(R.ringLight(1.8, s, mu, cosA) * lum(B.colour) > 0.65 * globe, `lit B ring at 52 degrees phase: ${R.ringLight(1.8, s, mu, cosA)}`);
  // The opposition surge: 1.4 at zero phase, nothing left at 30 degrees.
  near(R.ringOpposition(1), 1 + R.RING_OPPOSITION.amplitude, 1e-9, 'surge at zero phase');
  near(R.ringOpposition(Math.cos(30 * Math.PI / 180)), 1, 1e-4, 'no surge at 30 degrees');
  // Lit against unlit face: the unlit face sees the particles' crescents, through the layer.
  const cosUnder = Math.cos(78 * Math.PI / 180);
  assert.ok(R.ringLight(1.8, s, mu, cosA) > 6 * R.ringLight(1.8, s, -0.42, cosUnder), 'thick ring: unlit face much dimmer');
  assert.ok(R.ringLight(0.1, s, -0.42, cosUnder) > 2 * R.ringLight(1.8, s, -0.42, cosUnder), 'unlit face: thin C ring outshines the B ring');
});

await test('universe/layers/rings (2nd pass): a 9 km profile with ringlets, the named gaps empty, C ring and Cassini Division greyer than B and A', async () => {
  const R = await import('../js/universe/layers/rings.js');
  const K = R.RING_BOUNDARIES_KM, p = R.illustrativeProfile();
  assert.ok((R.RING_OUTER_KM - R.RING_INNER_KM) / R.ILLUSTRATIVE_WIDTH < 10, 'texels under 10 km');
  for (const g of R.RING_GAPS) {
    assert.ok(g.toKm - g.fromKm >= 35, `${g.name} gap has a width`);
    assert.equal(R.tauAt(p, (g.fromKm + g.toKm) / 2), 0, `the ${g.name} gap is empty at its centre`);
    assert.equal(R.regionAt((g.fromKm + g.toKm) / 2), null);
  }
  for (const k of ['keelerInner', 'maxwellInner', 'colomboInner', 'huygensInner']) assert.ok(K[k] > K.dOuter && K[k] < K.aOuter, k);
  for (const g of R.RING_GAPS) {
    assert.equal(g.fromKm, K[`${g.name}Inner`], `${g.name} gap starts at its inner edge`);
    assert.equal(g.toKm, K[`${g.name}Inner`] + K[`${g.name}Width`], `${g.name} gap ends at inner + width`);
  }
  // Ringlets: the B ring's depth rises and falls many times across it (a flat region would have none).
  let turns = 0, prev = 0, prevSign = 0;
  for (let r = K.bInner + 50; r < K.bOuter - 50; r += 9) {
    const t = R.tauAt(p, r), sign = Math.sign(t - prev);
    if (sign && prevSign && sign !== prevSign) turns++;
    if (sign) prevSign = sign;
    prev = t;
  }
  assert.ok(turns > 200, `B ring ringlets: ${turns} turns`);
  // Colour: saturation (max - min) / max of the opacity-weighted mean colour of each region.
  const sat = (a, b) => {
    const c = [0, 0, 0];
    for (let r = a; r < b; r += 9) {
      const i = Math.floor((r - R.RING_INNER_KM) / (R.RING_OUTER_KM - R.RING_INNER_KM) * R.ILLUSTRATIVE_WIDTH) * 4;
      for (let k = 0; k < 3; k++) c[k] += p[i + k] * p[i + 3];
    }
    return (Math.max(...c) - Math.min(...c)) / Math.max(...c);
  };
  const sC = sat(K.cInner, K.cOuter), sCD = sat(K.cassiniInner + 300, K.cassiniOuter), sB = sat(K.bInner, K.bOuter), sA = sat(K.aInner, K.aOuter);
  assert.ok(sC < 0.5 * sB && sCD < 0.5 * sB && sC < 0.5 * sA, `C ${sC.toFixed(2)} and Cassini ${sCD.toFixed(2)} greyer than B ${sB.toFixed(2)} and A ${sA.toFixed(2)}`);
  // The detail and the profile are flagged; the gaps not yet checked against their source say so.
  assert.ok(/simulated/i.test(R.RINGS_DETAIL_NOTE) && /illustrative/i.test(R.RINGS_CARD_NOTE));
  const { readFile } = await import('node:fs/promises');
  const header = (await readFile(new URL('../js/universe/layers/rings.js', import.meta.url), 'utf8')).split('\nimport ')[0];
  for (const g of ['Colombo', 'Maxwell', 'Huygens', 'Keeler']) assert.ok(new RegExp(`${g} gap .*TO VERIFY`).test(header), `${g} flagged to verify`);
});

await test('universe/layers/rings (2nd pass): the rings\' shadow on the globe, the oblate globe, and a real profile accepted only with its meta', async () => {
  const R = await import('../js/universe/layers/rings.js');
  const { bodyById } = await import('../js/universe/bodies.js');
  const sat = bodyById('saturn'), aKm = sat.equatorialRadiusKm, q = sat.polarRadiusKm / aKm, p = R.illustrativeProfile();
  const e = 26.7 * Math.PI / 180, sun = [Math.cos(e), 0, Math.sin(e)];
  // A point of the globe (south of the rings) whose ray toward the Sun crosses the ring plane at radius rKm.
  const under = (rKm) => {
    for (let lat = -0.01; lat > -1.5; lat -= 1e-4) {
      const pt = [Math.cos(lat), 0, q * Math.sin(lat)], t = -pt[2] / sun[2];
      if (pt[0] + t * sun[0] >= rKm / aKm) return pt;
    }
    return [0, 0, -q];
  };
  const K = R.RING_BOUNDARIES_KM;
  assert.ok(R.ringShadowOnGlobe(under(105000), sun, p, aKm) < 0.05, 'under the B ring: dark');
  assert.ok(R.ringShadowOnGlobe(under((K.cassiniInner + K.cassiniOuter) / 2 + 500), sun, p, aKm) > 0.4, 'under the Cassini Division: mostly lit');
  assert.ok(R.ringShadowOnGlobe(under(84000), sun, p, aKm) > R.ringShadowOnGlobe(under(105000), sun, p, aKm) + 0.3, 'C ring shadow lighter than B ring shadow');
  assert.equal(R.ringShadowOnGlobe([0.5, 0, 0.7], sun, p, aKm), 1, 'north of the rings, the Sun north: no ring shadow');
  // The bodies layer draws Saturn as its spheroid, in units of a, and gives only Saturn the rings' shadow.
  const { createBodiesLayer } = await import('../js/universe/layers/bodies.js');
  const calls = [], uniforms = new Proxy({}, { get: (t, k) => k });
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? k : (...a) => { calls.push([k, ...a]); return {}; }) });
  const renderer = /** @type {any} */ ({ gl, program: () => ({ handle: {}, attributes: {}, uniforms }), vertexArray: () => ({}), buffer: () => ({}), free: () => {},
    texture: () => ({}), bindFrame: () => {}, bindLocal: (pr, fs, at, unit) => calls.push(['bindLocal', at, unit]) });
  const bodies = createBodiesLayer();
  bodies.init(renderer);
  bodies.setState(/** @type {any} */ ({ positionsM: { sun: [0, 0, 0], saturn: [1.4e12, 0, 0] }, orbitsAu: {}, rotations: {} }));
  const fs = /** @type {any} */ ({ eye: [0, 0, 0] });
  calls.length = 0;
  bodies.prepare(fs, { points: 1 });
  bodies.opaque(fs, { depthOnly: false });
  const i = calls.findIndex((c) => c[0] === 'bindLocal' && c[1][0] === 1.4e12);
  assert.equal(calls[i][2], aKm * 1e3, 'one local unit is Saturn\'s equatorial radius');
  const after = calls.slice(i, i + 6);
  const shape = after.find((c) => c[0] === 'uniform3f' && c[1] === 'uShape'), rings = after.find((c) => c[0] === 'uniform1f' && c[1] === 'uRings');
  assert.deepEqual(shape.slice(2, 4), [1, 1]); near(shape[4], q, 1e-12, 'c / a');
  assert.equal(rings[2], 1);
  const ringFlags = calls.filter((c) => c[0] === 'uniform1f' && c[1] === 'uRings').map((c) => c[2]);
  assert.deepEqual(ringFlags, [1], 'only Saturn takes the rings\' shadow (the Sun has its own program: sun.js)');
  // A real profile: accepted with rings.py's meta, refused with anything else; the card says which.
  const layer = R.createRingsLayer();
  layer.init(renderer);
  const meta = { format: R.RING_PROFILE_FORMAT, width: 4096, inner_km: R.RING_INNER_KM, outer_km: R.RING_OUTER_KM, simulated: false };
  const img = /** @type {any} */ ({ width: 4096, height: 1 });
  assert.equal(layer.setProfile(img, { ...meta, simulated: true }), false); assert.ok(layer.illustrative());
  assert.equal(layer.setProfile(img, { ...meta, inner_km: 70000 }), false);
  assert.ok(/illustrative/.test(layer.cardNote()) && /simulated/.test(layer.cardNote()));
  assert.equal(layer.setProfile(img, meta), true); assert.ok(!layer.illustrative());
  assert.ok(/optical depth real/.test(layer.cardNote()) && /colour illustrative/.test(layer.cardNote()) && /simulated/.test(layer.cardNote()));
});

// Saturn's globe makeover: the giant's light, planetographic latitude, the hexagon, the card's flags, and the
// map fetched only on approach (first open does not grow).
await test('Saturn\'s globe: Minnaert limb darkening and a soft terminator, planetographic latitude, the hexagon, flagged illustrative', async () => {
  const B = await import('../js/universe/bodies.js');
  const L = await import('../js/universe/layers/bodies.js');
  const S = await import('../js/universe/scene.js');
  // Light: full at the sub-solar point seen face on, darker toward the limb (k > 1), and still a little past the terminator.
  near(B.giantLight(1, 1), 1, 1e-12, 'face on, Sun overhead');
  assert.ok(B.GIANT_LOOK.minnaertK > 1, 'k > 1: limb darkening');
  assert.ok(B.giantLight(1, 0.1) < 0.75 * B.giantLight(1, 1), 'the limb is darker than the centre');
  assert.ok(B.giantLight(-0.05, 1) > 0 && B.giantLight(-0.2, 1) === 0, 'the light wraps a little past the terminator, then stops');
  for (let m = -0.2; m < 1; m += 0.05) assert.ok(B.giantLight(m + 0.05, 0.7) >= B.giantLight(m, 0.7), 'brighter as the Sun climbs');
  // Planetographic latitude: on Saturn's spheroid the normal leans poleward of the direction from the centre.
  const sat = B.bodyById('saturn'), q = sat.polarRadiusKm / sat.equatorialRadiusKm;
  near(B.planetographicLatDeg([1, 0, 0], q), 0, 1e-12, 'equator');
  near(B.planetographicLatDeg([0, 0, 1], q), 90, 1e-12, 'pole');
  const c = 45 * Math.PI / 180, g = B.planetographicLatDeg([Math.cos(c), 0, Math.sin(c)], q);
  near(Math.tan(g * Math.PI / 180), Math.tan(c) / (q * q), 1e-9, 'tan(graphic) = tan(centric) (a/c)^2');
  assert.ok(g > 50 && g < 52, `45 degrees centric is about 51 graphic on Saturn: ${g}`);
  // The hexagon: six sides, flat sides at its latitude, corners reaching further from the pole.
  assert.equal(B.SATURN_HEXAGON.sides, 6);
  const mid = (B.SATURN_HEXAGON.rotationRad * 180 / Math.PI) + 30;   // a side's middle
  assert.ok(B.insideHexagon(B.SATURN_HEXAGON.latDeg + 0.2, mid) && !B.insideHexagon(B.SATURN_HEXAGON.latDeg - 0.2, mid), 'a side lies at 78 N');
  const corner = B.SATURN_HEXAGON.rotationRad * 180 / Math.PI;
  assert.ok(B.insideHexagon(B.SATURN_HEXAGON.latDeg - 1, corner), 'a corner reaches beyond 78 N');
  for (let k = 0; k < 6; k++) assert.ok(B.insideHexagon(B.SATURN_HEXAGON.latDeg - 1, corner + 60 * k) && !B.insideHexagon(B.SATURN_HEXAGON.latDeg - 1, mid + 60 * k), `six-fold, side ${k}`);
  // The card: the stand-in says simulated/illustrative and never "measured"; Real data only says the surface is not drawn.
  const standIn = L.saturnCardNote({ mapped: false, realOnly: false });
  assert.ok(/illustrative/.test(standIn) && /simulated, not measured/.test(standIn) && /hexagon/.test(standIn), standIn);
  assert.ok(/not drawn/.test(L.saturnCardNote({ mapped: false, realOnly: true })) && !/stand-in/.test(L.saturnCardNote({ mapped: false, realOnly: true })));
  assert.ok(/Cassini map/.test(L.saturnCardNote({ mapped: true, realOnly: false })) && /simulated/.test(L.saturnCardNote({ mapped: true, realOnly: false })));
  // The map waits for Saturn to be approached: never in the first-open layers.
  assert.ok(S.SCENE_APPROACH_LAYERS.includes('saturn_color') && !S.SCENE_OTHER_LAYERS.includes('saturn_color'));
  assert.ok(S.SCENE_OTHER_LAYERS.includes('earth_color') && S.SCENE_OTHER_LAYERS.includes('moon_color'));
  assert.ok(L.SATURN_MAP_APPROACH_PX > 0);
});

await test('universe/galaxymodel: the simulated Milky Way\'s light lies on an illustrative barred spiral: frame, normalisation, arm and bar contrast, simulated stars only, flagged', async () => {
  const G = await import('../js/universe/galaxymodel.js');
  const { MILKY_WAY_APPEARANCE } = await import('../js/universe/shaders/galaxymodel.js');
  const { GALACTIC_CENTRE_DIR, GALACTIC_NORTH_DIR, objectCard } = await import('../js/universe/scale.js');
  const { SOURCE_SIMULATED } = await import('../js/universe/data.js');
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const deg = (a, b) => Math.acos(Math.min(1, dot(a, b) / Math.hypot(...a) / Math.hypot(...b))) * 180 / Math.PI;
  // The frame: orthonormal; the centre 8.122 kpc away towards the map's Galactic centre; z near the north Galactic pole.
  const { x, y, z, centrePc } = G.GALACTOCENTRIC;
  for (const [a, b] of [[x, y], [y, z], [z, x]]) assert.ok(Math.abs(dot(a, b)) < 1e-8);
  for (const a of [x, y, z]) assert.ok(Math.abs(Math.hypot(...a) - 1) < 1e-8);
  assert.ok(Math.abs(Math.hypot(...centrePc) - 8122) < 0.01 && deg(centrePc, GALACTIC_CENTRE_DIR) < 0.01 && deg(x, GALACTIC_CENTRE_DIR) < 0.2);
  assert.ok(deg(z, GALACTIC_NORTH_DIR) < 0.3, `z ${deg(z, GALACTIC_NORTH_DIR)} deg from the pole`);
  const sun = G.icrsToGalactocentric([0, 0, 0]);
  assert.ok(Math.abs(sun[0] + 8122) < 0.1 && Math.abs(sun[1]) < 0.01 && Math.abs(sun[2] - 20.8) < 0.01, `the Sun ${sun}`);
  const p = [1234, -5678, 910];
  G.galactocentricToIcrs(G.icrsToGalactocentric(p)).forEach((v, k) => assert.ok(Math.abs(v - p[k]) < 1e-6));
  // Light is shared out, not added: the mean over the model's thin disc is 1.
  assert.ok(Math.abs(G.spiralMeanOverDisc(2500, G.SPIRAL_NORM) - 1) < 1e-9);
  // Arms against the gaps between them, at every radius sampled; trailing arms (azimuth grows outwards: the Galaxy turns to -phi).
  const radii = [5000, 7000, 9000, 11000, 13000];
  const s = G.spiralSamples(radii);
  s.arm.forEach((a, i) => assert.ok(G.spiralWeight(...a) > 3 * G.spiralWeight(...s.gap[i]), `arm ${a} vs gap ${s.gap[i]}`));
  const unwrapped = s.arm.filter((_, i) => i % 2 === 0).map(([ax, ay]) => Math.atan2(ay, ax));
  for (let i = 1; i < unwrapped.length; i++) assert.ok(((unwrapped[i] - unwrapped[i - 1] + 4 * Math.PI) % (2 * Math.PI)) < Math.PI, 'trailing');
  // A dust lane on each strong arm's inner edge: darker there than on the ridge, and darker than the arm's outer flank.
  const r = 8000, phi = G.BAR_PHI + Math.log(r / G.SPIRAL.armStartPc) / Math.tan(G.SPIRAL.pitchDeg * Math.PI / 180);
  const at = (sPc) => { const a = phi + sPc / (r * Math.sin(G.SPIRAL.pitchDeg * Math.PI / 180)); return G.spiralWeight(r * Math.cos(a), r * Math.sin(a), 0); };
  assert.ok(at(G.SPIRAL.dustOffsetPc) < 0.5 * at(0) && at(G.SPIRAL.dustOffsetPc) < 0.5 * at(-G.SPIRAL.dustOffsetPc));
  // The bar: brighter along its axis than across it; the pattern fades above the plane.
  const along = G.spiralWeight(2000 * Math.cos(G.BAR_PHI), 2000 * Math.sin(G.BAR_PHI), 0);
  const across = G.spiralWeight(-2000 * Math.sin(G.BAR_PHI), 2000 * Math.cos(G.BAR_PHI), 0);
  assert.ok(along > 5 * across, `bar ${along} vs ${across}`);
  assert.ok(Math.abs(G.spiralWeight(...s.gap[0].slice(0, 2), 20000) / G.SPIRAL_NORM - 1) < 0.01);
  // The shader shares SIMULATED stars' light only; a measured star returns its own light before the pattern.
  // (v158: and dimmed where the glow is faint as it pulls back, galaxymodel.js measuredFollow.)
  assert.match(MILKY_WAY_APPEARANCE.glsl, new RegExp(`!= ${SOURCE_SIMULATED}\\)\\s*return light \\* uMeasuredDim \\* measuredFollow\\(`));
  assert.equal((MILKY_WAY_APPEARANCE.glsl.match(/vec3 pointLight\(/g) || []).length, 1);
  // Flagged: the legend and the Milky Way's card call the pattern illustrative.
  assert.match(G.GALAXY_LEGEND[G.MILKYWAY_SIM], /simulated .*spiral arms, bar and dust lanes are illustrative, not measured\. Not real stars\./);
  const card = objectCard({ id: 'galaxy:milky-way', name: 'Milky Way', kind: 'galaxy', origin: 'SSB', posM: [0, 0, 0] }, null, { posM: [2.5e20, 0, 0] });
  assert.match(card.statusLine, /spiral arms, bar and dust lanes of its simulated stars, and the glow of its disc, are illustrative, not measured/);
});

// Saturn's globe, third pass: soft bands, a few eddies and storm spots (shaders/bodies.js saturnStandIn), still flagged, the hexagon still real.
await test('Saturn\'s globe, third pass: a few eddies and storm spots flagged illustrative; the hexagon still at 78 N, six-sided; the shader\'s loops bounded', async () => {
  const B = await import('../js/universe/bodies.js');
  const L = await import('../js/universe/layers/bodies.js');
  const { BODY_FRAGMENT } = await import('../js/universe/shaders/bodies.js');
  const note = L.saturnCardNote({ mapped: false, realOnly: false });
  assert.match(note, /a few small eddies and white storm spots/);
  assert.match(note, /illustrative stand-in/);
  assert.match(note, /simulated, not measured, none of them a real storm/);
  assert.ok(!/eddies|storm/.test(L.saturnCardNote({ mapped: false, realOnly: true })), 'Real data only names no storms');
  assert.ok(!/vortices|festoons|swirls/.test(note), 'the card names nothing no longer drawn');
  // The hexagon the shader draws is insideHexagon's: the same "radius" (colatitude times the cosine of the angle
  // from a side's middle) against the same apothem, so a side lies at 78 N and a corner beyond it.
  assert.ok(BODY_FRAGMENT.includes(`float qh = colat * cos(mod(lon - ${B.SATURN_HEXAGON.rotationRad}, sector) - sector * 0.5);`));
  assert.ok(BODY_FRAGMENT.includes(`float apothem = 90.0 - ${B.SATURN_HEXAGON.latDeg}.0;`) && BODY_FRAGMENT.includes('2.0 * PI / 6.0'));
  const sector = 2 * Math.PI / 6, rot = B.SATURN_HEXAGON.rotationRad;
  for (let lon = 0; lon < 360; lon += 7) for (let lat = 70; lat < 90; lat += 0.37) {
    const qh = (90 - lat) * Math.cos((((lon * Math.PI / 180 - rot) % sector) + sector) % sector - sector / 2);
    assert.equal(qh < 90 - B.SATURN_HEXAGON.latDeg, B.insideHexagon(lat, lon), `${lat} N ${lon} E`);
  }
  // The source builds: every template value filled in, braces balanced, every loop bounded by a constant.
  assert.ok(!BODY_FRAGMENT.includes('${') && !/undefined|NaN/.test(BODY_FRAGMENT));
  assert.equal((BODY_FRAGMENT.match(/\{/g) || []).length, (BODY_FRAGMENT.match(/\}/g) || []).length);
  const loops = BODY_FRAGMENT.match(/for \([^)]*\)/g) || [];
  assert.ok(loops.length >= 1 && loops.every((l) => /for \(int i = 0; i < \d+; i\+\+\)/.test(l)), loops.join('; '));
  for (const k of ['eddyCellDeg', 'eddyShare', 'bandShear', 'polarTwist', 'stretch', 'edgeWarpDeg', 'stirMid']) assert.ok(Number.isFinite(B.GIANT_LOOK[k]), k);
});

await test('universe/galaxymodel: the Milky Way\'s illustrative glow: arms on the simulated stars\' arms, dust on their inner edges, a bar, a disc with no edge, given over to the measured stars near the Sun, flagged, gone with real data only', async () => {
  const G = await import('../js/universe/galaxymodel.js');
  const { GLOW_VERTEX, GLOW_FRAGMENT } = await import('../js/universe/shaders/galaxymodel.js');
  const { createGalaxyGlowLayer } = await import('../js/universe/layers/galaxyglow.js');
  // The arms lie where the simulated stars' light does (spiralSamples' ridges), with little light between them.
  const radii = [5000, 6500, 8000, 9500, 11000, 12500];
  const s = G.spiralSamples(radii);
  s.arm.forEach((a, i) => {
    assert.ok(G.glowArms(a[0], a[1]).arms > 0.6, `arm at ${a}: ${G.glowArms(a[0], a[1]).arms}`);
    assert.ok(G.glowDisc(a[0], a[1]) > (radii[i >> 1] > 6000 ? 3 : 1.5) * G.glowDisc(s.gap[i][0], s.gap[i][1]), `arm ${a} vs gap ${s.gap[i]}`);
  });
  // Continuous along an arm: no point of a strong arm's centre line from 4.5 to 14 kpc is dark against its neighbours.
  const pitch = G.SPIRAL.pitchDeg * Math.PI / 180;
  const ridge = (r) => { const a = G.BAR_PHI + Math.log(r / G.SPIRAL.armStartPc) / Math.tan(pitch); return [r * Math.cos(a), r * Math.sin(a)]; };
  for (let r = 4500; r < 14000; r += 100) {
    const here = G.glowDisc(...ridge(r)), next = G.glowDisc(...ridge(r + 100));
    assert.ok(next > 0.9 * here * Math.exp(-100 / G.GLOW.discScalePc) - 1e-12 && G.glowArms(...ridge(r)).arms > 0.9, `the arm is whole at ${r} pc`);
  }
  // Dust on the inner edge: darker just inside the ridge than on it and than its outer flank.
  const across = (r, sPc) => { const a = G.BAR_PHI + Math.log(r / G.SPIRAL.armStartPc) / Math.tan(pitch) + sPc / (r * Math.sin(pitch)); return G.glowDisc(r * Math.cos(a), r * Math.sin(a)); };
  for (const r of [6000, 9000]) {
    assert.ok(across(r, G.GLOW.dustOffsetPc) < 0.6 * across(r, 0) && across(r, G.GLOW.dustOffsetPc) < across(r, -G.GLOW.dustOffsetPc), `dust at ${r}`);
  }
  // The bar lies along BAR_PHI.
  assert.ok(G.glowBar(2500 * Math.cos(G.BAR_PHI), 2500 * Math.sin(G.BAR_PHI)) > 10 * G.glowBar(-2500 * Math.sin(G.BAR_PHI), 2500 * Math.cos(G.BAR_PHI)));
  // No edge: the disc fades to nothing well inside the layer's square, the halo too (the shader's own taper).
  assert.equal(G.glowDisc(G.GLOW.discEdgePc[1] + 1, 0), 0);
  assert.ok(G.GLOW.discEdgePc[1] < G.GLOW.halfSizePc && G.GLOW.haloEdgePc[1] < G.GLOW.halfSizePc);
  // The glow follows the camera's exposure as the stars do, within bounds.
  assert.ok(G.glowExposure(20.15) < G.glowExposure(20.9) && G.glowExposure(30) === G.glowExposure(22) && G.glowExposure(0) > 0);
  assert.ok(G.glowExposure(20.9, 400) > 2 * G.glowExposure(20.9, 800) && G.glowExposure(20.9, 1e9) > 0 && G.glowExposure(20.9) === 1);
  // The measured stars' grid (v158: counts by absolute magnitude, which the glow subtracts the stars' light from): highest
  // about the Sun, nothing at the grid's border or beyond the stars.
  const n = G.COVER.cells, sum = G.newCover(), sun = G.icrsToGalactocentric([0, 0, 0]);
  const pts = [], bins = [];
  for (let i = 0; i < 20000; i++) {
    const rr = 600 * Math.sqrt(-2 * Math.log(1 - (i + 0.5) / 20000)), a = i * 2.399963;
    const icrs = G.galactocentricToIcrs([sun[0] + rr * Math.cos(a), sun[1] + rr * Math.sin(a), 0]);
    pts.push(...icrs.map((v) => Math.round(v)), 0);
    bins.push(i % 32);
  }
  G.addToCover(sum, pts, { centre: [0, 0, 0], step: 1 }, bins, { min: -10, max: 15, max_bin: 255 });
  const total = (t, i) => t.counts.reduce((a, c) => a + c[4 * i] + c[4 * i + 1] + c[4 * i + 2] + c[4 * i + 3], 0);
  const cover = G.coverTextures(sum), mid = (n / 2) * n + n / 2;
  assert.ok(total(cover, mid) > 10 * total(cover, mid + Math.round(2500 / (2 * G.COVER.halfSizePc / n))), 'little 2.5 kpc out');
  assert.ok(total(cover, 0) === 0 && total(cover, (n / 2) * n + n - 1) === 0, 'border zero');
  // A sparse catalogue (a twentieth of the stars) adds a twentieth of the light the glow gives way to.
  const sparse = G.newCover();
  G.addToCover(sparse, pts.filter((_, j) => (j >> 2) % 20 === 0), { centre: [0, 0, 0], step: 1 }, bins.filter((_, j) => j % 20 === 0), { min: -10, max: 15, max_bin: 255 });
  const ratio = total(G.coverTextures(sparse), mid) / total(cover, mid);
  assert.ok(ratio > 0.02 && ratio < 0.09, `a sparse catalogue counts less: ${ratio}`);
  // Honest: drawn only with the simulated stars loaded and real data only off; the legend names the glow as illustrative.
  const fs = { eye: [0, 0, 1e21], d: 1e21, origins: { SSB: [0, 0, 0] } };
  assert.ok(G.glowWeight(/** @type {any} */ (fs), { realOnly: false, simLoaded: true }) > 0);
  assert.equal(G.glowWeight(/** @type {any} */ (fs), { realOnly: true, simLoaded: true }), 0);
  assert.equal(G.glowWeight(/** @type {any} */ (fs), { realOnly: false, simLoaded: false }), 0);
  assert.match(G.GALAXY_LEGEND[G.MILKYWAY_SIM], /glow of its disc is painted from the same model; .*illustrative, not measured\. Not real stars\./);
  const shown = G.galaxyLegendLines(/** @type {any} */ (fs), new Set([G.MILKYWAY_STARS, G.MILKYWAY_SIM]), true);
  assert.ok(shown.length && !shown.some((l) => /glow|simulated/.test(l)), 'real data only: no simulated or glow line');
  // The layer: a real-only switch that draws nothing, and a shader whose loops are bounded and that reads no float world position.
  const layer = createGalaxyGlowLayer();
  assert.equal(typeof layer.setRealOnly, 'function');
  assert.ok(GLOW_VERTEX.includes('localToEye(') && !/uniform vec3 uEye[^G]/.test(GLOW_VERTEX));
  // (v158: the noise's octaves and the edge-on march.)
  assert.deepEqual([...GLOW_FRAGMENT.matchAll(/for \(int i = 0; i < (\d+); i\+\+\)/g)].map((m) => m[1]), ['4', String(G.GLOW.marchMax)]);
});

await test('universe/galaxymodel: the measured stars are dimmed at galaxy scale only while the glow is drawn, smoothly, and the legend and card say so', async () => {
  const G = await import('../js/universe/galaxymodel.js');
  const { objectCard } = await import('../js/universe/scale.js');
  const { MEASURED_DIM: D, measuredStarDim: dim } = G;
  // Full light near (the Sun's neighbourhood, 10^20.15 m) and nearer; small from the Milky Way rung (10^20.9 m) out.
  for (const logD of [7, 12.85, 17.3, 19.5, D.nearLog]) assert.equal(dim(logD, true), 1, `full light at 10^${logD} m`);
  assert.equal(D.nearLog, 20.15);
  assert.equal(D.farLog, 20.9);
  assert.ok(D.light > 0 && D.light <= 0.15, `small at the rung: ${D.light}`);
  for (const logD of [D.farLog, 22.75, 27]) assert.ok(Math.abs(dim(logD, true) - D.light) < 1e-12, `${D.light} at 10^${logD} m`);
  // Monotonic and without a step: never brighter as the view pulls back, no jump between neighbouring scales.
  let last = 1;
  for (let logD = 19; logD <= 22; logD += 0.005) {
    const v = dim(logD, true);
    assert.ok(v <= last + 1e-12 && last - v < 0.01, `smooth and monotonic at 10^${logD.toFixed(3)} m: ${last} then ${v}`);
    last = v;
  }
  const half = dim((D.nearLog + D.farLog) / 2, true);
  assert.ok(Math.abs(half - (1 + D.light) / 2) < 1e-9, `halfway through the fade: ${half}`);
  // Without the glow ("Real data only", or the simulated stars not loaded) the measured stars keep their light at every scale.
  for (let logD = 7; logD <= 27; logD += 0.25) assert.equal(dim(logD, false), 1);
  // The legend says so while it applies (and only then); the Milky Way's card says so too.
  const fsAt = (logD) => /** @type {any} */ ({ d: 10 ** logD, logD, eye: [0, 0, 0], origins: { SSB: [0, 0, 0], heliocentre: [0, 0, 0], geocentre: [0, 0, 0] } });
  const mw = new Set([G.MILKYWAY_STARS, G.MILKYWAY_SIM]);
  assert.match(G.MEASURED_DIM_LEGEND, /At this scale the measured stars are dimmed to sit within the illustrative glow/);
  assert.ok(G.galaxyLegendLines(fsAt(20.9), mw, false).includes(G.MEASURED_DIM_LEGEND));
  assert.ok(!G.galaxyLegendLines(fsAt(20.9), mw, true).includes(G.MEASURED_DIM_LEGEND), 'not with real data only');
  assert.ok(!G.galaxyLegendLines(fsAt(20.9), new Set([G.MILKYWAY_STARS]), false).includes(G.MEASURED_DIM_LEGEND), 'not without the glow');
  assert.ok(!G.galaxyLegendLines(fsAt(20.1), mw, false).includes(G.MEASURED_DIM_LEGEND), 'not near the Sun');
  const card = objectCard({ id: 'milkyway', name: 'Milky Way', kind: 'galaxy', origin: 'SSB', posM: [0, 0, 0] }, null, { posM: [2.5e20, 0, 0] });
  assert.match(card.statusLine, /measured stars are dimmed to sit within the illustrative glow; "Real data only" shows them at full brightness/);
});

// ------------------------------------------------- relief (aux channel) ---

await test('universe/relief: decodes the writer\'s aux texels and turns them into the body frame as the writer does', async () => {
  const R = await import('../js/universe/relief.js');
  const { faceToDir, faceAxes } = await import('../js/universe/bodytiles.js');
  const fx = JSON.parse(readFileSync(new URL('./fixtures/relief/aux_samples.json', import.meta.url), 'utf8'));
  assert.equal(fx.normal_zero, R.AUX_NORMAL_ZERO);
  assert.equal(fx.normal_unit, R.AUX_NORMAL_UNIT);
  const h = R.auxHeight({ channels: { aux: { height: { offset_m: fx.offset_m, scale_m: fx.scale_m, reference_radius_m: 1737400 }, vertical_exaggeration: 1 } } });
  assert.ok(fx.samples.length === 24);
  for (const s of fx.samples) {
    const d = faceToDir(s.face, s.a, s.b);
    const body = R.tangentToBody(s.face, d, R.decodeAuxNormal(s.rgb[0], s.rgb[1]));
    assert.ok(Math.hypot(body[0] - s.body[0], body[1] - s.body[1], body[2] - s.body[2]) < 1e-7, `face ${s.face}: ${body} vs ${s.body}`);
    near(R.decodeAuxHeight(s.rgb[2], h), s.height_m, 1e-6, 'height');
  }
  for (const s of fx.lommel_seeliger) near(R.lommelSeeliger(s.mu0, s.mu), s.ls, 1e-12, `LS(${s.mu0}, ${s.mu})`);
  // Straight up is exact; the frame at a face centre is (right, up, out); a frame is orthonormal everywhere.
  assert.deepEqual(R.decodeAuxNormal(128, 128), [0, 0, 1]);
  for (let f = 0; f < 6; f++) {
    const { c, r, u } = faceAxes(f), { t, b } = R.tangentFrame(f, c);
    assert.ok(t.every((v, i) => Math.abs(v - r[i]) < 1e-15) && b.every((v, i) => Math.abs(v - u[i]) < 1e-15), `face ${f}`);
    const d = faceToDir(f, 0.93, -0.71), fr = R.tangentFrame(f, d);
    const dot = (/** @type {ArrayLike<number>} */ p, /** @type {ArrayLike<number>} */ q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    assert.ok(Math.abs(dot(fr.t, d)) < 1e-15 && Math.abs(dot(fr.b, d)) < 1e-15 && Math.abs(dot(fr.t, fr.b)) < 1e-15);
  }
  // True scale only: an index claiming an exaggeration, or missing its height, is refused.
  assert.throws(() => R.auxHeight({ channels: { aux: { height: { offset_m: 0, scale_m: 1, reference_radius_m: 1 }, vertical_exaggeration: 2 } } }), /true scale/);
  assert.throws(() => R.auxHeight({ channels: { color: {} } }), /no valid height/);
  assert.equal(R.DISPLAY_EXAGGERATION, 1);
  assert.deepEqual(R.exaggerate([0.6, 0, 0.8], 1), [0.6, 0, 0.8]);
});

await test('universe/relief: lunar light (illustrative Lommel-Seeliger) gives a crater a lit and a dark wall at the terminator, a flat full Moon', async () => {
  const R = await import('../js/universe/relief.js');
  const { RELIEF_CHUNK } = await import('../js/universe/shaders/relief.js');
  assert.equal(R.LUNAR_PHOTOMETRY.illustrative, true);
  assert.equal(R.LUNAR_PHOTOMETRY.model, 'Lommel-Seeliger');
  const deg = Math.PI / 180;
  // Longitude 0 on face 0; the Sun 5 degrees above the local horizon in the east (+Y), the eye overhead.
  const d = [1, 0, 0], sun = [Math.sin(5 * deg), Math.cos(5 * deg), 0];
  const wall = (/** @type {number} */ tiltDeg) => {       // a crater wall tilted toward the east by tiltDeg, written as the builder writes it
    const rgb = [128 + Math.round(127 * Math.sin(tiltDeg * deg)), 128];
    return R.tangentToBody(0, d, R.decodeAuxNormal(rgb[0], rgb[1]));
  };
  const flat = R.lunarLight(d, d, sun, d), facing = R.lunarLight(wall(10), d, sun, d), away = R.lunarLight(wall(-10), d, sun, d);
  assert.ok(facing > 2.5 * flat && flat > 0, `the wall facing the Sun is lit: ${facing} vs flat ${flat}`);
  assert.equal(away, 0, 'the wall turned away by more than the Sun\'s height is dark');
  assert.ok(R.lunarLight(wall(-3), d, sun, d) < flat, 'a gentler far slope is dimmer than the flat');
  // Past the body's terminator the relief light fades out (no light deep in the night side).
  const night = [-Math.sin(5 * deg), Math.cos(5 * deg), 0];
  assert.equal(R.lunarLight(wall(30), d, night, d), 0);
  // Full Moon (Sun behind the eye): Lommel-Seeliger is 1 across the disc, where Lambert would darken to the limb.
  for (const ang of [0, 20, 45, 70, 85]) {
    const p = [Math.cos(ang * deg), Math.sin(ang * deg), 0];
    near(R.lunarLight(p, p, [1, 0, 0], [1, 0, 0]), 1, 1e-12, `flat at ${ang} degrees from the centre`);
  }
  // The GLSL twin: the same functions and the same named constants.
  for (const name of ['vec3 reliefNormalTS(', 'float reliefHeightM(', 'vec3 reliefToBody(', 'float reliefLommelSeeliger(', 'float reliefLunarLight(']) {
    assert.ok(RELIEF_CHUNK.includes(name), name);
  }
  assert.match(RELIEF_CHUNK, /RELIEF_NORMAL_ZERO = 128\.0;[\s\S]*RELIEF_NORMAL_UNIT = 127\.0;[\s\S]*RELIEF_EXAGGERATION = 1\.0;/);
  assert.ok(RELIEF_CHUNK.includes(`RELIEF_TERMINATOR_SOFTNESS = ${R.LUNAR_PHOTOMETRY.terminatorSoftness};`));
  assert.ok(!/uniform|void main/.test(RELIEF_CHUNK), 'a chunk of functions only: the program owns its uniforms');
});

await test('universe/solarsystem: the Moon\'s near side faces Earth; the sub-Earth point stays within the libration range', async () => {
  const SS = await import('../js/universe/solarsystem.js');
  const toBody = (/** @type {number[]} */ m, /** @type {number[]} */ v) => [0, 1, 2].map((i) => m[3 * i] * v[0] + m[3 * i + 1] * v[1] + m[3 * i + 2] * v[2]);   // transpose of column-major
  const lonLat = (/** @type {number[]} */ v) => {
    const n = Math.hypot(...v);
    return [Math.atan2(v[1], v[0]) * 180 / Math.PI, Math.asin(v[2] / n) * 180 / Math.PI];
  };
  // The bound is the repository's own statement (solarsystem.js moonRotation: libration "up to about 8 degrees").
  const LIBRATION_MAX_DEG = 8;
  const at = (/** @type {Date} */ date) => {
    const pos = SS.bodyPositions(date), rot = SS.bodyRotations(date, pos).moon, m = pos.moon;
    return { subEarth: lonLat(toBody(rot, m.map((x) => -x))), subSun: lonLat(toBody(rot, pos.sun.map((x, i) => x - m[i]))), pos };
  };
  for (const iso of ['2000-01-01T12:00:00Z', '2024-03-20T03:06:00Z', '2026-07-01T00:00:00Z', '2026-12-05T18:00:00Z', '2031-09-15T06:30:00Z']) {
    const [lon, lat] = at(new Date(iso)).subEarth;
    assert.ok(Math.abs(lon) <= LIBRATION_MAX_DEG && Math.abs(lat) <= LIBRATION_MAX_DEG, `${iso}: sub-Earth point ${lon}, ${lat}`);
  }
  // Light follows: at the month's least Sun-Moon elongation (new Moon, found here from the code's own
  // ephemeris, hourly) the Sun stands over the far side (longitude 180); at the greatest (full Moon) over the near side.
  const t0 = Date.parse('2026-11-20T00:00:00Z');
  let best = { min: Infinity, max: -Infinity, tMin: 0, tMax: 0 };
  for (let h = 0; h < 31 * 24; h++) {
    const { pos } = at(new Date(t0 + h * 3600e3));
    const s = pos.sun, m = pos.moon;
    const e = Math.acos((s[0] * m[0] + s[1] * m[1] + s[2] * m[2]) / Math.hypot(...s) / Math.hypot(...m));
    if (e < best.min) best = { ...best, min: e, tMin: t0 + h * 3600e3 };
    if (e > best.max) best = { ...best, max: e, tMax: t0 + h * 3600e3 };
  }
  const newLon = at(new Date(best.tMin)).subSun[0], fullLon = at(new Date(best.tMax)).subSun[0];
  assert.ok(Math.abs(Math.abs(newLon) - 180) < 10, `new Moon: the Sun over longitude ${newLon}`);
  assert.ok(Math.abs(fullLon) < 10, `full Moon: the Sun over longitude ${fullLon}`);
});

// ------------------------------------------- bodystream: the tile stream ---
// js/universe/bodystream.js: the slot pool (LRU, budget, a lost context), the
// fetch queue (its limit, priorities, no retry), the parent fallback and the
// fade, the selector's level of detail per tier; geometry.js tileGrid; the
// bodies layer asks for nothing until a body is large on screen.
const BS = await import('../js/universe/bodystream.js');
/** A tiles1 index with every tile of levels 0..top present. @param {string} body @param {number} top */
function fullIndex(body, top) {
  const presence = {}, tiles = {};
  for (let l = 0; l <= top; l++) {
    const n = 6 * 4 ** l, bytes = new Uint8Array(Math.ceil(n / 8));
    for (let k = 0; k < n; k++) bytes[k >> 3] |= 1 << (k & 7);
    presence[l] = Buffer.from(bytes).toString('base64');
    tiles[l] = n;
  }
  return { format: 'tiles1', body, projection: 'cube-equal-angle', faces: ['+X', '+Y', '-X', '-Y', '+Z', '-Z'], tile_px: 256, border_px: 1,
    face_px_level0: 254, source_level_max: top, simulated: false, source: { title: 'test', credit: { text: 'A test map (2002).' }, size: '8 x 4' },
    channels: { color: { extension: 'jpg', levels: [...Array(top + 1).keys()], presence, tiles, simulated_fraction: null } } };
}
/** A GPU stand-in: records uploads; `lost` can be switched. */
function fakeGpu() {
  const g = { made: 0, uploads: /** @type {number[]} */ ([]), isLost: false, resets: 0 };
  return Object.assign(g, {
    ensure: (/** @type {number} */ n) => { g.made = Math.max(g.made, Math.ceil(n / BS.SLOTS_PER_ARRAY)); },
    upload: (/** @type {number} */ slot) => { g.uploads.push(slot); },
    texture: () => null, bytes: () => g.made * BS.SLOTS_PER_ARRAY * BS.SLOT_BYTES,
    lost: () => g.isLost, reset: () => { g.made = 0; g.resets++; }, dispose: () => {}
  });
}
const settle = () => new Promise((r) => setTimeout(r, 0));

await test('bodystream: the slot pool keeps the tier\'s budget (estimates), recycles the least recently used, never a slot drawn this frame, and empties on a lost context', () => {
  for (const tier of ['phone', 'tablet', 'desktop']) {
    const slots = BS.tileSlots(tier);
    assert.ok(slots * BS.SLOT_BYTES <= BS.TILE_BUDGETS[tier].gpuBytesEstimate && slots % BS.SLOTS_PER_ARRAY === 0, tier);
  }
  assert.deepEqual([36, 80, 160].map((mb, i) => BS.TILE_BUDGETS[['phone', 'tablet', 'desktop'][i]].gpuBytesEstimate / 2 ** 20), [36, 80, 160]);
  assert.deepEqual([BS.TILE_BUDGETS.phone.fetches, BS.TILE_BUDGETS.desktop.fetches], [4, 8]);
  assert.deepEqual([BS.TILE_BUDGETS.phone.pixelTarget, BS.TILE_BUDGETS.desktop.pixelTarget], [2, 1]);
  const pool = BS.createSlotPool(3);
  assert.deepEqual(['a', 'b', 'c'].map((k, i) => pool.acquire(k, i + 1)), [0, 1, 2].map((slot) => ({ slot, evicted: null })));
  assert.equal(pool.highWater(), 3);
  pool.touch('a', 4);                                   // a used again: b is now the least recently used
  assert.deepEqual(pool.acquire('d', 5), { slot: 1, evicted: 'b' });
  assert.equal(pool.slot('b'), -1);
  assert.equal(pool.slot('d'), 1);
  // Every slot drawn in frame 6: nothing can be taken in that frame.
  for (const k of ['a', 'c', 'd']) pool.touch(k, 6);
  assert.equal(pool.acquire('e', 6), null);
  assert.deepEqual(pool.acquire('e', 7), { slot: 0, evicted: 'a' });
  pool.release('c');
  assert.deepEqual(pool.acquire('f', 8), { slot: 2, evicted: null }, 'a released slot is reused first');
  // A lost context: every slot empty, the arrays to be made again from slot 0; the pool works as before.
  pool.drop();
  assert.equal(pool.size(), 0);
  assert.equal(pool.highWater(), 0);
  assert.equal(pool.slot('e'), -1);
  assert.deepEqual(pool.acquire('e', 9), { slot: 0, evicted: null });
});

await test('bodystream: the fetch queue runs at most its limit at once, best priority first, forgets what is no longer wanted, and never retries a failure', async () => {
  /** @type {Map<string, {resolve: (v: string) => void, reject: (e: Error) => void}>} */
  const pending = new Map();
  const started = [];
  const q = BS.createFetchQueue({ limit: 2, load: (key) => new Promise((resolve, reject) => { started.push(key); pending.set(key, { resolve, reject }); }) });
  q.request([{ key: 'c', priority: 3 }, { key: 'a', priority: 1 }, { key: 'b', priority: 2 }, { key: 'a', priority: 9 }]);
  await settle();
  assert.deepEqual(started, ['a', 'b']);
  assert.equal(q.inFlight(), 2);
  assert.equal(q.waiting(), 1);
  q.request([{ key: 'd', priority: 0 }, { key: 'a', priority: 1 }]);   // c no longer wanted; a is in flight already
  assert.equal(q.waiting(), 1);
  pending.get('a')?.resolve('A');
  await settle(); await settle();
  assert.deepEqual(started, ['a', 'b', 'd']);
  assert.ok(q.has('a'));
  assert.equal(q.take('a'), 'A');
  pending.get('b')?.reject(new Error('404'));
  await settle(); await settle();
  assert.ok(q.failed('b'));
  q.request([{ key: 'b', priority: 0 }]);
  assert.equal(q.waiting(), 0, 'a failed tile is not asked for again');
  assert.ok(q.stats().peak <= 2);
});

await test('bodystream: a loading tile shows its nearest loaded ancestor (or the picture), fades in over it, and loads coarse first; a lost context drops the slots and the stream recovers', async () => {
  let t = 0, fetched = [], indexAsked = 0;
  /** @type {Map<string, () => void>} */ const release = new Map();
  const gpu = fakeGpu();
  const s = BS.createTileStream({ tier: 'desktop', gpu, now: () => t,
    fetchJson: async (url) => { indexAsked++; assert.equal(url, 'T/earth/index.json'); return fullIndex('earth', 2); },
    fetchImage: (url) => { fetched.push(url); return new Promise((resolve) => release.set(url, () => resolve({ url }))); }, closeImage: () => {} });
  s.setSources([{ body: 'earth', url: 'T/earth/index.json', sha256: '0'.repeat(64) }]);
  assert.equal(indexAsked, 0, 'nothing is asked for before activate');
  assert.equal(s.activate('earth'), 'index');
  await settle();
  assert.equal(s.state('earth'), 'ready');
  assert.equal(indexAsked, 1);
  const frame = () => { s.beginFrame(); const d = s.resolve('earth', 2, 0, 3, 1, 0); s.endFrame(); return { ...d }; };
  let d = frame();
  await settle();
  assert.deepEqual([d.src, d.under], [-1, -1], 'nothing loaded: the picture');
  assert.deepEqual(fetched, ['T/earth/color/0/0/0_0.jpg', 'T/earth/color/1/0/0_1.jpg', 'T/earth/color/2/0/1_3.jpg'], 'coarse first');
  release.get('T/earth/color/0/0/0_0.jpg')?.();
  await settle(); await settle();
  t = 10;
  frame();                                              // uploaded at the end of this frame
  d = frame();
  assert.equal(d.srcLevel, 0);
  assert.ok(d.src >= 0 && d.under === -1 && d.fade === 0, 'the root is uploaded and starts fading in over the picture');
  t = 10 + BS.TILE_FADE_MS / 2;
  d = frame();
  assert.ok(Math.abs(d.fade - 0.5) < 1e-9, `half faded: ${d.fade}`);
  assert.ok(s.busy());
  release.get('T/earth/color/2/0/1_3.jpg')?.();
  await settle(); await settle();
  t = 1000;
  frame();
  d = frame();
  assert.equal(d.srcLevel, 2);
  assert.equal(d.underLevel, 0, 'the level-1 parent is not there yet: the root stands under the new tile');
  assert.equal(d.fade, 0);
  t = 2000;
  d = frame();
  assert.equal(d.fade, 1);
  assert.equal(d.under, -1, 'fully faded in: nothing under it');
  // The window into an ancestor skips the 1 px border (bodytiles.js tileUvWindow), as the shader reads it.
  const w = BT.tileUvWindow(2, 3, 1, 0);
  assert.ok(Math.abs(w.scale - 254 / 4 / 256) < 1e-12 && Math.abs(w.offsetS - (1 + 3 * 254 / 4) / 256) < 1e-12);
  // Lost context: the slots go, the arrays are forgotten; the next frames ask for the tiles again.
  gpu.isLost = true;
  assert.equal(s.beginFrame(), false);
  s.endFrame();
  assert.equal(s.stats().resident, 0);
  assert.equal(s.stats().lost, 1);
  assert.equal(gpu.resets, 1);
  gpu.isLost = false;
  fetched = [];
  d = frame();
  await settle();
  assert.equal(d.src, -1, 'after the loss the picture stands in again');
  assert.equal(fetched[0], 'T/earth/color/0/0/0_0.jpg', 'and the tiles are asked for again, coarse first');
  s.dispose();
});

await test('bodystream: uploads are capped per frame, and only the tiles still wanted are uploaded', async () => {
  const gpu = fakeGpu();
  const closed = [];
  const s = BS.createTileStream({ tier: 'phone', gpu, now: () => 0, fetchJson: async () => fullIndex('moon', 1),
    fetchImage: async (url) => ({ url }), closeImage: (im) => closed.push(im) });
  s.setSources([{ body: 'moon', url: 'T/moon/index.json', sha256: '0'.repeat(64) }]);
  s.activate('moon');
  await settle();
  s.beginFrame();
  for (let f = 0; f < 6; f++) s.resolve('moon', 0, f, 0, 0, f);
  s.endFrame();
  await settle(); await settle(); await settle();
  s.beginFrame();
  for (let f = 0; f < 6; f++) s.resolve('moon', 0, f, 0, 0, f);
  s.endFrame();
  assert.equal(gpu.uploads.length, BS.TILE_BUDGETS.phone.uploadsPerFrame, 'a phone uploads two tiles a frame');
  assert.ok(s.stats().peak <= BS.TILE_BUDGETS.phone.fetches);
  // The view moved on: faces 4 and 5 are no longer wanted; what arrived for them is handed back, not uploaded.
  s.beginFrame();
  for (let f = 0; f < 4; f++) s.resolve('moon', 0, f, 0, 0, f);
  s.endFrame();
  assert.equal(gpu.uploads.length, 4);
  assert.ok(closed.length >= 2 + 4, `decoded tiles not wanted are closed: ${closed.length}`);
  s.dispose();
});

await test('bodystream: the level of detail follows the selector: finer close up, coarse far away, coarser on a phone (2 px) than a desktop (1 px)', async () => {
  const make = async (tier) => {
    const s = BS.createTileStream({ tier, gpu: fakeGpu(), fetchJson: async () => fullIndex('earth', 6), fetchImage: () => new Promise(() => {}) });
    s.setSources([{ body: 'earth', url: 'T/earth/index.json', sha256: '0'.repeat(64) }]);
    s.activate('earth');
    await settle();
    return s;
  };
  const R = 6378137;
  const view = (h) => ({ radius: R, eye: [R + h, 0, 0], forward: [-1, 0, 0], fovY: 0.8, aspect: 1.5, viewportPx: 900 });
  const desk = await make('desktop'), phone = await make('phone');
  const maxOf = (l) => Math.max(...l.level.slice(0, l.count));
  const far = desk.select('earth', view(60 * R));
  assert.equal(maxOf(far), 0, 'far away: the roots alone');
  const close = desk.select('earth', view(0.05 * R));
  assert.ok(maxOf(close) >= 4, `close up: level ${maxOf(close)}`);
  assert.equal(close.level[0], maxOf(close), 'the finest tile is the nearest');
  // (A selector's list is reused by its next select: read each before the next.)
  const p = maxOf(phone.select('earth', view(0.5 * R))), dk = maxOf(desk.select('earth', view(0.5 * R)));
  assert.ok(p < dk, `a phone takes coarser tiles: ${p} against ${dk}`);
  const governed = maxOf(desk.select('earth', { ...view(0.5 * R), governorScale: 4 }));
  assert.ok(governed <= dk - 1, `the governor coarsens the tiles: ${governed} against ${dk}`);
  desk.dispose(); phone.dispose();
});

await test('bodystream: the patch grid is 33 x 33 with a skirt round it; the tiled globe asks for nothing until a body is 400 px across in radius; its card reads the index', async () => {
  const { tileGrid, TILE_GRID } = await import('../js/universe/geometry.js');
  const g = tileGrid();
  const n = TILE_GRID, edge = 4 * (n - 1);
  assert.equal(n, 33);
  assert.equal(g.grid.length, (n * n + edge) * 3);
  assert.ok(g.indices.every((i) => i < n * n + edge));
  let skirt = 0;
  for (let i = 0; i < g.grid.length; i += 3) {
    if (g.grid[i + 2] === 1) { skirt++; assert.ok(g.grid[i] === 0 || g.grid[i] === 1 || g.grid[i + 1] === 0 || g.grid[i + 1] === 1, 'skirt vertices are on the rim'); }
  }
  assert.equal(skirt, edge);
  // The layer, on a fake GL: far from Earth nothing is fetched; close up its index is asked for, once.
  const { createBodiesLayer, tileCardNote } = await import('../js/universe/layers/bodies.js');
  const noop = () => {};
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? 0 : k === 'isContextLost' ? () => false : noop) });
  const renderer = /** @type {any} */ ({ gl, program: () => ({ handle: {}, attributes: {}, uniforms: {} }), vertexArray: () => ({}), buffer: () => ({}),
    free: noop, texture: () => ({}), bindFrame: noop, bindLocal: noop });
  const asked = [];
  const layer = /** @type {any} */ (createBodiesLayer({ tiles: { tier: 'desktop', gpu: fakeGpu(),
    fetchJson: async (url) => { asked.push(url); return fullIndex('earth', 2); }, fetchImage: async (url) => { asked.push(url); return {}; } } }));
  layer.init(renderer);
  layer.setTileSources([{ body: 'earth', url: 'T/earth/index.json', sha256: '0'.repeat(64), simulated: false, license: null, credits: [] }]);
  layer.setState({ positionsM: { sun: [1.5e11, 0, 0], earth: [0, 0, 0], moon: [3.8e8, 0, 0] }, orbitsAu: {} });
  const R = 6378137;
  const fsAt = (dist) => ({ eye: [dist, 0, 0], d: dist, forward: [-1, 0, 0], fy: 1 / Math.tan(0.4), cssW: 1200, cssH: 900, dpr: 1 });
  // Far (Earth under COARSE_STOP_PX in radius, as in the overview and at first open): nothing. (Until v168 the Earth
  // rung, 3e7 m, about 200 px in radius, asked for nothing either; it now asks for the coarse levels: the test at the end.)
  const px = (dist) => R / dist * (1 / Math.tan(0.4)) * 900 / 2;
  assert.ok(px(4e8) < BS.COARSE_STOP_PX);
  layer.prepare(fsAt(4e8));
  await settle();
  assert.deepEqual(asked, [], 'first open: no request');
  assert.equal(withoutAir(layer.cardNote('earth')), null);
  layer.prepare(fsAt(2 * R));
  await settle();
  assert.ok(px(2 * R) > BS.TILE_START_PX);
  assert.deepEqual(asked, ['T/earth/index.json']);
  layer.prepare(fsAt(2 * R));
  await settle();
  assert.ok(asked.some((u) => /^T\/earth\/color\/0\//.test(u)), 'then its tiles, coarse first');
  assert.match(withoutAir(layer.cardNote('earth')), /^Surface: A test map \(2002\)\. Source picture 8 x 4 px\. Shown in tiles as you come closer, down to about 9\.9 km a texel\.$/);
  layer.opaque(fsAt(2 * R), { kind: 'opaque', depthOnly: true });
  assert.equal(layer.stats().drawn, 0);
  layer.dispose();
  // The card never calls a map measured or real by itself: its words come from the index.
  assert.match(tileCardNote({ source: { title: 'x.jpg', license: 'test picture' }, simulated: true, maxLevel: 1 }, 6378.137),
    /^Surface: x\.jpg \(test picture\)\. .* Parts of this map are simulated, not measured\.$/);
  // The fixture the browser scenario serves is a valid index (made by bodytiles.py from the 2048 px Earth picture).
  const fx = JSON.parse(readFileSync(new URL('./fixtures/universe-tiles/earth/index.json', import.meta.url), 'utf8'));
  assert.equal(BT.parseIndex(fx).maxLevel('color'), 1);
});

await test('meta.json tiles: only the bodies meta.json names are streamed, from the index it names, checked against its sha256; the card credits the entry; simulated is honoured', async () => {
  const { createHash } = await import('node:crypto');
  const { readMeta, tileSources } = await import('../js/universe/data.js');
  const { createBodiesLayer, tileCardNote } = await import('../js/universe/layers/bodies.js');
  // The fixture the browser scenario serves: the main fixture's meta.json plus the entry tiles1.py describe() wrote.
  const main = JSON.parse(readFileSync(new URL('./fixtures/universe/meta.json', import.meta.url), 'utf8'));
  const entry = JSON.parse(readFileSync(new URL('./fixtures/universe-tiles/meta-tiles.json', import.meta.url), 'utf8')).tiles[0];
  const indexBytes = readFileSync(new URL('./fixtures/universe-tiles/earth/index.json', import.meta.url));
  assert.equal(entry.sha256, createHash('sha256').update(indexBytes).digest('hex'), 'the entry names the index by its sha256');
  assert.equal(entry.bytes, indexBytes.length);
  // Every tile of the body folder, of every channel (color and, since make_earth.py, earthx).
  const tileFiles = readdirSync(new URL('./fixtures/universe-tiles/earth', import.meta.url), { recursive: true }).filter((f) => /\.(jpg|png)$/.test(String(f)));
  assert.equal(entry.count, tileFiles.length);
  const metaUrl = 'https://example.org/app/universe/meta.json';
  assert.deepEqual(tileSources(readMeta(structuredClone(main)), metaUrl), [], 'a build without a tiles list names no body');
  const meta = readMeta({ ...structuredClone(main), tiles: [entry] });
  const [src, ...more] = tileSources(meta, metaUrl);
  assert.equal(more.length, 0);
  // Relative to meta.json itself, not to `base` (the body folders live at a fixed place).
  assert.equal(src.url, 'https://example.org/app/universe/tiles/earth/index.json');
  assert.deepEqual([src.body, src.sha256, src.simulated, src.license, [...src.credits]], ['earth', entry.sha256, false, 'test picture', ['Natural Earth']]);
  // A tiles entry the engine cannot rely on fails meta.json, as a bad files entry does.
  const bad = (change, why) => assert.throws(() => readMeta({ ...structuredClone(main), tiles: [change({ ...entry })] }), why);
  bad((e) => ({ ...e, path: 'tiles/earth/../../x' }), /bad path/);
  bad((e) => ({ ...e, path: 'tiles/moon/index.json' }), /bad path/);
  bad((e) => ({ ...e, layer: 'moon_tiles', id: 'moon_tiles' }), /earth_tiles/);
  bad((e) => ({ ...e, format: 'tiles2' }), /format/);
  bad((e) => ({ ...e, sha256: 'x' }), /sha256/);
  bad((e) => ({ ...e, simulated: 'no' }), /simulated/);
  bad((e) => ({ ...e, credit_ids: 'natural_earth' }), /credit_ids/);
  assert.throws(() => readMeta({ ...structuredClone(main), tiles: [entry, entry] }), /second tiles entry/);
  assert.throws(() => readMeta({ ...structuredClone(main), tiles: {} }), /tiles must be a list/);
  // The stream: a body meta.json does not name is never asked for; the default fetch checks the index's sha256.
  const realFetch = globalThis.fetch;
  /** @type {string[]} */ const asked = [];
  globalThis.fetch = async (url) => { asked.push(String(url)); return new Response(indexBytes); };
  try {
    const s = BS.createTileStream({ tier: 'desktop', gpu: fakeGpu(), fetchImage: () => new Promise(() => {}) });
    assert.equal(s.activate('earth'), 'off', 'no source: no request');
    s.setSources([{ ...src, sha256: '0'.repeat(64) }]);
    assert.equal(s.activate('moon'), 'off');
    assert.equal(s.activate('earth'), 'index');
    await settle(); await settle(); await settle();
    assert.equal(s.state('earth'), 'none', 'an index whose sha256 is not the one meta.json lists is refused');
    const s2 = BS.createTileStream({ tier: 'desktop', gpu: fakeGpu(), fetchImage: () => new Promise(() => {}) });
    s2.setSources([src]);
    s2.activate('earth');
    for (let i = 0; i < 5; i++) await settle();
    assert.equal(s2.state('earth'), 'ready', 'the index meta.json lists is read');
    assert.deepEqual(asked, [src.url, src.url], 'only the index meta.json names was fetched');
    assert.equal(s2.info('earth')?.entry.license, 'test picture');
    s.dispose(); s2.dispose();
  } finally { globalThis.fetch = realFetch; }
  assert.equal(BS.TILE_FOLDER, undefined, 'no tile folder of its own: meta.json gives the place');
  assert.doesNotMatch(readFileSync(new URL('../js/universe/bodystream.js', import.meta.url), 'utf8'), /INDEX_FILE|\['index', 'json'\]/);
  // The layer, on a fake GL, close to Earth: with no tiles named nothing is asked for; named, the index meta.json gives.
  const noop = () => {};
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? 0 : k === 'isContextLost' ? () => false : noop) });
  const renderer = /** @type {any} */ ({ gl, program: () => ({ handle: {}, attributes: {}, uniforms: {} }), vertexArray: () => ({}), buffer: () => ({}),
    free: noop, texture: () => ({}), bindFrame: noop, bindLocal: noop });
  const R = 6378137;
  const fsAt = (dist) => ({ eye: [dist, 0, 0], d: dist, forward: [-1, 0, 0], fy: 1 / Math.tan(0.4), cssW: 1200, cssH: 900, dpr: 1 });
  const ss = { positionsM: { sun: [1.5e11, 0, 0], earth: [0, 0, 0], moon: [R * 1.2, 0, 0] }, orbitsAu: {} };
  const make = () => {
    /** @type {string[]} */ const got = [];
    const layer = /** @type {any} */ (createBodiesLayer({ tiles: { tier: 'desktop', gpu: fakeGpu(),
      fetchJson: async (url, sha) => { got.push(`${url} ${sha}`); return fullIndex('earth', 1); }, fetchImage: async (url) => { got.push(url); return {}; } } }));
    layer.init(renderer);
    layer.setState(ss);
    return { layer, got };
  };
  const frames = async (layer) => { for (let i = 0; i < 3; i++) { layer.prepare(fsAt(2 * R)); await settle(); } };
  let { layer, got } = make();
  await frames(layer);
  assert.deepEqual(got, [], 'meta.json names no tiles: no request, no 404, at 2 R from Earth');
  assert.equal(withoutAir(layer.cardNote('earth')), null);
  assert.equal(layer.stats().tiles.frame.patches, 0, 'Earth stays its picture');
  layer.dispose();
  ({ layer, got } = make());
  layer.setTileSources(tileSources(meta, metaUrl));
  await frames(layer);
  assert.equal(got[0], `${src.url} ${entry.sha256}`, 'the index meta.json names, with its sha256');
  assert.ok(got.slice(1).every((u) => u.startsWith('https://example.org/app/universe/tiles/earth/color/')), `then its tiles, beside it: ${got.slice(1, 3)}`);
  assert.ok(layer.stats().tiles.frame.patches > 0);
  assert.match(withoutAir(layer.cardNote('earth')), / Map measured by Natural Earth\. Licence: test picture\.$/, 'the card credits the entry');
  assert.equal(layer.cardNote('moon'), null, 'the Moon is not named');
  layer.dispose();
  // A map meta.json calls simulated: said on the card, credited to nobody's measurement, not drawn under "Real data only".
  ({ layer, got } = make());
  layer.setTileSources([{ ...src, simulated: true }]);
  await frames(layer);
  assert.match(withoutAir(layer.cardNote('earth')), / This map is simulated, not measured; made by Natural Earth\. Licence: test picture\.$/);
  assert.doesNotMatch(layer.cardNote('earth'), /measured by|Parts of this map/);
  layer.setRealOnly(true);
  await frames(layer);
  assert.equal(layer.stats().tiles.frame.patches, 0, 'real data only: the simulated map is not drawn');
  assert.equal(withoutAir(layer.cardNote('earth')), null);
  layer.dispose();
  assert.match(tileCardNote({ source: { title: 'x' }, simulated: true, maxLevel: 0, entry: { simulated: false, license: 'CC0', credits: ['A', 'B'] } }, 1000),
    / Map measured by A and B\. Licence: CC0\. Parts of this map are simulated, not measured\.$/);
});

// ------------------------------------------- relief on the tiled globe ---
// bodystream.js resolveAux / setAux and the aux side of the pool; layers/bodies.js relief program, card, the
// governor's drop; the Moon tile fixture (tests/fixtures/universe-tiles/make_moon.py).
/** fullIndex plus an aux channel of levels 0..auxTop. @param {string} body @param {number} top @param {number} auxTop @param {any} [extra] */
function auxIndex(body, top, auxTop, extra = {}) {
  const j = fullIndex(body, top), a = fullIndex(body, auxTop).channels.color;
  j.channels.aux = { ...a, extension: 'png', height: { offset_m: -100, scale_m: 1, reference_radius_m: 1737400 }, vertical_exaggeration: 1,
    source: { title: 'heights.img', license: 'PD', credit: { text: 'LOLA heights (2010).' } }, ...extra };
  return j;
}

await test('relief: aux tiles stream behind the colour (same pool, queue and fade), from the nearest ancestor with aux, decoded as data; a body without aux asks for none', async () => {
  let t = 0;
  /** @type {string[]} */ const fetched = [];
  /** @type {Map<string, () => void>} */ const release = new Map();
  const s = BS.createTileStream({ tier: 'desktop', gpu: fakeGpu(), now: () => t, fetchJson: async () => auxIndex('moon', 2, 1),
    fetchImage: (url, signal, kind) => { fetched.push(`${url} ${kind}`); return new Promise((resolve) => release.set(url, () => resolve({ url }))); }, closeImage: () => {} });
  s.setSources([{ body: 'moon', url: 'T/moon/index.json', sha256: '0'.repeat(64) }]);
  s.activate('moon');
  await settle();
  assert.ok(s.hasAux('moon'));
  assert.deepEqual(s.reliefInfo('moon'), { source: { title: 'heights.img', license: 'PD', credit: { text: 'LOLA heights (2010).' } }, simulated: false, maxLevel: 1 });
  const frame = () => { s.beginFrame(); const c = { ...s.resolve('moon', 2, 0, 3, 1, 0) }; const a = { ...s.resolveAux('moon', 2, 0, 3, 1, 0) }; s.endFrame(); return { c, a }; };
  let f = frame();
  await settle();
  assert.equal(f.a.src, -1, 'no aux loaded: the smooth sphere');
  // Colour first (coarse first), then aux, from level min(2, 1) = 1 down; aux as data (no colour conversion).
  assert.deepEqual(fetched, ['T/moon/color/0/0/0_0.jpg colour', 'T/moon/color/1/0/0_1.jpg colour', 'T/moon/color/2/0/1_3.jpg colour',
    'T/moon/aux/0/0/0_0.png data', 'T/moon/aux/1/0/0_1.png data']);
  // The colour arrives while every aux load is still pending: aux never holds it back.
  for (const u of ['T/moon/color/0/0/0_0.jpg', 'T/moon/color/1/0/0_1.jpg', 'T/moon/color/2/0/1_3.jpg']) release.get(u)?.();
  await settle(); await settle();
  t = 10; frame(); t = 1000; f = frame();
  assert.deepEqual([f.c.srcLevel, f.c.fade, f.a.src], [2, 1, -1], 'the colour tile is drawn in full while its relief loads');
  release.get('T/moon/aux/0/0/0_0.png')?.();
  await settle(); await settle();
  t = 1100; frame(); f = frame();
  assert.deepEqual([f.a.srcLevel, f.a.under, f.a.fade], [0, -1, 0], 'the root aux stands in, fading in over the smooth sphere');
  release.get('T/moon/aux/1/0/0_1.png')?.();
  await settle(); await settle();
  t = 1200; frame(); f = frame();
  assert.deepEqual([f.a.srcLevel, f.a.underLevel], [1, 0], 'the finest aux level (1, coarser than the colour\'s 2) fades in over its parent');
  t = 3000; f = frame();
  assert.deepEqual([f.a.srcLevel, f.a.fade, f.a.under], [1, 1, -1]);
  assert.equal(s.stats().aux.resident, 2);
  assert.ok(!fetched.some((u) => /aux\/2\//.test(u)), 'no aux level the index does not hold');
  // The governor's drop: aux off frees every aux slot and asks for no more; colour is untouched.
  s.setAux(false);
  fetched.length = 0;
  f = frame();
  await settle();
  assert.deepEqual([f.a.src, s.stats().aux.resident, s.stats().aux.on, f.c.srcLevel], [-1, 0, false, 2]);
  assert.deepEqual(fetched, []);
  s.setAux(true);
  frame();
  await settle();
  assert.deepEqual(fetched, ['T/moon/aux/0/0/0_0.png data', 'T/moon/aux/1/0/0_1.png data'], 'back on, aux streams again');
  s.dispose();
  // A body whose index has no aux: nothing is asked for, nothing resolved.
  const fetched2 = [];
  const s2 = BS.createTileStream({ tier: 'desktop', gpu: fakeGpu(), fetchJson: async () => fullIndex('earth', 1),
    fetchImage: (url) => { fetched2.push(url); return new Promise(() => {}); } });
  s2.setSources([{ body: 'earth', url: 'T/earth/index.json', sha256: '0'.repeat(64) }]);
  s2.activate('earth');
  await settle();
  s2.beginFrame(); s2.resolve('earth', 1, 0, 0, 0, 0); const a2 = s2.resolveAux('earth', 1, 0, 0, 0, 0); s2.endFrame();
  await settle();
  assert.deepEqual([a2.src, s2.hasAux('earth'), s2.reliefInfo('earth'), fetched2.some((u) => /aux/.test(u))], [-1, false, null, false]);
  s2.dispose();
});

await test('relief: when every slot is drawn, a colour tile takes an aux slot (relief gives way), and no drawn relief reads a slot that now holds colour', async () => {
  let clock = 0;
  const s = BS.createTileStream({ tier: 'phone', gpu: fakeGpu(), now: () => clock, fetchJson: async () => auxIndex('moon', 2, 2),
    fetchImage: async (url) => ({ url }), closeImage: () => {} });
  s.setSources([{ body: 'moon', url: 'T/moon/index.json', sha256: '0'.repeat(64) }]);
  s.activate('moon');
  await settle();
  const cap = s.pool.capacity;
  const run = (faces) => {
    clock += 1000;
    s.beginFrame();
    const out = [];
    for (const face of faces) for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      const i = out.length;
      out.push({ c: s.resolve('moon', 2, face, x, y, i), a: s.resolveAux('moon', 2, face, x, y, i) });
    }
    s.endFrame();
    return out;
  };
  const check = (out) => {
    /** @type {Map<number, string>} */ const keyOf = new Map();
    for (const k of s.pool.keys()) keyOf.set(s.pool.slot(k), k);
    for (const { c, a } of out) {
      for (const slot of [c.src, c.under]) if (slot >= 0) assert.ok(!BS.isAuxKey(/** @type {string} */ (keyOf.get(slot))), 'colour reads colour');
      for (const slot of [a.src, a.under]) if (slot >= 0) assert.ok(BS.isAuxKey(/** @type {string} */ (keyOf.get(slot))), 'relief reads aux');
    }
  };
  for (let i = 0; i < 200; i++) { check(run([0, 1, 2, 3, 4])); await settle(); }
  const before = s.stats();
  assert.equal(before.resident, cap, `the pool is full: ${JSON.stringify(before)}`);
  assert.ok(before.aux.resident > 0 && before.aux.gaveWay === 0);
  let out = [];
  for (let i = 0; i < 100; i++) { out = run([0, 1, 2, 3, 4, 5]); check(out); await settle(); }
  const after = s.stats();
  assert.ok(after.aux.gaveWay > 0, `relief gave way: ${JSON.stringify(after.aux)}`);
  assert.ok(out.every(({ c }) => c.src >= 0 && c.fade === 1), 'every colour tile is drawn (its own or an ancestor)');
  assert.ok(after.aux.resident < before.aux.resident);
  s.dispose();
});

await test('relief: the layer draws a body with aux by its relief program (Sun and eye in the body frame), one without by TILE_FRAGMENT as before; the card says relief is drawn and credits the index; the governor drops aux first', async () => {
  const { createBodiesLayer, reliefCardNote, RELIEF_DROP_SCALE } = await import('../js/universe/layers/bodies.js');
  const SH = await import('../js/universe/shaders/bodies.js');
  const { RELIEF_CHUNK } = await import('../js/universe/shaders/relief.js');
  assert.ok(SH.TILE_RELIEF_FRAGMENT.includes(RELIEF_CHUNK) && !SH.TILE_FRAGMENT.includes('relief'), 'TILE_FRAGMENT carries no relief');
  const noop = () => {};
  /** @type {string[]} */ let used = [];
  /** @type {Record<string, any>} */ let set = {};
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? 0 : k === 'isContextLost' ? () => false
    : k === 'useProgram' ? (h) => used.push(h.name) : /^uniform/.test(String(k)) ? (loc, ...v) => { if (loc) set[loc] = v; } : noop) });
  const renderer = /** @type {any} */ ({ gl, vertexArray: () => ({}), buffer: () => ({}), free: noop, texture: () => ({}), bindFrame: noop, bindLocal: noop,
    program: (vs, fs) => {
      const name = fs === SH.TILE_RELIEF_FRAGMENT ? 'relief' : fs === SH.TILE_FRAGMENT ? 'tile' : 'other';
      return { handle: { name }, attributes: {}, uniforms: new Proxy({}, { get: (t, k) => `${name}.${String(k)}` }) };
    } });
  const R = 1737400, moonAt = [3.8e8, 0, 0];
  const FS = { eye: [moonAt[0] + 2 * R, 0, 0], d: 2 * R, forward: [-1, 0, 0], fy: 1 / Math.tan(0.4), cssW: 1200, cssH: 900, dpr: 1 };
  const fsAt = () => FS;
  const make = async (index) => {
    const layer = /** @type {any} */ (createBodiesLayer({ tiles: { tier: 'desktop', gpu: fakeGpu(), fetchJson: async () => index, fetchImage: async () => ({}) } }));
    layer.init(renderer);
    layer.setTileSources([{ body: 'moon', url: 'T/moon/index.json', sha256: '0'.repeat(64), simulated: false, license: 'PD', credits: ['LRO'] }]);
    layer.setState({ positionsM: { sun: [0, 1.5e11, 0], earth: [0, 0, 0], moon: moonAt }, orbitsAu: {} });
    for (let i = 0; i < 20; i++) { layer.prepare(fsAt(2 * R)); await settle(); }
    used = []; set = {};
    layer.opaque(fsAt(2 * R), { kind: 'opaque', depthOnly: false });
    return layer;
  };
  let layer = await make(fullIndex('moon', 1));
  assert.ok(used.includes('tile') && !used.includes('relief'), `no aux: TILE_FRAGMENT: ${used}`);
  assert.ok(!Object.keys(set).some((k) => k.startsWith('relief.')), 'and no relief uniform');
  assert.doesNotMatch(layer.cardNote('moon'), /Relief/);
  assert.equal(layer.stats().tiles.frame.relief, 0);
  layer.dispose();
  layer = await make(auxIndex('moon', 1, 1));
  assert.ok(used.includes('relief') && !used.includes('tile'), `aux: the relief program: ${used}`);
  // The Sun along world +Y seen from the Moon at +X: in the body frame (no rotation given: world axes) it is +Y; the eye along +X, 2 radii out.
  assert.deepEqual(set['relief.uSunBody'].map((v) => Math.round(v * 1e3) / 1e3), [-0.003, 1, 0]);
  assert.deepEqual(set['relief.uEyeBody'], [2, 0, 0]);
  assert.deepEqual([set['relief.uLunar'], set['relief.uAuxSrc'], set['relief.uAuxUnder']], [[1], [4], [5]]);
  const fr = layer.stats().tiles.frame;
  assert.ok(fr.relief === fr.patches && fr.patches > 0 && fr.reliefOwn > 0, JSON.stringify(fr));
  assert.match(layer.cardNote('moon'), / Relief drawn: shaded from LOLA heights \(2010\), down to about 5\.4 km a texel, heights at true scale \(no exaggeration\); the light on it is an illustrative Lommel-Seeliger model for airless ground, not measured; no cast shadows\.$/);
  // The governor: at its first step down aux is dropped (no slot kept), the globe keeps the relief program's light on the smooth sphere.
  assert.equal(RELIEF_DROP_SCALE, 1);
  layer.setGovernorScale(1.2);
  layer.prepare(fsAt(2 * R));
  assert.deepEqual([layer.tiles().aux.on, layer.tiles().aux.resident], [false, 0]);
  assert.ok(layer.tiles().frame.reliefNone === layer.tiles().frame.patches);
  assert.match(layer.cardNote('moon'), /Set aside for now to keep the frame rate/);
  layer.setGovernorScale(1);
  layer.prepare(fsAt(2 * R));
  assert.equal(layer.tiles().aux.on, true);
  // "Real data only" keeps measured relief (the light is a display choice, said so); it drops relief the index calls simulated.
  layer.setRealOnly(true);
  layer.prepare(fsAt(2 * R));
  assert.match(layer.cardNote('moon'), /Relief drawn/);
  layer.dispose();
  layer = await make(auxIndex('moon', 1, 1, { simulated_fraction: 0.2 }));
  assert.match(layer.cardNote('moon'), /Parts of the relief are simulated, not measured\.$/);
  layer.setRealOnly(true);
  layer.prepare(fsAt(2 * R));
  used = [];
  layer.opaque(fsAt(2 * R), { kind: 'opaque', depthOnly: false });
  assert.ok(used.includes('tile') && !used.includes('relief') && !/Relief/.test(layer.cardNote('moon')), 'real data only: simulated relief not drawn nor claimed');
  layer.dispose();
  assert.match(reliefCardNote({ source: { title: 'h.npy', license: 'test heights' }, simulated: false, maxLevel: 1 }, 1737.4, { lunar: false, dropped: false }),
    /^Relief drawn: shaded from h\.npy \(test heights\), down to about 5\.4 km a texel, .*; the light on it is illustrative; no cast shadows\.$/);
});

await test('relief: the Moon tile fixture (colour + aux, made by make_moon.py with bodytiles.py) is a valid index named by its meta entry', async () => {
  const { createHash } = await import('node:crypto');
  const entry = JSON.parse(readFileSync(new URL('./fixtures/universe-tiles/meta-tiles-moon.json', import.meta.url), 'utf8')).tiles[0];
  const bytes = readFileSync(new URL('./fixtures/universe-tiles/moon/index.json', import.meta.url));
  assert.equal(entry.sha256, createHash('sha256').update(bytes).digest('hex'));
  const json = JSON.parse(bytes.toString('utf8'));
  const idx = BT.parseIndex(json);
  assert.deepEqual([idx.body, idx.maxLevel('color'), idx.maxLevel('aux'), idx.extension('aux')], ['moon', 1, 1, 'png']);
  assert.equal(json.channels.aux.source.license, 'test heights');
  const files = readdirSync(new URL('./fixtures/universe-tiles/moon', import.meta.url), { recursive: true }).filter((f) => /\.(jpg|png)$/.test(String(f)));
  assert.equal(files.length, entry.count);
});

// ------------------------------------- Earth's night lights and glint ---
// bodystream.js resolveExtra / setExtras (earthx behind the colour, like aux); shaders/bodies.js EARTH_LIGHTS,
// SEA_GLINT and tileFragment; layers/bodies.js earthx program, card (earthxCardNote), "Real data only", the governor's
// drop; the Earth tile fixture's earthx channel (tests/fixtures/universe-tiles/make_earth.py).
/** fullIndex plus an earthx channel of levels 0..xTop. @param {string} body @param {number} top @param {number} xTop @param {any} [extra] */
function earthxIndex(body, top, xTop, extra = {}) {
  const j = fullIndex(body, top), a = fullIndex(body, xTop).channels.color;
  j.channels.earthx = { ...a, extension: 'png', sources: {
    lights: { title: 'BlackMarble.jpg', date: '2016', license: 'PD', credit: { text: 'Night lights: NASA Black Marble 2016.' } },
    water: { title: 'blue.jpg', derived: true, rule: 'blue pixels', license: 'PD' } }, ...extra };
  return j;
}

await test('earthx: Earth\'s lights and water stream behind the colour through the same generic path as relief (decoded as data, nearest ancestor, given way first); setExtras drops them with aux', async () => {
  assert.deepEqual([...BS.EXTRA_CHANNELS], ['aux', 'earthx', 'clouds']);
  assert.equal(BS.extraKey('earth', 'earthx', 1, 2, 0, 1), 'earth:earthx/1/2/1_0');
  assert.ok(BS.isExtraKey('earth:earthx/1/2/1_0') && BS.isExtraKey(BS.auxKey('moon', 0, 0, 0, 0)) && !BS.isExtraKey(BS.tileKey('earth', 0, 0, 0, 0)));
  assert.ok(!BS.isAuxKey('earth:earthx/1/2/1_0'));
  let t = 0;
  /** @type {string[]} */ const fetched = [];
  /** @type {Map<string, () => void>} */ const release = new Map();
  const s = BS.createTileStream({ tier: 'desktop', gpu: fakeGpu(), now: () => t, fetchJson: async () => earthxIndex('earth', 2, 1),
    fetchImage: (url, signal, kind) => { fetched.push(`${url} ${kind}`); return new Promise((resolve) => release.set(url, () => resolve({ url }))); }, closeImage: () => {} });
  s.setSources([{ body: 'earth', url: 'T/earth/index.json', sha256: '0'.repeat(64) }]);
  s.activate('earth');
  await settle();
  assert.deepEqual([s.hasChannel('earth', 'earthx'), s.hasAux('earth'), s.reliefInfo('earth')], [true, false, null]);
  assert.deepEqual(s.channelInfo('earth', 'earthx'), { source: null, simulated: false, maxLevel: 1 });
  assert.equal(s.channelJson('earth', 'earthx').sources.lights.date, '2016');
  const frame = () => { s.beginFrame(); const c = { ...s.resolve('earth', 2, 0, 3, 1, 0) }; const x = { ...s.resolveExtra('earthx', 'earth', 2, 0, 3, 1, 0) }; s.endFrame(); return { c, x }; };
  let f = frame();
  await settle();
  assert.equal(f.x.src, -1);
  assert.deepEqual(fetched, ['T/earth/color/0/0/0_0.jpg colour', 'T/earth/color/1/0/0_1.jpg colour', 'T/earth/color/2/0/1_3.jpg colour',
    'T/earth/earthx/0/0/0_0.png data', 'T/earth/earthx/1/0/0_1.png data'], 'colour first, then earthx from its finest level (1) down, as data');
  for (const u of ['T/earth/color/0/0/0_0.jpg', 'T/earth/color/1/0/0_1.jpg', 'T/earth/color/2/0/1_3.jpg']) release.get(u)?.();
  await settle(); await settle();
  t = 10; frame(); t = 1000; f = frame();
  assert.deepEqual([f.c.srcLevel, f.c.fade, f.x.src], [2, 1, -1], 'the colour is drawn in full while earthx loads');
  for (const u of ['T/earth/earthx/0/0/0_0.png', 'T/earth/earthx/1/0/0_1.png']) release.get(u)?.();
  await settle(); await settle();
  t = 1100; frame(); t = 3000; f = frame();
  assert.deepEqual([f.x.srcLevel, f.x.fade, f.x.under], [1, 1, -1]);
  assert.deepEqual([s.stats().extras.earthx, s.stats().extras.aux, s.stats().aux.resident], [2, 0, 2]);
  // The governor's drop takes earthx with aux: every data slot freed, none asked for; the colour untouched.
  s.setExtras(false);
  fetched.length = 0;
  f = frame();
  await settle();
  assert.deepEqual([f.x.src, s.stats().extras.earthx, s.extrasOn(), s.auxOn(), f.c.srcLevel], [-1, 0, false, false, 2]);
  assert.deepEqual(fetched, []);
  s.setAux(true);
  frame();
  await settle();
  assert.deepEqual(fetched, ['T/earth/earthx/0/0/0_0.png data', 'T/earth/earthx/1/0/0_1.png data'], 'back on, earthx streams again');
  s.dispose();
  // A colour tile that finds every slot drawn takes an earthx slot (lights give way), as it takes an aux slot.
  let clock = 0;
  const s2 = BS.createTileStream({ tier: 'phone', gpu: fakeGpu(), now: () => clock, fetchJson: async () => earthxIndex('earth', 2, 2),
    fetchImage: async (url) => ({ url }), closeImage: () => {} });
  s2.setSources([{ body: 'earth', url: 'T/earth/index.json', sha256: '0'.repeat(64) }]);
  s2.activate('earth');
  await settle();
  const run = (faces) => {
    clock += 1000;
    s2.beginFrame();
    const out = [];
    for (const face of faces) for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      const i = out.length;
      out.push({ c: s2.resolve('earth', 2, face, x, y, i), x: s2.resolveExtra('earthx', 'earth', 2, face, x, y, i) });
    }
    s2.endFrame();
    return out;
  };
  for (let i = 0; i < 200; i++) { run([0, 1, 2, 3, 4]); await settle(); }
  let out = [];
  for (let i = 0; i < 100; i++) { out = run([0, 1, 2, 3, 4, 5]); await settle(); }
  /** @type {Map<number, string>} */ const keyOf = new Map();
  for (const k of s2.pool.keys()) keyOf.set(s2.pool.slot(k), k);
  assert.ok(s2.stats().aux.gaveWay > 0, `lights gave way: ${JSON.stringify(s2.stats().aux)}`);
  assert.ok(out.every(({ c }) => c.src >= 0 && c.fade === 1), 'every colour tile is drawn');
  for (const { x } of out) for (const slot of [x.src, x.under]) if (slot >= 0) assert.match(/** @type {string} */ (keyOf.get(slot)), /:earthx\//, 'lights read earthx');
  s2.dispose();
});

await test('earthx: the lights fade in through twilight and never show on the day side; they reach under white; the glint is a broad physical lobe, brighter toward grazing angles, on water only', async () => {
  const SH = await import('../js/universe/shaders/bodies.js');
  const { RELIEF_CHUNK } = await import('../js/universe/shaders/relief.js');
  const { nightLightsWeight: w, lightsDisplay, seaGlint, SEA_GLINT, EARTH_LIGHTS } = SH;
  // Never on the day side; full once the Sun is 10 degrees down; smooth and monotone between.
  for (const mu0 of [1, 0.5, 0.05, 0.001, 0]) assert.equal(w(mu0), 0, `day side ${mu0}`);
  const full = -Math.sin(EARTH_LIGHTS.fullBelowDeg * Math.PI / 180);
  assert.equal(w(full), 1);
  assert.equal(w(-1), 1);
  let prev = 0;
  for (let e = 0; e <= 10; e += 0.5) { const v = w(-Math.sin(e * Math.PI / 180)); assert.ok(v >= prev - 1e-12); prev = v; }
  assert.ok(w(-Math.sin(5 * Math.PI / 180)) > 0.3 && w(-Math.sin(5 * Math.PI / 180)) < 0.7, 'half on in civil twilight');
  // The brightest lights stay under white (no clipping); faint ones stay faint (linear near 0).
  assert.ok(lightsDisplay(1) < 0.85 && lightsDisplay(1) > 0.7, String(lightsDisplay(1)));
  assert.ok(Math.abs(lightsDisplay(0.01) / 0.01 - EARTH_LIGHTS.gain) < 0.02);
  // Sun and eye overhead: pi F D G / (4 mu) with F = 0.02, D = 1 / (pi m^2): about 0.129.
  assert.ok(Math.abs(seaGlint(1, 1, 1, 1) - 0.02 / (4 * SEA_GLINT.slopeVariance)) < 0.01 * 0.13, String(seaGlint(1, 1, 1, 1)));
  assert.ok(Math.abs(SEA_GLINT.slopeVariance - (0.003 + 0.00512 * SEA_GLINT.windMs)) < 1e-12, 'Cox and Munk');
  // Mirror geometry at ever lower angles: the glint grows (Fresnel), it is never dimmed toward the limb.
  let g0 = 0;
  for (const deg of [0, 30, 50, 65, 75, 80]) {
    const c = Math.cos(deg * Math.PI / 180), g = seaGlint(c, c, 1, c);
    assert.ok(g > g0, `glint at ${deg} degrees ${g} > ${g0}`);
    g0 = g;
  }
  // A broad lobe: 10 degrees off the mirror direction (half vector 5 degrees from the normal) it keeps a good part.
  const off = seaGlint(1, Math.cos(10 * Math.PI / 180), Math.cos(5 * Math.PI / 180), Math.cos(5 * Math.PI / 180)) / seaGlint(1, 1, 1, 1);
  assert.ok(off > 0.4 && off < 1, `broad: ${off}`);
  assert.equal(seaGlint(0, 1, 1, 1), 0, 'no glint with the Sun down');
  assert.equal(seaGlint(-0.1, 1, 1, 1), 0);
  // The GLSL carries the same numbers; land stays matte (the glint is multiplied by the water fraction x.g).
  const X = SH.TILE_EARTHX_FRAGMENT;
  assert.ok(X.includes('float seaGlint(') && X.includes('nightLightsWeight(mu0)') && X.includes('x.g * keep * (1.0 - exp(-glint))'));
  assert.ok(X.includes(`const float GLINT_F0 = ${SEA_GLINT.f0};`) && X.includes(`const float LIGHTS_GAIN = ${EARTH_LIGHTS.gain};`));
  assert.ok(X.includes('uniform float uRealOnly;') && X.includes('uEarthxSrc') && !X.includes(RELIEF_CHUNK));
  assert.ok(!SH.TILE_FRAGMENT.includes('relief') && !SH.TILE_FRAGMENT.includes('Earthx') && SH.TILE_FRAGMENT.includes('uniform vec3 uSunDir;'), 'TILE_FRAGMENT as before');
  assert.ok(SH.TILE_RELIEF_FRAGMENT.includes(RELIEF_CHUNK) && !SH.TILE_RELIEF_FRAGMENT.includes('Earthx'));
  const both = SH.tileFragment({ relief: true, earthx: true });
  assert.ok(both.includes(RELIEF_CHUNK) && both.includes('earthNightAndGlint(') && both.includes('uAuxSrc') && both.includes('uEarthxSrc'));
});

await test('earthx: the layer draws Earth with lights by its earthx program (Sun and eye in the body frame, units 6 and 7, Real data only passed on); the card credits the index and calls the glint computed; the governor drops earthx first', async () => {
  const { createBodiesLayer, earthxCardNote, RELIEF_DROP_SCALE } = await import('../js/universe/layers/bodies.js');
  const SH = await import('../js/universe/shaders/bodies.js');
  const noop = () => {};
  /** @type {string[]} */ let used = [];
  /** @type {Record<string, any>} */ let set = {};
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? 0 : k === 'isContextLost' ? () => false
    : k === 'useProgram' ? (h) => used.push(h.name) : /^uniform/.test(String(k)) ? (loc, ...v) => { if (loc) set[loc] = v; } : noop) });
  const renderer = /** @type {any} */ ({ gl, vertexArray: () => ({}), buffer: () => ({}), free: noop, texture: () => ({}), bindFrame: noop, bindLocal: noop,
    program: (vs, fs) => {
      const name = fs === SH.TILE_EARTHX_FRAGMENT ? 'earthx' : fs === SH.TILE_FRAGMENT ? 'tile' : 'other';
      return { handle: { name }, attributes: {}, uniforms: new Proxy({}, { get: (t, k) => `${name}.${String(k)}` }) };
    } });
  const R = 6378137;
  const FS = { eye: [2 * R, 0, 0], d: 2 * R, forward: [-1, 0, 0], fy: 1 / Math.tan(0.4), cssW: 1200, cssH: 900, dpr: 1 };
  const make = async (index) => {
    const layer = /** @type {any} */ (createBodiesLayer({ tiles: { tier: 'desktop', gpu: fakeGpu(), fetchJson: async () => index, fetchImage: async () => ({}) } }));
    layer.init(renderer);
    layer.setTileSources([{ body: 'earth', url: 'T/earth/index.json', sha256: '0'.repeat(64), simulated: false, license: 'PD', credits: ['NASA'] }]);
    layer.setState({ positionsM: { sun: [0, 1.5e11, 0], earth: [0, 0, 0], moon: [3.8e8, 0, 0] }, orbitsAu: {} });
    for (let i = 0; i < 20; i++) { layer.prepare(FS); await settle(); }
    used = []; set = {};
    layer.opaque(FS, { kind: 'opaque', depthOnly: false });
    return layer;
  };
  let layer = await make(fullIndex('earth', 1));
  assert.ok(used.includes('tile') && !used.includes('earthx'), `no earthx: TILE_FRAGMENT: ${used}`);
  assert.doesNotMatch(layer.cardNote('earth'), /Night side/);
  assert.equal(layer.stats().tiles.frame.earthx, 0);
  layer.dispose();
  layer = await make(earthxIndex('earth', 1, 1));
  assert.ok(used.includes('earthx') && !used.includes('tile'), `earthx: its program: ${used}`);
  assert.deepEqual(set['earthx.uSunBody'].map((v) => Math.round(v * 1e3) / 1e3), [0, 1, 0]);
  assert.deepEqual(set['earthx.uEyeBody'].map((v) => Math.round(v * 1e6) / 1e6), [2, 0, 0]);
  assert.deepEqual([set['earthx.uRealOnly'], set['earthx.uEarthxSrc'], set['earthx.uEarthxUnder']], [[0], [6], [7]]);
  assert.ok(!('earthx.uLunar' in set) && !('earthx.uAuxSrc' in set), 'no relief uniform without aux');
  const fr = layer.stats().tiles.frame;
  assert.ok(fr.earthx === fr.patches && fr.patches > 0 && fr.earthxOwn > 0 && fr.relief === 0, JSON.stringify(fr));
  assert.match(layer.cardNote('earth'), / Night side: city lights from Night lights: NASA Black Marble 2016, a composite of 2016, not live; .* Water \(for the glint\): derived from the colour map by a stated rule, not a measured mask \(blue pixels\)\. The Sun's glint on the water is computed lighting \(an illustrative sea roughened by a 7 m\/s wind\), not data\.$/);
  layer.setRealOnly(true);
  layer.prepare(FS);
  set = {};
  layer.opaque(FS, { kind: 'opaque', depthOnly: false });
  assert.deepEqual(set['earthx.uRealOnly'], [1], 'Real data only: the shader leaves out what the data flag simulated');
  assert.match(layer.cardNote('earth'), /Night side/, 'measured lights stay under Real data only');
  layer.setRealOnly(false);
  // The governor: at its first step down earthx is dropped with aux (no slot kept); the colour stays.
  layer.setGovernorScale(RELIEF_DROP_SCALE + 0.2);
  layer.prepare(FS);
  assert.deepEqual([layer.tiles().aux.on, layer.tiles().extras.earthx], [false, 0]);
  assert.ok(layer.tiles().frame.earthxNone === layer.tiles().frame.patches && layer.tiles().frame.own + layer.tiles().frame.ancestor === layer.tiles().frame.patches);
  assert.match(layer.cardNote('earth'), /Set aside for now to keep the frame rate/);
  layer.dispose();
  // Lights the index flags partly simulated: said on the card; under Real data only, said to be left out.
  const simIdx = earthxIndex('earth', 1, 1, { simulated_fraction: { 0: 'AAAAAAAA', 1: 'A'.repeat(32) } });
  assert.match(earthxCardNote(simIdx.channels.earthx, { simulated: true, realOnly: false, dropped: false }), /Parts of the lights or water are simulated, not measured \(left out under Real data only\)\.$/);
  assert.match(earthxCardNote(simIdx.channels.earthx, { simulated: true, realOnly: true, dropped: false }), /Lights and water the data flag as simulated are left out \(Real data only\)\.$/);
  // A measured water mask is credited by its source; an undated lights picture is not given a year.
  assert.match(earthxCardNote({ sources: { lights: { title: 'l.png', date: 'test', license: 'test picture' }, water: { title: 'w.png', license: 'CC0' } } },
    { simulated: false, realOnly: false, dropped: false }), /^Night side: city lights from l\.png \(test picture\), an undated composite, not live; .* Water \(for the glint\): w\.png \(CC0\)\. /);
});

await test('earthx: the Earth tile fixture (make_earth.py) lists earthx beside the colour: made-up lights (test licence), water derived from the colour, a simulated patch flagged per tile; its meta entry names it', async () => {
  const { createHash } = await import('node:crypto');
  const entry = JSON.parse(readFileSync(new URL('./fixtures/universe-tiles/meta-tiles.json', import.meta.url), 'utf8')).tiles[0];
  const bytes = readFileSync(new URL('./fixtures/universe-tiles/earth/index.json', import.meta.url));
  assert.equal(entry.sha256, createHash('sha256').update(bytes).digest('hex'));
  const json = JSON.parse(bytes.toString('utf8'));
  const idx = BT.parseIndex(json);
  assert.deepEqual([idx.maxLevel('color'), idx.maxLevel('earthx'), idx.extension('earthx')], [1, 1, 'png']);
  const x = json.channels.earthx;
  assert.deepEqual([x.sources.lights.license, x.sources.water.derived, x.water.derived], ['test picture', true, true]);
  assert.ok(Math.abs(x.water.fraction_of_surface - 0.71) < 0.02, `water ${x.water.fraction_of_surface}`);
  // One uint8 per tile in bit order: the Sahara patch (face 0, about 10 E 23 N) is flagged at level 1, the Pacific not.
  const sim1 = Buffer.from(x.simulated_fraction['1'], 'base64');
  assert.equal(sim1.length, 24);
  const faceTile = (lon, lat) => { const d = [Math.cos(lat * Math.PI / 180) * Math.cos(lon * Math.PI / 180), Math.cos(lat * Math.PI / 180) * Math.sin(lon * Math.PI / 180), Math.sin(lat * Math.PI / 180)];
    const p = BT.dirToFace(d[0], d[1], d[2]); return p.face * 4 + (p.b > 0 ? 0 : 1) * 2 + (p.a > 0 ? 1 : 0); };
  assert.ok(sim1[faceTile(10, 23)] > 0 && sim1[faceTile(-150, 0)] === 0, `${[...sim1]}`);
  assert.equal(readdirSync(new URL('./fixtures/universe-tiles/earth/earthx', import.meta.url), { recursive: true }).filter((f) => /\.png$/.test(String(f))).length, 30);
});

await test('universe/camera: the nearest approach follows the body in focus (1.15 of its largest radius), continuous in the focus, never inside a globe', async () => {
  const { createCamera, createNavigator, focusLimit, frameState, sizePx, LOG_D_MIN_EARTH, BODY_CLEARANCE } = U.camera;
  const { BODIES } = await import('../js/universe/bodies.js');
  const SS = await import('../js/universe/solarsystem.js');
  const { TILE_START_PX } = await import('../js/universe/bodystream.js');
  const ss = SS.solarSystemAt(new Date(Date.UTC(2026, 11, 5)));
  const list = BODIES.map((b) => ({ id: b.id, posM: b.id === 'earth' ? [0, 0, 0] : ss.positionsM[b.id], radiusM: b.equatorialRadiusKm * 1000 }));
  const byId = Object.fromEntries(list.map((b) => [b.id, b]));
  // Every body a view can focus on: centred on it, the limit is 1.15 of its equatorial radius (Pluto 1,367 km, the Sun 800,055 km).
  for (const b of list) {
    const r = focusLimit(b.posM, list);
    assert.equal(r.id, b.id);
    near(10 ** r.minLogD, BODY_CLEARANCE * b.radiusM, 1e-6 * b.radiusM, `${b.id}: clearance x largest radius`);
  }
  near(10 ** focusLimit(byId.pluto.posM, list).minLogD, 1366.545e3, 1, 'Pluto');
  // With no body in focus, today's limit stays.
  assert.deepEqual(focusLimit([1e13, 2e12, -3e12], list), { id: null, minLogD: LOG_D_MIN_EARTH });
  // Continuous in the focus (a moving focus moves the eye smoothly), and from a focus within a body's clearance the eye is outside
  // the globe in every direction (limit = a + x); the zone ends where the limit meets the base.
  const base = 10 ** LOG_D_MIN_EARTH;
  for (const id of ['moon', 'pluto', 'venus', 'earth', 'jupiter', 'saturn', 'sun']) {
    const b = byId[id], a = BODY_CLEARANCE * b.radiusM;
    let prev = null;
    for (let k = 0; k <= 4000; k++) {
      const x = k / 4000 * (3 * a + base);
      const lim = 10 ** focusLimit([b.posM[0] + x, b.posM[1], b.posM[2]], list).minLogD;
      if (x <= Math.min(a, Math.abs(base - a))) near(lim, a + x, 1e-6 * a, `${id}: a + x at ${x}`);
      if (prev) assert.ok(Math.abs(lim - prev.lim) <= Math.abs(x - prev.x) * 1.000001 + 1e-6 * a, `${id}: continuous at ${x} m (${prev.lim} -> ${lim})`);
      prev = { x, lim };
    }
    near(prev.lim, base, 1e-6 * base, `${id}: the base limit beyond the zone`);
  }
  // Rings are not a limit: Saturn's is its globe's.
  near(10 ** focusLimit(byId.saturn.posM, list).minLogD, 1.15 * 60268e3, 1);

  // The camera holds to it: a zoom stops at the body's own limit; zoom steps are the same factor near Pluto as near Earth.
  const cam = createCamera();
  cam.setBodies(list);
  for (const id of ['moon', 'pluto', 'jupiter', 'sun', 'earth']) {
    cam.set({ focus: byId[id].posM, logD: -5 });
    near(10 ** cam.view().logD, BODY_CLEARANCE * byId[id].radiusM, 1e-6 * byId[id].radiusM, `${id}: zoomed in to the limit`);
    assert.equal(cam.limit().id, id);
    cam.set({ logD: Math.log10(10 * byId[id].radiusM) });
    const was = cam.view().logD;
    cam.zoomAt(PHONE_VIEW.cssW / 2, PHONE_VIEW.cssH / 2, 0.5, PHONE_VIEW);
    near(cam.view().logD - was, Math.log10(0.5), 1e-9, `${id}: a zoom step is a factor in distance`);
  }
  // A pinch off the centre drifts the focus: the eye is pushed out with it, never into the globe.
  cam.set({ focus: byId.moon.posM, logD: Math.log10(1.3 * byId.moon.radiusM), yaw: 0.4, pitch: 0.2 });
  for (let i = 0; i < 60; i++) {
    cam.zoomAt(60 + i, 120, 0.9, PHONE_VIEW);
    const fs = cam.frameState(PHONE_VIEW);
    assert.ok(Math.hypot(...fs.eye.map((e, k) => e - byId.moon.posM[k])) >= BODY_CLEARANCE * byId.moon.radiusM * (1 - 1e-9), 'outside the Moon');
  }

  // Flights between bodies of very different size, from the Moon's closest approach: to Jupiter's card framing (5 radii), Pluto's,
  // the Sun's, the Moon's: at every step the eye is outside every globe and the distance moves smoothly; each lands on its own
  // framing, not Earth's.
  let t = 0;
  const nav = createNavigator(cam, { now: () => t, animate: () => true });
  cam.set({ focus: byId.moon.posM, logD: -5, yaw: 0.3, pitch: 0.1 });
  for (const id of ['jupiter', 'pluto', 'sun', 'moon']) {
    const to = { focus: byId[id].posM, logD: Math.log10(5 * byId[id].radiusM) };
    nav.flyTo(to);
    let last = cam.view().logD;
    for (t = 0; nav.step(t); t += 5) {
      const fs = cam.frameState(PHONE_VIEW);
      for (const b of list) assert.ok(Math.hypot(...fs.eye.map((e, k) => e - b.posM[k])) > b.radiusM, `flight to ${id}: inside ${b.id} at ${t} ms`);
      assert.ok(Math.abs(fs.logD - last) < 0.1, `flight to ${id}: a smooth step at ${t} ms (${last} -> ${fs.logD})`);
      last = fs.logD;
    }
    near(cam.view().logD, to.logD, 1e-12, `flight to ${id} lands at 5 of its radii`);
  }

  // At the closest approach the Moon passes TILE_START_PX (layers/bodies.js measures sizePx of the equatorial radius at the eye's
  // distance) on a phone and on a desktop, so its tiles and relief begin on a normal screen.
  for (const vp of [PHONE_VIEW, { cssW: 1200, cssH: 900 }]) {
    cam.set({ focus: byId.moon.posM, logD: -5 });
    const fs = frameState(cam.view(), vp);
    const px = sizePx(fs, byId.moon.radiusM, 1);
    assert.ok(px > TILE_START_PX, `the Moon is ${px.toFixed(0)} px in radius on ${vp.cssW}x${vp.cssH}`);
  }
});

// ------------------------------------------------------------- atmospheres (BODIES-PLAN item 8) ---

/** A card note without its atmosphere sentence (the tests of the surface's own line, written before the air). @param {string | null} s */
function withoutAir(s) {
  const t = (s ?? '').replace(/ ?Atmosphere: .*?(?=( Night side)|$)/, '');
  return t === '' ? null : t;
}

await test('atmosphere: Earth\'s Rayleigh scattering is worked out from air\'s refractive index (lambda^-4 with dispersion; the column 0.0973 at 550 nm); only Earth, Mars and Venus are drawn; Mars and Venus and Earth\'s haze are called illustrative', async () => {
  const { ATMOSPHERES, rayleighAirPerKm } = await import('../js/universe/bodies.js');
  const e = ATMOSPHERES.earth;
  // Close to the textbook sea-level values (Bucholtz 1995: about 0.0116 per km at 550 nm).
  assert.ok(Math.abs(rayleighAirPerKm(0.55) - 0.01148) < 2e-4, `${rayleighAirPerKm(0.55)}`);
  const k = Math.log(e.rayleighPerKm[2] / e.rayleighPerKm[1]) / Math.log(550 / 440);
  assert.ok(k > 4.0 && k < 4.2, `lambda^-${k}`);
  assert.ok(e.rayleighPerKm[0] < e.rayleighPerKm[1] && e.rayleighPerKm[1] < e.rayleighPerKm[2], 'blue scatters most');
  const column = e.rayleighPerKm[1] * e.rayleighHKm;
  assert.ok(Math.abs(column - 0.0973) < 0.005, `the column's optical depth at 550 nm: ${column}`);
  // BODIES-PLAN 13 switched the giants' limb hazes on; Titan stays listed, not drawn.
  assert.deepEqual(Object.entries(ATMOSPHERES).filter(([, p]) => p.on).map(([id]) => id), ['earth', 'mars', 'venus', 'jupiter', 'saturn', 'uranus', 'neptune']);
  assert.ok(!e.illustrative && /illustrative/.test(e.basis) && ATMOSPHERES.mars.illustrative && ATMOSPHERES.venus.illustrative);
  for (const p of Object.values(ATMOSPHERES)) {
    assert.ok(p.mieExtPerKm.every((x, i) => x >= p.mieScaPerKm[i]), 'extinction holds scattering');
    assert.equal(p.rayleighPerKm.length, 3);
  }
});

await test('atmosphere: the transmittance LUT: let through straight down as the column says, nothing below the horizon (the planet\'s shadow), more higher up; read back as the shader reads it; half floats exact for simple values', async () => {
  const A = await import('../js/universe/atmosphere.js');
  const { ATMOSPHERES } = await import('../js/universe/bodies.js');
  const u = A.atmosphereUnits(ATMOSPHERES.earth, 6378.1366);
  const down = A.transmittance(u, 0, 1);
  // Rayleigh + haze + ozone columns, straight down.
  const want = [0, 1, 2].map((c) => Math.exp(-(u.ray[c] * u.hR + u.mieExt[c] * u.hM + u.abs[c] * u.absHalf)));
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(down[c] - want[c]) < 0.01, `channel ${c}: ${down[c]} against ${want[c]}`);
  assert.ok(down[2] < down[1] && down[1] < down[0], `blue is let through least: ${down}`);
  assert.deepEqual(A.transmittance(u, 0, -0.01), [0, 0, 0], 'below the horizon at the ground: the planet');
  assert.ok(A.transmittance(u, 0.003, -0.01)[0] > 0, 'from 19 km up, a little below the horizontal still clears it');
  assert.ok(A.transmittance(u, 0.002, 0)[2] > A.transmittance(u, 0, 0)[2], 'higher up, more is let through');
  const lut = A.transmittanceLut(u);
  assert.equal(lut.length, A.LUT_W * A.LUT_H * 4);
  for (const [h, mu] of [[0, 1], [0.001, 0.3], [0.004, 0.05], [0.0005, 0.6]]) {
    const t = A.transmittance(u, h, mu), r = A.lutRead(lut, u, h, mu);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(t[c] - r[c]) < 0.02, `LUT at h ${h}, mu ${mu}: ${r} against ${t}`);
  }
  assert.deepEqual([...A.toHalf(new Float32Array([1, 0.5, 0, 2, -1]))], [0x3c00, 0x3800, 0, 0x4000, 0xbc00]);
  // A grazing ray's optical depth: blue thick, red thinner.
  assert.ok(u.tau0[2] > 5 && u.tau0[0] < 3 && u.tau0.every((t, c) => t >= u.tau0R[c] + u.tau0M[c] - 1e-9), `${u.tau0}`);
});

await test('atmosphere: single scattering (the JS twin of the shader\'s march): the rim is blue above the sunlit limb, redder low down at the terminator, dark on the night side; the analytic rim keeps its light whatever a pixel spans', async () => {
  const A = await import('../js/universe/atmosphere.js');
  const { ATMOSPHERES } = await import('../js/universe/bodies.js');
  const u = A.atmosphereUnits(ATMOSPHERES.earth, 6378.1366);
  const lut = A.transmittanceLut(u);
  const rim = (hKm, sun) => {
    const h = hKm / 6378.1366, R = 1 + u.top, L = Math.sqrt(R * R - (1 + h) ** 2);
    return A.march(u, lut, [0, 1 + h, 0], [-1, 0, 0], -L, L, sun, 16).light;
  };
  const noon = [0, 1, 0], term = [0, 0, 1], night = [0, -1, 0];
  const n20 = rim(20, noon);
  assert.ok(n20[2] > n20[1] && n20[1] > n20[0], `blue above the sunlit limb: ${n20}`);
  const low = (sun) => [2, 5, 8].map((h) => rim(h, sun)).reduce((a, x) => a.map((v, i) => v + x[i]), [0, 0, 0]);
  const ln = low(noon), lt = low(term);
  assert.ok(lt[0] / lt[2] > ln[0] / ln[2] + 0.2, `redder low down at the terminator: ${lt[0] / lt[2]} against ${ln[0] / ln[2]}`);
  assert.ok(ln[1] > lt[1], 'brighter toward the Sun');
  assert.deepEqual(rim(10, night), [0, 0, 0], 'the night side\'s limb: no light');
  // Past the terminator, high air is still lit (the twilight arc): the Sun 4 degrees below the tangent point's horizon.
  const a = -4 * Math.PI / 180;
  assert.ok(rim(30, [0, Math.sin(a), Math.cos(a)])[0] > 0, 'the twilight arc');
  // The march converges: 16 steps against 64.
  const r64 = (() => { const h = 10 / 6378.1366, R = 1 + u.top, L = Math.sqrt(R * R - (1 + h) ** 2); return A.march(u, lut, [0, 1 + h, 0], [-1, 0, 0], -L, L, noon, 64).light; })();
  const r16 = rim(10, noon);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(r16[c] - r64[c]) < 0.08 * r64[c], `16 steps against 64: ${r16} against ${r64}`);
  // Ein: the series and the rational form meet at 1; Ein against a numeric integral.
  assert.ok(Math.abs(A.ein(1 - 1e-9) - A.ein(1)) < 1e-4);
  for (const z of [0.3, 2, 9]) {
    let s = 0; const n = 20000;
    for (let i = 0; i < n; i++) { const t = (i + 0.5) / n * z; s += (1 - Math.exp(-t)) / t * z / n; }
    assert.ok(Math.abs(A.ein(z) - s) < 1e-4, `Ein(${z}) ${A.ein(z)} against ${s}`);
  }
  // The analytic rim, summed over the pixels across the limb, keeps the same light whatever a pixel spans (no bloat, no loss).
  const total = (p) => { let s = 0; for (let hc = -3 * p + p / 7; hc < u.top + 3 * p; hc += p) s += A.rimAnalytic(u, lut, hc, p, 1, 0)[1] * p; return s; };
  const ref = total(0.0005);
  for (const p of [0.002, 0.01, 0.05, 0.3]) assert.ok(Math.abs(total(p) - ref) < 0.03 * ref, `pixel ${p}: ${total(p)} against ${ref}`);
  // Close up, it is the profile itself: as bright as the march to within the illustrative model's spread.
  const an = A.rimAnalytic(u, lut, 15 / 6378.1366, 1e-6, 1, 0), mr = rim(15, noon);
  assert.ok(an[1] > 0.5 * mr[1] && an[1] < 2 * mr[1], `analytic ${an} against marched ${mr}`);
});

await test('atmosphere: the ground\'s haze keeps the map where the eye looks straight down and thickens toward the limb; the governor halves the steps, then drops the haze (never the rim); the rim turns analytic below 48 px; the card calls it computed lighting', async () => {
  const A = await import('../js/universe/atmosphere.js');
  const { BUDGETS, TIERS } = await import('../js/universe/tiers.js');
  const tDown = [0.95, 0.88, 0.78];
  const g = [0.1, 0.2, 0.3];
  assert.deepEqual(A.groundHaze(g, { light: [0.05, 0.06, 0.1], trans: tDown }, tDown), g, 'straight down: the map as it is');
  const slant = A.groundHaze(g, { light: [0.1, 0.15, 0.3], trans: [0.5, 0.3, 0.1] }, tDown);
  assert.ok(slant[2] > g[2] && slant[0] < g[0] + 0.1, `toward the limb: dimmer ground, more blue haze: ${slant}`);
  const grazing = A.groundHaze(g, { light: [0.2, 0.3, 0.4], trans: [0, 0, 0] }, tDown);
  assert.deepEqual(grazing, [0.2, 0.3, 0.4], 'at the limb: the haze alone');
  assert.deepEqual(TIERS.map((t) => BUDGETS[t].atmosphereSteps), [8, 12, 16]);
  assert.deepEqual(A.atmosphereLevel('desktop', 1), { steps: 16, haze: true });
  assert.deepEqual(A.atmosphereLevel('phone', 1), { steps: 8, haze: true });
  assert.deepEqual(A.atmosphereLevel('desktop', 1.15), { steps: 8, haze: true });
  assert.deepEqual(A.atmosphereLevel('phone', 1.4), { steps: 4, haze: false });
  assert.deepEqual([A.analyticShare(100), A.analyticShare(72), A.analyticShare(60), A.analyticShare(48), A.analyticShare(3)], [0, 0, 0.5, 1, 1]);
  assert.equal(A.atmosphereCardNote('earth', { hazeDropped: false, realOnly: false }),
    'Atmosphere: computed lighting (single scattering of sunlight), not data: the scattering by air is worked out from its standard refractive index (physics); the haze and the ozone layer are a typical clear day, illustrative.');
  assert.match(A.atmosphereCardNote('mars', { hazeDropped: false, realOnly: false }), /^Atmosphere: computed lighting .*chosen by eye \(illustrative: not measured\)\.$/);
  assert.match(A.atmosphereCardNote('earth', { hazeDropped: true, realOnly: true }), / Kept under Real data only: it is lighting, not data\. The haze on the ground is set aside for now to keep the frame rate \(the rim stays/);
  assert.equal(A.atmosphereCardNote('moon', { hazeDropped: false, realOnly: false }), null);
  assert.equal(A.atmosphereCardNote('titan', { hazeDropped: false, realOnly: false }), null, 'Titan\'s haze is listed, not drawn (BODIES-PLAN 13 drew the giants\')');
  A.setAtmospheresEnabled(false);
  assert.equal(A.atmosphereOf('earth'), null, 'the debug lever turns every atmosphere off');
  A.setAtmospheresEnabled(true);
  assert.ok(A.atmosphereOf('earth'));
});

await test('atmosphere: the layer gives Earth\'s globe its air (LUT on unit 8, Sun and eye in the body frame), not the Moon\'s; draws the rim in the blended pass (sky added, limb MAX close up; one coverage draw far away); the card says it; every globe program carries the seam for clouds', async () => {
  const { createBodiesLayer } = await import('../js/universe/layers/bodies.js');
  const SH = await import('../js/universe/shaders/bodies.js');
  const AS = await import('../js/universe/shaders/atmosphere.js');
  const A = await import('../js/universe/atmosphere.js');
  const noop = () => {};
  /** @type {Record<string, any>} */ let set = {};
  /** @type {any[]} */ let draws = [];
  let current = '', equation = 'add';
  const gl = new Proxy({}, { get: (t, k) => (k === 'MAX' ? 'max' : k === 'FUNC_ADD' ? 'add' : typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? 0 : k === 'isContextLost' ? () => false
    : k === 'useProgram' ? (h) => { current = h.name; } : k === 'blendEquation' ? (e) => { equation = e; }
      : k === 'drawElements' ? () => draws.push({ program: current, atmOn: set[`${current}.uAtmOn`]?.[0], limb: set[`${current}.uLimbMode`]?.[0], equation, lut: set[`${current}.uAtmLut`]?.[0] })
        : /^uniform/.test(String(k)) ? (loc, ...v) => { if (loc) set[loc] = v.length === 1 && ArrayLike(v[0]) ? [...v[0]] : v; } : noop) });
  function ArrayLike(x) { return x && typeof x === 'object' && typeof x.length === 'number'; }
  const renderer = /** @type {any} */ ({ gl, vertexArray: () => ({}), buffer: () => ({}), free: noop, texture: () => ({}), bindFrame: noop, bindLocal: noop,
    program: (vs, fs) => {
      const name = fs === SH.BODY_FRAGMENT ? 'body' : fs === AS.ATMOSPHERE_SHELL_FRAGMENT ? 'shell' : 'other';
      return { handle: { name }, attributes: {}, uniforms: new Proxy({}, { get: (t, k) => `${name}.${String(k)}` }) };
    } });
  const R = 6378137;
  const layer = /** @type {any} */ (createBodiesLayer({ tiles: { tier: 'desktop', gpu: fakeGpu(), fetchJson: async () => ({}), fetchImage: async () => ({}) } }));
  layer.init(renderer);
  layer.setState({ positionsM: { sun: [0, 1.5e11, 0], earth: [0, 0, 0], moon: [0, 0, 3.8e8] }, orbitsAu: {} });
  const frame = (dist) => {
    const FS = { eye: [dist, 0, 0], d: dist, forward: [-1, 0, 0], fy: 1 / Math.tan(0.35), cssW: 1000, cssH: 1000, dpr: 1, origins: { heliocentre: [0, 0, 0] } };
    layer.prepare(FS);
    set = {}; draws = [];
    layer.opaque(FS, { kind: 'opaque', depthOnly: false });
    const opaque = draws;
    draws = [];
    layer.lines(FS, { kind: 'lines' });
    return { opaque, lines: draws };
  };
  // Earth about 150 px in radius (the far globe, BODY_FRAGMENT); the Moon in view too.
  let f = frame(R * 18);
  const earthDraw = f.opaque.filter((d) => d.program === 'body' && d.atmOn === 1);
  assert.equal(earthDraw.length, 1, `one globe with air: ${JSON.stringify(f.opaque)}`);
  assert.ok(f.opaque.some((d) => d.program === 'body' && d.atmOn === 0), 'bodies without air: uAtmOn 0');
  assert.equal(earthDraw[0].lut, 8);
  assert.deepEqual(set['body.uSunBody'].map((v) => Math.round(v * 100) / 100 + 0), [0, 1, 0], 'the Sun in the body frame');
  const st = layer.stats().atmosphere;
  assert.deepEqual(st.luts, ['earth'], 'a LUT is made for Earth only (the Moon has none; Mars and Venus were not in view)');
  assert.equal(st.rims.length, 1);
  assert.ok(st.rims[0].id === 'earth' && st.rims[0].analytic === 0 && st.steps === 16 && st.haze);
  assert.deepEqual(f.lines.map((d) => [d.program, d.limb, d.equation]), [['shell', 1, 'add'], ['shell', 2, 'max']], 'close: the sky\'s pixels added, the limb\'s MAX');
  assert.ok(layer.stats().bytes >= A.LUT_W * A.LUT_H * 8);
  // Far (about 5 px): one draw, coverage.
  f = frame(R * 550);
  assert.deepEqual(f.lines.map((d) => [d.program, d.limb, d.equation]), [['shell', 0, 'add']]);
  assert.equal(layer.stats().atmosphere.rims[0].analytic, 1);
  // Too small: no rim.
  f = frame(R * 1e5);
  assert.equal(f.lines.length, 0);
  // The card: the air, said to be computed lighting; kept under Real data only; the haze set aside under pressure.
  assert.match(layer.cardNote('earth'), /^Atmosphere: computed lighting \(single scattering of sunlight\), not data: /);
  layer.setRealOnly(true);
  assert.match(layer.cardNote('earth'), /Kept under Real data only: it is lighting, not data\./);
  layer.setGovernorScale(1.4);
  assert.match(layer.cardNote('earth'), /The haze on the ground is set aside/);
  f = frame(R * 18);
  assert.equal(set['body.uAtmHaze'][0], 0, 'the ground haze dropped');
  assert.deepEqual(f.lines.map((d) => d.program), ['shell', 'shell'], 'the rim stays');
  assert.equal(layer.cardNote('moon'), null);
  assert.match(layer.cardNote('mars'), /illustrative: not measured/);
  layer.dispose();
  // Every globe program carries the air, the glint goes through it, and the clouds' seam is marked before the haze.
  for (const src of [SH.TILE_FRAGMENT, SH.TILE_RELIEF_FRAGMENT, SH.TILE_EARTHX_FRAGMENT, SH.tileFragment({ relief: true, earthx: true })]) {
    assert.ok(/atmSunlight\(pS, uSunBody\)/.test(src) && /colour = atmAerial\(colour, pS, uEyeBody \* inv, uSunBody\);/.test(src));
    assert.ok(src.indexOf('Clouds and their shadows') < src.indexOf('colour = atmAerial('), 'the seam is before the haze');
  }
  assert.match(SH.TILE_EARTHX_FRAGMENT, /GLINT_SUN \* sunTint/);
  assert.ok(/lit = atmAerial\(lit, pS, uEyeBody \* inv, uSunBody\);/.test(SH.BODY_FRAGMENT));
  assert.ok(AS.ATMOSPHERE_CHUNK.includes(`(x * ${A.LUT_W - 1}.0 + 0.5) / ${A.LUT_W}.0`));
});

// ------------------------------------------ live check: crash report ---

await test('live check: the crash report is built from recorded events alone (synthetic crash)', async () => {
  const lc = await import('./live-check.mjs');   // main() runs only when the file is the program
  const sample = (t, extra = {}) => ({ t, kind: 'sample', ready: 'complete', vis: 'visible', shell: 'v156', controlled: false, sw: 'installing:installing', caches: [], universe: false, webglLost: 0, workers: 0, heapMB: null, resources: 10, sky: true, memory: { rssMB: { WebKitWebProcess: 400, WebKitNetworkProcess: 50 }, availableMB: 3000 }, ...extra });
  // Out of order on purpose: requestfinished is recorded after its awaits.
  const events = [
    { t: 0, kind: 'step', name: 'first visit: loading the page' },
    { t: 5, kind: 'req', id: 1, path: '/', type: 'document', by: 'page' },
    { t: 40, kind: 'req', id: 2, path: '/js/vendor/aladin/aladin.js', type: 'script', by: 'page' },
    { t: 30, kind: 'reqend', id: 1, status: 200, bytes: 9000, ms: 25, worker: false },
    { t: 900, kind: 'reqend', id: 2, status: 200, bytes: 2391663, ms: 860, worker: false },
    { t: 950, kind: 'req', id: 3, path: 'alasky.cds.unistra.fr/DSS/Norder3/Dir0/Npix1.jpg', type: 'image', by: 'page' },
    { t: 1200, kind: 'reqfail', id: 3, error: 'net::ERR_FAILED' },
    { t: 1300, kind: 'req', id: 4, path: '/data/constellation_zones.json', type: 'fetch', by: 'page' },
    { t: 1350, kind: 'sw', what: 'register called' },
    { t: 1400, kind: 'sw', what: 'registered', text: 'https://x/Proj1/' },
    { t: 1401, kind: 'sw', what: 'installing', state: 'installing' },
    { t: 1500, kind: 'req', id: 5, path: '/css/style.css?v=dsa-shell-v156', type: 'fetch', by: 'worker' },
    { t: 1700, kind: 'reqend', id: 5, status: 200, bytes: 82117, ms: 150, worker: false },
    { t: 2000, kind: 'step', name: 'first visit: waiting for the worker' },
    sample(2000),
    { t: 2500, kind: 'console', level: 'warning', text: 'WebGL: context lost (synthetic)' },
    { t: 2600, kind: 'console', level: 'log', text: 'hello' },
    { t: 2700, kind: 'pageerror', text: 'TypeError: x is undefined' },
    { t: 3000, kind: 'worker', what: 'made', url: 'https://x/js/universe/decodeworker.js', alive: 1 },
    { t: 3100, kind: 'webgl', what: 'context lost on #cosmos-canvas' },
    { t: 3200, kind: 'visibility', state: 'visible' },
    { t: 4000, kind: 'sw', what: 'state', state: 'activated' },
    { t: 4001, kind: 'sw', what: 'controllerchange' },
    sample(4000, { controlled: true, sw: 'active:activated', heapMB: { used: 80, total: 100, limit: 4096 }, memory: { rssMB: { WebKitWebProcess: 900 }, availableMB: 2500 } }),
    sample(6000, { controlled: true, sw: 'active:activated', heapMB: { used: 60, total: 100, limit: 4096 }, workers: 1, webglLost: 1 }),
    { t: 27300, kind: 'crash', step: 'first visit: waiting for the worker' }
  ];
  const before = JSON.stringify(events);
  const r = lc.buildRunReport(events, { run: 2, runs: 5, engine: 'webkit', error: 'page.evaluate: Target crashed', endT: 27310 });
  assert.equal(JSON.stringify(events), before, 'the events are not changed');
  assert.deepEqual(JSON.stringify(lc.buildRunReport(events, { run: 2, runs: 5, engine: 'webkit', error: 'page.evaluate: Target crashed', endT: 27310 })), JSON.stringify(r), 'pure: same events, same report');
  assert.equal(r.outcome, 'crashed');
  assert.deepEqual(r.crash, { t: 27300, step: 'first visit: waiting for the worker' });
  assert.equal(r.requests.total, 5);
  assert.equal(r.requests.failed, 1);
  assert.equal(r.requests.pending, 1, 'the zones file never answered');
  assert.equal(r.requests.workerOwn, 1);
  assert.equal(r.requests.bytes, 9000 + 2391663 + 82117);
  assert.deepEqual(r.requests.byKind.script, { count: 1, bytes: 2391663, failed: 0 });
  assert.deepEqual(r.requests.byKind.image, { count: 1, bytes: 0, failed: 1 });
  assert.deepEqual(r.requests.byKind['worker:fetch'], { count: 1, bytes: 82117, failed: 0 });
  assert.deepEqual(r.console, { total: 2, errors: 0, warnings: 1 });
  assert.equal(r.pageErrors, 1);
  assert.equal(r.controlledAt, 4001, 'the controllerchange, not the sample');
  assert.deepEqual(r.workers, { made: 1, ended: 0 });
  assert.equal(r.webglLost, 1);
  assert.equal(r.glLines.length, 2, 'the console line and the loss event both name WebGL');
  assert.deepEqual(r.memory, { peakHeapMB: 80, peakRssMB: 900, minAvailMB: 2500 });
  assert.equal(r.lastSample.t, 6000);
  assert.deepEqual(r.serviceWorker.map((s) => s.what), ['register called', 'registered', 'installing', 'state', 'controllerchange']);
  // The timeline: in time order, one line per event, request starts folded into their ends.
  const iAladin = r.timeline.findIndex((l) => l.includes('/js/vendor/aladin/aladin.js'));
  assert.match(r.timeline[iAladin], /^ {3}900 ms {2}<- 200 script \/js\/vendor\/aladin\/aladin\.js 2\.28 MB in 860 ms \[asked at 40\]$/);
  assert.ok(r.timeline.findIndex((l) => l.includes('STEP first visit: loading')) < iAladin);
  assert.ok(r.timeline.some((l) => /<- 200 worker-own fetch \/css\/style\.css\?v=dsa-shell-v156 80\.2 KB/.test(l)));
  assert.ok(r.timeline.some((l) => /x {2}image alasky\.cds\.unistra\.fr\S+ net::ERR_FAILED/.test(l)));
  assert.ok(r.timeline.some((l) => /^ 27300 ms {2}!! PAGE CRASHED during "first visit: waiting for the worker"$/.test(l)));
  assert.ok(r.timeline.at(-1).includes('still unanswered at the end: fetch /data/constellation_zones.json'));
  assert.ok(r.timeline.some((l) => /sample .*controlled=yes sw=active:activated .*heap=80\/4096 MB .*rssMB=WebKitWebProcess:900 availMB=2500/.test(l)));
  // The log: a headed report with the crash, the sums per kind, the last state and the timeline.
  const lines = lc.reportLines(r);
  assert.match(lines[0], /^==== CRASH REPORT: run 2\/5 \(webkit\): page crashed at 27\.3 s after navigation during "first visit: waiting for the worker"$/);
  assert.ok(lines.some((l) => /bytes per kind \(count\/bytes\): script 1\/2\.28 MB, worker:fetch 1\/80\.2 KB, document 1\/8\.8 KB, image 1\/0 B\/1 failed, fetch 1\/0 B/.test(l)));
  assert.ok(lines.some((l) => /last state read: 6000 ms ready=complete .*workers=1/.test(l)));
  assert.ok(lines.some((l) => /Workers made 1, ended 0; WebGL contexts lost 1/.test(l)));
  assert.equal(lines.at(-1), '==== END OF REPORT (run 2/5 (webkit))');
  assert.ok(lines.length > r.timeline.length + 10);
  // A long timeline keeps its last lines and says so.
  const capped = lc.reportLines(r, { maxTimeline: 3 });
  assert.ok(capped.some((l) => l.includes(`(${r.timeline.length - 3} earlier lines left out here`)));
  // No crash event, only Playwright's error text: still a crash, at the end, in the step then running.
  const r2 = lc.buildRunReport(events.filter((e) => e.kind !== 'crash'), { error: 'page.goto: Navigation failed because page crashed!', endT: 9000 });
  assert.equal(r2.outcome, 'crashed');
  assert.deepEqual(r2.crash, { t: 9000, step: 'first visit: waiting for the worker', fromError: true });
});

await test('live check: a failed step gives a full report, a passing run one line', async () => {
  const lc = await import('./live-check.mjs');
  const events = [
    { t: 0, kind: 'step', name: 'first visit: loading the page' },
    { t: 1, kind: 'req', id: 1, path: '/', type: 'document', by: 'page' },
    { t: 20, kind: 'reqend', id: 1, status: 200, bytes: 2048, ms: 19, worker: false },
    { t: 3000, kind: 'step', name: 'first visit: settling' }
  ];
  const fail = lc.buildRunReport(events, { run: 1, runs: 1, engine: 'chromium', error: 'forced failure (LIVE_CHECK_FAIL_AT=settling) at step "first visit: settling"', endT: 3001 });
  assert.equal(fail.outcome, 'failed');
  assert.equal(fail.crash, null);
  assert.equal(fail.step, 'first visit: settling');
  const fl = lc.reportLines(fail);
  assert.match(fl[0], /^==== FAILURE REPORT: run 1\/1 \(chromium\): failed during "first visit: settling": forced failure/);
  assert.ok(fl.some((l) => l.includes('-- timeline (ms since navigation, 3 lines)')));
  assert.ok(fl.some((l) => /^ {6}20 ms {2}<- 200 document \/ 2\.0 KB in 19 ms \[asked at 1\]$/.test(l)));
  assert.ok(fl.some((l) => l.includes('last state read: none')));
  const ok = lc.buildRunReport(events, { run: 3, runs: 4, engine: 'webkit', endT: 41000 });
  assert.equal(ok.outcome, 'passed');
  const ol = lc.reportLines(ok);
  assert.equal(ol.length, 1);
  assert.match(ol[0], /^run 3\/4 \(webkit\): PASSED in 41\.0 s; controlled never; 1 requests 2\.0 KB; console errors 0, page errors 0, failed requests 0; peak heap n\/a MB, peak rss n\/a MB$/);
  assert.match(lc.reportLines(ok, { full: true })[0], /^==== REPORT: run 3\/4 \(webkit\): passed$/);
  assert.equal(lc.fmtBytes(-1), '? B');
  assert.equal(lc.fmtBytes(1023), '1023 B');
  // Empty: no events at all (the page never got as far as a step).
  assert.equal(lc.buildRunReport([], { error: 'browserType.launch: failed' }).outcome, 'failed');
});

// ---------------------------------------------------------------- Earth's clouds (BODIES-PLAN item 9)
// bodystream.js (clouds in EXTRA_CHANNELS, selectChannel, setExtras by channel), layers/bodies.js (snapshotTimeMs,
// cloudDriftRad, cloudsCardNote, the cloud shell and its shadows in the blended pass, the governor's two steps),
// shaders/bodies.js (cloudShade, cloudShadowOffsetKm, cloudShadowDepth and their GLSL), bodies.js EARTH_CLOUDS, and the
// Earth tile fixture's clouds channel (make_clouds.py).
/** An index with colour 0..top and a clouds channel 0..cTop dated `date`. */
function cloudsIndex(body, top, cTop, date = '2002-07-15', extra = {}) {
  const j = fullIndex(body, top), a = fullIndex(body, cTop).channels.color;
  j.channels.clouds = { ...a, extension: 'png', date, source: { title: 'clouds.jpg', date, license: 'PD',
    credit: { text: 'Clouds: NASA Blue Marble cloud mosaic.' }, accuracy: 'One moment, not live.' }, ...extra };
  return j;
}

await test('clouds: the snapshot\'s date read from the index; the drift sways the layer east first at up to EARTH_CLOUDS.driftDegPerDay from that date with the app clock, never past driftMaxDeg, and stops under Real data only', async () => {
  const { snapshotTimeMs, cloudDriftRad, CLOUD_EPOCH_MS } = await import('../js/universe/layers/bodies.js');
  const { EARTH_CLOUDS } = await import('../js/universe/bodies.js');
  assert.equal(snapshotTimeMs('2002-07-15'), Date.UTC(2002, 6, 15, 12));
  assert.equal(snapshotTimeMs('2002-07'), Date.UTC(2002, 6, 1, 12));
  assert.equal(snapshotTimeMs('2002'), Date.UTC(2002, 0, 1, 12));
  for (const bad of ['test', 'July 2002', '2002-13', '2002-7-1', null, undefined, 2002]) assert.equal(snapshotTimeMs(bad), null, String(bad));
  assert.equal(CLOUD_EPOCH_MS, Date.UTC(2000, 0, 1, 12));
  assert.equal(EARTH_CLOUDS.driftDegPerDay, 6);
  assert.equal(EARTH_CLOUDS.driftMaxDeg, 2);
  const t0 = snapshotTimeMs('2025-03-20'), day = 86400000, deg = (r) => r * 180 / Math.PI;
  assert.equal(cloudDriftRad(t0, t0, false), 0, 'at its date the snapshot is where it was taken');
  // 2 sin(3 x days) degrees: east first at 6 degrees a day, a quarter swing (pi / 6 days) at 2 degrees east.
  near(deg(cloudDriftRad(t0 + 0.25 * day, t0, false)), 2 * Math.sin(0.75), 1e-9);
  near(deg(cloudDriftRad(t0 + Math.PI / 6 * day, t0, false)), 2, 1e-9, 'a quarter swing: 2 degrees east');
  near(deg(cloudDriftRad(t0 + Math.PI / 2 * day, t0, false)), -2, 1e-9, 'three quarters: 2 degrees west');
  near(deg(cloudDriftRad(t0 - 0.25 * day, t0, false)), -2 * Math.sin(0.75), 1e-9, 'before its date: west of it');
  near((deg(cloudDriftRad(t0 + 1e-3 * day, t0, false)) - 0) / 1e-3, 6, 1e-4, 'at the snapshot it moves east at 6 degrees a day');
  // Years after the snapshot the angle stays exact and bounded.
  near(deg(cloudDriftRad(t0 + (Math.PI / 6 + 2 * Math.PI / 3 * 1000) * day, t0, false)), 2, 1e-6, '1000 swings on: still 2 degrees');
  for (let k = 0; k < 2000; k++) assert.ok(Math.abs(deg(cloudDriftRad(t0 + k * 0.37 * day, t0, false))) <= 2 + 1e-12);
  const r = cloudDriftRad(Date.UTC(2026, 11, 5), snapshotTimeMs('2002-07-15'), false);
  assert.ok(Math.abs(r) <= 2 * Math.PI / 180);
  // Real data only: no drift at any time.
  for (const t of [t0, t0 + day, t0 + 400 * day]) assert.equal(cloudDriftRad(t, t0, true), 0);
  assert.equal(cloudDriftRad(NaN, t0, false), 0, 'no clock, no drift');
});

await test('clouds: the light on a cloud top (white by day, reddened as the Sun sets for it, dark at night like the ground), the shadow\'s offset away from the Sun and its depth; the GLSL carries the same numbers', async () => {
  const SH = await import('../js/universe/shaders/bodies.js');
  const { EARTH_CLOUDS } = await import('../js/universe/bodies.js');
  const { cloudShade, cloudShadowOffsetKm, cloudShadowDepth, CLOUD_SUNSET_MU0, CLOUD_SHADOW_MIN_MU0, NIGHT_LIGHT } = SH;
  const noon = cloudShade(1);
  assert.deepEqual(noon.map((v) => Math.round(v * 1e6) / 1e6), [1, 1, 1], 'overhead Sun: white');
  const low = cloudShade(Math.sin(3 * Math.PI / 180));
  assert.ok(low[0] > 1.4 * low[2] && low[0] > low[1] && low[0] < 0.2, `a low Sun: dim and warm: ${low}`);
  // The Sun sets for a cloud 8 km up about 2.9 degrees after it sets for the ground: lit a little past the ground's terminator.
  near(Math.asin(-CLOUD_SUNSET_MU0) * 180 / Math.PI, Math.acos(6371 / (6371 + EARTH_CLOUDS.heightKm)) * 180 / Math.PI, 1e-9);
  assert.ok(cloudShade(-0.02)[0] > NIGHT_LIGHT * 1.05, 'still sunlit just past the ground\'s terminator');
  const night = cloudShade(-0.3);
  assert.deepEqual(night.map((v) => +v.toFixed(6)), EARTH_CLOUDS.twilight.map((t) => +(t * NIGHT_LIGHT).toFixed(6)), 'night: a trace of light, no more than the ground');
  // Brighter as the Sun rises.
  let prev = -1;
  for (let mu = -0.2; mu <= 1; mu += 0.05) { const l = cloudShade(mu)[1]; assert.ok(l >= prev, `monotonic at ${mu}`); prev = l; }
  // Shadow: heightKm / sin(elevation) away, capped where the Sun is about 3 degrees up; full depth once it is high, none at the horizon.
  near(cloudShadowOffsetKm(1), EARTH_CLOUDS.heightKm, 1e-12);
  near(cloudShadowOffsetKm(Math.sin(10 * Math.PI / 180)), 46.07, 0.01);
  near(cloudShadowOffsetKm(0.01), EARTH_CLOUDS.heightKm / CLOUD_SHADOW_MIN_MU0, 1e-9);
  near(cloudShadowDepth(1, 0.5), EARTH_CLOUDS.shadow, 1e-12);
  near(cloudShadowDepth(0.5, 0.5), EARTH_CLOUDS.shadow / 2, 1e-12);
  assert.equal(cloudShadowDepth(1, 0), 0);
  assert.equal(cloudShadowDepth(1, -0.3), 0, 'no shadow on the night side');
  const V = SH.CLOUD_VERTEX, F = SH.CLOUD_FRAGMENT;
  assert.ok(V.includes('uniform float uShadow;') && V.includes(`uHeight / max(mu0, ${CLOUD_SHADOW_MIN_MU0})`) && V.includes('uniform mat3 uBodyRot;'));
  assert.ok(F.includes(`const float SUNSET_MU0 = ${+CLOUD_SUNSET_MU0.toFixed(6)};`) && F.includes(`c * ${EARTH_CLOUDS.shadow} * smoothstep(0.0, ${SH.CLOUD_SHADOW_FADE_MU0}`));
  assert.ok(F.includes('outColour = vec4(col, c);') && F.includes('atmAerial(cloudShade(vMu0)'), 'the cover is the opacity');
  // The tiled globe's programs are unchanged by the clouds (drawn on their own).
  assert.ok(!SH.TILE_EARTHX_FRAGMENT.includes('uShadow') && !SH.TILE_FRAGMENT.includes('uShadow'));   // the ground programs draw no clouds (only a comment names them)
});

await test('clouds: they stream behind the colour through the generic data path; their tiles are chosen in the cloud layer\'s own frame (selectChannel); setExtras by channel keeps them while relief and earthx are dropped', async () => {
  let t = 0;
  /** @type {string[]} */ const fetched = [];
  const s = BS.createTileStream({ tier: 'desktop', gpu: fakeGpu(), now: () => t, fetchJson: async () => cloudsIndex('earth', 2, 1),
    fetchImage: async (url, signal, kind) => { fetched.push(`${kind} ${url}`); return {}; } });
  s.setSources([{ body: 'earth', url: 'T/earth/index.json', sha256: '0'.repeat(64) }]);
  s.activate('earth');
  await settle();
  assert.ok(s.hasChannel('earth', 'clouds') && !s.hasChannel('earth', 'earthx'));
  assert.equal(s.channelInfo('earth', 'clouds').maxLevel, 1);
  assert.equal(s.channelJson('earth', 'clouds').date, '2002-07-15');
  const R = 6378137;
  const params = { radius: R, eye: [1.3 * R, 0, 0], forward: [-1, 0, 0], fovY: 0.8, aspect: 1, viewportPx: 1000 };
  // Close in, the colour wants level 2 while the cloud layer stops at its finest level, 1; both lists stay valid together.
  const col = s.select('earth', params);
  const colMax = Math.max(...col.level.subarray(0, col.count));
  const cl = s.selectChannel('earth', 'clouds', params);
  const clLevels = [...cl.level.subarray(0, cl.count)];
  assert.ok(colMax === 2 && Math.max(...clLevels) === 1 && cl.count > 0, `colour to 2, clouds to 1: ${colMax} ${clLevels}`);
  assert.equal(Math.max(...col.level.subarray(0, col.count)), 2, 'the colour list is not overwritten by the clouds\' selection');
  // The cloud layer's own frame: turned 90 degrees, it selects around a different face.
  const turned = s.selectChannel('earth', 'clouds', { ...params, eye: [0, -1.3 * R, 0], forward: [0, 1, 0] });
  assert.ok([...turned.face.subarray(0, turned.count)].includes(3) && !clLevels.includes(undefined));
  s.selectChannel('earth', 'clouds', params);   // the list is the selector's own, reused: back to the first view
  assert.ok(!([...cl.face.subarray(0, cl.count)].includes(3)));
  for (let i = 0; i < 10; i++) {
    s.beginFrame();
    for (let k = 0; k < cl.count; k++) s.resolveExtra('clouds', 'earth', cl.level[k], cl.face[k], cl.x[k], cl.y[k], k);
    s.endFrame();
    await settle();
    t += 1000;
  }
  assert.ok(fetched.some((f) => /^data T\/earth\/clouds\/1\/0\//.test(f)) && fetched.every((f) => /^(data|colour) /.test(f)) &&
    fetched.filter((f) => /clouds/.test(f)).every((f) => f.startsWith('data ')), `clouds decoded as data: ${fetched.slice(0, 4)}`);
  assert.ok(!fetched.some((f) => /clouds\/2\//.test(f)), 'no clouds level the index does not hold');
  assert.ok(s.stats().extras.clouds > 0);
  // The governor's first step: relief and earthx off, clouds kept.
  s.setExtras(false, ['aux', 'earthx']);
  assert.deepEqual([s.extrasOn('clouds'), s.extrasOn('earthx'), s.extrasOn(), s.auxOn()], [true, false, false, false]);
  assert.ok(s.stats().extras.clouds > 0, 'cloud slots kept');
  s.beginFrame();
  const kept = s.resolveExtra('clouds', 'earth', cl.level[0], cl.face[0], cl.x[0], cl.y[0], 0);
  s.endFrame();
  assert.ok(kept.src >= 0);
  // The second step: clouds off too, their slots freed, nothing resolved.
  s.setExtras(false, ['clouds']);
  assert.deepEqual([s.stats().extras.clouds, s.stats().extrasOff.sort()], [0, ['aux', 'clouds', 'earthx']]);
  s.beginFrame();
  assert.equal(s.resolveExtra('clouds', 'earth', cl.level[0], cl.face[0], cl.x[0], cl.y[0], 0).src, -1);
  s.endFrame();
  s.setExtras(true);
  assert.ok(s.extrasOn() && s.extrasOn('clouds'));
  s.dispose();
});

await test('clouds: the layer draws them in the blended pass, shadows first then the lit shell, turned by the drift (cloud frame -> world); Real data only stops the drift; the governor drops shadows, then clouds; the card names the snapshot, its date and credit, and flags the motion', async () => {
  const { createBodiesLayer, cloudsCardNote, RELIEF_DROP_SCALE, CLOUD_DROP_SCALE, snapshotTimeMs } = await import('../js/universe/layers/bodies.js');
  const SH = await import('../js/universe/shaders/bodies.js');
  const noop = () => {};
  /** @type {string[]} */ let used = [];
  /** @type {Record<string, any>} */ let set = {};
  /** @type {number[]} */ let shadowDraws = [];
  let lastShadow = -1;
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? 0 : k === 'isContextLost' ? () => false
    : k === 'useProgram' ? (h) => used.push(h.name) : k === 'drawElements' ? () => { if (used.at(-1) === 'clouds') shadowDraws.push(lastShadow); }
      : /^uniform/.test(String(k)) ? (loc, ...v) => { if (loc) { set[loc] = v; if (loc === 'clouds.uShadow') lastShadow = v[0]; } } : noop) });
  const renderer = /** @type {any} */ ({ gl, vertexArray: () => ({}), buffer: () => ({}), free: noop, texture: () => ({}), bindFrame: noop, bindLocal: noop,
    program: (vs, fs) => {
      const name = fs === SH.CLOUD_FRAGMENT ? 'clouds' : fs === SH.TILE_FRAGMENT ? 'tile' : 'other';
      return { handle: { name }, attributes: {}, uniforms: new Proxy({}, { get: (t, k) => `${name}.${String(k)}` }) };
    } });
  const R = 6378137, DAY = 86400000;
  const t0 = snapshotTimeMs('2002-07-15');
  const FS = { eye: [2 * R, 0, 0], d: 2 * R, forward: [-1, 0, 0], fy: 1 / Math.tan(0.4), cssW: 1200, cssH: 900, dpr: 1, time: t0 + DAY };
  const make = async (index) => {
    const layer = /** @type {any} */ (createBodiesLayer({ tiles: { tier: 'desktop', gpu: fakeGpu(), fetchJson: async () => index, fetchImage: async () => ({}) } }));
    layer.init(renderer);
    layer.setTileSources([{ body: 'earth', url: 'T/earth/index.json', sha256: '0'.repeat(64), simulated: false, license: 'PD', credits: ['NASA'] }]);
    layer.setState({ positionsM: { sun: [0, 1.5e11, 0], earth: [0, 0, 0], moon: [3.8e8, 0, 0] }, orbitsAu: {} });
    for (let i = 0; i < 20; i++) { layer.prepare(FS); await settle(); }
    return layer;
  };
  const draw = (layer, fs = FS) => {
    layer.prepare(fs);
    used = []; set = {}; shadowDraws = [];
    layer.opaque(fs, { kind: 'opaque', depthOnly: false });
    layer.lines(fs, { kind: 'lines' });
  };
  // No clouds channel: nothing of this; Earth as before.
  let layer = await make(fullIndex('earth', 1));
  draw(layer);
  assert.ok(used.includes('tile') && !used.includes('clouds'), `no clouds: ${used}`);
  assert.equal(layer.tiles().frame.clouds, 0);
  assert.doesNotMatch(layer.cardNote('earth'), /Clouds/);
  layer.dispose();
  // With clouds: the ground by its own program, then in the blended pass the shadows (uShadow 1), then the clouds (uShadow 0).
  layer = await make(cloudsIndex('earth', 1, 1));
  draw(layer);
  assert.ok(used.includes('tile') && used.lastIndexOf('clouds') > used.indexOf('tile'), `the ground, then the clouds (the air's rim after them): ${used}`);
  const fr = layer.tiles().frame;
  assert.ok(fr.clouds > 0 && fr.cloudsOwn === fr.clouds && fr.cloudShadows === true, JSON.stringify(fr));
  const n = shadowDraws.length / 2;
  assert.ok(n > 0 && shadowDraws.slice(0, n).every((v) => v === 1) && shadowDraws.slice(n).every((v) => v === 0), `shadows first: ${shadowDraws}`);
  // One day after the snapshot: turned 2 sin(3) degrees east (the sway). Earth's frame here is the world's: uBodyRot is Rz(that).
  const d1 = 2 * Math.sin(3);
  near(fr.cloudDriftDeg, d1, 1e-9);
  const c6 = Math.cos(d1 * Math.PI / 180), s6 = Math.sin(d1 * Math.PI / 180);
  assert.deepEqual(set['clouds.uBodyRot'][1].map((v) => Math.round(v * 1e9) / 1e9), [c6, s6, 0, -s6, c6, 0, 0, 0, 1].map((v) => Math.round(v * 1e9) / 1e9));
  // The Sun (along world +y) in the cloud frame: turned back by the drift.
  assert.deepEqual(set['clouds.uSunCloud'].map((v) => Math.round(v * 1e6) / 1e6), [s6, c6, 0].map((v) => Math.round(v * 1e6) / 1e6));
  near(set['clouds.uHeight'][0], 8 / 6378.137, 1e-9);
  assert.deepEqual([set['clouds.uSrc'], set['clouds.uUnder']], [[0], [1]]);
  // The card: the snapshot, its date, its credit, the motion flagged simulated, the height illustrative.
  let card = layer.cardNote('earth');
  assert.match(card, / Clouds: NASA Blue Marble cloud mosaic, one snapshot of 2002-07-15, not live\. Their slow drift \(the whole layer swaying east and west about Earth's axis with the app clock, at most 6 degrees a day and never more than 2 degrees from where the snapshot has them\) is simulated motion, not data\. Their shadows are computed for clouds taken to be 8 km high \(illustrative\), so they fall beside each cloud on the side away from the Sun\. One moment, not live\.$/);
  // Real data only: the drift stops (the snapshot at its real place); the clouds stay (they are data).
  layer.setRealOnly(true);
  draw(layer);
  assert.equal(layer.tiles().frame.cloudDriftDeg, 0);
  assert.deepEqual(set['clouds.uBodyRot'][1], [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  assert.ok(used.includes('clouds'), 'the clouds are drawn under Real data only');
  card = layer.cardNote('earth');
  assert.match(card, /Real data only: they do not move; the snapshot is shown where it was taken\./);
  assert.doesNotMatch(card, /simulated motion/);
  layer.setRealOnly(false);
  // Ten days on: 2 sin(30) degrees (no longer 60: the sway stays within 2 degrees of the snapshot's place).
  draw(layer, { ...FS, time: t0 + 10 * DAY });
  near(layer.tiles().frame.cloudDriftDeg, 2 * Math.sin(30), 1e-9);
  // The governor, first step: shadows go (with relief and earthx), the clouds stay.
  layer.setGovernorScale(RELIEF_DROP_SCALE + 0.1);
  draw(layer);
  assert.ok(used.includes('clouds') && shadowDraws.length > 0 && shadowDraws.every((v) => v === 0), `no shadow draw: ${shadowDraws}`);
  assert.ok(layer.tiles().frame.cloudShadows === false && layer.tiles().extras.clouds > 0);
  assert.match(layer.cardNote('earth'), /Their shadows are set aside for now to keep the frame rate\./);
  // Second step: the clouds go too, their slots freed; the colour stays.
  layer.setGovernorScale(CLOUD_DROP_SCALE + 0.1);
  draw(layer);
  assert.ok(!used.includes('clouds') && layer.tiles().extras.clouds === 0 && layer.tiles().frame.clouds === 0);
  assert.ok(layer.tiles().frame.own + layer.tiles().frame.ancestor === layer.tiles().frame.patches);
  assert.match(layer.cardNote('earth'), /Clouds: .* Set aside for now to keep the frame rate \(they return when the device keeps up\)\./);
  layer.setGovernorScale(1);
  for (let i = 0; i < 10; i++) { layer.prepare(FS); await settle(); }
  draw(layer);
  assert.ok(used.includes('clouds') && layer.tiles().frame.cloudShadows, 'back at full scale: clouds and shadows again');
  layer.dispose();
  // An index without a readable date: the card says so (to verify), and the drift counts from J2000.
  assert.match(cloudsCardNote({ source: { title: 'k.png', license: 'test picture' }, date: 'test' }, { realOnly: false, shadows: true, dropped: false }),
    /^Clouds: k\.png \(test picture\), one snapshot of an unstated date \(to verify\), not live\. /);
});

await test('clouds: the Earth tile fixture (make_clouds.py) lists clouds beside the colour and earthx: grey PNG data tiles, levels 0 and 1, a stated (made-up) date and the test licence; its meta entry names it', async () => {
  const { createHash } = await import('node:crypto');
  const { snapshotTimeMs } = await import('../js/universe/layers/bodies.js');
  const entry = JSON.parse(readFileSync(new URL('./fixtures/universe-tiles/meta-tiles.json', import.meta.url), 'utf8')).tiles[0];
  const bytes = readFileSync(new URL('./fixtures/universe-tiles/earth/index.json', import.meta.url));
  assert.equal(entry.sha256, createHash('sha256').update(bytes).digest('hex'));
  const json = JSON.parse(bytes.toString('utf8'));
  const idx = BT.parseIndex(json);
  assert.deepEqual([idx.maxLevel('color'), idx.maxLevel('earthx'), idx.maxLevel('clouds'), idx.extension('clouds')], [1, 1, 1, 'png']);
  const c = json.channels.clouds;
  assert.deepEqual([c.date, c.source.license, c.simulated_fraction, snapshotTimeMs(c.date)], ['2025-03-20', 'test picture', null, Date.UTC(2025, 2, 20, 12)]);
  assert.ok(/not a measured optical depth/.test(c.encoding) && c.cover_fraction > 0 && c.cover_fraction < 0.5);
  const files = readdirSync(new URL('./fixtures/universe-tiles/earth/clouds', import.meta.url), { recursive: true }).filter((f) => /\.png$/.test(String(f)));
  assert.equal(files.length, 30);
  // An 8-bit grey PNG (colour type 0), 256 x 256.
  const png = readFileSync(new URL('./fixtures/universe-tiles/earth/clouds/0/0/0_0.png', import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25]], [256, 256, 8, 0]);
  assert.equal(entry.count, 90, 'colour, earthx and clouds: 30 tiles each');
});

// ---------------------------------------------------------------- the living Sun (BODIES-PLAN item 14) ---

await test('sun: the limb law: a grey atmosphere (Eddington) seen through Eddington-Barbier: bolometric (2 + 3 mu) / 5 exactly, centre 6103 K and limb 4853 K from Teff 5772 K, darker and redder toward the limb; the table the shader reads interpolates it', async () => {
  const S = await import('../js/universe/sun.js');
  assert.equal(S.SUN_TEFF_K, 5772);
  assert.equal(S.SUN_RADIUS_KM, 695700);
  assert.ok(Math.abs(S.greyTemperature(1) - 6103) < 1 && Math.abs(S.greyTemperature(0) - 4853) < 1, `${S.greyTemperature(1)} ${S.greyTemperature(0)}`);
  assert.ok(Math.abs(S.greyTemperature(2 / 3) - 5772) < 1e-9, 'T = Teff at tau = 2/3');
  for (const mu of [0, 0.1, 0.25, 0.5, 0.8, 1]) {
    assert.ok(Math.abs((S.greyTemperature(mu) / S.greyTemperature(1)) ** 4 - S.eddingtonLaw(mu)) < 1e-12, 'Planck light integrated over wavelength (T^4) is the Eddington law');
  }
  assert.deepEqual([S.eddingtonLaw(1), S.eddingtonLaw(0)], [1, 0.4]);
  const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const c1 = S.limbRgb(1), c5 = S.limbRgb(0.5), c0 = S.limbRgb(0);
  assert.ok(Math.abs(Math.max(...c1) - S.DISC_PEAK) < 1e-12 && c1[0] === Math.max(...c1), 'the centre\'s red channel is the peak');
  assert.ok(luma(c5) < 0.8 * luma(c1) && luma(c0) < 0.45 * luma(c1), `darker toward the limb: ${luma(c1)} ${luma(c5)} ${luma(c0)}`);
  assert.ok(c0[2] / c0[0] < c5[2] / c5[0] && c5[2] / c5[0] < c1[2] / c1[0] - 0.05, 'redder toward the limb (blue falls faster)');
  // At 550 nm (the green channel's middle) the visible limb is darker than the bolometric law, as the Sun's is.
  assert.ok(c0[1] / c1[1] < S.eddingtonLaw(0), 'the visible limb is darker than the bolometric law');
  const table = S.limbTable();
  assert.equal(table.length, 3 * S.LIMB_TABLE_N);
  for (let i = 0; i < S.LIMB_TABLE_N - 1; i++) {
    const mu = (i + 0.5) / (S.LIMB_TABLE_N - 1), exact = S.limbRgb(mu);
    for (let c = 0; c < 3; c++) {
      const lerp = (table[3 * i + c] + table[3 * i + 3 + c]) / 2;
      assert.ok(Math.abs(lerp - exact[c]) < 0.004 * S.DISC_PEAK, `the table interpolates the law at mu ${mu}: ${lerp} against ${exact[c]}`);
    }
  }
  assert.equal(S.toDisplay(1), 1);
  assert.ok(Math.abs(S.toDisplay(0.5) - 0.5 ** (1 / 2.2)) < 1e-12);
});

await test('sun: colour from Planck light through the CIE 1931 functions: 6504 K near white, the disc\'s flux colour that of a 5772 K black body within 1%, warmer than the centre', async () => {
  const S = await import('../js/universe/sun.js');
  const n = (c) => { const m = Math.max(...c); return c.map((x) => x / m); };
  const white = n(S.blackbodyRgb(6504));
  assert.ok(white.every((x) => x > 0.93), `6504 K is near white in sRGB: ${white}`);
  const flux = S.discFluxRgb(), teff = n(S.blackbodyRgb(S.SUN_TEFF_K));
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(flux[c] - teff[c]) < 0.01, `the whole disc's light has the colour of ${S.SUN_TEFF_K} K: ${flux} against ${teff}`);
  const centre = n(S.limbRgb(1));
  assert.ok(centre[2] > flux[2], 'the centre is whiter than the whole disc');
  // The fit at its lobes' peaks: y-bar near 1 at 555-560 nm, x-bar's red lobe near 1.06 at 600 nm.
  assert.ok(Math.abs(S.cie1931(557)[1] - 1) < 0.01 && Math.abs(S.cie1931(600)[0] - 1.06) < 0.02);
});

await test('sun: sizes on screen: the computed disc fades in from 6 to 16 px (a far Sun is the old tint), the corona from 8 to 28 px (none on the Sun seen from Earth); granulation only once its cells nearest the eye span 2 px, faded per pixel', async () => {
  const S = await import('../js/universe/sun.js');
  assert.deepEqual([S.limbFade(1), S.limbFade(6), S.limbFade(11), S.limbFade(16), S.limbFade(1e4)], [0, 0, 0.5, 1, 1]);
  assert.deepEqual([S.coronaStrength(5), S.coronaStrength(8), S.coronaStrength(18), S.coronaStrength(28)], [0, 0, 0.5, 1]);
  assert.deepEqual([S.granulationFade(1), S.granulationFade(2), S.granulationFade(3.5), S.granulationFade(5), S.granulationFade(50)], [0, 0, 0.5, 1, 1]);
  // Cells of 1,000 km: 695.7 a radius. A whole Sun 380 px in radius (3.6 radii away): under a pixel. The closest approach
  // (1.15 radii, about 1,200 px in radius with a 40-degree view): the nearest cells span about 13 px.
  assert.ok(Math.abs(S.granuleCellPx(695.7) - 1) < 1e-9);
  assert.equal(S.granulationOn(380, 3.6), false);
  assert.ok(S.granulationOn(1194, 1.15) && Math.abs(S.granuleCellPx(1194, 1.15) - 13.16) < 0.05, `${S.granuleCellPx(1194, 1.15)}`);
  assert.equal(S.granulationOn(1300), false, 'a far eye: the disc\'s centre is what counts');
  assert.deepEqual([S.GRANULATION.cellKm, S.GRANULATION.lifetimeS], [1000, 480]);
  assert.ok(Math.abs(S.granuleTime(Date.UTC(2026, 11, 5) + 480000) - S.granuleTime(Date.UTC(2026, 11, 5)) - 1) < 1e-6, 'one lifetime in 8 minutes of app clock');
});

await test('sun: the granulation pattern (twin of the shader\'s): its stated mean and spread, so the drawn contrast is GRANULATION.rms; it moves continuously through each cell\'s lives (no jump)', async () => {
  const S = await import('../js/universe/sun.js');
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let s = 0, s2 = 0;
  const N = 6000;
  for (let i = 0; i < N; i++) {
    const z = 2 * rnd() - 1, ph = 2 * Math.PI * rnd(), r = Math.sqrt(1 - z * z);
    const v = S.granulationValue([r * Math.cos(ph), r * Math.sin(ph), z].map((x) => x * 695.7), 100 * rnd());
    s += v; s2 += v * v;
  }
  const mean = s / N, std = Math.sqrt(s2 / N - mean * mean);
  assert.ok(Math.abs(mean - S.GRANULATION.mean) < 0.02 && Math.abs(std - S.GRANULATION.std) < 0.02, `mean ${mean} std ${std}`);
  let worst = 0;
  for (let i = 0; i < 200; i++) {
    const q = [rnd() * 500, rnd() * 500, rnd() * 500], t = rnd() * 50;
    worst = Math.max(worst, Math.abs(S.granulationValue(q, t + 1e-4) - S.granulationValue(q, t)));
  }
  assert.ok(worst < 0.02, `continuous in time: ${worst}`);
  // The shader and its twin say the same formula.
  const SH = await import('../js/universe/shaders/sun.js');
  const src = SH.sunDiscFragment({ limbN: S.LIMB_TABLE_N, gamma: S.DISPLAY_GAMMA, granulation: S.GRANULATION, discFade: S.DISC_PICTURE_FADE });
  assert.ok(src.includes(`return (v - ${S.GRANULATION.mean}) / ${S.GRANULATION.std};`) && src.includes('float v = lane * (1.0 - 0.8 * d1 * d1) * (0.55 + 0.45 * life);'));
  assert.ok(src.includes(`uniform vec3 uLimb[${S.LIMB_TABLE_N}];`) && src.includes('if (disc < 0.0) discard;'));
});

await test('sun: the corona: the Baumbach law\'s terms, the line-of-sight tables (whole line 1, half 0.5), a far ray gives the law, a ray from inside it only the part in front of the eye (finite looking straight out), compressed for the screen and nothing beyond 4 radii', async () => {
  const S = await import('../js/universe/sun.js');
  assert.ok(Math.abs(S.coronaLaw(1) - (0.0532 + 1.425 + 2.565)) < 1e-12);
  assert.ok(Math.abs(S.coronaLaw(2) - (0.0532 * 2 ** -2.5 + 1.425 * 2 ** -7 + 2.565 * 2 ** -17)) < 1e-15);
  const t = S.coronaTables();
  assert.equal(t.a.length, 3 * S.CORONA.tableA);
  const mid = (S.CORONA.tableA - 1) / 2;
  for (let j = 0; j < 3; j++) {
    assert.ok(Math.abs(t.a[j] - 1) < 1e-4 && Math.abs(t.a[3 * mid + j] - 0.5) < 1e-4 && Math.abs(t.a[3 * (S.CORONA.tableA - 1) + j]) < 1e-6, 'from the whole line to none');
    assert.ok(Math.abs(t.b[j] - 0.5) < 1e-4, 'B at 0: half the line');
    const k = S.CORONA.terms[j][1], last = S.CORONA.tableB - 1;
    assert.ok(Math.abs(t.b[3 * last + j] / t.b[3 * (last - 1) + j] - 1) < 0.02, `B is continuous into its limit for r^-${k}`);
  }
  // A far eye along -x, rays passing b radii from the centre: the law itself (within the tables' interpolation).
  for (const b of [1.05, 1.5, 2, 3.5]) {
    const K = S.coronaRay([-1e4, b, 0], [1, 0, 0], t);
    assert.ok(Math.abs(K / S.coronaLaw(b) - 1) < 0.01, `far, b ${b}: ${K} against ${S.coronaLaw(b)}`);
  }
  assert.ok(Number.isNaN(S.coronaRay([-10, 0.5, 0], [1, 0, 0], t)), 'a ray that meets the Sun: the disc is drawn there');
  // The eye at 1.15 radii: tangent rays take about half the line, a ray straight out far less, finite.
  const e = [1.15, 0, 0];
  const tangent = S.coronaRay(e, [0, 1, 0], t), out = S.coronaRay(e, [1, 0, 0], t), slant = S.coronaRay(e, [Math.SQRT1_2, Math.SQRT1_2, 0], t);
  assert.ok(Math.abs(tangent / S.coronaLaw(1.15) - 0.5) < 0.01, `tangent: half the line: ${tangent / S.coronaLaw(1.15)}`);
  assert.ok(Number.isFinite(out) && out > 0 && out < slant && slant < tangent, `${out} < ${slant} < ${tangent}`);
  // The display: the peak at the limb, falling, nothing from 4 radii.
  const show = [1, 1.2, 1.6, 2, 3, 3.5, 3.99, 4, 5].map((b) => S.coronaDisplay(S.coronaLaw(b), b));
  assert.ok(Math.abs(show[0] - S.CORONA.peak) < 1e-12);
  for (let i = 1; i < show.length; i++) assert.ok(show[i] <= show[i - 1], `falls: ${show}`);
  assert.deepEqual(show.slice(-2), [0, 0]);
  assert.equal(S.CORONA.outerR, 4);
});

await test('sun: the simulated streamers: brighter along a tilted equatorial belt, darker over the poles, varying with longitude (so they turn with the Sun)', async () => {
  const S = await import('../js/universe/sun.js');
  const at = (latDeg, lonDeg) => { const a = latDeg * Math.PI / 180, o = lonDeg * Math.PI / 180; return [Math.cos(a) * Math.cos(o), Math.cos(a) * Math.sin(o), Math.sin(a)]; };
  const belt = [], pole = [];
  for (let lon = 0; lon < 360; lon += 10) { belt.push(S.streamerWeight(at(S.STREAMERS.tilt * 180 / Math.PI * Math.sin(lon * Math.PI / 180 + S.STREAMERS.phase), lon), 2)); pole.push(S.streamerWeight(at(80, lon), 2)); }
  assert.ok(Math.min(...belt) > Math.max(...pole), 'the belt outshines the poles');
  assert.ok(Math.max(...belt) > 3 * Math.min(...belt), 'helmets along the belt, not a smooth ring');
  assert.ok(S.streamerWeight(at(0, 30), 1.0) < S.streamerWeight(at(0, 30), 2), 'they grow out of the low corona');
});

await test('sun: levels: the governor drops the streamers, then the granulation\'s octaves, never the disc; phones draw one octave', async () => {
  const S = await import('../js/universe/sun.js');
  assert.deepEqual(S.sunLevel('desktop', 1), { streamers: true, octaves: 2 });
  assert.deepEqual(S.sunLevel('tablet', 1), { streamers: true, octaves: 2 });
  assert.deepEqual(S.sunLevel('phone', 1), { streamers: true, octaves: 1 });
  assert.deepEqual(S.sunLevel('desktop', 1.1), { streamers: false, octaves: 2 });
  assert.deepEqual(S.sunLevel('desktop', 1.3), { streamers: false, octaves: 1 });
  assert.deepEqual(S.sunLevel('phone', 1.3), { streamers: false, octaves: 1 });
  assert.deepEqual(S.sunLevel('desktop', 2), { streamers: false, octaves: 0 });
  assert.deepEqual(S.discTextureSize('phone', 4096, 4096), { w: 1024, h: 1024 });
  assert.deepEqual(S.discTextureSize('desktop', 4096, 4096), { w: 2048, h: 2048 });
  assert.deepEqual(S.discTextureSize('desktop', 512, 512), { w: 512, h: 512 });
});

await test('sun: the card: computed disc and corona; granulation and streamers flagged SIMULATED; no sunspot invented; Real data only says what is gone; a real picture is named with its date and credit; no "to verify" on it', async () => {
  const S = await import('../js/universe/sun.js');
  const plain = S.sunCardNote({ realOnly: false, disc: null });
  assert.match(plain, /^Disc: computed, not a picture: limb darkening from a model of the Sun's atmosphere, colour from its 5,772 K effective temperature \(IAU 2015\)\./);
  assert.match(plain, /No sunspots are drawn: none is invented/);
  assert.match(plain, /Granulation: SIMULATED cells about 1,000 km across, each living about 8 minutes at the app clock, not observed; seen only close up\./);
  assert.match(plain, /Corona: .*computed lighting.*Its streamers are SIMULATED, not observed\.$/);
  const real = S.sunCardNote({ realOnly: true, disc: null });
  assert.match(real, /Real data only: the simulated granulation and streamers are not drawn\.$/);
  assert.ok(!/SIMULATED/.test(real));
  const disc = S.parseSunDisc({ layer: 'sun_disc', date: '2026-12-01T00:00:00Z', disc: { cx: 0.5, cy: 0.5, r: 0.45 }, width: 128, height: 128, credit_ids: ['sdo'] },
    { sdo: { short: 'NASA/SDO (HMI)' } });
  assert.ok(disc);
  const pictured = S.sunCardNote({ realOnly: false, disc });
  assert.match(pictured, /Sunspots and bright patches: a real picture \(NASA\/SDO \(HMI\)\) of 1 December 2026, turned with the Sun's rotation since then; the side not seen that day is plain\./);
  assert.match(S.sunCardNote({ realOnly: false, disc: null, dropped: { streamers: true, granulation: true } }), /granulation is off to keep the frame rate\..*streamers are off to keep the frame rate\./);
  for (const t of [plain, real, pictured]) assert.ok(!/verify|Baumbach|Eddington|0\.0532/.test(t), 'no unchecked number or source on the card');
});

await test('sun: the disc picture seam: its meta.json entry checked; its frame at its date (toward Earth, solar north up, west to the right) turns with the Sun: a feature at the centre has moved west a day later; picture and Sun map both ways', async () => {
  const S = await import('../js/universe/sun.js');
  const good = { layer: 'sun_disc', date: '2026-12-01T00:00:00Z', disc: { cx: 0.5, cy: 0.52, r: 0.45 }, width: 200, height: 100, credit_ids: [] };
  const d = S.parseSunDisc(good, null);
  assert.ok(d && d.ru === 0.45 && d.rv === 0.9 && d.cy === 0.52 && d.dateMs === Date.UTC(2026, 11, 1) && d.dateLabel === '1 December 2026' && d.credit === '');
  for (const bad of [{ ...good, date: 'soon' }, { ...good, disc: { cx: 0.5, cy: 0.5, r: 0.7 } }, { ...good, disc: null }, { ...good, width: 0 }, { ...good, layer: 'earth_color' },
    { ...good, simulated: true }, null]) assert.equal(S.parseSunDisc(bad, null), null, JSON.stringify(bad));
  const f = S.discFrame(d.dateMs);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const v of [f.obs, f.ex, f.ey]) assert.ok(Math.abs(dot(v, v) - 1) < 1e-12);
  assert.ok(Math.abs(dot(f.obs, f.ex)) < 1e-12 && Math.abs(dot(f.obs, f.ey)) < 1e-12 && Math.abs(dot(f.ex, f.ey)) < 1e-12);
  assert.ok(f.ey[2] > 0.99, 'solar north up (the Sun\'s pole is within 7.25 degrees of the sky plane)');
  assert.ok(Math.abs(f.obs[2]) < Math.sin(7.3 * Math.PI / 180), 'Earth within the Sun\'s B0 angle of its equator');
  for (const [u, v] of [[0.5, 0.52], [0.3, 0.4], [0.7, 0.9], [0.6, 0.2]]) {
    const p = S.discToBody(u, v, d, f);
    assert.ok(p && Math.abs(Math.hypot(...p) - 1) < 1e-12);
    const back = S.bodyToDisc(p, d, f);
    assert.ok(Math.abs(back.u - u) < 1e-12 && Math.abs(back.v - v) < 1e-12 && back.mu > 0);
  }
  assert.equal(S.discToBody(0.99, 0.52, d, f), null, 'off the disc');
  // A point fixed on the Sun at the centre of the picture, one day later, seen from Earth: moved west (to the right) by
  // about the Sun's rotation (14.18 degrees a day, less Earth's motion about 1 degree), and still near the equator's height.
  const p0 = S.discToBody(0.5, 0.52, d, f);
  const later = S.bodyToDisc(/** @type {number[]} */ (p0), d, S.discFrame(d.dateMs + 86400000));
  const deg = Math.asin((later.u - 0.5) / 0.45) * 180 / Math.PI;
  assert.ok(deg > 12 && deg < 14.5, `west by ${deg} degrees a day`);
  assert.ok(Math.abs(later.v - 0.52) < 0.01);
});

await test('sun: the layer draws the Sun with its own programs (the disc in the opaque pass, the corona added in the blended pass), granulation only close up and streamers only off "Real data only"; the governor sheds them; a given disc picture is bound; the old way when switched off', async () => {
  const { createBodiesLayer } = await import('../js/universe/layers/bodies.js');
  const S = await import('../js/universe/sun.js');
  const noop = () => {};
  /** @type {Record<string, any>} */ let set = {};
  /** @type {any[]} */ let draws = [];
  let current = '', blend = '';
  const gl = new Proxy({}, { get: (t, k) => (k === 'ONE' ? 'one' : k === 'SRC_ALPHA' ? 'src' : typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? 0 : k === 'isContextLost' ? () => false
    : k === 'useProgram' ? (h) => { current = h.name; } : k === 'blendFunc' ? (a, b) => { blend = `${a},${b}`; }
      : k === 'drawElements' ? () => draws.push({ program: current, blend, granOn: set[`${current}.uGranOn`]?.[0], octaves: set[`${current}.uOctaves`]?.[0],
        streamers: set[`${current}.uStreamers`]?.[0], limbOn: set[`${current}.uLimbOn`]?.[0], discOn: set[`${current}.uDiscOn`]?.[0], strength: set[`${current}.uStrength`]?.[0] })
        : /^uniform/.test(String(k)) ? (loc, ...v) => { if (loc) set[loc] = v.length === 1 && v[0] && typeof v[0] === 'object' && typeof v[0].length === 'number' ? [...v[0]] : v; } : noop) });
  const renderer = /** @type {any} */ ({ gl, vertexArray: () => ({}), buffer: () => ({}), free: noop, texture: () => ({}), bindFrame: noop, bindLocal: noop,
    program: (vs, fs) => {
      const name = fs.includes('uGranOn') ? 'disc' : fs.includes('uCdfA') ? 'corona' : fs.includes('uRingProfile') ? 'body' : 'other';
      return { handle: { name }, attributes: {}, uniforms: new Proxy({}, { get: (t, k) => `${name}.${String(k)}` }) };
    } });
  const R = S.SUN_RADIUS_KM * 1000, sun = [1.5e11, 0, 0];
  const layer = /** @type {any} */ (createBodiesLayer({ tiles: { tier: 'desktop', gpu: fakeGpu(), fetchJson: async () => ({}), fetchImage: async () => ({}) } }));
  layer.init(renderer);
  layer.setState({ positionsM: { sun, earth: [0, 0, 0], moon: [0, 0, 3.8e8] }, orbitsAu: {} });
  const frame = (dist) => {
    const eye = [sun[0] - dist, 0, 0];
    const FS = { eye, d: dist, forward: [1, 0, 0], fy: 1 / Math.tan(0.35), cssW: 1000, cssH: 1000, dpr: 1, time: Date.UTC(2026, 11, 5), origins: { heliocentre: [0, 0, 0] } };
    layer.prepare(FS);
    set = {}; draws = [];
    layer.opaque(FS, { kind: 'opaque', depthOnly: false });
    const opaque = draws;
    draws = [];
    layer.lines(FS, { kind: 'lines' });
    return { opaque, lines: draws, disc: opaque.find((x) => x.program === 'disc'), corona: draws.find((x) => x.program === 'corona') };
  };
  // At the closest approach: the disc with granulation (two octaves), the corona added with streamers.
  let f = frame(1.15 * R);
  assert.equal(f.opaque.filter((x) => x.program === 'disc').length, 1);
  assert.ok(f.disc.granOn === 1 && f.disc.octaves === 2 && f.disc.limbOn === 1 && f.disc.discOn === 0, JSON.stringify(f.disc));
  assert.equal(set['disc.uLimb[0]'].length, 3 * S.LIMB_TABLE_N, 'the limb table is set by its array\'s first element');
  assert.ok(f.corona && f.corona.blend === 'one,one' && f.corona.streamers === 1 && f.corona.strength === 1, JSON.stringify(f.corona));
  assert.equal(set['corona.uCdfA[0]'].length, 3 * S.CORONA.tableA);
  assert.equal(layer.stats().sun.granulation, 1);
  assert.match(layer.cardNote('sun'), /Granulation: SIMULATED/);
  // The body program does not draw the Sun (only Earth and the Moon here).
  const bodyCount = f.opaque.filter((x) => x.program === 'body').length;
  // Real data only: no granulation, no streamers; the corona's law stays.
  layer.setRealOnly(true);
  f = frame(1.15 * R);
  assert.ok(f.disc.granOn === 0 && f.corona.streamers === 0 && f.corona.strength === 1);
  assert.match(layer.cardNote('sun'), /Real data only: the simulated granulation and streamers are not drawn\./);
  layer.setRealOnly(false);
  // The governor: streamers first, then an octave, then the granulation; the disc always.
  layer.setGovernorScale(1.3);
  f = frame(1.15 * R);
  assert.ok(f.corona.streamers === 0 && f.disc.octaves === 1 && f.disc.granOn === 1);
  layer.setGovernorScale(2);
  f = frame(1.15 * R);
  assert.ok(f.disc && f.disc.granOn === 0 && f.corona);
  assert.match(layer.cardNote('sun'), /off to keep the frame rate/);
  layer.setGovernorScale(1);
  // The whole Sun at about 400 px: no granulation; far (about 3 px): the old tint, no corona.
  f = frame(9.2 * R);
  assert.ok(f.disc.granOn === 0 && f.disc.limbOn === 1 && f.corona);
  f = frame(1200 * R);
  assert.ok(f.disc.limbOn === 0 && !f.corona, 'a far Sun: the flat tint, no corona');
  // A disc picture: bound, its uniforms set; the card names it.
  const disc = S.parseSunDisc({ layer: 'sun_disc', date: '2026-12-01T00:00:00Z', disc: { cx: 0.5, cy: 0.5, r: 0.45 }, width: 64, height: 64, credit_ids: ['x'] }, { x: { short: 'Fixture' } });
  await layer.setSunDisc({ width: 64, height: 64 }, disc);
  f = frame(1.15 * R);
  assert.equal(f.disc.discOn, 1);
  assert.equal(set['disc.uDiscUv'].join(','), '0.5,0.5,0.45,0.45');
  assert.ok(layer.stats().sun.disc && layer.stats().bytes > 64 * 64 * 4);
  assert.match(layer.cardNote('sun'), /a real picture \(Fixture\) of 1 December 2026/);
  // Switched off (the debug lever): the Sun drawn by the body program as before, no corona.
  S.setSunEnabled(false);
  f = frame(1.15 * R);
  assert.ok(!f.disc && !f.corona && f.opaque.filter((x) => x.program === 'body').length === bodyCount + 1);
  S.setSunEnabled(true);
  layer.dispose();
});

// ------------------------------------------------------------- planets from their tiles (BODIES-PLAN 11, 12) ---
// bodystream.js TILED_BODIES, unimaged, meanColour, eviction across bodies; layers/bodies.js spheroidScale, cards,
// far tint; shaders/bodies.js on the spheroid; the fixtures tests/fixtures/universe-tiles/make_planets.py.

await test('planets from tiles: every body but the Sun and Saturn can be tiled; a planetocentric texel lands on the spheroid where its direction meets it, lit by the spheroid normal (Jupiter, Mars); the shaders place and light it so', async () => {
  const { BODIES } = await import('../js/universe/bodies.js');
  const { spheroidScale } = await import('../js/universe/layers/bodies.js');
  const SH = await import('../js/universe/shaders/bodies.js');
  assert.deepEqual([...BS.TILED_BODIES].sort(), ['earth', 'jupiter', 'mars', 'mercury', 'moon', 'neptune', 'pluto', 'uranus', 'venus']);
  for (const id of ['jupiter', 'mars']) {
    const b = BODIES.find((x) => x.id === id), q = b.polarRadiusKm / b.equatorialRadiusKm;
    for (const latDeg of [-80, -45, -20, 0, 30, 60, 89]) {
      const lat = latDeg * Math.PI / 180, lon = 1.1;
      const d = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
      const k = spheroidScale(d, q), p = d.map((v) => v * k);
      assert.ok(Math.abs(p[0] ** 2 + p[1] ** 2 + (p[2] / q) ** 2 - 1) < 1e-12, `${id} ${latDeg}: on the spheroid`);
      const latC = Math.atan2(p[2], Math.hypot(p[0], p[1])) * 180 / Math.PI;
      assert.ok(Math.abs(latC - latDeg) < 1e-9, `${id} ${latDeg}: planetocentric latitude kept (${latC})`);
      // The old placement (d scaled by (1, 1, q)) put it off by atan(q tan lat) - lat: up to 1.9 degrees on Jupiter.
      const old = Math.atan2(d[2] * q, Math.hypot(d[0], d[1])) * 180 / Math.PI;
      if (id === 'jupiter' && latDeg === 45) assert.ok(Math.abs(old - latDeg) > 1.8, `the old placement was ${old}`);
      // The normal (x, y, z / q^2) is the gradient of x^2 + y^2 + z^2 / q^2: perpendicular to the surface's tangent along the meridian.
      const n = [p[0], p[1], p[2] / q / q], e = 1e-6, d2 = [Math.cos(lat + e) * Math.cos(lon), Math.cos(lat + e) * Math.sin(lon), Math.sin(lat + e)];
      const p2 = d2.map((v) => v * spheroidScale(d2, q)), t = p2.map((v, i) => v - p[i]);
      assert.ok(Math.abs(n[0] * t[0] + n[1] * t[1] + n[2] * t[2]) / (Math.hypot(...n) * Math.hypot(...t)) < 1e-5, `${id} ${latDeg}: normal`);
    }
  }
  assert.ok(Math.abs(1 - BODIES.find((x) => x.id === 'jupiter').polarRadiusKm / 71492 - 0.0649) < 1e-3, 'Jupiter 6.5% flatter at the poles');
  // The GLSL: the vertex at d * spheroidScale(d), the normal d / shape^2; the fragments' air point and normal alike.
  assert.match(SH.TILE_VERTEX, /vec3 s = d \* spheroidScale\(d\) \* \(1\.0 - aPos\.z \* uSkirt\);/);
  assert.match(SH.TILE_VERTEX, /vNormal = uBodyRot \* normalize\(d \/ \(uShape \* uShape\)\);/);
  assert.doesNotMatch(SH.TILE_VERTEX, /d \* uShape/);
  for (const fs of [SH.TILE_RELIEF_FRAGMENT, SH.TILE_EARTHX_FRAGMENT, SH.tileFragment({ holes: true }), SH.TILE_FRAGMENT]) {
    assert.match(fs, /pS = normalize\(normalize\(vBody\) \* inv\)/);
    assert.doesNotMatch(fs, /d \* uShape\)/);
  }
  assert.match(SH.TILE_RELIEF_FRAGMENT, /dS = normalize\(d \/ \(uShape \* uShape\)\)/);
  assert.match(SH.CLOUD_VERTEX, /d \* spheroidScale\(d\) \* \(1\.0 \+ uHeight \+ uLift\)/);
  // The far globe reads its picture by the planetocentric direction, as the tiles are.
  assert.match(SH.BODY_FRAGMENT, /picture\(normalize\(vSurface\)\)/);
  // Holes: only in the variant that asks for them.
  assert.doesNotMatch(SH.TILE_FRAGMENT, /uHoles/);
  assert.match(SH.tileFragment({ holes: true }), /surface = max\(mix\(surface, vec3\(uHoleGrey\), hole\), vec3\(uHoleGrey\) \* smoothstep\(0\.0, 0\.2, hole\)\);/);
});

await test('planets from tiles: the fixtures (make_planets.py) are valid indexes named by their meta entries; Pluto\'s unimaged south is read per tile, Jupiter has none', async () => {
  const { createHash } = await import('node:crypto');
  const entries = JSON.parse(readFileSync(new URL('./fixtures/universe-tiles/meta-tiles-planets.json', import.meta.url), 'utf8')).tiles;
  assert.deepEqual(entries.map((e) => e.body), ['jupiter', 'pluto']);
  /** @type {Record<string, any>} */ const idx = {};
  for (const e of entries) {
    const bytes = readFileSync(new URL(`./fixtures/universe-tiles/${e.path.slice('tiles/'.length)}`, import.meta.url));
    assert.equal(e.sha256, createHash('sha256').update(bytes).digest('hex'), `${e.body}: the entry names its index`);
    idx[e.body] = JSON.parse(bytes.toString('utf8'));
    assert.equal(BT.parseIndex(idx[e.body]).maxLevel('color'), 1);
    assert.equal(e.simulated, false);
  }
  assert.equal(idx.jupiter.coverage.latitude_source, 'planetographic');
  assert.equal(idx.jupiter.coverage.longitude_source, 'west_centre_0');
  assert.equal(idx.jupiter.channels.color.unimaged_fraction ?? null, null);
  assert.ok(idx.pluto.coverage.unimaged_percent > 20 && idx.pluto.coverage.unimaged_percent < 27, `${idx.pluto.coverage.unimaged_percent}`);
  const s = BS.createTileStream({ tier: 'phone', gpu: fakeGpu(), fetchJson: async (url) => idx[url.split('/')[1]], fetchImage: () => new Promise(() => {}) });
  s.setSources(entries.map((e) => ({ body: e.body, url: `T/${e.body}/index.json`, sha256: e.sha256, simulated: false, license: 'test picture', credits: [] })));
  s.activate('jupiter'); s.activate('pluto');
  for (let i = 0; i < 4; i++) await settle();
  assert.equal(s.hasHoles('jupiter'), false);
  assert.equal(s.hasHoles('pluto'), true);
  // Face 5 (-Z, the south pole) is all unimaged; face 4 (+Z, north) none; the side faces' southern halves part.
  assert.equal(s.unimaged('pluto', 0, 5, 0, 0), 1);
  assert.equal(s.unimaged('pluto', 0, 4, 0, 0), 0);
  assert.equal(s.unimaged('pluto', 1, 0, 0, 0), 0, 'face 0, the northern tiles: none');
  assert.ok(s.unimaged('pluto', 1, 0, 0, 1) > 0.1, 'face 0, a southern tile: some');
  assert.equal(s.unimaged('pluto', 3, 5, 6, 2), 1, 'below the finest level given: its ancestor\'s share');
  assert.equal(s.info('pluto')?.coverage?.unimaged_percent, idx.pluto.coverage.unimaged_percent);
  s.dispose();
});

await test('planets from tiles: the far colour is the mean of the level-0 tiles once all are in (unimaged black counted as the grey shown), kept after eviction; a full phone pool gives up a body not in view first and stays inside its budget', async () => {
  const B = (id) => ({ body: id, url: `T/${id}/index.json`, sha256: '0'.repeat(64), simulated: false, license: null, credits: [] });
  const holesIndex = (body) => {
    const j = fullIndex(body, 1);
    // Level 0: face 5 all unimaged; level 1 its four tiles.
    j.channels.color.unimaged_fraction = { 0: Buffer.from([0, 0, 0, 0, 0, 255]).toString('base64'),
      1: Buffer.from([...Array(20).fill(0), 255, 255, 255, 255]).toString('base64') };
    return j;
  };
  assert.deepEqual(BS.measurePixels([255, 0, 0, 255, 0, 0, 0, 255, 3, 4, 6, 255]), { sum: [1, 0, 0], n: 1, black: 2 });
  // Every tile reads as (0.5, 0.25, 0.75) where imaged; face 5's are all black.
  const measure = (im) => (im.face === 5 ? { sum: [0, 0, 0], n: 0, black: 256 } : { sum: [128, 64, 192], n: 256, black: 0 });
  const s = BS.createTileStream({ tier: 'phone', gpu: fakeGpu(), measure, fetchJson: async (url) => (url.includes('pluto') ? holesIndex('pluto') : fullIndex('mars', 1)),
    fetchImage: async (url) => ({ face: Number(url.split('/')[4]) }) });
  s.setSources([B('mars'), B('pluto')]);
  s.activate('mars'); s.activate('pluto');
  for (let i = 0; i < 4; i++) await settle();
  const frame = (id, level) => {
    s.beginFrame();
    s.select(id, { radius: 1, eye: [3, 0, 0], forward: [-1, 0, 0], fovY: 1, aspect: 1, viewportPx: 900, governorScale: 1 });
    const t = 2 ** level;
    let o = 0;
    for (let f = 0; f < 6; f++) for (let y = 0; y < t; y++) for (let x = 0; x < t; x++) s.resolve(id, level, f, x, y, o++);
    s.endFrame();
  };
  for (let i = 0; i < 12 && !s.meanColour('pluto'); i++) { frame('pluto', 0); await settle(); }
  const g = BS.UNIMAGED_GREY, m = s.meanColour('pluto');
  assert.ok(m, 'the mean, once the six level-0 tiles are in');
  assert.deepEqual(m.map((v) => +v.toFixed(6)), [(5 * 0.5 + g) / 6, (5 * 0.25 + g) / 6, (5 * 0.75 + g) / 6].map((v) => +v.toFixed(6)));
  assert.equal(s.meanColour('mars'), null, 'Mars: none of its tiles yet');
  // A phone pool (36 MB estimate, 128 slots) shared by two bodies: fill it with Pluto, then draw Mars only.
  const cap = s.pool.capacity;
  assert.equal(cap * BS.SLOT_BYTES <= BS.TILE_BUDGETS.phone.gpuBytesEstimate, true);
  // Level 1 is 24 tiles a body; levels 0..1 of both fit, so squeeze: hold the pool at Pluto's tiles plus fakes.
  for (let i = 0; i < 40; i++) { frame('pluto', 1); await settle(); }
  const keysOf = (id) => s.pool.keys().filter((k) => k.startsWith(`${id}/`)).length;
  const plutoHeld = keysOf('pluto');
  assert.ok(plutoHeld >= 20, `${plutoHeld}`);
  // Fill the rest of the pool with another body's (never drawn again) keys, older than Pluto's.
  for (let i = 0; s.pool.size() < cap; i++) s.pool.acquire(`venus/9/0/${i}_0`, 0);
  // Now Mars: its 30 tiles must take slots: the never-drawn body's go, and Pluto's (drawn more recently) too, but none of Mars's own.
  for (let i = 0; i < 20; i++) { frame('mars', 1); await settle(); }
  assert.equal(keysOf('mars'), plutoHeld, 'Mars has all its tiles (the same view)');
  assert.ok(s.pool.size() <= cap && s.bytes() <= BS.TILE_BUDGETS.phone.gpuBytesEstimate, `inside the phone budget: ${s.bytes()}`);
  assert.equal(keysOf('pluto'), plutoHeld, 'the body not in view whose slots were least recent went first (the stale ones), Pluto kept');
  // The pool's preference: a body not in view gives way before the drawn body's own older tiles.
  const p = BS.createSlotPool(3);
  p.acquire('mars/1/0/0_0', 1); p.acquire('pluto/1/0/0_0', 2); p.acquire('mars/1/0/1_0', 3);
  assert.equal(p.acquire('mars/1/0/2_0', 4, (k) => !k.startsWith('mars/'))?.evicted, 'pluto/1/0/0_0');
  const p2 = BS.createSlotPool(3);
  p2.acquire('mars/1/0/0_0', 1); p2.acquire('pluto/1/0/0_0', 2); p2.acquire('mars/1/0/1_0', 3);
  assert.equal(p2.acquire('mars/1/0/2_0', 4)?.evicted, 'mars/1/0/0_0', 'without it, least recently used alone');
  assert.match(readFileSync(new URL('../js/universe/bodystream.js', import.meta.url), 'utf8'), /pool\.acquire\(key, stamp, notInView\)/);
  // The mean stays after Pluto's tiles are all gone.
  for (const k of s.pool.keys().filter((x) => x.startsWith('pluto/'))) s.pool.release(k);
  assert.ok(s.meanColour('pluto'));
  s.dispose();
});

await test('planets from tiles: the cards: source, credit, date and accuracy from the published indexes (Mercury not what an eye would see, Jupiter of December 2000 and its clouds changed, Mars of the Viking era); real maps not called simulated; the unimaged share said; without tiles the surface is "not drawn"', async () => {
  const { tileCardNote, untiledCardNote, unimagedLine, createBodiesLayer } = await import('../js/universe/layers/bodies.js');
  const { BODIES } = await import('../js/universe/bodies.js');
  const pub = (id) => {
    const j = JSON.parse(readFileSync(new URL(`../universe/tiles/${id}/index.json`, import.meta.url), 'utf8'));
    return { source: j.source, simulated: false, maxLevel: BT.parseIndex(j).maxLevel('color'), coverage: j.coverage ?? null,
      entry: { simulated: false, license: j.source.license, credits: [j.source.credit.short] } };
  };
  const r = (id) => BODIES.find((b) => b.id === id).equatorialRadiusKm;
  const mercury = tileCardNote(pub('mercury'), r('mercury'));
  assert.match(mercury, /^Surface: Mercury: NASA\/Johns Hopkins .*MESSENGER/);
  assert.match(mercury, /\(2011-2015\)/);
  assert.match(mercury, /Not what an eye would see/);
  const jupiter = tileCardNote(pub('jupiter'), r('jupiter'));
  assert.match(jupiter, /December 2000/);
  assert.match(jupiter, /clouds change within days/);
  const mars = tileCardNote(pub('mars'), r('mars'));
  assert.match(mars, /Viking/);
  assert.match(mars, /1976-1980/);
  for (const t of [jupiter, mars]) assert.doesNotMatch(t, /never been imaged/);
  for (const t of [mercury, jupiter, mars]) {
    assert.doesNotMatch(t, /simulated|not drawn|illustrative tint/, t);
    assert.match(t, /Licence: U\.S\. Government work/);
  }
  // The published Pluto: real, 21.1% never imaged, said once in the card's words (the builder's own sentence replaced).
  const plutoPub = tileCardNote(pub('pluto'), r('pluto'));
  assert.match(plutoPub, /New Horizons/);
  assert.match(plutoPub, / 21\.1% of the surface has never been imaged: shown blank \(a plain dark grey\), not invented\./);
  assert.doesNotMatch(plutoPub, /simulated|no data in the source/);
  // Pluto's fixture: the same.
  const pj = JSON.parse(readFileSync(new URL('./fixtures/universe-tiles/pluto/index.json', import.meta.url), 'utf8'));
  const pluto = tileCardNote({ source: { ...pj.source, accuracy: `${pj.source.accuracy} Unimaged: 24.3% of the surface has no data in the source (left as it is, not painted).` },
    simulated: false, maxLevel: 1, coverage: pj.coverage }, 1188.3);
  assert.match(pluto, / 24\.3% of the surface has never been imaged: shown blank \(a plain dark grey\), not invented\./);
  assert.doesNotMatch(pluto, /no data in the source/, 'the builder\'s own sentence is not said twice');
  assert.doesNotMatch(pluto, /simulated/);
  assert.equal(unimagedLine({ unimaged_percent: 0 }, null), null, 'none: nothing said');
  assert.match(mercury, / 0\.09% of the surface has never been imaged: shown blank/, 'Mercury\'s few holes, said');
  assert.match(tileCardNote({ source: { title: 'v' }, simulated: false, maxLevel: 0, coverage: { label: 'radar' } }, 6051.8), / It is a radar map\./);
  assert.equal(untiledCardNote({ named: false, simulated: false, credits: [], mean: false }), 'Globe: shape real; surface not drawn (a flat illustrative tint).');
  assert.match(untiledCardNote({ named: true, simulated: false, credits: ['NASA'], mean: false }), /^Surface: a real map \(NASA\) is drawn in tiles as you come closer/);
  // The layer: Venus, Uranus, Neptune (no tiles) keep "not drawn"; Mars named but far: the map to come; Earth, the Moon unchanged.
  const noop = () => {};
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? 0 : k === 'isContextLost' ? () => false : noop) });
  const renderer = /** @type {any} */ ({ gl, program: () => ({ handle: {}, attributes: {}, uniforms: {} }), vertexArray: () => ({}), buffer: () => ({}),
    free: noop, texture: () => ({}), bindFrame: noop, bindLocal: noop });
  const asked = [];
  const layer = /** @type {any} */ (createBodiesLayer({ tiles: { tier: 'phone', gpu: fakeGpu(), fetchJson: async (u) => { asked.push(u); return fullIndex('mars', 1); },
    fetchImage: async (u) => { asked.push(u); return {}; }, measure: () => ({ sum: [0.4 * 256, 0.3 * 256, 0.2 * 256], n: 256, black: 0 }) } }));
  layer.init(renderer);
  layer.setTileSources(['mars', 'mercury', 'jupiter', 'pluto'].map((id) => ({ body: id, url: `T/${id}/index.json`, sha256: '0'.repeat(64), simulated: false, license: 'PD', credits: ['NASA'] })));
  const at = { sun: [1.5e11, 0, 0], earth: [0, 0, 0], moon: [3.8e8, 0, 0], mars: [8e10, 0, 0], mercury: [1e11, 1e10, 0], jupiter: [6e11, 0, 0], pluto: [5e12, 0, 0] };
  layer.setState({ positionsM: at, orbitsAu: {} });
  const fs = (id, dist) => ({ eye: [at[id][0] + dist, at[id][1], at[id][2]], d: dist, forward: [-1, 0, 0], fy: 1 / Math.tan(0.4), cssW: 1200, cssH: 900, dpr: 1 });
  layer.prepare(fs('earth', 3e7));
  await settle();
  assert.deepEqual(asked, [], 'first open: no request, with four planets named');
  for (const id of ['uranus', 'neptune']) assert.match(layer.cardNote(id) ?? '', /^Globe: shape real; surface not drawn \(a flat illustrative tint\)\./, id);
  assert.match(layer.cardNote('venus') ?? '', /^Globe: Venus's cloud deck, as the eye would see it/, 'Venus: its cloud deck card');
  assert.match(layer.cardNote('mars'), /^Surface: a real map \(NASA\) is drawn in tiles as you come closer; far away the globe is one flat colour \(illustrative until the map has loaded\)\./);
  assert.doesNotMatch(layer.cardNote('mars'), /not drawn/);
  assert.equal(layer.cardNote('moon'), null);
  assert.deepEqual(layer.farTint('mars'), BODIES.find((b) => b.id === 'mars').tint);
  // Close to Mars: its index and tiles; once level 0 is in, the far colour is its mean, and the card is the map's.
  const R = 3396190;
  for (let i = 0; i < 30 && !layer.cardNote('mars')?.startsWith('Surface: A test map'); i++) { layer.prepare(fs('mars', 2 * R)); await settle(); }
  for (let i = 0; i < 10; i++) { layer.prepare(fs('mars', 2 * R)); await settle(); }
  assert.ok(asked.every((u) => u.startsWith('T/mars/')), `only Mars's: ${asked.slice(0, 3)}`);
  assert.deepEqual(layer.farTint('mars').map((v) => +v.toFixed(6)), [0.4, 0.3, 0.2]);
  assert.match(layer.cardNote('mars'), /^Surface: A test map \(2002\)\./);
  assert.doesNotMatch(layer.cardNote('mars'), /not drawn|simulated/);
  assert.ok(layer.stats().tiles.frame.patches > 0 && layer.stats().tiles.bodies.mars === 'ready');
  assert.equal(layer.stats().tiles.bodies.jupiter, undefined, 'Jupiter, not approached: never asked for');
  layer.dispose();
});

await test('universe/galaxymodel, second pass: the measured stars\' light that the glow gives way to (rule H8, their sprites), its grid, and the stars following the glow\'s pattern as they dim', async () => {
  const G = await import('../js/universe/galaxymodel.js');
  const { POINT_PX } = await import('../js/universe/exposure.js');
  const { MAG_RANGE } = await import('../js/universe/handover.js');
  const { STAR_APPEARANCE } = await import('../js/universe/shaders/points.js');
  const { MEASURED_LIGHT_GLSL, MILKY_WAY_APPEARANCE } = await import('../js/universe/shaders/galaxymodel.js');
  // A sprite: exp(-3 r^2) over its disc, a quarter of its width squared times pi (1 - e^-3) / 3.
  assert.ok(Math.abs(G.SPRITE_LIGHT - 0.24877) < 1e-4);
  assert.deepEqual([G.starDotEnergy(0), G.starDotEnergy(1)], [0, 9]);
  // The JS twin of the stars' colour matches shaders/points.js's ramp at its ends and stops.
  for (const v of ['vec3(0.66, 0.76, 1.0)', 'vec3(1.0, 0.97, 0.92)', 'vec3(1.0, 0.86, 0.62)', 'vec3(1.0, 0.62, 0.42)']) assert.ok(STAR_APPEARANCE.glsl.includes(v), v);
  assert.deepEqual(G.starColour(-1), [0.66, 0.76, 1.0]);
  assert.deepEqual(G.starColour(4).map((x) => +x.toFixed(6)), [1, 0.62, 0.42]);
  // The light per CSS px^2: one bin of stars at a known light, by hand.
  const counts = new Array(G.COVER_BINS).fill(0);
  const b = 3, view = { limit: 14, dim: 0.5, distPc: 5000, focalCssPx: 1000, cosView: 1 };
  counts[b] = 40;
  const mu = 5 * Math.log10(view.distPc / 10), l = 0.5 * Math.min(1, Math.max(0, (14 - mu - G.coverBinMag(b)) / MAG_RANGE));
  const cell = 2 * G.COVER.halfSizePc / G.COVER.cells, areaPx = (cell * view.focalCssPx / view.distPc) ** 2;
  const want = 40 * G.SPRITE_LIGHT * POINT_PX ** 2 * l * (1 + 2 * l * l) ** 2 / areaPx;
  assert.ok(l > 0 && Math.abs(G.measuredLight(counts, view) - want) < 1e-12 * want + 1e-15, `${G.measuredLight(counts, view)} vs ${want}`);
  // Linear in the counts; nothing with the stars at no light or below the limit; a tilted view piles it up, at most GLOW.pathMax.
  assert.ok(Math.abs(G.measuredLight(counts.map((c) => 2 * c), view) - 2 * want) < 1e-12);
  assert.equal(G.measuredLight(counts, { ...view, dim: 0 }), 0);
  assert.equal(G.measuredLight(counts, { ...view, limit: 0 }), 0);
  assert.ok(Math.abs(G.measuredLight(counts, { ...view, cosView: 0.5 }) - 2 * want) < 1e-12);
  assert.ok(Math.abs(G.measuredLight(counts, { ...view, cosView: 0 }) - G.GLOW.pathMax * want) < 1e-12);
  // The GLSL twin carries the same constant: SPRITE_LIGHT POINT_PX^2 / cell^2, and every bin's middle magnitude.
  const k = G.SPRITE_LIGHT * POINT_PX * POINT_PX / cell ** 2;
  assert.ok(MEASURED_LIGHT_GLSL.includes(String(k)), 'the sprite constant');
  for (let i = 0; i < G.COVER_BINS; i++) assert.ok(MEASURED_LIGHT_GLSL.includes(`(lim - ${G.coverBinMag(i).toFixed(1)})`), `bin ${i}`);
  // The grid: counts kept by the smoothing (away from its faded border), colour as the stars' own.
  const cover = G.newCover(), sun = G.icrsToGalactocentric([0, 0, 0]);
  const pts = [], abs = [], col = [];
  for (let i = 0; i < 400; i++) {
    const icrs = G.galactocentricToIcrs([sun[0] + 300 * Math.cos(i), sun[1] + 300 * Math.sin(i), 0]);
    pts.push(...icrs.map((v) => Math.round(v)), 0);
    abs.push(i % 2 ? 100 : 255);       // -0.2 and 15 (too faint: left out)
    col.push(0);                       // BP-RP -0.5: blue-white
  }
  G.addToCover(cover, pts, { centre: [0, 0, 0], step: 1 }, abs, { min: -10, max: 15, max_bin: 255 }, col, { min: -0.5, max: 4, max_bin: 255 });
  assert.equal(cover.stars, 200, 'the faint half is left out');
  const tex = G.coverTextures(cover);
  const sum = tex.counts.reduce((a, t) => a + t.reduce((x, y) => x + y, 0), 0);
  assert.ok(Math.abs(sum - 200) < 1, `counts kept: ${sum}`);
  const mid = cover.weight.findIndex((w) => w > 0);
  const binOf = Math.floor(-10 + 100 * 25 / 255 - G.COVER.magBins[0]);
  assert.ok(tex.counts[binOf >> 2].some((v, i) => i % 4 === (binOf & 3) && v > 0), 'counted in their magnitude bin');
  const rgb = [...tex.colour.slice(4 * mid, 4 * mid + 3)];
  assert.ok(rgb[2] === 255 && rgb[0] < 200, `blue-white where they are: ${rgb}`);
  // Following the glow's pattern: not near, not without the glow; at the rung dimmer in a gap than on an arm, never below `least`.
  const s = G.spiralSamples([7000]), gap = s.gap[0], arm = s.arm[0];
  assert.equal(G.measuredFollow(gap[0], gap[1], 20.15, true), 1);
  assert.equal(G.measuredFollow(gap[0], gap[1], 20.9, false), 1);
  assert.ok(G.measuredFollow(gap[0], gap[1], 20.9, true) < 0.6 * G.measuredFollow(arm[0], arm[1], 20.9, true));
  assert.ok(Math.abs(G.measuredFollow(sun[0], sun[1], 20.9, true) - 1) < 1e-9, 'the Sun keeps its light');
  for (let x = -15000; x <= 15000; x += 1000) assert.ok(G.measuredFollow(x, 3000, 20.9, true) >= G.MEASURED_FOLLOW.least - 1e-12);
  assert.ok(MILKY_WAY_APPEARANCE.glsl.includes(`clamp(s / ${G.MEASURED_FOLLOW.sunLight}, ${G.MEASURED_FOLLOW.least}, 1.0)`));
});

await test('universe/galaxymodel, second pass: the artist-like disc: a Local Arm through the Sun, warm inside and blue outside, a thin disc with a dust lane edge-on, the governor\'s order, and the screen balance', async () => {
  const G = await import('../js/universe/galaxymodel.js');
  const { GLOW_FRAGMENT, GLOW_VERTEX, GLOW_BOX } = await import('../js/universe/shaders/galaxymodel.js');
  const sun = G.icrsToGalactocentric([0, 0, 0]);
  // The Local Arm (illustrative) lights the Sun's place; a quarter turn away it is gone.
  assert.ok(G.glowArms(sun[0], sun[1]).arms > 0.8 && G.glowArms(sun[0], sun[1]).dust < 0.3, JSON.stringify(G.glowArms(sun[0], sun[1])));
  const r = Math.hypot(sun[0], sun[1]), phi = Math.atan2(sun[1], sun[0]);
  assert.ok(G.localArm(r, phi).arms > 0.8 && G.localArm(r, phi + Math.PI / 2).arms < 0.05);
  // Colour: warm between the inner arms, blue on the outer arms (glowColour, the shader's twin).
  const inner = G.glowColour(...G.spiralSamples([5000]).gap[0].slice(0, 2)), outer = G.glowColour(...G.spiralSamples([15000]).arm[0].slice(0, 2));
  assert.ok(inner[0] > inner[2] + 0.1 && outer[2] > outer[0] + 0.3, `${inner} / ${outer}`);
  // Edge-on: a dark lane in the middle of a thin bright band (the march's emission and dust, without dust in front).
  const p = (z) => G.edgeOnProfile(z, 30);
  assert.ok(p(0) < 0.2 * p(250) && p(1500) < 0.05 * p(250), `${p(0)} ${p(250)} ${p(1500)}`);
  assert.equal(G.GLOW.thinHeightPc, 300, 'McMillan 2017\'s thin disc, as the simulated stars');
  assert.ok(/scale height 0\.3 kpc/.test(readFileSync(new URL('../tools/universe/builders/galaxy.py', import.meta.url), 'utf8')), 'the builder states it');
  // The governor drops the knots first, then the fine dust and half the march; the tiers march 12, 16, 24 samples.
  assert.deepEqual(['phone', 'tablet', 'desktop'].map((t) => G.glowDetail(t).steps), [12, 16, 24]);
  assert.deepEqual(G.glowDetail('phone', 1), { knots: true, detail: true, steps: 12 });
  assert.deepEqual(G.glowDetail('phone', 1.3), { knots: false, detail: true, steps: 12 });
  assert.deepEqual(G.glowDetail('desktop', 2), { knots: false, detail: false, steps: 12 });
  assert.ok(Math.max(...Object.values(G.GLOW.marchSteps)) <= G.GLOW.marchMax);
  // The march is bounded by a constant and stops at the frame's samples.
  assert.ok(GLOW_FRAGMENT.includes(`for (int i = 0; i < ${G.GLOW.marchMax}; i++) {\n        if (i >= 2 * (uSteps / 2)) break;`));
  assert.ok(!/undefined|NaN|\$\{/.test(GLOW_FRAGMENT + GLOW_VERTEX));
  // The slab: 12 triangles, each wound counter-clockwise seen from outside (the layer culls front faces: the far ones draw).
  assert.equal(GLOW_BOX.length, 108);
  for (let t = 0; t < 12; t++) {
    const v = [0, 1, 2].map((i) => [...GLOW_BOX.slice(9 * t + 3 * i, 9 * t + 3 * i + 3)]);
    const e1 = v[1].map((x, k) => x - v[0][k]), e2 = v[2].map((x, k) => x - v[0][k]);
    const nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const c = [0, 1, 2].map((k) => (v[0][k] + v[1][k] + v[2][k]) / 3);
    assert.ok(nrm[0] * c[0] + nrm[1] * c[1] + nrm[2] * c[2] > 0, `triangle ${t} faces out`);
  }
  // A small screen piles up the simulated stars' sparkle: their light there keeps the desktop's balance with the glow.
  assert.equal(G.simulatedScreen(800), 1);
  assert.equal(G.simulatedScreen(1600), 1);
  const phone = G.simulatedScreen(390), piled = (800 / 390) ** G.GLOW.exposureScreen;
  assert.ok(phone < 1 && Math.abs(phone * piled - G.glowExposure(20.9, 390)) < 1e-9, `${phone}`);
  // The edge-on march only from the Galaxy's scale out; near home the plane's picture alone, as before.
  assert.equal(G.glowVolume(19.5), 0);
  assert.equal(G.glowVolume(20.9), 1);
});

await test('universe/galaxymodel, second pass: the words: the legend and the Milky Way\'s card say nobody has seen it from outside and the disc is a painted model; gone with real data only', async () => {
  const G = await import('../js/universe/galaxymodel.js');
  const { objectCard } = await import('../js/universe/scale.js');
  assert.match(G.MILKY_WAY_OUTSIDE, /^Nobody has seen the Milky Way from outside: its disc is painted as a model in the shape the measurements suggest, .*not a photograph\.$/);
  assert.ok(G.GALAXY_LEGEND[G.MILKYWAY_SIM].endsWith(G.MILKY_WAY_OUTSIDE));
  const card = objectCard({ id: 'milkyway', name: 'Milky Way', kind: 'galaxy', origin: 'SSB', posM: [0, 0, 0] }, null, { posM: [2.5e20, 0, 0] });
  assert.ok(card.statusLine.includes(G.MILKY_WAY_OUTSIDE) && /illustrative, not measured/.test(card.statusLine));
  const fs = /** @type {any} */ ({ d: 10 ** 20.9, logD: 20.9, eye: [0, 0, 0], origins: { SSB: [0, 0, 0], heliocentre: [0, 0, 0], geocentre: [0, 0, 0] } });
  const both = new Set([G.MILKYWAY_STARS, G.MILKYWAY_SIM]);
  assert.ok(G.galaxyLegendLines(fs, both, false).some((l) => l.includes(G.MILKY_WAY_OUTSIDE)));
  assert.ok(!G.galaxyLegendLines(fs, both, true).some((l) => /Nobody has seen|painted/.test(l)), 'not with real data only');
});

// ------------------------------------------ BODIES-PLAN 13: shadows, Uranus's rings, limb haze ---

await test('item 13: the globe\'s shadow on the rings and the rings\' shadow on the globe, against hand-computed cases; the penumbra from the Sun\'s size', async () => {
  const R = await import('../js/universe/layers/rings.js');
  const q = 54364 / 60268;
  // The Sun 26.6 degrees above the ring plane, along +x (body frame). Stretched z: 0.44776 / 0.90204 = 0.49639;
  // |s'|^2 = 0.79950 + 0.24640 = 1.04590; a point straight behind at radius r misses the unit sphere by
  // r sqrt(1 - 0.79950 / 1.04590) = 0.48537 r: the shadow ends at r = 2.0603 a (124,170 km, the A ring's inner part).
  const e = 26.6 * Math.PI / 180, sun = [Math.cos(e), 0, Math.sin(e)];
  assert.equal(R.shadowLight(-2.03, 0, sun, q), 0, 'inside the shadow at 2.03 a');
  assert.equal(R.shadowLight(-2.09, 0, sun, q), 1, 'lit at 2.09 a');
  assert.equal(R.shadowLight(1.5, 0, sun, q), 1, 'the Sun\'s side is lit');
  assert.equal(R.shadowLight(-2.0, 1.01, sun, q), 1, 'beside the shadow: lit');
  // At equinox the shadow runs on behind the globe: dark at 2.2 a straight behind, out to the F ring and beyond.
  assert.equal(R.shadowLight(-2.2, 0, [1, 0, 0], q), 0);
  // The penumbra: the distance along the ray to the globe times the Sun's angular radius. At Saturn (9.537 AU) the Sun
  // is 695,700 / (9.537 x 1.496e8) = 4.876e-4 rad in radius. Straight behind at 2 a with the Sun in the plane: t = 2.
  const theta = 695700 / (9.537 * 1.495978707e8);
  near(theta, 4.876e-4, 2e-6, 'the Sun\'s angular radius at Saturn');
  near(R.globePenumbra(-2, 0, [1, 0, 0], q, theta), 2 * theta, 1e-12);
  // With the Sun 26.6 degrees up, the ray parameter t = 2 cos e / |s'|^2 is shorter than the distance t |s'| (the fix).
  near(R.globePenumbra(-2, 0, sun, q, theta), 2 * Math.cos(e) / Math.sqrt(1.04590) * theta, 1e-8);
  assert.equal(R.globePenumbra(2, 0, sun, q, theta), 0, 'none on the Sun\'s side');
  // The rings' shadow on the globe. A point at planetocentric latitude -20 degrees on the sub-solar meridian:
  // direction (0.93969, 0, -0.34202), on the spheroid at 1 / |(0.93969, -0.34202 / 0.90204)| = 0.98688:
  // p = (0.92736, 0, -0.33753); its ray toward the Sun meets the plane after t = 0.33753 / 0.44776 = 0.75382, at
  // x = 0.92736 + 0.75382 x 0.89415 = 1.60140 a = 96,513 km: the B ring.
  const p = [Math.cos(-20 * Math.PI / 180), 0, Math.sin(-20 * Math.PI / 180)];
  const k = 1 / Math.hypot(p[0], p[2] / q), P = p.map((x) => x * k);
  near(P[0], 0.92736, 1e-4); near(P[2], -0.33753, 1e-4);
  const level = R.illustrativeProfile();
  const crossKm = (P[0] + (-P[2] / sun[2]) * sun[0]) * 60268;
  near(crossKm, 96513, 10, 'crosses the B ring at 96,513 km');
  near(R.ringShadowOnGlobe(P, sun, level, 60268), Math.exp(-R.tauAt(level, crossKm) / sun[2]), 1e-12);
  assert.ok(R.ringShadowOnGlobe(P, sun, level, 60268) < 0.05, 'under the B ring: dark');
  // A point whose ray crosses the middle of the Cassini Division (119,900 km): lighter than under the B ring.
  const at = (rKm) => { // the latitude on the sub-solar meridian whose ray crosses the plane at rKm, by bisection
    let lo = -1.4, hi = -0.001;
    for (let i = 0; i < 60; i++) {
      const lat = (lo + hi) / 2, d = [Math.cos(lat), 0, Math.sin(lat)], s = 1 / Math.hypot(d[0], d[2] / q), x = [d[0] * s, 0, d[2] * s];
      const r = (x[0] + (-x[2] / sun[2]) * sun[0]) * 60268;
      if (r > rKm) lo = lat; else hi = lat;   // further south crosses further out
    }
    const d = [Math.cos(hi), 0, Math.sin(hi)], s = 1 / Math.hypot(d[0], d[2] / q);
    return [d[0] * s, 0, d[2] * s];
  };
  const cassini = R.ringShadowOnGlobe(at(119900), sun, level, 60268), bRing = R.ringShadowOnGlobe(at(105000), sun, level, 60268);
  assert.ok(cassini > 0.4 && bRing < 0.1 && cassini > 5 * bRing, `the Cassini Division lets light through: ${cassini} against the B ring's ${bRing}`);
  assert.equal(R.ringShadowOnGlobe(at(64000), sun, level, 60268), 1, 'inside the D ring: no shadow');
  assert.equal(R.ringShadowOnGlobe([P[0], 0, -P[2]], sun, level, 60268), 1, 'the Sun\'s hemisphere: no shadow');
  // Its penumbra along the radius (the Sun's disc projected along the ray): t theta / sin e here, t = 0.75382.
  const span = (R.RING_OUTER_KM - R.RING_INNER_KM) / 60268;
  near(R.ringPenumbraU(P, sun, theta, span) * span * 60268, 0.75382 * theta / sun[2] * 60268, 0.05, 'about 49 km across the rings');
  near(0.75382 * theta / sun[2] * 60268, 49.5, 0.5);
  // The shaders carry the same: the true distance in the rings' penumbra, the Sun's size in the globe's ring shadow.
  const { RING_FRAGMENT } = await import('../js/universe/shaders/rings.js');
  const { BODY_FRAGMENT } = await import('../js/universe/shaders/bodies.js');
  assert.ok(RING_FRAGMENT.includes('t * sqrt(ss) * uSunAngle') && /uniform float uDetail;/.test(RING_FRAGMENT));
  assert.ok(/uniform float uRingSunAngle;/.test(BODY_FRAGMENT) && BODY_FRAGMENT.includes('max(abs(dx), 2.0 * pen)'));
});

await test('item 13: Uranus\'s rings: the table (nine rings, read from the source page), the profile keeps each narrow ring\'s light at every level, dark and neutral', async () => {
  const R = await import('../js/universe/layers/rings.js');
  const U = R.URANUS_RINGS;
  assert.deepEqual(U.map((r) => r.name), ['6', '5', '4', 'alpha', 'beta', 'eta', 'gamma', 'delta', 'epsilon']);
  for (let i = 1; i < U.length; i++) assert.ok(U[i].radiusKm > U[i - 1].radiusKm, 'ordered by radius');
  for (const r of U) {
    assert.ok(r.widthKm[0] <= r.widthKm[1] && r.widthKm[1] <= 100 && r.tau[0] <= r.tau[1] && r.tau[1] < 3, r.name);
    assert.ok(r.radiusKm - r.widthKm[1] > R.URANUS_RING_INNER_KM && r.radiusKm + r.widthKm[1] < R.URANUS_RING_OUTER_KM, `${r.name} inside the profile`);
  }
  assert.deepEqual(Object.values(R.URANUS_RING_RADII_KM), U.map((r) => r.radiusKm), 'the list rings.py --check-uranus reads is the drawn one');
  const src = readFileSync(new URL('../js/universe/layers/rings.js', import.meta.url), 'utf8');
  assert.ok(/NSSDC Uranian Rings Fact Sheet/.test(src) && /uranringfact\.html/.test(src) && /TO VERIFY ON A\s*\/\/?\s*\*?\s*RUNNER|TO VERIFY ON A RUNNER/.test(src));
  assert.equal((src.match(/NSSDC fact sheet, read on run 47534697339/g) || []).length, 9, 'each row names the run that read it');
  // The profile: each texel holds the exact share of each ring in it, so the total opacity is the rings' own.
  const f = R.uranusProfileFloat(), W = R.URANUS_PROFILE_WIDTH, texel = (R.URANUS_RING_OUTER_KM - R.URANUS_RING_INNER_KM) / W;
  let total = 0;
  for (let i = 3; i < f.length; i += 4) total += f[i] * texel;
  const want = U.reduce((a, r) => a + ((r.widthKm[0] + r.widthKm[1]) / 2 || 0.5) * (1 - Math.exp(-(r.tau[0] + r.tau[1]) / 2)), 0);
  near(total, want, 1e-6 * want, 'the rings\' total opacity (km)');
  const tauAtKm = (rKm) => { const i = Math.floor((rKm - R.URANUS_RING_INNER_KM) / texel); return f[i * 4 + 3]; };
  for (const r of U) assert.ok(tauAtKm(r.radiusKm) > 0, `${r.name} drawn`);
  assert.equal(tauAtKm(50000), 0, 'empty between delta and epsilon');
  // Every mip level keeps that total (floats: a 2 km ring in a 300 km texel is not rounded away, as 8 bits would).
  const mips = R.profileMips(f);
  assert.equal(mips.length, Math.log2(W) + 1);
  mips.forEach((m, k) => { let t = 0; for (let i = 3; i < m.length; i += 4) t += m[i]; near(t * texel * 2 ** k, want, 1e-4 * want, `level ${k}`); });
  const six = U[0], lvl8 = mips[8], t8 = texel * 256, i6 = Math.floor((six.radiusKm - R.URANUS_RING_INNER_KM) / t8);
  assert.ok(lvl8[i6 * 4 + 3] > 0 && lvl8[i6 * 4 + 3] * 255 < 1, `ring 6 at a ${t8.toFixed(0)} km texel: ${lvl8[i6 * 4 + 3]}, under one 8-bit step`);
  // The byte form (RING_PROFILE_FORMAT) for anyone reading it: neutral grey where there is ring.
  const b = R.uranusProfile();
  const j = Math.floor((51149 - R.URANUS_RING_INNER_KM) / texel) * 4;
  assert.ok(b[j] === b[j + 1] && b[j + 1] === b[j + 2] && b[j + 3] > 100, 'epsilon: grey, nearly opaque face-on');
  // Dark: a thick ring at zero phase reads as the globe times the albedos' ratio in display units, about 0.29.
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const { bodyById } = await import('../js/universe/bodies.js');
  const thick = R.URANUS_RING_GAIN * lum(R.URANUS_RING_LOOK.colour) * R.ringPhase(1) / 4 * 0.5;
  near(thick / lum(bodyById('uranus').tint), (0.03 / 0.488) ** (1 / 2.2), 1e-9);
  assert.ok(thick / lum(bodyById('uranus').tint) < 0.3);
  assert.deepEqual(R.RING_SYSTEMS.map((x) => [x.body, x.detail]), [['saturn', 1], ['uranus', 0]], 'no simulated detail on Uranus\'s');
});

await test('item 13: the rings layer draws Uranus\'s rings in Uranus\'s frame and units, without the simulated detail, and skips a system too small to see', async () => {
  const { createRingsLayer } = await import('../js/universe/layers/rings.js');
  const calls = [];
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? k : (...a) => calls.push([k, ...a])) });
  const uniforms = new Proxy({}, { get: (t, k) => k });
  const renderer = /** @type {any} */ ({ gl, program: () => ({ handle: {}, attributes: {}, uniforms }), vertexArray: () => ({}), buffer: () => ({}),
    free: () => {}, texture: () => ({}), bindFrame: () => {}, bindLocal: (p, fs, at, unit) => calls.push(['bindLocal', at, unit]) });
  const layer = createRingsLayer();
  layer.init(renderer);
  assert.equal(calls.filter((c) => c[0] === 'texImage2D' && c[3] === 'RGBA16F').length, 14, 'Uranus\'s profile in half floats');
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  layer.setState(/** @type {any} */ ({ positionsM: { sun: [0, 0, 0], saturn: [1.4e12, 0, 0], uranus: [2.9e12, 0, 0] }, orbitsAu: {}, rotations: { saturn: I, uranus: I } }));
  // Near Uranus (8 radii), Saturn 1.5e12 m away: about 0.01 px, not drawn.
  const fs = /** @type {any} */ ({ eye: [2.9e12 + 2.0e8, 0, 0], d: 2.0e8, fy: 1 / Math.tan(20 * Math.PI / 180), cssH: 700 });
  calls.length = 0;
  layer.prepare(fs, { points: 1 });
  layer.lines(fs, { kind: 'lines' });
  assert.deepEqual(layer.stats().systems, ['uranus']);
  assert.equal(calls.find((c) => c[0] === 'bindLocal')[2], 25559e3, 'one local unit is Uranus\'s equatorial radius');
  assert.ok(calls.some((c) => c[0] === 'uniform1f' && c[1] === 'uDetail' && c[2] === 0));
  assert.ok(calls.some((c) => c[0] === 'uniform1f' && c[1] === 'uFlat' && Math.abs(c[2] - 24973 / 25559) < 1e-9));
  const blends = calls.filter((c) => c[0] === 'blendFunc').map((c) => c.slice(1).join());
  assert.deepEqual(blends, ['ONE,ONE_MINUS_SRC_ALPHA', 'SRC_ALPHA,ONE_MINUS_SRC_ALPHA'], 'the blend once, given back once');
});

await test('item 13: the cards: Uranus names its rings and what is not drawn; every planet\'s air is computed lighting, illustrative; Saturn\'s card says its air; Earth\'s air parameters are as before', async () => {
  const R = await import('../js/universe/layers/rings.js');
  const A = await import('../js/universe/atmosphere.js');
  const { ATMOSPHERES, rayleighAirPerKm } = await import('../js/universe/bodies.js');
  assert.match(R.URANUS_RINGS_CARD_NOTE, /nine main rings/);
  assert.match(R.URANUS_RINGS_CARD_NOTE, /NSSDC fact sheet/);
  assert.doesNotMatch(R.URANUS_RINGS_CARD_NOTE, /to verify/);
  assert.match(R.URANUS_RINGS_CARD_NOTE, /not drawn/);
  assert.match(R.URANUS_RINGS_CARD_NOTE, /computed lighting/);
  for (const id of ['mars', 'venus', 'jupiter', 'saturn', 'uranus', 'neptune']) {
    const p = ATMOSPHERES[id];
    assert.ok(p.on && p.illustrative, `${id}: on, illustrative`);
    const note = A.atmosphereCardNote(id, { hazeDropped: false, realOnly: true });
    assert.match(note, /^Atmosphere: computed lighting \(single scattering of sunlight\), not data: .*\(illustrative: not measured\)\. Kept under Real data only: it is lighting, not data\.$/);
    // No more costly than Earth's: the same machinery, the top of the air thin against the globe (Earth's is 0.94%).
    assert.ok(p.topKm / { mars: 3396.19, venus: 6051.8, jupiter: 71492, saturn: 60268, uranus: 25559, neptune: 24764 }[id] < 0.03, `${id}: a thin shell`);
  }
  assert.ok(!ATMOSPHERES.titan.on && A.atmosphereOf('mercury') === null && A.atmosphereOf('moon') === null, 'no air on Mercury or the Moon; Titan not drawn');
  // Mars's dust absorbs blue (a warm rim), Uranus's and Neptune's air scatters blue most (a bluer limb).
  const m = ATMOSPHERES.mars, om = m.mieScaPerKm.map((s, i) => s / m.mieExtPerKm[i]);
  assert.ok(om[0] > om[1] && om[1] > om[2] && om[2] < 0.5, `Mars: ${om}`);
  for (const id of ['uranus', 'neptune']) { const r = ATMOSPHERES[id].rayleighPerKm; assert.ok(r[2] > 3 * r[0]); }
  // Earth's air: exactly as v156 made it (nothing in item 13 may change Earth's picture).
  const e = ATMOSPHERES.earth;
  assert.deepEqual({ ...e, rayleighPerKm: [...e.rayleighPerKm] }, {
    on: true, illustrative: false, basis: e.basis, topKm: 60, rayleighPerKm: [0.68, 0.55, 0.44].map((um) => rayleighAirPerKm(um)), rayleighHKm: 8.5,
    mieScaPerKm: [3.996e-3, 3.996e-3, 3.996e-3], mieExtPerKm: [4.44e-3, 4.44e-3, 4.44e-3], mieHKm: 1.2, mieG: 0.8,
    absorbPerKm: [0.65e-3, 1.881e-3, 0.085e-3], absorbCentreKm: 25, absorbHalfWidthKm: 15 });
  // The bodies layer's cards (no GPU needed for the words).
  const { createBodiesLayer } = await import('../js/universe/layers/bodies.js');
  const layer = createBodiesLayer();
  const uranus = layer.cardNote('uranus'), saturn = layer.cardNote('saturn');
  assert.ok(uranus.includes(R.URANUS_RINGS_CARD_NOTE) && /Atmosphere: computed lighting/.test(uranus), uranus);
  assert.ok(/Atmosphere: computed lighting/.test(saturn) && /illustrative/.test(saturn), saturn);
  assert.ok(!/rings/i.test(layer.cardNote('neptune')), 'Neptune\'s rings are not drawn and not claimed');
});

// ------------------------------------------------------------- real-data defects (sun disc, terminator, clouds) ---
// sun.js discLimbProfile / profileAt / discRelative and shaders/sun.js (the picture's own centre-to-limb profile divided
// out: no dark band where it hands over to the computed disc); shaders/bodies.js terminatorDay (no corner, hence no
// Mach band, where the day term meets the night's floor); bodystream.js extraPriority (the clouds' coarse levels right
// after the colour's); shaders/bodies.js CLOUD_FRAGMENT (the clouds hazed like the ground).

/** A synthetic full-disc picture like SDO's browse JPEGs: encoded brightness run down to black at the limb, two spots. */
function browseDisc(n, disc) {
  const px = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = ((x + 0.5) / n - disc.cx) / disc.ru, v = (disc.cy - (y + 0.5) / n) / disc.rv, r2 = u * u + v * v;
    let e = 0;
    if (r2 < 1) {
      const mu = Math.sqrt(1 - r2), lin = 0.4 + 0.6 * mu;
      e = 255 * Math.max(0, (lin - 0.43) / 0.57) ** 0.8;                       // not linear, black at the limb
      if (Math.hypot(u - 0.3, v - 0.2) < 0.06 || Math.hypot(u + 0.7, v + 0.3) < 0.05) e *= 0.3;   // spots
    }
    px.set([e, e, e, 255], 4 * (y * n + x));
  }
  return px;
}

await test('sun disc: the picture\'s own centre-to-limb profile is measured (medians: spots do not move it) and divided out, so the quiet Sun is 1 at every limb angle and no dark band is left where the picture hands over to the computed disc; the program reads the same table', async () => {
  const S = await import('../js/universe/sun.js');
  const n = 256, disc = S.parseSunDisc({ layer: 'sun_disc', date: '2025-06-21T00:10:38Z', disc: { cx: 0.5, cy: 0.5, r: 0.45 }, width: n, height: n }, {});
  const px = browseDisc(n, disc);
  const prof = S.discLimbProfile(px, n, n, disc);
  assert.equal(prof.length, S.DISC_PROFILE_N);
  const enc = (mu) => Math.round(255 * Math.max(0, (0.4 + 0.6 * mu - 0.43) / 0.57) ** 0.8) / 255;
  for (const mu of [1, 0.8, 0.5, 0.35, 0.25]) {
    const want = enc(mu) ** S.DISPLAY_GAMMA, got = S.profileAt(prof, mu);
    assert.ok(Math.abs(got - want) < 0.05 * want + 0.002, `mu ${mu}: ${got} against ${want}`);
    near(S.discRelative(want, prof, mu), 1, 0.08, `the quiet Sun at mu ${mu} is 1`);
  }
  // A spot stays a spot (0.3 of the encoded brightness: about 0.07 in linear light).
  assert.ok(S.discRelative((0.3 * enc(0.9)) ** S.DISPLAY_GAMMA, prof, 0.9) < 0.15);
  // The old division (the picture's centre times the app's law) left the hand-over band dark: about 0.5 at mu 0.25 here.
  const law = (mu) => S.limbRgb(mu).reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0) / S.limbRgb(1).reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0);
  const old = enc(0.25) ** S.DISPLAY_GAMMA / (enc(1) ** S.DISPLAY_GAMMA * law(0.25));
  assert.ok(old < 0.7, `the law-based division darkens the picture's limb: ${old}`);
  // Every entry measured or carried from its neighbour toward the centre (none NaN); rising toward the centre here.
  assert.ok(prof.every((v, i) => Number.isFinite(v) && (i === 0 || v >= prof[i - 1] - 1e-6)), `${[...prof].map((v) => v.toFixed(3))}`);
  const sparse = S.discLimbProfile(browseDisc(16, disc), 16, 16, disc);
  assert.ok(sparse.every((v) => Number.isFinite(v)) && sparse[0] === sparse[1], 'a ring with too few pixels takes its neighbour\'s value');
  const SH = await import('../js/universe/shaders/sun.js');
  const src = SH.sunDiscFragment({ limbN: S.LIMB_TABLE_N, gamma: S.DISPLAY_GAMMA, granulation: S.GRANULATION, discFade: S.DISC_PICTURE_FADE, profileN: S.DISC_PROFILE_N });
  assert.ok(src.includes(`uniform float uDiscProfile[${S.DISC_PROFILE_N}];`) && src.includes('quiet = discProfile(mo);') &&
    src.includes('float rel = clamp(dot(pic, LUMA) / max(quiet, 1e-4), 0.0, 2.0);'));
});

await test('terminator: the day term falls to the night\'s floor with zero slope (no corner, so no hard-edged band past the terminator), unchanged above TERMINATOR_TOE, no light past the terminator; every globe program and the clouds use it', async () => {
  const SH = await import('../js/universe/shaders/bodies.js');
  const w = SH.TERMINATOR_TOE, f = SH.terminatorDay, h = 1e-6;
  assert.ok(w > 0.05 && w < 0.2);
  for (const mu of [-1, -0.2, -1e-9, 0]) assert.equal(f(mu), 0);
  for (const mu of [w, 0.3, 0.7, 1]) assert.equal(f(mu), mu);
  near((f(h) - f(0)) / h, 0, 1e-4, 'zero slope at the terminator');
  near((f(w) - f(w - h)) / h, 1, 1e-4, 'the ramp\'s slope where the toe meets it');
  near(f(w - 1e-9), w, 1e-8, 'continuous where it meets the ramp');
  let prev = -1;
  for (let mu = -0.1; mu <= 0.3; mu += 0.005) { assert.ok(f(mu) >= prev && f(mu) <= Math.max(mu, 0) + 1e-12, `${mu}`); prev = f(mu); }
  assert.ok(SH.BODY_FRAGMENT.includes('float day = terminatorDay(mu0);') && !/max\(mu0, 0\.0\)/.test(SH.BODY_FRAGMENT));
  assert.ok(SH.TILE_FRAGMENT.includes('float day = terminatorDay(dot(n, uSunDir));'));
  assert.ok(SH.TILE_EARTHX_FRAGMENT.includes('float day = terminatorDay(dot(dS, uSunBody));'));
  assert.ok(SH.TILE_RELIEF_FRAGMENT.includes('terminatorDay(dot(nB, uSunBody))'));
  assert.ok(SH.CLOUD_FRAGMENT.includes('float day = terminatorDay(min((mu0 - SUNSET_MU0) / (1.0 - SUNSET_MU0), 1.0));'));
  for (const src of [SH.BODY_FRAGMENT, SH.TILE_FRAGMENT, SH.TILE_EARTHX_FRAGMENT, SH.CLOUD_FRAGMENT]) assert.ok(src.includes(`const float W = ${w};`));
  // The JS twin of the clouds' light uses it too: smooth into the night as well.
  const c = (mu) => SH.cloudShade(mu)[1];
  near((c(SH.CLOUD_SUNSET_MU0 + h) - c(SH.CLOUD_SUNSET_MU0)) / h, 0, 1e-3, 'clouds: zero slope where their Sun sets');
});

await test('clouds: their coarse levels (0-1) load right after the colour\'s coarse levels, before the colour\'s finer ones; finer cloud levels and the other data stay behind all the colour; the clouds are hazed by the same air as the ground, clear sky untouched', async () => {
  const P = (l, o = 0) => l * 1e6 + o;   // a colour tile's priority (resolve)
  for (const l of [0, 1]) {
    const p = BS.extraPriority('clouds', l, 50);
    assert.ok(p > P(1, 999) && p < P(2, 0), `clouds level ${l}: after colour 0-1, before colour 2: ${p}`);
  }
  assert.ok(BS.extraPriority('clouds', 0, 5) < BS.extraPriority('clouds', 1, 0), 'coarse first');
  assert.ok(BS.extraPriority('clouds', 2, 0) >= BS.AUX_PRIORITY && BS.extraPriority('earthx', 0, 0) >= BS.AUX_PRIORITY && BS.extraPriority('aux', 0, 0) >= BS.AUX_PRIORITY);
  // In a stream: colour to level 2 and clouds to level 1 wanted in one frame; with one fetch slot the order is colour 0-1,
  // clouds 0-1, then colour 2.
  /** @type {string[]} */ const order = [];
  const s = BS.createTileStream({ tier: 'desktop', gpu: fakeGpu(), now: () => 0, fetchJson: async () => cloudsIndex('earth', 2, 1),
    fetchImage: async (url) => { order.push(url); return {}; } });
  s.setSources([{ body: 'earth', url: 'T/earth/index.json', sha256: '0'.repeat(64) }]);
  s.activate('earth');
  await settle();
  const R = 6378137, params = { radius: R, eye: [1.3 * R, 0, 0], forward: [-1, 0, 0], fovY: 0.8, aspect: 1, viewportPx: 1000 };
  for (let i = 0; i < 60; i++) {
    s.beginFrame();
    const col = s.select('earth', params);
    for (let k = 0; k < col.count; k++) s.resolve('earth', col.level[k], col.face[k], col.x[k], col.y[k], k);
    const cl = s.selectChannel('earth', 'clouds', params);
    for (let k = 0; k < cl.count; k++) s.resolveExtra('clouds', 'earth', cl.level[k], cl.face[k], cl.x[k], cl.y[k], k);
    s.endFrame();
    await settle();
  }
  const kind = (u) => (/clouds\//.test(u) ? 'c' : 'k') + u.match(/\/(\d)\/\d\//)[1];
  const seq = order.map(kind);
  const lastCoarseColour = Math.max(seq.lastIndexOf('k0'), seq.lastIndexOf('k1')), firstClouds = seq.findIndex((k) => k[0] === 'c');
  const firstColour2 = seq.indexOf('k2'), lastCoarseClouds = Math.max(seq.lastIndexOf('c0'), seq.lastIndexOf('c1'));
  assert.ok(firstClouds > 0 && firstColour2 > 0, seq.join(' '));
  // The far side's level-0 colour (the mean colour) may come later; the near coarse colour comes first, then the clouds.
  assert.ok(seq.indexOf('k1') < firstClouds && lastCoarseClouds < firstColour2 + 8, `colour 0-1, then clouds 0-1, then colour 2: ${seq.join(' ')}`);
  assert.ok(lastCoarseColour >= 0);
  s.dispose();
  // The clouds' program hazes them (atmAerial in the cloud frame) and draws nothing where there is no cloud.
  const SH = await import('../js/universe/shaders/bodies.js');
  const F = SH.CLOUD_FRAGMENT, V = SH.CLOUD_VERTEX;
  assert.ok(V.includes('vCloud = p;') && F.includes('uniform float uAtmOn;') &&
    F.includes('vec3 col = c > 0.0 ? atmAerial(cloudShade(vMu0), normalize(vCloud * inv), uEyeBody * inv, uSunBody) : vec3(0.0);') &&
    F.includes('outColour = vec4(col, c);'));
  // layers/bodies.js binds the air for the clouds in the cloud frame (bindAir with the drifted rotation).
  const src = (await import('node:fs')).readFileSync(new URL('../js/universe/layers/bodies.js', import.meta.url), 'utf8');
  assert.ok(/bindAir\(u, id, fs, at, aM, mc, d\);/.test(src));
});

// Saturn's rings from the measured profile, end to end: rings.py's fragment (here its MADE-UP fixture,
// tests/fixtures/universe-rings, written by `rings.py --fixture`) gives the meta.json entry; ringProfileMeta reads it
// and acceptProfileMeta takes it; the scene fetches it only on approach (not at first open), hands it to the rings
// and to the globe's ring shadow; the card says which profile is drawn and what "Real data only" leaves out.
await test('Saturn\'s rings: the published saturn_rings profile (rings.py fixture) is read from its meta.json entry, loaded only on approach, drawn by the rings and their shadow, and the card says so', async () => {
  const R = await import('../js/universe/layers/rings.js');
  const S = await import('../js/universe/scene.js');
  const frag = JSON.parse(readFileSync(new URL('./fixtures/universe-rings/manifest-rings.json', import.meta.url), 'utf8'));
  const info = frag.images['saturn_rings_profile.png'];
  assert.equal(info.layer, R.RINGS_PROFILE_LAYER);
  // The meta.json entry assemble writes from it (meta.describe_file: width, height, media_type, simulated false).
  const entry = { id: 'saturn_rings_profile', layer: 'saturn_rings', format: 'image', simulated: false, width: 4096, height: 1,
    media_type: 'image/png', license: info.license, credit_ids: info.credit_ids, profile: info.profile };
  const m = R.ringProfileMeta(entry);
  assert.deepEqual(m, { format: R.RING_PROFILE_FORMAT, inner_km: R.RING_INNER_KM, outer_km: R.RING_OUTER_KM, width: 4096, simulated: false });
  assert.ok(R.acceptProfileMeta(m), 'the fixture\'s entry is a profile the layer draws');
  for (const bad of [{ height: 2 }, { layer: 'saturn_color' }, { profile: { ...info.profile, colour_illustrative: false } }, { profile: null }]) {
    assert.equal(R.ringProfileMeta({ ...entry, ...bad }), null, JSON.stringify(bad));
  }
  for (const bad of [{ simulated: true }, { width: 64 }, { profile: { ...info.profile, inner_km: 70000 } }, { profile: { ...info.profile, format: 'x' } }]) {
    assert.ok(!R.acceptProfileMeta(R.ringProfileMeta({ ...entry, ...bad })), JSON.stringify(bad));
  }
  assert.equal(R.ringProfileMeta(undefined), null);
  // The fixture PNG: one row of 4096 RGBA texels (IHDR), as the format says.
  const png = readFileSync(new URL('./fixtures/universe-rings/saturn_rings_profile.png', import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25]], [4096, 1, 8, 6]);
  // Not at first open: an approach layer, never among the layers loaded with the map (tools/universe/first_open.mjs).
  assert.ok(S.SCENE_APPROACH_LAYERS.includes('saturn_rings') && !S.SCENE_OTHER_LAYERS.includes('saturn_rings'));
  assert.ok(R.RINGS_PROFILE_APPROACH_PX > 1 && R.RINGS_PROFILE_APPROACH_PX < 40, 'before the Saturn map (40 px), after a dot');
  // The layer: a null entry (none, or not a profile) leaves the illustrative one; the card follows; "Real data only"
  // drops the simulated close-up detail and says so.
  const uniforms = new Proxy({}, { get: (t, k) => k });
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? k : () => ({})) });
  const renderer = /** @type {any} */ ({ gl, program: () => ({ handle: {}, attributes: {}, uniforms }), vertexArray: () => ({}), buffer: () => ({}),
    free: () => {}, texture: () => ({}), bindFrame: () => {}, bindLocal: () => {} });
  const layer = R.createRingsLayer();
  layer.init(renderer);
  const img = /** @type {any} */ ({ width: 4096, height: 1 });
  assert.equal(layer.setProfile(img, R.ringProfileMeta({ ...entry, height: 2 })), false);
  assert.ok(layer.illustrative() && layer.cardNote().startsWith(R.RINGS_CARD_NOTE));
  layer.setRealOnly(true);
  assert.ok(layer.cardNote().includes(R.RINGS_DETAIL_NOTE_REAL_ONLY) && /illustrative/.test(layer.cardNote()), layer.cardNote());
  layer.setRealOnly(false);
  assert.equal(layer.setProfile(img, R.ringProfileMeta(entry)), true);
  assert.equal(layer.cardNote(), `${R.RINGS_CARD_NOTE_MEASURED} ${R.RINGS_DETAIL_NOTE}`);
  assert.ok(/optical depth real/.test(R.RINGS_CARD_NOTE_MEASURED) && /colour illustrative/.test(R.RINGS_CARD_NOTE_MEASURED));
  assert.ok(/simulated/.test(R.RINGS_DETAIL_NOTE_REAL_ONLY) && /left out/.test(R.RINGS_DETAIL_NOTE_REAL_ONLY));
  const src = (/** @type {string} */ f) => readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.ok(src('../js/universe/layers/rings.js').includes('gl.uniform1f(u.uDetail, realOnly ? 0 : sys.detail);'));
  // The scene: one picture for both the rings and the globe's ring shadow, only with an entry the rings take; the
  // approach test; "Real data only" reaches the rings. The loader keeps a PNG's alpha as data (not premultiplied).
  const scene = src('../js/universe/scene.js');
  assert.ok(/if \(layer === RINGS_PROFILE_LAYER\) \{\s*if \(!rings\.setProfile\(image, ringProfileMeta\(info\?\.file\)\)\) return false;\s*bodies\.setRingProfile\(image\);/.test(scene));
  assert.ok(scene.includes("(layer === RINGS_PROFILE_LAYER && bodies.apparentPx('saturn') >= RINGS_PROFILE_APPROACH_PX)") && scene.includes('rings.setRealOnly(realOnly);'));
  assert.ok(src('../js/universe/loader.js').includes("premultiplyAlpha: 'none'"));
});

// --------------------------------------------- the planets' moons (BODIES-PLAN 16) ---
// js/universe/moons.js (Kepler positions, planes, synchronous frames, cards, culling), bodies.js MOON_BODIES,
// solarsystem.js (positions, frames, orbits, markers), markers.js parentMinPx, scale.js objectCard, layers/bodies.js.

await test('universe/moons: Kepler by hand, the reference plane\'s axes, periods, every moon in its plane and turning the right way', async () => {
  const M = await import('../js/universe/moons.js');
  // Kepler's equation: e = 0 is the identity; M = 90 degrees, e = 0.1 gives E = 1.6703 rad (by hand: E = M + e sin E, iterated).
  assert.equal(M.solveKepler(1.234, 0), 1.234);
  const E = M.solveKepler(Math.PI / 2, 0.1);
  assert.ok(Math.abs(E - 0.1 * Math.sin(E) - Math.PI / 2) < 1e-13 && Math.abs(E - 1.6703) < 1e-4, `E ${E}`);
  assert.ok(Math.abs(M.solveKepler(3, 0.9) - 0.9 * Math.sin(M.solveKepler(3, 0.9)) - 3) < 1e-12, 'a high eccentricity converges');
  // The plane's axes: pole at RA 0, Dec 90 (the ICRF pole): its node on the equator is RA 90 (+Y), Q = P x N is -X.
  const ax = M.planeAxes(0, 90);
  assert.ok(Math.hypot(ax.N[0], ax.N[1] - 1, ax.N[2]) < 1e-12 && Math.hypot(ax.Q[0] + 1, ax.Q[1], ax.Q[2]) < 1e-12 && Math.abs(ax.P[2] - 1) < 1e-12);
  // A made-up orbit in that plane, by hand: a = 1000 km, e = 0.5, periapsis along the node (+Y) at the epoch.
  const toy = { id: 'toy', parent: 'x', plane: { raDeg: 0, decDeg: 90, from: 'x' }, aKm: 1000, e: 0.5, periDeg: 0, meanAnomalyDeg: 0,
    incDeg: 0, nodeDeg: 0, meanMotionDegPerDay: 90, nodeRateDegPerDay: 0, periRateDegPerDay: 0, worstDeg: 1, source: 'x', verified: false,
    table: /** @type {any} */ ({ a: 1000, P: 4 }) };
  const epoch = new Date(Date.UTC(2000, 0, 1, 12) - 69184);
  const at = (days) => M.moonOffsetM(toy, new Date(epoch.getTime() + days * 86400000));
  const near = (p, q, tol = 1e-6) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < tol;
  assert.ok(near(at(0), [0, 500e3, 0]), `periapsis a(1 - e) along the node: ${at(0)}`);
  assert.ok(near(at(2), [0, -1500e3, 0]), `half a period later, apoapsis a(1 + e) opposite: ${at(2)}`);
  // A quarter period (M = 90 degrees): E = 1.6703 by hand above for e = 0.1; here e = 0.5: x = a(cos E - e), y = a sqrt(1 - e^2) sin E.
  const E5 = M.solveKepler(Math.PI / 2, 0.5), q = [-(1000e3 * Math.sqrt(0.75) * Math.sin(E5)), 1000e3 * (Math.cos(E5) - 0.5), 0];
  assert.ok(near(at(1), q, 1e-3), `a quarter period: ${at(1)} vs ${q}`);
  assert.ok(near(at(4), at(0), 1e-3), 'one period brings it back');
  // Every moon: its period is its mean motion's (to 0.3%), and one period later it is back within its precession.
  const date = new Date('2026-12-05T00:00:00Z');
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const el of M.MOON_ELEMENTS) {
    assert.equal(el.verified, true, `${el.id}: fitted to and measured against Horizons (run ${M.MOON_FIT_RUN})`);
    // The mean longitude's period against JPL's printed P: Saturn's, Uranus's and Charon's agree to 1e-6; Mars's, Jupiter's and
    // Triton's P are printed otherwise (Io 1.762732 for its 1.769138 days: the mean anomaly's period with Io's fast apsides).
    const lam = el.meanMotionDegPerDay + el.periRateDegPerDay + el.nodeRateDegPerDay;
    assert.ok(Math.abs(360 / lam / el.table.P - 1) < 8e-3, `${el.id}: P ${el.table.P} vs 360 / mean longitude rate ${360 / lam}`);
    const p0 = M.moonOffsetM(el, date), p1 = M.moonOffsetM(el, new Date(date.getTime() + 360 / lam * 86400000));
    const turn = Math.acos(Math.min(1, dot(p0, p1) / Math.hypot(...p0) / Math.hypot(...p1))) * 180 / Math.PI;
    // (Precession moves the ellipse a little in one turn: under a degree even for Phobos, whose periapsis turns once in 1.1 years.)
    assert.ok(turn < 1, `${el.id}: back in one period (${turn.toFixed(4)} degrees)`);
    // In its plane: over 30 years the moon is never further from its reference plane than its inclination (prograde) or
    // 180 - inclination (retrograde), and its distance stays within a(1 +- e).
    const { P } = M.planeAxes(el.plane.raDeg, el.plane.decDeg);
    const tilt = el.incDeg > 90 ? 180 - el.incDeg : el.incDeg;
    for (let k = 0; k < 60; k++) {
      const p = M.moonOffsetM(el, new Date(date.getTime() + k * 183 * 86400000 + k * 3.7e6)), r = Math.hypot(...p);
      const off = Math.abs(Math.asin(dot(p, P) / r)) * 180 / Math.PI;
      assert.ok(off <= tilt + 1e-6, `${el.id}: ${off.toFixed(4)} degrees from its plane (inclination ${el.incDeg})`);
      assert.ok(r >= el.aKm * 1000 * (1 - el.e) * (1 - 1e-9) && r <= el.aKm * 1000 * (1 + el.e) * (1 + 1e-9), `${el.id}: r`);
    }
    // Prograde about the plane's pole, except Triton (retrograde, about 157 degrees).
    const sense = dot(M.orbitPole(el, date), P);
    const cosTilt = Math.cos(tilt * Math.PI / 180) - 1e-9;   // the orbit's pole leans from the plane's by its inclination
    assert.ok(el.id === 'triton' ? sense < -0.9 && -sense >= cosTilt : sense >= cosTilt, `${el.id}: turning ${sense > 0 ? 'forwards' : 'backwards'}`);
  }
  // The orbit line holds the moon: its place lies on its orbit (to a fraction of a percent of a).
  const io = M.moonElementsById('io'), ring = M.moonOrbitM(io, date, 256), p = M.moonOffsetM(io, date);
  let best = Infinity;
  for (let k = 0; k < 256; k++) best = Math.min(best, Math.hypot(ring[k * 3] - p[0], ring[k * 3 + 1] - p[1], ring[k * 3 + 2] - p[2]));
  assert.ok(best < 0.013 * io.aKm * 1000, `Io on its orbit line: ${(best / 1000).toFixed(0)} km`);
  // The systems: Mars 2, Jupiter 4, Saturn 7, Uranus 5, Neptune 1, Pluto 1.
  assert.deepEqual(Object.fromEntries(Object.entries(M.MOON_SYSTEMS).map(([k, v]) => [k, v.length])),
    { mars: 2, jupiter: 4, saturn: 7, uranus: 5, neptune: 1, pluto: 1 });
});

await test('universe/moons: synchronous frames face the parent about the IAU pole; the two memories cross-checked; Earth and Moon unchanged', async () => {
  const SS = await import('../js/universe/solarsystem.js');
  const M = await import('../js/universe/moons.js');
  const { MOON_BODIES, BODIES, bodyById } = await import('../js/universe/bodies.js');
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  for (const iso of ['2026-12-05T00:00:00Z', '2000-01-01T12:00:00Z', '2041-07-19T06:00:00Z']) {
    const date = new Date(iso), ss = SS.solarSystemAt(date);
    for (const b of MOON_BODIES) {
      const m = ss.moons.rotations[b.id], x = m.slice(0, 3), y = m.slice(3, 6), z = m.slice(6, 9);
      for (const [u, v, w] of [[x, x, 1], [y, y, 1], [z, z, 1], [x, y, 0], [y, z, 0], [x, z, 0]]) assert.ok(Math.abs(dot(u, v) - w) < 1e-12, `${b.id} orthonormal`);
      assert.ok(Math.abs(dot(cross(x, y), z) - 1) < 1e-12, `${b.id} right-handed`);
      // +Z is the IAU pole of the moment, +X toward the parent: the parent lies in the X-Z plane, in front.
      const { alpha0, delta0 } = SS.iauAngles(b.rotation, date), r = Math.PI / 180;
      const pole = [Math.cos(delta0 * r) * Math.cos(alpha0 * r), Math.cos(delta0 * r) * Math.sin(alpha0 * r), Math.sin(delta0 * r)];
      assert.ok(dot(z, pole) > 1 - 1e-12, `${b.id}: north is the IAU pole`);
      const at = ss.positionsM[b.id], par = ss.positionsM[b.parent], to = par.map((v, k) => v - at[k]), n = Math.hypot(...to);
      assert.ok(Math.abs(dot(y, to) / n) < 1e-9 && dot(x, to) / n > 0.99, `${b.id}: longitude 0 faces ${b.parent} (${(Math.acos(dot(x, to) / n) / r).toFixed(2)} degrees)`);
      // Synchronous: the IAU's W turns at the mean motion (backwards about IAU north for Uranus's moons and Triton).
      const el = M.moonElementsById(b.id);
      // (Independent: the IAU's W rate, pck00011, against the mean longitude's rate fitted to Horizons: within 3e-6, Triton 5e-5.)
      const lam = el.meanMotionDegPerDay + el.periRateDegPerDay + el.nodeRateDegPerDay;
      assert.ok(Math.abs(Math.abs(b.rotation.w[1]) / lam - 1) < 1e-4, `${b.id}: W rate ${b.rotation.w[1]}, mean longitude rate ${lam}`);
      assert.ok(Math.sign(b.rotation.w[1]) === Math.sign(dot(M.orbitPole(el, date), z)), `${b.id}: spins the way it orbits`);
    }
  }
  // A cross-check of two independent sources: where the IAU's W (pck00011, verified) puts the parent (the moon's own +X)
  // against the moon's place from the elements fitted to Horizons. Within 8 degrees for every moon at 1990, 2000, 2026 and 2050,
  // but Mimas: its 2:1 resonance with Tethys swings it about 44 degrees along its orbit (the elements' libration term),
  // which the W kept in bodies.js leaves out.
  let ss = SS.solarSystemAt(new Date('2026-12-05T00:00:00Z'));
  for (const iso of ['1990-01-01T00:00:00Z', '2000-01-01T12:00:00Z', '2049-12-31T00:00:00Z', '2026-12-05T00:00:00Z']) {
    const date = new Date(iso);
    ss = SS.solarSystemAt(date);
    for (const b of MOON_BODIES) {
      const iauX = SS.iauRotation(b.rotation, date).slice(0, 3);
      const at = ss.positionsM[b.id], par = ss.positionsM[b.parent], to = par.map((v, k) => v - at[k]), n = Math.hypot(...to);
      const off = Math.acos(Math.max(-1, Math.min(1, dot(iauX, to) / n))) * 180 / Math.PI;
      assert.ok(off < (b.id === 'mimas' ? 60 : 8), `${b.id} ${iso}: the elements and the IAU W disagree by ${off.toFixed(1)} degrees`);
    }
  }
  // Charon: within 2 degrees of Pluto's prime meridian (which by the IAU's definition faces it), at its distance.
  const plutoX = ss.rotations.pluto.slice(0, 3), ch = ss.positionsM.charon.map((v, k) => v - ss.positionsM.pluto[k]);
  assert.ok(dot(plutoX, ch) / Math.hypot(...ch) > Math.cos(2 * Math.PI / 180) && Math.abs(Math.hypot(...ch) / 19596e3 - 1) < 1e-3);
  // The physical table: 20 moons, three radii a >= b >= c with the mean radius between, a parent that is a body.
  assert.equal(MOON_BODIES.length, 20);
  for (const b of MOON_BODIES) {
    const [a, bb, c] = b.shapeKm;
    assert.ok(a >= bb && bb >= c && b.radiusKm <= a * 1.0001 && b.radiusKm >= c * 0.9999 && b.equatorialRadiusKm === a && b.polarRadiusKm === c, b.id);
    assert.ok(b.kind === 'moon' && b.synchronous && b.verified === true && BODIES.some((x) => x.id === b.parent), b.id);
    assert.equal(bodyById(b.id), b);
  }
  assert.ok(MOON_BODIES.find((b) => b.id === 'phobos').shapeKm[0] / MOON_BODIES.find((b) => b.id === 'phobos').shapeKm[2] > 1.4, 'Phobos is triaxial');
  // Earth's Moon is not touched: still BODIES' 'moon', its own frame and place.
  assert.ok(!MOON_BODIES.some((b) => b.id === 'moon') && Object.keys(ss.rotations).sort().join() === BODIES.map((b) => b.id).sort().join());
  assert.deepEqual(ss.rotations.moon, SS.moonRotation(ss.positionsM.moon));
});

await test('universe/moons: cards say what is real and what is to verify; markers and globes stay out of the overview', async () => {
  const M = await import('../js/universe/moons.js');
  const SS = await import('../js/universe/solarsystem.js');
  const { bodyById } = await import('../js/universe/bodies.js');
  const { objectCard } = await import('../js/universe/scale.js');
  const MK = await import('../js/universe/markers.js');
  const { frameState } = await import('../js/universe/camera.js');
  const note = (id) => M.moonCardNote(bodyById(id), M.moonElementsById(id), bodyById(bodyById(id).parent));
  const io = note('io');
  assert.match(io, /^Moon of Jupiter\. Radius: 1,821 km\. Orbit: about 421,800 km from Jupiter's centre \(5\.9 Jupiter radii\), once every 42\.3 hours\./);
  for (const want of ['synchronous', 'Position approximate: from mean orbital elements fitted to NASA JPL Horizons, within 0.6 degrees of Horizons\' place 1990-2050',
    'surface not drawn yet', 'eclipsed by nothing']) assert.ok(io.includes(want), want);
  assert.ok(!/discover/i.test(io) && !/to verify/.test(io), 'no discovery line (not sourced); nothing left to verify');
  assert.match(note('phobos'), /Size: 13\.0 x 11\.4 x 9\.1 km, drawn as that ellipsoid, its long axis toward Mars\./);
  assert.match(note('triton'), /backwards \(retrograde\), tilted about 157 degrees/);
  assert.match(note('mimas'), /within 1\.1 degrees of Horizons' place 1990-2050, its resonant swing along the orbit included/);
  assert.match(note('miranda'), /within 1\.8 degrees/);
  assert.match(note('tethys'), /Radius: 536\.3 km\./);
  assert.match(note('titan'), /once every 15\.95 days/);
  // The card's head: "Moon of Jupiter", modelled, its place and size to verify; no size line from meta.json.
  const ss = SS.solarSystemAt(new Date('2026-12-05T00:00:00Z'));
  const ioMarker = ss.markers.find((m) => m.id === 'body:io');
  const card = objectCard(ioMarker, null, { posM: ioMarker.posM });
  assert.equal(card.what, 'Moon of Jupiter');
  assert.equal(card.status, 'modelled');
  assert.match(card.statusLine, /mean orbital elements about its planet, fitted to NASA JPL Horizons: approximate \(the note says how close\); its size is from NASA JPL\./);
  assert.equal(objectCard(ss.markers.find((m) => m.id === 'body:moon'), null, { posM: ss.positionsM.moon }).what, "Earth's moon", 'Earth\'s Moon unchanged');
  // Culling: nothing until the planet is MOON_PARENT_MIN_PX on screen; a small moon is a dimmed disc, never brighter than lit.
  assert.equal(M.moonGate(0.5), 0);
  assert.equal(M.moonGate(3), 1);
  assert.deepEqual(M.moonPoint(0.01, 0), { drawPx: 0, light: 0 });
  assert.deepEqual(M.moonPoint(5, 1), { drawPx: 5, light: 1 });
  const tiny = M.moonPoint(0.1, 1);
  assert.ok(tiny.drawPx === M.MOON_POINT_PX && tiny.light === M.MOON_POINT_FLOOR, 'a far moon: a floor-lit disc of MOON_POINT_PX');
  const half = M.moonPoint(0.9, 1);
  assert.ok(Math.abs(half.light - Math.max(M.MOON_POINT_FLOOR, (0.9 / M.MOON_POINT_PX) ** 2)) < 1e-12 && half.light < 1);
  // Orbit lines give way close to the planet (its rings and face are the view there).
  assert.ok(M.moonOrbitParentFade(30) === 1 && M.moonOrbitParentFade(M.MOON_ORBIT_PARENT_FADE.to) === 0 &&
    M.moonOrbitParentFade(60) > 0 && M.moonOrbitParentFade(60) < 1);
  const third = M.moonPoint(1.3, 1);   // above the floor: light falls with the true area
  assert.ok(Math.abs(third.light - (1.3 / M.MOON_POINT_PX) ** 2) < 1e-12 && third.light > M.MOON_POINT_FLOOR);
  // The markers: one per moon, its parent the planet, named only once the planet is large on screen.
  const moons = ss.markers.filter((m) => m.kind === 'moon');
  assert.equal(moons.length, 20);
  assert.ok(moons.every((m) => m.parentId === `body:${bodyById(m.id.slice(5)).parent}` && m.parentMinPx === M.MOON_PARENT_MIN_PX));
  const all = [...MK.FIXED_MARKERS, ...ss.markers];
  const view = { cssW: 1280, cssH: 800 };
  const overview = frameState({ focus: ss.positionsM.sun, logD: 12.85, yaw: 0.6, pitch: 0.5 }, view, { sunM: ss.positionsM.sun });
  const shownOver = MK.placeMarkers(overview, all).map((p) => p.marker.id);
  assert.ok(shownOver.includes('body:jupiter') && !shownOver.some((id) => moons.some((m) => m.id === id)), `no moon named in the overview: ${shownOver}`);
  const nearJ = frameState({ focus: ss.positionsM.jupiter, logD: 9.6, yaw: 0.6, pitch: 0.3 }, view, { sunM: ss.positionsM.sun });
  const shownJ = MK.placeMarkers(nearJ, all).map((p) => p.marker.name);
  for (const n of ['Io', 'Europa', 'Ganymede', 'Callisto']) assert.ok(shownJ.includes(n), `${n} named near Jupiter: ${shownJ}`);
  assert.ok(!shownJ.includes('Titan'), 'not Saturn\'s moons');
  // A tap in the overview on Jupiter picks Jupiter, never a moon in front of it.
  const jp = MK.placeMarkers(overview, all), jAt = jp.find((p) => p.marker.id === 'body:jupiter');
  assert.equal(MK.pickMarker(overview, all, jp, jAt.x, jAt.y).id, 'body:jupiter');
});

await test('universe/layers/bodies: the moons cost nothing in the overview; near Jupiter its four moons are drawn, with orbits; triaxial Phobos', async () => {
  const { createBodiesLayer, MOON_ORBIT_STEP_M } = await import('../js/universe/layers/bodies.js');
  const SS = await import('../js/universe/solarsystem.js');
  const { frameState } = await import('../js/universe/camera.js');
  const noop = () => {};
  const calls = [];
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? 0
    : k === 'uniform3f' ? (u, a, b, c) => calls.push(['3f', u, a, b, c]) : noop) });
  const uniforms = new Proxy({}, { get: (t, k) => k });
  const program = () => ({ handle: {}, attributes: {}, uniforms });
  const locals = [];
  const renderer = /** @type {any} */ ({ gl, program, vertexArray: () => ({}), buffer: () => ({}), free: noop, texture: () => ({}),
    bindFrame: noop, bindLocal: (p, fs, at, unit) => locals.push({ at, unit }), bindLattice: noop });
  const layer = /** @type {any} */ (createBodiesLayer({ tiles: { tier: 'phone' } }));
  layer.init(renderer);
  const date = new Date('2026-12-05T00:00:00Z'), ss = SS.solarSystemAt(date);
  layer.setState(ss);
  assert.equal(layer.stats().moons.orbitsBuilt, 20, 'every moon\'s orbit uploaded once');
  assert.ok(Math.abs(Math.max(...Object.values(ss.moons.orbitsM).flatMap((o) => [...o].map(Math.abs)))) / MOON_ORBIT_STEP_M < 2 ** 31, 'int32 lattice');
  const view = { cssW: 390, cssH: 844 };
  const fsOver = frameState({ focus: ss.positionsM.sun, logD: 12.85, yaw: 0.6, pitch: 0.5 }, view, { sunM: ss.positionsM.sun });
  layer.prepare(fsOver);
  layer.opaque(fsOver, { kind: 'opaque' });
  const over = layer.stats().moons;
  assert.deepEqual([over.parents, over.globes.length, over.orbits.length, over.drawn], [[], 0, 0, 0], 'nothing of any moon in the overview');
  assert.equal(layer.stats().drawn, 11, 'the Sun, eight planets, Pluto and the Moon, as before');
  // Near Jupiter (its system fills the phone's view): Jupiter's four, lit, each a globe or a dimmed disc; their orbits.
  const fsJ = frameState({ focus: ss.positionsM.jupiter, logD: 9.6, yaw: 0.6, pitch: 0.3 }, view, { sunM: ss.positionsM.sun });
  layer.prepare(fsJ);
  locals.length = 0;
  layer.opaque(fsJ, { kind: 'opaque' });
  const near = layer.stats().moons;
  assert.deepEqual(near.parents, ['jupiter']);
  assert.deepEqual(near.globes.map((g) => g.id), ['io', 'europa', 'ganymede', 'callisto']);
  assert.ok(near.globes.every((g) => g.light > 0 && g.light <= 1) && near.drawn === 4, JSON.stringify(near));
  assert.deepEqual(near.orbits.map((o) => o.id), ['io', 'europa', 'ganymede', 'callisto']);
  assert.ok(near.orbits.every((o) => o.alpha > 0 && o.alpha <= 0.3));
  assert.ok(/Moon of Jupiter/.test(layer.cardNote('io')), 'the card');
  assert.ok(layer.apparentPx('ganymede') > 0, 'a moon\'s size on screen');
  // Phobos up close: an ellipsoid (1, b/a, c/a) of its true size.
  const fsP = frameState({ focus: ss.positionsM.phobos, logD: 4.8, yaw: 0.6, pitch: 0.3 }, view, { sunM: ss.positionsM.sun });
  layer.prepare(fsP);
  calls.length = 0; locals.length = 0;
  layer.opaque(fsP, { kind: 'opaque' });
  const shape = calls.filter((c) => c[1] === 'uShape').map((c) => c.slice(2));
  assert.ok(shape.some((s) => Math.abs(s[1] - 11.4 / 13) < 1e-9 && Math.abs(s[2] - 9.1 / 13) < 1e-9), `Phobos triaxial: ${JSON.stringify(shape.slice(-3))}`);
  assert.ok(locals.some((l) => l.at === ss.positionsM.phobos && Math.abs(l.unit - 13000) < 1e-6), 'drawn at its true size up close');
  // A moon far below a pixel is a MOON_POINT_PX disc: its drawn radius grows, its light falls.
  const fsJfar = frameState({ focus: ss.positionsM.jupiter, logD: 10.4, yaw: 0.6, pitch: 0.3 }, view, { sunM: ss.positionsM.sun });
  layer.prepare(fsJfar);
  const far = layer.stats().moons.globes;
  assert.ok(far.length === 4 && far.every((g) => g.truePx < 1.5 && g.light < 1), JSON.stringify(far));
});

await test('Venus: its tiles land the right way round: the IAU frame is right-handed about the north pole (+Y = 90 E), Venus turns retrograde (W decreasing), and an east-positive map is put on unmirrored', async () => {
  const SS = await import('../js/universe/solarsystem.js');
  const { BODIES: B } = await import('../js/universe/bodies.js');
  const BTJ = await import('../js/universe/bodytiles.js');
  const venus = B.find((b) => b.id === 'venus');
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const col = (m, i) => [m[3 * i], m[3 * i + 1], m[3 * i + 2]];
  const t0 = new Date('2026-12-05T00:00:00Z'), t1 = new Date('2026-12-06T00:00:00Z');
  const m0 = SS.iauRotation(venus.rotation, t0), m1 = SS.iauRotation(venus.rotation, t1);
  const x = col(m0, 0), y = col(m0, 1), z = col(m0, 2);
  // Right-handed (det +1): longitude 90 E (+Y) is the pole crossed with longitude 0 (+X).
  cross(x, y).forEach((v, i) => near(v, z[i], 1e-12, 'x cross y = z'));
  cross(z, x).forEach((v, i) => near(v, y[i], 1e-12, '+Y = pole x prime meridian: east is counter-clockwise seen from the north'));
  // +Z is the IAU north pole (alpha0 272.76, delta0 67.16: the pole north of the invariable plane, not the spin's own).
  const r = Math.PI / 180, a0 = 272.76 * r, d0 = 67.16 * r;
  [Math.cos(d0) * Math.cos(a0), Math.cos(d0) * Math.sin(a0), Math.sin(d0)].forEach((v, i) => near(v, z[i], 1e-12, 'pole'));
  // Retrograde: in a day the prime meridian turns clockwise about that pole (W falls by 1.48 degrees); Mars's turns the other way.
  const turn = dot(cross(x, col(m1, 0)), z);
  assert.ok(turn < 0, `Venus turns retrograde: ${turn}`);
  near(Math.asin(-turn) / r, 1.4813688, 1e-6, 'by its W rate a day');
  const mars = B.find((b) => b.id === 'mars');
  const mm0 = SS.iauRotation(mars.rotation, t0), mm1 = SS.iauRotation(mars.rotation, new Date(t0.getTime() + 3600e3));
  assert.ok(dot(cross(col(mm0, 0), col(mm1, 0)), col(mm0, 2)) > 0, 'Mars turns prograde');
  // A texel the builder files at east longitude lon (bodytiles.py lonlat_to_dir: x = cos lat cos lon, y = cos lat sin lon) is
  // found by the app's tile maths at that body direction: Ovda Regio (86 E) on the +Y face, Beta Regio (283 E) on -Y.
  // A mirrored (west-positive) reading would swap them.
  const dirOf = (lonDeg, latDeg) => [Math.cos(latDeg * r) * Math.cos(lonDeg * r), Math.cos(latDeg * r) * Math.sin(lonDeg * r), Math.sin(latDeg * r)];
  assert.equal(BTJ.dirToFace(...dirOf(85.8, -2.8)).face, 1, 'Ovda Regio: face +Y (90 E)');
  assert.equal(BTJ.dirToFace(...dirOf(282.8, 25.3)).face, 3, 'Beta Regio: face -Y (90 W)');
  // In the world: Beta Regio's direction is the prime meridian turned 282.8 degrees east (counter-clockwise) about the pole.
  const beta = dirOf(282.8, 0), w = [0, 1, 2].map((i) => m0[i] * beta[0] + m0[3 + i] * beta[1] + m0[6 + i] * beta[2]);
  near(Math.atan2(dot(cross(x, w), z), dot(x, w)) / r, 282.8 - 360, 1e-9, 'east longitude is the angle counter-clockwise from the prime meridian');
});

await test('Venus: its cloud deck by default (computed light; faint SIMULATED streaks, gone under Real data only), the card\'s switch to its radar surface tiles (no tile asked for before it, then only near), state kept, card texts', async () => {
  const { createBodiesLayer, venusCardNote } = await import('../js/universe/layers/bodies.js');
  const { BODIES: B, VENUS_DECK, SURFACE_VIEWS } = await import('../js/universe/bodies.js');
  const { venusDeck, BODY_FRAGMENT } = await import('../js/universe/shaders/bodies.js');
  // The deck: 1 without its simulated streaks; within its stated swing with them, and not flat.
  assert.equal(venusDeck([0.3, 0.4, Math.sqrt(0.75)], false), 1);
  const vals = [];
  for (let k = 0; k < 400; k++) { const lat = (k % 20 - 9.5) * 0.15, lon = k * 0.37; vals.push(venusDeck([Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)], true)); }
  assert.ok(Math.max(...vals) <= 1 + VENUS_DECK.streak + VENUS_DECK.polar + 1e-12 && Math.min(...vals) >= 1 - VENUS_DECK.streak - 1e-12, 'within its swing');
  assert.ok(Math.max(...vals) - Math.min(...vals) > VENUS_DECK.streak, 'faint structure there');
  assert.match(BODY_FRAGMENT, /uniform vec2 uDeck;/);
  assert.match(BODY_FRAGMENT, /if \(uDeck\.x > 0\.5\) surface = uTint \* venusDeck\(normalize\(vSurface\), uDeck\.y\);/);
  assert.deepEqual(SURFACE_VIEWS.venus.options.map((o) => o.label), ['Clouds', 'Surface (radar)']);
  // The layer, with fake GL: every uDeck the bodies get, and every request.
  const noop = () => {};
  const deckCalls = [];
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? 0 : k === 'isContextLost' ? () => false
    : k === 'uniform2f' ? (u, a, b) => { if (u === 'uDeck') deckCalls.push([a, b]); } : noop) });
  const uniforms = new Proxy({}, { get: (t, k) => k });
  const renderer = /** @type {any} */ ({ gl, program: () => ({ handle: {}, attributes: {}, uniforms }), vertexArray: () => ({}), buffer: () => ({}),
    free: noop, texture: () => ({}), bindFrame: noop, bindLocal: noop });
  const asked = [];
  const layer = /** @type {any} */ (createBodiesLayer({ tiles: { tier: 'phone', gpu: fakeGpu(), fetchJson: async (u) => { asked.push(u); return { ...fullIndex('venus', 1), coverage: { label: 'radar', unimaged_percent: 3.2 } }; },
    fetchImage: async (u) => { asked.push(u); return {}; }, measure: () => ({ sum: [0.3 * 256, 0.3 * 256, 0.3 * 256], n: 256, black: 0 }) } }));
  layer.init(renderer);
  const tint = B.find((b) => b.id === 'venus').tint;
  // Not named in meta.json: no switch; the deck; the card says the radar map is not published.
  assert.equal(layer.surfaceSwitch('venus'), null);
  assert.match(layer.cardNote('venus'), /not published yet/);
  layer.setTileSources([{ body: 'venus', url: 'T/venus/index.json', sha256: '0'.repeat(64), simulated: false, license: 'PD', credits: ['NASA/JPL'] }]);
  const at = { sun: [1.5e11, 0, 0], earth: [0, 0, 0], moon: [3.8e8, 0, 0], venus: [5e10, 0, 0] };
  layer.setState({ positionsM: at, orbitsAu: {} });
  const fs = (dist) => ({ eye: [at.venus[0] + dist, 0, 0], d: dist, forward: [-1, 0, 0], fy: 1 / Math.tan(0.4), cssW: 1200, cssH: 900, dpr: 1 });
  const R = 6051800;
  const sw = layer.surfaceSwitch('venus');
  assert.deepEqual(sw, { current: 'clouds', options: [{ id: 'clouds', label: 'Clouds' }, { id: 'surface', label: 'Surface (radar)' }] });
  // Close to Venus, clouds shown: nothing asked for, the deck drawn with its streaks; under Real data only without them.
  for (let i = 0; i < 6; i++) { layer.prepare(fs(2 * R)); await settle(); }
  assert.deepEqual(asked, [], 'no tile request while the clouds are shown, even near');
  assert.ok(layer.stats().tiles.frame.patches === 0 && layer.stats().views.venus === 'clouds');
  deckCalls.length = 0;
  { const f = fs(2 * R); layer.prepare(f); layer.opaque(f, { kind: 'opaque' }); }
  assert.deepEqual(deckCalls.filter(([a]) => a === 1), [[1, 1]], `one deck, its streaks on: ${JSON.stringify(deckCalls)}`);
  assert.ok(layer.illustrative('venus'), 'simulated streaks: flagged');
  const card = layer.cardNote('venus');
  assert.match(card, /^Globe: Venus's cloud deck, as the eye would see it: nearly featureless, pale yellow-white\. Not a picture/);
  assert.match(card, /SIMULATED, not measured/);
  assert.match(card, /left out under Real data only/);
  assert.match(card, /real radar map \(NASA\/JPL\), shown with the switch "Surface \(radar\)"/);
  assert.match(card, /pale haze above the cloud deck/, 'the limb haze, said');
  layer.setRealOnly(true);
  deckCalls.length = 0;
  { const f = fs(2 * R); layer.prepare(f); layer.opaque(f, { kind: 'opaque' }); }
  assert.deepEqual(deckCalls.filter(([a]) => a === 1), [[1, 0]], 'Real data only: the deck without its streaks');
  assert.ok(!layer.illustrative('venus'));
  assert.match(layer.cardNote('venus'), /Real data only: its simulated streaks are left out; one flat colour under the computed light\./);
  assert.doesNotMatch(layer.cardNote('venus'), /SIMULATED/);
  assert.ok(layer.surfaceSwitch('venus'), 'the real radar map stays offered under Real data only');
  layer.setRealOnly(false);
  // The switch: refused for a view or body without one; far from Venus, still nothing asked for.
  assert.equal(layer.setSurfaceView('venus', 'bogus'), false);
  assert.equal(layer.setSurfaceView('mars', 'surface'), false);
  assert.equal(layer.setSurfaceView('venus', 'surface'), true);
  assert.equal(layer.surfaceSwitch('venus').current, 'surface');
  for (let i = 0; i < 4; i++) { layer.prepare(fs(400 * R)); await settle(); }
  assert.deepEqual(asked, [], 'surface asked for, Venus far: nothing yet (TILE_START_PX)');
  assert.match(layer.cardNote('venus'), /^Showing the surface \(switch: Surface \(radar\)\)\. Surface: a real radar map \(NASA\/JPL\) is drawn in tiles as you come closer/);
  // Near: its index and tiles; the far colour is the radar map's mean once level 0 is in; the card is the map's, radar said.
  for (let i = 0; i < 40 && !layer.cardNote('venus').includes('A test map'); i++) { layer.prepare(fs(2 * R)); await settle(); }
  for (let i = 0; i < 10; i++) { layer.prepare(fs(2 * R)); await settle(); }
  assert.ok(asked[0] === 'T/venus/index.json' && asked.length > 1 && asked.every((u) => u.startsWith('T/venus/')), asked.slice(0, 3).join(' '));
  assert.ok(layer.stats().tiles.frame.patches > 0, 'drawn from its tiles');
  deckCalls.length = 0;
  { const f = fs(2 * R); layer.prepare(f); layer.opaque(f, { kind: 'opaque' }); }
  assert.equal(deckCalls.filter(([a]) => a === 1).length, 0, 'no deck while the surface is shown');
  const surf = layer.cardNote('venus');
  assert.match(surf, /Surface: A test map \(2002\)\./);
  assert.match(surf, /It is a radar map\./);
  assert.match(surf, /RADAR brightness map \(Magellan\), not what the eye sees/);
  assert.match(surf, /orange as the source tints it \(a false colour/);
  assert.match(surf, /3\.2% of the surface has never been imaged: shown blank \(a plain dark grey\)/);
  assert.match(surf, /the limb haze stays/);
  assert.deepEqual(layer.farTint('venus').map((v) => +v.toFixed(6)), [0.3, 0.3, 0.3], 'far: the radar map\'s mean');
  // Back to the clouds: the deck and its tint again; the tiles are no longer drawn nor asked for.
  layer.setSurfaceView('venus', 'clouds');
  const before = asked.length;
  for (let i = 0; i < 4; i++) { layer.prepare(fs(2 * R)); await settle(); }
  assert.equal(asked.length, before, 'clouds again: nothing more asked for');
  assert.equal(layer.stats().tiles.frame.patches, 0);
  assert.deepEqual(layer.farTint('venus'), tint);
  // The note itself: with and without the map named.
  assert.match(venusCardNote({ view: 'surface', realOnly: false, named: false, surface: null, credits: [] }), /^Globe: Venus's cloud deck/, 'no map: the deck whatever the view');
  layer.dispose();
});

// ------------------------------------- the moons against JPL Horizons (v168) ---
// js/universe/moons.js's elements, fitted to Horizons' places, replayed against a subset of those places
// (tests/fixtures/universe-moons/horizons.json, run 47551622822's HV lines): the angles the cards state.

await test('universe/moons: every moon within its card\'s bound of JPL Horizons 1990-2050; the bound is the measured worst, rounded up', async () => {
  const M = await import('../js/universe/moons.js');
  const fx = JSON.parse(readFileSync(new URL('./fixtures/universe-moons/horizons.json', import.meta.url), 'utf8'));
  assert.match(fx.source, /run 47551622822/);
  assert.equal(M.MOON_FIT_RUN, '47551622822');
  const toDate = (jd) => new Date((jd - 2451545.0) * 86400000 + Date.UTC(2000, 0, 1, 12) - 69184);
  const EPOCHS = [2451545.0, 2447892.5, 2461379.5, 2469807.5];
  const worst = {};
  for (const el of M.MOON_ELEMENTS) {
    const rows = fx.places[el.id];
    assert.ok(rows && rows.length >= 20, `${el.id}: places in the fixture`);
    for (const jd of EPOCHS) assert.ok(rows.some((r) => Math.abs(r[0] - jd) < 1e-6), `${el.id}: the check's epoch ${jd} is in the fixture`);
    let w = 0;
    for (const [jd, x, y, z] of rows) {
      const p = M.moonOffsetM(el, toDate(jd)).map((v) => v / 1000);
      const r = Math.hypot(...p), R = Math.hypot(x, y, z);
      const ang = Math.acos(Math.max(-1, Math.min(1, (p[0] * x + p[1] * y + p[2] * z) / r / R))) * 180 / Math.PI;
      w = Math.max(w, ang);
      assert.ok(Math.abs(r / R - 1) < 0.011, `${el.id} at JD ${jd}: distance off ${((r / R - 1) * 100).toFixed(2)}%`);
      assert.ok(ang <= el.worstDeg + 0.01, `${el.id} at JD ${jd}: ${ang.toFixed(3)} degrees from Horizons, card bound ${el.worstDeg}`);
    }
    // The fixture holds each moon's worst place over all 782: the stated bound is what was measured, not padded.
    assert.ok(w >= el.worstDeg - 0.01, `${el.id}: worst ${w.toFixed(3)} in the fixture, stated ${el.worstDeg}`);
    worst[el.id] = w;
    assert.ok(M.moonAccuracyDeg(el) >= el.worstDeg && M.moonAccuracyDeg(el) - el.worstDeg < 0.1 + 1e-9, `${el.id}: card bound rounded up`);
  }
  // The target: every moon within 10 degrees at the four epochs, most within 2; here all within 2.
  assert.ok(Object.values(worst).every((w) => w < 2), JSON.stringify(worst));
  console.log(`      worst angle from Horizons (fixture): ${Object.entries(worst).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ')}`);
  // JPL's rows as printed, kept with each moon (the check compares them with the page): Laplace frames carry their pole, and
  // the model's plane is that pole; the equatorial frames (Uranus, Neptune, Pluto) take the planet's.
  for (const el of M.MOON_ELEMENTS) {
    const t = el.table;
    assert.ok(t.ephemeris && t.epoch === '2000-01-01.5 TDB' && ['laplace', 'equatorial'].includes(t.frame), el.id);
    if (t.frame === 'laplace') assert.ok(t.ra === el.plane.raDeg && t.dec === el.plane.decDeg, `${el.id}: the plane is JPL's printed pole`);
    else assert.ok(['uranus', 'neptune', 'pluto'].includes(el.parent) && t.ra === undefined, el.id);
  }
  // Mimas's and Tethys's resonant swing: the same period (about 71 years), opposite in sense.
  const mi = M.moonElementsById('mimas').libration, te = M.moonElementsById('tethys').libration;
  assert.ok(mi && te && Math.abs(mi.periodDays / te.periodDays - 1) < 0.01 && Math.abs(mi.periodDays / 365.25 - 71) < 1.5);
  assert.ok(Math.abs(mi.ampDeg) > 40 && Math.abs(te.ampDeg) < 3 && Math.sign(mi.ampDeg) !== Math.sign(te.ampDeg));
});

await test('universe/galaxymodel, third pass (the phone pass): a short screen lifts the glow beyond the core only, so the core keeps a desktop\'s steps; measured stars crowding past the glow are kept within it', async () => {
  const G = await import('../js/universe/galaxymodel.js');
  const { GLOW_FRAGMENT } = await import('../js/universe/shaders/galaxymodel.js');
  const { readFile } = await import('node:fs/promises');
  // The screen's part of the exposure, as v160 had it inside glowExposure.
  assert.equal(G.glowScreen(800), 1);
  assert.equal(G.glowScreen(390), G.GLOW.exposureScreenRange[1]);
  for (const side of [200, 390, 600, 800, 1080, 4000]) assert.ok(Math.abs(G.glowExposure(20.9, side) - G.glowScreen(side) * G.glowExposure(20.9)) < 1e-12, `${side}`);
  // The lift by distance from the centre: the screen's whole part on a screen of 800 px or wider (a desktop's picture
  // unchanged); on a phone none in the core, the whole lift in the disc where the measured stars meet it, smooth between.
  const S = G.glowScreen(390), [r0, r1] = G.GLOW.screenLiftPc;
  for (const r of [0, 1000, 4000, 8200, 20000]) { assert.equal(G.glowScreenAt(r, 1), 1); assert.equal(G.glowScreenAt(r, 0.5), 0.5); }
  assert.ok(r1 <= 7500 && r0 >= 2 * G.SPIRAL.barHalfWidthPc, 'the bar and bulge unlifted, the Sun\'s neighbourhood (8.2 kpc) wholly');
  assert.equal(G.glowScreenAt(0, S), 1); assert.equal(G.glowScreenAt(r0, S), 1); assert.equal(G.glowScreenAt(r1, S), S); assert.equal(G.glowScreenAt(8200, S), S);
  let prev = 1;
  for (let r = 0; r <= 12000; r += 50) { const v = G.glowScreenAt(r, S); assert.ok(v >= prev && v - prev < 0.06, `${r}`); prev = v; }
  // The core's steps through the shoulder (1 - e^-x): a dust lane (1.2) against the bar's light (4), in desktop units.
  // v160's phone (everything times S) kept a sixth of the desktop's step; now the core's step is the desktop's.
  const tone = (x) => 1 - Math.exp(-x), desk = tone(4) - tone(1.2), v160 = tone(S * 4) - tone(S * 1.2);
  const now = tone(G.glowScreenAt(2000, S) * 4) - tone(G.glowScreenAt(2000, S) * 1.2);
  assert.ok(v160 < 0.2 * desk && Math.abs(now - desk) < 1e-12, `steps: desktop ${desk}, v160 ${v160}, now ${now}`);
  // The shader mirrors it: the ray's closest approach to the centre, uScreen from the layer (1 on a desktop: v160's sums).
  assert.ok(GLOW_FRAGMENT.includes('uniform float uScreen;') && GLOW_FRAGMENT.includes('float rClose = length(E + D * max(dot(-E, D), 0.0));')
    && GLOW_FRAGMENT.includes(`vec3 lit = light * uLight * (1.0 + (uScreen - 1.0) * smoothstep(${r0}.0, ${r1}.0, rClose));`));
  const layerSrc = await readFile(new URL('../js/universe/layers/galaxyglow.js', import.meta.url), 'utf8');
  assert.ok(layerSrc.includes('Math.min(1, screen)') && layerSrc.includes('gl.uniform1f(u.uScreen, Math.max(1, screen))'));
  // Crowding: the share of the light drawn before the glow that is kept: 1 where the glow outshines the measured stars or
  // where they do not follow it (near the Sun's neighbourhood), the glow's light over theirs at the rung, monotonic between.
  assert.equal(G.measuredCrowding(0.5, 0.2, 1), 1);
  assert.equal(G.measuredCrowding(0.2, 0.5, 0), 1);
  assert.ok(Math.abs(G.measuredCrowding(0.2, 0.5, 1) - 0.4) < 1e-12);
  let last = 1;
  for (let f = 0; f <= 1.0001; f += 0.05) { const k = G.measuredCrowding(0.2, 0.8, f); assert.ok(k <= last + 1e-12 && k >= 0.25 - 1e-12, `${f}`); last = k; }
  assert.ok(GLOW_FRAGMENT.includes('float keep = giveL > glowL ? 1.0 - follow + follow * glowL / giveL : 1.0;') && /outLight = vec4\([^;]*, keep\);/.test(GLOW_FRAGMENT));
  // The layer blends the screen by that share (its alpha left alone) and restores the light pass's adding; the scene adds
  // it after the Milky Way's stars, so the share acts on their light.
  assert.ok(layerSrc.includes('gl.blendFuncSeparate(gl.ONE, gl.SRC_ALPHA, gl.ZERO, gl.ONE);') && layerSrc.includes('gl.blendFunc(gl.ONE, gl.ONE);'));
  const sceneSrc = await readFile(new URL('../js/universe/scene.js', import.meta.url), 'utf8');
  assert.ok(sceneSrc.indexOf('layers.add(milkyWayGlow)') > sceneSrc.indexOf('for (const id of GALAXY_MODEL_LAYERS)'), 'the glow after the stars');
  // The ease: 0 and 1 kept (the stars as they are near; the rung's picture), monotonic, ahead of the dimming between.
  assert.equal(G.followEase(0), 0); assert.equal(G.followEase(1), 1); assert.equal(G.followEase(-1), 0); assert.equal(G.followEase(2), 1);
  let e = 0;
  for (let t = 0.05; t < 1; t += 0.05) { const v = G.followEase(t); assert.ok(v > e && v > t, `${t}`); e = v; }
  assert.ok(GLOW_FRAGMENT.includes('float follow = followEase(uStarFollow);') && GLOW_FRAGMENT.includes('followEase(follow));'));
  const sunG = G.icrsToGalactocentric([0, 0, 0]);
  assert.ok(Math.abs(G.measuredFollow(sunG[0] + 3000, sunG[1], 20.5, true) - (1 + (Math.min(1, Math.max(G.MEASURED_FOLLOW.least, G.glowDisc(sunG[0] + 3000, sunG[1]) / G.MEASURED_FOLLOW.sunLight)) - 1)
    * G.followEase((1 - G.measuredStarDim(20.5, true)) / (1 - G.MEASURED_DIM.light)))) < 1e-12);
  // The simulated stars on a short screen: lifted where the glow is (their piled-up dots held at the lift by
  // simulatedScreen), not in the core; 1 everywhere on a screen of 800 px or wider; the uniform carries the lift.
  assert.ok(Math.abs(G.simulatedLift(0, 390) - 1 / S) < 1e-12 && G.simulatedLift(8200, 390) === 1);
  for (const r of [0, 3000, 8200]) { assert.equal(G.simulatedLift(r, 800), 1); assert.equal(G.simulatedLift(r, 1080), 1); }
  const { MILKY_WAY_APPEARANCE } = await import('../js/universe/shaders/galaxymodel.js');
  assert.ok(MILKY_WAY_APPEARANCE.glsl.includes('uSimScreen * simulatedLift(length(g.xy))')
    && MILKY_WAY_APPEARANCE.glsl.includes(`return (1.0 + (uGlowScreen - 1.0) * smoothstep(${r0}.0, ${r1}.0, r)) / uGlowScreen;`));
  const fsPhone = { eye: [0, 0, 1e21], d: 1e21, origins: { SSB: [0, 0, 0] }, cssW: 390, cssH: 844 };
  assert.equal(G.milkyWayUniforms(/** @type {any} */ (fsPhone)).uGlowScreen, S);
  assert.equal(G.milkyWayUniforms(/** @type {any} */ ({ ...fsPhone, cssW: 1200, cssH: 800 })).uGlowScreen, 1);
});

// ------------------------------------------------------------- summary ---

// The small whole Earth (STATUS "Next items" 3): below the close view's gate (TILE_START_PX) and from COARSE_START_PX in
// radius, a tiled body streams its coarse levels (0 to COARSE_MAX_LEVEL) of colour, night lights and clouds (no relief),
// the tiles' share over the far picture rising with its size (uOver), so clouds and lights fade in, never pop; nothing
// while it is smaller (the overview, first open); the tile programs average a minified pixel's footprint (no mipmaps).
await test('small whole Earth: from COARSE_START_PX its coarse levels (colour, lights, clouds; no relief) stream and fade in over the far picture with its size; nothing below; Real data only honoured; the tile programs filter a minified footprint', async () => {
  const { COARSE_START_PX, COARSE_STOP_PX, COARSE_FULL_PX, COARSE_MAX_LEVEL, TILE_START_PX, TILE_STOP_PX, tileMode, coarseShare } = BS;
  assert.ok(COARSE_STOP_PX < COARSE_START_PX && COARSE_START_PX < COARSE_FULL_PX && COARSE_FULL_PX < TILE_STOP_PX && TILE_STOP_PX < TILE_START_PX);
  assert.equal(COARSE_MAX_LEVEL, 1, '6 + 24 tiles a channel at most');
  assert.equal(COARSE_START_PX, 30, '60 px across');
  // The gates and their hysteresis.
  assert.equal(tileMode(0), 'off');
  assert.equal(tileMode(COARSE_START_PX - 0.1), 'off');
  assert.equal(tileMode(COARSE_START_PX), 'coarse');
  assert.equal(tileMode(COARSE_STOP_PX + 0.1, 'coarse'), 'coarse');
  assert.equal(tileMode(COARSE_STOP_PX - 0.1, 'coarse'), 'off');
  assert.equal(tileMode(TILE_START_PX - 1, 'coarse'), 'coarse');
  assert.equal(tileMode(TILE_START_PX, 'coarse'), 'full');
  assert.equal(tileMode(TILE_STOP_PX + 1, 'full'), 'full');
  assert.equal(tileMode(TILE_STOP_PX - 1, 'full'), 'coarse');
  assert.equal(tileMode(10, 'full'), 'off');
  assert.equal(tileMode(Infinity), 'full');
  // The tiles' share: none at the gate (the far picture alone, so crossing it changes nothing), all from COARSE_FULL_PX, smooth.
  assert.equal(coarseShare(COARSE_STOP_PX), 0);
  assert.equal(coarseShare(COARSE_START_PX), 0);
  assert.equal(coarseShare(COARSE_FULL_PX), 1);
  assert.equal(coarseShare(150), 1);
  let prev = 0;
  for (let px = COARSE_START_PX; px <= COARSE_FULL_PX; px += 0.5) {
    const v = coarseShare(px);
    assert.ok(v >= prev && v - prev < 0.06, `smooth at ${px}: ${v}`);
    prev = v;
  }
  // The layer on a fake GL, recording the uniforms it sets.
  const { createBodiesLayer } = await import('../js/universe/layers/bodies.js');
  const noop = () => {};
  /** @type {any[][]} */ const calls = [];
  const gl = new Proxy({}, { get: (t, k) => (typeof k === 'string' && /^[A-Z_0-9]+$/.test(k) ? 0 : k === 'isContextLost' ? () => false
    : k === 'uniform1f' ? (u, v) => calls.push([u, v]) : noop) });
  const uniforms = new Proxy({}, { get: (t, k) => k });
  const renderer = /** @type {any} */ ({ gl, program: () => ({ handle: {}, attributes: {}, uniforms }), vertexArray: () => ({}), buffer: () => ({}),
    free: noop, texture: () => ({}), bindFrame: noop, bindLocal: noop });
  const index = (simulated = false) => {
    const j = earthxIndex('earth', 3, 3);
    j.channels.clouds = cloudsIndex('earth', 3, 3).channels.clouds;
    j.channels.aux = auxIndex('earth', 3, 3).channels.aux;
    if (simulated) j.simulated = true;
    return j;
  };
  const R = 6378137, fy = 1 / Math.tan(0.4);
  const at = (px) => R * fy * 900 / 2 / px;   // the eye's distance for Earth px in radius (CSS px, 900 px high)
  const fsAt = (px, dpr = 1) => ({ eye: [at(px), 0, 0], d: at(px), forward: [-1, 0, 0], fy, cssW: 1200, cssH: 900, dpr, time: Date.UTC(2025, 2, 20) });
  const run = async (tier, dpr) => {
    /** @type {string[]} */ const asked = [];
    const layer = /** @type {any} */ (createBodiesLayer({ tiles: { tier, gpu: fakeGpu(),
      fetchJson: async (url) => { asked.push(url); return index(); }, fetchImage: async (url) => { asked.push(url); return {}; } } }));
    layer.init(renderer);
    layer.setTileSources([{ body: 'earth', url: 'T/earth/index.json', sha256: '0'.repeat(64), simulated: false, license: null, credits: [] }]);
    layer.setState({ positionsM: { sun: [1.5e11, 0, 0], earth: [0, 0, 0], moon: [3.8e8, 0, 0] }, orbitsAu: {} });
    const frames = async (px, n = 40) => { for (let i = 0; i < n; i++) { layer.prepare(fsAt(px, dpr)); await settle(); } };
    return { layer, asked, frames };
  };
  // Desktop: a dot (20 px) asks for nothing; a whole Earth 150 px in radius (300 px across) its coarse levels.
  {
    const { layer, asked, frames } = await run('desktop', 1);
    await frames(20, 5);
    assert.deepEqual(asked, [], 'nothing while Earth is under COARSE_START_PX');
    await frames(150);
    const tiles = asked.filter((u) => /\.(jpg|png)$/.test(u));
    const ch = (c) => tiles.filter((u) => u.startsWith(`T/earth/${c}/`));
    assert.equal(asked.filter((u) => u.endsWith('index.json')).length, 1);
    assert.ok(ch('color').length > 0 && ch('earthx').length > 0 && ch('clouds').length > 0, `colour, lights and clouds: ${tiles.length}`);
    assert.equal(ch('aux').length, 0, 'no relief on a small globe');
    assert.ok(tiles.every((u) => /\/[01]\/\d\//.test(u)), `only levels 0-1: ${tiles.filter((u) => !/\/[01]\/\d\//.test(u))}`);
    for (const c of ['color', 'earthx', 'clouds']) assert.ok(ch(c).length <= 30, `${c}: ${ch(c).length}`);
    let st = layer.tiles();
    assert.equal(st.frame.modes.earth, 'coarse');
    assert.equal(st.frame.over.earth, 1);
    assert.ok(st.frame.earthx > 0 && st.frame.clouds > 0 && st.frame.relief === 0 && st.frame.picture === 0);
    // Drawn: the patches and the clouds take uOver.
    calls.length = 0;
    const f150 = fsAt(150);
    layer.prepare(f150);
    layer.opaque(f150, { kind: 'opaque', depthOnly: false });
    layer.lines(f150);
    assert.ok(calls.some(([u, v]) => u === 'uOver' && v === 1), 'uOver set on the patches and clouds');
    // Just above the lower stop, after the coarse band: still the tiles (hysteresis), their share 0 (the far picture): no pop at the gate.
    await frames(28, 3);
    st = layer.tiles();
    assert.equal(st.frame.modes.earth, 'coarse');
    assert.equal(st.frame.over.earth, 0);
    calls.length = 0;
    const f28 = fsAt(28);
    layer.prepare(f28);
    layer.opaque(f28, { kind: 'opaque', depthOnly: false });
    assert.ok(calls.some(([u, v]) => u === 'uOver' && v === 0));
    // Under the stop: nothing drawn from tiles, nothing more asked.
    const n = asked.length;
    await frames(20, 5);
    assert.equal(layer.tiles().frame.patches, 0);
    assert.equal(asked.length, n, 'no request under COARSE_STOP_PX');
    // Close up (480 px): every level again, relief too.
    await frames(480);
    assert.ok(asked.some((u) => /\/color\/[23]\//.test(u)) && asked.some((u) => /\/aux\//.test(u)), 'close up: finer levels and relief');
    layer.dispose();
  }
  // Phone (dpr 3): the same whole Earth (125 px in radius, 250 across) takes at most levels 0-1, well inside the pool.
  {
    const { layer, asked, frames } = await run('phone', 3);
    await frames(125, 60);
    const st = layer.tiles();
    const tiles = asked.filter((u) => /\.(jpg|png)$/.test(u));
    console.log(`      phone, Earth 250 px across: ${tiles.length} tiles asked (colour ${tiles.filter((u) => /\/color\//.test(u)).length}, lights ${tiles.filter((u) => /\/earthx\//.test(u)).length}, clouds ${tiles.filter((u) => /\/clouds\//.test(u)).length}); slots ${st.resident} of ${st.capacity}, finest level ${st.frame.finest}`);
    assert.ok(tiles.every((u) => /\/[01]\/\d\//.test(u)) && st.frame.finest <= 1);
    assert.ok(st.resident <= 90 && st.resident < st.capacity, `slots ${st.resident} of ${st.capacity}`);
    assert.ok(st.peak <= BS.TILE_BUDGETS.phone.fetches);
    layer.dispose();
  }
  // Real data only: a map meta.json calls simulated is not asked for on a small globe either.
  {
    /** @type {string[]} */ const asked = [];
    const layer = /** @type {any} */ (createBodiesLayer({ tiles: { tier: 'desktop', gpu: fakeGpu(),
      fetchJson: async (url) => { asked.push(url); return index(); }, fetchImage: async (url) => { asked.push(url); return {}; } } }));
    layer.init(renderer);
    layer.setTileSources([{ body: 'earth', url: 'T/earth/index.json', sha256: '0'.repeat(64), simulated: true, license: null, credits: [] }]);
    layer.setState({ positionsM: { sun: [1.5e11, 0, 0], earth: [0, 0, 0], moon: [3.8e8, 0, 0] }, orbitsAu: {} });
    layer.setRealOnly(true);
    for (let i = 0; i < 5; i++) { layer.prepare(fsAt(150)); await settle(); }
    assert.deepEqual(asked, []);
    layer.dispose();
  }
  // The programs: the tiles' share over the far picture, lights and glint with it, clouds' cover times it; a minified
  // footprint averaged by at most TILE_TAPS_MAX^2 taps, the lights' radiance (not its square-root code) averaged.
  const SH = await import('../js/universe/shaders/bodies.js');
  for (const F of [SH.TILE_FRAGMENT, SH.TILE_EARTHX_FRAGMENT, SH.TILE_RELIEF_FRAGMENT, SH.tileFragment({ holes: true })]) {
    assert.ok(F.includes('uniform float uOver;') && F.includes('surface = mix(far, surface, uOver);') && F.includes('return tileTaps(t, w, 0.0);'));
    assert.ok(F.includes('gPQx = dFdx(vPQ); gPQy = dFdy(vPQ);') && F.includes('if (span <= 1.0) return textureLod(t, vec3(uv, w.x), 0.0).rgb;'));
  }
  assert.equal(SH.TILE_TAPS_MAX, 4);
  assert.ok(SH.TILE_EARTHX_FRAGMENT.includes('tileTaps(uEarthxSrc, uEarthxWin, 1.0)') &&
    SH.TILE_EARTHX_FRAGMENT.includes('colour = mix(colour, earthNightAndGlint(colour, x, dS, uSunBody, toEye, uRealOnly, sunTint), uOver);'));
  assert.ok(SH.CLOUD_FRAGMENT.includes('uniform float uOver;') && SH.CLOUD_FRAGMENT.includes(': under) * uOver * limb;'));
});

// WebKit on CI (5 December 2026): pictures are measured on their uploaded texture (gl.js readTexturePixels), never by
// reading a 2D canvas back: the Sun picture's limb profile (sun.js setDisc) and a tile's far colour (bodystream.js).
await test('pictures measured on the GPU: readTexturePixels reads a mip or an array layer through a framebuffer and restores the bindings; a tile\'s far colour comes from its slot (gpu.read), shown in the stream\'s stats; no 2D canvas is read', async () => {
  const GL = await import('../js/universe/gl.js');
  /** A WebGL2 stand-in that records the calls. @param {boolean} complete */
  const fakeGl = (complete) => {
    /** @type {any[]} */ const calls = [];
    const gl = {
      READ_FRAMEBUFFER: 1, READ_FRAMEBUFFER_BINDING: 2, PIXEL_PACK_BUFFER: 3, PIXEL_PACK_BUFFER_BINDING: 4, COLOR_ATTACHMENT0: 5,
      TEXTURE_2D: 6, FRAMEBUFFER_COMPLETE: 7, RGBA: 8, UNSIGNED_BYTE: 9,
      isContextLost: () => false,
      getParameter: (/** @type {number} */ p) => (p === 2 ? 'prevRead' : p === 4 ? 'prevPack' : null),
      createFramebuffer: () => 'fb',
      deleteFramebuffer: (/** @type {any} */ f) => calls.push(['delete', f]),
      bindFramebuffer: (/** @type {any[]} */ ...a) => calls.push(['bindFb', ...a]),
      bindBuffer: (/** @type {any[]} */ ...a) => calls.push(['bindBuf', ...a]),
      framebufferTexture2D: (/** @type {any[]} */ ...a) => calls.push(['tex2d', ...a]),
      framebufferTextureLayer: (/** @type {any[]} */ ...a) => calls.push(['layer', ...a]),
      checkFramebufferStatus: () => (complete ? 7 : 0),
      readPixels: (/** @type {any[]} */ ...a) => { calls.push(['read', ...a.slice(0, 4)]); /** @type {Uint8Array} */ (a[6]).fill(200); }
    };
    return { gl: /** @type {any} */ (gl), calls };
  };
  {
    const { gl, calls } = fakeGl(true);
    const px = GL.readTexturePixels(gl, 'tex', { level: 2, w: 4, h: 2 });
    assert.ok(px instanceof Uint8Array && px.length === 32 && px.every((v) => v === 200));
    assert.deepEqual(calls, [['bindFb', 1, 'fb'], ['tex2d', 1, 5, 6, 'tex', 2], ['bindBuf', 3, null], ['read', 0, 0, 4, 2],
      ['bindBuf', 3, 'prevPack'], ['bindFb', 1, 'prevRead'], ['delete', 'fb']], 'a mip of a 2D texture; the bindings put back');
  }
  {
    const { gl, calls } = fakeGl(true);
    GL.readTexturePixels(gl, 'arr', { layer: 5, x: 1, y: 1, w: 254, h: 254 });
    assert.deepEqual(calls.slice(0, 2), [['bindFb', 1, 'fb'], ['layer', 1, 5, 'arr', 0, 5]], 'one layer of an array');
    assert.deepEqual(calls.find((c) => c[0] === 'read'), ['read', 1, 1, 254, 254]);
  }
  {
    const { gl, calls } = fakeGl(false);
    assert.equal(GL.readTexturePixels(gl, 'tex', { w: 4, h: 4 }), null, 'an incomplete framebuffer: nothing read');
    assert.ok(!calls.some((c) => c[0] === 'read') && calls.at(-1)[0] === 'delete' && calls.some((c) => c[0] === 'bindFb' && c[2] === 'prevRead'));
    assert.equal(GL.readTexturePixels(gl, null, { w: 4, h: 4 }), null);
  }
  // measureTile: the slot's texels inside the 1 px border; null without a read.
  /** @type {any[]} */ const asked = [];
  const gpuRead = Object.assign(fakeGpu(), { read: (/** @type {any[]} */ ...a) => { asked.push(a); return new Uint8Array([255, 0, 0, 255, 0, 0, 0, 255]); } });
  assert.deepEqual(BS.measureTile(gpuRead, 7), { sum: [1, 0, 0], n: 1, black: 1 });
  assert.deepEqual(asked, [[7, 1, 1, 254, 254]], "inside the 1 px border of a 256 px tile");
  assert.equal(BS.measureTile(fakeGpu(), 7), null);
  // The stream's default measure reads each level-0 tile's slot (the decoded image is not looked at); the mean shows in stats.
  const tex = Object.assign(fakeGpu(), { read: (/** @type {number} */ slot) => { const p = new Uint8Array(16); for (let i = 0; i < 16; i += 4) p.set([128, 64, 32, 255], i); return slot >= 0 ? p : null; } });
  const s = BS.createTileStream({ tier: 'phone', gpu: tex, fetchJson: async () => fullIndex('mars', 0), fetchImage: async () => ({ notAPicture: true }) });
  s.setSources([{ body: 'mars', url: 'T/mars/index.json', sha256: '0'.repeat(64), simulated: false, license: null, credits: [] }]);
  s.activate('mars');
  for (let i = 0; i < 4; i++) await settle();
  for (let i = 0; i < 12 && !s.meanColour('mars'); i++) {
    s.beginFrame();
    s.select('mars', { radius: 1, eye: [3, 0, 0], forward: [-1, 0, 0], fovY: 1, aspect: 1, viewportPx: 900, governorScale: 1 });
    let o = 0;
    for (let f = 0; f < 6; f++) s.resolve('mars', 0, f, 0, 0, o++);
    s.endFrame();
    await settle();
  }
  assert.deepEqual(s.meanColour('mars')?.map((v) => +v.toFixed(6)), [128, 64, 32].map((v) => +(v / 255).toFixed(6)));
  assert.deepEqual(s.stats().means, { mars: [128, 64, 32].map((v) => Math.round(v / 255 * 1e4) / 1e4) });
  // Neither module reads a 2D canvas back any more; the Sun's profile is read from its texture.
  const src = (f) => readFileSync(new URL(`../js/universe/${f}`, import.meta.url), 'utf8');
  for (const f of ['sun.js', 'bodystream.js']) assert.ok(!src(f).includes('getImageData'), `${f}: no 2D canvas read back`);
  assert.ok(src('sun.js').includes('readTexturePixels(gl, t, { level, w: pw, h: ph })'));
});

// Earth's clouds drawn where the published snapshot has them (layers/bodies.js cloudDriftRad): up to v170 the layer
// turned east 6 degrees a day for ever, so on 2026-12-05 the 2025-09-22 snapshot stood 114 degrees east of its place and
// the south-east Pacific's stratocumulus deck (published cover about 1 at 18 S, 85 W) lay over southern Africa, which
// the snapshot shows clear (cover 0.00 to 0.09 at Angola, Zambia, Zimbabwe, Botswana, Mozambique). The sway keeps it
// within driftMaxDeg of its place at any date.
await test('clouds: the published snapshot stays within EARTH_CLOUDS.driftMaxDeg of its place at any date (a year on it is not 114 degrees away)', async () => {
  const { cloudDriftRad, snapshotTimeMs } = await import('../js/universe/layers/bodies.js');
  const { EARTH_CLOUDS } = await import('../js/universe/bodies.js');
  const snap = snapshotTimeMs('2025-09-22'), deg = (r) => r * 180 / Math.PI;
  const now = deg(cloudDriftRad(Date.parse('2026-12-05T12:00:00Z'), snap, false));
  assert.ok(Math.abs(now) <= EARTH_CLOUDS.driftMaxDeg + 1e-12, `the evidence's moment: ${now} degrees`);
  near(now, 2 * Math.sin(3 * 439 - 2 * Math.PI * Math.round(3 * 439 / (2 * Math.PI))), 1e-9);
  for (let y = 0; y <= 30; y++) {
    const t = Date.UTC(2025 + y, (y * 5) % 12, 1 + (y * 7) % 28, y % 24);
    assert.ok(Math.abs(deg(cloudDriftRad(t, snap, false))) <= 2 + 1e-12, `${new Date(t).toISOString()}: within 2 degrees`);
  }
  // It still moves with the clock (the simulated motion the card flags): an hour after the snapshot, 0.25 degrees east.
  near(deg(cloudDriftRad(snap + 3600e3, snap, false)), 2 * Math.sin(3 / 24), 1e-12);
  assert.equal(cloudDriftRad(Date.parse('2026-12-05T12:00:00Z'), snap, true), 0);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  process.exitCode = 1;
}
