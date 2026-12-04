"""The build driver: runs the selected stages, writes meta.json, validates.

    python -m tools.universe.build --stages "stars milkyway" --out DIR --cache DIR
    python -m tools.universe.build --stages all --out DIR --cache DIR --complete --forbid-fixture
    python -m tools.universe.build --cache-key --stages all

Called by .github/workflows/universe-build.yml. DIR ends up holding
meta.json and one build directory, ready to be uploaded as an artifact or
committed as universe/.

A STAGE named X is the module tools.universe.builders.X (the builders own
that directory), exposing:

    def build(ctx: BuildContext) -> dict            (required)
    def inputs(ctx: BuildContext) -> dict           (optional)

build(ctx) writes its output files into ctx.out_dir (with ctx.build in
every header), may read pinned downloads through ctx.fetch(source_id), may
leave hand-overs for later stages in ctx.work_dir, and returns the parts of
meta.json only it knows. Every key is optional:

    {'credits': {credit id: {'short', 'text', 'url', 'license'}},
     'accuracy': {layer: sentence},
     'nr': {'web_real': [[r_lo, r_hi, n], ...]},
     'scale_anchors': [{'id', 'label', 'r', 'unit'}, ...],
     'images': {file name: {'layer', 'license', 'credit_ids'}}}

inputs(ctx) is for a stage whose inputs are not all files pinned in
sources.lock.json (a live API query, a catalogue service). It runs for every
selected stage BEFORE the build id exists (ctx.build and ctx.out_dir are
None), fetches what the stage will use into ctx.cache_dir or ctx.work_dir,
and returns {name: sha256 hex digest} of those inputs. The digests go into
the build id, so different data never shares a build directory; build(ctx)
must then use exactly what inputs(ctx) fetched.

Stages run in the order of STAGES, whatever order they were asked for in, so
a stage may rely on the hand-overs of an earlier one (web_fill needs
web_real's completeness map). Nothing is fetched or written outside the
directories given.
"""

import argparse
import datetime
import hashlib
import importlib
import json
import shutil
import sys
import urllib.request
from dataclasses import dataclass
from pathlib import Path

from . import meta as meta_mod
from . import validate
from ._container import FormatError, canonical_json
from .contract import BUILD_RE

# Stage name -> module with build(ctx), in run order. A stage whose module
# does not exist yet fails with a message naming the module expected.
_BUILDERS = ('earth', 'smallbodies', 'spacecraft', 'stars', 'milkyway', 'localvolume', 'web_real',
             'web_fill', 'clusters', 'structures', 'landmarks')
STAGES = {name: f'tools.universe.builders.{name}' for name in _BUILDERS}
# Not part of "all": the synthetic fixture, for exercising the pipeline.
STAGES['fixture'] = 'tools.universe.make_fixture'
STAGES['fixture_galaxy'] = 'tools.universe.make_fixture_galaxy'    # its galaxy-model layers

REAL_STAGES = tuple(s for s in STAGES if not s.startswith('fixture'))

SOURCES_LOCK = Path(__file__).resolve().parent / 'sources.lock.json'
DOWNLOAD_LIMIT = 4_000_000_000      # bytes; a source larger than this is streamed by its builder
USER_AGENT = 'ProjectPlanetariumUniverseBuild/1.0'


class BuildError(Exception):
    pass


# ------------------------------------------------------------- sources -----

def load_sources(path=SOURCES_LOCK) -> dict:
    """sources.lock.json: {stage: [{'id', 'url', 'sha256', 'bytes', 'note'}]}.
    Every download a stage makes through ctx.fetch is pinned here by hash."""
    doc = json.loads(Path(path).read_text(encoding='utf-8'))
    stages = doc.get('stages')
    if not isinstance(stages, dict) or set(stages) - set(STAGES):
        raise BuildError(f'{path}: "stages" must map stage names to source lists')
    for stage, entries in stages.items():
        ids = [e.get('id') for e in entries]
        if len(set(ids)) != len(ids):
            raise BuildError(f'{path}: source ids repeat in stage {stage}')
        for e in entries:
            sha = e.get('sha256')
            if not (isinstance(e.get('id'), str) and isinstance(e.get('url'), str)
                    and isinstance(sha, str) and len(sha) == 64 and isinstance(e.get('bytes'), int)):
                raise BuildError(f'{path}: {stage}/{e.get("id")} needs id, url, sha256 (64 hex) and bytes')
    return stages


def sources_digest(stages: dict, selected) -> str:
    """Hash of the pinned sources of the selected stages: the cache key, and
    part of the build id."""
    return hashlib.sha256(canonical_json({s: stages.get(s, []) for s in sorted(selected)}).encode()).hexdigest()


def fetch(entry: dict, cache_dir, *, allow_file_urls: bool = False) -> Path:
    """The pinned source `entry`, downloaded once into cache_dir and verified.

    The cached file is named by its hash, so a stale cache can never be
    mistaken for a new pin: a file is used only if its SHA-256 is the pinned
    one, and a download that does not match is deleted and reported.
    """
    cache_dir = Path(cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    target = cache_dir / f'{entry["id"]}-{entry["sha256"][:16]}'
    if target.is_file() and meta_mod.sha256_file(target) == entry['sha256']:
        return target
    url = entry['url']
    scheme = url.split(':', 1)[0]
    if scheme not in ('https', 'http') and not (allow_file_urls and scheme == 'file'):
        raise BuildError(f'source {entry["id"]}: only https (or pinned http) URLs are fetched, got {url!r}')
    if entry['bytes'] > DOWNLOAD_LIMIT:
        raise BuildError(f'source {entry["id"]}: {entry["bytes"]} bytes is over the download limit')
    partial = target.with_name(target.name + '.part')
    digest, size = hashlib.sha256(), 0
    request = urllib.request.Request(url, headers={'User-Agent': USER_AGENT})
    with urllib.request.urlopen(request, timeout=600) as response, open(partial, 'wb') as out:
        while True:
            chunk = response.read(1 << 20)
            if not chunk:
                break
            size += len(chunk)
            if size > entry['bytes']:
                break
            digest.update(chunk)
            out.write(chunk)
    if size != entry['bytes'] or digest.hexdigest() != entry['sha256']:
        partial.unlink()
        raise BuildError(f'source {entry["id"]}: download does not match its pin '
                         f'(got {size} bytes, sha256 {digest.hexdigest()[:16]}...; '
                         f'pinned {entry["bytes"]} bytes, {entry["sha256"][:16]}...)')
    partial.replace(target)
    return target


# -------------------------------------------------------------- stages -----

@dataclass
class BuildContext:
    build: str | None   # the build id; goes into every file's header (None during inputs(ctx))
    out_dir: Path | None  # write output files here, <root>/<build>/ (None during inputs(ctx))
    cache_dir: Path     # kept between workflow runs: verified downloads, reduced intermediates
    work_dir: Path      # this run only: hand-overs from one stage to a later one
    sources: dict       # {source id: entry} pinned for this stage in sources.lock.json
    allow_file_urls: bool = False

    def fetch(self, source_id: str) -> Path:
        """Path of a pinned source, downloading and verifying it if needed."""
        if source_id not in self.sources:
            raise BuildError(f'source "{source_id}" is not pinned for this stage in sources.lock.json')
        return fetch(self.sources[source_id], self.cache_dir, allow_file_urls=self.allow_file_urls)


def select_stages(text: str) -> list:
    """"all", or stage names separated by spaces -> names in run order."""
    names = text.split()
    if names == ['all']:
        return list(REAL_STAGES)
    unknown = [n for n in names if n not in STAGES]
    if unknown or not names:
        raise BuildError(f'unknown stage(s) {" ".join(unknown) or "(none given)"}; '
                         f'choose from: all {" ".join(STAGES)}')
    return [s for s in STAGES if s in names]


def _merge(parts: dict, stage: str, result) -> None:
    if result is None:
        return
    if not isinstance(result, dict) or set(result) - {'credits', 'accuracy', 'nr', 'scale_anchors', 'images', 'fixture'}:
        raise BuildError(f'stage {stage} must return a dict of credits, accuracy, nr, scale_anchors, images')
    for key in ('credits', 'accuracy', 'nr', 'images'):
        for k, v in result.get(key, {}).items():
            if parts[key].setdefault(k, v) != v:
                raise BuildError(f'stage {stage} gives a different {key}["{k}"] from an earlier stage')
    parts['scale_anchors'].extend(result.get('scale_anchors', []))
    parts['fixture'] = parts['fixture'] or bool(result.get('fixture'))


def _load_stage(stage: str):
    try:
        module = importlib.import_module(STAGES[stage])
    except ModuleNotFoundError as err:
        if err.name not in (STAGES[stage], STAGES[stage].rsplit('.', 1)[0]):
            raise
        raise BuildError(f'stage "{stage}" has no builder yet: expected module {STAGES[stage]} '
                         'with build(ctx)') from None
    if not callable(getattr(module, 'build', None)):
        raise BuildError(f'{STAGES[stage]} has no build(ctx) function')
    return module


def _live_digests(stage: str, result) -> dict:
    """Check what a stage's inputs(ctx) returned: {name: sha256 hex}."""
    if not isinstance(result, dict) or not all(
            isinstance(k, str) and isinstance(v, str) and len(v) == 64
            and all(c in '0123456789abcdef' for c in v) for k, v in result.items()):
        raise BuildError(f'stage {stage}: inputs(ctx) must return {{name: sha256 hex digest}}')
    return dict(sorted(result.items()))


def run(stages, out, cache, *, date=None, build=None, complete=False, forbid_fixture=False,
        sources_path=SOURCES_LOCK, allow_file_urls=False) -> dict:
    """Run `stages` (names, already in order) into the empty directory `out`.
    Returns the validation summary. Raises BuildError, FormatError or
    validate.ValidationError; on any of them `out` holds no meta.json, so
    nothing can mistake it for a build."""
    out, cache = Path(out), Path(cache)
    if out.exists() and any(out.iterdir()):
        raise BuildError(f'{out} is not empty: a build is always written from scratch')
    pinned = load_sources(sources_path)
    if build is not None and not BUILD_RE.fullmatch(build):
        raise BuildError(f'build id {build!r} is not u-YYYYMMDD-hhhhhhh')
    modules = {stage: _load_stage(stage) for stage in stages}   # fail before any work is done
    work = out / '.work'
    work.mkdir(parents=True)

    def context(stage, build_id):
        return BuildContext(build_id, None if build_id is None else out / build_id, cache, work,
                            {e['id']: e for e in pinned.get(stage, [])}, allow_file_urls)

    parts = {'credits': {}, 'accuracy': {}, 'nr': {}, 'images': {}, 'scale_anchors': [], 'fixture': False}
    try:
        live = {}
        for stage, module in modules.items():
            if callable(getattr(module, 'inputs', None)):
                print(f'--- inputs of stage {stage}', flush=True)
                live[stage] = _live_digests(stage, module.inputs(context(stage, None)))
        if build is None:
            date = date or datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d')
            build = meta_mod.build_id(date, {
                'code': meta_mod.code_digest(),
                'sources': sources_digest(pinned, stages),
                'live': hashlib.sha256(canonical_json(live).encode()).hexdigest(),
                'stages': ' '.join(stages)})
        (out / build).mkdir()
        for stage, module in modules.items():
            print(f'--- stage {stage} (build {build})', flush=True)
            _merge(parts, stage, module.build(context(stage, build)))
    finally:
        shutil.rmtree(work, ignore_errors=True)
    anchors = sorted(parts['scale_anchors'], key=lambda a: a['r'] * meta_mod.UNIT_KM.get(a['unit'], 1.0))
    meta = meta_mod.build_meta(out, build, credits=parts['credits'], accuracy=parts['accuracy'],
                               nr=parts['nr'], scale_anchors=anchors, images=parts['images'],
                               fixture=parts['fixture'])
    path = meta_mod.write_meta(out, meta)
    try:
        return validate.validate_build(out, complete=complete, forbid_fixture=forbid_fixture)
    except validate.ValidationError:
        path.unlink()       # without meta.json nothing can mistake this for a build
        raise


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description='Build the universe map data.')
    parser.add_argument('--stages', required=True, help='"all", or stage names separated by spaces')
    parser.add_argument('--out', help='empty directory to write meta.json and the build directory into')
    parser.add_argument('--cache', help='directory kept between runs for verified downloads')
    parser.add_argument('--date', help='build date YYYYMMDD (default: today, UTC)')
    parser.add_argument('--build-id', help='use this build id instead of computing one')
    parser.add_argument('--complete', action='store_true', help='require every layer of a published build')
    parser.add_argument('--forbid-fixture', action='store_true', help='refuse the synthetic test fixture')
    parser.add_argument('--cache-key', action='store_true',
                        help='print the hash of the selected stages\' pinned sources and exit')
    args = parser.parse_args(argv)
    try:
        stages = select_stages(args.stages)
        if args.cache_key:
            print(sources_digest(load_sources(), stages))
            return 0
        if not args.out or not args.cache:
            parser.error('--out and --cache are required')
        summary = run(stages, args.out, args.cache, date=args.date, build=args.build_id,
                      complete=args.complete, forbid_fixture=args.forbid_fixture)
    except (BuildError, FormatError, validate.ValidationError) as err:
        print(f'BUILD FAILED: {err}', file=sys.stderr)
        return 1
    print(f'built and validated {summary["build"]}: {summary["files"]} files, {summary["bytes"]} bytes')
    for layer, count in summary['points'].items():
        print(f'  {layer}: {count}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
