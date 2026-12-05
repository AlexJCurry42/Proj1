// Map of the universe: the Loader (data.js) for the browser. Fetches one
// planned file with progress and decodes it. A UPC1 point file goes to the
// decode pool (decodepool.js), whose workers check its sha256, decode it,
// cut it into shuffled chunks and measure them, off the main thread; with
// no pool (no module workers) the same is done here. JSON layers and SBF1
// are checked and parsed here (they are small).

import { cutChunks } from './chunks.js';

/** @param {ArrayBuffer} buffer */
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** @param {Response} response @param {(bytes: number) => void} onProgress @returns {Promise<ArrayBuffer>} */
async function readAll(response, onProgress) {
  if (!response.body) return response.arrayBuffer();
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.byteLength;
    onProgress(size);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return all.buffer;
}

/**
 * @param {{pool?: () => (ReturnType<typeof import('./decodepool.js').createDecodePool> | null)}} [options]
 *        `pool` gives the decode pool to use (made on demand by the caller), or null to decode here
 * @returns {import('./data.js').Loader}
 */
export function createFetchLoader({ pool = () => null } = {}) {
  return {
    async load(job, { signal, onProgress }) {
      const response = await fetch(job.url, { signal });
      if (!response.ok) throw new Error(`${job.id}: HTTP ${response.status}`);
      const buffer = await readAll(response, onProgress);
      const workers = job.format === 'upc1' ? pool() : null;
      if (workers) return workers.decode(buffer, { sha256: job.sha256, id: job.id });
      // crypto.subtle exists in every secure context the app is served from.
      if (globalThis.crypto?.subtle) {
        const sha = hex(await crypto.subtle.digest('SHA-256', buffer));
        if (sha !== job.sha256) throw new Error(`${job.id}: sha256 ${sha} is not the one meta.json lists`);
      }
      if (job.format === 'upc1') {
        const data = (await import('./upc.js')).parseUPC(buffer);
        return { ...data, chunks: cutChunks(data.points, data.attrs) };
      }
      if (job.format === 'json') return JSON.parse(new TextDecoder().decode(buffer));
      if (job.format === 'sbf1') return (await import('./sbf.js')).parseSBF(buffer);
      // A picture (earth_color, moon_color): decoded off the main thread by the browser, rows top first. Not
      // premultiplied: a PNG's alpha may be data (Saturn's rings' profile: rgb a colour, a the opacity).
      if (job.format === 'image') return createImageBitmap(new Blob([buffer]), { imageOrientation: 'none', premultiplyAlpha: 'none' });
      throw new Error(`${job.id}: format ${job.format} is not drawn yet`);
    }
  };
}
