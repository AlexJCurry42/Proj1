"""Andromeda's real stars (andromeda_stars): the PHAT catalogue.

Survey: the Panchromatic Hubble Andromeda Treasury (PHAT; Dalcanton et al.
2012, ApJS 200, 18; photometry Williams et al. 2014, ApJS 215, 9), 117
million stars over about a third of M31's star-forming disc, served by
NOIRLab's Astro Data Lab as phat_v2.phot_mod (probe run 47291251978; VizieR
did not answer from runners, the MAST files are per-brick FITS of many GB).
MAST HLSP 10.17909/T91S30.

Selection (stated in every header):
  - F814W < the query limit, f814w_gst = 1 (passes the PHAT "good star"
    criteria in F814W, Williams et al. 2014) and inside_brick = 1 (the
    brick's own area, so stars in the overlaps between bricks are counted
    once);
  - Milky Way foreground stars removed: a PHAT star within 1 arcsec of a
    Gaia DR3 source whose parallax or proper motion is measured at more
    than 5 sigma is a star of our Galaxy (M31's own stars have no measurable
    parallax or proper motion at Gaia's precision);
  - the brightest first, by F814W.
Per star: absolute F814W magnitude M = m - mu, mu from M31's LVDB distance,
no extinction correction; colour F475W - F814W where F475W also passes its
good-star criteria, else "no colour"; depth modelled (galaxy_geometry).
"""

from __future__ import annotations

import math

import numpy as np

from tools.universe.builders.nearby import gaia, tap

DATALAB = tap.TapService("NOIRLab Astro Data Lab", "https://datalab.noirlab.edu/tap", "csv", use_async=False)
PHAT_TABLE = "phat_v2.phot_mod"
PHAT_COLUMNS = ("ra", "dec", "f475w_vega", "f814w_vega", "f475w_gst", "f814w_gst", "brick")
GAIA_RADIUS_DEG = 1.6           # covers every PHAT brick around M31's centre
MATCH_ARCSEC = 1.0
FOREGROUND_SIGMA = 5.0


def phat_where(f814w_limit: float, sample: bool) -> str:
    where = f"f814w_vega < {f814w_limit:g} AND f814w_gst = 1 AND inside_brick = 1"
    return where + (" AND brick = 9" if sample else "")


def fetch_phat(f814w_limit: float, *, cache, sample: bool) -> tuple[dict, str]:
    where = phat_where(f814w_limit, sample)
    cols = tap.query(DATALAB, f"SELECT {', '.join(PHAT_COLUMNS)} FROM {PHAT_TABLE} WHERE {where}", cache=cache,
                     timeout=1800.0)
    return {k: tap.as_float(cols[k]) for k in PHAT_COLUMNS}, where


def fetch_gaia_field(ra0: float, dec0: float, *, cache) -> dict:
    """Gaia DR3 sources around M31 (IRSA) with parallax and proper motion."""
    names = ("ra", "dec", "parallax", "parallax_error", "pmra", "pmra_error", "pmdec", "pmdec_error")
    adql = (f"SELECT {', '.join(names)} FROM gaia_dr3_source WHERE "
            f"CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', {ra0:.6f}, {dec0:.6f}, {GAIA_RADIUS_DEG})) = 1 "
            "AND parallax IS NOT NULL")
    cols = tap.query(gaia.IRSA, adql, cache=cache)
    return {k: tap.as_float(cols[k]) for k in names}


def foreground_mask(gaia_rows: dict) -> np.ndarray:
    """Gaia sources that are Milky Way stars: parallax or proper motion above FOREGROUND_SIGMA."""
    plx = gaia_rows["parallax"] / gaia_rows["parallax_error"]
    pm = np.hypot(gaia_rows["pmra"] / gaia_rows["pmra_error"], gaia_rows["pmdec"] / gaia_rows["pmdec_error"])
    return (np.nan_to_num(plx) > FOREGROUND_SIGMA) | (np.nan_to_num(pm) > FOREGROUND_SIGMA)


def match_foreground(phat: dict, gaia_rows: dict) -> np.ndarray:
    """Mask of PHAT rows within MATCH_ARCSEC of a foreground Gaia star (grid search, no scipy)."""
    fg = foreground_mask(gaia_rows)
    gra, gdec = gaia_rows["ra"][fg], gaia_rows["dec"][fg]
    out = np.zeros(len(phat["ra"]), dtype=bool)
    if not len(gra):
        return out
    cell = 2.0 * MATCH_ARCSEC / 3600.0
    cosd = math.cos(math.radians(float(np.median(phat["dec"]))))
    key = lambda ra, dec: (np.floor(ra * cosd / cell).astype(np.int64), np.floor(dec / cell).astype(np.int64))
    gx, gy = key(gra, gdec)
    buckets: dict = {}
    for j, k in enumerate(zip(gx.tolist(), gy.tolist())):
        buckets.setdefault(k, []).append(j)
    px, py = key(phat["ra"], phat["dec"])
    lim = (MATCH_ARCSEC / 3600.0) ** 2
    for i in range(len(px)):
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for j in buckets.get((int(px[i]) + dx, int(py[i]) + dy), ()):
                    if ((phat["ra"][i] - gra[j]) * cosd) ** 2 + (phat["dec"][i] - gdec[j]) ** 2 < lim:
                        out[i] = True
    return out


def distance_modulus(dist_pc: float) -> float:
    return 5.0 * math.log10(dist_pc / 10.0)


def select(phat: dict, foreground: np.ndarray, count: int) -> tuple[dict, dict]:
    usable = np.isfinite(phat["f814w_vega"]) & np.isfinite(phat["ra"]) & (phat["f814w_vega"] < 90)
    keep = usable & ~foreground
    idx = np.flatnonzero(keep)
    order = idx[np.lexsort((phat["dec"][idx], phat["ra"][idx], phat["f814w_vega"][idx]))][:count]
    dropped = {"no F814W": int((~usable).sum()), "Milky Way foreground (Gaia parallax or proper motion)":
               int((usable & foreground).sum()), "beyond the count": max(0, len(idx) - count)}
    return {k: v[order] for k, v in phat.items()}, dropped


def colour(rows: dict) -> np.ndarray:
    good = (rows["f475w_gst"] == 1) & (rows["f475w_vega"] < 90)
    return np.where(good, rows["f475w_vega"] - rows["f814w_vega"], np.nan)
