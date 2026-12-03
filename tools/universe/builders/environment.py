"""Cosmic-web environment of each galaxy: void, wall, filament or node.

One implementation of DATA-DESIGN.md 4.1 for both web builders, so that the
measured catalogue and the simulated fill are tagged by the same method and
the seam between them does not show as a change of shading.

Method (the readings of 4.1 agreed for v119):

1. Galaxies are deposited on a grid by cloud-in-cell and divided by the
   EXPECTED density of the catalogue (target density times completeness), so
   that survey thinning does not read as a void. Cells where nothing is
   expected (outside every survey) are set to the mean, contrast 0: left empty
   they would turn every footprint edge into a wall.
2. The contrast is smoothed with a Gaussian of radius
   R_s = max(2 Mpc, 1.5 x mean separation), where the mean separation of
   shell k is n_target[k]**(-1/3) (the catalogue at sampling fraction 1).
3. The matrix M = -R_s**2 x Hessian(smoothed contrast) is evaluated at the grid
   cell nearest each galaxy (Hessian of the density as in Aragon-Calvo et al.
   2007, A&A 474, 315). The sign is flipped because a density peak has three
   NEGATIVE Hessian eigenvalues; R_s**2 makes the matrix dimensionless.
4. The number of eigenvalues of M above a threshold is the class: 0 void,
   1 wall, 2 filament, 3 node (eigenvalue counting as in Hahn et al. 2007,
   MNRAS 375, 489).
5. One threshold cannot match four volume fractions, so it is set per shell to
   make the VOID VOLUME fraction 0.50: the median over the shell's usable
   cells of the largest eigenvalue. Wall, filament and node fractions follow.
6. A shell is classified only if its mean separation is below 12 Mpc. Galaxies
   elsewhere, and galaxies too close to unsurveyed sky, are left unclassified
   (``cls`` bit 7 clear, contract update U3): never "void".

R_s differs from shell to shell, so shells are grouped into bands that share a
grid with cells of at most R_s / 2, and each shell is smoothed with its own R_s.

Pure numpy/scipy; no I/O. Positions are Mpc with the observer at the origin.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import scipy.fft

VOID, WALL, FILAMENT, NODE = 0, 1, 2, 3
CLASS_NAMES = ("void", "wall", "filament", "node")

# Where the result goes in the 16-bit ``cls`` word (DATA-DESIGN.md A4 and
# contract update U3): bits 3-4 environment, bit 7 "environment classified".
CLS_ENV_SHIFT = 3
CLS_CLASSIFIED_BIT = 1 << 7


def cls_environment_bits(code, classified):
    """The ``cls`` bits for these tags: environment in bits 3-4 and bit 7 set
    where classified; all zero for unclassified points (never "void")."""
    code = np.asarray(code, dtype=np.uint16)
    classified = np.asarray(classified, dtype=bool)
    if np.any(code > NODE):
        raise ValueError("environment code above 3")
    return np.where(classified, (code << CLS_ENV_SHIFT) | CLS_CLASSIFIED_BIT, 0).astype(np.uint16)


@dataclass(frozen=True)
class EnvironmentParams:
    """Numbers of the method. The defaults are the agreed v119 values."""

    void_volume_fraction: float = 0.50      # step 5
    min_smoothing_mpc: float = 2.0          # step 2, DATA-DESIGN.md 4.1
    smoothing_per_separation: float = 1.5   # step 2, DATA-DESIGN.md 4.1
    max_separation_mpc: float = 12.0        # step 6, DATA-DESIGN.md 4.1
    cell_per_smoothing: float = 0.5         # grid cell <= this x R_s
    # Empty margin, in units of R_s, between the outermost classified shell and
    # the faces of the periodic FFT box, so nothing wraps round into it.
    pad_smoothings: float = 4.0
    # Largest grid side a band may use. 512 (not 384): with the real target
    # densities, a shell near 1,100 Mpc (R_s 12.4 Mpc) alone needs 400^3.
    max_grid: int = 512
    # A cell is "unsurveyed" (contrast forced to 0) when its expected density is
    # below this fraction of the shell's target density.
    min_expected_ratio: float = 0.05
    # A cell or galaxy is usable only where the Gaussian-smoothed (radius R_s)
    # fraction of surveyed cells around it is at least this: 0.95 is about
    # 1.6 R_s inside a straight survey edge, where the edge no longer bends the
    # Hessian.
    min_coverage: float = 0.95
    # Fewest usable cells from which a shell's threshold may be estimated.
    min_threshold_cells: int = 500


@dataclass
class EnvironmentResult:
    """Tags per galaxy and the per-shell record of how they were made."""

    code: np.ndarray               # uint8 [N]: 0 void, 1 wall, 2 filament, 3 node (0 where not classified)
    classified: np.ndarray         # bool [N]: False means "not classified"
    # float32 [N]: fraction of the Gaussian (R_s) neighbourhood of the point's
    # grid cell that is surveyed, i.e. not forced to contrast 0 for lack of
    # expected density; 1 deep inside coverage, 0 in unsurveyed sky, NaN for
    # points outside classified shells. Points below params.min_coverage are
    # left unclassified; a caller may apply a stricter cut.
    coverage: np.ndarray
    shell_classified: np.ndarray   # bool [K]
    smoothing_mpc: np.ndarray      # float64 [K]: R_s
    threshold: np.ndarray          # float64 [K]: eigenvalue threshold (NaN where not classified)
    volume_fractions: np.ndarray   # float64 [K, 4]: by usable cell
    point_fractions: np.ndarray    # float64 [K, 4]: by classified galaxy
    n_cells: np.ndarray            # int64 [K]: usable cells behind the threshold
    bands: list = field(default_factory=list)   # (first shell, last shell, grid side, cell Mpc)


def mean_separation(n_target):
    """Mean galaxy separation n**(-1/3) in Mpc; infinite where the density is 0."""
    n = np.asarray(n_target, dtype=np.float64)
    with np.errstate(divide="ignore"):
        return np.where(n > 0, n ** (-1.0 / 3.0), np.inf)


def smoothing_radius(n_target, params=EnvironmentParams()):
    """R_s per shell (step 2)."""
    return np.maximum(params.min_smoothing_mpc,
                      params.smoothing_per_separation * mean_separation(n_target))


def classifiable_shells(n_target, params=EnvironmentParams()):
    """Which shells are dense enough to classify (step 6)."""
    return mean_separation(n_target) < params.max_separation_mpc


def symmetric_eigenvalues(m11, m22, m33, m12, m13, m23):
    """Eigenvalues of many symmetric 3x3 matrices, largest first.

    Closed form (trigonometric solution of the characteristic cubic, Smith
    1961, Commun. ACM 4, 168): two orders of magnitude faster than a LAPACK
    call per matrix, which matters for tens of millions of grid cells.
    """
    m11, m22, m33, m12, m13, m23 = (np.asarray(a, dtype=np.float64)
                                    for a in (m11, m22, m33, m12, m13, m23))
    q = (m11 + m22 + m33) / 3.0
    off = m12 * m12 + m13 * m13 + m23 * m23
    d1, d2, d3 = m11 - q, m22 - q, m33 - q
    p = np.sqrt((d1 * d1 + d2 * d2 + d3 * d3 + 2.0 * off) / 6.0)
    safe_p = np.where(p > 0, p, 1.0)
    det = (d1 * (d2 * d3 - m23 * m23) - m12 * (m12 * d3 - m23 * m13)
           + m13 * (m12 * m23 - d2 * m13))
    phi = np.arccos(np.clip(det / (2.0 * safe_p**3), -1.0, 1.0)) / 3.0
    largest = q + 2.0 * p * np.cos(phi)
    smallest = q + 2.0 * p * np.cos(phi + 2.0 * np.pi / 3.0)
    middle = 3.0 * q - largest - smallest
    return largest, middle, smallest


def count_above(eigenvalues, threshold):
    """Environment code: how many of the eigenvalues exceed the threshold."""
    return sum((e > threshold).astype(np.uint8) for e in eigenvalues)


def hessian_eigenvalues(contrast, cell, smoothing_mpc, cells, workers=-1):
    """Eigenvalues, largest first, of M = -R_s^2 x Hessian of the contrast
    smoothed with a Gaussian of radius R_s, at chosen cells (steps 2-3).

    contrast       (n, n, n) density contrast on a periodic grid.
    cell           grid cell in Mpc.
    smoothing_mpc  R_s in Mpc.
    cells          flat (C-order) indices of the cells to evaluate.

    Returns three arrays (largest, middle, smallest). This is the step
    ``classify_environment`` applies per shell; it is public so that the
    geometry can be checked on noiseless fields and used in diagnostics.
    """
    n = contrast.shape[0]
    if contrast.shape != (n, n, n):
        raise ValueError("contrast must be a cube")
    k_axes = _wavenumbers(n, cell)
    k2 = k_axes[0] ** 2 + k_axes[1] ** 2 + k_axes[2] ** 2
    smooth_k = scipy.fft.rfftn(contrast, workers=workers) * np.exp(-0.5 * smoothing_mpc**2 * k2)
    (values,) = _eigenvalues_at(smooth_k, k_axes, n, smoothing_mpc, (np.asarray(cells),), workers)
    return values


def _wavenumbers(n, cell):
    """Angular wavenumbers (1/Mpc) of an rfftn grid, as broadcastable float32 axes."""
    k_1d = 2.0 * np.pi * scipy.fft.fftfreq(n, d=cell)
    return (k_1d[:, None, None].astype(np.float32), k_1d[None, :, None].astype(np.float32),
            (2.0 * np.pi * scipy.fft.rfftfreq(n, d=cell))[None, None, :].astype(np.float32))


def _eigenvalues_at(smooth_k, k_axes, n, r_s, index_sets, workers):
    """Eigenvalues of M at each set of flat cell indices, one real-space
    component of M at a time (so only one extra grid is alive)."""
    # M_ij = -R_s^2 d_i d_j (smoothed contrast); in Fourier space the two
    # minus signs cancel: M_ij(k) = R_s^2 k_i k_j x smoothed contrast(k).
    picked = [[] for _ in index_sets]
    for i, j in ((0, 0), (1, 1), (2, 2), (0, 1), (0, 2), (1, 2)):
        component = scipy.fft.irfftn(smooth_k * (r_s**2 * k_axes[i] * k_axes[j]),
                                     s=(n, n, n), workers=workers).ravel()
        for out, cells in zip(picked, index_sets):
            out.append(component[cells])
        del component
    return [symmetric_eigenvalues(*components) for components in picked]


def classify_environment(xyz, shell_edges_mpc, n_target, expected_density=None,
                         calibration_mask=None, tag_mask=None,
                         params=EnvironmentParams(), workers=-1, log=None):
    """Tag each galaxy of a catalogue with its cosmic-web environment.

    xyz               (N, 3) positions in Mpc, observer at the origin. The
                      catalogue must be the one ``expected_density`` describes
                      (normally the full catalogue at sampling fraction 1).
    shell_edges_mpc   (K + 1,) radial shell edges, increasing.
    n_target          (K,) target density per Mpc^3 at sampling fraction 1. It
                      sets R_s and which shells are classified, so it must be
                      the same array for the measured catalogue and the fill.
    expected_density  callable taking (M, 3) positions and returning the
                      expected density of THIS catalogue there, per Mpc^3
                      (``skyshells.expected_density``: target x completeness).
                      None means n_target of the shell everywhere (a complete
                      all-sky catalogue, which is what the unmasked fill is).
    calibration_mask  optional callable (M, 3) -> bool: the cells that may
                      enter the void-volume threshold (measured data: well
                      covered sky only, and not where shot noise is far above
                      what R_s assumes).
    tag_mask          optional callable (M, 3) -> bool: the galaxies that may
                      be tagged at all; the rest come back unclassified.
    params            EnvironmentParams.
    workers           threads for the FFTs (scipy convention, -1 = all cores).
    log               optional callable taking one progress line.

    Returns an EnvironmentResult. ``classified`` is False for a galaxy when its
    shell is not classified, its cell is unsurveyed, the smoothed surveyed
    fraction around it is below ``params.min_coverage``, or ``tag_mask``
    rejects it.
    """
    xyz = np.asarray(xyz)
    if xyz.ndim != 2 or xyz.shape[1] != 3:
        raise ValueError("xyz must have shape (N, 3)")
    edges = np.asarray(shell_edges_mpc, dtype=np.float64)
    n_target = np.asarray(n_target, dtype=np.float64)
    n_shells = len(edges) - 1
    if n_target.shape != (n_shells,):
        raise ValueError("n_target needs one value per shell")
    if np.any(np.diff(edges) <= 0):
        raise ValueError("shell edges must increase strictly")

    radius = np.sqrt(np.einsum("ij,ij->i", xyz, xyz, dtype=np.float64))
    point_shell = np.searchsorted(edges, radius, side="right") - 1
    point_shell[(point_shell < 0) | (point_shell >= n_shells)] = -1
    taggable = np.ones(len(xyz), dtype=bool) if tag_mask is None else np.asarray(tag_mask(xyz), dtype=bool)

    smoothing = smoothing_radius(n_target, params)
    result = EnvironmentResult(
        code=np.zeros(len(xyz), dtype=np.uint8),
        classified=np.zeros(len(xyz), dtype=bool),
        coverage=np.full(len(xyz), np.nan, dtype=np.float32),
        shell_classified=np.zeros(n_shells, dtype=bool),
        smoothing_mpc=smoothing,
        threshold=np.full(n_shells, np.nan),
        volume_fractions=np.full((n_shells, 4), np.nan),
        point_fractions=np.full((n_shells, 4), np.nan),
        n_cells=np.zeros(n_shells, dtype=np.int64),
    )
    wanted = np.nonzero(classifiable_shells(n_target, params))[0]
    for band in _plan_bands(wanted, edges, smoothing, params):
        _classify_band(band, xyz, radius, point_shell, taggable, edges, n_target, smoothing,
                       expected_density, calibration_mask, params, workers, result, log)
    return result


@dataclass(frozen=True)
class _Band:
    shells: tuple      # shell indices sharing this grid
    grid: int          # cells per side
    cell: float        # Mpc


def _plan_bands(wanted, edges, smoothing, params):
    """Group classified shells, inside out, into bands that share one grid.

    A band's cell is cell_per_smoothing x the smallest R_s in it, and its box
    reaches the outer edge of its last shell plus the padding; a shell joins
    the current band while that grid stays within max_grid cells a side.
    """
    def grid_for(shells):
        cell = params.cell_per_smoothing * min(smoothing[k] for k in shells)
        reach = max(edges[k + 1] + params.pad_smoothings * smoothing[k] for k in shells)
        side = scipy.fft.next_fast_len(int(np.ceil(2.0 * reach / cell)), real=True)
        return side, cell

    bands, current = [], []
    for k in wanted:
        side, cell = grid_for(current + [k])
        if current and side > params.max_grid:
            bands.append(_Band(tuple(current), *grid_for(current)))
            current = [k]
            side, cell = grid_for(current)
        else:
            current = current + [k]
        if side > params.max_grid:
            raise ValueError(
                f"shell {k} ({edges[k]:.0f}-{edges[k + 1]:.0f} Mpc, R_s {smoothing[k]:.2f} Mpc) "
                f"needs a {side}^3 grid; raise EnvironmentParams.max_grid above {params.max_grid}")
    if current:
        bands.append(_Band(tuple(current), *grid_for(current)))
    return bands


def _classify_band(band, xyz, radius, point_shell, taggable, edges, n_target, smoothing,
                   expected_density, calibration_mask, params, workers, result, log):
    n, cell = band.grid, band.cell
    half_box = 0.5 * n * cell
    centre_1d = (np.arange(n, dtype=np.float64) + 0.5) * cell - half_box

    expected, surveyed = _expected_grid(centre_1d, edges, n_target, expected_density, params)
    in_box = np.all(np.abs(xyz) < half_box - cell, axis=1)
    contrast = _cloud_in_cell(xyz[in_box], n, cell, half_box)
    np.divide(contrast, expected * cell**3, out=contrast, where=surveyed)
    contrast -= 1.0
    contrast[~surveyed] = 0.0
    del expected

    contrast_k = scipy.fft.rfftn(contrast, workers=workers)
    del contrast
    all_surveyed = bool(surveyed.all())
    surveyed_k = None if all_surveyed else scipy.fft.rfftn(surveyed.astype(np.float32), workers=workers)

    k_axes = _wavenumbers(n, cell)
    k2 = k_axes[0] ** 2 + k_axes[1] ** 2 + k_axes[2] ** 2
    r2_grid = (centre_1d[:, None, None] ** 2 + centre_1d[None, :, None] ** 2
               + centre_1d[None, None, :] ** 2)

    # Nearest grid cell of every galaxy in the box (flat index).
    cell_of_point = np.full(len(xyz), -1, dtype=np.int64)
    index = np.floor((xyz[in_box].astype(np.float64) + half_box) / cell).astype(np.int64)
    cell_of_point[in_box] = (index[:, 0] * n + index[:, 1]) * n + index[:, 2]

    result.bands.append((int(band.shells[0]), int(band.shells[-1]), n, cell))
    for k in band.shells:
        r_s = smoothing[k]
        kernel = np.exp(-0.5 * r_s**2 * k2)
        smooth_k = contrast_k * kernel

        shell_cells = np.flatnonzero(((r2_grid >= edges[k] ** 2) & (r2_grid < edges[k + 1] ** 2)
                                      & surveyed).ravel())
        points = np.flatnonzero((point_shell == k) & (cell_of_point >= 0) & taggable)
        point_cells = cell_of_point[points]

        if all_surveyed:
            cell_coverage = np.ones(len(shell_cells), dtype=np.float32)
            point_coverage = np.ones(len(points), dtype=np.float32)
        else:
            coverage = scipy.fft.irfftn(surveyed_k * kernel, s=(n, n, n), workers=workers).ravel()
            cell_coverage, point_coverage = coverage[shell_cells], coverage[point_cells]
            del coverage
        result.coverage[points] = point_coverage

        usable_cells = cell_coverage >= params.min_coverage
        if calibration_mask is not None and usable_cells.any():
            ix, iy, iz = np.unravel_index(shell_cells[usable_cells], (n, n, n))
            centres = np.stack([centre_1d[ix], centre_1d[iy], centre_1d[iz]], axis=1)
            usable_cells[usable_cells] = np.asarray(calibration_mask(centres), dtype=bool)
        calibration_cells = shell_cells[usable_cells]
        result.n_cells[k] = len(calibration_cells)
        if len(calibration_cells) < params.min_threshold_cells:
            if log:
                log(f"  shell {k} ({edges[k]:.0f}-{edges[k + 1]:.0f} Mpc): only "
                    f"{len(calibration_cells)} usable cells, not classified")
            continue

        cell_eigen, point_eigen = _eigenvalues_at(smooth_k, k_axes, n, r_s,
                                                  (calibration_cells, point_cells), workers)
        del smooth_k
        threshold = float(np.quantile(cell_eigen[0], params.void_volume_fraction))
        cell_code = count_above(cell_eigen, threshold)
        point_code = count_above(point_eigen, threshold)

        tagged = (point_coverage >= params.min_coverage) & surveyed.ravel()[point_cells]
        result.code[points[tagged]] = point_code[tagged]
        result.classified[points[tagged]] = True
        result.shell_classified[k] = True
        result.threshold[k] = threshold
        result.volume_fractions[k] = np.bincount(cell_code, minlength=4) / len(cell_code)
        if tagged.any():
            result.point_fractions[k] = np.bincount(point_code[tagged], minlength=4) / tagged.sum()
        if log:
            v, p = result.volume_fractions[k], result.point_fractions[k]
            log(f"  shell {k:3d} {edges[k]:6.0f}-{edges[k + 1]:6.0f} Mpc  R_s {r_s:5.2f}  "
                f"grid {n}^3 x {cell:.2f} Mpc  threshold {threshold:.3f}  "
                f"volume v/w/f/n {v[0]:.2f}/{v[1]:.2f}/{v[2]:.2f}/{v[3]:.3f}  "
                f"galaxies {p[0]:.2f}/{p[1]:.2f}/{p[2]:.2f}/{p[3]:.3f}  ({int(tagged.sum())} tagged)")


def _expected_grid(centre_1d, edges, n_target, expected_density, params):
    """Expected density on the grid, and which cells are surveyed at all."""
    n = len(centre_1d)
    expected = np.empty((n, n, n), dtype=np.float32)
    floor = np.empty((n, n, n), dtype=np.float32)
    yy, zz = np.meshgrid(centre_1d, centre_1d, indexing="ij")
    for i, x in enumerate(centre_1d):
        r = np.sqrt(x * x + yy * yy + zz * zz).ravel()
        k = np.searchsorted(edges, r, side="right") - 1
        inside = (k >= 0) & (k < len(n_target))
        target = np.where(inside, n_target[np.clip(k, 0, len(n_target) - 1)], 0.0)
        floor[i] = (params.min_expected_ratio * target).reshape(n, n)
        if expected_density is None:
            expected[i] = target.reshape(n, n)
        else:
            centres = np.stack([np.full(n * n, x), yy.ravel(), zz.ravel()], axis=1)
            expected[i] = np.asarray(expected_density(centres), dtype=np.float32).reshape(n, n)
    surveyed = (expected > floor) & (expected > 0)
    return expected, surveyed


def _cloud_in_cell(xyz, n, cell, half_box):
    """Cloud-in-cell counts of the points on an n^3 grid (float32)."""
    grid = np.zeros(n**3, dtype=np.float64)
    g = (xyz.astype(np.float64) + half_box) / cell - 0.5
    base = np.floor(g).astype(np.int64)
    frac = g - base
    for dx in (0, 1):
        wx = frac[:, 0] if dx else 1.0 - frac[:, 0]
        for dy in (0, 1):
            wy = frac[:, 1] if dy else 1.0 - frac[:, 1]
            for dz in (0, 1):
                wz = frac[:, 2] if dz else 1.0 - frac[:, 2]
                flat = ((base[:, 0] + dx) * n + base[:, 1] + dy) * n + base[:, 2] + dz
                grid += np.bincount(flat, weights=wx * wy * wz, minlength=n**3)
    return grid.reshape(n, n, n).astype(np.float32)
