# Phase 1: shared navigation foundation (spec 2.2) — running note

Worktree /home/user/Proj1/.claude/worktrees/agent-a1940d356e3739576, ff to phase1b-base 0121a30.
Baseline before any change: unit 102 pass / 1 fail (shell lock, expected); typecheck clean; eslint clean.

## Audit verified against the code (corrections to NAVIGATION-AUDIT.md 6)
- Movers: the audit lists 8. Also: Sky Now's zenith snapshot uses search's flyTo (a 9th path,
  missed); viewstate's FoV-floor ease and skynow's engage FoV ease are short constraint/owner
  eases, not independent movers. Horizon lock only rotates (never centre/FoV).
- Search flights: the engine's animateToRaDec + a 1.2 s FoV timer; a manual drag during it was
  NOT cancelled (the timer snapped FoV to 0.6 later).
- Search/suggest modules are not in the type check (40 errors) -> commands.js must not import them:
  search resolution becomes a port installed by searchui.
- The existing scenario "search: Searching…" asserts a superseded search runs its course
  (asked === 2), so search uses generation tokens, not abort (spec allows tokens).
- Audit 6.2 `object.select` = render + goto: taps and the ISS write the panel too; and the panel
  needs the full display record, not {id,name,ra,dec}.

## Design (decided before building)
See docs/how-it-works/navigation.md once written. Key points:
- navstate.js DOM-free: ViewState v1 {schemaVersion, scene, timeUtc, sky, surveyId, selection};
  read on demand from owners (engine, rail, view mode, clock, arbiter -> scene, panel record).
- Links: legacy keys unchanged + `v=1`; strict numbers; length bound 2048; survey allow-listed
  (unknown -> 2MASS, as bootBand did); no time/selection/scene/observer in links (later slice).
- History: replace for pans (debounced 400 ms, now with the full state in history.state); push for
  deliberate navigations (search, suggestion, tour, Sky Now zenith, scene entry); popstate ->
  dispatcher `view.apply` (scene, projection, survey, view, selection; never the clock).
- commands.js DOM-free: createDispatcher(deps); lanes view/selection/survey/time/scene, each a
  generation + AbortController; ports installed by owning modules.
- Arbiter: acquireView(name, onEvict(reason), {yields}) + manualInput(kind). Flights hold 'flight'
  and yield to pan+zoom; gyro yields to pan. Horizon lock steers only when nobody owns the view.
  timesky's scrub retarget makes a flight yield and stands down while gyro/3-D hold the view.
  A flight evicts gyro/playback (no two loops) but is refused while a 3-D scene holds the view.

## Status
- A navstate: done, pushed (3e1aea0). Unit 7 tests seen failing (module missing) then passing.
  Browser '^link:|^flight:|rail: walks|boot: lean|watchdog: every boot-band' 5/5.
- B commands + arbiter manualInput: done, pushed (a282afc). 6 command tests + 1 arbiter test seen failing first.
- C movers under arbiter (bcd3b68), D history (4736921), E callers (80fb08c), F scenarios (4076703): committed.
  Bugs found by the runs and fixed before commit:
  * scene port re-checked the dock switch for a superseded entry (cosmic web hung-download scenario) -> only the newest call syncs.
  * Forward restored a stale entry: the landing's address write was pending when Back fired -> a landed flight records its entry at once.
  Browser runs (chromium): search/name search/no WebGL2/tap/catalogue/Gaia/ISS 11/12 then center ID fixed;
  time|cosmic web|universe map|center ID|sound|skip link|flight 20/21 then hung-decoder fixed (2/2);
  ^navigation: 4/4.
- Wide regression (chromium, 57 scenarios: rail, spectrum, watchdog, boot, sky, link, tap, navigation,
  flight, time, location, phone/narrow/touch, red mode, star bloom, grid, lazy dock): 57/57.
- C-F pushed as 184d18b..0b87cd8 (after rebase). G docs pushed e115fdc.
- CI: run 47284932198 (0a42e52, contains A+B): unit only the expected shell-lock failure; chromium suite
  all pass; webkit only the known slow-network reload failure. Run 47288600207 (e115fdc, everything): pending.

## Visible changes (for the report)
Back/Forward work (incl. leaving a 3-D view); pasting a link into an open tab applies it; drag/pinch/wheel/
arrows/zoom buttons end a flight cleanly (no late zoom snap, no caption); a flight stops time-lapse
playback and gyro (before: competing loops); arrow keys end gyro tracking; `&v=1` at the end of the address.

## Deferred
- centre-ID browser scenario calls renderDetailPanel directly (not my scenario) -> kept exported; switch it to
  object.select and un-export.
- Abort overtaken search/tap lookups on the network (needs the "Searching…" scenario's premise changed).
- Latitude notice when sharing a zenith view (visible change; sharing slice).
- Time/selection/scene in links (product decision).
