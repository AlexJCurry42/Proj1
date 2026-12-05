# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026 (chat 3). Development: `claude/universe-map-v119` (**v143**). Live: **v139** (`52651ad`).

## Now
- Live is v139 (`52651ad`), pushed 5 Dec on the owner's word, green on that commit (47465071347). LIVE CHECK
  NOT YET DISPATCHED: dispatch live-check.yml once "pages build and deployment" has completed, and read it.
- Development: v140 governor null guard; v141 rings second pass (OWNER: "The rings look good"); v142 Saturn's
  globe: simulated stand-in (bands, ribbon, hexagon; flagged on the card), limb darkening and haze, approach
  layer `saturn_color`, card shows scene notes. Pictures sent; owner's view of the globe not yet given. Real
  map NOT pinned: dispatch globes.py `--probe --only saturn_color`, read licences, pin in CHOSEN.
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
   (continuous glowing arms, warm bar and core, blue outer arms, pink star-forming knots, dust lanes); simulated
   parts stay flagged. v143 notes: gain 8 on simulated light; phone budget and GPU frame time unchecked.
3. Bodies item 4 (tile stream + GPU cache), then 5 (first sharp Earth/Moon in the app), then 14, 7-13.
4. MOONS (owner 5 Dec): large round moons with global maps, gaps filled and flagged, orbits at the app clock.
5. v140 governor null guard (mode.js; NOT reproduced locally, confirm on CI WebKit). Lift-off flight; sky ->
   card link; Andromeda streaming; first-look leftovers. Backlog: arcsecond positions (vs JPL Horizons).

## Waiting on the owner
- Clicks: require "All checks passed" on live; Pages source = GitHub Actions; delete branch
  `data-refresh/47274451659-1`. iPhone checks. `main`: keep as is. Backlog: `docs/handoff/ADDITIONAL-ITEMS.txt`.
