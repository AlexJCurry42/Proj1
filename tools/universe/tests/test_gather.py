"""Gathering a build from several places, restamping, and landmarks that
survive a refusing third-party site. No network.

    python -m unittest discover -s tools/universe/tests -t .
"""

import json
import shutil
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest import mock

from tools.universe import gather, jsonlayer, make_fixture, upc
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
        self.assertRegex(build, r'^u-20261204-[0-9a-f]{7}$')
        self.assertNotEqual(build, make_fixture.BUILD)
        # web_fill comes whole from the run (one tier), web_real whole from the published build.
        self.assertTrue((out / 'web_fill_t0.upc').is_file())
        self.assertFalse((out / 'web_fill_t1.upc').exists())
        self.assertTrue((out / 'web_real_t4.upc').is_file())
        # Restamped to the new id, with the build it came from; points unchanged.
        f = upc.read_upc(out / 'web_fill_t0.upc')
        self.assertEqual(f.header['build'], build)
        self.assertEqual(f.header['reused_from'], make_fixture.BUILD)
        self.assertEqual(f.decoded_sha256(), upc.read_upc(FX / 'web_fill_t0.upc').decoded_sha256())
        self.assertEqual(jsonlayer.read_layer(out / 'clusters.json')['build'], build)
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
            shutil.copy(published.parent / meta['base'] / 'clusters.json', Path(tmp) / 'clusters.json')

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


if __name__ == '__main__':
    unittest.main()
