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

import numpy as np

if __package__ in (None, ""):          # run as a script: make the repo importable
    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.universe.builders import clusters_sources as sources  # noqa: E402

PROBE_CATEGORICAL = ("BEST_Z_TYPE", "redshiftType", "SPECZ", "VALIDATION", "catalog",
                     "sub_catalog", "redshift_flag", "bm_type", "notes", "catalog_name",
                     "sub_catalog_name", "numobs", "dist", "rich", "redshiftSource")
# Not merged into clusters.json; probed because DATA-DESIGN.md 2.10 names it
# as the systematic catalogue behind the curated superclusters.
PROBE_EXTRA_FITS = {
    "eRASS1 superclusters (Liu et al. 2024)":
        "https://erosita.mpe.mpg.de/dr1/AllSkySurveyData_dr1/Catalogues_dr1/LiuA_DR1/erass1sc.fits",
    # Candidate extra source for the most distant SZ clusters (DATA-DESIGN.md 2.8 table).
    "SPT-3G + SPTpol deep joint (Kornoelje et al. 2025, arXiv:2503.17271)":
        "https://pole.uchicago.edu/public/data/spt3g_deep_cluster_sample/"
        "SPT3G_pol_Deep_joint_catalog.fits",
}


# The first probe (run 47069003336) got HTTP 403 on the eROSITA files with
# this builder's User-Agent. That refusal is respected: the probe only asks
# whether the directory page answers this builder at all, and whether NASA's
# HEASARC holds copies of the tables, which would be an open route.
EROSITA_DIRECTORY = "https://erosita.mpe.mpg.de/dr1/AllSkySurveyData_dr1/Catalogues_dr1/BulbulE_DR1/"
HEASARC_TABLE_SEARCH = ("SELECT table_name, description FROM TAP_SCHEMA.tables WHERE "
                        "table_name LIKE '%eras%' OR table_name LIKE '%erosita%' OR "
                        "table_name LIKE '%sptsz%' OR table_name LIKE '%actsz%'")


def access_check(cache_dir: Path) -> None:
    """Whether eROSITA's directory page answers this builder, and which
    HEASARC tables hold eRASS1, ACT or SPT clusters."""
    import urllib.error
    import urllib.request
    request = urllib.request.Request(EROSITA_DIRECTORY,
                                     headers={"User-Agent": sources.USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            status = f"HTTP {response.status}, {len(response.read()):,} B"
    except urllib.error.HTTPError as error:
        status = f"HTTP {error.code}"
    except OSError as error:
        status = f"error {error}"
    print(f"    eROSITA directory page: {status}")
    print("    HEASARC tables matching eRASS / eROSITA / ACT / SPT:")
    try:
        path = sources.heasarc_query(HEASARC_TABLE_SEARCH, cache_dir, "table_search")
        from astropy.io.votable import parse_single_table
        for row in parse_single_table(str(path)).to_table():
            print(f"      {row['table_name']}: {row['description']}")
    except Exception as error:      # noqa: BLE001 - a probe reports and moves on
        print(f"      FAILED: {error}")


def probe(cache_dir: Path) -> int:
    """Print what each catalogue really contains. Read-only; writes no output."""
    print("=== access check")
    access_check(cache_dir)
    for key, source in sources.SOURCES.items():
        print(f"\n=== {key}: {source.url}")
        try:
            columns = sources.fetch_columns(source, cache_dir)
        except Exception as error:      # noqa: BLE001 - a probe reports and moves on
            print(f"    FAILED: {error}")
            continue
        summarise(columns)
    for label, url in PROBE_EXTRA_FITS.items():
        print(f"\n=== {label}: {url}")
        try:
            summarise(sources.read_fits_table(sources.download(url, cache_dir)))
        except Exception as error:      # noqa: BLE001
            print(f"    FAILED: {error}")
    return 0


def summarise(columns: dict) -> None:
    """Rows, columns, redshift coverage and categorical values of one table."""
    print(f"    rows {len(next(iter(columns.values()))):,}  columns {len(columns)}")
    print(sources.describe_columns(columns))
    for name in ("redshift", "REDSHIFT", "BEST_Z", "z", "Z", "z_spec", "ZSPEC"):
        if name in columns and columns[name].dtype.kind == "f":
            values = columns[name]
            print(f"    {name} > 0: {int(np.sum(values > 0)):,}; max {np.nanmax(values):.3f}")
    for name in PROBE_CATEGORICAL:
        if name in columns:
            print(f"    {name} values: {Counter(columns[name].tolist()).most_common(12)}")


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
