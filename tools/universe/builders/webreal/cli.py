"""Command line of the real-web builder."""

from __future__ import annotations

import argparse
import os
from pathlib import Path


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--probe', action='store_true',
                        help='print what each source serves, then stop')
    parser.add_argument('--sample', action='store_true',
                        help='read a few row spans of each catalogue instead of all of it')
    parser.add_argument('--max-fraction', type=float, default=0.10,
                        help='write tiers up to this sampling fraction (default 0.10, the demo tiers)')
    parser.add_argument('--cache-dir', type=Path,
                        default=Path(os.environ.get('UNIVERSE_CACHE', '.universe-cache')))
    parser.add_argument('--out-dir', type=Path,
                        default=Path(os.environ.get('UNIVERSE_OUT', 'out')))
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.probe:
        from . import probe
        probe.run(args.cache_dir / 'webreal')
        return 0
    from . import pipeline
    pipeline.run(args.out_dir, args.sample, args.max_fraction)
    return 0
