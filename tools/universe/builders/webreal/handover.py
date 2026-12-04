"""Hand-over to the Local Volume layer (project manager's message 4).

A galaxy must never appear twice at two distances: once in localvolume.json
at its measured distance and once in the web at its redshift distance. The
agreed rule drops from the web
  * every object closer than HANDOVER_MPC (3 Mpc), and
  * every object within MATCH_ARCSEC (30") of an entry of the Local Volume
    layer whose redshift distance is below MATCH_MAX_MPC (30 Mpc; the agreed rule said
    "at any distance", which also dropped background galaxies behind nearby dwarfs).

The entries are read from tools/universe/curated/localvolume_exclusions.csv,
which the Local Volume builder writes from its own final output
(tools/universe/builders/localvolume.py --exclusions ...).
"""

from __future__ import annotations

import csv
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

from . import adapter, merge

HANDOVER_MPC = 3.0
MATCH_ARCSEC = 30.0
# Only web objects whose redshift distance is below this can be the same object as a
# Local Volume entry (the layer ends at 13 Mpc; peculiar velocities move a galaxy by a
# few Mpc): run 47248924621 matched 266 objects, among them background galaxies within
# 30" of Milky Way satellites such as Ursa Major II and Leo IV.
MATCH_MAX_MPC = 30.0
EXCLUSIONS_PATH = Path(__file__).resolve().parents[2] / 'curated' / 'localvolume_exclusions.csv'


def read_exclusions(path: Path = EXCLUSIONS_PATH) -> tuple[list[str], np.ndarray, np.ndarray]:
    """(names, ra, dec) of the Local Volume layer's entries."""
    lines = [line for line in path.read_text(encoding='utf-8').splitlines() if not line.startswith('#')]
    rows = list(csv.DictReader(lines))
    if not rows:
        raise ValueError(f'{path}: no entries')
    return ([r['name'] for r in rows], np.array([float(r['ra_deg']) for r in rows]),
            np.array([float(r['dec_deg']) for r in rows]))


def read_exclusion_distances(path: Path = EXCLUSIONS_PATH) -> list[float]:
    """Measured (redshift-independent) distances in Mpc, in the order of read_exclusions."""
    lines = [line for line in path.read_text(encoding='utf-8').splitlines() if not line.startswith('#')]
    return [float(r['dist_mpc']) for r in csv.DictReader(lines)]


def excluded(unit: np.ndarray, distance: np.ndarray, path: Path = EXCLUSIONS_PATH) -> tuple[np.ndarray, dict]:
    """Boolean mask of web objects that belong to the Local Volume layer, and a report."""
    near = distance < HANDOVER_MPC
    names, ra, dec = read_exclusions(path)
    tree = cKDTree(adapter.unit_vectors(ra, dec))
    hits = tree.query_ball_point(unit, merge.chord(MATCH_ARCSEC), return_length=True) > 0
    hits &= distance < MATCH_MAX_MPC     # a background galaxy behind a nearby dwarf stays
    matched_names = []
    if hits.any():
        # Which entries took a web object (for the report), from the entries' side.
        web = cKDTree(unit[hits])
        took = web.query_ball_point(adapter.unit_vectors(ra, dec), merge.chord(MATCH_ARCSEC),
                                    return_length=True) > 0
        matched_names = [n for n, t in zip(names, took) if t]
    drop = near | hits
    report = {'closer_than_mpc': HANDOVER_MPC, 'dropped_near': int(near.sum()),
              'dropped_matched': int((hits & ~near).sum()), 'entries': len(names),
              'entries_matched': len(matched_names), 'examples': matched_names[:25]}
    return drop, report
