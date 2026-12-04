// Project Planetarium — the bytes a device downloads to first open the map.
//
//     node tools/universe/first_open.mjs ROOT [TIER]
//
// ROOT holds meta.json (and the build folders its paths name). TIER is phone
// (default), tablet or desktop. The files are chosen by the app's own planner
// (planFiles in js/universe/data.js) exactly as js/universe/mode.js does when
// the map opens: the layers the mode draws, and of the web only step 0 (the
// further web tiers wait until the view needs them, decision 36). The sum is
// meta.json plus those files, as stored (before any HTTP compression).
//
// Dependency-free Node; prints one line. Exit code 0 unless meta.json cannot
// be read.

import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { planFiles, readMeta } from '../../js/universe/data.js';
import { POINT_LAYERS, SCENE_JSON_LAYERS, SCENE_OTHER_LAYERS } from '../../js/universe/scene.js';

// js/universe/mode.js MARKER_LAYERS (not exported there).
const MARKER_LAYERS = ['landmarks', 'structures', 'clusters'];

/**
 * @param {string} root
 * @param {'phone'|'tablet'|'desktop'} tier
 * @returns {{tier:string, bytes:number, metaBytes:number, files:number, fraction:number, byLayer:Record<string, number>}}
 */
export function firstOpen(root, tier = 'phone') {
  const metaPath = path.join(root, 'meta.json');
  const meta = readMeta(JSON.parse(readFileSync(metaPath, 'utf8')));
  const order = [...POINT_LAYERS, ...SCENE_JSON_LAYERS, ...SCENE_OTHER_LAYERS, ...MARKER_LAYERS];
  const wanted = new Set(order);
  const { jobs, fraction } = planFiles(meta, { metaUrl: 'https://example.invalid/universe/meta.json', tier, layerOrder: order });
  // mode.js: wanted layers; the web only at step 0 until the view asks for more.
  const first = jobs.filter((j) => wanted.has(j.layer) && (j.chain !== 'web' || j.step === 0));
  /** @type {Record<string, number>} */
  const byLayer = {};
  for (const j of first) byLayer[j.layer] = (byLayer[j.layer] || 0) + j.bytes;
  const metaBytes = statSync(metaPath).size;
  return { tier, bytes: metaBytes + first.reduce((n, j) => n + j.bytes, 0), metaBytes, files: first.length, fraction, byLayer };
}

/** @param {{tier:string, bytes:number, metaBytes:number, files:number, byLayer:Record<string, number>}} r */
export function firstOpenLine(r) {
  const web = (r.byLayer.web_real || 0) + (r.byLayer.web_fill || 0);
  return `first open (${r.tier}): ${r.bytes} bytes (${(r.bytes / 1e6).toFixed(2)} MB) in meta.json and ${r.files} files; `
    + `web tier 0 ${web} bytes (real ${r.byLayer.web_real || 0}, fill ${r.byLayer.web_fill || 0})`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [root, tier = 'phone'] = process.argv.slice(2);
  if (!root) {
    console.error('usage: node tools/universe/first_open.mjs ROOT [phone|tablet|desktop]');
    process.exit(2);
  }
  try {
    console.log(firstOpenLine(firstOpen(root, /** @type {any} */ (tier))));
  } catch (err) {
    console.error(`first open: ${err.message}`);
    process.exit(1);
  }
}
