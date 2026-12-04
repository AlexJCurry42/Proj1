"""The galaxy builder without the network: selection rules on canned rows."""

import unittest

import numpy as np

from tools.universe.builders import galaxy_mw
from tools.universe.builders.nearby import gaia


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

    def test_rounded_ratio_below_ten_passes_on_the_archive_value(self):
        # The runners' case: parallax/parallax_error from the printed columns is 9.9837 while
        # the archive's own parallax_over_error, the value the query selected on, is above 10.
        for archive in (10.0001, 10.02, 12.0):
            ok, detail = galaxy_mw.parallax_quality(self._rows(9.9837, archive=archive))
            self.assertTrue(ok, detail)
            self.assertIn("0 of 2 fail", detail)
            self.assertIn("smallest recomputed ratio 9.98370", detail)

    def test_archive_value_at_or_below_the_cut_fails(self):
        for archive in (10.0, 9.9999, 9.8):
            ok, detail = galaxy_mw.parallax_quality(self._rows(20.0, archive=archive))
            self.assertFalse(ok, detail)
            self.assertIn("1 of 2 fail", detail)

    def test_missing_or_non_finite_archive_value_fails(self):
        for archive in (np.nan, np.inf, -np.inf):
            ok, detail = galaxy_mw.parallax_quality(self._rows(20.0, archive=archive))
            self.assertFalse(ok, detail)
            self.assertIn("1 of 2 fail", detail)
        ok, detail = galaxy_mw.parallax_quality(self._rows(20.0))   # column not fetched at all
        self.assertFalse(ok)
        self.assertIn("2 of 2 fail", detail)
        self.assertIn("parallax_over_error missing 2", detail)

    def test_missing_or_non_positive_error_fails(self):
        for bad in (np.nan, 0.0, -0.1):
            rows = self._rows(20.0, archive=20.0)
            rows["parallax_error"][1] = bad
            ok, detail = galaxy_mw.parallax_quality(rows)
            self.assertFalse(ok)
            self.assertIn("1 of 2 fail", detail)
        self.assertIn("parallax_error missing 1", galaxy_mw.parallax_quality(
            {"parallax": np.array([1.0]), "parallax_error": np.array([np.nan]),
             "parallax_over_error": np.array([20.0])})[1])


class GaiaColumnsTest(unittest.TestCase):
    def test_the_archive_ratio_is_fetched_and_typed(self):
        self.assertIn("parallax_over_error", gaia.COLUMNS)
        self.assertIn("parallax_over_error", gaia.select("irsa", "parallax > 1"))
        typed = gaia._typed({"source_id": np.array(["4295806720"]), "ra": np.array(["1.5"]),
                             "dec": np.array(["-2"]), "parallax": np.array(["3.0"]),
                             "parallax_error": np.array(["0.3005"]), "phot_g_mean_mag": np.array(["9"]),
                             "bp_rp": np.array([""]), "ruwe": np.array(["1.0"]),
                             "parallax_over_error": np.array(["10.0012"])})
        self.assertEqual(typed["parallax_over_error"].dtype, np.float64)
        self.assertEqual(float(typed["parallax_over_error"][0]), 10.0012)
        self.assertTrue(galaxy_mw.parallax_quality(typed)[0])


if __name__ == "__main__":
    unittest.main()
