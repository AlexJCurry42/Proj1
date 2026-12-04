# Navigation audit (Phase 0, work package step 4)

Status: **built** (December 2026) as `js/navstate.js` and `js/commands.js`;
how it works, and where the build differs from section 6, is in
[how-it-works/navigation.md](how-it-works/navigation.md). The text below is
the audit as written, before the build. Written 4 December 2026
against the development branch `claude/universe-map-v119` at `b2af258`
(the live branch `claude/deep-sky-atlas-81s2ak` at `47359c0` has the same
navigation code, before `js/app.js` was split; where they differ it is said).
The master specification's section 2.2 asks for one serialisable app state, a
command dispatcher and one camera-owner arbiter. This page records how those
jobs are done today, by which modules, and proposes the smallest adapter that
would give the specification's shape without breaking the contracts below.

Everything here was read in the code; the few behaviours that were also run
in a browser are marked **(run)** with the place the evidence is kept
(docs/BASELINE.md).

## 1. The short version, for the owner

Today there is no single "state of the view". Each part keeps its own:

- The **sky** (Aladin Lite) holds where you are looking and how far you are
  zoomed. Nobody else stores that; modules ask the engine.
- The **address bar** is a copy of the sky's view, rewritten 0.4 s after you
  stop moving. It is only ever replaced, never pushed, and the app never
  reads it again after start-up, so Back/Forward and editing the address in
  an open tab do nothing.
- The **app clock** (`js/clock.js`) is the one shared clock. It is already
  what the specification asks for, but it is not in the address.
- The **selected object** is whatever the detail panel last drew. It has no
  identity (no id), only a name and coordinates, and it is not in the address.
- The **image band** lives in the rail (`js/spectrum.js`), is saved as a
  preference and is in the address.
- Each **3-D engine** (`js/cosmos3d.js`, live; `js/universe/`, behind
  `?universe=1`) keeps its own camera and opens at its own fixed starting
  pose. Neither looks at what the sky was showing, and neither writes to the
  address.
- **Who may move the camera** is decided by `js/cameraowner.js`, but only for
  four of the eight things that move it (gyro tracking, time-lapse playback,
  and the two 3-D modes). Search flights, "Show me something cool" flights,
  the horizon lock and the time-travel camera move the sky without asking.

The proposal (section 6) is one small module that reads and writes a single
`ViewState` by calling the code that already exists, plus a dispatcher with
nine commands, each a thin wrapper around a function that already exists.
Nothing is rewritten; the old link format keeps working.

## 2. View state today

### 2.1 Where each piece lives, and who writes it

| Piece of state | Held by | Written by | Read by | Persisted |
|---|---|---|---|---|
| Sky centre and field of view | the engine (Aladin Lite instance) | `js/app.js` / `js/skyengine.js` at boot (`gotoRaDec`, `setFoV` from the link or Sgr A*); `js/search.js` `flyTo` (search and suggestions); `js/tours.js` `flyPath` (own rAF loop); `js/skynow.js` (gyro tracking, Sky Now); `js/timesky.js` (holds the line of sight while the clock moves); `js/horizon.js` `initHorizonLock` (re-levels after a pan); `js/viewstate.js` (zoom buttons, arrow keys, field-of-view floor ease); the engine itself (drag, pinch, wheel) | everybody, by asking the engine (`getRaDec`, `getFov`) | address only (below) |
| Projection, "globe" or "inside" | `js/viewstate.js` (`viewMode`) | the view toggle | engine, `currentViewUrl` | pref `viewmode`; address `view=inside` |
| Image band | the rail (`js/spectrum.js` value) and the engine's layer stack (`js/skylayers.js`) | the rail (drag, keys, tap), tours (`survey` of a destination), the watchdog's rescue (`js/watchdog.js`), boot (`js/bootband.js`) | `nearestSurveyId()` for the address; zoom floors | pref `band` (by survey id, written when a band is shown); address `survey=` |
| App time | `js/clock.js` (offset model, play rate) | the time panel (`js/timeui.js`) | Solar System, horizon, ISS, Sky Now, `js/timesky.js`, the map (`js/universe/mode.js` Sun position) | **not persisted, not in the address** |
| Selected object | the detail panel's DOM (`js/detailpanel.js`), ordered by `detailEpoch` | `js/searchui.js` (submit, suggestion), `js/skytap.js` (tap), close button | nobody else | not persisted, not in the address |
| Object "under the crosshair" | `js/centerid.js` (card and bubble) | computed from the view centre | the card | no |
| Layer switches | `js/dock.js` `savedLayers` | `js/layersdock.js` toggles | each layer module | pref `layers` |
| Red light, animations, sound | `js/ui.js`, `js/motion.js`, `js/sound.js` | their switches | CSS, every animation | `dsa-redlight` (own key), prefs `animations`, sound |
| Who drives the camera | `js/cameraowner.js` (`owner`) | `skynow.js` ('gyro'), `timeui.js` ('play'), `cosmos3d.js` ('cosmos'), `universe/mode.js` ('universe') | the same four | no |
| Cosmic web 3-D camera | `js/cosmos3d.js` module variable `cam = {yaw, pitch, dist}` | its own pointer, wheel and key handlers | its frame loop | no; reset to the starting pose on each entry |
| Map of the universe camera | `js/universe/camera.js` instance in `js/universe/mode.js` (`focus`, `logD`, `yaw`, `pitch`) | `js/universe/input.js`, `showView('whole')` / `showView('earth')`, test hook `universeSetView` | its frame loop | no; `VIEWS.whole` on first entry |
| Map development switch | pref `universe-dev` | `js/mapentry.js` from `?universe=1` / `?universe=0` (query or end of the hash) | `js/mapentry.js`, `js/layersdock.js` | pref |

### 2.2 The address (hash) and deep links

- **Written** only by `js/viewstate.js`: `updateHash` is debounced 400 ms and
  subscribed to every zoom and position event; the share button writes it at
  once. Both use `history.replaceState`. Format:
  `#ra=<deg, 5 dp>&dec=<deg, 5 dp>&fov=<deg, 3 dp>&survey=<url-encoded survey id>[&view=inside]`.
- **Read** once, at start-up: `parseViewHash()` (`js/viewstate.js`) is called
  by `js/app.js` before anything can rewrite the address. It wraps RA into
  [0, 360), clamps Dec to [-90, 90] and the field to [0.02, 320], and returns
  `null` unless RA and Dec are finite numbers. `survey` is passed to
  `bootBand()` (`js/bootband.js`), which refuses bands no longer on the rail
  (Fermi, NVSS, unknown ids open on 2MASS) and puts a linked partial band
  above an all-sky base.
- **Not handled**: there is no `hashchange` or `popstate` listener anywhere in
  `js/` (searched). Back and Forward never move the view, and a link pasted
  into an already open tab does not take effect until a reload.
- **One erase case**: `js/app.js` drops the hash once for old installs that
  carry the `unstick104` flag (`band.dropHash`).
- **Not in the address**: time, selected object, layers, red light, the 3-D
  modes, the map's camera, tours. There is no version field.
- **Privacy note**: after Sky Now the view centre is the zenith, so a shared
  link's Dec is the observer's latitude (to the 0.1 degree rounding
  `js/observer.js` applies). The app does not say so when sharing.

**Link formats that must keep working** (each is a contract):

1. `#ra=…&dec=…&fov=…&survey=…` with or without `&view=inside`, with any of
   the nine current survey ids, any id of a band that has left the rail
   (opens on 2MASS at the linked position), and a missing `fov`.
2. A hash with no `ra`/`dec` (ignored, the sky opens at Sgr A*).
3. `?universe=1` / `?universe=0`, in the query or typed after the hash
   (`universeAskedIn` in `js/mapentry.js`), which also turns the
   development switch on or off for that browser.
4. `?debug=1` (the on-page console, `js/startup.js`).
5. `?v=<shell version>` on shell files, used by the service worker's install
   (not a page link, but the worker depends on it).

Unit evidence: "boot band: saved bands by ID, every historical rail, links,
and removed bands" (tests/unit.mjs). Browser evidence: "link: a first visit
opens exactly the shared view" (tests/browser/run.mjs). There is no test of
a malformed or over-long hash beyond `parseViewHash`'s clamps.

### 2.3 Object selection

- Three writers render the panel: `js/searchui.js` (submit, and a picked
  suggestion: `renderDetailPanel({name, typeLabel, ra, dec})`), `js/skytap.js`
  (a tap: SIMBAD cone search or the tapped source's own record) and nothing
  else. They are kept in order by one shared counter, `detailEpoch` in
  `js/detailpanel.js` (`renderDetailPanel`, `showDetailLoading` and
  `closeDetailPanel` each increment it; an async writer captures it and drops
  its result if it moved). Search has its own `searchSeq` in `js/search.js`;
  taps have `tapSeq` in `js/skytap.js`. This is already the specification's
  "generation token" pattern (2.2, third bullet) for this one panel.
- There is no object identity. A selection is a bag of display fields; the
  same object reached by search, tap, a tour or the crosshair card produces
  different records (`js/suggest.js` catalogue entries, SIMBAD rows, Gaia
  rows, tour destinations from `data/tours.json`). `js/objnames.js` gives one
  spelling of a name; it is not an id.
- Closing the panel moves focus to the sky container (`#aladin-lite-div`),
  not back to the control that opened it **(run: every width, BASELINE.md)**.

### 2.4 The app clock

`js/clock.js` is already the single clock: `appNow()`, `setAppTime(date|null)`,
`setPlaySpeed(mult)`, `onTimeChange(fn)`; offset model, so a scrubbed time
keeps ticking. Every time-dependent module asks it (Solar System, horizon,
ISS, Sky Now, `js/timesky.js`, and the map's Sun position in
`js/universe/mode.js`). Animation timing elsewhere uses `performance.now()` /
rAF timestamps, so astronomical time and animation time are already
separate, as specification 2.2 asks. Gaps: the time is not in the address
or in any saved state; playback ownership is `'play'` in the arbiter
(`js/timeui.js`), but `js/timesky.js` moves the camera on every clock change
without holding it. Unit evidence: "clock: appNow tracks real time until
scrubbed, then holds the offset", "clock: onTimeChange fires on change, not
on no-ops, and unsubscribes cleanly"; browser: "time: playback moves the
Moon; Back to now stops and resets".

### 2.5 The survey rail

`js/spectrum.js` owns the control; `js/skylayers.js` owns the engine's image
layers (preflight, invisible load, reveal on a real tile, mirror failover,
consolidation to one base). Its contract to the rest of the app:
`getValue()`, `nearestSurveyId()`, `commit()`, and the seams
`onSettle`, `onShown`, `onLoadingChange`, `onBandFailed(idx, showing)`,
`onBaseRescued(idx)`. The typedef is `Rail` in `js/types/controllers.js`
(annotated only: `js/spectrum.js` is not in the type check yet). A band is
saved (pref `band`) only once it has actually painted. Tours change band by
calling the rail. The rail's behaviour is the most heavily tested part of
the app (about 30 browser scenarios named "rail:", "watchdog:" and
"spectrum:").

### 2.6 Camera ownership

`js/cameraowner.js` exports `acquireView(name, onEvict)`, `releaseView(name)`,
`viewOwner()`; acquiring evicts the holder (its `onEvict` runs first, with a
re-entrancy guard). Unit evidence: "camera-owner arbiter: mutual exclusion +
eviction chain"; conformance against `ViewOwnership` in
`js/types/conformance.js`.

| Mover | Holds the arbiter? | How it is cancelled today |
|---|---|---|
| Gyro tracking (`js/skynow.js`) | yes, `'gyro'` | evicted, or its own stop |
| Time-lapse playback (`js/timeui.js`) | yes, `'play'` | evicted, or stop |
| Cosmic web 3-D (`js/cosmos3d.js`) | yes, `'cosmos'` | evicted, exit button, Escape |
| Map of the universe (`js/universe/mode.js`) | yes, `'universe'` | evicted, exit, Escape |
| "Show me something cool" flights (`js/tours.js` `flyPath`) | **no** | its own `flightToken`, bumped by a pointerdown on `#sky-wrap` |
| Search and suggestion flights (`js/search.js` `flyTo`) | **no** | the engine's `animateToRaDec` plus a `fovTimer`; a newer flight clears the timer |
| Horizon lock (`js/horizon.js`) | **no** | waits out drags and flings by its own rules |
| Time-travel camera (`js/timesky.js`) | **no** (rides on `'play'` only during playback; a single scrub moves the view with no owner) | none needed for a scrub |

By reading the code (not run): a tour flight started while gyro tracking is
on would run its own rAF loop beside the gyro loop, both calling the engine;
neither evicts the other. The specification's "never run competing camera
loops" (2.2, second bullet) is therefore met for four movers, not eight.

## 3. Where the three engines keep their own state

| | Sky (Aladin Lite, `js/vendor/aladin/`) | Cosmic web 3-D (`js/cosmos3d.js`, live) | Map of the universe (`js/universe/`, `?universe=1`) |
|---|---|---|---|
| Camera | inside the engine; app asks `getRaDec`/`getFov` | `cam {yaw, pitch, dist}` + `vel`, module-level | `createCamera()` in `camera.js`: float64 `focus` (metres, geocentric ICRS), `logD`, `yaw`, `pitch` |
| Frame | ICRS J2000 degrees | Earth-centred, comoving Mpc from the bundled DESI file, north pole up | geocentric ICRS metres, int32 lattices per layer, north celestial pole up |
| Entry pose | link or Sgr A* | fixed (`yaw 0.6, pitch 0.35, dist 4200`) every entry | `VIEWS.whole` first time; keeps its pose while the session lives |
| Reads the sky's view on entry | n/a | no | no (`js/skysession.js` exists for this; the map does not use it yet) |
| Selection | detail panel (no id) | none | markers are labels only; no selection |
| Time | app clock | none | app clock (Sun position) |
| Resources released | engine keeps its context | canvas to 1x1 at exit, GL released after 15 s | canvas to 1x1 at exit, GL released after 15 s (`releaseSession`) |
| Address | the hash | nothing | nothing (only the `?universe` switch) |
| Lost context | reload banner (`js/skyengine.js`) | leaves the mode, releases GL, toast "flip the switch to re-enter" | rebuilds once at a lower tier, else leaves with a toast (`onContextLost`) |
| Capability check | none before `A.aladin()` (see BASELINE.md, WebGL2 section) | `getContext('webgl')` (WebGL 1) | `getContext('webgl2')`, toast "needs WebGL2" |

Both 3-D engines share the sky's chrome rules (`SKY_ONLY` controls made
inert, body classes `cosmos-on`, `universe-on`) and are mutually exclusive
through the arbiter and through `js/mapentry.js` (with the development
switch on, the dock's Universe row opens the map instead of the cosmic web).
The specification (3.2, first bullet) asks for one 3-D host: today the
choice has not been made, and `js/universe/` is the one designed for the
seven-scale journey (docs/universe/JOURNEY.md, ENGINE-DESIGN.md).

## 4. Contracts a change must keep

1. Every link format in 2.2, including removed band ids and `view=inside`.
2. `bootBand()`'s rules: the saved band is an id; never open on a partial band
   from a preference; the base layer is always all-sky; legacy rail positions
   convert once.
3. The address is replaced, not pushed, while panning (no history spam).
4. The rail saves a band only after a real tile painted; failover and rescue
   keep the user's band on screen and on the rail.
5. Detail-panel writers stay ordered by one epoch; a late answer never
   overwrites a newer selection or reopens a closed panel.
6. Acquiring the view evicts the previous owner, whose `onEvict` stops its
   loop; `onEvict` never acquires for a third party.
7. The app clock stays the only source of app time; animation uses the
   monotonic clock.
8. No full-precision location in state or links (`js/observer.js` rounds to
   0.1 degree on entry).
9. The 3-D modes hide and make inert the sky-only controls while open and
   restore them, focus included, on exit.
10. `js/skysession.js` is how lazy modules reach the sky; no `window` globals
    (unit test "test hooks: one module, and the app keeps no window.__
    globals").

## 5. Gaps against specification 2.2

| 2.2 asks for | Today | Gap |
|---|---|---|
| One serialisable `ViewState` | spread over the engine, five modules and prefs | no single read or write; no schema version |
| Typed commands through a dispatcher, results applied / superseded / unsupported / failed | direct calls between modules (tours call `spectrum.setValue()` and their own `flyPath`; search calls `flyTo`); the browser suite drives the app by clicking | no command type, no result type |
| One owner arbiter for manual input, gyro, playback, tour, transitions | arbiter covers 4 of 8 movers | tours, search flights, horizon lock, time camera outside it; manual input does not cancel through it |
| Cancellation everywhere async | `AbortController` in `js/net.js`, `js/skylayers.js`, `js/cosmos3d.js`, `js/universe/data.js`; epochs in the panel, search, taps | already good for the panel and the loaders; not for selection identity |
| Versioned URL, allow-listed ids, bounded, push for deliberate moves, back/forward rehydrate | unversioned hash, clamps, survey checked by `bootBand`, replace only, no rehydrate | version, length bound, push on deliberate navigation, `hashchange`/`popstate` |
| Prefs migration and reset | one codec (`js/prefs.js`), `bootBand` migrations, Reset in the boot help box (`js/bootbar.js` clears every `dsa-` key) | no per-key version; red light uses its own key outside the codec |
| init/start/stop/dispose for features | the 3-D modes release; most sky layers have no dispose | per-feature lifecycle contract |

## 6. Proposal: the smallest shared navigation adapter

Goal: give the specification's `ViewState` and command dispatcher as a thin
layer **over** the modules above, so every existing behaviour and test stays
as it is, and later work (the sky-to-3-D hand-over, tours as data, the
assistant) talks to one place. Two new files, no new dependency, both in the
type check and the service worker's shell list; no behaviour change until a
caller switches to them.

### 6.1 `js/navstate.js`: read and write one ViewState

```
ViewState v1 = {
  schemaVersion: 1,
  scene: 'sky' | 'cosmic-web' | 'universe-map',
  timeUtc: string | null,            // null = following real time
  sky: { raDeg, decDeg, fovDeg, projection: 'SIN' | 'STG' },
  surveyId: string,
  selected: { id?: string, name: string, raDeg: number, decDeg: number } | null,
  layers: Record<string, boolean>,
  redLight: boolean, animations: boolean
}
```

| Function | Wraps (existing code, unchanged) |
|---|---|
| `getViewState()` | `skySession().aladin.getRaDec()/getFov()`; `viewMode` via a new read-only export of `js/viewstate.js`; `spectrum.nearestSurveyId()`; `appNow()`, `isTimeShifted()` from `js/clock.js`; `savedLayers` from `js/dock.js`; `universeState()` (`js/universe/mode.js`) / `cosmosDebug().active` (`js/cosmos3d.js`; a test hook today, so a small public `cosmosActive()` would be cleaner); the detail panel's last record (a new read-only `currentSelection()` export of `js/detailpanel.js`) |
| `encodeLink(state)` | `currentViewUrl()` in `js/viewstate.js` for the legacy fields, plus optional `v=1&t=…&sel=…` (bounded, allow-listed); old readers ignore the new keys |
| `parseLink(hash)` | `parseViewHash()` (kept) plus the new keys, each validated and bounded; unknown keys ignored; returns `null` fields rather than throwing |
| `applyViewState(state, {source})` | goes through the dispatcher (6.2), never around it |
| `onViewStateChange(fn)` | the existing `onZoom`/`onPosition` subscriptions from `js/skysession.js`, `onTimeChange`, the rail's `onShown`, `universe:state` events |

### 6.2 `js/commands.js`: one dispatcher, nine commands

Each command validates its payload (finite numbers, known ids, bounds),
asks the arbiter where it moves the camera, calls the existing function, and
returns `{status: 'applied' | 'superseded' | 'unsupported' | 'failed', reason?}`.

| Command | Payload | Calls today's |
|---|---|---|
| `sky.goto` | `{raDeg, decDeg, fovDeg?, animate?}` | `flyTo()` (`js/search.js`), holding a new arbiter name `'flight'` |
| `sky.setProjection` | `{projection}` | the view toggle's `applyViewMode()` (`js/viewstate.js`, to be exported) |
| `survey.select` | `{surveyId}` | the rail, as tours do it (`spectrum.valueForSurveyId()` then `spectrum.setValue(v, {settle: true})`), result from `onShown`/`onBandFailed` |
| `time.set` | `{timeUtc}` (an ISO string, or null for real time) | `setAppTime()` |
| `time.play` | `{speed}` | `setPlaySpeed()` via `js/timeui.js` so `'play'` ownership is kept |
| `object.select` | `{id? , name, raDeg, decDeg}` | `renderDetailPanel()` + `sky.goto`; epoch rules unchanged |
| `object.close` | `{}` | `closeDetailPanel()` |
| `scene.enter` | `{scene}`: `'sky'`, `'cosmic-web'` or `'universe-map'` | `setCosmicWeb(on)` (`js/cosmos3d.js`), `openUniverseMap(on)` (`js/mapentry.js`) |
| `tour.fly` | `{destinationId}` | `flyPath()` in `js/tours.js` (to be exported), holding `'flight'` |

Arbiter change (small, in `js/cameraowner.js`'s callers only): tours and
search flights acquire `'flight'` and release it when they land or are
cancelled; a pointerdown on the sky releases `'flight'` (today's
`flightToken` bump stays as the inner cancel). Gyro and playback then evict a
flight and vice versa, which closes the gap in 2.6.

Address change (in `js/viewstate.js`): keep `replaceState` for pans; use
`pushState` only for a dispatched deliberate move (`sky.goto` from search or
a tour, `scene.enter`); add one `popstate` listener that calls
`applyViewState(parseLink(location.hash), {source: 'url'})`.

### 6.3 What it deliberately does not do

- It does not move the camera of either 3-D engine from the sky's view: that
  is PP-01's hand-over slice, which would use `getViewState()` as its
  snapshot (`enter(snapshot)` in specification 3.2).
- It does not choose between the two 3-D engines.
- It does not change any preference key, so no migration is needed.

### 6.4 Tests it would need (none written)

Unit: `parseLink` over every format in 2.2 and malformed, huge, NaN and
over-long input; `encodeLink(parseLink(x))` round trips; each command's
validation and its result for a superseded call; arbiter eviction between
`'flight'`, `'gyro'` and `'play'`. Browser: Back after a search returns to
the previous view; a legacy link opens exactly as today (the existing
"link: a first visit opens exactly the shared view" must still pass
unchanged); a tour flight during gyro tracking stops the gyro.

### 6.5 Effort and risk

About two small modules (estimate 250 to 350 lines with types) and five
one-line exports in existing modules. Risk is low because nothing calls the
new layer until a feature is moved onto it; the first caller would be the
search box (one call site, `js/searchui.js`).
