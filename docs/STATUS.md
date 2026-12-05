# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026 (chat 6). Development: `claude/universe-map-v119` (**v157**). Live: **v143** (`c912b48`).

## Now
- LIVE = v143, on the owner's word (chat 4). Nothing goes live without green Checks AND the owner's word.
- OWNER'S MANDATE (5 Dec, chat 6): finish everything without asking: all deferred features and data sets, every
  planet and the Sun with high quality models, Earth with atmosphere glow, clouds and full night lights.
  Verdicts: real tiled Earth "looks good"; v148 star dimming "looks good"; Saturn v145 "looks good".
- PUBLISHED DATA (build u-20261205-929064d, universe/ = 272 MB of the 300 MB cap): Earth colour + `earthx`
  (REAL night lights, NASA Earth at night 2012; water derived from colour, flagged); Moon colour + relief
  (`aux`, LOLA ldem_64, level 3); Mars (Viking MDIM 2.1, level 4), Mercury (MESSENGER, false colour, said so),
  Jupiter (Cassini Dec 2000). reuse_runs needs "RUNID:layer" (a plain run id loses to the published layer).
- v152 Moon relief; v153 Earth lights, water, glint; v154 camera comes to 1.15 x a body's radius; v155 the
  set-view test hook draws at once (fixed two CI flakes; Checks green on v155).
- v156 EARTH'S ATMOSPHERE (atmosphere.js, shaders/atmosphere.js): rim + haze, single scattering, computed
  lighting (card says so; stays under Real data only). Haze/ozone constants illustrative; Mars and Venus air
  is on but unchecked in the browser; terminator rim mauve-orange; phone cost unmeasured.
- PLANET MAPS: Mercury, Mars, Jupiter, Pluto PINNED (probe + trial contact sheets read by landmarks). The APP
  DOES NOT DRAW THEM YET: bodystream.js TILED_BODIES is ['earth','moon'] (next JS item). Pluto: build refused
  once by Commons, retried. Venus radar found, NOT pinned (map centred near 60 E; builder knows 0/180 only).
  Saturn, Uranus, Neptune: no free real map on Commons: stay simulated, flagged. Moon maps found (Triton,
  Titania, Oberon, Ariel, Umbriel, Miranda, Iapetus) for item 16.
- v157 EARTH'S CLOUDS (fixture only): no cloud mosaic on Commons; next source to try: NASA GIBS daily mosaic.
- Checks: green on 1aa5385 (v157 code). c5332cd had 3 Chromium flakes (label, tap card, Milky Way rung).
- LIVE CHECK: fuller crash report merged; 12 fresh WebKit first visits: 0 crashes. Cause still unknown.
- Running: living Sun (item 14; sun.js + hook in layers/bodies.js); Milky Way second pass (galaxyglow.js).
- Rings: 16 edges verified (v150). Milky Way glow v147 + dimming v148 accepted.
- Engineers cannot commit: the manager reviews, commits, says so. Worktrees start on an OLD commit.
- Sandbox cannot reach GitHub artifact storage or NASA/PDS hosts: read runs through job logs only.

## Next items, in order (two engineers at a time; layers/bodies.js work is one at a time)
1. App draws planets from tiles (TILED_BODIES, cards, oblate globes, unimaged areas); pictures to the owner.
2. Planet maps: pin, build, publish; app side: Venus surface switch, `venusclouds`, relief for Mars/Mercury/
   Pluto (item 11), giants (12), ring shadow, Uranus rings, limb haze (13), living Sun (14), moons (16).
3. Far-Earth night picture (scene.js PICTURE_LAYERS; contract.TILES1_EXTENSION lacks earthx). Mipmaps.
4. Rings: `saturn_rings` to setProfile, real Cassini profile on a runner.
5. Milky Way second pass (seamless fill, artist-like disc, flagged). Phone pass (item 15).
6. WebKit crash report; lift-off flight; sky -> card link; Andromeda streaming; arcsecond positions;
   backlog `docs/handoff/ADDITIONAL-ITEMS.txt`.

## Waiting on the owner
- Clicks: require "All checks passed" on live; Pages source = GitHub Actions; delete branch
  `data-refresh/47274451659-1`. iPhone checks. `main`: keep as is.
