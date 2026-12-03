// Map of the universe: device tiers. How much of the map a device loads and
// draws is decided here and nowhere else: a tier is a row of budgets, and
// every module that needs a limit reads it from that row
// (ENGINE-DESIGN.md 8.2). Pure and DOM-free, except detectTier().
//
// The numbers are the design's. The byte arithmetic is exact; the frame
// budgets are estimates until measured on a real iPhone, which is why the
// governor exists: it adapts the drawn-point budget to the frame times it
// sees. This file fixes the governor's INTERFACE and ships the one that
// does not adapt; the adaptive one is the data stream's.

const MB = 1024 * 1024;

/** Tier names, lowest detail first. A context loss drops one step down this list. */
export const TIERS = Object.freeze(['phone', 'tablet', 'desktop']);

/**
 * @typedef {Object} TierBudget
 * @property {number} fraction          sampling fraction f of the web with the simulated fill on (DATA-DESIGN A6)
 * @property {number} realOnlyFraction  f with "Real data only": the fill's bytes are free, so a capable device may take more
 * @property {number} detailTier        highest file tier loaded for layers outside the web (stars: 0 on a phone, 1 elsewhere)
 * @property {number} earthTexturePx    width of the Earth colour texture
 * @property {number} gpuCapBytes       ceiling on estimated GPU memory, all layers and targets
 * @property {number} pointsMoving      points drawn per frame while the camera moves
 * @property {number} pointsAtRest      points drawn in the frame that lands when it stops
 * @property {number} kernelCapPx       widest point kernel, CSS px
 * @property {number} hdrScale          light-target pixels per device pixel
 * @property {number} maxLabels         labels on screen at once
 */

/** @type {Readonly<Record<string, Readonly<TierBudget>>>} */
export const BUDGETS = Object.freeze({
  phone: Object.freeze({
    fraction: 0.10, realOnlyFraction: 0.10, detailTier: 0, earthTexturePx: 2048, gpuCapBytes: 110 * MB,
    pointsMoving: 1.2e6, pointsAtRest: 2.5e6, kernelCapPx: 6, hdrScale: 0.5, maxLabels: 12
  }),
  tablet: Object.freeze({
    fraction: 0.20, realOnlyFraction: 0.20, detailTier: 1, earthTexturePx: 4096, gpuCapBytes: 220 * MB,
    pointsMoving: 2e6, pointsAtRest: 5e6, kernelCapPx: 8, hdrScale: 0.5, maxLabels: 24
  }),
  desktop: Object.freeze({
    // At rest a desktop draws everything it holds: Infinity is "no cap".
    fraction: 0.40, realOnlyFraction: 1.0, detailTier: 1, earthTexturePx: 4096, gpuCapBytes: 450 * MB,
    pointsMoving: 4e6, pointsAtRest: Infinity, kernelCapPx: 8, hdrScale: 0.75, maxLabels: 24
  })
});

/** Below this short side (CSS px) a touch device is a phone. */
export const PHONE_SHORT_SIDE_PX = 500;

/**
 * The tier a device starts in, from its form factor alone. Safari exposes no
 * memory figure, so none is used: a coarse pointer on a short screen is a
 * phone, a coarse pointer otherwise a tablet, a fine pointer a desktop.
 * @param {{coarsePointer:boolean, shortSidePx:number}} device
 * @returns {'phone'|'tablet'|'desktop'}
 */
export function initialTier({ coarsePointer, shortSidePx }) {
  if (!coarsePointer) return 'desktop';
  return shortSidePx < PHONE_SHORT_SIDE_PX ? 'phone' : 'tablet';
}

/** initialTier() for the browser window the app is running in. */
export function detectTier(win = window) {
  return initialTier({
    coarsePointer: win.matchMedia('(pointer: coarse)').matches,
    shortSidePx: Math.min(win.innerWidth, win.innerHeight)
  });
}

/**
 * The tier one step below, or null from the lowest: what a lost graphics context falls back to.
 * @param {string} tier @returns {string | null}
 */
export function lowerTier(tier) {
  const i = TIERS.indexOf(tier);
  if (i < 0) throw new Error(`unknown tier "${tier}"`);
  return i > 0 ? TIERS[i - 1] : null;
}

/**
 * The governor's thresholds (ENGINE-DESIGN 8.2), as data for whoever
 * implements the adaptive one: over a window of interaction, a slow 90th
 * percentile frame shrinks the drawn-point budget and a sustained fast one
 * grows it back, never above the tier's own figure nor below the floor.
 */
export const GOVERNOR = Object.freeze({
  slowFrameMs: 22, slowWindowMs: 1000, shrink: 0.75,
  fastFrameMs: 12, fastWindowMs: 3000, grow: 1.15,
  floorPoints: 300000
});

/**
 * Keeps the frame rate by adjusting how many points a frame may draw.
 *
 * @typedef {Object} Governor
 * @property {(frameMs:number) => void} sample
 *           Report one frame's duration (requestAnimationFrame delta) while the person is interacting.
 * @property {(state:{moving:boolean}) => {points:number}} budget
 *           The point budget for the next frame; it is what LayerRegistry.prepare is given.
 */

/**
 * The governor that does not adapt: the tier's own figures, always. It is
 * what the mode runs on until the adaptive governor lands, and what tests
 * use for a deterministic budget.
 * @param {string} tier
 * @returns {Governor}
 */
export function fixedGovernor(tier) {
  const b = BUDGETS[tier];
  if (!b) throw new Error(`unknown tier "${tier}"`);
  return Object.freeze({
    sample() { /* fixed: frame times change nothing */ },
    budget: ({ moving }) => ({ points: moving ? b.pointsMoving : b.pointsAtRest })
  });
}
