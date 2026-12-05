"""Make the Moon tile fixture (tests/fixtures/universe-tiles/moon, meta-tiles-moon.json): colour + aux (relief).

A FIXTURE, not a map: the colour is the published 1024 px Moon picture (universe/u-20261204-d444c1e/moon_color_1024.jpg)
enlarged to 2048 x 1024 so the tiles have two levels (0 and 1, like the Earth fixture); the heights are made up
here: a flat sphere with one smooth dome (DOME: 5 km high, Gaussian sigma 2.5 degrees, at 25 E 15 N) and one
bowl crater with a rim (CRATER: 3 km deep, radius 4 degrees, at 20 W 10 S). The browser suite checks that the
dome is lit on its sunward side. Both channels carry the test licences ("test picture", "test heights").

  python3 tests/fixtures/universe-tiles/make_moon.py      (from the repository root; numpy and Pillow)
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
DOME = {"lon": 25.0, "lat": 15.0, "height_m": 5000.0, "sigma_deg": 2.5}
CRATER = {"lon": -20.0, "lat": -10.0, "depth_m": 3000.0, "radius_deg": 4.0}


def heights(w: int, h: int) -> np.ndarray:
    lon = (np.arange(w) + 0.5) / w * 360.0 - 180.0
    lat = 90.0 - (np.arange(h) + 0.5) / h * 180.0
    lon, lat = np.meshgrid(lon, lat)

    def sep(lon0: float, lat0: float) -> np.ndarray:   # great-circle angle, degrees
        a, b, a0, b0 = map(np.radians, (lon, lat, lon0, lat0))
        c = np.sin(b) * np.sin(b0) + np.cos(b) * np.cos(b0) * np.cos(a - a0)
        return np.degrees(np.arccos(np.clip(c, -1, 1)))

    s = sep(DOME["lon"], DOME["lat"])
    z = DOME["height_m"] * np.exp(-0.5 * (s / DOME["sigma_deg"]) ** 2)
    u = sep(CRATER["lon"], CRATER["lat"]) / CRATER["radius_deg"]
    bowl = np.where(u < 1, -CRATER["depth_m"] * (1 - u * u), 0.0)
    rim = 0.25 * CRATER["depth_m"] * np.exp(-0.5 * ((u - 1) / 0.15) ** 2)
    return (z + bowl + rim).astype(np.float32)


def main() -> int:
    work = Path(tempfile.mkdtemp())
    try:
        src = Image.open(ROOT / "universe/u-20261204-d444c1e/moon_color_1024.jpg").convert("RGB")
        src.resize((2048, 1024), Image.Resampling.LANCZOS).save(work / "moon_color_2048.png")
        np.save(work / "moon_heights_2048.npy", heights(2048, 1024))
        env = {**os.environ, "UNIVERSE_OUT": str(work / "out"), "PYTHONPATH": str(ROOT)}
        subprocess.run([sys.executable, "tools/universe/builders/bodytiles.py", "--from-file", str(work / "moon_color_2048.png"),
                        "--name", "moon", "--aux", "--heights-from-file", str(work / "moon_heights_2048.npy"),
                        "--radius-m", "1737400"], cwd=ROOT, env=env, check=True)
        folder = work / "out/bodytiles/moon"
        index = json.loads((folder / "index.json").read_text(encoding="utf-8"))
        index["frame"] = "Moon body-fixed (mean Earth / polar axis): longitude 0 facing Earth, east positive; +Z the north pole"
        (folder / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        if (HERE / "moon").exists():
            shutil.rmtree(HERE / "moon")
        shutil.copytree(folder, HERE / "moon")
        sys.path.insert(0, str(ROOT))
        from tools.universe import tiles1  # noqa: PLC0415
        entry = tiles1.describe(HERE / "moon", {"layer": "moon_tiles", "license": "test picture; test heights", "credit_ids": []})
        (HERE / "meta-tiles-moon.json").write_text(json.dumps({"tiles": [entry]}, indent=1) + "\n", encoding="utf-8")
        print(f"moon fixture: {entry['count']} tiles, {entry['tile_bytes']:,} bytes")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
