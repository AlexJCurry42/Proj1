"""Command line of the real-web builder."""

from __future__ import annotations

import argparse
import os
from pathlib import Path


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--probe', action='store_true',
                        help='print what each source serves, then stop')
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
    raise SystemExit('the build is not wired up yet')
