// Project Planetarium — the sky engine's contract: exactly what the app uses
// of Aladin Lite v3 (the vendored, patched copy in js/vendor/aladin/).
//
// Types only: this file holds JSDoc typedefs and no code, is never loaded by
// the browser and is not in the service worker's shell. Every module that
// talks to the engine takes it as a SkyEngine and builds catalogues and
// sources through SkyFactory (the engine's global `A`), so the type check
// shows the whole surface the app depends on in one place: anything an
// engine upgrade must keep. A member used anywhere else is a type error.
//
// Coordinates are ICRS degrees; fields of view are degrees.

/**
 * A point on the sky the engine draws and reports on click. `data` is what
 * the app attached when it made the source (its own `_detail` record).
 * @typedef {Object} SkySource
 * @property {number} ra
 * @property {number} dec
 * @property {Record<string, any>} data
 * @property {SkyCatalog} [catalog]   set by the engine once added
 */

/**
 * A layer of sources (A.catalog, A.catalogHiPS).
 * @typedef {Object} SkyCatalog
 * @property {string} [name]
 * @property {(sources: SkySource[]) => void} addSources
 * @property {() => void} removeAll
 * @property {() => void} show
 * @property {() => void} hide
 * @property {boolean} isShowing
 * @property {SkySource[]} [sources]
 * @property {() => SkySource[]} [getSources]
 * @property {unknown} [shape]           a canvas or shape name: how each source is drawn
 * @property {string} [labelColor]
 * @property {string} [labelFont]
 * @property {boolean} [displayLabel]
 */

/**
 * Options the app passes to A.catalog / A.catalogHiPS.
 * @typedef {Object} SkyCatalogOptions
 * @property {string} name
 * @property {unknown} [shape]
 * @property {number} [sourceSize]
 * @property {string} [color]
 * @property {((source: SkySource) => void) | 'showPopup' | 'showTable' | null} [onClick]
 * @property {boolean} [displayLabel]
 * @property {string} [labelColumn]
 * @property {string} [labelColor]
 * @property {string} [labelFont]
 */

/**
 * An image survey layer (one HiPS) in the engine's stack.
 * @typedef {Object} SkyImageLayer
 * @property {string} [url]
 * @property {string} [imgFormat]
 * @property {Promise<unknown>} [query]   the engine's pending metadata request
 * @property {(opacity: number) => void} setOpacity
 * @property {(format: string) => void} [setImageFormat]
 */

/**
 * Engine internals the image layers reach into (js/skylayers.js), from the
 * vendored copy: the load queue and the overlay stack. Each read is guarded
 * there, because a future engine may change them.
 * @typedef {Object} SkyEngineView
 * @property {Promise<unknown>[]} [promises]
 * @property {Map<string, SkyImageLayer>} [imageLayersBeingQueried]
 * @property {string[]} [overlayLayers]
 * @property {(a: string, b: string) => void} [swapLayers]
 * @property {() => string} [getFirstLayer]
 * @property {boolean} [empty]
 */

/**
 * The events the app subscribes to.
 * @typedef {{
 *   zoomChanged: (fov: number) => void,
 *   positionChanged: (pos: {ra: number, dec: number, dragging: boolean, frame: string}) => void,
 *   objectClicked: (object: SkySource | null, at: {x: number, y: number}) => void
 * }} SkyEvents
 */

/**
 * The engine instance (A.aladin).
 * @typedef {Object} SkyEngine
 * @property {<K extends keyof SkyEvents>(event: K, fn: SkyEvents[K]) => void} on
 *           One handler per event: a second `on` replaces the first (app.js fans out).
 * @property {() => [number, number]} getRaDec          the view centre
 * @property {(ra: number, dec: number) => void} gotoRaDec
 * @property {(ra: number, dec: number, durationSec: number) => void} [animateToRaDec]
 * @property {() => [number, number]} getFov             across x and y
 * @property {(fov: number) => void} setFoV
 * @property {(min: number, max: number) => void} [setFoVRange]
 * @property {() => number} getRotation                  degrees
 * @property {(deg: number) => void} setRotation
 * @property {(projection: string) => void} setProjection  'SIN', 'STG', ...
 * @property {(colour: string) => void} [setBackgroundColor]
 * @property {(ra: number, dec: number) => ArrayLike<number> | undefined} world2pix
 *           CSS px [x, y], or undefined off the visible sphere
 * @property {(x: number, y: number) => [number, number]} pix2world  throws off the sphere
 * @property {(catalog: SkyCatalog) => void} addCatalog
 * @property {(url: string, name: string) => SkyImageLayer | undefined} setOverlayImageLayer
 * @property {(name: string) => SkyImageLayer | undefined} [getOverlayImageLayer]
 * @property {(name: string) => void} removeImageLayer
 * @property {() => string[]} [getStackLayers]
 * @property {SkyEngineView} [view]
 * @property {HTMLElement} [aladinDiv]
 */

/**
 * The engine's global namespace (`A`), the only way to make engine objects.
 * @typedef {Object} SkyFactory
 * @property {(selector: string, options: Record<string, unknown>) => SkyEngine} aladin
 * @property {(options: SkyCatalogOptions) => SkyCatalog} catalog
 * @property {(url: string, options: SkyCatalogOptions) => SkyCatalog} catalogHiPS
 * @property {(ra: number, dec: number, data?: Record<string, any>) => SkySource} source
 * @property {Promise<void>} init  resolves once the engine's WebAssembly is ready
 */


// ---- the overlay: the app's one 2-D canvas over the sky (js/overlay.js) ----

/**
 * What a layer is told when it paints: the canvas size in CSS px, the
 * engine's field of view, the frame time, and the shared projection
 * (ICRS degrees to CSS px; null off the visible sphere).
 * @typedef {Object} OverlayView
 * @property {number} W
 * @property {number} H
 * @property {number} fov
 * @property {number} now
 * @property {(ra: number, dec: number) => ArrayLike<number> | null} proj
 */

/**
 * A layer's fade state, eased by the overlay; `revealStart` is set while an
 * entry animation runs.
 * @typedef {{alpha: number, target: number, revealStart: number | null}} OverlayState
 */

/**
 * What a layer registers with.
 * @typedef {Object} OverlayLayerSpec
 * @property {(ctx: CanvasRenderingContext2D, view: OverlayView, state: OverlayState) => void} draw  paint at state.alpha
 * @property {number} [z]                          stacking order (lower draws first)
 * @property {boolean | (() => boolean)} [everyFrame]  repaint every frame while visible
 * @property {() => string} [extraSig]             folded into the dirty check
 * @property {number} [revealSpan]                 ms an entry animation lasts (2500)
 */

/**
 * The handle a layer gets back.
 * @typedef {Object} OverlayController
 * @property {(opts?: {reveal?: boolean}) => void} show
 * @property {() => void} hide
 * @property {() => void} dirty
 * @property {OverlayState} state
 */

/**
 * The overlay compositor: one canvas, one animation loop that idles when
 * nothing shows.
 * @typedef {Object} SkyOverlay
 * @property {(spec: OverlayLayerSpec) => OverlayController} addLayer
 * @property {() => void} wake
 * @property {boolean} reduceMotion
 */

export {};
