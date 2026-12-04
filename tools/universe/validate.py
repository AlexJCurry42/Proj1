"""Cross-file checks on a finished build (FORMATS.md section 7).

    python -m tools.universe.validate ROOT [--complete] [--forbid-fixture]

ROOT holds meta.json and the build directory it names. Every file is read
back and decoded; the manifest must describe exactly what is on disk; a
simulated point may not sit in a file of measurements, nor the reverse; and
a handful of objects everyone knows must be where they belong. All problems
are collected and reported together, and any problem is a failure: the build
workflow commits nothing unless this passes.

The checks on known objects are plain functions (check_m31, check_coma,
check_proxima, check_ceres, check_point_near) so a builder can also call
them on its own output before writing anything.
"""

import argparse
import math
import sys
from pathlib import Path

import numpy as np

from . import MAX_FILE_BYTES, frames, meta as meta_mod, sbf, upc
from ._container import FormatError
from .contract import GALAXY_COMPONENTS, GALAXY_LAYERS, GALAXY_SCALES, LAYERS
from .healpix import vec2pix_nest


class ValidationError(Exception):
    """A build failed validation. `problems` lists every fault found."""

    def __init__(self, problems):
        self.problems = list(problems)
        super().__init__(f'{len(self.problems)} problem(s):\n  - ' + '\n  - '.join(self.problems))


# ------------------------------------------------------ known objects ------

def find_item(doc: dict, name: str) -> dict:
    """The item of a JSON layer whose name (or one of whose names) is `name`,
    ignoring case. Raises FormatError if it is absent."""
    want = name.casefold()
    for item in doc['items']:
        names = [item.get('name', ''), *(item.get('names') or [])]
        if any(n.casefold() == want for n in names):
            return item
    raise FormatError(f'{doc["layer"]}: no item named "{name}"')


def _need_direction(item_ra, item_dec, ra, dec, tolerance_deg, what):
    off = float(frames.angular_separation_deg(item_ra, item_dec, ra, dec))
    if off > tolerance_deg:
        raise FormatError(f'{what} is {off:.2f} degrees from where it belongs (RA {ra}, Dec {dec})')


def check_m31(localvolume: dict) -> None:
    """Andromeda at 0.74-0.79 Mpc, in Andromeda."""
    # The fixture and the Local Volume Database's curated names differ.
    m31 = next((i for i in localvolume['items'] if i.get('id') == 'lvdb:m_031'), None)
    if m31 is None:
        for name in ('Andromeda (M31)', 'Andromeda Galaxy (M31)', 'M31'):
            try:
                m31 = find_item(localvolume, name)
                break
            except FormatError:
                continue
    if m31 is None:
        raise FormatError('localvolume: no item for Andromeda (M31)')
    if not 740 <= m31['dist_kpc'] <= 790:
        raise FormatError(f'M31 is at {m31["dist_kpc"]} kpc, expected 740 to 790')
    _need_direction(m31['ra'], m31['dec'], 10.685, 41.269, 0.1, 'M31')


def check_coma(clusters: dict) -> None:
    """The Coma cluster at z 0.022-0.025, in Coma Berenices. The range covers
    both frames: about 0.0231 heliocentric and 0.0240 in the
    microwave-background frame, which is the one cluster files carry."""
    coma = find_item(clusters, 'Coma Cluster')
    if not 0.022 <= coma['z'] <= 0.025:
        raise FormatError(f'the Coma cluster has z = {coma["z"]}, expected 0.022 to 0.025')
    _need_direction(coma['ra'], coma['dec'], 194.95, 27.98, 0.5, 'the Coma cluster')


PROXIMA_RADEC = (217.4289, -62.6795)
PROXIMA_DIST_PC = 1.302


def check_proxima(stars_named: dict) -> None:
    """Proxima Centauri within 1.30 +/- 0.01 pc, in Centaurus."""
    proxima = find_item(stars_named, 'Proxima Centauri')
    if abs(proxima['dist_pc'] - 1.30) > 0.01:
        raise FormatError(f'Proxima Centauri is at {proxima["dist_pc"]} pc, expected 1.30 +/- 0.01')
    _need_direction(proxima['ra'], proxima['dec'], *PROXIMA_RADEC, 0.1, 'Proxima Centauri')


def check_ceres(bodies: sbf.SmallBodies) -> None:
    """Ceres with a semi-major axis of 2.76-2.77 AU."""
    hits = [i for i, name in bodies.names().items() if 'ceres' in name.casefold()]
    if not hits:
        raise FormatError('smallbodies: no body named Ceres')
    a = float(bodies.a[hits[0]])
    if not 2.76 <= a <= 2.77:
        raise FormatError(f'Ceres has a = {a:.4f} AU, expected 2.76 to 2.77')


def nearest_point(points: upc.PointFile, xyz) -> tuple:
    """(index, distance) of the point of a UPC1 file nearest to `xyz` (in the
    file's unit)."""
    d = np.linalg.norm(points.positions() - np.asarray(xyz, dtype=np.float64), axis=1)
    i = int(d.argmin())
    return i, float(d[i])


def check_point_near(points: upc.PointFile, xyz, tolerance: float, what: str) -> int:
    """Require a point within `tolerance` of `xyz`; returns its index."""
    i, d = nearest_point(points, xyz)
    if d > tolerance:
        raise FormatError(f'{points.header["layer"]}: no point within {tolerance} {points.header["unit"]} '
                          f'of {what} (nearest is {d:.4g} away)')
    return i


def check_proxima_point(stars_t0: upc.PointFile) -> None:
    """Proxima must be one of the tier-0 star points, tagged as a star."""
    xyz = frames.radec_to_xyz(*PROXIMA_RADEC, PROXIMA_DIST_PC)
    i = check_point_near(stars_t0, xyz, 0.02, 'Proxima Centauri')
    if upc.cls_kind(stars_t0.cls[i]) != upc.KIND['star']:
        raise FormatError('the point at Proxima Centauri is not tagged as a star')


# What to run when a layer is present. (layer, tier or None) -> check.
KNOWN_OBJECT_CHECKS = {
    ('localvolume', None): check_m31,
    ('clusters', None): check_coma,
    ('stars_named', None): check_proxima,
    ('smallbodies', None): check_ceres,
    ('stars_near', 0): check_proxima_point,
}


# ------------------------------------------------------- layer rules -------

_GALAXY_KINDS = {upc.KIND[k] for k in ('galaxy', 'red_galaxy', 'blue_galaxy', 'quasar')}


def _kinds(points):
    return set(np.unique(upc.cls_kind(points.cls)).tolist())


def check_layer_rules(points: upc.PointFile) -> None:
    """What each point layer must carry beyond the format itself."""
    h, layer = points.header, points.header['layer']
    if layer in ('web_real', 'web_fill'):
        if not _kinds(points) <= _GALAXY_KINDS:
            raise FormatError(f'{layer}: holds kinds other than galaxies and quasars')
        if h.get('schematic'):
            raise FormatError(f'{layer}: galaxy files are not schematic')
    elif layer == 'stars_near':
        if _kinds(points) != {upc.KIND['star']}:
            raise FormatError('stars_near: every point must be of kind star')
        scales = h.get('attr_scales', {})
        for name, scale in (('abs_g', upc.SCALE_ABS_G), ('bp_rp', upc.SCALE_BP_RP)):
            if name not in points.attrs or scales.get(name) != scale:
                raise FormatError(f'stars_near: needs the "{name}" block with attr_scales {scale}')
    elif layer in GALAXY_LAYERS:
        check_galaxy_layer(points)
    elif layer == 'milkyway_model':
        if h.get('schematic') is not True:
            raise FormatError('milkyway_model: the header must say schematic: true')
        if 'comp' not in points.attrs:
            raise FormatError('milkyway_model: needs the "comp" block')
        comp = points.attrs['comp']
        if int(comp.max()) >= len(upc.MILKYWAY_COMPONENTS):
            raise FormatError('milkyway_model: comp holds an unassigned component')
        cluster = upc.cls_kind(points.cls) == upc.KIND['star_cluster']
        if not _kinds(points) <= {upc.KIND['model_particle'], upc.KIND['star_cluster']} or \
                (cluster != (comp == upc.MILKYWAY_COMPONENTS.index('globular_cluster'))).any():
            raise FormatError('milkyway_model: points are model particles, except globular clusters, '
                              'which are kind star_cluster with comp 5')


def check_galaxy_layer(points: upc.PointFile) -> None:
    """A file of milkyway_stars, milkyway_sim, andromeda_stars or andromeda_sim
    (FORMATS.md 2a): its blocks, scales, header fields, one kind and one
    source for every point (so real and simulated never share a file), and
    every point inside the file's sky region."""
    h, layer = points.header, points.header['layer']
    spec = GALAXY_LAYERS[layer]
    names = [a['name'] for a in h['attrs'][1:]]
    if names != list(spec.attrs):
        raise FormatError(f'{layer}: attribute blocks must be {list(spec.attrs)}, got {names}')
    if h.get('attr_scales') != {name: GALAXY_SCALES[name] for name in spec.scaled}:
        raise FormatError(f'{layer}: attr_scales must be exactly the contract\'s for {list(spec.scaled)}')
    for key in spec.header:
        if key not in h or h[key] in ('', None, []):
            raise FormatError(f'{layer}: the header needs "{key}"')
    if layer.startswith('andromeda_') and h['depth'] != 'modelled':
        raise FormatError(f'{layer}: depth along the line of sight is modelled; the header must say depth: "modelled"')
    if 'components' in spec.header and h['components'] != list(GALAXY_COMPONENTS):
        raise FormatError(f'{layer}: components must list {list(GALAXY_COMPONENTS)}')
    if 'comp' in points.attrs and int(points.attrs['comp'].max()) >= len(GALAXY_COMPONENTS):
        raise FormatError(f'{layer}: comp holds an unassigned component')
    if h.get('schematic'):
        raise FormatError(f'{layer}: not a schematic layer')
    if (upc.cls_kind(points.cls) != upc.KIND[spec.kind]).any():
        raise FormatError(f'{layer}: every point must be of kind {spec.kind}')
    if (upc.cls_source(points.cls) != upc.SOURCE[spec.source]).any():
        raise FormatError(f'{layer}: every point must come from source {spec.source}')
    if (h.get('healpix_order'), 'region' in h) != (spec.healpix_order, True):
        raise FormatError(f'{layer}: the header needs healpix_order {spec.healpix_order} and region')
    if (h['region'] is None) != (h['tier'] == 0):
        raise FormatError(f'{layer} tier {h["tier"]}: region must be null for tier 0 and a pixel above it')
    if h['region'] is not None:
        pix = vec2pix_nest(spec.healpix_order, points.positions())
        if (pix != h['region']).any():
            raise FormatError(f'{layer} tier {h["tier"]} region {h["region"]}: '
                              f'{int((pix != h["region"]).sum())} point(s) lie outside the region')


def check_sources_credited(points: upc.PointFile, credit_ids) -> None:
    """Every survey a file's points come from is among its credits: the
    credit id of a per-point source is the source's key."""
    present = [upc.SOURCES[s] for s in np.unique(upc.cls_source(points.cls)).tolist()]
    missing = [key for key in present if key not in credit_ids]
    if missing:
        raise FormatError(f'{points.header["layer"]} tier {points.header["tier"]}: points come from '
                          f'{", ".join(missing)} but credit_ids does not name them')


def check_tier_counts(layer: str, entries) -> None:
    """Uniform tiers must hold points in proportion to their fraction widths
    (within 6 sigma of a binomial draw): a tier that is too full or too empty
    means the split was not the uniform one."""
    total = sum(e['count'] for e in entries)
    width = sum(e['fraction'][1] - e['fraction'][0] for e in entries)
    for e in entries:
        p = (e['fraction'][1] - e['fraction'][0]) / width
        sigma = math.sqrt(total * p * (1 - p))
        if abs(e['count'] - total * p) > 6 * sigma + 1:
            raise FormatError(f'{layer} tier {e["tier"]} holds {e["count"]} points; a uniform split '
                              f'of {total} gives {total * p:.0f} +/- {sigma:.0f}')


# ------------------------------------------------------------ the build ----

def validate_build(root, *, complete: bool = False, forbid_fixture: bool = False,
                   known_objects: bool = True) -> dict:
    """Check the build under `root`. Returns a summary; raises ValidationError
    listing every problem.

    complete        also require every layer a published build must have
    forbid_fixture  refuse a build marked as the synthetic test fixture
    known_objects   run KNOWN_OBJECT_CHECKS on the layers present
    """
    root = Path(root)
    problems = []

    def attempt(fn, *args):
        try:
            return fn(*args)
        except FormatError as err:
            problems.append(str(err))
            return None

    try:
        meta = meta_mod.read_meta(root)
    except FormatError as err:
        raise ValidationError([f'meta.json: {err}']) from None
    build = meta['build']
    if forbid_fixture and meta.get('fixture'):
        problems.append('this is the synthetic test fixture; it must never be published')

    directory = root / meta['base']
    listed = {e['path']: e for e in meta['files']}
    on_disk = {p.name for p in directory.iterdir()} if directory.is_dir() else set()
    for name in sorted(on_disk - listed.keys()):
        problems.append(f'{name} is in the build directory but not in meta.json')
    for name in sorted(listed.keys() - on_disk):
        problems.append(f'{name} is in meta.json but not in the build directory')

    decoded = {}
    for name in sorted(listed.keys() & on_disk):
        entry = listed[name]
        path = directory / name
        if path.stat().st_size > MAX_FILE_BYTES:
            problems.append(f'{name} is {path.stat().st_size} bytes, over the {MAX_FILE_BYTES}-byte limit')
        image_info = entry if entry['format'] == 'image' else None
        try:
            actual, file_build, obj = meta_mod.describe_file(path, image_info)
        except FormatError as err:
            problems.append(f'{name}: {err}')
            continue
        for key in sorted(set(entry) | set(actual)):
            if entry.get(key) != actual.get(key):
                problems.append(f'{name}: meta.json says {key} = {entry.get(key)!r}, the file gives {actual.get(key)!r}')
        if file_build is not None and file_build != build:
            problems.append(f'{name}: written for build {file_build}, but meta.json is build {build}')
        decoded[name] = obj
        if isinstance(obj, upc.PointFile):
            attempt(check_layer_rules, obj)
            attempt(check_sources_credited, obj, entry['credit_ids'])
        if entry['simulated'] != LAYERS[entry['layer']].simulated:
            problems.append(f'{name}: simulated = {entry["simulated"]} contradicts its layer {entry["layer"]}')

    # Per point layer: one lattice across tiers, and uniform tiers in proportion.
    for layer in LAYERS.values():
        mine = [e for e in meta['files'] if e['layer'] == layer.id and e['path'] in decoded]
        if layer.format != 'upc1' or not mine:
            continue
        lattices = {(tuple(decoded[e['path']].header['lattice']['center']),
                     decoded[e['path']].header['lattice']['step']) for e in mine}
        if len(lattices) > 1:
            problems.append(f'{layer.id}: tiers use different lattices {sorted(lattices)}; '
                            'all tiers of a layer share one centre and step')
        if layer.tiering == 'uniform' and len(mine) > 1:
            attempt(check_tier_counts, layer.id, mine)

    if known_objects:
        for (layer, tier), check in KNOWN_OBJECT_CHECKS.items():
            for e in meta['files']:
                if e['layer'] == layer and e['tier'] == tier and e['path'] in decoded:
                    attempt(check, decoded[e['path']])

    if complete:
        present = {e['layer'] for e in meta['files']}
        for layer in LAYERS.values():
            if layer.required and layer.id not in present:
                problems.append(f'a complete build needs the {layer.id} layer')
        top = max((e['fraction'][1] for e in meta['files'] if e['layer'] == 'web_real'), default=None)
        if top is not None and top != 1.0:
            problems.append(f'a complete build ships every measured galaxy: web_real stops at fraction {top}')

    if problems:
        raise ValidationError(problems)
    return {
        'build': build,
        'files': len(meta['files']),
        'bytes': sum(e['bytes'] for e in meta['files']),
        'points': {layer: sum(e['count'] for e in meta['files'] if e['layer'] == layer and e['count'])
                   for layer in sorted({e['layer'] for e in meta['files']})},
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description='Validate a universe build (meta.json and its files).')
    parser.add_argument('root', help='directory holding meta.json')
    parser.add_argument('--complete', action='store_true', help='require every layer of a published build')
    parser.add_argument('--forbid-fixture', action='store_true', help='refuse the synthetic test fixture')
    args = parser.parse_args(argv)
    try:
        summary = validate_build(args.root, complete=args.complete, forbid_fixture=args.forbid_fixture)
    except ValidationError as err:
        print(f'INVALID: {err}', file=sys.stderr)
        return 1
    print(f'valid: build {summary["build"]}, {summary["files"]} files, {summary["bytes"]} bytes')
    for layer, count in summary['points'].items():
        print(f'  {layer}: {count}')
    return 0


if __name__ == '__main__':
    sys.exit(main())

