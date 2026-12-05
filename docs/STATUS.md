# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026 (chat 4). Development: `claude/universe-map-v119` (**v147**). Live: **v143** (`c912b48`).

## Now
- LIVE = v143 (`c912b48`), deployed 5 Dec 04:06 UTC on the owner's word (chat 4). Live check 47477385902 FAILED
  on WebKit ("Target crashed" on first visit, live-check.mjs:40, as v135 did); repeat 47478490848 PASSED.
  OWNER: keep v143 live; the WebKit first-visit crash is the NEXT engineer item.
- Development v145: Saturn's globe third pass (owner on v144: too illustrative, wants a middle ground with
  v142): soft bands, a few eddies and storm spots, thin ribbon, smooth blue hexagon; flagged. Pictures sent,
  verdict awaited. Real map NOT pinned (globes.py --probe). Reference pictures were in chat 4 only.
- RING EDGES (v146): set to the NSSDC page (91,975 / 117,507 / 122,340 / 136,780), "to verify" until rings.py
  --check-boundaries passes on a runner; old edges LIVE in v143. Gap centres differ from the page (lists inner
  edges): open. Live check now logs a heartbeat + crash report (exit 3): dispatch right after the next deploy.
- WebKit trap (Aladin wasm): cause unknown; suite retries it; watchdog toast wording not yet approved by the owner.
- PHOTOREAL BODIES (owner: "now"): rulings, architecture, item list in `docs/handoff/BODIES-PLAN.md`.
  Done: items 1, 2, 3, 6. Earth 510 tiles 2.8 MB, Moon 2046 tiles 20.2 MB built (47458055840), NOT published.
- MILKY WAY (v147, second pass): a continuous illustrative glow under the stars (layers/galaxyglow.js: arms,
  bar, dust, knots, colour by radius), giving way to the measured stars near the Sun; flagged; Real data only
  removes it. Pictures sent, verdict awaited. Short: the Sun's patch still shows as a dotted cluster (phone
  1.72x brighter), arms too even, disc flat edge-on, phone cost unmeasured. WebKit "region tiers" flaked once.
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
