"""Counts-in-cells check used to calibrate the fill's bias exponent: the
normalised variance of counts in C-Mpc cubes for 150 < r < 450 Mpc, real
DESI (inside its footprint) vs fill (same footprint mask, same shell)."""
import sys, numpy as np, healpy as hp
C = float(sys.argv[2]) if len(sys.argv) > 2 else 10.0
foot = hp.read_map('desi_footprint_nside64.fits') > 0.5
def stat(p):
    r = np.linalg.norm(p, axis=1)
    m = (r > 150) & (r < 450) & foot[hp.vec2pix(64, p[:, 0], p[:, 1], p[:, 2])]
    p = p[m]
    idx = np.floor(p / C).astype(np.int64)
    keys, cnt = np.unique(idx, axis=0, return_counts=True)
    # cells fully inside the shell and footprint: approximate with all cells whose centre qualifies
    lo, hi = idx.min(0), idx.max(0)
    g = np.stack(np.meshgrid(*[np.arange(a, b + 1) for a, b in zip(lo, hi)], indexing='ij'), -1).reshape(-1, 3)
    cen = (g + 0.5) * C
    rc = np.linalg.norm(cen, axis=1)
    ok = (rc > 150 + C) & (rc < 450 - C) & foot[hp.vec2pix(64, cen[:, 0], cen[:, 1], cen[:, 2])]
    g = g[ok]
    lut = {tuple(k): c for k, c in zip(keys, cnt)}
    n = np.array([lut.get(tuple(k), 0) for k in g], float)
    mu = n.mean()
    return mu, (n.var() - mu) / mu**2, len(n)
real = np.load('desi_xyz_sub.npy')[:, :3]
print('real   mean %.2f  sigma2 %.3f  cells %d' % stat(real))
for f in sys.argv[1].split(','):
    print('%-22s mean %.2f  sigma2 %.3f  cells %d' % ((f,) + stat(np.load(f))))
