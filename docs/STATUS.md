# Status (manager updates on every merge; max 40 lines)
Updated: 5 December 2026 (end of chat 6). Development: `claude/universe-map-v119` (**v172**). Live: **v171** (`79439b0`).

## Now
- LIVE = v171, pushed on the owner's word with "All checks passed" green on the exact commit; the live branch's
  run 47580273616 deployed; live check after the deploy (run 47582418208) green on WebKit and Chromium.
  Nothing goes live without green Checks AND the owner's word, each time.
- DEVELOPMENT = v172 = live + the Milky Way phone pass + browser-suite fixes. ITS CHECKS WERE RUNNING AT
  HAND-OVER: READ THEM FIRST. The Milky Way patch was proven on v165 and grafted onto v171 (unit, lint, types
  pass; its browser scenarios not yet run on the merged code).
- OWNER'S MANDATE (5 Dec): finish everything without asking (full text: NEXT-CHAT.md rule 12). Verdict on the
  v156-v171 pictures: "The clouds look good. So does everything else". No verdict yet: v172 phone sheet, the
  south-polar picture. His word on dragging items: wrap up soon; finishing touches may continue.
- PUBLISHED DATA (universe/ = 293 MB of the 300 MB cap: ASK THE OWNER before more): Earth colour + `earthx`
  (night lights) + clouds (GIBS, 22 Sep 2025: Terra, Aqua, NOAA-20; one day, not live; build a5af09c, fifth
  pass); Moon colour + relief (LOLA); Mars, Mercury (false colour, said so), Jupiter, Pluto; Venus radar
  (Magellan, centre 60 E, pinned); `sun_disc` (SDO/HMI); `saturn_rings_profile` (Cassini RSS, sha256 pinned).
- This chat: v156 atmosphere; v157 clouds; v158 living Sun; v159 planets from tiles; v160 Milky Way; v161 ring
  shadows, Uranus rings, haze; v162 Uranus numbers; v163 Sun limb; v164 real Saturn ring profile; v165 moons
  (20); v166-v167 Venus deck + radar switch, pinned; v168 moon orbits fitted to Horizons (within 1.8 deg);
  v169 small whole Earth with clouds and lights; v170 WebKit: texture readbacks (white Sun, grey far Jupiter
  on an older WebKit; real Safari unconfirmed); v171 cloud drift bounded to a 2 deg sway (was 114 deg off);
  v172 Milky Way on a phone (core keeps detail; hand-over ray reduced, not gone).
- Not real, flagged: Saturn, Uranus, Neptune globes; Venus cloud deck; haze, granulation, ring colours.
- Checks: Chromium in four shards, 55-minute limit. Flaky, each seen once, now self-reporting: coordinate grid,
  navigation Back/Forward; also service-worker update (webkit 2/4); unit "meta.json tiles sha256" under load.
- No engineer is running; wip/ is empty. Manager scripts: `docs/handoff/notes/chat6-tools/`.
- Engineers cannot commit (manager reviews, commits, says so) and do not dispatch workflows; worktrees start
  on an OLD commit. Sandbox cannot reach artifact storage, NASA/PDS or Commons: read runs through job logs.

## Next items, in order (detail in docs/handoff/NEXT-CHAT.md; two engineers at a time)
1. Read Checks on the development tip; fix a Milky Way scenario if one fails on the merged code.
2. South-polar look: Antarctica tan-grey, a blurred dark patch (lighting, unloaded tiles or cloud data: unknown).
3. Milky Way finishing touches (ray at 10^20.15 m, blotchy patch near the Sun, hatching edge-on; real phone).
4. With the owner's word on the cap: moon surface maps; relief for Mars, Mercury, Pluto.
5. Phone pass on a real phone; lift-off flight; sky -> card link; Andromeda streaming; arcsecond positions;
   `docs/handoff/ADDITIONAL-ITEMS.txt`; the deep dive into halted work under docs/handoff (not done).

## Waiting on the owner
- Data cap: raise 300 MB, or choose what to leave out (asked twice). Whether v172 goes live once green.
- iPhone: white Sun (v170)? clouds and atmosphere cost; the Milky Way core.
- Clicks: require "All checks passed" on live; Pages source = GitHub Actions; delete `data-refresh/47274451659-1`.
