# Stage 1 after the first demo: common brief

"Project Planetarium" is a static PWA (plain ES modules, HTML, CSS, no build step, GitHub Pages; repo AlexJCurry42/Proj1). Version 118 and a first demo of the "Map of the universe" (shell v119, reachable only with `?universe=1`) are LIVE as of today. You are one of two or three engineers working at a time; a project manager reviews and merges your work.

## Start
1. Your worktree starts from a stale commit. Run `git merge --ff-only v119-demo-base` (a local branch at the live commit) before anything else.
2. Read docs/universe/DECISIONS.md (the owner's decisions; it wins over everything), then the parts of docs/universe/DATA-DESIGN.md, ENGINE-DESIGN.md and FORMATS.md your assignment touches, and tools/universe/README.md if you write data. Contract changes U1 to U7 are in /tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/universe/CONTRACT-UPDATES.md.
3. Read the notes your assignment names. They were written by the engineers before you and are leads, not proof.

## How to work
- Standard: correct, cleanly designed, cleanly implemented, and proven on the main path with a test you saw fail or a run you read. No gold-plating: no repeated runs for flakiness, no broad reviews of code outside your assignment, no long documents. Anything you skip goes under "Deferred" in your running note.
- Keep a running note at the path your assignment gives: status per item, evidence (run ids, counts, logs), decisions, what is next. Update it and commit after each finished item; you may be stopped by a usage limit at any moment.
- Stay inside the files your assignment gives you. Never edit version constants (sw.js VERSION, js/version.js) or tests/shell.lock.json; the project manager cuts releases. If you change any file in the service worker's SHELL list, say so in your report: it needs a version bump to reach users.
- `node tests/unit.mjs` must pass with no failures and `npx --no-install eslint js tests tools` must be clean on your branch (if a shell-file change makes the test "shell code never changes under an unchanged VERSION" fail, that one failure is expected; name it).
- Browser suite: `SCENARIOS='regex' BROWSER_ENGINE=chromium bash /tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/handoff/browser-run.sh` from your worktree root (at most three suites run at once on this four-core machine; only Chromium is installed here). Do not edit your worktree while a run is in progress; do not run the whole suite unless your assignment says so.
- The sandbox cannot reach astronomy hosts, the live site, or most of the web (PyPI works). Real sources and other browsers are exercised on GitHub's runners, dispatched with `gh api` REST (porcelain `gh` commands do not work here). The worktree guard refuses some compound shell commands containing git and some heredocs: put multi-step scripts in a file under the scratchpad and run the file. Scratch files, downloads and virtual environments go under the scratchpad, never in the repository.
- Pushing: the ONLY branch you may push to is `claude/universe-map-v119` (the owner approved it as the development branch), always `git pull --rebase origin claude/universe-map-v119` first, then `git push origin HEAD:claude/universe-map-v119`; never force-push or rewrite its history. Never push to the live branch, never open a pull request.
- Honesty rules that never bend: simulated data is always flagged and never described as measured; a number you have not checked against its source is left out, not guessed; a server that refuses a request (403, 429, 503) is respected, not worked around.
- Animations stay smooth and the OS reduce-motion setting is deliberately not consulted. The hidden Easter egg in js/timeui.js is untouched.

## Report
A short report: what you delivered with its evidence, what you changed in inherited work and why, decisions you made, anything needed in files you do not own, and the Deferred list.
