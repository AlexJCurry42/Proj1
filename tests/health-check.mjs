// Project Planetarium — live-endpoint health check. Dependency-free Node
// (≥18, for global fetch). Run with `node tests/health-check.mjs`; it runs
// daily in .github/workflows/health-check.yml.
//
// The app has no backend: it talks straight to SIMBAD, VizieR, Sesame, the
// survey mirrors, NASA, CelesTrak and Wikimedia Commons from the browser (or
// from the data-refresh Action). This script replays the calls the app
// actually makes, against the hosts the app actually uses — the mirror
// tables are IMPORTED from js/services.js and js/surveys.js, not copied.
//
// A health check that is red every day trains everyone to ignore it, so
// every check ends in one of these verdicts:
//
//   OK        the app's real query works on at least one mirror.
//   DEGRADED  works, but a rail band is down to its last live mirror
//             (GitHub ::warning::, job stays green).
//   OUTAGE    the service itself is down everywhere we know — upstream's
//             problem, nothing to fix here (GitHub ::warning::, green).
//   DRIFT     the service is UP (a trivial canary query answers) but our
//             query or the data no longer fits — a column renamed, CORS
//             dropped, a descriptor changed. Red: the job fails.
//   FAIL      a hard gate on something this repo controls failed: a rail
//             band with no live CORS mirror, a bundled photo file that no
//             longer resolves. Red: the job fails.
//
// One exception to the band gate: a band js/surveys.js marks `cdsOnly` has
// no host but CDS anywhere, so when CDS is not serving it nothing in this
// repository can fix that — an OUTAGE warning. A band with mirrors at
// several hosts and none live is still a hard failure (that one we can fix,
// by finding or listing another mirror), and so is a CDS-only band whose
// descriptor CDS still serves while its tiles fail (our path or format no
// longer fits).
//
// The canary is what tells OUTAGE from DRIFT: a mirror whose canary works is
// a live service, so our query failing there is our problem; a canary that
// fails (including an upstream 404) is an outage.
//
// The verdict logic is pure (serviceVerdict, bandVerdict, photoVerdict,
// finalExitCode, summaryTable) and unit-tested with canned responses in
// tests/unit.mjs; importing this file runs nothing.

import { pathToFileURL } from 'node:url';
import { SERVICES, tapQueryUrl } from '../js/services.js';
import { SURVEYS } from '../js/surveys.js';

const UA = 'ProjectPlanetarium-healthcheck/2 (+https://github.com/AlexJCurry42/Proj1)';
export const ORIGIN = 'https://alexjcurry42.github.io';
const PROBE_TIMEOUT_MS = 15000;

const EXO_TAP = 'https://exoplanetarchive.ipac.caltech.edu/TAP/sync';
const CELESTRAK = 'https://celestrak.org/NORAD/elements/gp.php';
const MOCSERVER = 'https://alasky.cds.unistra.fr/MocServer/query';
const COMMONS_FILEPATH = 'https://commons.wikimedia.org/wiki/Special:FilePath/';

// ---------------------------------------------------------------- shapes --
// A shape function takes a response body and returns { ok, note }.

/** TAP-JSON with the columns the app indexes by name, and at least one row. */
export const tapShape = (wanted, { rows = true } = {}) => (body) => {
  let json;
  try { json = JSON.parse(body); } catch (e) { return { ok: false, note: `not JSON: ${snip(body)}` }; }
  if (!Array.isArray(json.metadata) || !Array.isArray(json.data)) return { ok: false, note: 'not TAP-JSON' };
  const cols = json.metadata.map((m) => String(m.name).toLowerCase());
  const missing = wanted.filter((w) => !cols.includes(w.toLowerCase()));
  if (missing.length) return { ok: false, note: `columns missing [${missing.join(', ')}] (have ${cols.join(', ')})` };
  if (rows && !json.data.length) return { ok: false, note: 'no rows' };
  return { ok: true, note: `${json.data.length} rows`, json };
};
export const sesameShape = (raPrefix) => (body) => {
  if (!/<Sesame\b/.test(body)) return { ok: false, note: `not a Sesame answer: ${snip(body)}` };
  if (raPrefix && !new RegExp(`<jradeg>\\s*${raPrefix.replace('.', '\\.')}`).test(body)) {
    return { ok: false, note: `answer lacks <jradeg>${raPrefix}…` };
  }
  return { ok: true, note: 'resolved' };
};
export const hipsAnyShape = (body) => /hips_/i.test(body)
  ? { ok: true, note: 'a HiPS descriptor' } : { ok: false, note: `not a HiPS descriptor: ${snip(body)}` };
// The Gaia check used to pass on ANY HiPS (and once matched an unrelated
// density-map IMAGE in the registry). The app needs a CATALOGUE.
export const hipsCatalogShape = (body) => /^\s*dataproduct_type\s*=\s*catalog\b/mi.test(body)
  ? { ok: true, note: 'catalogue descriptor' }
  : { ok: false, note: `not a HiPS catalogue descriptor: ${snip(body)}` };
export const nonEmptyShape = (min) => (body) => body.length >= min
  ? { ok: true, note: `${body.length} bytes` } : { ok: false, note: `only ${body.length} bytes` };
export const csvHeaderShape = (cols) => (body) => {
  const header = body.trim().split('\n')[0].toLowerCase();
  const missing = cols.filter((c) => !header.split(',').includes(c));
  return missing.length ? { ok: false, note: `CSV columns missing [${missing.join(', ')}] (header: ${snip(header)})` } : { ok: true, note: 'header ok' };
};
export const tleShape = (body) => {
  if (!body.includes('ISS (ZARYA)')) return { ok: false, note: 'ISS (ZARYA) missing' };
  const lines = body.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  return lines[1]?.startsWith('1 ') && lines[2]?.startsWith('2 ')
    ? { ok: true, note: 'TLE triplets' } : { ok: false, note: 'not name/line1/line2 TLE triplets' };
};
function snip(s) { return String(s || '').slice(0, 100).replace(/\s+/g, ' '); }

// ---------------------------------------------------- HEALPix tile maths --
// The rail check fetches a real tile, and it must be one INSIDE the band's
// coverage: the old fixed `Norder3/Dir0/Npix0` lies outside partial bands
// such as DESI Legacy Surveys (it would wrongly fail the gate). So a known
// position inside every band's coverage is converted to the tile that holds
// it, in the band's own frame, with the standard NESTED-scheme maths
// (Górski et al. 2005; HEALPix's ang2pix_nest / pix2ang_nest). Unit-tested.

const D2R = Math.PI / 180;
// Interleave the bits of x (even positions) and y (odd positions).
const spread = (v) => { let r = 0; for (let b = 0; b < 30; b++) if (v & (1 << b)) r += 2 ** (2 * b); return r; };
const compress = (v) => { let r = 0; for (let b = 0; b < 30; b++) if (Math.floor(v / 2 ** (2 * b)) % 2) r |= 1 << b; return r; };

/** NESTED HEALPix pixel index at `order` for colatitude theta, longitude phi (radians). */
export function ang2pixNest(order, theta, phi) {
  const nside = 2 ** order;
  const z = Math.cos(theta), za = Math.abs(z);
  const tt = (((phi % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (Math.PI / 2);   // in [0, 4)
  let face, ix, iy;
  if (za <= 2 / 3) {                       // equatorial region
    const t1 = nside * (0.5 + tt), t2 = nside * z * 0.75;
    const jp = Math.floor(t1 - t2), jm = Math.floor(t1 + t2);
    const ifp = Math.floor(jp / nside), ifm = Math.floor(jm / nside);
    face = ifp === ifm ? (ifp % 4) + 4 : ifp < ifm ? ifp % 4 : (ifm % 4) + 8;
    ix = ((jm % nside) + nside) % nside;
    iy = nside - (((jp % nside) + nside) % nside) - 1;
  } else {                                  // polar caps
    const ntt = Math.min(3, Math.floor(tt)), tp = tt - ntt;
    const tmp = nside * Math.sqrt(3 * (1 - za));
    const jp = Math.min(nside - 1, Math.floor(tp * tmp)), jm = Math.min(nside - 1, Math.floor((1 - tp) * tmp));
    if (z >= 0) { face = ntt; ix = nside - jm - 1; iy = nside - jp - 1; } else { face = ntt + 8; ix = jp; iy = jm; }
  }
  return face * nside * nside + spread(ix) + 2 * spread(iy);
}

/** The centre of NESTED pixel `pix` at `order`, as { theta, phi } (radians). */
export function pix2angNest(order, pix) {
  const nside = 2 ** order, npface = nside * nside, nl4 = 4 * nside;
  const face = Math.floor(pix / npface), ipf = pix % npface;
  const ix = compress(ipf), iy = compress(Math.floor(ipf / 2));
  const JRLL = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4], JPLL = [1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7];
  const jr = JRLL[face] * nside - ix - iy - 1;
  const fact2 = 4 / (12 * npface), fact1 = 2 * nside * fact2;
  let nr, z, kshift;
  if (jr < nside) { nr = jr; z = 1 - nr * nr * fact2; kshift = 0; }
  else if (jr > 3 * nside) { nr = nl4 - jr; z = nr * nr * fact2 - 1; kshift = 0; }
  else { nr = nside; z = (2 * nside - jr) * fact1; kshift = (jr - nside) & 1; }
  let jp = (JPLL[face] * nr + ix - iy + 1 + kshift) / 2;
  if (jp > nl4) jp -= nl4;
  if (jp < 1) jp += nl4;
  return { theta: Math.acos(Math.max(-1, Math.min(1, z))), phi: (jp - (kshift + 1) * 0.5) * (Math.PI / 2 / nr) };
}

/** ICRS (J2000) RA/Dec in degrees → galactic { l, b } in degrees. */
export function equatorialToGalactic(ra, dec) {
  const R = [[-0.0548755604, -0.8734370902, -0.4838350155],
    [0.4941094279, -0.4448296300, 0.7469822445],
    [-0.8676661490, -0.1980763734, 0.4559837762]];
  const v = [Math.cos(dec * D2R) * Math.cos(ra * D2R), Math.cos(dec * D2R) * Math.sin(ra * D2R), Math.sin(dec * D2R)];
  const g = R.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
  return { l: ((Math.atan2(g[1], g[0]) / D2R) + 360) % 360, b: Math.asin(Math.max(-1, Math.min(1, g[2]))) / D2R };
}

// Inside every band's coverage, partial ones included: M51 (SDSS, Pan-STARRS
// and the DESI Legacy Surveys' northern footprint all cover it). A band can
// name its own position here if that ever stops being true.
export const PROBE_POSITION = { default: { ra: 202.4696, dec: 47.1952, what: 'M51' } };

/**
 * The tile a HiPS must serve at `pos`, from its `properties` text: the
 * NESTED pixel at order 3 (clamped to the HiPS's own order range), in its
 * own frame, as `Norder…/Dir…/Npix….ext`.
 */
export function probeTilePath(properties, pos = PROBE_POSITION.default) {
  const prop = (k) => (new RegExp(`^\\s*${k}\\s*=\\s*(.+?)\\s*$`, 'm').exec(properties || '') || [])[1];
  const maxOrder = Number(prop('hips_order'));
  const minOrder = Number(prop('hips_order_min')) || 0;
  const order = Math.max(minOrder, Math.min(3, Number.isFinite(maxOrder) ? maxOrder : 3));
  const frame = (prop('hips_frame') || 'equatorial').toLowerCase();
  let lon = pos.ra, lat = pos.dec;
  if (frame.startsWith('gal')) ({ l: lon, b: lat } = equatorialToGalactic(pos.ra, pos.dec));
  const npix = ang2pixNest(order, (90 - lat) * D2R, lon * D2R);
  const fmt = (prop('hips_tile_format') || 'jpeg').toLowerCase().split(/[\s,]+/)[0];
  const ext = fmt === 'png' ? 'png' : fmt === 'webp' ? 'webp' : 'jpg';
  return `Norder${order}/Dir${Math.floor(npix / 10000) * 10000}/Npix${npix}.${ext}`;
}

// ------------------------------------------------------- pure verdicts --
// A probe result: { status (0 = no HTTP answer), cors (ACAO header or null,
// on every redirect hop), body, error }. A "step" adds the shape outcome.

/** Did this step answer, with the expected shape (and CORS if needed)? */
export function stepOk(step, { cors = true } = {}) {
  return !!step && step.status === 200 && !!step.shapeOk && (!cors || !!step.cors);
}
const describe = (step) => !step ? 'not probed'
  : step.status === 0 ? `no answer (${step.error || 'network'})`
  : step.status !== 200 ? `HTTP ${step.status}`
  : !step.shapeOk ? `200 but ${step.note || 'wrong shape'}`
  : !step.cors ? '200 but no CORS header' : 'ok';

/**
 * Verdict for an upstream service with mirrors.
 *   mirrors: [{ host, query: step, canary: step|undefined }]
 *   cors:    the browser calls it (true), or a server-side pipeline (false)
 * → { verdict: 'OK'|'OUTAGE'|'DRIFT', detail }
 */
export function serviceVerdict(mirrors, { cors = true } = {}) {
  const live = mirrors.filter((m) => stepOk(m.query, { cors }));
  const notes = mirrors.map((m) => `${m.host}: ${describe(m.query)}`);
  if (live.length) {
    const down = mirrors.filter((m) => !live.includes(m));
    return {
      verdict: 'OK',
      detail: `served by ${live.map((m) => m.host).join(', ')}` +
        (down.length ? `; not serving: ${down.map((m) => `${m.host} (${describe(m.query)})`).join('; ')}` : '')
    };
  }
  // Nothing served the real query. Is the service itself up anywhere? The
  // canary only needs to answer in the right format (CORS is part of what
  // our query needs, so losing it is drift, not an outage).
  const up = mirrors.filter((m) => stepOk(m.canary, { cors: false }));
  if (up.length) {
    return { verdict: 'DRIFT', detail: `service is up (canary ok on ${up.map((m) => m.host).join(', ')}) but the app's query fails: ${notes.join('; ')}` };
  }
  return { verdict: 'OUTAGE', detail: `down on every known mirror: ${mirrors.map((m) => `${m.host}: ${describe(m.canary || m.query)}`).join('; ')}` };
}

/**
 * Hard gate for one spectrum-rail band: it must have a live, CORS-enabled
 * mirror (descriptor AND a real tile), or it paints black.
 *   mirrors: [{ host, ok, note, served }] — `served`: the descriptor came
 *            back valid and with CORS (so the host IS serving this HiPS)
 *   cdsOnly: the band has no host but CDS (js/surveys.js)
 * A CDS-only band that CDS is not serving at all is an OUTAGE: nothing in
 * this repository can fix it, and the app already says so to the user.
 */
export function bandVerdict(name, mirrors, { cdsOnly = false } = {}) {
  const live = mirrors.filter((m) => m.ok);
  const dead = mirrors.filter((m) => !m.ok).map((m) => `${m.host}: ${m.note}`);
  if (!live.length && cdsOnly && !mirrors.some((m) => m.served)) {
    return { verdict: 'OUTAGE', detail: `${name} is served by CDS alone, and CDS is not serving it (${dead.join('; ')})` };
  }
  if (!live.length) return { verdict: 'FAIL', detail: `${name} has NO live mirror and paints black (${dead.join('; ')})` };
  if (live.length === 1 && mirrors.length > 1) {
    return { verdict: 'DEGRADED', detail: `${name} is down to its last live mirror, ${live[0].host} (${dead.join('; ')})` };
  }
  return { verdict: 'OK', detail: `${name}: ${live.length}/${mirrors.length} mirrors live${dead.length ? ` (${dead.join('; ')})` : ''}` };
}

/** Hard gate for the bundled photos: [{ file, status }] (status: number | string for a network error). */
export function photoVerdict(results) {
  const broken = results.filter((r) => typeof r.status === 'number' && r.status >= 400 && r.status < 500 && r.status !== 429);
  const unavailable = results.filter((r) => r.status !== 200 && !broken.includes(r));
  if (broken.length) return { verdict: 'FAIL', detail: `${broken.length} photo file(s) no longer resolve: ${broken.map((r) => `${r.file} (HTTP ${r.status})`).join('; ')}` };
  if (unavailable.length) return { verdict: 'OUTAGE', detail: `Commons unavailable for ${unavailable.length} file(s): ${unavailable.slice(0, 4).map((r) => `${r.file} (${r.status})`).join('; ')}` };
  return { verdict: 'OK', detail: `all ${results.length} photo files resolve` };
}

export const RED = new Set(['DRIFT', 'FAIL']);
export const WARN = new Set(['OUTAGE', 'DEGRADED']);

/** 1 when anything this repo must act on went red; outages stay green. */
export const finalExitCode = (results) => (results.some((r) => RED.has(r.verdict)) ? 1 : 0);

/** The GitHub annotation line for a result, or null for OK/INFO. */
export function annotation(r) {
  const msg = `${r.name}: ${r.detail}`.replace(/\r?\n/g, ' ');
  if (RED.has(r.verdict)) return `::error title=${r.verdict}::${msg}`;
  if (WARN.has(r.verdict)) return `::warning title=${r.verdict}::${msg}`;
  return null;
}

/** Markdown results table for $GITHUB_STEP_SUMMARY. */
export function summaryTable(results) {
  const icon = { OK: '✅', DEGRADED: '⚠️', OUTAGE: '⚠️', DRIFT: '❌', FAIL: '❌', INFO: 'ℹ️' };
  const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const lines = [
    '## Live endpoint health',
    '',
    '| Check | Verdict | Detail |',
    '| --- | --- | --- |',
    ...results.map((r) => `| ${cell(r.name)} | ${icon[r.verdict] || ''} ${r.verdict} | ${cell(r.detail)} |`),
    '',
    'OUTAGE and DEGRADED are warnings (upstream is down, or a band is on its last mirror); DRIFT and FAIL fail the job.'
  ];
  return lines.join('\n') + '\n';
}

// ------------------------------------------------------------------ I/O --

/** Fetch like a browser on the deployed site: Origin header, redirects
 *  followed by hand so CORS is checked on EVERY hop (a browser does). */
export async function probe(url, { timeoutMs = PROBE_TIMEOUT_MS, method = 'GET' } = {}) {
  try {
    let cur = url, res, cors = true;
    for (let i = 0; i < 5; i++) {
      res = await fetch(cur, {
        method, redirect: 'manual',
        headers: { 'user-agent': UA, origin: ORIGIN },
        signal: AbortSignal.timeout(timeoutMs)
      });
      const loc = res.headers.get('location');
      if (res.status < 300 || res.status > 399 || !loc) break;
      if (!res.headers.get('access-control-allow-origin')) cors = false;
      await res.arrayBuffer().catch(() => {});
      cur = new URL(loc, cur).href;
    }
    const acao = res.headers.get('access-control-allow-origin');
    const body = method === 'HEAD' ? '' : await res.text();
    return { status: res.status, cors: cors && (acao === '*' || acao === ORIGIN) ? acao : null, body };
  } catch (err) {
    return { status: 0, cors: null, body: '', error: String(err?.cause?.code || err?.name || err?.message || err).slice(0, 60) };
  }
}

/** Probe one URL and judge its shape → a step. */
export async function step(url, shape, probeFn = probe) {
  const r = await probeFn(url);
  const s = r.status === 200 ? shape(r.body) : { ok: false, note: '' };
  return { ...r, shapeOk: !!s.ok, note: s.note, json: s.json };
}

/**
 * Run one service check over its mirrors. `query(base, probeFn)` returns
 * a step (it may chain several requests — the detail lookup does); the
 * canary runs only when no mirror served the query.
 */
export async function gatherService({ mirrors, query, canary }, probeFn = probe) {
  const out = [];
  for (const base of mirrors) out.push({ host: new URL(base).host, base, query: await query(base, probeFn) });
  if (!out.some((m) => stepOk(m.query, { cors: false }) || stepOk(m.query))) {
    for (const m of out) m.canary = await step(canary(m.base), canary.shape, probeFn);
  }
  return out;
}

// --------------------------------------------------------------- checks --

const simbad = SERVICES.simbadTap.mirrors.map((m) => m.url);
const vizier = SERVICES.vizierTap.mirrors.map((m) => m.url);
const sesame = SERVICES.sesame.mirrors.map((m) => m.url);
const gaia = SERVICES.gaiaHips.mirrors.map((m) => m.url);

const canaryOf = (fn, shape) => Object.assign(fn, { shape });
const SIMBAD_CANARY = canaryOf((b) => tapQueryUrl(b, 'SELECT TOP 1 main_id FROM basic'), tapShape(['main_id']));
const VIZIER_CANARY = canaryOf((b) => tapQueryUrl(b, 'SELECT TOP 1 table_name FROM TAP_SCHEMA.tables'), tapShape(['table_name']));

// The app's real queries (js/catalogs.js, js/ui.js, js/blackholes.js,
// js/search.js). M31 is the test position.
export const Q = {
  galaxies:
    `SELECT TOP 5 main_id, otype, ra, dec FROM basic ` +
    `WHERE otype = 'G..' AND ra IS NOT NULL AND dec IS NOT NULL ` +
    `AND CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 10.684700, 41.269100, 2.0000)) = 1`,
  // BH-typed objects are sparse, so this is whole-sky: what matters is that
  // the otype codes still select rows and the columns still exist.
  blackholes:
    `SELECT TOP 5 main_id, otype, ra, dec FROM basic ` +
    `WHERE (otype = 'BH..' OR otype = 'BH?') AND ra IS NOT NULL AND dec IS NOT NULL`,
  detail:
    `SELECT TOP 1 oid, main_id, otype, ra, dec, plx_value, sp_type, ` +
    `DISTANCE(POINT('ICRS', ra, dec), POINT('ICRS', 10.684700, 41.269100)) AS dist ` +
    `FROM basic ` +
    `WHERE CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 10.684700, 41.269100, 0.02)) = 1 ` +
    `ORDER BY dist ASC`,
  milliquas:
    `SELECT TOP 5 RAJ2000, DEJ2000, Name, z, Rmag, Type FROM "VII/294/catalog" ` +
    `WHERE 1=CONTAINS(POINT('ICRS',RAJ2000,DEJ2000),CIRCLE('ICRS',180,30,2))`,
  bsc: `SELECT TOP 5 _RAJ2000, _DEJ2000, Vmag, "B-V" FROM "V/50/catalog" WHERE Vmag <= 2`,
  bscFallback: `SELECT TOP 5 RAJ2000, DEJ2000, Vmag, "B-V" FROM "V/50/catalog" WHERE Vmag <= 2`,
  exo: 'select top 1 pl_name,hostname,ra,dec,discoverymethod,disc_year,sy_dist from pscomppars'
};

const serviceChecks = [
  { name: 'SIMBAD — galaxies cone search (Galaxies layer)', mirrors: simbad, canary: SIMBAD_CANARY,
    query: (b, p) => step(tapQueryUrl(b, Q.galaxies), tapShape(['main_id', 'otype', 'ra', 'dec']), p) },
  { name: 'SIMBAD — black-hole otype query (Black holes layer)', mirrors: simbad, canary: SIMBAD_CANARY,
    query: (b, p) => step(tapQueryUrl(b, Q.blackholes), tapShape(['main_id', 'otype', 'ra', 'dec']), p) },
  { name: 'SIMBAD — tap-an-object detail lookup + allfluxes magnitude', mirrors: simbad, canary: SIMBAD_CANARY,
    // Two requests on the SAME mirror, as the app makes them: allfluxes
    // joins on that server's own object id.
    query: async (b, p) => {
      const first = await step(tapQueryUrl(b, Q.detail), tapShape(['oid', 'main_id', 'otype', 'ra', 'dec', 'plx_value', 'sp_type']), p);
      if (!stepOk(first, { cors: false })) return first;
      const cols = first.json.metadata.map((m) => String(m.name).toLowerCase());
      const oid = Number(first.json.data[0][cols.indexOf('oid')]);
      const mag = await step(tapQueryUrl(b, `SELECT V FROM allfluxes WHERE oidref = ${oid}`), tapShape(['V'], { rows: false }), p);
      return mag.shapeOk ? { ...mag, cors: first.cors && mag.cors } : { ...mag, note: `allfluxes: ${mag.note || mag.status}` };
    } },
  { name: 'VizieR — Milliquas VII/294 (AGN & quasars layer)', mirrors: vizier, canary: VIZIER_CANARY,
    query: (b, p) => step(tapQueryUrl(b, Q.milliquas), tapShape(['RAJ2000', 'DEJ2000', 'Name', 'z', 'Rmag', 'Type']), p) },
  { name: 'Sesame — resolves M31 (name search)', mirrors: sesame,
    canary: canaryOf((b) => `${b}Vega`, sesameShape(null)),
    query: (b, p) => step(`${b}M31`, sesameShape('10.6'), p) },
  { name: 'Gaia DR3 HiPS catalogue (Gaia stars layer)', mirrors: gaia,
    canary: canaryOf((b) => `${b}/properties`, hipsAnyShape),
    query: async (b, p) => {
      const props = await step(`${b}/properties`, hipsCatalogShape, p);
      if (!stepOk(props)) return props;
      const tile = await step(`${b}/Norder1/Dir0/Npix0.tsv`, nonEmptyShape(200), p);
      return tile.shapeOk && tile.cors ? props : { ...tile, note: `tile: ${tile.note || tile.status}` };
    } }
];

// The data-refresh pipeline runs server-side (no CORS needed); a changed
// shape is drift, the provider being down is an outage.
const pipelineChecks = [
  { name: 'Pipeline — VizieR Yale Bright Star Catalogue V/50 (star bloom)', mirrors: vizier, canary: VIZIER_CANARY, cors: false,
    query: async (b, p) => {
      const s = await step(tapQueryUrl(b, Q.bsc), tapShape(['_RAJ2000', '_DEJ2000', 'Vmag', 'B-V']), p);
      if (stepOk(s, { cors: false }) || s.status === 0) return s;
      // The pipeline falls back to the sexagesimal columns.
      return step(tapQueryUrl(b, Q.bscFallback), tapShape(['RAJ2000', 'DEJ2000', 'Vmag', 'B-V']), p);
    } },
  { name: 'Pipeline — NASA Exoplanet Archive pscomppars columns', mirrors: [EXO_TAP], cors: false,
    canary: canaryOf((b) => `${b}?query=${encodeURIComponent('select top 1 pl_name from ps')}&format=csv`, csvHeaderShape(['pl_name'])),
    query: (b, p) => step(`${b}?query=${encodeURIComponent(Q.exo)}&format=csv`,
      csvHeaderShape(['pl_name', 'hostname', 'ra', 'dec', 'discoverymethod', 'disc_year', 'sy_dist']), p) },
  { name: 'Pipeline — CelesTrak stations TLEs include the ISS', mirrors: [CELESTRAK], cors: false,
    canary: canaryOf((b) => `${b}?CATNR=25544&FORMAT=tle`, nonEmptyShape(100)),
    query: (b, p) => step(`${b}?GROUP=stations&FORMAT=tle`, tleShape, p) }
];

async function runServiceCheck(c) {
  const verdictOf = async () => serviceVerdict(await gatherService(c), { cors: c.cors !== false });
  let v = await verdictOf();
  // One re-run before reporting a problem: a transient blip is neither an
  // outage nor drift.
  if (v.verdict !== 'OK') { await sleep(4000); v = await verdictOf(); }
  return { name: c.name, ...v };
}

/** Hard gate: every rail band has a live, CORS-enabled mirror. */
async function runRailChecks() {
  const out = [];
  for (const sv of SURVEYS) {
    const mirrors = [];
    for (const base of sv.urls) {
      const host = new URL(base).host;
      const pr = await probe(`${base}/properties`);
      if (pr.status !== 200 || !/hips_/i.test(pr.body)) { mirrors.push({ host, ok: false, note: `descriptor ${pr.status || pr.error}` }); continue; }
      if (!pr.cors) { mirrors.push({ host, ok: false, note: 'descriptor has no CORS header' }); continue; }
      // A tile inside the band's coverage (see probeTilePath).
      const pos = PROBE_POSITION[sv.id] || PROBE_POSITION.default;
      const path = probeTilePath(pr.body, pos);
      const tile = await probe(`${base}/${path}`);
      if (tile.status !== 200 || !tile.cors) {
        mirrors.push({ host, ok: false, served: true, note: `tile ${path} (${pos.what}) ${tile.status || tile.error}${tile.cors ? '' : ', no CORS'}` });
        continue;
      }
      mirrors.push({ host, ok: true, served: true, note: 'ok' });
    }
    out.push({ name: `Spectrum rail — ${sv.name}`, ...bandVerdict(sv.name, mirrors, { cdsOnly: sv.cdsOnly === true }) });
  }
  return out;
}

/** Hard gate: every bundled photo file still resolves on Commons. */
async function runPhotoCheck() {
  const { readFile } = await import('node:fs/promises');
  const renders = JSON.parse(await readFile(new URL('../data/renders.json', import.meta.url), 'utf8'));
  const files = (renders.entries || []).filter((e) => e.photo && e.photo.file).map((e) => e.photo.file);
  files.push("Artist's impression of Cygnus X-1.jpg"); // hardcoded in js/blackholes.js
  const name = 'Wikimedia Commons — every bundled photo file resolves';
  if (files.length < 20) return { name, verdict: 'FAIL', detail: `only ${files.length} photo files found in renders.json — parser drift?` };
  // Sequential with a gap, and a patient retry on 429: Commons rate-limits
  // bursts, and a rate limit is not a missing file.
  const results = [];
  for (const file of files) {
    let status = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(`${COMMONS_FILEPATH}${encodeURIComponent(file)}?width=64`, {
          method: 'HEAD', redirect: 'follow', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(30000)
        });
        status = res.status;
      } catch (err) { status = `network: ${err.message}`; }
      if (status !== 429) break;
      await sleep(15000 * (attempt + 1));
    }
    results.push({ file, status });
    await sleep(400);
  }
  return { name, ...photoVerdict(results) };
}

// Discovery, not a gate (verdict INFO): search the registry for colour HiPS
// of the bands that have a single host — Pan-STARRS (MAST only) and the
// three CDS-only bands (DESI Legacy Surveys, SPHEREx, unWISE) — and report
// any copy served elsewhere with CORS, so a second mirror gets noticed. The
// registry is a CDS host, so during a CDS outage this simply reports that.
async function runDiscovery() {
  const found = [];
  const known = new Set(SURVEYS.flatMap((s) => s.urls));
  for (const pat of ['*PanSTARRS*', '*DESI*Legacy*', '*SPHEREx*', '*unWISE*']) {
    const reg = await probe(`${MOCSERVER}?ID=${encodeURIComponent(pat)}&get=record&fmt=json&dataproduct_type=image`);
    let recs = [];
    try { recs = reg.status === 200 ? JSON.parse(reg.body) : []; } catch (e) { recs = []; }
    if (reg.status !== 200) { found.push(`${pat}: registry ${reg.status || reg.error}`); continue; }
    for (const r of (Array.isArray(recs) ? recs : []).slice(0, 25)) {
      if (!/colou?r/i.test(r.ID || '')) continue;
      for (const k of Object.keys(r).filter((key) => /^hips_service_url/.test(key))) {
        const base = String(r[k]).replace(/\/+$/, '');
        if (known.has(base) || /alasky|cds\.unistra|u-strasbg/.test(base)) continue;   // listed, or CDS itself
        const pr = await probe(`${base}/properties`);
        if (pr.status === 200 && pr.cors && /hips_/i.test(pr.body)) found.push(`${r.ID} -> ${base}`);
      }
    }
  }
  return { name: 'HiPS discovery — second mirrors for Pan-STARRS, DESI LS, SPHEREx and unWISE', verdict: 'INFO', detail: found.join('; ') || 'none found serving with CORS' };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const results = [];
  const report = (r) => {
    results.push(r);
    const tag = { OK: '  ok ', INFO: ' info', DEGRADED: ' WARN', OUTAGE: ' WARN', DRIFT: ' FAIL', FAIL: ' FAIL' }[r.verdict];
    console.log(`${tag}  [${r.verdict}] ${r.name}\n        ${r.detail}`);
  };
  for (const c of serviceChecks) report(await runServiceCheck(c));
  for (const c of pipelineChecks) report(await runServiceCheck(c));
  for (const r of await runRailChecks()) report(r);
  report(await runPhotoCheck());
  report(await runDiscovery());

  console.log('');
  for (const r of results) { const a = annotation(r); if (a) console.log(a); }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFile } = await import('node:fs/promises');
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summaryTable(results));
  }
  const count = (v) => results.filter((r) => r.verdict === v).length;
  console.log(`\n${count('OK')} ok, ${count('DEGRADED')} degraded, ${count('OUTAGE')} outage, ` +
    `${count('DRIFT')} drift, ${count('FAIL')} failed hard gates`);
  process.exitCode = finalExitCode(results);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
