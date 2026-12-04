# How it works: starting the app

What happens between opening the page and seeing the sky, what the app
checks, what each failure message means, and how to make each case happen on
purpose. (Master specification 11.1 and 11.5; defects D1 and D4 of
docs/ROADMAP-IMPLEMENTATION.md.)

## The order of things

1. **The boot cover** (`js/bootbar.js`, a plain script) paints a loading bar
   before anything else has downloaded. It lifts when the app says it is
   ready and the first sky picture has arrived, or after a ceiling, so it can
   never trap the screen. If the start stops making progress for a long
   time, it offers Reload and "Reset app data & reload" itself.
2. **The chrome** (`js/app.js`, first loop): red light, About, the detail
   panel, the keyboard, the dock's fold button, the time panel, the first-run
   guide and **search**. Each piece is started on its own, so one broken
   piece costs only that piece. Search is here, before the sky, because it
   does not need a sky to find an object and show its details.
3. **The sky engine** (`js/skyengine.js`): the bundled Aladin Lite. It needs
   **WebAssembly** (its core is compiled code) and **WebGL2** (it draws with
   it), and it starts **Web Workers**. The app waits up to 20 seconds for its
   WebAssembly start.
4. **Everything that needs the sky**: the image rail, the watchdog that
   replaces a band that never paints, the layers, tours, Sky Now, tapping
   the sky. Then the sky is handed over in `js/skysession.js`, the one place
   other modules ask for it.

## What it checks, and when

The app does **not** guess from the browser's name. It simply starts the
engine: if it starts, the engine itself has proved that WebGL2, WebAssembly
and Workers work. Only if it fails does `js/capabilities.js` run its probe,
once:

| Capability | How it is checked | Needed for |
|---|---|---|
| WebGL2 | a WebGL2 context on a scratch canvas, released at once | the sky view |
| WebGL 1 | the same, for WebGL 1 | the object renders in the detail panel (they remove themselves without it) |
| WebAssembly | the object exists **and** may compile (the 8-byte empty module) | the sky engine |
| Workers | `Worker` exists | the sky engine; the 3-D mode |
| Storage | a write and a delete in local storage, else session storage | remembering settings (without it the defaults are used; nothing breaks) |

The probe and the engine's error then become a **diagnosis**
(`diagnoseEngineFailure`): which capability is missing, what the person can
do, and whether trying again could help.

## The messages, and what they mean

All of them appear on the startup card below the top bar. Every card also
says what still works, offers **Copy diagnostic report**, and has **Hide**
(it folds to a one-line button that brings it back; reaching for the search
box folds it too). **Try again** appears only where a retry can help, and the
app never reloads by itself.

| Heading | Cause (the `result` line of the report) | Try again? |
|---|---|---|
| The sky view cannot run in this browser | `webgl2-missing`: the browser gave the page no WebGL2 (old device or browser, or graphics acceleration switched off) | no |
| The sky view cannot run in this browser | `webassembly-missing`: no WebAssembly, or it may not compile (some protective modes, such as Lockdown Mode on Apple devices, switch it off). The card does not ask anyone to change protective settings | no |
| The sky view cannot run in this browser | `workers-missing`: no Web Workers | no |
| The sky view could not get the graphics it needs | `graphics-failed`: the browser offers WebGL2 but gave the engine no context (short of graphics memory, many other tabs drawing) | yes |
| The sky engine did not load | `engine-missing`: the engine's file did not arrive complete (interrupted download, update in progress) | yes |
| The sky engine did not finish starting | `engine-stalled`: the WebAssembly start took over 20 seconds | yes |
| The sky engine failed to start | `unknown`: an error the app does not recognise | yes |

Rules the wording keeps (a unit test checks them): a graphics or capability
problem is never blamed on the network; no message asks anyone to weaken the
browser's security; no raw error text is shown.

Two older messages remain, as a red banner in the middle of the screen: "The
sky renderer stopped" (the browser took the graphics context back after the
sky had started; Reload restores it) and "The sky engine failed to start"
with download advice, for a failure **after** the engine started.

## The low-capability mode

When the engine cannot start, `js/limitedmode.js` carries on without it:
the sky session says "unavailable", so nothing waits for it; the controls
that act on the sky alone are put away (view toggle, share, layers, image
rail, zoom, coordinates, Sky Now, gyroscope, time travel); and these keep
working:

- **search** of the bundled catalogues (planets, Sun and Moon, Messier and
  NGC/IC objects, black holes, tour destinations), with suggestions; a name
  the bundled data does not know goes to the name service when it is
  reachable. Enter never reloads the page (it used to: D1);
- **object details** from the bundled data (coordinates, constellation,
  rise and set times if the location is already known, descriptions);
- **About and credits**, red light;
- **"Show me something cool"**: each press tells the next destination's
  caption, and says the view cannot go there.

There is no second renderer and no static sky picture in this mode (a later
slice may add a credited still image).

## The diagnostic report

Plain text: app version, time, page path, the browser's own description,
the result, the five capabilities, and the error with its first stack lines.
It is written to the browser console when the card appears and copied to the
clipboard only when the person presses the button (if the clipboard is not
allowed, the text appears selected, to copy by hand). **It is never sent
anywhere.** With `?debug=1` in the address, console errors also appear in a
pane on the page, for phones without developer tools.

## Reload on a slow connection

The page itself comes from the service worker (`sw.js`, `startPage`): it asks
the network for the start page and waits at most 2.5 seconds; after that it
shows the copy installed with this version. That holds for a reload as well
as for opening the app: on WebKit (Playwright's build, the closest stand-in
for Safari on CI) more than 25 slow reloads in December 2026 showed the
installed page after 2.6 to 2.7 seconds, after offline starts, after idle
time and with the worker's late request aborted or not.

What the browser suite met instead, on WebKit only and only sometimes: during
its simulated offline start (the test server cuts every connection) the
worker's **registration disappeared** while the page stayed controlled, so
the next load went to the network and the worker installed afresh. The app
never unregisters it (only the startup help's "Reset app data & reload"
does), and the app registers its worker on every load, so the cost is one
start without the worker. It could not be made to happen on purpose, and it
is not known whether Safari on a phone ever does it. The scenario reports it
as an engine anomaly (printed and counted in the run's summary), lets the
app register again, and then measures the slow start; on Chromium a missing
registration fails the scenario. The diagnostics that established this are
in the history: commits 7f71a3e to 0a42e52, browser-test runs 47259708501
to 47284941602 (removed again from the suite afterwards).

## Reproducing each case

- **The browser suite** (`tests/browser/run.mjs`): scenarios "no WebGL2: …"
  and "no WebAssembly: …". Run them alone with
  `SCENARIOS='^no (WebGL2|WebAssembly)' BROWSER_ENGINE=chromium node tests/browser/run.mjs`.
  WebGL2 is removed by an init script before any app script runs (the launch
  flag `--disable-es3-apis` does **not** remove it in this Chromium).
- **The unit suite** (`node tests/unit.mjs`): "capabilities: …" runs every
  diagnosis against a fake browser; "sky session: …" the three states.
- **By hand, with screenshots**: `node tools/baseline/webgl.mjs <repo> <outdir> mine`
  (cases A to D; tools/baseline/README.md).
- **In a real browser**: Chrome or Edge with graphics acceleration switched
  off in its settings usually loses WebGL2 (it may fall back to software
  graphics instead: then the sky still starts, which is correct). Firefox:
  `about:config`, `webgl.disabled` = true (a test switch; set it back after).
  Safari with Lockdown Mode on gives the WebAssembly case.

## Files to read

| File | What it holds |
|---|---|
| `js/app.js` | the start order; the `try` around the engine start |
| `js/skyengine.js` | starting the engine; the error codes `engine-missing`, `engine-stalled` |
| `js/capabilities.js` | the probe, the diagnosis, the report (no DOM: unit-tested) |
| `js/limitedmode.js` | carrying on without a sky |
| `js/startup.js` | the boot milestones, the startup card, the older banner |
| `js/skysession.js` | the sky hand-off point and its states: starting, ready, unavailable |
| `js/searchui.js`, `js/search.js` | search, which flies only when there is a sky |
| `js/tours.js` | `initTourCaptions`, the caption-only tour |
| `css/style.css` | `#startup-failure`, `body.sky-unavailable` |

## Two small exercises

1. **Read a report.** Run `node tools/baseline/webgl.mjs <repo> /tmp/w mine`,
   open `/tmp/w/mine-webgl.json`, find case C's console line starting
   "Project Planetarium: startup diagnostic", and say
   from its `capabilities` lines why the result is `webgl2-missing` and not
   `graphics-failed`. (Answer: `webgl2: no`. With `webgl2: yes` and the same
   error, the diagnosis would be `graphics-failed`.)
2. **Add a capability.** Suppose the sky engine one day needs
   `OffscreenCanvas`. Add `offscreenCanvas` to `probeCapabilities` (with the
   fake environment in `tests/unit.mjs` given an on/off switch for it), add a
   kind `offscreen-missing` to `diagnoseEngineFailure` after the WebGL2 check,
   and extend the unit test's table with one row. Run `node tests/unit.mjs`
   and `npm run typecheck`; the wording rules in the test will tell you if the
   new message breaks one.
