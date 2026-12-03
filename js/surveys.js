// Project Planetarium — the imagery surveys on the spectrum rail, and WHERE
// they are actually served from.
//
// Why explicit URLs: the rail used to hand the engine registry IDs
// ("P/2MASS/color") and let it resolve them. The engine only ever resolves to
// CDS's own hosts, and in November 2026 every survey path on
// alasky.cds.unistra.fr started returning 404 (alaskybis stopped answering at
// all). The registry still LISTS those paths, so nothing looked wrong — the
// sky was simply black. The same surveys are mirrored at NASA/IPAC (IRSA),
// ESA, CSIRO (CASDA), STScI (MAST) and China-VO, so each entry names its
// mirrors explicitly, best first, and the engine is pointed straight at them.
//
// CDS's own host (alasky.cds.unistra.fr) is serving again, and is listed as
// the LAST resort for the bands it carries: it has been the least reliable
// host in this table, so it is never a band's first choice — except for a
// band CDS alone serves, which says so with `cdsOnly: true` (the unit suite
// enforces exactly that).
//
// Every URL below was verified from CI the way a browser uses it: an Origin
// header, a 200 on `properties` AND on a real tile, and
// `Access-Control-Allow-Origin: *` on both — WebGL cannot texture from a tile
// served without CORS, so "answers curl" is not enough. tests/health-check.mjs
// re-checks this table daily against the same bar.
//
// `coverage: 'partial'` marks a band that only covers part of the sky. Where
// it has no data its tiles do not exist and the engine paints black, so the
// sky never OPENS on one unless a shared link names it, and one is never the
// base layer (js/bootband.js); and a load that succeeds but shows nothing at
// the current spot is not treated as a failed server (js/skylayers.js).
//
// `id` is the app's stable key (permalinks, saved preferences, tours). It is
// NOT used to load anything any more.
//
// Kept DOM-free so the unit suite and the Node health check can import it.

/**
 * One imagery band of the rail.
 * @typedef {Object} Survey
 * @property {string} id          stable key (permalinks, preferences, tours)
 * @property {string} name
 * @property {string} band        the rail's description line
 * @property {number} minFov      degrees: the engine's zoom limit for it
 * @property {'partial'} [coverage]  absent: the whole sky
 * @property {string[]} urls      HiPS bases, best mirror first
 * @property {string} [registry]  the family's ID in the public HiPS registry
 * @property {boolean} [cdsOnly]  CDS is its only host
 * @property {boolean} [gaps]     may serve transparent tiles: keep the base under it
 */

/** @type {Survey[]} */
export const SURVEYS = [
  { id: 'P/SDSS9/color', name: 'SDSS9', band: 'Optical — Sloan digital survey', minFov: 0.05, coverage: 'partial',
    urls: ['https://irsa.ipac.caltech.edu/data/hips/CDS/SDSS/DR9/color',
      'https://skies.esac.esa.int/SDSS9Color'] },
  // The key is the historical z-zg-g composite, which no host serves any more.
  // MAST serves the i-r-g composite of the same Pan-STARRS DR1 data, which is
  // what loads; the key stays so tours and old links keep landing here.
  { id: 'P/PanSTARRS/DR1/color-z-zg-g', name: 'Pan-STARRS', band: 'Optical — deep CCD survey', minFov: 0.03, coverage: 'partial',
    urls: ['https://stpubdata.s3.us-east-1.amazonaws.com/mast/skybackgrounds/PanSTARRS'] },
  // DESI Legacy Surveys: removed in November 2026 when CDS went down, restored
  // when CDS came back. CDS is the only host anywhere that serves it, so this
  // band depends on CDS alone (DR10 first, the DR11 map as its fallback). It
  // covers roughly half the sky — not the galactic centre or the far south.
  { id: 'P/DESI-Legacy-Surveys/DR10/color', name: 'DESI LS', band: 'Optical — deepest wide imaging (grz)', minFov: 0.03,
    coverage: 'partial', cdsOnly: true,
    urls: ['https://alasky.cds.unistra.fr/DESI-legacy-surveys/DR10/CDS_P_DESI-Legacy-Surveys_DR10_color',
      'https://alasky.cds.unistra.fr/DESI-legacy-surveys/DR11/CDS_P_DESI-Legacy-Surveys_DR11_color'] },
  { id: 'P/DSS2/color', name: 'DSS2', band: 'Optical — the classic all-sky view', minFov: 0.1,
    urls: ['https://irsa.ipac.caltech.edu/data/hips/CDS/DSS2/color',
      'https://casda.csiro.au/hips/DSS2/color',
      'https://skies.esac.esa.int/DSSColor',
      'https://stpubdata.s3.us-east-1.amazonaws.com/mast/skybackgrounds/DSSColor',
      'https://alasky.cds.unistra.fr/DSS/DSSColor'] },
  // Gaia is not a camera survey: the spacecraft measured each star one by one,
  // and ESA paints this map by summing the measured light of the billions of
  // stars per pixel (red, green, blue = Gaia's RP, G, BP bands). It has none
  // of DSS2's plate seams or burnt-out star cores.
  //
  // First choice is the Gaia DR4 map (data release of 2 December 2026, 66
  // months of observations, twice the tile depth of DR3). ESA serves it, but
  // had not yet listed it in any HiPS registry when this was added — it was
  // found by probing (tools/probe-hips.mjs). The DR3 map is the fallback.
  // `id` is release-neutral so saved positions and links survive the next
  // release. `registry` is the family's ID in the public HiPS registry, for
  // the health check; it names DR3 until DR4 is registered.
  { id: 'P/Gaia/color', name: 'Gaia', band: 'Optical — every star Gaia measured, one by one', minFov: 0.25,
    registry: 'P/GAIA/DR3-RGB',
    urls: ['https://skies.esac.esa.int/Gaia/dr4/RGB',
      'https://skies.esac.esa.int/Gaia/dr3/RGB'] },
  { id: 'P/2MASS/color', name: '2MASS', band: 'Near-infrared — through the dust', minFov: 0.14,
    urls: ['https://irsa.ipac.caltech.edu/data/hips/CDS/2MASS/Color',
      'https://alasky.cds.unistra.fr/2MASS/Color'] },
  // SPHEREx (NASA/JPL-Caltech/IPAC; HiPS by CDS): NASA's all-sky spectral
  // survey, first released in 2026. This is CDS's colour mosaic of the QUICK
  // release (registry ID P/SPHEREx/QR2/color; PNG tiles, order 7), which has
  // a small patch of unfinished blocks at the galactic centre — swap it for
  // the full data release once that is served as a colour HiPS. (IRSA serves
  // only a spectral cube, spherex_allsky_cube, which is not a colour layer.)
  // Heavy tiles: about 1 MB each at low orders. CDS is its only
  // browser-usable host. `gaps: true`: those unfinished blocks may be
  // transparent PNG, so the all-sky base stays under this band rather than
  // being retired once it has painted (js/skylayers.js, consolidate) — a
  // hole must show the band below, never black.
  { id: 'P/SPHEREx/color', name: 'SPHEREx', band: 'Near-infrared — NASA\'s new all-sky spectral survey', minFov: 0.4,
    registry: 'P/SPHEREx/QR2/color', cdsOnly: true, gaps: true,
    urls: ['https://alasky.cds.unistra.fr/SPHEREx/color'] },
  // unWISE (IPAC/NASA; reprocessing by D. Lang, A. Meisner and D. Schlegel):
  // ten years of WISE/NEOWISE coadded (2022), sharper and deeper than
  // AllWISE. JPEG tiles, order 8. CDS is its only host.
  { id: 'P/unWISE/color-W2-W1W2-W1', name: 'unWISE', band: 'Infrared — ten years of WISE, sharper and deeper', minFov: 0.2,
    cdsOnly: true,
    urls: ['https://alasky.cds.unistra.fr/unWISE/color-W2-W1W2-W1'] },
  { id: 'P/allWISE/color', name: 'AllWISE', band: 'Mid-infrared — warm dust & AGN glow', minFov: 0.2,
    urls: ['https://irsa.ipac.caltech.edu/data/hips/CDS/AllWISE/RGB-W4-W2-W1',
      'https://skies.esac.esa.int/AllWISEColor',
      'https://hips.china-vo.org/m/CDS_P_allWISE_color'] }
];
// Removed in December 2026, when the rail became visible light to infrared:
// Fermi gamma-ray (P/Fermi/color) and NVSS radio (P/NVSS). A saved
// preference or a link naming either opens on the default band
// (js/bootband.js).

/** The band the sky opens on by default, and falls back to. */
export const DEFAULT_SURVEY_ID = 'P/2MASS/color';

/** The boot watchdog's rescue bands, in order (js/app.js). Each must cover
 *  the whole sky and must not depend on CDS alone (tests/unit.mjs). */
export const RESCUE_IDS = ['P/DSS2/color', 'P/2MASS/color', 'P/allWISE/color'];

/** @param {string} id */
export const surveyIndex = (id) => SURVEYS.findIndex((s) => s.id === id);

/** True for a band that covers the whole sky, so it can safely be the base. */
/** @param {Survey | null | undefined} s */
export const isAllSky = (s) => !!s && s.coverage !== 'partial';

/** The URL the engine should load for a survey: its best mirror. */
/** @param {string} id @param {number} [mirror] @returns {string | null} */
export const surveyUrl = (id, mirror = 0) => {
  const s = SURVEYS[surveyIndex(id)];
  return s ? s.urls[Math.min(mirror, s.urls.length - 1)] : null;
};
