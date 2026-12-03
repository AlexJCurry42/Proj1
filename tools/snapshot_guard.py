#!/usr/bin/env python3
"""Project Planetarium — the "not drastically smaller than before" gate for
.github/workflows/data-refresh.yml.

Every refreshed dataset has its own absolute floor, but a floor is far below
the real size (the faint-star tier needs 15,000 stars and has about 55,000),
so a half-delivered upstream answer could pass it and replace a good file.
This compares the freshly written file with the version committed at HEAD
and fails (exit 1, which fails that dataset's step, so the workflow puts the
committed file back) when the record count fell below MIN_FRACTION of it.

    python3 tools/snapshot_guard.py KIND FILE [--previous OLD] [--min-fraction F]

KIND says how to count records:
    csv          data rows of a CSV file (lines after the header)
    json:KEY     len() of the top-level KEY of a JSON file
    desi         the point count in a data/desi_web.bin header (js/desidata.js)
OLD defaults to FILE as committed at HEAD (git show HEAD:FILE); with no
committed version there is nothing to compare and the check passes. A file
that cannot be counted at all (truncated JSON, wrong magic) fails.
"""
import argparse
import json
import struct
import subprocess
import sys

MIN_FRACTION = 0.9


def count(kind, data):
    if kind == 'csv':
        lines = [l for l in data.decode('utf-8').splitlines() if l.strip()]
        return max(0, len(lines) - 1)
    if kind.startswith('json:'):
        return len(json.loads(data.decode('utf-8'))[kind[5:]])
    if kind == 'desi':
        magic, n = struct.unpack_from('<4sI', data, 0)
        if magic not in (b'DSW1', b'DSW2'):
            raise ValueError(f'not a cosmic-web file (magic {magic!r})')
        return n
    raise SystemExit(f'unknown kind {kind!r}')


def committed(path):
    try:
        return subprocess.run(['git', 'show', f'HEAD:{path}'], check=True, capture_output=True).stdout
    except subprocess.CalledProcessError:
        return None


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('kind')
    ap.add_argument('file')
    ap.add_argument('--previous', help='the earlier version to compare with (default: HEAD:FILE)')
    ap.add_argument('--min-fraction', type=float, default=MIN_FRACTION)
    a = ap.parse_args()
    try:
        new = count(a.kind, open(a.file, 'rb').read())
    except (OSError, ValueError, KeyError, TypeError, struct.error) as e:
        print(f'::error::{a.file}: cannot count records ({e})')
        return 1
    old_bytes = open(a.previous, 'rb').read() if a.previous else committed(a.file)
    if old_bytes is None:
        print(f'{a.file}: {new} records (no committed version to compare with)')
        return 0
    try:
        old = count(a.kind, old_bytes)
    except (ValueError, KeyError, TypeError, struct.error) as e:
        print(f'::warning::{a.file}: the previous version cannot be counted ({e}); skipping the comparison')
        return 0
    floor = int(old * a.min_fraction)
    if new < floor:
        print(f'::error::{a.file}: {new} records, down from {old} (the floor is {floor}, '
              f'{a.min_fraction:.0%} of before): refusing a possibly truncated refresh')
        return 1
    print(f'{a.file}: {new} records (was {old}; floor {floor})')
    return 0


if __name__ == '__main__':
    sys.exit(main())
