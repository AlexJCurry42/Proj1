"""DESI DR1 redshifts, streamed from the DESI public file server.

Source: zall-pix-iron.fits (DESI Collaboration et al. 2025, arXiv:2503.14745;
licence CC BY 4.0). Probe run 47069089789: 28,425,963 rows of 787 bytes,
22.37 GB, about 90 MB/s from a GitHub runner (so a full pass takes about four
minutes). Data Lab TAP timed out in the same run, so the file server is the
default path.

Cuts (DATA-DESIGN.md 2.6 step 1, 2.7): ZWARN = 0, SPECTYPE GALAXY or QSO,
ZCAT_PRIMARY = T (one row per object: zall holds one row per survey/program
coadd), OBJTYPE = TGT (not sky fibres), 0.001 <= z <= 3.5.

Kind from the target bits of the row's own survey (desitarget masks; the low
bits are the same in main, SV1 and SV3: 0 LRG, 1 ELG): QSO spectra -> quasar,
LRG -> red, ELG -> blue, anything else (BGS, secondary) -> galaxy.
"""

from __future__ import annotations

import numpy as np

from . import cache, fitsstream
from .catalog import KIND_BLUE, KIND_GALAXY, KIND_QUASAR, KIND_RED, Catalog

URL = 'https://data.desi.lbl.gov/public/dr1/spectro/redux/iron/zcatalog/v1/zall-pix-iron.fits'
COLUMNS = ['TARGETID', 'SURVEY', 'Z', 'ZWARN', 'SPECTYPE', 'TARGET_RA', 'TARGET_DEC',
           'OBJTYPE', 'ZCAT_PRIMARY', 'DESI_TARGET', 'SV1_DESI_TARGET', 'SV3_DESI_TARGET']
Z_MIN, Z_MAX = 0.001, 3.5
LRG_BIT, ELG_BIT = 0, 1
# Full DR1 after the cuts is expected near 16 M rows (DATA-DESIGN.md 2.7:
# 162,691 good rows in a 1% band before the primary cut). The build stops if
# a full run falls outside this range.
EXPECTED_FULL = (12_000_000, 20_000_000)


def _reduce(block: np.ndarray) -> dict[str, np.ndarray]:
    spectype = np.char.strip(block['SPECTYPE'])
    z = block['Z'].astype(np.float64)
    keep = ((block['ZWARN'] == 0) & ((spectype == b'GALAXY') | (spectype == b'QSO'))
            & (np.char.strip(block['ZCAT_PRIMARY']) == b'T') & (np.char.strip(block['OBJTYPE']) == b'TGT')
            & (z >= Z_MIN) & (z <= Z_MAX))
    b = block[keep]
    spectype = spectype[keep]
    survey = np.char.strip(b['SURVEY'])
    bits = np.where(survey == b'sv1', b['SV1_DESI_TARGET'],
                    np.where(survey == b'sv3', b['SV3_DESI_TARGET'], b['DESI_TARGET'])).astype(np.int64)
    kind = np.full(len(b), KIND_GALAXY, dtype=np.uint8)
    kind[((bits >> ELG_BIT) & 1) == 1] = KIND_BLUE
    kind[((bits >> LRG_BIT) & 1) == 1] = KIND_RED
    kind[spectype == b'QSO'] = KIND_QUASAR
    return {'ra': b['TARGET_RA'].astype(np.float64), 'dec': b['TARGET_DEC'].astype(np.float64),
            'z': b['Z'].astype(np.float64), 'kind': kind, 'id': b['TARGETID'].astype(np.int64)}


def load(sample: bool) -> tuple[Catalog, dict]:
    """The reduced catalogue; a full read happens once and is then cached (cache.py)."""
    if sample:
        return _read(sample)
    return cache.cached_catalog('desi_dr1', [URL], __file__, lambda: _read(sample))


def _read(sample: bool) -> tuple[Catalog, dict]:
    layout = fitsstream.read_layout(URL)
    spans = (fitsstream.sample_spans(layout.n_rows, 16, 60_000) if sample
             else fitsstream.row_spans(layout.n_rows, 16))
    cols, rows_read = fitsstream.reduce_table(layout, COLUMNS, spans, _reduce, workers=4)
    cat = Catalog.build('desi_dr1', cols['ra'], cols['dec'], cols['z'], cols['kind'], cols['id'])
    if not sample and not EXPECTED_FULL[0] <= len(cat) <= EXPECTED_FULL[1]:
        raise SystemExit(f'DESI: {len(cat)} rows kept, outside the expected {EXPECTED_FULL}')
    return cat, {'rows_read': rows_read, 'kept': len(cat), 'file_rows': layout.n_rows}
