"""The Solar System builders' ONE doorway to the shared foundation package.

Everything the builders need from `tools/universe/` (the SBF1 small-body
format, frame rotations, the JSON layer envelope, manifest fragments, the
output directory and build id) is reached through this module and nowhere
else. Since the foundation landed, the bodies below are calls into
`tools.universe.sbf` and `tools.universe.jsonlayer`: the files these builders
write are the shared format exactly (FORMATS.md 3 and 5), checked by the
foundation's own readers, and gather and assemble take them like any other.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path

import numpy as np

from tools.universe import jsonlayer, sbf
from tools.universe._container import pack_header
from tools.universe.contract import FRAME_ECLIPTIC

# ----------------------------------------------------------------- frames --

# Obliquity of the J2000 ecliptic used by JPL for "ecliptic J2000" elements
# and vectors: 84381.448 arcsec (IAU 1976). DATA-DESIGN.md Appendix B gives
# the same angle (23.4392911 deg) for meta.frames.icrs_to_ecliptic.
OBLIQUITY_J2000_DEG = 84381.448 / 3600.0


def ecliptic_to_icrs(v: tuple[float, float, float]) -> tuple[float, float, float]:
    """Rotate a J2000-ecliptic vector into the map's ICRS equatorial frame (A1).

    TEMPORARY: becomes the foundation's frames rotation.
    """
    c, s = math.cos(math.radians(OBLIQUITY_J2000_DEG)), math.sin(math.radians(OBLIQUITY_J2000_DEG))
    x, y, z = v
    return (x, c * y - s * z, s * y + c * z)


def icrs_to_ecliptic(v: tuple[float, float, float]) -> tuple[float, float, float]:
    """Inverse of `ecliptic_to_icrs`. TEMPORARY, as above."""
    c, s = math.cos(math.radians(OBLIQUITY_J2000_DEG)), math.sin(math.radians(OBLIQUITY_J2000_DEG))
    x, y, z = v
    return (x, c * y + s * z, -s * y + c * z)


# ------------------------------------------------------------------- SBF1 --
# FORMATS.md 3 (tools/universe/sbf.py): float32 a; uint16 e = q/65536 (closed
# orbits only); uint16 i = q x 180/65535 deg; uint16 node, peri, M = q x
# 360/65536 deg (periodic, wrapping); uint8 H = round((H + 2) x 10), 255 =
# unknown; uint8 class. The builders quantise body by body (to measure the
# error each body's quantisation costs); the codes are the foundation's.

SBF_RECORD_BYTES = sbf.RECORD.itemsize  # 16
ECCENTRICITY_STEPS = 65536
MAX_ECCENTRICITY = (ECCENTRICITY_STEPS - 1) / ECCENTRICITY_STEPS
H_MISSING = sbf.H_UNKNOWN
SBF_FRAME = FRAME_ECLIPTIC


def quantise_body(a: float, e: float, i: float, om: float, w: float, ma: float,
                  h_mag: float | None, cls: int) -> tuple:
    """The integer codes SBF1 stores for one body (a stays a float), exactly as
    tools.universe.sbf.quantise computes them (a unit test compares the two)."""
    if not 0.0 <= e < 1.0:
        raise ValueError(f"SBF1 holds closed orbits only: e = {e}")
    if not 0.0 <= i <= 180.0:
        raise ValueError(f"inclination must be in [0, 180] degrees: {i}")
    e_code = min(65535, round(e / sbf.E_SCALE))
    i_code = round(i / sbf.INC_SCALE_DEG)
    angle_codes = [round((x % 360.0) / sbf.ANGLE_SCALE_DEG) % 65536 for x in (om, w, ma)]
    if h_mag is None or (isinstance(h_mag, float) and math.isnan(h_mag)):
        h_code = sbf.H_UNKNOWN
    else:
        h_code = min(sbf.H_UNKNOWN - 1, max(0, round((h_mag - sbf.H_OFFSET) / sbf.H_SCALE)))
    return (a, e_code, i_code, *angle_codes, h_code, cls)


def dequantise_body(record: tuple) -> tuple:
    """(a, e, i, om, w, ma, h_mag or None, cls) as a reader of the file sees them."""
    a, e_code, i_code, om_code, w_code, ma_code, h_code, cls = record
    return (a,
            e_code * sbf.E_SCALE,
            i_code * sbf.INC_SCALE_DEG,
            om_code * sbf.ANGLE_SCALE_DEG,
            w_code * sbf.ANGLE_SCALE_DEG,
            ma_code * sbf.ANGLE_SCALE_DEG,
            None if h_code == sbf.H_UNKNOWN else h_code * sbf.H_SCALE + sbf.H_OFFSET,
            cls)


def encode_sbf(header: dict, records: list[tuple]) -> bytes:
    """Quantised records (from `quantise_body`, already in file order: class,
    then H) with their header, in the shared SBF1 format; the header is
    checked by the foundation and the bytes read back by its decoder."""
    header = dict(header, count=len(records))
    sbf.check_header(header)
    rec = np.array([tuple(r) for r in records], dtype=sbf.RECORD)
    blob = pack_header(sbf.MAGIC, header) + rec.tobytes()
    sbf.decode(blob)
    return blob


def decode_sbf(blob: bytes) -> tuple[dict, list[tuple]]:
    """Header and records of an SBF1 file, through the foundation's decoder (raises FormatError)."""
    bodies = sbf.decode(blob)
    return bodies.header, [tuple(v.item() for v in r) for r in bodies.records]


# ------------------------------------------------- output, envelope, meta --

def out_dir() -> Path:
    """Where builders write ($UNIVERSE_OUT in the workflows)."""
    path = Path(os.environ.get("UNIVERSE_OUT") or Path.cwd() / "out")
    path.mkdir(parents=True, exist_ok=True)
    return path


def build_id() -> str:
    """$UNIVERSE_BUILD (the build workflow), else the provisional id gather restamps."""
    return os.environ.get("UNIVERSE_BUILD") or "u-00000000-0000000"


def json_layer(*, layer: str, unit: str, frame: str, origin: str, source: str, license: str,
               credit_ids: list[str], items: list[dict], extras: dict | None = None) -> dict:
    """The shared JSON layer envelope (FORMATS.md 5), made and checked by
    tools.universe.jsonlayer; unit, frame and origin must be the contract's."""
    extra = dict(extras or {})
    epoch = extra.pop("epoch_tdb_jd", None)
    doc = jsonlayer.make_layer(layer, items, source=source, license=license, credit_ids=credit_ids,
                               build=build_id(), epoch_tdb_jd=epoch, extra=extra or None)
    if (doc["unit"], doc["frame"], doc["origin"]) != (unit, frame, origin):
        raise ValueError(f"{layer}: the contract says {doc['unit']}, {doc['frame']}, {doc['origin']}")
    return doc


def write_layer_json(path: Path, doc: dict) -> None:
    """A JSON layer file as the foundation writes them (compact, canonical)."""
    Path(path).write_bytes(jsonlayer.dumps(doc))


def write_json(path: Path, doc: dict) -> None:
    path.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def manifest_entry(path: Path, *, file_id: str, layer: str, fmt: str, count: int | None,
                   unit: str, origin: str, license: str, credit_ids: list[str],
                   extras: dict | None = None) -> dict:
    """One `meta.files` entry (A2 as amended by U4 and U5) for a written file.

    TEMPORARY: becomes the foundation's manifest call.
    """
    blob = path.read_bytes()
    entry = {"id": file_id, "path": path.name, "format": fmt, "bytes": len(blob),
             "sha256": hashlib.sha256(blob).hexdigest(), "count": count, "layer": layer,
             "tier": 0, "fraction": None, "unit": unit, "origin": origin, "simulated": False,
             "license": license, "credit_ids": list(credit_ids)}
    entry.update(extras or {})
    return entry


def write_manifest_fragment(name: str, *, files: list[dict], credits: dict,
                            accuracy: dict | None = None, extras: dict | None = None) -> Path:
    """Hand a builder's manifest entries, credits (each with its licence) and
    accuracy sentence to gather and assemble, as `<name>.manifest.json`."""
    for cid, credit in credits.items():
        if not credit.get("license"):
            raise ValueError(f"credit {cid} has no licence")
    doc = {"files": files, "credits": credits, "accuracy": accuracy or {}}
    doc.update(extras or {})
    path = out_dir() / f"{name}.manifest.json"
    write_json(path, doc)
    return path
