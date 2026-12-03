"""Shared code of the stars, Milky Way and Local Volume builders (universe map v119).

Builders (each runnable with ``--sample`` or as a full build):
  tools/universe/builders/stars.py        stars_near_t0.upc, stars_near_t1.upc, stars_named.json
  tools/universe/builders/milkyway.py     milkyway_model.upc (+ diagnostic images)
  tools/universe/builders/localvolume.py  localvolume.json

Modules here, one responsibility each:
  adapter      the ONLY place that touches the shared foundation (file formats,
               frames, constants, manifest entries)
  net          polite HTTP: retries, on-disk cache, checksums
  tap          TAP (ADQL) queries and their CSV / VOTable results
  gaia         the Gaia DR3 queries and their two services (IRSA, ESA)
  hipparcos    the Hipparcos queries (HEASARC)
  starmath     parallax to position, magnitudes, colour transforms, bins
  crossmatch   sky matching between catalogues
  starmerge    Gaia + Hipparcos into one star list; tier split
  named_stars  the curated named-star list and its matching to catalogue rows
  mwparams     published Milky Way structure parameters, each with its citation
  mwmodel      the deterministic particle sampler built from mwparams
  mwdiag       face-on / edge-on diagnostic images of the model
  lvdb         Local Volume Database rows to localvolume.json items
  png          a dependency-free PNG writer for the diagnostics
  report       the run summary and the validation gate every builder shares

Unit tests (no network), from the repository root:
  python -m pytest tools/universe/builders/tests -q
"""
