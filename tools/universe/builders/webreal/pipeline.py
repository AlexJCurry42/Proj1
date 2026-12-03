"""The build, step by step, with a printed summary of every stage.

Demo path (the owner's current priority, see the running note): DESI DR1 and
SDSS DR17, merged without cross-survey duplicates, CMB-frame comoving
positions, the Local Volume hand-over radius applied, and the lowest tiers
(sampling fraction up to `max_fraction`) written. Environment tags, group
compression, the completeness model and the other surveys are deferred.
"""

from __future__ import annotations

import json
import resource
import time
from pathlib import Path

import numpy as np

from . import adapter, corrections, merge, outputs, src_desi, src_sdss, validate
from .catalog import SOURCES, Catalog

# Web objects closer than this belong to the Local Volume layer (agreed
# hand-over, project manager's message 4).
HANDOVER_MPC = 3.0
DISTANCE_MODEL = 'cmb'   # the design as written; 'lg'/'mould' await verification
LAYER = outputs.LAYER
# Public sentence for meta.json `accuracy.web_real`; true of this build.
ACCURACY = ('Positions from measured redshifts (DESI, SDSS) with the Planck 2018 cosmology, in the '
            'cosmic-microwave-background frame. Each distance is uncertain by a few million '
            'light-years because galaxies also move through space; in this preview galaxy clusters '
            'still appear stretched along the line of sight toward Earth.')
CREDITS_PATH = Path(__file__).resolve().parents[2] / 'curated' / 'webreal_credits.json'


def _log(text: str) -> None:
    peak_gb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024 ** 2
    print(f'[{time.strftime("%H:%M:%S")} peak {peak_gb:.1f} GB] {text}', flush=True)


def run(out_dir: Path, sample: bool, max_fraction: float) -> dict:
    started = time.time()
    parts, source_reports = [], {}
    for name, module in (('desi_dr1', src_desi), ('sdss_dr17', src_sdss)):
        t0 = time.time()
        cat, report = module.load(sample)
        report['seconds'] = round(time.time() - t0, 1)
        source_reports[name] = report
        _log(f'{name}: {report}')
        parts.append(cat)
    cat = Catalog.concat(parts)
    cat, dup = merge.remove_duplicates(cat)
    _log(f'cross-survey duplicates: {dup}; {len(cat)} unique objects')

    unit = adapter.unit_vectors(cat.ra, cat.dec)
    distance = corrections.distances(cat.z, unit, DISTANCE_MODEL)
    near = distance < HANDOVER_MPC
    _log(f'dropped {int(near.sum())} objects closer than {HANDOVER_MPC} Mpc (Local Volume layer)')
    keep = ~near
    u = adapter.tier_uniform(cat.uid)
    keep &= u < max_fraction
    cat, unit, distance, u = cat.select(keep), unit[keep], distance[keep], u[keep]
    xyz = unit * distance[:, None]
    _log(f'{len(cat)} objects with u < {max_fraction}: by source {cat.counts_by_source()}, '
         f'by kind {cat.counts_by_kind()}; distance {distance.min():.2f} to {distance.max():.1f} Mpc')

    checks = validate.run_checks(cat, xyz, distance, sample)
    for line in checks['lines']:
        _log(line)
    if checks['failed']:
        raise SystemExit('validation failed: ' + '; '.join(checks['failed']))

    cls = adapter.pack_cls(cat.kind, cat.src)
    credits = json.loads(CREDITS_PATH.read_text())
    present = [SOURCES[s] for s in np.unique(cat.src)]
    source = 'measured spectroscopic redshifts: ' + ', '.join(credits[k]['short'] for k in present)
    license_text = '; '.join(f"{credits[k]['short']}: {credits[k]['license']}" for k in present)
    extra = {'distance_model': DISTANCE_MODEL,
             'environment': 'not classified (cls bit 7 clear on every point)'}
    out_dir.mkdir(parents=True, exist_ok=True)
    points = outputs.Points(xyz, cls, u, cat.src)
    entries = outputs.write_tiers(points, out_dir, source, license_text, extra, max_fraction=max_fraction)
    total = sum(e['bytes'] for e in entries)
    for e in entries:
        _log(f"wrote {e['path']}: {e['count']} points, {e['bytes']} bytes, fraction {e['fraction']}")
    # The fragment the assemble step reads for meta.json (credits, accuracy).
    fragment = {'credits': {k: {f: credits[k][f] for f in ('short', 'text', 'url', 'license')}
                            for k in present},
                'accuracy': {LAYER: ACCURACY}}
    (out_dir / 'manifest-webreal.json').write_text(json.dumps(fragment, indent=1))
    summary = {'sources': source_reports, 'duplicates': dup, 'files': entries,
               'total_bytes': total, 'count': len(cat), 'by_kind': cat.counts_by_kind(),
               'distance_mpc': [float(distance.min()), float(distance.max())],
               'checks': checks['lines'], 'seconds': round(time.time() - started, 1)}
    (out_dir / 'webreal-build-report.json').write_text(json.dumps(summary, indent=1))
    _log(f'done: {len(entries)} files, {total} bytes, {summary["seconds"]} s')
    return summary

