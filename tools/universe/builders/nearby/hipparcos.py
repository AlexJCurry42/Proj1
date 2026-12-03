"""Hipparcos queries (HEASARC TAP).

``hipnewcat`` is the new reduction (van Leeuwen 2007, A&A 474, 653). It
supplies the brightest nearby stars, which Gaia DR3 saturates on or lists
without a usable parallax (Sirius, Alpha Centauri A and B, Vega ...).
HEASARC answers only in binary VOTable (DATA-DESIGN section 8); schema and
access verified by the probe, run 47071481167.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

from tools.universe.builders.nearby import tap

HEASARC = tap.TapService("HEASARC", "https://heasarc.gsfc.nasa.gov/xamin/vo/tap", "votable", use_async=False)

NEW_REDUCTION_TABLE = "hipnewcat"
MAIN_TABLE = "hipparcos"


def fetch_bright(where: str, *, cache: Path, extra: tuple[str, ...] = ()) -> dict[str, np.ndarray]:
    """hip_number, ra, dec (J1991.25, ICRS), parallax, parallax_error (mas), hip_mag of matching rows,
    plus any further float columns named in ``extra`` (bv_color, ...), from the same query."""
    names = ("hip_number", "ra", "dec", "parallax", "parallax_error", "hip_mag") + tuple(extra)
    adql = f"SELECT {', '.join(names)} FROM {NEW_REDUCTION_TABLE} WHERE {where}"
    cols = tap.query(HEASARC, adql, cache=cache)
    return {name: tap.as_float(cols[name]) for name in names}
