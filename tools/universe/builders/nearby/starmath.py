"""Star positions, absolute magnitudes and the u8 attribute bins of the star files.

The bins are the approved blocks of contract update U1 (decode:
value = min + bin / max_bin * (max - min)):
  abs_g  absolute G magnitude, min -5, max 20, max_bin 255
         encode bin = round((M_G + 5) / 25 * 255), clamped to 0..255
  bp_rp  Gaia BP-RP colour, min -0.5, max 4.5, max_bin 254, missing 255
         encode bin = round((BP-RP + 0.5) / 5 * 254), clamped to 0..254; 255 = no colour measured
"""

from __future__ import annotations

import numpy as np

from tools.universe.builders.nearby import adapter

ATTR_SCALES = {
    "abs_g": {"min": -5.0, "max": 20.0, "max_bin": 255},
    "bp_rp": {"min": -0.5, "max": 4.5, "max_bin": 254, "missing": 255},
}


def distance_pc(parallax_mas: np.ndarray) -> np.ndarray:
    """1/parallax. Bias is below 1% at parallax/error > 10 (DATA-DESIGN 2.3)."""
    return 1000.0 / np.asarray(parallax_mas, dtype=np.float64)


def absolute_mag(apparent: np.ndarray, parallax_mas: np.ndarray) -> np.ndarray:
    """M = m + 5 log10(parallax / 100 mas); no extinction correction (negligible within 100 pc)."""
    return np.asarray(apparent, dtype=np.float64) + 5.0 * np.log10(np.asarray(parallax_mas) / 100.0)


def positions_pc(ra_deg, dec_deg, parallax_mas) -> np.ndarray:
    """ICRS Cartesian positions in pc, origin the Solar System barycentre."""
    return adapter.unit_vector(ra_deg, dec_deg) * distance_pc(parallax_mas)[:, None]


def encode(name: str, values: np.ndarray) -> np.ndarray:
    """Values to u8 bins of the named block (NaN -> missing, where the block has one)."""
    scale = ATTR_SCALES[name]
    values = np.asarray(values, dtype=np.float64)
    span = scale["max"] - scale["min"]
    bins = np.clip(np.rint((values - scale["min"]) / span * scale["max_bin"]), 0, scale["max_bin"])
    missing = ~np.isfinite(values)
    if missing.any():
        if "missing" not in scale:
            raise ValueError(f"{name}: {int(missing.sum())} values are not finite and the block has no missing bin")
        bins = np.where(missing, scale["missing"], bins)
    return bins.astype(np.uint8)


def decode(name: str, bins: np.ndarray) -> np.ndarray:
    """u8 bins back to values (NaN for the missing bin): what the engine computes."""
    scale = ATTR_SCALES[name]
    bins = np.asarray(bins)
    values = scale["min"] + bins.astype(np.float64) / scale["max_bin"] * (scale["max"] - scale["min"])
    if "missing" in scale:
        values = np.where(bins == scale["missing"], np.nan, values)
    return values


def angular_sep_deg(ra1, dec1, ra2, dec2) -> np.ndarray:
    """Great-circle separation in degrees (broadcasting)."""
    a = adapter.unit_vector(ra1, dec1)
    b = adapter.unit_vector(ra2, dec2)
    return np.degrees(np.arccos(np.clip((a * b).sum(axis=-1), -1.0, 1.0)))
