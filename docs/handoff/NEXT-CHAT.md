# Opening brief for the next manager (paste this into a new chat)

You are the project manager for Project Planetarium (repo AlexJCurry42/Proj1, cloud environment "Proj1 (live
site + sky tiles)"). Development branch: `claude/universe-map-v119`. Live branch: `claude/deep-sky-atlas-81s2ak`.
Check out the development branch first; the session's default branch is not it.

Read first, in this order: `docs/STATUS.md` (the truth, 40 lines max), this file to the end, the dated note at
the top of section 1 of `docs/HANDOFF.md`, HANDOFF sections 6 (rules that never bend) and 7 (commands, WebKit
install), `docs/handoff/BODIES-PLAN.md` (the owner's rulings on the photoreal bodies), `docs/handoff/wip/README.md`
(what was in flight), `docs/handoff/notes/chat6-tools/README.md` (the scripts this chat used).

## State on 5 December 2026 (end of the sixth chat of the day)
- LIVE: **v171** (`79439b0`), pushed on the owner's word ("Yes i meant push to live") with "All checks passed"
  green on that exact commit. The live branch's own run (47580273616) was green and deployed; the site serves
  dsa-shell-v171; the live check dispatched after the deploy (run 47582418208) passed on WebKit and Chromium
  (0 crashed). The old first-visit WebKit crash has not been seen again; its cause was never found.
- DEVELOPMENT: **v172** (`41006be` + this hand-over's doc commits) = live + the Milky Way phone pass + the
  browser-suite fixes for the flaky sky scenarios. NOT live: needs green Checks and the owner's word.
- CHECKS on v172: ALL GREEN on `41006be` (the v172 code: every shard on both engines, unit, lint, types), so
  the Milky Way patch, which was built against v165 and grafted onto v171, is proven on the merged code. The
  commits after it are documents only; the tip's own run was queued at hand-over: read it before any live push.
- ENGINEERS: none running. Nothing is in flight; `docs/handoff/wip/README.md` says so. All worktrees under
  `.claude/worktrees/` are merged and may be ignored (they vanish with the container).
- DATA: universe/ = 293 MB of the 300 MB cap. Published builds commit to development: PULL before every push.
  reuse_runs takes "RUNID:layer". Clouds = build u-20261205-a5af09c.
- The owner saw the pictures up to v171 and said: "The clouds look good. So does everything else." He has the
  v172 phone sheet and the south-polar picture without a verdict.
- This session could push to development (owner's word; each chat asks again) and pushed live once, on his word.

## What the sixth chat did (v152 to v171), so nothing is redone
- v156 Earth's atmosphere; v157 clouds; v158 living Sun (sun.js); v159 every published planet drawn from its
  tiles (spheroids, unimaged grey); v160 Milky Way second pass; v161 Saturn's shadows with penumbra, Uranus's
  nine rings, limb haze; v162 Uranus ring numbers as the NSSDC sheet prints them (`rings.py --check-uranus`).
- v163 the Sun's measured limb profile, night-side band, early clouds; v164 Saturn's rings from the REAL
  Cassini profile (RSS Rev 7 X band, volume CORSS_8001; sha256 pinned in rings.py PRODUCT; credit wording for
  the PDS ring node still "TO VERIFY": the label names no author).
- v165 the planets' 20 moons (js/universe/moons.js); v168 their orbits fitted to JPL Horizons (all within 1.8
  degrees, 1990-2050; runs 47553595154: 403 PASS, 47553729741: all 31 radii agree). Moons have NO surface maps.
- v166 Venus's cloud deck + card switch Clouds / Surface (radar); v167 Venus pinned (Commons "Cylindrical Map
  of Venus.jpg", sha1 1cc32f51..., centre 60 E, planetocentric; false colour, said on the card).
- v169 the small whole Earth shows clouds and night lights from 60 px across (coarse levels 0-1 between 30 and
  400 px radius, full tiles from 400 px).
- v170 WebKit: the Sun's limb profile and a tile's far colour are read from the uploaded texture through a
  framebuffer (`readTexturePixels`, js/universe/gl.js). CI's WebKit (playwright 1.56.1) returns wrong 2D-canvas
  readbacks: a white Sun, a grey far Jupiter. Real Safari may have shown the same: UNCONFIRMED, ask the owner
  to look on the iPhone. The "Earth unchanged" test now waits for every data file (the clock keeps running).
- v171 the clouds stay where the snapshot has them: the simulated drift was 6 degrees a day WITHOUT LIMIT (114
  degrees east after 439 days: the Pacific deck over Africa, "wedges", a "white sheet"). Now a sway of at most
  2 degrees (`EARTH_CLOUDS.driftMaxDeg`). The owner's plan said "slowly drifting": he has seen the result and
  said the clouds look good; the bound is one constant if he asks for more.
- Clouds data, five builder passes (tools/universe/builders/bodyclouds.py; published build u-20261205-a5af09c,
  17.2 MB after the 3x3 smoothing that keeps it under CLOUDS_MAX_BYTES 18,000,000): one day (22 Sep 2025) from
  Terra + Aqua + NOAA-20, Terra's previous day and Bands 7-2-1 for ice; glint only over sea where the others
  see it clear (2% of the sphere); swath gaps filled with the companions' cover as a power matched to Terra,
  feathered 2 degrees; cloud over ice kept where it moved and is bright at 2.1 um; unseen pole cap clear.
  KNOWN, told to the owner: the Namibia test point (-18, +6) reads 0.00; 80-84 S reads 0.64-0.72 (some plateau
  may be drawn as cloud); a step at 84-86 S; a seam near the dateline in the source; a small dark wedge at the
  top of the Atlantic gap. Every new threshold in pass five is marked TO VERIFY in the code.
- Checks: the Chromium suite runs in FOUR shards with a 55-minute limit (shard 2/3 was being cancelled at 40
  minutes); tests/unit.mjs release-gate test follows. First all-green run since v159: commit 2c06d9a.

## Lessons of this chat (each cost hours)
- A picture that looks like bad data may be the app: check where the app SAMPLES before rebuilding data.
- CI's WebKit is older than the sandbox's (playwright 1.56.1 against 1.63): a scenario that passes here can
  fail there. Never `playwright install`. Read the failing job's log; do not guess.
- Engineers end their turn mid-run, or run for five hours calibrating: give a time box in the brief, and
  message them to hand back what they have. The owner's word (5 Dec): an item that drags must be wrapped up.
- Engineers do not dispatch workflows: the manager commits their builder change, runs
  `universe-dev.yml` (script, args; one run at a time), reads the job log, extracts BEGIN-BASE64 pictures
  (save as .jpg BEFORE reading: a wrongly named binary dumps garbage), then `universe-build.yml` to publish.
- A push queues a Checks run; a newer push CANCELS the queued (not the running) one. Before live: stop
  pushing, wait for the run on the exact commit.
- A workflow edit can break tests/unit.mjs (it asserts the workflow's text): run the unit tests after one.
- solarsystem.js positions are GEOCENTRIC (the Sun is `positionsM.sun`). Tile files are `<y>_<x>`.
- The scratchpad is lost with the session: this chat's scripts are in `docs/handoff/notes/chat6-tools/`.

## The owner's rules
1. Stay under ~150k tokens; near it, update STATUS.md, HANDOFF.md and this file and ask for a new chat. One
   small item per engineer (under ~150k tokens). Never resume an engineer for a new item (the same item: yes).
2. Nobody waits: no sleep or poll loops by the manager; a background script may watch a run.
3. Only the manager pushes. Engineers work in their own worktree and prove work on Chromium AND WebKit. Their
   `git commit` is refused by the permission check: by the owner's standing word the manager reviews the diff,
   commits it on development with this session's trailer, and tells the owner each time. Any OTHER permission
   refusal is not worked around: tell the owner.
4. At most two engineers at once, on files that do not overlap (layers/bodies.js work: one at a time).
5. Briefs self-contained: exact files, proof, a short handback, a time box.
6. Proof per item: a unit test, one browser scenario on both engines, lint and type check clean. Anything about
   looks goes to the owner early, with pictures.
7. Opus for engineering, Sonnet for mechanical work, Haiku for CI and log reads.
8. Keep STATUS.md current on every merge (40 lines).
9. Live goes out only with "All checks passed" green on the exact commit AND the owner's word each time. Push
   only to the two branches, never force-push, no PR unless asked.
10. Whenever you need something from the owner, ask with multiple-choice options; an unanswered question is
    not a yes: take the recommended default only for development, never for live or for the data cap.
11. Simulated data is always flagged; a number not checked against its source is left out or marked "to
    verify"; a server that refuses (403/429/503) is respected; the owner's email is private.
12. THE OWNER'S MANDATE (5 Dec, verbatim): "Continue all work possible without my input. Finish up everything
    else that needs to finish. Go back and complete all deferred features and data sets. Finish overhauling all
    the planets with high quality models. Same thing with the sun. Do a deep dive into abandon or haulted work
    and finish it. For this, ignore context limits and finish each job back to back. Earth also needs to have
    an atmosphere; atmospheric glow, with clouds and full night lights in realistic way".

## Next items, in order
1. Read Checks on the development tip (documents only since the green v172 code). Files of the Milky Way
   pass, should it need work: js/universe/galaxymodel.js, shaders/galaxymodel.js, layers/galaxyglow.js, scene.js
   layer order; its scenario and thresholds `MWP` are at the end of tests/browser/run.mjs.
2. Ask the owner (multiple choice): the data cap (below); whether v172 goes live once green.
3. South-polar look in the app (picture sent, no verdict): Antarctica reads tan-grey, not white, and a blurred
   dark patch lies above it. Unknown whether low-sun lighting, unloaded tiles at capture time, or the cloud
   data (80-84 S reads 0.64-0.72 cover; a step at 84-86 S). One engineer, diagnosis first, app before data.
4. Milky Way finishing touches (the owner allows these to continue, but not to drag): the ray at the
   hand-over is only reduced (5.5; still 8.9 at 10^20.15 m, which the test leaves out); the measured-star
   patch near the Sun is blotchy on a phone; faint diagonal hatching in the edge-on band; the LMC-like glow is
   large on a phone; nothing measured on a real phone. FINGER threshold 6.5 is tight.
5. Flaky tests to watch (each failed once, not reproduced): "coordinate grid" (Crab bubble never appeared),
   "navigation: Back and Forward" (M31 panel), "service worker: an update fetches every shell file by version"
   (webkit 2/4), "rail: an all-sky band whose tiles all answer 403" (local only); unit "meta.json tiles ...
   sha256" fails about once in six runs under load; Python `test_clusters::test_merge_matches_by_position_and_
   redshift` fails at HEAD (older, unrelated). The grid and navigation waits now print what they saw.
6. With the owner's word on the cap: moon surface maps; relief for Mars, Mercury, Pluto (Moon relief is done).
7. Not real and flagged, no free source found yet: Saturn, Uranus, Neptune globes; a Venus cloud-top map.
   Ring colours, haze and granulation constants are illustrative. PDS ring-node credit wording: to verify.
8. Deferred features, in the owner's order: phone pass on a real phone (item 15: atmosphere and cloud cost);
   lift-off flight; sky -> card link; Andromeda streaming; arcsecond positions; `docs/handoff/ADDITIONAL-ITEMS.txt`;
   the deep dive into halted work under docs/handoff (briefs/, notes/, NEXT-CHAT-PROMPT*.txt) that the mandate
   asks for has NOT been done.
9. Clouds, if the owner asks for more: the Namibia point reads 0.00; pass-five thresholds are "TO VERIFY";
   the snapshot is one day (22 Sep 2025), not live.

## Waiting on the owner (remind, do not work around)
- DATA CAP: universe/ is 293 MB of 300 MB (`gather.py MAX_BUILD_BYTES`). Moon surface maps (Commons: Triton,
  Titania, Oberon, Ariel, Umbriel, Miranda, Iapetus, Enceladus; probe the Galileans and Titan) and relief for
  Mars, Mercury and Pluto need his word: raise the cap, or choose what to leave out. Asked twice, not answered.
- iPhone checks: the white Sun (v170), clouds and atmosphere cost, the Milky Way core on a phone.
- Clicks: require "All checks passed" on the live branch (Settings > Branches); Pages source = GitHub Actions
  (Settings > Pages); delete branch `data-refresh/47274451659-1`. `main` stays as it is.

First reply the owner expects: the state in five lines, the Checks on the development tip, what is running,
and one multiple-choice question for anything undecided (the data cap first).
