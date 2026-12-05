# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026. Development: `claude/universe-map-v119` (**v139**). Live: **v135** (`06aeb74`).

## Now
- Live is v135 (`06aeb74`), pushed 5 Dec on the owner's word, green (47459170354), deployed 01:23 UTC.
  Live check dispatched 01:51 UTC: RESULT NOT YET READ (read the newest live-check.yml run once).
- Development v139 = v135 + WebKit trap handling (v136) + IAU body frames/shapes, verified against NAIF on a
  runner (v137) + cube-sphere tile maths js/universe/bodytiles.js (v138) + Saturn's rings and the Milky Way view
  fix (v139). Last green Checks: v138 `9530eda` (47459960372). v139 not yet checked. Not live.
- WebKit trap (Aladin wasm): not reproduced locally, cause unknown; suite retries it, watchdog shows a
  "reload the page" toast (owner has not approved that wording).
- PHOTOREAL BODIES (owner: "now"): rulings, architecture, item list in `docs/handoff/BODIES-PLAN.md`.
  Done: items 1, 2, 3, 6 (first version). Earth 510 tiles 2.8 MB, Moon 2046 tiles 20.2 MB built on a dev run
  (47458055840), NOT published. Rings: boundaries from the NSSDC fact sheet NOT yet checked on a runner;
  brightness profile ILLUSTRATIVE; pictures sent, owner's view of the look not yet given.
- Milky Way fix (v139): the rung now looks from 50 degrees above the disc; all star tiers load at that rung
  within a per-device budget (phone 0.5M, tablet 1.2M, desktop 3M points); first open unchanged. Pictures sent.
  Still reads as a bulge plus stars near the Sun, not a spiral: the simulated disc is dim (0.4 light factor).
- POSITIONS (owner asked 5 Dec): already at the app clock (planets a few arcmin, Moon ~10 arcsec). The
  multiple-choice question (measure / upgrade now / backlog / fine) was NOT answered: ask again.
- Engineers cannot commit (permission check); owner's standing word: the manager reviews, commits, says so.
  Engineer worktrees start on an OLD commit: every brief begins with a checkout of origin/claude/universe-map-v119.
  The container restarts now and then: worktrees and scratch survive; read hand-backs from the task transcripts.

## Next items, in order (owner's choice; two engineers at a time)
1. Bodies item 4 (tile stream + GPU cache), then 5 (tiled globes in the app: first sharp Earth/Moon picture).
2. Bodies follow-ups from the rings: oblate globe drawn (shadow edge sits off the round limb), real Cassini
   profile via `rings.py` on a runner + wiring (setProfile, meta), card wording (RINGS_CARD_NOTE), ring shadow
   on the globe (item 13), `rings.py --check-boundaries` on a runner. Then items 14 (Sun), 7-12.
3. Milky Way: make the simulated disc read as a spiral (owner to judge the new pictures first).
4. Governor scenario on WebKit "Spread syntax … null" (`universeDebug().pointSizeRange`, js/universe/mode.js).
5. Full lift-off flight; sky -> card link. 6. Region streaming for Andromeda.
7. First-look leftovers: ladder tap hides the legend; Nearby scale downloads 26-50 MB of cosmic web it never
   draws; Local Group differs by engine; "Centred on Earth" readout covers the Andromeda label.
8. Small items: see ADDITIONAL-ITEMS.txt and the list in git history of this file (v138).

## Waiting on the owner
- Clicks: require "All checks passed" on live; Pages source = GitHub Actions; delete branch
  `data-refresh/47274451659-1`. iPhone checks. `main`: keep as is. Backlog: `docs/handoff/ADDITIONAL-ITEMS.txt`.
