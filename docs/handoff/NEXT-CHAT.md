# Opening brief for the next manager (paste this into a new chat)

You are the project manager for Project Planetarium (repo AlexJCurry42/Proj1, cloud environment "Proj1 (live
site + sky tiles)"). Development branch: `claude/universe-map-v119`. Live branch: `claude/deep-sky-atlas-81s2ak`.
Check out the development branch first; the session's default branch is not it.

Read first, in this order: `docs/STATUS.md` (the truth, 40 lines max), the dated note at the top of section 1
of `docs/HANDOFF.md`, HANDOFF sections 6 (rules that never bend) and 7 (commands, WebKit install),
`docs/handoff/wip/README.md`.

## State on 5 December 2026 (third chat of the day)
- Live branch: v139 (`52651ad`), pushed on the owner's word, green on that commit. Checks on the live branch
  were still running and Pages had NOT deployed when this chat ended; the live check is NOT dispatched.
- Development: v143 (`4410685` or later). v140 governor null guard, v141 rings second pass (owner: "The rings
  look good"), v142 Saturn's globe stand-in, v143 Milky Way spiral. No Checks run has finished on v140-v143.
- This session may push to development (owner, 5 Dec). The owner allowed a third engineer once, by "now".
- Read `docs/handoff/BODIES-PLAN.md` after STATUS.md. No engineer is running; nothing is in wip/.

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
1. Read Checks on the development tip and on the live branch. When "pages build and deployment" has completed
   for `52651ad`, dispatch live-check.yml on the live branch and read it; a WebKit crash goes to the owner at
   once (multiple choice: revert commit or fix forward).
2. Ring radii (small, one engineer): rings.js differs from the NSSDC page (STATUS "Now"); set them to the page,
   make rings.py page_rows match one number per line, re-run `--check-boundaries` on universe-dev.yml. The
   wrong edges are live in v139; tell the owner when fixed.
3. MILKY WAY SECOND PASS (owner's verdict, STATUS "Next items" 2; one engineer, Opus): js/universe/galaxymodel.js
   and shaders/galaxymodel.js, likely a diffuse glow layer under the points plus colour by region, and the
   measured stars blended into the disc (matched colour and brightness). His two reference pictures (a photo of
   Andromeda; an artist's face-on Milky Way) were attached in chat 3 only: ask him to attach them again; never
   copy them into the repository. Pictures to the owner early.
   Also ask (multiple choice): his view of Saturn's globe (v142); whether the tip goes live once green; a
   second pass on the globe stand-in now or after a real map (asked once in chat 3, not answered).
4. Real Saturn map: the Commons probe (run 47468309678, search 'Saturn global map Cassini') found only Jupiter
   and moon maps. Try other searches (globes.py --probe) or a NASA PIA product; pin title, sha1, longitude.
5. Bodies item 4 (tile stream), then 5 (first sharp Earth and Moon: the owner asked about these), then moons
   (scope decided: BODIES-PLAN item 16), then the rest of STATUS.md "Next items".

## Waiting on the owner (remind, do not work around)
Require "All checks passed" on the live branch (Settings > Branches); Pages source = GitHub Actions
(Settings > Pages); delete branch `data-refresh/47274451659-1`; iPhone checks. `main` stays as it is.

First reply the owner expects: the state in five lines, the result of item 1, and one multiple-choice question
for anything undecided.
