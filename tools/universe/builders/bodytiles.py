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
  python tools/universe/builders/bodytiles.py --body earth --clouds     # + clouds (bodyclouds.py; GIBS, derived)
  python tools/universe/builders/bodytiles.py --body earth --earthx --clouds --clouds-date 2025-06-21   # until pinned
  python tools/universe/builders/bodytiles.py --from-file pic.png --name test   # a local equirectangular picture

Planet maps (PLANET_MAPS, BODIES-PLAN items 11 and 12: mercury, venus (radar), venusclouds, mars, jupiter, saturn,
uranus, neptune, pluto; sun listed for the probe only): candidates on Commons, each pinned by a person from a probe
(sha1, longitude and latitude conventions); per-body level cap and byte budget; holes (black or a stated fill)
measured and reported as "unimaged: N%", never painted. See the PLANET MAPS section.
  python tools/universe/builders/bodytiles.py --probe --body all            # every candidate and search (network)
  python tools/universe/builders/bodytiles.py --body mars                   # needs a pinned candidate
  python tools/universe/builders/bodytiles.py --body mars --sha1 HEX --pick 0
      --longitude east_centre_0 --latitude planetocentric                 # until pinned (not publishable)
  python tools/universe/builders/bodytiles.py --from-file map.png --name pluto --fill 128,128,128
  python tools/universe/builders/bodytiles.py --body venus --trial --sha1 HEX --pick 0   # centre sheets, no tiles
  python tools/universe/builders/bodytiles.py --body venus --sha1 HEX --pick 0 --longitude east_centre_60.5
      --latitude planetocentric       # a map centred anywhere: east_centre_<degrees> / west_centre_<degrees>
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
    "venusclouds": "Venus body-fixed (IAU) axes; the cloud tops super-rotate, so their longitudes hold only for "
                   "the source's moment",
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


def _xy(face: int, a, b, w: int, h: int, lon0: float = 0.0) -> tuple[np.ndarray, np.ndarray]:
    """Source pixel coordinates (column, row; 0 = centre of the first pixel) of face points. lon0: the longitude
    (east, degrees) at the picture's centre; 0 (the app's convention) leaves every coordinate exactly as it was."""
    lon, lat = dir_to_lonlat(face_dir(face, a, b))
    if lon0:
        lon = lon - lon0
    return (lon / 360 + 0.5) * w - 0.5, (0.5 - lat / 180) * h - 0.5


def render_face(mips: list[np.ndarray], face: int, n: int, strip: int = 64, lon0: float = 0.0) -> np.ndarray:
    """One face, n x n px, area-averaged from the equirectangular pyramid, in row strips. Keeps the pyramid's
    channel count and type (uint8 rounded and clipped; float32 as averaged). lon0: the east longitude at the
    picture's centre (app_longitude's remainder of a centre that is not a whole number of columns; default 0)."""
    h, w, ch = mips[0].shape
    integer = mips[0].dtype == np.uint8
    out = np.empty((n, n, ch), mips[0].dtype)
    edges = np.arange(n + 1) * (2 / n) - 1                      # pixel edges in a, and in -b
    centres = (np.arange(n) + 0.5) * (2 / n) - 1
    kmax = len(mips) - 1
    for j0 in range(0, n, strip):
        j1 = min(n, j0 + strip)
        xc, yc = _xy(face, centres[None, :], -centres[j0:j1, None], w, h, lon0)
        xe, ye = _xy(face, edges[None, :], -edges[j0:j1 + 1, None], w, h, lon0)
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
              log=print, nodata: np.ndarray | None = None, coverage: dict | None = None, lon0: float = 0.0) -> dict:
    """Cut one equirectangular uint8 (H, W, 3) picture into out/<body>/; returns the index. nodata: an
    optional uint8 (H, W, 1) mask, 255 where the source has no data (unimaged_mask); the colour is cut as it
    is (nothing painted) and channel color gets `unimaged_fraction`, per tile, like `simulated_fraction`.
    coverage: written as the index's `coverage` (what the source covers, and the unimaged share). lon0: the east
    longitude at the picture's (and the mask's) centre, degrees (app_longitude; 0: the app's convention)."""
    h, w = img.shape[:2]
    auto = top_level(w, h)
    top = auto if max_level is None else max(0, min(auto, max_level))
    log(f"{body}: source {w} x {h}; finest level the source supports {auto}"
        f" ({face_px(auto)} px a face); building levels 0..{top}")
    mips = build_mips(img)
    faces = [render_face(mips, f, face_px(top), lon0=lon0) for f in range(6)]
    del mips
    holes = None
    if nodata is not None:
        hm = build_mips(nodata)
        holes = [render_face(hm, f, face_px(top), lon0=lon0) for f in range(6)]
        del hm
    unimaged = {}
    root = out / body
    levels = {}
    contact_written = False
    for level in range(top, -1, -1):
        if level < top:
            faces = [halve(f) for f in faces]
            holes = [halve(f) for f in holes] if holes is not None else None
        if holes is not None:
            t = 1 << level
            frac = np.zeros(6 * t * t, np.uint8)
            for f, hf in enumerate(holes):
                per = hf[..., 0].reshape(t, INNER, t, INNER).mean((1, 3))      # [y, x], 0..255
                frac[f * t * t:(f + 1) * t * t] = np.clip(np.rint(per), 0, 255).astype(np.uint8).ravel()
            unimaged[level] = frac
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
    if holes is not None:
        index["channels"]["color"]["unimaged_fraction"] = (
            {str(k): base64.b64encode(unimaged[k].tobytes()).decode("ascii") for k in order}
            if any(int(v.max()) > 0 for v in unimaged.values()) else None)
    if coverage is not None:
        index["coverage"] = coverage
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
            label = {"color": "", "aux": "Relief: ", "earthx": f"{role.capitalize()}: ", "clouds": "Clouds: "}.get(channel, f"{channel}: ")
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


# ---------------------------------------------------------------- planet maps (BODIES-PLAN items 11 and 12)
#
# Mercury, Venus (radar surface; cloud tops as the separate folder `venusclouds`), Mars, Jupiter, Saturn, Uranus,
# Neptune, Pluto and the Sun: global equirectangular maps from NASA/USGS/JPL missions, taken from Wikimedia Commons
# (NASA hosts are unreachable from runners). EVERY title below is a guess until a probe shows it (`--probe`), and
# every sha1, longitude and latitude convention is "to verify": a person reads a probe and pins one candidate per
# body by filling in its sha1 (40 hex), "longitude" (a globes.LONGITUDES key) and "latitude" ("planetocentric" or
# "planetographic"). Until then a body is refused, unless --sha1 is given (then index.json says "pinned": false
# and the body gets no manifest fragment: not publishable, as Earth's lights given on the command line).
# Never listed: Bjorn Jonsson's maps and any other artist's map (not free). A source's unimaged areas (black, or a
# stated flat fill colour) are measured and reported ("unimaged: N%" in the log, `coverage` in index.json, per tile
# `unimaged_fraction`), never painted here.
#
# Budget (universe/ is capped at about 300 MB; it held ~178 MB on 5 Dec 2026, so ~100 MB for these): level 4
# (2,046 tiles, ~20-25 MB at the Moon's density) for Mercury and Mars, level 3 (510 tiles, ~4-8 MB) for the rest;
# a body over its byte budget is cut again one level lower. Sum of the budgets: 2 x 25 + 7 x 6 = 92 MB (Mercury,
# Mars; Venus, Venus's clouds, Jupiter, Saturn, Uranus, Neptune, Pluto; the Sun is never cut from a disc).

MAP_LICENSE = ("U.S. Government work (NASA/JPL/USGS); public domain, credit requested. Wikimedia Commons states "
               "'Public domain' (checked per file by the build)")
MAP_COMMONS_LICENCE = "Public domain"
TO_VERIFY = "to verify"
LATITUDES = ("planetocentric", "planetographic")
NODATA_BLACK = 6        # a pixel is unimaged black when its brightest channel is <= this (JPEG noise above 0)
NODATA_FILL_TOL = 3     # a pixel matches a stated flat fill colour within this, per channel
NODATA_BLOCK = 8        # ... and only inside an 8 x 8 block that is at least 90% such pixels (not a dark crater)
REFUSALS = ("HTTP 403", "HTTP 429", "HTTP 503")
BUDGET_L4 = 25_000_000
BUDGET_L3 = 6_000_000


def _cand(title: str, *, coverage: str, longitude: str = TO_VERIFY, latitude: str = TO_VERIFY, note: str = "") -> dict:
    """One candidate file: the title is a guess until the probe finds it; sha1 and conventions are to verify."""
    return {"title": title, "sha1": TO_VERIFY, "licence_expected": MAP_COMMONS_LICENCE, "longitude": longitude,
            "latitude": latitude, "coverage": coverage, "note": note, "max_source_bytes": 400_000_000}


def _credit(short: str, text: str) -> dict:
    return {"short": short, "text": text, "url": None}    # url None: the build writes the Commons page it read


PLANET_MAPS: dict[str, dict] = {
    "mercury": {
        "max_level": 4, "budget_bytes": BUDGET_L4, "radii_km": (2440.53, 2438.26), "build": True,
        "credit_id": "nasa_messenger_mdis",
        "credit": _credit("NASA/JHUAPL/CIW (MESSENGER)", "Mercury: NASA/Johns Hopkins University Applied Physics "
                          "Laboratory/Carnegie Institution of Washington, MESSENGER MDIS global mosaic, via "
                          "Wikimedia Commons."),
        "accuracy": "A global mosaic from MESSENGER's cameras (2011-2015). Not what an eye would see: the 1000, 750 "
                    "and 430 nm filters are shown as red, green and blue.",
        "candidates": [
            # PINNED 5 Dec 2026: probe run 47516747906 (11520 x 5760, public domain, source USGS Astrogeology);
            # trial run 47520631316: Kuiper's rays at about 31 W 11 S and Debussy's at about 12 E 33 S on the
            # contact sheet, so east-positive centred on 0. Colour: 1000, 750 and 430 nm as red, green, blue.
            {**_cand("File:Mercury MESSENGER MDIS Basemap MD3Color Mosaic Global 32ppd.jpg",
                     coverage="global (MESSENGER orbital mapping)", longitude="east_centre_0",
                     latitude="planetocentric"), "sha1": "34249edb0730b05b6d8b6629e766523790dcdf01"},
            _cand("File:Mercury MESSENGER MDIS Basemap Enhanced Color Global Mosaic.jpg",
                  coverage="global (MESSENGER orbital mapping); poles to verify",
                  note="USGS Astrogeology product; east-positive planetocentric per USGS, centre to verify"),
            _cand("File:Mercury global map MESSENGER.jpg", coverage="global; to verify"),
            _cand("File:Mercury MDIS global mosaic.jpg", coverage="global; to verify"),
        ],
        "searches": ["Mercury MESSENGER global mosaic", "Mercury MDIS basemap equirectangular",
                     "Mercury global map MESSENGER", "Mercury enhanced color mosaic MESSENGER"],
    },
    "venus": {
        # The SURFACE, by radar: the card says radar (the app shows it only when asked: its "Surface (radar)" switch;
        # by default Venus is its computed cloud deck). The clouds (what an eye sees) would be the folder venusclouds.
        # Budget: at most 5 MB (universe/ is near its cap). The candidate (5120 x 2560) supports level 2 at most
        # (254 * 4 = 1016 px a face <= 2560 / 2): 126 tiles, about 2-4 MB of grey JPEG at quality 85, TO MEASURE on
        # the build's log ("venus: ... total"); over 5 MB it is cut again at level 1.
        "max_level": 3, "budget_bytes": 5_000_000, "radii_km": (6051.8, 6051.8), "build": True, "label": "radar",
        "credit_id": "nasa_magellan_sar",
        "credit": _credit("NASA/JPL (Magellan radar)", "Venus surface: NASA/JPL, Magellan synthetic aperture radar "
                          "global mosaic (radar brightness, not colour), via Wikimedia Commons."),
        "accuracy": "Radar brightness from Magellan (1990-1994), not visible colour and not what an eye would see: "
                    "Venus's surface cannot be seen through its clouds. Orange as the source tints it: a false colour (bright: rough "
                    "or steep ground). The map's centre longitude is read from landmarks, good to a degree or two.",
        "candidates": [
            # PINNED from trial run 47550974439 (5 Dec 2026): Commons states public domain; the picture is
            # 5120 x 2560, orange false colour (colour spread 137), no black gaps; with the map read as centred on
            # 60 E, nine landmarks (Maxwell Montes, Lakshmi Planum, Ariadne, Alpha, Beta, Ovda, Aphrodite, Thetis,
            # Atalanta: coordinates remembered from the IAU Gazetteer, TO VERIFY) each fall on their feature. The
            # centre is exact to the landmarks' fit (a degree or two), not to a stated header.
            {**_cand("File:Cylindrical Map of Venus.jpg", coverage="global Magellan radar mosaic, no black gaps "
                     "(trial 47550974439)", longitude="east_centre_60", latitude="planetocentric",
                     note="centre read from nine landmarks on trial 47550974439"),
             "sha1": "1cc32f51adbe73dad5716b63bd9b2be668896537"},
            _cand("File:Venus Magellan global mosaic.jpg", coverage="~98% of the surface (Magellan); gaps to verify"),
            _cand("File:Magellan Venus global SAR mosaic.jpg", coverage="~98%; to verify"),
            _cand("File:Venus - Magellan SAR mosaic.jpg", coverage="~98%; to verify"),
        ],
        "searches": ["Venus Magellan global mosaic", "Magellan SAR mosaic Venus equirectangular",
                     "Venus radar map Magellan", "Venus surface map Magellan cylindrical"],
    },
    "venusclouds": {
        # Venus's cloud tops (they super-rotate: not fixed to the surface). Built only if a real, free global
        # cloud-top map exists (Akatsuki, Venus Express VMC, Pioneer Venus UV?); none is known by title.
        "max_level": 3, "budget_bytes": BUDGET_L3, "radii_km": (6051.8, 6051.8), "build": True,
        "credit_id": "venus_cloud_tops",
        "credit": _credit("Venus cloud tops (TO VERIFY)", "Venus cloud tops: source TO VERIFY from a probe."),
        "accuracy": "Venus's cloud tops at one moment; the clouds circle the planet in about four days, not with "
                    "the surface. TO VERIFY with the chosen source.",
        "candidates": [],       # none known by title: the searches look; a person reads the probe
        "searches": ["Venus cloud tops global map", "Venus Akatsuki global map", "Venus ultraviolet cylindrical map",
                     "Venus Express VMC cloud map", "Pioneer Venus cloud map"],
    },
    "mars": {
        # budget: level 4 measured 29.3 MB (run 47520088336)
        "max_level": 4, "budget_bytes": 32_000_000, "radii_km": (3396.19, 3376.20), "build": True,
        "credit_id": "usgs_viking_mdim21",
        "credit": _credit("NASA/USGS (Viking MDIM 2.1)", "Mars: NASA/USGS Astrogeology, Viking Orbiter Mars Digital "
                          "Image Model 2.1 colour mosaic, via Wikimedia Commons."),
        "accuracy": "A colour mosaic of Viking Orbiter pictures (1976-1980), colour-balanced by USGS; dust storms "
                    "and seasons since have changed some albedo features.",
        "candidates": [
            # PINNED 5 Dec 2026: probe run 47517096860 (21339 x 10670, public domain, NASA/JPL/USGS); trial run
            # 47520088336: Valles Marineris and Tharsis on the 90 W face, Syrtis Major and Hellas near 70 E, so
            # east-positive centred on 0. Latitude taken as planetocentric (USGS product; under 0.4 degrees
            # from planetographic on Mars).
            {**_cand("File:Mars Viking MDIM21 ClrMosaic 1km.jpg", coverage="global", longitude="east_centre_0",
                     latitude="planetocentric"), "sha1": "47824122f0d0ddb38743d756ad0af60673cdd5a7"},
            _cand("File:Mars Viking MDIM21 ClrMosaic global 1024ppd.jpg", coverage="global; to verify",
                  note="USGS 'Mars_Viking_MDIM21_ClrMosaic_global_232m'; east-positive planetocentric per USGS"),
            _cand("File:Mars Viking MDIM21 ClrMosaic 1km.jpg", coverage="global; to verify"),
            _cand("File:Mars Viking MDIM21 color mosaic.jpg", coverage="global; to verify"),
        ],
        "searches": ["Mars Viking MDIM 2.1 colour mosaic", "Mars Viking MDIM21 ClrMosaic",
                     "Mars global color mosaic Viking", "Mars equirectangular map Viking"],
    },
    "jupiter": {
        "max_level": 3, "budget_bytes": BUDGET_L3, "radii_km": (71492.0, 66854.0), "build": True,
        "credit_id": "nasa_cassini_jupiter_pia07782",
        "credit": _credit("NASA/JPL/SSI (Cassini)", "Jupiter: NASA/JPL/Space Science Institute, Cassini Imaging "
                          "Science Subsystem cylindrical map of December 2000 (PIA07782), via Wikimedia Commons."),
        "accuracy": "Cassini's cloud map of December 2000, made during its flyby; Jupiter's clouds change within "
                    "days, and the map turns with System III, not with any cloud band. The source does not state its "
                    "latitude convention: cloud bands may sit up to about 2 degrees from their true latitude.",
        "candidates": [
            # PINNED 5 Dec 2026: probe run 47517389452 (3601 x 1801, public domain, NASA/JPL/Space Science
            # Institute); trial run 47520930034: north up, the Great Red Spot in the south. The Commons page does
            # not state the longitude or latitude convention: taken as west-positive and planetographic (said in
            # the accuracy text); cloud longitudes are those of December 2000 in any case.
            {**_cand("File:Jupiter Cylindrical Map - Dec 2000 PIA07782.jpg", coverage="global; the poles are coarse",
                     longitude="west_centre_0", latitude="planetographic"),
             "sha1": "81d416672607ca508f8c9598a597427238da426f"},
            _cand("File:PIA07782 Jupiter global map.jpg", coverage="about +/-80 degrees latitude; poles to verify",
                  note="Cassini 2000 cylindrical map; planetographic latitude and west longitude likely, TO VERIFY"),
            _cand("File:Jupiter cylindrical map Cassini.jpg", coverage="to verify"),
            _cand("File:Map of Jupiter.jpg", coverage="to verify"),
        ],
        "searches": ["PIA07782", "Jupiter Cassini cylindrical map", "Jupiter global map Cassini 2000",
                     "Jupiter map equirectangular"],
    },
    "saturn": {
        "max_level": 3, "budget_bytes": BUDGET_L3, "radii_km": (60268.0, 54364.0), "build": True,
        "credit_id": "nasa_cassini_iss_saturn",
        "credit": _credit("NASA/JPL-Caltech/SSI (Cassini)", "Saturn: NASA/JPL-Caltech/Space Science Institute, "
                          "Cassini Imaging Science Subsystem global map, via Wikimedia Commons."),
        "accuracy": "A colour map from Cassini's cameras; it turns with System III, not with any cloud band.",
        "candidates": [
            _cand("File:Saturn global map Cassini.jpg", coverage="to verify (polar gaps likely)"),
            _cand("File:PIA18438 Saturn map.jpg", coverage="to verify"),
        ],
        "searches": ["Saturn global map Cassini", "Saturn cylindrical map Cassini ISS",
                     "Saturn map PIA Cassini Imaging Team", "Saturn equirectangular map Cassini"],
    },
    "uranus": {
        "max_level": 3, "budget_bytes": BUDGET_L3, "radii_km": (25559.0, 24973.0), "build": True,
        "credit_id": "nasa_voyager2_uranus",
        "credit": _credit("NASA/JPL (Voyager 2)", "Uranus: NASA/JPL, Voyager 2 (1986) map, via Wikimedia Commons."),
        "accuracy": "From Voyager 2's 1986 flyby: only the southern hemisphere was sunlit; the rest has no data.",
        "candidates": [
            _cand("File:Uranus Voyager 2 map.jpg", coverage="southern hemisphere only (1986 geometry); to verify"),
        ],
        "searches": ["Uranus Voyager 2 map", "Uranus global map Voyager", "Uranus cylindrical map"],
    },
    "neptune": {
        "max_level": 3, "budget_bytes": BUDGET_L3, "radii_km": (24764.0, 24341.0), "build": True,
        "credit_id": "nasa_voyager2_neptune",
        "credit": _credit("NASA/JPL (Voyager 2)", "Neptune: NASA/JPL, Voyager 2 (1989) map, via Wikimedia Commons."),
        "accuracy": "From Voyager 2's 1989 flyby; Neptune's storms have changed since (the Great Dark Spot is gone).",
        "candidates": [
            _cand("File:Neptune Voyager 2 map.jpg", coverage="to verify (northern high latitudes unseen)"),
        ],
        "searches": ["Neptune Voyager 2 map", "Neptune global map Voyager", "Neptune cylindrical map"],
    },
    "pluto": {
        "max_level": 3, "budget_bytes": BUDGET_L3, "radii_km": (1188.3, 1188.3), "build": True,
        "credit_id": "nasa_new_horizons_pluto",
        "credit": _credit("NASA/JHUAPL/SwRI (New Horizons)", "Pluto: NASA/Johns Hopkins University Applied Physics "
                          "Laboratory/Southwest Research Institute, New Horizons global mosaic, via Wikimedia Commons."),
        "accuracy": "New Horizons' 2015 flyby: the encounter hemisphere is sharp, the far side coarse, and the south "
                    "below about 30 degrees S was in darkness (no data).",
        "candidates": [
            # PINNED 5 Dec 2026: probe run 47519334970 (5926 x 2963, public domain, NASA/JHUAPL/SwRI); trial run
            # 47520497444: Sputnik Planitia on the 180 face north of the equator, the unlit south black (21.1%
            # unimaged), so east-positive centred on 180, north by the right-hand rule (the sunlit pole of 2015).
            {**_cand("File:Pluto color mapmosaic.jpg", coverage="encounter hemisphere fine, far side coarse, the "
                     "south in darkness in 2015 has no data", longitude="east_centre_180", latitude="planetocentric"),
             "sha1": "bb6726dc5c8d52443ffc9d071c55c49ce1b0cdaa"},
            _cand("File:Pluto New Horizons global mosaic.jpg", coverage="encounter hemisphere fine, far side coarse, "
                  "south of ~30 S unimaged; to verify", note="pole convention TO VERIFY (IAU north vs right-hand rule)"),
            _cand("File:Pluto global map New Horizons.jpg", coverage="to verify"),
        ],
        "searches": ["Pluto New Horizons global mosaic", "Pluto global map New Horizons", "Pluto equirectangular map"],
    },
    "sun": {
        # A full-disc picture (SDO HMI continuum) is NOT a map: listed for a later item (the living Sun), never cut
        # into tiles. Tiles only from a real synoptic (Carrington) map in equirectangular form, if a probe finds one
        # (many synoptic maps are in sine latitude, not equirectangular: to verify) and the code is changed for it.
        "max_level": 3, "budget_bytes": BUDGET_L3, "radii_km": (695700.0, 695700.0), "build": False,
        "refuse": "no synoptic map is pinned; a full-disc picture is not a map (later item: the living Sun)",
        "credit_id": "nasa_sdo_hmi",
        "credit": _credit("NASA/SDO (HMI)", "Sun: NASA Solar Dynamics Observatory, HMI, via Wikimedia Commons."),
        "accuracy": "TO VERIFY.",
        "candidates": [
            _cand("File:Sun white.jpg", coverage="a full disc of one date: not a map",
                  note="disc (HMI continuum?), for the living-Sun item; not tiled"),
        ],
        "searches": ["SDO HMI continuum full disk", "HMI intensitygram Sun", "Sun synoptic map Carrington",
                     "HMI synoptic map equirectangular"],
    },
}


def _longitudes() -> dict:
    from tools.universe.builders import globes  # noqa: PLC0415
    return globes.LONGITUDES


# A map's longitude convention: one of globes.LONGITUDES (east_centre_0, east_centre_180, west_centre_0,
# west_centre_180: the pins of Mercury, Mars, Jupiter and Pluto, turned exactly as before), or the centre stated as a
# number, "east_centre_<degrees>" / "west_centre_<degrees>" (e.g. east_centre_60 or east_centre_59.75: the
# longitude at the picture's centre column, east- or west-positive), for a map centred elsewhere (Venus's radar map).
LONGITUDE_FORM = "east_centre_<degrees> or west_centre_<degrees> (-360 < degrees < 360), e.g. east_centre_60"


def parse_longitude(convention) -> tuple[bool, float] | None:
    """(east positive?, the longitude at the picture's centre, degrees in that sense) of a convention; None when it
    is not one (TO_VERIFY, a typo)."""
    if not isinstance(convention, str):
        return None
    if convention in _longitudes():
        east, centre = _longitudes()[convention]
        return bool(east), float(centre)
    import re  # noqa: PLC0415
    m = re.fullmatch(r"(east|west)_centre_(-?\d{1,3}(?:\.\d{1,6})?)", convention)
    if not m or not -360 < float(m.group(2)) < 360:
        return None
    return m.group(1) == "east", float(m.group(2))


def longitude_arg(text: str) -> str:
    """argparse type of --longitude: a convention parse_longitude reads."""
    if parse_longitude(text) is None:
        raise argparse.ArgumentTypeError(f"not a longitude convention: {text!r} (one of {', '.join(_longitudes())}, "
                                         f"or {LONGITUDE_FORM})")
    return text


def map_pinned(c: dict) -> bool:
    """A candidate is pinned: a 40-hex sha1 and both conventions stated."""
    sha1 = c.get("sha1") or ""
    return (len(sha1) == 40 and all(ch in "0123456789abcdef" for ch in sha1)
            and parse_longitude(c.get("longitude")) is not None and c.get("latitude") in LATITUDES)


def choose_candidate(body: str, *, sha1: str | None = None, title: str | None = None, pick: int | None = None,
                     longitude: str | None = None, latitude: str | None = None) -> dict:
    """The candidate a build uses: the pinned one; else, only with --sha1, --title or the --pick'th candidate
    (default the first) with conventions from the table or the command line ("pinned": False). SystemExit with
    the reason when the body cannot be built."""
    spec = PLANET_MAPS[body]
    if not spec.get("build", True):
        raise SystemExit(f"{body}: refused: {spec.get('refuse', 'not buildable')}")
    pinned = [c for c in spec["candidates"] if map_pinned(c)]
    if pinned and not sha1:
        return {**pinned[0], "pinned": True}
    if not sha1:
        raise SystemExit(f"{body}: no pinned source (sha1 '{TO_VERIFY}'): run --probe --body {body}, read it, then "
                         "pin a candidate in bodytiles.PLANET_MAPS, or give --sha1 (with --title or --pick)")
    if title:
        base = next((c for c in spec["candidates"] if c["title"] == title), None) or _cand(title, coverage=TO_VERIFY)
    else:
        if not spec["candidates"]:
            raise SystemExit(f"{body}: no candidate in the table: give --title with --sha1")
        k = pick or 0
        if not 0 <= k < len(spec["candidates"]):
            raise SystemExit(f"{body}: --pick {k}: the table has {len(spec['candidates'])} candidates")
        base = spec["candidates"][k]
    c = {**base, "sha1": sha1.lower(), "longitude": longitude or base["longitude"],
         "latitude": latitude or base["latitude"], "pinned": False}
    if parse_longitude(c["longitude"]) is None or c["latitude"] not in LATITUDES:
        raise SystemExit(f"{body}: conventions to verify: give --longitude ({', '.join(_longitudes())}, or "
                         f"{LONGITUDE_FORM}) and --latitude ({', '.join(LATITUDES)}) as read from the probe's "
                         "description (Venus: from the trial's sheets, --trial)")
    return c


def app_longitude(img: np.ndarray, convention: str) -> tuple[np.ndarray, float]:
    """An equirectangular (H, W, C) array turned to the app's convention (east to the right, longitude 0 at the
    centre) and the remainder lon0: the east longitude, degrees, that is then at the picture's centre, for the
    resampling (render_face lon0); 0 unless the stated centre is not a whole number of columns.
    The four globes.LONGITUDES conventions are turned exactly as before (globes.to_app_convention, in numpy: mirrored
    when west-positive, rolled half a turn when centred on 180), remainder 0. A centre C stated as a number: a
    west-positive map is mirrored (it is then east-positive, centred on -C), then rolled by the whole columns of
    C * W / 360 (np.roll: column j shows the source's j - k); the fraction of a column left is lon0."""
    if convention in _longitudes():
        east, centre = _longitudes()[convention]
        out = img if east else img[:, ::-1]
        if centre == 180:
            out = np.roll(out, img.shape[1] // 2, axis=1)
        return np.ascontiguousarray(out), 0.0
    parsed = parse_longitude(convention)
    if parsed is None:
        raise ValueError(f"not a longitude convention: {convention!r}")
    east, centre = parsed
    w = img.shape[1]
    c = centre if east else -centre
    cols = c * w / 360
    k = round(cols) if abs(cols - round(cols)) < 1e-9 else math.floor(cols)
    out = img if east else img[:, ::-1]
    if int(k) % w:
        out = np.roll(out, int(k) % w, axis=1)
    lon0 = (cols - k) * 360 / w
    return np.ascontiguousarray(out), (0.0 if abs(lon0) < 1e-12 else float(lon0))


def to_app_longitude(img: np.ndarray, convention: str) -> np.ndarray:
    """app_longitude's picture, for a convention that leaves no remainder (the four globes.LONGITUDES ones, or a
    numeric centre on a whole column); ValueError otherwise (use app_longitude and pass its lon0 on)."""
    out, lon0 = app_longitude(img, convention)
    if lon0:
        raise ValueError(f"{convention}: the centre falls {lon0:.6f} degrees off a column: use app_longitude")
    return out


def to_planetocentric(img: np.ndarray, a_km: float, c_km: float, strip: int = 256) -> np.ndarray:
    """An equirectangular picture in planetographic latitude resampled (linearly between rows) to planetocentric
    latitude, the app's body-fixed frame: tan(graphic) = (a / c)^2 tan(centric). A sphere is returned unchanged."""
    if a_km == c_km:
        return img
    h = img.shape[0]
    lat_c = np.radians(90 - (np.arange(h) + 0.5) / h * 180)
    lat_g = np.degrees(np.arctan((a_km / c_km) ** 2 * np.tan(lat_c)))
    rows = np.clip((90 - lat_g) / 180 * h - 0.5, 0, h - 1)
    r0 = np.floor(rows).astype(np.int64)
    r1 = np.minimum(r0 + 1, h - 1)
    f = (rows - r0).astype(np.float32)
    out = np.empty_like(img)
    for j0 in range(0, h, strip):
        j1 = min(h, j0 + strip)
        ff = f[j0:j1, None, None]
        v = img[r0[j0:j1]].astype(np.float32) * (1 - ff) + img[r1[j0:j1]].astype(np.float32) * ff
        out[j0:j1] = np.clip(np.rint(v), 0, 255).astype(img.dtype)
    return out


def unimaged_mask(img: np.ndarray, fill_rgb: tuple[int, int, int] | None = None) -> np.ndarray:
    """uint8 (H, W, 1): 255 where the source has no data: pixels black (brightest channel <= NODATA_BLACK), or
    within NODATA_FILL_TOL of a stated flat fill colour, that lie in an 8 x 8 block at least 90% such pixels
    (a dark crater or a shadow is not a hole: only wide flat areas count)."""
    h, w = img.shape[:2]
    hole = np.empty((h, w), bool)
    for r0 in range(0, h, 512):
        part = img[r0:r0 + 512]
        m = part.max(-1) <= NODATA_BLACK
        if fill_rgb is not None:
            m |= (np.abs(part.astype(np.int16) - np.array(fill_rgb, np.int16)) <= NODATA_FILL_TOL).all(-1)
        hole[r0:r0 + 512] = m
    b = NODATA_BLOCK
    hb, wb = -(-h // b), -(-w // b)
    padded = np.zeros((hb * b, wb * b), bool)
    padded[:h, :w] = hole
    wide = padded.reshape(hb, b, wb, b).mean((1, 3)) >= 0.9
    wide = np.repeat(np.repeat(wide, b, 0), b, 1)[:h, :w]
    return np.where(hole & wide, 255, 0).astype(np.uint8)[:, :, None]


def sphere_fraction(mask_u8: np.ndarray) -> float:
    """The share of the sphere's area where an equirectangular uint8 (H, W, 1) mask is 255."""
    h = mask_u8.shape[0]
    wt = np.cos(np.radians(90 - (np.arange(h) + 0.5) / h * 180))
    return float((mask_u8[..., 0].mean(1) / 255.0 * wt).sum() / wt.sum())


def shrink_for_level(img: np.ndarray, level: int, strip: int = 256) -> np.ndarray:
    """Halve a large source (2 x 2 box, rounded half up) while it keeps at least twice the rows level `level`
    needs (2 * 254 * 2^L; one octave kept for the area average): a 46k-wide mosaic fits a runner's memory."""
    need = 2 * 2 * face_px(level)
    while img.shape[0] % 2 == 0 and img.shape[0] // 2 >= need:
        h, w, ch = img.shape
        out = np.empty((h // 2, w // 2, ch), img.dtype)
        for r0 in range(0, h // 2, strip):
            r1 = min(h // 2, r0 + strip)
            s = img[2 * r0:2 * r1].reshape(r1 - r0, 2, w // 2, 2, ch).sum((1, 3), dtype=np.uint16)
            out[r0:r1] = ((s + 2) // 4).astype(img.dtype)
        img = out
    return img


def prepare_map(img: np.ndarray, body: str, cand: dict, *, fill_rgb=None, log=print
                ) -> tuple[np.ndarray, np.ndarray, dict, float]:
    """(picture in the app's convention, unimaged mask, coverage, lon0) of a planet map: longitude turned
    (app_longitude; lon0 its remainder, for the resampling), latitude made planetocentric, holes found and reported
    (never painted)."""
    spec = PLANET_MAPS.get(body, {})
    img, lon0 = app_longitude(img, cand["longitude"])
    if lon0:
        log(f"{body}: longitude {cand['longitude']}: rolled by whole columns, the remaining {lon0:.6f} degrees taken "
            "in the resampling")
    if cand["latitude"] == "planetographic":
        a, c = spec.get("radii_km", (1.0, 1.0))
        img = to_planetocentric(img, a, c)
        log(f"{body}: planetographic latitude resampled to planetocentric (a {a} km, c {c} km)")
    mask = unimaged_mask(img, fill_rgb)
    frac = sphere_fraction(mask)
    rule = (f"black (brightest channel <= {NODATA_BLACK})"
            + (f" or the fill colour {list(fill_rgb)} +/- {NODATA_FILL_TOL}" if fill_rgb is not None else "")
            + f", in {NODATA_BLOCK} x {NODATA_BLOCK} px blocks at least 90% such pixels; left as in the source "
              "(not painted)")
    log(f"{body}: unimaged: {100 * frac:.1f}% of the surface ({rule})")
    coverage = {"note": cand.get("coverage") or TO_VERIFY, "unimaged_percent": round(100 * frac, 2),
                "unimaged_rule": rule, "longitude_source": cand["longitude"], "latitude_source": cand["latitude"]}
    if spec.get("label"):
        coverage["label"] = spec["label"]
    return img, mask, coverage, lon0


def tile_planet(img: np.ndarray, body: str, out: Path, *, max_level: int | None, budget_bytes: int | None,
                source: dict, nodata: np.ndarray | None, coverage: dict, log=print, lon0: float = 0.0) -> dict:
    """tile_body under a level cap and a byte budget: a body whose tiles exceed the budget is cut again one level
    lower (said so in the log; the budget is in coverage)."""
    level = max_level
    while True:
        if (out / body).exists():
            shutil.rmtree(out / body)
        index = tile_body(img, body, out, max_level=level, source=source, log=log, nodata=nodata,
                          coverage={**coverage, "budget_bytes": budget_bytes}, lon0=lon0)
        ch = index["channels"]["color"]
        total, top = sum(ch["bytes"].values()), max(ch["levels"])
        if budget_bytes is None or total <= budget_bytes or top == 0:
            if budget_bytes is not None and total > budget_bytes:
                log(f"{body}: {total:,} bytes at level 0 still exceed the budget {budget_bytes:,}")
            return index
        log(f"{body}: {total:,} bytes exceed the budget {budget_bytes:,}: cutting again at level {top - 1}")
        level = top - 1


def fetch_map(body: str, cand: dict, report) -> tuple[bytes, dict]:
    """A planet map's original from Commons, checked against the candidate's sha1 and licence, cached on disk."""
    from tools.universe.builders import bodyearthx  # noqa: PLC0415  (its Commons fetch, shared)
    spec = PLANET_MAPS[body]
    entry = {"commons_licence": cand["licence_expected"], "max_source_bytes": cand["max_source_bytes"]}
    report.check(f"{body}: a source to check against", True, "pinned in code" if cand["pinned"]
                 else "sha1 given on the command line, NOT yet pinned in code (not publishable)")
    data, src = bodyearthx.fetch_commons(entry, cand["title"], cand["sha1"], report, body)
    credit = {**spec["credit"], "url": spec["credit"]["url"] or src["url"]}
    return data, {**src, "license": MAP_LICENSE, "credit_id": spec["credit_id"], "credit": credit,
                  "accuracy": spec["accuracy"], "pinned": cand["pinned"], "longitude": cand["longitude"],
                  "latitude": cand["latitude"]}


def describe_map(page: dict, log, k: int | None = None) -> None:
    """One probe entry: title, size, bytes, sha1, licence, the uploader's stated source and author, 2:1 or not."""
    from tools.universe.builders import globes  # noqa: PLC0415
    tag = f"[{k}]" if k is not None else "[s]"
    if "imageinfo" not in page:
        log(f"  {tag} {page.get('title')}: not on Commons")
        return
    ii = page["imageinfo"][0]
    meta = {key: globes.plain(ii.get("extmetadata", {}).get(key, {}).get("value", ""))
            for key in ("LicenseShortName", "Credit", "Artist", "ImageDescription", "DateTimeOriginal")}
    w, h = ii.get("width", 0), ii.get("height", 0)
    aspect = "2:1" if w and w == 2 * h else (f"NOT 2:1 ({w / h:.4f}:1)" if h else "no size")
    warn = "  NOT FREE (an artist's map): never use" if "jonsson" in (meta["Artist"] + meta["Credit"]).lower() else ""
    log(f"  {tag} {page['title']}{warn}\n      {w} x {h} px, {ii.get('size', 0):,} bytes, {aspect}, "
        f"sha1 {ii.get('sha1')}\n      licence: {meta['LicenseShortName'] or 'none stated'}; "
        f"page {ii.get('descriptionurl')}")
    for key, label in (("Credit", "source"), ("Artist", "author"), ("DateTimeOriginal", "date"),
                       ("ImageDescription", "description")):
        if meta[key]:
            log(f"      {label}: {meta[key][:300]}")


def probe_maps(bodies: list[str], log=print, *, commons=None, file_info=None, pause: float = 1.0, sleep=None) -> int:
    """Ask Commons about every candidate of every body and run each body's searches; print what a person needs to
    pin one (describe_map). Nothing is downloaded but the API's answers. A 403, 429 or 503 stops the probe at
    once (exit 1): no more requests to a server that refused."""
    import time  # noqa: PLC0415
    from tools.universe.builders import globes  # noqa: PLC0415
    commons = commons or globes.commons
    file_info = file_info or globes.file_info
    sleep = sleep or time.sleep
    for body in bodies:
        spec = PLANET_MAPS[body]
        log(f"{body}: max level {spec['max_level']}, budget {spec['budget_bytes']:,} bytes"
            + ("" if spec.get("build", True) else f"; NOT BUILT: {spec.get('refuse')}"))
        try:
            cands = spec["candidates"]
            if cands:
                by_title = {p.get("title"): p for p in file_info([c["title"] for c in cands])}
                for k, c in enumerate(cands):
                    describe_map(by_title.get(c["title"], {"title": c["title"]}), log, k)
                    log(f"      table: licence expected '{c['licence_expected']}', longitude {c['longitude']}, "
                        f"latitude {c['latitude']}, coverage: {c['coverage']}" + (f"; {c['note']}" if c["note"] else ""))
            for words in spec["searches"]:
                sleep(pause)
                found = commons({"action": "query", "list": "search", "srnamespace": "6", "srlimit": "10",
                                 "srsearch": words})
                hits = [x["title"] for x in found.get("query", {}).get("search", [])]
                log(f"  Commons search '{words}': {len(hits)} files")
                for page in file_info(hits) if hits else []:
                    describe_map(page, log)
        except Exception as err:  # noqa: BLE001  (a probe reports and carries on, unless refused)
            if any(code in str(err) for code in REFUSALS):
                log(f"  [STOP] Commons refused ({str(err)[:200]}): no more requests in this run")
                return 1
            log(f"  [FAIL] {str(err)[:300]}")
    return 0


def planet_tiles(img: np.ndarray, body: str, out: Path, cand: dict, source: dict, *, max_level: int | None = None,
                 fill_rgb=None, log=print) -> dict:
    """A planet map (equirectangular, the source's conventions) checked 2:1, shrunk to what its level cap needs,
    turned to the app's frame, its holes measured, and cut under the body's level cap and byte budget."""
    off = img.shape[1] - 2 * img.shape[0]
    if off in (-2, -1, 1, 2):
        # A source a pixel or two off 2:1 (a rounded size, like 21339 x 10670): the seam column is repeated or
        # dropped; said in the log, an error of under 0.02 degrees of longitude at the seam only.
        log(f"{body}: {img.shape[1]} x {img.shape[0]} is {abs(off)} px off 2:1; the seam column "
            f"{'repeated' if off < 0 else 'dropped'} to make it {2 * img.shape[0]} wide")
        img = np.concatenate([img, img[:, :-off]], axis=1) if off < 0 else img[:, :2 * img.shape[0]]
    if img.shape[1] != 2 * img.shape[0]:
        raise SystemExit(f"{body}: not an equirectangular 2:1 picture: {img.shape[1]} x {img.shape[0]}")
    spec = PLANET_MAPS[body]
    cap = spec["max_level"] if max_level is None else min(spec["max_level"], max_level)
    img = shrink_for_level(img, min(cap, top_level(img.shape[1], img.shape[0])))
    img, nodata, coverage, lon0 = prepare_map(img, body, cand, fill_rgb=fill_rgb, log=log)
    source["unimaged_percent"] = coverage["unimaged_percent"]
    if coverage["unimaged_percent"] >= 0.1 and source.get("accuracy"):
        source["accuracy"] += (f" Unimaged: {coverage['unimaged_percent']:.1f}% of the surface has no data in the "
                               "source (left as it is, not painted).")
    return tile_planet(img, body, out, max_level=cap, budget_bytes=spec["budget_bytes"], source=source,
                       nodata=nodata, coverage=coverage, log=log, lon0=lon0)


def planet_job(body: str, args, report_cls):
    """(body, get) for main's loop: fetch the chosen candidate; get returns (data, source, candidate)."""
    cand = choose_candidate(body, sha1=args.sha1, title=args.title.replace("_", " ") if args.title else None,
                            pick=args.pick, longitude=args.longitude, latitude=args.latitude)
    return lambda: (*fetch_map(body, cand, report_cls(f"bodytiles {body}")), cand)


# ---------------------------------------------------------------- the Venus trial: is the centre right?
#
# `--trial --body venus` (with --sha1 and --pick or --title until pinned) fetches the candidate and builds NO tiles:
# it prints, as base64 JPEGs in the log (BEGIN-BASE64 / END-BASE64), the map turned to the app's frame for several
# candidate centres, each with a longitude/latitude grid (every 30 degrees, labelled in east longitude 0-360) and
# markers at IAU landmarks, so a person can see which centre puts the landmarks on their features; and close-ups
# around each landmark for the best-fit centre. The best fit comes from the picture alone (VENUS_BEST_FIT: the
# radar-brightest stretch of the band where Maxwell Montes lies, the brightest feature in Magellan's radar);
# it is a heuristic, said so. Venus's longitudes are east-positive, 0-360, planetocentric (IAU); the app's frame
# is right-handed about the IAU north pole (+Y = 90 E; Venus turns the other way, its W decreasing), so an
# east-positive map goes on unmirrored: a mirrored map would put Beta Regio (283 E) where Ovda Regio (86 E) is.
#
# Landmark coordinates: IAU Gazetteer of Planetary Nomenclature values AS REMEMBERED, every one "to verify". The
# trial also tries to read the Gazetteer's own Venus table (GAZETTEER_URLS: a shapefile zip; its .dbf is read) and
# prints each landmark's row as the Gazetteer gives it; where that works the markers use the Gazetteer's numbers
# (said in the log), else the remembered ones ("to verify"). A 403, 429 or 503 stops those requests.

VENUS_LANDMARKS = (   # (name, latitude N, east longitude 0-360): remembered, TO VERIFY against the Gazetteer
    ("Maxwell Montes", 65.2, 3.3),
    ("Ariadne", 43.9, 0.0),            # the crater whose central peak defines the prime meridian
    ("Alpha Regio", -22.0, 4.6),
    ("Lakshmi Planum", 68.6, 339.3),
    ("Beta Regio", 25.3, 282.8),
    ("Ovda Regio", -2.8, 85.8),
    ("Aphrodite Terra", -5.8, 104.8),
    ("Thetis Regio", -11.4, 129.9),
    ("Atalanta Planitia", 45.8, 165.8),
)
VENUS_BEST_FIT = {"landmark": "Maxwell Montes", "lat_band": (61.0, 69.0), "smooth_deg": 6.0}
GAZETTEER_URLS = ("https://asc-planetarynames-data.s3.us-west-2.amazonaws.com/VENUS_nomenclature.zip",
                  "https://planetarynames.wr.usgs.gov/shapefiles/VENUS_nomenclature.zip")
TRIAL_W, TRIAL_H = 1440, 720


def read_dbf(data: bytes) -> list[dict]:
    """The records of a dBASE III table (a shapefile's .dbf): {field: text}, deleted records left out."""
    import struct  # noqa: PLC0415
    count, header, size = struct.unpack("<IHH", data[4:12])
    fields, pos = [], 32
    while pos < header - 1 and data[pos] != 0x0D:
        name = data[pos:pos + 11].split(b"\0", 1)[0].decode("latin-1")
        fields.append((name, data[pos + 16]))
        pos += 32
    rows, at = [], header
    for _ in range(count):
        rec = data[at:at + size]
        at += size
        if not rec or rec[:1] == b"*":
            continue
        row, off = {}, 1
        for name, length in fields:
            row[name] = rec[off:off + length].decode("utf-8", "replace").strip()
            off += length
        rows.append(row)
    return rows


def gazetteer_rows(rows: list[dict], names) -> dict:
    """{landmark: (lat, east lon 0-360, the row's own text)} for the landmarks found in a Gazetteer table (columns
    clean_name or name, center_lat, center_lon; an east longitude in -180..180 is taken to 0-360)."""
    out = {}
    low = {k.lower(): k for k in (rows[0] if rows else {})}
    name_k = low.get("clean_name") or low.get("name")
    lat_k, lon_k = low.get("center_lat"), low.get("center_lon")
    if not (name_k and lat_k and lon_k):
        return out
    for r in rows:
        if r[name_k] in names:
            try:
                lat, lon = float(r[lat_k]), float(r[lon_k]) % 360
            except ValueError:
                continue
            out[r[name_k]] = (lat, lon, "; ".join(f"{k}={v}" for k, v in r.items() if v)[:300])
    return out


def fetch_gazetteer(log=print, fetch=None) -> dict:
    """The landmarks as the Gazetteer's own Venus table gives them ({} when it cannot be read); a refusal stops."""
    import zipfile  # noqa: PLC0415
    if fetch is None:
        from tools.universe.builders.nearby import net  # noqa: PLC0415
        def fetch(u):
            return net.fetch(u, timeout=120.0, retries=1, max_bytes=50_000_000)
    names = {n for n, _, _ in VENUS_LANDMARKS}
    for url in GAZETTEER_URLS:
        try:
            data = fetch(url)
        except Exception as err:  # noqa: BLE001  (best effort: the remembered values stay, "to verify")
            log(f"  gazetteer: {url}: {str(err)[:200]}")
            if any(code in str(err) for code in REFUSALS):
                log("  gazetteer: [STOP] refused: no more requests to it in this run")
                return {}
            continue
        log(f"  gazetteer: {url}: {len(data):,} bytes, sha1 {hashlib.sha1(data).hexdigest()}")
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                dbf = next((n for n in z.namelist() if n.lower().endswith(".dbf")), None)
                rows = read_dbf(z.read(dbf)) if dbf else []
        except Exception as err:  # noqa: BLE001
            log(f"  gazetteer: not a shapefile zip ({str(err)[:120]})")
            continue
        found = gazetteer_rows(rows, names)
        log(f"  gazetteer: {len(rows)} rows, {len(found)} of {len(names)} landmarks found")
        for name, (lat, lon, text) in sorted(found.items()):
            log(f"    {name}: {lat:.2f} N, {lon:.2f} E  [row: {text}]")
        if found:
            return found
    return {}


def best_fit_centre(img: np.ndarray, east: bool = True) -> list[tuple[float, float]]:
    """Candidate centres (east longitude at the picture's centre, the sense the source is read in) from the picture
    alone: Maxwell Montes is the radar-brightest feature; the brightest stretch (box-smoothed over smooth_deg of
    longitude) of the band lat_band, taken to lie at its landmark's longitude, fixes the centre. The three best
    peaks, strongest first: [(centre, mean brightness)]. A HEURISTIC, said so in the log."""
    h, w = img.shape[:2]
    lat0, lat1 = VENUS_BEST_FIT["lat_band"]
    r0, r1 = int((90 - lat1) / 180 * h), int(np.ceil((90 - lat0) / 180 * h))
    band = img[r0:r1].astype(np.float32).mean(-1)
    ok = band > NODATA_BLACK
    prof = np.where(ok.sum(0) > 0, (band * ok).sum(0) / np.maximum(ok.sum(0), 1), 0.0)
    if not east:
        prof = prof[::-1]
    k = max(1, int(round(VENUS_BEST_FIT["smooth_deg"] / 360 * w)))
    smooth = np.convolve(np.concatenate([prof[-k:], prof, prof[:k]]), np.ones(k) / k, mode="same")[k:-k]
    target = next(lon for name, _, lon in VENUS_LANDMARKS if name == VENUS_BEST_FIT["landmark"])
    out, taken = [], np.zeros(w, bool)
    base = float(np.median(prof))
    for col in np.argsort(-smooth):
        if taken[col]:
            continue
        # the peak's centre: the brightness-weighted mean column over +/- one smoothing width about it
        idx = np.arange(col - k, col + k + 1)
        wt = np.maximum(prof[idx % w] - base, 0)
        at = float((idx * wt).sum() / wt.sum()) if wt.sum() > 0 else float(col)
        x_lon = (at + 0.5) / w * 360 - 180                   # the column's longitude from the picture's centre
        centre = (target - x_lon + 180) % 360 - 180
        out.append((round(float(centre), 2), float(smooth[col])))
        lo, hi = col - 4 * k, col + 4 * k
        idx = np.arange(lo, hi) % w
        taken[idx] = True
        if len(out) == 3:
            break
    return out


def _font():
    from PIL import ImageFont  # noqa: PLC0415
    try:
        return ImageFont.load_default(size=13)
    except TypeError:                     # an older Pillow: its small bitmap font
        return ImageFont.load_default()


def trial_sheet(app: np.ndarray, lon0: float, marks, title: str):
    """The map in the app's frame (lon -180..180 left to right) at TRIAL_W x TRIAL_H, a grid every 30 degrees
    labelled in east longitude 0-360, and each landmark a ring and its name. Returns a Pillow image."""
    from PIL import Image, ImageDraw  # noqa: PLC0415
    im = Image.fromarray(app).convert("RGB").resize((TRIAL_W, TRIAL_H), Image.Resampling.BOX)
    d = ImageDraw.Draw(im)
    d.font = _font()
    x_of = lambda lon: (((lon - lon0) + 180) % 360) / 360 * TRIAL_W           # noqa: E731
    y_of = lambda lat: (90 - lat) / 180 * TRIAL_H                              # noqa: E731
    for lon in range(-180, 180, 30):
        x = x_of(lon)
        d.line([(x, 0), (x, TRIAL_H)], fill=(0, 200, 255) if lon == 0 else (0, 120, 160), width=1)
        d.text((x + 2, TRIAL_H - 12), f"{lon % 360}E", fill=(0, 220, 255))
    for lat in range(-60, 90, 30):
        y = y_of(lat)
        d.line([(0, y), (TRIAL_W, y)], fill=(0, 200, 255) if lat == 0 else (0, 120, 160), width=1)
        d.text((2, y + 1), f"{lat}", fill=(0, 220, 255))
    for name, lat, lon in marks:
        x, y = x_of(lon), y_of(lat)
        d.ellipse([x - 9, y - 9, x + 9, y + 9], outline=(255, 60, 60), width=2)
        d.text((x + 11, y - 6), name, fill=(255, 230, 60))
    d.rectangle([0, 0, 8 * len(title) + 8, 14], fill=(0, 0, 0))
    d.text((4, 1), title, fill=(255, 255, 255))
    return im


def trial_closeups(app: np.ndarray, lon0: float, marks, title: str, half_deg: float = 15.0):
    """A 3 x 3 panel of close-ups, +/- half_deg about each landmark (first nine), a cross at its place."""
    from PIL import Image, ImageDraw  # noqa: PLC0415
    h, w = app.shape[:2]
    cell = 320
    sheet = Image.new("RGB", (3 * cell, 3 * cell + 16), (20, 20, 20))
    d0 = ImageDraw.Draw(sheet)
    d0.font = _font()
    d0.text((4, 2), title, fill=(255, 255, 255))
    for k, (name, lat, lon) in enumerate(marks[:9]):
        cx = ((lon - lon0 + 180) % 360) / 360 * w - 0.5
        cy = (90 - lat) / 180 * h - 0.5
        half = half_deg / 360 * w
        cols = np.arange(int(cx - half), int(cx + half)) % w
        rows = np.clip(np.arange(int(cy - half), int(cy + half)), 0, h - 1)
        crop = Image.fromarray(np.ascontiguousarray(app[rows][:, cols])).convert("RGB").resize((cell, cell))
        dd = ImageDraw.Draw(crop)
        dd.font = d0.font
        dd.line([(cell / 2 - 14, cell / 2), (cell / 2 + 14, cell / 2)], fill=(255, 60, 60), width=2)
        dd.line([(cell / 2, cell / 2 - 14), (cell / 2, cell / 2 + 14)], fill=(255, 60, 60), width=2)
        dd.text((4, 4), f"{name} {lat:.1f} {lon:.1f}E", fill=(255, 230, 60))
        sheet.paste(crop, ((k % 3) * cell, 16 + (k // 3) * cell))
    return sheet


def _log_jpeg(name: str, im, log=print) -> None:
    from tools.universe.builders import globes  # noqa: PLC0415
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=80)
    globes.log_base64(name, buf.getvalue(), log=log)


def venus_trial(img: np.ndarray, log=print, *, gazetteer=True, fetch=None) -> dict:
    """The trial's report on a candidate map (the picture as the source has it): its size and dark share, the
    best-fit centres, the landmarks used, and the sheets (base64 JPEGs) for the centres 0, 60, 180, the best fit,
    and the best fit read west-positive (a mirror check). Returns what it printed, for the tests."""
    h, w = img.shape[:2]
    log(f"venus trial: source {w} x {h}{'' if w == 2 * h else ' (NOT 2:1)'}")
    dark = img.max(-1) <= NODATA_BLACK
    log(f"venus trial: black (brightest channel <= {NODATA_BLACK}): {100 * dark.mean():.2f}% of the pixels; "
        f"as unimaged (8 x 8 blocks, unimaged_mask): {100 * sphere_fraction(unimaged_mask(img)):.2f}% of the sphere")
    hist = np.bincount(img.max(-1).ravel() // 8, minlength=32)
    log("venus trial: brightest-channel histogram (bins of 8): " + " ".join(str(int(v)) for v in hist))
    grey = img.astype(np.int16)
    log(f"venus trial: colour spread (max - min channel), mean {float((grey.max(-1) - grey.min(-1)).mean()):.2f}: "
        "near 0 is a grey (monochrome) picture")
    # A printed grid would show as thin columns or rows far from their neighbours' mean (print the strongest).
    for axis, what in ((0, "columns"), (1, "rows")):
        prof = img.astype(np.float32).mean(-1).mean(axis)
        padded = np.concatenate([prof[-4:], prof, prof[:4]]) if axis == 0 else np.pad(prof, 4, mode="edge")
        dev = prof - np.convolve(padded, np.ones(9) / 9, mode="same")[4:-4]
        top = np.argsort(-np.abs(dev))[:8]
        log(f"venus trial: {what} most unlike their neighbours (a printed grid would show here): "
            + ", ".join(f"{int(i)} ({float(dev[i]):+.1f})" for i in sorted(top)))
    marks_from = "remembered (IAU Gazetteer values, TO VERIFY)"
    marks = list(VENUS_LANDMARKS)
    if gazetteer:
        found = fetch_gazetteer(log, fetch)
        if found:
            marks = [(n, *found[n][:2]) if n in found else (n, la, lo) for n, la, lo in VENUS_LANDMARKS]
            marks_from = (f"the Gazetteer's own table for {len(found)} of {len(marks)} (printed above); the rest "
                          "remembered, TO VERIFY")
    for name, lat, lon in marks:
        log(f"venus trial: landmark {name}: {lat:.2f} N, {lon:.2f} E (latitude north-positive)")
    log(f"venus trial: landmarks: {marks_from}")
    fits = best_fit_centre(img, True)
    fits_w = best_fit_centre(img, False)
    log("venus trial: best-fit centre (HEURISTIC: the radar-brightest stretch of "
        f"{VENUS_BEST_FIT['lat_band'][0]}-{VENUS_BEST_FIT['lat_band'][1]} N taken as {VENUS_BEST_FIT['landmark']}), "
        "east-positive: " + ", ".join(f"east_centre_{c:g} (band brightness {b:.1f})" for c, b in fits))
    log("venus trial: the same read west-positive (a mirrored map): "
        + ", ".join(f"west_centre_{-c:g} ({b:.1f})" for c, b in fits_w))
    best = fits[0][0]
    conventions = ["east_centre_0", "east_centre_60", "east_centre_180", f"east_centre_{best:g}",
                   f"west_centre_{-fits_w[0][0]:g}"]
    sheets = []
    for conv in dict.fromkeys(conventions):
        app, lon0 = app_longitude(img, conv)
        name = f"venus_trial_{conv.replace('.', 'p').replace('-', 'm')}.jpg"
        _log_jpeg(name, trial_sheet(app, lon0, marks, f"Venus as {conv}: rings at the landmarks"), log)
        sheets.append(name)
    app, lon0 = app_longitude(img, f"east_centre_{best:g}")
    name = f"venus_trial_closeups_east_centre_{str(best).replace('.', 'p').replace('-', 'm')}.jpg"
    _log_jpeg(name, trial_closeups(app, lon0, marks, f"close-ups, east_centre_{best:g}"), log)
    sheets.append(name)
    log("venus trial: READ the sheets: under the right centre every ring sits on its feature (Maxwell Montes: the "
        "brightest massif in the far north; Lakshmi Planum: the smooth plateau west of it; Beta Regio and Alpha "
        "Regio: bright highlands; Ovda and Thetis Regio: Aphrodite's bright western and central blocks). Then pin "
        "longitude east_centre_<that centre> and latitude planetocentric in PLANET_MAPS['venus'].")
    return {"fits": fits, "fits_west": fits_w, "sheets": sheets, "marks": marks, "marks_from": marks_from}


def trial_job(body: str, args):
    """The candidate a trial reads: the pinned one, or --sha1 with --pick/--title (no conventions needed)."""
    spec = PLANET_MAPS[body]
    pinned = [c for c in spec["candidates"] if map_pinned(c)]
    if pinned and not args.sha1:
        return {**pinned[0], "pinned": True}
    if not args.sha1:
        raise SystemExit(f"{body}: --trial needs --sha1 (with --pick or --title) until a candidate is pinned")
    title = args.title.replace("_", " ") if args.title else None
    base = (next((c for c in spec["candidates"] if c["title"] == title), None) or _cand(title, coverage=TO_VERIFY)
            if title else spec["candidates"][args.pick or 0])
    return {**base, "sha1": args.sha1.lower(), "pinned": False}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--body", choices=["earth", "moon", *PLANET_MAPS, "all"], default="all",
                        help="all: earth and moon (with --probe: every planet map)")
    parser.add_argument("--max-level", type=int, default=None, help="cap the finest level (default: the source's)")
    parser.add_argument("--from-file", type=Path, help="tile a local equirectangular picture instead (no network)")
    parser.add_argument("--name", default="test", help="body name for --from-file")
    # planet maps (PLANET_MAPS): the probe, and a source given on the command line until it is pinned in code
    parser.add_argument("--probe", action="store_true", help="list the planet-map candidates on Commons (no build)")
    parser.add_argument("--trial", action="store_true",
                        help="venus: fetch the candidate and print the centre sheets (grid, IAU landmarks; no tiles)")
    parser.add_argument("--no-gazetteer", action="store_true", help="with --trial: do not try the Gazetteer's table")
    parser.add_argument("--sha1", default=None, help="a planet map's Commons sha1, read from a probe, until pinned")
    parser.add_argument("--title", default=None, help="with --sha1: the Commons file (underscores for spaces)")
    parser.add_argument("--pick", type=int, default=None, help="with --sha1: the table's candidate number (default 0)")
    parser.add_argument("--longitude", type=longitude_arg, default=None,
                        help="the source's longitude convention, until pinned: east_centre_0, east_centre_180, "
                             f"west_centre_0, west_centre_180, or {LONGITUDE_FORM}")
    parser.add_argument("--latitude", choices=list(LATITUDES), default=None, help="the source's latitude, until pinned")
    parser.add_argument("--fill", default=None, help="R,G,B: the source's flat fill colour for unimaged areas")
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
    parser.add_argument("--clouds", nargs="?", const=True, default=None, metavar="PICTURE",
                        help="also build Earth's clouds channel (bodyclouds.py); with --from-file, a local cloud picture")
    parser.add_argument("--clouds-date", default=None,
                        help="the GIBS UTC day (YYYY-MM-DD) until pinned in bodyclouds.CLOUDS (not publishable); "
                             "with --from-file, the date written")
    parser.add_argument("--clouds-layer", default=None, help="the GIBS true-colour layer, until pinned")
    parser.add_argument("--clouds-truecolour", action="store_true",
                        help="with --from-file: the --clouds picture is a true-colour mosaic; derive the cover")
    parser.add_argument("--clouds-previous", type=Path, default=None,
                        help="with --from-file --clouds-truecolour: the previous day's mosaic (fills gaps)")
    args = parser.parse_args(argv)
    if args.probe:
        if args.body in ("earth", "moon"):
            parser.error("--probe is for the planet maps; Earth and the Moon: globes.py --probe")
        return probe_maps(list(PLANET_MAPS) if args.body == "all" else [args.body])
    if args.trial:
        if args.body != "venus" and not (args.from_file and args.name == "venus"):
            parser.error("--trial is Venus's centre check: --body venus (or --from-file pic --name venus)")
        if args.from_file:
            img = load_picture(args.from_file.read_bytes())
        else:
            from tools.universe.builders.nearby.report import Report  # noqa: PLC0415
            cand = trial_job("venus", args)
            data, _ = fetch_map("venus", cand, Report("bodytiles venus trial"))
            img = load_picture(data)
            del data
        venus_trial(img, gazetteer=not args.no_gazetteer)
        return 0
    fill = tuple(int(v) for v in args.fill.split(",")) if args.fill else None
    if fill is not None and (len(fill) != 3 or not all(0 <= v <= 255 for v in fill)):
        parser.error("--fill wants R,G,B in 0..255")
    from tools.universe.builders.nearby import adapter  # noqa: PLC0415
    from tools.universe.builders.nearby.report import Report  # noqa: PLC0415
    top = adapter.out_dir()
    out = top / "bodytiles"
    out.mkdir(parents=True, exist_ok=True)
    jobs = []
    if args.from_file:
        data = args.from_file.read_bytes()
        test = {"coverage": "a local test picture", "longitude": args.longitude or "east_centre_0",
                "latitude": args.latitude or "planetocentric"}     # conventions of a --name <planet> picture
        jobs.append((args.name, lambda d=data: (d, {"title": args.from_file.name, "sha256": hashlib.sha256(d).hexdigest(),
                                                     "bytes": len(d), "license": "test picture", "credit_id": None},
                                                test)))
    else:
        for body in (["earth", "moon"] if args.body == "all" else [args.body]):
            if body in PLANET_MAPS:
                jobs.append((body, planet_job(body, args, Report)))
            else:
                jobs.append((body, lambda b=body: (*fetch_chosen(BODIES[b], Report(f"bodytiles {b}")), None)))
    for body, get in jobs:
        data, source, cand = get()
        img = load_picture(data)
        del data
        source["size"] = f"{img.shape[1]} x {img.shape[0]}"
        if body in PLANET_MAPS:
            planet_tiles(img, body, out, cand, source, max_level=args.max_level, fill_rgb=fill)
        else:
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
        if args.clouds:
            from tools.universe.builders import bodyclouds  # noqa: PLC0415
            sheets.append(bodyclouds.build(args.clouds, body, out, Report, from_file=bool(args.from_file), colour=img,
                                           date=args.clouds_date, layer=args.clouds_layer,
                                           truecolour=args.clouds_truecolour, previous=args.clouds_previous))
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
