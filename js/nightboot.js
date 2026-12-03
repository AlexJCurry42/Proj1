// Project Planetarium — night-vision red mode before the first paint.
//
// A CLASSIC blocking script, loaded as the first thing inside <body>, ahead
// of the boot cover's markup. The cover is painted from the HTML alone, so a
// class applied any later (js/bootbar.js runs after the cover markup; js/ui.js
// once the module graph has run) let a cold load paint the cover once at full
// colour at night. External rather than inline because the page's
// Content-Security-Policy forbids inline scripts.
//
// Same key and encoding as js/ui.js (initRedlightToggle: localStorage
// 'dsa-redlight' === '1'). Listed in sw.js SHELL.
try {
  if (localStorage.getItem('dsa-redlight') === '1') document.body.classList.add('redlight');
} catch (e) { /* storage unavailable (private mode, blocked): stay in normal colours */ }
