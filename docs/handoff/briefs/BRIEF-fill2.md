# Assignment: publishing without rewriting unchanged data, and the simulated fill rebuilt

Read /tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/stage1/COMMON.md first, with two corrections to it:
- Step 1 base branch is `fill-base` (the development head), not v119-demo-base: `git merge --ff-only fill-base`.
- The live site is v123 (v124 is being cut today); the development branch `claude/universe-map-v119` carries the real data build (universe/meta.json; about 130 MB: web_real in 7 tiers, web_fill in 2 tiers, clusters, landmarks, localvolume, stars, small bodies, spacecraft, two pictures).

Two problems, in this order. Both are data-pipeline work under tools/universe/; nothing under js/ is yours except where item A needs the readers to agree (see A3).

## A. Every publish adds the whole build to the repository's history (do this first)
Finding (mine, verify it): the gather step restamps every file with one new content-derived build id and publishes under universe/<build>/, so each publishing run commits about 130 MB of blobs that differ from the previous build's only by the stamp and the folder name. There are six published builds in the branch history already. GitHub's limits make this unsustainable (a repository should stay well under 1 GB; this path reaches it in a few more publishes), and it also makes every user re-download every file after any publish, even when one small layer changed (the service worker is about to cache build files by URL).
What I want:
1. A layer's files are byte-identical from one publish to the next when that layer did not change, and keep the same URL, so git stores no new blob and a returning user downloads nothing for it. The design principle that must survive: a URL's bytes never change (DATA-DESIGN A2), meta.json is the only fixed path and names everything, and "one consistent set of files" is still checkable (counts, sha256, decoded hashes).
2. Propose the smallest change that achieves it (for example: per-layer content ids and folders, with meta.json's build id derived from the set; or files without a build stamp under content-addressed names). Write the proposal in your note in ten lines BEFORE building it, with what changes in FORMATS.md, gather, assemble, validate, the publish job (what it deletes: only files no longer named by meta.json), and the JavaScript readers. Then build it.
3. Readers: js/universe/data.js, upc.js and sbf.js may check the header's build against meta.json. Another engineer has unpushed work in js/universe/data.js, loader.js and sw.js (a cache keyed by the universe/<build>/ path that deletes other builds' entries when a new build's file is stored). Do not edit those files: write exactly what must change in them in your note under "For the renderer engineer" and tell me; I will route it. Keep the fixture and its generator in step.
4. Prove it: two consecutive publishing-style assemblies in a test where one layer changed leave every other file's bytes and path identical; the JS check of the build passes. Do not rewrite or prune the branch's existing history (never force-push); just stop the growth. State the measured size a publish adds when one small layer changes.
5. A publishing run for real is mine to dispatch. Give me the exact inputs.

## B. The simulated fill, rebuilt
The fill that is published was built against a stand-in completeness map. Since then:
- The real completeness map exists: run 47260637072, artifact universe-dev-out, file web/completeness.npz. THE ARTIFACT EXPIRES 2026-12-07T03:51Z. First thing in B: make sure a run that keeps it (or the file itself, through the pipeline's own reuse mechanism) outlives that date; say how.
- The real web is written at fixed tier edges 0, .05, .10, .20, .30, .40, .70, 1.0. The fill has two tiers, which caps every device at the 0.10 fraction whenever the fill is shown (real and simulated must be drawn at the same fraction), and its lightest tier alone is 20.3 MB of the 31.2 MB a phone downloads on first open. The owner's ruling (decision 36 in docs/universe/DECISIONS.md) is "a light overview first, the rest on demand", with the fill shown by default (decision 31).
What I want:
1. The fill rebuilt against the real completeness map, split at the real web's tier edges (the fill does not need the tiers above the fraction where it stops; say where and why), with a tier 0 light enough that the whole first open on a phone (every layer's tier 0) is about 12 MB or less. If the web_real tier 0 (about 10.9 MB of first open today) has to be re-cut too for that, say so; web_real's builder is tools/universe/builders/web_real.py and webreal/, and you may change its tier edges if both layers stay in step.
2. Size: the fill in total about 55 MB or less; no single file over 48 MB (both writers already refuse that).
3. The honesty rules of the fill stand: every point flagged simulated, the header and legend text unchanged in meaning, real and simulated never share a file, the hand-over between measured and simulated follows the completeness map. All of fill_validate.py's gates pass on the real map; report the numbers.
4. Run it on GitHub's runners (universe-dev.yml), read the log to the end, and give me the run id to publish.

## Yours to edit
tools/universe/ (gather, assemble, validate, meta, tiers, the fill builder and its tests, web_real's tier edges only if needed), docs/universe/FORMATS.md and DATA-DESIGN.md (the parts you change), .github/workflows/universe-build.yml and universe-dev.yml, the universe fixtures and their generator, tools/universe/README.md.
A second data engineer is working now on four new star layers (tools/universe/builders/galaxy*, tools/universe/regions.py, contract.py, FORMATS.md section 2a, a separate fixture tests/fixtures/universe-galaxy). Their layers must come through your change to publishing unharmed: read their part of FORMATS.md, do not edit their builder, and `git pull --rebase` before every push. If your change to gather/assemble alters what their builder must write, put it in your note under "For the galaxy engineer" and tell me.

## Pushing
All engineers are on a push hold while release v124 is cut. Commit locally; do not push until I tell you the hold is lifted. Dispatching runs needs your branch on GitHub, so plan the local work (item A's design and tests, B's local tests) first.

## Running note
/tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/stage1/run/fill2.md

## Leads (not proof)
/tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/stage1/run/fill.md (the first fill engineer's note: how the fill is made, its gates, the tier discussion with the real-web engineer, the venv), foundation.md (gather, reuse of runs, content-derived build ids), webreal.md.
