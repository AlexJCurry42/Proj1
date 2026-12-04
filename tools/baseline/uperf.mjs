// The map of the universe alone (development switch ?universe=1): open time,
// drag frame times, heap, bytes. node uperf.mjs <root> <out.json>
import { writeFile } from 'node:fs/promises';
import { pw, serve, makeStarfield, routeSky, GL_ARGS } from './common.mjs';

const [ROOT, OUTF] = process.argv.slice(2);
const UNIVERSE = true;
const srv = await serve(ROOT);
const browser = await pw.chromium.launch({ args: GL_ARGS });
const img = await makeStarfield(browser);
const out = { when: new Date().toISOString(), root: ROOT, chromium: browser.version(), boots: [], warm: [], transfer: null, idle: {}, interactions: null, cosmos: null, cycles: null, universe: null };

const INSTR = () => {
  window.__raf = 0;
  const r = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => r((t) => { window.__raf++; cb(t); });
  window.__frames = [];
  window.__events = [];
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__events.push({ name: e.name, dur: e.duration, start: e.startTime }); }).observe({ type: 'event', durationThreshold: 16, buffered: true }); } catch (e) {}
  window.__long = [];
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push(Math.round(e.duration)); }).observe({ type: 'longtask', buffered: true }); } catch (e) {}
  window.__coverGone = null;
  const t = setInterval(() => {
    const b = document.getElementById('boot-screen');
    if (document.readyState !== 'loading' && (!b || getComputedStyle(b).display === 'none' || b.classList.contains('boot-out') || +getComputedStyle(b).opacity === 0)) { window.__coverGone = performance.now(); clearInterval(t); }
  }, 20);
};

async function bootOnce(ctx, label) {
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  const t0 = Date.now();
  const servedBefore = srv.served.length;
  await page.goto(srv.base + '/' + (UNIVERSE ? '' : ''));
  await page.waitForFunction(() => performance.getEntriesByName('dsa:first-tile').length > 0, null, { timeout: 30000 }).catch(() => {});
  await page.waitForFunction(() => window.__coverGone != null, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(5000);
  const m = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const ft = performance.getEntriesByName('dsa:first-tile')[0];
    return { dcl: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd), firstTile: ft ? Math.round(ft.startTime) : null, coverGone: window.__coverGone != null ? Math.round(window.__coverGone) : null, longTasks: window.__long.slice(), marks: performance.getEntriesByType('mark').map((e) => `${e.name}@${Math.round(e.startTime)}`) };
  });
  const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
  m.jsHeapUsedMB = +(metrics.JSHeapUsedSize / 1048576).toFixed(1);
  m.jsHeapTotalMB = +(metrics.JSHeapTotalSize / 1048576).toFixed(1);
  m.nodes = metrics.Nodes;
  m.label = label;
  m.served = srv.served.slice(servedBefore);
  return { page, cdp, m };
}

// ---- the map of the universe (development switch) if the tree has it ----
if (UNIVERSE) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  await routeSky(ctx, img);
  await ctx.addInitScript(() => { try { localStorage.setItem('dsa-uiguide', 'true'); } catch (e) {} });
  await ctx.addInitScript(INSTR);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  const t = Date.now();
  await page.goto(srv.base + '/?universe=1');
  const ok = await page.waitForFunction(() => document.body.classList.contains('universe-on'), null, { timeout: 60000 }).then(() => true).catch(() => false);
  const openMs = Date.now() - t;
  await page.waitForTimeout(8000);
  await page.evaluate(() => { window.__fts = []; let last = performance.now(); const tick = (tt) => { window.__fts.push(tt - last); last = tt; window.__ftsRaf = requestAnimationFrame(tick); }; window.__ftsRaf = requestAnimationFrame(tick); });
  await page.mouse.move(640, 400); await page.mouse.down();
  for (let i = 0; i < 250; i++) { await page.mouse.move(640 + 200 * Math.sin(i / 15), 400 + 80 * Math.cos(i / 20)); await page.waitForTimeout(20); }
  await page.mouse.up();
  const f = await page.evaluate(() => { cancelAnimationFrame(window.__ftsRaf); return window.__fts.slice(2); });
  const s = [...f].sort((a, b) => a - b);
  const q = (p) => +(s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? NaN).toFixed(1);
  const mm = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
  const universeBytes = srv.served.filter((x) => x.path.startsWith('/universe/')).reduce((a, x) => a + x.raw, 0);
  out.universe = { opened: ok, openMs, drag: { frames: f.length, p50ms: q(0.5), p95ms: q(0.95), maxMs: q(1) }, heapMB: +(mm.JSHeapUsedSize / 1048576).toFixed(1), universeBytes };
  await ctx.close();
}

await writeFile(OUTF, JSON.stringify(out, null, 1));
await browser.close(); srv.close();
console.log('ok');
