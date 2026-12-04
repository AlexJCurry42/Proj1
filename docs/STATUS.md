# Status (manager updates on every merge; max 40 lines)

Updated: 4 December 2026. Development: `claude/universe-map-v119`. Live: v123 (`427b922`).

## Now
- v124 release candidate pushed (shell lock re-recorded; unit 133/133, lint, types clean here). Waiting for
  both engines green on that exact commit, then live is fast-forwarded and the live check run.
- The WebKit failures were: two fixed by the navigation follow-up, one test fault (update reload cut off
  fetches), one viewer trap under a starved runner (now retried on a fresh page, check still strict).

## Last CI
- Run 47327516960 on `b16de1e`: WebKit shards 1, 2, 4 pass; shard 3 had the two failures since fixed.

## One-time fixes
- (a) WebKit in the sandbox: works (hosts added to environment "Proj1 (live site + sky tiles)"; reinstall per container).
- (b) WebKit suite split into four shards (`SHARD=i/n` in `tests/browser/run.mjs`): done.
- (c) Build stamp only in `meta.json`: done (files keep path and bytes); first real publish not yet dispatched.
- (d) Required check: one job, "All checks passed", now exists; protection on live not yet turned on.
- Completeness map (run 47260637072, expires 7 Dec): kept as `kept-universe-dev-out-47260637072` (run 47327517065) until 4 March 2027.

## Next items, in order
1. Release v124 when the candidate is green; turn on the required check.
2. First real publish with the new scheme; pictures of the map for the owner.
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
