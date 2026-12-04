# Baseline harness

The scripts that produced the Phase 0 baseline (docs/BASELINE.md): the
screenshots, the start-up and responsiveness figures, and the startup cases
with and without WebGL2. They are **measurement tools, not tests**: nothing
here is a merge gate, and nothing here is run by CI. The regression tests for
the same behaviour live in `tests/unit.mjs` and `tests/browser/run.mjs`.

Run them to regenerate the baseline after a change, and compare.

## What you need

- Node 22 and Playwright with Chromium, as for the browser suite:
  `npm i --no-save playwright` then `npx playwright install chromium`
  (the development sandbox has both preinstalled; `PLAYWRIGHT_MODULE` points
  the scripts at another copy).
- A tree to measure: the repository itself, or an older commit exported with
  `git archive <commit> index.html css js data assets manifest.webmanifest | tar -x -C <dir>`.

Every script serves the tree on `127.0.0.1` (`common.mjs`), blocks the
service worker unless it says otherwise, answers **every survey host with the
same synthetic starfield** (deterministic; it looks blocky when zoomed in,
which is the fixture, not the app) and refuses every other outside host, as
if offline. No real survey, SIMBAD or Sesame is contacted. Chromium runs with
SwiftShader software graphics. The figures are therefore a repeatable
regression baseline for this machine, **not** device figures, and must not
be compared with the specification's targets (11.4).

## The scripts

| Script | What it does | Run | Output |
|---|---|---|---|
| `shots.mjs` | Screenshots of ten states (first-launch guide, sky, layers, rail, search suggestions, M31 details, tour midway and arrived, red light, 3-D mode) at six sizes, plus element geometry | `node tools/baseline/shots.mjs <root> <outdir> [320x568,390x844,...]` | `<outdir>/<w>x<h>-<state>.jpg`, `report.json` (rectangles, overlaps, focus) |
| `webgl.mjs` | Four launches: A WebGL2 available; B launch flag `--disable-es3-apis` (does **not** remove WebGL2 in this Chromium); C init script that refuses WebGL2 and deletes `WebGL2RenderingContext`; D no WebGL at all (launch flags). Screenshots at 3, 8 and 25 s, what is on screen, a local search, the console | `node tools/baseline/webgl.mjs <root> <outdir> <label>` | `<label>-<case>-<t>s.jpg`, `<label>-<case>-search.jpg`, `<label>-webgl.json` |
| `perf.mjs` | Five cold starts, a service-worker install and four warm starts, idle animation-frame rate, interaction latency, the 3-D mode, 30 entry/exit cycles; `--universe` adds the map of the universe | `node tools/baseline/perf.mjs <root> <out.json> [--universe]` | one JSON file |
| `uperf.mjs` | The map of the universe alone (`?universe=1`): open time, drag frame times, heap, bytes | `node tools/baseline/uperf.mjs <root> <out.json>` | one JSON file |
| `formreload.mjs` | Defect D1: without WebGL2, does Enter in the search box reload the page? | `node tools/baseline/formreload.mjs <root>` | prints the main frame's navigations (one URL means no reload) |
| `plx.mjs` | Defects D2 and D3: the Distance row the SIMBAD tap path builds for a parallax (fetch replaced, no network) | `PLX=-2.5 PLX_ERR=0.8 node tools/baseline/plx.mjs <root>` | prints the row |

`common.mjs` holds the shared server, starfield and routing.

## The WebGL2 cases

Case C is the one to use for "no WebGL2": it is what the browser suite's
scenario "no WebGL2: …" does (`NO_WEBGL2` in `tests/browser/run.mjs`). Case
B is kept to show that the launch flag is **not** a way to test it here. Case
D removes WebGL 1 as well (the detail panel's renders then remove
themselves). What each case shows today: docs/BASELINE.md section 3 (before
the fix) and docs/how-it-works/startup.md (after); screenshots in
`docs/baseline/webgl/` (`live-*`, `dev-*` before, `phase1-*` after).

## Reproducing the baseline of docs/BASELINE.md

```sh
git archive 47359c0 index.html css js data assets manifest.webmanifest | tar -x -C /tmp/live
node tools/baseline/shots.mjs /tmp/live /tmp/shots-live
node tools/baseline/webgl.mjs /tmp/live /tmp/webgl live
node tools/baseline/perf.mjs /tmp/live /tmp/perf-live.json
```

Each takes one to fifteen minutes on a four-core machine. Expect small run
to run differences in the timings; the screenshots are deterministic apart
from animations caught mid-way.

## Limits

- Chromium only (no WebKit, no Firefox), software graphics, no real network.
- GPU memory is not observable; the heap figure excludes the engine's
  WebAssembly memory.
- Real-device checks (docs/DEVICE-CHECKLIST.md) are not replaced by any of this.
