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
GLINT, CYAN = (230, 232, 236), (30, 200, 220)
TERRA, AQUA, NOAA20 = bc.GIBS_LAYERS[0], bc.COMPANION_LAYERS[0], bc.COMPANION_LAYERS[1]
B721 = bc.ICE_LAYER


def fake_earth(lon, lat, date, layer=TERRA):
    """RGBA of a made-up mosaic of `layer` (true colour, or 7-2-1 where ice is cyan): ocean; a cloud disc at 30 E
    10 N; a desert; an ice sheet (50..30 W, 65..80 N) with, on the day, a cloud over it (45..35 W, 70..75 N) in
    Terra's pictures; Terra's swath gap 100..80 W on the day (the others, and Terra the day before, see a cloud band
    at 0..10 N there); sun glint (bright, colourless) in Terra's day picture at 60..70 E and in Aqua's at
    100..110 E, within 30 degrees of the equator; cloud north of 80 N and no data north of 87 N (the pole cap); the
    polar night south of 70 S on both days."""
    swir = "Bands721" in layer
    terra = layer in (TERRA, B721)
    rgba = np.zeros(lon.shape + (4,), np.uint8)
    rgba[...] = (*((5, 5, 20) if swir else OCEAN), 255)
    rgba[(lon > 0) & (lon < 20) & (lat > 15) & (lat < 30)] = (*((200, 170, 150) if swir else DESERT), 255)
    rgba[(lon > -50) & (lon < -30) & (lat > 65) & (lat < 80)] = (*(CYAN if swir else (250, 250, 250)), 255)
    band = (lon > -100) & (lon < -80) & (lat > 0) & (lat < 10)
    if date == DAY:
        rgba[_sep(lon, lat, 30, 10) <= 10] = (*WHITE, 255)
        if terra:
            rgba[(lon > -45) & (lon < -35) & (lat > 70) & (lat < 75)] = (*WHITE, 255)
            rgba[(lon > 60) & (lon < 70) & (np.abs(lat) < 30)] = (*GLINT, 255)
            rgba[(lon > -100) & (lon < -80)] = 0
        else:
            rgba[band] = (*WHITE, 255)
        if layer == AQUA:
            rgba[(lon > 100) & (lon < 110) & (np.abs(lat) < 30)] = (*GLINT, 255)
    elif date == PREV:
        rgba[band] = (*WHITE, 255)
    if date in (DAY, PREV):
        rgba[lat > 80] = (*WHITE, 255)
        rgba[lat > 87] = 0
    rgba[lat < -70] = 0
    return rgba


def fake_gibs(calls, status=200):
    """An opener answering GIBS GetMap requests from fake_earth (PNG with alpha), counting the calls; a layer whose
    name holds NOPE gets WMS's XML error (as a missing layer does)."""
    import urllib.parse

    def opener(url, timeout, max_bytes):
        calls.append(url)
        if status != 200:
            return status, {"retry-after": "60"}, b""
        q = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(url).query))
        if "NOPE" in q["LAYERS"]:
            return 200, {"content-type": "text/xml"}, b"<ServiceExceptionReport>no such layer</ServiceExceptionReport>"
        lat0, lon0, lat1, lon1 = map(float, q["BBOX"].split(","))
        w, h = int(q["WIDTH"]), int(q["HEIGHT"])
        lon = lon0 + (np.arange(w) + 0.5) / w * (lon1 - lon0)
        lat = lat1 - (np.arange(h) + 0.5) / h * (lat1 - lat0)
        lo, la = np.meshgrid(lon, lat)
        buf = io.BytesIO()
        Image.fromarray(fake_earth(lo, la, q["TIME"], q["LAYERS"]), "RGBA").save(buf, "PNG")
        return 200, {"content-type": "image/png"}, buf.getvalue()
    return opener


def colour_map(w=1024, h=512):
    lon, lat = _grid(w, h)
    return fake_earth(lon, lat, "the colour map")[..., :3].copy()


def _at(cover, lon, lat):
    h, w = cover.shape[:2]
    return float(cover[int((90 - lat) / 180 * h), int((lon + 180) / 360 * w), 0])


def _zone(lat0, lat1):
    """The share (percent) of the sphere between two latitudes."""
    return 100 * abs(np.sin(np.radians(lat1)) - np.sin(np.radians(lat0))) / 2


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
    cover, source, extra = bc.fetch_gibs(Report(), layer=TERRA, date=DAY, colour=colour_map(), opener=fake_gibs(calls),
                                         sleep=lambda s: None, width=1024, piece=256, log=lines.append)
    # 6 pictures of 8 pieces: Terra true colour and 7-2-1 of the day and the day before, Aqua and NOAA-20 of the day
    assert len(calls) == 48 and all("TIME=2025-06-2" in u for u in calls)
    for lay, n in ((TERRA, 16), (B721, 16), (AQUA, 8), (NOAA20, 8)):
        assert sum(f"LAYERS={lay}&" in u for u in calls) == n, lay
    assert cover.shape == (512, 1024, 1)
    assert _at(cover, 30, 10) == 1.0                  # the cloud, in every picture
    assert _at(cover, 10, 20) == 0.0                  # the desert: bright but coloured
    assert _at(cover, 150, 0) == 0.0                  # the sea
    assert _at(cover, 65, 0) == 0.0                   # Terra's glint: the middle of (1, 0, 0)
    assert _at(cover, 105, 0) == 0.0                  # Aqua's glint: the middle of (0, 1, 0)
    assert _at(cover, -90, 5) == 1.0                  # Terra's gap, seen the same day by the others (their band)
    assert _at(cover, -90, 40) == 0.0                 # Terra's gap: clear for the others
    assert _at(cover, -40, 67) == 0.0                 # the ice sheet: cyan in 7-2-1, not cloud
    assert _at(cover, -40, 72) == 1.0                 # a cloud over the ice: white in 7-2-1, kept (others defer)
    assert _at(cover, 0, -85) == 0.0                  # deep in the polar night: clear
    assert _at(cover, 0, 89.9) == 0.0                 # the pole cap in the ice zone: clear 2 degrees in (no veil)
    assert _at(cover, 0, 86.8) > 0.8                  # (fading from the cloud round it)
    assert extra["combined_changed_percent"] == pytest.approx(100 * 10 / 360 * 0.5, abs=0.15)
    assert extra["ice_masked_percent"] == pytest.approx(
        100 * (20 * _zone(65, 80) - 10 * _zone(70, 75)) / 100 / 360, abs=0.05)
    assert extra["same_day_filled_percent"] == pytest.approx(20 / 360 * (100 - _zone(87, 90) - _zone(-70, -90)), abs=0.3)
    assert extra["filled_percent"] == 0                # the others saw all Terra missed
    # in the ice zone unseen places fade to clear within 2 degrees (outside it within 6)
    assert extra["nodata_percent"] == pytest.approx(_zone(-71, -90) + _zone(88, 90), abs=0.4)
    assert extra["interpolated_percent"] == pytest.approx(_zone(-70, -71) + _zone(87, 88), abs=0.4)
    assert extra["derived"] is True and extra["rule"] == bc.COVER_RULE and extra["fill_date"] == PREV
    assert extra["ice_rule"] == bc.ICE_RULE_SWIR and extra["glint_rule"] == bc.GLINT_RULE
    assert extra["gap_rule"] == bc.GAP_RULE and extra["companions"] == [AQUA, NOAA20]
    assert len(extra["cover_by_latitude"]) == 6 and 0 < extra["cover_mean"] and 0 < extra["cover_where_seen"]
    assert "not one instant" in extra["snapshot"] and "NOAA-20 (VIIRS)" in extra["snapshot"]
    assert source["pinned"] is False and source["license"] == bc.LICENSE_TO_VERIFY and source["date"] == DAY
    assert len(source["mosaic_sha1"]) == 40 and source["fill_mosaic_sha1"] != source["mosaic_sha1"]
    assert len(source["mosaic_sha1s"]) == 6 and source["companions"] == [AQUA, NOAA20] and source["ice_layer"] == B721
    # the card: two sentences, every step said, nothing measured that is not
    acc = source["accuracy"]
    assert acc.count(". ") == 1 and acc.endswith(".")
    for words in ("3 true-colour pictures", "clouds moved between them", "sun-glint bands", "polar regions averaged", "2.1 micron",
                  "interpolated", "not measured", "clear", "not a measured optical depth"):
        assert words in acc, words
    assert any(source["mosaic_sha1"] in line for line in lines)
    # pinned (layer, day, licence) with an older mosaic sha1: a warning naming both, not a failure; nothing re-asked
    monkeypatch.setattr(bc, "CLOUDS", {**bc.CLOUDS, "layer": TERRA, "date": DAY, "license": "test licence",
                                       "mosaic_sha1": "0" * 40})
    lines.clear()
    _, source2, _ = bc.fetch_gibs(Report(), colour=colour_map(), opener=fake_gibs(calls), sleep=lambda s: None,
                                  width=1024, piece=256, log=lines.append)
    assert len(calls) == 48 and source2["pinned"] is True and source2["license"] == "test licence"
    assert any(line.startswith("WARNING") and "0" * 40 in line and source["mosaic_sha1"] in line for line in lines)


def test_fetch_gibs_without_companions_or_ice_layer_is_the_old_path(tmp_path, monkeypatch):
    monkeypatch.setenv("UNIVERSE_CACHE", str(tmp_path / "cache"))
    calls = []
    cover, source, extra = bc.fetch_gibs(Report(), layer=TERRA, date=DAY, colour=colour_map(), opener=fake_gibs(calls),
                                         sleep=lambda s: None, width=1024, piece=256, log=lambda *_: None,
                                         companions=(), ice_layer="")
    assert len(calls) == 16 and extra["ice_rule"] == bc.ICE_RULE and extra["glint_rule"] is None
    assert _at(cover, 65, 0) == 1.0                   # one picture: its glint stays
    assert _at(cover, -40, 67) == 0.0                 # the colour map's white: the old ice mask
    assert _at(cover, -90, 5) == 1.0                  # the gap, filled from the day before (its cloud band)
    assert extra["filled_percent"] > 5 and "sea ice and snow elsewhere" in source["accuracy"]
    assert "true-colour mosaic of 2025-06-21" in source["accuracy"]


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
    for name, date, layer in (("day", DAY, TERRA), ("prev", PREV, TERRA), ("aqua", DAY, AQUA), ("noaa", DAY, NOAA20),
                              ("swir", DAY, B721), ("swirprev", PREV, B721)):
        Image.fromarray(fake_earth(lon, lat, date, layer), "RGBA").save(tmp_path / f"{name}.png")
    monkeypatch.setenv("UNIVERSE_OUT", str(tmp_path / "out"))
    assert bt.main(["--from-file", str(tmp_path / "c.png"), "--name", "earth", "--clouds", str(tmp_path / "day.png"),
                    "--clouds-truecolour", "--clouds-previous", str(tmp_path / "prev.png"), "--clouds-date", DAY]) == 0
    c = json.loads((tmp_path / "out/bodytiles/earth/index.json").read_text())["channels"]["clouds"]
    assert c["derived"] is True and c["date"] == DAY and c["fill_date"] == PREV and c["levels"] == [0]
    # one picture and the day before: the swath gap filled from the day before; the polar night partly
    # interpolated (within 6 degrees of seen places), the rest clear
    assert c["filled_percent"] > 5 and c["interpolated_percent"] > 1 and c["source"]["license"] == "test picture"
    assert c["nodata_percent"] == pytest.approx(_zone(-74.5, -90), abs=0.4)
    assert c["simulated_fraction"] is None and "derived" in c["encoding"]
    frag = json.loads((tmp_path / "out/manifest-bodytiles-earth.json").read_text())
    assert frag["tiles"]["earth_tiles"]["license"] == "test picture"
    # bodyclouds.py on its own, without the previous day: the swath gap (20 degrees wide) is interpolated near its
    # edges and clear in its middle, both counted
    assert bc.main(["--from-truecolour", str(tmp_path / "day.png"), "--tiles", str(tmp_path / "out/bodytiles"),
                    "--date", DAY]) == 0
    c = json.loads((tmp_path / "out/bodytiles/earth/index.json").read_text())["channels"]["clouds"]
    assert c["fill_date"] is None and c["filled_percent"] == 0 and c["nodata_percent"] > 4
    assert c["interpolated_percent"] > 3
    # ... and with every picture, offline: the same steps as from GIBS
    assert bc.main(["--from-truecolour", str(tmp_path / "day.png"), "--previous", str(tmp_path / "prev.png"),
                    "--companion", str(tmp_path / "aqua.png"), "--companion", str(tmp_path / "noaa.png"),
                    "--swir", str(tmp_path / "swir.png"), "--swir-previous", str(tmp_path / "swirprev.png"),
                    "--tiles", str(tmp_path / "out/bodytiles"), "--date", DAY]) == 0
    c = json.loads((tmp_path / "out/bodytiles/earth/index.json").read_text())["channels"]["clouds"]
    assert c["companions"] == ["aqua.png", "noaa.png"] and c["ice_rule"] == bc.ICE_RULE_SWIR
    assert c["combined_changed_percent"] > 1 and c["same_day_filled_percent"] > 5 and c["filled_percent"] == 0


def test_the_data_cap_stops_the_build(tmp_path, monkeypatch):
    colour, clouds = _pictures(1016, 508)
    Image.fromarray(colour).save(tmp_path / "c.png")
    Image.fromarray(clouds[..., 0]).save(tmp_path / "k.png")
    monkeypatch.setenv("UNIVERSE_OUT", str(tmp_path / "out"))
    monkeypatch.setattr(bc, "CLOUDS_MAX_BYTES", 1000)
    with pytest.raises(SystemExit, match="data cap"):
        bt.main(["--from-file", str(tmp_path / "c.png"), "--name", "earth", "--clouds", str(tmp_path / "k.png")])
    assert not (tmp_path / "out/manifest-bodytiles-earth.json").exists()     # nothing to publish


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


def test_trial_logs_numbers_and_pictures(tmp_path, monkeypatch):
    import base64
    monkeypatch.setenv("UNIVERSE_CACHE", str(tmp_path / "cache"))
    calls, lines = [], []
    assert bc.trial(DAY, width=1024, log=lines.append, opener=fake_gibs(calls), sleep=lambda s: None,
                    colour=colour_map()) == 0
    assert len(calls) == 12                            # 6 pictures of 2 pieces
    text = "\n".join(lines)
    names = [line.split()[1] for line in lines if line.startswith("BEGIN-BASE64 ")]
    assert names == [f"clouds_trial_{v}_{DAY}.jpg" for v in ("map", "southern_africa", "atlantic", "pacific",
                                                                     "south_polar", "northpole", "strip_satlantic",
                                                                     "strip_pacific")]
    for name in names:                                 # each a JPEG under the size the log can carry
        a = lines.index(next(line for line in lines if line.startswith(f"BEGIN-BASE64 {name}")))
        b = lines.index(f"END-BASE64 {name}")
        data = base64.b64decode("".join(lines[a + 1:b]))
        assert data[:2] == b"\xff\xd8" and len(data) <= bc.TRIAL_JPEG_MAX and int(lines[a].split()[2]) == len(data)
        with Image.open(io.BytesIO(data)) as im:
            assert im.width >= 400
    for words in ("1 ice: Terra's cover lowered on", "2 3 pictures: glint zone", "3 previous day: filled",
                  "4 gaps: interpolated", "trial GLOBAL mean cover: old", "measured, not tuned", "+60 .. +30",
                  "trial size proxy", f"{B721} {DAY}: ", f"{NOAA20} {DAY}: ", "trial size estimate: the channel's",
                  "about", "trial pixels", "Ross Sea ice", "glint zone", "ice zone", "colour-map ice mask",
                  "trial ice by 5-degree band", "+70 .. +65", "old -> v171 (published) -> new",
                  "trial south by 2-degree band", "-62 .. -64", "largest step between", "S Atlantic strip",
                  "S Pacific strip", "sea-ice ring", "plateau veil", "cloud kept over ice", "as a power",
                  "kept over ice | glint"):
        assert words in text, words
    # a companion layer that does not exist: said, left out, the trial goes on; a refusal stops it
    lines.clear()
    assert bc.trial(DAY, width=512, log=lines.append, opener=fake_gibs(calls), sleep=lambda s: None, colour=None,
                    companions=(AQUA, "VIIRS_NOPE_CorrectedReflectance_TrueColor")) == 0
    assert any(line.startswith("  [missing] VIIRS_NOPE") for line in lines)
    assert any("2 2 pictures: glint zone" in line for line in lines)
    with pytest.raises(bc.Refused):
        bc.trial("2025-01-02", width=512, log=lambda *_: None, opener=fake_gibs([], 429), sleep=lambda s: None,
                 colour=None)
    # the command line: names checked, 'none' for none
    with pytest.raises(SystemExit):
        bc.main(["--trial", "--companions", "A;B"])


# ---------------------------------------------------------------- each step on a synthetic picture

def _rgba(w=720, h=360, fill=OCEAN):
    out = np.zeros((h, w, 4), np.uint8)
    out[...] = (*fill, 255)
    return out


def test_ice_score_tells_ice_from_cloud():
    px = np.array([[[*CYAN, 255], [*WHITE, 255], [5, 5, 20, 255], [60, 140, 40, 255], [*GLINT, 255],
                    [175, 200, 230, 255], [60, 100, 120, 255], [0, 0, 0, 0]]], np.uint8)
    s = bc.icy(px)[0]
    assert s[0] == 1.0 and s[5] > 0.9                  # sea ice, and an ice-crystal cloud: both cyan on one day
    assert s[1] == 0 and s[4] == 0                     # water cloud, glint: white (bright at 2.1 um)
    assert s[2] == 0 and s[3] == 0 and s[7] == 0       # dark sea, vegetation, no data
    assert 0 < s[6] < 1                                # shaded, melting ice: in part
    # the trial's real samples (JPEG of its Antarctic 7-2-1 panel): the pale plateau and the deep-cyan sea ice
    real = np.array([[[163, 199, 229, 255], [68, 228, 242, 255], [27, 190, 212, 255], [109, 220, 233, 255]]], np.uint8)
    assert (bc.icy(real)[0] > 0.9).all()
    # ice is what is icy on BOTH days: a cyan cloud that moved is not ice; sea ice drifting by a pixel still is
    day = np.zeros((5, 8, 4), np.uint8)
    day[...] = (5, 5, 20, 255)
    prev = day.copy()
    day[2, 1] = prev[2, 5] = (175, 200, 230, 255)      # a cyan cloud, elsewhere the day before
    day[2, 3] = prev[2, 4] = (*CYAN, 255)              # sea ice, one pixel apart
    day[2, 6] = (*CYAN, 255)
    prev[2, 6] = (0, 0, 0, 0)                          # the day before did not see: the day's alone
    ice = bc.ice_score(day, prev)
    assert ice[2, 1] == 0 and ice[2, 5] == 0 and ice[2, 3] == 1.0 and ice[2, 6] == 1.0


def test_lower_median():
    nan = np.nan
    vals = [np.array([[1, 1, 0.2, nan, nan, 0.7]], np.float32), np.array([[0, 1, 0.9, 0.4, nan, nan]], np.float32),
            np.array([[0, 0, 0.5, 0.8, nan, nan]], np.float32)]
    med, n = bc.lower_median(vals)
    assert np.allclose(med[0, :4], [0, 1, 0.5, 0.4]) and np.isnan(med[0, 4]) and med[0, 5] == pytest.approx(0.7)
    assert n[0].tolist() == [3, 3, 3, 2, 0, 1]


def test_a_glint_stripe_goes_and_clouds_stay():
    lon, lat = _grid(720, 360)
    terra, aqua, noaa = _rgba(), _rgba(), _rgba()
    for pic in (terra, aqua, noaa):
        pic[_sep(lon, lat, 30, 10) <= 8] = (*WHITE, 255)           # a cloud in all three
    terra[(lon > -40) & (lon < -30) & (np.abs(lat) < 25)] = (*GLINT, 255)       # Terra's glint stripe
    aqua[(lon > -20) & (lon < -10) & (np.abs(lat) < 25)] = (*GLINT, 255)        # Aqua's, elsewhere
    noaa[_sep(lon, lat, 120, 0) <= 5] = (*WHITE, 255)              # a cloud only NOAA-20 saw (it formed later)
    cover, info, st = bc.derive_clean(terra, None, [aqua, noaa], stages=True)
    assert _at(cover, 30, 10) == 1.0 and _at(cover, -35, 0) == 0.0 and _at(cover, -15, 0) == 0.0
    assert _at(cover, 120, 0) == 0.0                                # one picture of three: not kept (said)
    assert info["combined_changed_percent"] == pytest.approx(100 * 10 / 360 * np.sin(np.radians(25)), abs=0.1)
    assert st["terra"][180, 290] == 1.0 and st["combined"][180, 290] == 0.0       # the stripe, before and after
    # two pictures: the lower one; Terra's stripe where Aqua cannot see goes too
    aqua[:, :] = (*OCEAN, 255)
    aqua[lat > 0] = 0
    cover2, _, _ = bc.derive_clean(terra, None, [aqua])
    assert _at(cover2, -35, -10) == 0.0 and _at(cover2, -35, 10) == 1.0          # (1, 0) -> 0; (1, unseen) -> 1


def test_an_ice_sheet_is_not_cloud_but_cloud_over_it_is():
    lon, lat = _grid(720, 360)
    sheet = lat < -65
    terra, aqua, swir, swir_prev = _rgba(), _rgba(), _rgba(fill=(5, 5, 20)), _rgba(fill=(5, 5, 20))
    for pic in (terra, aqua):
        pic[sheet] = (250, 250, 250, 255)                          # ice reads white in true colour
    for pic in (swir, swir_prev):
        pic[sheet] = (*CYAN, 255)                                  # and cyan in 7-2-1
    storm = sheet & (lon > 0) & (lon < 40) & (lat > -75)
    swir[storm] = (*WHITE, 255)                                    # Terra saw a cloud there (white in 7-2-1)
    terra[storm] = (*WHITE, 255)
    cover, info, _ = bc.derive_clean(terra, None, [aqua], swir, swir_prev)
    assert _at(cover, -100, -70) == 0.0 and _at(cover, 100, -80) == 0.0          # the bare sheet: clear
    assert _at(cover, 20, -70) == 1.0                                # the storm over it: Aqua defers to Terra
    assert info["ice_masked_percent"] == pytest.approx(_zone(-65, -90) - 40 / 360 * _zone(-65, -75), abs=0.15)
    # the companion over ice where Terra did not see that day (and the 7-2-1 of the day before saw ice): not seen
    terra[sheet & (lon < -150)] = 0
    swir[sheet & (lon < -150)] = 0
    cover3, info3, _ = bc.derive_clean(terra, None, [aqua], swir, swir_prev)
    assert _at(cover3, -170, -80) < 0.05 and info3["same_day_filled_percent"] == 0


def test_the_north_pole_cap_is_filled_softly():
    lon, lat = _grid(720, 360)
    day = _rgba()
    grey = (130 + 60 * np.sin(np.radians(3 * lon))).astype(np.uint8)          # cover varying round the pole
    ring = lat > 70
    day[ring, :3] = np.repeat(grey[..., None], 3, -1)[ring]
    day[lat > 87.5] = 0                                              # the no-data cap, 5 degrees across
    cover, info, st = bc.derive_clean(day, stages=True)
    c = cover[..., 0]
    cap = lat[:, 0] > 87.5
    assert info["interpolated_percent"] == pytest.approx(_zone(87.5, 90), abs=0.02) and info["nodata_percent"] == 0
    # filled on a polar grid: round the pole the fill varies smoothly (no spokes), and at the pole it is about the
    # mean of the ring round about (the pattern's three waves cancel there)
    assert np.abs(np.diff(c[0])).max() < 0.002 and np.ptp(c[0]) < 0.1
    ring_mean = float(c[(lat[:, 0] > 84) & ~cap].mean())
    assert abs(float(c[0].mean()) - ring_mean) < 0.05
    rows = np.where(lat[:, 0] > 80)[0]
    assert np.abs(np.diff(c[rows], axis=0)).max() < 0.3              # no hard edge at the rim (a clear cap: 0.86)
    seen = ~st["gap"]
    assert np.array_equal(c[seen], bc.derive_clean(np.where((lat > 87.5)[..., None], _rgba(), day))[0][..., 0][seen])


def test_a_large_gap_fades_to_clear_without_an_edge():
    lon, lat = _grid(720, 360)
    day = _rgba(fill=WHITE)                                          # overcast everywhere seen
    day[lat < -60] = 0                                               # the polar night
    cover, info, _ = bc.derive_clean(day)
    col = cover[:, 100, 0]
    south = lat[:, 0] < -60
    assert col[~south].min() == 1.0
    assert col[south & (lat[:, 0] > -62.5)].min() > 0.99            # within 3 degrees: the cover round about
    assert col[lat[:, 0] < -66.5].max() == 0.0                       # past 6 degrees: clear
    assert np.abs(np.diff(col)).max() < 0.2                          # no hard edge (the old map: 1 -> 0 in a row)
    assert info["nodata_percent"] == pytest.approx(_zone(-64.5, -90), abs=0.4)
    assert info["interpolated_percent"] == pytest.approx(_zone(-60, -64.5), abs=0.4)


def test_pyramid_fill_keeps_the_seen_and_wraps_in_longitude():
    lon, lat = _grid(360, 180)
    field = np.where(lon > 0, 0.8, 0.2).astype(np.float32)
    gap = np.abs(lon) > 170                                          # a gap across the date line
    out = bc.pyramid_fill(field, gap)
    assert np.array_equal(out[~gap], field[~gap])
    mid = out[90, gap[90]]
    assert 0.2 <= mid.min() and mid.max() <= 0.8 and 0.35 < float(mid.mean()) < 0.65   # both sides, wrapped
    across = np.concatenate([out[90, 340:], out[90, :20]])          # the date line, in order (wrapped)
    assert np.abs(np.diff(across)).max() < 0.15                     # smooth across both rims


def test_glint_is_replaced_only_where_broad_and_moving_clouds_keep_terra():
    lon, lat = _grid(720, 360)
    terra, aqua, noaa = _rgba(), _rgba(), _rgba()
    terra[_sep(lon, lat, 100, 5) <= 1.0] = (*WHITE, 255)          # a small cloud that moved: Terra saw it here,
    aqua[_sep(lon, lat, 101.5, 5) <= 1.0] = (*WHITE, 255)         # the later pictures a little east
    noaa[_sep(lon, lat, 101.5, 5) <= 1.0] = (*WHITE, 255)
    terra[(lon > -40) & (lon < -30) & (np.abs(lat) < 25)] = (*GLINT, 255)
    cover, info, st = bc.derive_clean(terra, None, [aqua, noaa], stages=True)
    assert _at(cover, 100, 5) == 1.0 and _at(cover, 101.9, 5) == 0.0      # Terra's own cloud, not a smear
    assert _at(cover, -35, 0) == 0.0 and st["glint"][180, 290] == 1.0       # the glint band: replaced
    assert st["glint"][180, 560] == 0.0                                     # the small cloud: not "glint"
    assert info["glint_zone_percent"] == pytest.approx(100 * 10 / 360 * np.sin(np.radians(25)), abs=0.6)


def test_near_a_pole_the_pictures_are_averaged_without_straight_edges():
    lon, lat = _grid(720, 360)
    grey = lambda v: (*(int(v),) * 3, 255)                        # noqa: E731
    terra, aqua, noaa = _rgba(), _rgba(), _rgba()
    for pic in (terra, aqua, noaa):
        pic[lat < -60] = grey(200)                                 # a deck round Antarctica in every picture
    terra[(lat < -60) & (lon > 120) & (lon < 160)] = grey(250)     # Terra's wedge: a time seam, straight edges
    terra[(lat < -60) & (lon > -20) & (lon < 20)] = 0              # and a wedge Terra did not see
    cover, _, _ = bc.derive_clean(terra, None, [aqua, noaa])
    ring = cover[np.argmin(np.abs(lat[:, 0] + 75)), :, 0]          # round the pole at 75 S
    old = bc.derive_cover(terra)[0][np.argmin(np.abs(lat[:, 0] + 75)), :, 0]
    step_new, step_old = np.abs(np.diff(ring)).max(), np.abs(np.diff(old)).max()
    assert step_old > 0.9 and step_new < 0.2                       # the wedge's edge: from a cliff to a slope
    assert np.ptp(ring) < 0.35                                     # the seam's jump shared out over the pictures


def test_the_build_smooths_only_when_over_the_cap_and_says_so(tmp_path, monkeypatch):
    colour, _ = _pictures(2032, 1016)
    rng = np.random.default_rng(1)
    speckle = (rng.random((1016, 2032)) * 255).astype(np.uint8)    # incompressible: needs smoothing to fit
    bt.tile_body(colour, "earth", tmp_path, max_level=None, source={"title": "t"}, log=lambda *_: None)
    cover = bc.cover_field(speckle)
    src = {"title": "s", "accuracy": "Derived from one picture."}
    plain = bc.fit_cap(cover, "earth", tmp_path, source=src, log=lambda *_: None)["channels"]["clouds"]
    size = sum(plain["bytes"].values())
    assert "smoothed_px" not in plain and plain["source"]["accuracy"] == "Derived from one picture."
    monkeypatch.setattr(bc, "CLOUDS_MAX_BYTES", int(size * 0.7))
    lines = []
    fit = bc.fit_cap(cover, "earth", tmp_path, source=src, log=lines.append)["channels"]["clouds"]
    assert sum(fit["bytes"].values()) <= size * 0.7 and fit["smoothed_px"] in (3, 5, 7)
    assert "smoothed over" in fit["source"]["accuracy"] and fit["source"]["accuracy"].endswith("size cap.")
    assert any("over the cap" in line for line in lines)
    box = bc.box_smooth(np.eye(5, 8, dtype=np.float32), 1)
    assert box[2, 2] == pytest.approx(3 / 9) and box[0, 7] > 0 and box[0, 5] == 0   # wraps in longitude
    assert bc.box_smooth(box, 0) is box


def test_the_ice_zone_is_polar_seas_and_snow_white_land():
    colour = np.zeros((180, 360, 3), np.uint8)
    colour[...] = (20, 60, 20)
    colour[60:70, 260:270] = (245, 245, 245)                  # a snow-white mountain at 20..30 N, 80..90 E
    z = bc.ice_zone((360, 720), colour)
    lat = 90 - (np.arange(360) + 0.5) / 2
    row = lambda la: int(np.argmin(np.abs(lat - la)))         # noqa: E731
    assert z[row(40), 0] == 0 and z[row(-45), 0] == 0 and z[row(0), 0] == 0
    assert z[row(70), 0] == 1 and z[row(-65), 0] == 1
    assert 0 < z[row(64.5), 0] < 1 and 0 < z[row(-57.5), 0] < 1          # ramps, no hard latitude edge
    assert 0 < z[row(61), 0] < 0.2 and 0 < z[row(-53), 0] < 0.2          # wide ones (v171: 55-60 S, a ring's edge)
    assert z[row(25), 2 * 265] > 0.9 and z[row(25), 2 * 200] == 0        # the white mountain, not its plain
    assert np.abs(np.diff(z[:, 0])).max() < 0.15


def test_a_cyan_ice_cloud_at_low_latitude_stays_cloud():
    # trial 2's open S Pacific (-25, -130): a high ice cloud cyan in 7-2-1 on both days (171, 220, 216) was removed
    # as ice when the test ran everywhere; outside the ice zone it must stay cloud
    lon, lat = _grid(720, 360)
    terra, swir, swir_prev = _rgba(), _rgba(fill=(5, 5, 20)), _rgba(fill=(5, 5, 20))
    deck = _sep(lon, lat, -130, -25) <= 6
    terra[deck] = (*WHITE, 255)
    swir[deck] = swir_prev[deck] = (171, 220, 216, 255)
    sea_ice = lat < -65
    terra[sea_ice] = (250, 250, 250, 255)
    swir[sea_ice] = swir_prev[sea_ice] = (*CYAN, 255)
    cover, info, st = bc.derive_clean(terra, None, (), swir, swir_prev, stages=True)
    assert _at(cover, -130, -25) == 1.0 and st["two_day"][int((90 + 25) * 2), int((180 - 130) * 2)] > 0.5
    assert _at(cover, 0, -75) == 0.0                                       # the sea ice in the zone: ice
    assert info["ice_masked_percent"] == pytest.approx(_zone(-65, -90), abs=0.3)
    assert info["ice_zone_percent"] == pytest.approx(_zone(-57, -90) + _zone(64, 90), abs=0.3)


def test_terra_gaps_over_land_are_filled_from_the_others_without_a_straight_edge():
    # v168: hard white wedges over southern Africa where Terra's swath gaps were filled by afternoon pictures that
    # read the hazy savanna brighter. Now: the others' value matched to Terra's around the gap, feathered in.
    lon, lat = _grid(720, 360)
    terra, aqua, noaa = _rgba(fill=(142, 142, 142)), _rgba(fill=(168, 168, 168)), _rgba(fill=(168, 168, 168))
    gap = (lon > 20) & (lon < 30) & (np.abs(lat) < 40)
    terra[gap] = 0
    for pic in (aqua, noaa):
        pic[_sep(lon, lat, 25, -20) <= 2] = (*WHITE, 255)          # a cloud only the others could see
    colour = np.zeros((360, 720, 3), np.uint8)
    colour[...] = (120, 110, 60)                                    # land: no glint test there
    cover, info, st = bc.derive_clean(terra, None, [aqua, noaa], colour=colour, stages=True)
    row = cover[np.argmin(np.abs(lat[:, 0] + 5)), :, 0]
    assert np.abs(np.diff(row)).max() < 0.03                        # no step at the gap's edges (was 0.29)
    assert abs(_at(cover, 25, -5) - _at(cover, 10, -5)) < 0.03      # the gap as bright as round about
    assert _at(cover, 25, -20) > 0.6                                # the others' cloud in the gap: kept
    assert info["gap_match"] == "power" and info["glint_zone_percent"] == 0
    assert info["gap_match_mean"] == pytest.approx(np.log(0.305) / np.log(0.597), abs=0.1)   # 0.597 ** g = 0.305


def test_a_deck_that_thins_by_afternoon_is_not_glint_but_a_glint_band_is():
    lon, lat = _grid(720, 360)
    terra, aqua, noaa = _rgba(), _rgba(), _rgba()
    deck = (lon > 0) & (lon < 15) & (lat > -25) & (lat < -10)       # a Namibian stratocumulus deck, off the coast
    terra[deck] = (*WHITE, 255)
    aqua[deck] = noaa[deck] = (168, 168, 168, 255)                  # thinner in the afternoon (cover ~0.6)
    band = (lon > -40) & (lon < -30) & (np.abs(lat) < 25)
    terra[band] = (*GLINT, 255)                                     # Terra's glint, over clear sea in the others
    cover, info, st = bc.derive_clean(terra, None, [aqua, noaa], colour=colour_map(720, 360), stages=True)
    assert _at(cover, 7, -18) == 1.0 and st["glint"][int((90 + 18) * 2), int((180 + 7) * 2)] == 0.0
    assert _at(cover, -35, 0) == 0.0 and st["glint"][180, 290] == 1.0
    assert info["glint_zone_percent"] == pytest.approx(100 * 10 / 360 * np.sin(np.radians(25)), abs=0.6)


# ---------------------------------------------------------------- round 5: v171's ring, veil and strips

def _ring_scene(texture=True):
    """Sea ice south of 64 S (white in true colour, deep cyan in 7-2-1 on both days) and clouds from 45 to 78 S, over
    the open sea and the ice, that moved: on the day Terra's clouds lie in bands at one place, the day before and in
    the afternoon elsewhere; the clouds are cyan in 7-2-1 too (icy, like the trial's low-sun clouds) but bright at
    2.1 um (r 150)."""
    lon, lat = _grid(720, 360)
    sea_ice = lat < -64
    terra, aqua, prev = _rgba(), _rgba(), _rgba()
    swir, swir_prev = _rgba(fill=(5, 5, 20)), _rgba(fill=(5, 5, 20))
    for pic in (terra, aqua, prev):
        pic[sea_ice] = (215, 220, 225, 255)
    for pic in (swir, swir_prev):
        pic[sea_ice] = (27, 190, 212, 255)
    wave = lambda shift: np.sin(np.radians(6 * (lon + shift)) + np.radians(9 * lat)) > 0.3     # noqa: E731
    for pic, s721, shift in ((terra, swir, 0), (aqua, None, 8), (prev, swir_prev, 25)):
        cloud = (lat < -45) & (lat > -78) & wave(shift)
        pic[cloud] = (*WHITE, 255) if texture else (215, 220, 225, 255)
        if s721 is not None:
            s721[cloud] = (150, 205, 215, 255)
    return lon, lat, terra, aqua, prev, swir, swir_prev


def test_cloud_that_moved_over_sea_ice_is_kept_and_there_is_no_ring():
    # v171: from about 62 to 77 S the cover was 0.00 at every longitude with a hard outer edge: the clouds over the
    # sea ice were cyan on both days like the ice, so all were taken for ice
    _, lat, terra, aqua, prev, swir, swir_prev = _ring_scene()
    args = (terra, prev, [aqua], swir, swir_prev)
    before, _, _ = bc.derive_clean(*args, published=True)
    cover, info, _ = bc.derive_clean(*args)
    ring = (lat[:, 0] < -65) & (lat[:, 0] > -76)
    cloud = ring[:, None] & (terra[..., 0] == WHITE[0])
    assert before[..., 0][ring].max() == 0.0                         # v171: the ring, all clear
    assert cover[..., 0][cloud].mean() > 0.7                         # now: Terra's clouds over the ice are kept
    assert (cover[..., 0][ring[:, None] & ~cloud & (np.abs(lat) > 64)] < 0.35).mean() > 0.8  # the ice: mostly clear
    assert info["cloud_over_ice_percent"] > 1
    # no hard circular edge: down a meridian the zonal mean changes smoothly
    zonal = cover[..., 0].mean(1)
    rows = (lat[:, 0] < -47) & (lat[:, 0] > -76)                     # (the made-up clouds: 45 to 78 S)
    assert np.abs(np.diff(zonal[rows])).max() < 0.12
    # the kept cloud has Terra's own texture (2.1 um brightness), not the blur of the evidence
    row = cover[np.argmin(np.abs(lat[:, 0] + 68)), :, 0]
    assert np.ptp(row) > 0.8


def test_ice_that_does_not_move_stays_ice_and_cloud_dark_at_2um_is_not_restored():
    _, lat, terra, aqua, prev, swir, swir_prev = _ring_scene()
    swir[...] = swir_prev[...] = (27, 190, 212, 255)                 # nothing bright at 2.1 um: all ice-like
    cover, _, _ = bc.derive_clean(terra, prev, [aqua], swir, swir_prev)
    assert cover[..., 0][lat < -64].max() < 0.05                     # movement alone does not bring back cloud
    same = _ring_scene(texture=False)                                # over the ice nothing moved in true colour,
    _, lat, terra, aqua, prev, swir, swir_prev = same                # nor at 2.1 um
    swir_prev[...] = swir
    cover2, _, st2 = bc.derive_clean(terra, prev, [aqua], swir, swir_prev, stages=True)
    far = lat < -67                                                  # (3 degrees from the clouds over the sea)
    assert float(st2["kept"][far].max()) < 0.05 and cover2[..., 0][far].max() < 0.05
    assert bc.moved(terra, [terra.copy()]).max() == 0.0                # a picture against itself: nothing moved


def test_no_veil_over_the_plateau_where_nothing_saw():
    # v171: the no-data cap round the pole (the polar night's edge) was filled from the cover round about and faded
    # over 3-6 degrees: a uniform 0.2-0.37 grey veil round 86 S over the ice
    lon, lat = _grid(720, 360)
    terra, aqua = _rgba(fill=(250, 250, 250)), _rgba(fill=(250, 250, 250))
    swir, swir_prev = _rgba(fill=(27, 190, 212)), _rgba(fill=(27, 190, 212))
    for pic in (terra, aqua, swir, swir_prev):
        pic[lat < -50] = (250, 250, 250, 255) if pic is terra or pic is aqua else (27, 190, 212, 255)
        pic[lat > -50] = (*OCEAN, 255) if pic is terra or pic is aqua else (5, 5, 20, 255)
    patch = (lat < -78) & (lat > -84) & (np.sin(np.radians(4 * lon)) > 0.6)
    terra[patch] = (*WHITE, 255)
    swir[patch] = (*WHITE, 255)                                      # cloud near the gap, bright at 2.1 um
    for pic in (terra, aqua, swir, swir_prev):
        pic[lat < -84] = 0                                           # nothing saw south of 84 S
    before, _, _ = bc.derive_clean(terra, None, [aqua], swir, swir_prev, published=True)
    cover, _, _ = bc.derive_clean(terra, None, [aqua], swir, swir_prev)
    veil = (lat[:, 0] < -86) & (lat[:, 0] > -87)
    assert before[veil, :, 0].mean() > 0.1                           # v171: the veil
    assert cover[lat[:, 0] < -86, :, 0].max() == 0.0                 # now: clear 2 degrees in
    col = cover[:, 0, 0]                                             # down the meridian of a cloud patch
    rows = (lat[:, 0] < -76) & (lat[:, 0] > -90)
    assert np.abs(np.diff(col[rows])).max() < 0.6                    # faded, not cut: the cloud at 84 S was 1


def test_terra_gap_fill_keeps_the_others_texture_and_clear_sea():
    # v171: where Terra read brighter round its gap than the others (+0.30 near 6 E 20-31 S and 112-121 W), the
    # offset made the clear sea in the gap a featureless grey strip with straight edges
    lon, lat = _grid(720, 360)
    terra, aqua, noaa = _rgba(), _rgba(), _rgba()
    cells = (np.sin(np.radians(40 * lon)) * np.sin(np.radians(40 * lat)) > -0.2) & (lat < 0) & (lat > -55)
    terra[cells] = (*WHITE, 255)                                      # Terra: bright cells
    aqua[cells] = noaa[cells] = (150, 150, 150, 255)                  # the others: the same cells, read dimmer
    gap = (lon > 0) & (lon < 10) & (lat < -15) & (lat > -35)
    terra[gap] = 0
    colour = colour_map(720, 360)
    before, _, _ = bc.derive_clean(terra, None, [aqua, noaa], colour=colour, published=True)
    cover, info, st = bc.derive_clean(terra, None, [aqua, noaa], colour=colour, stages=True)
    inner = gap & (lon > 3) & (lon < 7) & (lat < -20) & (lat > -30)
    clear, cloudy = inner & ~cells, inner & cells
    assert before[..., 0][clear].mean() > 0.1                         # v171: the grey strip over the clear sea
    assert cover[..., 0][clear].max() < 0.02                          # now: clear stays clear
    raw = bc.cover_from_truecolour(aqua)[cloudy].mean()               # (0.39)
    assert cover[..., 0][cloudy].mean() > raw + 0.08                  # and the cells brightened towards Terra's
    assert info["gap_match"] == "power" and st["bias"][inner].mean() < 1  # brighter round about: gamma below 1
    row = cover[np.argmin(np.abs(lat[:, 0] + 25)), :, 0]
    assert np.ptp(row[(lon[0] > 3) & (lon[0] < 7)]) > 0.5             # the others' texture, not a flat grey
    assert np.ptp(before[np.argmin(np.abs(lat[:, 0] + 25)), (lon[0] > 3) & (lon[0] < 7), 0]) > 0.3
