# How it works: navigation (the view, the commands, the camera, links)

What "the view" is, how the app changes it, who may move the camera, how
links and the Back button work, and how to check all of it yourself.
(Master specification 2.2; docs/NAVIGATION-AUDIT.md is the audit this was
built from, and the last section lists where the build differs from it.)

## The one state

Everything the app is showing is described by one small record, the
**view state** (`ViewState`, schema 1, in `js/navstate.js`):

| Field | Meaning | Read from (the module that owns it) |
|---|---|---|
| `scene` | `sky`, `cosmic-web` or `universe-map` | who holds the camera (`js/cameraowner.js`) |
| `sky` | where the sky looks: RA, Dec, field of view (degrees), projection (`SIN` globe or `STG` inside) | the sky engine and the view toggle (`js/viewstate.js`) |
| `surveyId` | the image band | the rail (`js/spectrum.js`) |
| `timeUtc` | the app clock in UTC, or empty while it follows real time | the clock (`js/clock.js`) |
| `selection` | the object in the detail panel: name and position (an `id` comes with canonical records later) | the detail panel (`js/detailpanel.js`) |

The record is **never stored**. `getViewState()` asks each owner every time,
so it can never disagree with what is on screen. It holds no observer
location, no animation and no catalogue data. Owners announce changes with
the subscriptions they already had (the engine's zoom and position events,
the clock, the map's `universe:state` event); commands announce theirs.

## The commands

Every change the app makes to the view on someone's behalf is a **command**,
sent to one dispatcher (`dispatch` in `js/commands.js`):

| Command | What it does | Who sends it |
|---|---|---|
| `sky.goto` | fly to a place (RA, Dec, optional field of view) | Sky Now's zenith; inside search and selection; Back and Forward |
| `sky.setProjection` | globe or inside view | Back and Forward |
| `survey.select` | change the image band (optionally as a fade) | tours; Back and Forward |
| `time.set` | set the clock, or back to real time | the time panel's date, time and "Back to now" |
| `time.play` | time-lapse speed; 0 stops | the play button and speed slider |
| `search.run` | coordinates, a name the app knows, or the name service; then fly and open the card | the search box |
| `object.select` | show an object's card (and optionally fly to it) | a picked suggestion, a tap on a catalogue object, the ISS |
| `object.lookup` | look up what was tapped (SIMBAD), then show it | a tap on the sky |
| `object.close` | close the card | the close button, the sheet's swipe, Escape, a tap on empty sky |
| `scene.enter` | open or leave a 3-D view | the dock's Universe switch, the Sky / Universe switch, `?universe=1` |
| `tour.fly` | "Show me something cool": fly, reveal the band, caption | the button |
| `view.apply` | go to a whole view (scene, band, projection, selection, place) through the commands above | Back, Forward, an address pasted into the open tab |

Each command is **checked before anything runs**: numbers must be finite and
in range (Dec within ±90°, field of view 0.02° to 320°, playback 0 to 51 840
times real time, a fade at most 10 s), names have length limits, and bands
and scenes must be on an allow-list. Every command answers with a
**result**:

- `applied`: done.
- `superseded`: something newer came first (a newer search, a tap, your own
  hand on the sky), so this one changed nothing more.
- `unsupported`: not possible here (no sky on this device, a 3-D view is
  open, a mode this version does not have).
- `failed`: refused or did not work, with one sentence a person can read
  (the search box shows it as its message; no raw error text).

**Stale answers.** Commands run in lanes: view, selection, band, time,
scene. Starting a command stops the previous one in its lane (each carries
an `AbortController` signal). So if you search for A, the name service is
slow, and you pick B meanwhile, A's answer arrives to a stopped command and
changes nothing: no flight, no card, no history, no message.

## Who may move the camera

One arbiter, `js/cameraowner.js`, holds the name of whoever drives the
camera. Taking the view stops whoever had it, so two loops never fight:

| Owner | What | Stops when |
|---|---|---|
| `flight` | any flight: search, suggestions, Show me something cool, Sky Now's zenith, Back and Forward | it lands; a drag, pinch, wheel, arrow key or zoom button; another owner takes over |
| `gyro` | Sky Now gyro tracking | a drag (zooming keeps it); another owner |
| `play` | time-lapse playback (its camera is `js/timesky.js`) | stop, Back to now, a date change; another owner |
| `cosmos`, `universe` | the two 3-D views | their exit, Escape; another owner |

Your hands come first: `js/viewstate.js` reports each drag, pinch, wheel,
arrow key and zoom button to the arbiter (`manualInput`), which ends a
flight at once (no late zoom snapping in afterwards, no caption). A flight
started during gyro tracking or playback stops them. In a 3-D view a flight
is refused (`unsupported`): the sky is not there to move.

Two helpers move the camera only when **nobody** holds it: the horizon lock
(it levels the view after you stop) and the time-travel turn (one turn of
the sky when you change the date; it makes a flight stop first, and leaves
gyro tracking alone, which already follows the clock).

## Links and the Back button

**The address** always describes the current view:

`#ra=83.82200&dec=-5.39100&fov=12.000&survey=P%2FGaia%2Fcolor&view=inside&v=1`

It is the format every version has written, plus `v=1` at the end. Reading
a link (`parseLink`):

- every older link opens exactly as before: the same position, zoom, band and
  view; a band that has left the rail (Fermi, NVSS, any unknown id) opens on
  2MASS at the linked place; a missing zoom keeps the default;
- numbers must be plain decimals (no `0x10`, no `12abc`, no `Infinity`);
  RA wraps into 0–360, Dec and the zoom are clamped;
- an address longer than 2 048 characters is not read; unknown keys are
  ignored and never copied;
- a link never carries your location, the clock or the selected object.
  (One caution for sharing: right after Sky Now the view's centre is the
  point straight overhead, so its Dec is your latitude, to about 0.1°.)

**History**: panning and zooming **replace** the current entry (once the
view has rested for 0.4 s), so they never fill the Back button. A
**deliberate navigation** (a search, a picked suggestion, Show me something
cool, Sky Now, entering a 3-D view) **adds** an entry. Back and Forward then
restore that entry's scene, place, zoom, band, projection and selected
object, through `view.apply`. They never change the clock. Leaving a 3-D view
adds no entry. Pasting a link into the address bar of an open tab now takes
effect at once, the same way.

Each history entry keeps the full view state and the card's display record
(`history.state`), checked again when it comes back (`historyTarget`,
`cleanDetail`: plain data only, bounded lengths, a real position).

## Reproducing the tests

- Unit (no browser): `node tests/unit.mjs`. The tests named
  "navigation state: …" cover links (every legacy form, malformed, oversized,
  hostile), round trips, validation and history entries; "commands: …" cover
  each command's checks and results, stale answers and Back/Forward;
  "camera-owner arbiter: …" the arbiter and manual input.
- Type check: `npm run typecheck` (both modules and `js/types/navigation.js`).
- Browser: `SCENARIOS='^navigation:' BROWSER_ENGINE=chromium node tests/browser/run.mjs`
  runs the four scenarios: Back and Forward; a drag stopping a flight; select
  A then B while A is slow; legacy links and a pasted address. The older
  scenarios for links, flights, search, taps and time still pass unchanged
  (`'^link:|^flight:|search|^tap:|catalogue|^time:'`).
- In the browser console of the running app:
  `(await import('./js/commands.js')).dispatch({type: 'sky.goto', payload: {raDeg: 83.82, decDeg: -5.39, fovDeg: 2}})`
  flies to the Orion Nebula and prints its result.

## Files to read

| File | What it holds |
|---|---|
| `js/navstate.js` | the view state, links, history entries, the address |
| `js/commands.js` | the commands, their checks, lanes, results; `flyTo`; Back and Forward |
| `js/types/navigation.js` | the types: ViewState, Command, CommandResult, the ports |
| `js/cameraowner.js` | the arbiter and manual input |
| `js/viewstate.js` | reports manual input; the view toggle; the share button |
| `js/searchui.js`, `js/search.js` | the search box; `resolveQuery` |
| `js/detailpanel.js`, `js/skytap.js` | the card and taps, through the commands |
| `js/tours.js`, `js/timeui.js`, `js/layersdock.js`, `js/mapentry.js` | tours, time, the 3-D entry, as command senders and ports |

## Limits, and where later work plugs in

- Links carry the view and band only. Time, selection and scene could join
  later as new keys (the version key is there for that); the reader already
  ignores them.
- `selection.id` is always empty until canonical object records exist
  (specification 2.3); then `object.select` can take an id.
- The sky to 3-D hand-over (specification 3.2) will read `getViewState()` as
  its snapshot, add a 3-D camera to the state (schema 2), and go through
  `scene.enter`. Today the 3-D views open at their own starting pose.
- Tours as data (specification 6.2) will name a stop by id in `tour.fly`.
- A search still in flight is not aborted on the network when overtaken (the
  existing "Searching…" scenario relies on the old request running its
  course); its answer is simply ignored. Taps are ignored the same way.
- Leaving a 3-D view (by any route) keeps the entry that entering it made,
  now describing the sky, so the next Back changes nothing visible.

## Two small exercises

1. **Read a result.** In the app's console, run
   `(await import('./js/commands.js')).dispatch({type: 'sky.goto', payload: {raDeg: 10, decDeg: 95}})`.
   Which status comes back, and why? (Answer: `failed`, "This command was
   refused: it needs a position…": Dec 95° is not on the sky.) Now dispatch a
   valid `sky.goto`, and drag the sky before it lands: the result is
   `superseded`, "You moved the view yourself…".
2. **Add a key to links.** Suppose links should carry the clock as `t=`.
   In `js/navstate.js`, write it in `encodeLink` only when `state.timeUtc` is
   set, read it in `parseLink` with `checkUtc`, and return it as `timeUtc`
   in the link view; in `historyTarget`, pass it on, and in `view.apply`
   (`js/commands.js`) dispatch `time.set` for it. Extend the unit test
   "a link round-trips…" with a shifted time, and check that a link without
   `t` still parses as before. Run `node tests/unit.mjs` and
   `npm run typecheck`. (This is a product decision for the owner before it
   ships: a shared link would then move the receiver's clock.)

## Where the build differs from the audit's proposal

Checked against the code before building (NAVIGATION-AUDIT.md section 6):

1. **Twelve commands, not nine.** `search.run` (the whole search, so its
   slow answers are ordered with selections), `object.lookup` (taps, and
   the ISS uses `object.select`: they write the panel too) and `view.apply`
   (Back and Forward) were added.
2. **A selection carries the card's display record**, not only an id, name
   and position: the panel needs type, sources, rows and renders to draw the
   same card again on Back.
3. **One more mover:** Sky Now's zenith snapshot used the search flight; it
   is now a `sky.goto` like the rest. The **horizon lock** only rotates the
   view, so it became an assist that acts while nobody holds the view rather
   than an owner. The **time-travel turn** on a date change makes a flight
   yield (it always did, by accident) and leaves gyro tracking alone.
4. **Manual input is the arbiter's**, not a pointerdown that releases
   `flight`: owners declare what they yield to, so a drag stops gyro
   tracking but the zoom buttons do not, as before.
5. **A flight stops gyro tracking and playback** when it starts. Before,
   a search or "Show me something cool" during time-lapse ran beside the
   playback camera; now the time-lapse stops. In a 3-D view a flight is
   refused instead of exiting it.
6. **The scene is not written into links** (a link would otherwise open a
   development-only or soon-removed mode); it lives in the history entry.
   Back never changes the clock.
7. `js/search.js` and `js/suggest.js` are not in the type check yet, so the
   dispatcher does not import them: search resolution is a port the search
   box installs (`resolveQuery`).
