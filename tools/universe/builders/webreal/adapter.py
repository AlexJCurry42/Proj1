"""The one place where the real-web builder touches the shared foundation.

Everything the builder needs from `tools/universe` (the cosmology, frame
matrices, sampling tiers, the UPC1 writer, manifest entries) and from the
shared classifier modules goes through the functions below, so the rest of the
package never imports the foundation directly.

TEMPORARY: the foundation package is not on the branch yet. Each block marked
TEMPORARY is a minimal stand-in written against DATA-DESIGN.md Part A and
CONTRACT-UPDATES.md; when the foundation lands the block's body becomes a call
into it and the stand-in is deleted. The function signatures stay.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import numpy as np

# ---------------------------------------------------------------------------
# Cosmology (A2): Planck 2018 TT,TE,EE+lowE+lensing, flat, with radiation and
# one 0.06 eV neutrino. TEMPORARY stand-in for tools.universe.cosmo.
# ---------------------------------------------------------------------------

C_KMS = 299792.458
H0_KMS_MPC = 67.36
_Z_GRID_MAX = 20.0


def _astropy_cosmology():
    import astropy.units as u
    from astropy.cosmology import FlatLambdaCDM
    # Om0 here excludes the massive neutrino (omega_nu h^2 = 0.000644) so that
    # the total matter density is Planck's 0.3153, as in docs/universe/work/cosmo.py.
    return FlatLambdaCDM(H0=H0_KMS_MPC, Om0=0.3153 - 0.000644 / 0.6736 ** 2, Tcmb0=2.7255,
                         Neff=3.046, m_nu=[0, 0, 0.06] * u.eV, Ob0=0.02237 / 0.6736 ** 2)


_distance_table: tuple[np.ndarray, np.ndarray] | None = None


def _table() -> tuple[np.ndarray, np.ndarray]:
    global _distance_table
    if _distance_table is None:
        # log(1+z) spacing fine enough that linear interpolation is exact to
        # better than 1e-3 Mpc everywhere below z = 20.
        grid = np.expm1(np.linspace(0.0, np.log1p(_Z_GRID_MAX), 20001))
        _distance_table = (grid, _astropy_cosmology().comoving_distance(grid).value)
    return _distance_table


def comoving_distance_mpc(z: np.ndarray) -> np.ndarray:
    """Comoving distance in Mpc for redshift(s) 0 <= z <= 20 (the one cosmology)."""
    grid, distance = _table()
    return np.interp(np.asarray(z, dtype=np.float64), grid, distance)


def redshift_at_distance(d_mpc: np.ndarray) -> np.ndarray:
    """Inverse of `comoving_distance_mpc`."""
    grid, distance = _table()
    return np.interp(np.asarray(d_mpc, dtype=np.float64), distance, grid)


# ---------------------------------------------------------------------------
# Frames (A1, Appendix B). TEMPORARY stand-in for tools.universe.frames.
# ---------------------------------------------------------------------------

# Rows are the Galactic axes expressed in ICRS (DATA-DESIGN.md Appendix B).
ICRS_TO_GALACTIC = np.array([
    [-0.0548756577126, -0.8734370519556, -0.4838350736167],
    [0.4941094371927, -0.4448297212233, 0.7469821839867],
    [-0.8676661375597, -0.1980763372730, 0.4559838136873]])


def unit_vectors(ra_deg: np.ndarray, dec_deg: np.ndarray) -> np.ndarray:
    """ICRS unit vectors, shape (N, 3): +X to RA 0, +Y to RA 90, +Z to the north pole."""
    ra, dec = np.radians(ra_deg), np.radians(dec_deg)
    cos_dec = np.cos(dec)
    return np.stack([cos_dec * np.cos(ra), cos_dec * np.sin(ra), np.sin(dec)], axis=-1)


def galactic_to_icrs_unit(l_deg: float, b_deg: float) -> np.ndarray:
    """ICRS unit vector of a Galactic direction."""
    l, b = np.radians(l_deg), np.radians(b_deg)
    galactic = np.array([np.cos(b) * np.cos(l), np.cos(b) * np.sin(l), np.sin(b)])
    return ICRS_TO_GALACTIC.T @ galactic


def galactic_lb(vectors: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Galactic longitude and latitude in degrees of ICRS unit vectors (N, 3)."""
    g = vectors @ ICRS_TO_GALACTIC.T
    return np.degrees(np.arctan2(g[:, 1], g[:, 0])) % 360.0, np.degrees(np.arcsin(np.clip(g[:, 2], -1, 1)))


# ---------------------------------------------------------------------------
# Sampling tiers (A6, U5). TEMPORARY stand-in for tools.universe.tiers.
# ---------------------------------------------------------------------------

TIER_EDGES = (0.0, 0.05, 0.10, 0.20, 0.40, 1.00)


def tier_uniform(uid: np.ndarray) -> np.ndarray:
    """The deterministic uniform number u in [0, 1) of a point, from its stable id."""
    return (uid >> np.uint64(11)).astype(np.float64) * (1.0 / (1 << 53))


# ---------------------------------------------------------------------------
# UPC1 point files (A3, A4, U3). TEMPORARY stand-in for tools.universe.upc.
# ---------------------------------------------------------------------------

LATTICE_LIMIT = 32767


def pack_cls(kind: np.ndarray, environment: np.ndarray, classified: np.ndarray,
             group_compressed: np.ndarray, measured_distance: np.ndarray,
             source: np.ndarray) -> np.ndarray:
    """The 16-bit attribute word of A4 with bit 7 = "environment classified" (U3)."""
    word = kind.astype(np.uint16) & 0x7
    word |= np.where(classified, environment.astype(np.uint16) & 0x3, 0).astype(np.uint16) << 3
    word |= group_compressed.astype(np.uint16) << 5
    word |= measured_distance.astype(np.uint16) << 6
    word |= classified.astype(np.uint16) << 7
    word |= (source.astype(np.uint16) & 0xF) << 8
    return word


def lattice_values(xyz: np.ndarray, center: tuple[float, float, float], step: float) -> np.ndarray:
    """Nearest int16 lattice triple of each position; raises if any falls outside."""
    values = np.rint((xyz - np.asarray(center)) / step)
    if np.abs(values).max(initial=0) > LATTICE_LIMIT:
        raise ValueError('positions exceed the int16 lattice range')
    return values.astype(np.int16)


def _morton_keys(lattice: np.ndarray) -> np.ndarray:
    """48-bit Morton key of (v + 32768) per axis, x in the lowest bit of each triple."""
    def spread(v: np.ndarray) -> np.ndarray:
        v = v.astype(np.uint64)
        v = (v | (v << np.uint64(16))) & np.uint64(0x0000FF0000FF)
        v = (v | (v << np.uint64(8))) & np.uint64(0x00F00F00F00F)
        v = (v | (v << np.uint64(4))) & np.uint64(0x0C30C30C30C3)
        v = (v | (v << np.uint64(2))) & np.uint64(0x249249249249)
        return v
    u = lattice.astype(np.int32) + 32768
    return spread(u[:, 0]) | (spread(u[:, 1]) << np.uint64(1)) | (spread(u[:, 2]) << np.uint64(2))


def _varints(values: np.ndarray) -> bytes:
    """LEB128 varints of non-negative integers below 2**21, vectorised."""
    values = values.astype(np.uint32)
    if values.max(initial=0) >= 1 << 21:
        raise ValueError('varint value out of the supported range')
    lengths = 1 + (values >= 1 << 7) + (values >= 1 << 14)
    ends = np.cumsum(lengths)
    out = np.zeros(int(ends[-1]) if len(ends) else 0, dtype=np.uint8)
    starts = ends - lengths
    out[starts] = (values & 0x7F) | np.where(lengths > 1, 0x80, 0)
    two = lengths > 1
    out[starts[two] + 1] = ((values[two] >> 7) & 0x7F) | np.where(lengths[two] > 2, 0x80, 0)
    three = lengths > 2
    out[starts[three] + 2] = (values[three] >> 14) & 0x7F
    return out.tobytes()


def _pad4(block: bytes) -> bytes:
    return block + b'\x00' * (-len(block) % 4)


def write_point_file(path: Path, header: dict, lattice: np.ndarray, cls: np.ndarray) -> dict:
    """Write one UPC1 file (Morton order, zigzag varint deltas, run-length `cls`).

    `header` supplies layer, tier, fraction, unit, frame, origin, lattice,
    simulated, source, license, credit_ids and build; count, order, posBytes
    and attrs are filled in here. Returns {bytes, sha256, decoded_sha256, count}.
    """
    order = np.argsort(_morton_keys(lattice), kind='stable')
    points = lattice[order].astype(np.int32)
    words = cls[order].astype(np.uint16)
    deltas = np.diff(points, axis=0, prepend=np.zeros((1, 3), dtype=np.int32))
    zigzag = ((deltas << 1) ^ (deltas >> 31)).astype(np.uint32).ravel()
    positions = _varints(zigzag)
    if len(words):
        breaks = np.flatnonzero(np.diff(words)) + 1
        starts = np.concatenate([[0], breaks])
        runs = np.diff(np.concatenate([starts, [len(words)]]))
        pairs = np.empty(2 * len(starts), dtype=np.uint32)
        pairs[0::2] = runs
        pairs[1::2] = words[starts]
        # Runs longer than the varint range are split so every value stays below 2**21.
        attribute = _varints(pairs) if runs.max() < 1 << 21 else _varints_long_runs(runs, words[starts])
    else:
        attribute = b''
    full = dict(header)
    full.update({'count': int(len(points)), 'order': 'morton', 'posBytes': len(positions),
                 'attrs': [{'name': 'cls', 'enc': 'rle-u16', 'bytes': len(attribute)}]})
    text = json.dumps(full, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    body = (b'UPC1' + len(text).to_bytes(4, 'little') + text + _pad4(positions) + _pad4(attribute))
    path.write_bytes(body)
    decoded = np.concatenate([points.astype(np.int16), words.view(np.int16)[:, None]], axis=1)
    return {'bytes': len(body), 'sha256': hashlib.sha256(body).hexdigest(),
            'decoded_sha256': hashlib.sha256(decoded.astype('<i2').tobytes()).hexdigest(),
            'count': int(len(points))}


def _varints_long_runs(runs: np.ndarray, values: np.ndarray) -> bytes:
    limit = (1 << 21) - 1
    pieces = []
    for run, value in zip(runs.tolist(), values.tolist()):
        while run > 0:
            pieces.extend((min(run, limit), value))
            run -= limit
    return _varints(np.asarray(pieces, dtype=np.uint32))


def read_point_file(path: Path) -> tuple[dict, np.ndarray, np.ndarray]:
    """Decode a UPC1 file to (header, lattice int16 (N, 3), cls uint16 (N,))."""
    data = path.read_bytes()
    if data[:4] != b'UPC1':
        raise ValueError(f'{path}: not a UPC1 file')
    header_len = int.from_bytes(data[4:8], 'little')
    header = json.loads(data[8:8 + header_len])
    count = header['count']
    raw = np.frombuffer(data, dtype=np.uint8, offset=8 + header_len, count=header['posBytes'])
    values = _read_varints(raw)
    if len(values) != 3 * count:
        raise ValueError(f'{path}: position block holds {len(values)} values, expected {3 * count}')
    deltas = (values >> 1).astype(np.int32) ^ -(values & 1).astype(np.int32)
    lattice = np.cumsum(deltas.reshape(-1, 3), axis=0).astype(np.int16)
    offset = 8 + header_len + header['posBytes'] + (-header['posBytes'] % 4)
    attr = header['attrs'][0]
    pairs = _read_varints(np.frombuffer(data, dtype=np.uint8, offset=offset, count=attr['bytes']))
    cls = np.repeat(pairs[1::2].astype(np.uint16), pairs[0::2])
    if len(cls) != count:
        raise ValueError(f'{path}: cls block decodes to {len(cls)} points, expected {count}')
    end = offset + attr['bytes'] + (-attr['bytes'] % 4)
    if end != len(data):
        raise ValueError(f'{path}: {len(data) - end} unexpected trailing bytes')
    return header, lattice, cls


def _read_varints(raw: np.ndarray) -> np.ndarray:
    last = (raw & 0x80) == 0
    ends = np.flatnonzero(last)
    starts = np.concatenate([[0], ends[:-1] + 1])
    index = np.arange(len(raw)) - np.repeat(starts, ends - starts + 1)
    shifted = (raw & 0x7F).astype(np.uint32) << (7 * index).astype(np.uint32)
    if not len(raw):
        return np.zeros(0, dtype=np.int64)
    return np.add.reduceat(shifted, starts).astype(np.int64)


# ---------------------------------------------------------------------------
# Manifest (A2, U4, U5). TEMPORARY stand-in for tools.universe.meta.
# ---------------------------------------------------------------------------

def manifest_entry(file_id: str, path: str, written: dict, layer: str, tier: int,
                   fraction: tuple[float, float], unit: str, origin: str,
                   license_text: str, credit_ids: list[str]) -> dict:
    """One `files` entry of meta.json for a UPC1 file this builder wrote."""
    return {'id': file_id, 'path': path, 'format': 'upc1', 'bytes': written['bytes'],
            'sha256': written['sha256'], 'decoded_sha256': written['decoded_sha256'],
            'count': written['count'], 'layer': layer, 'tier': tier,
            'fraction': list(fraction), 'unit': unit, 'origin': origin, 'simulated': False,
            'license': license_text, 'credit_ids': list(credit_ids)}


# ---------------------------------------------------------------------------
# Shared classifier modules owned by the simulated-fill engineer
# (tools/universe/builders/environment.py and cic.py). NOT YET ON THE BRANCH:
# the two functions below are the call sites and raise until they are wired.
# ---------------------------------------------------------------------------

class SharedModuleMissing(RuntimeError):
    """The shared environment / counts-in-cells module is not on the branch yet."""


def classify_environment(**kwargs):
    raise SharedModuleMissing('tools/universe/builders/environment.py is not on the branch yet')


def counts_in_cells(**kwargs):
    raise SharedModuleMissing('tools/universe/builders/cic.py is not on the branch yet')
