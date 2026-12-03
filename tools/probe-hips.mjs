// Discovery probe: find live, CORS-enabled HiPS image surveys matching a
// keyword. The app's sandboxed dev environments cannot reach most survey
// hosts, so this runs in GitHub Actions (hips-probe.yml, manual dispatch).
// It only READS public registries and descriptors, and prints what it finds;
// a survey is usable by the app when "properties" and a tile both answer
// with Access-Control-Allow-Origin (WebGL needs CORS-clean tiles).
//
//   KEYWORD=gaia node tools/probe-hips.mjs

const KEYWORD = (process.env.KEYWORD || 'gaia').toLowerCase();
if (!/^[a-z0-9 ._-]{2,40}$/.test(KEYWORD)) { console.error('bad KEYWORD'); process.exit(2); }
const EXTRA = (process.env.EXTRA_URLS || '').split(/[\s,]+/).filter((u) => /^https:\/\/[\w.-]+\/[\w./~%-]*$/.test(u));
const ORIGIN = 'https://alexjcurry42.github.io';
const UA = 'ProjectPlanetarium-hipsprobe/1 (+https://github.com/AlexJCurry42/Proj1)';

async function get(url, ms = 30000) {
  const res = await fetch(url, { headers: { 'user-agent': UA, origin: ORIGIN }, signal: AbortSignal.timeout(ms), redirect: 'follow' });
  return res;
}
const short = (e) => String(e?.cause?.code || e?.message || e).slice(0, 80);

// --- 1. registries -------------------------------------------------------
const candidates = new Map();   // url -> { title, src }
const add = (url, title, src) => {
  url = String(url || '').trim().replace(/\/+$/, '').replace(/^http:/, 'https:');
  if (/^https:\/\//.test(url) && !candidates.has(url)) candidates.set(url, { title: title || '', src });
};

const HIPSLISTS = [
  'https://skies.esac.esa.int/hipslist',
  'https://irsa.ipac.caltech.edu/data/hips/list',
  'https://casda.csiro.au/hips/hipslist',
  'https://hips.china-vo.org/hipslist',
  'https://data.darts.isas.jaxa.jp/pub/hips/hipslist',
  'https://stpubdata.s3.us-east-1.amazonaws.com/mast/skybackgrounds/hips_list',
  'https://alasky.cds.unistra.fr/hipslist',
  'https://alaskybis.cds.unistra.fr/hipslist'
];
for (const list of HIPSLISTS) {
  try {
    const res = await get(list);
    if (!res.ok) { console.log(`registry ${list}: HTTP ${res.status}`); continue; }
    const text = await res.text();
    const blocks = text.split(/\n\s*\n/);
    let hits = 0;
    for (const b of blocks) {
      if (!b.toLowerCase().includes(KEYWORD)) continue;
      const f = Object.fromEntries(b.split('\n').map((l) => l.match(/^\s*([\w.]+)\s*=\s*(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
      hits++;
      console.log(`  [${new URL(list).host}] ${f.creator_did || f.ID || '?'} | ${f.obs_title || f.obs_collection || ''} | ${f.hips_service_url || ''} | fmt=${f.hips_tile_format || ''} order=${f.hips_order || ''} frame=${f.hips_frame || ''} type=${f.dataproduct_type || ''} date=${f.hips_release_date || ''}`);
      add(f.hips_service_url, f.obs_title || f.obs_collection, new URL(list).host);
    }
    console.log(`registry ${list}: ${blocks.length} entries, ${hits} match "${KEYWORD}"`);
  } catch (e) { console.log(`registry ${list}: ${short(e)}`); }
}

for (const host of ['alasky.cds.unistra.fr', 'alaskybis.cds.unistra.fr']) {
  const url = `https://${host}/MocServer/query?expr=${encodeURIComponent(`(ID=*${KEYWORD}*||obs_title=*${KEYWORD}*)&&hips_service_url*=*`)}&get=record&fmt=json&casesensitive=false&MAXREC=200`;
  try {
    const res = await get(url);
    if (!res.ok) { console.log(`MocServer ${host}: HTTP ${res.status}`); continue; }
    const recs = await res.json();
    console.log(`MocServer ${host}: ${recs.length} records match "${KEYWORD}"`);
    for (const r of recs) {
      const urls = Object.keys(r).filter((k) => /^hips_service_url/.test(k)).map((k) => r[k]);
      console.log(`  [moc] ${r.ID} | ${r.obs_title || ''} | type=${r.dataproduct_type || ''} fmt=${r.hips_tile_format || ''} order=${r.hips_order || ''} | ${urls.join(' , ')}`);
      if (/image/.test(r.dataproduct_type || 'image')) urls.forEach((u) => add(u, r.obs_title, 'moc'));
    }
  } catch (e) { console.log(`MocServer ${host}: ${short(e)}`); }
}
EXTRA.forEach((u) => add(u, '(manual)', 'manual'));

// --- 2. is each candidate actually serving, with CORS? --------------------
console.log(`\n${candidates.size} candidate service URL(s)\n`);
for (const [url, meta] of candidates) {
  let line = `${url}  [${meta.src}] ${meta.title}\n    `;
  try {
    const res = await get(`${url}/properties`, 20000);
    const cors = res.headers.get('access-control-allow-origin');
    if (!res.ok) { console.log(line + `properties HTTP ${res.status}`); continue; }
    const text = await res.text();
    const f = Object.fromEntries(text.split('\n').map((l) => l.match(/^\s*([\w.]+)\s*=\s*(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
    if (!f.hips_order && !f.hips_tile_format) { console.log(line + 'properties is not a HiPS descriptor'); continue; }
    line += `properties ok cors=${cors || 'NONE'} | type=${f.dataproduct_type || '?'} fmt=${f.hips_tile_format || '?'} order=${f.hips_order || '?'} frame=${f.hips_frame || '?'} minorder=${f.hips_order_min || '?'} title="${f.obs_title || ''}" copyright="${(f.obs_copyright || f.obs_ack || '').slice(0, 90)}"`;
    const fmts = (f.hips_tile_format || 'jpeg').split(/\s+/);
    const ext = fmts.includes('jpeg') ? 'jpg' : fmts.includes('png') ? 'png' : fmts.includes('webp') ? 'webp' : null;
    if (!ext) { console.log(line + `\n    no browser tile format (${fmts.join(',')})`); continue; }
    const order = Math.max(Number(f.hips_order_min) || 0, Math.min(3, Number(f.hips_order) || 3));
    const t = await get(`${url}/Norder${order}/Dir0/Npix0.${ext}`, 20000);
    const buf = t.ok ? (await t.arrayBuffer()).byteLength : 0;
    line += `\n    tile Norder${order}/Dir0/Npix0.${ext}: HTTP ${t.status} ${buf}B cors=${t.headers.get('access-control-allow-origin') || 'NONE'}`;
    line += (res.ok && t.ok && cors && t.headers.get('access-control-allow-origin')) ? '   ==> USABLE' : '   ==> not usable';
    console.log(line);
  } catch (e) { console.log(line + `unreachable: ${short(e)}`); }
}
