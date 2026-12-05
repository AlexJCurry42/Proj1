"""Tests of Earth's `earthx` channel (night lights, water, simulated mask) on synthetic pictures (no network).

Run from the repository root: python -m pytest tools/universe/builders/tests/test_bodyearthx.py -q
"""

import io
import json
from pathlib import Path

import numpy as np
from PIL import Image

from tools.universe.builders import bodyearthx as bx
from tools.universe.builders import bodytiles as bt

FIXTURE = Path(__file__).resolve().parents[4] / "tests" / "fixtures" / "universe-tiles" / "earth"
CITY = (30.0, 10.0)          # lon, lat of a made-up light on face 0
FAKE = (60.0, -20.0)         # a made-up light flagged simulated (face 1)


def _grid(w, h):
    lon = (np.arange(w) + 0.5) / w * 360 - 180
    lat = 90 - (np.arange(h) + 0.5) / h * 180
    return np.meshgrid(lon, lat)


def _sep(lon, lat, lon0, lat0):
    a, b, a0, b0 = map(np.radians, (lon, lat, lon0, lat0))
    return np.degrees(np.arccos(np.clip(np.sin(b) * np.sin(b0) + np.cos(b) * np.cos(b0) * np.cos(a - a0), -1, 1)))


def _pictures(w=2048, h=1024):
    """Colour (sea west of longitude 0, land east), lights (two glows on black, sRGB grey), simulated mask."""
    lon, lat = _grid(w, h)
    colour = np.where((lon < 0)[..., None], np.array([11, 10, 50]), np.array([120, 110, 60])).astype(np.uint8)
    glow = np.exp(-0.5 * (_sep(lon, lat, *CITY) / 2.0) ** 2) + np.exp(-0.5 * (_sep(lon, lat, *FAKE) / 2.0) ** 2)
    g = np.clip(255 * np.where(glow <= 0.0031308, 12.92 * glow, 1.055 * glow ** (1 / 2.4) - 0.055), 0, 255)
    lights = np.repeat(np.rint(g).astype(np.uint8)[..., None], 3, -1)
    sim = np.where(_sep(lon, lat, *FAKE) < 6, 255, 0).astype(np.uint8)[..., None]
    return colour, lights, sim


def test_encode_decode_round_trip():
    li = np.array([[0.0], [0.01], [0.25], [1.0]], np.float32)
    wa = np.array([[0.0], [0.5], [1.0], [0.2]], np.float32)
    si = np.array([[0.0], [0.0], [1.0], [0.0]], np.float32)
    px = bx.encode(li, wa, si)
    assert px.tolist() == [[0, 0, 0], [26, 128, 0], [128, 255, 255], [255, 51, 0]]
    lights, water, sim = bx.decode(px)
    assert np.allclose(lights, li[:, 0], atol=0.004) and np.allclose(water, wa[:, 0], atol=0.003)
    assert sim.tolist() == [0.0, 0.0, 1.0, 0.0]
    # square-root coding: faint lights keep their steps (a 1% light is code 26, not 3)
    assert bx.encode(np.array([[0.0004]]), np.zeros((1, 1)), np.zeros((1, 1)))[0, 0] == 5


def test_water_rule_on_blue_marble_colours():
    px = np.array([[[11, 10, 50], [0, 22, 43], [15, 9, 43], [34, 57, 13], [251, 243, 178], [255, 255, 255],
                    [184, 177, 167], [90, 80, 85]]], np.uint8)
    # deep ocean, shallow sea (Bahamas), the Caspian | forest, desert, ice, Antarctica, dark rock
    assert (bx.water_from_colour(px)[0, :, 0] == 255).tolist() == [True, True, True, False, False, False, False, False]
    sea = np.zeros((90, 180, 1), np.uint8)
    sea[45:] = 255                                       # the southern half
    assert abs(bx.area_fraction(sea) - 0.5) < 1e-3
    sea[:] = 0
    sea[:, :90] = 255
    assert abs(bx.area_fraction(sea) - 0.5) < 1e-3


def test_lights_field_floor_and_peak():
    _, lights, _ = _pictures(512, 256)
    rel, info = bx.lights_field(lights, log=lambda *_: None)
    assert rel.shape == (256, 512, 1) and rel.dtype == np.float32
    assert 0 <= rel.min() and rel.max() == 1.0 and info["floor_linear"] == info["percentiles_linear"]["60"]
    assert rel[0, 0, 0] == 0.0                                       # dark sky: below the floor
    rel2, info2 = bx.lights_field(lights, floor=0.2, log=lambda *_: None)
    assert info2["floor_linear"] == 0.2 and (rel2 > 0).sum() < (rel > 0).sum()


def test_tile_earthx_writes_the_channel(tmp_path):
    colour, lights_rgb, sim = _pictures()
    bt.tile_body(colour, "earth", tmp_path, max_level=None, source={"title": "test"}, log=lambda *_: None)
    lights, linfo = bx.lights_field(lights_rgb, log=lambda *_: None)
    water = bx.water_from_colour(colour)
    sources = {"lights": {"title": "l.png", "license": "test picture", "date": "test"},
               "water": {"title": "c.png", "license": "test picture", "derived": True}}
    index = bx.tile_earthx(lights, water, "earth", tmp_path, sources=sources, lights_info=linfo,
                           water_info={"derived": True, "rule": bx.WATER_RULE}, sim_img=sim, log=lambda *_: None)
    root = tmp_path / "earth"
    assert json.loads((root / "index.json").read_text()) == index
    x = index["channels"]["earthx"]
    assert x["levels"] == index["channels"]["color"]["levels"] == [0, 1] and x["extension"] == "png"
    assert x["sources"] == sources and x["water"]["derived"] is True
    written = sorted(str(p.relative_to(root)) for p in root.rglob("*.png"))
    assert sorted(bt.tile_paths(index, "earthx")) == written and len(written) == 30
    assert (tmp_path / "earth_earthx_contact.png").is_file()

    def texel(lon, lat, level=1):
        f, a, b = bt.dir_to_face(bt.lonlat_to_dir(lon, lat))
        n = bt.face_px(level)
        i, j = int((a + 1) / 2 * n), int((1 - b) / 2 * n)
        tile = np.asarray(Image.open(io.BytesIO((root / f"earthx/{level}/{int(f)}/{j // 254}_{i // 254}.png").read_bytes())))
        return bx.decode(tile[j % 254 + 1, i % 254 + 1])

    li, wa, si = texel(*CITY)
    assert li > 0.9 and wa == 0 and si == 0                    # a measured light on land
    li, wa, si = texel(*FAKE)
    assert li > 0.9 and si == 1                                # the made-up one, flagged simulated
    li, wa, si = texel(-60, 5)
    assert li == 0 and wa == 1 and si == 0                     # open sea: water, no light
    li, wa, si = texel(0.0, -5)
    assert 0.05 < wa < 0.95                                     # the coast: a fraction
    # one uint8 per tile in bit order: the simulated light's tile is flagged, the others not
    sim1 = np.frombuffer(__import__("base64").b64decode(x["simulated_fraction"]["1"]), np.uint8)
    f, a, b = bt.dir_to_face(bt.lonlat_to_dir(*FAKE))
    k = int(f) * 4 + (0 if b > 0 else 1) * 2 + (1 if a > 0 else 0)
    assert sim1[k] > 0 and (sim1 > 0).sum() <= 2
    # nothing simulated: the field stays null (the format's "no tile holds simulated content")
    none = bx.tile_earthx(lights, water, "earth", tmp_path, sources=sources, lights_info=linfo, water_info={},
                          max_level=0, log=lambda *_: None)
    assert none["channels"]["earthx"]["simulated_fraction"] is None and none["channels"]["earthx"]["levels"] == [0]


def test_cli_from_file_and_fragment(tmp_path, monkeypatch):
    colour, lights_rgb, sim = _pictures()
    for name, arr in (("c.png", colour), ("l.png", lights_rgb), ("s.png", np.repeat(sim, 3, -1))):
        Image.fromarray(arr).save(tmp_path / name)
    monkeypatch.setenv("UNIVERSE_OUT", str(tmp_path / "out"))
    assert bt.main(["--from-file", str(tmp_path / "c.png"), "--name", "earth", "--earthx", "--lights-from-file",
                    str(tmp_path / "l.png"), "--simulated-from-file", str(tmp_path / "s.png")]) == 0
    index = json.loads((tmp_path / "out/bodytiles/earth/index.json").read_text())
    x = index["channels"]["earthx"]
    assert x["sources"]["lights"]["license"] == "test picture" and x["sources"]["water"]["derived"] is True
    assert x["sources"]["water"]["rule"] == bx.WATER_RULE and abs(x["water"]["fraction_of_surface"] - 0.5) < 0.01
    frag = json.loads((tmp_path / "out/manifest-bodytiles-earth.json").read_text())
    assert frag["tiles"]["earth_tiles"]["count"] == 60 and frag["tiles"]["earth_tiles"]["license"] == "test picture"


def test_fragment_refuses_unpinned_lights(tmp_path):
    from tools.universe import contract
    folder = tmp_path / "bodytiles"
    folder.mkdir()
    colour, lights_rgb, _ = _pictures(1016, 508)
    bt.tile_body(colour, "earth", folder, max_level=None, source={"title": "c", "license": "PD", "credit_id": "c",
                                                                  "credit": {"text": "c"}}, log=lambda *_: None)
    lights, linfo = bx.lights_field(lights_rgb, log=lambda *_: None)
    base = {"title": "c", "license": "PD", "credit_id": "c", "credit": {"text": "c"}}
    bx.tile_earthx(lights, bx.water_from_colour(colour), "earth", folder,
                   sources={"lights": {**base, "credit_id": "l", "pinned": False}, "water": {**base, "derived": True}},
                   lights_info=linfo, water_info={}, log=lambda *_: None)
    lines = []
    assert "earth_tiles" in contract.LAYERS
    assert bt.fragment(tmp_path, "earth", log=lines.append) is None
    assert any("lights" in line and "not publishable" in line for line in lines), lines
    # pinned with a licence and credit: publishable, every source credited, one accuracy line per role
    index = json.loads((folder / "earth/index.json").read_text())
    index["channels"]["earthx"]["sources"]["lights"].update(pinned=True, accuracy="2016 lights.")
    index["channels"]["earthx"]["sources"]["water"].update(accuracy="Derived water.")
    (folder / "earth/index.json").write_text(json.dumps(index))
    path = bt.fragment(tmp_path, "earth", log=lines.append)
    frag = json.loads(path.read_text())
    assert sorted(frag["credits"]) == ["c", "l"] and frag["tiles"]["earth_tiles"]["credit_ids"] == ["c", "l"]
    assert frag["accuracy"]["earth_tiles"] == "Lights: 2016 lights. Water: Derived water."


def test_lights_source_is_left_to_verify():
    # Nothing was seen from the sandbox: no title, sha1 or licence is pinned; the year is the composite's.
    assert not bx.pinned(bx.LIGHTS) and bx.LIGHTS["license"] is None and bx.LIGHTS["date"] == "2016"
    assert not bx.pinned(bx.WATER)
    assert "TO VERIFY" in bx.LIGHTS["credit"]["text"]
    assert any("Black Marble 2016" in s or "BlackMarble 2016" in s for s in bx.CANDIDATES["lights"]["searches"])


def test_js_fixture_is_current():
    """The browser fixture's earthx channel decodes as its index says (made by make_earth.py)."""
    index = json.loads((FIXTURE / "index.json").read_text())
    x = index["channels"]["earthx"]
    assert x["levels"] == [0, 1] and sorted(bt.tile_paths(index, "earthx")) == sorted(
        str(p.relative_to(FIXTURE)) for p in FIXTURE.rglob("*.png"))
    tile = np.asarray(Image.open(FIXTURE / "earthx/0/0/0_0.png"))
    lights, water, sim = bx.decode(tile)
    assert tile.shape == (256, 256, 3) and lights.max() > 0.3 and 0.2 < water.mean() < 0.9 and sim.max() == 1
