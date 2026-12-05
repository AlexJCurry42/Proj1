// Project Planetarium — a look at the DEPLOYED site through its own service
// worker, in a real engine (tests/browser/run.mjs only ever drives a local
// server). Run by .github/workflows/live-check.yml (manual dispatch).
//
// One run is the full sequence: the first visit (whether a worker registers,
// installs and controls the page, watched until FIRST_VISIT_HOLD_S after
// navigation), one reload, then ?universe=1 (whether the Sky | Universe
// switch and the map's canvas appear, any WebGL or shader error text, and a
// small screenshot, base64 JPEG between markers, to decode from the log).
// With REPEAT=N (N > 1) it runs the FIRST-VISIT part only, N times, each in a
// fresh browser context of one browser, and says crashed / failed / passed
// per run.
//
// Every run records a timeline in ms since navigation: steps, console lines
// and page errors, every request (path, kind, status, bytes, time, whether
// the worker answered), the service worker's registration and state changes,
// Workers made, WebGL context losses, visibility changes, and every ~2 s a
// sample of the app's state (shell version, worker state, universe mode,
// performance.memory where it exists, the browser processes' memory). A run
// that passes prints one line. A run whose page crashes, or whose step
// fails, prints a full report (buildRunReport + reportLines below: pure, so
// tests/unit.mjs proves them on synthetic events) under "==== CRASH REPORT"
// or "==== FAILURE REPORT". Every run's report and events go to a JSON file
// (LIVE_CHECK_OUT, default live-check-report.json) the workflow uploads.
//
// Exit codes: 3 when any run's page crashed (the renderer died), 1 when any
// step failed otherwise, 2 for an unusable setting. Nothing is retried: a
// crash always fails. After a crash, one fresh page in the same context says
// what the worker had done by then (evidence only, not counted).
//
// Env: BROWSER_ENGINE (chromium | webkit); LIVE_URL (default the live site;
// any https URL ending in '/', e.g. a preview; http only for a loopback
// server, to try the check against a local copy); REPEAT (1-20, default 1);
// FIRST_VISIT_HOLD_S (default 40: the first visit is watched at least this
// long, so the 20-35 s window where WebKit crashed is always covered);
// LIVE_CHECK_FAIL_AT (a step name or part of one: the script throws an
// ordinary Error in Node when that step starts, to prove the report path
// without a crash); LIVE_CHECK_OUT (the JSON file); LIVE_CHECK_VERBOSE=1
// (print each step and sample as it happens).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// ------------------------------------------------- the report (pure) ---
// An event is { t (ms since navigation), kind, ... }. Kinds:
//   step {name} · console {level, text} · pageerror {text}
//   req {id, path, type, by} · reqend {id, status, bytes, ms, worker} · reqfail {id, error}
//   sw {what, state?, text?} · worker {what: 'made'|'ended', url, alive}
//   webgl {what} · visibility {state} · note {text} · crash {step}
//   sample {ready, vis, shell, controlled, sw, caches, universe, webglLost,
//           workers, heapMB, resources, sky, memory}

const KB = 1024;
/** @param {number} n */
export function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '? B';
  if (n < KB) return `${n} B`;
  if (n < KB * KB) return `${(n / KB).toFixed(1)} KB`;
  return `${(n / KB / KB).toFixed(2)} MB`;
}
const fmtT = (/** @type {number} */ t) => `${String(Math.round(t)).padStart(6)} ms`;
const clip = (/** @type {unknown} */ s, n = 200) => String(s ?? '').replace(/\s+/g, ' ').slice(0, n);

/**
 * One sample as one compact line.
 * @param {any} s
 */
export function sampleLine(s) {
  const parts = [
    `ready=${s.ready ?? '?'}`, `vis=${s.vis ?? '?'}`, `shell=${s.shell ?? '?'}`,
    `controlled=${s.controlled ? 'yes' : 'no'}`, `sw=${s.sw ?? '?'}`,
    `caches=${Array.isArray(s.caches) ? s.caches.join('+') || 'none' : s.caches ?? '?'}`,
    `universe=${s.universe ? 'on' : 'off'}`, `webglLost=${s.webglLost ?? 0}`, `workers=${s.workers ?? 0}`,
    `heap=${s.heapMB ? `${s.heapMB.used}/${s.heapMB.limit} MB` : 'n/a'}`,
    `resources=${s.resources ?? '?'}`, `sky=${s.sky ? 'yes' : 'no'}`
  ];
  if (s.memory) {
    const rss = Object.entries(s.memory.rssMB || {}).map(([k, v]) => `${k}:${v}`).join(',');
    parts.push(`rssMB=${rss || 'n/a'}`, `availMB=${s.memory.availableMB ?? '?'}`);
  }
  return parts.join(' ');
}

/**
 * Turns the events one run recorded into its report. Pure: no browser, no
 * clock, no I/O; the same events always give the same report.
 * @param {any[]} events
 * @param {{ run?: number, runs?: number, engine?: string, error?: string | null, endT?: number }} [meta]
 */
export function buildRunReport(events, meta = {}) {
  const ev = events.map((e, i) => ({ e, i })).sort((a, b) => (a.e.t - b.e.t) || (a.i - b.i)).map((x) => x.e);
  const crashEv = ev.find((e) => e.kind === 'crash') || null;
  const error = meta.error || null;
  const crashedByError = !crashEv && !!error && /target crashed|page crashed|crash/i.test(error);
  const outcome = crashEv || crashedByError ? 'crashed' : error ? 'failed' : 'passed';
  const steps = ev.filter((e) => e.kind === 'step').map((e) => ({ t: e.t, name: e.name }));
  const endT = meta.endT ?? (ev.length ? ev[ev.length - 1].t : 0);
  const stepAt = (/** @type {number} */ t) => { let s = 'start'; for (const x of steps) if (x.t <= t) s = x.name; return s; };
  const crash = crashEv ? { t: crashEv.t, step: crashEv.step || stepAt(crashEv.t) }
    : crashedByError ? { t: endT, step: stepAt(endT), fromError: true } : null;

  // Requests: started, ended, failed; summed per kind.
  /** @type {Map<any, any>} */
  const reqs = new Map();
  for (const e of ev) {
    if (e.kind === 'req') reqs.set(e.id, { t: e.t, path: e.path, type: e.type || 'other', by: e.by || 'page', state: 'pending' });
    else if (e.kind === 'reqend' || e.kind === 'reqfail') {
      const r = reqs.get(e.id) || { t: e.t, path: e.path || '?', type: e.type || 'other', by: 'page' };
      if (e.kind === 'reqend') Object.assign(r, { state: 'done', end: e.t, status: e.status, bytes: e.bytes, ms: e.ms, worker: !!e.worker });
      else Object.assign(r, { state: 'failed', end: e.t, error: e.error });
      reqs.set(e.id, r);
    }
  }
  /** @type {Record<string, { count: number, bytes: number, failed: number }>} */
  const byKind = {};
  let bytes = 0, failed = 0, fromWorker = 0, http4xx = 0, workerOwn = 0;
  const pending = [];
  for (const r of reqs.values()) {
    const k = r.by === 'worker' ? `worker:${r.type}` : r.type;
    const slot = (byKind[k] ||= { count: 0, bytes: 0, failed: 0 });
    slot.count++;
    if (r.by === 'worker') workerOwn++;
    if (r.state === 'done') {
      const b = Number.isFinite(r.bytes) && r.bytes > 0 ? r.bytes : 0;
      slot.bytes += b; bytes += b;
      if (r.worker) fromWorker++;
      if (r.status >= 400) http4xx++;
    } else if (r.state === 'failed') { slot.failed++; failed++; } else pending.push({ t: r.t, path: r.path, type: r.type });
  }
  const consoleEv = ev.filter((e) => e.kind === 'console');
  const samples = ev.filter((e) => e.kind === 'sample');
  const lastSample = samples.length ? samples[samples.length - 1] : null;
  // Controlled: the first controllerchange the page saw, else the first sample that found a controller.
  const firstControlled = ev.find((e) => e.kind === 'sw' && e.what === 'controllerchange') || samples.find((s) => s.controlled);
  let peakHeapMB = null, peakRssMB = null, minAvailMB = null;
  for (const s of samples) {
    if (s.heapMB && (peakHeapMB == null || s.heapMB.used > peakHeapMB)) peakHeapMB = s.heapMB.used;
    const rss = s.memory?.rssMB ? Object.values(s.memory.rssMB).reduce((a, b) => a + Number(b || 0), 0) : null;
    if (rss != null && (peakRssMB == null || rss > peakRssMB)) peakRssMB = rss;
    const av = s.memory?.availableMB;
    if (av != null && (minAvailMB == null || av < minAvailMB)) minAvailMB = av;
  }
  const workerEv = ev.filter((e) => e.kind === 'worker');
  const textOf = (/** @type {any} */ e) => e.text || e.what || '';
  const glLines = ev.filter((e) => (e.kind === 'console' || e.kind === 'pageerror' || e.kind === 'webgl') && /webgl|shader|glsl|GL_|context ?lost/i.test(textOf(e))).map((e) => clip(textOf(e), 160));

  // The timeline: one compact line per event (request starts are folded into their end).
  const timeline = [];
  for (const e of ev) {
    let s = null;
    switch (e.kind) {
      case 'step': s = `STEP ${e.name}`; break;
      case 'console': s = `console.${e.level}: ${clip(e.text)}`; break;
      case 'pageerror': s = `pageerror: ${clip(e.text)}`; break;
      case 'reqend': {
        const r = reqs.get(e.id) || {};
        s = `<- ${e.status} ${r.by === 'worker' ? 'worker-own ' : ''}${r.type || '?'} ${clip(r.path, 140)} ${fmtBytes(e.bytes)}${e.ms != null ? ` in ${e.ms} ms` : ''}${e.worker ? ' (from worker)' : ''} [asked at ${Math.round(r.t ?? e.t)}]`;
        break;
      }
      case 'reqfail': { const r = reqs.get(e.id) || {}; s = `x  ${r.type || '?'} ${clip(r.path, 140)} ${clip(e.error, 80)}`; break; }
      case 'sw': s = `service worker: ${e.what}${e.state ? ` ${e.state}` : ''}${e.text ? ` ${clip(e.text, 120)}` : ''}`; break;
      case 'worker': s = `Worker ${e.what} ${clip(e.url, 100)} (alive ${e.alive})`; break;
      case 'webgl': s = `WebGL ${e.what}`; break;
      case 'visibility': s = `visibility ${e.state}`; break;
      case 'note': s = clip(e.text, 300); break;
      case 'sample': s = `sample ${sampleLine(e)}`; break;
      case 'crash': s = `!! PAGE CRASHED during "${e.step || stepAt(e.t)}"`; break;
      default: break;
    }
    if (s) timeline.push(`${fmtT(e.t)}  ${s}`);
  }
  for (const p of pending) timeline.push(`${fmtT(p.t)}  .. still unanswered at the end: ${p.type} ${clip(p.path, 140)}`);

  return {
    run: meta.run ?? 1, runs: meta.runs ?? 1, engine: meta.engine || '?', outcome, error, crash,
    step: crash ? crash.step : stepAt(endT), durationMs: Math.round(endT),
    steps,
    requests: { total: reqs.size, bytes, failed, fromWorker, http4xx, workerOwn, pending: pending.length, byKind },
    console: { total: consoleEv.length, errors: consoleEv.filter((e) => e.level === 'error').length, warnings: consoleEv.filter((e) => e.level === 'warning').length },
    pageErrors: ev.filter((e) => e.kind === 'pageerror').length,
    serviceWorker: ev.filter((e) => e.kind === 'sw').map((e) => ({ t: e.t, what: e.what, state: e.state || null })),
    controlledAt: firstControlled ? firstControlled.t : null,
    workers: { made: workerEv.filter((e) => e.what === 'made').length, ended: workerEv.filter((e) => e.what === 'ended').length },
    webglLost: ev.filter((e) => e.kind === 'webgl' && /lost/.test(e.what)).length,
    glLines,
    memory: { peakHeapMB, peakRssMB, minAvailMB },
    lastSample: lastSample ? { ...lastSample } : null,
    timeline
  };
}

/**
 * The report as log lines: one line for a run that passed (unless full), a
 * headed report for a crash or a failure.
 * @param {ReturnType<typeof buildRunReport>} r
 * @param {{ full?: boolean, maxTimeline?: number }} [opt]
 */
export function reportLines(r, opt = {}) {
  const kinds = Object.entries(r.requests.byKind).sort((a, b) => b[1].bytes - a[1].bytes)
    .map(([k, v]) => `${k} ${v.count}/${fmtBytes(v.bytes)}${v.failed ? `/${v.failed} failed` : ''}`).join(', ');
  const secs = (/** @type {number | null} */ t) => (t == null ? 'never' : `${(t / 1000).toFixed(1)} s`);
  const who = `run ${r.run}/${r.runs} (${r.engine})`;
  const short = `${who}: ${r.outcome.toUpperCase()}` +
    (r.crash ? ` at ${secs(r.crash.t)} during "${r.crash.step}"` : r.error ? ` during "${r.step}": ${clip(r.error, 160)}` : ` in ${secs(r.durationMs)}`) +
    `; controlled ${secs(r.controlledAt)}; ${r.requests.total} requests ${fmtBytes(r.requests.bytes)}` +
    `; console errors ${r.console.errors}, page errors ${r.pageErrors}, failed requests ${r.requests.failed}` +
    `; peak heap ${r.memory.peakHeapMB ?? 'n/a'} MB, peak rss ${r.memory.peakRssMB ?? 'n/a'} MB`;
  if (r.outcome === 'passed' && !opt.full) return [short];
  const head = r.outcome === 'crashed'
    ? `==== CRASH REPORT: ${who}: page crashed at ${secs(r.crash?.t ?? null)} after navigation during "${r.crash?.step}"${r.crash?.fromError ? ' (from the error text)' : ''}`
    : r.outcome === 'failed' ? `==== FAILURE REPORT: ${who}: failed during "${r.step}": ${clip(r.error, 200)}`
      : `==== REPORT: ${who}: passed`;
  const max = opt.maxTimeline ?? 400;
  const tl = r.timeline.length > max ? [`  (${r.timeline.length - max} earlier lines left out here; all are in the JSON report)`, ...r.timeline.slice(-max)] : r.timeline;
  return [
    head,
    `  ${short}`,
    `  steps: ${r.steps.map((s) => `${Math.round(s.t)} ms ${s.name}`).join(' | ') || 'none'}`,
    `  requests: ${r.requests.total} (${r.requests.fromWorker} answered by the worker, ${r.requests.workerOwn} made by the worker, ${r.requests.failed} failed, ${r.requests.http4xx} HTTP >= 400, ${r.requests.pending} unanswered), ${fmtBytes(r.requests.bytes)}`,
    `  bytes per kind (count/bytes): ${kinds || 'none'}`,
    `  console: ${r.console.total} lines (${r.console.errors} errors, ${r.console.warnings} warnings); page errors ${r.pageErrors}`,
    `  service worker: ${r.serviceWorker.map((s) => `${Math.round(s.t)} ms ${s.what}${s.state ? ` ${s.state}` : ''}`).join(' | ') || 'no event seen'}; page controlled ${secs(r.controlledAt)}`,
    `  Workers made ${r.workers.made}, ended ${r.workers.ended}; WebGL contexts lost ${r.webglLost}; WebGL/shader lines: ${r.glLines.length ? r.glLines.join(' | ') : 'none'}`,
    `  memory: peak JS heap ${r.memory.peakHeapMB ?? 'n/a'} MB, peak browser rss ${r.memory.peakRssMB ?? 'n/a'} MB, least available ${r.memory.minAvailMB ?? 'n/a'} MB`,
    `  last state read: ${r.lastSample ? `${Math.round(r.lastSample.t)} ms ${sampleLine(r.lastSample)}` : 'none'}`,
    `  -- timeline (ms since navigation, ${r.timeline.length} lines)`,
    ...tl.map((s) => `  ${s}`),
    `==== END OF REPORT (${who})`
  ];
}

// ------------------------------------------------------------- driver ---

// Resident memory of this check's browser processes (descendants of this
// Node process, so another browser on the same machine is not counted), by
// process name (Linux /proc). Null where it cannot be read.
/** @param {string} engine */
function browserMemory(engine) {
  try {
    /** @type {Map<number, { ppid: number, name: string, kb: number }>} */
    const procs = new Map();
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      let status;
      try { status = readFileSync(`/proc/${pid}/status`, 'utf8'); } catch (err) { continue; }
      procs.set(Number(pid), {
        ppid: Number(/^PPid:\s+(\d+)/m.exec(status)?.[1] || 0),
        name: /^Name:\s+(.*)$/m.exec(status)?.[1] || '',
        kb: Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] || 0)
      });
    }
    const mine = (/** @type {number} */ pid) => {
      for (let p = pid, n = 0; p > 1 && n < 64; n++) { if (p === process.pid) return true; p = procs.get(p)?.ppid ?? 0; }
      return false;
    };
    /** @type {Record<string, number>} */
    const byName = {};
    for (const [pid, p] of procs) {
      if (pid === process.pid || !mine(pid)) continue;
      if (!(engine === 'webkit' ? /webkit|wpe|minibrowser/i : /chrom|headless/i).test(p.name)) continue;
      byName[p.name] = (byName[p.name] || 0) + Math.round(p.kb / 1024);
    }
    const avail = /^MemAvailable:\s+(\d+)/m.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1];
    return { rssMB: byName, availableMB: avail ? Math.round(Number(avail) / 1024) : null };
  } catch (err) { return null; }
}

// Runs in every page before its own scripts: reports, through the exposed
// __liveCheckNote, the worker's registration and states, Workers made and
// ended, WebGL context losses and visibility changes, the moment they happen
// (a crash loses nothing that was already sent). Observes only: every
// wrapped call goes through unchanged.
const INIT_SCRIPT = `(() => {
  if (window.top !== window) return;
  const lc = window.__liveCheck = { webglLost: 0, workersAlive: 0, workersMade: 0 };
  const send = (o) => { try { window.__liveCheckNote(o); } catch (err) { /* binding gone */ } };
  addEventListener('webglcontextlost', (e) => { lc.webglLost++; send({ kind: 'webgl', what: 'context lost on #' + ((e.target && e.target.id) || '?') }); }, true);
  addEventListener('webglcontextrestored', () => send({ kind: 'webgl', what: 'context restored' }), true);
  document.addEventListener('visibilitychange', () => send({ kind: 'visibility', state: document.visibilityState }));
  if (typeof Worker === 'function') {
    const W = Worker;
    window.Worker = class extends W {
      constructor(url, opts) {
        super(url, opts);
        lc.workersAlive++; lc.workersMade++;
        send({ kind: 'worker', what: 'made', url: String(url), alive: lc.workersAlive });
      }
      terminate() {
        lc.workersAlive--;
        send({ kind: 'worker', what: 'ended', url: '', alive: lc.workersAlive });
        return super.terminate();
      }
    };
  }
  const sw = navigator.serviceWorker;
  if (!sw) return;
  const watched = new WeakSet();
  const watchWorker = (w, role) => {
    if (!w || watched.has(w)) return;
    watched.add(w);
    send({ kind: 'sw', what: role, state: w.state });
    w.addEventListener('statechange', () => send({ kind: 'sw', what: 'state', state: w.state }));
  };
  const watchReg = (reg) => {
    if (!reg) return;
    watchWorker(reg.installing, 'installing'); watchWorker(reg.waiting, 'waiting'); watchWorker(reg.active, 'active');
    reg.addEventListener('updatefound', () => { send({ kind: 'sw', what: 'updatefound' }); watchWorker(reg.installing, 'installing'); });
  };
  sw.addEventListener('controllerchange', () => send({ kind: 'sw', what: 'controllerchange' }));
  const reg0 = ServiceWorkerContainer.prototype.register;
  ServiceWorkerContainer.prototype.register = function (...a) {
    send({ kind: 'sw', what: 'register called' });
    const p = reg0.apply(this, a);
    p.then((reg) => { send({ kind: 'sw', what: 'registered', text: reg.scope }); watchReg(reg); },
      (err) => send({ kind: 'sw', what: 'register failed', text: String(err && err.message || err) }));
    return p;
  };
  sw.getRegistration().then((reg) => { if (reg) { send({ kind: 'sw', what: 'already registered' }); watchReg(reg); } }, () => {});
})();`;

// The ~2 s look at the app: cheap, no request (version.js is imported only
// once the page has loaded it itself, from the module map).
const SAMPLE = async () => {
  const lc = /** @type {any} */ (window).__liveCheck || {};
  if (!lc.shell && document.readyState === 'complete') {
    try { lc.shell = (await import(new URL('js/version.js', document.baseURI).href)).SHELL_VERSION; } catch (err) { lc.shell = null; }
  }
  const reg = await navigator.serviceWorker?.getRegistration().catch(() => null);
  const w = reg && (reg.installing || reg.waiting || reg.active);
  const m = /** @type {any} */ (performance).memory;
  return {
    ready: document.readyState,
    vis: document.visibilityState,
    shell: lc.shell || null,
    controlled: !!navigator.serviceWorker?.controller,
    sw: reg ? `${reg.installing ? 'installing' : reg.waiting ? 'waiting' : reg.active ? 'active' : 'none'}:${w?.state}` : 'none',
    caches: await caches.keys().catch((err) => `error: ${err.message}`),
    universe: !!document.body?.classList.contains('universe-on'),
    webglLost: lc.webglLost || 0,
    workers: lc.workersAlive || 0,
    heapMB: m ? { used: Math.round(m.usedJSHeapSize / 1048576), total: Math.round(m.totalJSHeapSize / 1048576), limit: Math.round(m.jsHeapSizeLimit / 1048576) } : null,
    resources: performance.getEntriesByType('resource').length,
    sky: !!(/** @type {any} */ (window).__aladin) || !!document.querySelector('#aladin-lite-div canvas')
  };
};

// What the page knows about its worker, and which version each side reports.
/** @param {any} p */
const state = (p) => p.evaluate(async () => {
  /** @type {any} */
  const out = { url: location.href, controlled: !!navigator.serviceWorker?.controller, swSupported: 'serviceWorker' in navigator };
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    out.registration = reg ? {
      scope: reg.scope,
      active: reg.active ? `${reg.active.state} ${reg.active.scriptURL}` : null,
      waiting: reg.waiting ? reg.waiting.state : null,
      installing: reg.installing ? reg.installing.state : null
    } : null;
  } catch (err) { out.registration = `error: ${/** @type {Error} */ (err).message}`; }
  try { out.pageShellVersion = (await import(new URL('js/version.js', document.baseURI).href)).SHELL_VERSION; } catch (err) { out.pageShellVersion = `error: ${/** @type {Error} */ (err).message}`; }
  const ctl = navigator.serviceWorker?.controller;
  out.workerVersion = ctl ? await new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve('no answer'), 3000);
    ch.port1.onmessage = (e) => { clearTimeout(t); resolve(e.data?.version || 'no version'); };
    ctl.postMessage({ type: 'dsa-version' }, [ch.port2]);
  }) : null;
  try { out.caches = await caches.keys(); } catch (err) { out.caches = `error: ${/** @type {Error} */ (err).message}`; }
  out.aladin = !!(/** @type {any} */ (window).__aladin) || !!document.querySelector('#aladin-lite-div canvas');
  return out;
});

async function loadPlaywright() {
  for (const c of [process.env.PLAYWRIGHT_MODULE, 'playwright', '/opt/node22/lib/node_modules/playwright/index.mjs'].filter(Boolean)) {
    try { return await import(/** @type {string} */ (c)); } catch (err) { /* next */ }
  }
  throw new Error('playwright not found: npm i --no-save playwright');
}

async function main() {
  const ENGINE = process.env.BROWSER_ENGINE || 'chromium';
  const RAW = process.env.LIVE_URL || 'https://alexjcurry42.github.io/Proj1/';
  const REPEAT = Number(process.env.REPEAT || '1');
  const HOLD_MS = Number(process.env.FIRST_VISIT_HOLD_S || '40') * 1000;
  const FAIL_AT = (process.env.LIVE_CHECK_FAIL_AT || '').trim().toLowerCase();
  const OUT = process.env.LIVE_CHECK_OUT || 'live-check-report.json';
  const VERBOSE = process.env.LIVE_CHECK_VERBOSE === '1';
  /** @type {URL} */
  let BASE;
  try {
    BASE = new URL(RAW);
    const loopback = BASE.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(BASE.hostname);
    if ((BASE.protocol !== 'https:' && !loopback) || !BASE.pathname.endsWith('/') || BASE.search || BASE.hash) throw new Error('not an https folder URL');
  } catch (err) {
    console.error(`LIVE_URL is not usable (${/** @type {Error} */ (err).message})`);
    process.exit(2);
  }
  if (!['chromium', 'webkit'].includes(ENGINE)) { console.error(`unknown engine ${ENGINE}`); process.exit(2); }
  if (!Number.isInteger(REPEAT) || REPEAT < 1 || REPEAT > 20) { console.error(`REPEAT must be a whole number from 1 to 20 (got ${process.env.REPEAT})`); process.exit(2); }
  if (!Number.isFinite(HOLD_MS) || HOLD_MS < 0 || HOLD_MS > 120000) { console.error('FIRST_VISIT_HOLD_S must be 0 to 120'); process.exit(2); }

  const log = (/** @type {any[]} */ ...a) => console.log(...a);
  const short = (/** @type {string} */ u) => {
    try { const x = new URL(u); return x.origin === BASE.origin ? x.pathname.slice(BASE.pathname.length - 1) + x.search : `${x.host}${x.pathname}`.slice(0, 160); } catch (err) { return String(u).slice(0, 160); }
  };
  const pw = await loadPlaywright();
  const browser = await pw[ENGINE].launch();
  const full = REPEAT === 1;
  log(`engine: ${ENGINE}  ${browser.version()}  site: ${BASE.href}  runs: ${REPEAT} (${full ? 'full sequence' : 'first visit only'}), first visit watched ${HOLD_MS / 1000} s${FAIL_AT ? `, forced failure at step "${FAIL_AT}"` : ''}`);

  /** @param {number} i */
  async function runOnce(i) {
    const rec = { events: /** @type {any[]} */ ([]), t0: Date.now(), step: 'start', crashed: false, live: true };
    const now = () => Date.now() - rec.t0;
    const push = (/** @type {any} */ e, t = now()) => { if (rec.live) rec.events.push({ t, ...e }); };
    /** @type {(v?: any) => void} */
    let onCrash = () => {};
    const crashed = new Promise((resolve) => { onCrash = resolve; });
    const enter = (/** @type {string} */ name) => {
      rec.step = name;
      push({ kind: 'step', name });
      if (VERBOSE) log(`  [run ${i}] ${(now() / 1000).toFixed(1)} s  ${name}`);
      if (FAIL_AT && name.toLowerCase().includes(FAIL_AT)) throw new Error(`forced failure (LIVE_CHECK_FAIL_AT=${FAIL_AT}) at step "${name}"`);
    };
    // A wait that ends early, with an error, when the page dies.
    const pause = async (/** @type {number} */ ms) => {
      await Promise.race([new Promise((r) => setTimeout(r, ms)), crashed]);
      if (rec.crashed) throw new Error('page crashed');
    };

    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, serviceWorkers: 'allow' });
    await ctx.exposeFunction('__liveCheckNote', (/** @type {any} */ o) => { if (o && typeof o === 'object') push(o); });
    await ctx.addInitScript(INIT_SCRIPT);
    /** @type {WeakMap<object, number>} */
    const ids = new WeakMap();
    let nextId = 1;
    ctx.on('request', (/** @type {any} */ r) => {
      ids.set(r, nextId);
      push({ kind: 'req', id: nextId++, path: short(r.url()), type: r.resourceType(), by: r.serviceWorker?.() ? 'worker' : 'page' });
    });
    ctx.on('requestfinished', async (/** @type {any} */ r) => {
      const t = now();
      const res = await r.response().catch(() => null);
      const sizes = await r.sizes().catch(() => null);
      const tm = r.timing();
      let bytes = sizes?.responseBodySize;
      if (!(bytes > 0)) bytes = Number(res?.headers()['content-length'] || 0);
      push({ kind: 'reqend', id: ids.get(r), status: res?.status() ?? 0, bytes, ms: tm && tm.responseEnd >= 0 ? Math.round(tm.responseEnd) : null, worker: !!res?.fromServiceWorker() }, t);
    });
    ctx.on('requestfailed', (/** @type {any} */ r) => push({ kind: 'reqfail', id: ids.get(r), error: r.failure()?.errorText || '?' }));

    const page = await ctx.newPage();
    page.on('console', (/** @type {any} */ m) => push({ kind: 'console', level: m.type(), text: m.text().slice(0, 400) }));
    page.on('pageerror', (/** @type {any} */ e) => push({ kind: 'pageerror', text: String(e.message).slice(0, 400) }));
    page.on('crash', () => {
      rec.crashed = true;
      push({ kind: 'crash', step: rec.step });
      // Written at once, before anything else can fail.
      log(`!! [run ${i}/${REPEAT}] ${(now() / 1000).toFixed(1)} s after navigation: PAGE CRASHED (the renderer process died) during "${rec.step}"; full report follows`);
      onCrash();
    });

    let sampling = false;
    const takeSample = async () => {
      if (sampling || rec.crashed || !rec.live) return;
      sampling = true;
      const t = now();
      try {
        const s = await page.evaluate(SAMPLE);
        push({ kind: 'sample', ...s, memory: browserMemory(ENGINE) }, t);
        if (VERBOSE) log(`  [run ${i}] ${(t / 1000).toFixed(1)} s  sample ${sampleLine(s)}`);
      } catch (err) { /* navigating, or the page died: the crash event says which */ }
      sampling = false;
    };
    const sampler = setInterval(takeSample, 2000);

    let error = null;
    /** @type {any} */
    let afterCrash = null;
    try {
      enter('first visit: loading the page');
      rec.t0 = Date.now();   // the timeline counts from the navigation
      rec.events.forEach((e) => { e.t = 0; });
      await Promise.race([page.goto(BASE.href, { waitUntil: 'load', timeout: 60000 }), crashed.then(() => { throw new Error('page crashed'); })]);
      enter('first visit: waiting for the worker');
      const end = Date.now() + 45000;
      let tookOver = 'no (time up)';
      while (Date.now() < end) {
        if (await page.evaluate(() => !!navigator.serviceWorker?.controller)) { tookOver = 'yes'; break; }
        await pause(1000);
      }
      push({ kind: 'note', text: `worker controls the page within 45 s: ${tookOver}` });
      enter('first visit: settling');
      await pause(3000);
      enter(`first visit: watching until ${HOLD_MS / 1000} s`);
      await pause(Math.max(0, HOLD_MS - now()));
      await takeSample();
      const st = await state(page);
      push({ kind: 'note', text: `state: ${JSON.stringify(st)}` });
      if (full) log(`  first visit, state: ${JSON.stringify(st)}`);

      if (full) {
        enter('reload');
        await page.reload({ waitUntil: 'load', timeout: 60000 });
        await pause(8000);
        log(`  after one reload, state: ${JSON.stringify(await state(page))}`);

        enter('?universe=1');
        await page.goto(new URL('?universe=1', BASE).href, { waitUntil: 'load', timeout: 60000 });
        await pause(15000);
        const uni = await page.evaluate(() => {
          const sw = document.getElementById('world-switch');
          const cv = /** @type {HTMLCanvasElement | null} */ (document.getElementById('cosmos-canvas'));
          let webgl2 = null;
          try { webgl2 = !!document.createElement('canvas').getContext('webgl2'); } catch (err) { webgl2 = `error: ${/** @type {Error} */ (err).message}`; }
          return {
            url: location.href,
            worldSwitch: sw ? { visible: sw.getBoundingClientRect().height > 0, checked: [...sw.querySelectorAll('button')].map((b) => `${b.textContent}:${b.getAttribute('aria-checked')}`) } : null,
            universeOn: document.body.classList.contains('universe-on'),
            canvas: cv ? { w: cv.width, h: cv.height, visible: getComputedStyle(cv).display !== 'none' && cv.getBoundingClientRect().height > 0 } : null,
            webgl2,
            toasts: [...document.querySelectorAll('.toast')].map((t) => (t.textContent || '').trim().slice(0, 200)),
            devPref: (() => { try { return Object.keys(localStorage).filter((k) => /universe/.test(k)).map((k) => `${k}=${localStorage.getItem(k)}`); } catch (err) { return 'n/a'; } })()
          };
        });
        log(`  universe: ${JSON.stringify(uni)}`);
        log(`  state: ${JSON.stringify(await state(page))}`);
        enter('screenshot');
        const shot = await page.screenshot({ type: 'jpeg', quality: 45 });
        log(`  screenshot (${shot.length} bytes, 390x844 JPEG, base64):\nSCREENSHOT-BEGIN\n${shot.toString('base64')}\nSCREENSHOT-END`);
      }
      enter('done');
    } catch (err) {
      error = /** @type {Error} */ (err).message.split('\n')[0];
      if (rec.crashed && !/crash/i.test(error)) error = `page crashed (then: ${error})`;
      // A failed step on a living page: one last look at the app (a dead page skips it).
      if (!rec.crashed) await Promise.race([takeSample(), new Promise((r) => setTimeout(r, 5000))]);
    }
    clearInterval(sampler);
    const endT = now();
    rec.live = false;   // nothing below belongs to this run's timeline
    if (rec.crashed) {
      // Evidence only, not a retry: the run fails whatever this page shows.
      try {
        const p2 = await ctx.newPage();
        await p2.goto(BASE.href, { waitUntil: 'load', timeout: 30000 });
        await p2.waitForTimeout(5000);
        afterCrash = await state(p2);
      } catch (err) { afterCrash = { error: /** @type {Error} */ (err).message.split('\n')[0] }; }
    }
    await ctx.close().catch(() => null);
    const report = buildRunReport(rec.events, { run: i, runs: REPEAT, engine: ENGINE, error, endT });
    for (const line of reportLines(report)) log(line);
    if (afterCrash) log(`  after the crash, one fresh page in the same context: ${JSON.stringify(afterCrash)}`);
    if (report.outcome === 'crashed') log(`::error title=Live check (${ENGINE}) run ${i}::page crashed at ${((report.crash?.t ?? 0) / 1000).toFixed(1)} s during ${report.crash?.step}`);
    else if (report.outcome === 'failed') log(`::error title=Live check (${ENGINE}) run ${i}::failed during ${report.step}: ${error}`);
    if (full && report.outcome === 'passed') {
      log(`\n== summary: ${report.console.errors + report.console.warnings} console errors/warnings, ${report.pageErrors} page errors, ${report.requests.failed} failed requests, ${report.requests.http4xx} HTTP >= 400; WebGL/shader lines: ${report.glLines.length ? report.glLines.join(' | ') : 'none'}`);
    }
    return { report, events: rec.events, afterCrash };
  }

  const runs = [];
  for (let i = 1; i <= REPEAT; i++) {
    if (!full) log(`\n== run ${i}/${REPEAT}: first visit in a fresh context`);
    else log('\n== first visit, one reload, ?universe=1');
    runs.push(await runOnce(i));
  }
  await browser.close().catch(() => null);
  const crashedN = runs.filter((r) => r.report.outcome === 'crashed').length;
  const failedN = runs.filter((r) => r.report.outcome === 'failed').length;
  try {
    writeFileSync(OUT, JSON.stringify({ engine: ENGINE, site: BASE.href, repeat: REPEAT, holdMs: HOLD_MS, forcedFailAt: FAIL_AT || null, runs }, null, 1));
    log(`\nJSON report: ${OUT}`);
  } catch (err) { log(`\ncould not write ${OUT}: ${/** @type {Error} */ (err).message}`); }
  log(`== RESULT (${ENGINE}): ${runs.length} run(s): ${crashedN} crashed, ${failedN} failed, ${runs.length - crashedN - failedN} passed` +
    (runs.length > 1 ? ` [${runs.map((r) => `${r.report.run}:${r.report.outcome}${r.report.crash ? `@${(r.report.crash.t / 1000).toFixed(1)}s` : ''}`).join(' ')}]` : ''));
  process.exit(crashedN ? 3 : failedN ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
