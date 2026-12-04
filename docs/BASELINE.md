# Baseline (Phase 0)

Where the project stood on 4 December 2026, before any work under the master
specification. Asked for by its working protocol (section 0.1, item 3) and
its first work package (section 13.2, steps 2 and 3). Nothing in the
application was changed to produce this page.

**How to read the evidence words.** "Ran" means the command or browser run
was carried out for this page and its output read. "Read in the log" means a
GitHub Actions log was downloaded and read. "Read in the code" means only the
source was read. Nothing here was checked on a real phone, tablet or GPU.

## 1. What was audited

| | Branch | Commit | Shell version |
|---|---|---|---|
| Live (deployed, default branch) | `claude/deep-sky-atlas-81s2ak` | `47359c08f5b3a064ad6e1cbbc2a4ef67b5e74d3b` (data refresh, 2026-12-03 23:18 UTC; its code is v122, `6ce757d`) | `dsa-shell-v122` |
| Development | `claude/universe-map-v119` | `b2af2583b7ca4d61d7d34f5d36002c45ce0ac3be` (2026-12-04 01:56 UTC) | `dsa-shell-v122` (21 commits ahead of live, version not bumped) |

- The live commit is an ancestor of the development commit (checked with git).
- **Deployed commit**: GitHub's deployments list shows `47359c0` deployed to
  the `github-pages` environment at 2026-12-03 23:37:05 UTC (read through the
  REST API). The Pages settings endpoint itself is refused through this
  sandbox's proxy, so the Pages source was read from the "Pages source" job
  of Checks run 47219489376: Pages still publishes straight from the branch,
  so the release gate's deploy job is skipped.
- **Branch protection**: the API answers "Branch not protected" for the live
  branch (ran). The release gate therefore does not stop a red commit from
  going live: `a09c74d`, whose WebKit job failed (run 47215892074), was
  deployed at 22:18 UTC (deployments list). README "The release gate" names
  the two settings only the owner can change.
- No `CLAUDE.md` or `AGENTS.md` in the repository. Licence: MIT for the
  app's own code (`LICENSE`); Aladin Lite v3.9.0-beta vendored under LGPL-3.0
  (`js/vendor/aladin/LICENSE`, two local patches in `PATCHES.md`, hashes in
  `js/vendor/PROVENANCE.json`).
- Open issues: one, Dependabot pull request #2 (actions bump).

## 2. Test results

### 2.1 Local runs (this sandbox, development commit `b2af258`)

| Check | Command | Result (ran) |
|---|---|---|
| Unit suite | `node tests/unit.mjs` (Node 22.23.5) | **93 passed, 1 failed** in 1.2 s. The failure is "service worker: shell code never changes under an unchanged VERSION": shell files changed since v122 without a version bump. Expected on this branch until the next release is cut; it is a release guard working as designed, not an application fault. |
| Lint | `npx --no-install eslint js tests tools` (ESLint 10.1.0) | clean, exit 0 |
| Type check | `npm run typecheck` (TypeScript 7.0.2, `jsconfig.json`, 70 files under `js/` in its list) | clean, exit 0 |
| Browser suite | not run locally in full (the sandbox has Chromium only; the full run takes over ten minutes and the GitHub runs below cover both engines on the same commits) | see 2.2 |

### 2.2 GitHub "Checks" runs (read in the logs)

The release gate (`.github/workflows/checks.yml`) runs on every push:
unit, ESLint, type check, and the browser suite in Chromium and WebKit.
Several pushes in a row cancel the pending run, so many runs on the
development branch end "cancelled"; the table lists the latest finished ones.

| Run | Branch, commit | Unit | ESLint | Types | Chromium | WebKit |
|---|---|---|---|---|---|---|
| 47219489376 | live, `6ce757d` (v122) | 92/0 | ok | ok | 78/0 | 78/0 |
| 47226158417 | `data-refresh/47221317973-1`, `47359c0` (now live) | 92/0 | ok | ok | 78/0 | 78/0 |
| 47215892074 | live, `a09c74d` (v121) | 91/0 | ok | ok | 78/0 | 77/1 |
| 47221916154 | dev, `1eb5832` | 93/1 | ok | ok | 80/0 | 78/2 |
| 47244162734 | dev, `f7836fb` | 93/1 | ok | ok | 80/0 | 78/2 |
| 47246732170 | dev, `315e785` | 93/1 | ok | ok | 80/0 | 77/3 |
| 47247690499 | dev, `b2af258` (this audit's commit) | 93/1 | ok | ok | 80/0 | 78/2 |

So: **the live code is green on both engines**; **the development branch
is green on Chromium and red on WebKit**. The specification's history
(section 0.2) says the universe-map branch had failing unit and browser
runs; that is still true, for the reasons classified below.

### 2.3 Every failure, classified

Categories as the specification asks: application, fixture, network,
browser capability. Where the cause is not known it says so.

| Failure | Where | Seen in | Category | Evidence and reasoning |
|---|---|---|---|---|
| Unit "shell code never changes under an unchanged VERSION" | dev | every dev run, and locally | **fixture / release guard (expected)** | The lock hash in `tests/shell.lock.json` is for v122; shell files changed after it. Cleared by the project manager's next version bump. |
| WebKit "universe map: the Local Group and the nearby stars are drawn from the fixture … named" (message: "the Large Magellanic Cloud, beside the Milky Way, is bright: 44 at …") | dev only (`?universe=1` feature) | 47221916154, 47244162734, 47246732170, 47247690499 | **unresolved: application or browser capability** | Passes on Chromium in the same runs. The engineer's fix `a903304` (hide overlays while reading the canvas) is in all three commits and did not change the result. The feature is behind the development switch, so no ordinary visitor sees it. Needs a WebKit-side read of the canvas to decide. |
| WebKit "service worker: offline start, and a slow network falls back to the cached page in seconds" ("the page took 9269 / 9506 ms") | dev only | 47244162734, 47246732170, 47247690499 (9232 ms); in 47221916154 the same scenario failed earlier with "offline start failed: the engine never came up from the cache" | **unresolved: application regression on WebKit, or WebKit reload behaviour** | The diagnostics the test prints show a `page.reload()` that went straight to the network (`workerStart 0`, response after 9 s, the slow page shown), while a plain navigation in the same scenario fell back to the installed page in 2.7 to 2.9 s. The same scenario passes on live (`slow network: page shown after 2687 ms`, 47219489376; 2663 ms, 47226158417). `sw.js` differs between live and dev only in its SHELL list; `index.html` gained 14 lines. Not reproduced here (no WebKit in this sandbox). Real Safari behaviour is unverified. |
| WebKit "flight: continuous arc, exact landing, survey settles" ("survey should settle to P/SDSS9/color, got P/2MASS/color") | dev | 47246732170 only | **timing (suspected)** | Passed on WebKit in the two earlier dev runs and on live. Seen once. |
| WebKit "rail: a band without an Allsky image whose tiles are slow never flashes black" | live `a09c74d` | 47215892074 only | **timing (suspected)** | Passed on the next commit (`6ce757d`, 47219489376) and on the data refresh run. |
| WebKit renderer crash, retried and passed ("service worker: an update fetches every shell file by version…", attempt 1 of 2) | dev | 47247690499 | **browser capability (CI WebKit)** | The suite retries a scenario whose renderer crashed; the second attempt passed. Earlier engineers saw the same crashes in the lazy-dock scenario (webkit running note) and did not investigate them. |
| Non-failures worth knowing | both | every WebKit run | browser capability (handled) | WebKit logs a failed `fetch` of `data/constellation_zones.json` and `data/descriptions.json` as a page error even though the app catches it; the suite sets these aside and prints them. Playwright cannot fake cross-origin sky tiles for a worker-controlled page on WebKit, so two offline sky-pixel checks are "proven another way" there. |

No failure in any run read here was a network failure: the browser suite
answers every survey and catalogue host with routed fakes.

## 3. Startup with and without WebGL2 (work package step 3)

Method (ran): `scratchpad` script `webgl.mjs`, Playwright 1.63.0 driving
headless Chromium 157 at 390 x 844, service worker blocked, survey hosts
answered by a synthetic starfield, every other remote host refused (as
offline). Four launches of the live tree (`47359c0`) and the same four of
the development tree (`b2af258`); screenshots at 3, 8 and 25 s.

| Case | How WebGL2 was removed | What the browser offered (probed in the page) | What a person sees |
|---|---|---|---|
| A. WebGL2 available | nothing (SwiftShader software GL) | WebGL2 yes, WebGL 1 yes, WebAssembly yes | The sky, normally ([screenshot](baseline/webgl/live-A-webgl2-available-8s.jpg)). |
| B. Launch flag `--disable-es3-apis` | launch flag | **WebGL2 still yes** | The sky, normally. This flag does not remove WebGL2 in this Chromium; it is not a usable way to test the fallback. |
| C. Init script | before any app script: `HTMLCanvasElement.prototype.getContext` (and `OffscreenCanvas`) return `null` for `webgl2`, and `WebGL2RenderingContext` is deleted | WebGL2 no, WebGL 1 yes | Within 0.3 s, a red banner "The sky engine failed to start. Reason: the app could not finish starting. The details are in the browser console. Things to check: you are online; no content blocker or school/work network is blocking the sky-survey servers; and Lockdown Mode is off for this site. Then reload." with a Reload button ([screenshot](baseline/webgl/live-C-no-webgl2-initscript-8s.jpg)). Top bar, dock button and bottom bar stay drawn; the spectrum rail shows half-built behind the banner. |
| D. No GL at all | launch flags `--disable-gpu --disable-software-rasterizer --disable-webgl` | WebGL2 no, WebGL 1 no | The same banner as C ([screenshot](baseline/webgl/live-D-no-webgl-at-all-8s.jpg)). |

Console in C and D (identical on live and dev, ran):

```
[warning] Service worker registration failed (offline support disabled): Cannot read properties of undefined (reading 'update')   (Playwright blocks workers; see 3.2)
[pageerror] WebGL2 not supported by your browser
[error] Project Planetarium: startup failed: WebGL2 not supported by your browser
[error] Project Planetarium fatal: the app could not finish starting. The details are in the browser console.
```

What this shows (described, not fixed):

1. **The reason shown is wrong.** The engine says exactly what is missing
   ("WebGL2 not supported by your browser"), but `js/app.js` (live: the final
   `catch` of `main()`; dev: line 255) replaces every startup error with "the
   app could not finish starting" and the network/content-blocker/Lockdown
   advice. A person without WebGL2 is told to check their network. The
   specification (11.1, first bullet) asks for the opposite. There is no
   capability check before the engine starts.
2. **Nothing works without the sky.** The search box looks usable but its
   handlers are attached only after the engine starts
   (`initSearchUI(aladin)`). Typing "M31" shows no suggestions, and pressing
   Enter submits the bare HTML form, which **reloads the page to `/?`** and
   shows the same banner again (ran: `formreload.mjs` saw the main frame
   navigate from `/` to `/?`). The specification (11.1, second bullet) asks
   for search, profiles and tour captions to keep working.
3. **Reload is the only action offered**, and it cannot help.
4. The development tree behaves the same way ([screenshot](baseline/webgl/dev-C-no-webgl2-initscript-8s.jpg)).
   Its 3-D map has its own check (`js/universe/gl.js` throws "WebGL2
   unavailable" and `js/universe/mode.js` toasts "needs WebGL2"), but that is
   never reached when the sky itself cannot start.

### 3.1 First meaningful tile

With WebGL2 available, the boot cover's own mark `dsa:first-tile` came at
0.63 to 0.71 s after navigation and the cover was gone at 1.08 to 1.18 s (five
cold launches, section 5). These are against a local server with no network
delay and synthetic tiles; they say nothing about a real survey host.

### 3.2 The service-worker warning

The warning "Service worker registration failed (offline support disabled):
Cannot read properties of undefined (reading 'update')" appears in every
launch above because Playwright was told to block service workers
(`navigator.serviceWorker.register` then returns nothing usable). With
workers allowed (section 5, warm launches) registration succeeded, the page
was controlled and the caches `dsa-shell-v122` and `dsa-data` existed. The
wording reads as if a property access crashed; whether a real browser with
workers disabled shows the same line was not checked.

### 3.3 Real-device verification still needed

- iPhone Safari and an older Android phone **without WebGL2** (or with it
  disabled) to confirm the banner and the reload loop on real hardware.
- Safari with Lockdown Mode on (WebAssembly off): the 20 s engine timeout
  path in `js/app.js` was not exercised here.
- A real first tile from each survey host on a phone network (the
  specification's 8 s cold target), with `?debug=1`.

## 4. Screenshots of the live code

Method (ran): `shots.mjs`, the live tree `47359c0` served locally,
Playwright 1.63.0, headless Chromium 157, device scale 1, touch on below
1024 px, service worker blocked, interface guide pre-dismissed except in
the first state. **The sky imagery is a synthetic starfield, not a survey**:
the sandbox cannot reach the survey hosts, so every survey host is answered
with the same generated tile. It looks blocky when zoomed in (the same 512
px tile at every zoom level); that is the fixture, not the app. Wikimedia,
SIMBAD and Sesame are refused, as when offline. All 60 images were looked
at; they are in [baseline/screens/](baseline/screens/), named
`<width>x<height>-<state>.jpg`.

States: `01-first-launch-guide`, `02-sky-after-boot`, `03-layers-open`,
`04-spectrum-rail-open`, `05a-search-suggestions` (typed "M31"),
`05b-object-details-M31` (after Enter), `06a-tour-flight-midway` and
`06b-tour-arrived` ("Show me something cool"), `07-red-light`,
`08-3d-mode` (Cosmic web 3-D from the dock). Sizes: 320 x 568, 390 x 844,
768 x 1024, 1024 x 768, 1440 x 900, and 844 x 390 (landscape phone).

### 4.1 Problems visible in the screenshots

Each was seen in the image and, where marked, confirmed by the page's own
geometry (`report.json` of the run: element rectangles, overlaps, focus).

| # | Width | Problem | Evidence |
|---|---|---|---|
| S1 | 320 | **The top bar runs off the screen.** "Show me something cool" is cut at the right edge, and the red-light button sits at x 338 to 374 in a 320 px viewport: it cannot be tapped (Playwright's click failed for that reason; the run fell back to a scripted click). (The About button is hidden by design on phones; the brand button opens About.) | `320x568-02-sky-after-boot.jpg`; geometry: `redlight-toggle [338,10,374,46]`, `cool-btn [144,10,332,46]` |
| S2 | 320 | The search pill shrinks to "Sea…"; typed text scrolls so "M31" reads "/I31". The suggestion list is a 75 px column whose words break mid-word ("Andromed / Galaxy") and run past the right edge. | `320x568-05a-search-suggestions.jpg` |
| S3 | 320 to 1440 | The detail panel covers the coordinates readout at every size and, from 768 px up, the zoom buttons; on phones it covers part of the search field (the field is pushed off the bottom at 390 px). | geometry: `detail-panel x coords-hud`, `detail-panel x zoom-stack (36x80)`, `search-input [254,805,355,847]` at 390 |
| S4 | 768 to 1440 | The M31 detail panel is a full-height side sheet with four rows and about 70 % empty space. | `768x1024-05b…`, `1440x900-05b…` |
| S5 | 768, 1024, 1440 | The Constellation row is missing from M31's panel at these widths but present at 320 and 390. Probably the zone table (`data/constellation_zones.json`, loaded on idle) had not arrived when the panel was drawn and the row is not filled in later; not confirmed. | compare `390x844-05b…` with `1024x768-05b…` |
| S6 | 320, 390 | Toasts and the crosshair card cover the coordinates readout. | geometry: `coords-hud x toast-container`, `coords-hud x center-card` |
| S7 | 320 | The tour's name bubble beside the crosshair is cut at the left edge ("itch Head Nebula"). | `320x568-06b-tour-arrived.jpg` |
| S8 | 844 x 390 | Landscape phone: the layer dock shows only the "Sky guides" group above the fold; the spectrum rail squeezes nine stops into about 40 px, so the stops overlap the thumb. | `844x390-03…`, `844x390-04…` |
| S9 | 844 x 390, 768, 1024 | In the 3-D mode a sky toast stays on top ("Pan-STARRS isn't loading right now. Still showing 2MASS."), and the open layer dock and a tour toast overlap the 3-D view. The Pan-STARRS message is probably caused by the synthetic fixture, but it shows that sky-rail messages reach the 3-D view. | `844x390-08-3d-mode.jpg`, `1024x768-08-3d-mode.jpg`, geometry `layer-dock x toast-container` |
| S10 | 844 x 390 | The 3-D legend covers the Earth and most of the lower half of the view. | `844x390-08-3d-mode.jpg` |
| S11 | all | The 3-D legend says "Every point is a real galaxy or quasar at its **measured distance**". The distances are computed from measured redshifts with a cosmological model (README: flat Planck-2018); the specification (3.2) asks for this to be called an inferred, modelled map. A wording question, not a layout one. | `390x844-08-3d-mode.jpg` |
| S12 | all | Focus after closing the detail panel goes to the sky (`#aladin-lite-div`), not back to the search box or the control that opened it. | geometry: "focus after closing details" |
| S13 | all | Top-bar buttons are 36 x 36 CSS px (below the 44 x 44 the specification suggests); the suite checks 44 x 44 only for the toast close, legend close and tour Skip. | geometry of `redlight-toggle` |
| S14 | 390 to 1440 | No horizontal page overflow at any size (document width equals the viewport), and no focus landed inside an inert panel in any state captured. | `report.json`: `overflowX: false` everywhere |

Not checked here: 200 % browser zoom, a screen reader, the on-screen
keyboard on a phone, WebKit rendering, real imagery.

## 5. Startup, memory and responsiveness (headless, software rendering)

**These are headless Chromium figures with SwiftShader software
rendering on a 4-core sandbox, against a local server with no network
delay. They are not device figures and must not be compared with the
specification's targets (11.4), which are for a reference phone on a real
network.** They are a repeatable baseline for spotting regressions with the
same script. Method: `scratchpad/audit/perf.mjs` (and `uperf.mjs` for the
map), Chromium 157, viewport 390 x 844 for boots and 1280 x 800 for the
rest, metrics from the Performance API, the Chrome DevTools Protocol
(`Performance.getMetrics`, after a forced garbage collection where noted)
and a wrapped `requestAnimationFrame`. Live tree `47359c0` unless marked.

### 5.1 Start-up

| Measure | Cold (5 launches, fresh profile, no worker) | Warm (worker installed, 4 reloads) |
|---|---|---|
| DOMContentLoaded | 333 to 405 ms | 189 to 229 ms |
| First tile mark (`dsa:first-tile`, set by `js/bootbar.js`) | 633 to 707 ms | 523 to 574 ms |
| Boot cover gone | 1083 to 1177 ms | 973 to 1070 ms |
| Long tasks (> 50 ms) during boot | 4 to 7, longest 140 to 202 ms | not recorded |
| JS heap used after boot | 6.2 to 7.2 MB (the engine's WebAssembly memory is not part of this figure) | 5.9 to 6.4 MB |
| DOM nodes | 1,124 to 1,126 | |
| Requests to the app's own server on a warm start | | `index.html`, `sw.js` and three small data files (network-first page, stale-while-revalidate data); no code |

The app emits one performance mark of its own, `dsa:first-tile`; there are
no marks for "chrome ready", "engine ready" or "first meaningful sky".

### 5.2 What the first visit downloads

Same-origin files requested during a cold boot (58 requests), sizes as
served (raw) and gzip level 9 computed on the same bytes (GitHub Pages
compresses; its exact sizes were not measured):

| Part | Raw | Gzip |
|---|---|---|
| Sky engine (`js/vendor/aladin/aladin.js` and loader) | 2.39 MB | 0.84 MB |
| App JavaScript (48 modules) | 0.47 MB | 0.18 MB |
| Data at boot (`brightstars.json`, `descriptions.json`, `tours.json`, …; 5 files) | 0.47 MB | 0.15 MB |
| CSS, HTML, one icon | 0.15 MB | 0.08 MB |
| **Total** | **3.48 MB** | **1.25 MB** |

The service worker's install list (SHELL) is 107 files, 3.87 MB raw, 1.66
MB deflated (live); 122 files, 3.92 MB raw on dev. On-demand data not in
these figures: the cosmic web file `data/desi_web.bin` (10.08 MB, fetched
on the first entry to the 3-D mode), and on dev the map of the universe
fetched 53.4 MB from `universe/` on first entry (measured, `uperf.mjs`).
The Easter-egg track `assets/egg-crucified.mp3` (5.94 MB) is fetched only
when triggered.

### 5.3 Responsiveness and frames

| Measure | Result | Note |
|---|---|---|
| `requestAnimationFrame` callbacks while the sky sits still | 202 in 5 s (about 40 per second) | The loop never idles even with nothing changing; the app's own overlay loop is documented to idle, so this is most likely the engine's render loop (not attributed). The specification (11.4 "Idle") asks for no unnecessary continuous rAF. |
| Event Timing entries over 16 ms during clicks on the dock, rail, About, typing and a drag | 161 entries; p50 112 ms, p95 184 ms, max 208 ms | Under software rendering the engine's frames are slow, so input waits for them. Device figures are needed before reading anything into this. |
| Cosmic web 3-D, entering (switch to canvas shown, data cached by then) | 1.7 s | the first entry also downloads and decodes the 10 MB file |
| Cosmic web 3-D, frame interval while dragging | p50 150 ms, p95 233 ms, max 533 ms (about 7 frames per second at 1280 x 800, 3,000,000 points, software GL) | |
| Cosmic web 3-D, rAF callbacks while idle | 255 in 5 s | the mode has an idle drift |
| Map of the universe (dev, `?universe=1`), open to universe-on | 1.7 s | |
| Map of the universe, frame interval while dragging during the first data load | p50 16.7 ms, p95 1.72 s, max 5.15 s | the long gaps coincide with the 53 MB first load; the loader reads files on the main thread (a worker pool is a deferred item in the engine note) |

### 5.4 Thirty entries and exits of the 3-D mode

Cosmic web 3-D, live tree, 30 cycles of enter (dock switch), 0.8 s, exit
(button):

| After cycle | JS heap (after GC) | Canvases in the page | rAF per second afterwards |
|---|---|---|---|
| 1 | 7.2 MB | 4 | 42 |
| 10 | 7.3 MB | 4 | 48 |
| 20 | 7.4 MB | 4 | 44 |
| 30 | 7.4 MB | 4 | 42 |
| 16 s after the last exit | 7.4 MB | 3 (the 3-D canvas released after its 15 s grace) | |

No growth in JS heap or canvas count over 30 cycles. GPU memory and the
engine's WebAssembly memory are not observable this way.

### 5.5 Real-device measurements still needed

- Cold and warm start, first real tile, and memory on: an iPhone (Safari),
  a mid-range and an older Android phone (Chrome), an iPad, and a desktop
  with a real GPU in Chrome, Firefox and Safari.
- The 3-D mode and the map: frame times while navigating, and memory after
  30 entries and exits, on the same devices (the specification's 3.5 sixth
  criterion and 11.4 "Resource lifecycle").
- Idle power: whether the continuous rAF loop keeps the GPU busy on a phone.
- Transfer sizes as GitHub Pages actually serves them (compression, cache
  headers) from a phone network.

## 6. How to reproduce

The scripts used are scratch tools kept outside the repository (the
specification's protocol keeps measurement tooling separate until it is
reviewed). In outline:

1. `git archive 47359c0` into a folder; serve it with any static server.
2. Playwright with Chromium, launch args `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`.
3. Route the survey hosts (the `SURVEY_HOST_RE` list in
   `tests/browser/run.mjs`) to a generated tile; refuse other remote hosts.
4. For section 3, add the init script described in case C.
5. For section 5, read `performance.getEntriesByName('dsa:first-tile')`, the
   navigation entry, CDP `Performance.getMetrics`, and wrap
   `requestAnimationFrame` before the app loads.

The project manager may want these scripts committed under `tools/` as a
baseline harness; that is a decision for review, not taken here.
