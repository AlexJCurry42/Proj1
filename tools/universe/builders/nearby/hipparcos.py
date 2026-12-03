"""Hipparcos queries (HEASARC TAP).

Two HEASARC tables are read: ``hipnewcat``, the new reduction (van Leeuwen
2007, A&A 474, 653) for astrometry, and ``hipparcos``, the original catalogue
(ESA 1997, SP-1200) for what the new reduction does not carry (spectral
types, Johnson V).
"""

from __future__ import annotations

from tools.universe.builders.nearby import tap

# HEASARC answers TAP only in VOTable with BINARY serialisation (DATA-DESIGN 8).
HEASARC = tap.TapService("HEASARC", "https://heasarc.gsfc.nasa.gov/xamin/vo/tap", "votable", use_async=False)

NEW_REDUCTION_TABLE = "hipnewcat"
MAIN_TABLE = "hipparcos"
