"""Put an assembled build into the repository's universe/ folder.

    python3 -m tools.universe.publish OUT universe

OUT is what assemble left: OUT/meta.json and the <stamp>/ folders its paths
name. Every file meta.json names is copied into universe/ unless it is
already there; one that is there must have the bytes meta.json gives (a
URL's bytes never change, so a mismatch stops the publish). Then
universe/meta.json is replaced, and every other file under universe/, and
only those, is deleted: what meta.json no longer names. Unchanged layers are
left alone, so a publish commits only what changed.

Standard library only: the publish job installs nothing.
"""

import argparse
import hashlib
import json
import shutil
import sys
from pathlib import Path

META_NAME = 'meta.json'


class PublishError(Exception):
    pass


def _sha(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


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


def publish(out, universe) -> dict:
    """Returns {'added': [...], 'kept': n, 'removed': [...]} (paths under universe/)."""
    out, universe = Path(out), Path(universe)
    meta = json.loads((out / META_NAME).read_text(encoding='utf-8'))
    files = named(meta)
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
    shutil.copyfile(out / META_NAME, universe / META_NAME)
    removed = []
    for path in sorted(universe.rglob('*')):
        rel = path.relative_to(universe).as_posix()
        if path.is_file() and rel != META_NAME and rel not in files:
            path.unlink()
            removed.append(rel)
    for path in sorted(universe.rglob('*'), reverse=True):
        if path.is_dir() and not any(path.iterdir()):
            path.rmdir()
    return {'added': added, 'kept': kept, 'removed': removed}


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
    print(f'{len(r["added"])} files added, {r["kept"]} unchanged, {len(r["removed"])} removed')
    for rel in r['added']:
        print(f'  + {rel}')
    for rel in r['removed']:
        print(f'  - {rel}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
