"""Row selection of the smaller sources, on values copied from what the services return."""

import numpy as np

from tools.universe.builders.webreal import src_2mrs, src_6dfgs, src_desi, src_milliquas

TWOMRS = """# The 2MASS Redshift Survey
#ID               RAdeg     DECdeg      l         b       k_c    h_c    j_c    k_tc   h_tc   j_tc  e_k   e_h   e_j   e_kt  e_ht  e_jt   e_bv r_iso r_ext  b/a  flgs  type ts      v e_v c vsrc                CAT_ID
00424433+4116074  10.68471  41.26875 121.17430 -21.57319  0.797  0.929  1.552  0.743  0.881  1.497 0.016 0.016 0.015 0.017 0.017 0.016 0.683 3.208 3.491 0.473 Z111  3A2s ZC   -300   4 N 1991RC3.9.C...0000d MESSIER_031
12294679+0800014 187.44499   8.00041 286.92224  70.19597  5.498  5.732  6.370  5.388  5.622  6.254 0.017 0.016 0.016 0.025 0.021 0.019 0.022 2.253 2.496 0.913 Z333 -5    ZC    997   7 N 2000MNRAS.313..469S MESSIER_049
""".splitlines()


def test_6dfgs_cuts():
    # Rows from the DR3 file (probe 47069089789) plus a Galactic (6) and an unsuitable (error 0) one.
    cols = src_6dfgs.select(
        ['g1506260-431358', 'g1338293-362340', 'gA', 'gB', 'gC'],
        [226.608, 204.622, 1.0, 2.0, 3.0], [-43.233, -36.394, 0.0, 0.0, 0.0],
        [5280, 5425, 5425, 5425, 100], [45, 55, 55, 0, 30], [4, 3, 6, 4, 9])
    assert cols['id'].tolist() == ['g1506260-431358', 'g1338293-362340']
    assert np.isclose(cols['z'][0], 5280 / 299792.458)


def test_2mrs_parse_by_header():
    cols = src_2mrs.parse(TWOMRS)
    assert cols['rows'] == 2
    # M31 (v = -300 km/s) is below the redshift floor; M49 is kept.
    assert cols['id'].tolist() == ['12294679+0800014']
    assert np.isclose(cols['ra'][0], 187.44499) and np.isclose(cols['z'][0], 997 / 299792.458)


def test_desi_tap_rows_and_kinds():
    cols = {'targetid': np.array(['1', '2', '3', '4']), 'survey': np.array(['main', 'main', 'sv3', 'main']),
            'mean_fiber_ra': np.array(['10.5', '11', '12', '13']),
            'mean_fiber_dec': np.array(['1', '2', '3', '4']),
            'z': np.array(['0.5', '0.9', '0.7', '1.5']),
            'spectype': np.array(['GALAXY', 'GALAXY', 'GALAXY', 'QSO']),
            'desi_target': np.array(['257', '655394', '0', '4']),
            'sv1_desi_target': np.array(['0', '0', '0', '0']), 'sv3_desi_target': np.array(['0', '0', '1', '0'])}
    out = src_desi.reduce_tap(cols)
    assert out['kind'].tolist() == [1, 2, 1, 3] and out['id'].tolist() == [1, 2, 3, 4]
    assert out['ra'][0] == 10.5
    assert src_desi.bands(False)[0] == (0.0, 0.5) and len(src_desi.bands(False)) == 200
    assert src_desi.bands(False)[-1] == (99.5, 100.0)


def test_milliquas_types():
    cols = src_milliquas.select(['a', 'b', 'c', 'd', 'e', 'f'], [1.0] * 6, [2.0] * 6,
                                ['QR', 'AX', 'R', 'BRX', 'K', 'N2'], [1.2, 0.1, 0.9, 0.3, 0.5, 0.05])
    assert [i.split('|')[0] for i in cols['id']] == ['a', 'b', 'e', 'f']
    assert cols['kind'].tolist() == [3, 0, 3, 0]


def test_masked_votable_columns():
    """HEASARC integer columns with blanks (run 47244690258 failed on them)."""
    from astropy.table import MaskedColumn
    q = MaskedColumn([4, 3, 0], mask=[False, False, True], dtype=np.int32)
    values = src_6dfgs._filled(q)
    assert values.dtype == np.float64 and np.isnan(values[2]) and values[0] == 4
    assert src_6dfgs._filled(MaskedColumn(['a', 'b'], mask=[False, True])).tolist() == ['a', '']
