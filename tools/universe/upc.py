"""UPC1 ("Universe Point Chunk"): the one binary format for every point layer.

Specified in docs/universe/FORMATS.md section 2; js/universe/upc.js is the
decoder the app uses and must change together with this file.

    offset  bytes  content
    0       4      magic "UPC1"
    4       4      uint32 LE  H, the header length (a multiple of 4)
    8       H      UTF-8 JSON header, padded with spaces
    8+H     P      position block: per point three zigzag varints (dx, dy, dz),
                   deltas against the previous point in Morton order; the first
                   point's deltas are against (0, 0, 0). P = header.posBytes
    ...     0-3    zero bytes, to the next multiple of 4
    ...     A_i    attribute block i (header.attrs[i].bytes), then 0-3 zero bytes

A point is a signed int16 lattice triple v; its position is
lattice.center + v * lattice.step in the header's unit. attrs[0] is always
the 16-bit `cls` word (kind, environment, flags, survey), run-length coded.
Any number of further named blocks may follow, one byte per point ("u8"):
star files carry `abs_g` and `bp_rp`, the Milky Way model carries `comp`.
The header may carry fields beyond the required ones; `attr_scales` (how to
turn a block's bytes into physical values) and `schematic` are defined here.

Typical use by a builder:

    lattice = Lattice.fit(xyz_mpc, step=0.5, center=(0, 0, 0))
    v = lattice.quantise(xyz_mpc)
    cls = make_cls(kind, source=SOURCE['desi_dr1'], env=env)
    write_upc(path, layer='web_real', tier=0, fraction=(0, 0.05), unit='Mpc',
              origin='SSB', lattice=lattice, v=v, cls=cls, simulated=False,
              source='DESI DR1 ...', license='CC BY 4.0',
              credit_ids=['desi_dr1'], build=build_id)
"""

import hashlib
import math
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from . import MAX_FILE_BYTES
from ._container import (FormatError, merge_extra, need_bool, need_choice, need_int, need_keys,
                         need_number, need_str, need_vec3, only_keys, pack_header, unpack_header)
from .contract import BUILD_RE, FRAME_ICRS, ID_RE, ORIGINS, UNITS

MAGIC = b'UPC1'

# ------------------------------------------------------- the cls word ------
#
#   bits 0-2   kind
#   bits 3-4   environment (meaningful only when bit 7 is set)
#   bit  5     group-compressed: radial position moved to its group's distance
#   bit  6     distance is redshift-independent (standard candle or ruler)
#   bit  7     environment classified
#   bits 8-11  source (survey); 15 = SIMULATED
#   bits 12-15 reserved, zero
#
# Lists are indexed by the field's value; None marks an unassigned value,
# which no file may contain.

KINDS = ('galaxy', 'red_galaxy', 'blue_galaxy', 'quasar', 'star', 'star_cluster',
         'model_particle', None)
ENVIRONMENTS = ('void', 'wall', 'filament', 'node')
SOURCES = ('desi_dr1', 'sdss_dr17', '6dfgs', '2mrs', 'milliquas', '2dfgrs', 'gaia_dr3',
           'hipparcos', 'lvdb', 'model', 'phat', None, None, None, None, 'simulated')

KIND = {name: i for i, name in enumerate(KINDS) if name}
ENVIRONMENT = {name: i for i, name in enumerate(ENVIRONMENTS)}
SOURCE = {name: i for i, name in enumerate(SOURCES) if name}
SOURCE_SIMULATED = SOURCE['simulated']

_KIND_OK = np.array([k is not None for k in KINDS])
_SOURCE_OK = np.array([s is not None for s in SOURCES])


def make_cls(kind, *, source, env=None, group_compressed=False, distance_independent=False):
    """Build cls words (uint16) from fields; every argument broadcasts.

    env=None (the default) means "environment not classified": bits 3-4 and
    bit 7 stay zero. An integer env sets bit 7. For a mix, pass an array with
    -1 where a point is unclassified.
    """
    kind, source = np.asarray(kind, dtype=np.int64), np.asarray(source, dtype=np.int64)
    c = (kind & 7) | ((source & 15) << 8)
    if env is not None:
        env = np.asarray(env, dtype=np.int64)
        if ((env < -1) | (env > 3)).any():
            raise ValueError('env must be -1 (unclassified) or 0..3')
        c = c | np.where(env >= 0, (env << 3) | 0x80, 0)
    c = c | (np.asarray(group_compressed, dtype=bool).astype(np.int64) << 5)
    c = c | (np.asarray(distance_independent, dtype=bool).astype(np.int64) << 6)
    if (kind < 0).any() or (kind > 7).any() or (source < 0).any() or (source > 15).any():
        raise ValueError('kind must be 0..7 and source 0..15')
    c = np.atleast_1d(c).astype(np.uint16)
    check_cls(c)
    return c


def cls_kind(c):
    return np.asarray(c).astype(np.int64) & 7


def cls_env(c):
    """Environment 0..3. Only meaningful where cls_env_classified is true."""
    return (np.asarray(c).astype(np.int64) >> 3) & 3


def cls_group_compressed(c):
    return ((np.asarray(c).astype(np.int64) >> 5) & 1).astype(bool)


def cls_distance_independent(c):
    return ((np.asarray(c).astype(np.int64) >> 6) & 1).astype(bool)


def cls_env_classified(c):
    return ((np.asarray(c).astype(np.int64) >> 7) & 1).astype(bool)


def cls_source(c):
    return (np.asarray(c).astype(np.int64) >> 8) & 15


def cls_is_simulated(c):
    return cls_source(c) == SOURCE_SIMULATED


def check_cls(c) -> None:
    """Raise FormatError if any word uses a reserved bit or unassigned value."""
    c = np.asarray(c).astype(np.int64)
    if ((c < 0) | (c > 0xFFFF)).any():
        raise FormatError('cls value outside 16 bits')
    if (c >> 12).any():
        raise FormatError('cls reserved bits 12-15 are set')
    if not _KIND_OK[c & 7].all():
        raise FormatError('cls kind 7 is unassigned')
    if not _SOURCE_OK[(c >> 8) & 15].all():
        bad = np.unique(((c >> 8) & 15)[~_SOURCE_OK[(c >> 8) & 15]])
        raise FormatError(f'cls source value(s) {bad.tolist()} are unassigned')
    if (((c >> 7) & 1 == 0) & ((c >> 3) & 3 != 0)).any():
        raise FormatError('cls environment bits set on a point not marked classified (bit 7)')


# ----------------------------------------------------------- lattice -------

INT16_MIN, INT16_MAX = -32768, 32767


def _ceil_sig(x: float, digits: int = 3) -> float:
    """x rounded up to `digits` significant digits, as a short decimal."""
    e = math.floor(math.log10(x)) - digits + 1
    m = math.ceil(x / 10 ** e * (1 - 1e-12))
    return float(f'{m}e{e}')


@dataclass(frozen=True)
class Lattice:
    """position = center + v * step, v a signed int16 triple."""
    center: tuple
    step: float

    def __post_init__(self):
        c = tuple(float(x) + 0.0 for x in self.center)     # + 0.0 turns -0.0 into 0.0
        s = float(self.step)
        if len(c) != 3 or not all(math.isfinite(x) for x in c):
            raise ValueError(f'lattice centre must be three finite numbers, got {self.center!r}')
        if not (math.isfinite(s) and s > 0):
            raise ValueError(f'lattice step must be positive and finite, got {self.step!r}')
        object.__setattr__(self, 'center', c)
        object.__setattr__(self, 'step', s)

    @staticmethod
    def fit(xyz, step=None, center=None) -> 'Lattice':
        """Choose a lattice that holds every point of `xyz` (N x 3).

        center: given, or the mid-range of the points snapped to a multiple
                of the step (so the header carries short numbers).
        step:   given (and checked to reach every point), or the smallest
                3-significant-digit step whose int16 range covers the points.
        """
        xyz = _points(xyz)
        if len(xyz) == 0:
            raise ValueError('cannot fit a lattice to no points')
        lo, hi = xyz.min(axis=0), xyz.max(axis=0)
        mid = (lo + hi) / 2 if center is None else np.asarray(center, dtype=np.float64)
        reach = float(np.abs(xyz - mid).max())
        if step is None:
            # One step of slack covers the snap of the centre below.
            step = _ceil_sig(max(reach, 1e-300) / (INT16_MAX - 1))
        step = float(step)
        if center is None:
            mid = np.rint(mid / step) * step
        lattice = Lattice(tuple(float(f'{x:.12g}') for x in mid), step)
        mid = np.asarray(lattice.center)
        reach = float(np.abs(xyz - mid).max())
        if reach / step > INT16_MAX:
            raise ValueError(
                f'step {step} reaches {INT16_MAX * step:g} from the centre but the points extend '
                f'{reach:g}; the smallest usable step is {_ceil_sig(reach / (INT16_MAX - 1)):g}')
        return lattice

    def quantise(self, xyz) -> np.ndarray:
        """Nearest lattice triple for each point, int16 (N x 3). Raises if a
        point is not finite or lies outside the int16 range: nothing is
        clamped silently."""
        xyz = _points(xyz)
        if not np.isfinite(xyz).all():
            raise ValueError('positions contain NaN or infinity')
        q = np.rint((xyz - np.asarray(self.center)) / self.step)
        if len(q) and (q.min() < INT16_MIN or q.max() > INT16_MAX):
            n = int(((q < INT16_MIN) | (q > INT16_MAX)).any(axis=1).sum())
            raise ValueError(f'{n} point(s) fall outside the lattice (step {self.step}, centre {self.center})')
        return q.astype(np.int16)

    def positions(self, v) -> np.ndarray:
        """float64 positions (N x 3) of lattice triples."""
        return np.asarray(self.center) + np.asarray(v, dtype=np.float64) * self.step


def quantisation_error(lattice: Lattice, xyz) -> dict:
    """How far quantising moves the points, against the guaranteed bounds
    (step/2 per axis, sqrt(3)/2 * step in 3-D)."""
    xyz = _points(xyz)
    d = lattice.positions(lattice.quantise(xyz)) - xyz
    r = np.sqrt((d * d).sum(axis=1))
    return {
        'step': lattice.step,
        'max_axis': float(np.abs(d).max()) if len(d) else 0.0,
        'max_3d': float(r.max()) if len(d) else 0.0,
        'rms_3d': float(np.sqrt((r * r).mean())) if len(d) else 0.0,
        'bound_axis': lattice.step / 2,
        'bound_3d': lattice.step * math.sqrt(3) / 2,
    }


def _points(xyz) -> np.ndarray:
    xyz = np.asarray(xyz, dtype=np.float64)
    if xyz.ndim != 2 or xyz.shape[1] != 3:
        raise ValueError(f'expected an N x 3 array of positions, got shape {xyz.shape}')
    return xyz


# ------------------------------------------------------- Morton order ------

def _spread(x: np.ndarray) -> np.ndarray:
    """16-bit values -> their bits spaced three apart (uint64)."""
    x = x.astype(np.uint64)
    x = (x | (x << np.uint64(16))) & np.uint64(0x0000FF0000FF)
    x = (x | (x << np.uint64(8))) & np.uint64(0x00F00F00F00F)
    x = (x | (x << np.uint64(4))) & np.uint64(0x0C30C30C30C3)
    x = (x | (x << np.uint64(2))) & np.uint64(0x249249249249)
    return x


def morton_keys(v) -> np.ndarray:
    """48-bit Morton key of each lattice triple: bit i of (x + 32768) lands at
    key bit 3i, of y at 3i + 1, of z at 3i + 2."""
    u = (np.asarray(v, dtype=np.int64) + 32768)
    return _spread(u[:, 0]) | (_spread(u[:, 1]) << np.uint64(1)) | (_spread(u[:, 2]) << np.uint64(2))


# ------------------------------------------------------------ varints ------

def _varint_encode(u: np.ndarray) -> np.ndarray:
    """LEB128: 7 bits per byte, low group first, high bit = more follows."""
    u = np.ascontiguousarray(u, dtype=np.uint64)
    if u.size == 0:
        return np.empty(0, dtype=np.uint8)
    n = np.ones(u.shape, dtype=np.int64)
    rest = u >> np.uint64(7)
    while rest.any():
        n += rest != 0
        rest = rest >> np.uint64(7)
    ends = np.cumsum(n)
    starts = ends - n
    out = np.empty(int(ends[-1]), dtype=np.uint8)
    for k in range(int(n.max())):
        m = n > k
        byte = ((u[m] >> np.uint64(7 * k)) & np.uint64(0x7F)).astype(np.uint8)
        byte[n[m] > k + 1] |= 0x80
        out[starts[m] + k] = byte
    return out


def _varint_decode(b: np.ndarray, max_bytes: int, what: str) -> np.ndarray:
    if b.size == 0:
        return np.empty(0, dtype=np.uint64)
    last = (b & 0x80) == 0
    if not last[-1]:
        raise FormatError(f'{what}: block ends inside a varint')
    ends = np.flatnonzero(last)
    starts = np.concatenate(([0], ends[:-1] + 1))
    n = ends - starts + 1
    if int(n.max()) > max_bytes:
        raise FormatError(f'{what}: varint longer than {max_bytes} bytes')
    if ((n > 1) & (b[ends] == 0)).any():
        # A final byte of zero adds nothing: the writer never emits it, so
        # one content has exactly one encoding (and one sha256).
        raise FormatError(f'{what}: varint with a redundant zero byte (not the shortest form)')
    out = np.zeros(len(n), dtype=np.uint64)
    for k in range(int(n.max())):
        m = n > k
        out[m] |= (b[starts[m] + k].astype(np.uint64) & np.uint64(0x7F)) << np.uint64(7 * k)
    return out


def _encode_positions(v: np.ndarray) -> bytes:
    d = np.diff(v.astype(np.int64), axis=0, prepend=np.zeros((1, 3), dtype=np.int64)).ravel()
    zz = ((d << 1) ^ (d >> 63)).astype(np.uint64)
    return _varint_encode(zz).tobytes()


def _decode_positions(block: np.ndarray, count: int) -> np.ndarray:
    zz = _varint_decode(block, 3, 'position block')
    if len(zz) != 3 * count:
        raise FormatError(f'position block holds {len(zz)} varints, expected {3 * count} for {count} points')
    zz = zz.astype(np.int64)
    d = (zz >> 1) ^ -(zz & 1)
    q = np.cumsum(d.reshape(count, 3), axis=0)
    if count and (q.min() < INT16_MIN or q.max() > INT16_MAX):
        raise FormatError('position block leaves the int16 lattice range')
    return q.astype(np.int16)


def _encode_rle(values: np.ndarray) -> bytes:
    values = np.asarray(values, dtype=np.uint64)
    if values.size == 0:
        return b''
    change = np.flatnonzero(values[1:] != values[:-1]) + 1
    starts = np.concatenate(([0], change))
    runs = np.diff(np.concatenate((starts, [len(values)])))
    pairs = np.empty(2 * len(starts), dtype=np.uint64)
    pairs[0::2] = runs
    pairs[1::2] = values[starts]
    return _varint_encode(pairs).tobytes()


def _decode_rle(block: np.ndarray, count: int, name: str) -> np.ndarray:
    pairs = _varint_decode(block, 5, f'attribute "{name}"')
    if len(pairs) % 2:
        raise FormatError(f'attribute "{name}": a run length without a value')
    runs, values = pairs[0::2], pairs[1::2]
    if (runs == 0).any():
        raise FormatError(f'attribute "{name}": zero-length run')
    if (values[1:] == values[:-1]).any():
        raise FormatError(f'attribute "{name}": two consecutive runs hold the same value')
    if (values > 0xFFFF).any():
        raise FormatError(f'attribute "{name}": value above 16 bits')
    if int(runs.sum()) != count:
        raise FormatError(f'attribute "{name}": runs cover {int(runs.sum())} points, expected {count}')
    return np.repeat(values.astype(np.uint16), runs.astype(np.int64))


# -------------------------------------------------------------- header -----

HEADER_KEYS = ('layer', 'tier', 'fraction', 'count', 'unit', 'frame', 'origin', 'lattice',
               'order', 'posBytes', 'attrs', 'simulated', 'source', 'license', 'credit_ids', 'build')

# Attribute blocks in use, and how their bytes map to values (FORMATS.md 2.6).
SCALE_ABS_G = {'min': -5.0, 'max': 20.0, 'max_bin': 255}                    # absolute G magnitude
SCALE_BP_RP = {'min': -0.5, 'max': 4.5, 'max_bin': 254, 'missing': 255}     # Gaia BP-RP colour
MILKYWAY_COMPONENTS = ('thin_disc', 'thick_disc', 'bar_bulge', 'spiral_arm', 'halo',
                       'globular_cluster')                                   # values of `comp`


def check_fraction(fraction, what='fraction'):
    """None, or [lo, hi] with 0 <= lo < hi <= 1."""
    if fraction is None:
        return None
    if (not isinstance(fraction, (list, tuple)) or len(fraction) != 2
            or not all(isinstance(f, (int, float)) and not isinstance(f, bool) for f in fraction)
            or not 0 <= fraction[0] < fraction[1] <= 1):
        raise FormatError(f'{what} must be null or [lo, hi] with 0 <= lo < hi <= 1, got {fraction!r}')
    return fraction


def check_credit_ids(ids, what='credit_ids'):
    if (not isinstance(ids, list) or not ids or len(set(ids)) != len(ids)
            or not all(isinstance(i, str) and ID_RE.fullmatch(i) for i in ids)):
        raise FormatError(f'{what} must be a non-empty list of distinct ids, got {ids!r}')
    return ids


def check_scale(scale, what='scale') -> None:
    """One attr_scales entry: {min, max, max_bin} and optionally missing.

    value = min + bin / max_bin * (max - min) for bin <= max_bin; a bin equal
    to `missing` means "not measured". missing lies above max_bin so that no
    bin is both a value and a gap.
    """
    if not isinstance(scale, dict):
        raise FormatError(f'{what} must be an object')
    only_keys(scale, ('min', 'max', 'max_bin'), ('missing',), what)
    if not need_number(scale['min'], f'{what}.min') < need_number(scale['max'], f'{what}.max'):
        raise FormatError(f'{what}: min must be below max')
    need_int(scale['max_bin'], f'{what}.max_bin', 1, 255)
    if 'missing' in scale:
        need_int(scale['missing'], f'{what}.missing', scale['max_bin'] + 1, 255)


def check_header(h: dict) -> None:
    """Every required field of a UPC1 header and the two defined extras, or
    FormatError naming the bad one. Other extra fields are left alone."""
    need_keys(h, HEADER_KEYS, 'UPC1 header')
    need_str(h['layer'], 'layer', ID_RE)
    need_int(h['tier'], 'tier', 0)
    check_fraction(h['fraction'])
    need_int(h['count'], 'count', 1, 2 ** 31 - 1)
    need_choice(h['unit'], UNITS, 'unit')
    if h['frame'] != FRAME_ICRS:
        raise FormatError(f'frame must be "{FRAME_ICRS}", got {h["frame"]!r}')
    need_choice(h['origin'], ORIGINS, 'origin')
    if not isinstance(h['lattice'], dict):
        raise FormatError('lattice must be an object')
    only_keys(h['lattice'], ('center', 'step'), (), 'lattice')
    need_vec3(h['lattice']['center'], 'lattice.center')
    if need_number(h['lattice']['step'], 'lattice.step') <= 0:
        raise FormatError(f'lattice.step must be positive, got {h["lattice"]["step"]!r}')
    if h['order'] != 'morton':
        raise FormatError(f'order must be "morton", got {h["order"]!r}')
    need_int(h['posBytes'], 'posBytes', 3 * h['count'], 9 * h['count'])
    attrs = h['attrs']
    if not isinstance(attrs, list) or not attrs:
        raise FormatError('attrs must be a non-empty list')
    names = []
    for i, a in enumerate(attrs):
        if not isinstance(a, dict):
            raise FormatError(f'attrs[{i}] must be an object')
        only_keys(a, ('name', 'enc', 'bytes'), (), f'attrs[{i}]')
        names.append(need_str(a['name'], f'attrs[{i}].name', ID_RE))
        need_int(a['bytes'], f'attrs[{i}].bytes', 1)
        if i == 0:
            if (a['name'], a['enc']) != ('cls', 'rle-u16'):
                raise FormatError('attrs[0] must be the cls word: {"name": "cls", "enc": "rle-u16"}')
        elif a['enc'] != 'u8':
            raise FormatError(f'attribute "{a["name"]}": every block after cls is "u8", got {a["enc"]!r}')
        elif a['bytes'] != h['count']:
            raise FormatError(f'attribute "{a["name"]}" is one byte per point, but its block is '
                              f'{a["bytes"]} bytes for {h["count"]} points')
    if len(set(names)) != len(names):
        raise FormatError('attribute names repeat')
    need_bool(h['simulated'], 'simulated')
    need_str(h['source'], 'source')
    need_str(h['license'], 'license')
    check_credit_ids(h['credit_ids'])
    need_str(h['build'], 'build', BUILD_RE)
    if 'schematic' in h:
        need_bool(h['schematic'], 'schematic')
    if 'attr_scales' in h:
        scales = h['attr_scales']
        if not isinstance(scales, dict):
            raise FormatError('attr_scales must be an object')
        u8_names = set(names[1:])
        for name, scale in scales.items():
            if name not in u8_names:
                raise FormatError(f'attr_scales names "{name}", which is not a u8 attribute of this file')
            check_scale(scale, f'attr_scales.{name}')


def _check_bins(header: dict, name: str, values: np.ndarray) -> None:
    """Stored bytes of a scaled attribute are values (<= max_bin) or the
    missing marker, nothing else."""
    scale = header.get('attr_scales', {}).get(name)
    if scale is None:
        return
    bad = values > scale['max_bin']
    if 'missing' in scale:
        bad &= values != scale['missing']
    if bad.any():
        raise FormatError(f'attribute "{name}" holds {int(bad.sum())} byte(s) above max_bin '
                          f'{scale["max_bin"]} that are not the missing marker')


# ---------------------------------------------------------------- data -----

@dataclass(frozen=True)
class Attr:
    """A further per-point attribute, stored after cls: one byte per point
    (values 0..255, see to_bins)."""
    name: str
    values: np.ndarray


def to_bins(values, scale: dict) -> np.ndarray:
    """Physical values -> bytes under an attr_scales entry. Values outside
    [min, max] are clipped to the ends; NaN becomes the missing marker (and
    is refused if the scale has none)."""
    check_scale(scale)
    x = np.asarray(values, dtype=np.float64)
    gap = np.isnan(x)
    if gap.any() and 'missing' not in scale:
        raise ValueError('NaN in an attribute whose scale has no missing marker')
    unit = np.clip((np.where(gap, scale['min'], x) - scale['min']) / (scale['max'] - scale['min']), 0, 1)
    return np.where(gap, scale.get('missing', 0), np.rint(unit * scale['max_bin'])).astype(np.uint8)


def from_bins(bins, scale: dict) -> np.ndarray:
    """Bytes -> physical values (NaN where missing)."""
    check_scale(scale)
    b = np.asarray(bins).astype(np.float64)
    out = scale['min'] + b / scale['max_bin'] * (scale['max'] - scale['min'])
    if 'missing' in scale:
        out[b == scale['missing']] = np.nan
    return out


@dataclass
class PointFile:
    """A decoded UPC1 file, points in file (Morton) order."""
    header: dict
    v: np.ndarray                      # int16, N x 3
    cls: np.ndarray                    # uint16, N
    attrs: dict = field(default_factory=dict)   # name -> uint8 array, N (cls is not in here)

    @property
    def count(self) -> int:
        return len(self.cls)

    @property
    def lattice(self) -> Lattice:
        return Lattice(tuple(self.header['lattice']['center']), self.header['lattice']['step'])

    def positions(self) -> np.ndarray:
        """float64 positions in the header's unit."""
        return self.lattice.positions(self.v)

    def values(self, name: str) -> np.ndarray:
        """A scaled attribute in physical units (NaN where not measured)."""
        return from_bins(self.attrs[name], self.header['attr_scales'][name])

    def packed(self) -> np.ndarray:
        """int16 N x 4 of x, y, z, cls: `points` as parseUPC returns it in
        JavaScript."""
        out = np.empty((self.count, 4), dtype='<i2')
        out[:, :3] = self.v
        out[:, 3] = self.cls.astype('<i2')
        return out

    def decoded_sha256(self) -> str:
        """Digest of the decoded content, independent of how it was packed:
        sha256 over packed() as little-endian int16, then the N bytes of each
        further attribute in header order. tools/universe/check_build.mjs
        computes the same from parseUPC's output."""
        h = hashlib.sha256(self.packed().tobytes())
        for a in self.header['attrs'][1:]:
            h.update(self.attrs[a['name']].tobytes())
        return h.hexdigest()


# -------------------------------------------------------------- writer -----

def encode(*, layer, tier, fraction, unit, origin, lattice: Lattice, v, cls, simulated,
           source, license, credit_ids, build, attrs=(), extra=None) -> bytes:
    """Pack points into UPC1 bytes.

    v     int16 lattice triples, N x 3 (Lattice.quantise), in any order
    cls   N cls words (make_cls)
    attrs further per-point attributes (Attr), in the order they are stored
    extra further header fields, passed through: attr_scales and schematic
          are checked, anything else is carried as given

    The points are sorted here: by Morton key, ties by cls and then by each
    further attribute, so the bytes do not depend on the caller's order.
    Raises ValueError for arguments that cannot be stored and FormatError if
    the result would break a format rule (the simulated agreement included).
    """
    v = np.asarray(v)
    if v.ndim != 2 or v.shape[1] != 3 or v.dtype != np.int16:
        raise ValueError(f'v must be an int16 N x 3 array (use Lattice.quantise), got {v.dtype} {v.shape}')
    n = len(v)
    if n == 0:
        raise ValueError('a UPC1 file holds at least one point')
    cls = np.asarray(cls)
    if cls.shape != (n,) or cls.dtype.kind not in 'ui':
        raise ValueError(f'cls must be {n} integers, got {cls.dtype} {cls.shape}')
    check_cls(cls)
    cls = cls.astype(np.uint16)
    columns = []
    for a in attrs:
        values = np.asarray(a.values)
        if values.shape != (n,) or values.dtype.kind not in 'ui' or values.min() < 0 or values.max() > 255:
            raise ValueError(f'attribute "{a.name}" must be {n} integers in 0..255')
        columns.append(values.astype(np.uint8))

    # np.lexsort sorts by its LAST key first.
    order = np.lexsort(tuple(reversed(columns)) + (cls, morton_keys(v)))
    v, cls, columns = v[order], cls[order], [c[order] for c in columns]

    position_block = _encode_positions(v)
    blocks = [_encode_rle(cls)]
    descriptors = [{'name': 'cls', 'enc': 'rle-u16', 'bytes': len(blocks[0])}]
    for a, values in zip(attrs, columns):
        blocks.append(values.tobytes())
        descriptors.append({'name': a.name, 'enc': 'u8', 'bytes': n})

    header = {
        'layer': layer, 'tier': tier,
        'fraction': None if fraction is None else [float(fraction[0]), float(fraction[1])],
        'count': n, 'unit': unit, 'frame': FRAME_ICRS, 'origin': origin,
        'lattice': {'center': list(lattice.center), 'step': lattice.step},
        'order': 'morton', 'posBytes': len(position_block), 'attrs': descriptors,
        'simulated': simulated, 'source': source, 'license': license,
        'credit_ids': list(credit_ids), 'build': build,
    }
    merge_extra(header, extra, 'UPC1 header')
    check_header(header)
    _check_simulated(simulated, cls)
    for a, values in zip(attrs, columns):
        _check_bins(header, a.name, values)

    out = bytearray(pack_header(MAGIC, header))
    for block in [position_block] + blocks:
        out += block
        out += b'\0' * (-len(out) % 4)
    if len(out) > MAX_FILE_BYTES:
        raise ValueError(f'{len(out)} bytes exceeds the {MAX_FILE_BYTES}-byte file limit: '
                         'split the layer into more fraction tiers')
    return bytes(out)


def write_upc(path, **fields) -> dict:
    """encode(**fields) to `path`. Returns {'bytes', 'sha256', 'count'}."""
    blob = encode(**fields)
    Path(path).write_bytes(blob)
    return {'bytes': len(blob), 'sha256': hashlib.sha256(blob).hexdigest(), 'count': len(fields['v'])}


def _check_simulated(simulated: bool, cls: np.ndarray) -> None:
    """The agreement rule: a file is simulated if and only if EVERY point
    carries source 15, and real if and only if NONE does."""
    n_sim = int(cls_is_simulated(cls).sum())
    if simulated and n_sim != len(cls):
        raise FormatError(f'header says simulated, but {len(cls) - n_sim} of {len(cls)} points '
                          'do not carry source 15')
    if not simulated and n_sim:
        raise FormatError(f'header says not simulated, but {n_sim} point(s) carry source 15 (SIMULATED)')


# -------------------------------------------------------------- reader -----

def decode(buf) -> PointFile:
    """Parse UPC1 bytes, checking everything. Raises FormatError."""
    data = np.frombuffer(bytes(buf), dtype=np.uint8)
    header, p = unpack_header(data, MAGIC)
    check_header(header)
    n = header['count']

    def take(nbytes, what):
        nonlocal p
        if p + nbytes > len(data):
            raise FormatError(f'truncated: {what} needs {nbytes} bytes at offset {p}, file has {len(data)}')
        block = data[p:p + nbytes]
        p += nbytes
        pad = -p % 4
        if p + pad > len(data):
            raise FormatError(f'truncated: padding after {what} is missing')
        if data[p:p + pad].any():
            raise FormatError(f'padding after {what} is not zero')
        p += pad
        return block

    v = _decode_positions(take(header['posBytes'], 'the position block'), n)
    keys = morton_keys(v)
    if (keys[1:] < keys[:-1]).any():
        raise FormatError('points are not in Morton order')

    columns = {}
    for a in header['attrs']:
        block = take(a['bytes'], f'attribute "{a["name"]}"')
        columns[a['name']] = _decode_rle(block, n, 'cls') if a['name'] == 'cls' else block.copy()
        _check_bins(header, a['name'], columns[a['name']])
    if p != len(data):
        raise FormatError(f'{len(data) - p} unexpected byte(s) after the last attribute block')

    cls = columns.pop('cls')
    check_cls(cls)
    _check_simulated(header['simulated'], cls)
    return PointFile(header, v, cls, columns)


def read_upc(path) -> PointFile:
    return decode(Path(path).read_bytes())
