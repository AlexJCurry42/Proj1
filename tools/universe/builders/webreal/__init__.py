"""Builder of the real galaxy web (`web_real_t*.upc`) for the Map of the universe.

Entry point: tools/universe/builders/web_real.py. Specification:
docs/universe/DATA-DESIGN.md sections 2.6, 2.7, 3.4 (steps 3 and 4), 4.1,
A4 to A6, with the contract updates U3 to U5.

Module map (one responsibility each):

  net            HTTP access: polite client, retries, ranged streaming, file cache
  fitsstream     column-wise streaming of a remote FITS binary table
  votable        the BINARY-serialised VOTable that HEASARC's TAP service returns
  catalog        the common in-memory catalogue every source is reduced to
  src_desi       DESI DR1 (file-server stream, or Data Lab TAP)
  src_sdss       SDSS DR17 specObj (main, BOSS, eBOSS)
  src_sixdf      6dF Galaxy Survey DR3
  src_twomrs     2MASS Redshift Survey v2.4
  src_milliquas  Milliquas v8
  src_lvdb       Local Volume Database positions (hand-over to the Local Volume layer)
  merge          duplicate removal within and across surveys
  corrections    CMB-frame redshift, comoving position, Local Volume hand-over
  fog            friends-of-friends groups and fingers-of-God compression
  density        survey-coverage model: completeness, target density, kind mix
  environment    void / wall / filament / node tags from the density Hessian
  outputs        tiered point files, completeness.npz, manifest and credit records
  validate       the checks that must pass before anything is written
  diagnostic     the slab image that shows whether tagged filaments look like filaments
  adapter        the ONLY module that touches the shared foundation (tools/universe)
"""
