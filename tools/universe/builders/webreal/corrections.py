"""Redshift to position: rest-frame corrections and the distance models.

Three ways of turning a heliocentric redshift into a distance are implemented,
because the project manager asked for the choice to be made by measurement
(scored in `flowscore`), not by the design's "CMB frame everywhere":

  cmb      the design as written (DATA-DESIGN.md 2.6 step 3): CMB-frame redshift
  lg       Local Group frame at low velocity, blending into `cmb`
  mould    the multi-attractor flow model of Mould et al. 2000 (ApJ 529, 786,
           appendix A: Local Group motion plus infall to Virgo, the Great
           Attractor and Shapley; the model NED uses), blending into `cmb`

Each low-velocity model hands over to the CMB-frame distance linearly in
CMB-frame velocity between BLEND_KMS[0] and BLEND_KMS[1], so the adopted
distance is continuous (no seam). Velocities are c*z in km/s, the convention
the published corrections are written in.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from . import adapter

C_KMS = adapter.C_KMS

# The Sun's velocity relative to the CMB: 369.82 km/s toward Galactic
# (l, b) = (264.021, 48.253) deg (Planck Collaboration I 2020, A&A 641, A1).
SUN_CMB_KMS = 369.82
SUN_CMB_LB = (264.021, 48.253)

# The Sun's velocity relative to the Local Group as used by Mould et al. 2000,
# eq. A1 (from Yahil, Tammann & Sandage 1977, ApJ 217, 903):
#   V_LG = V_hel - 79 cos l cos b + 296 sin l cos b - 36 sin b   [km/s]
LG_TERMS_KMS = (-79.0, 296.0, -36.0)


@dataclass(frozen=True)
class Attractor:
    """One attractor of the Mould et al. 2000 model (their table A1)."""
    name: str
    ra_deg: float          # J2000
    dec_deg: float
    v_lg_kms: float        # the attractor's own Local Group frame velocity
    v_fid_kms: float       # the Local Group's infall velocity toward it
    core_deg: float        # angular radius of the "triple-valued" core
    core_kms: tuple[float, float]  # LG-frame velocity range of the core


# VERIFIED against the paper's own source (arXiv astro-ph/9909260, file
# taba1.tex, read by probe run 47204501403): Table A1 gives B1950 positions
# Virgo 12h28m19s +12d40', GA 13h20m00s -44d00', Shapley 13h30m00s -31d00'
# (converted to ICRS with astropy FK4 -> ICRS: below), LG-frame velocities
# 957, 4,380 and 13,600 km/s, V_fid 200, 400 and 85 km/s, core radii 10, 10
# and 12 deg and core velocity ranges -600 to 2,300, 2,600 to 6,600 and
# 10,000 to 16,000 km/s; the text sets gamma = 2 and the Local Group frame by
# Yahil, Tammann & Sandage (eq. A1, LG_TERMS_KMS above). (NED's velocity
# calculator help page lists only single apex vectors, not this model.)
ATTRACTORS = (
    Attractor('Virgo', 187.712, 12.391, 957.0, 200.0, 10.0, (-600.0, 2300.0)),
    Attractor('Great Attractor', 200.735, -44.261, 4380.0, 400.0, 10.0, (2600.0, 6600.0)),
    Attractor('Shapley', 203.206, -31.257, 13600.0, 85.0, 12.0, (10000.0, 16000.0)),
)
GAMMA = 2.0

# Hand-over from a low-velocity model to the CMB-frame distance, in CMB-frame
# km/s (about 37 to 74 Mpc): beyond the Local Supercluster, where the bulk
# flows these models describe are within the CMB-frame scatter.
BLEND_KMS = (2500.0, 5000.0)

MODELS = ('cmb', 'lg', 'mould')


def _apex_unit(l_deg: float, b_deg: float) -> np.ndarray:
    return adapter.galactic_to_icrs_unit(l_deg, b_deg)


def cmb_redshift(z_hel: np.ndarray, unit: np.ndarray) -> np.ndarray:
    """(1 + z_CMB) = (1 + z_hel)(1 + v.n/c): DATA-DESIGN.md 2.6 step 3."""
    v_los = unit @ (_apex_unit(*SUN_CMB_LB) * SUN_CMB_KMS)
    return (1.0 + z_hel) * (1.0 + v_los / C_KMS) - 1.0


def lg_velocity_offset(unit: np.ndarray) -> np.ndarray:
    """V_LG - V_hel in km/s for ICRS unit vectors (Mould et al. 2000 eq. A1)."""
    l_deg, b_deg = adapter.galactic_lb(unit)
    l, b = np.radians(l_deg), np.radians(b_deg)
    a, c, d = LG_TERMS_KMS
    return a * np.cos(l) * np.cos(b) + c * np.sin(l) * np.cos(b) + d * np.sin(b)


def mould_velocity(v_lg: np.ndarray, unit: np.ndarray) -> np.ndarray:
    """Flow-corrected ("cosmic") velocity of Mould et al. 2000, appendix A.

    V_cosmic = V_LG + sum over attractors of
        V_fid cos(theta) + V_fid (V_o - V_a cos(theta)) / r_0a * (r_0a / V_a)^(1 - gamma)
    with r_0a = sqrt(V_o^2 + V_a^2 - 2 V_o V_a cos(theta)): the Local Group's
    own infall (first term) plus the object's infall projected on the line of
    sight (second term), for an infall speed falling as r^(1-gamma). Objects in
    an attractor's triple-valued core take the attractor's velocity.
    """
    v_lg = np.asarray(v_lg, dtype=np.float64)
    v_cosmic = v_lg.copy()
    in_core = np.zeros(len(v_lg), dtype=bool)
    for att in ATTRACTORS:
        a_unit = adapter.unit_vectors(np.array([att.ra_deg]), np.array([att.dec_deg]))[0]
        cos_t = np.clip(unit @ a_unit, -1.0, 1.0)
        r0a = np.sqrt(np.maximum(v_lg ** 2 + att.v_lg_kms ** 2 - 2 * v_lg * att.v_lg_kms * cos_t, 1.0))
        v_cosmic += att.v_fid_kms * cos_t + att.v_fid_kms * (v_lg - att.v_lg_kms * cos_t) / r0a \
            * (r0a / att.v_lg_kms) ** (1.0 - GAMMA)
        core = ((np.degrees(np.arccos(cos_t)) < att.core_deg)
                & (v_lg > att.core_kms[0]) & (v_lg < att.core_kms[1]) & ~in_core)
        # The core velocity is the attractor's own, corrected for the Local
        # Group's infall toward it (the object's infall is zero by symmetry).
        v_cosmic[core] = att.v_lg_kms + att.v_fid_kms
        in_core |= core
    return v_cosmic


def _blend_weight(v_cmb: np.ndarray) -> np.ndarray:
    """1 below BLEND_KMS[0], 0 above BLEND_KMS[1], linear between."""
    lo, hi = BLEND_KMS
    return np.clip((hi - v_cmb) / (hi - lo), 0.0, 1.0)


def distances(z_hel: np.ndarray, unit: np.ndarray, model: str) -> np.ndarray:
    """Comoving distance in Mpc of each object under `model` (one of MODELS)."""
    z_hel = np.asarray(z_hel, dtype=np.float64)
    z_cmb = cmb_redshift(z_hel, unit)
    d_cmb = adapter.comoving_distance_mpc(np.maximum(z_cmb, 0.0))
    if model == 'cmb':
        return d_cmb
    v_lg = C_KMS * z_hel + lg_velocity_offset(unit)
    if model == 'lg':
        v_low = v_lg
    elif model == 'mould':
        v_low = mould_velocity(v_lg, unit)
    else:
        raise ValueError(f'unknown distance model {model!r}')
    # The low-velocity models are written for c*z << c; convert their velocity
    # to a redshift the same way the CMB frame does (relativistic composition
    # with the heliocentric redshift), so both agree where they blend.
    z_low = (1.0 + z_hel) * (1.0 + (v_low - C_KMS * z_hel) / C_KMS) - 1.0
    d_low = adapter.comoving_distance_mpc(np.maximum(z_low, 0.0))
    weight = _blend_weight(C_KMS * z_cmb)
    return weight * d_low + (1.0 - weight) * d_cmb
