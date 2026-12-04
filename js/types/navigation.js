// Project Planetarium — the navigation contracts: the one view state, the
// links that carry part of it, and the typed commands that change it.
//
// Types only: typedefs and no code, never loaded by the browser, not in the
// service worker's shell. Implemented by:
//   navstate.js   ViewState (read), LinkView (parse/encode), ViewTarget, the address and its history
//   commands.js   Command, CommandResult, NavPorts (the dispatcher)
// Specification 2.2; owner's guide: docs/how-it-works/navigation.md.
//
// Seams left for later slices (named here so they are added in one place):
//   - the sky to 3-D hand-over (specification 3.2) reads getViewState() as
//     its snapshot and will add `camera3d` to ViewState (schema 2);
//   - canonical object records (2.3) fill Selection.id, which is null today;
//   - tours as data (6.2) will name a stop by `destinationId` in tour.fly.

/**
 * The scenes a view can be in. 'cosmic-web' is js/cosmos3d.js (live);
 * 'universe-map' is js/universe/ (behind the development switch).
 * @typedef {'sky' | 'cosmic-web' | 'universe-map'} SceneId
 */

/**
 * The sky engine's projection: 'SIN' is the globe view, 'STG' the inside view.
 * @typedef {'SIN' | 'STG'} Projection
 */

/**
 * Where the sky is looking. ICRS degrees; fovDeg within [0.02, 320].
 * @typedef {{ raDeg: number, decDeg: number, fovDeg: number, projection: Projection }} SkyView
 */

/**
 * The selected object, as far as the state needs it. `id` is null until
 * canonical object records exist (specification 2.3).
 * @typedef {{ id: string | null, name: string, raDeg: number, decDeg: number }} Selection
 */

/**
 * The one serialisable view state (schema 1). It is never stored as a copy:
 * getViewState() reads every field from the module that owns it.
 * @typedef {Object} ViewState
 * @property {1} schemaVersion
 * @property {SceneId} scene          who holds the view (js/cameraowner.js)
 * @property {string | null} timeUtc  ISO 8601 UTC; null while the app clock follows real time
 * @property {SkyView | null} sky     null before the sky starts, or when it cannot (js/limitedmode.js)
 * @property {string | null} surveyId the image band on the rail; null without a sky
 * @property {Selection | null} selection  what the detail panel shows; null when it is closed
 */

/**
 * What a link (#ra=…&dec=…&fov=…&survey=…[&view=inside][&v=1]) says. Every
 * value is checked and bounded; unknown keys are ignored.
 * @typedef {Object} LinkView
 * @property {number} linkVersion     0 for a link without `v` (every link before v=1)
 * @property {number} raDeg           [0, 360)
 * @property {number} decDeg          [-90, 90]
 * @property {number | null} fovDeg   [0.02, 320], or null when absent
 * @property {string | null} surveyId a band on the rail; a band that has left the rail reads as the default band (2MASS)
 * @property {Projection | null} projection  'STG' for view=inside, otherwise null (not stated)
 */

/**
 * A view to go to, all parts optional: what `view.apply` takes (Back and
 * Forward, a link opened in a running tab). `selection` undefined leaves
 * the detail panel alone; null closes it.
 * @typedef {Object} ViewTarget
 * @property {SceneId} [scene]
 * @property {{ raDeg: number, decDeg: number, fovDeg?: number | null }} [sky]
 * @property {Projection} [projection]
 * @property {string} [surveyId]
 * @property {import('../detailpanel.js').DetailObject | null} [selection]
 */

/**
 * One stop of "Show me something cool" (data/tours.json).
 * @typedef {{ name: string, caption: string, raDeg: number, decDeg: number, fovDeg: number, surveyId: string | null }} TourStop
 */

/**
 * Who asked for a command. 'url' (a link, Back or Forward) and 'system'
 * never add a history entry; 'manual' and 'tour' do for a deliberate
 * navigation. ('assistant' is reserved for PP-08.)
 * @typedef {'manual' | 'tour' | 'url' | 'system' | 'assistant'} CommandSource
 */

/**
 * The commands, a discriminated union on `type`. Every payload is checked
 * by commands.js before anything runs.
 * @typedef {(
 *   { type: 'sky.goto', payload: { raDeg: number, decDeg: number, fovDeg?: number, animate?: boolean } } |
 *   { type: 'sky.setProjection', payload: { projection: Projection } } |
 *   { type: 'survey.select', payload: { surveyId: string, fadeMs?: number } } |
 *   { type: 'time.set', payload: { timeUtc: string | null } } |
 *   { type: 'time.play', payload: { speed: number } } |
 *   { type: 'search.run', payload: { query: string } } |
 *   { type: 'object.select', payload: { record: import('../detailpanel.js').DetailObject, fovDeg?: number } } |
 *   { type: 'object.lookup', payload: { raDeg: number, decDeg: number, radiusDeg?: number, fallback?: import('../detailpanel.js').DetailObject } } |
 *   { type: 'object.close', payload?: {} } |
 *   { type: 'scene.enter', payload: { scene: SceneId } } |
 *   { type: 'tour.fly', payload: { destination: TourStop } } |
 *   { type: 'view.apply', payload: ViewTarget }
 * ) & { source?: CommandSource, id?: string }} Command
 */

/**
 * What every command returns. `reason` is a sentence a person can read;
 * `code` a stable word for the caller (search: 'not-found', 'offline',
 * 'rejected', 'unreachable'); `value` what the command found.
 * @typedef {Object} CommandResult
 * @property {'applied' | 'superseded' | 'unsupported' | 'failed'} status
 * @property {string} [reason]
 * @property {string} [code]
 * @property {any} [value]
 */

/**
 * What a search resolves to (js/search.js resolveQuery).
 * @typedef {{ kind: 'coordinates' | 'local' | 'resolved', raDeg: number, decDeg: number, fovDeg: number,
 *   record: import('../detailpanel.js').DetailObject | null, label: string, name: string | null }} SearchHit
 * @typedef {{ ok: true, hit: SearchHit } | { ok: false, code: string, reason: string }} SearchOutcome
 */

/**
 * What a tap's lookup found (js/skytap.js).
 * @typedef {{ ok: true, record: import('../detailpanel.js').DetailObject } | { ok: false, reason: string }} LookupOutcome
 */

/**
 * The work only a page module can do, installed by the module that owns
 * it (installPorts in js/commands.js). A command whose port is missing
 * answers 'unsupported'.
 * @typedef {Object} NavPorts
 * @property {(record: import('../detailpanel.js').DetailObject) => void} [showObject]   js/detailpanel.js
 * @property {() => void} [showObjectLoading]                                            js/detailpanel.js
 * @property {() => void} [closeObject]                                                  js/detailpanel.js
 * @property {() => boolean} [objectShown]                                               js/detailpanel.js
 * @property {(query: string, hooks: { onNetwork?: () => void, signal?: AbortSignal }) => Promise<SearchOutcome>} [resolveSearch]  js/searchui.js (js/search.js)
 * @property {(where: { raDeg: number, decDeg: number, radiusDeg?: number, fallback?: import('../detailpanel.js').DetailObject }, options?: { signal?: AbortSignal }) => Promise<LookupOutcome>} [lookupObject]  js/skytap.js
 * @property {(stop: TourStop, signal: AbortSignal) => Promise<boolean>} [flyTour]       js/tours.js: true when it landed
 * @property {(speed: number) => void} [setPlayback]                                     js/timeui.js: 0 stops
 * @property {(scene: SceneId) => boolean} [sceneAvailable]                              js/layersdock.js
 * @property {(scene: SceneId) => Promise<boolean>} [enterScene]                         js/layersdock.js: true if now in that scene
 */

export {};
