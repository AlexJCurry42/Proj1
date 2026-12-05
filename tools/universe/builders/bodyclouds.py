"""Earth's clouds for tiles1: the `clouds` channel (docs/universe/FORMATS.md section 6).

One number per texel, on the SAME cube-sphere tiling as `color` (bodytiles.render_face: the same area average,
faces, levels, tiles and 1 px borders), written as 8-bit GREY PNG tiles (data, not a picture):
  cover = V / 255, the cloud cover (opacity) of the texel: 0 clear, 1 opaque cloud.
Every level is the 2 x 2 box average of the one above. Not a measured optical depth (index.json says so).

ONE snapshot: the app draws these clouds where the source has them at its stated date and (flagged simulated)
lets them drift slowly about Earth's axis with the app clock; "Real data only" stops the drift.

SOURCE 1 (the one to pin): NASA GIBS (Global Imagery Browse Services, gibs.earthdata.nasa.gov; public, no key),
the global daily TRUE-COLOUR mosaic of one UTC day (GIBS_LAYERS, e.g. MODIS_Terra_CorrectedReflectance_TrueColor)
in EPSG:4326 (plate carree, longitude -180..180, top row 90 N: the app's own convention), fetched by WMS GetMap in
GIBS_PIECE px squares (8192 x 4096 = 8 pieces), sequentially, each cached, never retried on 403/429/503.
That mosaic is a picture, not a cloud product: the cover is DERIVED from it by COVER_RULE (bright and colourless
pixels), and index.json says `derived: true` with the rule in words. It is a mosaic of that day's orbits (each
place seen once, near 10:30 local solar time for Terra), not one instant: `snapshot` and the card say so.
  - No data (the gaps between orbits; the polar night; transparent or pure black in the mosaic) is NOT clear sky:
    a gap is filled from the previous UTC day's mosaic (FILL_RULE, said in `filled_percent` and `fill_date`);
    what neither day saw is left clear and counted (`nodata_percent`, of the sphere's area).
  - Snow and ice look like cloud in true colour. ICE_RULE: where the published Earth colour map (the Blue Marble
    the colour tiles are cut from) is itself white (the ice sheets of Antarctica and Greenland, high glaciers), the
    cover is left clear and counted (`ice_masked_percent`); seasonal snow and sea ice OUTSIDE those areas are not
    masked and can read as cloud (the accuracy line says so). The rule's numbers are TO VERIFY on a trial picture.
  - Pin: the LAYER and the DATE (CLOUDS); the build prints the sha1 of the assembled raw mosaic (the decoded RGBA
    pixels) for the record. GIBS may reprocess: a sha1 that differs from CLOUDS["mosaic_sha1"] is a WARNING naming
    both, not a failure (index.json says so in `source.reprocessing`).
  - Licence and credit: NASA's data are open (no restrictions; credit requested); the wording is read by --probe
    from GIBS's own documentation pages (GIBS_DOCS). Until a person pins CLOUDS["license"] the body is unpublishable.
SOURCE 2: a Commons cloud picture (white on black, grey value = opacity) if a probe ever finds one (COMMONS_CLOUDS,
the earlier path; probe run 47518983264 found none: "Cloud combined 2048.jpg" does not exist).

  python tools/universe/builders/bodyclouds.py --probe [--date 2025-06-21]     # GIBS + Commons (network)
  python tools/universe/builders/bodyclouds.py --trial --date 2025-06-21       # 2048 x 1024 trial, pictures in the log
  python tools/universe/builders/bodytiles.py --body earth --earthx --clouds   # colour + earthx + clouds (pinned)
  python tools/universe/builders/bodytiles.py --body earth --earthx --clouds --clouds-date 2025-06-21  # until pinned
  python tools/universe/builders/bodytiles.py --from-file earth.png --name earth --clouds clouds.png   # offline grey
  python tools/universe/builders/bodytiles.py --from-file earth.png --name earth --clouds day.png --clouds-truecolour
  python tools/universe/builders/bodyclouds.py --from-file clouds.png --tiles out/bodytiles   # add to built tiles
  python tools/universe/builders/bodyclouds.py --from-truecolour day.png [--previous prev.png] --tiles out/bodytiles
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import sys
import time
from pathlib import Path

import numpy as np

from tools.universe.builders import bodytiles as bt

CHANNEL = "clouds"
LICENSE_TO_VERIFY = "TO VERIFY ON A RUNNER (not yet read by a person)"

# ---- SOURCE 1: NASA GIBS, a true-colour daily mosaic (the cover derived from it by COVER_RULE)
GIBS_WMS = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi"
GIBS_CAPABILITIES = "https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/1.0.0/WMTSCapabilities.xml"
# The true-colour layers to ask about, best first (Terra: equator crossing about 10:30 local solar time, descending;
# Aqua and Suomi NPP about 13:30, ascending). Names TO VERIFY by the probe's capabilities listing.
GIBS_LAYERS = ("MODIS_Terra_CorrectedReflectance_TrueColor", "VIIRS_SNPP_CorrectedReflectance_TrueColor",
               "MODIS_Aqua_CorrectedReflectance_TrueColor")
# Local solar time of each layer's pictures (for the card's "about HH:MM local time"), TO VERIFY.
GIBS_LOCAL_TIME = {"MODIS_Terra_CorrectedReflectance_TrueColor": "10:30",
                   "VIIRS_SNPP_CorrectedReflectance_TrueColor": "13:30",
                   "MODIS_Aqua_CorrectedReflectance_TrueColor": "13:30"}
# Cloud PRODUCTS (a measured cloud fraction would beat a derived one): the probe says which of these exist and lists
# every GIBS layer whose name holds "Cloud". None is used yet: they are coloured visualisations whose palette must be
# read before a value can be taken from a pixel (a later step, once a probe has shown one exists).
GIBS_CLOUD_LAYERS = ("MODIS_Terra_Cloud_Fraction_Day", "MODIS_Aqua_Cloud_Fraction_Day",
                     "MODIS_Terra_Cloud_Optical_Thickness", "MODIS_Terra_Cloud_Top_Pressure_Day",
                     "VIIRS_SNPP_Cloud_Fraction_Day")
# GIBS's own documentation pages, read by the probe for the acknowledgement wording and the data-use terms.
GIBS_DOCS = ("https://nasa-gibs.github.io/gibs-api-docs/",
             "https://nasa-gibs.github.io/gibs-api-docs/access-basics/",
             "https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api",
             "https://www.earthdata.nasa.gov/engage/open-data-services-software/data-information-policy")
GIBS_WIDTH = 8192          # the assembled mosaic: 8192 x 4096 (about 4.9 km a pixel at the equator): top level 3
GIBS_PIECE = 2048          # one WMS GetMap: 2048 x 2048 px = 90 x 90 degrees; 8 pieces, one at a time
GIBS_PAUSE_S = 1.0         # between two requests to GIBS
PROBE_DATE = "2025-06-21"  # the probe's default day (June solstice: the Antarctic polar night is no data, the
#                            Arctic is lit; seasonal snow at its least in the north). The pin is CLOUDS["date"].

CLOUDS: dict = {
    # Every None is TO VERIFY ON A RUNNER: until layer, date and licence are set the body is not publishable
    # (bodytiles.py --clouds --clouds-date D builds it for a look, with "pinned": false).
    # PINNED 5 Dec 2026 from runner reads: probe 47531315799 (the layer exists, GetMap answers, GIBS's
    # acknowledgement wording) and trial 47531627645 (the rule looked at on 2025-06-21: storms and decks read
    # as cloud, deserts and sea do not; the summer Arctic's sea ice reads as cloud). The date is the September
    # equinox: both poles lit, and near the Arctic's yearly sea-ice minimum.
    "layer": "MODIS_Terra_CorrectedReflectance_TrueColor",
    "date": "2025-09-22",
    "fill_from_previous_day": True,
    "mosaic_sha1": None,        # printed by the build (sha1 of the decoded RGBA mosaic): a change is a warning only
    # NASA's media usage guidelines (read on run 47514557317): NASA content "generally are not subject to
    # copyright in the United States"; GIBS asks for the acknowledgement in the credit text below.
    "license": "Not subject to copyright in the United States (NASA media usage guidelines); acknowledgement asked",
    "credit_id": "nasa_gibs_clouds",
    "credit": {
        "short": "NASA EOSDIS GIBS",
        # The second sentence is GIBS's own acknowledgement, as the probe read it (run 47531315799).
        "text": "Clouds: derived from MODIS Terra corrected-reflectance true-colour imagery. We acknowledge the use "
                "of imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's "
                "Earth Science Data and Information System (ESDIS).",
        "url": "https://gibs.earthdata.nasa.gov/",
    },
}

# Cloud cover from a true-colour pixel (8-bit sRGB as GIBS serves it): with V = mean(R, G, B) / 255 and
# S = (max - min) / max (0 for black), cover = ramp(V; 0.45 -> 0.80) x (1 - ramp(S; 0.15 -> 0.30)), where
# ramp(x; a -> b) is 0 below a, 1 above b, linear between. Bright and colourless is cloud; bright and coloured
# (deserts) and dark (sea, forest) is not. Numbers TO VERIFY on a trial picture (--trial).
RULE_V = (0.45, 0.80)
RULE_S = (0.15, 0.30)
COVER_RULE = ("derived from a true-colour daily mosaic: with V the mean of R, G and B over 255 and S = (max - min) / "
              "max of the pixel, cover = ramp(V from 0.45 to 0.80) x (1 - ramp(S from 0.15 to 0.30)): bright, "
              "colourless pixels are cloud; area-averaged like the colour")
NODATA_MAX = 3             # a pixel whose R, G and B are all <= this is no data (as a transparent one)
FILL_RULE = ("gaps (no data) in the day's mosaic are filled from the previous UTC day's mosaic where that day has "
             "data; what neither day saw (the polar night, gaps of both days) is left clear and counted")
ICE_RULE = ("where the Blue Marble colour map is itself white (V >= 0.75 and S <= 0.12: the ice sheets of Antarctica "
            "and Greenland, high glaciers) snow cannot be told from cloud: the cover there is left clear and "
            "counted; seasonal snow and sea ice elsewhere are not masked and can read as cloud")
ICE_V, ICE_S = 0.75, 0.12

# ---- SOURCE 2: a Commons cloud picture (white on black), the earlier path, if a probe ever finds one.
COMMONS_CLOUDS: dict = {
    "title": None,              # e.g. "File:....jpg"
    "sha1": None,               # Commons sha1 of that file, from the probe
    "commons_licence": None,    # the licence Commons states (checked again at build time)
    "max_source_bytes": 400_000_000,
    "date": None,               # YYYY-MM-DD, YYYY-MM or YYYY: TO VERIFY
    "license": None,
    "credit_id": "nasa_blue_marble_clouds",
    "credit": {
        "short": "NASA Blue Marble clouds",
        "text": "Clouds: NASA Earth Observatory / NASA Goddard Space Flight Center, Blue Marble cloud mosaic "
                "(MODIS), via Wikimedia Commons.",
        "url": None,
    },
    "accuracy": "Clouds of one moment as the source dates it, not live; their opacity is the picture's brightness, "
                "not a measured optical depth.",
}

CANDIDATES = {
    # Commons guesses, for the probe to confirm or deny; the searches find the real ones. "Cloud combined 2048.jpg"
    # was asked in run 47518983264 and does not exist.
    "titles": ["File:Cloud combined 8192.jpg", "File:Blue Marble clouds.jpg", "File:Earth clouds.jpg",
               "File:Clouds 8192.jpg", "File:Earth clouds 2048.jpg", "File:Fair weather clouds 8192.jpg"],
    "searches": ["Blue Marble clouds", "cloud combined 8192", "Blue Marble cloud mosaic",
                 "Earth cloud cover equirectangular", "NASA global clouds map MODIS", "Earth clouds texture map",
                 "global cloud cover map MODIS equirectangular", "cloud fraction world map MODIS",
                 "Worldview MODIS Terra true color global mosaic"],
}

# A snapshot date the app can read (js/universe/layers/bodies.js snapshotTimeMs): YYYY, YYYY-MM or YYYY-MM-DD.
DATE_RE = re.compile(r"^\d{4}(-\d{2}(-\d{2})?)?$")
DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def pinned(entry: dict) -> bool:
    """A Commons entry: title and sha1. The GIBS entry: layer and date."""
    if "layer" in entry:
        return bool(entry.get("layer") and entry.get("date"))
    return bool(entry.get("title") and entry.get("sha1"))


# ---------------------------------------------------------------- polite HTTP (GIBS, SDO, any host)
#
# One request at a time. 403 (forbidden), 429 (too many requests) and 503 (unavailable) are a server saying no:
# never retried; a probe stops asking that host, a build stops and names the status and any Retry-After.
# Other failures (timeouts, 500, 502, 504) are retried with a growing pause.

REFUSING = (403, 429, 503)


class Refused(RuntimeError):
    """A server answered 403, 429 or 503: respected, not retried."""


def _urlopen(url: str, timeout: float, max_bytes: int) -> tuple[int, dict, bytes]:
    import urllib.error  # noqa: PLC0415
    import urllib.request  # noqa: PLC0415
    from tools.universe.builders.nearby import net  # noqa: PLC0415
    req = urllib.request.Request(url, headers={"User-Agent": net.USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read(max_bytes + 1)
            return r.status, {k.lower(): v for k, v in r.headers.items()}, body
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in (e.headers or {}).items()}, e.read(2000)


def ask(url: str, *, timeout: float = 120.0, max_bytes: int = 120_000_000, opener=None) -> dict:
    """One GET, never retried: {"status", "type", "bytes", "body", "retry_after", "error"} (status None when the
    host did not answer). For probes."""
    opener = opener or _urlopen
    try:
        status, headers, body = opener(url, timeout, max_bytes)
    except Exception as err:  # noqa: BLE001  (a probe reports what happened)
        return {"status": None, "type": None, "bytes": 0, "body": b"", "retry_after": None,
                "error": f"{type(err).__name__}: {str(err)[:200]}"}
    too_big = len(body) > max_bytes
    return {"status": status, "type": headers.get("content-type"), "bytes": len(body), "body": body[:max_bytes],
            "retry_after": headers.get("retry-after"), "error": f"over {max_bytes:,} bytes" if too_big else None}


def fetch_polite(url: str, *, timeout: float = 300.0, max_bytes: int = 120_000_000, retries: int = 3,
                 pause: float = 10.0, opener=None, sleep=time.sleep) -> tuple[bytes, str | None]:
    """GET with retries for passing failures; (body, content type). Raises Refused on 403/429/503 at once."""
    last = "no attempt"
    for attempt in range(1, retries + 1):
        a = ask(url, timeout=timeout, max_bytes=max_bytes, opener=opener)
        if a["status"] in REFUSING:
            raise Refused(f"{url}: HTTP {a['status']}" + (f" (Retry-After {a['retry_after']})" if a["retry_after"] else "")
                          + ": the server said no; not asked again in this run")
        if a["status"] == 200 and not a["error"]:
            return a["body"], a["type"]
        last = a["error"] or f"HTTP {a['status']}: {a['body'][:200].decode('utf-8', 'replace')}"
        if a["error"] and a["error"].startswith("over "):
            break
        if attempt < retries:
            sleep(pause * attempt)
    raise RuntimeError(f"{url}: failed after {retries} attempt(s); last: {last}")


def say(log, label: str, url: str, a: dict) -> None:
    """One probe line: what answered."""
    if a["status"] is None:
        log(f"  [no answer] {label}: {a['error']}\n         {url}")
        return
    log(f"  [HTTP {a['status']}] {label}: {a['bytes']:,} bytes, {a['type']}"
        + (f", Retry-After {a['retry_after']}" if a["retry_after"] else "") + (f", {a['error']}" if a["error"] else "")
        + f"\n         {url}")


def doc_lines(html: bytes, words=("acknowledg", "citation", "cite", "credit", "courtesy", "licen", "copyright",
                                   "restriction", "use policy", "attribut"), limit: int = 10) -> list[str]:
    """The sentences of a documentation page that hold any of `words` (plain text, at most `limit`)."""
    text = html.decode("utf-8", "replace")
    text = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text.replace("&nbsp;", " ").replace("&amp;", "&").replace("&#39;", "'"))
    out = []
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        if any(w in sentence.lower() for w in words) and 20 < len(sentence) < 600 and sentence.strip() not in out:
            out.append(sentence.strip())
        if len(out) >= limit:
            break
    return out


# ---------------------------------------------------------------- GIBS: the mosaic

def wms_url(layer: str, date: str, bbox: tuple[float, float, float, float], width: int, height: int) -> str:
    """A GIBS WMS 1.3.0 GetMap in EPSG:4326 (axis order latitude, longitude) for bbox (lon0, lat0, lon1, lat1):
    a PNG with no data transparent."""
    import urllib.parse  # noqa: PLC0415
    lon0, lat0, lon1, lat1 = bbox
    q = {"SERVICE": "WMS", "REQUEST": "GetMap", "VERSION": "1.3.0", "LAYERS": layer, "STYLES": "",
         "CRS": "EPSG:4326", "BBOX": f"{lat0:g},{lon0:g},{lat1:g},{lon1:g}", "WIDTH": str(width),
         "HEIGHT": str(height), "FORMAT": "image/png", "TRANSPARENT": "TRUE", "TIME": date}
    return f"{GIBS_WMS}?{urllib.parse.urlencode(q)}"


def pieces(width: int, piece: int) -> list[tuple[int, int, tuple[float, float, float, float]]]:
    """(row, col, bbox) of the GetMap squares of a width x width/2 mosaic, top row first (90 N), west first."""
    height = width // 2
    if width % piece or height % piece:
        raise ValueError(f"{width} x {height} is not a whole number of {piece} px pieces")
    deg = 360.0 * piece / width
    return [(j, i, (-180 + i * deg, 90 - (j + 1) * deg, -180 + (i + 1) * deg, 90 - j * deg))
            for j in range(height // piece) for i in range(width // piece)]


def decode_rgba(data: bytes) -> np.ndarray:
    """uint8 (H, W, 4) of a PNG or JPEG; alpha 0 = no data: transparent, or pure black (R, G, B <= NODATA_MAX, with
    or without an alpha channel: a lit true-colour pixel is never that dark, and GIBS may fill gaps either way)."""
    from PIL import Image  # noqa: PLC0415
    Image.MAX_IMAGE_PIXELS = 400_000_000
    with Image.open(io.BytesIO(data)) as im:
        arr = np.asarray(im.convert("RGBA")).copy()
    arr[..., 3] = np.where((arr[..., 3] == 0) | (arr[..., :3].max(-1) <= NODATA_MAX), 0, 255)
    return arr


def mosaic_sha1(rgba: np.ndarray) -> str:
    """The record of a mosaic: sha1 of its shape line and its decoded RGBA pixels (row by row), not of any file."""
    h = hashlib.sha1(f"{rgba.shape[1]}x{rgba.shape[0]}x{rgba.shape[2]}\n".encode())
    h.update(np.ascontiguousarray(rgba).tobytes())
    return h.hexdigest()


def fetch_mosaic(layer: str, date: str, *, width: int = GIBS_WIDTH, piece: int = GIBS_PIECE, log=print,
                 opener=None, sleep=time.sleep, cache: Path | None = None) -> np.ndarray:
    """The day's global mosaic, uint8 (width/2, width, 4), from GIBS WMS in pieces: one request at a time, a pause
    between, each piece cached on disk (a re-run asks nothing twice). Refused (403/429/503): stops, said."""
    from tools.universe.builders.nearby import adapter, net  # noqa: PLC0415
    cache = cache or adapter.cache_dir()
    out = np.zeros((width // 2, width, 4), np.uint8)
    for n, (j, i, bbox) in enumerate(pieces(width, piece)):
        url = wms_url(layer, date, bbox, piece, piece)
        asked = []

        def produce(u=url, asked=asked):
            asked.append(True)
            body, ctype = fetch_polite(u, timeout=300.0, max_bytes=80_000_000, opener=opener, sleep=sleep)
            if not body.startswith(b"\x89PNG"):
                raise RuntimeError(f"{u}: not a PNG ({ctype}): {body[:300].decode('utf-8', 'replace')}")
            return body

        data, _ = net.cached(cache, f"gibs:{url}", ".png", produce)
        arr = decode_rgba(data)
        if arr.shape[:2] != (piece, piece):
            raise RuntimeError(f"{url}: {arr.shape[1]} x {arr.shape[0]}, not {piece} x {piece}")
        out[j * piece:(j + 1) * piece, i * piece:(i + 1) * piece] = arr
        log(f"  {layer} {date} piece {n + 1}: lon {bbox[0]:g}..{bbox[2]:g}, lat {bbox[1]:g}..{bbox[3]:g}: "
            f"{len(data):,} bytes{'' if asked else ' (cached)'}, no data {100 * (arr[..., 3] == 0).mean():.1f}%")
        if asked:
            sleep(GIBS_PAUSE_S)
    return out


def previous_day(date: str) -> str:
    import datetime  # noqa: PLC0415
    return (datetime.date.fromisoformat(date) - datetime.timedelta(days=1)).isoformat()


# ---------------------------------------------------------------- deriving the cover (COVER_RULE, FILL_RULE, ICE_RULE)

def _ramp(x, a: float, b: float):
    return np.clip((x - a) / (b - a), 0.0, 1.0)


def _value_saturation(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    c = rgb.astype(np.float32)
    hi, lo = c.max(-1), c.min(-1)
    return c.mean(-1) / 255.0, np.where(hi > 0, (hi - lo) / np.maximum(hi, 1e-6), 0.0)


def cover_from_truecolour(rgba: np.ndarray) -> np.ndarray:
    """float32 (H, W) cloud cover by COVER_RULE (no-data pixels are not looked at here: see derive_cover)."""
    out = np.empty(rgba.shape[:2], np.float32)
    for r0 in range(0, rgba.shape[0], 512):
        v, s = _value_saturation(rgba[r0:r0 + 512, :, :3])
        out[r0:r0 + 512] = _ramp(v, *RULE_V) * (1.0 - _ramp(s, *RULE_S))
    return out


def nodata(rgba: np.ndarray) -> np.ndarray:
    """bool (H, W): no data (transparent; decode_rgba made pure black transparent in files without alpha)."""
    return rgba[..., 3] == 0


def ice_mask(colour: np.ndarray, shape: tuple[int, int]) -> np.ndarray:
    """bool (H, W) at `shape`: where the colour map (H0, W0, 3) uint8 is white by ICE_RULE (nearest pixel)."""
    h, w = shape
    rows = np.minimum(((np.arange(h) + 0.5) * colour.shape[0] / h).astype(int), colour.shape[0] - 1)
    cols = np.minimum(((np.arange(w) + 0.5) * colour.shape[1] / w).astype(int), colour.shape[1] - 1)
    out = np.empty((h, w), bool)
    for r0 in range(0, h, 512):
        v, s = _value_saturation(colour[rows[r0:r0 + 512]][:, cols, :3])
        out[r0:r0 + 512] = (v >= ICE_V) & (s <= ICE_S)
    return out


def _row_weights(h: int) -> np.ndarray:
    return np.cos(np.radians(90 - (np.arange(h) + 0.5) / h * 180))


def area_percent(mask: np.ndarray) -> float:
    """The share of the sphere's area (percent) where an equirectangular bool (H, W) mask is set."""
    w = _row_weights(mask.shape[0])
    return float(100 * (mask.mean(1) * w).sum() / w.sum())


def derive_cover(day: np.ndarray, previous: np.ndarray | None = None, colour: np.ndarray | None = None
                 ) -> tuple[np.ndarray, dict]:
    """(cover float32 (H, W, 1), what was done) from the day's true-colour mosaic (H, W, 4), the previous day's
    (same size) for FILL_RULE, and the colour map for ICE_RULE. Percentages are of the sphere's area."""
    cover = cover_from_truecolour(day)
    gap = nodata(day)
    filled = np.zeros_like(gap)
    if previous is not None:
        if previous.shape != day.shape:
            raise ValueError(f"the previous day's mosaic is {previous.shape}, the day's {day.shape}")
        filled = gap & ~nodata(previous)
        cover[filled] = cover_from_truecolour(previous)[filled]
        gap = gap & ~filled
    ice = ice_mask(colour, gap.shape) if colour is not None else np.zeros_like(gap)
    cover[gap | ice] = 0.0
    seen = ~(gap | ice)
    w = _row_weights(gap.shape[0])[:, None]
    info = {"nodata_percent": round(area_percent(gap), 2), "filled_percent": round(area_percent(filled), 2),
            "ice_masked_percent": round(area_percent(ice & ~gap), 2),
            "cover_where_seen": round(float((cover * w * seen).sum() / max(float((w * seen).sum()), 1e-9)), 4)}
    return cover[:, :, None], info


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
                log=print, extra: dict | None = None) -> dict:
    """Write out/<body>/clouds/... and add channel `clouds` to out/<body>/index.json (bodytiles.tile_body wrote it
    first). cover: float32 (H, W, 1) 0..1. Levels 0..min(colour top, the source's top level, max_level).
    extra: fields added to (or replacing) the channel's entry (a derived cover: derived, rule, snapshot, ...)."""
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
    index["channels"][CHANNEL].update(extra or {})
    (root / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return index


# ---------------------------------------------------------------- fetching and building: GIBS

def satellite(layer: str) -> str:
    """'Terra (MODIS)' for MODIS_Terra_..., 'Suomi NPP (VIIRS)' for VIIRS_SNPP_..., else the layer's name."""
    m = re.match(r"(MODIS|VIIRS)_(Terra|Aqua|SNPP|NOAA20|NOAA21)_", layer)
    if not m:
        return layer
    return f"{ {'SNPP': 'Suomi NPP', 'NOAA20': 'NOAA-20', 'NOAA21': 'NOAA-21'}.get(m[2], m[2])} ({m[1]})"


def derived_texts(layer: str, date: str, fill_date: str | None, info: dict) -> tuple[str, str]:
    """(snapshot, accuracy): what index.json and the card say about a derived GIBS cover."""
    when = GIBS_LOCAL_TIME.get(layer)
    at = f"at about {when} local solar time" if when else "at the local time of that satellite's pass (to verify)"
    sat = satellite(layer)
    snapshot = (f"a mosaic of one UTC day, {date}: the passes of {sat} that day, each place seen once {at}, "
                "not one instant" + (f"; gaps filled from {fill_date}" if fill_date else "")
                + "; not live; any motion the app shows is simulated")
    accuracy = (f"Cloud cover derived by a stated rule (bright, colourless pixels count as cloud) from NASA's {sat} "
                f"true-colour mosaic of {date} (UTC): that day's passes, each place seen {at}, not one instant. "
                + (f"Gaps between passes filled from {fill_date} ({info['filled_percent']:g}% of the sphere); "
                   if fill_date else "")
                + f"the polar night and places not seen are shown clear ({info['nodata_percent']:g}%), "
                f"the ice sheets too ({info['ice_masked_percent']:g}%); sea ice and snow elsewhere can read as "
                "cloud. Opacity from brightness, not a measured optical depth.")
    return snapshot, accuracy


def derived_extra(layer: str, date: str, fill_date: str | None, info: dict) -> dict:
    snapshot, _ = derived_texts(layer, date, fill_date, info)
    return {"encoding": "grey: cloud cover of the texel = V / 255 (0 clear, 1 opaque), derived from a true-colour "
                        "picture by the rule in `rule`, area-averaged; not a measured optical depth",
            "derived": True, "rule": COVER_RULE, "fill_rule": FILL_RULE, "ice_rule": ICE_RULE,
            "date": date, "fill_date": fill_date, "snapshot": snapshot, **info}


def fetch_gibs(report, *, layer: str | None = None, date: str | None = None, colour: np.ndarray | None = None,
               log=print, opener=None, sleep=time.sleep, width: int = GIBS_WIDTH, piece: int = GIBS_PIECE
               ) -> tuple[np.ndarray, dict, dict]:
    """(cover (H, W, 1), source, channel extra) from GIBS: the pinned CLOUDS layer and date, or ones given on the
    command line (then "pinned": false: not publishable). The mosaic sha1s are printed; a pinned one that differs
    is a warning (GIBS may reprocess), not a failure."""
    want_layer, want_date = layer or CLOUDS["layer"], date or CLOUDS["date"]
    report.check("clouds: a GIBS layer and a UTC day", bool(want_layer and want_date),
                 "pinned in code" if pinned(CLOUDS) and not (layer or date) else
                 (f"{want_layer} {want_date}, given on the command line, NOT pinned in code" if want_layer and want_date
                  else "none: run bodyclouds.py --probe, read it, pin CLOUDS (or --clouds-date)"))
    report.check("clouds: the day is YYYY-MM-DD", bool(want_date and DAY_RE.match(want_date)), str(want_date))
    report.gate()
    fill_date = previous_day(want_date) if CLOUDS["fill_from_previous_day"] else None
    day = fetch_mosaic(want_layer, want_date, width=width, piece=piece, log=log, opener=opener, sleep=sleep)
    sha_day = mosaic_sha1(day)
    prev, sha_prev = None, None
    if fill_date:
        prev = fetch_mosaic(want_layer, fill_date, width=width, piece=piece, log=log, opener=opener, sleep=sleep)
        sha_prev = mosaic_sha1(prev)
    log(f"clouds: mosaic sha1 {sha_day} ({want_layer} {want_date}, {width} x {width // 2}, decoded RGBA)"
        + (f"; previous day {fill_date}: {sha_prev}" if fill_date else ""))
    same_pin = pinned(CLOUDS) and (want_layer, want_date) == (CLOUDS["layer"], CLOUDS["date"])
    if same_pin and CLOUDS["mosaic_sha1"] and CLOUDS["mosaic_sha1"] != sha_day:
        log(f"WARNING clouds: the mosaic's sha1 is {sha_day}, the pinned record says {CLOUDS['mosaic_sha1']}: GIBS "
            "has reprocessed this day (or the request changed). Not a failure; look at the contact sheet.")
    cover, info = derive_cover(day, prev, colour)
    del day, prev
    report.check("clouds: some of the sphere seen", info["nodata_percent"] < 60, f"no data {info['nodata_percent']}%")
    report.gate()
    log(f"clouds: {info['filled_percent']}% filled from {fill_date}, {info['nodata_percent']}% no data (clear), "
        f"{info['ice_masked_percent']}% ice sheet (clear); mean cover where seen {100 * info['cover_where_seen']:.1f}%")
    _, accuracy = derived_texts(want_layer, want_date, fill_date, info)
    licence = CLOUDS["license"] if same_pin else None
    source = {"title": f"NASA GIBS {want_layer}, {want_date}", "layer": want_layer, "url": GIBS_WMS,
              "request": f"WMS 1.3.0 GetMap, EPSG:4326, PNG, {len(pieces(width, piece))} pieces of {piece} px",
              "size": f"{width} x {width // 2}", "date": want_date, "fill_date": fill_date,
              "mosaic_sha1": sha_day, "fill_mosaic_sha1": sha_prev, "mosaic_sha1_pinned": CLOUDS["mosaic_sha1"],
              "reprocessing": "GIBS may reprocess a day: a mosaic sha1 other than the pinned one is a warning in the "
                              "build log, not a failure; the pin is the layer and the date",
              "license": licence or LICENSE_TO_VERIFY, "credit_id": CLOUDS["credit_id"], "credit": dict(CLOUDS["credit"]),
              "accuracy": accuracy, "derived": True, "pinned": bool(same_pin and licence)}
    return cover, source, derived_extra(want_layer, want_date, fill_date, info)


# ---------------------------------------------------------------- fetching and building: Commons, local files

def fetch_clouds(report) -> tuple[np.ndarray, dict]:
    """The pinned Commons cloud picture (H, W, C) uint8 and its source lines (refused until COMMONS_CLOUDS is
    pinned)."""
    from tools.universe.builders import bodyearthx  # noqa: PLC0415
    c = COMMONS_CLOUDS
    report.check("clouds: a pinned Commons file and sha1", pinned(c),
                 "pinned in code" if pinned(c) else "none: run bodyclouds.py --probe, read it, pin COMMONS_CLOUDS")
    report.gate()
    data, src = bodyearthx.fetch_commons(c, c["title"], c["sha1"], report, "clouds")
    img = bt.load_picture(data)
    report.check("clouds: equirectangular, 2:1", img.shape[1] == 2 * img.shape[0], f"{img.shape[1]} x {img.shape[0]}")
    report.check("clouds: a stated date the app can read", bool(c["date"] and DATE_RE.match(c["date"])), str(c["date"]))
    report.gate()
    credit = {**c["credit"], "url": c["credit"]["url"] or src["url"]}
    return img, {**src, "size": f"{img.shape[1]} x {img.shape[0]}", "date": c["date"],
                 "license": c["license"] or LICENSE_TO_VERIFY, "credit_id": c["credit_id"], "credit": credit,
                 "accuracy": c["accuracy"], "pinned": pinned(c) and bool(c["license"])}


def local_source(path: Path, data: bytes, img: np.ndarray, date: str = "test") -> dict:
    return {"title": path.name, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data),
            "size": f"{img.shape[1]} x {img.shape[0]}", "date": date, "license": "test picture", "credit_id": None,
            "accuracy": "A local test picture: not clouds."}


def local_truecolour(day: Path, previous: Path | None, date: str, colour: np.ndarray | None,
                     layer: str = GIBS_LAYERS[0]) -> tuple[np.ndarray, dict, dict]:
    """(cover, source, extra) derived from local true-colour pictures, exactly as from GIBS (a test: "test picture")."""
    data = day.read_bytes()
    rgba = decode_rgba(data)
    prev = decode_rgba(previous.read_bytes()) if previous else None
    fill_date = (previous_day(date) if DAY_RE.match(date) else "the previous picture") if previous else None
    cover, info = derive_cover(rgba, prev, colour)
    source = {**local_source(day, data, rgba, date), "mosaic_sha1": mosaic_sha1(rgba), "derived": True,
              "accuracy": "A local test picture, cover derived by the rule: not clouds."}
    return cover, source, derived_extra(layer, date, fill_date, info)


def build(arg, body: str, out: Path, report_cls, *, from_file: bool, max_level: int | None = None,
          colour: np.ndarray | None = None, date: str | None = None, layer: str | None = None,
          truecolour: bool = False, previous: Path | None = None, log=print) -> str:
    """bodytiles.py --clouds: the channel for `body` in out/ (its colour tiles written first). With --from-file,
    `arg` is the local cloud picture (grey = cover, or with truecolour a true-colour mosaic to derive from, and an
    optional previous day's); else GIBS (CLOUDS, or --clouds-date / --clouds-layer until pinned), or the pinned
    Commons picture. `colour`: the colour map, for ICE_RULE. Returns the contact sheet's name."""
    if body != "earth":
        raise SystemExit("--clouds is Earth's channel: use it with --body earth (or --from-file --name earth)")
    extra = None
    if from_file:
        if arg is True:
            raise SystemExit("--clouds with --from-file needs the cloud picture: --clouds clouds.png")
        path = Path(arg)
        if truecolour:
            cover, source, extra = local_truecolour(path, previous, date or "test", colour)
        else:
            data = path.read_bytes()
            img = bt.load_picture(data)
            cover, source = cover_field(img), local_source(path, data, img, date or "test")
    elif pinned(COMMONS_CLOUDS) and not (pinned(CLOUDS) or date or layer):
        img, source = fetch_clouds(report_cls("bodyclouds"))
        cover = cover_field(img)
    else:
        cover, source, extra = fetch_gibs(report_cls("bodyclouds"), layer=layer, date=date, colour=colour, log=log)
    tile_clouds(cover, body, out, source=source, max_level=max_level, extra=extra, log=log)
    return f"{body}_clouds_contact.png"


# ---------------------------------------------------------------- a trial and the probe

def trial_picture(day: np.ndarray, cover: np.ndarray) -> bytes:
    """A JPEG for a person: the true-colour mosaic above (no data magenta), the derived cover below (grey)."""
    from PIL import Image  # noqa: PLC0415
    top = day[..., :3].copy()
    top[day[..., 3] == 0] = (255, 0, 255)
    bottom = np.repeat(encode(cover)[..., None], 3, -1)
    buf = io.BytesIO()
    Image.fromarray(np.concatenate([top, bottom], 0)).save(buf, "JPEG", quality=85)
    return buf.getvalue()


def trial(date: str, layer: str = GIBS_LAYERS[0], width: int = 2048, log=print, opener=None, sleep=time.sleep) -> int:
    """A small mosaic (width x width/2, pieces of width/2) and its derived cover, with the picture in the log
    (base64), to check the rule before a full build. No ice mask here (the colour map is not fetched)."""
    from tools.universe.builders import globes  # noqa: PLC0415
    day = fetch_mosaic(layer, date, width=width, piece=width // 2, log=log, opener=opener, sleep=sleep)
    prev = fetch_mosaic(layer, previous_day(date), width=width, piece=width // 2, log=log, opener=opener, sleep=sleep)
    cover, info = derive_cover(day, prev, None)
    log(f"trial {layer} {date} ({width} x {width // 2}): mosaic sha1 {mosaic_sha1(day)}; {info}")
    globes.log_base64(f"clouds_trial_{date}.jpg", trial_picture(day, cover[..., 0][..., None]), log)
    return 0


def capabilities_layers(xml: bytes) -> dict[str, str]:
    """{layer identifier: its time dimension in words} from a WMTS capabilities document."""
    text = xml.decode("utf-8", "replace")
    out = {}
    for block in re.findall(r"<Layer>(.*?)</Layer>", text, re.S):
        ident = re.search(r"<ows:Identifier>([^<]+)</ows:Identifier>", block)
        if not ident:
            continue
        values = re.findall(r"<Value>([^<]+)</Value>", block)
        default = re.search(r"<Default>([^<]+)</Default>", block)
        when = (f"default {default[1]}" if default else "no default") + (
            f"; {len(values)} periods, {values[0]} ... {values[-1]}" if values else "; no time dimension")
        out[ident[1].strip()] = when
    return out


def probe(log=print, date: str = PROBE_DATE, *, opener=None, sleep=time.sleep, commons: bool = True) -> int:
    """What answers, from a runner: GIBS's capabilities (do the layers exist; every cloud product), one small
    GetMap per true-colour layer for the day and the day before, GIBS's documentation (acknowledgement, data use),
    then Commons. A host that answers 403, 429 or 503 is not asked again."""
    import urllib.parse  # noqa: PLC0415
    if not DAY_RE.match(date):
        raise SystemExit(f"--date wants YYYY-MM-DD, not {date!r}")
    refused: set[str] = set()

    def get(label, url, **kw):
        host = urllib.parse.urlparse(url).hostname
        if host in refused:
            log(f"  [skipped] {label}: {host} refused earlier in this probe (respected)")
            return None
        a = ask(url, opener=opener, **kw)
        say(log, label, url, a)
        if a["status"] in REFUSING:
            refused.add(host)
        sleep(GIBS_PAUSE_S)
        return a

    log(f"== {CHANNEL} probe: NASA GIBS (date {date} and {previous_day(date)})")
    a = get("WMTS capabilities, EPSG:4326, best", GIBS_CAPABILITIES, timeout=300.0, max_bytes=200_000_000)
    if a and a["status"] == 200:
        layers = capabilities_layers(a["body"])
        log(f"  {len(layers)} layers listed")
        for name in (*GIBS_LAYERS, *GIBS_CLOUD_LAYERS):
            log(f"  {'[exists ]' if name in layers else '[missing]'} {name}" + (f": {layers[name]}" if name in layers else ""))
        cloudy = sorted(n for n in layers if "cloud" in n.lower())
        log(f"  every layer whose name holds 'Cloud' ({len(cloudy)}):")
        for name in cloudy[:120]:
            log(f"    {name}: {layers[name]}")
    log("  GetMap, 1024 x 512, the whole Earth, per true-colour layer:")
    for layer in GIBS_LAYERS:
        for d in (date, previous_day(date)):
            url = wms_url(layer, d, (-180, -90, 180, 90), 1024, 512)
            a = get(f"{layer} {d}", url, timeout=180.0, max_bytes=20_000_000)
            if not a or a["status"] != 200:
                continue
            if not a["body"].startswith(b"\x89PNG"):
                log(f"    not a PNG: {a['body'][:300].decode('utf-8', 'replace')}")
                continue
            rgba = decode_rgba(a["body"])
            cover = cover_from_truecolour(rgba)
            seen = ~nodata(rgba)
            log(f"    {rgba.shape[1]} x {rgba.shape[0]}, file sha1 {hashlib.sha1(a['body']).hexdigest()}, "
                f"no data {area_percent(~seen):.1f}% of the sphere, derived cover where seen "
                f"{100 * float(cover[seen].mean() if seen.any() else 0):.1f}%")
    log("  GIBS documentation (the acknowledgement and data-use wording, to pin CLOUDS license and credit):")
    for url in GIBS_DOCS:
        a = get("page", url, timeout=60.0, max_bytes=5_000_000)
        if a and a["status"] == 200:
            for line in doc_lines(a["body"]):
                log(f"    > {line[:400]}")
    if commons:
        probe_commons(log)
    return 0


def probe_commons(log=print) -> int:
    from tools.universe.builders import globes  # noqa: PLC0415
    log(f"== {CHANNEL} probe: Commons (check: equirectangular 2:1, white clouds on black, a stated date, the licence)")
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
            if any(f"HTTP {c}" in str(err) for c in REFUSING):
                log("  Commons refused: not asked again in this probe")
                break
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--probe", action="store_true", help="what answers: GIBS layers, a small GetMap, GIBS's docs, "
                                                             "Commons")
    parser.add_argument("--no-commons", action="store_true", help="with --probe: GIBS only")
    parser.add_argument("--trial", action="store_true", help="a 2048 x 1024 mosaic and its derived cover, in the log")
    parser.add_argument("--layer", default=GIBS_LAYERS[0], choices=GIBS_LAYERS, help="with --trial: the GIBS layer")
    parser.add_argument("--width", type=int, default=2048, help="with --trial: the mosaic's width (4096 at most)")
    parser.add_argument("--from-file", type=Path, help="a local equirectangular cloud picture, grey = cover (no network)")
    parser.add_argument("--from-truecolour", type=Path, help="a local true-colour mosaic to derive the cover from")
    parser.add_argument("--previous", type=Path, help="with --from-truecolour: the previous day's mosaic (fills gaps)")
    parser.add_argument("--tiles", type=Path, help="with --from-file: the bodytiles folder holding earth/index.json")
    parser.add_argument("--date", default=None, help="the UTC day (probe, trial) or the date written for a local file")
    parser.add_argument("--max-level", type=int, default=None, help="cap the finest clouds level")
    args = parser.parse_args(argv)
    if args.probe:
        return probe(date=args.date or PROBE_DATE, commons=not args.no_commons)
    if args.trial:
        if args.width > 4096 or args.width % 4:
            parser.error("--width: a multiple of 4, at most 4096 (a trial is small)")
        return trial(args.date or PROBE_DATE, args.layer, args.width)
    if args.tiles and (args.from_file or args.from_truecolour):
        extra = None
        if args.from_truecolour:
            cover, source, extra = local_truecolour(args.from_truecolour, args.previous, args.date or "test", None)
        else:
            data = args.from_file.read_bytes()
            img = bt.load_picture(data)
            cover, source = cover_field(img), local_source(args.from_file, data, img, args.date or "test")
        tile_clouds(cover, "earth", args.tiles, source=source, max_level=args.max_level, extra=extra)
        return 0
    parser.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
