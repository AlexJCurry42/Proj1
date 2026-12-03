"""Read each big survey catalogue at most once: a compact cache of the reduced rows.

The DESI and SDSS catalogues are 22 GB and 7 GB of which the builder keeps a
few columns of the rows that pass its cuts (about 0.6 GB and 0.1 GB). After
the first full read those reduced rows are saved as one `.npz` per source
under `$UNIVERSE_CACHE/webreal/`, and every later run loads them instead of
asking the survey's server for the file again (the DESI server answered 503
after the catalogue had been read several times in an hour; DATA-DESIGN.md's
rule is to be a good guest).

A cached product is valid while BOTH of these are unchanged, and its file
name carries a digest of them:
  * what the server says about each remote file (URL, Content-Length,
    Last-Modified, ETag; one HEAD request per file and run), and
  * the code that reduced it (the source module's text plus REDUCER_VERSION).
A changed remote file or changed cuts therefore read the catalogue again;
older products of the same source are deleted, so the cache never grows.

`CACHE-KEY` in the same directory lists the current products; the workflows
key `actions/cache` on its hash, so a new cache entry is saved only when a
product actually changed.

If the HEAD request itself fails (server busy) and a product of that source
is present, the newest one is used and the report says so: the surveys used
here are frozen data releases, and asking again would be the opposite of
backing off.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Callable

import numpy as np

from . import net
from .catalog import Catalog

# Bump to invalidate every cached product (e.g. a change in catalog.Catalog).
REDUCER_VERSION = '1'
KEY_FILE = 'CACHE-KEY'


def cache_root() -> Path:
    return Path(os.environ.get('UNIVERSE_CACHE', '.universe-cache')) / 'webreal'


def _digest(identities: list[str], code_text: str) -> str:
    h = hashlib.sha256()
    for part in (*identities, code_text, REDUCER_VERSION):
        h.update(part.encode())
        h.update(b'\0')
    return h.hexdigest()[:16]


def _save(path: Path, cat: Catalog, report: dict) -> None:
    partial = path.with_name(path.name + '.part')
    with open(partial, 'wb') as handle:
        np.savez(handle, report=np.str_(json.dumps(report)),
                 **{name: getattr(cat, name) for name in Catalog.__dataclass_fields__})
    os.replace(partial, path)


def _load(path: Path) -> tuple[Catalog, dict]:
    with np.load(path, allow_pickle=False) as data:
        cat = Catalog(**{name: data[name] for name in Catalog.__dataclass_fields__})
        report = json.loads(str(data['report']))
    return cat, report


def _write_key_file(root: Path) -> None:
    names = sorted(p.name for p in root.glob('*.npz'))
    (root / KEY_FILE).write_text(''.join(f'{n}\n' for n in names))


def cached_catalog(name: str, urls: list[str], code_file: str,
                   load: Callable[[], tuple[Catalog, dict]],
                   root: Path | None = None,
                   fixed_identity: str | None = None) -> tuple[Catalog, dict]:
    """The reduced catalogue of source `name`, from the cache when it is current.

    `load()` reads the remote files and returns (catalogue, report); it runs
    only when no current product exists. `fixed_identity` replaces the HEAD
    requests for sources read by a query (TAP) of a frozen data release: the
    product is then keyed on the query text and the code alone.
    """
    root = root or cache_root()
    root.mkdir(parents=True, exist_ok=True)
    code_text = Path(code_file).read_text()
    existing = sorted(root.glob(f'{name}-*.npz'), key=lambda p: p.stat().st_mtime)
    try:
        identities = ([fixed_identity] if fixed_identity is not None
                      else [net.head(url).identity() for url in urls])
    except net.FetchError as err:
        if not existing:
            raise
        cat, report = _load(existing[-1])
        report = {**report, 'cache': f'used {existing[-1].name} without revalidation: {err}'}
        return cat, report
    path = root / f'{name}-{_digest(identities, code_text)}.npz'
    if path.exists():
        cat, report = _load(path)
        report = {**report, 'cache': f'hit {path.name} ({path.stat().st_size} bytes)'}
    else:
        cat, report = load()
        _save(path, cat, report)
        report = {**report, 'cache': f'stored {path.name} ({path.stat().st_size} bytes)'}
    for old in existing:
        if old != path:
            old.unlink()
    _write_key_file(root)
    return cat, report
