"""From particles to fill galaxies: bias, calibration, sampling, the mask.

For one level (DATA-DESIGN.md 3.3 and 3.4 steps 3-4):

1. The evolved density 1 + d of the lightcone particles (fill_sim.bias_field).
2. Selection probability of a particle at radius r (sampling fraction 1):
       p = blend(r) n_t(r) d^alpha(r) / <d^alpha>_r / nbar
   nbar is the level's particle density and <d^alpha>_r the mean over the
   level's particles at that radius, so the fill has density n_t(r) on
   average over the whole sky. alpha(r) is the density-dependent bias.
3. alpha is FITTED per counts-in-cells shell of the real catalogue: the
   shot-noise-corrected variance of counts in cells (cic.py, the statistic the
   real catalogue was measured with) of the particles weighted by their
   selection probability is exactly the expected variance of the sampled
   catalogue, so alpha is found by bisection without random draws. Between
   shell centres alpha is interpolated linearly, beyond them held constant.
   In a cross-fade between two levels (independent realisations, so their
   variances add with weights w^2 and (1 - w)^2) each level is fitted again
   to the real variance times 1 / (w^2 + (1 - w)^2) (blend_gain,
   blend_boosts): the mix is then as clumpy as the real catalogue.
4. Which particles become fill galaxies is decided by one deterministic
   uniform u per particle (tools.universe.tiers.uniform of its index), never
   by a random stream:
       in the all-sky catalogue at fraction 1 (used for environments):  u < p
       shipped (mask m = max(0, 1 - C / 0.7), up to fraction f_max):   u < f_max p m
   and the shipped point's tier coordinate is t = u / (p m), uniform in
   [0, f_max), so loading tiers up to f gives the fill at fraction f exactly.
   p is capped at 1 / f_max (reported as a loss if it ever binds).
"""

from __future__ import annotations

import math
import time

import numpy as np

from tools.universe import tiers

from . import cic as cic_mod
from . import fill_sim

LN_D_EDGES = np.linspace(-7.0, 7.0, 701)          # histogram of ln(1 + d) for the normalisation
ALPHA_RANGE = (0.0, 4.0)
ALPHA_TOLERANCE = 0.01
CAL_PARTICLES = 6_000_000                          # most particles one level keeps for calibration


def namespace(seed: int, level: fill_sim.Level, what: str = 'select') -> str:
    return f'web_fill:{int(seed)}:{level.name}:{what}'


class AlphaProfile:
    """alpha(r): linear between fitted shell centres, constant beyond.

    With `level` and `boosts`, raised inside the level's cross-fades so that
    the mix of two independent levels is as clumpy as each (blend_gain):
    boosts are (r_lo, r_hi, alphas) per calibration shell, alphas fitted at
    the real variance times each of BLEND_GAINS; at r the shell containing r
    (else the nearest) gives alpha(gain) - alpha(1), added to the profile."""

    def __init__(self, centres, values, level=None, boosts=None):
        order = np.argsort(centres)
        self.centres = np.asarray(centres, dtype=np.float64)[order]
        self.values = np.asarray(values, dtype=np.float64)[order]
        self.level = level
        self.boosts = list(boosts or [])

    def __call__(self, r):
        r = np.asarray(r, dtype=np.float64)
        alpha = np.interp(r, self.centres, self.values)
        if self.level is None or not self.boosts:
            return alpha
        flat_r, alpha = r.ravel(), alpha.ravel()
        gain = blend_gain(self.level, flat_r)
        fading = np.flatnonzero(gain > 1.0)
        rf = flat_r[fading]
        # each radius to the shell it is in, else the nearest one
        nearest = np.argmin(np.stack([np.maximum(lo - rf, rf - hi) for lo, hi, _ in self.boosts]), axis=0)
        for k, (_, _, table) in enumerate(self.boosts):
            rows = fading[nearest == k]
            alpha[rows] += np.interp(gain[rows], BLEND_GAINS, table) - table[0]
        return alpha.reshape(r.shape)


# Variance gains at which a shell met by a cross-fade is fitted again (the
# largest possible is 2, in the middle of a cross-fade).
BLEND_GAINS = (1.0, 1.25, 1.5, 1.75, 2.0)


def blend_gain(level: fill_sim.Level, r):
    """1 / (w^2 + (1 - w)^2), w the level's blend weight at r: 1 outside its
    cross-fades, 2 in their middle.

    The two levels of a cross-fade are independent realisations. Mixed with
    weights w and 1 - w (fill_sim.design_levels: the weights of overlapping
    levels sum to 1), the variance of their counts in cells adds in
    quadrature: (w^2 + (1 - w)^2) of each level's, half of it mid-way, though
    each level is calibrated to the real counts. Each level is therefore made
    clumpier there by this factor (a larger alpha, fitted the same way), and
    the mix is as clumpy as the real catalogue again."""
    w = np.clip(level.weight(r), 0.0, 1.0)
    return 1.0 / (w * w + (1.0 - w) ** 2)


def blend_boosts(level, shells, cal, cic, fits):
    """(r_lo, r_hi, alphas at BLEND_GAINS) for the calibration shells that the
    level's cross-fades fall in, or nearest to them; fits are the plain fits
    of those shells (alpha at gain 1)."""
    zones = []
    if level.blend_in > 0:
        zones.append((level.r_lo, level.r_lo + level.blend_in))
    if level.blend_out > 0:
        zones.append((level.r_hi - level.blend_out, level.r_hi))
    if not zones or not shells:
        return []
    los = np.array([s[1] for s in shells])
    his = np.array([s[2] for s in shells])
    wanted = set()
    for a, b in zones:
        hit = np.flatnonzero((los < b) & (his > a))
        if len(hit):
            wanted.update(int(k) for k in hit)
        else:
            mid = 0.5 * (a + b)
            wanted.add(int(np.argmin(np.maximum(los - mid, mid - his))))
    out = []
    for k in sorted(wanted):
        shell, fit = shells[k], fits[k]
        alphas = [fit['alpha']]
        for gain in BLEND_GAINS[1:]:
            alphas.append(fit_alpha(cal['xyz'], cal['ln_d'], cal['n'], shell, cic['cic_sigma2'][shell[0]] * gain)['alpha'])
        out.append((shell[1], shell[2], np.maximum.accumulate(alphas)))
    return out


class AlphaNorm:
    """<d^alpha>_r, the mean over the level's particles at radius r, for the
    alpha each particle is given: from the per-radius histogram of ln(1 + d),
    tabulated per radial bin over the range of alpha(r) and interpolated in
    log (alpha changes within a bin in a cross-fade, so the bin centre's
    alpha would not do)."""

    def __init__(self, hist, r0: float, width: float, alpha, n_alpha: int = 33):
        self.r0, self.width, self.nbins = r0, width, hist.shape[0]
        a = alpha(r0 + np.linspace(0.0, self.nbins, 8 * self.nbins + 1) * width)
        self.a_lo, a_hi = float(a.min()), float(a.max())
        self.grid = np.linspace(self.a_lo, a_hi, n_alpha) if a_hi > self.a_lo + 1e-9 else np.array([self.a_lo])
        centres_ln = 0.5 * (LN_D_EDGES[1:] + LN_D_EDGES[:-1])
        counts = hist.sum(axis=1)
        mean = (hist @ np.exp(np.outer(centres_ln, self.grid))) / np.maximum(counts, 1)[:, None]
        self.log_table = np.log(np.where(counts[:, None] > 0, mean, 1.0))

    def __call__(self, r, a):
        b = np.clip(np.floor((np.asarray(r) - self.r0) / self.width).astype(np.int64), 0, self.nbins - 1)
        if len(self.grid) == 1:
            return np.exp(self.log_table[b, 0])
        x = np.clip((np.asarray(a) - self.a_lo) / (self.grid[1] - self.grid[0]), 0.0, len(self.grid) - 1.0)
        i = np.minimum(np.floor(x).astype(np.int64), len(self.grid) - 2)
        f = x - i
        return np.exp(self.log_table[b, i] * (1.0 - f) + self.log_table[b, i + 1] * f)


def _radial_bins(level: fill_sim.Level):
    width = 2.0 * level.cell
    lo = max(0.0, level.r_lo - 2 * width)
    hi = level.r_hi + 2 * width
    return lo, width, int(math.ceil((hi - lo) / width))


def calibration_shells(cic: dict | None, level: fill_sim.Level):
    """Real cic shells this level is calibrated on: every shell overlapping
    the level's range, cut at the edge of the level's box when it reaches
    beyond (a shell that straddles two levels must calibrate both, or the
    inner level's part keeps an exponent fitted closer in). Entries are
    (index, r_lo, r_hi, cell) with r_hi possibly below the real shell's."""
    if not cic:
        return []
    reach = 0.5 * level.box_mpc - 2 * level.cell
    out = []
    for i, (lo, hi, cell) in enumerate(zip(cic['cic_r_lo_mpc'], cic['cic_r_hi_mpc'], cic['cic_cell_mpc'])):
        top = min(float(hi), reach)
        if hi > level.r_lo and lo < level.r_hi and top - lo >= 4 * cell:
            out.append((i, float(lo), top, float(cell)))
    return out


def fit_alpha(cal_xyz, cal_ln_d, cal_n, shell, sigma2_real, log=None):
    """alpha whose weighted counts-in-cells variance equals the real one."""
    _, lo, hi, cell = shell
    slot, n_cells = cic_mod.assign_cells(cal_xyz, lo, hi, cell)
    used = slot >= 0
    slot, ln_d, n = slot[used], cal_ln_d[used], cal_n[used]

    def sigma2(alpha):
        return cic_mod.statistic(slot, n_cells, n * np.exp(alpha * ln_d)).sigma2

    a, b = ALPHA_RANGE
    sa, sb = sigma2(a), sigma2(b)
    flag = None
    if sigma2_real <= sa:
        alpha, flag = a, 'fill clumpier than the real catalogue even without bias'
    elif sigma2_real >= sb:
        alpha, flag = b, f'real catalogue clumpier than the fill at alpha {b}'
    else:
        while b - a > ALPHA_TOLERANCE:
            mid = 0.5 * (a + b)
            if sigma2(mid) < sigma2_real:
                a = mid
            else:
                b = mid
        alpha = 0.5 * (a + b)
    fitted = sigma2(alpha)
    return {'r_lo': lo, 'r_hi': hi, 'cell': cell, 'sigma2_real': round(float(sigma2_real), 4),
            'alpha': round(float(alpha), 3), 'sigma2_fill_at_alpha': round(float(fitted), 4),
            'sigma2_fill_alpha0': round(float(sa), 4), 'flag': flag}


def run_level(level: fill_sim.Level, seed: int, target, cic: dict | None, f_max: float,
              r_env: float, fallback_alpha: float, workers=-1, log=print) -> tuple:
    """Simulate, calibrate and sample one level.

    Returns (arrays, stats). arrays: 'xyz' float64 (M, 3), 'index' uint64,
    'emit' bool (shipped), 't' float64 (tier coordinate, NaN if not shipped),
    'env_sample' bool (in the all-sky fraction-1 catalogue inside r_env),
    'blend' float32 (this level's blend weight). stats: timings, the fitted
    alpha per shell, the power check, counts, losses.
    """
    t0 = time.time()
    table = fill_sim.linear_power()
    growth = fill_sim.growth_table()
    field = fill_sim.make_displacement(level, seed, table, growth, workers=workers, log=log)
    stats = {'level': level.name, 'box_mpc': level.box_mpc, 'grid': level.grid, 'cell_mpc': round(level.cell, 4),
             'r_range_mpc': [level.r_lo, level.r_hi], 'timings_s': dict(field.timings)}
    stats['power_check'] = fill_sim.power_check(field, workers=workers)
    bias = fill_sim.bias_field(field, workers=workers)
    stats['timings_s']['bias_field'] = time.time() - t0
    nbar = level.mean_density

    # Pass A: per-radius histogram of ln(1 + d); calibration particles.
    r0, width, nbins = _radial_bins(level)
    hist = np.zeros((nbins, len(LN_D_EDGES) - 1), dtype=np.float64)
    shells = calibration_shells(cic, level)
    if shells:
        vol = sum(4.0 / 3.0 * np.pi * (hi ** 3 - lo ** 3) for _, lo, hi, _ in shells)
        thin = min(1.0, CAL_PARTICLES / (vol * nbar))
    cal = {'xyz': [], 'ln_d': [], 'n': []}
    for s0, s1 in fill_sim.chunks(level):
        index, xyz = fill_sim.positions(field, s0, s1)
        r = np.sqrt(np.einsum('ij,ij->i', xyz, xyz))
        b = np.floor((r - r0) / width).astype(np.int64)
        ok = (b >= 0) & (b < nbins)
        near = np.zeros(len(r), dtype=bool)
        for _, lo, hi, _ in shells:
            near |= (r >= lo) & (r < hi)
        if near.any():
            near[near] = tiers.uniform(index[near], namespace(seed, level, 'calibration')) < thin
        # The density only where it is used (about half the box).
        need = ok | near
        ln_d = np.zeros(len(r))
        ln_d[need] = np.log(bias.at(xyz[need]))
        j = np.clip(np.searchsorted(LN_D_EDGES, ln_d[ok]) - 1, 0, len(LN_D_EDGES) - 2)
        hist += np.bincount(b[ok] * hist.shape[1] + j, minlength=hist.size).reshape(hist.shape)
        if near.any():
            cal['xyz'].append(xyz[near])
            cal['ln_d'].append(ln_d[near])
            cal['n'].append(target.density(r[near]))
        del index, xyz, r, ln_d
    stats['timings_s']['pass_a'] = time.time() - t0

    # Calibration.
    fits = []
    if shells and cal['n']:
        cal = {k: np.concatenate(v) for k, v in cal.items()}
        stats['calibration_particles'] = int(len(cal['n']))
        for shell in shells:
            fit = fit_alpha(cal['xyz'], cal['ln_d'], cal['n'], shell, cic['cic_sigma2'][shell[0]])
            fits.append(fit)
            if log:
                log(f'  {level.name} alpha {fit["alpha"]:.3f} for {fit["r_lo"]:.0f}-{fit["r_hi"]:.0f} Mpc '
                    f'(cell {fit["cell"]:.0f}): sigma2 real {fit["sigma2_real"]:.3f}, fill '
                    f'{fit["sigma2_fill_at_alpha"]:.3f} (alpha 0: {fit["sigma2_fill_alpha0"]:.3f})'
                    + (f'  [{fit["flag"]}]' if fit['flag'] else ''))
        boosts = blend_boosts(level, shells, cal, cic, fits)
        for lo, hi, table in boosts:
            if log:
                log(f'  {level.name} cross-fade alpha for {lo:.0f}-{hi:.0f} Mpc at variance x '
                    + ', '.join(f'{g:g}: {a:.3f}' for g, a in zip(BLEND_GAINS, table)))
        alpha = AlphaProfile([0.5 * (f['r_lo'] + f['r_hi']) for f in fits], [f['alpha'] for f in fits],
                             level=level, boosts=boosts)
        stats['cross_fade_alpha'] = [{'r_lo': lo, 'r_hi': hi, 'variance_gain': list(BLEND_GAINS),
                                      'alpha': [round(float(a), 3) for a in table]} for lo, hi, table in boosts]
    else:
        alpha = AlphaProfile([0.0], [fallback_alpha])
    del cal
    stats['alpha_fits'] = fits
    stats['alpha_fallback'] = None if fits else fallback_alpha
    stats['timings_s']['calibration'] = time.time() - t0

    norm = AlphaNorm(hist, r0, width, alpha)

    # Pass B: sampling.
    p_cap = 1.0 / f_max
    out = {'xyz': [], 'index': [], 'emit': [], 't': [], 'env_sample': [], 'blend': []}
    expected = lost_cap = lost_env = 0.0
    k_shells = len(target.ic.n_target)
    expected_by_shell = np.zeros(k_shells + 1)       # last slot: beyond the real shells
    lost_by_shell = np.zeros(k_shells + 1)
    for s0, s1 in fill_sim.chunks(level):
        index, xyz = fill_sim.positions(field, s0, s1)
        r = np.sqrt(np.einsum('ij,ij->i', xyz, xyz))
        blend = level.weight(r)
        use = blend > 0
        index, xyz, r, blend = index[use], xyz[use], r[use], blend[use]
        d = bias.at(xyz).astype(np.float64)
        a = alpha(r)
        p = blend * target.density(r) * np.exp(a * np.log(d)) / norm(r, a) / nbar
        expected += p.sum()
        over = np.maximum(p - p_cap, 0.0)
        lost_cap += over.sum()
        shell = target.shell_of(r)
        shell[shell < 0] = k_shells
        expected_by_shell += np.bincount(shell, weights=p, minlength=k_shells + 1)
        if over.any():
            lost_by_shell += np.bincount(shell, weights=over, minlength=k_shells + 1)
        in_env = r < r_env
        lost_env += np.maximum(p[in_env] - 1.0, 0.0).sum()
        p = np.minimum(p, p_cap)
        u = tiers.uniform(index, namespace(seed, level))
        env_sample = in_env & (u < np.minimum(p, 1.0))
        maybe = u < f_max * p
        m = np.zeros(len(r))
        if maybe.any():
            m[maybe] = target.mask(xyz[maybe])
        emit = u < f_max * p * m
        keep = env_sample | emit
        with np.errstate(divide='ignore', invalid='ignore'):
            t = np.where(emit, u / (p * m), np.nan)
        out['xyz'].append(xyz[keep])
        out['index'].append(index[keep])
        out['emit'].append(emit[keep])
        out['t'].append(t[keep])
        out['env_sample'].append(env_sample[keep])
        out['blend'].append(blend[keep].astype(np.float32))
        del index, xyz, r, d, p, u, m
    arrays = {k: np.concatenate(v) for k, v in out.items()}
    stats['timings_s']['sampling'] = time.time() - t0
    stats['expected_points_fraction_1_all_sky'] = round(float(expected), 1)
    stats['cap_loss_fraction'] = float(lost_cap / max(expected, 1e-300))
    stats['env_sample_cap_loss'] = float(lost_env)
    # Per real shell (last entry: beyond them), for the honest statement of where
    # the simulation cannot be as dense as the target (the nearest shells).
    stats['expected_by_shell'] = expected_by_shell.tolist()
    stats['cap_lost_by_shell'] = lost_by_shell.tolist()
    stats['shipped_points'] = int(arrays['emit'].sum())
    stats['env_sample_points'] = int(arrays['env_sample'].sum())
    stats['bias_smoothing_mpc'] = round(bias.smoothing_mpc, 3)
    stats['timings_s'] = {k: round(v, 1) for k, v in stats['timings_s'].items()}
    if log:
        log(f'{level.name}: {stats["shipped_points"]} shipped (fraction <= {f_max}), '
            f'{stats["env_sample_points"]} in the all-sky catalogue for environments; '
            f'cap loss {stats["cap_loss_fraction"]:.2e}; {stats["timings_s"]["sampling"]:.0f} s')
    return arrays, stats
