# Implementation ledger (master specification)

The living ledger asked for by the master specification's working protocol
(section 0.1, item 5). One row per requirement, with a stable ID taken from
the specification's own numbering, its status today, the code and tests that
are the evidence, what is missing, and what it depends on. The specification
itself is not in the repository (the owner has not yet said whether it may
be committed), so requirements are paraphrased briefly and referred to by
section number.

**Audited commits** (4 December 2026):
live `47359c08f5b3a064ad6e1cbbc2a4ef67b5e74d3b` (`claude/deep-sky-atlas-81s2ak`,
deployed to GitHub Pages 2026-12-03 23:37 UTC, code v122 = `6ce757d`) and
development `b2af2583b7ca4d61d7d34f5d36002c45ce0ac3be`
(`claude/universe-map-v119`, 21 commits ahead). Where the two differ, the row
says "dev". Companion pages: [BASELINE.md](BASELINE.md) (test results,
screenshots, measurements, the WebGL2 reproduction) and
[NAVIGATION-AUDIT.md](NAVIGATION-AUDIT.md) (state, links, selection, clock,
rail, camera ownership, and the adapter proposal).

## How to read this ledger

| Status | Meaning |
|---|---|
| **E** existing | implemented **and** covered by a test that exists today. Not the same as "done": the specification's definition of done (section 14) also needs documentation, verification on devices and so on. |
| **P** partial | some of it is implemented, or it is implemented without a test |
| **M** missing | nothing of it exists |
| **B** blocked | cannot proceed on code alone: needs the owner's decision, a licence or provider check, real devices, or people (testers, educators). The blocker is named. |

Evidence names files and functions, unit tests (`tests/unit.mjs`, quoted by
their printed name) and browser scenarios (`tests/browser/run.mjs`, quoted
by name). "dev" means only on the development branch; "flag" means behind
`?universe=1`. Nothing was marked E on the strength of code alone.

Defects found during the audit are listed in [section 16](#16-defects-found-during-the-audit)
with a reproduction; the owner's open questions in [section 17](#17-blocked-or-needs-the-owner).

## 0. Summary

| Workstream | Rows | E | P | M | B |
|---|---|---|---|---|---|
| 0.1 Working protocol | 10 | 4 | 4 | 0 | 2 |
| 1.1 Principles | 7 | 0 | 6 | 0 | 1 |
| 2 Shared architecture | 26 | 2 | 21 | 3 | 0 |
| PP-01 Seamless exploration | 33 | 1 | 21 | 8 | 3 |
| PP-02 UI/UX | 26 | 3 | 17 | 3 | 3 |
| PP-03 Object profiles | 26 | 0 | 18 | 8 | 0 |
| PP-04 Tours | 24 | 0 | 9 | 14 | 1 |
| PP-05 Multi-wavelength | 22 | 3 | 7 | 12 | 0 |
| PP-06 Realism and scale | 13 | 0 | 8 | 4 | 1 |
| PP-07 Observation planning | 24 | 0 | 10 | 9 | 5 |
| PP-08 Assistant | 16 | 0 | 0 | 13 | 3 |
| PP-09 Reliability, licensing | 39 | 3 | 25 | 4 | 7 |
| PP-10 Product | 14 | 0 | 9 | 2 | 3 |
| 13 Milestones, work package | 7 | 5 | 1 | 1 | 0 |
| 14 Definition of done | 10 | 0 | 9 | 1 | 0 |
| **All** | **297** | **21** | **165** | **82** | **29** |

(Counted from the tables below by script; a row's status is the bold letter
in its third column.)

What the numbers say, plainly: the app's existing sky features (imagery and
its failover, search, layers, time, horizon, red light, offline shell) are
well built and well tested, so many rows are partial rather than missing:
the specification asks for more than exists, on top of solid work. The
genuinely new areas (comparison, guided tours as lessons, the planner, the
assistant, the marketing page) are missing, as expected before Phase 1.
The shared foundations the specification puts first: one view state, typed
commands and one camera arbiter for everything now exist (Phase 1,
[how-it-works/navigation.md](how-it-works/navigation.md)); a scene
coordinator and a canonical object record do not yet.

## 1. Working protocol (section 0.1)

| ID | Requirement (paraphrase) | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `0.1-1` | Inspect HEAD, branches, docs, workflows, deployed commit; record hashes | **E** | this ledger's header; BASELINE.md 1 | | |
| `0.1-2` | Map every requirement to a status with code and tests | **E** | this ledger | keep it current | |
| `0.1-3` | Baseline screenshots, test results, startup, memory, responsiveness before code changes | **E** | BASELINE.md 2 to 5 | real-device figures (BASELINE.md 5.5) | devices |
| `0.1-4` | Feature branch from the stable base; never force-push or deploy unapproved; flags for big work | **P** | development branch `claude/universe-map-v119`; flag `?universe=1` (`js/mapentry.js`) | the live branch is not protected (BASELINE.md 1), and the data refresh promotes to live automatically (`checks.yml` "Promote the data refresh") | owner (section 17, O3) |
| `0.1-5` | Living ledger | **E** | this file | | |
| `0.1-6` | One vertical slice at a time, tests in each slice, usable codebase | **P** | engineers' practice (running notes); unit and browser suites | the slice order the specification sets (state and adapters first) has not started | |
| `0.1-7` | Protect existing capabilities with regression tests | **P** | 93 unit tests, 80 browser scenarios (dev) | no regression scenario for old share links beyond "link: a first visit opens exactly the shared view"; none for gyroscope on a device | |
| `0.1-8` | Owner-readable notes per milestone | **P** | README, docs/ARCHITECTURE.md, docs/universe/*.md | no milestone notes under the specification yet | |
| `0.1-9` | No account, payment, telemetry, cloud service or stored location by default | **B** | none exist; `js/observer.js` rounds location to 0.1 degree and does not store it; unit "privacy: no user-visible text claims the location never leaves the device" | stays a gate for PP-07, PP-08, PP-10 | owner approval for any such system |
| `0.1-10` | Never claim unverified results | **B** | this ledger marks what was run, read in a log, or read in code | a process rule; cannot be "done" | |

## 2. Product principles (section 1.1)

| ID | Requirement | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `1.1-1` | Real data first; never pass illustrations off as observations; name the source | **P** | renders labelled as illustrations (`js/render3d.js`, README "Object media"); unit "data: every object photograph is credited, licensed and linkable"; flag: the map's fill is grey-violet and labelled, browser "universe map: decoded point files … simulated never passes as measured" | the cosmic web legend says "measured distance" for modelled distances (BASELINE.md S11); the simulated fill needs the owner's ruling against this principle (section 17, O2) | owner |
| `1.1-2` | Disclose precision limits, epochs, projection, coverage | **P** | README "Known limitations"; About panel; partial bands handled (`js/bootband.js`) | disclosures are in README and About, rarely in context | PP-03, PP-06 |
| `1.1-3` | Keep sky, Solar System and 3-D map technically distinct; no fabricated positions | **P** | two separate 3-D modes with their own legends | no persistent "Observed sky / 3D map" label | PP-01 |
| `1.1-4` | Keep the dark, full-bleed, mobile-first design; original identity | **P** | `css/style.css` | layout problems at 320 px and landscape (BASELINE.md S1, S8) | PP-02 |
| `1.1-5` | Core sky works without sign-in, AI, location, sound or weather | **P** | it does; browser "location consent: boot never asks"; without WebGL2 the app now stays usable (search, details, About, tour captions) and says why: browser "no WebGL2: …" | the sky itself still needs WebGL2 (no static or 2-D sky yet) | PP-09 11.1 |
| `1.1-6` | Accessibility, privacy, reliability, provenance and performance from the start | **P** | skip link, inert dock, rail accessibility scenarios; no tracking | no WCAG audit, no screen-reader test, no performance gate | PP-02, PP-09 |
| `1.1-7` | Phase estimates and revenue are hypotheses | **B** | nothing to build | owner-owned | owner |

## 3. Shared architecture (section 2)

| ID | Requirement | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `2.1-1` | Plain ES modules, static hosting, no framework or mandatory backend | **E** | no build step (`package.json` has no dependencies); unit "boot graph: modulepreload hints match the static module graph"; ESLint no-dynamic-code rules | | |
| `2.1-2` | JSDoc types with checkJs for shared contracts | **P** | `jsconfig.json` (`checkJs`, `strict`), 70 files; CI job "Type check (JSDoc)" green; contracts in `js/types/` | not checked: `js/spectrum.js`, `js/layersdock.js`, `js/cosmos3d.js`, `js/search.js`, `js/catalogs.js`, `js/universe/mode.js` and others (about 1,250 errors, ARCHITECTURE.md "Type checking"); `UniverseModeSwitch`, `Rail`, `NameResolver` unproven | |
| `2.1-3` | Any backend narrow, optional, approved | **P** | none exists; CSP `connect-src 'self' data: https:` in `index.html` | no test that lists the hosts the app may contact (the CSP allows any https host) | |
| `2.1-4` | App shell: boot order, feature detection, layout, command routing, error surfaces | **P** | `js/app.js`, `js/startup.js`, `js/watchdog.js`, `js/bootbar.js` (dev split); browser "boot: lean fetch budget…", "boot cover: lifts even if the app never reports ready"; command routing: `js/commands.js` (2.2-2) | no feature detection (BASELINE.md 3) | |
| `2.1-5` | Core: state, clock, frames, camera ownership, scene adapter, validation, cancellation, motion, provenance | **P** | `js/clock.js`, `js/cameraowner.js`, `js/skysession.js`, `js/motion.js`, `js/navstate.js`, `js/commands.js` | no scene or renderer adapter | 3.2-2 |
| `2.1-6` | Data: provider, object and survey registries, ephemeris, health, versioned manifests | **P** | `js/surveys.js`, `js/services.js`, `js/net.js`, `js/planets.js`, `data/PROVENANCE.json`, `universe/meta.json` (dev) | no object registry, no provider registry beyond the two tables | 2.3-1 |
| `2.1-7` | Renderers: Aladin for imagery, one 3-D engine, low-capability fallback; one expensive renderer visible at a time | **P** | the 3-D modes hide the sky's controls; browser "cosmic web: three visits leak no canvas, context or buffer…" | two 3-D engines; no low-capability renderer; the sky engine keeps its loop running under the 3-D modes (BASELINE.md 5.3) | PP-01 3.2-1 |
| `2.1-8` | Features as modules (navigation, profiles, compare, scale, tours, planner, assistant, sharing) | **P** | navigation, sharing, tours (flights) exist | profiles, compare, planner, assistant | per workstream |
| `2.1-9` | Test layers from pure units to real-device and live checks | **P** | unit, browser (two engines), health check, live-sky, live-check workflows | performance, visual snapshot, real-device records | PP-09 11.3 |
| `2.2-1` | One serialisable ViewState with schema version | **E** | `js/navstate.js` `getViewState`/`readViewState`/`validateViewState` (schema 1: scene, sky, band, time, selection; read from the owners, never copied), types `js/types/navigation.js`; unit "navigation state: read from the modules that own each piece…", "…a state is checked field by field…", "…changes are announced from the existing subscriptions"; how-it-works/navigation.md | no 3-D camera (the hand-over adds it, schema 2); layers, comparison and scale mode not in it (their slices); `selection.id` empty until 2.3 | |
| `2.2-2` | Typed command dispatcher with results applied, superseded, unsupported, failed | **E** | `js/commands.js` (`dispatch`, `checkCommand`, twelve commands; ports from the owning modules); unit "commands: every payload is checked…", "…sky.goto flies under the arbiter…", "…a search flies and opens the panel…", "…time, band, projection, tours and scenes…", "…view.apply restores…"; browser "navigation: …" (four scenarios) | comparison commands (PP-05); the assistant source is reserved (PP-08) | |
| `2.2-3` | One owner arbiter for manual, gyro, playback, tour, hand-over; manual input cancels | **P** | `js/cameraowner.js` (`manualInput`, `yields`); every flight holds `flight` (`js/commands.js`); horizon lock and time-travel turn act only when nobody holds the view; unit "camera-owner arbiter: mutual exclusion + eviction chain", "…manual input ends only an owner that yields to it…", "commands: sky.goto flies under the arbiter…"; browser "navigation: a drag on the sky stops a flight at once…"; conformance `ViewOwnership` | the hand-over does not exist yet (it will hold its own owner, 3.2) | 3.2-2 |
| `2.2-4` | One clock; astronomical time separate from animation time | **E** | `js/clock.js`; unit "clock: appNow tracks real time until scrubbed…", "clock: onTimeChange fires on change…"; browser "time: playback moves the Moon; Back to now stops and resets" | time not in links (2.2-6) | |
| `2.2-5` | Cancellation and stale-result guards for selection, details, survey and scene loads | **P** | the dispatcher's lanes (`js/commands.js`: an `AbortController` per command, newest wins) for search, selection, taps, flights, scenes; `AbortController` in `js/net.js`, `js/skylayers.js`, `js/cosmos3d.js`, `js/universe/data.js`; unit "commands: a slow selection never lands after the user moved on…"; browser "navigation: select A then B while A is slow…", "search: "Searching…" shows only while the current search is on the network", "cosmic web: a hung decoder or a stalled download never strands the switch…" | an overtaken search or tap lookup is ignored, not aborted on the network (the "Searching…" scenario expects it to run its course); no scene hand-over to cancel (none exists) | |
| `2.2-6` | Versioned, allow-listed, bounded URLs; legacy links kept; no precise location; push for deliberate moves; back/forward rehydrate | **P** | `js/navstate.js` `parseLink`/`encodeLink` (`v=1`, strict numbers, 2 048-character bound, bands allow-listed, unknown keys ignored, never the observer), history entries with the full state, push for deliberate navigations, `popstate` -> `view.apply`; unit "navigation state: every legacy link opens exactly as it did…", "…malformed, oversized and hostile links…", "…a link round-trips…", "…a history entry comes back checked…"; browser "navigation: Back and Forward restore…", "navigation: legacy links open as before…", "link: a first visit opens exactly the shared view" | the app does not yet say that a zenith-centred link reveals latitude (a visible change, left for the sharing slice; written in how-it-works/navigation.md) | |
| `2.2-7` | Namespaced prefs with versioned migration, defaults, reset; storage errors degrade | **P** | `js/prefs.js` (one codec, try/catch); `bootBand` one-time migrations (unit above); Reset in the boot help box clears `dsa-` keys (`js/bootbar.js`) | no per-key version; red light uses its own key (`dsa-redlight`, `js/ui.js`); a refused storage falls back to defaults, not to session values; no reset in settings | |
| `2.2-8` | init/start/stop/dispose and capability states per feature; idempotent cleanup | **P** | 3-D modes release GL after 15 s (`releaseSession`, `dropGL`); browser "cosmic web: three visits leak…" | sky layers and overlay layers have no dispose; no capability states | |
| `2.3-1` | Canonical ObjectRecord with stable ids and cross-ids | **M** | | selections are display records without ids (NAVIGATION-AUDIT.md 2.3) | |
| `2.3-2` | Source and units for every field; null, NaN never shown as zero; competing values kept | **P** | curated JSON carries `source` and `approx` (README "Data sources"); `js/catalogs.js` turns empty numeric cells into `null`; `measurement()` in `js/parallax.js` never turns null or '' into 0, used by the SIMBAD and Gaia tap paths (D2, D3 fixed; unit "parallax: …") | no units on most rows; competing values not kept | 2.3-1 |
| `2.3-3` | Validate datasets at ingestion and runtime; manifest with version, checksum, count, coverage, licence; keep the last valid data | **P** | `data/PROVENANCE.json` (sha256, source, run id); `tools/keep-previous-snapshot.sh`; unit "data refresh: whole-token dataset selection, no partial downloads parsed, shrink guards", "data: every bundled catalogue parses with a plausible record count", "DESI cosmic-web binary: both formats unpack, and reject corruption"; dev "universe/data: meta.json is checked before anything trusts it" | licence identifiers and sampling strategy per bundled dataset | 11.2-1 |
| `2.3-4` | Local catalogues before remote; show ambiguity; no invented names for anonymous points | **P** | `js/suggest.js` local index, then Sesame; unit "search: a local name wins only when it cannot be a truncated designation"; browser "name search: local names need no network; Sesame fails over…" | Enter on an ambiguous name takes the first answer; no choice list | 2.3-1 |
| `2.3-5` | Media provenance classes; credits travel with media | **P** | `data/renders.json` credits and licences; unit "data: every object photograph is credited, licensed and linkable" | no "processed / false-colour" class for imagery; no export exists yet | PP-03 |
| `2.4-1` | Adapters return validated data and metadata, never raw provider text | **P** | `js/net.js` error kinds; unit "net: every failure carries a kind callers can word plainly…", "catalogue messages say what the app knows, not a guessed cause" | no common adapter shape across providers | |
| `2.4-2` | Explicit TTL, bounded caches, stale flags, provenance | **P** | `sw.js` data cache (stale-while-revalidate; large file revalidated daily); unit "service worker: runtime data is served stale and refreshed behind…" | in-memory caches (`sesameCache`, SIMBAD) have no bound or TTL shown; no stale flag in the interface | |
| `2.4-3` | Distinguish empty, offline, unsupported, not found, auth, rate limit, unavailable, invalid | **P** | `js/net.js` kinds; unit "fetchFromMirrors: an empty answer asks the next mirror; unreachable and not found stay distinct"; browser "rail: … 429 fails over…" | no shared vocabulary across tile and catalogue paths | |
| `2.4-4` | Capped exponential retry with jitter and Retry-After; no storms | **P** | `fetchText` one retry, mirror walk with sticky winner (`js/net.js`); live layers switch themselves off rather than retry (README) | no Retry-After, no jitter | |

## 4. PP-01 Seamless universe exploration (section 3)

| ID | Requirement | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `PP-01 3.1-1` | Discoverable "Explore" action and scale navigator from the sky | **P** | live: dock row "Cosmic web 3-D" (`js/layersdock.js`); dev, flag: "Sky \| Universe" switch (`js/mapentry.js`); browser "cosmic web: 3-D mode enters and exits", "universe map: ?universe=1 opens the map…" | scale navigator (ladder not built, JOURNEY.md 7) | |
| `PP-01 3.1-2` | Zoom out from sky through Solar System, stars, Milky Way, Local Group, cosmic web, and back | **P** | dev, flag: Solar System bodies and orbit guides at the app clock (`js/universe/layers/bodies.js`, `solarsystem.js`), web, Local Group (`js/universe/localgroup.js`), nearby and naked-eye stars; browser "universe map: the Solar System at the app clock: true-size bodies lit by the real Sun, orbit guides, markers that give way", "universe map: the Local Group and the nearby stars are drawn from the fixture…"; the Milky Way and Andromeda models drawn from tier 0 (`js/universe/galaxymodel.js`, fixture only: no real data yet), browser "universe map: the Milky Way and Andromeda models: real stars as stars, simulated ones labelled and removed by real data only, Andromeda's glow retired" | the models' real data and their region tiers; lift-off and landing (JOURNEY.md build status) | 3.2-2 |
| `PP-01 3.1-3` | Breadcrumb of scale, selected object and mode | **P** | dev: distance readout (`js/universe/scale.js`); unit "universe/scale: the unit ladder reads as the design tabulates it" | object and mode in the breadcrumb | 2.3-1 |
| `PP-01 3.1-4` | "Observed sky / 3D map" label always visible | **P** | each 3-D mode has a legend (closable) | a persistent label | PP-02 |
| `PP-01 3.1-5` | Explicit dissolve at hand-over; direction-only objects stay directions; clear return | **M** | "Back to the sky" button exists in both modes | dissolve, direction-only handling | 3.2-2 |
| `PP-01 3.2-1` | Choose one 3-D host from the two engines; adapters enter/exit/setView/getView/select/project/render/dispose | **P** | contracts `js/types/map-engine.js`; `js/universe/` implements Camera, Renderer, Layer, Scene; browser "universe map: decoded point files and the edge draw through the Layer contract…" | the choice; an adapter with `enter(snapshot)` and `select`; `js/cosmos3d.js` has no adapter | owner or PM decision (section 17, O9) |
| `PP-01 3.2-2` | Scene coordinator (idle, preparing, ready, transitioning, active, failed) | **M** | | | 2.2-1 |
| `PP-01 3.2-3` | Float64 world positions, local origin, no float32 mixing of scales, clean near/far | **P** | dev: `js/universe/camera.js` float64 and int32 lattices; unit "universe/camera: latticeEye and ts carry every large subtraction in float64"; browser "universe map: the GPU places lattice points and the edge within 0.01 px of an exact reference, 10^7 to 10^27 m" | met only in `js/universe/`; `js/cosmos3d.js` uses one float32 buffer | 3.2-1 |
| `PP-01 3.2-4` | Documented frame and axis handedness; vetted frame transforms | **P** | `js/astro.js`; unit "raDecToVec / vecToRaDec round-trip, including the RA seam and poles"; docs/universe/FORMATS.md; `tools/universe/frames.py` | heliocentric and galactocentric transforms in the app | |
| `PP-01 3.2-5` | Named pinned cosmology; light-cone map labelled as inferred | **E** | Planck 2018 in both data builds (`tools/fetch_desi_web.py`, `tools/universe/cosmo.py`); both legends say direction and redshift are measured and the distance is computed from the redshift with the Planck 2018 cosmology; the map's edge is "the calculated limit of what light has had time to reach us: a model" (decision 34); unit "3-D legends: …" (D6 fixed) | | |
| `PP-01 3.2-6` | Hysteresis at scale boundaries; explicit step controls | **P** | dev: `js/universe/handover.js`; unit "universe/handover: one rule set for every fade, and nothing narrower than half a decade" | step controls (ladder) | |
| `PP-01 3.2-7` | 3-D to sky pointing via atan2/asin, "from Earth" label, restore survey and view on return, enter on the object | **M** | `vecToRaDec` exists in `js/astro.js` (unit above) | all of the hand-over | 3.2-2, 2.2-1 |
| `PP-01 3.2-8` | Manifest and chunks with checksum and decoder version; workers; budgets; cancel on exit | **P** | dev: `universe/meta.json`, UPC1/SBF1 (`js/universe/upc.js`, `sbf.js`), sha256 checked, tiers and budgets; unit "universe/data: …", "universe/tiers: …"; live: worker decode of `desi_web.bin` (unit "DESI worker: decodes off the main thread…") | the map decodes on the main thread (BASELINE.md 5.3: 5 s stalls); no visible-chunk loading | |
| `PP-01 3.2-9` | Logical selection and picking with stable ids | **M** | | | 2.3-1 |
| `PP-01 3.3-1` | Earth/sky scene with disclosure "view from Earth" | **P** | the sky; horizon layer; browser "horizon lock: never steers mid-drag…"; dev map: Earth textured and turned by the same sidereal time (gmstDeg) the sky view uses for the zenith, so the observer's side of the globe matches their sky (unit "…Earth turns by sidereal time…") | the hand-over from the globe to the sky (lift-off and landing) (dev map has an Earth marker; live 3-D has a "not to scale" globe) | |
| `PP-01 3.3-2` | Solar System scene with sourced positions and textures | **P** | dev: Sun, planets, Pluto, Earth and Moon as true-size spheres (mean radii, `js/universe/bodies.js`, checked against Horizons by `solsys_radii_check.py`: all 11 within 0.5 %, run 47287480640), lit from the Sun's direction at the app clock, orbit guides on the exact lattice; browser scenario above (true size within 6 %, day side toward the Sun, H2/H3 markers); unit "universe/solarsystem: …", "universe/markers: H2 gives way…" ; Earth and the Moon textured from public-domain NASA imagery (Blue Marble; SVS CGI Moon Kit), licence, credit and sha1 read on a runner (probe 47291944568, build 47292406430: 260,208 B and 97,742 B), Earth turned by sidereal time at the app clock, browser "Earth is a globe with its picture…" (land under the camera above the Sahara and ocean above the mid-Pacific at their noon, dark at midnight), unit "…Earth turns by sidereal time…" (seen failing first); small bodies by Kepler at the clock and spacecraft markers (`js/universe/smallbodies.js`; unit "universe/smallbodies: …"), files written in the shared format (clean runs 47287806311, 47287810030) ; planets' measured accuracy in plain words in the legend while the Solar System is in view (`SOLAR_SYSTEM_ACCURACY`, browser scenario checks it); names only for what is in the scene (`SCENE_DEPTH`, unit "universe/markers: a name belongs to what is in the scene…", seen failing first) | per-body cards; other planets' textures | 8.2-7 |
| `PP-01 3.3-3` | Nearby stars with measured distances and uncertainty disclosure | **P** | dev: stars_near layer (fixture scenario); data run 47218120465 clean, not published | publish the build; uncertainty in cards | data publish |
| `PP-01 3.3-4` | Milky Way: measured stars plus labelled schematic | **P** | dev: the drawing layer for milkyway_stars (Gaia, measured) and milkyway_sim (simulated, grey-violet, removed by real data only, its own legend line), fading in as the bubble hands over (H4) and out at the census (H9); unit "universe/galaxymodel: …", "universe/data: the galaxy fixture reads…"; browser "universe map: the Milky Way and Andromeda models: real stars as stars, simulated ones labelled and removed by real data only, Andromeda's glow retired" (fixture) | the real data (the galaxy data engineer's builder); the schematic stopgap was skipped (JOURNEY.md allowed it once the model was close) | decisions 24, 38 |
| `PP-01 3.3-5` | Local Group with source distances and stable ids | **P** | dev: `js/universe/localgroup.js`, LVDB with RC3 brightness and size where LVDB has none (run 47244519301); unit "universe/localgroup: …"; browser scenario passes on Chromium and WebKit (Checks 47283270007, pixels read from the drawing buffer: the earlier WebKit failure was the screenshot of a sleeping canvas) | cards with the distance method; the 13 Mpc density comparison | |
| `PP-01 3.3-6` | Cosmic web from approved surveys with modelled comoving positions, footprints disclosed | **P** | live `js/cosmos3d.js` (DESI DR1); dev web_real + fill | footprint and selection-effect disclosure in the view | 11.2-1 |
| `PP-01 3.3-7` | No invented boundary of the observable universe; particle horizon only as a model reference | **B** | dev: two labelled edge spheres (DECISIONS.md "Edge") | wording to be agreed (section 17, O6) | owner |
| `PP-01 3.4-1` | Step 1: state, adapter and math tests without UI change | **P** | the state and commands (2.2-1, 2.2-2): `getViewState()` is the hand-over's snapshot, `scene.enter` its command | the renderer adapters and their math tests | 3.2-2 |
| `PP-01 3.4-2` | Step 2: sky to existing 3-D hand-over keeping selection and share state | **M** | | | 3.4-1 |
| `PP-01 3.4-3` | Step 3: Solar System and nearby targets with exact return | **M** | | | 3.4-2 |
| `PP-01 3.4-4` | Step 4: Local Group and stars with coverage indicators | **P** | dev layers (above) | coverage indicators | |
| `PP-01 3.4-5` | Step 5: LOD, breadcrumbs, transition tuning, Milky Way schematic | **P** | dev hand-over rules H1 to H9 | breadcrumbs, schematic | |
| `PP-01 3.4-6` | Step 6: deep-cosmos data and scale tools; repeat entry/exit stability | **P** | live: 30 cycles flat (BASELINE.md 5.4) | the map's cycles; devices | |
| `PP-01 3.5-AC1` | From M31, enter 3-D on the same object; back restores sky and survey; explain direction-only | **M** | | DECISIONS.md 25 asks for the same | 3.2-7 |
| `PP-01 3.5-AC2` | Every scene reachable and leavable by keyboard and touch without losing selection, clock, prefs | **P** | dock switch, Escape and exit buttons; browser "cosmic web: sky-only controls are hidden and unfocusable in 3-D, and restored after" | selection is not kept or tested | 2.2-1 |
| `PP-01 3.5-AC3` | Repeated boundary crossing, cancel midway, data denial, network loss: no leaks or oscillation | **P** | browser "cosmic web: a missing file, no network or a damaged file each say so…", "…three visits leak no canvas…" | boundaries do not exist yet | 3.2-2 |
| `PP-01 3.5-AC4` | Sky/3-D round trip within a stated angle; finite at RA wrap and poles | **P** | unit round-trip at seam and poles; precision scenario | no sky/3-D round trip exists | 3.2-7 |
| `PP-01 3.5-AC5` | 3-D distinguishes measured, derived, illustrative, incomplete; no unlabelled fake galaxies | **P** | dev: fill labelled, real-only switch; browser "…simulated never passes as measured"; the galaxy models' simulated stars labelled and removed by real data only, Andromeda's modelled depth stated in the legend and in a card line (`andromedaDepthLine`), browser "universe map: the Milky Way and Andromeda models: real stars as stars, simulated ones labelled and removed by real data only, Andromeda's glow retired" | live legend wording (S11) | owner O2 |
| `PP-01 3.5-AC6` | PP-09 device gates; 30 entry/exit cycles measured | **B** | headless 30 cycles done for the live 3-D mode (BASELINE.md 5.4) | device runs | devices |

## 5. PP-02 Premium, coherent UI/UX (section 4)

| ID | Requirement | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `PP-02 4.1-1` | Build on the dark glass style; red/amber only for status and night; colour never alone; contrast in both modes | **P** | `css/style.css`; browser "red mode: no white, blue or green light left in the chrome" | no contrast check; layer dots rely on colour plus label (fine) but no audit | |
| `PP-02 4.1-2` | CSS tokens for surface, text, border, accent, status, focus, radius, spacing, type, shadow, motion, z-index | **P** | `:root` tokens for colours, radius, shadow, spring, safe areas (`css/style.css` lines 8 to 61) | spacing scale, z-index layers, motion durations, focus token, type scale | |
| `PP-02 4.1-3` | Type sizes; tabular numerals | **P** | `font-variant-numeric: tabular-nums` on readouts and detail rows | no type scale tokens | |
| `PP-02 4.1-4` | 44 x 44 touch targets where feasible | **P** | browser "touch targets: toast ✕, legend ✕ and tour Skip answer across 44 × 44" | top-bar buttons are 36 x 36 (BASELINE.md S13) | |
| `PP-02 4.2-1` | Desktop layout: brand top, search, left layers, right rail, bottom time, inspector; no duplicate controls | **P** | current layout matches most of this (BASELINE.md screens at 1440) | compare rail; inspector is a plain side sheet | PP-05 |
| `PP-02 4.2-2` | Mobile: safe areas, dynamic viewport, landscape, keyboard; sheets do not cover critical controls | **P** | `env(safe-area-inset-*)` tokens; browser "phone layout: dock rows never truncate their labels"; top bar fits from 320 px (browser "narrow phones: …", D5 fixed) | landscape rail (S8), panel covers search (S3); no `dvh` | |
| `PP-02 4.2-3` | Semantic navigation: Explore, Search, Layers, Compare, Tours, Tonight, About | **M** | Search, Layers, About exist as controls | the navigation model | PP-04, PP-05, PP-07 |
| `PP-02 4.2-4` | Universal search: `/`, suggestions, recents, arrows, Enter, Escape, loading, cancel, coordinates, empty and error states | **P** | `js/searchui.js`, `js/search.js`; browser "onboarding: … ? and / work", "name search: …", "search: "Searching…" …" | arrows and Escape not covered by a named test; Enter reloads the page when the engine failed (D1) | |
| `PP-02 4.2-5` | Usable view before onboarding; skippable 3 to 5 step tour; no permission before Sky Now; no forced modal | **P** | `js/guide.js`; browser "onboarding: guided tour steps through, persists", "location consent: boot never asks; Sky Now anchors the card" | the guide has six steps | |
| `PP-02 4.2-6` | Feedback: actionable loading, retry, success, undo; data timestamps | **P** | toasts (`js/toast.js`), rail loading state; browser "rail: a slow band shows a calm loading state until it arrives" | timestamps on stale data (only the ISS warns at 10 days) | |
| `PP-02 4.2-7` | Reduced motion: honour the OS setting by default plus System/Reduced/Full | **B** | `js/motion.js` Animations switch (OS setting deliberately ignored) | owner decision (section 17, O1) | owner |
| `PP-02 4.2-8` | Accessibility: keyboard pan/zoom, sliders, focus trapping only in modals, inert hidden content, live regions, text alternatives, WCAG 2.2 AA, screen-reader tests | **P** | browser "skip link: lands on the sky, and the arrow keys pan it", "collapsed dock: inert, no tab stops…", "rail: accessible — inert when folded…"; `aria-live` on toasts and rail | no WCAG audit, no screen-reader test, focus not returned on close (S12) | |
| `PP-02 4.3-1` | Capture layouts at five widths plus landscape; list problems | **E** | BASELINE.md 4 (60 screenshots, 14 problems) | repeat after changes | |
| `PP-02 4.3-2` | Token stylesheet and responsive rules, migrated incrementally | **M** | | | |
| `PP-02 4.3-3` | Shell built with fixtures even without a renderer | **P** | the chrome and search start before the engine and keep working without it (`js/app.js`, `js/limitedmode.js`; browser "no WebGL2: …") | no fixture-driven shell build for design work | PP-09 11.1-2 |
| `PP-02 4.3-4` | Reusable sheet, toast, search, badge, legend, button, error, tab components with accessibility tests | **P** | toast and gesture modules (`js/toast.js`, `js/gestures.js`) | the rest as components | |
| `PP-02 4.3-5` | Visual snapshots of key states with fixture imagery | **M** | the browser suite checks colours, not snapshots | | |
| `PP-02 4.4-AC1` | No overflow, clipping or unsafe-area collisions at target widths, orientations and 200 % zoom; touch and keyboard alone | **P** | no page overflow at any width (S14); every top- and bottom-bar control on screen and tappable at 320, 360, 375, 390 px (browser "narrow phones: …") | the search pill is cramped at 320 px (S2), landscape (S8); 200 % not tested | |
| `PP-02 4.4-AC2` | Search, layers, details and view restore without a mouse; focus never in inert content | **P** | no focus in inert content in any captured state | focus not restored (S12); no keyboard-only scenario end to end | |
| `PP-02 4.4-AC3` | Reduced motion by default, reversible; red light covers all modes | **B** | red light: browser "cosmic web: red-light mode covers the 3-D view", "boot cover: night-vision red mode is on before the boot bar starts…" | reduced motion is the owner's call (O1); the map (flag) has no red-light scenario | owner |
| `PP-02 4.4-AC4` | Five first-time testers find search, wavelength and 3-D mode | **B** | | testers | people |
| `PP-02 4.4-AC5` | Consistent controls across scenes; nothing new obscures the sky by default | **P** | 3-D modes share chrome rules | the first-visit guide card covers the map (v119 live-check note) | |
| `PP-02 4.1-5` | Buttons with consistent icons, labels or tooltips, focus indicators, accessible names | **P** | `aria-label` on top-bar buttons (`index.html`); `:focus-visible` styles | no automated accessible-name check | |
| `PP-02 4.2-9` | Keep night-vision filtering and sound opt-in; no surprise audio | **E** | sound effects off for a new visitor, a saved choice kept (decision 32; `js/sound.js`, `js/layersdock.js`); browser "sound effects: off for a new visitor, …" and "sound: no audio context while muted; …" (a saved "on" stays on); unit "sound effects: off unless switched on …" | real-device check (iPhone) | |
| `PP-02 4.2-10` | Contextual labels for projection, wavelength, selected object | **P** | rail pill names the band; view toggle toast names the projection | a persistent context line | |
| `PP-02 4.3-6` | Adopt the existing guide and dock rather than change their behaviour | **E** | `js/guide.js`, `js/dock.js`; browser scenarios above | | |

## 6. PP-03 Interactive object profiles (section 5)

| ID | Requirement | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `PP-03 5.1-1` | Compact identity card: name, type, thumbnail, coordinates, distance with method, sourced text, "Explore" | **P** | `js/detailpanel.js`; crosshair card (`js/centerid.js`); browser "center ID: a known object under the crosshair pops its card" | distance with method for most objects; "Explore" action | 2.3-1 |
| `PP-03 5.1-2` | Expandable profile: Overview, Science, Observations, Visibility, Related | **M** | visible-tonight rows exist in the panel | the sections | 5.3-3 |
| `PP-03 5.1-3` | One object id across search, markers, tours and 3-D | **M** | | | 2.3-1 |
| `PP-03 5.1-4` | Media panel: real image, then artist concept, then labelled render; credits; meaningful fallback | **P** | `data/renders.json`, `js/render3d.js`; unit "data: every object photograph is credited, licensed and linkable" | no browser scenario of the fallback; M31 shows no media at all offline (screens 05b) | |
| `PP-03 5.2-1` | Star fields (spectral type, temperature, luminosity, magnitudes with band, parallax, radius, mass, variability) | **P** | SIMBAD spectral type; Gaia G and BP−RP (`js/skytap.js`) | most fields | 2.3-1 |
| `PP-03 5.2-2` | Planet and Moon fields at the selected time | **P** | `js/planets.js` positions; renders | radius, mass, period, phase in the panel | |
| `PP-03 5.2-3` | Exoplanet fields with discovery reference and status | **P** | `data/exoplanets_snapshot.csv` (weekly) | profile fields | |
| `PP-03 5.2-4` | Galaxy fields: class, redshift, distance type, extent, catalogue id | **P** | catalogue ids and types | redshift and distance type | |
| `PP-03 5.2-5` | Nebula and cluster fields | **P** | OpenNGC types and sizes | distance estimate with source | |
| `PP-03 5.2-6` | Black hole fields with mass, uncertainty, method; EHT image vs illustration | **P** | `data/blackholes_*.json` with `source` and `approx`; EHT photographs credited | uncertainty shown as values | |
| `PP-03 5.2-7` | Satellite fields: element epoch, freshness, passes | **P** | `js/iss.js`; unit "SGP4: a real ISS TLE propagates…"; browser "lazy ISS: …" | epoch and freshness in the panel | |
| `PP-03 5.2-b1` | Never mix magnitude kinds; state the band | **P** | Gaia magnitude labelled "(Gaia G)" | other paths unlabelled | |
| `PP-03 5.2-b2` | Field provenance, unit toggles, uncertainty, justified figures; parallax inversion only for good positive parallax | **P** | one rule, `js/parallax.js`: a distance only from a positive parallax with an error and S/N ≥ 5 (and ≥ 0.01 mas), significant figures from the relative error, parallax and error shown; SIMBAD asks for `plx_err`; Gaia tap record in `js/tappedsource.js`; unit "parallax: …" (three tests) | no unit toggles (decision 35: a setting comes later); no vetted distance catalogue for poor parallaxes | 2.3-2 |
| `PP-03 5.2-b3` | Show the base record when enrichment fails; unknown vs not applicable vs conflicting | **P** | tap falls back to the source's own record; browser "tap: a Gaia source is matched within arcseconds, or shown as itself" | the three-way distinction | |
| `PP-03 5.2-b4` | Related objects only with association evidence | **M** | | | 2.3-1 |
| `PP-03 5.3-1` | Canonical adapter around the panel and search records | **M** | | | 2.3-1 |
| `PP-03 5.3-2` | Skeleton, ready, partial, error states; select by id; text-only rendering | **P** | `showDetailLoading()`; `textContent` throughout (ARCHITECTURE.md "Security posture") | select by id; partial state | |
| `PP-03 5.3-3` | Type-specific sections, unit formatter, source drawer, cache, on-demand enrichment with abort | **M** | | | 8.2-2 |
| `PP-03 5.3-4` | Comparisons with explicit scaling; "show in sky / in 3-D" | **M** | | | PP-01 |
| `PP-03 5.3-5` | Curated starter catalogue cross-checked; adapters per approved provider | **P** | curated bundles (`data/messier_ngc.json`, black holes, renders) | cross-check record | |
| `PP-03 5.3-6` | Integrate with tours, compare, planner, sharing, saved lists | **M** | | | PP-04, PP-05, PP-07 |
| `PP-03 5.4-AC1` | Representative star, planet, exoplanet, nebula, galaxy, black hole and satellite show relevant sourced fields | **P** | some fields for each (rows above) | full set | |
| `PP-03 5.4-AC2` | Missing uncertainty, null, negative parallax, missing distance, conflicts handled honestly | **P** | null, missing, negative, zero, tiny and error-less parallaxes give an explicit "Unknown" or "Uncertain" Distance row, never a number (unit "parallax: …", SIMBAD and Gaia fixtures; browser "tap: a Gaia source …") | contradictory records; distances from other sources than parallax | |
| `PP-03 5.4-AC3` | Select A then B with A delayed: B stays; closing mid-request never reopens | **P** | epoch guards (`js/detailpanel.js`, `js/skytap.js`) | no scenario proves it | |
| `PP-03 5.4-AC4` | All media labelled; offline and 404 fallbacks; safe external links | **P** | unit "data: every object photograph is credited, licensed and linkable"; links built from fixed hosts (SIMBAD, NED, Wikipedia) in `js/detailpanel.js` | no browser scenario of the offline or 404 fallback (README says a failed photograph falls back to the render; M31 showed no media offline, screens 05b) | |
| `PP-03 5.4-AC5` | Ids survive refresh and renaming; one identity across features | **M** | | | 2.3-1 |

## 7. PP-04 Cinematic guided tours (section 6)

| ID | Requirement | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `PP-04 6.1-1` | "Discover" gallery with duration and audience labels | **M** | "Show me something cool" flies to one of 74 destinations at random (`js/tours.js`, `data/tours.json`) | gallery | |
| `PP-04 6.1-2` | Existing tours kept as the starting library | **P** | the 74 destinations; browser "flight: continuous arc, exact landing, survey settles" | they are single stops, not tours | |
| `PP-04 6.1-T1` | Tour: Our cosmic address | **M** | | | PP-01 |
| `PP-04 6.1-T2` | Tour: Orion and the birth of stars | **M** | Orion destinations exist as single stops | | PP-05 |
| `PP-04 6.1-T3` | Tour: Lifecycle of stars | **M** | | | |
| `PP-04 6.1-T4` | Tour: Black holes | **M** | black hole destinations and layer exist | | |
| `PP-04 6.1-T5` | Tour: Exoplanets | **M** | | | |
| `PP-04 6.1-T6` | Tour: Looking back in time | **M** | | | PP-06 |
| `PP-04 6.1-T7` | Tour: Tonight's sky (after location consent) | **B** | | needs the planner and consent design | PP-07, owner |
| `PP-04 6.2-1` | Versioned tour data with stops, validated before start | **P** | `data/tours.json`; unit "data: tours name real surveys, never zoomed past a survey's resolution" | schema version, stops, sources, checkpoints | |
| `PP-04 6.2-2` | Authoring validator resolves ids, scenes, coverage, sources, durations, media; no HTML | **P** | the unit test above checks surveys and zoom | the rest | 2.3-1 |
| `PP-04 6.3-1` | Cancellable runner using shared camera commands and the arbiter; pause, skip, resume; wait for readiness | **P** | each stop is the `tour.fly` command, held by the arbiter and ended by manual input (browser "navigation: a drag on the sky stops a flight at once…") | the runner: pause, skip, resume, readiness | 6.2 |
| `PP-04 6.3-2` | Bounded easing, reduced-motion cuts, pause/stop/replay, no flashing; no rendering when paused | **P** | van Wijk flight path; instant jump when animations are off (`motionOK()`) | pause, replay | owner O1 |
| `PP-04 6.3-3` | Narration only after a deliberate action; captions always; licensed audio | **P** | captions as toasts; no narration exists | transcripts | owner O4 |
| `PP-04 6.3-4` | One purpose per stop, cited claims, consistent units | **P** | captions in `data/tours.json` | citations | |
| `PP-04 6.3-5` | Unavailable survey or asset: keep the view, explain, retry or skip; preload next stop only | **P** | the rail's failover keeps the view and says so (browser "rail: a CDS outage — each CDS-only band says so and the rail glides back") | skip/retry in a tour | |
| `PP-04 6.3-6` | Links to tours and stops; local completion with reset | **M** | | | 2.2-6 |
| `PP-04 6.4-AC1` | Seven topics sourced or a staged plan approved | **M** | | | owner |
| `PP-04 6.4-AC2` | Pause, resume, next, previous, cancel, manual override, hidden window, reduced motion; no gyro or audio surprise | **M** | | | 6.3-1 |
| `PP-04 6.4-AC3` | Offline or missing provider: captions plus retry/skip | **M** | | | 6.3-5 |
| `PP-04 6.4-AC4` | A tour link reopens its stop; predictable back | **M** | | | 6.3-6 |
| `PP-04 6.4-AC5` | Captions-only lesson; attribution visible | **P** | captions exist; About credits | per-stop attribution | |
| `PP-04 6.1-3` | Each stop: camera move, caption, optional narration, questions, profiles, next/previous | **M** | | | 6.3-1 |
| `PP-04 6.2-3` | Engine independent of tour narratives | **P** | flights read data from `data/tours.json` | | |

## 8. PP-05 Multi-wavelength signature experience (section 7)

| ID | Requirement | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `PP-05 7.1-1` | The nine-band rail is the foundation | **E** | `js/spectrum.js`, `js/skylayers.js`, `js/surveys.js`; browser "rail: walks all 9 stops by keyboard — name, hash, layer URL and colour agree" and about 30 rail and watchdog scenarios | | |
| `PP-05 7.1-2` | Compare mode: swipe, optional split, blend | **M** | | | 7.2-6 |
| `PP-05 7.1-3` | Explanation of why each survey looks different | **M** | About lists bands | in-context explanation | |
| `PP-05 7.1-4` | Instrument names, real passbands, resolution, coverage, projection, false-colour labels | **P** | names and coverage flags in `js/surveys.js`; unit "about panel: the imagery credits and band text match the survey table" | passbands, resolution, false-colour labels on screen | 7.2-1 |
| `PP-05 7.1-5` | Raw vs cleaned-star presentation, labelled | **E** | "Clean bright stars" switch (`js/starbloom.js`); browser "star bloom: activates only where the plate core resolves" | | |
| `PP-05 7.1-6` | Save and share a comparison | **M** | | | 7.1-2, 2.2-6 |
| `PP-05 7.2-1` | Registry fields: release, spectral range, frame, formats, depth, coverage, gaps, colour, provenance, licence, last health check | **P** | `js/surveys.js` has id, name, mirrors, coverage, `cdsOnly`, `gaps`, `minFov` | release, passband, licence, health time | 11.2-1 |
| `PP-05 7.2-2` | New bands only as verified candidates | **P** | probe and preview workflows (`hips-probe.yml`, `hips-preview.yml`); Fermi and NVSS removed | candidate list | |
| `PP-05 7.2-3` | Verify descriptors and real tiles at several positions, edges and orders | **P** | daily health check (`tests/health-check.mjs`); unit "health check: HEALPix tile maths…"; `live-sky.yml` | coverage edges and several positions per band | |
| `PP-05 7.2-4` | Proven all-sky fallback; a real tile gates reveal, saving and base replacement | **E** | `js/watchdog.js`, `js/tilesignal.js`; unit "tile signal: a tile answer is not a tile…"; browser "watchdog: …" (eight scenarios), "sky: a painted all-sky band becomes the only layer…" | | |
| `PP-05 7.2-5` | Shared frame, centre, orientation, projection and field for both layers | **M** | | | 7.2-6 |
| `PP-05 7.2-6` | Compare strategy in the pinned engine (clip or two canvases) measured; sequential fallback | **M** | | prototype and measurement | |
| `PP-05 7.3-1` | Registry, credits, probes and fixtures; keep historical ids | **P** | ids kept (unit "boot band…") | registry fields (7.2-1) | |
| `PP-05 7.3-2` | Compare state and accessible controls | **M** | | | 2.2-1 |
| `PP-05 7.3-3` | Aligned swipe; legend; no-coverage hatch; seam tests | **M** | | the deferred S8 design ("partial band with no imagery in view") is a start | |
| `PP-05 7.3-4` | Blend with composite label and per-source credits | **M** | | | |
| `PP-05 7.3-5` | Educational presets and export where terms allow | **M** | | | 11.2-1 |
| `PP-05 7.3-6` | New bands one at a time behind a flag | **M** | | | 7.2-2 |
| `PP-05 7.4-AC1` | Alignment within 1 to 2 px through pan, zoom, RA wrap | **M** | | | 7.3-3 |
| `PP-05 7.4-AC2` | "No data" distinct from darkness; base and saved band never lost | **P** | browser "rail: a band that loads but is empty here is not a failure", "rail: an all-sky band with no working mirror — told, glides back, base kept, never saved…" | no visible "no data" marking | |
| `PP-05 7.4-AC3` | Comparison reproducible by link; legacy links; keyboard and touch; low-capability fallback | **M** | | | 7.1-6 |
| `PP-05 7.4-AC4` | Credit, passband, resolution, source and false-colour status per layer and export | **P** | credits in About, matched to the table by a unit test | per-layer on screen | 7.2-1 |

## 9. PP-06 Realism and scale (section 8)

| ID | Requirement | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `PP-06 8.1-1` | Physical and illustrative scale modes, clearly labelled | **M** | | | |
| `PP-06 8.2-1` | Scale indicator: angular in the sky, physical in 3-D, log navigator, camera range vs object distance | **P** | coordinate grid edge labels (browser "coordinate grid: draws, rescales with zoom, keeps edge labels"); dev scale bar and readout, unit "universe/scale: scale bar, rail rungs, reference rings, anchors and the clock line" | angular ruler in the sky; navigator | |
| `PP-06 8.2-2` | Central unit formatter AU to Gpc with justified figures and tests | **B** | dev `js/universe/units.js`, `scale.js`; unit "universe/scale: the unit ladder reads…" | owner rule "No parsecs on screen" (section 17, O7) | owner |
| `PP-06 8.2-3` | Size comparisons of like quantities, honest scaling | **M** | | | 2.3-1 |
| `PP-06 8.2-4` | Light travel and lookback from the cosmology, distance types named | **P** | dev: unit "universe/scale: light-travel wording, and the readout line for each regime", "…the distance table is interpolated, never integrated; redshift only when measured" | Astropy-checked fixtures in the app's tests; distance types in profiles | |
| `PP-06 8.2-5` | Physically motivated lighting, terminators, sourced textures | **P** | procedural renders with published parameters (`js/render3d.js`); dev map: bodies lit from the Sun's real direction at the app clock, terminator measured in the browser scenario "…lit by the real Sun…" (lit toward the Sun, dark away); Earth and Moon textures sourced and credited through the build pipeline (globes.py; scenario "Earth is a globe with its picture…": day and night by the clock at known places) | other planets' textures; libration of the Moon | |
| `PP-06 8.2-6` | Distance cues; cosmic-web colours encode a defined category | **P** | dev: colour by galaxy type (DECISIONS.md), H1 to H9 rules | | |
| `PP-06 8.2-7` | Ephemeris accuracy cross-checked against Horizons; validity stated | **P** | `js/planets.js`: the Moon is ELP-2000/82 as truncated by Meeus (ch. 47) on TT with IAU 1976 precession (decision 22); unit "Moon: the full ELP-2000/82 series reproduces Meeus example 47.a…" (seen failing first); Horizons run 47286279753 (19,743 dates, 1900-2100): Moon worst 65.7 km 1900-1950, 24.8 km 2000-2050 (was 1,794 km), direction within 0.6′; planets from JPL's approximate elements: Saturn up to 8.0 million km, Jupiter 1.9 million km over 1900-2100 | planet accuracy stated in cards; a better planetary theory if close-ups need it; the report in the repository | |
| `PP-06 8.3-AC1` | Unit fixtures for conversions and reference cosmological distances and lookback | **P** | dev unit tests above use the build's distance table | independent reference values (Astropy) in the tests | |
| `PP-06 8.3-AC2` | Scale toggle changes markers only; exaggerations labelled | **M** | | | 8.1-1 |
| `PP-06 8.3-AC3` | No fabricated sizes; no lookback from comoving distance / c | **P** | no size comparisons exist; dev readout interpolates the build's lookback table | a test that forbids distance / c at high redshift | |
| `PP-06 8.3-AC4` | Three date/location ephemeris cases against matching references, with an error report | **P** | README cross-validation against astronomy-engine; JOURNEY.md quotes measured errors | the report itself in the repository | |
| `PP-06 8.3-AC5` | Labels survive export, tours, profiles and 3-D; acceptable frame rates on devices | **M** | | | devices |

## 10. PP-07 Observation planning (section 9)

| ID | Requirement | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `PP-07 9.1-1` | Manual place entry and optional approximate location with consent | **P** | consent card (`js/loccard.js`), `js/observer.js` (0.1 degree); unit "observer: the geolocation path never yields more than one decimal place"; browser "location denied: plain words, never the raw browser error" | manual entry | |
| `PP-07 9.1-2` | Local date, timezone, precision, forecast currency; real night or simulated date | **P** | time scrubber (`js/timeui.js`); browser "time chip: the year outside this year…" | timezone display, planner view | |
| `PP-07 9.1-3` | Twilight windows, Moon phase and rise/set | **M** | Sun and Moon positions exist (`js/planets.js`) | | |
| `PP-07 9.1-4` | Ranked observable objects with altitude chart and "view in sky" | **P** | visible-tonight rows in the detail panel (README); unit "riseSet: …" (four tests) | ranking, chart | |
| `PP-07 9.1-5` | Weather with source and timestamp, or "weather unavailable" | **B** | | provider and privacy approval | owner, provider terms |
| `PP-07 9.1-6` | Light-pollution estimate, licensed | **B** | | dataset licence | licence |
| `PP-07 9.1-7` | Events: meteor showers, conjunctions, ISS passes, sourced and dated | **P** | ISS passes (`js/iss.js`) | the rest | |
| `PP-07 9.1-8` | Local saved list, share without location, calendar export | **M** | | | |
| `PP-07 9.2-1` | Observer and clock as source of truth; conventions; consent revocable; nothing transmitted silently | **P** | `js/observer.js`, `js/clock.js` | revoke and delete controls | |
| `PP-07 9.2-2` | Alt/az at the right epoch; refraction; twilight thresholds; polar and DST; moving bodies; threshold roots | **P** | `js/astro.js`; unit "riseSet: Polaris is circumpolar…", "…never rises…", "…rises and sets within one sidereal day…" | twilight, DST, moving bodies, refraction | |
| `PP-07 9.2-3` | Transparent ranking with incomplete-data flags | **M** | | | |
| `PP-07 9.2-4` | ISS element epoch, freshness, sunlit vs above-horizon | **P** | README: >10 day warning, ±5 day gate; unit "SGP4: …" | sunlit test; epoch on screen | |
| `PP-07 9.2-5` | Weather provider interface, regions, expiry, no extrapolation | **B** | | | owner, provider |
| `PP-07 9.2-6` | Light-pollution dataset evaluation | **B** | | | licence |
| `PP-07 9.3-1` | Offline geometric windows and altitude chart with fixtures | **M** | | | 9.2-2 |
| `PP-07 9.3-2` | Location consent, manual entry, local time, shortlist | **P** | consent exists | the rest | |
| `PP-07 9.3-3` | Provider adapters with deterministic tests | **M** | | | 9.2-5 |
| `PP-07 9.3-4` | Event feeds, stale handling, night comparison, saves | **M** | | | |
| `PP-07 9.3-5` | Pilot with astronomers and educators | **B** | | people | owner |
| `PP-07 9.4-AC1` | Fixtures: normal, polar, DST, RA wrap, Moon and planets, circumpolar, never-rise, against a reference | **P** | circumpolar and never-rise unit tests | the rest | |
| `PP-07 9.4-AC2` | Denied location keeps manual entry and the sky; clearing deletes; no precise location shared | **P** | denied path tested (above); rounding | manual entry; delete | |
| `PP-07 9.4-AC3` | Weather timeout, region, stale; no forecasts beyond the horizon | **M** | | | 9.2-5 |
| `PP-07 9.4-AC4` | Every recommendation explains its rank and limits | **M** | | | 9.2-3 |
| `PP-07 9.4-AC5` | From recommendation to the sky and back; offline saved list | **M** | | | 2.2-2 |

## 11. PP-08 Grounded assistant (section 10)

| ID | Requirement | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `PP-08 10.1-1` | Optional helper that complements search; deterministic offline first | **M** | | | 2.2-2 |
| `PP-08 10.2-1` | Deterministic intent parser to typed commands; choices on ambiguity | **M** | | | 2.2-2 |
| `PP-08 10.2-2` | Optional server-side LLM layer with quotas and secrets server-side | **B** | | owner approval, budget, provider | owner |
| `PP-08 10.2-3` | Retrieval over an approved, cited source index | **M** | | | 2.3-1 |
| `PP-08 10.2-4` | Allow-listed, validated tool interface; no arbitrary execution | **M** | | | 2.2-2 |
| `PP-08 10.2-5` | Prompt-injection defences; safe rendering; no secrets or location leaks; solar-safety advice | **M** | | | |
| `PP-08 10.2-6` | Privacy and cost controls; no retained conversations; circuit breaker | **B** | | owner approval | owner |
| `PP-08 10.2-7` | Answers separate fact, model, uncertainty, illustration; cite; "unknown" allowed | **M** | | | 10.2-3 |
| `PP-08 10.3-1` | Typed commands and an accessible action palette | **M** | | | 2.2-2 |
| `PP-08 10.3-2` | Curated retrieval with citations | **M** | | | |
| `PP-08 10.3-3` | Mocked LLM transport and validator tests incl. adversarial | **M** | | | |
| `PP-08 10.3-4` | Backend proposal to the owner | **M** | | | |
| `PP-08 10.4-AC1` | Offline deterministic assistant navigates, compares, profiles, plans; stop works | **M** | | | |
| `PP-08 10.4-AC2` | 50-prompt benchmark with evidence or "unknown" | **M** | | | |
| `PP-08 10.4-AC3` | Ambiguity, invalid input, malicious content and location requests handled safely | **M** | | | |
| `PP-08 10.4-AC5` | Live assistant locked until approvals are recorded | **B** | none exists, so nothing is live | approval record | owner |

(`PP-08 10.4-AC4`, network failure and quota fallback, is folded into
`10.2-6` above; it becomes its own row when the assistant exists.)

## 12. PP-09 Reliability, quality, licensing (section 11)

| ID | Requirement | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `PP-09 11.1-1` | Capability detection (WebGL2, WebAssembly, Workers, storage, motion, geolocation) on real engine start; precise reason and action | **P** | `js/capabilities.js`: WebGL2, WebGL, WebAssembly (may compile), Workers, storage probed when the real engine start fails, turned into a plain diagnosis with what to do (no network blame, no weakening advice); local report (console, Copy); unit "capabilities: …" (three tests); browser "no WebGL2: …", "no WebAssembly: …"; geolocation errors worded (browser "location denied…") | device motion not probed; real devices (Safari Lockdown Mode, an old phone without WebGL2). Both scenarios pass on Chromium and WebKit in Checks run 47256540031 | |
| `PP-09 11.1-2` | Fault-isolated chrome and watchdog; useful low-capability mode; scoped retry and reset; no reload loops | **P** | chrome first, each init isolated (`js/app.js`); watchdog scenarios; Reset in the boot help box; low-capability mode `js/limitedmode.js` (search of bundled catalogues, details, About, tour captions; sky-only controls put away); Try again only where it can help, never automatic; Enter never reloads (D1 fixed; browser "no WebGL2: …") | no static or 2-D sky image; real devices | 2.1-4 |
| `PP-09 11.1-3` | Context loss and restore, background and foreground, resize, memory pressure; release on exit | **P** | sky: reload banner on `webglcontextlost` (`js/skyengine.js`); map: rebuild at lower tier (`onContextLost`); cosmic web releases GL; browser "cosmic web: three visits leak…" | no `webglcontextrestored`, no `visibilitychange` handling, no test that simulates a lost context on the sky | |
| `PP-09 11.1-4` | Base path, worker scope, manifest, offline shell, HTTPS, first real tile; atomic, versioned caches | **P** | `sw.js`; ten unit "service worker: …" tests (one is the release guard); browser "service worker: offline start…", "…data outlives a deploy…", "…an update fetches every shell file by version…"; `live-check.yml` | the WebKit slow-network reload failure on dev (BASELINE.md 2.3); what an offline start says about sky tiles that are not cached was not checked | |
| `PP-09 11.2-1` | docs/LICENSE-AUDIT.md: one row per dependency, asset, dataset, API, survey, provider, artefact | **M** | licences are scattered: README "Data sources", `js/vendor/aladin/LICENSE`, `data/renders.json` | the file; the Easter-egg track's licence; Gaia share-alike for derived star files; Wikipedia CC BY-SA; survey terms | owner for final decisions |
| `PP-09 11.2-2` | CSP, pinning, SHA-pinned workflows, licence files, update strategy, static analysis, XSS prevention | **P** | CSP meta (`index.html`); unit "workflows: every action is pinned to a full commit SHA…", "vendored code: … hashes match"; CodeQL; ESLint; Dependabot | `connect-src` and `img-src` allow any https host; `style-src 'unsafe-inline'` | |
| `PP-09 11.2-3` | Scoped tokens, protected deploy, branch rules, external-request inventory | **P** | ARCHITECTURE.md "External provider boundaries"; unit "release gate: every push runs the required checks, and only a commit that passed them all is published" | **live branch not protected** (BASELINE.md 1); inventory lacks Wikimedia thumbnails detail and the map's hosts | owner (O3) |
| `PP-09 11.2-4` | Scientific QA record: units, frames, epochs, cosmology, uncertainty, validity | **P** | FORMATS.md, DATA-DESIGN.md, README "Known limitations" | one QA report with references and tolerances | |
| `PP-09 11.2-5` | Ingestion validation, deduplication, deterministic sampling, checksums, keep last valid | **E** | data refresh: `tools/snapshot_guard.py`, `tools/keep-previous-snapshot.sh`; unit "data refresh: whole-token dataset selection, no partial downloads parsed, shrink guards"; universe builders' Python tests (`tools/universe/tests`) | extend to every new dataset | |
| `PP-09 11.2-6` | Dependency and licence review, privacy threat model, release checklist; no compliance claims | **P** | Dependabot; docs/DEVICE-CHECKLIST.md; README release steps | licence review, threat model | 11.2-1 |
| `PP-09 11.2-7` | Validate URL, hash, data and provider inputs; text-only rendering; no eval; bounded sizes | **P** | `parseLink` (strict numbers, clamps, length bound, allow-listed bands), `checkCommand` and `cleanDetail` (`js/commands.js`, `js/navstate.js`); `textContent`; ESLint no-dynamic-code | response size bounds | |
| `PP-09 11.3-1` | Pure unit layer (transforms, units, seams, validators, migration, ranking, schemas) | **P** | 93 unit tests | validators, ranking, schemas (do not exist yet) | |
| `PP-09 11.3-2` | Integration layer (normalisation, cancellation, stale data, partial coverage, decoder failures, offline) | **P** | mirror failover, decoder corruption, SW tests | provider normalisation tests | |
| `PP-09 11.3-3` | Deterministic end-to-end (startup, keyboard, search, scenes, profiles, compare, tours, planner, assistant, offline, legacy links) | **P** | 80 scenarios, two engines | profiles, compare, tours, planner, assistant, scene round trips | |
| `PP-09 11.3-4` | Visual and graphics (non-blank render, fixture coordinates, compare, picking, resize, red mode, context loss) | **P** | sky colour checks ("sky: paints at boot…"), GPU precision and twin tests (dev), red mode | context loss, resize, snapshots | |
| `PP-09 11.3-5` | Live smoke (real endpoints, true tiles per survey, deployed shell and worker, credits) | **P** | `health-check.yml` (daily; last two runs: 47078335752 success, 47044131410 failure, not read in detail), `live-sky.yml`, `live-check.yml` (last live run 47216136218 success on `a09c74d`) | a smoke run on each deploy | |
| `PP-09 11.3-6` | Real devices (iPhone, Android, desktop browsers, older hardware, reduced motion, screen reader, permission denial) | **B** | docs/DEVICE-CHECKLIST.md (iPhone only) | recorded device runs | devices |
| `PP-09 11.3-7` | Security tests (malformed payloads, injection, CSP, secret scans, licence inventory) | **P** | CodeQL; ESLint invariants; unit "browser suite: no waitForFunction predicate is async…" | malformed-payload and hash fuzz tests; secret scan | |
| `PP-09 11.3-8` | Performance tests (boot, first sky, memory, RAF, latency, scene cycles, network) | **P** | headless baseline only (BASELINE.md 5); browser "boot: lean fetch budget…" counts boot data requests | a repeatable perf job with thresholds | |
| `PP-09 11.3-9` | Green deterministic checks on the actual merge candidate and a deployed smoke check | **P** | live `6ce757d` and `47359c0` green (runs 47219489376, 47226158417) | dev red on WebKit (BASELINE.md 2.3); deploy not gated by protection | owner O3 |
| `PP-09 11.3-10` | Live-data tests separate from merge gates; outages visible | **E** | `health-check.yml` daily, never on push (README "Tests"); verdicts OK / DEGRADED / OUTAGE / DRIFT / FAIL; unit "health check: verdicts from canned responses…" | | |
| `PP-09 11.4-1` | Shell usable ≤ 2.5 s warm, ≤ 5 s cold (reference device) | **B** | headless: cover gone 0.97 to 1.07 s warm, 1.08 to 1.18 s cold (BASELINE.md 5.1) | device | devices |
| `PP-09 11.4-2` | First meaningful tile ≤ 8 s cold, with progress and timeout | **B** | headless with local fixture: 0.63 to 0.71 s; boot cover progress and 4.5 s ceiling (`js/bootbar.js`); watchdog timeout 14 s | real network and device | devices |
| `PP-09 11.4-3` | p95 input to next frame ≤ 100 ms | **B** | headless software rendering: Event Timing p95 184 ms (BASELINE.md 5.3) | device | devices |
| `PP-09 11.4-4` | 3-D: 60 fps desktop, ≥ 30 fps mobile; report p50/p95 | **B** | headless: cosmic web drag p50 150 ms, p95 233 ms (software GL) | device | devices |
| `PP-09 11.4-5` | Initial transfer ≤ 5 MB compressed | **P** | measured 1.25 MB gzip at boot (computed gzip, BASELINE.md 5.2) | measure as served by Pages | |
| `PP-09 11.4-6` | On-demand map: overview first, visible chunks, bytes recorded per scene | **P** | live: 10.08 MB on first 3-D entry; dev map 53.4 MB on first entry | chunked, visible-first loading | PP-01 3.2-8 |
| `PP-09 11.4-7` | No resource growth over 30 entry/exit cycles | **P** | headless 30 cycles flat: heap 7.2 to 7.4 MB, canvases steady (BASELINE.md 5.4) | the map; GPU memory; devices | devices |
| `PP-09 11.4-8` | Idle: no continuous rAF, worker or network activity | **M** | | about 40 rAF callbacks per second while the sky is still (BASELINE.md 5.3) | |
| `PP-09 11.4-9` | Every launch shows real sky or a truthful, actionable fallback | **E** | watchdog and rescue (eight scenarios); the startup card names the missing capability (browser "no WebGL2: …", "no WebAssembly: …"; D4 fixed); fatal banner for later failures | real devices | 11.1-1 |
| `PP-09 11.5-1` | Docs consistent with behaviour; "How this works" per module with exercises | **P** | README, ARCHITECTURE.md, docs/universe/ | ARCHITECTURE.md "Caching" may predate the worker rewrite (the service-worker engineer's note says so; not re-checked); no per-module pages | |
| `PP-09 11.5-2` | JSDoc/TS at boundaries; structured errors; no dead flags or duplicate renderers after migration | **P** | 70 files type-checked; `js/net.js` error kinds | two 3-D renderers; `?universe=1` flag still live | PP-01 3.2-1 |
| `PP-09 11.6-AC1` | Stable branch green; deployed smoke shows real sky; unsupported browser gets a truthful usable fallback | **P** | live green; live-check run on `a09c74d`; the unsupported-browser fallback is truthful and usable (browser "no WebGL2: …") | the fallback is not yet deployed; WebKit red on dev (two known scenarios) | |
| `PP-09 11.6-AC2` | Context loss, offline, upstream failure, invalid or stale data, cache updates: automated plus device evidence | **P** | offline, upstream failure, cache updates automated | context loss on the sky; device evidence | devices |
| `PP-09 11.6-AC3` | Scientific QA report with references, tolerances, results | **M** | | | 11.2-4 |
| `PP-09 11.6-AC4` | Complete licence and data-flow inventories; monetisation off until cleared | **M** | | | 11.2-1 |
| `PP-09 11.6-AC5` | Device performance evidence; lifecycle; budget exceptions | **B** | headless only | devices | devices |
| `PP-09 11.6-AC6` | Owner-readable architecture and maintenance guide; open failures listed | **P** | ARCHITECTURE.md; this ledger lists failures | maintenance guide per module | |
| `PP-09 11.2-8` | Owner approves final legal and terms decisions | **B** | | | owner |

## 13. PP-10 Recognisable product (section 12)

| ID | Requirement | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `PP-10 12.1-1` | Keep the working name; propose an original identity and icon set | **P** | name in `index.html`, icons in `assets/` | identity proposal | |
| `PP-10 12.1-2` | Name, domain and trademark checks before any registration | **B** | | owner | owner |
| `PP-10 12.1-3` | Light, accessible marketing page apart from the app; real captures; app URLs intact | **M** | | | |
| `PP-10 12.1-4` | Search and sharing metadata (title, description, canonical, preview image) | **P** | `<title>` and manifest | social preview, canonical | |
| `PP-10 12.2-1` | No account; quick start; optional onboarding; first-five-minutes presets; tutorial in settings | **P** | no accounts; guide (skippable); controls sheet (`?`) | presets; re-run the guide from settings | |
| `PP-10 12.2-2` | Share view, object, comparison, tour stop by versioned URL; old format kept; private data excluded | **P** | share button (`js/viewstate.js`), versioned link (`v=1`, `js/navstate.js`), observer never written; browser "link: a first visit opens exactly the shared view", "navigation: legacy links open as before…" | object, comparison, stop in links | 2.2-6 |
| `PP-10 12.2-3` | Local copyable diagnostic report; optional issue link; no auto-sent logs | **P** | `?debug=1` on-page console (`js/startup.js`); issue link in README | a copyable report in the app | |
| `PP-10 12.2-4` | Installable, HTTPS, offline shell, support docs; redirects kept | **P** | manifest, `sw.js` (tests above) | support page | |
| `PP-10 12.3-1` | Hypotheses and cheap experiments; interviews and educator talks | **B** | | people | owner |
| `PP-10 12.3-2` | No analytics unless approved, with privacy notice first | **P** | no analytics exist (README "No tracking") | | owner |
| `PP-10 12.4-AC1` | Original brand kit, real imagery, accurate copy, mobile marketing page | **M** | | | 12.1-3 |
| `PP-10 12.4-AC2` | Legacy links and root app work; share state validated; location omitted | **P** | legacy link scenarios; unit "navigation state: every legacy link opens exactly as it did…" and the hostile-link test; rounding | latitude notice | 2.2-6 |
| `PP-10 12.4-AC3` | Onboarding skippable, re-runnable, never forces permission or account | **P** | skippable and no forced permission (tested) but cannot be re-run | re-run | |
| `PP-10 12.4-AC5` | Interviews, findings and demand evidence before revenue features | **B** | | | owner |

(`PP-10 12.4-AC4`, feedback and analytics behind approval, is covered by
`12.2-3` and `12.3-2`.)

## 14. Milestones and the first work package (section 13)

| ID | Requirement | Status | Evidence | Missing | Depends on |
|---|---|---|---|---|---|
| `13.2-1` | Identify the deployed commit and the development branch; map the universe-map branch | **E** | BASELINE.md 1 | | |
| `13.2-2` | Run unit and lint; classify Actions failures | **E** | BASELINE.md 2 | | |
| `13.2-3` | Reproduce boot with and without WebGL2; first tiles; device checks needed | **E** | BASELINE.md 3 | device runs (3.3) | |
| `13.2-4` | Audit state, links, selection, clock, survey, camera owner; smallest adapter | **E** | NAVIGATION-AUDIT.md | review | |
| `13.2-5` | Safe startup diagnostic and fallback with a WebGL2-absence test; fix verified scientific input bugs | **E** | phase 1 step 5 (docs/how-it-works/startup.md): `js/capabilities.js`, `js/limitedmode.js`, startup card in `js/startup.js`; browser "no WebGL2: …" and "no WebAssembly: …"; parallax rule `js/parallax.js` (D2, D3); also D5, D6 and the sound default (decision 32) | real-device checks (docs/how-it-works/startup.md, "Reproducing") | |
| `13.2-6` | Report with files, commits, tests, screenshots and the next slice | **P** | this ledger and BASELINE.md | the project manager's report to the owner | |
| `13 Phase 0` | Inventory, CI logs, licence audit start, screenshots, state map, metrics, rollback plan | **M** | all but two delivered here | licence audit (11.2-1) not started; no written rollback plan beyond README "To go back" (Pages source) | |

## 15. Definition of done (section 14)

These are gates every requirement must pass; the status says whether the
project has the means today.

| ID | Gate | Status | Evidence | Missing |
|---|---|---|---|---|
| `14-1` | Implemented against the existing app, behind a flag if needed | **P** | flag mechanism exists (`js/mapentry.js` pattern) | a general flag registry |
| `14-2` | Loading, empty, unsupported, error, stale, offline states | **P** | strong for imagery and catalogues | "unsupported" (no WebGL2) and "stale" |
| `14-3` | Keyboard, touch, responsive, reduced motion, red light | **P** | red light, skip link, inert dock; top bar from 320 px (D5 fixed); reduced motion deliberately not consulted (decision 30) | 200 % zoom; landscape rail (S8) |
| `14-4` | Source, units, frame, epoch, uncertainty, visual type shown | **P** | credits and approx flags | units and uncertainty in the interface |
| `14-5` | Validated inputs, bounded resources, cancellation, cleanup | **P** | see 2.2-5, 2.2-8 | |
| `14-6` | Deterministic tests and browser scenarios pass; live and device verified or blocker recorded | **P** | live green | dev red on WebKit; devices |
| `14-7` | Links, data formats, worker and cached release behaviour verified or migrated | **P** | SW and link tests | versioned links |
| `14-8` | Licence, permission, privacy met; nothing unapproved | **M** | | LICENSE-AUDIT.md |
| `14-9` | Docs and owner explanations; commit, command, result, artefacts | **P** | README, ARCHITECTURE.md | per-milestone notes |
| `14-10` | Rollback: flag off or previous release; shell and data restored together | **P** | release = fast-forward of a tested commit; data refresh keeps the last good files | going back on the live branch needs a revert commit (no force push); not documented as a procedure |

## 16. Defects found during the audit

| # | Defect | Reproduction | Seen on | Ledger rows |
|---|---|---|---|---|
| D1 | **Fixed** (phase 1 step 5: search starts with the chrome and never submits the form; browser "no WebGL2: …"; `tools/baseline/formreload.mjs` now sees one navigation). Without a working sky engine, pressing Enter in the search box submits the plain HTML form and reloads the page to `/?` (the search handlers are attached only after the engine starts) | Boot with WebGL2 removed (BASELINE.md 3, case C), type "M31", press Enter: the main frame navigates `/` → `/?` and the failure banner shows again. Ran (`formreload.mjs`). | live and dev | 11.1-2, 4.2-4 |
| D2 | **Fixed** (phase 1 step 5: `js/parallax.js`; unit "parallax: the SIMBAD tap path …"; `tools/baseline/plx.mjs` -2.5 ± 0.8 mas now gives "Unknown: the measured parallax (−2.50 ± 0.80 mas) is not positive, so it gives no distance"). A SIMBAD parallax is inverted with no sign or quality test: a negative parallax gives a negative distance, a tiny one an enormous distance, both shown as "N pc (from parallax)" to 0.1 pc | `fetchSimbadNear()` (`js/simbad.js`) with a mocked TAP answer: `plx_value = -2.5` → "-400.0 pc (from parallax)"; `0.05` → "20000.0 pc (from parallax)". Ran (`plx.mjs`, a scratch script that replaces `fetch`). The row text is built in `js/skytap.js`. | live and dev | 2.3-2, 5.2-b2, 5.4-AC2 |
| D3 | **Fixed** (phase 1 step 5: `js/tappedsource.js`; unit "parallax: a tapped Gaia source …"). A Gaia source with a parallax but no parallax error is treated as well measured (`goodPlx` is true when the parallax is positive and either its error is missing or the ratio is at least 5, in `tappedSourceRecord`, `js/skytap.js`; `js/app.js` on live) | Read in the code (not run). The specification names this case (5.2, second bullet). | live and dev | 5.2-b2, 5.4-AC2 |
| D4 | **Fixed** (phase 1 step 5: `js/capabilities.js` and the startup card; browser "no WebGL2: …"; screenshots `docs/baseline/webgl/phase1-*`). No WebGL2: the banner gives a generic reason and network advice instead of naming the missing graphics capability | BASELINE.md 3, cases C and D (ran) | live and dev | 11.1-1, 11.4-9, 11.6-AC1 |
| D5 | **Fixed** (phase 1 step 5: below 375 px the tour button's label wraps; browser "narrow phones: …"; bar geometry unchanged at 375 px and wider). At 320 px wide the red-light button lies outside the screen and cannot be tapped | BASELINE.md 4.1 S1 (ran; Playwright reported the element outside the viewport) | live | 4.2-2, 4.4-AC1 |
| D6 | **Fixed** (phase 1 step 5: both 3-D legends; unit "3-D legends: …"). The cosmic web legend calls modelled comoving distances "measured" | BASELINE.md 4.1 S11 (seen) | live | 3.2-5, 1.1-1 |
| D7 | The sky keeps a continuous animation loop (about 40 rAF callbacks per second) while nothing changes | BASELINE.md 5.3 (ran, headless) | live | 11.4-8 |

## 17. Blocked, or needs the owner

### Conflicts between the specification and the owner's earlier decisions or current behaviour

Stated neutrally; each needs one ruling. Specification text is quoted by
section only where a few words are needed to show the conflict.

| # | Topic | The specification | docs/universe/DECISIONS.md or current behaviour |
|---|---|---|---|
| O1 | Reduced motion | 4.2: use the reduced-motion media query plus a three-state preference (System, Reduced, Full), "Respect system default unless overridden"; 4.4 third criterion: "Reduced-motion preference is honored by default". | Decision 9: "Animations stay as smooth as they are; the app does not consult the OS reduce-motion setting." ARCHITECTURE.md: "Do not add a `prefers-reduced-motion` check." `js/motion.js` implements the Animations switch only. |
| O2 | Simulated fill vs "real data first" | 1.1: "No fabricated measured positions to fill gaps"; 3.5 fifth criterion: "No unlabeled fake galaxies". | Decision 1: "Real data plus a simulated fill … Regions no survey has measured are filled with a simulation, drawn visibly differently and labelled, with a switch that shows real data alone." Decision 11 puts the fill first among the fixes. The fill is labelled and never claims to be measured; whether the specification's principle allows it at all is the owner's call. |
| O3 | Approval before deployment | Section 0: not permission "to change the live deployment without approval"; 0.1 item 4: never "deploy unapproved changes"; section 14: "confirm deployment approval". | README "Releasing": the project manager fast-forwards the live branch after green checks; the data refresh's "Promote the data refresh" job fast-forwards the live branch automatically when its checks pass (`checks.yml`). The live branch has no protection rule (BASELINE.md 1). Decision 22 approves "the owner's own check on iPhone and iPad; one independent review before public release". Which of these count as the owner's approval needs saying. |
| O3 ruling | | | **Settled 4 December 2026.** The owner: "Continue to push to live on your own judgment." Recorded as decision 29 in docs/universe/DECISIONS.md with the rule the project manager applies. |
| O4 | Audio: default and licences | 4.2: "Keep night vision filtering and sound opt-in; default no surprise audio"; 6.3: "Do not embed unlicensed tracks"; 11.2: a licence row for every bundled media asset. | Sound effects are on by default (`js/layersdock.js`, "Sound effects" `checked: true`); boot is silent (browser "sound effects: gestures tick, boot is silent…"). The bundled track `assets/egg-crucified.mp3` (5.9 MB) is "supplied by the project owner" (README) with no licence record in the repository; Decision 9 and the team brief keep the Easter egg and its audio untouched. |
| O5 | Live branch protection | 11.6 first criterion and the release definition of done expect checks to gate deployment. | README "The release gate" lists two settings only the owner can change (Pages source "GitHub Actions"; branch protection with five required checks). Neither is set today: Pages publishes from the branch and the branch is unprotected, so `a09c74d` went live with a red WebKit job. |
| O6 | The edge of the observable universe | 3.3: do not make up a boundary; a particle horizon only "as a model-based scale reference, not the edge of observed catalog data nor an actual wall". | Decision 3: "The edge of the observable universe is drawn at its true distance as a boundary". The map draws two labelled spheres (project manager's ruling). The labels' wording should be checked against 3.3. |
| O7 | Units on screen | 8.2: a formatter for AU, km, ly, pc, kpc, Mpc, Gpc; 5.2 unit toggles. | Project manager's ruling recorded in DECISIONS.md: "No parsecs on screen." |
| O8 | Download size and memory | 3.2: cap CPU and GPU memory, adaptive point budgets; 11.4: initial transfer ≤ 5 MB, overview first, visible chunks. | Decision 4: "No download cap. The limits are the device's memory and frame rate." Decision 15: "Full data on every device, phones included". The map fetched 53.4 MB on first entry in the headless measurement. |
| O9 | One 3-D engine | 3.2: decide which engine hosts 3-D and do not keep both indefinitely; 11.5: no duplicate renderers after migration. | Both are in the tree: `js/cosmos3d.js` (live to everyone) and `js/universe/` (flag). Decision 14 keeps the map behind the flag until "the way home works". The specification's order (foundations first) and JOURNEY.md's pause leave the migration date open. |
| O10 | Milky Way and Andromeda | 3.3: Milky Way scene with "measured stellar samples plus explicitly labeled schematic". | Decision 24 defers the Milky Way and Andromeda models and their stars until the owner brings them back. A schematic alone (JOURNEY.md T3) is not deferred. |
| O11 | Backend and accounts | PP-08 and PP-10 allow an optional, approved backend and future paid tiers. | README "Non-goals": "No user accounts, no backend, no database … by design." "No tracking, no analytics, no accounts — ever." Consistent today (nothing is built), but the README promise and the specification's options should be reconciled before PP-08 step 4. |
| O12 | Continuous journey vs visible mode distinction | 3.1: an always-visible "Observed sky / 3D map" label and an explicit dissolve at hand-over; no faked continuous trajectory through sky images. | Decision 26: "Instead of making these feel like separate application modes, make them feel like one interconnected universe". JOURNEY.md's lift-off cross-fades the sky into the map over 400 ms, which appears compatible; the always-visible label is not in the design. |

### Rulings (4 December 2026)

The owner has ruled on every item above; the texts are decisions 29 to 41
in docs/universe/DECISIONS.md. In brief: O1 animations stay always on (the
specification's motion criteria are deliberately not met); O2 the fill is
kept, on by default; O3 the project manager deploys on their own judgement;
O4 sound effects off by default, the Easter-egg track kept with its licence
unresolved (blocks commercial use); O5 the two repository settings remain
the owner's; O6 the edge sphere stays, reworded as a model; O7 light-years
by default with a unit setting; O8 overview first, full data on demand; O9
the Map of the universe replaces the cosmic web at public release; O10 the
detailed Milky Way model is brought back, and Andromeda's too (decision 42); O11 no
accounts, backend or tracking, ever (the online assistant, telemetry and
paid tiers are dropped); O12 continuous travel with a dissolve and an
always-visible sky or map label. Rows of this ledger that depend on these
are to be re-read against the rulings when they are next worked on.

### Blocked by something other than a decision

- Real devices: every row marked B with "devices" (PP-01 3.5-AC6, PP-06
  8.3-AC5, PP-09 11.3-6, 11.4-1 to 11.4-4, 11.6-AC5). DECISIONS.md 22 has the
  owner checking on iPhone and iPad.
- People: first-time testers (PP-02 4.4-AC4), astronomers and educators
  (PP-07 9.3-5), interviews (PP-10 12.3-1, 12.4-AC5).
- Licences and provider terms: weather and light pollution (PP-07), every
  survey and dataset row of LICENSE-AUDIT.md (PP-09 11.2-1), narration.
- Data publication: the nearby-star, naked-eye-star and Local Volume builds
  have clean runs (47218120465, 47245653685, 47244519301 per the engineers'
  notes, not re-read here) but are not in a published build; the Solar
  System small-body and spacecraft files need their writer switched to the
  shared format first (JOURNEY.md).
- Sandbox limits: this audit could not reach survey hosts, the live site,
  or WebKit locally; GitHub's Pages settings endpoint is refused through the
  proxy.
