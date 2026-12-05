"""Tests of Earth's `clouds` channel (bodyclouds.py) on synthetic pictures and the browser fixture (no network).

Run from the repository root: python -m pytest tools/universe/builders/tests/test_bodyclouds.py -q
"""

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


def test_source_is_not_pinned_until_a_probe_is_read():
    # Nothing is chosen before a person has read a probe: the build refuses (no fetch without a sha1).
    assert not bc.pinned(bc.CLOUDS) and bc.CLOUDS["date"] is None and bc.CLOUDS["license"] is None
    assert bc.CLOUDS["credit_id"] and "Blue Marble" in bc.CLOUDS["credit"]["text"]
    assert any("Blue Marble" in s for s in bc.CANDIDATES["searches"])

    class Report:
        def __init__(self):
            self.failed = []

        def check(self, what, ok, detail=""):
            if not ok:
                self.failed.append(what)

        def gate(self):
            if self.failed:
                raise SystemExit(f"refused: {self.failed}")

    with pytest.raises(SystemExit, match="pinned Commons file"):
        bc.fetch_clouds(Report())
    assert all(bc.DATE_RE.match(d) for d in ("2002", "2002-07", "2002-07-15"))
    assert not any(bc.DATE_RE.match(d) for d in ("July 2002", "test", "2002-7-1"))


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
