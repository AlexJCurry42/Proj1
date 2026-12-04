// Map of the universe: the decode worker (ENGINE-DESIGN.md 8.1). A module
// Worker that takes one fetched point file at a time, transferred in, and
// does everything that costs time off the main thread: checks its sha256
// against meta.json, decodes UPC1 (upc.js), cuts it into chunks, shuffles
// each chunk and measures its bounds and spacing (chunks.js). The decoded
// points, their attributes and the chunk table are transferred back.
//
// In:  { id, buffer: ArrayBuffer, sha256: string | null, name: string }
// Out: { id, ok: true, header, count, points, attrs, chunks } or { id, ok: false, error }

import { parseUPC } from './upc.js';
import { cutChunks } from './chunks.js';

/** @param {ArrayBuffer} buffer */
async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

self.addEventListener('message', async (e) => {
  const { id, buffer, sha256, name } = e.data;
  try {
    if (sha256 && globalThis.crypto?.subtle) {
      const sha = await sha256Hex(buffer);
      if (sha !== sha256) throw new Error(`${name}: sha256 ${sha} is not the one meta.json lists`);
    }
    const { header, count, points, attrs } = parseUPC(buffer);
    const chunks = cutChunks(points, attrs);
    const transfer = [...new Set([points.buffer, ...Object.values(attrs).map((a) => a.buffer)])];
    self.postMessage({ id, ok: true, header, count, points, attrs, chunks }, { transfer });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(/** @type {Error} */ (err)?.message || err) });
  }
});
