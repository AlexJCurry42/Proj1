"""Rest-frame corrections and the three distance models."""

import numpy as np

from tools.universe.builders.webreal import adapter, corrections


def test_cmb_dipole_direction_and_size():
    apex = adapter.unit_vectors(np.array([167.942]), np.array([-6.944]))
    anti = -apex
    z = np.array([0.01])
    dz_apex = corrections.cmb_redshift(z, apex) - z
    dz_anti = corrections.cmb_redshift(z, anti) - z
    # Toward the apex galaxies are seen blueshifted by our motion: CMB z is larger.
    assert abs(dz_apex[0] * adapter.C_KMS / 1.01 - 369.82) < 0.5
    assert abs(dz_anti[0] * adapter.C_KMS / 1.01 + 369.82) < 0.5


def test_lg_offset_known_value_toward_m31():
    # Yahil, Tammann & Sandage 1977 correction toward M31 (l 121.17, b -21.57):
    # -79 cos l cos b + 296 sin l cos b - 36 sin b = +286.6 km/s.
    m31 = adapter.unit_vectors(np.array([10.6847]), np.array([41.2690]))
    assert abs(corrections.lg_velocity_offset(m31)[0] - 286.6) < 1.0


def test_mould_infall_sign_between_us_and_attractor():
    """An object halfway to the Great Attractor falls away from us faster than
    we fall toward it, so its cosmic velocity is BELOW its observed one by
    V_fid (2 V_fid object infall minus V_fid of our own)."""
    ga = next(a for a in corrections.ATTRACTORS if a.name == 'Great Attractor')
    unit = adapter.unit_vectors(np.array([ga.ra_deg]), np.array([ga.dec_deg]))
    v_obs = np.array([ga.v_lg_kms / 2])
    shift = corrections.mould_velocity(v_obs, unit)[0] - v_obs[0]
    others = 0.0
    for att in corrections.ATTRACTORS:
        if att.name == ga.name:
            continue
        a = adapter.unit_vectors(np.array([att.ra_deg]), np.array([att.dec_deg]))[0]
        cos_t = float(unit[0] @ a)
        r0a = np.sqrt(v_obs[0] ** 2 + att.v_lg_kms ** 2 - 2 * v_obs[0] * att.v_lg_kms * cos_t)
        others += att.v_fid_kms * cos_t + att.v_fid_kms * (v_obs[0] - att.v_lg_kms * cos_t) / r0a \
            * (r0a / att.v_lg_kms) ** (1 - corrections.GAMMA)
    assert abs((shift - others) - (-ga.v_fid_kms)) < 1e-6


def test_models_agree_beyond_the_blend_and_are_continuous():
    rng = np.random.default_rng(2)
    unit = adapter.unit_vectors(rng.uniform(0, 360, 2000), np.degrees(np.arcsin(rng.uniform(-1, 1, 2000))))
    z_far = np.full(2000, 0.03)       # about 9,000 km/s: beyond the blend
    d_cmb = corrections.distances(z_far, unit, 'cmb')
    for model in ('lg', 'mould'):
        assert np.allclose(corrections.distances(z_far, unit, model), d_cmb)
    # No jump across the blend: distance is monotonic in z along each direction.
    zs = np.linspace(0.005, 0.02, 400)
    for model in corrections.MODELS:
        d = corrections.distances(zs, np.repeat(unit[:1], 400, axis=0), model)
        assert np.all(np.diff(d) > 0) or model == 'mould'
        assert np.max(np.abs(np.diff(d))) < 1.0
