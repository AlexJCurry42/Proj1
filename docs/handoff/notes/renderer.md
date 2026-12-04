# Running note: the map's light renderer and loading in stages

Worktree: /home/user/Proj1/.claude/worktrees/agent-a9ebaa310276892ef (pushes to claude/universe-map-v119).
Scratch: /tmp/claude-0/-home-user-Proj1/fc7006ef-0047-578a-bd4f-ff77e5ff581a/scratchpad/stage1/renderer/
  shots.mjs (pictures from universeReadPixels, phone 390x844 dpr 2, real build), lab.mjs (blank page runner),
  sheet.py (contact sheets; run with scratchpad/universe/venv/bin/python -I), before/ (code of 0daa3cb).
Base: renderer-base c2c7355, then fast-forward to origin 0daa3cb.
PM: push hold until the PM lifts it (v124 release first; then my work goes in as its own reviewed change).

## Status
- A1-A3: DONE locally, commit 8c41d90 (not pushed: PM hold).
- B1, B2, B3, B5: DONE locally, commit 725b2da. A4: DONE locally, 9032db5. B4: DONE locally, 5df3aa4 (all six
  service-worker scenarios ok on Chromium).
- RUN 2 (hold lifted): rebased over the journey engineer's galaxy-model edits (conflicts in mode.js,
  scene.js, map-engine.js resolved keeping both: their addPointFile now passes the worker's chunks; the
  Andromeda glow's census light uses the same measured web light as the Local Volume; their realOnly +
  my Slice). meta.json race added (sw.js, NAV_TIMEOUT_MS, scenario step seen failing on the old sw.js).
  Local Group scenario now counts galaxies held, not drawn (chunk culling skips out-of-view ones).
  Local Chromium: all 13 "universe map" + 6 "service worker" scenarios ok. Pushed 5392038,
  Checks 47326315079.
- Region loading for the galaxy models (JOURNEY.md "For the renderer stream"): NOT built, it is not
  small (HEALPix NESTED pixel of the eye's view per order, nearest-first ordering, dropping regions as
  the eye leaves, real+simulated twin as one step). NEXT item; the gate/step mechanism of the load
  session (chain + step + gate + poke) is what it would build on.
- (old) NEXT when the hold lifts: git pull --rebase origin claude/universe-map-v119 (v124 bump + lock), rerun
  unit/eslint/typecheck, push, read the WebKit job of the Checks run on that commit.
  Not on GitHub yet, so no WebKit evidence for any item: every item is "done pending WebKit".
- Local Chromium: universe scenarios all ok except the Solar System one (journey engineer's; fails on
  GitHub too, per the PM); "loading in stages", "governor ... context ... three visits", "Slice switch",
  "service worker: the map's build files ..." all ok. Local: unit 123 ok + the expected
  shell-lock failure; eslint clean; typecheck clean; Chromium universe scenarios 7/8 ok, the 8th
  (Solar System: "at 10^9 m the Moon and Earth are marked") fails on the Moon marker: no web light at
  that scale (hdrWant 0, so none of my passes run); depends on the real clock's Moon position. Journey
  engineer's file; reported, not touched. WebKit: pending push.
- B1-B3, A4, B4, B5: not started.

## Evidence A1-A3
- Pictures (real build u-20261204-414e5a1, phone 390x844 @2, tier phone, f = 0.10, read from the drawing
  buffer): renderer/pics/before-{lg,virgo,web,edge}.png and after-*.png, sheet4.png (rows before/after;
  views focus Earth at log d 22.75, 24.2, 25.75, 27.0); slice-web.png (Slice on).
  Measured exposure at those views: lg 39.7 (at the max, nothing of the web in view: H4), virgo 39.9 (max:
  sparse, every sprite at its cap), web 0.52, edge 0.0028.
- Browser scenario "the web is drawn as light ..." (both formats): exposure x statistic = target within
  15%; 4 x the points -> exposure 0.40 -> 0.092 and the cluster's brightness ratio 0.95 (rgba16f);
  fill grey-violet and dimmer; a lone sparse sprite 88 px lit (widened); Real-only with only the fill:
  no light pass; the loop sleeps (54 / 67 frames).

## Evidence B
- Budgets I end with (tiers.js, unchanged from the design): phone f 0.10, at rest 2.5 M points, moving
  1.2 M, GPU cap 110 MiB, kernel 6 px, hdrScale 0.5; tablet 0.20 / 5 M / 2 M / 220 MiB / 8 px / 0.5;
  desktop 0.40 (real only 1.0) / all / 4 M / 450 MiB / 8 px / 0.75. With the fill on, the real build
  caps every device at f = 0.10 (the fill has only two tiers, equal-fraction rule).
- Downloads (renderer/plan.mjs on the real meta.json): first open on EVERY device, fill on: 31.2 MB
  (web_real t0 4.9 + web_fill t0 20.3 + clusters 3.5 + small bodies 1.4 + LV 0.66 + stars 0.42 + small
  JSON); planned to f: 56.4 MB. Real only: phone 10.9 / 15.8 MB, desktop 10.9 / 95.3 MB.
  Real browser run (shots.mjs, phone): whole view fetched 31,182,086 B and the web's step 1 waited;
  zoomed to 10^24.3 m about a point 1.6e25 m out, step 1 (web_real_t1 + web_fill_t1) arrived,
  56,401,618 B in all, held 95 MB of the 110 MiB cap.
- Governor: 2.2 s of forced 30 ms frames -> scale 0.5625 (two steps). Context loss: tablet -> phone with
  the toast; a second loss leaves the map; three visits leave 0 canvases, 0 workers, no GPU session.
- SW (sw.js, data caching only, VERSION untouched): universe/<build>/* cache-first in 'dsa-universe',
  meta.json network-first with cached fallback, storing a file of a build evicts other builds.
  Scenario seen failing with the route disabled ("every build file must be kept"), passing with it:
  second visit 0 build requests, new shell version 0, offline 200s, new build evicts the old.

## Decisions
- Only layers with lightTarget 'hdr' (web_real, web_fill) go through the light buffer, exposure and
  tone map. Stars, Local Volume, Solar System keep rule H8's absolute light, straight to the screen, so
  H8 is untouched by the web's exposure (brief: Local Group and stars must not vanish or burn).
  Contract (js/types/map-engine.js Layer.lightTarget, Pass.target/exposure/depthOnly): the proposal for
  the journey engineer's layers is "declare lightTarget 'hdr' to have your light measured and tone-mapped".
- H9: the Local Volume's census light = toneMap(min(exposure, cap)) x web fade (scene.js), i.e. a lone
  web point as the composite shows it.
- POINT_LIGHT_CAP = 1.6 (the target), not the design's 0.6, and applied to a sprite's CENTRE after its
  kernel (pointPeak). With 0.6 a lone galaxy showed at 0.2 of white and the Virgo-scale view on real
  data went dark (pics/sheet3.png vs sheet4.png). Fades, slab and H5 multiply after the cap, so
  exposure still cannot resurrect background.
- Statistic target is a power-of-two texture (next pow2 of half the light buffer): the non-power-of-two
  mip chain returned 0 at its top level in SwiftShader (found by reading the levels).
- rgba8 fallback: buffer stores light/8; its statistic is summed on the CPU from the whole statistic
  target (an 8-bit mip chain rounds faint light away). Known weakness: faint additions round away in 8
  bits (scenario allows 0.5-1.35 brightness ratio there; lone wide sprites can vanish).
- Exposure loop: a read-back is issued only until a measurement of a frame drawn since the content last
  changed confirms the light per point; then the loop may sleep. Content change = view, canvas size,
  hdr points or fade, anything animating, or renderer.touch() (Slice / Real-only).
- The bodies are drawn a second time, depth only, into the light buffer's depth (Pass.depthOnly).
  layers/bodies.js counts `drawn` in opaque(): with the web in view its count doubles. Proposal for the
  journey engineer: skip `drawn++` when pass.depthOnly.
- Red-light: NOT moved into the composite. The stylesheet already maps the whole #cosmos-canvas's
  luminance to red (css/style.css --red-filter; white -> 239,12,12), which is what the design's composite
  step was for; doing it in the composite as well would apply it twice, and doing it only there would
  need every pass through the composite and the CSS rule removed (not my file). Proposal in report.

- Loading in stages: the session takes a gate; the web's steps beyond 0 open on refineWanted (points in
  view, estimated by each chunk's on-screen share, under half the budget; a quarter of chunks in view
  saturated; last step uploaded; step fits under the GPU cap). Plan always with the fill on (a
  Real-only plan would never fetch the fill if the switch is turned off again).
- Decode pool made on demand, ended when the load is idle/done and with the session.
- Slice / Real data only: buttons in the legend (no map menu exists yet).
- Test levers added to mode.js: setLightFormat, setFrameDelay, universeSetSlice, universeSetRealOnly.

## Deferred
- Red-light in the composite (see decision).
- rgba8 fallback's lower per-point cap (design R2): not added.
- Real-only raising f on capable devices (plan per switch state, reload on toggle).
- Chosen tier and budget persisted in prefs per device (8.2).
- Evicting loaded higher tiers when zooming back out (they stay resident to the cap).
- navigator.storage.persist() on desktop; a streamed "Loading galaxies... 9 of 33 MB" indicator.
- Chrome logs a "READ-usage buffer ... written again before being read back" performance warning
  occasionally for the exposure read-back; harmless, not chased.
- 400-frame no-pop sweep (11.1) not added.
