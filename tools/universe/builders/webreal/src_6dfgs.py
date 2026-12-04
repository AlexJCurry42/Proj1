"""6dF Galaxy Survey DR3 redshifts (Jones et al. 2004, 2005, 2009, MNRAS 399, 683).

Source: HEASARC's copy of the final redshift release, TAP table `sixdfgs`, read in
RA bands (one long answer overflows, run 47212130487)
(124,647 rows; columns listed by probe run 47204501403). The team's own file
(http://www-wfau.roe.ac.uk/6dFGS/6dFGSzDR3.txt.gz, read by the predecessor's
probe 47069089789) answered HTTP 404 on 3 Dec 2026 (run 47196007790), and so
did its directory. The HEASARC columns are the DR3 file's columns under new
names, with the file's own definitions:

  radial_velocity           best combined cz (km/s, heliocentric)       file col. 15
  radial_velocity_error     its uncertainty; 0 = "deemed unsuitable for
                            extragalactic use"                          file col. 16
  radial_velocity_qualflag  best quality: 3, 4 = 6dFGS/2dFGRS Q, 6 =
                            confirmed Galactic, 9 = SDSS or ZCAT value   file col. 18

Cuts (DATA-DESIGN.md 2.6 "quality q >= 3", read with those definitions):
quality 3, 4 or 9, never 6; uncertainty > 0; 0.001 <= z <= 3.5 like the other
surveys. Every object is kind 0 (galaxy; 6dFGS targets are K-selected galaxies).
"""

from __future__ import annotations

import numpy as np

from . import adapter, cache, tap
from .catalog import KIND_GALAXY, Catalog

COLUMNS = 'name, ra, dec, radial_velocity, radial_velocity_error, radial_velocity_qualflag'
RA_STEP_DEG = 10.0           # ~3,500 rows per query on average (36 queries)

Z_MIN, Z_MAX = 0.001, 3.5
GOOD_QUALITY = (3, 4, 9)
EXPECTED_ROWS = 124_647
EXPECTED_KEPT = (90_000, 125_000)


def select(name, ra, dec, cz, cz_err, quality) -> dict[str, np.ndarray]:
    """The rows that pass the cuts, as the common columns."""
    cz, cz_err, quality = (np.asarray(a, dtype=np.float64) for a in (cz, cz_err, quality))
    z = cz / adapter.C_KMS
    keep = np.isin(quality, GOOD_QUALITY) & (cz_err > 0) & (z >= Z_MIN) & (z <= Z_MAX)
    keep &= np.isfinite(z)
    return {'id': np.asarray(name).astype(str)[keep], 'ra': np.asarray(ra, dtype=np.float64)[keep],
            'dec': np.asarray(dec, dtype=np.float64)[keep], 'z': z[keep]}


def _filled(column) -> np.ndarray:
    """A (possibly masked) VOTable column: blanks as '' for text, NaN for numbers
    (integer columns become float64, since an integer cannot hold NaN)."""
    if column.dtype.kind in 'USO':
        return np.asarray(column.filled('') if hasattr(column, 'filled') else column).astype(str)
    values = np.array(np.ma.getdata(column), dtype=np.float64)
    values[np.ma.getmaskarray(column)] = np.nan
    return values


def _read() -> tuple[Catalog, dict]:
    table = tap.query_votable_by_ra(tap.HEASARC_TAP, COLUMNS, 'sixdfgs', RA_STEP_DEG)
    if len(table) != EXPECTED_ROWS:
        raise SystemExit(f'6dFGS: HEASARC returned {len(table)} rows, expected {EXPECTED_ROWS}')
    cols = select(*(_filled(table[c]) for c in ('name', 'ra', 'dec', 'radial_velocity',
                                                'radial_velocity_error', 'radial_velocity_qualflag')))
    cat = Catalog.build('6dfgs', cols['ra'], cols['dec'], cols['z'],
                        np.full(len(cols['z']), KIND_GALAXY), cols['id'])
    if not EXPECTED_KEPT[0] <= len(cat) <= EXPECTED_KEPT[1]:
        raise SystemExit(f'6dFGS: {len(cat)} rows kept, outside the expected {EXPECTED_KEPT}')
    return cat, {'rows_read': len(table), 'kept': len(cat), 'source': 'HEASARC sixdfgs'}


def load(sample: bool) -> tuple[Catalog, dict]:
    """The whole table (one query) in every mode; read once, then cached (cache.py)."""
    return cache.cached_catalog('6dfgs', [], __file__, _read,
                                fixed_identity=f'{tap.HEASARC_TAP}|sixdfgs|{COLUMNS}|{RA_STEP_DEG}')
