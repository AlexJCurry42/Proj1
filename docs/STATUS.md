# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026 (chat 4). Development: `claude/universe-map-v119` (**v144**). Live branch: **v143** (`c912b48`).

## Now
- LIVE BRANCH = v143 (`c912b48`, green on development 47469660259), pushed 5 Dec (chat 4) on the owner's word.
  v139 never deployed (governor "Spread syntax … null" on WebKit, fixed by v140): the SITE serves v135 until
  Checks pass on the live branch. Then dispatch live-check.yml and read it.
- Development v144: Saturn's globe second pass (owner: "much less linear ... storms and swirls"; two reference
  pictures, chat 4 only): meandering bands, vortex rows, ribbon, blue hexagon with swirls; all flagged. Pictures
  sent, verdict awaited. Short of the pictures: vortex rows too regular, gold in the hexagon blobby, frame cost
  about 1.45x on software GL, not measured on a phone. Real map NOT pinned (globes.py --probe).
- RING RADII DO NOT MATCH NSSDC (run 47466862095; also live in v139): page has 91,975 / 117,507 / 122,340 /
  136,780 where rings.js has 92,000 / 117,580 / 122,170 / 136,775. Fix rings.js to the page and make the
  checker read one number per line (rings.py page_rows). Small item, next.
- WebKit trap (Aladin wasm): cause unknown; suite retries it; watchdog toast wording not yet approved by the owner.
- PHOTOREAL BODIES (owner: "now"): rulings, architecture, item list in `docs/handoff/BODIES-PLAN.md`.
  Done: items 1, 2, 3, 6. Earth 510 tiles 2.8 MB, Moon 2046 tiles 20.2 MB built (47458055840), NOT published.
- Milky Way fix (v139): the rung now looks from 50 degrees above the disc; all star tiers load at that rung
  within a per-device budget (phone 0.5M, tablet 1.2M, desktop 3M points); first open unchanged. Pictures sent.
  Still reads as a bulge plus stars near the Sun, not a spiral: the simulated disc is dim (0.4 light factor).
- OWNER'S VERDICTS (5 Dec): Saturn's globe must look like the Cassini north-pole views (bands, ribbon, blue
  hexagon, soft limb); MOONS for every planet; Milky Way: see Next items 2;
  arcsecond positions in the BACKLOG.
- Engineers cannot commit (permission check); owner's standing word: the manager reviews, commits, says so.
  Engineer worktrees start on an OLD commit: every brief begins with a checkout of origin/claude/universe-map-v119.

## Next items, in order (owner's choice; two engineers at a time)
1. Rings: route layer `saturn_rings` to setProfile (scene.js), contract.py layer, real Cassini profile on a
   runner; check users of radiusKm now that globes are drawn flattened (equatorial radius is the unit).
2. MILKY WAY SECOND PASS (owner 5 Dec, on v143: "certainly an improvement", but): fill and real data must be
   SEAMLESS (no separate brown patch near the Sun), and the disc filled until it looks like artists' renditions
   (glowing arms, warm bar and core, blue outer arms, pink knots, dust); flagged. Phone budget unchecked.
3. Bodies item 4 (tile stream + GPU cache), then 5 (first sharp Earth/Moon in the app), then 14, 7-13.
4. MOONS (owner 5 Dec): large round moons with global maps, gaps filled and flagged, orbits at the app clock.
5. v140 governor null guard (mode.js; NOT reproduced locally, confirm on CI WebKit). Lift-off flight; sky ->
   card link; Andromeda streaming; first-look leftovers. Backlog: arcsecond positions (vs JPL Horizons).

## Waiting on the owner
- Clicks: require "All checks passed" on live; Pages source = GitHub Actions; delete branch
  `data-refresh/47274451659-1`. iPhone checks. `main`: keep as is. Backlog: `docs/handoff/ADDITIONAL-ITEMS.txt`.
