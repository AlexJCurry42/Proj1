// Phase 0 baseline screenshots of a tree (default: the live commit).
// node shots.mjs <root> <outdir> [sizes]   sizes like 390x844,1440x900
import { mkdir, writeFile } from 'node:fs/promises';
import { pw, serve, makeStarfield, routeSky, GL_ARGS } from './common.mjs';

const ROOT = process.argv[2];
const OUT = process.argv[3];
const SIZES = (process.argv[4] || '320x568,390x844,768x1024,1024x768,1440x900,844x390').split(',').map((s) => s.split('x').map(Number));
await mkdir(OUT, { recursive: true });
const srv = await serve(ROOT);
const browser = await pw.chromium.launch({ args: GL_ARGS });
const img = await makeStarfield(browser);
const report = [];

async function fresh(w, h, { guide = false } = {}) {
  const touch = w < 1024;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: touch, isMobile: false, serviceWorkers: 'block', reducedMotion: 'no-preference' });
  await routeSky(ctx, img);
  if (!guide) await ctx.addInitScript(() => { try { localStorage.setItem('dsa-uiguide', 'true'); } catch (e) {} });
  const page = await ctx.newPage();
  page.__log = [];
  page.on('console', (m) => page.__log.push(`[${m.type()}] ${m.text()}`.slice(0, 240)));
  page.on('pageerror', (e) => page.__log.push(`[pageerror] ${e.message}`.slice(0, 240)));
  page.on('response', (r) => { if (r.status() >= 400) page.__log.push(`[http ${r.status()}] ${r.url()}`.slice(0, 240)); });
  page.on('requestfailed', (r) => page.__log.push(`[failed ${r.failure()?.errorText}] ${r.url()}`.slice(0, 240)));
  await page.goto(srv.base + '/');
  await page.waitForFunction(() => document.getElementById('boot-screen')?.classList.contains('done') || getComputedStyle(document.getElementById('boot-screen') || document.body).display === 'none' || !document.getElementById('boot-screen'), null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(5000);
  return { ctx, page };
}

/** Geometry problems visible in the DOM: horizontal overflow, controls off-screen or overlapping. */
async function inspect(page) {
  return page.evaluate(() => {
    const vw = innerWidth, vh = innerHeight;
    const out = { overflowX: document.documentElement.scrollWidth > vw, scrollW: document.documentElement.scrollWidth, offscreen: [], overlaps: [], focus: null };
    const vis = (el) => { const s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const ctrls = [...document.querySelectorAll('button, input, select, a[href], [role="slider"], [tabindex="0"]')].filter((el) => vis(el) && !el.closest('[inert]') && !el.closest('.aladin-container'));
    for (const el of ctrls) {
      const r = el.getBoundingClientRect();
      const name = el.id || el.getAttribute('aria-label') || el.textContent.trim().slice(0, 24) || el.className;
      if (el.classList.contains('skip-link') || /Skip to/.test(el.textContent)) continue;
      if (r.right > vw + 1 || r.bottom > vh + 1 || r.left < -1 || r.top < -1) out.offscreen.push(`${name} [${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)}]`);
    }
    // overlaps between top-level chrome blocks that are visible
    const blocks = ['top-bar', 'layer-dock', 'spectrum-rail', 'bottom-bar', 'detail-panel', 'zoom-stack', 'coords-hud', 'center-card', 'time-chip', 'toast-container', 'search-form'].map((id) => document.getElementById(id)).filter((el) => el && vis(el));
    const extra = [...document.querySelectorAll('.guide-card, .cosmos-legend, .toast')].filter(vis);
    const all = [...blocks, ...extra];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i].getBoundingClientRect(), b = all[j].getBoundingClientRect();
      if (all[i].contains(all[j]) || all[j].contains(all[i])) continue;
      const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left), iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ix > 2 && iy > 2) out.overlaps.push(`${all[i].id || all[i].className} x ${all[j].id || all[j].className} (${Math.round(ix)}x${Math.round(iy)})`);
    }
    const f = document.activeElement;
    out.focus = f ? (f.id || f.tagName) + (f.closest('[inert]') ? ' (INSIDE INERT)' : '') : null;
    return out;
  });
}

async function tap(page, sel, w, h) {
  try { await page.click(sel, { timeout: 3000 }); }
  catch (e) { report.push({ size: `${w}x${h}`, state: `could not click ${sel} (fell back to element.click())`, error: String(e).split('\n')[0].slice(0, 160) }); await page.evaluate((s) => document.querySelector(s)?.click(), sel); }
}

async function shot(page, name, w, h) {
  const file = `${OUT}/${w}x${h}-${name}.jpg`;
  await page.screenshot({ path: file, type: 'jpeg', quality: 62 });
  const g = await inspect(page);
  report.push({ size: `${w}x${h}`, state: name, ...g });
}

for (const [w, h] of SIZES) {
  // 1. first launch: the interface guide's first step
  {
    const { ctx, page } = await fresh(w, h, { guide: true });
    await shot(page, '01-first-launch-guide', w, h);
    report.push({ size: `${w}x${h}`, state: 'console(first launch)', log: page.__log.slice(0, 30) });
    await ctx.close();
  }
  const { ctx, page } = await fresh(w, h);
  await shot(page, '02-sky-after-boot', w, h);
  // 3. layers open
  if (await page.evaluate(() => document.getElementById('layer-dock').classList.contains('collapsed'))) await tap(page, '#dock-collapse', w, h);
  await page.waitForTimeout(700);
  await shot(page, '03-layers-open', w, h);
  await tap(page, '#dock-collapse', w, h);
  await page.waitForTimeout(500);
  // 4. spectrum rail open
  if (await page.evaluate(() => document.getElementById('spectrum-rail').classList.contains('collapsed'))) await tap(page, '#spectrum-collapse', w, h);
  await page.waitForTimeout(700);
  await shot(page, '04-spectrum-rail-open', w, h);
  await tap(page, '#spectrum-collapse', w, h);
  await page.waitForTimeout(400);
  // 5. a selected object's details: search M31 and submit
  await tap(page, '#search-input', w, h);
  await page.fill('#search-input', 'M31');
  await page.waitForTimeout(500);
  await shot(page, '05a-search-suggestions', w, h);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(6000);
  await shot(page, '05b-object-details-M31', w, h);
  await tap(page, '#detail-close', w, h);
  await page.waitForTimeout(500);
  report.push({ size: `${w}x${h}`, state: 'focus after closing details', focus: await page.evaluate(() => { const f = document.activeElement; return f ? (f.id || f.tagName) : null; }) });
  // 6. a tour step: "Show me something cool" flight
  await tap(page, '#cool-btn', w, h);
  await page.waitForTimeout(1500);
  await shot(page, '06a-tour-flight-midway', w, h);
  await page.waitForTimeout(7000);
  await shot(page, '06b-tour-arrived', w, h);
  // 7. red-light mode
  await tap(page, '#redlight-toggle', w, h);
  await page.waitForTimeout(800);
  await shot(page, '07-red-light', w, h);
  await tap(page, '#redlight-toggle', w, h);
  await page.waitForTimeout(500);
  // 8. the 3-D mode (Cosmic web 3-D) from the dock
  if (await page.evaluate(() => document.getElementById('layer-dock').classList.contains('collapsed'))) await tap(page, '#dock-collapse', w, h);
  await page.waitForTimeout(600);
  const ok = await page.evaluate(() => {
    const li = [...document.querySelectorAll('#layer-dock-list li')].find((l) => /Cosmic web 3-D/.test(l.querySelector('.toggle-text')?.textContent || ''));
    if (!li) return false; li.scrollIntoView(); li.querySelector('input').click(); return true;
  });
  if (ok) {
    await page.waitForFunction(() => document.getElementById('cosmos-canvas')?.style.display === 'block', null, { timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(4000);
    await shot(page, '08-3d-mode', w, h);
  } else report.push({ size: `${w}x${h}`, state: '08-3d-mode', error: 'dock row not found' });
  report.push({ size: `${w}x${h}`, state: 'console(session)', log: page.__log.slice(0, 40) });
  await ctx.close();
  console.log('done', w, h);
}
await writeFile(`${OUT}/report.json`, JSON.stringify(report, null, 1));
await browser.close(); srv.close();
