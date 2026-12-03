// Project Planetarium — shared network helper: every external request gets a
// 10s timeout and a single retry, per the project's engineering standards.
// Catalogue services with mirrors go through fetchFromMirrors() instead,
// which trades the same-host retry for a walk down the mirror list.

import { SERVICES } from './services.js';

const DEFAULT_TIMEOUT_MS = 10000;

export async function fetchText(url, { timeoutMs = DEFAULT_TIMEOUT_MS, retries = 1, attempt = 1 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return await res.text();
  } catch (err) {
    // retries: 0 disables the retry for requests where a repeat would just
    // double the pain (e.g. a 90-second full-catalog download) — and a
    // 4xx is permanent, so retrying it is a guaranteed wasted request.
    const permanent = err.status && err.status < 500;
    if (!permanent && attempt <= retries) return fetchText(url, { timeoutMs, retries, attempt: attempt + 1 });
    // A clear offline story beats "TypeError: Failed to fetch": every
    // layer/search toast built from this message now says WHY.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('you appear to be offline');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ------------------------------------------------------ mirror failover ---

const MIRROR_TIMEOUT_MS = 8000;
// Which mirror of each service answered last this session. The next call
// starts there, so a dead primary costs one timeout per session, not one
// per query.
const stickyMirror = new Map(); // service key -> mirror url

/** Forget the sticky choices (unit tests). */
export function resetMirrorState() { stickyMirror.clear(); }

/** The mirrors of a service in the order the next call will try them. */
export function mirrorOrder(key) {
  const svc = SERVICES[key];
  if (!svc) throw new Error(`unknown service "${key}"`);
  const sticky = stickyMirror.get(key);
  const first = svc.mirrors.find((m) => m.url === sticky);
  return first ? [first, ...svc.mirrors.filter((m) => m !== first)] : [...svc.mirrors];
}

// A 400 means the QUERY is wrong: every mirror runs the same software and
// would reject it the same way, so moving on only wastes time. Everything
// else that goes wrong (network error, timeout, 404, 429, 5xx, a 200 that
// is not the expected format) is the HOST's problem: try the next one.
const movesOn = (err) => err.status !== 400;

/**
 * Fetch from the first mirror of SERVICES[key] that gives a usable answer.
 *   buildUrl(base)  → the full request URL for one mirror
 *   parse(text)     → the parsed data; THROW for an unusable body (e.g. a
 *                     maintenance HTML page served with 200)
 *   pin             → a mirror url: ask only that mirror (a follow-up query
 *                     that must hit the server that answered the first one)
 * Returns { data, mirror, host }. When every mirror fails, throws an Error
 * with .unreachable = true (and .status/.cause from the last failure).
 */
export async function fetchFromMirrors(key, buildUrl, {
  parse = (t) => t, timeoutMs = MIRROR_TIMEOUT_MS, pin = null, fetchImpl = null
} = {}) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  const svc = SERVICES[key];
  const order = pin ? svc.mirrors.filter((m) => m.url === pin) : mirrorOrder(key);
  if (!order.length) throw new Error(`no such mirror for ${key}: ${pin}`);
  let lastErr = null;
  for (const mirror of order) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(buildUrl(mirror.url), { signal: controller.signal });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const text = await res.text();
      let data;
      try { data = parse(text); } catch (e) {
        throw new Error(`unexpected response (${e.message})`);
      }
      if (!pin) stickyMirror.set(key, mirror.url);
      return { data, mirror, host: new URL(mirror.url).host };
    } catch (e) {
      // (A DOMException's message is read-only: wrap rather than rewrite.)
      const err = controller.signal.aborted && !e.status ? new Error(`timed out after ${timeoutMs / 1000} s`) : e;
      if (!movesOn(err)) throw err;
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const err = new Error(offline ? 'you appear to be offline' : `${svc.label} is unreachable right now`);
  err.unreachable = true;
  err.offline = offline;
  err.status = lastErr?.status;
  err.cause = lastErr;
  throw err;
}

// Bundled data files are immutable within a session (the service worker
// refreshes them BETWEEN sessions), yet several modules want the same file —
// tours.json and messier_ngc.json were each fetched three separate times per
// session (cool button, crosshair ID, search index...), triple-downloaded on
// a first visit and triple-parsed on every one. One shared promise per URL
// serves them all. External URLs (TAP queries, live services) are never
// cached — those must stay live. Consumers treat the shared object as
// read-only (verified: the one shuffler copies first).
const dataCache = new Map();

export function fetchJSON(url, opts = {}) {
  if (!url.startsWith('data/')) return fetchText(url, opts).then((t) => JSON.parse(t));
  let p = dataCache.get(url);
  if (!p) {
    p = fetchText(url, opts).then((t) => JSON.parse(t));
    p.catch(() => dataCache.delete(url)); // a failure must not poison later retries
    dataCache.set(url, p);
  }
  return p;
}
