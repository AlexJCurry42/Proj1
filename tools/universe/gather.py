"""Gather one build from several places, then name it.

    python -m tools.universe.gather OUT --published universe \\
        --source reuse/47208503555:web_fill --fresh fresh --id-file id.txt

A build may start from more than one earlier result. In increasing precedence:

    1. the build already published in the repository (--published, the
       directory holding meta.json), whose credits, accuracy sentences and
       nr tables come from that meta.json;
    2. kept outputs of earlier runs (--source DIR[:layer,layer], in the order
       given, a later one over an earlier one), with the manifest fragments
       (manifest-*.json, *.manifest.json) their builders wrote;
    3. what the builders wrote in this run (--fresh DIR), with its fragments.

A LAYER is taken whole from the highest-precedence place that has it (all its
tiers from one place, never tiers of two runs mixed); `:layers` limits what a
source may give. Its credits, accuracy sentence and nr table travel with it:
looked up first in the place the files came from, then in the others from
the highest precedence down. A file whose credit no place gives stops the
build: nothing is published without its credit, and no credit is made up.

Naming: the build gets ONE new id, u-<UTC date>-<7 hex of a hash over every
chosen file's content with its build field blanked>. A file that already
names a real build (written for it, and published or kept under it) keeps
its bytes and its folder, OUT/<that build>/<name>, so its URL does not change.
A file this run wrote (provisional id) that equals, build field aside, a
same-named file some source already holds under a real build is that file:
its bytes and folder are reused. Only the rest are stamped with the new id
and go to OUT/<build>/. Stamping rewrites only the header's `build`: the
points, records and items are byte-for-byte those that were checked when
they were written, and every stamped file is decoded again here. OUT also
gets the fragment OUT/<build>/manifest-gathered.json, for assemble, and
OUT/extras/ (this run's builder side files: logs, reports; never published).

An image (earth_color, moon_color, saturn_color, sun_disc, saturn_rings) is a layer file only when a fragment of its
run names it in `images` with its layer, licence and credits, for sun_disc its date and disc, for saturn_rings its
profile (contract.IMAGE_EXTRA_KEYS), which travel with it into meta.json.

A tiles1 layer (earth_tiles, moon_tiles, the planet maps mercury_tiles ...
pluto_tiles, venusclouds_tiles; contract.LAYERS; FORMATS.md 6) is a whole body
folder, not a file: the published build names it in meta.json's `tiles`
list (universe/tiles/<body>/), a run's fragment in its own `tiles` key
({layer: {"dir": folder relative to the fragment, "license", "credit_ids",
...}}, as builders/bodytiles.py writes it). It is chosen like any layer and
copied whole to OUT/tiles/<body>/; it names no build, so nothing is stamped.
A body this run does not build is carried forward from the published build.
The whole build (files and tile folders) must stay under MAX_BUILD_BYTES
(about 300 MB, the cap of universe/): over it, gather stops.
"""

import argparse
import datetime
import hashlib
import json
import shutil
import sys
from dataclasses import dataclass, field
from pathlib import Path

from . import jsonlayer, meta, sbf, tiles1, upc
from ._container import FormatError, pack_header, unpack_header
from .assemble import _is_fragment, _is_layer_file
from .contract import BUILD_RE, LAYERS, image_info_keys

# The cap on everything one build publishes under universe/ (data files and body tile folders; BODIES-PLAN:
# "capped at about 300 MB in all"). A build over it stops here, naming its largest tile folders.
MAX_BUILD_BYTES = 300_000_000

# What builders put in headers while the real id is not known yet.
PROVISIONAL_BUILD = 'u-00000000-0000000'
MAGIC = {'upc1': upc.MAGIC, 'sbf1': sbf.MAGIC}


# ------------------------------------------------------------ restamp ------

def restamp(data: bytes, fmt: str, build: str) -> bytes:
    """`data` with its header (or JSON envelope) naming `build` (the
    `reused_from` field of older builds dropped)."""
    if fmt in MAGIC:
        header, body = unpack_header(data, MAGIC[fmt])
        header['build'] = build
        header.pop('reused_from', None)
        out = pack_header(MAGIC[fmt], header) + data[body:]
        (upc.decode if fmt == 'upc1' else sbf.decode)(out)      # still a valid file
        return out
    if fmt == 'json':
        doc = jsonlayer.loads(data)
        items = doc.pop('items')
        doc['build'] = build
        doc.pop('reused_from', None)
        doc['items'] = items                                    # items stay last
        out = jsonlayer.dumps(doc)
        jsonlayer.loads(out)
        return out
    if fmt == 'image':
        return data             # an image names no build
    raise FormatError(f'cannot restamp a {fmt} file')


def _tiles_info(entry: dict) -> dict:
    """What a body folder cannot say itself, from its manifest or fragment entry."""
    return {'layer': entry['layer'], 'license': entry['license'], 'credit_ids': list(entry['credit_ids'])}


def _image_info(entry: dict):
    """What an image cannot say itself, from its manifest entry."""
    if entry['format'] != 'image':
        return None
    return {k: entry[k] for k in image_info_keys(entry['layer']) if k in entry}


# ------------------------------------------------------------ sources ------

@dataclass
class Source:
    name: str
    rank: int
    directory: Path
    layers: dict = field(default_factory=dict)     # layer -> [(path, fmt, image info or None)]
    credits: dict = field(default_factory=dict)
    accuracy: dict = field(default_factory=dict)
    nr: dict = field(default_factory=dict)
    side_files: list = field(default_factory=list)


def _files_root(directory: Path) -> Path:
    """A kept artifact may hold its files in one folder of their own."""
    while True:
        entries = [p for p in directory.iterdir() if not p.name.startswith('.')]
        if len(entries) == 1 and entries[0].is_dir():
            directory = entries[0]
        else:
            return directory


def _scan(source: Source, allowed) -> Source:
    # Fragments first: an image says nothing about its layer, licence or
    # credit, so a run's image is a layer file only when a fragment of the
    # same run names it ("images": {file name: {layer, license, credit_ids}},
    # the shape assemble reads); an image no fragment names stays a side file.
    images = {}
    paths = [p for p in sorted(source.directory.iterdir()) if not p.is_dir()]
    for path in paths:
        if _is_fragment(path):
            frag = json.loads(path.read_text(encoding='utf-8'))
            for key in ('credits', 'accuracy', 'nr'):
                getattr(source, key).update(frag.get(key) or {})
            images.update(frag.get('images') or {})
            for layer, entry in (frag.get('tiles') or {}).items():
                folder = (path.parent / entry['dir']).resolve()
                if not folder.is_relative_to(source.directory.resolve()) or not folder.is_dir():
                    raise FormatError(f'{path.name}: the {layer} folder {entry["dir"]!r} is not a folder of {source.name}')
                info = _tiles_info({**entry, 'layer': layer})
                if allowed is None or layer in allowed:
                    source.layers[layer] = [(folder, 'tiles1', info)]
    for path in paths:
        if _is_fragment(path):
            continue
        if path.suffix in ('.jpg', '.png') and path.name in images and _is_layer_file(path):
            given = images[path.name]
            info = {k: given[k] for k in image_info_keys(given['layer']) if k in given}
            if allowed is None or info['layer'] in allowed:
                source.layers.setdefault(info['layer'], []).append((path, 'image', info))
        elif _is_layer_file(path) and path.suffix != '.jpg' and path.suffix != '.png':
            entry, _, _ = meta.describe_file(path)
            if allowed is None or entry['layer'] in allowed:
                source.layers.setdefault(entry['layer'], []).append((path, entry['format'], None))
        else:
            source.side_files.append(path)
    return source


def published_source(universe_dir) -> Source | None:
    """The build in the repository, credited by its own meta.json."""
    universe_dir = Path(universe_dir)
    if not (universe_dir / meta.META_NAME).is_file():
        return None
    m = json.loads((universe_dir / meta.META_NAME).read_text(encoding='utf-8'))
    s = Source(f'published {m["build"]}', 0, universe_dir,
               credits=dict(m.get('credits') or {}), accuracy=dict(m.get('accuracy') or {}),
               nr=dict(m.get('nr') or {}))
    for e in m['files']:
        s.layers.setdefault(e['layer'], []).append((universe_dir / (m['base'] + e['path']), e['format'], _image_info(e)))
    for e in m.get('tiles') or []:
        s.layers[e['layer']] = [((universe_dir / e['path']).parent, 'tiles1', _tiles_info(e))]
    return s


def run_source(directory, rank: int, allowed) -> Source:
    """An earlier run's kept output. Either the loose files a builder wrote
    (with its manifest fragments beside them), or a build the run assembled
    itself: meta.json, the files in the folder it names, and any manifest
    fragments kept elsewhere in the artifact. A layer asked for by name that
    the run does not hold stops the build: it must never go missing quietly."""
    directory = Path(directory)
    if (directory / meta.META_NAME).is_file():
        s = published_source(directory)
        s.name, s.rank = f'run {directory.name}', rank
        if allowed is not None:
            s.layers = {layer: files for layer, files in s.layers.items() if layer in allowed}
        for frag_path in sorted(directory.rglob('*.json')):
            if frag_path.is_file() and _is_fragment(frag_path):
                frag = json.loads(frag_path.read_text(encoding='utf-8'))
                for key in ('credits', 'accuracy', 'nr'):
                    for k, v in (frag.get(key) or {}).items():
                        getattr(s, key).setdefault(k, v)      # the run's own meta.json wins
    else:
        s = _scan(Source(f'run {directory.name}', rank, _files_root(directory)), allowed)
    missing = sorted((allowed or set()) - set(s.layers))
    if missing:
        raise FormatError(f'{s.name} holds no {", ".join(missing)} layer (it has: {", ".join(sorted(s.layers)) or "none"})')
    return s


def parse_source_arg(text: str):
    """'DIR' or 'DIR:layer,layer' -> (Path, set of layers or None)."""
    directory, _, layers = text.partition(':')
    if not layers:
        return Path(directory), None
    allowed = set(layers.split(','))
    unknown = allowed - set(LAYERS)
    if unknown:
        raise FormatError(f'unknown layer(s) {", ".join(sorted(unknown))} in --source {text}')
    return Path(directory), allowed


# ------------------------------------------------------------- gather ------

def _lookup(key: str, what: str, own: Source, sources: list):
    """(value, source) for `key` in `what`: own source first, then by precedence."""
    for s in [own] + sorted((s for s in sources if s is not own), key=lambda s: -s.rank):
        if key in getattr(s, what):
            return getattr(s, what)[key], s
    return None, None


def _blank_sha(data: bytes, fmt: str) -> str:
    """The content hash with the build field blanked: what a file is, wherever it was stamped."""
    return hashlib.sha256(restamp(data, fmt, PROVISIONAL_BUILD)).hexdigest()


def _stamp_of(path: Path, file_build):
    """The real build a file already belongs to (its folder), or None for a run's provisional file."""
    if file_build is None:                      # an image: its folder says
        file_build = path.parent.name if BUILD_RE.fullmatch(path.parent.name) else None
    return None if file_build in (None, PROVISIONAL_BUILD) else file_build


def _published_twin(name: str, data: bytes, fmt: str, sources: list):
    """(bytes, stamp) of a same-named file some source holds under a real
    build whose content equals `data` build field aside, else None."""
    want = None
    for s in sources:
        for files in s.layers.values():
            for path, f, info in files:
                if path.name != name or f != fmt:
                    continue
                twin = path.read_bytes()
                stamp = _stamp_of(path, meta.describe_file(path, info)[1])
                if stamp is None:
                    continue
                want = want or _blank_sha(data, fmt)
                if _blank_sha(twin, fmt) == want:
                    return twin, stamp
    return None


def _credit(entry: dict, what: str, s: Source, sources: list, credits: dict) -> None:
    """Every credit `entry` cites, into `credits`: from its own source first, then by precedence."""
    for cid in entry['credit_ids']:
        value, by = _lookup(cid, 'credits', s, sources)
        if value is None:
            raise FormatError(f'{what} (from {s.name}) cites the credit "{cid}", which no source gives')
        if cid not in credits:
            credits[cid] = value
            if by is not s:
                print(f'    credit {cid} for {what} taken from {by.name}')


def gather(out, sources: list, *, date: str = None) -> str:
    """Write OUT/<stamp>/<name> for every chosen file from `sources` (Source
    objects, any order). Returns the new build id."""
    out = Path(out)
    if out.exists() and any(out.iterdir()):
        raise FormatError(f'{out} is not empty')
    chosen = {}                                               # layer -> source
    for s in sorted(sources, key=lambda s: s.rank):
        for layer in s.layers:
            chosen[layer] = s                                 # higher rank overwrites
    if not chosen:
        raise FormatError('no layer files in any source')

    files, credits, accuracy, nr, images, tiles = {}, {}, {}, {}, {}, {}
    print('layer          source')
    for layer in sorted(chosen, key=list(LAYERS).index):
        s = chosen[layer]
        print(f'  {layer:<14} {s.name}')
        for path, fmt, info in s.layers[layer]:
            if fmt == 'tiles1':
                entry = meta.describe_tiles(path, info)     # the folder holds exactly what its index names
                tiles[layer] = (path, info, entry)
                print(f'    {entry["count"]} tiles, {entry["tile_bytes"]:,} bytes, from {path}')
                _credit(entry, layer, s, sources, credits)
                continue
            if path.name in files:
                raise FormatError(f'{path.name} is given twice by {s.name}')
            data = path.read_bytes()
            entry, file_build, _ = meta.describe_file(path, info)
            files[path.name] = (data, fmt, _stamp_of(path, file_build))
            if info:
                images[path.name] = info
            _credit(entry, path.name, s, sources, credits)
        for what, store in (('accuracy', accuracy), ('nr', nr)):
            value, by = _lookup(layer, what, s, sources)
            if value is not None:
                store[layer] = value
                if by is not s:
                    print(f'    {what} of {layer} taken from {by.name}')

    total = sum(len(data) for data, _, _ in files.values()) + sum(
        e['bytes'] + e['tile_bytes'] for _, _, e in tiles.values())
    print(f'size: {total:,} bytes of {MAX_BUILD_BYTES:,} allowed ({len(files)} files, {len(tiles)} tile folders)')
    if total > MAX_BUILD_BYTES:
        biggest = sorted(((e['bytes'] + e['tile_bytes'], layer) for layer, (_, _, e) in tiles.items()), reverse=True)
        raise FormatError(f'the build is {total:,} bytes, over the {MAX_BUILD_BYTES:,} cap of universe/ '
                          f'(largest tile folders: {", ".join(f"{layer} {b:,}" for b, layer in biggest[:3]) or "none"})')

    blank = hashlib.sha256()
    for name in sorted(files):
        data, fmt, _ = files[name]
        blank.update(f'{name}\0{_blank_sha(data, fmt)}\n'.encode())
    for layer in sorted(tiles):
        e = tiles[layer][2]
        blank.update(f'{e["path"]}\0{e["sha256"]}\0{e["tiles_sha256"]}\n'.encode())
    date = date or datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d')
    build = f'u-{date}-{blank.hexdigest()[:7]}'
    assert BUILD_RE.fullmatch(build)

    new = 0
    for name, (data, fmt, stamp) in sorted(files.items()):
        if stamp is None:                       # written by a run: the same file under a real build is that file
            twin = _published_twin(name, data, fmt, sources)
            data, stamp = twin or (restamp(data, fmt, build), build)
            new += twin is None
        (out / stamp).mkdir(parents=True, exist_ok=True)
        (out / stamp / name).write_bytes(data)
    for layer, (folder, info, entry) in sorted(tiles.items()):
        shutil.copytree(folder, out / tiles1.TILES_DIR / entry['body'])
    directory = out / build
    directory.mkdir(parents=True, exist_ok=True)
    (directory / 'manifest-gathered.json').write_text(json.dumps(
        {'credits': credits, 'accuracy': accuracy, 'nr': nr, 'images': images,
         'tiles': {layer: info for layer, (_, info, _) in sorted(tiles.items())},
         'provenance': {layer: s.name for layer, s in chosen.items()}}, indent=1, ensure_ascii=False))
    fresh = [s for s in sources if s.name == 'this run']
    if fresh and fresh[0].side_files:
        (out / 'extras').mkdir()
        for path in fresh[0].side_files:
            shutil.copy(path, out / 'extras' / path.name)
    print(f'build {build}: {len(files)} files, {new} of them new (the rest keep their earlier path)'
          + (f'; tiles of {", ".join(sorted(tiles))}' if tiles else ''))
    return build


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description='Gather a build from the published build, earlier runs '
                                                 'and this run, and give it its id.')
    parser.add_argument('out')
    parser.add_argument('--published', help='directory holding the published meta.json (e.g. universe)')
    parser.add_argument('--source', action='append', default=[],
                        help='DIR[:layer,layer] of an earlier run; later ones take precedence')
    parser.add_argument('--fresh', help="this run's builder output (highest precedence)")
    parser.add_argument('--id-file', help='write the build id here')
    args = parser.parse_args(argv)
    try:
        sources = []
        if args.published:
            p = published_source(args.published)
            if p:
                sources.append(p)
        for i, text in enumerate(args.source, start=1):
            directory, allowed = parse_source_arg(text)
            sources.append(run_source(directory, i, allowed))
        if args.fresh and Path(args.fresh).is_dir():
            sources.append(_scan(Source('this run', len(args.source) + 1, Path(args.fresh)), None))
        build = gather(args.out, sources)
    except (FormatError, OSError, KeyError, json.JSONDecodeError) as err:
        print(f'GATHER FAILED: {err}', file=sys.stderr)
        return 1
    if args.id_file:
        Path(args.id_file).write_text(build + '\n')
    return 0


if __name__ == '__main__':
    sys.exit(main())
