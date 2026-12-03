// Catalogue-service failover probe. The app's sandboxed dev environments
// cannot reach most astronomy hosts, so this runs in GitHub Actions
// (service-probe.yml, manual dispatch). It replays the app's REAL catalogue
// queries (same ADQL, same parameters as js/catalogs.js, js/ui.js,
// js/blackholes.js, js/search.js) against the current endpoint and candidate
// mirrors (the app's own mirror lists live in js/services.js), the way a
// browser on the deployed site would send them: a plain
// GET with an Origin header. For each it prints the HTTP status, the
// Access-Control-Allow-Origin header, the latency and whether the response
// has the shape the app parses. Read-only; nothing is written anywhere.
//
//   ONLY=simbad,vizier TIMEOUT_MS=12000 node tools/probe-services.mjs
//
// A line ending "==> USABLE" is a drop-in replacement for the browser: 200,
// CORS header present, and the columns the app indexes by name are there.
// "==> needs adapter" means CORS and data are fine but the schema differs.

const ORIGIN = 'https://alexjcurry42.github.io';
const UA = 'ProjectPlanetarium-serviceprobe/1 (+https://github.com/AlexJCurry42/Proj1)';
const ONLY = (process.env.ONLY || '').trim().toLowerCase();
if (!/^[a-z,]*$/.test(ONLY)) { console.error('bad ONLY (letters and commas only)'); process.exit(2); }
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 12000);
if (!(TIMEOUT_MS >= 2000 && TIMEOUT_MS <= 30000)) { console.error('bad TIMEOUT_MS (2000-30000)'); process.exit(2); }
const wanted = ONLY ? new Set(ONLY.split(',').filter(Boolean)) : null;

// ------------------------------------------------------------ the queries --
// Copied from the app. M31 is the test position, as in tests/health-check.mjs.
const Q = {
  galaxies:
    `SELECT TOP 5 main_id, otype, ra, dec FROM basic ` +
    `WHERE otype = 'G..' AND ra IS NOT NULL AND dec IS NOT NULL ` +
    `AND CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 10.684700, 41.269100, 2.0000)) = 1`,
  blackholes:
    `SELECT TOP 5 main_id, otype, ra, dec FROM basic ` +
    `WHERE (otype = 'BH..' OR otype = 'BH?') AND ra IS NOT NULL AND dec IS NOT NULL`,
  detail:
    `SELECT TOP 1 oid, main_id, otype, ra, dec, plx_value, sp_type, ` +
    `DISTANCE(POINT('ICRS', ra, dec), POINT('ICRS', 10.684700, 41.269100)) AS dist ` +
    `FROM basic ` +
    `WHERE CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 10.684700, 41.269100, 0.02)) = 1 ` +
    `ORDER BY dist ASC`,
  allfluxes: `SELECT V FROM allfluxes WHERE oidref = 1575544`, // oid of M31 in SIMBAD
  milliquas:
    `SELECT TOP 5 RAJ2000, DEJ2000, Name, z, Rmag, Type FROM "VII/294/catalog" ` +
    `WHERE 1=CONTAINS(POINT('ICRS',RAJ2000,DEJ2000),CIRCLE('ICRS',180,30,2))`,
  bsc: `SELECT TOP 5 _RAJ2000, _DEJ2000, Vmag, "B-V" FROM "V/50/catalog" WHERE Vmag <= 2`
};
const COLS = {
  galaxies: ['main_id', 'otype', 'ra', 'dec'],
  blackholes: ['main_id', 'otype', 'ra', 'dec'],
  detail: ['oid', 'main_id', 'otype', 'ra', 'dec', 'plx_value', 'sp_type'],
  allfluxes: ['V'],
  milliquas: ['RAJ2000', 'DEJ2000', 'Name', 'z', 'Rmag', 'Type'],
  bsc: ['_RAJ2000', '_DEJ2000', 'Vmag', 'B-V']
};
const tap = (base, query, fmt = 'json') =>
  `${base}?request=doQuery&lang=adql&format=${fmt}&query=${encodeURIComponent(query)}`;

// ------------------------------------------------------------- candidates --
const SIMBAD_TAPS = [
  'https://simbad.cds.unistra.fr/simbad/sim-tap/sync',      // app fallback (js/services.js)
  'https://simbad.u-strasbg.fr/simbad/sim-tap/sync',        // legacy CDS name
  'https://simbad.harvard.edu/simbad/sim-tap/sync',         // CfA mirror: app primary
  'https://simbad.cfa.harvard.edu/simbad/sim-tap/sync'      // older CfA name
];
const VIZIER_HOSTS = [
  'vizier.cds.unistra.fr', 'vizier.cfa.harvard.edu', 'vizier.china-vo.org', 'vizier.iucaa.in',
  'vizier.nao.ac.jp', 'vizier.idia.ac.za', 'vizier.hia.nrc.ca'
];
const VIZIER_TAPS = [
  'https://tapvizier.cds.unistra.fr/TAPVizieR/tap/sync',    // the app's only VizieR TAP host
  'https://tapvizier.u-strasbg.fr/TAPVizieR/tap/sync',
  'https://tapvizier.cfa.harvard.edu/TAPVizieR/tap/sync',
  ...VIZIER_HOSTS.slice(1).map((h) => `https://${h}/TAPVizieR/tap/sync`)
];
const GAIA_HIPS = [
  'https://axel.u-strasbg.fr/HiPSCatService/I/355/gaiadr3', // app fallback
  'https://axel.cds.unistra.fr/HiPSCatService/I/355/gaiadr3', // engine's built-in default
  'https://hipscat.cds.unistra.fr/HiPSCatService/I/355/gaiadr3', // current registry entry: app primary
  'https://alasky.cds.unistra.fr/HiPSCatService/I/355/gaiadr3' // alasky itself answers
];

const probes = [];
const add = (service, label, url, check, init) => probes.push({ idx: probes.length, service, label, url, check, init });

// Shape checkers: return { ok, note, adapter? }.
function tapJson(wantedCols) {
  return (text, ctype) => {
    let json;
    try { json = JSON.parse(text); } catch (e) {
      const fields = [...text.matchAll(/<FIELD[^>]*name="([^"]+)"/g)].map((m) => m[1]);
      return { ok: false, note: `not JSON (${ctype || '?'})${fields.length ? ` VOTable fields: ${fields.join(',')}` : `: ${text.slice(0, 140).replace(/\s+/g, ' ')}`}` };
    }
    const cols = (json.metadata || []).map((m) => m.name);
    const lower = cols.map((c) => c.toLowerCase());
    const missing = wantedCols.filter((w) => !lower.includes(w.toLowerCase()));
    const rows = Array.isArray(json.data) ? json.data.length : -1;
    if (missing.length) return { ok: false, adapter: rows > 0, note: `rows=${rows} missing [${missing.join(',')}] have [${cols.slice(0, 14).join(',')}]` };
    if (rows <= 0) return { ok: false, note: `columns ok but rows=${rows}` };
    return { ok: true, note: `rows=${rows} cols ok; first=${JSON.stringify(json.data[0]).slice(0, 90)}` };
  };
}
const sesameOk = (text) => /<jradeg>\s*10\.6/i.test(text)
  ? { ok: true, note: 'M31 jradeg 10.6x' }
  : { ok: false, note: `no M31 jradeg: ${text.slice(0, 140).replace(/\s+/g, ' ')}` };
const asuOk = (wantedCols) => (text) => {
  const header = text.split('\n').find((l) => !l.startsWith('#') && l.includes('\t')) || '';
  const have = header.split('\t').map((s) => s.trim());
  const missing = wantedCols.filter((w) => !have.includes(w));
  const rows = text.split('\n').filter((l) => /^\s*\d/.test(l)).length;
  return missing.length || !rows
    ? { ok: false, note: `asu header [${have.join(',').slice(0, 100)}] rows~${rows} BODY: ${text.slice(0, 900).replace(/\n/g, ' | ')}` }
    : { ok: false, adapter: true, note: `ASU TSV rows~${rows} cols ok (different format from TAP JSON)` };
};
const hipsProps = (text) => /dataproduct_type\s*=\s*catalog|hips_order/i.test(text)
  ? { ok: true, note: (text.match(/hips_order\s*=.*|hips_release_date\s*=.*|hips_service_url\s*=.*/g) || []).join(' ; ').slice(0, 160) }
  : { ok: false, note: `not a HiPS descriptor: ${text.slice(0, 100).replace(/\s+/g, ' ')}` };
const nonEmpty = (min) => (text) => text.length >= min
  ? { ok: true, note: `${text.length} bytes; ${text.slice(0, 70).replace(/\s+/g, ' ')}` }
  : { ok: false, note: `only ${text.length} bytes: ${text.slice(0, 100)}` };
const anyJsonCols = (text, ctype) => {
  try {
    const j = JSON.parse(text);
    const cols = (j.metadata || []).map((m) => m.name);
    const rows = Array.isArray(j.data) ? j.data.length : -1;
    return { ok: false, adapter: rows > 0, note: `rows=${rows} cols [${cols.slice(0, 16).join(',')}]` };
  } catch (e) {
    const fields = [...text.matchAll(/<FIELD[^>]*name="([^"]+)"/g)].map((m) => m[1]);
    return { ok: false, adapter: fields.length > 0 && /<TR>/.test(text), note: `not JSON (${ctype || '?'}) ${fields.length ? `VOTable fields: ${fields.slice(0, 16).join(',')} rows=${(text.match(/<TR>/g) || []).length}` : text.slice(0, 140).replace(/\s+/g, ' ')}` };
  }
};

// SIMBAD: the three app queries plus the allfluxes follow-up.
for (const base of SIMBAD_TAPS) {
  for (const k of ['galaxies', 'blackholes', 'detail', 'allfluxes']) {
    add('simbad', k, tap(base, Q[k]), tapJson(COLS[k]));
  }
}
// VizieR TAP: Milliquas (AGN layer) and the Yale BSC pipeline query.
for (const base of VIZIER_TAPS) {
  add('vizier', 'milliquas', tap(base, Q.milliquas), tapJson(COLS.milliquas));
  add('vizier', 'bsc', tap(base, Q.bsc), tapJson(COLS.bsc));
}
// VizieR ASU (non-TAP) on every mirror: same catalogue, TSV instead of JSON.
for (const h of VIZIER_HOSTS) {
  add('vizierasu', 'milliquas', `https://${h}/viz-bin/asu-tsv?-source=VII/294/catalog&-c=180%2030&-c.rd=2&-out=RAJ2000,DEJ2000,Name,z,Rmag,Type&-out.max=5&-oc.form=d`, asuOk(['RAJ2000', 'DEJ2000', 'Name', 'z', 'Rmag', 'Type']));
  add('vizierasu', 'milliquas-plain', `https://${h}/viz-bin/asu-tsv?-source=VII/294&-c=180+30&-c.rd=2&-out.max=5`, asuOk(['Name']));
  add('vizierasu', 'bsc', `https://${h}/viz-bin/asu-tsv?-source=V/50/catalog&-out=_RAJ2000,_DEJ2000,Vmag,B-V&Vmag=%3C2&-out.max=5`, asuOk(['_RAJ2000', '_DEJ2000', 'Vmag', 'B-V']));
  add('vizierasu', 'gaia-cone', `https://${h}/viz-bin/asu-tsv?-source=I/355/gaiadr3&-c=10.6847+41.2691&-c.rd=0.05&-out=RA_ICRS,DE_ICRS,Source,Gmag&-out.max=5`, asuOk(['RA_ICRS', 'DE_ICRS', 'Source', 'Gmag']));
  add('vizierasu', 'votable-milliquas', `https://${h}/viz-bin/votable?-source=VII/294/catalog&-c=180+30&-c.rd=2&-out=RAJ2000,DEJ2000,Name,z,Rmag,Type&-out.max=5`, anyJsonCols);
}
// Milliquas elsewhere: HEASARC hosts it as table "milliquas".
add('milliquasalt', 'heasarc', tap('https://heasarc.gsfc.nasa.gov/xamin/vo/tap/sync',
  `SELECT TOP 5 * FROM milliquas WHERE 1=CONTAINS(POINT('ICRS',ra,dec),CIRCLE('ICRS',180,30,2))`), anyJsonCols);
add('milliquasalt', 'heasarc-votable', tap('https://heasarc.gsfc.nasa.gov/xamin/vo/tap/sync',
  `SELECT TOP 5 * FROM milliquas WHERE 1=CONTAINS(POINT('ICRS',ra,dec),CIRCLE('ICRS',180,30,2))`, 'votable'), anyJsonCols);

// Sesame on the CDS host and every VizieR mirror.
add('sesame', 'cds', 'https://cds.unistra.fr/cgi-bin/nph-sesame/-oxp/SNVA?M31', sesameOk);
for (const h of VIZIER_HOSTS) add('sesame', h, `https://${h}/viz-bin/nph-sesame/-oxp/SNVA?M31`, sesameOk);
// NED name lookup (form-encoded POST is a CORS "simple" request: no preflight).
add('sesame', 'ned-objectlookup', 'https://ned.ipac.caltech.edu/srs/ObjectLookup',
  (text) => /"RA"\s*:\s*\{?[^}]*10\.6|"Position"/i.test(text) ? { ok: false, adapter: true, note: text.slice(0, 160).replace(/\s+/g, ' ') } : { ok: false, note: text.slice(0, 160).replace(/\s+/g, ' ') },
  { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'json=' + encodeURIComponent('{"name":{"v":"M31"}}') });

// Gaia DR3 progressive (HiPS) catalogue: descriptor, metadata and a tile.
for (const base of GAIA_HIPS) {
  add('gaiahips', 'properties', `${base}/properties`, hipsProps);
  add('gaiahips', 'Metadata.xml', `${base}/Metadata.xml`, nonEmpty(200));
  add('gaiahips', 'tile N1/Npix0', `${base}/Norder1/Dir0/Npix0.tsv`, nonEmpty(200));
}
for (const host of ['alasky.cds.unistra.fr', 'alaskybis.cds.unistra.fr']) {
  add('gaiahips', 'registry', `https://${host}/MocServer/query?ID=*I/355/gaiadr3*&get=record&fmt=json&fields=ID,dataproduct_type,hips_service_url*`,
    (text) => ({ ok: false, note: `registry: ${text.slice(0, 400).replace(/\s+/g, ' ')}` }));
}
// Gaia via TAP cone search (an alternative if no HiPS catalogue host serves).
const gaiaCone = (table) => `SELECT TOP 5 source_id, ra, dec, phot_g_mean_mag FROM ${table} ` +
  `WHERE 1=CONTAINS(POINT('ICRS',ra,dec),CIRCLE('ICRS',10.6847,41.2691,0.05))`;
add('gaiatap', 'esa-gea', tap('https://gea.esac.esa.int/tap-server/tap/sync', gaiaCone('gaiadr3.gaia_source')), tapJson(['source_id', 'ra', 'dec', 'phot_g_mean_mag']));
add('gaiatap', 'esa-gea-again', tap('https://gea.esac.esa.int/tap-server/tap/sync', gaiaCone('gaiadr3.gaia_source')), tapJson(['source_id', 'ra', 'dec', 'phot_g_mean_mag']));
add('gaiatap', 'irsa', tap('https://irsa.ipac.caltech.edu/TAP/sync', gaiaCone('gaia_dr3_source')), tapJson(['source_id', 'ra', 'dec', 'phot_g_mean_mag']));
add('gaiatap', 'irsa-votable', tap('https://irsa.ipac.caltech.edu/TAP/sync', gaiaCone('gaia_dr3_source'), 'votable'), anyJsonCols);

// Galaxies elsewhere: NED TAP (the engine itself knows this endpoint).
const nedQ = `SELECT TOP 5 prefname, pretype, ra, dec FROM NEDTAP.objdir WHERE pretype = 'G' ` +
  `AND CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 10.684700, 41.269100, 2.0)) = 1`;
add('nedtap', 'galaxies', tap('https://ned.ipac.caltech.edu/tap/sync', nedQ), anyJsonCols);
add('nedtap', 'galaxies-votable', tap('https://ned.ipac.caltech.edu/tap/sync', nedQ, 'votable'), anyJsonCols);

// The detail panel's outbound SIMBAD link (a navigation, so no CORS needed).
for (const h of ['simbad.cds.unistra.fr', 'simbad.harvard.edu']) {
  add('simbadlink', h, `https://${h}/simbad/sim-basic?Ident=M31`, (text) => /Andromeda|M\s+31/i.test(text)
    ? { ok: true, note: 'page names M 31' } : { ok: false, note: text.slice(0, 120).replace(/\s+/g, ' ') });
}

// ---------------------------------------------------------------- runner --
const short = (e) => String(e?.cause?.code || e?.cause?.message || e?.name || e?.message || e).slice(0, 60);
const active = probes.filter((p) => !wanted || wanted.has(p.service));

async function run(p) {
  const t0 = Date.now();
  try {
    // Redirects are followed by hand: a browser's CORS check applies to
    // EVERY hop, so a redirect without Access-Control-Allow-Origin fails in
    // the browser even when the final host sends it.
    let url = p.url, res, hops = [];
    for (let i = 0; i < 5; i++) {
      res = await fetch(url, {
        ...(p.init || {}),
        headers: { 'user-agent': UA, origin: ORIGIN, ...((p.init && p.init.headers) || {}) },
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      if (res.status < 300 || res.status > 399 || !res.headers.get('location')) break;
      const next = new URL(res.headers.get('location'), url).href;
      hops.push({ status: res.status, acao: res.headers.get('access-control-allow-origin'), to: next });
      await res.arrayBuffer().catch(() => {});
      url = next;
    }
    const text = await res.text();
    const ms = Date.now() - t0;
    const acao = res.headers.get('access-control-allow-origin');
    const ctype = (res.headers.get('content-type') || '').split(';')[0];
    const shape = res.ok ? p.check(text, ctype) : { ok: false, note: text.slice(0, 160).replace(/\s+/g, ' ') };
    const okAcao = (a) => a === '*' || a === ORIGIN;
    const cors = okAcao(acao) && hops.every((h) => okAcao(h.acao));
    const verdict = res.ok && (cors || p.service === 'simbadlink') && shape.ok ? 'USABLE' : res.ok && cors && shape.adapter ? 'needs adapter' : 'not usable';
    const redirected = hops.map((h) => `${h.status} (ACAO=${h.acao || 'NONE'}) -> ${h.to.slice(0, 110)}`).join(' ; ');
    return { ...p, net: true, status: res.status, acao, ms, redirected, note: shape.note, verdict };
  } catch (e) {
    return { ...p, net: false, status: 0, acao: null, ms: Date.now() - t0, note: short(e), verdict: 'unreachable' };
  }
}

// One chain per host (polite, and a dead host costs one timeout, not many);
// hosts run in parallel.
const byHost = new Map();
for (const p of active) {
  const h = new URL(p.url).host;
  if (!byHost.has(h)) byHost.set(h, []);
  byHost.get(h).push(p);
}
const results = [];
await Promise.all([...byHost.values()].map(async (chain) => {
  let dead = null;
  for (const p of chain) {
    if (dead) { results.push({ ...p, status: 0, acao: null, ms: 0, note: `skipped (host ${dead})`, verdict: 'unreachable' }); continue; }
    const r = await run(p);
    results.push(r);
    // Only a failure to CONNECT condemns the host; a slow query timing out
    // says nothing about the next query on the same host.
    if (!r.net && /ENOTFOUND|ECONNREFUSED|CONNECT_TIMEOUT|EAI_AGAIN/.test(r.note)) dead = r.note;
  }
}));

results.sort((a, b) => a.idx - b.idx);
let svc = '';
for (const r of results) {
  if (r.service !== svc) { svc = r.service; console.log(`\n=== ${svc} ===`); }
  const host = new URL(r.url).host;
  console.log(`[${r.label}] ${host}  HTTP ${r.status || '-'}  ACAO=${r.acao || 'NONE'}  ${r.ms}ms  ==> ${r.verdict}` +
    `${r.redirected ? `\n    redirected to ${r.redirected.slice(0, 120)}` : ''}\n    ${r.note}`);
}

console.log('\n=== SUMMARY: usable endpoints per service/query ===');
const keys = [...new Set(results.map((r) => `${r.service}/${r.label}`))];
for (const k of keys) {
  const rs = results.filter((r) => `${r.service}/${r.label}` === k);
  const good = rs.filter((r) => r.verdict === 'USABLE' || r.verdict === 'needs adapter')
    .map((r) => `${new URL(r.url).host}${r.verdict === 'USABLE' ? '' : '(adapter)'} ${r.ms}ms`);
  console.log(`${k.padEnd(28)} ${good.length ? good.join(' | ') : 'NONE'}`);
}
