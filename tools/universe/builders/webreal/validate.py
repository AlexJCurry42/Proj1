"""Checks that must pass before anything is written.

Demo set: finite positions inside the lattice, every point beyond the Local
Volume hand-over radius, and a known structure where it should be: the Coma
cluster (Abell 1656, RA 194.95, Dec +27.98, z = 0.0231; DATA-DESIGN.md 7.2)
must stand out as a strong overdensity at its redshift distance. Coma's
members span about +-12 Mpc in redshift distance (its fingers of God are not
yet compressed), so the check counts points within 1 degree of the centre and
15 Mpc of the expected distance and compares their sky density with the same
distance range in a 3-8 degree annulus.
"""

from __future__ import annotations

import numpy as np

from . import adapter, corrections

COMA_RA, COMA_DEC, COMA_Z = 194.95, 27.98, 0.0231
COMA_MIN_CONTRAST = 5.0
LATTICE_MAX_MPC = 32767 * 0.5


def coma_contrast(unit: np.ndarray, distance: np.ndarray) -> tuple[float, float, int]:
    """(expected distance, sky-density contrast, points in the core) for Coma."""
    centre = adapter.unit_vectors(np.array([COMA_RA]), np.array([COMA_DEC]))
    expected = float(corrections.distances(np.array([COMA_Z]), centre, corrections.MODELS[0])[0])
    sep = np.degrees(np.arccos(np.clip(unit @ centre[0], -1, 1)))
    shell = np.abs(distance - expected) < 15.0
    core = int(np.count_nonzero(shell & (sep < 1.0)))
    ring = int(np.count_nonzero(shell & (sep > 3.0) & (sep < 8.0)))
    area_core = 2 * np.pi * (1 - np.cos(np.radians(1.0)))
    area_ring = 2 * np.pi * (np.cos(np.radians(3.0)) - np.cos(np.radians(8.0)))
    contrast = (core / area_core) / max(ring / area_ring, 1e-9)
    return expected, float(contrast), core


def run_checks(cat, xyz: np.ndarray, distance: np.ndarray, sample: bool) -> dict:
    lines, failed = [], []

    def check(ok: bool, text: str) -> None:
        lines.append(('PASS ' if ok else 'FAIL ') + text)
        if not ok:
            failed.append(text)

    check(bool(np.isfinite(xyz).all()), 'all positions finite')
    check(float(np.abs(xyz).max(initial=0)) < LATTICE_MAX_MPC,
          f'all coordinates inside the int16 lattice (max |x| {np.abs(xyz).max(initial=0):.0f} Mpc)')
    check(float(distance.min(initial=np.inf)) >= 3.0, 'no point inside the 3 Mpc hand-over radius')
    expected, contrast, core = coma_contrast(xyz / distance[:, None], distance)
    text = (f'Coma cluster: {core} points within 1 deg and 15 Mpc of {expected:.1f} Mpc, '
            f'sky-density contrast {contrast:.1f} against a 3-8 deg annulus (need > {COMA_MIN_CONTRAST})')
    if sample:
        lines.append('INFO (sample run, not enforced) ' + text)
    else:
        check(contrast > COMA_MIN_CONTRAST and core >= 20, text)
    return {'lines': lines, 'failed': failed}
