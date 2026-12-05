"""Add the `earthx` channel (night lights, water, simulated mask) to the Earth tile fixture (tests/fixtures/universe-tiles/earth)
and rewrite meta-tiles.json for it.

A FIXTURE, not a map. The colour tiles already there (bodytiles.py from the published 2048 px Earth picture,
universe/u-20261204-d444c1e/earth_color_2048.jpg) are kept as they are; this runs bodytiles.py --earthx on the same
picture and takes only the new channel:
  - lights: MADE UP here: a warm glow round each place in CITIES (real places, made-up brightness), drawn on land only,
    plus one made-up cluster FLAGGED SIMULATED in the simulated mask (SIMULATED: in the Sahara, where there is no
    such city), so the browser suite can check that "Real data only" drops it;
  - water: DERIVED from the colour picture by bodyearthx.WATER_RULE (the rule the real build uses until a land/water
    product is pinned).
Every source carries the test licence ("test picture").

  python3 tests/fixtures/universe-tiles/make_earth.py      (from the repository root; numpy and Pillow)
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
COLOUR = ROOT / "universe/u-20261204-d444c1e/earth_color_2048.jpg"
# (lon, lat, brightness 0..1, radius in degrees): places are real, numbers made up for the fixture.
CITIES = [
    (-74.0, 40.7, 1.0, 1.2), (-87.6, 41.9, 0.8, 0.9), (-118.2, 34.0, 0.9, 1.1), (-122.4, 37.8, 0.6, 0.7),
    (-95.4, 29.8, 0.7, 0.8), (-80.2, 25.8, 0.6, 0.6), (-77.0, 38.9, 0.7, 0.8), (-84.4, 33.7, 0.6, 0.7),
    (-99.1, 19.4, 0.8, 0.9), (-46.6, -23.5, 0.9, 1.0), (-43.2, -22.9, 0.7, 0.7), (-58.4, -34.6, 0.7, 0.8),
    (-0.1, 51.5, 0.9, 0.9), (2.35, 48.9, 0.8, 0.8), (13.4, 52.5, 0.6, 0.6), (4.9, 52.4, 0.7, 0.8),
    (6.8, 51.2, 0.8, 0.9), (12.5, 41.9, 0.6, 0.6), (9.2, 45.5, 0.7, 0.7), (-3.7, 40.4, 0.6, 0.6),
    (37.6, 55.8, 0.8, 0.9), (31.2, 30.0, 0.8, 0.8), (31.3, 27.0, 0.5, 0.5), (32.6, 25.7, 0.4, 0.4),
    (28.9, 41.0, 0.7, 0.7), (51.4, 35.7, 0.6, 0.6), (55.3, 25.2, 0.6, 0.5), (46.7, 24.7, 0.6, 0.6),
    (3.4, 6.5, 0.5, 0.6), (28.0, -26.2, 0.6, 0.7), (36.8, -1.3, 0.3, 0.4), (72.9, 19.1, 0.8, 0.8),
    (77.2, 28.6, 0.8, 0.9), (88.4, 22.6, 0.7, 0.8), (80.3, 13.1, 0.5, 0.6), (77.6, 13.0, 0.5, 0.6),
    (90.4, 23.8, 0.6, 0.6), (100.5, 13.8, 0.6, 0.7), (106.8, -6.2, 0.7, 0.8), (103.8, 1.35, 0.6, 0.4),
    (121.5, 31.2, 0.9, 1.0), (116.4, 39.9, 0.9, 1.0), (113.3, 23.1, 0.9, 1.0), (114.1, 22.4, 0.7, 0.5),
    (104.1, 30.7, 0.6, 0.7), (126.98, 37.6, 0.9, 0.9), (139.7, 35.7, 1.0, 1.1), (135.5, 34.7, 0.8, 0.8),
    (121.0, 14.6, 0.6, 0.6), (151.2, -33.9, 0.6, 0.7), (145.0, -37.8, 0.5, 0.6), (174.8, -36.8, 0.3, 0.4),
]
SIMULATED = (10.0, 23.0, 0.8, 1.6)   # a made-up cluster in the Sahara, flagged simulated in the mask


def sep(lon, lat, lon0, lat0):
    a, b, a0, b0 = map(np.radians, (lon, lat, lon0, lat0))
    c = np.sin(b) * np.sin(b0) + np.cos(b) * np.cos(b0) * np.cos(a - a0)
    return np.degrees(np.arccos(np.clip(c, -1, 1)))


def pictures(w: int, h: int, land: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    lon = (np.arange(w) + 0.5) / w * 360.0 - 180.0
    lat = 90.0 - (np.arange(h) + 0.5) / h * 180.0
    lon, lat = np.meshgrid(lon, lat)
    rng = np.random.default_rng(7)
    light = np.zeros((h, w))
    for lon0, lat0, b, r in CITIES:
        s = sep(lon, lat, lon0, lat0)
        # A bright core and a speckled, fading suburb (towns), on land only.
        speck = rng.random((h, w)) ** 3
        light += b * (np.exp(-0.5 * (s / (0.3 * r)) ** 2) + 0.5 * speck * np.exp(-0.5 * (s / r) ** 2))
    s = sep(lon, lat, SIMULATED[0], SIMULATED[1])
    fake = SIMULATED[2] * np.exp(-0.5 * (s / (0.4 * SIMULATED[3])) ** 2)
    light = np.clip(light * land + fake, 0, 1)
    # Stored as a picture: sRGB-coded grey, warm like the real composite's lights.
    g = np.where(light <= 0.0031308, 12.92 * light, 1.055 * light ** (1 / 2.4) - 0.055)
    rgb = np.clip(np.rint(255 * np.stack([g, 0.85 * g, 0.6 * g], -1)), 0, 255).astype(np.uint8)
    sim = np.where(s < 2.2 * SIMULATED[3], 255, 0).astype(np.uint8)
    return rgb, np.repeat(sim[..., None], 3, -1)


def main() -> int:
    sys.path.insert(0, str(ROOT))
    from tools.universe import tiles1  # noqa: PLC0415
    from tools.universe.builders import bodyearthx as bx  # noqa: PLC0415
    work = Path(tempfile.mkdtemp())
    try:
        colour = np.asarray(Image.open(COLOUR).convert("RGB"))
        land = bx.water_from_colour(colour)[..., 0] == 0
        lights, sim = pictures(colour.shape[1], colour.shape[0], land)
        Image.fromarray(lights).save(work / "earth_lights_test.png")
        Image.fromarray(sim).save(work / "earth_simulated_test.png")
        env = {**os.environ, "UNIVERSE_OUT": str(work / "out"), "PYTHONPATH": str(ROOT)}
        subprocess.run([sys.executable, "tools/universe/builders/bodytiles.py", "--from-file", str(COLOUR), "--name", "earth",
                        "--earthx", "--lights-from-file", str(work / "earth_lights_test.png"),
                        "--simulated-from-file", str(work / "earth_simulated_test.png")], cwd=ROOT, env=env, check=True)
        built = json.loads((work / "out/bodytiles/earth/index.json").read_text(encoding="utf-8"))
        index_path = HERE / "earth" / "index.json"
        index = json.loads(index_path.read_text(encoding="utf-8"))
        index["channels"]["earthx"] = built["channels"]["earthx"]
        index.pop("tiles_sha256", None)
        if (HERE / "earth" / "earthx").exists():
            shutil.rmtree(HERE / "earth" / "earthx")
        shutil.copytree(work / "out/bodytiles/earth/earthx", HERE / "earth" / "earthx")
        index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        meta_path = HERE / "meta-tiles.json"
        old = json.loads(meta_path.read_text(encoding="utf-8"))["tiles"][0]
        entry = tiles1.describe(HERE / "earth", {"layer": "earth_tiles", "license": old["license"], "credit_ids": old["credit_ids"]})
        meta_path.write_text(json.dumps({"tiles": [entry]}, indent=1) + "\n", encoding="utf-8")
        print(f"earth fixture: {entry['count']} tiles, {entry['tile_bytes']:,} bytes")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
