# Phase 1, work package step 5: startup diagnostic, low-capability mode, input defects

Worktree /home/user/Proj1/.claude/worktrees/agent-a439fbf94fd444327, ff to phase1-base fe7dd18.
Baseline before any change: unit 93 pass / 1 fail (shell lock, expected).

## Design (written before building)

### A. Capability detection and the startup failure (D4)
- New DOM-free module `js/capabilities.js` (typed, in jsconfig):
  - `probeCapabilities(env)`: WebGL2 (a real context on a scratch canvas, released at once),
    WebGL 1, WebAssembly (the object AND a compile of the 8-byte empty module, so a CSP or
    a protective setting that stops compilation counts as absent), Workers, storage
    (persistent / session only / none). `env` is injectable so the unit suite needs no DOM.
  - The probe runs ONLY when the engine fails (zero cost on the normal path): the real
    engine start is the judge, the probe is the explanation. One exception, a cheap
    WebAssembly check before waiting on the engine's compile, so a browser without
    WebAssembly is told at once instead of after the 20 s timeout.
  - `diagnoseEngineFailure(err, caps)` -> { kind, title, reason, actions[], retry }.
    Kinds: engine-missing, webassembly-missing, webgl2-missing, graphics-failed (the browser
    offers WebGL2 but the engine could not get it), engine-stalled, workers-missing, unknown.
    Never network advice for a graphics kind; never "turn off Lockdown Mode" or any other
    weakening of security; retry only where a retry can help, and only as a button.
  - `diagnosticReport(...)`: plain text (version, time, page path, browser string, the
    probe, the error and its first stack lines). Kept local: console + a Copy button.
- `js/skyengine.js` throws errors with a `code` (engine-missing, engine-stalled,
  webassembly-missing) instead of prose; the WebGL context-lost banner stops giving
  network advice.
- `js/startup.js`: `showStartupFailure(diagnosis, report)`: a card (not centred over the
  app: below the top bar) with the reason, what to do, what still works, Copy report,
  Hide (collapses to a one-line button that reopens it), and Try again only when
  `retry`. `showFatalError` keeps the generic case, without the Lockdown advice.

### B. Low-capability mode (D1): the smallest sound design
- Root cause of D1: `initSearchUI(aladin)` runs only after the engine, so the bare form
  submits. Fix: search is chrome. `initSearchUI()` runs with the chrome, before the engine,
  and gets the sky from `js/skysession.js` when it needs it (a flight). Its submit handler
  is the first thing it attaches.
- `js/skysession.js` gains a state: starting | ready | unavailable
  (`markSkyUnavailable(diagnosis)`, `skyState()`); `whenSky` waiters are dropped when the
  sky is unavailable. That is the one place modules learn whether a sky exists.
- `js/search.js` `runSearch(fly, query)`: the flight is a callback, so the search and the
  detail panel work with or without a sky. `js/searchui.js` flies via skysession: now
  if ready, after start if starting (only the latest target), never if unavailable.
- New `js/limitedmode.js` `enterLimitedMode()`: body class `sky-unavailable` (CSS hides
  controls that act on the sky only: view toggle, share, dock, rail, zoom, coordinates,
  Sky Now / gyro / time, crosshair card, location card); starts the caption-only tours.
- `js/tours.js` `initTourCaptions()`: without a sky, "Show me something cool" shows the
  next destination's name and caption, saying the view cannot fly there. Shuffle bag shared.
- `js/guide.js`: the first-run guide does not start while the sky is unavailable (not
  marked as seen, so it runs once the sky works).
- Kept as they are (already engine-free): About and credits, the detail panel (its
  render needs WebGL 1 and already removes itself without it), red light, toasts.
- app.js: the engine start gets its own try; an engine failure goes to the diagnosis and
  limited mode; any later failure keeps the generic banner.
- Not in this slice: a second renderer or a static sky image.

### C. Parallax (D2, D3)
- New DOM-free `js/parallax.js`: `parallaxDistance(plx, err)` -> { kind: distance |
  uncertain | unknown, text, pc? }. Distance only for plx > 0 with an error > 0 and
  plx/err >= 5 (PLX_MIN_SNR); significant figures from the relative error; light-years
  beside parsecs. `measurement(v)` never turns null/''/missing into 0.
- SIMBAD: query adds `plx_err`; `fetchSimbadNear` returns `distance` (the verdict).
- Gaia tap: `tappedSourceRecord` moves to a DOM-free `js/tappedsource.js` (unit-testable),
  using the same rule (an error-less parallax is no longer "good").

### D. Legends (D6): cosmos3d.js and universe/mode.js legend text only.
### E. 320 px top bar (D5): CSS for narrow phones only; scenario at 320, 360, 375, 390.
### F. Browser scenario(s) without WebGL2 (and without WebAssembly); tools/baseline/ + README.
### G. docs/how-it-works/startup.md.

## Status (pushed 0ff3b5b to claude/universe-map-v119, rebased on ca5dfb9)
- C parallax: 2af8560. Unit tests (3) seen failing first (module missing / old SIMBAD shape).
  Light-years first, pc beside (decision 35). Extra rule: plx < 0.01 mas -> uncertain.
- A+B startup: ab163c3. Browser "no WebGL2: ..." and "no WebAssembly: ..." seen failing
  (generic banner) then passing. Unit: capabilities x3, sky session states.
  Finding: no WebAssembly -> the engine's A.init rejects at once (ReferenceError), so no
  pre-check was needed; diagnosis puts capabilities first (no wasm also = engine-missing).
- D legends: 870224c (unit seen failing). Edge wording per decision 34.
- E 320 px: 3766878. Scenario failed at 320 AND 360 (not only 320); fixed below 375 px;
  bar geometry diffed before/after at 375..1440 and 844x390: identical.
- H sound off (PM's added item, decision 32): aed0bb8. Browser scenario seen failing; saved
  on/off kept (dock.js `saved ?? checked`, pref 'layers' key 'Sound effects').
- F tools/baseline: 4dc9c42 (+ phase1 screenshots of cases C, D).
- G docs + ledger: 0ff3b5b. Ledger E 21 P 165 M 82 B 29.
- Local: unit 102/1 (shell lock, expected); eslint clean; typecheck 0. Chromium scenarios run:
  the 2 new + narrow phones + sound x2 + 16 search/boot/flight/tap + 8 layout/a11y + 3 legend.
  Full Chromium suite not run locally (CI runs it).

## Deferred
- Device motion not probed (11.1-1 lists it); geolocation already worded.
- A person with saved "sound on" gets no sound in the low-capability mode (the dock that
  applies the choice is not built without a sky); off is the ruling's default anyway.
- Static/2-D sky image (spec allows; brief excluded it).
- Search pill still cramped at 320 px (S2); landscape rail (S8).
- SHELL files changed: js/app.js, startup, skyengine, skysession, skytap, simbad, search,
  searchui, tours, guide, sound, layersdock, cosmos3d, css, index.html, sw.js + 4 new
  modules: needs a version bump by the PM to reach users.

## CI (Checks run 47256540031 on 0ff3b5b)
- Chromium 83/0. WebKit 81/2: only the two known failures (Local Group brightness; SW
  slow-network reload 9266 ms). All new scenarios pass on WebKit. Unit 102/1 (shell lock).
- Ledger note pushed as 7763934. DONE; handed back.
