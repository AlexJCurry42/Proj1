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
