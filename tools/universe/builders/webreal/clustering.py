"""Counts-in-cells calibration arrays for completeness.npz (message 3, item 3).

The statistic itself is the shared module tools/universe/builders/cic.py
(owned by the fill engineer); this module only chooses where to measure it:

  * shells CIC_EDGES_MPC from 50 Mpc outwards, kept while the mean count per
    used cell is at least MIN_MEAN_COUNT (0.5);
  * cell side = max(10 Mpc, 3 x the shell's mean separation n_target^(-1/3)),
    rounded up to 5 Mpc ("10 Mpc where dense, larger farther out, roughly
    three times the mean separation");
  * cells used only where completeness > 0.8 (skyshells.well_covered);
  * positions are the final catalogue positions at sampling fraction 1.
"""

from __future__ import annotations

import numpy as np

from tools.universe.builders import cic, skyshells
from . import density

CIC_EDGES_MPC = (50.0, 100.0, 150.0, 200.0, 300.0, 400.0, 550.0, 700.0, 900.0, 1100.0,
                 1400.0, 1700.0, 2000.0)
MIN_MEAN_COUNT = 0.5
MIN_CELL_MPC = 10.0
CELLS_PER_SEPARATION = 3.0
MIN_SHELLS, MAX_SHELLS = 6, 12


def cell_size(separation_mpc: float) -> float:
    return float(max(MIN_CELL_MPC, 5.0 * np.ceil(CELLS_PER_SEPARATION * separation_mpc / 5.0)))


def shell_separation(coverage: density.Coverage, r_lo: float, r_hi: float) -> float:
    """Volume-weighted mean target density over [r_lo, r_hi) as a separation."""
    e = coverage.edges
    centres = 0.5 * (e[:-1] + e[1:])
    sel = (centres >= r_lo) & (centres < r_hi) & (coverage.n_target > 0)
    if not sel.any():
        return np.inf
    vol = density.shell_volumes(e)[sel]
    n = float(np.sum(coverage.n_target[sel] * vol) / vol.sum())
    return n ** (-1.0 / 3.0)


def cic_arrays(xyz: np.ndarray, coverage: density.Coverage, log=print) -> dict:
    """The cic_* arrays of the interchange (lengths M, MIN_SHELLS <= M <= MAX_SHELLS)."""
    ok = skyshells.well_covered(coverage.edges, coverage.completeness, density.NSIDE, threshold=0.8)
    rows = []
    for r_lo, r_hi in zip(CIC_EDGES_MPC[:-1], CIC_EDGES_MPC[1:]):
        if len(rows) >= MAX_SHELLS:
            break
        cell = cell_size(shell_separation(coverage, r_lo, r_hi))
        if not np.isfinite(cell):
            break
        try:
            res = cic.counts_in_cells(xyz, r_lo, r_hi, cell, centre_ok=ok)
        except ValueError as err:
            log(f'  cic {r_lo:.0f}-{r_hi:.0f} Mpc: {err}')
            break
        log(f'  cic {r_lo:6.0f}-{r_hi:6.0f} Mpc  cell {cell:4.0f} Mpc  cells {res.n_cells:8d}  '
            f'mean {res.mean_count:8.2f}  sigma2 {res.sigma2:.4f}')
        if res.mean_count < MIN_MEAN_COUNT:
            break
        rows.append((r_lo, r_hi, cell, res.sigma2, res.n_cells, res.mean_count))
    if len(rows) < MIN_SHELLS:
        raise ValueError(f'only {len(rows)} counts-in-cells shells usable, need {MIN_SHELLS}')
    cols = list(zip(*rows))
    return {'cic_r_lo_mpc': np.array(cols[0]), 'cic_r_hi_mpc': np.array(cols[1]),
            'cic_cell_mpc': np.array(cols[2]), 'cic_sigma2': np.array(cols[3]),
            'cic_n_cells': np.array(cols[4], dtype=np.int64), 'cic_mean_count': np.array(cols[5]),
            'cic_fraction': np.float64(1.0)}
