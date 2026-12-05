# READ THIS FIRST (4 December 2026, 13:15 UTC): this file is partly out of date

`docs/STATUS.md` is the current state (v124 is LIVE at `8c217a5`). The owner's working rules are decision 51
in `docs/universe/DECISIONS.md`; his full work list is `docs/handoff/NEXT-CHAT-PROMPT.txt` plus
`docs/handoff/ADDITIONAL-ITEMS.txt`; paused work is in `docs/handoff/wip/`. Sections 1 to 3 below describe
the morning of 4 December and are kept for their commands (section 7) and rules (section 6). Changes since:
the cloud environment to use is "Proj1 (live site + sky tiles)" (it installs Safari's engine by setup script
and can reach the live site); CI runs in shards (`SHARD=i/n`); one job "All checks passed" is the check to
require; data files keep their path across publishes (`tools/universe/publish.py`); engineers' commits carry
their own model's trailer, which the manager rewrites to the session's trailer when cherry-picking.
The session can push only to the development branch without the owner's word; live was pushed on his word.

# Hand-over: state on 4 December 2026, about 11:50 UTC

Written by the project-manager session when the owner moved to a new chat. Read this first, then
`docs/universe/DECISIONS.md` (the owner's decisions 1 to 47; it wins over everything), `docs/MASTER-SPEC.md`
(the governing specification) and `docs/ROADMAP-IMPLEMENTATION.md` (the progress ledger, 297 rows).

## 1. Where the two branches stand
> **5 December 2026, end of the sixth chat: LIVE is v171 (`79439b0`, live check green on both engines);
> development is v172. Read `docs/handoff/NEXT-CHAT.md` (complete: what was done, lessons, next items) and
> `docs/STATUS.md`. The manager's scripts are in `docs/handoff/notes/chat6-tools/`.**
> Earlier note (still true for its quirks): sections 1 to 3 below are history. At that time live was v143 (`c912b48`) and development v151; the photoreal bodies plan is `docs/handoff/BODIES-PLAN.md`. Quirks learned:
> engineer worktrees start on an old commit (brief them to check out the development branch first); a new
> js module must be added to sw.js SHELL and jsconfig.json "files" at merge; the dev-run log carries
> pictures as base64 between BEGIN-BASE64/END-BASE64 lines (`--log-images`);
> run one browser suite at a time per worktree (two at once delete each other's engine-test.html); do not set
> `UNIVERSE_DATA_DIR` for the whole 'universe map' filter (the galaxy fixture breaks the Local Group scenario);
> every merge of shipped code needs a VERSION bump in sw.js and js/version.js plus `node tools/shell-lock.mjs`;
> a push cancels the queued Checks run, so batch pushes and read Checks only on the final tip; a failed
> universe-build run uploads nothing, so `reuse_runs` cannot reuse it; a publish run commits to the branch, so
> pull before the next push; engineers' `git commit` is refused by the permission check (the owner's standing
> word: the manager reviews the diff, commits it, and says so); engineers' worktrees die with the session, so
> unfinished work is saved as a patch under `docs/handoff/wip/`; an engineer's patch is diffed against ITS base, so apply with `git apply --3way` and, in tests/unit.mjs and tests/browser/run.mjs, keep both appended blocks and restore the `});` between them; universe-build.yml `reuse_runs` accepts only universe-dev.yml runs (not a universe-build run); dispatch the live check only after "pages build
> and deployment" has completed.

- **Live** = `claude/deep-sky-atlas-81s2ak` (default branch; GitHub Pages deploys every push): commit
  `427b922`, **v123**. The map of the universe is on it only behind the development switch `?universe=1`.
- **Development** = `claude/universe-map-v119`: head `5392038` plus this hand-over commit. Live is an
  ancestor, so a release is a fast-forward. `sw.js` VERSION and `js/version.js` say **v124** (never deployed).
  Shell files changed after the v124 lock was recorded (`a75ea1e`), so the unit test "shell code never changes
  under an unchanged VERSION" fails on the head; that one failure is expected until the lock is re-recorded.
- On development and not live: the navigation system (`js/navstate.js`, `js/commands.js`, arbiter in
  `js/cameraowner.js`; guide `docs/how-it-works/navigation.md`), the Moon position fix, and in the map: Solar
  System scene, nearby and naked-eye stars, small bodies, spacecraft, Earth and Moon globes, the galaxy-model
  drawing layer (proven on a synthetic fixture only), the light renderer and loading in stages (HDR
  accumulation, measured exposure, asinh composite, Slice and "Real data only" in the legend, decode workers,
  device tiers, governor, `dsa-universe` cache in `sw.js`), data build `u-20261204-d444c1e` (about 130 MB).
- All engineer worktrees were clean and fully pushed when stopped. Nothing is unpushed anywhere.

## 2. Release v124: not released, and why
Owner's ruling (decision 44): fix first; both engines green on the exact commit before going live.
- Checks run `47297470238` on `a75ea1e`: Chromium all pass; **WebKit 89 passed, 2 failed**:
  1. "navigation: Back and Forward restore the view and the selection; pans never add history": "Forward to
     M42: timed out". First time the navigation scenarios ran on WebKit. Unknown whether Forward really fails
     on Safari (product bug) or the scenario assumes Chromium behaviour.
  2. "watchdog: after the user's band became the base, a sky with no layer is rescued": "never rescued;
     first tile 5702 ms". Passed on WebKit before the navigation series (run `47286159874`). Regression or a
     slow runner: not determined.
- The navigation engineer pushed `0a69146` ("Search flights land exactly on their target; diagnostics for
  two WebKit failures") and was stopped while waiting for a WebKit run. No run containing it has finished.
- The renderer's work (`8274910`..`5392038`) has **never run on WebKit**. Checks `47326315079` on `5392038`
  was queued at hand-over: read its WebKit job first.
- To release: get one Checks run green on both engines on the head, then `node tools/shell-lock.mjs --force`
  (v124 was never deployed, so no new number is needed), unit, lint, typecheck, push to development, wait for
  green on that exact commit, fast-forward live, read the live-branch run to the end, dispatch "Live check".

## 3. What remains, in order, with its definition of done
Definition of done for every item (specification section 14, shortened): works in the existing app (behind
a flag where fitting); loading, empty, unsupported, error, stale and offline states; keyboard, touch and
responsive; sources, units, frames and uncertainty shown; inputs validated, resources bounded, cleanup;
deterministic tests and browser scenarios pass on **both engines**, real-device gaps recorded; old links,
data formats and the service worker still work; licences and privacy met; docs and ledger updated; rollback
by flag or previous release. Owner's deliberate exceptions: animations ignore the OS reduce-motion setting
(decision 30); paperwork is batched per release (section 5).
1. **v124** (section 2). Done = green on both engines on the exact commit, live check passes, version shown.
2. **Renderer on WebKit.** Done = its scenarios pass on WebKit; half-float fallback exercised; pictures
   reviewed by the owner (he asked to steer the look early). Requests from the journey side in
   `docs/universe/JOURNEY.md` "For the renderer stream" (region files by eye position) are unbuilt.
3. **Milky Way and Andromeda star data** (decisions 23, 38, 42, 43). Brief `docs/handoff/briefs/BRIEF-galaxy.md`,
   note `docs/handoff/notes/galaxy.md`. Contract, fixture, builder and validation are pushed; sample run
   `47324868335` tripped a RUWE rounding check, fixed in `3e5f1dd`. Next: full run on runners
   (`docs/handoff/galaxy-dispatch.sh`), give the run id to the manager, who publishes. Done = about one
   million real stars across both galaxies, the rest simulated and flagged, Andromeda depth marked modelled,
   validation passes, first tier of the four layers about 1 MB, total about 40 MB.
4. **Publishing without rewriting unchanged data, then the fill rebuilt** (decisions 45, 46). Brief
   `docs/handoff/briefs/BRIEF-fill2.md`; the engineer had not started. The completeness map lives in the
   artifact of run `47260637072`, **which expires 2026-12-07 03:51 UTC: preserve it first.** Done = an
   unchanged layer keeps its bytes and address across publishes; fill split at the real web's tier edges; a
   phone's first open of the map about 12 MB (31.2 MB today); fill gates pass on the real map.
5. **Cleaning old builds out of history** (decision 46): only after item 4, with nobody pushing, and only
   after telling the owner exactly which branches are rewritten and getting his go-ahead at that moment. It
   is the single allowed force-push.
6. **Sky to map travel** (decisions 25, 40): the "Observed sky / 3D map" label, lift-off and landing with the
   dissolve, opening the map on the object the sky was showing, the seven-rung scale ladder, "Dive to Earth".
   The last message to the journey engineer lists the four items; nothing of it is built. Design in
   `docs/universe/JOURNEY.md`. Small pending change: `js/universe/layers/bodies.js` must not count `drawn++`
   when `pass.depthOnly` is set.
7. **Map interaction:** tap an object = fly, card, "see it in the sky" link; small map menu (Animations,
   "real data only", Slice); unit toggle (light-years default, decision 35); lookback overlay (off by default).
8. **Public switch-on of the map** (after the way home works, with a tour step); it replaces the cosmic web
   (decision 37).
9. **Specification phases 2 to 8** in its order: shell and object profiles (PP-02, PP-03), compare (PP-05),
   scale tools (PP-06), tours (PP-04), tonight planner (PP-07), offline deterministic helper only (PP-08,
   decision 39), product (PP-10). Ledger counts by workstream are in `docs/ROADMAP-IMPLEMENTATION.md` section 0.

## 4. Deferred or open
- Licence audit (`docs/LICENSE-AUDIT.md`) not started; the Easter-egg track's licence is unresolved and
  blocks commercial use (decision 33). The Easter egg in `js/timeui.js` (incl. `window.__eggWanted`) is never touched.
- About 1,190 type errors in modules not yet in `jsconfig.json`; defect D7 (sky keeps about 40 frames a
  second while idle); centre-ID scenario still calls `renderDetailPanel` directly.
- Map: the 13 Mpc Local Volume sphere reads emptier than its surroundings; Sloan Great Wall check not
  enforced; no Milky Way schematic stopgap (only a marker until item 3 publishes); red-light mode not moved
  into the composite; faint light rounds away in the 8-bit fallback; no loading indicator; higher tiers are
  not evicted on zooming out.
- Navigation: links carry view and band only (not time, selection, scene); overtaken lookups are ignored,
  not aborted; a flight now stops time-lapse and gyro tracking (owner was told, has not objected).
- Constrained reconstructions, filament spines, void catalogues, 3-D time controls: later release.
- Owner's side, still open: two repository settings that make the gate binding (Pages source = GitHub
  Actions; branch protection requiring the five checks); iPhone checks (airplane-mode start, slow-connection
  reload, map stays drawn while idle).

## 5. Owner decisions to keep in mind (full text in DECISIONS.md unless marked new)
- The manager stays on Fable; engineers are Opus subagents in worktrees; **three at a time, release work
  first** (47). The manager reviews everything and asks the owner only for real decisions, as multiple choice.
- Releases go live on the manager's judgment (29) but wait for Safari's engine (44).
- README promise "no accounts, no backend, no tracking, ever" is absolute (39).
- Simulated fill on by default, always labelled and switchable (31); sound off by default (32); animations
  always on (30); light-years by default (35); light overview first, rest on demand (36).
- **New on 4 December, not yet written into DECISIONS.md (add as 48 to 50):**
  48. Paperwork (ledger rows, guides, pictures, running-note reports) is done once per release, not per
      item. Tests and Safari proof stay per item.
  49. Ask for the owner's input early on anything about looks, with pictures, and let him steer.
  50. Safari's engine may run in the workspace: the owner approved adding `cdn.playwright.dev` and
      `playwright.download.prss.microsoft.com` to the "Default" cloud environment.
- Usage matters to the owner. `docs/handoff/notes/` shows where it went: context size times number of
  requests, and reloading context after waits longer than five minutes. Prefer short assignments, hand back
  instead of waiting on CI, batch shell steps, read excerpts.

## 6. Rules that never bend
- Push only to the two branches above; never force-push (one exception, item 5); no pull request unless asked.
- The owner's email is private: never send it to an outside service. No model names in commits beyond the
  attribution trailer the session gives.
- A server that refuses (403, 429, 503) is respected. Simulated data is always flagged. A number not checked
  against its source is left out.
- An engineer blocked by a permission check must not be worked around: tell the owner.

## 7. Commands that work, and sandbox quirks
- Checks: `node tests/unit.mjs`; `npx --no-install eslint js tests tools`; `npm run typecheck`.
- Browser suite (Chromium here): `SCENARIOS='regex' BROWSER_ENGINE=chromium bash docs/handoff/browser-run.sh`
  from a worktree root (three lock slots, 25-minute limit). Map fixture: `UNIVERSE_DATA_DIR=tests/fixtures/universe-galaxy`.
- Release: bump `sw.js` VERSION and `js/version.js` together, `node tools/shell-lock.mjs`, the three checks.
- GitHub: only `gh api` REST works (`gh pr`, `gh run` do not). Runs:
  `gh api 'repos/AlexJCurry42/Proj1/actions/workflows/checks.yml/runs?branch=<b>&per_page=5'`; job logs:
  `gh api repos/AlexJCurry42/Proj1/actions/jobs/<id>/logs`; dispatch:
  `gh api -X POST repos/AlexJCurry42/Proj1/actions/workflows/<file>/dispatches -f ref=<b> -f 'inputs[k]=v'`.
- Data: `universe-dev.yml` runs one builder and keeps an artifact for 3 days; `universe-build.yml` inputs
  `scripts`, `publish`, `reuse_runs` ("RUNID[:layer,layer]", space-separated). The manager dispatches publishes.
- One Checks run executes per branch; a newer push **replaces the queued run**, so with several people
  pushing, runs are cancelled before they start. Cancel a superseded in-progress run to start yours
  (`-X POST .../actions/runs/<id>/cancel`). The WebKit suite takes about 35 minutes.
- Read WebGL pixels with the `universeReadPixels` hook, never from page screenshots (a slept canvas reads
  empty on WebKit).
- The sandbox cannot reach the live site, astronomy hosts, NASA image servers or CI artifact storage; real
  sources run on GitHub's runners. Scratch files never go in the repository.
- **WebKit runs locally** once installed: with the two hosts allowed, `node /opt/node22/lib/node_modules/playwright/cli.js
  install webkit` then `... install-deps webkit` (about 10 minutes) worked in the old session, and a launch
  reported WebGL2 and half-float buffers available. A new container starts without it: run both again. The
  browser suite has not yet been run with `BROWSER_ENGINE=webkit` here; try that before a CI round trip.
- Live check: dispatch `live-check.yml` with `-f 'inputs[engine]=webkit' -f 'inputs[repeat]=8'`; a crash or failed step prints `==== CRASH REPORT` / `==== FAILURE REPORT` (timeline, ms since navigation) in the job log, all runs in artifact `live-check-<engine>` (14 days).
  Locally: serve the worktree on 127.0.0.1, then `LIVE_URL=http://127.0.0.1:PORT/ BROWSER_ENGINE=webkit node tests/live-check.mjs`; `LIVE_CHECK_FAIL_AT=<step>` forces a report without a crash.
- The usage limit stops all engineers together (six times in 31 hours). Work is saved; start again after the reset.

## 8. What moved here from the old session's scratchpad
`docs/handoff/COMMON-BRIEF.md` (the brief every engineer read first; its scratchpad paths are dead, use the
paths in this file), `docs/handoff/browser-run.sh`, `docs/handoff/CONTRACT-UPDATES.md` (map contract changes
U1 to U7), `docs/handoff/briefs/` (galaxy data, fill and publishing, renderer, journey, standards),
`docs/handoff/notes/` (every engineer's running note: evidence, run ids, decisions, deferred lists),
`docs/handoff/galaxy-dispatch.sh`. Subagents of the old session cannot be resumed from a new chat: start new
engineers from the briefs and notes.
