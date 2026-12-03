# Pre-release iPhone checklist (~17 minutes)

Run this on a real iPhone in Safari **before telling anyone about a
release**. Two kinds of bug have shipped in this app's history. Some were
iOS-only — the Range-request audio failure, the sound-unlock gesture rules,
the ignored `element.volume`, CSS filters that rendered differently — and
the Chromium suite was green through all of them. Others hit every browser:
the black sky, the black flash on a band change, the boot cover stuck over
the app, the rail opening one band off. The browser suite now covers those
against fake survey servers; only a real device on a real network shows
that imagery actually arrives. The WebKit CI job catches engine-level
differences; this list catches the device-level ones nothing headless can
see.

Items are ordered by how often their area has actually bitten.

## 1. Update path (2 min) — the #1 historical trap

- [ ] Open the site with the **previous** version still installed (don't
      clear anything). Within one reload the About panel shows the **new
      shell version** (About → "App build").
- [ ] The installed home-screen PWA also picks up the new version on launch.
- [ ] No blank screen / stuck boot bar after the update reload.

## 2. The sky paints (3 min)

- [ ] On launch the loading cover stays until imagery is visible, then
      lifts onto a painted sky (2MASS by default), not a black disc.
- [ ] Expand the spectrum rail and step through all nine bands, top to
      bottom: SDSS9, Pan-STARRS, DESI LS, DSS2, Gaia, 2MASS, SPHEREx,
      unWISE, AllWISE. No step flashes black, and each band paints. (SDSS9
      and DESI LS cover only part of the sky and Pan-STARRS has nothing
      south of declination −30°, so check those three somewhere they cover:
      search M51 first.)
- [ ] Fold the rail: the pill names the band on screen.
- [ ] Pan and pinch for a while on one band: tiles keep arriving, no black
      patches appear.

## 3. Audio (2 min) — iOS ignores `element.volume`; gestures gate playback

- [ ] Toggle a layer switch: the tick sound plays **after** your first tap
      (never before — boot must be silent).
- [ ] Sound effects checkbox off → later taps are silent.
- [ ] Easter egg (time panel → slider to ∞ → play): the track starts, at a
      comfortable loudness (the fade/level is baked into the file — if it's
      loud, the wrong file shipped), and **stops** on Back to now.
- [ ] Lock the phone mid-egg, unlock: no stuck audio.

## 4. Gestures & sheets (2 min)

- [ ] Pinch-zoom and drag feel continuous (no rubber-banding against page
      scroll; the page itself must never scroll).
- [ ] Detail panel: opens as bottom sheet, drags down to dismiss, inner
      content scrolls without dragging the sheet.
- [ ] Layer dock: opens from the pill, collapses on an outside tap AND on a
      view pan. No dock label is ellipsized (…).
- [ ] Toast and crosshair card swipe away sideways.
- [ ] Time panel: the date field fits inside the panel, nothing clipped,
      portrait and landscape.

## 5. Visual chrome (2 min) — CSS filters/effects render differently on WebKit

- [ ] Night-vision red mode in Safari: everything is red — sky, chrome,
      rail gradient, legend dots, date-picker icon — and nothing stays
      white, blue or green.
- [ ] With red mode on, close Safari fully and reopen the site: the loading
      cover is red from its first frame.
- [ ] Made in Heaven theme (egg armed): violet chrome, button aura, clock
      hands — all visible, UI stays legible, and it fully reverts on stop.
- [ ] Safe areas: nothing hides under the notch/home indicator, portrait
      and landscape.

## 6. Location & Sky Now (2 min)

- [ ] Fresh visit (Settings → Safari → clear site data first): **no**
      location prompt at boot; the prompt appears only after tapping
      Sky Now.
- [ ] Decline → app keeps working; the message says, in plain words, how to
      allow location. In Safari its steps (aA in the address bar → Website
      Settings → Location → Allow) match what iOS actually shows; in the
      home-screen app its steps (Settings → Privacy & Security → Location
      Services → Safari Websites → While Using the App) do too.
- [ ] Accept → horizon line + compass appear; gyro view tracks the sky
      smoothly.

## 7. Offline (1 min)

- [ ] Use the installed app once online, then switch to airplane mode and
      relaunch it: the app opens to a usable shell within a few seconds
      (tiles may be missing; no crash, a clear offline message on
      searches).

## 8. VoiceOver (1 min)

- [ ] With VoiceOver on, expand the spectrum rail and swipe up/down on it:
      each band is read by name.
- [ ] The folded rail pill is read as the spectrum control with the current
      band.

## 9. Content and the 3-D mode (2 min)

- [ ] Tap a mid-catalog object (e.g. search "NGC 6946"): the panel shows a
      two-sentence description with a "Wikipedia · CC BY-SA 4.0" link.
- [ ] A famous object (M31) shows its photo; the crosshair card describes
      it when centered.
- [ ] Cosmic web 3-D (layer dock → Universe): the point cloud appears,
      the legend is readable and stays until you close it, one-finger orbit
      and pinch fly-through feel smooth (not a slideshow).
- [ ] "Back to the sky" returns to the same view with the switch off.
      Enter the 3-D mode again: it opens normally.

## If something fails

File it in the repo issues with the iOS version + a screen recording, fix
it, bump the shell version, and run this list again from step 1 — the
update path must be re-verified after *every* fix, because that's the step
that decides whether users actually receive the others.
