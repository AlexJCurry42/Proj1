"""The Solar System builders write the shared formats exactly (no network).

  python -m pytest tools/universe/builders/tests/test_solsys_adapter.py -q   (from the repository root)
"""

import json

import numpy as np
import pytest

from tools.universe import jsonlayer, sbf
from tools.universe.builders import solsys_adapter as adapter


def test_body_codes_are_the_foundations():
    rng = np.random.default_rng(7)
    n = 500
    a = rng.uniform(0.3, 300, n)
    e = np.concatenate([rng.uniform(0, 0.999, n - 2), [0.0, 0.99999999]])
    inc = np.concatenate([rng.uniform(0, 180, n - 2), [0.0, 180.0]])
    node, peri, M = (rng.uniform(-720, 720, n) for _ in range(3))
    H = np.concatenate([rng.uniform(-3, 30, n - 1), [np.nan]])
    cls = rng.integers(0, 9, n)
    ref = sbf.quantise(a=a, e=e, inc_deg=inc, node_deg=node, peri_deg=peri, M_deg=M, H=H, cls=cls)
    for k in range(n):
        mine = adapter.quantise_body(float(a[k]), float(e[k]), float(inc[k]), float(node[k]), float(peri[k]),
                                     float(M[k]), None if np.isnan(H[k]) else float(H[k]), int(cls[k]))
        r = ref[k]
        assert mine[1:] == (int(r["e"]), int(r["inc"]), int(r["node"]), int(r["peri"]), int(r["M"]), int(r["H"]), int(r["cls"])), k
    # Negative absolute magnitudes (Pluto, Eris) fit since the shared format's offset.
    assert adapter.dequantise_body(adapter.quantise_body(39.5, 0.25, 17.1, 110.3, 113.8, 14.9, -0.4, 6))[6] == pytest.approx(-0.4)


def test_encoded_file_reads_back_through_the_foundation():
    records = [adapter.quantise_body(2.77, 0.08, 10.6, 80.3, 73.6, 291.4, 3.3, 0),
               adapter.quantise_body(39.5, 0.25, 17.1, 110.3, 113.8, 14.9, -0.4, 6)]
    header = {"layer": "smallbodies", "count": 2, "epoch_tdb_jd": 2461200.5, "unit": "AU", "frame": adapter.SBF_FRAME,
              "origin": "heliocentre", "classes": [{"id": i, "key": k, "count": int(i in (0, 6))} for i, k in enumerate(sbf.CLASSES)],
              "named": [{"index": 0, "name": "Ceres"}], "simulated": False, "source": "test", "license": "test",
              "credit_ids": ["jpl_sbdb"], "build": "u-00000000-0000000", "class_note": "a top-level extra"}
    blob = adapter.encode_sbf(header, records)
    back_header, back = adapter.decode_sbf(blob)
    assert back_header["named"] == [{"index": 0, "name": "Ceres"}] and back_header["class_note"] == "a top-level extra"
    assert [r[1:] for r in back] == [r[1:] for r in records]
    # The defined nested objects take no extra fields (FORMATS.md 1, U2): the old header's would be refused.
    bad = dict(header, classes=[dict(c, approximate=False) for c in header["classes"]])
    with pytest.raises(Exception):
        adapter.encode_sbf(bad, records)


def test_spacecraft_envelope_is_the_shared_one():
    item = {"id": "spacecraft:voyager_1", "name": "Voyager 1", "xyz_au": [-32.24, -165.49, 36.53],
            "vxyz_au_per_day": [-0.001827, -0.009376, 0.002069], "ref": "test"}
    try:
        doc = adapter.json_layer(layer="spacecraft", unit="AU", frame="ICRS", origin="heliocentre", source="test",
                                 license="test", credit_ids=["jpl_horizons"], items=[item],
                                 extras={"epoch_tdb_jd": 2461375.5, "velocity_unit": "AU/day"})
    except Exception as err:  # the item fields are the foundation's (jsonlayer SPACECRAFT_FIELDS)
        pytest.fail(f"envelope refused: {err}")
    assert jsonlayer.loads(jsonlayer.dumps(doc))["epoch_tdb_jd"] == 2461375.5
    assert json.loads(jsonlayer.dumps(doc))["velocity_unit"] == "AU/day"
