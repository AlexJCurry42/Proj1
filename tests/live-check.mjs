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
// Env: BROWSER_ENGINE (chromium | webkit), LIVE_URL (default the live site;
// any https URL ending in '/', e.g. a preview).
const ENGINE = process.env.BROWSER_ENGINE || 'chromium';
const RAW = process.env.LIVE_URL || 'https://alexjcurry42.github.io/Proj1/';
let BASE;
try {
  BASE = new URL(RAW);
  if (BASE.protocol !== 'https:' || !BASE.pathname.endsWith('/') || BASE.search || BASE.hash) throw new Error('not an https folder URL');
} catch (err) {
  console.error(`LIVE_URL is not usable (${err.message})`);
  process.exit(2);
}
if (!['chromium', 'webkit'].includes(ENGINE)) { console.error(`unknown engine ${ENGINE}`); process.exit(2); }

const pw = await import('playwright');
const browser = await pw[ENGINE].launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, serviceWorkers: 'allow' });
const page = await ctx.newPage();
const log = (...a) => console.log(...a);
const events = [];
const note = (s) => { events.push(s); log(`  [${((Date.now() - T0) / 1000).toFixed(1)} s] ${s}`); };
const T0 = Date.now();
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') note(`console.${m.type()}: ${m.text().slice(0, 400)}`); });
page.on('pageerror', (e) => note(`pageerror: ${String(e.message).slice(0, 400)}`));
page.on('requestfailed', (r) => note(`requestfailed: ${r.url().slice(0, 160)} — ${r.failure()?.errorText}`));
page.on('response', (r) => { if (r.status() >= 400) note(`HTTP ${r.status()}: ${r.url().slice(0, 160)}`); });

// What the page knows about its worker, and which version each side reports.
const state = () => page.evaluate(async () => {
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
const waitControlled = (ms) => page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: ms }).then(() => true, () => false);

log(`engine: ${ENGINE}  ${await browser.version()}  site: ${BASE.href}`);
log('\n== first visit');
await page.goto(BASE.href, { waitUntil: 'load', timeout: 60000 });
const tookOver = await waitControlled(45000);
log(`  worker controls the page within 45 s: ${tookOver}`);
await page.waitForTimeout(3000);
log(`  state: ${JSON.stringify(await state())}`);

log('\n== one reload');
await page.reload({ waitUntil: 'load', timeout: 60000 });
await page.waitForTimeout(8000);
log(`  state: ${JSON.stringify(await state())}`);

log('\n== ?universe=1');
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
await browser.close();
