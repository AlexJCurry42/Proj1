"""Tests of the tiles1 cube-sphere projection and the body-tile builder, on synthetic pictures (no network).

Run from the repository root: python -m pytest tools/universe/builders/tests/test_bodytiles.py -q
"""

import io
import json

import numpy as np
import pytest
from PIL import Image

from tools.universe.builders import bodytiles as bt


def _random_dirs(n=20000, seed=3):
    d = np.random.default_rng(seed).normal(size=(n, 3))
    return d / np.linalg.norm(d, axis=1, keepdims=True)


def _equirect(w, h, fn):
    """A uint8 equirectangular picture of fn(unit direction) -> (..., 3) in 0..255."""
    lon = (np.arange(w) + 0.5) / w * 360 - 180
    lat = 90 - (np.arange(h) + 0.5) / h * 180
    d = bt.lonlat_to_dir(lon[None, :], lat[:, None])
    return np.clip(np.rint(fn(d)), 0, 255).astype(np.uint8)


def _smooth(d):
    return 128 + 100 * d


def _face_centre_dirs(face, n):
    t = (np.arange(n) + 0.5) * (2 / n) - 1
    return bt.face_dir(face, t[None, :], -t[:, None])


def test_round_trip_direction_face_direction():
    d = _random_dirs()
    face, a, b = bt.dir_to_face(d)
    assert (np.abs(a) <= 1 + 1e-12).all() and (np.abs(b) <= 1 + 1e-12).all()
    back = np.empty_like(d)
    for f in range(6):
        m = face == f
        assert m.sum() > 2000            # every face is used
        back[m] = bt.face_dir(f, a[m], b[m])
    assert np.abs(back - d).max() < 1e-12


def test_face_convention():
    def where(lon, lat):
        f, a, b = bt.dir_to_face(bt.lonlat_to_dir(lon, lat))
        return int(f), float(a), float(b)
    assert where(0, 0) == pytest.approx((0, 0, 0), abs=1e-12)
    assert where(90, 0) == pytest.approx((1, 0, 0), abs=1e-12)
    assert where(180, 0) == pytest.approx((2, 0, 0), abs=1e-12)
    assert where(-90, 0) == pytest.approx((3, 0, 0), abs=1e-12)
    assert where(0, 90)[0] == 4 and where(0, -90)[0] == 5
    # side faces: north is up (b > 0), east is right (a > 0); equal-angle: 22.5 deg -> 0.5
    assert where(0, 22.5) == pytest.approx((0, 0, 0.5), abs=1e-12)
    assert where(22.5, 0) == pytest.approx((0, 0.5, 0), abs=1e-12)
    assert where(112.5, 0) == pytest.approx((1, 0.5, 0), abs=1e-12)
    # north face: +b towards longitude 180, +a towards longitude 90 E; south face: +b towards longitude 0
    assert where(180, 67.5) == pytest.approx((4, 0, 0.5), abs=1e-12)
    assert where(90, 67.5) == pytest.approx((4, 0.5, 0), abs=1e-12)
    assert where(0, -67.5) == pytest.approx((5, 0, 0.5), abs=1e-12)
    assert where(90, -67.5) == pytest.approx((5, 0.5, 0), abs=1e-12)


def test_top_level_never_finer_than_source():
    assert bt.top_level(8192, 4096) == 3          # Earth: 2032 <= 2048
    assert bt.top_level(27360, 13680) == 4        # Moon: 4064 <= 6840 < 8128
    assert bt.top_level(4096, 2048) == 2
    for h in (508, 1000, 2048, 5000, 13680):
        level = bt.top_level(2 * h, h)
        assert 254 * 2 ** level <= h / 2 < 254 * 2 ** (level + 1)
    with pytest.raises(ValueError):
        bt.top_level(1000, 600)


def test_gradient_cut_and_resampled_matches():
    img = _equirect(2048, 1024, _smooth)
    mips = bt.build_mips(img)
    n = bt.face_px(1)
    for f in range(6):
        face = bt.render_face(mips, f, n).astype(float)
        want = _smooth(_face_centre_dirs(f, n))
        err = np.abs(face - want)
        assert err.mean() < 0.8, (f, err.mean())
        assert err.max() < 3.0, (f, err.max())


def test_strips_do_not_change_the_result():
    img = _equirect(1024, 512, lambda d: 128 + 120 * np.sin(9 * d))
    mips = bt.build_mips(img)
    a = bt.render_face(mips, 4, 254, strip=254)
    b = bt.render_face(mips, 4, 254, strip=7)
    assert np.array_equal(a, b)


def test_no_aliasing_at_the_poles():
    # alternate single columns black / white: every ring averages to mid grey, so must the polar faces
    img = np.zeros((1024, 2048, 3), np.uint8)
    img[:, ::2] = 255
    mips = bt.build_mips(img)
    for f in (4, 5):
        face = bt.render_face(mips, f, 254).astype(float)
        assert abs(face.mean() - 127.5) < 2
        assert face.std() < 4, face.std()


def test_borders_copy_neighbour_edges():
    n = 8
    ids = np.arange(6 * n * n, dtype=np.uint32).reshape(6, n, n)
    faces = [np.stack([ids[f] & 255, ids[f] >> 8, np.zeros_like(ids[f])], -1).astype(np.uint8) for f in range(6)]
    p = bt.pad_faces(faces)
    # explicit adjacency, side faces around the equator and the caps
    assert np.array_equal(p[0][1:-1, 0], faces[3][:, -1])          # +X left  = -Y right column
    assert np.array_equal(p[0][1:-1, -1], faces[1][:, 0])          # +X right = +Y left column
    assert np.array_equal(p[2][1:-1, -1], faces[3][:, 0])          # -X right = -Y left column
    assert np.array_equal(p[0][0, 1:-1], faces[4][-1, :])          # +X top = north face bottom row
    assert np.array_equal(p[0][-1, 1:-1], faces[5][0, :])          # +X bottom = south face top row
    assert np.array_equal(p[1][0, 1:-1], faces[4][::-1, -1])       # +Y top = north right column, bottom up
    assert np.array_equal(p[4][1:-1, -1], faces[1][0, ::-1])       # and back
    assert np.array_equal(p[2][0, 1:-1], faces[4][0, ::-1])        # -X top = north top row, reversed
    # generic: every border pixel copies the neighbour pixel nearest the border pixel's own direction
    t = (np.arange(-1, n + 1) + 0.5) * (2 / n) - 1
    for f in range(6):
        for (r, c) in [(r, 0) for r in range(1, n + 1)] + [(r, n + 1) for r in range(1, n + 1)] + \
                      [(0, c) for c in range(1, n + 1)] + [(n + 1, c) for c in range(1, n + 1)]:
            c0, r0, u0 = bt.FACES[f]
            d = c0 + np.tan(np.pi / 4 * t[c]) * r0 + np.tan(np.pi / 4 * -t[r]) * u0
            d /= np.linalg.norm(d)
            g = int(np.argmax(bt.FACES[:, 0] @ d * np.array([0 if k == f else 1 for k in range(6)])))
            cand = _face_centre_dirs(g, n) @ d
            jj, ii = np.unravel_index(np.argmax(cand), cand.shape)
            assert np.array_equal(p[f][r, c], faces[g][jj, ii]), (f, r, c)


def test_tile_borders_inside_a_face():
    n = bt.face_px(1)
    rng = np.random.default_rng(0)
    faces = [rng.integers(0, 256, (n, n, 3), dtype=np.uint8) for _ in range(6)]
    p = bt.pad_faces(faces)
    tiles = {(y, x): t for y, x, t in bt.cut(p[0])}
    assert set(tiles) == {(0, 0), (0, 1), (1, 0), (1, 1)}
    assert all(t.shape == (256, 256, 3) for t in tiles.values())
    assert np.array_equal(tiles[0, 0][1:-1, 1:-1], faces[0][:254, :254])
    assert np.array_equal(tiles[0, 0][:, -1], tiles[0, 1][:, 1])       # right border = next tile's first column
    assert np.array_equal(tiles[0, 1][:, 0], tiles[0, 0][:, -2])
    assert np.array_equal(tiles[0, 0][-1, :], tiles[1, 0][1, :])
    assert np.array_equal(tiles[0, 0][1:-1, 0], faces[3][:254, -1])    # across the cube edge
    assert np.array_equal(tiles[0, 0][0, 1:-1], faces[4][-1, :254])


def test_build_writes_exactly_what_the_index_lists(tmp_path):
    img = _equirect(2048, 1024, _smooth)
    index = bt.tile_body(img, "synth", tmp_path, max_level=None, source={"title": "test"}, log=lambda *_: None)
    root = tmp_path / "synth"
    assert json.loads((root / "index.json").read_text()) == index
    written = sorted(str(p.relative_to(root)) for p in root.rglob("*.jpg"))
    assert sorted(bt.tile_paths(index)) == written
    ch = index["channels"]["color"]
    assert ch["levels"] == [0, 1] and ch["tiles"] == {"0": 6, "1": 24} and len(written) == 30
    assert ch["bytes"]["1"] == sum((root / p).stat().st_size for p in written if p.startswith("color/1/"))
    assert (tmp_path / "synth_contact.png").is_file()
    # a decoded tile matches the picture at its texels (JPEG quality 85)
    tile = np.asarray(Image.open(io.BytesIO((root / "color/1/1/0_1.jpg").read_bytes())).convert("RGB")).astype(float)
    n = bt.face_px(1)
    want = _smooth(_face_centre_dirs(1, n))[:254, 254:]
    assert np.abs(tile[1:-1, 1:-1] - want).mean() < 2.0
    capped = bt.tile_body(img, "capped", tmp_path, max_level=0, source={}, log=lambda *_: None)
    assert capped["channels"]["color"]["levels"] == [0]


def test_bitmap_round_trip():
    bits = [bool(k % 3 == 0) for k in range(96)]
    assert bt.read_bitmap(bt.bitmap(bits), 96) == bits
    assert bt.bitmap([True] * 6) == "Pw=="


# ---------------------------------------------------------------- planet maps (BODIES-PLAN items 11 and 12)

HEX = "0123456789abcdef0123456789abcdef01234567"


def _no_log(*_):
    return None


def test_planet_table_is_honest():
    """Every candidate unpinned until a probe is read; no artist's map; budgets fit the ~100 MB left for them."""
    assert set(bt.PLANET_MAPS) == {"mercury", "venus", "venusclouds", "mars", "jupiter", "saturn", "uranus",
                                   "neptune", "pluto", "sun"}
    total = 0
    for body, spec in bt.PLANET_MAPS.items():
        assert spec["credit_id"] and spec["credit"]["text"] and spec["accuracy"] and spec["searches"], body
        assert spec["max_level"] in (3, 4) and spec["budget_bytes"] > 0, body
        total += spec["budget_bytes"] if spec["build"] else 0
        for c in spec["candidates"]:
            assert c["title"].startswith("File:") and c["coverage"], (body, c)
            assert c["licence_expected"] == "Public domain"
            assert bt.map_pinned(c) == (c["sha1"] != bt.TO_VERIFY), (body, c)
        # pinned from probes and trial builds read on runners (5 Dec 2026): these five, each by its first candidate
        assert bt.map_pinned(spec["candidates"][0]) == (body in ("mercury", "venus", "mars", "jupiter", "pluto")) \
            if spec["candidates"] else True, body
        assert "jonsson" not in json.dumps(spec).lower(), body
    assert total <= 110_000_000
    assert bt.PLANET_MAPS["sun"]["build"] is False and bt.PLANET_MAPS["venus"]["label"] == "radar"
    assert any("PIA07782" in c["title"] for c in bt.PLANET_MAPS["jupiter"]["candidates"])
    from tools.universe import contract
    for body in bt.PLANET_MAPS:
        assert contract.LAYERS[f"{body}_tiles"].format == "tiles1"


def test_unpinned_body_is_refused_unless_sha1_given():
    with pytest.raises(SystemExit, match="no pinned source"):
        bt.choose_candidate("saturn")
    with pytest.raises(SystemExit, match="refused"):
        bt.choose_candidate("sun", sha1=HEX, longitude="east_centre_0", latitude="planetocentric")
    with pytest.raises(SystemExit, match="conventions to verify"):
        bt.choose_candidate("saturn", sha1=HEX)
    with pytest.raises(SystemExit, match="--title"):
        bt.choose_candidate("venusclouds", sha1=HEX, longitude="east_centre_0", latitude="planetocentric")
    c = bt.choose_candidate("saturn", sha1=HEX.upper(), pick=1, longitude="east_centre_180", latitude="planetocentric")
    assert c["pinned"] is False and c["sha1"] == HEX and c["title"] == bt.PLANET_MAPS["saturn"]["candidates"][1]["title"]
    c = bt.choose_candidate("venusclouds", sha1=HEX, title="File:X y.png", longitude="west_centre_0",
                            latitude="planetographic")
    assert c["title"] == "File:X y.png" and c["coverage"] == bt.TO_VERIFY
    # once pinned in the table, the pinned candidate is used without any flag
    spec = bt.PLANET_MAPS["mars"]
    saved = spec["candidates"][2]
    try:
        spec["candidates"][2] = {**saved, "sha1": HEX, "longitude": "east_centre_0", "latitude": "planetocentric"}
        got = bt.choose_candidate("mars")
        assert got["pinned"] is True and got["title"] == saved["title"]
    finally:
        spec["candidates"][2] = saved


def test_longitude_and_latitude_conventions():
    img = np.arange(4 * 8, dtype=np.uint8).reshape(4, 8, 1)
    assert np.array_equal(bt.to_app_longitude(img, "east_centre_0"), img)
    assert np.array_equal(bt.to_app_longitude(img, "west_centre_0"), img[:, ::-1])
    assert np.array_equal(bt.to_app_longitude(img, "east_centre_180"), np.roll(img, 4, axis=1))
    # planetographic -> planetocentric: a line at graphic latitude g moves to centric atan((c / a)^2 tan g)
    h, a, c = 1800, 71492.0, 66854.0
    graphic = np.zeros((h, 2 * h, 3), np.uint8)
    graphic[500] = 255
    g = 90 - 500.5 / h * 180                                 # that row's centre, 39.95 degrees
    want = np.degrees(np.arctan((c / a) ** 2 * np.tan(np.radians(g))))
    centric = bt.to_planetocentric(graphic, a, c)
    got = 90 - (np.argmax(centric[:, 0, 0].astype(int)) + 0.5) / h * 180
    assert abs(got - want) < 0.15 and abs(got - g) > 3       # Jupiter: about 3.8 degrees at 40
    assert bt.to_planetocentric(graphic, 10.0, 10.0) is graphic


def test_unimaged_mask_finds_holes_not_dark_craters():
    w, h = 1024, 512
    img = _equirect(w, h, _smooth)
    img[h * 3 // 4:] = 0                                     # the south quarter unimaged (black)
    img[100:104, 200:204] = 0                                # a small dark crater: not a hole
    img[200:240, 600:704] = (90, 90, 90)                     # a flat grey fill
    img[200:240, 610:614] = (91, 92, 88)                     # within the fill tolerance
    m = bt.unimaged_mask(img)
    assert m[100:104, 200:204].max() == 0 and m[h * 3 // 4:].min() == 255 and m[200:240, 600:704].max() == 0
    south = bt.sphere_fraction(m)
    assert abs(south - (1 - np.sin(np.radians(45))) / 2) < 0.005     # the cap south of 45 S
    m2 = bt.unimaged_mask(img, (90, 90, 90))
    assert m2[200:240, 600:704].min() == 255 and bt.sphere_fraction(m2) > south
    assert abs(bt.sphere_fraction(np.full((h, w, 1), 255, np.uint8)) - 1) < 1e-9


def test_shrink_keeps_two_to_one_and_an_octave():
    img = _equirect(8192, 4096, _smooth)
    assert bt.shrink_for_level(img, 1).shape == (2048, 4096, 3)   # level 1 needs 1016 rows; one octave kept
    assert bt.shrink_for_level(img, 3) is img                       # 4096 < 2 * 2 * 2032: unchanged


def test_planet_tiles_report_unimaged_and_obey_the_budget(tmp_path):
    import base64
    img = _equirect(2048, 1024, _smooth)
    img[768:] = 0                                            # Pluto-like: no data south of 45 S
    cand = {"longitude": "east_centre_0", "latitude": "planetocentric", "coverage": "test coverage"}
    lines = []
    src = {"title": "t", "accuracy": "A test."}
    index = bt.planet_tiles(img, "pluto", tmp_path, cand, src, log=lines.append)
    cov = index["coverage"]
    assert cov["note"] == "test coverage" and abs(cov["unimaged_percent"] - 14.64) < 0.5
    assert any(line.startswith("pluto: unimaged: 14.") for line in lines), lines
    assert "Unimaged: 14." in src["accuracy"] and index["simulated"] is False
    ch = index["channels"]["color"]
    assert ch["levels"] == [0, 1] and set(ch["unimaged_fraction"]) == {"0", "1"}
    per = np.frombuffer(base64.b64decode(ch["unimaged_fraction"]["0"]), np.uint8)
    # the south face is mostly hole (its corners reach 35 S), the others none (their bottom edges reach 45 S at most)
    assert per.size == 6 and 200 < per[5] < 255 and not per[:5].any()
    per1 = np.frombuffer(base64.b64decode(ch["unimaged_fraction"]["1"]), np.uint8).reshape(6, 2, 2)
    assert (per1[5] > 150).all() and abs(per1[5].mean() - per[5]) < 2
    tile = np.asarray(Image.open(tmp_path / "pluto/color/0/5/0_0.jpg"))
    assert tile[80:176, 80:176].max() <= 8                   # holes are not painted (the face's middle, south of 45 S)
    # over its budget: cut again one level lower, said so
    spec = bt.PLANET_MAPS["pluto"]
    saved = spec["budget_bytes"]
    try:
        spec["budget_bytes"] = ch["bytes"]["0"] + 1
        lines.clear()
        index = bt.planet_tiles(img, "pluto", tmp_path, cand, {"title": "t"}, log=lines.append)
        assert index["channels"]["color"]["levels"] == [0]
        assert any("exceed the budget" in line for line in lines)
        assert not (tmp_path / "pluto/color/1").exists()
    finally:
        spec["budget_bytes"] = saved
    with pytest.raises(SystemExit, match="2:1"):
        bt.planet_tiles(img[:, :1500], "pluto", tmp_path, cand, {}, log=_no_log)


def test_cli_planet_from_file_and_unpinned_fragment(tmp_path, monkeypatch):
    img = _equirect(1016, 508, _smooth)
    Image.fromarray(img).save(tmp_path / "p.png")
    monkeypatch.setenv("UNIVERSE_OUT", str(tmp_path / "out"))
    assert bt.main(["--from-file", str(tmp_path / "p.png"), "--name", "mars", "--longitude", "west_centre_0",
                    "--fill", "1,2,3"]) == 0
    index = json.loads((tmp_path / "out/bodytiles/mars/index.json").read_text())
    cov = index["coverage"]
    assert cov["longitude_source"] == "west_centre_0" and "[1, 2, 3]" in cov["unimaged_rule"]
    assert cov["budget_bytes"] == bt.PLANET_MAPS["mars"]["budget_bytes"] and cov["unimaged_percent"] == 0
    # mirrored: the app's face 1 (90 E) shows what the source drew at 90 W (face 3), left and right swapped
    face1 = np.asarray(Image.open(tmp_path / "out/bodytiles/mars/color/0/1/0_0.jpg")).astype(float)
    want = _smooth(_face_centre_dirs(3, 254))[:, ::-1]
    assert np.abs(face1[1:-1, 1:-1] - want).mean() < 3
    frag = json.loads((tmp_path / "out/manifest-bodytiles-mars.json").read_text())
    assert frag["tiles"]["mars_tiles"]["license"] == "test picture"
    # a real source given only on the command line ("pinned": false) gets no fragment: not publishable
    path = tmp_path / "out/bodytiles/mars/index.json"
    doc = json.loads(path.read_text())
    doc["source"] = {"title": "File:x.jpg", "license": bt.MAP_LICENSE, "credit_id": "usgs_viking_mdim21",
                     "credit": bt.PLANET_MAPS["mars"]["credit"], "pinned": False}
    path.write_text(json.dumps(doc))
    lines = []
    assert bt.fragment(tmp_path / "out", "mars", log=lines.append) is None
    assert any("not publishable" in line for line in lines)
    with pytest.raises(SystemExit, match="no pinned source"):
        bt.main(["--body", "saturn"])
    with pytest.raises(SystemExit):
        bt.main(["--probe", "--body", "earth"])


def test_probe_lists_candidates_flags_artists_and_stops_when_refused():
    calls = []

    def file_info(titles):
        calls.append(("info", tuple(titles)))
        pages = []
        for t in titles:
            if "Jonsson" in t:
                pages.append({"title": t, "imageinfo": [{"width": 4000, "height": 2000, "size": 9, "sha1": HEX,
                                                         "descriptionurl": "u",
                                                         "extmetadata": {"Artist": {"value": "Bjorn Jonsson"}}}]})
            elif t.endswith("1.jpg") or "Uranus Voyager" in t:
                pages.append({"title": t, "imageinfo": [{"width": 3000, "height": 1400, "size": 12345, "sha1": HEX,
                                                         "descriptionurl": "page", "extmetadata": {
                                                             "LicenseShortName": {"value": "Public domain"},
                                                             "Credit": {"value": "<a>NASA/JPL</a>"}}}]})
            else:
                pages.append({"title": t, "missing": True})
        return pages

    def commons(params):
        calls.append(("search", params["srsearch"]))
        if params["srsearch"] == "Neptune Voyager 2 map":
            raise RuntimeError("https://commons: failed after 2 attempts; last error: HTTP 429 Too Many Requests")
        return {"query": {"search": [{"title": "File:Map by Jonsson.jpg"}, {"title": "File:Map 1.jpg"}]}}

    lines = []
    rc = bt.probe_maps(["uranus", "neptune", "pluto"], lines.append, commons=commons, file_info=file_info,
                       sleep=_no_log)
    text = "\n".join(lines)
    assert rc == 1 and "[STOP]" in text and "pluto" not in text      # nothing asked after the refusal
    assert "[0] File:Uranus Voyager 2 map.jpg" in text and "3000 x 1400 px, 12,345 bytes, NOT 2:1" in text
    assert "licence: Public domain" in text and "source: NASA/JPL" in text and f"sha1 {HEX}" in text
    assert "File:Map by Jonsson.jpg  NOT FREE" in text and "4000 x 2000 px, 9 bytes, 2:1," in text
    assert not any(kind == "search" and "Pluto" in what for kind, what in calls)


# ---------------------------------------------------------------- a map centred anywhere (Venus) and the Venus trial

def _old_xy(face, a, b, w, h):
    """bodytiles._xy as it was before a numeric centre existed (v165): the reference for 'nothing changed'."""
    lon, lat = bt.dir_to_lonlat(bt.face_dir(face, a, b))
    return (lon / 360 + 0.5) * w - 0.5, (0.5 - lat / 180) * h - 0.5


def _old_to_app_longitude(img, convention):
    """bodytiles.to_app_longitude as it was (v165)."""
    east, centre = bt._longitudes()[convention]
    out = img if east else img[:, ::-1]
    if centre == 180:
        out = np.roll(out, img.shape[1] // 2, axis=1)
    return np.ascontiguousarray(out)


def test_numeric_centre_parsed_and_the_pins_unchanged(monkeypatch):
    assert bt.parse_longitude("east_centre_0") == (True, 0.0) and bt.parse_longitude("west_centre_180") == (False, 180.0)
    assert bt.parse_longitude("east_centre_60") == (True, 60.0) and bt.parse_longitude("west_centre_-12.5") == (False, -12.5)
    for bad in ("to verify", "east_centre_", "east_centre_400", "north_centre_0", "east_centre_6e1", None):
        assert bt.parse_longitude(bad) is None, bad
    # the four pinned conventions: the same picture as before, no remainder (Mercury, Mars, Jupiter, Pluto)
    img = np.random.default_rng(1).integers(0, 255, (6, 12, 3), dtype=np.uint8)
    for conv in bt._longitudes():
        got, lon0 = bt.app_longitude(img, conv)
        assert lon0 == 0.0 and np.array_equal(got, _old_to_app_longitude(img, conv)), conv
        assert np.array_equal(bt.to_app_longitude(img, conv), got)
    for body, spec in bt.PLANET_MAPS.items():
        for c in spec["candidates"]:
            if bt.map_pinned(c):
                # every older pin keeps its exact old path; Venus alone states its centre as a number
                assert (c["longitude"] in bt._longitudes()) == (body != "venus"), body
                assert bt.parse_longitude(c["longitude"]) is not None, body
    # the sampling coordinates: identical to the old _xy with lon0 = 0 (the default), bit for bit
    a = np.linspace(-1, 1, 37)[None, :]
    b = np.linspace(-1, 1, 29)[:, None]
    for f in range(6):
        for new, ref in zip(bt._xy(f, a, b, 4096, 2048), _old_xy(f, a, b, 4096, 2048)):
            assert np.array_equal(new, ref)
    # and a whole face: render_face with the old _xy gives the same bytes
    src = _equirect(1024, 512, _smooth)
    mips = bt.build_mips(src)
    now = [bt.render_face(mips, f, 254) for f in (0, 4)]
    monkeypatch.setattr(bt, "_xy", lambda face, a, b, w, h, lon0=0.0: _old_xy(face, a, b, w, h))
    assert all(np.array_equal(x, bt.render_face(mips, f, 254)) for x, f in zip(now, (0, 4)))
    # a numeric centre equal to a pinned one: the same picture
    assert np.array_equal(bt.app_longitude(img, "east_centre_180.0")[0], _old_to_app_longitude(img, "east_centre_180"))
    assert np.array_equal(bt.app_longitude(img, "west_centre_0.0")[0], _old_to_app_longitude(img, "west_centre_0"))
    # whole columns: rolled (12 px for 360 degrees: 60 E is 2 columns); a fraction is left to the resampling
    got, lon0 = bt.app_longitude(img, "east_centre_60")
    assert lon0 == 0.0 and np.array_equal(got, np.roll(img, 2, axis=1))
    got, lon0 = bt.app_longitude(img, "east_centre_65")
    assert np.array_equal(got, np.roll(img, 2, axis=1)) and abs(lon0 - 5.0) < 1e-12
    got, lon0 = bt.app_longitude(img, "west_centre_60")          # mirrored, then east-centred on -60
    assert lon0 == 0.0 and np.array_equal(got, np.roll(img[:, ::-1], -2, axis=1))
    with pytest.raises(ValueError, match="app_longitude"):
        bt.to_app_longitude(img, "east_centre_65")
    # the command line takes a numeric centre and refuses a malformed one
    assert bt.choose_candidate("venus", sha1=HEX, pick=0, longitude="east_centre_60.25",
                               latitude="planetocentric")["longitude"] == "east_centre_60.25"
    with pytest.raises(SystemExit):
        bt.main(["--from-file", "x.png", "--longitude", "east_centre_sixty"])


def _venus_like(w, h, centre_east):
    """A made-up radar-like grey map, east-positive, centred on centre_east: soft waves, a bright blob at Maxwell
    Montes (65.2 N, 3.3 E), a dimmer one at Beta Regio, a black (unimaged) strip."""
    lon = (np.arange(w) + 0.5) / w * 360 - 180 + centre_east
    lat = 90 - (np.arange(h) + 0.5) / h * 180
    lon, lat = np.meshgrid(lon, lat)
    v = 90 + 20 * np.sin(np.radians(lon) * 7) * np.cos(np.radians(lat) * 5)
    for lat0, lon0, amp in ((65.2, 3.3, 140), (25.3, 282.8, 60)):
        dl = (lon - lon0 + 180) % 360 - 180
        v += amp * np.exp(-((dl * np.cos(np.radians(lat0))) ** 2 + (lat - lat0) ** 2) / 8.0)
    img = np.repeat(np.clip(np.rint(v), 0, 255).astype(np.uint8)[..., None], 3, -1)
    d = (lon - 200 + 180) % 360 - 180
    img[(d > 0) & (d < 8) & (np.abs(lat) < 50)] = 0
    return img


def test_numeric_centre_puts_a_mark_where_its_longitude_is(tmp_path):
    """A map centred on 61.7 E (not a whole column of 2048) and the same map centred on 0: their tiles agree, and
    the Maxwell blob's texel is the bright one."""
    w, h, centre = 2048, 1024, 61.7
    a = _venus_like(w, h, centre)
    b = _venus_like(w, h, 0.0)
    (tmp_path / "a").mkdir()
    (tmp_path / "b").mkdir()
    ia = bt.planet_tiles(a, "venus", tmp_path / "a", {"longitude": f"east_centre_{centre}", "latitude": "planetocentric",
                                                       "coverage": "c"}, {"title": "t"}, max_level=1, log=_no_log)
    bt.planet_tiles(b, "venus", tmp_path / "b", {"longitude": "east_centre_0", "latitude": "planetocentric",
                                                 "coverage": "c"}, {"title": "t"}, max_level=1, log=_no_log)
    assert ia["coverage"]["longitude_source"] == "east_centre_61.7" and ia["coverage"]["label"] == "radar"
    assert ia["coverage"]["unimaged_percent"] > 0.5             # the black strip, measured
    diffs = []
    for f in range(6):
        for y in range(2):
            for x in range(2):
                ta = np.asarray(Image.open(tmp_path / f"a/venus/color/1/{f}/{y}_{x}.jpg")).astype(float)
                tb = np.asarray(Image.open(tmp_path / f"b/venus/color/1/{f}/{y}_{x}.jpg")).astype(float)
                diffs.append(np.abs(ta - tb).mean())
    assert max(diffs) < 2.5, diffs
    # Maxwell Montes (65.2 N, 3.3 E): its texel at level 1 is bright
    face, fa, fb = bt.dir_to_face(bt.lonlat_to_dir(3.3, 65.2))
    n = bt.face_px(1)
    col, row = int((fa + 1) / 2 * n), int((1 - fb) / 2 * n)
    tx, ty = col // bt.INNER, row // bt.INNER
    tile = np.asarray(Image.open(tmp_path / f"a/venus/color/1/{int(face)}/{ty}_{tx}.jpg")).astype(float)
    px, py = col - bt.INNER * tx + 1, row - bt.INNER * ty + 1
    assert tile[py, px, 0] > 200 and tile[py, px, 0] > tile[:, :, 0].mean() + 60


def test_venus_trial_offline_finds_the_centre_and_prints_sheets(tmp_path):
    img = _venus_like(2048, 1024, 61.7)
    lines = []
    got = bt.venus_trial(img, lines.append, gazetteer=False)
    text = "\n".join(lines)
    assert abs(got["fits"][0][0] - 61.7) < 1.0, got["fits"]
    assert "HEURISTIC" in text and "TO VERIFY" in text and got["marks_from"].startswith("remembered")
    for name in ("venus_trial_east_centre_0.jpg", "venus_trial_east_centre_60.jpg", "venus_trial_east_centre_180.jpg"):
        assert f"BEGIN-BASE64 {name}" in text and f"END-BASE64 {name}" in text
    assert any(s.startswith("venus_trial_west_centre_") for s in got["sheets"])     # the mirror check
    assert any(s.startswith("venus_trial_closeups_") for s in got["sheets"])
    assert "unimaged" in text and "colour spread" in text
    for name, lat, lon in bt.VENUS_LANDMARKS:
        assert f"landmark {name}: {lat:.2f} N, {lon:.2f} E (latitude" in text
    # the CLI path offline: --trial with --from-file --name venus
    Image.fromarray(img).save(tmp_path / "v.png")
    assert bt.main(["--trial", "--from-file", str(tmp_path / "v.png"), "--name", "venus", "--no-gazetteer"]) == 0
    with pytest.raises(SystemExit):
        bt.main(["--trial", "--body", "mars"])


def _dbf(rows, fields):
    import struct
    header = 32 + 32 * len(fields) + 1
    size = 1 + sum(n for _, n in fields)
    out = bytearray(struct.pack("<BBBBIHH20x", 3, 126, 1, 1, len(rows), header, size))
    for name, n in fields:
        out += name.encode().ljust(11, b"\0") + b"C" + b"\0" * 4 + bytes([n, 0]) + b"\0" * 14
    out += b"\r"
    for r in rows:
        out += b" " + b"".join(str(r.get(name, "")).encode().ljust(n)[:n] for name, n in fields)
    return bytes(out) + b"\x1a"


def test_gazetteer_table_read_and_refusal_respected():
    import zipfile
    fields = [("clean_name", 30), ("center_lat", 12), ("center_lon", 12), ("type", 12)]
    rows = [{"clean_name": "Maxwell Montes", "center_lat": "65.5", "center_lon": "3.1", "type": "Mons"},
            {"clean_name": "Beta Regio", "center_lat": "25.0", "center_lon": "-77.0", "type": "Regio"},
            {"clean_name": "Somewhere", "center_lat": "1", "center_lon": "2"}]
    assert bt.read_dbf(_dbf(rows, fields))[1]["center_lon"] == "-77.0"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("VENUS_nomenclature.dbf", _dbf(rows, fields))
    asked, lines = [], []
    found = bt.fetch_gazetteer(lines.append, lambda u: asked.append(u) or buf.getvalue())
    assert found["Maxwell Montes"][:2] == (65.5, 3.1) and found["Beta Regio"][:2] == (25.0, 283.0)
    assert "Somewhere" not in found and len(asked) == 1
    got = bt.venus_trial(_venus_like(1024, 512, 0.0), lines.append, fetch=lambda u: buf.getvalue())
    assert ("Maxwell Montes", 65.5, 3.1) in got["marks"] and "Gazetteer's own table for 2" in got["marks_from"]
    asked.clear()

    def refuse(u):
        asked.append(u)
        raise RuntimeError("failed after 1 attempts; last error: HTTP 403 Forbidden")
    assert bt.fetch_gazetteer(lines.append, refuse) == {} and len(asked) == 1
