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
// the same ones, in the same order. Body tiles (meta.tiles, FORMATS.md 6):
// each index is read with js/universe/bodytiles.js parseIndex, every tile it
// names must be on disk and nothing else, and the tile digest is recomputed.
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
import { parseIndex, tilePath } from '../../js/universe/bodytiles.js';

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

/** Every file under `dir`, as sorted posix paths relative to it. @param {string} dir @returns {string[]} */
function treeFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile())
    .map((d) => path.relative(dir, path.join(d.parentPath ?? d.path, d.name)).split(path.sep).join('/'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Problems with the body folders meta.json's `tiles` names (and any it does not). */
export function checkTiles(root, meta, { forbidFixture = false } = {}) {
  const problems = [];
  const entries = meta.tiles ?? [];
  if (!Array.isArray(entries)) return ['meta.json: tiles is not a list'];
  const tilesDir = path.join(root, 'tiles');
  const named = new Set();
  for (const e of entries) {
    const where = `tiles/${e?.body}`;
    try {
      if (!/^[a-z][a-z0-9]*$/.test(e?.body ?? '') || e.path !== `tiles/${e.body}/index.json` || e.layer !== `${e.body}_tiles`) {
        throw new Error('bad body, layer or path');
      }
      named.add(e.body);
      const folder = path.join(tilesDir, e.body);
      const data = readFileSync(path.join(folder, 'index.json'));
      if (data.length !== e.bytes || sha256(data) !== e.sha256) throw new Error('index.json differs from meta.json');
      const json = JSON.parse(data.toString('utf8'));
      const index = parseIndex(json);
      if (index.body !== e.body) throw new Error(`index.json is the index of ${index.body}`);
      if (index.simulated !== e.simulated) throw new Error('simulated flag differs from meta.json');
      const want = new Set();
      for (const channel of index.channels) {
        const ext = /** @type {string} */ (index.extension(channel));
        for (let level = 0; level <= index.maxLevel(channel); level++) {
          for (let face = 0; face < 6; face++) {
            for (let y = 0; y < 2 ** level; y++) {
              for (let x = 0; x < 2 ** level; x++) {
                if (index.has(channel, level, face, x, y)) want.add(tilePath(e.body, channel, level, face, x, y, ext).slice(e.body.length + 1));
              }
            }
          }
        }
      }
      const onDisk = treeFiles(folder).filter((f) => f !== 'index.json');
      const missing = [...want].filter((f) => !onDisk.includes(f));
      const extra = onDisk.filter((f) => !want.has(f));
      if (missing.length || extra.length) throw new Error(`${missing.length} tiles missing (${missing.slice(0, 3)}), ${extra.length} not in the index (${extra.slice(0, 3)})`);
      const h = createHash('sha256');
      let total = 0;
      for (const f of onDisk) {
        const tile = readFileSync(path.join(folder, f));
        total += tile.length;
        h.update(`${f}\0${sha256(tile)}\n`);
      }
      if (onDisk.length !== e.count || total !== e.tile_bytes || h.digest('hex') !== e.tiles_sha256) {
        throw new Error('tile count, bytes or tiles_sha256 differ from meta.json');
      }
      if (!e.credit_ids?.length || e.credit_ids.some((id) => !meta.credits?.[id])) throw new Error('a credit is not in meta.credits');
      if (forbidFixture && e.license === 'test picture') throw new Error('cut from a local test picture; never published');
    } catch (err) {
      problems.push(`${where}: ${err.message}`);
    }
  }
  if (existsSync(tilesDir)) {
    for (const d of readdirSync(tilesDir, { withFileTypes: true })) {
      if (!named.has(d.name)) problems.push(`tiles/${d.name}: on disk but not in meta.json`);
    }
  }
  return problems;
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
  problems.push(...checkTiles(root, meta, { forbidFixture }));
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
