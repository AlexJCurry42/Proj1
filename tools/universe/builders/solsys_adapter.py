"""The Solar System builders' ONE doorway to the shared foundation package.

Everything the builders need from `tools/universe/` (the SBF1 small-body
format, frame rotations, the JSON layer envelope, manifest entries, the output
directory and build id) is reached through this module and nowhere else.

TEMPORARY: the foundation package is being written in parallel and is not on
the branch yet. Until it lands, the functions below carry minimal
implementations written against DATA-DESIGN.md Part A (A1, A2, A7) and
CONTRACT-UPDATES.md (U2, U4, U5, U6, U7). Each is marked `TEMPORARY`; when the
foundation is merged their bodies become calls into `tools.universe.sbf`,
`.frames` and `.meta`, and the temporary code is deleted. No builder imports
the foundation directly, so that swap touches this file only.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import struct
from pathlib import Path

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
# TEMPORARY until tools.universe.sbf lands. Layout (A7 as amended by U7):
#   "SBF1", uint32 count, uint32 header length H (multiple of 4),
#   H bytes of UTF-8 JSON padded with spaces, then 16 bytes per body:
#   float32 a (AU), uint16 e, uint16 i, uint16 node, uint16 peri, uint16 M,
#   uint8 H magnitude x 10, uint8 class. Little-endian throughout.

SBF_MAGIC = b"SBF1"
_SBF_RECORD = struct.Struct("<f5H2B")
SBF_RECORD_BYTES = _SBF_RECORD.size  # 16

# U7: eccentricity is stored as q / 65536, so only closed orbits fit.
ECCENTRICITY_STEPS = 65536
MAX_ECCENTRICITY = (ECCENTRICITY_STEPS - 1) / ECCENTRICITY_STEPS
# A7: inclination is stored as i / 180 x 65535 (0..180 deg, not periodic).
INCLINATION_STEPS = 65535
# U7: node, argument of perihelion and mean anomaly are periodic and stored
# as angle / 360 x 65536 modulo 65536, so 359.999 deg wraps to code 0.
ANGLE_STEPS = 65536
# A7: absolute magnitude H x 10 in one byte, clamped. 255 is kept for
# "no H known" (comets), so real values clamp to 0..254 (H 0.0 to 25.4).
H_MISSING = 255
H_MAX_CODE = 254


def quantise_body(a: float, e: float, i: float, om: float, w: float, ma: float,
                  h_mag: float | None, cls: int) -> tuple:
    """The integer codes SBF1 stores for one body (a stays a float)."""
    if not 0.0 <= e < 1.0:
        raise ValueError(f"SBF1 holds closed orbits only: e = {e}")
    e_code = min(ECCENTRICITY_STEPS - 1, round(e * ECCENTRICITY_STEPS))
    i_code = min(INCLINATION_STEPS, max(0, round(i / 180.0 * INCLINATION_STEPS)))
    angle_codes = [round((x % 360.0) / 360.0 * ANGLE_STEPS) % ANGLE_STEPS for x in (om, w, ma)]
    h_code = H_MISSING if h_mag is None else min(H_MAX_CODE, max(0, round(h_mag * 10.0)))
    return (a, e_code, i_code, *angle_codes, h_code, cls)


def dequantise_body(record: tuple) -> tuple:
    """(a, e, i, om, w, ma, h_mag or None, cls) as a reader of the file sees them."""
    a, e_code, i_code, om_code, w_code, ma_code, h_code, cls = record
    return (a,
            e_code / ECCENTRICITY_STEPS,
            i_code / INCLINATION_STEPS * 180.0,
            om_code / ANGLE_STEPS * 360.0,
            w_code / ANGLE_STEPS * 360.0,
            ma_code / ANGLE_STEPS * 360.0,
            None if h_code == H_MISSING else h_code / 10.0,
            cls)


def encode_sbf(header: dict, records: list[tuple]) -> bytes:
    """Serialise quantised records (from `quantise_body`) with their header."""
    header = dict(header, count=len(records))
    text = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    text += b" " * (-len(text) % 4)
    body = b"".join(_SBF_RECORD.pack(*record) for record in records)
    return SBF_MAGIC + struct.pack("<II", len(records), len(text)) + text + body


def decode_sbf(blob: bytes) -> tuple[dict, list[tuple]]:
    """Header and raw records of an SBF1 file; raises ValueError if malformed."""
    if blob[:4] != SBF_MAGIC:
        raise ValueError("not an SBF1 file")
    count, header_len = struct.unpack_from("<II", blob, 4)
    start = 12 + header_len
    if len(blob) != start + count * SBF_RECORD_BYTES:
        raise ValueError("SBF1 length does not match its count")
    header = json.loads(blob[12:start].decode("utf-8"))
    if header.get("count") != count:
        raise ValueError("SBF1 header count disagrees with the prefix")
    records = [_SBF_RECORD.unpack_from(blob, start + k * SBF_RECORD_BYTES) for k in range(count)]
    return header, records


# ------------------------------------------------- output, envelope, meta --

def out_dir() -> Path:
    """Where builders write ($UNIVERSE_OUT in the workflows)."""
    path = Path(os.environ.get("UNIVERSE_OUT") or Path.cwd() / "out")
    path.mkdir(parents=True, exist_ok=True)
    return path


def build_id() -> str:
    """TEMPORARY: the foundation's meta module derives the real build id."""
    return os.environ.get("UNIVERSE_BUILD", "dev")


def json_layer(*, layer: str, unit: str, frame: str, origin: str, source: str, license: str,
               credit_ids: list[str], items: list[dict], extras: dict | None = None) -> dict:
    """The shared JSON layer envelope of U6, with tolerated extras (U2).

    TEMPORARY: becomes the foundation's envelope writer.
    """
    doc = {"layer": layer, "count": len(items), "unit": unit, "frame": frame, "origin": origin,
           "simulated": False, "source": source, "license": license,
           "credit_ids": list(credit_ids), "build": build_id()}
    doc.update(extras or {})
    doc["items"] = items
    return doc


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
    """Hand a builder's manifest entries, credits and accuracy text to the meta step.

    TEMPORARY: written as `<name>.manifest.json` beside the outputs until the
    foundation defines how builders register with `meta.json`.
    """
    doc = {"files": files, "credits": credits, "accuracy": accuracy or {}}
    doc.update(extras or {})
    path = out_dir() / f"{name}.manifest.json"
    write_json(path, doc)
    return path
