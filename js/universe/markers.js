// Map of the universe: named markers (Earth, the Milky Way, landmarks,
// structures, galaxy clusters) as a DOM overlay over the canvas. A marker is
// placed by the float64 projection (camera.project), so it sits exactly on
// its object at every scale with nothing on the GPU.
//
// This is the demo's stand-in for the interface stream's label placement
// (labels.js PlaceLabels: extent windows, parent separation, fades). What it
// keeps of ENGINE-DESIGN 6.2: on screen only, relevance (nothing more than
// SCENE_DEPTH focus distances away), greedy placement by rank with no two
// labels overlapping, and a cap per frame.

import { project, sizePx } from './camera.js';
import { unitMetres, KPC_M, EARTH_RADIUS_M } from './units.js';
import { apparentLight, magLimit, censusWeight, markerAlpha, childAlpha, smoothstep, MIN_FADE_DECADES } from './handover.js';

/** A marker with a known brightness is named only while it draws at least this light (rule H8). */
export const NAME_MIN_LIGHT = 0.12;
/**
 * A name belongs to what is in the scene being looked at: nothing more than
 * this many focus distances from the eye. Beyond it a name would sit beside
 * nearer things as if it were among them (Venus beside the Earth and Moon,
 * tens of millions of km behind them), so it does not show; the same rule for
 * planets, stars and galaxies. Earth is the exception, always marked: every
 * distance on the map is measured from it.
 */
export const SCENE_DEPTH = 10;
/** At most this many markers at once (6.2 rule 7: 12 on a phone). */
const MAX_MARKERS = 14;
/** A label's box for collision, CSS px: about 6.6 px a character, 16 px tall. */
const CHAR_PX = 6.6, LABEL_H = 16, DOT_PX = 7;
// The Milky Way's marker: the Galactic centre (RA 266.4050, Dec -28.9362;
// DATA-DESIGN A1), 8.2 kpc from the Sun (GRAVITY; DATA-DESIGN 7.4). Inside
// the Galaxy a marker for it means nothing, so it shows from this distance.
const GALACTIC_CENTRE_RA = 266.4050, GALACTIC_CENTRE_DEC = -28.9362, GALACTIC_CENTRE_KPC = 8.2;
const MILKY_WAY_FROM_D_M = 1e19;

/** @typedef {import('../types/map-engine.js').FrameState} FrameState */
/**
 * A named marker: where it is relative to a data-file origin, in metres.
 * `absMag`, when known, ties the name to the thing being visible (rule H8): a
 * galaxy too faint to draw at this scale is not named. `census`: the thing
 * merges into the web's census at large scales (rule H9), so only its own
 * share of the light, 1 - censusWeight, counts toward being named.
 * `radiusM`: the thing's own radius; its marker gives way as it grows on
 * screen (rule H2). `parentId`: the marker it collapses into as the two
 * close on screen (rule H3: the Moon into Earth, the planets into the Sun).
 * @typedef {{id: string, name: string, kind: string, origin: 'geocentre'|'heliocentre'|'SSB', posM: readonly number[], minD?: number,
 *            absMag?: number, census?: boolean, radiusM?: number, parentId?: string, maxLogD?: number}} Marker
 * `maxLogD`: the scale (log10 m) by which the name has gone, fading over the half decade before it
 * (rule H6): the Sun's name anchors the Solar System's scene and gives way to Earth's beyond it.
 */

/** @param {number} raDeg @param {number} decDeg @param {number} r */
const radec = (raDeg, decDeg, r) => {
  const a = raDeg * Math.PI / 180, b = decDeg * Math.PI / 180;
  return [r * Math.cos(b) * Math.cos(a), r * Math.cos(b) * Math.sin(a), r * Math.sin(b)];
};

/** Where a name sits beside its dot, in the order tried. @typedef {'right'|'left'|'right-up'|'right-down'} Side */
/** @type {readonly Side[]} */
const SIDES = Object.freeze(['right', 'left', 'right-up', 'right-down']);

/** Lower rank wins a collision. @type {Record<string, number>} */
// The Sun anchors the Solar System's scene: it keeps its name over Earth's when the two collide.
const RANK = { sun: -1, earth: 0, planet: 1, spacecraft: 2, galaxy: 1, localvolume: 2, stars_named: 2, landmarks: 3, structures: 4, clusters: 5 };
/** @type {Record<string, string>} */
const COLOUR = { earth: '#64d2ff', sun: '#ffe08a', planet: '#e8dcc4', spacecraft: '#9ad7c0', galaxy: '#ffd60a', localvolume: '#fadca8', stars_named: '#fff4d6', landmarks: '#ffffff', structures: '#d0c8ff', clusters: '#ffb066' };

/**
 * Marker records from a JSON layer's envelope (U6: `unit`, `origin`, and
 * `items` each with `id` and `xyz_<unit>`).
 * @param {string} kind @param {any} envelope
 * @returns {Marker[]}
 */
export function markersFromEnvelope(kind, envelope) {
  const m = unitMetres(envelope.unit);
  const key = `xyz_${envelope.unit}`;
  return (envelope.items || []).filter((/** @type {any} */ it) => Array.isArray(it[key])).map((/** @type {any} */ it) => ({
    id: it.id, name: it.name || it.names?.[0] || it.id, kind, origin: envelope.origin, posM: it[key].map((/** @type {number} */ x) => x * m)
  }));
}

/** The two markers the map always has: Earth, and the Milky Way. @type {readonly Marker[]} */
export const FIXED_MARKERS = Object.freeze([
  { id: 'home:earth', name: 'Earth', kind: 'earth', origin: 'geocentre', posM: [0, 0, 0], radiusM: EARTH_RADIUS_M },
  { id: 'galaxy:milky-way', name: 'Milky Way', kind: 'galaxy', origin: 'SSB', posM: radec(GALACTIC_CENTRE_RA, GALACTIC_CENTRE_DEC, GALACTIC_CENTRE_KPC * KPC_M), minD: MILKY_WAY_FROM_D_M }
]);

/**
 * Which markers to show for a frame, and where: a pure function.
 * @param {FrameState} fs @param {readonly Marker[]} markers
 * Each comes with its opacity: rules H2 and H3 fade it, they never switch it.
 * Among markers of one rank the brighter thing (a known magnitude) is placed
 * first, then the nearer: Andromeda keeps its name over M110.
 * A name sits to the right of its dot; where that would cover a name
 * already placed or another marker's dot it tries the left, then half a
 * line above or below on the right (a moon beside its planet keeps its
 * name); only where every place collides with placed names does it give way.
 * @returns {{marker: Marker, x: number, y: number, alpha: number, side: Side,
 *            box: {x: number, y: number, w: number, h: number}}[]}
 */
export function placeMarkers(fs, markers) {
  const byId = new Map(markers.map((m) => [m.id, m]));
  /** @param {Marker} m */
  const screenOf = (m) => { const o = fs.origins[m.origin]; return project(fs, [o[0] + m.posM[0], o[1] + m.posM[1], o[2] + m.posM[2]]); };
  /** @type {{marker: Marker, x: number, y: number, w: number, alpha: number}[]} */
  const candidates = [];
  for (const mk of markers) {
    if (mk.minD && fs.d < mk.minD) continue;
    const o = fs.origins[mk.origin];
    const at = [o[0] + mk.posM[0], o[1] + mk.posM[1], o[2] + mk.posM[2]];
    if (mk.absMag !== undefined) {
      const own = apparentLight(mk.absMag, Math.hypot(at[0] - fs.eye[0], at[1] - fs.eye[1], at[2] - fs.eye[2]), magLimit(fs.d));
      if (own * (mk.census ? 1 - censusWeight(fs.d) : 1) < NAME_MIN_LIGHT) continue;
    }
    const p = project(fs, at);
    if (!p || (p.w > SCENE_DEPTH && mk.kind !== 'earth') || p.x < 0 || p.y < 0 || p.x > fs.cssW || p.y > fs.cssH) continue;
    let alpha = 1;
    if (mk.maxLogD !== undefined) alpha *= 1 - smoothstep(mk.maxLogD - MIN_FADE_DECADES, mk.maxLogD, fs.logD);
    if (mk.radiusM) alpha *= markerAlpha(sizePx(fs, 2 * mk.radiusM, p.w));
    const parent = mk.parentId ? byId.get(mk.parentId) : undefined;
    const pp = parent && screenOf(parent);
    if (pp) alpha *= childAlpha(Math.hypot(p.x - pp.x, p.y - pp.y));
    if (!(alpha > 0)) continue;
    candidates.push({ marker: mk, x: p.x, y: p.y, w: p.w, alpha });
  }
  candidates.sort((a, b) => RANK[a.marker.kind] - RANK[b.marker.kind]
    || (a.marker.absMag ?? Infinity) - (b.marker.absMag ?? Infinity) || a.w - b.w);
  /** @typedef {{x: number, y: number, w: number, h: number}} Box */
  /** @type {{marker: Marker, x: number, y: number, alpha: number, side: Side, box: Box}[]} */
  const placed = [];
  /** @param {Box} a @param {Box} b */
  const meet = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  /** @param {Box} box */
  const free = (box) => !placed.some((p) => meet(box, p.box));
  // Every candidate's dot, so a name prefers the side that leaves the others' dots uncovered.
  const dots = candidates.map((c) => ({ c, box: { x: c.x - DOT_PX / 2, y: c.y - DOT_PX / 2, w: DOT_PX, h: DOT_PX } }));
  /** @param {Box} box @param {object} self */
  const clear = (box, self) => free(box) && !dots.some((d) => d.c !== self && meet(box, d.box));
  for (const c of candidates) {
    if (placed.length >= MAX_MARKERS) break;
    const w = DOT_PX + 4 + c.marker.name.length * CHAR_PX, y = c.y - LABEL_H / 2;
    /** @type {Record<Side, Box>} */
    const boxes = {
      right: { x: c.x - DOT_PX / 2, y, w, h: LABEL_H },
      left: { x: c.x + DOT_PX / 2 - w, y, w, h: LABEL_H },
      // The text half a line above or below the dot, the dot still on its object.
      'right-up': { x: c.x - DOT_PX / 2, y: y - LABEL_H / 2, w, h: LABEL_H },
      'right-down': { x: c.x - DOT_PX / 2, y: y + LABEL_H / 2, w, h: LABEL_H }
    };
    const side = SIDES.find((k) => clear(boxes[k], c)) ?? SIDES.find((k) => free(boxes[k]));
    if (!side) continue;
    placed.push({ marker: c.marker, x: c.x, y: c.y, alpha: c.alpha, side, box: boxes[side] });
  }
  return placed;
}

/** The overlay: pooled elements, redrawn by the mode after each frame. @param {HTMLElement} parent */
export function createMarkerOverlay(parent) {
  const root = document.createElement('div');
  root.id = 'universe-marks';
  root.setAttribute('aria-hidden', 'true');
  Object.assign(root.style, { position: 'fixed', inset: '0', zIndex: '31', pointerEvents: 'none', overflow: 'hidden', display: 'none' });
  parent.append(root);
  /** @type {HTMLDivElement[]} */
  const pool = [];
  /** @type {Map<string, readonly Marker[]>} */
  const sets = new Map([['fixed', FIXED_MARKERS]]);
  /** @param {number} i */
  const element = (i) => {
    if (!pool[i]) {
      const el = document.createElement('div');
      Object.assign(el.style, { position: 'absolute', left: '0', top: '0', whiteSpace: 'nowrap', font: '600 11.5px/16px system-ui, sans-serif',
        textShadow: '0 0 3px #000, 0 0 6px #000', display: 'flex', alignItems: 'center', gap: '4px' });
      const dot = document.createElement('span');
      Object.assign(dot.style, { width: `${DOT_PX}px`, height: `${DOT_PX}px`, borderRadius: '50%', border: '1.5px solid currentColor', boxSizing: 'border-box' });
      el.append(dot, document.createElement('span'));
      root.append(el);
      pool[i] = el;
    }
    return pool[i];
  };
  return {
    /** Replace the markers of one source (a JSON layer id). */
    /** @param {string} source @param {readonly Marker[]} markers */
    set(source, markers) { sets.set(source, markers); },
    /** @param {boolean} on */
    show(on) { root.style.display = on ? 'block' : 'none'; },
    /** @param {FrameState} fs */
    update(fs) {
      const shown = placeMarkers(fs, [...sets.values()].flat());
      shown.forEach(({ marker, x, y, alpha, side }, i) => {
        const el = element(i);
        el.style.display = 'flex';
        // On the left the text comes first and the element ends at the dot's right edge.
        el.style.flexDirection = side === 'left' ? 'row-reverse' : 'row';
        // Above or below: the whole row moves half a line and the dot moves back onto its object.
        const lift = side === 'right-up' ? -LABEL_H / 2 : side === 'right-down' ? LABEL_H / 2 : 0;
        /** @type {HTMLElement} */ (el.firstChild).style.transform = lift ? `translateY(${-lift}px)` : '';
        el.style.color = COLOUR[marker.kind];
        el.style.opacity = alpha >= 1 ? '' : alpha.toFixed(3);
        el.style.transform = side === 'left'
          ? `translate(${(x + DOT_PX / 2).toFixed(1)}px, ${(y - LABEL_H / 2).toFixed(1)}px) translateX(-100%)`
          : `translate(${(x - DOT_PX / 2).toFixed(1)}px, ${(y - LABEL_H / 2 + lift).toFixed(1)}px)`;
        /** @type {ChildNode} */ (el.lastChild).textContent = marker.name;
      });
      for (let i = shown.length; i < pool.length; i++) pool[i].style.display = 'none';
      return shown.length;
    },
    dispose() { root.remove(); }
  };
}
