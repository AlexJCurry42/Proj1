"""Fingers-of-God group finding and compression on a synthetic cluster."""

import numpy as np

from tools.universe.builders.webreal import adapter, fog

H0 = adapter.H0_KMS_MPC


def _cluster_field(seed=3):
    """A 300-member cluster at 100 Mpc (1 Mpc wide, 800 km/s velocity
    dispersion, i.e. a 12 Mpc finger) in a uniform background."""
    rng = np.random.default_rng(seed)
    centre = np.array([100.0, 0.0, 0.0])
    real = centre + rng.normal(0, 1.0, size=(300, 3))
    d_real = np.linalg.norm(real, axis=1)
    unit = real / d_real[:, None]
    d_obs = d_real + rng.normal(0, 800.0, 300) / H0
    background = rng.uniform(-150, 150, size=(20000, 3)) + np.array([100.0, 0, 0])
    d_bg = np.linalg.norm(background, axis=1)
    u_all = np.vstack([unit, background / d_bg[:, None]])
    d_all = np.concatenate([d_obs, d_bg])
    return u_all, d_all


def test_cluster_found_and_compressed():
    unit, dist = _cluster_field()
    xyz = unit * dist[:, None]
    # Background mean separation: 300^3 Mpc^3 / 20000 points -> 12 Mpc.
    separation = np.full(len(dist), (300.0 ** 3 / 20000) ** (1 / 3))
    groups = fog.find_groups(xyz, dist, separation)
    member_labels = groups.label[:300]
    main = np.bincount(member_labels[member_labels >= 0]).argmax()
    assert (member_labels == main).mean() > 0.9
    # Very few background points join the cluster.
    assert (groups.label[300:] == main).sum() < 15
    new, moved = fog.compress(unit, dist, groups.label)
    sel = groups.label == main
    assert dist[sel].std() > 8.0
    assert 0.6 < new[sel].std() < 1.6     # back to about the 1 Mpc true width
    assert moved[sel].all()
    # The group's mean distance is unchanged, so the cluster stays put.
    assert abs(new[sel].mean() - dist[sel].mean()) < 1e-9


def test_flat_group_is_not_stretched():
    rng = np.random.default_rng(0)
    pts = np.array([50.0, 0, 0]) + rng.normal(0, 0.3, size=(40, 3))
    dist = np.linalg.norm(pts, axis=1)
    unit = pts / dist[:, None]
    label = np.zeros(40, dtype=np.int64)
    dist_flat = dist.mean() + (dist - dist.mean()) * 0.2
    new, moved = fog.compress(unit, dist_flat, label)
    assert np.array_equal(new, dist_flat) and not moved.any()


def test_small_groups_are_not_groups():
    xyz = np.array([[10.0, 0, 0], [10.05, 0, 0], [10.1, 0, 0], [50, 50, 50.0]])
    dist = np.linalg.norm(xyz, axis=1)
    groups = fog.find_groups(xyz, dist, np.full(4, 2.0))
    assert (groups.label == -1).all() and groups.n_groups == 0


def test_link_pairs_uses_smaller_length_and_anisotropy():
    # Two points along the line of sight 2 Mpc apart, two across it 2 Mpc apart.
    xyz = np.array([[100.0, 0, 0], [102.0, 0, 0], [100.0, 50, 0], [100.0, 52, 0]])
    dist = np.linalg.norm(xyz, axis=1)
    b = np.full(4, 0.5)          # b_par = 5.5 Mpc, b_perp = 0.5 Mpc
    pairs = {tuple(p) for p in fog.link_pairs(xyz, dist, b).tolist()}
    assert (0, 1) in pairs and (2, 3) not in pairs
    b2 = np.array([0.5, 0.1, 0.5, 0.5])   # the smaller length (0.1 -> 1.1 Mpc radial) wins
    assert (0, 1) not in {tuple(p) for p in fog.link_pairs(xyz, dist, b2).tolist()}


def test_anchor_cluster_moves_members_to_measured_distance():
    rng = np.random.default_rng(1)
    unit = adapter.unit_vectors(187.7 + rng.normal(0, 2, 50), 12.4 + rng.normal(0, 2, 50))
    dist = 18.0 + rng.normal(0, 4, 50)
    members = np.ones(50, dtype=bool)
    members[:5] = False
    new = fog.anchor_cluster(unit, dist, members, 16.5)
    assert abs(new[members].mean() - 16.5) < 1e-9
    assert new[members].std() < dist[members].std()
    assert np.array_equal(new[~members], dist[~members])
