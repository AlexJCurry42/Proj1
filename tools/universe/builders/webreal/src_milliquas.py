"""Milliquas v8, the Million Quasars catalogue (Flesch 2023, Open J. Astrophys. 6, 49).

Source: HEASARC TAP table `milliquas` (1,021,800 rows; DATA-DESIGN.md 2.9
prefers it: queryable, https, NASA archive). The author's own server
(quasars.org) answered HTTP 406 to the predecessor's probe (47069089789); that
is respected, not worked around.

What is kept (design 2.9: spectroscopic redshifts only, no candidates). The
HEASARC description of the table (probe 47204501403) says: 907,144 type-I
QSOs and AGN whose classification "is accomplished via spectral lines,
yielding a reliable spectroscopic redshift", 66,026 QSO candidates "calculated
via radio/X-ray association", plus blazars and type-II objects. The first
letter of `broad_type` is the class: the measured counts are Q 860,100 and
A 47,044 (together 907,144, exactly the type-I count), K 6,048 and N 39,768
(type II), B 2,814 (BL Lac), S 124, and R, X, 2 (65,902: the radio/X-ray
candidates). Kept: Q and K (quasar, kind 3) and A and N (an AGN in a
galaxy, kind 0), each with 0.001 <= z <= 5.0. BL Lacs (B) are left out, to
stay with classes defined by their spectral lines, and so are the other
letters (candidates, and S, which the description does not explain).
"""

from __future__ import annotations

import numpy as np

from . import cache, tap
from .catalog import KIND_GALAXY, KIND_QUASAR, Catalog

COLUMNS = "name, ra, dec, broad_type, redshift"
WHERE = "redshift >= 0.001"
RA_STEP_DEG = 1.0            # ~2,800 rows per query on average (360 queries)
Z_MIN, Z_MAX = 0.001, 5.0
QUASAR_TYPES, AGN_TYPES = ('Q', 'K'), ('A', 'N')
EXPECTED_KEPT = (700_000, 960_000)


def select(name, ra, dec, broad_type, redshift) -> dict[str, np.ndarray]:
    first = np.array([str(t).strip()[:1] for t in broad_type])
    z = np.asarray(redshift, dtype=np.float64)
    quasar = np.isin(first, QUASAR_TYPES)
    keep = (quasar | np.isin(first, AGN_TYPES)) & np.isfinite(z) & (z >= Z_MIN) & (z <= Z_MAX)
    kind = np.where(quasar, KIND_QUASAR, KIND_GALAXY).astype(np.uint8)
    # Stable id: the published name with the position (a name alone may repeat).
    ids = np.array([f'{n}|{r:.5f}|{d:.5f}' for n, r, d in zip(np.asarray(name).astype(str), ra, dec)])
    return {'id': ids[keep], 'ra': np.asarray(ra, dtype=np.float64)[keep],
            'dec': np.asarray(dec, dtype=np.float64)[keep], 'z': z[keep], 'kind': kind[keep],
            'types': dict(zip(*np.unique(first, return_counts=True)))}


def _read() -> tuple[Catalog, dict]:
    from .src_6dfgs import _filled
    table = tap.query_votable_by_ra(tap.HEASARC_TAP, COLUMNS, 'milliquas', RA_STEP_DEG, where=WHERE)
    cols = select(*(_filled(table[c]) for c in ('name', 'ra', 'dec', 'broad_type', 'redshift')))
    cat = Catalog.build('milliquas', cols['ra'], cols['dec'], cols['z'], cols['kind'], cols['id'])
    # Rows repeating a name AND position are one object listed twice: keep the first.
    _, first = np.unique(cat.uid, return_index=True)
    repeated = len(cat) - len(first)
    cat = cat.select(np.sort(first))
    if not EXPECTED_KEPT[0] <= len(cat) <= EXPECTED_KEPT[1]:
        raise SystemExit(f'Milliquas: {len(cat)} rows kept, outside the expected {EXPECTED_KEPT}')
    return cat, {'rows_read': len(table), 'kept': len(cat), 'repeated_rows_dropped': repeated,
                 'first_letter_counts': {k: int(v) for k, v in cols['types'].items()}}


def load(sample: bool) -> tuple[Catalog, dict]:
    """One query in every mode; read once, then cached (cache.py)."""
    return cache.cached_catalog('milliquas', [], __file__, _read,
                                fixed_identity=f'{tap.HEASARC_TAP}|milliquas|{COLUMNS}|{WHERE}|{RA_STEP_DEG}')
