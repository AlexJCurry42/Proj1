"""The JSON layer files (docs/universe/FORMATS.md section 6).

Six small layers are plain JSON: named stars, the Local Volume, clusters,
named structures, landmarks and spacecraft. Each file is one envelope with
the same provenance fields a UPC1 header has, and an `items` list whose
schema depends on the layer:

    { "layer": "clusters", "count": 8, "unit": "Mpc", "frame": "ICRS",
      "origin": "SSB", "simulated": false, "source": "...", "license": "...",
      "credit_ids": ["..."], "build": "u-...", "items": [ {...}, ... ] }

write_layer() fills the envelope from the layer's entry in contract.LAYERS
and refuses anything check_layer() would reject, so a builder cannot write a
file a reader will not accept. Besides types and required fields the checks
compare redundant fields with each other: xyz with (ra, dec, distance), and
distance, lookback time and age with the redshift under the one cosmology.
"""

import json
import re
from pathlib import Path

import numpy as np

from . import cosmo, frames
from ._container import (FormatError, canonical_json, is_int, is_number, merge_extra, need_bool,
                         need_int, need_keys, need_number, need_str, need_vec3)
from .contract import BUILD_RE, FRAME_ICRS, LAYERS
from .upc import check_credit_ids

# Item ids: lower-case, stable across builds, unique within their file. A
# "catalogue:key" form (lvdb:m31, cluster:coma) is recommended, not required.
ITEM_ID_RE = re.compile(r'[a-z0-9][a-z0-9_.:+-]{0,63}')
DATE_RE = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}')
DIGITS_RE = re.compile(r'[0-9]{1,20}')

LOCALVOLUME_KINDS = ('spiral', 'elliptical', 'irregular', 'dwarf_spheroidal', 'dwarf_irregular',
                     'ultra_faint', 'globular_cluster', 'host')
Z_KINDS = ('spectroscopic', 'photometric', 'unrecorded')  # unrecorded: a literature z, method not stated
LANDMARK_Z_KINDS = Z_KINDS + ('candidate',)
STRUCTURE_TYPES = ('group', 'cluster', 'supercluster', 'wall', 'filament', 'void', 'basin',
                   'proto-supercluster', 'ring', 'shell')
STATUSES = ('established', 'debated', 'single-study', 'model-derived')
LANDMARK_CATEGORIES = ('record', 'famous')
POS_QUALITIES = ('published', 'from-designation')
BLURB_MAX = 200

ENVELOPE_KEYS = ('layer', 'count', 'unit', 'frame', 'origin', 'simulated', 'source', 'license',
                 'credit_ids', 'build', 'items')


# ------------------------------------------------------ field checkers -----
# A checker takes (value, what) and raises FormatError. `what` names the field.

def number(lo=None, hi=None, above=None):
    def check(x, what):
        need_number(x, what, lo, hi)
        if above is not None and not x > above:
            raise FormatError(f'{what} must be greater than {above}, got {x!r}')
    return check


def integer(lo=None, hi=None):
    return lambda x, what: need_int(x, what, lo, hi)


def text(max_len=None, pattern=None):
    def check(x, what):
        need_str(x, what, pattern)
        if max_len is not None and len(x) > max_len:
            raise FormatError(f'{what} is {len(x)} characters, the limit is {max_len}')
    return check


def choice(*choices):
    def check(x, what):
        if not isinstance(x, str) or x not in choices:
            raise FormatError(f'{what} must be one of {", ".join(choices)}, got {x!r}')
    return check


def nullable(inner):
    return lambda x, what: None if x is None else inner(x, what)


def list_of(inner, min_len=1):
    def check(x, what):
        if not isinstance(x, list) or len(x) < min_len:
            raise FormatError(f'{what} must be a list of at least {min_len}')
        for i, e in enumerate(x):
            inner(e, f'{what}[{i}]')
    return check


def vec3(x, what):
    need_vec3(x, what)


def error_pair(x, what):
    if not isinstance(x, list) or len(x) != 2 or not all(is_number(e) and e >= 0 for e in x):
        raise FormatError(f'{what} must be [minus, plus], both >= 0, got {x!r}')


DEC = number(-90, 90)


def ra(x, what):
    need_number(x, what, 0)
    if not x < 360:
        raise FormatError(f'{what} must be in [0, 360), got {x!r}')


def check_fields(obj, fields: dict, what: str):
    if not isinstance(obj, dict):
        raise FormatError(f'{what} must be an object')
    need_keys(obj, tuple(fields), what)
    for key, checker in fields.items():
        checker(obj[key], f'{what}.{key}')


# -------------------------------------------------- consistency checks -----

def _close_xyz(xyz, ra_deg, dec_deg, dist, what):
    """xyz must be (ra, dec, dist) to rounding: 0.05% of the distance plus
    5e-4 in the file's unit."""
    want = frames.radec_to_xyz(ra_deg, dec_deg, dist)
    off = float(np.abs(np.asarray(xyz, dtype=np.float64) - want).max())
    if off > 5e-4 * dist + 5e-4:
        raise FormatError(f'{what}: xyz {xyz} is {off:.4g} away from the position of ra, dec and '
                          f'distance {[round(float(c), 4) for c in want]}')


def _z_window(z):
    """The redshifts a heliocentric z can become in the CMB frame, or the
    reverse: files may carry either (FORMATS.md 6.1)."""
    shift = cosmo.CMB_FRAME_MAX_SHIFT * (1.0 + z)
    return max(z - shift, 0.0), z + shift


def _consistent_with_redshift(value, z, function, slack, what, label):
    lo, hi = sorted((function(_z_window(z)[0]), function(_z_window(z)[1])))
    if not lo - slack <= value <= hi + slack:
        raise FormatError(f'{what}: {label} {value} does not follow from z = {z} '
                          f'(expected {lo:.5g} to {hi:.5g})')


def _ascending(items, key, what):
    values = [key(it) for it in items]
    if any(b < a for a, b in zip(values, values[1:])):
        raise FormatError(f'{what} must be in ascending order')


# ---------------------------------------------------- per-layer schemas ----

STARS_NAMED_FIELDS = {
    'id': text(pattern=ITEM_ID_RE), 'name': text(), 'ra': ra, 'dec': DEC,
    'dist_pc': number(above=0), 'xyz_pc': vec3,
    'gaia_dr3': nullable(text(pattern=DIGITS_RE)),    # a string: the id exceeds 2^53
    'hip': nullable(integer(1)), 'mag_v': nullable(number()), 'ref': text(),
}

LOCALVOLUME_FIELDS = {
    'id': text(pattern=ITEM_ID_RE), 'name': text(), 'kind': choice(*LOCALVOLUME_KINDS),
    'ra': ra, 'dec': DEC, 'dist_kpc': number(above=0), 'dist_err_kpc': nullable(error_pair),
    'dist_method': nullable(text()), 'dist_ref': nullable(text()), 'host': text(),
    'MV': nullable(number()), 'rhalf_arcmin': nullable(number(above=0)),
    'ellipticity': nullable(number(0, 1)), 'pa_deg': nullable(number()),
    'xyz_Mpc': vec3, 'ref': text(),
}

CLUSTERS_FIELDS = {
    'id': text(pattern=ITEM_ID_RE), 'names': list_of(text()), 'ra': ra, 'dec': DEC,
    'z': number(0), 'z_kind': choice(*Z_KINDS), 'dc_Mpc': number(above=0),
    'dist_ref': nullable(text()),
    'M500_1e14Msun': nullable(number(above=0)), 'M500_ref': nullable(text()),
    'catalogs': list_of(text()), 'xyz_Mpc': vec3,
}

STRUCTURES_FIELDS = {
    'id': text(pattern=ITEM_ID_RE), 'name': text(), 'type': choice(*STRUCTURE_TYPES),
    'status': choice(*STATUSES),
    'center': lambda x, what: check_fields(x, {'ra': ra, 'dec': DEC, 'dc_Mpc': number(above=0)}, what),
    'xyz_Mpc': vec3, 'shape': lambda x, what: _check_shape(x, what),
    'extent_note': text(), 'refs': list_of(text()), 'blurb': text(BLURB_MAX),
}

LANDMARKS_FIELDS = {
    'id': text(pattern=ITEM_ID_RE), 'name': text(), 'category': choice(*LANDMARK_CATEGORIES),
    'record': nullable(text()), 'z': number(0), 'z_kind': choice(*LANDMARK_Z_KINDS),
    'ra': ra, 'dec': DEC, 'pos_quality': choice(*POS_QUALITIES),
    'dc_Mpc': number(above=0), 'lookback_Gyr': number(above=0), 'age_then_Myr': number(above=0),
    'as_of': text(pattern=DATE_RE), 'refs': list_of(text()), 'blurb': text(BLURB_MAX),
    'xyz_Mpc': vec3,
}

SPACECRAFT_FIELDS = {
    'id': text(pattern=ITEM_ID_RE), 'name': text(), 'xyz_au': vec3, 'vxyz_au_per_day': vec3,
    'ref': text(),
}


def _check_shape(shape, what):
    if not isinstance(shape, dict) or 'kind' not in shape:
        raise FormatError(f'{what} must be an object with a kind')
    kind = shape['kind']
    if kind == 'sphere':
        check_fields(shape, {'kind': choice('sphere'), 'radius_Mpc': number(above=0)}, what)
    elif kind == 'ellipsoid':
        check_fields(shape, {'kind': choice('ellipsoid'), 'axes_Mpc': list_of(number(above=0), 3),
                             'rot': list_of(vec3, 3)}, what)
        rot = np.array(shape['rot'], dtype=np.float64)
        if len(shape['axes_Mpc']) != 3 or rot.shape != (3, 3) or \
                np.abs(rot @ rot.T - np.eye(3)).max() > 1e-6 or abs(np.linalg.det(rot) - 1) > 1e-6:
            raise FormatError(f'{what}: an ellipsoid needs three semi-axes and rot, a right-handed '
                              'rotation matrix whose rows are the axes\' directions in ICRS')
    elif kind == 'polyline':
        check_fields(shape, {'kind': choice('polyline'), 'points_xyz_Mpc': list_of(vec3, 2)}, what)
    else:
        raise FormatError(f'{what}.kind must be sphere, ellipsoid or polyline, got {kind!r}')


def _check_stars_named(items, what):
    for i, it in enumerate(items):
        _close_xyz(it['xyz_pc'], it['ra'], it['dec'], it['dist_pc'], f'{what}[{i}] ({it["name"]})')
    _ascending(items, lambda it: it['dist_pc'], f'{what} (by dist_pc)')


def _check_localvolume(items, what):
    for i, it in enumerate(items):
        _close_xyz(it['xyz_Mpc'], it['ra'], it['dec'], it['dist_kpc'] / 1000.0,
                   f'{what}[{i}] ({it["name"]})')
    _ascending(items, lambda it: it['dist_kpc'], f'{what} (by dist_kpc)')


def _check_clusters(items, what):
    for i, it in enumerate(items):
        w = f'{what}[{i}] ({it["names"][0]})'
        _close_xyz(it['xyz_Mpc'], it['ra'], it['dec'], it['dc_Mpc'], w)
        if (it['M500_1e14Msun'] is None) != (it['M500_ref'] is None):
            raise FormatError(f'{w}: M500_1e14Msun and M500_ref must be given together')
        if len(set(it['names'])) != len(it['names']):
            raise FormatError(f'{w}: names repeat')
        if it['dist_ref'] is None:      # distance from redshift
            _consistent_with_redshift(it['dc_Mpc'], it['z'], cosmo.comoving_distance,
                                      0.002 * it['dc_Mpc'] + 0.05, w, 'dc_Mpc')
    _ascending(items, lambda it: it['dc_Mpc'], f'{what} (by dc_Mpc)')


def _check_structures(items, what):
    for i, it in enumerate(items):
        c = it['center']
        _close_xyz(it['xyz_Mpc'], c['ra'], c['dec'], c['dc_Mpc'], f'{what}[{i}] ({it["name"]})')


def _check_landmarks(items, what):
    for i, it in enumerate(items):
        w = f'{what}[{i}] ({it["name"]})'
        _close_xyz(it['xyz_Mpc'], it['ra'], it['dec'], it['dc_Mpc'], w)
        if (it['record'] is not None) != (it['category'] == 'record'):
            raise FormatError(f'{w}: record text and category "record" go together')
        if it['record'] is not None and it['z_kind'] != 'spectroscopic':
            raise FormatError(f'{w}: only a spectroscopic redshift may hold a record')
        _consistent_with_redshift(it['dc_Mpc'], it['z'], cosmo.comoving_distance,
                                  0.002 * it['dc_Mpc'] + 0.05, w, 'dc_Mpc')
        _consistent_with_redshift(it['lookback_Gyr'], it['z'], cosmo.lookback_time, 0.006, w, 'lookback_Gyr')
        _consistent_with_redshift(it['age_then_Myr'], it['z'], lambda z: 1000.0 * cosmo.age(z),
                                  0.6, w, 'age_then_Myr')


def _check_spacecraft(items, what):
    for i, it in enumerate(items):
        speed = float(np.linalg.norm(it['vxyz_au_per_day']))
        if not speed < 0.1:     # 0.1 AU/day is 173 km/s: faster than anything launched
            raise FormatError(f'{what}[{i}] ({it["name"]}): speed {speed:.3g} AU/day is not credible')


SCHEMAS = {
    'stars_named': (STARS_NAMED_FIELDS, _check_stars_named),
    'localvolume': (LOCALVOLUME_FIELDS, _check_localvolume),
    'clusters': (CLUSTERS_FIELDS, _check_clusters),
    'structures': (STRUCTURES_FIELDS, _check_structures),
    'landmarks': (LANDMARKS_FIELDS, _check_landmarks),
    'spacecraft': (SPACECRAFT_FIELDS, _check_spacecraft),
}


# ------------------------------------------------------------ envelope -----

def check_layer(doc: dict) -> None:
    """Everything about one JSON layer file, or FormatError naming the fault."""
    if not isinstance(doc, dict) or not isinstance(doc.get('layer'), str) or doc['layer'] not in SCHEMAS:
        raise FormatError(f'layer must be one of {", ".join(SCHEMAS)}')
    layer = doc['layer']
    spec = LAYERS[layer]
    spacecraft = layer == 'spacecraft'
    need_keys(doc, ENVELOPE_KEYS + (('epoch_tdb_jd',) if spacecraft else ()), f'{layer} file')
    if (doc['unit'], doc['frame'], doc['origin']) != (spec.unit, FRAME_ICRS, spec.origin):
        raise FormatError(f'{layer}: unit, frame and origin must be "{spec.unit}", "{FRAME_ICRS}", "{spec.origin}"')
    if need_bool(doc['simulated'], 'simulated'):
        raise FormatError(f'{layer}: a JSON layer is never simulated')
    need_str(doc['source'], 'source')
    need_str(doc['license'], 'license')
    check_credit_ids(doc['credit_ids'])
    need_str(doc['build'], 'build', BUILD_RE)
    if spacecraft:
        need_number(doc['epoch_tdb_jd'], 'epoch_tdb_jd', 2400000.5, 2500000.5)
    items = doc['items']
    if not isinstance(items, list) or not items:
        raise FormatError(f'{layer}: items must be a non-empty list')
    if not is_int(doc['count']) or doc['count'] != len(items):
        raise FormatError(f'{layer}: count is {doc["count"]!r} but there are {len(items)} items')
    fields, cross = SCHEMAS[layer]
    for i, it in enumerate(items):
        check_fields(it, fields, f'{layer}.items[{i}]')
    ids = [it['id'] for it in items]
    if len(set(ids)) != len(ids):
        raise FormatError(f'{layer}: item ids repeat')
    cross(items, f'{layer}.items')


def make_layer(layer: str, items: list, *, source, license, credit_ids, build,
               epoch_tdb_jd=None, extra=None) -> dict:
    """The envelope for `items`, checked. extra is a dict of further
    envelope fields, passed through."""
    if layer not in SCHEMAS:
        raise ValueError(f'{layer!r} is not a JSON layer')
    spec = LAYERS[layer]
    doc = {'layer': layer, 'count': len(items), 'unit': spec.unit, 'frame': FRAME_ICRS,
           'origin': spec.origin, 'simulated': False, 'source': source, 'license': license,
           'credit_ids': list(credit_ids), 'build': build}
    if epoch_tdb_jd is not None:
        doc['epoch_tdb_jd'] = float(epoch_tdb_jd)
    if extra and 'items' in extra:
        raise ValueError('extra may not carry items')
    merge_extra(doc, extra, f'{layer} envelope')
    doc['items'] = items
    check_layer(doc)
    return doc


def dumps(doc: dict) -> bytes:
    """The bytes of a JSON file as this package writes them: compact UTF-8
    with a final newline."""
    return (canonical_json(doc) + '\n').encode('utf-8')


def write_layer(path, layer: str, items: list, **fields) -> dict:
    """Write a JSON layer file. Returns the envelope."""
    doc = make_layer(layer, items, **fields)
    Path(path).write_bytes(dumps(doc))
    return doc


def loads(data: bytes) -> dict:
    """Parse and check a JSON layer file. Raises FormatError."""
    try:
        doc = json.loads(data.decode('utf-8'), parse_constant=_no_constants)
    except (UnicodeDecodeError, json.JSONDecodeError) as err:
        raise FormatError(f'not UTF-8 JSON: {err}') from None
    check_layer(doc)
    return doc


def read_layer(path) -> dict:
    return loads(Path(path).read_bytes())


def _no_constants(name):
    raise FormatError(f'{name} is not JSON')


def round_list(values, decimals: int) -> list:
    """Plain Python floats rounded for JSON (so the bytes are the same on
    every machine and the file is short)."""
    return [round(float(v), decimals) for v in values]
