// Project Planetarium — local preferences. All persistence in the app flows
// through here: one namespace ('dsa-'), one JSON codec, one try/catch
// (private-mode Safari throws on any storage access).

/**
 * A stored preference, or `fallback` when there is none or storage is refused.
 * @param {string} key @param {any} [fallback] @returns {any}
 */
export function readPref(key, fallback) {
  try {
    const v = localStorage.getItem('dsa-' + key);
    return v == null ? fallback : JSON.parse(v);
  } catch (err) { return fallback; }
}

/** @param {string} key @param {unknown} value */
export function writePref(key, value) {
  try { localStorage.setItem('dsa-' + key, JSON.stringify(value)); } catch (err) { /* private mode */ }
}

/**
 * What the address asks of the "Map of the universe" development switch
 * (js/layersdock.js): `universe=1` or `universe=0`, in the query or typed at
 * the end of the #fragment that holds the view, after `#`, `?` or `&`.
 * @param {string} search location.search
 * @param {string} hash location.hash
 * @returns {'1'|'0'|null}
 */
export function universeAskedIn(search, hash) {
  const m = /[?&]universe=([01])(?=&|$)/.exec(search) || /[#?&]universe=([01])(?=&|$)/.exec(hash);
  return m ? /** @type {'1'|'0'} */ (m[1]) : null;
}
