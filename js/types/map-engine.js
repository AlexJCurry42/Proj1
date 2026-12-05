// Project Planetarium — the map engine's contracts (docs/universe/ENGINE-CONTRACTS.md).
//
// Types only: this file holds JSDoc typedefs and no code. Modules refer to
// them as `import('../types/map-engine.js').Layer` inside comments, so the
// browser never loads it and it is not in the service worker's shell; the
// type check (npm run typecheck) proves each implementation and consumer
// against them.
//
//   camera.js      implements Camera and builds FrameState
//   gl.js          implements Renderer
//   layer.js       implements LayerRegistry; every layer implements Layer
//   scene.js       implements Scene
//   (navigation)   implements Navigator and AttachInput

/** A position or direction in the world frame, metres (float64). @typedef {readonly number[]} Vec3 */

/**
 * A camera pose: where it looks, from how far, and from which side.
 * @typedef {Object} View
 * @property {Vec3} focus   world metres
 * @property {number} logD  log10 of the eye-to-focus distance in metres
 * @property {number} yaw   radians
 * @property {number} pitch radians, within PITCH_LIMIT_RAD
 */

/**
 * The drawing surface in CSS pixels, as the renderer measured it.
 * @typedef {Object} Viewport
 * @property {number} cssW
 * @property {number} cssH
 * @property {number} [dpr]       device pixels per CSS pixel (capped at 2)
 * @property {number} [hdrScale]  light-target pixels per device pixel
 */

/**
 * The immutable state of one frame (the FS contract). Frozen, with frozen
 * arrays. A layer never computes these values itself.
 * @typedef {Object} FrameState
 * @property {Vec3} eye      eye position, world metres (float64)
 * @property {Vec3} focus    what the camera looks at, world metres
 * @property {number} d      eye-to-focus distance, metres
 * @property {number} logD   log10(d)
 * @property {number} yaw
 * @property {number} pitch
 * @property {Vec3} right    camera axes as unit vectors in the world frame.
 * @property {Vec3} up       The rotation R of the design has these as its
 * @property {Vec3} forward  rows: right, up, -forward.
 * @property {readonly number[]} rot  R as a column-major mat3 for GLSL (uRot)
 * @property {number} fx     projection scales: clip.x = cam.x * fx,
 * @property {number} fy     clip.y = cam.y * fy, clip.w = -cam.z
 * @property {number} cssW   viewport in CSS pixels
 * @property {number} cssH
 * @property {number} dpr    device pixels per CSS pixel (capped by the renderer)
 * @property {number} hdrScale  light-target pixels per device pixel
 * @property {number} time   the app clock, ms since the epoch
 * @property {Readonly<{geocentre: Vec3, heliocentre: Vec3, SSB: Vec3}>} origins
 *           where each data-file origin sits in the world frame at `time`
 * @property {(originM: Vec3, unitM: number) => {t: number[], s: number}} ts
 *           for a unit mesh or any body-local shape: eye-relative translation
 *           (origin - eye)/d and scale unit/d
 * @property {(centreM: Vec3, stepM: number) => {cell: number[], frac: number[], stepOverD: number}} latticeEye
 *           for an integer lattice: the lattice node nearest the eye (int32),
 *           the eye's offset from that node in lattice steps (each component
 *           within +-0.5 unless the eye is beyond the int32 range), and step/d
 */

/**
 * The camera: a pose and the limits it is held to.
 * @typedef {Object} Camera
 * @property {() => View} view   the current pose, frozen
 * @property {(view: Partial<View>) => void} set  jump; omitted fields keep their value; clamped
 * @property {(limits: {minLogD?: number, maxLogD?: number, maxFocusM?: number}) => void} setLimits
 *           minLogD: the nearest approach with no body in focus
 * @property {(bodies: readonly {id: string, posM: readonly number[], radiusM: number}[]) => void} setBodies
 *           the bodies whose own limit replaces it near them (camera.js focusLimit; radiusM: the largest radius)
 * @property {() => {id: string | null, minLogD: number}} limit  the body in focus and the nearest approach now
 * @property {(dYaw: number, dPitch: number) => void} orbit  radians
 * @property {(xCss: number, yCss: number, factor: number, viewport: Viewport) => void} zoomAt
 *           zoom by `factor` (new d / old d) about a screen point
 * @property {(viewport: Viewport, at?: {time?: number, sunM?: Vec3}) => FrameState} frameState
 */

/**
 * Flights and momentum. Owns nothing but motion: it reads and writes the
 * camera it was given through view()/set()/orbit()/zoomAt().
 * @typedef {Object} Navigator
 * @property {(view: Partial<View>, opts?: {instant?: boolean}) => {done: Promise<boolean>, cancel: () => void}} flyTo
 *           Fly to a pose along the van Wijk-Nuij path; `done` resolves true
 *           on arrival, false if cancelled. With `instant` it jumps.
 * @property {(nowMs: number) => boolean} step
 *           Advance flights and momentum to `nowMs` (a requestAnimationFrame
 *           time). True while the camera is still moving: the mode's loop
 *           keeps drawing exactly as long as this says so.
 * @property {() => void} stop  Cancel any flight and momentum (a touch does this).
 */

/**
 * Pointer, touch, wheel and key input turned into camera intents.
 * @callback AttachInput
 * @param {HTMLCanvasElement} canvas
 * @param {Camera} camera
 * @param {{navigator: Navigator, viewport: () => Viewport,
 *          wake: () => void, onExplore: () => void,
 *          onTap?: (x: number, y: number) => void, onDoubleTap?: (x: number, y: number) => void}} hooks
 *        `wake` restarts the sleeping render loop after any change;
 *        `onExplore` tells the mode the person has started moving the map.
 * @returns {{detach: () => void, key: (e: KeyboardEvent) => boolean}}
 *          `key` handles a forwarded keydown and returns true if it used it.
 */

/**
 * A linked program with its locations looked up once.
 * @typedef {{handle: WebGLProgram, uniforms: Record<string, WebGLUniformLocation | null>, attributes: Record<string, number>}} Program
 */

/**
 * What a layer is told about the pass it is drawing in.
 * @typedef {Object} Pass
 * @property {'opaque'|'lines'|'light'} kind
 * @property {number} pxScale     target pixels per CSS pixel
 * @property {number} pointScale  0..1: the share of its wanted points each layer may draw this frame
 * @property {'screen'|'hdr'} [target]  where a light pass draws: the screen, or the web's light buffer
 *           (only layers whose lightTarget matches are drawn in it)
 * @property {number} [exposure]  in the 'hdr' light pass: the measured light per point (exposure.js), in stored units
 * @property {number} [lightStore] in the 'hdr' light pass: stored units per unit of light (1, or the rgba8 fallback's 1/8)
 * @property {number} [kernelCapPx]  the tier's widest point kernel, CSS px
 * @property {boolean} [depthOnly]  an opaque pass that only lays depth for the light buffer (colour is masked):
 *           the same draw, but not to be counted as drawn twice
 */

/** The point budget of one frame (the governor's, tiers.js). @typedef {{points: number}} FrameBudget */

/**
 * What a frame cost, summed over the layers. `hdrWant` and `hdrAlpha` are
 * the points and the largest fade of the layers drawing into the light
 * buffer: no hdr points, no light pass; the fade is divided out of the
 * measured exposure.
 * @typedef {{want: number, bytes: number, pointScale: number, animating: boolean, hdrWant: number, hdrAlpha: number}} FramePlan
 */

/**
 * The light pipeline's state (gl.js, exposure.js), for the debug hook.
 * @typedef {{format: 'rgba16f'|'rgba8'|null, exposure: number, target: number | null, statistic: number | null,
 *   measurements: number, drawn: boolean, size: number[] | null}} LightState
 */

/**
 * The renderer: one WebGL2 context, the programs built from the shared GLSL,
 * the passes of a frame, and the ledger of every GPU object.
 * @typedef {Object} Renderer
 * @property {WebGL2RenderingContext} gl
 * @property {(vertexSource: string, fragmentSource: string, opts?: {feedback?: string[] | null}) => Program} program
 * @property {(target: number, data: ArrayBufferView | number, usage?: number) => WebGLBuffer} buffer
 * @property {() => WebGLVertexArrayObject} vertexArray
 * @property {() => WebGLTexture} texture
 * @property {(object: Program | WebGLBuffer | WebGLVertexArrayObject | WebGLTexture | null | undefined) => void} free
 * @property {(program: Program, fs: FrameState) => void} bindFrame
 * @property {(program: Program, fs: FrameState, centreM: Vec3, stepM: number) => void} bindLattice
 * @property {(program: Program, fs: FrameState, originM: Vec3, unitM: number) => void} bindLocal
 * @property {() => Required<Viewport>} resize
 * @property {() => Required<Viewport>} viewport
 * @property {(fs: FrameState, layers: LayerRegistry, budget: FrameBudget) => FramePlan} frame
 * @property {() => {buffers: number, vertexArrays: number, textures: number, programs: number, bufferBytes: number, targets: number}} live
 *           `targets`: the renderer's own light buffers and programs (not a layer's), freed by release()
 * @property {() => LightState} light
 * @property {() => void} touch  the light buffer's content changed in a way the frame state does not show: measure again
 * @property {() => void} release
 */

/**
 * @typedef {Object} LayerStats
 * @property {'empty'|'loading'|'ready'|'unavailable'|'failed'} state
 *           empty: nothing to draw yet. failed: it threw and the registry switched it off.
 * @property {number} resident  points (or items) held on the GPU
 * @property {number} drawn     points (or items) drawn in the last frame
 * @property {number} bytes     GPU bytes held
 * @property {number} [chunks]  a point layer's chunks (chunks.js)
 * @property {object} [tiles]   the bodies layer's tile stream counters (bodystream.js stats)
 */

/**
 * Everything the map draws is a layer. The rules every layer keeps are at
 * the top of js/universe/layer.js.
 * @typedef {Object} Layer
 * @property {string} id
 *           Unique. A layer fed by data files uses the file list's layer id, so files route to it by name.
 * @property {(renderer: Renderer) => void} init
 *           Build programs and static buffers. Called once, when added.
 * @property {'screen'|'hdr'} [lightTarget]
 *           Where its light goes. 'screen' (the default): added straight to the
 *           screen, at the brightness the layer gives it (rule H8 layers).
 *           'hdr': added into the web's half-resolution light buffer, scaled by
 *           the measured exposure (pass.exposure), and tone-mapped by the
 *           composite (ENGINE-DESIGN 5.2). All hdr layers share one exposure.
 * @property {(fs: FrameState, budget: FrameBudget) => {want: number, bytes: number, animating?: boolean, alpha?: number}} prepare
 *           Called once per frame before any pass. Returns the points it
 *           wants to draw, the GPU bytes it holds, and `animating: true`
 *           while something of its own is still changing. An hdr layer
 *           returns its fade as `alpha`, which the exposure divides out.
 * @property {(fs: FrameState, pass: Pass) => void} [opaque]  solid bodies; depth is written here only
 * @property {(fs: FrameState, pass: Pass) => void} [lines]   alpha blended
 * @property {(fs: FrameState, pass: Pass) => void} [light]
 *           Linear light, added. At most want x pass.pointScale points, each
 *           point's light raised so the total does not change.
 * @property {(fs: FrameState) => Readonly<import('../universe/labels.js').LabelRecord>[]} [labels]
 * @property {(fs: FrameState, xCss: number, yCss: number) => (object | null)} [pick]
 * @property {() => void} dispose  Free every GPU object. The layer is not used again.
 * @property {() => LayerStats} stats
 */

/**
 * The layers of one map session. A layer that throws is switched off and
 * reported as failed; the others continue.
 * @typedef {Object} LayerRegistry
 * @property {(layer: Layer) => Layer} add
 * @property {(id: string) => Layer | undefined} get
 * @property {(fs: FrameState, budget: FrameBudget) => FramePlan} prepare
 * @property {(kind: Pass['kind'], fs: FrameState, pass: Pass) => void} draw
 * @property {(fs: FrameState) => Readonly<import('../universe/labels.js').LabelRecord>[]} labels
 * @property {(fs: FrameState, xCss: number, yCss: number) => object | null} pick
 * @property {() => Record<string, LayerStats>} stats
 * @property {() => void} dispose
 */

/**
 * What is in the map: its layers.
 * @typedef {Object} Scene
 * @property {LayerRegistry} layers
 * @property {(layer: string, envelope: any) => (import('../universe/markers.js').Marker[] | null)} addJson
 *           A JSON layer the scene draws or names (FORMATS.md 5): it takes the
 *           envelope and returns the named markers it brings, or null for a
 *           layer it does not handle.
 * @property {(date: Date) => {sunM: Vec3, markers: import('../universe/markers.js').Marker[]}} setTime
 *           Put the Solar System at `date` (the app clock); returns the Sun's position, for the
 *           frame state's heliocentre, and the bodies' markers.
 * @property {(layer: string, image: TexImageSource, info?: {file?: any, credits?: any}) => boolean} addPicture
 *           A body's picture (earth_color, moon_color, saturn_color), or the Sun's full-disc picture (sun_disc, described
 *           by its meta.json file entry and the manifest's credits); false for a layer it does not draw.
 * @property {(list: readonly import('./providers.js').TileSource[]) => void} setTiles
 *           The bodies meta.json names surface tiles for (data.js tileSources): only these are streamed.
 * @property {(scale: number) => void} setGovernorScale
 *           The frame-rate governor's factor for the tiles' level of detail (>= 1 coarsens).
 * @property {(layer: string) => boolean} approachOpen
 *           For a picture fetched only near its body (scene.js SCENE_APPROACH_LAYERS): true once it is approached.
 * @property {(markerId: string) => string[]} cardNotes
 *           Lines the card adds about how a body is drawn (what is real, what illustrative or simulated).
 * @property {(markerId: string) => ({current: string, options: readonly {id: string, label: string}[]} | null)} surfaceSwitch
 *           The card's switch of what a body's globe shows (Venus: its clouds or its radar surface), or null for none.
 * @property {(bodyId: string, view: string) => boolean} setSurfaceView
 *           Show one of a body's views (bodies.js SURFACE_VIEWS); false for a body or view it does not have.
 * @property {(fs: FrameState) => boolean} solarSystemInView
 *           True while the Solar System is part of the view (the eye within the belts' fade, rule H4).
 * @property {(file: import('../universe/sbf.js').SbfFile) => void} addSmallBodies
 *           The small bodies' orbits; setTime moves them to the clock.
 * @property {(job: import('./providers.js').FileJob, data: any) => boolean} addPointFile
 *           A decoded UPC1 file (parseUPC's result) for its point layer; false for a layer the scene
 *           does not draw. Throws when a galaxy model's header says what the drawing cannot honour.
 * @property {(on: boolean) => void} setRealOnly
 *           "Real data only": simulated points (and Saturn's illustrative stand-in) are not drawn.
 * @property {(fs: FrameState) => string[]} galaxyLegend
 *           The legend's lines for the galaxy models loaded and in view.
 * @property {(on: boolean) => void} setSlice     the thin focal slab for reading walls and filaments (exposure.js SLABS)
 * @property {() => void} dispose
 */

export {};
