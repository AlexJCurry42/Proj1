// Project Planetarium — shared network helper: every external request gets a
// 10s timeout and a single retry, per the project's engineering standards.
// Catalogue services with mirrors go through fetchFromMirrors() instead,
// which trades the same-host retry for a walk down the mirror list.

import { SERVICES } from './services.js';

const DEFAULT_TIMEOUT_MS = 10000;

// ------------------------------------------------------------ failures ---
// Every error thrown from this module carries `kind`, which callers turn
// into their own plain wording. Its `message` is for logs only: it is never
// meant for the screen ("HTTP 400" means nothing to a stargazer).
//   offline         the device reports no network
//   unreachable     no usable answer: network error, timeout, 404 from a
//                   mirror, 429, 5xx, or a 200 that is not the expected data
//   missing         HTTP 404/410 from a single-host fetch (fetchText)
//   rejected        the service refused the request itself (any other 4xx,
//                   e.g. 400 for a query it cannot parse)
//   unknown-service a programming error: no such key in js/services.js
export function netError(kind, message, extra = {}) {
  return Object.assign(new Error(message), { kind }, extra);
}
const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
const httpKind = (status) => (status === 404 || status === 410 ? 'missing' : status < 500 && status !== 429 ? 'rejected' : 'unreachable');

export async function fetchText(url, { timeoutMs = DEFAULT_TIMEOUT_MS, retries = 1, attempt = 1 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw netError(httpKind(res.status), `HTTP ${res.status}`, { status: res.status });
    return await res.text();
  } catch (err) {
    // retries: 0 disables the retry for requests where a repeat would just
    // double the pain (e.g. a 90-second full-catalog download) — and a
    // 4xx is permanent, so retrying it is a guaranteed wasted request.
    const permanent = err.status && err.status < 500;
    if (!permanent && attempt <= retries) return fetchText(url, { timeoutMs, retries, attempt: attempt + 1 });
    if (isOffline()) throw netError('offline', 'you appear to be offline', { cause: err });
    if (err.kind) throw err;
    throw netError('unreachable', controller.signal.aborted ? `timed out after ${timeoutMs / 1000} s` : String(err?.message || err), { cause: err });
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

function serviceOf(key) {
  const svc = SERVICES[key];
  if (!svc) throw netError('unknown-service', `unknown service "${key}"`);
  return svc;
}

/** The mirrors of a service in the order the next call will try them. */
export function mirrorOrder(key) {
  const svc = serviceOf(key);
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
 *   isEmpty(data)   → true for a valid answer that found nothing. A
 *                     degraded mirror can answer "nothing" for a real
 *                     object, so the next mirror is asked too; if none has
 *                     more, the first empty answer is returned (empty: true)
 *                     — an answer, not an outage
 *   pin             → a mirror url: ask only that mirror (a follow-up query
 *                     that must hit the server that answered the first one)
 * Returns { data, mirror, host, empty }. When no mirror answers, throws
 * kind 'unreachable' (or 'offline'); a 400 throws kind 'rejected' at once
 * (unless an earlier mirror already gave an empty answer, which stands).
 */
export async function fetchFromMirrors(key, buildUrl, {
  parse = (t) => t, isEmpty = null, timeoutMs = MIRROR_TIMEOUT_MS, pin = null, fetchImpl = null
} = {}) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  const svc = serviceOf(key);
  const order = pin ? svc.mirrors.filter((m) => m.url === pin) : mirrorOrder(key);
  if (!order.length) throw netError('unknown-service', `no such mirror for ${key}: ${pin}`);
  let lastErr = null;
  let emptyAnswer = null;
  for (const mirror of order) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(buildUrl(mirror.url), { signal: controller.signal });
      if (!res.ok) throw netError(res.status === 400 ? 'rejected' : 'unreachable', `HTTP ${res.status}`, { status: res.status });
      const text = await res.text();
      let data;
      try { data = parse(text); } catch (e) {
        throw netError('unreachable', `unexpected response (${e.message})`);
      }
      const answer = { data, mirror, host: new URL(mirror.url).host, empty: !!isEmpty?.(data) };
      if (answer.empty) {
        emptyAnswer ??= answer;
        continue;
      }
      if (!pin) stickyMirror.set(key, mirror.url);
      return answer;
    } catch (e) {
      // (A DOMException's message is read-only: wrap rather than rewrite.)
      const err = e.kind ? e
        : netError('unreachable', controller.signal.aborted ? `timed out after ${timeoutMs / 1000} s` : String(e?.message || e), { cause: e });
      // A mirror that did answer (with nothing) outranks a later refusal.
      if (!movesOn(err) && !emptyAnswer) throw err;
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }
  if (emptyAnswer) {
    if (!pin) stickyMirror.set(key, emptyAnswer.mirror.url);
    return emptyAnswer;
  }
  const offline = isOffline();
  throw netError(offline ? 'offline' : 'unreachable',
    offline ? 'you appear to be offline' : `${svc.label} is unreachable right now`,
    { status: lastErr?.status, cause: lastErr });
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
