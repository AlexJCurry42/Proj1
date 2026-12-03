// Universe-map source probe (v119 design). The sandboxed dev environments
// cannot reach most astronomy hosts, so this runs in GitHub Actions
// (universe-probe.yml, manual dispatch) and answers, for every candidate
// source of the 3-D universe map: is it reachable from a GitHub-hosted
// runner without credentials, how many rows does it hold, what are its
// columns, and how big are its files. Read-only: row COUNTs, TOP-3 samples,
// HEAD requests (or a 1-byte ranged GET) for sizes, and the first part of
// directory listings. Nothing is downloaded in bulk and nothing is written.
//
//   ONLY=datalab,heasarc TIMEOUT_MS=60000 node tools/probe-universe.mjs
//
// Groups: datalab heasarc gaia irsa vizier desi surveys local clusters followup round3 round4
//         quasars solar earth sims zenodo

const UA = 'ProjectPlanetarium-universeprobe/1 (+https://github.com/AlexJCurry42/Proj1)';
const ONLY = (process.env.ONLY || '').trim().toLowerCase();
if (!/^[a-z0-9,]*$/.test(ONLY)) { console.error('bad ONLY (letters, digits and commas only)'); process.exit(2); }
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 60000);
if (!(TIMEOUT_MS >= 5000 && TIMEOUT_MS <= 300000)) { console.error('bad TIMEOUT_MS (5000-300000)'); process.exit(2); }
const wanted = ONLY ? new Set(ONLY.split(',').filter(Boolean)) : null;
const want = (g) => !wanted || wanted.has(g);

const BODY_CAP = 2_000_000;     // never read more than this from any response
const SHOW = 900;               // characters of each body echoed to the log

const clean = (s, n = SHOW) => String(s).slice(0, n).replace(/\r/g, '').replace(/\n/g, ' | ');

async function readCapped(res, cap = BODY_CAP) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks = []; let got = 0;
  while (got < cap) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
  }
  try { await reader.cancel(); } catch { /* already closed */ }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, cap).toString('utf8');
}

async function get(url, init = {}, timeout = TIMEOUT_MS) {
  const t0 = Date.now();
  const res = await fetch(url, {
    ...init,
    headers: { 'user-agent': UA, ...(init.headers || {}) },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeout)
  });
  return { res, ms: () => Date.now() - t0 };
}

const why = (e) => String(e?.cause?.code || e?.cause?.message || e?.name || e?.message || e).slice(0, 90);

// ------------------------------------------------------------------ TAP --
async function tap(label, base, query, { show = SHOW, fmt = 'csv' } = {}) {
  const url = `${base}?REQUEST=doQuery&LANG=ADQL&FORMAT=${fmt}&RESPONSEFORMAT=${fmt}&QUERY=${encodeURIComponent(query)}`;
  try {
    const { res, ms } = await get(url);
    const text = await readCapped(res);
    const err = /QUERY_STATUS[^>]*value="ERROR"[^>]*>([\s\S]*?)<\/INFO>/i.exec(text);
    // Some services (HEASARC) refuse CSV: retry as VOTable and flatten
    // its TABLEDATA into CSV-like lines so the rest reads the same.
    if (err && /unsupported format/i.test(err[1]) && fmt !== 'votable') {
      return tap(label, base, query, { show, fmt: fmt === 'csv' ? 'json' : 'votable' });
    }
    let body = text;
    if (fmt === 'votable' && !err) {
      const names = [...text.matchAll(/<FIELD[^>]*name="([^"]+)"/g)].map((m) => m[1]);
      const rows = [...text.matchAll(/<TR>([\s\S]*?)<\/TR>/g)]
        .map((m) => [...m[1].matchAll(/<TD[^>]*>([\s\S]*?)<\/TD>|<TD\/>/g)].map((c) => (c[1] || '').trim().replace(/,/g, ';')).join(','));
      body = rows.length ? [names.join(','), ...rows].join('\n') : `no TABLEDATA rows; raw head: ${text.slice(0, 1500)}`;
    }
    if (fmt === 'json' && !err) {
      // TAP-JSON: { metadata: [{name}], data: [[...]] }
      try {
        const j = JSON.parse(text);
        body = [(j.metadata || []).map((m) => m.name).join(','), ...(j.data || []).map((r) => r.map((v) => String(v).replace(/,/g, ';')).join(','))].join('\n');
      } catch { body = `unparsed: ${text.slice(0, 600)}`; }
    }
    const lines = body.split('\n').filter(Boolean).length;
    console.log(`[${label}] HTTP ${res.status} ${ms()}ms lines=${lines}${err ? ' TAP-ERROR' : ''}${fmt !== 'csv' ? ` (${fmt})` : ''}\n    Q: ${query.slice(0, 220)}\n    ${clean(err ? err[1] : body, show)}`);
    return res.ok && !err ? body : null;
  } catch (e) {
    console.log(`[${label}] UNREACHABLE (${why(e)})\n    Q: ${query.slice(0, 220)}`);
    return null;
  }
}
const csvRows = (text) => (text || '').split('\n').slice(1).map((l) => l.trim()).filter(Boolean);

// ---------------------------------------------------------------- files --
async function size(label, url) {
  for (const method of ['HEAD', 'GET']) {
    try {
      const { res, ms } = await get(url, method === 'GET' ? { headers: { range: 'bytes=0-0' } } : { method: 'HEAD' });
      if (method === 'GET') { try { await res.body?.cancel(); } catch { /* fine */ } }
      if (method === 'HEAD' && (res.status === 405 || res.status === 403 || res.status === 501)) continue;
      const len = res.headers.get('content-length');
      const range = res.headers.get('content-range');
      const total = range && /\/(\d+)$/.exec(range) ? Number(/\/(\d+)$/.exec(range)[1]) : Number(len);
      console.log(`[${label}] ${method} HTTP ${res.status} ${ms()}ms size=${Number.isFinite(total) && total > 0 ? `${total} B (${(total / 1e6).toFixed(2)} MB)` : 'unknown'} ` +
        `type=${res.headers.get('content-type') || '?'} modified=${res.headers.get('last-modified') || '?'} ` +
        `acao=${res.headers.get('access-control-allow-origin') || 'NONE'}\n    ${res.url !== url ? `final ${res.url}` : url}`);
      return;
    } catch (e) {
      if (method === 'GET') console.log(`[${label}] UNREACHABLE (${why(e)})\n    ${url}`);
    }
  }
}

async function listing(label, url, pattern = null, max = 60) {
  try {
    const { res, ms } = await get(url);
    const text = await readCapped(res);
    const hrefs = [...text.matchAll(/href="([^"#?]+)"/gi)].map((m) => m[1])
      .filter((h) => !pattern || pattern.test(h));
    const uniq = [...new Set(hrefs)];
    console.log(`[${label}] HTTP ${res.status} ${ms()}ms ${text.length} B, ${uniq.length} links${pattern ? ` matching ${pattern}` : ''}\n    ${url}\n    ` +
      (uniq.length ? uniq.slice(0, max).join('  ') : clean(text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), 500)));
    // Sizes printed beside the links in Apache/nginx indexes.
    const sized = [...text.matchAll(/href="([^"]+)"[^\n]*?(\d+(?:\.\d+)?[KMG])\s*(?:<|\n|$)/g)]
      .filter((m) => !pattern || pattern.test(m[1])).slice(0, max).map((m) => `${m[1]}=${m[2]}`);
    if (sized.length) console.log(`    sizes: ${sized.join('  ')}`);
    return text;
  } catch (e) {
    console.log(`[${label}] UNREACHABLE (${why(e)})\n    ${url}`);
    return null;
  }
}

async function json(label, url, pick = (j) => j, init = {}) {
  try {
    const { res, ms } = await get(url, init);
    const text = await readCapped(res);
    let out;
    try { out = JSON.stringify(pick(JSON.parse(text))); } catch (e) { out = `not JSON: ${clean(text.replace(/<[^>]+>/g, " ").replace(/[ \t]+/g, " "), 1700)}`; }
    console.log(`[${label}] HTTP ${res.status} ${ms()}ms\n    ${url.slice(0, 200)}\n    ${clean(out, 1800)}`);
  } catch (e) {
    console.log(`[${label}] UNREACHABLE (${why(e)})\n    ${url.slice(0, 200)}`);
  }
}

const section = (name) => console.log(`\n==================== ${name} ====================`);

// ============================================================ the probes ==
const DATALAB = 'https://datalab.noirlab.edu/tap/sync';
const HEASARC = 'https://heasarc.gsfc.nasa.gov/xamin/vo/tap/sync';
const GAIA = 'https://gea.esac.esa.int/tap-server/tap/sync';
const IRSA = 'https://irsa.ipac.caltech.edu/TAP/sync';
const VIZIER = ['https://tapvizier.cds.unistra.fr/TAPVizieR/tap/sync', 'https://tapvizier.cfa.harvard.edu/TAPVizieR/tap/sync'];

const groups = {
  async datalab() {
    section('NOIRLab Astro Data Lab TAP (DESI, SDSS, Gaia mirror)');
    await tap('datalab schemas', DATALAB, 'SELECT schema_name FROM TAP_SCHEMA.schemas', { show: 2500 });
    await tap('datalab desi tables', DATALAB, "SELECT table_name FROM TAP_SCHEMA.tables WHERE schema_name LIKE 'desi%'", { show: 2500 });
    await tap('desi_dr1.zpix columns', DATALAB, "SELECT column_name, datatype FROM TAP_SCHEMA.columns WHERE table_name = 'desi_dr1.zpix'", { show: 4000 });
    await tap('desi_dr1.zpix good by spectype', DATALAB,
      "SELECT spectype, COUNT(*) AS n FROM desi_dr1.zpix WHERE zwarn = 0 AND z BETWEEN 0.001 AND 3.5 GROUP BY spectype");
    await tap('desi_dr1.zpix good PRIMARY by spectype', DATALAB,
      "SELECT spectype, COUNT(*) AS n FROM desi_dr1.zpix WHERE zwarn = 0 AND zcat_primary = 1 AND z BETWEEN 0.001 AND 3.5 GROUP BY spectype");
    await tap('desi_dr1.zpix good PRIMARY (bool literal)', DATALAB,
      "SELECT spectype, COUNT(*) AS n FROM desi_dr1.zpix WHERE zwarn = 0 AND zcat_primary = 'true' AND z BETWEEN 0.001 AND 3.5 GROUP BY spectype");
    await tap('desi_dr1.zpix rows total', DATALAB, 'SELECT COUNT(*) AS n FROM desi_dr1.zpix');
    await tap('desi_dr1.zpix z<0.15 galaxies (local web)', DATALAB,
      "SELECT COUNT(*) AS n FROM desi_dr1.zpix WHERE zwarn = 0 AND spectype = 'GALAXY' AND z BETWEEN 0.001 AND 0.15");
    await tap('desi_dr1.zpix sample', DATALAB, 'SELECT TOP 3 * FROM desi_dr1.zpix', { show: 2000 });
    await tap('datalab desi dr2 tables?', DATALAB, "SELECT table_name FROM TAP_SCHEMA.tables WHERE table_name LIKE '%dr2%' AND schema_name LIKE 'desi%'");
    await tap('datalab sdss tables', DATALAB, "SELECT table_name FROM TAP_SCHEMA.tables WHERE schema_name LIKE 'sdss%'", { show: 2500 });
    await tap('sdss_dr17.specobj columns', DATALAB, "SELECT column_name FROM TAP_SCHEMA.columns WHERE table_name = 'sdss_dr17.specobj'", { show: 3000 });
    await tap('sdss_dr17.specobj good by class', DATALAB,
      "SELECT class, COUNT(*) AS n FROM sdss_dr17.specobj WHERE zwarning = 0 AND z BETWEEN 0.001 AND 7 GROUP BY class");
    await tap('sdss_dr17.specobj good PRIMARY by class', DATALAB,
      "SELECT class, COUNT(*) AS n FROM sdss_dr17.specobj WHERE zwarning = 0 AND sciroprimary = 1 AND z BETWEEN 0.001 AND 7 GROUP BY class");
    await tap('datalab other redshift tables', DATALAB,
      "SELECT schema_name, table_name FROM TAP_SCHEMA.tables WHERE table_name LIKE '%2mrs%' OR table_name LIKE '%6df%' OR table_name LIKE '%2df%' OR table_name LIKE '%gama%' OR table_name LIKE '%hipparcos%' OR table_name LIKE '%gcns%' OR table_name LIKE '%milliquas%'", { show: 2000 });
  },

  async heasarc() {
    section('HEASARC TAP (clusters, quasars, redshift surveys)');
    const pats = ['abell', 'mcxc', 'psz', 'planck', 'actpol', 'act_', 'actdr', 'spt', 'erass', 'erosita', 'redmap', '2mrs', 'twomassrs', 'zcat', '6df', 'sixdf', '2df', 'milliquas', 'lvg', 'ungc', 'nearbygal', 'hipparc', 'gaia', 'cosmicfl', 'whl', 'wen'];
    const where = pats.map((p) => `table_name LIKE '%${p}%'`).join(' OR ');
    const text = await tap('heasarc table discovery', HEASARC, `SELECT table_name, description FROM TAP_SCHEMA.tables WHERE ${where}`, { show: 6000 });
    const names = csvRows(text).map((l) => l.split(',')[0].replace(/"/g, '').trim()).filter((n) => /^[a-z0-9_.]+$/i.test(n));
    const interesting = names.filter((n) => /abell|mcxc|psz|plancksz|act|spt|erass|erosita|redmap|2mrs|zcat|6df|sixdf|milliquas|whl/i.test(n)).slice(0, 30);
    for (const n of interesting) {
      await tap(`heasarc COUNT ${n}`, HEASARC, `SELECT COUNT(*) AS n FROM ${n}`);
      await tap(`heasarc TOP2 ${n}`, HEASARC, `SELECT TOP 2 * FROM ${n}`, { show: 1400 });
    }
  },

  async gaia() {
    section('ESA Gaia archive TAP (GCNS, Hipparcos, DR3/DR4)');
    await tap('gaia schemas', GAIA, 'SELECT schema_name FROM tap_schema.schemas', { show: 3000 });
    await tap('gaia dr4 tables?', GAIA, "SELECT TOP 40 table_name FROM tap_schema.tables WHERE schema_name LIKE '%dr4%'", { show: 2000 });
    await tap('gaia external nearby/hipparcos/distance tables', GAIA,
      "SELECT table_name FROM tap_schema.tables WHERE table_name LIKE '%gcns%' OR table_name LIKE '%hipparcos%' OR table_name LIKE '%distance%'", { show: 2000 });
    await tap('GCNS count', GAIA, 'SELECT COUNT(*) AS n FROM external.gaiaedr3_gcns_main_1');
    await tap('GCNS sample', GAIA, 'SELECT TOP 3 * FROM external.gaiaedr3_gcns_main_1', { show: 1800 });
    await tap('Hipparcos new reduction count', GAIA, 'SELECT COUNT(*) AS n FROM public.hipparcos_newreduction');
    await tap('Hipparcos sample', GAIA, 'SELECT TOP 3 * FROM public.hipparcos_newreduction', { show: 1200 });
    await tap('DR3 good-parallax within 3 kpc in a 1/1000 random_index slice', GAIA,
      'SELECT COUNT(*) AS n FROM gaiadr3.gaia_source WHERE random_index < 1811709 AND parallax_over_error > 10 AND parallax > 0.3333');
    await tap('DR3 good-parallax within 3 kpc, G<12, 1/1000 slice', GAIA,
      'SELECT COUNT(*) AS n FROM gaiadr3.gaia_source WHERE random_index < 1811709 AND parallax_over_error > 10 AND parallax > 0.3333 AND phot_g_mean_mag < 12');
    await listing('Gaia DR4 page', 'https://www.cosmos.esa.int/web/gaia/data-release-4', /dr4|release|archive/i, 30);
  },

  async irsa() {
    section('IRSA TAP and files (2MRS, Planck SZ, Gaia mirror)');
    await tap('irsa table discovery', IRSA,
      "SELECT table_name, description FROM TAP_SCHEMA.tables WHERE table_name LIKE '%2mrs%' OR table_name LIKE '%xsc%' OR table_name LIKE '%planck%' OR table_name LIKE '%sz%' OR table_name LIKE '%gcns%' OR table_name LIKE '%hipparcos%'", { show: 4000 });
    await listing('Planck PR2 catalogue dir', 'https://irsa.ipac.caltech.edu/data/Planck/release_2/catalogs/', /SZ/i);
    await size('Planck PSZ2 union', 'https://irsa.ipac.caltech.edu/data/Planck/release_2/catalogs/HFI_PCCS_SZ-union_R2.08.fits.gz');
  },

  async vizier() {
    section('VizieR (status only: the pipeline must not depend on it alone)');
    for (const base of VIZIER) {
      await tap(`2MRS count @${new URL(base).host}`, base, 'SELECT COUNT(*) AS n FROM "J/ApJS/199/26/table3"');
      await tap(`CF4 count @${new URL(base).host}`, base, 'SELECT COUNT(*) AS n FROM "J/ApJ/944/94/table2"');
    }
    await listing('CDS ftp CF4', 'https://cdsarc.cds.unistra.fr/ftp/J/ApJ/944/94/');
    await listing('CDS ftp 2MRS', 'https://cdsarc.cds.unistra.fr/ftp/J/ApJS/199/26/');
    await listing('CDS ftp GCNS', 'https://cdsarc.cds.unistra.fr/ftp/J/A+A/649/A6/');
  },

  async desi() {
    section('DESI public data server');
    await listing('DESI public root', 'https://data.desi.lbl.gov/public/');
    await listing('DESI DR1 root', 'https://data.desi.lbl.gov/public/dr1/');
    await listing('DESI DR1 zcatalog v1', 'https://data.desi.lbl.gov/public/dr1/spectro/redux/iron/zcatalog/v1/');
    await size('DESI DR1 zall-pix', 'https://data.desi.lbl.gov/public/dr1/spectro/redux/iron/zcatalog/v1/zall-pix-iron.fits');
    await listing('DESI DR1 LSS', 'https://data.desi.lbl.gov/public/dr1/survey/catalogs/dr1/LSS/iron/LSScats/');
    await listing('DESI DR1 catalogs dir', 'https://data.desi.lbl.gov/public/dr1/survey/catalogs/dr1/');
    await listing('DESI DR1 VACs', 'https://data.desi.lbl.gov/public/dr1/vac/dr1/');
    await listing('DESI DR1 mocks?', 'https://data.desi.lbl.gov/public/dr1/survey/catalogs/dr1/mocks/');
    await listing('DESI DR2?', 'https://data.desi.lbl.gov/public/dr2/');
  },

  async surveys() {
    section('Other redshift surveys (SDSS, 2MRS, 6dFGS, 2dFGRS, CF4/EDD)');
    await size('SDSS DR17 specObj', 'https://data.sdss.org/sas/dr17/sdss/spectro/redux/specObj-dr17.fits');
    await size('SDSS DR16Q', 'https://data.sdss.org/sas/dr16/eboss/qso/DR16Q/DR16Q_v4.fits');
    await listing('2MRS home', 'http://tdc-www.harvard.edu/2mrs/');
    await size('2MRS v240 tarball (http)', 'http://tdc-www.harvard.edu/2mrs/2mrs_v240.tgz');
    await size('2MRS v240 tarball (https)', 'https://tdc-www.harvard.edu/2mrs/2mrs_v240.tgz');
    await listing('6dFGS download page', 'http://www-wfau.roe.ac.uk/6dFGS/download.html');
    await size('6dFGS zDR3 table', 'http://www-wfau.roe.ac.uk/6dFGS/6dFGSzDR3.txt.gz');
    await listing('2dFGRS public data', 'http://www.2dfgrs.net/Public/Data/');
    await listing('EDD home', 'https://edd.ifa.hawaii.edu/', /cf4|cosmicflows|dfirst|get|table|csv|download/i);
    await listing('EDD CF4 page', 'https://edd.ifa.hawaii.edu/dfirst.php', null, 80);
    await listing('GAMA DR4', 'https://www.gama-survey.org/dr4/');
  },

  async local() {
    section('Local Group / Local Volume');
    await size('McConnachie NearbyGalaxies.dat (astrosci.ca)', 'https://www.astrosci.ca/users/alan/Nearby_Dwarf_Database_files/NearbyGalaxies.dat');
    await size('McConnachie NearbyGalaxies.dat (uvic)', 'https://www.astro.uvic.ca/~alan/Nearby_Dwarf_Database_files/NearbyGalaxies.dat');
    await json('LVDB repo', 'https://api.github.com/repos/apace7/local_volume_database',
      (j) => ({ license: j.license?.spdx_id, pushed: j.pushed_at, size_kb: j.size, branch: j.default_branch, desc: j.description }));
    await json('LVDB latest release', 'https://api.github.com/repos/apace7/local_volume_database/releases?per_page=3',
      (j) => j.map((r) => ({ tag: r.tag_name, date: r.published_at, assets: r.assets.map((a) => `${a.name}:${a.size}`) })));
    await json('LVDB data dir', 'https://api.github.com/repos/apace7/local_volume_database/contents/data',
      (j) => Array.isArray(j) ? j.map((f) => `${f.name}:${f.size}`) : j);
    await listing('UNGC / LVG database', 'https://www.sao.ru/lv/lvgdb/', null, 60);
    await listing('LVG database tables', 'https://www.sao.ru/lv/lvgdb/tables.php', null, 60);
  },

  async clusters() {
    section('Galaxy clusters');
    await listing('eRASS1 Bulbul dir', 'https://erosita.mpe.mpg.de/dr1/AllSkySurveyData_dr1/Catalogues_dr1/BulbulE_DR1/');
    await listing('eRASS1 Liu superclusters dir', 'https://erosita.mpe.mpg.de/dr1/AllSkySurveyData_dr1/Catalogues_dr1/LiuA_DR1/');
    await listing('ACT suborbital dir', 'https://lambda.gsfc.nasa.gov/data/suborbital/ACT/', null, 80);
    await size('ACT DR5 clusters', 'https://lambda.gsfc.nasa.gov/data/suborbital/ACT/ACT_dr5/DR5_cluster-catalog_v1.1.fits');
    await listing('ACT DR6 dir', 'https://lambda.gsfc.nasa.gov/data/act/', null, 80);
    await listing('SPT public data', 'https://pole.uchicago.edu/public/data/', null, 80);
    await size('SPT-SZ 2500d (Bocquet19)', 'https://pole.uchicago.edu/public/data/sptsz-clusters/2500d_cluster_sample_Bocquet19.fits');
    await listing('redMaPPer dir', 'http://risa.stanford.edu/redmapper/');
    await size('redMaPPer DR8 v6.3', 'http://risa.stanford.edu/redmapper/redmapper_dr8_public_v6.3_catalog.fits.gz');
  },

  async quasars() {
    section('Quasars (Milliquas host)');
    await listing('Milliquas home', 'https://quasars.org/milliquas.htm', /milliquas|\.zip|\.fits|\.txt/i);
  },

  async solar() {
    section('Solar System: small bodies, spacecraft');
    await json('JPL SBDB asteroids H<15 (count+sample)', 'https://ssd-api.jpl.nasa.gov/sbdb_query.api?fields=spkid,full_name,a,e,i,om,w,ma,epoch,H&sb-kind=a&sb-cdata=' +
      encodeURIComponent('{"AND":["H|LT|15"]}') + '&limit=3', (j) => ({ count: j.count, fields: j.fields, data: j.data, sig: j.signature }));
    await json('JPL SBDB all numbered asteroids (count)', 'https://ssd-api.jpl.nasa.gov/sbdb_query.api?fields=spkid&sb-kind=a&sb-ns=n&limit=1', (j) => ({ count: j.count }));
    await json('JPL SBDB TNOs (count+sample)', 'https://ssd-api.jpl.nasa.gov/sbdb_query.api?fields=full_name,a,e,i,om,w,ma,epoch,H&sb-class=TNO&limit=2', (j) => ({ count: j.count, data: j.data }));
    await size('MPCORB.DAT.gz', 'https://minorplanetcenter.net/iau/MPCORB/MPCORB.DAT.gz');
    await json('Horizons Voyager 1 geocentric vector', 'https://ssd.jpl.nasa.gov/api/horizons.api?format=json&COMMAND=%27-31%27&EPHEM_TYPE=VECTORS&CENTER=%27500@399%27&START_TIME=%272026-12-01%27&STOP_TIME=%272026-12-02%27&STEP_SIZE=%271d%27&VEC_TABLE=%272%27&OUT_UNITS=%27AU-D%27&REF_PLANE=%27FRAME%27',
      (j) => (j.result || '').split('$$SOE')[1]?.split('$$EOE')[0]?.slice(0, 400) || (j.result || j.error || '').slice(0, 300));
  },

  async earth() {
    section('Earth imagery');
    await size('Blue Marble NG Aug 2004 5400x2700', 'https://eoimages.gsfc.nasa.gov/images/imagerecords/74000/74042/world.200408.3x5400x2700.jpg');
    await size('Blue Marble NG Aug 2004 21600 (A1 tile)', 'https://eoimages.gsfc.nasa.gov/images/imagerecords/74000/74042/world.200408.3x21600x21600.A1.jpg');
    await listing('Visible Earth BMNG record', 'https://visibleearth.nasa.gov/images/74042/august-blue-marble-next-generation-w-topography-and-bathymetry', /jpg|png|tif/i);
  },

  async sims() {
    section('Simulations and reconstructions');
    // Public keys are published by the project for anonymous read access;
    // print only the STRUCTURE, never the values.
    await json('Manticore public key index (structure only)', 'https://manticore.web.data-2-osu.iap.fr/public-keys.json',
      (j) => (Array.isArray(j) ? j : Object.values(j)).slice(0, 6).map((k) => (k && typeof k === 'object' ? Object.keys(k) : typeof k)));
    await listing('Manticore portal', 'https://cosmictwin.org/', null, 60);
    await listing('Manticore data access page', 'https://digitaltwin.fysik.su.se/data-access.html', null, 60);
    await listing('Aquila consortium data', 'https://www.aquila-consortium.org/data/', null, 60);
    await listing('Uchuu', 'https://skiesanduniverses.org/Simulations/Uchuu/', null, 80);
    await listing('AbacusSummit data access', 'https://abacussummit.readthedocs.io/en/latest/data-access.html', /http|globus|nersc|olcf/i, 40);
    await listing('CLUES', 'https://www.clues-project.org/', null, 40);
    await json('PyPI camb', 'https://pypi.org/pypi/camb/json', (j) => ({ v: j.info.version, files: j.urls.map((u) => `${u.filename}:${u.size}`).slice(0, 4) }));
  },

  // Second round: follow-ups on what the first round found.
  async followup() {
    section('Follow-ups: DESI mocks, groups, voids, footprint');
    await listing('DESI cosmosim', 'https://data.desi.lbl.gov/public/cosmosim/', null, 80);
    await listing('DESI DR1 mocks/AbacusSummit', 'https://data.desi.lbl.gov/public/dr1/survey/catalogs/dr1/mocks/AbacusSummit/', null, 80);
    await listing('DESI DR1 mocks/EZmock', 'https://data.desi.lbl.gov/public/dr1/survey/catalogs/dr1/mocks/EZmock/', null, 80);
    await json('DESI DR1 mocks README (text)', 'https://data.desi.lbl.gov/public/dr1/survey/catalogs/dr1/mocks/README.md', (j) => j);
    await listing('DESI DR1 VAC bgs-groups', 'https://data.desi.lbl.gov/public/dr1/vac/dr1/bgs-groups/', null, 60);
    await listing('DESI DR1 VAC gfinder', 'https://data.desi.lbl.gov/public/dr1/vac/dr1/gfinder/', null, 60);
    await listing('DESI DR1 VAC desivast', 'https://data.desi.lbl.gov/public/dr1/vac/dr1/desivast/', null, 60);
    await listing('DESI DR1 LSS v1.5', 'https://data.desi.lbl.gov/public/dr1/survey/catalogs/dr1/LSS/iron/LSScats/v1.5/', null, 120);
    await listing('DESI DR1 QSO catalog dir', 'https://data.desi.lbl.gov/public/dr1/survey/catalogs/dr1/QSO/', null, 60);
    await json('DESI DR1 LICENSE (text)', 'https://data.desi.lbl.gov/public/dr1/LICENSE.md', (j) => j);
    section('Follow-ups: clusters');
    await listing('ACT DR6 cluster get page', 'https://lambda.gsfc.nasa.gov/product/act/actadv_dr6_szcluster_catalog_get.html', /\.fits|\.tgz|\.txt|\.sh/i, 40);
    await size('ACT DR6 clusters (guess 1)', 'https://lambda.gsfc.nasa.gov/data/act/ACT_dr6/DR6_cluster-catalog_v1.0.fits');
    await size('ACT DR6 clusters (guess 2)', 'https://lambda.gsfc.nasa.gov/data/suborbital/ACT/ACT_dr6/DR6_cluster-catalog_v1.0.fits');
    await listing('SPT-3G clusters', 'https://pole.uchicago.edu/public/data/spt3g-clusters/', null, 40);
    await listing('SPTpol 500d clusters', 'https://pole.uchicago.edu/public/data/sptpol_500d_clusters/', null, 40);
    await listing('SPT+Planck clusters', 'https://pole.uchicago.edu/public/data/sptplanck_cluster/', null, 40);
    await listing('SPT-3G deep clusters', 'https://pole.uchicago.edu/public/data/spt3g_deep_cluster_sample/', null, 40);
    await listing('eROSITA DR1 root (terms)', 'https://erosita.mpe.mpg.de/dr1/', /licen|term|ack|cite|policy/i, 40);
    section('Follow-ups: catalogue mirrors and readmes');
    for (const u of ['https://cdsarc.cds.unistra.fr/ftp/cats/J/ApJ/944/94/', 'https://cdsarc.u-strasbg.fr/ftp/J/ApJ/944/94/',
      'https://cdsarc.cds.unistra.fr/viz-bin/cat/J/ApJ/944/94', 'https://vizier.cfa.harvard.edu/ftp/cats/J/ApJ/944/94/']) {
      await listing(`CF4 mirror ${new URL(u).host}`, u, /table|ReadMe|\.dat|\.gz|\.fits/i, 30);
    }
    await json('Milliquas ReadMe (text head)', 'https://quasars.org/Milliquas-ReadMe.txt', (j) => j);
    await size('Milliquas FITS zip', 'https://quasars.org/milliquas.fits.zip');
    await json('2MRS readme (text head)', 'http://tdc-www.harvard.edu/2mrs/2mrs_readme.html', (j) => j);
    await json('6dFGS intro (text head)', 'http://www-wfau.roe.ac.uk/6dFGS/intro.html', (j) => j);
    await listing('2dFGRS root', 'http://www.2dfgrs.net/', null, 60);
    await listing('2dFGRS public', 'http://www.2dfgrs.net/Public/', null, 60);
    section('Follow-ups: Manticore, Uchuu, Earth imagery');
    await size('Manticore-Local clusters CSV', 'https://digitaltwin.fysik.su.se/downloads/manticore-local-clusters.csv');
    await json('Manticore-Local clusters CSV (head)', 'https://digitaltwin.fysik.su.se/downloads/manticore-local-clusters.csv', (j) => j);
    await size('Manticore posterior cluster catalogue h5', 'https://digitaltwin.fysik.su.se/downloads/manticore_local_posterior_associations/manticore_local_posterior_cluster_catalog.h5');
    await json('Manticore association README (text head)', 'https://digitaltwin.fysik.su.se/downloads/manticore_local_posterior_associations/README.md', (j) => j);
    await listing('Manticore voids portal', 'https://voids.cosmictwin.org/', null, 40);
    await json('Manticore data-access terms (text)', 'https://digitaltwin.fysik.su.se/data-access.html', (j) => j);
    await listing('Uchuu public data access', 'https://skiesanduniverses.org/Simulations/Uchuu/PublicDataAccess/', /http|\.h5|\.hdf|\.fits|\.tar|\.gz|data/i, 60);
    await listing('Uchuu SDSS mocks', 'https://skiesanduniverses.org/Products/MockCatalogues/SDSS/', /http|\.h5|\.hdf|\.fits|\.tar|\.gz|data/i, 60);
    await json('Commons: NASA whole-world mosaic', 'https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url|size|extmetadata&titles=' +
      encodeURIComponent('File:Whole world - land and oceans 12000.jpg|File:Land ocean ice 8192.png|File:Blue Marble 2002.png'),
      (j) => Object.values(j.query?.pages || {}).map((p) => ({ t: p.title, url: p.imageinfo?.[0]?.url, w: p.imageinfo?.[0]?.width, h: p.imageinfo?.[0]?.height, bytes: p.imageinfo?.[0]?.size, lic: p.imageinfo?.[0]?.extmetadata?.LicenseShortName?.value, credit: String(p.imageinfo?.[0]?.extmetadata?.Credit?.value || '').slice(0, 120) })));
    await listing('Visible Earth BMNG (world links)', 'https://visibleearth.nasa.gov/images/74042/august-blue-marble-next-generation-w-topography-and-bathymetry', /world/i, 40);
    await size('NASA science assets BMNG (guess)', 'https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/74000/74042/world.200408.3x5400x2700.jpg');
    section('Follow-ups: Gaia (single queries, spaced)');
    await tap('GCNS count', GAIA, 'SELECT COUNT(*) AS n FROM external.gaiaedr3_gcns_main_1');
    await new Promise((r) => setTimeout(r, 5000));
    await tap('gaia dr4 tables?', GAIA, "SELECT TOP 40 schema_name, table_name FROM tap_schema.tables WHERE schema_name LIKE '%dr4%'", { show: 2000 });
    await new Promise((r) => setTimeout(r, 5000));
    await tap('Hipparcos new reduction count', GAIA, 'SELECT COUNT(*) AS n FROM public.hipparcos_newreduction');
    await tap('IRSA Gaia DR3 parallax<10%, d<3kpc in 1/1000 random_index slice', IRSA,
      'SELECT COUNT(*) AS n FROM gaia_dr3_source WHERE random_index < 1811709 AND parallax_over_error > 10 AND parallax > 0.3333');
    await listing('Zenodo 6244866 (SDSS-IV cosmic web catalog)', 'https://zenodo.org/records/6244866', /arxiv|doi|\.fits|\.csv/i, 20);
  },

  // Third round: what rounds one and two left open.
  async round3() {
    section('Round 3: IRSA Gaia (the ESA archive queue was full), NED');
    await tap('IRSA Gaia DR3 within 100 pc, parallax/error>10 (GCNS-like)', IRSA,
      'SELECT COUNT(*) AS n FROM gaia_dr3_source WHERE parallax > 10 AND parallax_over_error > 10');
    await tap('IRSA Gaia DR3 within 100 pc, any quality', IRSA, 'SELECT COUNT(*) AS n FROM gaia_dr3_source WHERE parallax > 10');
    await tap('IRSA table discovery (hipparcos/tycho/gcns)', IRSA,
      "SELECT table_name, description FROM TAP_SCHEMA.tables WHERE table_name LIKE '%hip%' OR table_name LIKE '%tycho%' OR table_name LIKE '%nearby%'", { show: 2500 });
    await tap('NED TAP tables', 'https://ned.ipac.caltech.edu/tap/sync', 'SELECT table_name, description FROM TAP_SCHEMA.tables', { show: 2500 });
    section('Round 3: HEASARC with TAP-JSON');
    const pats = ['abell', 'mcxc', 'psz', 'planck', 'act', 'spt', 'erass', 'erosita', 'redmap', '2mrs', 'zcat', '6df', 'milliquas', 'hip', 'whl', 'rosgal', 'cluster'];
    const text = await tap('heasarc discovery', HEASARC,
      `SELECT table_name, description FROM TAP_SCHEMA.tables WHERE ${pats.map((p) => `LOWER(table_name) LIKE '%${p}%'`).join(' OR ')}`, { show: 7000 });
    const names = csvRows(text).map((l) => l.split(',')[0].trim()).filter((n) => /^[a-z0-9_.]+$/i.test(n));
    for (const n of names.filter((x) => /abell|mcxc|plancksz|psz2|act|spt|erass|redmap|2mrs|zcat|sixdf|6df|milliquas|hipnewc|whl/i.test(x)).slice(0, 24)) {
      await tap(`heasarc COUNT ${n}`, HEASARC, `SELECT COUNT(*) AS n FROM ${n}`);
      await tap(`heasarc TOP1 ${n}`, HEASARC, `SELECT TOP 1 * FROM ${n}`, { show: 1500 });
    }
    section('Round 3: listings');
    await listing('ACT DR6 get page (all links)', 'https://lambda.gsfc.nasa.gov/product/act/actadv_dr6_szcluster_catalog_get.html', /data|fits|download/i, 40);
    await listing('DESI cosmosim AbacusSummit', 'https://data.desi.lbl.gov/public/cosmosim/AbacusSummit/', null, 60);
    await listing('DESI DR1 bgs-groups v1.0', 'https://data.desi.lbl.gov/public/dr1/vac/dr1/bgs-groups/v1.0/', null, 40);
    await listing('DESI DR1 desivast v1.0', 'https://data.desi.lbl.gov/public/dr1/vac/dr1/desivast/v1.0/', null, 40);
    await listing('DESI DR1 gfinder v1.0', 'https://data.desi.lbl.gov/public/dr1/vac/dr1/gfinder/v1.0/', null, 40);
    await listing('DESI DR1 LSS hpmaps', 'https://data.desi.lbl.gov/public/dr1/survey/catalogs/dr1/LSS/iron/LSScats/v1.5/hpmaps/', null, 40);
    await listing('DESI DR1 AbacusSummit dark mocks', 'https://data.desi.lbl.gov/public/dr1/survey/catalogs/dr1/mocks/AbacusSummit/dark/', null, 40);
    await json('eROSITA DR1 acknowledgement (text)', 'https://erosita.mpe.mpg.de/dr1/AllSkySurveyData_dr1/acknowledgement.html', (j) => j);
    await listing('Manticore voids download', 'https://voids.cosmictwin.org/Download/', /\.csv|\.fits|\.h5|\.txt|\.zip|download/i, 30);
    await listing('Uchuu big data portal', 'https://uchuubigdata.cesga.es/', null, 40);
    await size('SPT-3G deep joint catalogue', 'https://pole.uchicago.edu/public/data/spt3g_deep_cluster_sample/SPT3G_pol_Deep_joint_catalog.fits');
    await size('SPT+Planck (Salvati 2021)', 'https://pole.uchicago.edu/public/data/sptplanck_cluster/Planck_NEWcosmo_catalog_Salvati2021.fits');
    await size('Zenodo SDSS-IV DirSCMS filaments (fits)', 'https://zenodo.org/records/6244866/files/Cosmic_filaments_2D_DirSCMS_new1.fits');
    await size('Commons NASA whole-world 24000x12000', 'https://upload.wikimedia.org/wikipedia/commons/8/8f/Whole_world_-_land_and_oceans_12000.jpg');
    await size('LVDB comb_all.csv v1.1.3', 'https://github.com/apace7/local_volume_database/releases/download/v1.1.3/comb_all.csv');
    await json('LVDB comb_all.csv head', 'https://raw.githubusercontent.com/apace7/local_volume_database/main/data/dwarf_local_field.csv', (j) => j);
    await size('EDD (TLS chain check, plain http)', 'http://edd.ifa.hawaii.edu/');
  },

  // Fourth round: light re-checks (Data Lab was timing out, HEASARC needs
  // VOTable, ESA Gaia queue was full) and DESI file sizes for a TAP-free path.
  async round4() {
    section('Round 4: Data Lab, light queries only');
    await tap('datalab desi_dr1 tables', DATALAB, "SELECT table_name FROM TAP_SCHEMA.tables WHERE schema_name = 'desi_dr1'", { show: 2000 });
    await tap('desi_dr1.zpix sample', DATALAB, 'SELECT TOP 2 * FROM desi_dr1.zpix', { show: 2500 });
    await tap('desi_dr1.zpix good, 1% random_id band', DATALAB,
      "SELECT COUNT(*) AS n FROM desi_dr1.zpix WHERE zwarn = 0 AND spectype IN ('GALAXY','QSO') AND z BETWEEN 0.001 AND 3.5 AND random_id < 1.0");
    await tap('desi_dr1.zpix good PRIMARY, 1% band', DATALAB,
      "SELECT COUNT(*) AS n FROM desi_dr1.zpix WHERE zwarn = 0 AND zcat_primary = 1 AND spectype IN ('GALAXY','QSO') AND z BETWEEN 0.001 AND 3.5 AND random_id < 1.0");
    await tap('datalab sdss/gaia/other schemas', DATALAB, 'SELECT schema_name FROM TAP_SCHEMA.schemas', { show: 2500 });
    section('Round 4: HEASARC via VOTable');
    for (const t of ['mcxc', 'abell', 'milliquas', 'plancksz2', 'actpolsz', 'spt2500d', 'erass1cl', 'hipnewcat', 'twomassrsc', 'zcat', 'redmapper']) {
      await tap(`heasarc COUNT ${t}`, HEASARC, `SELECT COUNT(*) AS n FROM ${t}`);
    }
    await tap('heasarc TOP1 mcxc', HEASARC, 'SELECT TOP 1 * FROM mcxc', { show: 1500 });
    await tap('heasarc tables sample', HEASARC, "SELECT TOP 40 table_name FROM TAP_SCHEMA.tables WHERE table_name LIKE '%clus%' OR table_name LIKE '%sz%' OR table_name LIKE '%hip%'", { show: 2500 });
    section('Round 4: DESI files for a TAP-free path');
    const LSS = 'https://data.desi.lbl.gov/public/dr1/survey/catalogs/dr1/LSS/iron/LSScats/v1.5/';
    for (const f of ['BGS_ANY_full.dat.fits', 'BGS_BRIGHT_NGC_clustering.dat.fits', 'LRG_full.dat.fits', 'ELG_LOPnotqso_full.dat.fits', 'QSO_full.dat.fits']) await size(`LSS ${f}`, LSS + f);
    const Z = 'https://data.desi.lbl.gov/public/dr1/spectro/redux/iron/zcatalog/v1/';
    for (const f of ['zpix-main-bright.fits', 'zpix-main-dark.fits', 'zpix-main-backup.fits', 'zpix-sv3-bright.fits']) await size(`zcat ${f}`, Z + f);
    await size('DESI bgs-groups', 'https://data.desi.lbl.gov/public/dr1/vac/dr1/bgs-groups/v1.0/bgs-groups-dr1-v1.0.fits');
    await size('DESIVAST VoidFinder NGC', 'https://data.desi.lbl.gov/public/dr1/vac/dr1/desivast/v1.0/DESIVAST_BGS_VOLLIM_VoidFinder_NGC.fits');
    section('Round 4: ESA Gaia archive retry');
    await tap('GCNS count', GAIA, 'SELECT COUNT(*) AS n FROM external.gaiaedr3_gcns_main_1');
    await tap('gaia dr4 schema?', GAIA, "SELECT TOP 20 schema_name, table_name FROM tap_schema.tables WHERE schema_name LIKE '%dr4%'", { show: 2000 });
  },

  async zenodo() {
    section('Zenodo records (published reconstructions, filament catalogues, simulations)');
    const qs = ['"Cosmicflows-4" density', 'manticore local', 'cosmic web filament catalogue SDSS', 'DESI filaments', 'constrained simulation local universe', '2M++ BORG density', 'SIBELIUS', 'Local Volume Database'];
    for (const q of qs) {
      await json(`zenodo q=${q}`, `https://zenodo.org/api/records?q=${encodeURIComponent(q)}&size=5&sort=bestmatch`,
        (j) => (j.hits?.hits || []).map((h) => ({ id: h.id, t: h.metadata?.title?.slice(0, 90), lic: h.metadata?.license?.id, files: (h.files || []).slice(0, 4).map((f) => `${f.key}:${f.size}`) })));
    }
  }
};

for (const [name, fn] of Object.entries(groups)) {
  if (want(name)) await fn();
}
console.log('\nprobe-universe: done');
