"""Builder: Earth and the Moon as pictures for their globes (earth_color, moon_color).

Real, freely licensed imagery, at modest sizes, from NASA:
  - Earth: NASA's Blue Marble (Visible Earth), a cloud-free composite of
    satellite pictures: the land surface, shallow water and shaded topography.
  - Moon: NASA Scientific Visualization Studio, CGI Moon Kit, the colour map
    from the Lunar Reconnaissance Orbiter Camera (LROC WAC).
Both are equirectangular (longitude across, latitude down, 2:1): the globe's
texture coordinates are longitude and latitude.

Nothing is committed on trust. `--probe` fetches every candidate file and
reports its size, dimensions and sha256, and fetches the agencies' usage
pages and prints the sentences that state the licence, so a person reads
them before a file is chosen. The build then fetches only the chosen files,
pinned by sha256, and hands them to gather with their licence and credit.

  python tools/universe/builders/globes.py --probe
  python tools/universe/builders/globes.py
"""

from __future__ import annotations

import argparse
import re
import struct
import sys
from pathlib import Path

from tools.universe.builders.nearby import adapter, net
from tools.universe.builders.nearby.report import Report

CANDIDATES = {
    "earth_color": [
        "https://eoimages.gsfc.nasa.gov/images/imagerecords/57000/57752/land_shallow_topo_2048.jpg",
        "https://eoimages.gsfc.nasa.gov/images/imagerecords/74000/74393/world.topo.200412.3x5400x2700.jpg",
        "https://eoimages.gsfc.nasa.gov/images/imagerecords/73000/73909/world.topo.bathy.200412.3x5400x2700.jpg",
    ],
    "moon_color": [
        "https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/lroc_color_poles_1k.jpg",
        "https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/lroc_color_poles_2k.jpg",
        "https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/lroc_color_poles_4k.jpg",
    ],
}
POLICY_PAGES = [
    "https://earthobservatory.nasa.gov/image-use-policy",
    "https://visibleearth.nasa.gov/image-use-policy",
    "https://www.nasa.gov/nasa-brand-center/images-and-media/",
    "https://svs.gsfc.nasa.gov/help/",
    "https://svs.gsfc.nasa.gov/4720",
    "https://visibleearth.nasa.gov/images/57752",
]
LICENCE_WORDS = re.compile(r"copyright|public domain|freely|free of charge|credit|permission|usage|terms", re.I)

# The chosen files, pinned after a probe was read (filled in from a probe run's report).
CHOSEN: dict[str, dict] = {}


def image_size(data: bytes) -> tuple[int, int, str]:
    """Width, height and media type of a PNG or JPEG (the same rule as tools/universe/meta.py)."""
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        w, h = struct.unpack(">II", data[16:24])
        return w, h, "image/png"
    if data[:2] == b"\xff\xd8":
        i = 2
        while i + 9 < len(data):
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            if marker in (0xC0, 0xC1, 0xC2):
                h, w = struct.unpack(">HH", data[i + 5:i + 9])
                return w, h, "image/jpeg"
            i += 2 + struct.unpack(">H", data[i + 2:i + 4])[0]
    raise ValueError("not a PNG or JPEG image")


def probe(log) -> int:
    for layer, urls in CANDIDATES.items():
        log(f"{layer}:")
        for url in urls:
            try:
                data = net.fetch(url, timeout=300.0, retries=2, max_bytes=60_000_000)
                w, h, media = image_size(data)
                log(f"  [ ok ] {url}\n         {len(data):,} bytes, {w} x {h}, {media}, sha256 {net.sha256_hex(data)}")
            except Exception as err:  # noqa: BLE001  (a probe reports and carries on)
                log(f"  [FAIL] {url}: {str(err)[:300]}")
    log("usage pages (sentences about the licence):")
    for url in POLICY_PAGES:
        try:
            text = net.fetch(url, timeout=120.0, retries=2).decode("utf-8", "replace")
        except Exception as err:  # noqa: BLE001
            log(f"  [FAIL] {url}: {str(err)[:300]}")
            continue
        plain = re.sub(r"<script.*?</script>|<style.*?</style>", " ", text, flags=re.S | re.I)
        plain = re.sub(r"<[^>]+>", " ", plain)
        plain = re.sub(r"&nbsp;|&#160;", " ", plain)
        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", re.sub(r"\s+", " ", plain)) if LICENCE_WORDS.search(s)]
        log(f"  [ ok ] {url}: {len(sentences)} sentences")
        for s in sentences[:25]:
            log(f"         - {s[:400]}")
    return 0


def build(report: Report) -> int:
    if not CHOSEN:
        raise SystemExit("no file chosen yet: run --probe, read the licences, and pin the files in CHOSEN")
    out = adapter.out_dir()
    images, credits, accuracy, files = {}, {}, {}, []
    for layer, c in CHOSEN.items():
        data = net.fetch(c["url"], timeout=300.0, retries=3, max_bytes=60_000_000)
        sha = net.sha256_hex(data)
        report.check(f"{layer}: the pinned file", sha == c["sha256"], f"sha256 {sha}")
        w, h, media = image_size(data)
        report.check(f"{layer}: equirectangular, 2:1", w == 2 * h, f"{w} x {h}")
        report.check(f"{layer}: a modest size", len(data) <= c["max_bytes"], f"{len(data):,} bytes")
        name = f"{layer}_{w}.{'jpg' if media == 'image/jpeg' else 'png'}"
        (out / name).write_bytes(data)
        images[name] = {"layer": layer, "license": c["license"], "credit_ids": [c["credit_id"]]}
        credits[c["credit_id"]] = c["credit"]
        accuracy[layer] = c["accuracy"]
        files.append({"path": name, "bytes": len(data), "sha256": sha, "width": w, "height": h, "media_type": media,
                      "source": c["url"]})
        report.stage(f"wrote {name}", f"{len(data):,} bytes, {w} x {h}")
    report.gate()
    adapter.write_manifest_fragment(out, "globes", files=files, credits=credits, accuracy=accuracy,
                                    notes={"images": "named in this fragment so gather takes them"})
    frag = out / "manifest-globes.json"
    import json
    doc = json.loads(frag.read_text(encoding="utf-8"))
    doc["images"] = images
    frag.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--probe", action="store_true", help="fetch the candidates and the usage pages, and report")
    args = parser.parse_args(argv)
    if args.probe:
        return probe(print)
    return build(Report("globes"))


if __name__ == "__main__":
    sys.exit(main())
