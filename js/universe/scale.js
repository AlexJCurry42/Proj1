// Map of the universe: every distance and time string the interface shows.
//
// One module owns the wording so the scale bar, the readout, ring labels,
// cards and the journey can never disagree about units or rounding
// (ENGINE-DESIGN.md 4.2; the rules and the two decisions taken where that
// section contradicts itself are in docs/universe/ENGINE-CONTRACTS.md 6).
// Pure and DOM-free: unit-tested in tests/unit.mjs.
//
// The unit ladder, by length:
//   under 1,000,000 km        km, grouped digits         "384,400 km"
//   under 0.1 AU              million km                 "2 million km"
//   under 3,000 AU            AU                         "30 AU"
//   under 1 million ly        light-years                "4.2 light-years"
//   under 1 billion ly        million light-years        "2.5 million light-years"
//   beyond                    billion light-years        "17.3 billion light-years"
// Parsecs never appear on screen (owner decision).

import { M_PER_KM, AU_M, LY_M, MPC_M, C_M_PER_S, JULIAN_YEAR_S, EARTH_RADIUS_M, EDGE_RADIUS_M, unitMetres } from './units.js';
import { bodyById } from './bodies.js';
import { EARTH_FOCUS_M } from './camera.js';
import { MILKY_WAY_OUTSIDE } from './galaxymodel.js';

const MILLION = 1e6, BILLION = 1e9;

// ---- numbers ----

const group = (n) => n.toLocaleString('en-US');
const trim = (s) => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);

/**
 * A quantity as people read it, never with false precision:
 *   below 1            two significant figures               0.39, 0.047
 *   below `wholeFrom`  one decimal, a trailing .0 dropped    4.2, 17.3, 30
 *   from 1,000         three significant figures, grouped,   26,700
 *                      but never coarser than the hundred    384,400
 *   otherwise          a whole number                        173
 * `wholeFrom` is 100 for lengths and years, and 10 for clock units: a
 * planet's light-time changes by the hour, so "79.3 minutes" would claim
 * more than the ephemeris knows.
 */
export function formatNumber(x, wholeFrom = 100) {
  if (!Number.isFinite(x) || x < 0) throw new RangeError(`formatNumber: ${x}`);
  if (x === 0) return '0';
  if (x < 0.995) return trim(x.toPrecision(2));
  if (x < wholeFrom - 0.05) return trim(x.toFixed(1));
  if (x < 999.5) return String(Math.round(x));
  const step = Math.min(100, 10 ** (Math.floor(Math.log10(x)) - 2));
  return group(Math.round(x / step) * step);
}

/** The value `formatNumber` would print, as a number (for unit promotion and plurals). */
const shown = (x, wholeFrom) => Number(formatNumber(x, wholeFrom).replace(/,/g, ''));

// ---- lengths ----

// Each rung: metres per unit, the unit's words for exactly one and for any
// other count, and the length at which the next rung takes over.
const LADDER = [
  { m: M_PER_KM, one: 'km', many: 'km', upTo: MILLION * M_PER_KM },
  { m: MILLION * M_PER_KM, one: 'million km', many: 'million km', upTo: 0.1 * AU_M },
  { m: AU_M, one: 'AU', many: 'AU', upTo: 3000 * AU_M },
  { m: LY_M, one: 'light-year', many: 'light-years', upTo: MILLION * LY_M },
  { m: MILLION * LY_M, one: 'million light-years', many: 'million light-years', upTo: BILLION * LY_M },
  { m: BILLION * LY_M, one: 'billion light-years', many: 'billion light-years', upTo: Infinity }
];
const [KM, MILLION_KM, AU, LIGHT_YEARS, MILLION_LY, BILLION_LY] = LADDER;

function rungFor(metres) {
  let i = LADDER.findIndex((r) => metres < r.upTo);
  // A value that ROUNDS up to the next rung's first number reads in that
  // rung: "1 million km", never "1,000,000 km".
  // (Compared in the rung's own unit, with a hair of tolerance for the division.)
  if (shown(metres / LADDER[i].m) >= LADDER[i].upTo / LADDER[i].m * (1 - 1e-12)) i++;
  return LADDER[i];
}

const withUnit = (value, rung, wholeFrom) => {
  const text = formatNumber(value, wholeFrom);
  return `${text} ${text === '1' ? rung.one : rung.many}`;
};

/** A length in metres on the unit ladder: "384,400 km", "4.2 light-years". */
export function distanceText(metres) {
  const rung = rungFor(metres);
  return withUnit(metres / rung.m, rung);
}

/**
 * The scale bar: the longest bar of 1, 2 or 5 units (times a power of ten)
 * that fits in `maxPx` CSS pixels. Returns its length in pixels and its
 * label. `metresPerPx` is the scale at the focus (camera.metresPerPx).
 */
export function scaleBar(metresPerPx, maxPx = 110) {
  const longest = metresPerPx * maxPx;
  const rung = LADDER.find((r) => longest < r.upTo);
  const value = longest / rung.m;
  const decade = 10 ** Math.floor(Math.log10(value));
  // 1e-9 absorbs the rounding of value/decade when the bar is exactly 2 or 5.
  const nice = [5, 2, 1].find((k) => k * decade <= value * (1 + 1e-9)) * decade;
  return { px: nice * rung.m / metresPerPx, text: withUnit(nice, rung) };
}

// ---- light-travel time ----

const CLOCK = [
  { s: 1, one: 'second', many: 'seconds', upTo: 100 },
  { s: 60, one: 'minute', many: 'minutes', upTo: 100 * 60 },
  { s: 3600, one: 'hour', many: 'hours', upTo: 48 * 3600 },
  { s: 86400, one: 'day', many: 'days', upTo: JULIAN_YEAR_S }
];

/** A span of years: "4.2 years", "168,000 years", "2.5 million years", "10.5 billion years". */
export function yearsText(years) {
  // Chosen on the rounded value, as lengths are: never "1,000 million years".
  const scale = [BILLION, MILLION].find((s) => shown(years / s) >= 1) || 1;
  const text = formatNumber(years / scale);
  const word = scale === BILLION ? 'billion years' : scale === MILLION ? 'million years' : text === '1' ? 'year' : 'years';
  return `${text} ${word}`;
}

/** How long light takes to cross `metres`: "1.3 seconds", "79 minutes", "4.2 years". */
export function lightTimeText(metres) {
  const seconds = metres / C_M_PER_S;
  const unit = CLOCK.find((u) => seconds < u.upTo);
  if (!unit) return yearsText(seconds / JULIAN_YEAR_S);
  const text = formatNumber(seconds / unit.s, 10);
  return `${text} ${text === '1' ? unit.one : unit.many}`;
}

// ---- cosmology: the pipeline's table, interpolated ----

function interpolate(xs, ys, x) {
  const last = xs.length - 1;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[last]) return ys[last];
  let lo = 0, hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid; else hi = mid;
  }
  return ys[lo] + (ys[hi] - ys[lo]) * (x - xs[lo]) / (xs[hi] - xs[lo]);
}

/**
 * Wrap meta.json's `distance_table` (DATA-DESIGN 2.14). The browser never
 * integrates the Friedmann equation: every conversion between where a
 * galaxy is now (comoving distance), its redshift and when its light left
 * is a linear interpolation of this table, clamped at its ends.
 * @param {{z:number[], dc_Mpc:number[], lookback_Gyr:number[]}} table
 */
export function createCosmology(table) {
  const { z, dc_Mpc: dc, lookback_Gyr: lookback } = table || {};
  const n = z?.length;
  if (!n || n < 2 || dc?.length !== n || lookback?.length !== n) throw new Error('distance_table: z, dc_Mpc and lookback_Gyr must be arrays of one length');
  for (let i = 1; i < n; i++) {
    if (!(z[i] > z[i - 1] && dc[i] > dc[i - 1] && lookback[i] > lookback[i - 1])) throw new Error(`distance_table: not strictly increasing at row ${i}`);
  }
  if (z[0] !== 0 || dc[0] !== 0 || lookback[0] !== 0) throw new Error('distance_table: must start at z = 0');
  const redshiftAt = (metres) => interpolate(dc, z, metres / MPC_M);
  return Object.freeze({
    /** Redshift of a point `metres` away now. For lookback only: never show it (see redshiftText). */
    redshiftAt,
    /** Comoving distance now, in metres, of a measured redshift. */
    distanceAt: (redshift) => interpolate(z, dc, redshift) * MPC_M,
    /** Years since the light now arriving from `metres` away set out. */
    lookbackYearsAt: (metres) => interpolate(z, lookback, redshiftAt(metres)) * BILLION
  });
}

// ---- redshift ----

const REDSHIFT_KINDS = Object.freeze({ spectroscopic: 'spectroscopic', spec: 'spectroscopic', photometric: 'photometric', phot: 'photometric', candidate: 'candidate' });

/**
 * A MEASURED redshift for a card: "Redshift 0.63 (spectroscopic)". Returns
 * null unless both the value and how it was measured are known: the map
 * never shows a redshift derived from position.
 */
export function redshiftText(z, kind) {
  const how = REDSHIFT_KINDS[kind];
  if (!Number.isFinite(z) || z < 0 || !how) return null;
  return `Redshift ${trim(z < 1 ? z.toPrecision(3) : z.toFixed(2))} (${how})`;
}

// ---- the readout (top-left panel) ----

/** Focus closer to Earth's centre than this reads "Centred on Earth". */
const CENTRED_ON_EARTH_M = EARTH_RADIUS_M;
/**
 * Below this light-time the second line says how long light TAKES ("Light
 * takes 4.2 years": planets and the measured star bubble); from here on it
 * says when the light LEFT. ENGINE-DESIGN 4.2 gives both forms without the
 * boundary; 1,000 years puts every Gaia star within 100 pc on the first.
 */
const LIGHT_LEFT_FROM_YEARS = 1000;
/**
 * Within this distance light-travel time equals distance and no redshift is
 * involved (the Local Group: peculiar motions dominate, Andromeda is
 * approaching). Beyond it distances are comoving ("now") and the lookback
 * comes from the cosmology table.
 */
const COMOVING_FROM_M = 30 * MILLION * LY_M;

export const OUTSIDE_VIEW_LINES = Object.freeze([
  'The whole observable universe, seen from outside: a view no one can have.',
  'It is the sphere around Earth that light has had time to cross.'
]);

/**
 * The two readout lines for a view.
 * @param {object} v
 * @param {number} v.focusDistanceM   distance of the camera's focus from Earth's centre
 * @param {number} v.viewAcrossM      width of the view at the focus (shown when centred on Earth)
 * @param {number} [v.eyeDistanceM]   distance of the eye from Earth's centre
 * @param {string} [v.name]           what is centred, when it has a name
 * @param {ReturnType<typeof createCosmology>} [v.cosmology]  absent until meta.json has loaded
 * @returns {[string, string]}
 */
export function readoutLines({ focusDistanceM, viewAcrossM, eyeDistanceM = 0, name = '', cosmology = null }) {
  if (eyeDistanceM > EDGE_RADIUS_M) return [...OUTSIDE_VIEW_LINES];
  if (focusDistanceM < CENTRED_ON_EARTH_M) return ['Centred on Earth', `View ${distanceText(viewAcrossM)} across`];
  const comoving = focusDistanceM >= COMOVING_FROM_M;
  const where = `${distanceText(focusDistanceM)} from Earth${comoving ? ' (now)' : ''}`;
  const first = name ? `${name} · ${where}` : where;
  const lightYears = focusDistanceM / LY_M;
  if (lightYears < LIGHT_LEFT_FROM_YEARS) return [first, `Light takes ${lightTimeText(focusDistanceM)}`];
  if (!comoving) return [first, `Its light left ${yearsText(lightYears)} ago`];
  // Without the table there is no honest lookback: say nothing rather than
  // print the distance as if it were a time.
  return [first, cosmology ? `Its light left ${yearsText(cosmology.lookbackYearsAt(focusDistanceM))} ago` : ''];
}

// ---- the scale ladder ----

/** A unit vector (ICRS) for RA, Dec in degrees. @param {number} ra @param {number} dec */
const unitRaDec = (ra, dec) => {
  const a = ra * Math.PI / 180, b = dec * Math.PI / 180;
  return [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)];
};
/** Direction of the Galactic centre (l = 0, b = 0; markers.js, DATA-DESIGN A1) and of the north Galactic pole (IAU), ICRS. */
export const GALACTIC_CENTRE_DIR = Object.freeze(unitRaDec(266.4050, -28.9362));
export const GALACTIC_NORTH_DIR = Object.freeze(unitRaDec(192.85948, 27.12825));
/** How high above the Galaxy's plane the Milky Way rung looks from, degrees. */
export const MILKY_WAY_VIEW_ELEVATION_DEG = 50;

/**
 * The Milky Way rung's side of view. Focus Earth as every rung, but the eye
 * on the Sun's side away from the centre and MILKY_WAY_VIEW_ELEVATION_DEG
 * above the disc, so the disc reads as a disc with its centre beyond Earth.
 * Without it the rung kept whatever side the eye came from: from the sky's
 * usual view toward Sagittarius that is exactly along the Sun-centre line,
 * where the disc is edge-on (a streak through Earth) and the centre hides
 * behind Earth 8.2 kpc deeper (measured: both at the same pixel).
 * @returns {{yaw: number, pitch: number}}
 */
function milkyWaySide() {
  const e = MILKY_WAY_VIEW_ELEVATION_DEG * Math.PI / 180;
  const back = [0, 1, 2].map((k) => -Math.cos(e) * GALACTIC_CENTRE_DIR[k] + Math.sin(e) * GALACTIC_NORTH_DIR[k]);
  return { yaw: Math.atan2(back[1], back[0]), pitch: Math.asin(back[2]) };
}

/**
 * The scale ladder, the map's zoom control (owner decision 19): exactly the
 * owner's seven scales, in the owner's words, one rung each (JOURNEY.md 2;
 * this replaces the ten rungs of ENGINE-DESIGN 4.1, as decision 19 and the
 * owner's list say). `logD` is the camera distance (log10 metres) a tap
 * flies to, focus Earth. "Earth's surface" is the sky view itself: its rung
 * flies to the Earth view (focus Earth, 30,000 km out) and lands in the sky
 * (`lands`); that distance is also where it is marked in the map. A rung
 * with `yaw` and `pitch` also turns the view to that side (the Milky Way's:
 * milkyWaySide); the others keep the side the eye is on.
 */
export const SCALE_RUNGS = Object.freeze([
  { id: 'earth-surface', name: "Earth's surface", logD: Math.log10(3e7), lands: true },
  { id: 'solar-system', name: 'Solar System', logD: 12.85 },
  { id: 'nearby-stars', name: 'Nearby star systems', logD: 17.3 },
  { id: 'milky-way', name: 'Milky Way', logD: 20.9, ...milkyWaySide() },
  { id: 'local-group', name: 'Local Group', logD: 22.75 },
  { id: 'cosmic-web', name: 'Cosmic web', logD: 25.75 },
  { id: 'observable-universe', name: 'Observable universe', logD: 27.0 }
].map((r) => Object.freeze({ lands: false, ...r })));

/** The ladder's ends, log10 metres: a little beyond the first and last rung. */
export const RAIL_LOG_MIN = 6.9, RAIL_LOG_MAX = 27.25;

/** Where a camera distance sits on the ladder: 0 at its near end, 1 at its far end. */
export function railFraction(logD) {
  return Math.max(0, Math.min(1, (logD - RAIL_LOG_MIN) / (RAIL_LOG_MAX - RAIL_LOG_MIN)));
}

/**
 * The rung whose scale is nearest the camera's: the one the ladder marks as
 * current. Exactly half-way between two rungs, the farther one.
 * @param {number} logD
 */
export function nearestRung(logD) {
  return SCALE_RUNGS.reduce((best, r) => (Math.abs(r.logD - logD) <= Math.abs(best.logD - logD) ? r : best));
}

// ---- reference rings ----

const ring = (value, rung, name = '') => {
  const text = withUnit(value, rung);
  return Object.freeze({ radiusM: value * rung.m, text: name ? `${name} ${text}` : text });
};
const decades = (n, rung) => Array.from({ length: n }, (_, k) => ring(10 ** k, rung));

/**
 * Circles around Earth at round distances, in the unit the ladder uses at
 * that size (ENGINE-DESIGN 4.1). Each is labelled with its round number.
 */
export const REFERENCE_RINGS = Object.freeze([
  ring(10000, KM), ring(100000, KM), ring(384400, KM, 'Moon'), ring(1, MILLION_KM),
  ...decades(5, AU),            // 1 AU to 10,000 AU
  ...decades(6, LIGHT_YEARS),   // 1 to 100,000 light-years
  ...decades(3, MILLION_LY),    // 1 to 100 million light-years
  ...decades(2, BILLION_LY),    // 1 and 10 billion light-years
  ring(30, BILLION_LY)
]);

// ---- anchors from the data build ----

/**
 * meta.json's `scale_anchors` (DATA-DESIGN 7.4) with distances in metres and
 * their on-screen wording. An anchor with a unit the contract does not
 * define throws: see unitMetres.
 * @param {{id:string, r:number, unit:string, label:string}[]} anchors
 */
export function readScaleAnchors(anchors) {
  return (anchors || []).map((a) => {
    const distanceM = a.r * unitMetres(a.unit);
    return Object.freeze({ id: a.id, label: a.label, distanceM, text: distanceText(distanceM) });
  });
}

// ---- the clock ----

/**
 * The legend's line when the app clock is not "now": "Planets shown for
 * 4 March 2027 14:00". `timeZone` is for tests; the app shows local time.
 */
export function shownForText(date, timeZone = undefined) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone
  }).formatToParts(date).map((p) => [p.type, p.value]));
  return `Planets shown for ${parts.day} ${parts.month} ${parts.year} ${parts.hour}:${parts.minute}`;
}

// ---- the card (owner's decision 17; ENGINE-DESIGN 6.4, JOURNEY 5) ----
// What a tapped thing is, how far it is from Earth (the unit ladder, never
// parsecs), and whether its position is measured, modelled or simulated.
// Every line comes from the map's own files: what they do not hold is not said.

/** What each kind of thing is, in plain words: by marker kind, then (for JSON layers) by the item's own kind. */
const KIND_WORDS = Object.freeze({
  earth: 'Our home planet', sun: 'Our star', spacecraft: 'Spacecraft', stars_named: 'Star', clusters: 'Galaxy cluster',
  structures: 'Large-scale structure', simulated: 'Simulated galaxy', milkyway: 'Our galaxy, marked at its centre', galaxy: 'Galaxy',
  planet: 'Planet', dwarf_planet: 'Dwarf planet', moon: "Earth's moon",
  spiral: 'Spiral galaxy', elliptical: 'Elliptical galaxy', irregular: 'Irregular galaxy', dwarf_irregular: 'Dwarf irregular galaxy',
  dwarf_spheroidal: 'Dwarf spheroidal galaxy', ultra_faint: 'Ultra-faint dwarf galaxy', globular_cluster: 'Globular star cluster',
  cluster: 'Galaxy cluster', supercluster: 'Supercluster', quasar: 'Quasar', 'gamma-ray burst': 'Gamma-ray burst', localvolume: 'Galaxy',
  landmarks: 'Landmark'
});

/**
 * What a card says about a named thing.
 * @param {import('./markers.js').Marker | {id: string, name?: string, kind: 'simulated', origin?: string, posM?: readonly number[]}} marker  `simulated`: a point of the simulated fill
 * @param {{kind?: string, z?: number, z_kind?: string, dist_method?: string | null, status?: string, [k: string]: any} | null} info  the item's record in its JSON layer, if any
 * @param {{posM: readonly number[], cosmology?: ReturnType<typeof createCosmology> | null, accuracy?: Record<string, string> | null,
 *          manifest?: {files?: readonly any[], credits?: Record<string, {short?: string}>, constants?: any} | null}} at
 *        posM: where it is now, metres from Earth's centre; accuracy: meta.json's line per layer; manifest: meta.json
 *        (its credits and constants give the "Measured by" and size lines)
 * @returns {{title: string, what: string, distance: string[], redshift: string | null, size: string | null,
 *            status: 'measured'|'modelled'|'simulated', statusLine: string, accuracy: string | null, measuredBy: string | null, inSky: boolean}}
 */
export function objectCard(marker, info, { posM, cosmology = undefined, accuracy = null, manifest = null }) {
  const kind = marker.kind;
  const body = kind === 'planet' || kind === 'sun' || kind === 'moon' ? bodyById(marker.id.replace(/^body:/, '')) : undefined;
  // A planet's moon (bodies.js MOON_BODIES): its parent's name, and its place and size still to verify (moons.js).
  const parentOf = body && 'parent' in body ? bodyById(body.parent) : undefined;
  const words = /** @type {Record<string, string>} */ (KIND_WORDS);
  const what = (parentOf && `Moon of ${parentOf.name}`) || (body && words[body.kind === 'star' ? 'sun' : body.kind]) || (kind === 'galaxy' && words.milkyway) || (info?.kind && words[info.kind]) || words[kind] || 'Object';
  const r = Math.hypot(posM[0], posM[1], posM[2]);
  const home = kind === 'earth';
  const distance = kind === 'simulated' ? []
    : home ? ['Every distance on this map is measured from Earth.']
      : readoutLines({ focusDistanceM: r, viewAcrossM: 0, cosmology: cosmology ?? null }).filter(Boolean);
  /** @type {'measured'|'modelled'|'simulated'} */
  let status = 'measured';
  let statusLine = '';
  let layer = kind;
  if (kind === 'simulated') {
    status = 'simulated';
    statusLine = 'Simulated: what the standard cosmological model predicts is statistically here. Not a real galaxy; its position is random.';
    layer = 'web_fill';
  } else if (home) {
    statusLine = 'Measured: its picture is real, from satellites; it turns with the app clock.';
    layer = 'earth_color';
  } else if (parentOf) {
    status = 'modelled';
    // moons.js: elements fitted to NASA JPL Horizons, each card stating how close (MOON_ELEMENTS[].worstDeg); bodies.js: sizes checked.
    statusLine = 'Modelled: its position at the time shown is computed from mean orbital elements about its planet, fitted to NASA JPL Horizons: ' +
      `approximate (the note says how close)${'verified' in body && body.verified ? '; its size is from NASA JPL' : '; its size is to verify'}.`;
    layer = '';
  } else if (body) {
    status = 'modelled';
    statusLine = 'Modelled: its position at the time shown is computed from its orbit (checked against NASA JPL); its size is measured.';
    layer = '';
  } else if (kind === 'spacecraft') {
    statusLine = 'Measured: tracked by radio from Earth.';
  } else if (kind === 'galaxy') {
    statusLine = 'Measured: the direction and distance of its centre. Its shape on this map is drawn from a model; '
      + 'the spiral arms, bar and dust lanes of its simulated stars, and the glow of its disc, are illustrative, not measured. '
      + 'Zoomed out to the whole Galaxy, its measured stars are dimmed to sit within the illustrative glow; "Real data only" shows them at full brightness. '
      + MILKY_WAY_OUTSIDE;
    layer = '';
  } else if (kind === 'localvolume') {
    statusLine = 'Measured: its distance comes from its own stars, not from its redshift.';
  } else if (kind === 'stars_named') {
    statusLine = 'Measured: its distance comes from its parallax.';
  } else if (kind === 'structures' && (info?.status === 'schematic' || info?.status === 'model-derived')) {
    status = 'modelled';
    statusLine = info.status === 'schematic' ? 'Modelled: drawn from theory; nobody has seen it.' : 'Modelled: inferred from galaxy motions; its boundary depends on the model.';
  } else if (info?.dist_method && !/^redshift/i.test(info.dist_method)) {
    statusLine = `Measured: its direction, and its distance from ${info.dist_method}.`;
  } else {
    statusLine = 'Measured: its direction and redshift. Its distance is computed from the redshift with the Planck 2018 cosmology.';
  }
  return {
    title: marker.name || what,
    what,
    distance,
    redshift: info ? redshiftText(info.z, info.z_kind) : null,
    size: kind === 'simulated' ? null : sizeLine(marker, info, manifest?.constants),
    status,
    statusLine,
    accuracy: (layer && accuracy?.[layer]) || null,
    // The layer the thing came from credits its measurement; a body's place is computed and a model's is drawn, so they name none.
    measuredBy: measuredByLine(layer, info, manifest),
    // A thing with a direction from Earth can be seen in the sky; Earth itself, and a simulated point, cannot.
    inSky: kind !== 'simulated' && r > EARTH_FOCUS_M
  };
}

// ---- the card's "Measured by" and size lines (ENGINE-DESIGN 6.4) ----
// Both come from the published manifest (meta.json) and the layer's own
// item: a credit is a file entry's `credit_ids` resolved through `credits`
// to its `short`; a size is a radius in `constants` or a size field of the
// item. What the files do not hold is not said: no credit, no line; no size,
// no line.

/**
 * Item fields that say which of a layer's credits measured this one item:
 * a Local Volume item is LVDB's only if it has an LVDB key (a curated entry
 * has `lvdb_key: null`), and RC3's only if RC3 gave it brightness or size.
 * (A cluster's `catalogs` names its surveys by their short credit.)
 * @type {Readonly<Record<string, (info: any) => boolean>>}
 */
const ITEM_CREDIT = Object.freeze({
  lvdb: (/** @type {any} */ it) => it.lvdb_key !== null,
  rc3: (/** @type {any} */ it) => !!it.rc3_name
});

/** "A", "A and B", "A, B and C". @param {string[]} list */
const andList = (list) => list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "December 2026" from "2026-12-03"; null for anything else. @param {unknown} iso */
function monthYear(iso) {
  const m = typeof iso === 'string' ? /^(\d{4})-(\d{2})-\d{2}$/.exec(iso) : null;
  return m && MONTHS[Number(m[2]) - 1] ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : null;
}

/**
 * The card's "Measured by" line: the short credits of the files of the layer
 * the thing came from (meta.json `files[].layer` and `credit_ids`, resolved
 * through `credits`), narrowed to those the item itself names; a record
 * holder adds its as-of date ("record as of December 2026", DATA-DESIGN).
 * A simulated file credits nobody's measurement. Null when nothing is credited.
 * @param {string} layer  the layer id ('' for a thing from no file)
 * @param {any} info  the item's record in that layer, if any
 * @param {{files?: readonly any[], credits?: Record<string, {short?: string}>} | null | undefined} manifest  meta.json
 * @returns {string | null}
 */
export function measuredByLine(layer, info, manifest) {
  if (!layer || !Array.isArray(manifest?.files) || !manifest?.credits) return null;
  const credits = manifest.credits;
  /** @type {Set<string>} */
  const ids = new Set();
  for (const f of manifest.files) if (f && f.layer === layer && !f.simulated) for (const id of f.credit_ids || []) ids.add(id);
  /** @param {string} id */
  const short = (id) => { const s = credits[id]?.short; return typeof s === 'string' ? s : ''; };
  let shown = [...ids].filter(short);
  if (info) {
    shown = shown.filter((id) => !Object.hasOwn(ITEM_CREDIT, id) || ITEM_CREDIT[id](info));
    if (Array.isArray(info.catalogs)) shown = shown.filter((id) => info.catalogs.includes(short(id)));
  }
  if (!shown.length) return null;
  const asOf = info?.record ? monthYear(info.as_of) : null;
  return `Measured by ${andList(shown.map(short))}${asOf ? `; record as of ${asOf}` : ''}.`;
}

/** @param {number} x @param {string} unit */
const plural = (x, unit) => `${group(x)} ${unit}${x === 1 ? '' : 's'}`;

/**
 * The card's size line, from the data only: a Solar System body's radius
 * from meta.json `constants` (the Sun, Earth, the Moon, the planets and
 * Pluto), or a galaxy's measured size on the sky from its item (LVDB's
 * half-light radius, else RC3's isophotal radius, in arcminutes as given).
 * Null when the data carry no size.
 * @param {{id: string, kind: string}} marker
 * @param {any} info  the item's record in its JSON layer, if any
 * @param {any} constants  meta.json `constants`
 * @returns {string | null}
 */
export function sizeLine(marker, info, constants) {
  const body = marker.id === 'home:earth' ? 'earth' : marker.id.startsWith('body:') ? marker.id.slice(5) : null;
  if (body) {
    const km = body === 'sun' ? constants?.sun_radius_km : body === 'earth' ? constants?.earth_radius_km
      : body === 'moon' ? constants?.moon_radius_km : constants?.planet_radius_km?.[body];
    return typeof km === 'number' && Number.isFinite(km) && km > 0 ? `Radius: ${group(km)} km` : null;
  }
  const ok = (/** @type {unknown} */ x) => typeof x === 'number' && Number.isFinite(x) && x > 0;
  if (ok(info?.rhalf_arcmin)) return `Size on the sky: half its light lies within ${plural(info.rhalf_arcmin, 'arcminute')} of its centre`;
  if (ok(info?.r25_arcmin)) return `Size on the sky: its disc reaches ${plural(info.r25_arcmin, 'arcminute')} from its centre`;
  return null;
}
