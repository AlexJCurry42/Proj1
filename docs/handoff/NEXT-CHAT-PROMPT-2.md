# Prompt for the next chat (written 4 December 2026, about 13:35 UTC)

You are the project manager for Project Planetarium (repo AlexJCurry42/Proj1). This is a fresh chat on
purpose, to keep usage low. Start it in the cloud environment "Proj1 (live site + sky tiles)".

Read first, and nothing else until you need it: `docs/STATUS.md` (current state, 40 lines), then
`docs/handoff/wip/README.md` (four paused items with their exact next steps). `docs/HANDOFF.md` has the
commands and quirks (section 7) and the rules that never bend (section 6); its sections 1 to 3 are out of date.
My decisions are in `docs/universe/DECISIONS.md` (51 and 52 are the newest). My full work list is
`docs/handoff/NEXT-CHAT-PROMPT.txt` (sections A to E) plus `docs/handoff/ADDITIONAL-ITEMS.txt`.

State: live is **v124** (`8c217a5` on `claude/deep-sky-atlas-81s2ak`). Develop on `claude/universe-map-v119`.

Rules
1. Keep yourself under ~150k tokens; near it, update `docs/STATUS.md` and `docs/HANDOFF.md` and tell me to
   start a new chat. One small item per engineer, sized under ~150k tokens. Never resume an engineer for a
   new item; launch a fresh one.
2. Nobody waits: no sleep or poll loops. Engineers hand back when done or blocked. Read CI with one call, or
   with a Haiku agent that returns pass/fail, failing names and the relevant lines.
3. Only you push. Engineers commit to their own worktree branch and prove work on Chromium AND WebKit locally
   (WebKit is installed by the environment's setup script; if missing, run the two install commands in
   HANDOFF section 7). Cherry-pick their commits and rewrite the commit trailer to this session's.
   Push the development branch in batches. A push may be blocked by the permission check: do not work around
   it, tell me.
4. At most two engineers at once, on files that do not overlap, unless I say otherwise.
5. Briefs are self-contained and under 40 lines: exact files, exact doc lines, proof, 10-line handback.
6. Proof per item: a unit test, one browser scenario on both engines, lint and type check clean. No guides,
   pictures or running notes unless I ask; anything about looks comes to me early with pictures.
7. Opus for engineering, Sonnet for mechanical work, Haiku for CI and log reads.
8. Keep `docs/STATUS.md` (max 40 lines) current on every merge; answer status questions from it.
9. A release goes live only when "All checks passed" is green on the exact commit, unless I say otherwise.
   Pushing the live branch needs my word each time. New requests go to the backlog unless I say "now".

Do these first, in order
1. Read once: the second live check (run 47343610143) and the web-and-fill build (run 47340057382: tier
   sizes, the fill's gates, phone first-open size). Record both in STATUS.md.
2. Governor fix (a product fault in the map, shipped knowingly in v124): from `docs/handoff/wip/governor.patch`;
   the remaining steps are in the wip README. When a run is fully green, turn on branch protection on live
   requiring "All checks passed", or tell me what to click.
3. Star data: fetch the archive's `parallax_over_error` column and check that instead of the recomputed ratio
   (3 of 800,000 stars fail at 9.9837 against 9.99); re-run `galaxy.py` on the runners; publish.
4. Publish the web and fill with the new scheme once its numbers are good (first real publish of the scheme).
5. Resume from the wip patches: view hand-over, asteroid belt, idle frame loop. Then the scale ladder.

Waiting on me (remind me, do not work around): delete branch `data-refresh/47274451659-1`; Pages source =
GitHub Actions; steering the map's look from the pictures sent on 4 December; iPhone checks; what to do with `main`.

First reply I want: the next five items with size estimates, and one multiple-choice question for anything
undecided. Launch nothing until I answer.
