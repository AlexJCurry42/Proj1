"""DESI DR1 redshifts (DESI Collaboration et al. 2025, arXiv:2503.14745; CC BY 4.0).

Two access paths (DATA-DESIGN.md 2.7 asks for both):

  tap   (default) NOIRLab Astro Data Lab TAP, table desi_dr1.zpix, read in
        BAND_WIDTH-wide bands of its `random_id` column (0 to 100), one query
        at a time. Chosen as the default on 3 Dec 2026 because the DESI file
        server answered HTTP 503 to every request for 45 minutes in two runs
        ten hours apart (47086843784, 47196007790), while Data Lab answered
        (probe 47204501403: a 0.1% band has 20,633 primary zwarn = 0 rows).
        Positions are MEAN_FIBER_RA/DEC (the table has no TARGET_RA/DEC; a
        fibre is placed on its target to well under an arcsecond).
  file  the server's zall-pix-iron.fits streamed column-wise (28,425,963 rows
        of 787 bytes, 22.37 GB; probe 47069089789), used for the demo build.

Either way the product is read once and cached (cache.py). Cuts (DATA-DESIGN.md
2.6 step 1, 2.7): ZWARN = 0, SPECTYPE GALAXY or QSO, ZCAT_PRIMARY true (zpix
holds one row per survey/program coadd), 0.001 <= z <= 3.5; the file path also
requires OBJTYPE = TGT (the TAP table has no OBJTYPE; sky fibres do not pass
ZWARN = 0 with a GALAXY or QSO fit in numbers that matter, and the counts of
the two paths are compared in the running note).

Kind from the target bits of the row's own survey (desitarget masks; the low
bits are the same in main, SV1 and SV3: 0 LRG, 1 ELG): QSO spectra -> quasar,
LRG -> red, ELG -> blue, anything else (BGS, secondary) -> galaxy.
"""

from __future__ import annotations

import numpy as np

from . import cache, fitsstream, tap
from .catalog import KIND_BLUE, KIND_GALAXY, KIND_QUASAR, KIND_RED, Catalog

URL = 'https://data.desi.lbl.gov/public/dr1/spectro/redux/iron/zcatalog/v1/zall-pix-iron.fits'
COLUMNS = ['TARGETID', 'SURVEY', 'Z', 'ZWARN', 'SPECTYPE', 'TARGET_RA', 'TARGET_DEC',
           'OBJTYPE', 'ZCAT_PRIMARY', 'DESI_TARGET', 'SV1_DESI_TARGET', 'SV3_DESI_TARGET']
Z_MIN, Z_MAX = 0.001, 3.5
LRG_BIT, ELG_BIT = 0, 1
# Full DR1 after the cuts is expected near 16 M rows (DATA-DESIGN.md 2.7;
# the demo's file-server run kept 15,733,000). The build stops outside this.
EXPECTED_FULL = (12_000_000, 20_000_000)

PATH = 'tap'                  # 'tap' or 'file'; the command line may change it
BAND_WIDTH = 0.5              # per cent of random_id per query (~80,000 rows)
SAMPLE_BANDS = 4
TAP_QUERY = ("SELECT targetid, survey, mean_fiber_ra, mean_fiber_dec, z, spectype, desi_target, "
             "sv1_desi_target, sv3_desi_target FROM desi_dr1.zpix "
             "WHERE random_id >= {lo} AND random_id < {hi} AND zwarn = 0 AND zcat_primary = 't' "
             "AND (spectype = 'GALAXY' OR spectype = 'QSO') AND z >= {zmin} AND z <= {zmax}")
COUNT_QUERY = ("SELECT COUNT(*) AS n FROM desi_dr1.zpix WHERE random_id >= {lo} AND random_id < {hi} "
               "AND zwarn = 0 AND zcat_primary = 't' AND (spectype = 'GALAXY' OR spectype = 'QSO') "
               "AND z >= {zmin} AND z <= {zmax}")


def kinds(survey: np.ndarray, spectype: np.ndarray, desi: np.ndarray, sv1: np.ndarray,
          sv3: np.ndarray) -> np.ndarray:
    """cls kind per row from the target bits of the row's own survey (byte strings)."""
    bits = np.where(survey == b'sv1', sv1, np.where(survey == b'sv3', sv3, desi)).astype(np.int64)
    kind = np.full(len(survey), KIND_GALAXY, dtype=np.uint8)
    kind[((bits >> ELG_BIT) & 1) == 1] = KIND_BLUE
    kind[((bits >> LRG_BIT) & 1) == 1] = KIND_RED
    kind[spectype == b'QSO'] = KIND_QUASAR
    return kind


def _reduce(block: np.ndarray) -> dict[str, np.ndarray]:
    """File path: the kept rows of one block of zall-pix-iron.fits."""
    spectype = np.char.strip(block['SPECTYPE'])
    z = block['Z'].astype(np.float64)
    keep = ((block['ZWARN'] == 0) & ((spectype == b'GALAXY') | (spectype == b'QSO'))
            & (np.char.strip(block['ZCAT_PRIMARY']) == b'T') & (np.char.strip(block['OBJTYPE']) == b'TGT')
            & (z >= Z_MIN) & (z <= Z_MAX))
    b = block[keep]
    kind = kinds(np.char.strip(b['SURVEY']), spectype[keep], b['DESI_TARGET'], b['SV1_DESI_TARGET'],
                 b['SV3_DESI_TARGET'])
    return {'ra': b['TARGET_RA'].astype(np.float64), 'dec': b['TARGET_DEC'].astype(np.float64),
            'z': b['Z'].astype(np.float64), 'kind': kind, 'id': b['TARGETID'].astype(np.int64)}


def reduce_tap(cols: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    """TAP path: one band's CSV columns (strings) to the common columns."""
    enc = lambda name: np.char.strip(np.char.encode(cols[name].astype(str), 'ascii'))  # noqa: E731
    as_int = lambda name: cols[name].astype(np.int64)  # noqa: E731
    z = cols['z'].astype(np.float64)
    spectype = enc('spectype')
    if not np.all((spectype == b'GALAXY') | (spectype == b'QSO')) or not np.all((z >= Z_MIN) & (z <= Z_MAX)):
        raise ValueError('Data Lab returned rows outside the query cuts')
    return {'ra': cols['mean_fiber_ra'].astype(np.float64), 'dec': cols['mean_fiber_dec'].astype(np.float64),
            'z': z, 'kind': kinds(enc('survey'), spectype, as_int('desi_target'),
                                  as_int('sv1_desi_target'), as_int('sv3_desi_target')),
            'id': as_int('targetid')}


def bands(sample: bool) -> list[tuple[float, float]]:
    edges = np.round(np.arange(0.0, 100.0 + BAND_WIDTH / 2, BAND_WIDTH), 6)
    pairs = list(zip(edges[:-1], edges[1:]))
    if sample:
        pairs = [pairs[i] for i in np.linspace(0, len(pairs) - 1, SAMPLE_BANDS).astype(int)]
    return [(float(a), float(b)) for a, b in pairs]


def _read_tap(sample: bool) -> tuple[Catalog, dict]:
    parts, queries = [], 0
    for i, (lo, hi) in enumerate(bands(sample)):
        args = {'lo': lo, 'hi': hi, 'zmin': Z_MIN, 'zmax': Z_MAX}
        cols = tap.query_csv(tap.DATALAB_TAP, TAP_QUERY.format(**args))
        queries += 1
        part = reduce_tap(cols) if len(cols.get('z', [])) else None
        n = 0 if part is None else len(part['z'])
        if i == 0:
            # A service-side row cap would truncate silently: compare one band with its count.
            count = int(tap.query_csv(tap.DATALAB_TAP, COUNT_QUERY.format(**args))['n'][0])
            if count != n:
                raise ValueError(f'Data Lab band {lo}-{hi}: {n} rows returned, COUNT says {count}')
        if part is not None:
            parts.append(part)
        if i % 20 == 0:
            print(f'  DESI via Data Lab: band {lo:.1f}-{hi:.1f} -> {n} rows', flush=True)
    cols = {k: np.concatenate([p[k] for p in parts]) for k in parts[0]}
    cat = Catalog.build('desi_dr1', cols['ra'], cols['dec'], cols['z'], cols['kind'], cols['id'])
    if len(np.unique(cat.uid)) != len(cat):
        raise ValueError('DESI via Data Lab: repeated TARGETIDs after the primary cut')
    if not sample and not EXPECTED_FULL[0] <= len(cat) <= EXPECTED_FULL[1]:
        raise SystemExit(f'DESI: {len(cat)} rows kept, outside the expected {EXPECTED_FULL}')
    return cat, {'path': 'tap', 'queries': queries, 'kept': len(cat)}


def _read_file(sample: bool) -> tuple[Catalog, dict]:
    layout = fitsstream.read_layout(URL)
    spans = (fitsstream.sample_spans(layout.n_rows, 16, 60_000) if sample
             else fitsstream.row_spans(layout.n_rows, 16))
    cols, rows_read = fitsstream.reduce_table(layout, COLUMNS, spans, _reduce, workers=4)
    cat = Catalog.build('desi_dr1', cols['ra'], cols['dec'], cols['z'], cols['kind'], cols['id'])
    if not sample and not EXPECTED_FULL[0] <= len(cat) <= EXPECTED_FULL[1]:
        raise SystemExit(f'DESI: {len(cat)} rows kept, outside the expected {EXPECTED_FULL}')
    return cat, {'path': 'file', 'rows_read': rows_read, 'kept': len(cat), 'file_rows': layout.n_rows}


def load(sample: bool) -> tuple[Catalog, dict]:
    """The reduced catalogue; a full read happens once and is then cached (cache.py)."""
    if PATH == 'file':
        if sample:
            return _read_file(True)
        return cache.cached_catalog('desi_dr1', [URL], __file__, lambda: _read_file(False))
    if sample:
        return _read_tap(True)
    identity = f'{tap.DATALAB_TAP}|{TAP_QUERY}|{BAND_WIDTH}'
    return cache.cached_catalog('desi_dr1', [], __file__, lambda: _read_tap(False),
                                fixed_identity=identity)
