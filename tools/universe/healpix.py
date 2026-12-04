"""HEALPix NESTED pixel indices of directions, numpy only.

The galaxy layers (milkyway_*, andromeda_*) split their tiers into sky
regions (FORMATS.md section 2a): a region is one HEALPix pixel, NESTED
scheme, of the direction from the Solar System barycentre in ICRS (RA as
longitude, Dec as latitude). The foundation's pinned set is numpy only, so
the pixel function is written out here (Gorski et al. 2005, ApJ 622, 759;
the same algorithm as healpy's vec2pix(nest=True), against which the tests
check it).
"""

import numpy as np

MAX_ORDER = 13          # nside 8192; far finer than any region a layer needs


def npix(order: int) -> int:
    return 12 * 4 ** order


def _spread2(v: np.ndarray) -> np.ndarray:
    """Bits of v (< 2^16) moved to the even bit positions."""
    v = v.astype(np.int64)
    v = (v | (v << 8)) & 0x00FF00FF
    v = (v | (v << 4)) & 0x0F0F0F0F
    v = (v | (v << 2)) & 0x33333333
    v = (v | (v << 1)) & 0x55555555
    return v


def vec2pix_nest(order: int, xyz) -> np.ndarray:
    """NESTED pixel index (int64) at `order` of each direction in xyz (N, 3)
    (any length but zero)."""
    if not 0 <= order <= MAX_ORDER:
        raise ValueError(f'order must be 0..{MAX_ORDER}')
    v = np.atleast_2d(np.asarray(xyz, dtype=np.float64))
    norm = np.linalg.norm(v, axis=1)
    if not (norm > 0).all():
        raise ValueError('a direction of zero length has no pixel')
    x, y, z = (v / norm[:, None]).T
    nside = 1 << order
    phi = np.mod(np.arctan2(y, x), 2.0 * np.pi)
    tt = phi / (0.5 * np.pi)                       # 0 <= tt < 4
    tt = np.where(tt >= 4.0, 0.0, tt)
    za = np.abs(z)

    # Equatorial belt, |z| <= 2/3.
    t1 = nside * (0.5 + tt)
    t2 = nside * (0.75 * z)
    jp = np.floor(t1 - t2).astype(np.int64)        # index of the ascending edge line
    jm = np.floor(t1 + t2).astype(np.int64)        # index of the descending edge line
    ifp, ifm = jp >> order, jm >> order
    face_eq = np.where(ifp == ifm, ifp | 4, np.where(ifp < ifm, ifp, ifm + 8))
    ix_eq = jm & (nside - 1)
    iy_eq = nside - (jp & (nside - 1)) - 1

    # Polar caps. 1 - |z| = (x^2 + y^2) / (1 + |z|) keeps precision near the poles.
    ntt = np.minimum(np.floor(tt).astype(np.int64), 3)
    tp = tt - ntt
    tmp = nside * np.sqrt(3.0 * (x * x + y * y) / (1.0 + za))
    jp_p = np.minimum(np.floor(tp * tmp).astype(np.int64), nside - 1)
    jm_p = np.minimum(np.floor((1.0 - tp) * tmp).astype(np.int64), nside - 1)
    north = z >= 0
    face_p = np.where(north, ntt, ntt + 8)
    ix_p = np.where(north, nside - jm_p - 1, jp_p)
    iy_p = np.where(north, nside - jp_p - 1, jm_p)

    equatorial = za <= 2.0 / 3.0
    face = np.where(equatorial, face_eq, face_p)
    ix = np.where(equatorial, ix_eq, ix_p)
    iy = np.where(equatorial, iy_eq, iy_p)
    return face * nside * nside + (_spread2(ix) | (_spread2(iy) << 1))


def radec2pix_nest(order: int, ra_deg, dec_deg) -> np.ndarray:
    ra, dec = np.radians(np.asarray(ra_deg, dtype=np.float64)), np.radians(np.asarray(dec_deg, dtype=np.float64))
    return vec2pix_nest(order, np.stack([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)], axis=-1))
