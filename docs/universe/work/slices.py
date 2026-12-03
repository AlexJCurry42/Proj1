"""Side-by-side slab: real DESI DR1 (shipped 3M subsample) vs the 2LPT fill
prototype sampled to the same n(r). Equatorial slab |Z| < H Mpc, r < R."""
import sys, numpy as np, matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
H, R = 12.0, 480.0
real = np.load('desi_xyz_sub.npy')
fill = np.load(sys.argv[1])
fig, ax = plt.subplots(1, 2, figsize=(14, 7.4), facecolor='black')
for a, (pts, title) in zip(ax, ((real[:, :3], 'REAL: DESI DR1 (app subsample, 3 M of ~15 M)'),
                                (fill, 'SIMULATED: 2LPT lightcone, same n(r), 512^3 / 1000 Mpc'))):
    m = (np.abs(pts[:, 2]) < H) & (np.hypot(pts[:, 0], pts[:, 1]) < R)
    a.scatter(pts[m, 0], pts[m, 1], s=0.35, c='#ffe6b3' if 'REAL' in title else '#9ecbff', lw=0, alpha=0.9)
    a.set_facecolor('black'); a.set_aspect('equal'); a.set_xlim(-R, R); a.set_ylim(-R, R)
    a.set_title(f'{title}\n{m.sum():,} points in |Z|<{H:.0f} Mpc', color='white', fontsize=10)
    a.plot(0, 0, '+', color='red', ms=8)
    a.tick_params(colors='gray'); [s.set_color('gray') for s in a.spines.values()]
    a.set_xlabel('X (Mpc, towards RA 0h)', color='gray'); a.set_ylabel('Y (Mpc, towards RA 6h)', color='gray')
plt.tight_layout()
plt.savefig(sys.argv[2], dpi=110, facecolor='black')
print('wrote', sys.argv[2])
