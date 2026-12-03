"""Duplicate removal across surveys (DATA-DESIGN.md 2.6 step 2).

Two rows from DIFFERENT surveys are the same object when they lie within
MATCH_ARCSEC on the sky and their redshifts agree within
DZ_TOLERANCE * (1 + z). The row of the survey earlier in
`catalog.SOURCES` (DESI > SDSS > 6dFGS > 2MRS > Milliquas: best redshift
precision first) is kept. Duplicates within one survey are each source
module's job (DESI `ZCAT_PRIMARY`, SDSS `SCIENCEPRIMARY`), because two
different galaxies can legitimately sit 3 arcseconds apart in one survey.
"""

from __future__ import annotations

import numpy as np
from scipy.spatial import cKDTree

from . import adapter
from .catalog import Catalog

MATCH_ARCSEC = 3.0
DZ_TOLERANCE = 0.002


def chord(arcsec: float) -> float:
    """Straight-line distance between unit vectors `arcsec` apart."""
    return 2.0 * np.sin(np.radians(arcsec / 3600.0) / 2.0)


def duplicate_pairs(cat: Catalog, unit: np.ndarray) -> np.ndarray:
    """(i, j) pairs of rows from different surveys that are the same object."""
    tree = cKDTree(unit)
    pairs = tree.query_pairs(chord(MATCH_ARCSEC), output_type='ndarray')
    if not len(pairs):
        return pairs.reshape(0, 2)
    i, j = pairs[:, 0], pairs[:, 1]
    z_mean = 0.5 * (cat.z[i] + cat.z[j])
    same = (cat.src[i] != cat.src[j]) & (np.abs(cat.z[i] - cat.z[j]) < DZ_TOLERANCE * (1 + z_mean))
    return pairs[same]


def remove_duplicates(cat: Catalog) -> tuple[Catalog, dict]:
    """The catalogue without cross-survey duplicates, and a report.

    A row is dropped when it is matched to a row of a higher-precedence survey.
    """
    unit = adapter.unit_vectors(cat.ra, cat.dec)
    pairs = duplicate_pairs(cat, unit)
    i, j = pairs[:, 0], pairs[:, 1]
    loser = np.where(cat.src[i] < cat.src[j], j, i)
    drop = np.zeros(len(cat), dtype=bool)
    drop[loser] = True
    report = {'pairs': int(len(pairs)), 'dropped': int(drop.sum()),
              'dropped_by_source': Catalog.counts_by_source(cat.select(drop))}
    return cat.select(~drop), report
