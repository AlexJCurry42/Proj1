# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026. Development: `claude/universe-map-v119` (**v137**). Live: **v135** (`06aeb74`), pushed 5 Dec on the owner's word.

## Now
- Live is v135 (`06aeb74`), green on that commit (run 47453456145). OWED: live check after the Pages deploy.
- Development v137 = v136 + IAU body frames and shapes (unverified until the runner check passes); v136 = v135 (card extras, map-scenario flake fixes, `galaxy.py --skip m31`, published Milky Way
  stars `u-20261205-4e8fdda`) + sky-engine WebKit trap handling + `bodytiles.py`. Not live; needs the owner's word.
- WebKit trap (Aladin wasm `webclient_update`): NOT reproduced in 8 local chaos runs; cause unknown, no fix on
  our side. Done instead: suite retries both wordings (CRASH_RE); js/watchdog.js `isEngineTrap` ends on a
  "reload the page" toast; `CHAOS_TILES=1` switch kept for investigation. Owner has not yet seen the toast wording.
- PHOTOREAL BODIES (owner, 5 Dec, "now"): plan, rulings and item list in `docs/handoff/BODIES-PLAN.md`.
  Items 1, 2 merged. Earth 510 tiles 2.8 MB, Moon 2046 tiles 20.2 MB (dev run 47458055840; sheets sent).
  IAU frames VERIFIED against NAIF pck00011 (dev run 47459028844): bodies.js header still says unverified, fix at next merge.
- Milky Way first look done (pictures sent). Owner: fix the Milky Way view now (second slot): glow off the
  disc line, only tier 0 (35k of 2.8M stars) ever loaded, disc geometry.
- Engineers' commits are refused by the permission check; owner's standing word: the manager reviews the diff
  and commits it on development, and tells the owner each time. Engineer worktrees start on an OLD commit:
  every brief must begin with a checkout of origin/claude/universe-map-v119.

## Data builds on the runners
- Web + fill PUBLISHED: `u-20261204-6fb9294`. Milky Way stars PUBLISHED on development: `u-20261205-4e8fdda`
  (dev run 47441350117). Andromeda (PHAT timed out twice; respected) on the backlog.

## Next items, in order (owner's choice; two engineers at a time)
1. Photoreal bodies: BODIES-PLAN.md items 2 onward (one slot). 2. Milky Way view fix (other slot).
3. Governor scenario on WebKit "Spread syntax … null": `universeDebug().pointSizeRange` (js/universe/mode.js)
   spreads a null `gl.getParameter()` after a lost context. Small.
4. Full lift-off flight (View fovDeg, eye to 10 m, js/viewstate.js, js/app.js, a skylink module); sky -> card link.
5. Region streaming for the galaxy models (JOURNEY.md line 43).
6. From the first look: ladder tap hides the legend (simulated-star line unseen); Nearby scale downloads
   26-50 MB of cosmic web it never draws; Local Group differs by engine (WebKit white dots, hollow rings);
   "Centred on Earth" readout covers the Andromeda label.
7. Small: legend hides the ladder at <=580 px; legend/readout overlap at 320x640; map chrome does not fade in
   the dissolve; WebKit half-float metering ~10% low; resize/rotation redraw test; viewer's own idle loop;
   fill L3/L4 fade; ENGINE-CONTRACTS showView doc. Then public switch-on; spec phases 2 to 8.

## Waiting on the owner
- Clicks: require "All checks passed" on live; Pages source = GitHub Actions; delete branch
  `data-refresh/47274451659-1`. iPhone checks. `main`: keep as is.
- Backlog: `docs/handoff/ADDITIONAL-ITEMS.txt`; GPU pick pass; Andromeda stars; Dependabot PR #2.
