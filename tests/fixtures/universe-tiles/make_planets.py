"""Make the planet tile fixtures (tests/fixtures/universe-tiles/jupiter, pluto, meta-tiles-planets.json).

FIXTURES, not maps: made-up pictures, cut by the real builder (bodytiles.py --from-file) with the conventions the
published maps have, so the app's whole path is tested: the builder turns them to the app's frame, the app puts them on
the body's IAU frame and spheroid.

- jupiter: an OBLATE planet (c / a = 66854 / 71492). 2048 x 1024, WEST-positive longitude centred on 0 and
  PLANETOGRAPHIC latitude, like the Cassini map (PIA07782). Soft grey-tan zonal bands, and coloured discs (MARKS,
  radius 3 degrees) placed by PLANETOCENTRIC latitude and east longitude: the browser suite looks for each where
  universeProject puts that planetocentric point on the spheroid.
- pluto: a body with an UNIMAGED area. 2048 x 1024, east-positive longitude centred on 180 (like the New Horizons
  mosaic), planetocentric; everything south of 30 S is pure black (no data: the builder measures it, 25% of the
  sphere, and writes unimaged_fraction per tile); a mid-tone surface north of it with discs (PLUTO_MARKS).

Both carry the licence "test picture" and no credit. Levels 0 and 1.

  python3 tests/fixtures/universe-tiles/make_planets.py      (from the repository root; numpy and Pillow)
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
W, H = 2048, 1024
JUPITER_Q = 66854.0 / 71492.0
# name: (east longitude, planetocentric latitude, RGB)
MARKS = {"red": (-60.0, -20.0, (230, 30, 30)), "green": (30.0, 45.0, (30, 200, 40)),
         "blue": (0.0, 0.0, (40, 60, 230)), "white": (120.0, -60.0, (255, 255, 255))}
PLUTO_MARKS = {"magenta": (0.0, 20.0, (220, 40, 220)), "cyan": (180.0, 0.0, (40, 220, 220))}
RADIUS_DEG = 3.0
SOUTH_EDGE = -30.0


def sep(lon, lat, lon0, lat0):
    """Great-circle angle, degrees."""
    a, b, a0, b0 = map(np.radians, (lon, lat, lon0, lat0))
    c = np.sin(b) * np.sin(b0) + np.cos(b) * np.cos(b0) * np.cos(a - a0)
    return np.degrees(np.arccos(np.clip(c, -1, 1)))


def jupiter() -> np.ndarray:
    # Source pixel centres: west longitude (0 at the centre, growing to the right), planetographic latitude.
    west = (np.arange(W) + 0.5) / W * 360.0 - 180.0
    lat_g = 90.0 - (np.arange(H) + 0.5) / H * 180.0
    west, lat_g = np.meshgrid(west, lat_g)
    lon = -west                                           # east longitude
    lat = np.degrees(np.arctan(JUPITER_Q ** 2 * np.tan(np.radians(lat_g))))   # planetocentric
    band = 0.5 + 0.5 * np.sin(np.radians(lat) * 9.0)
    img = np.stack([150 + 50 * band, 140 + 40 * band, 120 + 30 * band], -1)
    for lon0, lat0, rgb in MARKS.values():
        m = sep(lon, lat, lon0, lat0) < RADIUS_DEG
        img[m] = rgb
    return np.clip(np.rint(img), 0, 255).astype(np.uint8)


def pluto() -> np.ndarray:
    # East-positive longitude centred on 180: the left edge is 0 E, the centre 180 E.
    lon = (np.arange(W) + 0.5) / W * 360.0
    lat = 90.0 - (np.arange(H) + 0.5) / H * 180.0
    lon, lat = np.meshgrid(lon, lat)
    base = 0.5 + 0.2 * np.cos(np.radians(lon) * 2.0) * np.cos(np.radians(lat))
    img = np.stack([200 * base, 170 * base, 140 * base], -1)
    for lon0, lat0, rgb in PLUTO_MARKS.values():
        img[sep(lon, lat, lon0, lat0) < RADIUS_DEG] = rgb
    img[lat < SOUTH_EDGE] = 0
    return np.clip(np.rint(img), 0, 255).astype(np.uint8)


def build(work: Path, body: str, img: np.ndarray, longitude: str, latitude: str, accuracy: str) -> dict:
    Image.fromarray(img).save(work / f"{body}.png")
    env = {**os.environ, "UNIVERSE_OUT": str(work / "out"), "PYTHONPATH": str(ROOT)}
    subprocess.run([sys.executable, "tools/universe/builders/bodytiles.py", "--from-file", str(work / f"{body}.png"),
                    "--name", body, "--longitude", longitude, "--latitude", latitude, "--max-level", "1"],
                   cwd=ROOT, env=env, check=True)
    folder = work / "out/bodytiles" / body
    index = json.loads((folder / "index.json").read_text(encoding="utf-8"))
    index["source"]["accuracy"] = accuracy + (f" {index['source']['accuracy']}" if index["source"].get("accuracy") else "")
    (folder / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    if (HERE / body).exists():
        shutil.rmtree(HERE / body)
    shutil.copytree(folder, HERE / body)
    sys.path.insert(0, str(ROOT))
    from tools.universe import tiles1  # noqa: PLC0415
    entry = tiles1.describe(HERE / body, {"layer": f"{body}_tiles", "license": "test picture", "credit_ids": []})
    print(f"{body} fixture: {entry['count']} tiles, {entry['tile_bytes']:,} bytes")
    return entry


def main() -> int:
    work = Path(tempfile.mkdtemp())
    try:
        entries = [
            build(work, "jupiter", jupiter(), "west_centre_0", "planetographic",
                  "A FIXTURE: made-up bands and marks, west longitude and planetographic latitude like the Cassini map."),
            build(work, "pluto", pluto(), "east_centre_180", "planetocentric",
                  "A FIXTURE: made-up surface; everything south of 30 S is black, as unimaged."),
        ]
        (HERE / "meta-tiles-planets.json").write_text(json.dumps({"tiles": entries}, indent=1) + "\n", encoding="utf-8")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
