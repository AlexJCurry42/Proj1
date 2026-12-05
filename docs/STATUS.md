# Status (manager updates on every merge; max 40 lines)

Updated: 5 December 2026 (chat 6). Development: `claude/universe-map-v119` (**v171**). Live: **v143** (`c912b48`).

## Now
- LIVE = v143, on the owner's word (chat 4). Nothing goes live without green Checks AND the owner's word.
- OWNER'S MANDATE (5 Dec, chat 6): finish everything without asking: all deferred features and data sets, every
  planet and the Sun with high quality models, Earth with atmosphere glow, clouds and full night lights.
  Verdicts: real tiled Earth, v148, Saturn v145 "looks good"; 5 Dec late: "The clouds look good. So does everything
  else" (v156-v171 sheets). Clouds fifth pass published (build a5af09c; ring, veil, strips fixed).
- PUBLISHED DATA (universe/ = 293 MB of the 300 MB cap: ASK THE OWNER before more): Earth colour + `earthx`
  (night lights) + clouds (GIBS, 22 Sep 2025: Terra, Aqua, NOAA-20; one day, not live; build 2ca96a4, fourth pass: swath gaps matched and feathered, glint 2%); Moon
  colour + relief (LOLA); Mars, Mercury (false colour, said so), Jupiter, Pluto; VENUS radar (Magellan, Commons
  "Cylindrical Map of Venus.jpg", centre 60 E, pinned by sha1; build eeb15ba); `sun_disc` (SDO/HMI);
  `saturn_rings_profile` (Cassini RSS Rev 7 X band, CORSS_8001; sha256 pinned in rings.py PRODUCT).
- v156 atmosphere; v157 clouds; v158 living Sun; v159 planets from tiles; v160 Milky Way; v161 ring shadows,
  Uranus rings, limb haze; v162 Uranus numbers = NSSDC sheet; v163 real Sun limb, early clouds; v164 Saturn's
  rings from the real Cassini profile; v165 MOONS (20; moons.js); v166 Venus cloud deck + card switch Clouds /
  Surface (radar); v167 Venus pinned; v168 moon orbits fitted to JPL Horizons (all 20 within 1.8 deg 1990-2050;
  runs 47553595154 403 PASS, 47553729741 all 31 radii agree); v169 the small whole Earth shows clouds and
  night lights from 60 px across (coarse tile levels 0-1 below the 400 px gate, faded in).
- Not real, flagged: Saturn, Uranus, Neptune globes (no free map found); Venus cloud deck (illustrative; no free
  cloud-top map found); haze and granulation constants; ring colours.
- CHECKS were red on WebKit since v159/v163. v170: the Sun's limb profile and a tile's far colour are read from
  the texture through a framebuffer (CI's older WebKit returns wrong 2D-canvas readbacks: white Sun, grey far
  Jupiter; maybe real Safari too, unconfirmed); the Earth-unchanged test waits for all data. READ v170's Checks.
- v171: the "white sheet over Africa" and the "wedges" were the simulated cloud drift (6 deg/day unbounded: 114
  deg east after 439 days). Now a sway of at most 2 deg about the snapshot. Left in the TILES: a clear ring 62-77 S
  with a hard edge, a grey veil at 86 S, a soft straight strip near 6 E 20-31 S. Running: Milky Way phone pass.
- Engineers cannot commit (manager reviews, commits, says so); worktrees start on an OLD commit. Sandbox cannot
  reach artifact storage, NASA/PDS or Commons: read runs through job logs. One universe-dev.yml run at a time.

## Next items, in order (two engineers at a time; layers/bodies.js work is one at a time)
1. WebKit Checks green (above). 2. Moon surface maps (Commons: Triton, Titania, Oberon, Ariel, Umbriel, Miranda,
   Iapetus, Enceladus; probe the Galileans, Titan) and relief for Mars/Mercury/Pluto: owner's word on the cap.
3. Phone pass (item 15): atmosphere and cloud cost unmeasured on a real phone. 4. Lift-off flight; sky -> card
   link; Andromeda streaming; arcsecond positions; `docs/handoff/ADDITIONAL-ITEMS.txt`. 5. Live-check crash cause.

## Waiting on the owner
- Live: v171+ needs green Checks and the owner's explicit word for LIVE. Data cap: raise 300 MB, or choose what to leave out.
- Clicks: require "All checks passed" on live; Pages source = GitHub Actions; delete `data-refresh/47274451659-1`.
