#!/bin/bash
# Run the browser suite from the current worktree, at most three suites at a time on this machine.
# Usage (from your worktree root):  SCENARIOS='regex' bash docs/handoff/browser-run.sh
L=${BROWSER_LOCK_DIR:-/tmp/planetarium-browser-locks}; mkdir -p "$L"
while :; do
  for n in 1 2 3; do
    exec 9>"$L/slot$n"
    if flock -n 9; then exec timeout -k 10 1500 node tests/browser/run.mjs "$@"; fi
  done
  sleep 5
done
