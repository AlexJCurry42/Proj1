# Status (manager updates on every merge; max 40 lines)

Updated: 4 December 2026, evening. Development: `claude/universe-map-v119` (**v131**). Live: **v124** (`8c217a5`).

## Now
- Live v124 still has the governor fault behind `?universe=1`. Second live check 47343610143 passed, both engines.
- v125 candidate `8525100` (v124 + governor fix + star-data check): "All checks passed" GREEN (run 47346606376).
  Needs the owner's word to push live; then the live check; then branch protection (NOT on yet).
- Development v131 adds: view hand-over ("Observed sky from Earth"), asteroid belt, idle loop D7, seven-rung
  scale ladder, 400 ms sky/map dissolve, 8-bit exposure fix. Each proven locally on Chromium and WebKit.
- CI on development is NOT reliably green: WebKit sky scenarios fail one at a time on the runners:
  "rail: a CDS outage" (DESI LS never announced) on `9c4bccb` and `e224172`; "flight: continuous arc" (survey
  settled on 2MASS) and "navigation: Back and Forward" (M31 landed timed out) on `b63d6b1`. `8434d06` and
  `be72053` were green. Renderer-crash retries in the same shards. v131 tip not yet read. NEXT: one engineer.

## Data builds on the runners
- Web + fill run 47354886068 PASSED every gate (clumpiness 400-550 Mpc 0.940): build `u-20261204-6fb9294`,
  20 files, 138.5 MB; web 8 files 89.5 MB; phone first open 12.17 MB in 11 files (web tier 0: 5.78 MB, of
  which fill 4.68 MB). Publish run (publish=true) dispatched at hand-over: read it, then pictures for the owner.
- Star data run 47345887322: Milky Way part passed its checks with the archive's `parallax_over_error`
  (1488 s); then Andromeda's PHAT fetch from datalab.noirlab.edu timed out 3 times (server; respected).
  NEXT: re-dispatch universe-dev.yml script=tools/universe/builders/galaxy.py keep_output=true; then publish.

## Next items, in order (one or two engineers at a time; briefs as in this chat)
1. Owner's word -> live = `8525100` -> live check -> required check "All checks passed" on live.
2. WebKit CI flakes above (tests/browser/run.mjs sky scenarios; runner starvation or product?).
3. Read the publish run; re-run galaxy.py; publish stars (also stars_near, stars_bright, localvolume, globes).
4. Tap an object -> fly -> card with "see it in the sky" (decision 17); "Dive to Earth" / "Land".
5. Full lift-off flight (2.5 s from 100 m, over-pull, pinch to land): needs View fovDeg, eye to 10 m,
   js/viewstate.js, js/app.js, a skylink module. Region streaming for the galaxy models (JOURNEY.md line 43).
6. Small: legend hides the ladder at <=580 px; legend/readout overlap at 320x640; map chrome does not fade in
   the dissolve; WebKit half-float metering reads ~10% low; resize/rotation redraw has no browser test;
   viewer's own idle loop (aladin.js third patch, medium-high risk); fill L3/L4 fade keeps the variance loss.
7. Public switch-on (needs way home, real stars, ladder: ladder done); spec phases 2 to 8.

## Waiting on the owner
- Word to push live (v125). Looks: belt, ladder, dissolve pictures sent 4 Dec (all on development only).
- Delete branch `data-refresh/47274451659-1`; Pages source = GitHub Actions; steer the map's look (pictures of
  4 Dec); iPhone checks; `main`: keep or delete.

## Backlog
- 35 extra items: `docs/handoff/ADDITIONAL-ITEMS.txt` (29, 6, 20 done). Private iPhone preview proposal.
- Dependabot PR #2 (download-artifact 8.0.2): re-test and merge. Viewer crash from memory pressure: no reload prompt.
