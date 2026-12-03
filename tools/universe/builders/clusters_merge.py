"""Merge cluster catalogues into one list (DATA-DESIGN.md 2.8). Pure logic:
no network, no files; unit-tested with synthetic catalogues.

Cross-match rule (DATA-DESIGN.md 2.8, made precise here):
  * two detections are the same cluster when their separation is within
    max(floor_a, floor_b, MATCH_THETA500_FRACTION x theta500) and, when both
    have a redshift, |dz| < MATCH_DZ_PER_1PZ x (1 + z). `floor` is each
    catalogue's positional accuracy (clusters_sources.Source); theta500 is the
    angle of R500 for the merged cluster's mass and redshift, when known;
  * each merged cluster takes at most one row from each catalogue: within a
    catalogue the candidate pairs are assigned best first (smallest normalised
    distance), so a crowded field cannot hand two rows to one cluster;
  * catalogues are folded in the order given (`merge(..., order)`), which is
    also the precedence for the shipped position.

Redshift precedence: spectroscopic, then a literature redshift whose method
the catalogue does not record, then photometric; within a kind, the catalogue
order of Z_PRECEDENCE. The kind is shipped with the value.
Mass precedence: MASS_PRECEDENCE, each with its catalogue's reference.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from tools.universe.builders import landmarks_adapter as adapter
from tools.universe.builders.clusters_sources import (
    PHOTOMETRIC, SPECTROSCOPIC, UNRECORDED, Catalogue)

MATCH_THETA500_FRACTION = 0.5          # DATA-DESIGN.md 2.8
MATCH_DZ_PER_1PZ = 0.02                # DATA-DESIGN.md 2.8
# The largest radius ever tried, whatever theta500 says: two rich clusters can
# sit under an arcdegree apart at low z (Abell 3556 / 3558 / 3562 in the Shapley
# core, 50-70 arcmin), so a
# cap keeps a nearby giant from swallowing its neighbours.
MATCH_MAX_ARCMIN = 20.0
DELTA_500 = 500.0                      # M500: mean density 500 x critical

KIND_RANK = {SPECTROSCOPIC: 0, UNRECORDED: 1, PHOTOMETRIC: 2}
# SZ and X-ray catalogues that report how each redshift was measured come
# first; compilations follow.
Z_PRECEDENCE = ("ACT-DR5", "SPT", "SPT-3G-deep", "MCXC", "PSZ2", "Abell")
# Weak-lensing calibrated SZ masses first (Bocquet et al. 2019; Hilton et al.
# 2021; the SPT-3G deep fields), then Planck's
# hydrostatic-calibrated MSZ, and MCXC's luminosity-based estimate last.
MASS_PRECEDENCE = ("SPT", "SPT-3G-deep", "ACT-DR5", "PSZ2", "MCXC")


@dataclass
class Member:
    """One catalogue row belonging to a merged cluster."""
    catalog: str
    row: int
    name: str
    ra: float
    dec: float
    z: float
    z_kind: str
    m500: float


@dataclass
class Cluster:
    members: list = field(default_factory=list)

    @property
    def catalogs(self) -> list:
        return [m.catalog for m in self.members]

    @property
    def anchor(self) -> Member:
        """The member whose position is shipped: the first catalogue folded in."""
        return self.members[0]

    def best_z(self) -> Member | None:
        candidates = [m for m in self.members if math.isfinite(m.z) and m.z_kind in KIND_RANK]
        if not candidates:
            return None
        return min(candidates, key=lambda m: (KIND_RANK[m.z_kind],
                                              _rank(Z_PRECEDENCE, m.catalog)))

    def best_mass(self) -> Member | None:
        candidates = [m for m in self.members
                      if math.isfinite(m.m500) and m.catalog in MASS_PRECEDENCE]
        if not candidates:
            return None
        return min(candidates, key=lambda m: MASS_PRECEDENCE.index(m.catalog))


def _rank(order, key) -> int:
    return order.index(key) if key in order else len(order)


def theta500_arcmin(m500_1e14, z) -> np.ndarray:
    """Angular radius of R500 for M500 (1e14 Msun) at redshift z, in arcmin.
    NaN where either is unknown."""
    m500 = np.asarray(m500_1e14, float) * 1e14
    z = np.asarray(z, float)
    out = np.full(np.broadcast(m500, z).shape, np.nan)
    ok = np.isfinite(m500) & np.isfinite(z) & (m500 > 0) & (z > 0)
    if np.any(ok):
        rho_c = adapter.critical_density_msun_mpc3(z[ok])
        r500 = (3.0 * m500[ok] / (4.0 * math.pi * DELTA_500 * rho_c)) ** (1.0 / 3.0)
        d_a = adapter.comoving_distance_mpc(z[ok]) / (1.0 + z[ok])
        out[ok] = np.degrees(r500 / d_a) * 60.0
    return out


def match_radius_arcmin(floor_a: float, floor_b: float, theta500: float) -> float:
    """The match radius of DATA-DESIGN.md 2.8 for one candidate pair."""
    radius = max(floor_a, floor_b)
    if math.isfinite(theta500):
        radius = max(radius, MATCH_THETA500_FRACTION * theta500)
    return min(radius, MATCH_MAX_ARCMIN)


def redshifts_agree(z1: float, z2: float) -> bool:
    """True when either redshift is unknown or they agree within the tolerance."""
    if not (math.isfinite(z1) and math.isfinite(z2)):
        return True
    return abs(z1 - z2) < MATCH_DZ_PER_1PZ * (1.0 + min(z1, z2))


def _members_of(catalogue: Catalogue) -> list:
    return [Member(catalogue.key, i, catalogue.names[i], float(catalogue.ra[i]),
                   float(catalogue.dec[i]), float(catalogue.z[i]), catalogue.z_kind[i],
                   float(catalogue.m500[i]))
            for i in range(len(catalogue))]


@dataclass
class MergeReport:
    """Counts per catalogue, for the build summary."""
    rows: dict = field(default_factory=dict)
    matched: dict = field(default_factory=dict)
    new: dict = field(default_factory=dict)
    dropped_no_z: dict = field(default_factory=dict)


def merge(catalogues: dict, floors: dict, order: tuple) -> tuple:
    """Fold the catalogues, in `order`, into one list of Cluster.

    `floors` maps a catalogue key to its positional floor in arcmin.
    A row without a redshift starts no cluster of its own (SPT's unconfirmed
    candidates, Abell clusters never measured): it can only join one, which
    gives the cluster its name; unmatched, it is dropped and counted.
    Returns (clusters, report).
    """
    clusters: list = []
    report = MergeReport()
    for key in order:
        catalogue = catalogues[key]
        rows = _members_of(catalogue)
        report.rows[key] = len(rows)
        if not clusters:
            matched_rows = {}
        else:
            matched_rows = _assign(clusters, rows, floors, key)
        report.matched[key] = len(matched_rows)
        new = dropped = 0
        for index, member in enumerate(rows):
            if index in matched_rows:
                clusters[matched_rows[index]].members.append(member)
            elif math.isfinite(member.z):
                clusters.append(Cluster(members=[member]))
                new += 1
            else:
                dropped += 1
        report.new[key] = new
        report.dropped_no_z[key] = dropped
    return clusters, report


def _assign(clusters: list, rows: list, floors: dict, key: str) -> dict:
    """Best-first one-to-one assignment of `rows` (one catalogue) to clusters.
    Returns {row index: cluster index}."""
    from scipy.spatial import cKDTree
    anchors = [c.anchor for c in clusters]
    tree = cKDTree(adapter.unit_vector([a.ra for a in anchors], [a.dec for a in anchors]))
    row_xyz = adapter.unit_vector([r.ra for r in rows], [r.dec for r in rows])
    chord = 2.0 * math.sin(math.radians(MATCH_MAX_ARCMIN / 60.0) / 2.0)
    candidate_lists = tree.query_ball_point(row_xyz, chord)
    # theta500 of each existing cluster from its best mass and redshift.
    theta = {}
    pairs = []
    for i, candidates in enumerate(candidate_lists):
        row = rows[i]
        for j in candidates:
            cluster = clusters[j]
            if key in cluster.catalogs:
                continue
            if j not in theta:
                mass, zm = cluster.best_mass(), cluster.best_z()
                theta[j] = float(theta500_arcmin(mass.m500, zm.z)) if mass and zm else math.nan
            anchor = cluster.anchor
            sep = float(adapter.separation_deg(row.ra, row.dec, anchor.ra, anchor.dec)) * 60.0
            radius = match_radius_arcmin(floors[key], floors[anchor.catalog], theta[j])
            zc = cluster.best_z()
            z_cluster = zc.z if zc else math.nan
            if sep <= radius and redshifts_agree(row.z, z_cluster):
                score = sep / radius
                if math.isfinite(row.z) and math.isfinite(z_cluster):
                    score += abs(row.z - z_cluster) / (MATCH_DZ_PER_1PZ * (1.0 + z_cluster))
                pairs.append((score, i, j))
    pairs.sort()
    used_rows, used_clusters, result = set(), set(), {}
    for _, i, j in pairs:
        if i in used_rows or j in used_clusters:
            continue
        used_rows.add(i)
        used_clusters.add(j)
        result[i] = j
    return result
