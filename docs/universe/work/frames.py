import numpy as np, astropy.units as u
from astropy.coordinates import SkyCoord, ICRS, Galactic, Supergalactic, BarycentricMeanEcliptic, CartesianRepresentation
np.set_printoptions(precision=13, suppress=False)
def mat(to):
    m = []
    for v in np.eye(3):
        c = SkyCoord(CartesianRepresentation(*v), frame=ICRS).transform_to(to)
        m.append(c.cartesian.xyz.value)
    return np.array(m).T   # columns = images of ICRS axes -> M @ v_icrs = v_frame
G = mat(Galactic()); SG = mat(Supergalactic()); E = mat(BarycentricMeanEcliptic(equinox='J2000'))
print('ICRS->Galactic (rows = galactic unit vectors in ICRS)\n', G)
print('ICRS->Supergalactic\n', SG)
print('ICRS->Ecliptic J2000\n', E)
for name, l, b in (('Galactic centre', 0, 0), ('NGP', 0, 90), ('SGP north (SGB=90)', None, None)):
    if l is None: continue
    c = SkyCoord(l=l*u.deg, b=b*u.deg, frame='galactic').icrs
    print(name, c.ra.deg, c.dec.deg)
c = SkyCoord(sgl=0*u.deg, sgb=90*u.deg, frame='supergalactic').icrs; print('north supergalactic pole RA/Dec', c.ra.deg, c.dec.deg)
cmb = SkyCoord(l=264.021*u.deg, b=48.253*u.deg, frame='galactic').icrs; print('CMB dipole apex RA/Dec', cmb.ra.deg, cmb.dec.deg)
# ISM inflow (IBEX) ecliptic lon 255.7 lat 5.1 -> ICRS
from astropy.coordinates import BarycentricMeanEcliptic as BME
c = SkyCoord(lon=255.7*u.deg, lat=5.1*u.deg, frame=BME(equinox='J2000')).icrs; print('heliosphere upwind RA/Dec', c.ra.deg, c.dec.deg)
