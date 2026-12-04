"""Builder of the real galaxy web (`web_real_t*.upc`) for the Map of the universe.

Entry point: tools/universe/builders/web_real.py. Specification:
docs/universe/DATA-DESIGN.md sections 2.6, 2.7, 3.4 (steps 3 and 4), 4.1,
A4 to A6, with the contract updates U3 to U5.

Module map (one responsibility each):

  net          HTTP access: polite client, retries, ranged streaming, file cache
  fitsstream   column-wise streaming of a remote FITS binary table
  tap          TAP queries (Data Lab CSV, HEASARC binary VOTable)
  catalog      the common in-memory catalogue every source is reduced to
  src_desi     DESI DR1 (Data Lab TAP by default; file-server stream)
  src_sdss     SDSS DR17 specObj (main, BOSS, eBOSS)
  src_6dfgs    6dFGS DR3 (HEASARC)
  src_2mrs     2MRS v2.4 (tarball, sha256 pinned)
  src_milliquas  Milliquas v8 (HEASARC)
  cache        read each survey once: reduced rows cached by URL validators + code
  handover     Local Volume hand-over
  flowscore    distance models scored against measured distances
  envtags      environment tags through the shared classifier
  clustering   counts-in-cells arrays through the shared module
  diagnostics  slab and coverage images, coverage summary
  merge        duplicate removal across surveys
  corrections  CMB-frame redshift, comoving distance and the LG and Mould et al.
               2000 flow models (constants verified against the paper)
  fog          friends-of-friends groups and fingers-of-God compression
  density      survey-coverage model: completeness, target density, kind mix
  outputs      tiered point files, completeness.npz, manifest entries
  validate     the checks that must pass before anything is written
  pipeline     the build, stage by stage
  probe        `--probe`: what each source serves
  adapter      the ONLY module that touches the shared foundation (tools/universe)

The build merges all five surveys, compresses fingers of God, classifies
environments with the shared module, writes every tier at the edges agreed
with the fill (outputs.WEB_TIER_EDGES) and completeness.npz.

Tests: python -m pytest tools/universe/builders/webreal/tests
"""
