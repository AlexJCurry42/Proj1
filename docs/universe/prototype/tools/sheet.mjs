// Contact sheet via the browser: node sheet.mjs out.png "title" img1 img2 ...
// env COLS (default all in one row), W (tile width, default 260)
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const [out, title, ...files] = process.argv.slice(2);
const cols = +(process.env.COLS || files.length), w = +(process.env.W || 260);
const tiles = await Promise.all(files.map(async (f) => `<figure><figcaption>${path.basename(f, '.png')}</figcaption><img src="data:image/png;base64,${(await readFile(f)).toString('base64')}"></figure>`));
const html = `<!doctype html><style>body{margin:0;background:#15151c;color:#ddd;font:13px sans-serif;padding:8px;display:inline-block}
h1{font-size:14px;margin:2px 0 8px}main{display:grid;grid-template-columns:repeat(${cols},${w}px);gap:6px}
figure{margin:0}figcaption{margin-bottom:3px;white-space:nowrap;overflow:hidden}img{width:${w}px;display:block}</style>
<h1>${title}</h1><main>${tiles.join('')}</main>`;
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: cols * (w + 6) + 20, height: 400 } });
await p.setContent(html);
await p.waitForTimeout(200);
await p.locator('body').screenshot({ path: out });
await b.close();
