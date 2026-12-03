"""The one place where the clusters and landmarks builders touch the shared
foundation (tools/universe: cosmology, frames, the JSON layer envelope).
Thin wrappers, so the builders keep one small import surface."""

from __future__ import annotations

import math

import numpy as np

from tools.universe import cosmo, frames, jsonlayer

Z_LAST_SCATTERING = cosmo.Z_LAST_SCATTERING
COSMOLOGY_NAME = cosmo.NAME
COSMOLOGY_REF = cosmo.REF
MLY_PER_MPC = cosmo.MPC_KM / cosmo.LY_KM / 1e6       # million light-years per Mpc


def comoving_distance_mpc(z):
    return np.asarray(cosmo.comoving_distance(np.asarray(z, float)))


def lookback_gyr(z):
    return np.asarray(cosmo.lookback_time(np.asarray(z, float)))


def age_gyr(z):
    return np.asarray(cosmo.age(np.asarray(z, float)))


def critical_density_msun_mpc3(z):
    return np.asarray(cosmo.critical_density(np.asarray(z, float)))


def particle_horizon_mpc() -> float:
    return float(cosmo.particle_horizon())


def unit_vector(ra_deg, dec_deg):
    return frames.unit_vector(np.asarray(ra_deg, float), np.asarray(dec_deg, float))


def xyz_from_radec(ra_deg, dec_deg, distance):
    return frames.radec_to_xyz(np.asarray(ra_deg, float), np.asarray(dec_deg, float), distance)


def separation_deg(ra1, dec1, ra2, dec2):
    return frames.angular_separation_deg(np.asarray(ra1, float), np.asarray(dec1, float),
                                         np.asarray(ra2, float), np.asarray(dec2, float))


def z_cmb_from_heliocentric(ra_deg, dec_deg, z_hel):
    """Redshift in the microwave-background frame, as the web layer uses."""
    return np.asarray(cosmo.z_hel_to_cmb(z_hel, ra_deg, dec_deg))


def write_layer(path, layer: str, items: list, *, source: str, license: str,
                credit_ids: list, build: str, extra: dict | None = None) -> dict:
    """Write a JSON layer in the shared envelope (CONTRACT-UPDATES.md U6);
    the foundation checks it against the layer's schema first."""
    return jsonlayer.write_layer(path, layer, items, source=source, license=license,
                                 credit_ids=list(credit_ids), build=build, extra=extra)


def round_sig(value: float, digits: int) -> float:
    """Round to significant digits (for shipped JSON; keeps files small)."""
    if value == 0 or not math.isfinite(value):
        return value
    return round(value, digits - 1 - int(math.floor(math.log10(abs(value)))))
