// Project Planetarium — the controllers' contracts: who owns the view, the
// app clock, the map's mode switch, and the image rail.
//
// Types only: typedefs and no code, never loaded by the browser, not in the
// service worker's shell. js/types/conformance.js holds the type check's
// proof that each implementing module matches its contract.
//
//   cameraowner.js      ViewOwnership
//   clock.js            AppClock
//   universe/mode.js    UniverseModeSwitch (the switch contract, ENGINE-CONTRACTS 9.1)
//   spectrum.js         Rail (what initSpectrumBar returns; its layers are js/skylayers.js)
//   camera, navigation  Camera, Navigator, AttachInput: js/types/map-engine.js

/**
 * One owner of the view at a time: acquiring it evicts whoever held it, and
 * manual input evicts an owner that yields to it.
 * @typedef {Object} ViewOwnership
 * @property {(name: string, onEvict?: (reason: 'evicted' | 'manual') => void, opts?: {yields?: readonly ('pan' | 'zoom')[]}) => void} acquireView
 *           The previous owner's onEvict runs first; acquiring for the current owner only refreshes its evictor.
 * @property {(name: string) => void} releaseView  only if `name` holds it
 * @property {(kind: 'pan' | 'zoom') => void} manualInput  the person moved the view by hand
 * @property {() => string | null} viewOwner
 */

/**
 * The app clock: real time plus the scrubbed offset, and playback.
 * @typedef {Object} AppClock
 * @property {() => Date} appNow
 * @property {() => number} timeOffsetMs
 * @property {() => boolean} isTimeShifted
 * @property {(dateOrNull: Date | null) => void} setAppTime  null: back to real time; stops playback
 * @property {(mult: number) => void} setPlaySpeed  x real time; below 1 stops
 * @property {() => number} playSpeed               0 when stopped
 * @property {(fn: (now: Date, offsetMs: number) => void) => () => boolean} onTimeChange  returns the unsubscribe
 */

/**
 * The map of the universe's switch, for controls outside js/universe/ (which
 * import mode.js lazily and listen for UNIVERSE_STATE_EVENT).
 * @typedef {Object} UniverseModeSwitch
 * @property {string} UNIVERSE_STATE_EVENT  'universe:state' on document, detail UniverseStateDetail
 * @property {(on: boolean) => Promise<boolean>} setUniverseMap  true if the map is in the asked state
 * @property {() => 'off' | 'on'} universeState
 * @property {(name: 'whole' | 'earth') => void} showView
 */

/**
 * @typedef {{state: 'on' | 'off', reason: 'request' | 'user' | 'evicted' | 'context-lost'}} UniverseStateDetail
 */

/**
 * What the boot watchdog reads about the image rail's base layer.
 * @typedef {Object} RailBaseState
 * @property {string | null | undefined} url  the URL being tried
 * @property {boolean} attemptFailed
 * @property {boolean} live       in the engine with a tile arrived
 * @property {boolean} snapped    the last rescue moved the rail
 * @property {boolean} canSeeTiles
 * @property {number} layerCount  image layers the engine holds (0: a black sky)
 */

/**
 * The image rail (js/spectrum.js): one band at a time, selected by value
 * (one STOP per band) or by survey id.
 * @typedef {Object} Rail
 * @property {(id: string, url?: string) => boolean} forceBase  recovery only: replace a base that never painted
 * @property {() => RailBaseState} baseState
 * @property {(v: number, opts?: {settle?: boolean}) => void} setValue
 * @property {() => number} getValue
 * @property {() => string} nearestSurveyId
 * @property {(id: string) => number | null} valueForSurveyId
 * @property {(id: string) => void} primeSurvey  kept for callers; does nothing
 * @property {(id: string, ms?: number) => void} fadeToSurvey
 */

export {};
