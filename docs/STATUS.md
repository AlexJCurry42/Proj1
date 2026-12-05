# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026 (chat 6). Development: `claude/universe-map-v119` (**v153**). Live: **v143** (`c912b48`).

## Now
- LIVE = v143 (`c912b48`), deployed 5 Dec 04:06 UTC on the owner's word (chat 4). Live check 47477385902 FAILED
  on WebKit ("Target crashed" on first visit, live-check.mjs:40, as v135 did); repeat 47478490848 PASSED.
  OWNER: keep v143 live; the WebKit first-visit crash is the NEXT engineer item.
- SATURN'S GLOBE v145 (third pass, a middle ground): OWNER 5 Dec: "Saturn looks good". Simulated, flagged.
  Real map NOT pinned (globes.py --probe). The owner's reference pictures were in chat 4 only.
- RING EDGES: all 16 edges VERIFIED on the NSSDC page (run 47484755665; v150: gaps and F ring as inner edge +
  width). The page has no widths and no Huygens row; OWNER (5 Dec, chat 5): "I dont care about the source":
  the gap widths stay as they are, no second-source item. Old edges LIVE in v143.
- PHOTOREAL BODIES (BODIES-PLAN.md): items 1-6 done. Tile publishing path merged (tools/universe/tiles1.py;
  meta.json `tiles`; publish mirrors universe/tiles/<body>/). v151: the app streams a body only when meta.json
  names it. EARTH and MOON colour tiles PUBLISHED (build u-20261205-47515d7: Earth 510, Moon 2046 tiles).
  OWNER 5 Dec: the real tiled Earth "looks good"; v148 star dimming "looks good". Open: no mipmaps.
- EARTH LIGHTS v153 (item 7): `earthx` channel (R lights, G water, B simulated), bodyearthx.py; night lights,
  water glint, card. Fixture only: Black Marble NOT pinned (dispatch bodyearthx.py --probe, then bodytiles.py
  --body earth --earthx --lights-title .. --lights-sha1 ..). Water derived from colour (flagged). Far Earth has
  no night picture yet (needs scene.js PICTURE_LAYERS + contract layer; contract.TILES1_EXTENSION lacks earthx).
- MOON RELIEF v152: wired (bodystream.js resolveAux, TILE_RELIEF_FRAGMENT; aux behind colour, governor drops aux
  first; card credits the index; fixture tests/fixtures/universe-tiles/moon, heights made up). LOLA probe run
  47501135294: ldem_64.img sha1 28e92b7d..2334 verified (licence TO VERIFY); Moon aux build dispatched. OPEN: the
  camera stops 7,330 km from its focus (camera.js LOG_D_MIN_EARTH; setLimits never called), so the Moon stays
  under the 400 px where tiles start: neither Moon tiles nor relief show on a normal screen until that is fixed.
- WEBKIT FIRST-VISIT CRASH: diagnosis stopped (engineer's kill of its own WebKit process was refused; owner to
  decide). 4 of 16 WebKit live checks crashed 23-33 s into the first visit; 0 of 2 locally; cause unknown.
- MILKY WAY v147 glow (layers/galaxyglow.js; flagged; owner: looks good) + v148: measured stars fade to 0.1
  light between 10^20.15 and 10^20.9 m while the glow is drawn (galaxymodel.js MEASURED_DIM; card and legend
  say so; Real data only keeps them). Pictures sent, verdict awaited. Faint streaks remain mid-fade.
- OWNER (5 Dec): MOONS for every planet (BODIES-PLAN item 16); arcsecond positions in the BACKLOG.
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
- Clicks: require "All checks passed" on live; Pages source = GitHub Actions; delete branch `data-refresh/47274451659-1`. iPhone checks. `main`: keep as is. Backlog: `docs/handoff/ADDITIONAL-ITEMS.txt`.
