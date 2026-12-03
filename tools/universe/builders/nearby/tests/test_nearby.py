"""Unit tests of the nearby builders' pure logic (no network).

  python -m pytest tools/universe/builders/nearby/tests -q      (from the repository root)
"""

import numpy as np
import pytest

from tools.universe.builders.nearby import adapter, lvdb, starmath


def test_attribute_bins_round_trip_within_half_a_bin():
    m = np.array([-5.0, 0.0, 4.83, 8.0, 20.0, 25.0])
    back = starmath.decode("abs_g", starmath.encode("abs_g", m))
    assert np.all(np.abs(back[:5] - m[:5]) <= 25 / 255 / 2 + 1e-12)
    assert back[5] == 20.0                                   # clamped
    c = np.array([-0.5, 0.82, 4.5, np.nan])
    bins = starmath.encode("bp_rp", c)
    assert bins[3] == 255 and bins.max() == 255 and bins[:3].max() <= 254
    assert np.isnan(starmath.decode("bp_rp", bins)[3])


def test_abs_g_has_no_missing_bin():
    with pytest.raises(ValueError):
        starmath.encode("abs_g", np.array([np.nan]))


def test_absolute_magnitude_and_position():
    # A star at 10 pc (100 mas) has M = m.
    assert starmath.absolute_mag(np.array([4.83]), np.array([100.0]))[0] == pytest.approx(4.83)
    xyz = starmath.positions_pc(np.array([90.0]), np.array([0.0]), np.array([100.0]))
    assert xyz[0] == pytest.approx([0.0, 10.0, 0.0], abs=1e-12)


def test_upc_round_trip_with_attributes(tmp_path):
    rng = np.random.default_rng(1)
    lattice = rng.integers(-30000, 30000, size=(500, 3)).astype(np.int16)
    cls = np.array([adapter.cls_word(4, s) for s in rng.choice([6, 7], 500)], dtype=np.uint16)
    attrs = {"abs_g": rng.integers(0, 256, 500).astype(np.uint8),
             "bp_rp": rng.integers(0, 256, 500).astype(np.uint8)}
    entry = adapter.write_upc(tmp_path / "s.upc", layer="stars_near", tier=0, fraction=None, unit="pc",
                              origin="SSB", center=[0, 0, 0], step=0.004, lattice=lattice, cls=cls,
                              u8_attrs=attrs, attr_scales=starmath.ATTR_SCALES, source="t",
                              license="t", credit_ids=["gaia_dr3"], build="dev")
    got = adapter.read_upc(tmp_path / "s.upc")
    order = np.lexsort(lattice.T)
    order2 = np.lexsort(got["lattice"].T)
    assert np.array_equal(got["lattice"][order2], lattice[order])
    assert got["header"]["attr_scales"]["bp_rp"]["missing"] == 255
    assert entry["count"] == 500 and entry["fraction"] is None


def test_source_guard_refuses_only_simulated():
    lattice = np.zeros((2, 3), dtype=np.int16)
    ok = np.array([adapter.cls_word(4, 7)] * 2, dtype=np.uint16)       # odd source: allowed
    adapter._encode_upc({"count": 2}, lattice, ok, {})
    bad = np.array([4 | (15 << 8)] * 2, dtype=np.uint16)
    with pytest.raises(ValueError):
        adapter.write_upc(None, layer="x", tier=0, fraction=None, unit="pc", origin="SSB",
                          center=[0, 0, 0], step=1.0, lattice=lattice, cls=bad, source="t",
                          license="t", credit_ids=[], build="dev")


def _row(**kw):
    base = {c: "" for c in lvdb.COLUMNS}
    base.update(key="x", name="X", table="dwarf_local_field", confirmed_real="1", ra="10", dec="20",
                distance="1000", distance_modulus="25", M_V="-12")
    base.update(kw)
    return base


def test_lvdb_selection_and_kind():
    assert lvdb.exclusion_reason(_row()) is None
    assert lvdb.exclusion_reason(_row(confirmed_real="")) is None          # blank flag is kept
    assert lvdb.exclusion_reason(_row(confirmed_real="0")) is not None
    assert lvdb.exclusion_reason(_row(distance_measurement_method="nam")) is not None
    assert lvdb.exclusion_reason(_row(table="gc_harris", host="mw")) is not None
    assert lvdb.kind(_row(M_V="-5"), "") == "ultra_faint"
    assert lvdb.kind(_row(mass_HI="7.1"), "") == "dwarf_irregular"
    assert lvdb.kind(_row(mass_HI_ul="4"), "") == "dwarf_spheroidal"
    assert lvdb.kind(_row(M_V="-20"), "") == "galaxy"
    assert lvdb.kind(_row(M_V="-20"), "spiral") == "spiral"


def test_lvdb_distance_errors_and_bibcode():
    lo, hi = lvdb.distance_errors_kpc(_row(distance_modulus_em="0.1", distance_modulus_ep="0.1"))
    assert lo == pytest.approx(1000 - 10 ** (24.9 / 5 - 2), abs=1e-3) and hi > lo
    assert lvdb.distance_errors_kpc(_row()) is None
    assert lvdb.bibcode("Tully2009AJ....138..323T") == "2009AJ....138..323T"
    assert lvdb.bibcode("Pietrzynski2019Natur.567..200P") == "2019Natur.567..200P"
    assert lvdb.bibcode("") is None


def test_lvdb_items_carry_host_reference():
    rows = [_row(key="host", name="Host", ref_distance="Tully2009AJ....138..323T", M_V="-20"),
            _row(key="sat", name="Sat", host="host", distance_measurement_method="host")]
    items, dropped = lvdb.build_items(rows, {}, [])
    sat = next(i for i in items if i["id"] == "lvdb:sat")
    assert sat["dist_ref"] == "2009AJ....138..323T" and sat["host"] == "Host"
    assert np.linalg.norm(sat["xyz_Mpc"]) == pytest.approx(1.0, rel=1e-6)
