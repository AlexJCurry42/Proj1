# Foundation: build pipeline job (stage 1)

Worktree /home/user/Proj1/.claude/worktrees/agent-a4905ca7e1fe99075, branch foundation-2,
commit c7caf21 rebased on origin/claude/universe-map-v119 (ff76f55). NOT PUSHED: the session's
permission classifier refused `git push origin HEAD:claude/universe-map-v119` (twice this session).
So the workflow change is not on GitHub and the build (step 4) was NOT dispatched.

## Done (committed, tested locally)
1. tools/universe/gather.py: sources in rising precedence: published build (universe/meta.json:
   credits/accuracy/nr from it) < reused runs (--source DIR[:layers], later over earlier, their
   manifest fragments) < this run's builder output (--fresh). A layer is taken whole from one
   place; credits/accuracy/nr looked up in the file's own place first, then others by precedence;
   a cited credit nobody gives stops the build. Writes OUT/<build>/ + manifest-gathered.json for
   assemble, this run's side files to OUT/extras/.
2. Landmarks (builders/landmarks.py): arXiv asked once for all abstracts (one request, one attempt,
   never again after a refusal); NED failure or arXiv refusal = "unavailable": item kept as last
   verified from the published landmarks.json (`verified` date = item's own or the published
   build's date), listed in `not_reverified` (envelope and manifest); only a contradiction drops.
   Never-verified entries are left out. Every item now carries `verified`.
3. Build ids: builders write u-00000000-0000000; gather restamps every file (header/envelope
   `build` only; points/records/items unchanged, re-decoded) to u-<UTC date>-<7 hex of the
   content with build blanked>, and sets `reused_from` on files carried from another build.
4. Workflow: input `reuse_run` -> `reuse_runs` ("RUNID[:layer,...]" space-separated), scripts may
   be empty; new step "Gather the build and give it its id"; the old reused-file id step removed.
Tests: `python -m unittest discover -s tools/universe/tests -t .` 8 OK (precedence, credit
fallback, restamp, id stability, missing credit fails, landmarks: all-unavailable keeps 16 with
date 2026-12-03, a NED contradiction drops 3c-273). Local end-to-end (published + fixture fill +
fixture localvolume) through gather, assemble and check_build.mjs passed. unit.mjs 91/1 (known),
eslint clean.
web_fill.py stage module NOT added: fill.py has no build(ctx), and the workflow does not use build.py.

## To finish (needs someone allowed to push)
Push c7caf21, then dispatch universe-build.yml on claude/universe-map-v119 with
  scripts = tools/universe/builders/clusters.py; tools/universe/builders/landmarks.py; tools/universe/builders/localvolume.py
  reuse_runs = 47208503555:web_fill
  publish = true
(web_real then comes from the published build with its DESI/SDSS credits from meta.json; the fill
run's own copy of the real tiers is not taken.) Check: gather table, landmarks "16 items",
assemble + check_build ok, simulated true only on web_fill.
