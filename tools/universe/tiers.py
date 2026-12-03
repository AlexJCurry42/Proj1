"""Fraction tiers: which file a point goes in (docs/universe/FORMATS.md 5).

Every point gets a number u in [0, 1) computed from a stable identifier (its
survey's object id, or its index in a simulation), never from a random
generator's state. Tier k holds the points with F[k] <= u < F[k+1], so
loading tiers 0..k gives exactly the points with u < F[k+1]: a uniform,
unbiased subsample at that fraction, the same one in every build.

    u = uniform(targetid, 'desi_dr1')          # numpy array of float64
    tier = assign_tiers(u)                     # 0..4, or -1 = not shipped
    for k, (lo, hi) in enumerate(tier_intervals()):
        write_upc(..., tier=k, fraction=(lo, hi), v=v[tier == k], ...)
"""

import hashlib

import numpy as np

from .contract import TIER_FRACTIONS

_GOLDEN = np.uint64(0x9E3779B97F4A7C15)
_M1 = np.uint64(0xBF58476D1CE4E5B9)
_M2 = np.uint64(0x94D049BB133111EB)


def mix64(x) -> np.ndarray:
    """The splitmix64 output function (Steele, Lea & Flood 2014) of x + golden
    ratio: a fixed, well-tested bijection on 64-bit integers."""
    x = np.atleast_1d(np.asarray(x)).astype(np.uint64)
    with np.errstate(over='ignore'):
        x = x + _GOLDEN
        x = (x ^ (x >> np.uint64(30))) * _M1
        x = (x ^ (x >> np.uint64(27))) * _M2
    return x ^ (x >> np.uint64(31))


def id_from_text(text: str) -> int:
    """A 64-bit id for a string id: the first 8 bytes of its SHA-256,
    little-endian. Use for catalogues whose ids are not integers."""
    return int.from_bytes(hashlib.sha256(text.encode('utf-8')).digest()[:8], 'little')


def ids_from_text(texts) -> np.ndarray:
    return np.array([id_from_text(t) for t in texts], dtype=np.uint64)


def uniform(ids, namespace: str) -> np.ndarray:
    """u in [0, 1) for each integer id, as float64 with 53 random bits.

    namespace names the id space ('desi_dr1', 'gaia_dr3', 'web_fill:L2', ...)
    so that equal numbers from different catalogues get unrelated u. Negative
    ids are taken modulo 2**64.
    """
    ids = np.atleast_1d(np.asarray(ids))
    if ids.dtype.kind not in 'ui':
        raise ValueError(f'ids must be integers, got {ids.dtype}')
    h = mix64(ids.astype(np.uint64) ^ np.uint64(id_from_text(namespace)))
    return (h >> np.uint64(11)).astype(np.float64) * 2.0 ** -53


def check_fractions(fractions) -> tuple:
    """Boundaries F[0] = 0 < F[1] < ... <= 1, as a tuple of floats."""
    f = tuple(float(x) for x in fractions)
    if len(f) < 2 or f[0] != 0.0 or f[-1] > 1.0 or any(b <= a for a, b in zip(f, f[1:])):
        raise ValueError(f'tier boundaries must start at 0, increase strictly and end at or below 1, got {f}')
    return f


def tier_intervals(fractions=TIER_FRACTIONS) -> list:
    """[(lo, hi), ...]: the half-open interval [lo, hi) of each tier."""
    f = check_fractions(fractions)
    return list(zip(f[:-1], f[1:]))


def assign_tiers(u, fractions=TIER_FRACTIONS) -> np.ndarray:
    """Tier index for each u; -1 where u >= the last boundary (such points
    are not shipped: the simulated fill stops at 0.40, for example)."""
    f = np.array(check_fractions(fractions))
    u = np.asarray(u, dtype=np.float64)
    if u.size and (u.min() < 0 or u.max() >= 1):
        raise ValueError('u must lie in [0, 1)')
    tier = np.searchsorted(f, u, side='right') - 1
    tier[u >= f[-1]] = -1
    return tier
