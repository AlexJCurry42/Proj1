# Status (manager updates on every merge; max 40 lines)

Updated: 4 December 2026, late night. Development: `claude/universe-map-v119` (**v134**). Live: **v134** (`2af8646`).

## Now
- Live is v134 (`2af8646`), pushed on the owner's word with "All checks passed" green on that commit. Live check
  on the deployed v134: NOT YET RUN (dispatch live-check.yml). Branch protection: session refused; owner clicks.
- v134 = v125 + view hand-over, asteroid belt, idle loop D7, seven-rung scale ladder, 400 ms sky/map dissolve,
  8-bit exposure fix, tap -> fly -> card, "Dive to Earth"/"Land". Owner approved the looks (4 Dec).
- Engineers out: (1) map-scenario flakes (branch eng/mapflakes, commit 43919a4, final browser runs) -> v135;
  (2) Milky-Way-only star build (branch eng/mwonly): galaxy.py skip flag so stars publish without Andromeda.
- Open flake: the sky engine's WebAssembly core traps on WebKit runners ("Out of bounds memory access …
  webclient_update", then "recursive use of an object"): fails flight, navigation, star bloom at random.
  Owner chose: INVESTIGATE FIRST (one engineer item), then decide on a retry.

## Data builds on the runners
- Web + fill PUBLISHED: build `u-20261204-6fb9294` (`2addc1f`), 20 files, 138.5 MB; every gate passed; phone
  first open 12.17 MB in 11 files.
- Star data runs 47345887322 and 47403799986: Milky Way passed every check both times (800,000 stars, archive
  `parallax_over_error` > 10); Andromeda's PHAT fetch from datalab.noirlab.edu timed out 3 times each (server;
  respected). Owner chose: publish Milky Way only; Andromeda to the backlog.

## Next items, in order (owner's choice 4 Dec; two engineers at a time)
1. Merge map-scenario flakes as v135; green on the exact commit; ask the owner before live.
2. Merge Milky-Way-only; dispatch the build; publish stars (also stars_near, stars_bright, localvolume, globes).
3. Investigate the WebKit sky-engine crash. Governor scenario on WebKit "Spread syntax … null": small item.
4. Card extras (measured-by, size, Fly here; picking of unnamed points; sky -> card link).
5. Full lift-off flight (2.5 s from 100 m, over-pull, pinch to land): needs View fovDeg, eye to 10 m,
   js/viewstate.js, js/app.js, a skylink module.
6. Region streaming for the galaxy models (JOURNEY.md line 43).
7. Small: legend hides the ladder at <=580 px; legend/readout overlap at 320x640; map chrome does not fade in
   the dissolve; WebKit half-float metering ~10% low; resize/rotation redraw test; viewer's own idle loop
   (aladin.js); fill L3/L4 fade; ENGINE-CONTRACTS showView doc. Then public switch-on; spec phases 2 to 8.

## Waiting on the owner
- Clicks (steps given in chat 4 Dec): require "All checks passed" on live; Pages source = GitHub Actions;
  delete branch `data-refresh/47274451659-1`. iPhone checks. `main`: owner says keep as is.
- Backlog: `docs/handoff/ADDITIONAL-ITEMS.txt` (29, 6, 20 done); Andromeda stars; Dependabot PR #2; no reload prompt after a viewer crash.
