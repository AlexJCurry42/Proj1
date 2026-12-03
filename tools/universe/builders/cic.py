"""Counts in cells: the one clumpiness statistic both web builders use.

The simulated fill is calibrated so that it is as clumpy as the measured
catalogue (DATA-DESIGN.md 3.3). That only means something if the two sides
compute the same number, so the real-web builder (which exports the measured
values in ``completeness.npz``) and the fill builder (which fits to them and
validates against them) both call this module.

Definition (agreed for v119, generalising docs/universe/work/cic.py):

* positions are the FINAL catalogue positions, ICRS Cartesian Mpc, observer at
  the origin (for measured galaxies: CMB frame, after fingers-of-God
  compression);
* cells are cubes of side ``cell`` on the global grid ``floor(xyz / cell)``;
* a cell is used when its centre lies in ``r_lo + cell < r < r_hi - cell`` and,
  if a selector is given, the selector accepts the centre (for measured data:
  the HEALPix pixel of the centre has completeness > 0.8 in the shell of the
  centre; ``skyshells.well_covered`` builds that selector);
* empty used cells count as zero;
* the statistic is the shot-noise-corrected normalised variance
  ``sigma2 = (Var(N) - mean(N)) / mean(N)**2`` with the population variance.

For a Poisson sample of an intensity field, sigma2 estimates the normalised
variance of the field averaged over a cell, whatever the sampling fraction.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

# Largest cube of cells (per axis) the dense counting grid may have. 512^3
# float64 counts is 1 GB, the most a builder should spend on a diagnostic.
MAX_CELLS_PER_AXIS = 512


@dataclass(frozen=True)
class CicResult:
    """Counts-in-cells statistics of one shell."""

    sigma2: float       # (Var(N) - mean(N)) / mean(N)^2
    mean_count: float   # mean count per used cell
    n_cells: int        # number of used cells
    variance: float     # population variance of the counts


def counts_in_cells(xyz, r_lo, r_hi, cell, centre_ok=None, weights=None):
    """Counts-in-cells statistic of the points ``xyz`` in the shell r_lo..r_hi.

    xyz        (N, 3) positions in Mpc. Points outside the used cells are
               ignored, so the whole catalogue may be passed.
    r_lo, r_hi radial range of the shell in Mpc.
    cell       cube side in Mpc.
    centre_ok  optional callable taking an (M, 3) float64 array of cell centres
               and returning a boolean array: which cells may be used.
    weights    optional (N,) weights. A weighted sample of a Poisson process
               has shot noise sum(w^2) per cell instead of the count, so the
               statistic becomes (Var(W) - mean(sum w^2)) / mean(W)^2; with unit
               weights that is the definition above. The fill builder uses
               this to evaluate many sampling exponents on one sample.

    Raises ValueError when no cell qualifies.
    """
    xyz = np.asarray(xyz)
    if xyz.ndim != 2 or xyz.shape[1] != 3:
        raise ValueError("xyz must have shape (N, 3)")
    if not (cell > 0 and r_hi > r_lo >= 0):
        raise ValueError("need cell > 0 and r_hi > r_lo >= 0")

    half = int(np.ceil(r_hi / cell))
    n = 2 * half
    if n > MAX_CELLS_PER_AXIS:
        raise ValueError(
            f"shell to {r_hi} Mpc in {cell} Mpc cells needs {n} cells per axis, "
            f"more than {MAX_CELLS_PER_AXIS}; use a larger cell")

    used = _used_cells(half, cell, r_lo, r_hi, centre_ok)
    n_cells = int(used.sum())
    if n_cells == 0:
        raise ValueError(f"no usable cell of {cell} Mpc in the shell {r_lo}..{r_hi} Mpc")

    # float64 before the division: a float32 quotient can round across a cell face.
    index = np.floor(xyz.astype(np.float64) / cell).astype(np.int64) + half
    inside = np.all((index >= 0) & (index < n), axis=1)
    flat = (index[inside, 0] * n + index[inside, 1]) * n + index[inside, 2]
    if weights is None:
        totals = np.bincount(flat, minlength=n**3).astype(np.float64)
        shot = totals
    else:
        w = np.asarray(weights, dtype=np.float64)[inside]
        totals = np.bincount(flat, weights=w, minlength=n**3)
        shot = np.bincount(flat, weights=w * w, minlength=n**3)

    totals = totals[used.ravel()]
    mean = float(totals.mean())
    variance = float(totals.var())
    mean_shot = float(shot[used.ravel()].mean())
    sigma2 = (variance - mean_shot) / mean**2 if mean > 0 else float("nan")
    return CicResult(sigma2=sigma2, mean_count=mean, n_cells=n_cells, variance=variance)


def _used_cells(half, cell, r_lo, r_hi, centre_ok):
    """Boolean [n, n, n] grid of the cells that enter the statistic."""
    centre_1d = (np.arange(-half, half, dtype=np.float64) + 0.5) * cell
    r2 = (centre_1d[:, None, None] ** 2 + centre_1d[None, :, None] ** 2
          + centre_1d[None, None, :] ** 2)
    used = (r2 > (r_lo + cell) ** 2) & (r2 < max(r_hi - cell, 0.0) ** 2)
    if centre_ok is not None and used.any():
        ix, iy, iz = np.nonzero(used)
        centres = np.stack([centre_1d[ix], centre_1d[iy], centre_1d[iz]], axis=1)
        used[ix, iy, iz] = np.asarray(centre_ok(centres), dtype=bool)
    return used
