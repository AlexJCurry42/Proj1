"""What the builder writes: tiered point files, completeness.npz, manifest.

Point files (A3 to A6 with U3 to U5):
  * one lattice for the whole layer, chosen before tiering (centre at the
    origin, step LATTICE_STEP_MPC = 0.5 Mpc from A5), so every tier shares it;
  * tier k holds the points whose deterministic uniform u lies in
    [F_k, F_k+1) with F from the foundation's tier edges; a tier whose file
    would exceed MAX_FILE_BYTES is split by fraction into equal sub-intervals,
    and tiers are renumbered in fraction order (no part files, U5);
  * every file is Morton-ordered and decodable alone.

completeness.npz is the interchange with the simulated-fill builder; its
arrays and their meaning are listed in `write_completeness`.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from . import adapter, density
from .catalog import SOURCES

LAYER = 'web_real'
LATTICE_CENTER = (0.0, 0.0, 0.0)
LATTICE_STEP_MPC = 0.5
# GitHub warns above 50 MB per file and refuses 100 MB; stay clear of the warning.
MAX_FILE_BYTES = 48_000_000


@dataclass
class Points:
    """The final catalogue in the form the files need."""
    xyz: np.ndarray       # (N, 3) float64 Mpc, ICRS, SSB origin
    cls: np.ndarray       # (N,) uint16 attribute word (A4, U3)
    u: np.ndarray         # (N,) float64 deterministic uniform in [0, 1)
    src: np.ndarray       # (N,) uint8 source index (for credits per file)


# The tier boundaries of BOTH web layers, agreed with the fill builder (its
# note, 3-4 Dec 2026): the design's F = 0, .05, .10, .20, .40, 1.0 with the two
# tiers too large for one file split at FIXED fractions, [0.2, 0.4) at 0.3
# (the fill's ~81 MB tier) and [0.4, 1.0) at 0.7 (the real web's ~57 MB tier),
# so every fill boundary is a real-web boundary whatever the counts are. The
# writer still refuses any file above MAX_FILE_BYTES.
WEB_TIER_EDGES = (0.0, 0.05, 0.10, 0.20, 0.30, 0.40, 0.70, 1.00)


def tier_intervals(u: np.ndarray | None = None, sizes_per_point: float | None = None,
                   max_fraction: float = 1.0) -> list[tuple[float, float]]:
    """Fraction intervals of the tiers up to `max_fraction` (WEB_TIER_EDGES).

    `u` and `sizes_per_point` are no longer used (the split is fixed); they are
    accepted so older callers keep working.
    """
    if not all(e in WEB_TIER_EDGES for e in adapter.TIER_EDGES):
        raise ValueError(f'design tier edges {adapter.TIER_EDGES} are not all in {WEB_TIER_EDGES}')
    edges = WEB_TIER_EDGES
    return [(lo, hi) for lo, hi in zip(edges[:-1], edges[1:]) if hi <= max_fraction + 1e-12]


def write_tiers(points: Points, out_dir: Path, source: str, license_text: str,
                extra: dict, bytes_per_point: float = 8.0, max_fraction: float = 1.0) -> list[dict]:
    """Write every tier file; return {'path', 'tier', 'fraction', 'bytes', 'count', 'credit_ids'} each."""
    lattice = adapter.lattice(LATTICE_CENTER, LATTICE_STEP_MPC)
    entries = []
    intervals = tier_intervals(points.u, bytes_per_point, max_fraction)
    for tier, (lo, hi) in enumerate(intervals):
        sel = (points.u >= lo) & (points.u < hi)
        credit_ids = [SOURCES[s] for s in np.unique(points.src[sel])]
        name = f'{LAYER}_t{tier}.upc'
        written = adapter.write_point_file(
            out_dir / name, layer=LAYER, tier=tier, fraction=(lo, hi), lattice_obj=lattice,
            xyz=points.xyz[sel], cls=points.cls[sel], source=source, license_text=license_text,
            credit_ids=credit_ids, extra=extra)
        if written['bytes'] > MAX_FILE_BYTES:
            raise ValueError(f'{name}: {written["bytes"]} bytes exceeds {MAX_FILE_BYTES}; '
                             f'raise bytes_per_point (now {bytes_per_point})')
        entries.append({'path': name, 'tier': tier, 'fraction': [lo, hi], 'bytes': written['bytes'],
                        'sha256': written['sha256'], 'count': written['count'], 'credit_ids': credit_ids})
    return entries


def nr_table(coverage: density.Coverage) -> list[list[float]]:
    """meta.json `nr.web_real`: [r_lo, r_hi, n per Mpc^3 at f = 1] per shell."""
    e = coverage.edges
    return [[float(e[k]), float(e[k + 1]), float(coverage.n_target[k])]
            for k in range(len(coverage.n_target))]


COMPLETENESS_NOTES = {
    'completeness': 'coverage MODEL: expected density of the surveys (per-population angular '
                    'weight x radial profile) / n_target; smooth, 0 where no survey reaches, '
                    'clipped to [0, 1]; carries footprints and depth limits, not structure. '
                    'Use this to place the fill.',
    'observed_ratio': 'literal observed count / (n_target x cell volume), unsmoothed and '
                      'unclipped; DIAGNOSTICS ONLY, never use it to place the fill.',
    'n_target': 'target density per Mpc^3 at sampling fraction 1: median expected density '
                'over the best-covered pixels of the shell (n_exp >= 0.8 x its 99th percentile).',
    'kind_fractions': 'share of cls kinds 0 galaxy, 1 red, 2 blue, 3 quasar per shell among '
                      'real points where completeness > 0.8; rows sum to 1.',
    'positions': 'final catalogue positions: CMB frame (with the adopted low-velocity '
                 'flow model below the blend), after fingers-of-God compression.',
}


def write_completeness(path: Path, coverage: density.Coverage, cic: dict | None,
                       env_point_fractions: np.ndarray | None, meta: dict) -> dict:
    """Write completeness.npz (the interchange agreed with the fill builder).

    `cic` holds the counts-in-cells arrays from the shared `cic` module and
    `env_point_fractions` the per-shell environment shares from the shared
    `environment` module; while those modules are missing they are None and
    the corresponding arrays are written as NaN-filled placeholders of the
    agreed shapes, with `shared_modules_missing` saying so.
    """
    k_count = len(coverage.n_target)
    missing = []
    if env_point_fractions is None:
        env_point_fractions = np.full((k_count, 4), np.nan, dtype=np.float32)
        missing.append('environment')
    if cic is None:
        cic = {name: np.zeros(0) for name in ('cic_r_lo_mpc', 'cic_r_hi_mpc', 'cic_cell_mpc',
                                              'cic_sigma2', 'cic_mean_count')}
        cic['cic_n_cells'] = np.zeros(0, dtype=np.int64)
        cic['cic_fraction'] = np.float64(1.0)
        missing.append('cic')
    arrays = {
        'nside': np.int64(density.NSIDE), 'ordering': np.str_('RING'), 'frame': np.str_('ICRS'),
        'shell_edges_mpc': coverage.edges.astype(np.float64),
        'completeness': coverage.completeness.astype(np.float32),
        'observed_ratio': coverage.observed_ratio.astype(np.float32),
        'n_target': coverage.n_target.astype(np.float64),
        'kind_fractions': coverage.kind_fractions.astype(np.float32),
        'env_point_fractions': np.asarray(env_point_fractions, dtype=np.float32),
        'cic_r_lo_mpc': np.asarray(cic['cic_r_lo_mpc'], dtype=np.float64),
        'cic_r_hi_mpc': np.asarray(cic['cic_r_hi_mpc'], dtype=np.float64),
        'cic_cell_mpc': np.asarray(cic['cic_cell_mpc'], dtype=np.float64),
        'cic_sigma2': np.asarray(cic['cic_sigma2'], dtype=np.float64),
        'cic_n_cells': np.asarray(cic['cic_n_cells'], dtype=np.int64),
        'cic_mean_count': np.asarray(cic['cic_mean_count'], dtype=np.float64),
        'cic_fraction': np.float64(cic['cic_fraction']),
        'metadata': np.str_(json.dumps({**meta, 'notes': COMPLETENESS_NOTES,
                                        'shared_modules_missing': missing}, sort_keys=True)),
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, 'wb') as handle:
        np.savez_compressed(handle, **arrays)
    return {'path': str(path), 'bytes': path.stat().st_size, 'shells': k_count,
            'shared_modules_missing': missing}
