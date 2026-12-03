"""Where the fill goes and how dense it is (DATA-DESIGN.md 3.4 steps 3-4).

Input: the interchange file `completeness.npz` written by the real-web
builder (tools/universe/builders/webreal/outputs.py, `write_completeness`):

    nside (64), ordering ("RING"), frame ("ICRS"),
    shell_edges_mpc  float64 [K+1], starting at 0
    completeness     float32 [K, 12 nside^2]: smooth coverage MODEL (0 where no
                     survey reaches, ~1 in the best-covered sky; never the
                     literal count ratio, so a measured void is not "missing")
    n_target         float64 [K]: density per Mpc^3 at sampling fraction 1
    kind_fractions   float32 [K, 4]: cls kinds 0..3, rows sum to 1
    cic_*            counts-in-cells of the real catalogue (cic.py), per shell
    env_point_fractions float32 [K, 4] (environment.py)
    observed_ratio   diagnostics only: NEVER used here

Rules (the numbers are module constants):

* Fill density where real data exist: n_fill = n_t(r) x max(0, 1 - C / 0.7)
  with C = min(completeness, 1). Real (~ n_t C) plus fill then lies between
  0.7 and 1.0 n_t everywhere and changes smoothly wherever C does: no gap, no
  doubled density, no seam sharper than the coverage model itself.
* n_t(r) inside the real shells: n_target linearly interpolated between shell
  centres (flat before the first centre and after the last).
* Beyond the deepest real shell (outer edge r_e, density n_e = n_target of the
  last shell with any): the fill continues from n_e and relaxes to the
  owner-approved low constant N_LOW = 5e-7 per Mpc^3 over RELAX_MPC = 500 Mpc
  (a smoothstep in log density, so it is continuous with a continuous slope),
  holds N_LOW to redshift 10 and falls linearly to 0 at redshift 20.
  Nothing is measured there (completeness 0), so the mask is 1.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from tools.universe import cosmo

from . import skyshells

MASK_COMPLETENESS = 0.7          # DATA-DESIGN.md 3.4 step 4: no fill where C >= 0.7
N_LOW = 5e-7                     # per Mpc^3, DATA-DESIGN.md 3.4 step 3 (owner-approved display density)
RELAX_MPC = 500.0                # hand-over length beyond the deepest real shell
Z_HOLD, Z_END = 10.0, 20.0       # low constant to z = 10, linear taper to 0 at z = 20

REQUIRED = ('nside', 'ordering', 'frame', 'shell_edges_mpc', 'completeness', 'n_target', 'kind_fractions')
CIC_KEYS = ('cic_r_lo_mpc', 'cic_r_hi_mpc', 'cic_cell_mpc', 'cic_sigma2', 'cic_n_cells', 'cic_mean_count')


@dataclass
class Interchange:
    """The validated contents of completeness.npz."""
    nside: int
    edges: np.ndarray                 # float64 [K+1]
    completeness: np.ndarray          # float32 [K, npix], clipped to [0, 1]
    n_target: np.ndarray              # float64 [K]
    kind_fractions: np.ndarray        # float32 [K, 4]
    cic: dict | None                  # the cic_* arrays (None if absent or empty)
    env_point_fractions: np.ndarray | None
    metadata: dict
    sha256: str
    path: str


def load_interchange(path) -> Interchange:
    """Read and check completeness.npz; raises ValueError naming what is wrong."""
    path = Path(path)
    data = path.read_bytes()
    with np.load(path, allow_pickle=False) as z:
        missing = [k for k in REQUIRED if k not in z.files]
        if missing:
            raise ValueError(f'{path.name}: missing arrays {missing}')
        nside = int(z['nside'])
        if str(z['ordering']) != 'RING' or str(z['frame']) != 'ICRS':
            raise ValueError(f'{path.name}: expected RING ordering and the ICRS frame')
        edges = np.asarray(z['shell_edges_mpc'], dtype=np.float64)
        comp = np.asarray(z['completeness'], dtype=np.float32)
        n_target = np.asarray(z['n_target'], dtype=np.float64)
        kinds = np.asarray(z['kind_fractions'], dtype=np.float32)
        k = len(edges) - 1
        if edges[0] != 0 or np.any(np.diff(edges) <= 0):
            raise ValueError(f'{path.name}: shell_edges_mpc must start at 0 and increase')
        if comp.shape != (k, 12 * nside * nside) or n_target.shape != (k,) or kinds.shape != (k, 4):
            raise ValueError(f'{path.name}: array shapes disagree with {k} shells at nside {nside}')
        if not (np.isfinite(comp).all() and np.isfinite(n_target).all() and (n_target >= 0).all()):
            raise ValueError(f'{path.name}: completeness and n_target must be finite, n_target >= 0')
        if comp.min() < 0:
            raise ValueError(f'{path.name}: negative completeness')
        if not np.allclose(kinds.sum(axis=1), 1.0, atol=1e-3) or kinds.min() < 0:
            raise ValueError(f'{path.name}: kind_fractions rows must be shares summing to 1')
        cic = None
        if all(key in z.files for key in CIC_KEYS) and len(z['cic_sigma2']):
            cic = {key: np.asarray(z[key]) for key in CIC_KEYS}
            cic['cic_fraction'] = float(z['cic_fraction']) if 'cic_fraction' in z.files else float('nan')
        env = None
        if 'env_point_fractions' in z.files:
            env = np.asarray(z['env_point_fractions'], dtype=np.float64)
            if env.shape != (k, 4) or not np.isfinite(env).any():
                env = None
        meta = {}
        if 'metadata' in z.files:
            try:
                meta = json.loads(str(z['metadata']))
            except json.JSONDecodeError:
                meta = {'unparsed': str(z['metadata'])[:200]}
    return Interchange(nside, edges, np.minimum(comp, 1.0), n_target, kinds, cic, env, meta,
                       hashlib.sha256(data).hexdigest(), str(path))


class Target:
    """n_t(r), the mask, and the completeness lookup for one interchange."""

    def __init__(self, ic: Interchange):
        self.ic = ic
        self.sky = skyshells.ShellSkyMap(ic.edges, ic.completeness, ic.nside, outside=0.0)
        filled = np.flatnonzero(ic.n_target > 0)
        if not len(filled):
            raise ValueError('n_target is zero in every shell')
        last = int(filled[-1])
        self.r_edge = float(ic.edges[last + 1])              # r_e
        self.n_edge = float(ic.n_target[last])               # n_e
        self.r_relaxed = self.r_edge + RELAX_MPC
        self.r_hold = float(cosmo.comoving_distance(Z_HOLD))
        self.r_end = float(cosmo.comoving_distance(Z_END))
        if self.r_relaxed > self.r_hold:
            raise ValueError(f'real shells reach {self.r_edge:.0f} Mpc: no room to relax to the low '
                             f'density before redshift {Z_HOLD}')
        self.centres = 0.5 * (ic.edges[1:] + ic.edges[:-1])

    def density(self, r):
        """n_t(r) per Mpc^3 at sampling fraction 1, before the mask."""
        r = np.asarray(r, dtype=np.float64)
        inside = np.interp(r, self.centres[:len(self.ic.n_target)], self.ic.n_target)
        s = np.clip((r - self.r_edge) / RELAX_MPC, 0.0, 1.0)
        smooth = s * s * (3.0 - 2.0 * s)
        relaxed = np.exp(np.log(self.n_edge) + (np.log(N_LOW) - np.log(self.n_edge)) * smooth)
        taper = N_LOW * np.clip((self.r_end - r) / (self.r_end - self.r_hold), 0.0, 1.0)
        out = np.where(r < self.r_edge, inside, np.where(r < self.r_hold, relaxed, taper))
        return np.where(r >= self.r_end, 0.0, out)

    def completeness_at(self, xyz):
        """C (clipped to 1) at positions; 0 beyond the real shells."""
        return self.sky.at(xyz)

    def mask_from_completeness(self, c):
        return np.clip(1.0 - np.asarray(c, dtype=np.float64) / MASK_COMPLETENESS, 0.0, 1.0)

    def mask(self, xyz):
        """max(0, 1 - C / 0.7) at positions."""
        return self.mask_from_completeness(self.completeness_at(xyz))

    def shell_of(self, r):
        """Real shell index of each radius; skyshells.OUTSIDE (-1) beyond them."""
        return skyshells.shell_index(np.asarray(r, dtype=np.float64), self.ic.edges)

    def profile(self, step_beyond: float = 100.0) -> list:
        """[[r_lo, r_hi, mean n_t]] on the real shells, then step_beyond-Mpc
        shells to redshift 20: the density profile of the fill where nothing is
        measured (meta.json nr.web_fill, and the diagnostics)."""
        edges = list(self.ic.edges[:np.flatnonzero(self.ic.n_target > 0)[-1] + 2])
        r = edges[-1]
        while r < self.r_end:
            r = min(r + step_beyond, self.r_end)
            edges.append(r)
        rows = []
        for lo, hi in zip(edges[:-1], edges[1:]):
            rr = np.linspace(lo, hi, 201)
            w = rr ** 2
            rows.append([float(lo), float(hi), float(f'{np.sum(self.density(rr) * w) / np.sum(w):.4e}')])
        return rows


# ------------------------------------------------- interchange stand-ins ---

def shell_edges(max_distance_mpc: float) -> np.ndarray:
    """The real-web builder's shells (webreal/density.py): 25 Mpc to 500 Mpc,
    50 Mpc to 2,000 Mpc, then 100 Mpc."""
    edges = list(np.arange(0.0, 500.0, 25.0)) + list(np.arange(500.0, 2000.0, 50.0))
    last = max(2000.0, np.ceil(max_distance_mpc / 100.0) * 100.0)
    edges += list(np.arange(2000.0, last + 1.0, 100.0))
    return np.asarray(edges, dtype=np.float64)


def _write(path, edges, completeness, n_target, kinds, observed, cic, env, meta, nside=64):
    arrays = {'nside': np.int64(nside), 'ordering': np.str_('RING'), 'frame': np.str_('ICRS'),
              'shell_edges_mpc': edges.astype(np.float64), 'completeness': completeness.astype(np.float32),
              'observed_ratio': observed.astype(np.float32), 'n_target': n_target.astype(np.float64),
              'kind_fractions': kinds.astype(np.float32),
              'env_point_fractions': np.asarray(env, dtype=np.float32),
              'metadata': np.str_(json.dumps(meta, sort_keys=True))}
    for key in CIC_KEYS:
        arrays[key] = np.asarray(cic[key], dtype=np.int64 if key == 'cic_n_cells' else np.float64)
    arrays['cic_fraction'] = np.float64(cic['cic_fraction'])
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, 'wb') as handle:
        np.savez_compressed(handle, **arrays)
    return path


# Synthetic n(r) at f = 1 (per Mpc^3), shaped like the measured DESI + SDSS
# catalogue of the first demo build (dense nearby, a long quasar tail).
_SYNTH_NR = ((0, 0.04), (100, 0.03), (300, 0.008), (600, 0.003), (1000, 1.2e-3), (1500, 3.5e-4),
             (2000, 1.6e-4), (3000, 1.1e-4), (4000, 3.5e-5), (5000, 6e-6), (6000, 3e-6), (6900, 1e-6))


def synthetic_interchange(path, nside: int = 64, r_max: float = 7000.0, void=None, density_scale: float = 1.0):
    """A synthetic completeness.npz with the agreed arrays and semantics.

    Coverage: a northern survey (Dec > 20 deg) to the full depth and a southern
    strip (-25 < Dec < -5 deg, RA 300-60 deg) only to 1,500 Mpc, both cut by a
    zone of avoidance |b| < 12 deg, edges smoothed over 2 deg, so about a third
    of the sky is covered. A planted "real void" (a sphere in fully covered
    sky, default radius 25 Mpc at 300 Mpc toward RA 180, Dec 50) is empty in
    observed_ratio but, like any measured structure, absent from the coverage
    model: the fill must put nothing there. Counts-in-cells: the one measured
    value of the evidence file (150-450 Mpc, 10 Mpc cells, sigma2 3.458).
    density_scale multiplies n_target (tests use a thin fill on small grids).
    """
    import healpy as hp
    from tools.universe import frames

    edges = shell_edges(r_max)
    k = len(edges) - 1
    npix = 12 * nside * nside
    centres = 0.5 * (edges[1:] + edges[:-1])
    anchors = np.array(_SYNTH_NR, dtype=np.float64)
    n_target = np.exp(np.interp(centres, anchors[:, 0], np.log(anchors[:, 1]))) * density_scale
    n_target[centres > r_max] = 0.0

    vec = np.array(hp.pix2vec(nside, np.arange(npix))).T
    ra, dec, _ = frames.xyz_to_radec(vec)
    gal = vec @ np.asarray(frames.ICRS_TO_GALACTIC).T
    b = np.degrees(np.arcsin(np.clip(gal[:, 2], -1, 1)))
    zoa = np.abs(b) >= 12.0
    north = ((dec > 20.0) & zoa).astype(np.float64)
    south = ((dec > -25.0) & (dec < -5.0) & ((ra > 300.0) | (ra < 60.0)) & zoa).astype(np.float64)

    def smooth(m):
        s = hp.smoothing(m, fwhm=np.radians(2.0), iter=1, use_pixel_weights=False)
        s = np.clip(s / 0.98, 0.0, 1.0)
        s[s < 0.02] = 0.0
        return s

    w_north, w_south = smooth(north), smooth(south)
    depth_south = np.clip((1600.0 - centres) / 200.0, 0.0, 1.0)        # tapers 1,400-1,600 Mpc
    completeness = np.clip(w_north[None, :] + w_south[None, :] * depth_south[:, None], 0.0, 1.0)

    if void is None:
        void = {'centre_mpc': [float(x) for x in frames.radec_to_xyz(180.0, 50.0, 300.0)], 'radius_mpc': 25.0}
    observed = completeness.copy()
    vc = np.asarray(void['centre_mpc'])
    for kk in range(k):
        if abs(centres[kk] - np.linalg.norm(vc)) < void['radius_mpc']:
            inside = np.linalg.norm(vec * centres[kk] - vc, axis=1) < void['radius_mpc']
            observed[kk, inside] = 0.0

    kinds = np.zeros((k, 4))
    for lo, hi, row in ((0, 500, (0.6, 0.3, 0.1, 0.0)), (500, 1500, (0.1, 0.5, 0.4, 0.0)),
                        (1500, 3000, (0.0, 0.2, 0.6, 0.2)), (3000, 1e9, (0.0, 0.0, 0.2, 0.8))):
        kinds[(centres >= lo) & (centres < hi)] = row
    cic = {'cic_r_lo_mpc': [150.0], 'cic_r_hi_mpc': [450.0], 'cic_cell_mpc': [10.0], 'cic_sigma2': [3.458],
           'cic_n_cells': [105908], 'cic_mean_count': [1.38], 'cic_fraction': float('nan')}
    meta = {'synthetic': True, 'planted_void': void,
            'notes': 'synthetic interchange for developing the fill; cic from docs/universe/evidence/cic-calibration.txt'}
    env = np.full((k, 4), np.nan)
    return _write(path, edges, completeness, n_target, kinds, observed, cic, env, meta, nside)


# Counts-in-cells shells of the stand-in made from a real build: (r_lo, r_hi, cell Mpc).
STANDIN_CIC_SHELLS = ((100, 200, 10), (200, 350, 10), (350, 500, 15), (500, 750, 20), (750, 1000, 25),
                      (1000, 1500, 40), (1500, 2500, 60))


def standin_from_build(build_dir, path, log=print):
    """A completeness.npz made from the web_real tier files of an existing
    build (the first demo: DESI and SDSS, sampling fraction 0.10), with the
    real-web builder's own coverage model (webreal/density.py) and the shared
    counts-in-cells statistic. For development until the real-web builder
    publishes its interchange file; the arrays have the agreed meaning."""
    from tools.universe import upc

    from . import cic as cic_mod
    from .webreal import density

    files = sorted(Path(build_dir).glob('web_real_t*.upc'))
    if not files:
        raise ValueError(f'no web_real tier files in {build_dir}')
    xyz, cls, fraction = [], [], 0.0
    for f in files:
        pf = upc.read_upc(f)
        xyz.append(pf.positions())
        cls.append(pf.cls)
        fraction += pf.header['fraction'][1] - pf.header['fraction'][0]
    xyz, cls = np.concatenate(xyz), np.concatenate(cls)
    dist = np.linalg.norm(xyz, axis=1)
    unit = xyz / dist[:, None]
    kind = upc.cls_kind(cls).astype(np.int64)
    source = upc.cls_source(cls).astype(np.int64)
    population = source * 8 + kind
    names = {int(p): (upc.SOURCES[p // 8], upc.KINDS[p % 8]) for p in np.unique(population)}
    edges = shell_edges(float(dist.max()))
    cov = density.build(unit, dist, population, kind, edges, names)
    n_target = cov.n_target / fraction
    covered = skyshells.well_covered(edges, cov.completeness, density.NSIDE, threshold=0.8)
    cic = {key: [] for key in CIC_KEYS}
    for lo, hi, cell in STANDIN_CIC_SHELLS:
        if hi > dist.max():
            break
        res = cic_mod.counts_in_cells(xyz, lo, hi, cell, centre_ok=covered)
        for key, value in zip(CIC_KEYS, (lo, hi, cell, res.sigma2, res.n_cells, res.mean_count)):
            cic[key].append(value)
        if log:
            log(f'  real counts in cells {lo}-{hi} Mpc, {cell} Mpc cells: sigma2 {res.sigma2:.3f}, '
                f'mean {res.mean_count:.2f}, {res.n_cells} cells')
    cic['cic_fraction'] = fraction
    meta = {'standin_from': str(build_dir), 'real_fraction': fraction, 'points': int(len(xyz)),
            'populations': cov.populations,
            'notes': 'stand-in interchange made by the fill builder from published web_real files; '
                     'n_target scaled to sampling fraction 1'}
    env = np.full((len(n_target), 4), np.nan)
    return _write(path, edges, cov.completeness, n_target, cov.kind_fractions, cov.observed_ratio,
                  cic, env, meta, density.NSIDE)
