# Project Planetarium — architecture

A static, build-free web app: plain ES modules, HTML and CSS, deployed as
files to GitHub Pages. No backend, no API keys, no accounts, no analytics.
This document maps the moving parts and the boundaries between them.

## Rendering

- **Sky imagery**: [Aladin Lite v3](https://github.com/cds-astro/aladin-lite)
  (v3.9.0-beta, **bundled** at `js/vendor/aladin/`, LGPL-3.0-or-later, with
  two local patches listed in `js/vendor/aladin/PATCHES.md`). A
  WebAssembly/WebGL core streams HiPS tiles and draws the celestial sphere.
  The app turns off all engine chrome, hides its logo link in CSS (Aladin
  Lite is credited in the About panel) and drives it through its public API.
  Which servers it loads imagery from is the app's decision, not the
  engine's: see [Imagery hosting and recovery](#imagery-hosting-and-recovery).
  A lost WebGL context is unrecoverable by the engine; `js/skyengine.js`
  listens for it and shows a reload banner.
- **Overlay engine** (`js/overlay.js`): one full-viewport 2D canvas and one
  animation loop shared by every drawn layer (star bloom, grid, horizon,
  constellations, the ISS, marker fades, the crosshair's ID bubble). Layers
  register `draw(ctx, view, state)` with a z-order; the loop idles
  completely when nothing is visible or animating.
- **Procedural renders** (`js/render3d.js`): one WebGL fragment shader draws
  planet/star/black-hole illustrations in the detail panel; real
  photographs (Wikimedia Commons) take precedence when curated in
  `data/renders.json`.
- **Cosmic web 3-D mode** (`js/cosmos3d.js`, `js/desidata.js`,
  `js/desiworker.js`, `js/earth3d.js`): a full-viewport WebGL point cloud of
  3,000,000 real DESI DR1 redshifts at their comoving positions, Earth at
  the origin. It is a separate mode, since a 3-D volume cannot live on
  Aladin's sphere, and nothing of it loads until the first flip of its dock
  switch. The ~10 MB `data/desi_web.bin` is decoded in a module Worker (on
  the main thread the decode froze the page for about 0.4 s on a desktop,
  and by estimate a second on a phone) into
  one interleaved 8-byte-per-point buffer. On exit the canvas shrinks to
  1×1 at once, and 15 s later every GL buffer, program and texture and the
  context itself are released, because the mode runs beside the sky
  engine's own WebGL context on phones with little memory. Sky-only
  controls are hidden and made inert while it is open; its legend stays up
  until the person closes it.

## Coordinate systems

- Everything user-facing is **ICRS J2000** decimal degrees; RA is displayed
  sexagesimally (`js/coordformat.js`).
- `js/astro.js`: J2000 ↔ alt-az for the observer (horizon layer, Sky Now,
  time-lapse camera), rise/set, angular separations.
- `js/constellation.js`: IAU constellation determination — J2000 is
  precessed to **B1875** (the epoch the IAU zone borders are defined in),
  then looked up in the VI/42 zone table.
- The time-lapse camera (`js/timesky.js`) holds the user's line of sight
  fixed in their **local frame** while the app clock moves.

## State & persistence

- `js/clock.js` is the single app clock (real time + scrub offset + play
  rate); every time-dependent layer subscribes to it.
- `js/prefs.js` is the single localStorage codec (namespace `dsa-`).
- The saved imagery band is stored by survey id (pref `band`), so adding,
  removing or reordering bands never needs a migration. Older installs
  saved a rail position; `js/bootband.js` converts it once, against the rail
  of that install's era. See [Which band the sky opens on](#which-band-the-sky-opens-on).
- The view controller (mode, zoom floors, share button, arrow-key panning)
  lives in `js/viewstate.js`; the layer dock and its lazy loading in
  `js/layersdock.js`; `js/app.js` is boot sequencing and wiring only.
  Starting the engine and fanning out its view events is `js/skyengine.js`;
  a tap on the sky is `js/skytap.js` (a tapped Gaia source's own record is
  `js/tappedsource.js`; a distance from a parallax only through
  `js/parallax.js`); the boot cover's milestones, the failure banner and the
  startup card are `js/startup.js`.
- An engine that cannot start: `js/capabilities.js` probes WebGL2, WebGL,
  WebAssembly, Workers and storage and says why in plain words;
  `js/limitedmode.js` carries on without a sky (search, details, About, tour
  captions). See [docs/how-it-works/startup.md](how-it-works/startup.md).
- `js/skysession.js` is where other modules get the sky engine and its
  controllers, and whether there is one (`skyState`: starting, ready or
  unavailable): `js/app.js` provides them once (`provideSky`) or says the
  sky will not come (`markSkyUnavailable`), and a module
  that needs them, a lazily loaded one included, asks there (`whenSky`,
  `skySession`) instead of being passed them through `js/app.js` or
  reading a global. It only says where they are: taking the view over
  still goes through `js/cameraowner.js`.
- `js/mapentry.js` is the one way into the map of the universe
  (`js/universe/`): its development switch (`?universe=1`), the Sky | Universe
  switch and the automatic opening; the dock's Universe row opens the map
  through it. When the map is released, this is its public entry.
- `js/navstate.js` is the one view state (`ViewState`: scene, sky view,
  band, time, selection), read on demand from the modules above, never kept
  as a copy; it reads and writes links and owns the address and its history
  entries. `js/commands.js` is the dispatcher every change of view goes
  through (search, selection, time, band, projection, scene, tours, Back and
  Forward), with checked payloads and results. See
  [docs/how-it-works/navigation.md](how-it-works/navigation.md).
- `js/cameraowner.js` is the one camera arbiter: flights, gyro tracking,
  time-lapse playback and the two 3-D modes are mutually exclusive, and
  manual input (reported by `js/viewstate.js`) ends an owner that yields to
  it.

## Imagery hosting and recovery

### Where tiles come from

`js/surveys.js` is the only definition of the spectrum rail: nine bands from
visible light to infrared, each with an explicit list of mirror URLs, best
first. The engine is handed a URL, never a registry id, because the engine
resolves ids only to CDS's own hosts. In November 2026 every survey path on
CDS's `alasky` host returned 404 while the registry still listed them: the
sky was simply black. CDS serves again, but it is now the last mirror of
any band that has others.

| Band | Coverage | Mirrors, in order |
|---|---|---|
| SDSS9 | part of the sky | IRSA, ESASky |
| Pan-STARRS | north of Dec −30° | MAST (S3) |
| DESI LS | about half the sky | CDS only (DR10, then DR11) |
| DSS2 | all-sky | IRSA, CASDA, ESASky, MAST, CDS |
| Gaia | all-sky | ESASky (DR4 map, then DR3) |
| 2MASS (default) | all-sky | IRSA, CDS |
| SPHEREx | all-sky, small gaps | CDS only |
| unWISE | all-sky | CDS only |
| AllWISE | all-sky | IRSA, ESASky, China-VO |

Flags on a table entry: `coverage: 'partial'` (no tiles in places; as the
only layer it would leave the sky black there, so it is never the base),
`cdsOnly: true` (no host but CDS
exists; the unit suite requires CDS to be last everywhere else), `gaps: true`
(tiles may have transparent holes). The About panel says which three bands
stop loading when CDS is down.

### Switching bands

The rail never re-sets the engine's base layer: replacing the base tore the
picture down and showed black until the new tiles arrived. A new band
instead rides above what is on screen, in three steps (`js/skylayers.js`,
driven by the rail in `js/spectrum.js`):

1. **Preflight**: the app fetches the mirror's `properties` itself. The
   engine loads layers strictly in order, so one hanging host inside its
   queue would freeze all imagery; a mirror that does not answer here never
   reaches the engine.
2. **Load**: the layer goes to the engine at opacity 0, because a layer
   whose tiles have not arrived paints black.
3. **Reveal**: once a real tile for it has arrived (seen through resource
   timing), it fades in, and only then is the outgoing layer removed.

An error naming the mirror's URL, or 10 s of silence, moves to the band's
next mirror; the mirror that worked is remembered for the session. When
every mirror fails, the person is told once and the rail glides back to the
band actually on screen. A partial band that loads but has nothing at the
current spot is not treated as a failure.

Once an all-sky band without gaps has painted and its tiles have gone quiet,
the layer under it is removed and it becomes the base, so a pan fetches one
band's tiles, not two. A partial band or one with gaps keeps the all-sky
base beneath it: the base is what the watchdog judges, and a transparent
gap must show a band below, not black. Those
same all-sky bands without gaps are asked for JPEG tiles when their mirror
offers JPEG and no webp: a colour PNG tile can be several times the size,
and only partial or gappy bands need PNG's transparency.

### The boot watchdog

`js/watchdog.js` checks every second whether the base layer has painted (a tile
response under its URL, with the layer in the engine's stack). If the boot
band's host errors, or is silent for 14 s, it walks a fallback list: the
boot band's other mirrors first, then the rescue bands in `RESCUE_IDS`
(DSS2, 2MASS, AllWISE, each all-sky with a non-CDS mirror; the unit suite
enforces this). Each candidate goes through the same preflight, load and
reveal and is slotted in **under** any band the person has already picked,
so their choice stays on screen and on the rail. When the rescue moved the
rail too, a toast says which band is showing; when nothing answers, a toast
says the imagery is not loading. If the engine ever ends up with no image
layer at all, the watchdog starts again.

The engine's own fallback (it installs CDS's DSS when its load queue drains
empty) is switched off, since it would add a layer the app does not track.

### The boot cover

`js/bootbar.js` keeps the loading cover up until the chrome is wired **and**
a real HiPS tile (`Norder…/Npix…` or `Allsky`, not a side file) has
arrived, plus 400 ms. Earlier versions lifted on the first descriptor
request, seconds before anything painted. A 4.5 s ceiling lifts it anyway,
so a blocked network can never trap taps behind it, and a boot that stops
making progress gets a help box with Reload and Reset buttons.
`js/nightboot.js`, loaded ahead of the cover's markup, applies red-light
mode before the cover first paints.

### Which band the sky opens on

`js/bootband.js` is a pure function of the stored preferences and the link
being opened (unit-tested over every historical install state). A shared
link wins, then the saved band, then 2MASS. It never opens on a band that
has left the rail (Fermi, NVSS), and never opens on a partial-coverage band
from a saved preference: without a link the view starts at the galactic
centre, where SDSS and DESI LS have no data and would paint black. A shared
link naming a partial band is honoured, as an overlay above an all-sky base.

## Catalogue service failover

`js/services.js` lists the mirrors of each live catalogue service, best
first; `fetchFromMirrors()` in `js/net.js` walks the list with an 8 s
timeout per mirror and starts the next call at whichever mirror answered
last, so a dead primary costs one timeout per session. A 400 stops the walk
(every mirror would reject the same query); a network error, a timeout,
another HTTP error or a 200 that does not parse moves on.

| Service | Used for | Mirrors |
|---|---|---|
| SIMBAD TAP | object details on tap, Galaxies and Black holes layers | CfA (`simbad.harvard.edu`), then CDS |
| Sesame | name search after the local catalogue | CfA (`vizier.cfa.harvard.edu`), then CDS |
| VizieR TAP | AGN & quasars layer (Milliquas) | CDS only |
| Gaia DR3 HiPS catalogue | Gaia stars layer | two CDS hosts |

The CfA mirrors are first because during the November 2026 outage CDS's
SIMBAD returned 404 for every query; CDS stays as a fallback. When no mirror
answers, the person sees one plain message (offline is named as such), a
layer that cannot load switches itself back off, and the detail panel
closes rather than showing nothing. Credits name the mirror that served
("SIMBAD (CfA mirror)").

## Data pipelines

Two kinds of data, deliberately separated:

1. **Bundled snapshots** (`data/…`, committed): refreshed by
   `.github/workflows/data-refresh.yml` on schedules (the ISS orbit daily,
   exoplanets weekly, the rest monthly). Each dataset is validated and
   refreshed on its own: one that fails keeps its last committed files
   (`tools/keep-previous-snapshot.sh`) and the others still commit. The two
   upstream git sources (OpenNGC, d3-celestial) are pinned to reviewed
   commits. The whole unit suite runs on the refreshed tree before the
   commit, because the commit carries `[skip ci]`; the commit then reaches
   the live branch through the release gate like any other. Provenance (sha256,
   source, time, run id) goes to `data/PROVENANCE.json`.
2. **Live queries** (never persisted): the catalogue services above. Other
   fetches go through `fetchText()` in `js/net.js` (10 s timeout, one retry
   except on a 4xx).

## External provider boundaries

| Provider | What crosses the wire | When |
|---|---|---|
| IRSA, ESASky, CASDA, MAST (S3), China-VO, CDS `alasky` | HiPS imagery tiles | continuously while the sky is shown |
| SIMBAD, Sesame (CfA or CDS), VizieR (CDS) | TAP and name queries | object taps, search, live layers |
| Wikimedia Commons | photographs | detail panel of famous objects |
| NASA Exoplanet Archive, CelesTrak, OpenNGC, VizieR, d3-celestial | dataset snapshots | **GitHub Actions only** — never from users' browsers |
| Wikipedia (REST API) | two-sentence object descriptions (CC BY-SA 4.0, attributed in-app) | **GitHub Actions only** — bundled as `data/descriptions.json` |
| NOIRLab Astro Data Lab | DESI DR1 redshift subsample for the 3-D mode | **GitHub Actions only** — bundled as `data/desi_web.bin` |

**Location.** `js/observer.js` is the only place a device location enters
the app, and it rounds latitude and longitude to 0.1° (about 11 km) there.
Horizon, rise/set and ISS maths run on the device, but the location does
not stay purely local: Sky Now points the view at the zenith, and the view
centre is what catalogue layers query and what shared links contain. The
rounding means no full-precision location exists anywhere in app state.

## Caching, offline and updates

`sw.js` uses two kinds of cache:

- **The shell cache**, `dsa-shell-<VERSION>`: every file in the `SHELL` list
  (HTML, CSS, JS including the bundled engine, the worker, icons and a few
  small data files), served **cache-first**, so a warm load makes no
  network requests for code. A returning visitor therefore receives changed
  code only when `VERSION` changes. The unit suite enforces this with a
  lock file (`tests/shell.lock.json`, written by `tools/shell-lock.mjs`):
  a change to any shell file under an unchanged `VERSION` fails CI.
  Activation deletes older `dsa-shell-*` caches only, since sibling
  projects share the origin.
- **The data cache**, `dsa-data`: runtime files under `data/`. It is not
  versioned, so a deploy no longer throws away the 10 MB galaxy map. Small
  files are stale-while-revalidate; `desi_web.bin` is revalidated with a
  conditional request at most once a day. Activation first moves any data
  an older version kept in its own shell cache into `dsa-data`.

Navigations are network-first but raced against a 2.5 s timer: on a weak
signal the cached page is shown, and the late network answer still
refreshes the cache. Media and Range requests bypass the worker (iOS audio
rejects a cached full-body response). Cross-origin requests (tiles, TAP,
photographs) are never cached.

Update flow: `js/swboot.js`, loaded from the always-fresh `index.html`,
forces a cache-bypassing update check on every load. When a new worker takes
control mid-session it asks the worker its version and reloads once for
that version (at most three reloads per tab session), so a second deploy in
the same session also reloads.

`sw.js` `VERSION` and `js/version.js` `SHELL_VERSION` (shown in About) are
bumped together by hand; a unit test fails if they differ.

## Security posture

- CSP (meta tag — GitHub Pages cannot set headers): scripts from `'self'`
  only (+`wasm-unsafe-eval` for the engine core); workers from `'self'`; no
  inline scripts (the boot bar, night-mode boot and service-worker
  bootstrap are external files for that reason); no objects;
  `base-uri 'self'`. A frame-buster in `js/bootbar.js` stands in for
  `frame-ancestors`, which a meta CSP cannot set. User- and data-derived
  strings reach the DOM via `textContent` or an HTML escaper.
- ESLint enforces the no-dynamic-code family; CodeQL runs on pushes and
  weekly. Every GitHub Action is pinned to a commit SHA, and Dependabot
  proposes updates weekly.

## Deliberate product decisions

- Animations do not consult the operating system's reduce-motion setting.
  The Animations switch in the layer dock is the only control (many
  desktops report reduce-motion without the user having chosen it, which
  froze the app). Do not add a `prefers-reduced-motion` check.
- The sky never opens on a partial-coverage band from a saved preference
  (see above).

## Testing

| Suite | What | When |
|---|---|---|
| `tests/unit.mjs` | 52 tests: the maths, the pure logic modules, the survey and service tables, mirror failover, health-check verdicts, data sanity, vendored-code hashes, the shell and version-bump guards, the modulepreload list | every push (the release gate, `checks.yml`); also before each commit of `data-refresh.yml` |
| `tests/browser/run.mjs` | 56 scenarios of the real app and bundled engine; survey and catalogue hosts are routed fakes, so it runs the same during a real outage | every push (the release gate), in headless Chromium and WebKit |
| `tests/health-check.mjs` | replays every live call against the real hosts; verdicts OK, DEGRADED or OUTAGE (warnings, green) and DRIFT or FAIL (the job fails) | daily and on demand, never on push |
| `tests/live-sky.mjs` | boots the real app on each band against the live servers and checks the sky disc is lit | on demand (`live-sky.yml`) |
| ESLint, CodeQL | security invariants | ESLint: every push (the release gate); CodeQL: code pushes and weekly |
| `npm run typecheck` | static types from JSDoc (below) | every push (the release gate) |

The release gate (`checks.yml`, README.md "Releasing") is what publishes
the site: only a live-branch commit that passed every check above it is
deployed, and branch protection refuses a live-branch commit without them.

### Type checking

Types are written as JSDoc comments in the plain modules, so what ships is
still the JavaScript a reader can open; nothing is compiled or bundled. The
TypeScript compiler only reads it: `npm run typecheck` runs a pinned version
(`package.json`) with `jsconfig.json` (`checkJs`, `strict`, `noEmit`), and CI
runs the same command (`lint.yml`, job "Type check (JSDoc)").

The check covers an explicit list of files (`files` in `jsconfig.json`),
which only ever grows. A module joins when it and every module it imports
check clean; an error is fixed, never silenced with `@ts-ignore` or
`@ts-nocheck`. A cast (`/** @type {T} */ (x)`) is used only where an
invariant the compiler cannot see guarantees it, and the line says which.

Checked today (the list in `jsconfig.json`):

- `js/`: `version`, `nightboot`, `swboot`, `prefs`, `motion`, `clock`,
  `cameraowner`, `navstate`, `commands`, `surveys`, `bootband`, `services`, `net`, `tilesignal`,
  `testhooks`, `skylayers`, `gestures`, `toast`, `coordformat`, `simbad`,
  `lightbox`, `sound`, `constellation`, `objnames`, `descriptions`,
  `render3d`, `detailpanel`, `tours`, `ui`, `startup`, `skyengine`,
  `watchdog`, `skytap`, `skysession`, `tappedsource`, `parallax`,
  `capabilities`, `limitedmode`,
  `astro`, `observer`, `planets`, `markers`, `overlay`, `grid`,
  `starbloom`, `planetslayer`, `markerfade`, `timesky`, `horizon`;
- `js/universe/`: `units`, `tiers`, `geometry`, `data`, `upc`, `sbf`,
  `camera`, `gl`, `layer`, `handover`, `labels`, `input`, `loader`,
  `scene`, `layers/points`, `layers/edge`, `shaders/chunks`,
  `shaders/points`, `shaders/shell`;
- `js/types/`: every contract file (below) and `conformance.js`.

Not yet (errors under the same settings, December 2026): the rest of `js/`
about 835 (largest: `cosmos3d.js` 169, `spectrum.js` 89, `layersdock.js` 83,
`searchui.js` 62, `catalogs.js` 55), the rest of `js/universe/` 203 (`mode.js` 115,
`probe.js` 52, `scale.js` 36), and `sw.js` 34 (a worker: it
needs the `webworker` library in a configuration of its own). Most are
parameters without a type. `js/vendor/satellite/` (122) is vendored and
hash-checked, so it is never edited: `js/iss.js` joins with a declaration
file for it. `js/ui.js` used to gate most interface modules; split into
toasts, the detail panel, tours and the rest, it no longer does.

### Interfaces

The contracts between the rendering engines, the controllers and the data
providers are JSDoc typedefs in `js/types/`, one file per side. They hold no
code: modules name them inside comments (`import('./types/…').Name`), so the
browser never loads them and they are not in the service worker's shell (a
unit test checks both).

| File | Contracts | Implemented by |
|---|---|---|
| `map-engine.js` | `FrameState`, `View`, `Viewport`, `Camera`, `Navigator`, `AttachInput`, `Renderer`, `Program`, `Pass`, `Layer`, `LayerRegistry`, `Scene` | `universe/camera.js`, `gl.js`, `layer.js`, `scene.js`, `layers/*.js` |
| `sky-engine.js` | `SkyEngine`, `SkyFactory` (the engine's `A`), `SkyCatalog`, `SkySource`, `SkyImageLayer`, `SkyEngineView`; the overlay's `SkyOverlay`, `OverlayLayerSpec`, `OverlayView` | Aladin Lite (vendored); `overlay.js` |
| `controllers.js` | `ViewOwnership`, `AppClock`, `UniverseModeSwitch`, `Rail` | `cameraowner.js`, `clock.js`, `universe/mode.js`, `spectrum.js` |
| `navigation.js` | `ViewState`, `LinkView`, `ViewTarget`, `Command`, `CommandResult`, `NavPorts`, `TourStop`, `SearchOutcome`, `LookupOutcome` | `navstate.js`, `commands.js` (ports: `detailpanel.js`, `searchui.js`, `skytap.js`, `tours.js`, `timeui.js`, `layersdock.js`) |
| `providers.js` | `ServiceKey`, `Mirror`, `Service`, `NetError`, `MirrorAnswer`, `CatalogueFetch`, `NameResolution`, `NameResolver`, `Meta`, `MetaFile`, `FileJob`, `Loader`, `LoadSession` | `services.js`, `net.js`, `search.js`, `universe/data.js`, `universe/loader.js` |

`sky-engine.js` is the whole surface of Aladin Lite the app relies on,
including the engine internals the rail reaches into: what an engine
upgrade must keep. `globals.d.ts` declares the engine's global `A` for the
checker. A factory proves its contract where it is written (`@returns
{Renderer}`); `conformance.js` proves the modules whose exports are the
contract (the clock, view ownership, mirror failover). Still unproven,
because the modules are not checked yet: `UniverseModeSwitch`, `Rail` and
`NameResolver`.

Test and measurement hooks live in one module, `js/testhooks.js`: the app
writes `facts` there for the browser suite and never reads them back, and
reads the `overrides` a test installs (as JSON under the sessionStorage key
`dsa-testhooks`, before the app starts) only from there. The app keeps no
`window.__` globals; the one exception is the Easter egg's own
`window.__eggWanted`, which stays exactly as the owner asked (a unit test
holds both). The boot cover (`js/bootbar.js`, a classic script that runs
before any module) reads its one override from the same key, marks its
first tile with `performance.mark('dsa:first-tile')`, and hears from the app
through `dsa:boot` events on `document` rather than a global. The suite's
own instrumentation (`window.__aladin`, `__toasts` and the like) is set by
the suite's init scripts in the page, never by the app.

Manual tools, each with an on-demand workflow because development sandboxes
cannot reach most astronomy hosts: `tools/probe-hips.mjs` (which hosts
serve a survey with CORS), `tools/preview-hips.mjs` (what a candidate
survey looks like in the engine) and `tools/probe-services.mjs` (catalogue
mirrors, with the app's real queries).

WebKit in CI is still not an iPhone; the pre-release on-device pass is
`docs/DEVICE-CHECKLIST.md`.
