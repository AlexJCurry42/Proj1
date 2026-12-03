"""Source row reduction and the demo pipeline end to end, with synthetic rows."""

import json

import numpy as np

from tools.universe.builders.webreal import adapter, pipeline, src_desi, src_sdss, validate
from tools.universe.builders.webreal.catalog import Catalog


def _desi_block():
    dtype = [('TARGETID', '>i8'), ('SURVEY', 'S7'), ('Z', '>f8'), ('ZWARN', '>i8'),
             ('SPECTYPE', 'S6'), ('TARGET_RA', '>f8'), ('TARGET_DEC', '>f8'), ('OBJTYPE', 'S3'),
             ('ZCAT_PRIMARY', 'S1'), ('DESI_TARGET', '>i8'), ('SV1_DESI_TARGET', '>i8'),
             ('SV3_DESI_TARGET', '>i8')]
    rows = [
        (1, b'main', 0.5, 0, b'GALAXY', 10.0, 1.0, b'TGT', b'T', 257, 0, 0),       # LRG -> red
        (2, b'main', 0.9, 0, b'GALAXY', 11.0, 1.0, b'TGT', b'T', 655394, 0, 0),    # ELG -> blue
        (3, b'main', 1.5, 0, b'QSO', 12.0, 1.0, b'TGT', b'T', 4, 0, 0),            # quasar
        (4, b'sv1', 0.1, 0, b'GALAXY', 13.0, 1.0, b'TGT', b'T', 0, 1 << 60, 0),    # BGS -> galaxy
        (5, b'main', 0.5, 4, b'GALAXY', 14.0, 1.0, b'TGT', b'T', 1, 0, 0),         # ZWARN
        (6, b'main', 0.5, 0, b'GALAXY', 15.0, 1.0, b'TGT', b'F', 1, 0, 0),         # not primary
        (7, b'main', 0.0001, 0, b'STAR', 16.0, 1.0, b'TGT', b'T', 0, 0, 0),        # star
        (8, b'main', 0.3, 0, b'GALAXY', 17.0, 1.0, b'SKY', b'T', 0, 0, 0),         # sky fibre
        (9, b'sv3', 0.7, 0, b'GALAXY', 18.0, 1.0, b'TGT', b'T', 0, 0, 1),          # SV3 LRG
    ]
    return np.array(rows, dtype=dtype)


def test_desi_reduce_cuts_and_kinds():
    out = src_desi._reduce(_desi_block())
    assert out['id'].tolist() == [1, 2, 3, 4, 9]
    assert out['kind'].tolist() == [1, 2, 3, 0, 1]


def test_sdss_reduce_cuts_and_kinds():
    dtype = [('SPECOBJID', 'S22'), ('SURVEY', 'S6'), ('PLUG_RA', '>f8'), ('PLUG_DEC', '>f8'),
             ('CLASS', 'S6'), ('Z', '>f4'), ('ZWARNING', '>i4'), ('SPECPRIMARY', 'u1'),
             ('BOSS_TARGET1', '>i8'), ('SOURCETYPE', 'S25')]
    rows = [(b'    299489676975171584', b'sdss  ', 1.0, 2.0, b'GALAXY', 0.02, 0, 1, 0, b'GALAXY'),
            (b'   1142794498628151296', b'boss  ', 1.0, 2.0, b'GALAXY', 0.5, 0, 1, 2, b'GALAXY'),
            (b'                    12', b'eboss ', 1.0, 2.0, b'GALAXY', 0.9, 0, 1, 0, b'ELG'),
            (b'                    13', b'eboss ', 1.0, 2.0, b'QSO   ', 2.0, 0, 1, 0, b'QSO'),
            (b'                    14', b'sdss  ', 1.0, 2.0, b'GALAXY', 0.05, 0, 0, 0, b'GALAXY'),
            (b'                    15', b'sdss  ', 1.0, 2.0, b'STAR  ', 0.0, 0, 1, 0, b'STAR')]
    out = src_sdss._reduce(np.array(rows, dtype=dtype))
    assert out['id'].tolist() == [299489676975171584, 1142794498628151296, 12, 13]
    assert out['kind'].tolist() == [0, 1, 2, 3]


def _synthetic(source, n, rng, coma=0):
    ra = rng.uniform(150, 240, n)
    dec = rng.uniform(0, 50, n)
    z = rng.uniform(0.0005, 0.1, n)
    if coma:
        ra[:coma] = validate.COMA_RA + rng.normal(0, 0.3, coma)
        dec[:coma] = validate.COMA_DEC + rng.normal(0, 0.3, coma)
        z[:coma] = validate.COMA_Z + rng.normal(0, 0.003, coma)
    return Catalog.build(source, ra, dec, z, rng.integers(0, 4, n), np.arange(n) + 1000)


def test_pipeline_end_to_end(tmp_path, monkeypatch):
    rng = np.random.default_rng(5)
    desi = _synthetic('desi_dr1', 200_000, rng, coma=20_000)
    sdss = _synthetic('sdss_dr17', 50_000, rng)
    # One exact duplicate of a DESI object in SDSS.
    sdss.ra[0], sdss.dec[0], sdss.z[0] = desi.ra[5], desi.dec[5], desi.z[5]
    monkeypatch.setattr(src_desi, 'load', lambda sample: (desi, {'kept': len(desi)}))
    monkeypatch.setattr(src_sdss, 'load', lambda sample: (sdss, {'kept': len(sdss)}))
    summary = pipeline.run(tmp_path, sample=False, max_fraction=0.10)
    assert summary['duplicates']['dropped'] >= 1
    assert [e['fraction'] for e in summary['files']] == [[0.0, 0.05], [0.05, 0.1]]
    assert summary['distance_mpc'][0] >= 3.0
    total = 0
    for entry in summary['files']:
        header, xyz, cls = adapter.read_point_file(tmp_path / entry['path'])
        assert header['layer'] == 'web_real' and header['tier'] == entry['tier']
        assert header['credit_ids'] == ['desi_dr1', 'sdss_dr17'] and not header['simulated']
        assert header['lattice'] == {'center': [0.0, 0.0, 0.0], 'step': 0.5}
        assert ((cls >> 7) & 1).sum() == 0           # no environment classification yet
        assert set(((cls >> 8) & 0xF).tolist()) <= {0, 1}
        assert np.linalg.norm(xyz, axis=1).min() >= 3.0 - 0.5
        total += header['count']
    assert 0.08 * 250_000 < total < 0.12 * 250_000
    fragment = json.loads((tmp_path / 'manifest-webreal.json').read_text())
    assert set(fragment['credits']) == {'desi_dr1', 'sdss_dr17'}
    assert set(fragment['accuracy']) == {'web_real'}


def test_assemble_accepts_the_output(tmp_path, monkeypatch):
    """The foundation's assemble step builds meta.json from what we write."""
    from tools.universe import assemble
    rng = np.random.default_rng(6)
    desi = _synthetic('desi_dr1', 100_000, rng, coma=10_000)
    sdss = _synthetic('sdss_dr17', 20_000, rng)
    monkeypatch.setattr(src_desi, 'load', lambda sample: (desi, {'kept': len(desi)}))
    monkeypatch.setattr(src_sdss, 'load', lambda sample: (sdss, {'kept': len(sdss)}))
    monkeypatch.setenv('UNIVERSE_BUILD', 'u-20261203-abcdef0')
    pipeline.run(tmp_path / 'u-20261203-abcdef0', sample=False, max_fraction=0.10)
    assemble.assemble(tmp_path, 'u-20261203-abcdef0')
    assert (tmp_path / 'u-20261203-abcdef0' / 'meta.json').exists() or (tmp_path / 'meta.json').exists()
