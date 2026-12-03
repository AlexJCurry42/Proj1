"""Measure the shipped DESI DR1 subsample (data/desi_web.bin, DSW2) to size the
v119 data: sky footprint, n(r), per-tier counts, and the fill volume.
Usage: python desi_stats.py <path to desi_web.bin> <outdir>"""
import sys, struct, json, time
import numpy as np, healpy as hp

path, out = sys.argv[1], sys.argv[2]
buf = open(path, 'rb').read()
magic, n, ox, oy, oz, step, posbytes = struct.unpack('<4sIffffI', buf[:28])
assert magic == b'DSW2'
b = np.frombuffer(buf, np.uint8, posbytes, 28)
# vectorised varint decode
cont = (b & 0x80) != 0
ends = np.nonzero(~cont)[0]
starts = np.concatenate([[0], ends[:-1] + 1])
vals = np.zeros(len(ends), np.int64)
maxlen = (ends - starts).max() + 1
for k in range(maxlen):
    idx = starts + k
    ok = idx <= ends
    vals[ok] |= (b[idx[ok]].astype(np.int64) & 0x7f) << (7 * k)
d = (vals >> 1) ^ -(vals & 1)
q = np.cumsum(d.reshape(-1, 3), axis=0)
assert len(q) == n
bits = np.frombuffer(buf, np.uint8, (n + 7) // 8, 28 + posbytes)
qso = np.unpackbits(bits, bitorder='little')[:n].astype(bool)
xyz = np.array([ox, oy, oz]) + q * step
r = np.linalg.norm(xyz, axis=1)
print(f'decoded {n} points, step {step:.4f} Mpc, quasars {qso.mean():.3f}, r range {r.min():.1f}-{r.max():.1f} Mpc')

NSIDE = 64
pix = hp.vec2pix(NSIDE, xyz[:, 0], xyz[:, 1], xyz[:, 2])
cnt = np.bincount(pix, minlength=hp.nside2npix(NSIDE))
# Footprint: pixels holding at least 20% of the median occupied-pixel count.
occ = cnt[cnt > 0]
thr = 0.2 * np.median(occ)
foot = cnt >= thr
fsky = foot.mean()
print(f'NSIDE {NSIDE}: occupied pixels {np.mean(cnt>0):.3f} of sky, footprint (>=20% median) {fsky:.3f} = {fsky*41252.96:.0f} deg2')

# Galactic latitude of footprint
theta, phi = hp.pix2ang(NSIDE, np.arange(len(cnt)))
rot = hp.Rotator(coord=['C', 'G'])
tg, pg = rot(theta, phi)
bgal = 90 - np.degrees(tg)
print(f'footprint |b|<10 deg fraction: {np.mean(np.abs(bgal[foot])<10):.3f}')

# n(r) inside the footprint for galaxies and quasars, per Mpc^3, scaled to the full catalogue
edges = np.concatenate([np.arange(0, 1000, 25), np.arange(1000, 7100, 100)])
infoot = foot[pix]
res = []
for lab, m in (('gal', ~qso & infoot), ('qso', qso & infoot)):
    h, _ = np.histogram(r[m], edges)
    vol = 4/3*np.pi*(edges[1:]**3 - edges[:-1]**3) * fsky
    res.append(h / vol)
ngal, nqso = res
np.savetxt(f'{out}/desi_nr.txt', np.c_[edges[:-1], edges[1:], ngal, nqso], fmt='%.1f %.1f %.4e %.4e',
           header='r_lo r_hi n_gal n_qso [per Mpc^3, in shipped 3M subsample, inside footprint]')
for lo, hi, a, q_ in zip(edges[:-1], edges[1:], ngal, nqso):
    if lo in (0, 100, 200, 400, 600, 800, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 6000, 7000):
        print(f'  r {lo:5.0f}-{hi:5.0f}: n_gal {a:.2e}  n_qso {q_:.2e} /Mpc^3  mean spacing gal {a**-(1/3) if a>0 else 0:6.1f} Mpc')

# The volume the fill must cover, at DESI-like display density, outside the footprint (DESI only).
shell_vol_full = 4/3*np.pi*(edges[1:]**3 - edges[:-1]**3)
n_fill_desi_only = np.sum((ngal + nqso) * shell_vol_full * (1 - fsky))
print(f'fill points needed at shipped-subsample density, DESI-only coverage, r<{edges[-1]:.0f}: {n_fill_desi_only/1e6:.2f} M (for {n/1e6:.1f} M real)')
json.dump({'n': int(n), 'fsky': float(fsky), 'deg2': float(fsky*41252.96), 'fill_over_real': float(n_fill_desi_only/n)},
          open(f'{out}/desi_stats.json', 'w'), indent=1)
hp.write_map(f'{out}/desi_footprint_nside64.fits', foot.astype(np.float32), overwrite=True, dtype=np.float32)
np.save(f'{out}/desi_xyz_sub.npy', np.c_[xyz, qso][::1].astype(np.float32))
