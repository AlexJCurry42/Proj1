"""Fingers of God: friends-of-friends groups and radial compression.

In redshift space a cluster's members spread along the line of sight into a
spike pointing at Earth (DATA-DESIGN.md 2.6 step 5). This module finds groups
with an anisotropic friends-of-friends (FoF) linker and compresses each group
of at least MIN_MEMBERS radially so that its radial spread equals its
transverse spread.

Algorithm and parameters
  * Linking lengths scale with the LOCAL mean galaxy separation
    s = n_exp^(-1/3), where n_exp is the expected density of the survey
    coverage model at the galaxy's pixel and shell (the catalogue is a merge of
    surveys of very different depth, so one global length would over-link the
    dense DESI sky and under-link the 2MRS-only sky).
  * Transverse linking length b_perp = B_PERP * s, radial b_par = RATIO * b_perp,
    with B_PERP = 0.13 and a radial ratio of 11 (Eke et al. 2004, MNRAS 348,
    866, the 2dFGRS group catalogue, optimised on mock flux-limited surveys;
    the design cites Tempel et al. 2014, A&A 566, A1, whose ratio is 10: the
    two agree to 10 per cent). A pair is linked when its transverse separation
    is below b_perp AND its radial separation below b_par, with the smaller
    of the two galaxies' lengths (so a sparse region never links into a dense
    one with the sparse region's longer length).
  * b_perp is capped at B_PERP_MAX_MPC = 1.5 Mpc so that the sparse far sky
    does not link whole superclusters into "groups".
  * Only galaxies below Z_MAX = 0.2 are grouped (design); quasars are excluded
    (their redshift errors, not orbits, dominate their radial scatter).

Compression: group centre distance D_g = mean member distance; transverse
offsets are measured in the plane of the sky at D_g; sigma_t = rms of one
transverse coordinate (2-D rms / sqrt 2, so an isotropic group is unchanged)
and sigma_r = rms of (D_i - D_g). When sigma_r > sigma_t every member moves to
D_g + (D_i - D_g) * sigma_t / sigma_r. Groups are never stretched.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

B_PERP = 0.13
RATIO = 11.0
B_PERP_MAX_MPC = 1.5
MIN_MEMBERS = 4
Z_MAX = 0.2
# Linking lengths are bucketed by factors of this size so each bucket is one
# fixed-radius pair search (see link_pairs).
BUCKET_FACTOR = 1.25


@dataclass
class Groups:
    label: np.ndarray        # int64 group label per input point (-1 = not grouped)
    n_groups: int            # groups with at least MIN_MEMBERS members
    n_members: int           # points in such groups
    largest: int             # members of the largest group


def link_pairs(xyz: np.ndarray, distance: np.ndarray, b_perp: np.ndarray) -> np.ndarray:
    """All linked pairs (i, j), i < j, of the anisotropic FoF criterion.

    A pair uses min(b_i, b_j). Points are bucketed by b; for a bucket with
    upper edge B, the candidates are pairs among points whose b is at least the
    bucket's lower edge, found with a fixed radius RATIO * B, and a pair is kept
    in the bucket that holds its smaller b. Dense regions (small b) are thus
    only ever searched with small radii.
    """
    b_par_ratio = RATIO
    order = np.log(np.maximum(b_perp, 1e-6) / b_perp.min()) / np.log(BUCKET_FACTOR)
    bucket = np.floor(order).astype(np.int64)
    found = []
    for k in np.unique(bucket):
        upper = b_perp.min() * BUCKET_FACTOR ** (k + 1)
        members = np.flatnonzero(bucket >= k)
        if len(members) < 2:
            continue
        tree = cKDTree(xyz[members])
        pairs = tree.query_pairs(b_par_ratio * upper, output_type='ndarray')
        if not len(pairs):
            continue
        i, j = members[pairs[:, 0]], members[pairs[:, 1]]
        smaller = np.minimum(b_perp[i], b_perp[j])
        in_bucket = np.minimum(bucket[i], bucket[j]) == k
        d_par = np.abs(distance[i] - distance[j])
        sep2 = np.sum((xyz[i] - xyz[j]) ** 2, axis=1)
        d_perp = np.sqrt(np.maximum(sep2 - d_par ** 2, 0.0))
        keep = in_bucket & (d_perp < smaller) & (d_par < b_par_ratio * smaller)
        found.append(np.stack([i[keep], j[keep]], axis=1))
    return np.concatenate(found) if found else np.zeros((0, 2), dtype=np.int64)


def find_groups(xyz: np.ndarray, distance: np.ndarray, separation: np.ndarray) -> Groups:
    """FoF groups of the points given (all of which are eligible)."""
    n = len(xyz)
    b_perp = np.minimum(B_PERP * separation, B_PERP_MAX_MPC)
    pairs = link_pairs(xyz, distance, b_perp)
    graph = coo_matrix((np.ones(len(pairs), dtype=np.int8), (pairs[:, 0], pairs[:, 1])), shape=(n, n))
    _, label = connected_components(graph, directed=False)
    size = np.bincount(label)
    big = size[label] >= MIN_MEMBERS
    # Relabel kept groups 0..G-1 in order of first member, so labels are deterministic.
    kept_labels, first = np.unique(label[big], return_index=True)
    relabel = np.full(len(size), -1, dtype=np.int64)
    relabel[kept_labels[np.argsort(first)]] = np.arange(len(kept_labels))
    out = np.where(big, relabel[label], -1)
    return Groups(out, len(kept_labels), int(big.sum()), int(size.max(initial=0) if big.any() else 0))


def compress(unit: np.ndarray, distance: np.ndarray, label: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Radially compressed distances and a per-point "compressed" flag."""
    new = distance.copy()
    moved = np.zeros(len(distance), dtype=bool)
    grouped = np.flatnonzero(label >= 0)
    if not len(grouped):
        return new, moved
    lab = label[grouped]
    order = np.argsort(lab, kind='stable')
    idx, lab = grouped[order], lab[order]
    starts = np.flatnonzero(np.r_[True, np.diff(lab) != 0])
    counts = np.diff(np.r_[starts, len(lab)])
    d = distance[idx]
    d_mean = np.add.reduceat(d, starts) / counts
    centre = np.add.reduceat(unit[idx], starts, axis=0)
    centre /= np.linalg.norm(centre, axis=1, keepdims=True)
    d_g = np.repeat(d_mean, counts)
    c_g = np.repeat(centre, counts, axis=0)
    # Transverse offset of each member in the sky plane at the group distance.
    along = np.sum(unit[idx] * c_g, axis=1, keepdims=True)
    transverse = (unit[idx] - along * c_g) * d_g[:, None]
    sigma_t = np.sqrt(np.add.reduceat(np.sum(transverse ** 2, axis=1), starts) / counts / 2.0)
    sigma_r = np.sqrt(np.add.reduceat((d - d_g) ** 2, starts) / counts)
    factor = np.where(sigma_r > sigma_t, sigma_t / np.maximum(sigma_r, 1e-12), 1.0)
    f = np.repeat(factor, counts)
    new[idx] = d_g + (d - d_g) * f
    moved[idx] = f < 1.0
    return new, moved


# Clusters placed at their measured (redshift-independent) distance, from
# DATA-DESIGN.md 7.2: Virgo (M87; surface-brightness fluctuations, Mei et al.
# 2007, ApJ 655, 144) and Fornax (NGC 1399; Blakeslee et al. 2009, ApJ 694,
# 556). Members:
#   * Virgo: Mould et al. (2000, Table A1, verified) own Virgo core, every
#     galaxy within 10 deg of the centre with Local Group frame velocity
#     -600 to 2,300 km/s. (Run 47252271400 used the largest friends-of-friends
#     group near M87 instead: 183 galaxies at a mean 10.7 Mpc, a fragment of
#     a cluster whose large velocity dispersion breaks the linking apart.)
#   * Fornax: the friends-of-friends group with the most galaxies within
#     ANCHOR_RADIUS_DEG of the centre and redshift distance below
#     ANCHOR_MAX_MPC (75 galaxies at a mean 19.3 Mpc in the same run).
# Each entry: name, RA, Dec, measured distance (Mpc), core (radius deg,
# v_LG min, v_LG max) or None for the group rule.
ANCHORS = (('Virgo', 187.706, 12.391, 16.5, (10.0, -600.0, 2300.0)),
           ('Fornax', 54.62, -35.45, 20.0, None))
ANCHOR_RADIUS_DEG = 2.0
ANCHOR_MAX_MPC = 40.0


def anchor_named_clusters(unit: np.ndarray, distance: np.ndarray, label: np.ndarray,
                          v_lg: np.ndarray | None = None,
                          eligible: np.ndarray | None = None) -> tuple[np.ndarray, list[dict]]:
    """Move the ANCHORS' members to their measured distances, in place.

    `v_lg` (Local Group frame velocity, km/s) and `eligible` (galaxies that
    may be grouped) are needed for a core rule. Returns (anchored flag per
    point, report). A cluster with no members in the catalogue is reported
    and left alone.
    """
    anchored = np.zeros(len(distance), dtype=bool)
    report = []
    for name, ra, dec, target, core in ANCHORS:
        r, d = np.radians(ra), np.radians(dec)
        centre = np.array([np.cos(d) * np.cos(r), np.cos(d) * np.sin(r), np.sin(d)])
        cos_sep = unit @ centre
        if core is not None and v_lg is not None:
            radius, v_lo, v_hi = core
            members = (cos_sep > np.cos(np.radians(radius))) & (v_lg > v_lo) & (v_lg < v_hi)
            if eligible is not None:
                members &= eligible
            rule = f'Mould et al. 2000 core: {radius} deg, v_LG {v_lo:.0f} to {v_hi:.0f} km/s'
        else:
            near = ((cos_sep > np.cos(np.radians(ANCHOR_RADIUS_DEG))) & (distance < ANCHOR_MAX_MPC)
                    & (label >= 0))
            members = (label == np.bincount(label[near]).argmax()) if near.any() else near
            rule = 'largest friends-of-friends group near the centre'
        if not members.any():
            report.append({'cluster': name, 'found': False, 'rule': rule})
            continue
        before = float(distance[members].mean())
        spread_before = float(distance[members].std())
        new = anchor_cluster(unit, distance, members, target)
        distance[members] = new[members]
        anchored |= members
        report.append({'cluster': name, 'found': True, 'rule': rule, 'members': int(members.sum()),
                       'mean_distance_before_mpc': round(before, 2),
                       'radial_rms_before_mpc': round(spread_before, 2),
                       'radial_rms_after_mpc': round(float(distance[members].std()), 2),
                       'placed_at_mpc': target})
    return anchored, report


def anchor_cluster(unit: np.ndarray, distance: np.ndarray, members: np.ndarray,
                   target_mpc: float) -> np.ndarray:
    """Distances of a cluster's members placed at its measured distance.

    The members are compressed as one group (same rule as `compress`) and the
    group is then moved so its mean distance is `target_mpc`. Returns the new
    distances of all points (non-members unchanged).
    """
    label = np.where(members, 0, -1)
    new, _ = compress(unit, distance, label)
    new[members] += target_mpc - new[members].mean()
    return new
