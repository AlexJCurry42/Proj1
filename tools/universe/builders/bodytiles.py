"""Builder: Earth and the Moon cut into tiles1 colour pyramids (docs/universe/FORMATS.md, section "tiles1").

The same pinned Commons originals as globes.py (CHOSEN: Blue Marble 2002, 8192 x 4096; CGI Moon Kit
LROC WAC, 27360 x 13680), fetched and checked by globes.py's own code and the Commons sha1 pinned there,
are resampled onto a cube-sphere quadtree (6 faces, equal-angle mapping) and cut into 256 x 256 JPEG
tiles: 254 px of picture plus a 1 px border copied from the neighbouring pixels, across face edges too.

Resampling is an area average: every face pixel's footprint on the equirectangular source (the bounding
box of its four corners, which grows towards the poles where the source oversamples longitude) is
covered by a grid of bilinear samples taken from a box-filtered pyramid of the source, so nothing
aliases at the poles. The top level is rendered from the source face by face in row strips; each lower
level is the 2 x 2 box average of the one above (254 * 2^L px a face, so levels halve exactly).

Publishing: per body it also writes the manifest fragment out/manifest-bodytiles-<body>.json (layer
<body>_tiles, format tiles1, the folder, index sha256, tile count, bytes and digest, licence, credits,
accuracy, simulated false), which tools/universe/gather.py reads like any builder's; the build then
carries the folder to universe/tiles/<body>/ (tools/universe/tiles1.py). A body any of whose channel
sources (relief; Earth's night lights or water, earthx) has no pinned, licensed source yet, or a body with
no tiles layer, gets no fragment (said so in the log). With --earthx, Earth also gets the earthx channel
(bodyearthx.py: night lights, water, simulated mask) and out/bodytiles/earth_earthx_contact.png.
--from-file tiles carry the licence "test picture", which validate --forbid-fixture refuses to publish.

The top level is the largest L whose face (254 * 2^L px for 90 degrees) is not finer than the source
along the face's centre lines (254 * 2^L <= height / 2); --max-level caps it lower. Per body it writes
  out/bodytiles/<body>/index.json, out/bodytiles/<body>/color/<L>/<face>/<y>_<x>.jpg
  out/bodytiles/<body>_contact.png   (the six level-2 faces as a cross, for a person to look at)
  out/manifest-bodytiles-<body>.json (for gather; see Publishing above)
and prints the tile count and bytes per level.

  python tools/universe/builders/bodytiles.py                       # earth and moon (network)
  python tools/universe/builders/bodytiles.py --body moon --max-level 3
  python tools/universe/builders/bodytiles.py --body moon --aux --aux-max-level 3 --elevation-sha1 HEX   # + relief
  python tools/universe/builders/bodytiles.py --body earth --earthx     # + night lights, water (bodyearthx.py)
  python tools/universe/builders/bodytiles.py --from-file pic.png --name test   # a local equirectangular picture
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import math
import shutil
import sys
from pathlib import Path

import numpy as np

TILE = 256          # tile edge, px
INNER = 254         # picture px per tile edge; the other 2 are the border
JPEG_QUALITY = 85
CONTACT_LEVEL = 2
MAX_LON_SAMPLES = 4096   # most bilinear samples across one face pixel's longitude extent (render_face)
BODIES = {"earth": "earth_color", "moon": "moon_color"}
FRAMES = {
    "earth": "Earth body-fixed (ITRF-like): longitude 0 Greenwich, east positive; +Z the north pole",
    "moon": "Moon body-fixed (mean Earth / polar axis): longitude 0 the mean sub-Earth point, east positive; "
            "+Z the north pole",
}
RESERVED_CHANNELS = ("aux", "earthx", "clouds")

# Face table (FORMATS.md tiles1): centre c, right r (tile x grows), up u (tile y shrinks), body-fixed axes:
# +X = (lon 0, lat 0), +Y = (lon 90 E, lat 0), +Z = north pole. r x u = c: every face is seen from outside.
FACE_NAMES = ("+X", "+Y", "-X", "-Y", "+Z", "-Z")
_X, _Y, _Z = np.eye(3)
FACES = np.array([
    [_X, _Y, _Z],
    [_Y, -_X, _Z],
    [-_X, -_Y, _Z],
    [-_Y, _X, _Z],
    [_Z, _Y, -_X],
    [-_Z, _Y, _X],
])  # [face, (c, r, u), xyz]
# The contact sheet's cross: (row, column) of each face; lon -90, 0, 90, 180 in the middle row.
CROSS = {3: (1, 0), 0: (1, 1), 1: (1, 2), 2: (1, 3), 4: (0, 1), 5: (2, 1)}


# ---------------------------------------------------------------- projection

def face_dir(face: int, a, b) -> np.ndarray:
    """Unit direction(s) of face coordinates (a, b) in [-1, 1] (a right, b up): c + tan(pi a/4) r + tan(pi b/4) u."""
    c, r, u = FACES[face]
    ta = np.tan(np.pi / 4 * np.asarray(a, float))[..., None]
    tb = np.tan(np.pi / 4 * np.asarray(b, float))[..., None]
    d = c + ta * r + tb * u
    return d / np.linalg.norm(d, axis=-1, keepdims=True)


def dir_to_face(d) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(face, a, b) of direction(s) d (..., 3), any length: the face whose centre has the largest dot product
    (ties: the lowest face index), a = 4/pi atan((d.r)/(d.c)), b = 4/pi atan((d.u)/(d.c))."""
    d = np.asarray(d, float)
    face = np.argmax(d @ FACES[:, 0].T, axis=-1)
    c, r, u = FACES[face, 0], FACES[face, 1], FACES[face, 2]
    dc = np.sum(d * c, -1)
    a = 4 / np.pi * np.arctan2(np.sum(d * r, -1), dc)
    b = 4 / np.pi * np.arctan2(np.sum(d * u, -1), dc)
    return face, a, b


def lonlat_to_dir(lon_deg, lat_deg) -> np.ndarray:
    lon, lat = np.broadcast_arrays(np.radians(lon_deg), np.radians(lat_deg))
    return np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)], -1)


def dir_to_lonlat(d) -> tuple[np.ndarray, np.ndarray]:
    d = np.asarray(d, float)
    return (np.degrees(np.arctan2(d[..., 1], d[..., 0])),
            np.degrees(np.arctan2(d[..., 2], np.hypot(d[..., 0], d[..., 1]))))


def face_px(level: int) -> int:
    return INNER << level


def top_level(width: int, height: int) -> int:
    """Largest L with 254 * 2^L <= height / 2: the texel along a face's centre lines, 90 / (254 * 2^L) degrees,
    is then not finer than the source pixel, 180 / height degrees."""
    if width != 2 * height:
        raise ValueError(f"not an equirectangular 2:1 picture: {width} x {height}")
    if 2 * INNER > height:
        raise ValueError(f"source too small for level 0: {width} x {height}")
    return int(math.floor(math.log2(height / 2 / INNER)))


# ---------------------------------------------------------------- resampling

def build_mips(img: np.ndarray, strip: int = 256) -> list[np.ndarray]:
    """Box-filtered pyramid of an equirectangular (H, W, C) picture (uint8, or float32 for heights), built in
    row strips. Level k pixel (j, i) averages source rows/columns [2^k j, 2^k (j+1)) (an odd width wraps
    round, an odd height repeats the last row). uint8 levels round half up; float levels are exact means."""
    mips = [img]
    integer = img.dtype == np.uint8
    while mips[-1].shape[0] > 2 and len(mips) < 20:
        a = mips[-1]
        h, w, ch = a.shape
        h2, w2 = (h + 1) // 2, (w + 1) // 2
        out = np.empty((h2, w2, ch), a.dtype)
        for r0 in range(0, h2, strip):
            r1 = min(h2, r0 + strip)
            rows = a[2 * r0:2 * r1]
            if rows.shape[0] % 2:
                rows = np.concatenate([rows, rows[-1:]], 0)
            if w % 2:
                rows = np.concatenate([rows, rows[:, :1]], 1)
            if integer:
                s = rows.reshape(r1 - r0, 2, w2, 2, ch).sum((1, 3), dtype=np.uint16)
                out[r0:r1] = (s + 2) // 4
            else:
                out[r0:r1] = rows.reshape(r1 - r0, 2, w2, 2, ch).mean((1, 3), dtype=np.float64)
        mips.append(out)
    return mips


def _bilinear(m: np.ndarray, xk: np.ndarray, yk: np.ndarray) -> np.ndarray:
    h, w = m.shape[:2]
    x0 = np.floor(xk)
    y0 = np.floor(yk)
    fx = (xk - x0).astype(np.float32)[:, None]
    fy = (yk - y0).astype(np.float32)[:, None]
    x0 = x0.astype(np.int64) % w
    x1 = (x0 + 1) % w
    y0i = np.clip(y0.astype(np.int64), 0, h - 1)
    y1i = np.clip(y0.astype(np.int64) + 1, 0, h - 1)
    top = m[y0i, x0] * (1 - fx) + m[y0i, x1] * fx
    bot = m[y1i, x0] * (1 - fx) + m[y1i, x1] * fx
    return top * (1 - fy) + bot * fy


def _xy(face: int, a, b, w: int, h: int) -> tuple[np.ndarray, np.ndarray]:
    """Source pixel coordinates (column, row; 0 = centre of the first pixel) of face points."""
    lon, lat = dir_to_lonlat(face_dir(face, a, b))
    return (lon / 360 + 0.5) * w - 0.5, (0.5 - lat / 180) * h - 0.5


def render_face(mips: list[np.ndarray], face: int, n: int, strip: int = 64) -> np.ndarray:
    """One face, n x n px, area-averaged from the equirectangular pyramid, in row strips. Keeps the pyramid's
    channel count and type (uint8 rounded and clipped; float32 as averaged)."""
    h, w, ch = mips[0].shape
    integer = mips[0].dtype == np.uint8
    out = np.empty((n, n, ch), mips[0].dtype)
    edges = np.arange(n + 1) * (2 / n) - 1                      # pixel edges in a, and in -b
    centres = (np.arange(n) + 0.5) * (2 / n) - 1
    kmax = len(mips) - 1
    for j0 in range(0, n, strip):
        j1 = min(n, j0 + strip)
        xc, yc = _xy(face, centres[None, :], -centres[j0:j1, None], w, h)
        xe, ye = _xy(face, edges[None, :], -edges[j0:j1 + 1, None], w, h)
        corners_x = [xe[:-1, :-1], xe[:-1, 1:], xe[1:, :-1], xe[1:, 1:]]
        corners_y = [ye[:-1, :-1], ye[:-1, 1:], ye[1:, :-1], ye[1:, 1:]]
        dx = [(cx - xc + w / 2) % w - w / 2 for cx in corners_x]   # unwrapped about the centre
        xmin = np.minimum.reduce(dx + [np.zeros_like(xc)])
        xmax = np.maximum.reduce(dx + [np.zeros_like(xc)])
        ymin = np.clip(np.minimum.reduce(corners_y + [yc]), -0.5, h - 0.5)
        ymax = np.clip(np.maximum.reduce(corners_y + [yc]), -0.5, h - 0.5)
        ex = np.minimum(xmax - xmin, w).ravel()
        ey = np.maximum(ymax - ymin, 1e-6).ravel()
        cx = (xc + (xmax + xmin) / 2).ravel()
        cy = ((ymax + ymin) / 2).ravel()
        # pyramid level k: 2 samples span the latitude extent; 2..MAX_LON_SAMPLES the longitude extent (near a
        # pole a pixel spans many source columns but few rows: more samples, not a coarser level, so the
        # latitude is not blurred there; only a footprint wider than that raises k)
        k = np.maximum(0, np.ceil(np.log2(np.maximum(ey / 2, 1)))).astype(int)
        k = np.maximum(k, np.ceil(np.log2(np.maximum(ex / MAX_LON_SAMPLES, 1))).astype(int))
        k = np.minimum(k, kmax)
        rx = ex / np.exp2(k)
        sx = np.clip(np.exp2(np.ceil(np.log2(np.maximum(rx, 2)))), 2, MAX_LON_SAMPLES).astype(int)
        acc = np.zeros((cx.size, ch), np.float64 if not integer else np.float32)
        key = k * (2 * MAX_LON_SAMPLES) + sx
        for g in np.unique(key):
            idx = np.nonzero(key == g)[0]
            kk, nx = int(g // (2 * MAX_LON_SAMPLES)), int(g % (2 * MAX_LON_SAMPLES))
            m, scale = mips[kk], 2.0 ** kk
            gx, gy, gex, gey = cx[idx], cy[idx], ex[idx], ey[idx]
            part = np.zeros((idx.size, ch), acc.dtype)
            for iy in range(2):
                ys = gy + ((iy + 0.5) / 2 - 0.5) * gey
                for ix in range(nx):
                    xs = gx + ((ix + 0.5) / nx - 0.5) * gex
                    part += _bilinear(m, (xs + 0.5) / scale - 0.5, (ys + 0.5) / scale - 0.5)
            acc[idx] = part / (2 * nx)
        if integer:
            out[j0:j1] = np.clip(np.rint(acc), 0, 255).astype(np.uint8).reshape(j1 - j0, n, ch)
        else:
            out[j0:j1] = acc.astype(out.dtype).reshape(j1 - j0, n, ch)
    return out


def halve(face: np.ndarray) -> np.ndarray:
    """2 x 2 box average of an (n, n, C) face: uint8 rounded half up, float an exact mean."""
    n, ch = face.shape[0] // 2, face.shape[2]
    if face.dtype != np.uint8:
        return face.reshape(n, 2, n, 2, ch).mean((1, 3), dtype=np.float64).astype(face.dtype)
    s = face.reshape(n, 2, n, 2, ch).sum((1, 3), dtype=np.uint16)
    return ((s + 2) // 4).astype(np.uint8)


# ---------------------------------------------------------------- borders and tiles

def neighbour_maps(n: int) -> dict:
    """For each (face, side) with side in left/right/top/bottom: (neighbour face, rows, cols) of the
    neighbour's edge pixels that the side's border copies, in the side's own order (top to bottom for
    left/right, left to right for top/bottom). Found from the geometry: the point on the shared cube edge
    level with each border pixel, projected onto the neighbour face."""
    t = (np.arange(n) + 0.5) * (2 / n) - 1
    maps = {}
    for f in range(6):
        c, r, u = FACES[f]
        for side, d, nc in (("left", c - r + np.tan(np.pi / 4 * -t)[:, None] * u, -r),
                            ("right", c + r + np.tan(np.pi / 4 * -t)[:, None] * u, r),
                            ("top", c + u + np.tan(np.pi / 4 * t)[:, None] * r, u),
                            ("bottom", c - u + np.tan(np.pi / 4 * t)[:, None] * r, -u)):
            g = int(np.nonzero(np.all(FACES[:, 0] == nc, axis=1))[0][0])
            cg, rg, ug = FACES[g]
            a = 4 / np.pi * np.arctan2(d @ rg, d @ cg)
            b = 4 / np.pi * np.arctan2(d @ ug, d @ cg)
            cols = np.clip(np.rint((a + 1) / 2 * n - 0.5), 0, n - 1).astype(int)
            rows = np.clip(np.rint((1 - b) / 2 * n - 0.5), 0, n - 1).astype(int)
            maps[f, side] = (g, rows, cols)
    return maps


def pad_faces(faces: list[np.ndarray]) -> list[np.ndarray]:
    """Each face with a 1 px border: the neighbouring faces' edge pixels; the four corner border pixels
    repeat the face's own corner pixel. Any (n, n, C) array type (pictures, heights, directions)."""
    n = faces[0].shape[0]
    maps = neighbour_maps(n)
    padded = []
    for f, face in enumerate(faces):
        p = np.empty((n + 2, n + 2) + face.shape[2:], face.dtype)
        p[1:-1, 1:-1] = face
        for side, (g, rows, cols) in ((s, maps[f, s]) for s in ("left", "right", "top", "bottom")):
            px = faces[g][rows, cols]
            if side == "left":
                p[1:-1, 0] = px
            elif side == "right":
                p[1:-1, -1] = px
            elif side == "top":
                p[0, 1:-1] = px
            else:
                p[-1, 1:-1] = px
        p[0, 0], p[0, -1], p[-1, 0], p[-1, -1] = face[0, 0], face[0, -1], face[-1, 0], face[-1, -1]
        padded.append(p)
    return padded


def cut(padded: np.ndarray):
    """(y, x, 256 x 256 tile) of one padded face: tile (x, y) is padded rows/cols [254 y, 254 y + 256)."""
    tiles = (padded.shape[0] - 2) // INNER
    for y in range(tiles):
        for x in range(tiles):
            yield y, x, padded[INNER * y:INNER * y + TILE, INNER * x:INNER * x + TILE]


def jpeg(tile: np.ndarray) -> bytes:
    from PIL import Image  # noqa: PLC0415
    buf = io.BytesIO()
    Image.fromarray(tile).save(buf, "JPEG", quality=JPEG_QUALITY, optimize=True)
    return buf.getvalue()


def bitmap(bits: list[bool]) -> str:
    """Presence bitmap: bit k is byte k >> 3, bit k & 7 (least significant first); base64."""
    raw = bytearray((len(bits) + 7) // 8)
    for k, on in enumerate(bits):
        if on:
            raw[k >> 3] |= 1 << (k & 7)
    return base64.b64encode(bytes(raw)).decode("ascii")


def read_bitmap(text: str, count: int) -> list[bool]:
    raw = base64.b64decode(text)
    return [bool(raw[k >> 3] >> (k & 7) & 1) for k in range(count)]


def tile_paths(index: dict, channel: str = "color") -> list[str]:
    """Every file the index says exists, relative to the body folder (bit order: face, then y, then x)."""
    out = []
    ch = index["channels"][channel]
    for level in ch["levels"]:
        t = 1 << level
        bits = read_bitmap(ch["presence"][str(level)], 6 * t * t)
        for k, on in enumerate(bits):
            if on:
                f, rest = divmod(k, t * t)
                y, x = divmod(rest, t)
                out.append(f"{channel}/{level}/{f}/{y}_{x}.{ch['extension']}")
    return out


def contact_sheet(faces: list[np.ndarray]):
    from PIL import Image  # noqa: PLC0415
    n = faces[0].shape[0]
    sheet = np.full((3 * n, 4 * n, 3), 40, np.uint8)
    for f, (row, col) in CROSS.items():
        sheet[row * n:(row + 1) * n, col * n:(col + 1) * n] = faces[f]
    return Image.fromarray(sheet)


# ---------------------------------------------------------------- the build

def tile_body(img: np.ndarray, body: str, out: Path, *, max_level: int | None, source: dict,
              log=print) -> dict:
    """Cut one equirectangular uint8 (H, W, 3) picture into out/<body>/; returns the index."""
    h, w = img.shape[:2]
    auto = top_level(w, h)
    top = auto if max_level is None else max(0, min(auto, max_level))
    log(f"{body}: source {w} x {h}; finest level the source supports {auto}"
        f" ({face_px(auto)} px a face); building levels 0..{top}")
    mips = build_mips(img)
    faces = [render_face(mips, f, face_px(top)) for f in range(6)]
    del mips
    root = out / body
    levels = {}
    contact_written = False
    for level in range(top, -1, -1):
        if level < top:
            faces = [halve(f) for f in faces]
        if level == min(CONTACT_LEVEL, top) and not contact_written:
            contact_sheet(faces).save(out / f"{body}_contact.png", optimize=True)
            contact_written = True
        t = 1 << level
        bits = [False] * (6 * t * t)
        count = size = 0
        for f, p in enumerate(pad_faces(faces)):
            d = root / "color" / str(level) / str(f)
            d.mkdir(parents=True, exist_ok=True)
            for y, x, tile in cut(p):
                data = jpeg(np.ascontiguousarray(tile))
                (d / f"{y}_{x}.jpg").write_bytes(data)
                bits[f * t * t + y * t + x] = True
                count += 1
                size += len(data)
        levels[level] = {"bits": bitmap(bits), "tiles": count, "bytes": size}
        log(f"  level {level}: {face_px(level)} px a face, {count} tiles, {size:,} bytes")
    total_t = sum(v["tiles"] for v in levels.values())
    total_b = sum(v["bytes"] for v in levels.values())
    log(f"  total: {total_t} tiles, {total_b:,} bytes")
    order = sorted(levels)
    index = {
        "format": "tiles1",
        "body": body,
        "frame": FRAMES.get(body, "body-fixed: +X lon 0 lat 0, +Y lon 90 E, +Z north pole"),
        "projection": "cube-equal-angle",
        "faces": list(FACE_NAMES),
        "tile_px": TILE,
        "border_px": 1,
        "face_px_level0": INNER,
        "source_level_max": auto,
        "simulated": False,
        "source": source,
        "channels": {
            "color": {
                "extension": "jpg",
                "media_type": "image/jpeg",
                "quality": JPEG_QUALITY,
                "colour_space": "sRGB",
                "levels": order,
                "presence": {str(k): levels[k]["bits"] for k in order},
                "tiles": {str(k): levels[k]["tiles"] for k in order},
                "bytes": {str(k): levels[k]["bytes"] for k in order},
                "simulated_fraction": None,
            },
        },
    }
    root.mkdir(parents=True, exist_ok=True)
    (root / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return index


def fragment(out: Path, body: str, *, log=print) -> Path | None:
    """Write out/manifest-bodytiles-<body>.json for the finished folder out/bodytiles/<body>/ (FORMATS.md 6),
    and the tiles' digest into its index.json. None (and why, in the log) when it cannot be published."""
    from tools.universe import contract, tiles1  # noqa: PLC0415
    layer = body + tiles1.LAYER_SUFFIX
    folder = out / "bodytiles" / body
    index = json.loads((folder / "index.json").read_text(encoding="utf-8"))
    digest, _ = tiles1.tree_digest(folder)
    index["tiles_sha256"] = digest              # a changed tile always changes the index (sw.js compares it)
    (folder / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    if layer not in contract.LAYERS:
        log(f"{body}: no layer {layer} in contract.LAYERS; no manifest fragment (not publishable)")
        return None
    credits, credit_ids, licences, accuracy = {}, [], [], []
    test_licences = (tiles1.TEST_LICENSE, "test heights")
    # Every source of every channel: color's is the index's own; aux has one; earthx one per role (lights, water).
    named = []
    for channel, ch in index["channels"].items():
        if channel == "color":
            named.append((channel, "", index["source"]))
        elif "sources" in ch:
            named += [(channel, role, src) for role, src in (ch["sources"] or {}).items()]
        else:
            named.append((channel, "", ch.get("source")))
    for channel, role, src in named:
        src = src or {}
        if src.get("license") in test_licences or not src.get("credit_id"):
            if src.get("license") not in test_licences:
                log(f"{body}: channel {channel}{f' {role}' if role else ''} has no credit; no manifest fragment "
                    "(not publishable)")
                return None
            cid = "test_picture"
            credits[cid] = {"short": "Test picture",
                            "text": "A local picture given with --from-file: a test, not a source.",
                            "url": None, "license": tiles1.TEST_LICENSE}
            licence = tiles1.TEST_LICENSE
        else:
            if not src.get("license") or src.get("pinned") is False:
                log(f"{body}: channel {channel}{f' {role}' if role else ''} has no pinned source with a licence; no manifest fragment "
                    "(not publishable)")
                return None
            cid = src["credit_id"]
            credits[cid] = {**src["credit"], "url": src["credit"].get("url") or src.get("url"),
                            "license": src["credit"].get("license") or src["license"]}
            licence = src["license"]
        if cid not in credit_ids:
            credit_ids.append(cid)
        if licence not in licences:
            licences.append(licence)
        if src.get("accuracy"):
            label = {"color": "", "aux": "Relief: ", "earthx": f"{role.capitalize()}: "}.get(channel, f"{channel}: ")
            if label + src["accuracy"] not in accuracy:
                accuracy.append(label + src["accuracy"])
    entry = tiles1.describe(folder, {"layer": layer, "license": "; ".join(licences), "credit_ids": credit_ids})
    frag = {
        "credits": credits,
        "accuracy": {layer: " ".join(accuracy) or "A local test picture cut into tiles: not a map."},
        "tiles": {layer: {**{k: entry[k] for k in ("format", "body", "count", "tile_bytes", "tiles_sha256",
                                                    "simulated", "license", "credit_ids")},
                          "dir": f"bodytiles/{body}", "index": "index.json", "index_bytes": entry["bytes"],
                          "index_sha256": entry["sha256"]}},
    }
    path = out / f"manifest-bodytiles-{body}.json"
    path.write_text(json.dumps(frag, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    log(f"{body}: manifest fragment {path.name} ({layer}: {entry['count']} tiles, {entry['tile_bytes']:,} bytes)")
    return path


def load_picture(data: bytes) -> np.ndarray:
    from PIL import Image  # noqa: PLC0415
    Image.MAX_IMAGE_PIXELS = 400_000_000   # the Moon original is 27,360 x 13,680: a known file, pinned by sha1
    with Image.open(io.BytesIO(data)) as im:
        rgb = im if im.mode == "RGB" else im.convert("RGB")
        arr = np.asarray(rgb)
    return arr


def fetch_chosen(layer: str, report) -> tuple[bytes, dict]:
    """The pinned original of a globes.py layer, through globes.py's Commons calls and pins, cached on disk."""
    from tools.universe.builders import globes  # noqa: PLC0415
    from tools.universe.builders.nearby import adapter, net  # noqa: PLC0415
    c = globes.CHOSEN[layer]
    ii = globes.file_info([c["title"]])[0]["imageinfo"][0]
    licence = globes.plain(ii.get("extmetadata", {}).get("LicenseShortName", {}).get("value", ""))
    report.check(f"{layer}: Commons still states the licence", licence == c["commons_licence"], licence)
    data, was_cached = net.cached(adapter.cache_dir(), f"commons:{c['title']}:{c['sha1']}", ".bin",
                                  lambda: net.fetch(ii["url"], timeout=600.0, retries=3,
                                                    max_bytes=c["max_source_bytes"]))
    sha1 = hashlib.sha1(data).hexdigest()
    report.check(f"{layer}: the pinned original", sha1 == c["sha1"],
                 f"sha1 {sha1}, {len(data):,} bytes{' (cached)' if was_cached else ''}")
    report.gate()
    source = {"title": c["title"], "url": ii["descriptionurl"], "sha1": sha1, "bytes": len(data),
              "license": c["license"], "credit_id": c["credit_id"], "credit": c["credit"],
              "accuracy": c["accuracy"]}
    return data, source


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--body", choices=["earth", "moon", "all"], default="all")
    parser.add_argument("--max-level", type=int, default=None, help="cap the finest level (default: the source's)")
    parser.add_argument("--from-file", type=Path, help="tile a local equirectangular picture instead (no network)")
    parser.add_argument("--name", default="test", help="body name for --from-file")
    parser.add_argument("--log-images", action="store_true",
                        help="also print each contact sheet (faces 256 px, JPEG) base64 in the log")
    parser.add_argument("--aux", action="store_true",
                        help="also build the aux channel (relief) for a body with an elevation source (bodyrelief.py)")
    parser.add_argument("--aux-max-level", type=int, default=None, help="cap the finest aux level")
    parser.add_argument("--elevation-sha1", default=None,
                        help="the elevation product's sha1, read from a probe, until it is pinned in bodyrelief.py")
    parser.add_argument("--heights-from-file", type=Path,
                        help="with --from-file: a .npy equirectangular height raster (metres, lon -180..180) for aux")
    parser.add_argument("--radius-m", type=float, default=None, help="with --heights-from-file: the body radius")
    parser.add_argument("--earthx", action="store_true",
                        help="also build Earth's earthx channel (night lights, water, simulated mask; bodyearthx.py)")
    parser.add_argument("--earthx-max-level", type=int, default=None, help="cap the finest earthx level")
    parser.add_argument("--lights-title", default=None,
                        help="the night-lights Commons file (underscores for spaces), until pinned in bodyearthx.py")
    parser.add_argument("--lights-sha1", default=None, help="its Commons sha1, read from a probe, until pinned")
    parser.add_argument("--lights-floor", type=float, default=None,
                        help="linear floor taken off the lights picture (default: bodyearthx.LIGHTS_FLOOR)")
    parser.add_argument("--lights-from-file", type=Path, help="with --from-file: a local night-lights picture")
    parser.add_argument("--water-from-file", type=Path,
                        help="with --from-file: a local water mask (white = water); default: derived from the colour")
    parser.add_argument("--simulated-from-file", type=Path,
                        help="with --from-file: a local mask of simulated lights and water (white = simulated)")
    args = parser.parse_args(argv)
    from tools.universe.builders.nearby import adapter  # noqa: PLC0415
    from tools.universe.builders.nearby.report import Report  # noqa: PLC0415
    top = adapter.out_dir()
    out = top / "bodytiles"
    out.mkdir(parents=True, exist_ok=True)
    jobs = []
    if args.from_file:
        data = args.from_file.read_bytes()
        jobs.append((args.name, lambda d=data: (d, {"title": args.from_file.name, "sha256": hashlib.sha256(d).hexdigest(),
                                                     "bytes": len(d), "license": "test picture", "credit_id": None})))
    else:
        for body in (["earth", "moon"] if args.body == "all" else [args.body]):
            jobs.append((body, lambda b=body: fetch_chosen(BODIES[b], Report(f"bodytiles {b}"))))
    for body, get in jobs:
        data, source = get()
        img = load_picture(data)
        del data
        source["size"] = f"{img.shape[1]} x {img.shape[0]}"
        if (out / body).exists():
            shutil.rmtree(out / body)           # no tile of an earlier run may stay beside this one's
        tile_body(img, body, out, max_level=args.max_level, source=source)
        sheets = [f"{body}_contact.png"]
        if args.earthx:
            if body != "earth":
                parser.error("--earthx is Earth's channel: use it with --body earth (or --from-file --name earth)")
            if args.from_file and not args.lights_from_file:
                parser.error("--earthx with --from-file needs --lights-from-file")
            earthx(args, img, source, out, Report)
            sheets.append(f"{body}_earthx_contact.png")
        del img
        if args.aux:
            from tools.universe.builders import bodyrelief  # noqa: PLC0415
            if args.from_file:
                if not args.heights_from_file or not args.radius_m:
                    parser.error("--aux with --from-file needs --heights-from-file and --radius-m")
                heights = np.load(args.heights_from_file).astype(np.float32)
                heights = heights[:, :, None] if heights.ndim == 2 else heights
                hsrc = {"title": args.heights_from_file.name, "license": "test heights", "credit_id": None}
                radius = args.radius_m
            elif body in bodyrelief.ELEVATION:
                heights, hsrc = bodyrelief.fetch_elevation(body, Report(f"bodyrelief {body}"), sha1=args.elevation_sha1)
                radius = bodyrelief.RADIUS_M[body]
            else:
                print(f"{body}: no elevation source; no aux channel")
                heights = None
            if heights is not None:
                bodyrelief.tile_aux(heights, body, out, radius_m=radius, source=hsrc, max_level=args.aux_max_level)
                del heights
                sheets.append(f"{body}_aux_contact.png")
        fragment(top, body)
        if args.log_images:
            from PIL import Image  # noqa: PLC0415
            from tools.universe.builders import globes  # noqa: PLC0415
            for sheet in sheets:
                with Image.open(out / sheet) as im:
                    small = im.convert("RGB").resize((1024, 768), Image.Resampling.BOX)
                buf = io.BytesIO()
                small.save(buf, "JPEG", quality=85)
                globes.log_base64(sheet.replace(".png", ".jpg"), buf.getvalue())
    return 0


def earthx(args, colour: np.ndarray, colour_source: dict, out: Path, report_cls) -> dict:
    """Earth's earthx channel (bodyearthx.py): lights from the pinned source (or --lights-title/--lights-sha1, or
    --lights-from-file); water from --water-from-file, else derived from the colour picture by
    bodyearthx.WATER_RULE and flagged derived (no land/water product is pinned yet)."""
    from tools.universe.builders import bodyearthx as bx  # noqa: PLC0415
    if args.from_file:
        data = args.lights_from_file.read_bytes()
        lights_rgb = load_picture(data)
        lsrc = {"title": args.lights_from_file.name, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data),
                "size": f"{lights_rgb.shape[1]} x {lights_rgb.shape[0]}", "date": "test", "license": "test picture",
                "credit_id": None, "accuracy": "A local test picture: not night lights."}
    else:
        title = args.lights_title.replace("_", " ") if args.lights_title else None
        lights_rgb, lsrc = bx.fetch_lights(report_cls("bodyearthx lights"), title=title, sha1=args.lights_sha1)
    floor = args.lights_floor if args.lights_floor is not None else bx.LIGHTS_FLOOR
    lights, linfo = bx.lights_field(lights_rgb, floor)
    del lights_rgb
    if args.from_file and args.water_from_file:
        data = args.water_from_file.read_bytes()
        water = bx.water_from_mask(load_picture(data), "white")
        wsrc = {"title": args.water_from_file.name, "sha256": hashlib.sha256(data).hexdigest(), "license": "test picture",
                "credit_id": None, "derived": False}
        winfo = {"derived": False, "rule": "a local mask: white is water"}
    elif bx.pinned(bx.WATER) and not args.from_file:
        raise SystemExit("bodyearthx.WATER is pinned but no reader for it is written yet: read the probe, add it")
    else:
        water = bx.water_from_colour(colour)
        keep = ("title", "url", "sha1", "sha256", "bytes", "size", "license", "credit_id", "credit")
        wsrc = {**{k: colour_source[k] for k in keep if colour_source.get(k) is not None}, "derived": True,
                "rule": bx.WATER_RULE,
                "accuracy": "Water derived from the colour map by a stated rule (its blue pixels), not a measured "
                            "mask: shallow seas, lakes and coasts are approximate."}
        winfo = {"derived": True, "rule": bx.WATER_RULE}
    winfo["fraction_of_surface"] = round(bx.area_fraction(water), 4)
    print(f"earth earthx: water {100 * winfo['fraction_of_surface']:.1f}% of the surface"
          f"{' (derived from the colour)' if winfo['derived'] else ''}")
    sim = None
    if args.from_file and args.simulated_from_file:
        sim = bx.water_from_mask(load_picture(args.simulated_from_file.read_bytes()), "white")
    return bx.tile_earthx(lights, water, "earth", out, sources={"lights": lsrc, "water": wsrc}, lights_info=linfo,
                          water_info=winfo, sim_img=sim, max_level=args.earthx_max_level)


if __name__ == "__main__":
    sys.exit(main())
