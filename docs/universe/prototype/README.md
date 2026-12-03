# Universe map prototype (evidence for ENGINE-DESIGN.md, not product code)

A throwaway WebGL2 page that draws one thing of every kind the v119 map needs, at every scale from the Earth globe (1e7 m) to beyond the edge of the observable universe (1e27 m), and a Playwright driver that measures it.

## What is real and what is synthetic here

| Real | Synthetic stand-in (product gets real data from DATA-DESIGN.md) |
|---|---|
| `data/desi_web.bin` from the repository (3,000,000 DESI DR1 galaxies and quasars), decoded with the repository's own `js/desidata.js` | `data/fill.bin`: 6,636,643-point procedural web in the directions DESI did not measure, radial density matched to DESI (the product's fill is the data side's 2LPT lightcone) |
| `assets/earth_land.png` (the repository's land mask), Earth rotated by sidereal time | `data/localweb.bin`: 400,000-point procedural all-sky web inside 300 Mpc (product: 2MRS/6dFGS/SDSS/DESI BGS) |
| Sun, Moon, planets and their orbits from the repository's `js/planets.js` at 2026-12-03 12:00 UTC | 120,000 stars within 60 pc (8 named ones at real positions), a 300,000-particle Milky Way, a 60,000-particle Andromeda, belts and the Oort cloud |
| Cosmology table (Planck 2018 + radiation) computed in `common.js` | Local Group members and landmarks at approximately real positions (labels only) |

## Run

Requires Node 22 and Playwright with Chromium (`/opt/node22/lib/node_modules/playwright`). The driver serves this folder at `/` and the repository at `/repo/` (set `REPO=` if the worktree moves).

```
node tools/gen-synth.mjs          # once: writes data/fill.bin, data/localweb.bin, data/desi-stats.json (about 30 s)
node run.mjs smoke                # loads, two screenshots
node run.mjs decades              # one phone screenshot + frame time per decade, 1e7..1e27 m -> out/decade-*.png, out/decades.json
node run.mjs precision            # GPU-vs-double projection error via transform feedback -> out/precision.json
node run.mjs zfight               # draw-order independence of opaque bodies + lines, log vs standard depth
SWEEP_N=400 node run.mjs sweep    # continuous zoom, per-frame image change (popping) -> out/sweep.json
node run.mjs web                  # real DESI under each candidate treatment -> out/web-*.png
node run.mjs journey              # fly-to legs (van Wijk-Nuij) -> out/journey-*.png
node run.mjs devices              # tablet 820x1180 and desktop 1440x900 -> out/tablet-*.png, out/desktop-*.png
node tools/sheet.mjs out.png "title" a.png b.png ...   # contact sheets (COLS=, W=)
node tools/sweep-chart.mjs        # out/chart-sweep.png
```

Interactive: serve this folder and the repository the same way (`node run.mjs` does it for tests) and open `/?raf=1`; drag to orbit, wheel to zoom about the cursor. URL parameters: `hdr` (HDR resolution scale), `tone` (0 = v118 linear, 1 = asinh), `slab`, `slabFloor`, `splat` (`auto` or a number), `sel`, `fill=0`, `budget`, `expo`.

## Files

- `common.js` units, cosmology table, distance wording
- `engine.js` camera in double precision, relative-to-eye transforms, exact-lattice vertex path, depth modes, HDR accumulation, measured exposure, transform-feedback probes
- `layers.js` lattice point layers (chunked, prefix LOD, adaptive kernel), float point layers, bodies, lines, the edge shell, the scene
- `main.js` HUD (scale bar, readout, scale rail, labels with collision, "you are here"), controls, fly-to path, measurement API (`window.proto`)
- `run.mjs` the driver; `tools/` generator, contact sheets, chart

Numbers measured here come from SwiftShader (software WebGL on the CPU): use them for correctness and RELATIVE cost only, never as phone frame rates.
