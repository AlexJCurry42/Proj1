# Status (manager updates on every merge; max 40 lines)

Updated: 4 December 2026. Development: `claude/universe-map-v119`. Live: v123 (`427b922`).

## Now
- v124 is not released. The two old WebKit failures (Back/Forward, watchdog rescue) now pass on CI and locally.
- One real WebKit fault remains: "service worker: the map's build files are cached by build" fails with
  "Load failed" on CI and locally (reproducible). Next item, after the build-stamp engineer hands back (same files).
- One WebKit flake to judge: "search: Searching… shows only while the current search is on the network"
  (page error inside the sky viewer on CI; passes locally).

## Last CI
- Run 47327516960 on `b16de1e`: WebKit shards 1, 2, 4 pass; shard 3: 22 passed, 2 failed (above). About 6
  minutes a shard (was 35 whole). Unit: only the known shell-lock failure. Chromium: not read yet.

## One-time fixes
- (a) WebKit in the sandbox: works (hosts added to environment "Proj1 (live site + sky tiles)"; reinstall per container).
- (b) WebKit suite split into four shards (`SHARD=i/n` in `tests/browser/run.mjs`): done.
- (c) Build stamp only in `meta.json`: queued (item 4).
- (d) Required check: one job, "All checks passed", now exists; protection on live not yet turned on.
- Completeness map (run 47260637072, expires 7 Dec): kept as `kept-universe-dev-out-47260637072` (run 47327517065) until 4 March 2027.

## Next items, in order
1. v124: map cache route "Load failed" on WebKit (Opus, ~100k).
2. v124: judge the search flake and the two Chromium flakes (Opus, ~80k). Then release v124.
3. Build stamp only in `meta.json`; unchanged layers keep bytes and address (Opus, ~130k).
4. Renderer scenarios on WebKit, half-float fallback, pictures for the owner (Opus, ~120k).
5. Milky Way and Andromeda star data: full run and publish.
Then: fill rebuilt; history clean-up; sky to map travel; map interaction; public switch-on; spec phases 2 to 8.

## Known red
- Unit test "shell code never changes under an unchanged VERSION" fails until the v124 lock is re-recorded.

## Backlog (owner requests not marked "now")
- After v124: pictures of the map's look for the owner; propose the private iPhone preview (with the Pages clicks).
- Zenith-share latitude warning (once).
- 35 extra items from the old chat's history: `docs/handoff/ADDITIONAL-ITEMS.txt` (owner's upload, 4 Dec). Already
  settled: 30, 32, 33, 34. Candidates for "now": 29 (setup script installing Safari's engine), 6 and 20 (check first).
