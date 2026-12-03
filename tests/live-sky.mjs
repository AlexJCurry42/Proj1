// Project Planetarium — LIVE sky imagery check (manual, network-dependent).
//
// The regression suite is deterministic and never touches survey servers;
// the health check proves each mirror ANSWERS. Neither proves the thing a
// person sees: that a band actually PAINTS in a real browser (right frame,
// decodable tiles, CORS-clean textures). This does. For each survey it boots
// the real app on that band, measures how much of the sky disc is lit, and
// prints a small JPEG of the screen as base64 so the picture can be looked
// at from the job log. Run from Actions (live-sky.yml): dev sandboxes cannot
// reach most survey hosts.
//
//   node tests/live-sky.mjs            # every band
//   SURVEYS_ONLY=Gaia,DSS2 node tests/live-sky.mjs

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SURVEYS } from '../js/surveys.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ONLY = (process.env.SURVEYS_ONLY || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const SHOTS = process.env.LIVE_SKY_SHOTS !== '0';

// Where to look: somewhere each survey has data. SDSS and Pan-STARRS do not
// cover the whole sky; everything else gets the galactic centre, wide.
const CENTRE = { ra: 266.4, dec: -29.0, fov: 70 };
const VIEW = {
  'P/SDSS9/color': { ra: 185.0, dec: 15.0, fov: 4 },
  'P/PanSTARRS/DR1/color-z-zg-g': { ra: 83.8, dec: -5.4, fov: 4 }
};
// Extra close-up views, to see what a band looks like zoomed in.
const EXTRA = {
  'P/Gaia/color': [{ label: 'LMC', ra: 80.9, dec: -69.75, fov: 12 }, { label: 'Orion near the zoom floor', ra: 83.8, dec: -5.4, fov: 0.35 }]
};

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv', '.txt': 'text/plain', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.bin': 'application/octet-stream' };
const srv = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html';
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

// Fraction of the middle of the sky that is lit, and its mean brightness.
// Measured from a real screenshot (a WebGL canvas reads back blank once its
// frame has been presented), decoded on a blank helper page.
const lab = await (await browser.newContext()).newPage();
async function measure(page) {
  const png = await page.screenshot({ type: 'png', clip: { x: 115, y: 280, width: 200, height: 200 } });
  return lab.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d');
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let lit = 0, sum = 0;
    for (let i = 0; i < d.length; i += 4) {
      const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      sum += l; if (l > 12) lit++;
    }
    return { lit: lit / (d.length / 4), mean: sum / (d.length / 4) };
  }, png.toString('base64'));
}

async function view(sv, v, label, how) {
  const ctx = await browser.newContext({ viewport: { width: 430, height: 760 }, deviceScaleFactor: 1 });
  // A fresh profile runs the app's one-time migrations, one of which drops
  // the link hash and boots the default band. Mark them all done: this check
  // is about imagery, and needs the linked band honoured.
  await ctx.addInitScript(() => {
    try { for (const k of ['uiguide', 'unstick104', 'default2mass', 'rail7', 'rail8']) localStorage.setItem('dsa-' + k, 'true'); } catch (e) { /* private mode */ }
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).split('\n')[0].slice(0, 140)));
  const tiles = { ok: 0, bad: 0, bytes: 0 };
  page.on('response', async (r) => {
    if (!sv.urls.some((u) => r.url().startsWith(u + '/Norder'))) return;
    if (r.ok()) { tiles.ok++; tiles.bytes += Number(r.headers()['content-length'] || 0); } else tiles.bad++;
  });
  const hash = (id) => `#ra=${v.ra}&dec=${v.dec}&fov=${v.fov}&survey=${encodeURIComponent(id)}`;
  if (how === 'rail') {
    // The way a person gets there: boot on the neighbouring band, then step
    // the rail once. This exercises the overlay cross-fade, not the base.
    const i = SURVEYS.indexOf(sv), from = SURVEYS[i + 1] || SURVEYS[i - 1];
    await page.goto(`${base}/${hash(from.id)}`, { waitUntil: 'load' });
    await page.waitForTimeout(9000);
    await page.click('#spectrum-collapse');
    await page.waitForTimeout(500);
    await page.focus('#spectrum-track');
    await page.keyboard.press(SURVEYS[i + 1] ? 'ArrowUp' : 'ArrowDown');
  } else {
    await page.goto(`${base}/${hash(sv.id)}`, { waitUntil: 'load' });
  }
  // Poll until the disc is lit and stable, up to 40 s.
  let m = null, last = -1, stable = 0;
  for (let t = 0; t < 40 && stable < 3; t++) {
    await page.waitForTimeout(1000);
    m = await measure(page);
    if (m && m.lit > 0.2 && Math.abs(m.lit - last) < 0.01) stable++; else stable = 0;
    last = m ? m.lit : -1;
  }
  const name = await page.evaluate(() => document.getElementById('spectrum-name')?.textContent || '');
  // Radio and gamma are legitimately near-empty: tiles arriving is the bar
  // there. Everywhere else the middle of the view must actually be lit.
  const sparse = sv.id === 'P/NVSS' || sv.id === 'P/Fermi/color';
  const ok = !!m && tiles.ok > 0 && (sparse || m.lit > 0.2) && name === sv.name;
  console.log(`${ok ? '  ok ' : 'FAIL '} ${sv.name.padEnd(11)} ${label.padEnd(26)} via ${how.padEnd(5)} lit=${m ? (m.lit * 100).toFixed(0) : '?'}% mean=${m ? m.mean.toFixed(0) : '?'} tiles=${tiles.ok} ok/${tiles.bad} bad ${(tiles.bytes / 1e6).toFixed(1)}MB rail="${name}"${errors.length ? ' errors=' + JSON.stringify(errors.slice(0, 2)) : ''}`);
  if (SHOTS) {
    const jpg = await page.screenshot({ type: 'jpeg', quality: 55 });
    console.log(`SHOT ${sv.name}|${label}|${how} ${jpg.toString('base64')}`);
  }
  await ctx.close();
  return ok;
}

let failed = 0;
for (const sv of SURVEYS) {
  if (ONLY.length && !ONLY.includes(sv.name.toLowerCase())) continue;
  const v = VIEW[sv.id] || CENTRE;
  // The app refuses to OPEN on the two near-empty bands (app.js), so those
  // can only be reached the way a person reaches them: from the rail.
  const bootable = sv.id !== 'P/NVSS' && sv.id !== 'P/Fermi/color';
  if (bootable && !await view(sv, v, 'wide', 'boot')) failed++;
  if (!await view(sv, v, 'wide', 'rail')) failed++;
  for (const x of EXTRA[sv.id] || []) if (!await view(sv, x, x.label, 'boot')) failed++;
}
await browser.close();
srv.close();
console.log(failed ? `\n${failed} view(s) did not paint` : '\nevery view painted');
process.exit(failed ? 1 : 0);
