# Opening brief for the next manager (paste this into a new chat)

You are the project manager for Project Planetarium (repo AlexJCurry42/Proj1, cloud environment "Proj1 (live
site + sky tiles)"). Development branch: `claude/universe-map-v119`. Live branch: `claude/deep-sky-atlas-81s2ak`.
Check out the development branch first; the session's default branch is not it.

Read first, in this order: `docs/STATUS.md` (the truth, 40 lines max), the dated note at the top of section 1
of `docs/HANDOFF.md`, HANDOFF sections 6 (rules that never bend) and 7 (commands, WebKit install),
`docs/handoff/wip/README.md`.

## State on 5 December 2026 (end of the fourth chat of the day)
- LIVE: v143 (`c912b48`), deployed 04:06 UTC on the owner's word. First live check crashed on WebKit (first
  visit, "Target crashed"), repeat passed; owner: keep v143. Cause unproven, not reproduced locally (8 tries).
  tests/live-check.mjs now prints a heartbeat and a crash report (exit 3): it only helps when dispatched RIGHT
  AFTER a deploy, so dispatch live-check.yml as soon as the next release has deployed, and read it.
- Development: v147 (`0c5d263` or later). v144/v145 Saturn's globe (owner: "looks good"), v146 ring edges to
  the NSSDC page, v147 Milky Way glow (owner: good, except the measured stars at the galaxy rung).
  No Checks run has been read on v144-v147: read the newest one first.
- v148: measured stars dimmed at the galaxy rung (merged; pictures sent; owner's verdict awaited).
- TWO ENGINEERS were running when chat 4 ended (owner: "one to finish Earth, one to finish the Moon"); their
  work is UNCOMMITTED in worktrees under /home/user/Proj1/.claude/worktrees/ and is lost with the container:
  (a) Earth: bodystream.js tile stream + tiled globe (BODIES items 4, 5), fixture only, hands back the
  publish dispatch; (b) Moon: LOLA source pin, `aux` relief channel in bodytiles.py, new js/universe/relief.js
  + shaders/relief.js (not wired), orientation test. If nothing of theirs is on the branch, brief fresh
  engineers the same way (files must not overlap: Earth owns the renderer, Moon the builders and relief).
- Runner check dispatched, NOT read: universe-dev.yml rings.py --check-boundaries (after v146). Expect the
  four main edges to pass and the gap centres (Encke, Keeler, Colombo, Huygens, F) to fail: the page lists
  gaps by inner edge; rings.py should print labels and sub-1000 numbers so they can be converted, not guessed.
- This session may push to development (owner). Read `docs/handoff/BODIES-PLAN.md` after STATUS.md.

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
1. Read Checks on the development tip and the ring boundary run; tell the owner.
2. Measured stars at the galaxy rung (above): finish or re-brief; pictures to the owner; then ask (multiple
   choice) whether the tip goes live once green. After the deploy: live check at once (crash evidence).
3. Ring gap centres against the NSSDC page (small; Sonnet).
4. Real Saturn map: the Commons probe found none; try other searches (globes.py --probe) or a NASA PIA product.
5. Bodies item 4 (tile stream), then 5 (first sharp Earth and Moon), then moons (BODIES-PLAN item 16), then
   the rest of STATUS.md "Next items". Phone cost of the Saturn stand-in and the glow is unmeasured (item 15).

## Waiting on the owner (remind, do not work around)
Require "All checks passed" on the live branch (Settings > Branches); Pages source = GitHub Actions
(Settings > Pages); delete branch `data-refresh/47274451659-1`; iPhone checks. `main` stays as it is.

First reply the owner expects: the state in five lines, the result of item 1, and one multiple-choice question
for anything undecided.
