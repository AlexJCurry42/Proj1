// Renders out/sweep.json as a PNG chart (frame-to-frame change and mean
// brightness against camera distance) via the browser.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'out');
const rows = JSON.parse(await readFile(path.join(OUT, 'sweep.json'), 'utf8'));
const W = 900, H = 340, L = 56, R = 20, T = 34, B = 44;
const x = (v) => L + (v - 7) / 20.5 * (W - L - R);
const yd = (v) => T + (1 - v / 40) * (H - T - B);
const ym = (v) => T + (1 - v / 200) * (H - T - B);
const line = (f, key) => rows.map((r, i) => `${i ? 'L' : 'M'}${x(r.logD).toFixed(1)},${f(r[key]).toFixed(1)}`).join('');
const grid = [];
for (let e = 7; e <= 27; e += 2) grid.push(`<line x1="${x(e)}" x2="${x(e)}" y1="${T}" y2="${H - B}" stroke="#2a2f3d"/><text x="${x(e)}" y="${H - B + 16}" fill="#9aa3b5" font-size="11" text-anchor="middle">1e${e}</text>`);
for (const v of [0, 10, 20, 30, 40]) grid.push(`<line x1="${L}" x2="${W - R}" y1="${yd(v)}" y2="${yd(v)}" stroke="#20242f"/><text x="${L - 6}" y="${yd(v) + 4}" fill="#9aa3b5" font-size="11" text-anchor="end">${v}</text>`);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" style="background:#12141b;font-family:sans-serif">
${grid.join('')}
<path d="${line(ym, 'mean')}" fill="none" stroke="#8a93a8" stroke-width="1.5" stroke-dasharray="4 3"/>
<path d="${line(yd, 'diff')}" fill="none" stroke="#f0b35a" stroke-width="1.8"/>
<text x="${L}" y="20" fill="#e6e9f0" font-size="13">Continuous zoom, Earth to beyond the edge (400 frames): mean |change| per pixel between consecutive frames</text>
<text x="${W - R}" y="${T + 14}" fill="#f0b35a" font-size="11" text-anchor="end">frame-to-frame change (0-255, left axis)</text>
<text x="${W - R}" y="${T + 28}" fill="#8a93a8" font-size="11" text-anchor="end">mean screen brightness (0-200 scale)</text>
<text x="${(L + W - R) / 2}" y="${H - 8}" fill="#9aa3b5" font-size="11" text-anchor="middle">camera distance from focus (metres)</text>
</svg>`;
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: W, height: H } });
await p.setContent(svg);
await p.screenshot({ path: path.join(OUT, 'chart-sweep.png') });
await b.close();
