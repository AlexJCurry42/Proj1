"""The galaxy builder without the network: selection rules on canned rows."""

import unittest

import numpy as np

from tools.universe.builders import galaxy_mw


def _gaia(n=200, seed=1):
    rng = np.random.default_rng(seed)
    plx = rng.uniform(0.2, 9.9, n)
    return {"source_id": np.arange(n, dtype=np.int64) + 10, "ra": rng.uniform(0, 360, n),
            "dec": rng.uniform(-80, 80, n), "parallax": plx, "parallax_error": plx / 20,
            "phot_g_mean_mag": rng.uniform(4, 11, n), "bp_rp": rng.uniform(0, 2, n), "ruwe": np.ones(n)}


class MilkyWaySelectionTest(unittest.TestCase):
    def test_brightest_first_and_naked_eye_left_out(self):
        g = _gaia()
        i = int(np.argmin(g["phot_g_mean_mag"]))
        hip = {"ra": np.array([g["ra"][i] + 10 / 3600]), "dec": np.array([g["dec"][i]]),
               "hip_mag": np.array([g["phot_g_mean_mag"][i] + 0.3])}
        rows, dropped = galaxy_mw.select(g, hip, 50)
        self.assertEqual(len(rows["ra"]), 50)
        self.assertNotIn(g["source_id"][i], rows["source_id"])
        self.assertEqual(dropped["naked-eye (in stars_bright)"], 1)
        self.assertTrue((np.diff(rows["phot_g_mean_mag"]) >= 0).all())
        far = {"ra": hip["ra"] + 1.0, "dec": hip["dec"], "hip_mag": hip["hip_mag"]}   # one degree away: no match
        self.assertEqual(galaxy_mw.select(g, far, 50)[1]["naked-eye (in stars_bright)"], 0)

    def test_rows_without_parallax_or_g_are_dropped(self):
        g = _gaia()
        g["parallax"][0] = np.nan
        g["phot_g_mean_mag"][1] = np.nan
        none = {"ra": np.zeros(0), "dec": np.zeros(0), "hip_mag": np.zeros(0)}
        rows, dropped = galaxy_mw.select(g, none, 1000)
        self.assertEqual(dropped["no G or parallax"], 2)
        self.assertEqual(len(rows["ra"]), 198)
        phys = galaxy_mw.physical(rows)
        self.assertTrue(np.allclose(np.linalg.norm(phys["xyz"], axis=1), 1000 / rows["parallax"]))


class ParallaxQualityTest(unittest.TestCase):
    @staticmethod
    def _rows(ratio, archive=None):
        rows = {"parallax": np.array([5.0, 2.0]), "parallax_error": np.array([0.25, 2.0 / ratio])}
        if archive is not None:
            rows["parallax_over_error"] = np.array([20.0, archive])
        return rows

    def test_edge_of_the_cut_passes(self):
        ok, detail = galaxy_mw.parallax_quality(self._rows(9.9995, archive=10.0001))
        self.assertTrue(ok, detail)
        self.assertIn("0 of 2 fail", detail)
        self.assertTrue(galaxy_mw.parallax_quality(self._rows(9.9995))[0])

    def test_ratio_below_the_cut_fails(self):
        for archive in (None, 10.0001, 9.8):
            ok, detail = galaxy_mw.parallax_quality(self._rows(9.8, archive=archive))
            self.assertFalse(ok)
            self.assertIn("1 of 2 fail, smallest ratio 9.80000", detail)

    def test_archive_value_not_above_ten_fails(self):
        self.assertFalse(galaxy_mw.parallax_quality(self._rows(10.0, archive=10.0))[0])

    def test_missing_or_non_positive_error_fails(self):
        for bad in (np.nan, 0.0, -0.1):
            rows = self._rows(20.0, archive=20.0)
            rows["parallax_error"][1] = bad
            ok, detail = galaxy_mw.parallax_quality(rows)
            self.assertFalse(ok)
            self.assertIn("1 of 2 fail", detail)
        self.assertIn("missing 1", galaxy_mw.parallax_quality({"parallax": np.array([1.0]),
                                                               "parallax_error": np.array([np.nan])})[1])


if __name__ == "__main__":
    unittest.main()
