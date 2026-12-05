#!/usr/bin/env python3
"""Are the map's moons where it says? js/universe/moons.js against NASA JPL.

The map places the planets' large moons from precessing-ellipse mean elements
about their parent (js/universe/moons.js MOON_ELEMENTS): fitted to JPL Horizons'
places 1990-2050 (run 47551622822), each moon carrying JPL's own mean-element
row as the page prints it (`table`) and the worst angle from Horizons measured
over those years (`worstDeg`, which its card states). This check, on a runner
(the sandbox cannot reach JPL):

1. TABLE, number by number: each moon's `table` against JPL Solar System
   Dynamics' page "Planetary Satellite Mean Elements" (SEP_URL; its sha1 as
   fetched in run 47548328353 is SEP_SHA1): ephemeris, frame, epoch, a, e, w, M,
   i, node, P, P apsis, P node and, for Laplace frames, the pole's R.A., Dec.
   and Tilt, each EXACTLY as printed (TABLE_TOL), and for a Laplace frame the
   model's plane against the printed pole. The page's columns are named by its
   header row and the frame, epoch and ephemeris by the lines just above each
   table ("mean orbital elements referred to the local Laplace planes / Epoch:
   2000-01-01.5 TDB / Ephemeris: / MAR099 / [ table legend ]").
2. PLACES against JPL Horizons (geometric state vectors of each moon from its
   parent's centre, ICRF), matched to the epochs by their Julian date: at EPOCHS,
   and with --series at the 782 places per moon (1990-2050) the elements were
   fitted to. PASS when the angle seen from the parent is within the moon's
   card bound (worstDeg, + CARD_SLACK_DEG for the rounding of the HV lines) and
   POSITION_TOL_DEG, and the distance within DISTANCE_TOL.

  PYTHONPATH=. python tools/universe/builders/solsys_moons_check.py            # table and the four epochs (a runner)
  PYTHONPATH=. python tools/universe/builders/solsys_moons_check.py --series   # and the 782 places per moon, 1990-2050
  PYTHONPATH=. python tools/universe/builders/solsys_moons_check.py --probe    # what the page holds: size, sha1, moons' rows
  PYTHONPATH=. python tools/universe/builders/solsys_moons_check.py --dump     # --series, and the page's text and raw
      rows, and Horizons' places (HV lines: the source of tests/fixtures/universe-moons/horizons.json)
  PYTHONPATH=. python tools/universe/builders/solsys_moons_check.py --from-file PAGE.html --no-horizons   # offline

Licence: JPL's pages and Horizons are works of the US government (NASA/JPL-
Caltech), used as a reference to check numbers; nothing of them is published.
A refusal by a server (HTTP 403, 429, 503 ...) is reported and ends the run: it
is not worked around. Exit 0: all PASS; 1: a FAIL; 2: a source not reachable.
Standard library only (Node computes the app's places from moons.js itself).
"""
from __future__ import annotations

import argparse
import hashlib
import html
import json
import math
import re
import subprocess
import sys
from pathlib import Path

from tools.universe.builders import solsys_http as http
from tools.universe.builders import solsys_jpl as jpl
from tools.universe.builders.solsys_adapter import out_dir, write_json

ROOT = Path(__file__).resolve().parents[3]
MOONS_JS = ROOT / "js" / "universe" / "moons.js"
SEP_URL = "https://ssd.jpl.nasa.gov/sats/elem/sep.html"
# As fetched by runs 47548328353 and 47551622822 (5 Dec 2026); a different hash is printed, not failed: JPL updates the page.
SEP_SHA1 = "17f2831098dc456272b4c694ef54e339b5a0b39e"
AU_KM = 149597870.7

# The table's numbers are copied as printed: any difference is a FAIL.
TABLE_TOL = 1e-9
TABLE_NUMBERS = ("a", "e", "w", "M", "i", "node", "P", "Papsis", "Pnode", "ra", "dec", "tilt")
TABLE_WORDS = ("ephemeris", "frame", "epoch")
# How JPL's page heads its columns (run 47551622822: "Satellite | Code | a (km) | e | ω (deg) | M (deg) | i (deg) |
# node (deg) | P (days) | P apsis (yr) | P node (yr) | R.A. (deg) | Dec. (deg) | Tilt (deg) | Ref."), units stripped.
HEADER_NAMES = {
    "a": ("a",), "e": ("e",), "w": ("ω", "w"), "M": ("m",), "i": ("i",), "node": ("node",), "P": ("p",),
    "Papsis": ("p apsis",), "Pnode": ("p node",), "ra": ("r.a.",), "dec": ("dec.",), "tilt": ("tilt",),
}
NAIF_PARENT = {"mars": "499", "jupiter": "599", "saturn": "699", "uranus": "799", "neptune": "899", "pluto": "999"}
NAIF_MOON = {"phobos": "401", "deimos": "402", "io": "501", "europa": "502", "ganymede": "503", "callisto": "504",
             "mimas": "601", "enceladus": "602", "tethys": "603", "dione": "604", "rhea": "605", "titan": "606",
             "iapetus": "608", "ariel": "701", "umbriel": "702", "titania": "703", "oberon": "704", "miranda": "705",
             "triton": "801", "charon": "901"}
# Julian dates (TDB) of the positions compared: J2000.0, 1990, 2026-12-05, 2050.
EPOCHS = (2451545.0, 2447892.5, 2461379.5, 2469807.5)
POSITION_TOL_DEG = 10.0
DISTANCE_TOL = 0.02
# The card's bound is measured on the HV lines (km to 3 decimals): a place may differ by this much more.
CARD_SLACK_DEG = 0.01


# ------------------------------------------------------------------ the app --

def app_moons() -> list[dict]:
    """moons.js MOON_ELEMENTS (as the app holds them)."""
    script = "import(process.argv[1]).then((m) => process.stdout.write(JSON.stringify(m.MOON_ELEMENTS)))"
    done = subprocess.run(["node", "-e", script, MOONS_JS.as_uri()], capture_output=True, text=True, timeout=60)
    if done.returncode != 0:
        raise SystemExit(f"node could not read {MOONS_JS}: {done.stderr[-600:]}")
    return json.loads(done.stdout)


def app_offsets_km(jds_by_moon: dict[str, list[float]]) -> dict[str, list[list[float]]]:
    """Each moon's place from its parent's centre (km, ICRF) at each of its Julian dates (TDB, taken as TT), as the app computes it."""
    script = (
        "const fs = require('fs'); import(process.argv[1]).then((m) => { const want = JSON.parse(fs.readFileSync(0, 'utf8')); const out = {};"
        " for (const el of m.MOON_ELEMENTS) out[el.id] = (want[el.id] || []).map((jd) => m.moonOffsetM(el,"
        " new Date((jd - 2451545.0) * 86400000 + Date.UTC(2000, 0, 1, 12) - 69184)).map((x) => x / 1000));"
        " process.stdout.write(JSON.stringify(out)); })")
    done = subprocess.run(["node", "-e", script, MOONS_JS.as_uri()], input=json.dumps(jds_by_moon),
                          capture_output=True, text=True, timeout=120)
    if done.returncode != 0:
        raise SystemExit(f"node could not compute the app's places: {done.stderr[-600:]}")
    return json.loads(done.stdout)


# ------------------------------------------------------------- JPL's page --

def _cells(row_html: str) -> list[str]:
    cells = re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", row_html, flags=re.S | re.I)
    return [re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", c))).strip() for c in cells]


def _header_key(text: str) -> str | None:
    t = re.sub(r"\s*\((km|deg|days?|yr|years?)\)", "", text.strip().lower()).strip()
    for key, names in HEADER_NAMES.items():
        if t in names:
            return key
    return None


def _number(text: str) -> float | None:
    """A cell's number; None for JPL's "-" (not given) or an empty cell."""
    m = re.fullmatch(r"\s*([-+]?\d+(?:\.\d*)?(?:[eE][-+]?\d+)?)\s*", text.replace(",", ""))
    return float(m.group(1)) if m else None


def _table_context(before: str) -> dict[str, str | None]:
    """Frame, epoch and ephemeris from the lines JPL prints above a table."""
    frame = ("laplace" if "Laplace" in before else "equatorial" if "equatorial" in before
             else "ecliptic" if "ecliptic" in before else None)
    epoch = re.search(r"Epoch:\s*(\S+ TDB)", before)
    eph = re.search(r"Ephemeris:\s*(?:/\s*)?([A-Z]{3}\d{3}|DE\d+/LE\d+)", before)
    return {"frame": frame, "epoch": epoch.group(1) if epoch else None, "ephemeris": eph.group(1) if eph else None}


def parse_page(page: str) -> dict[str, dict]:
    """Every satellite row of the page: lower-case name -> {column key: value, frame, epoch, ephemeris}.
    The first row of a name wins (Puck is in two of Uranus's tables)."""
    out: dict[str, dict] = {}
    for t in re.finditer(r"<table[^>]*>(.*?)</table>", page, flags=re.S | re.I):
        before = " / ".join(_visible_text(page[max(0, t.start() - 2000):t.start()]).splitlines()[-6:])
        ctx = _table_context(before)
        columns: list[str | None] = []
        for row in re.findall(r"<tr[^>]*>(.*?)</tr>", t.group(1), flags=re.S | re.I):
            cells = _cells(row)
            if not cells:
                continue
            keys = [_header_key(c) for c in cells]
            if sum(k is not None for k in keys) >= 5:
                columns = keys
                continue
            if not columns or len(cells) < 4:
                continue
            name = cells[0].strip().lower()
            values: dict = dict(ctx)
            for key, cell in zip(columns, cells):
                if key is not None:
                    values[key] = _number(cell)
            if re.fullmatch(r"[a-z]+", name):
                out.setdefault(name, values)
    return out


def _visible_text(fragment: str) -> str:
    fragment = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", fragment, flags=re.S | re.I)
    fragment = re.sub(r"<(br|/p|/h[1-6]|/li|/div|/tr|/caption|/dt|/dd|/th|/td)[^>]*>", "\n", fragment, flags=re.I)
    text = html.unescape(re.sub(r"<[^>]+>", " ", fragment))
    lines = (re.sub(r"[ \t\r\f\v]+", " ", ln).strip() for ln in text.split("\n"))
    return "\n".join(ln for ln in lines if ln)


def dump_page(page: str, wanted: set[str], cap: int = 24000) -> None:
    """The page as JPL prints it, for the log: its text outside the tables (the epoch, frame and column
    meanings), then per table its caption, the text just before it, its header rows and the app's moons'
    rows, every cell raw (no column guessed)."""
    tables = list(re.finditer(r"<table[^>]*>(.*?)</table>", page, flags=re.S | re.I))
    outside, last = [], 0
    for t in tables:
        outside.append(page[last:t.start()])
        last = t.end()
    outside.append(page[last:])
    text = _visible_text("\n".join(outside))
    print(f"PAGE TEXT outside the tables ({len(text)} characters{', cut' if len(text) > cap else ''}):")
    for ln in text[:cap].splitlines():
        print(f"  | {ln}")
    print(f"TABLES: {len(tables)}")
    for k, t in enumerate(tables):
        before = _visible_text(page[max(0, t.start() - 2000):t.start()]).splitlines()[-5:]
        cap_m = re.search(r"<caption[^>]*>(.*?)</caption>", t.group(1), flags=re.S | re.I)
        print(f"TABLE {k}: caption {(_visible_text(cap_m.group(1)) if cap_m else '')!r}; before it: {' / '.join(before)!r}")
        rows = re.findall(r"<tr[^>]*>(.*?)</tr>", t.group(1), flags=re.S | re.I)
        small = len(rows) <= 30     # a legend or a table of the planets' systems: every row
        for n, row in enumerate(rows):
            cells = _cells(row)
            if not cells:
                continue
            first = re.match(r"\s*([A-Za-z]+)", cells[0])
            if re.search(r"<th", row, flags=re.I):
                print(f"  HEAD t{k}: " + " | ".join(cells))
            elif first and first.group(1).lower() in wanted:
                print(f"  ROW  t{k}: " + " | ".join(cells))
            elif small or n < 2:
                print(f"  ANY  t{k}: " + " | ".join(cells))


# ---------------------------------------------------------------- Horizons --

def _horizons_rows_km(text: str) -> dict[float, list[float]]:
    return {round(jd, 4): [x * AU_KM for x in pos] for jd, pos, _vel in jpl.parse_horizons_vectors(text)}


def horizons_offsets_km(moon: str, parent: str, jds: tuple[float, ...]) -> list[list[float]]:
    """Horizons' place of `moon` from its parent's centre (km, ICRF) at each of `jds`, IN THE ORDER OF `jds`.

    Horizons answers a TLIST in time order, whatever order it was asked in: the rows are matched to the
    epochs by their Julian date (v165's check zipped them in the order asked and so compared the app's
    J2000 place with Horizons' 1990 one and the reverse).
    """
    url = jpl.horizons_vectors_url(NAIF_MOON[moon], list(jds), center=f"500@{NAIF_PARENT[parent]}")
    text = http.fetch(url, f"horizons-moon-{moon}", max_age_hours=24 * 30, accept=jpl.horizons_has_table).decode("utf-8", "replace")
    rows = _horizons_rows_km(text)
    missing = [jd for jd in jds if round(jd, 4) not in rows]
    if missing:
        raise jpl.JplFormatError(f"Horizons answered no row for {moon} at JD {missing}")
    return [rows[round(jd, 4)] for jd in jds]


# What --dump adds to the log so that the model can be fitted and tested OFFLINE from one run:
# Horizons' place of every moon (km from its parent's centre, ICRF, geometric, TDB) every DUMP_STEP
# from DUMP_START to DUMP_STOP, and densely (DENSE_POINTS points, DENSE_PER_PERIOD per orbit) from
# each of DENSE_FROM, so that the mean motion is pinned without aliasing.
DUMP_START, DUMP_STOP, DUMP_STEP = "1990-01-01", "2050-01-01", "30 d"
DENSE_FROM = (2451545.0, 2461379.5)
DENSE_POINTS, DENSE_PER_PERIOD = 25, 16
# The orbital periods (days) the dense windows were stepped by in run 47551622822, kept so that --series asks
# Horizons for the very places the elements were fitted to (and finds them in the runner's cache).
DENSE_PERIOD_DAYS = {
    "phobos": 0.3189, "deimos": 1.2624, "io": 1.769, "europa": 3.551, "ganymede": 7.155, "callisto": 16.689, "mimas": 0.942,
    "enceladus": 1.37, "tethys": 1.888, "dione": 2.737, "rhea": 4.518, "titan": 15.945, "iapetus": 79.331, "miranda": 1.413,
    "ariel": 2.52, "umbriel": 4.144, "titania": 8.706, "oberon": 13.463, "triton": 5.877, "charon": 6.387}


def horizons_series_km(moon: str, parent: str, period_days: float) -> list[tuple[float, list[float]]]:
    """(jd TDB, km) rows: the regular grid, the dense windows and EPOCHS, in time order."""
    center = f"500@{NAIF_PARENT[parent]}"
    url = jpl.horizons_vectors_span_url(NAIF_MOON[moon], DUMP_START, DUMP_STOP, DUMP_STEP, center=center)
    text = http.fetch(url, f"horizons-moon-span-{moon}", max_age_hours=24 * 30, accept=jpl.horizons_has_table).decode("utf-8", "replace")
    rows = _horizons_rows_km(text)
    dense = [round(t0 + k * period_days / DENSE_PER_PERIOD, 6) for t0 in DENSE_FROM for k in range(DENSE_POINTS)]
    url = jpl.horizons_vectors_url(NAIF_MOON[moon], dense + list(EPOCHS), center=center)
    text = http.fetch(url, f"horizons-moon-dense-{moon}", max_age_hours=24 * 30, accept=jpl.horizons_has_table).decode("utf-8", "replace")
    rows.update(_horizons_rows_km(text))
    return sorted(rows.items())


def compare_position(mine: list[float], theirs: list[float]) -> tuple[float, float]:
    """The angle (degrees) between the app's place and Horizons', seen from the parent, and |r_app / r_jpl - 1|."""
    dot = sum(a * b for a, b in zip(mine, theirs))
    ra, rb = math.hypot(*mine), math.hypot(*theirs)
    return math.degrees(math.acos(max(-1.0, min(1.0, dot / (ra * rb))))), abs(ra / rb - 1)


def compare_elements(app: list[dict], page: dict[str, dict]) -> list[dict]:
    """One row per value of each moon's `table`: verdict PASS (as printed), FAIL, NONE (neither gives it: JPL's "-"),
    MISSING (the moon or the value is not on the page). For a Laplace frame also the model's plane against the printed pole."""
    rows = []
    for el in app:
        theirs = page.get(el["id"])
        mine_t = el.get("table") or {}
        for key in TABLE_WORDS + TABLE_NUMBERS:
            mine = mine_t.get(key)
            jv = None if theirs is None else theirs.get(key)
            if theirs is None:
                verdict, diff = "MISSING", None
            elif jv is None and mine is None:
                verdict, diff = "NONE", None
            elif jv is None or mine is None:
                verdict, diff = "FAIL", None
            elif key in TABLE_WORDS:
                verdict, diff = ("PASS" if mine == jv else "FAIL"), None
            else:
                diff = abs(mine - jv)
                verdict = "PASS" if diff <= TABLE_TOL else "FAIL"
            rows.append({"moon": el["id"], "field": key, "app": mine, "jpl": jv, "diff": diff, "tolerance": TABLE_TOL, "verdict": verdict})
        if theirs is not None and theirs.get("frame") == "laplace":
            for key, field in (("ra", "raDeg"), ("dec", "decDeg")):
                mine, jv = el["plane"][field], theirs.get(key)
                diff = None if jv is None else abs(mine - jv)
                rows.append({"moon": el["id"], "field": f"plane {key}", "app": mine, "jpl": jv, "diff": diff, "tolerance": TABLE_TOL,
                             "verdict": "PASS" if diff is not None and diff <= TABLE_TOL else "FAIL"})
    return rows


def judge_place(el: dict, angle: float, dist: float) -> bool:
    """Within the card's bound (worstDeg, + CARD_SLACK_DEG), the check's limit, and the distance's."""
    return angle <= min(POSITION_TOL_DEG, el["worstDeg"] + CARD_SLACK_DEG) and dist <= DISTANCE_TOL


# ------------------------------------------------------------------- main --

def probe(page_bytes: bytes) -> None:
    page = page_bytes.decode("utf-8", "replace")
    parsed = parse_page(page)
    sha1 = hashlib.sha1(page_bytes).hexdigest()
    print(f"{SEP_URL}: {len(page_bytes):,} bytes, sha1 {sha1} ({'as pinned' if sha1 == SEP_SHA1 else f'pinned {SEP_SHA1}: the page has changed'})")
    print("licence: NASA/JPL-Caltech, a US government work; used to check numbers, nothing published")
    print(f"satellite rows: {len(parsed)}")
    wanted = {el['id'] for el in app_moons()}
    for name in sorted(parsed):
        if name in wanted:
            print(f"  {name}: {parsed[name]}")
    print(f"the app's moons not found on the page: {sorted(wanted - set(parsed)) or 'none'}")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--probe", action="store_true", help="list what the page holds and stop")
    ap.add_argument("--from-file", type=Path, help="read JPL's page from this file instead of the network")
    ap.add_argument("--no-horizons", action="store_true", help="skip the places against Horizons")
    ap.add_argument("--series", action="store_true", help="also compare the 782 places per moon 1990-2050 the elements were fitted to")
    ap.add_argument("--dump", action="store_true",
                    help="--series, and print the page's text and raw rows and Horizons' places (HV lines)")
    args = ap.parse_args(argv)
    try:
        page_bytes = args.from_file.read_bytes() if args.from_file else http.fetch(SEP_URL, "jpl-sat-elem-sep", max_age_hours=24 * 7)
    except http.FetchError as err:
        print(f"JPL did not serve {SEP_URL}; not retried further: {err}")
        return 2
    if args.probe:
        probe(page_bytes)
        return 0
    sha1 = hashlib.sha1(page_bytes).hexdigest()
    print(f"{SEP_URL}: {len(page_bytes):,} bytes, sha1 {sha1} ({'as pinned' if sha1 == SEP_SHA1 else 'NOT the pinned page: JPL changed it'})")
    app = app_moons()
    if args.dump:
        dump_page(page_bytes.decode("utf-8", "replace"), {el["id"] for el in app})
    page = parse_page(page_bytes.decode("utf-8", "replace"))
    rows = compare_elements(app, page)
    for r in rows:
        print(f"  {r['verdict']:<7} {r['moon']:<9} {r['field']:<9} app {r['app']!s:>16}  JPL {r['jpl']!s:>16}")
    failed = [r for r in rows if r["verdict"] in ("FAIL", "MISSING")]
    positions, series_rows = [], []
    if not args.no_horizons:
        theirs_all, series_all = {}, {}
        for el in app:
            try:
                theirs_all[el["id"]] = horizons_offsets_km(el["id"], el["parent"], EPOCHS)
                if args.series or args.dump:
                    series_all[el["id"]] = horizons_series_km(el["id"], el["parent"], DENSE_PERIOD_DAYS.get(el["id"], el["table"]["P"]))
            except (http.FetchError, jpl.JplFormatError) as err:
                print(f"Horizons did not answer for {el['id']}; not retried further: {err}")
                return 2
        mine_all = app_offsets_km({el["id"]: list(EPOCHS) for el in app})
        mine_series = app_offsets_km({k: [jd for jd, _ in v] for k, v in series_all.items()}) if series_all else {}
        for el in app:
            worst = 0.0
            for jd, mine, th in zip(EPOCHS, mine_all[el["id"]], theirs_all[el["id"]]):
                angle, dist = compare_position(mine, th)
                ok = judge_place(el, angle, dist)
                worst = max(worst, angle)
                positions.append({"moon": el["id"], "jd": jd, "angle_deg": angle, "distance_rel": dist, "verdict": "PASS" if ok else "FAIL"})
                print(f"  {'PASS' if ok else 'FAIL':<7} {el['id']:<9} place at JD {jd}: {angle:.3f} degrees from Horizons "
                      f"(card: within {el['worstDeg']}), distance off {dist:.2%}")
            print(f"  worst for {el['id']} at the four epochs: {worst:.3f} degrees")
            if el["id"] in series_all:
                angles = [compare_position(m, th) for m, (_jd, th) in zip(mine_series[el["id"]], series_all[el["id"]])]
                s_worst = max(a for a, _ in angles)
                s_dist = max(d for _, d in angles)
                ok = judge_place(el, s_worst, s_dist)
                rms = math.sqrt(sum(a * a for a, _ in angles) / len(angles))
                series_rows.append({"moon": el["id"], "places": len(angles), "worst_deg": s_worst, "rms_deg": rms,
                                    "distance_rel": s_dist, "verdict": "PASS" if ok else "FAIL"})
                print(f"  {'PASS' if ok else 'FAIL':<7} {el['id']:<9} {len(angles)} places 1990-2050: worst {s_worst:.3f} degrees "
                      f"(card: within {el['worstDeg']}), rms {rms:.3f}, distance off at most {s_dist:.2%}")
                if args.dump:
                    # HV moon jd_tdb x y z: km from the parent's centre, ICRF, geometric (Horizons, VEC_CORR NONE).
                    for jd, (x, y, z) in series_all[el["id"]]:
                        print(f"HV {el['id']} {jd:.6f} {x:.3f} {y:.3f} {z:.3f}")
        failed += [p for p in positions + series_rows if p["verdict"] == "FAIL"]
    write_json(out_dir() / "solsys_moons_check.json", {
        "page": SEP_URL, "page_sha1": sha1, "table_tolerance": TABLE_TOL, "card_slack_deg": CARD_SLACK_DEG,
        "position_tol_deg": POSITION_TOL_DEG, "distance_tol": DISTANCE_TOL, "epochs_jd_tdb": EPOCHS,
        "elements": rows, "positions": positions, "series": series_rows})
    if failed:
        print(f"FAILED: {len(failed)} numbers or places (see above)")
        return 1
    print(f"all {len(rows)} table values{'' if args.no_horizons else f' and {len(positions)} places'}"
          f"{f' and {len(series_rows)} moons over 1990-2050' if series_rows else ''} agree with JPL")
    return 0


if __name__ == "__main__":
    sys.exit(main())
