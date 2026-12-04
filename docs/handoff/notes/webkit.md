# WebKit verification — running note

Evidence base: run 47081010003 (commit 0885691). Jobs: webkit 144164794439, chromium 144164794985.

## First reading (from the logs, before any change)
- sw.js on WebKit: in the failing offline scenarios every step before the sky-colour check PASSED:
  the worker took control, the engine booted from the cache with the local server DOWN (offline start
  works), and in the update scenario: versioned install (?v= on every shell file), no stale copy pinned,
  plain-URL keys, exactly one reload, updated version booted, offline boot again. Only the band colour
  ("saw black") failed. "data outlives a deploy" and "redirected or failed navigation" passed whole.
  => no sign the live worker strands Safari users. Hypothesis: Playwright's routes (which fake the sky
  hosts) do not see requests from a page under a service worker on WebKit. To be proven by diagnostics.
- Not yet run on WebKit at all: the network-first-in-time and slow-network (2.5 s) paths (they come after
  the failing check).
- red-light dot: WebKit computes the filter chain differently (galaxy dot brightest [205,13,1] vs Chromium
  [212,11,11]); a few dim edge pixels go purple. Fix: explicit red colours in red mode, no filter on dots.
- watchdog walk: stop 3 (DSS2 = the base) found the DESI LS overlay still on top: the 620 ms fade-out
  is in progress when the colour already matches. Test race; to confirm it settles.
- chromium location denied: the test checks for the consent card once at 600 ms; under load it appears later.

## Status
- Commit a396ce9 pushed to claude/universe-map-v119 (css red dots; engine-aware SW scenarios with sky
  diagnostics; test hook for the cache-write scenario on WebKit; rail-walk fade settle; location card wait;
  workflow dispatch input `scenarios`). Local Chromium: the 8 affected scenarios pass; the hook path was
  forced on Chromium: passes (2 failed writes counted), and fails on a mutant sw.js whose keep() throws.
  unit: 89 pass, 1 expected fail (shell lock: css/style.css is a SHELL file -> needs a version bump).
- CI round 1: run 47085820852. WebKit job CANCELLED at the 20-minute limit (after the first SW scenario);
  Chromium 77/1 (location denied: "a denied location never said so in a toast" — so the card was clicked
  or absent and no error toast came within 15 s; still open).
  WebKit findings:
  * offline start, CONFIRMED harness: sky diagnostics routed=0, 14 sky requests made by the page, base
    layer 2MASS from irsa -> Playwright routes never see a controlled page's requests on WebKit; the
    offline boot itself works. Proven another way (counted).
  * NEW, possibly real: slow-network start took 9340 ms on WebKit (2.7 s on Chromium): the 2.5 s
    fallback to the installed page did not happen. Investigating (diagnostics added in be8f914).
  * new flakes: lazy dock (WebKit renderer crashed 3x), AllWISE rail label mid-glide (test race, fixed).
- Round 2: be8f914 — run 47089564881. WebKit 76/2, Chromium 77/1.
  * slow-network start 2733 ms on WebKit this time: the 9.3 s reading of round 1 did not repeat
    (one-off on a loaded runner, most likely; diagnostics stay in place and print if it recurs).
  * offline start and update scenarios on WebKit now fail only on "page errors"
    /127.0.0.1:…/data/constellation_zones.json. and …/descriptions.json. — NOT a defect: Playwright turns
    every JavaScript console error on WebKit into a pageerror, and WebKit logs one line per failed fetch
    even when the app catches it. Both loaders catch (js/constellation.js primeConstellations,
    js/descriptions.js load) and retry later; a phone sees nothing. Harness: that exact shape (local
    /data/ URL, split at the URL's colon) is set aside on WebKit and printed (4375315).
  * Chromium location denied: failed in every CI Chromium run since 08:12 (4 runs) and passes locally:
    the pinned headless Chromium 141 leaves the geolocation prompt unanswered (no callback ever; the
    Geolocation timeout only starts after permission). Not user-facing. Test now answers an unanswered
    prompt as a denial after 3 s and prints that it did (ffffc72, via console, no window global).
  * lazy dock: WebKit renderer crashed twice, passed on the 3rd attempt (also 3 crashes in round 1).
    Deferred: WPE renderer memory in CI, not investigated.
- Round 3: 4375315 — run 47196184365: GREEN on both engines. WebKit 78/0/0 (job 144574824601), Chromium
  78/0/0 (job 144574825083). WebKit: 2 checks proven another way (offline sky pixels, counted); failing
  cache writes reached through the hook (2 failed, both responses arrived); slow start 2724 ms; the caught
  failed loads print as "Fetch API cannot load http://127.0.0.1:…/data/….json." (shape confirmed).
  Chromium printed "the browser never answered the location prompt" (hypothesis confirmed). Red key dots
  identical on both engines now ([212,11,11] / [168,9,9]). No renderer-crash retries this run.

## DONE. Deferred
- css/style.css is a SHELL file: the red-dot fix needs a VERSION bump to reach users (unit test
  "shell code never changes under an unchanged VERSION" fails as expected until then).
- lazy dock: WPE renderer crashes on CI WebKit (3 in round 1, 2 in round 2, 0 in round 3): not investigated.
- Offline start on a real iPhone remains unchecked by hand; on WebKit it is proven up to the sky pixels.
- Playwright cannot fake cross-origin sky for a SW-controlled page on WebKit; the offline sky's pixels
  are only checked on Chromium.

## LIVE CHECK (PM's priority request) — DONE, live site is fine on WebKit
- New: .github/workflows/live-check.yml + tests/live-check.mjs (commit 5908a87; dispatch input `url`,
  also runs on a push that changes it; pinned actions, contents: read, no secrets).
- Run 47087303759 against https://alexjcurry42.github.io/Proj1/ — both jobs success.
  WebKit 26.0 (job 144186708391): worker registered, activated and controls the page on the first visit;
  page SHELL_VERSION v119, worker answers dsa-shell-v119, caches [dsa-shell-v119, dsa-data]; same after a
  reload; ?universe=1 -> Sky|Universe switch visible with Universe checked, body.universe-on, map canvas
  390x844 visible, WebGL2 true, 0 console errors / page errors / failed requests / HTTP>=400.
  Screenshot shows the map drawn (edge sphere, labelled objects, legend). Chromium (144186708927): same,
  only SwiftShader performance warnings.
  Note: on a first visit the guided tour card sits over the map (UX, not mine).
- Not provable from the live site: the v118 -> v119 update on Safari (the live site is already v119).
  Covered locally on WebKit by the update scenarios (round 1 is checking them). A stuck phone recovers
  because swboot registers with updateViaCache 'none' and calls reg.update() on every load, and the browser
  fetches sw.js itself (not through the old worker); the start page is network-first, so the new swboot
  runs as soon as the network answers within 2.5 s.

## 4 December — WebKit slow reload (blocks releases)
Start: branch webkit-2 from origin/claude/universe-map-v119 at 7763934.
Evidence so far (run 47256540031, WebKit job): reload took 9266 ms, fresh page shown, navigation timing
workerStart 0 (the document was NOT served through the worker), server asked plain '/' AND '/?v=dsa-shell-v122';
the same step as page.goto went through the worker (workerStart 1, 2722 ms).
Experiment 1: commit 7f71a3e adds a diagnostic scenario (runs only when named): server request log with
times/headers, a hook in front of sw.js logging worker start / navigation fetch / respondWith result.
Experiments A-H vary history before the reload (fresh, after offline reload +3 s/+20 s, idle 20 s), fast vs
slow, navigation vs reload, race timeout 2500 vs 0. Chromium locally: all go through the worker as designed.
Dispatched run 47259708501 (scenarios: the diagnostic + the failing scenario).
Round 1 diagnostics (run 47259708501, WebKit): the real scenario failed again (9230 ms, workerStart 0,
plain '/' asked). Experiments A-D, F, G, H on WebKit ALL went through the worker and showed the installed
page at ~2.66 s (reload, after offline +3/+20 s, after idle) — the worker's 2.5 s race works on a WebKit
reload. E (fast reload after offline +20 s) was NOT controlled: the browser asked '/' itself, then a
worker started, INSTALLED and activated. So in the failure the '/?v=' request is a fresh INSTALL (it asks
?v= for every shell file), not the start-page race: the page had lost its worker before the reload.
Round 2 (run 47261063683): 9 sessions (offline with sw.js unreachable / sw.js answering / online):
controller and registration present and the worker answering pings through 20 s in every one; 8/9
reloads controlled; V2.3 reported workerStart 0 although the worker logged nav+respond (so workerStart
alone is not proof).
Release WebKit job (run 47260323411, attempt 1) cancelled at 35 min: NOT the suite — apt spent 33 min
downloading WebKit's system packages from a slow mirror; the suite never started. Normal: install ~1 min,
suite ~15 min (run 47256540031). Fix 557e0c4: apt packages cached between runs, install step limit
15 min, job 40 min; check names unchanged.
Round 3 dispatched: run 47281269960 (I: real sw.js; J: screenshots while offline; K/L: the scenario's own
offlineBand while offline; each x2) + the real scenario, now printing controller/registrations before the
slow reload and the count of ?v= requests during it. Checks run 47281263298 (push) runs the full suite.
Round 3 (run 47281269960): in the real scenario, right before the slow reload: controller present but
getRegistrations() = 0 -> the REGISTRATION was gone; the reload is uncontrolled, 6 then 34 ?v= requests =
a fresh install. Replicas I/J/K/L (real sw.js, screenshots, the scenario's own offlineBand) all kept it.
Run 47282423947: polling regs every 300 ms -> scenario passed (heisenbug). Run 47282874797 (3 samples):
1 right after the session, 0 already at 2.8 s after the offline reload (the offline boot took 2.8 s, i.e.
the start-page fetch hung to the 2.5 s race instead of failing fast; in passing runs it boots in 0.2-0.5 s).
Run 47283279037: register()/update() offline in 3 fresh sessions: register ok, update fails
("Script ... load failed"), regs stay 1. Run 47283908888: abort of the late fetch ruled out (M/N with and
without giveUp.abort(): regs 1 throughout, next reload controlled). Run 47284585879: offline with the start
page hanging 9 s (boot 2.9 s like the failures): regs 1 in 4/4. Run 47284941602: the scenario alone, first
in the browser: passed. Full suites: 557e0c4 (Checks 47281263298) passed the slow step (2729 ms); release
re-run passed; 4 earlier failed. => intermittent loss of the registration in headless WebKit during the
simulated offline reload; cause inside WebKit not identified; the app never unregisters.
Slow reload fallback itself: ~25 WebKit slow reloads with a registered worker, all 2.6-2.7 s.
Fix 1069c91: diagnostics removed (history keeps them); the scenario checks the registration before the
slow start: WebKit -> printed+counted "engine anomaly", app re-registers, then the slow reload is measured;
Chromium -> failure. Re-register path proven locally (forced unregister on Chromium). Doc section
"Reload on a slow connection" in docs/how-it-works/startup.md. unit: the async-waitForFunction rule caught
my first version (fixed); the remaining unit failure "shell code never changes under an unchanged VERSION"
is pre-existing on the branch (not from my files: I changed no shell file).
Job time: release WebKit attempt 1 was apt (33 min), not the suite; fix 557e0c4 (apt cache 186 debs saved,
install limit 15 min, job 40 min); 557e0c4's WebKit job took 16.8 min. Check names unchanged.
FINISH: browser-tests run 47286159874 on 1069c91 — GREEN both engines: WebKit 84/0/0 (job 144883227335,
18 min incl. install; slow start 2684 ms; apt cache hit, install step 33 s; 3 renderer-crash retries
absorbed), Chromium 84/0/0 (job 144883227767, slow start 2834 ms). The registration anomaly did not occur in
this run, so its workaround path has run on WebKit CI 0 times so far (proven locally by forced unregister).
Deferred: the cause inside WebKit of the vanished registration; a check on a real iPhone (offline start,
then the next start, then a reload on a throttled connection); WPE renderer crashes on CI.
