# Universe map (v119): owner decisions

Recorded by the project manager. These are settled; the designs in this folder
(DATA-DESIGN.md, ENGINE-DESIGN.md) are read in their light. Where a design
document's recommendation differs from a decision here, this file wins.

## From the owner

1. **Real data plus a simulated fill.** Every measured galaxy is real data.
   Regions no survey has measured are filled with a simulation, drawn visibly
   differently and labelled, with a switch that shows real data alone.
2. **The journey starts at Earth itself:** the globe, the Solar System, nearby
   stars, the Milky Way, the Local Group, and on out to the edge.
3. **The filaments are the star of the map.** The edge of the observable
   universe is drawn at its true distance as a boundary; the microwave
   background is not the focus.
4. **No download cap.** The limits are the device's memory and frame rate.
5. **First view: the whole observable universe**, pulled all the way back,
   with an "Earth" control to dive in. (Not the Earth globe first, and the
   guided journey does not auto-play.)
6. **Include the 2MASS Redshift Survey** as derived positions with its
   citation. No courtesy note to its maintainer is needed.
7. **The mode is called "Map of the universe".**
8. **Entering the mode must be a first-class part of the interface**, much
   more than a switch in the layer menu. The way into (and out of) the map is
   to be redesigned accordingly.
9. Animations stay as smooth as they are; the app does not consult the OS
   reduce-motion setting. The hidden Easter egg and its audio are untouched.

### After the first demo (3 December 2026)

10. **Entry design: the "Sky | Universe" switch** (concept B of
    docs/universe/ui), not the orb or the scale ladder as the way in. In the
    map the layers panel is hidden; a small map menu holds the Animations
    switch and "real data only".
11. **The simulated fill comes first** among the fixes for the wedge-shaped
    look of the surveyed sky (before any "not yet surveyed" outline).
12. **Build order:** looks and honesty; the way home (Local Group, stars,
    Milky Way, "Dive to Earth"); depth (labels, cards, Solar System, Earth);
    release.
13. **Versions:** the demo shipped as shell v119. Stages ship as numbered
    updates; the finished map is v120 or whatever number it has reached.
14. **Ordinary visitors get the switch after the way home works**, with a
    tour step introducing it at that release. Until then it stays behind
    `?universe=1`.
15. **Full data on every device**, phones included (no lighter set chosen by
    device class). Decision 4 still applies: memory and frame rate are the
    limits, so loading is progressive and stops short only where a device
    cannot hold more.
16. **Two or three engineers at a time**, one stage at a time, reviewed by
    the project manager.
17. **Tapping an object** flies to it and opens a card, with "see it in the
    sky" linking the two views (and the reverse from the sky).
18. **Distance is time:** an optional overlay of light-travel time, off by
    default.
19. **The scale ladder** becomes the map's zoom control (one tap to each
    level).
20. **Disputed giant structures are included, marked "debated".**
21. **Earth, the Moon and the major nearby galaxies are well-built 3-D
    models,** reasonably accurate in shape and colour (the owner's words:
    "Earth needs to have a well-built 3D model, same thing with the moon,
    same thing with major nearby galaxies. All of them need to be relatively
    accurate to their shape, color and so on").
23. **Stars in the Milky Way and Andromeda models: one million real stars,
    the rest simulated.** The owner first asked for "all the stars that we
    can map and show accurately", then set the scale: "You don't need to do
    millions, you just need to do 1 million. The rest can be simulated. If
    further real data is needed, ensure that it is viable to proceed with
    the rest of the stars if needed in the future." So: about one million
    real stars, chosen as the best-measured and brightest, each at its
    measured position with its real brightness and colour; everything beyond
    them is a simulated or modelled population, flagged and labelled as such
    like the galaxy fill. The star pipeline, file format and loading must be
    built so that more real stars can be added later without redesign (the
    same builder with a wider selection, more tier files, loading by region
    and level of detail). For Andromeda, whose stars have no individual
    distances, real stars sit at their measured sky positions with depth
    marked as modelled.
24. **Deferred for now: the Milky Way and Andromeda models and their
    stars** (decisions 21, for those two galaxies, and 23). The owner:
    "For now, defer Milky Way and Andromeda models along with their stars.
    Focus on the other fundamental things that need to happen." They are
    not to be started until the owner brings them back; nothing else may
    depend on them.
25. **From the sky to the same object in the map** (to-do, owner's words:
    "When you press show me something cool and or when you are zoomed in on
    a famous interstellar object, galaxy cluster or galaxy, you should be
    able to swap over to the universe map and auto be located and zoomed in
    on it so you can see its relative position to Earth"). So: when the sky
    view is on a known object (reached by "Show me something cool", a tour,
    search, or by zooming in on it), switching to Universe opens the map
    located on that object, zoomed so that both it and Earth are in view,
    with the object marked and its distance stated. It needs a measured
    distance for the object; one without a trustworthy distance opens the
    map normally and says why. This is the sky-to-map half of decision 17.
26. **One interconnected universe, not separate modes** (owner's words:
    "Make it possible to continuously travel between different astronomical
    scales: Earth's surface, Solar system, Nearby star systems, Milky Way,
    Local Group, Cosmic web, Observable universe. Instead of making these
    feel like separate application modes, make them feel like one
    interconnected universe, with scientifically appropriate transitions
    between scales"). Every one of the seven scales must be reachable from
    its neighbours by continuous travel, with a hand-over between them that
    is physically motivated (what you can see changes because of distance,
    brightness and resolution, not because a mode was swapped).
27. **Engineering standards for the whole project** (owner's words):
    - "Enable static type checking through JSDoc."
    - "Formalize interfaces between rendering engines, controllers and
      astronomical data providers."
    - "Continue breaking apart larger orchestration and UI modules."
    - "Reduce reliance on global window properties, especially test and
      debugging hooks."
    - "You don't need React or another frontend framework simply to make
      this project more professional. Vanilla JavaScript is a perfectly
      reasonable architectural choice here." The project stays plain ES
      modules with no build step and no framework.
    - "Enforce successful required checks before merging and deploying,
      rather than relying on a documented release process alone."
28. **The master specification governs the project** from 4 December 2026
    (ten workstreams PP-01 to PP-10, the working protocol, the definition of
    done). Progress against it is kept in docs/ROADMAP-IMPLEMENTATION.md.
    Where it conflicts with an earlier decision here, the conflict is listed
    in that ledger (O1 to O12) until the owner rules.
29. **Releases: the project manager deploys on their own judgement** (owner,
    4 December 2026, after the specification's "no deployment without
    approval" was raised: "Continue to push to live on your own judgment").
    This settles ledger item O3. The project manager's rule for using that
    judgement: every required check green on the exact commit on both
    browser engines before the live branch moves, the checks that run on the
    live branch afterwards read to the end, and a live-site check after each
    deployment.
### Rulings on the specification's conflicts (4 December 2026)

Each settles the ledger item named (docs/ROADMAP-IMPLEMENTATION.md, O1 to
O12). The specification is docs/MASTER-SPEC.md, committed unchanged at the
owner's choice.

30. **O1, reduced motion: animations stay always on.** Decision 9 stands;
    the OS reduce-motion setting is not consulted and no three-way
    preference is added. The specification's motion criteria (4.2, 4.4
    third criterion, the "reduced motion" line of the definition of done)
    are recorded as deliberately not met.
31. **O2, the simulated fill: kept, on by default.** The map opens with the
    labelled fill showing; "real data only" is the switch. It stays visibly
    different, flagged in the data and explained in the legend.
32. **O4, sound effects: off by default.** One switch turns them on and the
    choice is remembered; a person who already has a saved preference keeps
    it.
33. **O4, the Easter-egg track: kept untouched, licence unresolved.** The
    licence audit lists it as an open item that blocks any commercial use.
34. **O6, the edge of the observable universe: the sphere stays at its true
    distance, reworded** as the calculated limit of what light has had time
    to reach us (a model), not a wall and not the edge of the data.
35. **O7, units: light-years by default, with a setting** for parsecs and
    scientific notation. This replaces "no parsecs on screen".
36. **O8, data loading: a light overview first, the rest on demand,** up to
    the full data where the device can hold it, within the specification's
    memory and frame-rate budgets. Every device can still reach everything.
    This replaces decision 15 ("full data on every device" up front).
37. **O9, one 3-D engine: the Map of the universe replaces the cosmic web,**
    which is removed when the map is released to everyone.
38. **O10, the Milky Way: the detailed model is brought back** (un-deferred),
    with its one million real stars and the rest simulated and labelled, as
    in decision 23. (Andromeda's model was brought back the same day:
    decision 42.)
39. **O11, backend and accounts: the README's promise stays absolute** ("no
    accounts, no backend, no tracking, ever"). The specification's optional
    online assistant, telemetry and paid tiers are dropped from the plan;
    PP-08 is limited to its deterministic, offline command assistant, and
    PP-10 to what needs no account, payment or analytics.
40. **O12, sky and map: continuous travel with an explicit dissolve at the
    hand-over, and a small always-visible label** saying whether the view is
    observed sky or the 3-D map.
41. **O5, the release gate's two repository settings** (Pages source and
    branch protection) remain the owner's to change; until then the project
    manager applies decision 29.

42. **Andromeda's detailed model is brought back too** (owner, 4 December
    2026: "Bring back Andromeda's detailed model too"). Decision 24 no
    longer defers anything: both the Milky Way and the Andromeda detailed
    models are to be built, as decision 23 describes. For Andromeda its real
    stars sit at their measured sky positions, with depth along the line of
    sight marked as modelled because no individual distances exist; the
    rest of its stars are a simulated, labelled population. The scale is as
    decision 23 set it: about one million real stars across the two models,
    the rest simulated, with the pipeline, format and loading built so more
    real stars can be added later without redesign.
43. **Earth, the Solar System, the Milky Way and Andromeda are worked on
    now, not held back** (owner, 4 December 2026, when asked what should
    take the next engineer slot: "Along with earth, solar systems, and milky
    way and andromeda"). The pause placed on the journey's scenes when the
    specification arrived is lifted for these: the Earth and Moon globes,
    the Solar System, and the Milky Way and Andromeda detailed models
    proceed alongside the renderer work. The specification's order still
    governs what depends on what: the sky lift-off and landing, the scale
    ladder and "Dive to Earth" wait for the shared view state and command
    dispatcher, and every scene is built on the engine's shared rules.
44. **A release waits for Safari's engine** (owner, 4 December 2026, asked
    how to handle v124 when it passed on Chromium and failed two scenarios
    on WebKit: "Fix first"). Both failures are explained and both engines
    pass on the exact commit before v124 goes live. The v123 exception
    (released on the owner's instruction with known WebKit failures) was
    for that release only.
45. **The map's first open is made lighter by rebuilding the simulated
    fill,** not by delaying or hiding it (owner, 4 December 2026: "Rebuild
    fill lighter"). The fill stays on by default (decision 31) and shows
    from the first frame; its first tier is light enough that everything a
    phone downloads on first opening the map is about 12 MB (it was 31 MB,
    20 MB of it the fill's first tier), with more arriving on demand
    (decision 36).
46. **Data publishing stops growing the repository, and the old builds are
    removed from history** (owner, 4 December 2026: "Stop growth and clean
    history"). First, publishing is changed so a layer that did not change
    keeps the same bytes at the same address. Then the earlier builds are
    removed from history. That second step rewrites history and needs a
    force-push, which is otherwise forbidden in this project: it is done
    once, by the project manager, only after the growth has stopped, with
    no engineer pushing, and after telling the owner exactly which branches
    are rewritten and getting the go-ahead at that moment.
47. **Three engineers at a time, release work first** (owner, 4 December
    2026). When more work is open than slots, what gates the next release
    takes the slots first.
22. **Approved to go ahead:** tone mapping; the 6dFGS, 2MRS and Milliquas
    surveys; the fingers-of-God correction in the data build; fixing the
    Moon's position; offline caching and background decoding of the map
    data; the owner's own check on iPhone and iPad; one independent review
    before public release; the version 118 follow-ups between stages.

48. **Paperwork once per release** (owner, 4 December 2026): ledger rows,
    guides, pictures and running-note reports are done per release, not per
    item. Tests and Safari-engine proof stay per item.
49. **Looks are steered early** (owner, 4 December 2026): anything about
    appearance goes to the owner early, with pictures.
50. **Safari's engine may run in the workspace** (owner, 4 December 2026):
    the two Playwright download hosts are allowed in the cloud environment.
51. **Working rules for usage** (owner, 4 December 2026; replaces 47's
    "three at a time"): at most two engineers at once on files that do not
    overlap; one small item each, never resumed for a second item; nobody
    waits on CI; only the manager pushes, once per CI cycle; briefs under 40
    lines; proof per item is a unit test, one Chromium scenario, lint and
    type check; WebKit is judged on the batch run; engineers on Opus,
    mechanical work on Sonnet, CI reading on Haiku; status lives in
    `docs/STATUS.md`; new requests go to its backlog unless the owner says
    "now".

52. **Answers of 4 December 2026 (new chat).** Links keep carrying view and
    band only. Sharing a zenith-centred view warns once that the link shows
    roughly the sharer's latitude. A flight stops time-lapse and gyro
    tracking (kept). Public switch-on of the map needs: the way home, real
    Milky Way and Andromeda stars, and the scale ladder; tap/card/"see it in
    the sky", the map menu and the unit toggle may follow it. Pictures of
    the map's look come after v124. A private iPhone preview of development
    is to be proposed after v124. Pushes go in batches only.

## Settled by the project manager on the architects' recommendations

- Fill style: desaturated grey-violet at reduced brightness, hollow close up
  (engine D5; quasars are blue, so the fill must not be). Wording: "Simulated:
  what the standard cosmological model predicts where no survey has looked.
  Not real galaxies."
- Fill extent: to redshift about 10 at low density, tapering to nothing at
  redshift 20, then "before the first galaxies" out to the edge (data 2).
- Edge: two labelled spheres, no microwave-background texture in v119.
- Cosmology: Planck 2018, with the Hubble-constant tension stated in About.
- Colour by galaxy type, not by distance. Up is the north celestial pole at
  every scale. No parsecs on screen. Pulling back beyond the edge is allowed,
  with a caption. Solar System live at the app clock; no 3-D time controls in
  v119. WebGL2 required.
- Brightness is not scaled by the distance-density table (it amplified
  noise); the adaptive kernel is used instead. Environment tags ship in the
  first tier of Stage 1.
- Large files live in this repository under `universe/<build>/`, committed
  only for a finished build. Development builds go to workflow artifacts, not
  commits, so history does not grow by 128 MB per iteration.
- Gaia-derived star files are published under Gaia's share-alike licence.
  The new manual-dispatch builders may use pinned numpy, scipy, astropy,
  healpy and camb; the monthly refresh stays dependency-free.
- Deferred to a later release: constrained reconstructions (Manticore,
  Cosmicflows-4), filament spines, void catalogues, 3-D time controls.
