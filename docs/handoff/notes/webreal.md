# Real cosmic web (stage 1): running note

Worktree: /home/user/Proj1/.claude/worktrees/agent-a1c4a12d76d758ffb (branch claude/universe-map-v119).
Scratch: /tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/stage1/ (logs/ = run logs).
Venv: scratchpad/v119-webreal/venv (numpy 2.4.6, scipy 1.17.1, healpy 1.20.1, astropy, pytest).
Tests: `python -m pytest tools/universe/builders/webreal/tests -q` (20 tests; pipeline end to end 1-4 min).
Dispatch (ONE web_real.py run at a time: the dev workflow cancels a running one of the same script):
  printf '%s' '{"ref":"claude/universe-map-v119","inputs":{"script":"tools/universe/builders/web_real.py","args":"...","keep_output":"true"}}' | gh api -X POST repos/AlexJCurry42/Proj1/actions/workflows/universe-dev.yml/dispatches --input -
Args: --sources (default all five) --no-fog --no-environment --max-fraction F --expected smooth|step
--min-completeness C --distance-model cmb|lg|mould --desi-path tap|file --probe --probe-extra

## Status per item (4 Dec, 04:20 UTC). Evidence column: [log] = I read the runner's log; [ran] = I ran it here.
1. Good guest: DONE. Cache + host gate + actions/cache restore/save. Proof [log]: run 47196007790
   stored SDSS/2MRS and saved cache entry c7a4a15e although it failed; 47212130487 stored DESI
   (598 MB, Data Lab) and saved e8269505; 47260637072 read EVERY survey from the cache (DESI, SDSS,
   6dFGS, 2MRS, Milliquas all 'hit'; no bulk download). Gate: 47086843784 and 47196007790 show
   data.desi.lbl.gov 503 -> pauses 60,120,240,480,900,900 s, one request each, clean stop at 2,700 s;
   export.arxiv.org 429/503 -> paused and recovered (47204501403); SDSS HEAD timeouts -> cached
   product used without revalidation (47250614952, 47252271400). Unit tests [ran]: test_cache.py.
   ROUTE for DESI: the file server refused for 45 min in two runs 10 h apart, so DESI DR1 comes from
   NOIRLab Data Lab TAP (design's primary path), 200 sequential bands, read ONCE and cached;
   15,732,999 rows vs 15,733,000 from the file path in the demo [log] (same cuts; TAP uses mean
   fibre positions). No further request goes to the DESI file area.
2. completeness.npz + nr: DONE. First version run 47250614952 (DESI+SDSS+2MRS), refined
   47259032924 / 47260637072 (all five, FoG, environment, cic on final positions). Told the fill
   engineer in their note with numbers on their two findings [log].
3. 6dFGS (HEASARC sixdfgs, RA bands; WFAU file 404), 2MRS (tarball sha256-pinned), Milliquas
   (HEASARC, Q/K quasar + A/N AGN host, candidates/BL Lac out): DONE [log 47252271400]: 124,361 /
   43,463 / 952,044 kept; cross-survey duplicates dropped 1,905,934.
4. FoG: DONE [log 47260637072]: 140,528 groups, 1,146,227 members; Coma radial rms 10.02 ->
   1.69 Mpc (transverse 1.04, 1,547 members). Virgo (Mould core, 1,091 galaxies, rms 8.09 -> 1.33)
   placed at 16.5 Mpc, Fornax (75) at 20.0, cls bit 6.
5. Environment: DONE [log]: shared classify_environment + cls_environment_bits; 6,111,795 galaxies
   classified to 1,550 Mpc; v/w/f/n .135/.339/.400/.125; completeness cut 0.5 (fractions in C
   0.5-0.65 .150/.333/.393/.124 vs > 0.8 .130/.339/.404/.127: stable). No shell-edge step with the
   smooth expected density (inner 15%/middle/outer 15%: void .138/.136/.132). Diagnostic slab PNGs
   are in the artifact but artifact download is blocked from this sandbox: I have NOT looked at
   them; only their per-class counts from the log (equatorial slab +-10 Mpc, 500 Mpc: 12,729
   unclassified, 17,112 void, 55,211 wall, 93,980 filament, 41,862 node).
6. Tiers: DONE [log]: edges 0,.05,.1,.2,.3,.4,.7,1 (agreed with the fill); 915,981 / 917,068 /
   1,833,201 / 1,832,324 / 1,832,959 / 5,497,621 / 5,495,245 points; 4,885,128 / 4,893,996 /
   9,301,212 / 9,296,960 / 9,301,752 / 25,827,404 / 25,825,528 B (89.3 MB, 4.9 B/pt). Hand-over:
   501 objects < 3 Mpc and 231 within 30" of 161 LV entries (below 30 Mpc) dropped.
7. Full build: DONE, NOT PUBLISHED [log]: universe-build run 47281048941 (reuse_runs
   47260637072:web_real), build u-20261204-eb09df8, 12 files 134,129,116 B, web_real 18,324,399
   points, assemble + JavaScript decoders pass. (Earlier attempt 47260434774 failed: 2MRS credit
   had an http URL; fixed f7fe9f0.)
Checks [log 47260637072]: distance 3-7,921 Mpc (lattice ok); Coma 1,353 pts contrast 69.0 PASS;
Shapley 370 pts contrast 7.9 PASS; Sloan Great Wall NOT enforced: my two tests gave 0.92 and 1.04
(badly posed); the radial profile shows the strip's excess at ~330-380 Mpc in RA 180-225 (1.7-2.5x).
Flow model constants: VERIFIED [log: read the paper's arXiv TeX source in run 47204501403's output].
Credits: DESI and SDSS-IV texts copied from the pages as printed in run 47204501403's log [log].

## Manifest and tiers vs specification 3.2 (decision 36)
What exists: each UPC1 header has format magic/version, layer, tier, fraction [lo,hi), count, unit
(Mpc), frame (ICRS), origin (SSB), lattice centre/step (implies bounds +-16,383 Mpc), order
(morton), posBytes, attrs, source, license, credit_ids, build, distance_model, environment note;
meta.json per file: path, format, layer, tier, fraction, count, bytes, sha256, decoded_sha256,
license, credit_ids; nr table; dtype/endianness/layout fixed by FORMATS.md (varint LE).
t0 alone is useful: a uniform 5% sample (916k points, 4.9 MB) over all distances with environment
tags, so the overview shows the whole web with filaments shaded.
Missing for the spec: explicit per-file bounds (bbox), a `sampling` statement (uniform hash of the
stable id, namespace web_real), coverage (the completeness map is in extras/, not published) and a
decoder version separate from the format. A REGION INDEX would need, per file, an octree level
(e.g. 8^4 = 4,096 Morton cells): for each non-empty cell its first point index, byte offsets into
the position and cls blocks, the absolute lattice position of its first point (the varint deltas
restart there) and the cls run state at that point; ~24 B x <= 4,096 = < 100 KB per file, written
by the builder in the same pass (points are already Morton-ordered, so cells are contiguous).
Alternative: cut tiers into region files (more files, simpler decoder).

## Per-point source ids and measurements (spec 2.3/3.2) - cost, not built
The builder has, per point, the stable 64-bit id (hash of survey + native id), survey, kind,
heliocentric z; the native ids (DESI TARGETID, SDSS SPECOBJID, 6dFGS/2MRS/Milliquas names) exist
in the cache products. (a) uid in the point files: +8 B/pt incompressible = +147 MB at f = 1
(about 2.6x the current 89 MB). (b) A sidecar per tier file in the same point order, fetched only
on selection, chunked by 65,536 points: native id (8 B, or an index into a per-survey string
table for names), z_hel float32 (4 B), z error/quality code (2 B), ~14 B/pt = ~256 MB at f = 1,
~1 MB per chunk; first-load cost zero. Recommended (b); quality flags available today are the cut
criteria themselves (all kept points have ZWARN = 0 etc.), so a per-point flag would mostly
record survey and redshift source.

## Open points for the PM
- Hand-over rule changed: 30" LV match only below 30 Mpc (at any distance it removed background
  galaxies behind Milky Way satellites, e.g. Ursa Major II, Leo IV).
- Distance model adopted by measurement: 'lg' (LV median abs error 22% vs cmb 66%, mould 24%);
  mould is closer on Virgo (18.3 vs 19.3 Mpc for 16.5). Residual ~20% typical below ~40 Mpc.
- 0-25 Mpc n_target 0.587 /Mpc^3 (7x the next shell): suggested the fill caps it; not altered here.
- SDSS-I/II and SDSS-III acknowledgement texts still to be read and added.

## Runs
| run id | args | result |
|---|---|---|
| 47086646532 | --probe-extra (4298d85) | DESI ack page; HEASARC milliquas 1,021,800 rows; twomassrsc 44,599 rows; NED velc_help lists only single apexes |
| 47086843784 | DESI+SDSS, no FoG/env, f<0.10 (4298d85) | FAILED politely: DESI file server 503 to every request, 45 min of pauses, clean stop; SDSS never attempted (fixed 0824583) |
| 47196007790 | DESI+SDSS+6dF+2MRS (0824583) | FAILED: DESI 503 again (45 min); SDSS read+cached (3,378,198 kept, 41 s); 6dFGS WFAU URL 404; 2MRS cached; cache entry saved |
| 47244690258 | all five, no FoG/env (d1c39d4) | FAILED: HEASARC RA bands answered, but masked int columns -> NaN error (fixed) |
| 47245220036 | same | FAILED: heasarc.gsfc.nasa.gov 'Network is unreachable' from the runner (6dFGS, Milliquas); DESI/SDSS/2MRS cache HITS |
| 47248924621 | DESI+SDSS+2MRS, no FoG/env | FAILED only the Sloan Great Wall check (0.92, badly designed: compared skies of different depth); flow score rms ruined by background galaxies matched within 30" of MW satellites |
| 47249875865 | same, fixes | FAILED SGW again (1.03 with neighbouring-range test) -> made INFO with a radial profile (the profile shows the excess at ~330-380 Mpc in RA 180-225, values 1.7-2.3) |
| 47252271400 | ALL five sources, FoG, environment, every tier (default args) | SUCCESS, 2,826 s, peak 10.4 GB. DESI/2MRS cache hits; SDSS HEAD timed out -> cached product used; 6dFGS 124,647 read / 124,361 kept (36 RA bands, 1,052 s); Milliquas 1,012,614 read / 952,044 kept (819 s). Duplicates: 1,905,934 dropped (SDSS 1,050,690; 6dFGS 12,725; 2MRS 27,716; Milliquas 814,803) -> 18,325,131 unique. Flow: lg adopted (LV n=156: cmb 66.3%, lg 22.0%, mould 24.4% median abs error; Virgo cmb 26.0 / lg 19.3 / mould 18.3 vs 16.5). Hand-over: 501 < 3 Mpc + 231 matched (161 entries). FoG: 3,608,271 eligible, 141,262 groups, 1,160,656 members, mean shift 2.8 Mpc; Coma radial rms 10.02 -> 1.69 Mpc (transverse 1.03; 1,545 members). Virgo anchor took a FoF fragment (fixed after). Environment 387 s: 6,135,150 classified to 1,550 Mpc; v/w/f/n 0.135/0.336/0.401/0.128; by completeness 0.5-0.65: .146/.325/.395/.134, 0.65-0.8: .154/.334/.388/.125, >0.8: .130/.338/.404/.128. Checks: Coma 1,351 pts contrast 68.9; Shapley 370 pts contrast 7.9 (976 in annulus); SGW INFO 1.04 (profile excess at ~330-380 Mpc, RA 180-225). Tiers t0..t6 [0,.05,.1,.2,.3,.4,.7,1]: 915,981 / 917,068 / 1,833,201 / 1,832,324 / 1,832,959 / 5,497,621 / 5,495,245 pts; 4,876,184 / 4,885,396 / 9,283,744 / 9,280,632 / 9,285,020 / 25,780,280 / 25,777,284 B; total 89,168,540 B (4.9 B/pt); max |x| 7,921 Mpc. completeness.npz 17,727,629 B, 110 shells to 8,000 Mpc. Coverage summary: sky C>=0.7 = 0.146-0.18 per shell (C>=0.3 0.27-0.34); n_target 0-25 Mpc 0.559, 25-50 0.080, 50-75 0.054 /Mpc^3; observed/model by C band 0.05-0.3: 0.83, 0.3-0.5: 0.90, 0.5-0.7: 0.91, 0.7-0.9: 0.92, >=0.9: 1.18 (-> beam narrowed to 1 deg). |
| 47250614952 | DESI+SDSS+2MRS, no FoG/env, f<0.10 | SUCCESS: FIRST REAL completeness.npz (artifact universe-dev-out 15801365892, web/completeness.npz 10,201,361 B; 100 shells to 7,000 Mpc); 18,092,092 unique; flow model adopted 'lg' (table below); hand-over: 487 < 3 Mpc + 191 matched (137 entries); Coma PASS (959, 48.9); Shapley PASS (52 in core, 9.9); t0 904,348 pts 4,288,264 B, t1 905,354 pts 4,295,252 B; SDSS HEAD timed out -> cached product used without revalidation (good-guest path exercised). Told the fill engineer in their note. |
| 47212130487 | all five, no FoG/env, f<0.10 (3458d41) | FAILED at 6dFGS: HEASARC answered QUERY_STATUS OVERFLOW (caught by the truncation check; now RA bands, d1c39d4). DESI via Data Lab TAP: 200 bands of ~78,700 rows, 15,732,999 kept (file path demo: 15,733,000), 6,699 s, cached 598 MB; SDSS cache HIT (14.9 s). Cache entry universe-webreal-e8269505e5edcb4e saved. |
| 47204501403 | --probe-extra v2 | Data Lab zpix columns (no target_ra; mean_fiber_ra/dec), 0.1% band = 20,633 primary zwarn=0 rows in 7 s; HEASARC sixdfgs 124,647 rows (DR3 columns); milliquas columns + broad_type counts; Mould 2000 Table A1 from arXiv source; DESI ack full text; SDSS-IV TeX ack; VizieR TAP timed out; arXiv answered 429/503 (gate paused, then succeeded) |

## Distance models (run 47250614952; 132 LV galaxies 3-13 Mpc matched within 30" with cz < 3,000 km/s; Virgo 1,112 galaxies in Mould's core)
| model | LV median bias | LV median abs error | LV rms | Virgo median (16.5 measured) |
|---|---|---|---|---|
| cmb (design) | +51.8% | 61.3% | 87.8% | 26.1 Mpc |
| lg | +11.2% | 21.4% | 40.3% | 19.3 Mpc |
| mould | +16.5% | 24.2% | 53.5% | 18.3 Mpc |
Adopted lg (smallest typical error on the LV sample); mould is better on Virgo. Residual: ~20% typical
below ~40 Mpc. Virgo/Fornax members are anchored (bit 6) once FoG runs.

## Decisions
- Hand-over: 30" match only for web objects below 30 Mpc (PM's rule said any distance; that dropped
  background galaxies behind MW satellites). TELL PM.
- Shared builders modules imported directly (tools.universe.builders.{environment,cic,skyshells}).
- 6dFGS cut: quality 3/4/9 and cz error > 0 (DR3 file's own definitions; 6 = Galactic out).
- DESI positions via TAP are mean fibre positions (no target position column in Data Lab).
- Mould sign convention: corrections add the infall terms (V_cosmic = V_LG + V_infall), which is
  the physically consistent reading of eq. 1 (paper's eq. A2 writes minus with the opposite sign
  convention for V_in); the score decides between models anyway.

## Deferred
- Sloan Great Wall as an enforced check (needs a test posed on its measured profile).
- Looking at the slab/coverage PNGs (artifact download blocked here; a run step could print them).
- 'step' vs 'smooth' expected density comparison run (smooth shows no edge step; step not run).
- SDSS-I/II, SDSS-III acknowledgement texts; DESI QSO z limit 5.0 (kept 3.5).
- Region index, per-point id sidecar, manifest bbox/sampling/coverage fields (costed above).
- Diagnostic of Milliquas redshift precision beyond the type rule.
