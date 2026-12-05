"""Earth's clouds for tiles1: the `clouds` channel (docs/universe/FORMATS.md section 6).

One number per texel, on the SAME cube-sphere tiling as `color` (bodytiles.render_face: the same area average,
faces, levels, tiles and 1 px borders), written as 8-bit GREY PNG tiles (data, not a picture):
  cover = V / 255, the cloud cover (opacity) of the texel: 0 clear, 1 opaque cloud.
It is the source picture's grey value over 255 (its brightness, as stored, taken as opacity: NASA's Blue Marble
cloud mosaic is a white-on-black picture made to be laid over the surface map), area-averaged like the colour;
every level is the 2 x 2 box average of the one above. Not a measured optical depth (index.json says so).

ONE snapshot: the app draws these clouds where the picture has them at its stated date and (flagged simulated)
lets them drift slowly about Earth's axis with the app clock; "Real data only" stops the drift.

Source ("to verify on a runner": the sandbox cannot reach Commons, NASA's eoimages and svs hosts are unreachable
from runners, so Wikimedia Commons is asked, like globes.py and bodyearthx.py). `--probe` lists every candidate
with its size, sha1, licence, credit and date; nothing is chosen here until a person has read a probe.
  - NASA's Blue Marble cloud mosaic (Visible Earth, "cloud_combined", 2002 series; MODIS), the clouds that go with
    the Blue Marble colour map already pinned (globes.CHOSEN earth_color). Its date, the size of the file chosen,
    its sha1 and its licence on Commons are all TO VERIFY from a probe.

  python tools/universe/builders/bodyclouds.py --probe                        # the candidates (network)
  python tools/universe/builders/bodytiles.py --body earth --earthx --clouds  # colour + earthx + clouds (needs CLOUDS pinned)
  python tools/universe/builders/bodytiles.py --from-file earth.png --name earth --clouds clouds.png   # offline
  python tools/universe/builders/bodyclouds.py --from-file clouds.png --tiles out/bodytiles   # add to built tiles
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import re
import sys
from pathlib import Path

import numpy as np

from tools.universe.builders import bodytiles as bt

CHANNEL = "clouds"
LICENSE_TO_VERIFY = "TO VERIFY ON A RUNNER (not yet read by a person)"

# The cloud picture, pinned like globes.CHOSEN once a probe has been read. Every None is TO VERIFY ON A RUNNER:
# until title and sha1 are set the build refuses (run --probe, read it, pin here).
CLOUDS: dict = {
    "title": None,              # e.g. "File:....jpg" (a Commons file of NASA's Blue Marble cloud mosaic)
    "sha1": None,               # Commons sha1 of that file, from the probe
    "commons_licence": None,    # the licence Commons states (checked again at build time)
    "max_source_bytes": 400_000_000,
    "date": None,               # the snapshot's date as the source states it (YYYY-MM-DD, YYYY-MM or YYYY): TO VERIFY
    "license": None,            # e.g. "U.S. Government work (NASA); public domain": TO VERIFY
    "credit_id": "nasa_blue_marble_clouds",
    "credit": {
        "short": "NASA Blue Marble clouds",
        "text": "Clouds: NASA Earth Observatory / NASA Goddard Space Flight Center, Blue Marble cloud mosaic "
                "(MODIS), via Wikimedia Commons.",
        "url": None,            # the file's Commons page (the build writes the page it read)
    },
    "accuracy": "Clouds of one moment as the source dates it, not live; their opacity is the picture's brightness, "
                "not a measured optical depth.",
}

CANDIDATES = {
    # Guesses at titles, for the probe to confirm or deny; the searches find the real ones.
    "titles": ["File:Cloud combined 2048.jpg", "File:Cloud combined 8192.jpg", "File:Cloud_combined_2048.jpg",
               "File:Blue Marble clouds.jpg", "File:Earth clouds.jpg", "File:Clouds 8192.jpg"],
    "searches": ["Blue Marble clouds", "cloud combined 2048", "cloud combined 8192", "Blue Marble cloud mosaic",
                 "Earth cloud cover equirectangular", "NASA global clouds map MODIS", "Earth clouds texture map"],
}

# A snapshot date the app can read (js/universe/layers/bodies.js snapshotTimeMs): YYYY, YYYY-MM or YYYY-MM-DD.
DATE_RE = re.compile(r"^\d{4}(-\d{2}(-\d{2})?)?$")


def pinned(entry: dict) -> bool:
    return bool(entry.get("title") and entry.get("sha1"))


# ---------------------------------------------------------------- the field

def cover_field(img: np.ndarray) -> np.ndarray:
    """float32 (H, W, 1) cloud cover 0..1 of a cloud picture (H, W) or (H, W, C) uint8: its grey value / 255
    (the mean of R, G, B for a colour file)."""
    a = img if img.ndim == 3 else img[:, :, None]
    out = np.empty(a.shape[:2] + (1,), np.float32)
    for r0 in range(0, a.shape[0], 512):
        out[r0:r0 + 512, :, 0] = a[r0:r0 + 512].astype(np.float32).mean(-1) / 255.0
    return out


def encode(cover: np.ndarray) -> np.ndarray:
    """uint8 grey pixels (...) from cover (..., 1) in 0..1."""
    return np.clip(np.rint(255 * cover[..., 0]), 0, 255).astype(np.uint8)


def decode(px: np.ndarray) -> np.ndarray:
    """Cloud cover 0..1 of grey pixels."""
    return px.astype(np.float64) / 255.0


def png(tile: np.ndarray) -> bytes:
    from PIL import Image  # noqa: PLC0415
    buf = io.BytesIO()
    Image.fromarray(np.ascontiguousarray(tile), "L").save(buf, "PNG", optimize=True)
    return buf.getvalue()


def cover_fraction(faces: list[np.ndarray]) -> float:
    """The mean cover over the sphere, from cube faces (each texel weighted by its solid angle)."""
    n = faces[0].shape[0]
    c = (np.arange(n) + 0.5) * (2 / n) - 1
    ta, tb = np.meshgrid(np.tan(np.pi / 4 * c), np.tan(np.pi / 4 * c))
    w = (1 + ta ** 2) * (1 + tb ** 2) / (1 + ta ** 2 + tb ** 2) ** 1.5   # solid angle of an equal-angle texel
    return float(sum((f[..., 0] * w).sum() for f in faces) / (6 * w.sum()))


# ---------------------------------------------------------------- the channel

def tile_clouds(cover: np.ndarray, body: str, out: Path, *, source: dict, max_level: int | None = None,
                log=print) -> dict:
    """Write out/<body>/clouds/... and add channel `clouds` to out/<body>/index.json (bodytiles.tile_body wrote it
    first). cover: float32 (H, W, 1) 0..1. Levels 0..min(colour top, the source's top level, max_level)."""
    root = out / body
    index = json.loads((root / "index.json").read_text(encoding="utf-8"))
    src_top = bt.top_level(cover.shape[1], cover.shape[0])
    top = min(max(index["channels"]["color"]["levels"]), src_top)
    if max_level is not None:
        top = max(0, min(top, max_level))
    n = bt.face_px(top)
    log(f"{body} clouds: source {cover.shape[1]} x {cover.shape[0]} (top level {src_top}); building levels 0..{top}")
    mips = bt.build_mips(cover.astype(np.float32))
    faces = [bt.render_face(mips, f, n) for f in range(6)]
    del mips
    fraction = cover_fraction(faces)
    levels = {}
    for level in range(top, -1, -1):
        if level < top:
            faces = [bt.halve(f) for f in faces]
        if level == min(bt.CONTACT_LEVEL, top):
            grey = [np.repeat(encode(f)[..., None], 3, -1) for f in faces]
            bt.contact_sheet(grey).save(out / f"{body}_clouds_contact.png", optimize=True)
        t = 1 << level
        bits = [False] * (6 * t * t)
        count = size = 0
        for f, p in enumerate(bt.pad_faces(faces)):
            d = root / CHANNEL / str(level) / str(f)
            d.mkdir(parents=True, exist_ok=True)
            for y, x, tile in bt.cut(p):
                data = png(encode(tile))
                (d / f"{y}_{x}.png").write_bytes(data)
                bits[f * t * t + y * t + x] = True
                count += 1
                size += len(data)
        levels[level] = {"bits": bt.bitmap(bits), "tiles": count, "bytes": size}
        log(f"  clouds level {level}: {count} tiles, {size:,} bytes")
    log(f"  clouds total: {sum(v['tiles'] for v in levels.values())} tiles, "
        f"{sum(v['bytes'] for v in levels.values()):,} bytes; mean cover {100 * fraction:.1f}% of the sphere")
    order = sorted(levels)
    index["channels"][CHANNEL] = {
        "extension": "png",
        "media_type": "image/png",
        "colour_space": "none (data: decode without colour conversion)",
        "encoding": "grey: cloud cover (opacity) of the texel = V / 255 (0 clear, 1 opaque): the source picture's "
                    "grey value taken as opacity, area-averaged; not a measured optical depth",
        "date": source.get("date"),
        "snapshot": "one moment as the source dates it, not live; any motion the app shows is simulated",
        "cover_fraction": round(fraction, 4),
        "source_level_max": src_top,
        "source": source,
        "levels": order,
        "presence": {str(k): levels[k]["bits"] for k in order},
        "tiles": {str(k): levels[k]["tiles"] for k in order},
        "bytes": {str(k): levels[k]["bytes"] for k in order},
        "simulated_fraction": None,
    }
    (root / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return index


# ---------------------------------------------------------------- fetching, building, probing

def fetch_clouds(report) -> tuple[np.ndarray, dict]:
    """The pinned cloud picture (H, W, C) uint8 and its source lines (refused until CLOUDS is pinned)."""
    from tools.universe.builders import bodyearthx  # noqa: PLC0415
    report.check("clouds: a pinned Commons file and sha1", pinned(CLOUDS),
                 "pinned in code" if pinned(CLOUDS) else "none: run bodyclouds.py --probe, read it, pin CLOUDS")
    report.gate()
    data, src = bodyearthx.fetch_commons(CLOUDS, CLOUDS["title"], CLOUDS["sha1"], report, "clouds")
    img = bt.load_picture(data)
    report.check("clouds: equirectangular, 2:1", img.shape[1] == 2 * img.shape[0], f"{img.shape[1]} x {img.shape[0]}")
    report.check("clouds: a stated date the app can read", bool(CLOUDS["date"] and DATE_RE.match(CLOUDS["date"])),
                 str(CLOUDS["date"]))
    report.gate()
    credit = {**CLOUDS["credit"], "url": CLOUDS["credit"]["url"] or src["url"]}
    return img, {**src, "size": f"{img.shape[1]} x {img.shape[0]}", "date": CLOUDS["date"],
                 "license": CLOUDS["license"] or LICENSE_TO_VERIFY, "credit_id": CLOUDS["credit_id"], "credit": credit,
                 "accuracy": CLOUDS["accuracy"], "pinned": pinned(CLOUDS) and bool(CLOUDS["license"])}


def local_source(path: Path, data: bytes, img: np.ndarray, date: str = "test") -> dict:
    return {"title": path.name, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data),
            "size": f"{img.shape[1]} x {img.shape[0]}", "date": date, "license": "test picture", "credit_id": None,
            "accuracy": "A local test picture: not clouds."}


def build(arg, body: str, out: Path, report_cls, *, from_file: bool, max_level: int | None = None) -> str:
    """bodytiles.py --clouds: the channel for `body` in out/ (its colour tiles written first). With --from-file,
    `arg` is the local cloud picture; else the pinned CLOUDS is fetched. Returns the contact sheet's name."""
    if body != "earth":
        raise SystemExit("--clouds is Earth's channel: use it with --body earth (or --from-file --name earth)")
    if from_file:
        if arg is True:
            raise SystemExit("--clouds with --from-file needs the cloud picture: --clouds clouds.png")
        path = Path(arg)
        data = path.read_bytes()
        img = bt.load_picture(data)
        source = local_source(path, data, img)
    else:
        img, source = fetch_clouds(report_cls("bodyclouds"))
    tile_clouds(cover_field(img), body, out, source=source, max_level=max_level)
    return f"{body}_clouds_contact.png"


def probe(log=print) -> int:
    from tools.universe.builders import globes  # noqa: PLC0415
    log(f"{CHANNEL} candidates (check: equirectangular 2:1, white clouds on black, the date the source states, "
        "the licence):")
    try:
        for page in globes.file_info(CANDIDATES["titles"]):
            globes.describe(page, log)
    except Exception as err:  # noqa: BLE001  (a probe reports and carries on)
        log(f"  [FAIL] titles: {str(err)[:200]}")
    for words in CANDIDATES["searches"]:
        try:
            found = globes.commons({"action": "query", "list": "search", "srnamespace": "6", "srlimit": "10",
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
    parser.add_argument("--probe", action="store_true", help="list the cloud-picture candidates on Commons")
    parser.add_argument("--from-file", type=Path, help="a local equirectangular cloud picture (no network)")
    parser.add_argument("--tiles", type=Path, help="with --from-file: the bodytiles folder holding earth/index.json")
    parser.add_argument("--date", default="test", help="with --from-file: the date written for the snapshot")
    parser.add_argument("--max-level", type=int, default=None, help="cap the finest clouds level")
    args = parser.parse_args(argv)
    if args.probe:
        return probe()
    if args.from_file and args.tiles:
        data = args.from_file.read_bytes()
        img = bt.load_picture(data)
        tile_clouds(cover_field(img), "earth", args.tiles, source=local_source(args.from_file, data, img, args.date),
                    max_level=args.max_level)
        return 0
    parser.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
