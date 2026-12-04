# Phase 0 audit: running note

Worktree /home/user/Proj1/.claude/worktrees/agent-a9d1b4272a476d166, ff to spec-base b2af258.
Scratch: scratchpad/audit/ (common.mjs, shots.mjs, webgl.mjs, perf.mjs, formreload.mjs, plx.mjs, joblogs.sh, logs/).

## Facts verified
- dev b2af258 (claude/universe-map-v119 = spec-base); live 47359c0 (claude/deep-sky-atlas-81s2ak, default branch),
  ancestor of dev; 21 commits between. Both sw.js VERSION dsa-shell-v122. Deployed: GitHub deployments API
  lists 47359c0 to github-pages at 2026-12-03T23:37:05Z. Pages builds/pages API refused by proxy (403).
- Branch protection on live: "Branch not protected" (404) -> the gate is not binding; a09c74d (webkit FAIL in
  47215892074) was deployed anyway (deployments list).
- Local: unit 93 pass / 1 fail (shell lock, expected); eslint v10.1.0 clean; tsc 7.0.2 exit 0 (70 js files in list).
- CI: live 6ce757d run 47219489376 all green (78/78 both engines); live data refresh 47359c0 via
  47226158417 green. Dev: 47244162734 (f7836fb), 47221916154 (1eb5832), 47246732170 (315e785) all webkit red:
  LMC brightness (universe map), SW slow-network reload 9.0-9.5 s; 315e785 also flight survey settle.
  Chromium 80/80 green on all three. Unit fails only shell lock.

## Done
- Screenshots live 6 sizes x 10 states: scratchpad/audit/shots-live (all looked at), report.json.
- WebGL2 repro live + dev: scratchpad/audit/webgl. --disable-es3-apis does NOT remove WebGL2 here.
- Search Enter without engine reloads page to "/?" (formreload.mjs, run).
- SIMBAD parallax: -2.5 mas -> "-400.0 pc (from parallax)" (plx.mjs, run).
- NAVIGATION-AUDIT.md drafted.

## DONE (pushed fe7dd18 to claude/universe-map-v119, rebased on e29b86c; docs only)
- docs/ROADMAP-IMPLEMENTATION.md (297 rows: E17 P165 M85 B30; defects D1-D7; owner list O1-O12),
  docs/BASELINE.md, docs/NAVIGATION-AUDIT.md, docs/baseline/ (66 jpg, 2.2 MB).
- HEAD run 47247690499 (b2af258): unit 93/1 (lock), chromium 80/0, webkit 78/2 (LMC; SW reload 9232 ms) + one
  renderer-crash retry. perf-live.json, perf-dev-universe.json in scratchpad/audit.

## Deferred
- Gate run on fe7dd18 not waited for (docs only; the push's Checks run was still pending at hand-back).
- No local WebKit: the WebKit SW reload regression and LMC failure are classified "unresolved".
- Scratch scripts (shots/webgl/perf) not committed: PM to decide whether they become tools/.
- Health-check failure 47044131410 listed, not read.
