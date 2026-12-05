"""Body tiles (tiles1) from the builder to universe/tiles/<body>/: bodytiles.py --from-file, gather,
assemble, publish. The manifest entry, reuse from the published build and from an earlier run, and a
re-publish that removes the tiles the new index no longer names. No network; needs Pillow
(tools/universe/builders/requirements-globes.txt).

    python -m unittest tools.universe.tests.test_tiles_publish
"""

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest import mock

import numpy as np

from tools.universe import assemble, gather, meta, publish, tiles1, validate
from tools.universe._container import FormatError

try:
    from PIL import Image
except ImportError:          # the foundation's own pinned set is numpy only
    Image = None

REPO = Path(__file__).resolve().parents[3]
FIXTURE = REPO / 'tests' / 'fixtures' / 'universe'


def _picture(path: Path, w: int = 2048, seed: int = 1) -> Path:
    """A smooth equirectangular test picture (w x w/2 PNG)."""
    h = w // 2
    lon = np.linspace(0, 2 * np.pi, w, endpoint=False)[None, :]
    lat = np.linspace(-np.pi / 2, np.pi / 2, h)[:, None]
    rng = np.random.default_rng(seed)
    a, b, c = rng.uniform(0.5, 2.0, 3)
    img = np.stack(np.broadcast_arrays(128 + 100 * np.cos(lat) * np.cos(a * lon), 128 + 90 * np.sin(b * lat),
                                       128 + 80 * np.sin(c * lon) * np.cos(lat)), -1)
    Image.fromarray(np.clip(np.rint(img), 0, 255).astype(np.uint8)).save(path)
    return path


@unittest.skipIf(Image is None, 'needs Pillow')
class TilesToUniverse(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.universe = self.tmp / 'universe'
        shutil.copytree(FIXTURE, self.universe)       # an earlier published build, with no tiles
        self.runs = 0

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def build_tiles(self, *args, seed=1) -> Path:
        """bodytiles.py --from-file as the build workflow runs it (UNIVERSE_OUT = the run's fresh folder)."""
        from tools.universe.builders import bodytiles
        self.runs += 1
        fresh = self.tmp / f'fresh{self.runs}'
        pic = _picture(self.tmp / f'pic{self.runs}.png', seed=seed)
        with mock.patch.dict(os.environ, {'UNIVERSE_OUT': str(fresh)}), redirect_stdout(StringIO()):
            self.assertEqual(bodytiles.main(['--from-file', str(pic), '--name', 'earth', *args]), 0)
        return fresh

    def publish(self, sources, date='20261205'):
        self.runs += 1
        out = self.tmp / f'out{self.runs}'
        with redirect_stdout(StringIO()):
            build = gather.gather(out, [gather.published_source(self.universe)] + sources, date=date)
            assemble.assemble(out, build)
            report = publish.publish(out, self.universe)
        validate.validate_build(self.universe)
        return build, report, out

    def tile_files(self):
        return tiles1.tree_files(self.universe / 'tiles' / 'earth')

    def test_build_gather_assemble_publish_reuse_and_stale_tiles(self):
        # 1. The builder writes the folder and a fragment that names it.
        fresh = self.build_tiles()
        frag = json.loads((fresh / 'manifest-bodytiles-earth.json').read_text())
        t = frag['tiles']['earth_tiles']
        self.assertEqual((t['format'], t['body'], t['dir'], t['count'], t['simulated']),
                         ('tiles1', 'earth', 'bodytiles/earth', 30, False))
        self.assertEqual((t['license'], t['credit_ids']), (tiles1.TEST_LICENSE, ['test_picture']))
        self.assertIn('test_picture', frag['credits'])
        self.assertIn('earth_tiles', frag['accuracy'])
        index = json.loads((fresh / 'bodytiles' / 'earth' / 'index.json').read_text())
        self.assertEqual(index['tiles_sha256'], t['tiles_sha256'])

        # 2. Gather, assemble, publish: universe/tiles/earth/ holds the index and the 30 tiles, meta.json names it.
        before = {p.relative_to(self.universe).as_posix() for p in self.universe.rglob('*') if p.is_file()}
        b1, r1, out1 = self.publish([gather._scan(gather.Source('this run', 1, fresh), None)])
        self.assertTrue((out1 / 'tiles' / 'earth' / 'index.json').is_file())
        self.assertEqual(len(self.tile_files()), 30)
        self.assertEqual(sorted(r1['added']),
                         sorted(['tiles/earth/index.json'] + [f'tiles/earth/{p}' for p in self.tile_files()]))
        self.assertEqual((r1['removed'], r1['replaced']), ([], []))
        m1 = json.loads((self.universe / 'meta.json').read_text())
        [e] = m1['tiles']
        self.assertEqual({k: e[k] for k in ('id', 'layer', 'body', 'format', 'path', 'count', 'simulated', 'credit_ids')},
                         {'id': 'earth_tiles', 'layer': 'earth_tiles', 'body': 'earth', 'format': 'tiles1',
                          'path': 'tiles/earth/index.json', 'count': 30, 'simulated': False, 'credit_ids': ['test_picture']})
        self.assertEqual(e['sha256'], tiles1.sha256_file(self.universe / 'tiles' / 'earth' / 'index.json'))
        self.assertEqual(e['tiles_sha256'], t['tiles_sha256'])
        self.assertIn('earth_tiles', m1['accuracy'])
        self.assertNotIn('earth_tiles', {f['layer'] for f in m1['files']}, 'the tiles are not files of a build')
        self.assertTrue(before - {'meta.json'} <= {p.relative_to(self.universe).as_posix()
                                                   for p in self.universe.rglob('*') if p.is_file()})
        # A local test picture is never published by the workflow (assemble --forbid-fixture).
        with self.assertRaisesRegex(validate.ValidationError, 'local test picture'):
            validate.validate_build(self.universe, forbid_fixture=True)
        # The app's own index reader agrees (check_build.mjs: every tile the index names, the digest).
        if shutil.which('node'):
            js = subprocess.run(['node', str(REPO / 'tools' / 'universe' / 'check_build.mjs'), str(self.universe)],
                                capture_output=True, text=True)
            self.assertEqual(js.returncode, 0, js.stdout + js.stderr)
            stray = self.universe / 'tiles' / 'earth' / 'color' / '0' / '0' / '7_7.jpg'
            stray.write_bytes(b'x')
            js = subprocess.run(['node', str(REPO / 'tools' / 'universe' / 'check_build.mjs'), str(self.universe)],
                                capture_output=True, text=True)
            self.assertIn('1 not in the index', js.stderr)
            stray.unlink()

        # 3. Reuse from the published build (no builder ran): nothing under tiles/ changes.
        snap = {p: (self.universe / 'tiles' / 'earth' / p).read_bytes() for p in self.tile_files()}
        b2, r2, _ = self.publish([], date='20261206')
        self.assertEqual(b2.rsplit('-', 1)[1], b1.rsplit('-', 1)[1], 'the same content, the same hash')
        self.assertEqual((r2['added'], r2['removed'], r2['replaced']), ([], [], []))
        self.assertEqual({p: (self.universe / 'tiles' / 'earth' / p).read_bytes() for p in self.tile_files()}, snap)

        # 4. Reuse from an earlier run's kept output, asked for by layer.
        run = gather.run_source(fresh, 1, {'earth_tiles'})
        self.assertEqual(list(run.layers), ['earth_tiles'])
        _, r3, _ = self.publish([run], date='20261207')
        self.assertEqual((r3['added'], r3['removed'], r3['replaced']), ([], [], []))

        # 5. A new map capped at level 0: the 24 level-1 tiles go, the index and the level-0 tiles are replaced.
        fresh2 = self.build_tiles('--max-level', '0', seed=2)
        _, r4, _ = self.publish([gather._scan(gather.Source('this run', 1, fresh2), None)], date='20261208')
        self.assertEqual(len(r4['removed']), 24)
        self.assertTrue(all(p.startswith('tiles/earth/color/1/') for p in r4['removed']))
        self.assertIn('tiles/earth/index.json', r4['replaced'])
        self.assertEqual(len(self.tile_files()), 6)
        self.assertFalse((self.universe / 'tiles' / 'earth' / 'color' / '1').exists(), 'empty folders go too')
        [e4] = json.loads((self.universe / 'meta.json').read_text())['tiles']
        self.assertEqual(e4['count'], 6)

    def test_a_folder_that_is_not_its_index_stops_the_build(self):
        fresh = self.build_tiles('--max-level', '0')
        (fresh / 'bodytiles' / 'earth' / 'color' / '0' / '0' / '9_9.jpg').write_bytes(b'\xff\xd8 stray')
        with self.assertRaisesRegex(FormatError, 'not named 1'), redirect_stdout(StringIO()):
            gather.gather(self.tmp / 'out', [gather._scan(gather.Source('this run', 1, fresh), None)])

    def test_a_tile_changed_after_assembly_stops_the_publish(self):
        fresh = self.build_tiles('--max-level', '0')
        out = self.tmp / 'out'
        with redirect_stdout(StringIO()):
            build = gather.gather(out, [gather.published_source(self.universe),
                                        gather._scan(gather.Source('this run', 1, fresh), None)], date='20261205')
            assemble.assemble(out, build)
        tile = out / 'tiles' / 'earth' / 'color' / '0' / '2' / '0_0.jpg'
        tile.write_bytes(tile.read_bytes() + b'\0')
        with self.assertRaisesRegex(publish.PublishError, 'differ from meta.json'):
            publish.publish(out, self.universe)
        with self.assertRaisesRegex(validate.ValidationError, 'tiles_sha256'):
            validate.validate_build(out)


@unittest.skipIf(Image is None, 'needs Pillow')
class PlanetMapsPublish(TilesToUniverse):
    """BODIES-PLAN items 11 and 12: a planet map's folder publishes like the Moon's, a body not rebuilt is carried
    forward from the published build, and a build over the cap of universe/ stops at gather."""

    def build_planet(self, name, *args) -> Path:
        from tools.universe.builders import bodytiles
        self.runs += 1
        fresh = self.tmp / f'fresh{self.runs}'
        pic = self.tmp / f'planet{self.runs}.png'
        _picture(pic)
        img = np.asarray(Image.open(pic)).copy()
        img[img.shape[0] * 3 // 4:] = 0                       # no data south of 45 S, as New Horizons' Pluto
        Image.fromarray(img).save(pic)
        with mock.patch.dict(os.environ, {'UNIVERSE_OUT': str(fresh)}), redirect_stdout(StringIO()):
            self.assertEqual(bodytiles.main(['--from-file', str(pic), '--name', name, *args]), 0)
        return fresh

    def test_planet_published_beside_a_carried_body(self):
        self.publish([gather._scan(gather.Source('this run', 1, self.build_tiles()), None)])
        earth_index = (self.universe / 'tiles' / 'earth' / 'index.json').read_bytes()
        fresh = self.build_planet('pluto')
        frag = json.loads((fresh / 'manifest-bodytiles-pluto.json').read_text())
        self.assertEqual(frag['tiles']['pluto_tiles']['dir'], 'bodytiles/pluto')
        _, report, _ = self.publish([gather._scan(gather.Source('this run', 1, fresh), None)], date='20261206')
        m = json.loads((self.universe / 'meta.json').read_text())
        self.assertEqual([e['layer'] for e in m['tiles']], ['earth_tiles', 'pluto_tiles'])
        self.assertEqual((self.universe / 'tiles' / 'earth' / 'index.json').read_bytes(), earth_index, 'carried')
        self.assertFalse(any(p.startswith('tiles/earth/') for p in report['added'] + report['replaced']))
        pluto = json.loads((self.universe / 'tiles' / 'pluto' / 'index.json').read_text())
        self.assertAlmostEqual(pluto['coverage']['unimaged_percent'], 14.6, delta=0.5)
        self.assertIn('unimaged_fraction', pluto['channels']['color'])
        if shutil.which('node'):
            js = subprocess.run(['node', str(REPO / 'tools' / 'universe' / 'check_build.mjs'), str(self.universe)],
                                capture_output=True, text=True)
            self.assertEqual(js.returncode, 0, js.stdout + js.stderr)

    def test_a_build_over_the_cap_stops_at_gather(self):
        fresh = self.build_planet('mars', '--max-level', '0')
        sources = [gather.published_source(self.universe), gather._scan(gather.Source('this run', 1, fresh), None)]
        with mock.patch.object(gather, 'MAX_BUILD_BYTES', 1000), redirect_stdout(StringIO()), \
                self.assertRaisesRegex(FormatError, r'over the 1,000 cap of universe/ \(largest tile folders: mars_tiles'):
            gather.gather(self.tmp / 'out', sources)
        self.assertEqual(gather.MAX_BUILD_BYTES, 300_000_000)

    test_build_gather_assemble_publish_reuse_and_stale_tiles = None
    test_a_folder_that_is_not_its_index_stops_the_build = None
    test_a_tile_changed_after_assembly_stops_the_publish = None


class TilesEntrySchema(unittest.TestCase):
    """meta.json's `tiles` list: only tiles1 layers, at their fixed path, credited."""

    def test_check_meta_refuses_a_bad_entry(self):
        m = json.loads((FIXTURE / 'meta.json').read_text())
        cid = m['files'][0]['credit_ids'][0]
        good = {'id': 'moon_tiles', 'layer': 'moon_tiles', 'body': 'moon', 'format': 'tiles1',
                'path': 'tiles/moon/index.json', 'bytes': 10, 'sha256': '0' * 64, 'count': 6, 'tile_bytes': 600,
                'tiles_sha256': '1' * 64, 'simulated': False, 'license': 'x', 'credit_ids': [cid]}
        m['tiles'] = [good]
        m['accuracy']['moon_tiles'] = 'A sentence.'
        meta.check_meta(m)
        for change, message in (({'path': 'u-20261204-6fb9294/index.json'}, 'path must be'),
                                ({'layer': 'moon_color', 'id': 'moon_color'}, 'not a tiles1 layer'),
                                ({'simulated': True}, 'simulated False'),
                                ({'credit_ids': ['nobody']}, 'credits that do not exist')):
            m['tiles'] = [{**good, **change}]
            with self.assertRaisesRegex(FormatError, message):
                meta.check_meta(m)
        m['tiles'] = [good]
        del m['accuracy']['moon_tiles']
        with self.assertRaisesRegex(FormatError, 'accuracy'):
            meta.check_meta(m)


if __name__ == '__main__':
    unittest.main()
