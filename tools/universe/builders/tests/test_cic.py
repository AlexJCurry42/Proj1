"""Tests of the shared counts-in-cells statistic.

Run from the repository root: python -m pytest tools/universe/builders/tests -q
"""

import numpy as np
import pytest

from tools.universe.builders import cic

CELL = 10.0


def uniform_cube(rng, density, half):
    return rng.uniform(-half, half, (rng.poisson(density * (2 * half) ** 3), 3))


def checkerboard(xyz):
    """1 on alternate 10 Mpc cells, 0 on the others."""
    i = np.floor(xyz / CELL).astype(np.int64)
    return (i.sum(axis=1) & 1).astype(bool)


def test_poisson_field_has_zero_excess_variance():
    rng = np.random.default_rng(1)
    pts = uniform_cube(rng, 0.002, 300.0)
    res = cic.counts_in_cells(pts, 100.0, 300.0, CELL)
    assert res.mean_count == pytest.approx(2.0, rel=0.02)
    # sigma2 of pure shot noise is 0 within its error sqrt(2 / n_cells) / mean.
    assert abs(res.sigma2) < 4 * np.sqrt(2.0 / res.n_cells) / res.mean_count


def test_two_level_intensity_gives_known_variance():
    """Intensity 1.5 and 0.5 (x the mean) on alternate cells: the normalised
    variance of the field over a cell is 0.25, whatever the sampling."""
    rng = np.random.default_rng(2)
    pts = uniform_cube(rng, 0.004, 300.0)
    high = checkerboard(pts)
    keep = rng.random(len(pts)) < np.where(high, 0.75, 0.25)
    thinned = cic.counts_in_cells(pts[keep], 100.0, 300.0, CELL)
    assert thinned.sigma2 == pytest.approx(0.25, abs=0.02)
    weighted = cic.counts_in_cells(pts, 100.0, 300.0, CELL, weights=np.where(high, 1.5, 0.5))
    assert weighted.sigma2 == pytest.approx(0.25, abs=0.02)


def test_used_cells_follow_the_definition():
    r_lo, r_hi = 40.0, 95.0
    keys = cic.used_cell_keys(r_lo, r_hi, CELL)
    assert np.all(np.diff(keys) > 0)
    # Brute force over the cube.
    idx = np.stack(np.meshgrid(*[np.arange(-10, 10)] * 3, indexing="ij"), -1).reshape(-1, 3)
    r = np.linalg.norm((idx + 0.5) * CELL, axis=1)
    expected = np.sort(cic._keys(idx[(r > r_lo + CELL) & (r < r_hi - CELL)]))
    np.testing.assert_array_equal(keys, expected)
    north = cic.used_cell_keys(r_lo, r_hi, CELL, centre_ok=lambda c: c[:, 2] > 0)
    assert len(north) == len(keys) // 2


def test_counts_only_points_in_used_cells_and_empty_cells_count():
    # One point in the centre of every used cell, plus points elsewhere.
    keys = cic.used_cell_keys(40.0, 95.0, CELL)
    n = len(keys)
    one_each = cic.counts_in_cells(_centres(keys), 40.0, 95.0, CELL)
    assert (one_each.mean_count, one_each.variance, one_each.n_cells) == (1.0, 0.0, n)
    outside = np.array([[0.0, 0.0, 0.0], [500.0, 0.0, 0.0], [-45.0, 0.0, 0.0]])
    half = _centres(keys[: n // 2])
    res = cic.counts_in_cells(np.concatenate([half, outside]), 40.0, 95.0, CELL)
    assert res.mean_count == pytest.approx((n // 2) / n)
    assert res.n_cells == n


def test_cell_faces_use_floor():
    # A point exactly on a face belongs to the cell above it; just below, to the one below.
    keys = cic.used_cell_keys(40.0, 95.0, CELL)
    centre = _centres(keys[:1])[0]
    lower_face = np.floor(centre / CELL) * CELL
    res = cic.counts_in_cells(np.array([lower_face, lower_face - 1e-9]), 40.0, 95.0, CELL)
    assert res.mean_count * res.n_cells == pytest.approx(1.0)


def test_errors():
    with pytest.raises(ValueError):
        cic.counts_in_cells(np.zeros((2, 2)), 0, 10, 1)
    with pytest.raises(ValueError):
        cic.counts_in_cells(np.zeros((2, 3)), 10, 5, 1)
    with pytest.raises(ValueError, match="no usable cell"):
        cic.counts_in_cells(np.zeros((2, 3)), 10, 25, 10)
    with pytest.raises(ValueError, match="weights"):
        cic.counts_in_cells(np.zeros((2, 3)), 0, 100, 10, weights=[1.0])


def _centres(keys):
    mask = (1 << 21) - 1
    idx = np.stack([(keys >> 42) & mask, (keys >> 21) & mask, keys & mask], axis=1) - (1 << 20)
    return (idx + 0.5) * CELL
