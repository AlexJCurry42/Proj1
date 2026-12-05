"""universe/meta.json: the one file at a fixed path (FORMATS.md section 4).

The app loads meta.json on entering the map and learns everything else from
it: which files exist, how big they are, their hashes, the cosmology, the
constants, the distance table. It never hard-codes a data file name.

    universe/meta.json
    universe/<stamp>/<file>              <stamp> = "u-YYYYMMDD-hhhhhhh"
    universe/tiles/<body>/index.json     a tiles1 body folder (FORMATS.md 6; tiles1.py), and its tiles

A file lives in the folder of the build that first wrote it (its header's
`build`), and a later build that leaves it unchanged names that same path:
a URL's bytes never change and may be cached for ever, and a publish adds
only the files that changed. meta.json ("base": "", each file's "path"
"<stamp>/<name>", with bytes and sha256) is the only fixed path and names
every file of the current build. (An older meta.json has "base": "<build>/"
and bare names; readers still accept it.) Body tiles are the one exception
to "a URL never changes": a body folder sits at a fixed path, is named by
meta.json's `tiles` list (index bytes and sha256, tile count, bytes and one
digest over every tile), and is replaced whole when its tiles change.

    build = build_id('20270115', {'code': code_digest(), 'sources': ...})
    ... builders write their files into root/<build>/ ...
    meta = build_meta(root, build, credits=..., accuracy=..., nr=..., scale_anchors=...)
    write_meta(root, meta)

The manifest entry of each file is read back from the file itself
(describe_file), so the manifest cannot disagree with what was written.
"""

import hashlib
import json
import re
import struct
from pathlib import Path

from . import MAX_FILE_BYTES, cosmo, frames, jsonlayer, sbf, tiles1, upc
from ._container import (FormatError, canonical_json, is_int, is_number, need_bool, need_choice,
                         need_int, need_number, need_str, only_keys)
from .contract import (BUILD_RE, FILE_RE, FORMAT_BY_EXTENSION, STAMPED_PATH_RE, GALAXY_LAYERS, ID_RE, IMAGE_EXTRA_KEYS,
                       LAYERS, ORIGINS, UNITS)
from .healpix import npix

FORMAT = 1
META_NAME = 'meta.json'

# meta.json -> constants: the one place the app takes these from.
CONSTANTS = {
    'c_kms': cosmo.C_KMS,
    'au_km': cosmo.AU_KM,                     # IAU 2012, exact
    'pc_km': cosmo.PC_KM,                     # IAU 2015: 648000/pi au
    'ly_km': cosmo.LY_KM,                     # Julian year x c
    'julian_year_days': 365.25,
    'gauss_k_rad_per_day': 0.01720209895,     # mean motion n = k / a^1.5 (a in AU) for SBF1 orbits
    'earth_radius_km': 6371.0,
    'moon_radius_km': 1737.4,
    'sun_radius_km': 695700.0,
    'planet_radius_km': {'mercury': 2439.7, 'venus': 6051.8, 'mars': 3389.5, 'jupiter': 69911.0,
                         'saturn': 58232.0, 'uranus': 25362.0, 'neptune': 24622.0, 'pluto': 1188.3},
}

UNIT_KM = {'km': 1.0, 'AU': cosmo.AU_KM, 'pc': cosmo.PC_KM, 'Mpc': cosmo.MPC_KM}

TOP_KEYS = ('format', 'build', 'base', 'cosmology', 'constants', 'frames', 'distance_table', 'nr',
            'scale_anchors', 'cls', 'files', 'credits', 'accuracy')
# Optional: `fixture` (the synthetic fixture), `tiles` (tiles1 body folders, FORMATS.md 6).
OPTIONAL_TOP_KEYS = ('fixture', 'tiles')
FILE_KEYS = ('id', 'path', 'format', 'layer', 'tier', 'fraction', 'count', 'unit', 'origin',
             'simulated', 'bytes', 'sha256', 'license', 'credit_ids')
FILE_KEYS_BY_FORMAT = {'upc1': ('decoded_sha256',), 'sbf1': (), 'json': (),
                       'image': ('width', 'height', 'media_type')}
# Files of a layer tiered by sky region (FORMATS.md 2a) also carry these.
REGION_KEYS = ('healpix_order', 'region')
NR_LAYERS = ('web_real', 'web_fill')
SHA_LEN = 64


# ------------------------------------------------------------ build id -----

def sha256_file(path) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def code_digest(paths=None) -> str:
    """One hash for the code and hand-kept inputs that shape a build: by
    default every file under tools/universe/ (the builders, their curated
    tables and requirements, sources.lock.json) except the tests, Python
    caches and Markdown."""
    here = Path(__file__).resolve().parent
    if paths is None:
        paths = [p for p in here.rglob('*')
                 if p.is_file() and 'tests' not in p.relative_to(here).parts
                 and '__pycache__' not in p.parts and p.suffix not in ('.md', '.pyc')]
    h = hashlib.sha256()
    for p in sorted(Path(p).resolve() for p in paths):
        name = p.relative_to(here).as_posix() if p.is_relative_to(here) else p.name
        h.update(f'{name}\0{sha256_file(p)}\n'.encode())
    return h.hexdigest()


def build_id(date: str, digests: dict) -> str:
    """"u-YYYYMMDD-hhhhhhh": the date, and 7 hex digits of a hash over the
    named digests of everything the build depends on (code and inputs).
    The same inputs give the same hash on any day; compare the hash part to
    tell whether anything changed."""
    if not (isinstance(date, str) and len(date) == 8 and date.isdigit()):
        raise ValueError(f'date must be YYYYMMDD, got {date!r}')
    if not digests or not all(isinstance(k, str) and isinstance(v, str) for k, v in digests.items()):
        raise ValueError('digests must be a non-empty {name: hex digest} mapping')
    text = canonical_json(sorted(digests.items()))
    return f'u-{date}-{hashlib.sha256(text.encode()).hexdigest()[:7]}'


def build_hash(build: str) -> str:
    """The input-hash part of a build id."""
    return build.rsplit('-', 1)[1]


# ---------------------------------------------------- one file's entry -----

def _image_size(data: bytes):
    """(width, height, media type) of a PNG or JPEG."""
    if data[:8] == b'\x89PNG\r\n\x1a\n' and data[12:16] == b'IHDR':
        return struct.unpack('>II', data[16:24]) + ('image/png',)
    if data[:2] == b'\xff\xd8':
        p = 2
        while p + 9 < len(data) and data[p] == 0xFF:
            marker, (length,) = data[p + 1], struct.unpack('>H', data[p + 2:p + 4])
            if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):   # a frame header
                height, width = struct.unpack('>HH', data[p + 5:p + 9])
                return width, height, 'image/jpeg'
            p += 2 + length
    raise FormatError('not a PNG or JPEG image')


def describe_file(path, image_info=None) -> tuple:
    """Read and fully check one file of a build. Returns (manifest entry,
    build id the file names, decoded object). image_info gives what an image
    cannot carry itself: {'layer', 'license', 'credit_ids'} (and contract.IMAGE_EXTRA_KEYS of its layer)."""
    path = Path(path)
    if not FILE_RE.fullmatch(path.name):
        raise FormatError(f'file name {path.name!r} is not lower-case name.(upc|bin|json|jpg|png)')
    data = path.read_bytes()
    fmt = FORMAT_BY_EXTENSION[path.suffix[1:]]
    entry = {'id': path.stem, 'path': path.name, 'format': fmt}
    extra = {}
    if fmt == 'upc1':
        obj = upc.decode(data)
        h = obj.header
        entry.update(layer=h['layer'], tier=h['tier'], fraction=h['fraction'], count=h['count'])
        extra = {'decoded_sha256': obj.decoded_sha256()}
        if h['layer'] in LAYERS and LAYERS[h['layer']].tiering == 'regions':
            extra.update({key: h.get(key) for key in REGION_KEYS})
    elif fmt == 'sbf1':
        obj = sbf.decode(data)
        h = obj.header
        entry.update(layer=h['layer'], tier=None, fraction=None, count=h['count'])
    elif fmt == 'json':
        obj = h = jsonlayer.loads(data)
        entry.update(layer=h['layer'], tier=None, fraction=None, count=h['count'])
    else:
        if not image_info:
            raise FormatError(f'{path.name}: an image needs its layer, license and credit_ids passed in')
        width, height, media = _image_size(data)
        obj = None
        h = {'unit': None, 'origin': LAYERS[image_info['layer']].origin, 'simulated': False,
             'license': image_info['license'], 'credit_ids': list(image_info['credit_ids']), 'build': None}
        entry.update(layer=image_info['layer'], tier=None, fraction=None, count=None)
        extra = {'width': width, 'height': height, 'media_type': media}
        for key in IMAGE_EXTRA_KEYS.get(image_info['layer'], ()):    # e.g. sun_disc: date, disc
            if key not in image_info:
                raise FormatError(f'{path.name}: a {image_info["layer"]} image needs its {key} passed in')
            extra[key] = image_info[key]
    entry.update(unit=h['unit'], origin=h['origin'], simulated=h['simulated'], bytes=len(data),
                 sha256=hashlib.sha256(data).hexdigest(), license=h['license'],
                 credit_ids=list(h['credit_ids']))
    entry.update(extra)
    return entry, h['build'], obj


def describe_tiles(folder, info) -> dict:
    """The `tiles` entry of one body folder (tiles1.describe), checked against its layer."""
    try:
        entry = tiles1.describe(folder, info)
    except (tiles1.TilesError, KeyError) as err:
        raise FormatError(f'tiles: {err}') from None
    _check_tiles_entry(entry, 0)
    return entry


def tile_folders(root) -> list:
    """Every body folder root/tiles/<body>/, sorted."""
    d = Path(root) / tiles1.TILES_DIR
    return sorted(p for p in d.iterdir() if p.is_dir()) if d.is_dir() else []


def stamped_files(root) -> list:
    """Every file in root/<stamp>/ folders (folders named like a build id), sorted."""
    root = Path(root)
    return sorted(p for d in sorted(root.iterdir()) if d.is_dir() and BUILD_RE.fullmatch(d.name)
                  for p in d.iterdir() if p.is_file())


def location(meta: dict, entry: dict) -> str:
    """Where a files entry lives, relative to meta.json."""
    return meta['base'] + entry['path']


def _file_order(entry):
    return (list(LAYERS).index(entry['layer']) if entry['layer'] in LAYERS else len(LAYERS),
            entry['tier'] or 0, entry['id'])


# ---------------------------------------------------------------- build ----

def build_meta(root, build: str, *, credits: dict, accuracy: dict, nr: dict, scale_anchors: list,
               images: dict = None, fixture: bool = False, tiles: list = None) -> dict:
    """Assemble meta.json for the files in every root/<stamp>/ and check it.

    credits        {credit id: {'short', 'text', 'url', 'license'}}
    accuracy       {layer: public sentence about that layer's accuracy}
    nr             {'web_real': [[r_lo, r_hi, n_per_Mpc3_at_f1], ...], 'web_fill': [...]}
    scale_anchors  [{'id', 'label', 'r', 'unit'}, ...] in ascending size
    images         {file name: {'layer', 'license', 'credit_ids'}} for image files
    fixture        True only for the synthetic test fixture
    tiles          the `tiles` entries of root/tiles/<body>/ folders (describe_tiles), if any
    """
    root = Path(root)
    need_str(build, 'build', BUILD_RE)
    entries = []
    for path in stamped_files(root):
        entry, file_build, _ = describe_file(path, (images or {}).get(path.name))
        stamp = path.parent.name
        if file_build is not None and file_build != stamp:
            raise FormatError(f'{stamp}/{path.name} was written for build {file_build}, not {stamp}')
        entry['path'] = f'{stamp}/{path.name}'
        entries.append(entry)
    if not entries:
        raise FormatError(f'{root} holds no <build>/ folder with files')
    meta = {'format': FORMAT, 'build': build, 'base': ''}
    if fixture:
        meta['fixture'] = True
    meta.update({
        'cosmology': cosmo.summary(),
        'constants': json.loads(canonical_json(CONSTANTS)),
        'frames': frames.matrices_for_meta(),
        'distance_table': cosmo.distance_table(),
        'nr': nr,
        'scale_anchors': scale_anchors,
        'cls': {'kinds': list(upc.KINDS), 'environments': list(upc.ENVIRONMENTS), 'sources': list(upc.SOURCES)},
        'files': sorted(entries, key=_file_order),
        'credits': credits,
        'accuracy': accuracy,
    })
    if tiles:
        meta['tiles'] = sorted(tiles, key=lambda e: list(LAYERS).index(e['layer']))
    check_meta(meta)
    return meta


def dumps(meta: dict) -> bytes:
    return (canonical_json(meta) + '\n').encode('utf-8')


def write_meta(root, meta: dict) -> Path:
    check_meta(meta)
    path = Path(root) / META_NAME
    path.write_bytes(dumps(meta))
    return path


def read_meta(root) -> dict:
    """Load and check root/meta.json."""
    try:
        meta = json.loads((Path(root) / META_NAME).read_text(encoding='utf-8'))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as err:
        raise FormatError(f'cannot read {META_NAME}: {err}') from None
    check_meta(meta)
    return meta


# --------------------------------------------------------------- schema ----

def _same(a, b, rel=3e-7) -> bool:
    """Deep equality with a relative tolerance on floats: the tables are
    rounded to 7 significant digits, so two machines may differ in the last."""
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_same(a[k], b[k], rel) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_same(x, y, rel) for x, y in zip(a, b))
    if is_number(a) and is_number(b) and not (is_int(a) and is_int(b)):
        return abs(a - b) <= rel * max(abs(a), abs(b))
    return type(a) is type(b) and a == b


def _need_sha(x, what):
    if not isinstance(x, str) or len(x) != SHA_LEN or any(c not in '0123456789abcdef' for c in x):
        raise FormatError(f'{what} must be 64 lower-case hex digits')


def _check_file(e, i):
    what = f'files[{i}]'
    if not isinstance(e, dict):
        raise FormatError(f'{what} must be an object')
    need_choice(e.get('format'), tuple(FILE_KEYS_BY_FORMAT), f'{what}.format')
    fmt = e['format']
    by_region = e.get('layer') in LAYERS and LAYERS[e['layer']].tiering == 'regions'
    picture_keys = IMAGE_EXTRA_KEYS.get(e.get('layer'), ()) if fmt == 'image' else ()
    only_keys(e, FILE_KEYS + FILE_KEYS_BY_FORMAT[fmt] + (REGION_KEYS if by_region else ()) + picture_keys, (), what)
    what = f'files[{i}] ({e["id"]})'
    need_str(e['id'], f'{what}.id', ID_RE)
    need_str(e['path'], f'{what}.path')
    if not (FILE_RE.fullmatch(e['path']) or STAMPED_PATH_RE.fullmatch(e['path'])):
        raise FormatError(f'{what}.path must be "<build>/<name>" (or a bare name under a legacy base)')
    name = e['path'].rsplit('/', 1)[-1]
    if name.rsplit('.', 1)[0] != e['id'] or FORMAT_BY_EXTENSION[name.rsplit('.', 1)[1]] != fmt:
        raise FormatError(f'{what}: path must be the id plus the extension of its format')
    if e['layer'] not in LAYERS:
        raise FormatError(f'{what}: unknown layer {e["layer"]!r}')
    layer = LAYERS[e['layer']]
    if layer.format != fmt:
        raise FormatError(f'{what}: layer {layer.id} is stored as {layer.format}, not {fmt}')
    if (e['unit'], e['origin'], e['simulated']) != (layer.unit, layer.origin, layer.simulated):
        raise FormatError(f'{what}: layer {layer.id} must have unit {layer.unit!r}, origin '
                          f'{layer.origin!r}, simulated {layer.simulated}')
    assert layer.origin in ORIGINS and (layer.unit is None or layer.unit in UNITS)
    need_bool(e['simulated'], f'{what}.simulated')
    need_int(e['bytes'], f'{what}.bytes', 1, MAX_FILE_BYTES)
    _need_sha(e['sha256'], f'{what}.sha256')
    need_str(e['license'], f'{what}.license')
    upc.check_credit_ids(e['credit_ids'], f'{what}.credit_ids')
    if fmt == 'image':
        if e['count'] is not None or e['tier'] is not None or e['fraction'] is not None:
            raise FormatError(f'{what}: an image has no count, tier or fraction')
        need_int(e['width'], f'{what}.width', 1)
        need_int(e['height'], f'{what}.height', 1)
        need_choice(e['media_type'], ('image/jpeg', 'image/png'), f'{what}.media_type')
        if 'disc' in picture_keys:
            _check_disc_picture(e, what)
        if 'profile' in picture_keys:
            _check_ring_profile(e, what)
    else:
        need_int(e['count'], f'{what}.count', 1)
    if fmt == 'upc1':
        need_int(e['tier'], f'{what}.tier', 0)
        upc.check_fraction(e['fraction'], f'{what}.fraction')
        _need_sha(e['decoded_sha256'], f'{what}.decoded_sha256')
    elif e['tier'] is not None or e['fraction'] is not None:
        raise FormatError(f'{what}: only UPC1 files have a tier and fraction')


ISO_UTC_RE = re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z')


def _check_disc_picture(e, what):
    """A full-disc picture's `date` (ISO 8601 UTC) and `disc` {cx, cy, r}: the centre as shares of the width and
    height (0..1, from the top-left corner), the radius as a share of the width (0..0.5]; js/universe/sun.js
    parseSunDisc draws nothing from an entry that fails these."""
    need_str(e['date'], f'{what}.date', ISO_UTC_RE)
    d = e['disc']
    if not isinstance(d, dict):
        raise FormatError(f'{what}.disc must be an object')
    only_keys(d, ('cx', 'cy', 'r'), (), f'{what}.disc')
    for k, lo, hi in (('cx', 0, 1), ('cy', 0, 1), ('r', 0, 0.5)):
        if not is_number(d[k]) or not (lo < d[k] < hi or (k == 'r' and d[k] == hi)):
            raise FormatError(f'{what}.disc.{k} must be a number in ({lo}, {hi}{"]" if k == "r" else ")"}')


def _check_ring_profile(e, what):
    """Saturn's rings' profile (builders/rings.py): one row of RGBA PNG, and `profile` {format (rings.js
    RING_PROFILE_FORMAT), inner_km < outer_km (the row's radial range, km from Saturn's centre), colour_illustrative
    (true: an occultation measures no colour)}; js/universe/layers/rings.js draws nothing from an entry that fails these."""
    if e['height'] != 1 or e['media_type'] != 'image/png':
        raise FormatError(f'{what}: a ring profile is one row of PNG')
    p = e['profile']
    if not isinstance(p, dict):
        raise FormatError(f'{what}.profile must be an object')
    only_keys(p, ('format', 'inner_km', 'outer_km', 'colour_illustrative'), (), f'{what}.profile')
    need_str(p['format'], f'{what}.profile.format')
    if not (is_number(p['inner_km']) and is_number(p['outer_km']) and 0 < p['inner_km'] < p['outer_km']):
        raise FormatError(f'{what}.profile: inner_km and outer_km must be numbers, 0 < inner_km < outer_km')
    if p['colour_illustrative'] is not True:
        raise FormatError(f'{what}.profile.colour_illustrative must be true (an occultation measures no colour)')


def _check_tiles_entry(e, i):
    """One entry of meta.json's `tiles` list (FORMATS.md 6, tools/universe/tiles1.py)."""
    what = f'tiles[{i}]'
    if not isinstance(e, dict):
        raise FormatError(f'{what} must be an object')
    only_keys(e, tiles1.ENTRY_KEYS, (), what)
    what = f'tiles[{i}] ({e["layer"]})'
    layer = LAYERS.get(e['layer'])
    if layer is None or layer.format != 'tiles1' or e['format'] != 'tiles1':
        raise FormatError(f'{what}: not a tiles1 layer')
    body = tiles1.body_of(e['layer'])
    if (e['id'], e['body'], e['path']) != (e['layer'], body, tiles1.index_path(body)):
        raise FormatError(f'{what}: id, body and path must be {e["layer"]!r}, {body!r}, {tiles1.index_path(body)!r}')
    if e['simulated'] is not layer.simulated:
        raise FormatError(f'{what}: layer {layer.id} must have simulated {layer.simulated}')
    need_int(e['bytes'], f'{what}.bytes', 1, MAX_FILE_BYTES)
    need_int(e['count'], f'{what}.count', 1)
    need_int(e['tile_bytes'], f'{what}.tile_bytes', 1)
    _need_sha(e['sha256'], f'{what}.sha256')
    _need_sha(e['tiles_sha256'], f'{what}.tiles_sha256')
    need_str(e['license'], f'{what}.license')
    upc.check_credit_ids(e['credit_ids'], f'{what}.credit_ids')


def _check_regions(layer: str, mine) -> None:
    """A layer tiered by sky region (FORMATS.md 2a): fraction null; tier 0 is
    one all-sky file (region null); every further tier holds distinct regions,
    HEALPix NESTED pixels at the layer's one order."""
    order = GALAXY_LAYERS[layer].healpix_order
    seen = set()
    for e in mine:
        what = f'layer {layer} tier {e["tier"]} ({e["id"]})'
        if e['fraction'] is not None:
            raise FormatError(f'{what}: a layer tiered by brightness has fraction null')
        if e['healpix_order'] != order or not is_int(e['healpix_order']):
            raise FormatError(f'{what}: healpix_order must be {order}, got {e["healpix_order"]!r}')
        if e['tier'] == 0:
            if e['region'] is not None:
                raise FormatError(f'{what}: tier 0 is one all-sky file, region null')
        elif not (is_int(e['region']) and 0 <= e['region'] < npix(order)):
            raise FormatError(f'{what}: region must be a pixel 0..{npix(order) - 1}, got {e["region"]!r}')
        if (e['tier'], e['region']) in seen:
            raise FormatError(f'{what}: a second file for the same tier and region')
        seen.add((e['tier'], e['region']))


def _check_tiers(files):
    """Each point layer's tiers: 0..n-1 once each; uniform layers tile
    [0, f] from 0 without gaps; priority layers carry no fraction; a single
    file is the whole layer."""
    for layer in LAYERS.values():
        mine = sorted((e for e in files if e['layer'] == layer.id), key=lambda e: e['tier'] or 0)
        if layer.format != 'upc1' or not mine:
            if layer.format in ('sbf1', 'json') and len(mine) > 1:
                raise FormatError(f'layer {layer.id} has {len(mine)} files, expected one')
            continue
        tiers = [e['tier'] for e in mine]
        if (sorted(set(tiers)) != list(range(len(set(tiers)))) if layer.tiering == 'regions'
                else tiers != list(range(len(mine)))):
            raise FormatError(f'layer {layer.id}: tiers must be 0..n-1, each once'
                              f'{" (or once per region)" if layer.tiering == "regions" else ""}, got {tiers}')
        fractions = [e['fraction'] for e in mine]
        if layer.tiering == 'regions':
            _check_regions(layer.id, mine)
        elif layer.tiering == 'priority':
            if any(f is not None for f in fractions):
                raise FormatError(f'layer {layer.id} is tiered by priority: fraction must be null')
        elif layer.tiering == 'single':
            if len(mine) != 1 or fractions[0] != [0, 1]:
                raise FormatError(f'layer {layer.id} is one file with fraction [0, 1]')
        else:
            edge = 0.0
            for e in mine:
                if e['fraction'] is None or e['fraction'][0] != edge:
                    raise FormatError(f'layer {layer.id}: tier {e["tier"]} must start at fraction {edge}, '
                                      f'got {e["fraction"]}')
                edge = e['fraction'][1]
    # Real and simulated galaxies are drawn at the same fraction while the
    # fill is on (DATA-DESIGN A6), so every fraction the fill can stop at
    # must be one the measured web can stop at too.
    def boundaries(layer):
        return {e['fraction'][1] for e in files if e['layer'] == layer}
    missing = boundaries('web_fill') - boundaries('web_real')
    if missing and boundaries('web_real'):
        raise FormatError(f'web_fill stops at fraction(s) {sorted(missing)} where web_real has no tier '
                          'boundary: the two must be loadable to the same fraction')


def check_meta(meta: dict) -> None:
    """The whole of meta.json against its schema. Raises FormatError naming
    the first missing or inconsistent field."""
    if not isinstance(meta, dict):
        raise FormatError('meta.json must be an object')
    only_keys(meta, TOP_KEYS, OPTIONAL_TOP_KEYS, 'meta.json')
    if meta['format'] != FORMAT or not is_int(meta['format']):
        raise FormatError(f'format must be {FORMAT}, got {meta["format"]!r}')
    need_str(meta['build'], 'build', BUILD_RE)
    # base "": each path is "<stamp>/<name>". The legacy form, base "<build>/"
    # with bare names, is still read (the build published before stamps).
    if meta['base'] not in ('', meta['build'] + '/'):
        raise FormatError(f'base must be "" (relative to meta.json), got {meta["base"]!r}')
    if 'fixture' in meta and meta['fixture'] is not True:
        raise FormatError('fixture, when present, must be true')

    # The numbers this package defines must be the ones it would write.
    for key, want in (('cosmology', cosmo.summary()), ('constants', json.loads(canonical_json(CONSTANTS))),
                      ('frames', frames.matrices_for_meta()), ('distance_table', cosmo.distance_table()),
                      ('cls', {'kinds': list(upc.KINDS), 'environments': list(upc.ENVIRONMENTS),
                               'sources': list(upc.SOURCES)})):
        if not _same(meta[key], want):
            raise FormatError(f'{key} differs from what tools/universe defines; it is never edited by hand')

    files = meta['files']
    if not isinstance(files, list) or not files:
        raise FormatError('files must be a non-empty list')
    for i, e in enumerate(files):
        _check_file(e, i)
        if bool(STAMPED_PATH_RE.fullmatch(e['path'])) != (meta['base'] == ''):
            raise FormatError(f'files[{i}].path {e["path"]!r} does not fit base {meta["base"]!r}')
    ids = [e['id'] for e in files]
    if len(set(ids)) != len(ids):
        raise FormatError('file ids repeat')
    if files != sorted(files, key=_file_order):
        raise FormatError('files must be ordered by layer, then tier, then id')
    _check_tiers(files)
    tiles = meta.get('tiles', [])
    if 'tiles' in meta and (not isinstance(tiles, list) or not tiles):
        raise FormatError('tiles, when present, must be a non-empty list')
    for i, e in enumerate(tiles):
        _check_tiles_entry(e, i)
    if len({e['layer'] for e in tiles}) != len(tiles):
        raise FormatError('tiles: a layer is named twice')
    if [e['layer'] for e in tiles] != sorted((e['layer'] for e in tiles), key=list(LAYERS).index):
        raise FormatError('tiles must be ordered by layer')
    layers_present = {e['layer'] for e in files} | {e['layer'] for e in tiles}

    credits = meta['credits']
    if not isinstance(credits, dict) or not credits:
        raise FormatError('credits must be a non-empty object')
    for cid, c in credits.items():
        need_str(cid, 'credit id', ID_RE)
        if not isinstance(c, dict):
            raise FormatError(f'credits.{cid} must be an object')
        only_keys(c, ('short', 'text', 'url', 'license'), (), f'credits.{cid}')
        for k in ('short', 'text', 'license'):
            need_str(c[k], f'credits.{cid}.{k}')
        if c['url'] is not None and not (isinstance(c['url'], str) and c['url'].startswith('https://')):
            raise FormatError(f'credits.{cid}.url must be an https URL or null')
    used = {cid for e in files + tiles for cid in e['credit_ids']}
    if used - credits.keys():
        raise FormatError(f'files name credits that do not exist: {", ".join(sorted(used - credits.keys()))}')
    if credits.keys() - used:
        raise FormatError(f'credits no file uses: {", ".join(sorted(credits.keys() - used))}')

    accuracy = meta['accuracy']
    if not isinstance(accuracy, dict) or set(accuracy) != layers_present:
        raise FormatError('accuracy must have one sentence for each layer in files, and no others '
                          f'(layers: {", ".join(sorted(layers_present))})')
    for layer, sentence in accuracy.items():
        need_str(sentence, f'accuracy.{layer}')

    nr = meta['nr']
    if not isinstance(nr, dict) or set(nr) != layers_present & set(NR_LAYERS):
        raise FormatError(f'nr must have a table for each of {", ".join(NR_LAYERS)} that has files, and no others')
    for layer, rows in nr.items():
        if not isinstance(rows, list) or not rows:
            raise FormatError(f'nr.{layer} must be a non-empty list of [r_lo, r_hi, n]')
        edge = None
        for j, row in enumerate(rows):
            if (not isinstance(row, list) or len(row) != 3 or not all(is_number(x) for x in row)
                    or not 0 <= row[0] < row[1] or row[2] < 0 or (edge is not None and row[0] != edge)):
                raise FormatError(f'nr.{layer}[{j}] must be [r_lo, r_hi, n >= 0] continuing the row before, got {row!r}')
            edge = row[1]

    anchors = meta['scale_anchors']
    if not isinstance(anchors, list) or not anchors:
        raise FormatError('scale_anchors must be a non-empty list')
    size = 0.0
    seen = set()
    for j, a in enumerate(anchors):
        if not isinstance(a, dict):
            raise FormatError(f'scale_anchors[{j}] must be an object')
        only_keys(a, ('id', 'label', 'r', 'unit'), (), f'scale_anchors[{j}]')
        need_str(a['id'], f'scale_anchors[{j}].id', ID_RE)
        need_str(a['label'], f'scale_anchors[{j}].label')
        need_choice(a['unit'], UNITS, f'scale_anchors[{j}].unit')
        km = need_number(a['r'], f'scale_anchors[{j}].r') * UNIT_KM[a['unit']]
        if not km > size or a['id'] in seen:
            raise FormatError(f'scale_anchors[{j}] ({a["id"]}): anchors must have distinct ids and increase in size')
        size = km
        seen.add(a['id'])
