# Assignment: the map's light renderer and loading in stages

Read /tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/stage1/COMMON.md first, with two corrections to it:
- Step 1 base branch is `renderer-base` (the development head), not v119-demo-base: `git merge --ff-only renderer-base`.
- The live site is now v123; the development branch `claude/universe-map-v119` is ahead of it and carries a real data build (universe/meta.json: about 18.3 million measured galaxies in seven tiers, 7.7 million simulated in two tiers, clusters, landmarks, Local Volume, nearby and naked-eye stars, small bodies, spacecraft; about 130 MB).

## Why this is the next job
The owner's build order is: looks, the way home, depth, release. The map that is live is a cut-down first demo. With the real data loaded, the cosmic web reads as a flat haze at phone sampling and burns out or goes dark as you zoom; the interim rule in js/universe/scene.js (`webExposure`, a fixed fall-off with distance) is a stopgap I put in to ship the demo. Everything the design already specifies for this is unbuilt. Your job is to build it as designed, not to redesign it.

## What you build (docs/universe/ENGINE-DESIGN.md is the specification; read sections 1, 4, 8, 9, 10 and 11 in full)
A. **The web drawn as light** (design summary point 4 and the render-pass section):
   1. Additive accumulation into a half-resolution half-float buffer, with a checked fallback where the half-float colour buffer extension is missing (name the fallback and show it is exercised by a test).
   2. Sprite kernel that widens to the projected mean spacing of the points drawn.
   3. Exposure measured from the frame, asinh tone map in a composite pass. This replaces `webExposure`. Red-light mode maps luminance to red in the composite.
   4. The soft focal slab through the focus, and the "Slice" control that thins it. The control goes in the small map menu if it exists by then; otherwise expose it through the map's existing controls area and say where.
   5. Simulated points keep their simulated style and stay removable by "real data only"; nothing in the new passes may make simulated light indistinguishable from measured light when the two are shown as different (read FORMATS.md section 2 and decision 31 in DECISIONS.md).
B. **Loading in stages** (design section 8, and decision 36 which replaces "full everywhere": a light overview first, the rest on demand):
   1. A pool of module workers that decode UPC1, cut chunks, shuffle, and return bounds and spacing; uploads spread across frames.
   2. Chunk level of detail: "draw the first n of a shuffled chunk", the frame's point budget, the frame-time governor, tier choice per device.
   3. The file plan: tier 0 of every layer with the map, further tiers when the eye and the scale need them, never the whole build on a phone. State the phone, tablet and desktop budgets you end with and what a phone actually downloads on first open.
   4. Offline: the build-keyed, immutable cache for large files in the service worker (design 8.4), so a second visit and a new shell version re-download nothing. sw.js is a shell file: change only what this needs, do not touch VERSION, and name the change in your report.
   5. Context loss rebuilds one tier lower, once.
C. **Proof.** For each of A and B: unit tests for the pure parts, and browser scenarios for the main path (the design's section 11 lists them: tiers by device emulation, governor under a forced slow frame, context loss, leaks after three visits, second visit makes zero requests for build files). Read pixels from the drawing buffer with the existing `universeReadPixels` hook, never from page screenshots (a screenshot of a slept canvas reads empty on WebKit; that cost us a day). Before-and-after pictures of the same views at phone size (390 x 844) at four scales from the Local Group out to the edge, saved under the scratchpad and listed in your note; I will look at them.
   WebKit is the owner's iPhone engine and is not installed here: your pushes to the development branch run the "Checks" workflow on both engines on GitHub's runners. Read the WebKit job of a run that contains your work to the end before you call an item done. Newer pushes cancel older queued runs, so check which commit a finished run covers.

## Order
A1 to A3 first (they change what the owner sees most), pushed as soon as green on both engines. Then B1 to B3. Then A4, B4, B5.

## Yours to edit
js/universe/gl.js, js/universe/layers/points.js, js/universe/shaders/ (points, chunks, new composite), js/universe/data.js, loader.js, upc.js, tiers.js, new worker modules under js/universe/, the exposure part of js/universe/scene.js, the parts of js/universe/mode.js that start layers and report debug state, sw.js (data caching only), the type files for these under js/types/, jsconfig.json's file list, and tests.

## Not yours (another engineer is in these files right now)
The journey engineer owns: js/universe/bodies.js, layers/bodies.js, shaders/bodies.js, smallbodies.js, solarsystem.js, localgroup.js, handover.js (rules H1 to H9), markers.js, labels.js, camera.js, scale.js, and is adding Earth and Moon globes and a galaxy-model drawing layer for four new star layers (`milkyway_stars`, `milkyway_sim`, `andromeda_stars`, `andromeda_sim`; a third engineer is building that data). Their rule H8 makes exposure follow the scale across the hand-overs; your measured exposure has to keep what H8 achieves (the Local Group and the stars must not vanish or burn when the web's exposure changes). Read js/universe/handover.js and docs/universe/JOURNEY.md before you touch exposure, and keep their scenarios passing. If you need a change in their files, or a contract between your light pass and their layers (for example: how a layer declares that its light goes into the accumulation buffer), write the proposal in your note, keep it minimal, and report it; shared files (scene.js, mode.js, layer.js) get small, local edits and a `git pull --rebase` before every push.
Navigation (js/navstate.js, js/commands.js, js/cameraowner.js, js/app.js, js/mapentry.js) just landed from another engineer: do not change it.

## Running note
/tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/stage1/run/renderer.md

## Leads (not proof)
- The engine design's prototype measurements and pictures are described in the design; the prototype code is not in the repository. /tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/handoff/ may hold the engine lead's notes.
- /tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/stage1/run/scales.md (journey engineer's note: how exposure and H8 work today, the WebKit pixel-reading finding).
- The old cosmic web (js/cosmos3d.js, js/desiworker.js) has a working decode worker and release-on-exit behaviour to learn from; it is replaced by the map at public release, so do not extend it.
