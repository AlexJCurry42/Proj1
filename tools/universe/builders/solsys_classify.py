"""Dynamical classes of small bodies for `smallbodies.bin`.

The class codes are the ones DATA-DESIGN.md A7 fixes. JPL's Small-Body
Database already assigns each asteroid an orbit class from its elements
(https://ssd.jpl.nasa.gov/sbdb_query.html, "orbit classes"); those are used
where one maps onto an A7 class. Two A7 distinctions are finer than SBDB
makes, and are drawn here from the osculating elements:

* Hildas (the 3:2 resonance with Jupiter) sit inside SBDB's outer main belt.
* SBDB has one class for everything beyond Neptune; A7 separates classical,
  resonant and scattered/detached objects.

Both are APPROXIMATE. True membership of a resonance is decided by integrating
the orbit and checking that the resonant angle librates (Gladman, Marsden &
VanLaerhoven 2008, "Nomenclature in the outer Solar System", in The Solar
System Beyond Neptune, Univ. of Arizona Press); a window in semi-major axis
catches the population but mislabels some bodies at its edges. The file header
says so, and the app must not present these labels as dynamical fact.
"""
from __future__ import annotations

MAIN_BELT, NEO, JUPITER_TROJAN, HILDA, CENTAUR = 0, 1, 2, 3, 4
CLASSICAL_KBO, RESONANT_TNO, SCATTERED_DETACHED, SHOWCASE = 5, 6, 7, 8

# Classes drawn from element boxes or windows here rather than from JPL's
# orbit classes: approximate (see the module docstring).
APPROXIMATE_CLASSES = frozenset({HILDA, CLASSICAL_KBO, RESONANT_TNO, SCATTERED_DETACHED})

CLASS_NAMES = {
    MAIN_BELT: "main belt",
    NEO: "near-Earth object",
    JUPITER_TROJAN: "Jupiter trojan",
    HILDA: "Hilda",
    CENTAUR: "Centaur",
    CLASSICAL_KBO: "classical Kuiper belt object",
    RESONANT_TNO: "resonant trans-Neptunian object",
    SCATTERED_DETACHED: "scattered or detached object",
    SHOWCASE: "named showcase object",
}

# SBDB orbit-class codes and how they map onto A7. IEO (Atira), ATE (Aten),
# APO (Apollo) and AMO (Amor) are the four near-Earth groups, all with
# perihelion q < 1.3 AU. IMB, MBA and OMB are the inner, main and outer belt
# and MCA the Mars-crossers (1.3 < q < 1.666 AU): all drawn as "main belt",
# except the Hildas picked out of them below.
_SBDB_NEO_CODES = frozenset({"IEO", "ATE", "APO", "AMO"})
_SBDB_BELT_CODES = frozenset({"IMB", "MBA", "OMB", "MCA"})
_SBDB_TROJAN, _SBDB_CENTAUR, _SBDB_TNO = "TJN", "CEN", "TNO"

# SBDB's own class boundaries, applied here to a body that arrives without
# one of the codes above (the catch-all "AST", or a comet).
NEO_MAX_PERIHELION_AU = 1.3
TROJAN_A_RANGE_AU = (4.6, 5.5)
TROJAN_MAX_E = 0.3
CENTAUR_MIN_A_AU = 5.5
TNO_MIN_A_AU = 30.1

# Hilda group: the customary osculating-element box around the 3:2 resonance
# with Jupiter (a = 5.203 AU x (2/3)^(2/3) = 3.97 AU).
HILDA_A_RANGE_AU = (3.7, 4.2)
HILDA_MAX_E = 0.3
HILDA_MAX_I_DEG = 20.0

# Neptune's semi-major axis (JPL approximate elements, the value js/planets.js
# uses), from which resonance centres follow by Kepler's third law:
# a_res = a_N x (p/q)^(2/3) for a body completing q orbits while Neptune
# completes p.
NEPTUNE_A_AU = 30.06992276
# (p, q, half-width in AU). The populated low-order resonances; the widths are
# a deliberate, stated choice wide enough to hold the few-tenths-of-an-AU
# wobble of heliocentric osculating semi-major axes beyond Neptune.
NEPTUNE_RESONANCES = (
    (1, 1, 0.30),   # Neptune trojans
    (4, 3, 0.25),
    (3, 2, 0.45),   # plutinos
    (5, 3, 0.20),
    (7, 4, 0.15),
    (2, 1, 0.40),   # twotinos
    (5, 2, 0.45),
)

# Gladman et al. (2008) divide non-resonant, non-scattering objects at
# e = 0.24: below it the classical belt, above it detached objects.
CLASSICAL_MAX_E = 0.24


def resonance_centre_au(p: int, q: int) -> float:
    return NEPTUNE_A_AU * (p / q) ** (2.0 / 3.0)


def in_neptune_resonance_window(a_au: float) -> bool:
    return any(abs(a_au - resonance_centre_au(p, q)) <= half_width
               for p, q, half_width in NEPTUNE_RESONANCES)


def _trans_neptunian_class(a_au: float, e: float) -> int:
    if in_neptune_resonance_window(a_au):
        return RESONANT_TNO
    if e < CLASSICAL_MAX_E:
        return CLASSICAL_KBO
    return SCATTERED_DETACHED


def is_hilda(a_au: float, e: float, i_deg: float) -> bool:
    return (HILDA_A_RANGE_AU[0] <= a_au <= HILDA_A_RANGE_AU[1]
            and e <= HILDA_MAX_E and i_deg <= HILDA_MAX_I_DEG)


def _belt_class(a_au: float, e: float, i_deg: float) -> int:
    return HILDA if is_hilda(a_au, e, i_deg) else MAIN_BELT


def classify(a_au: float, e: float, i_deg: float, sbdb_class: str | None) -> int:
    """A7 dynamical class of one body (never SHOWCASE: that is a curated tag)."""
    code = (sbdb_class or "").upper()
    if code in _SBDB_NEO_CODES:
        return NEO
    if code == _SBDB_TROJAN:
        return JUPITER_TROJAN
    if code == _SBDB_TNO:
        return _trans_neptunian_class(a_au, e)
    if code == _SBDB_CENTAUR:
        return CENTAUR
    if code in _SBDB_BELT_CODES:
        return _belt_class(a_au, e, i_deg)
    # No usable SBDB class: apply SBDB's boundaries to the elements.
    if a_au * (1.0 - e) < NEO_MAX_PERIHELION_AU:
        return NEO
    if a_au > TNO_MIN_A_AU:
        return _trans_neptunian_class(a_au, e)
    if a_au > CENTAUR_MIN_A_AU:
        return CENTAUR
    if TROJAN_A_RANGE_AU[0] < a_au < TROJAN_A_RANGE_AU[1] and e < TROJAN_MAX_E:
        return JUPITER_TROJAN
    return _belt_class(a_au, e, i_deg)
