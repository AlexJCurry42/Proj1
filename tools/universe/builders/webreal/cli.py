"""Command line of the real-web builder."""

from __future__ import annotations

import argparse
import os
from pathlib import Path


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--probe', action='store_true',
                        help='print what each source serves, then stop')
    parser.add_argument('--probe-extra', action='store_true',
                        help='print Milliquas columns, acknowledgement texts and the flow model source')
    parser.add_argument('--sample', action='store_true',
                        help='read a few row spans of each catalogue instead of all of it')
    parser.add_argument('--max-fraction', type=float, default=1.0,
                        help='write tiers up to this sampling fraction (default 1.0: every tier)')
    parser.add_argument('--sources', default='desi_dr1,sdss_dr17,6dfgs,2mrs,milliquas',
                        help='comma-separated survey keys to merge')
    parser.add_argument('--no-fog', action='store_true', help='skip fingers-of-God compression')
    parser.add_argument('--no-environment', action='store_true', help='skip environment tags')
    parser.add_argument('--expected', choices=('smooth', 'step'), default='smooth',
                        help='expected density given to the environment classifier')
    parser.add_argument('--min-completeness', type=float, default=None,
                        help='leave galaxies below this local completeness unclassified')
    parser.add_argument('--distance-model', choices=('cmb', 'lg', 'mould'), default=None,
                        help='force a distance model (default: the best-scoring one)')
    parser.add_argument('--desi-path', choices=('tap', 'file'), default='tap',
                        help='DESI DR1 through Data Lab TAP (default) or the file server')
    parser.add_argument('--out-dir', type=Path,
                        default=Path(os.environ.get('UNIVERSE_OUT', 'out')))
    parser.add_argument('--cache-dir', type=Path,
                        default=Path(os.environ.get('UNIVERSE_CACHE', '.universe-cache')))
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.probe or args.probe_extra:
        from . import probe
        (probe.run if args.probe else probe.run_extra)(args.cache_dir / 'webreal-probe')
        return 0
    from . import pipeline
    opts = pipeline.Options(sample=args.sample, max_fraction=args.max_fraction,
                            sources=tuple(s for s in args.sources.split(',') if s),
                            fog=not args.no_fog, environment=not args.no_environment,
                            expected=args.expected, min_completeness=args.min_completeness,
                            distance_model=args.distance_model)
    from . import src_desi
    src_desi.PATH = args.desi_path
    unknown = set(opts.sources) - set(pipeline.SOURCE_MODULES)
    if unknown:
        raise SystemExit(f'unknown sources {sorted(unknown)}')
    pipeline.run(args.out_dir, opts)
    return 0
