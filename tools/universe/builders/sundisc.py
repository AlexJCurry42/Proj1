"""Builder: the Sun's disc, ONE real full-disc picture of a stated date (layer sun_disc; docs/universe/FORMATS.md 4).

The app (js/universe/sun.js parseSunDisc, scene.js addPicture) takes one orthographic picture of the Sun's visible
face as seen from Earth at one moment, solar north up, and draws its sunspots and bright patches where they were
then, turned with the Sun's rotation since. Its meta.json entry carries, besides width and height:
  date  ISO 8601 UTC, when the picture was taken;
  disc  {cx, cy, r}: the disc's centre as SHARES of the picture's width and height from the top-left corner
        (pixel i spans [i, i+1), its centre at i + 0.5), and its radius as a share of the width (sun.js reads
        shares, not pixels; the pixels are in the fragment's informative `files` list and the log).
The continuum is kept limb-darkened as it is (the app divides out the picture's own limb darkening with its law),
so a "flattened" picture (limb darkening removed) is refused, and so is a colour table (not the measured grey).

Source (TO VERIFY ON A RUNNER: the sandbox reaches no NASA host): NASA's Solar Dynamics Observatory, HMI continuum
intensitygram (about 617 nm), from
  - SDO's browse pictures, sdo.gsfc.nasa.gov/assets/img/browse/YYYY/MM/DD/YYYYMMDD_HHMMSS_<px>_HMII.jpg (the plain
    intensitygram; _HMIIF is flattened, _HMIIC coloured: both refused by the checks), solar north up as SDO makes them;
  - JSOC, jsoc.stanford.edu/data/hmi/images/YYYY/MM/DD/ (names with "Ic"; "flat" ones are flattened);
  - Helioviewer's API (getClosestImage, getJP2Header for CROTA2 and the disc, getJP2Image);
  - Commons full-disc HMI pictures.
`--probe` asks each, one request at a time, never again after a 403, 429 or 503, and reports status, size, type,
sha1, and for each picture it can read: grey or colour, the limb fit, the limb darkening (flattened or not), and the
north-up wording or CROTA2 it read. Nothing is chosen until a person has read a probe and pinned SUN.

The disc: LIMB FIT. A threshold at LIMB_LEVEL of the disc's bright level (its 99th percentile) separates disc from
sky for a first centre (the thresholded area's centroid, radius sqrt(area / pi)); then RAYS rays are cast and, on
each, the outermost crossing of the EDGE level (EDGE_LEVEL of the way from the sky's level, the median beyond 1.2
radii, to the bright level: where the disc meets the sky) is found to a fraction of a pixel (linear interpolation of a bilinear
profile). The edge is not taken at LIMB_LEVEL: SDO's browse JPEGs are not linear in the Sun's light (they
run the limb-darkened disc down to black at the limb), so 15% of the bright level lies INSIDE the limb: on the
published 2048 px picture of 2025-06-21 that radius was 1.2% short (921.4 px against 932.3 at the edge, about 6 px
at 1000 px across), and the app placed the picture's features that much too far out; a circle is fitted to those edge points by least squares (Kasa), points more than 3 robust sigmas off are
dropped (a label, a flare at the limb) and it is fitted again, twice from the new centre. Roundness is checked: the
rms of the radial residuals, and the 2-theta term of r(theta) (an ellipse), against ROUND_RMS_PX and ROUND_FLAT.
Pixels outside OUTSIDE_BLANK radii are set to black (any label text there goes; the app reads only the disc).
Output: SIZE px (largest side), grey JPEG (quality QUALITY), at most MAX_BYTES.

  python tools/universe/builders/sundisc.py --probe [--date 2025-06-21]           # the candidates (network)
  python tools/universe/builders/sundisc.py --url URL [--date 2025-06-21T00:00:00Z] [--sha1 HEX] --log-images
                                                    # until pinned: written, NOT publishable (no manifest fragment)
  python tools/universe/builders/sundisc.py                                       # the pinned SUN (fragment)
  python tools/universe/builders/sundisc.py --from-file disc.jpg --date 2025-06-21T00:00:00Z   # offline
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import sys
import time
import urllib.parse
from pathlib import Path

import numpy as np

from tools.universe.builders import bodyclouds as polite   # ask, fetch_polite, say, doc_lines, REFUSING, Refused

LAYER = "sun_disc"
SIZE = 2048                 # the app's SUN_DISC_PX desktop cap (sun.js); a phone scales it to 1024 itself
QUALITY = 92
MAX_BYTES = 3_000_000
LIMB_LEVEL = 0.15           # the first threshold: 15% of the disc's bright level (the extreme limb is about 35-40%)
EDGE_LEVEL = 0.015          # the limb: 1.5% of the way from the sky to the bright level (where the disc meets the sky;
#                             on a sharp, linear limb this is under a pixel outside its middle)
RAYS = 720
ROUND_RMS_PX = 2.0          # at SIZE px. The real SDO 4096 px picture measures 1.63 (run 47532597528: limb fuzz and JPEG
#                             noise, the ellipse term 0.00065); a wrong fit or a cut disc is far above this
ROUND_FLAT = 0.002          # |2-theta amplitude| / r: an ellipse flatter than 0.2% is refused
FLATTENED_AT = 0.85         # I(mu = 0.3) / I(1) above this: limb darkening removed (refused)
GREY_SPREAD = 6             # 99th percentile of |R - G|, |G - B| on the disc above this: a colour table (refused)
OUTSIDE_BLANK = 1.02        # radii beyond which the picture is set to black
MU = (1.0, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1)
PROBE_DATE = "2025-06-21"
LICENSE_TO_VERIFY = "TO VERIFY ON A RUNNER (not yet read by a person)"

HOSTS = ("sdo.gsfc.nasa.gov", "jsoc.stanford.edu", "jsoc1.stanford.edu", "api.helioviewer.org", "helioviewer.org",
         "upload.wikimedia.org")
SDO_BROWSE = "https://sdo.gsfc.nasa.gov/assets/img/browse/{y}/{m}/{d}/"
JSOC_IMAGES = "http://jsoc.stanford.edu/data/hmi/images/{y}/{m}/{d}/"
HELIOVIEWER = "https://api.helioviewer.org/v2/"
HV_SOURCE_ID = 18           # Helioviewer's "SDO HMI continuum" source id: TO VERIFY (the probe prints the source)
SDO_DOCS = ("https://sdo.gsfc.nasa.gov/data/rules.php", "https://sdo.gsfc.nasa.gov/data/",
            "https://sdo.gsfc.nasa.gov/data/aiahmi/")
DOC_WORDS = ("acknowledg", "courtesy", "credit", "licen", "copyright", "restriction", "rules", "free", "north",
             "rotat", "orient")
COMMONS_SEARCHES = ("SDO HMI continuum full disk", "HMI intensitygram Sun", "Sun white light SDO HMI",
                    "Sunspots SDO HMI full disk", "Solar Dynamics Observatory HMI continuum")

# The picture, pinned once a probe has been read. Every None is TO VERIFY ON A RUNNER; until all are set the build
# writes the picture and a report but no manifest fragment (not publishable).
SUN: dict = {
    # PINNED 5 Dec 2026 from the probe read on a runner (run 47531491510): the file exists, is grey and
    # limb-darkened (I(0.3)/I(1) = 0.38), its disc is whole and round (edge rms 3.3 px of 1843).
    "url": "https://sdo.gsfc.nasa.gov/assets/img/browse/2025/06/21/20250621_001038_4096_HMII.jpg",
    "date": "2025-06-21T00:10:38Z",     # from the file name: the observation time
    "sha1": "b0d52837a087802adc133b7828403ee3425de7b3",
    "north": "solar north up (Helioviewer's header for HMI continuum reads CROTA2 = 0; SDO browse pictures)",
    # SDO's data page asks that use "properly attributes the source of the images or data as" the credit below;
    # NASA's media usage guidelines: "generally are not subject to copyright in the United States".
    "license": "Not subject to copyright in the United States (NASA media usage guidelines); attribution asked",
    "max_source_bytes": 40_000_000,
    "credit_id": "nasa_sdo_hmi",
    "credit": {
        "short": "NASA/SDO and the HMI science team",
        # SDO's own wording, as the probe read it.
        "text": "Sun: HMI continuum intensitygram. Courtesy of NASA/SDO and the AIA, EVE, and HMI science teams.",
        "url": "https://sdo.gsfc.nasa.gov/data/rules.php",
    },
}


def pinned(entry: dict) -> bool:
    return all(entry.get(k) for k in ("url", "date", "sha1", "north", "license"))


# ---------------------------------------------------------------- dates and names

ISO_UTC = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")


def date_from_name(name: str) -> str | None:
    """'2025-06-21T00:00:00Z' from a name holding YYYYMMDD_HHMMSS (SDO browse, JSOC), else None."""
    m = re.search(r"(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})", name)
    return f"{m[1]}-{m[2]}-{m[3]}T{m[4]}:{m[5]}:{m[6]}Z" if m else None


def check_url(url: str) -> None:
    u = urllib.parse.urlparse(url)
    if u.scheme not in ("https", "http") or u.hostname not in HOSTS:
        raise SystemExit(f"--url: only {', '.join(HOSTS)} (http or https), not {url!r}")


# ---------------------------------------------------------------- the picture

def load(data: bytes) -> np.ndarray:
    """uint8 (H, W, 3) of a JPEG, PNG or JPEG 2000 file (grey files repeated in three channels)."""
    from PIL import Image  # noqa: PLC0415
    Image.MAX_IMAGE_PIXELS = 100_000_000
    with Image.open(io.BytesIO(data)) as im:
        if im.mode in ("I;16", "I;16B", "I", "F"):      # 16-bit JPEG 2000: scaled to 8 bits by its own 99.9th percentile
            a = np.asarray(im, dtype=np.float64)
            a = np.clip(a / max(np.percentile(a, 99.9), 1e-9) * 255, 0, 255).astype(np.uint8)
            return np.repeat(a[..., None], 3, -1)
        return np.asarray(im.convert("RGB")).copy()


def grey_spread(rgb: np.ndarray, mask: np.ndarray) -> float:
    """99th percentile of the channel differences on the disc: about 0 for a grey picture, large for a colour table."""
    c = rgb[mask].astype(np.int16)
    if not c.size:
        return 0.0
    return float(np.percentile(np.maximum(np.abs(c[:, 0] - c[:, 1]), np.abs(c[:, 1] - c[:, 2])), 99))


def bilinear(img: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    h, w = img.shape
    x = np.clip(x, 0, w - 1.001)
    y = np.clip(y, 0, h - 1.001)
    x0, y0 = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy = x - x0, y - y0
    return ((img[y0, x0] * (1 - fx) + img[y0, x0 + 1] * fx) * (1 - fy)
            + (img[y0 + 1, x0] * (1 - fx) + img[y0 + 1, x0 + 1] * fx) * fy)


def _kasa(x: np.ndarray, y: np.ndarray) -> tuple[float, float, float]:
    a = np.column_stack([x, y, np.ones_like(x)])
    sol, *_ = np.linalg.lstsq(a, x * x + y * y, rcond=None)
    cx, cy = sol[0] / 2, sol[1] / 2
    return float(cx), float(cy), float(np.sqrt(sol[2] + cx * cx + cy * cy))


def fit_limb(grey: np.ndarray, rays: int = RAYS) -> dict:
    """The disc of a full-disc picture (H, W) float: centre (cx, cy) in pixel coordinates (pixel centres at
    integers), radius r (px), rms of the edge points about the circle, flattening (the 2-theta term over r),
    the threshold used and how many edge points were kept. Raises ValueError when no disc is found."""
    bright = float(np.percentile(grey, 99))
    level = LIMB_LEVEL * bright
    mask = grey > level
    if mask.sum() < 100:
        raise ValueError("no disc: nothing brighter than the threshold")
    ys, xs = np.nonzero(mask)
    cx, cy, r = float(xs.mean()), float(ys.mean()), float(np.sqrt(mask.sum() / np.pi))
    h, w = grey.shape
    yy, xx = np.mgrid[0:h, 0:w]
    far = np.hypot(xx - cx, yy - cy) > 1.2 * r
    sky = float(np.median(grey[far])) if far.sum() >= 100 else 0.0
    level = sky + EDGE_LEVEL * (bright - sky)
    theta = np.arange(rays) * 2 * np.pi / rays
    for _ in range(3):
        steps = np.arange(0.7 * r, 1.3 * r, 0.25)
        px = cx + np.cos(theta)[:, None] * steps[None, :]
        py = cy + np.sin(theta)[:, None] * steps[None, :]
        prof = bilinear(grey, px, py)
        above = prof >= level
        ex, ey, keep = [], [], []
        for k in range(rays):
            idx = np.nonzero(above[k])[0]
            if not idx.size or idx[-1] + 1 >= steps.size:
                continue
            i = idx[-1]
            v0, v1 = prof[k, i], prof[k, i + 1]
            t = (v0 - level) / (v0 - v1) if v0 != v1 else 0.0
            s = steps[i] + t * (steps[i + 1] - steps[i])
            ex.append(cx + np.cos(theta[k]) * s)
            ey.append(cy + np.sin(theta[k]) * s)
            keep.append(k)
        ex, ey, keep = np.array(ex), np.array(ey), np.array(keep)
        if ex.size < rays // 4:
            raise ValueError(f"no clear limb: {ex.size} of {rays} rays crossed it")
        cx, cy, r = _kasa(ex, ey)
        res = np.hypot(ex - cx, ey - cy) - r
        sigma = max(1.4826 * float(np.median(np.abs(res - np.median(res)))), 0.1)
        good = np.abs(res) <= 3 * sigma
        cx, cy, r = _kasa(ex[good], ey[good])
    res = np.hypot(ex[good] - cx, ey[good] - cy) - r
    ang = np.arctan2(ey[good] - cy, ex[good] - cx)
    a = np.column_stack([np.cos(2 * ang), np.sin(2 * ang), np.ones_like(ang)])
    coef, *_ = np.linalg.lstsq(a, res, rcond=None)
    return {"cx": cx, "cy": cy, "r": r, "rms_px": float(np.sqrt(np.mean(res ** 2))),
            "flattening": float(np.hypot(coef[0], coef[1]) / r), "threshold": level, "sky": sky, "bright": bright,
            "edge_points": int(good.sum()), "rays": rays}


def limb_profile(grey: np.ndarray, fit: dict) -> dict:
    """I(mu) / I(1) at the limb angles MU: medians over thin rings (a median: spots and faculae barely move it)."""
    h, w = grey.shape
    yy, xx = np.mgrid[0:h, 0:w]
    rho = np.hypot(xx - fit["cx"], yy - fit["cy"]) / fit["r"]
    out = {}
    for mu in MU:
        rr = np.sqrt(max(0.0, 1 - mu * mu))
        ring = rho < 0.05 if mu == 1.0 else np.abs(rho - rr) < 0.006
        out[mu] = float(np.median(grey[ring])) if ring.any() else float("nan")
    centre = out[1.0] or 1e-9
    return {f"{mu:g}": round(v / centre, 4) for mu, v in out.items()}


def scaled(rgb: np.ndarray, size: int = SIZE) -> np.ndarray:
    """uint8 grey (H', W'), the largest side at most `size` (Lanczos), as the mean of R, G and B."""
    from PIL import Image  # noqa: PLC0415
    grey = np.rint(rgb.astype(np.float32).mean(-1)).astype(np.uint8)
    h, w = grey.shape
    k = min(1.0, size / max(h, w))
    if k == 1.0:
        return grey
    im = Image.fromarray(grey, "L").resize((max(1, round(w * k)), max(1, round(h * k))), Image.Resampling.LANCZOS)
    return np.asarray(im).copy()


def analyse(rgb: np.ndarray) -> dict:
    """What a person needs to pin a picture: size, grey or colour, the disc, roundness, the limb darkening."""
    grey = rgb.astype(np.float32).mean(-1)
    out = {"size": f"{rgb.shape[1]} x {rgb.shape[0]}"}
    try:
        fit = fit_limb(grey)
    except ValueError as err:
        return {**out, "error": str(err)}
    h, w = grey.shape
    yy, xx = np.mgrid[0:h, 0:w]
    on_disc = np.hypot(xx - fit["cx"], yy - fit["cy"]) < 0.95 * fit["r"]
    profile = limb_profile(grey, fit)
    inside = (fit["cx"] - fit["r"] > 0 and fit["cy"] - fit["r"] > 0 and fit["cx"] + fit["r"] < w - 1
              and fit["cy"] + fit["r"] < h - 1)
    return {**out, "fit": fit, "grey_spread": grey_spread(rgb, on_disc), "limb": profile, "inside": inside,
            "flattened": profile.get("0.3", 0) > FLATTENED_AT}


def checks(a: dict, report) -> None:
    report.check("sun disc: a disc was found", "error" not in a, a.get("error", ""))
    report.gate()
    f = a["fit"]
    scale = SIZE / max(int(n) for n in a["size"].split(" x "))
    report.check("sun disc: grey (the measured continuum, not a colour table)", a["grey_spread"] <= GREY_SPREAD,
                 f"spread {a['grey_spread']:.1f} levels")
    report.check("sun disc: limb-darkened as measured (not flattened)", not a["flattened"],
                 f"I(0.3)/I(1) = {a['limb'].get('0.3')}")
    report.check("sun disc: the whole disc is in the picture", a["inside"],
                 f"centre {f['cx']:.2f}, {f['cy']:.2f}, r {f['r']:.2f} px")
    report.check("sun disc: round (edge rms)", f["rms_px"] * min(scale, 1) <= ROUND_RMS_PX,
                 f"{f['rms_px']:.3f} px over {f['edge_points']} of {f['rays']} rays")
    report.check("sun disc: round (no ellipse)", f["flattening"] <= ROUND_FLAT, f"2-theta term {f['flattening']:.5f} of r")
    report.gate()


def blank_outside(grey: np.ndarray, fit: dict) -> np.ndarray:
    h, w = grey.shape
    yy, xx = np.mgrid[0:h, 0:w]
    out = grey.copy()
    out[np.hypot(xx - fit["cx"], yy - fit["cy"]) > OUTSIDE_BLANK * fit["r"]] = 0
    return out


def jpeg(grey: np.ndarray, quality: int = QUALITY) -> bytes:
    from PIL import Image  # noqa: PLC0415
    buf = io.BytesIO()
    Image.fromarray(grey, "L").save(buf, "JPEG", quality=quality, optimize=True)
    return buf.getvalue()


def disc_shares(fit: dict, w: int, h: int) -> dict:
    """The app's disc: centre as shares of width and height (pixel centres at i + 0.5), radius as a share of width."""
    return {"cx": round((fit["cx"] + 0.5) / w, 6), "cy": round((fit["cy"] + 0.5) / h, 6), "r": round(fit["r"] / w, 6)}


def make_disc(rgb: np.ndarray, report, log=print) -> tuple[bytes, dict, dict]:
    """(JPEG bytes, the meta.json disc, what was measured) from a source picture: checked, scaled to SIZE, the disc
    fitted on the scaled picture, outside blanked."""
    a = analyse(rgb)
    log(f"  source {a['size']}: " + json.dumps({k: v for k, v in a.items() if k != "size"}, default=float)[:900])
    checks(a, report)
    grey = scaled(rgb)
    fit = fit_limb(grey.astype(np.float32))
    profile = limb_profile(grey.astype(np.float32), fit)
    out = blank_outside(grey, fit)
    data = jpeg(out)
    if len(data) > MAX_BYTES:
        data = jpeg(out, 85)
    h, w = out.shape
    disc = disc_shares(fit, w, h)
    report.check("sun disc: the app's disc is in range", 0 < disc["cx"] < 1 and 0 < disc["cy"] < 1 and 0 < disc["r"] <= 0.5,
                 json.dumps(disc))
    report.check("sun disc: a modest file", len(data) <= MAX_BYTES, f"{len(data):,} bytes, {w} x {h}")
    report.gate()
    measured = {"width": w, "height": h, "disc_px": {k: round(fit[k], 3) for k in ("cx", "cy", "r")},
                "fit_rms_px": round(fit["rms_px"], 4), "flattening": round(fit["flattening"], 6),
                "limb_darkening": profile, "source_size": a["size"], "grey_spread": a["grey_spread"]}
    log(f"  written {w} x {h}, {len(data):,} bytes; disc {disc} (shares), {measured['disc_px']} px, "
        f"rms {fit['rms_px']:.3f} px; limb I(mu)/I(1) {profile}")
    return data, disc, measured


def preview(data: bytes, disc: dict) -> bytes:
    """A 1024 px JPEG for a person: the picture with the fitted limb drawn in red."""
    from PIL import Image, ImageDraw  # noqa: PLC0415
    with Image.open(io.BytesIO(data)) as im:
        rgb = im.convert("RGB")
    k = 1024 / max(rgb.size)
    rgb = rgb.resize((round(rgb.size[0] * k), round(rgb.size[1] * k)), Image.Resampling.LANCZOS)
    w, h = rgb.size
    cx, cy, r = disc["cx"] * w, disc["cy"] * h, disc["r"] * w
    ImageDraw.Draw(rgb).ellipse((cx - r, cy - r, cx + r, cy + r), outline=(255, 0, 0), width=1)
    buf = io.BytesIO()
    rgb.save(buf, "JPEG", quality=85)
    return buf.getvalue()


def accuracy(date: str) -> str:
    return (f"One picture of the Sun's face in white light (SDO HMI continuum, near 617 nm) taken on {date[:10]} at "
            f"{date[11:16]} UTC: its sunspots are drawn where they were then, turned with the Sun's mean rotation "
            "since (spots change within days; the far side was not seen). The picture's own limb darkening is "
            "divided out by the app's law (approximate).")


def write(out: Path, data: bytes, disc: dict, measured: dict, *, date: str, source: dict, publishable: bool,
          log=print) -> Path | None:
    """sun_disc_<w>.jpg, and the manifest fragment manifest-sundisc.json only when publishable (pinned): else a side
    report sundisc-report.json (gather leaves an image no fragment names out of the build)."""
    name = f"{LAYER}_{measured['width']}.jpg"
    (out / name).write_bytes(data)
    record = {"path": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(), "date": date, "disc": disc,
              **measured, "source": source}
    if not publishable:
        (out / "sundisc-report.json").write_text(json.dumps({**record, "pinned": False}, ensure_ascii=False, indent=1)
                                                 + "\n", encoding="utf-8")
        log(f"{name}: written, NOT publishable (SUN not pinned: url, date, sha1, north, license); no manifest fragment")
        return None
    cid = SUN["credit_id"]
    frag = {"credits": {cid: {**SUN["credit"], "license": SUN["license"]}},
            "accuracy": {LAYER: accuracy(date)},
            "images": {name: {"layer": LAYER, "license": SUN["license"], "credit_ids": [cid], "date": date, "disc": disc}},
            "files": [record], "notes": {"north": SUN["north"]}}
    path = out / "manifest-sundisc.json"
    path.write_text(json.dumps(frag, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    log(f"{name}: manifest fragment {path.name}")
    return path


# ---------------------------------------------------------------- build

def build(report, *, url: str | None = None, date: str | None = None, sha1: str | None = None,
          log_images: bool = False, log=print, opener=None) -> int:
    from tools.universe.builders import globes  # noqa: PLC0415
    from tools.universe.builders.nearby import adapter, net  # noqa: PLC0415
    want_url = url or SUN["url"]
    report.check("sun disc: a picture to fetch", bool(want_url),
                 "pinned in code" if want_url == SUN["url"] and want_url else
                 ("given on the command line, NOT pinned" if want_url else "none: run sundisc.py --probe, pin SUN"))
    report.gate()
    check_url(want_url)
    want_date = date or (SUN["date"] if want_url == SUN["url"] else None) or date_from_name(want_url)
    report.check("sun disc: a date (ISO 8601 UTC)", bool(want_date and ISO_UTC.match(want_date)), str(want_date))
    named = date_from_name(want_url)
    report.check("sun disc: the date agrees with the file name", not named or named == want_date,
                 f"name says {named}, date {want_date}")
    report.gate()
    data, cached = net.cached(adapter.cache_dir(), f"sundisc:{want_url}", ".bin",
                              lambda: polite.fetch_polite(want_url, max_bytes=SUN["max_source_bytes"], opener=opener)[0])
    got = hashlib.sha1(data).hexdigest()
    want_sha1 = sha1 or (SUN["sha1"] if want_url == SUN["url"] else None)
    report.check("sun disc: the file", not want_sha1 or got == want_sha1,
                 f"sha1 {got}, {len(data):,} bytes{' (cached)' if cached else ''}"
                 + (f"; expected {want_sha1}" if want_sha1 and got != want_sha1 else ""))
    report.gate()
    jpg, disc, measured = make_disc(load(data), report, log)
    publishable = pinned(SUN) and want_url == SUN["url"] and got == SUN["sha1"] and want_date == SUN["date"]
    source = {"url": want_url, "sha1": got, "bytes": len(data), "date": want_date, "north": SUN["north"] or
              "TO VERIFY: solar north up as SDO makes its browse pictures", "license": SUN["license"] or LICENSE_TO_VERIFY,
              "credit": SUN["credit"]}
    write(adapter.out_dir(), jpg, disc, measured, date=want_date, source=source, publishable=publishable, log=log)
    if log_images:
        globes.log_base64("sun_disc_preview.jpg", preview(jpg, disc), log)
    return 0


def from_file(path: Path, date: str, out: Path, report, log=print) -> int:
    """Offline: a local full-disc picture, checked and written like a fetched one ("test picture", never published)."""
    if not ISO_UTC.match(date):
        raise SystemExit(f"--date wants ISO 8601 UTC (YYYY-MM-DDTHH:MM:SSZ), not {date!r}")
    data = path.read_bytes()
    jpg, disc, measured = make_disc(load(data), report, log)
    out.mkdir(parents=True, exist_ok=True)
    write(out, jpg, disc, measured, date=date, publishable=False, log=log,
          source={"title": path.name, "sha1": hashlib.sha1(data).hexdigest(), "license": "test picture"})
    return 0


# ---------------------------------------------------------------- probe

def probe(log=print, date: str = PROBE_DATE, *, opener=None, sleep=time.sleep, commons: bool = True) -> int:
    """What answers, from a runner, for one day: SDO's browse folder, JSOC's images folder, Helioviewer, SDO's
    data-use and orientation wording, Commons. Each picture it can read is analysed (grey, disc, roundness, limb
    darkening). A host that answers 403, 429 or 503 is not asked again."""
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", date):
        raise SystemExit(f"--date wants YYYY-MM-DD, not {date!r}")
    y, m, d = date.split("-")
    refused: set[str] = set()

    def get(label, url, **kw):
        host = urllib.parse.urlparse(url).hostname
        if host in refused:
            log(f"  [skipped] {label}: {host} refused earlier in this probe (respected)")
            return None
        a = polite.ask(url, opener=opener, **kw)
        polite.say(log, label, url, a)
        if a["status"] in polite.REFUSING:
            refused.add(host)
        sleep(1.0)
        return a

    def picture(label, url):
        a = get(label, url, timeout=180.0, max_bytes=SUN["max_source_bytes"])
        if not a or a["status"] != 200:
            return
        log(f"    sha1 {hashlib.sha1(a['body']).hexdigest()}, date from the name {date_from_name(url)}")
        try:
            r = analyse(load(a["body"]))
        except Exception as err:  # noqa: BLE001  (a probe reports and carries on)
            log(f"    cannot read it: {type(err).__name__}: {str(err)[:200]}")
            return
        if "error" in r:
            log(f"    {r['size']}: {r['error']}")
            return
        f = r["fit"]
        log(f"    {r['size']}: {'grey' if r['grey_spread'] <= GREY_SPREAD else 'COLOUR TABLE'} (spread "
            f"{r['grey_spread']:.1f}); disc centre {f['cx']:.2f}, {f['cy']:.2f}, r {f['r']:.2f} px, edge rms "
            f"{f['rms_px']:.3f} px, 2-theta {f['flattening']:.5f}; whole disc in the picture: {r['inside']}")
        log(f"    limb I(mu)/I(1): {r['limb']} -> {'FLATTENED (refused)' if r['flattened'] else 'limb-darkened'}")

    log(f"== sun_disc probe ({date})")
    log("SDO browse pictures (HMI):")
    base = SDO_BROWSE.format(y=y, m=m, d=d)
    a = get("browse folder", base, timeout=120.0, max_bytes=20_000_000)
    if a and a["status"] == 200:
        names = sorted(set(re.findall(r'href="([^"?]+_HMI[A-Z]*\.jpg)"', a["body"].decode("utf-8", "replace"))))
        kinds: dict[str, list[str]] = {}
        for n in names:
            k = re.search(r"_(\d+)_(HMI[A-Z]*)\.jpg$", n)
            kinds.setdefault(f"{k[1]} {k[2]}" if k else "other", []).append(n)
        for k, v in sorted(kinds.items()):
            log(f"  {k}: {len(v)} pictures, first {v[0]}, last {v[-1]}")
        for want in ("4096 HMII", "2048 HMII", "4096 HMIIF"):
            if kinds.get(want):
                picture(want, urllib.parse.urljoin(base, kinds[want][0]))
    log("JSOC HMI images:")
    base = JSOC_IMAGES.format(y=y, m=m, d=d)
    a = get("images folder", base, timeout=120.0, max_bytes=20_000_000)
    if a and a["status"] == 200:
        names = sorted(set(re.findall(r'href="([^"?]+\.(?:jpg|png))"', a["body"].decode("utf-8", "replace"))))
        ic = [n for n in names if "Ic" in n]
        log(f"  {len(names)} pictures, {len(ic)} with 'Ic': {', '.join(ic[:12])}")
        plain = [n for n in ic if "flat" not in n.lower()]
        for n in (plain[:1] + [n for n in ic if "flat" in n.lower()][:1]):
            picture(n, urllib.parse.urljoin(base, n))
    log("Helioviewer:")
    a = get("closest image", f"{HELIOVIEWER}getClosestImage/?date={date}T00:00:00Z&sourceId={HV_SOURCE_ID}",
            timeout=60.0, max_bytes=200_000)
    if a and a["status"] == 200:
        text = a["body"].decode("utf-8", "replace")
        log(f"    {text[:600]}")
        hv = re.search(r'"id"\s*:\s*"?(\d+)', text)
        if hv:
            h = get("JP2 header", f"{HELIOVIEWER}getJP2Header/?id={hv[1]}", timeout=60.0, max_bytes=2_000_000)
            if h and h["status"] == 200:
                head = h["body"].decode("utf-8", "replace")
                for key in ("TELESCOP", "INSTRUME", "CONTENT", "WAVELNTH", "T_OBS", "DATE-OBS", "CROTA2", "RSUN_OBS",
                            "CDELT1", "CRPIX1", "CRPIX2", "NAXIS1"):
                    v = re.search(rf"<{key}>([^<]*)</{key}>", head)
                    if v:
                        log(f"    {key} = {v[1].strip()}")
            picture("JP2 image", f"{HELIOVIEWER}getJP2Image/?id={hv[1]}")
    log("SDO data use and orientation (wording to pin SUN license, credit, north):")
    for url in SDO_DOCS:
        a = get("page", url, timeout=60.0, max_bytes=5_000_000)
        if a and a["status"] == 200:
            for line in polite.doc_lines(a["body"], DOC_WORDS, limit=12):
                log(f"    > {line[:400]}")
    if commons:
        from tools.universe.builders import globes  # noqa: PLC0415
        log("Commons:")
        for words in COMMONS_SEARCHES:
            try:
                found = globes.commons({"action": "query", "list": "search", "srnamespace": "6", "srlimit": "8",
                                        "srsearch": words})
                hits = [x["title"] for x in found.get("query", {}).get("search", [])]
                log(f"  search '{words}': {len(hits)} files")
                for page in globes.file_info(hits) if hits else []:
                    globes.describe(page, log)
            except Exception as err:  # noqa: BLE001
                log(f"  [FAIL] Commons '{words}': {str(err)[:200]}")
                if any(f"HTTP {c}" in str(err) for c in polite.REFUSING):
                    log("  Commons refused: not asked again in this probe")
                    break
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--probe", action="store_true", help="what answers for one day (network)")
    parser.add_argument("--no-commons", action="store_true", help="with --probe: skip Commons")
    parser.add_argument("--url", default=None, help="the picture to fetch, until SUN is pinned (not publishable)")
    parser.add_argument("--date", default=None, help="probe: YYYY-MM-DD; build: ISO 8601 UTC (default: the file name's)")
    parser.add_argument("--sha1", default=None, help="the file's sha1, read from a probe, until pinned")
    parser.add_argument("--log-images", action="store_true", help="also print a 1024 px preview, base64, in the log")
    parser.add_argument("--from-file", type=Path, help="a local full-disc picture (no network); needs --date")
    parser.add_argument("--out", type=Path, default=None, help="with --from-file: where to write (default: out/)")
    args = parser.parse_args(argv)
    from tools.universe.builders.nearby import adapter  # noqa: PLC0415
    from tools.universe.builders.nearby.report import Report  # noqa: PLC0415
    if args.probe:
        return probe(date=args.date or PROBE_DATE, commons=not args.no_commons)
    if args.from_file:
        if not args.date:
            parser.error("--from-file needs --date (ISO 8601 UTC)")
        return from_file(args.from_file, args.date, args.out or adapter.out_dir(), Report("sundisc (local file)"))
    return build(Report("sundisc"), url=args.url, date=args.date, sha1=args.sha1, log_images=args.log_images)


if __name__ == "__main__":
    sys.exit(main())
