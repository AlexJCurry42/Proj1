// Project Planetarium — the time scrubber's UI: the clock button, the glass
// popover (date-time picker, play controls, "Back to now"), and the amber
// time-shifted chip. All state lives in js/clock.js; every time-dependent
// layer subscribes there. This file changes the clock only through the
// dispatcher (js/commands.js: time.set, time.play), and does playback's
// part of it (the camera's ownership and the sounds) as its port.
//
// Play: time-lapse the whole sky. One press runs the app clock at the
// selected speed — from exactly real time (watch the true sky turn) up to
// most of a day per second — the stars wheel, the Moon races, planets
// creep along the ecliptic — with the same chip marking the shift, and
// "Back to now" as the one-tap exit.

import { appNow, isTimeShifted, onTimeChange, setPlaySpeed, playSpeed } from './clock.js';
import { playStart, playStop } from './sound.js';
import { acquireView, releaseView } from './cameraowner.js';
import { facts } from './testhooks.js';
import { dispatch, installPorts } from './commands.js';

export function initTimeControl() {
  const btn = document.getElementById('time-btn');
  const panel = document.getElementById('time-panel');
  const dateIn = document.getElementById('time-date');
  const timeIn = document.getElementById('time-time');
  const nowBtn = document.getElementById('time-now');
  const chip = document.getElementById('time-chip');
  const playBtn = document.getElementById('time-play');
  const speedSlider = document.getElementById('time-speed');
  if (!btn || !panel || !dateIn || !timeIn || !nowBtn || !chip) return;

  const pad = (n) => String(n).padStart(2, '0');
  // Two separate fields (LOCAL wall-clock): nudging the time of day must
  // never drag the user through a calendar picker.
  const toDateValue = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const toTimeValue = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const setInputs = (d) => { dateIn.value = toDateValue(d); timeIn.value = toTimeValue(d); };
  const editingInputs = () => document.activeElement === dateIn || document.activeElement === timeIn;

  // Playback speed is a continuous slider, real time → hours → ∞, on a
  // piecewise-log scale so "hr" sits exactly at center: the left half runs
  // from EXACTLY real time (1× — the true sky, moving as it actually
  // moves; at that rate the clock offset is frozen, so the motion is
  // accurate by construction) up to an hour-per-second, the right half
  // runs on up to the maximum (0.6 day per real second — the rate approved
  // when the old day/s button was slowed 40%). One shared multiplier
  // drives the clock, the chip and the sky, so the display can never drift
  // from the rotation — and dragging mid-playback retunes the speed live.
  const MIN_MULT = 1, MID_MULT = 3600, MAX_MULT = 51840;
  const multFromSlider = () => {
    // NOTE: the leftmost position is value 0 — a FALSY number. An earlier
    // `|| 500` fallback swallowed it and served the center (hour/s) speed at
    // the minute end, so the scale ran fast-slow-fast across the track.
    const raw = Number(speedSlider?.value);
    const v = (Number.isFinite(raw) ? raw : 500) / 1000;
    const mult = v <= 0.5
      ? MIN_MULT * Math.pow(MID_MULT / MIN_MULT, v / 0.5)
      : MID_MULT * Math.pow(MAX_MULT / MID_MULT, (v - 0.5) / 0.5);
    facts.speedMult = mult; // test-only (js/testhooks.js), written and never read here: the slider→speed mapping
    return mult;
  };
  const atInfinity = () => speedSlider && Number(speedSlider.value) >= 1000;
  let selectedMult = 3600;

  // ---- the Easter egg ----
  // Play the sky at a DAY per second and the app cues a bundled audio
  // track (assets/egg-crucified.mp3, supplied by the project owner) —
  // fully on-origin, no third-party embeds, so the privacy promise stays
  // absolute. Until the file exists the egg is a silent no-op. A small
  // chip names the track while it plays; ✕ stops it until the next play.
  let eggAudio = null;
  let eggEl = null;
  let eggDismissed = false;
  function stopEgg() {
    try { eggAudio?.pause(); } catch (err) { /* already gone */ }
    eggAudio = null;
    eggEl?.remove();
    eggEl = null;
  }
  function syncEgg() {
    const want = playSpeed() !== 0 && atInfinity() && !eggDismissed;
    window.__eggWanted = want; // test hook: the trigger logic, independent of the audio file
    // Made in Heaven: while the egg is armed the UI CHROME ascends — white,
    // magenta and gold, every button wrapped in a violet aura (css: .heaven).
    // Full-screen sky overlays were tried and removed: they cluttered the
    // view the app exists to show. The theme lives on the controls only.
    document.body.classList.toggle('heaven', want);
    if (want && !eggAudio) {
      eggAudio = new Audio('assets/egg-crucified.mp3');
      eggAudio.loop = true;
      // Loudness and onset live in the FILE, not here: the track carries a
      // baked-in 1 s fade-in and a −15 dB master trim (iOS ignores element
      // volume, so JS-side ramps would silently not work there). The
      // element volume stays where it always was.
      eggAudio.volume = 0.5;
      const started = eggAudio.play();
      eggEl = document.createElement('div');
      eggEl.id = 'egg-player';
      eggEl.className = 'glass-panel';
      eggEl.innerHTML =
        '<span class="egg-note" aria-hidden="true">♪</span>' +
        '<span class="egg-title">Crucified — Army of Lovers</span>' +
        '<button id="egg-close" class="glass-btn small" aria-label="Stop the music">' +
        '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><line x1="7" y1="7" x2="17" y2="17"/><line x1="17" y1="7" x2="7" y2="17"/></svg>' +
        '</button>';
      document.body.appendChild(eggEl);
      eggEl.querySelector('#egg-close').addEventListener('click', () => {
        eggDismissed = true;
        syncEgg();
      });
      // File not deployed yet (or autoplay denied): vanish without a trace.
      started?.catch(() => stopEgg());
    } else if (!want && eggAudio) {
      stopEgg();
    }
    if (playSpeed() === 0) eggDismissed = false; // a fresh play can summon it again
  }

  // One cached formatter: constructing Intl.DateTimeFormat per tick was
  // ~100× the cost of formatting with a kept instance (same output).
  const chipFmt = new Intl.DateTimeFormat(undefined, {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
  // …and its twin WITH the year, for any shown moment outside the current
  // year: "Tue, Jun 1, 05:18 AM" alone hid a jump of decades.
  const chipFmtYear = new Intl.DateTimeFormat(undefined, {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
  const formatChip = (d) =>
    (d.getFullYear() === new Date().getFullYear() ? chipFmt : chipFmtYear).format(d);
  function refresh() {
    const shifted = isTimeShifted();
    const playing = playSpeed() !== 0;
    btn.setAttribute('aria-pressed', String(shifted));
    btn.classList.toggle('time-active', shifted);
    playBtn?.setAttribute('aria-pressed', String(playing));
    playBtn?.classList.toggle('playing', playing);
    chip.hidden = !shifted;
    if (shifted) {
      // The chip describes the STATE, not an action: a leading "▶" read as
      // a play button while time was in fact already running.
      const when = formatChip(appNow());
      chip.textContent = playing ? `Time-lapse · ${when}` : when;
      chip.setAttribute('aria-label', `Sky shown for ${when}${playing ? ', time-lapse running' : ''}. Tap to adjust or go back to now.`);
    }
    syncEgg();
  }
  onTimeChange(refresh);
  // Playback can stop via paths that bypass the play button — "Back to now"
  // and the date/time pickers both call setAppTime, which clears the play
  // rate. Release the camera whenever it's no longer running, from any path
  // (idempotent: releaseView only acts if 'play' is still the owner).
  onTimeChange(() => { if (playSpeed() === 0) releaseView('play'); });

  let idleSync = null;
  // Focus contract (the About dialog's): opening moves the keyboard INTO
  // the panel — onto the dialog itself (tabindex=-1), so its label is read
  // and Tab reaches the date first; focusing the date input directly could
  // pop iOS's picker unasked. Closing with Escape (handled in js/ui.js),
  // "Back to now" or the clock button hands focus back to whoever opened
  // it, if the keyboard was still inside (watched via the hidden attribute,
  // so every closing path is covered without touching ui.js).
  let opener = null;
  function openPanel(from) {
    setInputs(appNow());
    opener = from || btn;
    panel.hidden = false;
    panel.focus({ preventScroll: true });
    // A panel left sitting open while REAL time passes shows increasingly
    // stale pickers ("play" would read as starting minutes ago) — keep them
    // honest, gently, whenever the user isn't scrubbing or editing.
    clearInterval(idleSync);
    idleSync = setInterval(() => {
      if (panel.hidden) { clearInterval(idleSync); idleSync = null; return; }
      if (!isTimeShifted() && playSpeed() === 0 && !editingInputs()) setInputs(appNow());
    }, 30000);
  }
  btn.addEventListener('click', () => {
    if (panel.hidden) openPanel(btn); else panel.hidden = true;
  });
  // The amber chip reopens the scrubber — but never re-runs openPanel on a
  // panel that's already up: its unconditional setInputs would clobber a
  // date the user is halfway through typing (Safari doesn't blur inputs on
  // button mousedown, so the in-progress value is still uncommitted).
  chip.addEventListener('click', () => { if (panel.hidden) openPanel(chip); });
  let closedByOutsideTap = false;
  new MutationObserver(() => {
    if (!panel.hidden) return;
    // A tap elsewhere already says where attention went: don't pull focus
    // (and a focus ring) back to the clock button behind the user's back.
    if (closedByOutsideTap) { closedByOutsideTap = false; opener = null; return; }
    const ae = document.activeElement;
    const lost = !ae || ae === document.body || panel.contains(ae);
    // The chip retires on "Back to now": fall back to the clock button.
    const back = opener && !opener.hidden && opener.isConnected ? opener : btn;
    opener = null;
    if (lost) back.focus({ preventScroll: true });
  }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('pointerdown', (e) => {
    if (!panel.hidden && !panel.contains(e.target) && !btn.contains(e.target) && !chip.contains(e.target)) {
      closedByOutsideTap = true;
      panel.hidden = true;
    }
  });
  const applyInputs = () => {
    // Either field alone is enough: the other falls back to the shown value.
    const dv = dateIn.value || toDateValue(appNow());
    const tv = timeIn.value || toTimeValue(appNow());
    const d = new Date(`${dv}T${tv}`);
    if (Number.isNaN(d.getTime())) return;
    // Also stops playback. (A date the clock cannot hold is refused by the command.)
    let timeUtc;
    try { timeUtc = d.toISOString(); } catch (err) { return; }
    void dispatch({ type: 'time.set', payload: { timeUtc } });
  };
  dateIn.addEventListener('change', applyInputs);
  timeIn.addEventListener('change', applyInputs);
  nowBtn.addEventListener('click', () => {
    void dispatch({ type: 'time.set', payload: { timeUtc: null } }); // stops playback and returns to real time
    panel.hidden = true;
  });
  // Escape is handled centrally in js/ui.js initKeyboard (single precedence
  // chain) — a standalone listener here fired alongside it, closing this
  // panel AND the topmost surface on one press.

  // ---- play controls ----
  // Stopping playback releases the camera; starting it CLAIMS the camera,
  // evicting Sky Now gyro or the cosmic-web mode if either held it (the
  // planetarium loop and a gyro loop must never both drive gotoRaDec).
  function stopPlayback() { setPlaySpeed(0); playStop(); releaseView('play'); }
  /** The time.play command's work: 0 stops; a running playback retunes. @param {number} speed */
  function setPlayback(speed) {
    if (speed === 0) { if (playSpeed() !== 0) stopPlayback(); return; }
    if (playSpeed() !== 0) { setPlaySpeed(speed); return; }
    acquireView('play', stopPlayback);
    setPlaySpeed(speed);
    playStart();
  }
  installPorts({ setPlayback });
  playBtn?.addEventListener('click', () => {
    if (playSpeed() === 0) selectedMult = multFromSlider();
    void dispatch({ type: 'time.play', payload: { speed: playSpeed() === 0 ? selectedMult : 0 } });
  });
  // Seamless: dragging the slider retunes a running playback continuously.
  speedSlider?.addEventListener('input', () => {
    selectedMult = multFromSlider();
    if (playSpeed() !== 0) void dispatch({ type: 'time.play', payload: { speed: selectedMult } });
    syncEgg(); // ∞ reached (or left) mid-playback arms or retires the egg
  });
  // While playing, the pickers mirror the moving clock (unless being edited).
  onTimeChange(() => {
    if (playSpeed() !== 0 && !panel.hidden && !editingInputs()) {
      setInputs(appNow());
    }
  });

  refresh();
}
