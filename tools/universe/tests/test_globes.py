"""The globes builder's own rules: an entry is built only once pinned, and a source map in another
longitude convention is turned into the app's (east to the right, longitude 0 at the centre)."""

from __future__ import annotations

import unittest

from tools.universe.builders import globes


class PinnedTest(unittest.TestCase):
    def test_saturn_is_not_pinned_until_verified(self):
        # TO VERIFY ON A RUNNER: no Saturn map is pinned yet, so the build skips it and the app keeps its stand-in.
        self.assertFalse(globes.pinned(globes.CHOSEN["saturn_color"]))
        self.assertIn("saturn_color", globes.SEARCHES)

    def test_earth_and_moon_stay_pinned(self):
        self.assertTrue(globes.pinned(globes.CHOSEN["earth_color"]))
        self.assertTrue(globes.pinned(globes.CHOSEN["moon_color"]))

    def test_a_longitude_convention_is_required_where_named(self):
        c = {"title": "File:x.jpg", "sha1": "0" * 40, "longitude": None}
        self.assertFalse(globes.pinned(c))
        self.assertTrue(globes.pinned({**c, "longitude": "west_centre_180"}))
        self.assertFalse(globes.pinned({**c, "longitude": "sideways"}))


class ConventionTest(unittest.TestCase):
    def setUp(self):
        try:
            from PIL import Image
        except ImportError:  # pragma: no cover  (the builder's requirements carry Pillow)
            self.skipTest("Pillow is not installed")
        # 8 x 4, each column its own grey: column k holds longitude -180 + 45 (k + 0.5) in the app's convention.
        self.Image = Image
        self.src = Image.new("L", (8, 4))
        for x in range(8):
            for y in range(4):
                self.src.putpixel((x, y), 10 * x)

    def row(self, im):
        return [im.getpixel((x, 0)) for x in range(8)]

    def test_east_centre_0_is_unchanged(self):
        self.assertEqual(self.row(globes.to_app_convention(self.src, "east_centre_0")), self.row(self.src))

    def test_west_positive_is_mirrored(self):
        self.assertEqual(self.row(globes.to_app_convention(self.src, "west_centre_0")), list(reversed(self.row(self.src))))

    def test_centre_180_is_rolled_half_a_turn(self):
        out = self.row(globes.to_app_convention(self.src, "east_centre_180"))
        self.assertEqual(out, self.row(self.src)[4:] + self.row(self.src)[:4])


if __name__ == "__main__":
    unittest.main()
