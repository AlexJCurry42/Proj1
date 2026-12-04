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


if __name__ == "__main__":
    unittest.main()
