# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026. Development: `claude/universe-map-v119` (**v141**). Live: **v135** (`06aeb74`).

## Now
- Live is v135 (`06aeb74`), pushed 5 Dec on the owner's word, green (47459170354), deployed 01:23 UTC.
  Live check 47463960257 failed on WebKit ("Target crashed" on load); the re-run 47464552130 PASSED on both
  engines: no rollback. OWNER (5 Dec, chat 3): v139 GOES LIVE once "All checks passed" is green on the exact
  commit; this session may push to development. Moons scope: the large round moons (BODIES-PLAN item 16).
- Development v139 = v135 + WebKit trap handling (v136) + IAU body frames/shapes, verified against NAIF on a
  runner (v137) + cube-sphere tile maths js/universe/bodytiles.js (v138) + Saturn's rings and the Milky Way view
  fix (v139). Last green Checks: v138 `9530eda` (47459960372). v139 not yet checked. Not live.
- WebKit trap (Aladin wasm): cause unknown; suite retries it; watchdog toast wording not yet approved by the owner.
- PHOTOREAL BODIES (owner: "now"): rulings, architecture, item list in `docs/handoff/BODIES-PLAN.md`.
  Done: items 1, 2, 3, 6 (first version). Earth 510 tiles 2.8 MB, Moon 2046 tiles 20.2 MB built on a dev run
  (47458055840), NOT published. Rings: boundaries from the NSSDC fact sheet NOT yet checked on a runner;
  brightness profile ILLUSTRATIVE; pictures sent, owner's view of the look not yet given.
- Milky Way fix (v139): the rung now looks from 50 degrees above the disc; all star tiers load at that rung
  within a per-device budget (phone 0.5M, tablet 1.2M, desktop 3M points); first open unchanged. Pictures sent.
  Still reads as a bulge plus stars near the Sun, not a spiral: the simulated disc is dim (0.4 light factor).
- OWNER'S VERDICTS (5 Dec): rings "far too dark and flat", need much greater detail, "not just flat rings";
  every planet must also have models of its MOONS; Milky Way: make the disc read as a spiral (one slot);
  positions: upgrade to arcsecond accuracy, in the BACKLOG (already at the app clock, a few arcmin today).
- Engineers cannot commit (permission check); owner's standing word: the manager reviews, commits, says so.
  Engineer worktrees start on an OLD commit: every brief begins with a checkout of origin/claude/universe-map-v119.

## Next items, in order (owner's choice; two engineers at a time)
1. Rings v2 MERGED (v141): brightness tied to the globe (RING_GAIN, chosen not measured), 8192-texel profile,
   named gaps, close-up detail (simulated), ring shadow on the globe, oblate globes. Pictures sent; owner's
   view not yet given. OPEN: gap radii TO VERIFY on a runner (`rings.py --check-boundaries`); scene.js must
   route layer `saturn_rings` to setProfile; contract.py layer; card shows rings.cardNote(); radiusKm users.
2. Milky Way: simulated disc as a spiral (arms, bar, dust; flagged simulated). Pictures to the owner.
3. Bodies item 4 (tile stream + GPU cache), then 5 (first sharp Earth/Moon in the app), then 14, 7-13.
4. MOONS (owner 5 Dec): large round moons with global maps, gaps filled and flagged, orbits at the app clock.
5. v140 governor null guard (mode.js; NOT reproduced locally, confirm on CI WebKit). Lift-off flight; sky ->
   card link; Andromeda streaming; first-look leftovers. Backlog: arcsecond positions (vs JPL Horizons).

## Waiting on the owner
- Clicks: require "All checks passed" on live; Pages source = GitHub Actions; delete branch
  `data-refresh/47274451659-1`. iPhone checks. `main`: keep as is. Backlog: `docs/handoff/ADDITIONAL-ITEMS.txt`.
