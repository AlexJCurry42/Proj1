// Project Planetarium — the type check's proof that modules implement their
// contracts (js/types/*.js). Read by the checker only: nothing imports this
// file, the browser never loads it, and it is not in the service worker's
// shell. Each assignment below fails `npm run typecheck` if the module's
// exports stop matching the contract.
//
// Factories and classes are proven where they are written (`@returns
// {Renderer}`, `@returns {Layer}` ...); this file covers the contracts a
// module fulfils with its exports as a whole.
//
// Not proven yet, because the modules are not in the type check: the mode
// switch (universe/mode.js: UniverseModeSwitch), the image rail
// (spectrum.js: Rail) and name resolution (search.js: NameResolver).
// docs/ARCHITECTURE.md, Type checking, lists what each still needs.

import * as clock from '../clock.js';
import * as cameraOwner from '../cameraowner.js';
import { fetchFromMirrors } from '../net.js';

/** @type {import('./controllers.js').AppClock} */
export const appClock = clock;
/** @type {import('./controllers.js').ViewOwnership} */
export const viewOwnership = cameraOwner;
/** @type {import('./providers.js').CatalogueFetch} */
export const catalogueFetch = fetchFromMirrors;
