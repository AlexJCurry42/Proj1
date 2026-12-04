# Status (manager updates on every merge; max 40 lines)

Updated: 4 December 2026, 13:15 UTC. Development: `claude/universe-map-v119`. Live: **v124** (`8c217a5`).

## Now
- Live is v124 (`8c217a5`), with the known governor fault behind `?universe=1`. Second live check 47343610143
  PASSED on both engines (the first failure was the runner).
- v125 candidate on development = governor fix only (frames up to 1 s heard; last 3 frames judged when a second
  holds fewer). Proven locally: Chromium normal + throttled x3, WebKit, SHARD=2/3, unit 137, lint, types.
  Waiting for "All checks passed" on the exact commit, then the owner's word to push live, then protection.
- Branch protection on live is NOT on. Pages source is still "branch".

## Paused, saved as patches in `docs/handoff/wip/` (README there has each next step)
- view hand-over · asteroid belt (engineer running) · idle loop (D7).

## Data builds on the runners
- Star data: check now reads the archive's `parallax_over_error` (strictly > 10, merged `4e2a09c`); full
  galaxy.py run dispatched on universe-dev.yml (keep_output) on 4 Dec; not yet read; then publish.
- Real web + fill: web rebuilt (8 files, 89.5 MB); fill re-dispatched with `--completeness-from out`
  (universe-build.yml, publish=false); run 47340057382 still on "Run the builders" when read (4 Dec, no log yet). First real publish of the new scheme not yet done.

## Next items, in order (one or two engineers at a time)
1. v125 (governor) green -> owner's word -> live -> turn on the required check "All checks passed".
2. Star-data check fix, re-run, publish. Read the web+fill build; publish.
3. Resume: view hand-over, asteroid belt, idle loop. Then the scale ladder, lift-off/landing dissolve.
4. Map interaction; public switch-on (needs way home, real stars, scale ladder); spec phases 2 to 8.

## Done today (merged)
- Safari's engine in the workspace + setup script; WebKit 4 shards, Chromium 3; stamp only in meta.json;
  completeness map kept to 4 March 2027; view label; zenith-share note; overtaken lookups aborted; items 6 and
  20 checked (hold); fill tiers redesigned (0.01 tier, fill stops at 0.10); test-fault fixes for v124.

## Waiting on the owner
- Delete branch `data-refresh/47274451659-1` (approved; the session's access cannot delete branches).
- Pages source = GitHub Actions; steer the map's look (pictures sent 4 Dec); iPhone checks; `main`: keep or delete.

## Backlog
- 35 extra items: `docs/handoff/ADDITIONAL-ITEMS.txt` (29, 6, 20 done). Private iPhone preview proposal.
- Dependabot PR #2 (download-artifact 8.0.2): re-test and merge. Viewer crash from memory pressure: no reload prompt.
