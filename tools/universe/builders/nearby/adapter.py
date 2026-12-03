"""The one seam between the nearby builders and the shared foundation.

Everything the stars, Milky Way and Local Volume builders need from
``tools/universe`` (the UPC1 point format, the JSON layer envelope, frames,
constants, manifest entries) goes through this module and nowhere else, so
the builders' science never depends on how the foundation is implemented.

TEMPORARY IMPLEMENTATION. The foundation package was not on the branch when
this was written, so the functions below implement the minimum themselves,
from docs/universe/DATA-DESIGN.md Part A and the approved contract updates
U1-U6 (named u8 attribute blocks, header extras, ``credit_ids``, null
``fraction`` for priority tiers, the JSON envelope with ``items``). When the
foundation lands, each block marked TEMPORARY is replaced by a call into
``tools.universe`` and deleted; the public names and signatures stay.
"""

from __future__ import annotations

import hashlib
import json
import os
import struct
from pathlib import Path

import numpy as np

# --- Contract constants (DATA-DESIGN A1, A4) --------------------------------

FRAME = "ICRS"
ORIGIN_SSB = "SSB"
UNIT_PC = "pc"
UNIT_MPC = "Mpc"

# IAU 2015 Resolution B2: 1 pc = 648000/pi au; IAU 2012 Resolution B2: the au.
AU_KM = 149_597_870.700
PC_KM = AU_KM * 648_000.0 / np.pi
# Julian light-year (IAU): 365.25 d x 86400 s x c.
LY_KM = 9_460_730_472_580.8
LY_PER_PC = PC_KM / LY_KM

# cls word, DATA-DESIGN A4: kind in bits 0-2, source in bits 8-11.
KIND_STAR = 4
KIND_STAR_CLUSTER = 5
KIND_MODEL_PARTICLE = 6
SOURCE_GAIA_DR3 = 6
SOURCE_HIPPARCOS = 7
SOURCE_LVDB = 8
SOURCE_PUBLISHED_MODEL = 9
CLS_BIT_REDSHIFT_INDEPENDENT = 6

INT16_MIN, INT16_MAX = -32768, 32767


def cls_word(kind: int, source: int, redshift_independent: bool = False) -> int:
    """The 16-bit attribute word of DATA-DESIGN A4 for one point."""
    if not 0 <= kind <= 6:
        raise ValueError(f"kind {kind} is not an assigned value")
    if not (0 <= source <= 9 or source == 15):
        raise ValueError(f"source {source} is not an assigned value")
    return kind | (int(redshift_independent) << CLS_BIT_REDSHIFT_INDEPENDENT) | (source << 8)


# --- Frames (DATA-DESIGN A1, Appendix B) ------------------------------------
# TEMPORARY: replace with tools.universe.frames when it lands.

# Rows are the Galactic axes expressed in ICRS: v_gal = ICRS_TO_GALACTIC @ v_icrs.
# Values: DATA-DESIGN Appendix B (astropy 8.0, IAU 1958 Galactic system tied
# to ICRS as in the Hipparcos catalogue, ESA SP-1200 vol. 1 sect. 1.5.3).
ICRS_TO_GALACTIC = np.array([
    [-0.0548756577126, -0.8734370519556, -0.4838350736167],
    [0.4941094371927, -0.4448297212233, 0.7469821839867],
    [-0.8676661375597, -0.1980763372730, 0.4559838136873],
])


def galactic_to_icrs(xyz_gal: np.ndarray) -> np.ndarray:
    """Rotate (..., 3) Cartesian vectors from Galactic to ICRS axes."""
    return np.asarray(xyz_gal, dtype=np.float64) @ ICRS_TO_GALACTIC


def icrs_to_galactic(xyz_icrs: np.ndarray) -> np.ndarray:
    """Rotate (..., 3) Cartesian vectors from ICRS to Galactic axes."""
    return np.asarray(xyz_icrs, dtype=np.float64) @ ICRS_TO_GALACTIC.T


def unit_vector(lon_deg, lat_deg) -> np.ndarray:
    """Unit vectors (..., 3) for longitude/latitude in degrees (RA/Dec or l/b).

    +X is (0, 0), +Y is (90, 0), +Z is the pole: the convention of A1.
    """
    lon = np.radians(np.asarray(lon_deg, dtype=np.float64))
    lat = np.radians(np.asarray(lat_deg, dtype=np.float64))
    cos_lat = np.cos(lat)
    return np.stack([cos_lat * np.cos(lon), cos_lat * np.sin(lon), np.sin(lat)], axis=-1)


def lon_lat(xyz: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Longitude in [0, 360) and latitude in degrees of (..., 3) vectors."""
    xyz = np.asarray(xyz, dtype=np.float64)
    lon = np.degrees(np.arctan2(xyz[..., 1], xyz[..., 0])) % 360.0
    lat = np.degrees(np.arctan2(xyz[..., 2], np.hypot(xyz[..., 0], xyz[..., 1])))
    return lon, lat


# --- Lattice (DATA-DESIGN A3) ------------------------------------------------

def quantize(xyz: np.ndarray, center, step: float) -> np.ndarray:
    """World positions to the signed int16 lattice: v = round((p - center) / step).

    Raises if any point falls outside the lattice: a builder must choose a
    step that covers its layer, never clip silently.
    """
    v = np.rint((np.asarray(xyz, dtype=np.float64) - np.asarray(center, dtype=np.float64)) / step)
    if not np.isfinite(v).all():
        raise ValueError("non-finite position cannot be put on the lattice")
    if v.min() < INT16_MIN or v.max() > INT16_MAX:
        raise ValueError(
            f"position outside the int16 lattice: lattice value range [{v.min():.0f}, {v.max():.0f}]")
    return v.astype(np.int16)


def dequantize(lattice: np.ndarray, center, step: float) -> np.ndarray:
    """Lattice values back to world positions (what the engine reconstructs)."""
    return np.asarray(center, dtype=np.float64) + lattice.astype(np.float64) * step


# --- UPC1 (DATA-DESIGN A3 + contract updates U1, U2, U4, U5) -----------------
# TEMPORARY: replace _encode_upc/_decode_upc with tools.universe.upc.

_MAGIC = b"UPC1"


def _morton_order(lattice: np.ndarray) -> np.ndarray:
    """Permutation sorting points by the Morton key of (v + 32768) per axis.

    Bit i of x lands on key bit 3i, of y on 3i+1, of z on 3i+2: the DSW2
    convention of tools/fetch_desi_web.py, which UPC1 generalises.
    """
    biased = lattice.astype(np.int64) + 32768
    key = np.zeros(len(lattice), dtype=np.uint64)
    for axis in range(3):
        v = biased[:, axis].astype(np.uint64)
        for bit in range(16):
            key |= ((v >> np.uint64(bit)) & np.uint64(1)) << np.uint64(3 * bit + axis)
    return np.argsort(key, kind="stable")


def _varints(values: np.ndarray) -> bytes:
    """LEB128 varints of a non-negative integer array, concatenated."""
    u = values.astype(np.uint64)
    n_bytes = np.ones(u.shape, dtype=np.int64)
    rest = u >> np.uint64(7)
    while rest.any():
        n_bytes += rest > 0
        rest >>= np.uint64(7)
    starts = np.concatenate(([0], np.cumsum(n_bytes)[:-1]))
    out = np.zeros(int(n_bytes.sum()), dtype=np.uint8)
    for k in range(int(n_bytes.max()) if len(u) else 0):
        has = n_bytes > k
        chunk = ((u[has] >> np.uint64(7 * k)) & np.uint64(0x7F)).astype(np.uint8)
        chunk |= (n_bytes[has] > k + 1).astype(np.uint8) << 7
        out[starts[has] + k] = chunk
    return out.tobytes()


def _read_varints(buf: bytes) -> np.ndarray:
    """All LEB128 varints in ``buf`` (which must end on a varint boundary)."""
    b = np.frombuffer(buf, dtype=np.uint8)
    if len(b) == 0:
        return np.zeros(0, dtype=np.uint64)
    ends = np.flatnonzero((b & 0x80) == 0)
    if ends[-1] != len(b) - 1:
        raise ValueError("varint block ends inside a varint")
    starts = np.concatenate(([0], ends[:-1] + 1))
    out = np.zeros(len(ends), dtype=np.uint64)
    for k in range(int((ends - starts).max()) + 1):
        has = starts + k <= ends
        out[has] |= (b[starts[has] + k] & 0x7F).astype(np.uint64) << np.uint64(7 * k)
    return out


def _zigzag(v: np.ndarray) -> np.ndarray:
    v = v.astype(np.int64)
    return ((v << 1) ^ (v >> 63)).astype(np.uint64)


def _unzigzag(u: np.ndarray) -> np.ndarray:
    return (u >> np.uint64(1)).astype(np.int64) ^ -(u & np.uint64(1)).astype(np.int64)


def _rle_u16(values: np.ndarray) -> bytes:
    """Run-length pairs (run length, value) as varints."""
    if len(values) == 0:
        return b""
    change = np.flatnonzero(np.diff(values.astype(np.int64)) != 0) + 1
    starts = np.concatenate(([0], change))
    lengths = np.diff(np.concatenate((starts, [len(values)])))
    pairs = np.empty(2 * len(starts), dtype=np.uint64)
    pairs[0::2] = lengths
    pairs[1::2] = values[starts]
    return _varints(pairs)


def _pad4(n: int) -> bytes:
    return b"\0" * (-n % 4)


def _encode_upc(header: dict, lattice: np.ndarray, cls: np.ndarray, u8_attrs: dict) -> bytes:
    """Serialise points ALREADY in Morton order; fills posBytes and attrs."""
    deltas = np.diff(lattice.astype(np.int64), axis=0, prepend=np.zeros((1, 3), dtype=np.int64))
    pos = _varints(_zigzag(deltas.reshape(-1)))
    blocks = [("cls", "rle-u16", _rle_u16(cls))]
    blocks += [(name, "u8", np.asarray(a, dtype=np.uint8).tobytes()) for name, a in u8_attrs.items()]
    header = dict(header, posBytes=len(pos),
                  attrs=[{"name": n, "enc": e, "bytes": len(b)} for n, e, b in blocks])
    head = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    head += b" " * (-len(head) % 4)
    out = [_MAGIC, struct.pack("<I", len(head)), head, pos, _pad4(len(pos))]
    for _, _, data in blocks:
        out += [data, _pad4(len(data))]
    return b"".join(out)


def _decode_upc(buf: bytes) -> tuple[dict, np.ndarray, np.ndarray, dict]:
    """Inverse of _encode_upc with the validation the contract asks of a reader."""
    if buf[:4] != _MAGIC:
        raise ValueError("not a UPC1 file")
    (hlen,) = struct.unpack_from("<I", buf, 4)
    header = json.loads(buf[8:8 + hlen].decode("utf-8"))
    n = header["count"]
    at = 8 + hlen
    zz = _read_varints(buf[at:at + header["posBytes"]])
    if len(zz) != 3 * n:
        raise ValueError("position block does not hold 3 varints per point")
    lattice = np.cumsum(_unzigzag(zz).reshape(n, 3), axis=0)
    at += header["posBytes"] + (-header["posBytes"] % 4)
    cls = None
    attrs = {}
    for a in header["attrs"]:
        data = buf[at:at + a["bytes"]]
        at += a["bytes"] + (-a["bytes"] % 4)
        if a["enc"] == "rle-u16":
            pairs = _read_varints(data)
            values = np.repeat(pairs[1::2].astype(np.uint16), pairs[0::2].astype(np.int64))
        elif a["enc"] == "u8":
            values = np.frombuffer(data, dtype=np.uint8)
        else:
            raise ValueError(f"unknown attribute encoding {a['enc']}")
        if len(values) != n:
            raise ValueError(f"attribute {a['name']} does not hold one value per point")
        if a["name"] == "cls":
            cls = values
        else:
            attrs[a["name"]] = values
    if at != len(buf):
        raise ValueError("file length does not match its header")
    if cls is None:
        raise ValueError("no cls block")
    return header, lattice.astype(np.int16), cls, attrs


def _decoded_sha256(lattice: np.ndarray, cls: np.ndarray) -> str:
    """sha256 of what the engine decodes: little-endian int16 x, y, z, cls per point."""
    packed = np.empty((len(lattice), 4), dtype="<i2")
    packed[:, :3] = lattice
    packed[:, 3] = cls.astype(np.uint16).view(np.int16)
    return hashlib.sha256(packed.tobytes()).hexdigest()


def write_upc(path: Path, *, layer: str, tier: int, fraction, unit: str, origin: str,
              center, step: float, lattice: np.ndarray, cls: np.ndarray,
              u8_attrs: dict | None = None, attr_scales: dict | None = None,
              schematic: bool = False, source: str, license: str,
              credit_ids: list[str], build: str) -> dict:
    """Write one UPC1 point file and return its manifest entry.

    ``lattice`` is (N, 3) int16 in any order; this function Morton-sorts the
    points and carries ``cls`` and every u8 attribute along. ``fraction`` is
    ``[lo, hi]`` for a uniform sampling tier or None for a priority tier (U5).
    Nothing here is simulated: these layers are measurements or a labelled
    model, so ``simulated`` is always false and source 15 is refused.
    """
    u8_attrs = dict(u8_attrs or {})
    attr_scales = dict(attr_scales or {})
    n = len(lattice)
    if lattice.shape != (n, 3) or lattice.dtype != np.int16:
        raise ValueError("lattice must be (N, 3) int16")
    if len(cls) != n or any(len(a) != n for a in u8_attrs.values()):
        raise ValueError("every attribute needs one value per point")
    if (((cls.astype(np.uint16) >> 8) & 0xF) == 15).any():
        raise ValueError("source 15 (simulated) may not appear in a measured or model layer")
    for name, scale in attr_scales.items():
        _check_attr_scale(name, scale, u8_attrs[name])

    order = _morton_order(lattice)
    lattice, cls = lattice[order], cls[order].astype(np.uint16)
    u8_attrs = {k: np.asarray(v, dtype=np.uint8)[order] for k, v in u8_attrs.items()}

    header = {
        "layer": layer, "tier": tier, "fraction": fraction, "count": n,
        "unit": unit, "frame": FRAME, "origin": origin,
        "lattice": {"center": [float(c) for c in center], "step": float(step)},
        "order": "morton", "simulated": False,
        "source": source, "license": license, "credit_ids": list(credit_ids), "build": build,
    }
    if attr_scales:
        header["attr_scales"] = attr_scales
    if schematic:
        header["schematic"] = True
    data = _encode_upc(header, lattice, cls, u8_attrs)

    # Read back what was written: the file on disk must decode to exactly the
    # lattice values that went in (the design's decoder round-trip check).
    _, lat2, cls2, attrs2 = _decode_upc(data)
    if not (np.array_equal(lat2, lattice) and np.array_equal(cls2, cls)
            and all(np.array_equal(attrs2[k], u8_attrs[k]) for k in u8_attrs)):
        raise RuntimeError(f"{path.name}: UPC1 round trip changed the data")

    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return {
        "id": f"{layer}_t{tier}", "path": path.name, "format": "upc1",
        "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(),
        "decoded_sha256": _decoded_sha256(lattice, cls),
        "count": n, "layer": layer, "tier": tier, "fraction": fraction,
        "unit": unit, "origin": origin, "simulated": False,
        "license": license, "credit_ids": list(credit_ids),
    }


def _check_attr_scale(name: str, scale: dict, bins: np.ndarray) -> None:
    """U1: `missing` (if any) exceeds `max_bin`; every bin is <= max_bin or == missing."""
    max_bin, missing = scale["max_bin"], scale.get("missing")
    if missing is not None and missing <= max_bin:
        raise ValueError(f"{name}: missing ({missing}) must be greater than max_bin ({max_bin})")
    bins = np.asarray(bins)
    bad = bins > max_bin
    if missing is not None:
        bad &= bins != missing
    if bad.any():
        raise ValueError(f"{name}: {int(bad.sum())} bins above max_bin {max_bin}")


def read_upc(path: Path) -> dict:
    """Decode a UPC1 file: header, int16 lattice, uint16 cls, named u8 attributes."""
    header, lattice, cls, attrs = _decode_upc(Path(path).read_bytes())
    return {"header": header, "lattice": lattice, "cls": cls, "attrs": attrs}


# --- JSON layers (DATA-DESIGN A7 + contract update U6) -----------------------
# TEMPORARY: replace with the foundation's JSON-layer writer.

def write_json_layer(path: Path, *, layer: str, unit: str, origin: str, items: list[dict],
                     source: str, license: str, credit_ids: list[str], build: str,
                     extras: dict | None = None) -> dict:
    """Write a JSON layer in the shared envelope (U6) and return its manifest entry.

    Every item must carry ``id`` and an ``xyz_<unit>`` position. ``extras``
    are additional top-level fields (U2 tolerates and preserves them).
    """
    position_key = f"xyz_{unit}"
    seen = set()
    for item in items:
        if "id" not in item or position_key not in item:
            raise ValueError(f"{layer}: every item needs 'id' and '{position_key}'")
        if item["id"] in seen:
            raise ValueError(f"{layer}: duplicate id {item['id']}")
        seen.add(item["id"])
    envelope = {
        "layer": layer, "count": len(items), "unit": unit, "frame": FRAME, "origin": origin,
        "simulated": False, "source": source, "license": license,
        "credit_ids": list(credit_ids), "build": build,
    }
    envelope.update(extras or {})
    envelope["items"] = items
    # allow_nan=False: a NaN would be invalid JSON in the browser.
    data = json.dumps(envelope, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return {
        "id": layer, "path": path.name, "format": "json",
        "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(),
        "count": len(items), "layer": layer, "tier": 0, "fraction": None,
        "unit": unit, "origin": origin, "simulated": False,
        "license": license, "credit_ids": list(credit_ids),
    }


# --- Manifest fragment --------------------------------------------------------
# TEMPORARY: replace with tools.universe.meta once it defines how a builder
# hands its entries to the manifest.

def write_manifest_fragment(out_dir: Path, builder: str, *, files: list[dict], credits: dict,
                            accuracy: dict, attr_blocks: dict | None = None,
                            notes: dict | None = None) -> Path:
    """Write ``manifest-<builder>.json``: what meta.json needs from this builder.

    ``files`` are manifest entries as returned by the writers, ``credits`` maps
    credit id to {short, text, url, license}, ``accuracy`` maps layer to its
    public one-liner (DATA-DESIGN section 6), ``attr_blocks`` documents each
    named attribute block normatively (encode, decode, meaning).
    """
    fragment = {"builder": builder, "files": files, "credits": credits, "accuracy": accuracy}
    if attr_blocks:
        fragment["attr_blocks"] = attr_blocks
    if notes:
        fragment["notes"] = notes
    path = out_dir / f"manifest-{builder}.json"
    path.write_text(json.dumps(fragment, ensure_ascii=False, indent=1, allow_nan=False) + "\n", encoding="utf-8")
    return path


# --- Run environment (the dev and build workflows set these) ------------------

def build_id() -> str:
    """The build id written into headers.

    TEMPORARY: tools.universe.meta will define the id (date + hash of all
    inputs). Until then it is $UNIVERSE_BUILD, or "dev" for development runs.
    """
    return os.environ.get("UNIVERSE_BUILD", "dev")


def out_dir() -> Path:
    """Where a builder writes its files: $UNIVERSE_OUT, or ./out locally."""
    path = Path(os.environ.get("UNIVERSE_OUT", "out"))
    path.mkdir(parents=True, exist_ok=True)
    return path


def cache_dir() -> Path:
    """Where downloads are kept between runs: $UNIVERSE_CACHE, or ./.universe-cache."""
    path = Path(os.environ.get("UNIVERSE_CACHE", ".universe-cache")) / "nearby"
    path.mkdir(parents=True, exist_ok=True)
    return path
