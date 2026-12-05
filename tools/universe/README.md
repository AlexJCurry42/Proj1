# tools/universe: the data foundation of the "Map of the universe"

Shared machinery every builder (tools/universe/builders/) and the app's
decoders (js/universe/upc.js, js/universe/sbf.js) depend on. Formats:
docs/universe/FORMATS.md. Needs numpy only.

## Setup and tests (from the repository root)

    python -m venv /some/scratch/venv
    /some/scratch/venv/bin/python -m pip install --require-hashes -r tools/universe/requirements.txt
    python -m unittest discover -s tools/universe/tests -t .     # needs node for the JS half
    python -m tools.universe.make_fixture                          # rewrite tests/fixtures/universe/
    python -m tools.universe.validate tests/fixtures/universe     # Python checks a build
    node tools/universe/check_build.mjs tests/fixtures/universe   # the app's decoders check it

The tests use the standard library's unittest so the pinned set stays numpy only.

## Public interface (stable; everything else is internal)

`tools.universe.upc` (UPC1 point files)

    Lattice(center, step)                      position = center + v * step, v int16
    Lattice.fit(xyz, step=None, center=None)   choose a lattice that holds every point
    lattice.quantise(xyz) -> int16 (N, 3)      raises if a point is outside: nothing is clamped
    quantisation_error(lattice, xyz) -> dict
    make_cls(kind, *, source, env=None, group_compressed=False, distance_independent=False) -> uint16 (N,)
        kind: KIND['galaxy'|'red_galaxy'|'blue_galaxy'|'quasar'|'star'|'star_cluster'|'model_particle']
        source: SOURCE['desi_dr1'|'sdss_dr17'|'6dfgs'|'2mrs'|'milliquas'|'2dfgrs'|'gaia_dr3'|
                       'hipparcos'|'lvdb'|'model'|'simulated']
        env: None (not classified), 0..3 (void, wall, filament, node), or an array with -1 = not classified
    cls_kind / cls_env / cls_env_classified / cls_group_compressed / cls_distance_independent /
    cls_source / cls_is_simulated (c)          field accessors
    Attr(name, values_uint8)                   a further one-byte-per-point block
    to_bins(values, scale) / from_bins(bins, scale); SCALE_ABS_G, SCALE_BP_RP; MILKYWAY_COMPONENTS
    write_upc(path, *, layer, tier, fraction, unit, origin, lattice, v, cls, simulated,
              source, license, credit_ids, build, attrs=(), extra=None) -> {'bytes','sha256','count'}
    encode(**same) -> bytes;  decode(bytes) / read_upc(path) -> PointFile
    PointFile: header, v, cls, attrs{name: uint8}, count, positions(), values(name), decoded_sha256()

`tools.universe.tiers`

    uniform(ids, namespace) -> float64 u in [0, 1)   deterministic from a stable id
    assign_tiers(u, fractions=TIER_FRACTIONS) -> tier index, -1 = not shipped
    tier_intervals(fractions=TIER_FRACTIONS) -> [(lo, hi), ...];  id_from_text(str) -> int

`tools.universe.cosmo` (Planck 2018 with radiation and a 0.06 eV neutrino; numpy quadrature)

    comoving_distance(z) Mpc, lookback_time(z) Gyr, age(z) Gyr, particle_horizon() Mpc,
    efunc(z), critical_density(z) Msun/Mpc^3, redshift_at_comoving_distance(d),
    z_hel_to_cmb(z_hel, ra, dec), distance_table(), summary(); constants C_KMS, AU_KM, PC_KM, MPC_KM, LY_KM

`tools.universe.frames`

    ICRS_TO_GALACTIC, ICRS_TO_SUPERGALACTIC, ICRS_TO_ECLIPTIC (rows = target axes in ICRS)
    radec_to_xyz(ra, dec, d), xyz_to_radec(xyz), unit_vector(lon, lat), to_frame(M, xyz),
    from_frame(M, xyz), frame_lonlat_to_radec(M, lon, lat), radec_to_frame_lonlat(M, ra, dec),
    angular_separation_deg(...), sky_basis(ra, dec)

`tools.universe.healpix`: vec2pix_nest(order, xyz), radec2pix_nest(order, ra, dec), npix(order)
(numpy only; equal to healpy's nested pixels).
`tools.universe.regions`: write_region_layer(out_dir, layer=, xyz=, tier_sizes=, lattice=, cls=, attrs=,
simulated=, source=, license=, credit_ids=, build=, extra=) writes a galaxy-model layer (milkyway_stars,
milkyway_sim, andromeda_stars, andromeda_sim; FORMATS.md 2a) as brightness tiers split into HEALPix regions.
`python -m tools.universe.make_fixture` also writes tests/fixtures/universe-galaxy/ (the fixture plus the
four galaxy layers) until the engine reads those layers (make_fixture.GALAXY_IN_MAIN_FIXTURE).
`tools.universe.jsonlayer`: write_layer(path, layer, items, *, source, license, credit_ids, build,
epoch_tdb_jd=None, extra=None), read_layer(path).
`tools.universe.sbf`: write_sbf(path, *, a, e, inc_deg, node_deg, peri_deg, M_deg, H, cls,
epoch_tdb_jd, names=None, source, license, credit_ids, build), read_sbf(path); CLASS.
`tools.universe.meta`: build_meta(root, build, *, credits, accuracy, nr, scale_anchors, images=None),
write_meta(root, meta), read_meta(root), build_id(date, digests).
`tools.universe.validate`: validate_build(root, complete=False), check_m31, check_coma,
check_proxima, check_ceres, check_point_near.

## Builders as build stages

Stage X is the module `tools.universe.builders.X` with `build(ctx) -> dict` (and optionally
`inputs(ctx) -> {name: sha256}` for live, unpinned inputs). `ctx.out_dir`, `ctx.build`,
`ctx.cache_dir`, `ctx.work_dir`, `ctx.fetch(source_id)`; return `credits`, `accuracy`, `nr`,
`scale_anchors`, `images`. See the docstring of tools/universe/build.py.
Run: `python -m tools.universe.build --stages "web_real" --out DIR --cache DIR`.

## Body tiles and relief (tiles1: FORMATS.md section 6)

`python tools/universe/builders/bodytiles.py --body moon [--aux] [--aux-max-level N] [--elevation-sha1 HEX]`
writes out/bodytiles/<body>/ (colour, and with --aux the relief channel from builders/bodyrelief.py) and
out/manifest-bodytiles-<body>.json. Published like any builder: universe-build.yml with scripts
`tools/universe/builders/bodytiles.py --body earth`; gather carries the folder to OUT/tiles/<body>/, assemble
names its index in meta.json's `tiles`, publish makes universe/tiles/<body>/ exactly that folder
(`tools.universe.tiles1`: the entry, the tile digest; FORMATS.md 6). Test of the whole path (Pillow):
`python -m unittest tools.universe.tests.test_tiles_publish`.
`python tools/universe/builders/bodyrelief.py --probe [--hash]` lists the Moon's elevation candidates (PDS
LOLA GDR directory and label fields, USGS, Commons) and, with --hash, the chosen product's sha1, to pin
in bodyrelief.ELEVATION (its sha1 and licence are TO VERIFY ON A RUNNER). Tests (pytest, numpy and
Pillow): `python -m pytest -q tools/universe/builders/tests/test_bodytiles.py tools/universe/builders/tests/test_bodyrelief.py`;
the second also checks tests/fixtures/relief/aux_samples.json, which tests/unit.mjs reads.

## The galaxy builder (milkyway_stars, milkyway_sim, andromeda_stars, andromeda_sim)

`python tools/universe/builders/galaxy.py [--sample]`, run on a runner by universe-dev.yml or as
one of universe-build.yml's scripts (it writes loose files and manifest-galaxy.json for gather).
Real stars: Gaia DR3 from IRSA (galaxy_mw.py, the nearby/ access path and cache) and PHAT from
NOIRLab's Astro Data Lab (galaxy_m31.py). Simulated stars: galaxy_sim.py, with every number the
models use, and where it was checked, in galaxy_params.py. Counts and tiers are constants at the
top of galaxy.py; more real stars later = a larger count, same format. galaxy_probe.py reports
which sources answer.
