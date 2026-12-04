"""The build, stage by stage, with a printed summary of every stage.

  1. sources      each survey reduced to the common catalogue (cached, cache.py)
  2. merge        cross-survey duplicates removed (merge.py)
  3. positions    CMB-frame redshift -> comoving distance (corrections.py)
  4. hand-over    objects of the Local Volume layer dropped (handover.py)
  5. groups       fingers-of-God compression and the Virgo/Fornax anchors (fog.py)
  6. coverage     the survey coverage model on the final positions (density.py)
  7. environment  tags from the shared classifier (envtags.py)
  8. clustering   counts-in-cells arrays from the shared module (clustering.py)
  9. checks       validate.py; nothing is written if one fails
 10. outputs      completeness.npz, tier files, manifest fragment, report

Every stage after 4 works on the whole catalogue at sampling fraction 1; the
tiers are cut only when the files are written.
"""

from __future__ import annotations

import importlib
import json
import resource
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from . import adapter, corrections, density, flowscore, handover, merge, outputs, validate
from .catalog import KIND_QUASAR, SOURCES, Catalog

MODEL_NAMES = {'cmb': 'CMB frame (the design as written)', 'lg': 'Local Group frame blended into the CMB frame',
               'mould': 'Mould et al. 2000 multi-attractor flow model blended into the CMB frame'}
LAYER = outputs.LAYER
CREDITS_PATH = Path(__file__).resolve().parents[2] / 'curated' / 'webreal_credits.json'
SOURCE_MODULES = {'desi_dr1': 'src_desi', 'sdss_dr17': 'src_sdss', '6dfgs': 'src_6dfgs',
                  '2mrs': 'src_2mrs', 'milliquas': 'src_milliquas'}


@dataclass
class Options:
    sample: bool = False
    max_fraction: float = 1.0
    sources: tuple = ('desi_dr1', 'sdss_dr17')
    fog: bool = True
    environment: bool = True
    expected: str = 'smooth'          # expected density for the classifier: smooth | step
    min_completeness: float | None = None   # None: envtags.MIN_COMPLETENESS
    distance_model: str | None = None       # None: the best-scoring model (flowscore.py)


def _log(text: str) -> None:
    peak_gb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024 ** 2
    print(f'[{time.strftime("%H:%M:%S")} peak {peak_gb:.1f} GB] {text}', flush=True)


def accuracy_sentence(opts: Options, names: list[str], model: str = 'cmb') -> str:
    """Public sentence for meta.json `accuracy.web_real`; true of this build."""
    text = (f'Positions from measured redshifts ({", ".join(names)}) with the Planck 2018 '
            'cosmology, in the cosmic-microwave-background frame. Each distance is uncertain by '
            'a few million light-years because galaxies also move through space.')
    if model == 'mould':
        text += (' Within about 200 million light-years the redshifts are first corrected for the '
                 'Local Group\'s motion and the pull of the Virgo cluster, the Great Attractor and '
                 'the Shapley concentration (Mould et al. 2000).')
    elif model == 'lg':
        text += (' Within about 200 million light-years the redshifts are measured relative to '
                 'the Local Group rather than the microwave background.')
    if opts.fog:
        text += (' Galaxy groups and clusters are compressed along the line of sight so they no '
                 'longer appear as spikes pointing at Earth; the milder flattening of walls is '
                 'not corrected.')
    else:
        text += ' Galaxy clusters still appear stretched along the line of sight toward Earth.'
    if opts.environment:
        text += (' Filament and void shading: classified from the local galaxy density (smoothed '
                 'over a few million light-years) where the surveys sample densely enough; thin '
                 'filaments are uncertain.')
    return text


def load_sources(opts: Options) -> tuple[Catalog, dict]:
    """Every source is attempted even when an earlier one failed, so the ones that
    answered are cached and the next run asks only the one that did not."""
    from .net import FetchError
    parts, reports, failed = [], {}, []
    for name in opts.sources:
        module = importlib.import_module(f'{__package__}.{SOURCE_MODULES[name]}')
        t0 = time.time()
        try:
            cat, report = module.load(opts.sample)
        except FetchError as err:
            failed.append(f'{name}: {err}')
            _log(f'{name}: FAILED {err}')
            continue
        report['seconds'] = round(time.time() - t0, 1)
        reports[name] = report
        _log(f'{name}: {report}')
        parts.append(cat)
    if failed:
        raise SystemExit('sources not available: ' + '; '.join(failed))
    return Catalog.concat(parts), reports


def group_stage(cat: Catalog, unit: np.ndarray, distance: np.ndarray, coverage: density.Coverage):
    """Fingers-of-God compression; returns (new distance, compressed flag, anchored flag, report)."""
    from . import fog
    eligible = np.flatnonzero((cat.z < fog.Z_MAX) & (cat.kind != KIND_QUASAR))
    pix = density.pixels(unit[eligible])
    shell = density.shells(distance[eligible], coverage.edges)
    n_exp = coverage.at(pix, shell)
    separation = np.where(n_exp > 0, np.maximum(n_exp, 1e-30) ** (-1.0 / 3.0), 1e6)
    t0 = time.time()
    xyz = unit[eligible] * distance[eligible, None]
    groups = fog.find_groups(xyz, distance[eligible], separation)
    new_e, moved_e = fog.compress(unit[eligible], distance[eligible], groups.label)
    new = distance.copy()
    new[eligible] = new_e
    moved = np.zeros(len(distance), dtype=bool)
    moved[eligible] = moved_e
    label = np.full(len(distance), -1, dtype=np.int64)
    label[eligible] = groups.label
    v_lg = corrections.C_KMS * cat.z + corrections.lg_velocity_offset(unit)
    is_eligible = np.zeros(len(distance), dtype=bool)
    is_eligible[eligible] = True
    anchored, anchor_report = fog.anchor_named_clusters(unit, new, label, v_lg=v_lg, eligible=is_eligible)
    moved |= anchored
    report = {'eligible': int(len(eligible)), 'groups': groups.n_groups, 'members': groups.n_members,
              'largest': groups.largest, 'compressed': int(moved.sum()),
              'mean_shift_mpc': float(np.abs(new - distance)[moved].mean()) if moved.any() else 0.0,
              'anchors': anchor_report, 'seconds': round(time.time() - t0, 1)}
    return new, moved, anchored, report


def run(out_dir: Path, opts: Options) -> dict:
    started = time.time()
    cat, source_reports = load_sources(opts)
    cat, dup = merge.remove_duplicates(cat)
    _log(f'cross-survey duplicates: {dup}; {len(cat)} unique objects')

    unit = adapter.unit_vectors(cat.ra, cat.dec)
    flow = flowscore.score(cat, unit)
    model = opts.distance_model or flow['adopted']
    _log(f'distance models scored: {flow}; using {model}')
    distance = corrections.distances(cat.z, unit, model)
    drop, hand = handover.excluded(unit, distance)
    _log(f'Local Volume hand-over: {hand}')
    keep = ~drop
    cat, unit, distance = cat.select(keep), unit[keep], distance[keep]
    edges = density.shell_edges(float(distance.max()))
    population = cat.src.astype(np.int64) * 4 + cat.kind
    pop_names = {s * 4 + k: (SOURCES[s], name) for s in range(len(SOURCES))
                 for k, name in enumerate(('galaxy', 'red', 'blue', 'quasar'))}

    group_report, compressed, anchored = None, np.zeros(len(cat), bool), np.zeros(len(cat), bool)
    redshift_distance = distance
    if opts.fog:
        coverage0 = density.build(unit, distance, population, cat.kind, edges, pop_names)
        distance, compressed, anchored, group_report = group_stage(cat, unit, distance, coverage0)
        del coverage0
        _log(f'groups: {group_report}')
    xyz = unit * distance[:, None]

    t0 = time.time()
    coverage = density.build(unit, distance, population, cat.kind, edges, pop_names)
    _log(f'coverage model: {len(edges) - 1} shells to {edges[-1]:.0f} Mpc, populations '
         f'{coverage.populations} ({time.time() - t0:.0f} s)')

    env = None
    if opts.environment:
        from . import envtags
        t0 = time.time()
        env = envtags.classify(xyz, coverage, expected=opts.expected,
                               min_completeness=(envtags.MIN_COMPLETENESS if opts.min_completeness is None
                                                 else opts.min_completeness), log=_log)
        _log(f'environment ({time.time() - t0:.0f} s): ' + json.dumps(
            {k: v for k, v in env['report'].items()
             if k not in ('smoothing_mpc', 'threshold', 'volume_fractions')}))

    from . import clustering
    cic = None
    try:
        cic = clustering.cic_arrays(xyz, coverage, log=_log)
    except ValueError as err:
        _log(f'counts in cells not computed: {err}')

    checks = validate.run_checks(cat, xyz, distance, opts.sample, redshift_distance=redshift_distance,
                                 compressed=compressed)
    for line in checks['lines']:
        _log(line)
    if checks['failed']:
        raise SystemExit('validation failed: ' + '; '.join(checks['failed']))

    out_dir.mkdir(parents=True, exist_ok=True)
    meta = {'distance_model': model, 'distance_model_scores': flow, 'sources': list(opts.sources),
            'fingers_of_god': 'compressed (fog.py)' if opts.fog else 'not compressed',
            'sample': opts.sample, 'build': adapter.build_id()}
    npz = outputs.write_completeness(out_dir / 'web' / 'completeness.npz', coverage, cic,
                                     None if env is None else env['env_point_fractions'], meta)
    _log(f'wrote {npz}')

    cls = adapter.pack_cls(cat.kind, cat.src, None if env is None else env['bits'],
                           group_compressed=compressed, distance_independent=anchored)
    u = adapter.tier_uniform(cat.uid)
    credits = json.loads(CREDITS_PATH.read_text())
    present = [SOURCES[s] for s in np.unique(cat.src)]
    source = 'measured spectroscopic redshifts: ' + ', '.join(credits[k]['short'] for k in present)
    license_text = '; '.join(f"{credits[k]['short']}: {credits[k]['license']}" for k in present)
    extra = {'distance_model': model,
             'environment': ('cls bit 7 marks classified points (shared classifier, '
                             'tools/universe/builders/environment.py)' if env is not None
                             else 'not classified (cls bit 7 clear on every point)')}
    sel = u < opts.max_fraction
    points = outputs.Points(xyz[sel], cls[sel], u[sel], cat.src[sel])
    entries = outputs.write_tiers(points, out_dir, source, license_text, extra,
                                  max_fraction=opts.max_fraction)
    total = sum(e['bytes'] for e in entries)
    for e in entries:
        _log(f"wrote {e['path']}: {e['count']} points, {e['bytes']} bytes, fraction {e['fraction']}")
    from . import diagnostics
    diag_dir = out_dir / 'web' / 'diag'
    diag = [diagnostics.slab_image(diag_dir / 'slab_equator_500.png', xyz, cls, extent=500.0),
            diagnostics.slab_image(diag_dir / 'slab_equator_200.png', xyz, cls, extent=200.0,
                                   half_thickness=5.0)]
    for r in (110.0, 1020.0):
        k = int(np.searchsorted(edges, r, side='right') - 1)
        if 0 <= k < len(edges) - 1:
            diag.append(diagnostics.coverage_image(diag_dir / f'coverage_{int(r)}.png', coverage, k))
    diag.append(diagnostics.coverage_summary(coverage))
    _log(f'diagnostics: {diag}')
    names = [credits[k]['short'] for k in present]
    fragment = {'credits': {k: {f: credits[k][f] for f in ('short', 'text', 'url', 'license')}
                            for k in present},
                'accuracy': {LAYER: accuracy_sentence(opts, names, model)},
                'nr': {LAYER: outputs.nr_table(coverage)}}
    (out_dir / 'manifest-webreal.json').write_text(json.dumps(fragment, indent=1))
    summary = {'options': opts.__dict__, 'sources': source_reports, 'duplicates': dup,
               'distance_models': flow,
               'handover': hand, 'groups': group_report, 'files': entries, 'total_bytes': total,
               'count_f1': len(cat), 'by_source_f1': cat.counts_by_source(),
               'by_kind_f1': cat.counts_by_kind(),
               'distance_mpc': [float(distance.min()), float(distance.max())],
               'completeness': npz, 'environment': None if env is None else env['report'],
               'populations': coverage.populations, 'checks': checks['lines'],
               'check_info': checks['info'], 'diagnostics': diag,
               'seconds': round(time.time() - started, 1)}
    (out_dir / 'webreal-build-report.json').write_text(json.dumps(summary, indent=1, default=str))
    _log(f'done: {len(entries)} files, {total} bytes, {summary["seconds"]} s')
    return summary
