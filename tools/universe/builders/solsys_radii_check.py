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


def app_bodies() -> list[dict]:
    # BODIES, then the moons (MOON_BODIES: each with its parent, its three radii shapeKm and synchronous: true).
    script = ("import(process.argv[1]).then((m) => process.stdout.write(JSON.stringify([...m.BODIES, ...(m.MOON_BODIES ?? [])])))")
    done = subprocess.run(["node", "-e", script, BODIES_JS.as_uri()], capture_output=True, text=True, timeout=60)
    if done.returncode != 0:
        raise SystemExit(f"node could not read {BODIES_JS}: {done.stderr[-600:]}")
    return json.loads(done.stdout)


def horizons_radius(horizons_id: str) -> tuple[float | None, str]:
    params = {"format": "text", "COMMAND": f"'{horizons_id}'", "OBJ_DATA": "'YES'", "MAKE_EPHEM": "'NO'"}
    url = jpl.HORIZONS_ENDPOINT + "?" + urlencode(params, quote_via=quote)
    text = http.fetch(url, f"horizons-objdata-{horizons_id}", max_age_hours=24 * 30).decode("utf-8", "replace")
    m = MEAN_RADIUS.search(text)
    line = next((ln.strip() for ln in text.splitlines() if MEAN_RADIUS.search(ln)), "")
    return (float(m.group(1).replace(",", "")) if m else None), line[:160]


def main() -> int:
    rows, failures = [], []
    for body in app_bodies():
        found, line = horizons_radius(body["horizonsId"])
        ok = found is not None and abs(body["radiusKm"] / found - 1) <= TOLERANCE
        rows.append({"id": body["id"], "app_km": body["radiusKm"], "horizons_km": found, "ok": ok, "horizons_line": line})
        print(f"  {'ok  ' if ok else 'FAIL'} {body['name']:<9} app {body['radiusKm']:>10,.4f} km  Horizons "
              f"{found if found is not None else 'not found':>10}  [{line}]")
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
