// Map of the universe: the Solar System's bodies and their orbits.
//
// - The Sun, the planets, Pluto, Earth and the Moon as spheres of their true
//   mean radius (rule H1; js/universe/bodies.js), at their positions at the
//   app clock (js/planets.js, geocentric J2000), the day side facing the
//   Sun. Illustrative flat tints: "size and position real; surface not
//   drawn". Opaque: they write depth and hide what is behind them.
// - Each planet's orbit (and Pluto's) as a guide: the ellipse of its mean
//   elements at the app clock, an int32 lattice about the Sun (1e-5 AU,
//   about 1,500 km), drawn while its radius at the camera's scale is in a window of
//   apparent sizes (sizeWindowAlpha), so orbits frame the planetary system
//   and step aside both up close and from far away.
//
// - Each globe is its true spheroid (equatorial and polar radii), and
//   Saturn's takes the rings' shadow from their profile (the built-in
//   illustrative one until setRingProfile gives rings.py's), softened by the
//   Sun's angular radius at Saturn (uRingSunAngle; layers/rings.js says how).
//   Uranus's card names its rings (layers/rings.js URANUS_RINGS_CARD_NOTE);
//   their shadow on Uranus is not drawn.
// - Saturn is drawn as a gas giant (bodies.js GIANT_LOOK, all illustrative):
//   limb darkening, a haze rim, a soft terminator; its surface is its Cassini
//   map (saturn_color, loaded only once Saturn is approached: SATURN_MAP_APPROACH_PX)
//   and an illustrative stand-in (bands, streaks, storms, the ribbon, the polar
//   hexagon) where there is no map or the map has no data. "Real data only"
//   drops the stand-in: the flat tint, or the map alone. The card says which
//   (saturnCardNote).
//
// - Every body bodystream.js TILED_BODIES lists (all but the Sun and Saturn:
//   Earth, the Moon, Mercury, Venus, Mars, Jupiter, Uranus, Neptune, Pluto),
//   when meta.json names its tiles (setTileSources; a body it does not name
//   keeps its picture or its flat tint and asks for nothing; under "Real data
//   only" a map meta.json calls simulated is not drawn), once more than
//   TILE_START_PX in radius on screen, are drawn from their surface tiles
//   (tiles1): one patch per tile the selector picks by screen-space error,
//   each from the shared grid (geometry.js tileGrid) with its own origin;
//   a SMALL whole globe (COARSE_START_PX to TILE_START_PX in radius,
//   bodystream.js tileMode 'coarse') from its coarse levels only (0 to
//   COARSE_MAX_LEVEL; colour, earthx, clouds; no relief), the tiles' share
//   over the far picture rising with its size (coarseShare: uOver), so a
//   small Earth shows its real clouds and night lights, faded in, never
//   popped in; below COARSE_START_PX (a dot, the overview) nothing is asked.
//   A patch whose tile is still loading shows its nearest loaded ancestor,
//   or the small picture; a tile fades in over what stood in for it. Far
//   away (and in the depth-only pass) the globe is the sphere and picture.
//   ON THE SPHEROID: a tile texel's direction is planetocentric (the builder
//   turns every map so: east-positive, centred on 0, in the body's IAU frame,
//   bodies.js), so each grid point lies where that direction from the centre
//   meets the spheroid (spheroidScale), lit by the spheroid's normal there;
//   Jupiter's poles are 6.5% closer than its equator, Mars's 0.6%.
//   A body without a picture (Mars, Mercury, Jupiter, Pluto) is a flat tint far
//   away; once its level-0 tiles have loaded, the tint is their mean colour
//   (bodystream.js meanColour), so the small globe matches the map it gives
//   way to. Its card names the map's source, credit, date and accuracy from
//   the index (tileCardNote); without tiles it says the surface is not drawn.
// - Venus (bodies.js SURFACE_VIEWS, VENUS_DECK): by default its CLOUD DECK, what an eye would see: the
//   pale tint as cloud tops under computed lighting and the limb haze, with faint streaks and polar collars
//   that are SIMULATED (flagged on the card; "Real data only" leaves them out: the flat tint and the light).
//   Its card's switch (setSurfaceView: "Clouds" / "Surface (radar)", shown when meta.json names Venus's
//   tiles) shows instead its Magellan RADAR map from its tiles, as any tiled body (radar brightness, grey as
//   the source has it, not what the eye sees: the card says so). While the clouds are shown nothing of the
//   tiles is asked for (not even near); with the surface asked for, the usual rule (TILE_START_PX). The
//   limb haze stays in both. The choice is kept per body for the layer's life (mode.js keeps it across GPU
//   sessions). Its tiles land unmirrored: Venus's longitudes are east-positive (IAU), the app's body frame
//   is right-handed about the IAU north pole (+Y = 90 E), Venus's retrograde spin is its W decreasing.
// - Unimaged areas (a map's black holes, e.g. Pluto's south, dark in 2015):
//   where the index gives a tile an unimaged_fraction, its black texels are
//   drawn as a neutral dark grey (bodystream.js UNIMAGED_GREY) with a soft
//   edge (shaders/bodies.js tileFragment holes), lit like the ground, nothing
//   invented on them; the card says what share has never been imaged. The
//   same under "Real data only" (absence of data, not simulated data).
// - Relief: when a tiled body's index lists an `aux` channel (relief.js),
//   its aux tiles stream with the colour (bodystream.js resolveAux: behind
//   every colour tile, the same pool and budget) and the globe is drawn by
//   TILE_RELIEF_FRAGMENT: normals from aux, the Moon in the illustrative
//   airless-body light (relief.js LUNAR_PHOTOMETRY), the Sun's direction
//   from the scene. Under frame-rate pressure aux goes FIRST: as soon as the
//   governor lowers its scale (setGovernorScale > RELIEF_DROP_SCALE) no aux
//   is asked for and every aux slot is freed (the globe keeps the same light
//   on the smooth sphere); it streams again once the governor is back at
//   full scale. A body without aux is drawn by TILE_FRAGMENT, unchanged.
// - Earth's night side and Sun glint: when Earth's index lists `earthx`
//   (night lights, water, simulated mask; FORMATS.md section 6), its earthx
//   tiles stream behind the colour exactly like aux (bodystream.js
//   resolveExtra; the governor drops them with aux, never the colour) and the
//   globe is drawn by TILE_EARTHX_FRAGMENT (shaders/bodies.js tileFragment):
//   warm city lights fading in through twilight on the night side only, and
//   on the day side the Sun's glint on water only (computed lighting, an
//   illustrative wind-roughened sea, SEA_GLINT). "Real data only" leaves out
//   the lights and water the data flag simulated. The card credits the
//   lights and the water from the index (earthxCardNote).
// - Earth's clouds: when Earth's index lists `clouds` (one real snapshot of
//   cloud cover; FORMATS.md section 6), they stream behind the colour like
//   earthx and are drawn in the blended pass (lines) over the tiled globe as
//   a lit shell EARTH_CLOUDS.heightKm up (shaders/bodies.js CLOUD_*): white
//   by day, reddened as the Sun sets for them, dark at night (so they cover
//   the city lights under them), with their shadows on the ground first,
//   offset away from the Sun. The shell sways east and west about Earth's
//   axis with the app clock (cloudDriftRad: at most EARTH_CLOUDS.driftMaxDeg
//   from where the snapshot has it, at up to driftDegPerDay), SIMULATED
//   motion, flagged on the card; the cover is drawn as it is published
//   (opacity = cover, the coarse levels' and the footprint's means of it);
//   "Real data only" stops it (the snapshot at its real place). Its tiles are
//   chosen in the shell's own frame (bodystream.js selectChannel). The
//   governor drops the shadows with relief and earthx (RELIEF_DROP_SCALE),
//   the clouds one step later (CLOUD_DROP_SCALE). No clouds channel in the
//   index: nothing of this, Earth as before. The small whole Earth (coarse
//   tiles, from COARSE_START_PX) has them too, from the same tiles' coarse
//   levels; under COARSE_START_PX (its picture alone) none.
// The fragment program of a tiled globe is chosen per body from what its
// index lists (tileVariant: relief, earthx), made the first time it is used.
// - Atmospheres (js/universe/atmosphere.js; Earth, and Mars, Venus and the
//   four giants as illustrative limb hazes, bodies.js ATMOSPHERES):
//   COMPUTED LIGHTING, single scattering, not data. Each
//   body with air gets a transmittance LUT (built on the CPU the first time it
//   is drawn, 16 KB on the GPU). Its globe's programs (BODY_FRAGMENT far away,
//   every tile variant close up) take the sunlight through the air and the haze
//   toward the eye (uAtmOn per body); the rim is a shell drawn additively in the
//   blended "lines" pass, on the sky beyond the limb, box-filtered over a pixel
//   so a far globe's rim neither flickers nor grows, and analytic below
//   ANALYTIC_BELOW_PX. The governor halves the march steps, then drops the
//   ground haze; the rim stays. "Real data only" keeps it (lighting, not data;
//   the card says so).
//
// - The Sun (js/universe/sun.js, shaders/sun.js): its own painter draws the
//   computed photosphere (limb darkening, colour, simulated granulation, a
//   real disc picture once given: setSunDisc) in the opaque pass and the
//   corona in the blended pass; its card line is sun.js sunCardNote.
//
// - The planets' moons (js/universe/moons.js, bodies.js MOON_BODIES; BODIES-PLAN 16): globes of their
//   true size (Phobos and Deimos: ellipsoids of their three radii) in a flat illustrative tint, lit by the
//   Sun, eclipsed by nothing, turned synchronously (state.moons.rotations). Nothing of a planet's moons is
//   looked at until the planet is MOON_PARENT_MIN_PX in radius on screen (moons.js moonGate): no cost in
//   the overview. Below MOON_POINT_PX a moon is a disc of that radius, dimmed (moons.js moonPoint), so it
//   neither flickers nor outshines its planet. Their orbits (state.moons.orbitsM, from the parent's centre)
//   are int32 lattices about the parent (MOON_ORBIT_STEP_M), shown in MOON_ORBIT_WINDOW at the focus
//   distance's scale, times the planet's gate.
//
// The scene positions everything through setTime(date), called by the mode
// when the clock moves (never per frame, ENGINE-DESIGN 7).

import { BODY_VERTEX, BODY_FRAGMENT, ORBIT_VERTEX, ORBIT_FRAGMENT, TILE_VERTEX, TILE_FRAGMENT, TILE_RELIEF_FRAGMENT, TILE_EARTHX_FRAGMENT,
  tileFragment, SEA_GLINT, CLOUD_VERTEX, CLOUD_FRAGMENT } from '../shaders/bodies.js';
import { LUNAR_PHOTOMETRY, DISPLAY_EXAGGERATION } from '../relief.js';
import { unitSphere, tileGrid, TILE_GRID } from '../geometry.js';
import { createTileStream, createTileArrays, TILED_BODIES, SLOTS_PER_ARRAY, UNIMAGED_GREY, tileMode, coarseShare,
  COARSE_MAX_LEVEL } from '../bodystream.js';
import { faceAxes, tileBounds, faceToDir, tileUvWindow, texelAngle } from '../bodytiles.js';
import { detectTier } from '../tiers.js';
import { sizePx, project } from '../camera.js';
import { sizeWindowAlpha } from '../handover.js';
import { BODIES, MOON_BODIES, SATURN_HEXAGON, EARTH_CLOUDS, SURFACE_VIEWS, VENUS_DECK, bodyById } from '../bodies.js';
import { MOON_SYSTEMS, MOON_ORBIT_WINDOW, MOON_ORBIT_ALPHA, MOON_ORBIT_REFRESH_DAYS, moonGate, moonOrbitParentFade, moonPoint, moonCardNote, moonElementsById } from '../moons.js';
import { AU_M, M_PER_KM } from '../units.js';
import { ATMOSPHERE_SHELL_VERTEX, ATMOSPHERE_SHELL_FRAGMENT } from '../shaders/atmosphere.js';
import { atmosphereOf, atmosphereUnits, transmittanceLut, transmittance, toHalf, atmosphereLevel, analyticShare, atmosphereCardNote,
  LUT_W, LUT_H, MIN_PX } from '../atmosphere.js';
import { profileTexture, illustrativeProfile, RING_INNER_KM, RING_OUTER_KM, URANUS_RINGS_CARD_NOTE } from './rings.js';
import { createSunPainter } from '../sun.js';

/** @typedef {import('../../types/map-engine.js').Layer} Layer */
/** @typedef {import('../../types/map-engine.js').Renderer} Renderer */
/** @typedef {import('../../types/map-engine.js').Program} Program */
/** @typedef {import('../../types/map-engine.js').FrameState} FrameState */
/** @typedef {import('../../types/map-engine.js').Vec3} Vec3 */

/** The orbit lattice: 1e-5 AU a step about the Sun (int32 reaches 21,000 AU). */
export const ORBIT_STEP_M = 1e-5 * AU_M;
/** An orbit shows while its radius on screen is in this window (CSS px): it frames the system, never fills the view. */
export const ORBIT_WINDOW = Object.freeze({ inFrom: 18, inTo: 60, outFrom: 1500, outTo: 6000 });
const ORBIT_COLOUR = [0.55, 0.65, 0.85], ORBIT_ALPHA = 0.35;
/** The moons' orbit lattice: 100 m a step about the parent (int32 reaches 2e11 m; Iapetus's is 3.6e9 m). */
export const MOON_ORBIT_STEP_M = 100;
const MOON_ORBIT_COLOUR = [0.7, 0.72, 0.78];

/**
 * @typedef {Object} SolarSystemState
 * @property {Readonly<Record<string, Vec3>>} positionsM   geocentric world metres, by body id
 * @property {Readonly<Record<string, Float64Array>>} orbitsAu  heliocentric J2000 equatorial AU triples, by body id
 * @property {Readonly<Record<string, readonly number[]>>} [rotations]  body frame -> world, column-major mat3, by body id
 *           (a body without one is drawn with its frame along the world axes)
 * @property {{rotations: Readonly<Record<string, readonly number[]>>, orbitsM: Readonly<Record<string, Float64Array>>, atMs: number}} [moons]
 *           the planets' moons (solarsystem.js): frames, and orbits in metres from the parent's centre (ICRF)
 */
const IDENTITY = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1]);
/** The Sun's radius (m), for the rings' penumbra on Saturn. */
const SUN_RADIUS_M = /** @type {typeof BODIES[number]} */ (BODIES.find((b) => b.id === 'sun')).radiusKm * M_PER_KM;

/** The gas giants drawn with a giant's light (and, for Saturn, the stand-in). */
export const GIANT_IDS = Object.freeze(['saturn']);
/** Saturn's map is fetched once its radius on screen reaches this (CSS px): first open does not grow. */
export const SATURN_MAP_APPROACH_PX = 40;

/**
 * What Saturn's card says about its globe.
 * @param {{mapped: boolean, realOnly: boolean}} s
 */
export function saturnCardNote({ mapped, realOnly }) {
  const look = 'Limb darkening and haze are illustrative.';
  if (mapped && realOnly) return `Globe: colour from a Cassini map; where the map has no data it is left dark (Real data only). ${look}`;
  if (mapped) return `Globe: colour from a Cassini map; where the map has no data (near the poles) an illustrative stand-in fills it: simulated, not measured. ${look}`;
  if (realOnly) return `Globe: shape real; surface not drawn (a flat illustrative tint). ${look}`;
  return `Globe: shape real; its soft bands with gently waving edges, faint streaks, the thin bright ribbon, a few small eddies and white storm spots, and the polar colours (a pale blue collar, smooth blue inside the hexagon, a dark eye) are an illustrative stand-in until a Cassini map is loaded: simulated, not measured, none of them a real storm. The north polar hexagon's ${SATURN_HEXAGON.sides} sides and latitude (about ${SATURN_HEXAGON.latDeg} N) are real. ${look}`;
}

/** "A", "A and B", "A, B and C". @param {readonly string[]} list */
const andList = (list) => list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;

/** Where a direction from a spheroid's centre meets it: its distance in units of a (q = c / a). @param {ArrayLike<number>} d  unit @param {number} q */
export const spheroidScale = (d, q) => 1 / Math.hypot(d[0], d[1], d[2] / q);

/** The builder's own sentence about holes (bodytiles.py planet_tiles), replaced on the card by unimagedLine. */
const BUILDER_UNIMAGED = / ?Unimaged: [\d.]+% of the surface has no data in the source \(left as it is, not painted\)\./;

/**
 * What the card says of a map's unimaged share (the index's coverage.unimaged_percent, else source.unimaged_percent):
 * null when it is none (under 1%, two decimals: Mercury's 0.09% is said too, since its few holes are drawn grey).
 * @param {any} coverage @param {any} source
 */
export function unimagedLine(coverage, source) {
  const c = coverage && typeof coverage === 'object' ? coverage : {}, s = source && typeof source === 'object' ? source : {};
  const pct = typeof c.unimaged_percent === 'number' ? c.unimaged_percent : typeof s.unimaged_percent === 'number' ? s.unimaged_percent : NaN;
  return Number.isFinite(pct) && pct > 0
    ? `${pct.toFixed(pct < 1 ? 2 : 1)}% of the surface has never been imaged: shown blank (a plain dark grey), not invented.` : null;
}

/**
 * What a tiled body's card says about its surface: from the tile index (source, credit, date, accuracy, coverage) and
 * meta.json's tiles entry (licence, credits, simulated), never typed here. A map the entry calls simulated credits
 * nobody's measurement (as the card's "Measured by" line, scale.js measuredByLine). A real map is not called
 * simulated; its unimaged share is said (unimagedLine), and the kind of map the index labels (coverage.label: radar).
 * @param {{source: any, simulated: boolean, maxLevel: number, coverage?: any,
 *          entry?: {simulated: boolean, license: string | null, credits: readonly string[]}}} info @param {number} radiusKm
 */
export function tileCardNote({ source, simulated, maxLevel, entry, coverage }, radiusKm) {
  const s = source && typeof source === 'object' ? source : {};
  const holes = unimagedLine(coverage, s);
  const accuracy = typeof s.accuracy === 'string' ? (holes ? s.accuracy.replace(BUILDER_UNIMAGED, '') : s.accuracy) : null;
  const label = coverage && typeof coverage.label === 'string' && /^[a-z ]{1,24}$/.test(coverage.label) ? ` It is a ${coverage.label} map.` : '';
  const what = typeof s.credit?.text === 'string' ? s.credit.text
    : `${typeof s.title === 'string' ? s.title : 'a map without a stated source'}${typeof s.license === 'string' ? ` (${s.license})` : ''}.`;
  const km = texelAngle(maxLevel) * radiusKm;
  const lic = entry?.license ? ` Licence: ${entry.license}.` : '';
  const credit = !entry ? '' : entry.simulated
    ? ` This map is simulated, not measured${entry.credits.length ? `; made by ${andList(entry.credits)}` : ''}.${lic}`
    : entry.credits.length || lic ? `${entry.credits.length ? ` Map measured by ${andList(entry.credits)}.` : ''}${lic}` : '';
  return `Surface: ${what}${typeof s.size === 'string' ? ` Source picture ${s.size} px.` : ''} Shown in tiles as you come closer, ` +
    `down to about ${km < 10 ? km.toFixed(1) : Math.round(km)} km a texel.${label}` +
    `${accuracy ? ` ${accuracy}` : ''}${holes ? ` ${holes}` : ''}${credit}${simulated && !entry?.simulated ? ' Parts of this map are simulated, not measured.' : ''}`;
}

/**
 * What the card of a planet or dwarf planet says about its globe when no tile index is loaded: a map meta.json names
 * (drawn as one comes closer; until then a flat colour), or no map (the flat illustrative tint, as before).
 * @param {{named: boolean, simulated: boolean, credits: readonly string[], mean: boolean}} s
 *        named: meta.json names its tiles; mean: the far colour is already the map's mean
 */
export function untiledCardNote({ named, simulated, credits, mean }) {
  if (!named) return 'Globe: shape real; surface not drawn (a flat illustrative tint).';
  const by = credits.length ? ` (${andList(credits)})` : '';
  return `Surface: a ${simulated ? 'simulated' : 'real'} map${by} is drawn in tiles as you come closer; far away the globe is one flat ` +
    `colour${mean ? ', the map\'s mean' : ' (illustrative until the map has loaded)'}.`;
}

/**
 * What Venus's card says about its globe (bodies.js SURFACE_VIEWS, VENUS_DECK), never a number typed twice.
 * @param {{view: string, realOnly: boolean, named: boolean, surface: string | null, credits: readonly string[]}} s
 *        view: 'clouds' or 'surface'; named: meta.json names its radar tiles (the switch is offered);
 *        surface: the tiled map's own line (tileCardNote / untiledCardNote) when the surface is shown
 */
export function venusCardNote({ view, realOnly, named, surface, credits }) {
  const by = credits.length ? ` (${andList(credits)})` : '';
  const radar = 'It is a RADAR brightness map (Magellan), not what the eye sees: the clouds hide the ground from view; ' +
    'orange as the source tints it (a false colour: bright is rough or steep ground). Its light is computed.';
  if (view === 'surface' && named) {
    return `Showing the surface (switch: Surface (radar)). ${surface ?? `Surface: a real radar map${by} is drawn in tiles as you come closer; far away the globe is one flat colour.`} ${radar} ` +
      'The pale cloud deck that hides it is not drawn now; the limb haze stays (illustrative).';
  }
  const deck = 'Globe: Venus\'s cloud deck, as the eye would see it: nearly featureless, pale yellow-white. Not a picture (no real cloud ' +
    'map is drawn): its colour is an illustrative tint and its light is computed.';
  const sim = realOnly
    ? ' Real data only: its simulated streaks are left out; one flat colour under the computed light.'
    : ` Its faint streaks and slightly brighter polar collars (about ${Math.round(VENUS_DECK.streak * 100)}% in brightness) are SIMULATED, ` +
      'not measured, fixed to the planet (the real cloud tops circle it in about four days); left out under Real data only.';
  const sw = named ? ` The surface under the clouds: a real radar map${by}, shown with the switch "Surface (radar)" (radar brightness, not what the eye sees).`
    : ' Its surface (radar) map is not published yet.';
  return `${deck}${sim}${sw}`;
}

/** Relief (aux) is dropped as soon as the governor's tile scale passes this (1: at its first step down). */
export const RELIEF_DROP_SCALE = 1;

/**
 * What a tiled body's card says about its relief: the aux channel's source from the index, never typed here;
 * the light called illustrative. Null when no relief is drawn.
 * @param {{source: any, simulated: boolean, maxLevel: number}} relief @param {number} radiusKm
 * @param {{lunar: boolean, dropped: boolean}} how  lunar: the airless-body light; dropped: set aside by the governor
 */
export function reliefCardNote(relief, radiusKm, { lunar, dropped }) {
  const s = relief.source && typeof relief.source === 'object' ? relief.source : {};
  const what = typeof s.credit?.text === 'string' ? s.credit.text.replace(/\.$/, '')
    : `${typeof s.title === 'string' ? s.title : 'heights without a stated source'}${typeof s.license === 'string' ? ` (${s.license})` : ''}`;
  const km = texelAngle(relief.maxLevel) * radiusKm;
  const light = lunar ? `the light on it is an illustrative ${LUNAR_PHOTOMETRY.model} model for airless ground, not measured`
    : 'the light on it is illustrative';
  return `Relief drawn: shaded from ${what}, down to about ${km < 10 ? km.toFixed(1) : Math.round(km)} km a texel, ` +
    `heights at ${DISPLAY_EXAGGERATION === 1 ? 'true scale (no exaggeration)' : `${DISPLAY_EXAGGERATION} times true scale (exaggerated)`}; ${light}; no cast shadows.` +
    `${typeof s.accuracy === 'string' ? ` ${s.accuracy}` : ''}${relief.simulated ? ' Parts of the relief are simulated, not measured.' : ''}` +
    `${dropped ? ' Set aside for now to keep the frame rate (it returns when the device keeps up).' : ''}`;
}

/**
 * What Earth's card says about its night side and the glint, from the index's earthx channel (its sources:
 * lights, water), never typed here: the lights' credit and the year of their composite (not live), whether the
 * water is a measured mask or derived by a rule, what is simulated; the glint is called computed lighting.
 * @param {any} channel  the index's channels.earthx
 * @param {{simulated: boolean, realOnly: boolean, dropped: boolean}} how
 *        simulated: the channel flags parts as simulated; dropped: set aside by the governor
 */
export function earthxCardNote(channel, { simulated, realOnly, dropped }) {
  const src = channel && typeof channel.sources === 'object' && channel.sources ? channel.sources : {};
  const lights = src.lights && typeof src.lights === 'object' ? src.lights : {}, water = src.water && typeof src.water === 'object' ? src.water : {};
  const named = (/** @type {any} */ s, /** @type {string} */ none) => (typeof s.credit?.text === 'string' ? s.credit.text.replace(/\.$/, '')
    : `${typeof s.title === 'string' ? s.title : none}${typeof s.license === 'string' ? ` (${s.license})` : ''}`);
  const year = typeof lights.date === 'string' && /^\d{4}$/.test(lights.date) ? lights.date : null;
  const when = year ? `a composite of ${year}, not live` : 'an undated composite, not live';
  const waterLine = water.derived === true
    ? `Water (for the glint): derived from the colour map by a stated rule, not a measured mask${typeof water.rule === 'string' ? ` (${water.rule})` : ''}.`
    : `Water (for the glint): ${named(water, 'a mask without a stated source')}.`;
  const sim = !simulated ? '' : realOnly ? ' Lights and water the data flag as simulated are left out (Real data only).'
    : ' Parts of the lights or water are simulated, not measured (left out under Real data only).';
  return `Night side: city lights from ${named(lights, 'a picture without a stated source')}, ${when}; their warm colour and ` +
    `brightness on screen are display choices. ${waterLine} The Sun's glint on the water is computed lighting (an illustrative ` +
    `sea roughened by a ${SEA_GLINT.windMs} m/s wind), not data.${sim}` +
    `${dropped ? ' Set aside for now to keep the frame rate (it returns when the device keeps up).' : ''}`;
}

/** The clouds (not only their shadows) are dropped once the governor's tile scale passes this (its second step down). */
export const CLOUD_DROP_SCALE = 1.2;
/** The drift's starting moment when a clouds channel states no date the app can read: J2000.0 (2000-01-01 12:00 UTC). */
export const CLOUD_EPOCH_MS = Date.UTC(2000, 0, 1, 12);
const DAY_MS = 86400000;

/**
 * The moment a clouds snapshot is dated (index.json channels.clouds.date): "YYYY-MM-DD" is 12:00 UTC of that day,
 * "YYYY-MM" and "YYYY" the first day of that month or year at 12:00 UTC; anything else is null.
 * @param {unknown} date @returns {number | null}
 */
export function snapshotTimeMs(date) {
  const m = typeof date === 'string' ? /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(date) : null;
  if (!m) return null;
  const mo = m[2] ? Number(m[2]) : 1, d = m[3] ? Number(m[3]) : 1;
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? Date.UTC(Number(m[1]), mo - 1, d, 12) : null;
}

/**
 * The clouds' simulated drift: the angle (radians, east positive) the cloud layer has turned about the body's axis
 * at app time `timeMs`, from where the snapshot has it at `snapshotMs`: a sway, EARTH_CLOUDS.driftMaxDeg
 * sin(driftDegPerDay / driftMaxDeg x days), east first, at most driftDegPerDay, never more than driftMaxDeg from the
 * snapshot's place at any date (the layer turning east for ever, up to v170, stood 114 degrees off a year on: the
 * snapshot's south-east Pacific deck drawn over a southern Africa it shows clear). Zero under "Real data only".
 * @param {number} timeMs @param {number} snapshotMs @param {boolean} realOnly
 */
export function cloudDriftRad(timeMs, snapshotMs, realOnly) {
  if (realOnly || !Number.isFinite(timeMs) || !Number.isFinite(snapshotMs)) return 0;
  const max = EARTH_CLOUDS.driftMaxDeg, days = (timeMs - snapshotMs) / DAY_MS;
  // The phase taken modulo a whole turn first, so it stays exact years after the snapshot.
  const turns = (EARTH_CLOUDS.driftDegPerDay / max) * days / (2 * Math.PI);
  return max * Math.sin(2 * Math.PI * (turns - Math.round(turns))) * Math.PI / 180;
}

/**
 * What Earth's card says about its clouds, from the index's clouds channel (its source, credit and date), never
 * typed here: one real snapshot and its date (not live); the drift called simulated motion, or stopped under
 * "Real data only"; the cloud height and the shadows called illustrative.
 * @param {any} channel  the index's channels.clouds
 * @param {{realOnly: boolean, shadows: boolean, dropped: boolean}} how
 *        shadows: drawn now; dropped: the clouds set aside by the governor
 */
export function cloudsCardNote(channel, { realOnly, shadows, dropped }) {
  const c = channel && typeof channel === 'object' ? channel : {};
  const s = c.source && typeof c.source === 'object' ? c.source : {};
  const who = typeof s.credit?.text === 'string' ? s.credit.text.replace(/\.$/, '').replace(/^Clouds: /, '')
    : `${typeof s.title === 'string' ? s.title : 'a picture without a stated source'}${typeof s.license === 'string' ? ` (${s.license})` : ''}`;
  const date = typeof c.date === 'string' ? c.date : typeof s.date === 'string' ? s.date : null;
  const when = snapshotTimeMs(date) !== null ? `one snapshot of ${date}, not live` : 'one snapshot of an unstated date (to verify), not live';
  const rate = EARTH_CLOUDS.driftDegPerDay, max = EARTH_CLOUDS.driftMaxDeg;
  const motion = realOnly
    ? 'Real data only: they do not move; the snapshot is shown where it was taken.'
    : `Their slow drift (the whole layer swaying east and west about Earth's axis with the app clock, at most ${rate} degrees a day and never more than ${max} degrees from where the snapshot has them) is simulated motion, not data.`;
  const shade = shadows
    ? ` Their shadows are computed for clouds taken to be ${EARTH_CLOUDS.heightKm} km high (illustrative), so they fall beside each cloud on the side away from the Sun.`
    : ' Their shadows are set aside for now to keep the frame rate.';
  return `Clouds: ${who}, ${when}. ${motion}${dropped ? ' Set aside for now to keep the frame rate (they return when the device keeps up).' : shade}` +
    `${typeof s.accuracy === 'string' ? ` ${s.accuracy}` : ''}`;
}

/**
 * @param {{tiles?: {tier?: string, gpu?: import('../bodystream.js').TileGpu,
 *          fetchJson?: (url: string, sha256: string) => Promise<any>, fetchImage?: (url: string, signal: AbortSignal) => Promise<any>}}} [opts]
 *        tiles: the tile stream's tier (default: this device's); where each body's tiles are comes from meta.json (setTileSources)
 * @returns {Layer & {setState: (state: SolarSystemState) => void, setPicture: (id: string, image: TexImageSource) => void,
 *            pictureCount: () => number, screenOf: (id: string) => ({x: number, y: number, w: number} | null),
 *            setRingProfile: (image: TexImageSource) => void, setRealOnly: (on: boolean) => void,
 *            apparentPx: (id: string) => number, cardNote: (id: string) => string | null, illustrative: (id: string) => boolean,
 *            setGovernorScale: (scale: number) => void, tiles: () => (object | null), farTint: (id: string) => (readonly number[] | null),
 *            setTileSources: (list: readonly import('../../types/providers.js').TileSource[]) => void,
 *            setSurfaceView: (id: string, view: string) => boolean, surfaceView: (id: string) => (string | null),
 *            surfaceSwitch: (id: string) => ({current: string, options: readonly {id: string, label: string}[]} | null),
 *            setSunDisc: (image: TexImageSource | null, description: import('../sun.js').SunDisc | null) => (Promise<void> | undefined)}} */
export function createBodiesLayer(opts = {}) {
  /** @type {Renderer} */ let renderer;
  /** @type {WebGL2RenderingContext} */ let gl;
  /** @type {Program} */ let bodyProgram;
  /** @type {Program} */ let orbitProgram;
  /** @type {WebGLVertexArrayObject} */ let sphereVao;
  /** @type {WebGLBuffer[]} */ const owned = [];
  let sphereIndexCount = 0, bytes = 0;
  /** @type {SolarSystemState | null} */ let state = null;
  /** @type {{id: string, vao: WebGLVertexArrayObject, buffer: WebGLBuffer, count: number, aAu: number}[]} */
  let orbits = [];
  /** @type {{fs: FrameState, orbitAlpha: Map<string, number>} | null} */ let prepared = null;
  // The moons' orbits (uploaded again once a day of clock has passed) and what this frame draws of the moons.
  /** @type {{id: string, parent: string, vao: WebGLVertexArrayObject, buffer: WebGLBuffer, count: number}[]} */
  let moonOrbits = [];
  let moonOrbitsAtMs = NaN;
  /** @typedef {{b: typeof MOON_BODIES[number], at: Vec3, drawM: number, light: number, truePx: number}} MoonDraw */
  /** @type {{globes: MoonDraw[], orbits: {id: string, parent: string, alpha: number}[], parents: string[]}} */
  let moonFrame = { globes: [], orbits: [], parents: [] };
  let moonsDrawn = 0;
  /** @type {Map<string, WebGLTexture>} */ const pictures = new Map();
  let drawn = 0;
  /** @type {WebGLTexture | null} */ let ringProfile = null;
  let ringBytes = 0;
  let realOnly = false;
  /** What a body of SURFACE_VIEWS shows (its card's switch), by id; a body not here shows its initial view. @type {Map<string, string>} */
  const views = new Map();
  // The tiled globes.
  /** @type {Program} */ let tileProgram;
  /** @type {WebGLVertexArrayObject} */ let gridVao;
  /** The tiled globe's other programs (relief, earthx), each with its VAO on the shared grid, made when first used. */
  /** @type {Map<string, {program: Program, vao: WebGLVertexArrayObject}>} */ const variants = new Map();
  /** @type {WebGLBuffer | null} */ let gridBuffer = null;
  /** @type {WebGLBuffer | null} */ let gridIndices = null;
  let gridIndexCount = 0;
  /** @type {ReturnType<typeof createTileStream> | null} */ let stream = null;
  let governorScale = 1;
  /** The bodies meta.json names tiles for (data.js tileSources). @type {readonly import('../../types/providers.js').TileSource[]} */
  let tileSources = [];
  /** What each tiled body's tiles do (bodystream.js tileMode: 'coarse' for a small globe, 'full' close up); absent: off. */
  /** @type {Map<string, 'coarse' | 'full'>} */ const tileModes = new Map();
  /** Each drawn tiled body's tiles' share over its far picture this frame (bodystream.js coarseShare; 1 when 'full'). */
  /** @type {Map<string, number>} */ let overs = new Map();
  // The atmospheres: a LUT and the parameters in units of a, by body, made when first drawn; the rim's program.
  /** @type {Map<string, {texture: WebGLTexture, units: import('../atmosphere.js').AtmosphereUnits, tDown: number[]}>} */
  const airs = new Map();
  /** @type {Program | null} */ let shellProgram = null;
  /** @type {WebGLVertexArrayObject | null} */ let shellVao = null;
  /** @type {WebGLBuffer | null} */ let spherePositions = null;
  /** @type {WebGLBuffer | null} */ let sphereIndices = null;
  let tier = 'desktop';
  /** @type {ReturnType<typeof createSunPainter> | null} */ let sunPainter = null;
  // What the last frame drew of the air: the rims (id, radius on screen, analytic share), the steps, the haze.
  /** @type {{rims: {id: string, px: number, analytic: number}[], steps: number, haze: boolean}} */
  let airFrame = { rims: [], steps: 0, haze: true };
  /** @typedef {{level: number, face: number, x: number, y: number, draw: import('../bodystream.js').TileDraw,
   *             aux: import('../bodystream.js').TileDraw | null, earthx: import('../bodystream.js').TileDraw | null}} Patch
   *             aux: its relief, earthx: its lights and water (null: the body has none drawn) */
  /** @type {Map<string, Patch[]>} */ let patches = new Map();
  /** Each body's cloud patches this frame (cloud frame: the body frame turned by `drift` about its axis); shadows: drawn too. */
  /** @type {Map<string, {drift: number, shadows: boolean, list: {level: number, face: number, x: number, y: number, draw: import('../bodystream.js').TileDraw}[]}>} */
  let cloudPatches = new Map();
  /** @type {{program: Program, vao: WebGLVertexArrayObject} | null} */ let cloudVariant = null;
  const FACE = [0, 1, 2, 3, 4, 5].map((f) => { const { c, r, u } = faceAxes(f); return new Float32Array([...c, ...r, ...u]); });
  const bounds = { a0: 0, a1: 0, b0: 0, b1: 0 }, win = { level: 0, x: 0, y: 0, scale: 0, offsetS: 0, offsetT: 0 };
  const centre = new Float64Array(3);
  // What the last frame's patches showed: their own tile, an ancestor standing in, or the small picture.
  let tileFrame = newTileFrame();

  function newTileFrame() {
    // relief: patches drawn with relief; reliefOwn / reliefAncestor: from their own aux tile or an ancestor's; reliefNone: the smooth sphere.
    // earthx, earthxOwn, earthxAncestor, earthxNone: the same for Earth's lights and water (none: no lights, no glint).
    // clouds, cloudsOwn, cloudsAncestor, cloudsNone: the cloud patches (their own frame); cloudShadows: their shadows drawn; cloudDriftDeg.
    // holes: patches drawn where the index gives the tile (or the one standing in) unimaged texels.
    // modes: each drawn body's tile mode ('coarse' or 'full'); over: the tiles' share over its far picture.
    return { patches: 0, own: 0, ancestor: 0, picture: 0, fading: 0, finest: -1, holes: 0, relief: 0, reliefOwn: 0, reliefAncestor: 0, reliefNone: 0,
      earthx: 0, earthxOwn: 0, earthxAncestor: 0, earthxNone: 0, clouds: 0, cloudsOwn: 0, cloudsAncestor: 0, cloudsNone: 0,
      cloudShadows: false, cloudDriftDeg: 0, modes: /** @type {Record<string, string>} */ ({}), over: /** @type {Record<string, number>} */ ({}) };
  }

  function freeOrbits() {
    for (const o of orbits) { renderer.free(o.buffer); renderer.free(o.vao); bytes -= o.count * 12; }
    orbits = [];
  }

  function freeMoonOrbits() {
    for (const o of moonOrbits) { renderer.free(o.buffer); renderer.free(o.vao); bytes -= o.count * 12; }
    moonOrbits = [];
    moonOrbitsAtMs = NaN;
  }

  return {
    id: 'bodies',

    init(r) {
      renderer = r;
      gl = r.gl;
      bodyProgram = r.program(BODY_VERTEX, BODY_FRAGMENT);
      orbitProgram = r.program(ORBIT_VERTEX, ORBIT_FRAGMENT);
      const mesh = unitSphere(128, 64);   // a smooth limb close up (8,385 vertices, 16-bit indices)
      sphereVao = r.vertexArray();
      gl.bindVertexArray(sphereVao);
      const positions = r.buffer(gl.ARRAY_BUFFER, mesh.positions);
      gl.enableVertexAttribArray(bodyProgram.attributes.aPos);
      gl.vertexAttribPointer(bodyProgram.attributes.aPos, 3, gl.FLOAT, false, 0, 0);
      const indices = r.buffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
      gl.bindVertexArray(null);
      owned.push(positions, indices);
      spherePositions = positions;
      sphereIndices = indices;
      sphereIndexCount = mesh.indices.length;
      bytes = mesh.positions.byteLength + mesh.indices.byteLength;
      const made = profileTexture(r, illustrativeProfile());
      ringProfile = made.texture;
      ringBytes = made.bytes;
      // The tiled globes: one shared patch grid, and the stream (nothing is fetched until a body is approached).
      tileProgram = r.program(TILE_VERTEX, TILE_FRAGMENT);
      const g = tileGrid(TILE_GRID);
      gridVao = r.vertexArray();
      gl.bindVertexArray(gridVao);
      gridBuffer = r.buffer(gl.ARRAY_BUFFER, g.grid);
      gl.enableVertexAttribArray(tileProgram.attributes.aPos);
      gl.vertexAttribPointer(tileProgram.attributes.aPos, 3, gl.FLOAT, false, 0, 0);
      gridIndices = r.buffer(gl.ELEMENT_ARRAY_BUFFER, g.indices);
      gl.bindVertexArray(null);
      owned.push(gridBuffer, gridIndices);
      gridIndexCount = g.indices.length;
      bytes += g.grid.byteLength + g.indices.byteLength;
      const t = opts.tiles ?? {};
      tier = t.tier ?? (typeof globalThis.window?.matchMedia === 'function' ? detectTier() : 'desktop');
      stream = createTileStream({ ...t, tier, gpu: t.gpu ?? createTileArrays(r) });
      stream.setSources(tileSources.filter((x) => TILED_BODIES.includes(x.body)));
      sunPainter = createSunPainter(r, { positions, indices, count: sphereIndexCount, tier });
    },

    /** The Sun's real full-disc picture and its description (sun.js parseSunDisc); null takes it away. */
    setSunDisc(image, description) { return sunPainter?.setDisc(image, description); },

    /** The rings' real profile (rings.py's PNG), for their shadow on Saturn: the scene gives it with the rings layer's. */
    setRingProfile(image) {
      if (!renderer) return;
      if (ringProfile) renderer.free(ringProfile);
      const made = profileTexture(renderer, image);
      ringProfile = made.texture;
      ringBytes = made.bytes;
    },

    /** A body's picture (earth_color, moon_color): an equirectangular map centred on longitude 0. */
    setPicture(id, image) {
      if (!renderer) return;
      const old = pictures.get(id);
      if (old) renderer.free(old);
      const t = renderer.texture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      pictures.set(id, t);
    },

    pictureCount: () => pictures.size,

    /**
     * What a body of SURFACE_VIEWS shows (Venus: 'clouds' or 'surface'); false for a body or view it does not have.
     * @param {string} id @param {string} view
     */
    setSurfaceView(id, view) {
      if (!SURFACE_VIEWS[id]?.options.some((o) => o.id === view)) return false;
      views.set(id, view);
      return true;
    },

    /** What a body of SURFACE_VIEWS shows now, or null for another body. @param {string} id */
    surfaceView: (id) => (SURFACE_VIEWS[id] ? viewOf(id) : null),

    /**
     * The card's switch for a body (its options and what is shown), or null: only a body of SURFACE_VIEWS whose tiles
     * meta.json names (and that "Real data only" does not leave out: a map it calls simulated).
     * @param {string} id
     */
    surfaceSwitch(id) {
      const v = SURFACE_VIEWS[id], src = stream?.source(id);
      if (!v || !src || !TILED_BODIES.includes(id) || (realOnly && src.simulated)) return null;
      return { current: viewOf(id), options: v.options.map((o) => ({ id: o.id, label: o.label })) };
    },

    /** "Real data only": Saturn's illustrative stand-in is not drawn. */
    setRealOnly(on) { realOnly = !!on; sunPainter?.setRealOnly(realOnly); },

    /** A body's radius on screen in the last prepared frame (CSS px; 0 behind the eye or unknown). @param {string} id */
    apparentPx(id) {
      const at = state?.positionsM[id], b = bodyById(id);
      if (!at || !b || !prepared) return 0;
      const p = project(prepared.fs, at);
      return p && p.w > 0 ? sizePx(prepared.fs, b.equatorialRadiusKm * M_PER_KM, p.w) : 0;
    },

    /** The card's line about a body's globe, or null when it has none to add. @param {string} id */
    cardNote(id) {
      if (id === 'sun' && sunPainter?.on()) return sunPainter.cardNote();
      const moon = MOON_BODIES.find((m) => m.id === id), el = moonElementsById(id), parent = moon && bodyById(moon.parent);
      if (moon && el && parent) return moonCardNote(moon, el, parent);
      const air = atmosphereCardNote(id, { hazeDropped: !atmosphereLevel(tier, governorScale).haze, realOnly });
      if (id === 'saturn') return [saturnCardNote({ mapped: pictures.has(id), realOnly }), air].filter(Boolean).join(' ');
      if (id === 'uranus') return [globeCardNote(id, air), URANUS_RINGS_CARD_NOTE].filter(Boolean).join(' ');
      if (SURFACE_VIEWS[id]) {
        const src = stream?.source(id), named = !!src && TILED_BODIES.includes(id) && !(realOnly && src.simulated);
        const surface = viewOf(id) === 'surface' && named && stream?.info(id) ? globeCardNote(id, null) : null;
        return [venusCardNote({ view: viewOf(id), realOnly, named, surface, credits: src?.credits ?? [] }), air].filter(Boolean).join(' ');
      }
      return globeCardNote(id, air);
    },

    /** The bodies meta.json names surface tiles for: only these are streamed (the others keep their picture). */
    setTileSources(list) {
      tileSources = [...list];
      stream?.setSources(tileSources.filter((x) => TILED_BODIES.includes(x.body)));
    },

    /** The frame-rate governor's factor (>= 1 coarsens the tiles' level of detail). @param {number} scale */
    setGovernorScale(scale) { governorScale = scale >= 1 ? scale : 1; sunPainter?.setGovernorScale(governorScale); },

    /** The tile stream's counters (for the debug hook and tests). */
    tiles: () => (stream ? { ...stream.stats(), frame: tileFrame } : null),

    /** Whether a body's globe shows something illustrative (Saturn's stand-in, Venus's simulated cloud streaks). A real map's unimaged grey is not. @param {string} id */
    illustrative: (id) => (id === 'saturn' || deckShown(id)) && !realOnly,

    /** The flat colour a body's far globe is drawn in (its map's mean once loaded, else bodies.js tint). @param {string} id */
    farTint: (id) => { const b = BODIES.find((x) => x.id === id); return b ? farTint(b) : null; },

    /** New positions and orbits (from the app clock). Orbits are rebuilt only when given. */
    setState(next) {
      const rebuild = !state || state.orbitsAu !== next.orbitsAu;
      state = next;
      if (renderer && next.moons && !(Math.abs(next.moons.atMs - moonOrbitsAtMs) <= MOON_ORBIT_REFRESH_DAYS * DAY_MS)) buildMoonOrbits(next.moons);
      if (!rebuild || !renderer) return;
      freeOrbits();
      for (const [id, au] of Object.entries(next.orbitsAu)) {
        const count = au.length / 3;
        const q = new Int32Array(au.length);
        for (let i = 0; i < au.length; i++) q[i] = Math.round(au[i] * AU_M / ORBIT_STEP_M);
        const vao = renderer.vertexArray();
        gl.bindVertexArray(vao);
        const buffer = renderer.buffer(gl.ARRAY_BUFFER, q);
        gl.enableVertexAttribArray(orbitProgram.attributes.aQ);
        gl.vertexAttribIPointer(orbitProgram.attributes.aQ, 3, gl.INT, 0, 0);
        gl.bindVertexArray(null);
        let aAu = 0;
        for (let i = 0; i < count; i++) aAu = Math.max(aAu, Math.hypot(au[i * 3], au[i * 3 + 1], au[i * 3 + 2]));
        orbits.push({ id, vao, buffer, count, aAu });
        bytes += q.byteLength;
      }
    },

    prepare(fs) {
      drawn = 0;
      /** @type {Map<string, number>} */
      const orbitAlpha = new Map();
      if (state) {
        for (const o of orbits) {
          // Its size at the camera's own scale (radius against the focus distance): judged from the eye's distance
          // to the Sun, an orbit the eye sits on would pass for small while it cuts the view as a straight line.
          const px = sizePx(fs, o.aAu * AU_M, 1);
          const a = sizeWindowAlpha(px, ORBIT_WINDOW) * ORBIT_ALPHA;
          if (a > 0) orbitAlpha.set(o.id, a);
        }
      }
      prepared = { fs, orbitAlpha };
      prepareMoons(fs);
      const animating = prepareTiles(fs);
      return { want: 0, bytes: bytes + ringBytes + airBytes() + (sunPainter?.bytes() ?? 0) + (stream?.bytes() ?? 0), animating };
    },

    opaque(fs, pass) {
      if (prepared?.fs !== fs || !state) return;
      const sun = state.positionsM.sun;
      const u = bodyProgram.uniforms;
      gl.useProgram(bodyProgram.handle);
      renderer.bindFrame(bodyProgram, fs);
      gl.bindVertexArray(sphereVao);
      // The rings' profile on its own unit, for Saturn's globe (uRings says which body takes it).
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, ringProfile);
      gl.uniform1i(u.uRingProfile, 1);
      for (const b of BODIES) {
        const at = state.positionsM[b.id];
        if (!at) continue;
        // A tiled globe is its patches (below); the depth-only pass keeps the coarse sphere.
        if (!pass.depthOnly && patches.has(b.id)) continue;
        // The Sun: its own painter, after the others (it changes the program).
        if (!pass.depthOnly && b.kind === 'star' && sunPainter?.on()) continue;
        const aKm = b.equatorialRadiusKm ?? b.radiusKm;
        renderer.bindLocal(bodyProgram, fs, at, aKm * M_PER_KM);
        gl.uniform3f(u.uShape, 1, 1, (b.polarRadiusKm ?? aKm) / aKm);
        gl.uniform1f(u.uRings, b.id === 'saturn' ? 1 : 0);
        const giant = GIANT_IDS.includes(b.id);
        gl.uniform1f(u.uGiant, giant ? 1 : 0);
        gl.uniform1f(u.uFill, giant && !realOnly ? 1 : 0);
        // Venus's cloud deck (its streaks simulated: not under "Real data only"); the surface view draws its tiles (or, far, the flat colour).
        const deck = deckShown(b.id);
        gl.uniform2f(u.uDeck, deck ? 1 : 0, deck && !realOnly ? 1 : 0);
        gl.uniform1f(u.uPolarFlat, (aKm / (b.polarRadiusKm ?? aKm)) ** 2);
        const d = [sun[0] - at[0], sun[1] - at[1], sun[2] - at[2]], n = Math.hypot(...d) || 1;
        if (b.id === 'saturn') {
          gl.uniform2f(u.uRingRange, RING_INNER_KM / aKm, RING_OUTER_KM / aKm);
          gl.uniform1f(u.uRingSunAngle, SUN_RADIUS_M / n);
        }
        gl.uniform3f(u.uSunDir, d[0] / n, d[1] / n, d[2] / n);
        gl.uniform3fv(u.uTint, farTint(b));
        gl.uniform1f(u.uGlow, b.kind === 'star' ? 1 : 0);
        gl.uniformMatrix3fv(u.uBodyRot, false, state.rotations?.[b.id] ?? IDENTITY);
        bindAir(u, b.id, fs, at, aKm * M_PER_KM, state.rotations?.[b.id] ?? IDENTITY, d);
        const picture = pictures.get(b.id);
        gl.uniform1f(u.uMapped, picture ? 1 : 0);
        if (picture) {
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, picture);
          gl.uniform1i(u.uMap, 0);
        }
        gl.drawElements(gl.TRIANGLES, sphereIndexCount, gl.UNSIGNED_SHORT, 0);
        // A depth-only pass draws nothing visible: only the visible pass counts.
        if (!pass.depthOnly) drawn++;
      }
      drawMoonGlobes(fs, pass);
      if (!pass.depthOnly) for (const [id, list] of patches) { drawPatches(fs, id, list); drawn++; }
      const star = BODIES.find((b) => b.kind === 'star');
      if (!pass.depthOnly && star && sunPainter?.on() && state.positionsM[star.id]) {
        sunPainter.disc(fs, state.positionsM[star.id], state.rotations?.[star.id] ?? IDENTITY, star.tint);
        drawn++;
      }
    },

    lines(fs) {
      if (prepared?.fs !== fs) return;
      for (const [id, c] of cloudPatches) drawClouds(fs, id, c);
      if (sunPainter?.on() && state?.positionsM.sun) sunPainter.corona(fs, state.positionsM.sun, state.rotations?.sun ?? IDENTITY);
      drawRims(fs);
      drawMoonOrbits(fs);
      if (!prepared.orbitAlpha.size) return;
      gl.useProgram(orbitProgram.handle);
      renderer.bindFrame(orbitProgram, fs);
      renderer.bindLattice(orbitProgram, fs, fs.origins.heliocentre, ORBIT_STEP_M);
      for (const o of orbits) {
        const a = prepared.orbitAlpha.get(o.id);
        if (!a) continue;
        gl.uniform4f(orbitProgram.uniforms.uColour, ORBIT_COLOUR[0], ORBIT_COLOUR[1], ORBIT_COLOUR[2], a);
        gl.bindVertexArray(o.vao);
        gl.drawArrays(gl.LINE_LOOP, 0, o.count);
      }
    },

    /** Where a body is on screen in the last prepared frame (for tests and markers). @param {string} id */
    screenOf(id) {
      const at = state?.positionsM[id];
      return at && prepared ? project(prepared.fs, at) : null;
    },

    dispose() {
      sunPainter?.dispose();
      sunPainter = null;
      stream?.dispose();
      stream = null;
      patches = new Map();
      cloudPatches = new Map();
      if (cloudVariant) { renderer.free(cloudVariant.vao); renderer.free(cloudVariant.program); }
      cloudVariant = null;
      freeOrbits();
      freeMoonOrbits();
      for (const t of pictures.values()) renderer.free(t);
      pictures.clear();
      if (ringProfile) renderer.free(ringProfile);
      ringProfile = null;
      for (const v of variants.values()) { renderer.free(v.vao); renderer.free(v.program); }
      variants.clear();
      for (const a of airs.values()) renderer.free(a.texture);
      airs.clear();
      if (shellVao) renderer.free(shellVao);
      if (shellProgram) renderer.free(shellProgram);
      shellVao = null; shellProgram = null;
      for (const o of [...owned, sphereVao, bodyProgram, orbitProgram, gridVao, tileProgram]) renderer.free(o);
      owned.length = 0;
      prepared = null;
    },

    stats: () => ({ state: state ? 'ready' : 'empty', resident: state ? BODIES.length : 0, drawn,
      views: Object.fromEntries(Object.keys(SURFACE_VIEWS).map((id) => [id, viewOf(id)])),
      bytes: bytes + ringBytes + airBytes() + (sunPainter?.bytes() ?? 0) + (stream?.bytes() ?? 0), tiles: stream ? { ...stream.stats(), frame: tileFrame } : undefined,
      atmosphere: { ...airFrame, rims: airFrame.rims.map((r) => ({ ...r })), luts: [...airs.keys()] }, sun: sunPainter?.stats() ?? null,
      moons: { parents: [...moonFrame.parents], globes: moonFrame.globes.map((g) => ({ id: g.b.id, truePx: g.truePx, light: g.light })),
        orbits: moonFrame.orbits.map((o) => ({ ...o })), drawn: moonsDrawn, orbitsBuilt: moonOrbits.length } })
  };

  /**
   * Upload the moons' orbits (int32 lattices of MOON_ORBIT_STEP_M about their parent's centre).
   * @param {NonNullable<SolarSystemState['moons']>} moons
   */
  function buildMoonOrbits(moons) {
    freeMoonOrbits();
    for (const [id, m] of Object.entries(moons.orbitsM)) {
      const parent = MOON_BODIES.find((b) => b.id === id)?.parent;
      if (!parent) continue;
      const q = new Int32Array(m.length);
      for (let i = 0; i < m.length; i++) q[i] = Math.round(m[i] / MOON_ORBIT_STEP_M);
      const vao = renderer.vertexArray();
      gl.bindVertexArray(vao);
      const buffer = renderer.buffer(gl.ARRAY_BUFFER, q);
      gl.enableVertexAttribArray(orbitProgram.attributes.aQ);
      gl.vertexAttribIPointer(orbitProgram.attributes.aQ, 3, gl.INT, 0, 0);
      gl.bindVertexArray(null);
      moonOrbits.push({ id, parent, vao, buffer, count: m.length / 3 });
      bytes += q.byteLength;
    }
    moonOrbitsAtMs = moons.atMs;
  }

  /**
   * What this frame draws of the moons: only the systems whose planet is large enough on screen (moons.js moonGate);
   * for each, its moons' globes (moonPoint: a dimmed disc while small) and orbit lines (in MOON_ORBIT_WINDOW at the
   * focus distance's scale). Nothing else is looked at.
   * @param {FrameState} fs
   */
  function prepareMoons(fs) {
    moonFrame = { globes: [], orbits: [], parents: [] };
    if (!state?.moons || !fs.eye) return;
    for (const [parentId, ids] of Object.entries(MOON_SYSTEMS)) {
      const pAt = state.positionsM[parentId], pb = bodyById(parentId);
      if (!pAt || !pb) continue;
      const parentPx = onScreen(fs, pAt, pb.equatorialRadiusKm * M_PER_KM).px, gate = moonGate(parentPx);
      if (!(gate > 0)) continue;
      const lineGate = gate * moonOrbitParentFade(parentPx);
      moonFrame.parents.push(parentId);
      for (const id of ids) {
        const b = MOON_BODIES.find((x) => x.id === id), at = state.positionsM[id], el = moonElementsById(id);
        if (!b || !at || !el) continue;
        const aM = b.equatorialRadiusKm * M_PER_KM, px = onScreen(fs, at, aM).px;
        const { drawPx, light } = moonPoint(px, gate);
        if (light > 0) moonFrame.globes.push({ b, at, drawM: Number.isFinite(px) ? aM * drawPx / px : aM, light, truePx: px });
        const alpha = sizeWindowAlpha(sizePx(fs, el.aKm * 1000, 1), MOON_ORBIT_WINDOW) * MOON_ORBIT_ALPHA * lineGate;
        if (alpha > 0) moonFrame.orbits.push({ id, parent: parentId, alpha });
      }
    }
  }

  /**
   * The moons' globes this frame (prepareMoons), with the body program and sphere already bound by opaque().
   * @param {FrameState} fs @param {{depthOnly?: boolean}} pass
   */
  function drawMoonGlobes(fs, pass) {
    if (!pass.depthOnly) moonsDrawn = 0;
    if (!state || !moonFrame.globes.length) return;
    const u = bodyProgram.uniforms, sun = state.positionsM.sun;
    gl.uniform1f(u.uRings, 0);
    gl.uniform1f(u.uGiant, 0);
    gl.uniform1f(u.uFill, 0);
    gl.uniform1f(u.uGlow, 0);
    gl.uniform1f(u.uMapped, 0);
    gl.uniform2f(u.uDeck, 0, 0);
    for (const { b, at, drawM, light } of moonFrame.globes) {
      const [a, bb, c] = b.shapeKm;
      renderer.bindLocal(bodyProgram, fs, at, drawM);
      gl.uniform3f(u.uShape, 1, bb / a, c / a);
      gl.uniform1f(u.uPolarFlat, (a / c) ** 2);
      const d = [sun[0] - at[0], sun[1] - at[1], sun[2] - at[2]], n = Math.hypot(...d) || 1;
      gl.uniform3f(u.uSunDir, d[0] / n, d[1] / n, d[2] / n);
      gl.uniform3f(u.uTint, b.tint[0] * light, b.tint[1] * light, b.tint[2] * light);
      const m = state.moons?.rotations[b.id] ?? IDENTITY;
      gl.uniformMatrix3fv(u.uBodyRot, false, m);
      bindAir(u, b.id, fs, at, drawM, m, d);
      gl.drawElements(gl.TRIANGLES, sphereIndexCount, gl.UNSIGNED_SHORT, 0);
      if (!pass.depthOnly) { drawn++; moonsDrawn++; }
    }
  }

  /** The moons' orbit lines this frame (prepareMoons), each about its parent's place. @param {FrameState} fs */
  function drawMoonOrbits(fs) {
    if (!state || !moonFrame.orbits.length) return;
    gl.useProgram(orbitProgram.handle);
    renderer.bindFrame(orbitProgram, fs);
    let bound = '';
    for (const { id, parent, alpha } of moonFrame.orbits) {
      const o = moonOrbits.find((x) => x.id === id), at = state.positionsM[parent];
      if (!o || !at) continue;
      if (bound !== parent) { renderer.bindLattice(orbitProgram, fs, at, MOON_ORBIT_STEP_M); bound = parent; }
      gl.uniform4f(orbitProgram.uniforms.uColour, MOON_ORBIT_COLOUR[0], MOON_ORBIT_COLOUR[1], MOON_ORBIT_COLOUR[2], alpha);
      gl.bindVertexArray(o.vao);
      gl.drawArrays(gl.LINE_LOOP, 0, o.count);
    }
  }

  /**
   * A planet's (or the Moon's) card line about its globe and air: its tiles' map, or what its far globe is.
   * @param {string} id @param {string | null} air  atmosphereCardNote's line
   */
  function globeCardNote(id, air) {
    const info = stream?.info(id), b = BODIES.find((x) => x.id === id);
    // Not drawn under "Real data only" (prepareTiles): the globe's tint, and the air.
    if (!info || !b || (realOnly && info.entry.simulated)) {
      // Earth and the Moon have their pictures (their own card lines); the planets and Pluto say what their globe is.
      if (!b || (b.kind !== 'planet' && b.kind !== 'dwarf_planet') || id === 'earth' || pictures.has(id)) return air;
      const src = stream?.source(id);
      const named = !!src && TILED_BODIES.includes(id) && !(realOnly && src.simulated);
      const globe = untiledCardNote({ named, simulated: !!src?.simulated, credits: src?.credits ?? [], mean: !!stream?.meanColour(id) });
      return [globe, air].filter(Boolean).join(' ');
    }
    const note = tileCardNote(info, b.equatorialRadiusKm);
    const relief = reliefDrawn(id) ? stream?.reliefInfo(id) : null;
    const night = earthxDrawn(id) ? earthxCardNote(stream?.channelJson(id, 'earthx'),
      { simulated: !!stream?.channelInfo(id, 'earthx')?.simulated, realOnly, dropped: !stream?.extrasOn('earthx') }) : null;
    const clouds = stream?.hasChannel(id, 'clouds') ? cloudsCardNote(stream.channelJson(id, 'clouds'),
      { realOnly, shadows: governorScale <= RELIEF_DROP_SCALE, dropped: !stream.extrasOn('clouds') }) : null;
    return [note, relief ? reliefCardNote(relief, b.equatorialRadiusKm, { lunar: id === 'moon', dropped: !stream?.auxOn() }) : null, air, night, clouds]
      .filter(Boolean).join(' ');
  }

  /** What a body of SURFACE_VIEWS shows (its initial view until the card's switch is used). @param {string} id */
  function viewOf(id) { return views.get(id) ?? SURFACE_VIEWS[id]?.initial ?? ''; }

  /** Whether a body's tiles may be asked for and drawn: every tiled body, but a SURFACE_VIEWS body only in a view with tiles. @param {string} id */
  function tilesWanted(id) {
    const v = SURFACE_VIEWS[id];
    return !v || !!v.options.find((o) => o.id === viewOf(id))?.tiles;
  }

  /** Whether a body is drawn as Venus's cloud deck now (its clouds view). @param {string} id */
  function deckShown(id) { return id === 'venus' && viewOf(id) === 'clouds'; }

  /** GPU bytes of the atmospheres' LUTs (RGBA16F). */
  function airBytes() { return airs.size * LUT_W * LUT_H * 8; }

  /**
   * The flat colour of a body's globe without a picture: its tiled map's mean colour once its level-0 tiles are in
   * (bodystream.js meanColour; never for a map not drawn under "Real data only"), else bodies.js tint. It changes only
   * while the body is drawn from tiles (the level-0 tiles cover it), so the far globe never pops.
   * @param {typeof BODIES[number]} b
   */
  function farTint(b) {
    if (!stream || !TILED_BODIES.includes(b.id) || !tilesWanted(b.id)) return b.tint;
    const src = stream.source(b.id);
    return (src && !(realOnly && src.simulated) && stream.meanColour(b.id)) || b.tint;
  }

  /**
   * A body's air: its LUT and units, made the first time (null: no air drawn for it).
   * @param {string} id
   */
  function airOf(id) {
    const p = atmosphereOf(id);
    if (!p) return null;
    let a = airs.get(id);
    if (!a) {
      const b = /** @type {typeof BODIES[number]} */ (BODIES.find((x) => x.id === id));
      const units = atmosphereUnits(p, b.equatorialRadiusKm);
      const texture = renderer.texture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, LUT_W, LUT_H, 0, gl.RGBA, gl.HALF_FLOAT, toHalf(transmittanceLut(units)));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      a = { texture, units, tDown: transmittance(units, 0, 1) };
      airs.set(id, a);
    }
    return a;
  }

  /**
   * A body's radius on screen (CSS px) and its distance from the eye (m), in this frame.
   * @param {FrameState} fs @param {Vec3} at @param {number} aM
   */
  function onScreen(fs, at, aM) {
    const eye = fs.eye ?? at;
    const dist = Math.hypot(eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]);
    return { dist, px: dist > aM ? sizePx(fs, aM, dist / fs.d) : Infinity };
  }

  /**
   * The atmosphere's uniforms on a globe program (BODY_FRAGMENT or a tile variant): the eye and the Sun in the
   * body frame always; the air's parameters and LUT (unit 8) where the body has air drawn, else uAtmOn 0.
   * @param {Record<string, any>} u @param {string} id @param {FrameState} fs @param {Vec3} at @param {number} aM
   * @param {readonly number[]} m  body -> world, column-major @param {readonly number[]} toSun  (any length)
   */
  function bindAir(u, id, fs, at, aM, m, toSun) {
    const toBody = (/** @type {readonly number[]} */ w) => [0, 1, 2].map((i) => m[3 * i] * w[0] + m[3 * i + 1] * w[1] + m[3 * i + 2] * w[2]);
    const n = Math.hypot(toSun[0], toSun[1], toSun[2]) || 1;
    const sunB = toBody([toSun[0] / n, toSun[1] / n, toSun[2] / n]);
    const eye = fs.eye ?? at;
    const eyeB = toBody([(eye[0] - at[0]) / aM, (eye[1] - at[1]) / aM, (eye[2] - at[2]) / aM]);
    gl.uniform3f(u.uSunBody, sunB[0], sunB[1], sunB[2]);
    gl.uniform3f(u.uEyeBody, eyeB[0], eyeB[1], eyeB[2]);
    gl.uniform1i(u.uAtmLut, 8);
    const air = onScreen(fs, at, aM).px >= MIN_PX ? airOf(id) : null;
    gl.uniform1f(u.uAtmOn, air ? 1 : 0);
    if (!air) return;
    const level = atmosphereLevel(tier, governorScale);
    airFrame.steps = level.steps;
    airFrame.haze = level.haze;
    setAirUniforms(u, air, level);
  }

  /**
   * @param {Record<string, any>} u @param {{texture: WebGLTexture, units: import('../atmosphere.js').AtmosphereUnits, tDown: number[]}} air
   * @param {{steps: number, haze: boolean}} level
   */
  function setAirUniforms(u, air, level) {
    const a = air.units;
    gl.activeTexture(gl.TEXTURE8);
    gl.bindTexture(gl.TEXTURE_2D, air.texture);
    gl.uniform1i(u.uAtmLut, 8);
    gl.uniform1f(u.uAtmHaze, level.haze ? 1 : 0);
    gl.uniform1i(u.uAtmSteps, level.steps);
    gl.uniform3fv(u.uAtmRay, a.ray);
    gl.uniform3fv(u.uAtmMieSca, a.mieSca);
    gl.uniform3fv(u.uAtmMieExt, a.mieExt);
    gl.uniform3fv(u.uAtmAbs, a.abs);
    gl.uniform4f(u.uAtmH, a.hR, a.hM, a.top, a.absCentre);
    gl.uniform2f(u.uAtmAbsG, a.absHalf, a.g);
    gl.uniform3fv(u.uAtmTau0, a.tau0);
    gl.uniform3fv(u.uAtmTau0R, a.tau0R);
    gl.uniform3fv(u.uAtmTau0M, a.tau0M);
    gl.uniform3fv(u.uAtmTDown, air.tDown);
    gl.activeTexture(gl.TEXTURE0);
  }

  /**
   * The rims: for each body with air, large enough on screen, a shell over its globe, added to what is drawn
   * (depth-tested, so a body in front hides it). Its radius covers the top of the air, a pixel's band and the
   * mesh's flat facets.
   * @param {FrameState} fs
   */
  function drawRims(fs) {
    airFrame.rims = [];
    if (!state || !fs.eye) return;
    const sun = state.positionsM.sun;
    /** @type {{b: typeof BODIES[number], at: Vec3, aM: number, px: number, dist: number, air: NonNullable<ReturnType<typeof airOf>>}[]} */
    const list = [];
    for (const b of BODIES) {
      const at = state.positionsM[b.id];
      if (!at || !atmosphereOf(b.id)) continue;
      const aM = b.equatorialRadiusKm * M_PER_KM, { px, dist } = onScreen(fs, at, aM);
      const air = px >= MIN_PX ? airOf(b.id) : null;
      if (air) list.push({ b, at, aM, px, dist, air });
    }
    if (!list.length) return;
    if (!shellProgram) {
      shellProgram = renderer.program(ATMOSPHERE_SHELL_VERTEX, ATMOSPHERE_SHELL_FRAGMENT);
      shellVao = renderer.vertexArray();
      gl.bindVertexArray(shellVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, spherePositions);
      gl.enableVertexAttribArray(shellProgram.attributes.aPos);
      gl.vertexAttribPointer(shellProgram.attributes.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sphereIndices);
      gl.bindVertexArray(null);
    }
    const p = shellProgram, u = p.uniforms;
    gl.useProgram(p.handle);
    renderer.bindFrame(p, fs);
    gl.bindVertexArray(shellVao);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const { b, at, aM, px, dist } of list) {
      const m = state.rotations?.[b.id] ?? IDENTITY;
      const q = b.polarRadiusKm / b.equatorialRadiusKm;
      // A device pixel's size at the body's distance, units of a.
      const pxA = dist / aM * 2 / (fs.fy * fs.cssH * fs.dpr);
      const analytic = analyticShare(px);
      renderer.bindLocal(p, fs, at, aM);
      gl.uniformMatrix3fv(u.uBodyRot, false, m);
      gl.uniform3f(u.uShape, 1, 1, q);
      bindAir(u, b.id, fs, at, aM, m, [sun[0] - at[0], sun[1] - at[1], sun[2] - at[2]]);
      // The unit sphere's facets (128 x 64) lie within 1 / cos(pi / 64) of the true sphere.
      gl.uniform1f(u.uShellR, (1 + (airs.get(b.id)?.units.top ?? 0) + pxA) / Math.cos(Math.PI / 64));
      gl.uniform1f(u.uPxA, pxA);
      gl.uniform1f(u.uAnalytic, analytic);
      // Far (the analytic profile in full): one draw, limb pixels mixed by coverage. Close: the sky's pixels added,
      // then the limb's blended MAX (shaders/atmosphere.js uLimbMode).
      const close = analytic < 1;
      gl.uniform1i(u.uLimbMode, close ? 1 : 0);
      gl.drawElements(gl.TRIANGLES, sphereIndexCount, gl.UNSIGNED_SHORT, 0);
      if (close) {
        gl.uniform1i(u.uLimbMode, 2);
        gl.blendEquation(gl.MAX);
        gl.drawElements(gl.TRIANGLES, sphereIndexCount, gl.UNSIGNED_SHORT, 0);
        gl.blendEquation(gl.FUNC_ADD);
      }
      airFrame.rims.push({ id: b.id, px, analytic });
    }
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  /**
   * Whether a tiled body is drawn with relief: its loaded index lists aux, and under "Real data only" a relief
   * the index calls partly simulated is not drawn.
   * @param {string} id
   */
  function reliefDrawn(id) {
    const r = stream?.reliefInfo(id);
    return !!r && !(realOnly && r.simulated);
  }

  /**
   * Whether a tiled body is drawn with its night lights and water: its loaded index lists earthx. Under "Real data
   * only" it still is: the shader leaves out each texel the channel flags simulated (uRealOnly), the rest is data.
   * @param {string} id
   */
  function earthxDrawn(id) { return !!stream?.hasChannel(id, 'earthx'); }

  /**
   * The program and VAO of a tiled globe drawn with relief, earthx and/or unimaged holes (tileFragment), made the first time.
   * @param {boolean} relief @param {boolean} earthx @param {boolean} [holes]
   */
  function tileVariant(relief, earthx, holes = false) {
    const key = `${relief ? 'relief' : ''}+${earthx ? 'earthx' : ''}${holes ? '+holes' : ''}`;
    let v = variants.get(key);
    if (!v) {
      const fs = holes ? tileFragment({ relief, earthx, holes })
        : relief && !earthx ? TILE_RELIEF_FRAGMENT : earthx && !relief ? TILE_EARTHX_FRAGMENT : tileFragment({ relief, earthx });
      const program = renderer.program(TILE_VERTEX, fs);
      const vao = renderer.vertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gridBuffer);
      gl.enableVertexAttribArray(program.attributes.aPos);
      gl.vertexAttribPointer(program.attributes.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gridIndices);
      gl.bindVertexArray(null);
      v = { program, vao };
      variants.set(key, v);
    }
    return v;
  }

  /**
   * Bind one data channel's draw for a patch (units unitSrc and unitSrc + 1; uniforms u<X>Src ... u<X>UnderOn).
   * @param {Record<string, any>} u @param {string} x @param {import('../bodystream.js').TileDraw} dr @param {Patch} p @param {number} unitSrc
   */
  function bindExtra(u, x, dr, p, unitSrc) {
    if (dr.src >= 0) {
      tileUvWindow(p.level, p.x, p.y, dr.srcLevel, win);
      gl.activeTexture(gl.TEXTURE0 + unitSrc);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, stream?.texture(dr.src) ?? null);
      gl.uniform4f(u[`u${x}Win`], dr.src % SLOTS_PER_ARRAY, win.scale, win.offsetS, win.offsetT);
    }
    gl.uniform1f(u[`u${x}Fade`], dr.src >= 0 ? dr.fade : 0);
    if (dr.under >= 0) {
      tileUvWindow(p.level, p.x, p.y, dr.underLevel, win);
      gl.activeTexture(gl.TEXTURE0 + unitSrc + 1);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, stream?.texture(dr.under) ?? null);
      gl.uniform4f(u[`u${x}UnderWin`], dr.under % SLOTS_PER_ARRAY, win.scale, win.offsetS, win.offsetT);
    }
    gl.uniform1f(u[`u${x}UnderOn`], dr.under >= 0 ? 1 : 0);
  }

  /**
   * Choose the tiles of every tiled body large enough on screen, and what stands in for those still
   * loading; queue their loads and upload what arrived. Returns whether anything is still changing.
   * @param {FrameState} fs
   */
  function prepareTiles(fs) {
    patches = new Map();
    cloudPatches = new Map();
    overs = new Map();
    tileFrame = newTileFrame();
    if (!stream || !state || !fs.eye || !stream.beginFrame()) return false;
    // Under frame-rate pressure the data channels go first (RELIEF_DROP_SCALE): no aux nor earthx is asked for, their slots are
    // freed, and the clouds' shadows are not drawn; the clouds themselves go one step later (CLOUD_DROP_SCALE).
    stream.setExtras(governorScale <= RELIEF_DROP_SCALE, ['aux', 'earthx']);
    stream.setExtras(governorScale <= CLOUD_DROP_SCALE, ['clouds']);
    let active = false;
    for (const id of TILED_BODIES) {
      const at = state.positionsM[id], b = BODIES.find((x) => x.id === id), src = stream.source(id);
      // Only a body meta.json names; "Real data only" leaves a map it calls simulated undrawn (the picture stays);
      // Venus's tiles only while its card's switch shows the surface (its clouds: nothing asked for).
      if (!at || !b || !src || (realOnly && src.simulated) || !tilesWanted(id)) { tileModes.delete(id); continue; }
      const aM = b.equatorialRadiusKm * M_PER_KM;
      const rel = [fs.eye[0] - at[0], fs.eye[1] - at[1], fs.eye[2] - at[2]];
      const dist = Math.hypot(rel[0], rel[1], rel[2]);
      // The radius on screen as seen from the eye (wherever the centre is in the view).
      const px = dist > aM ? sizePx(fs, aM, dist / fs.d) : Infinity;
      // Close up every level; a small whole globe its coarse levels (no relief), the tiles fading in over the far
      // picture with its size; nothing while it is smaller still (bodystream.js tileMode).
      const mode = tileMode(px, tileModes.get(id));
      if (mode === 'off') { tileModes.delete(id); continue; }
      tileModes.set(id, mode);
      const coarse = mode === 'coarse', cap = coarse ? COARSE_MAX_LEVEL : Infinity;
      active = true;
      if (stream.activate(id) !== 'ready') continue;
      // The eye and the view direction in the body's frame (rotation body -> world, column-major).
      const m = state.rotations?.[id] ?? IDENTITY;
      const toBody = (/** @type {readonly number[]} */ v) => [0, 1, 2].map((i) => m[3 * i] * v[0] + m[3 * i + 1] * v[1] + m[3 * i + 2] * v[2]);
      const list = stream.select(id, { radius: aM, eye: toBody(rel), forward: toBody(fs.forward), fovY: 2 * Math.atan(1 / fs.fy),
        aspect: fs.cssW / fs.cssH, viewportPx: fs.cssH * fs.dpr, governorScale }, cap);
      /** @type {Patch[]} */ const out = [];
      const relief = !coarse && reliefDrawn(id), night = earthxDrawn(id);
      const over = coarse ? coarseShare(px) : 1;
      overs.set(id, over);
      tileFrame.modes[id] = mode;
      tileFrame.over[id] = over;
      const auxMax = stream.reliefInfo(id)?.maxLevel ?? 0, xMax = stream.channelInfo(id, 'earthx')?.maxLevel ?? 0;
      for (let i = 0; i < list.count; i++) {
        const level = list.level[i], face = list.face[i], x = list.x[i], y = list.y[i];
        const draw = stream.resolve(id, level, face, x, y, i);
        // Data after the colour, never instead of it: aux and earthx only add to what the colour asked for.
        const aux = relief ? stream.resolveAux(id, level, face, x, y, i) : null;
        const earthx = night ? stream.resolveExtra('earthx', id, level, face, x, y, i) : null;
        out.push({ level, face, x, y, draw, aux, earthx });
        const t = tileFrame;
        if (relief) t.relief++;
        if (aux) {
          if (aux.src < 0) t.reliefNone++; else if (aux.srcLevel === Math.min(level, auxMax)) t.reliefOwn++; else t.reliefAncestor++;
        }
        if (earthx) {
          t.earthx++;
          if (earthx.src < 0) t.earthxNone++; else if (earthx.srcLevel === Math.min(level, xMax)) t.earthxOwn++; else t.earthxAncestor++;
        }
        t.patches++;
        if (draw.src < 0) t.picture++; else if (draw.srcLevel === level) t.own++; else t.ancestor++;
        if (draw.src >= 0 && draw.fade < 1) t.fading++;
        if (draw.src >= 0) t.finest = Math.max(t.finest, draw.srcLevel);
      }
      patches.set(id, out);
      if (stream.hasChannel(id, 'clouds') && stream.extrasOn('clouds')) {
        // The cloud shell's frame: the body frame turned east by the drift about its axis (body = Rz(drift) cloud).
        const json = stream.channelJson(id, 'clouds');
        const drift = cloudDriftRad(fs.time, snapshotTimeMs(json?.date ?? json?.source?.date) ?? CLOUD_EPOCH_MS, realOnly);
        const c = Math.cos(drift), s = Math.sin(drift);
        const toCloud = (/** @type {number[]} */ v) => [c * v[0] + s * v[1], -s * v[0] + c * v[1], v[2]];
        const cl = stream.selectChannel(id, 'clouds', { radius: aM * (1 + EARTH_CLOUDS.heightKm / b.equatorialRadiusKm),
          eye: toCloud(toBody(rel)), forward: toCloud(toBody(fs.forward)), fovY: 2 * Math.atan(1 / fs.fy), aspect: fs.cssW / fs.cssH,
          viewportPx: fs.cssH * fs.dpr, governorScale }, cap);
        const cMax = stream.channelInfo(id, 'clouds')?.maxLevel ?? 0;
        const shadows = governorScale <= RELIEF_DROP_SCALE;
        /** @type {{level: number, face: number, x: number, y: number, draw: import('../bodystream.js').TileDraw}[]} */ const cList = [];
        const t = tileFrame;
        for (let i = 0; i < cl.count; i++) {
          const level = cl.level[i], face = cl.face[i], x = cl.x[i], y = cl.y[i];
          const draw = stream.resolveExtra('clouds', id, level, face, x, y, i);
          cList.push({ level, face, x, y, draw });
          t.clouds++;
          if (draw.src < 0) t.cloudsNone++; else if (draw.srcLevel === Math.min(level, cMax)) t.cloudsOwn++; else t.cloudsAncestor++;
        }
        t.cloudShadows = shadows;
        t.cloudDriftDeg = drift * 180 / Math.PI;
        cloudPatches.set(id, { drift, shadows, list: cList });
      }
    }
    stream.endFrame();
    return active && stream.busy();
  }

  /**
   * One body's clouds in the blended pass: their shadows on the ground first (when drawn), then the lit shell
   * (shaders/bodies.js CLOUD_*), each patch from its own origin; depth tested, depth not written (the pass's state).
   * @param {FrameState} fs @param {string} id @param {{drift: number, shadows: boolean, list: {level: number, face: number, x: number, y: number, draw: import('../bodystream.js').TileDraw}[]}} clouds
   */
  function drawClouds(fs, id, clouds) {
    const b = /** @type {typeof BODIES[number]} */ (BODIES.find((x) => x.id === id));
    const at = /** @type {Vec3} */ (state?.positionsM[id]);
    const sun = /** @type {Vec3} */ (state?.positionsM.sun);
    if (!at || !sun || !clouds.list.some((p) => p.draw.src >= 0)) return;
    if (!cloudVariant) {
      const program = renderer.program(CLOUD_VERTEX, CLOUD_FRAGMENT);
      const vao = renderer.vertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gridBuffer);
      gl.enableVertexAttribArray(program.attributes.aPos);
      gl.vertexAttribPointer(program.attributes.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gridIndices);
      gl.bindVertexArray(null);
      cloudVariant = { program, vao };
    }
    const { program, vao } = cloudVariant;
    const u = program.uniforms;
    const m = state?.rotations?.[id] ?? IDENTITY;
    // Cloud frame -> world: the body's rotation after the drift about the body's z (column-major products).
    const c = Math.cos(clouds.drift), s = Math.sin(clouds.drift);
    const mc = [c * m[0] + s * m[3], c * m[1] + s * m[4], c * m[2] + s * m[5], -s * m[0] + c * m[3], -s * m[1] + c * m[4], -s * m[2] + c * m[5], m[6], m[7], m[8]];
    const aM = b.equatorialRadiusKm * M_PER_KM, q = (b.polarRadiusKm ?? b.equatorialRadiusKm) / b.equatorialRadiusKm;
    const hA = EARTH_CLOUDS.heightKm / b.equatorialRadiusKm;
    const d = [sun[0] - at[0], sun[1] - at[1], sun[2] - at[2]], n = Math.hypot(d[0], d[1], d[2]) || 1;
    const sunC = [0, 1, 2].map((i) => (mc[3 * i] * d[0] + mc[3 * i + 1] * d[1] + mc[3 * i + 2] * d[2]) / n);
    gl.useProgram(program.handle);
    renderer.bindFrame(program, fs);
    gl.bindVertexArray(vao);
    gl.uniform3f(u.uShape, 1, 1, q);
    gl.uniformMatrix3fv(u.uBodyRot, false, mc);
    gl.uniform3f(u.uSunCloud, sunC[0], sunC[1], sunC[2]);
    gl.uniform1f(u.uHeight, hA);
    gl.uniform1f(u.uOver, overs.get(id) ?? 1);
    // The air between the clouds and the eye, in the cloud frame (shaders/bodies.js CLOUD_FRAGMENT: atmAerial).
    bindAir(u, id, fs, at, aM, mc, d);
    gl.uniform1i(u.uSrc, 0);
    gl.uniform1i(u.uUnder, 1);
    for (const shadow of clouds.shadows ? [1, 0] : [0]) {
      gl.uniform1f(u.uShadow, shadow);
      for (const p of clouds.list) {
        const dr = p.draw;
        if (dr.src < 0) continue;
        tileBounds(p.level, p.x, p.y, bounds);
        gl.uniformMatrix3fv(u.uFace, false, FACE[p.face]);
        gl.uniform4f(u.uBounds, bounds.a0, bounds.a1, bounds.b0, bounds.b1);
        faceToDir(p.face, (bounds.a0 + bounds.a1) / 2, (bounds.b0 + bounds.b1) / 2, centre);
        // The tile's centre direction where it meets the spheroid (as CLOUD_VERTEX places the grid), the shell above it.
        const r = (1 + hA) * spheroidScale(centre, q);
        const o = [centre[0] * r, centre[1] * r, centre[2] * r];
        gl.uniform3f(u.uOrigin, o[0], o[1], o[2]);
        const w = [0, 1, 2].map((i) => mc[i] * o[0] + mc[3 + i] * o[1] + mc[6 + i] * o[2]);
        renderer.bindLocal(program, fs, [at[0] + aM * w[0], at[1] + aM * w[1], at[2] + aM * w[2]], aM);
        // Above the ground's facets by half a grid cell's sag at this level (the skirt's measure).
        const seg = Math.PI / 2 / 2 ** p.level / (TILE_GRID - 1);
        gl.uniform1f(u.uLift, 0.5 * seg * seg + 1e-6);
        tileUvWindow(p.level, p.x, p.y, dr.srcLevel, win);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, stream?.texture(dr.src) ?? null);
        gl.uniform4f(u.uSrcWin, dr.src % SLOTS_PER_ARRAY, win.scale, win.offsetS, win.offsetT);
        gl.uniform1f(u.uFade, dr.fade);
        if (dr.under >= 0) {
          tileUvWindow(p.level, p.x, p.y, dr.underLevel, win);
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D_ARRAY, stream?.texture(dr.under) ?? null);
          gl.uniform4f(u.uUnderWin, dr.under % SLOTS_PER_ARRAY, win.scale, win.offsetS, win.offsetT);
        }
        gl.uniform1f(u.uUnderOn, dr.under >= 0 ? 1 : 0);
        gl.drawElements(gl.TRIANGLES, gridIndexCount, gl.UNSIGNED_SHORT, 0);
      }
    }
    gl.activeTexture(gl.TEXTURE0);
  }

  /**
   * One body's patches, each from its own origin (the tile's centre on the spheroid, float64).
   * @param {FrameState} fs @param {string} id @param {Patch[]} list
   */
  function drawPatches(fs, id, list) {
    const b = /** @type {typeof BODIES[number]} */ (BODIES.find((x) => x.id === id));
    const at = /** @type {Vec3} */ (state?.positionsM[id]);
    const sun = /** @type {Vec3} */ (state?.positionsM.sun);
    const m = state?.rotations?.[id] ?? IDENTITY;
    const aM = b.equatorialRadiusKm * M_PER_KM, q = (b.polarRadiusKm ?? b.equatorialRadiusKm) / b.equatorialRadiusKm;
    // With relief, earthx or unimaged holes, its own program (a body with none keeps TILE_FRAGMENT and every uniform as before).
    const relief = list.length > 0 && list[0].aux !== null, night = list.length > 0 && list[0].earthx !== null;
    const holes = !!stream?.hasHoles(id);
    const v = relief || night || holes ? tileVariant(relief, night, holes) : null;
    const program = v ? v.program : tileProgram;
    const u = program.uniforms;
    gl.useProgram(program.handle);
    renderer.bindFrame(program, fs);
    gl.bindVertexArray(v ? v.vao : gridVao);
    gl.uniform3f(u.uShape, 1, 1, q);
    gl.uniformMatrix3fv(u.uBodyRot, false, m);
    const d = [sun[0] - at[0], sun[1] - at[1], sun[2] - at[2]], n = Math.hypot(d[0], d[1], d[2]) || 1;
    gl.uniform3f(u.uSunDir, d[0] / n, d[1] / n, d[2] / n);
    gl.uniform3fv(u.uTint, farTint(b));
    const picture = pictures.get(id);
    gl.uniform1f(u.uMapped, picture ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, picture ?? null);
    gl.uniform1i(u.uMap, 0);
    gl.uniform1i(u.uSrc, 2);
    gl.uniform1i(u.uUnder, 3);
    // The Sun and the eye in the body's frame (every variant: the atmosphere needs them), and the body's air.
    bindAir(u, id, fs, at, aM, m, d);
    if (relief) {
      gl.uniform1f(u.uLunar, id === 'moon' ? 1 : 0);
      gl.uniform1i(u.uAuxSrc, 4);
      gl.uniform1i(u.uAuxUnder, 5);
    }
    if (night) {
      gl.uniform1f(u.uRealOnly, realOnly ? 1 : 0);
      gl.uniform1i(u.uEarthxSrc, 6);
      gl.uniform1i(u.uEarthxUnder, 7);
    }
    if (holes) gl.uniform1f(u.uHoleGrey, UNIMAGED_GREY);
    gl.uniform1f(u.uOver, overs.get(id) ?? 1);
    for (const p of list) {
      tileBounds(p.level, p.x, p.y, bounds);
      gl.uniformMatrix3fv(u.uFace, false, FACE[p.face]);
      gl.uniform4f(u.uBounds, bounds.a0, bounds.a1, bounds.b0, bounds.b1);
      faceToDir(p.face, (bounds.a0 + bounds.a1) / 2, (bounds.b0 + bounds.b1) / 2, centre);
      // The patch origin: the tile's centre direction where it meets the spheroid (as TILE_VERTEX places the grid).
      const k = spheroidScale(centre, q);
      centre[0] *= k; centre[1] *= k; centre[2] *= k;
      gl.uniform3f(u.uOrigin, centre[0], centre[1], centre[2]);
      const w = [0, 1, 2].map((i) => m[i] * centre[0] + m[3 + i] * centre[1] + m[6 + i] * centre[2]);
      renderer.bindLocal(program, fs, [at[0] + aM * w[0], at[1] + aM * w[1], at[2] + aM * w[2]], aM);
      // The skirt hangs a little deeper than the largest gap between this patch's edge and a coarser neighbour's.
      const seg = Math.PI / 2 / 2 ** p.level / (TILE_GRID - 1);
      gl.uniform1f(u.uSkirt, 0.5 * seg * seg + 1e-6);
      const dr = p.draw;
      if (dr.src >= 0) {
        tileUvWindow(p.level, p.x, p.y, dr.srcLevel, win);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, stream?.texture(dr.src) ?? null);
        gl.uniform4f(u.uSrcWin, dr.src % SLOTS_PER_ARRAY, win.scale, win.offsetS, win.offsetT);
      }
      gl.uniform1f(u.uFade, dr.src >= 0 ? dr.fade : 0);
      if (dr.under >= 0) {
        tileUvWindow(p.level, p.x, p.y, dr.underLevel, win);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, stream?.texture(dr.under) ?? null);
        gl.uniform4f(u.uUnderWin, dr.under % SLOTS_PER_ARRAY, win.scale, win.offsetS, win.offsetT);
      }
      gl.uniform1f(u.uUnderPicture, dr.under >= 0 ? 0 : 1);
      // Unimaged texels are looked for only in tiles the index says have some (here or in the tile standing in).
      if (holes) {
        const hs = dr.src >= 0 && stream ? stream.unimaged(id, dr.srcLevel, p.face, p.x >> (p.level - dr.srcLevel), p.y >> (p.level - dr.srcLevel)) : 0;
        const hu = dr.under >= 0 && stream ? stream.unimaged(id, dr.underLevel, p.face, p.x >> (p.level - dr.underLevel), p.y >> (p.level - dr.underLevel)) : 0;
        gl.uniform2f(u.uHoles, hs > 0 ? 1 : 0, hu > 0 ? 1 : 0);
        if (hs > 0 || hu > 0) tileFrame.holes++;
      }
      if (p.aux) {
        gl.uniform3fv(u.uFaceRight, FACE[p.face].subarray(3, 6));
        bindExtra(u, 'Aux', p.aux, p, 4);
      }
      if (p.earthx) bindExtra(u, 'Earthx', p.earthx, p, 6);
      gl.drawElements(gl.TRIANGLES, gridIndexCount, gl.UNSIGNED_SHORT, 0);
    }
    gl.activeTexture(gl.TEXTURE0);
  }
}
