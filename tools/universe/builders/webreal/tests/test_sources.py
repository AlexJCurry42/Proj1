"""Row parsing of the text catalogues, on lines copied from the files (probe run 47069089789)."""

import numpy as np

from tools.universe.builders.webreal import src_2mrs, src_6dfgs

SIXDF = """# 6dFGS header comment
g1506260-431358  15 06 25.98  -43 13 57.5  1   1 14.80   1 13.74  1  0    5280  45 126  4  327.49  13.11 0.49  8  75157         4    1508m435VRredz2 129363
g1506262-140701  15 06 26.15  -14 07  0.8  1   1 15.29   1 13.89  1  0    7633  45 126  4  345.59  37.33 0.28  8  75159         2    1458m131VRredz2 76723
g1338293-362340  13 38 29.26  -36 23 40.2  1   1 16.31 999 15.02  0  0    5425  55 126  3  313.41  25.52 0.19  2 179260         7     1348m35VRredz2 69842
g0000001-000030  00 00 01.00  -00 00 30.0  1   1 16.31 999 15.02  0  0    5425  55 126  6  313.41  25.52 0.19  2 179261         7     1348m35VRredz2 69843
g0000002+000030  00 00 02.00  -00 00 30.0  1   1 16.31 999 15.02  0  0    5425   0 126  4  313.41  25.52 0.19  2 179262         7     1348m35VRredz2 69844
""".splitlines()

TWOMRS = """# The 2MASS Redshift Survey
#ID               RAdeg     DECdeg      l         b       k_c    h_c    j_c    k_tc   h_tc   j_tc  e_k   e_h   e_j   e_kt  e_ht  e_jt   e_bv r_iso r_ext  b/a  flgs  type ts      v e_v c vsrc                CAT_ID
00424433+4116074  10.68471  41.26875 121.17430 -21.57319  0.797  0.929  1.552  0.743  0.881  1.497 0.016 0.016 0.015 0.017 0.017 0.016 0.683 3.208 3.491 0.473 Z111  3A2s ZC   -300   4 N 1991RC3.9.C...0000d MESSIER_031
12294679+0800014 187.44499   8.00041 286.92224  70.19597  5.498  5.732  6.370  5.388  5.622  6.254 0.017 0.016 0.016 0.025 0.021 0.019 0.022 2.253 2.496 0.913 Z333 -5    ZC    997   7 N 2000MNRAS.313..469S MESSIER_049
""".splitlines()


def test_6dfgs_parse_coordinates_and_cuts():
    cols = src_6dfgs.parse(SIXDF)
    # Quality 6 (Galactic) and a zero uncertainty are dropped.
    assert cols['id'].tolist() == ['g1506260-431358', 'g1506262-140701', 'g1338293-362340']
    assert np.isclose(cols['ra'][0], 15 * (15 + 6 / 60 + 25.98 / 3600))
    assert np.isclose(cols['dec'][0], -(43 + 13 / 60 + 57.5 / 3600))
    assert np.isclose(cols['z'][1], 7633 / 299792.458)


def test_6dfgs_negative_zero_degrees():
    line = ('g0000003-003000  00 00 03.00  -00 30 00.0  1   1 16.31 999 15.02  0  0    5425  55 126  4  '
            '313.41  25.52 0.19  2 179263         7     1348m35VRredz2 69845')
    assert np.isclose(src_6dfgs.parse([line])['dec'][0], -0.5)


def test_2mrs_parse_by_header():
    cols = src_2mrs.parse(TWOMRS)
    assert cols['rows'] == 2
    # M31 (v = -300 km/s) is below the redshift floor; M49 is kept.
    assert cols['id'].tolist() == ['12294679+0800014']
    assert np.isclose(cols['ra'][0], 187.44499) and np.isclose(cols['z'][0], 997 / 299792.458)
