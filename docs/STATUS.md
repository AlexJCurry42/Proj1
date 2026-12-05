# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026 (chat 6). Development: `claude/universe-map-v119` (**v156**). Live: **v143** (`c912b48`).

## Now
- LIVE = v143, on the owner's word (chat 4). Nothing goes live without green Checks AND the owner's word.
- OWNER'S MANDATE (5 Dec, chat 6): finish everything without asking: all deferred features and data sets, every
  planet and the Sun with high quality models, Earth with atmosphere glow, clouds and full night lights.
  Verdicts: real tiled Earth "looks good"; v148 star dimming "looks good"; Saturn v145 "looks good".
- PUBLISHED DATA: build u-20261205-d1c3eca: Earth colour + `earthx` (REAL night lights, NASA Earth at night
  2012, sha1 pinned; water derived from colour, flagged), Moon colour. Moon relief (`aux`, LOLA ldem_64, sha1
  and terms pinned, level 3, ~44 MB): rebuild dispatched after pinning, publish with
  universe-build.yml reuse_runs "RUNID:moon_tiles" (a plain run id loses to the published layer).
- v152 Moon relief; v153 Earth lights, water, glint; v154 camera comes to 1.15 x a body's radius; v155 the
  set-view test hook draws at once (fixed two CI flakes; Checks green on v155).
- v156 EARTH'S ATMOSPHERE (atmosphere.js, shaders/atmosphere.js): rim + haze, single scattering, computed
  lighting (card says so; stays under Real data only). Haze/ozone constants illustrative; Mars and Venus air
  is on but unchecked in the browser; terminator rim mauve-orange; phone cost unmeasured.
- PLANET MAPS, data side (bodytiles.py PLANET_MAPS; layers `<body>_tiles`; 300 MB cap in gather): NO source
  pinned yet. Probe dispatched (`--probe --body all`): pin sha1, longitude and latitude conventions per body
  from its log, then build and publish. Venus radar publishes only once the app has the surface switch.
- Running: Earth clouds + shadows engineer (item 9; touches layers/bodies.js, shaders/bodies.js, bodystream.js).
- WEBKIT FIRST-VISIT CRASH on live: cause unknown (4 of 16 live checks; 0 of 2 locally). The engineer's kill
  test was refused by the permission check (told the owner). Next: a fuller crash report in live-check.mjs.
- Rings: 16 edges verified (v150). Milky Way glow v147 + dimming v148 accepted.
- Engineers cannot commit: the manager reviews, commits, says so. Worktrees start on an OLD commit.
- Sandbox cannot reach GitHub artifact storage or NASA/PDS hosts: read runs through job logs only.

## Next items, in order (two engineers at a time; layers/bodies.js work is one at a time)
1. Clouds merge; pictures of real lights + atmosphere + Moon relief to the owner.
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
