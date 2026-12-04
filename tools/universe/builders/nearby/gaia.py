"""Gaia DR3 queries, against either of two services.

The ESA Gaia archive is the catalogue's home; IRSA mirrors the same table.
Both are implemented because either can be unavailable (the ESA archive
refused every anonymous query in the DR4 release week, DATA-DESIGN 2.3):
``fetch_first_available`` tries them in order and reports which answered.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

from tools.universe.builders.nearby import tap
from tools.universe.builders.nearby.net import FetchError

IRSA = tap.TapService("IRSA", "https://irsa.ipac.caltech.edu/TAP", "csv", use_async=False)
# The ESA archive caps synchronous answers at 2,000 rows; real queries go async.
ESA = tap.TapService("ESA Gaia archive", "https://gea.esac.esa.int/tap-server/tap", "csv", use_async=True)

SERVICES = {"irsa": IRSA, "esa": ESA}
SOURCE_TABLE = {"irsa": "gaia_dr3_source", "esa": "gaiadr3.gaia_source"}

# parallax_over_error is the archive's own value, the one a "parallax_over_error > N" condition
# selects on; parallax / parallax_error recomputed from the printed columns can differ from it.
COLUMNS = ("source_id", "ra", "dec", "parallax", "parallax_error", "phot_g_mean_mag", "bp_rp", "ruwe",
           "parallax_over_error")

# Gaia source_id = HEALPix level-12 nested index x 2^35 + ..., so the top
# bits are the level-0 pixel (0-11) and the top bits below those the level-1
# pixel (Gaia DR3 documentation, gaia_source.source_id). Splitting a query by
# level-1 pixel gives 48 sky patches of equal area, each a range of the
# indexed primary key.
_LEVEL1_SHIFT = 57
N_SKY_CHUNKS = 48


def sky_chunk_condition(chunk: int) -> str:
    """ADQL condition selecting one of the 48 equal-area sky patches."""
    if not 0 <= chunk < N_SKY_CHUNKS:
        raise ValueError(f"chunk {chunk} outside 0..{N_SKY_CHUNKS - 1}")
    lo = chunk << _LEVEL1_SHIFT
    hi = ((chunk + 1) << _LEVEL1_SHIFT) - 1
    return f"source_id BETWEEN {lo} AND {hi}"


def select(service_key: str, where: str) -> str:
    """The ADQL for the builder's columns under one condition."""
    return f"SELECT {', '.join(COLUMNS)} FROM {SOURCE_TABLE[service_key]} WHERE {where}"


def _typed(columns: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    out = {"source_id": tap.as_int(columns["source_id"])}
    for name in COLUMNS[1:]:
        out[name] = tap.as_float(columns[name])
    return out


def fetch(service_key: str, where: str, *, cache: Path, chunked: bool, log=print) -> dict[str, np.ndarray]:
    """All rows matching ``where`` from one service, as typed columns.

    ``chunked`` splits the sky into 48 patches so no single answer is large
    and a failure costs one patch, not the whole download.
    """
    service = SERVICES[service_key]
    conditions = ([f"{where} AND {sky_chunk_condition(c)}" for c in range(N_SKY_CHUNKS)]
                  if chunked else [where])
    parts = []
    for i, condition in enumerate(conditions):
        parts.append(_typed(tap.query(service, select(service_key, condition), cache=cache)))
        if chunked and (i + 1) % 12 == 0:
            log(f"    {service.name}: {i + 1}/{len(conditions)} sky patches, "
                f"{sum(len(p['source_id']) for p in parts):,} rows so far")
    return {name: np.concatenate([p[name] for p in parts]) for name in COLUMNS}


def fetch_first_available(order: list[str], where: str, *, cache: Path, chunked: bool,
                          log=print) -> tuple[dict[str, np.ndarray], str]:
    """Try each service in ``order``; return (columns, key of the one that answered)."""
    failures = []
    for key in order:
        try:
            return fetch(key, where, cache=cache, chunked=chunked, log=log), key
        except (FetchError, tap.TapError) as e:
            failures.append(f"{SERVICES[key].name}: {e}")
            log(f"    {SERVICES[key].name} did not answer: {str(e)[:300]}")
    raise FetchError("no Gaia DR3 service answered: " + " | ".join(failures))
