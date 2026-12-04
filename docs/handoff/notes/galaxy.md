# Running note: Milky Way and Andromeda star layers (data builder)

Worktree /home/user/Proj1/.claude/worktrees/agent-a49e0b71db462a0c5 (from galaxy-base e115fdc). Pushes to
claude/universe-map-v119. Brief: scratchpad/stage1/BRIEF-galaxy.md.

## FOR THE DRAWING LAYER: the shapes (step 1, contract)

Normative text: docs/universe/FORMATS.md section 2a; code: tools/universe/contract.py GALAXY_LAYERS,
GALAXY_SCALES, GALAXY_COMPONENTS; writer tools/universe/regions.py.

Fixture: **tests/fixtures/universe-galaxy/** (= the whole main fixture + the four layers; build
u-20261204-f1c0e31; serve it with UNIVERSE_DATA_DIR=tests/fixtures/universe-galaxy). It is a separate
fixture because the engine rejects the new layers today (below); flip `GALAXY_IN_MAIN_FIXTURE = True` in
tools/universe/make_fixture.py and rerun `python -m tools.universe.make_fixture` to fold it into
tests/fixtures/universe once js/universe accepts them.

| layer | sim | kind/source | blocks | HEALPix order | lattice centre | fixture points |
|---|---|---|---|---|---|---|
| milkyway_stars | false | 4 star / 6 gaia_dr3 | abs_g, bp_rp | 1 | Galactic centre (R0 8.2 kpc) | 4,000 (t0 800, t1, t2) |
| milkyway_sim | true | 4 star / 15 simulated | abs_g, bp_rp, comp | 1 | Galactic centre | 6,000 (t0 1,500, t1) |
| andromeda_stars | false | 4 star / 10 phat | abs_mag, colour, depth_pc | 6 | M31 | 3,000 (t0 800, t1) |
| andromeda_sim | true | 4 star / 15 simulated | abs_mag, colour, comp | 6 | M31 | 4,000 (t0 1,000, t1) |

Files: `<layer>_t0.upc` (one all-sky file, region null) and `<layer>_t<k>_r<pixel zero-padded>.upc`
(HEALPix NESTED pixel of the direction from the SSB, ICRS, at the layer's order). Step 1 pc.
Scales (header attr_scales, exactly these): abs_g -10..15/255; bp_rp -0.5..4.5/254 missing 255;
abs_mag -10..6/255; colour -1..5/254 missing 255; depth_pc -30000..30000/254 (+ = farther than M31).
comp unscaled: 0 thin disc, 1 thick disc, 2 bar/bulge, 3 spiral arm (M31: ring/arms), 4 halo, 5 GC.

Header (milkyway_sim t0 of the fixture; other layers have their own extras, see FORMATS 2a):
```
{"layer":"milkyway_sim","tier":0,"fraction":null,"count":1500,"unit":"pc","frame":"ICRS","origin":"SSB",
 "lattice":{"center":[-449.97...,-7162.18...,-3967.45...],"step":1.0},"order":"morton","posBytes":8172,
 "attrs":[{"name":"cls","enc":"rle-u16","bytes":4},{"name":"abs_g","enc":"u8","bytes":1500},
          {"name":"bp_rp","enc":"u8","bytes":1500},{"name":"comp","enc":"u8","bytes":1500}],
 "simulated":true,"source":"...","license":"CC0-1.0","credit_ids":["simulated"],"build":"u-...",
 "selection":"...","model":"...","completeness":"...","components":["thin_disc",...,"globular_cluster"],"seed":23,
 "healpix_order":1,"region":null,
 "attr_scales":{"abs_g":{"min":-10.0,"max":15.0,"max_bin":255},"bp_rp":{"min":-0.5,"max":4.5,"max_bin":254,"missing":255}}}
```
andromeda_* add `"depth":"modelled","depth_model":"<disc model, i, PA, near side, sources>",
"band":"hst_acs_f814w_vega","colour_system":"hst_acs_f475w_minus_f814w_vega"`; andromeda_stars has
`depth_pc`; milkyway_stars/andromeda_stars have `selection` only (no model/components/seed/completeness).

meta.json entries (two extra fields on these layers only):
```
{"id":"milkyway_sim_t0","path":"milkyway_sim_t0.upc","format":"upc1","layer":"milkyway_sim","tier":0,
 "fraction":null,"count":1500,"unit":"pc","origin":"SSB","simulated":true,"bytes":13808,"sha256":"...",
 "license":"CC0-1.0","credit_ids":["simulated"],"decoded_sha256":"...","healpix_order":1,"region":null}
{"id":"milkyway_sim_t1_r01", ... "tier":1, ... "healpix_order":1,"region":1}
```
accuracy (fixture wording): andromeda_stars "Real stars at their measured places on the sky; how far each
lies in front of or behind the disc is modelled."

### What the engine must change to read them (js/universe, not mine; patch tested, NOT committed)
scratchpad/stage1/galaxy/engine-patch.diff (3 lines + 1 constant). With it, check_build.mjs passes on
the galaxy fixture and readMeta accepts it:
1. js/universe/upc.js CLS_SOURCES[10] = 'phat' (else parseUPC throws "source 10 is unassigned").
2. js/universe/data.js checkFile: simulated must equal "layer in {web_fill, milkyway_sim, andromeda_sim}"
   (today only web_fill may be simulated, so readMeta rejects the whole build).
3. data.js checkFile: a file is (layer, tier, region), not (layer, tier).
4. Not in the patch (design is the journey engineer's): planFiles/tiersOf stop at the first region of
   tier 1 (it expects one file per tier). Region-aware loading (regions near the eye) is needed.

## Status per item
1. Contract + fixture: DONE, pushed 471aca4.
2-5. Builder written (builders/galaxy.py + galaxy_mw/m31/params/sim.py), offline end-to-end run on canned
   rows passes (scratchpad/stage1/galaxy/offline_run.py). Committed locally 7ff0850, d450f0c.
   PM: pushes held (first to 08:50, then "until I tell you it is lifted"; release v124).
   NEXT once lifted: git pull --rebase origin claude/universe-map-v119; git push origin HEAD:claude/universe-map-v119;
   bash scratchpad/stage1/galaxy/dispatch.sh tools/universe/builders/galaxy.py --sample   (read log to the end)
   bash scratchpad/stage1/galaxy/dispatch.sh tools/universe/builders/galaxy.py "" true  (full, artifact kept)
   Local checks at d450f0c: python tests 20 OK + builder tests 2 OK; unit.mjs 122/1 (known shell-lock); eslint clean.
   Full-size estimate offline: milkyway_sim 2M points -> 1.99M kept, 13.9 MB, tier 0 125 KB.
6. Validation: per-file rules + check_galaxy_frames (GC direction/distance, disc plane & flattening,
   100 pc hole, M31 distance/PA, budget); unit tests show each wrong frame caught. DONE (local).
7. Wiring: universe-dev.yml / universe-build.yml descriptions name galaxy.py; no script list exists in
   either workflow (any tools/universe script runs); requirements: numpy+astropy via requirements-nearby.

## Sources (probe runs 47291251978, 47292688610)
- Gaia DR3 IRSA: one patch of 48 (parallax<10, poe>10, ruwe<1.4): G<10 9,644; G<11 24,200; G<12 51,913.
- PHAT: Data Lab phat_v2.phot_mod (117,335,533 rows, Williams 2014 columns incl. f814w_gst, inside_brick);
  COUNT f814w<20 32,316; <21 464,772; <22 3,307,797. VizieR (CDS) timed out; SIMBAD 404 page. MAST
  HLSP page reachable (DOI 10.17909/T91S30). Licence: MAST HLSP, public with citation (stated in header).
- arXiv: 429 "Rate exceeded" (once; not asked again). Semantic Scholar: 429 (once; not asked again).
  => no paper text could be checked. Numbers used come from checked sources only:
  astropy 8.0.3 Galactocentric v4.0 (refs in the package), galpy 1.10.2 McMillan17.py (sha256
  3a28fce9e04da6ed3cf408a580185e3e16f21e1d891c8f7a647a40705d17a9bb), RC3 row NGC 224 from HEASARC
  (PA 35.0, log R25 0.49, log D25 3.28), LVDB M31 from the published localvolume.json (RA 10.683917,
  Dec 41.265667, 776.25 kpc, Savino 2022).

## Decisions
- Region-tiered layers: tier 0 one all-sky file; tiers >= 1 one file per non-empty HEALPix NESTED pixel
  (MW order 1, M31 order 6), region of the quantised position. meta entries carry healpix_order, region.
- abs_g scale -10..15 for the Milky Way layers (contract said "the stars_near scales" -5..20): distant
  giants are brighter than -5. Small contract change, in FORMATS 2a.
- Simulated points are kind 4 star, source 15 (not kind 6 model particle): each is one plausible star.
- New foundation files: tools/universe/healpix.py (numpy HEALPix, exact vs healpy at orders 0-13),
  tools/universe/regions.py, tools/universe/make_fixture_galaxy.py; one STAGES line in build.py
  (fixture_galaxy); meta.py region rules; upc.py SOURCES[10] = 'phat'.

## Evidence log
- python -m unittest discover -s tools/universe/tests: 17 OK (3.12 and 3.13); galaxy fixture
  regenerates byte for byte (test_galaxy.py); validate OK on both fixtures; check_build.mjs OK on the
  main fixture; on the galaxy fixture only "source 10 is unassigned" (10 files) until the engine patch.
- node tests/unit.mjs: 120 passed, 1 failed = the known "shell code never changes under an unchanged
  VERSION" (pre-existing on galaxy-base; no shell file touched). eslint clean.

## Decisions (builder)
- Split of the ~1M real stars: Milky Way 800,000, Andromeda 200,000.
- MW model = McMillan 2017 stellar discs + axisymmetric bulge (checked in galpy source). Bar, spiral arms,
  stellar halo NOT drawn (their numbers could not be checked: arXiv refused). Stated in header `model`.
- MW frame = astropy Galactocentric v4.0 (R0 8.122 kpc; the map's marker says 8.2: 1% apart).
- M31 inclination = arccos(RC3 axis ratio) = 71.1 deg (thin disc), PA 35.0 (RC3). Near side NW: NOT
  checked against a source (no paper readable); stated as a convention in depth_model. Owner/PM to confirm.
- M31 sim = PHAT's measured ring densities, filled where PHAT did not look (no external numbers).
- Sim stars borrow brightness/colour from real stars (bootstrap); thick disc/bulge only from BP-RP > 1.
- Credit 'simulated' given generic wording ("drawn from a model where nothing has been measured. Not
  real objects.") because it is shared with web_fill; gather takes credits in layer order, so with the
  galaxy layers in a build this wording replaces the fill's "Not real galaxies" one. Needs PM ok.
  Model citations in a new credit 'galaxy_models'.

## Open points / Deferred
- The shared credit 'simulated' says "Not real galaxies" (the fill's wording); the star sims need wording
  that fits stars. To settle when wiring into gather (step 7).
- milkyway_model (old single-file model layer) left in contract and fixture untouched.
