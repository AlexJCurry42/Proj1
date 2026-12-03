"""Tests of the (shell x HEALPix pixel) lookups shared by the web builders.

Run from the repository root: python -m pytest tools/universe/builders/tests -q
"""

import healpy
import numpy as np
import pytest

from tools.universe.builders import skyshells

EDGES = np.array([0.0, 100.0, 200.0, 300.0])
NSIDE = 8
NPIX = 12 * NSIDE**2


def test_shell_index():
    k = skyshells.shell_index(np.array([0.0, 99.9, 100.0, 299.9, 300.0, 1e4, -1.0]), EDGES)
    assert k.tolist() == [0, 0, 1, 2, -1, -1, -1]


def test_sky_map_lookup_uses_ring_pixels_and_shells():
    values = np.zeros((3, NPIX), np.float32)
    north = healpy.vec2pix(NSIDE, 0, 0, 1)
    ra90 = healpy.vec2pix(NSIDE, 0, 1, 0)
    values[1, north] = 0.5
    values[2, ra90] = 0.9
    sky = skyshells.ShellSkyMap(EDGES, values, NSIDE)
    xyz = np.array([[0, 0, 150.0], [0, 0, 50.0], [0, 250.0, 0], [0, 0, 400.0], [0, 0, 0.0]])
    assert sky.at(xyz).tolist() == pytest.approx([0.5, 0.0, 0.9, 0.0, 0.0])


def test_selectors_and_expected_density():
    completeness = np.zeros((3, NPIX), np.float32)
    completeness[0] = 0.9
    completeness[1] = 0.5
    n_target = np.array([1e-2, 1e-3, 1e-4])
    xyz = np.array([[50.0, 0, 0], [150.0, 0, 0], [250.0, 0, 0]])
    assert skyshells.well_covered(EDGES, completeness, NSIDE)(xyz).tolist() == [True, False, False]
    dens = skyshells.expected_density(EDGES, n_target, completeness, NSIDE, fraction=0.5)(xyz)
    np.testing.assert_allclose(dens, [0.5 * 0.9e-2, 0.5 * 0.5e-3, 0.0], rtol=1e-6)


def test_shape_is_checked():
    with pytest.raises(ValueError):
        skyshells.ShellSkyMap(EDGES, np.zeros((2, NPIX)), NSIDE)
