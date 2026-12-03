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
