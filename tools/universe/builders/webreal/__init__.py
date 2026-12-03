"""Builder of the real galaxy web (`web_real_t*.upc`) for the Map of the universe.

Entry point: tools/universe/builders/web_real.py. Specification:
docs/universe/DATA-DESIGN.md sections 2.6, 2.7, 3.4 (steps 3 and 4), 4.1,
A4 to A6, with the contract updates U3 to U5.

Module map (one responsibility each):

  net          HTTP access: polite client, retries, ranged streaming, file cache
  fitsstream   column-wise streaming of a remote FITS binary table
  tap          TAP queries (Data Lab CSV, HEASARC binary VOTable)
  catalog      the common in-memory catalogue every source is reduced to
  src_desi     DESI DR1 (file-server stream)
  src_sdss     SDSS DR17 specObj (main, BOSS, eBOSS)
  merge        duplicate removal across surveys
  corrections  CMB-frame redshift and comoving distance (plus the flow models
               still awaiting verification)
  fog          friends-of-friends groups and fingers-of-God compression
  density      survey-coverage model: completeness, target density, kind mix
  outputs      tiered point files, completeness.npz, manifest entries
  validate     the checks that must pass before anything is written
  pipeline     the build, stage by stage
  probe        `--probe`: what each source serves
  adapter      the ONLY module that touches the shared foundation (tools/universe)

The demo build (pipeline) uses DESI and SDSS only; fog, density and
completeness.npz are implemented and unit-tested but not yet wired in (see the
running note's "Deferred" list).

Tests: python -m pytest tools/universe/builders/webreal/tests
"""
