# Photoreal Sun, Earth, Moon, planets and Pluto: rulings and item list (5 December 2026)

## The owner's rulings
- Start now. Real mission maps; unphotographed areas artist-filled and FLAGGED as simulated on the card.
- Tiled and streamed, only what is on screen; first open must not grow. Hosting: THIS repository, capped at
  about 300 MB in all (Earth ~500 m/px; Moon, Mars, Mercury ~1 km/px). Can be raised later.
- Effects, all: Earth clouds, city lights, ocean glint, atmosphere rim, relief; Saturn's rings (real profile,
  mutual shadows), Uranus's rings, flattened poles; haze rims (Venus, Mars, giants); relief (Moon, Mars,
  Mercury, Pluto); living Sun.
- Venus: artist cloud deck by default (flagged) + a "see the surface" switch to Magellan radar (labelled radar).
- Earth's clouds: one real snapshot (date on the card), slowly drifting; the motion flagged simulated.
- Sun: a real SDO disc of one stated date + simulated granulation (flagged) + corona.

## Architecture (decided)
- Format `tiles1` (docs/universe/FORMATS.md section 6): cube-sphere quadtree, 6 faces, equal-angle mapping,
  256 px tiles (254 + 1 px border), `<body>/index.json`, `<body>/<channel>/<L>/<face>/<y>_<x>.jpg`.
  Channels: `color` JPEG; later `aux` PNG (normal RG, height B), `earthx` PNG (lights, water, simulated mask),
  `clouds`; rings = 1-D profile PNG. No GPU texture compression (would need a wasm transcoder).
- LOD on the CPU by screen-space error (2 px phone, 1 px desktop, times governor scale); patches from a shared
  33x33 grid, each with its own local origin. Today's small pictures stay as the far view; tiles start when a
  body is more than ~400 px in radius on screen. Depth-only pass draws the coarse sphere only.
- `bodystream.js`: fetch queue (4 phone / 8 desktop), createImageBitmap, TEXTURE_2D_ARRAY slot pools with LRU,
  parent-tile fallback, capped uploads per frame; lost context drops slots. sw.js: separate capped tile cache.
- GPU budgets (estimates, measure on iPhone): phone <= 36 MB, tablet <= 80 MB, desktop <= 160 MB.
- Atmosphere: transmittance LUT + single-scattering march on a shell (8 steps phone, 16 desktop); parameters
  are "illustrative" unless checked against a source. Rings: annulus in the blended pass, analytic shadows
  both ways. Oblateness: per-body a/c radii. Sun: own layer, limb darkening, corona in the HDR light pass.
- Today: js/universe/bodies.js (BODIES), solarsystem.js (frames only for Earth, Moon), layers/bodies.js,
  shaders/bodies.js, tools/universe/builders/globes.py (pins Blue Marble 2002 8192 px, LROC WAC 27360 px).

## Sources (all "to verify on a runner"; NASA eoimages and svs hosts are unreachable from runners, try Commons)
Earth: Blue Marble Next Generation, Black Marble 2016, cloud mosaic, ETOPO 2022/GEBCO. Moon: LROC WAC, LOLA.
Mercury: MESSENGER MDIS + DEM. Venus: Magellan SAR + altimetry. Mars: Viking MDIM 2.1, MOLA. Jupiter: Cassini
2000 map, Hubble OPAL. Saturn: Cassini ISS map; rings from PDS Ring-Moon Systems occultation profiles.
Uranus, Neptune: Voyager 2 discs, mostly artist-filled (Bjorn Jonsson's maps are not free: avoid). Pluto: New
Horizons mosaic + DEM, far side filled. Sun: SDO HMI continuum.

## Items (one engineer each; every item: unit test, scenario on Chromium AND WebKit, lint, type check)
1. DONE (v136): tiles1 format + bodytiles.py (Earth L3 510 tiles, Moon L4 2046 tiles). Dev run + pictures owed.
2. DONE (v137, verified on a runner). Body frames and shapes: IAU pole, prime meridian, a/b/c radii for all bodies, checked on a runner
   (bodies.js, solarsystem.js, solsys_radii_check.py, new solsys_poles_check.py).
3. DONE (v138). Cube-sphere tile maths, pure JS (js/universe/bodytiles.js: projection, uv windows, parseIndex,
   createTileSelector). Selector treats the body as a sphere: pass the largest radius.
4. Tile stream + GPU cache (new bodystream.js, loader.js, tiers.js, sw.js, shell lock). After 3.
5. Tiled globes in the app: first in-app picture (layers/bodies.js, shaders/bodies.js, geometry.js, scene.js).
6. FIRST VERSION DONE (v139): Saturn's rings (layers/rings.js, shaders/rings.js, builders/rings.py). Open: see
   STATUS 'Next items' 2. Runner: rings.py default product RSS_2005_123_X43_E_TAU_01KM is 'to verify'.
7. Earth lights, water mask, glint. 8. Atmosphere (Earth first). 9. Earth clouds + shadows (after 7, 8).
10. Relief (aux channel; not parallel with 7). 11. Rocky-body maps (Mercury, Mars, Pluto, Venus + switch).
12. Giant-planet maps with fills. 13. Ring shadow on Saturn, Uranus's rings, limb haze. 14. Living Sun (after 2).
15. Phone pass: measure memory, stalls, governor, lost context on WebKit; correct budgets.
16. NEW (owner, 5 Dec): models of each planet's moons. Scope not yet asked: which moons (the large round ones
    have global maps: Galilean four, Titan and Saturn's mid-size moons, Triton, Charon, Uranus's five; Phobos,
    Deimos are irregular), level of detail, orbits at the app clock. Ask before briefing.
Owner on the rings v1 (5 Dec): "far too dark and flat ... much greater detail. Not just flat rings."
Parallel engineers both append to tests/unit.mjs and tests/browser/run.mjs: the manager merges those by hand.
Open from item 1: "never finer than the source" holds on face centre lines only (edges up to sqrt(2) finer).
