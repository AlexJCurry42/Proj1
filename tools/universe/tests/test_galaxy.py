"""The galaxy-model layers' foundation: HEALPix regions, the region writer,
the manifest and validator rules, and the galaxy fixture's determinism."""

import contextlib
import filecmp
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from tools.universe import frames, healpix, make_fixture, meta, regions, upc, validate
from tools.universe._container import FormatError
from tools.universe.builders.galaxy_geometry import InclinedDisc

# (RA, Dec) and their pixels from healpy 1.20.1, ang2pix(nside, ra, dec, lonlat=True, nest=True).
POINTS = ((0, 90), (0, -90), (10.6847, 41.269), (266.405, -28.9362), (359.999, 0.0), (45, 41.8103149),
          (123.4, -66.0), (200, 10))
HEALPY = {0: [0, 8, 0, 7, 4, 0, 9, 6], 1: [3, 32, 2, 28, 18, 3, 36, 25],
          6: [4095, 32768, 2709, 28830, 18773, 3072, 37488, 26524],
          13: [67108863, 536870912, 44385409, 472353240, 307582293, 50331648, 614206202, 434573501]}


class HealpixTest(unittest.TestCase):
    def test_matches_healpy(self):
        ra, dec = np.array(POINTS, dtype=float).T
        for order, want in HEALPY.items():
            self.assertEqual(healpix.radec2pix_nest(order, ra, dec).tolist(), want, f'order {order}')

    def test_nested_parent(self):
        v = np.random.default_rng(3).normal(size=(5000, 3))
        self.assertTrue((healpix.vec2pix_nest(6, v) >> 2 == healpix.vec2pix_nest(5, v)).all())


class InclinedDiscTest(unittest.TestCase):
    def test_placement(self):
        disc = InclinedDisc(10.6847, 41.269, 761000.0, 38.0, 77.0, 308.0)
        xyz, depth = disc.place([10.6847], [41.269])
        self.assertAlmostEqual(float(depth[0]), 0.0, places=6)
        # A star on the far (south-east) half of the minor axis lies behind the centre, by tan(i) x its offset.
        local = disc.to_icrs(0.0, 1000.0, 0.0)
        self.assertAlmostEqual(float(disc.depth_of(local)), 1000.0 * np.sin(np.radians(77.0)), delta=1.0)
        ra, dec, _ = frames.xyz_to_radec(local)
        self.assertGreater(float(disc.place([ra], [dec])[1][0]), 900.0)      # the sky position alone gives it back
        self.assertGreater(float(local @ disc.y_axis - disc.centre @ disc.y_axis), 0.0)
        with self.assertRaises(ValueError):
            InclinedDisc(10.0, 41.0, 1.0, 38.0, 77.0, 38.0)        # the near side must be on the minor axis


class RegionWriterTest(unittest.TestCase):
    def _write(self, out, xyz, sizes=(3, 50)):
        n = len(xyz)
        lattice = upc.Lattice((8000.0, 0.0, 0.0), 1.0)
        cls = upc.make_cls(np.full(n, upc.KIND['star']), source=upc.SOURCE['gaia_dr3'])
        attrs = {'abs_g': np.arange(n, dtype=np.uint8), 'bp_rp': np.full(n, 255, dtype=np.uint8)}
        return regions.write_region_layer(out, layer='milkyway_stars', xyz=xyz, tier_sizes=sizes, lattice=lattice,
                                          cls=cls, attrs=attrs, simulated=False, source='test', license='CC0-1.0',
                                          credit_ids=['gaia_dr3'], build='u-20261204-0000000',
                                          extra={'selection': 'test'})

    def test_tiers_and_regions(self):
        xyz = np.random.default_rng(5).normal(size=(40, 3)) * 1000.0
        with tempfile.TemporaryDirectory() as tmp:
            entries = self._write(Path(tmp), xyz)
            self.assertEqual([e['tier'] for e in entries][0], 0)
            self.assertIsNone(entries[0]['region'])
            self.assertEqual(entries[0]['count'], 3)
            self.assertEqual(sum(e['count'] for e in entries), 40)
            for e in entries:
                points = upc.read_upc(Path(tmp) / e['path'])
                validate.check_galaxy_layer(points)          # every point in its region, blocks, scales
                described, _, _ = meta.describe_file(Path(tmp) / e['path'])
                self.assertEqual((described['healpix_order'], described['region']), (1, e['region']))
            self.assertEqual(regions.tier_of(6, (2, 2)).tolist(), [0, 0, 1, 1, 1, 1])

    def test_validator_refuses_a_point_outside_its_region(self):
        xyz = np.random.default_rng(5).normal(size=(40, 3)) * 1000.0
        with tempfile.TemporaryDirectory() as tmp:
            entry = self._write(Path(tmp), xyz)[1]
            points = upc.read_upc(Path(tmp) / entry['path'])
            points.header['region'] = (entry['region'] + 1) % 48
            with self.assertRaises(FormatError):
                validate.check_galaxy_layer(points)

    def test_manifest_refuses_two_files_for_one_tier_and_region(self):
        base = {'layer': 'milkyway_stars', 'fraction': None, 'healpix_order': 1}
        files = [dict(base, id='a', tier=0, region=None), dict(base, id='b', tier=1, region=4),
                 dict(base, id='c', tier=1, region=4)]
        with self.assertRaises(FormatError):
            meta._check_tiers(files)
        files[2]['region'] = 5
        meta._check_tiers(files)
        files[0]['region'] = 2
        with self.assertRaises(FormatError):
            meta._check_tiers(files)


class GalaxyFrameChecksTest(unittest.TestCase):
    """check_galaxy_frames passes the galaxy fixture and catches a wrong frame or scale."""

    @classmethod
    def setUpClass(cls):
        root = make_fixture.DEFAULT_GALAXY_OUT
        m = meta.read_meta(root)
        cls.entries = [e for e in m['files'] if e['layer'] in validate.GALAXY_LAYERS]
        pos = {}
        for e in cls.entries:
            pos.setdefault(e['layer'], []).append(upc.read_upc(root / m['base'] / e['path']).positions())
        cls.pos = {k: np.concatenate(v) for k, v in pos.items()}

    def _fails(self, **changed):
        with self.assertRaises(FormatError):
            validate.check_galaxy_frames(dict(self.pos, **changed), self.entries)

    def test_fixture_passes(self):
        validate.check_galaxy_frames(self.pos, self.entries)

    def test_wrong_frames_are_caught(self):
        mw = self.pos['milkyway_sim']
        gc = np.median(mw, axis=0)
        tilt = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0.0]])
        self._fails(milkyway_sim=gc + (mw - gc) @ tilt.T)              # disc not in the Galactic plane
        self._fails(milkyway_sim=mw / 1000.0)                          # kpc written as pc
        self._fails(milkyway_stars=self.pos['milkyway_stars'] * 0.01)  # stars inside stars_near's bubble
        self._fails(andromeda_stars=self.pos['andromeda_stars'] * 0.5, andromeda_sim=self.pos['andromeda_sim'] * 0.5)
        m31 = np.concatenate([self.pos['andromeda_stars'], self.pos['andromeda_sim']])
        c = np.median(m31, axis=0)
        u = c / np.linalg.norm(c)
        k = np.array([[0, -u[2], u[1]], [u[2], 0, -u[0]], [-u[1], u[0], 0]])
        turn = np.eye(3) + np.sin(0.7) * k + (1 - np.cos(0.7)) * k @ k   # 40 degrees about the line of sight
        self._fails(andromeda_stars=c + (self.pos['andromeda_stars'] - c) @ turn.T,
                    andromeda_sim=c + (self.pos['andromeda_sim'] - c) @ turn.T)


class GalaxySkipTest(unittest.TestCase):
    """galaxy.py --skip m31 writes the Milky Way layers only and its manifest fragment
    names nothing of Andromeda; without it both galaxies are built. The fetches are
    replaced by the fixture's SYNTHETIC layer writers (no network)."""

    def _run(self, argv):
        from tools.universe import make_fixture_galaxy as fx
        from tools.universe.builders import galaxy
        build = 'u-20261204-0000000'
        called = []

        def fake(name, writer, result=dict):
            def run(report, *args, out, **kwargs):
                called.append(name)
                entries = writer(out, build)
                return result(entries=entries) if result is dict else entries
            return run

        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.dict(os.environ, {'UNIVERSE_OUT': tmp}), \
                mock.patch.object(galaxy, 'build_milkyway_stars', fake('mw', fx._milkyway_stars)), \
                mock.patch.object(galaxy, 'build_milkyway_sim', fake('mw_sim', fx._milkyway_sim, list)), \
                mock.patch.object(galaxy, 'build_andromeda_stars', fake('m31', fx._andromeda_stars)), \
                mock.patch.object(galaxy, 'build_andromeda_sim', fake('m31_sim', fx._andromeda_sim, list)), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(galaxy.main(argv), 0)
            fragment = json.loads((Path(tmp) / 'manifest-galaxy.json').read_text(encoding='utf-8'))
            written = sorted(p.name for p in Path(tmp).rglob('*.upc'))
        return called, fragment, written

    def test_skip_m31_builds_the_milky_way_only(self):
        called, fragment, written = self._run(['--skip', 'm31'])
        self.assertEqual(called, ['mw', 'mw_sim'])
        self.assertEqual({f['layer'] for f in fragment['files']}, {'milkyway_stars', 'milkyway_sim'})
        self.assertTrue(written)
        self.assertFalse([name for name in written if 'andromeda' in name])
        self.assertEqual(set(fragment['accuracy']), {'milkyway_stars', 'milkyway_sim'})
        self.assertNotIn('phat', fragment['credits'])
        self.assertNotIn('Andromeda', json.dumps(fragment['credits']))
        self.assertEqual(fragment['notes']['skipped']['m31']['layers'], ['andromeda_stars', 'andromeda_sim'])

    def test_default_builds_both(self):
        called, fragment, written = self._run([])
        self.assertEqual(sorted(called), ['m31', 'm31_sim', 'mw', 'mw_sim'])
        self.assertEqual({f['layer'] for f in fragment['files']},
                         {'milkyway_stars', 'milkyway_sim', 'andromeda_stars', 'andromeda_sim'})
        self.assertTrue([name for name in written if 'andromeda' in name])
        self.assertIn('phat', fragment['credits'])
        self.assertIn('Andromeda', fragment['credits']['galaxy_models']['text'])
        self.assertEqual(len(fragment['accuracy']), 4)
        self.assertNotIn('notes', fragment)


class GalaxyFixtureTest(unittest.TestCase):
    def test_regenerates_byte_for_byte(self):
        if make_fixture.GALAXY_IN_MAIN_FIXTURE:
            self.skipTest('the galaxy layers are in the main fixture, checked by the workflow')
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / 'galaxy'
            self.assertEqual(make_fixture.main(['--galaxy-out', str(out)]), 0)
            cmp = filecmp.dircmp(make_fixture.DEFAULT_GALAXY_OUT, out)
            build = make_fixture.GALAXY_BUILD
            inner = filecmp.dircmp(make_fixture.DEFAULT_GALAXY_OUT / build, out / build)
            self.assertEqual((cmp.left_only, cmp.right_only, cmp.diff_files), ([], [], []))
            self.assertEqual((inner.left_only, inner.right_only), ([], []))
            _, mismatch, errors = filecmp.cmpfiles(out / build, make_fixture.DEFAULT_GALAXY_OUT / build,
                                                   inner.common_files, shallow=False)
            self.assertEqual((mismatch, errors), ([], []))
            validate.validate_build(out)


if __name__ == '__main__':
    unittest.main()
