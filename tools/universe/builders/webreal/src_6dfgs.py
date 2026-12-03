"""6dF Galaxy Survey DR3 redshifts (Jones et al. 2004, 2005, 2009, MNRAS 399, 683).

Source: http://www-wfau.roe.ac.uk/6dFGS/6dFGSzDR3.txt.gz (5,467,545 bytes,
sha256 pinned below from probe run 47069089789; a frozen file, so plain http
with a pinned hash is acceptable, DATA-DESIGN.md 2.6). 124,646 entries; the
file's header documents its 26 whitespace-separated columns.

Cuts (DATA-DESIGN.md 2.6 step 1, "quality q >= 3", read with the file's own
definitions): column 18 quality 3 or 4 (6dFGS or 2dFGRS measurements) or 9
(SDSS or ZCAT redshifts the 6dFGS team adopted; not a quality grade), never
6 (confirmed Galactic source); column 16 uncertainty > 0 (the file sets it to
0 for redshifts "deemed unsuitable for extragalactic use"); 0.001 <= z <= 3.5
like the other surveys. z = cz / c from column 15 (heliocentric, km/s).
Every object is kind 0 (galaxy: 6dFGS targets are K-selected galaxies).
"""

from __future__ import annotations

import gzip
import tempfile
from pathlib import Path

import numpy as np

from . import adapter, cache, net
from .catalog import KIND_GALAXY, Catalog

URL = 'http://www-wfau.roe.ac.uk/6dFGS/6dFGSzDR3.txt.gz'
SHA256 = '5e39581cd4aa1e700fe69526f60b0309b0eb8bed47088f713fabd2518897b612'
Z_MIN, Z_MAX = 0.001, 3.5
GOOD_QUALITY = (3, 4, 9)
EXPECTED_FULL = (90_000, 125_000)


def parse(lines: list[str]) -> dict[str, np.ndarray]:
    """Columns of the rows that pass the cuts."""
    ids, ra, dec, z = [], [], [], []
    for line in lines:
        if line.startswith('#') or not line.strip():
            continue
        t = line.split()
        quality, cz, cz_err = int(t[17]), float(t[14]), float(t[15])
        if quality not in GOOD_QUALITY or cz_err <= 0:
            continue
        h, m, s = float(t[1]), float(t[2]), float(t[3])
        sign = -1.0 if t[4].startswith('-') else 1.0
        d, dm, ds = abs(float(t[4])), float(t[5]), float(t[6])
        ids.append(t[0])
        ra.append(15.0 * (h + m / 60 + s / 3600))
        dec.append(sign * (d + dm / 60 + ds / 3600))
        z.append(cz / adapter.C_KMS)
    z = np.array(z)
    keep = (z >= Z_MIN) & (z <= Z_MAX)
    return {'id': np.array(ids)[keep], 'ra': np.array(ra)[keep], 'dec': np.array(dec)[keep],
            'z': z[keep]}


def _read() -> tuple[Catalog, dict]:
    with tempfile.TemporaryDirectory() as tmp:
        path = net.cached_download(URL, Path(tmp), '6dFGSzDR3.txt.gz', sha256=SHA256)
        with gzip.open(path, 'rt', encoding='latin-1') as handle:
            lines = handle.read().splitlines()
    cols = parse(lines)
    rows = sum(1 for line in lines if line.strip() and not line.startswith('#'))
    cat = Catalog.build('6dfgs', cols['ra'], cols['dec'], cols['z'],
                        np.full(len(cols['z']), KIND_GALAXY), cols['id'])
    if not EXPECTED_FULL[0] <= len(cat) <= EXPECTED_FULL[1]:
        raise SystemExit(f'6dFGS: {len(cat)} rows kept, outside the expected {EXPECTED_FULL}')
    return cat, {'rows_read': rows, 'kept': len(cat)}


def load(sample: bool) -> tuple[Catalog, dict]:
    """The whole file (5 MB) in every mode; read once, then cached (cache.py)."""
    return cache.cached_catalog('6dfgs', [URL], __file__, _read)
