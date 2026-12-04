"""Tests of the simulated fill builder at small size.

Run from the repository root: python -m pytest tools/universe/builders/tests -q
"""

import json
import math
from pathlib import Path

import numpy as np
import pytest

from tools.universe import meta, tiers, upc
from tools.universe._container import FormatError
from tools.universe.builders import cic as cic_mod
from tools.universe.builders import (fill, fill_output, fill_sample, fill_sim, fill_tags, fill_target,
                                     fill_validate)

REPO = Path(__file__).resolve().parents[4]

FLAT = fill_sim.Growth(np.array([0.0, 1e6]), np.array([1.0, 1.0]))      # no lightcone: D = 1 everywhere


@pytest.fixture(scope='module')
def synthetic(tmp_path_factory):
    path = fill_target.synthetic_interchange(tmp_path_factory.mktemp('ic') / 'completeness.npz')
    return fill_target.Target(fill_target.load_interchange(path)), path


@pytest.fixture(scope='module')
def thin(tmp_path_factory):
    """The synthetic interchange at 1/30 of the density, for toy grids."""
    path = fill_target.synthetic_interchange(tmp_path_factory.mktemp('thin') / 'completeness.npz',
                                             density_scale=1 / 30)
    return fill_target.Target(fill_target.load_interchange(path)), path


# ------------------------------------------------------------- simulation --

def _skewness(level, field):
    """S3 = <d^3> / <d^2>^2 of the z = 0 particles on a grid of half resolution."""
    m = level.grid // 2
    q = fill_sim.lagrangian_axis(level)[::2]
    xyz = np.stack(np.meshgrid(q, q, q, indexing='ij'), axis=-1).reshape(-1, 3)
    xyz = xyz + field.z0_sub.reshape(3, -1).T
    grid = np.zeros(m ** 3)
    fill_sim.cic_deposit(grid, xyz, m, level.box_mpc)
    d = grid / grid.mean() - 1
    return float(np.mean(d ** 3) / np.mean(d ** 2) ** 2)


def test_second_order_term_raises_skewness(monkeypatch):
    """2LPT gives the exact tree-level skewness (34/7 unsmoothed), Zel'dovich
    less (4): the second-order term must add positive skewness. A wrong sign
    of psi2 removes it instead."""
    level = fill_sim.Level('T', 0, 1000.0, 96, 0.0, 400.0)
    table = fill_sim.linear_power()
    s3_2lpt = _skewness(level, fill_sim.make_displacement(level, 3, table, FLAT, log=None))
    monkeypatch.setattr(fill_sim, 'D2_FACTOR', 0.0)
    s3_za = _skewness(level, fill_sim.make_displacement(level, 3, table, FLAT, log=None))
    assert s3_2lpt - s3_za > 0.4, (s3_2lpt, s3_za)


def test_power_matches_linear_theory():
    level = fill_sim.Level('T', 0, 3000.0, 128, 0.0, 1000.0)
    field = fill_sim.make_displacement(level, 5, fill_sim.linear_power(), fill_sim.growth_table(), log=None)
    pc = fill_sim.power_check(field)
    assert abs(pc['ratio_input_vs_theory'] - 1) < 4 * pc['standard_error']
    assert abs(pc['ratio_theory'] - 1) < fill_validate.POWER_TOLERANCE + 2 * pc['standard_error']
    assert abs(pc['ratio_evolved_vs_own_linear'] - 1) < 0.05


def test_lightcone_growth_and_blend():
    g = fill_sim.growth_table()
    assert g(0.0) == pytest.approx(1.0)
    assert 0.59 < g(3402.0) < 0.62                  # z = 1 (Planck 2018: 0.606)
    levels = fill_sim.design_levels()
    assert [lv.grid for lv in levels] == [512, 768, 768, 768]
    r = np.linspace(0, 10900, 5000)
    total = sum(lv.weight(r) for lv in levels)
    assert np.allclose(total, 1.0)
    assert all(lv.r_hi <= 0.5 * lv.box_mpc for lv in levels)          # no repeated box


def test_same_seed_same_points_other_seed_other_points(thin):
    target, _ = thin
    level = fill_sim.design_levels(0.125)[0]

    def run(seed):
        arrays, _ = fill_sample.run_level(level, seed, target, target.ic.cic, 0.4, 300.0, 0.3, log=None)
        return arrays

    a, b, c = run(1), run(1), run(2)
    for k in a:
        assert np.array_equal(a[k], b[k], equal_nan=True), k
    assert len(a['xyz']) != len(c['xyz']) or not np.array_equal(a['xyz'], c['xyz'])


# ---------------------------------------------------------- density, mask --

def test_density_rule(synthetic):
    target, _ = synthetic
    ic = target.ic
    # Continuous at the last real shell, the low constant, zero at redshift 20.
    eps = 1e-6
    assert target.density(target.r_edge - eps) == pytest.approx(target.density(target.r_edge + eps), rel=1e-4)
    assert target.density(target.r_edge) == pytest.approx(ic.n_target[-1], rel=1e-9)
    assert target.density(target.r_relaxed + 1) == pytest.approx(fill_target.N_LOW)
    assert target.density(target.r_hold) == pytest.approx(fill_target.N_LOW)
    assert target.density(target.r_end) == 0 and target.density(target.r_end + 100) == 0
    r = np.linspace(target.r_edge, target.r_hold, 2000)          # no step anywhere in the hand-over
    assert np.all(np.abs(np.diff(np.log(target.density(r)))) < 0.01)
    r = np.linspace(target.r_hold, target.r_end, 2000)
    assert np.all(np.abs(np.diff(target.density(r))) < 0.01 * fill_target.N_LOW)
    # The mask: total (real C + fill) stays within [0.7, 1] of the target.
    c = np.linspace(0, 1, 101)
    total = c + target.mask_from_completeness(c)
    assert total.min() >= 0.7 - 1e-12 and total.max() <= 1 + 1e-12
    assert target.mask_from_completeness([0.0, 0.35, 0.7, 1.0]).tolist() == [1.0, 0.5, 0.0, 0.0]


def test_interchange_rejects_bad_files(tmp_path, synthetic):
    _, path = synthetic
    with np.load(path) as z:
        arrays = {k: z[k] for k in z.files}
    arrays['kind_fractions'] = arrays['kind_fractions'] * 2
    bad = tmp_path / 'bad.npz'
    np.savez(bad, **arrays)
    with pytest.raises(ValueError, match='kind_fractions'):
        fill_target.load_interchange(bad)


def test_kinds_follow_the_real_mix(synthetic):
    target, _ = synthetic
    ic = target.ic
    k = 30
    r = np.full(200_000, 0.5 * (ic.edges[k] + ic.edges[k + 1]))
    kinds = fill_tags.draw_kinds(r, np.arange(len(r), dtype=np.uint64), np.zeros(len(r), dtype=np.int8), 1, target)
    share = np.bincount(kinds, minlength=4) / len(r)
    assert np.allclose(share, ic.kind_fractions[k], atol=0.005)
    beyond = fill_tags.draw_kinds(np.array([target.r_edge + 10.0]), np.array([1], dtype=np.uint64),
                                  np.zeros(1, dtype=np.int8), 1, target)
    assert beyond.tolist() == [0]


def test_alpha_fit_recovers_the_exponent(synthetic):
    """A sample whose weights use alpha = 1.2 has a variance the fit must
    attribute to alpha = 1.2."""
    target, _ = synthetic
    level = fill_sim.Level('T', 0, 800.0, 96, 0.0, 300.0)
    field = fill_sim.make_displacement(level, 9, fill_sim.linear_power(), FLAT, log=None)
    bias = fill_sim.bias_field(field)
    _, xyz = fill_sim.positions(field, 0, level.grid)
    ln_d = np.log(bias.at(xyz)).astype(np.float64)
    n = np.ones(len(xyz))
    shell = (0, 100.0, 300.0, 20.0)
    real = fill_sample.fit_alpha(xyz, ln_d, n, shell, 1.0)
    target_sigma2 = real['sigma2_fill_at_alpha']
    fit = fill_sample.fit_alpha(xyz, ln_d, n, shell, target_sigma2)
    assert fit['alpha'] == pytest.approx(real['alpha'], abs=0.03)


def _expected_cic(parts, shell):
    """Counts-in-cells statistic the sampled fill would have on average: the
    particles weighted by their selection probability (fill_sample docstring)."""
    xyz = np.concatenate([p[0] for p in parts])
    w = np.concatenate([p[1] for p in parts])
    _, lo, hi, cell = shell
    slot, n_cells = cic_mod.assign_cells(xyz, lo, hi, cell)
    return cic_mod.statistic(slot, n_cells, w).sigma2, float(w[slot >= 0].sum())


def test_a_cross_fade_of_two_levels_keeps_the_clumpiness():
    """Two levels are independent realisations: mixed with weights w and 1 - w
    their counts in cells add in quadrature, and the fill in a cross-fade was
    (w^2 + (1 - w)^2) as clumpy as either level, though each was calibrated
    to the real catalogue (the 400-550 Mpc shell, where L1 hands over to L2,
    failed the gate at 0.815). Each level calibrated the way run_level does
    it must give a mix as clumpy as the real value, at the same mean density.
    The cross-fade spans the whole box so that w is near 1/2 in every cell
    measured (110-190 Mpc, 20 Mpc cells): before, the ratio was about 0.5."""
    real = 1.0
    cic = {'cic_r_lo_mpc': [110.0], 'cic_r_hi_mpc': [190.0], 'cic_cell_mpc': [20.0], 'cic_sigma2': [real]}
    inner = fill_sim.Level('A', 0, 600.0, 96, 0.0, 300.0, 0.0, 300.0)       # fades out over 0-300 Mpc
    outer = fill_sim.Level('B', 1, 600.0, 96, 0.0, 300.0, 300.0, 0.0)       # fades in over the same
    r_test = np.linspace(0.0, 299.0, 50)
    assert np.allclose(inner.weight(r_test) + outer.weight(r_test), 1.0)
    table = fill_sim.linear_power()
    mixed, plain = [], []
    for level in (inner, outer):
        field = fill_sim.make_displacement(level, 7, table, FLAT, log=None)
        bias = fill_sim.bias_field(field)
        _, xyz = fill_sim.positions(field, 0, level.grid)
        r = np.sqrt(np.einsum('ij,ij->i', xyz, xyz))
        d = bias.at(xyz).astype(np.float64)
        shells = fill_sample.calibration_shells(cic, level)
        assert shells == [(0, 110.0, 190.0, 20.0)]
        cal = {'xyz': xyz, 'ln_d': np.log(d), 'n': np.ones(len(xyz))}
        fits = [fill_sample.fit_alpha(cal['xyz'], cal['ln_d'], cal['n'], shells[0], real)]
        centre = [0.5 * (fits[0]['r_lo'] + fits[0]['r_hi'])]
        boosts = fill_sample.blend_boosts(level, shells, cal, cic, fits)
        r0, width, nbins = fill_sample._radial_bins(level)
        b = np.floor((r - r0) / width).astype(np.int64)
        ok = (b >= 0) & (b < nbins)
        j = np.clip(np.searchsorted(fill_sample.LN_D_EDGES, np.log(d[ok])) - 1, 0, len(fill_sample.LN_D_EDGES) - 2)
        hist = np.zeros((nbins, len(fill_sample.LN_D_EDGES) - 1))
        np.add.at(hist, (b[ok], j), 1.0)
        for out, alpha in ((mixed, fill_sample.AlphaProfile(centre, [fits[0]['alpha']], level=level, boosts=boosts)),
                           (plain, fill_sample.AlphaProfile(centre, [fits[0]['alpha']]))):
            a = alpha(r)
            norm = fill_sample.AlphaNorm(hist, r0, width, alpha)
            out.append((xyz, level.weight(r) * np.exp(a * np.log(d)) / norm(r, a)))
    sigma2_mixed, total_mixed = _expected_cic(mixed, (0, 110.0, 190.0, 20.0))
    sigma2_plain, total_plain = _expected_cic(plain, (0, 110.0, 190.0, 20.0))
    assert sigma2_plain / real < 0.75                        # the loss the boost repairs
    assert abs(sigma2_mixed / real - 1) < 0.10, (sigma2_mixed, sigma2_plain)
    assert abs(total_mixed / total_plain - 1) < 0.02


# --------------------------------------------- end to end, honesty, tiers --

@pytest.fixture(scope='module')
def small_build(tmp_path_factory, thin):
    _, path = thin
    root = tmp_path_factory.mktemp('build')
    out = root / 'u-20261203-0000000'
    report = fill.build_fill(path, out, root / 'report', root / 'work', seed=11, grid_scale=0.125, f_max=0.10,
                             build='u-20261203-0000000', verify_determinism=True, enforce=False)
    return root, out, report


def test_small_build_passes_its_own_validation(small_build):
    _, out, report = small_build
    checks = {r['check']: r for r in report['validation']}
    for name in ('mask', 'void', 'honesty', 'determinism', 'power'):
        assert checks[name]['passed'], checks[name]
    assert checks['void']['detail']['fill_points_inside'] == 0
    assert checks['mask']['detail']['points_where_completeness_ge_0.7'] == 0
    assert sorted(p.name for p in out.glob('web_fill_t*.upc')) == ['web_fill_t0.upc', 'web_fill_t1.upc', 'web_fill_t2.upc']
    assert report['shipped']['classified'] > 0


def test_every_fill_point_is_marked_simulated(small_build):
    _, out, _ = small_build
    for p in out.glob('web_fill_t*.upc'):
        pf = upc.read_upc(p)
        assert pf.header['simulated'] is True and pf.header['layer'] == 'web_fill'
        assert pf.header['credit_ids'] == ['simulated']
        assert upc.cls_is_simulated(pf.cls).all()
        assert pf.header['lattice'] == {'center': [0.0, 0.0, 0.0], 'step': 0.5}
    doc = json.loads((out / 'manifest-fill.json').read_text())
    assert doc['simulated'] is True and all(e['simulated'] is True for e in doc['files'])
    assert doc['accuracy']['web_fill'].startswith(fill_output.PUBLIC_TEXT)


def test_tiers_are_uniform_in_fraction(small_build):
    _, out, _ = small_build
    counts = [upc.read_upc(out / f'web_fill_t{k}.upc').count for k in (0, 1, 2)]
    total = sum(counts)
    for count, share in zip(counts, (0.1, 0.4, 0.5)):       # [0, .01), [.01, .05), [.05, .10)
        assert abs(count - total * share) < 5 * math.sqrt(total * share * (1 - share)) + 1


def test_no_simulated_point_reaches_a_real_file_and_the_reverse():
    """The format refuses both crossings, and the fill's own writer cannot be
    given a measured point."""
    lattice = fill_output.LATTICE
    v = lattice.quantise(np.array([[10.0, 0, 0], [0, 20.0, 0]]))
    common = dict(tier=0, fraction=[0, 0.05], unit='Mpc', origin='SSB', lattice=lattice, v=v, source='t',
                  license='CC0-1.0', build='u-20261203-0000000')
    fill_cls = fill_output.fill_cls([0, 1], [0, 0], [False, True])
    real_cls = upc.make_cls([0, 1], source=upc.SOURCE['desi_dr1'])
    with pytest.raises(FormatError):               # a simulated point in a real file
        upc.encode(layer='web_real', cls=fill_cls, simulated=False, credit_ids=['desi_dr1'], **common)
    with pytest.raises(FormatError):               # a measured point in a fill file
        upc.encode(layer='web_fill', cls=real_cls, simulated=True, credit_ids=['simulated'], **common)
    mixed = np.concatenate([fill_cls[:1], real_cls[:1]])
    with pytest.raises(FormatError):
        upc.encode(layer='web_fill', cls=mixed, simulated=True, credit_ids=['simulated'], **common)
    with pytest.raises(ValueError, match='SIMULATED'):
        fill_output.write_tiers('.', np.zeros((2, 3)), np.array([0.01, 0.02]), real_cls, 0.05,
                                'u-20261203-0000000', {})
    assert (upc.cls_source(fill_cls) == upc.SOURCE['simulated']).all()


def test_fill_must_stop_at_a_real_tier_boundary():
    with pytest.raises(ValueError):
        fill_output.fraction_intervals(0.15)
    assert fill_output.fraction_intervals(0.10) == [(0.0, 0.01), (0.01, 0.05), (0.05, 0.10)]
    files = [{'layer': 'web_real', 'tier': 0, 'fraction': [0.0, 0.05]},
             {'layer': 'web_real', 'tier': 1, 'fraction': [0.05, 0.1]},
             {'layer': 'web_fill', 'tier': 0, 'fraction': [0.0, 0.05]},
             {'layer': 'web_fill', 'tier': 1, 'fraction': [0.05, 0.1]},
             {'layer': 'web_fill', 'tier': 2, 'fraction': [0.1, 0.2]}]
    with pytest.raises(FormatError, match='web_fill stops'):
        meta._check_tiers(files)
    meta._check_tiers(files[:4])


def test_assembled_with_real_files_keeps_layers_apart(small_build, tmp_path):
    """The fill and (synthetic) real files assemble into one build that the
    foundation validates; real files hold no source 15, fill files only."""
    import shutil
    root, out, _ = small_build
    rng = np.random.default_rng(0)
    xyz = rng.uniform(-300, 300, (4000, 3))
    u = tiers.uniform(np.arange(len(xyz), dtype=np.uint64), 'test-real')
    cls = upc.make_cls(np.zeros(len(xyz), dtype=np.int64), source=upc.SOURCE['desi_dr1'])
    build_dir = tmp_path / 'u-20261203-0000000'
    shutil.copytree(out, build_dir)
    for k, (lo, hi) in enumerate(fill_output.fraction_intervals(0.10)):
        sel = (u >= lo) & (u < hi)
        upc.write_upc(build_dir / f'web_real_t{k}.upc', layer='web_real', tier=k, fraction=[lo, hi], unit='Mpc',
                      origin='SSB', lattice=fill_output.LATTICE, v=fill_output.LATTICE.quantise(xyz[sel]),
                      cls=cls[sel], simulated=False, source='test', license='CC BY 4.0', credit_ids=['desi_dr1'],
                      build='u-20261203-0000000')
    (build_dir / 'manifest-real.json').write_text(json.dumps({
        'credits': {'desi_dr1': {'short': 'DESI DR1', 'text': 'test', 'url': None, 'license': 'CC BY 4.0'}},
        'accuracy': {'web_real': 'test'}}))
    fill.assemble_and_check(tmp_path, 'u-20261203-0000000')
    m = json.loads((tmp_path / 'meta.json').read_text())
    for e in m['files']:
        pf = upc.read_upc(tmp_path / e['path'])     # paths are <stamp>/<name>
        assert e['simulated'] == (e['layer'] == 'web_fill')
        assert upc.cls_is_simulated(pf.cls).all() == (e['layer'] == 'web_fill')
        assert not upc.cls_is_simulated(pf.cls).any() or e['layer'] == 'web_fill'
    assert m['accuracy']['web_fill'].startswith(fill_output.PUBLIC_TEXT)
    assert m['credits']['simulated']['short'] == 'Simulated'
    assert Path(tmp_path / 'extras' / 'manifest-fill.json').exists()


def test_capped_near_shells_are_stated_not_hidden(synthetic):
    target, _ = synthetic
    k = len(target.ic.n_target)
    expected = np.zeros(k + 1)
    lost = np.zeros(k + 1)
    expected[:3] = 100.0
    lost[0], lost[1] = 40.0, 1.0                      # shell 0 is 40% short, shell 1 only 1%
    stats = [{'expected_by_shell': expected, 'cap_lost_by_shell': lost}]
    note = fill.capped_shells(stats, target.ic)
    assert note['shells'] == [[0.0, 25.0, 40.0]] and note['within_mpc'] == 25.0
    sentence = fill_output.accuracy_sentence(note)
    assert sentence.startswith(fill_output.PUBLIC_TEXT) and '82 million light-years' in sentence
    assert '40% fewer' in sentence
    assert fill.capped_shells([{'expected_by_shell': expected, 'cap_lost_by_shell': lost * 0}], target.ic) is None
    assert fill_output.accuracy_sentence(None) == fill_output.PUBLIC_TEXT


def test_a_shell_straddling_two_levels_calibrates_both():
    cic = {'cic_r_lo_mpc': [100.0, 1500.0], 'cic_r_hi_mpc': [200.0, 2500.0], 'cic_cell_mpc': [10.0, 60.0]}
    l1, l2, l3, _ = fill_sim.design_levels()
    assert [s[0] for s in fill_sample.calibration_shells(cic, l1)] == [0]
    inner = fill_sample.calibration_shells(cic, l2)
    assert [s[0] for s in inner] == [1] and inner[0][2] < 1800.0          # cut at L2's box
    assert fill_sample.calibration_shells(cic, l3) == [(1, 1500.0, 2500.0, 60.0)]


def test_the_fill_is_tiered_at_the_real_webs_edges_and_within_its_budget():
    """Decision 45: the fill splits where the real web does, and tier 0 is light."""
    from tools.universe import contract
    from tools.universe.builders.webreal import outputs
    for f_max in (0.01, 0.05, 0.10, 0.40):
        assert fill_output.fraction_intervals(f_max) == outputs.tier_intervals(max_fraction=f_max)
    assert contract.WEB_TIER_EDGES[:4] == (0.0, 0.01, 0.05, 0.10)
    assert fill_output.split_intervals(np.zeros(3), 0.10) == fill_output.fraction_intervals(0.10)
    # The fixture build: its two web layers share the edges, and the first
    # open (every layer's tier 0) is mostly not the fill's.
    meta_doc = json.loads((REPO / 'tests' / 'fixtures' / 'universe' / 'meta.json').read_text())
    web = {layer: sorted((e for e in meta_doc['files'] if e['layer'] == layer), key=lambda e: e['tier'])
           for layer in ('web_real', 'web_fill')}
    edges = {k: [v[0]['fraction'][0]] + [e['fraction'][1] for e in v] for k, v in web.items()}
    assert edges['web_real'] == list(contract.WEB_TIER_EDGES)
    assert edges['web_fill'] == list(contract.WEB_TIER_EDGES[:len(edges['web_fill'])])
    first_open = sum(e['bytes'] for e in meta_doc['files'] if (e['tier'] or 0) == 0 and e['format'] != 'image')
    fill_t0 = web['web_fill'][0]['bytes']
    assert fill_t0 <= 0.15 * sum(e['bytes'] for e in web['web_fill'])      # 0.01 of 0.10, with the header
    assert fill_t0 < 0.05 * first_open
    # The gate on the real build: budget passes at the planned sizes, fails above.
    def entries(sizes):
        return [{'tier': k, 'fraction': list(iv), 'bytes': b}
                for k, (iv, b) in enumerate(zip(fill_output.fraction_intervals(0.10), sizes))]
    assert fill_validate.check_budget(entries([4_100_000, 16_300_000, 20_400_000]))['passed']
    assert not fill_validate.check_budget(entries([20_300_000, 16_300_000, 20_400_000]))['passed']
    assert not fill_validate.check_budget(entries([4_100_000, 30_000_000, 30_000_000]))['passed']
    wrong = [{'tier': 0, 'fraction': [0.0, 0.05], 'bytes': 1}, {'tier': 1, 'fraction': [0.05, 0.1], 'bytes': 1}]
    assert not fill_validate.check_budget(wrong)['passed']


def test_the_map_comes_from_a_kept_run_and_must_match_this_runs(tmp_path):
    """universe-build.yml fetches reuse_runs under $UNIVERSE_REUSE/RUNID (a kept
    artifact may sit in a folder of its own); a map the real-web builder wrote
    in this run must hold the same arrays."""
    kept = tmp_path / 'reuse' / '47327517065' / 'out' / 'web'
    kept.mkdir(parents=True)
    np.savez(kept / 'completeness.npz', edges=np.arange(3.0))
    out = tmp_path / 'fresh'
    out.mkdir()
    got = fill.completeness_from_run('47327517065', out, reuse=tmp_path / 'reuse')
    assert got == kept / 'completeness.npz'
    (out / 'web').mkdir()
    np.savez(out / 'web' / 'completeness.npz', edges=np.arange(3.0))
    assert fill.completeness_from_run('47327517065', out, reuse=tmp_path / 'reuse') == got
    np.savez(out / 'web' / 'completeness.npz', edges=np.arange(4.0))
    with pytest.raises(SystemExit, match='differs'):
        fill.completeness_from_run('47327517065', out, reuse=tmp_path / 'reuse')
    assert fill.completeness_from_run('out', out) == out / 'web' / 'completeness.npz'
    with pytest.raises(SystemExit, match='one completeness.npz'):
        fill.completeness_from_run('1', out, reuse=tmp_path / 'reuse')
