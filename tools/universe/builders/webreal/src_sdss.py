"""SDSS DR17 optical spectra (main, BOSS, eBOSS), streamed from the SDSS SAS.

Source: specObj-dr17.fits (Abdurro'uf et al. 2022, ApJS 259, 35). Probe run
47069089789: 5,801,200 rows of 1,162 bytes, 6.74 GB, about 18 MB/s with four
connections (about six minutes).

Cuts (DATA-DESIGN.md 2.6 step 1): ZWARNING = 0, CLASS GALAXY or QSO,
SPECPRIMARY = 1 (the file's best spectrum of each object; the CAS calls it
sciencePrimary), 0.001 <= z <= 3.5.

Kind: QSO -> quasar; BOSS galaxies targeted as LOWZ or CMASS (BOSS_TARGET1
bits 0 and 1; Dawson et al. 2013, AJ 145, 10) and eBOSS galaxies whose
SOURCETYPE names LRG -> red; SOURCETYPE naming ELG -> blue; others -> galaxy.
"""

from __future__ import annotations

import numpy as np

from . import cache, fitsstream
from .catalog import KIND_BLUE, KIND_GALAXY, KIND_QUASAR, KIND_RED, Catalog

URL = 'https://data.sdss.org/sas/dr17/sdss/spectro/redux/specObj-dr17.fits'
COLUMNS = ['SPECOBJID', 'SURVEY', 'PLUG_RA', 'PLUG_DEC', 'CLASS', 'Z', 'ZWARNING',
           'SPECPRIMARY', 'BOSS_TARGET1', 'SOURCETYPE']
Z_MIN, Z_MAX = 0.001, 3.5
BOSS_LOWZ_CMASS = 0b11
# About 4 M good extragalactic spectra are expected (DATA-DESIGN.md 2.6).
EXPECTED_FULL = (2_500_000, 5_500_000)


def _reduce(block: np.ndarray) -> dict[str, np.ndarray]:
    # SDSS pads its strings with spaces (DESI with NULs, which numpy drops).
    cls = np.char.strip(block['CLASS'])
    z = block['Z'].astype(np.float64)
    keep = ((block['ZWARNING'] == 0) & ((cls == b'GALAXY') | (cls == b'QSO'))
            & (block['SPECPRIMARY'] == 1) & (z >= Z_MIN) & (z <= Z_MAX))
    b = block[keep]
    cls = cls[keep]
    source_type = np.char.strip(b['SOURCETYPE'])
    kind = np.full(len(b), KIND_GALAXY, dtype=np.uint8)
    kind[np.char.find(source_type, b'ELG') >= 0] = KIND_BLUE
    boss_red = (np.char.strip(b['SURVEY']) == b'boss') & ((b['BOSS_TARGET1'] & BOSS_LOWZ_CMASS) != 0)
    kind[boss_red | (np.char.find(source_type, b'LRG') >= 0)] = KIND_RED
    kind[cls == b'QSO'] = KIND_QUASAR
    ids = np.char.strip(b['SPECOBJID']).astype(np.uint64)
    return {'ra': b['PLUG_RA'].astype(np.float64), 'dec': b['PLUG_DEC'].astype(np.float64),
            'z': b['Z'].astype(np.float64), 'kind': kind, 'id': ids}


def load(sample: bool) -> tuple[Catalog, dict]:
    """The reduced catalogue; a full read happens once and is then cached (cache.py)."""
    if sample:
        return _read(sample)
    return cache.cached_catalog('sdss_dr17', [URL], __file__, lambda: _read(sample))


def _read(sample: bool) -> tuple[Catalog, dict]:
    layout = fitsstream.read_layout(URL)
    spans = (fitsstream.sample_spans(layout.n_rows, 16, 15_000) if sample
             else fitsstream.row_spans(layout.n_rows, 16))
    cols, rows_read = fitsstream.reduce_table(layout, COLUMNS, spans, _reduce, workers=4)
    cat = Catalog.build('sdss_dr17', cols['ra'], cols['dec'], cols['z'], cols['kind'], cols['id'])
    if not sample and not EXPECTED_FULL[0] <= len(cat) <= EXPECTED_FULL[1]:
        raise SystemExit(f'SDSS: {len(cat)} rows kept, outside the expected {EXPECTED_FULL}')
    return cat, {'rows_read': rows_read, 'kept': len(cat), 'file_rows': layout.n_rows}
