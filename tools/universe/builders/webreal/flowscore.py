"""Choose the nearby distance model by measurement (project manager, message 4).

The three models of corrections.py ('cmb' as the design wrote it, 'lg', and
the multi-attractor 'mould') are scored against galaxies whose distances do
not come from redshift:

  * the Local Volume layer's entries (tools/universe/curated/
    localvolume_exclusions.csv: LVDB distances from TRGB, Cepheids and the
    like) matched within 30" to a catalogue galaxy, which supplies the
    redshift; only entries beyond the 3 Mpc hand-over radius count;
  * the Virgo cluster at 16.5 Mpc (Mei et al. 2007; DATA-DESIGN.md 7.2): the
    median model distance of catalogue galaxies in Mould et al.'s own Virgo
    core (10 deg of M87, Local Group velocity -600 to 2,300 km/s).

Score: the median of |log10(d_model / d_measured)| over the matched galaxies
(robust to the odd wrong match), quoted as a percentage; the lowest is adopted. Every
row of the table is reported, so the residual error can be stated honestly.
"""

from __future__ import annotations

import numpy as np
from scipy.spatial import cKDTree

from . import corrections, handover, merge
from .catalog import Catalog

VIRGO = (187.706, 12.391, 16.5)
MAX_MATCH_KMS = 3000.0


def _stats(log_ratio: np.ndarray) -> dict:
    if not len(log_ratio):
        return {'n': 0}
    return {'n': int(len(log_ratio)),
            'median_bias_percent': round(float(100 * (10 ** np.median(log_ratio) - 1)), 1),
            'rms_percent': round(float(100 * (10 ** np.sqrt(np.mean(log_ratio ** 2)) - 1)), 1),
            'median_abs_percent': round(float(100 * (10 ** np.median(np.abs(log_ratio)) - 1)), 1)}


def score(cat: Catalog, unit: np.ndarray) -> dict:
    """The table of scores and the adopted model."""
    names, ra, dec = handover.read_exclusions()
    dist = np.array(handover.read_exclusion_distances())
    entry_unit = np.stack([np.cos(np.radians(dec)) * np.cos(np.radians(ra)),
                           np.cos(np.radians(dec)) * np.sin(np.radians(ra)),
                           np.sin(np.radians(dec))], axis=1)
    tree = cKDTree(unit)
    sep, idx = tree.query(entry_unit, distance_upper_bound=merge.chord(handover.MATCH_ARCSEC))
    ok = np.isfinite(sep) & (dist >= handover.HANDOVER_MPC)
    # A 30" match to a background galaxy is not the same object: keep matches with
    # cz < MAX_MATCH_KMS (run 47248924621 had rms > 1000% from such pairs).
    ok[ok] &= corrections.C_KMS * cat.z[idx[ok]] < MAX_MATCH_KMS
    galaxy, measured = idx[ok], dist[ok]
    v_lg = corrections.C_KMS * cat.z + corrections.lg_velocity_offset(unit)
    m87 = np.array([np.cos(np.radians(VIRGO[1])) * np.cos(np.radians(VIRGO[0])),
                    np.cos(np.radians(VIRGO[1])) * np.sin(np.radians(VIRGO[0])),
                    np.sin(np.radians(VIRGO[1]))])
    virgo_core = corrections.ATTRACTORS[0]
    in_virgo = ((unit @ m87 > np.cos(np.radians(virgo_core.core_deg)))
                & (v_lg > virgo_core.core_kms[0]) & (v_lg < virgo_core.core_kms[1]))
    table = {}
    for model in corrections.MODELS:
        d_lv = corrections.distances(cat.z[galaxy], unit[galaxy], model)
        good = d_lv > 0
        row = {'local_volume': _stats(np.log10(d_lv[good] / measured[good]))}
        d_virgo = corrections.distances(cat.z[in_virgo], unit[in_virgo], model)
        row['virgo'] = {'n': int(in_virgo.sum()),
                        'median_mpc': round(float(np.median(d_virgo)), 2) if in_virgo.any() else None,
                        'measured_mpc': VIRGO[2]}
        table[model] = row
    scored = {m: r['local_volume'].get('median_abs_percent', np.inf) for m, r in table.items()}
    adopted = min(scored, key=scored.get) if np.isfinite(min(scored.values())) else 'cmb'
    return {'adopted': adopted, 'table': table,
            'matched_examples': [names[i] for i in np.flatnonzero(ok)[:15]]}
