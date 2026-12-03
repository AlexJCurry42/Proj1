"""The one seam between the nearby builders and the shared foundation.

Everything the stars, Milky Way and Local Volume builders need from
``tools/universe`` (UPC1 point files, JSON layers, frames, cls words,
manifest fragments) goes through this module, so the builders' science
does not depend on how the foundation is organised. Since commit 5df3e63
every function here is a thin call into the foundation package.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

import numpy as np

from tools.universe import frames, jsonlayer, upc

ORIGIN_SSB = "SSB"
UNIT_PC = "pc"
UNIT_MPC = "Mpc"

KIND_STAR = upc.KIND["star"]
SOURCE_GAIA_DR3 = upc.SOURCE["gaia_dr3"]
SOURCE_HIPPARCOS = upc.SOURCE["hipparcos"]


def cls_words(kind: int, source: np.ndarray) -> np.ndarray:
    """cls words for many points of one kind, per-point sources."""
    return upc.make_cls(kind, source=np.asarray(source)).astype(np.uint16)


# --- Frames -------------------------------------------------------------------

def unit_vector(lon_deg, lat_deg) -> np.ndarray:
    return frames.unit_vector(lon_deg, lat_deg)


def galactic_to_icrs(xyz_gal: np.ndarray) -> np.ndarray:
    return frames.from_frame(frames.ICRS_TO_GALACTIC, np.asarray(xyz_gal, dtype=np.float64))


# --- UPC1 ---------------------------------------------------------------------

def quantize(xyz: np.ndarray, center, step: float) -> np.ndarray:
    """World positions to the int16 lattice; raises if any point is outside."""
    return upc.Lattice(tuple(center), step).quantise(xyz)


def write_upc(path: Path, *, layer: str, tier: int, fraction, unit: str, origin: str,
              center, step: float, lattice: np.ndarray, cls: np.ndarray,
              u8_attrs: dict | None = None, attr_scales: dict | None = None,
              schematic: bool = False, source: str, license: str,
              credit_ids: list[str], build: str) -> dict:
    """Write one UPC1 file with the foundation's writer, read it back, return its summary."""
    extra = {}
    if attr_scales:
        extra["attr_scales"] = attr_scales
    if schematic:
        extra["schematic"] = True
    attrs = tuple(upc.Attr(name, np.asarray(values, dtype=np.uint8)) for name, values in (u8_attrs or {}).items())
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    result = upc.write_upc(path, layer=layer, tier=tier, fraction=fraction, unit=unit, origin=origin,
                           lattice=upc.Lattice(tuple(center), step), v=lattice, cls=cls, simulated=False,
                           source=source, license=license, credit_ids=list(credit_ids), build=build,
                           attrs=attrs, extra=extra or None)
    back = upc.read_upc(path)                 # the decoder's own checks, and the count
    if back.count != len(lattice):
        raise RuntimeError(f"{path.name}: read back {back.count} points, wrote {len(lattice)}")
    return {"path": path.name, "count": result["count"], "bytes": result["bytes"], "sha256": result["sha256"],
            "decoded_sha256": back.decoded_sha256(), "layer": layer, "tier": tier}


def read_upc(path: Path) -> dict:
    pf = upc.read_upc(path)
    return {"header": pf.header, "lattice": pf.v, "cls": pf.cls, "attrs": pf.attrs}


# --- JSON layers ----------------------------------------------------------------

def write_json_layer(path: Path, *, layer: str, items: list[dict], source: str, license: str,
                     credit_ids: list[str], build: str, extras: dict | None = None) -> dict:
    """Write a JSON layer with the foundation's checks; return a summary."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    jsonlayer.write_layer(path, layer, items, source=source, license=license,
                          credit_ids=list(credit_ids), build=build, extra=extras)
    data = path.read_bytes()
    jsonlayer.loads(data)
    return {"path": path.name, "count": len(items), "bytes": len(data),
            "sha256": hashlib.sha256(data).hexdigest(), "layer": layer}


# --- Manifest fragment (read by tools.universe.assemble) --------------------------

def write_manifest_fragment(out_dir: Path, name: str, *, files: list[dict], credits: dict,
                            accuracy: dict, attr_blocks: dict | None = None,
                            notes: dict | None = None) -> Path:
    """``manifest-<name>.json``: credits and accuracy for meta.json; files, attr_blocks
    and notes are informative (assemble re-reads the files themselves)."""
    fragment = {"credits": credits, "accuracy": accuracy, "files": files}
    if attr_blocks:
        fragment["attr_blocks"] = attr_blocks
    if notes:
        fragment["notes"] = notes
    path = Path(out_dir) / f"manifest-{name}.json"
    path.write_text(json.dumps(fragment, ensure_ascii=False, indent=1, allow_nan=False) + "\n", encoding="utf-8")
    return path


# --- Run environment (the dev and build workflows set these) ----------------------

def build_id() -> str:
    """$UNIVERSE_BUILD (set by the build workflow), or the all-zero id of a development run
    (the format requires u-YYYYMMDD-hhhhhhh; the clusters and landmarks builders use the same)."""
    return os.environ.get("UNIVERSE_BUILD", "u-00000000-0000000")


def out_dir() -> Path:
    path = Path(os.environ.get("UNIVERSE_OUT", "out"))
    path.mkdir(parents=True, exist_ok=True)
    return path


def cache_dir() -> Path:
    path = Path(os.environ.get("UNIVERSE_CACHE", ".universe-cache")) / "nearby"
    path.mkdir(parents=True, exist_ok=True)
    return path
