"""Reference two-body propagation for small bodies.

This is the calculation the app performs on the device for every body in
`smallbodies.bin`: advance the mean anomaly from the file's epoch to the clock
time, solve Kepler's equation, and rotate the orbital-plane position into the
J2000 ecliptic frame. The builder uses it to measure what quantisation and
two-body motion cost against JPL Horizons, so the engine's port can be checked
against the same numbers (see `test_solsys_kepler.py` for worked values).

Frame and units: heliocentric, mean ecliptic and equinox of J2000 (the frame
of JPL's small-body elements), astronomical units, degrees, days of TDB.
Standard library only.
"""
from __future__ import annotations

import math
from typing import NamedTuple

# Gaussian gravitational constant, rad/day for a in AU: the mean motion of a
# massless body is n = k / a^1.5 (IAU 1976 value; JPL's small-body elements use
# GM_sun = k^2 to within 2 parts in 10^10).
GAUSS_K = 0.01720209895

_TWO_PI = 2.0 * math.pi
# Newton's method on Kepler's equation converges quadratically from the
# starting guess below; the cap only guards against a pathological input.
_MAX_NEWTON_STEPS = 60
_KEPLER_TOLERANCE = 1e-14


class Elements(NamedTuple):
    """Osculating Keplerian elements of a closed heliocentric orbit."""
    a: float      # semi-major axis, AU
    e: float      # eccentricity, 0 <= e < 1
    i: float      # inclination to the J2000 ecliptic, degrees
    om: float     # longitude of the ascending node, degrees
    w: float      # argument of perihelion, degrees
    ma: float     # mean anomaly at the epoch, degrees


def mean_motion_deg_per_day(a_au: float) -> float:
    return math.degrees(GAUSS_K) / (a_au * math.sqrt(a_au))


def advance_mean_anomaly(ma_deg: float, a_au: float, dt_days: float) -> float:
    """Mean anomaly `dt_days` after the epoch, in [0, 360)."""
    return (ma_deg + mean_motion_deg_per_day(a_au) * dt_days) % 360.0


def solve_kepler(mean_anomaly_rad: float, e: float) -> float:
    """Eccentric anomaly E with E - e sin E = M, for 0 <= e < 1.

    M is first reduced to [-pi, pi]. The starting guess is Danby's
    (E0 = M + 0.85 e sign(sin M)), from which Newton's method converges for
    every eccentricity below 1; if it ever failed to, bisection finishes the
    job, because E - e sin E is monotonic.
    """
    if not 0.0 <= e < 1.0:
        raise ValueError(f"closed orbits only: e = {e}")
    m = math.remainder(mean_anomaly_rad, _TWO_PI)
    big_e = m + 0.85 * e * math.copysign(1.0, math.sin(m))
    for _ in range(_MAX_NEWTON_STEPS):
        delta = (big_e - e * math.sin(big_e) - m) / (1.0 - e * math.cos(big_e))
        big_e -= delta
        if abs(delta) < _KEPLER_TOLERANCE:
            return big_e
    lo, hi = -math.pi, math.pi
    for _ in range(200):
        big_e = 0.5 * (lo + hi)
        if big_e - e * math.sin(big_e) < m:
            lo = big_e
        else:
            hi = big_e
    return big_e


def position(el: Elements, dt_days: float = 0.0) -> tuple[float, float, float]:
    """Heliocentric J2000-ecliptic position (AU) `dt_days` after the epoch."""
    m = math.radians(advance_mean_anomaly(el.ma, el.a, dt_days))
    big_e = solve_kepler(m, el.e)
    # In the orbital plane, x toward perihelion.
    xp = el.a * (math.cos(big_e) - el.e)
    yp = el.a * math.sqrt(1.0 - el.e * el.e) * math.sin(big_e)
    cw, sw = math.cos(math.radians(el.w)), math.sin(math.radians(el.w))
    ci, si = math.cos(math.radians(el.i)), math.sin(math.radians(el.i))
    co, so = math.cos(math.radians(el.om)), math.sin(math.radians(el.om))
    # Rotate by the argument of perihelion, the inclination, then the node.
    xo = cw * xp - sw * yp
    yo = sw * xp + cw * yp
    return (co * xo - so * yo * ci,
            so * xo + co * yo * ci,
            yo * si)


def separation(p: tuple[float, float, float], q: tuple[float, float, float]) -> float:
    return math.dist(p, q)


def angle_between_deg(p: tuple[float, float, float], q: tuple[float, float, float]) -> float:
    """Angle at the origin between two position vectors, degrees."""
    dot = sum(a * b for a, b in zip(p, q))
    cross = (p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0])
    return math.degrees(math.atan2(math.hypot(*cross), dot))
