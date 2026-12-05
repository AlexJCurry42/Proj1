"""The NAIF text-kernel parser and the comparison of solsys_poles_check.py (no network).

  python -m pytest tools/universe/builders/tests/test_solsys_poles_check.py -q   (from the repository root)

The kernel below is hand-written in pck00011.tpc's layout; its numbers are the
app's own (bodies.js), not a copy of NAIF's file.
"""

import copy

from tools.universe.builders import solsys_poles_check as pc

KERNEL = r"""KPL/PCK

   Comments are not data, even when they look like it:
   BODY699_RADII = ( 1 2 3 )

\begindata

   BODY699_POLE_RA        = (   40.589    -0.036      0.  )
   BODY699_POLE_DEC       = (   83.537    -0.004      0.  )
   BODY699_PM             = (   38.90    810.7939024  0.  )
   BODY699_RADII          = ( 60268.  60268.  54364. )

   BODY4_NUT_PREC_ANGLES  = (  198.991226  19139.4819985
                                79.398797      0.5042615
                               166.325722      0.5042615
                                95.391654      0.5042615 )
   BODY499_POLE_RA        = (  317.269202  -0.10927547  0. )
   BODY499_POLE_DEC       = (   54.432516  -0.05827105  0. )
   BODY499_PM             = (  176.049863  +350.891982443297  0. )
   BODY499_NUT_PREC_RA    = (    0.000068   0.419057   0.         0. )
   BODY499_NUT_PREC_DEC   = (    0.         0.         1.591274   0. )
   BODY499_NUT_PREC_PM    = (    0.         0.         0.         0.584542 )
   BODY499_RADII          = ( 3396.19  3396.19  3376.20 )

   BODY8_NUT_PREC_ANGLES  = (  357.85  52.316 )
   BODY8_NUT_PREC_ANGLES += (  323.92  62606.6D0 )
   BODY899_POLE_RA        = (  299.36  0.  0. )
   BODY899_POLE_DEC       = (   43.46  0.  0. )
   BODY899_PM             = (  249.978  541.1397757  0. )
   BODY899_NUT_PREC_RA    = (  0.70   0. )
   BODY899_NUT_PREC_DEC   = ( -0.51   0. )
   BODY899_NUT_PREC_PM    = ( -0.48   0. )
   BODY899_RADII          = ( 24764  24764  24341 )

   BODY301_RADII          = ( 1737.4  1737.4  1737.4 )
   BODY301_LONG_AXIS      = 0.
   BODY399_NOTE           = 'a ''quoted'' string'

\begintext

   BODY599_RADII = ( 1 1 1 )
"""

SATURN = {"id": "saturn", "equatorialRadiusKm": 60268, "polarRadiusKm": 54364,
          "rotation": {"alpha0": [40.589, -0.036], "delta0": [83.537, -0.004], "w": [38.90, 810.7939024]}}
MARS = {"id": "mars", "equatorialRadiusKm": 3396.19, "polarRadiusKm": 3376.20,
        "rotation": {"alpha0": [317.269202, -0.10927547], "delta0": [54.432516, -0.05827105], "w": [176.049863, 350.891982443297],
                     "periodic": {"alpha0": [[0.419057, 79.398797, 0.5042615]], "delta0": [[1.591274, 166.325722, 0.5042615]],
                                  "w": [[0.584542, 95.391654, 0.5042615]]}}}
NEPTUNE = {"id": "neptune", "equatorialRadiusKm": 24764, "polarRadiusKm": 24341,
           "rotation": {"alpha0": [299.36, 0], "delta0": [43.46, 0], "w": [249.978, 541.1397757],
                        "periodic": {"alpha0": [[0.70, 357.85, 52.316]], "delta0": [[-0.51, 357.85, 52.316]],
                                     "w": [[-0.48, 357.85, 52.316]]}}}
MOON = {"id": "moon", "equatorialRadiusKm": 1737.4, "polarRadiusKm": 1737.4, "rotation": None}


def test_parser_reads_only_data_with_lists_appends_exponents_and_strings():
    kv = pc.parse_kernel(KERNEL)
    assert kv["BODY699_RADII"] == [60268.0, 60268.0, 54364.0], "the commented copy is not data"
    assert "BODY599_RADII" not in kv, "after \\begintext nothing is data"
    assert kv["BODY499_PM"] == [176.049863, 350.891982443297, 0.0]
    assert len(kv["BODY4_NUT_PREC_ANGLES"]) == 8, "a list across lines"
    assert kv["BODY8_NUT_PREC_ANGLES"] == [357.85, 52.316, 323.92, 62606.6], "+= appends; D exponent"
    assert kv["BODY301_LONG_AXIS"] == [0.0]
    assert kv["BODY399_NOTE"] == ["a 'quoted' string"]


def test_kernel_model_pairs_angles_and_terms():
    m = pc.kernel_model(pc.parse_kernel(KERNEL), 499)
    assert m["radii"] == [3396.19, 3396.19, 3376.20]
    assert m["angles"][1] == (79.398797, 0.5042615)
    assert m["alpha0_terms"][1] == 0.419057
    assert pc.kernel_model(pc.parse_kernel(KERNEL), 599) is None
    assert "alpha0" not in pc.kernel_model(pc.parse_kernel(KERNEL), 301), "the Moon: radii only here"


def test_the_apps_values_agree_and_every_disagreement_is_caught():
    kv = pc.parse_kernel(KERNEL)
    for body, naif in ((SATURN, 699), (MARS, 499), (NEPTUNE, 899), (MOON, 301)):
        assert pc.compare(body, pc.kernel_model(kv, naif)) == [], body["id"]
    # A wrong digit in each kind of number, a swapped a and c, a wrong periodic amplitude: each one fails.
    for path, value in ((("rotation", "w", 1), 810.7939124), (("rotation", "alpha0", 0), 40.598), (("rotation", "delta0", 1), -0.04),
                        (("polarRadiusKm",), 60268), (("equatorialRadiusKm",), 54364)):
        wrong = copy.deepcopy(SATURN)
        node = wrong
        for key in path[:-1]:
            node = node[key]
        node[path[-1]] = value
        assert pc.compare(wrong, pc.kernel_model(kv, 699)), path
    wrong = copy.deepcopy(MARS)
    wrong["rotation"]["periodic"]["delta0"][0][0] = 1.519274
    assert any("not in the kernel" in p for p in pc.compare(wrong, pc.kernel_model(kv, 499)))
    # Leaving out a term above the stated bound fails: Neptune without its 0.70 degree term.
    wrong = copy.deepcopy(NEPTUNE)
    del wrong["rotation"]["periodic"]["alpha0"]
    assert any("left out" in p for p in pc.compare(wrong, pc.kernel_model(kv, 899)))
    # A body missing from the kernel fails.
    assert pc.compare(SATURN, None) == ["not in the kernel"]
