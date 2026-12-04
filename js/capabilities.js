// Project Planetarium — what the browser can do, and what a failed sky start
// means (master specification 11.1). Pure and DOM-free apart from the
// default environment, so the unit suite runs every case with a fake browser.
//
// How it is used (js/app.js): the sky engine is simply started. If it starts,
// the capabilities it needs are proven by the engine itself. If it fails, the
// probe below runs ONCE, and diagnoseEngineFailure() turns the engine's error
// and the probe into plain words: which capability is missing, what the
// person can do, and whether trying again could help. The probe is the
// explanation; the real engine start is the judge (never the browser's name).
//
// Nothing here is sent anywhere: the report goes to the console and to a
// Copy button (js/startup.js), and only the person decides where it goes.

/**
 * What the browser offered when probed.
 * @typedef {Object} Capabilities
 * @property {boolean} webgl2       a WebGL2 context could be created (the sky engine draws with it)
 * @property {boolean} webgl        a WebGL 1 context could be created (the detail panel's renders)
 * @property {boolean} webassembly  WebAssembly exists AND may compile (the sky engine's core is WebAssembly)
 * @property {boolean} workers      Web Workers exist (the engine and the 3-D mode start them)
 * @property {'persistent' | 'session-only' | 'none'} storage  where settings can be kept
 */

/**
 * The parts of the browser the probe looks at; tests pass a fake.
 * @typedef {Object} ProbeEnv
 * @property {() => {getContext: (type: string) => any}} createCanvas
 * @property {any} [WebAssembly]
 * @property {any} [Worker]
 * @property {{setItem: (k: string, v: string) => void, removeItem: (k: string) => void} | undefined} [localStorage]
 * @property {{setItem: (k: string, v: string) => void, removeItem: (k: string) => void} | undefined} [sessionStorage]
 */

/** The real browser, read lazily (storage getters can throw). @returns {ProbeEnv} */
function browserEnv() {
  /** @param {'localStorage' | 'sessionStorage'} name */
  const storage = (name) => { try { return globalThis[name]; } catch (err) { return undefined; } };
  return {
    createCanvas: () => document.createElement('canvas'),
    WebAssembly: /** @type {any} */ (globalThis).WebAssembly,
    Worker: /** @type {any} */ (globalThis).Worker,
    localStorage: storage('localStorage'),
    sessionStorage: storage('sessionStorage')
  };
}

// The smallest valid WebAssembly module: the magic number and version 1.
const EMPTY_WASM = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

/**
 * A context of `type` on a fresh canvas, released at once (contexts are a
 * scarce resource: a browser keeps only a few alive).
 * @param {ProbeEnv} env @param {string} type
 */
function canCreateContext(env, type) {
  try {
    const gl = env.createCanvas().getContext(type);
    if (!gl) return false;
    try { gl.getExtension?.('WEBGL_lose_context')?.loseContext(); } catch (err) { /* released with the canvas anyway */ }
    return true;
  } catch (err) {
    return false;
  }
}

/** @param {ProbeEnv['localStorage']} store */
function canStore(store) {
  try {
    if (!store) return false;
    store.setItem('dsa-probe', '1');
    store.removeItem('dsa-probe');
    return true;
  } catch (err) {
    return false;
  }
}

/**
 * Probe the capabilities. Cheap, but it creates two GL contexts: called only
 * when the sky engine failed to start.
 * @param {ProbeEnv} [env]
 * @returns {Capabilities}
 */
export function probeCapabilities(env = browserEnv()) {
  let webassembly = false;
  try {
    // Present is not enough: a content policy or a protective browser mode
    // can leave the object but refuse to compile.
    if (env.WebAssembly && typeof env.WebAssembly.Module === 'function') {
      new env.WebAssembly.Module(new Uint8Array(EMPTY_WASM));
      webassembly = true;
    }
  } catch (err) { webassembly = false; }
  return {
    webgl2: canCreateContext(env, 'webgl2'),
    webgl: canCreateContext(env, 'webgl'),
    webassembly,
    workers: typeof env.Worker === 'function',
    storage: canStore(env.localStorage) ? 'persistent' : canStore(env.sessionStorage) ? 'session-only' : 'none'
  };
}

/**
 * The ways js/skyengine.js reports a start that did not happen (as `code` on
 * the error it throws); any other error is the engine's own.
 * @typedef {'engine-missing' | 'engine-stalled'} EngineErrorCode
 */

/**
 * An error carrying one of the codes above.
 * @param {EngineErrorCode} code @param {string} message
 * @returns {Error & {code: EngineErrorCode}}
 */
export function engineError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Why the sky did not start, in the person's words.
 * @typedef {'webassembly-missing' | 'webgl2-missing' | 'graphics-failed' | 'workers-missing'
 *   | 'engine-missing' | 'engine-stalled' | 'unknown'} FailureKind
 * @typedef {Object} Diagnosis
 * @property {FailureKind} kind
 * @property {string} title     the card's heading
 * @property {string} reason    what happened, plainly
 * @property {string[]} actions what the person can do
 * @property {boolean} retry    whether trying again can help (offered as a button, never automatic)
 */

/** What still works without the sky, said on every capability card. */
export const STILL_WORKS = 'Still available: search for objects by name, their details, About and credits, and the captions of “Show me something cool”.';

const BROWSERS = 'an up-to-date Safari, Chrome, Edge or Firefox';

/**
 * Turn the engine's failure and the probe into a diagnosis. Order matters:
 * a missing capability explains every symptom it causes (no WebAssembly also
 * stops the engine's script from loading), so capabilities come first.
 * @param {unknown} err  what the engine start threw
 * @param {Capabilities} caps
 * @returns {Diagnosis}
 */
export function diagnoseEngineFailure(err, caps) {
  const e = /** @type {{code?: string, message?: string} | null} */ (err);
  const code = e?.code;
  const message = String(e?.message || '');
  if (!caps.webassembly) {
    return {
      kind: 'webassembly-missing',
      title: 'The sky view cannot run in this browser',
      reason: 'This browser is not running WebAssembly, which the sky view’s engine is built on. Some protective browser modes switch it off on purpose (Lockdown Mode on Apple devices is one).',
      actions: [
        `To see the sky, open the app in ${BROWSERS} where WebAssembly is available, or on another device.`,
        'Your browser’s protective settings are yours to choose; the rest of the app works without changing them.'
      ],
      retry: false
    };
  }
  if (!caps.webgl2) {
    return {
      kind: 'webgl2-missing',
      title: 'The sky view cannot run in this browser',
      reason: 'This browser did not give the page WebGL2, the graphics feature the sky view is drawn with. Older devices and browsers, or graphics acceleration that is switched off, are the usual reasons.',
      actions: [
        `Use ${BROWSERS}, and keep the device’s system up to date.`,
        'If you already do, check that graphics (hardware) acceleration is on in the browser’s settings, then open the app again.'
      ],
      retry: false
    };
  }
  if (code !== 'engine-missing' && code !== 'engine-stalled' && /webgl|graphics context|gpu/i.test(message)) {
    return {
      kind: 'graphics-failed',
      title: 'The sky view could not get the graphics it needs',
      reason: 'This browser offers WebGL2, but it could not give the sky view a graphics context just now. A device short of graphics memory, or many other tabs and apps drawing graphics, can cause this.',
      actions: [
        'Close other tabs or apps that show maps, games or video, then try again.',
        'If it keeps happening, restart the browser.'
      ],
      retry: true
    };
  }
  if (code === 'engine-missing') {
    return {
      kind: 'engine-missing',
      title: 'The sky engine did not load',
      reason: 'The sky view’s engine file did not arrive complete. An interrupted download or an update still in progress is the usual cause.',
      actions: ['Try again. If it keeps happening, the diagnostic report says what the browser saw.'],
      retry: true
    };
  }
  if (code === 'engine-stalled') {
    return {
      kind: 'engine-stalled',
      title: 'The sky engine did not finish starting',
      reason: 'The sky view’s engine did not finish starting within 20 seconds. A slow or very busy device is the usual cause.',
      actions: ['Close other tabs or apps, then try again.'],
      retry: true
    };
  }
  if (!caps.workers) {
    return {
      kind: 'workers-missing',
      title: 'The sky view cannot run in this browser',
      reason: 'This browser does not offer Web Workers, which the sky view’s engine uses to load the sky in the background.',
      actions: [`To see the sky, open the app in ${BROWSERS}.`],
      retry: false
    };
  }
  return {
    kind: 'unknown',
    title: 'The sky engine failed to start',
    reason: 'The sky view’s engine stopped with an error the app does not recognise.',
    actions: ['Try again. If it keeps happening, the diagnostic report holds the details.'],
    retry: true
  };
}

/**
 * The diagnostic report: plain text, short enough to paste into a message.
 * @param {{diagnosis: Diagnosis, caps: Capabilities, error: unknown, version: string,
 *   userAgent: string, when: Date, page: string}} p
 * @returns {string}
 */
export function diagnosticReport({ diagnosis, caps, error, version, userAgent, when, page }) {
  const yes = (/** @type {boolean} */ b) => (b ? 'yes' : 'no');
  const e = /** @type {{name?: string, message?: string, stack?: string, code?: string} | null} */ (error);
  const stack = String(e?.stack || '').split('\n').slice(1, 9).map((l) => `  ${l.trim()}`);
  return [
    'Project Planetarium: startup diagnostic',
    `app: ${version}`,
    `time: ${when.toISOString()}`,
    `page: ${page}`,
    `browser: ${userAgent}`,
    `result: ${diagnosis.kind}`,
    'capabilities:',
    `  webgl2: ${yes(caps.webgl2)}`,
    `  webgl: ${yes(caps.webgl)}`,
    `  webassembly: ${yes(caps.webassembly)}`,
    `  workers: ${yes(caps.workers)}`,
    `  storage: ${caps.storage}`,
    `error: ${e?.name || 'Error'}${e?.code ? ` [${e.code}]` : ''}: ${String(e?.message ?? error)}`,
    ...stack,
    'This report was made on this device and has not been sent anywhere.'
  ].join('\n');
}
