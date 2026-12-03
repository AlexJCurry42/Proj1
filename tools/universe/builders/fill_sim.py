"""The simulation behind the fill: a 2LPT lightcone in nested boxes.

DATA-DESIGN.md 3.4 steps 1-2. Each LEVEL is its own periodic box centred on
the observer, holding one particle per grid cell:

1. A Gaussian random field with the linear matter power spectrum at z = 0 of
   the map's cosmology (tools/universe/curated/fill_linear_pk.txt, written by
   fill_pk.py with CAMB), drawn from white noise seeded by (seed, level).
2. Second-order Lagrangian perturbation theory (Bouchet et al. 1995, A&A 296,
   575; Scoccimarro 1998, MNRAS 299, 1097):
       x = q + D1 psi1 + D2 psi2,   D2 = -3/7 D1^2,
       psi1(k) = i k delta(k) / k^2                      (div psi1 = -delta)
       psi2(k) = -i k S(k) / k^2,  S = sum_{i<j} (phi_ii phi_jj - phi_ij^2)
                                                         (div psi2 = S)
   with phi_ij(k) = k_i k_j delta(k) / k^2.
3. A true lightcone: D1 is the linear growth factor at the redshift of the
   particle's own (Lagrangian) distance from the observer, so structure is
   weaker the further back one looks.

Memory: a 768^3 level needs about 10 GB at its peak (measured on the
runner; see the build log). The 2LPT source is built as
S = delta^2/2 - sum_i phi_ii^2/2 - sum_{i<j} phi_ij^2, one component grid at a
time, and the displacement is stored once, as float16 (its rounding, below
0.02 Mpc, is far under the 0.5 Mpc lattice of the output files).

Everything here is deterministic: numpy's PCG64 stream for the seed, pocketfft
(scipy.fft) transforms whose threads split independent 1-D transforms.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import scipy.fft

from tools.universe import cosmo

PK_TABLE = Path(__file__).resolve().parents[1] / 'curated' / 'fill_linear_pk.txt'
D2_FACTOR = -3.0 / 7.0          # D2 = -3/7 D1^2 (Omega_m^(-1/143) ~ 1 correction neglected)
PK_CHECK_KMAX = 0.05            # 1/Mpc: the large-scale power check of DATA-DESIGN 3.4 step 8d


@dataclass(frozen=True)
class Level:
    """One nested box. The fill at radius r is drawn from the levels whose
    blend weight at r is positive; weights of overlapping levels sum to 1."""
    name: str
    index: int
    box_mpc: float
    grid: int
    r_lo: float                  # inner edge of use (start of the blend-in)
    r_hi: float                  # outer edge of use (end of the blend-out)
    blend_in: float = 0.0        # width of the cross-fade at r_lo (0: none)
    blend_out: float = 0.0       # width of the cross-fade at r_hi (0: none)

    @property
    def cell(self) -> float:
        return self.box_mpc / self.grid

    @property
    def mean_density(self) -> float:
        """Particles per Mpc^3."""
        return self.grid ** 3 / self.box_mpc ** 3

    def weight(self, r):
        """Blend weight in [0, 1] at radius r (cos^2 cross-fades)."""
        r = np.asarray(r, dtype=np.float64)
        w = ((r >= self.r_lo) & (r < self.r_hi)).astype(np.float64)
        if self.blend_in > 0:
            s = np.clip((r - self.r_lo) / self.blend_in, 0.0, 1.0)
            w = np.where(r < self.r_lo + self.blend_in, w * np.sin(0.5 * np.pi * s) ** 2, w)
        if self.blend_out > 0:
            s = np.clip((self.r_hi - r) / self.blend_out, 0.0, 1.0)
            w = np.where(r > self.r_hi - self.blend_out, w * np.sin(0.5 * np.pi * s) ** 2, w)
        return w


def design_levels(grid_scale: float = 1.0, r_max: float = None) -> tuple:
    """The nested levels: DATA-DESIGN.md 3.4 step 1, with one level added.

    The design's outer box (22,000 Mpc, 768^3: one particle per 28.6 Mpc cell,
    4.3e-5 per Mpc^3) was sized for the 3-million-point subsample of the
    first prototype. At sampling fraction 1 the real catalogue's target density
    is 1.6e-4 to 4e-4 per Mpc^3 between 1,700 and 4,500 Mpc, more galaxies than
    that box has particles. A 10,000 Mpc box (768^3, 13 Mpc cells, 4.5e-4
    particles per Mpc^3) therefore takes 1,700-4,900 Mpc, and the 22,000 Mpc
    box starts at 4,850 Mpc where the target has fallen below 1e-5.
    grid_scale shrinks the grids (boxes unchanged) for tests; r_max is the
    outer edge of the fill (redshift 20 by default).
    """
    if r_max is None:
        r_max = float(cosmo.comoving_distance(20.0))

    def g(n):
        return max(16, int(round(n * grid_scale / 8.0)) * 8)

    return (Level('L1', 0, 1200.0, g(512), 0.0, 520.0, 0.0, 40.0),
            Level('L2', 1, 3600.0, g(768), 480.0, 1750.0, 40.0, 50.0),
            Level('L3', 2, 10000.0, g(768), 1700.0, 4900.0, 50.0, 50.0),
            Level('L4', 3, 22000.0, g(768), 4850.0, r_max, 50.0, 0.0))


# --------------------------------------------------------------- inputs ----

def linear_power(path=PK_TABLE):
    """(k [1/Mpc], P [Mpc^3]) of the committed linear spectrum at z = 0."""
    table = np.loadtxt(path)
    return table[:, 0], table[:, 1]


def power_at(k, table):
    """P(k) by log-log interpolation; 0 outside the table and at k = 0."""
    k_tab, p_tab = table
    k = np.asarray(k, dtype=np.float64)
    out = np.zeros_like(k)
    ok = (k >= k_tab[0]) & (k <= k_tab[-1])
    out[ok] = np.exp(np.interp(np.log(k[ok]), np.log(k_tab), np.log(p_tab)))
    return out


@dataclass(frozen=True)
class Growth:
    """Linear growth factor D(r) (1 today) against comoving distance r."""
    r: np.ndarray
    d: np.ndarray

    def __call__(self, r):
        return np.interp(r, self.r, self.d)


def growth_table(z_max: float = 30.0, n: int = 3000) -> Growth:
    """D(a) = 5/2 Om E(a) int_0^a da' / (a' E(a'))^3, normalised to D(1) = 1,
    with E from tools/universe/cosmo.py. The integral is exact for matter plus
    a cosmological constant; radiation (in E) changes D by well under 1% at
    z < 20, which the fill never resolves."""
    z = np.expm1(np.linspace(0.0, np.log1p(z_max), n))
    a = 1.0 / (1.0 + z)
    a_grid = np.geomspace(1e-5, 1.0, 20000)
    e_grid = np.asarray(cosmo.efunc(1.0 / a_grid - 1.0), dtype=np.float64)
    integrand = 1.0 / (a_grid * e_grid) ** 3
    cumulative = np.concatenate([[0.0], np.cumsum(0.5 * (integrand[1:] + integrand[:-1]) * np.diff(a_grid))])
    # a^(5/2)-like start below 1e-5 (matter era: integrand ~ a^(3/2) / Om^(3/2))
    cumulative += 0.4 * a_grid[0] * integrand[0]
    d = np.interp(a, a_grid, e_grid * cumulative)
    d /= d[0]
    return Growth(np.asarray(cosmo.comoving_distance(z), dtype=np.float64), d)


# ------------------------------------------------------------- the field ---

@dataclass
class Displacement:
    """Result of one level's 2LPT: what the sampler needs."""
    level: Level
    disp: np.ndarray                 # float16 (3, N, N, N): lightcone displacement, Mpc
    z0_sub: np.ndarray               # float32 (3, M, M, M): z = 0 displacement of every 2nd particle per axis
    lowk_index: np.ndarray           # int64 (n, 3): rfft indices of modes with k < PK_CHECK_KMAX
    lowk_delta: np.ndarray           # complex64 (n,): linear delta(k) there (realisation)
    lowk_power: np.ndarray           # float64 (n,): theory P(k) there
    timings: dict = field(default_factory=dict)


def check_kmax(level: Level) -> float:
    """Largest k of the power check: PK_CHECK_KMAX, or 0.7 x the Nyquist
    frequency of the half-resolution grid it is measured on if lower."""
    return min(PK_CHECK_KMAX, 0.7 * np.pi / (2.0 * level.cell))


def _axes(n, cell):
    k = (2.0 * np.pi * scipy.fft.fftfreq(n, d=cell)).astype(np.float32)
    kz = (2.0 * np.pi * scipy.fft.rfftfreq(n, d=cell)).astype(np.float32)
    return k, kz


def lagrangian_axis(level: Level) -> np.ndarray:
    """Particle coordinates along one axis (float64): cell centres, observer at 0."""
    return (np.arange(level.grid, dtype=np.float64) + 0.5) * level.cell - 0.5 * level.box_mpc


def _slab_multiply(src, dst, factor_of_slab, n):
    """dst[ix] = src[ix] * factor_of_slab(ix) for every x-slab (no full-grid temporaries)."""
    for ix in range(n):
        np.multiply(src[ix], factor_of_slab(ix), out=dst[ix])


def make_displacement(level: Level, seed: int, table, growth: Growth, workers=-1, log=print) -> Displacement:
    """2LPT lightcone displacement of every particle of one level."""
    n, cell, box = level.grid, level.cell, level.box_mpc
    times = {}
    t0 = time.time()
    k1, kz = _axes(n, cell)
    ky2, kz2 = np.meshgrid(k1, kz, indexing='ij')                      # (n, n/2+1)
    kperp2 = ky2 * ky2 + kz2 * kz2
    nyq = n // 2

    # 1. delta(k) = FFT(white noise) * sqrt(P(k) / V) * N^(3/2); k = 0 and
    #    Nyquist planes zeroed (their odd derivatives are not representable).
    rng = np.random.Generator(np.random.PCG64([int(seed), level.index]))
    noise = rng.standard_normal((n, n, n), dtype=np.float32)
    dk = scipy.fft.rfftn(noise, workers=workers)
    del noise
    norm = np.sqrt(1.0 / box ** 3) * n ** 1.5
    nyq_mask = (np.abs(np.rint(ky2 / (2 * np.pi / box))) == nyq) | (np.rint(kz2 / (2 * np.pi / box)) == nyq)
    for ix in range(n):
        kk = np.sqrt(k1[ix] ** 2 + kperp2)
        amp = (np.sqrt(power_at(kk, table)) * norm).astype(np.float32)
        if ix == nyq:
            amp[:] = 0.0
        amp[nyq_mask] = 0.0
        dk[ix] *= amp
    dk[0, 0, 0] = 0.0

    # Low-k modes of the realisation, for the power spectrum check (below
    # PK_CHECK_KMAX and below 0.7 x the Nyquist frequency of the check grid).
    k_check = check_kmax(level)
    sel = []
    for ix in range(n):
        kk = np.sqrt(k1[ix] ** 2 + kperp2)
        iy, iz = np.nonzero((kk < k_check) & (kk > 0) & (dk[ix] != 0))
        sel.append(np.column_stack([np.full(len(iy), ix), iy, iz]))
    lowk_index = np.concatenate(sel).astype(np.int64)
    lowk_delta = dk[lowk_index[:, 0], lowk_index[:, 1], lowk_index[:, 2]].copy()
    lowk_k = np.sqrt(k1[lowk_index[:, 0]].astype(np.float64) ** 2 + k1[lowk_index[:, 1]] ** 2
                     + kz[lowk_index[:, 2]] ** 2)
    lowk_power = power_at(lowk_k, table)
    times['field'] = time.time() - t0

    def inv_k2(ix):
        k2 = k1[ix] ** 2 + kperp2
        with np.errstate(divide='ignore'):
            out = np.where(k2 > 0, 1.0 / k2, 0.0).astype(np.float32)
        return out

    comp_of = {0: lambda ix: k1[ix], 1: lambda ix: ky2, 2: lambda ix: kz2}

    # 2. The 2LPT source S, one component grid at a time.
    s = scipy.fft.irfftn(dk, s=(n, n, n), workers=workers)           # delta(x)
    np.multiply(s, s, out=s)
    s *= 0.5
    buf = np.empty_like(dk)
    for i, j in ((0, 0), (1, 1), (2, 2), (0, 1), (0, 2), (1, 2)):
        _slab_multiply(dk, buf, lambda ix: comp_of[i](ix) * comp_of[j](ix) * inv_k2(ix), n)
        comp = scipy.fft.irfftn(buf, s=(n, n, n), workers=workers, overwrite_x=True)
        np.multiply(comp, comp, out=comp)
        if i == j:
            comp *= 0.5
        s -= comp
        del comp
    sk = scipy.fft.rfftn(s, workers=workers)
    del s
    times['source'] = time.time() - t0

    # 3. Displacements: psi2 first (then S(k) is freed), then psi1.
    q = lagrangian_axis(level)
    qyz2 = (q[:, None] ** 2 + q[None, :] ** 2)
    d1_slab = [None] * n

    def growth_slab(ix):
        if d1_slab[ix] is None:
            d1_slab[ix] = growth(np.sqrt(q[ix] ** 2 + qyz2)).astype(np.float32)
        return d1_slab[ix]

    disp = np.empty((3, n, n, n), dtype=np.float16)
    for a in range(3):
        # psi2(k) = -i k_a S(k) / k^2
        _slab_multiply(sk, buf, lambda ix: (-1j * comp_of[a](ix) * inv_k2(ix)).astype(np.complex64), n)
        g = scipy.fft.irfftn(buf, s=(n, n, n), workers=workers, overwrite_x=True)
        for ix in range(n):
            d1 = growth_slab(ix)
            disp[a, ix] = (D2_FACTOR * d1 * d1) * g[ix]
        del g
    z0_sub = _z0_displacement(dk, sk, level, workers)
    del sk
    for a in range(3):
        # psi1(k) = i k_a delta(k) / k^2
        _slab_multiply(dk, buf, lambda ix: (1j * comp_of[a](ix) * inv_k2(ix)).astype(np.complex64), n)
        g = scipy.fft.irfftn(buf, s=(n, n, n), workers=workers, overwrite_x=True)
        for ix in range(n):
            disp[a, ix] = disp[a, ix].astype(np.float32) + growth_slab(ix) * g[ix]
        del g
    del dk, buf
    times['displacement'] = time.time() - t0
    if log:
        rms = float(np.sqrt(np.mean(z0_sub.astype(np.float64) ** 2) * 3))
        log(f'{level.name}: {n}^3 particles, box {box:.0f} Mpc, cell {cell:.2f} Mpc, '
            f'3-D rms displacement today {rms:.2f} Mpc, {times["displacement"]:.1f} s')
    return Displacement(level, disp, z0_sub, lowk_index, lowk_delta, lowk_power, times)


def _z0_displacement(dk, sk, level: Level, workers):
    """z = 0 2LPT displacement of every second particle per axis, band-limited
    to the half-resolution grid (taking every second value of the full field
    would alias the power between the two Nyquist frequencies into large
    scales): the low-frequency sub-cube of delta(k) and S(k), transformed on
    the m = n/2 grid, whose points are particles 0, 2, 4, ... of each axis."""
    n, m = level.grid, level.grid // 2
    f = np.arange(m)
    f = np.where(f < m // 2, f, f - m)
    f[m // 2] = 0                                       # the sub-grid's Nyquist plane is dropped
    src = np.where(f >= 0, f, f + n)
    keep = np.ones(m, dtype=bool)
    keep[m // 2] = False
    sub_d = dk[np.ix_(src, src, np.arange(m // 2 + 1))] * keep[:, None, None] * keep[None, :, None]
    sub_s = sk[np.ix_(src, src, np.arange(m // 2 + 1))] * keep[:, None, None] * keep[None, :, None]
    sub_d[:, :, m // 2] = 0
    sub_s[:, :, m // 2] = 0
    k1, kz = _axes(m, level.box_mpc / m)
    kx, ky, kzz = k1[:, None, None], k1[None, :, None], kz[None, None, :]
    k2 = kx * kx + ky * ky + kzz * kzz
    with np.errstate(divide='ignore', invalid='ignore'):
        inv = np.where(k2 > 0, 1.0 / k2, 0.0).astype(np.float32)
    scale = (m / n) ** 3          # irfft on m^3 points divides by m^3, not n^3
    out = np.empty((3, m, m, m), dtype=np.float32)
    for a, ka in enumerate((kx, ky, kzz)):
        spec = 1j * ka * inv * (sub_d - D2_FACTOR * sub_s)      # psi1 + D2(0) psi2, D2(0) = -3/7
        out[a] = scipy.fft.irfftn(spec, s=(m, m, m), workers=workers) * scale
    return out


# ------------------------------------------------------- particle chunks ---

def chunks(level: Level, slabs_per_chunk: int = None):
    """Slab ranges [s0, s1) of about 16 M particles each."""
    n = level.grid
    step = slabs_per_chunk or max(1, 16_000_000 // (n * n))
    return [(s0, min(n, s0 + step)) for s0 in range(0, n, step)]


def positions(field_: Displacement, s0: int, s1: int):
    """(flat particle index uint64, lightcone position float64 (M, 3)) of slabs s0..s1,
    wrapped into the periodic box [-L/2, L/2)."""
    level = field_.level
    n, box = level.grid, level.box_mpc
    q = lagrangian_axis(level)
    count = (s1 - s0) * n * n
    xyz = np.empty((count, 3), dtype=np.float64)
    xyz[:, 0] = (q[s0:s1, None, None] + field_.disp[0, s0:s1]).ravel()
    xyz[:, 1] = (q[None, :, None] + field_.disp[1, s0:s1]).ravel()
    xyz[:, 2] = (q[None, None, :] + field_.disp[2, s0:s1]).ravel()
    xyz += 0.5 * box
    np.mod(xyz, box, out=xyz)
    xyz -= 0.5 * box
    index = np.arange(s0 * n * n, s1 * n * n, dtype=np.uint64)
    return index, xyz


# ------------------------------------------------------ evolved density ---

@dataclass
class BiasField:
    """Smoothed evolved density 1 + delta of the lightcone particles on a
    grid of `grid` cells a side (half the particle grid)."""
    grid: int
    cell: float
    box: float
    one_plus_delta: np.ndarray       # float32 (grid, grid, grid)
    smoothing_mpc: float

    def at(self, xyz):
        """Trilinear interpolation at positions (periodic)."""
        g = (np.asarray(xyz, dtype=np.float64) + 0.5 * self.box) / self.cell - 0.5
        base = np.floor(g).astype(np.int64)
        frac = (g - base).astype(np.float32)
        n = self.grid
        flat = self.one_plus_delta.ravel()
        out = np.zeros(len(g), dtype=np.float32)
        for dx in (0, 1):
            wx = frac[:, 0] if dx else 1.0 - frac[:, 0]
            ix = (base[:, 0] + dx) % n
            for dy in (0, 1):
                wy = frac[:, 1] if dy else 1.0 - frac[:, 1]
                iy = (base[:, 1] + dy) % n
                for dz in (0, 1):
                    wz = frac[:, 2] if dz else 1.0 - frac[:, 2]
                    iz = (base[:, 2] + dz) % n
                    out += wx * wy * wz * flat[(ix * n + iy) * n + iz]
        return out


def cic_deposit(grid_flat, xyz, m, box, shift=0.0, chunk=4_000_000):
    """Add the cloud-in-cell weights of points (periodic box [-box/2, box/2),
    m cells a side, cell centres at (i + 1/2) cell - box/2) to grid_flat
    (float64, m^3), with the points moved by +shift Mpc on every axis."""
    cell = box / m
    for c0 in range(0, len(xyz), chunk):
        g = (np.asarray(xyz[c0:c0 + chunk], dtype=np.float64) + (0.5 * box + shift)) / cell - 0.5
        base = np.floor(g).astype(np.int64)
        frac = g - base
        flats, weights = [], []
        for dx in (0, 1):
            wx = frac[:, 0] if dx else 1.0 - frac[:, 0]
            ix = (base[:, 0] + dx) % m
            for dy in (0, 1):
                wy = frac[:, 1] if dy else 1.0 - frac[:, 1]
                iy = (base[:, 1] + dy) % m
                for dz in (0, 1):
                    wz = frac[:, 2] if dz else 1.0 - frac[:, 2]
                    flats.append((ix * m + iy) * m + (base[:, 2] + dz) % m)
                    weights.append(wx * wy * wz)
        grid_flat += np.bincount(np.concatenate(flats), weights=np.concatenate(weights), minlength=m ** 3)


def bias_field(field_: Displacement, smoothing_cells: float = 1.5, workers=-1) -> BiasField:
    """Cloud-in-cell density of the lightcone particles on a grid of half the
    particle resolution, smoothed with a Gaussian of smoothing_cells x the
    PARTICLE cell (the prototype's 1.5 cells), divided by the mean.
    (Nearest-grid-point counts would be useless where displacements are
    smaller than a cell, as in the outer level: every cell would hold its own
    eight particles.)"""
    level = field_.level
    m = level.grid // 2
    cell_b = level.box_mpc / m
    counts = np.zeros(m ** 3, dtype=np.float64)
    for s0, s1 in chunks(level):
        _, xyz = positions(field_, s0, s1)
        cic_deposit(counts, xyz, m, level.box_mpc)
        del xyz
    grid = counts.reshape(m, m, m).astype(np.float32)
    del counts
    sigma = smoothing_cells * level.cell
    k1, kz = _axes(m, cell_b)
    gk = scipy.fft.rfftn(grid, workers=workers)
    for ix in range(m):
        gk[ix] *= np.exp(-0.5 * sigma ** 2 * (k1[ix] ** 2 + k1[:, None] ** 2 + kz[None, :] ** 2)).astype(np.float32)
    grid = scipy.fft.irfftn(gk, s=(m, m, m), workers=workers)
    del gk
    grid /= np.float32(level.grid ** 3 / m ** 3)
    np.maximum(grid, 1e-3, out=grid)
    return BiasField(m, cell_b, level.box_mpc, grid, sigma)


# ------------------------------------------------------- power check -------

def power_check(field_: Displacement, workers=-1) -> dict:
    """Large-scale power of the evolved field today against linear theory
    (DATA-DESIGN.md 3.4 step 8d): the particles (every second one per axis)
    moved by their z = 0 2LPT displacement, deposited by cloud-in-cell with
    interlacing (Sefusatti et al. 2016, MNRAS 460, 3624: two grids half a cell
    apart, which cancels the leading aliases) on a grid of half the particle
    resolution, and compared mode by mode with (a) the theory P(k) and (b) the
    realisation's own linear field, over every mode below check_kmax.

    ratio_theory is the mean over modes of |delta(k)|^2 / P(k) (each term has
    mean 1 and an exponential spread, so its standard error is
    1/sqrt(modes)); ratio_own is sum |delta|^2 / sum |delta_lin|^2.
    """
    level = field_.level
    n, box = level.grid, level.box_mpc
    m = n // 2
    cell_m = box / m
    q = lagrangian_axis(level)[::2]
    xyz = np.empty((m ** 3, 3), dtype=np.float64)
    xyz[:, 0] = (q[:, None, None] + field_.z0_sub[0]).ravel()
    xyz[:, 1] = (q[None, :, None] + field_.z0_sub[1]).ravel()
    xyz[:, 2] = (q[None, None, :] + field_.z0_sub[2]).ravel()
    idx = field_.lowk_index.copy()
    idx[:, :2] = np.where(idx[:, :2] >= n // 2, idx[:, :2] - n + m, idx[:, :2])   # same k on the smaller grid
    k1 = (2.0 * np.pi * scipy.fft.fftfreq(m, d=cell_m))
    kz = (2.0 * np.pi * scipy.fft.rfftfreq(m, d=cell_m))
    kx, ky, kzz = k1[idx[:, 0]], k1[idx[:, 1]], kz[idx[:, 2]]
    shift = 0.5 * cell_m
    modes_k = []
    for s in (0.0, shift):
        grid = np.zeros(m ** 3, dtype=np.float64)
        cic_deposit(grid, xyz, m, box, shift=s)
        grid = grid.reshape(m, m, m) / grid.mean() - 1.0
        dk = scipy.fft.rfftn(grid, workers=workers)
        # A deposit of the points moved by +s holds delta(k) exp(-i k.s).
        modes_k.append(dk[idx[:, 0], idx[:, 1], idx[:, 2]] * np.exp(1j * (kx + ky + kzz) * s))
        del grid, dk
    del xyz
    idx = field_.lowk_index.copy()
    idx[:, :2] = np.where(idx[:, :2] >= n // 2, idx[:, :2] - n + m, idx[:, :2])   # same k on the smaller grid
    k1 = (2.0 * np.pi * scipy.fft.fftfreq(m, d=cell_m))
    kz = (2.0 * np.pi * scipy.fft.rfftfreq(m, d=cell_m))
    kx, ky, kzz = k1[idx[:, 0]], k1[idx[:, 1]], kz[idx[:, 2]]
    window = (np.sinc(kx * cell_m / (2 * np.pi)) * np.sinc(ky * cell_m / (2 * np.pi))
              * np.sinc(kzz * cell_m / (2 * np.pi))) ** 2                            # CIC
    measured = 0.5 * (modes_k[0] + modes_k[1]) / window
    # Discrete -> continuous: P = |delta_k|^2 V / N^6 (N = cells per side of each grid)
    p_meas = np.abs(measured) ** 2 * box ** 3 / m ** 6
    p_lin = np.abs(field_.lowk_delta.astype(np.complex128)) ** 2 * box ** 3 / n ** 6
    ok = field_.lowk_power > 0
    modes = int(ok.sum())
    ratio_theory = float(np.mean(p_meas[ok] / field_.lowk_power[ok]))
    ratio_input = float(np.mean(p_lin[ok] / field_.lowk_power[ok]))
    ratio_own = float(p_meas[ok].sum() / p_lin[ok].sum())
    return {'level': level.name, 'k_max': round(check_kmax(level), 4), 'modes': modes,
            'ratio_theory': round(ratio_theory, 4), 'ratio_input_vs_theory': round(ratio_input, 4),
            'ratio_evolved_vs_own_linear': round(ratio_own, 4),
            'standard_error': round(1.0 / np.sqrt(max(modes, 1)), 4)}
