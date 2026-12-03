"""Project Planetarium: shared machinery for the "Map of the universe" data.

Everything a data builder needs to write files the app can read, and the
checks that keep a build honest. The formats are specified in
docs/universe/FORMATS.md; this package is their reference implementation.

    upc        UPC1 point files: lattice, Morton order, cls word, write/read
    sbf        SBF1 small-body orbital elements: write/read
    jsonlayer  the JSON layer files (envelope and per-layer item schemas)
    tiers      deterministic uniform number per point and the fraction tiers
    cosmo      the one cosmology (Planck 2018) and the distance table
    frames     ICRS <-> Galactic / Supergalactic / ecliptic, (ra, dec, d) <-> xyz
    meta       universe/meta.json: build, schema check, build id
    validate   cross-file checks on a finished build
    build      the stage driver the build workflow calls
    make_fixture  the synthetic fixture universe under tests/fixtures/universe/

Run from the repository root, for example `python -m tools.universe.validate`.
Needs numpy only (tools/universe/requirements.txt). The monthly refresh
scripts in tools/ stay dependency-free and must not import this package.
"""

# Largest file a build may contain. GitHub warns at 50 MB and refuses 100 MB;
# a file that would be larger is split into more fraction tiers.
MAX_FILE_BYTES = 50_000_000
