"""Tests of the Sun's disc builder (sundisc.py) on generated full-disc pictures (no network), and of the sun_disc
image entry through meta.json and gather.

Run from the repository root: python -m pytest tools/universe/builders/tests/test_sundisc.py -q
"""

import io
import json

import numpy as np
import pytest
from PIL import Image

from tools.universe import contract, gather, meta
from tools.universe._container import FormatError
from tools.universe.builders import sundisc as sd

DATE = "2025-06-21T00:00:00Z"


def disc_picture(n=1200, cx=611.3, cy=588.7, r=505.25, flat=False, colour=False, ellipse=1.0, label=True):
    """A synthetic full-disc picture: limb darkening I = 0.4 + 0.6 mu (or flat), two dark spots, sky 0, a bright label
    in a corner; 2 x 2 supersampled at the edge."""
    acc = np.zeros((n, n))
    for oy in (0.25, 0.75):
        for ox in (0.25, 0.75):
            yy, xx = np.mgrid[0:n, 0:n]
            x, y = (xx + ox - 0.5 - cx) / r, (yy + oy - 0.5 - cy) / (r * ellipse)
            rho2 = x * x + y * y
            mu = np.sqrt(np.clip(1 - rho2, 0, 1))
            i = np.where(rho2 <= 1, 1.0 if flat else 0.4 + 0.6 * mu, 0.0)
            spot = (np.hypot(x - 0.3, y + 0.2) < 0.04) | (np.hypot(x + 0.5, y - 0.1) < 0.03)
            acc += np.where(spot & (rho2 <= 1), 0.3 * i, i) / 4
    grey = np.clip(np.rint(230 * acc), 0, 255).astype(np.uint8)
    if label:
        grey[n - 40:n - 10, 10:200] = 255
    rgb = np.repeat(grey[..., None], 3, -1)
    if colour:
        rgb = np.stack([grey, (grey * 0.6).astype(np.uint8), (grey * 0.1).astype(np.uint8)], -1)
    return rgb


def jpeg_bytes(rgb):
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, "JPEG", quality=95)
    return buf.getvalue()


class Report:
    def __init__(self):
        self.failed = []

    def check(self, what, ok, detail=""):
        if not ok:
            self.failed.append(what)
        return ok

    def gate(self):
        if self.failed:
            raise SystemExit(f"refused: {self.failed}")


def test_fit_limb_finds_the_disc_to_a_fraction_of_a_pixel():
    rgb = disc_picture()
    fit = sd.fit_limb(rgb.astype(np.float32).mean(-1))
    # pixel centres at integers: the generator's centre (cx, cy) is in the same coordinates
    assert abs(fit["cx"] - 611.3) < 0.3 and abs(fit["cy"] - 588.7) < 0.3
    assert abs(fit["r"] - 505.25) < 0.9     # the limb where the disc meets the sky: under a pixel out on a sharp one
    assert fit["rms_px"] < 0.3 and fit["flattening"] < 0.0005
    prof = sd.limb_profile(rgb.astype(np.float32).mean(-1), fit)
    assert prof["1"] == 1.0
    for mu in (0.8, 0.5, 0.3):        # I(mu)/I(1) = 0.4 + 0.6 mu
        assert abs(prof[f"{mu:g}"] - (0.4 + 0.6 * mu)) < 0.03, prof


def test_analyse_flags_flattened_colour_and_ellipse():
    assert not sd.analyse(disc_picture())["flattened"]
    assert sd.analyse(disc_picture(flat=True))["flattened"]
    assert sd.analyse(disc_picture(colour=True))["grey_spread"] > sd.GREY_SPREAD
    assert sd.analyse(disc_picture())["grey_spread"] <= sd.GREY_SPREAD
    assert sd.analyse(disc_picture(ellipse=1.01))["fit"]["flattening"] > sd.ROUND_FLAT
    assert "error" in sd.analyse(np.zeros((300, 300, 3), np.uint8))
    for bad in (disc_picture(flat=True), disc_picture(colour=True), disc_picture(ellipse=1.01),
                disc_picture(cx=200)):           # flattened, a colour table, an ellipse, a disc cut by the edge
        with pytest.raises(SystemExit):
            sd.checks(sd.analyse(bad), Report())


def test_make_disc_scales_blanks_and_gives_the_apps_shares():
    rgb = disc_picture(n=2400, cx=1201.1, cy=1190.4, r=950.0)
    data, disc, measured = sd.make_disc(rgb, Report(), log=lambda *_: None)
    with Image.open(io.BytesIO(data)) as im:
        assert im.format == "JPEG" and im.mode == "L" and im.size == (2048, 2048)
        out = np.asarray(im).astype(int)
    assert len(data) <= sd.MAX_BYTES and measured["width"] == measured["height"] == 2048
    k = 2048 / 2400
    # shares: the source centre (pixel coordinates) scaled, + 0.5 px, over the width; radius over the width
    assert abs(disc["cx"] - (1201.1 + 0.5) / 2400) < 3e-4 and abs(disc["cy"] - (1190.4 + 0.5) / 2400) < 3e-4
    assert abs(disc["r"] - 950.0 / 2400) < 5e-4 and abs(measured["disc_px"]["r"] - 950 * k) < 1.1
    assert out[2048 - 25, 50] < 5                       # the label outside the disc is blanked
    assert out[round(disc["cy"] * 2048), round(disc["cx"] * 2048)] > 200   # the disc's centre stays
    assert measured["limb_darkening"]["0.3"] < 0.7


def test_dates_and_hosts():
    assert sd.date_from_name("20250621_000012_4096_HMII.jpg") == "2025-06-21T00:00:12Z"
    assert sd.date_from_name("no_date.jpg") is None
    sd.check_url("https://sdo.gsfc.nasa.gov/assets/img/browse/2025/06/21/20250621_000000_4096_HMII.jpg")
    with pytest.raises(SystemExit):
        sd.check_url("https://example.com/sun.jpg")
    assert sd.pinned(sd.SUN) and sd.SUN["sha1"].startswith("b0d52837")   # pinned from a probe read on a runner


def test_from_file_writes_no_fragment(tmp_path):
    (tmp_path / "in.jpg").write_bytes(jpeg_bytes(disc_picture()))
    assert sd.main(["--from-file", str(tmp_path / "in.jpg"), "--date", DATE, "--out", str(tmp_path / "out")]) == 0
    assert (tmp_path / "out/sun_disc_1200.jpg").is_file()
    assert not (tmp_path / "out/manifest-sundisc.json").exists()
    rep = json.loads((tmp_path / "out/sundisc-report.json").read_text())
    assert rep["pinned"] is False and rep["date"] == DATE and rep["source"]["license"] == "test picture"
    with pytest.raises(SystemExit):
        sd.main(["--from-file", str(tmp_path / "in.jpg"), "--date", "2025-06-21", "--out", str(tmp_path / "o2")])


def test_build_fetches_politely_and_publishes_only_when_pinned(tmp_path, monkeypatch):
    monkeypatch.setenv("UNIVERSE_OUT", str(tmp_path / "out"))
    monkeypatch.setenv("UNIVERSE_CACHE", str(tmp_path / "cache"))
    body = jpeg_bytes(disc_picture())
    url = "https://sdo.gsfc.nasa.gov/assets/img/browse/2025/06/21/20250621_000000_1024_HMII.jpg"
    asked = []

    def opener(u, timeout, max_bytes):
        asked.append(u)
        return 200, {"content-type": "image/jpeg"}, body

    assert sd.build(Report(), url=url, opener=opener, log=lambda *_: None) == 0
    assert asked == [url] and not (tmp_path / "out/manifest-sundisc.json").exists()
    import hashlib
    sha1 = hashlib.sha1(body).hexdigest()
    pin = {"url": url, "date": DATE, "sha1": sha1, "north": "test: north up", "license": "test licence"}
    monkeypatch.setattr(sd, "SUN", {**sd.SUN, **pin})
    assert sd.build(Report(), opener=opener, log=lambda *_: None) == 0
    assert asked == [url]                                      # cached: asked once
    frag = json.loads((tmp_path / "out/manifest-sundisc.json").read_text())
    img = frag["images"]["sun_disc_1200.jpg"]
    assert img["layer"] == "sun_disc" and img["date"] == DATE and set(img["disc"]) == {"cx", "cy", "r"}
    assert frag["credits"]["nasa_sdo_hmi"]["license"] == "test licence" and "sun_disc" in frag["accuracy"]
    # a wrong sha1 stops the build
    with pytest.raises(SystemExit):
        sd.build(Report(), url=url, sha1="0" * 40, opener=opener, log=lambda *_: None)
    # a refusing server is not asked again
    calls = []

    def refusing(u, timeout, max_bytes):
        calls.append(u)
        return 429, {"retry-after": "3600"}, b""

    other = url.replace("_1024_", "_2048_")
    with pytest.raises(Exception, match="429"):
        sd.build(Report(), url=other, opener=refusing, log=lambda *_: None)
    assert calls == [other]


def test_sun_disc_entry_goes_through_meta_and_gather(tmp_path):
    assert contract.LAYERS["sun_disc"].format == "image"
    assert contract.image_info_keys("sun_disc") == ("layer", "license", "credit_ids", "date", "disc")
    data, disc, _ = sd.make_disc(disc_picture(), Report(), log=lambda *_: None)
    run = tmp_path / "run"
    run.mkdir()
    (run / "sun_disc_1200.jpg").write_bytes(data)
    info = {"layer": "sun_disc", "license": "test licence", "credit_ids": ["nasa_sdo_hmi"], "date": DATE, "disc": disc}
    (run / "manifest-sundisc.json").write_text(json.dumps({
        "credits": {"nasa_sdo_hmi": {"short": "NASA/SDO", "text": "t", "url": None, "license": "test licence"}},
        "accuracy": {"sun_disc": "One picture."}, "images": {"sun_disc_1200.jpg": info}}))
    src = gather._scan(gather.Source("run", 1, run), None)
    assert src.layers["sun_disc"][0][2] == info
    entry, _, _ = meta.describe_file(run / "sun_disc_1200.jpg", info)
    assert entry["date"] == DATE and entry["disc"] == disc and entry["width"] == 1200
    entry["path"] = "u-20261205-0000000/sun_disc_1200.jpg"
    meta._check_file(entry, 0)
    assert gather._image_info({**entry, "format": "image"}) == info
    for bad in ({"date": "2025-06-21"}, {"disc": {"cx": 0.5, "cy": 0.5}}, {"disc": {"cx": 1.2, "cy": 0.5, "r": 0.4}},
                {"disc": {"cx": 0.5, "cy": 0.5, "r": 0.6}}):
        with pytest.raises(FormatError):
            meta._check_file({**entry, **bad}, 0)
    with pytest.raises(FormatError, match="date"):
        meta.describe_file(run / "sun_disc_1200.jpg", {k: v for k, v in info.items() if k != "date"})
    # other pictures carry no date or disc
    with pytest.raises(FormatError):
        meta._check_file({**entry, "layer": "saturn_color", "origin": "geocentre"}, 0)


def test_probe_lists_analyses_and_respects_refusals():
    pic = jpeg_bytes(disc_picture(n=600, cx=300, cy=300, r=250, label=False))
    flat = jpeg_bytes(disc_picture(n=600, cx=300, cy=300, r=250, flat=True, label=False))
    folder = ('<a href="20250621_000000_4096_HMII.jpg">a</a> <a href="20250621_000000_4096_HMIIF.jpg">b</a> '
              '<a href="20250621_001500_4096_HMII.jpg">c</a> <a href="20250621_000000_1024_HMIBC.jpg">d</a>').encode()
    calls = []

    def opener(url, timeout, max_bytes):
        calls.append(url)
        if url.endswith("/browse/2025/06/21/"):
            return 200, {"content-type": "text/html"}, folder
        if url.endswith("_HMII.jpg"):
            return 200, {"content-type": "image/jpeg"}, pic
        if url.endswith("_HMIIF.jpg"):
            return 200, {"content-type": "image/jpeg"}, flat
        if "rules.php" in url:
            return 200, {"content-type": "text/html"}, b"<p>Courtesy of NASA/SDO and the AIA, EVE, and HMI science teams.</p>"
        if "helioviewer" in url:
            return 429, {"retry-after": "600"}, b""
        return 404, {}, b"not found"

    lines = []
    assert sd.probe(lines.append, "2025-06-21", opener=opener, sleep=lambda s: None, commons=False) == 0
    text = "\n".join(lines)
    assert "4096 HMII: 2 pictures, first 20250621_000000_4096_HMII.jpg" in text and "1024 HMIBC: 1 pictures" in text
    assert "limb-darkened" in text and "FLATTENED (refused)" in text and "grey (spread" in text
    assert "date from the name 2025-06-21T00:00:00Z" in text
    assert "> Courtesy of NASA/SDO and the AIA, EVE, and HMI science teams." in text
    assert "[HTTP 429] closest image" in text and "Retry-After 600" in text
    assert sum("helioviewer" in u for u in calls) == 1           # refused once: not asked again
    assert "[HTTP 404] images folder" in text


def test_fit_limb_takes_the_limb_where_the_disc_meets_the_sky_in_a_picture_run_down_to_black():
    """SDO's browse JPEGs are not linear in the Sun's light: the limb-darkened disc runs down to black AT the limb
    (an offset clipped away). A threshold at 15% of the bright level then lies well inside the limb (the published
    2025-06-21 picture: 1.2% short); the edge fit finds where the disc meets the sky, to a fraction of a pixel."""
    n, cx, cy, r = 1200, 611.3, 588.7, 505.25
    acc = np.zeros((n, n))
    for oy in (0.25, 0.75):
        for ox in (0.25, 0.75):
            yy, xx = np.mgrid[0:n, 0:n]
            x, y = (xx + ox - 0.5 - cx) / r, (yy + oy - 0.5 - cy) / r
            mu = np.sqrt(np.clip(1 - x * x - y * y, 0, 1))
            lin = np.where(x * x + y * y <= 1, 0.4 + 0.6 * mu, 0.0)
            acc += np.clip((lin - 0.42) / 0.58, 0, 1) / 4      # black from mu = 0.033 (rho = 0.99945) outward
    grey = np.rint(230 * acc).astype(np.float32)
    fit = sd.fit_limb(grey)
    assert abs(fit["r"] - r) < 0.8 and abs(fit["cx"] - cx) < 0.3 and abs(fit["cy"] - cy) < 0.3, fit
    # The old rule (the outermost crossing of 15% of the bright level) falls short by more than 1% here.
    row = grey[int(round(cy)), int(round(cx)):]
    assert np.nonzero(row > 0.15 * np.percentile(grey, 99))[0][-1] < 0.99 * r
