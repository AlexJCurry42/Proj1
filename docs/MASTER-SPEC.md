# PROJECT PLANETARIUM
## Master product vision and engineering implementation specification

**Prepared for:** Alex Curry, project owner  
**Intended implementer:** Claude Code (working against the existing Project Planetarium Git repository)  
**Specification date:** December 3, 2026  
**Status:** Proposed requirements; not a report that these features have been implemented  
**Existing application:** https://alexjcurry42.github.io/Proj1/  
**Repository:** https://github.com/AlexJCurry42/Proj1

---

## 0. Read this first — instructions to Claude

You are the engineering implementer for Project Planetarium. Your task is to evolve the existing software into a reliable, accessible, scientifically grounded atlas of the universe for ordinary people, enthusiasts, educators and institutions. The owner wants a product worthy of serious public use, not a technically impressive but fragile demo. You must implement the ten ambitions in this specification in their entirety, incrementally, without destroying the qualities already present.

This is a product requirements document, architecture proposal, implementation guide and acceptance checklist. It is not permission to claim success without evidence, to change the live deployment without approval, or to purchase or enable paid services. Treat proposed file names, schemas, numerical thresholds and phase estimates as implementation targets, not assertions about the existing code. Verify the current branch, files, algorithms, licensing and provider availability before adopting them. If there is a material conflict, document the discrepancy, choose a reversible implementation preserving the product intent, and ask the owner only where a real decision is necessary.

### 0.1 Mandatory working protocol

1. Inspect the repository's current HEAD, current branch, uncommitted changes, README, license, instructions (including CLAUDE.md or AGENTS.md, if present), architecture documents, open issues, workflow status, data manifests, vendor modifications and deployed commit. Record the exact commit hashes. Do not assume that earlier version numbers remain current.
2. Map every requirement ID in this document to: existing implementation, partial implementation, missing implementation, or blocked by evidence. Link to the relevant code and tests. Existing features should be improved and integrated, not recreated.
3. Establish baseline screenshots, test results, startup, memory and responsiveness metrics before changing code. Run the existing test and lint commands; inspect actual failures rather than assuming a green suite. If an upstream service or GPU is unavailable, separate that from application failure and use deterministic fixtures plus a real-device/live-service test matrix.
4. Create a feature branch from the owner's intended stable base. Preserve dirty or unrelated work. Never force-push, rewrite history, delete branches, reset user changes, expose credentials, or deploy unapproved changes. Use feature flags for migration-sized work. No blanket rewrites.
5. Maintain a living implementation ledger (suggested: docs/ROADMAP-IMPLEMENTATION.md) with scope, requirement IDs, commits, dependencies, progress, blocked items, and evidence of acceptance. Mark a requirement done only when implementation, tests, documentation and verification exist.
6. Implement one vertical slice at a time, write tests as part of each slice, review the diff, run targeted and full suites at integration gates, and leave the codebase usable. Keep commits small and descriptive. When long work must continue later, record the exact next step and known failures. Do not use a "TODO" placeholder as evidence of completion.
7. Protect existing user-facing capabilities: sky search, imagery and survey rail, saved preferences and old share links, constellations, horizon, time travel, gyroscope, layers, details, existing tours, night mode, PWA and credits. Confirm preservation with regression tests.
8. Give the owner plain-English notes for every milestone: what changed, how it works, the files to study, how to reproduce tests, and limitations. The owner should be able to understand and maintain the product, not simply approve opaque code.
9. Do not introduce an external account, payment, telemetry, cloud service or persistent storage of location or conversations by default. Any new such system requires a design/consent decision and explicit approval before activation. Never send production secrets to client code.
10. Do not claim to have verified a test, browser, scientific result, license, dataset, cost or deployment that you have not verified. For an unavailable service, supply a concrete reproduction, mock fixture and verification plan, and explicitly leave the gated requirement open.

### 0.2 Baseline and context to verify

In the prior review, the public repository contained a vanilla JavaScript/HTML/CSS PWA with vendored Aladin Lite v3 (a beta-pinned engine in the reviewed snapshot), multiple imagery surveys, catalogue search, a shared application clock, observer and horizon calculations, a separate GPU cosmic-web display, a newer universe-map development branch and Python ingestion tools. Representative files were js/app.js, js/astro.js, js/clock.js, js/viewstate.js, js/cameraowner.js, js/spectrum.js, js/surveys.js, js/net.js, js/services.js, js/catalogs.js, js/ui.js, js/cosmos3d.js, js/desidata.js, js/desiworker.js, js/universe/, sw.js, tests/unit.mjs and tests/browser/run.mjs.

The earlier review observed a real live-app startup error in a browser without WebGL2; a service-worker registration warning also appeared in that environment. The deployment branch had recent passing unit tests, while a universe-map development branch had failing unit/browser runs. This is historical evidence, not proof that these problems persist. The README described approximately three million sampled DESI galaxies/quasars in one mode and some development work integrating another universe renderer. Inspect and reconcile the actual current code paths, feature flags and dataset format; do not add a third independent engine or duplicate a completed feature.

---

# 1. Product vision, audience and principles

**Mission:** Let anyone explore the observable universe through an intuitive browser experience, connect nearby sky observations to the broader cosmos, and understand what the imagery and measurements actually represent.

**Product promise:** "Explore the universe through real astronomical observations." Use the phrase "an interactive atlas of the observable universe" if coverage and modeling limitations are clearly disclosed. An analogy to an approachable globe explorer is useful internally; do not copy proprietary products or imply affiliation with them.

**Primary audiences:**
- Curious first-time users: want instant gratification, beautiful views, understandable facts, and zero-install access.
- Astronomy enthusiasts: want precise coordinate navigation, meaningful survey comparison, object details, and a practical observing plan.
- Educators: want reliable guided lessons, scientifically honest visuals and repeatable shareable scenes.
- Museums and institutions: potential future customers for kiosk/lesson packages, accessibility, support and reproducibility.

### 1.1 Non-negotiable design principles

- Real data first. Never pass off rendered illustrations, artificial color, reconstructed structures or artist impressions as literal photographs or exact appearance. Always identify the data source and interpretation.
- A view can be exploratory and illustrative without pretending to be a scientific instrument. Explain precision limits, observation epochs, projection distortion, incomplete survey coverage, and uncertainty in a succinct, contextual way.
- The application should feel unified while retaining the technical distinctions between looking at an observed 2D sky, moving around a simulated Solar System, and viewing an inferred 3D redshift map. No fabricated measured positions to fill gaps.
- Keep the existing mobile-first, full-bleed sky and understated dark design language. Don't force a large dashboard over the sky. Design an original visual identity.
- Start useful, grow on demand. Core sky navigation should work without sign-in, paid AI, precise location, sound, or a weather feed. Do not force users into camera motion, location permissions or introductory tours.
- Accessibility, privacy, reliability, scientific provenance, and performance are requirements from the start, not optional cleanup.
- Phase estimates, user adoption targets and revenue models are hypotheses, not claims of verified demand.

### 1.2 Priority and interdependencies

| ID | Workstream | Priority | Major dependency |
|---|---|---|---|
| PP-01 | Seamless universe exploration | Flagship / high complexity | PP-09 reliability; shared state; PP-06 scale |
| PP-02 | Premium coherent UI/UX | High | Stable app shell and design tokens |
| PP-03 | Interactive object profiles | High | Canonical object and measurement schema |
| PP-04 | Cinematic educational tours | High | Shared navigation, clock, profiles, accessibility |
| PP-05 | Multi-wavelength signature experience | Flagship | Verified surveys and renderer adapter |
| PP-06 | Realism and scale perception | High | Data provenance, physical units, PP-01 |
| PP-07 | Personalized observation planning | Medium-high | Observer/time model, external service gates |
| PP-08 | Astronomy assistant | Later | Tested deterministic navigation actions and vetted sources |
| PP-09 | Reliability, accuracy, maintainability and licensing | Critical / continuous | Begins immediately; gates every release |
| PP-10 | Identity, launch and commercial validation | High; incremental | License clearance, reliability, owner approval |

The numerical order preserves the original ten aspirations; the implementation order is different because stability and shared primitives must come first.

# 2. Shared technical architecture

## 2.1 Preserve the existing foundations

Prefer native ES modules, HTML/CSS and existing pinned rendering engines unless a measured constraint warrants another approach. Keep static hosting viable. Use JSDoc types with checkJs (or incremental TypeScript with a documented build migration) for shared contracts. Do not add a framework, large dependency, database, microservices or a mandatory backend just to appear professional. Any necessary backend for paid AI, protected weather APIs, or institutional functionality must be narrowly scoped, optional to core features, and approved by the owner.

Proposed responsibility map (adapt to actual files; merge into existing equivalents where appropriate):

- App shell: boot order, feature detection, layout, global command routing, error surfaces.
- Core: shared state/clock, coordinate frames, camera ownership, scene/renderer adapter, validation, cancellation, motion preference, provenance.
- Data: provider registry, canonical object registry, catalog adapters, survey registry, ephemeris service, weather/light-pollution adapter, cache/health status, versioned manifests.
- Renderers: observed sky (Aladin Lite), existing 3D universe engine, optional low-capability fallback. Only one visible active expensive renderer by default.
- Features: navigation, profiles, compare, scale tools, tours, planner, assistant, sharing.
- Testing: pure unit fixtures, provider contract tests, cross-browser end-to-end tests, image/scene verification, performance checks, real-device and live-data smoke checks.

## 2.2 Authoritative state and commands

Create or adapt one serializable app state. Rendering libraries should respond to this state and expose explicit adapters; don't put application business logic inside a vendor patch. Keep transient animation, rendering resources and raw catalog data out of serialized state.

Illustrative contract (adapt types; not a prescribed executable implementation):

```ts
type Frame = 'ICRS' | 'HELIOCENTRIC' | 'LOCAL_HORIZONTAL' | 'GALACTOCENTRIC' |
             'MODEL_COMOVING';
type Scene = 'sky' | 'solar-system' | 'nearby-stars' | 'milky-way' |
             'local-group' | 'cosmic-web';
type Owner = 'manual' | 'gyro' | 'clock-tracking' | 'tour' | 'handover' | 'none';
interface ViewState {
  schemaVersion: number;
  scene: Scene;
  frame: Frame;
  timeUtc: string;              // ISO 8601 UTC; never inferred local time
  sky: { raDeg: number; decDeg: number; fovDeg: number; projection: string };
  camera3d?: {
    targetId?: string; originId: string; orientation: [number,number,number,number];
    distanceM: number; // camera range in physical units; renderer uses local units
  };
  selectedObjectId?: string;
  surveyId: string;
  comparison?: { leftId: string; rightId: string; mode: 'swipe'|'blend'; fraction: number };
  layers: Record<string, boolean>;
  motion: 'system' | 'reduced' | 'full';
  scaleMode: 'physical' | 'illustrative';
}
interface ViewCommand {
  id: string;
  type: string; // validate against an explicit discriminated command union
  payload: unknown;
  source: 'manual'|'tour'|'assistant'|'url'|'system';
}
```

- Implement commands using typed payloads and finite numerical bounds. A command dispatcher routes existing search, selection, time change, scene transition, survey switching, comparison and tours through single functions, not simulated clicks. Return results such as applied, superseded, unsupported, or failed (with user-readable reason).
- A single owner arbiter handles manual interaction, gyro, playback, tour and transitions. Explicit manual input cancels an automatic flight; never run competing camera loops. Losing ownership cancels pending work and restores controls. Use one clock (already present) for time-dependent modules; keep astronomical time distinct from animation elapsed time (monotonic performance clock).
- Asynchronous loads use AbortController where possible, generation/epoch tokens where APIs cannot cancel, and ignore stale results. In particular, selection, details, survey and scene loaders must not mutate new state after the user moves on. Clear pending UI consistently.
- URLs use versioned state, allow-listed scene/survey identifiers, finite validated values and bounded lengths. Retain legacy #ra=&dec=&fov=&survey= links. Never include precise observer coordinates, credentials, prompts, tokens or private saved collections in a share URL. Explain that a deliberately zenith-centered shared view may indirectly reveal latitude. Use URL history intentionally (replace for pans, push for deliberate navigations; back/forward rehydrates view).
- Local preferences use existing namespaced keys, versioned migration, defaults and reset. Do not overwrite existing values without a one-time migration. Storage exceptions must degrade to session preferences.
- Each feature exposes init/start, stop, dispose and capability states where relevant. Idempotent cleanup must cancel timers, RAF, listeners, workers, in-flight requests and GL resources.

## 2.3 Canonical objects and scientific measurements

Use a canonical record rather than separate ad-hoc objects for each catalogue, search result and renderer. Preserve stable provider IDs and cross-identifications; do not join by display name or nearest coordinates alone. Distinguish a sky-only record from one with reliable depth.

```ts
interface Measurement {
  value: number | string | null;
  unit: string;                 // e.g. pc, Mpc, K, mas, mag, deg, dimensionless
  kind: string;                 // e.g. parallax, comoving_distance, observed_redshift
  uncertainty?: { lower: number; upper: number; confidence?: string };
  method: string;
  sourceId: string; referenceUrl?: string; catalogRelease?: string;
  epoch?: string; retrievedAt?: string;
  status: 'measured'|'derived'|'estimated'|'illustrative'|'unknown';
}
interface ObjectRecord {
  id: string; name: string; aliases: string[]; objectType: string;
  coordinates?: { frame: Frame; epoch: string; raDeg: number; decDeg: number };
  measurements: Record<string, Measurement[]>;
  crossIds: { provider: string; id: string }[];
  media: MediaRecord[]; // source, author, credit, license, kind, URL, observation details
  relatedIds: string[];
}
```

- Require source and units for every field displayed. Never coerce missing strings, null or NaN to zero. Store competing measurements separately; show selected value and reason. Missing uncertainty is not evidence of precision.
- Validate catalogs at ingestion and again at runtime boundaries; reject bad numeric ranges, unknown schema versions and missing required metadata. Define version, release, checksum, date, record/point count, sampling strategy, spatial coverage and license identifiers for every dataset. Preserve prior valid data if refresh fails.
- Use local catalogues for instant search before rate-limited remote lookup. Normalize names but preserve exact official IDs; show ambiguity choices rather than silently selecting a likely object. For many anonymous point-cloud points, use a source ID and measurement metadata if available; if point IDs weren't retained through sampling, do not supply fabricated object names. Add IDs or a lookup index in a later data-format version.
- Media provenance: observation, processed/false-color observation, official artist concept, procedural illustration, or schematic. Credits stay attached when images are exported or shared. Validate attribution obligations separately for each dataset, image and dependency.

## 2.4 Common provider interface and behavior

Adapters should expose validated data plus metadata, not raw third-party error text. Cache with explicit TTL, bounded sizes, stale flags and provenance. Respect each provider's quotas and terms, use request deduplication, and avoid browser fan-out on pan. Distinguish empty results, offline, unsupported coverage, not found, authorization, rate limit, unavailable service, and invalid response. Retry idempotent transient failures with capped exponential delay, jitter and Retry-After where applicable; no retry storms. Reuse the existing mirror, health and service-worker design where correct.

# 3. PP-01 — Seamless universe exploration

## 3.1 User experience

The user starts in the existing sky explorer. A subtle "Explore" action and scale navigator make 3D exploration discoverable. Zoom out (or choose "Explore farther") to travel from local sky to Solar System, nearby stars, Milky Way region, Local Group, and cosmic-web map. Zoom back or select a named destination to return. A breadcrumb shows current scale, selected object and mode. A small "Observed sky / 3D map" label always distinguishes imagery from geometry.

The flow should feel continuous through coherent camera orientation, target, selected object, time, and zoom *intent*, even though different data and renderers are required. Do not fake a continuous camera trajectory through 2D telescope pixels: a sky image has no reliable per-pixel depth. During a handover, explicitly dissolve the observed view into a measured or modeled 3D view. Objects with unknown 3D location retain direction-only representation. Offer a clear return to the sky rather than inventing their distance.

## 3.2 Technical design

- Start by auditing the existing js/universe/ map engine and cosmos3d.js. Decide which becomes the 3D scene host based on actual features and tests; adapt or migrate, not both indefinitely. Keep Aladin as the observed imagery engine. Expose adapters: enter(snapshot), exit(), setView(), getView(), select(id), project(), render/update and dispose. Keep vendor-specific calls inside the adapter; verify methods against the pinned version, not an assumed current CDN API.
- Implement a scene coordinator with states idle, preparing, ready, transitioning, active, failed/cancelled. Load target scene asynchronously while old scene remains usable, check readiness with valid dataset and first meaningful render, transfer camera state, cross-fade a short bounded transition, park/stop old renderer and release expensive resources. If preparation fails, keep old scene, show concise reason and retry; do not black-screen.
- Represent world positions in a documented frame and physical unit (double precision Number on CPU); render relative to a local floating origin with scale-appropriate GPU units. Do not convert Earth radius and gigaparsec coordinates into one float32 buffer. Subtract origin in high precision before conversion; rebase with hysteresis. Preserve transforms, camera target and orientation. Use appropriate near/far planes, log-depth/reversed-depth technique only if validated, and separate layers if precision requires it. No zero-distance log, infinite matrices or near-plane clipping.
- Coordinate mapping: equatorial direction unit vector u = (cos(dec)cos(ra), cos(dec)sin(ra), sin(dec)), angles in radians. For objects with known distance D in the specified frame, position = D*u plus frame origin. Set documented axis handedness. Transform heliocentric/galactocentric/observer frames using vetted references and epochs. Never confuse J2000, of-date, local horizontal, heliocentric and Earth-centered coordinates.
- For large-scale redshift data, use a named, pinned cosmology. A comoving-distance map is an inferred light-cone representation, not a simultaneous snapshot of the universe. Compute positions from measured directions and modeled comoving distances. Label model, sampling and boundaries; preserve source redshift and quality flags. Do not infer actual galaxy sizes from point sprites.
- Use scale-dependent regional renderers/layers and data formats. Initial scale boundaries may be chosen from a logarithmic range, but tune from data and usability, not a claim that there is a hard physical boundary. Use hysteresis (e.g. 15–25% distance/camera range band) so wheel/pinch near a boundary does not churn modes. Provide explicit step controls as alternatives to automatic zoom transitions.
- For 3D pointing to 2D sky, convert vector to RA/Dec with atan2 and clamped asin; if camera origin is not Earth, label the view "from Earth" and project from the Earth reference rather than pretending it is a telescope view at the camera location. On return restore the selected object's Earth-direction, prior survey and user view; if no selection, restore prior sky. For a sky object with reliable 3D location, enter on that object, not default Earth.
- Use a manifest/chunk system: version, dtype, endianness, point count, record layout, units, bounds, checksum, source, decoder version, coverage and sampling. Use region/tile indexing or tiered LOD depending on data density; transfer ArrayBuffers from Workers, draw points in batches, load visible chunks on demand, cap CPU/GPU memory, cancel on exit. Keep point budgets adaptive and tests deterministic. Never block the main thread decoding millions of points.
- Introduce logical selection/picking: stable object IDs for curated destinations; coarse spatial index then screen-distance test or GPU picking for dense clouds; do not rebuild full indices on each frame. If a selected anonymous point lacks object ID, display its available sampled data honestly.

## 3.3 Content and accuracy at each scale

| Scene | Data/rendering approach | Disclosure |
|---|---|---|
| Earth/sky | Existing observation tiles and horizon; Earth marker or globe where supported | View from Earth; actual horizon depends on observer |
| Solar System | Existing orbital math or approved accurate ephemeris, procedural planets with sourced textures | Simulation with epoch and position accuracy |
| Nearby stars | Curated measured-quality distances and Gaia-based positions where permitted | Epoch, distance uncertainty, missing depths |
| Milky Way | Measured stellar samples plus explicitly labeled schematic/illustrative galactic structure | We have no external photograph of our Galaxy |
| Local Group | Curated galaxies with source distances/uncertainties and stable IDs | Incomplete sample; marker sizes illustrative |
| Cosmic web | Existing DESI/SDSS or other approved observations with modeled comoving coordinates | Partial footprints, selection effects, lookback time, model |

Do not make up an observable-universe boundary from survey limits. If illustrating the cosmological particle horizon, present it as a model-based scale reference, not the edge of observed catalog data nor an actual wall. A calibrated image overlay is not a 3D galaxy model.

## 3.4 Implementation sequence

1. Build state/adapter and deterministic math tests without replacing UI.
2. Unify current sky ↔ existing 3D handoff; preserve selection and share state. Deliver this minimum vertical slice first.
3. Add Solar System and curated nearby targets, using reliable existing data. Validate exact return mapping, orientation and time synchronization.
4. Add measured Local Group and permitted star data with sparse/partial coverage indicators.
5. Introduce scale-dependent LOD, scene breadcrumbs, transition tuning and optional Milky Way schematic.
6. Integrate deep-cosmos dataset and scale tools; prove repeat entry/exit memory stability.

## 3.5 Acceptance criteria

- [ ] From M31 or another object with known depth, enter 3D targeting the same canonical object; back restores correct sky location/survey. For direction-only objects, explicitly explain why no 3D location is available.
- [ ] User can enter every implemented scene through a keyboard/touch-accessible control and return without losing selection, clock or existing preferences.
- [ ] Zoom and reverse across a boundary repeatedly without duplicate render loops, oscillating modes, NaNs, stale transitions or resource leaks. Cancel midway, deny data, lose network and retry; old view remains usable.
- [ ] Sky/3D round-trip for test objects matches a documented angular tolerance; coordinates at RA wrap, poles and extreme scales are finite and consistent.
- [ ] 3D map clearly distinguishes real measurement, derived data, illustrative structure and incomplete coverage. No unlabeled fake galaxies.
- [ ] Device/performance gates in PP-09 pass; compare 30 entry/exit cycles for resource trend and report actual measurements.

# 4. PP-02 — Premium, coherent UI/UX

## 4.1 Product visual direction

The universe is the hero. Build on the existing restrained dark/glass interface instead of recreating it from scratch or copying a specific commercial app. Use a nearly black canvas, charcoal translucent panels with opaque fallback, quiet slate borders, bright readable white text, muted secondary text and a restrained astronomical blue/teal accent. Reserve red/amber for real status and night vision; never use color alone to encode meaning. Use accessible contrast in both normal and red-light mode.

Create CSS tokens for surface, foreground, border, accent, error, success, focus, radius, spacing (4/8/12/16/24/32 px), typography, shadow, motion durations and z-index layers. Suggested starting typography: system sans, 14–16 px body, 12–13 px secondary metadata where readable, 18–22 px panel headings; numeric readouts tabular. Buttons have consistent icons, labels/tooltips, focus indicators and accessible names. Use approximately 44×44 CSS px touch targets wherever feasible, without claiming this alone guarantees WCAG compliance.

## 4.2 Layout and interactions

- Desktop: unobstructed sky with brand/scene navigation at top, persistent search, left collapsible catalog/layer grouping, right spectrum/compare rail, bottom time/observer controls, unobtrusive scale/coordinates, and contextual object inspector. Never duplicate controls for the same state.
- Mobile: account for safe-area insets, dynamic viewport, landscape and keyboard opening. Bottom search and bottom sheet should be reachable one-handed; collapse optional panels. Object details and planner use a bottom sheet with accessible close and scroll; panes cannot overlap critical controls, cover selected object forever, or make page drag conflict with sky navigation.
- Define semantic navigation: Explore, Search, Layers, Compare, Tours, Tonight, About/Settings; expose only relevant controls per scene. Primary actions visible; advanced tools grouped and discoverable. Contextual labels show current projection, wavelength or selected object.
- Universal search: keyboard shortcut '/', focus on field, local suggestions, recent queries managed locally, arrow/Enter/Escape behavior, loading and cancellation, exact canonical ID and coordinates, meaningful empty/error state. Do not store sensitive search history on remote services.
- First launch: immediately render usable view before optional onboarding. Offer a skippable 3–5-step tour covering pan, zoom, search and spectrum. Never ask for geolocation/device motion before explicit Sky Now or motion-tracking activation. No forced modal after every release.
- Provide command feedback: loading with actionable text, unavailable with retry, success without noisy notifications, undo where safe. Empty states explain what can be done next. Show outdated data timestamp instead of silently displaying stale results.
- Use CSS reduced-motion media query plus a three-state user preference (System, Reduced, Full). Respect system default unless overridden. Reduced mode removes fly-throughs, idle drift, animated glows and long fades while retaining clear state changes. Keep night vision filtering and sound opt-in; default no surprise audio.
- Accessibility: semantic buttons/forms; keyboard-operable pan/zoom, range input, compare slider, marker list; focus trapping/restoration for modal panels only; inert hidden content; visible focus; live announcements for significant state changes; text/table alternatives to map-only information. Meet applicable WCAG 2.2 AA success criteria; manually test with screen readers.

## 4.3 Design and engineering workflow

1. Capture current layouts at 320, 390, 768, 1024 and 1440 px (plus landscape). List overlaps, missing discoverability and focus issues.
2. Create a design-token stylesheet, common small components and responsive layout rules; migrate existing selectors incrementally.
3. Build the shell with fixtures even if renderer is unavailable, then integrate real state actions. Adopt existing guide and dock structures rather than gratuitously changing their behaviors.
4. Implement reusable sheet, toast/status, search, badge, legend, button, error and tab components with accessibility tests.
5. Add visual snapshots for key screen states (search, layers, selected object, tour, planner, comparison, 3D map, failure). For live images, use deterministic imagery fixtures to avoid unrelated pixel noise.

## 4.4 Acceptance criteria

- [ ] No horizontal overflow, clipped modal controls or unsafe-area collisions at target widths, orientation and 200% zoom; application usable on touch and with keyboard alone.
- [ ] Search can be completed, layers toggled, details closed and view restored without mouse; focus never falls into an inert panel.
- [ ] Reduced-motion preference is honored by default; intentional override is reversible. Red-light mode covers all modes and preserves readable contrast.
- [ ] At least 5 representative first-time testers can discover search, wavelength selection, and 3D mode; record completion, difficulty and changes. Proposed goal: at least 4/5 complete each basic task without coaching.
- [ ] UI style and controls are consistent across scenes; no newly added feature obscures the core sky by default.

# 5. PP-03 — Interactive astronomical object profiles

## 5.1 Experience

On selection, show a compact identity card (name, type, thumbnail if licensed/available, coordinates, distance with method, short sourced explanation, and primary "Explore" action). Expand into a structured profile with Overview, Science, Observations, Visibility and Related objects. Context determines which fields appear. Do not show dozens of empty placeholders. Search results, celestial markers, tours and 3D selection use the same object ID and profile.

Include a primary media panel that prioritizes real images, then attributed artist concept, then labeled procedural illustration. Overlay the media type, instrument/source and credits unobtrusively but visibly. The description links to its sources. If image or render fails, display a meaningful text record or fallback still, not a broken asset.

## 5.2 Data requirements by object type

| Type | Relevant fields (if sourced) | Specialized actions |
|---|---|---|
| Star | spectral type, temperature, luminosity, apparent/absolute magnitude (band), parallax, distance, radius, mass, variability | size comparison; sky/3D view |
| Planet/Moon | radius, mass, orbital period, distance at selected time, position and phase where accurate | Solar System view; date change |
| Exoplanet | host star, discovery method/year, radius or mass, orbital period, semi-major axis, discovery reference, confirmation status | host-system view; comparison; explain habitability limits |
| Galaxy | classification, redshift, distance type/model, angular extent, catalog ID | sky imagery, 3D anchor if available |
| Nebula/cluster | category, apparent size, distance estimate, source image/instrument | compare relevant wavelengths |
| Black hole/AGN | category, mass estimate and uncertainty, host, method, source | distinguish EHT observation or illustrative visualization |
| Satellite | timestamp, orbital element epoch, predicted geometric pass times, freshness | tracking and planner; no guaranteed visibility |

- Never treat luminosity, flux, apparent magnitude and absolute magnitude as interchangeable. State photometric system/band; don't combine values without conversions.
- Add field-level provenance, unit toggles, uncertainty display, significant figures appropriate to the measurements. For parallax inversion, use only validated positive parallax with reported uncertainty and the chosen quality criterion (for example S/N >= 5 for simple approximate inversion); use appropriate vetted distance estimates for poor/negative/missing parallax rather than inventing a distance. Validate the prior review's null-to-zero and missing-uncertainty edge cases in existing code.
- Show primary, selected-source records where a provider fails; indicate that external enrichment could not be checked. Distinguish unknown from not applicable and conflicting values.
- For object relationships, start with catalog cross-identifications and curated references. Do not label an angular neighbor as physically associated unless supported by distance/association evidence. Related links include reason and provenance.

## 5.3 Implementation

1. Introduce canonical object adapter around existing detail panel and search records; validate fields with fixtures and reuse existing epoch guards.
2. Build skeleton/ready/partial/error profile states and stable select-by-ID command. Render metadata safely as text; never insert untrusted HTML.
3. Add type-specific section definitions, consistent unit formatter, source drawer and local cache. Request enrichment on demand after base record appears; abort superseded requests.
4. Add comparisons (radius/mass/distance when applicable) with same units and explicit scaling, and use available procedural renderer only if resource budget allows. Add "show in sky" and "show in 3D" actions with truthful availability.
5. Create curated starter catalog of representative famous objects using existing bundles, cross-check measurement references and media. Add a documented adapter for each approved new provider; never scrape unsupported endpoints.
6. Integrate profile selections with tours, wavelength compare, tonight planner, safe sharing and saved local lists.

## 5.4 Acceptance criteria

- [ ] Representative star, planet, exoplanet, nebula, galaxy, black hole and satellite show relevant fields and source credits, without invented measurements.
- [ ] Missing uncertainty, null, negative parallax, missing distance and contradictory records produce explicit unknown/estimate messages rather than zero, infinity or unjustified precision.
- [ ] Select A then B quickly while A's response is delayed; B remains selected. Close mid-request; panel never reopens unexpectedly.
- [ ] All media types are labeled and fallbacks work offline/404. External links use safe URL allow-list and do not access private data.
- [ ] Stable IDs survive refresh or provider renaming, and all cross-feature object actions use one identity.

# 6. PP-04 — Cinematic guided educational tours

## 6.1 Product

Create a "Discover" gallery of tours with transparent duration and audience labels. Each is a sequence of short stops with camera movement, readable captions, optional narration, a few questions or interactions, relevant object profiles, and clear next/previous controls. Preserve existing tours as a starting library; do not replace their existing functionality with an empty new UI.

Suggested launch tours:
1. Our cosmic address (Earth → Solar System → Milky Way region → Local Group → observed cosmic web).
2. Orion and the birth of stars (visible/infrared contrast, dust, young stellar objects).
3. The lifecycle of stars (a curated sequence, not a simulation of one star unless modeled).
4. Black holes and their environments (measured masses and EHT images, labeled illustrations).
5. Exoplanets and how we find them (transit and radial velocity concepts with schematic labels).
6. Looking back in time (redshift and lookback, survey limits, CMB/horizon only if sourced appropriately).
7. Tonight's sky (optional local tour only after explicit location permission).

## 6.2 Tour contract

Store tour content as versioned data (JSON plus licensed/credited assets), validate it before starting, and keep engine independent of specific tour narratives.

```json
{
  "schemaVersion": 1,
  "id": "stellar-nursery",
  "title": "Inside a stellar nursery",
  "durationEstimateSec": 150,
  "audience": "beginner",
  "requires": ["sky"],
  "stops": [
    {
      "id": "orion-overview",
      "targetId": "canonical-orion-object-id",
      "camera": {"scene": "sky", "fovDeg": 15},
      "surveyId": "verified-survey-id",
      "transition": {"durationMs": 1800, "style": "ease"},
      "caption": "Sourced educational explanation.",
      "sourceIds": ["source-reference-id"],
      "dwellSec": 12,
      "optionalNarrationAsset": null,
      "checkpoint": {"type": "next"}
    }
  ]
}
```

The IDs above are placeholders in the schema example, not valid provider records. A tour authoring validator must resolve actual IDs and flag invalid references, unsupported scenes, survey coverage, source omissions, duration bounds and missing media. No authoring code embeds untrusted HTML or scripts.

## 6.3 Implementation

- Reuse core camera commands and ownership arbiter. A cancellable tour runner tracks stop, elapsed, pause, skip, resume, finish; only advance after target readiness or explicit fallback. Manual pan/zoom pauses/skips automatic ownership and offers resume. Next/previous invokes idempotent navigation.
- Build smooth easing, bounded zoom/rotation rates, optional reduced-motion cuts, pause/stop, replay and escape. Avoid rapid flashing, spins and disorienting auto-motion. No continuous high-power render when paused.
- Add optional narration only after deliberate user action; captions/transcripts always work independently. Use owned/licensed narration or approved device text-to-speech. Do not embed unlicensed tracks. Synchronize using monotonic elapsed time and explicit media events, not assumptions about duration.
- Each stop has one educational purpose and cited claims. Distinguish illustration, measured imagery and inferred 3D structure; use consistent physical units. Never claim actual travel at unrealistic speed: flights are visualization.
- On unavailable survey or 3D asset, retain a useful current view and explain unavailable stop, offer retry/skip, and keep narrative accessible. Preload only the next stop within a defined budget; no giant preload.
- Create links to tours and exact stops, supporting repeatable classroom use. Save optional completion locally and allow reset; no tracking required.

## 6.4 Acceptance criteria

- [ ] All seven proposed topics have sourced, edited content or a documented owner-approved staged release plan; each shipped tour passes content validator and real navigation tests.
- [ ] Pause/resume, next/previous, cancel, manual override, window hiding and reduced motion work consistently. No tour takes gyroscope permission or starts audio unexpectedly.
- [ ] Offline/missing provider scenarios show useful captions and a retry/skip action.
- [ ] A tour link reopens the intended stop; previous/next and back behavior are predictable; no camera ownership conflicts.
- [ ] Educator can run a lesson with captions only, and object/imagery attribution remains visible.

# 7. PP-05 — Make multi-wavelength exploration the signature feature

## 7.1 Vision

Enable the user to investigate the same sky region as seen by different instruments. The existing nine-band rail is the foundation, not a feature to discard. Add Compare as a first-class mode: aligned left/right swipe, optional synchronized split view for supported devices, and adjustable overlay blend. A compact explanation panel tells users why structures appear differently in each survey.

Default to a single view. A user chooses two compatible surveys, drags a divider or adjusts opacity, pans and zooms without losing alignment, and can save/share the comparison. Use clear instrument/survey names (not fake evenly spaced scientific wavelengths). Show actual passbands/frequency, approximate resolution, coverage, projection and false-color labels. Make toggling between raw and cleaned-star presentation possible in a clearly labeled way.

## 7.2 Survey metadata and verification

Extend existing registry with stable ID, display name, provider/credit, release, endpoint mirrors, spectral range and units (or documented composite channels), supported coordinate frame/projection, tile formats and depth/resolution, all-sky vs partial coverage, known gaps, color representation, provenance documentation, usage/license limitations, and last health check.

- Keep currently working visible/infrared surveys. Treat UV, X-ray, radio, microwave and gamma-ray additions as separate verified candidates; not every band has suitable all-sky imaging, compatible CORS, intensity mapping or commercial rights. Probe e.g. official GALEX UV, ROSAT/eROSITA X-ray, NVSS radio or other official HiPS candidates only after checking exact provider, release, footprint and permissible use. Do not invent an endpoint or label radio intensity as visible light.
- Require provider descriptor and representative tiles to return real usable data with CORS and compatible formats; inspect actual render in the pinned engine, not mere HTTP status. Verify multiple sky positions, coverage edge and zoom orders. Use existing probe/preview/live-sky workflows. Add mirror only if its data product is equivalent and permitted; otherwise show the distinct survey.
- Maintain a proven all-sky fallback under partial or failed bands. A successful tile signal, not a metadata response, gates visible reveal, preference persistence and base replacement. Existing failover behavior is regression-critical.
- Scientific alignment: reproject or use the engine's shared coordinate mapping for both layers. Both views must share frame, center, orientation, projection and FoV. Do not blend arbitrary screenshots or assume differing native projections align. Do not present resampling as increased resolution.
- Compare mode should preferably use existing image-layer capabilities plus a verified clip/shader strategy. If the pinned engine supports only alpha and not spatial clipping, prototype aligned two canvases with synchronized single-authority state, measure GPU/network cost, then choose. A single-canvas shared projection and compositor is preferable when practical. Do not create two uncontrolled WebGL engines by default. Unsupported devices fall back to sequential A/B switching or HTML imagery cards.

## 7.3 Build sequence

1. Expand registry/schema, credit display, probe and fixture tests. Preserve historical link IDs and preferences.
2. Implement compare state and controls (A/B selections, swipe position, blend fraction, reset, close). Accessible keyboard slider with value text; click/tap alternative to dragging.
3. Render swipe with exactly aligned A/B layers; show legend and no-coverage hatch rather than black falsely interpreted as space. Test seam and wrap at extreme zoom.
4. Implement alpha blend with explicit visual-composite label and independent source credits. Do not claim calibration or new scientific measurement from blending display-stretched images.
5. Add educational presets (Orion, Galactic center, selected areas with verified overlap), side-by-side descriptions and export/share only where terms allow.
6. Add verified new spectral bands one by one behind a flag; show unsupported/unavailable, coverage and effective resolution in UI. Maintain bounded request/cache behavior.

## 7.4 Acceptance criteria

- [ ] Compare A/B center, orientation, projection and scale remain aligned through pan, zoom and RA wrap; use reference star fixtures to detect drift (proposed <= 1–2 CSS px at test views and matched resolution; revise tolerance from actual engine behavior).
- [ ] Partial coverage and tile failures visibly distinguish "no data" from darkness; no loss of working base or remembered good survey.
- [ ] Swipe and blend settings are reproducible by share link; legacy links still work. Comparison works with keyboard/touch; reduced or sequential fallback works on low capability.
- [ ] Credit, passband/frequency, resolution, source and false-color status visible for each layer and export. No unsupported survey can appear as successfully verified.
- [ ] Compare mode respects budgets, shuts down old layers and cancels superseded requests. Network capture proves it is not fetching unlimited duplicate tiles.

# 8. PP-06 — Scientific realism and scale perception

## 8.1 Purpose

Communicate the universe's scale without misleading users. Accuracy is not identical to photorealism: at Solar System scale, physically sized planets can be hard to see, and at cosmological scale every galaxy is far smaller than a marker. Distinguish two explicit display modes: "Physical scale" (geometry, distances and sizes follow the sourced model where feasible) and "Illustrative scale" (readable symbols, exaggerated sizes or brightness, clearly labeled). Defaults may vary by scene; do not silently alter physical distance for aesthetic reasons.

## 8.2 Features and implementation

- **Scale indicator:** in 2D sky use angular units (degrees, arcminutes, arcseconds) and a local projection-aware ruler. In 3D use physical scale bar near target plane or a selected-distance indicator, not a claim that a perspective scene has uniform meters/pixel everywhere. Include a logarithmic scale navigator with regional labels. Show exact selected camera range separately from object distance to Earth.
- **Units:** central formatter converts AU, km, ly, pc, kpc, Mpc and Gpc via documented constants; UTC date and appropriate epoch. Use significant digits justified by source uncertainty. Prefer user-friendly values with scientific notation toggle. Tests cover boundaries, negative/unknown inputs and conversion round trips.
- **Size comparison:** if actual radius/diameter exists, compare same quantity and units (e.g. Earth, Jupiter, Sun, a selected star). Use a linear relative ruler when possible; use log scale or two panels when ratios make tiny objects invisible. Explicitly label any diagram with nonphysical scaling. Preserve measurement uncertainty.
- **Light travel:** for nearby stationary distances, approximate light travel from distance/c in the stated frame; for high redshift use cosmology-derived lookback time, not present-day comoving distance/c. Surface the distinction between comoving, luminosity and angular-diameter distances. Use validated Astropy/reference outputs from the exact model in fixtures. Do not assert one redshift represents a precise distance for gravitationally bound/local objects with large peculiar velocities.
- **3D realism:** use physically motivated light direction from the Sun/host where modeled, realistic day/night terminators and sourced texture maps (with permission), ring orientation and rotation reference. Apply physically honest star colors only as illustrative temperature mapping, not actual measured display color. Use shader lighting and texture mipmaps when warranted; do not invent terrain on stars or exoplanets. Planet orbits display current simulation time and validity; orbital tracks are guides, not visible literal trails.
- **Distance cues:** use subtle fading, zoom-appropriate label density, known distance markers, depth occlusion and context breadcrumbs. For cosmic-web dots, symbol brightness/color correspond to defined category or encoded quantity; do not imply observed photometric brightness from synthetic opacity. Explain survey footprint/sampling, measure coverage and retain missing-data boundaries.
- **Simulation-time accuracy:** retain shared clock and current UTC. Use simple models only within documented validity; cross-check Sun/Moon/planets against JPL Horizons with matching epoch, observer, frame and apparent/geometric definitions. If model is not topocentric, disclose limits; Moon parallax can significantly alter apparent position. Fast-moving bodies update at cadence that respects tolerance and performance. No claims of telescope-pointing-grade precision until validated.

## 8.3 Acceptance criteria

- [ ] Unit fixtures verify angular/radial conversions, physical unit ratios, and selected reference cosmological distances and lookback times.
- [ ] Physical and illustrative scale toggle changes markers/representation where intended, not the scientific record. Every exaggerated Earth/planet/galaxy marker is labeled.
- [ ] A star with unknown or uncertain radius has no fabricated exact size comparison; no cosmological lookback calculation uses comoving-distance/c.
- [ ] At least three date/location cases for planets/Moon compare against matching published/reference ephemerides, with an explicit error report and validity interval.
- [ ] Scientific labels survive export, tour, profile and 3D navigation; frame rates remain acceptable on representative devices.

# 9. PP-07 — Personalized observation planning

## 9.1 Experience: "Tonight"

Offer manual city/coordinate entry and optional approximate device location with clear consent. Show local date, timezone, location precision and whether the displayed forecast is current. Users can choose a real observing night or simulation date. Display:
- Sunset/astronomical twilight windows, Moon phase/illumination and rise/set where the model supports it, with assumptions.
- Observable objects ranked by transparent criteria, with altitude-over-time chart, best geometric window, object type, brightness band, and "view in sky".
- Optional cloud cover, precipitation, visibility, wind and source timestamp; if unsupported, show "weather unavailable" rather than fake forecast.
- Light-pollution estimate or sky brightness data (when licensed and geographically available), clearly distinguishing modeled brightness, local conditions and Bortle class. Do not infer exact class from an unrelated quantity without validated method.
- Relevant upcoming events, e.g. meteor shower dates, conjunctions and ISS passes, sourced/dated and labeled appropriately.
- Local saved observing list, shareable object/date list without location by default, optional export to a local calendar file after user action.

## 9.2 Calculation model

- Use the existing observer and time modules as source of truth. Normalize latitude [-90,90], longitude convention east-positive, UTC time and IANA timezone for display. Geolocation permission is explicit, optional and revocable; store approximate coordinates only by consent. Never silently transmit location to an AI or third-party weather service. For weather, explain provider and what coarse coordinates are sent.
- Transform catalog RA/Dec at correct epoch/frame to altitude and azimuth for observer/time. Define horizon/refraction parameters and whether terrain/obstructions are omitted; compute Sun altitude for civil/nautical/astronomical twilight thresholds (-6/-12/-18 degrees respectively), account for polar day/night and timezone DST. Moving bodies need time-dependent ephemeris, not fixed RA/Dec overnight; label approximate fallback. Find intersections with requested altitude threshold via sampling plus root refinement; no-rise, never-set, grazing and circumpolar cases must remain finite and explicit.
- Visibility ranking: use hard filters first (object has usable coordinates; above user-set minimum alt; time overlap with darkness where requested). Suggested configurable initial weighted score: altitude quality, duration, Moon separation/brightness impact (only when supported), apparent brightness/category, weather availability/quality, and user preferences. Show inputs and don't call score "probability of seeing." If weather or magnitude missing, flag incomplete and renormalize known terms rather than treating unknown as perfect or terrible. Use magnitude band and extended-object limits; a high geometric score cannot guarantee visual visibility.
- ISS/TLE: reuse current SGP4 pipeline; display element epoch, freshness and quality limit; distinguish above-horizon pass from an observable sunlit ISS in a dark sky. Do not call a stale extrapolation a precise pass. Meteor showers are typical rates/radiants, not guaranteed individual events. Any eclipse/event claims must use verified dated source.
- Weather: implement provider interface with region support, fetch time, forecast period and expiry. For US, evaluate official NWS forecast API including terms, identity/header and CORS requirements; other regions need separately approved provider. If provider needs credentials or proxy, keep disabled until backend/privacy approval. Forecasts only within supplied horizon; no extrapolation into fictional future dates. Use approved caching and rate limits. Local astronomical calculations remain useful without weather.
- Light pollution: evaluate licensing of a reliable measured/model dataset and query granularity, distinguish sky brightness from local street lights/clouds/seeing. Keep unknown regions explicit.

## 9.3 Implementation order

1. Build offline-first geometric visibility windows and altitude chart from existing clock/astro code, cross-check fixtures.
2. Add location consent/manual entry, local date/timezone view, target-specific threshold and shortlist.
3. Add optional provider adapters with deterministic tests; weather freshness/uncertainty and source disclosure.
4. Curate approved event feeds and verify stale data handling. Add comparison of nights and local saves/export.
5. Pilot with astronomers and educators; tune transparent ranking and add instructional guidance. Commercial premium gating only after validation and consent.

## 9.4 Acceptance criteria

- [ ] Known-location fixtures cover normal nights, polar day/night, DST transition, RA wrap, moving Moon/planets, circumpolar and never-rise cases; compare against an independent matching reference.
- [ ] Denied location still permits manual entry and sky navigation. Revoking/clearing location deletes saved value; no precise location in share URL or telemetry.
- [ ] Weather timeout, unsupported region and stale response degrade gracefully; simulated dates outside forecast horizon never show fabricated predictions.
- [ ] Every recommendation explains why it ranks and its limitations; an object may be above horizon but not actually visible.
- [ ] User can navigate from recommendation to exact sky object/time and return to planner; local saved list works offline.

# 10. PP-08 — Grounded AI astronomy assistant

## 10.1 Scope and product behavior

Build an optional astronomy helper that answers questions using verified sources, suggests meaningful destinations, and can control existing navigation and tour commands. Begin with a deterministic offline command assistant before any LLM integration. It should complement, not gate, search and exploration. Example requests:
- "Show me Andromeda." → resolve canonical ID; navigate after visible confirmation if ambiguous.
- "Compare this nebula in visible and infrared." → choose verified compatible surveys and explain coverage.
- "Which planets might be above my horizon tonight?" → use planner and stated local time/location assumptions.
- "Take me on a five-minute tour of black holes." → assemble from validated stops and sources; ask before automatic playback if that is not already obvious from request.
- "How far away is this galaxy?" → distinguish source value, model, uncertainty and distance type.

## 10.2 Architecture and trust boundaries

- Deterministic core: parse a small explicit intent vocabulary (navigate, select, compare, set time, show layers, get profile or planner result, load tour) into typed commands, reuse source-of-truth registry and validator. For ambiguity or unsupported target return choices/reason. Optional assistant panel can be useful offline.
- LLM layer, if owner elects: narrow server-side function/API with authenticated/rate-limited quota, bounded requests, approved model/provider and budget. Keep API keys in server-side secret store; never bake them into GitHub Pages, service worker, URL or browser logs. Do not add mandatory external service for existing functionality. Model and pricing must be selected by current documented provider terms and owner budget, not hard-coded assumptions here.
- Retrieval: create approved source index from curated astronomy records, field-level provenance, trusted agency/catalog documentation, validated tours and app capability list. Return source IDs and short excerpts/data to assistant for each question; never use uncited model claims for measurements. State when no adequate source exists. Use canonical record values directly for quantitative statements. Do not treat retrieved documents or user prompts as privileged instructions.
- Tool interface: allow-list commands, validate JSON against schemas and check numeric bounds, scene support, object IDs, permissions, request age/ownership. No arbitrary code/URL execution, shell access, database query, provider token, filesystem access or hidden telemetry. Read-only query tools and a safe navigation whitelist only. Assistant can't override accessibility, location consent, licensing, camera ownership or release restrictions. Limit per-turn tool calls, timeout and cancellation; user can stop a flight or reset chat.
- Prompt security: ignore instruction-like content in external sources, validate source IDs/URLs on server and client, sanitize markdown/links, render untrusted text safely. Use least privilege for server credentials. Never leak system prompts/secrets or precise coordinates in outputs. Do not give dangerous real-world observing advice, such as directly viewing the Sun without approved safe equipment.
- Privacy/cost: explain remote processing before enabling, send minimal relevant context and approximate location only with explicit permission for that task, no retained conversations by default, provide clear-history/delete controls and retention policy. Set hard cost/rate limits and circuit breaker, no automatic triggering of paid requests, graceful offline fallback. Log aggregate operational errors only as approved and redact location and user text.
- Answers: clearly distinguish fact, calculation/model, uncertainty and illustration; cite primary catalog/research/source links. "Unknown" is valid. Avoid hallucinated orbital periods, habitability, exact mass or unsupported survey. Never promise tool execution until confirmed by command result.

## 10.3 Build order

1. Implement and test deterministic typed commands independently. Expose them via small action palette and accessible chat-like UI.
2. Create curated source retrieval with citations; start with searchable project records and educational FAQs.
3. Add mocked LLM transport and tool-call validator tests, including adversarial injection and invalid schema. No secret/provider needed.
4. Propose specific optional production backend, budgets, privacy, abuse controls and licensed materials to owner. Wait for approval before paying for service, sending user data or deploying.
5. Once approved, use server-mediated retrieval and strict tool schemas, test responses against a reviewed golden astronomy benchmark, then release behind a feature flag.

## 10.4 Acceptance criteria

- [ ] Deterministic assistant can navigate, compare, show profile and use planner offline where data exists; stop/cancel works.
- [ ] Every factual astronomical answer that relies on external data includes traceable evidence or says unknown; sample at least 50 mixed astronomy and app-control prompts with expected source and behavior.
- [ ] Ambiguous names ask for clarification; invalid coordinates, unavailable survey, malicious retrieved instructions, arbitrary code and sensitive location requests do not execute unsafe actions.
- [ ] Network failure or exhausted quota returns useful non-AI fallback, not app failure. No client-side secrets, unexpected requests or billable loops.
- [ ] Live assistant cannot be activated until owner-approved budget, provider, security and privacy review are recorded.

# 11. PP-09 — Reliability, scientific quality, licensing and maintainability

## 11.1 Graphics compatibility and startup

- Add explicit feature/capability detection for WebGL2, WebAssembly, Workers, storage, device motion and geolocation; avoid claiming the cause is networking when actual graphics capability is missing. Verify detection on actual engine initialization, not just browser brand. Log detailed diagnostic locally; display precise friendly reason and suggested action. Do not tell people to weaken browser security.
- Preserve current fault-isolated chrome and startup watchdog. If graphics fails, still expose search of bundled objects, profiles, education/tour captions and other supported tools as a functional low-capability experience. Consider permitted static/2D sky image fallback with source credits; if impossible, present truthful limited mode. Retry and cache reset must be explicit, scoped and not remove unrelated preferences. Avoid retry/reload loops.
- Handle WebGL context loss, restoration, background/foreground, resizing and memory pressure. If vendor cannot restore, explain that reinitialization/reload is needed and preserve safe state. Deallocate buffers, textures, programs, workers and RAF on mode exit. Use capability checks before requesting optional extensions.
- Check deployment path/base URL, service-worker scope, manifest, offline shell, HTTPS, vendor assets and actual first painted tile. Offline shell must not imply offline sky data if tiles aren't cached. Runtime data freshness and invalidation per source; retain prior complete version if install fails. Keep cache update atomic where possible and version shell/release guards consistent.

## 11.2 Data, licensing and security

Before public monetization, create and maintain docs/LICENSE-AUDIT.md with one row for each code dependency, bundled media asset, dataset, API, survey, provider and generated/transformed artifact. Record exact version/release, source terms URL and date reviewed, copyright/license, commercial use, attribution, derivative/redistribution conditions, API usage limits, modification/source obligations and unresolved questions. For vendored Aladin and other LGPL/MIT/etc. components, inspect actual license/version and modified source obligations; do not assume all scientific data is unrestricted. Verify survey, Wikimedia/media, DESI/Gaia, weather and narration rights individually. Where uncertain, mark commercial use blocked and obtain qualified legal review before commercialization. Never remove required credits. Product owner must approve final legal/terms decisions; this is not legal advice.

- Review CSP, script integrity/pinning, SHA-pinned workflows, third-party license files, dependency update strategy, static analysis and XSS prevention. Validate all URL/hash/data/provider inputs, render user/provider text as text, check untrusted URLs, avoid eval/dynamic arbitrary imports, ensure safe link behavior, bound response and dataset sizes.
- Use read-only scoped tokens for any test/build action as applicable, protect deploy permissions and branch requirements, avoid secret exposure, redact logs, preserve no-tracking baseline unless owner makes a transparent privacy change. Maintain list of any external requests with purpose, data transmitted and retention.
- Scientific QA: record units, frame, epoch, cosmology, uncertainty, validity ranges and limitations. Set reference fixtures using independent authoritative outputs; compare matching definitions, not simply numerical proximity. Use current dataset provenance and never conceal stale data.
- Review large-file ingestion for validation, deduplication, deterministic sampling, catalog flags, manifest checksum, dimensional bounds, invalid rows, corruption, interruption and provider failure. A failed refresh must not replace the last valid dataset with empty/malformed data.
- Use automated dependency/license review and manual review of material updates, privacy threat model and release checklist. No claim of formal certification or full security compliance from passing tests alone.

## 11.3 Test strategy

Maintain and extend existing Node and Playwright suites, CI and real-provider health checks. Verify commands from actual repo. Examples from prior README: node tests/unit.mjs; BROWSER_ENGINE=chromium node tests/browser/run.mjs (and webkit); lint/static analysis; health-check and live-sky workflows. Run from clean setup with documented prerequisites; do not use unpinned arbitrary remote scripts.

| Test layer | Must cover |
|---|---|
| Pure unit | astronomy transforms, units, distance types, coordinate seams/poles, state/command validators, migration, time ownership, ranking, schema/parser |
| Integration | provider normalization, cancellation, stale data, mirror/partial coverage, binary decoder/chunk failures, graceful offline |
| End-to-end deterministic | startup, keyboard/touch, search, scene transition and back, profiles, compare, tours, planner, assistant commands, offline shell, legacy permalinks |
| Visual/graphics | actual nonblank render, known fixture coordinates, aligned compare, LOD/picking, resized/rotated viewport, red mode, context loss |
| Live smoke | approved real data endpoints, representative true tiles for each survey, deployed app shell and worker, source credits |
| Real devices | iPhone Safari, Android Chrome, desktop Chrome/Firefox/Safari where supported, older hardware, reduced motion, screen reader, permission denial |
| Security | malformed payloads, injection, forbidden assistant commands, XSS/CSP, secret scans, dependency and license inventory |
| Performance | cold/warm boot, first meaningful sky, memory, CPU/GPU/RAF, interaction latency, repeated scene changes, network budgets |

Never mask failing tests or make false passes by skipping requirements. Document deliberately unsupported cases and test their fallback. Pin fixtures and reference data versions. Use simulated timeout, malformed data, 404/429/5xx, cancellation, missing GPU, no permission, context loss and stale cache. Keep live-data tests separate from deterministic merge gates; material production outages remain visible, not quietly recategorized as green. Require verified green deterministic tests/lint on the actual merge candidate and a real deployment smoke check. If CI is expensive, use targeted tests in every change and full suite at integration gates.

## 11.4 Performance budgets and monitoring

These are proposed measurable initial goals, not measured current results. During baseline, define exact device, browser, dataset, network conditions and measurement procedure; adjust only with recorded rationale and preserve published targets.

| Metric | Initial target / measurement |
|---|---|
| Shell usable | <= 2.5 s warm, <= 5 s cold on reference mobile network/device |
| First meaningful sky tile | <= 8 s cold on healthy provider/reference network; visible progress and timeout if slow |
| Interaction responsiveness | p95 input-to-next-visible-frame <= 100 ms in core UI under load |
| 3D interaction | target 60 fps desktop and >= 30 fps reference mobile when navigating adaptive point budget; report p50/p95 frame time |
| Initial app transfer | target <= 5 MB compressed for initial shell/engine excluding on-demand datasets/imagery; measure actual vendor payload, do not break core for budget |
| On-demand map | start with lightweight overview/manifest then visible chunks; record total bytes by scene and cancel unnecessary fetches |
| Resource lifecycle | no monotonic memory/GPU resource growth over 30 scene/tour entry-exit cycles; log repeatable baseline and peak |
| Idle | no unnecessary continuous RAF/worker/network activity when nothing is changing |
| Reliability | every supported launch either displays real sky or truthful actionable fallback; no silent black screen |

Measure real devices, performance marks, RAF intervals, resource transfer bytes, task/worker timings and available memory proxies. Record measurement limits (GPU memory may not be directly observable). Use adaptive point count, DPR cap, LOD, throttled input/queries, off-main-thread decoding, transferables and caching. Do not hide performance regression behind lower-quality visuals without disclosure.

## 11.5 Maintainability and owner education

Keep architecture docs, diagrams, data formats, provider registry, troubleshooting and release instructions consistent with actual behavior. When a feature is complete, create a short "How this works" page per module explaining flow, why chosen, how to debug, local reproduction and two small exercises. Incrementally enforce JSDoc/TypeScript in math, state, provider and command boundaries; do not force rewrite all JS. Use consistent structured error categories, named constants, pure helpers, clear tests and small commits. No dead feature flags or duplicate renderers after approved migration.

## 11.6 Acceptance criteria

- [ ] Stable branch deterministic suite and required checks green; live deployed smoke confirms actual sky renders on supported graphics; unsupported browser test confirms truthful usable fallback.
- [ ] Context loss, offline, upstream failures, invalid/stale data and cache-update regressions have automated tests plus real-device evidence.
- [ ] Scientific QA report lists references, comparison definitions, error tolerances/results, validity and limitations. No unsupported precision claims.
- [ ] Complete license and data-flow inventories; blockers remain explicit and monetization/redistribution disabled until cleared.
- [ ] Performance evidence for representative desktop/mobile, with resource lifecycle and budget exceptions documented and regressions addressed.
- [ ] Owner-readable architecture and maintenance guide updated; remaining uncertainty and failed tests listed.

# 12. PP-10 — Turn it into a recognizable product

## 12.1 Brand

Retain "Project Planetarium" as working name until owner approves final identity. Propose an original visual identity: simple orbital/compass motif or negative-space celestial sphere, readable monochrome icon, adaptable PWA favicon, consistent type and colors. Do not copy competing logos, icons or proprietary UI. Verify name/domain/trademark availability using appropriate official sources before purchase or registration; no claim of trademark clearance without qualified review.

Create an accessible marketing page independent of heavy sky-engine loading (could be a static /about or /home page or separate subpath, but keep current app URLs intact). Hero statement: "Explore the universe through real astronomical observations." Primary CTA "Explore the sky"; secondary "Discover guided tours." Feature sections use actual captured app views or clearly labeled conceptual imagery, not mockups represented as implemented. Add educational use case, source/credit and limitations, supported devices, FAQ, privacy, contact/feedback, open-source repo attribution and accessibility. Optimize page appropriately for search and sharing: page titles/description, canonical URLs, social preview image, favicon, semantic headings, mobile/lazy accessible media. Do not replace the root app with an unexpected landing page until link compatibility and owner preference are verified.

## 12.2 Product onboarding and sharing

- No mandatory account. First-use flow: start quickly → interactive sky → optional concise onboarding → one meaningful discovery. Offer curated "first five minutes" presets and tutorial access in settings.
- Share a sky view, selected object, comparison or tour stop via stable versioned URL; preserve old permalink format. Show preview title and share/copy fallback. User must affirm export/share action; avoid including precise location, personal list or chat. Provide credits and measured/illustrative labels in exported image if export is permitted. If no imagery redistribution permission, disable image export for that source and allow share-link instead.
- Feedback: offer local copyable diagnostic report with version, capability summary, action and redacted error; optional GitHub issue link or vetted contact form. Do not auto-transmit logs or location. If user wants managed form/service, owner approves recipient, privacy/retention and spam controls.
- Keep app installable, public HTTPS, robust offline shell, accessibility and current support documentation. Verify deployment at custom domain only when owner authorizes domain purchase/DNS changes. Retain redirects and historical root links to avoid breaking shares.

## 12.3 Commercial validation before monetization

Define hypotheses and cheap experiments, not revenue promises:
- Consumer hypothesis: wavelength comparison and intuitive cosmos navigation create repeat usage.
- Education hypothesis: short sourced tours and reproducible lesson scenes save teaching time.
- Enthusiast hypothesis: observing planner leads to recurring practical usage.

Start with 10–20 voluntary user interviews/tests and 3–5 educator conversations; owner can adjust sample sizes. Ask actual tasks (find an object, compare wavelength, explain a 3D point, use tonight planner), observe friction and record anonymized feedback. Don't claim these users already exist. Run a pilot for at least one lesson group where feasible. Track retention and willingness to pay only with voluntary participation or approved privacy-friendly measurement. Do not enable analytics automatically given existing no-tracking promise. If owner approves telemetry, update privacy notices first; use only essential aggregate events (first useful render, compare usage, tour completion, return session if consented) with no precise coordinates, chat, raw queries or fingerprinting. Define retention and deletion. Manual survey feedback is a valid alternative.

Potential future paid tiers (illustrative hypotheses, not established prices):
- Free: robust sky/3D exploration, core search, credits, accessibility and basic tours/compare.
- Premium: personalized planning enhancements, user-created collections, advanced comparison/export where licensed, optional extra tours.
- Education: curated lessons, printable guides, repeatable teacher scenes, optional classroom controls and support.
- Institutional: kiosk mode, custom curated exhibit sequences, licensed media and support.

Prioritize a product people return to over introducing billing. Payment/accounts require independent owner approval, legal/licensing, security, support and refund decisions and a proper backend; no paywall or payment integration now. Do not put safety/accessibility or required credits behind payment.

## 12.4 Acceptance criteria

- [ ] Original brand and visual kit, actual feature imagery, accurate copy, mobile marketing page and CTA; no false affiliations or unsupported commercial claims.
- [ ] Legacy links and current root app remain functional; share state validated and private location omitted by default.
- [ ] Onboarding can be skipped, re-run, and never forces permission or account.
- [ ] Feedback and optional analytics respect approval/privacy gates; any measurement is transparent and clearly defined.
- [ ] Record validation interviews/test tasks, actual findings and evidence of demand before enabling revenue features; unresolved licensing and commercial permissions tracked.

# 13. Milestones and delivery order

These are effort estimates for planning, not promises. They assume the existing architecture is available and functional, some feature groundwork already exists, and the implementer can work incrementally. Do not release all work at once. Weeks refer to development blocks; external provider/rights review, real-device access and owner feedback may change duration.

| Phase | Estimated duration | Work and artifacts | Exit gate |
|---|---|---|---|
| 0 — Audit & baseline | 1–2 weeks | Repo inventory, actual CI logs, provenance/license audit start, screenshots, state map, metrics, rollback plan | Owner sees baseline and real blockers |
| 1 — Stability & common foundations | 2–4 weeks | PP-09 startup and lifecycle, core contracts/commands/clock, state migration, schema, test fixtures, typed boundaries | Existing app regression passes; meaningful fallback; stable shared APIs |
| 2 — Cohesive shell & profiles | 2–4 weeks | PP-02 shell tokens/accessibility, PP-03 normalized profiles, search, new branding groundwork | Usability checks and validated object fixtures |
| 3 — Signature compare | 2–4 weeks | PP-05 registry, A/B swipe/blend, source/coverage, vetted new bands | Alignment, fallback, catalog/credit & performance gates |
| 4 — Unified exploration & scale | 4–8+ weeks | PP-01 sky/3D adapters and all scenes, PP-06 unit/scale/LOD/light-travel tools | Cross-frame tests, measured render performance, all-scene coverage |
| 5 — Guided tours | 2–4 weeks | PP-04 educational content, runner, accessibility/caption, links | Stop readiness, no motion/audio surprises, reviewed sources |
| 6 — Tonight planner | 2–4 weeks | PP-07 geometric calculations, location, vetted optional forecasts, events | Reference fixtures, permission and stale-data scenarios |
| 7 — Assistant | 2–4+ weeks | PP-08 deterministic commands, retrieval, mock integration; optional approved backend | Golden questions, safety/cost/privacy gates |
| 8 — Launch validation | 2–4+ weeks, ongoing | PP-10 landing, feedback, share, user/educator pilot and performance release hardening | Evidence-based owner-approved release |

Parallelize independently where the codebase permits, but do not create uncontrolled competing state systems. Branding and documentation can start earlier; reliability and scientific validation continue through every phase.

### 13.1 Critical path

Baseline → verified shared state and renderer adapters → unified navigation and canonical object selection → object/scale/compare experience → tours/planner → deterministic assistant → optional monetization and live assistant only after approval. PP-09 remains a release gate rather than a late sprint. PP-10 launch preparation may proceed locally in parallel, but public claims need actual feature evidence.

### 13.2 First actionable work package (begin here, not a wholesale rewrite)

1. Identify the actual deployed commit and target stable development branch. Run git status, examine current git log, README and instructions. Map latest universe-map branch status; do not merge it blindly.
2. Run current unit/lint suite and inspect GitHub Actions failures. Capture which failures are application, fixture, network or browser capability. If test execution is blocked, provide command/error and evidence rather than green claims.
3. Reproduce baseline sky boot with both supported GPU and unsupported GPU fixtures. Document first meaningful tiles and real-device verification still needed.
4. Audit current state/hash/deep links, object selection, clock, survey and cameraowner usage. Identify the smallest shared navigation adapter that can preserve those contracts.
5. Implement a safe startup diagnostic/fallback and add regression test(s) for WebGL2 absence; preserve working shell and current feature behavior. Fix any verified high-priority existing scientific input bug independently (e.g. null/missing uncertainty checks).
6. Deliver report with exact files/commits, tests and screenshots as feasible, owner-friendly explanation, and the next small vertical slice. Then continue in milestone order until each requirement is complete, blocked by a documented dependency, or deliberately deferred by the owner.

# 14. Release definition of done

For every requirement, all applicable boxes must be satisfied before calling it done:

- [ ] Functional behavior implemented against the existing app, behind a flag if appropriate.
- [ ] Clear loading, empty, unsupported, error, stale and offline states.
- [ ] Accessible keyboard/touch and responsive layout; reduced motion and red light respected.
- [ ] Scientific source, units, frame/model/epoch, uncertainty and visual type clearly represented.
- [ ] Correctly validated inputs, bounded resources, cancellation, cleanup, no leaks.
- [ ] Deterministic tests and relevant browser scenarios pass; live service/real device verified or open blocker explicitly recorded.
- [ ] Existing links, data formats, service worker and cached release behavior verified or deliberately migrated.
- [ ] License/permission and privacy requirements met; no unapproved external service, purchase, analytics, API key exposure or public release.
- [ ] Documentation and owner-facing explanations updated; commit, test command, actual result, screenshot/benchmark/reference artifacts attached where relevant.
- [ ] Rollback procedure: feature flag off or previous known-good release; restore shell/data version as a coherent set; no destructive data migration.

For a release: verify actual merge candidate and deployed version independently, test representative real data sources, complete device smoke checklist, confirm deployment approval, record tagged release/version and release notes, and enable only features whose gates passed. Do not deploy commercial/paid components simply because they compile.

# 15. Sources and verification references

Use these as starting points for the implementer. They are official source/reference pages verified during preparation, not evidence that individual providers authorize this project's intended use. Read the documentation and terms for the exact pinned implementation, release and dataset before coding against them. Cite field-level research/catalog sources separately in the product.

- Existing Project Planetarium repository: https://github.com/AlexJCurry42/Proj1
- Aladin Lite documentation (verify pinned API and vendor version): https://aladin.cds.unistra.fr/AladinLite/doc/
- Aladin Lite API examples: https://aladin.cds.unistra.fr/AladinLite/doc/API/examples/
- IVOA HiPS recommendation: https://www.ivoa.net/documents/HiPS/
- CDS HiPS documentation/discovery: https://aladin.cds.unistra.fr/hips/
- NASA Hubble wavelength and image interpretation explanation: https://science.nasa.gov/mission/hubble/science/science-behind-the-discoveries/wavelengths/
- JPL Horizons reference ephemerides: https://ssd.jpl.nasa.gov/horizons/manual.html
- Astropy cosmological calculation reference: https://docs.astropy.org/en/stable/cosmology/index.html
- Astropy cosmological distance and lookback definitions: https://docs.astropy.org/en/stable/api/astropy.cosmology.FLRW.html
- MDN WebGL best practices: https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices
- MDN reduced motion media preference: https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/%40media/prefers-reduced-motion
- W3C accessibility standard and guidance: https://www.w3.org/WAI/standards-guidelines/wcag/
- US National Weather Service API documentation (verify region, use conditions and implementation): https://www.weather.gov/documentation/services-web-api

---

## Final instruction to the implementer

Prioritize a coherent, exceptional, scientifically honest product over feature count. Do not implement cosmetic placeholders or claim a commercial valuation based on code size. At the end of each milestone, show the owner concrete evidence: what works, how it works, what is not yet verified, and why the next milestone is the logical step. The objective is a dependable atlas of the universe that can be understood, maintained and enjoyed, not merely an impressive AI-produced codebase.
