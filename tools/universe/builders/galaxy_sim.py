"""The simulated star populations (milkyway_sim, andromeda_sim). SIMULATED.

Every point here is an invented star: a position drawn from a structural
model and a brightness and colour borrowed from a real star of the same
layer family (bootstrap), so the simulated stars look like the measured
ones. Deterministic: numpy's PCG64 from a fixed seed (pinned numpy).

Milky Way (galaxy_params.MCMILLAN17, frame galaxy_params.ASTROPY_FRAME):
  points shared between thin disc, thick disc and bulge in proportion to
  their stellar masses; thin disc stars borrow brightness and colour from
  any real milkyway_stars star, thick disc and bulge stars only from the
  red ones (BP-RP > OLD_BP_RP: old populations have no young blue stars).
  Completeness rule: a simulated star is kept only where the real layer
  could not hold it: never within 100 pc of the Sun (stars_near), and
  elsewhere only if, seen from the Sun without dust, it is fainter than the
  real layer's faint limit or farther than its reach (the 99th percentile
  of the real stars' distances).

Andromeda: the measured PHAT stars made axisymmetric. The PHAT stars'
  surface density per ring of the disc plane is measured where PHAT looked;
  the rest of each ring (the two thirds of the disc PHAT did not cover) is
  filled at the same density with stars that borrow brightness and colour
  from PHAT stars of the same ring. Completeness rule: nothing is drawn in
  a sky cell PHAT covered (HEALPix order COVER_ORDER cells holding a PHAT
  star), nor in rings where PHAT covered less than MIN_COVER of the area.
"""

from __future__ import annotations

import math

import numpy as np

from tools.universe.builders import galaxy_params
from tools.universe.healpix import vec2pix_nest

SEED = 20261204
OLD_BP_RP = 1.0
MAX_R_PC = 25_000.0          # inside the lattice (32.8 kpc from the centre)
MAX_Z_PC = 10_000.0
COMP = {"thin_disc": 0, "thick_disc": 1, "bar_bulge": 2, "spiral_arm": 3, "halo": 4, "globular_cluster": 5}


def _exp_disc(rng, n, rd_pc, zd_pc):
    """R with density exp(-R/Rd) per unit area (Gamma(2)), z Laplace(zd); within the caps."""
    r = np.empty(0)
    while len(r) < n:
        draw = rng.gamma(2.0, rd_pc, size=2 * n)
        r = np.concatenate([r, draw[draw < MAX_R_PC]])
    r = r[:n]
    z = np.clip(rng.laplace(0.0, zd_pc, size=n), -MAX_Z_PC, MAX_Z_PC)
    phi = rng.uniform(0.0, 2.0 * math.pi, size=n)
    return np.stack([r * np.cos(phi), r * np.sin(phi), z], axis=1)


def _bulge(rng, n, c):
    """m from m^2 rho(m) by inverse CDF on a grid; isotropic direction; z squashed by q."""
    m = np.linspace(0.0, 10_000.0, 200_001)
    rho = (1.0 + m / (c["r0_kpc"] * 1000.0)) ** -c["alpha"] * np.exp(-(m / (c["rcut_kpc"] * 1000.0)) ** 2)
    cdf = np.concatenate([[0.0], np.cumsum(0.5 * (m[1:] ** 2 * rho[1:] + m[:-1] ** 2 * rho[:-1]) * np.diff(m))])
    radius = np.interp(rng.uniform(0.0, cdf[-1], size=n), cdf, m)
    d = rng.normal(size=(n, 3))
    d /= np.linalg.norm(d, axis=1)[:, None]
    xyz = d * radius[:, None]
    xyz[:, 2] *= c["q"]
    return xyz


def milkyway(n_points: int, real: dict, *, g_limit: float, reach_pc: float, seed: int = SEED) -> dict:
    """Simulated Milky Way stars. `real`: abs_g and bp_rp arrays of milkyway_stars."""
    rng = np.random.default_rng(seed)
    p = galaxy_params.MCMILLAN17
    masses = {"thin_disc": galaxy_params.disc_mass(p["thin"]), "thick_disc": galaxy_params.disc_mass(p["thick"]),
              "bar_bulge": galaxy_params.bulge_mass(p["bulge"])}
    total = sum(masses.values())
    counts = {k: int(round(n_points * v / total)) for k, v in masses.items()}
    parts = {"thin_disc": _exp_disc(rng, counts["thin_disc"], p["thin"]["Rd_kpc"] * 1000, p["thin"]["zd_kpc"] * 1000),
             "thick_disc": _exp_disc(rng, counts["thick_disc"], p["thick"]["Rd_kpc"] * 1000, p["thick"]["zd_kpc"] * 1000),
             "bar_bulge": _bulge(rng, counts["bar_bulge"], p["bulge"])}
    gc = np.concatenate(list(parts.values()))
    comp = np.concatenate([np.full(len(v), COMP[k], dtype=np.uint8) for k, v in parts.items()])
    xyz = galaxy_params.galactocentric_to_icrs(gc)

    abs_g, bp_rp = np.asarray(real["abs_g"]), np.asarray(real["bp_rp"])
    old = np.flatnonzero(np.isfinite(bp_rp) & (bp_rp > OLD_BP_RP))
    any_ = np.arange(len(abs_g))
    pick = np.where(comp == COMP["thin_disc"], rng.choice(any_, size=len(comp)), rng.choice(old, size=len(comp)))
    m, c = abs_g[pick], bp_rp[pick]

    dist = np.linalg.norm(xyz, axis=1)
    apparent = m + 5.0 * np.log10(dist / 10.0)
    keep = (dist > 100.0) & ((apparent >= g_limit) | (dist > reach_pc))
    stats = {"drawn": {k: v for k, v in counts.items()}, "masses_msun": masses,
             "left out: within 100 pc": int((dist <= 100.0).sum()),
             "left out: where real stars are measured": int(((dist > 100.0) & ~keep).sum())}
    return {"xyz": xyz[keep], "abs_g": m[keep], "bp_rp": c[keep], "comp": comp[keep], "stats": stats}


# ---- Andromeda -------------------------------------------------------------------

COVER_ORDER = 11             # 1.7 arcmin cells
RING_PC = 500.0
MIN_COVER = 0.10           # below this the ring's density rests on too few stars


def _sky_cells(xyz):
    return vec2pix_nest(COVER_ORDER, xyz)


def andromeda(disc, real_xyz: np.ndarray, real_abs: np.ndarray, real_colour: np.ndarray, *,
              seed: int = SEED + 31, mc_points: int = 2_000_000) -> dict:
    """Fill the rings of the disc plane PHAT did not cover, at PHAT's measured density per ring."""
    rng = np.random.default_rng(seed)
    local = np.stack([(real_xyz - disc.centre) @ disc.major, (real_xyz - disc.centre) @ disc.y_axis], axis=1)
    r_real = np.hypot(local[:, 0], local[:, 1])
    covered = np.unique(_sky_cells(real_xyz))
    r_max = float(r_real.max())
    edges = np.arange(0.0, r_max + RING_PC, RING_PC)

    # Covered fraction of each ring: uniform points on the disc plane, projected to sky cells.
    rr = r_max * np.sqrt(rng.uniform(size=mc_points))
    ph = rng.uniform(0.0, 2.0 * math.pi, size=mc_points)
    mc = disc.to_icrs(rr * np.cos(ph), rr * np.sin(ph), np.zeros(mc_points))
    mc_in = np.isin(_sky_cells(mc), covered)
    ring_mc = np.minimum(np.digitize(rr, edges) - 1, len(edges) - 2)
    frac = np.bincount(ring_mc, weights=mc_in, minlength=len(edges) - 1) / np.maximum(
        np.bincount(ring_mc, minlength=len(edges) - 1), 1)

    ring_real = np.minimum(np.digitize(r_real, edges) - 1, len(edges) - 2)
    n_real = np.bincount(ring_real, minlength=len(edges) - 1)
    xyz_out, abs_out, col_out, rings_used = [], [], [], 0
    for k in range(len(edges) - 1):
        if frac[k] < MIN_COVER or n_real[k] == 0:
            continue
        rings_used += 1
        n_total = int(round(n_real[k] / frac[k]))          # stars the whole ring holds at PHAT's density
        r = np.sqrt(rng.uniform(edges[k] ** 2, edges[k + 1] ** 2, size=n_total))
        phi = rng.uniform(0.0, 2.0 * math.pi, size=n_total)
        pts = disc.to_icrs(r * np.cos(phi), r * np.sin(phi), np.zeros(n_total))
        outside = ~np.isin(_sky_cells(pts), covered)
        donors = np.flatnonzero(ring_real == k)
        pick = rng.choice(donors, size=int(outside.sum()))
        xyz_out.append(pts[outside])
        abs_out.append(real_abs[pick])
        col_out.append(real_colour[pick])
    xyz = np.concatenate(xyz_out) if xyz_out else np.zeros((0, 3))
    stats = {"rings": len(edges) - 1, "rings filled": rings_used, "r_max_pc": r_max,
             "covered cells": int(len(covered)), "covered fraction by ring": [round(float(f), 3) for f in frac]}
    return {"xyz": xyz, "abs_mag": np.concatenate(abs_out) if abs_out else np.zeros(0),
            "colour": np.concatenate(col_out) if col_out else np.zeros(0),
            "comp": np.full(len(xyz), COMP["thin_disc"], dtype=np.uint8), "stats": stats}
