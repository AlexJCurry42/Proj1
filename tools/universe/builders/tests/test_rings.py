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
    assert Image.open(tmp_path / "saturn_rings_preview.png").size == (rings.WIDTH // 4, 320 + 44)
    assert not (tmp_path / rings.FRAGMENT).exists() and meta["published"] is False
    # Colour by region (illustrative): the C ring and Cassini Division grey, the B ring tan.
    sat = lambda px: (int(px[:3].max()) - int(px[:3].min())) / int(px[:3].max())  # noqa: E731
    assert sat(tex((B["cInner"] + B["cOuter"]) / 2)) < 0.1 and sat(tex((B["cassiniInner"] + B["cassiniOuter"]) / 2)) < 0.1
    assert sat(tex((B["bInner"] + B["bOuter"]) / 2)) > 0.25
    entry = meta["image_entry"]
    assert entry["layer"] == "saturn_rings" and meta["simulated"] is False
    assert entry["profile"] == {"format": rings.read_profile_format(rings.RINGS_JS.read_text()), "inner_km": inner,
                                "outer_km": outer, "colour_illustrative": True}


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


# ---- the published layer (rings.py -> manifest-rings.json -> meta.json saturn_rings), all offline ----

import base64  # noqa: E402
import hashlib  # noqa: E402
import json  # noqa: E402

from tools.universe import contract, gather, meta as meta_mod  # noqa: E402
from tools.universe._container import FormatError  # noqa: E402

FIXTURE_DIR = rings.ROOT / "tests" / "fixtures" / "universe-rings"


def labelled(product_id="RSS_TEST_TAU", extra=""):
    return LABEL.replace("OBJECT = TABLE", f'PRODUCT_ID = "{product_id}"\nDATA_SET_ID = "TEST-DATA-SET"\n{extra}'
                         "START_TIME = 2005-05-03T07:00:00\nOBJECT = TABLE", 1)


class Server:
    """A fake host: url -> (status, body); every request recorded."""

    def __init__(self, pages):
        self.pages, self.calls = pages, []

    def urlopen(self, request, timeout):
        url = request.full_url
        self.calls.append(url)
        status, body = self.pages.get(url, (404, b"not found"))
        if status != 200:
            raise urllib.error.HTTPError(url, status, "x", {}, io.BytesIO(body))
        return io.BytesIO(body)


def serve(monkeypatch, pages):
    server = Server(pages)
    monkeypatch.setattr(rings.urllib.request, "urlopen", server.urlopen)
    return server


URL = "https://pds-rings.example/volumes/V/data/Rev007/RSS_TEST_TAU.TAB"


def test_the_contract_takes_a_ring_profile():
    assert contract.LAYERS["saturn_rings"].format == "image" and not contract.LAYERS["saturn_rings"].simulated
    assert contract.image_info_keys("saturn_rings") == ("layer", "license", "credit_ids", "profile")


def test_unpublished_run_logs_everything_and_writes_no_fragment(tmp_path, monkeypatch, capsys):
    table = synthetic_table()
    server = serve(monkeypatch, {URL: (200, table), URL[:-4] + ".LBL": (200, labelled().encode())})
    assert rings.main(["--url", URL, "--out", str(tmp_path)], sleep=lambda s: None) == 0
    out = capsys.readouterr().out
    sha = hashlib.sha256(table).hexdigest()
    assert server.calls == [URL[:-4] + ".LBL", URL]
    assert "product id: RSS_TEST_TAU" in out and f"sha256 {sha}" in out and "[PASS] the B ring is opaque" in out
    assert "DATA_SET_ID" in out and "column 3: NORMAL_OPTICAL_DEPTH" in out and "statistics:" in out
    assert "CREDIT TO VERIFY" in out
    assert f"NOT PUBLISHED: no sha256 pinned for this table; to publish, run again with --sha256 {sha}" in out
    size, rest = out.split("BEGIN-BASE64 saturn_rings_preview.png ")[1].split("END-BASE64")[0].split("\n", 1)
    data = base64.b64decode("".join(rest.split()))
    assert len(data) == int(size) < rings.PREVIEW_MAX_BYTES and data == (tmp_path / rings.PREVIEW_PNG).read_bytes()
    assert not (tmp_path / rings.FRAGMENT).exists() and (tmp_path / rings.PROFILE_PNG).is_file()
    # gather leaves an image no fragment names as a side file: nothing is published
    src = gather._scan(gather.Source("run", 1, tmp_path), None)
    assert "saturn_rings" not in src.layers and (tmp_path / rings.PROFILE_PNG) in src.side_files


def test_publishing_run_needs_the_sha256_and_writes_the_fragment(tmp_path, monkeypatch, capsys):
    table = synthetic_table()
    sha = hashlib.sha256(table).hexdigest()
    label = labelled(extra='PRODUCER_FULL_NAME = "A. N. AUTHOR"\n').encode()
    serve(monkeypatch, {URL: (200, table), URL[:-4] + ".LBL": (200, label)})
    assert rings.main(["--url", URL, "--out", str(tmp_path / "bad"), "--sha256", "0" * 64], sleep=lambda s: None) == 1
    assert "SHA256 MISMATCH" in capsys.readouterr().out and not (tmp_path / "bad" / rings.FRAGMENT).exists()
    assert rings.main(["--url", URL, "--out", str(tmp_path), "--sha256", sha], sleep=lambda s: None) == 0
    out = capsys.readouterr().out
    assert "PUBLISHABLE" in out and "CREDIT TO VERIFY" not in out
    frag = json.loads((tmp_path / rings.FRAGMENT).read_text())
    cid = rings.PRODUCT["credit_id"]
    credit = frag["credits"][cid]
    assert credit["license"] == rings.PRODUCT["license"] and "by A. N. AUTHOR" in credit["text"]
    assert "RSS_TEST_TAU" in credit["text"] and "TEST-DATA-SET" in credit["text"]
    assert "Ring-Moon Systems Node" in credit["text"] and credit["url"] == URL.rsplit("/", 1)[0] + "/"
    acc = frag["accuracy"]["saturn_rings"]
    assert "2005-05-03" in acc and "threshold" in acc and "colour is illustrative" in acc   # the B ring saturates at 2.5
    info = frag["images"][rings.PROFILE_PNG]
    assert info["layer"] == "saturn_rings" and info["credit_ids"] == [cid] and info["profile"]["colour_illustrative"] is True
    # through gather and meta.json's checks, as the build does it
    src = gather._scan(gather.Source("run", 1, tmp_path), None)
    assert src.layers["saturn_rings"][0][2] == info
    entry, _, _ = meta_mod.describe_file(tmp_path / rings.PROFILE_PNG, info)
    assert (entry["width"], entry["height"], entry["media_type"]) == (rings.WIDTH, 1, "image/png")
    entry["path"] = "u-20261205-0000000/saturn_rings_profile.png"
    meta_mod._check_file(entry, 0)
    for bad in ({"height": 2}, {"profile": {**info["profile"], "colour_illustrative": False}},
                {"profile": {**info["profile"], "inner_km": 150000.0}}, {"profile": {"format": "x"}}):
        with pytest.raises(FormatError):
            meta_mod._check_file({**entry, **bad}, 0)
    with pytest.raises(FormatError, match="profile"):
        meta_mod.describe_file(tmp_path / rings.PROFILE_PNG, {k: v for k, v in info.items() if k != "profile"})


def test_a_missing_product_lists_its_folder_without_hammering(tmp_path, monkeypatch, capsys):
    folder = URL.rsplit("/", 1)[0] + "/"
    page = ('<pre><a href="?C=N">Name</a> <a href="/volumes/V/data/">Parent Directory</a>\n'
            '<a href="RSS_TEST_TAU_01KM.TAB">RSS_TEST_TAU_01KM.TAB</a>  2009-01-01 12:00   11M\n'
            '<a href="RSS_TEST_TAU_01KM.LBL">RSS_TEST_TAU_01KM.LBL</a>  2009-01-01 12:00   9.1K\n</pre>').encode()
    server = serve(monkeypatch, {folder: (200, page)})
    assert rings.main(["--url", URL, "--out", str(tmp_path)], sleep=lambda s: None) == 2
    cap = capsys.readouterr()
    assert server.calls == [URL[:-4] + ".LBL", folder]
    assert "PRODUCT NOT FOUND: HTTP 404" in cap.out and f"{folder}RSS_TEST_TAU_01KM.TAB  2009-01-01 12:00   11M" in cap.out
    assert "Parent Directory" not in cap.out and "PRODUCT NOT FOUND" in cap.err
    # the folder missing too: the one above it, and no more
    server = serve(monkeypatch, {})
    assert rings.main(["--url", URL, "--out", str(tmp_path)], sleep=lambda s: None) == 2
    assert server.calls == [URL[:-4] + ".LBL", folder, folder.rstrip("/").rsplit("/", 1)[0] + "/"]
    # a refusal while listing: respected, exit 3
    server = serve(monkeypatch, {folder: (503, b"busy")})
    assert rings.main(["--url", URL, "--out", str(tmp_path)], sleep=lambda s: None) == 3
    assert server.calls == [URL[:-4] + ".LBL", folder]


def test_probe_shows_the_label_and_the_folder(monkeypatch, capsys):
    folder = URL.rsplit("/", 1)[0] + "/"
    server = serve(monkeypatch, {URL[:-4] + ".LBL": (200, labelled().encode()),
                                 folder: (200, b'<a href="RSS_TEST_TAU.TAB">x</a> 11M\n')})
    assert rings.main(["--probe", "--url", URL], sleep=lambda s: None) == 0
    out = capsys.readouterr().out
    assert server.calls == [URL[:-4] + ".LBL", folder]     # never the table
    assert 'PRODUCT_ID = "RSS_TEST_TAU"' in out and "column 1: RING_RADIUS" in out and f"{folder}RSS_TEST_TAU.TAB" in out


def test_label_fields_and_tables_in_other_layouts():
    fields = rings.label_fields('PDS_VERSION_ID = PDS3\nDATA_SET_NAME = "CASSINI RSS\n   RING PROFILES"\n'
                                'PRODUCER_FULL_NAME = "N/A"\nOBJECT = TABLE\nNAME = X\nEND_OBJECT = TABLE\n')
    assert fields["DATA_SET_NAME"] == "CASSINI RSS RING PROFILES" and "NAME" not in fields
    assert rings.authors(fields) is None
    # white-space separated, a text column, an ingress profile (radius falling): read and sorted
    lines = [f"{x:10.3f} 2005-123T07:00:00 {0.1:8.4f} 2.5" for x in (80003.0, 80002.0, 80001.0)]
    label = LABEL.replace("RING_LONGITUDE", "UTC_TIME")
    r, tau, thr = rings.parse_table("\n".join(lines), label)
    assert list(r) == [80001.0, 80002.0, 80003.0] and list(thr) == [2.5] * 3
    with pytest.raises(rings.ProfileError, match="cannot be read"):
        rings.parse_table("80001.0, x, nan?, 2.5", LABEL)


def test_the_app_fixture_is_what_the_builder_makes(tmp_path):
    """tests/fixtures/universe-rings (the browser test's profile) regenerates from rings.py --fixture: a MADE-UP
    profile with an opaque band in the C ring and an empty gap in the B ring."""
    assert rings.main(["--fixture", str(tmp_path)]) == 0
    assert sorted(p.name for p in tmp_path.iterdir()) == sorted(p.name for p in FIXTURE_DIR.iterdir())
    got = np.array(Image.open(tmp_path / rings.PROFILE_PNG))
    want = np.array(Image.open(FIXTURE_DIR / rings.PROFILE_PNG))
    assert got.shape == (1, rings.WIDTH, 4) and np.array_equal(got, want)
    frag = json.loads((FIXTURE_DIR / rings.FRAGMENT).read_text())
    new = json.loads((tmp_path / rings.FRAGMENT).read_text())
    for f in (frag, new):
        f["files"][0].pop("bytes"), f["files"][0].pop("sha256")   # PNG bytes may differ between Pillow versions
    assert new == frag and "NOT CASSINI DATA" in frag["credits"]["rings_fixture"]["text"]
    inner, outer = rings.profile_range(B)
    alpha = lambda km: int(want[0, int((km - inner) / (outer - inner) * rings.WIDTH), 3])  # noqa: E731
    assert alpha(sum(rings.SYNTHETIC_BAND_KM) / 2) > 230 and alpha(78000) < 30          # the band in the C ring
    assert alpha(sum(rings.SYNTHETIC_GAP_KM) / 2) == 0 and alpha(100000) > 230          # the gap in the B ring
