"""Put an assembled build into the repository's universe/ folder.

    python3 -m tools.universe.publish OUT universe

OUT is what assemble left: OUT/meta.json and the <stamp>/ folders its paths
name. Every file meta.json names is copied into universe/ unless it is
already there; one that is there must have the bytes meta.json gives (a
URL's bytes never change, so a mismatch stops the publish). Then
universe/meta.json is replaced, and every other file under universe/, and
only those, is deleted: what meta.json no longer names. Unchanged layers are
left alone, so a publish commits only what changed.

Body tiles (meta.json's `tiles`, FORMATS.md 6) are the exception to "never
rewritten": each body folder OUT/tiles/<body>/ is checked against its entry
(index bytes and sha256, tile count, bytes and digest) and then made the
content of universe/tiles/<body>/: a tile or index with other bytes is
replaced, a new one added, and a tile the new index no longer names deleted.

Standard library only: the publish job installs nothing.
"""

import argparse
import json
import shutil
import sys
from pathlib import Path

from .tiles1 import INDEX_NAME, TILES_DIR, index_path, sha256_file as _sha, tree_digest, tree_files

META_NAME = 'meta.json'


class PublishError(Exception):
    pass


def named(meta: dict) -> dict:
    """{path under universe/: files entry} for every file meta.json names."""
    out = {}
    for e in meta['files']:
        rel = meta['base'] + e['path']
        parts = rel.split('/')
        if len(parts) != 2 or any(p in ('', '.', '..') for p in parts) or rel in out:
            raise PublishError(f'meta.json names a bad or repeated path {rel!r}')
        out[rel] = e
    return out


def named_tiles(meta: dict, out: Path) -> dict:
    """{path under universe/: source file} for every body folder meta.json names, after checking each
    folder in OUT against its entry."""
    files = {}
    for e in meta.get('tiles') or []:
        body = e.get('body', '')
        if not body.isalnum() or not body.islower() or e.get('path') != index_path(body):
            raise PublishError(f'meta.json names a bad tiles entry {e.get("layer")!r} at {e.get("path")!r}')
        folder = out / TILES_DIR / body
        index = folder / INDEX_NAME
        if not index.is_file() or index.stat().st_size != e['bytes'] or _sha(index) != e['sha256']:
            raise PublishError(f'{index} is missing or differs from meta.json')
        names = tree_files(folder)
        digest, total = tree_digest(folder, names)
        if (len(names), total, digest) != (e['count'], e['tile_bytes'], e['tiles_sha256']):
            raise PublishError(f'the tiles in {folder} differ from meta.json')
        for rel in [INDEX_NAME] + names:
            files[f'{TILES_DIR}/{body}/{rel}'] = folder / rel
    return files


def publish(out, universe) -> dict:
    """Returns {'added': [...], 'kept': n, 'removed': [...], 'replaced': [...]} (paths under universe/;
    `replaced` only ever holds body tiles)."""
    out, universe = Path(out), Path(universe)
    meta = json.loads((out / META_NAME).read_text(encoding='utf-8'))
    files = named(meta)
    tiles = named_tiles(meta, out)
    universe.mkdir(parents=True, exist_ok=True)
    added, kept = [], 0
    for rel, e in sorted(files.items()):
        dst = universe / rel
        if dst.is_file():
            if dst.stat().st_size != e['bytes'] or _sha(dst) != e['sha256']:
                raise PublishError(f'universe/{rel} is already published with other bytes; a URL never changes its bytes')
            kept += 1
            continue
        src = out / rel
        if not src.is_file() or src.stat().st_size != e['bytes'] or _sha(src) != e['sha256']:
            raise PublishError(f'{src} is missing or differs from meta.json')
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dst)
        added.append(rel)
    replaced = []
    for rel, src in sorted(tiles.items()):          # a body folder's paths are fixed: its bytes may change
        dst = universe / rel
        if dst.is_file() and dst.stat().st_size == src.stat().st_size and _sha(dst) == _sha(src):
            kept += 1
            continue
        (replaced if dst.is_file() else added).append(rel)
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dst)
    shutil.copyfile(out / META_NAME, universe / META_NAME)
    removed = []
    for path in sorted(universe.rglob('*')):
        rel = path.relative_to(universe).as_posix()
        if path.is_file() and rel != META_NAME and rel not in files and rel not in tiles:
            path.unlink()
            removed.append(rel)
    for path in sorted(universe.rglob('*'), reverse=True):
        if path.is_dir() and not any(path.iterdir()):
            path.rmdir()
    return {'added': added, 'kept': kept, 'removed': removed, 'replaced': replaced}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description='Copy an assembled build into universe/, deleting only what '
                                                 'meta.json no longer names.')
    parser.add_argument('out')
    parser.add_argument('universe')
    args = parser.parse_args(argv)
    try:
        r = publish(args.out, args.universe)
    except (PublishError, OSError, KeyError, json.JSONDecodeError) as err:
        print(f'PUBLISH FAILED: {err}', file=sys.stderr)
        return 1
    print(f'{len(r["added"])} files added, {len(r["replaced"])} tiles replaced, {r["kept"]} unchanged, '
          f'{len(r["removed"])} removed')
    for rel in r['added']:
        print(f'  + {rel}')
    for rel in r['replaced']:
        print(f'  ~ {rel}')
    for rel in r['removed']:
        print(f'  - {rel}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
