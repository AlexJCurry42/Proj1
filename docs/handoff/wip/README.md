# Paused work, saved as patches (4 December 2026)

Each patch applies with `git apply` on the commit named. None is merged; none has passed the full proof.
Resume each with a fresh engineer.

- `idle-loop.patch` (on 59e6cba): defect D7. Our code asked for 197 frames in 5 s idle (overlay.js 183,
  horizon.js 14); now 2. New scenario "sky: idle asks for no animation frames of its own". Not done: run it
  (its last edit, `ourFramesRest`, is untested) on both engines; rerun 'flight|time|gyro|watchdog|bloom|marker|boot';
  lint, types; check whether the viewer's own loop (22 to 37 frames a second) can render on demand.
