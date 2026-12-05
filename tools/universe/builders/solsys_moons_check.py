#!/usr/bin/env python3
"""Are the map's moons where it says? js/universe/moons.js against NASA JPL.

The map places the planets' large moons from mean orbital elements about their
parent (js/universe/moons.js MOON_ELEMENTS), every number TYPED FROM MEMORY of
JPL's table and flagged `verified: false`. This check does two things on a
runner (the sandbox cannot reach JPL):

1. ELEMENTS, number by number, against JPL Solar System Dynamics' page
   "Planetary Satellite Mean Elements" (PINNED below: SEP_URL; its sha1 is "to
   verify": the probe prints it): a, e, w, M, i, node, n, P, Pw, Pnode and the
   Laplace plane's RA and Dec of each moon, PASS/FAIL per number within
   TOLERANCES. A precession period the app leaves out (null) is listed as INFO
   with JPL's value. Charon is placed by Pluto's IAU prime meridian (moons.js
   header), so only its a and P are compared.
2. POSITIONS against JPL Horizons (geometric state vectors of each moon from
   its parent's centre, ICRF), at EPOCHS: the angle between the app's place and
   Horizons' (PASS within POSITION_TOL_DEG, the "position approximate" the
   cards state; the measured worst per moon is printed so the card can say it)
   and the distance (within DISTANCE_TOL of Horizons').

  PYTHONPATH=. python tools/universe/builders/solsys_moons_check.py            # both checks (a runner)
  PYTHONPATH=. python tools/universe/builders/solsys_moons_check.py --probe    # what the page holds: size, sha1, moons, columns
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
SEP_SHA1 = "to verify"
AU_KM = 149597870.7

# Per field: (kind, tolerance). "rel": |app / jpl - 1|; "abs": |app - jpl|; "deg": the angle difference mod 360.
TOLERANCES = {
    "a": ("rel", 5e-4), "e": ("abs", 5e-4), "w": ("deg", 0.05), "M": ("deg", 0.05), "i": ("deg", 0.05),
    "node": ("deg", 0.05), "n": ("rel", 1e-7), "P": ("rel", 1e-3), "Pw": ("rel", 5e-3), "Pnode": ("rel", 5e-3),
    "ra": ("deg", 0.01), "dec": ("deg", 0.01),
}
# The app's field for each of JPL's columns.
APP_FIELD = {"a": "aKm", "e": "e", "w": "periDeg", "M": "meanAnomalyDeg", "i": "incDeg", "node": "nodeDeg",
             "n": "nDegPerDay", "P": "periodDays", "Pw": "apsidePeriodYr", "Pnode": "nodePeriodYr"}
# How JPL's page heads its columns (lower case, footnote marks stripped), as far as known: "to verify" with the rest.
HEADER_NAMES = {
    "a": ("a", "a (km)", "semi-major axis"), "e": ("e", "ecc"), "w": ("w", "omega", "argument of periapsis", "peri"),
    "M": ("m", "mean anomaly"), "i": ("i", "inc", "inclination"), "node": ("node", "long. node", "longitude of the node"),
    "n": ("n", "mean motion"), "P": ("p", "period", "p (days)"), "Pw": ("pw", "p w", "periapsis precession"),
    "Pnode": ("pnode", "p node", "node precession"), "ra": ("ra", "r.a.", "laplace ra"), "dec": ("dec", "dec.", "laplace dec"),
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


# ------------------------------------------------------------------ the app --

def app_moons() -> list[dict]:
    """moons.js MOON_ELEMENTS (the table as the app holds it)."""
    script = "import(process.argv[1]).then((m) => process.stdout.write(JSON.stringify(m.MOON_ELEMENTS)))"
    done = subprocess.run(["node", "-e", script, MOONS_JS.as_uri()], capture_output=True, text=True, timeout=60)
    if done.returncode != 0:
        raise SystemExit(f"node could not read {MOONS_JS}: {done.stderr[-600:]}")
    return json.loads(done.stdout)


def app_offsets_km(jds: tuple[float, ...]) -> dict[str, list[list[float]]]:
    """Each moon's place from its parent's centre (km, ICRF) at each Julian date (TDB, taken as TT), as the app computes it."""
    script = (
        "import(process.argv[1]).then((m) => { const jds = JSON.parse(process.argv[2]); const out = {};"
        " for (const el of m.MOON_ELEMENTS) out[el.id] = jds.map((jd) => m.moonOffsetM(el,"
        " new Date((jd - 2451545.0) * 86400000 + Date.UTC(2000, 0, 1, 12) - 69184)).map((x) => x / 1000));"
        " process.stdout.write(JSON.stringify(out)); })")
    done = subprocess.run(["node", "-e", script, MOONS_JS.as_uri(), json.dumps(list(jds))],
                          capture_output=True, text=True, timeout=60)
    if done.returncode != 0:
        raise SystemExit(f"node could not compute the app's places: {done.stderr[-600:]}")
    return json.loads(done.stdout)


# ------------------------------------------------------------- JPL's page --

def _cells(row_html: str) -> list[str]:
    cells = re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", row_html, flags=re.S | re.I)
    return [re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", c))).strip() for c in cells]


def _header_key(text: str) -> str | None:
    if text.strip() in ("ω", "ϖ"):   # omega, varpi: the argument of periapsis
        return "w"
    if text.strip() == "Ω":                # capital Omega: the node
        return "node"
    t = re.sub(r"\s*\((km|deg|days?|yr|years?|deg/day|deg/d)\)", "", text.lower()).strip()
    t = re.sub(r"[\*†‡\[\]0-9]+$", "", t).strip()
    for key, names in HEADER_NAMES.items():
        if t in names:
            return key
    return None


def _number(text: str) -> float | None:
    m = re.search(r"[-+]?\d+(?:\.\d*)?(?:[eE][-+]?\d+)?", text.replace(",", ""))
    return float(m.group(0)) if m else None


def parse_page(page: str) -> dict[str, dict[str, float]]:
    """Every satellite row of the page: lower-case name -> {column key: value}, columns named by the last header row seen."""
    out: dict[str, dict[str, float]] = {}
    columns: list[str | None] = []
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", page, flags=re.S | re.I):
        cells = _cells(row)
        if not cells:
            continue
        keys = [_header_key(c) for c in cells]
        if sum(k is not None for k in keys) >= 5:
            columns = keys
            continue
        if not columns or len(cells) < 4:
            continue
        first = re.match(r"\s*([A-Za-z]+)", cells[0])
        name = first.group(1).lower() if first else ""
        values = {}
        for key, cell in zip(columns, cells):
            if key is not None:
                v = _number(cell)
                if v is not None:
                    values[key] = v
        if name and values:
            out.setdefault(name, values)
    return out


def _differ(kind: str, mine: float, theirs: float) -> float:
    if kind == "rel":
        return abs(mine / theirs - 1) if theirs else abs(mine)
    if kind == "deg":
        return abs((mine - theirs + 180) % 360 - 180)
    return abs(mine - theirs)


def compare_elements(app: list[dict], page: dict[str, dict[str, float]]) -> list[dict]:
    """One row per number: moon, field, app, jpl, verdict (PASS, FAIL, INFO: JPL gives it, the app not; NONE: neither; MISSING)."""
    rows = []
    for el in app:
        theirs = page.get(el["id"])
        fields = ("a", "P") if el.get("source") == "iau-pluto-w" else tuple(TOLERANCES)
        for key in fields:
            kind, tol = TOLERANCES[key]
            mine = el["plane"]["raDeg"] if key == "ra" else el["plane"]["decDeg"] if key == "dec" else el.get(APP_FIELD[key])
            jv = None if theirs is None else theirs.get(key)
            if jv is None and mine is None and theirs is not None:
                verdict, diff = "NONE", None     # neither gives it (a precession period)
            elif jv is None:
                verdict, diff = "MISSING", None
            elif mine is None:
                verdict, diff = "INFO", None
            else:
                diff = _differ(kind, mine, jv)
                verdict = "PASS" if diff <= tol else "FAIL"
            rows.append({"moon": el["id"], "field": key, "app": mine, "jpl": jv, "diff": diff, "tolerance": tol, "verdict": verdict})
    return rows


# ---------------------------------------------------------------- Horizons --

def horizons_offsets_km(moon: str, parent: str, jds: tuple[float, ...]) -> list[list[float]]:
    url = jpl.horizons_vectors_url(NAIF_MOON[moon], list(jds), center=f"500@{NAIF_PARENT[parent]}")
    text = http.fetch(url, f"horizons-moon-{moon}", max_age_hours=24 * 30, accept=jpl.horizons_has_table).decode("utf-8", "replace")
    return [[x * AU_KM for x in pos] for _jd, pos, _vel in jpl.parse_horizons_vectors(text)]


def compare_position(mine: list[float], theirs: list[float]) -> tuple[float, float]:
    """The angle (degrees) between the app's place and Horizons', seen from the parent, and |r_app / r_jpl - 1|."""
    dot = sum(a * b for a, b in zip(mine, theirs))
    ra, rb = math.hypot(*mine), math.hypot(*theirs)
    return math.degrees(math.acos(max(-1.0, min(1.0, dot / (ra * rb))))), abs(ra / rb - 1)


# ------------------------------------------------------------------- main --

def probe(page_bytes: bytes) -> None:
    page = page_bytes.decode("utf-8", "replace")
    parsed = parse_page(page)
    print(f"{SEP_URL}: {len(page_bytes):,} bytes, sha1 {hashlib.sha1(page_bytes).hexdigest()} (pinned: {SEP_SHA1})")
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
    ap.add_argument("--no-horizons", action="store_true", help="skip the positions against Horizons")
    args = ap.parse_args(argv)
    try:
        page_bytes = args.from_file.read_bytes() if args.from_file else http.fetch(SEP_URL, "jpl-sat-elem-sep", max_age_hours=24 * 7)
    except http.FetchError as err:
        print(f"JPL did not serve {SEP_URL}; not retried further: {err}")
        return 2
    if args.probe:
        probe(page_bytes)
        return 0
    app = app_moons()
    page = parse_page(page_bytes.decode("utf-8", "replace"))
    rows = compare_elements(app, page)
    for r in rows:
        print(f"  {r['verdict']:<7} {r['moon']:<9} {r['field']:<5} app {r['app']!s:>12}  JPL {r['jpl']!s:>12}"
              + (f"  diff {r['diff']:.6g} (tol {r['tolerance']:g})" if r["diff"] is not None else ""))
    failed = [r for r in rows if r["verdict"] in ("FAIL", "MISSING")]
    positions = []
    if not args.no_horizons:
        mine_all = app_offsets_km(EPOCHS)
        for el in app:
            try:
                theirs = horizons_offsets_km(el["id"], el["parent"], EPOCHS)
            except (http.FetchError, jpl.JplFormatError) as err:
                print(f"Horizons did not answer for {el['id']}; not retried further: {err}")
                return 2
            worst = 0.0
            for jd, mine, th in zip(EPOCHS, mine_all[el["id"]], theirs):
                angle, dist = compare_position(mine, th)
                ok = angle <= POSITION_TOL_DEG and dist <= DISTANCE_TOL
                worst = max(worst, angle)
                positions.append({"moon": el["id"], "jd": jd, "angle_deg": angle, "distance_rel": dist, "verdict": "PASS" if ok else "FAIL"})
                print(f"  {'PASS' if ok else 'FAIL':<7} {el['id']:<9} place at JD {jd}: {angle:.3f} degrees from Horizons, distance off {dist:.2%}")
            print(f"  worst for {el['id']}: {worst:.3f} degrees (the card's 'position approximate')")
        failed += [p for p in positions if p["verdict"] == "FAIL"]
    write_json(out_dir() / "solsys_moons_check.json", {
        "page": SEP_URL, "page_sha1": hashlib.sha1(page_bytes).hexdigest(), "tolerances": TOLERANCES,
        "position_tol_deg": POSITION_TOL_DEG, "distance_tol": DISTANCE_TOL, "epochs_jd_tdb": EPOCHS,
        "elements": rows, "positions": positions})
    if failed:
        print(f"FAILED: {len(failed)} numbers or places (see above)")
        return 1
    print(f"all {len(rows)} numbers{'' if args.no_horizons else f' and {len(positions)} places'} agree with JPL")
    return 0


if __name__ == "__main__":
    sys.exit(main())
