"""Build clusters.json: one merged list of galaxy clusters (DATA-DESIGN.md 2.8).

Run from the repository root:

    python tools/universe/builders/clusters.py --sample     # quick, every code path
    python tools/universe/builders/clusters.py              # the full build
    python tools/universe/builders/clusters.py --probe      # print each catalogue's raw columns

Catalogues are fetched into $UNIVERSE_CACHE (default .universe-cache) and the
result is written to $UNIVERSE_OUT (default out). Nothing is written unless
every validation passes.
"""

from __future__ import annotations

import argparse
import os
import sys
import time
from collections import Counter
from pathlib import Path

if __package__ in (None, ""):          # run as a script: make the repo importable
    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.universe.builders import clusters_sources as sources  # noqa: E402

PROBE_CATEGORICAL = ("BEST_Z_TYPE", "redshiftType", "SPECZ", "VALIDATION", "catalog",
                     "sub_catalog", "redshift_flag", "bm_type")
# Not merged into clusters.json; probed because DATA-DESIGN.md 2.10 names it
# as the systematic catalogue behind the curated superclusters.
PROBE_EXTRA_FITS = {
    "eRASS1 superclusters (Liu et al. 2024)":
        "https://erosita.mpe.mpg.de/dr1/AllSkySurveyData_dr1/Catalogues_dr1/LiuA_DR1/erass1sc.fits",
}


def probe(cache_dir: Path) -> int:
    """Print what each catalogue really contains. Read-only; writes no output."""
    for key, source in sources.SOURCES.items():
        print(f"\n=== {key}: {source.url}")
        try:
            columns = sources.fetch_columns(source, cache_dir)
        except Exception as error:      # noqa: BLE001 - a probe reports and moves on
            print(f"    FAILED: {error}")
            continue
        rows = len(next(iter(columns.values())))
        print(f"    rows {rows:,}  columns {len(columns)}")
        print(sources.describe_columns(columns))
        for name in PROBE_CATEGORICAL:
            if name in columns:
                print(f"    {name} values: {Counter(columns[name].tolist()).most_common(12)}")
    for label, url in PROBE_EXTRA_FITS.items():
        print(f"\n=== {label}: {url}")
        try:
            columns = sources.read_fits_table(sources.download(url, cache_dir))
            print(f"    rows {len(next(iter(columns.values()))):,}  columns {len(columns)}")
            print(sources.describe_columns(columns))
        except Exception as error:      # noqa: BLE001
            print(f"    FAILED: {error}")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--sample", action="store_true",
                        help="a small fast run that still exercises every code path")
    parser.add_argument("--probe", action="store_true",
                        help="only print each catalogue's raw columns")
    parser.add_argument("--cache", default=os.environ.get("UNIVERSE_CACHE", ".universe-cache"))
    parser.add_argument("--out", default=os.environ.get("UNIVERSE_OUT", "out"))
    args = parser.parse_args(argv)
    cache_dir = Path(args.cache) / "clusters"
    started = time.time()
    if args.probe:
        status = probe(cache_dir)
        print(f"\nprobe finished in {time.time() - started:.1f} s")
        return status
    raise SystemExit("the merge is not implemented yet")


if __name__ == "__main__":
    sys.exit(main())
