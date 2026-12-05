"""Earth's night lights and water for tiles1: the `earthx` channel (docs/universe/FORMATS.md section 6).

Three numbers per texel, on the SAME cube-sphere tiling as `color` (bodytiles.render_face: the same area average,
faces, levels, tiles and 1 px borders), written as 8-bit RGB PNG tiles (data, not a picture):
  R  night lights, relative radiance = (R / 255)^2 (square-root coded, so faint lights keep their steps);
     1 is the source's brightest lights (its 99.99th percentile above the floor), 0 no light;
  G  water: the fraction of the texel that is water (sea, lakes), G / 255;
  B  simulated: the fraction of the texel whose lights or water are simulated (filled, not measured), B / 255.
Every level is the 2 x 2 box average of the one above, in those linear quantities (lights as radiance, not coded).

Sources ("to verify on a runner": the sandbox cannot reach Commons, NASA's eoimages and svs hosts are unreachable
from runners, so Wikimedia Commons is asked, like globes.py). `--probe` lists every candidate with its size, sha1,
licence and credit; nothing is chosen here until a person has read a probe.
  - Night lights: NASA Black Marble 2016, the global composite of cloud-free, moonless nights of 2016 from the
    Suomi NPP VIIRS day/night band (NASA Earth Observatory). It is a picture made for display, not calibrated
    radiance: the lights are taken as its linear brightness above a floor (LIGHTS_FLOOR), stated in index.json.
  - Water: a land/water product on Commons if one can be pinned (WATER); until then the water is DERIVED from the
    Blue Marble colour map the colour tiles are cut from (globes.CHOSEN earth_color) by the rule WATER_RULE, and
    index.json and the card say so ("derived", not a measured mask). On that picture the rule finds 71% of the
    surface water (Earth: about 71%).

  python tools/universe/builders/bodyearthx.py --probe                       # the candidates (network)
  python tools/universe/builders/bodytiles.py --body earth --earthx          # colour + earthx (needs LIGHTS pinned)
  python tools/universe/builders/bodytiles.py --body earth --earthx --lights-title File:X.jpg --lights-sha1 HEX
  python tools/universe/builders/bodytiles.py --from-file earth.png --name earth --earthx --lights-from-file l.png
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
from pathlib import Path

import numpy as np

from tools.universe.builders import bodytiles as bt

CHANNEL = "earthx"
LICENSE_TO_VERIFY = "TO VERIFY ON A RUNNER (not yet read by a person)"

# The night lights, pinned like globes.CHOSEN once a probe has been read. Every None is TO VERIFY ON A RUNNER.
# Until title and sha1 are set the build refuses, unless both are given on the command line (--lights-title,
# --lights-sha1; then index.json says "pinned": false and the body gets no manifest fragment: not publishable).
LIGHTS: dict = {
    # Read on a runner (probe run 47503676500, 5 Dec 2026): 13500 x 6750, 7,813,537 bytes, Commons "Public domain".
    # No Black Marble 2016 global map was found on Commons; this is NASA's 2012 "Earth at night" composite.
    "title": "File:The earth at night.jpg",
    "sha1": "56e946df013b79d2abed501f06d9533b4f75667e",
    "commons_licence": "Public domain",
    "max_source_bytes": 400_000_000,
    "date": "2012",             # the composite's year: nights of April and October 2012, not live
    "license": "U.S. Government work (NASA); public domain, credit requested. Wikimedia Commons states 'Public domain'",
    "credit_id": "nasa_earth_at_night_2012",
    "credit": {
        "short": "NASA Earth at night 2012",
        "text": "Night lights: NASA Earth Observatory / NOAA NGDC, Earth at night 2012, a composite of cloud-free "
                "nights in April and October 2012 from the VIIRS day/night band on the Suomi NPP satellite, "
                "via Wikimedia Commons.",
        "url": None,            # the file's Commons page (the build writes the page it read)
    },
    "accuracy": "City lights as seen on cloud-free nights in 2012 (a composite of that year, not live); "
                "brightness from a display picture, not calibrated radiance.",
}
# Linear-light floor taken off the lights picture (the faint ground and sea of the composite), in 0..1 of the
# picture's linear luminance. None: the build takes the 60th percentile of the picture (most of Earth is unlit)
# and logs the percentiles, so a person can check it against the probe's picture. TO VERIFY on the chosen file.
LIGHTS_FLOOR: float | None = None
LIGHTS_PEAK_PERCENTILE = 99.99

# A land/water product, if one can be pinned (none is yet). "water_is": which pixels mean water, TO VERIFY.
WATER: dict = {"title": None, "sha1": None, "water_is": None, "license": None, "credit_id": None, "credit": None}
WATER_RULE = ("derived from the Blue Marble colour map: a pixel is water where its blue exceeds its red by more "
              "than 8 and is not more than 10 below its green (8-bit sRGB values); the texel's water is the "
              "fraction of such pixels")

CANDIDATES = {
    "lights": {
        # Guesses at titles, for the probe to confirm or deny; the searches find the real ones.
        "titles": ["File:BlackMarble 2016 3km.jpg", "File:BlackMarble 2016 01deg.jpg",
                   "File:Black Marble 2016 - Earth at night.jpg", "File:The earth at night.jpg",
                   "File:Earth at night 2016.jpg"],
        "searches": ["Black Marble 2016", "BlackMarble 2016 VIIRS", "Earth at night 2016 VIIRS global",
                     "Earth city lights 2016 equirectangular", "Black Marble night lights global map"],
    },
    "water": {
        "titles": [],
        "searches": ["Earth land water mask equirectangular", "Earth specular map water", "Blue Marble water mask",
                     "land ocean mask world equirectangular", "Earth ocean mask map"],
    },
}


def pinned(entry: dict) -> bool:
    return bool(entry.get("title") and entry.get("sha1"))


# ---------------------------------------------------------------- the three fields

def srgb_to_linear(v: np.ndarray) -> np.ndarray:
    v = v.astype(np.float32) / 255.0
    return np.where(v <= 0.04045, v / 12.92, ((v + 0.055) / 1.055) ** 2.4).astype(np.float32)


def lights_field(rgb: np.ndarray, floor: float | None = None, log=print) -> tuple[np.ndarray, dict]:
    """(relative lights radiance (H, W, 1) float32 in 0..1, what was done) of a night-lights picture (H, W, 3) uint8:
    its linear luminance less a floor, over its LIGHTS_PEAK_PERCENTILE percentile above that floor."""
    y = np.empty(rgb.shape[:2], np.float32)
    for r0 in range(0, rgb.shape[0], 512):
        lin = srgb_to_linear(rgb[r0:r0 + 512])
        y[r0:r0 + 512] = 0.2126 * lin[..., 0] + 0.7152 * lin[..., 1] + 0.0722 * lin[..., 2]
    sample = y[::4, ::4].ravel()
    pct = {f"{p:g}": float(np.percentile(sample, p)) for p in (50, 60, 90, 99, 99.9, 99.99)}
    f = float(pct["60"] if floor is None else floor)
    above = sample[sample > f] - f
    peak = float(np.percentile(above, LIGHTS_PEAK_PERCENTILE)) if above.size else 1.0
    peak = max(peak, 1e-6)
    log("  lights: linear luminance percentiles " + ", ".join(f"{k}: {v:.5f}" for k, v in pct.items())
        + f"; floor {f:.5f} ({'given' if floor is not None else '60th percentile'}), peak above it {peak:.5f}")
    out = np.clip((y - f) / peak, 0.0, 1.0)[:, :, None]
    lit = float((out > 0.02).mean())
    log(f"  lights: {100 * lit:.2f}% of the picture's pixels above 2% of the peak")
    return out, {"floor_linear": f, "peak_linear": peak, "percentiles_linear": pct, "lit_fraction": lit}


def water_from_colour(rgb: np.ndarray) -> np.ndarray:
    """uint8 (H, W, 1): 255 where WATER_RULE calls the Blue Marble pixel water, else 0."""
    r, g, b = (rgb[..., i].astype(np.int16) for i in range(3))
    return np.where((b > r + 8) & (b >= g - 10), 255, 0).astype(np.uint8)[:, :, None]


def water_from_mask(rgb: np.ndarray, water_is: str) -> np.ndarray:
    """uint8 (H, W, 1) from a land/water picture: water where it is white ('white') or black ('black')."""
    lum = rgb.astype(np.float32).mean(-1)
    water = lum > 127 if water_is == "white" else lum <= 127
    return np.where(water, 255, 0).astype(np.uint8)[:, :, None]


def area_fraction(mask_u8: np.ndarray) -> float:
    """The share of the sphere's area where an equirectangular uint8 (H, W, 1) mask is 255."""
    h = mask_u8.shape[0]
    w = np.cos(np.radians(90 - (np.arange(h) + 0.5) / h * 180))
    return float((mask_u8[..., 0].mean(1) / 255.0 * w).sum() / w.sum())


def encode(lights: np.ndarray, water: np.ndarray, sim: np.ndarray) -> np.ndarray:
    """uint8 (..., 3) earthx pixels from relative lights (0..1, linear), water and simulated fractions (0..1)."""
    out = np.empty(lights.shape[:-1] + (3,), np.uint8)
    out[..., 0] = np.clip(np.rint(255 * np.sqrt(np.clip(lights[..., 0], 0, 1))), 0, 255)
    out[..., 1] = np.clip(np.rint(255 * water[..., 0]), 0, 255)
    out[..., 2] = np.clip(np.rint(255 * sim[..., 0]), 0, 255)
    return out


def decode(px: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(relative lights, water fraction, simulated fraction) of earthx pixels (..., 3) uint8."""
    v = px.astype(np.float64) / 255.0
    return v[..., 0] ** 2, v[..., 1], v[..., 2]


def night_sheet(faces_lights: list[np.ndarray], faces_water: list[np.ndarray]):
    """A picture for a person (not part of the format): lights warm on black, water a dim blue."""
    out = []
    for li, wa in zip(faces_lights, faces_water):
        g = np.sqrt(np.clip(li[..., 0], 0, 1))
        rgb = np.stack([g, 0.8 * g, 0.5 * g], -1) + wa[..., :1] / 255.0 * np.array([0.0, 0.05, 0.15])
        out.append(np.clip(np.rint(255 * rgb), 0, 255).astype(np.uint8))
    return bt.contact_sheet(out)


def png(tile: np.ndarray) -> bytes:
    from PIL import Image  # noqa: PLC0415
    buf = io.BytesIO()
    Image.fromarray(np.ascontiguousarray(tile), "RGB").save(buf, "PNG", optimize=True)
    return buf.getvalue()


# ---------------------------------------------------------------- the channel

def tile_earthx(lights_img: np.ndarray, water_img: np.ndarray, body: str, out: Path, *, sources: dict,
                lights_info: dict, water_info: dict, sim_img: np.ndarray | None = None,
                max_level: int | None = None, log=print) -> dict:
    """Write out/<body>/earthx/... and add channel `earthx` to out/<body>/index.json (bodytiles.tile_body wrote it
    first). lights_img: float32 (H, W, 1) relative radiance 0..1; water_img, sim_img: uint8 (H, W, 1), 255 = water /
    simulated (sim_img None: nothing simulated). Levels 0..min(colour top, the finer of the two sources' tops,
    max_level): the coarser source is resampled (bilinear) to the finer one's level; index.json says which."""
    root = out / body
    index = json.loads((root / "index.json").read_text(encoding="utf-8"))
    lights_top = bt.top_level(lights_img.shape[1], lights_img.shape[0])
    water_top = bt.top_level(water_img.shape[1], water_img.shape[0])
    top = min(max(index["channels"]["color"]["levels"]), max(lights_top, water_top))
    if max_level is not None:
        top = max(0, min(top, max_level))
    n = bt.face_px(top)
    log(f"{body} earthx: lights {lights_img.shape[1]} x {lights_img.shape[0]} (top level {lights_top}), water "
        f"{water_img.shape[1]} x {water_img.shape[0]} (top level {water_top}); building levels 0..{top}")

    def faces_of(img):
        mips = bt.build_mips(img)
        faces = [bt.render_face(mips, f, n) for f in range(6)]
        del mips
        return faces

    fl = faces_of(lights_img.astype(np.float32))
    fw = [f.astype(np.float32) / 255.0 for f in faces_of(water_img)]
    fs = [f.astype(np.float32) / 255.0 for f in faces_of(sim_img)] if sim_img is not None else \
        [np.zeros((n, n, 1), np.float32) for _ in range(6)]
    levels, sim_levels = {}, {}
    for level in range(top, -1, -1):
        if level < top:
            fl, fw, fs = ([bt.halve(f) for f in faces] for faces in (fl, fw, fs))
        if level == min(bt.CONTACT_LEVEL, top):
            night_sheet(fl, [np.rint(255 * f) for f in fw]).save(out / f"{body}_earthx_contact.png", optimize=True)
        t = 1 << level
        bits = [False] * (6 * t * t)
        sim_tiles = np.zeros(6 * t * t, np.uint8)
        count = size = 0
        pads = [bt.pad_faces(faces) for faces in (fl, fw, fs)]
        for f in range(6):
            enc = encode(pads[0][f], pads[1][f], pads[2][f])
            d = root / CHANNEL / str(level) / str(f)
            d.mkdir(parents=True, exist_ok=True)
            for y, x, tile in bt.cut(enc):
                data = png(tile)
                (d / f"{y}_{x}.png").write_bytes(data)
                k = f * t * t + y * t + x
                bits[k] = True
                sim_tiles[k] = int(np.rint(255 * (tile[1:-1, 1:-1, 2] > 0).mean()))
                count += 1
                size += len(data)
        levels[level] = {"bits": bt.bitmap(bits), "tiles": count, "bytes": size}
        sim_levels[level] = sim_tiles
        log(f"  earthx level {level}: {count} tiles, {size:,} bytes")
    log(f"  earthx total: {sum(v['tiles'] for v in levels.values())} tiles, "
        f"{sum(v['bytes'] for v in levels.values()):,} bytes")
    order = sorted(levels)
    any_sim = any(int(v.max()) > 0 for v in sim_levels.values())
    import base64  # noqa: PLC0415
    index["channels"][CHANNEL] = {
        "extension": "png",
        "media_type": "image/png",
        "colour_space": "none (data: decode without colour conversion)",
        "encoding": "R: night lights, relative radiance = (R / 255)^2 (1 = the source's brightest lights); "
                    "G: water fraction of the texel = G / 255; B: simulated fraction of the texel = B / 255 "
                    "(0: measured, or derived from measurements by a stated rule)",
        "lights": {"date": sources["lights"].get("date"), "relative_to": f"the source's {LIGHTS_PEAK_PERCENTILE} "
                   "percentile above its floor", "source_level_max": lights_top, **lights_info},
        "water": {"source_level_max": water_top, **water_info},
        "source_level_max": max(lights_top, water_top),
        "sources": sources,
        "levels": order,
        "presence": {str(k): levels[k]["bits"] for k in order},
        "tiles": {str(k): levels[k]["tiles"] for k in order},
        "bytes": {str(k): levels[k]["bytes"] for k in order},
        "simulated_fraction": {str(k): base64.b64encode(sim_levels[k].tobytes()).decode("ascii") for k in order}
        if any_sim else None,
    }
    (root / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return index


# ---------------------------------------------------------------- fetching and probing

def fetch_commons(entry: dict, title: str, sha1: str, report, what: str) -> tuple[bytes, dict]:
    """A Commons original by title, checked against a sha1, cached on disk; with its page and stated licence."""
    from tools.universe.builders import globes  # noqa: PLC0415
    from tools.universe.builders.nearby import adapter, net  # noqa: PLC0415
    ii = globes.file_info([title])[0]["imageinfo"][0]
    licence = globes.plain(ii.get("extmetadata", {}).get("LicenseShortName", {}).get("value", ""))
    report.check(f"{what}: Commons states the licence", bool(licence) and licence == entry.get("commons_licence", licence),
                 licence or "none stated")
    data, was_cached = net.cached(adapter.cache_dir(), f"commons:{title}:{sha1}", ".bin",
                                  lambda: net.fetch(ii["url"], timeout=900.0, retries=3,
                                                    max_bytes=entry.get("max_source_bytes", 400_000_000)))
    got = hashlib.sha1(data).hexdigest()
    report.check(f"{what}: the pinned original", got == sha1,
                 f"sha1 {got}, {len(data):,} bytes{' (cached)' if was_cached else ''}")
    report.gate()
    return data, {"title": title, "url": ii["descriptionurl"], "sha1": got, "bytes": len(data),
                  "commons_licence": licence}


def fetch_lights(report, *, title: str | None = None, sha1: str | None = None) -> tuple[np.ndarray, dict]:
    """The night-lights picture (H, W, 3) uint8 and its source lines: the pinned LIGHTS, or a title and sha1
    given on the command line (then "pinned": false: not publishable)."""
    want_title, want_sha1 = LIGHTS["title"] or title, LIGHTS["sha1"] or sha1
    report.check("night lights: a Commons file and sha1 to check against", bool(want_title and want_sha1),
                 "pinned in code" if pinned(LIGHTS) else ("given on the command line, NOT yet pinned in code"
                                                          if want_title and want_sha1
                                                          else "none: run bodyearthx.py --probe"))
    report.gate()
    data, src = fetch_commons(LIGHTS, want_title, want_sha1, report, "night lights")
    img = bt.load_picture(data)
    report.check("night lights: equirectangular, 2:1", img.shape[1] == 2 * img.shape[0], f"{img.shape[1]} x {img.shape[0]}")
    report.gate()
    credit = {**LIGHTS["credit"], "url": LIGHTS["credit"]["url"] or src["url"]}
    return img, {**src, "size": f"{img.shape[1]} x {img.shape[0]}", "date": LIGHTS["date"],
                 "license": LIGHTS["license"] or LICENSE_TO_VERIFY, "credit_id": LIGHTS["credit_id"], "credit": credit,
                 "accuracy": LIGHTS["accuracy"], "pinned": pinned(LIGHTS)}


def probe(log=print) -> int:
    from tools.universe.builders import globes  # noqa: PLC0415
    for what, c in CANDIDATES.items():
        log(f"{CHANNEL} {what} candidates:")
        try:
            for page in globes.file_info(c["titles"]) if c["titles"] else []:
                globes.describe(page, log)
        except Exception as err:  # noqa: BLE001  (a probe reports and carries on)
            log(f"  [FAIL] titles: {str(err)[:200]}")
        for words in c["searches"]:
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
    parser.add_argument("--probe", action="store_true", help="list the night-lights and water candidates on Commons")
    args = parser.parse_args(argv)
    if args.probe:
        return probe()
    parser.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
