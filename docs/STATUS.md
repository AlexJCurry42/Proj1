# Status (manager updates on every merge; max 40 lines)

Updated: 4 December 2026, night. Development: `claude/universe-map-v119` (**v134**). Live: **v125** (`8525100`).

## Now
- Live is v125 (`8525100`, governor fix; pushed on the owner's word, green on "All checks passed"). Live check
  47408819744 on the deployed v125: PASSED. Branch protection: the session's access is refused; owner clicks.
- Development v134 adds: view hand-over ("Observed sky from Earth"), asteroid belt, idle loop D7, seven-rung
  scale ladder, 400 ms sky/map dissolve, 8-bit exposure fix, tap -> fly -> card, "Dive to Earth"/"Land". Each proven locally on Chromium and WebKit.
- CI flakes: "rail: a CDS outage" FIXED in v133 (watchdog rescue raced a slow boot; product + test). Open:
  (a) the sky engine's WebAssembly core traps on WebKit runners ("Out of bounds memory access … webclient_update",
  then "recursive use of an object"): fails flight, navigation, star bloom; CRASH_RE in run.mjs does not match
  it (owner: retry it or treat as a product crash?). (b) run 47368649030: "Sky | Universe switch hands the
  subject over" read "3D map" on both engines; "boot cover" lingered; WebKit "8-bit fallback" and "asteroid belt"
  got a null light buffer. (b) needs an engineer.

## Data builds on the runners
- Web + fill PUBLISHED: build `u-20261204-6fb9294` (`2addc1f`), 20 files, 138.5 MB; every gate passed; phone
  first open 12.17 MB in 11 files. "All checks passed" green on `2addc1f` (v131 + data).
- Star data run 47345887322: Milky Way part passed its checks with the archive's `parallax_over_error`
  (1488 s); then Andromeda's PHAT fetch from datalab.noirlab.edu timed out 3 times (server; respected).
  NEXT: re-dispatch universe-dev.yml script=tools/universe/builders/galaxy.py keep_output=true; then publish.

## Next items, in order (one or two engineers at a time; briefs as in this chat)
1. (Owner) required check "All checks passed" on live. Governor scenario on WebKit: "Spread syntax … null" seen
   twice (debug snapshot reads a GPU value after a lost context): small item. ENGINE-CONTRACTS showView now dives.
2. CI flakes (b) above: the new map scenarios under load.
3. Read the publish run; re-run galaxy.py; publish stars (also stars_near, stars_bright, localvolume, globes).
4. Card extras (measured-by, size, Fly here; picking of unnamed points; sky -> card link); "Dive to Earth" / "Land".
5. Full lift-off flight (2.5 s from 100 m, over-pull, pinch to land): needs View fovDeg, eye to 10 m,
   js/viewstate.js, js/app.js, a skylink module. Region streaming for the galaxy models (JOURNEY.md line 43).
6. Small: legend hides the ladder at <=580 px; legend/readout overlap at 320x640; map chrome does not fade in
   the dissolve; WebKit half-float metering reads ~10% low; resize/rotation redraw has no browser test;
   viewer's own idle loop (aladin.js third patch, medium-high risk); fill L3/L4 fade keeps the variance loss.
7. Public switch-on (needs way home, real stars, ladder: ladder done); spec phases 2 to 8.

## Waiting on the owner
- Looks: belt, ladder, dissolve, card pictures sent 4 Dec (all on development only).
- Delete branch `data-refresh/47274451659-1`; Pages source = GitHub Actions; iPhone checks; `main`: keep or delete.
- Backlog: `docs/handoff/ADDITIONAL-ITEMS.txt` (29, 6, 20 done); iPhone preview; Dependabot PR #2; no reload prompt after a viewer crash.
