"""Builder: Earth and the Moon as pictures for their globes (earth_color, moon_color).

Real, freely licensed imagery, at modest sizes:
  - Earth: NASA's Blue Marble (Visible Earth), a cloud-free composite of
    satellite pictures: the land surface, shallow water and shaded topography.
  - Moon: a colour map from the Lunar Reconnaissance Orbiter Camera (LROC WAC).
Both are equirectangular (longitude across, latitude down, 2:1, centred on
longitude 0): the globe samples them by longitude and latitude.

NASA's own hosts (eoimages.gsfc.nasa.gov, svs.gsfc.nasa.gov) are unreachable
from the runner (run 47289515600: "Network is unreachable"; DATA-DESIGN.md
R1-sol found the same), so the files are taken from Wikimedia Commons, which
keeps NASA's originals with their licence and credit in machine-readable form.

Nothing is committed on trust. `--probe` asks the Commons API about every
candidate (and searches for more), and prints each file's size, dimensions,
sha1, licence, usage terms, credit and author, so a person reads them before a
file is chosen. The build fetches only the chosen originals, pinned by the
Commons sha1, scales them down here (Pillow, Lanczos) to a modest size, and
hands them to gather with their licence and credit.

  python tools/universe/builders/globes.py --probe
  python tools/universe/builders/globes.py
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import re
import struct
import sys
import urllib.parse

from tools.universe.builders.nearby import adapter, net
from tools.universe.builders.nearby.report import Report

COMMONS_API = "https://commons.wikimedia.org/w/api.php"

# Files named by DATA-DESIGN.md or known by title, and searches for more.
CANDIDATE_TITLES = {
    "earth_color": [
        "File:Whole world - land and oceans 12000.jpg",
        "File:Whole world - land and oceans.jpg",
        "File:Land shallow topo 2048.jpg",
    ],
    "moon_color": [
        "File:Lroc color poles 2k.jpg",
        "File:Lroc color poles 4k.jpg",
    ],
}
SEARCHES = {
    "earth_color": ["Blue Marble land shallow topo equirectangular", "Whole world land and oceans"],
    "moon_color": ["LROC color poles", "Moon LROC WAC global mosaic equirectangular", "Moon texture map equirectangular"],
}
METADATA_KEYS = ("LicenseShortName", "UsageTerms", "License", "Copyrighted", "Credit", "Artist", "ImageDescription",
                 "DateTimeOriginal")

# The chosen files, pinned after a probe was read (run 47291944568, 2026-12-04;
# NASA's guidelines read in run 47289515600). Both centred on longitude 0.
LICENSE = ("U.S. Government work (NASA); public domain, credit requested. Wikimedia Commons states 'Public domain'; NASA's media guidelines: texture maps 'generally are not subject to copyright in the United States'")
CHOSEN: dict[str, dict] = {
    "earth_color": {
        # Blue Marble: Land Surface, Shallow Water, and Shaded Topography (NASA Visible Earth, 2002),
        # the east and west halves joined on Commons; 8192 x 4096, 6,121,672 bytes.
        "title": "File:Whole world - land and oceans.jpg",
        "sha1": "2038d723d825d9cc7612d34d42704ad5bcf9219c",
        "max_source_bytes": 8_000_000,
        "commons_licence": "Public domain",
        "width": 2048,
        "max_bytes": 900_000,
        "license": LICENSE,
        "credit_id": "nasa_blue_marble",
        "credit": {
            "short": "NASA Visible Earth (Blue Marble)",
            "text": "Earth: NASA Earth Observatory / Goddard Space Flight Center, Blue Marble: Land Surface, "
                    "Shallow Water, and Shaded Topography (2002), via Wikimedia Commons.",
            "url": "https://commons.wikimedia.org/wiki/File:Whole_world_-_land_and_oceans.jpg",
            "license": LICENSE,
        },
        "accuracy": "A cloud-free composite of satellite pictures, released in 2002, about 20 km a pixel; "
                    "the globe turns with the app clock.",
    },
    "moon_color": {
        # CGI Moon Kit colour map (NASA SVS 4720, Ernie Wright, Noah Petro), from LROC WAC;
        # 27360 x 13680, 518,090,428 bytes as a TIFF.
        "title": "File:CGI Moon Kit - Lroc color poles.tif",
        "sha1": "ad0cce66767381af5f09eca917da7a8dd9e42ab3",
        "max_source_bytes": 600_000_000,
        "commons_licence": "Public domain",
        "width": 1024,
        "max_bytes": 300_000,
        "license": LICENSE,
        "credit_id": "nasa_svs_moon_kit",
        "credit": {
            "short": "NASA SVS CGI Moon Kit (LRO)",
            "text": "Moon: NASA's Scientific Visualization Studio (Ernie Wright, Noah Petro), CGI Moon Kit, "
                    "colour from the Lunar Reconnaissance Orbiter Camera (NASA/GSFC/Arizona State University), "
                    "via Wikimedia Commons.",
            "url": "https://svs.gsfc.nasa.gov/4720/",
            "license": LICENSE,
        },
        "accuracy": "A colour map from the Lunar Reconnaissance Orbiter, about 11 km a pixel; the near side faces "
                    "Earth, without the slight rocking (libration) the real Moon shows.",
    },
}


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


def plain(html: str) -> str:
    text = re.sub(r"<[^>]+>", " ", html or "")
    return re.sub(r"\s+", " ", text.replace("&nbsp;", " ").replace("&amp;", "&")).strip()


def commons(params: dict) -> dict:
    query = urllib.parse.urlencode({"format": "json", "formatversion": "2", **params})
    return json.loads(net.fetch(f"{COMMONS_API}?{query}", timeout=120.0, retries=2).decode("utf-8"))


def file_info(titles: list[str]) -> list[dict]:
    doc = commons({"action": "query", "prop": "imageinfo", "titles": "|".join(titles),
                   "iiprop": "url|size|sha1|mime|extmetadata"})
    return doc.get("query", {}).get("pages", [])


def describe(page: dict, log) -> None:
    if "imageinfo" not in page:
        log(f"  [none] {page.get('title')}: not on Commons")
        return
    ii = page["imageinfo"][0]
    meta = {k: plain(ii.get("extmetadata", {}).get(k, {}).get("value", "")) for k in METADATA_KEYS}
    log(f"  [ ok ] {page['title']}\n         {ii['url']}\n         {ii['size']:,} bytes, {ii['width']} x {ii['height']},"
        f" {ii['mime']}, sha1 {ii['sha1']}\n         page {ii.get('descriptionurl')}")
    for k in METADATA_KEYS:
        if meta[k]:
            log(f"         {k}: {meta[k][:400]}")


def probe(log) -> int:
    for layer, titles in CANDIDATE_TITLES.items():
        log(f"{layer}:")
        try:
            for page in file_info(titles):
                describe(page, log)
            for words in SEARCHES[layer]:
                found = commons({"action": "query", "list": "search", "srnamespace": "6", "srlimit": "8", "srsearch": words})
                hits = [h["title"] for h in found.get("query", {}).get("search", [])]
                log(f"  search '{words}': {len(hits)} files")
                for page in file_info(hits) if hits else []:
                    describe(page, log)
        except Exception as err:  # noqa: BLE001  (a probe reports and carries on)
            log(f"  [FAIL] {str(err)[:300]}")
    return 0


def scaled_jpeg(data: bytes, width: int) -> tuple[bytes, int, int]:
    """The original (JPEG or TIFF) scaled to `width` x `width`/2 (Lanczos, colours as stored), as a baseline
    JPEG at quality 85, with the original's width and height."""
    from PIL import Image  # noqa: PLC0415  (only the build needs Pillow)
    Image.MAX_IMAGE_PIXELS = 400_000_000   # the Moon original is 27,360 x 13,680: a known file, pinned by sha1
    with Image.open(io.BytesIO(data)) as im:
        w0, h0 = im.size
        small = im.convert("RGB").resize((width, width // 2), Image.Resampling.LANCZOS, reducing_gap=3.0)
    out = io.BytesIO()
    small.save(out, "JPEG", quality=85, optimize=True)
    return out.getvalue(), w0, h0


def log_base64(name: str, data: bytes, log=print) -> None:
    """The file in the run's log, base64 between markers: a development sandbox that cannot download a
    run's artifacts reads the pictures from the log (the log is public to the repository already)."""
    text = base64.b64encode(data).decode("ascii")
    log(f"BEGIN-BASE64 {name} {len(data)}")
    for i in range(0, len(text), 76):
        log(text[i:i + 76])
    log(f"END-BASE64 {name}")


def build(report: Report, *, log_images: bool = False) -> int:
    if not CHOSEN:
        raise SystemExit("no file chosen yet: run --probe, read the licences, and pin the files in CHOSEN")
    out = adapter.out_dir()
    images, credits, accuracy, files = {}, {}, {}, []
    for layer, c in CHOSEN.items():
        page = file_info([c["title"]])[0]
        ii = page["imageinfo"][0]
        licence = plain(ii.get("extmetadata", {}).get("LicenseShortName", {}).get("value", ""))
        report.check(f"{layer}: Commons still states the licence", licence == c["commons_licence"], licence)
        data = net.fetch(ii["url"], timeout=600.0, retries=3, max_bytes=c["max_source_bytes"])
        sha1 = hashlib.sha1(data).hexdigest()
        report.check(f"{layer}: the pinned original", sha1 == c["sha1"], f"sha1 {sha1}, {len(data):,} bytes")
        jpeg, w0, h0 = scaled_jpeg(data, c["width"])
        report.check(f"{layer}: equirectangular, 2:1", w0 == 2 * h0, f"{w0} x {h0}")
        w, h, media = image_size(jpeg)
        report.check(f"{layer}: a modest size", len(jpeg) <= c["max_bytes"], f"{len(jpeg):,} bytes, {w} x {h}")
        name = f"{layer}_{w}.jpg"
        (out / name).write_bytes(jpeg)
        images[name] = {"layer": layer, "license": c["license"], "credit_ids": [c["credit_id"]]}
        credits[c["credit_id"]] = c["credit"]
        accuracy[layer] = c["accuracy"]
        files.append({"path": name, "bytes": len(jpeg), "sha256": net.sha256_hex(jpeg), "width": w, "height": h,
                      "media_type": media, "source": ii["descriptionurl"], "source_sha1": sha1,
                      "source_size": f"{w0} x {h0}, {len(data)} bytes"})
        report.stage(f"wrote {name}", f"{len(jpeg):,} bytes, {w} x {h}, from {w0} x {h0}")
        if log_images:
            log_base64(name, jpeg)
    report.gate()
    adapter.write_manifest_fragment(out, "globes", files=files, credits=credits, accuracy=accuracy,
                                    notes={"images": "named in this fragment so gather takes them"})
    frag = out / "manifest-globes.json"
    doc = json.loads(frag.read_text(encoding="utf-8"))
    doc["images"] = images
    frag.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--probe", action="store_true", help="ask Commons about the candidates, and report")
    parser.add_argument("--log-images", action="store_true", help="also print each picture base64 in the log")
    args = parser.parse_args(argv)
    if args.probe:
        return probe(print)
    return build(Report("globes"), log_images=args.log_images)


if __name__ == "__main__":
    sys.exit(main())
