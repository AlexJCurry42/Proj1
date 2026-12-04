// Defect D1: with no WebGL2, does Enter in the search box reload the page (a
// native form submit)? Before the fix `navs` listed two URLs (/ then /?);
// fixed, it lists one. node formreload.mjs <root>
import { pw, serve, GL_ARGS } from './common.mjs';
const srv = await serve(process.argv[2]);
const browser = await pw.chromium.launch({ args: GL_ARGS });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
await ctx.route((u) => !u.href.startsWith('http://127.0.0.1'), (r) => r.abort().catch(() => {}));
await ctx.addInitScript(() => { try { localStorage.setItem('dsa-uiguide', 'true'); } catch (e) {} const o = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, ...r) { return /webgl2/i.test(String(t)) ? null : o.call(this, t, ...r); }; });
const page = await ctx.newPage();
const navs = [];
page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs.push(f.url()); });
await page.goto(srv.base + '/');
await page.waitForTimeout(3000);
const form = await page.evaluate(() => { const f = document.getElementById('search-form'); return { action: f.getAttribute('action'), method: f.getAttribute('method'), html: f.outerHTML.slice(0, 300) }; });
await page.fill('#search-input', 'M31');
await page.keyboard.press('Enter');
await page.waitForTimeout(3000);
console.log(JSON.stringify({ form, navs, url: page.url(), banner: await page.evaluate(() => !!document.getElementById('fatal-banner')), startupCard: await page.evaluate(() => document.getElementById('startup-failure')?.dataset.kind || null) }, null, 1));
await browser.close(); srv.close();
