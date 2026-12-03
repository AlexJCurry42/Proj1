import numpy as np, astropy.units as u
from astropy.cosmology import FlatLambdaCDM, Planck18
from scipy.integrate import quad
c = FlatLambdaCDM(H0=67.36, Om0=0.3153-0.000644/0.6736**2, Tcmb0=2.7255, Neff=3.046, m_nu=[0, 0, 0.06]*u.eV,
                  Ob0=0.02237/0.6736**2, name='P18-TTTEEE+lowE+lensing')
c_norad = FlatLambdaCDM(H0=67.36, Om0=0.3153)
GLY = (1*u.Gpc).to(u.lyr).value/1e9
print('Gly per Gpc', GLY)
print('age', c.age(0))
d = c.comoving_distance(1089.92); print('D_C(z*)', d, d.to(u.Glyr))
def inv(z): return 1/c.efunc(z)
DH = 299792.458/67.36
dz = DH*quad(inv, 0, 1089.92, limit=500)[0]
ph = dz + DH*quad(inv, 1089.92, 1e9, limit=500)[0]
print('D_C(z*) quad', dz, ' particle horizon Mpc', ph, 'Gly', ph/1000*GLY)
print('Planck18 astropy (+BAO col) D_C(z*)', Planck18.comoving_distance(1089.92), Planck18.age(0), Planck18.comoving_distance(1089.92).to(u.Glyr))
print('no-radiation vs full at z=3.5 / 8:', c_norad.comoving_distance(3.5), c.comoving_distance(3.5), c_norad.comoving_distance(8.13), c.comoving_distance(8.13))
print('r*/theta*', 144.43/0.0104110)
for z in [0.0023, 0.0043, 0.0179, 0.0231, 0.048, 0.073, 0.1, 0.2, 0.5, 0.8, 1, 1.71, 1.98, 2, 2.45, 2.51, 3, 3.5, 4.31, 5, 5.72, 6, 6.2, 7, 7.64, 7.88, 8.13, 8.2, 9.4, 10, 10.6, 14.32, 14.44, 20, 1089.92]:
    D = c.comoving_distance(z)
    print(f"z={z:<8} D_C={D.value:9.1f} Mpc = {D.to(u.Glyr).value:7.3f} Gly  lookback={c.lookback_time(z).value:6.3f} Gyr  age={c.age(z).to(u.Myr).value:8.1f} Myr")
