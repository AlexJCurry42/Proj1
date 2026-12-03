// Project Planetarium — globals the type check must know about. Read by the
// checker only (jsconfig.json); never loaded by the browser.

/** The sky engine's namespace, defined by js/vendor/aladin/aladin.js. */
declare const A: import('./sky-engine.js').SkyFactory;
