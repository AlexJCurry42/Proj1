// Project Planetarium — checks a universe build with the APP'S OWN decoders.
//
//     node tools/universe/check_build.mjs ROOT [--forbid-fixture]
//
// ROOT holds meta.json and the <build>/ folders its paths name (tests/fixtures/
// universe, or the output of `python -m tools.universe.build`). For every
// file in the manifest this verifies the size and SHA-256, decodes UPC1 and
// SBF1 files with js/universe/upc.js and js/universe/sbf.js exactly as the
// browser will, holds each file to its manifest entry (the simulated flag
// above all), and compares a hash of the DECODED points with the one the
// Python writer recorded (meta.files[].decoded_sha256). That last check is
// the cross-language round trip: Python wrote these values, JavaScript read
// the same ones, in the same order.
//
// Dependency-free Node, so the publish job of universe-build.yml can run it
// without installing anything. Exit code 0 only if nothing is wrong; every
// problem found is listed.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { endianness } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseUPC, checkAgainstManifest } from '../../js/universe/upc.js';
import { parseSBF } from '../../js/universe/sbf.js';

const BUILD = /^u-[0-9]{8}-[0-9a-f]{7}$/;
const sha256 = (...parts) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest('hex');
};
const arrayBuffer = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const bytesOf = (typed) => Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);

/** sha256 of parseUPC's output: points as little-endian int16, then each further block in header order. */
export function decodedSha256(upc) {
  if (endianness() !== 'LE') throw new Error('decodedSha256 needs a little-endian machine');
  return sha256(bytesOf(upc.points), ...upc.header.attrs.slice(1).map((a) => bytesOf(upc.attrs[a.name])));
}

/**
 * Check the build under `root`.
 * @returns {{build:string, files:number, bytes:number, problems:string[]}}
 */
export function checkBuild(root, { forbidFixture = false } = {}) {
  const problems = [];
  let meta;
  try {
    meta = JSON.parse(readFileSync(path.join(root, 'meta.json'), 'utf8'));
  } catch (err) {
    return { build: null, files: 0, bytes: 0, problems: [`meta.json: ${err.message}`] };
  }
  if (meta.format !== 1) problems.push(`meta.json: format ${meta.format}, expected 1`);
  // base "": each path is "<stamp>/<name>", the folder of the build that first
  // wrote the file (the legacy form, base "<build>/" with bare names, still reads).
  if (!BUILD.test(meta.build) || (meta.base !== '' && meta.base !== `${meta.build}/`)) {
    problems.push(`meta.json: build "${meta.build}" and base "${meta.base}" are not a build id and "" (or its folder)`);
    return { build: meta.build, files: 0, bytes: 0, problems };
  }
  if (forbidFixture && meta.fixture) problems.push('this is the synthetic test fixture; it must never be published');
  if (!Array.isArray(meta.files) || meta.files.length === 0) {
    problems.push('meta.json: files is empty');
    return { build: meta.build, files: 0, bytes: 0, problems };
  }
  const listed = new Set();
  let total = 0;
  for (const entry of meta.files) {
    const name = typeof entry.path === 'string' ? meta.base + entry.path : null;
    const m = name && /^(u-[0-9]{8}-[0-9a-f]{7})\/[a-z][a-z0-9_]*\.(upc|bin|json|jpg|png)$/.exec(name);
    if (!m || listed.has(name)) {
      problems.push(`meta.json: bad or repeated file path ${JSON.stringify(entry.path)}`);
      continue;
    }
    const stamp = m[1];
    listed.add(name);
    if (!existsSync(path.join(root, name))) { problems.push(`${name}: listed in meta.json but missing`); continue; }
    const data = readFileSync(path.join(root, name));
    total += data.length;
    if (data.length !== entry.bytes) problems.push(`${name}: ${data.length} bytes, meta.json says ${entry.bytes}`);
    if (sha256(data) !== entry.sha256) problems.push(`${name}: SHA-256 differs from meta.json`);
    for (const id of entry.credit_ids || []) {
      if (!meta.credits?.[id]) problems.push(`${name}: credit "${id}" is not in meta.credits`);
    }
    try {
      if (entry.format === 'upc1') {
        const upc = parseUPC(arrayBuffer(data));
        checkAgainstManifest(upc.header, entry);
        if (upc.header.build !== stamp) throw new Error(`written for build ${upc.header.build}`);
        if (decodedSha256(upc) !== entry.decoded_sha256) throw new Error('decoded points differ from what the pipeline wrote (decoded_sha256)');
      } else if (entry.format === 'sbf1') {
        const sbf = parseSBF(arrayBuffer(data));
        if (sbf.count !== entry.count || sbf.header.layer !== entry.layer) throw new Error('count or layer differs from meta.json');
        if (sbf.header.build !== stamp) throw new Error(`written for build ${sbf.header.build}`);
      } else if (entry.format === 'json') {
        const doc = JSON.parse(data.toString('utf8'));
        if (doc.layer !== entry.layer || doc.count !== entry.count || !Array.isArray(doc.items) || doc.items.length !== entry.count) {
          throw new Error('layer or count differs from meta.json');
        }
        if (doc.simulated !== false || entry.simulated !== false) throw new Error('a JSON layer is never simulated');
        if (doc.build !== stamp) throw new Error(`written for build ${doc.build}`);
      } else if (entry.format !== 'image') {
        throw new Error(`unknown format "${entry.format}"`);
      }
    } catch (err) {
      problems.push(`${name}: ${err.message}`);
    }
  }
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory() || !BUILD.test(d.name)) continue;
    for (const f of readdirSync(path.join(root, d.name))) {
      if (!listed.has(`${d.name}/${f}`)) problems.push(`${d.name}/${f}: on disk but not in meta.json`);
    }
  }
  return { build: meta.build, files: meta.files.length, bytes: total, problems };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const root = args.find((a) => !a.startsWith('--'));
  if (!root) {
    console.error('usage: node tools/universe/check_build.mjs ROOT [--forbid-fixture]');
    process.exit(2);
  }
  const result = checkBuild(root, { forbidFixture: args.includes('--forbid-fixture') });
  if (result.problems.length) {
    console.error(`INVALID: ${result.problems.length} problem(s)`);
    for (const p of result.problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`ok: build ${result.build}, ${result.files} files, ${result.bytes} bytes decode in JavaScript to what the pipeline wrote`);
}
