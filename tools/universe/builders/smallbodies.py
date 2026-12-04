#!/usr/bin/env python3
"""Build `smallbodies.bin`: orbital elements of asteroids and trans-Neptunian objects.

Source: NASA/JPL Small-Body Database (elements) and JPL Horizons (elements of
showcase bodies at the common epoch, and the truth the accuracy is measured
against). DATA-DESIGN.md 2.2 and A7, CONTRACT-UPDATES.md U7.

Stages, each reported in the log:
  1. fetch     bulk SBDB queries (cached), one lookup per showcase body missing from them
  2. select    drop rows that are not closed orbits or lack an element; de-duplicate
  3. epoch     bring every body to one common osculation epoch
  4. classify  A7 classes; curated showcase bodies become class 8 and are named in the header
  5. quantise  to the SBF1 codes; measure the positional error the codes cost, per class
  6. verify    propagate the quantised elements and compare with Horizons at dates up to
               a century from the epoch (the app's honest "how accurate is this" numbers)
  7. validate  counts, known objects, round trip; any failure stops the build
  8. write     smallbodies.bin, smallbodies_accuracy.json, the manifest fragment

Run:  PYTHONPATH=. python tools/universe/builders/smallbodies.py [--sample]
Standard library only (this builder also belongs to the monthly refresh).
"""
from __future__ import annotations

import argparse
import math
import statistics
import struct
import sys
import time
from collections import Counter
from dataclasses import dataclass, field

from tools.universe.builders import solsys_adapter as adapter
from tools.universe.builders import solsys_classify as classes
from tools.universe.builders import solsys_jpl as jpl
from tools.universe.builders import solsys_kepler as kepler
from tools.universe.builders.solsys_http import fetch

AU_KM = 149_597_870.7  # IAU 2012 Resolution B2, exact

# How long a cached SBDB or Horizons answer may be reused. SBDB orbits are
# updated daily; a day-old answer is as good for a map.
API_CACHE_HOURS = 24.0


@dataclass(frozen=True)
class BulkQuery:
    """One SBDB bulk selection (DATA-DESIGN.md 2.2 'Processing')."""
    label: str
    kind: str
    orbit_class: str | None
    group: str | None
    constraints: tuple[str, ...]
    expected_rows: tuple[int, int]      # plausible range of the full query
    why: str


# The design's two queries, plus near-Earth objects to a fainter limit: at
# H < 15 only a few dozen near-Earth objects qualify, too few to show the
# population the map names. H < 17.75 is the conventional "larger than about
# 1 km" limit of NASA's near-Earth-object survey goal (Spaceguard), a set
# that is more than 95% discovered and has well-determined orbits.
BULK_QUERIES = (
    BulkQuery("asteroids H<15", "a", None, None, ("H|LT|15",), (75_000, 100_000),
              "DATA-DESIGN.md 2.2: the brighter asteroids of every class"),
    BulkQuery("trans-Neptunian objects", "a", "TNO", None, (), (6_000, 12_000),
              "DATA-DESIGN.md 2.2: every trans-Neptunian object"),
    BulkQuery("near-Earth asteroids H<17.75", "a", None, "neo", ("H|LT|17.75",), (600, 1_500),
              "added: near-Earth asteroids of roughly 1 km and larger (868 matched in run 47071443620)"),
)
SAMPLE_ROWS_PER_QUERY = 400


@dataclass(frozen=True)
class Showcase:
    """A body the map names. `pdes` is SBDB's primary designation."""
    pdes: str
    name: str
    horizons: str        # Horizons COMMAND selecting the same body
    why: str


def _numbered(number: int, name: str, why: str) -> Showcase:
    return Showcase(str(number), name, f"{number};", why)


def _comet(pdes: str, name: str, why: str) -> Showcase:
    # CAP: the apparition solution closest to (not after) today; NOFRAG: the
    # nucleus, not a fragment.
    return Showcase(pdes, name, f"DES={pdes};CAP;NOFRAG", why)


SHOWCASE = (
    _numbered(1, "Ceres", "dwarf planet; largest body of the asteroid belt (Dawn, 2015-18)"),
    _numbered(4, "Vesta", "second most massive asteroid (Dawn, 2011-12)"),
    _numbered(2, "Pallas", "third largest asteroid, on a steeply tilted orbit"),
    _numbered(10, "Hygiea", "fourth largest asteroid"),
    _numbered(16, "Psyche", "metal-rich asteroid; target of NASA's Psyche mission"),
    _numbered(433, "Eros", "first asteroid orbited and landed on (NEAR Shoemaker, 2000-01)"),
    _numbered(25143, "Itokawa", "first asteroid sample return (Hayabusa, 2010)"),
    _numbered(162173, "Ryugu", "sampled by Hayabusa2 (returned 2020)"),
    _numbered(101955, "Bennu", "sampled by OSIRIS-REx (returned 2023)"),
    _numbered(99942, "Apophis", "passes 32,000 km above Earth on 13 April 2029"),
    _numbered(65803, "Didymos", "its moon Dimorphos was deflected by DART (2022)"),
    _numbered(624, "Hektor", "largest Jupiter trojan"),
    _numbered(153, "Hilda", "namesake of the Hilda group"),
    _numbered(2060, "Chiron", "first Centaur discovered (1977)"),
    _numbered(10199, "Chariklo", "largest Centaur; first small body found to have rings"),
    # Horizons files Pluto under the planets: 9 is the Pluto system barycentre.
    Showcase("134340", "Pluto", "9", "dwarf planet (New Horizons, 2015)"),
    _numbered(136199, "Eris", "most massive known dwarf planet"),
    _numbered(136108, "Haumea", "fast-spinning, ringed dwarf planet"),
    _numbered(136472, "Makemake", "dwarf planet of the classical Kuiper belt"),
    _numbered(225088, "Gonggong", "dwarf-planet candidate of the scattered disc"),
    _numbered(50000, "Quaoar", "ringed classical Kuiper belt object"),
    _numbered(90482, "Orcus", "plutino with a large moon, Vanth"),
    _numbered(90377, "Sedna", "detached object; perihelion 76 AU, far beyond the Kuiper belt"),
    _numbered(486958, "Arrokoth", "most distant body visited (New Horizons, 2019)"),
    _numbered(15760, "Albion", "first Kuiper belt object found after Pluto (1992 QB1)"),
    _comet("1P", "Halley", "the famous periodic comet; next perihelion 2061"),
    _comet("67P", "Churyumov-Gerasimenko", "comet orbited and landed on by Rosetta (2014-16)"),
)

# Offsets from the epoch at which two-body propagation is compared with
# Horizons, in Julian years (365.25 days) either side.
VERIFY_OFFSETS_YEARS = (0.0, 30.0 / 365.25, 1.0, 2.0, 5.0, 10.0, 25.0, 50.0, 100.0)
SAMPLE_VERIFY_OFFSETS_YEARS = (0.0, 1.0, 10.0)
SAMPLE_VERIFY_BODIES = ("1", "433", "134340", "90377")

# Validation bounds (full build).
CERES_A_RANGE_AU = (2.76, 2.77)            # DATA-DESIGN.md 2.2 and section 9
TOTAL_ROWS_RANGE = (82_000, 115_000)       # design estimate 93,500, plus the near-Earth set
# Smallest plausible population per dynamical class in a full build: a
# shortfall means a query or the classifier broke.
MIN_CLASS_COUNT = {
    classes.MAIN_BELT: 60_000, classes.NEO: 500, classes.JUPITER_TROJAN: 3_000,
    classes.HILDA: 500, classes.CENTAUR: 100, classes.CLASSICAL_KBO: 1_500,
    classes.RESONANT_TNO: 800, classes.SCATTERED_DETACHED: 800,
}
# At the epoch itself the quantised elements must reproduce Horizons to this
# fraction of the heliocentric distance (0.11 deg). A wrong frame, epoch or
# angle convention misses it by orders of magnitude; quantisation, including
# its amplification at Sedna's perihelion, does not come near it.
EPOCH_AGREEMENT_FRACTION = 0.002
MIN_VERIFIED_FRACTION = 0.8


class BuildError(RuntimeError):
    """A validation failed; nothing is written."""


@dataclass
class Body:
    pdes: str
    name: str | None
    spkid: int
    a: float
    e: float
    i: float
    om: float
    w: float
    ma: float
    epoch: float
    h: float | None
    sbdb_class: str | None
    condition_code: str | None
    dyn_class: int = -1
    showcase: Showcase | None = None
    elements_from: str = "SBDB"
    notes: list[str] = field(default_factory=list)

    @property
    def file_class(self) -> int:
        return classes.SHOWCASE if self.showcase else self.dyn_class

    @property
    def elements(self) -> kepler.Elements:
        return kepler.Elements(self.a, self.e, self.i, self.om, self.w, self.ma)


# ---------------------------------------------------------------- 2 select --

def body_from_row(row: dict) -> Body | str:
    """A Body, or the reason this row cannot be one."""
    try:
        values = {key: float(row[key]) for key in ("a", "e", "i", "om", "w", "ma", "epoch")}
    except (TypeError, ValueError, KeyError):
        return "missing or non-numeric element"
    if not all(math.isfinite(v) for v in values.values()):
        return "non-finite element"
    if not 0.0 <= values["e"] <= adapter.MAX_ECCENTRICITY or values["a"] <= 0.0:
        return "not a closed orbit (e >= 1)"
    if not 0.0 <= values["i"] <= 180.0:
        return "inclination out of range"
    try:
        h_mag = float(row["H"]) if row.get("H") not in (None, "") else None
        spkid = int(row["spkid"])
    except (TypeError, ValueError):
        return "bad H or SPK-ID"
    name = (row.get("name") or "").strip() or None
    code = row.get("condition_code")
    return Body(pdes=str(row.get("pdes") or "").strip(), name=name, spkid=spkid, h=h_mag,
                sbdb_class=row.get("class"), condition_code=None if code is None else str(code),
                **values)


def select(rows: list[dict]) -> tuple[dict[int, Body], dict[str, list[str]]]:
    """Unique usable bodies keyed by SPK-ID, and the designations dropped, by reason."""
    bodies: dict[int, Body] = {}
    dropped: dict[str, list[str]] = {}
    for row in rows:
        made = body_from_row(row)
        if isinstance(made, str):
            dropped.setdefault(made, []).append(str(row.get("pdes")))
        elif made.spkid in bodies:
            dropped.setdefault("duplicate across queries", []).append(made.pdes)
        else:
            bodies[made.spkid] = made
    return bodies, dropped


def describe_dropped(dropped: dict[str, list[str]]) -> str:
    """One log line: counts per reason, with the designations of rare reasons."""
    parts = []
    for reason, designations in sorted(dropped.items()):
        shown = f" ({', '.join(designations)})" if len(designations) <= 6 else ""
        parts.append(f"{reason}: {len(designations)}{shown}")
    return "; ".join(parts) or "none"


# ----------------------------------------------------------------- 3 epoch --

def common_epoch(bodies: list[Body]) -> float:
    """The osculation epoch most bodies share (SBDB's current standard epoch)."""
    return Counter(body.epoch for body in bodies).most_common(1)[0][0]


def bring_to_epoch(body: Body, epoch: float) -> None:
    """Advance the mean anomaly by two-body motion to the common epoch.

    The other elements are kept: they are osculating at the body's own epoch,
    so this is exact only for unperturbed motion. Showcase bodies are instead
    given Horizons' integrated elements at the common epoch (see `resolve_showcase`).
    """
    if body.epoch != epoch:
        body.ma = kepler.advance_mean_anomaly(body.ma, body.a, epoch - body.epoch)
        body.notes.append(f"mean anomaly advanced {epoch - body.epoch:+.0f} d to the common epoch")
        body.epoch = epoch


# -------------------------------------------------------------- 4 classify --

def resolve_showcase(bodies: dict[int, Body], epoch: float, log) -> list[Body]:
    """Tag the curated bodies, fetching any the bulk queries did not return."""
    by_pdes = {body.pdes: body for body in bodies.values()}
    resolved = []
    for entry in SHOWCASE:
        body = by_pdes.get(entry.pdes)
        if body is None:
            payload = fetch(jpl.sbdb_lookup_url(entry.pdes), f"sbdb-lookup-{entry.pdes}", API_CACHE_HOURS)
            made = body_from_row(jpl.parse_sbdb_lookup(payload))
            if isinstance(made, str):
                raise BuildError(f"showcase body {entry.name} ({entry.pdes}): {made}")
            body = made
            bodies[body.spkid] = body
        if entry.name.lower() not in (body.name or "").lower():
            raise BuildError(f"showcase designation {entry.pdes} is {body.name!r} in SBDB, "
                             f"expected {entry.name!r}")
        if body.epoch != epoch:
            # Elements osculating at another date: take Horizons' numerically
            # integrated elements at the common epoch rather than assume
            # unperturbed motion over the gap (decades, for a comet).
            text = fetch(jpl.horizons_elements_url(entry.horizons, [epoch]),
                         f"horizons-elements-{entry.pdes}", API_CACHE_HOURS,
                         accept=jpl.horizons_has_table).decode("utf-8", "replace")
            el = jpl.parse_horizons_elements(text)[0]
            if not 0.0 <= el["e"] <= adapter.MAX_ECCENTRICITY:
                raise BuildError(f"showcase body {entry.name}: not a closed orbit at the epoch")
            gap = epoch - body.epoch
            body.a, body.e, body.i, body.om, body.w, body.ma = (el[k] for k in ("a", "e", "i", "om", "w", "ma"))
            body.epoch = epoch
            body.elements_from = "Horizons"
            log(f"    {entry.name}: SBDB epoch was {gap:+.0f} d from the common epoch; "
                "elements taken from Horizons at the common epoch")
        body.showcase = entry
        resolved.append(body)
    return resolved


def classify_all(bodies: list[Body]) -> None:
    for body in bodies:
        body.dyn_class = classes.classify(body.a, body.e, body.i, body.sbdb_class)


def orbit_quality(ordered: list[Body], off_epoch_gaps: dict[int, float]) -> dict:
    """Per dynamical class: SBDB condition codes, and how many bodies were advanced to the epoch.

    The condition code (0 best, 9 worst) is SBDB's measure of how well an
    orbit is determined; a code-9 orbit can place a body many degrees from
    where it really is. Bodies whose SBDB elements osculate at another date
    had their mean anomaly advanced by two-body motion (`bring_to_epoch`),
    which adds the two-body error of that gap to everything the file shows.
    """
    out: dict[str, dict] = {}
    for cls in sorted(set(b.dyn_class for b in ordered)):
        members = [b for b in ordered if b.dyn_class == cls]
        codes = Counter(b.condition_code if b.condition_code is not None else "none" for b in members)
        gaps = sorted(off_epoch_gaps[b.spkid] for b in members if b.spkid in off_epoch_gaps and not b.showcase)
        out[classes.CLASS_NAMES[cls]] = {
            "condition_codes": dict(sorted(codes.items())),
            "advanced_to_epoch": len(gaps),
            "median_gap_days": round(statistics.median(gaps)) if gaps else 0,
            "max_gap_days": round(gaps[-1]) if gaps else 0,
        }
    return out


def file_order(bodies: list[Body]) -> list[Body]:
    """A5 ordering: by class, then by H (brightest first; unknown H last)."""
    return sorted(bodies, key=lambda b: (b.file_class, b.h if b.h is not None else math.inf, b.spkid))


# -------------------------------------------------------------- 5 quantise --

def quantise(body: Body) -> tuple:
    return adapter.quantise_body(body.a, body.e, body.i, body.om, body.w, body.ma, body.h, body.file_class)


def decoded_elements(record: tuple) -> kepler.Elements:
    return kepler.Elements(*adapter.dequantise_body(record)[:6])


def _percentile(sorted_values: list[float], fraction: float) -> float:
    return sorted_values[min(len(sorted_values) - 1, int(fraction * len(sorted_values)))]


def quantisation_error(ordered: list[Body], records: list[tuple]) -> dict:
    """Positional error caused by quantisation alone, per dynamical class.

    Measured at the epoch for every body: full-precision elements against the
    codes a reader of the file decodes, both through the same Kepler solution.
    Given in km and as the angle the error subtends at the Sun, which is what
    decides whether it can be seen on the map; the worst body is named.
    """
    per_class: dict[int, list[tuple[float, float, Body]]] = {}
    for body, record in zip(ordered, records):
        exact = kepler.position(body.elements)
        miss = kepler.separation(exact, kepler.position(decoded_elements(record)))
        per_class.setdefault(body.dyn_class, []).append(
            (miss * AU_KM, math.degrees(miss / math.hypot(*exact)), body))
    out = {}
    for cls, errors in sorted(per_class.items()):
        km = sorted(e[0] for e in errors)
        deg = sorted(e[1] for e in errors)
        worst = max(errors, key=lambda e: e[0])[2]
        out[classes.CLASS_NAMES[cls]] = {
            "bodies": len(errors),
            "median_km": round(statistics.median(km)),
            "p95_km": round(_percentile(km, 0.95)),
            "max_km": round(km[-1]),
            "median_deg": round(statistics.median(deg), 5),
            "p95_deg": round(_percentile(deg, 0.95), 5),
            "max_deg": round(deg[-1], 5),
            "worst_body": f"{worst.pdes} {worst.name or ''} (a {worst.a:.1f} AU, e {worst.e:.4f})".replace(" ()", ""),
        }
    return out


# ---------------------------------------------------------------- 6 verify --

def verify_against_horizons(showcase: list[Body], records_by_spkid: dict[int, tuple], epoch: float,
                            offsets_years: tuple[float, ...], only: tuple[str, ...] | None, log) -> list[dict]:
    """Error of two-body propagation, per body and date.

    `error_au` is what the app shows: the quantised elements of the file.
    `exact_error_au` propagates the full-precision elements instead, so the
    two together separate what the format costs from what the two-body
    approximation costs; at the epoch it checks frame, epoch and angle
    conventions against Horizons with quantisation out of the way.
    """
    offsets_days = sorted({sign * years * 365.25 for years in offsets_years for sign in (-1.0, 1.0)})
    results = []
    for body in showcase:
        if only and body.pdes not in only:
            continue
        el = decoded_elements(records_by_spkid[body.spkid])
        exact = body.elements
        url = jpl.horizons_vectors_url(body.showcase.horizons, [epoch + d for d in offsets_days],
                                       center=jpl.CENTER_SUN, ref_plane="ECLIPTIC")
        try:
            text = fetch(url, f"horizons-verify-{body.pdes}", API_CACHE_HOURS,
                         accept=jpl.horizons_has_table).decode("utf-8", "replace")
            truth = jpl.parse_horizons_vectors(text)
        except (jpl.JplFormatError, RuntimeError) as err:
            log(f"    {body.name}: Horizons comparison unavailable ({str(err)[:160]})")
            continue
        by_years: dict[float, dict] = {}
        for jd, pos, _vel in truth:
            dt = jd - epoch
            mine = kepler.position(el, dt)
            years = round(abs(dt) / 365.25, 3)
            miss_au = kepler.separation(mine, pos)
            exact_miss_au = kepler.separation(kepler.position(exact, dt), pos)
            slot = by_years.setdefault(years, {"error_au": 0.0, "angle_deg": 0.0, "exact_error_au": 0.0})
            slot["exact_error_au"] = max(slot["exact_error_au"], exact_miss_au)
            if miss_au >= slot["error_au"]:
                slot["error_au"] = miss_au
                slot["angle_deg"] = kepler.angle_between_deg(mine, pos)
                slot["distance_au"] = math.hypot(*pos)
        results.append({"name": body.name, "designation": body.pdes,
                        "class": classes.CLASS_NAMES[body.dyn_class],
                        "elements_from": body.elements_from, "by_years": by_years})
    return results


def accuracy_by_class(verified: list[dict]) -> dict:
    """Worst measured error per dynamical class at each time offset."""
    table: dict[str, dict[str, dict]] = {}
    for result in verified:
        slots = table.setdefault(result["class"], {})
        for years, m in result["by_years"].items():
            key = f"{years:g}"
            worst = slots.setdefault(key, {"max_error_au": 0.0, "max_angle_deg": 0.0,
                                           "max_exact_error_au": 0.0, "bodies": []})
            worst["max_error_au"] = max(worst["max_error_au"], round(m["error_au"], 6))
            worst["max_angle_deg"] = max(worst["max_angle_deg"], round(m["angle_deg"], 5))
            worst["max_exact_error_au"] = max(worst["max_exact_error_au"], round(m["exact_error_au"], 6))
            worst["bodies"].append(result["name"])
    return table


# -------------------------------------------------------------- 7 validate --

def validate(ordered: list[Body], records: list[tuple], blob: bytes, verified: list[dict],
             showcase_count: int, sample: bool) -> list[str]:
    """Every check the build must pass; returns the lines to log, raises on failure."""
    passed = []

    def check(ok: bool, message: str) -> None:
        if not ok:
            raise BuildError("validation failed: " + message)
        passed.append("ok  " + message)

    header, decoded = adapter.decode_sbf(blob)
    check(decoded == [_as_stored(r) for r in records], "file decodes to exactly the records written")
    check(header["count"] == len(ordered), f"header count {header['count']} matches {len(ordered)} bodies")
    check(all(math.isfinite(r[0]) and r[0] > 0.0 for r in decoded), "every semi-major axis is finite and positive")
    check([b.file_class for b in ordered] == sorted(b.file_class for b in ordered), "bodies are ordered by class")

    by_pdes = {b.pdes: b for b in ordered}
    ceres = by_pdes.get("1")
    check(ceres is not None and CERES_A_RANGE_AU[0] <= ceres.a <= CERES_A_RANGE_AU[1],
          f"Ceres a = {ceres.a if ceres else None} AU within {CERES_A_RANGE_AU}")
    pluto = by_pdes.get("134340")
    check(pluto is not None and pluto.dyn_class == classes.RESONANT_TNO and 39.0 < pluto.a < 40.0,
          f"Pluto present among the resonant trans-Neptunian objects (a = {pluto.a if pluto else None} AU)")
    names = header.get("named", [])
    check(len(names) == showcase_count and all(ordered[n["index"]].showcase.name == n["name"] for n in names),
          f"all {showcase_count} showcase bodies are named in the header at their own index")

    attempted = len(SAMPLE_VERIFY_BODIES) if sample else showcase_count
    check(len(verified) >= MIN_VERIFIED_FRACTION * attempted,
          f"Horizons comparison obtained for {len(verified)} of {attempted} bodies")
    for result in verified:
        at_epoch = result["by_years"].get(0.0)
        if at_epoch:
            limit = EPOCH_AGREEMENT_FRACTION * at_epoch["distance_au"]
            check(at_epoch["error_au"] <= limit,
                  f"{result['name']} at the epoch: {at_epoch['error_au']:.2e} AU from Horizons (limit {limit:.1e})")

    if not sample:
        check(TOTAL_ROWS_RANGE[0] <= len(ordered) <= TOTAL_ROWS_RANGE[1],
              f"total {len(ordered)} bodies within {TOTAL_ROWS_RANGE}")
        counts = Counter(b.dyn_class for b in ordered)
        for cls, minimum in MIN_CLASS_COUNT.items():
            check(counts[cls] >= minimum, f"{classes.CLASS_NAMES[cls]}: {counts[cls]} bodies (at least {minimum})")
    return passed


def _as_stored(record: tuple) -> tuple:
    """A record as it reads back: the semi-major axis rounded to float32."""
    return (struct.unpack("<f", struct.pack("<f", record[0]))[0], *record[1:])


# ----------------------------------------------------------------- 8 write --

CREDITS = {
    "jpl_sbdb": {
        "short": "NASA/JPL Small-Body Database",
        "text": "Small-body orbits: NASA/JPL Small-Body Database (Solar System Dynamics Group, "
                "Jet Propulsion Laboratory, California Institute of Technology).",
        "url": "https://ssd.jpl.nasa.gov/tools/sbdb_query.html",
        "license": "U.S. Government work (NASA/JPL-Caltech); no copyright restriction, credit requested",
    },
    "jpl_horizons": {
        "short": "JPL Horizons",
        "text": "Giorgini, J. D. and the JPL Solar System Dynamics Group, NASA/JPL Horizons On-Line "
                "Ephemeris System, https://ssd.jpl.nasa.gov/horizons/.",
        "url": "https://ssd.jpl.nasa.gov/horizons/",
        "license": "U.S. Government work (NASA/JPL-Caltech); no copyright restriction, credit requested",
    },
}
ACCURACY = ("Computed from each body's measured orbit; good to a fraction of a degree near the date of the orbit, "
            "less for bodies whose orbit is poorly known or that pass close to a planet.")
LICENSE = "U.S. Government work (NASA/JPL-Caltech); no copyright restriction, credit requested"


# Said in the header AND the manifest entry (decision of the project manager:
# approximate classes are acceptable only if both say so).
CLASS_NOTE = ("APPROXIMATE: Hilda, classical Kuiper belt, resonant and scattered/detached are assigned "
              "from osculating elements (boxes and semi-major-axis windows), not from orbit integration "
              "and libration of resonant angles; bodies near a boundary may be mislabelled. The other "
              "classes are JPL's own orbit classes.")


def selection_text() -> str:
    return "; ".join(f"{q.label}: {q.why}" for q in BULK_QUERIES)


def build_header(ordered: list[Body], epoch: float, retrieved: str, quant: dict, accuracy: dict,
                 quality: dict) -> dict:
    """The SBF1 header (FORMATS.md 3, tools/universe/sbf.py): the defined fields
    with their defined shapes, and this builder's notes as top-level extras
    (nested objects may hold only their defined fields, U2)."""
    from tools.universe import sbf
    counts = Counter(b.file_class for b in ordered)
    named = [{"index": index, "name": body.showcase.name} for index, body in enumerate(ordered) if body.showcase]
    named_details = [{"index": index, "designation": body.pdes, "dynamical_class": classes.CLASS_NAMES[body.dyn_class],
                      "why": body.showcase.why} for index, body in enumerate(ordered) if body.showcase]
    return {
        "layer": "smallbodies",
        "count": len(ordered),
        "epoch_tdb_jd": epoch,
        "unit": "AU",
        "frame": adapter.SBF_FRAME,
        "origin": "heliocentre",
        "classes": [{"id": i, "key": key, "count": counts[i]} for i, key in enumerate(sbf.CLASSES)],
        "named": named,
        "simulated": False,
        "source": f"NASA/JPL Small-Body Database Query API, retrieved {retrieved}; "
                  "showcase bodies osculating at another epoch from JPL Horizons",
        "license": LICENSE,
        "credit_ids": ["jpl_sbdb", "jpl_horizons"],
        "build": adapter.build_id(),
        "frame_note": "J2000 ecliptic, IAU 1976 obliquity 84381.448 arcsec (JPL's)",
        "time_scale": "TDB",
        "class_names": {str(c): name for c, name in sorted(classes.CLASS_NAMES.items())},
        "approximate_classes": sorted(sbf.CLASSES[c] for c in classes.APPROXIMATE_CLASSES),
        "class_note": CLASS_NOTE,
        "named_details": named_details,
        "selection": selection_text(),
        "mean_motion": "n [deg/day] = 0.9856076686 / a^1.5 (a in AU)",
        "orbit_quality": quality,
        "quantisation_error": quant,
        "two_body_error": accuracy,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--sample", action="store_true",
                        help=f"first {SAMPLE_ROWS_PER_QUERY} rows per query and a short Horizons comparison")
    args = parser.parse_args(argv)
    log = print
    started = time.monotonic()

    def lap(label: str) -> None:
        log(f"  [{time.monotonic() - started:6.1f} s] {label}")

    log(f"smallbodies: {'SAMPLE' if args.sample else 'FULL'} build")
    log("1. fetch")
    rows: list[dict] = []
    for query in BULK_QUERIES:
        url = jpl.sbdb_query_url(kind=query.kind, orbit_class=query.orbit_class, group=query.group,
                                 constraints=list(query.constraints),
                                 limit=SAMPLE_ROWS_PER_QUERY if args.sample else None)
        payload = fetch(url, "sbdb-" + query.label, API_CACHE_HOURS)
        got, total = jpl.parse_sbdb_query(payload)
        log(f"    {query.label}: {len(got)} rows of {total} matching, {len(payload):,} bytes")
        if not query.expected_rows[0] <= total <= query.expected_rows[1]:
            raise BuildError(f"{query.label}: {total} matching bodies, expected {query.expected_rows}")
        rows.extend(got)
    lap("fetched")

    log("2. select")
    bodies, dropped = select(rows)
    log(f"    {len(rows)} rows -> {len(bodies)} unique closed orbits; dropped: {describe_dropped(dropped)}")

    log("3. epoch")
    epoch = common_epoch(list(bodies.values()))
    off_epoch = {b.spkid: abs(b.epoch - epoch) for b in bodies.values() if b.epoch != epoch}
    gaps = sorted(off_epoch.values())
    log(f"    common epoch JD {epoch} TDB; {len(off_epoch)} bodies osculate at another date"
        + (f" (median gap {statistics.median(gaps):.0f} d, largest {gaps[-1]:.0f} d)" if gaps else ""))

    log("4. classify")
    showcase = resolve_showcase(bodies, epoch, log)
    for body in bodies.values():
        bring_to_epoch(body, epoch)
    classify_all(list(bodies.values()))
    ordered = file_order(list(bodies.values()))
    quality = orbit_quality(ordered, off_epoch)
    dyn_counts = Counter(b.dyn_class for b in ordered)
    for cls in sorted(classes.CLASS_NAMES):
        if cls != classes.SHOWCASE:
            name = classes.CLASS_NAMES[cls]
            q = quality.get(name, {})
            log(f"    {name:<34} {dyn_counts[cls]:>7}   condition codes {q.get('condition_codes')}; "
                f"advanced to the epoch: {q.get('advanced_to_epoch', 0)} (median {q.get('median_gap_days', 0)} d)")
    log(f"    {'named showcase (stored as class 8)':<34} {len(showcase):>7}")
    lap("classified")

    log("5. quantise (error at the epoch: km | degrees seen from the Sun)")
    records = [quantise(body) for body in ordered]
    quant = quantisation_error(ordered, records)
    for name, q in quant.items():
        log(f"    {name:<34} median {q['median_km']:>9,} | {q['median_deg']:.5f}   95% {q['p95_km']:>9,} | "
            f"{q['p95_deg']:.5f}   max {q['max_km']:>13,} | {q['max_deg']:.5f}  worst {q['worst_body']}")
    lap("quantised")

    log("6. verify against Horizons (two-body propagation of the quantised elements)")
    records_by_spkid = {body.spkid: record for body, record in zip(ordered, records)}
    verified = verify_against_horizons(
        showcase, records_by_spkid, epoch,
        SAMPLE_VERIFY_OFFSETS_YEARS if args.sample else VERIFY_OFFSETS_YEARS,
        SAMPLE_VERIFY_BODIES if args.sample else None, log)
    for result in verified:
        cells = "  ".join(f"{years:g}y {m['error_au']:.1e}|{m['exact_error_au']:.1e}"
                          for years, m in sorted(result["by_years"].items()))
        log(f"    {result['name']:<22} {result['class']:<32} AU error, file|full precision: {cells}")
    accuracy = accuracy_by_class(verified)
    lap("verified")

    log("7. validate")
    retrieved = time.strftime("%Y-%m-%d", time.gmtime())
    blob = adapter.encode_sbf(build_header(ordered, epoch, retrieved, quant, accuracy, quality), records)
    for line in validate(ordered, records, blob, verified, len(showcase), args.sample):
        log("    " + line)

    log("8. write")
    out = adapter.out_dir()
    path = out / "smallbodies.bin"
    path.write_bytes(blob)
    adapter.write_json(out / "smallbodies_accuracy.json", {
        "epoch_jd": epoch, "retrieved": retrieved, "sample": args.sample,
        "quantisation_error": quant, "orbit_quality": quality, "two_body_error_by_class": accuracy, "bodies": verified})
    entry = adapter.manifest_entry(path, file_id="smallbodies", layer="smallbodies", fmt="sbf1",
                                   count=len(ordered), unit="AU", origin="heliocentre",
                                   license=LICENSE, credit_ids=["jpl_sbdb", "jpl_horizons"],
                                   extras={"epoch_jd": epoch, "class_note": CLASS_NOTE,
                                           "approximate_classes": sorted(classes.CLASS_NAMES[c] for c in
                                                                         classes.APPROXIMATE_CLASSES)})
    adapter.write_manifest_fragment("smallbodies", files=[entry], credits=CREDITS, accuracy={"smallbodies": ACCURACY})
    log(f"    {path.name}: {len(ordered)} bodies, {len(blob):,} bytes, sha256 {entry['sha256'][:16]}")
    lap("done")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except BuildError as err:
        print(f"BUILD FAILED: {err}", file=sys.stderr)
        sys.exit(1)
