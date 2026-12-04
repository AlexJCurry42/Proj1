// Project Planetarium — the observer's location, shared by every feature that
// needs it (horizon overlay, satellites, Sky Now, gyro tracking). One
// permission flow, one per-session cache.
//
// PRIVACY: this module is the single place a device location enters the
// app, and it rounds latitude and longitude to 0.1° (about 11 km) before
// anything else can see them. That matters because the location does not
// stay purely local: Sky Now flies the view to the zenith (Dec = latitude,
// RA = local sidereal time, i.e. longitude), and the view centre is then
// sent to catalogue services and written into the shareable link. With the
// rounding here, no full-precision location exists anywhere in app state.
// 0.1° is far finer than anything the sky views need: the horizon, rise/set
// times and the zenith move by at most ~0.05°, and the ISS's topocentric
// position by under a degree near the zenith.

import { zenithRaDec, angularSepDeg, raDecToVec } from './astro.js';

/** Decimal places kept from a device location (1 → 0.1°, about 11 km). */
export const LOCATION_DECIMALS = 1;

/**
 * What the app may truthfully say about the location, in one sentence: the
 * consent card (index.html, kept identical by a unit test), the first-run
 * tour and the location messages all use it. The About panel says the same
 * at more length (js/ui.js).
 */
/** A rounded observer position, degrees. @typedef {Readonly<{lat: number, lon: number}>} Observer */

export const LOCATION_PRIVACY_NOTE = 'Your location is rounded to about 11 km on this device and is never stored or sent as a location, but while Sky Now points the view straight up, catalogue lookups and shared links reveal roughly where you are.';

/** The one-time note when a shared link would carry the sharer's latitude
 *  (js/viewstate.js shows it with the share, once per browser). */
export const ZENITH_SHARE_NOTE = 'This link shows roughly how far north or south you are.';

/** How close to the zenith (degrees) a view centre counts as "pointing straight up". */
export const ZENITH_SHARE_RADIUS = 2;

/**
 * Is a view centred (within ZENITH_SHARE_RADIUS) on this observer's zenith
 * at this time? Then its declination is the observer's latitude, so a link
 * to it says roughly where they are. False with no observer.
 * @param {number} raDeg @param {number} decDeg
 * @param {{lat: number, lon: number} | null | undefined} observer
 * @param {Date} [date]
 */
export function isZenithCentred(raDeg, decDeg, observer, date = new Date()) {
  if (!observer || !Number.isFinite(observer.lat) || !Number.isFinite(observer.lon)) return false;
  if (!Number.isFinite(raDeg) || !Number.isFinite(decDeg)) return false;
  const z = zenithRaDec(observer.lat, observer.lon, date);
  return angularSepDeg(raDecToVec(raDeg, decDeg), raDecToVec(z.ra, z.dec)) <= ZENITH_SHARE_RADIUS;
}

/** Round a coordinate to LOCATION_DECIMALS places, never returning -0. @param {unknown} deg */
export function coarsen(deg) {
  const f = 10 ** LOCATION_DECIMALS;
  const v = Math.round(Number(deg) * f) / f;
  return v === 0 ? 0 : v;
}

/** The only constructor for the cached observer: validates and rounds. @param {unknown} lat @param {unknown} lon @returns {Observer} */
function makeObserver(lat, lon) {
  const la = Number(lat), lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90) {
    throw new Error('invalid coordinates');
  }
  // Wrap longitude into [-180, 180) before rounding so 180.04 → -180.0.
  const wrapped = ((lo + 180) % 360 + 360) % 360 - 180;
  let rlon = coarsen(wrapped);
  if (rlon >= 180) rlon = -180;
  return Object.freeze({ lat: coarsen(la), lon: rlon });
}

/** @type {Observer | null} */
let cache = null;
/** @type {Set<(observer: Observer) => void>} */
const subs = new Set();

function notify() {
  for (const fn of subs) {
    // notify() runs only once cache is set.
    try { fn(/** @type {Observer} */ (cache)); } catch (err) { /* one bad listener must not block the rest */ }
  }
}

/** One-shot geolocation as a promise; cached for the session. Concurrent
 *  callers (a Horizon flip while the Sky Now prompt is up) share ONE
 *  in-flight request, so the browser is asked once and subscribers are
 * @type {Promise<Observer> | null}
 *  notified once — the documented contract. */
let pending = null;
export function requestObserver() {
  if (cache) return Promise.resolve(cache);
  if (pending) return pending;
  pending = new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('no geolocation on this browser')); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        try {
          cache = makeObserver(pos.coords.latitude, pos.coords.longitude);
        } catch (err) { reject(err); return; }
        notify();
        resolve(cache);
      },
      // Keep the GeolocationPositionError code (1 denied, 2 unavailable,
      // 3 timeout) so callers need not guess from the message text.
      (e) => { reject(Object.assign(new Error(e.message), { code: e.code })); },
      { timeout: 10000, maximumAge: 300000 }
    );
  });
  // A denied prompt must not poison later attempts.
  pending.then(() => { pending = null; }, () => { pending = null; });
  return pending;
}

/** Adopt coordinates obtained elsewhere (e.g. the gyro tracker's fix).
 *  Rounded exactly like the geolocation path, so a seed can never smuggle a
 * @param {unknown} lat @param {unknown} lon
 *  full-precision location into app state. */
export function seedObserver(lat, lon) {
  const had = !!cache;
  cache = makeObserver(lat, lon);
  if (!had) notify();
  return cache;
}

export function cachedObserver() { return cache; }

/**
 * Run `fn(observer)` once coordinates first become available (immediately if
 * they already are). Lets location-dependent extras — like the ISS marker in
 * the Solar System layer — light up the moment ANY feature obtains a fix,
 * without ever prompting on their own.
 * @param {(observer: Observer) => void} fn
 */
export function onObserver(fn) {
  subs.add(fn);
  if (cache) { try { fn(cache); } catch (err) { /* listener error */ } }
  return () => subs.delete(fn);
}
