"""Feasibility prototype for the simulated fill: a 2LPT lightcone from a
Planck-2018 linear power spectrum, with structure GROWING with lookback
(each particle displaced by D(z) of its own comoving distance from the
observer at the box centre), then sampled to a target number density n(r)
with a simple density-dependent bias. Measures time and peak memory.

usage: python lpt_fill.py NGRID BOX_MPC SEED OUTPREFIX [nr_file]
"""
import sys, time, resource, json
import numpy as np, scipy.fft as fft
import camb
from astropy.cosmology import FlatLambdaCDM
import astropy.units as u

N, L, seed, outp = int(sys.argv[1]), float(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
nr_file = sys.argv[5] if len(sys.argv) > 5 else None
t0 = time.time()
h = 0.6736
cos = FlatLambdaCDM(H0=67.36, Om0=0.3153 - 0.000644 / h**2, Tcmb0=2.7255, Neff=3.046, m_nu=[0, 0, 0.06] * u.eV, Ob0=0.02237 / h**2)

# Linear P(k) at z=0 from CAMB (Planck 2018 TT,TE,EE+lowE+lensing).
pars = camb.set_params(H0=67.36, ombh2=0.02237, omch2=0.1200, mnu=0.06, omk=0, tau=0.0544, As=2.0989e-9, ns=0.9649,
                       WantTransfer=True, kmax=20.0)
pars.set_matter_power(redshifts=[0.0], kmax=20.0)
res = camb.get_results(pars)
kh, _, pk = res.get_matter_power_spectrum(minkh=1e-4, maxkh=20, npoints=800)
k_mpc = kh * h                     # 1/Mpc
p_mpc = pk[0] / h**3               # Mpc^3
sigma8 = res.get_sigma8_0()
t_camb = time.time() - t0

# Growth factor D(z) normalised to 1 today (linear, from the same cosmology).
zg = np.linspace(0, 20, 2001)
a = 1 / (1 + zg)
def growth(aa):
    from scipy.integrate import quad
    E = lambda x: cos.efunc(1 / x - 1)
    return 2.5 * cos.Om0 * E(aa) * quad(lambda x: 1 / (x * E(x))**3, 1e-8, aa)[0]
D = np.array([growth(x) for x in a]); D /= D[0]
rg = cos.comoving_distance(zg).value

rng = np.random.default_rng(seed)
kf = 2 * np.pi / L
kx = fft.fftfreq(N, 1 / N) * kf
kz = fft.rfftfreq(N, 1 / N) * kf
KX, KY, KZ = np.meshgrid(kx, kx, kz, indexing='ij', sparse=True)
K2 = (KX**2 + KY**2 + KZ**2).astype(np.float32)
K2[0, 0, 0] = 1
# White noise -> delta_k with P(k)
wn = rng.standard_normal((N, N, N), dtype=np.float32)
dk = fft.rfftn(wn, workers=-1); del wn
amp = np.sqrt(np.interp(np.sqrt(K2), k_mpc, p_mpc, left=0, right=0) / L**3).astype(np.float32) * N**1.5
dk *= amp; del amp
dk[0, 0, 0] = 0
t_ic = time.time() - t0

def grad_field(comp_k):
    return fft.irfftn(comp_k, s=(N, N, N), workers=-1).astype(np.float32)

# Zel'dovich displacement psi1 = -i k / k^2 delta_k (sign: x = q + psi)
psi1 = []
for Ki in (KX, KY, KZ):
    psi1.append(grad_field(1j * Ki / K2 * dk))
# 2LPT source from phi_ij = k_i k_j / k^2 delta_k
def phi(Ki, Kj):
    return grad_field(-(Ki * Kj) / K2 * dk)
p11 = phi(KX, KX); p22 = phi(KY, KY); S = p11 * p22
p33 = phi(KZ, KZ); S += p11 * p33 + p22 * p33; del p11, p22, p33
for Ki, Kj in ((KX, KY), (KX, KZ), (KY, KZ)):
    pij = phi(Ki, Kj); S -= pij * pij; del pij
Sk = fft.rfftn(S, workers=-1); del S
psi2 = []
for Ki in (KX, KY, KZ):
    psi2.append(grad_field(1j * Ki / K2 * Sk))
del Sk, dk
t_lpt = time.time() - t0

# Lagrangian grid; observer at the box centre. Growth per particle.
cell = L / N
g = (np.arange(N, dtype=np.float32) + 0.5) * cell - L / 2
qx, qy, qz = np.meshgrid(g, g, g, indexing='ij')
r_q = np.sqrt(qx**2 + qy**2 + qz**2)
Dq = np.interp(r_q, rg, D).astype(np.float32)
D2q = (-3 / 7 * Dq**2 * 1.0).astype(np.float32)   # Omega_m^-1/143 ~ 1 correction ignored
pos = np.empty((N**3, 3), np.float32)
for i, (qq, p1, p2) in enumerate(((qx, psi1[0], psi2[0]), (qy, psi1[1], psi2[1]), (qz, psi1[2], psi2[2]))):
    pos[:, i] = (qq + Dq * p1 + D2q * p2).ravel()
del psi1, psi2, qx, qy, qz
pos = (pos + L / 2) % L - L / 2      # periodic wrap
t_pos = time.time() - t0

# Evolved density at each particle via CIC on the grid, smoothed by one cell.
idx = np.floor((pos + L / 2) / cell).astype(np.int64) % N
flat = (idx[:, 0] * N + idx[:, 1]) * N + idx[:, 2]
rho = np.bincount(flat, minlength=N**3).astype(np.float32).reshape(N, N, N)
rk = fft.rfftn(rho, workers=-1)
rk *= np.exp(-0.5 * K2 * (1.5 * cell)**2)
rho = fft.irfftn(rk, s=(N, N, N), workers=-1); del rk
dens = rho.ravel()[flat]; del rho, flat
dens /= dens.mean()

# Target n(r): from the measured DESI n(r) (shipped subsample) if given, else uniform 1e-3/Mpc^3.
r = np.linalg.norm(pos, axis=1)
if nr_file:
    t = np.loadtxt(nr_file)
    rc = 0.5 * (t[:, 0] + t[:, 1]); ntar = np.interp(r, rc, t[:, 2] + t[:, 3])
else:
    ntar = np.full_like(r, 1e-3)
import os; bias_alpha = float(os.environ.get("ALPHA", "1.6"))
w = np.clip(dens, 0, None) ** bias_alpha
w /= w.mean()
mean_n = N**3 / L**3
prob = np.clip(ntar / mean_n * w, 0, 1)
keep = rng.random(len(prob)) < prob
pts = pos[keep]
t_all = time.time() - t0
peak_gb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1e6
stats = dict(N=N, L=L, cell=cell, sigma8=float(sigma8), points=int(keep.sum()), t_camb=round(t_camb, 1), t_ic=round(t_ic, 1),
             t_lpt=round(t_lpt, 1), t_pos=round(t_pos, 1), t_total=round(t_all, 1), peak_rss_gb=round(peak_gb, 2),
             disp_rms_mpc_z0=float(np.sqrt(np.mean((pos[:1000000] * 0)**2))))
print(json.dumps(stats))
np.save(outp + '_pts.npy', pts.astype(np.float32))
json.dump(stats, open(outp + '_stats.json', 'w'))
