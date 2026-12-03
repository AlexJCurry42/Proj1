"""The one place where the real-web builder touches the shared foundation.

Everything the builder needs from `tools/universe` (the cosmology, frames,
sampling tiers, the UPC1 writer, the build id) goes through the functions
below, so the rest of the package never imports the foundation directly.
"""

from __future__ import annotations

import os
import time
from pathlib import Path

import numpy as np

from tools.universe import cosmo, frames, tiers, upc

C_KMS = cosmo.C_KMS
H0_KMS_MPC = cosmo.H0
_Z_GRID_MAX = 20.0

# ---------------------------------------------------------------- cosmology

_distance_table: tuple[np.ndarray, np.ndarray] | None = None


def _table() -> tuple[np.ndarray, np.ndarray]:
    """The foundation's comoving distance on a fine log(1+z) grid: 17 M
    objects are then one interpolation (exact to well under 1e-3 Mpc)."""
    global _distance_table
    if _distance_table is None:
        grid = np.expm1(np.linspace(0.0, np.log1p(_Z_GRID_MAX), 20001))
        _distance_table = (grid, np.asarray(cosmo.comoving_distance(grid), dtype=np.float64))
    return _distance_table


def comoving_distance_mpc(z: np.ndarray) -> np.ndarray:
    """Comoving distance in Mpc for redshift(s) 0 <= z <= 20 (the one cosmology)."""
    grid, distance = _table()
    return np.interp(np.asarray(z, dtype=np.float64), grid, distance)


def redshift_at_distance(d_mpc: np.ndarray) -> np.ndarray:
    grid, distance = _table()
    return np.interp(np.asarray(d_mpc, dtype=np.float64), distance, grid)


# ------------------------------------------------------------------- frames

ICRS_TO_GALACTIC = np.asarray(frames.ICRS_TO_GALACTIC)


def unit_vectors(ra_deg: np.ndarray, dec_deg: np.ndarray) -> np.ndarray:
    """ICRS unit vectors, shape (N, 3)."""
    return frames.unit_vector(np.asarray(ra_deg, dtype=np.float64), np.asarray(dec_deg, dtype=np.float64))


def galactic_to_icrs_unit(l_deg: float, b_deg: float) -> np.ndarray:
    return ICRS_TO_GALACTIC.T @ frames.unit_vector(l_deg, b_deg)


def galactic_lb(vectors: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Galactic longitude and latitude in degrees of ICRS unit vectors (N, 3)."""
    g = vectors @ ICRS_TO_GALACTIC.T
    return np.degrees(np.arctan2(g[:, 1], g[:, 0])) % 360.0, np.degrees(np.arcsin(np.clip(g[:, 2], -1, 1)))


# -------------------------------------------------------------------- tiers

TIER_EDGES = tuple(tiers.TIER_FRACTIONS)
TIER_NAMESPACE = 'web_real'


def tier_uniform(uid: np.ndarray) -> np.ndarray:
    """The deterministic uniform u in [0, 1) of a point, from its stable id."""
    return tiers.uniform(np.asarray(uid, dtype=np.uint64), TIER_NAMESPACE)


# -------------------------------------------------------------- point files

def pack_cls(kind: np.ndarray, source: np.ndarray, env_bits: np.ndarray | None = None,
             group_compressed: np.ndarray | bool = False,
             distance_independent: np.ndarray | bool = False) -> np.ndarray:
    """cls words of real points (A4, U3).

    `env_bits` are the environment bits from the shared
    environment.cls_environment_bits (bits 3-4 and 7; zero where not
    classified); None leaves every point unclassified (bit 7 clear).
    """
    c = upc.make_cls(np.asarray(kind, dtype=np.int64), source=np.asarray(source, dtype=np.int64),
                     group_compressed=group_compressed, distance_independent=distance_independent)
    if env_bits is not None:
        env_bits = np.asarray(env_bits, dtype=np.uint16)
        if np.any(env_bits & ~np.uint16(0x98)):
            raise ValueError('environment bits outside bits 3, 4 and 7')
        c = c | env_bits
        upc.check_cls(c)
    return c


def lattice(center: tuple[float, float, float], step: float):
    return upc.Lattice(center, step)


def write_point_file(path: Path, *, layer: str, tier: int, fraction: tuple[float, float],
                     lattice_obj, xyz: np.ndarray, cls: np.ndarray, source: str, license_text: str,
                     credit_ids: list[str], extra: dict | None = None) -> dict:
    """Write one UPC1 file of real points (Mpc, SSB origin)."""
    return upc.write_upc(path, layer=layer, tier=tier, fraction=[float(fraction[0]), float(fraction[1])],
                         unit='Mpc', origin='SSB', lattice=lattice_obj, v=lattice_obj.quantise(xyz),
                         cls=cls, simulated=False, source=source, license=license_text,
                         credit_ids=list(credit_ids), build=build_id(), extra=extra)


def read_point_file(path: Path):
    """(header, positions (N, 3) Mpc, cls) of a UPC1 file."""
    pf = upc.read_upc(path)
    return pf.header, pf.positions(), pf.cls


def build_id() -> str:
    """The build id every header names: $UNIVERSE_BUILD (set by universe-build.yml),
    or for development runs today's date with an all-zero hash, which the
    format accepts and which no real build (hash of its inputs) will carry."""
    return os.environ.get('UNIVERSE_BUILD') or time.strftime('u-%Y%m%d-0000000', time.gmtime())


# ------------------------------------------------ shared classifier modules
# tools/universe/builders/environment.py and cic.py (owned by the fill
# engineer) are on the branch but not yet called by this builder (deferred).
