"""SBF1: orbital elements of small Solar System bodies (FORMATS.md section 3).

Asteroids, trans-Neptunian objects and a few named showcase bodies, as
osculating heliocentric elements; the engine solves Kepler's equation for the
app's clock. js/universe/sbf.js is the decoder the app uses and must change
together with this file.

    offset  bytes  content
    0       4      magic "SBF1"
    4       4      uint32 LE  H, the header length (a multiple of 4)
    8       H      UTF-8 JSON header, padded with spaces
    8+H     16 N   N records, little-endian:
                     0  float32  a      semi-major axis, AU (> 0)
                     4  uint16   e      eccentricity = e_q / 65536     (so e < 1)
                     6  uint16   inc    inclination  = inc_q * 180 / 65535 deg
                     8  uint16   node   long. of ascending node = q * 360 / 65536 deg
                    10  uint16   peri   argument of perihelion  = q * 360 / 65536 deg
                    12  uint16   M      mean anomaly at epoch   = q * 360 / 65536 deg
                    14  uint8    H      absolute magnitude = H_q / 10 - 2; 255 = unknown
                    15  uint8    class  see CLASSES

Only closed orbits fit (e < 1). Bodies on hyperbolic paths belong in
spacecraft.json as state vectors.
"""

import hashlib
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from . import MAX_FILE_BYTES
from ._container import (FormatError, merge_extra, need_bool, need_int, need_keys, need_number,
                         need_str, only_keys, pack_header, unpack_header)
from .contract import BUILD_RE, FRAME_ECLIPTIC
from .upc import check_credit_ids

MAGIC = b'SBF1'
LAYER = 'smallbodies'
RECORD = np.dtype([('a', '<f4'), ('e', '<u2'), ('inc', '<u2'), ('node', '<u2'), ('peri', '<u2'),
                   ('M', '<u2'), ('H', 'u1'), ('cls', 'u1')])
assert RECORD.itemsize == 16

# Indexed by the class byte.
CLASSES = ('main_belt', 'neo', 'jupiter_trojan', 'hilda', 'centaur', 'classical_kbo',
           'resonant_tno', 'scattered_detached', 'showcase')
CLASS = {name: i for i, name in enumerate(CLASSES)}

E_SCALE = 1.0 / 65536.0            # eccentricity per count
INC_SCALE_DEG = 180.0 / 65535.0    # inclination per count: 0..180 inclusive
ANGLE_SCALE_DEG = 360.0 / 65536.0  # periodic angles per count: the uint16 wraps exactly
H_SCALE, H_OFFSET, H_UNKNOWN = 0.1, -2.0, 255

HEADER_KEYS = ('layer', 'count', 'epoch_tdb_jd', 'unit', 'frame', 'origin', 'classes', 'named',
               'simulated', 'source', 'license', 'credit_ids', 'build')


def check_header(h: dict) -> None:
    need_keys(h, HEADER_KEYS, 'SBF1 header')
    if h['layer'] != LAYER:
        raise FormatError(f'layer must be "{LAYER}", got {h["layer"]!r}')
    n = need_int(h['count'], 'count', 1, 2 ** 31 - 1)
    need_number(h['epoch_tdb_jd'], 'epoch_tdb_jd', 2400000.5, 2500000.5)
    if (h['unit'], h['frame'], h['origin']) != ('AU', FRAME_ECLIPTIC, 'heliocentre'):
        raise FormatError(f'unit, frame and origin must be "AU", "{FRAME_ECLIPTIC}", "heliocentre"')
    classes = h['classes']
    if not isinstance(classes, list) or len(classes) != len(CLASSES):
        raise FormatError(f'classes must list all {len(CLASSES)} classes')
    for i, c in enumerate(classes):
        if not isinstance(c, dict):
            raise FormatError(f'classes[{i}] must be an object')
        only_keys(c, ('id', 'key', 'count'), (), f'classes[{i}]')
        if c['id'] != i or c['key'] != CLASSES[i]:
            raise FormatError(f'classes[{i}] must be id {i}, key "{CLASSES[i]}"')
        need_int(c['count'], f'classes[{i}].count', 0)
    if sum(c['count'] for c in classes) != n:
        raise FormatError('class counts do not add up to count')
    named = h['named']
    if not isinstance(named, list):
        raise FormatError('named must be a list')
    last = -1
    for i, entry in enumerate(named):
        if not isinstance(entry, dict):
            raise FormatError(f'named[{i}] must be an object')
        only_keys(entry, ('index', 'name'), (), f'named[{i}]')
        if need_int(entry['index'], f'named[{i}].index', 0, n - 1) <= last:
            raise FormatError('named must be in ascending index order without repeats')
        last = entry['index']
        need_str(entry['name'], f'named[{i}].name')
    if need_bool(h['simulated'], 'simulated'):
        raise FormatError('a small-body file is never simulated')
    need_str(h['source'], 'source')
    need_str(h['license'], 'license')
    check_credit_ids(h['credit_ids'])
    need_str(h['build'], 'build', BUILD_RE)


@dataclass
class SmallBodies:
    """A decoded SBF1 file, bodies in file order (class, then H)."""
    header: dict
    records: np.ndarray        # structured, dtype RECORD: the stored integers

    @property
    def count(self) -> int:
        return len(self.records)

    @property
    def a(self):
        """Semi-major axis, AU (float32 as stored)."""
        return self.records['a']

    @property
    def e(self):
        return self.records['e'] * E_SCALE

    @property
    def inc_deg(self):
        return self.records['inc'] * INC_SCALE_DEG

    @property
    def node_deg(self):
        return self.records['node'] * ANGLE_SCALE_DEG

    @property
    def peri_deg(self):
        return self.records['peri'] * ANGLE_SCALE_DEG

    @property
    def M_deg(self):
        """Mean anomaly at header.epoch_tdb_jd."""
        return self.records['M'] * ANGLE_SCALE_DEG

    @property
    def H(self):
        """Absolute magnitude; NaN where unknown."""
        q = self.records['H']
        return np.where(q == H_UNKNOWN, np.nan, q * H_SCALE + H_OFFSET)

    @property
    def cls(self):
        return self.records['cls']

    def names(self) -> dict:
        """{record index: name} for the bodies the header names."""
        return {entry['index']: entry['name'] for entry in self.header['named']}


def quantise(*, a, e, inc_deg, node_deg, peri_deg, M_deg, H, cls) -> np.ndarray:
    """Elements (arrays of equal length) -> RECORD array, unsorted. Raises
    ValueError for anything the format cannot hold."""
    a = np.asarray(a, dtype=np.float64)
    n = len(a)
    cols = {k: np.asarray(v, dtype=np.float64) for k, v in
            (('e', e), ('inc', inc_deg), ('node', node_deg), ('peri', peri_deg), ('M', M_deg), ('H', H))}
    cls = np.asarray(cls)
    if any(c.shape != (n,) for c in cols.values()) or cls.shape != (n,):
        raise ValueError('all element arrays must have the same length')
    if not (np.isfinite(a).all() and (a > 0).all() and (a.astype(np.float32) < np.inf).all()):
        raise ValueError('semi-major axis must be positive and finite (closed orbits only)')
    for k in ('e', 'inc', 'node', 'peri', 'M'):
        if not np.isfinite(cols[k]).all():
            raise ValueError(f'{k} contains NaN or infinity')
    if (cols['e'] < 0).any() or (cols['e'] >= 1).any():
        raise ValueError('eccentricity must be in [0, 1): SBF1 holds closed orbits only')
    # A closed orbit within half a count of e = 1 keeps the largest code
    # rather than rounding up to 65536, which would not fit.
    e_q = np.minimum(np.rint(cols['e'] / E_SCALE), 65535)
    if (cols['inc'] < 0).any() or (cols['inc'] > 180).any():
        raise ValueError('inclination must be in [0, 180] degrees')
    if cls.dtype.kind not in 'ui' or (cls < 0).any() or (cls >= len(CLASSES)).any():
        raise ValueError(f'class must be an integer 0..{len(CLASSES) - 1}')
    rec = np.empty(n, dtype=RECORD)
    rec['a'] = a
    rec['e'] = e_q
    rec['inc'] = np.rint(cols['inc'] / INC_SCALE_DEG)
    for k in ('node', 'peri', 'M'):
        rec[k] = np.rint(np.mod(cols[k], 360.0) / ANGLE_SCALE_DEG).astype(np.int64) % 65536
    h_q = np.clip(np.rint((np.nan_to_num(cols['H']) - H_OFFSET) / H_SCALE), 0, H_UNKNOWN - 1)
    rec['H'] = np.where(np.isnan(cols['H']), H_UNKNOWN, h_q)
    rec['cls'] = cls
    return rec


def encode(*, a, e, inc_deg, node_deg, peri_deg, M_deg, H, cls, epoch_tdb_jd, names=None,
           source, license, credit_ids, build, extra=None) -> bytes:
    """Pack elements into SBF1 bytes.

    Angles in degrees, a in AU, H in magnitudes (NaN = unknown), cls from
    CLASS. names maps an input index to a display name. extra is a dict of
    further header fields, passed through. The bodies are sorted here
    (class, then H, then the remaining stored fields), so the bytes do not
    depend on the caller's order.
    """
    rec = quantise(a=a, e=e, inc_deg=inc_deg, node_deg=node_deg, peri_deg=peri_deg,
                   M_deg=M_deg, H=H, cls=cls)
    n = len(rec)
    if n == 0:
        raise ValueError('an SBF1 file holds at least one body')
    order = np.lexsort((rec['M'], rec['peri'], rec['node'], rec['inc'], rec['e'], rec['a'],
                        rec['H'], rec['cls']))
    rec = rec[order]
    position = np.empty(n, dtype=np.int64)
    position[order] = np.arange(n)
    named = sorted(((int(position[i]), name) for i, name in (names or {}).items()), key=lambda t: t[0])
    header = {
        'layer': LAYER, 'count': n, 'epoch_tdb_jd': float(epoch_tdb_jd),
        'unit': 'AU', 'frame': FRAME_ECLIPTIC, 'origin': 'heliocentre',
        'classes': [{'id': i, 'key': key, 'count': int((rec['cls'] == i).sum())}
                    for i, key in enumerate(CLASSES)],
        'named': [{'index': i, 'name': name} for i, name in named],
        'simulated': False, 'source': source, 'license': license,
        'credit_ids': list(credit_ids), 'build': build,
    }
    merge_extra(header, extra, 'SBF1 header')
    check_header(header)
    blob = pack_header(MAGIC, header) + rec.tobytes()
    if len(blob) > MAX_FILE_BYTES:
        raise ValueError(f'{len(blob)} bytes exceeds the {MAX_FILE_BYTES}-byte file limit')
    return blob


def write_sbf(path, **fields) -> dict:
    """encode(**fields) to `path`. Returns {'bytes', 'sha256', 'count'}."""
    blob = encode(**fields)
    Path(path).write_bytes(blob)
    return {'bytes': len(blob), 'sha256': hashlib.sha256(blob).hexdigest(), 'count': len(fields['a'])}


def decode(buf) -> SmallBodies:
    """Parse SBF1 bytes, checking everything. Raises FormatError."""
    data = bytes(buf)
    header, p = unpack_header(data, MAGIC)
    check_header(header)
    n = header['count']
    if len(data) != p + n * RECORD.itemsize:
        raise FormatError(f'length mismatch: {len(data)} bytes for {n} bodies '
                          f'(expected {p + n * RECORD.itemsize})')
    rec = np.frombuffer(data, dtype=RECORD, count=n, offset=p).copy()
    if not (np.isfinite(rec['a']).all() and (rec['a'] > 0).all()):
        raise FormatError('a semi-major axis is not positive and finite')
    if (rec['cls'] >= len(CLASSES)).any():
        raise FormatError('a body has an unassigned class')
    key = rec['cls'].astype(np.int64) * 256 + rec['H']
    if (key[1:] < key[:-1]).any():
        raise FormatError('bodies are not ordered by class, then H')
    for c in header['classes']:
        if int((rec['cls'] == c['id']).sum()) != c['count']:
            raise FormatError(f'header counts {c["count"]} bodies of class {c["key"]}, the records hold '
                              f'{int((rec["cls"] == c["id"]).sum())}')
    return SmallBodies(header, rec)


def read_sbf(path) -> SmallBodies:
    return decode(Path(path).read_bytes())
