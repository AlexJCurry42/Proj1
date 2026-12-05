"""Gathering a build from several places, restamping, and landmarks that
survive a refusing third-party site. No network.

    python -m unittest discover -s tools/universe/tests -t .
"""

import hashlib
import json
import shutil
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest import mock

from tools.universe import assemble, gather, jsonlayer, make_fixture, publish, upc, validate
from tools.universe._container import FormatError

REPO = Path(__file__).resolve().parents[3]
FIXTURE = REPO / 'tests' / 'fixtures' / 'universe'
FX = FIXTURE / make_fixture.BUILD


def _fragment(directory, credits, accuracy):
    (directory / 'manifest-x.json').write_text(json.dumps({'credits': credits, 'accuracy': accuracy}))


class Gather(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def source(self, name, rank, files, credits, accuracy, layers=None):
        d = self.tmp / name
        d.mkdir()
        for f in files:
            shutil.copy(FX / f, d / f)
        _fragment(d, credits, accuracy)
        return gather._scan(gather.Source(name, rank, d), layers)

    def run_gather(self, sources):
        with redirect_stdout(StringIO()):
            return gather.gather(self.tmp / 'out', sources, date='20261204')

    def test_precedence_credits_and_restamp(self):
        published = gather.published_source(FIXTURE)
        sim = {'simulated': {'short': 'S', 'text': 'T', 'url': None, 'license': 'CC0-1.0'}}
        # A run that also kept web_real tiers, but may give only its fill.
        run = self.source('run', 1, ['web_fill_t0.upc', 'web_real_t0.upc'], sim,
                          {'web_fill': 'Simulated.'}, layers={'web_fill'})
        fresh = self.source('fresh', 2, ['clusters.json'], {}, {})       # no credits of its own
        build = self.run_gather([published, run, fresh])
        out = self.tmp / 'out' / build
        kept = self.tmp / 'out' / make_fixture.BUILD
        self.assertRegex(build, r'^u-20261204-[0-9a-f]{7}$')
        self.assertNotEqual(build, make_fixture.BUILD)
        # web_fill comes whole from the run (one tier), web_real whole from the published build.
        # Each file already names a real build, so it keeps its bytes and its folder (its URL).
        self.assertTrue((kept / 'web_fill_t0.upc').is_file())
        self.assertFalse((kept / 'web_fill_t1.upc').exists())
        self.assertTrue((kept / 'web_real_t4.upc').is_file())
        for name in ('web_fill_t0.upc', 'web_real_t4.upc', 'clusters.json'):
            self.assertEqual((kept / name).read_bytes(), (FX / name).read_bytes(), name)
        self.assertEqual(sorted(p.name for p in out.iterdir()), ['manifest-gathered.json'])
        # Credits: the run's own for the fill; the published meta.json's for the rest.
        frag = json.loads((out / 'manifest-gathered.json').read_text())
        self.assertEqual(frag['credits']['simulated'], sim['simulated'])
        self.assertIn('curated', frag['credits'])
        self.assertEqual(frag['accuracy']['web_fill'], 'Simulated.')
        # Same content, same id; different content, different id.
        shutil.rmtree(self.tmp / 'out')
        self.assertEqual(self.run_gather([published, run, fresh]), build)
        shutil.rmtree(self.tmp / 'out')
        self.assertNotEqual(self.run_gather([published, fresh]), build)

    def test_a_run_hands_over_an_image_its_fragment_names(self):
        d = self.tmp / 'run'
        d.mkdir()
        shutil.copy(FX / 'earth_color_128.png', d / 'earth_color_128.png')
        credit = {'nasa_bmng': {'short': 'NASA', 'text': 'Blue Marble', 'url': None, 'license': 'Public domain (NASA)'}}
        info = {'layer': 'earth_color', 'license': 'Public domain (NASA)', 'credit_ids': ['nasa_bmng']}
        (d / 'manifest-globes.json').write_text(json.dumps({'credits': credit, 'accuracy': {'earth_color': 'A picture.'},
                                                            'images': {'earth_color_128.png': info}}))
        run = gather._scan(gather.Source('run', 1, d), None)
        self.assertIn('earth_color', run.layers)
        build = self.run_gather([run])
        out = self.tmp / 'out' / build
        self.assertTrue((out / 'earth_color_128.png').is_file())
        frag = json.loads((out / 'manifest-gathered.json').read_text())
        self.assertEqual(frag['images']['earth_color_128.png'], info)
        # An image no fragment names stays a side file: nothing is published without its licence and credit.
        d2 = self.tmp / 'bare'
        d2.mkdir()
        shutil.copy(FX / 'earth_color_128.png', d2 / 'earth_color_128.png')
        self.assertNotIn('earth_color', gather._scan(gather.Source('bare', 1, d2), None).layers)

    def test_a_credit_no_source_gives_stops_the_build(self):
        run = self.source('run', 1, ['web_fill_t0.upc'], {}, {})
        with self.assertRaisesRegex(FormatError, 'simulated'):
            self.run_gather([run])


class PublishOnlyWhatChanged(unittest.TestCase):
    """Two publishes in a row, as the build workflow does them (gather,
    assemble, publish into universe/), where exactly one small layer changed:
    every other file keeps its path and its bytes, and meta.json names all."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def publish(self, universe, fresh_files, n, date):
        """One run: the builders wrote `fresh_files` {name: bytes} under the provisional id."""
        fresh = self.tmp / f'fresh{n}'
        fresh.mkdir()
        for name, data in fresh_files.items():
            (fresh / name).write_bytes(gather.restamp(data, 'json', gather.PROVISIONAL_BUILD))
        out = self.tmp / f'out{n}'
        with redirect_stdout(StringIO()):
            sources = [gather.published_source(universe), gather._scan(gather.Source('this run', 1, fresh), None)]
            build = gather.gather(out, sources, date=date)
            assemble.assemble(out, build)
            report = publish.publish(out, universe)
        validate.validate_build(universe)
        return build, report

    @staticmethod
    def snapshot(universe):
        return {p.relative_to(universe).as_posix(): p.read_bytes()
                for p in universe.rglob('*') if p.is_file() and p.name != 'meta.json'}

    def test_one_small_layer_changes_everything_else_stays(self):
        # The repository's universe/ as published before stamps: base "<build>/", bare names.
        universe = self.tmp / 'universe'
        shutil.copytree(FIXTURE, universe)
        m = json.loads((universe / 'meta.json').read_text())
        m['base'] = make_fixture.BUILD + '/'
        for f in m['files']:
            f['path'] = f['path'].split('/', 1)[1]
        (universe / 'meta.json').write_text(json.dumps(m))
        before = self.snapshot(universe)
        spacecraft = (FX / 'spacecraft.json').read_bytes()

        # 1. The builders rerun spacecraft and get the same data: nothing is added or removed.
        b1, r1 = self.publish(universe, {'spacecraft.json': spacecraft}, 1, '20261205')
        self.assertEqual((r1['added'], r1['removed']), ([], []))
        self.assertEqual(self.snapshot(universe), before)
        m1 = json.loads((universe / 'meta.json').read_text())
        self.assertEqual((m1['build'], m1['base']), (b1, ''))

        # 2. Spacecraft changes: one new file, the old one goes, every other file is untouched.
        changed = spacecraft.replace(b'"Voyager 1"', b'"Voyager One"')
        self.assertNotEqual(changed, spacecraft)
        b2, r2 = self.publish(universe, {'spacecraft.json': changed}, 2, '20261206')
        self.assertNotEqual(b2, b1)
        self.assertEqual(r2['added'], [f'{b2}/spacecraft.json'])
        self.assertEqual(r2['removed'], [f'{make_fixture.BUILD}/spacecraft.json'])
        after = self.snapshot(universe)
        old = f'{make_fixture.BUILD}/spacecraft.json'
        self.assertEqual({k: v for k, v in after.items() if k != f'{b2}/spacecraft.json'},
                         {k: v for k, v in before.items() if k != old})
        # meta.json names every file on disk, with its bytes and hash, and nothing else.
        m2 = json.loads((universe / 'meta.json').read_text())
        self.assertEqual({f['path'] for f in m2['files']}, set(after))
        for f in m2['files']:
            self.assertEqual(f['sha256'], hashlib.sha256(after[f['path']]).hexdigest(), f['path'])
            self.assertEqual(f['bytes'], len(after[f['path']]))
        self.assertEqual(jsonlayer.read_layer(universe / b2 / 'spacecraft.json')['build'], b2)


class RunThatKeptABuild(unittest.TestCase):
    """An earlier run may keep an assembled build (meta.json and a build
    folder among other folders), as the fill engineer's dev run did."""

    def test_layers_come_from_its_meta_json_with_their_credits(self):
        s = gather.run_source(FIXTURE, 1, {'web_fill'})
        self.assertEqual(sorted(s.layers), ['web_fill'])
        self.assertTrue(all(path.is_file() for path, _, _ in s.layers['web_fill']))
        self.assertIn('simulated', s.credits)

    def test_a_layer_it_does_not_hold_stops_the_build(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / '123'
            shutil.copytree(FIXTURE, run)
            m = json.loads((run / 'meta.json').read_text(encoding='utf-8'))
            m['files'] = [f for f in m['files'] if f['layer'] != 'web_fill']
            (run / 'meta.json').write_text(json.dumps(m), encoding='utf-8')
            with self.assertRaisesRegex(FormatError, 'holds no web_fill layer'):
                gather.run_source(run, 1, {'web_fill'})


class Landmarks(unittest.TestCase):
    """A refused check keeps the last verified item; a contradiction drops it."""

    def run_builder(self, ned, arxiv_refuses=True):
        from tools.universe.builders import landmarks
        published = REPO / 'universe' / 'meta.json'
        if not published.is_file():
            self.skipTest('no published build in this checkout')
        meta = json.loads(published.read_text())
        with tempfile.TemporaryDirectory() as tmp:
            # a build that reuses files lists each with its own path; older ones sit under 'base'
            listed = [f['path'] for f in meta.get('files', []) if f.get('path', '').endswith('clusters.json')]
            source = published.parent / (listed[0] if listed else Path(meta['base']) / 'clusters.json')
            shutil.copy(source, Path(tmp) / 'clusters.json')

            def refuse(self, url):
                self.refused = 'HTTP Error 429: Too Many Requests'
                raise landmarks.Unavailable(self.refused)
            with mock.patch.object(landmarks, 'ned_lookup', ned), \
                    mock.patch.object(landmarks.Arxiv, '_get', refuse), redirect_stdout(StringIO()):
                landmarks.main(['--out', tmp, '--cache', tmp, '--previous', str(published)])
            return json.loads((Path(tmp) / 'landmarks.json').read_text())

    def test_nothing_answers_every_item_kept_with_its_date(self):
        def down(name, cache):
            raise RuntimeError('could not fetch NED: HTTP Error 503')
        doc = self.run_builder(down)
        self.assertEqual(doc['count'], 16)
        self.assertEqual(len(doc['not_reverified']), 16)
        self.assertEqual(doc['left_out'], [])
        self.assertTrue(all(item['verified'] == '2026-12-03' for item in doc['items']))

    def test_a_contradiction_drops_the_item(self):
        def ned(name, cache):
            if name == '3C 273':
                return None                    # NED answers: no such object
            raise RuntimeError('timeout')
        doc = self.run_builder(ned)
        self.assertEqual(doc['left_out'], ['3c-273'])
        self.assertEqual(doc['count'], 15)



class RingsProfileIsPublished(unittest.TestCase):
    """builders/rings.py's output (here its MADE-UP fixture, tests/fixtures/universe-rings, written by
    `rings.py --fixture`) goes through gather, assemble and publish like sundisc.py's sun_disc picture: one image
    entry, layer saturn_rings, with its `profile`, licence, credit and accuracy sentence in meta.json."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def test_the_profile_becomes_the_saturn_rings_layer(self):
        universe = self.tmp / 'universe'
        shutil.copytree(FIXTURE, universe)
        fresh = self.tmp / 'fresh'
        shutil.copytree(REPO / 'tests' / 'fixtures' / 'universe-rings', fresh)
        frag = json.loads((fresh / 'manifest-rings.json').read_text())
        out = self.tmp / 'out'
        with redirect_stdout(StringIO()):
            sources = [gather.published_source(universe), gather._scan(gather.Source('this run', 1, fresh), None)]
            build = gather.gather(out, sources, date='20261205')
            assemble.assemble(out, build)
            publish.publish(out, universe)
        validate.validate_build(universe)
        m = json.loads((universe / 'meta.json').read_text())
        [e] = [f for f in m['files'] if f['layer'] == 'saturn_rings']
        png = (fresh / 'saturn_rings_profile.png').read_bytes()
        self.assertEqual(e['path'], f'{build}/saturn_rings_profile.png')
        self.assertEqual((e['format'], e['width'], e['height'], e['media_type'], e['simulated']),
                         ('image', 4096, 1, 'image/png', False))
        self.assertEqual(e['profile'], frag['images']['saturn_rings_profile.png']['profile'])
        self.assertEqual(e['sha256'], hashlib.sha256(png).hexdigest())
        self.assertEqual((universe / e['path']).read_bytes(), png)
        self.assertEqual(e['credit_ids'], ['rings_fixture'])
        self.assertIn('NOT CASSINI DATA', m['credits']['rings_fixture']['text'])
        self.assertIn('NOT CASSINI DATA', m['accuracy']['saturn_rings'])
        # The other layers came from the published build unchanged.
        before = json.loads((FIXTURE / 'meta.json').read_text())
        self.assertEqual({f['layer'] for f in m['files']} - {'saturn_rings'}, {f['layer'] for f in before['files']})


if __name__ == '__main__':
    unittest.main()
