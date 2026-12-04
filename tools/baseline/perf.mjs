// Phase 0 headless measurements. node perf.mjs <root> <out.json> [--universe]
import { writeFile } from 'node:fs/promises';
import { pw, serve, makeStarfield, routeSky, GL_ARGS } from './common.mjs';

const [ROOT, OUTF] = process.argv.slice(2);
const UNIVERSE = process.argv.includes('--universe');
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

// ---- cold boots: fresh context each, no service worker, no HTTP cache ----
for (let i = 0; i < 5; i++) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await routeSky(ctx, img);
  await ctx.addInitScript(() => { try { localStorage.setItem('dsa-uiguide', 'true'); } catch (e) {} });
  await ctx.addInitScript(INSTR);
  const { m } = await bootOnce(ctx, `cold-${i}`);
  if (i === 0) {
    const s = m.served;
    const sum = (f) => s.filter(f).reduce((a, x) => ({ raw: a.raw + x.raw, gz: a.gz + x.gz, n: a.n + 1 }), { raw: 0, gz: 0, n: 0 });
    out.transfer = {
      all: sum(() => true),
      engine: sum((x) => x.path.startsWith('/js/vendor/aladin/')),
      appJs: sum((x) => x.path.startsWith('/js/') && !x.path.startsWith('/js/vendor/')),
      otherVendor: sum((x) => x.path.startsWith('/js/vendor/') && !x.path.startsWith('/js/vendor/aladin/')),
      css: sum((x) => x.path.endsWith('.css')),
      html: sum((x) => x.path.endsWith('.html')),
      data: sum((x) => x.path.startsWith('/data/')),
      assets: sum((x) => x.path.startsWith('/assets/')),
      largest: [...s].sort((a, b) => b.raw - a.raw).slice(0, 12).map((x) => `${x.path} ${x.raw} B raw, ${x.gz} B gzip`)
    };
  }
  delete m.served;
  out.boots.push(m);
  await ctx.close();
}

// ---- warm boots: service worker allowed; first visit installs, then 4 reloads ----
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'allow' });
  await routeSky(ctx, img);
  await ctx.addInitScript(() => { try { localStorage.setItem('dsa-uiguide', 'true'); } catch (e) {} });
  await ctx.addInitScript(INSTR);
  const first = await bootOnce(ctx, 'sw-first-visit');
  await first.page.waitForTimeout(4000);
  const swState = await first.page.evaluate(async () => ({ controlled: !!navigator.serviceWorker?.controller, keys: await caches.keys() }));
  delete first.m.served;
  out.warm.push({ ...first.m, swState });
  await first.page.close();
  for (let i = 0; i < 4; i++) {
    const { page, m } = await bootOnce(ctx, `warm-${i}`);
    m.fromNetwork = m.served.map((x) => x.path).filter((p) => !p.startsWith('/data/')).length;
    m.fromNetworkPaths = m.served.map((x) => x.path).slice(0, 10);
    delete m.served;
    m.controlled = await page.evaluate(() => !!navigator.serviceWorker?.controller);
    out.warm.push(m);
    await page.close();
  }
  await ctx.close();
}

// ---- idle, interactions, 3-D mode, cycles: one session ----
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  await routeSky(ctx, img);
  await ctx.addInitScript(() => { try { localStorage.setItem('dsa-uiguide', 'true'); } catch (e) {} });
  await ctx.addInitScript(INSTR);
  const { page, cdp } = await bootOnce(ctx, 'session');
  const heap = async () => { await cdp.send('HeapProfiler.collectGarbage').catch(() => {}); const mm = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value])); return +(mm.JSHeapUsedSize / 1048576).toFixed(1); };
  // idle sky: rAF callbacks in 5 s with nothing changing
  await page.waitForTimeout(3000);
  let r0 = await page.evaluate(() => window.__raf);
  await page.waitForTimeout(5000);
  out.idle.skyRafPer5s = (await page.evaluate(() => window.__raf)) - r0;
  out.idle.skyHeapMB = await heap();
  // interactions (Event Timing: events >= 16 ms)
  await page.evaluate(() => { window.__events.length = 0; });
  for (const sel of ['#dock-collapse', '#dock-collapse', '#spectrum-collapse', '#spectrum-collapse', '#about-toggle']) { await page.click(sel).catch(() => {}); await page.waitForTimeout(600); }
  await page.keyboard.press('Escape');
  await page.click('#search-input');
  await page.keyboard.type('Andromeda', { delay: 80 });
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape');
  // pan by drag
  await page.mouse.move(640, 400); await page.mouse.down();
  for (let i = 0; i < 30; i++) { await page.mouse.move(640 + i * 8, 400 + i * 3); await page.waitForTimeout(16); }
  await page.mouse.up();
  await page.waitForTimeout(800);
  const ev = await page.evaluate(() => window.__events.map((e) => ({ name: e.name, dur: Math.round(e.dur) })));
  const durs = ev.map((e) => e.dur).sort((a, b) => a - b);
  out.interactions = { eventsOver16ms: ev.length, p50: durs[Math.floor(durs.length * 0.5)] ?? null, p95: durs[Math.floor(durs.length * 0.95)] ?? null, max: durs[durs.length - 1] ?? null, sample: ev.slice(0, 20) };
  // 3-D mode
  const openCosmos = async () => {
    if (await page.evaluate(() => document.getElementById('layer-dock').classList.contains('collapsed'))) await page.click('#dock-collapse');
    await page.waitForTimeout(400);
    await page.evaluate(() => { const li = [...document.querySelectorAll('#layer-dock-list li')].find((l) => /Cosmic web 3-D/.test(l.querySelector('.toggle-text')?.textContent || '')); li.scrollIntoView(); li.querySelector('input').click(); });
    const t = Date.now();
    await page.waitForFunction(() => document.getElementById('cosmos-canvas')?.style.display === 'block', null, { timeout: 60000 });
    return Date.now() - t;
  };
  const exitCosmos = async () => { await page.click('#cosmos-exit').catch(async () => page.keyboard.press('Escape')); await page.waitForFunction(() => document.getElementById('cosmos-canvas')?.style.display !== 'block', null, { timeout: 15000 }).catch(() => {}); };
  const enterMs = await openCosmos();
  await page.waitForTimeout(3000);
  const frameProbe = async (ms, drag) => {
    await page.evaluate(() => { window.__fts = []; let last = performance.now(); const tick = (t) => { window.__fts.push(t - last); last = t; if (window.__fts.length < 100000) window.__ftsRaf = requestAnimationFrame(tick); }; window.__ftsRaf = requestAnimationFrame(tick); });
    if (drag) { await page.mouse.move(640, 400); await page.mouse.down(); const steps = Math.round(ms / 20); for (let i = 0; i < steps; i++) { await page.mouse.move(640 + 200 * Math.sin(i / 15), 400 + 80 * Math.cos(i / 20)); await page.waitForTimeout(20); } await page.mouse.up(); }
    else await page.waitForTimeout(ms);
    const f = await page.evaluate(() => { cancelAnimationFrame(window.__ftsRaf); return window.__fts.slice(2); });
    const s = [...f].sort((a, b) => a - b);
    const q = (p) => +(s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? NaN).toFixed(1);
    return { frames: f.length, p50ms: q(0.5), p95ms: q(0.95), maxMs: q(1), approxFps: +(1000 / q(0.5)).toFixed(1) };
  };
  r0 = await page.evaluate(() => window.__raf);
  await page.waitForTimeout(5000);
  const cosmosIdleRaf = (await page.evaluate(() => window.__raf)) - r0;
  const dragFrames = await frameProbe(5000, true);
  out.cosmos = { enterMs, idleRafPer5s: cosmosIdleRaf, drag: dragFrames, heapMB: await heap(), canvases: await page.evaluate(() => document.querySelectorAll('canvas').length) };
  await exitCosmos();
  // 30 entry/exit cycles: heap and canvas count after each (GPU memory is not observable here)
  const cyc = [];
  for (let i = 0; i < 30; i++) {
    await openCosmos(); await page.waitForTimeout(800); await exitCosmos(); await page.waitForTimeout(300);
    if (i % 5 === 4 || i === 0) cyc.push({ cycle: i + 1, heapMB: await heap(), canvases: await page.evaluate(() => document.querySelectorAll('canvas').length), rafPerSec: await (async () => { const a = await page.evaluate(() => window.__raf); await page.waitForTimeout(1000); return (await page.evaluate(() => window.__raf)) - a; })() });
  }
  await page.waitForTimeout(16000); // past the 15 s release grace
  cyc.push({ cycle: 'after 16 s grace', heapMB: await heap(), canvases: await page.evaluate(() => document.querySelectorAll('canvas').length) });
  out.cycles = cyc;
  await ctx.close();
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
