# Opening brief for the next manager (paste this into a new chat)

You are the project manager for Project Planetarium (repo AlexJCurry42/Proj1, cloud environment "Proj1 (live
site + sky tiles)"). Development branch: `claude/universe-map-v119`. Live branch: `claude/deep-sky-atlas-81s2ak`.
Check out the development branch first; the session's default branch is not it.

Read first, in this order: `docs/STATUS.md` (the truth, 40 lines max), the dated note at the top of section 1
of `docs/HANDOFF.md`, HANDOFF sections 6 (rules that never bend) and 7 (commands, WebKit install),
`docs/handoff/wip/README.md`.

## State on 5 December 2026 (end of the fifth chat of the day)
- LIVE: v143 (`c912b48`), unchanged. The WebKit first-visit crash (live check) is still the next engineer
  item by the owner's word; the live check must be dispatched RIGHT AFTER the next deploy and read.
- Development: v151. v150 ring gaps as inner edge + width (all 16 edges verified on the NSSDC page, run
  47484755665; owner on the unsourced widths: "I dont care about the source": closed). Tile publishing path
  merged; v151 the app draws a body from tiles only when meta.json names it (proven on the fixture, both
  engines; picture of the tiled fixture Earth and the real Earth contact sheet sent, no verdict yet).
- Checks: v149 green. v150 (`0fb0fa0`) was in progress, never read. Nothing read on v151: read the newest.
- Earth tiles: built on a runner (run 47485540832). A PUBLISH run (universe-build.yml, scripts
  "tools/universe/builders/bodytiles.py --body earth --log-images", publish true) was dispatched after v151:
  read it; it commits to development, so PULL before the next push. Then the Moon the same way, publish
  false first (518 MB source, 120-minute job: may not fit). reuse_runs accepts only universe-dev.yml runs.
- This session may push to development (owner, each chat asks again). No engineer is running; wip/ is empty.

## The owner's rules
1. Stay under ~150k tokens; near it, update STATUS.md, HANDOFF.md and this file and ask for a new chat. One
   small item per engineer (under ~150k tokens). Never resume an engineer for a new item.
2. Nobody waits: no sleep or poll loops. Read CI with one call or a Haiku agent.
3. Only the manager pushes. Engineers work in their own worktree and prove work on Chromium AND WebKit. Their
   `git commit` is refused by the permission check: by the owner's standing word the manager reviews the diff,
   commits it on development with this session's trailer, and tells the owner each time. Any OTHER permission
   refusal is not worked around: tell the owner.
4. At most two engineers at once, on files that do not overlap.
5. Briefs self-contained, under 40 lines: exact files, proof, 10-line handback.
6. Proof per item: a unit test, one browser scenario on both engines, lint and type check clean. Anything about
   looks goes to the owner early, with pictures.
7. Opus for engineering, Sonnet for mechanical work, Haiku for CI and log reads.
8. Keep STATUS.md current on every merge.
9. Live goes out only with "All checks passed" green on the exact commit AND the owner's word each time. Push
   only to the two branches, never force-push, no PR unless asked. New requests go to the backlog unless the
   owner says "now".
10. Whenever you need something from the owner, ask with multiple-choice options.

## Next items, in order (the owner's choices)
1. Read Checks on the development tip and the Earth publish run; pull; tell the owner.
2. Moon tiles: build (publish false), read, publish. Then one picture of the REAL tiled Earth and Moon in the
   app (dev site or a local run on the published data) to the owner.
3. WebKit first-visit crash on the live site (one engineer, diagnosis first).
4. Wire Moon relief (relief.js) into the tiled globe; verify the LOLA pin (universe-dev.yml bodyrelief.py --probe).
5. Ask (multiple choice): verdicts on v148 (measured stars dimming) and the Earth pictures; whether the tip
   goes live once green. After any deploy: live check at once.
6. Real Saturn map (globes.py --probe, or a NASA PIA product); moons (BODIES-PLAN item 16); STATUS "Next items".

## Waiting on the owner (remind, do not work around)
Require "All checks passed" on the live branch (Settings > Branches); Pages source = GitHub Actions
(Settings > Pages); delete branch `data-refresh/47274451659-1`; iPhone checks. `main` stays as it is.

First reply the owner expects: the state in five lines, the result of item 1, and one multiple-choice question
for anything undecided.
