#!/usr/bin/env python3
"""How accurate is the app's own ephemeris? js/planets.js against JPL Horizons, 1900-2100.

The map's engine reuses js/planets.js (JPL's "Keplerian Elements for Approximate
Positions of the Major Planets", Standish; and, since decision 22, the
ELP-2000/82 Moon truncated by Meeus, chapter 47) for the Sun, the planets, Pluto and the Moon. This script
measures that code, unmodified, against Horizons' numerically integrated
ephemeris, and writes the numbers the report and the app's accuracy text use.

What is compared, at every date on a grid not commensurate with any orbit:
  * heliocentric position of each planet (km, and degrees as seen from the Sun);
  * geocentric direction of each planet, the Sun and the Moon (arcminutes),
    which is what a sky view shows;
  * the Moon's geocentric position (km) and distance.
js/planets.js exports only geocentric directions and distances, so heliocentric
positions are rebuilt from them exactly (float64): Earth = -(Sun as seen from
Earth), planet = planet as seen from Earth + Earth. Its "earth" row is the
Earth-Moon barycentre in JPL's table, so it is compared with Horizons body 3
(the barycentre) and, for the record, 399 (Earth's centre).

Time: the app feeds the module a JS Date, i.e. UTC, so Horizons is asked for
the same instants in UT (TIME_TYPE 'UT'), and the error includes whatever the
module's neglect of the UTC/TT difference costs, as it does on the device.

Node runs tools/universe/builders/solsys_planets_probe.mjs, which imports
js/planets.js itself. Run:
  PYTHONPATH=. python tools/universe/builders/solsys_ephemeris_check.py [--sample]
Standard library only.
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import time
from pathlib import Path

from tools.universe.builders import solsys_adapter as adapter
from tools.universe.builders import solsys_jpl as jpl
from tools.universe.builders.solsys_http import fetch

AU_KM = 149_597_870.7          # IAU 2012 Resolution B2, exact
PROBE = Path(__file__).with_name("solsys_planets_probe.mjs")
# Horizons answers for a past interval never change.
CACHE_HOURS = None

# js/planets.js key -> (Horizons heliocentric target, label, mean radius km).
# Radii (NSSDCA fact sheets, as in solsys_facts.json) say when an error is
# larger than the body itself. Planets 4-9 are system barycentres, which is
# what the approximate-elements table was fitted to.
PLANETS = {
    "mercury": ("199", "Mercury", 2439.7),
    "venus": ("299", "Venus", 6051.8),
    "mars": ("4", "Mars", 3389.5),
    "jupiter": ("5", "Jupiter", 69911.0),
    "saturn": ("6", "Saturn", 58232.0),
    "uranus": ("7", "Uranus", 25362.0),
    "neptune": ("8", "Neptune", 24622.0),
    "pluto": ("9", "Pluto", 1188.3),
}
EARTH_BARYCENTRE, EARTH_CENTRE, MOON = "3", "399", "301"
MOON_RADIUS_KM = 1737.4

SPAN = ("1900-01-01", "2100-01-01")
# Steps chosen to share no small common period with any orbit or the month.
# Horizons takes whole numbers of a unit, so the Moon's steps are in minutes.
PLANET_STEP, MOON_STEP = "37 d", "5328 m"   # 3.7 d
SAMPLE_SPAN = ("2020-01-01", "2030-01-01")
SAMPLE_PLANET_STEP, SAMPLE_MOON_STEP = "97 d", "18864 m"   # 13.1 d
# Windows of the report; the planets' table is stated valid for 1800-2050.
WINDOWS = ((1900, 1950), (1950, 2000), (2000, 2050), (2050, 2100))

# A camera that shows 60 degrees across 1,000 pixels resolves this many
# radians per pixel; an error becomes visible once the camera is closer than
# error / VISIBLE_RAD_PER_PX.
VISIBLE_RAD_PER_PX = 2.0 * math.tan(math.radians(30.0)) / 1000.0
OBLIQUITY_RAD = math.radians(adapter.OBLIQUITY_J2000_DEG)

Vec = tuple[float, float, float]


class CheckError(RuntimeError):
    """The comparison could not be made."""


# ------------------------------------------------------------- pure maths --

def unit_vector(ra_deg: float, dec_deg: float) -> Vec:
    ra, dec = math.radians(ra_deg), math.radians(dec_deg)
    return (math.cos(dec) * math.cos(ra), math.cos(dec) * math.sin(ra), math.sin(dec))


def scaled(v: Vec, k: float) -> Vec:
    return (v[0] * k, v[1] * k, v[2] * k)


def add(p: Vec, q: Vec) -> Vec:
    return (p[0] + q[0], p[1] + q[1], p[2] + q[2])


def sub(p: Vec, q: Vec) -> Vec:
    return (p[0] - q[0], p[1] - q[1], p[2] - q[2])


def angle_deg(p: Vec, q: Vec) -> float:
    dot = sum(a * b for a, b in zip(p, q))
    cross = (p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0])
    return math.degrees(math.atan2(math.hypot(*cross), dot))


def app_vectors(row: dict) -> dict[str, Vec]:
    """Geocentric and heliocentric ICRS vectors (AU) rebuilt from one probe row.

    Keys: "earth" (heliocentric), "<planet>" (heliocentric), "geo:<planet>",
    "geo:sun", "geo:moon" (geocentric; the Moon in AU too).
    """
    sun = row["sun"]
    geo_sun = scaled(unit_vector(sun["ra"], sun["dec"]), sun["distance_au"])
    earth = scaled(geo_sun, -1.0)
    out = {"earth": earth, "geo:sun": geo_sun}
    for name, p in row["planets"].items():
        geo = scaled(unit_vector(p["ra"], p["dec"]), p["distance_au"])
        out["geo:" + name] = geo
        out[name] = add(geo, earth)
    moon = row["moon"]
    out["geo:moon"] = scaled(unit_vector(moon["ra"], moon["dec"]), moon["distance_km"] / AU_KM)
    return out


def jd_to_year(jd: float) -> float:
    """Decimal Julian-calendar year, adequate for binning into windows."""
    return 2000.0 + (jd - 2_451_545.0) / 365.25


def window_of(jd: float) -> tuple[int, int] | None:
    """The report window holding a date; the last window includes its end."""
    year = jd_to_year(jd)
    for lo, hi in WINDOWS:
        if lo <= year < hi or (hi == WINDOWS[-1][1] and year == hi):
            return (lo, hi)
    return None


def summarise(samples: list[tuple[float, float]]) -> dict:
    """Max, RMS and 95th percentile of (jd, value) samples per window."""
    out = {}
    for lo, hi in WINDOWS:
        values = sorted(v for jd, v in samples if window_of(jd) == (lo, hi))
        if not values:
            continue
        out[f"{lo}-{hi}"] = {
            "n": len(values),
            "max": values[-1],
            "rms": math.sqrt(sum(v * v for v in values) / len(values)),
            "p95": values[min(len(values) - 1, int(0.95 * len(values)))],
        }
    return out


def visible_within_au(error_km: float) -> float:
    """Camera distance (AU) inside which an error of this size exceeds one pixel."""
    return error_km / AU_KM / VISIBLE_RAD_PER_PX


# ---------------------------------------------------------------- the I/O --

def horizons_table(command: str, center: str, start: str, stop: str, step: str) -> list:
    url = jpl.horizons_vectors_span_url(command, start, stop, step, center=center,
                                        ref_plane="FRAME", time_type="UT")
    text = fetch(url, f"horizons-ephcheck-{command}-{center}-{step}-{start}", CACHE_HOURS,
                 accept=jpl.horizons_has_table).decode("utf-8", "replace")
    return jpl.parse_horizons_vectors(text)


def run_probe(jds: list[float]) -> list[dict]:
    done = subprocess.run(["node", str(PROBE)], input=json.dumps(jds), capture_output=True,
                          text=True, check=False)
    if done.returncode != 0:
        raise CheckError(f"node probe failed: {done.stderr[-800:]}")
    return json.loads(done.stdout)


def compare_planets(start: str, stop: str, step: str, log) -> dict:
    earth_bary = horizons_table(EARTH_BARYCENTRE, jpl.CENTER_SUN, start, stop, step)
    jds = [jd for jd, _p, _v in earth_bary]
    truth = {"earth": {jd: p for jd, p, _v in earth_bary}}
    truth["earth_centre"] = {jd: p for jd, p, _v in horizons_table(EARTH_CENTRE, jpl.CENTER_SUN, start, stop, step)}
    for name, (command, _label, _r) in PLANETS.items():
        truth[name] = {jd: p for jd, p, _v in horizons_table(command, jpl.CENTER_SUN, start, stop, step)}
    for name, table in truth.items():
        if set(table) != set(jds):
            raise CheckError(f"Horizons dates for {name} differ from Earth's")
    rows = run_probe(jds)
    log(f"    {len(jds)} dates from {start} to {stop}; js/planets.js evaluated by Node")

    results = {}
    samples: dict[str, dict[str, list]] = {}
    for row in rows:
        jd = row["jd"]
        app = app_vectors(row)
        earth_true = truth["earth_centre"][jd]
        for name in ["earth", *PLANETS]:
            s = samples.setdefault(name, {"helio_km": [], "helio_deg": [], "geo_arcmin": []})
            app_pos, true_pos = app[name], truth[name][jd]
            s["helio_km"].append((jd, math.dist(app_pos, true_pos) * AU_KM))
            s["helio_deg"].append((jd, angle_deg(app_pos, true_pos)))
            if name != "earth":
                # What a sky view shows: the app's geocentric direction against
                # the true direction from Earth's centre.
                s["geo_arcmin"].append((jd, 60.0 * angle_deg(app["geo:" + name], sub(true_pos, earth_true))))
        s = samples.setdefault("earth_vs_centre", {"helio_km": []})
        s["helio_km"].append((jd, math.dist(app["earth"], earth_true) * AU_KM))
        s = samples.setdefault("sun", {"geo_arcmin": []})
        s["geo_arcmin"].append((jd, 60.0 * angle_deg(app["geo:sun"], scaled(earth_true, -1.0))))
    for name, by_measure in samples.items():
        results[name] = {measure: summarise(values) for measure, values in by_measure.items()}
    return results


def compare_moon(start: str, stop: str, step: str, log) -> dict:
    table = horizons_table(MOON, jpl.CENTER_EARTH, start, stop, step)
    rows = run_probe([jd for jd, _p, _v in table])
    log(f"    {len(rows)} Moon dates, step {step}")
    pos_km, dir_arcmin, dist_km = [], [], []
    for (jd, true_pos, _v), row in zip(table, rows):
        app = app_vectors(row)["geo:moon"]
        pos_km.append((jd, math.dist(app, true_pos) * AU_KM))
        dir_arcmin.append((jd, 60.0 * angle_deg(app, true_pos)))
        dist_km.append((jd, abs(math.hypot(*app) - math.hypot(*true_pos)) * AU_KM))
    return {"position_km": summarise(pos_km), "direction_arcmin": summarise(dir_arcmin),
            "distance_km": summarise(dist_km)}


def worst(summary: dict) -> float:
    return max(window["max"] for window in summary.values())


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--sample", action="store_true", help="2020-2030 on a coarse grid")
    args = parser.parse_args(argv)
    log = print
    started = time.monotonic()
    start, stop = SAMPLE_SPAN if args.sample else SPAN
    planet_step = SAMPLE_PLANET_STEP if args.sample else PLANET_STEP
    moon_step = SAMPLE_MOON_STEP if args.sample else MOON_STEP
    log(f"ephemeris check: {'SAMPLE' if args.sample else 'FULL'}, {start} to {stop}")

    log("1. planets, heliocentric and geocentric")
    planets = compare_planets(start, stop, planet_step, log)
    log("2. the Moon, geocentric")
    moon = compare_moon(start, stop, moon_step, log)

    log("3. results (max over each window; heliocentric km | as seen from the Sun, deg | from Earth, arcmin)")
    windows = list(planets["earth"]["helio_km"])
    log(f"    {'body':<10}" + "".join(f"{w:>34}" for w in windows))
    for name in ["earth", *PLANETS]:
        r = planets[name]
        cells = ""
        for w in windows:
            geo = r.get("geo_arcmin", {}).get(w, {}).get("max", float("nan"))
            cells += f"{r['helio_km'][w]['max']:>14,.0f} {r['helio_deg'][w]['max']:>8.4f} {geo:>9.2f}"
        log(f"    {name:<10}{cells}")
    log("    sun (from Earth, arcmin): " + "  ".join(f"{w} {planets['sun']['geo_arcmin'][w]['max']:.2f}" for w in windows))
    log("    table 'earth' vs Earth's centre (km): "
        + "  ".join(f"{w} {planets['earth_vs_centre']['helio_km'][w]['max']:,.0f}" for w in windows))
    for measure, unit in (("position_km", "km"), ("direction_arcmin", "arcmin"), ("distance_km", "km")):
        log(f"    moon {measure:<17}" + "  ".join(
            f"{w} max {s['max']:,.1f} rms {s['rms']:,.1f} {unit}" for w, s in moon[measure].items()))

    log("4. where the error becomes visible (1 px on a 60-degree, 1000-px view)")
    verdicts = {}
    for name in ["earth", *PLANETS]:
        err_km = worst(planets[name]["helio_km"])
        radius = PLANETS[name][2] if name in PLANETS else 6371.0
        verdicts[name] = {"worst_error_km": round(err_km), "visible_within_au": round(visible_within_au(err_km), 3),
                          "error_in_body_radii": round(err_km / radius, 1)}
        log(f"    {name:<8} worst {err_km:>13,.0f} km = {err_km / radius:8.1f} radii; "
            f"visible once the camera is within {visible_within_au(err_km):8.3f} AU")
    moon_err = worst(moon["position_km"])
    verdicts["moon"] = {"worst_error_km": round(moon_err), "visible_within_km": round(moon_err / VISIBLE_RAD_PER_PX),
                        "error_in_body_radii": round(moon_err / MOON_RADIUS_KM, 2)}
    log(f"    moon     worst {moon_err:>13,.0f} km = {moon_err / MOON_RADIUS_KM:8.2f} radii; "
        f"visible once the camera is within {moon_err / VISIBLE_RAD_PER_PX:,.0f} km")

    out = adapter.out_dir() / "ephemeris_check.json"
    adapter.write_json(out, {"span": [start, stop], "steps": {"planets": planet_step, "moon": moon_step},
                             "time_scale_of_input": "UTC (as the app), Horizons TIME_TYPE UT",
                             "frame": "ICRS equatorial (Horizons REF_PLANE FRAME)",
                             "planets": planets, "moon": moon, "visibility": verdicts,
                             "visibility_rule": "1 px = 60 deg / 1000 px; camera distance = error / that angle"})
    log(f"    wrote {out.name}")
    log(f"  [{time.monotonic() - started:6.1f} s] done")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except CheckError as err:
        print(f"CHECK FAILED: {err}", file=sys.stderr)
        sys.exit(1)
