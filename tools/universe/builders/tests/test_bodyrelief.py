"""Tests of the relief (`aux`) channel on a synthetic sphere with craters (no network).

The craters sit where the cube is hardest: on a face edge, on a cube corner, at a pole (a face centre, but the
equirectangular source's singularity), astride a polar face's edge, and near the south pole off centre.

Run from the repository root: python -m pytest tools/universe/builders/tests/test_bodyrelief.py -q
"""

import io
import json
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from tools.universe import contract
from tools.universe.builders import bodyrelief as br
from tools.universe.builders import bodytiles as bt

R = br.RADIUS_M["moon"]
SIGMA = 0.06                    # crater bowl width, radians (about 100 km)
DEPTH, RIM = 8000.0, 2500.0     # metres: exaggerated over a real crater so slopes are well above 8-bit steps
RIM_AT, RIM_W = 1.6 * SIGMA, 0.5 * SIGMA
CENTRES = bt.lonlat_to_dir(np.array([45.0, 45.0, 0.0, 0.0, 30.0]), np.array([0.0, 35.2643897, 90.0, 45.0, -80.0]))
FIXTURE = Path(__file__).resolve().parents[4] / "tests" / "fixtures" / "relief" / "aux_samples.json"


def heights_at(d):
    h = np.zeros(d.shape[:-1])
    for k in CENTRES:
        th = np.arccos(np.clip(d @ k, -1, 1))
        h += -DEPTH * np.exp(-(th / SIGMA) ** 2) + RIM * np.exp(-((th - RIM_AT) / RIM_W) ** 2)
    return h


def analytic_normals(d):
    """n = normalize(d - h'(theta) / (R + h) e_theta) summed over craters (they do not overlap)."""
    h = heights_at(d)
    grad = np.zeros_like(d)
    for k in CENTRES:
        c = np.clip(d @ k, -1, 1)
        th = np.arccos(c)
        dh = (DEPTH * 2 * th / SIGMA ** 2 * np.exp(-(th / SIGMA) ** 2)
              - RIM * 2 * (th - RIM_AT) / RIM_W ** 2 * np.exp(-((th - RIM_AT) / RIM_W) ** 2))
        s = np.sin(th)
        e = (c[..., None] * d - k) / np.maximum(s, 1e-12)[..., None]
        grad += np.where(s[..., None] > 1e-9, dh[..., None] * e, 0.0)
    n = d - grad / (R + h)[..., None]
    return n / np.linalg.norm(n, axis=-1, keepdims=True)


def equirect_heights(w, h):
    lon = (np.arange(w) + 0.5) / w * 360 - 180
    lat = 90 - (np.arange(h) + 0.5) / h * 180
    return heights_at(bt.lonlat_to_dir(lon[None, :], lat[:, None])).astype(np.float32)[:, :, None]


@pytest.fixture(scope="module")
def level1():
    mips = bt.build_mips(equirect_heights(2048, 1024))
    faces = [bt.render_face(mips, f, bt.face_px(1)) for f in range(6)]
    return faces, br.level_normals(faces, R)


def _angle_deg(a, b):
    a, b = np.asarray(a, np.float64), np.asarray(b, np.float64)
    return np.degrees(np.arctan2(np.linalg.norm(np.cross(a, b), axis=-1), np.sum(a * b, -1)))


def test_float_heights_resample_like_colour():
    img = equirect_heights(1024, 512)
    mips = bt.build_mips(img)
    assert mips[1].dtype == np.float32 and mips[1].shape == (256, 512, 1)
    assert mips[1][0, 0, 0] == pytest.approx(img[:2, :2, 0].mean(), rel=1e-6)
    face = bt.render_face(mips, 4, 254)
    want = heights_at(br.pixel_dirs(4, 254))
    assert face.dtype == np.float32 and face.shape == (254, 254, 1)
    assert np.abs(face[..., 0] - want).max() < 0.01 * DEPTH          # the bowl at the pole, area-averaged (45 m)
    assert bt.halve(face).shape == (127, 127, 1)


def test_normals_follow_the_analytic_slope(level1):
    faces, (hpad, dpad, npad) = level1
    worst = 0.0
    for f in range(6):
        d = dpad[f][1:-1, 1:-1]
        got, want = npad[f][1:-1, 1:-1], analytic_normals(d)
        err = _angle_deg(got, want)
        tilt = _angle_deg(want, d)
        assert err.mean() < 0.005, (f, err.mean())
        worst = max(worst, err.max())
        # where the analytic slope is clear, the normal leans the same way (towards the crater's centre on the
        # inner wall, away on the outer rim)
        steep = tilt > 1.0
        if steep.any():
            lean_got = got - np.sum(got * d, -1, keepdims=True) * d
            lean_want = want - np.sum(want * d, -1, keepdims=True) * d
            assert (np.sum(lean_got[steep] * lean_want[steep], -1) > 0).all(), f
    assert worst < 0.15, worst     # degrees (measured 0.06); the steepest walls tilt about 4.9 degrees


def test_flat_sphere_is_straight_up():
    n = bt.face_px(0)
    faces = [np.full((n, n, 1), 123.0, np.float32) for _ in range(6)]
    hpad, dpad, npad = br.level_normals(faces, R)
    for f in range(6):
        assert _angle_deg(npad[f], dpad[f]).max() < 1e-4
        enc = br.encode_aux(npad[f], dpad[f], hpad[f], f, 100.0, 1.0)
        assert (enc[..., 0] == 128).all() and (enc[..., 1] == 128).all() and (enc[..., 2] == 23).all()


def test_continuous_across_face_edges_and_at_the_poles(level1):
    faces, (hpad, dpad, npad) = level1
    n = faces[0].shape[0]
    inner_step = max(_angle_deg(npad[f][1:-1, 1:-2], npad[f][1:-1, 2:-1]).max() for f in range(6))
    maps = bt.neighbour_maps(n)
    for f in range(6):
        for side in ("left", "right", "top", "bottom"):
            g, rows, cols = maps[f, side]
            edge = {"left": npad[f][1:-1, 1], "right": npad[f][1:-1, -2],
                    "top": npad[f][1, 1:-1], "bottom": npad[f][-2, 1:-1]}[side]
            across = npad[g][1:-1, 1:-1][rows, cols]
            assert _angle_deg(edge, across).max() < 1.5 * inner_step + 1e-3, (f, side)
    # the crater at the north pole (face 4's centre) is round: the normal's lean is radial, of equal size
    d = dpad[4][1:-1, 1:-1]
    lean = np.degrees(np.arccos(np.clip(np.sum(npad[4][1:-1, 1:-1] * d, -1), -1, 1)))
    c = n // 2
    ring = [lean[c, c + 6], lean[c, c - 7], lean[c + 6, c], lean[c - 7, c]]
    assert max(ring) - min(ring) < 0.05 * max(ring), ring


def test_encoded_borders_decode_to_the_neighbours_normal(level1):
    faces, (hpad, dpad, npad) = level1
    lo, scale = -DEPTH, (DEPTH + RIM) / 255
    enc = [br.encode_aux(npad[f], dpad[f], hpad[f], f, lo, scale) for f in range(6)]
    n = faces[0].shape[0]
    maps = bt.neighbour_maps(n)
    for f in range(6):
        for side in ("left", "right", "top", "bottom"):
            g, rows, cols = maps[f, side]
            sl = {"left": (slice(1, -1), 0), "right": (slice(1, -1), -1),
                  "top": (0, slice(1, -1)), "bottom": (-1, slice(1, -1))}[side]
            nts, _ = br.decode_aux(enc[f][sl], lo, scale)
            mine = br.tangent_to_body(f, dpad[f][sl], nts)
            nts_g, _ = br.decode_aux(enc[g][1:-1, 1:-1][rows, cols], lo, scale)
            theirs = br.tangent_to_body(g, dpad[g][1:-1, 1:-1][rows, cols], nts_g)
            assert _angle_deg(mine, theirs).max() < 0.9, (f, side)     # two 8-bit roundings, 1/127 each


def test_tangent_frame_conventions():
    for f in range(6):
        c, r, u = bt.FACES[f]
        t, b = br.tangent_frame(f, c[None, :])
        assert np.allclose(t[0], r) and np.allclose(b[0], u)       # at the centre: right and up
    d = br.pixel_dirs(2, 9)
    t, b = br.tangent_frame(2, d)
    assert np.allclose(np.sum(t * d, -1), 0) and np.allclose(np.sum(b * d, -1), 0) and np.allclose(np.sum(t * b, -1), 0)
    nts = np.array([0.3, -0.2, np.sqrt(1 - 0.13)])
    body = br.tangent_to_body(2, d, np.broadcast_to(nts, d.shape))
    back = np.stack([np.sum(body * t, -1), np.sum(body * b, -1), np.sum(body * d, -1)], -1)
    assert np.allclose(back, nts)


def test_tile_aux_writes_the_channel(tmp_path):
    img = np.full((1024, 2048, 3), 128, np.uint8)
    bt.tile_body(img, "synth", tmp_path, max_level=None, source={"title": "test"}, log=lambda *_: None)
    index = br.tile_aux(equirect_heights(2048, 1024), "synth", tmp_path, radius_m=R, source={"title": "test heights"},
                        log=lambda *_: None)
    root = tmp_path / "synth"
    assert json.loads((root / "index.json").read_text()) == index
    aux = index["channels"]["aux"]
    assert aux["levels"] == index["channels"]["color"]["levels"] == [0, 1]
    assert aux["extension"] == "png" and aux["vertical_exaggeration"] == 1.0
    assert aux["height"]["reference_radius_m"] == R
    written = sorted(str(p.relative_to(root)) for p in root.rglob("*.png"))
    assert sorted(bt.tile_paths(index, "aux")) == written and len(written) == 30
    tile = np.asarray(Image.open(io.BytesIO((root / "aux/1/0/0_1.png").read_bytes())))
    assert tile.shape == (256, 256, 3) and tile.dtype == np.uint8
    _, hgt = br.decode_aux(tile, aux["height"]["offset_m"], aux["height"]["scale_m"])
    want = heights_at(br.pixel_dirs(0, 508))[:254, 254:]
    assert np.abs(hgt[1:-1, 1:-1] - want).max() < 0.06 * DEPTH
    assert (tmp_path / "synth_aux_contact.png").is_file()
    capped = br.tile_aux(equirect_heights(2048, 1024), "synth", tmp_path, radius_m=R, source={}, max_level=0,
                         log=lambda *_: None)
    assert capped["channels"]["aux"]["levels"] == [0]


def test_pds3_label_and_raster():
    label = br.parse_pds3_label("""PDS_VERSION_ID = PDS3
^IMAGE = "LDEM_TEST.IMG"
OBJECT = IMAGE
  LINES = 4
  LINE_SAMPLES = 8
  SAMPLE_TYPE = LSB_INTEGER
  SAMPLE_BITS = 16
  UNIT = METER
  SCALING_FACTOR = 0.5
  OFFSET = 1737400.
  DESCRIPTION = "a text
    over two lines"
END_OBJECT = IMAGE
OBJECT = IMAGE_MAP_PROJECTION
  A_AXIS_RADIUS = 1737.4 <KM>
  POSITIVE_LONGITUDE_DIRECTION = "EAST"
  MAXIMUM_LATITUDE = 90 <DEG>
  MINIMUM_LATITUDE = -90 <DEG>
  WESTERNMOST_LONGITUDE = 0 <DEG>
  EASTERNMOST_LONGITUDE = 360 <DEG>
END_OBJECT = IMAGE_MAP_PROJECTION
END
""")
    assert label["LINES"] == "4" and label["A_AXIS_RADIUS"] == "1737.4" and label["IMAGE"] == "LDEM_TEST.IMG"
    assert label["DESCRIPTION"] == "a text over two lines" and label["OBJECTS"] == "IMAGE,IMAGE_MAP_PROJECTION"
    dn = (np.arange(32, dtype="<i2").reshape(4, 8) - 10) * 2
    heights, info = br.read_pds3_raster(label, dn.tobytes())
    assert heights.shape == (4, 8, 1) and "rolled 4 columns" in info["note"] and "radii" in info["note"]
    # column 0 of the source is longitude 0..45: after the roll it sits at the centre (column 4)
    assert heights[0, 4, 0] == pytest.approx(0.5 * dn[0, 0]) and heights[0, 0, 0] == pytest.approx(0.5 * dn[0, 4])
    with pytest.raises(ValueError):
        br.read_pds3_raster(label, dn.tobytes()[:-2])


def test_moon_source_is_pinned_from_runner_reads():
    e = br.ELEVATION["moon"]
    assert br.pinned(e)                # sha1 and terms of use read on runners, never typed from memory
    assert e["sha1"] == "28e92b7db17c0adc300d4cfa9ae53af1853a2334" and "NASA" in e["license"] and e["bytes"] is None
    assert contract.AUX_VERTICAL_EXAGGERATION == 1.0


def fixture_doc():
    """Samples js/universe/relief.js must reproduce: tangent-space -> body normals, aux decoding, shading."""
    rng = np.random.default_rng(42)
    samples = []
    for f in range(6):
        for _ in range(4):
            a, b = rng.uniform(-1, 1, 2)
            px = rng.integers(1, 256, 3)
            nts, hgt = br.decode_aux(px.astype(np.uint8), -9000.0, 80.0)
            d = bt.face_dir(f, a, b)
            body = br.tangent_to_body(f, d, nts)
            samples.append({"face": f, "a": round(float(a), 9), "b": round(float(b), 9), "rgb": [int(v) for v in px],
                            "height_m": round(float(hgt), 6), "body": [round(float(v), 9) for v in body]})
    shade = []
    for mu0, mu in ((0.5, 0.5), (1.0, 1.0), (0.1, 0.9), (-0.1, 0.5), (0.3, 0.0)):
        shade.append({"mu0": mu0, "mu": mu, "ls": round(float(br.lommel_seeliger(np.array(mu0), np.array(mu))), 12)})
    return {"about": "written by tools/universe/builders/tests/test_bodyrelief.py (fixture_doc); a test pattern, "
                     "not the Moon", "offset_m": -9000.0, "scale_m": 80.0,
            "normal_zero": contract.AUX_NORMAL_ZERO, "normal_unit": contract.AUX_NORMAL_UNIT,
            "samples": samples, "lommel_seeliger": shade}


def test_js_fixture_is_current():
    want = fixture_doc()
    if not FIXTURE.is_file():
        FIXTURE.parent.mkdir(parents=True, exist_ok=True)
        FIXTURE.write_text(json.dumps(want, indent=1) + "\n", encoding="utf-8")
    got = json.loads(FIXTURE.read_text(encoding="utf-8"))
    assert got["normal_zero"] == want["normal_zero"] and got["normal_unit"] == want["normal_unit"]
    for g, w in zip(got["samples"], want["samples"], strict=True):
        assert g["face"] == w["face"] and g["rgb"] == w["rgb"]
        assert np.allclose(g["body"], w["body"], atol=1e-8) and g["height_m"] == pytest.approx(w["height_m"])
