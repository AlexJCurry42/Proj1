"""The survey coverage model: expected density, completeness, target density.

`completeness` in completeness.npz is a smooth MODEL of where and how deep the
surveys looked (approved by the project manager in place of the literal
observed-to-target ratio, which would put simulated galaxies into real,
measured voids and into shot-noise holes):

  1. The merged catalogue is split into populations p = (survey, kind): each
     has one footprint and one radial selection.
  2. Angular weight w_p(pixel): the population's counts projected through its
     whole depth on HEALPix NSIDE 64, smoothed with a Gaussian of FWHM
     `smoothing_fwhm_deg` (at least 1 degree; wider for sparse populations so
     the map is not shot noise), divided by the population's interior level
     and capped at 1. It carries the footprint, never the structure inside it
     (structure averages out over the full depth).
  3. Radial profile n_p(shell): the population's count in the shell divided by
     its effective volume (shell volume times the mean of w_p over the sky).
  4. Expected density n_exp(pixel, shell) = sum_p w_p * n_p.
  5. Target density n_target(shell): the density of the best-covered sky, the
     median of n_exp over pixels where n_exp is at least BEST_FRACTION of the
     shell's 99th-percentile level (DATA-DESIGN.md 3.4 step 3 reads "median
     over pixels with completeness > 0.8"; this is the same statement without
     the circular reference to completeness).
  6. completeness = n_exp / n_target, clipped to [0, 1] (values above 1 only
     occur where surveys overlap a little above the best-covered median; they
     are clipped, as stated in the file's metadata).

The literal ratio (counts / (n_target * cell volume)) is shipped as
`observed_ratio` for diagnostics only.
"""

from __future__ import annotations

from dataclasses import dataclass

import healpy as hp
import numpy as np

NSIDE = 64
NPIX = 12 * NSIDE * NSIDE
# 1 deg (about one NSIDE 64 pixel): with 2 deg the dense DESI and SDSS maps leaked
# into partly covered pixels, so real counts there were 8-17% below the model and
# 18% above it in the best-covered sky (run 47252271400, coverage summary).
MIN_FWHM_DEG = 1.0
# A population's smoothing beam must hold at least this many objects on
# average, so its angular map's Poisson noise is at most 1/sqrt(100) = 10%
# before saturation (and much less after the cap at the interior level).
BEAM_COUNTS = 100.0
BEAM_SOLID_ANGLE_PER_FWHM2 = np.pi / (4 * np.log(2))   # Gaussian beam: 1.133 FWHM^2
INTERIOR_LEVEL = 0.8       # w = 1 from 80% of the population's median interior level
BEST_FRACTION = 0.8
SKY_DEG2 = 4 * np.pi * (180 / np.pi) ** 2


def shell_edges(max_distance_mpc: float) -> np.ndarray:
    """25 Mpc shells to 500 Mpc, 50 Mpc to 2,000 Mpc, then 100 Mpc to the data's end
    (DATA-DESIGN.md 3.4 step 4: 25-100 Mpc shells; finer where the web is resolved)."""
    edges = list(np.arange(0.0, 500.0, 25.0)) + list(np.arange(500.0, 2000.0, 50.0))
    last = max(2000.0, np.ceil(max_distance_mpc / 100.0) * 100.0)
    edges += list(np.arange(2000.0, last + 1.0, 100.0))
    return np.asarray(edges, dtype=np.float64)


def shell_volumes(edges: np.ndarray) -> np.ndarray:
    return 4.0 / 3.0 * np.pi * np.diff(edges ** 3)


@dataclass
class Coverage:
    edges: np.ndarray            # (K+1,) Mpc
    n_exp: np.ndarray            # (K, NPIX) expected density per Mpc^3 at f = 1
    n_target: np.ndarray         # (K,)
    completeness: np.ndarray     # (K, NPIX) float32, clipped to [0, 1]
    observed_ratio: np.ndarray   # (K, NPIX) float32, literal ratio, diagnostics only
    kind_fractions: np.ndarray   # (K, 4) float32
    populations: list[dict]      # per population: survey, kind, count, fwhm_deg

    def at(self, pix: np.ndarray, shell: np.ndarray, field: str = 'n_exp') -> np.ndarray:
        values = getattr(self, field)
        inside = (shell >= 0) & (shell < len(self.n_target))
        out = np.zeros(len(pix), dtype=np.float64)
        out[inside] = values[shell[inside], pix[inside]]
        return out


def pixels(unit: np.ndarray) -> np.ndarray:
    return hp.vec2pix(NSIDE, unit[:, 0], unit[:, 1], unit[:, 2])


def shells(distance: np.ndarray, edges: np.ndarray) -> np.ndarray:
    """Shell index per point (-1 or K outside the edges)."""
    return np.searchsorted(edges, distance, side='right') - 1


def smoothing_fwhm_deg(count: int, area_deg2: float) -> float:
    """Gaussian FWHM so that a beam holds BEAM_COUNTS objects, at least MIN_FWHM_DEG."""
    per_deg2 = count / max(area_deg2, 1e-9)
    needed = np.sqrt(BEAM_COUNTS / (BEAM_SOLID_ANGLE_PER_FWHM2 * max(per_deg2, 1e-12)))
    return float(max(MIN_FWHM_DEG, needed))


def angular_weight(pix: np.ndarray) -> tuple[np.ndarray, float]:
    """(w_p per pixel in [0, 1], FWHM used) for one population's pixels."""
    counts = np.bincount(pix, minlength=NPIX).astype(np.float64)
    occupied_deg2 = np.count_nonzero(counts) * SKY_DEG2 / NPIX
    fwhm = smoothing_fwhm_deg(len(pix), occupied_deg2)
    smooth = hp.smoothing(counts, fwhm=np.radians(fwhm), iter=1, use_pixel_weights=False)
    smooth = np.maximum(smooth, 0.0)
    high = smooth >= 0.5 * np.percentile(smooth, 99)
    level = INTERIOR_LEVEL * np.median(smooth[high]) if high.any() else 1.0
    weight = np.clip(smooth / level, 0.0, 1.0)
    # Remove the smoothing's far ringing: below 2% the "coverage" is numerical.
    weight[weight < 0.02] = 0.0
    return weight, fwhm


def build(unit: np.ndarray, distance: np.ndarray, population: np.ndarray, kind: np.ndarray,
          edges: np.ndarray, population_names: dict[int, tuple[str, str]]) -> Coverage:
    """The coverage model of a catalogue (positions as unit vectors and distances)."""
    pix = pixels(unit)
    shell = shells(distance, edges)
    k_count = len(edges) - 1
    inside = (shell >= 0) & (shell < k_count)
    vol_pix = shell_volumes(edges) / NPIX
    n_exp = np.zeros((k_count, NPIX), dtype=np.float64)
    pops = []
    for p in np.unique(population[inside]):
        sel = inside & (population == p)
        weight, fwhm = angular_weight(pix[sel])
        per_shell = np.bincount(shell[sel], minlength=k_count).astype(np.float64)
        # Effective volume of each shell for this population: shell volume times
        # the sky it covers (sum of weights over pixels).
        n_p = per_shell / (vol_pix * max(weight.sum(), 1e-12))
        n_exp += n_p[:, None] * weight[None, :]
        survey, kind_name = population_names[int(p)]
        pops.append({'survey': survey, 'kind': kind_name, 'count': int(sel.sum()),
                     'fwhm_deg': round(fwhm, 2), 'sky_fraction': round(float(weight.mean()), 4)})
    level = np.percentile(n_exp, 99, axis=1)
    n_target = np.zeros(k_count)
    for k in range(k_count):
        best = n_exp[k] >= BEST_FRACTION * level[k]
        n_target[k] = np.median(n_exp[k, best]) if level[k] > 0 else 0.0
    safe = np.where(n_target > 0, n_target, np.inf)
    completeness = np.clip(n_exp / safe[:, None], 0.0, 1.0).astype(np.float32)
    counts = np.zeros((k_count, NPIX), dtype=np.float64)
    np.add.at(counts, (shell[inside], pix[inside]), 1.0)
    observed = (counts / (safe[:, None] * vol_pix[:, None])).astype(np.float32)
    kinds = _kind_fractions(shell[inside], kind[inside], completeness[shell[inside], pix[inside]], k_count)
    return Coverage(edges, n_exp, n_target, completeness, observed, kinds, pops)


def _kind_fractions(shell: np.ndarray, kind: np.ndarray, completeness: np.ndarray,
                    k_count: int) -> np.ndarray:
    """Share of cls kinds 0-3 per shell among points in well-covered sky (C > 0.8).

    Shells with no such point take the nearest shell's mix, so every row sums
    to 1 as the interchange requires.
    """
    good = completeness > 0.8
    table = np.zeros((k_count, 4), dtype=np.float64)
    np.add.at(table, (shell[good], np.minimum(kind[good], 3)), 1.0)
    totals = table.sum(axis=1)
    filled = np.flatnonzero(totals > 0)
    if not len(filled):
        raise ValueError('no well-covered points: cannot compute kind fractions')
    for k in np.flatnonzero(totals == 0):
        table[k] = table[filled[np.argmin(np.abs(filled - k))]]
    return (table / table.sum(axis=1, keepdims=True)).astype(np.float32)
