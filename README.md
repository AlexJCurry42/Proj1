# Project Planetarium

**Project Planetarium**: an interactive, browser-based map of the entire sky — imagery from visible
light to infrared, stars, galaxies, nebulae, exoplanets, Solar System
planets, the ISS overhead, and a dedicated **black
holes** layer covering stellar-mass X-ray binaries and supermassive black
holes (28 curated measured entries including the two EHT-imaged flagships,
plus the full live AGN/quasar population).

*A personal project by a single person, made with Claude (Anthropic's AI
assistant) — for exploration and education, with no warranty and no
affiliation with any organization named below. Full disclosure and
disclaimers in [About this project](#about-this-project).*

Designed for the general public with scientific-tool standards: an
Apple-native liquid-glass UI floats over a full-bleed sky — search bar
bottom-center like iOS Safari, a collapsible layers dock on the left, a
vertical **spectrum rail** on the right that scrubs the imagery through
nine surveys from visible light to infrared with live cross-fades. First
load starts calm (every catalogue layer off and one switch away; only the
horizon guide is on, and only where location is already allowed), and famous
objects — the Sun, Moon and every planet, well-studied exoplanets,
bright stars, and all black holes — open with real photographs,
official artist impressions, or an animated **3-D render** generated
in-browser from published parameters. Renders are explicitly labeled as
illustrations, never passed off as observations.

For stargazers: all 88 constellations (figures, names, optional
boundaries), a **horizon & compass overlay** — on by default once your
location is known — that draws YOUR horizon, cardinal directions and zenith on the sky, plus a
moderate **horizon lock** that gently re-levels the view after each pan
settles, so "up" stays up (it waits out drags and inertia flings, fades
out entirely when zoomed onto an object, and never undoes a deliberate
two-finger rotation: an assist, not a cage),
an adaptive **coordinate grid** (a custom RA/Dec graticule: spacing
cross-fades continuously with zoom, coordinate labels are pinned to the
screen edges so the scale readout sits still, and the lines curve
exactly as the projection does, making any distortion visible),
guided **tours** that fly
three-act flights to the sky's greatest hits, the complete **NGC/IC
catalog** (about 12,000 objects from OpenNGC, magnitude-tiered by zoom),
the **ISS** with live pass predictions (SGP4, computed on-device — part
of the Solar System layer, appearing once your location is known),
and **Sky Now** — one tap flies to your zenith, and with the compass
toggle on, the view tracks the phone live (sensor-smoothed gyro +
compass, computed entirely on-device). A **time scrubber** (the clock
button) shows the sky for any date and time — and can PLAY it: time-lapse
the whole sky at a minute, an hour, or a day per second — Solar System positions,
the horizon overlay, the ISS and Sky Now all follow one shared app
clock, with an amber chip marking the shift. Once your location is
known the scrubber is a true planetarium: the camera holds your line
of sight in YOUR sky, so setting a date turns the heavens to that
moment and playback streams the stars wheeling across the view in
real time. Once your location is
known, every object's detail panel adds **visible-tonight rows**: is it
up right now, and when does it rise and set from where you stand. Two
projections: orbit the celestial sphere from outside, or stand inside
it, planetarium style.

A faint **center crosshair** marks the view center, and whenever a known
deep-sky object — a Messier or curated NGC/IC showpiece, or any tour
destination — sits under it, a small card names it (type, catalog id, and
the full description when one is known); zoomed in close, a subtle
**bubble label** also pins the name and type beside the object itself,
moving with the sky. Identification is a property of the view itself: it
works even when that object's layer is switched off (and it stands down
politely when a tour's toast has already announced the destination).

And beyond the sphere entirely: **Cosmic web 3-D** (layer dock →
Universe) hands the viewport to a WebGL point cloud of **3 million real
galaxies and quasars from DESI Data Release 1** — the largest 3-D map of
the universe — drawn at their comoving positions with Earth at the
center. Drag to orbit, pinch or scroll to fly through the filaments;
every point is a real measured redshift (distances via flat Planck-2018
ΛCDM, disclosed and credited in-app), subsampled uniformly from 18.7
million redshifts by the data pipeline. The ~10 MB map loads only when the
mode is first opened and is decoded off the main thread. DESI's imaging
half (the Legacy Surveys DR10) is on the spectrum rail as the deepest
optical stop.

Object detail panels carry the full record: type, coordinates, magnitude,
spectral type, distance, **constellation** (the official IAU
determination — Roman 1987 zones after precessing to B1875, not a
nearest-label guess), visible-tonight rows, and SIMBAD/NED/Wikipedia
links. First-timers get a one-time, skippable **guided tour** of the
interface, a tappable coordinates readout that explains RA/Dec, and a
**controls sheet** (press ?) listing gestures and keyboard shortcuts
(/ search, + − zoom, Esc close). The arrow keys pan the sky once it has
focus.

Also: instant search suggestions from the curated catalogs, shareable
permalinks for any view (plus a native share button), installable as a
PWA with an offline-cached shell, red-light night-vision mode, an
**Animations switch** in the layer dock (on by default for everyone;
flipping it off makes every flight, fade, reveal and CSS transition
instant, persistently; by the owner's decision the operating system's
reduce-motion setting is not consulted), a hushed
**sound design** synthesized in-code with WebAudio (textural air and
muted glass-tap responses on flights, wavelength changes, switches and
panels; off until switched on with "Sound effects" in the layer dock, by
the owner's decision — plus one bundled Easter-egg music track, supplied by the
project owner, that plays only when deliberately triggered), and
preferences that persist locally. **No tracking, no analytics, no
accounts — ever.**

Licensing: the app's **own code** is MIT. Bundled third-party components
keep their own licenses — [Aladin Lite](https://github.com/cds-astro/aladin-lite)
v3.9.0-beta (LGPL-3.0-or-later, vendored in `js/vendor/aladin/`),
satellite.js (MIT, `js/vendor/satellite/`) — and all astronomical data
and imagery remain under their providers' licenses, credited in-app
in the About panel. Bundled object descriptions are adapted from
English Wikipedia (CC BY-SA 4.0), each linked to its source article
in-app.

Built with [Aladin Lite v3](https://aladin.cds.unistra.fr/AladinLite/) as the
sky-rendering engine — **bundled with the app** (pinned v3.9.0-beta, no
mutable CDN dependency). No build step, no framework, no backend, no API
keys — plain ES modules, HTML and CSS.

## About this project

Project Planetarium is a **personal project, made by a single person** —
not a team, a company, or an institution — and it was **made with
Claude**, Anthropic's AI assistant: the large majority of the code,
tests, and documentation were written by Claude (via Claude Code),
working under the project owner's direction, requests, and review.
That fact is worth disclosing plainly, and it comes with the
disclaimers that honestly follow from it:

- **No warranty of any kind.** The software is provided *as is*, per the
  MIT license — no guarantee of correctness, fitness for any purpose, or
  freedom from defects. Use it at your own risk.
- **For exploration and education only.** This is a hobby planetarium,
  not a scientific instrument. Do not rely on it for research,
  publication, telescope pointing, navigation, or anything where
  precision matters — consult the primary catalogs and professional
  tools instead. Planet and Moon positions in particular are
  approximate (geocentric, ±arcminutes; the Moon up to ~1° from
  parallax).
- **AI-assisted code can contain mistakes.** The project carries a CI
  test suite (unit tests plus browser regression scenarios in Chromium
  and WebKit) and everything is reviewed before shipping, but a
  single-person hobby project — AI-assisted or not — cannot promise the
  scrutiny of a production team. If something looks wrong, it might be.
- **No affiliation or endorsement.** This project is not affiliated
  with, sponsored by, or endorsed by Anthropic, CDS Strasbourg, NASA,
  ESA, IPAC/Caltech, CelesTrak, the Wikimedia Foundation, or any other
  organization named here. Their names appear solely to credit data and
  services they make publicly available, which remain under their own
  licenses and terms. All trademarks belong to their respective owners.
- **Best-effort everything.** Maintenance, bug fixes, and the hosted
  site's availability run at hobby cadence. The app may break, lag
  behind upstream changes, or go away; nothing here is a service with
  any commitment attached.

Found a bug, or something that doesn't look right? Please open an issue
at [github.com/AlexJCurry42/Proj1](https://github.com/AlexJCurry42/Proj1/issues)
— reports are genuinely welcome.

## Running it

Aladin Lite requires the page to be served over HTTP(S); it will not work if
you open `index.html` directly via `file://`. From the project root:

```sh
python3 -m http.server 8000
```

Then open `http://localhost:8000/` in Chrome or Firefox. Any other static
file server (`npx serve`, `php -S`, etc.) works equally well.

## File structure

```
index.html            Page shell: boot cover, top bar, layer dock, spectrum rail, bottom bar
manifest.webmanifest  PWA manifest
css/style.css         Liquid-glass design system, red-light mode, one --spring motion token
sw.js                 Service worker: cache-first shell, unversioned data cache (offline PWA)

js/nightboot.js       Classic script: red-light mode before the boot cover paints
js/bootbar.js         Classic script: boot cover and loading bar, frame-buster, startup help
js/swboot.js          Classic script: registers sw.js, reloads once per new version
js/app.js             Entry point: boot order and wiring
js/startup.js         Boot cover milestones, the failure banner, the debug console
js/skyengine.js       Starting the sky engine; its view events, fanned out
js/skysession.js      Where other modules get the sky engine and its controllers
js/watchdog.js        The sky watchdog: a base layer that never paints is replaced
js/skytap.js          A tap on the sky: the object's own record or SIMBAD
js/version.js         Shell version shown in About (bumped with sw.js VERSION)

js/surveys.js         The nine imagery bands and the mirrors each is served from
js/bootband.js        Which band the sky opens on (pure function; legacy prefs converted)
js/spectrum.js        Spectrum rail: the control, its thumb, chip and keyboard
js/skylayers.js       The rail's image layers: preflight, invisible load, fade-in, mirror failover, rescue
js/services.js        Catalogue service mirrors (SIMBAD, Sesame, VizieR, Gaia catalogue)
js/net.js             fetchText (timeout + retry) and fetchFromMirrors (failover)
js/viewstate.js       View mode, zoom floors, permalink, share, arrow-key panning, HUD
js/layersdock.js      Every layer-dock switch, its lazy loading and consent flows
js/mapentry.js        The way into the map of the universe: its switch, Sky | Universe, auto-open
js/dock.js            Layer-dock building blocks: toggles, sections, collapse
js/cameraowner.js     Who owns the view: gyro, time-lapse and 3-D mode exclude each other
js/prefs.js           localStorage preferences (one namespace and codec)
js/motion.js          The Animations switch (the OS reduce-motion flag is not used)
js/sound.js           Synthesized WebAudio sound effects

js/overlay.js         One canvas, one loop for every sky-drawn layer (idles when still)
js/constellations.js  88 constellations: figures, names, boundaries (overlay layer)
js/constellation.js   IAU constellation of a position (precess to B1875, VI/42 zones)
js/grid.js            RA/Dec coordinate grid (overlay layer)
js/horizon.js         Local horizon, cardinal directions, zenith, horizon lock
js/starbloom.js       "Clean bright stars": catalogue glows over plate artifacts
js/markerfade.js      Marker cross-fades for layer toggles (overlay layer)
js/markers.js         Canvas-drawn catalogue marker icons
js/centerid.js        Crosshair identification: card and bubble for the object at centre

js/catalogs.js        SIMBAD galaxies, Gaia stars, Deep sky (Messier + OpenNGC), exoplanets
js/blackholes.js      Stellar-mass and supermassive black holes, live AGN/quasars
js/conesearch.js      Shared live TAP cone-search layer skeleton
js/planets.js         Self-contained Solar System ephemeris (no external calls)
js/planetslayer.js    Solar System markers (Sun, Moon, planets) on the engine
js/iss.js             The ISS in the Solar System layer: live SGP4 (overlay layer)
js/vendor/satellite/  Vendored satellite.js SGP4 submodules (MIT)
js/vendor/aladin/     Vendored Aladin Lite v3.9.0-beta (LGPL; PATCHES.md lists changes)
js/vendor/PROVENANCE.json  sha256 of every vendored file

js/observer.js        Device location: one permission flow, rounded to 0.1° on entry
js/loccard.js         In-app location consent card (no cold browser prompts)
js/skynow.js          Sky Now and gyro/compass tracking; location-failure wording
js/astro.js           Spherical math: vectors, alt-az ↔ RA/Dec, GMST, rise/set
js/clock.js           The app clock: the time scrubber's single source of truth
js/timeui.js          Time scrubber UI: picker, time-lapse play, amber chip, Easter egg
js/timesky.js         Time-lapse camera: holds your line of sight as the clock moves

js/search.js          Sesame name resolution (via mirrors) and coordinate parsing
js/searchui.js        Search box UX: recents, suggestions, submit flow
js/suggest.js         Instant search suggestions from the curated catalogues
js/objnames.js        One canonical spelling for object names
js/descriptions.js    Bundled two-sentence object descriptions
js/ui.js              Global keyboard, About panel, red-light toggle
js/toast.js           Toasts: one at a time
js/detailpanel.js     The object detail panel
js/tours.js           "Show me something cool" flights
js/simbad.js          SIMBAD object types and cone search for the panel
js/lightbox.js        The enlarged-image lightbox
js/gestures.js        Swipe-to-dismiss for cards, toasts and phone sheets
js/coordformat.js     Sexagesimal RA/Dec for display
js/guide.js           First-run guided tour of the interface
js/render3d.js        WebGL procedural renders (planets, stars, black holes)

js/cosmos3d.js        Cosmic web 3-D mode: WebGL point cloud, legend, release on exit
js/desidata.js        Decoder for data/desi_web.bin
js/desiworker.js      Module Worker that runs that decoder off the main thread
js/earth3d.js         The Earth at the centre of the 3-D map

data/                 Curated and Action-refreshed data; PROVENANCE.json records origins
assets/               Icons, the Earth land mask, the Easter-egg track

tests/unit.mjs        Unit suite (plain Node)
tests/browser/run.mjs Browser regression suite (Playwright: Chromium or WebKit)
tests/health-check.mjs  Live-endpoint health check (daily in CI)
tests/live-sky.mjs    Live check that every band paints (manual)
tests/shell.lock.json Hash of the shell for the current VERSION (see Releasing)

tools/shell-lock.mjs        Records the shell hash after a version bump
tools/probe-hips.mjs        Finds hosts serving a HiPS survey with CORS (manual)
tools/preview-hips.mjs      Renders candidate surveys in the engine (manual)
tools/probe-services.mjs    Replays catalogue queries against mirrors (manual)
tools/fetch_desi_web.py     Builds data/desi_web.bin (data-refresh.yml)
tools/fetch_descriptions.py Builds data/descriptions.json (data-refresh.yml)
tools/keep-previous-snapshot.sh  Restores a dataset whose refresh failed
tools/make_earth_mask.py    Builds assets/earth_land.png (run by hand)

docs/ARCHITECTURE.md     How the parts fit: imagery hosting, failover, caching, tests
docs/DEVICE-CHECKLIST.md Pre-release pass on a real iPhone

.github/workflows/    data-refresh.yml (the one data pipeline); unit-tests, browser-tests,
                      lint (on push); health-check (daily); hips-probe, hips-preview,
                      service-probe, live-sky (manual)
.github/dependabot.yml  Weekly updates for the SHA-pinned actions
eslint.config.mjs     Lint rules (security invariants)
package.json          No dependencies — exists so Node runs the tests as ES modules
```

## Tests

```sh
node tests/unit.mjs                            # 52 tests, plain Node, no network
BROWSER_ENGINE=chromium node tests/browser/run.mjs   # 56 scenarios
SCENARIOS='rail|watchdog' node tests/browser/run.mjs  # a subset, by regex
node tests/health-check.mjs                    # live: needs the real network
npm run typecheck                              # JSDoc types (fetches the pinned compiler)
```

The unit suite needs only Node (≥ 18; CI uses 22). It covers the maths,
the survey and service tables, the boot-band logic, mirror failover, the
health check's verdicts, data sanity and the release guards; see
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#testing).

The browser suite needs Playwright and a browser
(`npm i --no-save playwright@1.56.1`, then
`npx playwright install chromium` or `webkit`). It runs the real app with
the bundled engine; survey and catalogue servers are routed fakes, so it
does not need the network. The full run takes over ten minutes.

In CI, every push to every branch runs the release gate, `checks.yml`: the
unit suite (`unit-tests.yml`), ESLint and the type check (`lint.yml`) and
the browser suite in Chromium and WebKit (`browser-tests.yml`). CodeQL runs
separately (`codeql.yml`). `health-check.yml` runs the live health check daily and on demand, never on
push, so an upstream outage cannot redden a code change. Each check ends
OK, DEGRADED or OUTAGE (a warning; the job stays green) or DRIFT or FAIL
(something in this repository must change; the job fails).

## Releasing

`sw.js` serves the app shell cache-first, so returning visitors get changed
code only when its version changes.

1. Bump `VERSION` in `sw.js` and `SHELL_VERSION` in `js/version.js` to the
   same new value (`dsa-shell-v118` and `v118`).
2. Run `node tools/shell-lock.mjs` and commit `tests/shell.lock.json` with
   the bump. Without it, the unit test "shell code never changes under an
   unchanged VERSION" fails.
3. Push the release commit to the development branch and wait for the
   **Checks** workflow to finish green on it (unit tests, ESLint, the type
   check, and the browser suite in Chromium and WebKit). Then fast-forward
   the live branch, `claude/deep-sky-atlas-81s2ak`, to that same commit.
4. After deploy, run [docs/DEVICE-CHECKLIST.md](docs/DEVICE-CHECKLIST.md)
   on a real iPhone.

### The release gate

`checks.yml` runs the required checks on every pushed commit. On the live
branch its last jobs publish the site, and they need every check to have
passed on that commit, so a red commit is never published. Commits made by
workflows start no workflow of their own, so those workflows run the gate
themselves: the data refresh pushes its commit to a branch
`data-refresh/<run id>`, and when the checks pass there the gate
fast-forwards the live branch to it (if the live branch moved meanwhile, the
data commit is replayed on top and tested again; a refresh whose checks
fail stays on its branch, and the live branch keeps its data); the universe
build's publish job runs the gate on the branch it committed to (publish to
the development branch, never the live one).

Two settings make the gate binding. Only the owner can change them, and
until then the site keeps publishing exactly as before: Pages publishes the
live branch itself and the gate's publish jobs are skipped.

**1. Publish from the gate, not straight from the branch.**

1. Repository **Settings**, **Pages**. Under **Build and deployment**,
   set **Source** to **GitHub Actions**. Do not add any of the workflows
   GitHub suggests there: `checks.yml` is the one.
2. **Settings**, **Environments**, **github-pages**. Under **Deployment
   branches and tags**, check that `claude/deep-sky-atlas-81s2ak` is
   allowed; if it is not, add it.
3. **Actions**, **Checks**, **Run workflow**, on the branch
   `claude/deep-sky-atlas-81s2ak`. When it is green, its last job,
   "Deploy to GitHub Pages", shows the site's address; open the site and
   run **Actions**, **Live check**.

To go back: **Settings**, **Pages**, **Source**: **Deploy from a branch**,
branch `claude/deep-sky-atlas-81s2ak`, folder `/ (root)`.

**2. Refuse commits that have not passed the checks.**

1. Repository **Settings**, **Branches**, **Add classic branch protection
   rule**. **Branch name pattern**: `claude/deep-sky-atlas-81s2ak`.
2. Tick **Require status checks to pass before merging**, and in its search
   box add each of these checks (they are offered once they have run on a
   commit in the last week):
   - `unit / Unit tests`
   - `static / ESLint (no-dynamic-code invariants)`
   - `static / Type check (JSDoc)`
   - `browser / Browser suite (chromium)`
   - `browser / Browser suite (webkit)`
3. Leave **Require a pull request before merging** and **Require branches
   to be up to date before merging** unticked: releases are fast-forwards of
   a commit already tested on the development branch.
4. Tick **Do not allow bypassing the above settings**, so the rule holds
   for administrators too. Leave **Allow force pushes** and **Allow
   deletions** unticked. **Create**.

From then on a push to the live branch is refused unless all five checks
passed on that exact commit. The data refresh is not affected: it reaches
the live branch only through the gate's promote step, after the checks.

## Adding or re-homing a survey

Development sandboxes cannot reach most survey hosts, so the first two
steps run as manual GitHub Actions.

1. **Probe**: run "HiPS survey probe" (`hips-probe.yml`) with a keyword. A
   host is usable only if both `properties` and a tile answer with
   `Access-Control-Allow-Origin`: WebGL cannot use a tile without CORS.
2. **Preview**: run "HiPS survey preview" (`hips-preview.yml`) with the
   candidate URLs to see what they look like in the engine.
3. **Table entry**: add or edit the band in `js/surveys.js` — a stable `id`
   (saved preferences, links and tours use it; it is not used to load
   anything), mirrors best first with CDS last, `coverage: 'partial'` if it
   does not cover the whole sky, `cdsOnly: true` if CDS is its only host,
   `gaps: true` if its tiles can have transparent holes. Update the
   About panel's imagery credits in `js/ui.js` (a unit test compares them
   with the table) and, for a new host, `SURVEY_HOST_RE` in
   `tests/browser/run.mjs` so the browser suite fakes it. A change in the
   number of bands also changes "nine bands" in the About panel and the
   rail's gradient stops in `css/style.css`.
4. **Health check**: `tests/health-check.mjs` reads the table, so the band is
   checked daily without changes. If the band does not cover M51, add a
   position it does cover to `PROBE_POSITION` there, and for a partial band
   a view to `VIEW` in `tests/live-sky.mjs`. Run "Live sky imagery"
   (`live-sky.yml`) once to see it paint from the live servers, then
   release as above.

## Data sources & attribution

| Source | Used for | Citation |
|---|---|---|
| **Aladin Lite** | Sky rendering, HiPS tile streaming, the progressive Gaia catalogue | CDS, Observatoire astronomique de Strasbourg, CNRS/Université de Strasbourg |
| **SDSS9, Pan-STARRS DR1, DSS2, 2MASS, AllWISE** (HiPS) | Imagery bands | HiPS created by CDS; served from mirrors at NASA/IPAC (IRSA), ESA (ESASky), CSIRO (CASDA), STScI (MAST) and China-VO, with CDS as the last resort for DSS2 and 2MASS (`js/surveys.js`); see each survey's own citation guidelines |
| **DESI Legacy Imaging Surveys** DR10 (DR11 as fallback) | Imagery band (DESI LS) | Legacy Surveys / D. Lang (Perimeter Institute); colour HiPS created and served by CDS, its only host |
| **SPHEREx** quick-release colour mosaic | Imagery band | NASA/JPL-Caltech/IPAC; HiPS created and served by CDS, its only host |
| **unWISE** | Imagery band | NASA/IPAC; reprocessing by D. Lang, A. Meisner and D. Schlegel; HiPS by CDS, its only host |
| **Gaia DR4 star map** (HiPS; DR3 map as fallback) | Imagery layer (the Gaia stop on the spectrum rail) | ESA/Gaia/DPAC, served by ESA ESASky (`skies.esac.esa.int`). This work has made use of data from the European Space Agency (ESA) mission Gaia, processed by the Gaia Data Processing and Analysis Consortium (DPAC) |
| **SIMBAD** | The Galaxies and Black holes cone-search layers, and object details on tap | CDS, Strasbourg, via SIMBAD TAP at its CfA mirror (`simbad.harvard.edu`), with CDS as the fallback (`js/services.js`) |
| **Gaia DR3** | Gaia stars layer (progressive catalogue) | ESA / Gaia Data Processing and Analysis Consortium (DPAC), via the CDS HiPS catalogue service |
| **VizieR / Milliquas (VII/294)** | AGN & quasar cone-search layer | CDS, Strasbourg, via VizieR TAP (`tapvizier.cds.unistra.fr`) |
| **NASA Exoplanet Archive** | Confirmed exoplanets layer | NASA/IPAC, operated by Caltech, via TAP (`exoplanetarchive.ipac.caltech.edu/TAP`; weekly snapshot) |
| **Sesame** | Name resolution for search | CDS, Strasbourg (queries SIMBAD, NED, VizieR), via its CfA mirror with CDS as the fallback |
| **Messier / NGC / IC** | The Deep sky layer's curated showpieces | Curated from standard published J2000 coordinates (SEDS/OpenNGC-derived) |
| **BlackCAT catalog** (Corral-Santana et al. 2016, A&A 587, A61) | Stellar-mass black hole X-ray binaries | See `data/blackholes_stellar.json` for per-object literature citations |
| **Event Horizon Telescope / GRAVITY Collaboration** | Sgr A* and M87* flagship entries | EHT Collaboration 2019/2022; GRAVITY Collaboration 2019/2022 |
| **OpenNGC** | Full NGC/IC catalog in the Deep sky layer (about 12,000 objects) | Mattia Verga, CC-BY-SA-4.0, `github.com/mattiaverga/OpenNGC` (monthly snapshot) |
| **CelesTrak** | ISS orbital elements (TLE) | Dr. T.S. Kelso, `celestrak.org` (daily snapshot); propagated on-device with SGP4 (`satellite.js`, MIT) |
| **Yale Bright Star Catalogue (V/50) + Tycho-2 (I/259)** | "Clean bright stars" bloom overlay (positions, V magnitudes, B−V colors); bright tier loads with the app, the faint Tycho-2 tier lazy-loads on idle | Hoffleit & Warren 1991; Høg et al. 2000 — via VizieR TAP (monthly snapshot; curated seed until first fetch) |
| **Wikipedia (English)** | Bundled two-sentence descriptions for the ~1,000 most notable deep-sky objects (`data/descriptions.json`) | Wikipedia contributors, CC BY-SA 4.0 — monthly snapshot via the REST API (`tools/fetch_descriptions.py`); every description links to its source article in-app |
| **DESI DR1** | Cosmic web 3-D mode: a 3,000,000-point uniform subsample of 18.7M measured galaxy/quasar redshifts (`data/desi_web.bin`) | DESI Collaboration, via NOIRLab Astro Data Lab TAP (monthly snapshot, `tools/fetch_desi_web.py`); redshift → comoving distance via flat Planck-2018 ΛCDM, disclosed in-app |

Every curated JSON file carries a `source` field per entry, and an
`approx: true` flag wherever the literature disagrees or a value (especially
a black hole's mass or distance) is only approximate rather than precise.

## Object media (photographs → artist impressions → renders)

Famous objects show the best media humanity has, in strict priority order:

1. **Real photographs** where they exist — all eight planets + Pluto from
   MESSENGER/Mariner/Rosetta/Hubble/Cassini/Voyager/New Horizons, Hubble
   showpieces (Orion, Andromeda, Crab, Whirlpool, Pillars of Creation),
   ALMA's resolved disk of Betelgeuse, and the two real Event Horizon
   Telescope black hole images (M87* 2019, Sgr A* 2022). Served from
   Wikimedia Commons via the stable `Special:FilePath` endpoint, credited
   on screen per image.
2. **Official artist impressions** (ESO/NASA) for famous exoplanets
   (51 Peg b, HD 189733 b, Proxima b, Kepler-452b).
3. **Procedural WebGL renders** (`js/render3d.js`) for everything else —
   sphere shading per planet class, blackbody-correct star colors from
   published T_eff, ring occlusion, and a black hole visualization with
   event-horizon shadow, photon ring, and doppler-beamed accretion disk.
   Also the automatic live fallback if a photograph fails to load.

Commons filenames were verified by search in July 2026 but could not be
fetched from the development sandbox (network policy); if any filename
drifts, the UI degrades to the procedural render without a broken image.

## Known limitations

- **This is developed in a network-sandboxed environment.** The sandbox
  blocks most of the astronomy hosts the app depends on, so the browser
  suite runs against fake survey and catalogue servers, and live behaviour
  is checked from GitHub Actions instead: the daily health check replays
  every live call, and the manual probe, preview and live-sky workflows
  cover new hosts and real painting. Check the Actions tab if a live layer
  misbehaves.
- **Three bands depend on CDS alone.** DESI LS, SPHEREx and unWISE have no
  host but CDS (Strasbourg), which went dark for weeks in November 2026.
  While CDS is down those bands do not load: the rail says so and stays on
  the band on screen. Every other band has mirrors elsewhere, and the AGN &
  quasars and Gaia stars layers likewise depend on CDS alone.
- **Three bands cover only part of the sky.** SDSS9, Pan-STARRS (north of
  Dec −30°) and DESI LS (about half the sky) have no data elsewhere. The
  sky never opens on one of them from a saved preference, only from a
  shared link, and one is never the base layer.
- **Bright stars show colored blotched cores in DSS2 — at any deep zoom.**
  This is in the survey data, not the renderer: bright stars saturated the
  photographic emulsion, the red and blue plate exposures were taken years
  apart (so their star images are misaligned), and the JPEG tile encoding
  adds chroma blocking on the clipped cores. The per-survey zoom floors stop
  *over*-magnification of plate grain, but a resolved bright-star core shows
  its artifacts at legitimate zooms too. The app explains this once, in
  context, and ships the classic planetarium cure as a default-on
  **"Clean bright stars"** checkbox (layer dock → Display): a synthetic
  glow — positioned, sized and tinted from the Yale Bright Star Catalogue —
  covers the saturated cores. Because it retouches the view, it is always
  one tap from off, and the raw observations are never altered underneath.
- **The ISS position depends on TLE freshness.** SGP4 accuracy decays
  within days of the element epoch; the daily CelesTrak snapshot keeps the
  ISS good to well under a degree, but if the Action stops running the app
  warns once the data is >10 days old. ISS "passes" are above-horizon
  windows — actually *seeing* one also requires a dark sky with the station
  sunlit. The marker appears only once your location is known (from the
  horizon consent or Sky Now); it never asks on its own.
- **Planet positions are geometric, not apparent.** The self-contained
  ephemeris (`js/planets.js`) uses the standard JPL low-precision Keplerian
  elements table (1800–2050 AD validity) with no light-time, aberration, or
  nutation correction. Cross-validated against the VSOP87-based
  `astronomy-engine`: Sun and most planets agree to ≲1′, Jupiter/Saturn to
  ~10′ worst-case (the table's documented weakness), the Moon to ~5′ typical
  after correcting its of-date series to J2000. Positions are computed once,
  at app launch (and recomputed whenever the time scrubber moves); a
  long-lived tab will slowly drift (Moon ~0.5°/hour) until reloaded or
  scrubbed.
- **The time-scrubbed ISS is gated.** SGP4 accuracy decays km/day away
  from the TLE epoch, so the ISS hides itself beyond ±5 days of
  time travel rather than plot confident-looking nonsense. Rise/set rows in
  the detail panel treat the object's coordinates as fixed — exact for stars
  and deep-sky objects, approximate for planets, and up to ~½ hour off for
  the fast-moving Moon.
- **Stellar-mass black hole masses/distances vary across the literature.**
  Several BlackCAT entries (e.g. GX 339-4, V4641 Sgr, GS 1354-64) have
  significant, still-debated uncertainty in mass and distance; these are
  marked `approx: true` with the specific source cited.
- **The NASA Exoplanet Archive's TAP service sends no CORS headers**, so
  browsers cannot query it directly. The exoplanet layer therefore loads a
  repo-bundled snapshot (`data/exoplanets_snapshot.csv`) that a GitHub
  Action refreshes weekly.
- **Live layers stop when their source does.** The Galaxies, Black holes
  and AGN & quasars layers query SIMBAD or VizieR around the view as you
  pan. When no mirror answers, or the query fails, the layer says so once
  and switches itself off rather than retrying; switching it on again
  retries.

## Roadmap

- Act on the daily health-check Action's findings: correct any HiPS survey
  IDs / TAP column names the live replay flags as drifted.
- Expand the black hole layer with intermediate-mass black hole candidates
  (e.g. in dense globular clusters) as the literature matures.
- Add unit conversion toggles (magnitude systems, distance units).
- Offline/cached tile fallback for intermittent connectivity.

## Non-goals

No user accounts, no backend, no database, no telescope control, no live
JWST pointing feed — by design.
