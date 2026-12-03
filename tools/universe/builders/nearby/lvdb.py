"""The Local Volume Database (LVDB) as items of ``localvolume.json``.

Source: Pace 2025, The Open Journal of Astrophysics 8, 142 (arXiv:2411.07424),
GitHub apace7/local_volume_database, licence CC0-1.0. The combined catalogue
``comb_all.csv`` of a pinned release is read; its distances are each object's
own distance modulus (TRGB, RR Lyrae, Cepheids, eclipsing binaries, SBF,
Tully-Fisher ...), never redshift. The few rows whose distance comes from a
velocity-field model are left out, so every item has a redshift-independent
distance.

The hand-reviewed files tools/universe/curated/localvolume_names.csv (names
people recognise, morphology, required galaxies, reviewed drops) and
localvolume_additions.csv (objects the LVDB does not list with a distance,
such as the Milky Way itself) complete it.
"""

from __future__ import annotations

import csv
import io
import math
import re
from collections import Counter
from pathlib import Path

from tools.universe.builders.nearby import adapter, curated, net

RELEASE = "v1.1.3"                        # published 2026-12-02 (DATA-DESIGN 2.5, R1-loc)
URL = f"https://github.com/apace7/local_volume_database/releases/download/{RELEASE}/comb_all.csv"
SHA256 = "3947d27f4fbe8f8fa1e03d21a7f863c7e323a996d92abc695e1f9384e716b592"
BYTES = 877_909
REPOSITORY = "https://github.com/apace7/local_volume_database"
REF = f"LVDB {RELEASE} (Pace 2025, OJAp 8, 142)"

NAMES_FILE = curated.CURATED_DIR / "localvolume_names.csv"
NAMES_COLUMNS = ("key", "name", "kind", "required", "action", "note")
ADDITIONS_FILE = curated.CURATED_DIR / "localvolume_additions.csv"
ADDITIONS_COLUMNS = ("id", "name", "kind", "ra_deg", "dec_deg", "dist_kpc", "dist_err_lo_kpc",
                     "dist_err_hi_kpc", "method", "ref_bibcode", "host_id", "MV", "note")

# The columns this module reads (verified in the v1.1.3 header).
COLUMNS = ("key", "name", "table", "host", "ra", "dec", "confirmed_real", "confirmed_galaxy",
           "confirmed_star_cluster", "distance", "distance_modulus", "distance_modulus_em",
           "distance_modulus_ep", "distance_measurement_method", "ref_distance", "M_V",
           "rhalf", "ellipticity", "position_angle", "mass_HI", "mass_HI_ul")

# LVDB `distance_measurement_method` codes (LVDB documentation, "distance" keys).
METHOD_LABELS = {
    "": None,                              # not stated in the LVDB row; the reference says
    "trgb": "TRGB",                        # tip of the red giant branch
    "rrl": "RR Lyrae",
    "hb": "horizontal branch",
    "cmd": "colour-magnitude diagram",
    "cmd_indice": "colour-magnitude diagram",
    "eb": "eclipsing binaries",
    "sbf": "surface brightness fluctuations",
    "tf": "Tully-Fisher",
    "btf": "baryonic Tully-Fisher",
    "bs": "brightest stars",
    "sn": "supernova",
    "host": "host galaxy's distance",      # a satellite placed at its host's measured distance
}
# Distances derived from velocities through a model of the local flow are not
# redshift-independent; those rows are left to the galaxy web.
VELOCITY_METHODS = {"nam": "numerical action model of the velocity field"}

# The Milky Way's star clusters are drawn by the Milky Way model (milkyway.py);
# this layer leaves them out so no object is drawn twice.
MILKY_WAY_CLUSTER_TABLES = {"gc_harris", "gc_mw_new"}
MILKY_WAY_HOSTS = {"mw", "sagittarius_1"}
MILKY_WAY_ID = "curated:milky_way"

# Simon 2019 (ARA&A 57, 375): galaxies fainter than M_V = -7.7 are "ultra-faint".
ULTRA_FAINT_MV = -7.7
# Brighter than this a dwarf classification no longer applies; such galaxies
# need a curated morphology (localvolume_names.csv) or are kind "galaxy".
DWARF_LIMIT_MV = -18.0
KINDS = ("spiral", "irregular", "elliptical", "lenticular", "dwarf_irregular", "dwarf_spheroidal",
         "dwarf", "ultra_faint", "galaxy", "globular_cluster")

# ADS bibcode: year (4), journal (5), volume (4), qualifier (1), page (4), initial (1).
# The foundation's `kind` vocabulary (tools/universe/jsonlayer.py LOCALVOLUME_KINDS) has no
# lenticular and no "type unknown". `morphology` keeps the precise value; `kind` maps it:
# lenticulars are grouped with the early types (elliptical); a galaxy whose type the LVDB
# does not give is shown by the usual Local Group trend (satellites mostly gas-poor
# spheroidals, isolated dwarfs mostly gas-rich irregulars) and marked kind_inferred.
_KIND_FOR_MORPHOLOGY = {"lenticular": "elliptical"}
_UNKNOWN_TYPE = ("dwarf", "galaxy")


def coarse_kind(morphology: str, has_host: bool) -> tuple[str, bool]:
    """(kind in the foundation's vocabulary, whether it is inferred rather than recorded)."""
    if morphology in _UNKNOWN_TYPE:
        return ("dwarf_spheroidal" if has_host else "dwarf_irregular"), True
    return _KIND_FOR_MORPHOLOGY.get(morphology, morphology), False


_BIBCODE = re.compile(r"\d{4}[A-Za-z&.]{5}[\w.]{9}[A-Z.]")


def fetch(cache: Path) -> tuple[bytes, bool]:
    """The pinned comb_all.csv (sha256-checked) and whether it came from the cache."""
    return net.fetch_pinned(URL, SHA256, cache, timeout=120.0)


def parse(data: bytes) -> list[dict[str, str]]:
    """comb_all.csv rows as dicts of strings; refuses a file without the columns used."""
    reader = csv.DictReader(io.StringIO(data.decode("utf-8")))
    missing = [c for c in COLUMNS if c not in (reader.fieldnames or [])]
    if missing:
        raise ValueError(f"LVDB {RELEASE}: columns missing: {missing}")
    return [{k: (v or "").strip() for k, v in row.items()} for row in reader]


def _float(text: str) -> float:
    try:
        return float(text)
    except ValueError:
        return math.nan


def item_id(key: str) -> str:
    """Item id of an LVDB key: ids are lower case (FORMATS.md)."""
    return f"lvdb:{key.lower()}"


def bibcode(ref: str) -> str | None:
    """The ADS bibcode inside an LVDB reference key ("Tully2009AJ....138..323T")."""
    if len(ref) >= 19 and _BIBCODE.fullmatch(ref[-19:]):
        return ref[-19:]
    return None


def is_star_cluster(row: dict) -> bool:
    if row["confirmed_star_cluster"] == "1":
        return True
    return row["table"].startswith("gc") and row["confirmed_galaxy"] != "1"


def is_milky_way_cluster(row: dict) -> bool:
    """A star cluster of the Milky Way (drawn by the Milky Way model, not this layer)."""
    return is_star_cluster(row) and (row["table"] in MILKY_WAY_CLUSTER_TABLES
                                     or row["host"] in MILKY_WAY_HOSTS)


def exclusion_reason(row: dict) -> str | None:
    """Why an LVDB row is not an item of this layer, or None if it is one."""
    if row["key"] == "mw":
        return "the Milky Way row has no distance (replaced by a curated item)"
    # A blank flag outside the candidate table is not a doubt: v1.1.3 leaves it
    # blank for IC 342, M94, M96 and M101, among others.
    if row["table"] == "candidate" or row["confirmed_real"] == "0":
        return "candidate or not confirmed as a real object"
    if not math.isfinite(_float(row["distance"])):
        return "no distance"
    if row["distance_measurement_method"] in VELOCITY_METHODS:
        return "distance from a velocity-field model"
    if is_milky_way_cluster(row):
        return "Milky Way star cluster (in the Milky Way model)"
    return None


def kind(row: dict, curated_kind: str) -> str:
    """Morphological kind: curated if given, else the rule documented in KINDS order."""
    if curated_kind:
        return curated_kind
    if is_star_cluster(row):
        return "globular_cluster"
    mv = _float(row["M_V"])
    if mv > ULTRA_FAINT_MV:
        return "ultra_faint"
    if not mv >= DWARF_LIMIT_MV:          # brighter than a dwarf, or M_V unknown
        return "galaxy"
    if row["mass_HI"]:
        return "dwarf_irregular"            # gas-rich dwarf
    if row["mass_HI_ul"]:
        return "dwarf_spheroidal"           # searched for gas, none found
    return "dwarf"                          # never observed in HI: type not known


def distance_errors_kpc(row: dict) -> list[float] | None:
    """[lower, upper] 1-sigma distance errors from the modulus errors, or None if not given."""
    mu, em, ep = (_float(row[c]) for c in ("distance_modulus", "distance_modulus_em", "distance_modulus_ep"))
    if not (math.isfinite(mu) and math.isfinite(em) and math.isfinite(ep)) or em <= 0 or ep <= 0:
        return None
    d = 10 ** (mu / 5 - 2)                  # kpc
    return [round(d - 10 ** ((mu - em) / 5 - 2), 3), round(10 ** ((mu + ep) / 5 - 2) - d, 3)]


def modulus_distance_kpc(row: dict) -> float:
    return 10 ** (_float(row["distance_modulus"]) / 5 - 2)


def _optional(text: str, digits: int) -> float | None:
    value = _float(text)
    return round(value, digits) if math.isfinite(value) else None


def _positive(value: float | None) -> float | None:
    return value if value is not None and value > 0 else None


def _position(ra: float, dec: float, dist_kpc: float) -> list[float]:
    xyz = adapter.unit_vector(ra, dec) * (dist_kpc / 1000.0)
    return [round(float(v), 7) for v in xyz]


def load_names(path: Path = NAMES_FILE) -> dict[str, dict]:
    rows = curated.read_csv(path, NAMES_COLUMNS)
    names = {}
    for r in rows:
        if r["key"] in names:
            raise ValueError(f"{path}: key {r['key']} listed twice")
        if r["kind"] and r["kind"] not in KINDS:
            raise ValueError(f"{path}: {r['key']}: unknown kind {r['kind']}")
        if r["action"] not in ("", "drop"):
            raise ValueError(f"{path}: {r['key']}: unknown action {r['action']}")
        if r["action"] == "drop" and not r["note"]:
            raise ValueError(f"{path}: {r['key']}: a drop needs its reason in `note`")
        names[r["key"]] = r
    return names


def load_additions(path: Path = ADDITIONS_FILE) -> list[dict]:
    rows = curated.read_csv(path, ADDITIONS_COLUMNS)
    for r in rows:
        if not r["id"].startswith("curated:"):
            raise ValueError(f"{path}: id {r['id']} must start with 'curated:'")
        if r["kind"] not in KINDS:
            raise ValueError(f"{path}: {r['id']}: unknown kind {r['kind']}")
        if not (r["method"] and bibcode(r["ref_bibcode"])):
            raise ValueError(f"{path}: {r['id']}: needs a method and an ADS bibcode")
        for c in ("ra_deg", "dec_deg", "dist_kpc", "dist_err_lo_kpc", "dist_err_hi_kpc"):
            if not math.isfinite(_float(r[c])):
                raise ValueError(f"{path}: {r['id']}: {c} is not a number")
    return rows


def _lvdb_item(row: dict, name_row: dict | None) -> dict:
    ra, dec, dist = _float(row["ra"]), _float(row["dec"]), _float(row["distance"])
    method = row["distance_measurement_method"]
    return {
        "id": item_id(row["key"]),
        "lvdb_key": row["key"],
        "name": (name_row or {}).get("name") or row["name"],
        "catalog_name": row["name"],
        "morphology": kind(row, (name_row or {}).get("kind", "")),
        "ra": round(ra, 6), "dec": round(dec, 6),
        "dist_kpc": round(dist, 3),
        "dist_err_kpc": distance_errors_kpc(row),
        "dist_method": METHOD_LABELS[method],
        "dist_ref": bibcode(row["ref_distance"]),
        "dist_ref_key": row["ref_distance"] or None,
        "host_id": (MILKY_WAY_ID if row["host"] == "mw" else item_id(row["host"])) if row["host"] else None,
        "MV": _optional(row["M_V"], 2),
        "rhalf_arcmin": _positive(_optional(row["rhalf"], 3)),
        "ellipticity": _optional(row["ellipticity"], 3),
        "pa_deg": _optional(row["position_angle"], 1),
        "xyz_Mpc": _position(ra, dec, dist),
        "ref": REF,
    }


def _curated_item(r: dict) -> dict:
    ra, dec, dist = _float(r["ra_deg"]), _float(r["dec_deg"]), _float(r["dist_kpc"])
    return {
        "id": r["id"], "name": r["name"], "lvdb_key": None, "catalog_name": r["name"], "morphology": r["kind"],
        "ra": ra, "dec": dec, "dist_kpc": dist,
        "dist_err_kpc": [_float(r["dist_err_lo_kpc"]), _float(r["dist_err_hi_kpc"])],
        "dist_method": r["method"], "dist_ref": r["ref_bibcode"], "dist_ref_key": None,
        "host_id": r["host_id"] or None, "MV": _optional(r["MV"], 2),
        "rhalf_arcmin": None, "ellipticity": None, "pa_deg": None,
        "xyz_Mpc": _position(ra, dec, dist),
        "ref": "curated: tools/universe/curated/localvolume_additions.csv",
    }


def build_items(rows: list[dict], names: dict[str, dict], additions: list[dict]
                ) -> tuple[list[dict], Counter]:
    """Items sorted by distance, and a count of the LVDB rows left out by reason.

    Raises on an LVDB method code this module does not know (a new release
    must be reviewed, not guessed at) and on curated rows that name no LVDB
    entry, so the curated files cannot silently go stale.
    """
    keys = {r["key"] for r in rows}
    stale = sorted(k for k in names if k not in keys)
    if stale:
        raise ValueError(f"localvolume_names.csv names keys the LVDB does not have: {stale}")
    unknown = sorted({r["distance_measurement_method"] for r in rows}
                     - set(METHOD_LABELS) - set(VELOCITY_METHODS))
    if unknown:
        raise ValueError(f"LVDB distance methods not reviewed: {unknown}")

    dropped: Counter = Counter()
    items = []
    for row in rows:
        reason = exclusion_reason(row)
        if reason is None and names.get(row["key"], {}).get("action") == "drop":
            reason = "dropped on review (localvolume_names.csv)"
        if reason:
            dropped[reason] += 1
            continue
        items.append(_lvdb_item(row, names.get(row["key"])))
    items += [_curated_item(r) for r in additions]

    by_id = {item["id"]: item for item in items}
    lvdb_names = {item_id(r["key"]): r["name"] for r in rows}
    rows_by_key = {r["key"]: r for r in rows}

    def host_reference(key: str) -> str:
        # Follow the host chain in the LVDB (a cluster of a dwarf of NGC 4594)
        # to the first row that cites its own distance.
        for _ in range(5):
            row = rows_by_key.get(key)
            if row is None:
                return ""
            if row["ref_distance"]:
                return row["ref_distance"]
            key = row["host"]
        return ""

    # A satellite placed at its host's distance carries the host's reference.
    for item in items:
        if item["dist_method"] == METHOD_LABELS["host"] and not item["dist_ref_key"] and item.get("lvdb_key"):
            key = host_reference(item["lvdb_key"])
            item["dist_ref_key"] = key or None
            item["dist_ref"] = bibcode(key)
    for item in items:
        host_id = item["host_id"]
        if host_id is None:
            item["host"] = "field"
        elif host_id in by_id:
            item["host"] = by_id[host_id]["name"]
        else:                               # host itself left out (e.g. no distance)
            item["host"] = lvdb_names.get(host_id, host_id)
    for item in items:
        item["kind"], item["kind_inferred"] = coarse_kind(item["morphology"], item["host_id"] is not None)
    hosts = {item["host_id"] for item in items}
    for item in items:
        item["is_host"] = item["id"] in hosts
    items.sort(key=lambda item: (item["dist_kpc"], item["id"]))
    return items, dropped
