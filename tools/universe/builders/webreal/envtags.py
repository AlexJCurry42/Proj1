"""Environment tags of the measured galaxies, through the SHARED classifier.

The method is tools/universe/builders/environment.py (owned by the fill
engineer, the same code tags the simulated fill); this module supplies what
only the measured catalogue knows:

  * expected density: the coverage model's n_exp (density.py), the same field
    completeness.npz describes. By default it is interpolated LINEARLY IN
    DISTANCE between shell centres within each HEALPix pixel ("smooth"), so
    a steep real n(r) does not put a density-contrast step at every shell
    edge (the fill engineer's warning); "step" is the per-shell value
    (skyshells.expected_density), kept for the comparison in the report;
  * calibration cells: well-covered sky only (completeness > 0.8, as agreed);
  * tag mask: a galaxy is classified only where the local completeness is
    at least MIN_COMPLETENESS (chosen from the measured point fractions per
    completeness bin; see the running note) - below it the sampling is so
    much sparser than n_target assumes that shot noise decides the class.
    The shared module additionally leaves unclassified every galaxy whose
    R_s neighbourhood is less than 95% surveyed (about 1.6 R_s from an edge).
"""

from __future__ import annotations

import numpy as np

from tools.universe.builders import environment, skyshells
from . import density

MIN_COMPLETENESS = 0.5
WELL_COVERED = 0.8


def smooth_expected_density(coverage: density.Coverage):
    """Callable (M, 3) -> n_exp, linear in r between shell centres per pixel."""
    edges = coverage.edges
    centres = 0.5 * (edges[:-1] + edges[1:])
    n_exp = coverage.n_exp.astype(np.float32)
    k_count = len(centres)

    def at(xyz: np.ndarray) -> np.ndarray:
        xyz = np.asarray(xyz, dtype=np.float64)
        r = np.sqrt(np.einsum('ij,ij->i', xyz, xyz))
        pix = skyshells.pixel_index(xyz, density.NSIDE)
        t = np.interp(r, centres, np.arange(k_count, dtype=np.float64))
        k0 = np.minimum(np.floor(t).astype(np.int64), k_count - 1)
        k1 = np.minimum(k0 + 1, k_count - 1)
        w = (t - k0).astype(np.float32)
        out = (1 - w) * n_exp[k0, pix] + w * n_exp[k1, pix]
        out[(r < edges[0]) | (r >= edges[-1])] = 0.0
        return out
    return at


def classify(xyz: np.ndarray, coverage: density.Coverage, expected: str = 'smooth',
             min_completeness: float = MIN_COMPLETENESS, log=print) -> dict:
    """Tags for every point (cls bits), env_point_fractions, and diagnostics."""
    edges, nside = coverage.edges, density.NSIDE
    if expected == 'smooth':
        expected_fn = smooth_expected_density(coverage)
    elif expected == 'step':
        expected_fn = skyshells.expected_density(edges, coverage.n_target, coverage.completeness, nside)
    else:
        raise ValueError(expected)
    comp_map = skyshells.ShellSkyMap(edges, coverage.completeness, nside, outside=0.0)
    point_comp = comp_map.at(xyz)
    result = environment.classify_environment(
        xyz, edges, coverage.n_target, expected_density=expected_fn,
        calibration_mask=lambda c: comp_map.at(c) > WELL_COVERED,
        tag_mask=lambda p: comp_map.at(p) >= min_completeness, log=log)
    bits = environment.cls_environment_bits(result.code, result.classified)

    # env_point_fractions: per shell, classified galaxies in well-covered sky.
    shell = skyshells.shell_index(np.sqrt(np.einsum('ij,ij->i', xyz, xyz)), edges)
    good = result.classified & (point_comp > WELL_COVERED)
    k_count = len(edges) - 1
    table = np.zeros((k_count, 4))
    np.add.at(table, (shell[good], result.code[good]), 1.0)
    totals = table.sum(axis=1, keepdims=True)
    fractions = np.where(totals > 0, table / np.maximum(totals, 1), np.nan)
    fractions[~result.shell_classified] = np.nan

    # Evidence for the completeness cut: fractions by completeness bin, using
    # every galaxy the shared module could tag (cut not applied here).
    by_completeness = []
    in_shell = result.shell_classified[np.clip(shell, 0, k_count - 1)] & (shell >= 0)
    for lo, hi in ((0.0, 0.2), (0.2, 0.35), (0.35, 0.5), (0.5, 0.65), (0.65, 0.8), (0.8, 1.01)):
        sel = result.classified & in_shell & (point_comp >= lo) & (point_comp < hi)
        f = np.bincount(result.code[sel], minlength=4) / max(int(sel.sum()), 1)
        by_completeness.append({'completeness': [lo, hi], 'tagged': int(sel.sum()),
                                'void_wall_filament_node': [round(float(x), 4) for x in f]})
    # Evidence for step edges at shell boundaries (the fill engineer's warning):
    # fractions of classified galaxies near the inner edge, the middle and the
    # outer edge of their shells, all classified shells together.
    r = np.sqrt(np.einsum('ij,ij->i', xyz, xyz))
    k = np.clip(shell, 0, k_count - 1)
    t = (r - edges[k]) / (edges[k + 1] - edges[k])
    by_position = {}
    for name, lo, hi in (('inner_15%', 0.0, 0.15), ('middle_70%', 0.15, 0.85), ('outer_15%', 0.85, 1.0)):
        sel = result.classified & (t >= lo) & (t < hi)
        f = np.bincount(result.code[sel], minlength=4) / max(int(sel.sum()), 1)
        by_position[name] = [round(float(x), 4) for x in f]
    classified_shells = np.flatnonzero(result.shell_classified)
    report = {
        'expected_density': expected, 'min_completeness': min_completeness,
        'classified_points': int(result.classified.sum()),
        'classified_to_mpc': float(edges[classified_shells[-1] + 1]) if len(classified_shells) else 0.0,
        'point_fractions_all': [round(float(x), 4) for x in
                                np.bincount(result.code[result.classified], minlength=4)
                                / max(int(result.classified.sum()), 1)],
        'by_completeness': by_completeness, 'by_position_in_shell': by_position, 'bands': [list(map(float, b)) for b in result.bands],
        'smoothing_mpc': result.smoothing_mpc.tolist(), 'threshold': result.threshold.tolist(),
        'volume_fractions': result.volume_fractions.tolist(),
    }
    return {'bits': bits, 'code': result.code, 'classified': result.classified,
            'env_point_fractions': fractions.astype(np.float32), 'report': report}
