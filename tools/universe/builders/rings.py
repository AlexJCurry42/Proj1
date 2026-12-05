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
  4. writes out/rings/saturn_rings_profile.png (RING_PROFILE_FORMAT: one row of RGBA8, rgb a colour by
     region that is ILLUSTRATIVE (an occultation measures no colour: C ring and Cassini Division grey, B
     and A tan, the same as rings.js's built-in profile) and a = 1 - exp(-tau)),
     out/rings/saturn_rings_preview.png (tau against radius, the rings.js boundaries marked) and
     out/rings/saturn_rings_profile.json (source, product id, sha256 of what was fetched, statistics, and
     the meta.json "images" entry to publish it with: layer rings.js RINGS_PROFILE_LAYER, whose layer
     checks the format, range and `simulated: false` before it replaces the built-in profile).

Nothing is published and meta.json is not touched.

DEFAULT PRODUCT, TO VERIFY ON THE RUNNER: Cassini RSS occultation, Rev 7 egress, X band, DSN station 43
(2005 May 3), 1 km resolution, volume CORS_8001 ("Cassini Radio Science ring occultation profiles",
Marouf et al.), product RSS_2005_123_X43_E_TAU_01KM. Rev 7 is the classic near-diametric occultation at
a high ring opening; X band saturates in the core of the B ring (the threshold column says where). The
path below follows the volume's documented layout; it has not been fetched from here. If it moves, pass
--url (the .LBL beside it is derived by changing the extension).

  python tools/universe/builders/rings.py                         # the default product (network)
  python tools/universe/builders/rings.py --url <...TAU_01KM.TAB>  # another product
  python tools/universe/builders/rings.py --from-file x.TAB --label x.LBL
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
import hashlib
import html
import json
import os
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
RINGS_JS = ROOT / "js" / "universe" / "layers" / "rings.js"

DEFAULT_URL = ("https://pds-rings.seti.org/holdings/volumes/CORS_8xxx/CORS_8001/data/Rev007/Rev007E/"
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
    """Radius (km), normal optical depth and threshold (or None) from an ASCII table and its label."""
    columns = parse_label(label)
    ir, it = find_column(columns, radius_col), find_column(columns, tau_col)
    ih = find_column(columns, threshold_col, required=False)
    rows = [re.split(r"[,\s]+", line.strip()) for line in text.splitlines() if line.strip()]
    data = np.array([[float(x) for x in row] for row in rows], dtype=np.float64)
    return data[:, ir], data[:, it], (data[:, ih] if ih is not None else None)


# ---- verification and resampling ----

def _median(r: np.ndarray, tau: np.ndarray, lo: float, hi: float) -> float:
    sel = (r >= lo) & (r < hi)
    if not sel.any():
        raise ProfileError(f"no samples between {lo} and {hi} km")
    return float(np.median(tau[sel]))


def verify(r: np.ndarray, tau: np.ndarray, b: dict[str, float]) -> dict[str, float]:
    """The profile's structure against rings.js's boundaries. Raises ProfileError; returns the statistics."""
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
    checks = [(s["B"] > 1.0, "the B ring is opaque"), (s["C"] < 0.5, "the C ring is thin"),
              (s["Cassini"] < 0.5, "the Cassini Division is thin"), (0.2 < s["A"] < 2.0, "the A ring is in between"),
              (s["Encke"] < 0.1, "the Encke gap is empty at its centre"), (s["B"] > 2 * s["Cassini"], "B over Cassini")]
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


def preview(mean_trans: np.ndarray, b: dict[str, float], inner: float, outer: float, height: int = 320) -> np.ndarray:
    """tau (0 to 5, up) against radius, one column per 4 texels; rings.js boundaries in red."""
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
    return img


def write_png(path: Path, rgb_or_rgba: np.ndarray) -> None:
    from PIL import Image
    Image.fromarray(rgb_or_rgba).save(path, optimize=True)


def build(table: bytes, label: bytes, source: dict, out: Path, js_text: str) -> dict:
    b = read_boundaries(js_text)
    inner, outer = profile_range(b)
    r, tau, threshold = parse_table(table.decode("ascii", "replace"), label.decode("ascii", "replace"))
    stats = verify(r, tau, b)
    mean, saturated, empty = resample(r, tau, threshold, inner, outer)
    out.mkdir(parents=True, exist_ok=True)
    write_png(out / "saturn_rings_profile.png", texels(mean, region_colours(b, inner, outer, WIDTH)))
    write_png(out / "saturn_rings_preview.png", preview(mean, b, inner, outer))
    meta = {
        "format": "one row, RGBA8, linear colour + (1 - exp(-normal optical depth)), D inner edge to F outer edge",
        "width": WIDTH, "inner_km": inner, "outer_km": outer, "simulated": False,
        "colour_illustrative": True, "source": source, "table_sha256": hashlib.sha256(table).hexdigest(),
        "samples": int(r.size), "saturated_samples": saturated, "texels_without_data": empty, "medians": stats,
    }
    # The meta.json "images" entry (the publisher adds license and credit ids): what the app's layer checks.
    meta["meta_image_entry"] = {"saturn_rings_profile.png": {
        "layer": LAYER, "format": meta["format"], "width": WIDTH, "inner_km": inner, "outer_km": outer,
        "simulated": False, "colour_illustrative": True}}
    (out / "saturn_rings_profile.json").write_text(json.dumps(meta, indent=2) + "\n")
    return meta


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


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--check-uranus", action="store_true",
                   help="compare rings.js's Uranian ring radii with the NSSDC Uranian Rings Fact Sheet (prints the page)")
    p.add_argument("--uranus-url", default=URANUS_URL)
    p.add_argument("--url", default=DEFAULT_URL, help="the optical-depth table (.TAB); its .LBL is beside it")
    p.add_argument("--from-file", type=Path, help="a local table instead of --url")
    p.add_argument("--label", type=Path, help="with --from-file: its PDS3 label")
    p.add_argument("--check-boundaries", action="store_true", help="compare rings.js's radii with the NSSDC fact sheet")
    p.add_argument("--nssdc-url", default=NSSDC_URL)
    p.add_argument("--out", type=Path, default=Path(os.environ.get("UNIVERSE_OUT") or "out") / "rings")
    args = p.parse_args(argv)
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
        if args.from_file:
            if not args.label:
                p.error("--from-file needs --label")
            table, label, source = args.from_file.read_bytes(), args.label.read_bytes(), {"file": args.from_file.name}
        else:
            label_url = re.sub(r"\.TAB$", ".LBL", args.url, flags=re.I)
            label = fetch(label_url)
            table = fetch(args.url)
            source = {"url": args.url, "label_url": label_url, "product_id": Path(args.url).stem,
                      "host": "PDS Ring-Moon Systems Node"}
        meta = build(table, label, source, args.out, js_text)
    except Refused as err:
        print(f"REFUSED: {err}", file=sys.stderr)
        return 3
    except ProfileError as err:
        print(f"PROFILE REJECTED: {err}", file=sys.stderr)
        return 1
    print(json.dumps({k: meta[k] for k in ("samples", "saturated_samples", "texels_without_data", "medians")}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
