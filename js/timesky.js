// Project Planetarium — the time scrubber's CAMERA: a real planetarium
// turns the sky when you turn the clock. The view is anchored in the
// observer's LOCAL frame — whatever altitude/azimuth the user is looking
// at stays their line of sight — so:
//  · setting a date jumps the view to the sky of that moment (the RA/Dec
//    that then occupies the same direction over their horizon);
//  · time-lapse playback streams the diurnal motion live, every frame,
//    stars wheeling across the held line of sight.
// Anchoring uses the observer's location when known (the same on-device
// cache the horizon layer fills). Without it, an APPROXIMATE observer
// stands in — longitude from the device's UTC offset (15° per hour), a
// mid-northern latitude — so the survey still visibly turns for everyone;
// only the exact tilt of the motion depends on the guess. The horizon
// overlay itself still requires the real location; this fallback never
// draws anything, it only steers the camera.

import { onTimeChange, appNow, playSpeed } from './clock.js';
import { raDecToAltAz, altAzToRaDec } from './astro.js';
import { cachedObserver } from './observer.js';
import { viewOwner, manualInput } from './cameraowner.js';

const approxObserver = () => ({ lat: 35, lon: -(new Date().getTimezoneOffset() / 60) * 15 });

/** @param {import('./types/sky-engine.js').SkyEngine} aladin */
export function initTimeSky(aladin) {
  let lastT = appNow().getTime();
  let lastOffset = 0;   // clock offset at the last notify — see the scrub path
  let wasPlaying = false;
  /** @type {number | null} */
  let raf = null;

  /** @param {number} newT */
  function retarget(newT) {
    const obs = cachedObserver() || approxObserver();
    // Debounce WITHOUT advancing the anchor: at slow playback (1×–15×) the
    // per-frame delta never reaches the threshold, and swallowing the
    // anchor each frame froze the camera entirely — deltas must ACCUMULATE
    // across skipped frames until they're worth an engine call.
    if (Math.abs(newT - lastT) < 250) return;
    let ra0, dec0;
    try { [ra0, dec0] = aladin.getRaDec(); } catch (err) { lastT = newT; return; }
    // The direction the user is looking, in their sky, at the OLD time —
    // then the equatorial position that occupies it at the NEW time.
    const { alt, az } = raDecToAltAz(ra0, dec0, obs.lat, obs.lon, new Date(lastT));
    const { ra, dec } = altAzToRaDec(alt, az, obs.lat, obs.lon, new Date(newT));
    try { aladin.gotoRaDec(ra, dec); } catch (err) { /* engine hiccup: next tick */ }
    lastT = newT;
  }

  // Playback runs its own frame loop — the clock's notify ticker would hop
  // the camera (half a sky-day per hop at day/s); per-frame retargeting
  // streams it. (Panning during playback is fine: each frame re-anchors
  // from wherever the user is looking NOW.)
  function loop() {
    raf = null;
    if (playSpeed() <= 0) return;
    retarget(appNow().getTime());
    raf = requestAnimationFrame(loop);
  }

  onTimeChange((now, offsetMs) => {
    const playing = playSpeed() > 0;
    if (playing) {
      if (!raf) raf = requestAnimationFrame(loop);
    } else {
      // A scrub, a jump, or Back to now. lastT can be arbitrarily stale
      // here (nothing notifies while idle), and anchoring an hour-old
      // line of sight over-rotates the view by the idle duration — so
      // re-derive the PRE-scrub app moment from real time plus the
      // previous offset. Except right after playback stopped: there
      // lastT is frame-fresh and strictly more accurate than the
      // half-second-stale notified offset.
      if (!wasPlaying) lastT = Date.now() + lastOffset;
      // One turn of the sky, under the arbiter (js/cameraowner.js): gyro
      // tracking already shows the sky of the clock's moment where the
      // phone points, and in a 3-D scene the sky is not on screen, so they
      // keep the view; a flight in progress yields, as to any explicit
      // input. Playback's own loop runs while 'play' holds the view.
      const owner = viewOwner();
      if (owner === 'gyro' || owner === 'cosmos' || owner === 'universe') lastT = appNow().getTime();
      else {
        if (owner === 'flight') manualInput('pan');
        retarget(appNow().getTime());
      }
    }
    wasPlaying = playing;
    lastOffset = offsetMs;
  });
}
