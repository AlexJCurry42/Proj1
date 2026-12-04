"""The simulated fill (layer web_fill): galaxies the standard cosmological
model predicts where no survey has looked. Never measured data.

    python tools/universe/builders/fill.py --completeness PATH [options]
    python tools/universe/builders/fill.py --completeness-from RUNID   # in universe-build.yml
    python tools/universe/builders/fill.py --standin-from universe/u-20261203-0000000 --max-fraction 0.10 \\
        --with-real universe/u-20261203-0000000
    python tools/universe/builders/fill.py --synthetic --grid-scale 0.125

Input is the real-web builder's completeness.npz (fill_target.py lists its
arrays). --completeness-from RUNID takes it from an earlier run's kept output
fetched by universe-build.yml (reuse_runs, under $UNIVERSE_REUSE/RUNID); if the
real-web builder also ran in this run ($UNIVERSE_OUT/web/completeness.npz), the
two maps must be the same, so the hand-over follows the published real web.
--synthetic writes a synthetic map and --standin-from DIR derives one from the
web_real files of an existing build (tests and trials only).

Steps (DATA-DESIGN.md section 3, with the project manager's decisions):
  1. per level (fill_sim.design_levels), in a fresh process so its memory is
     returned and measured: 2LPT lightcone, calibration of the bias exponent
     against the real counts in cells, deterministic sampling into the
     unmeasured sky (fill_sim, fill_sample);
  2. environment of every fill point by the shared classifier on the fill's
     all-sky catalogue, kind from the real mix per shell (fill_tags);
  3. web_fill_t*.upc and manifest-fill.json (fill_output);
  4. validation, failing the build (fill_validate); with --verify-determinism
     the first level is simulated a second time and must match bit for bit;
  5. with --with-real DIR: the web_real files of DIR are copied next to the
     fill, a manifest fragment for them is taken from DIR's meta.json, and the
     foundation's assemble step and check_build.mjs must accept the result.

Output: the web_fill files and manifest-fill.json in OUT itself, where
universe-build.yml's gather step reads a builder's files (OUT/BUILD/ instead
with --with-real, which assembles a build there), and OUT/fill-report/ (report
JSON, slab image). OUT is --out, else $UNIVERSE_OUT, else ./out.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import multiprocessing
import os
import resource
import shutil
import subprocess
import sys
import time
from pathlib import Path

if __package__ in (None, ''):
    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
    __package__ = 'tools.universe.builders'

import numpy as np  # noqa: E402

from tools.universe.builders import (fill_output, fill_sample, fill_sim, fill_tags,  # noqa: E402
                                     fill_target, fill_validate)

DEFAULT_SEED = 20261203


def log(msg):
    print(msg, flush=True)


# ---------------------------------------------------------------- levels ---

def _level_job(level, seed, interchange_path, f_max, r_env, fallback_alpha, out_path, workers):
    """Runs in a child process: one level, arrays to out_path, stats back."""
    t0 = time.time()
    target = fill_target.Target(fill_target.load_interchange(interchange_path))
    arrays, stats = fill_sample.run_level(level, seed, target, target.ic.cic, f_max, r_env,
                                          fallback_alpha, workers=workers, log=log)
    np.savez(out_path, **arrays)
    stats['wall_s'] = round(time.time() - t0, 1)
    stats['peak_rss_gb'] = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1e6, 3)
    return stats


def run_levels(levels, seed, interchange_path, f_max, r_env, work, workers=-1, names=None):
    from tools.universe.builders import fill as this      # importable by name in the child
    ctx = multiprocessing.get_context('spawn')
    stats, fallback = [], 0.3          # 0.3: the evidence file's alpha (DATA-DESIGN.md 3.3)
    for level in levels:
        if names and level.name not in names:
            continue
        out = Path(work) / f'level_{level.name}.npz'
        with concurrent.futures.ProcessPoolExecutor(max_workers=1, mp_context=ctx) as pool:
            s = pool.submit(this._level_job, level, seed, str(interchange_path), f_max, r_env, fallback,
                            str(out), workers).result()
        if s['alpha_fits']:
            fallback = s['alpha_fits'][-1]['alpha']
        log(f'{level.name}: {s["wall_s"]} s, peak memory {s["peak_rss_gb"]} GB')
        stats.append(s)
    return stats


def _load_levels(levels, work):
    parts = []
    for level in levels:
        with np.load(Path(work) / f'level_{level.name}.npz') as z:
            d = {k: z[k] for k in z.files}
        d['level'] = np.full(len(d['index']), level.index, dtype=np.int8)
        parts.append(d)
    return {k: np.concatenate([p[k] for p in parts]) for k in parts[0]}


def _digest(arrays):
    h = hashlib.sha256()
    for k in sorted(arrays):
        h.update(k.encode())
        h.update(np.ascontiguousarray(arrays[k]).tobytes())
    return h.hexdigest()


# ------------------------------------------------------------------ build --

def build_fill(interchange_path, out_dir, report_dir, work, *, seed=DEFAULT_SEED, grid_scale=1.0,
               f_max=fill_output.DEFAULT_MAX_FRACTION, build=None, workers=-1, verify_determinism=False, real_dir=None, enforce=True):
    """The whole fill. Returns the report dict; raises FillValidationError when
    a gating check fails (enforce=False only for tests at toy sizes, where the
    density checks cannot be met)."""
    t0 = time.time()
    out_dir, report_dir, work = Path(out_dir), Path(report_dir), Path(work)
    for d in (out_dir, report_dir, work):
        d.mkdir(parents=True, exist_ok=True)
    build = build or os.environ.get('UNIVERSE_BUILD') or time.strftime('u-%Y%m%d-0000000', time.gmtime())
    fill_output.fraction_intervals(f_max)
    ic = fill_target.load_interchange(interchange_path)
    target = fill_target.Target(ic)
    levels = fill_sim.design_levels(grid_scale)
    r_env = fill_tags.environment_radius(ic)
    log(f'fill: interchange {Path(interchange_path).name} (sha256 {ic.sha256[:12]}), {len(ic.n_target)} shells, '
        f'real data to {target.r_edge:.0f} Mpc; environments within {r_env:.0f} Mpc; seed {seed}; '
        f'fraction up to {f_max}; levels ' + ', '.join(f'{lv.name} {lv.grid}^3/{lv.box_mpc:.0f} Mpc' for lv in levels))

    level_stats = run_levels(levels, seed, interchange_path, f_max, r_env, work, workers)
    pts = _load_levels(levels, work)
    level_digest = {lv.name: _digest(dict(np.load(work / f'level_{lv.name}.npz'))) for lv in levels}

    determinism = None
    if verify_determinism:
        again = work / 'again'
        again.mkdir(exist_ok=True)
        run_levels(levels[:1], seed, interchange_path, f_max, r_env, again, workers)
        second = _digest(dict(np.load(again / f'level_{levels[0].name}.npz')))
        determinism = fill_validate._result('determinism', second == level_digest[levels[0].name],
                                            {'level': levels[0].name, 'first': level_digest[levels[0].name],
                                             'second': second})

    # Environment on the all-sky catalogue at fraction 1, kinds by shell.
    t_env = time.time()
    xyz = pts['xyz']
    r = np.sqrt(np.einsum('ij,ij->i', xyz, xyz))
    env_rows = np.flatnonzero(pts['env_sample'])
    code = np.zeros(len(xyz), dtype=np.uint8)
    classified = np.zeros(len(xyz), dtype=bool)
    env_summary = None
    if len(env_rows) and r_env > 0:
        res = fill_tags.classify(xyz[env_rows], target, r_env, log=log)
        code[env_rows], classified[env_rows] = res.code, res.classified
        env_summary = {'all_sky_points': int(len(env_rows)),
                       'classified_shells': [[float(ic.edges[k]), float(ic.edges[k + 1])]
                                             for k in np.flatnonzero(res.shell_classified)],
                       'point_fractions_fill': np.round(res.point_fractions, 4).tolist(),
                       'point_fractions_real': (None if ic.env_point_fractions is None
                                                else np.round(ic.env_point_fractions, 4).tolist())}
    emit = pts['emit']
    kind = fill_tags.draw_kinds(r[emit], pts['index'][emit], pts['level'][emit], seed, target)
    cls = fill_output.fill_cls(kind, code[emit], classified[emit])
    env_time = round(time.time() - t_env, 1)

    # Files.
    ship_xyz, ship_t = xyz[emit], pts['t'][emit]
    extra = {'public_text': fill_output.PUBLIC_TEXT,
             'simulation': {'method': '2LPT lightcone, Planck 2018 linear P(k) (CAMB), three nested boxes',
                            'seed': int(seed), 'levels': [f'{lv.name} {lv.grid}^3 in {lv.box_mpc:.0f} Mpc, '
                                                          f'{lv.r_lo:.0f}-{lv.r_hi:.0f} Mpc' for lv in levels],
                            'interchange_sha256': ic.sha256},
             'environment': (f'classified (cls bit 7) within {r_env - fill_tags.ENV_MARGIN_MPC:.0f} Mpc where '
                             'the real catalogue is classified, by the same method (environment.py)')}
    entries = fill_output.write_tiers(out_dir, ship_xyz, ship_t, cls, f_max, build, extra)
    files = [out_dir / e['path'] for e in entries]

    # Validation.
    results = [fill_validate.check_mask(ship_xyz, target),
               fill_validate.check_void(ship_xyz, ic.metadata.get('planted_void')),
               fill_validate.check_density(ship_xyz, ship_t, f_max, target),
               fill_validate.check_clumpiness(ship_xyz, target, f_max),
               fill_validate.check_power(level_stats),
               fill_validate.check_files(files),
               fill_validate.check_budget(entries),
               determinism]
    results = [x for x in results if x]
    diagnostics = {'density_profile [r_lo, r_hi, n_t per Mpc^3 at f=1]': target.profile(),
                   'hand_over_rule': {'r_edge_mpc': target.r_edge, 'n_edge': target.n_edge,
                                      'relax_mpc': fill_target.RELAX_MPC, 'n_low': fill_target.N_LOW,
                                      'r_z10_mpc': round(target.r_hold, 1), 'r_z20_mpc': round(target.r_end, 1)}}
    real_xyz = None
    if real_dir:
        from tools.universe import upc
        real = [upc.read_upc(p) for p in sorted(Path(real_dir).glob('web_real_t*.upc'))]
        real = [p for p in real if p.header['fraction'][1] <= f_max + 1e-12]
        real_xyz = np.concatenate([p.positions() for p in real])
        diagnostics['hand_over_measured'] = fill_validate.handover(ship_xyz, real_xyz, f_max, target)
    diagnostics['slab_image'] = fill_validate.slab_png(report_dir / 'fill-slab.png', ship_xyz, real_xyz)

    report = {'build': build, 'seed': seed, 'max_fraction': f_max, 'grid_scale': grid_scale,
              'interchange': {'path': str(interchange_path), 'sha256': ic.sha256,
                              'metadata': {k: v for k, v in ic.metadata.items() if k != 'populations'}},
              'levels': level_stats, 'level_digests': level_digest,
              'environment': env_summary, 'environment_s': env_time,
              'shipped': {'points': int(emit.sum()), 'classified': int(classified[emit].sum()),
                          'kinds': np.bincount(kind, minlength=4).tolist(),
                          'files': [{k: e[k] for k in ('path', 'fraction', 'count', 'bytes')} for e in entries]},
              'validation': results, 'diagnostics': diagnostics,
              'wall_s': round(time.time() - t0, 1)}
    nr_rows = target.profile()
    cap_note = capped_shells(level_stats, ic)
    report['capped_near_shells'] = cap_note
    report['parent_peak_rss_gb'] = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1e6, 3)
    fill_output.write_manifest(out_dir, entries, nr_rows, {'validation': results, 'seed': seed,
                                                           'interchange_sha256': ic.sha256,
                                                           'capped_near_shells': cap_note},
                               accuracy=fill_output.accuracy_sentence(cap_note))
    (report_dir / 'fill-report.json').write_text(json.dumps(report, indent=1, default=fill_output._jsonable) + '\n')
    for res in results:
        log(f'  check {res["check"]}: {"pass" if res["passed"] else "FAIL"}{"" if res["gating"] else " (not gating)"}')
    log_evidence(report)
    if enforce:
        fill_validate.gate(results)
    log(f'fill: {int(emit.sum())} points in {len(entries)} files, {sum(e["bytes"] for e in entries)} bytes, '
        f'{report["wall_s"]} s')
    return report


def log_evidence(report):
    """The report's tables in the log (the artifact may not be reachable)."""
    checks = {r['check']: r for r in report['validation']}
    for row in checks.get('clumpiness', {}).get('detail', {}).get('rows', []):
        if 'ratio' in row:
            log(f'  cic {row["r_lo"]:.0f}-{row["r_hi"]:.0f} Mpc cell {row["cell"]:.0f}: real {row["sigma2_real"]:.3f} '
                f'fill {row["sigma2_fill"]:.3f} ratio {row["ratio"]:.3f} +/- {row["standard_error"]:.3f}')
    d = checks.get('density', {}).get('detail', {})
    if d:
        log(f'  density: {d["shells_tested"]} shells tested, worst deviation {d["worst_deviation"]}')
        for row in d['rows [r_lo, r_hi, n_t, shipped, expected, ratio]'][::6]:
            log(f'    {row[0]:.0f}-{row[1]:.0f} Mpc: n_t {row[2]:.3g}, shipped {row[3]}, '
                f'expected {row[4]:.0f}, ratio {row[5]}')
    for row in checks.get('power', {}).get('detail', {}).get('levels', []):
        log(f'  power {row["level"]}: k < {row["k_max"]}, {row["modes"]} modes, evolved/theory '
            f'{row["ratio_theory"]}, input/theory {row["ratio_input_vs_theory"]}, '
            f'evolved/own linear {row["ratio_evolved_vs_own_linear"]}')
    for row in report['diagnostics'].get('hand_over_measured', []):
        log(f'  hand-over C {row["completeness"][0]:.1f}-{row["completeness"][1]:.1f}: real '
            f'{row["real_over_target"]} + fill {row["fill_over_target"]} = {row["total_over_target"]} '
            f'(design {row["design_total"]}, {row["pixel_shells"]} pixel-shells)')
    env = report.get('environment') or {}
    real = env.get('point_fractions_real')
    for k, row in enumerate(env.get('point_fractions_fill') or []):
        if k % 8 == 0 and row and row[0] == row[0]:
            log(f'  environment shell {k}: fill v/w/f/n {row}' + (f', real {real[k]}' if real else ''))
    log(f'  kinds shipped {report["shipped"]["kinds"]}, classified {report["shipped"]["classified"]} of '
        f'{report["shipped"]["points"]}; capped near shells: {report.get("capped_near_shells")}; '
        f'parent peak memory {report.get("parent_peak_rss_gb")} GB')
    for row in report['diagnostics']['density_profile [r_lo, r_hi, n_t per Mpc^3 at f=1]'][::10]:
        log(f'  profile {row[0]:.0f}-{row[1]:.0f} Mpc: n_t {row[2]:.3g}')


CAP_REPORT_FRACTION = 0.02      # a shell more than 2% short of its target is stated publicly


def capped_shells(level_stats, ic):
    """Where the selection probability hit its cap (p <= 1 / f_max): the
    shells whose fill falls more than CAP_REPORT_FRACTION short of the target.
    Not forced: a small-number density near Earth is not worth faking."""
    expected = sum(np.asarray(s['expected_by_shell']) for s in level_stats)
    lost = sum(np.asarray(s['cap_lost_by_shell']) for s in level_stats)
    with np.errstate(divide='ignore', invalid='ignore'):
        short = np.where(expected > 0, lost / expected, 0.0)
    rows = [k for k in range(len(ic.n_target)) if short[k] > CAP_REPORT_FRACTION]
    if not rows:
        return None
    return {'within_mpc': float(ic.edges[max(rows) + 1]), 'max_shortfall_percent': round(100 * float(short.max()), 1),
            'shells': [[float(ic.edges[k]), float(ic.edges[k + 1]), round(100 * float(short[k]), 1)] for k in rows]}


# --------------------------------------------- with the real files: assemble

def real_fragment(real_dir, out_dir):
    """Copy the web_real tiers of an existing build next to the fill and write
    their meta.json parts (credits, accuracy, nr) as a manifest fragment."""
    real_dir, out_dir = Path(real_dir), Path(out_dir)
    meta = json.loads((real_dir.parent / 'meta.json').read_text(encoding='utf-8'))
    used = set()
    for p in sorted(real_dir.glob('web_real_t*.upc')):
        shutil.copy2(p, out_dir / p.name)
    for e in meta['files']:
        if e['layer'] == 'web_real':
            used.update(e['credit_ids'])
    frag = {'credits': {c: meta['credits'][c] for c in sorted(used)},
            'accuracy': {'web_real': meta['accuracy']['web_real']},
            'nr': {'web_real': meta['nr']['web_real']}}
    (out_dir / 'manifest-real.json').write_text(json.dumps(frag, indent=1), encoding='utf-8')
    return meta['build']


def assemble_and_check(root, build):
    """The foundation's assemble step, then the app's own decoders."""
    from tools.universe import assemble
    summary = assemble.assemble(root, build)
    log(f'assemble: {summary["files"]} files, {summary["bytes"]} bytes, points {summary["points"]}')
    node = shutil.which('node')
    if not node:
        raise RuntimeError('node is needed for check_build.mjs')
    script = Path(__file__).resolve().parents[1] / 'check_build.mjs'
    proc = subprocess.run([node, str(script), str(root)], capture_output=True, text=True)
    log(proc.stdout.strip()[-3000:])
    if proc.returncode != 0:
        log(proc.stderr.strip()[-3000:])
        raise RuntimeError('check_build.mjs rejected the build')
    return summary


# ------------------------------------------------------------------- stage --

def build(ctx) -> dict:
    """Stage entry (tools/universe/build.py): reads the real-web stage's
    hand-over ctx.work_dir/completeness.npz, writes into ctx.out_dir."""
    interchange = Path(ctx.work_dir) / 'completeness.npz'
    report = build_fill(interchange, ctx.out_dir, Path(ctx.work_dir) / 'fill-report', Path(ctx.work_dir) / 'fill',
                        build=ctx.build)
    del report
    manifest = json.loads((Path(ctx.out_dir) / 'manifest-fill.json').read_text(encoding='utf-8'))
    return {k: manifest[k] for k in ('credits', 'accuracy', 'nr')}


# -------------------------------------------------------------------- CLI --

def completeness_from_run(run_id, out, reuse=None):
    """The one completeness.npz in an earlier run's kept output. If this run's
    real-web builder wrote one too, the two must hold the same arrays."""
    fresh = Path(out) / 'web' / 'completeness.npz'
    if run_id == 'out':          # the map this run's real-web builder just wrote
        if not fresh.is_file():
            raise SystemExit(f'--completeness-from out: no {fresh} (run web_real.py first)')
        log(f'fill: completeness map {fresh} (this run)')
        return fresh
    if not str(run_id).isdigit():
        raise SystemExit(f'--completeness-from takes a run id or "out", got {run_id!r}')
    reuse = Path(reuse or os.environ.get('UNIVERSE_REUSE') or 'reuse')
    found = sorted((reuse / str(run_id)).rglob('completeness.npz'))
    if len(found) != 1:
        raise SystemExit(f'expected one completeness.npz under {reuse / str(run_id)}, found {len(found)} '
                         '(is the run in reuse_runs?)')
    if fresh.is_file():
        a, b = np.load(found[0]), np.load(fresh)
        same = sorted(a.files) == sorted(b.files) and all(np.array_equal(a[k], b[k]) for k in a.files)
        if not same:
            raise SystemExit(f'the completeness map of run {run_id} differs from the one the real-web builder '
                             f'wrote in this run ({fresh}): the fill must hand over by the published real web\'s map')
        log(f'fill: the map of run {run_id} matches this run\'s real-web map')
    log(f'fill: completeness map {found[0]}')
    return found[0]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument('--completeness', help='the real-web builder\'s completeness.npz')
    src.add_argument('--completeness-from', metavar='RUNID',
                     help='the completeness.npz in an earlier run\'s kept output, fetched under $UNIVERSE_REUSE/RUNID; '
                          '"out": the one the real-web builder wrote earlier in this run')
    src.add_argument('--synthetic', action='store_true', help='generate and use a synthetic interchange')
    src.add_argument('--standin-from', help='derive the interchange from the web_real files of this build dir')
    ap.add_argument('--seed', type=int, default=DEFAULT_SEED)
    ap.add_argument('--grid-scale', type=float, default=1.0, help='shrink the level grids (tests)')
    ap.add_argument('--max-fraction', type=float, default=fill_output.DEFAULT_MAX_FRACTION)
    ap.add_argument('--with-real', help='build dir whose web_real files are assembled with the fill')
    ap.add_argument('--verify-determinism', action='store_true')
    ap.add_argument('--out', default=os.environ.get('UNIVERSE_OUT') or 'out')
    ap.add_argument('--workers', type=int, default=-1)
    args = ap.parse_args(argv)

    out = Path(args.out)
    work = out / 'fill-work'
    work.mkdir(parents=True, exist_ok=True)
    if args.synthetic:
        interchange = fill_target.synthetic_interchange(work / 'completeness-synthetic.npz')
    elif args.standin_from:
        interchange = fill_target.standin_from_build(args.standin_from, work / 'completeness-standin.npz', log=log)
    elif args.completeness_from:
        interchange = completeness_from_run(args.completeness_from, out)
    else:
        interchange = Path(args.completeness)
    build_id = None
    if args.with_real:
        build_id = json.loads((Path(args.with_real).parent / 'meta.json').read_text())['build']
    build_id = build_id or os.environ.get('UNIVERSE_BUILD') or time.strftime('u-%Y%m%d-0000000', time.gmtime())
    if args.with_real:
        build_dir = out / build_id
        if build_dir.exists():
            shutil.rmtree(build_dir)
        build_dir.mkdir(parents=True)
    else:
        build_dir = out
        for p in [*out.glob(f'{fill_output.LAYER}_t*.upc'), out / 'manifest-fill.json']:
            p.unlink(missing_ok=True)
    try:
        build_fill(interchange, build_dir, out / 'fill-report', work, seed=args.seed, grid_scale=args.grid_scale,
                   f_max=args.max_fraction, build=build_id, workers=args.workers,
                   verify_determinism=args.verify_determinism, real_dir=args.with_real)
    except fill_validate.FillValidationError as err:
        log(f'FILL BUILD FAILED: {err}')
        return 1
    if args.with_real:
        real_fragment(args.with_real, build_dir)
        assemble_and_check(out, build_id)
    shutil.copy2(interchange, out / 'fill-report' / Path(interchange).name)
    shutil.rmtree(work / 'again', ignore_errors=True)
    for p in work.glob('level_*.npz'):
        p.unlink()
    return 0


if __name__ == '__main__':
    sys.exit(main())
