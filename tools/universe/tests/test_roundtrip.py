"""UPC1 round trip: Python writes, Python reads, JavaScript reads; all agree.

    python -m unittest discover -s tools/universe/tests -t .
"""

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import numpy as np

from tools.universe import cosmo, tiers, upc
from tools.universe._container import FormatError

REPO = Path(__file__).resolve().parents[3]
JS_DECODE = Path(__file__).resolve().parent / 'js_decode.mjs'
BUILD = 'u-20261203-0000000'


def _sample(n=5000, simulated=False):
    u = tiers.uniform(np.arange(3 * n), 'test/xyz').reshape(n, 3)
    xyz = (u - 0.5) * 2000.0
    xyz[0] = [-16384.0, 16383.5, 0.0]             # the int16 extremes at step 0.5
    lattice = upc.Lattice((0.0, 0.0, 0.0), 0.5)
    v = lattice.quantise(xyz)
    kind = (tiers.uniform(np.arange(n), 'test/kind') * 4).astype(np.int64)
    env = np.where(np.arange(n) % 3 == 0, -1, kind)
    source = upc.SOURCE_SIMULATED if simulated else upc.SOURCE['desi_dr1']
    cls = upc.make_cls(kind, source=source, env=env)
    abs_g = (tiers.uniform(np.arange(n), 'test/g') * 256).astype(np.uint8)
    fields = dict(layer='web_fill' if simulated else 'web_real', tier=0, fraction=(0.0, 0.05),
                  unit='Mpc', origin='SSB', lattice=lattice, v=v, cls=cls, simulated=simulated,
                  source='test', license='CC0-1.0', credit_ids=['simulated' if simulated else 'desi_dr1'],
                  build=BUILD, attrs=[upc.Attr('abs_g', abs_g)],
                  extra={'attr_scales': {'abs_g': upc.SCALE_ABS_G}, 'note': 'kept'})
    return fields, xyz


class RoundTrip(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def js(self, *paths):
        if shutil.which('node') is None:
            self.skipTest('node not installed')
        out = subprocess.run(['node', str(JS_DECODE), *map(str, paths)], cwd=REPO, check=True,
                             capture_output=True, text=True).stdout
        return [json.loads(line) for line in out.splitlines()]

    def test_python_and_javascript_read_what_python_wrote(self):
        fields, xyz = _sample()
        blob = upc.encode(**fields)
        f = upc.decode(blob)
        # Python: the same points, attributes and extra header fields, in Morton order.
        order = np.lexsort((fields['attrs'][0].values, fields['cls'], upc.morton_keys(fields['v'])))
        np.testing.assert_array_equal(f.v, fields['v'][order])
        np.testing.assert_array_equal(f.cls, fields['cls'][order])
        np.testing.assert_array_equal(f.attrs['abs_g'], fields['attrs'][0].values[order])
        self.assertEqual(f.header['note'], 'kept')
        self.assertLessEqual(np.abs(f.positions() - xyz[order]).max(), 0.25 + 1e-12)
        # The bytes do not depend on the order the points were given in.
        shuffled = dict(fields, v=fields['v'][::-1], cls=fields['cls'][::-1],
                        attrs=[upc.Attr('abs_g', fields['attrs'][0].values[::-1])])
        self.assertEqual(upc.encode(**shuffled), blob)
        # JavaScript decodes exactly the same values in the same order.
        path = self.tmp / 'a.upc'
        path.write_bytes(blob)
        (result,) = self.js(path)
        self.assertTrue(result['ok'], result)
        self.assertEqual(result['decoded_sha256'], f.decoded_sha256())

    def test_corrupt_files_are_rejected_by_both_readers(self):
        fields, _ = _sample(200)
        blob = upc.encode(**fields)
        sim = upc.encode(**dict(_sample(200, simulated=True)[0]))
        header, body = blob[:8 + int.from_bytes(blob[4:8], 'little')], blob[8 + int.from_bytes(blob[4:8], 'little'):]
        cases = {
            'truncated': blob[:-4],
            'trailing': blob + b'\0\0\0\0',
            # header says real, every point carries source 15
            'flag': sim.replace(b'"simulated":true', b'"simulated":false'),
            # a u8 block whose length disagrees with the point count
            'blocklen': header.replace(b'"name":"abs_g","enc":"u8","bytes":200',
                                       b'"name":"abs_g","enc":"u8","bytes":204') + body + b'\0' * 4,
        }
        for name, data in cases.items():
            with self.subTest(name):
                with self.assertRaises(FormatError):
                    upc.decode(data)
        paths = []
        for name, data in cases.items():
            (self.tmp / f'{name}.upc').write_bytes(data)
            paths.append(self.tmp / f'{name}.upc')
        for result in self.js(*paths):
            self.assertFalse(result['ok'], result)


class Assemble(unittest.TestCase):
    """What the build workflow does with builder-script output."""

    def test_fixture_files_plus_fragments_become_a_valid_build(self):
        from tools.universe import assemble, make_fixture
        src = REPO / 'tests' / 'fixtures' / 'universe' / make_fixture.BUILD
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / make_fixture.BUILD
            out.mkdir()
            for name in ('web_real_t0.upc', 'web_real_t1.upc', 'stars_near_t0.upc', 'clusters.json'):
                shutil.copy(src / name, out / name)
            credits = {k: dict(v) for k, v in make_fixture.CREDITS.items()}
            for c in credits.values():
                c.pop('license')               # filled in from the files that cite it
            (out / 'manifest-test.json').write_text(json.dumps(
                {'files': [], 'credits': credits, 'accuracy': make_fixture.ACCURACY}))
            (out / 'build.log').write_text('side file')
            summary = assemble.assemble(tmp, make_fixture.BUILD)
            self.assertEqual(summary['files'], 4)
            self.assertTrue((Path(tmp) / 'extras' / 'build.log').is_file())
            meta = json.loads((Path(tmp) / 'meta.json').read_text())
            self.assertEqual(meta['base'], '')
            self.assertTrue(all(f['path'].startswith(make_fixture.BUILD + '/') for f in meta['files']))
            self.assertIn('web_real', meta['nr'])


class Cosmology(unittest.TestCase):
    def test_design_check_values(self):
        s = cosmo.summary()
        self.assertEqual(s['age_Gyr'], 13.796)
        self.assertEqual(s['D_last_scattering_Mpc'], 13870.7)
        self.assertEqual(s['D_particle_horizon_Mpc'], 14151.2)
        # A few rows of docs/universe/work/cosmo_out.txt (astropy 8.0), every printed digit.
        for z, dc, lookback in ((0.0231, 102.2, 0.330), (1, 3402.4, 7.953), (14.44, 10375.9, 13.513)):
            self.assertEqual(round(cosmo.comoving_distance(z), 1), dc)
            self.assertEqual(round(cosmo.lookback_time(z), 3), lookback)
        self.assertEqual(len(cosmo.distance_table()['z']), 600)


if __name__ == '__main__':
    unittest.main()
