// Preview: what would a candidate survey LOOK like in this app's engine?
// Loads each HiPS URL into the bundled Aladin Lite build on a bare page (no
// app chrome), at a few well-known fields, and prints each frame as a small
// base64 JPEG in the log. Used when choosing which surveys belong on the
// spectrum rail: "serves tiles with CORS" (tools/probe-hips.mjs) says a
// survey CAN load, this shows whether it is worth loading. Runs in Actions
// (hips-preview.yml); dev sandboxes cannot reach most survey hosts.
//
//   PREVIEW_URLS="https://host/a https://host/b" node tools/preview-hips.mjs

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const URLS = (process.env.PREVIEW_URLS || '').split(/[\s,]+/).filter((u) => /^https:\/\/[\w.-]+\/[\w./~%-]*$/.test(u)).map((u) => u.replace(/\/+$/, ''));
if (!URLS.length) { console.error('PREVIEW_URLS is empty'); process.exit(2); }

const VIEWS = [
  { label: 'whole sky', ra: 266.4, dec: -29.0, fov: 180 },
  { label: 'Milky Way centre', ra: 266.4, dec: -29.0, fov: 40 },
  { label: 'Orion', ra: 83.8, dec: -5.4, fov: 8 },
  { label: 'LMC', ra: 80.9, dec: -69.75, fov: 10 },
  { label: 'Virgo M87', ra: 187.7, dec: 12.39, fov: 2 },
  { label: 'M31', ra: 10.68, dec: 41.27, fov: 3 }
];

const PAGE = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#000}#sky{width:360px;height:360px}</style>
<div id="sky"></div><script type="module">
import A from '/js/vendor/aladin/aladin.js';
await A.init;
const p = new URLSearchParams(location.search);
window.__al = A.aladin('#sky', { log: false, survey: p.get('url'), fov: 180, projection: 'SIN', cooFrame: 'ICRS', backgroundColor: '#000000',
  showFullscreenControl: false, showCooGridControl: false, showLayersControl: false, showGotoControl: false, showZoomControl: false,
  showFrame: false, showCooLocation: false, showFov: false, showStatusBar: false, showProjectionControl: false });
window.__ready = true;
</script>`;

const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const srv = createServer(async (req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/preview.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE); return; }
    const file = path.join(ROOT, p);
    const rel = path.relative(ROOT, file);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('outside root');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch (err) { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

async function loadPlaywright() {
  for (const c of [process.env.PLAYWRIGHT_MODULE, 'playwright', '/opt/node22/lib/node_modules/playwright/index.mjs'].filter(Boolean)) {
    try { return await import(c); } catch (err) { /* next */ }
  }
  throw new Error('playwright not found — npm i --no-save playwright');
}
const pw = await loadPlaywright();
const browser = await (pw.chromium || pw.default.chromium).launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

for (const url of URLS) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 360 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).split('\n')[0].slice(0, 120)));
  let tiles = 0, bytes = 0;
  page.on('response', (r) => { if (r.url().startsWith(url + '/Norder') && r.ok()) { tiles++; bytes += Number(r.headers()['content-length'] || 0); } });
  await page.goto(`${base}/preview.html?url=${encodeURIComponent(url)}`, { waitUntil: 'load' });
  try { await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 }); } catch (e) { console.log(`FAIL ${url}: engine did not start ${JSON.stringify(errors.slice(0, 2))}`); await ctx.close(); continue; }
  for (const v of VIEWS) {
    const before = { tiles, bytes };
    await page.evaluate((w) => { window.__al.setFoV(w.fov); window.__al.gotoRaDec(w.ra, w.dec); }, v);
    // Let tiles settle: wait until no new tile has arrived for 2.5 s (max 25 s).
    let last = -1, quiet = 0;
    for (let t = 0; t < 50 && quiet < 5; t++) { await page.waitForTimeout(500); if (tiles === last) quiet++; else quiet = 0; last = tiles; }
    const jpg = await page.screenshot({ type: 'jpeg', quality: 60 });
    console.log(`VIEW ${url} | ${v.label} | tiles=${tiles - before.tiles} ${(((bytes - before.bytes) / 1e6)).toFixed(2)}MB`);
    console.log(`SHOT ${url}|${v.label} ${jpg.toString('base64')}`);
  }
  if (errors.length) console.log(`  errors: ${JSON.stringify(errors.slice(0, 3))}`);
  await ctx.close();
}
await browser.close();
srv.close();
