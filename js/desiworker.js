// Project Planetarium — decodes data/desi_web.bin OFF the main thread.
//
// Three million points are about nine million varints. Decoding them on the
// main thread froze the page for roughly 280 + 150 ms on a desktop and an
// estimated half a second to over a second on a phone, right at the moment
// someone flips the 3-D switch. Here the same decoder (js/desidata.js) runs
// in a module worker; the caller TRANSFERS the file's ArrayBuffer in and the
// interleaved GPU array comes back transferred too, so neither direction
// copies the data. One message in, one message out, then the caller
// terminates the worker.
//
// Loaded by js/cosmos3d.js as new Worker(…, { type: 'module' }); allowed by
// the page's CSP (worker-src 'self') and listed in sw.js SHELL so the 3-D
// mode still opens offline.

import { parseDesiWebPacked } from './desidata.js';

self.onmessage = (e) => {
  try {
    const t0 = performance.now();
    const d = parseDesiWebPacked(e.data);
    d.decodeMs = performance.now() - t0;
    self.postMessage(d, [d.v.buffer]);
  } catch (err) {
    self.postMessage({ error: String(err?.message || err) });
  }
};
