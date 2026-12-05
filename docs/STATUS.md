# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026 (chat 6). Development: `claude/universe-map-v119` (**v165**). Live: **v143** (`c912b48`).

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
  sheet prints them (`rings.py --check-uranus` passes on run 47538642556: all 9 radii found).
- Not real, flagged: Saturn, Uranus, Neptune globes (no free map found); Venus radar found, NOT pinned (centred
  near 60 E; needs a surface switch); Saturn ring profile illustrative; haze and granulation constants.
- v163 real Sun limb, night-side band, early clouds; v164 Saturn's rings from the REAL Cassini profile (RSS Rev 7
  X band, CORSS_8001; trial run 47548170491 all six checks PASS; publish dispatched with --sha256 f76db804...);
  v165 MOONS (20; moons.js). MOON CHECKS (logs in scratch): poles agree for all 31 bodies; ELEMENTS FAIL (126
  lines: M and node tens of degrees off JPL's sep table, places up to 177 deg from Horizons; distances fine):
  NEXT ENGINEER ITEM: set every element from JPL's table as read on the runner, verify against Horizons.
  Radii: 10 moons not found by the check's parser (Tethys 531 vs 536.3).
- CLOUDS rebuilt and published (build u-20261205-a257271, 16.6 MB, smoothed 3x3 to fit): one day from Terra,
  Aqua, NOAA-20; glint bands by median; ice only on snow-white land and polar seas; gaps filled, flagged.
  Known losses: Namibia cloud deck removed as glint; two-day ice cloud in polar zones taken for ice.
- Checks: far-Jupiter WebKit read fixed (174f9d2). LIVE CHECK: full-sequence WebKit green; crash cause unknown.
- Running: Venus (radar surface + switch; bodytiles.py, layers/bodies.js...); Milky Way phone pass (galaxyglow).
- Engineers cannot commit (manager reviews, commits, says so); worktrees start on an OLD commit; an engineer who
  ends its turn mid-run is messaged to carry on. Sandbox cannot reach artifact storage, NASA/PDS or Commons:
  read runs through job logs. One universe-dev.yml run at a time (a new dispatch cancels the running one).

## Next items, in order (two engineers at a time; layers/bodies.js work is one at a time)
1. Moon surface maps (Commons: Triton, Titania, Oberon, Ariel, Umbriel, Miranda, Iapetus, Enceladus; probe the
   Galileans, Titan): needs the owner's word on the data cap. Relief for Mars/Mercury/Pluto: same.
2. Venus: exact map centre, pin, surface switch, cloud deck. Saturn rings: real Cassini profile to setProfile.
3. Far-Earth night picture (scene.js PICTURE_LAYERS; contract.TILES1_EXTENSION lacks earthx). Mipmaps.
4. Phone pass (item 15): Milky Way core washes out on a phone; atmosphere cost unmeasured.
5. Lift-off flight; sky -> card link; Andromeda streaming; arcsecond positions; `docs/handoff/ADDITIONAL-ITEMS.txt`.

## Waiting on the owner
- Looks: v156-v161 sheets. Data cap: raise 300 MB, or choose what to leave out.
- Clicks: require "All checks passed" on live; Pages source = GitHub Actions; delete branch
  `data-refresh/47274451659-1`. iPhone checks. `main`: keep as is.
