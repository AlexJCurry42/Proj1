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
import math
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


def tier_intervals(u: np.ndarray, sizes_per_point: float,
                   max_fraction: float = 1.0) -> list[tuple[float, float]]:
    """Fraction intervals of the tiers, splitting any that would be too large.

    `sizes_per_point` is a conservative bytes-per-point estimate; the writer
    still checks every real file against MAX_FILE_BYTES.
    """
    edges = adapter.TIER_EDGES
    out = []
    for lo, hi in zip(edges[:-1], edges[1:]):
        if hi > max_fraction + 1e-12:
            break
        count = int(np.count_nonzero((u >= lo) & (u < hi)))
        parts = max(1, math.ceil(count * sizes_per_point / MAX_FILE_BYTES))
        cuts = np.linspace(lo, hi, parts + 1)
        out.extend((round(float(a), 6), round(float(b), 6)) for a, b in zip(cuts[:-1], cuts[1:]))
    return out


def write_tiers(points: Points, out_dir: Path, common_header: dict,
                bytes_per_point: float = 8.0, max_fraction: float = 1.0) -> list[dict]:
    """Write every tier file and return their manifest entries."""
    lattice = adapter.lattice_values(points.xyz, LATTICE_CENTER, LATTICE_STEP_MPC)
    entries = []
    intervals = tier_intervals(points.u, bytes_per_point, max_fraction)
    for tier, (lo, hi) in enumerate(intervals):
        sel = (points.u >= lo) & (points.u < hi)
        credit_ids = [SOURCES[s] for s in np.unique(points.src[sel])]
        name = f'{LAYER}_t{tier}.upc'
        header = dict(common_header)
        header.update({'layer': LAYER, 'tier': tier, 'fraction': [lo, hi],
                       'lattice': {'center': list(LATTICE_CENTER), 'step': LATTICE_STEP_MPC},
                       'credit_ids': credit_ids})
        written = adapter.write_point_file(out_dir / name, header, lattice[sel], points.cls[sel])
        if written['bytes'] > MAX_FILE_BYTES:
            raise ValueError(f'{name}: {written["bytes"]} bytes exceeds {MAX_FILE_BYTES}; '
                             f'raise bytes_per_point (now {bytes_per_point})')
        entries.append(adapter.manifest_entry(
            f'{LAYER}_t{tier}', name, written, LAYER, tier, (lo, hi), 'Mpc', 'SSB',
            common_header['license'], credit_ids))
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
