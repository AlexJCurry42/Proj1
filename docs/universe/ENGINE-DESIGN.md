# Universe map v119: engine and interaction design

Owner of this document: the engine and interaction architect. Companion: DATA-DESIGN.md (sources, science, file formats, credits).
Date: 3 December 2026. Base code: local branch `integrate-v118` (js/cosmos3d.js, js/desidata.js, js/desiworker.js, js/earth3d.js, js/layersdock.js, sw.js, tests/browser/run.mjs).

Evidence lives in `scratchpad/universe/prototype/` (README there says how to run it). Paths below such as `out/sheet-decades.png` are relative to that folder. Every number marked **[M]** was measured in the prototype in headless Chromium with SwiftShader (software WebGL2, IEEE float32 like a phone GPU's highp, but CPU speed). Every number marked **[E]** is an estimate that needs a real iPhone. Nothing in the repository was changed.

---

## 0. The design on one page

1. **One world in double precision, nothing large on the GPU.** The CPU keeps one geocentric ICRS world in float64 metres and a camera of (focus, log10 distance, yaw, pitch). The GPU never sees a world coordinate. Every draw is relative to the eye and divided by d, the camera's distance to its focus, so the values the GPU handles near whatever you look at are of order 1.
2. **All point and line data are integer lattices.** That means int16 per the data contract, and int32 for the few layers that need a finer step over a wider range. The vertex shader subtracts the eye's lattice cell from each point before converting to float. That subtraction is exact, so the remaining error is a float rounding of a small number. Measured: **at most 3×10⁻⁴ px** projection error at every decade from 10⁷ to 10²⁷ m and every focus tested. The v118 approach (one float32 world) measured up to **730 px** [M].
3. **Depth: ordinary perspective depth in d-units** (near = 10⁻³ d). Because everything is already divided by d, the near/far ratio never becomes extreme. Draw-order independence held at **0 differing pixels** in 25 scenes, Saturn's rings edge-on included [M]. Logarithmic depth measured the same and is kept as a fallback.
4. **The cosmic web is drawn as light, not dots.** Points accumulate additively into a half-resolution half-float buffer. Each sprite's kernel widens to the projected mean spacing of the points drawn (1 to 8 CSS px). A soft focal slab through the focus picks out the depth you are looking at, with a "Slice" toggle that thins it to read filaments. Exposure is measured from the frame itself (brightness-weighted mean) and tone-mapped with asinh. On real DESI data this shows walls and voids where v118's additive dots burn out to white (`out/sheet-final-region.png`).
5. **Navigation:** orbit around a movable focus, with north always up, plus logarithmic zoom about the point under the fingers. Double-tap flies to things along the van Wijk–Nuij optimal zoom-and-pan path, evaluated from both ends so arrival is exact (0 view-widths of error [M]). An always-visible **Earth** button flies home. A **scale rail** shows where you are among ten named scales, and a "you are here" ring or edge arrow always points at Earth. A guided journey runs Earth → edge → Earth.
6. **Scale made legible:** a self-relabelling scale bar (km → million km → AU → light-years → million → billion light-years), a readout of distance from Earth and when the light left, reference rings with distances, two labelled edge spheres (the afterglow at 45.2 and the edge at 46.2 billion ly), and labels that obey measured visibility, relevance and collision rules.
7. **Loading by tiers.** Everything near home needs no network. Then the whole-sky coarse web (about 11 MB), then the rest up to the device's sampling fraction (phone f = 0.10, about 5 M points). Decoding happens in workers, uploads are spread over frames, and large files go in an immutable, build-keyed service-worker cache. A frame-time governor and a context-loss fallback lower detail, never the mode.
8. **Built in parallel by six streams** behind five contracts fixed first: frame state, layer interface, data plan, label record, wording.

---

## 1. The contract with the data side

DATA-DESIGN.md Part A was written in parallel and arrived while this design was in progress; I have read it and this section states what the engine takes from it, verbatim where it matters, and the five points that need reconciling.

### 1.1 What the engine consumes (agreed as written in DATA-DESIGN.md A1–A7)

| Item | Engine relies on | Notes for the engine |
|---|---|---|
| Frame | ICRS equatorial, +Z = north celestial pole, right-handed (A1) | Engine world = this frame, origin = Earth's centre, float64 metres on the CPU |
| Origins | `geocentre`, `heliocentre`, `SSB` per file (A1) | Engine places heliocentre/SSB files at −(Earth's heliocentric vector) always (one double translation per file, so there is no 0.1 pc special case) |
| Units | km, AU, pc, Mpc as stated in each header; constants from `meta.json` | Engine converts header `center`/`step` to metres in float64 once per file |
| `meta.json` | fixed path, lists every file with `bytes`, `sha256`, `count`, `layer`, `tier`, `fraction`, `simulated`, credits, accuracy strings, `distance_table`, `scale_anchors`, frames (A2) | The engine never hard-codes a data file name; `base` is the immutable cache key prefix |
| Points | `UPC1`: int16 lattice per file, float64 `lattice.center` and `step`, Morton order, zigzag varint, 16-bit `cls` word, tier files self-contained (A3) | Decoded in a worker into `Int16Array(4N)` (x, y, z, cls), which is the v118 GPU layout, unchanged |
| `cls` | kind bits 0–2, environment bits 3–4, source bits 8–11, source 15 = simulated (A4) | Engine refuses a file whose header `simulated` flag, per-point source and file list disagree (A4 rule) |
| Tiers | uniform fraction tiers F = 0, .05, .10, .20, .40, 1.00; real and fill drawn at the same f when the fill is on (A6) | Engine chooses f per device (section 8) and enforces the equal-f rule |
| JSON layers | `localvolume.json`, `clusters.json`, `structures.json` (with `status`), `landmarks.json`, `spacecraft.json`, `stars_named.json` (A7) | Label and card records are built from these (section 6) |
| Small bodies | `SBF1` orbital elements, about 93,500 bodies (A7) | Kepler solved in a worker at the app clock (section 7) |
| Earth imagery | `earth_color_2k.jpg` / `_4k.jpg`, the existing mask kept for red-light mode (A5) | Section 7 |
| Edge | particle horizon 14,151 Mpc, last scattering 13,871 Mpc, z = 20 at 10,949 Mpc (2.13) | Two spheres plus the "before the first galaxies" band (section 3.5) |

### 1.1a Adopted as the contract, unchanged

These parts of DATA-DESIGN.md are adopted as sound, and the engine is built on them:
- one ICRS frame with a per-file origin and unit (A1);
- `universe/meta.json` as the only fixed path, with a manifest of immutable `universe/<build>/` directories (A2): this is what makes service-worker caching by URL correct (8.4);
- the single `UPC1` point format: an int16 lattice per file with a float64 centre and step, Morton order, decodable per tier (A3). It drops into the exact-lattice vertex path of 2.2 and the v118 8-byte GPU layout with no conversion;
- the 16-bit `cls` word carrying kind, environment, survey and the SIMULATED marker (source 15), with the three-way agreement rule (A4);
- sampling-fraction tiers, with the rule that real and simulated points are drawn at the same fraction when the fill is on (A6).

**Sizes taken into the budgets** (A5, A6, section 5): about 16.5 M real points (≈ 66 MB) and up to about 14 M simulated (≈ 52 MB), about 128 MB per build in all. No device holds a whole build:
- a phone takes f = 0.10 (5.2 M points, about 33 MB downloaded once);
- a tablet takes f = 0.20 (10.3 M);
- a desktop takes f = 0.40 with the fill (20.6 M), or f = 1.0 real-only (16.5 M).

Section 8.2 turns these into GPU budgets.

### 1.1b Not accepted as written, or needing a change (with reasons)

| Data-side item | Engine position | Reason |
|---|---|---|
| Fill colour "desaturated blue-grey" (decision 1, accuracy text "Simulated (blue-grey)") | **Change** to grey-violet; owner decision D5 | Quasars are blue. At 1–2 px hue is the only cue, and two blues are confusable, so the "never mistake simulated for measured" rule would be weakened |
| `meta.nr` used for "density-aware brightness" (A6 last paragraph) | **Not used for brightness** in Stage 1; the field may stay | Measured on real DESI: brightness ∝ (n_peak/n(r))^β turns the sparse far shells into bright noise (`out/sheet-web-whole.png`, `sheet-web-gpc.png`, column c). The adaptive kernel (5.2) handles thinning without a table |
| SSB-origin layers placed at Earth − heliocentric vector "only while the camera is inside about 0.1 pc" (A1) | **Change:** apply the offset always | It costs one float64 translation per file. A distance-dependent switch would itself be a handover to test and could pop |
| Small bodies as elements only, with positions "computed by the engine" (A7) | **Accepted, with an engine-side addition:** computed positions go on an int32 geocentric 10⁻⁶ AU lattice | Float positions near Earth would break the precision rule of 2.2 for near-Earth objects |
| Environment tags (4.1) | **Requested in tier 0 of Stage 1**, not later | They are the engine's main lever for making filaments the star, and their weights need tuning on real tags |
| Spacecraft by linear extrapolation (A7) | Accepted | — |
| Everything else in A1–A8 | Accepted | — |

### 1.2 What the engine asks for, beyond A1–A7 (reconciliation list)

1. **Lattice ranges for exact subtraction.** The engine computes `q − eyeCell` in float32 in the vertex shader, which is exact while both are integers below 2²⁴. int16 values always are, and when the eye is more than 2²⁴ steps from a file's centre every point is that far away too, so ordinary float precision is then sufficient (section 2.2). **No change to UPC1 is needed.** One request follows from it: the Solar System's small bodies and spacecraft, which the engine computes on the device, will be held on an **int32 geocentric lattice with a 10⁻⁶ AU (150 m) step** (±2,147 AU range) inside the engine. That is the engine's own business; it is stated here because it is why `SBF1` elements, not positions, are the right file (agreed).
2. **`nr` (density table) is accepted but NOT used for brightness in Stage 1.** I tested "density-aware brightness" (each point's light × (n_peak / n(r))^β) on the real catalogue. It multiplies the sparse far shells into bright noise (`out/sheet-web-whole.png`, `out/sheet-web-gpc.png`, column c). The engine instead widens each point's kernel to the projected mean spacing of the points it draws (section 4.2), which needs no table. The `nr` field may stay for Stage 2 experiments.
3. **Environment bits are wanted in Stage 1** (data 4.1). The engine weights light by environment: void 0.5, wall 1.0, filament 1.6, node 2.0. That is the cheapest honest way to make filaments the star, and the legend will name the method. These weights are **untested** because no tagged data exist yet (risk R6), so the data side should ship tags in tier 0 first so they can be tuned early.
4. **Colours: the fill must not be "blue-grey" if quasars are blue.** The data document recommends blue-grey for the fill (decision 1), and v118 draws quasars blue. At 1–2 px a viewer separates sprites by hue and lightness only, and two blues are confusable. Engine recommendation (owner decision D5): fill **desaturated grey-violet at 40% of the light** (`#9490b8`), quasars **saturated sky blue** (`#5fb4ff`), galaxies warm. That still matches the data document's intent: desaturated, cool and dimmer.
5. **Status vocabulary.** The engine renders the four statuses in data 7.3 (established, debated, single-study, model-derived) plus two drawing kinds the engine owns: **schematic** (Oort cloud, heliosphere shape, Milky Way model) and **simulated** (fill). The data side marks schematic layers with `cls` kind 6 or `schematic: true` (A8.5, agreed).

### 1.3 What the data side assumed from the engine (A8), answered

| A8 item | Answer |
|---|---|
| 1. int16 lattice + per-file center/step uniforms | Yes; section 2.2 is exactly this |
| 2. `heliocentric(body, date)` exported from `js/planets.js` | Yes; a one-line export, owned by the engine's Solar System stream |
| 3. Source 15 drawn differently, labelled "Simulated", hidden by real-only, never a catalogue-like card | Yes; sections 4.4, 5.3 |
| 4. Engine chooses f per device and honours the equal-f rule | Yes; section 8.3 |
| 5. Schematic layers drawn schematic | Yes; dashed outlines, italic lilac labels with "· schematic" (`out/decade-14.png`, `decade-16.png`) |

---

## 2. Numerical precision and the scene model

### 2.1 Decision: one double-precision world, relative-to-eye rendering in units of d

- **CPU state.** One world frame, geocentric ICRS, float64 metres. Earth is at the origin, so the only region where sub-kilometre precision is ever needed (the globe, the Moon, near-Earth objects) is where float64 is finest (better than 10⁻⁹ m). At the edge (4.4×10²⁶ m) float64 still resolves 0.06 AU, which is far below anything placed there. **Nested CPU frames are unnecessary**, and I rejected them as complexity that buys nothing measurable.
- **Camera.** `{ focus: float64[3], logD: float64, yaw, pitch }`, with d = 10^logD the distance from the eye to the focus. Up is always +Z (the north celestial pole) and pitch is clamped to ±85°. logD ranges from log10(1.15 × the focused body's radius) to **27.12** (three times the edge radius, the "whole universe from outside" view).
- **Per frame, on the CPU, in float64:** eye = focus + d·back(yaw, pitch); a rotation R (rows right, up, −forward); for every drawable unit (a file, a chunk, a body) its translation T = (origin − eye)/d and scale S = step/d.
- **GPU, float32:** `c = R · (T + S · local)` for meshes, whose local coordinates are a unit sphere or ring; for lattice data, `c = R · ((q − eyeCell) − eyeFrac) · S` (section 2.2). Projection is `x·fx, y·fy, w = −c.z`. Near the focus all values are about 1; the edge is at most about 10²⁰ in these units, well inside float32's range.

### 2.2 The exact-lattice vertex path (the key result)

For a lattice file with centre C and step s, the eye's lattice coordinate E = (eye − C)/s is split on the CPU into an integer part `eyeCell = floor(E)` and a fraction `eyeFrac`, both passed as float uniforms:

```glsl
vec3 rel = ((aQ.xyz - uEyeCell) - uEyeFrac) * uStepOverD;   // aQ: int16 lattice, SHORT attribute
```

`aQ − uEyeCell` subtracts two integers below 2²⁴, which float32 does exactly. All rounding therefore happens on a number that is already small near the eye, and the error is ε·|rel|: relative to the point's own distance, at any zoom and any distance from Earth. When the eye is more than 2²⁴ steps from C, `uEyeCell` itself rounds, but then every point of that file is at least as far away, so the error is again ε relative to its distance. WebGL2's `vertexAttribIPointer` gives the same path for int32 data (`ivec3 aI - uEyeCell32`) with integer subtraction.

**Evidence** (`run.mjs precision`, `out/precision.json`). Transform feedback captures the GPU's own clip coordinates, which are compared with a float64 projection of the same stored points. The table gives the maximum error over about 160 points in view, in CSS px on a 390×844 phone, plus the "wobble": the worst difference between the GPU's and the exact frame-to-frame motion during a slow orbit (that is what jitter looks like). "Naive" is the v118 scheme: one float32 world in the layer's unit with the eye inside the matrix.

| Case (focus, storage) | d (m) | Lattice/RTE max | Wobble | Naive float32 max |
|---|---|---|---|---|
| DESI galaxy 3,000 Mpc out, int16 lattice 0.85 Mpc | 1e20 | 9.3e-5 px | 3.2e-5 | **14.4 px** |
| same | 1e21 / 1e22 / 1e24 / 1e27 | ≤ 2.7e-4 | ≤ 6.4e-5 | 1.5 / 0.19 / 0.005 / 4e-4 |
| One whole-universe int32 lattice (7 pc step), same galaxy | 1e19 | 3.0e-4 | 6.4e-5 | **730 px** |
| same | 1e21 | 2.0e-4 | 6.4e-5 | 6.4 px |
| Proxima, int32 lattice 10⁻⁷ pc about the Sun | 1e11 (0.7 AU) | 1.3e-4 | 6.4e-5 | **52 px** |
| Proxima, FLOAT32 chunk in pc about the Sun (rejected) | 1e11 / 1e12 / 1e13 | **15.7** / 2.5 / 0.20 | 0.01–0.04 | 46 / 2.6 / 0.23 |
| Earth's orbit line at Earth, float chunk anchored 0.19 AU away (rejected) | 1e7 | **0.25** | 0.07 | 1e-4 |
| Earth's orbit line at Earth, int32 10⁻⁵ AU lattice | 1e7 | 2.2e-4 | 6.4e-5 | 9e-5 |
| Earth surface (mesh, local to Earth) | 1e7–1e9 | ≤ 2.4e-4 | ≤ 4.8e-5 | ≤ 1.4e-4 |
| Moon surface (mesh, local to Moon) | 1e7 | 1.8e-4 | 4.8e-5 | 5.8e-3 |
| Andromeda disc (kpc about M31) | 1e19 | 2.1e-4 | 3.2e-5 | 0.37 |
| Galactic centre, MW model (kpc about Sun) | 1e18 | 1.0e-2 | 6.7e-3 | 2.6e-2 |

What this shows:
- **Float chunks are not enough.** Their error is about 6.8×10⁻⁵ × (chunk extent / d) px, so any float32 chunk viewed from closer than about 1/700 of its size shows misplacement, up to 15.7 px for stars viewed from 0.7 AU. Chunking finer only moves the limit.
- **Integer lattices with exact subtraction remove the problem completely**, including for a single lattice spanning the whole observable universe.
- The naive scheme only works where the camera stays near the world origin. That is why v118 looked fine at its single scale and why it cannot be extended.

**Rule for every layer (binding on implementers):** positions are integer lattices (int16 from data files; int32 for engine-computed layers: small bodies, spacecraft, orbit polylines, reference rings use a unit circle scaled by S). The only float positions allowed are the unit meshes of bodies, which are local to their own centre. No layer may upload float world coordinates.

### 2.3 Depth

**Decision: standard perspective depth on d-unit coordinates, near = 10⁻³ (that is, 10⁻³·d), infinite far plane, 24-bit depth.** Only opaque bodies (Earth, Moon, Sun, planets and rings) write depth. Every light layer is depth-tested against them without writing, so the globe hides the galaxies behind it, as v118 established.

Why this works at 20 decades: the projection is applied to coordinates already divided by d. The focus is always at w = 1, so the near/far ratio the depth buffer sees is the same at every zoom. Distant bodies small enough to fight in depth are sub-pixel, because apparent size and depth resolution scale together.

**Evidence (`run.mjs zfight`).** Opaque bodies and lines are drawn in forward order, then reversed; any pixel that differs is a depth failure. The test covers 21 scenes (focus Earth, one per decade 10⁷–10²⁷ m), Saturn with its rings close up and edge-on, the Moon behind Earth from 10⁹ m, and the Moon's orbit line passing behind the globe. Result: **0 differing pixels in all 25, for both standard and logarithmic depth** [M] (`out/log-zfight.txt`; screenshots `out/zfight-*.png`).

Rejected:
- **Logarithmic depth** (written in the vertex shader, and per fragment via `gl_FragDepth` for meshes and lines). It works (measured identically), but `gl_FragDepth` turns off Apple GPUs' hidden-surface removal for those draws and adds shader code for no measured gain. It stays in the prototype and the design as the documented fallback if a device shows depth artefacts.
- **Multi-frustum rendering** (Cesium style): it would redraw multi-million-point clouds once per partition.
- **Reversed-Z float depth:** it needs clip control, which Safari does not expose.
- **Painter's order by layer:** it breaks as soon as the camera is inside a point cloud.

### 2.4 Handovers between scales: one rule set, no per-scene tuning

| Rule | What it does | Where measured |
|---|---|---|
| H1. Physical things are drawn at true size, always | The globe, Moon, Sun and planets are true-radius meshes; galaxies have a physical sprite radius (about 15 kpc) that grows from a dot to a blob as you approach, spreading the same light (no flat discs) | `out/sheet-decades.png`; the flat-disc defect seen before the fix is in the first decades run |
| H2. A marker appears when its thing is below 6 px and fades out by 12 px | The "you are here" ring, planet dots, galaxy markers | `out/decade-08.png`… |
| H3. Children collapse into their parent | A label or marker fades as its screen separation from its parent drops from 30 to 14 px (planets into the Sun, Moon into Earth, satellites into the Milky Way) | decades 12–17 |
| H4. Region layers fade by where the EYE is | alpha = smoothstep over log10(\|eye − anchor\| + d). The 100 pc star bubble fades out over 10^19.3–10^20.1 m; external galaxies fade in over 10^21.15–10^21.75 m measured from the Galactic centre, so the web appears as you leave the Milky Way, wherever the focus is | first smoke shot (galaxy haze behind Earth) vs `out/decade-07.png` |
| H5. Background falloff | Points more than 3 d beyond the focus fade as 1/w, so a Local-Group view is not painted over by a universe of distant galaxies. Per-point light is capped (0.6), so exposure cannot resurrect them | before/after: decades 21–24 in the two runs (section 9 of the prototype log) |
| H6. All fades are smoothsteps over at least 0.5 decade of log d | At the journey's peak zoom rate (about 3 decades/s) a fade lasts at least 150 ms; nothing switches | sweep, section 2.6 |
| H7. Overlaps are masked, not double-drawn | The Milky Way model has a 100 pc hole around the Sun where real Gaia stars are drawn; the fill exists only where real completeness is below 0.7 (data 3.4) | `layers.js` (`hole`) |

### 2.5 Level of detail and culling for point layers

- **Chunks:** after decoding, the worker cuts each Morton-ordered file into consecutive runs of 32,768 points. A Morton run is spatially compact, so each run is a natural chunk. The worker shuffles each chunk and records its bounding sphere and mean spacing, (bbox volume / N)^⅓. **Any prefix of a shuffled chunk is a uniform subsample**, so LOD is "draw the first n points of this chunk", which is continuous in n and cannot pop. That replaces v118's integer stride, which halves the points in one jump.
- **Per frame, CPU, float64:** sphere-versus-frustum test per chunk; n = min(N, max(64, 3 × projected area in CSS px²)); light per point × N/n so brightness does not change; then a global scale-down if Σn exceeds the frame's point budget (section 8). 300 chunks cost well under 0.1 ms of CPU.
- **New data fades in.** Points from a tier that has just arrived ramp their light from 0 to 1 over 400 ms (`uFadeIn` with `gl_VertexID` ≥ the chunk's previous count).
- The prototype draws 120k–460k points at the small scales and the 3.0 M budget at web scales (`out/decades.json`).

### 2.6 No popping: continuous-zoom sweep

`run.mjs sweep` zooms from 10^7.1 to 10^27.2 m in 400 frames while orbiting 0.8 rad. Each frame it records the mean per-pixel change from the previous frame and flags any frame whose change exceeds 3× the median of its neighbours.

- **First run:** it found one real pop, a single frame 3.2× its neighbours at 10^26.65 m. That is where the camera exits the edge sphere and my shell shader switched between its inside and outside brightness. Fixed by making that blend a smoothstep of |eye|/R over 0.8–1.6.
- **After the fix:** no frame exceeds 1.9× its neighbours (largest change 14.7/255; median 2.5). The largest remaining change (10^26.9 m) is the edge sphere's bright limb sweeping into the frame (inspected: `out/sheet-frames.png`), which is continuous motion, not a switch.
- Chart: `out/chart-sweep.png`. Final-settings numbers are in `out/sweep-run.txt`, reproduced in Appendix A.

The test belongs in CI as an assertion (section 10): **no frame above 3× its neighbours' median.**

---

## 3. Navigation: making it traversable

### 3.1 Camera model (decision)

**Orbit around a movable focus, with logarithmic dolly and zoom about the touched point.** The focus starts at Earth.
- Zooming about a point moves the focus toward what is under your fingers, so "fly toward that" is just pinching on it.
- Double-tap flies to the object under the finger and makes it the focus.
- Up is the north celestial pole at every scale, the axis Earth's rotation defines, and the same up the sky view uses.

Rejected:
- **Free first-person flight as the primary model:** easy to get lost and hard on touch. A desktop WASD fly mode is Stage 2.
- **Trackball rotation with roll:** the horizon tilts, and people lose north.
- **Per-scale up vector** (galactic north at galaxy scales): the world would rotate under you while you zoom, and the Milky Way's real 63° tilt to Earth's equator is true information.

### 3.2 Gestures and controls

| Input | Action | Feel |
|---|---|---|
| One finger drag / left mouse drag | Orbit around the focus (yaw, pitch) | 0.005 rad per CSS px |
| Pinch / wheel / trackpad pinch (ctrl+wheel) | Zoom about the pinch centroid / cursor: the world point under it stays put (focus moves along the ray) | Ratio applied to d in log space: identical feel at every scale |
| Two-finger drag / right or shift drag | Pan the focus in the screen plane | Speed ∝ d (a finger's travel = that much of the view) |
| Two-finger twist | Yaw (turntable) | — |
| Double-tap / double-click | Fly to the labelled object, body, cluster or galaxy under the finger (GPU pick, section 5.4); empty space: zoom ×4 about the point | van Wijk–Nuij path, 0.9–7 s |
| Two-finger tap | Zoom out ×4 about the centre | animated 350 ms |
| Tap / click | Card for what is under the finger | — |
| **Earth** button (bottom right, always) | Fly home: focus Earth, d = 3×10⁷ m | — |
| Scale rail rung | Fly to that scale, focus Earth | — |
| Keys (existing, kept) | Arrows orbit, + / − zoom, Escape exits, "/" swallowed (as v118) | — |
| Keys (new) | Home or 0: fly to Earth; PageUp / PageDown: next rung out / in; Shift+arrows: pan; J: start or stop the journey; Space: pause or resume the journey | — |

**Momentum is time-based, not per frame** (v118's `vel *= 0.92` per frame runs twice as fast on a 120 Hz iPhone). Orbit and pan decay as exp(−dt/350 ms), zoom as exp(−dt/250 ms) in log space. They stop below 10⁻⁴ rad/s or 10⁻³ decades/s, and the loop then sleeps as in v118.

### 3.3 Fly-to path (decision: van Wijk & Nuij 2003, ρ = 1.42, with two-ended evaluation)

The path zooms out while panning and then zooms in, which is the optimal path in zoom-and-pan space. It is the only sensible way to cross from Earth to Andromeda: a straight line in position would crawl for 13 decades. Duration = clamp(0.35·S + 0.6 s, 0.9, 7) where S is the path length, eased with smoothstep.

The closed form loses precision near the far end of a 20-decade trip: the position is accurate only to about 10⁻¹⁶ of the start's width, which can exceed the arrival width. So each half is evaluated from its own end (u = u1 − u_rev(S − s)).

Measured legs [M] (`run.mjs journey`, `out/sheet-journey.png`):

| Leg | Duration | Arrival error | log d along the way |
|---|---|---|---|
| Earth (10^7.3) → Andromeda (10^20) | 7.0 s (S = 29.3, clamped) | 0 view-widths | 7.3 → 8.6 → 12 → 16.3 → 20.7 → 21.3 → 20.0 |
| Andromeda → DESI region 600 Mpc out (10^24.6) | 4.3 s | 7.7e-16 | 20.0 → 21.7 → 24.8 → 25.0 → 24.6 |
| DESI region → Earth | 7.0 s | 0 | 24.6 → 25.1 → 21.6 → 16.9 → 12.3 → 7.3 |

### 3.4 Never lost

1. **"You are here":** a cyan ring at Earth whenever the globe is under 6 px, and an arrow on the screen edge pointing to Earth when it is off-screen (`out/sheet-web-region.png` shows the arrow).
2. **The scale rail** on the right edge: ten rungs placed on a log-d axis, a gold marker at the current zoom, and the nearest rung's name beside it ("Solar System", "Milky Way", …).
3. **The readout** (top left): what is centred and how far it is from Earth (section 4.2).
4. **The Earth button.**
5. **Fixed up and no roll.**
6. **Focus limits:** the focus may not leave the edge sphere, and zoom stops at 1.15 radii of a focused body, or at 15 kpc for a focused galaxy (the data does not resolve finer).

### 3.5 The guided journey (watchable, interruptible)

"Take the journey" sits on the legend and on first entry. It runs 12 stops out and one flight back, about 90 s. At each stop the flight pauses 4 s with a two-line caption in the readout panel. Any touch pauses it, offering Resume, Skip and Stop; J and Space do the same on a keyboard. The stops and captions (public text; numbers from data 7.4):

| # | Focus, d | Caption |
|---|---|---|
| 1 | Earth, 3×10⁷ m | "Earth, 12,742 km across. Everything on this map is measured from here." |
| 2 | Earth, 10⁹ m | "The Moon, 384,400 km away: light takes 1.3 seconds." |
| 3 | Sun, 3×10¹² m | "The inner planets. The Sun is 150 million km away: its light takes 8.3 minutes." |
| 4 | Sun, 10¹⁴ m | "The outer planets and the Kuiper belt. Voyager 1 is 173 AU out, about 24 light-hours." |
| 5 | Sun, 3×10¹⁶ m | "The Oort cloud (never seen directly) and the nearest star, Proxima Centauri: 4.2 light-years." |
| 6 | Sun, 10¹⁸ m | "Our stellar neighbourhood, measured by Gaia: every star within 326 light-years." |
| 7 | Galactic centre, 10²¹ m | "The Milky Way, a model built from measurements. We are 26,700 light-years from its centre." |
| 8 | Andromeda, 3×10²² m | "The Local Group: Andromeda is 2.5 million light-years away. Its light left before humans existed." |
| 9 | Virgo, 10²⁴ m | "The Virgo Cluster and the Laniakea supercluster, our home in the web." |
| 10 | DESI region, 3×10²⁴ m, Slice on | "The cosmic web: galaxies gather in walls and filaments around empty voids." |
| 11 | Earth, 2×10²⁶ m | "The deepest maps: quasars whose light left 12 billion years ago, now 23 billion light-years away." |
| 12 | Earth, 1.2×10²⁷ m | "The edge of the observable universe, 46 billion light-years away now. Beyond it, light has not had time to reach us." |
| back | Earth, 3×10⁷ m | (one 7 s flight home) |

---

## 4. Making scale legible

### 4.1 Instruments

- **Scale bar** (bottom left). A bar of 1, 2 or 5 units, at most 110 CSS px, with the unit chosen by size. It re-labels continuously (all 21 decades: `out/decades.json`).
- **Scale rail** (right edge), described in 3.4. Its ten rungs: Earth (10^7.35), Moon's orbit (10^9.05), Solar System (10^12.85), Nearest stars (10^16.85), Milky Way (10^20.75), Local Group (10^22.75), Virgo & Laniakea (10^24.2), Cosmic web (10^25.75), Most distant (10^26.45), The edge (10^27.0). Keyboard reachable as a list of buttons.
- **Reference rings.** Circles around Earth in the celestial-equator plane at round distances in the current unit: 10,000 km; 100,000 km; the Moon's 384,400 km; 1 million km; 1, 10, 100, 1,000, 10,000 AU; then 1 light-year to 10 billion ly by powers of ten, plus 30 billion ly. Each is visible while its screen radius is 45–1,100 px, so two or three show at once. They are labelled at their lowest on-screen point (`out/decade-*.png`).
- **The readout** (section 4.2).

### 4.2 Units and exact wording (decision)

Distances use the unit ladder below, never parsecs on screen (cards show light-years; the About page explains parsecs once).

| Length | Shown as | Example |
|---|---|---|
| < 1,000,000 km | km, grouped digits | "384,400 km" |
| < 0.1 AU | million km | "2 million km" |
| < 3,000 AU | AU (astronomical units: Earth–Sun distances) | "30 AU" |
| < 1 million ly | light-years | "4.2 light-years", "26,700 light-years" |
| < 1 billion ly | million light-years | "2.5 million light-years" |
| ≥ 1 billion ly | billion light-years | "17.3 billion light-years" |

**Readout lines** (top-left panel; the prototype's earlier "z = 0.000" and "0 million years" bugs are fixed by these rules):

| Where the focus is | Line 1 | Line 2 |
|---|---|---|
| Earth | "Centred on Earth" | "View 12,700 km across" (the scale) |
| Inside the Solar System | "Saturn · 1.4 billion km from Earth" | "Light takes 79 minutes" |
| Stars | "Proxima Centauri · 4.2 light-years from Earth" | "Light takes 4.2 years" |
| Milky Way and Local Group (r < 30 million ly) | "Andromeda · 2.5 million light-years from Earth" | "Its light left 2.5 million years ago" (light-travel time = distance here; **no redshift**: peculiar motions dominate and M31 is approaching) |
| Beyond (comoving) | "17.3 billion light-years from Earth (now)" | "Its light left 10.5 billion years ago" |
| Below 1 million years | — | "Its light left 168,000 years ago" |

Redshift appears only on cards, and only when it was measured (with its kind: spectroscopic, photometric, candidate), never derived from position. Lookback time comes from `meta.distance_table` by D_C → z → lookback; the browser never integrates cosmology.

### 4.3 The edge (decision)

- **Two spheres centred on Earth.** The particle horizon at 14,151 Mpc (46.2 billion ly) is "Edge of the observable universe": a thin warm limb, brighter where the line of sight grazes it, almost invisible face-on from inside. Just inside it, the afterglow at 13,871 Mpc (45.2 billion ly) is a fainter sphere labelled "Afterglow of the Big Bang (CMB), now 45 billion light-years away".
- **The band from z = 20 (35.7 billion ly) to the afterglow** has a soft label: "Before the first galaxies". The fill tapers to nothing there (data 3.4).
- **From inside,** the edge appears only at universe scales (fade over d/R = 10^−2.2…10^−1), as the map's boundary.
- **Pulling back beyond the edge** (allowed to 3 R) shows the whole observable universe as a glowing sphere with Earth's ring at the centre and the DESI wedges and fill inside (`out/decade-27.png`, `out/desktop-27.png`). The readout then says: "The whole observable universe, seen from outside: a view no one can have. It is the sphere around Earth that light has had time to cross."
- No CMB texture in v119 (data decision 3).

---

## 5. Drawing the cosmic web so the filaments read

### 5.1 What was compared, on the real `data/desi_web.bin`

Six cameras (from the whole web to a 6 Mpc window inside DESI) × up to 14 treatments, at phone size (`run.mjs web`; sheets `out/sheet-web-*.png`, `out/sheet-splat-*.png`, `out/sheet-final-*.png`):

| Treatment | Verdict | Evidence |
|---|---|---|
| a. v118: additive sprites, linear, clipped | **Rejected.** Saturates to white wherever more than a few points overlap: the centre of every view burns out and the densest structures (what we most want to see) disappear first | `sheet-final-region.png`, `sheet-final-gpc.png` column a |
| b. HDR half-float accumulation + asinh tone map | **Adopted (base).** The whole dynamic range survives, from a single quasar to the core of the survey | column b |
| c. + brightness weighting by selection n(r) | **Rejected.** Amplifies sparse far shells into bright noise | `sheet-web-whole.png`, `sheet-web-gpc.png` column c |
| d/l. + soft focal slab (half-thickness 0.15 d, outside weight 0.25) + adaptive kernel | **Adopted as default** | `sheet-final-*` column l |
| m/n. Slice: slab 0.05 d, outside 0.04 | **Adopted as the "Slice" toggle.** Real DESI at z ≈ 0.14 shows mottled walls and voids that every other treatment buries | `sheet-final-region.png` columns m, n |
| e. Colour by distance (lookback ramp) | **Rejected as default.** Competes with the type colours and with the fill hue for the same channel | column e |
| Fixed large splats (4 px, 8 px) | **Superseded** by the adaptive kernel: 8 px is right far away and blurs the near field | `sheet-splat-*.png` |
| Plain points without splatting, synthetic dense web | Even at the local web's density, filaments barely read as 1 px dots on a phone; with a 4–6 px kernel and the slab, chains appear | `sheet-splat-local.png` columns h vs k |

### 5.2 The adopted pipeline

1. **Light pass** into an RGBA16F target at 0.5× the canvas resolution: one texel = one CSS px on a phone at dpr 2, which is a quarter of the fill cost. Bodies are drawn depth-only first, so they occlude.
2. **Point sprite:** a Gaussian of radius = the kernel. The kernel is 1.6 CSS px × k, where k = clamp(0.6 × projected mean spacing of the drawn points / 1.6, 1, 8), per chunk. Light per point ∝ 1/k², so total light is conserved: close up you see crisp galaxies; far away the same points become a smooth density field.
3. **Weights per point:** environment (void 0.5, wall 1, filament 1.6, node 2: Stage 1 data, untested); the slab weight `mix(floor·bg, 1, exp(−(Δw/τ)²))`, where Δw is the depth offset from the focus in d-units; background falloff bg = min(1, 3/w); fade-in for new tiers; the LOD compensation N/n.
4. **Exposure is measured, not guessed.** After the web layers are drawn, a quarter-resolution pass writes (L, L²), mips it to 1×1, and reads E[L²]/E[L], a brightness-weighted mean that empty pixels do not dilute. Hiding the fill no longer blows out the real data (`sheet-web-local.png` column f, before and after). The per-point light is set so that this statistic sits at 1.6, smoothed over 300 ms and capped at 0.6 per point. In the product the read-back is asynchronous (pixel-pack buffer plus fence), one frame late. The web group (real plus fill) shares one exposure, so the seam is never a brightness step. The fade alpha is divided out, so a fade is not undone by exposure.
5. **Composite:** asinh tone map (white at 8× the mid level), added over the opaque bodies and lines on the screen buffer. Red-light mode maps luminance to the red channel here (section 9).
6. **What this costs:** one extra full-screen pass at half resolution, one at quarter resolution, a mip chain of a 98×211 texture, and a 1-pixel read-back.

**What the renderer cannot fix, stated honestly:** in the shipped 3 M subsample (a 16% sample of DESI DR1), a 6 Mpc window 600 Mpc out holds only a handful of galaxies (`sheet-final-close.png`). The web is visible as a web only to about 1.5 Gpc (data 2.7). The full DR1 at f = 0.10 to 0.40 (data A6) helps most, and the Slice toggle and environment weights carry the rest.

### 5.3 Measured versus simulated (decision)

| | Real | Simulated fill |
|---|---|---|
| Hue | Galaxies warm (`#fadca8`), red galaxies amber (`#ffb066`), quasars saturated sky blue (`#5fb4ff`) | Desaturated grey-violet (`#9490b8`) |
| Light | 1.0 | 0.4× |
| Close-up (kernel ≥ 3 px) | Filled Gaussian | Hollow ring sprite: the shape differs as soon as it can be seen |
| Tap | Object card | One explanation card: "Simulated: what the standard model predicts is statistically here. Not a real galaxy; its position is random." No name, no catalogue fields |
| Labels | Named objects | A region label "Simulated region" placed in each large unmeasured area at web scales |
| Switch | — | "Real data only" in the legend hides every source-15 point (and lets capable devices raise f, data A6) |

Screenshots with the fill on and off: `out/sheet-final-*.png` columns m vs n, and `out/sheet-web-*.png` column f.

### 5.4 The legend (extends v118's compact legend: stays until dismissed, info button brings it back)

```
Universe map                                         [x]
Measured   ● galaxy  ● red galaxy  ● quasar   (DESI, SDSS, 6dF, 2MRS, Gaia, LVDB)
Simulated  ○ predicted by the standard model, not real galaxies
Model      - - - shapes drawn from theory (Milky Way, heliosphere, Oort cloud)
[ Real data only ]  [ Slice ]  [ Take the journey ]        Credits >
```

---

## 6. Labels and information

### 6.1 Label records (shared contract)

`{ id, name, worldPos (float64 m), rank (0 = most important), kind (home|planet|moon|star|galaxy|cluster|structure|landmark|ring|edge|simulated-region), status (established|debated|single-study|model-derived|schematic|simulated), extent_m, parent?: worldPos, minLogD?, maxLogD?, card: {...} }`

They are built from `landmarks.json`, `structures.json`, `clusters.json` (top 200 by mass), `localvolume.json`, `stars_named.json`, the planets and the rings.

### 6.2 Placement rules (implemented and measured in the prototype)

1. **On screen** (with a 50 px margin).
2. **Visible while the object's on-screen extent is 14–40 px (fading in) up to 2,500–6,000 px (fading out).** Bodies show their label until their disc exceeds 120–260 px.
3. **Parent separation** at least 14–30 px (rule H3).
4. **Relevance:** hidden when the object is more than about 100–400 d from the eye. This fixes Venus and Mercury labelled on Earth's face at 10⁷ m (seen in the first decades run, gone in `out/decade-07.png`).
5. **Greedy placement by rank.** A rectangle (about 6.6 px per character × 17 px) goes right of the point, flipping left at the screen edge, and is skipped if it overlaps a placed label.
6. **Fades over 160 ms** (time-based, not frame-based).
7. **At most 12 labels on a phone, 24 on desktop.**
8. **DOM text** (crisp, translatable), pooled to 40 elements, `aria-hidden`; the screen-reader summary is separate (section 9.3).

Measured visible label sets per decade are in `out/decades.json`, for example: 10¹² m "Earth | Sun | 1 AU | Mars | Asteroid belt"; 10²³ m "Earth | Virgo Cluster | Andromeda (M31) | Triangulum (M33) | NGC 6822 | IC 1613 | WLM"; 10²⁷ m "Edge of the observable universe | JADES-GS-z14-0 | Quasar J0313-1806 | El Gordo cluster | 30 billion light-years".

**Contrast:** labels have a two-layer dark text shadow. Over bright web (when exposure-measured brightness under the label exceeds a threshold) a 55% dark pill backs the text. A test asserts at least 4.5:1 between the label text and the pixels under its rectangle (section 10).

### 6.3 Status styles

| Status | Label style | Card line |
|---|---|---|
| schematic | italic lilac, "· schematic" suffix, dashed outline for its region | "Drawn from theory; nobody has seen it (inferred from comet orbits)" |
| debated | dotted underline | "Real data; its interpretation is disputed (reference)" |
| single-study | dotted underline, "· one study" | "Reported in one study, not yet confirmed" |
| model-derived | soft region, no outline | "Inferred from galaxy motions; its boundary depends on the model" |
| simulated | grey-violet, "Simulated region" | see 5.3 |

### 6.4 Cards (tap)

A card is a dialog sheet (bottom on a phone, side on desktop) holding:
- name and kind;
- "now X from Earth" and "light left Y ago" (wording 4.2);
- measured redshift with its kind;
- size where meaningful;
- "measured by" (survey and reference with the as-of date for records);
- status;
- the accuracy one-liner from `meta.accuracy`;
- buttons **Fly here**, **Back to Earth** and **Close**.

A tapped anonymous web galaxy gets a short card: "A galaxy measured by DESI. Redshift 0.63 (spectroscopic). Now 7.5 billion light-years away; its light left 6.0 billion years ago." Picking (section 10, `pick` shader): a scissored 24×24 px pass into an RGBA16I target writes the lattice position and `cls` of the nearest point, so there is no CPU copy of the catalogue.

---

## 7. Time and motion near home (decision: live, using the app clock, no new time controls in v119)

- **Live positions.** Sun, Moon and planets are computed with `js/planets.js` at `appNow()` (`js/clock.js`). They are recomputed on entry and on `onTimeChange`, never per frame. Orbits are sampled from the same ephemeris over one period. Earth rotates by sidereal time, so the day side faces the real Sun (prototype: the globe at 2026-12-03 12:00 UTC is lit from the real Sun's direction, `out/decade-07.png`). If the person set or is playing the sky's clock, the 3-D map follows at the clock's own tick rate (at most 2 Hz). The globe then visibly turns, and the render loop's rest detection still sleeps between ticks.
- **Small bodies** (SBF1, about 93,500) are solved by Kepler's equation in a worker at the clock time (a few ms) and uploaded as int32 lattice points (section 1.2). They are drawn as a point layer with "computed from measured orbits" in the card.
- **Scope kept honest:** no time slider or play button in the 3-D mode in v119. The sky's time panel is hidden in 3-D, as in v118. The legend states the time when it is not now ("Planets shown for 4 March 2027 14:00"). 3-D time controls are Stage 2.
- **Rejected:** a decorative spinning globe. It forces continuous redraws of millions of points purely for animation, which v118 deliberately removed.

---

## 8. Loading and device tiers

### 8.1 Order (what appears when)

| t | What | Network |
|---|---|---|
| 0 (entry) | Canvas, HUD, rail; Earth with the existing land mask; Moon, Sun, planets, orbits (ephemeris); rings; edge spheres. Interactive in under 1 s [E] | none (shell cached) |
| + meta.json, landmarks | Labels for the journey | about 15 KB |
| + Earth colour 2k (phone) or 4k | Globe colour cross-fades in over 400 ms | 0.6 / 2.0 MB |
| + web real t0 + fill t0 (f = 0.05) | The whole-sky web appears (fade-in) | about 11 MB |
| + stars t0, Milky Way, Local Volume, clusters, structures, small bodies | Ordered by the camera's current scale: what the camera is near first | about 6 MB |
| + higher tiers to the device's f | Points fade in per chunk | phone to f = 0.10: about 33 MB in all |

**Indicator:** a thin progress line under the readout plus "Loading galaxies… 9 of 33 MB" while web tiers stream. A layer still loading shows "loading" in the legend. The journey can start at once, because stops beyond the loaded tier simply sharpen as data lands.

**Decoding:** a pool of two module workers (an extension of v118's `desiworker.js`). Each takes one file at a time, transferred in: it decodes UPC1, chunks, shuffles, computes bounds and spacing, and transfers the `Int16Array(4N)` plus a chunk table back. The main thread uploads with `bufferSubData` into a per-layer buffer pre-allocated for the tier's count, in slices of at most 4 MB per frame so no frame hitches [E]. The prototype decoded the 3 M-point DSW2 file in **162 ms on the main thread** (desktop CPU) [M]; a phone is roughly 3–6× slower [E], hence the workers.

### 8.2 Tiers and budgets

**Tier choice.** Start from the form factor: coarse pointer and short side under 500 CSS px means phone; coarse pointer otherwise means tablet; fine pointer means desktop. Safari exposes no memory API, so it is not used. Then adapt:
- **Governor:** if the 90th-percentile frame time over 1 s of interaction exceeds 22 ms, multiply the drawn-point budget by 0.75 (floor 300 k). If it stays under 12 ms for 3 s, multiply by 1.15 up to the tier cap.
- **Memory:** a context loss while active rebuilds the mode one tier lower, once, with the toast "Reloaded the map at lower detail". A second loss exits with v118's toast. The chosen tier and budget persist in prefs per device.

| | Phone | Tablet | Desktop |
|---|---|---|---|
| Sampling fraction f (data A6), fill on | 0.10 | 0.20 | 0.40 (real only: 1.0) |
| Resident web points | 5.2 M | 10.3 M | 20.6 M (16.5 M real only) |
| Web GPU bytes (8 B/pt) | 42 MB | 82 MB | 165 MB |
| Stars, Milky Way, small bodies, clusters | about 5 MB | about 8 MB | about 12 MB |
| Earth texture (RGBA8 + mips) | 11 MB (2k) | 43 MB (4k) | 43 MB |
| Screen buffers (colour + depth, dpr ≤ 2) | 780×1688: 10.5 MB | 1640×2360: 31 MB | 2880×1800: 41 MB |
| HDR (RGBA16F) + depth + exposure, at 0.5× | 4 MB | 12 MB | 16 MB (scale 0.75) |
| **GPU total** | **≈ 73 MB** (cap 110) | **≈ 176 MB** (cap 220) | **≈ 277 MB** (cap 450) |
| Points drawn per frame, moving / at rest | 1.2 M / 2.5 M [E] | 2 M / 5 M [E] | 4 M / all [E] |
| Kernel cap | 6 px | 8 px | 8 px |
| Peak JS heap while loading | ≤ 2 × the largest decoded file (about 15 MB) | same | same |

Justification and status of these numbers:
- The byte arithmetic is exact given data A5/A6.
- The caps are estimates [E]. iOS Safari's WebContent process is killed by memory pressure at limits Apple does not publish, and they vary by device. The sky engine's own WebGL context stays alive beside this one (v118 notes that losing the sky's context is fatal). So the phone cap sits well below what is commonly observed to survive, and the governor plus the tier drop make an overshoot cost detail, not the app.
- **Measured in the prototype [M]:** SwiftShader cost scales with points drawn: 34–58 ms at 0.12–0.46 M points versus 500–760 ms at 3.0–3.3 M (phone viewport, `out/decades.json`), about 0.2 µs per point on a CPU. That shows points dominate. Fill cost is modest at 0.5× HDR, because tablet at 4× the pixels took about 1.4–2× longer.
- **Must be measured on a device:** real frame times, the half-float render target (section 11, R2) and the memory ceiling.

### 8.3 Failure and low-resource behaviour

- **A file that fails** (network, hash mismatch, decode error, simulated-flag disagreement) marks its layer "unavailable" in the legend and is retried on the next entry. Every other layer continues. Losing a higher tier just keeps the lower f.
- **Real/fill at equal f** (data A6): when the fill is on, the engine never loads real beyond the fill's loaded f. With Real-only on, it may continue to the tier cap.
- **Release on exit:** v118's behaviour is kept. The canvas shrinks to 1×1 at once (screen buffers freed); after 15 s every buffer, texture and program is deleted and the context is released. Workers terminate on exit.

### 8.4 Service-worker caching (large files never re-downloaded per visit or deploy)

Observation: at the `integrate-v118` head, `sw.js` is still `dsa-shell-v117` and caches `data/` inside the versioned shell cache (stale-while-revalidate), so every deploy would re-download large data. The brief says v118 moves runtime data to a separate unversioned cache; v119 builds on that and specifies:
- **`universe/<build>/*`** (immutable, build-keyed URLs, data A2): **cache-first** in an unversioned cache `dsa-universe`, keyed by URL. These requests are never revalidated.
- **`universe/meta.json`:** network-first with a cached fallback (offline entry works with the last build).
- **Eviction:** when a new `meta.json` arrives, delete cached entries whose path is not under the new `base`, once the new build's tier 0 is cached. Old builds never accumulate.
- **Progress** comes from streaming `response.body`. No Range requests (the SW bypasses them already for media).
- **If a cache write fails** (quota), keep running from the network and show nothing alarming. The phone total of about 33 MB is far below the per-origin quotas browsers grant.
- `navigator.storage.persist()` is requested on desktop only (iOS ignores it).

---

## 9. Fit with the rest of the app

### 9.1 Entering and leaving

- The dock switch stays (renamed **"Universe map (3-D)"**, owner decision D8) and calls the same `setCosmicWeb(on, {onExit})` entry. That keeps `js/layersdock.js` unchanged except the label.
- All v118 behaviour is kept: `acquireView('cosmos')` eviction, sky-only controls made inert, the dock folded on phones, focus to "Back to the sky", Escape deferring to open dialogs, the release timer.
- **First entry** starts at the Earth globe with the legend open and "Take the journey" offered (decision D1). Later entries resume where the person left off this session.
- DOM ids `#cosmos-canvas`, `#cosmos-legend`, `#cosmos-exit` and `#cosmos-info` are kept, so existing tests and CSS still bind.

### 9.2 Red-light mode

The composite pass outputs luminance in the red channel when `body.red-mode` is set (a uniform, so no extra pass). Bodies use the existing land mask in red, and the HUD uses the app's existing red-mode CSS. This replaces v118's overlay over the canvas, which dimmed but could not remove blue light from the tone-mapped image.

### 9.3 Accessibility

- **Keyboard:** everything (rail rungs are a list of buttons; journey controls; legend switches; cards are dialogs with focus trapping and Escape).
- **A polite live region** summarises the view, debounced 1 s after the scale changes or a flight ends. Example: "Solar System, 10 AU across, centred on Earth. Showing: Sun, Jupiter, Saturn, Uranus." It uses the same visible-label set as the screen.
- **Canvas `aria-label`** describes the gestures.
- **Contrast test** for labels (section 6.2).
- The OS reduce-motion setting is not consulted (owner decision 5). The app's own Animations switch makes flights instant jumps and stops the idle drift, as `motionOK()` does today.

### 9.4 Existing scenarios in tests/browser/run.mjs

| Scenario | v119 change |
|---|---|
| "3-D mode enters and exits, or degrades gracefully without data" | Keep; data check becomes `universe/meta.json`; legend text assertion becomes "Measured" and "Simulated" rows plus credits |
| "on a phone the legend stays clear of Earth, closes, and comes back" | Keep as is (ids kept); Earth position comes from the extended debug hook |
| "sky-only controls are hidden and unfocusable in 3-D, and restored after" | Keep; add the rail and journey controls to the focus walk |
| "three visits leak no canvas, context or buffer" | Keep; extend the counts to all layers, workers terminated, and SW caches holding exactly one build |

`cosmosDebug()` stays as an alias of `universeDebug()` (section 10).

---

## 10. Module structure, shaders and parallel build order

### 10.1 Modules (js/universe/, replacing the single 803-line js/cosmos3d.js)

| Module | Responsibility | Interface (abridged) |
|---|---|---|
| `mode.js` | Lifecycle: enter, exit, release, context loss, chrome; keeps `setCosmicWeb` | `setCosmicWeb(on, {onExit})`, `universeDebug()`, `setReleaseGrace(ms)` |
| `camera.js` | float64 camera, frame state, projection, zoom about a point, fly paths, momentum | `frameState() → FS`, `project(FS, p)`, `zoomAt(x, y, k)`, `flyTo(target) → Flight`, `step(dt)` |
| `input.js` | Pointer, touch, wheel and keys → camera intents; tap and double-tap → pick | `attach(canvas, camera, {onTap, onDoubleTap})` |
| `gl.js` | Context, shared GLSL chunks, programs, screen and HDR targets, exposure, composite, red mode, release | `createRenderer(canvas, tier)`, `renderer.frame(FS, layers)` |
| `layers/points.js` | Lattice point layer: chunks, culling, LOD, kernel, slab, env, simulated style, fade-in | implements Layer |
| `layers/bodies.js`, `orbits.js`, `smallbodies.js`, `rings.js`, `edge.js` | Earth, Moon, Sun and planets; ephemeris orbits; Kepler points; rings; edge spheres | implement Layer |
| `data.js` + `decodeworker.js` + `upc.js` | meta.json, file plan by tier, fetch with progress, worker pool, UPC1 parse (pure; DSW2 kept as a fallback reader) | `plan(meta, tier) → FileJob[]`, events `layerReady`, `progress` |
| `kepler-worker.js` | Small-body positions at a time | `positions(epoch) → Int32Array` |
| `tiers.js` | Initial tier and governor | `initialTier()`, `governor.sample(ms)`, `budget()` |
| `scale.js` | Units, wording, `distance_table` interpolation (pure, unit-tested) | `distText(m)`, `lightText(m)`, `lookback(m)` |
| `hud.js`, `labels.js`, `cards.js`, `legend.js`, `journey.js`, `a11y.js` | Instruments, labels, cards, legend and switches, guided journey, live region | consume FS + label records |

**Layer interface (contract):**

```js
{ id, init(gl), prepare(FS, budget) → {want, bytes}, opaque(FS), light(FS), lines(FS),
  labels(FS) → LabelRecord[], pick?(FS, x, y), dispose(), stats() }
```

**FS (frame state, contract):** `{ eye: f64[3], d, R (row vectors), fx, fy, cssW, cssH, dpr, hdrScale, logD, time }`, plus the helpers `ts(origin, unit)` and `latticeEye(center, step)`.

### 10.2 Shader set

| Program | Purpose |
|---|---|
| `points_lattice` (vs/fs) | int16 lattice exact path; kernel, slab, env, fade-in, kind colour, simulated hollow sprite |
| `points_lattice32` | int32 variant (small bodies, Engine-computed points) |
| `body` | Unit-sphere mesh: lit textured Earth (day side from the real Sun), lit planets, emissive Sun, ring variant |
| `line` | int32 polylines (orbits, schematic dashed outlines) |
| `shell` | Edge and afterglow spheres (limb-brightened, continuous inside/outside) |
| `lum` + `reduce` | Exposure statistic E[L²]/E[L] |
| `composite` | asinh tone map, red-light mode |
| `pick` | Scissored integer-target picking |

### 10.3 Seams and the order of work (six streams, collision-free)

**Week 0, one lead engineer:** fix the five contracts in code with stubs and tests: FS (`camera.js` + the GLSL chunk), the Layer interface, the file plan from `meta.json` (with the data architect), LabelRecord, and `scale.js` wording. Nothing else starts until these merge.

Then, in parallel, each stream in its own files:

| Stream | Builds | Depends only on |
|---|---|---|
| A. Renderer | `gl.js`, `layers/points.js`, exposure, composite, picking | FS, Layer |
| B. Data | `data.js`, `upc.js`, `decodeworker.js`, SW caching, `tiers.js` | file plan |
| C. Near home | `bodies.js`, `orbits.js`, `smallbodies.js`, `kepler-worker.js`, `rings.js`, `edge.js`, the planets.js export | FS, Layer |
| D. Interface | `hud.js`, `labels.js`, `cards.js`, `legend.js`, `a11y.js`, CSS | FS, LabelRecord, scale.js |
| E. Navigation | `input.js`, fly paths, momentum, `journey.js` | camera.js |
| F. Tests | precision, z-order, sweep, labels, journey, tiers, leaks, SW (section 11) | contracts, then each stream |

Integration order: A + C (something to see), then B (real data), then D + E, then `mode.js` wiring (lead). Stream F lands each assertion with the feature it guards.

---

## 11. Test strategy

### 11.1 Deterministic in headless Chromium (SwiftShader WebGL2; CI)

| Test | Assertion (thresholds from the prototype) |
|---|---|
| Precision | Transform-feedback probe of every layer type at each decade and at least four foci: max error < 0.01 px, wobble < 0.005 px (measured ≤ 3e-4) |
| Depth order | Forward/reverse draw of opaque bodies and lines in the 25 scenes: 0 differing pixels |
| No popping | 400-frame sweep: no frame > 3× its neighbours' median change |
| Handovers | At each rung the expected layers are non-zero in `universeDebug().drawn`, the expected labels are present (from `decades.json`) and forbidden ones absent (no Venus at 10⁷ m, no web light at 10⁷ m) |
| Labels | No two visible label rectangles overlap; contrast ≥ 4.5:1 against the pixels beneath |
| Wording | `scale.js` unit tests against the table in 4.2 and data 2.14 (Coma, z = 2, record galaxy) |
| Ladder and journey | Each rung lands at its logD ± 0.01; each fly-to arrives with error < 1e-6 view-widths; the journey completes; any input pauses it |
| Real-only | With Real-only on, rendering only the fill gives a zero exposure statistic; every source-15 chunk draws 0 points; tapping a fill point opens the simulated card |
| Tiers | Viewport and pointer emulation picks phone/tablet/desktop; a forced 30 ms frame time lowers the budget; `WEBGL_lose_context` while active rebuilds one tier down |
| Failure | Route one tier to 404: the mode stays, the legend marks it, other layers draw |
| Leaks | Three visits: no canvas, context, buffer, texture or worker left (extends the v118 scenario) |
| Service worker | Second visit after a simulated deploy (new shell version, same build): zero network requests for `universe/<build>/` files; new build: old entries evicted |

### 11.2 Measurement hooks

`universeDebug()` returns: tier, f, resident points per layer, estimated GPU bytes, drawn points, kernel histogram, exposure, frame ms p50/p90 (from `requestAnimationFrame` deltas), governor budget, layer states (loading, ready, unavailable), visible labels, camera.

A hidden `?udebug=1` overlay prints the same on a device so the owner can read numbers off a phone.

### 11.3 Only on a real iPhone (owner checklist, about 15 minutes)

1. Open the map on the iPhone, then take the journey end to end. Does it ever stutter or pause? (Note the `?udebug=1` frame times at stops 1, 7, 10, 12.)
2. Pinch from the globe out to the edge in one continuous gesture, then back. Do you see any jump, flash or shimmer?
3. Zoom close to the globe and orbit slowly. Do the coastlines, the Moon's orbit line and the label stay perfectly steady?
4. Tap "Slice" at the cosmic-web stop. Do you see walls and voids rather than haze?
5. Toggle "Real data only". Does the grey-violet fill disappear, and can you tell measured from simulated with it on?
6. Leave the map, use the sky for a minute, come back three times, then background Safari for a minute and return. Is the sky still alive, and did the map reload?
7. Turn on red-light mode in the map. Is anything still blue or white?
8. Use the phone on mobile data the first time, then in aeroplane mode the second time. Does the map open offline with the same detail?
9. With VoiceOver on, step through the scale rail and hear the view summary after a flight.
10. Leave it idle for two minutes and feel whether the phone warms (it should not: the loop sleeps).

---

## 12. Staged delivery

**Stage 1, v119 (what honestly meets the owner's request):**
- The engine of sections 2–5 (exact lattices, depth, HDR web with adaptive kernel, slab and Slice, exposure).
- Navigation (orbit, pinch about point, pan, fly-to, Earth button, rail, you-are-here) and the guided journey.
- All instruments and wording; the two edge spheres.
- Labels and cards for every curated list, with GPU picking for anonymous galaxies.
- The live Solar System at the app clock with small bodies; Gaia stars; the Milky Way model; the Local Volume; the full DESI DR1 merged web at the device's f; the simulated fill with its style, switch and cards; clusters and landmarks.
- Progressive loading, tiers and governor; the SW cache; red mode; accessibility; tests.

Reason: each item is one of the owner's sentences ("Earth as the center", "zoom out and see the local group", "the actual cosmic web", "the furthest reaching clusters", "true scale", "traversable"). Without any one of them the request is not met.

**Stage 2, v120–v121:**
- Filament spines (FIL1) drawn as glowing ribbons; void regions; tuned environment weights if Stage 1 tags arrive late.
- 3-D time controls; desktop free-fly (WASD).
- Gaia disc sample; Cosmicflows-4 and the constrained Zone-of-Avoidance layer (data side's Stage 2).

Reason: each depends on data the data side has placed in Stage 2, or adds polish rather than meeting the request.

**Stage 3:** DESI DR2 rebuild (no engine change, by design); optional CMB texture on the afterglow sphere.

---

## 13. Decisions needed from the owner (each with my recommendation)

| # | Decision | Recommendation |
|---|---|---|
| D1 | What the first entry shows | Start at the Earth globe with "Take the journey" offered (not auto-played); later entries resume where you were |
| D2 | Up direction | North celestial pole at every scale (Earth's axis up, as the sky view), not galactic north at galaxy scales |
| D3 | How the web looks by default | Soft focal slab by default, plus a "Slice" toggle for reading filaments (evidence 5.1) |
| D4 | Colour by galaxy type vs by distance | By type (galaxies warm, red galaxies amber, quasars blue); no distance colouring |
| D5 | Fill colour (differs from the data document's "blue-grey") | Desaturated grey-violet at 40% light, hollow sprites close up, so quasar blue stays unambiguous |
| D6 | Solar System time | Live at the app clock; no 3-D time controls until Stage 2 |
| D7 | Minimum device | WebGL2 required (iOS 15+; the sky view's Aladin already requires it); without it the mode shows a toast and stays off |
| D8 | Name in the dock | "Universe map (3-D)" instead of "Cosmic web 3-D" |
| D9 | Units on screen | km, million km, AU, light-years and millions/billions of light-years; no parsecs on screen |
| D10 | Pulling back beyond the edge | Allowed to 3× the edge radius with the explanatory caption (4.3) |

---

## 14. Risks and how the design contains them

| # | Risk | Containment |
|---|---|---|
| R1 | iPhone memory: Safari kills the tab, or the sky's context is evicted | Tiers by f with conservative caps (phone ≈ 73 MB GPU); screen buffers freed at exit; release after 15 s; a context loss drops a tier instead of failing; the governor; on-device check 6 |
| R2 | Half-float render targets not renderable on some iOS version | Detected at start (`EXT_color_buffer_half_float` / `_float`); fallback RGBA8 with linear accumulation, a lower per-point cap and the same exposure loop (the prototype has this path: `halfFloat` false) |
| R3 | SwiftShader evidence does not predict phone speed | Every speed number is marked [E]; the governor adapts; `?udebug=1` and checklist 1 measure on device before release |
| R4 | Filaments still read as haze at phone resolution | Adaptive kernel, slab and Slice (evidence); environment weights; the full DR1 instead of a 16% subsample; spines in Stage 2; honest text that the far web is sparse sampling |
| R5 | Viewer mistakes simulated for real | Separate files and bits that must agree; different hue, lower light, hollow sprites close up; legend row; Real-only switch; explanation card, never an object card; region labels |
| R6 | Environment weights untuned | Tier 0 ships tags early; weights in one table; default 1.0 (no emphasis) if tags are missing |
| R7 | Exposure pumping (brightness breathing while flying) | Statistic insensitive to coverage; 300 ms smoothing; per-point cap; fades divided out; sweep test |
| R8 | Precision regression by a later change (someone uploads float world coordinates) | Rule in 2.2; transform-feedback precision test per layer in CI |
| R9 | Label clutter on a phone | Measured rules (extent window, parent separation, relevance, rank collision, cap of 12); label test |
| R10 | Motion discomfort on long flights | van Wijk path (bounded perceived speed), at most 7 s, eased; any touch stops; the Animations switch makes jumps instant |
| R11 | Parallel streams collide | Five contracts merged first; streams own disjoint files; integration order fixed |
| R12 | Large files re-downloaded, or the cache grows without bound | Immutable build-keyed URLs, cache-first, eviction on a new build, SW test |
| R13 | Data late or partly unavailable (Data Lab intermittent, data R-table) | The engine runs with any subset; the existing `desi_web.bin` can be read through the kept DSW2 reader as a last-resort web layer |

---

## Appendix A. Measurements index (prototype `out/`)

| What | File |
|---|---|
| Decade-by-decade screenshots and HUD state (phone) | `decade-07.png` … `decade-27.png`, `sheet-decades.png`, `decades.json` |
| Tablet and desktop | `tablet-*.png`, `desktop-*.png`, `sheet-tablet.png`, `sheet-desktop.png` |
| Precision (transform feedback) | `precision.json`, `log-precision.txt` |
| Depth order | `log-zfight.txt`, `zfight-*.png` |
| Popping sweep | `sweep.json`, `chart-sweep.png`, `sweep-run.txt`, `sheet-frames.png` |
| Web treatments on real DESI | `sheet-web-{whole,gpc,region,local,close}.png`, `sheet-splat-*.png`, `sheet-final-*.png`, `web-*.png` |
| Journey | `journey-*.png`, `sheet-journey.png`, `log-journey.txt` |

Frame times (SwiftShader, relative only) [M]:

| Viewport | Small scales (0.12–0.46 M points) | Web scales (3.0–3.3 M points) |
|---|---|---|
| Phone 390×844 @2 | 34–84 ms | 550–765 ms |
| Tablet 820×1180 @2 | 62–163 ms | 679–1,187 ms |
| Desktop 1440×900 @1 | 38–67 ms | 332–582 ms |

Sweep with final settings [M] (`out/sweep-run.txt`, `out/chart-sweep.png`): 400 frames over 20.1 decades. Largest frame-to-frame mean change is 14.7 of 255, and the median is 2.5. The worst frames relative to their neighbours are 1.9× at 10^26.90 and 1.6× at 10^26.95 (the edge sphere's limb entering the frame, inspected in `sheet-frames.png`), then 1.5× at 10^7.25 (the globe turning close up). **No frame reaches the 3× pop threshold.** Before the fix in 2.6, the edge crossing gave a single-frame 3.2× pop.
