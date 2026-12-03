"""Unit tests for the cluster merge (no network).
Run from the repository root: python -m pytest tools/universe/builders/tests -q"""

import math

import numpy as np

from tools.universe.builders import clusters_build as assemble
from tools.universe.builders import clusters_merge as merging
from tools.universe.builders import clusters_sources as sources


def catalogue(key, rows, alt=None):
    """rows: (name, ra, dec, z, kind, m500)"""
    nan = float("nan")
    return sources.Catalogue(
        key=key, names=[r[0] for r in rows], ra=np.array([r[1] for r in rows]),
        dec=np.array([r[2] for r in rows]),
        z=np.array([nan if r[3] is None else r[3] for r in rows]),
        z_err=np.full(len(rows), nan), z_kind=[r[4] for r in rows],
        m500=np.array([nan if r[5] is None else r[5] for r in rows]),
        alt_names=alt or [])


def test_designations():
    assert assemble.designation("ABELL1656") == "Abell 1656"
    assert assemble.designation("A426") == "Abell 426"
    assert assemble.designation("ABELLS0373") == "Abell S373"
    assert assemble.designation("ABELL373S") == "Abell S373"
    assert assemble.designation("ACT-CL J0102.7-4915") == "ACT-CL J0102.7-4915"
    assert assemble.match_key("SPT-CL J0658-5556") == assemble.match_key("SPT-CLJ0658-5556")


def test_merge_matches_by_position_and_redshift(tmp_path):
    mcxc = catalogue("MCXC", [("MCXC J1259.7+2756", 194.95, 27.98, 0.0231, "unrecorded", 6.0),
                              ("MCXC far", 10.0, 10.0, 0.30, "unrecorded", 3.0)],
                     alt=[["A1656"], []])
    act = catalogue("ACT-DR5", [
        ("ACT near Coma", 194.96, 27.99, 0.0232, "spectroscopic", 7.0),    # same cluster
        ("ACT behind", 10.001, 10.0, 0.60, "photometric", 2.0),          # same sky, other z
    ])
    abell = catalogue("Abell", [("ABELL1656", 194.97, 27.97, None, "", None),
                                ("ABELL9999", 50.0, 50.0, None, "", None)])
    clusters, report = merging.merge({"MCXC": mcxc, "ACT-DR5": act, "Abell": abell},
                                     {"MCXC": 2.0, "ACT-DR5": 2.0, "Abell": 3.0},
                                     ("MCXC", "ACT-DR5", "Abell"))
    assert len(clusters) == 3
    assert report.dropped_no_z["Abell"] == 1
    coma = clusters[0]
    assert coma.catalogs == ["MCXC", "ACT-DR5", "Abell"]
    assert coma.best_z().catalog == "ACT-DR5"          # spectroscopic wins
    assert coma.best_mass().catalog == "ACT-DR5"
    alt = {("MCXC", 0): ["A1656"]}
    items, named = assemble.build_items(
        clusters, alt, [{"name": "Coma Cluster", "match": ["Abell 1656"]}], sources.SOURCES)
    item = named["Coma Cluster"]
    assert item["names"][:2] == ["MCXC J1259.7+2756", "Abell 1656"]
    assert item["z_kind"] == "spectroscopic" and item["catalogs"][-1] == "Abell"
    assert 95 < item["dc_Mpc"] < 110
    assert math.isclose(np.linalg.norm(item["xyz_Mpc"]), item["dc_Mpc"], rel_tol=1e-3)
    far = [it for it in items if it["z_source"] == "MCXC"][0]
    assert far["z_kind"] == "unrecorded"             # literature z: method not stated
    assert assemble.validate(items, named, (1, 10)) == ["Perseus Cluster not found"]
    # The foundation's schema accepts the items (it raises otherwise).
    from tools.universe.builders import landmarks_adapter as adapter
    adapter.write_layer(tmp_path / "clusters.json", "clusters", items, source="test",
                        license="test", credit_ids=["mcxc"], build="u-00000000-0000000")


def test_theta500_is_arcminutes():
    # A 1e15 Msun cluster at z = 0.0231 (Coma-like) has R500 ~ 1.9 Mpc, ~ 60 arcmin.
    theta = float(merging.theta500_arcmin(10.0, 0.0231))
    assert 40 < theta < 80
    assert merging.match_radius_arcmin(2, 5, theta) == merging.MATCH_MAX_ARCMIN
