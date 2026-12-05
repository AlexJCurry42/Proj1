// Project Planetarium — a look at the DEPLOYED site through its own service
// worker, in a real engine (tests/browser/run.mjs only ever drives a local
// server). Run by .github/workflows/live-check.yml (manual dispatch).
//
// Prints, for one engine: whether a worker registers, installs and controls
// the page; the shell version the page and the worker report, before and
// after one reload; every console error, page error and failed request;
// then, at ?universe=1, whether the Sky | Universe switch and the map's
// canvas appear, any WebGL or shader error text, and a small screenshot
// (base64 JPEG between markers, to decode from the log).
//
// While the first visit waits for the worker it prints a heartbeat every
// few seconds (worker and cache state, what the page has loaded, the
// browser's process memory). If the page's renderer dies, the moment it
// does it prints what it knew: the step, the last heartbeat, the last
// requests and console lines. It then opens one fresh page in the same
// profile, only to say what the worker had done by then, and exits with
// code 3 ("page crashed"); any other failure exits with 1 and names its
// step. Nothing is retried: a crash always fails the run.
//
// Env: BROWSER_ENGINE (chromium | webkit), LIVE_URL (default the live site;
// any https URL ending in '/', e.g. a preview; http only for a loopback
// server, to try the check against a local copy).
import { readdirSync, readFileSync } from 'node:fs';

const ENGINE = process.env.BROWSER_ENGINE || 'chromium';
const RAW = process.env.LIVE_URL || 'https://alexjcurry42.github.io/Proj1/';
let BASE;
try {
  BASE = new URL(RAW);
  const loopback = BASE.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(BASE.hostname);
  if ((BASE.protocol !== 'https:' && !loopback) || !BASE.pathname.endsWith('/') || BASE.search || BASE.hash) throw new Error('not an https folder URL');
} catch (err) {
  console.error(`LIVE_URL is not usable (${err.message})`);
  process.exit(2);
}
if (!['chromium', 'webkit'].includes(ENGINE)) { console.error(`unknown engine ${ENGINE}`); process.exit(2); }

const pw = await import('playwright');
const browser = await pw[ENGINE].launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, serviceWorkers: 'allow' });
const page = await ctx.newPage();
const T0 = Date.now();
const secs = () => ((Date.now() - T0) / 1000).toFixed(1);
const log = (...a) => console.log(...a);
const events = [];
const note = (s) => { events.push(s); log(`  [${secs()} s] ${s}`); };
// The last few requests and console lines, of every kind, for a crash report.
const ring = (arr, s, n) => { arr.push(`${secs()} s ${s}`); if (arr.length > n) arr.shift(); };
const recentRequests = [];
const recentConsole = [];
const short = (u) => { try { const x = new URL(u); return x.origin === BASE.origin ? x.pathname.slice(BASE.pathname.length - 1) + x.search : `${x.host}${x.pathname}`.slice(0, 120); } catch (err) { return String(u).slice(0, 120); } };
const counts = { asked: 0, answered: 0, byWorker: 0, failed: 0, workerOwn: 0 };
page.on('console', (m) => {
  ring(recentConsole, `console.${m.type()}: ${m.text().slice(0, 200)}`, 15);
  if (m.type() === 'error' || m.type() === 'warning') note(`console.${m.type()}: ${m.text().slice(0, 400)}`);
});
page.on('pageerror', (e) => note(`pageerror: ${String(e.message).slice(0, 400)}`));
page.on('request', (r) => { counts.asked++; ring(recentRequests, `-> ${r.resourceType()} ${short(r.url())}`, 30); });
page.on('requestfailed', (r) => {
  counts.failed++;
  ring(recentRequests, `x  ${short(r.url())} ${r.failure()?.errorText}`, 30);
  note(`requestfailed: ${r.url().slice(0, 160)} — ${r.failure()?.errorText}`);
});
page.on('response', (r) => {
  counts.answered++;
  if (r.fromServiceWorker()) counts.byWorker++;
  ring(recentRequests, `<- ${r.status()}${r.fromServiceWorker() ? ' (worker)' : ''} ${short(r.url())}`, 30);
  if (r.status() >= 400) note(`HTTP ${r.status()}: ${r.url().slice(0, 160)}`);
});
// The worker's own fetches (its install), where Playwright reports them:
// Chromium only; on WebKit this stays 0 whatever the worker fetched.
ctx.on('request', (r) => { if (r.serviceWorker()) counts.workerOwn++; });

// Resident memory of the browser's processes, by process name (Linux /proc;
// the runner runs nothing else of the kind). Null where it cannot be read.
function browserMemory() {
  try {
    const byName = {};
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      let status;
      try { status = readFileSync(`/proc/${pid}/status`, 'utf8'); } catch (err) { continue; }
      const name = /^Name:\s+(.*)$/m.exec(status)?.[1] || '';
      if (!(ENGINE === 'webkit' ? /webkit|wpe|minibrowser/i : /chrom|headless/i).test(name)) continue;
      const kb = Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] || 0);
      byName[name] = (byName[name] || 0) + Math.round(kb / 1024);
    }
    const avail = /^MemAvailable:\s+(\d+)/m.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1];
    return { rssMB: byName, availableMB: avail ? Math.round(Number(avail) / 1024) : null };
  } catch (err) { return null; }
}

// The step the run is in, the last heartbeat, and the crash, if any.
let step = 'start';
let lastBeat = null;
let crash = null;
page.on('crash', () => {
  crash = { at: secs(), step };
  // Written at once, before anything else can fail.
  log(`\n!! [${crash.at} s] PAGE CRASHED (the renderer process died) during: ${step}`);
  log(`!! last heartbeat: ${lastBeat ? JSON.stringify(lastBeat) : 'none yet'}`);
  log(`!! requests seen by the page: ${JSON.stringify(counts)}`);
  log(`!! browser memory now: ${JSON.stringify(browserMemory())}`);
  log(`!! last ${recentRequests.length} requests:\n${recentRequests.map((s) => `     ${s}`).join('\n')}`);
  log(`!! last ${recentConsole.length} console lines:\n${recentConsole.map((s) => `     ${s}`).join('\n')}`);
});

// What the page knows about its worker, and which version each side reports.
const state = (p = page) => p.evaluate(async () => {
  const out = { url: location.href, controlled: !!navigator.serviceWorker?.controller, swSupported: 'serviceWorker' in navigator };
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    out.registration = reg ? {
      scope: reg.scope,
      active: reg.active ? `${reg.active.state} ${reg.active.scriptURL}` : null,
      waiting: reg.waiting ? reg.waiting.state : null,
      installing: reg.installing ? reg.installing.state : null
    } : null;
  } catch (err) { out.registration = `error: ${err.message}`; }
  try { out.pageShellVersion = (await import(new URL('js/version.js', document.baseURI).href)).SHELL_VERSION; } catch (err) { out.pageShellVersion = `error: ${err.message}`; }
  const ctl = navigator.serviceWorker?.controller;
  out.workerVersion = ctl ? await new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve('no answer'), 3000);
    ch.port1.onmessage = (e) => { clearTimeout(t); resolve(e.data?.version || 'no version'); };
    ctl.postMessage({ type: 'dsa-version' }, [ch.port2]);
  }) : null;
  try { out.caches = await caches.keys(); } catch (err) { out.caches = `error: ${err.message}`; }
  out.aladin = !!window.__aladin || !!document.querySelector('#aladin-lite-div canvas');
  return out;
});

// One light look while waiting for the worker: no import, no message.
const beat = () => page.evaluate(async () => {
  const reg = await navigator.serviceWorker?.getRegistration().catch(() => null);
  const w = reg && (reg.installing || reg.waiting || reg.active);
  const res = performance.getEntriesByType('resource');
  return {
    controlled: !!navigator.serviceWorker?.controller,
    worker: reg ? `${reg.installing ? 'installing' : reg.waiting ? 'waiting' : reg.active ? 'active' : 'none'}:${w?.state}` : 'no registration',
    caches: await caches.keys().catch((err) => `error: ${err.message}`),
    ready: document.readyState,
    resources: res.length,
    wasm: res.filter((e) => /\.wasm/.test(e.name)).length,
    sky: !!window.__aladin || !!document.querySelector('#aladin-lite-div canvas')
  };
});

// Polls until the page is controlled, the time is up or the page dies; a
// heartbeat line every few seconds. Says which of the three it was.
async function waitControlled(ms) {
  const end = Date.now() + ms;
  let next = 0;
  for (;;) {
    let b;
    try { b = await beat(); } catch (err) { return crash ? 'page crashed' : `error: ${err.message.split('\n')[0]}`; }
    lastBeat = { at: secs(), ...b };
    if (b.controlled) return 'yes';
    if (Date.now() >= next) { log(`  heartbeat ${JSON.stringify(lastBeat)} memory ${JSON.stringify(browserMemory())}`); next = Date.now() + 5000; }
    if (Date.now() >= end) return 'no (time up)';
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function run() {
  log(`engine: ${ENGINE}  ${browser.version()}  site: ${BASE.href}`);
  log('\n== first visit');
  step = 'first visit: loading the page';
  await page.goto(BASE.href, { waitUntil: 'load', timeout: 60000 });
  log(`  [${secs()} s] page loaded`);
  step = 'first visit: waiting for the worker';
  const tookOver = await waitControlled(45000);
  log(`  [${secs()} s] worker controls the page within 45 s: ${tookOver}; requests seen by the page: ${JSON.stringify(counts)}`);
  step = 'first visit: settling';
  await page.waitForTimeout(3000);
  log(`  state: ${JSON.stringify(await state())}`);

  log('\n== one reload');
  step = 'reload';
  await page.reload({ waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(8000);
  log(`  state: ${JSON.stringify(await state())}`);

  log('\n== ?universe=1');
  step = '?universe=1';
  await page.goto(new URL('?universe=1', BASE).href, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(15000);
  const uni = await page.evaluate(() => {
    const sw = document.getElementById('world-switch');
    const cv = document.getElementById('cosmos-canvas');
    let webgl2 = null;
    try { webgl2 = !!document.createElement('canvas').getContext('webgl2'); } catch (err) { webgl2 = `error: ${err.message}`; }
    return {
      url: location.href,
      worldSwitch: sw ? { visible: sw.getBoundingClientRect().height > 0, checked: [...sw.querySelectorAll('button')].map((b) => `${b.textContent}:${b.getAttribute('aria-checked')}`) } : null,
      universeOn: document.body.classList.contains('universe-on'),
      canvas: cv ? { w: cv.width, h: cv.height, visible: getComputedStyle(cv).display !== 'none' && cv.getBoundingClientRect().height > 0 } : null,
      webgl2,
      toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent.trim().slice(0, 200)),
      devPref: (() => { try { return Object.keys(localStorage).filter((k) => /universe/.test(k)).map((k) => `${k}=${localStorage.getItem(k)}`); } catch (err) { return 'n/a'; } })()
    };
  });
  log(`  universe: ${JSON.stringify(uni)}`);
  log(`  state: ${JSON.stringify(await state())}`);
  const shot = await page.screenshot({ type: 'jpeg', quality: 45 });
  log(`  screenshot (${shot.length} bytes, 390x844 JPEG, base64):\nSCREENSHOT-BEGIN\n${shot.toString('base64')}\nSCREENSHOT-END`);
  const glErr = events.filter((e) => /webgl|shader|glsl|GL_|context lost/i.test(e));
  log(`\n== summary: ${events.length} errors/warnings/failed requests; WebGL/shader lines: ${glErr.length ? glErr.join(' | ') : 'none'}`);
}

let failure = null;
try { await run(); } catch (err) { failure = err; }
if (crash) {
  // Evidence only, not a retry: the run fails whatever this page shows.
  log(`\n== after the crash: one fresh page in the same profile, to see what the worker had done`);
  try {
    const p2 = await ctx.newPage();
    await p2.goto(BASE.href, { waitUntil: 'load', timeout: 30000 });
    await p2.waitForTimeout(5000);
    log(`  state: ${JSON.stringify(await state(p2))}`);
  } catch (err) { log(`  could not look: ${err.message.split('\n')[0]}`); }
  log(`\n== RESULT: PAGE CRASHED at ${crash.at} s during "${crash.step}" (${ENGINE}); details above, under "!!"`);
  log(`::error title=Live check (${ENGINE})::page crashed at ${crash.at} s during ${crash.step}`);
  await browser.close().catch(() => null);
  process.exit(3);
}
if (failure) {
  log(`\n== RESULT: FAILED during "${step}" (${ENGINE}): ${failure.message.split('\n')[0]}`);
  log(`::error title=Live check (${ENGINE})::failed during ${step}: ${failure.message.split('\n')[0]}`);
  log(`  last heartbeat: ${lastBeat ? JSON.stringify(lastBeat) : 'none'}; requests seen by the page: ${JSON.stringify(counts)}`);
  await browser.close().catch(() => null);
  process.exit(1);
}
await browser.close();
