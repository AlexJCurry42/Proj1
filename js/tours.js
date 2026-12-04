// Project Planetarium — "Show me something cool": a shuffled destination,
// one continuous camera arc, the wavelength reveal and the caption on
// arrival. (Split out of js/ui.js unchanged.)

import { fetchJSON } from './net.js';
import { flightStart } from './sound.js';
import { raDecToVec, vecToRaDec, angularSepDeg } from './astro.js';
import { SURVEYS } from './surveys.js';
import { motionOK } from './motion.js';
import { showToast } from './toast.js';

/**
 * One destination (data/tours.json).
 * @typedef {{name: string, caption: string, ra: number, dec: number, fov_deg: number, survey?: string}} Tour
 */

/**
 * A shuffle bag: every press is a surprise, and nothing repeats until every
 * destination has been seen once. Fisher–Yates — a sort(random) comparator
 * is a known non-uniform shuffle.
 * @param {Tour[]} tours @returns {() => Tour}
 */
function shuffleBag(tours) {
  /** @type {Tour[]} */
  let bag = [];
  return () => {
    if (!bag.length) {
      bag = [...tours];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
    }
    return /** @type {Tour} */ (bag.pop());   // just refilled when empty
  };
}

/** What a caption adds when there is no sky to fly to. */
export const NO_FLIGHT_NOTE = 'The sky view is not available on this device, so the app cannot take you there.';

/**
 * The low-capability mode's "Show me something cool" (js/limitedmode.js):
 * without a sky there is no flight, but the destinations and their captions
 * are bundled, so each press tells the next one's story, and says plainly
 * that the view cannot go there.
 */
export async function initTourCaptions() {
  const btn = document.getElementById('cool-btn');
  if (!btn) return;
  /** @type {Tour[]} */
  let tours;
  try {
    tours = (await fetchJSON('data/tours.json')).destinations;
  } catch (err) {
    showToast('Could not load the sky destinations.', 'error');
    return;
  }
  const draw = shuffleBag(tours);
  btn.addEventListener('click', () => {
    const t = draw();
    showToast(`${t.name} — ${t.caption} ${NO_FLIGHT_NOTE}`, 'info', 14000);
  });
}

/** @param {import('./types/sky-engine.js').SkyEngine} aladin @param {import('./types/controllers.js').Rail | null} spectrum */
export async function initTours(aladin, spectrum) {
  /** @type {Tour[]} */
  let tours;
  try {
    tours = (await fetchJSON('data/tours.json')).destinations;
  } catch (err) {
    showToast('Could not load the sky destinations.', 'error');
    return;
  }
  const btn = document.getElementById('cool-btn');
  if (!btn) return;

  const draw = shuffleBag(tours);

  // Each press is ONE continuous camera arc — the van Wijk & Nuij (2003)
  // optimal pan-zoom path, the same math behind d3/Google-Earth flights.
  // The old three-act choreography (rise, engine glide, descend) stopped
  // dead twice at the act seams and guessed the glide's landing time; here
  // position and zoom follow a single hyperbolic geodesic at constant
  // perceived velocity, so the camera never halts or kinks mid-journey.
  // Pressing again mid-flight starts the next from wherever the view is;
  // touching the sky hands control back instantly.
  let flightToken = 0;
  document.getElementById('sky-wrap')?.addEventListener('pointerdown', () => {
    flightToken++;
  }, true);

  const RHO = 1.42, RHO2 = RHO * RHO, RHO4 = RHO2 * RHO2;
  /** @param {number} toRa @param {number} toDec @param {number} toFov @param {number} token @param {(u01: number, ms: number) => void} [onProgress] @returns {Promise<boolean>} */
  function flyPath(toRa, toDec, toFov, token, onProgress) {
    return new Promise((resolve) => {
      let ra0, dec0, w0;
      try { [ra0, dec0] = aladin.getRaDec(); w0 = aladin.getFov()[0]; } catch (err) { resolve(false); return; }
      if (!Number.isFinite(w0) || w0 <= 0) { resolve(false); return; }
      const p0 = raDecToVec(ra0, dec0);
      const p1 = raDecToVec(toRa, toDec);
      const d = angularSepDeg(p0, p1); // pan distance, degrees
      const w1 = Math.max(0.02, toFov); // "width" = field of view

      // The path: u(s) = pan progress along the great circle (0..d), w(s) =
      // field of view. Both come from one hyperbolic geodesic in (u, w)
      // space — it widens exactly enough to cross the distance and narrows
      // into the target with no separate zoom-out/zoom-in phases.
      /** @type {number} */
      let S;
      /** @type {(s: number) => number} */
      let uOf;
      /** @type {(s: number) => number} */
      let wOf;
      if (d < 0.02) { // pure zoom: the geodesic degenerates to an exponential
        S = Math.abs(Math.log(w1 / w0)) / RHO;
        const k = w1 < w0 ? -1 : 1;
        uOf = () => 0;
        wOf = (s) => w0 * Math.exp(k * RHO * s);
      } else {
        const b0 = (w1 * w1 - w0 * w0 + RHO4 * d * d) / (2 * w0 * RHO2 * d);
        const b1 = (w1 * w1 - w0 * w0 - RHO4 * d * d) / (2 * w1 * RHO2 * d);
        const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
        const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
        S = (r1 - r0) / RHO;
        uOf = (s) => (w0 / RHO2) * (Math.cosh(r0) * Math.tanh(RHO * s + r0) - Math.sinh(r0));
        wOf = (s) => w0 * Math.cosh(r0) / Math.cosh(RHO * s + r0);
      }
      if (!(S > 1e-6) || !Number.isFinite(S)) { // already there
        try { aladin.gotoRaDec(toRa, toDec); aladin.setFoV(w1); } catch (err) { /* engine hiccup */ }
        resolve(true);
        return;
      }
      // Constant perceived velocity: duration scales with path length.
      const ms = Math.min(4200, Math.max(1800, S * 820));

      // True slerp along the great circle (vecMix is an nlerp — fine for
      // short drawing segments, visibly non-uniform across half the sky).
      const om = d * Math.PI / 180, so = Math.sin(om);
      /** @param {number} f @returns {[number, number]} */
      const posAt = (f) => {
        if (so < 1e-6) return [toRa, toDec];
        const ka = Math.sin((1 - f) * om) / so;
        const kb = Math.sin(f * om) / so;
        const { ra, dec } = vecToRaDec([
          p0[0] * ka + p1[0] * kb, p0[1] * ka + p1[1] * kb, p0[2] * ka + p1[2] * kb
        ]);
        return [ra, dec];
      };

      const t0 = performance.now();
      /** @type {number[] | null} */
      let expected = null; // what WE last set, read back (engine may clamp)
      /** @param {number} t */
      const step = (t) => {
        if (token !== flightToken) { resolve(false); return; }
        // External steering — gyro tracking engaging, a search fly-to —
        // moves the camera between our frames. Detect it and yield: two
        // animators fighting over the view is the worst kind of jank.
        if (expected) {
          try {
            const fovNow = aladin.getFov()[0];
            const [raNow, decNow] = aladin.getRaDec();
            const posErr = angularSepDeg(raDecToVec(raNow, decNow), raDecToVec(expected[1], expected[2]));
            if (Math.abs(fovNow - expected[0]) > expected[0] * 0.05 + 0.01 ||
                posErr > Math.max(1, fovNow * 0.1)) {
              resolve(false);
              return;
            }
          } catch (err) { /* transient read failure: keep flying */ }
        }
        const u01 = Math.min(1, (t - t0) / ms);
        const s = S * u01;
        const frac = d < 0.02 ? u01 : Math.max(0, Math.min(1, uOf(s) / d));
        const [ra, dec] = posAt(frac);
        try {
          aladin.setFoV(Math.max(0.02, wOf(s)));
          aladin.gotoRaDec(ra, dec);
          expected = [aladin.getFov()[0], ...aladin.getRaDec()];
        } catch (err) { /* engine hiccup: skip this frame */ }
        onProgress?.(u01, ms);
        if (u01 < 1) { requestAnimationFrame(step); return; }
        try { aladin.gotoRaDec(toRa, toDec); aladin.setFoV(w1); } catch (err) { /* engine hiccup */ }
        resolve(true);
      };
      requestAnimationFrame(step);
    });
  }

  btn.addEventListener('click', async () => {
    // Not while the cosmic-web 3-D mode owns the viewport: a flight would
    // animate the hidden 2-D camera and its caption would leak over the
    // takeover (the sky-tap that normally cancels a flight is unreachable
    // under the cosmos canvas).
    if (document.body.classList.contains('cosmos-on')) return;
    const t = draw();
    const token = ++flightToken;
    // The caption is withheld until the object is actually on screen: it
    // appears after touchdown, once the wavelength reveal has settled.
    // (A canceled or superseded flight never shows its caption at all.)
    const announce = () => {
      if (token === flightToken) showToast(`${t.name} — ${t.caption}`, 'info', 12000);
    };
    // Arm the crosshair card's stand-down NOW — it identifies the
    // destination at touchdown, before the delayed caption exists, and the
    // same text popping twice was the original bug.
    window.dispatchEvent(new CustomEvent('dsa:destination-announced', { detail: { ra: t.ra, dec: t.dec } }));

    if (!motionOK()) {
      aladin.gotoRaDec(t.ra, t.dec);
      if (spectrum && t.survey) {
        const v = spectrum.valueForSurveyId(t.survey);
        if (v != null) spectrum.setValue(v, { settle: true });
      }
      aladin.setFoV(t.fov_deg);
      announce(); // no animation to wait out
      return;
    }

    // Unlock the zoom floor for the destination survey now, so the descent
    // can't slam into the CURRENT survey's floor mid-path (the fade's settle
    // re-locks the proper range on arrival).
    const destFloor = SURVEYS.find(s => s.id === t.survey)?.minFov;
    try { aladin.setFoVRange?.(Math.min(destFloor ?? 0.02, t.fov_deg), 320); } catch (err) { /* older builds */ }

    // The wavelength reveal rides the final 45% of the arc — the fast pan
    // happens in one steady light, and the new survey breathes in as the
    // camera settles onto the destination.
    let fadeStarted = false;
    /** @param {number} msLeft */
    const startFade = (msLeft) => {
      if (fadeStarted || !spectrum || !t.survey) return;
      fadeStarted = true;
      spectrum.fadeToSurvey(t.survey, Math.max(700, msLeft + 500));
    };

    let landed = false;
    flightStart(); // the departure swell rides the arc
    try {
      landed = await flyPath(t.ra, t.dec, t.fov_deg, token, (u01, ms) => {
        if (u01 >= 0.55) startFade(ms * (1 - u01));
      });
      if (landed) {
        startFade(900);
        // The reveal fade runs ~1.4 s past touchdown; the caption follows it.
        setTimeout(announce, 1500);
      }
    } finally {
      if (token === flightToken) {
        // Canceled before any fade could settle: re-lock the zoom limits
        // for the survey we're actually still on.
        if (!landed && !fadeStarted) spectrum?.setValue?.(spectrum.getValue(), { settle: true });
      }
    }
  });
}
