"""Relief for tiles1 bodies: the elevation sources and the `aux` channel (docs/universe/FORMATS.md section 6).

For a body with a global elevation raster (the Moon: LRO LOLA), heights are resampled onto the SAME cube-sphere
tiling as `color` (bodytiles.render_face, the same area average, the same faces, levels, tiles and 1 px borders)
and each tile is written as an 8-bit RGB PNG: the tangent-space surface normal in R and G, the height in B
(encoding: tools/universe/contract.py, AUX_*).

Normals are true: every face pixel's position is (R + h) d, with R the body's real radius in metres and h the
height in metres, and the normal is the cross product of the central differences of those positions along the
face's two pixel axes. The pixels one step past a face's edge are the neighbouring face's own pixels (with their
own directions), so normals are continuous across face edges and at the poles (cube faces have no pole
singularity). Every level is recomputed from that level's heights (2 x 2 box averages of the level above), so a
coarse tile shows the slopes at its own scale. Vertical exaggeration is 1 (contract.AUX_VERTICAL_EXAGGERATION).

The tangent frame (also in js/universe/relief.js and js/universe/shaders/relief.js), at unit direction d on a
face with right axis r: N = d, T = normalize(r - (r.d) d), B = N x T. Across a face edge the border pixels are
encoded in THIS face's frame (the neighbour's body-frame normal re-expressed), so bilinear filtering is seamless.

Sources ("to verify on a runner": the sandbox cannot reach NASA or USGS, and NASA's eoimages and svs hosts are
unreachable from runners). `--probe` lists the candidates: the PDS Geosciences LOLA GDR directory (sizes, label
fields), USGS Astrogeology, and Commons searches; `--probe --hash` also downloads the chosen product and prints
its sha1, to be pinned in ELEVATION below. The PDS3 label is read for the raster's size, sample type, scaling,
offset and longitude range: nothing about the file is assumed here.

  python tools/universe/builders/bodyrelief.py --probe [--hash]
  python tools/universe/builders/bodytiles.py --body moon --aux [--elevation-sha1 HEX]   # colour + aux
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import sys
import urllib.request
from pathlib import Path

import numpy as np

from tools.universe import contract
from tools.universe.builders import bodytiles as bt

# The Moon's reference radius, metres: js/universe/bodies.js radiusKm 1737.4 (checked against NASA's pck00011
# on a runner, solsys_poles_check.py / solsys_radii_check.py). A label that states its own A_AXIS_RADIUS wins.
RADIUS_M = {"moon": 1_737_400.0}

PDS_LOLA_GDR = "https://pds-geosciences.wustl.edu/lro/lro-l-lola-3-rdr-v1/lrolol_1xxx/data/lola_gdr/cylindrical/"

# Elevation products, pinned like globes.CHOSEN. Every None is TO VERIFY ON A RUNNER (run --probe [--hash] and
# read the output); nothing here was seen from this sandbox. The build refuses an entry without a sha1 unless one
# is given on the command line (--elevation-sha1, said so in index.json).
ELEVATION: dict[str, dict] = {
    "moon": {
        # LRO Lunar Orbiter Laser Altimeter (LOLA) Gridded Data Record, simple cylindrical, 64 pixels per degree
        # (about 0.47 km a pixel at the equator): the finest GDR that still matches colour level 4 (4064 px a
        # face needs at least 8128 px of source height). PDS3: a raw .img with a detached .lbl.
        "title": "LRO LOLA Gridded Data Record LDEM_64 (64 pixels per degree)",
        "image_url": PDS_LOLA_GDR + "img/ldem_64.img",       # TO VERIFY: path in the PDS directory (--probe)
        "label_url": PDS_LOLA_GDR + "img/ldem_64.lbl",       # TO VERIFY: the label may sit in a sibling folder
        "bytes": None,                                       # TO VERIFY ON A RUNNER (the probe prints it)
        "sha1": "28e92b7db17c0adc300d4cfa9ae53af1853a2334",  # read on runners (runs 47502096736, 47503730944)
        "max_source_bytes": 1_200_000_000,
        # Read on a runner on 5 Dec 2026 (run 47514557317): NASA's media usage guidelines say NASA content
        # "generally are not subject to copyright in the United States" and "NASA should be acknowledged as the
        # source"; the PDS Geosciences Node's citation policy asks for "NASA Planetary Data System" as publisher.
        "license": "Not subject to copyright in the United States (NASA media usage guidelines); credit NASA",
        "credit_id": "nasa_lro_lola",
        "credit": {
            "short": "NASA LRO LOLA",
            "text": "Moon relief: Lunar Orbiter Laser Altimeter (LOLA) Gridded Data Record, NASA Lunar Reconnaissance "
                    "Orbiter. Publisher: NASA Planetary Data System (Geosciences Node).",
            "url": PDS_LOLA_GDR,
        },
        "accuracy": "Heights from the laser altimeter, gridded at 64 pixels a degree; relief drawn at true scale "
                    "(no vertical exaggeration).",
    },
}

# Further candidates the probe reports on (none chosen; a person reads the probe).
CANDIDATES = {
    "moon": {
        "pds_directories": [PDS_LOLA_GDR, PDS_LOLA_GDR + "img/", PDS_LOLA_GDR + "label/"],
        "pds_products": ["ldem_4", "ldem_16", "ldem_64", "ldem_128"],
        "urls": [
            # USGS Astrogeology's LOLA DEM mosaic (GeoTIFF, about 118 m a pixel; very large; no reader written here).
            "https://planetarymaps.usgs.gov/mosaic/Lunar_LRO_LOLA_Global_LDEM_118m_Mar2014.tif",
        ],
        # Pages that may state the terms of use of PDS data: the probe prints their sentences on copyright,
        # public domain, restrictions and citation, for a person to read and pin ELEVATION's "license" from.
        "terms_urls": ["https://pds.nasa.gov/datastandards/citing/",
                       "https://pds-geosciences.wustl.edu/citations.html",
                       "https://pds-geosciences.wustl.edu/missions/lro/lola.htm",
                       "https://www.nasa.gov/nasa-brand-center/images-and-media/"],
        "commons_searches": ["LOLA Moon elevation", "Moon digital elevation model LOLA", "CGI Moon Kit ldem",
                             "Moon topography LRO LOLA equirectangular"],
    },
}


def pinned(entry: dict) -> bool:
    return bool(entry.get("image_url") and entry.get("label_url") and entry.get("sha1") and entry.get("license"))


# ---------------------------------------------------------------- PDS3 labels and rasters

def parse_pds3_label(text: str) -> dict:
    """KEY = VALUE pairs of a PDS3 label, by key (the first occurrence wins; OBJECT names are kept as
    'OBJECT' entries in order). Units in <...> and surrounding quotes are dropped; numbers stay strings."""
    out: dict[str, str] = {}
    objects: list[str] = []
    key = None
    for raw in text.splitlines():
        line = raw.split("/*")[0].rstrip()
        if not line.strip():
            continue
        m = re.match(r"\s*\^?([A-Z0-9_:]+)\s*=\s*(.*)$", line)
        if m:
            key, value = m.group(1), m.group(2).strip()
            if key == "OBJECT":
                objects.append(value)
                continue
            if key not in out:
                out[key] = value
            else:
                key = None
        elif key:                               # a continued value (a quoted text over several lines)
            out[key] += " " + line.strip()
    clean = {k: re.sub(r"\s*<[^>]*>\s*$", "", v).strip().strip('"').strip() for k, v in out.items()}
    clean["OBJECTS"] = ",".join(objects)
    return clean


def _num(label: dict, key: str, default=None) -> float:
    if key not in label:
        if default is None:
            raise ValueError(f"PDS label has no {key}")
        return default
    return float(re.sub(r"[^0-9eE+.\-]", "", label[key]))


def read_pds3_raster(label: dict, data: bytes) -> tuple[np.ndarray, dict]:
    """(heights in metres above the reference sphere, float32 (H, W, 1), equirectangular in the app's
    convention: longitude -180..180 east, row 0 at the north; description) from a PDS3 label and image."""
    lines, samples = int(_num(label, "LINES")), int(_num(label, "LINE_SAMPLES"))
    bits = int(_num(label, "SAMPLE_BITS"))
    kind = label.get("SAMPLE_TYPE", "")
    order = "<" if kind.startswith(("LSB", "PC_", "VAX")) else ">" if kind.startswith(("MSB", "SUN_", "MAC_")) else None
    if order is None:
        raise ValueError(f"unknown SAMPLE_TYPE {kind!r}")
    if "REAL" in kind:
        dtype = np.dtype(f"{order}f{bits // 8}")
    elif "UNSIGNED" in kind:
        dtype = np.dtype(f"{order}u{bits // 8}")
    else:
        dtype = np.dtype(f"{order}i{bits // 8}")
    need = lines * samples * dtype.itemsize
    if len(data) != need:        # a detached label: the image file is the raster alone
        raise ValueError(f"image holds {len(data):,} bytes, the label describes {need:,}")
    raw = np.frombuffer(data, dtype=dtype).reshape(lines, samples)
    scale, offset = _num(label, "SCALING_FACTOR", 1.0), _num(label, "OFFSET", 0.0)
    unit = label.get("UNIT", "METER").upper()
    to_m = 1000.0 if unit.startswith("KILOMET") else 1.0
    values = (raw.astype(np.float64) * scale + offset) * to_m
    radius = _num(label, "A_AXIS_RADIUS", 0.0) * 1000.0 or None
    note = f"value = {offset} + {scale} * DN ({unit})"
    if radius and np.median(values[::64, ::64]) > 0.5 * radius:      # the values are radii, not heights
        values -= radius
        note += f"; radii, less the label's reference radius {radius:.0f} m"
    west, east = _num(label, "WESTERNMOST_LONGITUDE", -180.0), _num(label, "EASTERNMOST_LONGITUDE", 180.0)
    top, bottom = _num(label, "MAXIMUM_LATITUDE", 90.0), _num(label, "MINIMUM_LATITUDE", -90.0)
    if (top, bottom) != (90.0, -90.0) or abs(east - west - 360.0) > 1e-6:
        raise ValueError(f"not a global map: lon {west}..{east}, lat {bottom}..{top}")
    if label.get("POSITIVE_LONGITUDE_DIRECTION", "EAST").upper() != "EAST":
        values = values[:, ::-1]
        west = -east
        note += "; west-positive, mirrored"
    shift = int(round((west + 180.0) / 360.0 * samples)) % samples   # columns to move so column 0 is lon -180
    if shift:
        values = np.roll(values, shift, axis=1)
        note += f"; rolled {shift} columns to centre longitude 0"
    return values.astype(np.float32)[:, :, None], {"note": note, "reference_radius_m": radius,
                                                  "size": f"{samples} x {lines}"}


# ---------------------------------------------------------------- normals and encoding

def pixel_dirs(face: int, n: int) -> np.ndarray:
    """Unit directions of a face's n x n pixel centres, (n, n, 3), row 0 at the top."""
    t = (np.arange(n) + 0.5) * (2 / n) - 1
    return bt.face_dir(face, t[None, :], -t[:, None])


def tangent_frame(face: int, d: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(T, B) at unit directions d (..., 3) on a face: T = normalize(r - (r.d) d), B = d x T."""
    r = bt.FACES[face, 1]
    t = r - (d @ r)[..., None] * d
    t /= np.linalg.norm(t, axis=-1, keepdims=True)
    return t, np.cross(d, t)


def face_normals(hpad: np.ndarray, dpad: np.ndarray, radius_m: float, strip: int = 256) -> np.ndarray:
    """Body-frame unit normals (n, n, 3) of one face from its padded heights (n+2, n+2, 1), metres, and padded
    pixel directions (n+2, n+2, 3): n = (P[right] - P[left]) x (P[up] - P[down]), P = (R + h) d.
    The same stencil on the bare sphere (h = 0) gives n0, off d by up to 0.03 degree where the equal-angle grid
    is uneven (corners, face edges); that bias is removed (n + d - n0), so a flat body is exactly straight up."""
    n = hpad.shape[0] - 2
    out = np.empty((n, n, 3), np.float32)

    def stencil(p):
        nn = np.cross(p[1:-1, 2:] - p[1:-1, :-2], p[:-2, 1:-1] - p[2:, 1:-1])
        return nn / np.linalg.norm(nn, axis=-1, keepdims=True)

    for j0 in range(0, n, strip):
        j1 = min(n, j0 + strip)
        d = dpad[j0:j1 + 2]
        nn = stencil((radius_m + hpad[j0:j1 + 2].astype(np.float64)) * d) + d[1:-1, 1:-1] - stencil(d)
        out[j0:j1] = nn / np.linalg.norm(nn, axis=-1, keepdims=True)
    return out


def encode_aux(normals_pad: np.ndarray, dpad: np.ndarray, hpad: np.ndarray, face: int,
               offset_m: float, scale_m: float) -> np.ndarray:
    """uint8 (n+2, n+2, 3) aux pixels of a padded face: tangent-space x, y in R, G; the height in B."""
    t, b = tangent_frame(face, dpad)
    x = np.sum(normals_pad * t, -1)
    y = np.sum(normals_pad * b, -1)
    z0, unit = contract.AUX_NORMAL_ZERO, contract.AUX_NORMAL_UNIT
    out = np.empty(dpad.shape[:2] + (3,), np.uint8)
    out[..., 0] = np.clip(z0 + np.rint(unit * x), 1, 255)
    out[..., 1] = np.clip(z0 + np.rint(unit * y), 1, 255)
    out[..., 2] = np.clip(np.rint((hpad[..., 0] - offset_m) / scale_m), 0, 255)
    return out


def decode_aux(px: np.ndarray, offset_m: float, scale_m: float) -> tuple[np.ndarray, np.ndarray]:
    """(tangent-space unit normals (..., 3), heights in metres) of aux pixels (..., 3) uint8."""
    xy = (px[..., :2].astype(np.float64) - contract.AUX_NORMAL_ZERO) / contract.AUX_NORMAL_UNIT
    z = np.sqrt(np.maximum(0.0, 1.0 - np.sum(xy * xy, -1)))
    v = np.concatenate([xy, z[..., None]], -1)
    return v / np.linalg.norm(v, axis=-1, keepdims=True), offset_m + scale_m * px[..., 2].astype(np.float64)


def tangent_to_body(face: int, d: np.ndarray, nts: np.ndarray) -> np.ndarray:
    t, b = tangent_frame(face, d)
    return nts[..., :1] * t + nts[..., 1:2] * b + nts[..., 2:3] * d


def level_normals(heights: list[np.ndarray], radius_m: float):
    """(padded heights, padded dirs, padded body normals) of the six faces of one level."""
    n = heights[0].shape[0]
    dirs = [pixel_dirs(f, n) for f in range(6)]
    hpad = bt.pad_faces(heights)
    dpad = bt.pad_faces(dirs)
    normals = [face_normals(hpad[f], dpad[f], radius_m) for f in range(6)]
    return hpad, dpad, bt.pad_faces(normals)


def lommel_seeliger(mu0: np.ndarray, mu: np.ndarray) -> np.ndarray:
    """2 mu0 / (mu0 + mu), 0 where unlit or unseen: the same illustrative law as js/universe/relief.js."""
    lit = (mu0 > 0) & (mu > 0)
    return np.where(lit, 2 * np.maximum(mu0, 0) / np.maximum(mu0 + mu, 1e-9), 0.0)


def hillshade(normals: np.ndarray, dirs: np.ndarray, sun_elevation_deg: float = 20.0) -> np.ndarray:
    """A grey uint8 (n, n, 3) relief picture for a person: the Sun in the local east at a fixed elevation above
    the reference sphere's horizon, seen from straight above (Lommel-Seeliger; flat ground reads mid grey).
    Near the poles "east" circles the pole, so a round polar crater barely shows here (the data are fine).
    Not part of the format."""
    east = np.cross(np.array([0.0, 0.0, 1.0]), dirs)
    norm = np.linalg.norm(east, axis=-1, keepdims=True)
    east = np.where(norm > 1e-9, east / np.maximum(norm, 1e-9), np.array([0.0, 1.0, 0.0]))
    e = np.radians(sun_elevation_deg)
    sun = np.cos(e) * east + np.sin(e) * dirs
    flat = lommel_seeliger(np.full(1, np.sin(e)), np.ones(1))[0]
    s = lommel_seeliger(np.sum(normals * sun, -1), np.sum(normals * dirs, -1)) / flat
    g = np.clip(np.rint(128 * s), 0, 255).astype(np.uint8)
    return np.repeat(g[..., None], 3, -1)


def png(tile: np.ndarray) -> bytes:
    from PIL import Image  # noqa: PLC0415
    buf = io.BytesIO()
    Image.fromarray(np.ascontiguousarray(tile), "RGB").save(buf, "PNG", optimize=True)
    return buf.getvalue()


def tile_aux(heights_img: np.ndarray, body: str, out: Path, *, radius_m: float, source: dict,
             max_level: int | None = None, log=print) -> dict:
    """Write out/<body>/aux/... from an equirectangular float32 (H, W, 1) height raster (metres above the
    reference sphere) and add channel `aux` to out/<body>/index.json (which bodytiles.tile_body wrote first).
    The aux levels are 0..min(colour top, the raster's top, max_level)."""
    root = out / body
    index = json.loads((root / "index.json").read_text(encoding="utf-8"))
    h, w = heights_img.shape[:2]
    auto = bt.top_level(w, h)
    top = min(auto, max(index["channels"]["color"]["levels"]))
    if max_level is not None:
        top = max(0, min(top, max_level))
    log(f"{body} aux: heights {w} x {h}; finest level they support {auto}; building levels 0..{top}"
        f" (radius {radius_m:.0f} m, vertical exaggeration {contract.AUX_VERTICAL_EXAGGERATION:g})")
    mips = bt.build_mips(heights_img.astype(np.float32))
    faces = [bt.render_face(mips, f, bt.face_px(top)) for f in range(6)]
    del mips
    lo = float(min(f.min() for f in faces))
    hi = float(max(f.max() for f in faces))
    scale = max(hi - lo, 1e-3) / 255.0
    levels = {}
    for level in range(top, -1, -1):
        if level < top:
            faces = [bt.halve(f) for f in faces]
        hpad, dpad, npad = level_normals(faces, radius_m)
        if level == min(bt.CONTACT_LEVEL, top):
            shades = [hillshade(npad[f][1:-1, 1:-1], dpad[f][1:-1, 1:-1]) for f in range(6)]
            bt.contact_sheet(shades).save(out / f"{body}_aux_contact.png", optimize=True)
        t = 1 << level
        bits = [False] * (6 * t * t)
        count = size = 0
        for f in range(6):
            enc = encode_aux(npad[f], dpad[f], hpad[f], f, lo, scale)
            d = root / "aux" / str(level) / str(f)
            d.mkdir(parents=True, exist_ok=True)
            for y, x, tile in bt.cut(enc):
                data = png(tile)
                (d / f"{y}_{x}.png").write_bytes(data)
                bits[f * t * t + y * t + x] = True
                count += 1
                size += len(data)
        levels[level] = {"bits": bt.bitmap(bits), "tiles": count, "bytes": size}
        log(f"  aux level {level}: {count} tiles, {size:,} bytes")
    log(f"  aux total: {sum(v['tiles'] for v in levels.values())} tiles, "
        f"{sum(v['bytes'] for v in levels.values()):,} bytes; heights {lo:.0f} .. {hi:.0f} m")
    order = sorted(levels)
    index["channels"]["aux"] = {
        "extension": contract.TILES1_EXTENSION["aux"],
        "media_type": "image/png",
        "colour_space": "none (data: decode without colour conversion)",
        "encoding": "R,G: tangent-space normal x, y = (v - 128) / 127, z = sqrt(1 - x^2 - y^2); T = normalize(r - "
                    "(r.d) d), B = d x T, N = d (r the face's right axis, d the unit direction); "
                    "B channel: height_m = height.offset_m + height.scale_m * v",
        "height": {"offset_m": lo, "scale_m": scale, "reference_radius_m": radius_m,
                   "min_m": lo, "max_m": hi},
        "vertical_exaggeration": contract.AUX_VERTICAL_EXAGGERATION,
        "source_level_max": auto,
        "source": source,
        "levels": order,
        "presence": {str(k): levels[k]["bits"] for k in order},
        "tiles": {str(k): levels[k]["tiles"] for k in order},
        "bytes": {str(k): levels[k]["bytes"] for k in order},
        "simulated_fraction": None,
    }
    (root / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return index


# ---------------------------------------------------------------- fetching and probing

def fetch_elevation(body: str, report, *, sha1: str | None = None) -> tuple[np.ndarray, dict]:
    """The pinned elevation product of a body as heights (H, W, 1) float32 metres, with its source lines."""
    from tools.universe.builders.nearby import adapter, net  # noqa: PLC0415
    e = ELEVATION[body]
    want = e["sha1"] or sha1
    report.check(f"{body} elevation: a sha1 to check against", bool(want),
                 "pinned in code" if e["sha1"] else ("given on the command line, NOT yet pinned in code" if sha1
                                                     else "none: run bodyrelief.py --probe --hash"))
    report.gate()
    label_text = net.fetch(e["label_url"], timeout=120.0, retries=3, max_bytes=2_000_000).decode("latin-1")
    label = parse_pds3_label(label_text)
    data, was_cached = net.cached(adapter.cache_dir(), f"elevation:{e['image_url']}:{want}", ".bin",
                                  lambda: net.fetch(e["image_url"], timeout=1800.0, retries=3,
                                                    max_bytes=e["max_source_bytes"]))
    got = hashlib.sha1(data).hexdigest()
    report.check(f"{body} elevation: the pinned product", got == want,
                 f"sha1 {got}, {len(data):,} bytes{' (cached)' if was_cached else ''}")
    report.gate()
    heights, info = read_pds3_raster(label, data)
    source = {"title": e["title"], "url": e["image_url"], "label": e["label_url"], "sha1": got, "bytes": len(data),
              "size": info["size"], "values": info["note"],
              "license": e["license"] or "TO VERIFY ON A RUNNER (not yet read by a person)",
              "credit_id": e["credit_id"], "credit": e["credit"], "accuracy": e["accuracy"],
              "pinned": bool(e["sha1"])}
    return heights, source


def probe(log=print, *, do_hash: bool = False) -> int:
    from tools.universe.builders import globes  # noqa: PLC0415
    from tools.universe.builders.nearby import net  # noqa: PLC0415
    for body, c in CANDIDATES.items():
        log(f"{body} elevation candidates:")
        for url in c["pds_directories"]:
            try:
                html = net.fetch(url, timeout=60.0, retries=2, max_bytes=5_000_000).decode("utf-8", "replace")
                links = sorted(set(re.findall(r'href="([^"?]+\.(?:img|lbl|tif|xml|jp2))"', html, re.I)))
                log(f"  [ ok ] {url}: {len(links)} files")
                for link in links[:60]:
                    log(f"         {link}")
            except Exception as err:  # noqa: BLE001  (a probe reports and carries on)
                log(f"  [FAIL] {url}: {str(err)[:200]}")
        e = ELEVATION[body]
        try:
            label = parse_pds3_label(net.fetch(e["label_url"], timeout=60.0, retries=2,
                                               max_bytes=2_000_000).decode("latin-1"))
            keys = ("LINES", "LINE_SAMPLES", "SAMPLE_TYPE", "SAMPLE_BITS", "SCALING_FACTOR", "OFFSET", "UNIT",
                    "A_AXIS_RADIUS", "MAP_RESOLUTION", "WESTERNMOST_LONGITUDE", "EASTERNMOST_LONGITUDE",
                    "POSITIVE_LONGITUDE_DIRECTION", "PRODUCER_ID", "PRODUCER_FULL_NAME", "DATA_SET_ID", "OBJECTS")
            log(f"  [ ok ] label {e['label_url']}")
            for k in keys:
                if k in label:
                    log(f"         {k} = {label[k]}")
            log(f"         expected image bytes {int(_num(label, 'LINES')) * int(_num(label, 'LINE_SAMPLES')) * int(_num(label, 'SAMPLE_BITS')) // 8:,}")
        except Exception as err:  # noqa: BLE001
            log(f"  [FAIL] label {e['label_url']}: {str(err)[:200]}")
        if do_hash:
            try:
                data = net.fetch(e["image_url"], timeout=1800.0, retries=2, max_bytes=e["max_source_bytes"])
                log(f"  [ ok ] {e['image_url']}: {len(data):,} bytes, sha1 {hashlib.sha1(data).hexdigest()}")
            except Exception as err:  # noqa: BLE001
                log(f"  [FAIL] {e['image_url']}: {str(err)[:200]}")
        for url in c["urls"]:
            try:
                req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": net.USER_AGENT})
                with urllib.request.urlopen(req, timeout=60) as r:
                    log(f"  [ ok ] {url}: {r.headers.get('Content-Length')} bytes, {r.headers.get('Content-Type')},"
                        f" Last-Modified {r.headers.get('Last-Modified')}")
            except Exception as err:  # noqa: BLE001
                log(f"  [FAIL] {url}: {str(err)[:200]}")
        for url in c.get("terms_urls", []):
            try:
                html = net.fetch(url, timeout=60.0, retries=1, max_bytes=3_000_000).decode("utf-8", "replace")
                text = re.sub(r"\s+", " ", re.sub(r"<(script|style)\b.*?</\1>|<[^>]+>", " ", html, flags=re.S | re.I))
                hits = [t.strip() for t in re.split(r"(?<=[.!?]) ", text)
                        if re.search(r"copyright|public domain|restrict|free of|cite|citation|acknowledg", t, re.I)]
                log(f"  [ ok ] terms {url}: {len(hits)} sentences")
                for t in hits[:25]:
                    log(f"      | {t[:400]}")
            except Exception as err:  # noqa: BLE001
                log(f"  [FAIL] terms {url}: {str(err)[:200]}")
        for words in c["commons_searches"]:
            try:
                found = globes.commons({"action": "query", "list": "search", "srnamespace": "6", "srlimit": "8",
                                        "srsearch": words})
                hits = [h["title"] for h in found.get("query", {}).get("search", [])]
                log(f"  Commons search '{words}': {len(hits)} files")
                for page in globes.file_info(hits) if hits else []:
                    globes.describe(page, log)
            except Exception as err:  # noqa: BLE001
                log(f"  [FAIL] Commons '{words}': {str(err)[:200]}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--probe", action="store_true", help="list the elevation candidates and their labels")
    parser.add_argument("--hash", action="store_true", help="with --probe: download the chosen product, print its sha1")
    args = parser.parse_args(argv)
    if args.probe:
        return probe(do_hash=args.hash)
    parser.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
