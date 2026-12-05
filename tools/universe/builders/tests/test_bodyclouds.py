"""Tests of Earth's `clouds` channel (bodyclouds.py) on synthetic pictures and the browser fixture (no network).

Run from the repository root: python -m pytest tools/universe/builders/tests/test_bodyclouds.py -q
"""

import io
import json
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from tools.universe.builders import bodyclouds as bc
from tools.universe.builders import bodytiles as bt

FIXTURE = Path(__file__).resolve().parents[4] / "tests" / "fixtures" / "universe-tiles" / "earth"
DISC = (30.0, 10.0, 6.0)     # lon, lat, radius (degrees) of a made-up opaque cloud


def _grid(w, h):
    lon = (np.arange(w) + 0.5) / w * 360 - 180
    lat = 90 - (np.arange(h) + 0.5) / h * 180
    return np.meshgrid(lon, lat)


def _sep(lon, lat, lon0, lat0):
    a, b, a0, b0 = map(np.radians, (lon, lat, lon0, lat0))
    return np.degrees(np.arccos(np.clip(np.sin(b) * np.sin(b0) + np.cos(b) * np.cos(b0) * np.cos(a - a0), -1, 1)))


def _pictures(w=2048, h=1024):
    """Colour (sea west of longitude 0, land east) and clouds (an opaque disc, a half-grey band at 50 S, black)."""
    lon, lat = _grid(w, h)
    colour = np.where((lon < 0)[..., None], np.array([11, 10, 50]), np.array([120, 110, 60])).astype(np.uint8)
    grey = np.where(_sep(lon, lat, DISC[0], DISC[1]) <= DISC[2], 255, np.where(np.abs(lat + 50) < 5, 128, 0))
    return colour, np.repeat(grey.astype(np.uint8)[..., None], 3, -1)


def _texel(root, lon, lat, level=1):
    f, a, b = bt.dir_to_face(bt.lonlat_to_dir(lon, lat))
    n = bt.face_px(level)
    i, j = int((a + 1) / 2 * n), int((1 - b) / 2 * n)
    with Image.open(root / f"clouds/{level}/{int(f)}/{j // 254}_{i // 254}.png") as im:
        assert im.mode == "L" and im.size == (256, 256)
        return bc.decode(np.asarray(im)[j % 254 + 1, i % 254 + 1])


def test_cover_encode_decode():
    grey = np.array([[0, 64, 128, 255]], np.uint8)
    cover = bc.cover_field(grey)
    assert cover.shape == (1, 4, 1) and cover.dtype == np.float32
    assert np.allclose(cover[..., 0], [0, 64 / 255, 128 / 255, 1])
    assert bc.encode(cover).tolist() == [[0, 64, 128, 255]]
    assert np.allclose(bc.decode(bc.encode(cover)), cover[..., 0])
    # a colour file: the mean of its channels
    assert bc.cover_field(np.array([[[255, 0, 0]]], np.uint8))[0, 0, 0] == pytest.approx(1 / 3)


def test_cover_fraction_is_by_area():
    n = 64
    full = [np.ones((n, n, 1), np.float32) for _ in range(6)]
    assert bc.cover_fraction(full) == pytest.approx(1.0)
    half = [np.ones((n, n, 1), np.float32) if f < 3 else np.zeros((n, n, 1), np.float32) for f in range(6)]
    assert bc.cover_fraction(half) == pytest.approx(0.5)


def test_tile_clouds_writes_the_channel(tmp_path):
    colour, clouds = _pictures()
    bt.tile_body(colour, "earth", tmp_path, max_level=None, source={"title": "test"}, log=lambda *_: None)
    src = {"title": "c.png", "date": "2002-07-15", "license": "test picture"}
    index = bc.tile_clouds(bc.cover_field(clouds), "earth", tmp_path, source=src, log=lambda *_: None)
    root = tmp_path / "earth"
    assert json.loads((root / "index.json").read_text()) == index
    c = index["channels"]["clouds"]
    assert c["levels"] == index["channels"]["color"]["levels"] == [0, 1] and c["extension"] == "png"
    assert c["date"] == "2002-07-15" and c["source"] == src and c["simulated_fraction"] is None
    assert "not a measured optical depth" in c["encoding"] and "simulated" in c["snapshot"]
    written = sorted(str(p.relative_to(root)) for p in (root / "clouds").rglob("*.png"))
    assert sorted(bt.tile_paths(index, "clouds")) == written and len(written) == 30
    assert (tmp_path / "earth_clouds_contact.png").is_file()
    assert _texel(root, DISC[0], DISC[1]) == 1.0               # inside the opaque cloud
    assert _texel(root, -60, 20) == 0.0                         # clear sky
    assert abs(_texel(root, 100, -50) - 128 / 255) < 0.01        # the half-grey band
    # area: the disc (about 0.27% of the sphere) and the band (cos 50 deg x 10 deg / 180 deg x ... ~6% at half cover)
    band = (np.sin(np.radians(-45)) - np.sin(np.radians(-55))) / 2 * 128 / 255
    assert abs(c["cover_fraction"] - (band + (1 - np.cos(np.radians(DISC[2]))) / 2)) < 0.004
    # capped lower: only level 0
    capped = bc.tile_clouds(bc.cover_field(clouds), "earth", tmp_path, source=src, max_level=0, log=lambda *_: None)
    assert capped["channels"]["clouds"]["levels"] == [0]


def test_cli_from_file_and_fragment(tmp_path, monkeypatch):
    colour, clouds = _pictures()
    Image.fromarray(colour).save(tmp_path / "c.png")
    Image.fromarray(clouds[..., 0]).save(tmp_path / "k.png")
    monkeypatch.setenv("UNIVERSE_OUT", str(tmp_path / "out"))
    assert bt.main(["--from-file", str(tmp_path / "c.png"), "--name", "earth", "--clouds", str(tmp_path / "k.png")]) == 0
    index = json.loads((tmp_path / "out/bodytiles/earth/index.json").read_text())
    c = index["channels"]["clouds"]
    assert c["source"]["license"] == "test picture" and c["source"]["title"] == "k.png" and c["date"] == "test"
    frag = json.loads((tmp_path / "out/manifest-bodytiles-earth.json").read_text())
    assert frag["tiles"]["earth_tiles"]["count"] == 60 and frag["tiles"]["earth_tiles"]["license"] == "test picture"
    assert (tmp_path / "out/bodytiles/earth_clouds_contact.png").is_file()
    # --from-file needs the cloud picture; and clouds are Earth's
    with pytest.raises(SystemExit):
        bt.main(["--from-file", str(tmp_path / "c.png"), "--name", "earth", "--clouds"])
    with pytest.raises(SystemExit):
        bt.main(["--from-file", str(tmp_path / "c.png"), "--name", "moon", "--clouds", str(tmp_path / "k.png")])
    # bodyclouds.py on its own adds the channel to tiles already built (offline), with a stated date
    assert bc.main(["--from-file", str(tmp_path / "k.png"), "--tiles", str(tmp_path / "out/bodytiles"), "--date", "2001-02"]) == 0
    assert json.loads((tmp_path / "out/bodytiles/earth/index.json").read_text())["channels"]["clouds"]["date"] == "2001-02"


def test_fragment_refuses_unpinned_clouds_and_credits_pinned(tmp_path):
    from tools.universe import contract
    folder = tmp_path / "bodytiles"
    folder.mkdir()
    colour, clouds = _pictures(1016, 508)
    base = {"title": "c", "license": "PD", "credit_id": "c", "credit": {"text": "c"}}
    bt.tile_body(colour, "earth", folder, max_level=None, source=base, log=lambda *_: None)
    bc.tile_clouds(bc.cover_field(clouds), "earth", folder, log=lambda *_: None,
                   source={**base, "credit_id": "k", "credit": {"text": "Clouds: k."}, "date": "2002", "pinned": False})
    lines = []
    assert "earth_tiles" in contract.LAYERS
    assert bt.fragment(tmp_path, "earth", log=lines.append) is None
    assert any("clouds" in line and "not publishable" in line for line in lines), lines
    index = json.loads((folder / "earth/index.json").read_text())
    index["channels"]["clouds"]["source"].update(pinned=True, accuracy="One moment of 2002.")
    (folder / "earth/index.json").write_text(json.dumps(index))
    frag = json.loads(bt.fragment(tmp_path, "earth", log=lines.append).read_text())
    assert sorted(frag["credits"]) == ["c", "k"] and frag["tiles"]["earth_tiles"]["credit_ids"] == ["c", "k"]
    assert frag["accuracy"]["earth_tiles"] == "Clouds: One moment of 2002."


class Report:
    def __init__(self, *_):
        self.failed = []

    def check(self, what, ok, detail=""):
        if not ok:
            self.failed.append(what)
        return ok

    def gate(self):
        if self.failed:
            raise SystemExit(f"refused: {self.failed}")


def test_source_is_pinned_from_runner_reads(monkeypatch):
    # Pinned on 5 Dec 2026 from a probe and a trial read on runners: the layer, the day, the terms.
    assert bc.pinned(bc.CLOUDS) and bc.CLOUDS["date"] == "2025-09-22" and "NASA" in bc.CLOUDS["license"]
    assert bc.CLOUDS["layer"] in bc.GIBS_LAYERS
    # An unpinned table asks nothing:
    monkeypatch.setattr(bc, "CLOUDS", {**bc.CLOUDS, "layer": None, "date": None, "license": None})
    assert bc.CLOUDS["credit_id"] and "GIBS" in bc.CLOUDS["credit"]["text"]
    assert not bc.pinned(bc.COMMONS_CLOUDS) and any("Blue Marble" in s for s in bc.CANDIDATES["searches"])
    assert "File:Cloud combined 2048.jpg" not in bc.CANDIDATES["titles"]      # asked in run 47518983264: absent
    asked = []
    with pytest.raises(SystemExit, match="GIBS layer"):
        bc.fetch_gibs(Report(), opener=lambda *a: asked.append(a), sleep=lambda s: None)
    with pytest.raises(SystemExit, match="YYYY-MM-DD"):
        bc.fetch_gibs(Report(), layer=bc.GIBS_LAYERS[0], date="2025-6-1", opener=lambda *a: asked.append(a))
    assert asked == []
    with pytest.raises(SystemExit, match="pinned Commons file"):
        bc.fetch_clouds(Report())
    assert all(bc.DATE_RE.match(d) for d in ("2002", "2002-07", "2002-07-15"))
    assert not any(bc.DATE_RE.match(d) for d in ("July 2002", "test", "2002-7-1"))


# ---------------------------------------------------------------- GIBS: a made-up Earth served by a fake GIBS

DAY, PREV = "2025-06-21", "2025-06-20"
OCEAN, WHITE, DESERT = (20, 40, 90), (240, 240, 240), (210, 170, 110)


def fake_earth(lon, lat, date):
    """RGBA of a made-up mosaic: ocean; a cloud disc at 30 E 10 N; a desert; snow on an ice sheet (50..30 W,
    65..80 N); a swath gap 100..80 W on the day (where the day before has a cloud band at 0..10 N); the polar
    night south of 70 S on both days."""
    rgba = np.zeros(lon.shape + (4,), np.uint8)
    rgba[...] = (*OCEAN, 255)
    rgba[(lon > 0) & (lon < 20) & (lat > 15) & (lat < 30)] = (*DESERT, 255)
    rgba[(lon > -50) & (lon < -30) & (lat > 65) & (lat < 80)] = (250, 250, 250, 255)
    if date == DAY:
        rgba[_sep(lon, lat, 30, 10) <= 10] = (*WHITE, 255)
        rgba[(lon > -100) & (lon < -80)] = 0
    elif date == PREV:
        rgba[(lon > -100) & (lon < -80) & (lat > 0) & (lat < 10)] = (*WHITE, 255)
    rgba[lat < -70] = 0
    return rgba


def fake_gibs(calls, status=200):
    """An opener answering GIBS GetMap requests from fake_earth (PNG with alpha), counting the calls."""
    import urllib.parse

    def opener(url, timeout, max_bytes):
        calls.append(url)
        if status != 200:
            return status, {"retry-after": "60"}, b""
        q = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(url).query))
        lat0, lon0, lat1, lon1 = map(float, q["BBOX"].split(","))
        w, h = int(q["WIDTH"]), int(q["HEIGHT"])
        lon = lon0 + (np.arange(w) + 0.5) / w * (lon1 - lon0)
        lat = lat1 - (np.arange(h) + 0.5) / h * (lat1 - lat0)
        lo, la = np.meshgrid(lon, lat)
        buf = io.BytesIO()
        Image.fromarray(fake_earth(lo, la, q["TIME"]), "RGBA").save(buf, "PNG")
        return 200, {"content-type": "image/png"}, buf.getvalue()
    return opener


def colour_map(w=1024, h=512):
    lon, lat = _grid(w, h)
    return fake_earth(lon, lat, "the colour map")[..., :3].copy()


def _at(cover, lon, lat):
    h, w = cover.shape[:2]
    return float(cover[int((90 - lat) / 180 * h), int((lon + 180) / 360 * w), 0])


def test_wms_requests_and_pieces():
    p = bc.pieces(8192, 2048)
    assert len(p) == 8 and p[0] == (0, 0, (-180, 0, -90, 90)) and p[-1] == (1, 3, (90, -90, 180, 0))
    url = bc.wms_url("MODIS_Terra_CorrectedReflectance_TrueColor", DAY, p[0][2], 2048, 2048)
    assert url.startswith("https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?")
    for part in ("CRS=EPSG%3A4326", "BBOX=0%2C-180%2C90%2C-90", "TIME=2025-06-21", "TRANSPARENT=TRUE",
                 "FORMAT=image%2Fpng", "WIDTH=2048", "VERSION=1.3.0"):
        assert part in url, part
    with pytest.raises(ValueError):
        bc.pieces(1000, 300)
    assert bc.previous_day("2025-03-01") == "2025-02-28"


def test_cover_rule_and_no_data():
    px = np.array([[[240, 240, 240, 255], [128, 128, 128, 255], [*DESERT, 255], [*OCEAN, 255], [200, 210, 230, 255],
                    [0, 0, 0, 0]]], np.uint8)
    c = bc.cover_from_truecolour(px)[0]
    assert c[0] == 1.0 and c[3] == 0.0 and c[2] == 0.0 and c[4] == 1.0
    assert c[1] == pytest.approx((128 / 255 - 0.45) / 0.35, abs=1e-5)
    assert bc.nodata(px)[0].tolist() == [False] * 5 + [True]
    # a file without alpha: pure black is no data, a dark sea is not
    buf = io.BytesIO()
    Image.fromarray(np.array([[[0, 0, 0], [2, 3, 1], [10, 20, 40]]], np.uint8)).save(buf, "PNG")
    assert bc.nodata(bc.decode_rgba(buf.getvalue()))[0].tolist() == [True, True, False]
    assert "ramp(V from 0.45 to 0.80)" in bc.COVER_RULE and bc.RULE_V == (0.45, 0.80)
    m = np.zeros((180, 360), bool)
    m[:90] = True
    assert bc.area_percent(m) == pytest.approx(50, abs=0.01)


def test_fetch_gibs_derives_fills_and_counts(tmp_path, monkeypatch):
    monkeypatch.setenv("UNIVERSE_CACHE", str(tmp_path / "cache"))
    calls, lines = [], []
    layer = bc.GIBS_LAYERS[0]
    cover, source, extra = bc.fetch_gibs(Report(), layer=layer, date=DAY, colour=colour_map(), opener=fake_gibs(calls),
                                         sleep=lambda s: None, width=1024, piece=256, log=lines.append)
    assert len(calls) == 16 and all("TIME=2025-06-2" in u for u in calls)    # 8 pieces, the day and the day before
    assert cover.shape == (512, 1024, 1)
    assert _at(cover, 30, 10) == 1.0                  # the cloud
    assert _at(cover, 10, 20) == 0.0                  # the desert: bright but coloured
    assert _at(cover, 150, 0) == 0.0                  # the sea
    assert _at(cover, -90, 5) == 1.0                  # the gap, filled from the day before (its cloud band)
    assert _at(cover, -90, 40) == 0.0                 # the gap, filled: clear that day
    assert _at(cover, -40, 72) == 0.0                 # snow on the ice sheet: masked by the colour map
    assert _at(cover, 0, -80) == 0.0                  # the polar night: no data, shown clear
    assert extra["nodata_percent"] == pytest.approx(100 * (1 - np.sin(np.radians(70))) / 2, abs=0.3)
    assert extra["filled_percent"] == pytest.approx(100 * 20 / 360 * (1 + np.sin(np.radians(70))) / 2, abs=0.3)
    assert extra["ice_masked_percent"] == pytest.approx(
        100 * 20 / 360 * (np.sin(np.radians(80)) - np.sin(np.radians(65))) / 2, abs=0.1)
    assert extra["derived"] is True and extra["rule"] == bc.COVER_RULE and extra["fill_date"] == PREV
    assert "not one instant" in extra["snapshot"] and "10:30" in extra["snapshot"] and "Terra (MODIS)" in extra["snapshot"]
    assert source["pinned"] is False and source["license"] == bc.LICENSE_TO_VERIFY and source["date"] == DAY
    assert len(source["mosaic_sha1"]) == 40 and source["fill_mosaic_sha1"] != source["mosaic_sha1"]
    assert "not one instant" in source["accuracy"] and "sea ice" in source["accuracy"]
    assert any(source["mosaic_sha1"] in line for line in lines)
    # pinned (layer, day, licence) with an older mosaic sha1: a warning naming both, not a failure; nothing re-asked
    monkeypatch.setattr(bc, "CLOUDS", {**bc.CLOUDS, "layer": layer, "date": DAY, "license": "test licence",
                                       "mosaic_sha1": "0" * 40})
    lines.clear()
    _, source2, _ = bc.fetch_gibs(Report(), colour=colour_map(), opener=fake_gibs(calls), sleep=lambda s: None,
                                  width=1024, piece=256, log=lines.append)
    assert len(calls) == 16 and source2["pinned"] is True and source2["license"] == "test licence"
    assert any(line.startswith("WARNING") and "0" * 40 in line and source["mosaic_sha1"] in line for line in lines)


def test_a_refusing_server_is_asked_once(tmp_path):
    calls = []
    with pytest.raises(bc.Refused, match="503"):
        bc.fetch_mosaic(bc.GIBS_LAYERS[0], DAY, width=1024, piece=256, opener=fake_gibs(calls, 503),
                        sleep=lambda s: None, cache=tmp_path, log=lambda *_: None)
    assert len(calls) == 1
    passing = []

    def flaky(url, timeout, max_bytes):
        passing.append(url)
        return (502, {}, b"bad gateway") if len(passing) < 2 else (200, {"content-type": "x"}, b"ok")
    assert bc.fetch_polite("https://x/y", opener=flaky, sleep=lambda s: None) == (b"ok", "x")


def test_cli_truecolour_from_file(tmp_path, monkeypatch):
    colour, _ = _pictures()
    Image.fromarray(colour).save(tmp_path / "c.png")
    lon, lat = _grid(1024, 512)
    Image.fromarray(fake_earth(lon, lat, DAY), "RGBA").save(tmp_path / "day.png")
    Image.fromarray(fake_earth(lon, lat, PREV), "RGBA").save(tmp_path / "prev.png")
    monkeypatch.setenv("UNIVERSE_OUT", str(tmp_path / "out"))
    assert bt.main(["--from-file", str(tmp_path / "c.png"), "--name", "earth", "--clouds", str(tmp_path / "day.png"),
                    "--clouds-truecolour", "--clouds-previous", str(tmp_path / "prev.png"), "--clouds-date", DAY]) == 0
    c = json.loads((tmp_path / "out/bodytiles/earth/index.json").read_text())["channels"]["clouds"]
    assert c["derived"] is True and c["date"] == DAY and c["fill_date"] == PREV and c["levels"] == [0]
    assert c["nodata_percent"] > 2.5 and c["filled_percent"] > 5 and c["source"]["license"] == "test picture"
    assert c["simulated_fraction"] is None and "derived" in c["encoding"]
    frag = json.loads((tmp_path / "out/manifest-bodytiles-earth.json").read_text())
    assert frag["tiles"]["earth_tiles"]["license"] == "test picture"
    # bodyclouds.py on its own, without the previous day: the gap stays clear and is counted
    assert bc.main(["--from-truecolour", str(tmp_path / "day.png"), "--tiles", str(tmp_path / "out/bodytiles"),
                    "--date", DAY]) == 0
    c = json.loads((tmp_path / "out/bodytiles/earth/index.json").read_text())["channels"]["clouds"]
    assert c["fill_date"] is None and c["filled_percent"] == 0 and c["nodata_percent"] > 8


def test_probe_reports_what_answered_and_respects_refusals():
    caps = (b'<Capabilities><Contents><Layer><ows:Title>t</ows:Title><ows:Identifier>'
            b'MODIS_Terra_CorrectedReflectance_TrueColor</ows:Identifier><Dimension><Default>2025-12-01</Default>'
            b'<Value>2000-02-24/2025-12-01/P1D</Value></Dimension></Layer><Layer><ows:Identifier>'
            b'MODIS_Terra_Cloud_Fraction_Day</ows:Identifier></Layer></Contents></Capabilities>')
    gibs, calls = fake_gibs([]), []

    def opener(url, timeout, max_bytes):
        calls.append(url)
        if url == bc.GIBS_CAPABILITIES:
            return 200, {"content-type": "text/xml"}, caps
        if "wms.cgi" in url:
            return gibs(url, timeout, max_bytes)
        if "nasa-gibs.github.io" in url:
            return 200, {"content-type": "text/html"}, (b"<p>Intro text here.</p><p>We acknowledge the use of "
                                                        b"imagery provided by services from GIBS.</p>")
        return 403, {}, b"no"

    lines = []
    assert bc.probe(lines.append, DAY, opener=opener, sleep=lambda s: None, commons=False) == 0
    text = "\n".join(lines)
    assert "[exists ] MODIS_Terra_CorrectedReflectance_TrueColor: default 2025-12-01" in text
    assert "[exists ] MODIS_Terra_Cloud_Fraction_Day" in text and "[missing] VIIRS_SNPP_Cloud_Fraction_Day" in text
    assert "> We acknowledge the use of imagery provided by services from GIBS." in text
    assert "[HTTP 403]" in text and "[skipped]" in text          # earthdata.nasa.gov said no once: not asked again
    assert sum("//www.earthdata.nasa.gov" in u for u in calls) == 1
    assert "derived cover where seen" in text and "no data" in text


def test_js_fixture_is_current():
    """The browser fixture's clouds channel (made by make_clouds.py through tile_clouds) is as its index says."""
    index = json.loads((FIXTURE / "index.json").read_text())
    c = index["channels"]["clouds"]
    assert c["levels"] == [0, 1] and c["date"] == "2025-03-20" and c["source"]["license"] == "test picture"
    assert sorted(bt.tile_paths(index, "clouds")) == sorted(
        str(p.relative_to(FIXTURE)) for p in (FIXTURE / "clouds").rglob("*.png"))
    # the scenario's discs: DAY over the Atlantic, SHADOW over the western Sahara, NIGHT over Moscow (full cover)
    for lon, lat in ((-45, 10), (-15, 20), (37.6, 55.8)):
        assert _texel(FIXTURE, lon, lat) > 0.95, (lon, lat)
    for lon, lat in ((-25, 10), (-5, 20), (31.2, 30.0), (0, 0), (44, 0)):
        assert _texel(FIXTURE, lon, lat) < 0.02, (lon, lat)


def test_trial_logs_a_picture(tmp_path, monkeypatch):
    monkeypatch.setenv("UNIVERSE_CACHE", str(tmp_path / "cache"))
    calls, lines = [], []
    assert bc.trial(DAY, width=512, log=lines.append, opener=fake_gibs(calls), sleep=lambda s: None) == 0
    assert len(calls) == 4 and any(line.startswith("BEGIN-BASE64 clouds_trial_2025-06-21.jpg") for line in lines)
    assert any("mosaic sha1" in line and "nodata_percent" in line for line in lines)
