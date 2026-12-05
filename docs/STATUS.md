# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026. Development: `claude/universe-map-v119` (**v139**). Live: **v135** (`06aeb74`).

## Now
- Live is v135 (`06aeb74`), pushed 5 Dec on the owner's word, green (47459170354), deployed 01:23 UTC.
  LIVE CHECK 47463960257 FAILED on WebKit only: "Target crashed" while loading the site (Chromium passed).
  Re-dispatched once at ~02:05 UTC: READ IT FIRST. If WebKit crashes again, ask the owner (roll back by a
  revert commit, or fix forward); iPhones may be affected. v134's live check passed on WebKit.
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
1. Saturn's rings, second pass (owner's verdict): brighter, real Cassini radial profile (`rings.py` on a
   runner, wire setProfile/meta), fine ringlet structure, real colour, depth close up (not a flat sheet),
   oblate globe so the shadow meets the limb, ring shadow on the globe. Pictures to the owner early.
2. Milky Way: simulated disc as a spiral (arms, bar, dust; flagged simulated). Pictures to the owner.
3. Bodies item 4 (tile stream + GPU cache), then 5 (first sharp Earth/Moon in the app), then 14, 7-13.
4. MOONS of every planet (new, owner 5 Dec): ask the owner the scope first (which moons, how detailed);
   BODIES-PLAN item 16.
5. Governor scenario on WebKit "Spread syntax … null" (`universeDebug().pointSizeRange`, js/universe/mode.js).
6. Full lift-off flight; sky -> card link. Region streaming for Andromeda. First-look leftovers (ladder tap
   hides the legend; Nearby scale downloads unused cosmic web; Local Group differs by engine; readout covers
   the Andromeda label). Backlog: arcsecond positions (full planetary theory, checked against JPL Horizons).

## Waiting on the owner
- Clicks: require "All checks passed" on live; Pages source = GitHub Actions; delete branch
  `data-refresh/47274451659-1`. iPhone checks. `main`: keep as is. Backlog: `docs/handoff/ADDITIONAL-ITEMS.txt`.
