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

Only the used cells are ever stored (the shell is enumerated one slab of cells
at a time), so the cost follows the shell's volume, not the cube around it.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

# Most used cells one call may enumerate: 50 million int64 keys is 400 MB.
MAX_USED_CELLS = 50_000_000


@dataclass(frozen=True)
class CicResult:
    """Counts-in-cells statistics of one shell."""

    sigma2: float       # (Var(N) - mean(N)) / mean(N)^2 (shot noise sum(w^2) when weighted)
    mean_count: float   # mean count (or weight) per used cell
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
    weights    optional (N,) non-negative weights. A weighted sample of a
               Poisson process has shot noise sum(w^2) per cell instead of the
               count, so the statistic becomes
               (Var(W) - mean(sum w^2)) / mean(W)^2; with unit weights that is
               the definition above. The fill builder uses this to evaluate
               many sampling exponents on one sample.

    Raises ValueError when no cell qualifies or the shell has more than
    MAX_USED_CELLS cells.
    """
    xyz = np.asarray(xyz)
    if xyz.ndim != 2 or xyz.shape[1] != 3:
        raise ValueError("xyz must have shape (N, 3)")
    if not (cell > 0 and r_hi > r_lo >= 0):
        raise ValueError("need cell > 0 and r_hi > r_lo >= 0")
    if weights is not None and len(weights) != len(xyz):
        raise ValueError("weights needs one value per point")

    slot, n_cells = assign_cells(xyz, r_lo, r_hi, cell, centre_ok)
    return statistic(slot, n_cells, weights)


def assign_cells(xyz, r_lo, r_hi, cell, centre_ok=None):
    """(slot, n_cells): for each point, the index of its used cell, or -1 when
    it is in no used cell. Computing this once lets ``statistic`` be evaluated
    for many weightings of the same points."""
    keys = used_cell_keys(r_lo, r_hi, cell, centre_ok)
    if len(keys) == 0:
        raise ValueError(f"no usable cell of {cell} Mpc in the shell {r_lo}..{r_hi} Mpc")
    # float64 before the division: a float32 quotient can round across a cell face.
    point_keys = _keys(np.floor(np.asarray(xyz).astype(np.float64) / cell).astype(np.int64))
    slot = np.searchsorted(keys, point_keys)
    slot[slot == len(keys)] = 0
    slot = np.where(keys[slot] == point_keys, slot, -1)
    return slot, len(keys)


def statistic(slot, n_cells, weights=None):
    """CicResult from cell assignments (``assign_cells``) and optional weights."""
    hit = slot >= 0
    s = slot[hit]
    if weights is None:
        totals = np.bincount(s, minlength=n_cells).astype(np.float64)
        shot = totals
    else:
        w = np.asarray(weights, dtype=np.float64)[hit]
        totals = np.bincount(s, weights=w, minlength=n_cells)
        shot = np.bincount(s, weights=w * w, minlength=n_cells)

    mean = float(totals.mean())
    variance = float(totals.var())
    sigma2 = (variance - float(shot.mean())) / mean**2 if mean > 0 else float("nan")
    return CicResult(sigma2=sigma2, mean_count=mean, n_cells=n_cells, variance=variance)


# Cell indices are packed into one int64 key, 21 bits per axis (offset so that
# negative indices pack too): good for |index| < 2**20, i.e. a million cells.
_OFFSET = 1 << 20


def _keys(index):
    shifted = index + _OFFSET
    return (shifted[:, 0] << 42) | (shifted[:, 1] << 21) | shifted[:, 2]


def used_cell_keys(r_lo, r_hi, cell, centre_ok=None):
    """Sorted packed keys of the cells that enter the statistic."""
    half = int(np.ceil(r_hi / cell))
    if half >= _OFFSET:
        raise ValueError("cell too small for the shell")
    centre_1d = (np.arange(-half, half, dtype=np.float64) + 0.5) * cell
    index_1d = np.arange(-half, half, dtype=np.int64)
    r2_yz = centre_1d[:, None] ** 2 + centre_1d[None, :] ** 2
    lo2, hi2 = (r_lo + cell) ** 2, max(r_hi - cell, 0.0) ** 2
    chunks, total = [], 0
    for i, x in enumerate(centre_1d):
        r2 = x * x + r2_yz
        iy, iz = np.nonzero((r2 > lo2) & (r2 < hi2))
        if len(iy) == 0:
            continue
        if centre_ok is not None:
            centres = np.stack([np.full(len(iy), x), centre_1d[iy], centre_1d[iz]], axis=1)
            ok = np.asarray(centre_ok(centres), dtype=bool)
            iy, iz = iy[ok], iz[ok]
        total += len(iy)
        if total > MAX_USED_CELLS:
            raise ValueError(f"the shell {r_lo}..{r_hi} Mpc has more than {MAX_USED_CELLS} "
                             f"cells of {cell} Mpc; use a larger cell or a thinner shell")
        chunks.append(_keys(np.stack([np.full(len(iy), index_1d[i]), index_1d[iy], index_1d[iz]], axis=1)))
    # Slabs come in increasing x, and within a slab np.nonzero is row-major in
    # (y, z), so the concatenation is already sorted.
    return np.concatenate(chunks) if chunks else np.empty(0, dtype=np.int64)
