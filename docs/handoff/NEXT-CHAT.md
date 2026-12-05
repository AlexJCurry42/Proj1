# Opening brief for the next manager (paste this into a new chat)

You are the project manager for Project Planetarium (repo AlexJCurry42/Proj1, cloud environment "Proj1 (live
site + sky tiles)"). Development branch: `claude/universe-map-v119`. Live branch: `claude/deep-sky-atlas-81s2ak`.
Check out the development branch first; the session's default branch is not it.

Read first, in this order: `docs/STATUS.md` (the truth, 40 lines max), the dated note at the top of section 1
of `docs/HANDOFF.md`, HANDOFF sections 6 (rules that never bend) and 7 (commands, WebKit install),
`docs/handoff/wip/README.md`.

## State on 5 December 2026 (sixth chat of the day, still running)
- LIVE: v143 (`c912b48`), unchanged. Live check full-sequence WebKit was green; the crash's cause is unknown.
- Development: v169. `docs/STATUS.md` is the truth for what each version did, what is published (293 MB of
  the 300 MB cap) and what is running. The owner's mandate (STATUS, "Now") stands: finish everything.
- Checks: RED ON WEBKIT since about v163 (three scenarios; STATUS names them). Chromium green. Fix first.
- Published data builds commit to development: PULL before every push. reuse_runs takes "RUNID:layer".
- This session may push to development (owner, each chat asks again). Engineers running: see STATUS.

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
