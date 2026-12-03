// Project Planetarium — the service-worker version guard's lock file.
//
// sw.js serves the app shell CACHE-FIRST: a returning visitor only ever gets
// changed code when VERSION changes. Code edited under an unchanged VERSION
// silently never reaches them (this has happened three times). The unit
// suite therefore compares a hash of every cache-first SHELL file with the
// hash recorded in tests/shell.lock.json for the current VERSION.
//
// After bumping VERSION in sw.js AND SHELL_VERSION in js/version.js, run
//
//     node tools/shell-lock.mjs
//
// to record the new version and hash. It refuses to record a changed hash
// under the same version, which is the mistake the guard exists to catch;
// `--force` overrides that for a change that genuinely must not reach users
// (for example a comment-only edit).
//
// data/ files are excluded: the refresh workflow changes them without a
// version bump, and sw.js serves them stale-while-revalidate anyway.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const LOCK_PATH = path.join(ROOT, 'tests', 'shell.lock.json');
export const LOCK_COMMAND = 'node tools/shell-lock.mjs';

/** The SHELL list from sw.js, exactly as written. */
export function readShell(root = ROOT) {
  const sw = readFileSync(path.join(root, 'sw.js'), 'utf8');
  const block = sw.match(/const SHELL = \[([\s\S]*?)\];/);
  if (!block) throw new Error('sw.js: SHELL list not found');
  return [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

/** sw.js VERSION, e.g. 'v117'. */
export function readVersion(root = ROOT) {
  const sw = readFileSync(path.join(root, 'sw.js'), 'utf8');
  const v = sw.match(/const VERSION = 'dsa-shell-(v\d+)'/)?.[1];
  if (!v) throw new Error('sw.js: VERSION not found');
  return v;
}

/** SHELL entry → file on disk ('./' is index.html). */
export const shellFile = (entry) => (entry === './' ? 'index.html' : entry);

/** Hash of every cache-first SHELL file (data/ excluded), order-independent. */
export function shellHash(root = ROOT) {
  const files = readShell(root).map(shellFile).filter((f) => !f.startsWith('data/')).sort();
  const h = createHash('sha256');
  for (const f of files) {
    const digest = createHash('sha256').update(readFileSync(path.join(root, f))).digest('hex');
    h.update(`${f}\0${digest}\n`);
  }
  return { hash: h.digest('hex'), files: files.length };
}

export function readLock() {
  return existsSync(LOCK_PATH) ? JSON.parse(readFileSync(LOCK_PATH, 'utf8')) : null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const version = readVersion();
  const { hash, files } = shellHash();
  const lock = readLock();
  if (lock && lock.hash === hash && lock.version === version) {
    console.log(`tests/shell.lock.json already matches ${version}; nothing to do.`);
  } else if (lock && lock.hash !== hash && lock.version === version && !process.argv.includes('--force')) {
    console.error(`Shell files changed but VERSION is still ${version}.\n` +
      'Bump VERSION in sw.js and SHELL_VERSION in js/version.js to the same new value, then run this again.\n' +
      '(Use --force only for a change that must NOT reach returning users, e.g. comments.)');
    process.exitCode = 1;
  } else {
    writeFileSync(LOCK_PATH, JSON.stringify({
      _comment: `Written by ${LOCK_COMMAND}. Hash of the cache-first service-worker shell (sw.js SHELL minus data/) at this VERSION; tests/unit.mjs fails when the shell changes and VERSION does not.`,
      version, files, hash
    }, null, 1) + '\n');
    console.log(`tests/shell.lock.json: ${version}, ${files} files, ${hash.slice(0, 12)}…`);
  }
}
