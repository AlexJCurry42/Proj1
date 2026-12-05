import { createRequire } from 'node:module'; const { chromium } = createRequire('/opt/node22/lib/node_modules/')('playwright');
import zlib from 'node:zlib';
import { writeFileSync } from 'node:fs';
const base = process.argv[2], out = process.argv[3];
const png = (img) => { const rgba = Buffer.from(img.data, 'base64'), raw = Buffer.alloc((img.w * 3 + 1) * img.h);
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) for (let k = 0; k < 3; k++) raw[y * (img.w * 3 + 1) + 1 + 3 * x + k] = rgba[4 * (y * img.w + x) + k];
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4, 'latin1'); d.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(img.w, 0); ih.writeUInt32BE(img.h, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]); };
const browser = await chromium.launch();
const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
await ctx.route('**/map-lab.html', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="css/style.css"><body style="margin:0;background:#000"><div id="toast-container"></div>' }));
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('pageerror', e.message));
const tiles = []; page.on('response', (r) => { const u = new URL(r.url()).pathname; if (u.includes('/universe/tiles/')) tiles.push(`${r.status()} ${u}`); });
await page.goto(`${base}/map-lab.html`);

const R = 6378137, RM = 1737400;
await page.evaluate(async () => { window.__map = await import('./js/universe/mode.js'); window.__clock = await import('./js/clock.js'); await window.__map.setUniverseMap(true); });
await page.waitForTimeout(3000);
const shot = async (name, DATE, body, radius, dist, wait, tiltDeg = 10, pre = null) => {
  await page.evaluate((t) => window.__clock.setAppTime(new Date(t)), DATE);
  const g = await page.evaluate(async ([t, b]) => { const ss = (await import('./js/universe/solarsystem.js')).solarSystemAt(new Date(t)); return { pos: ss.positionsM[b], sun: ss.positionsM.sun || [0, 0, 0] }; }, [DATE, body]);
  let e = g.pos.map((x, i) => g.sun[i] - x); const n = Math.hypot(...e); e = e.map((x) => x / n);   // from the Sun's side
  const yaw = Math.atan2(e[1], e[0]) + 0.35, pitch = Math.asin(e[2]) + tiltDeg * Math.PI / 180;
  if (pre) await page.evaluate(pre);
  await page.evaluate((v) => window.__map.universeSetView(v), { focus: g.pos, logD: Math.log10(dist * radius), yaw, pitch });
  for (let i = 0; i < wait * 2; i++) { await page.waitForTimeout(500); await page.evaluate((tt) => window.__clock.setAppTime(new Date(tt)), DATE); }
  const d = await page.evaluate(() => window.__map.universeDebug());
  console.log(name, String(JSON.stringify(d.layers?.bodies?.tiles)).slice(0, 200), '');
  writeFileSync(`${out}/${name}.png`, png(await page.evaluate(() => window.__map.universeReadPixels(null))));
};
const D = '2026-12-05T12:00:00Z';
await shot('venus-surface', D, 'venus', 6051800, 2.1, 110, 5, () => window.__map.universeSetSurfaceView('venus', 'surface'));
await shot('earth-clouds-whole', D, 'earth', 6378137, 2.1, 200, 5);
console.log('tile responses', tiles.length, tiles.filter((x) => !x.startsWith('200')).slice(0, 5));
await browser.close();
