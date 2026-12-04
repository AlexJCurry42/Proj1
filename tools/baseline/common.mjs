// Shared helpers for the baseline harness (tools/baseline/README.md): a
// static server over a tree, a synthetic starfield for every survey host, and
// Playwright. Measurement tools, not tests: nothing here is a merge gate.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

// Playwright as the browser suite finds it: PLAYWRIGHT_MODULE, the package, or the sandbox's install.
async function loadPlaywright() {
  for (const c of [process.env.PLAYWRIGHT_MODULE, 'playwright', '/opt/node22/lib/node_modules/playwright/index.mjs'].filter(Boolean)) {
    try { return await import(c); } catch { /* next */ }
  }
  throw new Error('playwright not found: npm i --no-save playwright, then npx playwright install chromium');
}
export const pw = await loadPlaywright();
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.csv': 'text/csv', '.txt': 'text/plain', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.bin': 'application/octet-stream', '.upc': 'application/octet-stream', '.mp3': 'audio/mpeg', '.svg': 'image/svg+xml' };

/** Static server over ROOT; records every path served with raw and gzip sizes. */
export async function serve(root) {
  const served = [];
  const srv = createServer(async (req, res) => {
    try {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p === '/') p = '/index.html';
      const file = path.join(root, p);
      const rel = path.relative(root, file);
      if (rel.startsWith('..')) throw new Error('traversal');
      const body = await readFile(file);
      served.push({ path: p, raw: body.length, gz: zlib.gzipSync(body, { level: 9 }).length, t: Date.now() });
      res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body);
    } catch { res.writeHead(404); res.end('not found'); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${srv.address().port}`, served, close: () => srv.close() };
}

export const SKY_HOST_RE = /^https:\/\/(irsa\.ipac\.caltech\.edu|casda\.csiro\.au|skies\.esac\.esa\.int|stpubdata\.s3\.us-east-1\.amazonaws\.com|hips\.china-vo\.org|alasky(bis)?\.(cds\.)?(unistra|u-strasbg)\.fr)\//;

/** Synthetic starfield JPEGs (deterministic), made once by the browser. */
export async function makeStarfield(browser) {
  const ctx = await browser.newContext();
  const lab = await ctx.newPage();
  const out = await lab.evaluate(() => [[512, 512], [1728, 1856]].map(([w, h]) => {
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const g = cv.getContext('2d');
    g.fillStyle = 'rgb(8,10,18)'; g.fillRect(0, 0, w, h);
    let s = 12345; const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
    const n = Math.round(w * h / 900);
    for (let i = 0; i < n; i++) {
      const x = rnd() * w, y = rnd() * h, b = rnd();
      const r = b > 0.97 ? 1.8 : b > 0.85 ? 1.1 : 0.6;
      const c = Math.round(120 + 135 * b);
      g.fillStyle = `rgb(${c},${c},${Math.min(255, c + 20)})`;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
    }
    return cv.toDataURL('image/jpeg', 0.9).split(',')[1];
  }));
  await ctx.close();
  return { tile: Buffer.from(out[0], 'base64'), allsky: Buffer.from(out[1], 'base64') };
}

/** Route every survey host to the synthetic starfield (properties + tiles). */
export async function routeSky(ctx, img, counter = { n: 0 }) {
  const CORS = { 'access-control-allow-origin': '*' };
  await ctx.route(SKY_HOST_RE, async (route) => {
    counter.n++;
    const url = route.request().url().split('?')[0];
    try {
      if (url.endsWith('/properties')) {
        return await route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/plain' }, body: ['creator_did = ivo://test/starfield', 'obs_title = synthetic starfield (baseline fixture)', 'hips_frame = equatorial', 'hips_order = 3', 'hips_order_min = 0', 'hips_tile_width = 512', 'hips_tile_format = jpeg', 'dataproduct_type = image', 'moc_sky_fraction = 1', ''].join('\n') });
      }
      if (/\/Norder3\/Allsky\.(jpg|png)$/.test(url)) return await route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'image/jpeg' }, body: img.allsky });
      if (/\/Norder\d+\/Dir\d+\/Npix\d+\.(jpg|png)$/.test(url)) return await route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'image/jpeg' }, body: img.tile });
      return await route.fulfill({ status: 404, headers: CORS, body: '' });
    } catch { /* closed */ }
  });
  // Every other cross-origin request (SIMBAD, Sesame, Wikimedia...) is refused, as offline.
  await ctx.route((u) => !u.href.startsWith('http://127.0.0.1') && !SKY_HOST_RE.test(u.href), (r) => r.abort('internetdisconnected').catch(() => {}));
}

export const GL_ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
