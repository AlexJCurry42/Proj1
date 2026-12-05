"""Earth's clouds for tiles1: the `clouds` channel (docs/universe/FORMATS.md section 6).

One number per texel, on the SAME cube-sphere tiling as `color` (bodytiles.render_face: the same area average,
faces, levels, tiles and 1 px borders), written as 8-bit GREY PNG tiles (data, not a picture):
  cover = V / 255, the cloud cover (opacity) of the texel: 0 clear, 1 opaque cloud.
Every level is the 2 x 2 box average of the one above. Not a measured optical depth (index.json says so).

ONE snapshot: the app draws these clouds where the source has them at its stated date and (flagged simulated)
lets them drift slowly about Earth's axis with the app clock; "Real data only" stops the drift.

SOURCE 1 (the one to pin): NASA GIBS (Global Imagery Browse Services, gibs.earthdata.nasa.gov; public, no key),
daily global mosaics of one UTC day in EPSG:4326 (plate carree, longitude -180..180, top row 90 N: the app's own
convention), fetched by WMS GetMap in GIBS_PIECE px squares (8192 x 4096 = 8 pieces a picture), sequentially, each
cached, never retried on 403/429/503. The pictures (CLOUDS: layer, companions, ice_layer; 6 of them, 48 requests):
  - MODIS Terra true colour of the day and of the previous day (the primary picture and its gap filler);
  - MODIS Terra bands 7-2-1 of the same two days (2.1, 0.86, 0.65 um: snow and ice cyan, clouds white);
  - the day's true colour from two satellites passing a few hours later (MODIS Aqua, VIIRS NOAA-20).
Those are pictures, not a cloud product: the cover is DERIVED (index.json `derived: true`, each rule in words), in
steps, each said in the notes and counted in index.json (percent of the sphere's area):
  1. COVER_RULE: bright, colourless pixels are cloud (every true-colour picture alike).
  2. ICE_RULE_SWIR (`ice_masked_percent`): snow and ice are cyan in Terra's 7-2-1 picture; the day's Terra cover is
     multiplied by (1 - ice). Where either day's 7-2-1 picture saw ice, the true-colour-only satellites cannot tell
     ice from cloud: they take Terra's ice-checked value (or, unseen by Terra that day, count as not seen).
  3. GLINT_RULE (`combined_changed_percent`): per place, the lower median of the day's (up to) three values: sun
     glint on the sea lies in a different place in each satellite's picture, clouds mostly do not. A composite of
     three pictures of one day; clouds moved between them (said on the card).
  4. FILL_RULE (`filled_percent`): what no picture of the day saw is taken from the previous day's Terra picture.
  5. GAP_RULE (`interpolated_percent`, `nodata_percent`): what is still unseen (the north-pole cap, the polar night)
     is interpolated from the surrounding cover by a smooth pyramid fill (a polar cap averaged towards its pole),
     full up to FILL_SOFT_DEG from seen places, fading to clear by FILL_MAX_DEG: no hard edge; not measured, said.
  - Pin: the LAYERs and the DATE (CLOUDS); the build prints the sha1 of each assembled raw mosaic (the decoded RGBA
    pixels) for the record. GIBS may reprocess: a sha1 that differs from CLOUDS["mosaic_sha1"] is a WARNING naming
    both, not a failure (index.json says so in `source.reprocessing`).
  - Licence and credit: NASA's data are open (no restrictions; credit requested); the wording is read by --probe
    from GIBS's own documentation pages (GIBS_DOCS). Until a person pins CLOUDS["license"] the body is unpublishable.
  - Size: the channel may not grow past CLOUDS_MAX_BYTES (the repository's data cap): the build stops if it does.
SOURCE 2: a Commons cloud picture (white on black, grey value = opacity) if a probe ever finds one (COMMONS_CLOUDS,
the earlier path; probe run 47518983264 found none: "Cloud combined 2048.jpg" does not exist).

  python tools/universe/builders/bodyclouds.py --probe [--date 2025-06-21]     # GIBS + Commons (network)
  python tools/universe/builders/bodyclouds.py --trial --date 2025-09-22       # 2048 x 1024 trial, pictures in the log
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
               "MODIS_Aqua_CorrectedReflectance_TrueColor", "VIIRS_NOAA20_CorrectedReflectance_TrueColor")
# The day's other true-colour pictures, taken per place with Terra's by GLINT_RULE (a few hours after Terra; their
# glint lies elsewhere). Names TO VERIFY by the trial (a missing layer: WMS answers an XML error, not a PNG).
COMPANION_LAYERS = ("MODIS_Aqua_CorrectedReflectance_TrueColor", "VIIRS_NOAA20_CorrectedReflectance_TrueColor")
# MODIS Terra bands 7-2-1 (R = 2.1 um, G = 0.86 um, B = 0.65 um): snow and ice cyan, clouds white. TO VERIFY.
ICE_LAYER = "MODIS_Terra_CorrectedReflectance_Bands721"
# When each satellite passes (the card's words; nominal crossing times have drifted, so no clock time is said).
GIBS_PASS = {"MODIS_Terra_CorrectedReflectance_TrueColor": "in the morning",
             "MODIS_Aqua_CorrectedReflectance_TrueColor": "in the early afternoon",
             "VIIRS_SNPP_CorrectedReflectance_TrueColor": "in the early afternoon",
             "VIIRS_NOAA20_CorrectedReflectance_TrueColor": "in the early afternoon"}
# Local solar time of each layer's pictures (for the card's "about HH:MM local time"), TO VERIFY.
GIBS_LOCAL_TIME = {"MODIS_Terra_CorrectedReflectance_TrueColor": "10:30",
                   "VIIRS_SNPP_CorrectedReflectance_TrueColor": "13:30",
                   "MODIS_Aqua_CorrectedReflectance_TrueColor": "13:30",
                   "VIIRS_NOAA20_CorrectedReflectance_TrueColor": "13:30"}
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
    # v164: the day's pictures of two later satellites (GLINT_RULE) and Terra's 7-2-1 picture (ICE_RULE_SWIR).
    "companions": COMPANION_LAYERS,
    "ice_layer": ICE_LAYER,
    "fill_from_previous_day": True,
    "mosaic_sha1": None,        # printed by the build (sha1 of the decoded RGBA mosaic): a change is a warning only
    # NASA's media usage guidelines (read on run 47514557317): NASA content "generally are not subject to
    # copyright in the United States"; GIBS asks for the acknowledgement in the credit text below.
    "license": "Not subject to copyright in the United States (NASA media usage guidelines); acknowledgement asked",
    "credit_id": "nasa_gibs_clouds",
    "credit": {
        "short": "NASA EOSDIS GIBS",
        # The second sentence is GIBS's own acknowledgement, as the probe read it (run 47531315799).
        "text": "Clouds: derived from MODIS Terra and Aqua and VIIRS NOAA-20 corrected-reflectance imagery (true "
                "colour; MODIS bands 7-2-1). We acknowledge the use "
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
FILL_RULE_SAME_DAY = ("what none of the day's pictures saw is taken from the previous UTC day's Terra picture (its own "
                      "7-2-1 picture for the ice) where that day saw it")
ICE_RULE = ("where the Blue Marble colour map is itself white (V >= 0.75 and S <= 0.12: the ice sheets of Antarctica "
            "and Greenland, high glaciers) snow cannot be told from cloud: the cover there is left clear and "
            "counted; seasonal snow and sea ice elsewhere are not masked and can read as cloud")
ICE_V, ICE_S = 0.75, 0.12

# Snow and ice from the 7-2-1 picture (8-bit as GIBS serves it, r = R / 255 the 2.1 um band, b = B / 255 the 0.65 um
# band): ice = ramp((b - r) / (b + r); ICE_INDEX) x ramp(b; ICE_BRIGHT). Snow and ice are dark at 2.1 um and bright
# in the visible (cyan: index near 0.5 after GIBS's brightening stretch); water clouds are bright in both (white,
# index near 0); ice-crystal clouds a little cyan (index about 0.15); vegetation and sea are dark in b. TO VERIFY on
# the trial's Antarctic picture (its panel "ice").
ICE_INDEX = (0.30, 0.45)
ICE_BRIGHT = (0.50, 0.70)
ICE_RULE_SWIR = ("snow and ice told from cloud by MODIS Terra's bands 7-2-1 picture of the same day (2.1, 0.86, 0.65 "
                 "um; ice is dark at 2.1 um, cloud is not): with r and b its red (2.1 um) and blue (0.65 um) over 255, "
                 "ice = ramp((b - r) / (b + r) from 0.30 to 0.45) x ramp(b from 0.50 to 0.70); Terra's cover is "
                 "multiplied by (1 - ice); where either day's 7-2-1 picture saw ice the true-colour-only pictures take "
                 "Terra's value (none if Terra did not see the place that day)")
GLINT_RULE = ("per place the lower median of the covers derived from the day's true-colour pictures of up to three "
              "satellites a few hours apart (the middle of three, the lower of two, the one of one): sun glint on the "
              "sea lies in a different place in each picture, clouds mostly do not; clouds moved between the "
              "pictures, so cloud edges are those of one picture or another")
FILL_SOFT_DEG, FILL_MAX_DEG = 3.0, 6.0
GAP_RULE = ("what no picture of the day or the previous day saw is interpolated from the surrounding cover (a "
            "smooth pyramid fill; a cap round a pole averaged towards the pole): in full up to 3 degrees from a seen "
            "place, fading to clear by 6 degrees; interpolated, not measured")
CHANGE = 0.1               # a step "changed" a pixel when its cover moved by more than this (the counts)
# The repository's data cap: the published v157 channel (8192 x 4096 source, levels 0..3) is about 19 MB; the new one
# may not be bigger. The manager may set this to the published byte count exactly.
CLOUDS_MAX_BYTES = 18_000_000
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


# ---------------------------------------------------------------- the cleaner cover (v164): ICE, GLINT, FILL, GAP

def ice_score(rgba721: np.ndarray) -> np.ndarray:
    """float32 (H, W) 0..1: how surely a 7-2-1 pixel is snow or ice (ICE_INDEX, ICE_BRIGHT); 0 where no data."""
    out = np.zeros(rgba721.shape[:2], np.float32)
    for r0 in range(0, rgba721.shape[0], 512):
        c = rgba721[r0:r0 + 512].astype(np.float32) / 255.0
        r, b = c[..., 0], c[..., 2]
        index = (b - r) / np.maximum(b + r, 1e-6)
        out[r0:r0 + 512] = _ramp(index, *ICE_INDEX) * _ramp(b, *ICE_BRIGHT) * (rgba721[r0:r0 + 512, :, 3] > 0)
    return out


def lower_median(values: list[np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    """(per pixel the lower median of the finite values: the middle of three, the lower of two, the one of one,
    NaN of none; how many were finite). values: float32 (H, W) arrays, NaN = not seen."""
    out = np.empty(values[0].shape, np.float32)
    count = np.empty(values[0].shape, np.int8)
    for r0 in range(0, out.shape[0], 512):
        stack = np.stack([v[r0:r0 + 512] for v in values])
        n = np.isfinite(stack).sum(0)
        srt = np.sort(stack, axis=0)                      # NaN sorts last
        pick = np.take_along_axis(srt, (np.maximum(n - 1, 0) // 2)[None], 0)[0]
        out[r0:r0 + 512] = np.where(n > 0, pick, np.nan)
        count[r0:r0 + 512] = n
    return out, count


def _halvable(a: np.ndarray) -> bool:
    return a.shape[0] > 1 and a.shape[0] % 2 == 0 and a.shape[1] % 2 == 0


def _half(a: np.ndarray) -> np.ndarray:
    """The 2 x 2 mean of an equirectangular field of even height and width (so each level covers the same sphere)."""
    return 0.25 * (a[0::2, 0::2] + a[1::2, 0::2] + a[0::2, 1::2] + a[1::2, 1::2])


def _grow(a: np.ndarray, shape: tuple[int, int]) -> np.ndarray:
    """A coarse equirectangular field resampled bilinearly to `shape` (longitude wraps, latitude clamps)."""
    hc, wc = a.shape
    h, w = shape
    y = (np.arange(h) + 0.5) * hc / h - 0.5
    x = (np.arange(w) + 0.5) * wc / w - 0.5
    y0 = np.floor(y).astype(int)
    fy = (y - y0).astype(np.float32)[:, None]
    y1, y0 = np.clip(y0 + 1, 0, hc - 1), np.clip(y0, 0, hc - 1)
    x0 = np.floor(x).astype(int)
    fx = (x - x0).astype(np.float32)
    x1, x0 = (x0 + 1) % wc, x0 % wc
    out = np.empty(shape, np.float32)
    for r0 in range(0, h, 512):
        sl = slice(r0, r0 + 512)
        top, bot = a[y0[sl]], a[y1[sl]]
        out[sl] = ((top[:, x0] * (1 - fx) + top[:, x1] * fx) * (1 - fy[sl])
                   + (bot[:, x0] * (1 - fx) + bot[:, x1] * fx) * fy[sl])
    return out


def pyramid_fill(field: np.ndarray, gap: np.ndarray) -> np.ndarray:
    """float32 (H, W): `field` where not gap, and in the gaps a smooth interpolation of the surrounding values (a
    push-pull pyramid: each coarser level the mean of the seen values, read back bilinearly into the unseen part).
    Seen pixels are returned unchanged. A gap cap round a pole (whole rows) is then averaged towards its pole, so
    the pole is one value, not a pinwheel."""
    seen = (~gap).astype(np.float32)
    cs, ws = [np.where(gap, 0.0, field).astype(np.float32)], [seen]
    while _halvable(cs[-1]):
        cs.append(_half(cs[-1]))
        ws.append(_half(ws[-1]))
    mean = float(cs[-1].sum() / max(float(ws[-1].sum()), 1e-12))        # the top: a block nothing saw takes the mean
    f = np.where(ws[-1] > 0, cs[-1] / np.maximum(ws[-1], 1e-12), mean).astype(np.float32)
    for k in range(len(cs) - 2, -1, -1):
        # a block's own mean, trusted in full once a quarter of it is seen (so far places do not bleed in)
        a = np.clip(4.0 * ws[k], 0.0, 1.0)
        f = a * (cs[k] / np.maximum(ws[k], 1e-12)) + (1.0 - a) * _grow(f, cs[k].shape)
    whole = gap.all(1)
    h = gap.shape[0]
    for rows in (np.arange(h), np.arange(h)[::-1]):      # the north cap from the top row, the south from the bottom
        r = 0
        while r < h and whole[rows[r]]:
            r += 1
        for i in range(r if r < h else 0):
            t = (r - i) / r
            f[rows[i]] = (1 - t) * f[rows[i]] + t * f[rows[i]].mean()
    return np.where(gap, f, field).astype(np.float32)


def gap_fade(gap: np.ndarray) -> np.ndarray:
    """float32 (H, W): 1 within FILL_SOFT_DEG of a seen place, falling smoothly to 0 at FILL_MAX_DEG (distance in
    degrees of the map, on a grid of about 1 degree, read back bilinearly)."""
    h = gap.shape[0]
    seen = (~gap).astype(np.float32)
    for _ in range(max(0, int(np.floor(np.log2(h / 180))))):
        if not _halvable(seen):
            break
        seen = _half(seen)
    cur = seen > 0
    step = 180.0 / cur.shape[0]
    n = int(np.ceil(FILL_MAX_DEG / step)) + 1
    dist = np.where(cur, 0.0, n + 1.0).astype(np.float32)
    for i in range(1, n + 1):
        grown = cur.copy()
        grown[1:] |= cur[:-1]
        grown[:-1] |= cur[1:]
        grown |= np.roll(grown, 1, 1) | np.roll(grown, -1, 1)
        dist[grown & ~cur] = i
        cur = grown
    return (1.0 - _ramp(_grow(dist * step, gap.shape), FILL_SOFT_DEG, FILL_MAX_DEG)).astype(np.float32)


def _changed(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    return np.isfinite(a) & np.isfinite(b) & (np.abs(np.nan_to_num(a) - np.nan_to_num(b)) > CHANGE)


def area_mean(cover: np.ndarray, where: np.ndarray | None = None) -> float:
    """The area-weighted mean of an equirectangular (H, W) field (over `where` if given)."""
    w = _row_weights(cover.shape[0])[:, None] * (np.ones(cover.shape[:2]) if where is None else where)
    return float((np.nan_to_num(cover) * w).sum() / max(float(w.sum()), 1e-12))


LAT_BANDS = ((90, 60), (60, 30), (30, 0), (0, -30), (-30, -60), (-60, -90))


def band_means(cover: np.ndarray) -> list[float]:
    """The area mean cover in each LAT_BANDS band (north first)."""
    h = cover.shape[0]
    lat = 90 - (np.arange(h) + 0.5) / h * 180
    return [round(area_mean(cover, np.broadcast_to(((lat <= a) & (lat > b))[:, None], cover.shape)), 4)
            for a, b in LAT_BANDS]


def derive_clean(day: np.ndarray, previous: np.ndarray | None = None, companions: tuple | list = (),
                 swir: np.ndarray | None = None, swir_previous: np.ndarray | None = None,
                 colour: np.ndarray | None = None, *, names: tuple | list = (), stages: bool = False
                 ) -> tuple[np.ndarray, dict, dict]:
    """(cover float32 (H, W, 1), what was done, stages) from the day's Terra true-colour mosaic (H, W, 4), the
    previous day's, the day's companion true-colour mosaics, and Terra's 7-2-1 mosaics of the day and the previous
    day (all the same size), by ICE_RULE_SWIR, GLINT_RULE, FILL_RULE_SAME_DAY and GAP_RULE. Without a 7-2-1
    picture the colour map's ICE_RULE is used (local files). Percentages are of the sphere's area. stages (when
    asked): the arrays after each step, for the trial's pictures."""
    shape = day.shape[:2]
    for label, a in (("previous", previous), ("7-2-1", swir), ("previous 7-2-1", swir_previous),
                     *((f"companion {i + 1}", c) for i, c in enumerate(companions))):
        if a is not None and a.shape[:2] != shape:
            raise ValueError(f"the {label} mosaic is {a.shape}, the day's {day.shape}")
    gap_day = nodata(day)
    terra = cover_from_truecolour(day)
    terra[gap_day] = np.nan
    # 1. snow and ice
    if swir is not None:
        ice_day = ice_score(swir)
        ice_prev = ice_score(swir_previous) if swir_previous is not None else None
        known = ~nodata(swir) if swir_previous is None else ~(nodata(swir) & nodata(swir_previous))
        surface = ice_day if ice_prev is None else np.maximum(ice_day, ice_prev)
        if (~known).any() and known.any():       # unseen by both 7-2-1 pictures: the ice of the surroundings
            surface = pyramid_fill(surface, ~known)
        ice_rule = ICE_RULE_SWIR
    elif colour is not None:
        ice_day = ice_mask(colour, shape).astype(np.float32)
        ice_prev, surface, ice_rule = ice_day, ice_day, ICE_RULE
    else:
        ice_day = np.zeros(shape, np.float32)
        ice_prev, surface, ice_rule = None, ice_day, "none: snow and ice can read as cloud"
    after_ice = terra * (1.0 - ice_day)
    # 2. the day's pictures, per place the lower median (glint)
    values = [after_ice]
    seen_by = [area_percent(~gap_day)]
    for comp in companions:
        c = cover_from_truecolour(comp)
        unseen = nodata(comp)
        seen_by.append(area_percent(~unseen))
        own = (1.0 - surface) * c + surface * after_ice                 # NaN where Terra did not see
        own = np.where(np.isfinite(own), own, np.where(surface < 0.5, (1.0 - surface) * c, np.nan))
        own[unseen] = np.nan
        values.append(own.astype(np.float32))
        del c, own
    combined, count = lower_median(values) if companions else (after_ice.copy(), (~gap_day).astype(np.int8))
    del values
    cover = combined.copy()
    gap = count == 0
    # 3. the previous day's Terra picture
    filled = np.zeros(shape, bool)
    if previous is not None:
        prev_cover = cover_from_truecolour(previous)
        if ice_prev is not None:
            prev_cover *= 1.0 - ice_prev
        filled = gap & ~nodata(previous)
        cover[filled] = prev_cover[filled]
        gap = gap & ~filled
        del prev_cover
    # 4. what nothing saw: interpolated near seen places, clear far from them
    interpolated = np.zeros(shape, bool)
    fade = np.ones(shape, np.float32)
    if gap.any() and not gap.all():
        fade = gap_fade(gap)
        fill = pyramid_fill(np.nan_to_num(cover), gap)
        cover = np.where(gap, fill * fade, cover)
        interpolated = gap & (fade >= 0.5)
        del fill
    cover = np.nan_to_num(np.clip(cover, 0.0, 1.0)).astype(np.float32)
    real = ~gap
    info = {
        "companions": list(names),
        "seen_percent": [round(p, 2) for p in seen_by],
        "ice_masked_percent": round(area_percent(_changed(terra, after_ice)), 2),
        "combined_changed_percent": round(area_percent(_changed(after_ice, combined)), 2),
        "same_day_filled_percent": round(area_percent(gap_day & (count > 0)), 2),
        "filled_percent": round(area_percent(filled), 2),
        "interpolated_percent": round(area_percent(interpolated), 2),
        "nodata_percent": round(area_percent(gap & ~interpolated), 2),
        "cover_where_seen": round(area_mean(cover, real), 4),
        "cover_mean": round(area_mean(cover), 4),
        "cover_by_latitude": band_means(cover),
        "ice_rule": ice_rule,
    }
    out = {}
    if stages:
        out = {"terra": terra, "ice": ice_day, "surface": surface, "after_ice": after_ice, "combined": combined,
               "gap": gap, "filled": filled, "interpolated": interpolated, "fade": fade}
    return cover[:, :, None], info, out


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


def _and(words: list[str]) -> str:
    return words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]


def derived_texts(layer: str, date: str, fill_date: str | None, info: dict) -> tuple[str, str]:
    """(snapshot, accuracy): what index.json and the card say about a derived GIBS cover (the accuracy: two
    sentences, every step said; the numbers are percent of the sphere)."""
    names = [layer, *info.get("companions", [])]
    sats = [satellite(n) for n in names]
    if len(names) > 1:
        when: dict[str, list[str]] = {}
        for n in names:
            when.setdefault(GIBS_PASS.get(n, "at its pass (to verify)"), []).append(satellite(n).split(" (")[0])
        passes = ", ".join(f"{_and(v)} {k}" for k, v in when.items())
        what = (f"{len(names)} true-colour pictures of {date} (UTC) from NASA GIBS ({passes}; clouds moved between "
                "them): per place the middle value, which removes sun glint")
    else:
        what = (f"NASA's {sats[0]} true-colour mosaic of {date} (UTC), each place seen once "
                f"{GIBS_PASS.get(layer, 'at its pass (to verify)')} local time, not one instant")
    rule = info.get("ice_rule", "")
    ice = ("snow and ice told apart by MODIS's 2.1 micron band" if rule == ICE_RULE_SWIR else
           f"the ice sheets shown clear ({info['ice_masked_percent']:g}%), sea ice and snow elsewhere can read as "
           "cloud" if rule == ICE_RULE else "sea ice and snow can read as cloud")
    snapshot = (f"a composite of one UTC day, {date}: {_and(sats)}, each place seen once by each, not one instant"
                + (f"; gaps filled from {fill_date}" if fill_date else "")
                + "; not live; any motion the app shows is simulated")
    accuracy = (f"Cloud cover derived by stated rules from {what}; {ice}. "
                + (f"Gaps filled from {fill_date} ({info['filled_percent']:g}% of the sphere), " if fill_date
                   else "Gaps: ")
                + f"unseen places interpolated from around them ({info['interpolated_percent']:g}%, not measured) "
                f"or clear ({info['nodata_percent']:g}%); opacity from brightness, not a measured optical depth.")
    return snapshot, accuracy


def derived_extra(layer: str, date: str, fill_date: str | None, info: dict) -> dict:
    snapshot, _ = derived_texts(layer, date, fill_date, info)
    return {"encoding": "grey: cloud cover of the texel = V / 255 (0 clear, 1 opaque), derived from true-colour "
                        "pictures by the rules in `rule`, `ice_rule`, `glint_rule`, `fill_rule` and `gap_rule`, "
                        "area-averaged; not a measured optical depth",
            "derived": True, "rule": COVER_RULE, "glint_rule": GLINT_RULE if info.get("companions") else None,
            "fill_rule": FILL_RULE_SAME_DAY, "gap_rule": GAP_RULE,
            "date": date, "fill_date": fill_date, "snapshot": snapshot, **info}


def fetch_gibs(report, *, layer: str | None = None, date: str | None = None, colour: np.ndarray | None = None,
               log=print, opener=None, sleep=time.sleep, width: int = GIBS_WIDTH, piece: int = GIBS_PIECE,
               companions: tuple | None = None, ice_layer: str | None = None) -> tuple[np.ndarray, dict, dict]:
    """(cover (H, W, 1), source, channel extra) from GIBS: the pinned CLOUDS layers and date, or ones given on the
    command line (then "pinned": false: not publishable). Six mosaics: Terra true colour and 7-2-1 of the day and
    the day before, the companions' true colour of the day (derive_clean). Every mosaic sha1 is printed; a pinned
    one that differs is a warning (GIBS may reprocess), not a failure. `colour` (the colour map) is used only when
    no 7-2-1 layer is set (ICE_RULE)."""
    want_layer, want_date = layer or CLOUDS["layer"], date or CLOUDS["date"]
    comps = tuple(CLOUDS.get("companions", ()) if companions is None else companions)
    ice = CLOUDS.get("ice_layer") if ice_layer is None else ice_layer
    report.check("clouds: a GIBS layer and a UTC day", bool(want_layer and want_date),
                 "pinned in code" if pinned(CLOUDS) and not (layer or date) else
                 (f"{want_layer} {want_date}, given on the command line, NOT pinned in code" if want_layer and want_date
                  else "none: run bodyclouds.py --probe, read it, pin CLOUDS (or --clouds-date)"))
    report.check("clouds: the day is YYYY-MM-DD", bool(want_date and DAY_RE.match(want_date)), str(want_date))
    report.gate()
    fill_date = previous_day(want_date) if CLOUDS["fill_from_previous_day"] else None

    def get(lay, d):
        return fetch_mosaic(lay, d, width=width, piece=piece, log=log, opener=opener, sleep=sleep)

    shas = {}
    day = get(want_layer, want_date)
    shas[f"{want_layer} {want_date}"] = mosaic_sha1(day)
    prev = swir = swir_prev = None
    if fill_date:
        prev = get(want_layer, fill_date)
        shas[f"{want_layer} {fill_date}"] = mosaic_sha1(prev)
    if ice:
        swir = get(ice, want_date)
        shas[f"{ice} {want_date}"] = mosaic_sha1(swir)
        if fill_date:
            swir_prev = get(ice, fill_date)
            shas[f"{ice} {fill_date}"] = mosaic_sha1(swir_prev)
    others = []
    for comp in comps:
        others.append(get(comp, want_date))
        shas[f"{comp} {want_date}"] = mosaic_sha1(others[-1])
    sha_day = shas[f"{want_layer} {want_date}"]
    for what, sha in shas.items():
        log(f"clouds: mosaic sha1 {sha} ({what}, {width} x {width // 2}, decoded RGBA)")
    same_pin = pinned(CLOUDS) and (want_layer, want_date) == (CLOUDS["layer"], CLOUDS["date"])
    if same_pin and CLOUDS["mosaic_sha1"] and CLOUDS["mosaic_sha1"] != sha_day:
        log(f"WARNING clouds: the mosaic's sha1 is {sha_day}, the pinned record says {CLOUDS['mosaic_sha1']}: GIBS "
            "has reprocessed this day (or the request changed). Not a failure; look at the contact sheet.")
    cover, info, _ = derive_clean(day, prev, others, swir, swir_prev, None if ice else colour, names=comps)
    del day, prev, others, swir, swir_prev
    report.check("clouds: some of the sphere seen", info["nodata_percent"] < 60, f"no data {info['nodata_percent']}%")
    report.gate()
    log(f"clouds: {info['ice_masked_percent']}% ice (Terra's cover lowered), {info['combined_changed_percent']}% "
        f"changed by the median of {1 + len(comps)} pictures, {info['same_day_filled_percent']}% of Terra's gaps seen "
        f"by the others, {info['filled_percent']}% filled from {fill_date}, {info['interpolated_percent']}% "
        f"interpolated, {info['nodata_percent']}% unseen (clear); mean cover {100 * info['cover_mean']:.1f}% of the "
        f"sphere ({100 * info['cover_where_seen']:.1f}% where seen); by latitude {info['cover_by_latitude']}")
    _, accuracy = derived_texts(want_layer, want_date, fill_date, info)
    licence = CLOUDS["license"] if same_pin else None
    source = {"title": f"NASA GIBS {want_layer}, {want_date}" + (f", with {', '.join(comps)}" if comps else "")
                       + (f" and {ice}" if ice else ""),
              "layer": want_layer, "companions": list(comps), "ice_layer": ice, "url": GIBS_WMS,
              "request": f"WMS 1.3.0 GetMap, EPSG:4326, PNG, {len(pieces(width, piece))} pieces of {piece} px a "
                         f"picture, {len(shas)} pictures",
              "size": f"{width} x {width // 2}", "date": want_date, "fill_date": fill_date,
              "mosaic_sha1": sha_day, "mosaic_sha1s": shas, "mosaic_sha1_pinned": CLOUDS["mosaic_sha1"],
              "fill_mosaic_sha1": shas.get(f"{want_layer} {fill_date}"),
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
                     layer: str = GIBS_LAYERS[0], *, companions: tuple | list = (), swir: Path | None = None,
                     swir_previous: Path | None = None) -> tuple[np.ndarray, dict, dict]:
    """(cover, source, extra) derived from local pictures exactly as from GIBS (derive_clean; a test: "test
    picture"): the day's true colour, the previous day's, companion true-colour pictures, 7-2-1 pictures."""
    data = day.read_bytes()
    rgba = decode_rgba(data)

    def read(p):
        return decode_rgba(p.read_bytes()) if p else None
    fill_date = (previous_day(date) if DAY_RE.match(date) else "the previous picture") if previous else None
    cover, info, _ = derive_clean(rgba, read(previous), [read(c) for c in companions], read(swir),
                                  read(swir_previous), None if swir else colour,
                                  names=[Path(c).name for c in companions])
    source = {**local_source(day, data, rgba, date), "mosaic_sha1": mosaic_sha1(rgba), "derived": True,
              "accuracy": "A local test picture, cover derived by the rule: not clouds."}
    return cover, source, derived_extra(layer, date, fill_date, info)


def check_size(index: dict, report) -> None:
    """The channel may not grow past CLOUDS_MAX_BYTES (the repository's data cap): a failed check stops the build."""
    total = sum(index["channels"][CHANNEL]["bytes"].values())
    report.check("clouds: within the data cap", total <= CLOUDS_MAX_BYTES,
                 f"{total:,} bytes, at most {CLOUDS_MAX_BYTES:,}")
    report.gate()


def build(arg, body: str, out: Path, report_cls, *, from_file: bool, max_level: int | None = None,
          colour: np.ndarray | None = None, date: str | None = None, layer: str | None = None,
          truecolour: bool = False, previous: Path | None = None, log=print) -> str:
    """bodytiles.py --clouds: the channel for `body` in out/ (its colour tiles written first). With --from-file,
    `arg` is the local cloud picture (grey = cover, or with truecolour a true-colour mosaic to derive from, and an
    optional previous day's); else GIBS (CLOUDS, or --clouds-date / --clouds-layer until pinned), or the pinned
    Commons picture. `colour`: the colour map, for ICE_RULE when no 7-2-1 picture is used. Returns the contact
    sheet's name. Stops (SystemExit) if the channel is over CLOUDS_MAX_BYTES."""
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
    index = tile_clouds(cover, body, out, source=source, max_level=max_level, extra=extra, log=log)
    try:
        check_size(index, report_cls("bodyclouds size"))
    except Exception as err:  # noqa: BLE001  (a ValidationError or a test's SystemExit: the build stops)
        raise SystemExit(str(err)) from err
    return f"{body}_clouds_contact.png"


# ---------------------------------------------------------------- a trial and the probe

# The trial's views: (name, kind, ...): a longitude/latitude box (lon0, lon1, lat0, lat1; lon1 may pass 180), or a
# pole seen from above (+1 north, -1 south; the radius in degrees from the pole).
TRIAL_VIEWS = (("atlantic", "box", -60.0, 30.0, -30.0, 40.0),
               ("pacific", "box", 120.0, 240.0, -40.0, 40.0),
               ("antarctica", "pole", -1, 35.0),
               ("northpole", "pole", 1, 25.0))
TRIAL_JPEG_MAX = 150_000


def view_grid(view: tuple, width: int) -> tuple[np.ndarray, np.ndarray]:
    """(lat, lon) arrays of a view's pixels (a box: width x proportional height; a pole: width x width, azimuthal
    equidistant, 0 E downwards for the north, upwards for the south)."""
    if view[1] == "box":
        lon0, lon1, lat0, lat1 = view[2:]
        height = max(1, int(round(width * (lat1 - lat0) / (lon1 - lon0))))
        lon = lon0 + (np.arange(width) + 0.5) / width * (lon1 - lon0)
        lat = lat1 - (np.arange(height) + 0.5) / height * (lat1 - lat0)
        lo, la = np.meshgrid(lon, lat)
        return la, (lo + 180.0) % 360.0 - 180.0
    sign, radius = view[2], view[3]
    u = (np.arange(width) + 0.5) / width * 2 - 1
    x, y = np.meshgrid(u, u)
    r = np.hypot(x, y) * radius
    lat = sign * (90.0 - r)
    lon = np.degrees(np.arctan2(x, y if sign > 0 else -y))
    return lat, lon


def sample(arr: np.ndarray, lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    """The nearest pixel of an equirectangular array at each (lat, lon)."""
    h, w = arr.shape[:2]
    rows = np.clip(((90.0 - lat) / 180.0 * h).astype(int), 0, h - 1)
    cols = (((lon + 180.0) % 360.0) / 360.0 * w).astype(int) % w
    return arr[rows, cols]


def _rgb(rgba: np.ndarray | None, shape) -> np.ndarray:
    """A true-colour panel, no data magenta (a missing picture: all magenta)."""
    if rgba is None:
        return np.full(shape + (3,), (255, 0, 255), np.uint8)
    out = rgba[..., :3].copy()
    out[rgba[..., 3] == 0] = (255, 0, 255)
    return out


def _grey(field: np.ndarray) -> np.ndarray:
    """A 0..1 field as a grey panel; NaN (not seen) magenta."""
    out = np.repeat(np.clip(np.rint(255 * np.nan_to_num(field)), 0, 255).astype(np.uint8)[..., None], 3, -1)
    out[~np.isfinite(field)] = (255, 0, 255)
    return out


def _sheet(panels: list[tuple[str, np.ndarray]], cols: int) -> np.ndarray:
    """Panels of one size in a grid, each labelled in its top left corner, 4 px white between."""
    from PIL import Image, ImageDraw  # noqa: PLC0415
    h, w = panels[0][1].shape[:2]
    rows = (len(panels) + cols - 1) // cols
    out = np.full((rows * (h + 4) - 4, cols * (w + 4) - 4, 3), 255, np.uint8)
    for k, (_, p) in enumerate(panels):
        r, c = divmod(k, cols)
        out[r * (h + 4):r * (h + 4) + h, c * (w + 4):c * (w + 4) + w] = p
    im = Image.fromarray(out)
    draw = ImageDraw.Draw(im)
    for k, (label, _) in enumerate(panels):
        r, c = divmod(k, cols)
        x, y = c * (w + 4) + 3, r * (h + 4) + 2
        draw.rectangle((x - 2, y - 1, x + 6 * len(label) + 2, y + 11), fill=(0, 0, 0))
        draw.text((x, y), label, fill=(255, 255, 0))
    return np.asarray(im)


def jpeg(arr: np.ndarray, max_bytes: int = TRIAL_JPEG_MAX) -> bytes:
    """A JPEG of at most max_bytes: lower quality first, then half the size, until it fits."""
    from PIL import Image  # noqa: PLC0415
    im = Image.fromarray(arr)
    while True:
        for quality in (85, 75, 65, 55, 45):
            buf = io.BytesIO()
            im.save(buf, "JPEG", quality=quality)
            if buf.tell() <= max_bytes:
                return buf.getvalue()
        im = im.resize((max(1, im.width // 2), max(1, im.height // 2)), Image.Resampling.BILINEAR)


def _png_bytes(cover: np.ndarray) -> int:
    from PIL import Image  # noqa: PLC0415
    buf = io.BytesIO()
    Image.fromarray(np.clip(np.rint(255 * np.nan_to_num(cover)), 0, 255).astype(np.uint8), "L").save(
        buf, "PNG", optimize=True)
    return buf.tell()


def trial_pictures(date: str, pictures: dict, old: np.ndarray, new: np.ndarray, st: dict, log=print) -> list[str]:
    """The trial's JPEGs in the log (base64): the whole map (Terra true colour, the old cover, the new cover, what
    each step changed) and each TRIAL_VIEWS view (the pictures and the steps side by side). Returns their names."""
    from tools.universe.builders import globes  # noqa: PLC0415
    h, w = old.shape
    names = []
    # what changed, as colour: red = lowered as ice, green = changed by the median (glint), blue = interpolated or
    # filled from the previous day (bright blue interpolated, dim blue the previous day)
    change = np.zeros((h, w, 3), np.uint8)
    change[..., 0] = np.clip(255 * np.nan_to_num(st["terra"] - st["after_ice"]), 0, 255).astype(np.uint8)
    change[..., 1] = np.clip(255 * np.abs(np.nan_to_num(st["after_ice"] - st["combined"])), 0, 255).astype(np.uint8)
    change[..., 2] = np.where(st["interpolated"], 255, np.where(st["filled"], 110, 0)).astype(np.uint8)
    full = {"Terra": _rgb(pictures["terra"], (h, w)), "old cover": _grey(old), "new cover": _grey(new),
            "R ice G median B fill": change}
    pw = min(640, w)
    lat, lon = view_grid(("map", "box", -180.0, 180.0, -90.0, 90.0), pw)
    name = f"clouds_trial_map_{date}.jpg"
    globes.log_base64(name, jpeg(_sheet([(k, sample(v, lat, lon)) for k, v in full.items()], 1)), log)
    names.append(name)
    for view in TRIAL_VIEWS:
        lat, lon = view_grid(view, 240)
        panels = [("Terra", sample(full["Terra"], lat, lon))]
        for k, comp in enumerate(pictures["companions"]):
            panels.append((satellite(pictures["companion_names"][k]), sample(_rgb(comp, (h, w)), lat, lon)))
        panels.append(("7-2-1", sample(_rgb(pictures["swir"], (h, w)), lat, lon)))
        panels += [("old cover", sample(full["old cover"], lat, lon)), ("ice", sample(_grey(st["ice"]), lat, lon)),
                   ("median", sample(_grey(st["combined"]), lat, lon)),
                   ("new cover", sample(full["new cover"], lat, lon))]
        name = f"clouds_trial_{view[0]}_{date}.jpg"
        globes.log_base64(name, jpeg(_sheet(panels, 4)), log)
        names.append(name)
    return names


def trial(date: str, layer: str = GIBS_LAYERS[0], width: int = 2048, log=print, opener=None, sleep=time.sleep,
          companions: tuple | None = None, ice_layer: str | None = None) -> int:
    """A small run of the whole derivation (width x width/2 mosaics, pieces of width/2): the old cover (Terra and
    the previous day, the v157 rule without its colour-map ice mask) against the new one (derive_clean), numbers
    and pictures in the log (base64 JPEGs under TRIAL_JPEG_MAX). A companion or 7-2-1 layer that does not answer
    with a PNG is said and left out (a refusal stops the trial)."""
    comps = tuple(CLOUDS["companions"] if companions is None else companions)
    ice = CLOUDS["ice_layer"] if ice_layer is None else ice_layer

    def get(lay, d):
        return fetch_mosaic(lay, d, width=width, piece=width // 2, log=log, opener=opener, sleep=sleep)

    def optional(lay, d):
        try:
            return get(lay, d)
        except Refused:
            raise
        except RuntimeError as err:
            log(f"  [missing] {lay} {d}: {str(err)[:300]}")
            return None

    prev_date = previous_day(date)
    day, prev = get(layer, date), get(layer, prev_date)
    swir = optional(ice, date) if ice else None
    swir_prev = optional(ice, prev_date) if swir is not None else None
    got = [(c, optional(c, date)) for c in comps]
    got = [(c, m) for c, m in got if m is not None]
    log(f"trial {date} ({width} x {width // 2}), mosaic sha1s:")
    for what, m in ((f"{layer} {date}", day), (f"{layer} {prev_date}", prev), (f"{ice} {date}", swir),
                    (f"{ice} {prev_date}", swir_prev), *((f"{c} {date}", m) for c, m in got)):
        if m is not None:
            seen = ~nodata(m)
            log(f"  {what}: {mosaic_sha1(m)}; no data {area_percent(~seen):.1f}% of the sphere" +
                ("" if "Bands721" in what else
                 f", cover where seen {100 * area_mean(cover_from_truecolour(m), seen):.1f}%"))
    old, old_info = derive_cover(day, prev, None)
    old = old[..., 0]
    new, info, st = derive_clean(day, prev, [m for _, m in got], swir, swir_prev, None,
                                 names=[c for c, _ in got], stages=True)
    new = new[..., 0]
    log("trial steps (percent of the sphere's area; 'changed' = cover moved by more than "
        f"{CHANGE}):\n"
        f"  1 ice: Terra's cover lowered on {info['ice_masked_percent']}%\n"
        f"  2 median of {1 + len(got)} pictures: changed {info['combined_changed_percent']}%; Terra's gaps seen by "
        f"the others {info['same_day_filled_percent']}%\n"
        f"  3 previous day: filled {info['filled_percent']}%\n"
        f"  4 gaps: interpolated {info['interpolated_percent']}%, left clear {info['nodata_percent']}%\n"
        f"  old (v157 rule, no ice mask): no data {old_info['nodata_percent']}%, filled {old_info['filled_percent']}%")
    old_bands, new_bands = band_means(old), band_means(new)
    log("trial mean cover by latitude band (area-weighted, unseen counted clear as the app shows it): old -> new")
    for (a, b), o, n in zip(LAT_BANDS, old_bands, new_bands):
        log(f"  {a:+3d} .. {b:+3d}: {o:.3f} -> {n:.3f}")
    log(f"trial GLOBAL mean cover: old {area_mean(old):.3f} -> new {area_mean(new):.3f} (MODIS cloud fraction is "
        "usually quoted near 0.6-0.7; this is an opacity, thin cloud counts in part: measured, not tuned)")
    po, pn = _png_bytes(old), _png_bytes(new)
    log(f"trial size proxy: the cover as one 8-bit PNG at {width} x {width // 2}: old {po:,} bytes, new {pn:,} "
        f"bytes (x {pn / max(po, 1):.3f}); the published channel is about 19 MB, the cap {CLOUDS_MAX_BYTES:,}")
    pictures = {"terra": day, "swir": swir, "companions": [m for _, m in got], "companion_names": [c for c, _ in got]}
    trial_pictures(date, pictures, old, new, st, log)
    log(f"trial info: {json.dumps({k: v for k, v in info.items() if k != 'ice_rule'})}")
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
        for name in (*GIBS_LAYERS, ICE_LAYER, *GIBS_CLOUD_LAYERS):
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
    parser.add_argument("--trial", action="store_true", help="the whole derivation at 2048 x 1024 (--date: the "
                                                             "pinned day), numbers and pictures in the log")
    parser.add_argument("--companions", default=None,
                        help="with --trial: the companion true-colour layers, comma-separated ('none': none)")
    parser.add_argument("--ice-layer", default=None, help="with --trial: the 7-2-1 layer ('none': none)")
    parser.add_argument("--layer", default=GIBS_LAYERS[0], choices=GIBS_LAYERS, help="with --trial: the GIBS layer")
    parser.add_argument("--width", type=int, default=2048, help="with --trial: the mosaic's width (4096 at most)")
    parser.add_argument("--from-file", type=Path, help="a local equirectangular cloud picture, grey = cover (no network)")
    parser.add_argument("--from-truecolour", type=Path, help="a local true-colour mosaic to derive the cover from")
    parser.add_argument("--previous", type=Path, help="with --from-truecolour: the previous day's mosaic (fills gaps)")
    parser.add_argument("--companion", type=Path, action="append", default=[],
                        help="with --from-truecolour: a companion true-colour mosaic of the day (repeatable)")
    parser.add_argument("--swir", type=Path, help="with --from-truecolour: the day's 7-2-1 mosaic")
    parser.add_argument("--swir-previous", type=Path, help="with --from-truecolour: the previous day's 7-2-1 mosaic")
    parser.add_argument("--tiles", type=Path, help="with --from-file: the bodytiles folder holding earth/index.json")
    parser.add_argument("--date", default=None, help="the UTC day (probe, trial) or the date written for a local file")
    parser.add_argument("--max-level", type=int, default=None, help="cap the finest clouds level")
    args = parser.parse_args(argv)
    if args.probe:
        return probe(date=args.date or PROBE_DATE, commons=not args.no_commons)
    if args.trial:
        if args.width > 4096 or args.width % 4:
            parser.error("--width: a multiple of 4, at most 4096 (a trial is small)")
        names = re.compile(r"^[A-Za-z0-9_]+$")
        comps = None if args.companions is None else tuple(
            c for c in args.companions.split(",") if c and c != "none")
        if comps and not all(names.match(c) for c in comps):
            parser.error("--companions: GIBS layer names (letters, digits, _), comma-separated")
        ice = None if args.ice_layer is None else ("" if args.ice_layer == "none" else args.ice_layer)
        if ice and not names.match(ice):
            parser.error("--ice-layer: a GIBS layer name")
        return trial(args.date or CLOUDS["date"], args.layer, args.width, companions=comps, ice_layer=ice)
    if args.tiles and (args.from_file or args.from_truecolour):
        extra = None
        if args.from_truecolour:
            cover, source, extra = local_truecolour(args.from_truecolour, args.previous, args.date or "test", None,
                                                    companions=args.companion, swir=args.swir,
                                                    swir_previous=args.swir_previous)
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
