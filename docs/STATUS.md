# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026 (chat 6). Development: `claude/universe-map-v119` (**v162**). Live: **v143** (`c912b48`).

## Now
- LIVE = v143, on the owner's word (chat 4). Nothing goes live without green Checks AND the owner's word.
- OWNER'S MANDATE (5 Dec, chat 6): finish everything without asking: all deferred features and data sets, every
  planet and the Sun with high quality models, Earth with atmosphere glow, clouds and full night lights.
  Verdicts: real tiled Earth, v148 star dimming, Saturn v145: "looks good". v156-v161 pictures sent, no verdict yet.
- PUBLISHED DATA (build u-20261205-5912099, universe/ = 292 MB of the 300 MB cap: ASK THE OWNER before more):
  Earth colour + `earthx` (real night lights) + clouds (NASA GIBS MODIS Terra, 22 Sep 2025, one day, not live);
  Moon colour + relief (LOLA); Mars (Viking MDIM 2.1), Mercury (MESSENGER, false colour, said so), Jupiter
  (Cassini 2000), Pluto (New Horizons); `sun_disc` (SDO/HMI 21 Jun 2025). reuse_runs needs "RUNID:layer".
- v156 Earth's atmosphere; v157 clouds; v158 living Sun (sun.js); v159 the app draws every published planet
  from its tiles (spheroids, unimaged grey); v160 Milky Way second pass; v161 Saturn's shadows with penumbra,
  Uranus's nine rings, limb haze (Mars, Venus, giants; illustrative); v162 Uranus ring numbers as the NSSDC
  sheet prints them (read on run 47534697339; `rings.py --check-uranus` re-run dispatched).
- Not real, flagged: Saturn, Uranus, Neptune globes (no free map found); Venus radar found, NOT pinned (centred
  near 60 E; needs a surface switch); Saturn ring profile illustrative; haze and granulation constants.
- KNOWN LOOKS TO FIX (engineer running): Sun's real disc mismatched at the right limb; a hard band past the
  terminator on night sides; clouds by day (load order, Antarctic ice reads as cloud, seam near the N pole).
- Checks: WebKit 4/4 failed twice on "planets from their tiles: far globe" (read before the frame; test now
  waits, 174f9d2) and once on navigation Back (timed out, console shows a refused outside server: flake?).
- LIVE CHECK: full-sequence WebKit run green; 12 fresh first visits, 0 crashes. Crash cause still unknown.
- Running: real-data polish (sun.js, layers/bodies.js, shaders, bodystream.js); moons first half (moons.js NEW:
  add to sw.js SHELL + jsconfig.json; `solsys_moons_check.py` to run on a runner).
- Engineers cannot commit: the manager reviews, commits, says so. Worktrees start on an OLD commit. Engineers
  sometimes end their turn while a browser run is going: message them to carry on to item.patch.
- Sandbox cannot reach GitHub artifact storage, NASA/PDS hosts or Commons: read runs through job logs only.
  One universe-dev.yml run at a time (a new dispatch cancels the running one).

## Next items, in order (two engineers at a time; layers/bodies.js work is one at a time)
1. Moon surface maps (Commons: Triton, Titania, Oberon, Ariel, Umbriel, Miranda, Iapetus, Enceladus; probe the
   Galileans, Titan): needs the owner's word on the data cap. Relief for Mars/Mercury/Pluto: same.
2. Venus: exact map centre, pin, surface switch, cloud deck. Saturn rings: real Cassini profile to setProfile.
3. Far-Earth night picture (scene.js PICTURE_LAYERS; contract.TILES1_EXTENSION lacks earthx). Mipmaps.
4. Phone pass (item 15): Milky Way core washes out on a phone; atmosphere cost unmeasured.
5. Lift-off flight; sky -> card link; Andromeda streaming; arcsecond positions; `docs/handoff/ADDITIONAL-ITEMS.txt`.

## Waiting on the owner
- Looks: v156-v161 picture sheets. Data cap: raise 300 MB, or choose what to leave out.
- Clicks: require "All checks passed" on live; Pages source = GitHub Actions; delete branch
  `data-refresh/47274451659-1`. iPhone checks. `main`: keep as is.
