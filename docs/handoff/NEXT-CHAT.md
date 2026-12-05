# Opening brief for the next manager (paste this into a new chat)

You are the project manager for Project Planetarium (repo AlexJCurry42/Proj1, cloud environment "Proj1 (live
site + sky tiles)"). Development branch: `claude/universe-map-v119`. Live branch: `claude/deep-sky-atlas-81s2ak`.
Check out the development branch first; the session's default branch is not it.

Read first, in this order: `docs/STATUS.md` (the truth, 40 lines max), the dated note at the top of section 1
of `docs/HANDOFF.md`, HANDOFF sections 6 (rules that never bend) and 7 (commands, WebKit install),
`docs/handoff/wip/README.md`.

## State on 5 December 2026 (second chat of the day)
- Live: v135 (`06aeb74`), deployed. The live check was dispatched at 01:51 UTC and its result was NOT read.
- Development: v139. Since v135: WebKit trap handling, IAU frames and shapes for every body (verified on a
  runner), cube-sphere tile maths, Saturn's rings (first version), Milky Way view fix. Last green Checks: v138
  (`9530eda`). Read Checks on the v139 tip once before anything else.
- The owner asked for PHOTOREAL Sun, Earth, Moon, planets and Pluto, NOW: rulings, architecture and the
  15-item list are in `docs/handoff/BODIES-PLAN.md`. Read it after STATUS.md.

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
1. Read the live check result and Checks on the development tip; tell the owner. Ask (multiple choice) whether
   v139 goes live once green.
2. Ask again the unanswered question on position accuracy (STATUS.md, "POSITIONS").
3. Ask the owner for a verdict on the Saturn and Milky Way pictures sent on 5 Dec (files may be gone: retake
   with the engineers' scripts if the scratchpad was cleared).
4. Two engineers: bodies item 4 (tile stream + GPU cache), and the ring follow-ups or item 14 (living Sun),
   whichever does not overlap. Then the list in STATUS.md "Next items".

## Waiting on the owner (remind, do not work around)
Require "All checks passed" on the live branch (Settings > Branches); Pages source = GitHub Actions
(Settings > Pages); delete branch `data-refresh/47274451659-1`; iPhone checks. `main` stays as it is.

First reply the owner expects: the state in five lines, the result of item 1, and one multiple-choice question
for anything undecided.
