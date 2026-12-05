"""Add the `clouds` channel to the Earth tile fixture (tests/fixtures/universe-tiles/earth) and rewrite meta-tiles.json.

A FIXTURE, not clouds. A 2048 x 1024 grey picture MADE UP here, cut by bodyclouds.tile_clouds (the code the real
build runs through bodytiles.py --clouds) onto the colour tiles already there:
  - three sharp-edged discs of full cover for the browser suite (tests/browser/run.mjs, "Earth's clouds"):
    DAY over the Atlantic, SHADOW over the western Sahara (where the Sun is low at the scenario's time), NIGHT over
    Moscow (a fixture city of the earthx channel);
  - soft illustrative cloud fields (smooth blobs) in the Southern Ocean, the Pacific and over Asia, away from the
    places the other Earth scenarios measure;
  - its date, 2025-03-20, is made up so the scenario's clock sits near it; the licence is the test licence.

  python3 tests/fixtures/universe-tiles/make_clouds.py      (from the repository root; numpy and Pillow)
"""

from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
W, H = 2048, 1024
DATE = "2025-03-20"
# (lon, lat, radius in degrees) of the full-cover discs the browser scenario measures.
DISCS = {"day": (-45.0, 10.0, 3.0), "shadow": (-15.0, 20.0, 2.5), "night": (37.6, 55.8, 5.0)}


def sep(lon, lat, lon0, lat0):
    a, b, a0, b0 = map(np.radians, (lon, lat, lon0, lat0))
    c = np.sin(b) * np.sin(b0) + np.cos(b) * np.cos(b0) * np.cos(a - a0)
    return np.degrees(np.arccos(np.clip(c, -1, 1)))


def picture() -> np.ndarray:
    lon = (np.arange(W) + 0.5) / W * 360.0 - 180.0
    lat = 90.0 - (np.arange(H) + 0.5) / H * 180.0
    lon, lat = np.meshgrid(lon, lat)
    # Soft fields: smooth elongated blobs (they compress well), in zones away from the places the scenarios measure.
    rng = np.random.default_rng(11)
    cover = np.zeros((H, W))
    for zlon, zlat in (((-180, -75), (-55, 55)), ((75, 180), (-55, 55)), ((-180, 180), (-65, -45))):
        for _ in range(9):
            lon0, lat0 = rng.uniform(*zlon), rng.uniform(*zlat)
            s, k = rng.uniform(3, 7), rng.uniform(1.5, 3.5)       # size (degrees) and east-west stretch
            dl = (lon - lon0 + 180) % 360 - 180
            cover += 0.9 * np.exp(-0.5 * (((dl * np.cos(np.radians(lat0))) / (k * s)) ** 2 + ((lat - lat0) / s) ** 2))
    # Faded out over the Atlantic, Europe, Africa and the Indian Ocean north of 38 S, where the scenarios measure.
    keep = np.maximum(np.clip(np.maximum((-85 - lon) / 10, (lon - 70) / 10), 0, 1), np.clip((-38 - lat) / 6, 0, 1))
    cover = np.clip(cover, 0, 0.9) * keep
    for lon0, lat0, r in DISCS.values():
        cover = np.where(sep(lon, lat, lon0, lat0) <= r, 1.0, cover)
    return np.clip(np.rint(255 * cover), 0, 255).astype(np.uint8)


def main() -> int:
    sys.path.insert(0, str(ROOT))
    from tools.universe import tiles1  # noqa: PLC0415
    from tools.universe.builders import bodyclouds as bc  # noqa: PLC0415
    grey = picture()
    if (HERE / "earth" / "clouds").exists():
        shutil.rmtree(HERE / "earth" / "clouds")
    source = {"title": "earth_clouds_test.png", "size": f"{W} x {H}", "date": DATE,
              "license": "test picture", "credit_id": None,
              "accuracy": "A made-up test picture: not clouds; its date is made up for the tests."}
    bc.tile_clouds(bc.cover_field(grey), "earth", HERE, source=source)
    (HERE / "earth_clouds_contact.png").unlink(missing_ok=True)
    index_path = HERE / "earth" / "index.json"
    index = json.loads(index_path.read_text(encoding="utf-8"))
    index.pop("tiles_sha256", None)
    index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    meta_path = HERE / "meta-tiles.json"
    old = json.loads(meta_path.read_text(encoding="utf-8"))["tiles"][0]
    entry = tiles1.describe(HERE / "earth", {"layer": "earth_tiles", "license": old["license"], "credit_ids": old["credit_ids"]})
    meta_path.write_text(json.dumps({"tiles": [entry]}, indent=1) + "\n", encoding="utf-8")
    print(f"earth fixture: {entry['count']} tiles, {entry['tile_bytes']:,} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
