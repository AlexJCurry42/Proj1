#!/usr/bin/env python3
"""Build `spacecraft.json`: where the deep-space probes and interstellar visitors are.

Source: JPL Horizons state vectors. Frame and units per CONTRACT-UPDATES.md U6
and U7: HELIOCENTRIC ICRS, AU and AU/day, one epoch; the app extrapolates each
body linearly from the epoch to its clock time. This builder measures what that
extrapolation costs, in the heliocentric frame the file uses and, for the
record, in the geocentric frame DATA-DESIGN.md A7 first specified.

It also places the four measured boundary crossings of the Voyagers (the
termination shock and the heliopause): the published dates come from
`solsys_facts.json`, the positions from Horizons, and the two must agree on
the heliocentric distance or the build stops.

Stages: 1 epoch, 2 states at the epoch, 3 extrapolation error, 4 boundary
crossings, 5 validate, 6 write.

Run:  PYTHONPATH=. python tools/universe/builders/spacecraft.py [--sample] [--epoch-jd JD]
Standard library only (this builder also belongs to the monthly refresh).
"""
from __future__ import annotations

import argparse
import datetime
import math
import sys
import time
from dataclasses import dataclass

from tools.universe.builders import solsys_adapter as adapter
from tools.universe.builders import solsys_facts as facts
from tools.universe.builders import solsys_jpl as jpl
from tools.universe.builders.solsys_http import FetchError, fetch

AU_KM = 149_597_870.7            # IAU 2012 Resolution B2, exact
SECONDS_PER_DAY = 86_400.0
LIGHT_SECONDS_PER_AU = AU_KM / 299_792.458
UNIX_EPOCH_JD = 2_440_587.5
API_CACHE_HOURS = 24.0
HORIZONS_EARTH = "399"
# Requested dates are sent with six decimals; a returned row within a second is that date.
JD_MATCH_TOLERANCE_DAYS = 1e-5

Vec = tuple[float, float, float]


@dataclass(frozen=True)
class Target:
    id: str
    name: str
    kind: str                # "spacecraft" or "interstellar_object"
    horizons: str            # Horizons COMMAND
    launched: str | None     # ISO date; None for natural bodies
    position_basis: str      # how far the Horizons trajectory rests on tracking


TARGETS = (
    Target("voyager-1", "Voyager 1", "spacecraft", "-31", "1977-09-05",
           "tracked: reconstructed from radio tracking, predicted ahead of the last fit"),
    Target("voyager-2", "Voyager 2", "spacecraft", "-32", "1977-08-20",
           "tracked: reconstructed from radio tracking, predicted ahead of the last fit"),
    Target("pioneer-10", "Pioneer 10", "spacecraft", "-23", "1972-03-03",
           "extrapolated: last signal received in January 2003; position is JPL's predicted trajectory"),
    Target("pioneer-11", "Pioneer 11", "spacecraft", "-24", "1973-04-06",
           "extrapolated: last contact in 1995; position is JPL's predicted trajectory"),
    Target("new-horizons", "New Horizons", "spacecraft", "-98", "2006-01-19",
           "tracked: reconstructed from radio tracking, predicted ahead of the last fit"),
    # U7: bodies on open (hyperbolic) orbits cannot be stored in SBF1 and are
    # carried here as state vectors; far from the Sun they move almost in a
    # straight line, exactly like the probes.
    Target("1i-oumuamua", "1I/ʻOumuamua", "interstellar_object", "DES=A/2017 U1;", None,
           "orbit fitted to 2017-18 observations; not observed since"),
    Target("2i-borisov", "2I/Borisov", "interstellar_object", "DES=C/2019 Q4;", None,
           "orbit fitted to 2019-20 observations"),
    Target("3i-atlas", "3I/ATLAS", "interstellar_object", "DES=C/2025 N1;", None,
           "orbit fitted to observations since its discovery in July 2025"),
)
SAMPLE_TARGET_IDS = ("voyager-1", "new-horizons", "1i-oumuamua")

# Time offsets from the epoch, in Julian years, at which linear extrapolation
# is compared with Horizons. Largest first is NOT assumed: the lists are
# shortened from the far end when a trajectory file does not reach that far.
EXTRAPOLATION_YEARS = (30.0 / 365.25, 0.5, 1.0, 2.0, 5.0, 10.0, 25.0)
SAMPLE_EXTRAPOLATION_YEARS = (30.0 / 365.25, 1.0, 5.0)

# Validation. Voyager 1 on 2026-12-01 (JD 2461375.5) was 173.0 AU from Earth
# (DATA-DESIGN.md 2.2, probe run 47040416561), which is 172.2 AU from the Sun,
# receding at 3.57 AU per year; allow a generous band around that line.
VOYAGER1_REFERENCE = (2_461_375.5, 172.2, 3.57)   # JD, AU from the Sun, AU/year
VOYAGER1_TOLERANCE_AU = 1.5
VOYAGER1_SPEED_RANGE_KM_S = (16.7, 17.1)
ESCAPING_SPEED_RANGE_KM_S = (9.0, 70.0)
# A published crossing distance and the Horizons trajectory on the published
# date must agree to this (the papers quote distances to 0.1 AU; the shock
# moved back and forth across Voyager 2 over three days).
CROSSING_TOLERANCE_AU = 0.6


class BuildError(RuntimeError):
    """A validation failed; nothing is written."""


def jd_of_date(iso_date: str) -> float:
    """Julian date of 00:00 on a calendar date (taken as TDB; the difference
    from UTC, about a minute, is far below anything this file resolves)."""
    day = datetime.date.fromisoformat(iso_date)
    return day.toordinal() + 1_721_424.5


def todays_epoch() -> float:
    """00:00 of the current UTC day as a Julian date."""
    return math.floor(time.time() / SECONDS_PER_DAY + UNIX_EPOCH_JD - 0.5) + 0.5


def norm(v: Vec) -> float:
    return math.hypot(*v)


def sub(p: Vec, q: Vec) -> Vec:
    return (p[0] - q[0], p[1] - q[1], p[2] - q[2])


def linear(position: Vec, velocity: Vec, dt_days: float) -> Vec:
    """What the app computes: position at the epoch plus velocity times time."""
    return (position[0] + velocity[0] * dt_days,
            position[1] + velocity[1] * dt_days,
            position[2] + velocity[2] * dt_days)


def states(command: str, jds: list[float], label: str) -> dict[float, tuple[Vec, Vec]]:
    """Heliocentric ICRS state vectors from Horizons at the given dates."""
    url = jpl.horizons_vectors_url(command, jds, center=jpl.CENTER_SUN, ref_plane="FRAME")
    text = fetch(url, label, API_CACHE_HOURS, accept=jpl.horizons_has_table).decode("utf-8", "replace")
    table = jpl.parse_horizons_vectors(text)
    out = {}
    for jd in jds:
        # Horizons may reorder a date list; pair rows with requests by date.
        row = min(table, key=lambda r: abs(r[0] - jd))
        if abs(row[0] - jd) > JD_MATCH_TOLERANCE_DAYS:
            raise BuildError(f"{label}: Horizons returned no row for JD {jd}")
        out[jd] = (row[1], row[2])
    return out


def reachable_states(command: str, epoch: float, years: tuple[float, ...], sign: float,
                     label: str) -> dict[float, tuple[Vec, Vec]]:
    """States at epoch + sign x years, for as many offsets as the trajectory covers.

    Horizons refuses a whole request if one date lies outside the trajectory
    file (before launch, or after the file ends), so the list is shortened
    from its far end until the request is accepted.
    """
    wanted = sorted(years)
    while wanted:
        try:
            got = states(command, [epoch + sign * y * 365.25 for y in wanted], f"{label}-{len(wanted)}")
            return {sign * y: got[epoch + sign * y * 365.25] for y in wanted}
        except (jpl.JplFormatError, FetchError):
            wanted.pop()
    return {}


def extrapolation_errors(target: Target, epoch: float, at_epoch: tuple[Vec, Vec],
                         years: tuple[float, ...], earth: dict[float, tuple[Vec, Vec]]) -> dict:
    """Error of linear extrapolation at each reachable offset, heliocentric and geocentric."""
    pos0, vel0 = at_epoch
    earth_pos0, earth_vel0 = earth[0.0]
    geo_pos0, geo_vel0 = sub(pos0, earth_pos0), sub(vel0, earth_vel0)
    out = {}
    for sign, tag in ((1.0, "fwd"), (-1.0, "back")):
        truth = reachable_states(target.horizons, epoch, years, sign, f"horizons-{target.id}-{tag}")
        for offset, (pos, _vel) in truth.items():
            dt = offset * 365.25
            entry = {"heliocentric_au": norm(sub(linear(pos0, vel0, dt), pos))}
            if offset in earth:
                geo_truth = sub(pos, earth[offset][0])
                entry["geocentric_au"] = norm(sub(linear(geo_pos0, geo_vel0, dt), geo_truth))
            out[offset] = entry
    return out


def crossing_events(target: Target, log) -> list[dict]:
    """Boundary crossings of this craft, positioned from its Horizons trajectory."""
    events = []
    for crossing in facts.boundary_crossings(target.name):
        jd = jd_of_date(crossing["date"])
        pos, _vel = states(target.horizons, [jd], f"horizons-{target.id}-{crossing['boundary']}")[jd]
        distance = norm(pos)
        published = crossing["distance_au"]
        log(f"    {target.name} {crossing['boundary']:<17} {crossing['date']}: Horizons {distance:7.2f} AU, "
            f"published {published} AU")
        if abs(distance - published) > CROSSING_TOLERANCE_AU:
            raise BuildError(f"{target.name} {crossing['boundary']}: Horizons gives {distance:.2f} AU on "
                             f"{crossing['date']}, the cited paper {published} AU")
        events.append({"id": crossing["boundary"], "date": crossing["date"],
                       "xyz_au": [round(c, 4) for c in pos], "distance_au": round(distance, 2),
                       "published_distance_au": published, "status": "measured", "ref": crossing["source"]})
    return events


def validate(items: list[dict], epoch: float) -> list[str]:
    passed = []

    def check(ok: bool, message: str) -> None:
        if not ok:
            raise BuildError("validation failed: " + message)
        passed.append("ok  " + message)

    check(all(math.isfinite(c) for item in items for c in item["xyz_au"] + item["vxyz_au_per_day"]),
          "every state vector is finite")
    for item in items:
        radial_speed = sum(p * v for p, v in zip(item["xyz_au"], item["vxyz_au_per_day"]))
        check(radial_speed > 0 and ESCAPING_SPEED_RANGE_KM_S[0] <= item["speed_km_s"] <= ESCAPING_SPEED_RANGE_KM_S[1],
              f"{item['name']} is receding from the Sun at {item['speed_km_s']:.2f} km/s")
    by_id = {item["id"]: item for item in items}
    voyager1 = by_id["voyager-1"]
    ref_jd, ref_au, rate = VOYAGER1_REFERENCE
    expected = ref_au + rate * (epoch - ref_jd) / 365.25
    check(abs(voyager1["distance_au"] - expected) <= VOYAGER1_TOLERANCE_AU,
          f"Voyager 1 is {voyager1['distance_au']:.2f} AU from the Sun (expected {expected:.1f} +/- {VOYAGER1_TOLERANCE_AU})")
    check(VOYAGER1_SPEED_RANGE_KM_S[0] <= voyager1["speed_km_s"] <= VOYAGER1_SPEED_RANGE_KM_S[1],
          f"Voyager 1 speed {voyager1['speed_km_s']:.2f} km/s within {VOYAGER1_SPEED_RANGE_KM_S}")
    craft = [item for item in items if item["kind"] == "spacecraft"]
    check(max(craft, key=lambda item: item["distance_au"])["id"] == "voyager-1",
          "Voyager 1 is the most distant spacecraft")
    return passed


CREDITS = {
    "jpl_horizons": {
        "short": "JPL Horizons",
        "text": "Giorgini, J. D. and the JPL Solar System Dynamics Group, NASA/JPL Horizons On-Line "
                "Ephemeris System, https://ssd.jpl.nasa.gov/horizons/.",
        "url": "https://ssd.jpl.nasa.gov/horizons/",
        "license": "U.S. Government work (NASA/JPL-Caltech); no copyright restriction, credit requested",
    },
}
ACCURACY = "From NASA's published trajectories, extended in a straight line from the last update."
LICENSE = "U.S. Government work (NASA/JPL-Caltech); no copyright restriction, credit requested"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--sample", action="store_true", help="three bodies and a short extrapolation test")
    parser.add_argument("--epoch-jd", type=float, default=None, help="epoch (TDB Julian date); default today 00:00")
    args = parser.parse_args(argv)
    log = print
    started = time.monotonic()
    targets = [t for t in TARGETS if not args.sample or t.id in SAMPLE_TARGET_IDS]
    years = SAMPLE_EXTRAPOLATION_YEARS if args.sample else EXTRAPOLATION_YEARS

    log(f"spacecraft: {'SAMPLE' if args.sample else 'FULL'} build")
    epoch = args.epoch_jd if args.epoch_jd is not None else todays_epoch()
    log(f"1. epoch JD {epoch} TDB")

    log("2. states at the epoch (heliocentric ICRS)")
    offsets = sorted({sign * y for y in years for sign in (-1.0, 1.0)} | {0.0})
    earth_states = states(HORIZONS_EARTH, [epoch + o * 365.25 for o in offsets], "horizons-earth")
    earth = {o: earth_states[epoch + o * 365.25] for o in offsets}
    at_epoch = {t.id: states(t.horizons, [epoch], f"horizons-{t.id}-epoch")[epoch] for t in targets}
    for t in targets:
        pos, vel = at_epoch[t.id]
        log(f"    {t.name:<16} {norm(pos):8.3f} AU from the Sun, {norm(sub(pos, earth[0.0][0])):8.3f} AU from Earth, "
            f"{norm(vel) * AU_KM / SECONDS_PER_DAY:6.2f} km/s")

    log("3. linear extrapolation error against Horizons (AU): heliocentric | geocentric")
    errors = {}
    for t in targets:
        errors[t.id] = extrapolation_errors(t, epoch, at_epoch[t.id], years, earth)
        cells = "  ".join(f"{o:+.2g}y {e['heliocentric_au']:.1e}|{e.get('geocentric_au', float('nan')):.1e}"
                          for o, e in sorted(errors[t.id].items()))
        log(f"    {t.name:<16} {cells}")

    log("4. boundary crossings")
    items = []
    for t in targets:
        pos, vel = at_epoch[t.id]
        item = {
            "id": t.id, "name": t.name, "kind": t.kind,
            "xyz_au": [round(c, 6) for c in pos],
            "vxyz_au_per_day": [round(c, 9) for c in vel],
            "distance_au": round(norm(pos), 3),
            "speed_km_s": round(norm(vel) * AU_KM / SECONDS_PER_DAY, 3),
            "light_hours": round(norm(pos) * LIGHT_SECONDS_PER_AU / 3600.0, 2),
            "ref": f"JPL Horizons, body {t.horizons}",
            "position_basis": t.position_basis,
            "linear_error_au": {f"{o:+g}": round(e["heliocentric_au"], 5) for o, e in sorted(errors[t.id].items())},
        }
        if t.launched:
            item["launched"] = t.launched
        events = crossing_events(t, log)
        if events:
            item["events"] = events
        items.append(item)

    log("5. validate")
    for line in validate(items, epoch):
        log("    " + line)

    log("6. write")
    worst = {}
    for by_offset in errors.values():
        for offset, e in by_offset.items():
            key = f"{abs(offset):g}"
            worst[key] = max(worst.get(key, 0.0), round(e["heliocentric_au"], 5))
    doc = adapter.json_layer(
        layer="spacecraft", unit="AU", frame="ICRS", origin="heliocentre",
        source=f"JPL Horizons, retrieved {time.strftime('%Y-%m-%d', time.gmtime())}",
        license=LICENSE, credit_ids=["jpl_horizons"], items=items,
        extras={"epoch_tdb_jd": epoch, "velocity_unit": "AU/day",
                "extrapolation": {
                    "method": "position = xyz_au + vxyz_au_per_day x (JD - epoch_tdb_jd)",
                    "worst_error_au_by_years_from_epoch": dict(sorted(worst.items(), key=lambda kv: float(kv[0]))),
                    "note": "measured against JPL Horizons for every item, both directions in time"}})
    out = adapter.out_dir()
    path = out / "spacecraft.json"
    adapter.write_layer_json(path, doc)
    adapter.write_json(out / "spacecraft_accuracy.json", {
        "epoch_tdb_jd": epoch, "sample": args.sample,
        "linear_extrapolation_error_au": {tid: {f"{o:+g}": e for o, e in sorted(by.items())}
                                          for tid, by in errors.items()}})
    entry = adapter.manifest_entry(path, file_id="spacecraft", layer="spacecraft", fmt="json", count=len(items),
                                   unit="AU", origin="heliocentre", license=LICENSE, credit_ids=["jpl_horizons"])
    adapter.write_manifest_fragment("spacecraft", files=[entry], credits=CREDITS, accuracy={"spacecraft": ACCURACY})
    log(f"    {path.name}: {len(items)} items, {entry['bytes']:,} bytes, sha256 {entry['sha256'][:16]}")
    log(f"  [{time.monotonic() - started:6.1f} s] done")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except BuildError as err:
        print(f"BUILD FAILED: {err}", file=sys.stderr)
        sys.exit(1)
