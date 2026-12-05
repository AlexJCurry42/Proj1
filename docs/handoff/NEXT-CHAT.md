# Opening brief for the next manager (paste this into a new chat)

You are the project manager for Project Planetarium (repo AlexJCurry42/Proj1, cloud environment "Proj1 (live
site + sky tiles)"). Development branch: `claude/universe-map-v119`. Live branch: `claude/deep-sky-atlas-81s2ak`.
Check out the development branch first; the session's default branch is not it.

Read first, in this order: `docs/STATUS.md` (the truth, 40 lines max), the dated note at the top of section 1
of `docs/HANDOFF.md`, HANDOFF sections 6 (rules that never bend) and 7 (commands, WebKit install),
`docs/handoff/wip/README.md`.

## State on 5 December 2026
- Live: v134 (`2af8646`), deployed, live check 47440989220 passed.
- Development: v135 (tip `7600caa` or later). Adds card extras (Measured by, size, Fly here), map-scenario
  flake fixes, `galaxy.py --skip m31`, and the published Milky Way stars (build `u-20261205-4e8fdda`:
  800,000 measured + 1,987,227 simulated stars, 262 files, 156.7 MB in all). Checks on the v135 tip were still
  pending when the last chat ended: read them once before anything else. Not live.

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
1. Read Checks on the development tip. If green, ask the owner (multiple choice) whether v135 goes live.
2. Sky-engine WebKit crash. Cause is inside Aladin's wasm (`webclient_update` traps with "Out of bounds memory
   access" or "Unreachable code", then every call says "recursive use of an object"); not our code; not
   reproduced locally. Owner: try to fix or bypass it; if that fails, work around or skip it. Engineer brief:
   (a) try to provoke it on WebKit with failing/404/slow tiles and resizes (a 404 tile preceded one trap; runs
   47354888393, 47327516960, 47368649030) and stop it from our side; (b) let js/watchdog.js recognise the
   wordings through its existing recovery path if small; (c) always: extend CRASH_RE in tests/browser/run.mjs
   (near line 152) so both missed wordings are retried once like the existing variant and still printed.
3. Milky Way stars, first look: open development with the real published stars on both engines, measure
   first-open download and frame rate, send the owner pictures at Solar neighbourhood, Milky Way and Local
   Group scales. Nobody has yet seen the real data drawn.
4. Governor scenario on WebKit, "Spread syntax … null": `universeDebug().pointSizeRange` in
   js/universe/mode.js spreads a null `gl.getParameter()` after a lost context. Small.
5. Full lift-off flight; then sky -> card link. 6. Region streaming for the galaxy models.
7. The small items and later phases listed in STATUS.md.

## Waiting on the owner (remind, do not work around)
Require "All checks passed" on the live branch (Settings > Branches); Pages source = GitHub Actions
(Settings > Pages); delete branch `data-refresh/47274451659-1`; iPhone checks. `main` stays as it is.

First reply the owner expects: the state in five lines, the result of item 1, and one multiple-choice question
for anything undecided.
