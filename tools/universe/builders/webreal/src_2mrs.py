"""The 2MASS Redshift Survey, version 2.4 (Huchra et al. 2012, ApJS 199, 26).

Owner decision 6: included as derived positions with its citation (the
catalogue's README asks that its FILES not be redistributed; the map ships
only positions derived from it, never the files).

Source: http://tdc-www.harvard.edu/2mrs/2mrs_v240.tgz (39,501,956 bytes,
sha256 pinned below from probe run 47069089789; its https has a certificate
name mismatch, so plain http with a pinned hash, DATA-DESIGN.md 2.6), member
catalog/2mrs_1175_done.dat: the main catalogue (K_s <= 11.75), one
whitespace-separated row per galaxy under a '#ID RAdeg DECdeg ...' header.

Cuts: all galaxies with a redshift (design: "2MRS all"), 0.001 <= z <= 3.5
like the other surveys; z = v / c with v the heliocentric velocity (km/s).
Kind 0 (galaxy).
"""

from __future__ import annotations

import tarfile
import tempfile
from pathlib import Path

import numpy as np

from . import adapter, cache, net
from .catalog import KIND_GALAXY, Catalog

URL = 'http://tdc-www.harvard.edu/2mrs/2mrs_v240.tgz'
SHA256 = 'bdcde897dc888e3ecc4123064de47dd15e8d7a7f3fc714d1f379bdde8b70042d'
MEMBER = 'catalog/2mrs_1175_done.dat'
Z_MIN, Z_MAX = 0.001, 3.5
EXPECTED_FULL = (40_000, 45_000)


def parse(lines: list[str]) -> dict[str, np.ndarray]:
    header = next(line for line in lines if line.startswith('#ID'))
    names = header[1:].split()
    i_ra, i_dec, i_v = names.index('RAdeg'), names.index('DECdeg'), names.index('v')
    ids, ra, dec, v = [], [], [], []
    for line in lines:
        if line.startswith('#') or not line.strip():
            continue
        t = line.split()
        if len(t) < i_v + 1:
            raise ValueError(f'2MRS: short row {line[:80]!r}')
        ids.append(t[0])
        ra.append(float(t[i_ra]))
        dec.append(float(t[i_dec]))
        v.append(float(t[i_v]))
    z = np.array(v) / adapter.C_KMS
    keep = (z >= Z_MIN) & (z <= Z_MAX)
    return {'id': np.array(ids)[keep], 'ra': np.array(ra)[keep], 'dec': np.array(dec)[keep],
            'z': z[keep], 'rows': len(ids)}


def _read() -> tuple[Catalog, dict]:
    with tempfile.TemporaryDirectory() as tmp:
        path = net.cached_download(URL, Path(tmp), '2mrs_v240.tgz', sha256=SHA256)
        with tarfile.open(path, 'r:gz') as tar:
            text = tar.extractfile(tar.getmember(MEMBER)).read().decode('latin-1')
    cols = parse(text.splitlines())
    cat = Catalog.build('2mrs', cols['ra'], cols['dec'], cols['z'],
                        np.full(len(cols['z']), KIND_GALAXY), cols['id'])
    if not EXPECTED_FULL[0] <= cols['rows'] <= EXPECTED_FULL[1]:
        raise SystemExit(f'2MRS: {cols["rows"]} rows, outside the expected {EXPECTED_FULL}')
    return cat, {'rows_read': cols['rows'], 'kept': len(cat)}


def load(sample: bool) -> tuple[Catalog, dict]:
    """The whole catalogue (40 MB archive) in every mode; read once, then cached."""
    return cache.cached_catalog('2mrs', [URL], __file__, _read)
