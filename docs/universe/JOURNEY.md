# One interconnected universe: the journey between scales

Design for decision 26 (owner's words in DECISIONS.md). Read with DECISIONS.md
(it wins), ENGINE-DESIGN.md 2.4 (hand-over rules H1 to H7), 3 (camera), 7
(time), FORMATS.md, and the owner's rulings in DECISIONS.md 30 to 42 (section 6a). Status: approved by the project manager (with the
rulings recorded in section 8). **Paused on 4 December 2026** by the owner's
master specification, whose order of work puts shared foundations (one
application state, typed commands, a scene coordinator and renderer
adapters, the sky-to-map hand-over) first. This design is to be re-read
against that specification before the journey resumes.

## Build status (where the work stopped)

| Item (section 7) | State |
|---|---|
| H7 (`holeUniform`), H8, H9, names that follow visibility | Built, normative (section 1), unit tests plus a GPU twin test (vertex shader output captured) |
| 1. Local Group layer | Built: js/universe/localgroup.js, GALAXY_APPEARANCE; fixture scenario passes; checked on the real build u-20261204-0e0e04b |
| 2. Nearby stars (stars_near) | Built: STAR_APPEARANCE, bubble fade (H4). Full data run clean (47218120465), not yet published when work stopped |
| 2b. Naked-eye stand-in (stars_bright) | Built: builder, contract layer, BRIGHT_STAR_APPEARANCE. Full data run clean (47245653685), not yet published |
| localvolume with the RC3 fill | Built: Andromeda's M_V and size from RC3. Full data run clean (47244519301), not yet published |
| 3. Milky Way: the model (decision 38) or, as a stopgap only, the schematic | Drawing layer built against the contract (js/universe/galaxymodel.js, shaders/galaxymodel.js), proven on the galaxy fixture only: real stars in the stars' style (H1 to H9), simulated ones grey-violet with their magnitude's light times 0.4, removed by real data only, each with a legend line; fades in by eye from home 10^19.0 to 10^19.8 m as the bubble hands over, out at the census (H9). Tier 0 only; regions are the renderer stream's loading work. The schematic stopgap was skipped (allowed above once the model was close): until real data is published the Milky Way's scale shows its marker only |
| Andromeda's model (decision 42); the round glow is its stopgap | Drawing layer built as for the Milky Way, colour through a ramp per `colour_system`, header checked (depth "modelled", band, colour system); legend line "how far each lies in front of or behind the disc is modelled", card line `andromedaDepthLine(depth_pc)` (no card exists yet). The round glow is a layer of its own: it stays until andromeda_stars loads, then is only the census light, cross-fading with the model (H9) |
| The Moon's position (decision 22) | Built: ELP-2000/82 as truncated by Meeus (ch. 47) on TT, IAU 1976 precession to J2000 (js/planets.js). Horizons run 47286279753, 1900-2100: worst 24.8 km in 2000-2050 (was 1,794 km), 65.7 km in 1900-1950; direction within 0.6′ |
| 4. Solar System (bodies, orbits, small bodies, spacecraft) | Built (fixture-proven): true-size lit spheres at the app clock (radii checked against Horizons, run 47287480640), orbit guides, the Sun as an H8 star, small bodies by Kepler at the clock, spacecraft markers, H2/H3 markers. The builders now write the shared formats; clean runs: smallbodies 47287806311 (85,945 bodies), spacecraft 47287810030 (8 items) |
| 5. Earth and Moon globes from real imagery | Built: Earth turned by GMST at the app clock (the sky view's own sidereal time), the Moon with longitude 0 toward Earth (libration not modelled, said in the legend); pictures sampled per fragment by longitude and latitude. Imagery: NASA's hosts are unreachable from the runner (run 47289515600), so the public-domain NASA originals come from Wikimedia Commons, licence, credit and sha1 read in probe run 47291944568: Earth, Blue Marble land surface (8192 x 4096, sha1 2038d723...) scaled to 2048 x 1024, 260,208 bytes; Moon, SVS CGI Moon Kit LROC colour (27360 x 13680, sha1 ad0cce66...) scaled to 1024 x 512, 97,742 bytes. Clean runs 47292152088, 47292406430 (the latter logs the pictures). Not yet published |
| 6. Lift-off and landing | Not started; needs js/app.js and js/viewstate.js (other owners) |
| 7. Ladder, flights (Navigator), "Dive to Earth" | Not started |

**For the renderer stream (galaxy models).** Small edits made in its files so tier 0 draws, for its review:
data.js accepts the format's simulated layers (`SIMULATED_LAYERS`) and names a file by (layer, tier,
region), and `planFiles` leaves region files out; upc.js assigns cls source 10 `phat`; shaders/points.js
gains the appearance flag `simulatedBrightness` (a model's simulated star keeps its magnitude's light in
the simulated colour; the web's fill is unchanged); loader.js decodes `image` jobs. What the models need
from the file plan next: (1) region files of tier 1 and up chosen by the eye: the HEALPix NESTED pixels
(meta.json `healpix_order`, `region`; direction from the SSB, ICRS) within the view and near the eye,
nearest first, for milkyway_* (order 1) while the eye is inside the Galaxy or near it, and andromeda_*
(order 6) while the eye is within about 100 kpc of M31; (2) the layer takes any number of files per tier
(`addPointFile` already does), so they can arrive in any order, and be dropped again when the eye leaves;
(3) a step that loads a real region and its simulated twin together, as the web and its fill do, so a
region never shows a model's stars before the real ones. Nothing in the accumulation buffer is needed:
the models are ordinary photometric point layers.

### Continuation (decision 43 lifts the pause for Earth, the Solar System, the Milky Way and Andromeda)

In this order, each one reviewable push with a fixture scenario and a screenshot looked at; the
specification's rules apply (MASTER-SPEC 0.1, 3.2, 3.3, 8.2, 14), and the PP-01 and PP-06 ledger
rows get evidence as each finishes.
1. **The Moon's position (decision 22).** DONE. The full lunar series in js/planets.js, checked against
   JPL Horizons on a runner with the existing ephemeris check (solsys_ephemeris_check.py). A Moon
   globe in the wrong place is worse than none.
2. **The Solar System scene.** DONE (cards with planet accuracy still to come). The Sun and the planets as true-size lit spheres at the app clock
   (radii re-verified on a runner, with sources), orbits as guides, markers (H2) and collapse (H3).
   Then small bodies and spacecraft, once solsys_adapter.py writes through the shared writers
   (tools/universe/sbf.py, jsonlayer.py) and both builds are rerun on the dev runner.
3. **Earth and the Moon as textured globes.** Freely licensed imagery (NASA Blue Marble Next
   Generation; LRO LROC WAC mosaic): licence and exact source file verified on a runner first,
   modest texture sizes, day and night from the Sun's real direction at the app clock.
4. **The Milky Way and Andromeda models:** a drawing layer to the contract below. Until the data
   exists the schematic and the glow stay as labelled stopgaps.
Waiting on the shared view state and command dispatcher (js/navstate.js, js/commands.js, another
engineer): lift-off and landing, the scale ladder, "Dive to Earth", flights. Out of bounds meanwhile:
js/app.js, js/viewstate.js, js/cameraowner.js, js/search.js, js/tours.js, js/mapentry.js.

### Contract for the galaxy-model builder (what the drawing layer needs)

Proposed by the engine side, to be agreed with the data engineer and recorded in FORMATS.md and
tools/universe/contract.py. It follows FORMATS.md (UPC1, provenance fields, cls agreement rule).

| Layer id | Contents | Simulated | Unit, origin | Attribute blocks (u8, with header attr_scales) |
|---|---|---|---|---|
| `milkyway_stars` | Real Milky Way stars beyond the stars_near bubble (Gaia DR3), each at its measured position | false; every point source gaia_dr3 (6) | pc, SSB | `abs_g`, `bp_rp` (the stars_near scales) |
| `milkyway_sim` | The simulated population where no star is measured, plus the unresolved disc and bulge light as particles | true; every point source 15 | pc, SSB | `abs_g`, `bp_rp`, `comp` (FORMATS: 0 thin disc ... 5 globular cluster) |
| `andromeda_stars` | Real Andromeda stars at their measured sky positions; depth along the line of sight modelled | false; source code for the survey used (a new cls source code, agreed with the foundation) | pc, SSB; lattice centre at M31 | `abs_mag` and `colour` in the band the header names (`band`, `colour_system`), and `depth_pc` (the modelled offset along the line of sight, so a card can say how far it was placed) |
| `andromeda_sim` | Andromeda's simulated population | true; source 15 | pc, SSB; lattice centre at M31 | `abs_mag`, `colour`, `comp` |

- **Real and simulated never share a file.** The header's `simulated` and every point's cls source
  agree (FORMATS.md section 2), so the engine draws the simulated layers in the simulated style and
  "real data only" removes them.
- **Andromeda's depth flag** is carried twice: a top-level header field `depth: "modelled"` with a
  `depth_model` sentence (which disc model, which inclination and position angle, with sources),
  and meta.json's `accuracy` line for the layer. The legend says "Real stars at their measured places
  on the sky; how far each lies in front of or behind the disc is modelled." Cards give `depth_pc`.
- **Tiers and regions (decision 36):** tier 0 of each layer is a light overview (the brightest stars,
  about 50,000 across the four layers), loaded with the map. Further tiers by brightness, each split
  into sky regions (HEALPix, order stated in the header, region id in the meta.json entry), so the
  engine loads the regions near the eye. All tiers of a layer share one lattice (U5). Int16 at 1 pc
  reaches 32.8 kpc from the lattice centre: centre milkyway_* on the Galactic centre and andromeda_*
  on M31.
- **Overlaps (H7):** milkyway_stars leaves out the 100 pc of stars_near and the stars of stars_bright;
  milkyway_sim exists only where the real stars are incomplete (completeness map in the builder,
  stated in the header).
- **Counts:** about one million real stars across milkyway_stars and andromeda_stars (decision 23),
  chosen as the best measured and brightest; the builder writes so that more real stars can be added
  as further tiers without changing the format.
- **What the engine adds:** H1 to H9 as for stars; the Andromeda layers' light uses the header's band
  through a colour ramp declared per `colour_system`. Adding a new band is a small appearance change,
  not a format change.

WebKit (the engine of the owner's iPhone): the Local Group scenario failed there only, reading the
LMC at 44. Settled: it was the measurement, not the layer. A page screenshot of a WebGL canvas without
preserveDrawingBuffer captured the cleared buffer on WebKit once the render loop slept. Read from the
drawing buffer right after drawing (`universeReadPixels`, mode.js), WebKit gives LMC 639 and Andromeda
115 at the same place as Chromium's 641 and 115 (Checks 47283270007). A raster test (dots of 4 to 32 px
carry 0.985 to 1.042 of their expected light on both engines) and the GPU twin test back this. Map
scenarios read pixels through that hook, never through screenshots. Left as a check for the owner's
iPhone: the map stays drawn while idle (real browsers keep the presented frame; only the test capture
lost it).

Known open points for whoever resumes:
- The H8 exposure curve was re-checked on the real stars (build u-20261204-414e5a1): from Earth the sky
  reads as the naked eye's; the bubble from outside is a rich cloud; Andromeda is named and bright at
  the Local Group's scale. One anchor changed: at the nearby-star scale (10^17.3 m) the limit is now
  magnitude 11 (was 8), so the nearest systems, mostly faint red dwarfs, show there.
- On the real build the 13 Mpc Local Volume sphere (H7) reads as *emptier* than the surveys around it at
  10^24.3 m, not denser. Compare count densities inside and outside 13 Mpc and tune the H9 census before calling
  the T5 hand-over finished.
- Galaxies are round glows (shape and orientation not drawn). The shared sprite's Gaussian is cut at exp(-3),
  visible on very large glows (the LMC close up). Globular clusters in localvolume are drawn as amber galaxy points.
- Tests may serve another data folder via `UNIVERSE_DATA_DIR` (tests/browser/run.mjs; never set in CI). That is how
  the real build was looked at here.

## 0. The idea in five lines

1. There is one world (geocentric ICRS, float64 metres), one camera and one
   clock. The seven scales are distances on that camera's zoom, not modes.
2. What you see changes only through the shared rules in
   js/universe/handover.js: true size (H1), markers for things too small to
   see (H2), children collapsing into parents (H3), regions fading by where
   the eye is (H4), background falloff (H5), half-decade minimum fades (H6),
   masked overlaps (H7), plus two new shared rules below (H8, H9).
3. The sky view is the "Earth's surface" end. Pulling back past the whole
   sky lifts off into the map; landing returns you to the sky.
4. Every layer says what it is: measured, computed from measurements,
   modelled, schematic or simulated. Its legend line is shown while the layer
   is visible on screen, and not otherwise.
5. Where data is deferred (decision 24) the scale gets a stand-in that is
   labelled as one and can be swapped out without changing anything else.

## 1. Two new shared rules (normative; handover.js, GLSL twins in shaders/chunks.js)

Approved by the project manager. The code is the reference; the browser
scenario "the GPU twins of H8 ... H9 and H7" proves the GLSL matches it.

- **H8 Apparent brightness.** A source of absolute magnitude M at distance r
  from the EYE (not the focus) has m = M + 5 log10(r / 10 pc)
  (`apparentMagnitude`). The camera's exposure is a limiting magnitude
  m_lim(d) (`magLimit`), piecewise linear in log10 d through the anchors of
  `EXPOSURE_CURVE`: the naked eye's 6.5 up to 10^15 m, then deeper with
  scale, at most `MAX_EXPOSURE_SLOPE` = 5 magnitudes per decade (so nothing
  switches, H6). Light = clamp((m_lim - m) / `MAG_RANGE`, 0, 1) with
  MAG_RANGE = 8 (`apparentLight`): linear in magnitude, as a star chart.
  - A brighter source is a larger dot: 1 + 2 light^2 times the point size
    (`apparentSizeScale`).
  - A source drawn wider than a point because it is resolved (H1: a galaxy's
    true size) keeps its surface brightness: its magnitude per sprite is
    raised by 5 log10(sprite / point).
  - H5 does not apply to these sources: H8 already dims them with distance.
  - Used by the nearby stars (abs_g) and the Local Volume (M_V); the Sun as
    a star joins with the Solar System step.
  - The anchors were set on the fixture and re-checked on the real star and
    galaxy build u-20261204-414e5a1 (the nearby-star anchor deepened to 11).
- **H9 From luminosity to census.** The surveys give positions with no
  luminosity, so the web draws each galaxy with equal light. A layer with
  luminosities blends from H8 light to the web's light per point over log10 d
  23.5 to 24.0 (`censusWeight`), so the Local Volume becomes part of the same
  web texture.
- **H7, made concrete (`holeUniform`).** A point layer may be given a sphere
  it leaves empty. The survey web leaves the Local Volume's stated sphere
  (`outer_radius_Mpc`, 13 Mpc) to the measured distances; a build that states
  no radius cuts nothing.
- **Names follow visibility.** A marker with a known magnitude is named only
  while it draws at `NAME_MIN_LIGHT` or more (markers.js), so labels never
  float over galaxies too faint to see at the current scale.

No layer may add a distance test of its own (layer.js rule 2). Every fade
below names its rule and range.

## 2. The seven scales and their camera distances

The ladder (decision 19) has one rung per owner scale. "Camera distance" is
log10 of d in metres, with focus Earth unless stated.

| Rung | Camera distance | What fills the view |
|---|---|---|
| Earth's surface | (the sky view) | the sky, from where you stand |
| Solar System | 12.85 (about 50 AU) | Sun, planets on their orbits, belts |
| Nearby star systems | 17.3 (about 6 light-years) | the nearest stars as a 3-D cloud |
| Milky Way | 20.9 | schematic Galaxy, its centre, the star bubble as a dot |
| Local Group | 22.75 | Milky Way, Andromeda, their satellites |
| Cosmic web | 25.75 | walls and filaments of the surveys |
| Observable universe | 27.0 | the web inside the edge spheres |

Between rungs the zoom is continuous; the rail's gold marker moves with it.

## 3. Transitions

Each table: before, during, after; what changes and why; data; honesty.
Fade ranges are camera distances (log10 m) unless "eye from X" (H4).

### T1 Earth's surface <-> Solar System

| | On screen |
|---|---|
| Before | The sky view (Aladin) at its widest, horizon drawn, at the app clock. |
| During | Lift-off (section 4): the eye rises from the ground; the globe's limb is the horizon, then curves into a ball. At 7.35 the textured, lit, rotating globe; at 9.05 Earth and Moon as two lit globes, Moon in its real phase; by 11 both are dots with markers; planets' markers and orbits appear. |
| After | Solar System: the Sun (true size, here under a pixel, so a bright point with its marker), eight orbits, planets as markers, asteroid belt and Kuiper belt as faint points, spacecraft markers. |

- Fades: globes are true size always (H1); each globe's marker appears below
  6 px and is gone by 12 px (H2): on a 390 px wide phone, Earth's marker
  fades in over 8.76 to 9.06, the Moon's over 8.19 to 8.49. The Moon's marker
  collapses into Earth's as their separation falls from 30 to 14 px (H3),
  over 9.84 to 10.17. Orbit
  lines live in a size window (sizeWindowAlpha, 45 to 1,100 px radius).
  Small bodies are a region layer: fade in by eye from Sun 11.4 to 11.9 (H4),
  so they are not drawn over the Earth and Moon views.
- Why: apparent size. Earth is 12,742 km across, so at 30,000 km it fills the
  screen and from 1 AU it is a fraction of a pixel.
- Time: Sun, Moon, planets, Earth's rotation (sidereal time) and small bodies
  are computed at the app clock: the same instant as the sky view. Recomputed
  when the clock changes (at most twice a second during playback), never per
  frame. No time controls in the map; the legend says the date when it is
  not now (ENGINE-DESIGN 7).
- Data:

| Feeds | File / source | State |
|---|---|---|
| Sky | existing HiPS surveys | exists |
| Earth texture | `earth_color` image from NASA Blue Marble (2002) via Wikimedia Commons, public domain | built: tools/universe/builders/globes.py, 2048 x 1024, 260,208 bytes; the fixture keeps the Natural Earth land mask (128 x 64) |
| Moon texture | NASA LRO LROC WAC colour (NASA SVS CGI Moon Kit) via Wikimedia Commons, public domain | built: `moon_color` image layer (contract.py, FORMATS.md 4), 1024 x 512, 97,742 bytes |
| Sun, Moon, planets | js/planets.js at the app clock | exists; measured errors: Moon up to 1,794 km (1.03 Moon radii), Jupiter 0.93 million km, Saturn 3.05 million km (run 47071972608) |
| Body radii, Moon orientation | solsys_facts.json | **new data**: the file was cut to defined constants; radii (IAU WGCCRE 2015, Archinal et al. 2018) must be re-verified on a runner. Until then only Earth (units.js) and the Moon need a radius; the planets are markers only |
| Orbits | sampled from js/planets.js over one period, int32 lattice 1e-5 AU about the Sun | engine-computed |
| Small bodies | smallbodies.bin (SBF1), Kepler-solved in a worker | **build run**: full build ran (85,942 bodies) on the pre-foundation adapter; rerun and commit |
| Spacecraft | spacecraft.json | **build run**: built; rerun and commit |

- Honesty: Earth "Satellite pictures stitched into one cloud-free view; the
  day side faces the real Sun at the time shown". Moon "Real surface
  (Lunar Reconnaissance Orbiter); the slight rocking (libration) is not
  shown; position within about 1,800 km" (the last clause until the Moon fix
  of decision 22 lands, then the measured figure). Planets' cards "Position
  computed from its orbit, good to about N km" with N from the ephemeris
  check. Small bodies "Computed from each body's measured orbit".

### T2 Solar System <-> Nearby star systems

| | On screen |
|---|---|
| Before | Solar System as above, with the stars all around as in the sky. |
| During | Orbits shrink below their size window and fade; planets' markers collapse into the Sun (H3, from about 13.5); the belts fade out by eye from Sun 14.5 to 15.5 (H4); the Sun's disc goes sub-pixel and its marker takes over (H2), then the Sun is drawn as a star like the others (H8). Nearest stars separate from the background into a 3-D cloud as you move: parallax you can see. |
| After | The Sun among its neighbours: Alpha Centauri, Barnard's Star, Sirius and the rest, with named markers, colour from measured colour. |

- Why: apparent size, then brightness. From 1 light-year the whole planetary
  system is under a pixel and the Sun is a bright star.
- Data: `stars_near` t0 (Gaia DR3 + Hipparcos: every star within 100 pc
  with M_G < 8, and every star within 20 pc; about 48,300 stars, abs_g and
  bp_rp per star): **build run** needed (fix in 1527dc3 not yet run in
  full). `stars_named` (IAU names, from the IAU-CSN list): **new builder**,
  deferred by the data team. The layer reads it as soon as it exists (the
  fixture's five names prove the path); until then the real map names no
  stars.
- Light-travel: stars are at Gaia positions for epoch 2016.0; the readout
  gives the light time ("Light takes 4.2 years").
- Honesty: see section 6 (the nearby-star stand-in).

### T3 Nearby star systems <-> Milky Way

| | On screen |
|---|---|
| Before | The star cloud around the Sun, 326 light-years in radius. |
| During | The bubble's stars dim with distance (H8) and the bubble fades as a region by eye from Sun 19.3 to 20.1 (H4, ENGINE-DESIGN 2.4); the Milky Way schematic fades in by eye from Sun 19.0 to 19.8, with a hole of 100 pc around the Sun (H7) so nothing is drawn twice. The Sun's marker becomes the "you are here" ring. |
| After | The schematic Galaxy seen at an angle, the centre marked 26,700 light-years away, a ring where we are. |

- Why: completeness, said plainly. The real data ends at 326 light-years;
  beyond that the stars are not measured here, so the bubble hands over to
  the schematic. The H4 fade, not the edge of the data, is what you see.
- Data: the schematic is engine-drawn (no file): a unit disc mesh local to
  the Galactic centre, in the Galactic plane (meta.frames.icrs_to_galactic,
  an IAU definition), centre at RA 266.4050, Dec -28.9362, 8.2 kpc (GRAVITY;
  already in markers.js). Its radial falloff and bulge size are **new data**:
  two values with citations to be added to meta.json `constants` by the data
  engineer and checked (candidate source: Bland-Hawthorn & Gerhard 2016,
  ARA&A 54, 529). The fixture's milkyway_model.upc is NOT used (decision 24:
  nothing may depend on the deferred model).
- Honesty: section 6.

### T4 Milky Way <-> Local Group

| | On screen |
|---|---|
| Before | The schematic Galaxy; the Magellanic Clouds already visible beside it as glows (H8, H1 size). |
| During | The Galaxy shrinks to a marker (H2, "Milky Way"); Andromeda, Triangulum and dwarfs brighten into view as the exposure follows the scale (H8); satellites' labels collapse into their host (H3; LVDB gives each galaxy's host). The far web fades in by eye from the Galactic centre 21.15 to 21.75 (existing). |
| After | The Local Group: Milky Way and Andromeda 2.5 million light-years apart, with their satellites. |

- Why: brightness and apparent size. Each galaxy is drawn with its measured
  luminosity (M_V) and measured half-light radius (H1: a glow that grows as
  you approach, the same light spread wider).
- Data: `localvolume.json` (LVDB v1.1.3, 1,139 galaxies to 12.8 Mpc with
  measured distances, CC0): **built** (run 47075425312), needs committing
  into a production build under universe/<build>/. The engine turns
  `xyz_Mpc` into an int32 lattice (step 1 pc about the SSB) for the point
  path; no float world coordinates.
- Light-travel: "Its light left 2.5 million years ago" (distance = light
  time here; no redshift, ENGINE-DESIGN 4.2).
- Honesty: cards give the distance method and reference from LVDB
  (`dist_method`, `dist_ref`); a type marked `kind_inferred` says
  "type inferred". Andromeda: section 6.

### T5 Local Group <-> Cosmic web

| | On screen |
|---|---|
| Before | The Local Group's galaxies as individual glows. |
| During | Individual glows fall below the sprite kernel (H1) and their light changes from luminosity to census (H9, 23.5 to 24.0); the survey points beyond 13 Mpc carry on the same texture; labels for the Virgo Cluster, Laniakea and clusters appear (existing markers). |
| After | The web: walls, filaments and voids, Earth's ring at the centre. |

- Overlap: inside 13 Mpc the Local Volume's redshift-independent distances
  replace the surveys' redshift distances (peculiar motions dominate there),
  so web points within 13 Mpc of the SSB are masked in the shader (H7).
  Risk: LVDB is deeper than the surveys, so the 13 Mpc sphere could read as
  an overdense ball in census light. Test: the sweep's pop check plus a
  count-density comparison inside and outside 13 Mpc on the fixture and the
  real build; if it shows, H9 counts only Local Volume galaxies brighter
  than the surveys' limit at that distance (a cut measured, then fixed).
- Data: web_real (exists, committed), web_fill (fill engineer), clusters,
  structures, landmarks (exist).
- Honesty: existing legend lines; the fill is grey-violet and labelled.

### T6 Cosmic web <-> Observable universe

Exists (v119): the edge spheres fade in from inside over d/R 10^-2.2 to
10^-1; web exposure falls as d^-1.5 (scene.js); pulling back beyond the edge
shows the caption "a view no one can have". Nothing new except the ladder
rung and the legend's per-scale lines. Wording (decision 34): the edge sphere
stays at its true distance and is described as the calculated limit of what
light has had time to reach us, a model, not a wall and not the edge of the
data. The simulated fill is on by default and always labelled (decision 31).

## 4. The sky end: lift-off, landing, the switch

**Lift-off (sky to map).** In the sky at its widest field (180 degrees, or
300 inside), a further pull of 1.5x within 0.6 s (pinch, wheel or "-")
starts it. The map opens with:
- the eye 100 m above the observer's location L at the app clock (the
  location the sky already uses, coarsened as observer.js does). Without a
  location: L is the point of Earth where the sky's view centre is
  overhead, and the readout says "Above the place where this sky is
  overhead". No coordinates are shown;
- looking along the sky's view centre v, up = north celestial pole (both
  views share it), field of view equal to the sky's, capped at 100 degrees;
- the same stars in the same places (the star layer seen from Earth) and the
  globe's real limb as the horizon. The hand-over is an explicit dissolve
  (decision 40): sky and map cross-fade over 400 ms (ARRIVAL_FADE_MS), never
  a cut. The two projections differ at the edges; the centre matches.
- A small label that is always visible says which view this is: "Observed
  sky" in the sky view and "3D map" in the map (decision 40). It changes at
  the midpoint of the dissolve.
Then one flight of about 2.5 s: altitude rises logarithmically from 10^2 to
10^7.5 m along L's vertical; the camera turns from v to look down at Earth
(between 20% and 70% of the flight); the field eases back to 40 degrees.
It ends at the Earth view with L facing you. Any touch stops it where it is.

**Landing (map to sky).** The exact reverse, to (L, v): L is the lift-off
point of this session, else the observer's location if known, else the
point of Earth facing the camera; v is the lift-off direction, else L's
zenith. A round trip sky -> map -> sky therefore returns to the same view.
Started by the "Earth's surface" rung, by "Land" (below), or by pinching in
on the globe past its closest view (1.15 radii) by a further 1.5x.

**The Sky | Universe switch** stays as the shortcut: Universe opens the map
where decision 5 and 25 say (whole universe, or located on the sky's
object); Sky returns at once. Neither travels through the scales.

**"Dive to Earth"** (the always-visible Earth button, decision 5): one
van Wijk-Nuij flight (ENGINE-DESIGN 3.3, up to 7 s) to the Earth view with
L facing you. At the Earth view the button reads "Land" and lands.

**Ladder.** Seven rungs (section 2), one tap each = one flight, focus
Earth. The gold marker shows the live zoom; the nearest rung's name stays
beside it. "Earth's surface" lands. Keys: PageUp/PageDown step a rung.

**Contracts this needs (mine to change, in js/universe and js/types):**
View gains an optional `fovDeg` (default 40; only lift-off and landing vary
it); the camera allows an eye down to 10 m above the Earth's surface when the
focus is not Earth (today the clamp is 1.15 radii from a focused body); a
Navigator (flights) per the existing typedef. **In files I do not own:** a
small sky hand-off module (e.g. js/skylink.js) that the app registers the
sky engine with, giving `skyView()` = {ra, dec, fov, observer} and
`showSky({ra, dec, fov})`; the over-pull detection in js/viewstate.js; and
the registration call in js/app.js (after the standards split).

## 5. What is measured, modelled or simulated, and how the viewer is told

| Scale | Measured | Computed / modelled | Simulated | Told by |
|---|---|---|---|---|
| Sky | survey imagery | | | sky's existing credits |
| Earth, Moon | imagery, coastlines | rotation, lighting, positions (app clock) | | legend line, card |
| Solar System | orbits of small bodies, spacecraft tracks | planet positions (approximate theory), sizes | | card with accuracy |
| Nearby stars | positions, distances, brightness, colour (Gaia, Hipparcos) | colour-to-RGB | | legend line, readout, card |
| Milky Way | centre position and distance, disc plane | **schematic** shape | | on-map label "(schematic)", legend |
| Local Group | positions, distances, M_V, sizes (LVDB) | glow shape (round) | | legend, card with distance method |
| Cosmic web | positions from redshifts | distances from cosmology | fill | existing legend, grey-violet fill |
| Universe | | edge spheres (Planck 2018) | | existing caption |

The legend becomes "What you see now": one line per layer whose opacity is
above zero this frame, worded from meta.json `accuracy`. A stand-in's line
is never hidden while the stand-in is on screen.

## 6. Minimum honest stand-ins

**Nearby stars** (the real Gaia/Hipparcos subset, not the deferred million):
the about 48,300 stars of stars_near t0, each at its measured position with
its measured brightness and colour. Legend and the readout's second line
while the bubble is in view: "Measured stars: every star within 65
light-years, and the brighter stars out to 326 light-years (Gaia,
Hipparcos). Most stars are fainter and are not drawn yet." Card per star:
distance, "Light takes N years", source.

**Milky Way: a stopgap, not the plan.** Decision 38 brings the detailed
Milky Way model back, and decision 42 brings Andromeda's back too: about one
million real stars across the two models, the rest simulated and labelled
(decision 23). The plan for this scale is therefore the
milkyway_model layer (DATA-DESIGN; the fixture already has a
milkyway_model.upc), with the H4/H7 rules of T3 unchanged: the model fades in
by eye from the Sun and leaves the 100 pc around the Sun to the measured
stars. The engine-drawn schematic below is only a stopgap until that data
exists: one desaturated warm-white, no spiral arms, no stars, plane and
centre only. Label on the map at the centre: "Milky Way (schematic)".
Legend: "Schematic of our Galaxy: the position of its centre (26,700
light-years away) and the tilt of its disc are measured; its shape here is
approximate. Its stars are not drawn yet." Skip the schematic if the model
is close.

**Andromeda: a stopgap, not the plan.** Decision 42 brings Andromeda's
detailed model back. The plan is a model whose real stars sit at their
measured sky positions, with depth along the line of sight marked as
modelled (no individual distances exist), and the rest of its stars a
simulated, labelled population. Like the Milky Way model it fades in by the
shared rules (H1 true size, H4 by eye, H8 brightness). The round glow built
now (measured position, distance and brightness; size and brightness from
RC3) is the stopgap until that data exists. Card while the glow is shown:
"Real position, distance and brightness; drawn as a glow until its model is
built."

**The other Local Group galaxies:** round glows of measured size and
brightness (built). They are the design, not a stopgap: decision 21 names
only the major nearby galaxies for models.

## 6a. Owner's rulings since this design (decisions 30 to 42) and where they land here

- **30, motion:** animations stay always on; the OS reduce-motion setting is
  not consulted. Lift-off, landing, the ladder's flights and every fade here
  run in full for everyone.
- **31, fill:** on by default and always labelled (T6, section 5).
- **34, edge:** reworded as a calculated limit, a model (T6).
- **35, units:** light-years by default, with a unit setting for parsecs and
  scientific notation to come. All wording here is in light-years; the
  readout and cards must take the unit from that setting when it exists
  (scale.js is the one place to change).
- **36, loading:** a light overview first, the rest on demand, within the
  specification's memory and frame-rate budgets. For the layers of this
  design:
  - Already light enough to load whole as the overview: localvolume
    (about 0.66 MB JSON), stars_bright (47 KB), stars_named, spacecraft,
    landmarks.
  - Need tiers by brightness: stars_near. Its t0 (48,304 stars, 0.37 MB) is
    the overview; the rest of the measured stars within 100 pc (about
    310,000) become further tiers loaded when the camera is among them.
  - Need regions and level of detail: the Milky Way and Andromeda models
    (about one million real stars across the two, decisions 38 and 42), by
    sky region and brightness tier, loaded by where
    the eye is. smallbodies (about 1.4 MB) may load on approach to the
    Solar System scale rather than at entry.
  - Already tiered: web_real and web_fill.
  - The load order follows the camera's scale (ENGINE-DESIGN 8.1): what the
    camera is near loads first.
- **37:** the Map of the universe replaces the cosmic web (js/cosmos3d.js)
  when it is released to everyone. Nothing here depends on the old mode.
- **38 and 42, Milky Way and Andromeda:** both detailed models are back,
  about one million real stars across the two, the rest simulated and
  labelled. For Andromeda, depth along the line of sight is marked as
  modelled. The Milky Way schematic and Andromeda's round glow are stopgaps
  (section 6).
- **40, sky and map:** continuous travel with an explicit dissolve at the
  hand-over and an always-visible "Observed sky" / "3D map" label (section 4).

## 6b. The specification's order of work (MASTER-SPEC.md 3.4) and the parts of this design each step implements

1. **State and adapters, with deterministic math tests.** The camera
   contract changes of section 4 (View.fovDeg, the eye allowed down to the
   surface), the Navigator flights, and the ladder and "Dive to Earth" as
   typed commands on the shared application state. H1 to H9 are already
   pure functions with unit tests and belong in those math tests.
2. **Sky to 3-D hand-off (the first vertical slice).** Section 4 whole:
   lift-off, landing, the dissolve, the "Observed sky" / "3D map" label, the
   switch as shortcut, the sky hand-off module with skyView()/showSky(), and
   the over-pull gesture. It also needs the star layer seen from Earth for
   the dissolve to line up (built), including the naked-eye stars (built).
3. **Solar System and curated nearby targets.** T1 (Earth and Moon globes,
   the Moon position fix first), T2 (Sun, orbits, planets as true-size lit
   spheres, small bodies after the foundation-writer switch, spacecraft) and
   stars_named. Time sync at the app clock (section T1).
4. **Measured Local Group and permitted star data, with sparse or partial
   coverage indicators.** T3 and T4 as built: localvolume (with RC3),
   stars_near, stars_bright, H7, H8, H9. Coverage indicators still to add:
   the bubble's edge said in the legend while it fades, and a per-star mark
   for poor distances (stars_bright's dist_quality).
5. **Scale-dependent LOD, scene breadcrumbs, transition tuning, optional Milky
   Way schematic.** The ladder as breadcrumbs (section 2), re-checking the
   H8 exposure curve and the H9 census on real data (Build status), the
   tiers and regions of 6a, and the Milky Way and Andromeda: the models per decisions 38 and 42, the
   schematic only if the model is not ready.
6. **Deep-cosmos data and scale tools; repeat entry and exit stability.** T5
   and T6 and the upper rungs of the ladder; the 13 Mpc density comparison.

The specification puts the Local Group (its step 4) after the Solar System
(its step 3). The parts built here inward from the web stay valid. They are
proven on the fixture and do not depend on the steps before them.

## 7. Build order (step 2), each one push with a browser scenario on the fixture and a screenshot

1. Local Group layer (localvolume, H8, H9, H7 mask, host collapse).
2. Nearby stars (stars_near, H8, H4 bubble fade, named markers).
3. Milky Way schematic.
4. Solar System (Sun, orbits, planet markers, small bodies worker,
   spacecraft) at the app clock.
5. Earth and Moon globes (fixture texture first; real imagery when the data
   lands).
6. Lift-off and landing (needs the standards engineer's splits and the
   sky hand-off module).
7. Ladder as the zoom control, Navigator flights, "Dive to Earth"/"Land".

Each new module joins jsconfig.json's type check, the service worker's
SHELL list and the modulepreload rules; the sweep test (no frame above 3x
its neighbours) is extended down to 10^2 m.

## 8. Open questions for the owner (each with my recommendation)

1. **Ladder rungs.** Exactly your seven, or ten with Earth, Moon's orbit and
   Virgo? *Recommend your seven; the globe is reached by "Dive to Earth".*
2. **Bright stars beyond 326 light-years** (Rigel, Betelgeuse, Deneb) are
   missing from the map's stars, so at lift-off the sky has stars the map
   lacks. *Recommend a small extra layer of every naked-eye star from
   Hipparcos (about 5,000) with distance quality flagged. It is not part of
   the deferred million.*
3. **Lift-off gesture.** Keep pulling past the widest sky, or a button?
   *Recommend the gesture, with the switch as the shortcut.*
4. **Landing place without a shared location.** *Recommend the point of
   Earth facing the camera; never ask for location just for this.*
5. **Planets.** True-size plain lit spheres (no imagery), or pictures as for
   Earth and the Moon? *Recommend plain spheres now, labelled "surface not
   drawn"; decision 21 names only Earth, the Moon and galaxies.*
6. **The Moon's position fix** (approved, decision 22) before the Moon
   globe? *Recommend yes: the full Meeus chapter 47 series, checked against
   Horizons with the existing ephemeris check script.*
7. **Milky Way schematic size values.** *Recommend the data engineer adds
   the disc falloff and bulge size with citations; until then the schematic
   shows only the plane and the centre.*

**Rulings (project manager, 3 December; working assumptions put to the
owner, built so that a change of mind is a small change):** 1 the seven
scales in the owner's words; 2 yes, a separate naked-eye Hipparcos stand-in
layer with distance quality flagged; 3 the over-pull gesture, impossible to
trigger by an ordinary zoom-out, with a "keep pulling to leave Earth" hint
and a settle-back on early release; 4 land under the point facing the
camera; 5 true-size lit spheres, labelled; 6 fix the Moon first, checked
against Horizons on a runner; 7 plane and centre only until two cited values
are verified on a runner.
