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
    return build(cache_dir, Path(args.out), sample=args.sample, started=started)


# Fold order = position precedence: X-ray centres first, then SZ (arcmin
# beams), then Planck (5-10 arcmin) and Abell's plate centroids.
MERGE_ORDER = ("MCXC", "ACT-DR5", "SPT", "SPT-3G-deep", "PSZ2", "Abell")
SAMPLE_ROWS = 400               # --sample: the first rows of each catalogue
LICENSE = "public catalogues; cite each reference (see credits)"
# The build id the assemble step expects in every header (UNIVERSE_BUILD); a
# dev run without one gets a placeholder of the right form.
BUILD_ID = os.environ.get("UNIVERSE_BUILD", "u-00000000-0000000")
ACCURACY = ("Galaxy clusters from X-ray and Sunyaev-Zel'dovich surveys and the Abell "
            "catalogue, one marker per cluster however many surveys saw it. Distances come "
            "from redshifts, which are approximate (photometric ones especially); Virgo and "
            "Fornax use measured distances instead.")


def _head(catalogue, n):
    """The first n rows of a Catalogue (for --sample)."""
    return sources.Catalogue(
        key=catalogue.key, names=catalogue.names[:n], ra=catalogue.ra[:n],
        dec=catalogue.dec[:n], z=catalogue.z[:n], z_err=catalogue.z_err[:n],
        z_kind=catalogue.z_kind[:n], m500=catalogue.m500[:n],
        alt_names=catalogue.alt_names[:n])


def build(cache_dir: Path, out_dir: Path, *, sample: bool, started: float) -> int:
    import json

    from tools.universe.builders import clusters_build as assemble
    from tools.universe.builders import clusters_merge as merging
    from tools.universe.builders import landmarks_adapter as adapter
    catalogues = {}
    for key in MERGE_ORDER:
        source = sources.SOURCES[key]
        print(f"--- {key}")
        columns = sources.fetch_columns(source, cache_dir)
        rows = len(next(iter(columns.values())))
        low, high = source.expected_rows
        if not low <= rows <= high:
            raise SystemExit(f"{key}: {rows} rows, expected {low}-{high}")
        catalogue = sources.NORMALISERS[key](columns)
        if sample:
            catalogue = _head(catalogue, SAMPLE_ROWS)
        with_z = int(np.sum(np.isfinite(catalogue.z)))
        masses = catalogue.m500[np.isfinite(catalogue.m500)]
        mass_text = f"median M500 {np.median(masses):.2f}e14 Msun" if len(masses) else "no masses"
        print(f"    {len(catalogue):,} rows, {with_z:,} with a redshift; kinds "
              f"{dict(Counter(k for k in catalogue.z_kind if k))}; {mass_text}")
        catalogues[key] = catalogue
    floors = {k: sources.SOURCES[k].position_floor_arcmin for k in MERGE_ORDER}
    clusters, report = merging.merge(catalogues, floors, MERGE_ORDER)
    print("--- merge (rows / joined an existing cluster / new / dropped, no redshift)")
    for key in MERGE_ORDER:
        print(f"    {key:<12} {report.rows[key]:>6,} {report.matched[key]:>6,} "
              f"{report.new[key]:>6,} {report.dropped_no_z[key]:>6,}")
    print(f"    clusters: {len(clusters):,}; seen by n catalogues: "
          f"{dict(sorted(Counter(len(c.members) for c in clusters).items()))}")
    psz2_check(catalogues, clusters)
    alt_names = {(c.key, i): list(c.alt_names[i]) for c in catalogues.values()
                 for i in range(len(c))}
    items, named = assemble.build_items(clusters, alt_names, assemble.load_curated_names(),
                                        sources.SOURCES)
    print(f"--- {len(items):,} items; z_kind {dict(Counter(it['z_kind'] for it in items))}; "
          f"with M500 {sum(it['M500_1e14Msun'] is not None for it in items):,}")
    for name, item in sorted(named.items()):
        print(f"    named {name:<28} {item['names'][:4]} z={item['z']} ({item['z_kind']}) "
              f"ra={item['ra']} dec={item['dec']} D={item['dc_Mpc']} Mpc")
    distant = assemble.most_distant(items)
    by_id = {it["id"]: it for it in items}
    print("--- most distant, spectroscopic redshift:")
    for cid in distant:
        it = by_id[cid]
        print(f"    z={it['z']:.4f} {it['names'][:3]} ra={it['ra']} dec={it['dec']} "
              f"D={it['dc_Mpc']} Mpc from {it['z_source']}")
    top_phot = sorted((it for it in items if it["z_kind"] != "spectroscopic"),
                      key=lambda it: -it["z"])[:3]
    print("    highest non-spectroscopic: " + "; ".join(
        f"z={it['z']} {it['names'][0]} ({it['z_kind']})" for it in top_phot))
    problems = assemble.validate(items, named, (1, 9000) if sample else
                                 assemble.EXPECTED_ITEMS)
    if sample:      # a few hundred rows per catalogue need not contain Coma
        problems = [p for p in problems if "not found" not in p]
    if problems:
        print("VALIDATION FAILED:\n  " + "\n  ".join(problems[:40]))
        return 1
    used = [sources.SOURCES[k] for k in MERGE_ORDER]
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / "clusters.json"
    adapter.write_layer(
        path, "clusters", items,
        source="; ".join(f"{s.key}: {s.reference}" for s in used),
        license=LICENSE, credit_ids=[s.credit_id for s in used], build=BUILD_ID,
        extra={"z_frame": "microwave background (z_helio: as catalogued)",
               "most_distant_spectroscopic": distant,
               "sources_deferred": ["eRASS1 (Bulbul et al. 2024): files answer HTTP 403"]})
    manifest = {"credits": {s.credit_id: {"short": s.key, "text": f"{s.credit_text} "
                                          f"Reference: {s.reference}.", "url": s.url
                                          if s.url.startswith("https://") else
                                          "https://heasarc.gsfc.nasa.gov/", "license": s.license}
                            for s in used},
                "accuracy": {"clusters": ACCURACY}}
    (out_dir / "manifest-clusters.json").write_text(json.dumps(manifest, indent=1))
    print(f"--- wrote {path} {path.stat().st_size:,} B, {len(items):,} items, "
          f"{time.time() - started:.1f} s; validation passed")
    return 0


def psz2_check(catalogues: dict, clusters: list) -> None:
    """Agreement of the positional match with Planck's own MCXC
    cross-identifications (PSZ2 column MCXC): a check on the tolerances."""
    psz2 = catalogues["PSZ2"]
    mcxc_names = {n.replace("MCXC ", ""): i for i, n in enumerate(catalogues["MCXC"].names)}
    cluster_of = {}
    for index, cluster in enumerate(clusters):
        for member in cluster.members:
            cluster_of[(member.catalog, member.row)] = index
    agree = total = 0
    for row, alts in enumerate(psz2.alt_names):
        for alt in alts:
            if alt.startswith("J") and alt in mcxc_names:
                total += 1
                agree += cluster_of.get(("PSZ2", row)) == cluster_of.get(("MCXC", mcxc_names[alt]))
    if total:
        print(f"    PSZ2's own MCXC identifications reproduced: {agree}/{total} "
              f"({100 * agree / total:.1f}%)")


if __name__ == "__main__":
    sys.exit(main())
