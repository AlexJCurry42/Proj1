# Stage 1: SIMULATED FILL (running note)

Worktree: /home/user/Proj1/.claude/worktrees/agent-a2996777e3e50a7dd (merged v119-demo-base 21c4b5a)
Venv: /tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/v119-fill/venv (py3.11, numpy 2.4.6, scipy 1.17.1, healpy 1.20.1, camb 2.0.5)
Scratch: /tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/stage1/fill/

## Status
1-6 all DONE on the stand-in (runner 47208503555). Waiting only for the real completeness.npz.

## Code (pushed: 2a16ee4 builder, 4f41523 cap/memory/env grid)
tools/universe/builders/: fill.py (CLI + stage build(ctx)), fill_sim.py (P(k), growth, 2LPT, levels,
bias field, power check), fill_target.py (interchange load/synthetic/stand-in, n_t(r), mask),
fill_sample.py (alpha calibration, deterministic sampling), fill_tags.py (kinds, environment),
fill_output.py (tiers, manifest-fill.json), fill_validate.py (gates, hand-over, slab PNG), fill_pk.py;
curated/fill_linear_pk.txt; tests/test_fill.py (14 tests, 17 s). cic.py: + assign_cells/statistic.

## Findings
- Prototype docs/universe/work/lpt_fill.py has the 2LPT term with the wrong sign (psi2 = +i k S/k^2;
  correct -i k S/k^2). Skewness S3 at z=0 (96^3, 1000 Mpc): 2LPT 3.43, Zel'dovich 2.59, prototype sign 1.76.
  test_second_order_term_raises_skewness fails with the prototype sign.
- Design's 3 levels cannot supply the f=1 target density 1,700-4,500 Mpc (L3 28.6 Mpc cells = 4.3e-5
  particles/Mpc^3 vs n_t 1.6e-4..4e-4): added L3 10,000 Mpc 768^3 (1,700-4,900), old L3 becomes L4.
- Demo stand-in completeness: C >= 0.7 in only ~15% of the sky (DR1 coverage uneven); the fill is
  partial (1 - C/0.7) over most DESI sky, total stays 0.7-1.0 n_t.
- Stand-in n_target of 0-25 Mpc shell = 0.395/Mpc^3 (small-number shell): L1 cannot reach it (cap).

## Local full-scale run 1 (b54312f, stand-in from demo, f_max 0.10)
Levels: L1 512^3 176 s 4.0 GB; L2 768^3 677 s 12.5 GB; L3 646 s 12.6 GB; L4 624 s 12.9 GB.
alpha fits (fill sigma2 vs real): L1 100-200 0.230 (1.927/1.921), 200-350 0.270 (1.795/1.786),
350-500 0.324 (1.357/1.359); L2 350-500 0.402, 500-750 0.402 (0.912/0.911), 750-1000 0.457
(0.678/0.680), 1000-1500 0.629 (0.534/0.535); L3 1500-2500 2.012 (0.501/0.502).
Shipped f<=0.1: L1 466,567; L2 2,186,061; L3 4,665,597; L4 418,500. Cap loss 0 at f_max 0.1.
Crashed in environment: shell 1100-1150 needed 400^3 > max_grid 384 -> raised to 512 (4f41523).
Memory: removed per-slab growth cache (1.8 GB). PM approved sign fix + extra level; near-shell cap
stated in accuracy sentence (capped_shells, > 2% short).

## Runner
- 47196069023 (4f41523): FAILED clumpiness only. Runner levels: L1 116 s 3.53 GB; L2 445 s 10.76 GB;
  L3 445 s 10.83 GB; L4 417 s 11.12 GB; env ~7 min; determinism L1 pass; mask, density, power, honesty pass.
  cic fill/real: 0.991, 0.988, 0.998, 1.003, 1.010, 0.958, 0.815 (1500-2500: L2 part never calibrated
  on that shell, it reaches past L2's box) -> fixed 079c3f9 (truncated shell per level).
- 47202202276 (079c3f9): SUCCESS. All checks pass; fill 7,736,653 pts in 2 tiers 40.6 MB + real 1,806,512;
  assemble 4 files 49,216,880 B; check_build.mjs "ok ... decode in JavaScript to what the pipeline wrote".
  L1 119 s 3.54 GB; L2 442 s 10.75 GB; L3 426 s 10.83 GB; L4 423 s 11.12 GB; fill total 1,937 s.
  Artifact download blocked (blob host not allowed) -> evidence tables now logged.
- 47208503555 (f77822d): SUCCESS, the reference build. All 6 checks pass, assemble + check_build ok.
  L1 153 s 3.54 GB; L2 576 s 10.76; L3 573 s 10.84; L4 548 s 11.12; parent (env + merge) peak 13.64 GB;
  fill 2,538 s. cic fill/real: 0.991 0.988 1.009 0.996 1.020 1.036 1.033 (se 0.013-0.033).
  Density: 87 shells, worst 5.6%. Power evolved/theory L1 0.946 L2 0.943 L3 0.962 L4 1.014.
  Hand-over (real+fill over n_t by C band): 1.00, 0.97, 0.89, 0.82, 0.80, 0.76, 0.71, 0.66 | 0.70, 0.82, 1.15
  (fill matches 1-C/0.7; the dip is real data below the stand-in coverage model in partial pixels).
  Fill env galaxies v/w/f/n ~0.11-0.19/0.28-0.37/0.37-0.45/0.09-0.16; 2.47 M of 7.74 M classified.

## Decisions
- Linear P(k) is a committed curated table (tools/universe/curated/fill_linear_pk.txt, CAMB 2.0.5,
  Planck 2018), so the build needs no CAMB; regenerate with fill_pk.py.

## Deferred
- web_fill stage shim (tools/universe/builders/web_fill.py: `from .fill import build`) is outside my files.
- Real completeness.npz not yet published by real-web (their run 47086843784 hit DESI 503s).
- At f_max 0.40 the fill's [0.2,0.4) tier splits by size (~80 MB); real web must split at the same
  fractions or assemble refuses (needs coordination).

## From the real-web engineer (tier boundaries, proposal for agreement)
Real web will use FIXED tier edges (tools/universe/builders/webreal/outputs.py WEB_TIER_EDGES):
  0, 0.05, 0.10, 0.20, 0.30, 0.40, 0.70, 1.00
i.e. the design's F list with [0.2,0.4) split at 0.30 (your ~81 MB tier -> ~40 MB each) and
[0.4,1.0) split at 0.70 (real only, ~57 MB -> ~28 MB each). Please split the fill at the same
fixed fractions (0, .05, .10, .20, .30, .40) instead of size-derived equal parts, so every fill
boundary is a real boundary whatever the counts. Both writers still refuse any file > 48 MB.
Real completeness.npz: DESI now comes from Data Lab TAP (file server still 503); first run in
progress, artifact name universe-dev-out, run id in scratchpad/stage1/run/webreal.md.

## From the real-web engineer: FIRST REAL completeness.npz (4 Dec, 02:28 UTC)
Run 47250614952 (commit after d1c39d4), artifact `universe-dev-out` (id 15801365892, expires
2026-12-07T02:27Z), file `web/completeness.npz` (10,201,361 B). Sources: DESI DR1 (Data Lab TAP,
15,732,999 rows), SDSS DR17 (3,378,198), 2MRS (43,463); 18,092,092 unique after duplicates.
NOT yet in it: 6dFGS and Milliquas (HEASARC unreachable from the runner tonight), FoG compression,
environment (env_point_fractions NaN, metadata shared_modules_missing ['environment']). 100 shells
to 7,000 Mpc (25 Mpc to 500, 50 to 2,000, 100 beyond); nr = n_target per shell in
manifest-webreal.json. cic: 12 shells 50-2,000 Mpc, cells 10-50 Mpc, sigma2 1.39 ... 0.44.
Distances: Local Group frame below 2,500 km/s blending to CMB by 5,000 (scored best, see my note).
A refined version (6dFGS + Milliquas + FoG + environment) follows; the shell edges stay the same.

## From the real-web engineer: REFINED completeness.npz (4 Dec ~03:35 UTC), use this one
Run 47259032924, artifact universe-dev-out (id 15805948277), web/completeness.npz 17,757,292 B.
All five sources (DESI DR1, SDSS DR17, 6dFGS, 2MRS, Milliquas; 18,325,131 unique), fingers of
God compressed (Coma radial rms 10.0 -> 1.7 Mpc), Virgo/Fornax anchored, environment classified
(env_point_fractions filled; classified to 1,550 Mpc), cic arrays on final positions.
110 shells to 8,000 Mpc (edges as before plus 7,000-8,000 for Milliquas to z = 5).
Coverage beam narrowed to 1 deg (was 2). (A new run with an unchanged product follows only to
fix a credit URL; the npz content is the same code.)
Your two findings, checked against this product (coverage summary in the build log):
1. Real points below the model in partly covered sky: yes, observed / model counts by C band
   (all shells to 2,000 Mpc) = 0.89 (C 0.05-0.3), 0.93 (0.3-0.5), 0.90 (0.5-0.7), 0.91 (0.7-0.9),
   1.16 (>= 0.9). With the old 2-deg beam it was 0.83/0.90/0.91/0.92/1.18. Cause: completeness is
   n_exp / n_target CLIPPED to 1, and n_target is the median of the best pixels, so the densest
   pixels hold ~16% more than n_target and the smoothing moves some of their counts into partial
   pixels. Real is therefore ~10% below C x n_target in partial sky, not 20-35%; the rest of your
   0.66-0.82 came from the stand-in. C >= 0.7 covers 15-18% of the sky per shell (C >= 0.3:
   27-34%): DESI DR1's uneven pass coverage, real, not an artefact.
2. Innermost n_target: 0-25 Mpc 0.587, 25-50 0.080, 50-75 0.055, 75-100 0.039 per Mpc^3. The
   0-25 Mpc value is ~7x the next shell: DESI BGS reaches very faint dwarfs this close, and the
   shell is small. It is what the data say in the best pixels; I suggest you cap the fill's target
   there (e.g. at the 25-50 Mpc value) and say so, rather than me altering n_target.
Environment: no step at shell edges with my smooth expected density (void/wall/filament/node in
the inner 15% / middle 70% / outer 15% of shells: .138/.339/.400/.123, .136/.340/.400/.125,
.132/.337/.404/.127). Real galaxy fractions overall .135/.339/.400/.125 (yours: v .11-.19,
w .28-.37, f .37-.45, n .09-.16): filaments outnumber walls in real data too.
Tier edges: real web now writes 0, .05, .10, .20, .30, .40, .70, 1.0 (7 files, 89.3 MB).
UPDATE: take the npz from run 47260637072 (artifact universe-dev-out id 15807006845, expires
2026-12-07T03:51Z): same code as 47259032924 plus the 2MRS credit fix; identical numbers in its
log. Its web_real layer is in the unpublished full build u-20261204-eb09df8 (universe-build
run 47281048941, reuse_runs 47260637072:web_real), which assembled and passed the JS check
together with the published web_fill tiers.
