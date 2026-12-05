"""Turn what builder scripts wrote into a build: meta.json, then validate.

    python -m tools.universe.assemble ROOT BUILD [--complete] [--forbid-fixture]

ROOT/BUILD/ holds the files builder scripts wrote (they were run with
UNIVERSE_OUT=ROOT/BUILD and UNIVERSE_BUILD=BUILD, so every header names
BUILD); other ROOT/<stamp>/ folders hold files carried over unchanged from
the build that first wrote them (gather puts them there). BUILD is the id
meta.json gets; every file's path is "<stamp>/<name>". Builders hand
meta.json their parts in fragment files named
`manifest-<name>.json` or `<name>.manifest.json`:

    {"credits": {id: {"short", "text", "url", "license"?}},
     "accuracy": {layer: sentence}, "nr"?: {...}, "scale_anchors"?: [...],
     "images"?: {file name: {"layer", "license", "credit_ids"}},
     "tiles"?: {layer: {"license", "credit_ids", ...}}, ...}

(other keys, such as the "files" entries the temporary adapters write, are
ignored: the manifest is always re-read from the files themselves.)

Every other file that is not a layer file (logs, accuracy reports,
completeness maps) is moved to ROOT/extras/, which is never published.
A file that claims to be a layer but does not decode stops the build.
meta.json gets the distance table, frames and constants from this package;
`nr` for the galaxy layers is measured from their files when no builder gave
it, and the scale anchors default to the standard ladder below.

Body tiles (tiles1, FORMATS.md 6): every ROOT/tiles/<body>/ folder (gather
puts them there) becomes an entry of meta.json's `tiles` list, read from the
folder itself (tiles1.describe: exactly the tiles its index names); its
licence and credits come from a fragment's `tiles` entry for <body>_tiles.
"""

import argparse
import json
import math
import shutil
import sys
from pathlib import Path

import numpy as np

from . import cosmo, meta, tiles1, upc, validate
from ._container import FormatError
from .contract import FILE_RE, LAYERS

FRAGMENT_SUFFIXES = ('.manifest.json',)
FRAGMENT_PREFIX = 'manifest-'
NR_SHELL_MPC = 100.0


def default_anchors() -> list:
    """The scale ladder (DATA-DESIGN 7.4), distances computed here."""
    dc = cosmo.comoving_distance
    c = cosmo.summary()
    rows = (('earth', 'Earth', 6371.0, 'km'), ('moon', 'Moon', 384400.0, 'km'), ('sun', 'Sun', 1.0, 'AU'),
            ('neptune', 'Neptune', 30.07, 'AU'), ('heliopause', 'Heliopause', 121.6, 'AU'),
            ('proxima', 'Proxima Centauri', 1.302, 'pc'), ('stars_100pc', 'Nearby stars', 100.0, 'pc'),
            ('galactic_centre', 'Centre of the Milky Way', 8200.0, 'pc'),
            ('m31', 'Andromeda (M31)', 0.761, 'Mpc'), ('virgo', 'Virgo Cluster', 16.5, 'Mpc'),
            ('coma', 'Coma Cluster', round(dc(0.0231), 1), 'Mpc'),
            ('desi_reach', 'Reach of the galaxy surveys', round(dc(1.6), 1), 'Mpc'),
            ('afterglow', 'Afterglow of the Big Bang', c['D_last_scattering_Mpc'], 'Mpc'),
            ('edge', 'Edge of the observable universe', c['D_particle_horizon_Mpc'], 'Mpc'))
    return [{'id': i, 'label': label, 'r': r, 'unit': unit} for i, label, r, unit in rows]


def _is_fragment(path: Path) -> bool:
    return path.suffix == '.json' and (path.name.startswith(FRAGMENT_PREFIX) or path.name.endswith(FRAGMENT_SUFFIXES))


def _is_layer_file(path: Path) -> bool:
    """Files the manifest will list. JSON counts only if it says it is a layer."""
    if not FILE_RE.fullmatch(path.name):
        return False
    if path.suffix == '.json':
        try:
            doc = json.loads(path.read_text(encoding='utf-8'))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return False
        return isinstance(doc, dict) and doc.get('layer') in LAYERS
    return True


def measured_nr(root: Path, layer: str):
    """[[r_lo, r_hi, points per Mpc^3 at f = 1], ...] from a layer's files."""
    radii, fraction = [], 0.0
    for path in [p for p in meta.stamped_files(root) if p.match(f'{layer}_t*.upc')]:
        f = upc.read_upc(path)
        radii.append(np.linalg.norm(f.positions(), axis=1))
        fraction += f.header['fraction'][1] - f.header['fraction'][0]
    if not radii:
        return None
    r = np.concatenate(radii)
    edges = np.arange(0.0, math.ceil(r.max() / NR_SHELL_MPC) * NR_SHELL_MPC + 1.0, NR_SHELL_MPC)
    counts, _ = np.histogram(r, edges)
    volume = 4.0 / 3.0 * np.pi * (edges[1:] ** 3 - edges[:-1] ** 3)
    return [[float(lo), float(hi), float(f'{c / fraction / v:.4e}')]
            for lo, hi, c, v in zip(edges[:-1], edges[1:], counts, volume)]


def assemble(root, build: str, *, complete=False, forbid_fixture=False) -> dict:
    root = Path(root)
    extras = root / 'extras'
    parts = {'credits': {}, 'accuracy': {}, 'nr': {}, 'images': {}, 'tiles': {}, 'scale_anchors': []}
    for path in meta.stamped_files(root):
        if not _is_layer_file(path):
            if _is_fragment(path):
                frag = json.loads(path.read_text(encoding='utf-8'))
                for key in ('credits', 'accuracy', 'nr', 'images', 'tiles'):
                    parts[key].update(frag.get(key) or {})
                parts['scale_anchors'] += frag.get('scale_anchors') or []
            extras.mkdir(exist_ok=True)
            shutil.move(str(path), extras / path.name)
            print(f'  set aside (not published): {path.name}')
    for d in root.iterdir():                     # a folder left empty (every file carried over) is no build's
        if d.is_dir() and d.name != 'extras' and not any(d.iterdir()):
            d.rmdir()

    # Licence of a credit a builder did not state: the licence of the files citing it.
    entries = [meta.describe_file(p, parts['images'].get(p.name))[0] for p in meta.stamped_files(root)]
    tile_entries = []
    for folder in meta.tile_folders(root):
        layer = folder.name + tiles1.LAYER_SUFFIX
        if layer not in parts['tiles']:
            raise FormatError(f'no fragment gives the licence and credits of tiles/{folder.name}/ ({layer})')
        tile_entries.append(meta.describe_tiles(folder, {**parts['tiles'][layer], 'layer': layer}))
    entries += tile_entries
    used = {cid for e in entries for cid in e['credit_ids']}
    credits = {}
    for cid in sorted(used):
        if cid not in parts['credits']:
            raise FormatError(f'no builder gave the credit "{cid}" that a file cites')
        c = dict(parts['credits'][cid])
        c.setdefault('license', next(e['license'] for e in entries if cid in e['credit_ids']))
        credits[cid] = {k: c.get(k) for k in ('short', 'text', 'url', 'license')}
    layers = {e['layer'] for e in entries}
    for layer in ('web_real', 'web_fill'):
        if layer in layers and layer not in parts['nr']:
            parts['nr'][layer] = measured_nr(root, layer)
    anchors = parts['scale_anchors'] or default_anchors()
    anchors = sorted(anchors, key=lambda a: a['r'] * meta.UNIT_KM[a['unit']])
    m = meta.build_meta(root, build, credits=credits, accuracy={k: v for k, v in parts['accuracy'].items() if k in layers},
                        nr=parts['nr'], scale_anchors=anchors, images=parts['images'], tiles=tile_entries)
    path = meta.write_meta(root, m)
    try:
        return validate.validate_build(root, complete=complete, forbid_fixture=forbid_fixture)
    except validate.ValidationError:
        path.unlink()
        raise


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description='Assemble meta.json for files builder scripts wrote.')
    parser.add_argument('root')
    parser.add_argument('build')
    parser.add_argument('--complete', action='store_true')
    parser.add_argument('--forbid-fixture', action='store_true')
    args = parser.parse_args(argv)
    try:
        summary = assemble(args.root, args.build, complete=args.complete, forbid_fixture=args.forbid_fixture)
    except (FormatError, validate.ValidationError, OSError, KeyError, json.JSONDecodeError) as err:
        print(f'ASSEMBLY FAILED: {err}', file=sys.stderr)
        return 1
    print(f'assembled and validated {summary["build"]}: {summary["files"]} files, {summary["bytes"]} bytes')
    for layer, count in summary['points'].items():
        print(f'  {layer}: {count}')
    for layer, t in summary.get('tiles', {}).items():
        print(f'  {layer}: {t["count"]} tiles, {t["tile_bytes"]} bytes')
    return 0


if __name__ == '__main__':
    sys.exit(main())
