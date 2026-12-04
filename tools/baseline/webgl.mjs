// Work-package step 3: boot with and without WebGL2 and record what a person sees.
// node webgl.mjs <root> <outdir> <label>
import { mkdir, writeFile } from 'node:fs/promises';
import { pw, serve, makeStarfield, routeSky, GL_ARGS } from './common.mjs';

const [ROOT, OUT, LABEL] = process.argv.slice(2);
await mkdir(OUT, { recursive: true });
const srv = await serve(ROOT);
const results = [];

const CASES = [
  { id: 'A-webgl2-available', args: GL_ARGS, init: null, note: 'SwiftShader software WebGL2 (the normal headless case)' },
  { id: 'B-no-webgl2-flag', args: [...GL_ARGS, '--disable-es3-apis'], init: null, note: 'launch flag --disable-es3-apis: WebGL 1 stays, WebGL2 is not offered' },
  { id: 'C-no-webgl2-initscript', args: GL_ARGS, note: 'init script: getContext("webgl2"/"experimental-webgl2") returns null and WebGL2RenderingContext is removed, before any app script',
    init: () => {
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) { if (/webgl2/i.test(String(type))) return null; return orig.call(this, type, ...rest); };
      if (typeof OffscreenCanvas !== 'undefined') { const o2 = OffscreenCanvas.prototype.getContext; OffscreenCanvas.prototype.getContext = function (type, ...rest) { if (/webgl2/i.test(String(type))) return null; return o2.call(this, type, ...rest); }; }
      try { delete window.WebGL2RenderingContext; } catch (e) {}
    } },
  { id: 'D-no-webgl-at-all', args: ['--disable-gpu', '--disable-software-rasterizer', '--disable-webgl'], init: null, note: 'launch flags --disable-gpu --disable-software-rasterizer --disable-webgl: no WebGL of any kind' }
];

for (const c of CASES) {
  const browser = await pw.chromium.launch({ args: c.args });
  let img;
  { // the starfield needs a 2D canvas only
    img = await makeStarfield(browser);
  }
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, serviceWorkers: 'block' });
  await routeSky(ctx, img);
  await ctx.addInitScript(() => { try { localStorage.setItem('dsa-uiguide', 'true'); } catch (e) {} });
  if (c.init) await ctx.addInitScript(c.init);
  const page = await ctx.newPage();
  const log = [];
  const t0 = Date.now();
  page.on('console', (m) => log.push(`${((Date.now() - t0) / 1000).toFixed(1)}s [${m.type()}] ${m.text()}`.slice(0, 400)));
  page.on('pageerror', (e) => log.push(`${((Date.now() - t0) / 1000).toFixed(1)}s [pageerror] ${e.message}`.slice(0, 400)));
  await page.goto(srv.base + '/');
  const probe = await page.evaluate(() => {
    const c1 = document.createElement('canvas');
    let gl2 = null, gl1 = null;
    try { gl2 = !!c1.getContext('webgl2'); } catch (e) { gl2 = String(e); }
    const c2 = document.createElement('canvas');
    try { gl1 = !!c2.getContext('webgl'); } catch (e) { gl1 = String(e); }
    return { webgl2: gl2, webgl1: gl1, wasm: typeof WebAssembly === 'object' };
  });
  const snaps = {};
  for (const t of [3, 8, 25]) {
    await page.waitForTimeout(t * 1000 - (Date.now() - t0));
    await page.screenshot({ path: `${OUT}/${LABEL}-${c.id}-${t}s.jpg`, type: 'jpeg', quality: 62 });
    snaps[t] = await page.evaluate(() => {
      const vis = (el) => el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0;
      const fatal = document.getElementById('fatal-banner');
      const boot = document.getElementById('boot-screen');
      return {
        bootCover: boot ? (vis(boot) ? 'visible' : 'gone') : 'absent',
        bootText: boot && vis(boot) ? boot.innerText.replace(/\s+/g, ' ').slice(0, 400) : null,
        fatalBanner: fatal && vis(fatal) ? fatal.innerText.replace(/\s+/g, ' ').slice(0, 600) : null,
        startupCard: (() => { const c = document.getElementById('startup-failure'); return c && vis(c) ? `${c.dataset.kind}: ${c.innerText.replace(/\s+/g, ' ').slice(0, 600)}` : null; })(),
        toasts: [...document.querySelectorAll('.toast')].map((t) => t.innerText.replace(/\s+/g, ' ').slice(0, 200)),
        skyCanvases: [...document.querySelectorAll('#aladin-lite-div canvas')].length,
        searchUsable: !!document.getElementById('search-input') && !document.getElementById('search-input').closest('[inert]'),
        bodyClasses: document.body.className
      };
    });
  }
  // Is the chrome still usable without the sky? Try a local search.
  let searchResult = null;
  try {
    await page.fill('#search-input', 'M31', { timeout: 3000 });
    await page.waitForTimeout(600);
    searchResult = await page.evaluate(() => [...document.querySelectorAll('#search-suggestions li')].map((l) => l.innerText.replace(/\s+/g, ' ')).slice(0, 3));
    await page.keyboard.press('Enter');
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${OUT}/${LABEL}-${c.id}-search.jpg`, type: 'jpeg', quality: 62 });
    searchResult = { suggestions: searchResult, panel: await page.evaluate(() => { const p = document.getElementById('detail-panel'); return p && getComputedStyle(p).display !== 'none' && p.getBoundingClientRect().height > 0 ? p.innerText.replace(/\s+/g, ' ').slice(0, 200) : null; }), toasts: await page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.innerText.replace(/\s+/g, ' ').slice(0, 200))) };
  } catch (e) { searchResult = { error: String(e).slice(0, 200) }; }
  results.push({ case: c.id, note: c.note, args: c.args, probe, snaps, searchResult, console: log });
  await browser.close();
  console.log('done', c.id);
}
await writeFile(`${OUT}/${LABEL}-webgl.json`, JSON.stringify(results, null, 1));
srv.close();
