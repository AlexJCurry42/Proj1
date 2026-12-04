# Map of the universe (v119): the engine contracts, as implemented

Owner of this document: the engine lead. It is the normative description of the interfaces in `js/universe/` that the six build streams work against. Where it differs from ENGINE-DESIGN.md it wins, and section 11 lists every such difference with its reason. DECISIONS.md wins over both. The data side's normative reference is `docs/universe/FORMATS.md` (DATA-DESIGN.md Part A as corrected by the approved contract updates U1 to U7).

Everything here exists in code and is tested: pure logic in `tests/unit.mjs` (17 tests named `universe/...`), WebGL behaviour in `tests/browser/run.mjs` (4 scenarios named `universe map: ...`).

## 0. The rules every engineer follows

1. **The precision rule.** No layer uploads a float world coordinate, ever. A vertex position is either an integer lattice (int16 from data files, int32 for what the engine computes) or a unit mesh local to its own centre. Positions reach the screen only through `LATTICE_CHUNK` / `LOCAL_CHUNK` and `renderer.bindLattice` / `bindLocal`. Per-point attributes (magnitude, colour, component) are not positions and are free. Every new layer type is added to the precision scenario with its real vertex shader, and must hold 0.01 px. A unit test also refuses any float vertex input in `js/universe/` other than `aPos` (a local mesh) and `aAttr` (byte attributes), and any `mat4` uniform.
2. **No hard-coded file names.** `universe/meta.json` is the only path in the code. Every other URL comes from `planFiles`. A unit test scans `js/universe/` for data file names.
3. **Simulated is never drawn or described as measured.** Source 15 gets the simulated look in the one shader that decides colour, before any layer's appearance is consulted; a file is refused unless the file list, its header and every point agree (`verifyDecoded`); "Real data only" plans no simulated file and draws no simulated point; a label can only be made with a status from the closed vocabulary.
4. **No layer-specific handover.** A layer's visibility is a product of the functions in `handover.js`. "If the camera is nearer than X, hide" inside a layer is a defect. A fade narrower than half a decade cannot be constructed.
5. **Every GPU object is made through the renderer** (`program`, `buffer`, `vertexArray`, `texture`) and freed in the layer's `dispose()`. The leak scenario counts them.
6. **Lazy.** Nothing in `js/universe/` may be a static import of the boot graph, and `index.html` does not mention the map until the release is cut. Modules a page can reach must be in `sw.js` SHELL (the existing unit tests enforce it); a module worker is listed by hand.
7. **Stay in your files** (section 10). A change to a contract in this document goes through the lead.
8. Animations stay smooth; the OS reduce-motion setting is not consulted (`motionOK()` from `js/motion.js` is the only switch). No parsecs on screen. Up is the north celestial pole at every scale.

## 1. Frame of reference and units (`units.js`)

One world frame: geocentric ICRS, right-handed, **metres**, float64 on the CPU. +X is RA 0h Dec 0, +Z is the north celestial pole, Earth's centre is the origin.

Exports: `M_PER_KM`, `C_M_PER_S`, `AU_M`, `JULIAN_YEAR_S`, `LY_M`, `PC_M`, `KPC_M`, `MPC_M`, `UNIT_M`, `unitMetres(unit)` (throws on a unit the data contract does not define), `EARTH_RADIUS_M`, `EDGE_RADIUS_M` (14,151.2 Mpc), `AFTERGLOW_RADIUS_M` (13,870.7 Mpc).

The IAU constants are definitions and live in code; `readMeta` refuses a build whose `constants` or edge radii disagree, so the two copies cannot drift.

## 2. Frame state and camera (`camera.js`)

### 2.1 The camera

`createCamera(view = VIEWS.whole)` returns:

| Member | Meaning |
|---|---|
| `view()` | the pose `{ focus: [x, y, z] m, logD, yaw, pitch }`, frozen |
| `set(partialView)` | jump; clamped to the limits |
| `setLimits({ minLogD?, maxLogD?, maxFocusM? })` | the zoom range for what is focused (1.15 radii of a body; 15 kpc for a galaxy) |
| `orbit(dYaw, dPitch)` | turn about the focus, radians |
| `zoomAt(xCss, yCss, factor, viewport)` | zoom by `factor` (new d / old d) about a screen point: the world point under it on the focus plane stays under it. At a zoom limit the focus does not slide |
| `frameState(viewport, { time, sunM })` | the FS for the current pose |

d = 10^logD is the eye-to-focus distance. The eye is `focus + d * (cos p cos y, cos p sin y, sin p)`. Constants: `FOV_SHORT_SIDE_DEG = 40`, `PITCH_LIMIT_RAD` (85 degrees), `NEAR_D = 1e-3`, `BODY_CLEARANCE = 1.15`, `LOG_D_MAX = log10(3 x edge radius)` = 27.117, `LOG_D_MIN_EARTH`, `FOCUS_PRECISION_FLOOR = 1e-10` (section 11, C2).

`VIEWS.whole` (focus Earth, `LOG_D_MAX`: the whole observable universe across the short side of the screen) is the first view of the mode, by owner decision 5. `VIEWS.earth` (focus Earth, 30,000 km) is where the "Earth" control dives to.

Pure helpers: `frameState(view, viewport, at)`, `project(fs, pointM)` (CSS px and depth in d-units, or null inside the near plane: this is the float64 reference the GPU is tested against), `screenRay(fs, x, y)`, `metresPerPx(fs)`, `sizePx(fs, sizeM, w)`.

### 2.2 FS, the frame state (immutable, one per frame)

| Field | Type | Meaning |
|---|---|---|
| `eye`, `focus` | f64[3] | world metres |
| `d`, `logD`, `yaw`, `pitch` | number | |
| `right`, `up`, `forward` | f64[3] | camera axes in the world frame. The design's R has rows right, up, -forward |
| `rot` | number[9] | R as a column-major mat3: the value of `uRot` |
| `fx`, `fy` | number | clip.x = cam.x fx, clip.y = cam.y fy, clip.w = -cam.z |
| `cssW`, `cssH`, `dpr`, `hdrScale` | number | viewport in CSS px; device px per CSS px (capped at 2); light-target px per device px (1 until the HDR target lands) |
| `time` | number | the app clock (`appNow()`), ms |
| `origins` | `{ geocentre, heliocentre, SSB }` | where each data-file origin is in the world frame at `time`. `heliocentre` and `SSB` are both the Sun's geocentric position, always |
| `ts(originM, unitM)` | `{ t: [3], s }` | for a body-local shape: (origin - eye)/d and unit/d |
| `latticeEye(centreM, stepM)` | `{ cell: int32[3], frac: [3], stepOverD }` | for an integer lattice: the eye's lattice cell, its offset from that cell in steps, step/d. Beyond the lattice's int32 range the cell is clamped and `frac` carries the rest |

The FS and its arrays are frozen. A layer never computes these values itself.

### 2.3 Interfaces the navigation stream fills (typedefs in `js/types/map-engine.js`, with every other engine contract)

`Navigator`: `flyTo(view, { instant? }) -> { done: Promise<boolean>, cancel() }`, `step(nowMs) -> boolean` (true while still moving: the loop draws exactly that long), `stop()`.

`AttachInput(canvas, camera, { navigator, viewport, wake, onExplore, onTap?, onDoubleTap? }) -> { detach(), key(event) -> boolean }`. `onExplore` is how input tells the mode the person has started moving the map (an unpinned legend steps aside). Until `input.js` lands, `mode.js` itself handles the keys v118 had (arrows orbit 3 degrees, + and - zoom by 1.5); the lead replaces that block with `input.key` at integration.

## 3. The GLSL chunk and the renderer (`shaders/chunks.js`, `gl.js`)

### 3.1 Chunks

A vertex shader is `VERTEX_HEAD + FRAME_CHUNK + (LATTICE_CHUNK | LOCAL_CHUNK) + main`. `renderer.program` refuses a vertex shader that does not start with `VERTEX_HEAD`.

| Chunk | Uniforms | Functions |
|---|---|---|
| `FRAME_CHUNK` | `mat3 uRot`, `vec2 uProj` (fx, fy), `float uD` (d in metres) | `vec4 projectEye(vec3 eyeSpace)`, `float backgroundFalloff(float w)` (rule H5) |
| `LATTICE_CHUNK` | `ivec3 uEyeCell`, `vec3 uEyeFrac`, `float uStepOverD` | `vec3 latticeDelta(ivec3 q, ivec3 cell)`, `vec3 latticeToEye(ivec3 q)` |
| `LOCAL_CHUNK` | `vec3 uT`, `float uS` | `vec3 localToEye(vec3 p)` |

"Eye space" is the vector from the eye in units of d, along the world axes. `gl_Position = projectEye(latticeToEye(aPoint.xyz))` or `projectEye(localToEye(aPos))`.

- **Lattice attributes are integers**: `in ivec4 aPoint` fed by `vertexAttribIPointer(loc, 4, SHORT | INT, stride, 0)`. One path serves int16 and int32.
- **Exact subtraction**: `latticeDelta` subtracts the eye's cell in two 16-bit halves and recombines in float. The result is exact whenever |q - cell| < 2^24 and otherwise rounded once, relative to itself; it cannot overflow anywhere in the int32 range.
- **Depth**: standard perspective depth on d-unit coordinates, near plane `NEAR_D` (1e-3 d), far plane at infinity: `clip = (x fx, y fy, w - 2 NEAR_D, w)`. Depth function LEQUAL, 24-bit buffer, cleared to 1. Only the opaque pass writes depth.

### 3.2 The renderer

`createRenderer(canvas)` (throws without WebGL2) returns:

| Member | Meaning |
|---|---|
| `gl` | the WebGL2 context |
| `program(vertexSource, fragmentSource, { feedback? })` | `{ handle, uniforms, attributes }` |
| `buffer(target, typedArray, usage?)`, `vertexArray()`, `texture()`, `free(object)` | counted in the ledger |
| `bindFrame(program, fs)` | sets `uRot`, `uProj`, `uD` |
| `bindLattice(program, fs, centreM, stepM)` | sets the lattice uniforms for one buffer; `centreM` is its centre in world metres |
| `bindLocal(program, fs, originM, unitM)` | sets `uT`, `uS` |
| `resize()` / `viewport()` | `{ cssW, cssH, dpr, hdrScale }` |
| `frame(fs, layers, { points })` | prepare, then the passes; returns `{ want, bytes, pointScale, animating }` |
| `live()` | `{ buffers, vertexArrays, textures, programs, bufferBytes }` |
| `release()` | deletes whatever is left and loses the context |

A frame: clear; **opaque** (depth written, no blending); **lines** (depth tested, `SRC_ALPHA, ONE_MINUS_SRC_ALPHA`); **light** (depth tested, `ONE, ONE`: linear light). A layer is told its pass as `{ kind, pxScale, pointScale }`: `pxScale` is target pixels per CSS pixel, `pointScale` the share of its wanted points it may draw.

What the renderer stream adds inside `gl.js` without changing what a layer sees: the half-resolution RGBA16F light target (then `hdrScale` and the light pass's `pxScale` change value), the depth-only prepass into it, measured exposure, the asinh composite with the red-light uniform, and picking. When the composite handles red light, remove `#cosmos-canvas` from the stylesheet's red-light filter rule.

### 3.3 The probe (`probe.js`, a test instrument, not loaded by the app)

`createProbe(renderer)`: `lattice({ view, viewport, points, centreM, stepM, vertexSource?, attribute? })`, `local({ view, viewport, positions, originM, unitM, vertexSource?, attribute? })`, `wobble({ view, viewport, centreM, stepM, bits })`, `dispose()`; and `sampleLattice(fs, { centreM, stepM, bits, count })`. It runs a layer's real vertex shader through the renderer's real uniform path and captures `gl_Position` with transform feedback.

## 4. Layers (`layer.js`, `handover.js`, `layers/`, `scene.js`)

### 4.1 The Layer interface

```
{ id,
  init(renderer),
  prepare(fs, budget) -> { want, bytes, animating? },
  opaque?(fs, pass), lines?(fs, pass), light?(fs, pass),
  labels?(fs) -> LabelRecord[],
  pick?(fs, xCss, yCss) -> object | null,
  dispose(),
  stats() -> { state, resident, drawn, bytes } }
```

- `id`: unique. A layer fed by data files uses the data layer id, so files route to it by `job.layer`.
- `prepare` runs once per frame before any pass. `want` is the points it would draw, `bytes` its GPU bytes, `animating` true while something of its own is still changing (the loop then draws another frame).
- A pass method is present only if the layer takes part in that pass. In `light` a layer draws at most `want x pass.pointScale` points and raises each point's light so the total is unchanged.
- `stats().state`: `empty | loading | ready | unavailable | failed`.
- The six rules a layer keeps are at the top of `layer.js` (they are rules 1 to 5 above, plus: a layer draws nothing for a frame state it was not prepared for, and leaves GL state as it found it apart from bound program, vertex array, buffers and active texture).

`createLayerRegistry(renderer)`: `add(layer)` (checks the contract, calls `init`), `get(id)`, `prepare(fs, budget)` (if the layers together want more than `budget.points`, every layer gets the same `pointScale`), `draw(kind, fs, pass)`, `labels(fs)`, `pick(fs, x, y)`, `stats()`, `dispose()`. A layer that throws is switched off and reported as `failed`; the others continue.

`latticeOf(header) -> { origin, centreM, stepM }` converts a UPC1 header's lattice to metres once, in float64. World centre = `fs.origins[origin] + centreM`.

`scene.js`: `createScene(renderer) -> { layers, dispose }`. The one place layers are put together. The lead adds a stream's layer here at integration; draw order within a pass is the order added.

### 4.2 Handover rules (`handover.js`)

| Rule | Function or constant |
|---|---|
| H1 true size always | a rule; `camera.sizePx` says how large that is |
| H2 marker for a thing under 6 px, gone by 12 | `markerAlpha(thingPx)` |
| H3 children collapse into the parent, 30 to 14 px | `childAlpha(separationPx)` |
| H4 region layers fade by where the eye is | `regionFade({ anchorM, fromLog, toLog, fadeOut? }) -> (fs) => alpha`, on log10(\|eye - anchor\| + d) |
| H5 background falloff beyond 3 d | `backgroundFalloff(w)`; GLSL twin in `FRAME_CHUNK` |
| H6 no fade under half a decade | `MIN_FADE_DECADES`; `regionFade` throws on a narrower one |
| H7 overlaps masked, not drawn twice | a rule (in the data or the shader) |
| size windows (rings, labels, orbits) | `sizeWindowAlpha(px, { inFrom, inTo, outFrom, outTo })` |
| arriving data | `ARRIVAL_FADE_MS = 400`, `arrivalFade(elapsedMs)` |

Also `smoothstep(lo, hi, x)`.

### 4.3 The reference point layer (`layers/points.js`, `shaders/points.js`)

`createPointLayer({ id, fade?, light?, appearance? })` is a Layer plus:

- `addPoints({ points, lattice, simulated, attrs?, attrScales? })`: `points` is an `Int16Array` or `Int32Array` of x, y, z, cls per point; `lattice` comes from `latticeOf(header)`; `simulated` is the file job's flag; `attrs` is `parseUPC`'s map of `Uint8Array(N)` blocks and `attrScales` the header's `attr_scales`.
- `setRealOnly(on)`: while on, simulated sets draw no points.

To feed it from a load session: `session.on('file', ({ job, data }) => layers.get(job.layer).addPoints({ points: data.points, attrs: data.attrs, attrScales: data.header.attr_scales, lattice: latticeOf(data.header), simulated: job.simulated }))`.

It draws straight from the integers (8 bytes a point for the web), fades new data in, and when over budget draws every k-th point of the Morton-ordered file with k times the light. It has no chunk culling, shuffled-prefix LOD, adaptive kernel, slab, environment weights or hollow sprite: those are the renderer stream's, in this file. All tiers of a layer share one lattice (U5), so the renderer stream may replace the per-file buffers with one per-layer buffer.

### 4.4 Per-point attributes and appearance

A `PointAppearance` is `{ attributes: string[], glsl: string }`:

- `attributes`: the names of the `u8` blocks the rule reads, at most four (`MAX_POINT_ATTRIBUTES`). Only a layer that declares attributes gets the extra vertex attribute (`in vec4 aAttr`, normalised bytes, a second buffer of N x count bytes); the galaxy web declares none, so its layout and memory are unchanged. A file lacking a declared block is refused. Blocks the appearance does not name are ignored.
- `glsl` defines `vec3 pointLight(int cls, vec4 value, bvec4 measured, vec3 eyeSpace)`: the linear RGB light of one measured point before fades. `value` holds the attributes in physical units (`min + bin (max - min) / max_bin`, from `attr_scales`; a block without a scale reads as its bin number, which is what the Milky Way's `comp` wants). `measured` is false where the bin equals the scale's `missing`. The point's true distance from the eye is `length(eyeSpace) * uD` metres.

`pointsVertex(appearance)` builds the shader. Position, sprite, rule H5 and the simulated look are fixed in its `main` and are not the appearance's to change. `WEB_APPEARANCE` is the default: colour by kind (`POINT_COLOURS`: galaxy `#fadca8`, red galaxy `#ffb066`, quasar `#5fb4ff`; simulated `#9490b8` at `SIMULATED_LIGHT = 0.4`). The legend's colour key must use `POINT_COLOURS`.

Who writes the appearances in the next phase:

- **Stars** (`abs_g`, `bp_rp`): the **renderer stream**, in a new `js/universe/shaders/stars.js`. Light = 10^(-0.4 (M_G + 5 log10(distance_pc / 10))) under the engine's exposure, colour from BP-RP with a neutral colour where `measured.y` is false. It belongs with exposure because it spans a factor of a million.
- **The Milky Way model** (`comp`): the **near-home stream**, in a new `js/universe/shaders/milkyway.js`: tint by component, with the 100 pc hole around the Sun where the measured stars are drawn (rule H7). A file with `header.schematic: true` belongs to a layer whose labels use status `schematic`.
- **Environment weights** (the web): the renderer stream, inside `WEB_APPEARANCE`. Weights apply **only where `cls & CLS_ENV_CLASSIFIED`** (bit 7) is set; a point without it is unclassified and must not be dimmed as a void (U3, which corrects ENGINE-DESIGN 1.2 item 3).

### 4.5 The reference shell layer (`layers/edge.js`, `shaders/shell.js`, `geometry.js`)

`createEdgeLayer()`: the particle horizon and the afterglow sphere as unit spheres placed with `bindLocal`, limb-brightened, faded in with `regionFade` (H4) from 10^-2.2 to 10^-1 of the radius and blended across the shell crossing over 0.8 to 1.6 radii (the one pop the prototype found). It offers two label records. `unitSphere(lonSegments, latSegments)` is the shared mesh. The near-home stream finishes this layer (the "Before the first galaxies" band, cards).

## 5. The data plan (`data.js`)

### 5.1 meta.json

`META_URL = 'universe/meta.json'`. `readMeta(json)` checks and deep-freezes it; anything it throws on means "this build is absent". It requires `format: 1`, `build`, `base === build + '/'` (relative to meta.json's own URL, U5), `constants` and `cosmology` equal to the engine's, and for each file: unique `id`; a `path` that stays inside the build directory; `layer`; `format` in `upc1 | sbf1 | json | image`; integer `tier`, unique per layer; `fraction` `[lo, hi)` or null; `bytes`; `sha256`; `simulated` true exactly for layer `web_fill`.

### 5.2 planFiles

`planFiles(meta, { metaUrl, tier, realOnly?, layerOrder? }) -> { jobs, fraction, totalBytes }`.

- A layer's tiers are taken as an unbroken run from tier 0 (a missing tier drops everything above it).
- **Equal fraction (A6).** The real web (`WEB_REAL`) and the fill (`WEB_FILL`) stop at the same sampling fraction: the largest tier boundary within the device's limit that both have. With `realOnly` no simulated file is planned and the real web goes to `BUDGETS[tier].realOnlyFraction`. The rule applies only to these two layers and only to numeric fractions.
- **Every other layer** takes its tiers up to `BUDGETS[tier].detailTier`, whether its tiers are uniform samples or by priority (stars: `fraction: null`).
- **Order.** Files under 64 KB (`entry`: labels and records), then the first step of each layer in `layerOrder` (`first`; default: the web, because the first view is the whole universe), then refinements step by step (`refine`). Unlisted layers follow by size.

A `FileJob` (frozen): `{ id, url, format, layer, tier, fraction, bytes, sha256, decodedSha256, count, simulated, unit, origin, creditIds, stage, chain, step }`. `url` is absolute (`new URL(base + path, metaUrl)`) and is the immutable cache key. `chain` and `step` say which jobs are delivered together: the web pair shares chain `web`, and every job of one step is delivered together or not at all.

### 5.3 The simulated guard

`verifyDecoded(job, { header, points })` throws unless the file list, the header (`layer`, `simulated`, `count`) and the source bits of every point agree. Constants: `CLS_KIND_MASK`, `CLS_ENV_SHIFT`, `CLS_ENV_MASK`, `CLS_ENV_CLASSIFIED`, `CLS_SOURCE_SHIFT`, `CLS_SOURCE_MASK`, `SOURCE_SIMULATED` (15), `KIND_RED_GALAXY`, `KIND_QUASAR`. The session calls it for every `upc1` job. It costs a few nanoseconds a point on the main thread; the data stream may move the call into the decode worker, but may not drop it.

### 5.4 The Loader (the data stream implements it) and the session

`Loader`: `load(job, { signal, onProgress(bytesLoaded) }) -> Promise<payload>`. For `upc1` the payload is `parseUPC`'s `{ header, count, points, attrs }`; for `json` the parsed envelope (`items`, U6); it rejects on any failure (network, sha256, decode).

`createLoadSession({ jobs, loader, concurrency = 2 })` returns `{ on(type, fn) -> off, start(), cancel(), state() }`.

| Event | Detail | When |
|---|---|---|
| `progress` | `{ loadedBytes, totalBytes }` | as bytes arrive |
| `file` | `{ job, data }` | a file is ready to draw: every job of its step has loaded and the step before was delivered. The real web and the fill therefore reach each fraction together |
| `layer` | `{ layer, state: loading \| ready \| unavailable, fraction, simulated }` | a layer's state changed |
| `done` | `{ failed: FileJob[] }` | nothing left to load |

A failed file ends its chain at the step below: a lost higher tier keeps the lower fraction, and a failed first step marks the layer `unavailable`. Every other layer continues. `cancel()` aborts and silences the session.

Not built yet, for the data stream: `fetch` with progress, the sha256 checks, `decodeworker.js` and the pool, service-worker caching of `universe/<build>/` (ENGINE-DESIGN 8.4), re-ordering by the camera's scale (call `planFiles` with another `layerOrder`), the adaptive governor.

## 6. Labels (`labels.js`)

`LabelRecord`: `{ id, name, worldPos (f64 m), rank (0 first), kind, status, extentM, parentPos?, minLogD?, maxLogD?, card? }`.

- `LABEL_KINDS`: `home, planet, moon, star, galaxy, cluster, structure, landmark, ring, edge, simulated-region`.
- `LABEL_STATUS` (closed): `established, debated, single-study, model-derived, schematic, simulated`, each with the `suffix` its label takes (" · one study", " · schematic") and its `card` line. The simulated line is the owner's wording: "Simulated: what the standard cosmological model predicts where no survey has looked. Not real galaxies."
- `labelRecord(record)` validates and freezes; layers build every record through it. `labelText(record)` is name plus suffix.
- `PlaceLabels(fs, records, { maxLabels }) -> PlacedLabel[]` (`{ record, x, y, side, alpha }`) is the placement signature the interface stream implements in this file, as a pure function, following ENGINE-DESIGN 6.2. Records come from `LayerRegistry.labels(fs)`; `maxLabels` from the tier.

Credits: a tapped point's `cls` source maps to a key of `meta.credits` (U4); a file job carries `creditIds`.

## 7. Scale and wording (`scale.js`)

| Export | Gives |
|---|---|
| `formatNumber(x, wholeFrom = 100)` | below 1: two significant figures; below `wholeFrom`: one decimal, ".0" dropped; from 1,000: three significant figures, never coarser than the hundred (26,700; 384,400); else whole |
| `distanceText(m)` | the unit ladder: km below 1,000,000 km; million km below 0.1 AU; AU below 3,000 AU; light-years below 1 million; million light-years below 1 billion; billion light-years. A value that rounds up to the next rung reads in that rung |
| `scaleBar(metresPerPx, maxPx = 110)` | `{ px, text }`: the longest bar of 1, 2 or 5 units |
| `lightTimeText(m)` | seconds below 100 s, minutes below 100 min, hours below 48 h, days below a year, then years; clock units are whole from 10 up ("79 minutes") |
| `yearsText(y)` | "168,000 years", "2.5 million years", "10.5 billion years" |
| `createCosmology(distance_table)` | `{ redshiftAt(m), distanceAt(z), lookbackYearsAt(m) }`: linear interpolation of the pipeline's table, clamped at its ends. The browser never integrates cosmology |
| `redshiftText(z, kind)` | "Redshift 0.63 (spectroscopic)"; null unless the redshift was measured and its kind is known |
| `readoutLines({ focusDistanceM, viewAcrossM, eyeDistanceM?, name?, cosmology? })` | the two readout lines for each regime of ENGINE-DESIGN 4.2 |
| `OUTSIDE_VIEW_LINES` | the caption when the eye is beyond the edge |
| `SCALE_RUNGS`, `RAIL_LOG_MIN`, `RAIL_LOG_MAX`, `railFraction(logD)`, `nearestRung(logD)` | the ten rungs of the rail |
| `REFERENCE_RINGS` | `{ radiusM, text }` for the 21 reference rings |
| `readScaleAnchors(meta.scale_anchors)` | `{ id, label, distanceM, text }` |
| `shownForText(date, timeZone?)` | "Planets shown for 4 March 2027 14:00" |

Readout regimes: focus within Earth's radius: "Centred on Earth" / "View X across". Light-time under 1,000 years: "Name · X from Earth" / "Light takes T". Under 30 million light-years: "Its light left Y ago" with Y the distance in light-years (no redshift). Beyond: "X from Earth (now)" / "Its light left Y ago" from the table, or an empty second line until meta.json has loaded.

## 8. Tiers (`tiers.js`)

`TIERS = ['phone', 'tablet', 'desktop']`. `BUDGETS[tier]`: `fraction` (0.10 / 0.20 / 0.40), `realOnlyFraction` (0.10 / 0.20 / 1.0), `detailTier` (0 / 1 / 1), `earthTexturePx` (2048 / 4096 / 4096), `gpuCapBytes` (110 / 220 / 450 MB), `pointsMoving` (1.2 M / 2 M / 4 M), `pointsAtRest` (2.5 M / 5 M / no cap), `kernelCapPx` (6 / 8 / 8), `hdrScale` (0.5 / 0.5 / 0.75), `maxLabels` (12 / 24 / 24).

`initialTier({ coarsePointer, shortSidePx })`: fine pointer is desktop; coarse pointer with a short side under 500 px is phone, otherwise tablet. `detectTier(window)`. `lowerTier(tier)`.

`Governor`: `sample(frameMs)`, `budget({ moving }) -> { points }`. `fixedGovernor(tier)` is the one that does not adapt. `GOVERNOR` holds the adaptive one's thresholds as data (22 ms slow over 1 s: x0.75, floor 300,000; 12 ms fast over 3 s: x1.15 up to the tier's figure). The adaptive governor and persistence of the chosen tier are the data stream's.

## 9. The mode and how the app switches to it (`mode.js`)

### 9.1 The switch contract (for the interface stream)

| Name | Meaning |
|---|---|
| `setUniverseMap(on) -> Promise<boolean>` | enter or leave. Resolves true if the map is in the state asked for; false if it could not be entered (no WebGL2: a toast has said so) |
| `universeState() -> 'off' \| 'on'` | |
| `showView('whole' \| 'earth')` | the opening view, and the dive to Earth. It jumps today and will fly once the navigator lands; the call does not change |
| `document` event `universe:state` (`UNIVERSE_STATE_EVENT`) | `detail: { state: 'on' \| 'off', reason }`, reason one of `request` (asked through `setUniverseMap`), `user` (Escape or "Back to the sky"), `evicted` (another owner took the view), `context-lost` |
| `universeDebug()`, `setReleaseGrace(ms)` | test and measurement hooks |

The first-class control the owner asked for (decision 8) lives in boot-graph code and must not import `js/universe/` statically. It calls `(await import('./universe/mode.js')).setUniverseMap(true)` and keeps itself in step by listening for `universe:state`, which also fires when the map is left from inside. Any number of controls may do this. The first entry opens on `VIEWS.whole`; a later entry in the same session resumes the last view. The "Earth" control calls `showView('earth')`. The dock row behind the development switch is the only entry control today and works exactly this way.

### 9.2 What the mode does

Entering: builds the chrome once; makes the GPU session (canvas, renderer, scene) if there is none; takes the view through `acquireView('universe')`; adds `body.cosmos-on`; makes the sky-only controls inert; folds the dock on a phone; opens the legend unless it was put away this session; subscribes to the app clock for the Sun's position; focuses "Back to the sky"; announces `on`.

Leaving: the reverse, at once; the canvas shrinks to 1 x 1; after 15 s every GPU object is freed, the context released and the canvas removed. A return within the 15 s reuses the session.

Context loss while the map is up: once per page, the map rebuilds itself one tier lower with the toast "Reloaded the map at lower detail."; a second loss, or a loss on the phone tier, returns to the sky with "The map lost its graphics context. Open it again to reload it."

The render loop draws only when the pose, the canvas size or the Sun changed, or a layer reported `animating`; otherwise it sleeps.

### 9.3 Reuse of v118, and the development switch

`mode.js` reuses cosmos3d.js's **DOM ids** (`#cosmos-canvas`, `#cosmos-exit`, `#cosmos-info`, `#cosmos-legend`, `.legend-close`), its **body class** (`cosmos-on`) and the app's shared services (`cameraowner.js`, `dock.js`, `toast.js`, `gestures.js`, `clock.js`, `planets.js`), so the stylesheet applies unchanged: no CSS was added. It imports nothing from `cosmos3d.js`, which is untouched. Because the ids are shared, the two modes never run in one page.

**The development switch.** Opening the app once with `?universe=1` stores the preference `dsa-universe-dev` for that browser; `?universe=0` clears it. While it is set, the dock's Universe row is labelled "Map of the universe" and loads `js/universe/mode.js` instead of `js/cosmos3d.js`. Without it nothing changes for anyone and no byte of `js/universe/` is fetched at boot.

Hooks outside `js/universe/`: `js/layersdock.js` (the switch function, the row's label and import, one event listener: 20 lines) and `sw.js` (13 SHELL entries: the modules `mode.js` reaches). Nothing else was edited. (Since December 2026 the development switch, the Sky | Universe switch and the automatic opening live in `js/mapentry.js`, the map's one entry; the dock's row opens the map through it.)

At the release cut the lead: removes the switch and `cosmos3d.js`, `desidata.js`, `desiworker.js`, `earth3d.js` and their scenarios; renames nothing (the ids stay); lets the interface stream's entry control replace the dock row.

## 10. Module map and ownership in the next phase

| File | Now | Next-phase owner |
|---|---|---|
| `units.js` | complete | lead |
| `camera.js` | camera, FS, projection, zoom about a point | **E navigation** adds fly paths, momentum, pan (new exports; the existing ones are frozen contract) |
| `input.js`, `journey.js` | not written | **E navigation** |
| `shaders/chunks.js` | complete | lead (a change here is a contract change) |
| `gl.js` | context, programs, ledger, three passes | **A renderer** |
| `shaders/points.js`, `layers/points.js` | reference point layer and appearance mechanism | **A renderer** |
| `shaders/stars.js` | not written | **A renderer** (star appearance) |
| `probe.js` | complete | **F tests** |
| `layer.js`, `handover.js`, `scene.js` | complete | lead |
| `layers/edge.js`, `shaders/shell.js`, `geometry.js` | reference shell layer | **C near home** |
| `layers/bodies.js`, `orbits.js`, `smallbodies.js`, `rings.js`, `kepler-worker.js`, `shaders/milkyway.js` | not written | **C near home** (plus the one-line `heliocentric` export in `js/planets.js`) |
| `data.js` | meta, plan, guard, session | **B data** adds the Loader and what 5.4 lists |
| `upc.js`, `sbf.js`, `decodeworker.js`, `sw.js` caching | data foundation / not written | **B data** |
| `tiers.js` | tiers, budgets, fixed governor | **B data** adds the adaptive governor |
| `labels.js` | record, vocabulary, placement signature | **D interface** adds placement |
| `scale.js` | complete | **D interface** (wording changes go through the lead) |
| `hud.js`, `cards.js`, `legend.js`, `a11y.js`, CSS, the entry control | not written | **D interface** |
| `mode.js` | lifecycle and chrome shell | lead (integration) |
| `tests/unit.mjs`, `tests/browser/run.mjs` | contracts covered | **F tests**, and each stream for its own feature |

What each stream may assume:

- **A renderer**: FS, the chunks and the Layer contract will not change under it. It may restructure `layers/points.js` internally but keeps `createPointLayer`'s interface and `PointAppearance`. Light written in the light pass is linear and additive.
- **B data**: `planFiles` and the session are done and tested with fakes; it implements `Loader`. `verifyDecoded` stays in the path. It owns `sw.js` logic changes.
- **C near home**: `fs.origins` gives the Sun; `bindLocal` places any unit mesh; int32 lattices go through the same point layer or `LATTICE_CHUNK` (lines). Spacecraft state vectors are heliocentric (U7): add `fs.origins.heliocentre`. SBF1 holds closed orbits only and names its showcase bodies in `header.named`.
- **D interface**: every string comes from `scale.js`; label records arrive validated; the switch contract of 9.1 is stable; JSON layers share one envelope with `items` (U6).
- **E navigation**: the camera's four mutators are the only way to move it; `Navigator` and `AttachInput` are the shapes the mode will call.
- **F tests**: `probe.js` and `universeDebug()` are the instruments; the `universeLab` helper in the browser suite gives a bare WebGL2 page.

## 11. Decisions and corrections relative to ENGINE-DESIGN.md

| # | Design says | Implemented | Why |
|---|---|---|---|
| C1 | 2.2: int16 points as a float attribute with a float `uEyeCell`; int32 as `vec3(aI - uEyeCell32)` | one integer path for both; subtraction in two 16-bit halves | `aI - cell` overflows int32 when a point and the eye are more than 2^31 steps apart (opposite ends of the small-body lattice). The split cannot overflow and keeps the lattice's full range. One path is also one thing to test, and gives the shader `cls` as an integer |
| C2 | 2.1: "nested CPU frames are unnecessary"; precision claimed at every decade and focus | true, with one stated limit: at a focus r from Earth the view may not be narrower than 1e-10 r (`FOCUS_PRECISION_FLOOR`), enforced by the camera | float64 itself resolves about 2e-16 r. Measured: 14 px of error at d = 10^11 m around a galaxy 3,000 Mpc away, under 0.002 px at the floor. The floor is below every zoom limit the design sets, so no offered view is lost |
| C3 | 3.3 prototype `zoomAt` | at a zoom limit the applied factor is the clamped one | otherwise the focus moved while d did not, and the point under the finger slid |
| C4 | 9.1, D1: first entry at the Earth globe; dock switch named "Universe map (3-D)" | first view is the whole observable universe (`VIEWS.whole`); the mode is "Map of the universe"; the way in is a contract (9.1), not a dock switch | owner decisions 5, 7, 8 |
| C5 | 9.1: `setCosmicWeb(on, { onExit })` kept | `setUniverseMap(on)` plus the `universe:state` event | several entry controls must stay in step, including when the map is left from inside; a callback serves one caller |
| C6 | 10.1 FS: `R (row vectors)` | `right`, `up`, `forward`, and `rot` (column-major); plus `focus`, `yaw`, `pitch`, `origins` | named axes read better at call sites; `origins` puts the one float64 translation per file where every layer finds it |
| C7 | 10.1 Layer: all passes listed as methods | pass methods are optional; `prepare` may return `animating`; `stats` has a fixed shape | no empty methods; a fading layer must be able to keep the sleeping loop awake |
| C8 | 4.2 readout example "Saturn · 1.4 billion km from Earth" | "Saturn · 9.5 AU from Earth" | the same section's unit ladder puts everything from 0.1 to 3,000 AU in AU, and has no "billion km" rung. The ladder is the rule; the example was inconsistent with it |
| C9 | 4.2: examples "384,400 km", "26,700 light-years", "12,700 km", "17.3 billion", "79 minutes" with no rounding rule | the rule in `formatNumber` | it is the simplest rule that reproduces every example in the design |
| C10 | 4.2: "Light takes" and "Its light left" both given, no boundary | "Light takes" below 1,000 light-years, "Its light left" from there | every Gaia star within 100 pc reads the first way |
| C11 | 6.3 schematic card line mentions comet orbits | "Drawn from theory and measurements; nobody has seen it from outside." | the line must serve the Milky Way model and the heliosphere as well as the Oort cloud |
| C12 | 8.2: at most 12 labels on a phone, 24 on desktop | tablet: 24 | the design is silent on tablets |
| C13 | 9.2: red light in the composite pass | the stylesheet's existing filter on `#cosmos-canvas`, until the composite exists | no composite pass yet; the filter is measured to leave no blue |
| C14 | 1.2 item 3: environment weights void 0.5 ... node 2.0 | apply only where `cls` bit 7 is set | contract update U3 |
| C15 | 2.5: prefix-of-a-shuffled-chunk LOD | the reference layer strides through the Morton-ordered file (v118's method) | honest and even without the worker's shuffle, which does not exist yet; the renderer stream replaces it |
| C16 | DATA-DESIGN A2: `base: "universe/<build>/"`, `credit_id`, part files t4a/t4b | `base: "<build>/"` relative to meta.json; `credit_ids`; one file per (layer, tier) | contract update U4, U5 |

## 12. Measured (headless Chromium, SwiftShader WebGL2, 390 x 844 CSS px)

The precision scenario probes five lattices (the web's int16 0.5 Mpc, the Milky Way's int16 1.2 pc, the stars' int16 0.004 pc, the Solar System's int32 150 m, and one int32 lattice of 7 pc across the whole universe) at up to eight foci (Earth, the Moon, Neptune, Proxima, the Galactic centre, Andromeda, a galaxy 9.8 billion light-years away, a quasar 42 billion light-years away) at every decade the camera allows from 10^7 to 10^27 m, plus unit-sphere meshes for Earth, the Moon, a star and the edge. The figures of the last run are in the engine lead's report and are printed by the scenario each time it runs. Thresholds asserted: error under 0.01 px, wobble under 0.005 px.
