"""rings.py on a synthetic occultation profile and a synthetic fact sheet (no network).

  python -m pytest tools/universe/builders/tests/test_rings.py -q   (from the repository root)

The profile below is made here from rings.js's own boundaries with round depths; it is not a copy of
any Cassini product.
"""

import io
import urllib.error

import numpy as np
import pytest
from PIL import Image

from tools.universe.builders import rings

B = rings.read_boundaries(rings.RINGS_JS.read_text())

LABEL = """PDS_VERSION_ID = PDS3
OBJECT = TABLE
  OBJECT = COLUMN
    NAME = RING_RADIUS
    COLUMN_NUMBER = 1
  END_OBJECT = COLUMN
  OBJECT = COLUMN
    NAME = RING_LONGITUDE
    COLUMN_NUMBER = 2
  END_OBJECT = COLUMN
  OBJECT = COLUMN
    NAME = NORMAL_OPTICAL_DEPTH
    COLUMN_NUMBER = 3
  END_OBJECT = COLUMN
  OBJECT = COLUMN
    NAME = NORMAL_OPTICAL_DEPTH_THRESHOLD
    COLUMN_NUMBER = 4
  END_OBJECT = COLUMN
END_OBJECT = TABLE
END
"""


def synthetic_tau(r):
    tau = np.zeros_like(r)
    tau[(r >= B["cInner"]) & (r < B["cOuter"])] = 0.1
    tau[(r >= B["bInner"]) & (r < B["bOuter"])] = 3.0
    tau[(r >= B["cassiniInner"]) & (r < B["cassiniOuter"])] = 0.1
    tau[(r >= B["aInner"]) & (r < B["aOuter"])] = 0.5
    tau[np.abs(r - B["enckeCentre"]) < B["enckeWidth"] / 2] = 0.0
    return tau


def synthetic_table(step=2.0, lo=74000.0, hi=140000.0):
    r = np.arange(lo, hi, step)
    tau = synthetic_tau(r)
    lines = [f"{x:10.3f}, {123.0:7.3f}, {t:8.4f}, {2.5:6.3f}" for x, t in zip(r, tau)]
    return ("\n".join(lines) + "\n").encode()


def test_label_and_table_columns_by_name():
    r, tau, thr = rings.parse_table(synthetic_table().decode(), LABEL)
    assert r[0] == 74000.0 and np.all(np.diff(r) > 0)
    assert tau.max() == 3.0 and thr is not None and thr[0] == 2.5


def test_build_writes_profile_preview_and_json(tmp_path):
    meta = rings.build(synthetic_table(), LABEL.encode(), {"file": "synthetic"}, tmp_path, rings.RINGS_JS.read_text())
    img = np.array(Image.open(tmp_path / "saturn_rings_profile.png"))
    assert img.shape == (1, rings.WIDTH, 4)
    inner, outer = rings.profile_range(B)
    tex = lambda km: img[0, int((km - inner) / (outer - inner) * rings.WIDTH)]  # noqa: E731
    # The B ring's 3.0 is above the 2.5 threshold: held at the threshold, counted.
    assert abs(int(tex((B["bInner"] + B["bOuter"]) / 2)[3]) - round((1 - np.exp(-2.5)) * 255)) <= 1
    assert meta["saturated_samples"] > 0
    assert abs(int(tex((B["cassiniInner"] + B["cassiniOuter"]) / 2)[3]) - round((1 - np.exp(-0.1)) * 255)) <= 1
    assert tex(B["enckeCentre"])[3] == 0
    # The D ring and F ring are outside this profile: no data, transparent, counted.
    assert tex(B["dInner"] + 1000)[3] == 0 and meta["texels_without_data"] > 0
    assert meta["colour_illustrative"] is True and meta["simulated"] is False
    assert Image.open(tmp_path / "saturn_rings_preview.png").size[0] == rings.WIDTH // 4
    # Colour by region (illustrative): the C ring and Cassini Division grey, the B ring tan.
    sat = lambda px: (int(px[:3].max()) - int(px[:3].min())) / int(px[:3].max())  # noqa: E731
    assert sat(tex((B["cInner"] + B["cOuter"]) / 2)) < 0.1 and sat(tex((B["cassiniInner"] + B["cassiniOuter"]) / 2)) < 0.1
    assert sat(tex((B["bInner"] + B["bOuter"]) / 2)) > 0.25
    entry = meta["meta_image_entry"]["saturn_rings_profile.png"]
    assert entry["layer"] == "saturn_rings" and entry["simulated"] is False and entry["format"] == meta["format"]
    assert entry["inner_km"] == inner and entry["outer_km"] == outer and entry["width"] == rings.WIDTH


def test_texel_is_mean_transmission():
    # Half a texel opaque (tau 2), half empty: transmission (1 + e^-2) / 2, not tau 1.
    inner, outer = 0.0, 4.0
    r = np.array([0.5, 1.5, 2.5, 3.5])
    mean, _, empty = rings.resample(r, np.array([2.0, 0.0, 0.0, 0.0]), None, inner, outer, width=2)
    assert mean[0] == pytest.approx((np.exp(-2) + 1) / 2) and mean[1] == pytest.approx(1.0) and empty == 0


def test_a_profile_out_of_place_is_rejected(tmp_path):
    shifted = synthetic_table(lo=74000.0 + 3000, hi=140000.0 + 3000)   # radius scale off by 3,000 km
    r, tau, _ = rings.parse_table(shifted.decode(), LABEL)
    r = r - 3000
    tau = synthetic_tau(r + 3000 * 2)
    with pytest.raises(rings.ProfileError):
        rings.verify(r, tau, B)
    with pytest.raises(rings.ProfileError):
        rings.verify(r[r > 100000], tau[r > 100000], B)   # does not cover the C ring


PAGE = """<html><body><pre>
Ring       Distance (km)       Width (km)
D          66,900 -  74,510      7,500
C          74,658 -  92,000     17,500
B          92,000 - 117,580     25,500
Cassini Division 117,580 - 122,170  4,700
A         122,170 - 136,775     14,600
Encke Gap      133,589            325
F         140,180 (center)    30 - 500
Colombo Gap    77,870             150
Maxwell Gap    87,491             270
Huygens Gap   117,680          285 - 440
Keeler Gap    136,505              35
</pre></body></html>"""


def test_boundaries_found_on_their_rows():
    assert rings.check_boundaries(PAGE, B) == []
    wrong = PAGE.replace("117,580 - 122,170", "117,500 - 122,170")
    missing = rings.check_boundaries(wrong, B)
    assert missing == ["cassiniInner = 117580 km (row 'Cassini')"]
    # A number on another ring's row does not count.
    assert any(m.startswith("enckeCentre") for m in rings.check_boundaries(PAGE.replace("Encke Gap", "Keeler Gap"), B))


def test_a_refusal_is_respected(monkeypatch, capsys):
    calls = []

    def refuse(request, timeout):
        calls.append(request.full_url)
        raise urllib.error.HTTPError(request.full_url, 429, "Too Many Requests", {}, io.BytesIO(b""))

    monkeypatch.setattr(rings.urllib.request, "urlopen", refuse)
    assert rings.main(["--url", "https://example.invalid/x.TAB"]) == 3
    assert len(calls) == 1, "not retried"
    assert "REFUSED" in capsys.readouterr().err
