"""`web_real.py --probe`: print what each source actually serves today.

Run it on the dev runner whenever a source changes or misbehaves. It reads
headers, a few rows and a timed slice of each catalogue, and prints them; it
writes nothing. The source modules' column lists and row-count gates were
written from this output.
"""

from __future__ import annotations

import gzip
import io
import tarfile
import time
import zipfile
from pathlib import Path

import numpy as np

from . import fitsstream, net

DESI_ZALL = 'https://data.desi.lbl.gov/public/dr1/spectro/redux/iron/zcatalog/v1/zall-pix-iron.fits'
DATALAB_TAP = 'https://datalab.noirlab.edu/tap/sync'
SDSS_SPECOBJ = 'https://data.sdss.org/sas/dr17/sdss/spectro/redux/specObj-dr17.fits'
SIXDF = 'http://www-wfau.roe.ac.uk/6dFGS/6dFGSzDR3.txt.gz'
TWOMRS_TGZ = 'http://tdc-www.harvard.edu/2mrs/2mrs_v240.tgz'
HEASARC_TAP = 'https://heasarc.gsfc.nasa.gov/xamin/vo/tap/sync'
MILLIQUAS_ZIP = 'https://quasars.org/milliquas.fits.zip'
MILLIQUAS_README = 'https://quasars.org/Milliquas-ReadMe.txt'
LVDB_CSV = 'https://github.com/apace7/local_volume_database/releases/download/v1.1.3/comb_all.csv'


def _section(title: str) -> None:
    print(f'\n==================== {title} ====================', flush=True)


def _guard(label: str, action) -> None:
    """One failing source must not hide the others."""
    try:
        action()
    except Exception as err:  # noqa: BLE001 - a probe reports every failure
        print(f'[{label}] FAILED: {err!r}', flush=True)


def _fits_table(label: str, url: str, show: list[str], throughput_mb: int) -> None:
    layout = fitsstream.read_layout(url)
    print(f'[{label}] rows={layout.n_rows} row_bytes={layout.row_bytes} '
          f'data_start={layout.data_start} size={layout.file_size}')
    print('  columns: ' + ' '.join(f'{c.name}:{c.dtype}' for c in layout.columns.values()))
    show = [n for n in show if n in layout.columns]
    for row in np.linspace(0, layout.n_rows - 3, 12).astype(np.int64):
        for block in fitsstream.iter_rows(layout, show, int(row), int(row) + 1):
            print(f'  row {row}: ' + ' '.join(f'{n}={block[n][0]!r}' for n in show))
    rows = throughput_mb * (1 << 20) // layout.row_bytes
    for workers in (1, 4):
        spans = [(layout.n_rows // 2 + i * rows, layout.n_rows // 2 + (i + 1) * rows)
                 for i in range(workers)]
        started = time.time()
        _, seen = fitsstream.reduce_table(layout, show[:1], spans,
                                          lambda b: {'n': np.array([len(b)])}, workers)
        elapsed = time.time() - started
        megabytes = seen * layout.row_bytes / (1 << 20)
        print(f'  throughput with {workers} connection(s): {megabytes:.0f} MB in {elapsed:.1f} s '
              f'= {megabytes / elapsed:.1f} MB/s')


def _tap(label: str, url: str, query: str, fmt: str | None) -> None:
    fields = {'REQUEST': 'doQuery', 'LANG': 'ADQL', 'QUERY': query}
    if fmt:
        fields.update({'FORMAT': fmt, 'RESPONSEFORMAT': fmt})
    started = time.time()
    body = net.post_form(url, fields, timeout=180)
    print(f'[{label}] {len(body)} bytes in {time.time() - started:.1f} s  Q: {query}')
    print('  ' + body[:30000].decode('utf-8', 'replace').replace('\n', '\n  '))


ACK_PAGES = (
    ('DESI acknowledgments', 'https://data.desi.lbl.gov/doc/acknowledgments/'),
    ('DESI DR1 licence', 'https://data.desi.lbl.gov/public/dr1/LICENSE.md'),
    ('SDSS-IV acknowledgement', 'https://www.sdss4.org/collaboration/citing-sdss/'),
    ('SDSS DR17 acknowledging', 'https://www.sdss4.org/dr17/'),
)
FLOW_PAGES = (
    ('NED velocity correction help', 'https://ned.ipac.caltech.edu/help/velc_help.html'),
    ('NED velocity calculator', 'https://ned.ipac.caltech.edu/velc/'),
)


def _page_text(url: str) -> str:
    import html
    import re
    body = net.get_bytes(url, max_bytes=8 << 20).decode('utf-8', 'replace')
    body = re.sub(r'(?is)<(script|style)[^>]*>.*?</\1>', ' ', body)
    body = re.sub(r'(?i)<br\s*/?>|</p>|</li>|</h\d>|</tr>', '\n', body)
    text = html.unescape(re.sub(r'<[^>]+>', ' ', body))
    return '\n'.join(re.sub(r'[ \t]+', ' ', line).strip() for line in text.splitlines() if line.strip())


def _print_matching(label: str, url: str, words: tuple[str, ...], context: int = 6) -> None:
    lines = _page_text(url).splitlines()
    print(f'[{label}] {url}: {len(lines)} lines of text')
    shown = set()
    for i, line in enumerate(lines):
        if any(w.lower() in line.lower() for w in words):
            for j in range(max(0, i - 1), min(len(lines), i + context)):
                if j not in shown:
                    shown.add(j)
                    print(f'  {j:4d}| {lines[j][:1500]}')


FULL_PAGES = (
    ('DESI acknowledgments', 'https://data.desi.lbl.gov/doc/acknowledgments/', 36, 62),
    ('SDSS-IV acknowledgement', 'https://www.sdss4.org/collaboration/citing-sdss/', 40, 132),
    ('HEASARC milliquas', 'https://heasarc.gsfc.nasa.gov/W3Browse/all/milliquas.html', 0, 400),
    ('NED velocity correction help', 'https://ned.ipac.caltech.edu/help/velc_help.html', 0, 112),
)
ARXIV_QUERY = ('http://export.arxiv.org/api/query?search_query=au:Mould+AND+'
               'ti:%22Combining+the+Constraints+on+the+Hubble+Constant%22&max_results=5')


def _mould_source() -> None:
    """The appendix of Mould et al. 2000 from its arXiv source, as published."""
    import re
    feed = net.get_bytes(ARXIV_QUERY).decode('utf-8', 'replace')
    ids = re.findall(r'<id>http://arxiv.org/abs/([^<]+)</id>', feed)
    titles = re.findall(r'<title>([^<]+)</title>', feed)
    print(f'[arXiv] ids {ids} titles {titles}')
    for arxiv_id in ids[:1]:
        raw = net.get_bytes(f'https://export.arxiv.org/e-print/{arxiv_id}', max_bytes=64 << 20)
        texts = []
        try:
            with tarfile.open(fileobj=io.BytesIO(raw), mode='r:*') as tar:
                for member in tar.getmembers():
                    if member.isfile() and member.name.endswith('.tex'):
                        texts.append((member.name, tar.extractfile(member).read()))
        except tarfile.TarError:
            texts.append(('main', gzip.decompress(raw) if raw[:2] == b'\x1f\x8b' else raw))
        for name, data in texts:
            lines = data.decode('latin-1').splitlines()
            print(f'  --- {name}: {len(lines)} lines')
            start = next((i for i, line in enumerate(lines) if 'appendix' in line.lower()), None)
            hits = [i for i, line in enumerate(lines)
                    if re.search(r'Shapley|Great Attractor|Virgo|gamma|V_\{?fid|triple', line)]
            shown = set()
            for i in ([*range(start, min(len(lines), start + 220))] if start is not None else []) + hits:
                for j in range(max(0, i - 2), min(len(lines), i + 3)):
                    if j not in shown:
                        shown.add(j)
                        print(f'  {j:5d}| {lines[j][:300]}')


def run_extra(cache_dir: Path) -> None:
    """`--probe-extra`: Milliquas at HEASARC, acknowledgement texts, the flow model's source."""
    _section('Full texts')
    for label, url, first, last in FULL_PAGES:
        def show(label=label, url=url, first=first, last=last) -> None:
            lines = _page_text(url).splitlines()
            print(f'[{label}] {url}: {len(lines)} lines')
            for i in range(first, min(last, len(lines))):
                print(f'  {i:4d}| {lines[i][:2000]}')
        _guard(label, show)
    _section('DESI DR1 through Data Lab TAP (the file server answers 503)')
    _guard('Data Lab zpix columns', lambda: _tap(
        'Data Lab zpix columns', DATALAB_TAP,
        "SELECT column_name, datatype FROM TAP_SCHEMA.columns WHERE table_name = 'desi_dr1.zpix'",
        'csv'))
    _guard('Data Lab band 0.1%', lambda: _tap(
        'Data Lab band 0.1%', DATALAB_TAP,
        "SELECT COUNT(*) FROM desi_dr1.zpix WHERE random_id >= 10.0 AND random_id < 10.1 "
        "AND zwarn = 0 AND zcat_primary = 't'", 'csv'))
    _section('6dFGS: where the DR3 file is now')
    _guard('WFAU 6dFGS directory', lambda: print(_page_text('http://www-wfau.roe.ac.uk/6dFGS/')[:6000]))
    def heasarc_6df() -> None:
        from . import tap
        found = tap.query_votable(HEASARC_TAP, "SELECT table_name, description FROM TAP_SCHEMA.tables "
                                  "WHERE table_name LIKE '%6df%' OR table_name LIKE '%sixdf%'")
        for row in found:
            print(f'  {row["table_name"]} | {row["description"]}')
            cols = tap.query_votable(HEASARC_TAP, "SELECT column_name, datatype, unit, description FROM "
                                     f"TAP_SCHEMA.columns WHERE table_name = '{row['table_name']}'")
            for c in cols:
                print('    ' + ' | '.join(str(c[k]) for k in cols.colnames))
            n = tap.query_votable(HEASARC_TAP, f"SELECT COUNT(*) AS n FROM {row['table_name']}")
            print(f'    rows: {list(n["n"])}')
    _guard('HEASARC tables like 6df', heasarc_6df)
    _guard('VizieR VII/259 columns', lambda: _tap(
        'VizieR VII/259', 'https://tapvizier.cds.unistra.fr/TAPVizieR/tap/sync',
        "SELECT table_name, column_name, datatype, unit, description FROM TAP_SCHEMA.columns "
        "WHERE table_name LIKE 'VII/259%'", 'csv'))
    _section('Mould et al. 2000 (arXiv source)')
    _guard('Mould 2000', _mould_source)

    def milliquas_columns() -> None:
        from . import tap
        cols = tap.query_votable(HEASARC_TAP, "SELECT column_name, datatype, unit, description "
                                 "FROM TAP_SCHEMA.columns WHERE table_name = 'milliquas'")
        for row in cols:
            print('  ' + ' | '.join(str(row[c]) for c in cols.colnames))
        types = tap.query_votable(HEASARC_TAP, 'SELECT broad_type, COUNT(*) AS n FROM milliquas '
                                  'GROUP BY broad_type')
        for row in types:
            print(f'  broad_type {row["broad_type"]!s:8} {row["n"]}')
    _section('Milliquas columns')
    _guard('milliquas columns', milliquas_columns)
    _section('Milliquas at HEASARC (TAP)')
    _guard('milliquas columns', lambda: _tap(
        'milliquas columns', HEASARC_TAP,
        "SELECT column_name, datatype, unit, description FROM TAP_SCHEMA.columns "
        "WHERE table_name = 'milliquas'", None))

    def milliquas_rows() -> None:
        from . import tap
        table = tap.query_votable(HEASARC_TAP, 'SELECT TOP 20 * FROM milliquas')
        print(table)
        counts = tap.query_votable(HEASARC_TAP, 'SELECT COUNT(*) AS n FROM milliquas')
        print(f'  rows: {counts}')
    _guard('milliquas rows', milliquas_rows)
    _guard('2MRS HEASARC count', lambda: _tap(
        '2MRS HEASARC count', HEASARC_TAP, 'SELECT COUNT(*) AS n FROM twomassrsc', None))

    _section('Acknowledgement texts')
    for label, url in ACK_PAGES:
        _guard(label, lambda label=label, url=url: _print_matching(
            label, url, ('acknowledg', 'funding', 'Alfred P. Sloan', 'U.S. Department of Energy',
                         'DESI', 'CC BY'), context=4))

    _section('Flow model (Mould et al. 2000) as NED documents it')
    for label, url in FLOW_PAGES:
        _guard(label, lambda label=label, url=url: _print_matching(
            label, url, ('Virgo', 'Shapley', 'Attractor', 'Mould', 'Local Group', 'gamma', 'V_fid',
                         'triple'), context=8))


def run(cache_dir: Path) -> None:
    _section('DESI DR1 file server')
    _guard('DESI zall-pix', lambda: _fits_table(
        'DESI zall-pix', DESI_ZALL,
        ['TARGETID', 'SURVEY', 'PROGRAM', 'HEALPIX', 'Z', 'ZWARN', 'SPECTYPE', 'DELTACHI2',
         'TARGET_RA', 'TARGET_DEC', 'OBJTYPE', 'COADD_FIBERSTATUS', 'DESI_TARGET', 'BGS_TARGET',
         'SV1_DESI_TARGET', 'SV3_DESI_TARGET', 'ZCAT_NSPEC', 'ZCAT_PRIMARY'], 200))

    _section('DESI DR1 through Data Lab TAP')
    _guard('Data Lab columns', lambda: _tap(
        'Data Lab columns', DATALAB_TAP,
        "SELECT column_name, datatype FROM TAP_SCHEMA.columns WHERE table_name = 'desi_dr1.zpix'", 'csv'))
    _guard('Data Lab band', lambda: _tap(
        'Data Lab band', DATALAB_TAP,
        "SELECT targetid, target_ra, target_dec, z, spectype, deltachi2, desi_target, zcat_primary "
        "FROM desi_dr1.zpix WHERE random_id >= 10.0 AND random_id < 10.1 AND zwarn = 0", 'csv'))

    _section('SDSS DR17 specObj')
    _guard('SDSS specObj', lambda: _fits_table(
        'SDSS specObj', SDSS_SPECOBJ,
        ['SPECOBJID', 'SURVEY', 'PROGRAMNAME', 'PLATE', 'MJD', 'FIBERID', 'PLUG_RA', 'PLUG_DEC',
         'CLASS', 'Z', 'Z_ERR', 'ZWARNING', 'CLASS_NOQSO', 'Z_NOQSO', 'ZWARNING_NOQSO',
         'SPECPRIMARY', 'LEGACY_TARGET1', 'BOSS_TARGET1', 'EBOSS_TARGET0', 'EBOSS_TARGET1',
         'SOURCETYPE', 'TARGETTYPE'], 200))

    _section('6dFGS DR3')

    def sixdf() -> None:
        path = net.cached_download(SIXDF, cache_dir, '6dFGSzDR3.txt.gz')
        print(f'[6dFGS] {path.stat().st_size} bytes sha256={net.file_sha256(path)}')
        with gzip.open(path, 'rt', encoding='latin-1') as handle:
            lines = handle.read().splitlines()
        print(f'  {len(lines)} lines; {sum(1 for l in lines if l.startswith("#"))} comment lines')
        for line in lines[:70]:
            print('  | ' + line)
        for line in lines[len(lines) // 2:len(lines) // 2 + 3] + lines[-3:]:
            print('  | ' + line)
    _guard('6dFGS', sixdf)

    _section('2MRS')

    def twomrs() -> None:
        path = net.cached_download(TWOMRS_TGZ, cache_dir, '2mrs_v240.tgz')
        print(f'[2MRS tarball] {path.stat().st_size} bytes sha256={net.file_sha256(path)}')
        with tarfile.open(path, 'r:gz') as tar:
            members = tar.getmembers()
            for member in members:
                print(f'  {member.size:>10} {member.name}')
            for member in members:
                if member.isfile() and member.name.endswith(('.dat', '.txt', '.readme', 'README')):
                    text = tar.extractfile(member).read(1 << 22).decode('latin-1').splitlines()
                    print(f'  --- {member.name}: {len(text)}+ lines')
                    for line in text[:25]:
                        print('  | ' + line[:400])
    _guard('2MRS tarball', twomrs)
    _guard('2MRS HEASARC', lambda: _tap(
        '2MRS HEASARC', HEASARC_TAP, 'SELECT TOP 3 * FROM twomassrsc', None))

    _section('Milliquas')

    def readme() -> None:
        text = net.get_bytes(MILLIQUAS_README).decode('latin-1').splitlines()
        print(f'[Milliquas readme] {len(text)} lines')
        for line in text[:260]:
            print('  | ' + line)
    _guard('Milliquas readme', readme)

    def milliquas() -> None:
        from astropy.io import fits
        path = net.cached_download(MILLIQUAS_ZIP, cache_dir, 'milliquas.fits.zip')
        print(f'[Milliquas zip] {path.stat().st_size} bytes sha256={net.file_sha256(path)}')
        with zipfile.ZipFile(path) as archive:
            for item in archive.infolist():
                print(f'  {item.file_size:>12} {item.filename}')
            name = next(i.filename for i in archive.infolist() if i.filename.lower().endswith('.fits'))
            data = archive.read(name)
        with fits.open(io.BytesIO(data), memmap=False) as hdus:
            table = hdus[1]
            print(f'  rows={len(table.data)} columns=' + ' '.join(
                f'{c.name}:{c.format}' for c in table.columns))
            for row in (0, 1, 2, len(table.data) // 2, len(table.data) - 1):
                print('  ' + repr(table.data[row]))
            types, counts = np.unique(np.char.strip(table.data['TYPE'].astype(str)), return_counts=True)
            print('  TYPE counts: ' + ' '.join(f'{t!r}:{c}' for t, c in zip(types, counts)))
    _guard('Milliquas', milliquas)

    _section('Local Volume Database')

    def lvdb() -> None:
        text = net.get_bytes(LVDB_CSV).decode('utf-8', 'replace').splitlines()
        print(f'[LVDB comb_all.csv] {len(text) - 1} rows')
        print('  header: ' + text[0])
        for line in text[1:4]:
            print('  | ' + line[:600])
    _guard('LVDB', lvdb)
