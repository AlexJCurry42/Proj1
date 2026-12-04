// Map of the universe: the Loader (data.js) for the browser. Fetches one
// planned file with progress, checks its sha256 against meta.json, and
// decodes it: UPC1 point files with the data foundation's parseUPC (loaded
// with the first point file, so the map opens without it), JSON
// layers as their shared envelope. The decode runs on the main thread; the
// worker pool and the service worker's build-keyed cache are the data
// stream's (ENGINE-DESIGN.md 8.1, 8.4) and slot in behind this interface.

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

/** @returns {import('./data.js').Loader} */
export function createFetchLoader() {
  return {
    async load(job, { signal, onProgress }) {
      const response = await fetch(job.url, { signal });
      if (!response.ok) throw new Error(`${job.id}: HTTP ${response.status}`);
      const buffer = await readAll(response, onProgress);
      // crypto.subtle exists in every secure context the app is served from.
      if (globalThis.crypto?.subtle) {
        const sha = hex(await crypto.subtle.digest('SHA-256', buffer));
        if (sha !== job.sha256) throw new Error(`${job.id}: sha256 ${sha} is not the one meta.json lists`);
      }
      if (job.format === 'upc1') return (await import('./upc.js')).parseUPC(buffer);
      if (job.format === 'json') return JSON.parse(new TextDecoder().decode(buffer));
      if (job.format === 'sbf1') return (await import('./sbf.js')).parseSBF(buffer);
      // A picture (earth_color, moon_color): decoded off the main thread by the browser, rows top first.
      if (job.format === 'image') return createImageBitmap(new Blob([buffer]), { imageOrientation: 'none' });
      throw new Error(`${job.id}: format ${job.format} is not drawn yet`);
    }
  };
}
