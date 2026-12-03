"""The one cosmology of the map (docs/universe/FORMATS.md 4.2).

Flat LCDM with the Planck 2018 TT,TE,EE+lowE+lensing parameters (Planck
Collaboration VI 2020, A&A 641, A6, Table 2), photons, two massless neutrinos
and one of 0.06 eV. Every distance and time in a build comes from here; the
browser only interpolates the table this module writes into meta.json.

Why the integrals are done here with numpy and not by astropy
-------------------------------------------------------------
The model is forty lines, and those lines ARE the definition a reviewer can
read. A library call would make the numbers in every published file depend on
that library's version and defaults, and would add astropy and its own
dependencies to the pinned set that every builder imports. The model below is
the one astropy's FlatLambdaCDM evaluates (same radiation density, same
Komatsu et al. 2011 massive-neutrino fit), so the two agree to the accuracy of
the quadrature; tests/test_cosmo.py holds the 35 rows the data architect
computed with astropy 8.0 (docs/universe/work/cosmo_out.txt) and requires
agreement to every printed digit.

Quantities (z is redshift; scalars or numpy arrays in, the same shape out):
    comoving_distance(z)   Mpc, line of sight, "where it is now"
    lookback_time(z)       Gyr, how long ago the light left
    age(z)                 Gyr, age of the universe at z
    particle_horizon()     Mpc, comoving distance light has travelled since t = 0
"""

import math
from functools import lru_cache

import numpy as np

from . import frames

# --- the parameters (also written to meta.json -> cosmology) ---------------
NAME = 'Planck 2018 TT,TE,EE+lowE+lensing'
REF = 'Planck Collaboration VI 2020, A&A 641, A6'
H0 = 67.36                      # km/s/Mpc
OM = 0.3153                     # total matter today, the massive neutrino included
TCMB = 2.7255                   # K
NEFF = 3.046
M_NU_EV = (0.0, 0.0, 0.06)      # one massive neutrino, two massless
Z_LAST_SCATTERING = 1089.92     # z*

# Omega_nu h^2 for 0.06 eV (sum m_nu / 93.14 eV), rounded as in DATA-DESIGN
# 2.13: the cold-plus-baryon matter density is OM minus this.
_ONU_MASSIVE_H2 = 0.000644

# --- physical constants (SI, CODATA 2018; IAU 2012/2015 for the lengths) ---
C_KMS = 299792.458
AU_KM = 149597870.7
PC_KM = AU_KM * 648000.0 / math.pi          # 3.0856775814913673e13
MPC_KM = PC_KM * 1.0e6
JULIAN_YEAR_S = 365.25 * 86400.0
LY_KM = C_KMS * JULIAN_YEAR_S               # 9460730472580.8
GYR_S = 1.0e9 * JULIAN_YEAR_S
_G = 6.67430e-11                            # m^3 kg^-1 s^-2
_SIGMA_SB = 5.670374419e-8                  # W m^-2 K^-4
_KB_EV = 8.617333262e-5                     # eV / K

# --- derived densities ------------------------------------------------------
_h = H0 / 100.0
_H0_SI = H0 / MPC_KM                                        # 1/s
_RHO_CRIT = 3.0 * _H0_SI ** 2 / (8.0 * math.pi * _G)        # kg/m^3
_OGAMMA = 4.0 * _SIGMA_SB * TCMB ** 4 / (C_KMS * 1e3) ** 3 / _RHO_CRIT
# Neutrinos, as a multiple of the photon density (Komatsu et al. 2011, ApJS
# 192, 18, eq. 26: accurate to better than 0.1% of the neutrino density).
_NU_PREFAC = 0.22710731766                  # 7/8 (4/11)^(4/3)
_NU_P, _NU_INVP, _NU_K = 1.83, 0.54644808743, 0.3173
_TNU = 0.7137658555036082 * TCMB            # (4/11)^(1/3) Tcmb
_NU_Y = tuple(m / (_KB_EV * _TNU) for m in M_NU_EV if m > 0)
_N_MASSLESS = sum(1 for m in M_NU_EV if m == 0)


def _nu_relative(a):
    """Neutrino energy density / photon energy density at scale factor a."""
    rel = float(_N_MASSLESS)
    for y in _NU_Y:
        rel = rel + (1.0 + (_NU_K * y * a) ** _NU_P) ** _NU_INVP
    return _NU_PREFAC * (NEFF / len(M_NU_EV)) * rel


_OM_CB = OM - _ONU_MASSIVE_H2 / _h ** 2                     # cold dark matter + baryons
_ONU = _OGAMMA * float(_nu_relative(1.0))
_ODE = 1.0 - _OM_CB - _OGAMMA - _ONU                        # flat

HUBBLE_DISTANCE_MPC = C_KMS / H0
HUBBLE_TIME_GYR = MPC_KM / H0 / GYR_S


def _f(a):
    """a^2 E(a): finite and smooth on [0, 1], sqrt(radiation) at a = 0."""
    a = np.asarray(a, dtype=np.float64)
    return np.sqrt(_OGAMMA * (1.0 + _nu_relative(a)) + _OM_CB * a + _ODE * a ** 4)


def efunc(z):
    """E(z) = H(z) / H0."""
    a = 1.0 / (1.0 + np.asarray(z, dtype=np.float64))
    return _f(a) / a ** 2


# --- quadrature -------------------------------------------------------------
# Composite Gauss-Legendre in ln(a): 16 nodes on each of 64 equal panels. The
# integrands are smooth in ln(a) on the scale of an e-fold and no panel is
# wider than half of one, so the rule is exact to rounding (tests compare
# against a rule four times finer).
_GL_X, _GL_W = np.polynomial.legendre.leggauss(16)
_PANELS = 64
_A_MIN = 1.0e-13      # below this the integrands contribute < 1e-9 of anything quoted


def _integrate(integrand, a_lo, a_hi, panels=_PANELS):
    """Integral of integrand(a) da from a_lo to a_hi (arrays; a_lo >= _A_MIN)."""
    lo, hi = np.log(np.asarray(a_lo, dtype=np.float64)), np.log(np.asarray(a_hi, dtype=np.float64))
    width = (hi - lo) / panels
    left = lo[..., None] + width[..., None] * np.arange(panels)          # (..., panels)
    u = left[..., None] + width[..., None, None] * (_GL_X + 1.0) / 2.0   # (..., panels, nodes)
    a = np.exp(u)
    return (integrand(a) * a * _GL_W).sum(axis=(-1, -2)) * width / 2.0


def _scale(z):
    z = np.asarray(z, dtype=np.float64)
    if (z < 0).any() or not np.isfinite(z).all():
        raise ValueError('redshift must be finite and >= 0')
    return 1.0 / (1.0 + z)


def _out(x):
    return float(x) if np.ndim(x) == 0 else x


def comoving_distance(z):
    """Line-of-sight comoving distance, Mpc."""
    a = _scale(z)
    return _out(HUBBLE_DISTANCE_MPC * _integrate(lambda x: 1.0 / _f(x), a, np.ones_like(a)))


def lookback_time(z):
    """Time since the light left, Gyr."""
    a = _scale(z)
    return _out(HUBBLE_TIME_GYR * _integrate(lambda x: x / _f(x), a, np.ones_like(a)))


def age(z=0.0):
    """Age of the universe at redshift z, Gyr."""
    a = _scale(z)
    return _out(HUBBLE_TIME_GYR * _integrate(lambda x: x / _f(x), np.full_like(a, _A_MIN), a))


def particle_horizon() -> float:
    """Comoving distance light could have travelled since t = 0, Mpc: the
    edge of the observable universe."""
    one = np.float64(1.0)
    early = _A_MIN / float(_f(0.0))        # integrand is constant below _A_MIN
    return float(HUBBLE_DISTANCE_MPC * (early + _integrate(lambda x: 1.0 / _f(x), np.float64(_A_MIN), one)))


# IAU 2015 Resolution B3 nominal solar mass parameter. Using GM directly
# keeps G (known to only 2e-5) out of a density quoted in solar masses.
GM_SUN_M3_S2 = 1.3271244e20


def critical_density(z=0.0):
    """Critical density 3 H(z)^2 / (8 pi G) at redshift z, in solar masses
    per cubic Mpc (cluster masses such as M500 are quoted against it)."""
    hubble = _H0_SI * efunc(1.0 / _scale(z) - 1.0)                # 1/s
    per_m3 = 3.0 * hubble ** 2 / (8.0 * math.pi * GM_SUN_M3_S2)   # solar masses per m^3
    return _out(per_m3 * (MPC_KM * 1.0e3) ** 3)


def redshift_at_comoving_distance(d_mpc):
    """Inverse of comoving_distance, for 0 <= d <= D_C(z = 1100)."""
    d = np.asarray(d_mpc, dtype=np.float64)
    table = distance_table()
    zs, ds = np.array(table['z']), np.array(table['dc_Mpc'])
    if (d < 0).any() or (d > ds[-1]).any():
        raise ValueError(f'distance outside 0..{ds[-1]} Mpc')
    z = np.interp(d, ds, zs)
    for _ in range(4):      # Newton: dD/dz = D_H / E(z)
        z = np.maximum(z - (comoving_distance(z) - d) * efunc(z) / HUBBLE_DISTANCE_MPC, 0.0)
    return _out(z)


# --- the published numbers --------------------------------------------------

def _sig(x: float, digits: int = 7) -> float:
    """x rounded to `digits` significant digits (so the JSON is short and the
    same on every machine)."""
    return float(f'{x:.{digits - 1}e}')


TABLE_ROWS = 600
TABLE_Z_MIN, TABLE_Z_MAX = 1.0e-4, 1100.0


@lru_cache(maxsize=None)
def _table(rows: int):
    z = [0.0] + [_sig(v, 6) for v in np.logspace(math.log10(TABLE_Z_MIN), math.log10(TABLE_Z_MAX), rows - 1)]
    za = np.array(z)
    return {
        'z': z,
        'dc_Mpc': [0.0] + [_sig(v) for v in comoving_distance(za[1:])],
        'lookback_Gyr': [0.0] + [_sig(v) for v in lookback_time(za[1:])],
        'age_Gyr': [_sig(v) for v in age(za)],
    }


def distance_table(rows: int = TABLE_ROWS) -> dict:
    """meta.json -> distance_table: `rows` rows, the first at z = 0 and the
    rest log-spaced from 1e-4 to 1100, each column rounded to 7 significant
    digits (z to 6). The stored z is the z the other columns were computed
    at."""
    t = _table(rows)
    return {k: list(v) for k, v in t.items()}


def summary() -> dict:
    """meta.json -> cosmology."""
    return {
        'name': NAME, 'H0': H0, 'Om': OM, 'Tcmb': TCMB, 'Neff': NEFF, 'mnu_eV': sum(M_NU_EV),
        'flat': True,
        'age_Gyr': round(age(0.0), 3),
        'z_last_scattering': Z_LAST_SCATTERING,
        'D_last_scattering_Mpc': round(comoving_distance(Z_LAST_SCATTERING), 1),
        'D_particle_horizon_Mpc': round(particle_horizon(), 1),
        'ref': REF,
    }


# --- redshift frames --------------------------------------------------------
# The Sun's motion against the microwave background (Planck Collaboration I
# 2020, A&A 641, A1): 369.82 km/s toward Galactic (l, b) = (264.021, 48.253).
CMB_DIPOLE_KMS = 369.82
_CMB_APEX = frames.from_frame(frames.ICRS_TO_GALACTIC, frames.unit_vector(*frames.CMB_APEX_GALACTIC))


def z_hel_to_cmb(z_hel, ra_deg, dec_deg):
    """Heliocentric redshift -> redshift in the microwave-background rest
    frame: (1 + z_cmb) = (1 + z_hel)(1 + v.n / c). DATA-DESIGN 2.6 step 3."""
    cos_angle = frames.unit_vector(ra_deg, dec_deg) @ _CMB_APEX
    return _out((1.0 + np.asarray(z_hel, dtype=np.float64)) * (1.0 + CMB_DIPOLE_KMS * cos_angle / C_KMS) - 1.0)


# Largest change z_hel_to_cmb can make, as a fraction of (1 + z).
CMB_FRAME_MAX_SHIFT = CMB_DIPOLE_KMS / C_KMS
