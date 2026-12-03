// Decode UPC1 files with the app's own decoder and print one JSON line per
// file: { path, ok, error, count, decoded_sha256 }. Used by the Python
// round-trip tests: Python writes, JavaScript reads, the digests must agree.
//
//     node tools/universe/tests/js_decode.mjs FILE...

import { readFileSync } from 'node:fs';

import { parseUPC } from '../../../js/universe/upc.js';
import { decodedSha256 } from '../check_build.mjs';

for (const path of process.argv.slice(2)) {
  const b = readFileSync(path);
  try {
    const upc = parseUPC(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    console.log(JSON.stringify({ path, ok: true, count: upc.count, decoded_sha256: decodedSha256(upc) }));
  } catch (err) {
    console.log(JSON.stringify({ path, ok: false, error: err.message }));
  }
}
