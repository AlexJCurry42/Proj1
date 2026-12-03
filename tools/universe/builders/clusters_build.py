"""Turn merged clusters into clusters.json items, attach common names, and
check the result (DATA-DESIGN.md 2.8, CONTRACT-UPDATES.md U4 and U6).
Pure logic: no network."""

from __future__ import annotations

import json
import math
import re
from pathlib import Path

import numpy as np

from tools.universe.builders import landmarks_adapter as adapter
from tools.universe.builders.clusters_merge import Cluster
from tools.universe.builders.clusters_sources import PHOTOMETRIC, SPECTROSCOPIC

CURATED_NAMES = Path(__file__).resolve().parents[1] / "curated" / "cluster_names.json"
# Shipped z_kind: the two words of U6. A literature redshift whose method the
# catalogue does not record ships as null, never as "spectroscopic".
SHIPPED_KIND = {SPECTROSCOPIC: SPECTROSCOPIC, PHOTOMETRIC: PHOTOMETRIC}
MOST_DISTANT_LISTED = 10

# Known objects (DATA-DESIGN.md section 9: "Coma among clusters at z
# 0.022-0.024"); positions are the catalogue X-ray centres, to 10 arcmin.
KNOWN = {
    "Coma Cluster": {"z": (0.022, 0.024), "ra": 194.95, "dec": 27.98},
    "Perseus Cluster": {"z": (0.017, 0.019), "ra": 49.95, "dec": 41.51},
}
KNOWN_TOLERANCE_ARCMIN = 10.0
EXPECTED_ITEMS = (4000, 9000)    # six tables hold 8,838 rows with a redshift


def designation(name: str) -> str:
    """One spelling per designation: 'ABELL1656' and 'A1656' become 'Abell 1656',
    'ABELLS0373' becomes 'Abell S373'."""
    text = str(name).strip()
    match = re.fullmatch(r"(?:ABELL|A)\s*(S?)0*(\d+)(S?)", text, flags=re.IGNORECASE)
    if match:     # the southern ACO supplement is spelt both 'S0373' and '373S'
        south = "S" if (match.group(1) or match.group(3)) else ""
        return f"Abell {south}{match.group(2)}"
    return text


def match_key(name: str) -> str:
    return re.sub(r"[\s.\-_]", "", designation(name)).upper()


def all_names(cluster: Cluster, alt_names: dict) -> list:
    """Every designation of a merged cluster, anchor first, without repeats."""
    names = []
    for member in cluster.members:
        for name in [member.name] + alt_names.get((member.catalog, member.row), []):
            spelled = designation(name)
            if spelled and spelled not in names:
                names.append(spelled)
    return names


def load_curated_names(path: Path = CURATED_NAMES) -> list:
    return json.loads(path.read_text())["names"]


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def build_items(clusters: list, alt_names: dict, curated: list, sources: dict) -> tuple:
    """clusters.json items sorted by distance, and {common name: item} found."""
    lookup = {}
    for entry in curated:
        for alias in entry["match"]:
            lookup[match_key(alias)] = entry
    items, named = [], {}
    for cluster in clusters:
        zm = cluster.best_z()
        if zm is None:
            continue
        names = all_names(cluster, alt_names)
        common = next((lookup[match_key(n)] for n in names if match_key(n) in lookup), None)
        anchor = cluster.anchor
        # `z` is in the microwave-background frame, as the galaxy web uses, so
        # dc_Mpc = D_C(z) exactly; the catalogue's heliocentric value is kept.
        z_cmb = round(float(adapter.z_cmb_from_heliocentric(anchor.ra, anchor.dec, zm.z)), 5)
        recorded = zm.z_kind in SHIPPED_KIND
        item = {"id": "cl-" + slug(names[0]),
                "name": common["name"] if common else names[0],
                "names": names,
                "ra": round(anchor.ra, 5), "dec": round(anchor.dec, 5),
                "z": z_cmb, "z_helio": round(zm.z, 5),
                # The contract has two kinds; a literature redshift whose method
                # the catalogue does not record is given the weaker one and
                # flagged, never called spectroscopic.
                "z_kind": SHIPPED_KIND[zm.z_kind] if recorded else PHOTOMETRIC,
                "z_method_recorded": recorded,
                "z_source": zm.catalog}
        if common and "distance" in common:
            distance = common["distance"]
            dc = float(distance["dc_Mpc"])
            item["dist_method"] = distance["method"]
            item["dist_ref"] = distance["ref"]
        else:
            dc = float(adapter.comoving_distance_mpc(z_cmb))
            item["dist_method"] = "redshift (microwave-background frame)"
            item["dist_ref"] = None
        item["dc_Mpc"] = adapter.round_sig(dc, 5)
        mass = cluster.best_mass()
        item["M500_1e14Msun"] = adapter.round_sig(mass.m500, 3) if mass else None
        item["M500_ref"] = sources[mass.catalog].mass_ref if mass else None
        item["catalogs"] = cluster.catalogs
        item["xyz_Mpc"] = [round(float(v), 3)
                           for v in adapter.xyz_from_radec(anchor.ra, anchor.dec, dc)]
        if common:
            named[common["name"]] = item
        items.append(item)
    items.sort(key=lambda it: it["dc_Mpc"])
    seen = {}
    for item in items:          # ids unique: a repeated designation gets a suffix
        count = seen.get(item["id"], 0)
        seen[item["id"]] = count + 1
        if count:
            item["id"] = f"{item['id']}-{count + 1}"
    return items, named


def most_distant(items: list) -> list:
    """Ids of the most distant clusters with a spectroscopic redshift, farthest first."""
    spec = [it for it in items if it["z_kind"] == SPECTROSCOPIC]
    return [it["id"] for it in sorted(spec, key=lambda it: -it["z"])[:MOST_DISTANT_LISTED]]


def validate(items: list, named: dict, expected=EXPECTED_ITEMS) -> list:
    """Problems that must stop the build (empty list = good)."""
    problems = []
    if not expected[0] <= len(items) <= expected[1]:
        problems.append(f"{len(items)} clusters, expected {expected[0]}-{expected[1]}")
    ids = [it["id"] for it in items]
    if len(set(ids)) != len(ids):
        problems.append("cluster ids are not unique")
    for it in items:
        values = [it["ra"], it["dec"], it["z"], it["dc_Mpc"], *it["xyz_Mpc"]]
        if not all(math.isfinite(v) for v in values):
            problems.append(f"{it['id']}: non-finite value")
        elif not (0 <= it["ra"] < 360 and -90 <= it["dec"] <= 90 and 0 < it["z"] < 3):
            problems.append(f"{it['id']}: coordinate or redshift out of range")
        elif abs(np.linalg.norm(it["xyz_Mpc"]) - it["dc_Mpc"]) > 0.01 * it["dc_Mpc"] + 0.01:
            problems.append(f"{it['id']}: |xyz| differs from dc_Mpc")
        if it["M500_1e14Msun"] is not None and not 0.005 < it["M500_1e14Msun"] < 50:
            problems.append(f"{it['id']}: M500 {it['M500_1e14Msun']} outside 0.005-50 x 1e14")
    for name, check in KNOWN.items():
        item = named.get(name)
        if item is None:
            problems.append(f"{name} not found")
            continue
        sep = float(adapter.separation_deg(item["ra"], item["dec"], check["ra"], check["dec"])) * 60
        if not check["z"][0] <= item["z_helio"] <= check["z"][1] or sep > KNOWN_TOLERANCE_ARCMIN:
            problems.append(f"{name}: z {item['z_helio']} at {sep:.1f} arcmin from the expected centre")
    return problems
