# Status (manager updates on every merge; max 40 lines)

Updated: 4 December 2026. Development: `claude/universe-map-v119`. Live: v123 (`427b922`).

## Now
- v124 is not released: two WebKit failures (Back/Forward navigation; watchdog rescue).
- Renderer work has never finished a WebKit run. First sharded run: see "Last CI".

## Last CI
- Batch 1 (one-time fixes) pushed; result not yet read.

## One-time fixes
- (a) WebKit in the sandbox: tried once, the download failed. WebKit is judged on CI only.
- (b) WebKit suite split into four shards (`SHARD=i/n` in `tests/browser/run.mjs`): done, timing unmeasured.
- (c) Build stamp only in `meta.json`: queued (item 4).
- (d) Required check: one job, "All checks passed", now exists; protection on live not yet turned on.
- Completeness map (run 47260637072, expires 7 Dec): kept as `kept-universe-dev-out-47260637072` (run 47327517065) until 4 March 2027.

## Next items, in order
1. v124: Back/Forward on WebKit (Opus, ~120k).
2. v124: watchdog rescue on WebKit (Opus, ~90k). Then release v124 (needs owner's go for the live push).
3. Build stamp only in `meta.json`; unchanged layers keep bytes and address (Opus, ~130k).
4. Renderer scenarios on WebKit, half-float fallback, pictures for the owner (Opus, ~120k).
5. Milky Way and Andromeda star data: full run and publish.
Then: fill rebuilt; history clean-up; sky to map travel; map interaction; public switch-on; spec phases 2 to 8.

## Known red
- Unit test "shell code never changes under an unchanged VERSION" fails until the v124 lock is re-recorded.

## Backlog (owner requests not marked "now")
- After v124: pictures of the map's look for the owner; propose the private iPhone preview (with the Pages clicks).
- Zenith-share latitude warning (once).
