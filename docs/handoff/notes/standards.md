# Engineering standards: running note

Worktree: /home/user/Proj1/.claude/worktrees/agent-ab144ddc16ad70d74 (from v120-base).
Pushes go to claude/universe-map-v119.

## A. Type checking in CI — done (local), pushed with B
- jsconfig.json: checkJs, strict, noEmit, explicit `files` list (16 modules).
- Checker: TypeScript 7.0.2 (latest stable, July 2026), pinned in package.json
  `npm run typecheck` (npx --package=typescript@7.0.2), nothing installed or shipped.
- CI: lint.yml job "Type check (JSDoc)".
- Checked: js/version, nightboot, swboot, prefs, clock, surveys, bootband,
  services, net, tilesignal; js/universe/units, tiers, geometry, data, upc, sbf.
- Evidence: `npm run typecheck` exit 0; an injected error fails it (TS2339).
- Real bug found: data.js tiersOf() threw TypeError for a sampled tier above an
  unsampled one (malformed but readMeta-accepted meta). Fixed; unit test added,
  seen failing on the old code ("Cannot read properties of null (reading '1')").
- Remaining errors under the same settings (all of js/ + sw.js): js/ top level 1386,
  js/universe 367, js/universe/layers 94, js/universe/shaders 3, sw.js 34,
  js/vendor/satellite 122 (vendored: needs a .d.ts, never edited). Total 2006.
  Biggest: spectrum 166, cosmos3d 169, mode 113, ui 111, layersdock 87.
- Shell files touched (comments only, plus bootband one-liner and data.js fix):
  needs a version bump.

## B. Deploy gate — DONE. Pushed 4984d9f; run 47203202665 was superseded by a
## builder push. Run 47204505486 (eb96822, contains it): ESLint, Type check,
## Browser suite chromium + webkit green; unit 90/1 (only the expected shell-lock
## test); Pages source / build / deploy / promote skipped off the live branch.
- checks.yml "Checks": push on every branch (no path filter) + dispatch; calls
  unit-tests.yml, lint.yml (ESLint + type check), browser-tests.yml (both engines),
  which lost their own push triggers (now workflow_call + dispatch). CodeQL -> codeql.yml.
- Live branch only: pages-source job reads build_type; build (actions/jekyll-build-pages,
  the action the branch build uses) + deploy (deploy-pages) need every check and
  build_type == 'workflow'. Today 'legacy' -> skipped; branch deploy unchanged.
- Data refresh: commit -> data-refresh/<run>-<attempt>, dispatch checks.yml there;
  promote job ff-pushes live (or replays onto a moved live and retests), then
  dispatches the live deploy if Pages source is Actions. Simulated locally
  (promote-sim.sh): ff case and moved-live case both correct.
- Universe publish: dispatches checks.yml on its branch after its commit.
- Check names confirmed on 4984d9f: unit / Unit tests; static / ESLint (no-dynamic-code
  invariants); static / Type check (JSDoc); browser / Browser suite (chromium|webkit).
- Owner steps: README.md "Releasing" > "The release gate".
- actionlint clean on all changed workflows; unit test "release gate" added.
- Not exercisable before release: dispatch needs checks.yml on the default branch;
  the pages API permission (pages: read) and the promote path run for real only
  once released.

## C. Formal interfaces — pushed 45d4b7e (3 commits on v121), Checks run 47210693237
- js/types/: map-engine.js, sky-engine.js (+ globals.d.ts for `A`), controllers.js,
  providers.js, conformance.js. Typedefs only; never loaded or cached (unit test).
- Type check: 16 -> 48 files. Map engine modules, sky overlay + consumers, helpers.
- conformance.js proves AppClock, ViewOwnership, CatalogueFetch; mismatch seen failing.
- Unproven (modules not in check): UniverseModeSwitch (mode.js), Rail (spectrum.js),
  NameResolver (search.js); annotated only.
- Sky engine signatures checked against js/vendor/aladin/aladin.js (zoomChanged(fov),
  positionChanged({ra,dec,dragging,frame}), objectClicked(obj|null, at), world2pix ->
  Float64Array|undefined, pix2world -> [ra, dec]).
- Remaining errors (all files): js/ 1170, js/universe 227, sw.js 34, vendor 122; total 1553.
- Browser scenarios run locally (Chromium) after C: 12/12 (universe map x3, star bloom,
  horizon lock, grid, time playback, location x3, lazy dock, boot, flight).
- Small code changes: gl.js throws plain errors on a lost context (was TypeError);
  layer.js calls pass methods via .call(layer); observer error via Object.assign;
  starbloom typeof check; bootband earlier. All behaviour-equivalent.

## Gate concurrency (pushed 388da4a)
- Five Checks runs in a row on 3 Dec ended cancelled (incl. the v121 candidate a09c74d;
  live is still v120 bd74dd3). Now cancel-in-progress: false: one run per branch at a time.

## D. Window globals — pushed e947b5c
- js/testhooks.js: facts {bubble, sfx, speedMult}, overrides {skyPatienceMs, bootCeilingMs,
  hideTileStatus} from sessionStorage 'dsa-testhooks'. In SHELL + modulepreload + type check.
- bootbar: dsa:boot events (app -> cover), dsa:bootbar event, performance.mark('dsa:first-tile'),
  reads bootCeilingMs from the same key.
- Removed: __boot, __bootFirstTile, __dsaBootCeilingMs, __dsaSkyPatienceMs, __dsaBubble, __sfx,
  __speedMult, __dsaTestHideTileStatus. Kept: window.__eggWanted (Easter egg, untouched).
  __aladin/__cats/__toasts etc. are the suite's own instrumentation (set by its init scripts).
- Found: Playwright waitForFunction does not await promises (checked: async () => false resolves
  in 46 ms). Pre-existing vacuous wait in the time scenario fixed; unit test forbids async predicates.
  My first version had 4 such waits; center ID failed because of it, then passed when fixed.
- newPage asserts each override reached the app.
- Local Chromium: 15/15 hook scenarios (center ID, time, grid, sound x2, boot cover x4,
  statuses hidden x5, time chip) + earlier 20 boot/watchdog/rail.
- live-check.mjs: window.__aladin there is always undefined on the live site (canvas check
  carries it); left as is.

## E. Splits
### spectrum.js — pushed 878efb6 (on v122 6ce757d)
- js/skylayers.js (574 lines): every engine image layer (preflight/load/reveal, failover,
  consolidate, rescue). spectrum.js 983 -> 488: control, thumb, chip, pill, drag, keys, collapse.
- Seams: onLoadingChange, onBandFailed(idx, showing), onBaseRescued(idx), commit() -> boolean.
- skylayers in type check (LayerEntry). spectrum.js not yet (127 errors).
- Browser suite stack attributions updated (3 checks; one would have passed vacuously).
- Local Chromium: 41 rail/watchdog/spectrum/boot scenarios pass (one needed the
  attribution regex fix first).
### ui.js — pushed f514d85 + 3522eb4 (docs)
- Full Chromium suite before rebase: 77/78; the one failure (rail no-working-mirror, statuses
  hidden: hash still allWISE at check time) passed alone right after (2/2): load timing.
- Type check 63 files; remaining errors total 1248 (js 865, universe 227, sw 34, vendor 122).
- Next: app.js, then layersdock.js (when resumed).
- ui.js 829 -> ~200 (keyboard, About, red light); new: toast, gestures, coordformat, simbad,
  lightbox, detailpanel, tours. All in type check, plus sound, constellation, objnames,
  descriptions, render3d. SHELL + modulepreload updated. Importers updated.

### app.js — in progress (resumed after a usage-limit stop; PM's WIP fb05566 was local, unwrapped and recommitted properly)
- New: js/startup.js (boot milestones, debug console, failure banner), js/skyengine.js
  (startSkyEngine, fanOutViewEvents), js/watchdog.js (startSkyWatchdog), js/skytap.js (initSkyTap),
  js/skysession.js. All five in the type check (68 files). app.js 553 -> ~255.
- NOTE 1 hand-off: js/skysession.js. provideSky({aladin,onZoom,onPosition,spectrum,view}) is
  called once by app.js just before boot done; others use whenSky(fn) (lazy modules) or
  skySession(). Typed SkySession; no globals. The view itself still has one owner (cameraowner.js).
- NOTE 2 (rail no working mirror, statuses hidden): timing, not a defect. The address is written by
  viewstate.js updateHash, debounced 400 ms and re-armed by zoom/position; onBandFailed glides back
  and calls onSettle; currentViewUrl reads nearestSurveyId() from target. Test now waits (bounded,
  5 s) for the hash with a comment. A hash that kept the failed band would still fail.
- WebKit offline start (Checks 47221916154, 1eb5832): first offline reload never booted; same run's
  "offline start after a versioned install" (same cached graph) passed; a WebKit renderer crash two
  scenarios earlier. No local WebKit. Adding diagnostics (controller, missing SHELL entries in caches,
  scripts via worker, fatal banner, failed requests) to tell next time.

## Deferred
- C, D, E (resumed later).
- Path-filter loss: the browser suite now runs on every push to the dev branch
  (cancel-in-progress per ref), including builder-only pushes.
