"""The published numbers the galaxy models use, each with where it was read.

Rule of the project: a number not checked against its source is left out.
Papers could not be read from a runner in this build's development (arXiv
and Semantic Scholar answered 429, the CDS services did not answer: runs
47291251978 and 47292688610), so the models take their numbers from
sources that were checked:

Milky Way
  - Frame: astropy's Galactocentric frame, parameter set "v4.0" (astropy
    8.0.3): the Galactic centre at RA 266.4051, Dec -28.936175 (Reid &
    Brunthaler 2004, ApJ 616, 872), 8.122 kpc from the Sun (GRAVITY
    Collaboration 2018, A&A 615, L15), the Sun 20.8 pc above the plane
    (Bennett & Bovy 2019, MNRAS 482, 1417). Read from the installed package.
  - Stellar structure: the best-fitting model of McMillan 2017 (MNRAS 465,
    76) as implemented in galpy 1.10.2 (galpy/potential/McMillan17.py, sha256
    3a28fce9e04da6ed..., and mwpot_helpers.py for the density forms): thin
    and thick exponential discs and an axisymmetric bulge. Not drawn, because
    their numbers could not be checked: the bar's orientation, the spiral
    arms and the stellar halo (the model has none).

Andromeda
  - Centre and distance: the Local Volume Database entry the map already
    draws (LVDB v1.1.3, Pace 2025; distance Savino et al. 2022, ApJ 938,
    101), read from the published universe/<build>/localvolume.json.
  - Orientation: RC3 (de Vaucouleurs et al. 1991) via HEASARC, row NGC 224:
    position angle 35.0 deg, log R25 = 0.49 (axis ratio 0.324), log D25 =
    3.28 (probe run 47292688610; the builder reads them again). Inclination
    for a thin disc, arccos(axis ratio) = 71.1 deg.
  - The disc's radial profile is not taken from a paper: it is measured from
    the PHAT stars themselves (galaxy_sim.andromeda).
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[3]

# ---- Milky Way: McMillan 2017 via galpy 1.10.2 (kpc, Msun/pc^2, Msun/pc^3) ----
MCMILLAN17 = {
    "thin": {"Sigma0": 896.0, "Rd_kpc": 2.5, "zd_kpc": 0.3},      # rho = Sigma0/(2 zd) exp(-|z|/zd - R/Rd)
    "thick": {"Sigma0": 183.0, "Rd_kpc": 3.02, "zd_kpc": 0.9},
    # rho = rho0 (1 + m/r0)^-alpha exp(-(m/rcut)^2), m = sqrt(R^2 + (z/q)^2)
    "bulge": {"rho0": 98.4, "r0_kpc": 0.075, "rcut_kpc": 2.1, "alpha": 1.8, "q": 0.5},
}
MCMILLAN17_REF = ("McMillan 2017, MNRAS 465, 76 (best-fitting model), as implemented in galpy 1.10.2 "
                  "(galpy/potential/McMillan17.py)")
ASTROPY_FRAME = "v4.0"
ASTROPY_FRAME_REF = ("astropy Galactocentric frame v4.0: centre RA 266.4051, Dec -28.936175 (Reid & Brunthaler 2004, "
                     "ApJ 616, 872), R0 = 8.122 kpc (GRAVITY Collaboration 2018, A&A 615, L15), z_sun = 20.8 pc "
                     "(Bennett & Bovy 2019, MNRAS 482, 1417)")


def disc_mass(c: dict) -> float:
    """Msun of an exponential disc: 2 pi Sigma0 Rd^2."""
    return 2.0 * math.pi * c["Sigma0"] * (c["Rd_kpc"] * 1000.0) ** 2


def bulge_mass(c: dict, r_max_kpc: float = 20.0, n: int = 200_000) -> float:
    """Msun of the bulge, integrated over the scaled radius m (dV = 4 pi q m^2 dm)."""
    m = np.linspace(0.0, r_max_kpc * 1000.0, n)
    rho = c["rho0"] * (1.0 + m / (c["r0_kpc"] * 1000.0)) ** -c["alpha"] * np.exp(-(m / (c["rcut_kpc"] * 1000.0)) ** 2)
    return float(np.trapezoid(4.0 * math.pi * c["q"] * m * m * rho, m))


def galactocentric_to_icrs(xyz_pc: np.ndarray) -> np.ndarray:
    """Galactocentric Cartesian (pc; astropy's axes: x from the Sun's side towards the centre,
    z to the north Galactic pole) to ICRS Cartesian pc from the SSB."""
    import astropy.units as u
    from astropy.coordinates import ICRS, CartesianRepresentation, Galactocentric, galactocentric_frame_defaults

    with galactocentric_frame_defaults.set(ASTROPY_FRAME):
        frame = Galactocentric()
        rep = CartesianRepresentation(xyz_pc[:, 0] * u.pc, xyz_pc[:, 1] * u.pc, xyz_pc[:, 2] * u.pc)
        icrs = frame.realize_frame(rep).transform_to(ICRS()).cartesian
    return np.stack([icrs.x.to_value(u.pc), icrs.y.to_value(u.pc), icrs.z.to_value(u.pc)], axis=1)


def galactic_centre_icrs() -> np.ndarray:
    return galactocentric_to_icrs(np.zeros((1, 3)))[0]


def sun_galactocentric() -> np.ndarray:
    """The Sun's (SSB's) position in the Galactocentric frame, pc."""
    import astropy.units as u
    from astropy.coordinates import ICRS, Galactocentric, galactocentric_frame_defaults

    with galactocentric_frame_defaults.set(ASTROPY_FRAME):
        c = ICRS(ra=0 * u.deg, dec=0 * u.deg, distance=1e-9 * u.pc).transform_to(Galactocentric()).cartesian
    return np.array([c.x.to_value(u.pc), c.y.to_value(u.pc), c.z.to_value(u.pc)])


# ---- Andromeda ---------------------------------------------------------------
RC3_M31_ROW = "NGC 224"


def m31_lvdb() -> dict:
    """M31's entry in the published localvolume.json (what the map draws as Andromeda)."""
    meta = json.loads((REPO / "universe" / "meta.json").read_text(encoding="utf-8"))
    doc = json.loads((REPO / "universe" / (meta["base"] + next(e["path"] for e in meta["files"] if e["id"] == "localvolume"))).read_text(encoding="utf-8"))
    item = next(i for i in doc["items"] if i.get("id") == "lvdb:m_031")
    return {"ra": float(item["ra"]), "dec": float(item["dec"]), "dist_pc": float(item["dist_kpc"]) * 1000.0,
            "dist_ref": item.get("dist_ref"), "ref": item.get("ref"), "build": meta["build"]}


def m31_rc3(*, cache) -> dict:
    """RC3's row for NGC 224 from HEASARC: position angle, log R25, log D25."""
    from tools.universe.builders.nearby import hipparcos, tap
    cols = tap.query(hipparcos.HEASARC, "SELECT name, ra, dec, position_angle, log_r25, log_d25 FROM rc3 "
                     f"WHERE name = '{RC3_M31_ROW}'", cache=cache)
    if len(cols["name"]) != 1:
        raise RuntimeError(f"RC3 gave {len(cols['name'])} rows for {RC3_M31_ROW}")
    row = {k: float(tap.as_float(cols[k])[0]) for k in ("ra", "dec", "position_angle", "log_r25", "log_d25")}
    row["axis_ratio"] = 10.0 ** -row["log_r25"]
    row["incl_deg"] = math.degrees(math.acos(row["axis_ratio"]))         # thin disc
    row["r25_arcmin"] = 10.0 ** row["log_d25"] / 10.0 / 2.0              # D25 is in 0.1 arcmin
    return row
