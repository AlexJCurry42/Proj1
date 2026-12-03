"""The one place where the clusters / landmarks / structures builders touch the
shared foundation (cosmology, frames, units, the JSON layer envelope).

TEMPORARY INTERNALS. The foundation package (tools/universe/cosmo.py,
frames.py, meta.py) is being written in parallel. Until it is merged, the
functions below implement the minimum of DATA-DESIGN.md Part A and Appendix A
themselves, with astropy, using exactly the call the data architect used in
docs/universe/work/cosmo.py so the numbers agree with DATA-DESIGN.md 2.14.
When the foundation lands, each function body marked TEMPORARY becomes a call
into it and this notice goes; no other builder module needs to change.
"""

from __future__ import annotations

import math

import numpy as np

# --- Cosmology: Planck 2018 TT,TE,EE+lowE+lensing (Planck Collaboration VI
# 2020, A&A 641, A6, Table 2), as fixed in DATA-DESIGN.md A2 and Appendix A.
H0_KM_S_MPC = 67.36
OMEGA_M = 0.3153                 # total matter, including the massive neutrino
OMEGA_B_H2 = 0.02237
T_CMB_K = 2.7255
N_EFF = 3.046
M_NU_EV = (0.0, 0.0, 0.06)
# Omega_nu h^2 for one 0.06 eV neutrino = 0.06 / 93.14 eV (Planck 2018 VI, sec. 2).
OMEGA_NU_H2 = 0.000644
Z_LAST_SCATTERING = 1089.92      # Planck 2018 VI, Table 2 (z*)
COSMOLOGY_NAME = "Planck 2018 TT,TE,EE+lowE+lensing"
COSMOLOGY_REF = "Planck Collaboration VI 2020, A&A 641, A6"

# --- Constants (DATA-DESIGN.md A1).
C_KM_S = 299792.458
MLY_PER_MPC = 3.261563777        # million light-years per megaparsec
KM_PER_AU = 149597870.7          # IAU 2012
KM_PER_PC = 30856775814913.673   # IAU 2015
KM_PER_LY = 9460730472580.8      # Julian year x c

# --- The Sun's motion against the microwave background (Planck Collaboration
# I 2020, A&A 641, A1): 369.82 km/s toward (l, b) = (264.021, 48.253) deg,
# which is RA 167.942, Dec -6.944 (DATA-DESIGN.md 2.6 step 3, Appendix B).
CMB_DIPOLE_KM_S = 369.82
CMB_APEX_RA_DEG = 167.942
CMB_APEX_DEC_DEG = -6.944

# --- Envelope vocabulary (CONTRACT-UPDATES.md U6; DATA-DESIGN.md A1).
FRAME = "ICRS"
ORIGIN = "SSB"
ENVELOPE_FIELDS = ("layer", "count", "unit", "frame", "origin", "simulated",
                   "source", "license", "credit_ids", "build", "items")

_cosmo = None


def _cosmology():
    """TEMPORARY: the A2 cosmology as an astropy object (built once)."""
    global _cosmo
    if _cosmo is None:
        import astropy.units as u
        from astropy.cosmology import FlatLambdaCDM
        h = H0_KM_S_MPC / 100.0
        _cosmo = FlatLambdaCDM(
            H0=H0_KM_S_MPC,
            # astropy adds the massive neutrino itself, so it is taken out of
            # Om0 here to keep the total at Planck's 0.3153.
            Om0=OMEGA_M - OMEGA_NU_H2 / h**2,
            Tcmb0=T_CMB_K, Neff=N_EFF, m_nu=list(M_NU_EV) * u.eV,
            Ob0=OMEGA_B_H2 / h**2)
    return _cosmo


def comoving_distance_mpc(z):
    """Line-of-sight comoving distance D_C in Mpc. TEMPORARY body."""
    return np.asarray(_cosmology().comoving_distance(np.asarray(z, float)).value)


def lookback_gyr(z):
    """Lookback time in Gyr. TEMPORARY body."""
    return np.asarray(_cosmology().lookback_time(np.asarray(z, float)).value)


def age_gyr(z):
    """Age of the universe at redshift z, in Gyr. TEMPORARY body."""
    return np.asarray(_cosmology().age(np.asarray(z, float)).value)


def critical_density_msun_mpc3(z):
    """Critical density at z in solar masses per cubic Mpc. TEMPORARY body."""
    import astropy.units as u
    rho = _cosmology().critical_density(np.asarray(z, float))
    return np.asarray(rho.to(u.Msun / u.Mpc**3).value)


def particle_horizon_mpc() -> float:
    """Comoving distance light could have travelled since t = 0. TEMPORARY body.

    Integrated in two pieces as in docs/universe/work/cosmo.py: to z* with
    astropy, then z* to 1e9 by quadrature (the remainder above 1e9 is
    below 0.01 Mpc).
    """
    from scipy.integrate import quad
    cosmo = _cosmology()
    hubble_distance = C_KM_S / H0_KM_S_MPC
    near = float(cosmo.comoving_distance(Z_LAST_SCATTERING).value)
    far = hubble_distance * quad(lambda z: 1.0 / cosmo.efunc(z),
                                 Z_LAST_SCATTERING, 1e9, limit=500)[0]
    return near + far


def unit_vector(ra_deg, dec_deg):
    """ICRS unit vector(s): +X to RA 0, +Y to RA 90, +Z to the north pole (A1)."""
    ra = np.radians(np.asarray(ra_deg, float))
    dec = np.radians(np.asarray(dec_deg, float))
    return np.stack([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra),
                     np.sin(dec)], axis=-1)


def xyz_from_radec(ra_deg, dec_deg, distance):
    """Cartesian position(s) in the unit of `distance`, ICRS axes (A1)."""
    return unit_vector(ra_deg, dec_deg) * np.asarray(distance, float)[..., None]


def separation_deg(ra1, dec1, ra2, dec2):
    """Great-circle separation in degrees (haversine: exact at small angles)."""
    ra1, dec1, ra2, dec2 = (np.radians(np.asarray(v, float))
                            for v in (ra1, dec1, ra2, dec2))
    a = (np.sin((dec2 - dec1) / 2) ** 2
         + np.cos(dec1) * np.cos(dec2) * np.sin((ra2 - ra1) / 2) ** 2)
    return np.degrees(2 * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0))))


def z_cmb_from_heliocentric(ra_deg, dec_deg, z_hel):
    """Redshift in the microwave-background rest frame (DATA-DESIGN.md 2.6.3).

    (1 + z_CMB) = (1 + z_hel)(1 + v.n/c). The web layer applies the same
    correction, so a labelled cluster sits on its own galaxies.
    """
    apex = unit_vector(CMB_APEX_RA_DEG, CMB_APEX_DEC_DEG)
    cosine = unit_vector(ra_deg, dec_deg) @ apex
    return (1.0 + np.asarray(z_hel, float)) * (1.0 + CMB_DIPOLE_KM_S / C_KM_S * cosine) - 1.0


def json_envelope(layer: str, items: list, *, unit: str, source: str,
                  license: str, credit_ids: list, build: str,
                  extras: dict | None = None) -> dict:
    """The shared JSON-layer envelope (CONTRACT-UPDATES.md U6). TEMPORARY body.

    `extras` are additional top-level fields, which U2 says readers tolerate
    and preserve; they may not shadow a required field.
    """
    envelope = {"layer": layer, "count": len(items), "unit": unit,
                "frame": FRAME, "origin": ORIGIN, "simulated": False,
                "source": source, "license": license,
                "credit_ids": list(credit_ids), "build": build}
    for key, value in (extras or {}).items():
        if key in ENVELOPE_FIELDS:
            raise ValueError(f"extra field {key!r} shadows an envelope field")
        envelope[key] = value
    envelope["items"] = items
    return envelope


def round_sig(value: float, digits: int) -> float:
    """Round to significant digits (for shipped JSON; keeps files small)."""
    if value == 0 or not math.isfinite(value):
        return value
    return round(value, digits - 1 - int(math.floor(math.log10(abs(value)))))
