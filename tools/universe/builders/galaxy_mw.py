"""The Milky Way's real stars (milkyway_stars): Gaia DR3 beyond stars_near.

Selection (stated in every file's header):
  - Gaia DR3 from IRSA (the ESA archive as fallback), the access path and
    on-disk cache the stars_near builder uses (nearby/gaia.py), the sky in
    48 equal-area patches;
  - trustworthy distances: parallax_over_error > 10 (parallax known to
    better than 10 percent, so 1/parallax is a fair distance) and RUWE < 1.4
    (a good single-star astrometric fit; Lindegren et al. 2021, A&A 649, A2),
    the cut stars_near uses;
  - beyond the 100 pc of stars_near: parallax <= 10 mas (rule H7);
  - not the naked-eye stars of stars_bright (rule H7): every Gaia star that
    matches a Hipparcos star of that layer's selection (Hp < 6.5,
    parallax > 0.31 mas) within 60 arcsec and 0.75 mag is left out;
  - the brightest first: ranked by apparent G, cut at the count asked for
    (the stars beyond the cut are the next tiers to add when more real stars
    are wanted).
Distance 1/parallax; absolute magnitude M_G = G + 5 log10(parallax/100 mas),
no extinction correction (stated: dust makes distant stars look fainter and
redder than they are); Gaia's small parallax zero-point offset is not
corrected (Lindegren et al. 2021, A&A 649, A4).
"""

from __future__ import annotations

import numpy as np

from tools.universe.builders import stars_bright
from tools.universe.builders.nearby import adapter, gaia, hipparcos, starmath

NEAR_PARALLAX_MAS = 10.0
QUALITY_WHERE = "parallax_over_error > 10 AND ruwe < 1.4"
MIN_PARALLAX_OVER_ERROR = 10.0
# The archive selects on its stored parallax_over_error (single precision, from unrounded
# values); parallax and parallax_error come back as printed, so the ratio recomputed here
# can sit a hair below 10 for stars at the limit. 0.1 percent (ratio >= 9.99) covers the
# rounding of a few significant digits; a ratio below about 9.9 is a real fault and fails.
RATIO_TOLERANCE = 1e-3


def gaia_where(g_limit: float) -> str:
    return f"parallax <= {NEAR_PARALLAX_MAS:g} AND {QUALITY_WHERE} AND phot_g_mean_mag < {g_limit:g}"


def fetch(g_limit: float, *, cache, services, sample: bool, log) -> tuple[dict, str, str]:
    """Gaia rows of the selection (one sky patch with sample); (columns, service key, where)."""
    where = gaia_where(g_limit) + (f" AND {gaia.sky_chunk_condition(20)}" if sample else "")
    g, service = gaia.fetch_first_available(services, where, cache=cache, chunked=not sample, log=log)
    return g, service, where


def parallax_quality(rows: dict) -> tuple[bool, str]:
    """Check every row meets the selection's parallax_over_error > 10. When the archive's own
    column is present it must be > 10 and the recomputed parallax/parallax_error must agree with
    it to RATIO_TOLERANCE; otherwise the recomputed ratio must be >= 10 * (1 - RATIO_TOLERANCE).
    Returns (pass, detail): failing rows, smallest ratio, missing or non-positive errors."""
    plx = np.asarray(rows["parallax"], dtype=np.float64)
    err = np.asarray(rows["parallax_error"], dtype=np.float64)
    bad_err = ~np.isfinite(err) | (err <= 0)
    with np.errstate(divide="ignore", invalid="ignore"):
        ratio = np.where(bad_err, np.nan, plx / err)
    fail = bad_err | ~np.isfinite(ratio)
    archive = rows.get("parallax_over_error")
    if archive is not None:
        archive = np.asarray(archive, dtype=np.float64)
        with np.errstate(invalid="ignore"):
            fail |= ~(archive > MIN_PARALLAX_OVER_ERROR)
            fail |= ~(np.abs(ratio - archive) <= RATIO_TOLERANCE * archive)
        basis = "archive parallax_over_error > 10, recomputed within 0.1 percent of it"
    else:
        with np.errstate(invalid="ignore"):
            fail |= ~(ratio >= MIN_PARALLAX_OVER_ERROR * (1 - RATIO_TOLERANCE))
        basis = "recomputed parallax/parallax_error >= 9.99 (0.1 percent rounding tolerance)"
    smallest = f"{np.nanmin(ratio):.5f}" if np.isfinite(ratio).any() else "none"
    detail = (f"{basis}; {int(fail.sum())} of {len(plx)} fail, smallest ratio {smallest}, "
              f"parallax_error missing {int((~np.isfinite(err)).sum())}, non-positive {int((err <= 0).sum())}")
    if archive is not None:
        detail += f", smallest archive value {np.nanmin(archive):.5f}" if np.isfinite(archive).any() else ""
    return not bool(fail.any()), detail


def naked_eye_hipparcos(*, cache, sample_condition: str | None) -> dict:
    """The Hipparcos rows of stars_bright's selection (before it removes stars_near's)."""
    where = stars_bright.HIP_WHERE + (f" AND {sample_condition}" if sample_condition else "")
    return hipparcos.fetch_bright(where, cache=cache)


def matches_hipparcos(g: dict, hip: dict) -> np.ndarray:
    """Mask of Gaia rows that are one of the Hipparcos stars (the stars_bright rule:
    within 60 arcsec and 0.75 mag)."""
    out = np.zeros(len(g["ra"]), dtype=bool)
    bright = np.flatnonzero(g["phot_g_mean_mag"] < stars_bright.NAKED_EYE_HP + 1.0)
    if not len(bright):
        return out
    gv = adapter.unit_vector(g["ra"][bright], g["dec"][bright])
    hv = adapter.unit_vector(hip["ra"], hip["dec"])
    cos_r = np.cos(np.radians(stars_bright.MATCH_RADIUS_DEG))
    for i in range(len(hip["ra"])):
        near = (gv @ hv[i] > cos_r) & (np.abs(g["phot_g_mean_mag"][bright] - hip["hip_mag"][i]) < stars_bright.MATCH_MAG)
        out[bright[near]] = True
    return out


def select(g: dict, hip: dict, count: int) -> tuple[dict, dict]:
    """Drop rows without G or a positive parallax and the naked-eye stars, rank by G, keep `count`.
    Returns (kept columns in rank order, counts of what was dropped)."""
    usable = np.isfinite(g["phot_g_mean_mag"]) & np.isfinite(g["parallax"]) & (g["parallax"] > 0)
    if len(np.unique(g["source_id"])) != len(g["source_id"]):
        raise ValueError("Gaia answer has duplicate source_id values")
    naked = matches_hipparcos(g, hip) & usable
    keep = usable & ~naked
    order = np.flatnonzero(keep)[np.lexsort((g["source_id"][keep], g["phot_g_mean_mag"][keep]))]
    ranked = order[:count]
    dropped = {"no G or parallax": int((~usable).sum()), "naked-eye (in stars_bright)": int(naked.sum()),
               "beyond the count": max(0, len(order) - count)}
    return {name: column[ranked] for name, column in g.items()}, dropped


def physical(rows: dict) -> dict:
    """Positions (ICRS pc from the SSB), distance, absolute G and colour of selected rows."""
    return {"xyz": starmath.positions_pc(rows["ra"], rows["dec"], rows["parallax"]),
            "dist": starmath.distance_pc(rows["parallax"]),
            "abs_g": starmath.absolute_mag(rows["phot_g_mean_mag"], rows["parallax"]),
            "bp_rp": rows["bp_rp"], "g": rows["phot_g_mean_mag"]}
