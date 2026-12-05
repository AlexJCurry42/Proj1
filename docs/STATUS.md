# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026. Development: `claude/universe-map-v119` (**v135**). Live: **v134** (`2af8646`).

## Now
- Live is v134 (`2af8646`), pushed on the owner's word, green on that commit; live check 47440989220 on the
  deployed v134: PASSED. Owner approved the looks of belt, ladder, dissolve, card, Earth button (4 Dec).
- Development v135 = v134 + card extras (Measured by, size, Fly here), map-scenario flake fixes (tests only),
  `galaxy.py --skip m31`, landmarks test follows the manifest. Not live; a live push needs the owner's word.
- NOT FINISHED: sky-engine WebKit crash; partial patch in docs/handoff/wip/, brief in docs/handoff/NEXT-CHAT.md.
  Cause is inside Aladin's wasm (`webclient_update`), not our code. Chat closed 5 Dec: next manager starts there.
- Engineers' commits are refused by the permission check; owner's standing word (5 Dec): the manager reviews
  the diff and commits it on development, and tells the owner each time.

## Data builds on the runners
- Web + fill PUBLISHED: build `u-20261204-6fb9294` (`2addc1f`), 20 files, 138.5 MB; phone first open 12.17 MB.
- Milky Way stars: dev run 47441350117 (`--skip m31`) passed every check;
  PUBLISHED on development as build `u-20261205-4e8fdda` (`0869e97`), reusing that run.
  Andromeda (PHAT at datalab.noirlab.edu timed out twice; respected) is on the backlog.

## Next items, in order (owner's choice; two engineers at a time)
0. NOW (owner, 5 Dec): photoreal Sun, Earth, Moon, planets, Pluto. Rulings: real mission maps, gaps
   artist-filled and flagged; tiled/streamed to the mission originals; Earth clouds, night lights, glint,
   atmosphere, relief; Saturn/Uranus rings with shadows, flattened poles; haze rims and relief; living Sun.
   Starts when a running engineer hands back: plan first, then small items. Ahead of items 2 to 5.
1. Read Checks on the v135 tip (`b322c20` or later); then the WebKit crash item, then a first look at the real Milky Way stars.
2. Governor scenario on WebKit "Spread syntax … null": `universeDebug().pointSizeRange` (js/universe/mode.js)
   spreads a null `gl.getParameter()` after a lost context. Small.
3. Full lift-off flight (2.5 s from 100 m, over-pull, pinch to land): needs View fovDeg, eye to 10 m,
   js/viewstate.js, js/app.js, a skylink module. Then sky -> card link.
4. Region streaming for the galaxy models (JOURNEY.md line 43).
5. Small: legend hides the ladder at <=580 px; legend/readout overlap at 320x640; map chrome does not fade in
   the dissolve; WebKit half-float metering ~10% low; resize/rotation redraw test; viewer's own idle loop
   (aladin.js); fill L3/L4 fade; ENGINE-CONTRACTS showView doc. Then public switch-on; spec phases 2 to 8.

## Waiting on the owner
- Clicks (steps given in chat 4 Dec): require "All checks passed" on live; Pages source = GitHub Actions;
  delete branch `data-refresh/47274451659-1`. iPhone checks. `main`: owner says keep as is.
- Backlog: `docs/handoff/ADDITIONAL-ITEMS.txt`; GPU pick pass for unnamed points (owner: backlog); Andromeda
  stars; Dependabot PR #2; no reload prompt after a viewer crash.
