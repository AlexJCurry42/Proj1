"""Builder: Saturn's rings' radial profile from a real Cassini occultation (js/universe/layers/rings.js).

The app ships an ILLUSTRATIVE profile (rings.js ILLUSTRATIVE_PROFILE: the main ring boundaries with
made-up optical depths). This builder makes the real one, on a runner (the sandbox cannot reach the
hosts):

  1. fetches one radial optical-depth profile from the PDS Ring-Moon Systems Node (pds-rings.seti.org)
     with its PDS3 label, finds the radius, normal optical depth and (when present) threshold optical
     depth columns by name in the label;
  2. verifies it: radius increasing, covering at least the C ring's inner edge to the A ring's outer
     edge, and the main structure where rings.js says it is (B ring opaque, Cassini Division and C
     ring thin, the Encke gap empty, the A ring in between). A profile that disagrees fails;
  3. resamples it to 4096 texels over rings.js's range (the D ring's inner edge to the F ring's outer
     edge), each texel the mean transmission exp(-tau) of the samples inside it (a box filter, so no
     narrow feature is lost or aliased), depths above the measurement's threshold held at the
     threshold and counted;
  4. writes, into the run's output folder (UNIVERSE_OUT, else out/), saturn_rings_profile.png
     (RING_PROFILE_FORMAT: one row of RGBA8, rgb a colour by region that is ILLUSTRATIVE (an occultation
     measures no colour: C ring and Cassini Division grey, B and A tan, the same as rings.js's built-in
     profile) and a = 1 - exp(-tau)), saturn_rings_preview.png (tau against radius, the rings.js boundaries
     marked, the profile as drawn under it) and rings-report.json (source, product id, sha256 of the table,
     statistics, verdicts, the label's fields);
  5. PUBLISHES it like sundisc.py's sun_disc picture: when the table's sha256 is the one pinned in PRODUCT or
     given with --sha256 (read from an earlier run's log), it also writes the manifest fragment
     manifest-rings.json naming saturn_rings_profile.png in `images` as layer `saturn_rings` (rings.js
     RINGS_PROFILE_LAYER) with its licence, credit and `profile` {format, inner_km, outer_km,
     colour_illustrative} (contract.IMAGE_EXTRA_KEYS; FORMATS.md 4), so universe-build.yml gathers it into
     universe/meta.json `files`; the app (scene.js) loads it once Saturn is approached and hands it to
     rings.js setProfile and the bodies layer's setRingProfile (the shadow on the globe). Without a matching
     sha256 nothing is published (the picture stays a side file of the run).

The log carries what a person needs without the artifact: the label's relevant lines (data set, producer,
times, notes: the credit's wording is read from them), the product id, the table's sha256, the statistics,
each verification verdict, and the preview between BEGIN-BASE64 / END-BASE64 lines. A product that is not
where it is expected (HTTP 404 or the like) stops the run with "PRODUCT NOT FOUND" after listing its parent
folder (and, if that is missing too, the folder above): two requests at most, a pause between them. A server
that refuses (403, 429, 503) is never asked again: exit status 3.

DEFAULT PRODUCT, TO VERIFY ON THE RUNNER: Cassini RSS occultation, Rev 7 egress, X band, DSN station 43
(2005 May 3), 1 km resolution, volume CORSS_8001 (address confirmed on run 47547928498) ("Cassini Radio Science ring occultation profiles",
Marouf et al.), product RSS_2005_123_X43_E_TAU_01KM. Rev 7 is the classic near-diametric occultation at
a high ring opening; X band saturates in the core of the B ring (the threshold column says where). The
path below follows the volume's documented layout; it has not been fetched from here. If it moves, pass
--url (the .LBL beside it is derived by changing the extension).

  python tools/universe/builders/rings.py --probe                 # the label and the folder (network, small)
  python tools/universe/builders/rings.py                         # the default product: checked, NOT published
  python tools/universe/builders/rings.py --sha256 <hex>          # the same, published (the hex from a log)
  python tools/universe/builders/rings.py --url <...TAU_01KM.TAB>  # another product
  python tools/universe/builders/rings.py --from-file x.TAB --label x.LBL   # offline, never published
  python tools/universe/builders/rings.py --check-boundaries      # rings.js's radii against NSSDC
  python tools/universe/builders/rings.py --check-uranus          # rings.js's Uranian ring radii against NSSDC

--check-uranus compares rings.js URANUS_RING_RADII_KM with the NSSDC Uranian Rings Fact Sheet
(https://nssdc.gsfc.nasa.gov/planetary/factsheet/uranringfact.html): each radius must be a number on the page
(anywhere in a line), else "NOT ON THE SOURCE PAGE" and exit status 1. It prints the page as a numbered table, so
the widths and optical depths (ranges, drawn at their middle: rings.js URANUS_RINGS) can be read from the log.
A refusal (403, 429, 503) is respected: exit status 3.

--check-boundaries compares rings.js RING_BOUNDARIES_KM with the NSSDC Saturnian Rings Fact Sheet
(https://nssdc.gsfc.nasa.gov/planetary/factsheet/satringfact.html), which lists gaps and the F ring by their
INNER EDGE. Each edge (the *Inner / *Outer keys) must be a number on its own line of the page: an edge not
found is "NOT ON THE SOURCE PAGE" and the exit status is 1. Each gap/F-ring width (the *Width keys) is
looked for the same way; one not found is reported as "WIDTH TO VERIFY" and does NOT change the exit status
(the widths are unchecked until a runner log shows them). It always prints the page as a numbered table of
every non-empty text line (names, numbers under 1000 too), so widths can be read from the log. A server
that refuses (HTTP 403, 429, 503) is respected: no retry, exit status 3.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import html
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
RINGS_JS = ROOT / "js" / "universe" / "layers" / "rings.js"

DEFAULT_URL = ("https://pds-rings.seti.org/holdings/volumes/CORSS_8xxx/CORSS_8001/data/Rev007/Rev007E/"
               "Rev007E_RSS_2005_123_X43_E/RSS_2005_123_X43_E_TAU_01KM.TAB")
NSSDC_URL = "https://nssdc.gsfc.nasa.gov/planetary/factsheet/satringfact.html"
USER_AGENT = "planetarium-universe-builder/1 (static open-data pipeline on GitHub Actions)"
WIDTH = 4096
# ILLUSTRATIVE: an occultation measures no colour; a linear colour per region (rings.js ILLUSTRATIVE_PROFILE's),
# said so in the json. Region -> (inner key, outer key, colour); anything outside them is COLOUR.
COLOUR = (0.80, 0.74, 0.64)
REGION_COLOURS = (
    ("dInner", "dOuter", (0.46, 0.45, 0.44)),
    ("cInner", "cOuter", (0.50, 0.49, 0.48)),
    ("bInner", "bOuter", (0.93, 0.80, 0.60)),
    ("cassiniInner", "cassiniOuter", (0.56, 0.55, 0.54)),
    ("aInner", "aOuter", (0.86, 0.76, 0.61)),
)
LAYER = "saturn_rings"   # rings.js RINGS_PROFILE_LAYER
REFUSED = frozenset({403, 429, 503})
FRAGMENT = "manifest-rings.json"
REPORT = "rings-report.json"
PROFILE_PNG = "saturn_rings_profile.png"
PREVIEW_PNG = "saturn_rings_preview.png"
PREVIEW_MAX_BYTES = 150_000
LIST_PAUSE_S = 2.0

# The product, pinned from a runner's log (trial run 47548170491: HTTP 200, all six checks PASS, and the table's
# sha256 as printed there). A table that hashes otherwise is checked but not published.
PRODUCT: dict = {
    "url": DEFAULT_URL,
    "sha256": "f76db8041aa063d9e18d96cdb88255970557c6c3b36c328540bd44e43400b5ea",
    # PDS data are NASA's: the wording bodyrelief.py pinned for PDS data (read on a runner, run 47514557317):
    # NASA's media usage guidelines say NASA content "generally are not subject to copyright in the United
    # States" and that NASA should be acknowledged; the PDS asks to be cited as publisher.
    "license": "Not subject to copyright in the United States (NASA media usage guidelines); credit NASA",
    "credit_id": "nasa_pds_rings_cassini_rss",
}
# Label keywords whose values name the data set and the people behind it; the credit is built from them (any the
# label lacks is TO VERIFY, said so in the log).
LABEL_NAMES = ("DATA_SET_ID", "DATA_SET_NAME", "PRODUCT_ID", "PRODUCT_NAME", "PRODUCER_FULL_NAME", "PRODUCER_ID",
               "PRODUCER_INSTITUTION_NAME", "PRODUCT_CREATION_TIME", "START_TIME", "STOP_TIME", "SPACECRAFT_NAME",
               "INSTRUMENT_NAME", "INSTRUMENT_HOST_NAME", "TARGET_NAME", "OBSERVATION_ID")
AUTHOR_KEYS = ("PRODUCER_FULL_NAME", "AUTHOR_FULL_NAME", "CITATION_DESC")
# Label lines printed besides its header: the wording of a credit, citation or note, resolution, threshold, times.
LABEL_WORDS = re.compile(r"DATA_SET|PRODUCER|AUTHOR|CITATION|REFERENCE|PUBLICATION|NOTE|ACKNOWLEDG|CREDIT|"
                         r"RESOLUTION|THRESHOLD|START_TIME|STOP_TIME|BAND|STATION|REVOLUTION|OCCULTATION|"
                         r"PRODUCT_ID|INSTITUTION|SOURCE_PRODUCT|COPYRIGHT|LICEN", re.I)


class Refused(RuntimeError):
    """The server refused (403, 429, 503): respected, not retried."""


class ProfileError(ValueError):
    """The profile is not what it should be."""


def fetch(url: str, timeout: float = 180.0) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.read()
    except urllib.error.HTTPError as err:
        if err.code in REFUSED:
            raise Refused(f"HTTP {err.code} from {url[:120]}: refused, respected, not retried") from err
        raise


# ---- rings.js ----

def read_boundaries(js_text: str) -> dict[str, float]:
    """RING_BOUNDARIES_KM from rings.js, as numbers."""
    m = re.search(r"RING_BOUNDARIES_KM\s*=\s*Object\.freeze\(\{(.*?)\}\)", js_text, re.S)
    if not m:
        raise ProfileError("RING_BOUNDARIES_KM not found in rings.js")
    return {k: float(v) for k, v in re.findall(r"(\w+):\s*([0-9.]+)", m.group(1))}


def read_profile_format(js_text: str) -> str:
    """rings.js RING_PROFILE_FORMAT: the string the app's acceptProfileMeta compares."""
    m = re.search(r"RING_PROFILE_FORMAT\s*=\s*'([^']+)'", js_text)
    if not m:
        raise ProfileError("RING_PROFILE_FORMAT not found in rings.js")
    return m.group(1)


def profile_range(b: dict[str, float]) -> tuple[float, float]:
    """rings.js RING_INNER_KM, RING_OUTER_KM."""
    return b["dInner"], b["fInner"] + b["fWidth"]


# ---- PDS3 label and table ----

def parse_label(text: str) -> list[dict[str, str]]:
    """The COLUMN objects of a PDS3 label, each a dict of its keywords (NAME, COLUMN_NUMBER, ...)."""
    columns = []
    for block in re.findall(r"OBJECT\s*=\s*COLUMN(.*?)END_OBJECT\s*=\s*COLUMN", text, re.S):
        fields = {k.upper(): v.strip().strip('"').strip() for k, v in re.findall(r"^\s*(\w+)\s*=\s*(.+?)\s*$", block, re.M)}
        columns.append(fields)
    if not columns:
        raise ProfileError("no COLUMN objects in the label")
    return columns


def label_fields(text: str) -> dict[str, str]:
    """The label's top-level KEY = VALUE pairs (before its first OBJECT), a quoted value over several lines joined."""
    head = re.split(r"^\s*OBJECT\s*=", text, maxsplit=1, flags=re.M)[0]
    out = {}
    for m in re.finditer(r'^\s*([A-Z0-9_:^]+)\s*=\s*("(?:[^"]*)"|[^\r\n]*)', head, re.M):
        out[m.group(1).lstrip("^")] = re.sub(r"\s+", " ", m.group(2).strip().strip('"')).strip()
    return out


def label_lines(text: str, limit: int = 160) -> list[str]:
    """What the log shows of a label: every line of its header (before the first OBJECT), then the lines anywhere that
    name a data set, producer, citation, note, resolution, threshold or time, then each column's NAME."""
    lines = text.splitlines()
    first_object = next((i for i, x in enumerate(lines) if re.match(r"\s*OBJECT\s*=", x)), len(lines))
    out = [f"  {x.rstrip()[:200]}" for x in lines[:first_object] if x.strip()]
    out += [f"  {i + 1:5d}: {x.strip()[:200]}" for i, x in enumerate(lines[first_object:], first_object)
            if LABEL_WORDS.search(x) and not re.match(r"\s*NAME\s*=", x)]
    try:
        out += [f"  column {c.get('COLUMN_NUMBER', '?')}: {c.get('NAME', '?')} ({c.get('UNIT', 'no unit')})"
                for c in parse_label(text)]
    except ProfileError as err:
        out.append(f"  {err}")
    return out[:limit] + ([f"  ... {len(out) - limit} more lines"] if len(out) > limit else [])


def find_column(columns: list[dict[str, str]], pattern: str, required: bool = True) -> int | None:
    """0-based index of the first column whose NAME matches `pattern` (case-insensitive)."""
    for i, c in enumerate(columns):
        if re.search(pattern, c.get("NAME", ""), re.I):
            return int(c["COLUMN_NUMBER"]) - 1 if "COLUMN_NUMBER" in c else i
    if required:
        raise ProfileError(f"no column matching /{pattern}/ in {[c.get('NAME') for c in columns]}")
    return None


def parse_table(text: str, label: str, radius_col: str = r"RING_RADIUS|RADIUS",
                tau_col: str = r"NORMAL.*OPTICAL.*DEPTH(?!.*THRESH)", threshold_col: str = r"THRESHOLD"):
    """Radius (km), normal optical depth and threshold (or None) from an ASCII table and its label, sorted by radius
    (an ingress profile runs inward). Only those columns are read as numbers (a time or a quoted text in another
    column does not matter); a table with commas is split on them, else on white space."""
    columns = parse_label(label)
    ir, it = find_column(columns, radius_col), find_column(columns, tau_col)
    ih = find_column(columns, threshold_col, required=False)
    want = [ir, it] + ([ih] if ih is not None else [])
    rows = []
    for line in text.splitlines():
        if not line.strip():
            continue
        cells = [c.strip() for c in line.split(",")] if "," in line else line.split()
        try:
            rows.append([float(cells[k]) for k in want])
        except (IndexError, ValueError) as err:
            raise ProfileError(f"row {len(rows) + 1} cannot be read ({err}): {line[:120]!r}") from None
    if not rows:
        raise ProfileError("the table is empty")
    data = np.array(rows, dtype=np.float64)
    order = np.argsort(data[:, 0], kind="stable")
    data = data[order]
    return data[:, 0], data[:, 1], (data[:, 2] if ih is not None else None)


# ---- verification and resampling ----

def _median(r: np.ndarray, tau: np.ndarray, lo: float, hi: float) -> float:
    sel = (r >= lo) & (r < hi)
    if not sel.any():
        raise ProfileError(f"no samples between {lo} and {hi} km")
    return float(np.median(tau[sel]))


def verdicts(r: np.ndarray, tau: np.ndarray, b: dict[str, float]) -> tuple[dict[str, float], list[tuple[bool, str]]]:
    """The profile's structure against rings.js's boundaries: (the region medians, [(passed, what)]). Raises
    ProfileError when it cannot be judged at all (too few samples, not increasing, not covering the main rings)."""
    if r.size < 1000 or not np.all(np.diff(r) > 0):
        raise ProfileError("radius is not increasing, or too few samples")
    if r[0] > b["cInner"] or r[-1] < b["aOuter"]:
        raise ProfileError(f"covers {r[0]:.0f} to {r[-1]:.0f} km, not the C ring's inner edge to the A ring's outer edge")
    inset = lambda lo, hi, f=0.2: (lo + f * (hi - lo), hi - f * (hi - lo))  # noqa: E731 (the middle of a region)
    s = {
        "C": _median(r, tau, *inset(b["cInner"], b["cOuter"])),
        "B": _median(r, tau, *inset(b["bInner"], b["bOuter"])),
        "Cassini": _median(r, tau, *inset(b["cassiniInner"], b["cassiniOuter"], 0.3)),
        "A": _median(r, tau, *inset(b["aInner"], b["enckeInner"] - 200)),
        "Encke": float(np.min(tau[np.abs(r - (b["enckeInner"] + b["enckeWidth"] / 2)) < b["enckeWidth"] / 4])),
    }
    checks = [(s["B"] > 1.0, f"the B ring is opaque (median tau {s['B']:.3f} > 1)"),
              (s["C"] < 0.5, f"the C ring is thin (median tau {s['C']:.3f} < 0.5)"),
              (s["Cassini"] < 0.5, f"the Cassini Division is thin (median tau {s['Cassini']:.3f} < 0.5)"),
              (0.2 < s["A"] < 2.0, f"the A ring is in between (median tau {s['A']:.3f} in 0.2..2)"),
              (s["Encke"] < 0.1, f"the Encke gap is empty at its centre (least tau {s['Encke']:.3f} < 0.1)"),
              (s["B"] > 2 * s["Cassini"], "the B ring is over twice the Cassini Division")]
    return s, checks


def verify(r: np.ndarray, tau: np.ndarray, b: dict[str, float]) -> dict[str, float]:
    """The profile's structure against rings.js's boundaries. Raises ProfileError; returns the statistics."""
    s, checks = verdicts(r, tau, b)
    failed = [what for ok, what in checks if not ok]
    if failed:
        raise ProfileError(f"structure not where rings.js puts it: {failed}; medians {s}")
    return s


def resample(r: np.ndarray, tau: np.ndarray, threshold: np.ndarray | None, inner: float, outer: float, width: int = WIDTH):
    """Per texel over [inner, outer]: mean transmission of the samples inside it; NaN where there are none."""
    t = np.clip(tau, 0.0, None)
    saturated = 0
    if threshold is not None:
        over = t > threshold
        saturated = int(over.sum())
        t = np.where(over, threshold, t)
    trans = np.exp(-t)
    idx = np.floor((r - inner) / (outer - inner) * width).astype(np.int64)
    ok = (idx >= 0) & (idx < width)
    total = np.bincount(idx[ok], weights=trans[ok], minlength=width)
    count = np.bincount(idx[ok], minlength=width)
    mean = np.full(width, np.nan)
    mean[count > 0] = total[count > 0] / count[count > 0]
    return mean, saturated, int((count == 0).sum())


def region_colours(b: dict[str, float], inner: float, outer: float, width: int) -> np.ndarray:
    """(width, 3) linear colour per texel centre: REGION_COLOURS by rings.js's boundaries (ILLUSTRATIVE)."""
    r = inner + (np.arange(width) + 0.5) / width * (outer - inner)
    out = np.tile(np.array(COLOUR), (width, 1))
    for lo, hi, colour in REGION_COLOURS:
        out[(r >= b[lo]) & (r < b[hi])] = colour
    return out


def texels(mean_trans: np.ndarray, colours: np.ndarray | None = None) -> np.ndarray:
    """RGBA8 rows (1 x width): the illustrative colour and a = 1 - transmission (0 where nothing was measured)."""
    a = np.where(np.isnan(mean_trans), 0.0, 1.0 - mean_trans)
    out = np.zeros((1, mean_trans.size, 4), dtype=np.uint8)
    rgb = np.tile(np.array(COLOUR), (mean_trans.size, 1)) if colours is None else colours
    out[0, :, :3] = np.round(rgb * 255).astype(np.uint8)
    out[0, :, 3] = np.round(np.clip(a, 0, 1) * 255).astype(np.uint8)
    out[0, a <= 0, :3] = 0
    return out


def preview(mean_trans: np.ndarray, b: dict[str, float], inner: float, outer: float, height: int = 320,
            tex: np.ndarray | None = None) -> np.ndarray:
    """tau (0 to 5, up) against radius, one column per 4 texels; rings.js boundaries in red; with `tex` (the profile
    as written) a 40 px band under it: the profile as drawn, colour times opacity over black."""
    w = mean_trans.size // 4
    tau = -np.log(np.clip(np.nan_to_num(mean_trans[: w * 4], nan=1.0).reshape(w, 4).mean(axis=1), 1e-3, 1.0))
    img = np.full((height, w, 3), 12, dtype=np.uint8)
    top = height - 1 - np.round(np.clip(tau, 0, 5) / 5 * (height - 1)).astype(int)
    for x in range(w):
        img[top[x]:, x] = (200, 190, 170)
    for v in (b["dOuter"], b["cInner"], b["bInner"], b["bOuter"], b["cassiniOuter"], b["enckeInner"] + b["enckeWidth"] / 2, b["aOuter"], b["fInner"] + b["fWidth"] / 2):
        x = int((v - inner) / (outer - inner) * w)
        if 0 <= x < w:
            img[:, x] = (220, 40, 40)
    if tex is None:
        return img
    t = tex[0, : w * 4].astype(np.float64).reshape(w, 4, 4).mean(axis=1)
    band = np.clip(np.round(t[:, :3] * (t[:, 3:4] / 255.0)), 0, 255).astype(np.uint8)
    return np.concatenate([img, np.full((4, w, 3), 60, np.uint8), np.repeat(band[None], 40, axis=0)], axis=0)


def png_bytes(rgb_or_rgba: np.ndarray) -> bytes:
    from PIL import Image  # noqa: PLC0415
    buf = io.BytesIO()
    Image.fromarray(rgb_or_rgba).save(buf, "PNG", optimize=True)
    return buf.getvalue()


def write_png(path: Path, rgb_or_rgba: np.ndarray) -> None:
    path.write_bytes(png_bytes(rgb_or_rgba))


def log_base64(name: str, data: bytes, log=print) -> None:
    """A file in the run's log, base64 between markers (globes.log_base64's form): the sandbox, which cannot download a
    run's artifacts, reads the picture from the log."""
    text = base64.b64encode(data).decode("ascii")
    log(f"BEGIN-BASE64 {name} {len(data)}")
    for i in range(0, len(text), 76):
        log(text[i:i + 76])
    log(f"END-BASE64 {name}")


def authors(fields: dict[str, str]) -> str | None:
    """The people the label names for the product (PRODUCER_FULL_NAME, AUTHOR_FULL_NAME, CITATION_DESC), or None."""
    found = [fields[k] for k in AUTHOR_KEYS if fields.get(k) and fields[k].upper() not in ("N/A", "UNK", "NULL")]
    return "; ".join(dict.fromkeys(found)) or None


def credit_of(fields: dict[str, str], product_id: str, url: str | None) -> dict:
    """The credit, built from the label's own words: the product, its data set, the people it names; the PDS node as
    publisher. Nothing the label does not say is added."""
    data_set = fields.get("DATA_SET_NAME") or fields.get("DATA_SET_ID")
    who = authors(fields)
    text = (f"Saturn's rings, normal optical depth: Cassini Radio Science ring occultation profile {product_id}"
            + (f", data set {data_set}" if data_set else "") + (f", by {who}" if who else "")
            + ". Publisher: NASA Planetary Data System, Ring-Moon Systems Node.")
    return {"short": "NASA/JPL Cassini RSS (PDS Ring-Moon Systems Node)", "text": text,
            "url": url.rsplit("/", 1)[0] + "/" if url else None}


def accuracy(fields: dict[str, str], product_id: str, inner: float, outer: float, saturated: int) -> str:
    when = fields.get("START_TIME") or fields.get("PRODUCT_CREATION_TIME") or "the date in the product label"
    held = (" Where the radio signal was too weak to measure (parts of the B ring), the depth is held at the"
            " measurement's threshold, so it is a lower bound there.") if saturated else ""
    return (f"Saturn's rings' normal optical depth along one radius, from one Cassini radio occultation ({product_id},"
            f" {when[:10]}), averaged into {WIDTH} steps of {(outer - inner) / WIDTH:.1f} km and drawn the same at"
            " every longitude (eccentric ringlets, wakes and spokes are not drawn). Where the profile has no"
            " samples, nothing is drawn." + held + " The colour is illustrative: an occultation measures none.")


def build(table: bytes, label: bytes, source: dict, out: Path, js_text: str, *, publish: dict | None = None,
          log=print) -> dict:
    """Read, verify, resample and write the profile (and the preview and report); with `publish` ({license, credit_id,
    credit, accuracy}) also the manifest fragment FRAGMENT that makes it the published layer `saturn_rings`. Logs the
    verdicts; raises ProfileError when one fails (nothing written then)."""
    b = read_boundaries(js_text)
    fmt = read_profile_format(js_text)
    inner, outer = profile_range(b)
    r, tau, threshold = parse_table(table.decode("ascii", "replace"), label.decode("ascii", "replace"))
    log(f"samples: {r.size}, radius {r[0]:.3f} to {r[-1]:.3f} km, median step {float(np.median(np.diff(r))):.4f} km,"
        f" tau {float(np.nanmin(tau)):.3f} to {float(np.nanmax(tau)):.3f}"
        + (f", threshold {float(np.nanmin(threshold)):.3f} to {float(np.nanmax(threshold)):.3f}" if threshold is not None
           else ", no threshold column"))
    stats, checks = verdicts(r, tau, b)
    for ok, what in checks:
        log(f"  [{'PASS' if ok else 'FAIL'}] {what}")
    stats = verify(r, tau, b)
    mean, saturated, empty = resample(r, tau, threshold, inner, outer)
    tex = texels(mean, region_colours(b, inner, outer, WIDTH))
    out.mkdir(parents=True, exist_ok=True)
    profile_png = png_bytes(tex)
    (out / PROFILE_PNG).write_bytes(profile_png)
    write_png(out / PREVIEW_PNG, preview(mean, b, inner, outer, tex=tex))
    profile = {"format": fmt, "inner_km": inner, "outer_km": outer, "colour_illustrative": True}
    meta = {
        "format": fmt, "width": WIDTH, "inner_km": inner, "outer_km": outer, "simulated": False,
        "colour_illustrative": True, "source": source, "table_sha256": hashlib.sha256(table).hexdigest(),
        "label_sha256": hashlib.sha256(label).hexdigest(), "samples": int(r.size), "saturated_samples": saturated,
        "texels_without_data": empty, "medians": stats, "verdicts": [{"passed": ok, "what": w} for ok, w in checks],
        "profile_png": {"path": PROFILE_PNG, "bytes": len(profile_png), "sha256": hashlib.sha256(profile_png).hexdigest()},
        "published": bool(publish),
    }
    # What the fragment's `images` entry carries, and so the meta.json entry (contract.IMAGE_EXTRA_KEYS saturn_rings).
    meta["image_entry"] = {"layer": LAYER, "profile": profile}
    if publish:
        cid = publish["credit_id"]
        acc = publish["accuracy"](meta) if callable(publish["accuracy"]) else publish["accuracy"]
        frag = {"credits": {cid: {**publish["credit"], "license": publish["license"]}},
                "accuracy": {LAYER: acc},
                "images": {PROFILE_PNG: {"layer": LAYER, "license": publish["license"], "credit_ids": [cid],
                                         "profile": profile}},
                "files": [{**meta["profile_png"], "source": source, "table_sha256": meta["table_sha256"]}]}
        (out / FRAGMENT).write_text(json.dumps(frag, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        meta["image_entry"] = frag["images"][PROFILE_PNG]
    (out / REPORT).write_text(json.dumps(meta, indent=2) + "\n")
    return meta


# ---- the synthetic product (tests and the app's fixture; NOT Cassini data) ----

SYNTHETIC_NOTE = "MADE-UP TEST PROFILE, NOT CASSINI DATA (tools/universe/builders/rings.py synthetic_product)"
# Its features the app's test looks for: an opaque band in the C ring and an empty gap in the B ring, neither of
# which the real rings (or rings.js's illustrative profile) have there.
SYNTHETIC_BAND_KM = (80000.0, 82000.0)
SYNTHETIC_GAP_KM = (104000.0, 106000.0)


def synthetic_tau(r: np.ndarray, b: dict[str, float]) -> np.ndarray:
    """MADE UP: round depths per region of rings.js's boundaries (D 0.02, C 0.1, B 3, Cassini 0.1, A 0.5, F 0.5, the
    Encke and Keeler gaps empty) plus SYNTHETIC_BAND_KM at tau 3 and SYNTHETIC_GAP_KM empty."""
    tau = np.zeros_like(r)
    for lo, hi, t in (("dInner", "dOuter", 0.02), ("cInner", "cOuter", 0.1), ("bInner", "bOuter", 3.0),
                      ("cassiniInner", "cassiniOuter", 0.1), ("aInner", "aOuter", 0.5)):
        tau[(r >= b[lo]) & (r < b[hi])] = t
    tau[(r >= b["fInner"]) & (r < b["fInner"] + b["fWidth"])] = 0.5
    for g in ("encke", "keeler"):
        tau[(r >= b[f"{g}Inner"]) & (r < b[f"{g}Inner"] + b[f"{g}Width"])] = 0.0
    tau[(r >= SYNTHETIC_BAND_KM[0]) & (r < SYNTHETIC_BAND_KM[1])] = 3.0
    tau[(r >= SYNTHETIC_GAP_KM[0]) & (r < SYNTHETIC_GAP_KM[1])] = 0.0
    return tau


def synthetic_product(b: dict[str, float], step: float = 4.0, threshold: float = 5.0) -> tuple[bytes, bytes]:
    """A MADE-UP (table, PDS3 label) pair in the layout this builder reads, over rings.js's whole range; its label says
    it is not Cassini data."""
    inner, outer = profile_range(b)
    r = np.arange(inner + step / 2, outer, step)
    tau = synthetic_tau(r, b)
    table = "".join(f"{x:10.3f}, {0.0:7.3f}, {t:8.4f}, {threshold:6.3f}\r\n" for x, t in zip(r, tau)).encode("ascii")
    label = (f'PDS_VERSION_ID = PDS3\r\nPRODUCT_ID = "SYNTHETIC_RINGS_TEST"\r\nDATA_SET_ID = "{SYNTHETIC_NOTE}"\r\n'
             'PRODUCER_FULL_NAME = "NOBODY: A MADE-UP TEST PRODUCT"\r\nSTART_TIME = 2000-01-01T00:00:00\r\n'
             f'^TABLE = "SYNTHETIC_RINGS_TEST.TAB"\r\nOBJECT = TABLE\r\n  ROWS = {r.size}\r\n'
             + "".join(f"  OBJECT = COLUMN\r\n    NAME = {n}\r\n    COLUMN_NUMBER = {i}\r\n    UNIT = {u}\r\n"
                       "  END_OBJECT = COLUMN\r\n"
                       for i, (n, u) in enumerate((("RING_RADIUS", "KM"), ("RING_LONGITUDE", "DEG"),
                                                   ("NORMAL_OPTICAL_DEPTH", "N/A"),
                                                   ("NORMAL_OPTICAL_DEPTH_THRESHOLD", "N/A")), 1))
             + "END_OBJECT = TABLE\r\nEND\r\n").encode("ascii")
    return table, label


def build_fixture(out: Path, js_text: str | None = None, log=print) -> dict:
    """The app's test fixture (tests/fixtures/universe-rings): the synthetic product built and published like a real
    one, its credit and licence saying it is made up."""
    js_text = js_text or RINGS_JS.read_text()
    table, label = synthetic_product(read_boundaries(js_text))
    publish = {"license": "Test data (made up; not for publication)", "credit_id": "rings_fixture",
               "credit": {"short": "Rings fixture", "text": SYNTHETIC_NOTE, "url": None},
               "accuracy": f"{SYNTHETIC_NOTE}: round optical depths per region, with an opaque band in the C ring and an"
                           " empty gap in the B ring that the real rings do not have. The colour is illustrative."}
    meta = build(table, label, {"file": "synthetic", "note": SYNTHETIC_NOTE}, out, js_text, publish=publish, log=log)
    (out / REPORT).unlink()          # its content (sha of a generated table) adds nothing to the fixture
    (out / PREVIEW_PNG).unlink()
    return meta


# ---- the folder a product sits in ----

def listing(page: str, base: str) -> list[str]:
    """Each link of a directory page with the text after it on its line (an Apache-style listing prints the date and
    size there), as absolute URLs; parent and sort links left out."""
    out = []
    for m in re.finditer(r'<a\s[^>]*href="([^"?#]+)"[^>]*>.*?</a>([^<\n]*)', page, re.I | re.S):
        href = m.group(1)
        if href.startswith(("/", "..")) and not href.startswith(urllib.parse.urlparse(base).path):
            continue
        out.append(f"{urllib.parse.urljoin(base, href)}  {html.unescape(m.group(2)).strip()[:80]}".rstrip())
    return out


def list_parents(url: str, log=print, sleep=time.sleep, limit: int = 200) -> None:
    """The folder `url` is in, listed; if that is missing too, the folder above it. At most two requests, a pause
    between them; a refusal stops it (Refused raised)."""
    folder = url.rsplit("/", 1)[0] + "/"
    for _ in range(2):
        sleep(LIST_PAUSE_S)
        try:
            page = fetch(folder, timeout=60.0).decode("utf-8", "replace")
        except urllib.error.HTTPError as err:
            log(f"  [HTTP {err.code}] {folder}")
            folder = folder.rstrip("/").rsplit("/", 1)[0] + "/"
            continue
        except (urllib.error.URLError, TimeoutError, OSError) as err:
            log(f"  [no answer] {folder}: {err}")
            return
        found = listing(page, folder)
        log(f"  [HTTP 200] {folder}: {len(found)} links" + (f" (the first {limit})" if len(found) > limit else ""))
        for line in found[:limit]:
            log(f"    {line}")
        return


def fetch_product(url: str, log=print, sleep=time.sleep) -> tuple[bytes, bytes, str]:
    """(table, label, label URL). The label first (small); a product not there stops with ProductMissing after the
    folder above it is listed."""
    label_url = re.sub(r"\.TAB$", ".LBL", url, flags=re.I)
    try:
        label = fetch(label_url)
        table = fetch(url)
    except urllib.error.HTTPError as err:
        log(f"PRODUCT NOT FOUND: HTTP {err.code} for {err.url or url}")
        log("what the folder above it holds (the right path can be read here; pass it with --url):")
        list_parents(err.url or url, log, sleep)
        raise ProductMissing(f"HTTP {err.code} for {err.url or url}") from None
    return table, label, label_url


class ProductMissing(RuntimeError):
    """The product is not at its URL (its folder was listed in the log)."""


def probe(url: str, log=print, sleep=time.sleep) -> int:
    """The label (its relevant lines, the columns) and the folder the product sits in; the table is not fetched."""
    label_url = re.sub(r"\.TAB$", ".LBL", url, flags=re.I)
    log(f"== rings probe: {label_url}")
    try:
        label = fetch(label_url, timeout=60.0)
    except urllib.error.HTTPError as err:
        log(f"  [HTTP {err.code}] label {label_url}")
    else:
        log(f"  [HTTP 200] label: {len(label):,} bytes, sha256 {hashlib.sha256(label).hexdigest()}")
        for line in label_lines(label.decode("ascii", "replace")):
            log(line)
    log("the folder:")
    list_parents(url, log, sleep)
    return 0


# ---- boundaries against NSSDC ----

ROWS = {  # rings.js key -> the row label on the NSSDC page
    "dInner": "D", "dOuter": "D", "cInner": "C", "cOuter": "C", "bInner": "B", "bOuter": "B",
    "cassiniInner": "Cassini", "cassiniOuter": "Cassini", "aInner": "A", "aOuter": "A",
    "enckeInner": "Encke", "enckeWidth": "Encke", "fInner": "F", "fWidth": "F",
    "colomboInner": "Colombo", "colomboWidth": "Colombo", "maxwellInner": "Maxwell", "maxwellWidth": "Maxwell",
    "huygensInner": "Huygens", "huygensWidth": "Huygens", "keelerInner": "Keeler", "keelerWidth": "Keeler",
}


NUMBER_LINE = re.compile(r"\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?")


def page_rows(page: str) -> list[tuple[str, list[float]]]:
    """Each text line of the page and, when the line is nothing but one number ("91,975"), that number.

    The NSSDC page prints one number per line, the ring's name on another line (run 47466862095's log), so
    a number is read only from a line that is just that number: prose ("Last Updated: 19 April 2022",
    a phone number, "width:1000px;") never counts as a radius."""
    text = html.unescape(re.sub(r"<[^>]+>", " ", page))
    rows = []
    for line in text.splitlines():
        line = line.strip()
        if line:
            rows.append((line, [float(line.replace(",", ""))] if NUMBER_LINE.fullmatch(line) else []))
    return rows


def page_table(page: str) -> list[str]:
    """Every non-empty text line of the page in order, numbered: the page as a readable table for the log."""
    return [f"{i:4d} | {line[:160]}" for i, (line, _) in enumerate(page_rows(page), 1)]


def _not_found(page: str, b: dict[str, float], widths: bool) -> list[str]:
    on_page = {n for _, nums in page_rows(page) for n in nums}
    return [f"{key} = {b[key]:g} km (row '{ring}')" for key, ring in ROWS.items()
            if key.endswith("Width") == widths and b[key] not in on_page]


def check_boundaries(page: str, b: dict[str, float]) -> list[str]:
    """The EDGE keys (not the *Width ones) whose value is not a number on its own line of the page (empty: all found).

    The page's lines carry no ring name beside the number, so which edge a number is cannot be told from
    the page text alone: this finds each value, it does not tie it to its row (ROWS only labels the report)."""
    return _not_found(page, b, widths=False)


def check_widths(page: str, b: dict[str, float]) -> list[str]:
    """The *Width keys whose value is not a number on its own line of the page (to verify; never fails the check)."""
    return _not_found(page, b, widths=True)


# ---- Uranus's rings against NSSDC (BODIES-PLAN 13) ----

URANUS_URL = "https://nssdc.gsfc.nasa.gov/planetary/factsheet/uranringfact.html"


def read_uranus_radii(js_text: str) -> dict[str, float]:
    """URANUS_RING_RADII_KM from rings.js, as numbers."""
    m = re.search(r"URANUS_RING_RADII_KM\s*=\s*Object\.freeze\(\{(.*?)\}\)", js_text, re.S)
    if not m:
        raise ProfileError("URANUS_RING_RADII_KM not found in rings.js")
    return {k: float(v) for k, v in re.findall(r"(\w+):\s*([0-9.]+)", m.group(1))}


def numbers_anywhere(page: str) -> set[float]:
    """Every number written in the page's text, wherever it stands in a line (the Uranian sheet may print a whole row
    on one line: the ring's name, its radius, width and depth)."""
    text = html.unescape(re.sub(r"<[^>]+>", " ", page))
    return {float(t.replace(",", "")) for t in re.findall(r"(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?![\d,])", text)}


def check_uranus(page: str, radii: dict[str, float]) -> list[str]:
    """The rings whose radius is not a number on the page (empty: all found). Widths and optical depths are ranges
    ("1 - 3"): not checked here, read from the printed page in the log."""
    on_page = numbers_anywhere(page)
    return [f"{name} = {r:g} km" for name, r in radii.items() if r not in on_page]


def run_product(args, js_text: str, log=print, sleep=time.sleep) -> int:
    """The network build: fetch, show the label, verify, write; publish when the table's sha256 is the expected one."""
    url = args.url
    log(f"== saturn_rings: {url}")
    table, label, label_url = fetch_product(url, log, sleep)
    label_text = label.decode("ascii", "replace")
    fields = label_fields(label_text)
    product_id = fields.get("PRODUCT_ID") or Path(urllib.parse.urlparse(url).path).stem
    got = hashlib.sha256(table).hexdigest()
    log(f"product id: {product_id}")
    log(f"table: {len(table):,} bytes, sha256 {got}")
    log(f"label: {len(label):,} bytes, sha256 {hashlib.sha256(label).hexdigest()}, {label_url}")
    log("the label (header, and lines naming the data set, producer, citation, notes, times):")
    for line in label_lines(label_text):
        log(line)
    want = args.sha256 or (PRODUCT["sha256"] if url == PRODUCT["url"] else None)
    if want and want.lower() != got:
        log(f"SHA256 MISMATCH: expected {want}, got {got}: not published")
        return 1
    b = read_boundaries(js_text)
    inner, outer = profile_range(b)
    who = authors(fields)
    credit = credit_of(fields, product_id, url)
    log(f"credit (from the label): {credit['text']}")
    if not who:
        log("CREDIT TO VERIFY: the label names no producer or author (PRODUCER_FULL_NAME, AUTHOR_FULL_NAME, "
            "CITATION_DESC); the credit names the data set and the PDS node only")
    log(f"licence: {PRODUCT['license']} (PDS data, NASA terms as bodyrelief.py pinned them; TO VERIFY for this node)")
    source = {"url": url, "label_url": label_url, "product_id": product_id, "host": "PDS Ring-Moon Systems Node",
              "sha256": got, "label": {k: fields[k] for k in LABEL_NAMES if k in fields}}
    publish = None
    if want:
        publish = {"license": PRODUCT["license"], "credit_id": PRODUCT["credit_id"], "credit": credit,
                   "accuracy": lambda m: accuracy(fields, product_id, inner, outer, m["saturated_samples"])}
    meta = build(table, label, source, args.out, js_text, publish=publish, log=log)
    log("statistics: " + json.dumps({k: meta[k] for k in ("samples", "saturated_samples", "texels_without_data",
                                                          "medians")}))
    log(f"written: {args.out / PROFILE_PNG} ({meta['profile_png']['bytes']:,} bytes, sha256 "
        f"{meta['profile_png']['sha256']}), {args.out / PREVIEW_PNG}, {args.out / REPORT}")
    pic = (args.out / PREVIEW_PNG).read_bytes()
    if len(pic) <= PREVIEW_MAX_BYTES:
        log_base64(PREVIEW_PNG, pic, log)
    else:
        log(f"preview {len(pic):,} bytes: over {PREVIEW_MAX_BYTES:,}, not printed")
    if publish:
        log(f"PUBLISHABLE: {args.out / FRAGMENT} names {PROFILE_PNG} as layer {LAYER} (sha256 {got} as expected)")
    else:
        log(f"NOT PUBLISHED: no sha256 pinned for this table; to publish, run again with --sha256 {got}")
    return 0


def main(argv: list[str] | None = None, sleep=time.sleep) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--check-uranus", action="store_true",
                   help="compare rings.js's Uranian ring radii with the NSSDC Uranian Rings Fact Sheet (prints the page)")
    p.add_argument("--uranus-url", default=URANUS_URL)
    p.add_argument("--url", default=PRODUCT["url"], help="the optical-depth table (.TAB); its .LBL is beside it")
    p.add_argument("--sha256", default=None, help="the table's sha256, read from an earlier run's log: publish if it matches")
    p.add_argument("--probe", action="store_true", help="the label and the product's folder only (small; network)")
    p.add_argument("--from-file", type=Path, help="a local table instead of --url (never published)")
    p.add_argument("--label", type=Path, help="with --from-file: its PDS3 label")
    p.add_argument("--fixture", type=Path, help="write the app's MADE-UP test fixture into this folder (no network)")
    p.add_argument("--check-boundaries", action="store_true", help="compare rings.js's radii with the NSSDC fact sheet")
    p.add_argument("--nssdc-url", default=NSSDC_URL)
    p.add_argument("--out", type=Path, default=Path(os.environ.get("UNIVERSE_OUT") or "out"))
    args = p.parse_args(argv)
    if args.sha256 and not re.fullmatch(r"[0-9a-fA-F]{64}", args.sha256):
        p.error("--sha256 wants 64 hex digits")
    js_text = RINGS_JS.read_text()
    try:
        if args.check_uranus:
            page = fetch(args.uranus_url).decode("utf-8", "replace")
            radii = read_uranus_radii(js_text)
            missing = check_uranus(page, radii)
            print(f"page: {len(page)} bytes; every non-empty text line in order (widths and optical depths are read here):")
            print("\n".join(page_table(page)))
            for m in missing:
                print(f"NOT ON THE SOURCE PAGE: {m}")
            print("uranus:", "FAILED" if missing else f"all {len(radii)} ring radii found on {args.uranus_url}",
                  "; widths and optical depths TO VERIFY from the table above")
            return 1 if missing else 0
        if args.check_boundaries:
            page = fetch(args.nssdc_url).decode("utf-8", "replace")
            bounds = read_boundaries(js_text)
            missing, no_width = check_boundaries(page, bounds), check_widths(page, bounds)
            rows = page_rows(page)  # always shown, so widths can be read and a changed page layout told from a failure
            print(f"page: {len(page)} bytes, {len(rows)} text lines; lines with a number of four digits or more:")
            for line, nums in rows:
                if any(n >= 1000 for n in nums):
                    print("  |", line[:160])
            print("the page, every non-empty text line in order:")
            print("\n".join(page_table(page)))
            for m in missing:
                print(f"NOT ON THE SOURCE PAGE: {m}")
            for m in no_width:
                print(f"WIDTH TO VERIFY: {m}")
            n_edges = sum(1 for k in ROWS if not k.endswith("Width"))
            print("boundaries:", "FAILED" if missing else f"all {n_edges} edges found on {args.nssdc_url}",
                  f"; {len(no_width)} widths to verify" if no_width else "; all widths found")
            return 1 if missing else 0
        if args.fixture:
            meta = build_fixture(args.fixture, js_text)
            print(json.dumps({k: meta[k] for k in ("samples", "texels_without_data", "medians")}))
            return 0
        if args.probe:
            return probe(args.url, sleep=sleep)
        if args.from_file:
            if not args.label:
                p.error("--from-file needs --label")
            table, label = args.from_file.read_bytes(), args.label.read_bytes()
            meta = build(table, label, {"file": args.from_file.name}, args.out, js_text)
            print(json.dumps({k: meta[k] for k in ("samples", "saturated_samples", "texels_without_data", "medians")}))
            return 0
        return run_product(args, js_text, sleep=sleep)
    except Refused as err:
        print(f"REFUSED: {err}", file=sys.stderr)
        return 3
    except ProductMissing as err:
        print(f"PRODUCT NOT FOUND: {err}; the folder listing is above", file=sys.stderr)
        return 2
    except ProfileError as err:
        print(f"PROFILE REJECTED: {err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
