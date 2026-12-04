// Project Planetarium — shared network helper: every external request gets a
// 10s timeout and a single retry, per the project's engineering standards.
// Catalogue services with mirrors go through fetchFromMirrors() instead,
// which trades the same-host retry for a walk down the mirror list.

import { SERVICES } from './services.js';

/** @typedef {import('./types/providers.js').Mirror} Mirror */
/** @typedef {import('./types/providers.js').ServiceKey} ServiceKey */
/** @typedef {import('./types/providers.js').NetErrorKind} NetErrorKind */
/** @typedef {import('./types/providers.js').NetError} NetError */
/** @template [T=string] @typedef {import('./types/providers.js').MirrorAnswer<T>} MirrorAnswer */

const DEFAULT_TIMEOUT_MS = 10000;

// ------------------------------------------------------------ aborting ---
// A lookup that the person has moved on from is aborted by its caller (the
// command lane's signal, js/commands.js), and that abort must reach the
// request itself, alongside the request's own timeout. AbortSignal.any does
// that, but older Safari lacks it, so this does it by hand.
/**
 * One signal that aborts when any of `signals` does (with that one's
 * reason). Call dispose() once the work is done: it removes the listeners
 * from the sources, so a long-lived source does not collect them.
 * @param {...(AbortSignal | null | undefined)} signals
 * @returns {{ signal: AbortSignal, dispose: () => void }}
 */
export function combineSignals(...signals) {
  const ctrl = new AbortController();
  const sources = signals.filter((s) => s != null);
  const dispose = () => { for (const s of sources) s.removeEventListener('abort', onAbort); };
  /** @this {AbortSignal} */
  function onAbort() { dispose(); ctrl.abort(this.reason); }
  const already = sources.find((s) => s.aborted);
  if (already) ctrl.abort(already.reason);
  else for (const s of sources) s.addEventListener('abort', onAbort);
  return { signal: ctrl.signal, dispose };
}

/** True for the rejection of work its caller aborted (not a failure). @param {unknown} err */
export const isAbort = (err) => /** @type {{ name?: string } | null} */ (err)?.name === 'AbortError';

/** The error thrown for work its caller aborted. @param {AbortSignal} signal */
function abortedError(signal) {
  return Object.assign(new Error('aborted by its caller'), { name: 'AbortError', kind: 'aborted', cause: signal.reason });
}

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
//   aborted         the caller aborted it (name 'AbortError'): not a failure
/**
 * @param {NetErrorKind} kind
 * @param {string} message
 * @param {{ status?: number, cause?: unknown }} [extra]
 * @returns {NetError}
 */
export function netError(kind, message, extra = {}) {
  return Object.assign(new Error(message), { kind }, extra);
}
const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
/** @param {number} status @returns {NetErrorKind} */
const httpKind = (status) => (status === 404 || status === 410 ? 'missing' : status < 500 && status !== 429 ? 'rejected' : 'unreachable');

/**
 * @param {string} url
 * @param {{ timeoutMs?: number, retries?: number, attempt?: number }} [options]
 * @returns {Promise<string>}
 */
export async function fetchText(url, { timeoutMs = DEFAULT_TIMEOUT_MS, retries = 1, attempt = 1 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw netError(httpKind(res.status), `HTTP ${res.status}`, { status: res.status });
    return await res.text();
  } catch (caught) {
    const err = /** @type {Partial<NetError>} */ (caught);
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
/** @type {Map<ServiceKey, string>} */
const stickyMirror = new Map(); // service key -> mirror url

/** Forget the sticky choices (unit tests). */
export function resetMirrorState() { stickyMirror.clear(); }

/** @param {ServiceKey} key */
function serviceOf(key) {
  const svc = SERVICES[key];
  if (!svc) throw netError('unknown-service', `unknown service "${key}"`);
  return svc;
}

/**
 * The mirrors of a service in the order the next call will try them.
 * @param {ServiceKey} key @returns {Mirror[]}
 */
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
/** @param {NetError} err */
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
 * `signal` aborts the request in flight and throws an AbortError (see
 * isAbort): no further mirror is tried for work its caller gave up on.
 * @template [T=string]
 * @param {ServiceKey} key
 * @param {(base: string) => string} buildUrl
 * @param {{
 *   parse?: (text: string) => T,
 *   isEmpty?: ((data: T) => boolean) | null,
 *   timeoutMs?: number,
 *   pin?: string | null,
 *   fetchImpl?: typeof fetch | null,
 *   signal?: AbortSignal | null
 * }} [options]
 * @returns {Promise<MirrorAnswer<T>>}
 */
export async function fetchFromMirrors(key, buildUrl, {
  parse = /** @type {(text: string) => T} */ ((t) => t), isEmpty = null, timeoutMs = MIRROR_TIMEOUT_MS, pin = null, fetchImpl = null, signal = null
} = {}) {
  /** @type {typeof fetch} */
  const doFetch = fetchImpl || ((input, init) => fetch(input, init));
  const svc = serviceOf(key);
  const order = pin ? svc.mirrors.filter((m) => m.url === pin) : mirrorOrder(key);
  if (!order.length) throw netError('unknown-service', `no such mirror for ${key}: ${pin}`);
  /** @type {NetError | null} */
  let lastErr = null;
  /** @type {MirrorAnswer<T> | null} */
  let emptyAnswer = null;
  for (const mirror of order) {
    if (signal?.aborted) throw abortedError(signal);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const both = combineSignals(controller.signal, signal);
    try {
      const res = await doFetch(buildUrl(mirror.url), { signal: both.signal });
      if (!res.ok) throw netError(res.status === 400 ? 'rejected' : 'unreachable', `HTTP ${res.status}`, { status: res.status });
      const text = await res.text();
      let data;
      try { data = parse(text); } catch (e) {
        throw netError('unreachable', `unexpected response (${/** @type {Error} */ (e).message})`);
      }
      const answer = { data, mirror, host: new URL(mirror.url).host, empty: !!isEmpty?.(data) };
      if (answer.empty) {
        emptyAnswer ??= answer;
        continue;
      }
      if (!pin) stickyMirror.set(key, mirror.url);
      return answer;
    } catch (caught) {
      // Aborted by the caller: not this mirror's fault, and no reason to
      // ask the next one.
      if (signal?.aborted) throw abortedError(signal);
      const e = /** @type {Partial<NetError>} */ (caught);
      // (A DOMException's message is read-only: wrap rather than rewrite.)
      const err = e.kind ? /** @type {NetError} */ (e)
        : netError('unreachable', controller.signal.aborted ? `timed out after ${timeoutMs / 1000} s` : String(e?.message || e), { cause: e });
      // A mirror that did answer (with nothing) outranks a later refusal.
      if (!movesOn(err) && !emptyAnswer) throw err;
      lastErr = err;
    } finally {
      clearTimeout(timer);
      both.dispose();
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
/** @type {Map<string, Promise<any>>} */
const dataCache = new Map();

/**
 * @param {string} url
 * @param {{ timeoutMs?: number, retries?: number }} [opts]
 * @returns {Promise<any>} the parsed JSON, shared read-only for data/ files
 */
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
