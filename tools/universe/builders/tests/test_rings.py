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
    tau[(r >= B["enckeInner"]) & (r < B["enckeInner"] + B["enckeWidth"])] = 0.0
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
    assert tex(B["enckeInner"] + B["enckeWidth"] / 2)[3] == 0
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


# The numeric lines of the NSSDC page as run 47466862095's log printed them (one number per line), with the
# prose lines around them.
PAGE_LINES = ["width:1000px;", "60,268", "66,900", "74,510", "74,658", "77,871", "87,491", "91,975", "91,975",
              "117,507", "122,340", "133,410", "136,487", "136,780", "139,826", "166,000", "173,000", "180,000",
              "480,000",
              "Rings, ringlets and gaps of width less than 1000 km are listed by inner edge radius.",
              "Greenbelt, MD 20771", "+1-301-286-1258", "V1.0, 17 July 1995", "Last Updated: 19 April 2022, DRW"]
PAGE = "<html><body>\n" + "\n".join(f"<td>{x}</td>" if x[0].isdigit() else f"<p>{x}</p>" for x in PAGE_LINES) + "\n</body></html>"


def test_page_rows_reads_one_number_per_line():
    rows = dict(rings.page_rows(PAGE))
    assert rows["91,975"] == [91975.0] and rows["136,780"] == [136780.0]
    assert rows["Greenbelt, MD 20771"] == [] and rows["Last Updated: 19 April 2022, DRW"] == []
    assert rows["width:1000px;"] == [] and rows["+1-301-286-1258"] == []
    assert sum(1 for _, n in rings.page_rows(PAGE) if n) == 18


def test_boundaries_found_on_the_page():
    edges = [k for k in B if not k.endswith("Width")]
    missing = rings.check_boundaries(PAGE, B)
    # Every edge of the page, gaps and the F ring by inner edge, is found; only Huygens (believed to start at
    # the B ring's outer edge, 117,507, which is on the page too) is among them as a plain number.
    assert missing == [], missing
    assert {"enckeInner", "fInner", "colomboInner", "maxwellInner", "keelerInner", "huygensInner"} <= set(edges)
    wrong = PAGE.replace("<td>117,507</td>", "<td>117,580</td>")
    assert "bOuter = 117507 km (row 'B')" in rings.check_boundaries(wrong, B)
    gone = PAGE.replace("<td>136,487</td>", "<p>Keeler</p>")
    assert rings.check_boundaries(gone, B) == ["keelerInner = 136487 km (row 'Keeler')"]


def test_widths_are_checked_separately():
    # The log of run 47479780237 printed no number under 1000: every width is to verify, none is an edge.
    no_width = rings.check_widths(PAGE, B)
    assert len(no_width) == 6 and all("Width" in m for m in no_width)
    with_widths = PAGE.replace("<p>Greenbelt", "<td>325</td>\n<td>30</td>\n<td>150</td>\n<td>270</td>\n<td>285</td>\n<td>35</td>\n<p>Greenbelt")
    assert rings.check_widths(with_widths, B) == []
    assert len(rings.check_widths(with_widths.replace("<td>270</td>", "<p>Maxwell</p>"), B)) == 1


def test_page_table_numbers_every_line_in_order():
    page = "<p>Encke Gap</p>\n<td>133,410</td>\n<td>325</td>\n\n<p>F ring</p>\n<td>139,826</td>\n<td>30</td>"
    assert rings.page_table(page) == ["   1 | Encke Gap", "   2 | 133,410", "   3 | 325", "   4 | F ring", "   5 | 139,826", "   6 | 30"]


def test_check_boundaries_prints_the_table_and_exit_codes(monkeypatch, capsys):
    page = PAGE.replace("<p>Greenbelt", "<p>Encke Gap</p>\n<td>325</td>\n<p>Greenbelt")
    monkeypatch.setattr(rings, "fetch", lambda url: page.encode())
    assert rings.main(["--check-boundaries"]) == 0   # edges all found; widths to verify do not fail it
    out = capsys.readouterr().out
    assert "   | Encke Gap" not in out and "| Encke Gap" in out and "| 325" in out
    assert "WIDTH TO VERIFY: enckeWidth" not in out and "WIDTH TO VERIFY: fWidth" in out
    assert "NOT ON THE SOURCE PAGE" not in out
    monkeypatch.setattr(rings, "fetch", lambda url: page.replace("<td>133,410</td>", "").encode())
    assert rings.main(["--check-boundaries"]) == 1
    assert "NOT ON THE SOURCE PAGE: enckeInner = 133410" in capsys.readouterr().out


def test_a_refusal_is_respected(monkeypatch, capsys):
    calls = []

    def refuse(request, timeout):
        calls.append(request.full_url)
        raise urllib.error.HTTPError(request.full_url, 429, "Too Many Requests", {}, io.BytesIO(b""))

    monkeypatch.setattr(rings.urllib.request, "urlopen", refuse)
    assert rings.main(["--url", "https://example.invalid/x.TAB"]) == 3
    assert len(calls) == 1, "not retried"
    assert "REFUSED" in capsys.readouterr().err


# ---- Uranus's rings (BODIES-PLAN 13): a MADE-UP page in two layouts, not the NSSDC page ----

URANUS = rings.read_uranus_radii(rings.RINGS_JS.read_text())


def test_uranus_radii_are_read_from_rings_js():
    assert set(URANUS) == {"six", "five", "four", "alpha", "beta", "eta", "gamma", "delta", "epsilon"}
    assert URANUS["epsilon"] == 51149 and URANUS["six"] == 41837


def test_uranus_radii_found_one_per_line_or_in_a_row():
    per_line = "<html>" + "".join(f"<td>{r:,.0f}</td>\n" for r in URANUS.values()) + "<td>1-3</td></html>"
    assert rings.check_uranus(per_line, URANUS) == []
    in_rows = "<pre>\n" + "\n".join(f"{n:8s} {r:,.0f}   2-3    0.3" for n, r in URANUS.items()) + "\n</pre>"
    assert rings.check_uranus(in_rows, URANUS) == []
    # A radius off by 10 km, or a number that is only part of a bigger one, is not found.
    assert rings.check_uranus(in_rows.replace("51,149", "51,150"), URANUS) == ["epsilon = 51149 km"]
    assert rings.check_uranus(in_rows.replace("41,837", "141,837"), URANUS) == ["six = 41837 km"]


def test_check_uranus_prints_the_table_and_exit_codes(monkeypatch, capsys):
    page = "<pre>\n" + "\n".join(f"{n} {r:,.0f} 1-3 0.2-0.3" for n, r in URANUS.items()) + "\n</pre>"
    monkeypatch.setattr(rings, "fetch", lambda url: page.encode())
    assert rings.main(["--check-uranus"]) == 0
    out = capsys.readouterr().out
    assert "| epsilon 51,149 1-3 0.2-0.3" in out and "all 9 ring radii found" in out
    monkeypatch.setattr(rings, "fetch", lambda url: page.replace("47,627", "47,630").encode())
    assert rings.main(["--check-uranus"]) == 1
    assert "NOT ON THE SOURCE PAGE: gamma = 47627 km" in capsys.readouterr().out
