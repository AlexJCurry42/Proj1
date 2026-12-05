# Scripts the sixth chat used (5 December 2026)

The session scratchpad is lost when a chat ends; these are copies. Set `SCRATCH` to the new session's
scratchpad before running a `.sh` (they write logs there). They are the manager's tools, not shipped code.

- `ENGINEER-COMMON.md`: the common rules every engineer brief begins with ("FIRST read ..."). Copy it to the
  scratchpad and point briefs at it. Add to each brief: fetch and check out the development head first; a time
  box; hand back `item.patch` (git diff HEAD) in the worktree root; no version bumps; no workflow dispatches.
- `dev-run.sh`: dispatches `universe-dev.yml` (edit script and args inside), waits, saves the job log.
  Pictures are in the log between BEGIN-BASE64 / END-BASE64 lines: decode them with Python, name them `.jpg`
  BEFORE reading them.
- `publish-run.sh`: dispatches `universe-build.yml` with publish=true (edit `scripts` inside), waits, saves the
  logs. The run COMMITS to development: `git pull` before the next push.
- `checks-wait.sh <sha>`: waits for "All checks passed" on that commit and lists the jobs. A newer push cancels
  a QUEUED run: wait on the final tip only.
- `live-follow.sh`: after a push to live, follows the live branch's Checks + deploy run (edit the sha inside).
- `capture-earth.mjs`, `capture-bodies.mjs`: `python3 -m http.server 8765` in the repo root, `mkdir outdir`,
  then `node capture-earth.mjs http://127.0.0.1:8765 outdir`. They aim the camera from the Sun's side
  (solarsystem.js positions are geocentric) and wait for tiles; slow on this machine (10 to 20 minutes).
