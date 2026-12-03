"""Tests of the shared environment classifier on fields whose answer is known.

Run from the repository root: python -m pytest tools/universe/builders/tests -q
"""

import numpy as np
import pytest

from tools.universe.builders import environment as env

RADIUS = 150.0
EDGES = np.array([0.0, 50.0, 100.0, 150.0])
DENSITY = 0.03                     # per Mpc^3: mean separation 3.2 Mpc, R_s 4.8 Mpc
N_TARGET = np.full(3, DENSITY)


def poisson_ball(rng, density=DENSITY, radius=RADIUS):
    n = rng.poisson(density * (2 * radius) ** 3)
    pts = rng.uniform(-radius, radius, (n, 3))
    return pts[np.linalg.norm(pts, axis=1) < radius]


def planted(rng, distance, amplitude=12.0, width=4.0, length=50.0):
    """Extra points with density DENSITY * amplitude * exp(-d^2 / 2 width^2),
    d the distance from a point (node), a line along z (filament) or the plane
    x = 75 (wall), all centred on (75, 0, 0) and limited to |y|, |z| < length."""
    box = np.array([[75 - 5 * width, 75 + 5 * width], [-length, length], [-length, length]])
    volume = np.prod(box[:, 1] - box[:, 0])
    n = rng.poisson(DENSITY * amplitude * volume)
    pts = rng.uniform(box[:, 0], box[:, 1], (n, 3))
    keep = rng.random(n) < np.exp(-0.5 * (distance(pts) / width) ** 2)
    return pts[keep]


def classify_with(rng, structure, **shape):
    background = poisson_ball(rng)
    extra = planted(rng, structure, **shape)
    xyz = np.concatenate([background, extra])
    result = env.classify_environment(xyz, EDGES, N_TARGET)
    return xyz, result


def core_codes(xyz, result, distance, within=1.5, length=35.0):
    core = (distance(xyz) < within) & (np.abs(xyz[:, 1]) < length) & (np.abs(xyz[:, 2]) < length)
    assert result.classified[core].all()
    return np.bincount(result.code[core], minlength=4) / core.sum()


def test_planted_filament_is_filament():
    rng = np.random.default_rng(11)
    axis_distance = lambda p: np.hypot(p[:, 0] - 75, p[:, 1])
    xyz, result = classify_with(rng, axis_distance)
    share = core_codes(xyz, result, axis_distance)
    assert share[env.FILAMENT] > 0.6, share
    assert share[env.FILAMENT] + share[env.NODE] > 0.97, share


def test_planted_wall_is_never_void():
    """In a pure shot-noise background the threshold that makes half the volume
    void sits at the noise level, so a wall's two in-plane eigenvalues (pure
    noise) cross it about half the time: the wall core reads as wall or
    filament, never void. The noiseless geometry is checked exactly in
    test_hessian_of_noiseless_structures."""
    rng = np.random.default_rng(12)
    plane_distance = lambda p: np.abs(p[:, 0] - 75)
    xyz, result = classify_with(rng, plane_distance, amplitude=2.0, width=6.0)
    share = core_codes(xyz, result, plane_distance)
    assert share[env.VOID] < 0.01, share
    assert share[env.WALL] + share[env.FILAMENT] > 0.85, share
    assert share[env.WALL] > 0.35, share


@pytest.mark.parametrize("axes", [1, 2, 3])
def test_hessian_of_noiseless_structures(axes):
    """A Gaussian ridge of width w across `axes` axes (1 wall, 2 filament,
    3 node), smoothed with R_s: on the ridge M has `axes` eigenvalues equal to
    R_s^2 a / s^2, with s^2 = w^2 + R_s^2 and a = A (w^2 / s^2)^(axes / 2) the
    smoothed amplitude, and the rest 0."""
    n, cell, width, r_s, amplitude = 96, 1.0, 3.0, 4.0, 2.0
    x = (np.arange(n) - n // 2) * cell          # cell n // 2 lies on the ridge
    squares = [x[:, None, None] ** 2, x[None, :, None] ** 2, x[None, None, :] ** 2]
    ridge = amplitude * np.exp(-0.5 * sum(squares[:axes]) / width**2)
    contrast = np.broadcast_to(ridge, (n, n, n)).copy()
    s2 = width**2 + r_s**2
    expected = r_s**2 * amplitude * (width**2 / s2) ** (axes / 2) / s2
    centre = np.ravel_multi_index((n // 2, n // 2, n // 2), (n, n, n))
    values = env.hessian_eigenvalues(contrast, cell, r_s, [centre])
    got = np.array([v[0] for v in values])
    want = np.array([expected] * axes + [0.0] * (3 - axes))
    np.testing.assert_allclose(got, want, atol=1e-3 * expected)
    assert env.count_above(values, 0.5 * expected)[0] == axes


def test_planted_node_is_node():
    rng = np.random.default_rng(13)
    centre_distance = lambda p: np.linalg.norm(p - [75, 0, 0], axis=1)
    xyz, result = classify_with(rng, centre_distance)
    share = core_codes(xyz, result, centre_distance, within=2.0)
    assert share[env.NODE] > 0.9, share


def test_poisson_field_threshold_and_fractions():
    rng = np.random.default_rng(14)
    xyz = poisson_ball(rng)
    result = env.classify_environment(xyz, EDGES, N_TARGET)
    assert result.shell_classified.all()
    # The threshold is defined to make half the usable volume void.
    np.testing.assert_allclose(result.volume_fractions[:, env.VOID], 0.5, atol=2e-3)
    np.testing.assert_allclose(result.volume_fractions.sum(axis=1), 1.0)
    # Gaussian-like noise: walls next, then filaments, nodes rarest.
    v = result.volume_fractions[2]
    assert v[env.WALL] > v[env.FILAMENT] > v[env.NODE] > 0
    # Each galaxy raises the smoothed density at its own position, so fewer
    # galaxies than cells are void even in a Poisson field; shells of equal
    # density agree with each other.
    p = result.point_fractions
    assert np.all(p[:, env.VOID] < 0.45) and np.all(p[:, env.VOID] > 0.3)
    np.testing.assert_allclose(p[1], p[2], atol=0.01)
    assert np.all(result.smoothing_mpc == pytest.approx(1.5 * DENSITY ** (-1 / 3)))
    # Beyond the last shell nothing is expected, so that is unsurveyed sky too:
    # galaxies within about 1.6 R_s of the outer edge are left unclassified.
    radius = np.linalg.norm(xyz, axis=1)
    r_s = result.smoothing_mpc[0]
    assert result.classified[radius < RADIUS - 2.5 * r_s].all()
    assert not result.classified[radius > RADIUS - r_s].any()


def test_same_input_same_tags():
    rng = np.random.default_rng(15)
    xyz = poisson_ball(rng, radius=100.0)
    edges, n_target = EDGES[:3], N_TARGET[:2]
    a = env.classify_environment(xyz, edges, n_target, workers=1)
    b = env.classify_environment(xyz, edges, n_target, workers=4)
    np.testing.assert_array_equal(a.code, b.code)
    np.testing.assert_array_equal(a.classified, b.classified)


def test_sparse_shells_are_not_classified():
    rng = np.random.default_rng(16)
    xyz = poisson_ball(rng, radius=100.0)
    # Mean separation just above 12 Mpc: the outer shell is left out.
    n_target = np.array([DENSITY, 0.99 * 12.0 ** -3])
    result = env.classify_environment(xyz, EDGES[:3], n_target)
    assert result.shell_classified.tolist() == [True, False]
    outer = np.linalg.norm(xyz, axis=1) >= 50
    assert not result.classified[outer].any()
    assert (result.code[outer] == 0).all()
    assert np.isnan(result.threshold[1])
    np.testing.assert_allclose(result.smoothing_mpc, [1.5 * DENSITY ** (-1 / 3), 1.5 * 12 / 0.99 ** (1 / 3)])
    assert env.classifiable_shells([1.01 * 12.0 ** -3, 0.0]).tolist() == [True, False]
    assert env.smoothing_radius([1.0])[0] == 2.0      # the 2 Mpc floor


def test_unsurveyed_half_is_neutral_and_untagged():
    """A survey of the z > 0 half-space only. With the missing half at contrast
    0 the footprint edge must not read as a wall, and points within about
    1.6 R_s of the edge are left unclassified."""
    rng = np.random.default_rng(17)
    xyz = poisson_ball(rng)
    xyz = xyz[xyz[:, 2] > 0]
    half_sky = lambda c: np.where(c[:, 2] > 0, DENSITY, 0.0)
    result = env.classify_environment(xyz, EDGES, N_TARGET, expected_density=half_sky)
    r_s = result.smoothing_mpc[0]
    z, radius = xyz[:, 2], np.linalg.norm(xyz, axis=1)
    assert not result.classified[z < 1.0 * r_s].any()
    deep = (z > 2.5 * r_s) & (radius > 60) & (radius < 140)
    assert result.classified[deep].all()
    assert np.nanmin(result.coverage[result.classified]) >= env.EnvironmentParams().min_coverage
    # Near the edge (but tagged) the class mix is the same as deep inside.
    near = result.classified & (z < 2.5 * r_s) & (radius > 60) & (radius < 140)
    near_mix = np.bincount(result.code[near], minlength=4) / near.sum()
    deep_mix = np.bincount(result.code[deep], minlength=4) / deep.sum()
    np.testing.assert_allclose(near_mix, deep_mix, atol=0.06)
    np.testing.assert_allclose(result.volume_fractions[1:, env.VOID], 0.5, atol=2e-3)


def test_tag_and_calibration_masks():
    rng = np.random.default_rng(18)
    xyz = poisson_ball(rng, radius=100.0)
    edges, n_target = EDGES[:3], N_TARGET[:2]
    full = env.classify_environment(xyz, edges, n_target)
    tagged = env.classify_environment(xyz, edges, n_target, tag_mask=lambda p: p[:, 0] > 0)
    assert not tagged.classified[xyz[:, 0] <= 0].any()
    east = xyz[:, 0] > 0
    np.testing.assert_array_equal(tagged.code[east], full.code[east])
    calibrated = env.classify_environment(xyz, edges, n_target, calibration_mask=lambda c: c[:, 0] > 0)
    assert calibrated.n_cells[1] < 0.55 * full.n_cells[1]
    assert calibrated.threshold[1] == pytest.approx(full.threshold[1], rel=0.1)
    assert calibrated.classified.sum() == full.classified.sum()   # calibration does not restrict tagging


def test_band_planning_splits_when_grid_too_large():
    """An inner fine shell and an outer coarse one: one shared grid would need
    cells of R_s(inner) / 2 all the way out, so they get a grid each."""
    rng = np.random.default_rng(19)
    xyz = poisson_ball(rng, radius=100.0)
    n_target = np.array([DENSITY, 0.003])               # R_s 4.8 and 10.4 Mpc
    together = env.classify_environment(xyz, EDGES[:3], n_target)
    assert len(together.bands) == 1 and together.bands[0][2] > 80
    split = env.classify_environment(xyz, EDGES[:3], n_target, params=env.EnvironmentParams(max_grid=80))
    assert [b[:2] for b in split.bands] == [(0, 0), (1, 1)]
    assert all(side <= 80 for *_, side, _cell in split.bands)
    assert split.shell_classified.all()
    with pytest.raises(ValueError, match="max_grid"):
        env.classify_environment(xyz, EDGES[:3], n_target, params=env.EnvironmentParams(max_grid=30))


def test_input_validation():
    with pytest.raises(ValueError):
        env.classify_environment(np.zeros((3, 2)), EDGES, N_TARGET)
    with pytest.raises(ValueError):
        env.classify_environment(np.zeros((3, 3)), EDGES, N_TARGET[:2])
    with pytest.raises(ValueError):
        env.classify_environment(np.zeros((3, 3)), EDGES[::-1], N_TARGET)


def test_symmetric_eigenvalues_match_lapack():
    rng = np.random.default_rng(20)
    a = rng.standard_normal((5000, 3, 3))
    a = a + a.transpose(0, 2, 1)
    a[:10] = np.diag([2.0, 2.0, 2.0])          # triple root
    a[10:20] = np.diag([1.0, 1.0, -3.0])       # double root
    got = np.stack(env.symmetric_eigenvalues(a[:, 0, 0], a[:, 1, 1], a[:, 2, 2],
                                             a[:, 0, 1], a[:, 0, 2], a[:, 1, 2]), axis=1)
    np.testing.assert_allclose(got, np.linalg.eigvalsh(a)[:, ::-1], atol=1e-9)


def test_cls_bits():
    bits = env.cls_environment_bits([0, 1, 2, 3, 3], [True, True, True, True, False])
    assert bits.tolist() == [0x80, 0x88, 0x90, 0x98, 0]
    with pytest.raises(ValueError):
        env.cls_environment_bits([4], [True])


def test_cloud_in_cell_conserves_mass():
    rng = np.random.default_rng(21)
    n, cell = 32, 2.0
    half_box = 0.5 * n * cell
    xyz = rng.uniform(-half_box + cell, half_box - cell, (10000, 3))
    grid = env._cloud_in_cell(xyz, n, cell, half_box)
    assert grid.sum() == pytest.approx(len(xyz), rel=1e-5)
    # A point on a cell centre lands wholly in that cell.
    centre = np.array([[0.5 * cell, 0.5 * cell, 0.5 * cell]])
    one = env._cloud_in_cell(centre, n, cell, half_box)
    assert one[n // 2, n // 2, n // 2] == pytest.approx(1.0)
