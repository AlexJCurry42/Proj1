"""tiles1 body folders in a build (FORMATS.md section 6): what meta.json says of one, read from the folder.

A build's body tiles live at a fixed place beside meta.json, not in a <stamp>/ folder:

    <root>/tiles/<body>/index.json
    <root>/tiles/<body>/<channel>/<L>/<face>/<y>_<x>.<extension>

meta.json names each body in its `tiles` list (one entry per tiles layer, e.g. earth_tiles), with the
index's bytes and sha256, the number and total bytes of the tiles, and `tiles_sha256`: one digest over
every tile, sha256 of the lines "<path in the body folder>\\0<sha256 of the file>\\n" in sorted path order.
The tiles themselves are named by the index's presence bitmaps; the folder must hold exactly those and
the index (nothing missing, nothing extra). The builder writes the same digest into index.json as
`tiles_sha256`, so a changed tile always changes the index the service worker compares.

Standard library only: publish.py, which installs nothing, uses it.
"""

import base64
import hashlib
import json
import re
from pathlib import Path

INDEX_NAME = 'index.json'
TILES_DIR = 'tiles'
LAYER_SUFFIX = '_tiles'
BODY_RE = re.compile(r'[a-z][a-z0-9]*')
TILE_RE = re.compile(r'[a-z][a-z0-9]*/[0-9]+/[0-5]/[0-9]+_[0-9]+\.(jpg|png)')
# The licence bodytiles.py --from-file gives a local picture: such tiles are never published (validate).
TEST_LICENSE = 'test picture'
ENTRY_KEYS = ('id', 'layer', 'body', 'format', 'path', 'bytes', 'sha256', 'count', 'tile_bytes',
              'tiles_sha256', 'simulated', 'license', 'credit_ids')


class TilesError(ValueError):
    pass


def body_of(layer: str) -> str:
    """earth_tiles -> earth."""
    if not layer.endswith(LAYER_SUFFIX) or not BODY_RE.fullmatch(layer[:-len(LAYER_SUFFIX)]):
        raise TilesError(f'{layer!r} is not a tiles layer name (<body>_tiles)')
    return layer[:-len(LAYER_SUFFIX)]


def index_path(body: str) -> str:
    """Where a body's index lives, relative to meta.json."""
    return f'{TILES_DIR}/{body}/{INDEX_NAME}'


def sha256_file(path) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def read_bitmap(text: str, count: int) -> list:
    raw = base64.b64decode(text, validate=True)
    if len(raw) != (count + 7) // 8:
        raise TilesError(f'a presence bitmap of {len(raw)} bytes for {count} tiles')
    return [bool(raw[k >> 3] >> (k & 7) & 1) for k in range(count)]


def index_paths(index: dict) -> set:
    """Every tile file the index says exists, relative to the body folder, over all its channels."""
    out = set()
    channels = index.get('channels')
    if not isinstance(channels, dict) or 'color' not in channels:
        raise TilesError('index.json has no color channel')
    for name, ch in channels.items():
        ext = ch.get('extension')
        if ext not in ('jpg', 'png') or not BODY_RE.fullmatch(name):
            raise TilesError(f'channel {name!r}: extension {ext!r}')
        levels = ch.get('levels')
        if not isinstance(levels, list) or levels != list(range(len(levels))):
            raise TilesError(f'channel {name}: levels must run 0, 1, ... without gaps, got {levels!r}')
        for level in levels:
            t = 1 << level
            for k, on in enumerate(read_bitmap(ch['presence'][str(level)], 6 * t * t)):
                if on:
                    f, rest = divmod(k, t * t)
                    y, x = divmod(rest, t)
                    out.add(f'{name}/{level}/{f}/{y}_{x}.{ext}')
    return out


def tree_files(folder) -> list:
    """Every file under a body folder but its index, as sorted posix paths relative to it."""
    folder = Path(folder)
    return sorted(p.relative_to(folder).as_posix() for p in folder.rglob('*')
                  if p.is_file() and p.relative_to(folder).as_posix() != INDEX_NAME)


def tree_digest(folder, names=None) -> tuple:
    """(digest, total bytes) of the tiles under a body folder (FORMATS.md section 6, `tiles_sha256`)."""
    folder = Path(folder)
    h = hashlib.sha256()
    total = 0
    for rel in names if names is not None else tree_files(folder):
        path = folder / rel
        total += path.stat().st_size
        h.update(f'{rel}\0{sha256_file(path)}\n'.encode())
    return h.hexdigest(), total


def read_index(folder) -> dict:
    try:
        index = json.loads((Path(folder) / INDEX_NAME).read_text(encoding='utf-8'))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as err:
        raise TilesError(f'{folder}: cannot read {INDEX_NAME}: {err}') from None
    if not isinstance(index, dict) or index.get('format') != 'tiles1':
        raise TilesError(f'{folder}/{INDEX_NAME} is not a tiles1 index')
    return index


def describe(folder, info: dict) -> dict:
    """The meta.json entry of one body folder, read from it, after checking that it holds exactly the
    tiles its index names. `info` gives what the folder cannot say itself: {'layer', 'license',
    'credit_ids'}."""
    folder = Path(folder)
    layer = info['layer']
    body = body_of(layer)
    if folder.name != body:
        raise TilesError(f'the {layer} folder must be named {body}, not {folder.name}')
    index = read_index(folder)
    if index.get('body') != body:
        raise TilesError(f'{folder}/{INDEX_NAME} is the index of {index.get("body")!r}, not {body}')
    named = index_paths(index)
    on_disk = tree_files(folder)
    bad = [rel for rel in on_disk if not TILE_RE.fullmatch(rel)]
    missing, extra = sorted(named - set(on_disk)), sorted(set(on_disk) - named)
    if bad or missing or extra:
        raise TilesError(f'{folder}: the tiles on disk are not the ones its index names (missing '
                         f'{len(missing)} e.g. {missing[:3]}, not named {len(extra)} e.g. {(extra or bad)[:3]})')
    digest, total = tree_digest(folder, on_disk)
    if 'tiles_sha256' in index and index['tiles_sha256'] != digest:
        raise TilesError(f'{folder}/{INDEX_NAME} gives tiles_sha256 {index["tiles_sha256"]}, the tiles give {digest}')
    if not on_disk:
        raise TilesError(f'{folder}: no tiles')
    if not isinstance(index.get('simulated'), bool):
        raise TilesError(f'{folder}/{INDEX_NAME}: simulated must be true or false')
    return {'id': layer, 'layer': layer, 'body': body, 'format': 'tiles1', 'path': index_path(body),
            'bytes': (folder / INDEX_NAME).stat().st_size, 'sha256': sha256_file(folder / INDEX_NAME),
            'count': len(on_disk), 'tile_bytes': total, 'tiles_sha256': digest, 'simulated': index['simulated'],
            'license': info['license'], 'credit_ids': list(info['credit_ids'])}
