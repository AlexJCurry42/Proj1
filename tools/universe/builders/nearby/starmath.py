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

from tools.universe import upc
from tools.universe.builders.nearby import adapter

ATTR_SCALES = {"abs_g": upc.SCALE_ABS_G, "bp_rp": upc.SCALE_BP_RP}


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
    """Values to u8 bins of the named block (NaN -> missing; refused where the block has none)."""
    return upc.to_bins(values, ATTR_SCALES[name])


def decode(name: str, bins: np.ndarray) -> np.ndarray:
    """u8 bins back to values (NaN for the missing bin): what the engine computes."""
    return upc.from_bins(bins, ATTR_SCALES[name])


def angular_sep_deg(ra1, dec1, ra2, dec2) -> np.ndarray:
    """Great-circle separation in degrees (broadcasting)."""
    a = adapter.unit_vector(ra1, dec1)
    b = adapter.unit_vector(ra2, dec2)
    return np.degrees(np.arccos(np.clip((a * b).sum(axis=-1), -1.0, 1.0)))
