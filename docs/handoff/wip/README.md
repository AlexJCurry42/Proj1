# Paused work, saved as patches (4 December 2026)

Each patch applies with `git apply` on the commit named. None is merged; none has passed the full proof.
Resume each with a fresh engineer.

- `view-handover.patch` (on 08dd26b): the map opens on what the sky was showing, and leaving the map lands
  the sky on the map's focus. New scenario passes on both engines; unit, lint, types clean. Open: the scenario
  "universe map: ?universe=1 opens the map on the whole universe" failed once alone (canvas gone just after the
  Sky click): rerun it on the patch and on 08dd26b; if only the patch fails, look at the landing step in the
  Sky switch's click handler (js/mapentry.js) against that scenario's 500 ms grace. Not done: "from Earth"
  wording on landing in the sky.
- `asteroid-belt.patch` (on de340b2): small bodies bypass exposure and clip to white at Solar System scale;
  fix makes each body's light fall as 1/scale^2 beyond 10^12.4 m (js/universe/smallbodies.js, layers/points.js,
  scene.js). Measured on Chromium only: saturated pixels 1.348% -> 0.001% at logD 12.5. Not done: unit test,
  browser scenario (after "universe map: the Solar System at the app clock"), WebKit, lint, types, the 8-bit
  pass, before/after pictures; confirm the 1.1 to 1.7% drift at logD 22.75 and 24.67 is unsettled exposure.
- `idle-loop.patch` (on 59e6cba): defect D7. Our code asked for 197 frames in 5 s idle (overlay.js 183,
  horizon.js 14); now 2. New scenario "sky: idle asks for no animation frames of its own". Not done: run it
  (its last edit, `ourFramesRest`, is untested) on both engines; rerun 'flight|time|gyro|watchdog|bloom|marker|boot';
  lint, types; check whether the viewer's own loop (22 to 37 frames a second) can render on demand.
