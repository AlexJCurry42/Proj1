// Map of the universe: device tiers. How much of the map a device loads and
// draws is decided here and nowhere else: a tier is a row of budgets, and
// every module that needs a limit reads it from that row
// (ENGINE-DESIGN.md 8.2). Pure and DOM-free, except detectTier().
//
// The numbers are the design's. The byte arithmetic is exact; the frame
// budgets are estimates until measured on a real iPhone, which is why the
// governor exists: it adapts the drawn-point budget to the frame times it
// sees (createGovernor; fixedGovernor for deterministic tests). Loading in
// stages (decision 36) asks refineWanted whether the view needs the web's
// next tier.

const MB = 1024 * 1024;

/** Tier names, lowest detail first. A context loss drops one step down this list. */
export const TIERS = Object.freeze(['phone', 'tablet', 'desktop']);

/**
 * @typedef {Object} TierBudget
 * @property {number} fraction          sampling fraction f of the web with the simulated fill on (DATA-DESIGN A6)
 * @property {number} realOnlyFraction  f with "Real data only": the fill's bytes are free, so a capable device may take more
 * @property {number} detailTier        highest file tier loaded for layers outside the web (stars: 0 on a phone, 1 elsewhere)
 * @property {number} galaxyPoints      most points of the Milky Way's model (real and simulated, all tiers) a device holds:
 *                                      its region tiers are planned while they fit, and load once the eye is at the Galaxy's scale (data.js)
 * @property {number} earthTexturePx    width of the Earth colour texture
 * @property {number} gpuCapBytes       ceiling on estimated GPU memory, all layers and targets
 * @property {number} pointsMoving      points drawn per frame while the camera moves
 * @property {number} pointsAtRest      points drawn in the frame that lands when it stops
 * @property {number} kernelCapPx       widest point kernel, CSS px
 * @property {number} hdrScale          light-target pixels per device pixel
 * @property {number} maxLabels         labels on screen at once
 * @property {number} atmosphereSteps   samples of an atmosphere's single-scattering march along a view ray (atmosphere.js;
 *                                      the governor halves them, then drops the ground haze, keeping the rim)
 */

/** @type {Readonly<Record<string, Readonly<TierBudget>>>} */
export const BUDGETS = Object.freeze({
  phone: Object.freeze({
    fraction: 0.10, realOnlyFraction: 0.10, detailTier: 0, galaxyPoints: 0.5e6, earthTexturePx: 2048, gpuCapBytes: 110 * MB,
    pointsMoving: 1.2e6, pointsAtRest: 2.5e6, kernelCapPx: 6, hdrScale: 0.5, maxLabels: 12, atmosphereSteps: 8
  }),
  tablet: Object.freeze({
    fraction: 0.20, realOnlyFraction: 0.20, detailTier: 1, galaxyPoints: 1.2e6, earthTexturePx: 4096, gpuCapBytes: 220 * MB,
    pointsMoving: 2e6, pointsAtRest: 5e6, kernelCapPx: 8, hdrScale: 0.5, maxLabels: 24, atmosphereSteps: 12
  }),
  desktop: Object.freeze({
    // At rest a desktop draws everything it holds: Infinity is "no cap".
    fraction: 0.40, realOnlyFraction: 1.0, detailTier: 1, galaxyPoints: 3e6, earthTexturePx: 4096, gpuCapBytes: 450 * MB,
    pointsMoving: 4e6, pointsAtRest: Infinity, kernelCapPx: 8, hdrScale: 0.75, maxLabels: 24, atmosphereSteps: 16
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
  slowFrameMs: 22, slowWindowMs: 1000, shrink: 0.75, minSamples: 3,
  fastFrameMs: 12, fastWindowMs: 3000, grow: 1.15,
  floorPoints: 300000
});

/**
 * Keeps the frame rate by adjusting how many points a frame may draw.
 *
 * @typedef {Object} Governor
 * @property {(frameMs:number, nowMs?:number) => void} sample
 *           Report one frame's duration (requestAnimationFrame delta) while the person is interacting.
 * @property {() => number} [scale]  the share of the tier's budgets granted now (1: all of them)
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

/**
 * The governor that adapts (ENGINE-DESIGN 8.2). Over the last second of
 * interaction, a 90th-percentile frame slower than GOVERNOR.slowFrameMs
 * multiplies the budget by `shrink` (never below floorPoints); three seconds
 * of frames all faster than fastFrameMs multiply it by `grow`, up to the
 * tier's own figures. After each change it judges afresh: a window must
 * fill again before the next step, so one slow second costs one step.
 * Frame times are reported by the mode only while the view is moving.
 * @param {string} tier
 * @returns {Governor & {scale: () => number}}
 */
export function createGovernor(tier) {
  const b = BUDGETS[tier];
  if (!b) throw new Error(`unknown tier "${tier}"`);
  const G = GOVERNOR;
  let scale = 1;
  /** @type {{t: number, ms: number}[]} */
  let samples = [];
  let since = -Infinity;     // when the current judging window opened
  return {
    sample(frameMs, nowMs = performance.now()) {
      if (!(frameMs > 0)) return;
      if (since === -Infinity) since = nowMs;
      samples.push({ t: nowMs, ms: frameMs });
      samples = samples.filter((s) => s.t > nowMs - G.fastWindowMs);
      // A device at 4 frames a second is the one that most needs a smaller budget: when the
      // last second holds too few frames to judge, its last few frames are judged instead.
      let last = samples.filter((s) => s.t > nowMs - G.slowWindowMs);
      if (last.length < G.minSamples) last = samples.slice(-G.minSamples);
      const ms = last.map((s) => s.ms).sort((x, y) => x - y);
      if (nowMs - since >= G.slowWindowMs && ms.length >= G.minSamples && ms[Math.floor(0.9 * (ms.length - 1))] > G.slowFrameMs) {
        scale = Math.max(G.floorPoints / b.pointsMoving, scale * G.shrink);
        samples = []; since = nowMs;
      } else if (nowMs - since >= G.fastWindowMs && samples.every((s) => s.ms < G.fastFrameMs) && scale < 1) {
        scale = Math.min(1, scale * G.grow);
        samples = []; since = nowMs;
      }
    },
    budget: ({ moving }) => ({ points: Math.max(G.floorPoints, (moving ? b.pointsMoving : b.pointsAtRest) * scale) }),
    scale: () => scale
  };
}

/**
 * Loading in stages (decision 36): does the view need the web's next tier
 * now? Only when all of these hold:
 *  - the points of the web in view are well under the frame's budget, so
 *    more would be drawn, not thinned away;
 *  - at least a quarter of the chunks in view are saturated (they would
 *    draw more points than they have): the eye is close enough for detail;
 *  - the last step has finished uploading;
 *  - the next step fits under the tier's GPU ceiling with what is held.
 * @param {{visibleChunks: number, saturated: number, visibleResident: number, pendingBytes: number,
 *   budgetPoints: number, heldBytes: number, stepBytes: number, capBytes: number}} s
 */
export function refineWanted({ visibleChunks, saturated, visibleResident, pendingBytes, budgetPoints, heldBytes, stepBytes, capBytes }) {
  return visibleChunks > 0 && pendingBytes === 0
    && visibleResident < REFINE_BUDGET_SHARE * budgetPoints
    && saturated >= REFINE_SATURATED_SHARE * visibleChunks
    && heldBytes + stepBytes <= capBytes;
}
/** The web's next tier is fetched only while the points in view are under this share of the budget. */
export const REFINE_BUDGET_SHARE = 0.5;
/** ... and at least this share of the chunks in view would draw more than they hold. */
export const REFINE_SATURATED_SHARE = 0.25;
