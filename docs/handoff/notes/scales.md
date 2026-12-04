# Running note: one interconnected universe (scales)

## RUN 3 (4 Dec, after decision 43): continuation
- Step 1 Moon: DONE 1471f1c. Meeus ch. 47 (ELP-2000/82, 60+60 terms), TT, IAU 1976 precession. Unit test vs Meeus
  example 47.a seen failing first. Horizons run 47286279753: Moon worst 24.8 km 2000-2050, 65.7 km 1900-1950 (TT before
  1972 approximated), direction <= 0.6'. Planets (JPL approximate elements): Saturn up to 8.0e6 km, Jupiter 1.9e6 km
  over 1900-2100: to be stated in cards.
- Step 2 Solar System: DONE d302dba (bodies, orbits, H2/H3 markers, Andromeda-over-M110), eedf7fc (small bodies,
  spacecraft). Radii vs Horizons: run 47287480640 all 11 within 0.5%. Shared-writer switch 45f6c67; clean runs to
  publish: smallbodies 47287806311 (85,945 bodies, 1,394,020 B, sha256 94080f711e161bf9), spacecraft 47287810030
  (8 items, 5,268 B, sha256 a83d524642acdd09).
  Scenario "universe map: the Solar System at the app clock: ..." passes (Chromium); screenshots in scratchpad/scales/shots:
  solar-system.png, jupiter.png, earth-moon.png, outer-solar-system.png.
- Exposure re-check on the real stars: done (17.3 anchor 6.5 -> 11). Three fixes done (far bodies not named
  outside the scene, SCENE_DEPTH; the Sun keeps its name to logD 15.5; planet accuracy in the legend).
- Step 3 globes: DONE 830991f, 77f3302, ece74f4, e484c3c.
  Engine: Earth turned by GMST (earthRotation), Moon longitude 0 toward Earth (moonRotation, no libration);
  texture sampled per fragment from the body-frame normal (no float attribute but aPos; textureGrad seam fix).
  Imagery: NASA hosts unreachable from runner (47289515600: Errno 101). Wikimedia Commons probe 47291944568:
    earth_color: File:Whole world - land and oceans.jpg, 8192x4096, 6,121,672 B, sha1 2038d723..., Public domain,
      NASA Visible Earth Blue Marble -> earth_color_2048.jpg 2048x1024, 260,208 B, sha256 a7d2bf4ba0129945...
    moon_color: File:CGI Moon Kit - Lroc color poles.tif, 27360x13680, 518,090,428 B, sha1 ad0cce66..., Public
      domain, NASA SVS 4720 -> moon_color_1024.jpg 1024x512, 97,742 B, sha256 0de2cc92ac28ae19...
    TOTAL 357,950 bytes. Clean runs 47292152088 and 47292406430 (latter logs base64; READY TO PUBLISH: reuse_runs
    47292406430). Pipeline dev build 47292755399 -> u-20261204-d444c1e validated (credits nasa_blue_marble,
    nasa_svs_moon_kit). Pillow 12.0.0 pinned with hashes (builders/requirements-globes.txt).
  For the renderer engineer: loader.js gained one branch, format 'image' -> createImageBitmap(blob,
    {imageOrientation:'none'}); mode.js routes image jobs to scene.addPicture.
  Screenshots: scratchpad/scales/shots/real-earth-europe.png, real-earth-americas.png (actually Africa at dusk,
    14:00 UTC 4 Dec), real-moon-full.png, real-moon-quarter.png, earth-globe.png (fixture).
- Step 4 galaxy models: committed 6d36eeb (push held until 08:50 UTC for the v124 release; then pull --rebase, push).
  galaxymodel.js + shaders/galaxymodel.js; tier 0 only; fixture tests/fixtures/universe-galaxy; scenario
  "universe map: the Milky Way and Andromeda models: ..." passes on Chromium (WebKit not available locally).
  Renderer-stream files touched (minimal, recorded in JOURNEY.md "For the renderer stream"): data.js
  (SIMULATED_LAYERS, (layer,tier,region) identity, region files not planned), upc.js (source 10 phat),
  shaders/points.js (simulatedBrightness flag), loader.js (image, earlier).
  Needs from the file plan: region files by eye (HEALPix nested, nearest first; milkyway order 1 inside/near the
  Galaxy, andromeda order 6 within ~100 kpc of M31), many files per tier per layer, real+sim region twins in one step.
  Schematic stopgap NOT built (JOURNEY allowed skipping); Andromeda glow is layer 'andromeda_glow', retires to
  census when andromeda_stars loads. Screenshots: shots/galaxy-mw-face.png, galaxy-mw-centre.png,
  galaxy-m31-face.png, galaxy-m31-earth.png (fixture, synthetic).
  Solar legend shortened; web paragraph hidden while the Solar System is in view (legend < 0.45 of 844 px).
  Solar System scenario now pins the app clock at 2026-12-04T07:00Z (Moon framing was time-dependent).
- PUSHED 29a0595 (on v124 aba706f): galaxy models 15a7485, legend ab8f256, Moon-label fix 29a0595.
  Moon-label cause: product bug (greedy placement dropped the Moon when its label box overlapped "Earth"'s by ~1 px,
  from ~09:00Z 4 Dec); placement now tries right/left/right-up/right-down and avoids other dots. Unit case at
  07/08/09/12Z; scenario pinned 2026-12-04T09:00Z, passes pinned at 07/08/09/12Z.
- Next run (PM): lift-off and landing, ladder, Dive to Earth.

STOPPED 4 Dec on the PM's instruction (owner's master specification: foundations first). Nothing beyond the
Local Group, nearby stars and naked-eye stars is started. JOURNEY.md has a "Build status" section that
mirrors this note.

Worktree: /home/user/Proj1/.claude/worktrees/agent-addbebc561ae248e2; pushes to claude/universe-map-v119.
Helpers: scratchpad/scales/{dispatch.sh,runs.sh,log.sh,insert.py,hybrid.py,scen-real.mjs}; logs scratchpad/scales/logs/;
screenshots scratchpad/scales/shots/.

## Pushed commits
- 666c865 JOURNEY.md design; ff76f55 Local Group + nearby stars (H7/H8/H9); 1a624ef stars_bright layer + builder;
  a903304 RC3 fill + WebKit-proof canvas reads + Antares check; 413c55c names follow own light (H9).
- Shell files changed (sw.js SHELL gains js/universe/localgroup.js; js/universe/* changed): needs a version bump.
  Only the expected unit failure ("shell code never changes under an unchanged VERSION").

## Clean data runs, ready to publish with reuse_runs
- stars_near: 47218120465 @817167c, 48,304 stars, 375,068 B, sha256 53945fe7f5a02982...
- stars_bright: 47245653685 @dff9f5e, 5,682 stars, 46,720 B, sha256 74cfc03f0e033862... (Rigel 265 pc, Betelgeuse 153,
  Deneb 433, Antares 170; distance quality 4,067 / 1,120 / 495). Earlier 47244516566 failed: HEASARC network
  unreachable (transient); 47221474924 failed on my wrong Canopus check (Canopus is ~95 pc, in stars_near).
- localvolume with RC3: 47244519301 @a903304, 1,139 items, 655,679 B, sha256 a1ecb34bf220b88f...; Andromeda
  MV_rc3 -21.77, r25 95.27' (NGC 224); RC3 matched 104 items (104 sizes, 1 M_V). Without RC3 (--no-rc3) the file is
  byte-identical to the earlier one (e7673922...).
- NOT publishable: smallbodies (47218126114) and spacecraft (47218131784) pass their own checks but the pre-foundation
  writer's SBF1 header differs from tools/universe/sbf.py (classes dict with nested 'approximate', epoch_jd,
  frame string, named[] fields).

## WebKit: RESOLVED (448e856; proven Checks 47283270007 job 144874414377: LMC 639, Andromeda 115 = Chromium 641/115)
Cause: page screenshots of the WebGL canvas (no preserveDrawingBuffer) captured the cleared buffer on WebKit once
the loop slept; the layer was right all along. Scenarios now read pixels via universeReadPixels (mode.js).
Raster test b50ff3e: WebKit 1.021/1.008/0.985/1.042 = Chromium. Kept: point-size clamp (90f1ee5), 4-byte attribute
records (ca5dfb9), both harmless and correct. Owner's iPhone check: the map stays drawn while idle.
Decisions 42/43 recorded in JOURNEY.md (8a5ab7e) with the continuation plan and the galaxy-model contract.
NEXT (on resume): 1 Moon position fix; 2 Solar System; 3 globes; 4 galaxy-model layer.

## (history) WebKit failure (Checks 47221916154, job 144677843699)
- Only the LMC brightness read fails on WebKit (Chromium passes): 44, about the clear colour's own 24 plus a little.
  The GPU twin test (vertex light and size vs CPU, transform feedback) passes on WebKit, Andromeda's read passes.
- Hypothesis 1, legend over the LMC: REFUTED (a903304 hides all overlays; Checks 47246732170 still 44).
- Hypothesis 2, dot larger than the GPU draws: REFUTED (90f1ee5 clamps; Checks 47250617726 reports range [1, 256],
  still 44). The clamp stays (correct anyway).
- Ruled out: shader arithmetic, overlays, canvas alpha (context is opaque).
- Lead acted on in ca5dfb9: attribute records were 2 bytes a point; Metal (WebKit/iPhone through ANGLE) wants
  4-byte-aligned vertex strides. Records now 4 bytes. The scenario now reports the brightest pixel within 60 px of
  the LMC and its offset ("dimmer" vs "elsewhere"), Andromeda's reading, the point-size range and layer stats.
- Checks runs keep being cancelled by newer pushes from other engineers; follow-webkit.sh in scratchpad/scales
  waits for the next WebKit result.
- If it still fails, next steps: read the new diagnostics; capture the real localvolume program's vLight and
  gl_PointSize by transform feedback inside the app on WebKit (the twin test uses its own buffers, not the layer's);
  compare LMC (measured abs_mag) with M31 (missing abs_mag) attribute paths.

## Deferred (see JOURNEY.md Build status)
- Milky Way schematic, Solar System, globes, Moon fix, lift-off/landing, ladder, flights: not started (paused).
- Exposure curve re-check on real stars; LV sphere reads emptier than surroundings at 10^24.3 (tune H9).
- Galaxy shapes; sprite edge at exp(-3); globular clusters' own style.
