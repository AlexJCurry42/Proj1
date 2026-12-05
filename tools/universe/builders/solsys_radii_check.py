#!/usr/bin/env python3
"""Are the map's body radii right? js/universe/bodies.js against JPL Horizons.

The map draws the Sun, the planets, Pluto and the Moon at their mean radius
(js/universe/bodies.js, from Archinal et al. 2018 and IAU 2015 Resolution B3),
and the planets' large moons (bodies.js MOON_BODIES, typed from memory: this
check is how they become verified).
This asks Horizons for each body's physical data (OBJ_DATA, no ephemeris)
and compares the mean radius it states. Every body must be found and agree
within TOLERANCE, or the run fails: no radius reaches the map unchecked.

  PYTHONPATH=. python tools/universe/builders/solsys_radii_check.py
Standard library only (Node reads the JS file).
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote, urlencode

from tools.universe.builders import solsys_http as http
from tools.universe.builders import solsys_jpl as jpl
from tools.universe.builders.solsys_adapter import out_dir, write_json

ROOT = Path(__file__).resolve().parents[3]
BODIES_JS = ROOT / "js" / "universe" / "bodies.js"
# Relative agreement required. Published mean radii differ by a few tenths of a
# percent between solutions (Horizons quotes its own sources); a wrong digit or a
# wrong body is far larger.
TOLERANCE = 0.005
# Horizons states the mean radius in several wordings, e.g. "Vol. mean radius (km) = 6371.01+-0.02",
# "Vol. Mean Radius (km) =  2440+-1", "Mean radius (km)      = 1737.53+-0.03", "Vol. mean radius, km = 695700".
MEAN_RADIUS = re.compile(r"(?:Vol\.\s*)?[Mm]ean\s+[Rr]adius[^=\n]*=\s*([0-9][0-9,]*\.?[0-9]*)")
# For some moons it states only "Radius (km) = 235.8+-0.7" (the v165 run found no "mean radius" for Phobos,
# Deimos, Iapetus, Uranus's five and Charon), or three radii "Radius (km) = 13.0 x 11.4 x 9.1": a bare
# "Radius" (not "Equatorial", "Polar" or "Mean" radius) starting a column, then 1 or 3 numbers.
BARE_RADIUS = re.compile(r"(?:^|\s\s|\t)\s*Radius\b[^=\n]*=\s*([0-9][0-9,]*\.?[0-9]*)"
                         r"(?:\s*(?:\+-|\+/-|±)\s*[0-9.]+)?"
                         r"(?:\s*[xX×]\s*([0-9]+\.?[0-9]*)\s*[xX×]\s*([0-9]+\.?[0-9]*))?", re.M)


def parse_radius(text: str) -> dict:
    """{'km': the mean radius Horizons states (for three radii: their volumetric mean, (abc)^(1/3)),
    'axes': [a, b, c] when it states three, 'line': the line it came from, 'how': 'mean' / 'radius' / 'axes'}."""
    lines = text.splitlines()
    for ln in lines:
        m = MEAN_RADIUS.search(ln)
        if m:
            return {"km": float(m.group(1).replace(",", "")), "axes": None, "line": ln.strip()[:160], "how": "mean"}
    for ln in lines:
        m = BARE_RADIUS.search(ln)
        if m:
            first = float(m.group(1).replace(",", ""))
            if m.group(2):
                axes = sorted([first, float(m.group(2)), float(m.group(3))], reverse=True)
                return {"km": (axes[0] * axes[1] * axes[2]) ** (1 / 3), "axes": axes, "line": ln.strip()[:160], "how": "axes"}
            return {"km": first, "axes": None, "line": ln.strip()[:160], "how": "radius"}
    return {"km": None, "axes": None, "line": "", "how": None}


def radius_lines(text: str, limit: int = 40) -> list[str]:
    """What Horizons printed about the body (its physical-data block, up to `limit` non-blank lines), for the log."""
    start = text.find("Revised")
    body = text[start:] if start >= 0 else text
    body = body.split("$$SOE")[0].split("*******************************************************************************\n Ephemeris")[0]
    return [ln.rstrip() for ln in body.splitlines() if ln.strip()][:limit]


def app_bodies() -> list[dict]:
    # BODIES, then the moons (MOON_BODIES: each with its parent, its three radii shapeKm and synchronous: true).
    script = ("import(process.argv[1]).then((m) => process.stdout.write(JSON.stringify([...m.BODIES, ...(m.MOON_BODIES ?? [])])))")
    done = subprocess.run(["node", "-e", script, BODIES_JS.as_uri()], capture_output=True, text=True, timeout=60)
    if done.returncode != 0:
        raise SystemExit(f"node could not read {BODIES_JS}: {done.stderr[-600:]}")
    return json.loads(done.stdout)


def horizons_radius(horizons_id: str) -> tuple[dict, str]:
    params = {"format": "text", "COMMAND": f"'{horizons_id}'", "OBJ_DATA": "'YES'", "MAKE_EPHEM": "'NO'"}
    url = jpl.HORIZONS_ENDPOINT + "?" + urlencode(params, quote_via=quote)
    text = http.fetch(url, f"horizons-objdata-{horizons_id}", max_age_hours=24 * 30).decode("utf-8", "replace")
    return parse_radius(text), text


def compare(body: dict, found: dict) -> bool:
    """The app's mean radius within TOLERANCE of Horizons' (for three radii, of their volumetric mean).

    The three radii themselves are not held to Horizons': the app draws pck00011's (IAU 2015), which
    solsys_poles_check.py compares one by one, and Horizons may quote a newer solution (Phobos: Horizons
    "13.1 x11.1 x9.3", pck00011 13.0 x 11.4 x 9.1; run 47551792829). axes_note() lists a difference.
    """
    return found["km"] is not None and abs(body["radiusKm"] / found["km"] - 1) <= TOLERANCE


def axes_note(body: dict, found: dict) -> str:
    """'' or how the app's three radii compare with the ones Horizons states (information, not a failure)."""
    if not found["axes"] or not body.get("shapeKm"):
        return ""
    if all(abs(mine / theirs - 1) <= TOLERANCE for mine, theirs in zip(body["shapeKm"], found["axes"])):
        return "  axes agree"
    return f"  INFO axes: Horizons {found['axes']}, app {body['shapeKm']} (pck00011's, checked by solsys_poles_check.py)"


def main() -> int:
    rows, failures = [], []
    for body in app_bodies():
        found, text = horizons_radius(body["horizonsId"])
        ok = compare(body, found)
        km = found["km"]
        rows.append({"id": body["id"], "app_km": body["radiusKm"], "horizons_km": km, "horizons_axes": found["axes"],
                     "how": found["how"], "ok": ok, "horizons_line": found["line"]})
        shown = "not found" if km is None else f"{km:.2f}" if found["axes"] else f"{km:g}"
        print(f"  {'ok  ' if ok else 'FAIL'} {body['name']:<9} app {body['radiusKm']:>10,.4f} km  Horizons "
              f"{shown:>10}  [{found['line']}]" + axes_note(body, found))
        if km is None:
            # What Horizons printed instead, so that the next reading of the log needs no further run.
            for ln in radius_lines(text):
                print(f"         | {ln}")
        if not ok:
            failures.append(body["id"])
    write_json(out_dir() / "solsys_radii_check.json", {"tolerance": TOLERANCE, "bodies": rows})
    if failures:
        print(f"FAILED: {', '.join(failures)}")
        return 1
    print(f"all {len(rows)} radii agree with Horizons within {TOLERANCE:.1%}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
